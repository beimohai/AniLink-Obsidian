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

declare function baseUrl(value: string): string;
declare function feedUrl(value: string): string;
declare function buildRule(
  show: AniLinkData.Show,
  sub: AniLinkData.Subscription,
): unknown;
declare function feedPath(show: AniLinkData.Show): string;
declare function ruleName(show: AniLinkData.Show): string;
export class Http {
  readonly timeoutMs: number;
  readonly transport: AniLinkData.Transport;
  constructor(transport: AniLinkData.Transport, timeoutMs = 20000) {
    this.timeoutMs = timeoutMs;
    this.transport = this.withTimeout(transport);
  }
  withTimeout(transport: AniLinkData.Transport): AniLinkData.Transport {
    return async (request) => {
      if (
        !this.timeoutMs ||
        (!["GET", "HEAD", "PROPFIND"].includes(request.method || "GET") &&
          !request.url.includes("/search/subjects"))
      )
        return transport(request);
      const schedule =
        typeof setTimeout === "function"
          ? setTimeout
          : window.setTimeout.bind(window);
      const cancel =
        typeof clearTimeout === "function"
          ? clearTimeout
          : window.clearTimeout.bind(window);
      let timer: ReturnType<typeof schedule> | undefined;
      try {
        return await Promise.race([
          transport(request),
          /** @type {Promise<never>} */ new Promise<never>((_, reject) => {
            timer = schedule(
              () => reject(Error("读取超时，可重试")),
              this.timeoutMs,
            );
          }),
        ]);
      } finally {
        if (timer !== undefined) (cancel as (id: typeof timer) => void)(timer);
      }
    };
  }
  async request(
    url: string,
    method = "GET",
    body?: string | ArrayBuffer,
    headers: Record<string, string> = {},
  ) {
    const read = () =>
      this.transport({ url, method, body, headers, throw: false });
    const retry = method === "GET" && /^https:\/\//i.test(url) && body == null;
    let r;
    try {
      r = await read();
    } catch (error) {
      if (
        !retry ||
        !/ECONNRESET|EAI_AGAIN|ERR_CONNECTION_RESET/.test(String(error))
      )
        throw error;
    }
    if (retry && (!r || [502, 503, 504].includes(r.status))) {
      await new Promise((resolve) => (typeof window !== "undefined" && typeof window.setTimeout === "function" ? window : { setTimeout, clearTimeout }).setTimeout(resolve, 250));
      r = await read();
    }
    if (!r) throw Error("无响应");
    if (r.status < 200 || r.status >= 300)
      throw Error(`请求失败 HTTP ${r.status}`);
    return r;
  }
  async json<T = unknown>(
    url: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T | null> {
    const r = await this.request(
      url,
      method,
      body === undefined ? undefined : JSON.stringify(body),
      { "Content-Type": "application/json", ...headers },
    );
    return r.text ? JSON.parse(r.text) : null;
  }
}
export class Bangumi {
  readonly http: Http;
  readonly token: string;
  readonly baseUrl: string;
  constructor(http: Http, token: string, baseUrl = "https://api.bgm.tv") {
    this.http = http;
    this.token = token;
    this.baseUrl = baseUrl;
  }
  async call<T = unknown>(
    endpoint: string,
    method = "GET",
    body?: unknown,
  ): Promise<T | null> {
    const headers = {
      "User-Agent": "AniLink/0.1.0 (Obsidian desktop integration)",
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };
    try {
      return await this.http.json<T>(
        this.baseUrl + endpoint,
        method,
        body,
        headers,
      );
    } catch (error) {
      const readOnly =
        method === "GET" ||
        (method === "POST" && endpoint.startsWith("/v0/search/subjects?"));
      // Only retry an explicit missing mirror route for idempotent collection updates.
      const missingRoute =
        /HTTP 404\b/.test(String(error)) &&
        ((method === "POST" &&
          /^\/v0\/users\/-\/collections\/\d+$/.test(endpoint)) ||
          (method === "PUT" &&
            /^\/v0\/users\/-\/collections\/-\/episodes\/\d+$/.test(endpoint)));
      if (
        (!readOnly && !missingRoute) ||
        !["https://api.bgm.lat", "https://api.bangumi.lat"].includes(
          this.baseUrl,
        )
      )
        throw error;
      return this.http.json<T>(
        "https://api.bgm.tv" + endpoint,
        method,
        body,
        headers,
      );
    }
  }
  search(keyword: string, offset = 0, sort = "match") {
    return this.call(`/v0/search/subjects?limit=20&offset=${offset}`, "POST", {
      keyword,
      sort,
      filter: { type: [2] },
    });
  }
  async pages<T = unknown>(endpoint: string) {
    const out: T[] = [];
    for (let offset = 0; offset < 10000; offset += 100) {
      const r = await this.call<{ data: T[]; total: number }>(
        endpoint +
          (endpoint.includes("?") ? "&" : "?") +
          `limit=100&offset=${offset}`,
      );
      if (!r || !Array.isArray(r.data)) throw Error("Invalid Bangumi page");
      out.push(...r.data);
      if (out.length >= r.total || r.data.length < 100) return out;
    }
    throw Error("分页数量异常，请缩小范围");
  }
  episodes(id: number) {
    return this.pages(`/v0/episodes?subject_id=${id}`);
  }
  collection(id: number) {
    return this.call(`/v0/users/-/collections/${id}`, "POST", {});
  }
  async send(job: AniLinkData.Job) {
    if (!this.token) throw Error("请在连接设置中填写 Bangumi Access Token");
    if (job.kind === "collection")
      return this.call(
        `/v0/users/-/collections/${job.showId}`,
        "POST",
        job.payload,
      );
    if (job.kind === "episode")
      return this.call(
        `/v0/users/-/collections/-/episodes/${job.episodeId}`,
        "PUT",
        job.payload,
      );
    throw Error("未知同步任务");
  }
}
export class QBittorrent {
  readonly http: Http;
  readonly settings: Pick<
    AniLinkData.Settings,
    "qbUrl" | "qbUser" | "qbPassword"
  >;
  cookie: string;
  constructor(http: Http, settings: AniLinkData.Settings) {
    this.http = http;
    this.settings = {
      qbUrl: settings.qbUrl,
      qbUser: settings.qbUser,
      qbPassword: settings.qbPassword,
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
        password: s.qbPassword,
      }).toString(),
      {
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: baseUrl(s.qbUrl),
      },
    );
    if (r.status !== 204 && r.text.trim() !== "Ok.")
      throw Error("qBittorrent 登录失败，请检查 Web UI 用户名和密码");
    const raw = Object.entries(r.headers || {}).find(
      ([k]) => k.toLowerCase() === "set-cookie",
    )?.[1];
    this.cookie = (Array.isArray(raw) ? raw : [raw])
      .filter(Boolean)
      .map((v) => String(v).split(";")[0])
      .join("; ");
  }
  async call<T = unknown>(
    endpoint: string,
    params?: Record<string, string>,
    again = true,
  ): Promise<T> {
    if (!this.cookie) await this.login();
    const headers: Record<string, string> = {
      Referer: baseUrl(this.settings.qbUrl),
      Cookie: this.cookie,
    };
    if (params) headers["Content-Type"] = "application/x-www-form-urlencoded";
    const r = await this.http.transport({
      url: baseUrl(this.settings.qbUrl) + "/api/v2/" + endpoint,
      method: params ? "POST" : "GET",
      body: params ? new URLSearchParams(params).toString() : undefined,
      headers,
      throw: false,
    });
    if (r.status === 403 && again) {
      this.cookie = "";
      return this.call<T>(endpoint, params, false);
    }
    if (r.status < 200 || r.status >= 300)
      throw Error(`qBittorrent HTTP ${r.status}`);
    try {
      return JSON.parse(r.text);
    } catch {
      return r.text as T;
    }
  }
  async feed(show: AniLinkData.Show, sub = show.subscription) {
    feedUrl(sub.feed);
    const items =
      await this.call<Record<string, string | { url: string }>>("rss/items");
    const key = feedPath(show);
    if (!items[key])
      await this.call("rss/addFeed", { url: sub.feed, path: key });
    else if (
      (typeof items[key] === "string" ? items[key] : items[key].url) !==
      sub.feed
    )
      throw Error("该番剧已绑定另一 RSS，请先停用并移除旧订阅");
    await this.call("rss/refreshItem", { itemPath: key });
    return key;
  }
  async install(show: AniLinkData.Show, sub = show.subscription) {
    const rule = buildRule(show, sub);
    await this.feed(show, sub);
    const prefs = await this.call<Record<string, boolean>>("app/preferences");
    if (!prefs.rss_processing_enabled || !prefs.rss_auto_downloading_enabled)
      throw Error(
        "请先在 qBittorrent 中启用 RSS 获取与 RSS 自动下载，再保存订阅",
      );
    const cats = await this.call<Record<string, unknown>>(
      "torrents/categories",
    );
    if (!cats[feedPath(show)])
      await this.call("torrents/createCategory", {
        category: feedPath(show),
        savePath: sub.savePath || "",
      });
    await this.call("rss/setRule", {
      ruleName: ruleName(show),
      ruleDef: JSON.stringify(rule),
    });
  }
  async setRule(show: AniLinkData.Show, sub = show.subscription) {
    await this.call("rss/setRule", {
      ruleName: ruleName(show),
      ruleDef: JSON.stringify(buildRule(show, sub)),
    });
  }
  async removeSubscription(show: AniLinkData.Show) {
    const rules = await this.call<Record<string, unknown>>("rss/rules");
    if (rules[ruleName(show)])
      await this.call("rss/removeRule", { ruleName: ruleName(show) });
    const items =
      await this.call<Record<string, string | { url: string }>>("rss/items");
    if (items[feedPath(show)])
      await this.call("rss/removeItem", { path: feedPath(show) });
  }
  async articles(show: AniLinkData.Show, sub: AniLinkData.Subscription) {
    await this.feed(show, sub);
    const data = await this.call<
      Record<string, { articles: AniLinkData.Article[] }>
    >("rss/items?withData=true");
    return data[feedPath(show)]?.articles || [];
  }
  torrents(show: AniLinkData.Show) {
    return this.call(
      "torrents/info?category=" + encodeURIComponent(feedPath(show)),
    );
  }
  files(hash: string) {
    return this.call("torrents/files?hash=" + encodeURIComponent(hash));
  }
  delete(hash: string) {
    return this.call("torrents/delete", { hashes: hash, deleteFiles: "true" });
  }
}

export async function submitDownload(
  http: Http,
  qb: Pick<QBittorrent, "login" | "cookie">,
  qbUrl: string,
  folder: string,
  category: string,
  taskTags: string,
  paused: boolean,
  magnet: string | null,
  bytes: Buffer | null,
  obsolete: () => boolean,
) {
  if (
    !!bytes === !!magnet ||
    [folder, category, taskTags].some((v) => /[\r\n]/.test(v))
  )
    throw Error("无效的下载参数");
  const boundary = "AniLink" + Date.now();
  const chunks = [];
  for (const [k, v] of Object.entries({
    savepath: folder,
    category: category,
    tags: taskTags,
    paused: String(paused),
    stopped: String(paused),
    ...(magnet ? { urls: magnet } : {}),
  }))
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
      ),
    );
  if (bytes)
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="torrents"; filename="episode.torrent"\r\nContent-Type: application/x-bittorrent\r\n\r\n`,
      ),
      bytes,
      Buffer.from("\r\n"),
    );
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const payload = Buffer.concat(chunks);
  if (!qb.cookie) await qb.login();
  if (obsolete()) return false;
  const response = await http.request(
    baseUrl(qbUrl) + "/api/v2/torrents/add",
    "POST",
    payload.buffer.slice(
      payload.byteOffset,
      payload.byteOffset + payload.byteLength,
    ),
    {
      "Content-Type": "multipart/form-data; boundary=" + boundary,
      Referer: baseUrl(qbUrl),
      Cookie: qb.cookie || "",
    },
  );
  let accepted:boolean;
  try {
    const result = JSON.parse(response.text);
    accepted =
      Array.isArray(result.added_torrent_ids) &&
      result.added_torrent_ids.length > 0 &&
      result.failure_count === 0;
  } catch {
    accepted=response.text.trim()==="Ok.";
  }
  if (!accepted) throw Error("下载器拒绝种子：" + response.text.slice(0, 100));
  return true;
}
