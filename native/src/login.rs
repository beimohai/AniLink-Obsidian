use super::*;
use std::process::{Command, Stdio};
pub fn launch() -> R<()> {
    let mut args = std::env::args().skip(2);
    let exe = PathBuf::from(args.next().ok_or("missing downloader")?).canonicalize()?;
    let origin = args.next().ok_or("missing origin")?;
    if !exe
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case("qbittorrent.exe"))
    {
        return Err("invalid downloader".into());
    }
    let dir = std::env::current_dir()?.canonicalize()?;
    if !dir.ends_with(".obsidian/plugins/anilink-lab") || !cfg!(windows) {
        return Err("unsupported lab path".into());
    }
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open("login.lock")?;
    lock.try_lock()?;
    let mut child = None;
    if std::net::TcpStream::connect_timeout(&"127.0.0.1:49187".parse()?, Duration::from_millis(500))
        .is_err()
    {
        let profile = dir.join("qb-profile");
        fs::create_dir_all(&profile)?;
        if !profile.canonicalize()?.starts_with(&dir) {
            return Err("invalid profile".into());
        }
        child = Some(
            Command::new(exe)
                .arg(format!(
                    "--profile={}",
                    profile.to_string_lossy().trim_start_matches(r"\\?\")
                ))
                .args(["--no-splash", "--webui-port=49187"])
                .stdin(Stdio::null())
                .spawn()?,
        );
    }
    let mut daemon = Command::new(std::env::current_exe()?);
    daemon
        .arg("--daemon")
        .env("ANILINK_LAB_QB_PORT", "49187")
        .env_remove("ANILINK_LAB_RSS_ORIGIN")
        .env_remove("ANILINK_LAB_IDLE_SECONDS");
    if origin != "-" {
        daemon.env("ANILINK_LAB_RSS_ORIGIN", origin);
    }
    let mut service = daemon.spawn()?;
    loop {
        if let Some(status) = service.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err("service exited".into())
            };
        }
        if let Some(qb) = child.as_mut()
            && qb.try_wait()?.is_some()
        {
            let _ = service.kill();
            service.wait()?;
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(3))
    }
}
