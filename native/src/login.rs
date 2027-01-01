use super::*;
use std::net::ToSocketAddrs;
use std::process::{Command, Stdio};

fn parse_idle_minutes(settings: &Value) -> Option<u64> {
    let raw = settings["idleMinutes"].as_u64().or_else(|| {
        settings["idleMinutes"]
            .as_str()
            .and_then(|s| s.trim().parse::<u64>().ok())
    })?;
    (raw > 0).then_some(raw.max(5).saturating_mul(60))
}

pub fn is_qb_task_active(t: &Value) -> bool {
    if t["dlspeed"].as_i64().unwrap_or(0) > 0 {
        return true;
    }
    let state = t["state"].as_str().unwrap_or("").to_ascii_lowercase();
    if state.is_empty()
        || state.contains("downloading")
        || state.contains("forceddl")
        || state.contains("metadl")
        || state.contains("queueddl")
        || state.contains("stalleddl")
        || state.contains("checking")
        || state.contains("moving")
        || state.contains("allocating")
        || state.contains("unknown")
    {
        return true;
    }
    let incomplete =
        t["progress"].as_f64().unwrap_or(0.0) < 1.0 || t["amount_left"].as_i64().unwrap_or(0) > 0;
    let inactive_state = state.contains("missing")
        || state.contains("error")
        || state.contains("paused")
        || state.contains("stopped");
    incomplete && !inactive_state
}

fn parse_loopback_port(qb_url: &str) -> R<u16> {
    let rest = qb_url
        .strip_prefix("http://")
        .ok_or("downloader URL must be local http://")?;
    let host_port = rest.trim_end_matches('/');
    let (host, port) = host_port
        .rsplit_once(':')
        .ok_or("missing downloader port")?;
    if !matches!(host, "127.0.0.1" | "localhost") {
        return Err("login launcher only manages local loopback qBittorrent".into());
    }
    let port = port.parse::<u16>()?;
    if port == 0 {
        return Err("invalid downloader port".into());
    }
    Ok(port)
}

pub fn launch() -> R<()> {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let mut args = std::env::args().skip(2);
    let mut exe = PathBuf::from(args.next().ok_or("missing downloader")?).canonicalize()?;
    if exe.is_dir()
        && exe
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("qbittorrent.app"))
    {
        let inner = exe.join("Contents").join("MacOS").join("qbittorrent");
        if inner.is_file() {
            exe = inner.canonicalize()?;
        }
    }
    if !exe.file_name().is_some_and(|s| {
        s.eq_ignore_ascii_case("qbittorrent.exe") || s.eq_ignore_ascii_case("qbittorrent")
    }) {
        return Err("invalid downloader".into());
    }
    let dir = std::env::current_dir()?.canonicalize()?;
    let (qb_url, port, profile, origins) = if mode == "--lab-login" {
        let origin = args.next().ok_or("missing origin")?;
        let profile = dir.join("qb-profile");
        fs::create_dir_all(&profile)?;
        if !profile.canonicalize()?.starts_with(&dir) {
            return Err("invalid profile".into());
        }
        (
            "http://127.0.0.1:49187".to_owned(),
            49187u16,
            Some(profile),
            origin,
        )
    } else {
        let qb_url = args.next().ok_or("missing downloader url")?;
        let port = parse_loopback_port(&qb_url)?;
        let raw_profile = args.next().unwrap_or_else(|| "-".to_owned());
        let profile = if raw_profile == "-" || raw_profile.is_empty() {
            None
        } else {
            let p = PathBuf::from(raw_profile);
            fs::create_dir_all(&p)?;
            Some(p.canonicalize()?)
        };
        let origins = args.next().unwrap_or_else(|| "-".to_owned());
        (qb_url, port, profile, origins)
    };
    let is_prod = mode != "--lab-login";
    let settings = if is_prod {
        storage::load_device_settings(&dir)
    } else {
        Value::Null
    };
    // Never launch on one port and monitor a different instance for shutdown.
    let qb_url = qb_url.trim_end_matches('/');
    if let Some(latest) = settings["qbUrl"].as_str()
        && latest.trim().trim_end_matches('/') != qb_url
    {
        return Err("downloader settings changed; refresh login task".into());
    }
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open("login.lock")?;
    lock.try_lock()?;
    let mut child = None;
    let addresses = qb_url
        .trim_start_matches("http://")
        .to_socket_addrs()?
        .collect::<Vec<_>>();
    if addresses.is_empty() || addresses.iter().any(|a| !a.ip().is_loopback()) {
        return Err("invalid loopback address".into());
    }
    if addresses.iter().all(|addr| {
        std::net::TcpStream::connect_timeout(addr, Duration::from_millis(500))
            .is_err_and(|e| e.kind() == io::ErrorKind::ConnectionRefused)
    }) {
        let mut cmd = Command::new(&exe);
        if let Some(ref prof) = profile {
            cmd.arg(format!(
                "--profile={}",
                prof.to_string_lossy().trim_start_matches(r"\\?\")
            ));
        }
        cmd.args(["--no-splash", &format!("--webui-port={port}")])
            .stdin(Stdio::null());
        child = Some(cmd.spawn()?);
    }
    let mut daemon = Command::new(std::env::current_exe()?);
    daemon
        .arg("--daemon")
        .env("ANILINK_CHANNEL", if is_prod { "prod" } else { "lab" })
        .env(
            "ANILINK_APP_DIR",
            if is_prod { "AniLink" } else { "AniLinkLab" },
        )
        .env("ANILINK_QB_URL", qb_url)
        .env("ANILINK_LAB_QB_PORT", port.to_string())
        .env_remove("ANILINK_RSS_ORIGINS")
        .env_remove("ANILINK_LAB_RSS_ORIGIN")
        .env_remove("ANILINK_LAB_IDLE_SECONDS");
    if origins != "-" && !origins.is_empty() {
        daemon.env("ANILINK_RSS_ORIGINS", &origins);
        daemon.env("ANILINK_LAB_RSS_ORIGIN", &origins);
    }
    let idle_secs = parse_idle_minutes(&settings);
    let mut service = daemon.spawn()?;
    let mut idle_since: Option<std::time::Instant> = None;
    loop {
        if let Some(status) = service.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err("service exited".into())
            };
        }
        if let Some(qb) = child.as_mut() {
            if qb.try_wait()?.is_some() {
                let _ = service.kill();
                service.wait()?;
                return Ok(());
            }
            // Only manage idle shutdown for the qBittorrent instance we spawned.
            if let Some(limit) = idle_secs {
                let client: ureq::Agent = ureq::Agent::config_builder()
                    .proxy(None)
                    .max_redirects(0)
                    .timeout_global(Some(Duration::from_secs(4)))
                    .build()
                    .into();
                let mut auth_cookie: Option<String> = None;
                let active = (|| -> Option<bool> {
                    let mut req = client.get(format!("{qb_url}/api/v2/torrents/info"));
                    auth_cookie = downloader::qb_auth_cookie(&client, qb_url, &settings).ok()?;
                    if let Some(ref c) = auth_cookie {
                        req = req.header("Cookie", c);
                    }
                    let mut r = req.call().ok()?;
                    let rows: Value =
                        serde_json::from_str(&r.body_mut().read_to_string().ok()?).ok()?;
                    let arr = rows.as_array()?;
                    Some(arr.iter().any(is_qb_task_active))
                })();
                match active {
                    Some(false) => {
                        let start = idle_since.get_or_insert_with(std::time::Instant::now);
                        if start.elapsed() >= Duration::from_secs(limit) {
                            if qb.try_wait()?.is_some() {
                                let _ = service.kill();
                                service.wait()?;
                                return Ok(());
                            }
                            let mut stop = client.post(format!("{qb_url}/api/v2/app/shutdown"));
                            if let Some(ref c) = auth_cookie {
                                stop = stop.header("Cookie", c);
                            }
                            if stop
                                .send_empty()
                                .is_ok_and(|resp| resp.status().is_success())
                            {
                                let _ = service.kill();
                                let _ = service.wait();
                                return Ok(());
                            }
                            idle_since = None;
                        }
                    }
                    _ => idle_since = None,
                }
            }
        }
        std::thread::sleep(Duration::from_secs(15))
    }
}

#[test]
fn only_idle_downloads_can_trigger_shutdown() {
    for state in [
        "checkingUP",
        "checkingDL",
        "checkingResumeData",
        "moving",
        "allocating",
        "unknown",
        "",
    ] {
        assert!(is_qb_task_active(&json!({"state":state, "progress":1})));
    }
    assert!(!is_qb_task_active(
        &json!({"state":"stalledUP", "progress":1})
    ));
    assert_eq!(parse_loopback_port("http://localhost:8080/").unwrap(), 8080);
    for url in [
        "http://localhost:0",
        "http://localhost:8080/path",
        "http://localhost:8080@other:80",
    ] {
        assert!(parse_loopback_port(url).is_err());
    }
}
