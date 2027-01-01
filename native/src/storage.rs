use super::*;
use sha1::{Digest, Sha1};

fn checked(db: &Connection) -> R<()> {
    let result: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if result != "ok" {
        return Err(format!("SQLite integrity: {result}").into());
    }
    Ok(())
}

fn local_data_root(app_dir: &str) -> R<PathBuf> {
    if let Some(custom) = std::env::var_os("ANILINK_DATA_DIR").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(custom));
    }
    #[cfg(windows)]
    {
        let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("missing local profile")?);
        Ok(base.join(app_dir))
    }
    #[cfg(target_os = "macos")]
    {
        let home = PathBuf::from(std::env::var_os("HOME").ok_or("missing HOME")?);
        Ok(home
            .join("Library")
            .join("Application Support")
            .join(app_dir))
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
            return Ok(PathBuf::from(xdg).join(app_dir));
        }
        let home = PathBuf::from(std::env::var_os("HOME").ok_or("missing HOME")?);
        Ok(home.join(".local").join("share").join(app_dir))
    }
}

fn should_use_local_store(cwd: &Path) -> bool {
    if std::env::var_os("ANILINK_DATA_DIR").is_some_and(|v| !v.is_empty())
        || std::env::var("ANILINK_STORAGE_MODE").is_ok_and(|v| v == "local")
    {
        return true;
    }
    if cwd.ends_with(".obsidian/plugins/anilink-lab") || cwd.ends_with(".obsidian/plugins/anilink")
    {
        return true;
    }
    let in_plugins = cwd
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("plugins"));
    in_plugins && cwd.join("manifest.json").is_file()
}

fn app_dir_name(cwd: &Path) -> String {
    if let Ok(val) = std::env::var("ANILINK_APP_DIR")
        && !val.trim().is_empty()
    {
        return val.trim().to_owned();
    }
    if cwd
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("anilink-lab"))
    {
        "AniLinkLab".to_owned()
    } else {
        "AniLink".to_owned()
    }
}

fn path_key(cwd: &Path) -> String {
    format!(
        "{:x}",
        Sha1::digest(cwd.to_string_lossy().to_lowercase().as_bytes())
    )
}

fn resolve_vault_dir(base: &Path, cwd: &Path) -> R<PathBuf> {
    let legacy_key = path_key(cwd);
    let legacy_dir = base.join(&legacy_key);
    let id_file = cwd.join(".anilink-vault-id");
    let vault_id = if id_file.is_file() {
        let raw = fs::read_to_string(&id_file)?.trim().to_owned();
        if raw.len() >= 16 && raw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            raw
        } else {
            legacy_key.clone()
        }
    } else {
        let chosen = if legacy_dir.join("library.sqlite").try_exists()?
            || legacy_dir.join("installed").try_exists()?
        {
            legacy_key.clone()
        } else {
            let now = std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            format!(
                "{:x}",
                Sha1::digest(
                    format!("{}|{}|{now}", cwd.to_string_lossy(), std::process::id()).as_bytes()
                )
            )
        };
        fs::write(&id_file, format!("{chosen}\n"))
            .map_err(|e| format!("cannot persist vault id in {}: {e}", id_file.display()))?;
        chosen
    };
    let primary = base.join(&vault_id);
    let owner_file = primary.join("owner.txt");
    if owner_file.is_file() {
        let owner = fs::read_to_string(&owner_file).unwrap_or_default();
        let owner = owner.trim();
        let current = cwd.to_string_lossy();
        if !owner.is_empty() && !owner.eq_ignore_ascii_case(&current) {
            // If the previous vault path still exists on disk, this is a clone:
            // mint and persist an independent vault id so moving the original later never reconnects.
            if Path::new(owner).exists() {
                let clone_id = format!("{vault_id}-{}", &legacy_key[..12]);
                let clone_dir = base.join(&clone_id);
                fs::create_dir_all(&clone_dir)?;
                fs::write(&id_file, format!("{clone_id}\n"))
                    .map_err(|e| format!("cannot persist clone vault id: {e}"))?;
                fs::write(clone_dir.join("owner.txt"), format!("{current}\n"))
                    .map_err(|e| format!("cannot persist clone owner: {e}"))?;
                return Ok(clone_dir);
            }
        }
    }
    fs::create_dir_all(&primary)?;
    fs::write(&owner_file, format!("{}\n", cwd.to_string_lossy()))
        .map_err(|e| format!("cannot persist vault owner: {e}"))?;
    if let Some(dev) = std::env::var_os("ANILINK_DEVICE_FILE").filter(|v| !v.is_empty()) {
        let _ = fs::write(
            primary.join("device-file.txt"),
            format!("{}\n", PathBuf::from(dev).display()),
        );
    }
    Ok(primary)
}

pub fn load_device_settings(cwd: &Path) -> Value {
    let read_file = |p: &Path| -> Option<Value> {
        let raw = fs::read_to_string(p).ok()?;
        let doc = serde_json::from_str::<Value>(&raw).ok()?;
        Some(doc["settings"].clone())
    };
    if let Some(explicit) = std::env::var_os("ANILINK_DEVICE_FILE").filter(|v| !v.is_empty())
        && let Some(val) = read_file(Path::new(&explicit))
    {
        return val;
    }
    let app = app_dir_name(cwd);
    let Ok(base) = local_data_root(&app) else {
        return Value::Null;
    };
    if let Ok(vid) = fs::read_to_string(cwd.join(".anilink-vault-id"))
        && let Ok(ptr) = fs::read_to_string(base.join(vid.trim()).join("device-file.txt"))
        && let Some(val) = read_file(Path::new(ptr.trim()))
    {
        return val;
    }
    Value::Null
}

// Windows canonicalization can produce both verbatim drive paths and UNC paths.
// Removing just the prefix from a UNC path would make it relative.
pub fn external_path(path: &str) -> String {
    if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    if let Some(drive) = path.strip_prefix(r"\\?\")
        && drive.as_bytes().get(1..3) == Some(b":\\")
    {
        return drive.to_owned();
    }
    path.to_owned()
}

pub fn root_id(root: &Path) -> String {
    let normalized = external_path(&root.to_string_lossy());
    #[cfg(windows)]
    let normalized = normalized.to_lowercase();
    format!("{:x}", Sha1::digest(normalized.as_bytes()))
}

#[test]
fn external_paths_keep_absolute_roots() {
    assert_eq!(
        external_path(r"\\?\UNC\nas\share\动画"),
        r"\\nas\share\动画"
    );
    assert_eq!(external_path(r"\\?\D:\Anime"), r"D:\Anime");
    for p in [r"\\nas\share", "/Volumes/Anime", r"\\?\Volume{test}\"] {
        assert_eq!(external_path(p), p);
    }
    #[cfg(not(windows))]
    assert_ne!(root_id(Path::new("/a")), root_id(Path::new("/A")));
}

pub fn cache_root(cwd: &Path) -> R<PathBuf> {
    let cwd_canon = cwd.canonicalize()?;
    let cache = cwd_canon.join("media-cache");
    if cache.exists() {
        if cache.symlink_metadata()?.file_type().is_symlink() {
            return Err("unsafe cache".into());
        }
        let canon = cache.canonicalize()?;
        if !canon.starts_with(&cwd_canon) {
            return Err("unsafe cache".into());
        }
        return Ok(canon);
    }
    Ok(cache)
}

pub fn roots_info(cwd: &Path, root: &Path, offline: bool) -> R<Value> {
    let media_display = external_path(&root.to_string_lossy());
    let cache = cache_root(cwd)?;
    let cache_display = external_path(&cache.to_string_lossy());
    Ok(json!({
        "mediaRoot": media_display,
        "mediaRootId": root_id(root),
        "cacheRoot": cache_display,
        "cacheRootId": root_id(&cache),
        "offline": offline,
    }))
}

pub struct MediaRootState {
    pub path: PathBuf,
    pub offline: bool,
}

fn configured_root(path: PathBuf) -> R<MediaRootState> {
    // A missing volume, foreign path or replacement link is not a new library.
    let offline = !path.is_absolute()
        || !path
            .symlink_metadata()
            .is_ok_and(|entry| entry.is_dir() && !entry.is_symlink());
    Ok(MediaRootState {
        path: if offline { path } else { path.canonicalize()? },
        offline,
    })
}

pub fn resolve_media_root(cwd: &Path) -> R<MediaRootState> {
    if let Some(custom) = std::env::var_os("ANILINK_MEDIA_ROOT").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(&custom);
        if !p.is_absolute() {
            return Err("invalid media root".into());
        }
        return configured_root(p);
    }
    if std::env::var("ANILINK_CHANNEL").is_ok_and(|v| v == "prod") {
        let settings = load_device_settings(cwd);
        if let Some(root_str) = settings["downloadRoot"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return configured_root(PathBuf::from(root_str));
        }
    }
    fs::create_dir_all(cwd.join("media"))?;
    let root = cwd.join("media").canonicalize()?;
    if !root.starts_with(cwd.canonicalize()?) {
        return Err("unsafe media root".into());
    }
    Ok(MediaRootState {
        path: root,
        offline: false,
    })
}

pub fn open() -> R<Connection> {
    let cwd = std::env::current_dir()?.canonicalize()?;
    let legacy = cwd.join("library.sqlite");
    if !should_use_local_store(&cwd) {
        let db = Connection::open(legacy)?;
        db.busy_timeout(Duration::from_secs(4))?;
        checked(&db)?;
        return Ok(db);
    }
    let base = local_data_root(&app_dir_name(&cwd))?;
    let dir = resolve_vault_dir(&base, &cwd)?;
    install(&dir, &legacy)
}

fn install(dir: &Path, legacy: &Path) -> R<Connection> {
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("migration.lock"))?;
    lock.lock()?;
    let dest = dir.join("library.sqlite");
    let marker = dir.join("installed");
    if !dest.try_exists()? {
        if marker.try_exists()? {
            return Err(format!(
                "local SQLite missing at {}, restore before reopening",
                dest.display()
            )
            .into());
        }
        if legacy.try_exists()? {
            let tmp = dir.join("import.tmp");
            if tmp.try_exists()? {
                fs::remove_file(&tmp)?
            }
            let old =
                Connection::open_with_flags(legacy, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            old.execute(
                "VACUUM INTO ?1",
                [tmp.to_str().ok_or("invalid destination")?],
            )?;
            checked(&Connection::open(&tmp)?)?;
            fs::rename(tmp, &dest)?;
        }
    }
    let db = Connection::open(&dest)?;
    db.busy_timeout(Duration::from_secs(4))?;
    checked(&db)?;
    if !marker.try_exists()? {
        fs::write(marker, b"1")?
    }
    Ok(db)
}
pub fn init(db: &mut Connection) -> R<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > 2 {
        return Err("newer SQLite schema".into());
    }
    tx.execute_batch("CREATE TABLE IF NOT EXISTS file_clock(id INTEGER PRIMARY KEY CHECK(id=1),rev INTEGER NOT NULL);
 INSERT OR IGNORE INTO file_clock VALUES(1,0);
 CREATE TABLE IF NOT EXISTS task_errors(name TEXT PRIMARY KEY,reason TEXT NOT NULL);
 PRAGMA user_version=2;")?;
    for (op, cond) in [
        ("INSERT", ""),
        ("DELETE", ""),
        (
            "UPDATE",
            "WHEN OLD.path IS NOT NEW.path OR OLD.size IS NOT NEW.size OR OLD.stamp IS NOT NEW.stamp OR OLD.episode IS NOT NEW.episode OR OLD.hash IS NOT NEW.hash OR OLD.idx IS NOT NEW.idx",
        ),
    ] {
        tx.execute_batch(&format!("CREATE TRIGGER IF NOT EXISTS files_{op} AFTER {op} ON files {cond} BEGIN UPDATE file_clock SET rev=rev+1 WHERE id=1; END;"))?;
    }
    tx.commit()?;
    Ok(())
}
fn shelf_revision(db: &Connection) -> i64 {
    db.query_row("SELECT revision FROM shelf_meta WHERE id=1", [], |r| {
        r.get(0)
    })
    .unwrap_or(0)
}

fn write_health_sidecar(db: &Connection, backup_path: Option<&Path>) {
    let Some(db_path) = db.path().map(PathBuf::from) else {
        return;
    };
    let Some(dir) = db_path.parent() else {
        return;
    };
    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let existing_bak = dir.join("library.sqlite.bak");
    let resolved_bak =
        backup_path.or_else(|| existing_bak.is_file().then_some(existing_bak.as_path()));
    let info = json!({
        "path": db_path,
        "schema": 2,
        "revision": shelf_revision(db),
        "updatedAt": now,
        "backupPath": resolved_bak
    });
    let tmp = dir.join("health.json.tmp");
    if let Ok(bytes) = serde_json::to_vec_pretty(&info)
        && fs::write(&tmp, bytes).is_ok()
    {
        let _ = fs::rename(&tmp, dir.join("health.json"));
    }
}

pub fn backup(db: &Connection) -> R<Value> {
    checked(db)?;
    let db_path = db
        .path()
        .map(PathBuf::from)
        .ok_or("in-memory database cannot be backed up")?;
    let dir = db_path.parent().ok_or("invalid database directory")?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("backup.lock"))?;
    lock.lock()?;
    let tmp = dir.join("library.sqlite.bak.tmp");
    let bak = dir.join("library.sqlite.bak");
    let prev = dir.join("library.sqlite.bak.prev");
    if tmp.try_exists()? {
        fs::remove_file(&tmp)?;
    }
    db.execute(
        "VACUUM INTO ?1",
        [tmp.to_str().ok_or("invalid backup path")?],
    )?;
    checked(&Connection::open(&tmp)?)?;
    // Two-generation rotation: keep previous valid backup in .bak.prev before replacing .bak.
    if bak.try_exists()? {
        if prev.try_exists()? {
            let _ = fs::remove_file(&prev);
        }
        fs::rename(&bak, &prev)?;
    }
    if let Err(e) = fs::rename(&tmp, &bak) {
        if !bak.try_exists().unwrap_or(false) && prev.try_exists().unwrap_or(false) {
            let _ = fs::rename(&prev, &bak);
        }
        return Err(e.into());
    }
    write_health_sidecar(db, Some(&bak));
    Ok(json!({
        "backupPath": bak,
        "previousBackupPath": prev.is_file().then_some(prev),
        "revision": shelf_revision(db),
        "integrity": "ok"
    }))
}

pub fn recovery_info(db: &Connection) -> R<Value> {
    let integrity = match checked(db) {
        Ok(()) => "ok".to_owned(),
        Err(e) => e.to_string(),
    };
    let db_path = db.path().map(PathBuf::from);
    let dir = db_path.as_deref().and_then(Path::parent);
    let backup_path = dir.map(|d| d.join("library.sqlite.bak"));
    let has_backup = backup_path.as_ref().is_some_and(|p| p.is_file());
    let last_healthy = dir
        .and_then(|d| fs::read_to_string(d.join("health.json")).ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    Ok(json!({
        "path": db_path,
        "integrity": integrity,
        "schema": 2,
        "revision": shelf_revision(db),
        "hasBackup": has_backup,
        "backupPath": if has_backup { backup_path } else { None },
        "lastHealthy": last_healthy,
        "scope": "shelf_meta, shelf_rows, files, jobs, releases, coordinates, receipts, mikan_cache"
    }))
}

pub fn health(db: &Connection) -> R<Value> {
    checked(db)?;
    let stats: (i64, i64, i64) = db.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    })?;
    write_health_sidecar(db, None);
    Ok(
        json!({"integrity":"ok","path":db.path(),"checkpoint":stats,"schema":2,"revision":shelf_revision(db)}),
    )
}

pub fn diagnostics(db: &Connection) -> R<Value> {
    let mut stmt=db.prepare("SELECT j.hash,j.idx,j.episode,CASE WHEN j.state='verified' AND f.path IS NULL THEN 'missing' ELSE j.state END,f.path FROM jobs j LEFT JOIN files f ON f.hash=j.hash AND f.idx=j.idx AND f.episode=j.episode ORDER BY j.rowid DESC LIMIT 100")?;
    let tasks=stmt.query_map([],|r|Ok(json!({"hash":r.get::<_,String>(0)?,"index":r.get::<_,i64>(1)?,"episode":r.get::<_,i64>(2)?,"state":r.get::<_,String>(3)?,"path":r.get::<_,Option<String>>(4)?})))?.collect::<Result<Vec<_>,_>>()?;
    let mut stmt = db.prepare("SELECT name,reason FROM task_errors ORDER BY name LIMIT 100")?;
    let errors = stmt
        .query_map([], |r| {
            Ok(json!({"source":r.get::<_,String>(0)?,"reason":r.get::<_,String>(1)?}))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"tasks":tasks,"errors":errors}))
}
#[test]
fn migrate_and_reopen() -> R<()> {
    let dir = std::env::temp_dir().join(format!(
        "anilink-db-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
    ));
    fs::create_dir(&dir)?;
    let old = dir.join("old.sqlite");
    let db = Connection::open(&old)?;
    db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE t(x); INSERT INTO t VALUES(1);")?;
    let new = install(&dir, &old)?;
    assert_eq!(
        new.query_row("SELECT x FROM t", [], |r| r.get::<_, i64>(0))?,
        1
    );
    drop(new);
    drop(db);
    fs::remove_file(dir.join("library.sqlite"))?;
    assert!(install(&dir, &old).is_err());
    fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn vault_rename_reuses_db_and_clone_isolates() -> R<()> {
    let root = std::env::temp_dir().join(format!(
        "anilink-vault-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
    ));
    let base = root.join("local-data");
    let v1 = root.join("vault-a").join("plugins").join("anilink");
    let v2 = root.join("vault-renamed").join("plugins").join("anilink");
    let v3 = root.join("vault-clone").join("plugins").join("anilink");
    fs::create_dir_all(&v1)?;
    let d1 = resolve_vault_dir(&base, &v1)?;
    let db = install(&d1, &v1.join("library.sqlite"))?;
    db.execute_batch("CREATE TABLE t(x); INSERT INTO t VALUES(42);")?;
    let bak = backup(&db)?;
    assert_eq!(bak["integrity"], "ok");
    let info = recovery_info(&db)?;
    assert_eq!(info["hasBackup"], true);
    db.execute("UPDATE t SET x=43", [])?;
    let rotated = backup(&db)?;
    for (key, expected) in [("backupPath", 43), ("previousBackupPath", 42)] {
        let copy = Connection::open_with_flags(
            rotated[key].as_str().unwrap(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        checked(&copy)?;
        assert_eq!(
            copy.query_row("SELECT x FROM t", [], |row| row.get::<_, i64>(0))?,
            expected
        );
        assert!(copy.execute("DELETE FROM t", []).is_err());
    }
    drop(db);
    // Simulate vault rename: move v1 -> v2 (v1 no longer exists).
    fs::create_dir_all(v2.parent().unwrap())?;
    fs::rename(&v1, &v2)?;
    let d2 = resolve_vault_dir(&base, &v2)?;
    assert_eq!(d1, d2);
    // Simulate vault clone: copy .anilink-vault-id to v3 while v2 still exists.
    fs::create_dir_all(&v3)?;
    fs::copy(v2.join(".anilink-vault-id"), v3.join(".anilink-vault-id"))?;
    let d3 = resolve_vault_dir(&base, &v3)?;
    assert_ne!(d2, d3);
    // Corrupted SQLite must fail open without overwriting.
    let corrupt_dir = root.join("corrupt");
    fs::create_dir_all(&corrupt_dir)?;
    fs::write(corrupt_dir.join("library.sqlite"), b"not a sqlite file")?;
    assert!(install(&corrupt_dir, &corrupt_dir.join("legacy.sqlite")).is_err());
    assert_eq!(
        fs::read(corrupt_dir.join("library.sqlite"))?,
        b"not a sqlite file"
    );
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn device_settings_never_fall_back_to_other_vault() -> R<()> {
    let root = std::env::temp_dir().join(format!(
        "anilink-dev-iso-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
    ));
    let base = root.join("local-data");
    let vault_a = root.join("vault-a").join("plugins").join("anilink");
    let vault_b = root.join("vault-b").join("plugins").join("anilink");
    fs::create_dir_all(&vault_a)?;
    fs::create_dir_all(&vault_b)?;
    let dir_a = resolve_vault_dir(&base, &vault_a)?;
    let dir_b = resolve_vault_dir(&base, &vault_b)?;
    let dev_a = base.join("aaaa.device.json");
    let dev_b = base.join("bbbb.device.json");
    fs::write(&dev_a, r#"{"settings":{"qbUser":"alice"}}"#)?;
    fs::write(&dev_b, r#"{"settings":{"qbUser":"bob"}}"#)?;
    fs::write(
        dir_a.join("device-file.txt"),
        format!("{}\n", dev_a.display()),
    )?;
    fs::write(
        dir_b.join("device-file.txt"),
        format!("{}\n", dev_b.display()),
    )?;
    // Remove vault A's device file -> A must NOT read B's device file.
    fs::remove_file(&dev_a)?;
    let loaded = load_device_settings(&vault_a);
    assert!(loaded.is_null(), "expected Null, got {loaded}");
    fs::remove_dir_all(root)?;
    Ok(())
}
