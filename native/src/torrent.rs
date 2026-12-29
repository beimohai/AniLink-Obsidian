use super::*;
use serde_bencode::value::Value as B;
use sha1::{Digest, Sha1};
use std::io::Read;
fn get<'a>(d: &'a B, k: &str) -> Option<&'a B> {
    if let B::Dict(m) = d {
        m.get(k.as_bytes())
    } else {
        None
    }
}
fn num(d: &B, k: &str) -> R<usize> {
    if let Some(B::Int(n)) = get(d, k) {
        return Ok((*n).try_into()?);
    }
    Err("missing length".into())
}
// The daemon can parse one torrent several times per tick. Reuse only
// byte-identical documents and bound retained memory to one small torrent.
thread_local! {
 static LAST_META:std::cell::RefCell<Option<(Vec<u8>,B,String)>>=const {std::cell::RefCell::new(None)};
}
fn read(root: &Path, q: &Value) -> R<(B, String)> {
    let path = local(root, q["torrent"].as_str().ok_or("torrent")?)?;
    if path.metadata()?.len() > 16777216 {
        return Err("oversized torrent".into());
    }
    let raw = fs::read(path)?;
    if let Some(hit) = LAST_META.with(|cache| {
        cache
            .borrow()
            .as_ref()
            .filter(|(data, _, _)| *data == raw)
            .map(|(_, meta, hash)| (meta.clone(), hash.clone()))
    }) {
        return Ok(hit);
    }
    let meta: B = serde_bencode::from_bytes(&raw)?;
    let info = get(&meta, "info").ok_or("info")?;
    let encoded = serde_bencode::to_bytes(info)?;
    if serde_bencode::to_bytes(&meta)? != raw {
        return Err("noncanonical metainfo".into());
    }
    let hash = format!("{:x}", Sha1::digest(encoded));
    if raw.len() <= 524288 {
        LAST_META.with(|cache| *cache.borrow_mut() = Some((raw, meta.clone(), hash.clone())));
    }
    Ok((meta, hash))
}
pub fn single(root: &Path, q: &Value) -> R<Option<String>> {
    let (meta, hash) = read(root, q)?;
    let info = get(&meta, "info").ok_or("info")?;
    if get(info, "files").is_some() || get(info, "pieces").is_none() || num(info, "length")? == 0 {
        return Ok(None);
    }
    Ok(Some(hash))
}
pub fn identity(root: &Path, q: &Value) -> R<String> {
    Ok(read(root, q)?.1)
}
fn is_pad(file: &B) -> bool {
    matches!(get(file,"attr"),Some(B::Bytes(b)) if b.contains(&b'p'))
}
fn validated_files(info: &B) -> R<(&[B], usize, &[u8])> {
    let block = num(info, "piece length")?;
    let Some(B::Bytes(pieces)) = get(info, "pieces") else {
        return Err("requires v1 pieces".into());
    };
    if !(1..=33554432).contains(&block) {
        return Err("piece size".into());
    }
    let files = match get(info, "files") {
        Some(B::List(list)) => list.as_slice(),
        None => std::slice::from_ref(info),
        _ => return Err("files".into()),
    };
    if pieces.is_empty() || !pieces.len().is_multiple_of(20) {
        return Err("invalid pieces".into());
    }
    let total = files.iter().try_fold(0usize, |n, file| -> R<usize> {
        Ok(n.checked_add(num(file, "length")?).ok_or("overflow")?)
    })?;
    if total == 0 || total.div_ceil(block) != pieces.len() / 20 {
        return Err("invalid torrent lengths".into());
    }
    Ok((files, block, pieces))
}
pub fn layout(root: &Path, q: &Value) -> R<(String, usize)> {
    let (meta, hash) = read(root, q)?;
    let (files, _, _) = validated_files(get(&meta, "info").ok_or("info")?)?;
    Ok((hash, files.iter().filter(|f| !is_pad(f)).count()))
}
pub fn bind(db: &mut Connection, root: &Path, q: &Value) -> R<Value> {
    let (meta, hash) = read(root, q)?;
    let info = get(&meta, "info").ok_or("info")?;
    let (files, block, pieces) = validated_files(info)?;
    let inputs = q["paths"].as_array().ok_or("paths")?;
    let mut changes = vec![];
    let mut buf = [0u8; 65536];
    let mut pos = 0usize;
    let mut digest = Sha1::new();
    let mut used = std::collections::HashSet::new();
    for f in files {
        let pad = is_pad(f);
        let mut left = num(f, "length")?;
        if pos.checked_add(left).ok_or("overflow")? > pieces.len() / 20 * block {
            return Err("invalid lengths".into());
        }
        let mut handle = None;
        if !pad {
            let idx = changes.len();
            let p = local(
                root,
                inputs
                    .get(idx)
                    .and_then(Value::as_str)
                    .ok_or("missing task file")?,
            )?;
            if !used.insert(p.clone()) {
                return Err("duplicate file".into());
            }
            let file = fs::File::open(&p)?;
            let m = file.metadata()?;
            if m.len() != left as u64 {
                return Err("size mismatch".into());
            }
            let episode: i64 = db.query_row(
                "SELECT episode FROM jobs WHERE hash=? AND idx=?",
                params![hash, idx],
                |r| r.get(0),
            )?;
            changes.push((p, left, m.modified()?, episode));
            handle = Some(file);
        }
        while left > 0 {
            let n = left.min(buf.len()).min(block - pos % block);
            if let Some(file) = handle.as_mut() {
                file.read_exact(&mut buf[..n])?
            } else {
                buf[..n].fill(0)
            }
            digest.update(&buf[..n]);
            left -= n;
            pos += n;
            if pos.is_multiple_of(block) {
                let end = pos / block * 20;
                if digest.finalize_reset()[..] != pieces[end - 20..end] {
                    return Err("piece mismatch".into());
                }
            }
        }
    }
    if pos == 0 || pos.div_ceil(block) * 20 != pieces.len() || inputs.len() != changes.len() {
        return Err("incomplete pack".into());
    }
    if !pos.is_multiple_of(block) && digest.finalize()[..] != pieces[pieces.len() - 20..] {
        return Err("last piece mismatch".into());
    }
    let tx = db.transaction()?;
    for (i, (p, size, stamp, ep)) in changes.iter().enumerate() {
        if p.metadata()?.modified()? != *stamp {
            return Err("file changed".into());
        }
        let name = p.strip_prefix(root)?.to_str().ok_or("path")?;
        if tx.execute("UPDATE files SET episode=?,hash=?,idx=? WHERE path=? AND size=? AND stamp=? AND (hash IS NULL OR (hash=? AND idx=?))",params![ep,hash,i,name,size,stamp.duration_since(UNIX_EPOCH)?.as_nanos().to_string(),hash,i])?!=1{return Err("stale or conflicting index".into())}
        tx.execute(
            "UPDATE jobs SET state='verified' WHERE hash=? AND idx=?",
            params![hash, i],
        )?;
    }
    tx.commit()?;
    Ok(json!({"hash":hash,"verified":changes.len()}))
}
