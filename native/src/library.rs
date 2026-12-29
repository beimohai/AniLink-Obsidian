use super::*;
use rusqlite::TransactionBehavior;

pub fn init(db: &Connection) -> R<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS shelf_meta(id INTEGER PRIMARY KEY CHECK(id=1),schema_version INTEGER NOT NULL,revision INTEGER NOT NULL,rows_count INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS shelf_rows(k TEXT PRIMARY KEY,v TEXT NOT NULL CHECK(json_valid(v))) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS shelf_episode_id ON shelf_rows(json_extract(v,'$.id')) WHERE k GLOB 'ep:*';
 INSERT OR IGNORE INTO shelf_meta VALUES(1,1,0,0);
 CREATE TRIGGER IF NOT EXISTS shelf_insert_count AFTER INSERT ON shelf_rows BEGIN UPDATE shelf_meta SET rows_count=rows_count+1 WHERE id=1; END;
 CREATE TRIGGER IF NOT EXISTS shelf_delete_count AFTER DELETE ON shelf_rows BEGIN UPDATE shelf_meta SET rows_count=rows_count-1 WHERE id=1; END;")?;
    Ok(())
}
fn version(db: &Connection) -> R<(i64, i64)> {
    Ok(db.query_row(
        "SELECT revision,rows_count FROM shelf_meta WHERE id=1 AND schema_version=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}
pub fn handle(db: &mut Connection, q: &Value) -> R<Value> {
    let write = q["op"] == "shelfCommit";
    let tx = db.transaction_with_behavior(if write {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    let (revision, count) = version(&tx)?;
    if !write {
        let rows = tx
            .prepare("SELECT k,v FROM shelf_rows ORDER BY k")?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        if rows.len() as i64 != count {
            return Err("incomplete shelf".into());
        }
        tx.commit()?;
        return Ok(json!({"revision":revision,"rows":rows}));
    }
    if q["revision"].as_i64() != Some(revision) {
        return Err("stale shelf revision".into());
    }
    let mut changed = 0;
    {
        let mut put=tx.prepare_cached("INSERT INTO shelf_rows VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE v<>excluded.v")?;
        let mut del = tx.prepare_cached("DELETE FROM shelf_rows WHERE k=?")?;
        for row in q["patch"].as_array().ok_or("missing shelf patch")? {
            let pair = row
                .as_array()
                .filter(|p| p.len() == 2)
                .ok_or("invalid shelf patch")?;
            let key = pair[0]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("invalid shelf key")?;
            changed += if pair[1].is_null() {
                del.execute([key])?
            } else {
                put.execute(params![key, pair[1].as_str().ok_or("invalid shelf value")?])?
            };
        }
    }
    let (_, total) = version(&tx)?;
    if Some(total) != q["count"].as_i64()
        || !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM shelf_rows WHERE k='order')",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err("incomplete shelf patch".into());
    }
    let next = revision + i64::from(changed > 0);
    tx.execute(
        "UPDATE shelf_meta SET revision=?,rows_count=? WHERE id=1",
        params![next, total],
    )?;
    tx.commit()?;
    Ok(json!({"revision":next,"changed":changed}))
}
#[test]
fn rollback_and_concurrent_writer() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    let commit = json!({"op":"shelfCommit","revision":0,"count":1,"patch":[["order","[]"]]});
    handle(&mut db, &commit)?;
    assert!(handle(&mut db, &commit).is_err());
    assert!(handle(&mut db,&json!({"op":"shelfCommit","revision":1,"count":2,"patch":[["order","[1]"],["bad","{"]]})).is_err());
    let snapshot = handle(&mut db, &json!({"op":"shelfRead"}))?;
    assert_eq!(snapshot, json!({"revision":1,"rows":[["order","[]"]]}));
    Ok(())
}

// Read one consistent generation for daemon eligibility, without decoding sync
// revisions, settings, events or the account queue.
pub fn eligibility(db: &mut Connection, jobs: &[Value]) -> R<Option<Value>> {
    let tx = db.transaction()?;
    if version(&tx)?.0 == 0 {
        return Ok(None);
    }
    let mut shows = Vec::new();
    {
        let ids = jobs
            .iter()
            .map(|j| {
                j["episode"]
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or("invalid episode")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut groups = std::collections::BTreeMap::<i64, Vec<Value>>::new();
        let mut stmt=tx.prepare_cached("SELECT k,v FROM shelf_rows WHERE k GLOB 'ep:*' AND json_extract(v,'$.id') IN (SELECT value FROM json_each(?1))")?;
        let mut rows = stmt.query([serde_json::to_string(&ids)?])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let subject = key.split(':').nth(1).ok_or("episode key")?.parse::<i64>()?;
            let ep: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            if key != format!("ep:{subject}:{}", ep["id"]) {
                return Err("episode key mismatch".into());
            }
            groups.entry(subject).or_default().push(ep);
        }
        for (subject, episodes) in groups {
            let raw: String = tx.query_row(
                "SELECT v FROM shelf_rows WHERE k=?",
                [format!("show:{subject}")],
                |r| r.get(0),
            )?;
            let mut show: Value = serde_json::from_str(&raw)?;
            if show["id"] != subject {
                return Err("subject key mismatch".into());
            }
            if show["subscription"]["enabled"] == true {
                show["episodes"] = Value::Array(episodes);
                shows.push(show);
            }
        }
    }
    tx.commit()?;
    Ok(Some(json!({"shows":shows})))
}

#[test]
fn scoped_eligibility() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    let jobs = json!([{"episode":88}]);
    let jobs = jobs.as_array().unwrap();
    assert!(eligibility(&mut db, jobs)?.is_none());
    db.execute_batch(r#"UPDATE shelf_meta SET revision=1,rows_count=0;
 INSERT INTO shelf_rows VALUES('order','[8]'),('show:8','{"id":8,"subscription":{"enabled":true}}'),('ep:8:88','{"id":88}'),('ep:8:89','{"id":89}');"#)?;
    assert_eq!(
        eligibility(&mut db, jobs)?.unwrap()["shows"][0]["episodes"],
        json!([{"id":88}])
    );
    Ok(())
}

#[test]
fn full_disk_rolls_back() -> R<()> {
    let mut db = Connection::open_in_memory()?;
    init(&db)?;
    handle(
        &mut db,
        &json!({"op":"shelfCommit","revision":0,"count":1,"patch":[["order","[]"]]}),
    )?;
    db.execute_batch("PRAGMA max_page_count=16;")?;
    let error=handle(&mut db,&json!({"op":"shelfCommit","revision":1,"count":2,"patch":[["order","[1]"],["large",json!("x".repeat(1024*1024)).to_string()]]})).unwrap_err();
    assert_eq!(
        error
            .downcast_ref::<rusqlite::Error>()
            .and_then(|e| e.sqlite_error_code()),
        Some(rusqlite::ErrorCode::DiskFull)
    );
    assert_eq!(
        handle(&mut db, &json!({"op":"shelfRead"}))?,
        json!({"revision":1,"rows":[["order","[]"]]})
    );
    Ok(())
}
