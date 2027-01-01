/*
 * AniLink-Obsidian
 * Copyright (C) 2026 北漠海 (beimohai)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

"use strict";
type Projection = Record<string, unknown>;
type Revision = { n: number; device: string; value: unknown };
type Records = Record<string, Revision>;
type Settings = Partial<AniLinkData.Settings>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const deviceSettingKeys = [
  "bgmToken",
  "aniUrl",
  "aniKey",
  "abUrl",
  "abToken",
  "qbUrl",
  "qbUser",
  "qbPassword",
  "qbExe",
  "qbProfile",
  "previousQbProxy",
  "downloadRoot",
  "libraryRoot",
  "extraLibraryRoots",
  "multiLibraryEnabled",
  "downloadMode",
  "idleMinutes",
  "wakeMinutes",
  "downloaderOnStartup",
  "clearCompletedTasks",
  "playerExe",
  "playerUrl",
  "playerToken",
  "rcloneExe",
  "remoteRoot",
  "localRoot",
  "remoteEnabled",
  "remoteProtocol",
  "remoteAddress",
  "remoteUser",
  "remotePassword",
  "remoteDirectory",
  "networkPlayer",
  "networkPlayerUrl",
  "networkPlayerToken",
  "networkPlayerSession",
  "networkPlayerRoot",
  "bgmMirror",
  "bgmMirrorApi",
  "bgmMirrorWeb",
  "bgmMirrorData",
] as const;
/** @param {Partial<AniLinkData.Settings>} settings @returns {Partial<AniLinkData.Settings>} */
export function localSettings(settings: Settings = {}) {
  return clone(
    Object.fromEntries(
      deviceSettingKeys
        .filter((key) => settings[key] !== undefined)
        .map((key) => [key, settings[key]]),
    ),
  );
}
// Projection fields are flat JSON scalars. Copy only those fields instead of
// serializing the entire library twice on every save.
const showFields = ["id", "title", "name", "cover", "date", "total"];
const episodeFields = ["id", "sort", "ep", "title", "type", "airdate"];
const commentFields = ["cid", "offset"];
function pickFields(source: Projection, keys: string[]) {
  const out: Projection = {};
  for (const key of keys) {
    const v = source[key];
    if (v !== undefined)
      out[key] = v !== null && typeof v === "object" ? clone(v) : v;
  }
  return out;
}
export function project(state: AniLinkData.State): Projection {
  const out: Projection = {};
  const hidden = new Set(state.hiddenShows);
  for (const s of state.shows) {
    const root = `s:${s.id}:`;
    out[root + "meta"] = pickFields(s, showFields);
    for (const k of ["status", "rate", "comment", "private"])
      out[root + k] =
        s[k] ?? (k === "comment" ? "" : k === "private" ? false : 0);
    out[`h:${s.id}`] = hidden.has(s.id);
    for (const e of s.episodes || []) {
      const prefix = "e:" + s.id + ":" + e.id + ":";
      out[prefix + "meta"] = pickFields(e, episodeFields);
      out[prefix + "watched"] = !!e.watched;
      out[prefix + "danmaku"] = e.danmaku
        ? pickFields(e.danmaku, commentFields)
        : null;
    }
  }
  for (const id of state.hiddenShows || []) out[`h:${id}`] = true;
  return out;
}
/** @param {string} key @param {unknown} value */
function valid(key: string, value: unknown) {
  if (/^h:\d+$/.test(key) || /^e:\d+:\d+:watched$/.test(key))
    return typeof value === "boolean";
  if (/^s:\d+:(status|rate)$/.test(key))
    return (
      typeof value === "number" &&
      Number.isInteger(value) &&
      (key.endsWith("status")
        ? value >= 0 && value <= 5
        : value >= 0 && value <= 10)
    );
  if (/^s:\d+:private$/.test(key)) return typeof value === "boolean";
  if (/^s:\d+:comment$/.test(key))
    return typeof value === "string" && value.length <= 100000;
  const fields = /^s:\d+:meta$/.test(key)
    ? ["id", "title", "name", "cover", "date", "total"]
    : /^e:\d+:\d+:meta$/.test(key)
      ? ["id", "sort", "ep", "title", "type", "airdate"]
      : /^e:\d+:\d+:danmaku$/.test(key)
        ? ["cid", "offset"]
        : null;
  return (
    !!fields &&
    (value === null
      ? key.endsWith(":danmaku")
      : typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(value).every(
          ([k, v]) =>
            fields.includes(k) &&
            ["string", "number"].includes(typeof v) &&
            String(v).length <= 10000,
        ))
  );
}
function revision(n: number, device: string, value: unknown) {
  return { n, device, value: clone(value) };
}
function ordered(value: unknown) {
  return JSON.stringify(
    value,
    value && typeof value === "object" ? Object.keys(value).sort() : undefined,
  );
}
export function merge(...maps: (Records | undefined)[]): Records {
  const out: Records = {};
  for (const map of maps)
    for (const [key, r] of Object.entries(map || {})) {
      if (
        !r ||
        !Number.isSafeInteger(r.n) ||
        r.n < 1 ||
        r.n >= Number.MAX_SAFE_INTEGER ||
        typeof r.device !== "string" ||
        !/^[a-f0-9]{32}$/.test(r.device) ||
        !valid(key, r.value)
      )
        continue;
      const old = out[key];
      if (
        !old ||
        r.n > old.n ||
        (r.n === old.n &&
          (r.device > old.device ||
            (r.device === old.device &&
              !equalField(r.value, old.value) &&
              ordered(r.value) > ordered(old.value))))
      )
        out[key] = revision(r.n, r.device, r.value);
    }
  return out;
}
export function capture(
  records: Records,
  before: Projection,
  after: Projection,
  device: string,
) {
  return captureLocal(merge(records), before, after, device);
}
function equalField(a: unknown, b: unknown) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Projection,
    right = b as Projection;
  for (const key in left) if (left[key] !== right[key]) return false;
  for (const key in right) if (!Object.hasOwn(left, key)) return false;
  return true;
}
// Only called with device-owned records already validated at the load/merge boundary.
export function captureLocal(
  records: Records,
  before: Projection,
  after: Projection,
  device: string,
) {
  let out = records,
    n = 0;
  for (const key in after) {
    const v = after[key];
    if (equalField(v, before[key]) || !valid(key, v)) continue;
    if (out === records) {
      out = { ...records };
      for (const id in records) n = Math.max(n, records[id].n);
    }
    out[key] = revision(++n, device, v);
  }
  return out;
}
// Compare revisions independently of JSON property order. If a stale snapshot
// replaced newer local revisions, publish the union once even if the UI is current.
export function sameRecords(a: Records, b: Records | undefined) {
  if (a === b) return true;
  if (!b) return false;
  for (const key in a) {
    const x = a[key],
      y = b[key];
    if (y && Object.keys(y).length !== 3) return false;
    if (
      !y ||
      x.n !== y.n ||
      x.device !== y.device ||
      !equalField(x.value, y.value)
    )
      return false;
  }
  for (const key in b) if (!Object.hasOwn(a, key)) return false;
  return true;
}
export function apply(
  state: AniLinkData.State,
  records: Records,
  makeShow: (
    subject: AniLinkData.BangumiSubject,
    episodes: unknown[],
  ) => AniLinkData.Show,
) {
  const shows = new Map(state.shows.map((s) => [s.id, s]));
  const hidden = new Set(state.hiddenShows);
  const entries = Object.entries(records).filter(([key, r]) =>
    valid(key, r.value),
  );
  for (const [key, r] of entries) {
    const match = key.match(/^s:(\d+):meta$/);
    if (!match) continue;
    const id = Number(match[1]);
    if (!shows.has(id)) {
      const meta = r.value as Partial<AniLinkData.Show>;
      const show = makeShow(
        {
          id,
          name: meta.name ?? meta.title ?? "",
          name_cn: meta.title,
          date: meta.date,
          eps: meta.total,
        },
        [],
      );
      shows.set(id, show);
      state.shows.push(show);
    }
  }
  const indexed = new Map<number, Map<number, AniLinkData.Episode>>();
  for (const [key, r] of entries) {
    const [kind, owner, field, property] = key.split(":");
    const id = Number(owner),
      show = shows.get(id);
    if (kind === "h") {
      if (r.value) hidden.add(id);
      else hidden.delete(id);
      continue;
    }
    if (!show) continue;
    if (kind === "s") {
      if (field === "meta") Object.assign(show, r.value, { id });
      else show[field] = r.value;
    } else if (property === "meta") {
      let map = indexed.get(id);
      if (!map) {
        map = new Map(show.episodes.map((ep) => [ep.id, ep]));
        indexed.set(id, map);
      }
      const eid = Number(field);
      let ep = map.get(eid);
      if (!ep) {
        ep = {
          id: eid,
          sort: 0,
          type: 0,
          airdate: "",
          title: "",
          files: [],
          watched: false,
        };
        show.episodes.push(ep);
        map.set(eid, ep);
      }
      Object.assign(ep, r.value, { id: eid });
    }
  }
  state.hiddenShows = [...hidden];
  for (const [key, r] of entries) {
    const [kind, owner, field, property] = key.split(":");
    if (kind !== "e" || property === "meta") continue;
    const id = Number(owner),
      show = shows.get(id);
    if (!show) continue;
    let map = indexed.get(id);
    if (!map) {
      map = new Map(show.episodes.map((ep) => [ep.id, ep]));
      indexed.set(id, map);
    }
    const ep = map.get(Number(field));
    if (!ep) continue;
    if (property === "danmaku" && ep.danmaku && r.value) {
      const next = r.value as { cid?: number; offset?: number };
      if (next.cid === ep.danmaku.cid && next.offset === ep.danmaku.offset)
        continue;
    }
    ep[property] = clone(r.value);
  }
}
export function vaultSettings(settings: Settings) {
  const copy = { ...settings };
  for (const key of deviceSettingKeys) delete copy[key];
  return copy;
}

// Portable, append-only exchange. A record's writer is the only device publishing it.
// No device settings, credentials, file paths or jobs participate.
type DeltaAdapter = {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  list(path: string): Promise<{ files: string[] }>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove?(path: string): Promise<void>;
};
export function redactSecrets(
  input: string,
  settings?: Partial<AniLinkData.Settings>,
) {
  let out = String(input ?? "");
  out = out.replace(
    /([?&](?:token|access_token|pass|password|apikey|api_key|key|auth|cookie|sid)=)[^&\s"'<>]+/gi,
    "$1***",
  );
  out = out.replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, "$1***:***@");
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***");
  out = out.replace(/(SID=|Cookie:\s*)[^\s;,\r\n]+/gi, "$1***");
  if (settings) {
    for (const key of [
      "bgmToken",
      "qbPassword",
      "aniKey",
      "abToken",
      "playerToken",
      "remotePassword",
      "networkPlayerToken",
      "networkPlayerSession",
    ] as const) {
      const secret = settings[key];
      if (typeof secret === "string" && secret.length >= 4)
        out = out.split(secret).join("***");
    }
  }
  return out;
}
const verifiedDeltaCache = new WeakMap<DeltaAdapter, Map<string, Records>>();
export async function exchange(
  adapter: DeltaAdapter,
  folder: string,
  device: string,
  current: Records,
  options?: { compactThreshold?: number; resilient?: boolean },
) {
  if (!/^[a-f0-9]{32}$/.test(device)) throw Error("无效设备标识");
  if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
  const files = (await adapter.list(folder)).files.filter(
    (path) =>
      path.startsWith(folder + "/") &&
      /^[a-f0-9]{32}-\d+-[a-f0-9]+\.json$/.test(path.slice(folder.length + 1)),
  );
  let cache = verifiedDeltaCache.get(adapter);
  if (!cache) {
    cache = new Map<string, Records>();
    verifiedDeltaCache.set(adapter, cache);
  }
  const activeSet = new Set(files);
  for (const key of cache.keys()) {
    if (!activeSet.has(key)) cache.delete(key);
  }
  const remote: Records = {};
  const validOwnFiles: string[] = [];
  let ownReadFailed = false;
  const skipped: string[] = [];
  for (const path of files) {
    const isOwn = path.startsWith(folder + "/" + device + "-");
    const cachedRecords = cache.get(path);
    if (cachedRecords) {
      for (const [k, v] of Object.entries(cachedRecords)) {
        const old = remote[k];
        remote[k] = old ? merge({ [k]: old }, { [k]: v })[k] : v;
      }
      if (isOwn) validOwnFiles.push(path);
      continue;
    }
    let doc: { version?: number; records?: Records };
    try {
      doc = JSON.parse(await adapter.read(path));
    } catch (e) {
      if (options?.resilient) {
        if (isOwn) ownReadFailed = true;
        skipped.push(path);
        continue;
      }
      throw e;
    }
    if (
      doc?.version !== 1 ||
      !doc.records ||
      typeof doc.records !== "object" ||
      Array.isArray(doc.records)
    ) {
      if (options?.resilient) {
        if (isOwn) ownReadFailed = true;
        skipped.push(path);
        continue;
      }
      throw Error("增量包格式无效");
    }
    const validRecords = merge(doc.records);
    if (
      !sameRecords(validRecords, doc.records) ||
      Object.values(validRecords).some(
        (r) => !path.startsWith(folder + "/" + r.device + "-"),
      )
    ) {
      if (options?.resilient) {
        if (isOwn) ownReadFailed = true;
        skipped.push(path);
        continue;
      }
      throw Error("增量包校验失败");
    }
    cache.set(path, validRecords);
    for (const [k, v] of Object.entries(validRecords)) {
      const old = remote[k];
      remote[k] = old ? merge({ [k]: old }, { [k]: v })[k] : v;
    }
    if (isOwn) validOwnFiles.push(path);
  }
  const union = merge(current, remote);
  const patch: Records = {};
  let latest = 0;
  for (const [k, r] of Object.entries(union)) {
    if (r.device !== device || sameRecords({ [k]: r }, { [k]: remote[k] }))
      continue;
    patch[k] = r;
    latest = Math.max(latest, r.n);
  }
  const threshold = options?.compactThreshold ?? 16;
  const shouldCompact =
    Boolean(adapter.remove) && !ownReadFailed && validOwnFiles.length >= threshold;
  if (shouldCompact) {
    const owned: Records = {};
    let maxN = 0;
    for (const [k, r] of Object.entries(union)) {
      if (r.device !== device) continue;
      owned[k] = r;
      maxN = Math.max(maxN, r.n);
    }
    if (maxN) {
      const checkpoint =
        folder +
        "/" +
        device +
        "-" +
        maxN +
        "-" +
        Math.random().toString(16).slice(2) +
        ".json";
      const data = JSON.stringify({ version: 1, records: owned });
      await adapter.write(checkpoint + ".tmp", data);
      if ((await adapter.read(checkpoint + ".tmp")) !== data)
        throw Error("增量检查点写入不完整");
      // A sync client can replace an already cached file under the same name.
      // Revalidate the complete input set before allowing destructive compaction.
      for (const oldFile of validOwnFiles) {
        try {
          const saved = JSON.parse(await adapter.read(oldFile));
          if (saved?.version !== 1 || !sameRecords(cache.get(oldFile)!, saved.records))
            throw Error("增量包已变化");
        } catch (error) {
          cache.delete(oldFile);
          await adapter.remove!(checkpoint + ".tmp").catch(() => {});
          if (!options?.resilient) throw error;
          return { records: union, sent: 0, changed: !sameRecords(current, union), compacted: false, skipped: [...skipped, oldFile] };
        }
      }
      await adapter.rename(checkpoint + ".tmp", checkpoint);
      if ((await adapter.read(checkpoint)) !== data)
        throw Error("增量检查点发布后校验失败");
      for (const oldFile of validOwnFiles) {
        if (oldFile !== checkpoint)
          await adapter.remove!(oldFile).catch(() => {});
      }
    }
  } else if (latest) {
    const file =
      folder +
      "/" +
      device +
      "-" +
      latest +
      "-" +
      Math.random().toString(16).slice(2) +
      ".json";
    const data = JSON.stringify({ version: 1, records: patch });
    await adapter.write(file + ".tmp", data);
    if ((await adapter.read(file + ".tmp")) !== data)
      throw Error("增量包写入不完整");
    await adapter.rename(file + ".tmp", file);
  }
  return {
    records: union,
    sent: Object.keys(patch).length,
    changed: !sameRecords(current, union),
    compacted: shouldCompact,
    skipped,
  };
}
