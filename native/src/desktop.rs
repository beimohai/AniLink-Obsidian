use super::*;
use std::collections::{HashMap, HashSet};
use std::path::Component;

pub fn initialize(db: &mut Connection) -> R<()> {
    let tx = db.transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS submission_retry(hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL, due INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS feed_plan(subject INTEGER,episode INTEGER, resource TEXT NOT NULL, PRIMARY KEY(subject,episode));
    CREATE TABLE IF NOT EXISTS task_receipts(subject INTEGER, hash TEXT, episode INTEGER NOT NULL, single_video INTEGER NOT NULL, PRIMARY KEY(subject,hash));
    CREATE TABLE IF NOT EXISTS task_files(subject INTEGER,hash TEXT,idx INTEGER,episode INTEGER NOT NULL,size INTEGER NOT NULL,manual INTEGER NOT NULL,PRIMARY KEY(subject,hash,idx));
    CREATE INDEX IF NOT EXISTS ix_files_task ON files(hash,idx,episode);
    CREATE INDEX IF NOT EXISTS ix_files_verified ON files(path) WHERE episode>0 AND hash IS NOT NULL AND idx>=0;")?;
    tx.commit()?;
    Ok(())
}
fn id(v: &Value) -> R<i64> {
    Ok(v.as_i64().filter(|v| *v > 0).ok_or("invalid id")?)
}
fn hash(v: &Value) -> R<String> {
    Ok(v.as_str()
        .filter(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("invalid hash")?
        .to_ascii_lowercase())
}
// Feed classification (including SP and theatrical releases) belongs to the shared rules.
// Persist opaque resource digests only. A seen item is not a download receipt.
fn plan(db: &mut Connection, q: &Value) -> R<Value> {
    let subject = id(&q["subject"])?;
    let tx = db.transaction()?;
    let mut previous = HashMap::new();
    {
        let mut stmt = tx.prepare("SELECT episode,resource FROM feed_plan WHERE subject=?")?;
        for row in stmt.query_map([subject], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })? {
            let (e, key) = row?;
            previous.insert(e, key);
        }
    }
    let mut owners = HashMap::new();
    let mut ambiguous = HashSet::new();
    let mut rows = vec![];
    for (index, row) in q["rows"].as_array().ok_or("rows")?.iter().enumerate() {
        let episode = id(&row["episode"])?;
        let resource = hash(&row["resource"])?;
        if owners
            .insert(resource.clone(), episode)
            .is_some_and(|old| old != episode)
        {
            ambiguous.insert(resource.clone());
        }
        rows.push((index, episode, resource));
    }
    let mut taken = HashSet::new();
    let mut schedule = vec![];
    for (index, episode, key) in rows {
        if ambiguous.contains(&key) || !taken.insert(episode) {
            continue;
        }
        let changed = previous.remove(&episode).as_ref() != Some(&key);
        if changed {
            tx.execute(
                "INSERT OR REPLACE INTO feed_plan VALUES(?,?,?)",
                params![subject, episode, key],
            )?;
        }
        schedule.push(json!({"index":index,"changed":changed}));
    }
    for stale in previous.keys() {
        tx.execute(
            "DELETE FROM feed_plan WHERE subject=? AND episode=?",
            params![subject, stale],
        )?;
    }
    tx.commit()?;
    schedule.sort_by_key(|row| row["changed"] != true);
    Ok(Value::Array(schedule))
}
fn receipt(db: &mut Connection, q: &Value) -> R<Value> {
    let subject = id(&q["subject"])?;
    let tx = db.transaction()?;
    let mut found = HashSet::new();
    for raw in q["hashes"].as_array().ok_or("hashes")? {
        let key = hash(raw)?;
        if !q["episode"].is_null() {
            let ep = id(&q["episode"])?;
            if q["strict"]==true && tx.query_row("SELECT EXISTS(SELECT 1 FROM task_receipts WHERE hash=? AND (subject<>? OR episode<>?))",params![key,subject,ep],|r|r.get::<_,bool>(0))?{return Err("conflicting task identity".into())}
            tx.execute("INSERT INTO task_receipts VALUES(?,?,?,?) ON CONFLICT(subject,hash) DO UPDATE SET episode=CASE WHEN episode=excluded.episode THEN episode ELSE 0 END,single_video=MAX(single_video,excluded.single_video)",params![subject,key,ep,q["single"].as_bool().unwrap_or(false)])?;
        }
        let mut stmt = tx
            .prepare("SELECT episode,single_video FROM task_receipts WHERE subject=? AND hash=?")?;
        for row in stmt.query_map(params![subject, key], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?))
        })? {
            found.insert(row?);
        }
    }
    tx.commit()?;
    if found.len() == 1
        && let Some((episode, single)) = found.into_iter().next()
        && episode > 0
    {
        return Ok(json!({"episode":episode,"single":single}));
    }
    Ok(Value::Null)
}
// Keep task coordinates separate from piece-verified files. Do not promote
// a downloader report to a content verification or store the local pathname.
fn coordinates(db: &mut Connection, q: &Value) -> R<Value> {
    let subject = id(&q["subject"])?;
    let hash = hash(&q["hash"])?;
    let tx = db.transaction()?;
    if let Some(rows) = q["rows"].as_array() {
        let mut seen = HashSet::new();
        for row in rows {
            let idx = row["index"].as_i64().filter(|n| *n >= 0).ok_or("index")?;
            if !seen.insert(idx) {
                return Err("duplicate task index".into());
            }
            let ep = id(&row["episode"])?;
            let size = id(&row["size"])?;
            let manual = row["manual"].as_bool().unwrap_or(false);
            tx.execute(
                "INSERT INTO task_files VALUES(?,?,?,?,?,?) ON CONFLICT(subject,hash,idx)
              DO UPDATE SET episode=excluded.episode,size=excluded.size,manual=excluded.manual
              WHERE (excluded.manual OR (NOT manual AND episode=excluded.episode))
              AND (episode!=excluded.episode OR size!=excluded.size OR manual!=excluded.manual)",
                params![subject, hash, idx, ep, size, manual],
            )?;
        }
    }
    let result = {
        let mut stmt=tx.prepare("SELECT idx,episode,size,manual FROM task_files WHERE subject=? AND hash=? ORDER BY idx")?;
        stmt.query_map(params![subject,hash],|row|Ok(json!({"index":row.get::<_,i64>(0)?,"episode":row.get::<_,i64>(1)?,"size":row.get::<_,i64>(2)?,"manual":row.get::<_,bool>(3)?})))?.collect::<Result<Vec<_>,_>>()?
    };
    tx.commit()?;
    Ok(Value::Array(result))
}
fn checked(root: &Path, relative: &str) -> R<PathBuf> {
    let mut path = root.to_path_buf();
    for part in Path::new(relative).components() {
        let Component::Normal(part) = part else {
            return Err("invalid relative path".into());
        };
        path.push(part);
        if path.symlink_metadata()?.file_type().is_symlink() {
            return Err("linked media path".into());
        }
    }
    if !path.canonicalize()?.starts_with(root) {
        return Err("outside media root".into());
    }
    Ok(path)
}
fn media(cwd: &Path, root: &Path, q: &Value) -> R<Value> {
    let base = if q["cache"] == true {
        let folder = storage::cache_root(cwd)?;
        if !folder.exists() {
            return Err("cache directory missing".into());
        }
        if folder.symlink_metadata()?.file_type().is_symlink() || folder.canonicalize()? != folder {
            return Err("unsafe cache".into());
        }
        folder
    } else {
        root.to_owned()
    };
    if let Some(expected_root_id) = q["rootId"].as_str().filter(|s| !s.is_empty()) {
        let actual_root_id = storage::root_id(&base);
        if expected_root_id != actual_root_id {
            return Err("media root mismatch".into());
        }
    }
    let path = checked(&base, q["path"].as_str().ok_or("path")?)?;
    let op = q["action"].as_str().ok_or("action")?;
    if op == "entries" {
        let mut items = vec![];
        for entry in fs::read_dir(path)? {
            let e = entry?;
            let kind = e.file_type()?;
            if kind.is_file() || kind.is_dir() {
                items.push(
                    json!({"name":e.file_name().to_str().ok_or("name")?,"directory":kind.is_dir()}),
                );
            }
        }
        return Ok(Value::Array(items));
    }
    if path == base {
        return Err("protected media root".into());
    }
    if op == "rmdir" {
        fs::remove_dir(path)?;
        return Ok(Value::Null);
    }
    let m = path.metadata()?;
    if !m.is_file()
        || Some(m.len()) != q["size"].as_u64()
        || m.modified()?
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
            .to_string()
            != q["stamp"]
    {
        return Err("media changed".into());
    }
    match op {
        "unlink" => fs::remove_file(path)?,
        "replaceCache" if q["cache"] == true => {
            let target = checked(&base, q["target"].as_str().ok_or("target")?)?;
            let name = target.file_name().and_then(|s| s.to_str()).ok_or("name")?;
            if !target.is_file()
                || target.parent() != path.parent()
                || !path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|tmp| {
                        tmp.starts_with(&format!("{name}.")) && tmp.ends_with(".part")
                    })
            {
                return Err("invalid cache replacement".into());
            }
            fs::rename(path, target)?;
        }
        "move" => {
            let dest = Path::new(q["target"].as_str().ok_or("target")?);
            if !dest.components().all(|c| matches!(c, Component::Normal(_))) {
                return Err("invalid target".into());
            }
            let folder = checked(&base, dest.parent().and_then(Path::to_str).ok_or("folder")?)?;
            let target = folder.join(dest.file_name().ok_or("name")?);
            // No overwrite even if another writer creates the target after validation.
            fs::hard_link(&path, target)?;
            fs::remove_file(path)?;
        }
        _ => return Err("invalid operation".into()),
    }
    Ok(Value::Null)
}
fn cancel_receipt(db: &mut Connection, q: &Value) -> R<Value> {
    let subject = id(&q["subject"])?;
    let key = hash(&q["hash"])?;
    let tx = db.transaction()?;
    let verified: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM files WHERE hash=? AND episode>0)",
        [&key],
        |r| r.get(0),
    )?;
    if verified {
        return Err("cannot cancel already verified file binding".into());
    }
    let removed = tx.execute(
        "DELETE FROM task_receipts WHERE subject=? AND hash=?",
        params![subject, &key],
    )?;
    tx.execute(
        "UPDATE jobs SET state='cancelled' WHERE hash=? AND state<>'verified'",
        [&key],
    )?;
    tx.execute("DELETE FROM submission_retry WHERE hash=?", [&key])?;
    tx.commit()?;
    Ok(json!({"cancelled": removed > 0}))
}

pub fn handle(db: &mut Connection, cwd: &Path, root: &Path, q: &Value) -> R<Value> {
    match q["op"].as_str() {
        Some("subjectReceipts") => {
            let mut stmt=db.prepare_cached("SELECT hash,episode FROM task_receipts WHERE subject=? AND episode>0 AND length(hash)=40")?;
            let rows = stmt
                .query_map([id(&q["subject"])?], |r| {
                    Ok(json!([r.get::<_, String>(0)?, r.get::<_, i64>(1)?]))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(rows))
        }
        Some("planFeed") => plan(db, q),
        Some("coordinates") => coordinates(db, q),
        Some("receipt") => receipt(db, q),
        Some("cancelReceipt") => cancel_receipt(db, q),
        Some("media") => media(cwd, root, q),
        _ => Err("unknown desktop operation".into()),
    }
}
