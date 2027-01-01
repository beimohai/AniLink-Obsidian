use super::*;
use sha1::{Digest, Sha1};

fn allowed(url: &str, origins: &str) -> bool {
    origins
        .split(',')
        .map(str::trim)
        .filter(|o| !o.is_empty())
        .any(|origin| {
            let Some(rest) = url.strip_prefix(origin) else {
                return false;
            };
            rest.starts_with('/')
                && !url.contains(['\\', '@', '#'])
                && !url.chars().any(char::is_control)
                && ((origin.starts_with("https://")
                    && !origin[8..].contains(['/', '?'])
                    && origin.len() > 8)
                    || origin
                        .strip_prefix("http://127.0.0.1:")
                        .is_some_and(|v| v.parse::<u16>().is_ok()))
        })
}
fn fetch(client: &ureq::Agent, url: &str, origin: &str) -> R<Vec<u8>> {
    if !allowed(url, origin) {
        return Err("RSS origin not configured".into());
    }
    Ok(client
        .get(url)
        .call()?
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_vec()?)
}
fn episode(item: &Value) -> Option<i64> {
    let mut result = None;
    let explicit = item["bangumiEpisodeId"].as_str().filter(|v| !v.is_empty());
    let links = ["link", "id"].into_iter().filter_map(|key| {
        let link = item[key].as_str()?;
        [
            "https://bgm.tv/ep/",
            "https://bangumi.tv/ep/",
            "https://chii.in/ep/",
        ]
        .iter()
        .find_map(|prefix| link.strip_prefix(prefix))
    });
    for raw in explicit.into_iter().chain(links) {
        let id = raw
            .trim_end_matches('/')
            .parse::<i64>()
            .ok()
            .filter(|v| *v > 0)?;
        if result.is_some_and(|prior| prior != id) {
            return None;
        }
        result = Some(id);
    }
    result
}
pub fn refresh(db: &mut Connection, root: &Path, origin: &str) -> R<()> {
    let client: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .into();
    let feeds=db.prepare("SELECT v FROM shelf_rows WHERE k GLOB 'show:*' AND json_extract(v,'$.subscription.enabled')=1 AND json_extract(v,'$.status') IN (1,3)")?.query_map([],|r|r.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()?;
    let mut failures = 0;
    for raw in feeds {
        let show: Value = serde_json::from_str(&raw)?;
        let Some(url) = show["subscription"]["feed"]
            .as_str()
            .filter(|u| allowed(u, origin))
        else {
            continue;
        };
        let subject = show["id"].as_i64().ok_or("subject")?;
        let result = (|| -> R<()> {
            let articles = mikan::releases(db, &show, url).or_else(|_| -> R<Value> {
                xml(&json!({"op":"feed","xml":String::from_utf8(fetch(&client,url,origin)?)?}))
            })?;
            let mut seen = std::collections::HashSet::new();
            for item in articles.as_array().ok_or("RSS articles")?.iter().take(5000) {
                let Some(id) = episode(item) else { continue };
                let Some(source) = item["url"].as_str().filter(|u| allowed(u, origin)) else {
                    continue;
                };
                if seen.contains(&id) {
                    continue;
                }
                let jobs = [json!({"episode":id})];
                let Some(snapshot) = library::eligibility(db, &jobs)? else {
                    continue;
                };
                let Some(active) = downloader::eligible_show(&snapshot, &jobs) else {
                    continue;
                };
                if active["id"] != subject || active["subscription"]["feed"] != url {
                    continue;
                }
                let key = format!("{:x}", Sha1::digest(format!("{subject}:{id}:{source}")));
                let name = format!("rss-{key}.torrent");
                if root.join(&name).try_exists()? {
                    seen.insert(id);
                    continue;
                }
                let bytes = match fetch(&client, source, origin) {
                    Ok(bytes) => bytes,
                    Err(_) => {
                        failures += 1;
                        continue;
                    }
                };
                let temp = format!("rss-{key}-{}.partial", std::process::id());
                let path = root.join(&temp);
                let mut file = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&path)?;
                let staged = (|| -> R<bool> {
                    file.write_all(&bytes)?;
                    file.sync_all()?;
                    drop(file);
                    let Some(hash) = torrent::single(root, &json!({"torrent":temp}))? else {
                        return Ok(false);
                    };
                    if !item["hash"].is_null() && item["hash"] != hash {
                        return Err("Mikan hash mismatch".into());
                    }
                    let tx =
                        db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                    if !tx.query_row("SELECT EXISTS(SELECT 1 FROM shelf_rows WHERE k=?1 AND json_extract(v,'$.subscription.feed')=?2 AND json_extract(v,'$.subscription.enabled')=1 AND json_extract(v,'$.status') IN (1,3))",params![format!("show:{subject}"),url],|r|r.get::<_,bool>(0))?{return Err("subscription changed".into())}
                    if tx.query_row("SELECT EXISTS(SELECT 1 FROM task_receipts WHERE subject=? AND hash=? AND episode<>?)",params![subject,hash,id],|r|r.get::<_,bool>(0))?{return Err("conflicting receipt".into())}
                    if tx.query_row("SELECT EXISTS(SELECT 1 FROM releases WHERE hash=?1 AND episode<>?2) OR EXISTS(SELECT 1 FROM jobs WHERE episode=?2 AND hash<>?1)",params![hash,id],|r|r.get::<_,bool>(0))?{return Err("RSS coordinate conflict".into())}
                    tx.execute(
                        "INSERT OR IGNORE INTO releases VALUES(?,?)",
                        params![hash, id],
                    )?;
                    tx.execute(
                        "INSERT OR IGNORE INTO task_receipts VALUES(?,?,?,1)",
                        params![subject, hash, id],
                    )?;
                    tx.commit()?;
                    fs::rename(&path, root.join(name))?;
                    Ok(true)
                })();
                match staged {
                    Ok(true) => {
                        seen.insert(id);
                    }
                    Ok(false) => {
                        let _ = fs::remove_file(path);
                    }
                    Err(e) => {
                        let _ = fs::remove_file(path);
                        eprintln!("RSS episode {id}: {e}");
                        failures += 1;
                    }
                }
            }
            Ok(())
        })();
        if result.is_err() {
            failures += 1
        }
    }
    if failures > 0 {
        return Err(format!("{failures} RSS refresh failures").into());
    }
    Ok(())
}
#[test]
fn origin_and_identity() {
    assert!(allowed("https://rss.example/a", "https://rss.example"));
    assert!(allowed(
        "https://mikanani.me/RSS/Bangumi?bangumiId=1&subgroupid=2",
        "https://rss.example,https://mikanani.me"
    ));
    assert!(!allowed(
        "https://rss.example.evil/a",
        "https://rss.example"
    ));
    assert!(!allowed(
        "https://rss.example@evil/a",
        "https://rss.example"
    ));
    assert_eq!(episode(&json!({"title":"01"})), None);
    assert_eq!(
        episode(&json!({"bangumiEpisodeId":"10","link":"https://bgm.tv/ep/12"})),
        None
    );
    assert_eq!(
        episode(&json!({"id":"https://chii.in/ep/12/","link":"https://bgm.tv/ep/12"})),
        Some(12)
    );
    assert_eq!(episode(&json!({"link":"https://bgm.tv/ep/123"})), Some(123));
}
