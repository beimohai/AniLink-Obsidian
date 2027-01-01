use super::*;
use rustfft::{FftPlanner, num_complex::Complex};
fn decode(ffmpeg: &str, path: &Path, start: f64, len: u32) -> R<Vec<f32>> {
    let mut cmd = std::process::Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd
        .args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-ss",
            &start.to_string(),
            "-i",
        ])
        .arg(path)
        .args([
            "-t",
            &len.to_string(),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "2000",
            "-f",
            "f32le",
            "-",
        ])
        .output()?;
    if !out.status.success() || out.stdout.len() < 48000 * 4 {
        return Err("insufficient audio".into());
    }
    let pcm: Vec<_> = out
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|x| f32::from_le_bytes(*x))
        .collect();
    let fft = FftPlanner::new().plan_fft_forward(256);
    let mut bands = vec![];
    let mut buf = [Complex::<f32>::default(); 256];
    let window: Vec<_> = (0..256)
        .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / 255.).cos())
        .collect();
    for frame in pcm.windows(256).step_by(40) {
        for i in 0..256 {
            buf[i] = Complex::new(frame[i] * window[i], 0.)
        }
        fft.process(&mut buf);
        for edge in [2, 5, 9, 15, 24, 38, 58, 85, 125].windows(2) {
            let part = &buf[edge[0]..edge[1]];
            bands.push(
                (1000. * part.iter().map(|v| v.norm_sqr()).sum::<f32>() / part.len() as f32)
                    .ln_1p(),
            )
        }
    }
    for i in 0..8 {
        let n = (bands.len() / 8) as f32;
        let channel = bands[i..].iter().step_by(8);
        let mean = channel.clone().sum::<f32>() / n;
        let std = (channel.map(|x| (x - mean).powi(2)).sum::<f32>() / n)
            .sqrt()
            .max(0.001);
        for x in bands[i..].iter_mut().step_by(8) {
            *x = (*x - mean) / std
        }
    }
    Ok(bands)
}
fn consensus(values: &[f64], tol: f64, min: usize) -> R<f64> {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let mut groups = vec![];
    for (i, x) in sorted.iter().enumerate() {
        let n = sorted[i..].iter().take_while(|y| **y - x <= tol).count();
        if n >= min {
            groups.push((n, sorted[i + n / 2]))
        }
    }
    let (_, best) = groups.iter().max_by_key(|g| g.0).ok_or("weak match")?;
    if groups.iter().any(|g| (g.1 - best).abs() > tol) {
        return Err("ambiguous match".into());
    }
    Ok(*best)
}
fn compare(a: &[f32], b: &[f32]) -> R<f64> {
    let mut offsets = vec![];
    let norm = |v: &[f32]| v.iter().map(|x| x * x).sum::<f32>().sqrt();
    for fraction in [20, 50, 80, 10, 35, 65] {
        let start = (a.len().min(b.len()) / 8 - 400) * fraction / 100;
        let mut centered = a[start * 8..start * 8 + 3200].to_vec();
        for i in 0..8 {
            let avg = centered[i..].iter().step_by(8).sum::<f32>() / 400.;
            for v in centered[i..].iter_mut().step_by(8) {
                *v -= avg
            }
        }
        let sample = &centered;
        let magnitude = norm(sample);
        let mut best = (0., 0);
        for (i, chunk) in b.windows(3200).step_by(8).enumerate() {
            let dot = sample.iter().zip(chunk).map(|(x, y)| x * y).sum::<f32>();
            let mut means = [0f32; 8];
            let mut energy = 0.;
            for frame in chunk.as_chunks::<8>().0 {
                for k in 0..8 {
                    means[k] += frame[k];
                    energy += frame[k] * frame[k]
                }
            }
            let variance = energy - means.iter().map(|x| x * x / 400.).sum::<f32>();
            if variance <= 0.01 {
                continue;
            }
            let score = dot / (magnitude * variance.sqrt()).max(1e-10);
            if score > best.0 {
                best = (score, i)
            }
        }
        if best.0 >= 0.6 {
            offsets.push((best.1 as f64 - start as f64) * 0.02)
        }
    }
    consensus(&offsets, 0.15, 3)
}
pub fn align(a: &Path, b: &Path, verify: bool, ffmpeg: Option<&str>) -> R<Value> {
    let ffmpeg = ffmpeg.unwrap_or("ffmpeg");
    if ffmpeg != "ffmpeg"
        && (!cfg!(target_os = "macos")
            || !Path::new(ffmpeg).is_absolute()
            || !Path::new(ffmpeg).ends_with("ffmpeg"))
    {
        return Err("invalid FFmpeg executable".into());
    }
    let mut offset = compare(&decode(ffmpeg, a, 0., 180)?, &decode(ffmpeg, b, 0., 180)?)?;
    if verify {
        let mut matches = vec![];
        for at in [240., 390., 540.] {
            let start = (at - offset - 55.).max(0.);
            if let (Ok(x), Ok(y)) = (decode(ffmpeg, b, at, 40), decode(ffmpeg, a, start, 150))
                && let Ok(delta) = compare(&x, &y)
            {
                matches.push(at - start - delta)
            }
        }
        offset = consensus(&matches, 0.25, 2)?;
    }
    Ok(json!({"offsetSeconds":offset,"verified":verify}))
}
