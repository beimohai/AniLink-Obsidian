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
/** @param {AniLinkData.State} state @returns {Record<string, unknown>} */
export function project(state: AniLinkData.State): Projection {
  const out: Projection = {};
  const hidden = new Set(state.hiddenShows);
  for (const s of state.shows) {
    const root = `s:${s.id}:`;
    out[root + "meta"] = Object.fromEntries(
      ["id", "title", "name", "cover", "date", "total"]
        .filter((k) => s[k] !== undefined)
        .map((k) => [k, s[k]]),
    );
    for (const k of ["status", "rate", "comment", "private"])
      out[root + k] =
        s[k] ?? (k === "comment" ? "" : k === "private" ? false : 0);
    out[`h:${s.id}`] = hidden.has(s.id);
    for (const e of s.episodes || []) {
      out[`e:${s.id}:${e.id}:meta`] = Object.fromEntries(
        ["id", "sort", "ep", "title", "type", "airdate"]
          .filter((k) => e[k] !== undefined)
          .map((k) => [k, e[k]]),
      );
      out[`e:${s.id}:${e.id}:watched`] = !!e.watched;
      out[`e:${s.id}:${e.id}:danmaku`] = e.danmaku
        ? Object.fromEntries(
            ["cid", "offset"]
              .filter((k) => e.danmaku![k] !== undefined)
              .map((k) => [k, e.danmaku![k]]),
          )
        : null;
    }
  }
  for (const id of state.hiddenShows || []) out[`h:${id}`] = true;
  return clone(out);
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
      if (!old || r.n > old.n || (r.n === old.n && r.device > old.device))
        out[key] = { n: r.n, device: r.device, value: clone(r.value) };
    }
  return out;
}
export function capture(
  records: Records,
  before: Projection,
  after: Projection,
  device: string,
) {
  const out = merge(records);
  let n = 0;
  for (const r of Object.values(out)) n = Math.max(n, r.n);
  for (const [key, value] of Object.entries(after))
    if (
      JSON.stringify(value) !== JSON.stringify(before[key]) &&
      valid(key, value)
    )
      out[key] = { n: ++n, device, value: clone(value) };
  return out;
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
