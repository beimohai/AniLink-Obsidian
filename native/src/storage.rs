use super::*;
use sha1::{Digest, Sha1};

fn checked(db: &Connection) -> R<()> {
    let result: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if result != "ok" {
        return Err(format!("SQLite integrity: {result}").into());
    }
    Ok(())
}

pub fn open() -> R<Connection> {
    let cwd = std::env::current_dir()?.canonicalize()?;
    let legacy = cwd.join("library.sqlite");
    if !cwd.ends_with(".obsidian/plugins/anilink-lab") || !cfg!(windows) {
        return Ok(Connection::open(legacy)?);
    }
    let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("missing local profile")?);
    let key = format!(
        "{:x}",
        Sha1::digest(cwd.to_string_lossy().to_lowercase().as_bytes())
    );
    let dir = base.join("AniLinkLab").join(key);
    fs::create_dir_all(&dir)?;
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
            return Err("local SQLite missing, restore before reopening".into());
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
    let db = Connection::open(dest)?;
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
pub fn health(db: &Connection) -> R<Value> {
    checked(db)?;
    let stats: (i64, i64, i64) = db.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    })?;
    Ok(json!({"integrity":"ok","path":db.path(),"checkpoint":stats,"schema":2}))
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
