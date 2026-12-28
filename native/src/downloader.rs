use super::*;
/// A separate, explicitly configured loopback Web UI. Never inherit desktop credentials.
pub fn tick(db: &mut Connection, root: &Path, task: &mut Value) -> R<bool> {
    if !std::env::args().any(|s| s == "--daemon") {
        return Ok(true);
    }
    let Some(port) = std::env::var("ANILINK_LAB_QB_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
    else {
        return Ok(true);
    };
    let jobs = task["jobs"].as_array().ok_or("jobs")?;
    let canonical = jobs
        .first()
        .and_then(|j| j["hash"].as_str())
        .ok_or("hash")?
        .to_ascii_lowercase();
    let hash = canonical.as_str();
    if jobs.iter().any(|j| {
        !j["hash"]
            .as_str()
            .is_some_and(|h| h.eq_ignore_ascii_case(hash))
    }) {
        return Err("mixed task hashes".into());
    }
    let api = format!("http://127.0.0.1:{port}/api/v2/torrents");
    let client: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(6)))
        .build()
        .into();
    let get = |url: String| -> R<Value> {
        let mut r = client.get(url).call()?;
        Ok(serde_json::from_str(&r.body_mut().read_to_string()?)?)
    };
    let torrents = get(format!("{api}/info?hashes={hash}"))?;
    let rows = torrents.as_array().ok_or("bad response")?;
    if rows.is_empty() {
        let snapshot = match library::eligibility(db, jobs)? {
            Some(snapshot) => snapshot,
            None => serde_json::from_slice(&fs::read("data.json")?)?,
        };
        let Some(show) = eligible_show(&snapshot, jobs) else {
            return Ok(false);
        };
        if torrent::identity(root, task)? != hash {
            return Err("task hash mismatch".into());
        }
        let bytes = fs::read(local(root, task["torrent"].as_str().ok_or("torrent")?)?)?;
        let mut tag = format!("AniLinkLab-{hash}");
        if let Some(id) = show["id"].as_u64().filter(|id| *id > 0)
            && jobs.len() == 1
        {
            tag.push_str(&format!(",LabAniLink-{id}-Episode-{}", jobs[0]["episode"]));
        }
        let boundary = format!("lab{hash}");
        let mut data = Vec::new();
        for (key, value) in [
            ("tags", tag.as_str()),
            (
                "savepath",
                root.to_str()
                    .ok_or("media path")?
                    .trim_start_matches(r"\\?\"),
            ),
        ] {
            write!(
                data,
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n"
            )?;
        }
        write!(
            data,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"torrents\"; filename=\"lab.torrent\"\r\nContent-Type: application/x-bittorrent\r\n\r\n"
        )?;
        data.extend_from_slice(&bytes);
        write!(data, "\r\n--{boundary}--\r\n")?;
        // Claim before submission. Never blindly retry an uncertain POST.
        if reserve(db, hash)? {
            let mut response = client
                .post(format!("{api}/add"))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .send(data.as_slice())?;
            let body = response.body_mut().read_to_string()?;
            if body.trim() != "Ok."
                && !serde_json::from_str::<Value>(&body).is_ok_and(|result| {
                    result["failure_count"] == 0
                        && result["added_torrent_ids"]
                            .as_array()
                            .is_some_and(|ids| !ids.is_empty())
                })
            {
                return Err("download not accepted".into());
            }
            confirmed(db, hash)?;
        }
        return Ok(false);
    }
    if rows.len() != 1
        || !rows[0]["hash"]
            .as_str()
            .is_some_and(|h| h.eq_ignore_ascii_case(hash))
    {
        return Err("unexpected qBittorrent task identity".into());
    }
    confirmed(db, hash)?;
    let phase = match rows[0]["state"].as_str() {
        Some("error" | "missingFiles") => "error",
        Some("pausedDL" | "stoppedDL") => "paused",
        Some("checkingDL" | "checkingResumeData" | "checkingUP") => "checking",
        _ if rows[0]["progress"].as_f64() == Some(1.) => "verifying",
        _ => "downloading",
    };
    db.execute(
        "UPDATE jobs SET state=?1 WHERE hash=?2 AND state<>?1 AND state<>'verified'",
        params![phase, hash],
    )?;
    if phase != "verifying" {
        return Ok(false);
    }
    let list = get(format!("{api}/files?hash={hash}"))?;
    let mut paths = vec![Value::Null; jobs.len()];
    for file in list.as_array().ok_or("bad files")? {
        let i = file["index"].as_u64().ok_or("index")? as usize;
        if i >= paths.len() || !paths[i].is_null() || file["progress"].as_f64() != Some(1.) {
            return Ok(false);
        }
        paths[i] = file["name"].clone();
    }
    if paths.contains(&Value::Null) {
        return Ok(false);
    }
    task["paths"] = Value::Array(paths);
    Ok(true)
}

// Download decisions use a fresh subscription snapshot. Existing files may
// still be verified after a show is marked watched.
#[cfg(test)]
fn eligible(data: &Value, jobs: &[Value]) -> bool {
    eligible_show(data, jobs).is_some()
}
pub fn eligible_show<'a>(data: &'a Value, jobs: &[Value]) -> Option<&'a Value> {
    if jobs.is_empty() {
        return None;
    }
    let data = data.get("state").unwrap_or(data);
    let mut candidates = data["shows"].as_array()?.iter().filter(|show| {
        (show["subscription"]["enabled"] == true
            || (show.get("subscription").is_none() && show["subscribed"] == true))
            && matches!(show["status"].as_u64(), Some(1 | 3))
            && show["episodes"].as_array().is_some_and(|episodes| {
                jobs.iter().all(|job| {
                    episodes.iter().any(|ep| {
                        ep["id"] == job["episode"]
                            && ep["watched"] == false
                            && ep["skipBackfill"] != true
                            && !ep["files"].as_array().is_some_and(|files| {
                                files.iter().any(|f| f["localExists"] != false)
                            })
                    })
                })
            })
    });
    let show = candidates.next()?;
    candidates.next().is_none().then_some(show)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn respects_retirement_and_missing_data() {
        let jobs = [json!({"episode":12})];
        let mut data = json!({"shows":[{"subscribed":true,"status":3,"episodes":[{"id":12,"watched":false}]}]});
        assert!(eligible(&data, &jobs));
        let vault = json!({"state":{"shows":[{"subscription":{"enabled":true},"status":3,"episodes":[{"id":12,"watched":false}]}]}});
        assert!(eligible(&vault, &jobs));
        data["shows"][0]["status"] = json!(2);
        assert!(!eligible(&data, &jobs));
        data["shows"][0]["status"] = json!(3);
        data["shows"][0]["subscribed"] = json!(false);
        assert!(!eligible(&data, &jobs));
        data["shows"][0]["subscribed"] = json!(true);
        data["shows"][0]["episodes"][0]["watched"] = json!(true);
        assert!(!eligible(&data, &jobs));
        assert!(!eligible(&Value::Null, &jobs));
    }
}

// A reservation survives a crash between POST and acknowledgement. Retry only
// after a fresh empty WebUI lookup and a fresh subscription eligibility check.
fn reserve(db: &mut Connection, hash: &str) -> R<bool> {
    let tx = db.transaction()?;
    let updated=tx.execute("INSERT INTO submission_retry(hash,attempts,due)
 SELECT ?1,1,unixepoch()+30 WHERE EXISTS(SELECT 1 FROM jobs WHERE hash=?1 AND state='queued')
 ON CONFLICT(hash) DO UPDATE SET attempts=min(attempts+1,6),due=unixepoch()+min(900,30*(1<<attempts))
 WHERE due<=unixepoch()",[hash])?;
    tx.commit()?;
    Ok(updated == 1)
}
fn confirmed(db: &mut Connection, hash: &str) -> R<()> {
    let tx = db.transaction()?;
    tx.execute(
        "UPDATE jobs SET state='submitted' WHERE hash=? AND state='queued'",
        [hash],
    )?;
    tx.execute("DELETE FROM submission_retry WHERE hash=?", [hash])?;
    tx.commit()?;
    Ok(())
}
#[test]
fn submission_is_retryable_until_acknowledged() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    db.execute_batch("CREATE TABLE jobs(hash TEXT,state TEXT); INSERT INTO jobs VALUES('test','queued');
 CREATE TABLE submission_retry(hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL,due INTEGER NOT NULL);")?;
    assert!(reserve(&mut db, "test")?);
    assert!(!reserve(&mut db, "test")?);
    db.execute_batch("UPDATE submission_retry SET due=0")?;
    assert!(reserve(&mut db, "test")?);
    confirmed(&mut db, "test")?;
    assert!(!reserve(&mut db, "test")?);
    Ok(())
}
