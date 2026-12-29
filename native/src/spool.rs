use super::*;
// Offline spool for the isolated downloader. An intent is accepted before any
// content is verified. Failed verifications remain retryable after restart.
pub fn spool_dir(cwd: &Path) -> PathBuf {
    cwd.join(".anilink-spool")
}

fn process_dir(
    db: &mut Connection,
    scan_dir: &Path,
    media_root: &Path,
    errors: &mut std::collections::BTreeMap<String, String>,
) -> R<()> {
    if !scan_dir.is_dir() {
        return Ok(());
    }
    for file in fs::read_dir(scan_dir)? {
        let name = file?.file_name().to_string_lossy().to_string();
        if name.ends_with(".torrent")
            && std::env::var_os("ANILINK_LAB_QB_PORT").is_some()
            && std::env::args().any(|s| s == "--daemon")
        {
            let result = (|| -> R<()> {
                let mut task = json!({"torrent":name});
                if let Some(hash) = torrent::single(scan_dir, &task)? {
                    let episode: Option<i64> = db.query_row(
                        "SELECT CASE WHEN COUNT(*)=1 THEN MIN(episode) END FROM releases WHERE hash=?",
                        [&hash],
                        |r| r.get(0),
                    )?;
                    if let Some(ep) = episode {
                        task["jobs"] = json!([{"hash":hash,"index":0,"episode":ep}]);
                        if !plan(db, media_root, &task)?
                            && downloader::tick(db, media_root, &mut task)?
                        {
                            torrent::bind(db, media_root, &task)?;
                        }
                    }
                    return Ok(());
                }
                // Multi-file torrent: only proceed when explicit per-file coordinates exist in task_files (never guess from filename).
                let hash = torrent::identity(scan_dir, &task)?;
                let jobs = {
                    let mut stmt = db.prepare(
                        "SELECT idx, episode FROM task_files WHERE lower(hash)=? AND episode>0 ORDER BY idx",
                    )?;
                    stmt.query_map([&hash], |r| {
                        Ok(json!({
                            "hash": hash,
                            "index": r.get::<_, i64>(0)?,
                            "episode": r.get::<_, i64>(1)?,
                        }))
                    })?
                    .collect::<Result<Vec<_>, _>>()?
                };
                if jobs.is_empty() {
                    return Err("multi-file torrent requires explicit per-file coordinates".into());
                }
                task["jobs"] = Value::Array(jobs);
                if !plan(db, media_root, &task)? && downloader::tick(db, media_root, &mut task)? {
                    torrent::bind(db, media_root, &task)?;
                }
                Ok(())
            })();
            if let Err(e) = result {
                errors.insert(name.clone(), e.to_string());
            }
        }
        if !name.ends_with(".task.json") {
            continue;
        }
        let result = (|| -> R<()> {
            let path = local(scan_dir, &name)?;
            if path.metadata()?.len() > 1048576 {
                return Err("oversized task".into());
            }
            let mut task: Value = serde_json::from_slice(&fs::read(path)?)?;
            let complete = plan(db, media_root, &task)?;
            if !complete && downloader::tick(db, media_root, &mut task)? {
                torrent::bind(db, media_root, &task)?;
            }
            Ok(())
        })();
        if let Err(e) = result {
            errors.insert(name, e.to_string());
        }
    }
    Ok(())
}

pub fn process_tasks(db: &mut Connection, cwd: &Path, root: &Path) -> R<()> {
    let mut errors = std::collections::BTreeMap::new();
    let dedicated = spool_dir(cwd);
    if dedicated.is_dir() {
        process_dir(db, &dedicated, root, &mut errors)?;
    }
    // Only scan media root for legacy .task.json/.torrent when media root is inside cwd (plugin-managed).
    if let Ok(cwd_canon) = cwd.canonicalize()
        && root.starts_with(&cwd_canon)
    {
        process_dir(db, root, root, &mut errors)?;
    }
    let old = db
        .prepare("SELECT name,reason FROM task_errors")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<std::collections::BTreeMap<_, _>, _>>()?;
    if old != errors {
        let tx = db.transaction()?;
        tx.execute("DELETE FROM task_errors", [])?;
        for (name, reason) in errors {
            tx.execute("INSERT INTO task_errors VALUES(?,?)", params![name, reason])?;
        }
        tx.commit()?;
    }
    Ok(())
}
