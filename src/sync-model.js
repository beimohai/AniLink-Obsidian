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
// Generated from v2/device.ts. Do not edit.
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var stdin_exports = {};
__export(stdin_exports, {
  apply: () => apply,
  capture: () => capture,
  captureLocal: () => captureLocal,
  exchange: () => exchange,
  localSettings: () => localSettings,
  merge: () => merge,
  project: () => project,
  redactSecrets: () => redactSecrets,
  sameRecords: () => sameRecords,
  vaultSettings: () => vaultSettings
});
module.exports = __toCommonJS(stdin_exports);
const clone = (v) => JSON.parse(JSON.stringify(v));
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
  "bgmMirrorData"
];
function localSettings(settings = {}) {
  return clone(
    Object.fromEntries(
      deviceSettingKeys.filter((key) => settings[key] !== void 0).map((key) => [key, settings[key]])
    )
  );
}
const showFields = ["id", "title", "name", "cover", "date", "total"];
const episodeFields = ["id", "sort", "ep", "title", "type", "airdate"];
const commentFields = ["cid", "offset"];
function pickFields(source, keys) {
  const out = {};
  for (const key of keys) {
    const v = source[key];
    if (v !== void 0)
      out[key] = v !== null && typeof v === "object" ? clone(v) : v;
  }
  return out;
}
function project(state) {
  const out = {};
  const hidden = new Set(state.hiddenShows);
  for (const s of state.shows) {
    const root = `s:${s.id}:`;
    out[root + "meta"] = pickFields(s, showFields);
    for (const k of ["status", "rate", "comment", "private"])
      out[root + k] = s[k] ?? (k === "comment" ? "" : k === "private" ? false : 0);
    out[`h:${s.id}`] = hidden.has(s.id);
    for (const e of s.episodes || []) {
      const prefix = "e:" + s.id + ":" + e.id + ":";
      out[prefix + "meta"] = pickFields(e, episodeFields);
      out[prefix + "watched"] = !!e.watched;
      out[prefix + "danmaku"] = e.danmaku ? pickFields(e.danmaku, commentFields) : null;
    }
  }
  for (const id of state.hiddenShows || []) out[`h:${id}`] = true;
  return out;
}
function valid(key, value) {
  if (/^h:\d+$/.test(key) || /^e:\d+:\d+:watched$/.test(key))
    return typeof value === "boolean";
  if (/^s:\d+:(status|rate)$/.test(key))
    return typeof value === "number" && Number.isInteger(value) && (key.endsWith("status") ? value >= 0 && value <= 5 : value >= 0 && value <= 10);
  if (/^s:\d+:private$/.test(key)) return typeof value === "boolean";
  if (/^s:\d+:comment$/.test(key))
    return typeof value === "string" && value.length <= 1e5;
  const fields = /^s:\d+:meta$/.test(key) ? ["id", "title", "name", "cover", "date", "total"] : /^e:\d+:\d+:meta$/.test(key) ? ["id", "sort", "ep", "title", "type", "airdate"] : /^e:\d+:\d+:danmaku$/.test(key) ? ["cid", "offset"] : null;
  return !!fields && (value === null ? key.endsWith(":danmaku") : typeof value === "object" && !Array.isArray(value) && Object.entries(value).every(
    ([k, v]) => fields.includes(k) && ["string", "number"].includes(typeof v) && String(v).length <= 1e4
  ));
}
function revision(n, device, value) {
  return { n, device, value: clone(value) };
}
function ordered(value) {
  return JSON.stringify(
    value,
    value && typeof value === "object" ? Object.keys(value).sort() : void 0
  );
}
function merge(...maps) {
  const out = {};
  for (const map of maps)
    for (const [key, r] of Object.entries(map || {})) {
      if (!r || !Number.isSafeInteger(r.n) || r.n < 1 || r.n >= Number.MAX_SAFE_INTEGER || typeof r.device !== "string" || !/^[a-f0-9]{32}$/.test(r.device) || !valid(key, r.value))
        continue;
      const old = out[key];
      if (!old || r.n > old.n || r.n === old.n && (r.device > old.device || r.device === old.device && !equalField(r.value, old.value) && ordered(r.value) > ordered(old.value)))
        out[key] = revision(r.n, r.device, r.value);
    }
  return out;
}
function capture(records, before, after, device) {
  return captureLocal(merge(records), before, after, device);
}
function equalField(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a, right = b;
  for (const key in left) if (left[key] !== right[key]) return false;
  for (const key in right) if (!Object.hasOwn(left, key)) return false;
  return true;
}
function captureLocal(records, before, after, device) {
  let out = records, n = 0;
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
function sameRecords(a, b) {
  if (a === b) return true;
  if (!b) return false;
  for (const key in a) {
    const x = a[key], y = b[key];
    if (y && Object.keys(y).length !== 3) return false;
    if (!y || x.n !== y.n || x.device !== y.device || !equalField(x.value, y.value))
      return false;
  }
  for (const key in b) if (!Object.hasOwn(a, key)) return false;
  return true;
}
function apply(state, records, makeShow) {
  const shows = new Map(state.shows.map((s) => [s.id, s]));
  const hidden = new Set(state.hiddenShows);
  const entries = Object.entries(records).filter(
    ([key, r]) => valid(key, r.value)
  );
  for (const [key, r] of entries) {
    const match = key.match(/^s:(\d+):meta$/);
    if (!match) continue;
    const id = Number(match[1]);
    if (!shows.has(id)) {
      const meta = r.value;
      const show = makeShow(
        {
          id,
          name: meta.name ?? meta.title ?? "",
          name_cn: meta.title,
          date: meta.date,
          eps: meta.total
        },
        []
      );
      shows.set(id, show);
      state.shows.push(show);
    }
  }
  const indexed = /* @__PURE__ */ new Map();
  for (const [key, r] of entries) {
    const [kind, owner, field, property] = key.split(":");
    const id = Number(owner), show = shows.get(id);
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
        map = new Map(show.episodes.map((ep2) => [ep2.id, ep2]));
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
          watched: false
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
    const id = Number(owner), show = shows.get(id);
    if (!show) continue;
    let map = indexed.get(id);
    if (!map) {
      map = new Map(show.episodes.map((ep2) => [ep2.id, ep2]));
      indexed.set(id, map);
    }
    const ep = map.get(Number(field));
    if (!ep) continue;
    if (property === "danmaku" && ep.danmaku && r.value) {
      const next = r.value;
      if (next.cid === ep.danmaku.cid && next.offset === ep.danmaku.offset)
        continue;
    }
    ep[property] = clone(r.value);
  }
}
function vaultSettings(settings) {
  const copy = { ...settings };
  for (const key of deviceSettingKeys) delete copy[key];
  return copy;
}
function redactSecrets(input, settings) {
  let out = String(input ?? "");
  out = out.replace(
    /([?&](?:token|access_token|pass|password|apikey|api_key|key|auth|cookie|sid)=)[^&\s"'<>]+/gi,
    "$1***"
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
      "networkPlayerSession"
    ]) {
      const secret = settings[key];
      if (typeof secret === "string" && secret.length >= 4)
        out = out.split(secret).join("***");
    }
  }
  return out;
}
async function exchange(adapter, folder, device, current, options) {
  if (!/^[a-f0-9]{32}$/.test(device)) throw Error("\u65E0\u6548\u8BBE\u5907\u6807\u8BC6");
  if (!await adapter.exists(folder)) await adapter.mkdir(folder);
  const files = (await adapter.list(folder)).files.filter(
    (path) => path.startsWith(folder + "/") && /^[a-f0-9]{32}-\d+-[a-f0-9]+\.json$/.test(path.slice(folder.length + 1))
  );
  const remote = {};
  const ownFiles = [];
  const skipped = [];
  for (const path of files) {
    if (path.startsWith(folder + "/" + device + "-")) ownFiles.push(path);
    let doc;
    try {
      doc = JSON.parse(await adapter.read(path));
    } catch (e) {
      if (options?.resilient) {
        skipped.push(path);
        continue;
      }
      throw e;
    }
    if (doc.version !== 1 || !doc.records || typeof doc.records !== "object" || Array.isArray(doc.records)) {
      if (options?.resilient) {
        skipped.push(path);
        continue;
      }
      throw Error("\u589E\u91CF\u5305\u683C\u5F0F\u65E0\u6548");
    }
    const validRecords = merge(doc.records);
    if (!sameRecords(validRecords, doc.records) || Object.values(validRecords).some(
      (r) => !path.startsWith(folder + "/" + r.device + "-")
    )) {
      if (options?.resilient) {
        skipped.push(path);
        continue;
      }
      throw Error("\u589E\u91CF\u5305\u6821\u9A8C\u5931\u8D25");
    }
    for (const [k, v] of Object.entries(validRecords)) {
      const old = remote[k];
      remote[k] = old ? merge({ [k]: old }, { [k]: v })[k] : v;
    }
  }
  const union = merge(current, remote);
  const patch = {};
  let latest = 0;
  for (const [k, r] of Object.entries(union)) {
    if (r.device !== device || sameRecords({ [k]: r }, { [k]: remote[k] }))
      continue;
    patch[k] = r;
    latest = Math.max(latest, r.n);
  }
  const threshold = options?.compactThreshold ?? 16;
  const shouldCompact = Boolean(adapter.remove) && ownFiles.length >= threshold;
  if (shouldCompact) {
    const owned = {};
    let maxN = 0;
    for (const [k, r] of Object.entries(union)) {
      if (r.device !== device) continue;
      owned[k] = r;
      maxN = Math.max(maxN, r.n);
    }
    if (maxN) {
      const checkpoint = folder + "/" + device + "-" + maxN + "-" + Math.random().toString(16).slice(2) + ".json";
      const data = JSON.stringify({ version: 1, records: owned });
      await adapter.write(checkpoint + ".tmp", data);
      if (await adapter.read(checkpoint + ".tmp") !== data)
        throw Error("\u589E\u91CF\u68C0\u67E5\u70B9\u5199\u5165\u4E0D\u5B8C\u6574");
      await adapter.rename(checkpoint + ".tmp", checkpoint);
      for (const oldFile of ownFiles) {
        if (oldFile !== checkpoint)
          await adapter.remove(oldFile).catch(() => {
          });
      }
    }
  } else if (latest) {
    const file = folder + "/" + device + "-" + latest + "-" + Math.random().toString(16).slice(2) + ".json";
    const data = JSON.stringify({ version: 1, records: patch });
    await adapter.write(file + ".tmp", data);
    if (await adapter.read(file + ".tmp") !== data)
      throw Error("\u589E\u91CF\u5305\u5199\u5165\u4E0D\u5B8C\u6574");
    await adapter.rename(file + ".tmp", file);
  }
  return {
    records: union,
    sent: Object.keys(patch).length,
    changed: !sameRecords(current, union),
    compacted: shouldCompact,
    skipped
  };
}
