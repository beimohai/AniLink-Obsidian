use super::*;
use rusqlite::TransactionBehavior;

pub fn init(db: &Connection) -> R<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS shelf_meta(id INTEGER PRIMARY KEY CHECK(id=1),schema_version INTEGER NOT NULL,revision INTEGER NOT NULL,rows_count INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS shelf_rows(k TEXT PRIMARY KEY,v TEXT NOT NULL CHECK(json_valid(v))) WITHOUT ROWID;
 INSERT OR IGNORE INTO shelf_meta VALUES(1,1,0,0);")?;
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
    let total: i64 = tx.query_row("SELECT count(*) FROM shelf_rows", [], |r| r.get(0))?;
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
pub fn eligibility(db: &mut Connection) -> R<Option<Value>> {
    let tx = db.transaction()?;
    if version(&tx)?.0 == 0 {
        return Ok(None);
    }
    let mut shows = Vec::new();
    {
        let mut query = tx.prepare("SELECT v FROM shelf_rows WHERE k>='show:' AND k<'show;'")?;
        let mut episodes = tx.prepare("SELECT v FROM shelf_rows WHERE k>=? AND k<?")?;
        for item in query.query_map([], |r| r.get::<_, String>(0))? {
            let mut show: Value = serde_json::from_str(&item?)?;
            if show["subscription"]["enabled"] != true {
                continue;
            }
            let id = show["id"].as_i64().ok_or("missing subject id")?;
            let mut rows = vec![];
            for ep in episodes.query_map([format!("ep:{id}:"), format!("ep:{id};")], |r| {
                r.get::<_, String>(0)
            })? {
                rows.push(serde_json::from_str::<Value>(&ep?)?);
            }
            show["episodes"] = Value::Array(rows);
            shows.push(show);
        }
    }
    tx.commit()?;
    Ok(Some(json!({"shows":shows})))
}
