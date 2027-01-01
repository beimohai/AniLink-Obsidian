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
// BEGIN GENERATED SHARED TS — edit src/shared.ts and src/clients.ts
function feedPath(show) {
  return `AniLink-${show.id}`;
}
function ruleName(show) {
  return `AniLink-${show.id}`;
}
function episodeRanges(values) {
  const numbers = [...new Set(values)].sort((a, b) => a - b);
  const ranges = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i];
    let last = first;
    while (i + 1 < numbers.length && numbers[i + 1] === last + 1)
      last = numbers[++i];
    ranges.push(first === last ? String(first) : first + "-" + last);
  }
  return ranges.join("\u3001");
}
function episodeDownloadTag(showId, episodeId) {
  return `AniLink-${showId}-Episode-${episodeId}`;
}
function accountTag(token) {
  const raw = String(token || "");
  if (!raw) return "";
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return "acct:" + (hash >>> 0).toString(16).padStart(8, "0");
}
function queueJob(state, job) {
  const account = job.account || state.bgmAccountId || accountTag(state.settings?.bgmToken) || "";
  const found = state.queue.find(
    (x) => x.key === job.key && (x.account || "") === account
  );
  if (found) {
    found.payload = { ...found.payload, ...job.payload };
    found.error = "";
    found.attempts = 0;
    found.updated = Date.now();
    found.revision = (found.revision || 0) + 1;
    if (account) found.account = account;
    return found;
  }
  const item = {
    ...job,
    ...account ? { account } : {},
    attempts: 0,
    error: "",
    updated: Date.now(),
    revision: 1
  };
  state.queue.push(item);
  return item;
}
function rssTorrentHash(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "magnet:") {
      let v2;
      for (const topic of url.searchParams.getAll("xt")) {
        const hash = topic.match(
          /^urn:btih:([a-f0-9]{40}|[a-z2-7]{32})$/i
        )?.[1];
        if (hash?.length === 40) return hash.toLowerCase();
        if (hash) {
          const bits = [...hash.toUpperCase()].map(
            (char) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char).toString(2).padStart(5, "0")
          ).join("");
          return bits.match(/.{8}/g).map((byte) => parseInt(byte, 2).toString(16).padStart(2, "0")).join("");
        }
        v2 ||= topic.match(/^urn:btmh:1220([a-f0-9]{64})$/i)?.[1].toLowerCase();
      }
      return v2;
    }
    if (["https:", "http:"].includes(url.protocol) && ["mikanani.me", "mikanime.tv"].includes(url.hostname))
      return (url.pathname.match(
        /^\/Download\/\d{8}\/([a-f0-9]{40})\.torrent$/i
      ) || url.pathname.match(
        /^\/Home\/Episode\/([a-f0-9]{40})\/?$/i
      ))?.[1].toLowerCase();
    return void 0;
  } catch {
    return void 0;
  }
}
function rssEpisodeId(show, article) {
  const ids = /* @__PURE__ */ new Set();
  const explicit = String(article.bangumiEpisodeId ?? "");
  if (/^[1-9]\d*$/.test(explicit)) ids.add(Number(explicit));
  for (const value of [article.link, article.id]) {
    try {
      const url = new URL(String(value));
      if (!["http:", "https:"].includes(url.protocol) || !["bgm.tv", "bangumi.tv", "chii.in"].includes(url.hostname))
        continue;
      const id2 = url.pathname.match(/^\/ep\/([1-9]\d*)\/?$/)?.[1];
      if (id2) ids.add(Number(id2));
    } catch {
      continue;
    }
  }
  if (!ids.size) return void 0;
  if (ids.size !== 1) return null;
  const id = [...ids][0];
  return show.episodes.some((episode) => episode.id === id) ? id : null;
}
function rememberMedia(show, file, id, manual = false) {
  if (!id || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(file.hash || "") || !Number.isInteger(file.index) || file.index < 0)
    return;
  const history = show.torrentBindings ??= {};
  const key = file.hash.toLowerCase() + ":" + file.index;
  if (history[key]?.manual && !manual) {
    if (history[key].id === id && file.localIdentity)
      history[key].identity = file.localIdentity;
    return;
  }
  history[key] = {
    id,
    size: file.size || 0,
    manual,
    identity: file.localIdentity || history[key]?.identity
  };
}
function rememberRelease(show, hashes, id, single) {
  for (const hash of hashes) {
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(hash)) continue;
    const key = hash.toLowerCase();
    const history = show.releaseBindings ??= {};
    const old = history[key];
    history[key] = old && old.id !== id ? { id: null } : { id, single };
  }
}
function localMediaIdentity(stat) {
  return stat?.ino && stat.birthtimeMs ? `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.size}:${stat.mtimeMs}` : "";
}
function reconcileQueue(state) {
  const shows = new Map(state.shows.map((s) => [s.id, s]));
  for (const job of state.queue) {
    const s = shows.get(job.showId);
    if (!s) continue;
    let current;
    if (job.kind === "collection")
      current = {
        type: s.status,
        rate: s.rate,
        comment: s.comment,
        private: s.private
      };
    else if (job.kind === "episode") {
      const ep = s.episodes.find((e) => e.id === job.episodeId);
      if (!ep) continue;
      current = { type: ep.watched ? 2 : 0 };
    } else continue;
    const changed = Object.entries(current).filter(
      ([key, value]) => job.payload && Object.hasOwn(job.payload, key) && value !== job.payload[key]
    );
    if (changed.length)
      queueJob(state, { ...job, payload: Object.fromEntries(changed) });
  }
}
function applyMobileProgress(state, show, entries) {
  const pending = new Set(
    state.queue.filter((j) => j.kind === "episode").map((j) => j.episodeId)
  );
  const episodes = new Map(show.episodes.map((e) => [e.id, e]));
  for (const row of entries) {
    const ep = row?.episode && episodes.get(row.episode.id);
    if (ep && !pending.has(ep.id) && Number.isInteger(row.type))
      ep.watched = row.type === 2;
  }
  show.progressAt = Date.now();
}
function playerLaunch(exe, platform, video, extras) {
  const files = [video, ...new Set(extras.filter((v) => v && v !== video))];
  if (files.some((v) => v.includes("\0") || files.length > 1 && v.includes("|")))
    throw Error("\u65E0\u6548\u64AD\u653E\u8DEF\u5F84");
  const arg = files.length > 1 ? "ddplay:" + encodeURIComponent(files.join("|")) : video;
  const mac = platform === "darwin" && /\.app$/i.test(exe);
  return { command: mac ? "open" : exe, args: mac ? ["-a", exe, arg] : [arg] };
}
function groupUpdate(rows, single, resolve) {
  const kinds = /* @__PURE__ */ new Set();
  let number = 0, date = Infinity;
  for (const row of rows || []) {
    const e = resolve(row);
    if (!e || !single && e.type !== 0) continue;
    if (single) kinds.add(e.type === 0 ? "\u6B63\u7247" : "SP");
    const n = single ? 1 : e.ep || e.sort;
    const published = Date.parse(row.date || "");
    if (n > number) {
      number = n;
      date = Infinity;
    }
    if (n === number && Number.isFinite(published))
      date = single && Number.isFinite(date) ? Math.max(date, published) : Math.min(date, published);
  }
  return { number, date, label: [...kinds].sort().reverse().join("+") };
}
function compareGroups(a, b) {
  return b.number - a.number || (a.date === b.date ? 0 : a.date - b.date);
}
class Http {
  timeoutMs;
  transport;
  constructor(transport, timeoutMs = 2e4) {
    this.timeoutMs = timeoutMs;
    this.transport = this.withTimeout(transport);
  }
  withTimeout(transport) {
    return async (request) => {
      if (!this.timeoutMs || !["GET", "HEAD", "PROPFIND"].includes(request.method || "GET") && !request.url.includes("/search/subjects"))
        return transport(request);
      const schedule = typeof setTimeout === "function" ? setTimeout : window.setTimeout.bind(window);
      const cancel = typeof clearTimeout === "function" ? clearTimeout : window.clearTimeout.bind(window);
      let timer;
      try {
        return await Promise.race([
          transport(request),
          /** @type {Promise<never>} */
          new Promise((_, reject) => {
            timer = schedule(
              () => reject(Error("\u8BFB\u53D6\u8D85\u65F6\uFF0C\u53EF\u91CD\u8BD5")),
              this.timeoutMs
            );
          })
        ]);
      } finally {
        if (timer !== void 0) cancel(timer);
      }
    };
  }
  async request(url, method = "GET", body, headers = {}) {
    const read = () => this.transport({ url, method, body, headers, throw: false });
    const retry = method === "GET" && /^https:\/\//i.test(url) && body == null;
    let r;
    try {
      r = await read();
    } catch (error) {
      if (!retry || !/ECONNRESET|EAI_AGAIN|ERR_CONNECTION_RESET/.test(String(error)))
        throw error;
    }
    if (retry && (!r || [502, 503, 504].includes(r.status))) {
      await new Promise((resolve) => (typeof window !== "undefined" && typeof window.setTimeout === "function" ? window : { setTimeout, clearTimeout }).setTimeout(resolve, 250));
      r = await read();
    }
    if (!r) throw Error("\u65E0\u54CD\u5E94");
    if (r.status < 200 || r.status >= 300)
      throw Error(`\u8BF7\u6C42\u5931\u8D25 HTTP ${r.status}`);
    return r;
  }
  async json(url, method = "GET", body, headers = {}) {
    const r = await this.request(
      url,
      method,
      body === void 0 ? void 0 : JSON.stringify(body),
      { "Content-Type": "application/json", ...headers }
    );
    return r.text ? JSON.parse(r.text) : null;
  }
}
class Bangumi {
  http;
  token;
  baseUrl;
  constructor(http, token, baseUrl2 = "https://api.bgm.tv") {
    this.http = http;
    this.token = token;
    this.baseUrl = baseUrl2;
  }
  async call(endpoint, method = "GET", body) {
    const headers = {
      "User-Agent": "AniLink/0.1.0 (Obsidian desktop integration)",
      ...this.token ? { Authorization: `Bearer ${this.token}` } : {}
    };
    try {
      return await this.http.json(
        this.baseUrl + endpoint,
        method,
        body,
        headers
      );
    } catch (error) {
      const readOnly = method === "GET" || method === "POST" && endpoint.startsWith("/v0/search/subjects?");
      const missingRoute = /HTTP 404\b/.test(String(error)) && (method === "POST" && /^\/v0\/users\/-\/collections\/\d+$/.test(endpoint) || method === "PUT" && /^\/v0\/users\/-\/collections\/-\/episodes\/\d+$/.test(endpoint));
      if (!readOnly && !missingRoute || !["https://api.bgm.lat", "https://api.bangumi.lat"].includes(
        this.baseUrl
      ))
        throw error;
      return this.http.json(
        "https://api.bgm.tv" + endpoint,
        method,
        body,
        headers
      );
    }
  }
  search(keyword, offset = 0, sort = "match") {
    return this.call(`/v0/search/subjects?limit=20&offset=${offset}`, "POST", {
      keyword,
      sort,
      filter: { type: [2] }
    });
  }
  async pages(endpoint) {
    const out = [];
    for (let offset = 0; offset < 1e4; offset += 100) {
      const r = await this.call(
        endpoint + (endpoint.includes("?") ? "&" : "?") + `limit=100&offset=${offset}`
      );
      if (!r || !Array.isArray(r.data)) throw Error("Invalid Bangumi page");
      out.push(...r.data);
      if (out.length >= r.total || r.data.length < 100) return out;
    }
    throw Error("\u5206\u9875\u6570\u91CF\u5F02\u5E38\uFF0C\u8BF7\u7F29\u5C0F\u8303\u56F4");
  }
  episodes(id) {
    return this.pages(`/v0/episodes?subject_id=${id}`);
  }
  collection(id) {
    return this.call(`/v0/users/-/collections/${id}`, "POST", {});
  }
  async send(job) {
    if (!this.token) throw Error("\u8BF7\u5728\u8FDE\u63A5\u8BBE\u7F6E\u4E2D\u586B\u5199 Bangumi Access Token");
    if (job.kind === "collection")
      return this.call(
        `/v0/users/-/collections/${job.showId}`,
        "POST",
        job.payload
      );
    if (job.kind === "episode")
      return this.call(
        `/v0/users/-/collections/-/episodes/${job.episodeId}`,
        "PUT",
        job.payload
      );
    throw Error("\u672A\u77E5\u540C\u6B65\u4EFB\u52A1");
  }
}
class QBittorrent {
  http;
  settings;
  cookie;
  constructor(http, settings) {
    this.http = http;
    this.settings = {
      qbUrl: settings.qbUrl,
      qbUser: settings.qbUser,
      qbPassword: settings.qbPassword
    };
    this.cookie = "";
  }
  async login() {
    const s = this.settings;
    const r = await this.http.request(
      baseUrl(s.qbUrl) + "/api/v2/auth/login",
      "POST",
      new URLSearchParams({
        username: s.qbUser,
        password: s.qbPassword
      }).toString(),
      {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: baseUrl(s.qbUrl)
      }
    );
    if (r.status !== 204 && r.text.trim() !== "Ok.")
      throw Error("qBittorrent \u767B\u5F55\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5 Web UI \u7528\u6237\u540D\u548C\u5BC6\u7801");
    const raw = Object.entries(r.headers || {}).find(
      ([k]) => k.toLowerCase() === "set-cookie"
    )?.[1];
    this.cookie = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map((v) => String(v).split(";")[0]).join("; ");
  }
  async call(endpoint, params, again = true) {
    if (!this.cookie) await this.login();
    const headers = {
      Referer: baseUrl(this.settings.qbUrl),
      Cookie: this.cookie
    };
    if (params) headers["Content-Type"] = "application/x-www-form-urlencoded";
    const r = await this.http.transport({
      url: baseUrl(this.settings.qbUrl) + "/api/v2/" + endpoint,
      method: params ? "POST" : "GET",
      body: params ? new URLSearchParams(params).toString() : void 0,
      headers,
      throw: false
    });
    if (r.status === 403 && again) {
      this.cookie = "";
      return this.call(endpoint, params, false);
    }
    if (r.status < 200 || r.status >= 300)
      throw Error(`qBittorrent HTTP ${r.status}`);
    try {
      return JSON.parse(r.text);
    } catch {
      return r.text;
    }
  }
  async feed(show, sub = show.subscription) {
    feedUrl(sub.feed);
    const items = await this.call("rss/items");
    const key = feedPath(show);
    if (!items[key])
      await this.call("rss/addFeed", { url: sub.feed, path: key });
    else if ((typeof items[key] === "string" ? items[key] : items[key].url) !== sub.feed)
      throw Error("\u8BE5\u756A\u5267\u5DF2\u7ED1\u5B9A\u53E6\u4E00 RSS\uFF0C\u8BF7\u5148\u505C\u7528\u5E76\u79FB\u9664\u65E7\u8BA2\u9605");
    await this.call("rss/refreshItem", { itemPath: key });
    return key;
  }
  async install(show, sub = show.subscription) {
    const rule = buildRule(show, sub);
    await this.feed(show, sub);
    const prefs = await this.call("app/preferences");
    if (!prefs.rss_processing_enabled || !prefs.rss_auto_downloading_enabled)
      throw Error(
        "\u8BF7\u5148\u5728 qBittorrent \u4E2D\u542F\u7528 RSS \u83B7\u53D6\u4E0E RSS \u81EA\u52A8\u4E0B\u8F7D\uFF0C\u518D\u4FDD\u5B58\u8BA2\u9605"
      );
    const cats = await this.call(
      "torrents/categories"
    );
    if (!cats[feedPath(show)])
      await this.call("torrents/createCategory", {
        category: feedPath(show),
        savePath: sub.savePath || ""
      });
    await this.call("rss/setRule", {
      ruleName: ruleName(show),
      ruleDef: JSON.stringify(rule)
    });
  }
  async setRule(show, sub = show.subscription) {
    await this.call("rss/setRule", {
      ruleName: ruleName(show),
      ruleDef: JSON.stringify(buildRule(show, sub))
    });
  }
  async removeSubscription(show) {
    const rules = await this.call("rss/rules");
    if (rules[ruleName(show)])
      await this.call("rss/removeRule", { ruleName: ruleName(show) });
    const items = await this.call("rss/items");
    if (items[feedPath(show)])
      await this.call("rss/removeItem", { path: feedPath(show) });
  }
  async articles(show, sub) {
    await this.feed(show, sub);
    const data = await this.call("rss/items?withData=true");
    return data[feedPath(show)]?.articles || [];
  }
  torrents(show) {
    return this.call(
      "torrents/info?category=" + encodeURIComponent(feedPath(show))
    );
  }
  files(hash) {
    return this.call("torrents/files?hash=" + encodeURIComponent(hash));
  }
  delete(hash) {
    return this.call("torrents/delete", { hashes: hash, deleteFiles: "true" });
  }
}
async function submitDownload(http, qb, qbUrl, folder, category, taskTags, paused, magnet, bytes, obsolete) {
  if (!!bytes === !!magnet || [folder, category, taskTags].some((v) => /[\r\n]/.test(v)))
    throw Error("\u65E0\u6548\u7684\u4E0B\u8F7D\u53C2\u6570");
  const boundary = "AniLink" + Date.now();
  const chunks = [];
  for (const [k, v] of Object.entries({
    savepath: folder,
    category,
    tags: taskTags,
    paused: String(paused),
    stopped: String(paused),
    ...magnet ? { urls: magnet } : {}
  }))
    chunks.push(
      Buffer.from(
        `--${boundary}\r
Content-Disposition: form-data; name="${k}"\r
\r
${v}\r
`
      )
    );
  if (bytes)
    chunks.push(
      Buffer.from(
        `--${boundary}\r
Content-Disposition: form-data; name="torrents"; filename="episode.torrent"\r
Content-Type: application/x-bittorrent\r
\r
`
      ),
      bytes,
      Buffer.from("\r\n")
    );
  chunks.push(Buffer.from(`--${boundary}--\r
`));
  const payload = Buffer.concat(chunks);
  if (!qb.cookie) await qb.login();
  if (obsolete()) return false;
  const response = await http.request(
    baseUrl(qbUrl) + "/api/v2/torrents/add",
    "POST",
    payload.buffer.slice(
      payload.byteOffset,
      payload.byteOffset + payload.byteLength
    ),
    {
      "Content-Type": "multipart/form-data; boundary=" + boundary,
      Referer: baseUrl(qbUrl),
      Cookie: qb.cookie || ""
    }
  );
  let accepted;
  try {
    const result = JSON.parse(response.text);
    accepted = Array.isArray(result.added_torrent_ids) && result.added_torrent_ids.length > 0 && result.failure_count === 0;
  } catch {
    accepted = response.text.trim() === "Ok.";
  }
  if (!accepted) throw Error("\u4E0B\u8F7D\u5668\u62D2\u7EDD\u79CD\u5B50\uFF1A" + response.text.slice(0, 100));
  return true;
}
// END GENERATED SHARED TS
// Standalone Node tests have no window; the Obsidian bundle uses its SDK Platform.
const { Platform } = typeof window === "undefined" ? { Platform: { isDesktop: true } } : /** @type {typeof import('obsidian')} */ (require("obsidian"));
const path = Platform.isDesktop ? /** @type {typeof import("node:path")} */ (require("path")) : null;
const VIDEO = /\.(mkv|mp4|avi|webm|mov|m4v|ts)$/i;
const SINGLE_EPISODE_TASK_TAG = "AniLink-SingleEpisode";
const TYPED_EPISODE = "\\bS\\d{1,2}E(\\d{1,3})(?!\\d)";
const TYPED_RANGE = "(?:E\\d|\\s*[-~～]\\s*(?:(?:S\\d{1,2})?E\\d|\\d{1,3}(?=v\\d|\\b))|.*\\bS\\d{1,2}E\\d)";
const EPISODE_RANGE = "(?:^|[^\\d])\\d{1,3}\\s*[-~～]\\s*\\d{1,3}(?!\\d)";
const typedEpisode = new RegExp(TYPED_EPISODE, "i");
const typedRange = new RegExp("^" + TYPED_RANGE, "i");
const episodeRange = new RegExp(EPISODE_RANGE);
const LEGACY_BILI_UPLOADERS = "4262884,5306996,690151424,154244413,442715778,3546957240862932";
const DEFAULT_BILI_UPLOADERS = "4262884,5306996,690151424,154244413,442715778,3493112693394137,3546957240862932,3706930719623582,3745006779109146,3546960535489453";
const STATUS = {
  0: "未收藏（本地）",
  1: "想看",
  2: "看过",
  3: "在看",
  4: "搁置",
  5: "弃番",
};
/** @returns {AniLinkData.State} */
const defaults = () => ({
  version: 1,
  settings: {
    qbUrl: "http://127.0.0.1:8080",
    qbUser: "",
    qbPassword: "",
    bgmToken: "",
    playerExe: "",
    playerUrl: "http://127.0.0.1:80",
    playerToken: "",
    downloadRoot: "",
    libraryRoot: "",
    multiLibraryEnabled: false,
    extraLibraryRoots: [],
    cleanupMode: "watched",
    downloadMode: "off",
    idleMinutes: 5,
    remoteRoot: "",
    localRoot: "",
    storageMode: "local",
    storageLabel: "",
    pollSeconds: 60,
    rssRefreshMinutes: 1,
    dateFormat: "yyyy/mm/dd",
    browserMode: "obsidian",
    openFirstShow: true,
    logScope: "all",
    logRetention: "session",
    shelfQuarterDefault: "all",
    shelfSort: "ready",
    shelfColumns: "auto",
    cardDensity: "comfortable",
    searchStatuses: [3],
    showOriginalName: true,
    informationPanel: true,
    informationPage: "fanku",
    bgmMirror: false,
    bgmSyncMinutes: 0,
    bgmSyncStartup: true,
    bgmSyncExit: true,
    bgmAutoComplete: true,
    bgmConflictPolicy: "ask",
    qbExe: "",
    autoRefresh: false,
    downloaderOnStartup: false,
    downloadNotifications: false,
    clearCompletedTasks: false,
    startupNotifications: true,
    playbackNotifications: true,
    progressNotifications: true,
    refreshNotifications: true,
    syncNotifications: true,
    rssUpgradeUnwatched: true,
    deleteTorrentWithFiles: true,
    remoteEnabled: false,
    remoteProtocol: "webdav",
    networkPlayer: "local",
    calibrateDanmaku: true,
    biliOfficialFirst: true,
    biliRegional: true,
    biliCutAlignment: true,
    biliFilterRules: [],
    biliUploaders: DEFAULT_BILI_UPLOADERS,
  },
  shows: [],
  queue: [],
  events: [],
});
/** @param {unknown} value */
function biliUploaderIds(value) {
  const tokens = String(value ?? "")
    .replace(/\bUID\s*[:：]\s*/gi, "")
    .split(/[\s,，、;；]+/)
    .filter(Boolean);
  const ids = new Set();
  for (const token of tokens) {
    let uid = token;
    if (!/^\d+$/.test(uid)) {
      try {
        const url = new URL(/^https?:\/\//i.test(token) ? token : "https://" + token);
        uid = url.hostname === "space.bilibili.com" && !url.username && !url.password
          ? url.pathname.match(/^\/(\d+)(?:\/|$)/)?.[1]
          : undefined;
      } catch {
        return [];
      }
    }
    if (!uid || !/[1-9]/.test(uid)) return [];
    ids.add(uid.replace(/^0+/, ""));
  }
  return [...ids];
}
/** @param {AniLinkData.Settings} settings */
function migrateBiliUploaders(settings) {
  if (settings.biliUploadersVersion === 2) return;
  if (settings.biliUploaders == null || biliUploaderIds(settings.biliUploaders).join(",") === LEGACY_BILI_UPLOADERS)
    settings.biliUploaders = DEFAULT_BILI_UPLOADERS;
  settings.biliUploadersVersion = 2;
}
/** @param {unknown} s */
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A single directory component valid on Windows, macOS and Linux.
/** @param {string} title @param {number | string} id */
function folderName(title, id) {
  const original = String(title || "");
  let name = "";
  for (const character of original) {
    const code = character.codePointAt(0);
    name += code < 32 || code === 127 || '<>:"/\\|?*'.includes(character) ? "_" : character;
  }
  name = name.trim().replace(/[. ]+$/g, "");
  if (!name || /^\.+$/.test(name)) name = "番剧";
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i.test(name.split(".")[0].trim())) name = "_" + name;
  // Leave room for the id and filesystem encoding limits.
  if (utf8Length(name) > 180) {
    let short = "";
    for (const char of name) { if (utf8Length(short + char) > 180) break; short += char; }
    name = short.replace(/[. ]+$/g, "");
  }
  // Stable ids prevent collisions when punctuation is removed or a name is truncated.
  return name !== original && /^\d+$/.test(String(id)) ? `${name} [${id}]` : name;
}
/** @param {string} value */
function utf8Length(value) { return Array.from(value).reduce((n, char) => n + (char.codePointAt(0) > 65535 ? 4 : char.charCodeAt(0) > 2047 ? 3 : char.charCodeAt(0) > 127 ? 2 : 1), 0); }
/** @param {unknown} value @param {typeof import('node:path')} paths */
function isLocalPath(value, paths = path) {
  return typeof value === "string" && !!paths && paths.isAbsolute(value) &&
    (paths.sep !== "\\" || /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(value));
}
/** @param {Error | string} error */
function qbConnectionMessage(error) {
  const detail = String(error?.message || error || "");
  return /(?:connection[_ ]refused|econnrefused|err_connection_refused)/i.test(detail)
    ? "qBittorrent 未启动，请启动后重试。"
    : "qBittorrent 连接失败：" + detail;
}
/** @param {AniLinkData.Settings} settings @param {Partial<AniLinkData.Subscription>} subscription */
function revisionPolicy(settings, subscription = {}) {
  if (subscription.customized && subscription.revisionPolicy) return subscription.revisionPolicy;
  return settings.rssUpgradeUnwatched ? "upgrade" : "standard";
}
/** @param {string} value */
function feedUrl(value) {
  const u = new URL(value);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.hash
  )
    throw Error("RSS 必须为 HTTP(S) 地址");
  return value;
}
/** @param {string} value */
function baseUrl(value) {
  const u = new URL(value);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw Error("服务地址必须为不含凭据和查询参数的 HTTP(S) 地址");
  return value.replace(/\/+$/, "");
}
/** @param {string} name */
function parseEpisode(name) {
  const n = String(name).split(/[\\/]/).at(-1)
    .replace(VIDEO, "")
    .replace(/\b(?:Season|S)\s*\d{1,2}(?=\s+-\s+\d)/gi, "Season");
  if (/\bcomplete\b|\bbatch\b|合集|全集/i.test(n)) return null;
  // An explicit season/episode can follow a title containing a numeric hyphen.
  const typed = n.match(typedEpisode);
  if (typed) {
    const rest = n.slice(typed.index + typed[0].length);
    if (typedRange.test(rest)) return null;
    return Number(typed[1]);
  }
  if (episodeRange.test(n)) return null;
  const patterns = [
    /(?:\bEP?|第)\s*(\d{1,3})(?:[话話集]|\b)/i,
    /\[\s*(\d{1,3})(?:v\d+)?\s*\]/i,
    /\s-\s*(\d{1,3})(?:v\d+)?(?:\b|\s|\[)/i,
  ];
  for (const re of patterns) {
    const m = n.match(re);
    if (m) return Number(m[1]);
  }
  return null;
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Subscription} sub */
function buildRule(show, sub = show.subscription, requireEpisode = true) {
  if (!sub?.feed) throw Error("请先填写 RSS 地址");
  feedUrl(sub.feed);
  const start = Number(sub.start || 1),
    end = Number(sub.end || 999);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    end < start ||
    end > 999
  )
    throw Error("集数范围应为 1–999 的整数，结束集不能小于起始集");
  const languages = {
    简繁: "(?:[简簡]繁|CHS[ _&+/-]*CHT|CHT[ _&+/-]*CHS)",
    简中: "(?:[简簡]|CHS)", 繁中: "(?:繁|CHT)",
    简日: "(?:[简簡]日|CHS[ _&+/-]*J(?:PN|AP)?)",
    繁日: "(?:繁日|CHT[ _&+/-]*J(?:PN|AP)?)",
    双语: "(?:[双雙]语|[多][国國语語]|dual[ -]?(?:sub|audio))",
    多语: "(?:[双雙]语|[多][国國语語]|dual[ -]?(?:sub|audio))",
    生肉: "(?:生肉|\\bRAW\\b)",
  };
  const legacyTitles = sub.profile?.legacyTitles || [];
  const words = [sub.keyword, sub.group, sub.quality, legacyTitles.length || languages[sub.profile?.language] ? "" : sub.language]
    .filter((x) => x?.trim())
    .map((x) => x.trim());
  if (!words.length && !sub.singleTitles?.length)
    throw Error("至少填写一个番剧关键词或字幕组，避免下载整个 RSS");
  const excludes = [
    "合集",
    "全集",
    "\\bbatch\\b",
    "\\bcomplete\\b",
    `^(?!.*${TYPED_EPISODE}).*(?:^|[^A-Za-z\\d])\\d{1,3}\\s*[-~～]\\s*\\d{1,3}(?!\\d)`,
    TYPED_EPISODE + TYPED_RANGE,
  ];
  // A verified one-shot feed may also contain bonus clips with identical tags.
  const single = sub.singleTitles;
  const extras = !single && sub.specialTitles?.length ? sub.specialTitles : [];
  if (show.episodes) for (const title of extras) {
    const ep = singleTarget(show,{ title });
    if (!ep || ep.watched || ep.skipBackfill) excludes.push("^" + esc(title) + "$");
  }
  if (single?.length && show.episodes) {
    for (const title of single) {
      const target = singleBinding(show, sub, title);
      if (!target || target.watched || target.skipBackfill || start > 1) excludes.push(`^${esc(title)}$`);
    }
  }
  const profile = sub.profile;
  const required = [];
  if (profile) {
    if (languages[profile.language]) required.push(languages[profile.language]);
    if (["简中", "繁中"].includes(profile.language)) {
      excludes.push(languages.简繁);
    }
    if (profile.codec && profile.codec !== "未标注") required.push(/^(HEVC|H[. ]?265|X265)$/i.test(profile.codec) ? "(?:HEVC|H[. ]?265|X265)" : /^(AVC|H[. ]?264|X264)$/i.test(profile.codec) ? "(?:AVC|H[. ]?264|X264)" : esc(profile.codec));
    const subtitles = { 内封: "[内內]封", 内嵌: "[内內]嵌", 外挂: "外[挂掛]", 无字幕: NO_SUBTITLE };
    if (subtitles[profile.subtitle]) required.push(subtitles[profile.subtitle]);
  }
  if (sub.exclude?.trim())
    excludes.push(
      ...sub.exclude
        .split("|")
        .map((x) => x.trim())
        .filter(Boolean)
        .map(esc),
    );
  for (const t of show.blockedTitles || []) excludes.push(`^${esc(t)}$`);
  for (const title of sub.supersededTitles || []) excludes.push(`^${esc(title)}$`);
  // qBittorrent's episodeFilter only supports season notation (e.g. 1x01-12;),
  // so enforce anime release numbering in the title regex instead.
  const numbers = Array.from({ length: end - start + 1 }, (_, i) => start + i)
    .filter(
      (n) =>
        !show.episodes?.some(
          (e) =>
            e.type === 0 &&
            (e.watched || e.skipBackfill) &&
            (sub.numbering === "local" ? e.ep || e.sort : e.sort) === n,
        ),
    )
    .join("|");
  const n = numbers ? `0*(?:${numbers})(?!\\d)` : "(?!)";
  const episode = `(?:\\bS\\d{1,2}E${n}|\\bEP?\\s*${n}(?:v\\d+)?\\b|第\\s*${n}[话話集]|\\[\\s*${n}(?:v\\d+)?\\s*\\]|\\s-\\s*${n}(?:v\\d+)?(?:\\b|\\s|\\[))`;
  return {
    enabled: !!sub.enabled,
    useRegex: true,
    mustContain:
      "^" +
      words.map((w) => {
        const quality = w === sub.quality && w.match(/^(480|720|1080|2160)[pi]?$/i);
        const pattern = quality ? quality[1] === "2160" ? "(?:2160[pi]?|4K)" : quality[1] + "[pi]?" : esc(w);
        return `(?=.*${pattern})`;
      }).join("") +
      (legacyTitles.length ? `(?:${required.map((w) => `(?=.*${w})`).join("")}|(?=^(?:${legacyTitles.map(esc).join("|")})$))` : required.map((w) => `(?=.*${w})`).join("")) +
      (single?.length ? `(?=^(?:${single.map(esc).join("|")})$)` : requireEpisode ? (extras.length ? `(?:(?=.*${episode})|(?=^(?:${extras.map(esc).join("|")})$))` : `(?=.*${episode})`) : "") + ".*",
    mustNotContain: excludes.join("|"),
    episodeFilter: "",
    smartFilter: false,
    affectedFeeds: [sub.feed],
    assignedCategory: feedPath(show),
    savePath: sub.savePath || "",
    addPaused: !!sub.addPaused,
    ignoreDays: Math.max(0, Number(sub.ignoreDays) || 0),
  };
}
/** @param {string} title @param {AniLinkData.Subscription} sub */
function previewMatch(title, sub, requireEpisode = true) {
  const rule = buildRule({ id: 0, blockedTitles: [] }, sub, requireEpisode);
  const number = requireEpisode ? parseEpisode(title) : null;
  return (
    new RegExp(rule.mustContain, "i").test(title) &&
    !new RegExp(rule.mustNotContain, "i").test(title) &&
    (!requireEpisode || sub.specialTitles?.includes(title) || (sub.singleTitles?.length ? Number(sub.start || 1) === 1 : (number !== null && number >= Number(sub.start || 1) && number <= Number(sub.end || 999))))
  );
}
/** @param {string} file @param {AniLinkData.Settings} settings */
function localPath(file, settings) {
  if (!file) return "";
  // A NAS share or a WebDAV sync/mount is still accessed by Electron as a
  // local path (UNC, mapped drive, or sync folder).  Keep the qBittorrent
  // server-side prefix separate from that client-visible path.
  const remote = settings.remoteRoot?.replace(/[\\/]+$/, ""),
    local = settings.localRoot?.replace(/[\\/]+$/, "");
  if (remote && local) {
    const norm = file.replace(/\\/g, "/"),
      prefix = remote.replace(/\\/g, "/");
    if (norm === prefix || norm.startsWith(prefix + "/"))
      return path.join(
        local,
        ...norm.slice(prefix.length).split("/").filter(Boolean),
      );
  }
  return file;
}
/** @param {AniLinkData.BangumiSubject} subject */
function bangumiAliases(subject) {
  if (!Array.isArray(subject?.infobox)) return undefined;
  const nameField = /^(?:[别別][名称稱]|[译譯]名|俗称|昵称|暱稱|[简簡][称稱]|[缩縮][写寫]|[罗羅][马馬][字音]|(?:简体中文|繁體中文|繁体中文|简体|繁[体體]|中文|日文|英文|韓文|韩文|原文|官方|非官方|旧|舊)(?:[译譯]名|名)|aliases?|alternative\s+(?:titles?|names?))$/i;
  const key = (name) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const seen = new Set([subject.name, subject.name_cn].filter((name) => typeof name === "string").map(key));
  const names = [];
  for (const field of subject.infobox) {
    if (!nameField.test(String(field?.key || "").normalize("NFKC").trim())) continue;
    const { value } = field;
    for (const entry of Array.isArray(value) ? value : [value]) {
      const text = typeof entry === "string" ? entry : entry?.v;
      if (typeof text !== "string") continue;
      for (const part of text.split(/\r?\n|<br\s*\/?>/i)) {
        const name = part.trim().replace(/\s+/g, " ");
        if (!name || name.length > 160 || /https?:\/\/|<\/?[a-z][^>]*>|\[(?:url|img)(?:=|\])/i.test(name)) continue;
        const identity = key(name);
        if (seen.has(identity)) continue;
        seen.add(identity);
        names.push(name);
      }
    }
  }
  return names;
}
/** @param {AniLinkData.Show} show */
function biliNames(show, includeBangumiAliases = true) {
  // Verified alternate translation used by the configured uploader for this
  // Bangumi subject. Keep it scoped to the stable ID to avoid fuzzy matches.
  const verified = Number(show.id) === 634210
    ? ["魔法的姐妹露露和莉莉 第二季"]
    : [];
  const official = show.title === "异世界舅舅" ? ["奇幻世界舅舅"] : [];
  if (Number(show.id) === 513878) official.push("赛博朋克 边缘行者 第二季");
  const ranmaSeason = { 489820: "第一季", 529966: "第二季", 637802: "第三季" }[Number(show.id)];
  if (ranmaSeason) for (const name of ["乱马", "乱马二分之一", "乱马½"])
    verified.push(name + " " + ranmaSeason);
  return [...new Set([show.title, show.name, ...(show.biliAliases || []), ...verified, ...official,
    ...(includeBangumiAliases ? show.bangumiAliases || [] : [])].filter(Boolean))];
}
const BILI_SEASON = /第\s*([0-9一二三四五六七八九十]+)\s*(?:部分|クール|季|期)|\b(?:season|part)\s*(\d{1,2})|\bS(\d{1,2})(?=E\d|\b)|\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/gi;
const BILI_EXTRA = /解[说說]|[預预]告|混剪|[盤盘][點点]|速看|reaction|AMV|MAD|[劇剧][場场]版|\bOVA\b/i;
const BILI_COLLECTION = /[全共]\s*\d{1,3}\s*[话話集]|合集|全集|[週周]更/i;
/** @param {string} value */
function biliNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = "〇一二三四五六七八九";
  if (!value.includes("十")) return value.length === 1 ? digits.indexOf(value) : -1;
  const [tens, ones] = value.split("十");
  return (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0);
}
/** @param {string} value */
function biliSeasons(value) {
  const title = String(value || "").normalize("NFKC");
  const seasons = new Set([...title.matchAll(BILI_SEASON)].map((item) => biliNumber(item[1] || item[2] || item[3] || item[4])));
  const collection = title.match(/全\s*(?:([0-9一二三四五六七八九十]+)\s*[-~至]\s*)?([0-9一二三四五六七八九十]+)\s*季/);
  if (collection) {
    const first = collection[1] ? biliNumber(collection[1]) : 1;
    const last = biliNumber(collection[2]);
    if (first > 0 && last >= first && last <= 99)
      for (let n = first; n <= last; n++) seasons.add(n);
  }
  return seasons;
}
/** @param {AniLinkData.Show} show */
function biliShowSeason(show) {
  const declared = [...biliSeasons(show.title), ...biliSeasons(show.name)].find((number) => number > 0);
  const trailing = [show.title, show.name].map((name) => Number(String(name || "").match(/\s+(\d{1,2})$/)?.[1])).find((number) => number > 0);
  return declared || trailing || 1;
}
/** @param {AniLinkData.Show} show @param {string} title */
function biliSeriesRank(show, title, names = biliNames(show, false)) {
  const normalize = (text) => String(text).normalize("NFKC")
    .replace(/二分之[一壹]|二分の一|1\s*[/⁄∕]\s*2/g, "半")
    .replace(/亂馬/g, "乱马")
    .replace(BILI_SEASON, "").replace(/\s+\d{1,2}$/, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  const label = normalize(title);
  const bases = names.map(normalize);
  if (bases.some((base) => base.length >= 3 && label.includes(base))) return 2;
  if (bases.includes("乱马") && label.includes("乱马")) return 1;
  return (show.bangumiAliases || []).some((alias) => {
    const base = normalize(alias);
    const minimum = /\p{Script=Han}/u.test(base) ? 2 : 4;
    return base.length >= minimum && label.includes(base);
  }) ? 1 : 0;
}
/** @param {AniLinkData.Show} show @param {string} title */
function biliTitleMatches(show, title) {
  if (BILI_EXTRA.test(title)) return false;
  const seasons = biliSeasons(title);
  const expected = biliShowSeason(show);
  return (seasons.size === 1 ? seasons.has(expected) : !seasons.size && expected === 1) && biliSeriesRank(show, title) > 0;
}
/** @param {{part?: string, page?: number}} page @param {string} title */
function biliPageEpisode(page, title) {
  const number = (value, part) => {
    const text = String(value || "").normalize("NFKC");
    const label = text.match(/第\s*([0-9一二三四五六七八九十]+)\s*[话話集回]/);
    if (label) return biliNumber(label[1]);
    if (typedEpisode.test(text)) return parseEpisode(text);
    const episodeText = text.replace(BILI_SEASON, "");
    const explicit = parseEpisode(episodeText);
    if (explicit !== null || !part) return explicit;
    const leading = episodeText.match(/^\s*[-_:·]?\s*(\d{1,3})(?=\s|$|[.、_\-话話集])/);
    return leading ? Number(leading[1]) : null;
  };
  return number(page.part, true) ?? number(title, false);
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Episode} episode */
function biliMatchingPages(show, episode, video) {
  const normal = show.episodes.filter((item) => item.type === 0).sort((a, b) => a.sort - b.sort);
  const current = normal.findIndex((item) => item.id === episode.id) + 1;
  if (!current || BILI_EXTRA.test(video.title)) return [];
  const local = Number(episode.ep) || current;
  const absolute = Number(episode.sort);
  const expected = biliShowSeason(show);
  const seasons = biliSeasons(video.title);
  if (seasons.size && !seasons.has(expected)) return [];
  const names = biliNames(show, false);
  const series = biliSeriesRank(show, video.title, names);
  const pages = (video.pages || []);
  return pages.flatMap((page) => {
    if (!page.cid || !(page.duration >= 600) || BILI_EXTRA.test(page.part) || /^\s*(?:SP\b|[週周]更|更新中)/i.test(page.part)) return [];
    const partSeasons = biliSeasons(page.part);
    if (partSeasons.size && !partSeasons.has(expected)) return [];
    const partNumber = biliPageEpisode(page, "");
    const titleNumber = pages.length === 1 ? biliPageEpisode({}, video.title) : null;
    const isTarget = (number) => number === local || number === absolute;
    const number = [partNumber, titleNumber].find(isTarget);
    if (!number) return [];
    const rank = Math.max(series, biliSeriesRank(show, page.part, names));
    if (!rank && (pages.length < 2 || !BILI_COLLECTION.test(video.title))) return [];
    const scoped = partSeasons.size === 1 || seasons.size === 1 ||
      (!partSeasons.size && !seasons.size && expected === 1 && rank === 2);
    const overlapping = number !== local && normal.some((item, index) => item.id !== episode.id &&
      (Number(item.ep) || index + 1) === number);
    const conflicting = partNumber !== null && titleNumber !== null && ![partNumber, titleNumber].every(isTarget);
    return [{ page, verifyEpisode: rank < 2 || !scoped || overlapping || conflicting }];
  });
}
/** @param {AniLinkData.State} state @param {string} message */
function record(state, message) {
  message = String(message);
  if (state.settings.logScope === "errors" && !/失败|错误|异常|拒绝|超时|未找到|error|fail|ERR_/i.test(message)) return;
  const retention = { day: 86400000, week: 604800000 }[state.settings.logRetention];
  if (retention) state.events = state.events.filter((event) => Date.now() - event.at < retention);
  if (/ERR_CONNECTION_REFUSED/i.test(message)) {
    message =
      "服务连接被拒绝：请检查下载器是否运行、Web UI 是否启用及端口是否正确";
    if (
      state.events.some(
        (event) => event.message === message && Date.now() - event.at < 600000,
      )
    )
      return;
  }
  state.events.unshift({ at: Date.now(), message });
  state.events = state.events.slice(0, 100);
}
/** @param {AniLinkData.BangumiSubject} subject @param {AniLinkData.BangumiEpisode[]} episodes @returns {AniLinkData.Show} */
function newShow(subject, episodes = []) {
  const aliases = bangumiAliases(subject);
  return {
    id: Number(subject.id),
    title: subject.name_cn || subject.name,
    name: subject.name,
    ...(aliases ? { bangumiAliases: aliases } : {}),
    cover: subject.images?.medium || subject.images?.common || "",
    date: subject.date || "",
    total:
      subject.eps ||
      episodes.filter((e) => e.type === 0).length ||
      subject.total_episodes ||
      episodes.length,
    status: 1,
    rate: 0,
    comment: "",
    private: false,
    episodes: episodes.map((e) => ({
      id: e.id,
      sort: e.sort,
      ep: e.ep,
      title: e.name_cn || e.name || "",
      type: e.type || 0,
      airdate: e.airdate || "",
      watched: false,
      files: [],
    })),
    subscription: {
      feed: "",
      keyword: "",
      group: "",
      quality: "1080",
      language: "",
      exclude: "",
      start: 1,
      end: subject.eps || 999,
      enabled: false,
      savePath: "",
    },
    blockedTitles: [],
    fankuUrl: "",
    lastSync: null,
  };
}

/** @param {AniLinkData.Show} show */
function singleMain(show) {
  const eps = show.episodes?.filter(e => e.type === 0);
  const standalone = /[剧劇][场場]版|映画|\b(?:movie|ova|oad)\b/i.test(show.title || "");
  return (show.total === 1 || (!show.total && standalone)) && eps?.length === 1 ? eps[0] : null;
}
// Only call during subject-verified source selection. Never infer from local files.
/** @param {AniLinkData.Show} show @param {AniLinkData.Article} article */
function singleFeature(show, article) {
  const main = singleMain(show);
  if (!main) return false;
  const explicit = rssEpisodeId(show, article);
  if (explicit !== undefined) return explicit === main.id;
  const title = article.title;
  if (/特典|花絮|预告|預告|予告|映像特典|舞台|礼仪|禮儀|マナー|访谈|訪談|采访|採訪|幕后|幕後|宣传|宣傳|先导|先導|片段|合集|全集|\b(?:PV|CM|NCOP|NCED|OP|ED|SP|OVAExtra|bonus|extras?|trailer|teaser|sample|batch|complete)\d*\b/i.test(title) || episodeRange.test(title)) return false;
  if (show.episodes.some(e => e.type !== 0 && e.title?.length >= 2 && title.includes(e.title))) return false;
  const n = parseEpisode(title);
  if (n !== null) return n === 1;
  return /[剧劇][场場]版|映画|正片|本編|特别篇|特別篇|特别編|特別編|\b(?:movie|film|OVA|OAD|ONA|special)\b/i.test(title)
    || [show.title, show.name].some(name => name?.length >= 4 && title.toLowerCase().includes(name.toLowerCase()));
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Article} article */
function singleTarget(show, article) {
  const main = singleMain(show);
  const explicit = rssEpisodeId(show, article);
  const specials = show.episodes.filter(e => e.type === 1);
  if (explicit !== undefined) return show.episodes.find(e => (e.type === 0 || e.type === 1) && e.id === explicit) || null;
  const clean = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[\s「」【】[\]·!！]/g, "");
  const text = clean(article.title);
  const matches = specials.filter(e => clean(e.title).length >= 3 && text.includes(clean(e.title)));
  const numbers = [...article.title.matchAll(/\bSP[ ._-]*0*(\d{1,3})\b/gi)];
  if (numbers.length > 1 || /\bSP\s*\d+\s*[-~～]\s*\d+|合集|全集|\b(?:batch|trailer|PV\d*)\b/i.test(article.title)) return null;
  if (numbers.length) {
    const numbered = specials.filter(e => e.sort === Number(numbers[0][1]));
    return numbered.length === 1 && matches.every(e => e === numbered[0]) ? numbered[0] : null;
  }
  if (matches.length) return matches.length === 1 ? matches[0] : null;
  return main && singleFeature(show, article) ? main : null;
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Subscription} sub @param {string} title */
function singleBinding(show, sub, title) {
  const id = sub.singleTargets?.find(row => row.title === title)?.id;
  return singleTarget(show, { title, bangumiEpisodeId: id });
}
/** @param {AniLinkData.Show} show @param {string} title @param {string | null} [numbering] */
function resolveEpisode(show, title, numbering = show.subscription?.numbering) {
  if (show.id && (show.subscription?.verifiedSubject === show.id || /^https:\/\/mikanani\.me\/RSS\/Bangumi\?/i.test(show.subscription?.feed || "")) && !show.subscription.singleTitles?.length) {
    const special = singleTarget(show, { title });
    if (special?.type === 1) return special;
    if (/\bSP[ ._-]*\d+/i.test(title)) return null;
  }
  if (show.subscription?.singleTitles?.length)
    return show.subscription.singleTitles.includes(title) ? singleBinding(show, show.subscription, title) : null;
  let number = parseEpisode(title);
  if (number === null && show.id && show.subscription?.verifiedSubject === show.id) {
    const part = String(title).match(/\b(?:OVA|OAD|MOVIE|FILM|PART)[ ._-]*0*(\d{1,2})\b|第\s*(\d{1,2})\s*(?:章|部|幕)/i);
    if (part && !episodeRange.test(title) && !/合集|全集|预告|預告|特典|\b(?:batch|PV|trailer)\b/i.test(title))
      number = Number(part[1] || part[2]);
  }
  if (number === null) return null;
  const eps = show.episodes
    .filter((e) => e.type === 0)
    .sort((a, b) => a.sort - b.sort);
  const typed = String(title).split(/[\\/]/).at(-1).match(/\bS(\d{1,2})E\d{1,3}/i);
  const season = String(show.title + " " + show.name).match(
    /第\s*([\d一二三四五六七八九十]+)\s*[季期]/,
  );
  if (typed && season) {
    const values = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
    };
    if (Number(typed[1]) !== (Number(season[1]) || values[season[1]]))
      return null;
  }
  const absolute = eps.find((e) => e.sort === number);
  const hasLocal = eps.some((e) => Number(e.ep) > 0);
  const continuous = eps.every(
    (e, i) => i === 0 || e.sort === eps[i - 1].sort + 1,
  );
  const local = hasLocal
    ? eps.find((e) => Number(e.ep) === number)
    : continuous
      ? eps[number - 1]
      : null;
  if (typed) return local || null;
  if (numbering === "local") return local || null;
  if (numbering === "absolute") return absolute || null;
  if (absolute && local && absolute.id !== local.id) return null;
  return absolute || local || null;
}
/** @param {AniLinkData.Show} show @param {string} query */
function sourceQueries(show, query) {
  const titles = [query, show.name, show.title, show.name_cn].filter(Boolean);
  const bases = titles.map((title) =>
    title
      .replace(/\s*第[\d一二三四五六七八九十]+(?:クール|部分|季|期).*$/u, "")
      .trim(),
  );
  const short = bases
    .filter((title) => /^[\p{Script=Han}]{7,}$/u.test(title))
    .flatMap((title) =>
      [6, 5].map((length) => Array.from(title).slice(-length).join("")),
    );
  return [
    ...new Set(
      [...titles, ...bases, ...bases.flatMap((title) => title.replace(/\s+\d+$/, "").split(/[：:]/).map((part) => part.trim()).filter((part) => part.length >= 3)), ...short]
        .map((title) => title.trim())
        .filter(Boolean),
    ),
  ];
}
/** @param {string} title @returns {AniLinkData.ReleaseTags} */
const NO_SUBTITLE = "(?:[无無]字幕|字幕なし|\\bno[ _-]*subs?(?:titles?)?\\b|生肉|\\[\\s*raw\\s*\\])";
const noSubtitle = new RegExp(NO_SUBTITLE, "i");
function releaseTags(title) {
  return {
    language: /简繁|簡繁|CH[ST][ _&+/-]*CH[ST]/i.test(title)
      ? "简繁"
      : /简日|簡日|CHS[ _&+/-]*J(?:PN|AP)?/i.test(title) ? "简日"
        : /繁日|CHT[ _&+/-]*J(?:PN|AP)?/i.test(title) ? "繁日"
          : /简|簡|\bCHS\b/i.test(title) ? "简中"
            : /繁|\bCHT\b/i.test(title) ? "繁中"
              : /双语|雙語|多国|多國|多语|多語|dual[ -]?(?:sub|audio)/i.test(title) ? "双语"
                : /生肉|\bRAW\b/i.test(title) ? "生肉" : "未标注",
    quality: /\b4k\b/i.test(title) ? "2160p" : (
      (title.match(/(?:2160|1080|720|480)[pi]?/i) || [])[0] || "未标注"
    ).toLowerCase(),
    codec: (
      (title.match(/HEVC|AVC|[HX][. ]?26[45]|AV1/i) || [])[0] || ""
    ).toUpperCase().replace(/^[HX][. ]?265$/, "HEVC").replace(/^[HX][. ]?264$/, "AVC"),
    subtitle: noSubtitle.test(title)
      ? "无字幕"
      : /内封|內封/.test(title)
      ? "内封"
      : /内嵌|內嵌/.test(title)
        ? "内嵌"
        : /外挂|外掛/.test(title)
          ? "外挂"
          : "未标注",
  };
}
/** @param {AniLinkData.Article[]} articles */
function releaseProfiles(articles) {
  const fields = ["language", "quality", "codec", "subtitle"];
  const known = (value) => value && value !== "未标注";
  const groups = new Map();
  for (const row of articles) {
    const tags = releaseTags(row.title);
    const key = fields.map((field) => tags[field]).join(" · ");
    if (!groups.has(key)) groups.set(key, { tags, rows: [] });
    groups.get(key).rows.push(row);
  }
  const profiles = [...groups.values()];
  const count = (profile) => fields.filter((field) => known(profile.tags[field])).length;
  const merged = new Set();
  for (const profile of profiles) {
    const candidates = profiles.filter((candidate) => (candidate.tags.subtitle !== "无字幕" || profile.tags.subtitle === "无字幕") && count(candidate) > count(profile) && fields.every((field) => !known(profile.tags[field]) || profile.tags[field] === candidate.tags[field]));
    const maximal = candidates.filter((candidate) => !candidates.some((other) => count(other) > count(candidate) && fields.every((field) => !known(candidate.tags[field]) || candidate.tags[field] === other.tags[field])));
    if (maximal.length !== 1) continue;
    const target = maximal[0];
    target.rows.push(...profile.rows);
    target.tags.legacyTitles = [...new Set([...(target.tags.legacyTitles || []), ...profile.rows.map((row) => row.title)])];
    merged.add(profile);
  }
  return profiles.filter((profile) => !merged.has(profile));
}
/** @param {AniLinkData.ReleaseTags} tags @param {AniLinkData.SourceSearch} search */
function matchesSourceSearch(tags, search) {
  return ["language", "quality", "codec", "subtitle"].every((field) => {
    const selected = Array.isArray(search[field]) ? search[field] : [search[field]].filter(Boolean);
    return !selected.length || selected.some((value) => field === "quality" ? tags[field].includes(value) : tags[field] === (value === "多语" ? "双语" : value));
  });
}
/** @param {string} file */
function mediaPathKey(file) {
  if (!file || !path) return "";
  const normalized = path.normalize(file);
  return path.sep === "\\" ? normalized.toLowerCase() : normalized;
}
/** @param {string} directory @param {string} name @param {AniLinkData.Settings} settings */
function torrentFilePath(directory, name, settings) {
  const relative = name.split(/[\\/]/);
  const fsPath = directory?.includes("\\") || /^[A-Za-z]:/.test(directory)
    ? path.win32.join(directory, ...relative)
    : path.posix.join(directory || "", ...relative);
  return localPath(fsPath, settings);
}
/** @param {AniLinkData.Settings} settings */
function remoteMediaStore(settings) {
  const protocol = settings.remoteProtocol || "webdav";
  const address = String(settings.remoteAddress || "").trim();
  const url = address ? new URL(address.includes("://") ? address : protocol + "://" + address) : null;
  const root = remoteMediaPath(settings.remoteDirectory || "") || "/";
  const rawUser = String(settings.remoteUser ?? settings.remoteUsername ?? "");
  const acct = rawUser ? accountTag("u:" + rawUser).replace(/^acct:/, "u:") : "u:anon";
  return (
    protocol +
    ":" +
    (url ? url.protocol + "//" + url.host.toLowerCase() + url.pathname.replace(/\/+$/, "") : "") +
    "#root=" +
    root +
    "#acct=" +
    acct
  );
}
/** @param {string} value */
function remoteMediaPath(value) {
  const parts = String(value || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".." || /[\r\n]/.test(part))) return "";
  return "/" + parts.join("/");
}
/** @param {AniLinkData.Show[]} shows @param {string} store @param {Map<string, string>} catalog */
function reconcileRemoteMedia(shows, store, catalog) {
  for (const show of shows) for (const episode of show.episodes)
    for (const file of episode.files || []) {
      if (!file.remotePath) continue;
      const name = (!file.remoteStore || file.remoteStore === store) && catalog.get(remoteMediaPath(file.remotePath));
      file.localExists = !!name;
      if (name) Object.assign(file, { name, remoteStore: store, remotePath: remoteMediaPath(file.remotePath), episodeId: episode.id });
    }
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Torrent[]} torrents @param {AniLinkData.TorrentFile[][]} fileLists @param {AniLinkData.Settings} settings */
function mergeFiles(show, torrents, fileLists, settings) {
  const old = new Map();
  for (const episode of show.episodes)
    for (const file of episode.files || [])
      if (file.hash) old.set(file.hash.toLowerCase() + ":" + file.index, { file, episodeId: episode.id });
  for (const file of show.unmatched || [])
    if (file.hash) old.set(file.hash.toLowerCase() + ":" + file.index, { file, episodeId: null });
  const episodes = new Map(show.episodes.map((episode) => [episode.id, episode]));
  const updated = new Set(torrents.map((task) => task.hash.toLowerCase()));
  const result = [];
  for (let i = 0; i < torrents.length; i++) {
    const task = torrents[i];
    const videos = fileLists[i].filter((file) => VIDEO.test(file.name));
    const taskTags = [...new Set((task.tags || "").split(",").map((tag) => tag.trim()))];
    const tags = taskTags.filter((tag) => /^AniLink-\d+-Episode-\d+$/.test(tag));
    const tagged = tags.length === 1 && /^AniLink-(\d+)-Episode-(\d+)$/.exec(tags[0]);
    const identifiedEpisode = tags.length === 0 ? episodes.get(task.rssEpisodeId)
      : tagged && Number(tagged[1]) === show.id ? episodes.get(Number(tagged[2])) : null;
    const singleEpisode = (tagged && taskTags.includes(SINGLE_EPISODE_TASK_TAG)) ||
      (task.rssSingleEpisode && identifiedEpisode?.id === task.rssEpisodeId);
    const importedEpisode = videos.length === 1 || singleEpisode ? identifiedEpisode : null;
    for (const f of videos) {
      const bound = old.get(task.hash.toLowerCase() + ":" + f.index);
      const previous = bound?.file;
      const key = task.hash.toLowerCase();
      const record = show.torrentBindings?.[key + ":" + f.index];
      const release = show.releaseBindings?.[key];
      const known = record && (!record.size || !f.size || record.size === f.size) && episodes.get(record.id);
      const recovered = !tags.length && !task.rssEpisodeId && (videos.length === 1 || release?.single) && episodes.get(release?.id);
      const ep = episodes.get(bound?.episodeId) || (record?.manual && known) ||
        (known && importedEpisode && known !== importedEpisode ? null : importedEpisode || known || recovered);
      result.push({
        ...previous,
        hash: task.hash,
        index: f.index,
        name: f.name,
        taskTitle: task.name,
        downloadState: task.state,
        completedAt:
          previous?.completedAt ||
          (f.progress === 1
            ? task.completion_on
              ? task.completion_on * 1000
              : Date.now()
            : 0),
        progress: f.progress,
        path: torrentFilePath(task.save_path, f.name, settings),
        size: f.size,
        localOnly: false,
        episodeId: ep?.id || null,
      });
    }
  }
  const paths = new Set(result.map((file) => mediaPathKey(file.path)));
  const keep = (file) => !updated.has(file.hash?.toLowerCase());
  for (const e of show.episodes) e.files = [...(e.files || []).filter(keep), ...result.filter((f) => f.episodeId === e.id)];
  show.unmatched = [...(show.unmatched || []).filter((file) => keep(file) &&
    (file.remotePath || file.hash || !paths.has(mediaPathKey(file.path)))), ...result.filter((f) => !f.episodeId)];
  return [...show.episodes.flatMap((episode) => episode.files), ...show.unmatched];
}
// Bangumi supplies a Japanese broadcast date, without a broadcast hour.
function episodeAirState(date, japanDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "unknown";
  return date > japanDate ? "future" : date === japanDate ? "today" : "past";
}
function japanBroadcastDate(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
}
function shelfBroadcastDates(episodes, japanDate) {
  let latest = "", next = "";
  for (const episode of episodes) {
    if (episode.type !== 0) continue;
    const date = episode.airdate;
    const state = episodeAirState(date, japanDate);
    if (state === "past" && date > latest) latest = date;
    if ((state === "today" || state === "future") && (!next || date < next)) next = date;
  }
  return { latest, next };
}

function formatDate(value, format = "yyyy/mm/dd") {
  if (!value) return "";
  const parts = typeof value === "string" && value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = parts ? null : new Date(value);
  if (date && !Number.isFinite(date.getTime())) return "";
  const [year, month, day] = parts ? parts.slice(1) : [
    String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ];
  const formats = {
    "yyyymmdd": year + month + day,
    "yyyy/mm/dd": year + "/" + month + "/" + day,
    "yyyy-mm-dd": year + "-" + month + "-" + day,
    "yyyy.mm.dd": year + "." + month + "." + day,
    "mm/dd/yyyy": month + "/" + day + "/" + year,
    "mm-dd-yyyy": month + "-" + day + "-" + year,
    "dd/mm/yyyy": day + "/" + month + "/" + year,
    "dd-mm-yyyy": day + "-" + month + "-" + year,
    "dd.mm.yyyy": day + "." + month + "." + year,
    "yyyy年mm月dd日": year + "年" + month + "月" + day + "日",
  };
  return Object.hasOwn(formats, format) ? formats[format] : formats["yyyy/mm/dd"];
}

// Persist stable torrent coordinates independently of the active media list.
/** @param {AniLinkData.Show} show @param {AniLinkData.Article} row */
function releaseEpisode(show, row) {
  const explicit = rssEpisodeId(show, row);
  if (explicit !== undefined) return explicit;
  return resolveEpisode(show, row.title)?.id;
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Article[]} rows */
function missingReleases(show, rows) {
  const sub = show.subscription;
  const candidates = new Map(), rejected = new Set();
  const today = japanBroadcastDate();
  const episodes = new Map(show.episodes.map(e => [e.id,e]));
  const seen = new Map();
  for (const article of rows) {
    const id = releaseEpisode(show, article);
    const ep = episodes.get(id);
    if (!ep || ep.watched || ep.type > 1 || episodeAirState(ep.airdate,today) === "future") continue;
    if (ep.type === 1 && !sub.singleTitles?.length && !/^https:\/\/mikanani\.me\/RSS\/Bangumi\?/i.test(sub.feed) && sub.verifiedSubject !== show.id && rssEpisodeId(show,article) !== id) continue;
    const n = sub.singleTitles?.length ? 1 : sub.numbering === "absolute" ? ep.sort : ep.ep || ep.sort;
    if (ep.type === 0 && (n < Number(sub.start || 1) || n > Number(sub.end || 999))) continue;
    const key = rssTorrentHash(article.url) || article.url;
    if (key && seen.has(key) && seen.get(key) !== id) rejected.add(key);
    if (key) seen.set(key,id);
    if (show.releaseBindings?.[key] && show.releaseBindings[key].id !== id) continue;
    if (!key || show.blockedTitles?.includes(article.title) || ep.skipBackfill ||
        ep.files?.some(f => f.localExists !== false || f.remotePath || f.unavailable || f.progress < 1) ||
        show.unmatched?.some(f => f.hash && f.hash.toLowerCase() === key) ||
        !previewMatch(article.title,sub,false)) continue;
    const prev = candidates.get(id);
    if (!prev || module.exports.revisionNumber(article.title) > module.exports.revisionNumber(prev.article.title))
      candidates.set(id,{ep,article,key});
  }
  return [...candidates.values()].filter(item => !rejected.has(item.key));
}
/** @param {AniLinkData.Show} show @param {AniLinkData.Article[]} rows @param {boolean} connected */
function subscriptionHealth(show, rows, connected) {
  const messages = [];
  const episodes = show.episodes.filter(e => !e.watched);
  const files = episodes.flatMap(e => e.files || []);
  const normal = show.episodes.filter(e => e.type === 0);
  const latest = list => Math.max(0,...list.map(e => Number(e.ep || e.sort) || 0)) || "—";
  const published = new Set(rows.map(row => releaseEpisode(show,row)).filter(Boolean));
  const gaps = missingReleases(show,rows);
  const ready = ep => ep.files?.some(f => f.localExists !== false && f.progress === 1);
  const today = japanBroadcastDate();
  const aired = normal.filter(e => episodeAirState(e.airdate,today) === "past");
  if (!show.subscription.enabled) messages.push("已暂停");
  else if (!connected) messages.push("下载器未连接");
  if (show.ruleError || show.rssError) messages.push("订阅规则异常");
  if (!rows.length) messages.push("RSS 暂无资源");
  else if (!published.size) messages.push("无法确认分集");
  if (show.unmatched?.length) messages.push(show.unmatched.length + " 个视频待绑定");
  if (files.some(f => f.downloadState === "stalledDL" && f.progress < 1)) messages.push("下载停滞");
  if (files.some(f => f.localExists === false)) messages.push("文件缺失或目录不可访问");
  if (gaps.length) messages.push("待补 " + gaps.map(({ep}) => ep.type ? "SP " + ep.sort : ep.ep || ep.sort).join("、"));
  const waiting = aired.filter(e => !e.watched && !e.files?.length && !e.skipBackfill && !published.has(e.id));
  if (waiting.length) messages.push(waiting.length + " 集未见发布");
  const filtered = episodes.filter(e => published.has(e.id) && !e.files?.length && !e.skipBackfill && !gaps.some(g => g.ep === e));
  if (filtered.length) messages.push(filtered.length + " 集不符合条件或映射冲突");
  const main = singleMain(show);
  const stats = main ? "正片 " + (ready(main) ? "已下载" : main.watched ? "已看" : "未下载") +
    " · SP 已发布 " + show.episodes.filter(e => e.type === 1 && published.has(e.id)).length :
    "已播至 " + latest(aired) + " · RSS 至 " + latest(normal.filter(e => published.has(e.id))) +
    " · 本地至 " + latest(normal.filter(ready));
  return { stats, messages };
}
module.exports = {
  reconcileQueue, applyMobileProgress, playerLaunch, groupUpdate, compareGroups,
  subscriptionHealth, rememberMedia, rememberRelease, releaseEpisode, missingReleases,
  DEFAULT_BILI_UPLOADERS,
  biliUploaderIds,
  migrateBiliUploaders,
  formatDate,
  episodeAirState,
  japanBroadcastDate,
  shelfBroadcastDates,
  STATUS,
  VIDEO,
  defaults,
  folderName,
  isLocalPath,
  qbConnectionMessage,
  revisionPolicy,
  esc,
  baseUrl,
  parseEpisode,
  biliNames,
  bangumiAliases,
  biliTitleMatches,
  biliPageEpisode,
  biliMatchingPages,
  isSingleRelease: (show, title, id) => resolveEpisode(show, title)?.id === id &&
    !/(?:正片|本編|movie|剧场版|劇場版|第\s*\d+\s*[话話集]).*?[+＋&＆].*?(?:SP|特典|花絮|预告|預告|PV)|\b(?:extras?|bonus)\b/i.test(title),
  revisionNumber: title => {
    const text = String(title || "");
    return Number(text.match(/(?:^|[^a-z])v(\d{1,2})(?!\d)/i)?.[1] || (/修[正訂订]|重制版|重製版|补丁版|補丁版/.test(text) ? 2 : 1));
  },
  nextEpisode: (show, target) => {
    const remaining = show.episodes.filter(e => !e.watched && [0,1].includes(e.type)).sort((a,b) => a.sort - b.sort);
    return remaining.find(e => e.type === target.type && e.sort > target.sort) ||
      remaining.find(e => e.type === 1 && e.files?.some(f => f.progress === 1 && f.localExists !== false));
  },
  singleMain, singleFeature, singleTarget, resolveEpisode,
  episodeDownloadTag,
  submitDownload,
  rssTorrentHash,
  rssEpisodeId,
  mediaPathKey,
  localMediaIdentity,
  torrentFilePath,
  remoteMediaStore,
  remoteMediaPath,
  reconcileRemoteMedia,
  releaseTags,
  releaseProfiles,
  matchesSourceSearch,
  sourceQueries,
  feedPath,
  episodeRanges,
  ruleName,
  buildRule,
  previewMatch,
  localPath,
  queueJob,
  record,
  newShow,
  Http,
  Bangumi,
  QBittorrent,
  mergeFiles,
  SINGLE_EPISODE_TASK_TAG,
};
