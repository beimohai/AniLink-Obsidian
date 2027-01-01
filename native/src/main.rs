#![cfg_attr(windows, windows_subsystem = "windows")]
mod audio;
mod desktop;
mod downloader;
mod library;
mod login;
mod mikan;
mod rss;
mod spool;
mod storage;
mod torrent;
use notify::Watcher;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};
type R<T> = Result<T, Box<dyn std::error::Error>>;
fn local(root: &Path, name: &str) -> R<PathBuf> {
    let path = root.join(name).canonicalize()?;
    if !path.starts_with(root) || !path.is_file() {
        return Err("outside media root".into());
    }
    Ok(path)
}
fn video(path: &Path) -> bool {
    path.extension()
        .and_then(|v| v.to_str())
        .is_some_and(|ext| {
            ["mp4", "mkv", "webm", "avi", "mov", "m4v"]
                .iter()
                .any(|v| ext.eq_ignore_ascii_case(v))
        })
}
fn stage_files(batch: &[PathBuf], root: &Path, db: &Connection) -> R<()> {
    if batch.is_empty() {
        return Ok(());
    }
    let workers = if batch.len() < 64 {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(4))
    };
    let inspect = |paths: &[PathBuf]| {
        paths
            .iter()
            .map(|p| p.symlink_metadata())
            .collect::<io::Result<Vec<_>>>()
    };
    let stats = if workers == 1 {
        inspect(batch)?
    } else {
        std::thread::scope(|scope| -> io::Result<Vec<_>> {
            let handles = batch
                .chunks(batch.len().div_ceil(workers))
                .map(|chunk| scope.spawn(move || inspect(chunk)))
                .collect::<Vec<_>>();
            let mut out = Vec::with_capacity(batch.len());
            for h in handles {
                out.extend(
                    h.join()
                        .map_err(|_| io::Error::other("scan worker failed"))??,
                );
            }
            Ok(out)
        })?
    };
    let mut insert = db.prepare_cached("INSERT INTO seen VALUES(?,?,?)")?;
    for (path, m) in batch.iter().zip(stats) {
        stage_entry(&mut insert, root, path, &m)?;
    }
    Ok(())
}
fn stage_entry(
    insert: &mut rusqlite::Statement<'_>,
    root: &Path,
    path: &Path,
    m: &fs::Metadata,
) -> R<()> {
    if !m.is_file() {
        return Ok(());
    }
    let name = path.strip_prefix(root)?.to_str().ok_or("invalid path")?;
    let stamp = m
        .modified()?
        .duration_since(UNIX_EPOCH)?
        .as_nanos()
        .to_string();
    insert.execute(params![name, m.len(), stamp])?;
    Ok(())
}
fn scan(dir: &Path, root: &Path, db: &Connection) -> R<()> {
    let mut dirs = vec![dir.to_owned()];
    #[cfg(windows)]
    let mut insert = db.prepare_cached("INSERT INTO seen VALUES(?,?,?)")?;
    #[cfg(not(windows))]
    let mut batch = Vec::with_capacity(512);
    while let Some(folder) = dirs.pop() {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                dirs.push(entry.path());
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let path = entry.path();
            if !video(&path) {
                continue;
            }
            // Windows returns size and last-write time as part of directory enumeration.
            #[cfg(windows)]
            stage_entry(&mut insert, root, &path, &entry.metadata()?)?;
            #[cfg(not(windows))]
            {
                batch.push(path);
                if batch.len() == 512 {
                    stage_files(&batch, root, db)?;
                    batch.clear();
                }
            }
        }
    }
    #[cfg(not(windows))]
    stage_files(&batch, root, db)?;
    Ok(())
}
enum Input {
    Request(String),
    Change(Vec<PathBuf>),
    End,
}
// Online roots are canonical paths. A link put in place of a disconnected
// directory must not authorize a scan or a new set of file bindings.
fn online(root: &Path) -> bool {
    root.is_dir() && root.canonicalize().is_ok_and(|path| path == root)
}
fn delta(db: &mut Connection, root: &Path, changed: &std::collections::HashSet<PathBuf>) -> R<()> {
    let tx = db.transaction()?;
    tx.execute_batch("DELETE FROM seen")?;
    for path in changed {
        let name = path.strip_prefix(root)?.to_str().ok_or("invalid name")?;
        if path.is_dir() || path.is_symlink() || name.is_empty() {
            drop(tx);
            return refresh(db, root).map(|_| ());
        }
        if path.try_exists()? {
            if !path.canonicalize()?.starts_with(root) {
                return Err("outside media root".into());
            }
            if video(path) {
                stage_files(std::slice::from_ref(path), root, &tx)?;
            }
        } else {
            let sep = std::path::MAIN_SEPARATOR;
            let prefix = format!("{name}{sep}");
            let end = format!("{name}{}", (sep as u8 + 1) as char);
            tx.execute(
                "DELETE FROM files WHERE path>=?1 AND path<?2",
                [prefix, end],
            )?;
        }
        tx.execute("DELETE FROM files WHERE path=? AND NOT EXISTS(SELECT 1 FROM seen WHERE seen.path=files.path AND seen.size=files.size AND seen.stamp=files.stamp)",[name])?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO files(path,size,stamp) SELECT * FROM seen",
        [],
    )?;
    if !online(root) {
        return Err("media root offline".into());
    }
    tx.commit()?;
    Ok(())
}
fn refresh(db: &mut Connection, root: &Path) -> R<Value> {
    let tx = db.transaction()?;
    tx.execute_batch("DELETE FROM seen;")?;
    scan(root, root, &tx)?;
    let removed=tx.execute("DELETE FROM files WHERE NOT EXISTS(SELECT 1 FROM seen WHERE seen.path=files.path AND seen.size=files.size AND seen.stamp=files.stamp)",[])?;
    let added = tx.execute(
        "INSERT OR IGNORE INTO files(path,size,stamp) SELECT * FROM seen",
        [],
    )?;
    let count: i64 = tx.query_row("SELECT count(*) FROM files", [], |r| r.get(0))?;
    if !online(root) {
        return Err("media root offline".into());
    }
    tx.commit()?;
    Ok(json!({"count":count,"added":added,"removed":removed}))
}
fn xml(req: &Value) -> R<Value> {
    let text = req["xml"].as_str().ok_or("xml")?;
    if text.len() > 16777216 {
        return Err("oversized XML".into());
    }
    let doc = roxmltree::Document::parse(text)?;
    let mut rows = vec![];
    let mut seen = std::collections::HashSet::new();
    for n in doc.descendants().filter(|n| n.is_element()) {
        if n.has_tag_name("item") {
            let child = |k: &str| {
                n.children()
                    .find(|x| x.has_tag_name(k))
                    .and_then(|x| x.text())
                    .unwrap_or("")
            };
            let url = n
                .children()
                .find(|x| x.has_tag_name("enclosure"))
                .and_then(|x| x.attribute("url"))
                .unwrap_or("");
            let link = child("link").trim();
            let magnet = link
                .get(..8)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("magnet:?"));
            let url = if url.is_empty() && magnet { link } else { url };
            let ep = n
                .children()
                .find(|x| {
                    x.is_element() && x.tag_name().name().eq_ignore_ascii_case("bangumiepisodeid")
                })
                .and_then(|x| x.text())
                .map(str::trim);
            rows.push(json!({"title":child("title"),"link":link,"url":url,"id":child("guid"),"date":child("pubDate"),"bangumiEpisodeId":ep}));
        } else if req["op"] != "feed" && n.has_tag_name("d") {
            let p = n.attribute("p").unwrap_or("");
            let message = n.text().unwrap_or("").trim();
            let Some(time) = p.split(',').next().and_then(|x| x.parse::<f64>().ok()) else {
                continue;
            };
            let at = time + req["offset"].as_f64().unwrap_or_default();
            if !at.is_finite()
                || at < 0.
                || message.is_empty()
                || req["blocked"].as_array().is_some_and(|a| {
                    a.iter().any(|v| {
                        v.as_str()
                            .is_some_and(|s| !s.is_empty() && message.contains(s))
                    })
                })
            {
                continue;
            }
            if seen.insert(((at * 1000.).round() as i64, message)) {
                rows.push(json!({"at":at,"text":message,"p":p}))
            }
        }
    }
    Ok(Value::Array(rows))
}
fn retain_comments(q: &Value) -> R<Value> {
    let source = q["xml"].as_str().ok_or("xml")?;
    if source.len() > 16777216 {
        return Err("oversized XML".into());
    }
    let doc = roxmltree::Document::parse(source)?;
    let mut keys = std::collections::HashSet::new();
    let mut rows = std::collections::HashSet::new();
    for pair in q["fresh"].as_array().ok_or("fresh")? {
        if let Some(key) = pair[0].as_str().filter(|s| !s.is_empty()) {
            keys.insert(key.to_string());
        }
        if let Some(row) = pair[1].as_str().filter(|s| !s.is_empty()) {
            rows.insert(row);
        }
    }
    let mut indices = vec![];
    for (idx, node) in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "d")
        .enumerate()
    {
        let Some(p) = node.attribute("p") else {
            continue;
        };
        let row = p.split(',').nth(7).unwrap_or("");
        let key = if let Some(key) = node.attribute("anilink-key").filter(|k| !k.is_empty()) {
            key.to_owned()
        } else if !row.is_empty() {
            if rows.contains(row) {
                continue;
            }
            format!("legacy:{row}")
        } else {
            format!("{p}|{}", node.text().unwrap_or(""))
        };
        if keys.insert(key) {
            indices.push(idx);
        }
    }
    Ok(json!(indices))
}
fn merge(q: &Value) -> R<Value> {
    let sources = q["sources"].as_array().ok_or("missing sources")?;
    if sources.len() > 32 {
        return Err("too many sources".into());
    }
    let mut rows = vec![];
    let mut seen = std::collections::HashSet::new();
    let mut bytes = 0;
    for src in sources {
        bytes += src["xml"].as_str().ok_or("missing XML")?.len();
        if bytes > 16777216 {
            return Err("combined size limit".into());
        }
        let parsed = xml(&json!({"xml":src["xml"],"offset":src["offset"],"blocked":q["blocked"]}))?;
        for row in parsed.as_array().ok_or("rows")? {
            if let (Some(at), Some(text)) = (row["at"].as_f64(), row["text"].as_str())
                && seen.insert(((at * 1000.).round() as i64, text.to_owned()))
            {
                rows.push(row.clone());
            }
        }
    }
    rows.sort_by(|x, y| {
        x["at"]
            .as_f64()
            .unwrap()
            .total_cmp(&y["at"].as_f64().unwrap())
    });
    Ok(Value::Array(rows))
}
fn enqueue(db: &Connection, q: &Value) -> R<usize> {
    let id = q["episode"].as_i64().filter(|x| *x > 0).ok_or("episode")?;
    let hash = q["hash"]
        .as_str()
        .filter(|v| v.len() == 40 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("hash")?
        .to_ascii_lowercase();
    let added = db.execute(
        "INSERT OR IGNORE INTO jobs VALUES(?,?,?, 'queued')",
        params![hash, id, q["index"].as_u64().ok_or("index")?],
    )?;
    let prior: i64 = db.query_row(
        "SELECT episode FROM jobs WHERE hash=? AND idx=?",
        params![hash, q["index"].as_u64()],
        |r| r.get(0),
    )?;
    if prior != id {
        return Err("conflicting episode".into());
    }

    Ok(added)
}
fn plan(db: &mut Connection, root: &Path, task: &Value) -> R<bool> {
    let (hash, count) = torrent::layout(root, task)?;
    let jobs = task["jobs"].as_array().ok_or("missing jobs")?;
    if jobs.len() != count {
        return Err("incomplete task coordinates".into());
    }
    if jobs.is_empty() {
        return Err("empty task".into());
    }
    let tx = db.transaction()?;
    let mut complete = true;
    let mut indices = std::collections::HashSet::new();
    for job in jobs {
        let index = job["index"].as_u64().ok_or("missing file index")?;
        if !job["hash"]
            .as_str()
            .is_some_and(|h| h.eq_ignore_ascii_case(&hash))
            || index >= jobs.len() as u64
            || !indices.insert(index)
        {
            return Err("invalid task coordinates".into());
        }
        enqueue(&tx, job)?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM files WHERE hash=? AND idx=? AND episode=?)",
            params![hash, index, job["episode"].as_i64()],
            |r| r.get(0),
        )?;
        complete &= exists;
    }
    tx.commit()?;
    Ok(complete)
}
fn handle(db: &mut Connection, cwd: &Path, root: &Path, offline: bool, q: Value) -> R<Value> {
    match q["op"].as_str().unwrap_or("") {
        "subjectReceipts" | "planFeed" | "receipt" | "cancelReceipt" | "coordinates" | "media" => {
            if offline && q["op"] == "media" && q["cache"] != true {
                return Err("configured media root is offline".into());
            }
            desktop::handle(db, cwd, root, &q)
        }
        "roots" => storage::roots_info(cwd, root, offline),
        "shelfRead" | "shelfCommit" => library::handle(db, &q),
        "scan" => {
            if offline {
                return Ok(json!({"added":0,"removed":0,"count":0,"offline":true}));
            }
            refresh(db, root)
        }
        "follow" => mikan::follow(db, &q),
        "diagnostics" => storage::diagnostics(db),
        "health" => storage::health(db),
        "backup" => storage::backup(db),
        "recoveryInfo" => storage::recovery_info(db),
        "bindingsSince" => {
            let rev: i64 =
                db.query_row("SELECT rev FROM file_clock WHERE id=1", [], |r| r.get(0))?;
            let rows = if offline || q["revision"].as_i64() == Some(rev) {
                Value::Null
            } else {
                handle(db, cwd, root, offline, json!({"op":"bindings"}))?
            };
            Ok(json!({
                "revision": rev,
                "rootId": storage::root_id(root),
                "mediaRoot": storage::external_path(&root.to_string_lossy()),
                "offline": offline,
                "rows": rows
            }))
        }
        "list" | "bindings" => {
            let sql = if q["op"] == "bindings" {
                "SELECT path,size,episode,hash,idx,stamp FROM files
                 WHERE episode>0 AND hash IS NOT NULL AND idx>=0 ORDER BY path"
            } else {
                "SELECT path,size,episode,hash,idx,stamp FROM files ORDER BY path"
            };
            let mut stmt = db.prepare(sql)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(json!({
                        "path": row.get::<_,String>(0)?,
                        "size": row.get::<_,i64>(1)?,
                        "episode": row.get::<_,Option<i64>>(2)?,
                        "hash": row.get::<_,Option<String>>(3)?,
                        "index": row.get::<_,Option<i64>>(4)?,
                        "stamp": row.get::<_,String>(5)?
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Value::Array(rows))
        }
        "xml" | "feed" => xml(&q),
        "retainComments" => retain_comments(&q),
        "merge" => merge(&q),
        "bind" | "verifyTask" | "align" if offline => {
            Err("configured media root is offline".into())
        }
        "bind" => torrent::bind(db, root, &q),
        "verifyTask" => {
            plan(db, root, &q)?;
            torrent::bind(db, root, &q)
        }
        "align" => audio::align(
            &local(root, q["source"].as_str().ok_or("source")?)?,
            &local(root, q["target"].as_str().ok_or("target")?)?,
            q["verify"] == true,
            q["ffmpeg"].as_str(),
        ),
        "release" => {
            let id = q["episode"].as_i64().filter(|n| *n > 0).ok_or("episode")?;
            let hash = q["hash"]
                .as_str()
                .filter(|v| v.len() == 40 && v.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("hash")?
                .to_ascii_lowercase();
            let added = db.execute(
                "INSERT OR IGNORE INTO releases VALUES(?,?)",
                params![hash, id],
            )?;
            Ok(json!(added))
        }
        "enqueue" => {
            let added = enqueue(db, &q)?;
            Ok(json!(added))
        }
        _ => Err("unknown operation".into()),
    }
}
fn main() -> R<()> {
    if matches!(
        std::env::args().nth(1).as_deref(),
        Some("--lab-login" | "--login")
    ) {
        return login::launch();
    }
    let base = std::env::current_dir()?;
    let mut root_state = storage::resolve_media_root(&base)?;
    let mut root = root_state.path.clone();
    let mut watched_root: Option<PathBuf> = None;
    let mut db = storage::open()?;
    db.busy_timeout(Duration::from_secs(4))?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? > 2 {
        return Err("newer SQLite schema".into());
    }
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=512; PRAGMA journal_size_limit=16777216;
 CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY,size INTEGER,stamp TEXT,episode INTEGER,hash TEXT,idx INTEGER);
 CREATE TEMP TABLE seen(path TEXT PRIMARY KEY,size INTEGER,stamp TEXT);
 CREATE TABLE IF NOT EXISTS releases(hash TEXT, episode INTEGER, PRIMARY KEY(hash,episode));
 CREATE TABLE IF NOT EXISTS jobs(hash TEXT,episode INTEGER,idx INTEGER,state TEXT,PRIMARY KEY(hash,idx));")?;
    storage::init(&mut db)?;
    desktop::initialize(&mut db)?;
    library::init(&db)?;
    mikan::init(&db)?;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut watcher = notify::recommended_watcher({
        let tx = tx.clone();
        move |event: notify::Result<notify::Event>| {
            let paths = match event {
                Ok(e) if e.need_rescan() => vec![],
                Ok(e) if e.kind.is_access() => return,
                Ok(e) => e.paths,
                Err(_) => vec![],
            };
            let _ = tx.send(Input::Change(paths));
        }
    })?;
    if !root_state.offline {
        watcher.watch(&root, notify::RecursiveMode::Recursive)?;
        watched_root = Some(root.clone());
    }
    let standalone = std::env::args().any(|v| v == "--daemon");
    let _daemon_lock = if standalone {
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open("daemon.lock")?;
        lock.try_lock().map_err(|_| "daemon already running")?;
        Some(lock)
    } else {
        None
    };
    if !standalone {
        std::thread::spawn(move || {
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                if tx.send(Input::Request(line)).is_err() {
                    return;
                }
            }
            let _ = tx.send(Input::End);
        });
    }
    use std::time::Instant;
    // Desktop can open the shelf before walking a large media directory.
    let mut first_scan = !standalone && std::env::args().any(|v| v == "--shelf-first");
    let mut deadline = Instant::now() + Duration::from_secs(if first_scan { 3 } else { 0 });
    let mut last_activity = deadline;
    let idle = std::env::var("ANILINK_LAB_IDLE_SECONDS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|v| *v > 0)
        .map(Duration::from_secs);
    let mut next_feed = deadline;
    let mut next_full = deadline;
    let mut changes = std::collections::HashSet::new();
    let mikan_pool = (!standalone).then(|| mikan::Pool::new(3, 32));
    loop {
        let now = Instant::now();
        if now >= deadline && !first_scan {
            if !online(&root) {
                root_state.offline = true;
                changes.clear();
            }
            if root_state.offline
                && let Ok(rechecked) = storage::resolve_media_root(&base)
                && !rechecked.offline
                && storage::root_id(&rechecked.path) == storage::root_id(&root)
            {
                if let Some(prev) = watched_root.take() {
                    let _ = watcher.unwatch(&prev);
                }
                if watcher
                    .watch(&rechecked.path, notify::RecursiveMode::Recursive)
                    .is_ok()
                {
                    watched_root = Some(rechecked.path.clone());
                    root = rechecked.path.clone();
                    root_state = rechecked;
                    next_full = now;
                }
            }
            if !root_state.offline {
                if standalone
                    && now >= next_feed
                    && (std::env::var_os("ANILINK_QB_URL").is_some()
                        || std::env::var_os("ANILINK_LAB_QB_PORT").is_some())
                    && let Ok(origin) = std::env::var("ANILINK_RSS_ORIGINS")
                        .or_else(|_| std::env::var("ANILINK_LAB_RSS_ORIGIN"))
                {
                    next_feed = now + Duration::from_secs(600);
                    if let Err(e) = rss::refresh(&mut db, &root, &origin) {
                        eprintln!("RSS: {e}")
                    }
                }
                let active = now >= next_full || !changes.is_empty();
                let index = if now >= next_full {
                    next_full = now + Duration::from_secs(300);
                    refresh(&mut db, &root).map(|_| ())
                } else if changes.is_empty() {
                    Ok(())
                } else {
                    delta(&mut db, &root, &changes)
                };
                changes.clear();
                if let Err(e) = index {
                    eprintln!("{e}");
                    next_full = now
                } else if (active || standalone)
                    && let Err(e) = spool::process_tasks(&mut db, &base, &root)
                {
                    eprintln!("{e}")
                }
            }
            deadline = Instant::now() + Duration::from_secs(30);
        }
        if standalone
            && let Some(timeout) = idle
            && last_activity.elapsed() >= timeout
        {
            if !db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM jobs WHERE state!='verified') OR EXISTS(SELECT 1 FROM task_errors)",
                    [],
                    |r| r.get::<_, bool>(0),
                )? && changes.is_empty()
                {
                    break;
                }
            last_activity = Instant::now();
        }
        if first_scan && now >= deadline {
            first_scan = false;
            continue;
        }
        let wake = if standalone {
            idle.map_or(deadline, |t| deadline.min(last_activity + t))
        } else {
            deadline
        };
        let line = match rx.recv_timeout(wake.saturating_duration_since(Instant::now())) {
            Ok(Input::End) => break,
            Ok(Input::Change(paths)) => {
                last_activity = Instant::now();
                if paths.is_empty() || paths.len() + changes.len() > 1024 {
                    next_full = Instant::now();
                    changes.clear()
                } else {
                    changes.extend(paths)
                }
                deadline = deadline.min(Instant::now() + Duration::from_millis(250));
                continue;
            }
            Ok(Input::Request(s)) => s,
            Err(_) => continue,
        };
        let req: Value = match serde_json::from_str(&line) {
            Ok(req) => req,
            Err(_) => {
                writeln!(
                    io::stdout(),
                    "{}",
                    json!({"id":null,"error":"invalid request"})
                )?;
                continue;
            }
        };
        if first_scan
            && matches!(
                req["op"].as_str(),
                Some("shelfRead" | "scan" | "bindingsSince")
            )
        {
            first_scan = false;
            deadline = Instant::now();
            next_full = deadline;
        }
        if req["op"] == "mikan" {
            if let Some(ref pool) = mikan_pool {
                pool.submit(req);
            }
            continue;
        }
        let id = req["id"].clone();
        if req["op"] == "rebindRoot" {
            let response = match storage::resolve_media_root(&base) {
                Ok(next) => {
                    changes.clear();
                    if let Some(prev) = watched_root.take() {
                        let _ = watcher.unwatch(&prev);
                    }
                    root = next.path.clone();
                    root_state = next;
                    if !root_state.offline
                        && let Err(e) = watcher.watch(&root, notify::RecursiveMode::Recursive)
                    {
                        root_state.offline = true;
                        json!({"id":id,"error":e.to_string(),"code":"EIO"})
                    } else {
                        if !root_state.offline {
                            watched_root = Some(root.clone());
                            deadline = Instant::now();
                            next_full = deadline;
                        }
                        match storage::roots_info(&base, &root, root_state.offline) {
                            Ok(v) => json!({"id":id,"value":v}),
                            Err(e) => json!({"id":id,"error":e.to_string(),"code":"EIO"}),
                        }
                    }
                }
                Err(e) => json!({"id":id,"error":e.to_string(),"code":"EIO"}),
            };
            writeln!(io::stdout(), "{}", response)?;
            continue;
        }
        if matches!(
            req["op"].as_str(),
            Some("scan" | "roots" | "bindingsSince" | "media" | "bind" | "verifyTask" | "align")
        ) && !online(&root)
        {
            root_state.offline = true;
            changes.clear();
        }
        let response = match handle(&mut db, &base, &root, root_state.offline, req) {
            Ok(value) => json!({"id":id,"value":value}),
            Err(e) => {
                let code = e.downcast_ref::<io::Error>().map(|e| match e.kind() {
                    io::ErrorKind::NotFound => "ENOENT",
                    io::ErrorKind::DirectoryNotEmpty => "ENOTEMPTY",
                    io::ErrorKind::AlreadyExists => "EEXIST",
                    _ => "EIO",
                });
                json!({"id":id,"error":e.to_string(),"code":code})
            }
        };
        writeln!(io::stdout(), "{}", response)?;
    }
    Ok(())
}

#[test]
fn removed_directory_keeps_similar_names() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    db.execute_batch("CREATE TABLE files(path TEXT PRIMARY KEY,size INTEGER,stamp TEXT,episode INTEGER,hash TEXT,idx INTEGER);
 CREATE TEMP TABLE seen(path TEXT PRIMARY KEY,size INTEGER,stamp TEXT);")?;
    let root = std::env::temp_dir()
        .canonicalize()?
        .join(format!("anilink-missing-{}", std::process::id()));
    assert!(!root.exists());
    for name in ["show", "show2", "show-extra", "show_2", "show.2"] {
        db.execute(
            "INSERT INTO files(path) VALUES(?)",
            [Path::new(name).join("a.mkv").to_str().unwrap()],
        )?;
    }
    let changes = [root.join("show")].into_iter().collect();
    // A missing volume must roll back the deletion. Only a missing subfolder
    // under an available root is evidence that its rows should be removed.
    assert!(delta(&mut db, &root, &changes).is_err());
    let before: i64 = db.query_row("SELECT count(*) FROM files", [], |row| row.get(0))?;
    assert_eq!(before, 5);
    fs::create_dir(&root)?;
    delta(&mut db, &root, &changes)?;
    fs::remove_dir(&root)?;
    let count: i64 = db.query_row("SELECT count(*) FROM files", [], |row| row.get(0))?;
    assert_eq!(count, 4);
    Ok(())
}
