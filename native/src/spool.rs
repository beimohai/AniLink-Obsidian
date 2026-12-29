use super::*;
// Offline spool for the isolated downloader. An intent is accepted before any
// content is verified. Failed verifications remain retryable after restart.
pub fn process_tasks(db: &mut Connection, root: &Path) -> R<()> {
    let mut errors = std::collections::BTreeMap::new();
    for file in fs::read_dir(root)? {
        let name = file?.file_name().to_string_lossy().to_string();
        if name.ends_with(".torrent")
            && std::env::var_os("ANILINK_LAB_QB_PORT").is_some()
            && std::env::args().any(|s| s == "--daemon")
        {
            let result = (|| -> R<()> {
                let mut task = json!({"torrent":name});
                let Some(hash) = torrent::single(root, &task)? else {
                    return Ok(());
                };
                let episode: Option<i64> = db.query_row(
                    "SELECT CASE WHEN COUNT(*)=1 THEN MIN(episode) END FROM releases WHERE hash=?",
                    [&hash],
                    |r| r.get(0),
                )?;
                if let Some(ep) = episode {
                    task["jobs"] = json!([{"hash":hash,"index":0,"episode":ep}]);
                    if !plan(db, root, &task)? && downloader::tick(db, root, &mut task)? {
                        torrent::bind(db, root, &task)?;
                    }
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
            let path = local(root, &name)?;
            if path.metadata()?.len() > 1048576 {
                return Err("oversized task".into());
            }
            let mut task: Value = serde_json::from_slice(&fs::read(path)?)?;
            let complete = plan(db, root, &task)?;
            if !complete && downloader::tick(db, root, &mut task)? {
                torrent::bind(db, root, &task)?;
            }
            Ok(())
        })();
        if let Err(e) = result {
            errors.insert(name, e.to_string());
        }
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
