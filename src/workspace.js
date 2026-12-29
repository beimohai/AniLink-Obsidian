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

const v02Onload = AniLink.prototype.onload;
AniLink.prototype.onload = async function () {
  await v02Onload.call(this);
  this.state.shows = this.state.shows.filter((s) => !s.demo && s.id > 0);
  this.state.queue = this.state.queue.filter((j) => j.showId > 0);
  for (const s of this.state.shows) {
    const normal = s.episodes.filter((e) => e.type === 0);
    if (
      normal.length &&
      s.total === s.episodes.length &&
      s.episodes.some((e) => e.type !== 0)
    )
      s.total = normal.length;
  }
  if (
    !this.state.settings.downloadRoot ||
    /Application[\\/]qBittorrent[\\/]downloads/i.test(
      this.state.settings.downloadRoot,
    )
  )
    this.state.settings.downloadRoot = path.join(os.homedir(), "Videos", "Anime");
  this.app.workspace.onLayoutReady(() =>
    this.run(async () => {
      if (this.state.settings.bgmToken)
        try {
          if (!this.state.lastAccountSync && !this.state.shows.length) {
            this.importPolicy = "remote";
            try {
              await this.syncBangumi();
            } finally {
              this.importPolicy = null;
            }
          } else await this.sync();
        } catch (e) {
          this.state.accountSyncError = e.message;
          C.record(this.state, "启动同步失败，保留本地缓存：" + e.message);
        }
      await this.refresh(false);
    }, true),
  );
};
AniLink.prototype.fankuCandidates = async function (subject) {
  const q = (subject.name || subject.title || subject.name_cn)
    .replace(/第[一二三四五六七八九十0-9]+季|Season\s*\d+/gi, "")
    .trim();
  const doc = await this.mikanDocument(
    "https://fankuhub.com/anime?q=" + encodeURIComponent(q),
  );
  return [
    ...new Set(
      [...doc.querySelectorAll('a[href^="/anime/"]')]
        .sort(
          (a, b) =>
            Number(b.textContent.includes(q)) -
            Number(a.textContent.includes(q)),
        )
        .map((a) => a.getAttribute("href"))
        .filter((h) => /^\/anime\/[a-z0-9]+$/i.test(h)),
    ),
  ];
};
AniLink.prototype.resolveFanku = async function (subject) {
  if (subject.fankuUrl) return subject.fankuUrl;
  const candidates = await this.fankuCandidates(subject);
  for (const candidate of candidates.slice(0, 12)) {
    const doc = await this.mikanDocument("https://fankuhub.com" + candidate);
    let detail = null;
    let flight = "";
    for (const script of doc.querySelectorAll("script")) {
      const text = script.textContent;
      const start = text.indexOf("self.__next_f.push(");
      if (start < 0) continue;
      try {
        const data = JSON.parse(text.slice(start + 19, -1));
        if (typeof data[1] === "string") flight += data[1];
      } catch  { /* Best-effort optional operation; retain the existing state on failure. */ }
    }
    const walk = (o) => {
      if (!o || typeof o !== "object") return;
      if (o.detail?.id === candidate.split("/").at(-1)) detail = o.detail;
      for (const v of Object.values(o)) if (typeof v === "object") walk(v);
    };
    for (const line of flight.split("\n"))
      try {
        walk(JSON.parse(line.slice(line.indexOf(":") + 1)));
      } catch  { /* Best-effort optional operation; retain the existing state on failure. */ }
    const norm = (v) =>
      String(v || "")
        .normalize("NFKC")
        .replace(/[\s\p{P}\p{S}]/gu, "")
        .toLowerCase();
    // Fanku's public detail intentionally omits upstream subject IDs. Require both
    // Japanese/Chinese names and premiere date instead of guessing from one title.
    const exact =
      detail &&
      norm(detail.titleJa) === norm(subject.name) &&
      subject.date &&
      String(detail.airDate).slice(0, 10) === String(subject.date).slice(0, 10);
    if (
      exact ||
      [...doc.querySelectorAll("a[href]")].some((a) => {
        try {
          const u = new URL(a.getAttribute("href"));
          return (
            ["bgm.tv", "bangumi.tv", "chii.in"].includes(u.hostname) &&
            u.pathname.replace(/\/$/, "") === `/subject/${subject.id}`
          );
        } catch {
          return false;
        }
      })
    ) {
      subject.fankuUrl = "https://fankuhub.com" + candidate;
      const saved = this.state.shows.find((s) => s.id === Number(subject.id));
      if (saved) {
        saved.fankuUrl = subject.fankuUrl;
        await this.persist();
      }
      return subject.fankuUrl;
    }
  }
  throw Error(
    "番库暂未找到可核对 Bangumi ID 的条目，已打开站内检索，可直接选择结果。",
  );
};
AniLink.prototype.webPanel = function (title, url) {
  new Panel(this, title, (el, m) => {
    const bar = el.createDiv("al-actions");
    link(bar, "在浏览器打开", url);
    button(bar, "重新载入", () => guest.reload?.());
    const guest = el.createEl("webview", {
      attr: {
        src: url,
        partition: "persist:anilink-services",
        allowpopups: "true",
      },
    });
    guest.addClass("al-webview");
    guest.addEventListener("did-fail-load", (e) => {
      if (e.errorCode !== -3) new Notice("页面加载失败，可点击在浏览器打开");
    });
    m.modalEl.addClass("al-web-modal");
  }).open();
};
AniLink.prototype.fankuModal = function (s) {
  return this.run(() => this.openFanku(s));
};
AniLink.prototype.cachedArticles = async function (show, feeds) {
  const name = C.feedPath(show), url = show.subscription.feed;
  const live = feeds?.[name];
  if (live?.url === url && live.articles?.length)
    return live.articles.map(row => ({ ...row, url: row.torrentURL || row.url }));
  const { qbExe, qbProfile, qbUrl } = this.state.settings;
  if (!qbExe || !["localhost","127.0.0.1","[::1]"].includes(new URL(qbUrl).hostname)) return [];
  const root = path.join(qbProfile || path.join(path.dirname(qbExe),"profile"),"qBittorrent");
  const config = JSON.parse(await fs.readFile(path.join(root,"config","rss","feeds.json"),"utf8"));
  const feed = config[name];
  if (!feed || feed.url !== url) return [];
  const uid = String(feed.uid).replace(/[{}-]/g,"");
  if (!/^[a-f0-9]{32}$/i.test(uid)) return [];
  const data = JSON.parse(await fs.readFile(path.join(root,"data","rss","articles",uid+".json"),"utf8"));
  return Object.values(data).filter(row => row.title).map(row => ({title:row.title,date:row.date,id:row.id,link:row.link,url:row.torrentURL}));
};
AniLink.prototype.readFeed = function (url) {
  this.feedRequests ||= new Map();
  if (!this.feedRequests.has(url))
    this.feedRequests.set(url, this.fetchFeed(url).finally(() => this.feedRequests.delete(url)));
  return this.feedRequests.get(url);
};
AniLink.prototype.fetchFeed = async function (url) {
  const r = await this.http.request(url);
  if (this.parseNativeFeed) {
    const parsed = await this.parseNativeFeed(r.text);
    if (parsed) return parsed;
  }
  const doc = new DOMParser().parseFromString(r.text, "application/xml");
  if (doc.querySelector("parsererror")) throw Error("RSS 数据格式错误");
  return [...doc.querySelectorAll("item")].map((item) => ({
    title: item.querySelector("title")?.textContent || "",
    date: item.querySelector("pubDate")?.textContent || "",
    url: item.querySelector("enclosure")?.getAttribute("url") ||
      item.querySelector("link")?.textContent?.match(/^magnet:\?\S+/i)?.[0] || "",
    link: item.querySelector("link")?.textContent || "",
    id: item.querySelector("guid")?.textContent || "",
    bangumiEpisodeId: [...item.children].find((node) =>
      node.localName.toLowerCase() === "bangumiepisodeid")?.textContent?.trim(),
  }));
};
function torrentHashes(bytes, metadata = null) {
  const invalid = () => Error("种子文件响应无效");
  const string = (start) => {
    const colon = bytes.indexOf(58, start);
    const length = colon > start && colon - start <= 10 ? bytes.toString("ascii", start, colon) : "";
    if (!/^(0|[1-9]\d*)$/.test(length)) throw invalid();
    const end = colon + 1 + Number(length);
    if (end > bytes.length) throw invalid();
    return [colon + 1, end];
  };
  const skip = (start, depth) => {
    if (depth > 64 || start >= bytes.length) throw invalid();
    switch (bytes[start]) {
      case 105: {
        const end = bytes.indexOf(101, start + 1);
        if (end < 0 || !/^-?(0|[1-9]\d*)$/.test(bytes.toString("ascii", start + 1, end))) throw invalid();
        return end + 1;
      }
      case 100:
      case 108: {
        let cursor = start + 1;
        while (bytes[cursor] !== 101) {
          if (bytes[start] === 100) cursor = string(cursor)[1];
          cursor = skip(cursor, depth + 1);
        }
        return cursor + 1;
      }
      default:
        return string(start)[1];
    }
  };
  if (bytes[0] !== 100) throw invalid();
  let info;
  let cursor = 1;
  while (bytes[cursor] !== 101) {
    const [key, value] = string(cursor);
    cursor = skip(value, 0);
    if (bytes.toString("ascii", key, value) !== "info") continue;
    if (info || bytes[value] !== 100) throw invalid();
    info = bytes.subarray(value, cursor);
  }
  if (!info || cursor !== bytes.length - 1) throw invalid();
  if (metadata) {
    let pos = info.byteOffset - bytes.byteOffset + 1;
    while (bytes[pos] !== 101) {
      const [start, value] = string(pos);
      const name = bytes.toString("ascii", start, value);
      pos = skip(value, 0);
      if (name === "pieces") {
        const [a,b] = string(value);
        metadata.pieces = bytes.subarray(a,b);
      } else if (name === "length" || name === "piece length") {
        if (bytes[value] === 105) metadata[name] = Number(bytes.toString("ascii",value+1,pos-1));
      } else if (name === "files") {
        metadata.pack = [];
        if (bytes[value] !== 108) throw invalid();
        let row = value + 1, offset = 0, index = 0;
        while (row < pos - 1) {
          if (bytes[row++] !== 100) throw invalid();
          const entry = { offset };
          while (bytes[row] !== 101) {
            const [a,b] = string(row);
            const field = bytes.toString("ascii",a,b);
            row = skip(b,1);
            if (field === "length") entry.size = Number(bytes.toString("ascii",b+1,row-1));
            if (field === "attr" || field === "filehash") {
              const [first,last] = string(b);
              if (field === "attr") entry.pad = bytes.toString("ascii",first,last).includes("p");
              else entry.digest = bytes.subarray(first,last);
            }
          }
          row++;
          if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw invalid();
          offset += entry.size;
          if (!entry.pad) {
            entry.index = index++;
            metadata.pack.push(entry);
          }
        }
        metadata.length = offset;
      }
    }
  }
  const v1 = crypto.createHash("sha1").update(info).digest("hex");
  const v2 = crypto.createHash("sha256").update(info).digest("hex");
  return [v1, v2, v2.slice(0, 40)];
}
AniLink.prototype.rssReleaseHashes = async function (article) {
  const url = article.url || article.torrentURL || article.link;
  const published = C.rssTorrentHash(url) || C.rssTorrentHash(article.link);
  if (published) return published.length === 64 ? [published, published.slice(0, 40)] : [published];
  if (!/^https?:\/\//i.test(url || "")) return [];
  this.rssMetainfo ||= new Map();
  if (this.rssMetainfo.has(url)) return this.rssMetainfo.get(url);
  const pending = this.http.request(url).then((response) => torrentHashes(Buffer.from(response.arrayBuffer))).catch(() => {
    this.rssMetainfo.delete(url);
    return [];
  });
  if (this.rssMetainfo.size >= 128) this.rssMetainfo.delete(this.rssMetainfo.keys().next().value);
  this.rssMetainfo.set(url, pending);
  return pending;
};
AniLink.prototype.rssFileBindings = function (show, cached) {
  return indexFeed(this, show, cached);
};
AniLink.prototype.syncDownloadFiles = function () {
  return scanTasks(this);
};
AniLink.prototype.readDownloadFiles = async function () {
  const settings = this.state.settings;
  const shows = new Map(this.state.shows.filter((show) => !show.demo && show.status > 0)
    .map((show) => [C.feedPath(show), show]));
  if (!shows.size) return;
  if (!this.engine && !settings.clearCompletedTasks && ![...shows.values()].some(
    (show) => show.subscription.feed || allFiles(show).some((file) => file.hash && !file.localOnly),
  )) return;

  const qb = this.qb();
  let tasks;
  try {
    tasks = await qb.call("torrents/info");
  } catch (error) {
    if (!isConnectionFailure(error.message)) C.record(this.state, "读取下载任务失败：" + error.message);
    return;
  }
  if (!Array.isArray(tasks) || this.disposed || tasks.some(task => typeof task?.hash !== "string" || !task.hash)) return;

  const active = new Set(tasks.map((task) => task.hash.toLowerCase()));
  const rssBindings = new Map();
  let feeds;
  const completed = [];
  const imported = [];
  for (const show of shows.values()) {
    for (const file of allFiles(show)) {
      if (!file.hash || file.localOnly || file.remotePath || active.has(file.hash.toLowerCase())) continue;
      if (file.progress === 1) file.localOnly = true;
      else if (file.episodeId) {
        const episode = show.episodes.find((episode) => episode.id === file.episodeId);
        if (episode) episode.files = episode.files.filter((item) => item !== file);
      } else show.unmatched = show.unmatched.filter((item) => item !== file);
    }
  }
  for (const task of tasks) {
    const show = shows.get(task.category);
    const canClear = !this.localAutoScan && settings.clearCompletedTasks && !/checking|moving|allocating/i.test(task.state) &&
      (task.progress >= 1 || (task.state === "missingFiles" && task.completion_on > 0));
    if (!show) continue;
    try {
      if (!task.save_path || !C.isLocalPath(C.localPath(task.save_path, settings))) continue;
      const list = await qb.files(task.hash);
      if (!Array.isArray(list) || !list.length || this.disposed) continue;
      const videos = taskVideos(list);
      if (!videos?.length) continue;
      if (this.taskFiles) await this.taskFiles(show, task.hash, videos);
      if (this.disposed) return;
      const identified = await identifyDownload(this,show,task,videos,async feed=>{
        feeds ||= qb.call("rss/items?withData=true").catch(() => null);
        const key = JSON.stringify([task.category,feed]);
        if (!rssBindings.has(key)) {
          const cached = (await feeds)?.[task.category];
          if (show.subscription.feed !== feed || this.disposed) return new Map();
          rssBindings.set(key, this.rssFileBindings(show, cached));
        }
        return rssBindings.get(key);
      });
      if (!identified) continue;
      const files = C.mergeFiles(show, [identified], [list], settings).filter((file) => file.hash === task.hash);
      for (const file of files) {
        if (file.progress !== 1) { file.localExists = undefined; continue; }
        const stat = C.isLocalPath(file.path) && await fs.stat(file.path).catch(() => null);
        const identity = stat && C.localMediaIdentity(stat);
        file.localExists = !!stat?.isFile() && stat.size > 0 && (!file.size || stat.size === file.size) &&
          (!file.localIdentity || !identity || file.localIdentity === identity);
        if (file.localExists && identity) file.localIdentity = identity;
        const owner = this.state.shows.flatMap((item) => item.episodes.flatMap((episode) =>
          (episode.files || []).map((media) => ({ show: item, episode, media })))).find(({ media }) =>
          media !== file && !media.remotePath && media.localExists !== false &&
          ((file.localIdentity && file.localIdentity === media.localIdentity) ||
            C.mediaPathKey(media.path) === C.mediaPathKey(file.path)));
        if (!owner) continue;
        const episode = show.episodes.find((item) => item.id === file.episodeId);
        if (episode) episode.files = episode.files.filter((media) => media !== file);
        if (file.localExists && owner.show === show && !owner.media.hash && identity === owner.media.localIdentity &&
          (!episode || episode.id === owner.episode.id)) {
          owner.episode.files = owner.episode.files.filter((media) => media !== owner.media);
          Object.assign(file, { episodeId: owner.episode.id, danmakuPath: owner.media.danmakuPath, danmakuOptions: owner.media.danmakuOptions });
          show.unmatched = show.unmatched.filter((media) => media !== file);
          owner.episode.files.push(file);
        } else {
          file.episodeId = null;
          if (!show.unmatched.includes(file)) show.unmatched.push(file);
        }
      }
      for (const file of files) C.rememberMedia(show, file, file.episodeId);
      if (this.taskFiles) await this.taskFiles(show, task.hash, videos, true);
      if (canClear && verifiedTaskFiles(show, videos, files)) {
        completed.push(task.hash);
        imported.push(...files);
      }
    } catch (error) {
      C.record(this.state, `${show.title} · 读取下载文件失败：${error.message}`);
    }
  }
  if (!completed.length || this.disposed) return;
  // Keep the file-to-episode association before removing the source task.
  await this.persist();
  if (this.disposed) return;
  try {
    await qb.call("torrents/delete", { hashes: completed.join("|"), deleteFiles: "false" });
    for (const file of imported) file.localOnly = true;
    C.record(this.state, `已清除 ${completed.length} 个已完成的下载任务，保留文件`);
  } catch (error) {
    C.record(this.state, `自动清除下载任务失败：${error.message}`);
  }
};
AniLink.prototype.downloadRelease = async function (s, article, allowStart = false, episodeId, expectedSubscription) {
  const obsolete = () => this.disposed || expectedSubscription && (s.subscription !== expectedSubscription ||
    !expectedSubscription.enabled || !this.state.shows.includes(s) || !s.episodes.some(e => e.id === episodeId &&
      !e.watched && !e.skipBackfill && !e.files?.some(f => f.localExists !== false)));
  if (obsolete()) return;
  if (!article.url) throw Error("资源没有 torrent 地址");
  const url = new URL(article.url);
  if (!["https:", "http:", "magnet:"].includes(url.protocol) || url.username || url.password) throw Error("无效种子地址");
  const ep = s.episodes.find((episode) => episode.id === episodeId);
  if (!ep) throw Error("无法确定集数，已阻止下载");
  const explicit = C.rssEpisodeId(s, article);
  if (explicit === null || (explicit && explicit !== ep.id)) throw Error("来源标注的分集与选定分集不一致");
  let magnet = url.protocol === "magnet:";
  let bytes = null;
  if (!magnet) {
    try { bytes = Buffer.from((await this.http.request(url.href)).arrayBuffer); }
    catch (error) {
      if (!article.hash || url.hostname !== "mikanani.me" || C.rssTorrentHash(url.href) !== article.hash || !/^[a-f0-9]{40}$/.test(article.hash)) throw error;
      magnet = true;
    }
  }
  const hashes = magnet ? await this.rssReleaseHashes(article) : torrentHashes(bytes);
  if (!hashes.length) throw Error("种子缺少有效的下载哈希");
  if (article.hash && !hashes.includes(String(article.hash).toLowerCase())) throw Error("蜜柑资源与实际种子哈希不一致");
  if (obsolete()) return;
  await this.ensureDownloader({ allowStart });
  if (obsolete()) return;
  const tag = C.episodeDownloadTag(s.id, ep.id);
  const taskTags = C.isSingleRelease(s, article.title, ep.id)
    ? `${tag},${C.SINGLE_EPISODE_TASK_TAG}`
    : tag;
  const qb = this.qb();
  const saved = allFiles(s).filter((file) => file.hash && hashes.includes(file.hash.toLowerCase()));
  if (saved.some((file) => file.episodeId && file.episodeId !== ep.id)) throw Error("此资源已绑定到其他分集");
  if (saved.some((file) => file.episodeId === ep.id && file.localOnly && file.localExists !== false))
    throw Error("此资源已经下载并绑定到本集");
  const tasks = await qb.call("torrents/info");
  if (obsolete()) return;
  const existing = tasks.find((task) => torrentTaskHashes(task).some((hash) => hashes.includes(hash)));
  if (existing) {
    if (existing.category !== C.feedPath(s)) throw Error("此资源已在其他下载分类中");
    const tags = (existing.tags || "").split(",").map((value) => value.trim()).filter((value) => /^AniLink-\d+-Episode-\d+$/.test(value));
    if (tags.some((value) => value !== tag)) throw Error("此资源已绑定到其他分集");
    if (tags.includes(tag) && expectedSubscription) {
      if (!s.releaseBindings?.[existing.hash.toLowerCase()]) {
        C.rememberRelease(s, hashes, ep.id, taskTags !== tag);
        await this.taskReceipt?.(s.id, hashes, ep.id, taskTags !== tag);
        await this.persist();
      }
      return existing.save_path;
    }
    if (tags.includes(tag)) throw Error("此资源已在下载队列");
    await qb.call("torrents/addTags", { hashes: existing.hash, tags: taskTags });
    C.rememberRelease(s, hashes, ep.id, taskTags !== tag);
    await this.taskReceipt?.(s.id, hashes, ep.id, taskTags !== tag);
    await this.syncDownloadFiles();
    await this.persist();
    new Notice("此资源已在下载队列，已记录本集绑定");
    return existing.save_path;
  }
  const folder = await this.showFolder(s,
    this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime"),
  );
  await fs.mkdir(folder, { recursive: true });
  const cats = await qb.call("torrents/categories");
  if (!cats[C.feedPath(s)])
    await qb.call("torrents/createCategory", {
      category: C.feedPath(s),
      savePath: folder,
    });
  if (obsolete()) return;
  await this.reserveRelease?.(s.id, hashes, ep.id, taskTags !== tag);
  if (!await C.submitDownload(this.http, qb, this.state.settings.qbUrl, folder, C.feedPath(s),
    taskTags, !allowStart && !!s.subscription.addPaused, magnet ? (url.protocol === "magnet:" ? url.href : "magnet:?xt=urn:btih:" + article.hash) : null, bytes, obsolete)) return;
  C.rememberRelease(s, hashes, ep.id, taskTags !== tag);
  await this.taskReceipt?.(s.id, hashes, ep.id, taskTags !== tag);
  if (allowStart) delete ep.skipBackfill;
  C.record(this.state, `${s.title}：已开始下载本季第 ${ep.ep || ep.sort} 集`);
  await this.persist();
  if (allowStart && !this.managedSubmission) await this.refresh(false);
  return folder;
};
AniLink.prototype.downloadEpisode = async function (s, e) {
  if (!s.subscription.feed) {
    this.subscriptionModal(s);
    return;
  }
  const releases = (await this.readFeed(s.subscription.feed)).filter((article) => {
    const explicit = C.rssEpisodeId(s, article);
    const target = subscriptionEpisodeId(s, article);
    if ((s.subscription.singleTitles?.length || e.type === 1 || s.episodes.some(ep => ep.type === 1 && ep.id === target)) && target !== e.id) return false;
    return article.url && (explicit === undefined || explicit === e.id) &&
      C.previewMatch(article.title, s.subscription, !explicit && e.type !== 1);
  });
  const suggested = releases.filter((article) =>
    (C.rssEpisodeId(s, article) || C.resolveEpisode(s, article.title)?.id) === e.id);
  if (!releases.length)
    throw Error("选定版本暂无这一集，可在订阅中更换字幕组或版本");
  new Panel(this, e.type === 1 ? `下载 SP ${e.sort}` : `下载本季第 ${e.ep || e.sort} 集`, (el, m) => {
    el.createEl("p", { text: "保存到 " + this.state.settings.downloadRoot });
    const addRelease = (parent, row) =>
      button(parent, row.title, () =>
        this.run(async () => {
          // This button is a deliberate download request.  It may start the
          // configured local qBittorrent instance if its Web UI is unavailable.
          await this.downloadRelease(s, row, true, e.id);
          m.close();
        }),
      );
    for (const row of suggested) addRelease(el, row);
    const others = releases.filter((row) => !suggested.includes(row));
    if (others.length) {
      const details = el.createEl("details", { attr: suggested.length ? {} : { open: "" } });
      details.createEl("summary", { text: "其他资源，选择前请核对集数" });
      for (const row of others) addRelease(details, row);
    }
  }).open();
};


// v1 pieces may span files. Sizes select candidates only, never episode IDs.
async function verifyJoinedPieces(plugin, meta, files) {
  const block = meta["piece length"];
  const candidates = new Map();
  for (const f of files) {
    if (!f.path || !f.localIdentity) continue;
    const stat = await fs.stat(f.path).catch(() => null);
    if (stat && C.localMediaIdentity(stat) === f.localIdentity)
      candidates.set(stat.size, candidates.has(stat.size) ? null : f);
  }
  const sizes = new Set();
  for (const entry of meta.pack) {
    if (!entry.size) continue;
    if (!candidates.get(entry.size) || sizes.has(entry.size)) return;
    sizes.add(entry.size);
  }
  const buffer = Buffer.alloc(Math.min(block, 1048576));
  let position = 0, digest = crypto.createHash("sha1");
  async function consume(end, handle) {
    while (position < end) {
      if (plugin.disposed) return false;
      const n = Math.min(end-position, block-position%block, buffer.length);
      if (handle) {
        if ((await handle.read(buffer,0,n,null)).bytesRead !== n) return false;
      } else buffer.fill(0,0,n);
      digest.update(buffer.subarray(0,n));
      position += n;
      if (position % block === 0 || position === meta.length) {
        const at = 20*Math.floor((position-1)/block);
        if (!digest.digest().equals(meta.pieces.subarray(at,at+20))) return false;
        digest = crypto.createHash("sha1");
      }
    }
    return true;
  }
  for (const entry of meta.pack) {
    if (!entry.size) continue;
    if (!await consume(entry.offset)) return;
    const file = candidates.get(entry.size);
    const handle = await fs.open(file.path,"r");
    try {
      if (!await consume(entry.offset+entry.size,handle) ||
          C.localMediaIdentity(await handle.stat()) !== file.localIdentity) return;
    } finally { await handle.close(); }
  }
  if (await consume(meta.length)) return candidates;
}

// Recover a completed v1 torrent after the login helper exits.
// RSS proves the episode, the info hash proves the torrent, pieces prove the file.
AniLink.prototype.restoreOfflineTasks = async function (show) {
  const files = (show.unmatched || []).filter(f => f.localOnly && !f.hash && f.localIdentity && f.localExists);
  if (!files.length) return;
  const rows = show.subscription?.feed ? await this.cachedArticles(show).catch(() => []) : [];
  const saved = new Set(Object.keys(show.torrentBindings || {}).filter(k => /^[a-f0-9]{40}:\d+$/.test(k)).map(k => k.split(":")[0]));
  const recorded = Object.entries(show.releaseBindings || {}).filter(([hash, record]) =>
    /^[a-f0-9]{40}$/i.test(hash) && record?.id);
  if (this.engine && show.id > 0) {
    const receipts = await this.engine.call("subjectReceipts", {subject: show.id}).catch(() => []);
    for (const [hash,id] of receipts) if (!Object.hasOwn(show.releaseBindings || {}, hash)) recorded.push([hash,{id}]);
  }
  if (!rows.length && !saved.size && !recorded.length) return;
  const { qbProfile, qbExe } = this.state.settings;
  const roots = qbProfile ? [qbProfile] : [qbExe && path.join(path.dirname(qbExe),"profile"), process.env.LOCALAPPDATA];
  const backups = roots.filter(Boolean).map(dir => path.join(dir,"qBittorrent","data","BT_backup"));
  const hashes = new Map();
  for (const row of rows) {
    const hash = C.rssTorrentHash(row.url) || C.rssTorrentHash(row.link);
    if (!hash || !/^[a-f0-9]{40}$/i.test(hash)) continue;
    const id = C.releaseEpisode(show,row);
    hashes.set(hash,hashes.has(hash) && hashes.get(hash) !== id ? null : id);
  }
  for (const [hash, record] of recorded) {
    const key = hash.toLowerCase();
    if (!hashes.has(key)) hashes.set(key, record.id);
    else if (hashes.get(key) !== record.id) hashes.set(key, null);
  }
  for (const hash of saved) if (!hashes.has(hash)) hashes.set(hash,null);
  for (const [hash,id] of hashes) {
    const ep = id && show.episodes.find(e => e.id === id);
    if (this.disposed) return;
    if (!ep && !saved.has(hash)) continue;
    try {
      let filename;
      for (const dir of backups) {
        const candidate = path.join(dir,hash+".torrent");
        if ((await fs.stat(candidate).catch(() => null))?.isFile()) { filename = candidate; break; }
      }
      if (!filename) continue;
      if ((await fs.stat(filename)).size > 16777216) continue;
      const meta = {};
      if (torrentHashes(await fs.readFile(filename),meta)[0] !== hash) continue;
      const block = meta["piece length"];
      if (!Number.isSafeInteger(block) || block < 1 || block > 33554432 ||
          !meta.length || meta.pieces?.length !== 20*Math.ceil(meta.length/block)) continue;
      const conflict = show.releaseBindings?.[hash] && show.releaseBindings[hash].id !== id;
      const entries = meta.pack || [{ size:meta.length, index:0, offset:0 }];
      const variant = ep && !conflict && rows.some(row => (C.rssTorrentHash(row.url) || C.rssTorrentHash(row.link)) === hash &&
        /(?:TV|放送).*?(?:无修|無修|解除|uncensored)/i.test(row.title) && C.isSingleRelease(show,row.title,id));
      let joined;
      for (const entry of entries) {
        const prior = allFiles(show).filter(f => f.hash === hash && f.index === entry.index);
        if (prior.length > 1 || prior.some(f => f.localExists !== false || f.remotePath || f.progress !== 1)) continue;
        const binding = show.torrentBindings?.[hash + ":" + entry.index];
        if (binding?.size && binding.size !== entry.size) continue;
        if (conflict && !binding) continue;
        if (meta.pack && (!variant || entries.length !== 2) && !binding) continue;
        const target = binding ? show.episodes.find(e => e.id === binding.id) : ep;
        if (!target || !entry.size) continue;
        const matches = [];
        const end = entry.offset + entry.size;
        const nextOffset = entries[entry.index+1]?.offset ?? meta.length;
        if (!entry.digest && (entry.offset % block || (end % block && nextOffset < meta.length && nextOffset < Math.ceil(end/block)*block))) {
          joined ??= verifyJoinedPieces(this,meta,[
            ...files.filter(f => !f.hash),
            ...allFiles(show).filter(f => f.hash === hash),
          ]);
          const verified = (await joined)?.get(entry.size);
          if (verified && !verified.hash && files.includes(verified)) matches.push(verified);
        } else for (const file of files) {
          if (file.hash || (await fs.stat(file.path).catch(() => null))?.size !== entry.size) continue;
          const handle = await fs.open(file.path,"r");
          try {
            const next = entries.find(item => item.index === entry.index + 1);
            const tail = entry.size % block;
            const padded = tail && entry.offset + entry.size < meta.length &&
              (next?.offset ?? meta.length) >= entry.offset + entry.size + block - tail;
            const buffer = Buffer.alloc(padded ? block : Math.min(block,entry.size));
            const aligned = entry.offset % block === 0 && (!tail || padded || entry.offset + entry.size === meta.length);
            const digest = !aligned && entry.digest?.length === 20 ? crypto.createHash("sha1") : null;
            if (!digest && !aligned) continue;
            let offset = 0;
            while (offset < entry.size && !this.disposed) {
              const count = Math.min(block,entry.size-offset);
              if ((await handle.read(buffer,0,count,offset)).bytesRead !== count) break;
              if (padded && count < block) buffer.fill(0,count);
              const chunk = buffer.subarray(0,padded && aligned ? block : count);
              if (digest) digest.update(chunk);
              else {
                const index = 20*((entry.offset+offset)/block);
                if (!crypto.createHash("sha1").update(chunk).digest().equals(meta.pieces.subarray(index,index+20))) break;
              }
              offset += count;
            }
            if (offset === entry.size && (!digest || digest.digest().equals(entry.digest)) &&
                C.localMediaIdentity(await handle.stat()) === file.localIdentity) matches.push(file);
          } finally { await handle.close(); }
        }
        const file = matches[0];
        if (matches.length !== 1 || !show.unmatched.includes(file) || !show.episodes.includes(target) ||
            this.disposed || C.localMediaIdentity(await fs.stat(file.path)) !== file.localIdentity) continue;
        Object.assign(file,{hash,index:entry.index,size:entry.size,episodeId:target.id,localOnly:false});
        if (prior.length) {
          if (!target.files.includes(prior[0]) || prior[0].localExists !== false) continue;
          Object.assign(prior[0],file,{unavailable:false});
        } else target.files.push(file);
        show.unmatched = show.unmatched.filter(f => f !== file);
        C.rememberMedia(show,file,target.id);
        if (ep && target === ep && (!meta.pack || variant)) C.rememberRelease(show,[hash],id,true);
        C.record(this.state,show.title + " · 已通过种子校验恢复分集 " + target.id);
      }
    } catch (error) {
      if (error.code !== "ENOENT") C.record(this.state,show.title + " · 离线任务校验失败：" + error.message);
    }
  }
};
