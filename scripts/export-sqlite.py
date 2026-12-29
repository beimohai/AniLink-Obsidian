"""Export a consistent AniLink desktop snapshot to a NEW offline JSON file."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
from contextlib import closing


def export(db_path):
    uri = db_path.resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("BEGIN")
        if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        version, revision, count = db.execute(
            "SELECT schema_version, revision, rows_count FROM shelf_meta WHERE id=1"
        ).fetchone()
        if version != 1 or revision < 1:
            raise ValueError("Unsupported or uninitialized shelf")
        rows = {k: json.loads(v) for k, v in db.execute("SELECT k,v FROM shelf_rows")}
        if len(rows) != count:
            raise ValueError("Incomplete shelf")
    def take(prefix):
        return {k[len(prefix):]: rows.pop(k) for k in list(rows) if k.startswith(prefix)}
    state = take("state:")
    records = take("sync:")
    state["queue"] = []
    for key in rows.pop("jobs"):
        job = rows.pop("job:" + key)
        if job["key"] != key:
            raise ValueError("Invalid job index")
        state["queue"].append(job)
    state["shows"] = []
    for sid in rows.pop("order"):
        show = rows.pop(f"show:{sid}")
        if show["id"] != sid:
            raise ValueError("Invalid show index")
        show["episodes"] = []
        for eid in rows.pop(f"order:{sid}"):
            episode = rows.pop(f"ep:{sid}:{eid}")
            if episode["id"] != eid:
                raise ValueError("Invalid episode index")
            show["episodes"].append(episode)
        state["shows"].append(show)
    if rows or not isinstance(state.get("settings"), dict):
        raise ValueError("Unexpected shelf rows or missing settings")
    return {"version": 3, "storage": "vault", "records": records, "state": state}


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("database", type=Path)
    args.add_argument("destination", type=Path)
    options = args.parse_args()
    target = options.destination.resolve()
    if ".obsidian" in [part.lower() for part in target.parts] or target.suffix.lower() != ".json":
        args.error("Choose a new .json outside .obsidian")
    data = export(options.database)
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
    with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os,"O_BINARY",0), 0o600), "wb") as f:
        f.write(payload)
    if json.loads(target.read_bytes()) != data:
        raise ValueError("Export verification failed")
    print("Verified", len(data["state"]["shows"]), "shows,", len(data["records"]), "sync records")
