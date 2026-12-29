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

AniLink.prototype.inspectRemoteShow = async function (s) {
  if (!this.state.settings.bgmToken) throw Error("请先填写 Bangumi Token");
  if (this.state.queue.some((j) => j.showId === s.id))
    throw Error("此番剧还有待推送修改，请先推送");
  const revision = s.localRevision || 0,
    bgm = this.bgm(),
    me = await bgm.call("/v0/me");
  const [collection, rows] = await Promise.all([
    bgm.call(
      `/v0/users/${encodeURIComponent(me.username)}/collections/${s.id}`,
    ),
    bgm.pages(`/v0/users/-/collections/${s.id}/episodes`),
  ]);
  if (
    this.disposed ||
    revision !== (s.localRevision || 0) ||
    this.state.queue.some((j) => j.showId === s.id)
  )
    throw Error("读取期间本地记录已变化，请重新检查");
  s.remoteConflict = {
    status: collection.type,
    rate: collection.rate || 0,
    comment: collection.comment || "",
    private: !!collection.private,
    episodeStates: Object.fromEntries(
      rows.map((r) => [r.episode.id, r.type === 2]),
    ),
  };
  await this.persist();
  return s.remoteConflict;
};
const resolveWithEpisodes = AniLink.prototype.resolveConflict;
AniLink.prototype.resolveConflict = async function (s, remote) {
  const states = s.remoteConflict?.episodeStates;
  if (remote && states) {
    for (const e of s.episodes)
      if (Object.hasOwn(states, e.id)) e.watched = states[e.id];
  }
  if (!remote && states)
    for (const e of s.episodes)
      if (Object.hasOwn(states, e.id))
        C.queueJob(this.state, {
          key: `episode:${e.id}`,
          kind: "episode",
          showId: s.id,
          episodeId: e.id,
          payload: { type: e.watched ? 2 : 0 },
        });
  if (s.remoteConflict) delete s.remoteConflict.episodeStates;
  return resolveWithEpisodes.call(this, s, remote);
};
AniLink.prototype.remoteShowModal = function (s) {
  new Panel(this, "核对远端 · " + s.title, (el, m) => {
    const result = el.createDiv();
    button(
      el,
      "读取此番剧状态与进度",
      () =>
        this.background("核对此番剧", async () => {
          const remote = await this.inspectRemoteShow(s);
          result.empty();
          result.createEl("p", {
            text: `本地 ${C.STATUS[s.status]} · 已看 ${s.episodes.filter((e) => e.watched).length} 集；远端 ${C.STATUS[remote.status]} · 已看 ${Object.values(remote.episodeStates).filter(Boolean).length} 集`,
          });
          button(result, "保留本地并推送", () =>
            this.run(async () => {
              await this.resolveConflict(s, false);
              m.close();
            }),
          );
          button(result, "采用远端", () =>
            this.run(async () => {
              await this.resolveConflict(s, true);
              m.close();
            }),
          );
        }),
      "mod-cta",
    );
  }).open();
};
Dashboard.prototype.renderReviewActions = function (el, s) {
  this.renderFullDetail(el, s);
  if (this.tab === "review")
    button(
      el.querySelector(".al-tab-body"),
      "核对此番剧远端进度",
      () => this.p.remoteShowModal(s),
      "al-link",
    );
  if (this.tab === "subscription" && s.ruleError)
    el.querySelector(".al-tab-body")?.createEl("p", {
      text: "订阅暂停待重试：" + s.ruleError,
      cls: "al-error",
    });
};
AniLink.prototype.completeWatchedShow = function (show, target) {
  const normal = show.episodes.filter((episode) => episode.type === 0).sort((a, b) => a.sort - b.sort);
  if (this.state.settings.bgmAutoComplete === false || target.type !== 0 || target.id !== normal.at(-1)?.id
    || normal.length < Number(show.total || 1) || !normal.every((episode) => episode.watched)) return;
  show.status = 2;
  C.queueJob(this.state, { key: `collection:${show.id}`, kind: "collection", showId: show.id, payload: { type: 2 } });
  return true;
};
AniLink.prototype.markThrough = async function (s, target) {
  s.localRevision = (s.localRevision || 0) + 1;
  const affected =
    target.type === 0
      ? s.episodes.filter((e) => e.type === 0 && e.sort <= target.sort)
      : [target];
  if (s.status === 0 || s.status === 1) {
    s.status = 3;
    C.queueJob(this.state, {
      key: `collection:${s.id}`,
      kind: "collection",
      showId: s.id,
      payload: { type: 3 },
    });
  }
  for (const e of affected) {
    if (e.watched) continue;
    e.watched = true;
    C.queueJob(this.state, {
      key: `episode:${e.id}`,
      kind: "episode",
      showId: s.id,
      episodeId: e.id,
      payload: { type: 2 },
    });
  }
  const completed = this.completeWatchedShow(s, target);
  for (const leaf of this.app?.workspace?.getLeavesOfType(VIEW) || []) {
    if (leaf.view.selected !== s.id) continue;
    const next = C.nextEpisode(s, target);
    if (next) leaf.view.episodeFocus = next.id;
    if (!this.updateProgressView?.(leaf.view)) leaf.view.render();
  }
  this.notify("progress", `已看到 ${target.type === 1 ? "SP " + target.sort : "第 " + (target.ep || target.sort) + " 集"}`);
  await this.persist();
  if (completed) await this.pauseCompletedSubscription(s);
  this.background("Bangumi 推送", () => this.sync());
  const cleanupMode = this.state.settings.cleanupMode ||
    (this.state.settings.cleanupAfterWatch === false ? "none" : "watched");
  if (cleanupMode !== "none")
    this.queueWatchedCleanup(s, cleanupMode === "current" ? [target] : s.episodes.filter(e => e.watched), completed);
  C.record(this.state, `${s.title}：已看到 ${target.type === 1 ? "SP " + target.sort : "第 " + (target.ep || target.sort) + " 集"}`);
  await this.persist();
};
AniLink.prototype.queueWatchedCleanup = function (show, episodes, completed = false, retryHashes) {
  const savedFolders = [
    show.subscription?.savePath,
    ...episodes.flatMap((e) => (e.files || []).filter((f) => !f.remotePath && C.isLocalPath(f.path)).map((f) => path.dirname(path.resolve(f.path)))),
  ].filter((p) => p && C.isLocalPath(p));
  this.cleanupChain = (this.cleanupChain || Promise.resolve()).catch(() => {}).then(async () => {
    try {
      if (completed && Number(show.status) !== 2) return;
      await this.cleanupWatched(show, episodes, completed, retryHashes);
      const normal = show.episodes.filter((e) => e.type === 0);
      const allMainWatched = normal.length > 0 && normal.length >= Number(show.total || 1) && normal.every((e) => e.watched);
      if (completed || (allMainWatched && Number(show.status) === 2))
        await this.removeEmptyShowFolder(show, savedFolders);
      await this.persist();
      this.redraw(true);
    } catch (error) {
      C.record(this.state, `${show.title} · 进度已保存，自动清理失败：${error.message}`);
      await this.persist();
      new Notice("进度已保存，自动清理失败，请查看日志", 8000);
    }
  });
};
AniLink.prototype.removeEmptyShowFolder = async function (show, extraFolders = []) {
  if (Number(show.status) !== 2) return;
  const configuredDownloadRoot = this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime");
  const configuredRoots = [
    configuredDownloadRoot,
    this.state.settings.libraryRoot,
    ...(this.state.settings.extraLibraryRoots || []),
  ].filter((r) => r && C.isLocalPath(r)).map((r) => path.resolve(r));
  if (!configuredRoots.length) return;
  const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  };
  const candidates = new Set();
  for (const r of configuredRoots) {
    const sf = await this.showFolder(show, r).catch(() => null);
    if (sf && C.isLocalPath(sf)) candidates.add(path.resolve(sf));
  }
  for (const ef of [show.subscription?.savePath, ...(extraFolders || [])]) {
    if (ef && C.isLocalPath(ef)) candidates.add(path.resolve(ef));
  }
  const removeWithRetry = async (dir) => {
    const delays = [0, 150, 300, 500, 700, 900];
    for (let i = 0; i < delays.length; i++) {
      if (delays[i]) await new Promise((r) => setTimeout(r, delays[i]));
      try {
        await (this.mediaOperation ? this.mediaOperation("rmdir", dir) : fs.rmdir(dir));
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        if (["ENOTEMPTY", "EBUSY", "EPERM"].includes(error.code) && i < delays.length - 1) continue;
        if (["ENOTEMPTY", "EEXIST", "EBUSY", "EPERM"].includes(error.code)) return false;
        throw error;
      }
    }
    return false;
  };
  for (const folder of candidates) {
    const root = configuredRoots.find((r) => inside(r, folder));
    if (!root) continue;
    if (this.state.shows.some((other) => other.id !== show.id &&
      [other.subscription?.savePath, ...allFiles(other).map((file) => file.path)].some((candidate) =>
        candidate && C.isLocalPath(candidate) &&
        (path.relative(folder, path.resolve(candidate)) === "" || inside(folder, path.resolve(candidate)))))) continue;
    try {
      const [realRoot, realFolder, info] = await Promise.all([fs.realpath(root), fs.realpath(folder), fs.lstat(folder)]);
      if (!info.isDirectory() || info.isSymbolicLink() || !inside(realRoot, realFolder)) continue;
      // Clean empty child subdirectories first, then remove the show folder itself.
      const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          await removeWithRetry(path.join(folder, entry.name)).catch(() => {});
        }
      }
      if (await removeWithRetry(folder)) {
        C.record(this.state, `${show.title}：已清理空番剧目录`);
      }
    } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
    }
  }
};
AniLink.prototype.removeEmptyDownloadFolders = async function (show, files) {
  const folders = new Set(files.filter((file) => !file.remotePath && C.isLocalPath(file.path))
    .map((file) => path.dirname(path.resolve(file.path))));
  if (!folders.size) return;
  const downloadRoot = this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime");
  const roots = [...await this.libraryDirectories(show), await this.showFolder(show, downloadRoot),
    show.subscription?.savePath].filter((root) => root && C.isLocalPath(root))
    .map((root) => path.resolve(root)).sort((a, b) => b.length - a.length);
  const inside = (root, child) => {
    const relative = path.relative(root, child);
    return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  };
  for (let folder of folders) {
    const root = roots.find((candidate) => C.mediaPathKey(candidate) === C.mediaPathKey(folder) || inside(candidate, folder));
    if (!root || !inside(root, folder)) continue;
    const realRoot = await fs.realpath(root).catch(() => null);
    if (!realRoot) continue;
    while (inside(root, folder)) {
      try {
        const [realFolder, stat] = await Promise.all([fs.realpath(folder), fs.lstat(folder)]);
        if (!stat.isDirectory() ||
            C.mediaPathKey(realFolder) !== C.mediaPathKey(path.resolve(realRoot, path.relative(root, folder)))) break;
        await (this.mediaOperation ? this.mediaOperation("rmdir", folder) : fs.rmdir(folder));
      } catch (error) {
        if (error.code !== "ENOENT") {
          if (!["ENOTEMPTY", "EEXIST"].includes(error.code))
            C.record(this.state, `${show.title} · 空目录清理失败：${error.message}`);
          break;
        }
      }
      folder = path.dirname(folder);
    }
  }
};
AniLink.prototype.localDanmakuTarget = async function (file) {
  if (process.platform === "win32" && this.localPlayerName() === "弹弹play")
    return file.path + ".anilink.xml";
  const [exact, legacy] = await pairedDanmakuPaths(file);
  return legacy || exact;
};
async function pairedDanmakuPaths(file) {
  if (!file.path) return [];
  const stem = path.basename(file.path, path.extname(file.path)).toLowerCase();
  const paths = [file.path + ".anilink.xml"];
  const siblings = await fs.readdir(path.dirname(file.path)).catch(() => null);
  const anotherVideo = siblings?.some((name) => C.VIDEO.test(name) &&
    C.mediaPathKey(path.join(path.dirname(file.path), name)) !== C.mediaPathKey(file.path) &&
    path.basename(name, path.extname(name)).toLowerCase() === stem);
  if (siblings && !anotherVideo) paths.push(file.path.replace(/\.[^.]+$/, ".xml"));
  return paths;
}
AniLink.prototype.cleanupWatched = async function (s, episodes, completed = false, retryHashes) {
  if (this.state.settings.cleanupMode === "none") return;
  const watched = (episode) => episode.watched && episodes.includes(episode);
  for (const episode of retryHashes ? [] : episodes.filter(watched)) {
    for (const file of [...(episode.files || [])]) {
      if (file.progress !== 1 || file.localExists === false || (file.hash && !file.localOnly)) continue;
      if (file.localIdentity && !file.remotePath) {
        const stat = await fs.stat(file.path).catch(() => null);
        if (C.localMediaIdentity(stat) !== file.localIdentity) continue;
      }
      if (!watched(episode)) continue;
      if (file.remotePath) await this.deleteRemoteMedia(file);
      for (const target of [file.path, ...await pairedDanmakuPaths(file)].filter(Boolean)) {
        try { await (this.mediaOperation ? this.mediaOperation("unlink", target) : fs.unlink(target)); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      episode.files = episode.files.filter((item) => item !== file);
      await this.removeEmptyDownloadFolders(s, [file]);
      await this.persist();
    }
    // Remove the binding only after every local/remote file belonging to this
    // episode has had its XML companions cleaned up.
    if (!(episode.files || []).some((file) => file.progress === 1))
      delete episode.danmaku;
  }
  const files = allFiles(s),
    hashes = new Set(
      episodes
        .flatMap((e) => e.files || [])
        .filter((f) => f.progress === 1 && f.hash && !f.localOnly)
        .map((f) => f.hash),
    );
  if (retryHashes) for (const hash of hashes) if (!retryHashes.includes(hash)) hashes.delete(hash);
  if (completed && hashes.size) {
    // Never launch the downloader from the final progress action.
    if (s.pendingFeedRemoval || !await this.qb().call("app/version").then(() => true, () => false)) {
      s.deferredWatched = { ids: episodes.filter(watched).map(e => e.id), hashes: [...hashes] };
      return;
    }
  } else if (hashes.size && this.ensureDownloader) await this.ensureDownloader({ allowStart: true });
  for (const hash of hashes) {
    const qb = this.qb();
    const group = files.filter((f) => f.hash === hash);
    if (
      group.some(
        (f) =>
          f.progress !== 1 || f.localExists === false ||
          !s.episodes.some((e) => watched(e) && e.id === f.episodeId),
      )
    ) {
      C.record(this.state, "已保留含未看或未识别分集的下载任务");
      continue;
    }
    if (s.subscription.backendId) {
      C.record(
        this.state,
        "已保留外部后端管理的文件，请在后端设置清理与防止补下载",
      );
      continue;
    }
    try {
      const actual = await qb.files(hash);
      if (
        !Array.isArray(actual) ||
        !actual.length ||
        actual.some((f) => {
          if (!C.VIDEO.test(f.name)) return false;
          const known = group.find((item) => item.index === f.index);
          return !known || f.progress !== 1 ||
            (known.name && known.name.replace(/\\/g, "/") !== f.name.replace(/\\/g, "/"));
        })
      ) {
        C.record(this.state, "下载任务包含尚未核对的视频，已保留文件");
        continue;
      }
      if (group.some((file) => file.path)) {
        const tasks = await qb.call("torrents/info?hashes=" + encodeURIComponent(hash));
        const current = Array.isArray(tasks) && tasks.find((task) => task.hash === hash);
        if (!current?.save_path || actual.some((row) => {
          const file = group.find((known) => known.index === row.index);
          return C.VIDEO.test(row.name) && file?.path &&
            C.mediaPathKey(file.path) !== C.mediaPathKey(C.torrentFilePath(current.save_path, row.name, this.state.settings));
        })) {
          C.record(this.state, "下载任务的媒体目录已变化，已保留任务和文件");
          continue;
        }
      }
      const verified = await Promise.all(group.map(async (file) => {
        if (!file.localIdentity) return true;
        const stat = await fs.stat(file.path).catch(() => null);
        return C.localMediaIdentity(stat) === file.localIdentity;
      }));
      if (!verified.every(Boolean)) {
        C.record(this.state, "下载视频已变化，已保留任务和文件");
        continue;
      }
      for (const f of group)
        if (f.taskTitle && !s.blockedTitles.includes(f.taskTitle))
          s.blockedTitles.push(f.taskTitle);
      await this.persist();
      if (s.subscription.feed) await qb.setRule(s);
      if (group.some(f => !episodes.some(e => e.id === f.episodeId && watched(e)))) continue;
      if (this.state.settings.deleteTorrentWithFiles !== false) {
        await qb.delete(hash);
      } else {
        await qb.call("torrents/stop", { hashes: hash });
        for (const media of group) {
          try { await (this.mediaOperation ? this.mediaOperation("unlink", media.path) : fs.unlink(media.path)); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
        }
      }
      for (const e of s.episodes) {
        for (const f of (e.files || []).filter((f) => f.hash === hash)) {
          for (const xml of await pairedDanmakuPaths(f)) {
            await (this.mediaOperation ? this.mediaOperation("unlink", xml) : fs.unlink(xml)).catch(() => {});
            if (e.danmaku?.ownedPaths) e.danmaku.ownedPaths = e.danmaku.ownedPaths.filter(
              (p) => p !== xml,
            );
          }
        }
        e.files = (e.files || []).filter((f) => f.hash !== hash);
      }
      await this.removeEmptyDownloadFolders(s, group);
    } catch (e) {
      if (/HTTP 404/.test(e.message)) {
        const remaining = await qb.call("torrents/info?hashes=" + encodeURIComponent(hash));
        if (Array.isArray(remaining) && remaining.length === 0) {
          const roots = this.libraryRoots();
          const removed = [];
          for (const media of group) {
            const root = roots.find((candidate) => {
              const relative = path.relative(candidate, path.resolve(media.path));
              return relative && !relative.startsWith("..") && !path.isAbsolute(relative);
            });
            if (!root) throw Error("自动清理文件不在已启用番剧库目录内");
            const relative = path.relative(root, path.resolve(media.path));
            if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Error("自动清理文件不在番剧库目录内");
            const owner = s.episodes.find((episode) => episode.id === media.episodeId);
            if (media.localIdentity) {
              const stat = await fs.stat(media.path).catch(() => null);
              if (C.localMediaIdentity(stat) !== media.localIdentity) continue;
            }
            const targets = new Set([media.path, ...await pairedDanmakuPaths(media)]);
            for (const target of targets) {
              const targetRelative = path.relative(root, path.resolve(target));
              if (!targetRelative || targetRelative.startsWith("..") || path.isAbsolute(targetRelative)) throw Error("弹幕清理文件不在番剧库目录内");
              try { await (this.mediaOperation ? this.mediaOperation("unlink", target) : fs.unlink(target)); } catch (error) { if (error.code !== "ENOENT") throw error; }
            }
            if (media.taskTitle && !s.blockedTitles.includes(media.taskTitle)) s.blockedTitles.push(media.taskTitle);
            if (owner) { owner.files = owner.files.filter((file) => file !== media); if (!owner.files.length) delete owner.danmaku; }
            removed.push(media);
          }
          await this.removeEmptyDownloadFolders(s, removed);
          if (s.subscription.feed) await qb.setRule(s);
          C.record(this.state, `${s.title} · 已清理下载任务移除后遗留的视频与弹幕`);
          await this.persist();
          continue;
        }
      }
      C.record(this.state, "进度已保存，清理失败：" + e.message);
      new Notice("进度已保存，文件清理失败，请查看日志", 8000);
    }
  }
};
AniLink.prototype.downloadMappedDanmaku = async function (
  s,
  { force = false } = {},
) {
  let written = 0,
    skipped = 0;
  const errors = [];
  for (const e of s.episodes.filter((e) => e.danmaku?.cid)) {
    if (!force && Date.now() - (e.danmaku.retryAt || 0) < 3600000) continue;
    for (const f of (e.files || []).filter(
      (f) => f.progress === 1 && f.localExists !== false,
    )) {
      if (!f.path) continue;
      const target = await this.localDanmakuTarget(f);
      try {
        await fs.access(f.path);
        try {
          await fs.access(target);
          skipped++;
          continue;
        } catch  { /* Best-effort optional operation; retain the existing state on failure. */ }
        const r = await this.http.request(
          `https://comment.bilibili.com/${e.danmaku.cid}.xml`,
        );
        const xml = new DOMParser().parseFromString(r.text, "text/xml");
        if (
          xml.querySelector("parsererror") ||
          xml.documentElement.tagName !== "i"
        )
          throw Error("弹幕响应格式无效");
        for (const d of xml.querySelectorAll("d")) {
          const attrs = (d.getAttribute("p") || "").split(","),
            at = Number(attrs[0]) + Number(e.danmaku.offset || 0);
          if (!Number.isFinite(at)) throw Error("弹幕时间无效");
          if (at < 0) d.remove();
          else {
            attrs[0] = String(at);
            d.setAttribute("p", attrs.join(","));
          }
        }
        await fs.writeFile(target, new XMLSerializer().serializeToString(xml), {
          flag: "wx",
          encoding: "utf8",
        });
        f.danmakuPath = target;
        e.danmaku.ownedPaths = [
          ...new Set([...(e.danmaku.ownedPaths || []), target]),
        ];
        e.danmaku.saved = true;
        e.danmaku.error = "";
        written++;
      } catch (err) {
        e.danmaku.error = err.message;
        e.danmaku.retryAt = Date.now();
        errors.push(`第 ${e.ep || e.sort} 集：${err.message}`);
      }
    }
  }
  await this.persist();
  return { written, skipped, errors };
};
AniLink.prototype.danmakuModal = function (s) {
  new Panel(this, "批量关联 B站弹幕", (el, m) => {
    const source = field(el, "B站整季／BV 分P链接", s.biliSource || "");
    const suggestions = el.createDiv("al-bili-suggestions");
    button(el, "搜索弹幕源", () =>
      this.run(async () => {
        suggestions.empty();
        const response = await this.http.json(
          "https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=" +
            encodeURIComponent(s.title),
          "GET",
          undefined,
          { Referer: "https://www.bilibili.com/" },
        );
        if (response.code !== 0) throw Error("B站搜索暂不可用，请粘贴来源链接");
        const candidates = response.data?.result || [];
        if (!candidates.length)
          suggestions.createEl("p", { text: "暂无匹配来源" });
        for (const item of candidates) {
          if (
            !Number.isInteger(Number(item.season_id)) ||
            !Number(item.season_id)
          )
            continue;
          const title = new DOMParser().parseFromString(
            item.title || "",
            "text/html",
          ).body.textContent;
          button(suggestions, title || "选择来源", () => {
            source.value =
              "https://www.bilibili.com/bangumi/play/ss" +
              Number(item.season_id);
            new Notice("来源已填入，请核对分集");
          });
        }
      }),
    );
    const numbering = select(el, "来源集数编号", s.biliNumbering || "local", {
      local: "本季编号（1、2、3…）",
      absolute: "累计编号",
    });
    const rows = el.createDiv("al-danmaku-rows");
    let inputs = [],
      candidates = [];
    const draw = () => {
      rows.empty();
      inputs = s.episodes.map((e) => {
        const row = rows.createDiv("al-danmaku-row"),
          n = numbering.value === "local" ? e.ep || e.sort : e.sort;
        row.createSpan({
          text: e.type === 0 ? `第 ${e.ep || e.sort} 集` : "SP " + e.sort,
        });
        const match =
          e.type === 0 ? candidates.find((c) => c.sort === n) : null;
        const cid = field(row, "CID", e.danmaku?.cid || match?.cid || ""),
          offset = field(row, "偏移秒", e.danmaku?.offset || 0, "number");
        if (match) cid.title = match.title;
        return { e, cid, offset };
      });
    };
    draw();
    numbering.onchange = draw;
    const result = el.createDiv();
    button(el, "解析来源", () =>
      this.run(async () => {
        candidates = await this.biliSource(source.value);
        draw();
        result.setText(`已读取 ${candidates.length} 集，请核对对应关系。`);
      }),
    );
    const save = async (write) => {
      for (const { cid, offset } of inputs) {
        if (cid.value && !/^[1-9]\d*$/.test(cid.value))
          throw Error("CID 必须为正整数");
        if (!Number.isFinite(Number(offset.value)))
          throw Error("偏移必须为数字");
      }
      s.biliSource = source.value.trim();
      s.biliNumbering = numbering.value;
      for (const { e, cid, offset } of inputs) {
        if (cid.value)
          e.danmaku = {
            ...e.danmaku,
            cid: cid.value,
            offset: Number(offset.value),
          };
        else delete e.danmaku;
      }
      await this.persist();
      if (write) {
        const r = await this.downloadMappedDanmaku(s, { force: true });
        if (r.errors.length) {
          result.setText(r.errors.join("；"));
          new Notice("部分弹幕下载失败，映射已保留");
          return;
        }
        new Notice(`已写入 ${r.written} 个 XML，保留已有 ${r.skipped} 个`);
      }
      m.close();
    };
    button(el, "保存映射", () => this.run(() => save(false)));
    button(el, "保存并下载弹幕", () => this.run(() => save(true)), "mod-cta");
  }).open();
};
AniLink.prototype.refreshMappedDanmaku = async function () {
  for (const s of this.state.shows.filter((s) =>
    s.episodes.some((e) => e.danmaku?.cid),
  )) {
    const r = await this.downloadMappedDanmaku(s);
    for (const error of r.errors) C.record(this.state, error);
  }
};
AniLink.prototype.checkConnections = async function () {
  for (const [key, fn] of [
    ["bgm", () => this.bgm().call("/v0/me")],
    ["qb", () => this.qb().call("app/version")],
    ["player", () => fs.access(this.state.settings.playerExe)],
  ]) {
    try {
      const r = await fn();
      this.health[key] = {
        ok: true,
        text:
          key === "bgm"
            ? r.nickname || r.username
            : key === "qb"
              ? String(r)
              : "播放器路径可用",
      };
    } catch (e) {
      this.health[key] = { ok: false, text: e.message };
    }
  }
  return this.health;
};
