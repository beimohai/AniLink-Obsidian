use super::*;
const BASE: &str = "https://mikanani.me/api/v1/";
pub fn init(db: &Connection) -> R<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS mikan_follow(subject INTEGER PRIMARY KEY,feed TEXT NOT NULL,policy TEXT NOT NULL,entries TEXT NOT NULL); CREATE TABLE IF NOT EXISTS mikan_cache(path TEXT PRIMARY KEY,updated INTEGER NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS mikan_release(hash TEXT PRIMARY KEY,subject INTEGER NOT NULL,grp INTEGER NOT NULL,updated INTEGER NOT NULL,body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS mikan_by_group ON mikan_release(subject,grp,updated DESC);")?;
    Ok(())
}
fn valid(path: &str) -> bool {
    if path.len() > 1500
        || path.contains(['#', '\\'])
        || !path.is_ascii()
        || path.bytes().any(|b| b <= 32)
    {
        return false;
    }
    if let Some(q) = path.strip_prefix("search?q=") {
        return !q.is_empty() && !q.contains(['&', '/']);
    }
    let Some(rest) = path.strip_prefix("bangumi/") else {
        return false;
    };
    let id = rest.split('/').next().unwrap_or("");
    if !id.parse::<u64>().is_ok_and(|n| n > 0) {
        return false;
    }
    let suffix = &rest[id.len()..];
    suffix.is_empty()
        || suffix == "/episodes"
        || suffix
            .strip_prefix("/episodes?page=")
            .is_some_and(|v| v.parse::<u16>().is_ok_and(|p| p > 0 && p <= 100))
}
fn store(db: &mut Connection, path: &str, body: &str) -> R<Value> {
    let data: Value = serde_json::from_str(body)?;
    let detail = path.starts_with("bangumi/") && !path.contains("/episodes");
    if detail {
        if data["id"].as_u64().map(|n| n.to_string()).as_deref() != path.strip_prefix("bangumi/")
            || !data["subtitleGroups"].is_array()
        {
            return Err("invalid Mikan subject".into());
        }
    } else if !data["items"].is_array() {
        return Err("invalid Mikan page".into());
    }
    let tx = db.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO mikan_cache VALUES(?,unixepoch(),?)",
        params![path, body],
    )?;
    if path.contains("/episodes") {
        let id = path.split('/').nth(1).ok_or("subject")?.parse::<i64>()?;
        let mut put=tx.prepare_cached("INSERT INTO mikan_release VALUES(?,?,?,unixepoch(),?) ON CONFLICT(hash) DO UPDATE SET subject=excluded.subject,grp=excluded.grp,updated=excluded.updated,body=excluded.body WHERE body<>excluded.body OR updated<unixepoch()-86400")?;
        for item in data["items"].as_array().ok_or("items")? {
            if item["bangumiId"] != id {
                continue;
            }
            let Some(hash) = item["hash"]
                .as_str()
                .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            else {
                continue;
            };
            if let Some(group) = item["subtitleGroupId"].as_i64().filter(|n| *n > 0) {
                put.execute(params![
                    hash.to_ascii_lowercase(),
                    id,
                    group,
                    item.to_string()
                ])?;
            }
        }
    }
    tx.execute_batch("DELETE FROM mikan_cache WHERE updated<unixepoch()-86400; DELETE FROM mikan_release WHERE updated<unixepoch()-2592000;")?;
    tx.commit()?;
    Ok(data)
}
pub fn get(db: &mut Connection, path: &str) -> R<Value> {
    if !valid(path) {
        return Err("invalid Mikan endpoint".into());
    }
    let ttl = if path.contains('?') || path.contains("/episodes") {
        90
    } else {
        600
    };
    let cached = db.query_row(
        "SELECT body FROM mikan_cache WHERE path=? AND updated>unixepoch()-?",
        params![path, ttl],
        |r| r.get::<_, String>(0),
    );
    if let Ok(raw) = cached
        && let Ok(page) = serde_json::from_str(&raw)
    {
        return Ok(page);
    }
    let client: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(8)))
        .build()
        .into();
    let mut last_err = None;
    for attempt in 0..2 {
        match client.get(format!("{BASE}{path}")).call() {
            Ok(mut resp) => {
                let raw = resp.body_mut().with_config().limit(8388608).read_to_vec()?;
                return store(db, path, std::str::from_utf8(&raw)?);
            }
            Err(e) => {
                last_err = Some(e);
                if attempt == 0 {
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
    }
    Err(last_err.unwrap().into())
}
fn request_with(db: &mut Connection, req: &Value) -> R<Value> {
    if let (Some(id), Some(group)) = (req["subject"].as_i64(), req["group"].as_i64()) {
        let mut query=db.prepare("SELECT body FROM mikan_release WHERE subject=? AND grp=? ORDER BY updated DESC LIMIT 1000")?;
        let mut rows = query.query(params![id, group])?;
        let mut items = Vec::<Value>::new();
        while let Some(r) = rows.next()? {
            items.push(serde_json::from_str(&r.get::<_, String>(0)?)?)
        }
        return Ok(json!({"items":items}));
    }
    get(db, req["path"].as_str().ok_or("missing Mikan path")?)
}

pub struct Pool {
    tx: Option<std::sync::mpsc::SyncSender<Value>>,
    workers: Vec<std::thread::JoinHandle<()>>,
}

impl Pool {
    pub fn new(size: usize, queue_cap: usize) -> Self {
        let (tx, rx) = std::sync::mpsc::sync_channel::<Value>(queue_cap.max(1));
        let shared = std::sync::Arc::new(std::sync::Mutex::new(rx));
        let mut workers = Vec::with_capacity(size.max(1));
        for _ in 0..size.max(1) {
            let rx = std::sync::Arc::clone(&shared);
            workers.push(std::thread::spawn(move || {
                let mut conn: Option<Connection> = None;
                loop {
                    let req = {
                        let Ok(guard) = rx.lock() else { return };
                        guard.recv()
                    };
                    let Ok(req) = req else { return };
                    let id = req["id"].clone();
                    let result = (|| -> R<Value> {
                        if conn.is_none() {
                            let db = storage::open()?;
                            db.busy_timeout(Duration::from_secs(4))?;
                            conn = Some(db);
                        }
                        request_with(conn.as_mut().unwrap(), &req)
                    })();
                    if result.is_err() {
                        conn = None;
                    }
                    let msg = match result {
                        Ok(value) => json!({"id":id,"value":value}),
                        Err(e) => json!({"id":id,"error":e.to_string()}),
                    };
                    let _ = writeln!(io::stdout(), "{}", msg);
                }
            }));
        }
        Self {
            tx: Some(tx),
            workers,
        }
    }

    pub fn submit(&self, req: Value) {
        if let Some(ref tx) = self.tx
            && tx.try_send(req.clone()).is_err()
        {
            let msg = json!({"id":req["id"],"error":"Mikan request queue busy"});
            let _ = writeln!(io::stdout(), "{}", msg);
        }
    }
}

impl Drop for Pool {
    fn drop(&mut self) {
        self.tx.take();
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
    }
}
#[test]
fn cache_and_scope() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    assert!(!valid("bangumi/1/../foo"));
    assert!(!valid("search?q=x&next=https://other"));
    let path = "bangumi/1/episodes";
    let page = json!({"items":[{"hash":"a".repeat(40),"bangumiId":1,"subtitleGroupId":7},{"hash":"b".repeat(40),"bangumiId":2,"subtitleGroupId":7}]});
    store(&mut db, path, &page.to_string())?;
    assert_eq!(get(&mut db, path)?, page);
    assert_eq!(
        db.query_row("SELECT count(*) FROM mikan_release", [], |r| r
            .get::<_, i64>(0))?,
        1
    );
    Ok(())
}

fn policy(sub: &Value) -> String {
    let mut stable = sub.clone();
    if let Some(obj) = stable.as_object_mut() {
        obj.remove("rssUpdatedAt");
        obj.remove("lastCheck");
    }
    stable.to_string()
}
pub fn follow(db: &Connection, q: &Value) -> R<Value> {
    let subject = q["subject"].as_i64().ok_or("invalid subject")?;
    let feed = q["feed"].as_str().ok_or("invalid feed")?;
    let raw: String = db.query_row(
        "SELECT v FROM shelf_rows WHERE k=?",
        [format!("show:{subject}")],
        |r| r.get(0),
    )?;
    let show: Value = serde_json::from_str(&raw)?;
    let sub = &show["subscription"];
    let search = feed.starts_with("https://mikanani.me/RSS/Search?searchstr=")
        && sub["sourceGroup"].as_str().is_some_and(|s| !s.is_empty());
    if sub["feed"] != feed
        || (!search && sub["verifiedSubject"] != subject)
        || sub["enabled"] != true
    {
        return Err("stale subscription".into());
    }
    let mut entries = serde_json::Map::new();
    for row in q["rows"].as_array().ok_or("invalid plan")? {
        let title = row["title"].as_str().ok_or("invalid title")?;
        entries.insert(title.to_string(), row["episode"].clone());
    }
    db.execute("INSERT INTO mikan_follow VALUES(?,?,?,?) ON CONFLICT(subject) DO UPDATE SET feed=excluded.feed,policy=excluded.policy,entries=excluded.entries WHERE feed<>excluded.feed OR policy<>excluded.policy OR entries<>excluded.entries",params![subject,feed,policy(sub),json!(entries).to_string()])?;
    Ok(json!(entries.len()))
}
pub fn releases(db: &mut Connection, show: &Value, url: &str) -> R<Value> {
    let (id, group, path) =
        if let Some(q) = url.strip_prefix("https://mikanani.me/RSS/Search?searchstr=") {
            (0, 0, format!("search?q={q}"))
        } else {
            let args = url
                .strip_prefix("https://mikanani.me/RSS/Bangumi?bangumiId=")
                .ok_or("feed")?;
            let (id, group) = args.split_once("&subgroupid=").ok_or("group")?;
            (
                id.parse::<i64>()?,
                group.parse::<i64>()?,
                format!("bangumi/{id}/episodes"),
            )
        };
    let raw: String = db.query_row(
        "SELECT entries FROM mikan_follow WHERE subject=? AND feed=? AND policy=?",
        params![show["id"].as_i64(), url, policy(&show["subscription"])],
        |r| r.get(0),
    )?;
    let entries: Value = serde_json::from_str(&raw)?;
    let mut collected = Vec::<Value>::new();
    let mut seen_hashes = std::collections::HashSet::<String>::new();
    let mut fetched_any = false;
    for page_num in 1..=100u16 {
        let page_path = if page_num == 1 {
            path.clone()
        } else if id > 0 {
            format!("{path}?page={page_num}")
        } else {
            format!("{path}&page={page_num}")
        };
        let page = match get(db, &page_path) {
            Ok(p) => {
                fetched_any = true;
                p
            }
            Err(_) if fetched_any => {
                // Page 2+ failed: retain cached rows for this subject/group so we do not lose earlier pages.
                if id > 0
                    && let Ok(mut query) = db.prepare(
                        "SELECT body FROM mikan_release WHERE subject=? AND grp=? ORDER BY updated DESC LIMIT 2000",
                    )
                    && let Ok(mut rows) = query.query(params![id, group])
                {
                    while let Ok(Some(r)) = rows.next() {
                        if let Ok(raw_body) = r.get::<_, String>(0)
                            && let Ok(item) = serde_json::from_str::<Value>(&raw_body)
                        {
                            collected.push(item);
                        }
                    }
                }
                break;
            }
            Err(e) => {
                if id > 0 {
                    let mut query = db.prepare(
                        "SELECT body FROM mikan_release WHERE subject=? AND grp=? ORDER BY updated DESC LIMIT 1000",
                    )?;
                    let mut rows = query.query(params![id, group])?;
                    while let Some(r) = rows.next()? {
                        if let Ok(item) = serde_json::from_str::<Value>(&r.get::<_, String>(0)?) {
                            collected.push(item);
                        }
                    }
                    if !collected.is_empty() {
                        break;
                    }
                }
                return Err(e);
            }
        };
        let Some(items) = page["items"].as_array() else {
            break;
        };
        let before = collected.len();
        collected.extend(items.iter().cloned());
        if page["hasMore"] != true || (page_num > 1 && collected.len() == before) {
            break;
        }
    }
    let mut out = vec![];
    for row in &collected {
        if id > 0 && (row["bangumiId"] != id || row["subtitleGroupId"] != group) {
            continue;
        }
        let Some(title) = row["title"].as_str() else {
            continue;
        };
        let Some(ep) = entries[title].as_i64() else {
            continue;
        };
        if show["blockedTitles"]
            .as_array()
            .is_some_and(|v| v.contains(&row["title"]))
        {
            continue;
        }
        let Some(hash) = row["hash"]
            .as_str()
            .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        else {
            continue;
        };
        let hash_lower = hash.to_ascii_lowercase();
        if !seen_hashes.insert(hash_lower) {
            continue;
        }
        let Some(path) = row["torrentUrl"].as_str() else {
            continue;
        };
        out.push(json!({"bangumiEpisodeId":ep.to_string(),"url":path.replacen("http://","https://",1),"hash":row["hash"]}));
    }
    if out.is_empty() {
        return Err("no planned releases".into());
    }
    Ok(Value::Array(out))
}

#[test]
fn background_plan_matches_only_selected_group() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    library::init(&db)?;
    let url = "https://mikanani.me/RSS/Bangumi?bangumiId=4102&subgroupid=370";
    let show = json!({"id":12,"subscription":{"feed":url,"verifiedSubject":12,"enabled":true}});
    db.execute(
        "INSERT INTO shelf_rows VALUES('show:12',?)",
        [show.to_string()],
    )?;
    follow(
        &db,
        &json!({"subject":12,"feed":url,"rows":[{"title":"sample","episode":88}]}),
    )?;
    let item = json!({"hash":"a".repeat(40),"title":"sample","torrentUrl":"http://mikanani.me/Download/test","bangumiId":4102,"subtitleGroupId":370});
    let mut wrong = item.clone();
    wrong["subtitleGroupId"] = json!(9);
    store(
        &mut db,
        "bangumi/4102/episodes",
        &json!({"items":[item,wrong]}).to_string(),
    )?;
    let data = releases(&mut db, &show, url)?;
    assert_eq!(data.as_array().unwrap().len(), 1);
    assert_eq!(data[0]["bangumiEpisodeId"], "88");
    let mut changed = show.clone();
    changed["subscription"]["quality"] = json!("720p");
    assert!(releases(&mut db, &changed, url).is_err());
    let mut disabled = show;
    disabled["subscription"]["enabled"] = json!(false);
    assert!(releases(&mut db, &disabled, url).is_err());
    Ok(())
}

#[test]
fn releases_paginates_and_deduplicates_across_pages() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    library::init(&db)?;
    let url = "https://mikanani.me/RSS/Bangumi?bangumiId=4102&subgroupid=370";
    let show = json!({"id":12,"subscription":{"feed":url,"verifiedSubject":12,"enabled":true}});
    db.execute(
        "INSERT INTO shelf_rows VALUES('show:12',?)",
        [show.to_string()],
    )?;
    follow(
        &db,
        &json!({"subject":12,"feed":url,"rows":[{"title":"ep1","episode":101},{"title":"ep2","episode":102}]}),
    )?;
    let item1 = json!({"hash":"a".repeat(40),"title":"ep1","torrentUrl":"http://mikanani.me/Download/1","bangumiId":4102,"subtitleGroupId":370});
    let item2 = json!({"hash":"b".repeat(40),"title":"ep2","torrentUrl":"http://mikanani.me/Download/2","bangumiId":4102,"subtitleGroupId":370});
    store(
        &mut db,
        "bangumi/4102/episodes",
        &json!({"hasMore":true,"page":1,"items":[item1]}).to_string(),
    )?;
    store(
        &mut db,
        "bangumi/4102/episodes?page=2",
        &json!({"hasMore":false,"page":2,"items":[item1,item2]}).to_string(),
    )?;
    let data = releases(&mut db, &show, url)?;
    assert_eq!(data.as_array().unwrap().len(), 2);
    Ok(())
}
