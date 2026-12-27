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

// Settings behaviours are installed after the existing feature adapters.
const settingsRedraw = AniLink.prototype.redraw;
AniLink.prototype.redraw = function (background = false) {
  if (this.app.setting?.containerEl?.isShown()) return;
  if (background || (this.backgroundTasks?.size && !this.busy)) {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
      const cards = leaf.view.contentEl?.querySelector(".al-cards");
      if (cards) leaf.view.renderCards(cards);
    }
    return;
  }
  return settingsRedraw.call(this);
};
AniLink.prototype.syncModal = function () {
  this.app.setting.open();
  this.app.setting.openTabById(this.manifest.id);
};
AniLink.prototype.syncBiliFilters = async function () {
  const response = await this.http.json("https://api.bilibili.com/x/dm/filter/user", "GET", undefined, { Referer: "https://www.bilibili.com/" });
  if (response.code !== 0 || !Array.isArray(response.data?.rule)) throw Error("屏蔽词同步失败，请确认 B站登录有效");
  this.state.settings.biliFilterRules = response.data.rule.filter((rule) => [0, 1, 2].includes(rule.type));
  this.state.settings.biliFilterRevision = (this.state.settings.biliFilterRevision || 0) + 1;
  await this.persist();
  this.notify("sync", "已同步 " + this.state.settings.biliFilterRules.length + " 条屏蔽规则");
};
AniLink.prototype.filterDanmaku = function (document) {
  for (const node of document.querySelectorAll("d")) {
    const blocked = (this.state.settings.biliFilterRules || []).some((rule) => {
      if (rule.enabled === false) return false;
      if (rule.type === 0) return node.textContent.includes(rule.filter);
      if (rule.type === 2) return node.getAttribute("p")?.split(",")[6] === rule.filter;
      try { return new RegExp(rule.filter, "i").test(node.textContent); } catch { return false; }
    });
    if (blocked) node.remove();
  }
};
AniLink.prototype.filterRulesModal = function () {
  new Panel(this, "弹幕屏蔽词库", (el) => {
    const rules = this.state.settings.biliFilterRules ||= [];
    const persistRules = async () => {
      this.state.settings.biliFilterRevision = (this.state.settings.biliFilterRevision || 0) + 1;
      await this.persist();
    };
    let editedRule;
    const list = el.createDiv();
    const render = () => {
      list.empty();
      for (const control of tabs.children) control.classList.toggle("mod-cta", control.textContent === ["关键词", "正则表达式", "屏蔽用户"][Number(kind.value)]);
      for (const rule of rules.filter((item) => item.type === Number(kind.value))) {
        const row = new Setting(list).setName(rule.filter);
        row.addToggle((control) => control.setValue(rule.enabled !== false).onChange((value) => this.run(async () => { rule.enabled = value; await persistRules(); })));
        row.addButton((control) => control.setButtonText("编辑").onClick(() => {
          editedRule = rule;
          kind.value = String(rule.type);
          value.value = rule.filter;
          value.scrollIntoView({ block: "nearest" });
          value.focus();
        }));
        row.addButton((control) => control.setButtonText("删除").onClick(() => this.run(async () => { rules.splice(rules.indexOf(rule), 1); await persistRules(); render(); })));
      }
    };
    const kind = { value: "0" };
    const tabs = el.createDiv("al-actions al-filter-tabs");
    for (const [type, label] of [["0", "关键词"], ["1", "正则表达式"], ["2", "屏蔽用户"]]) {
      button(tabs, label, () => { kind.value = type; editedRule = null; value.value = ""; value.placeholder = type === "2" ? "输入用户哈希" : type === "1" ? "输入正则表达式" : "输入关键词"; render(); });
    }
    const value = field(el, "屏蔽内容", "");
    button(el, "保存规则", () => this.run(async () => {
      const filter = value.value.trim();
      if (!filter) throw Error("请输入屏蔽内容");
      if (kind.value === "1") { try { new RegExp(filter); } catch { throw Error("正则表达式无效"); } }
      if (editedRule && rules.includes(editedRule)) Object.assign(editedRule, { type: Number(kind.value), filter });
      else rules.push({ type: Number(kind.value), filter, enabled: true });
      editedRule = null;
      await persistRules(); value.value = ""; render();
    }));
    render();
    el.appendChild(list);
  }).open();
};
const settingsPlay = AniLink.prototype.play;
AniLink.prototype.refreshRssSubscriptions = async function () {
  if (this.rssRefreshPromise) return this.rssRefreshPromise;
  this.rssRefreshPromise = this.refreshActiveFeeds().finally(() => { this.rssRefreshPromise = null; });
  return this.rssRefreshPromise;
};
AniLink.prototype.refreshActiveFeeds = async function () {
  let errors = 0;
  const active = this.state.shows.filter(item => item.subscription?.enabled && item.subscription.feed);
  let cursor = 0;
  const worker = async () => {
    while (!this.disposed && cursor < active.length) {
      const show = active[cursor++];
      const sub = show.subscription;
      if (!sub.enabled || !sub.feed) continue;
      try {
        if ((show.subscription.backend || this.state.settings?.defaultBackend || "native") === "native") {
          try { await this.queueTaggedRssEpisodes(show); }
          catch (error) {
            errors++;
            C.record(this.state, show.title + " · RSS 检查失败：" + error.message);
          }
          if (sub !== show.subscription || !sub.enabled || this.disposed) continue;
          await this.qb().setRule(show);
        }
        await this.qb().call("rss/refreshItem", { itemPath: C.feedPath(show) });
      }
      catch (error) { errors++; C.record(this.state, `${show.title} · RSS 刷新失败：${error.message}`); }
    }
  };
  await Promise.all(Array.from({length:Math.min(3,active.length)},worker));
  return errors;
};
AniLink.prototype.queueTaggedRssEpisodes = async function (show) {
  if (this.taggedRssQueue?.has(show.id)) return;
  this.taggedRssQueue ||= new Set();
  this.taggedRssQueue.add(show.id);
  try {
    const sub = show.subscription;
    const rows = await this.readFeed(sub.feed).catch(async error => {
      const feeds = await this.qb().call("rss/items?withData=true").catch(() => null);
      const live = feeds?.[C.feedPath(show)];
      if (live?.url !== sub.feed || !live.articles?.length) throw error;
      C.record(this.state, show.title + " · 在线读取失败，使用下载器中的订阅记录");
      return live.articles.map(row => ({...row,url:row.torrentURL || row.url}));
    });
    if (sub !== show.subscription || !sub.enabled || this.disposed) return;
    if (sub.verifiedSubject === show.id && !sub.singleTitles?.length) {
      const titles = new Set(sub.specialTitles || []);
      for (const row of rows) if (C.singleTarget(show,row)?.type === 1 && C.previewMatch(row.title,sub,false)) titles.add(row.title);
      sub.specialTitles = [...titles];
    }
    if (sub.singleTitles?.length) {
      // Keep earlier releases for hash recovery when they age out of the feed.
      const titles = new Set(sub.singleTitles);
      for (const row of rows) {
        const target = C.singleTarget(show, row) || (!C.singleMain(show) && C.parseEpisode(row.title) === null &&
          C.resolveEpisode({ ...show, subscription: { verifiedSubject: show.id } }, row.title));
        const sameKind = C.singleMain(show) || sub.singleTargets?.some(t =>
          show.episodes.some(e => e.id === t.id && e.type === target?.type));
        if (!titles.has(row.title) && target && sameKind &&
            C.previewMatch(row.title, { ...sub, singleTitles: [row.title] })) {
          titles.add(row.title);
          (sub.singleTargets ||= []).push({ title: row.title, id: target.id });
        }
      }
      sub.singleTitles = [...titles];
    }
    if (this.prepareRevisions) await this.prepareRevisions(show, sub, rows);
    const candidates = C.missingReleases(show, rows);
    const gaps = this.planFeed ? await this.planFeed(show, candidates) : candidates;
    let failed = 0;
    for (const { ep, article } of gaps) {
      if (!sub.enabled || sub !== show.subscription || this.disposed) break;
      try {
        const current = show.episodes.find(e => e.id === ep.id);
        if (!current || current.watched || current.skipBackfill || current.files?.some(f => f.localExists !== false)) continue;
        await this.downloadRelease(show, article, false, ep.id, sub);
      } catch (error) {
        failed++;
        C.record(this.state, show.title + " · RSS 入队失败：" + error.message);
      }
    }
    if (failed) throw Error(failed + " 个分集入队失败");
  } finally {
    this.taggedRssQueue.delete(show.id);
  }
};
AniLink.prototype.focusLocalPlayer = async function () {
  if (process.platform !== "win32") return;
  const script = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "focus-player.ps1");
  await fs.writeFile(script, this.bundledFocusScript, "utf8");
  await new Promise((resolve, reject) => execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-File", script, "-Executable", this.state.settings.playerExe], { windowsHide: true }, (error) => error ? reject(error) : resolve()));
};
AniLink.prototype.play = async function (show, episode, file) {
  if (this.playPreparing) { this.notify("playback", "正在准备播放，请稍候"); return; }
  this.playPreparing = true;
  const buttons = [...document.querySelectorAll(".al-root button")].filter((button) => button.textContent === "播放");
  for (const button of buttons) { button.disabled = true; button.textContent = "准备弹幕…"; }
  const settings = this.state.settings;
  const networkName = settings.remoteEnabled && { kodi: "Kodi", jellyfin: "Jellyfin", emby: "Emby" }[settings.networkPlayer];
  const notice = this.notify("playback", networkName ? `正在打开 ${networkName}…` : "正在匹配来源、抓取并校准弹幕…", 0);
  try {
  if (settings.remoteEnabled && settings.networkPlayer && settings.networkPlayer !== "local") {
    const base = new URL(settings.networkPlayerUrl);
    if (!["http:", "https:"].includes(base.protocol)) throw Error("播放器服务地址须为 HTTP(S)");
    if (!file.remotePath || (file.remoteStore && file.remoteStore !== C.remoteMediaStore(settings)))
      throw Error("请先绑定此媒体库里的远程视频");
    const mediaPath = (settings.networkPlayerRoot || "").replace(/[\\/]$/, "") + C.remoteMediaPath(file.remotePath);
    if (settings.networkPlayer === "kodi") {
      const result = await this.http.json(new URL("jsonrpc", base.href.endsWith("/") ? base : base.href + "/").href, "POST", { jsonrpc: "2.0", id: 1, method: "Player.Open", params: { item: { file: mediaPath } } });
      if (result.error) throw Error("Kodi 播放失败：" + result.error.message);
    } else {
      const headers = { "X-Emby-Token": settings.networkPlayerToken || "" };
      const root = base.href.replace(/\/$/, "");
      const pathKey = (value) => {
        const normalized = String(value || "").replace(/\\/g, "/");
        return /^(?:[A-Za-z]:\/|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
      };
      const key = pathKey(mediaPath);
      const ids = new Set();
      for (let start = 0;;) {
        const response = await this.http.json(root + "/Items?Recursive=true&Fields=Path&IncludeItemTypes=Episode,Movie,Video&Limit=200&StartIndex=" + start,
          "GET", undefined, headers);
        const rows = response.Items || [];
        for (const item of rows) if (item.Id && pathKey(item.Path) === key) ids.add(item.Id);
        start += rows.length;
        if (!rows.length || start >= (response.TotalRecordCount ?? start) || ids.size > 1) break;
      }
      if (ids.size !== 1) throw Error("网络媒体库未找到唯一文件，请核对媒体路径");
      if (!settings.networkPlayerSession) throw Error("请填写在线播放器会话 ID");
      await this.http.request(root + "/Sessions/" + encodeURIComponent(settings.networkPlayerSession) + "/Playing?PlayCommand=PlayNow&ItemIds=" + encodeURIComponent(ids.values().next().value), "POST", undefined, headers);
    }
    return;
  }
  let summary;
  const result = await settingsPlay.call(this, show, episode, file, ({ videos, count, cached, reusedLocal }) => {
    summary = cached ? `已读取缓存弹幕 ${count} 条` : reusedLocal ? `本次未获取到新弹幕，沿用本地 ${count} 条` : `本次抓取 ${videos} 条视频的弹幕，合并去重后共 ${count} 条`;
    notice.setMessage(`${summary}，正在打开 ${this.localPlayerName()}…`);
  });
  if (summary) {
    notice.hide();
    this.notify("playback", summary + "，已打开 " + this.localPlayerName(), 8000);
  }
  try { await this.focusLocalPlayer?.(); }
  catch (error) { C.record(this.state, "播放器窗口置前失败：" + error.message); }
  return result;
  } finally {
    this.playPreparing = false;
    notice.hide();
    for (const button of buttons) { button.disabled = false; button.textContent = "播放"; }
  }
};
const settingsUploader = AniLink.prototype.prepareUploaderDanmaku;
AniLink.prototype.queueAlignment = function (...args) {
  const task = (this.alignmentTail || Promise.resolve()).then(() => {
    if (this.disposed) throw Error("插件已卸载");
    return this.alignSourceAudio(...args);
  });
  this.alignmentTail = task.then(() => undefined, () => undefined);
  return task;
};

AniLink.prototype.prepareUploaderDanmaku = function (show, episode, file, background = false) {
  if (this.disposed) return Promise.resolve();
  const jobs = this.danmakuJobs ||= new Map();
  const key = JSON.stringify([show.id, episode.id, mediaFileKey(file), file.path, file.localIdentity]);
  const pending = jobs.get(key);
  if (pending) {
    if (!background) pending.background = false;
    this.pumpDanmaku();
    return pending.promise;
  }
  const job = { show, episode, file, background, key };
  job.promise = new Promise((resolve,reject) => Object.assign(job,{resolve,reject}));
  jobs.set(key,job);
  this.pumpDanmaku();
  return job.promise;
};

AniLink.prototype.pumpDanmaku = function () {
  const jobs = [...this.danmakuJobs.values()];
  const active = jobs.filter(j => j.running);
  if (this.disposed || active.length >= 2) return;
  const job = jobs.find(j => !j.running && !j.background) ||
    (!active.length && jobs.find(j => !j.running));
  if (!job) return;
  job.running = true;
  const finish = () => {
    this.danmakuJobs.delete(job.key);
    this.pumpDanmaku();
  };
  this.runDanmakuJob(job.show, job.episode, job.file).then(
    result => { finish(); job.resolve(result); },
    error => { finish(); job.reject(error); },
  );
};

AniLink.prototype.runDanmakuJob = async function (show, episode, file) {
  let uploaderResult;
  try { uploaderResult = await settingsUploader.call(this, show, episode, file); }
  catch (error) { C.record(this.state, `${show.title} 第${episode.sort}集 · UP ${C.biliUploaderIds(this.state.settings.biliUploaders).join(",")} · 弹幕获取失败：${error.message}`); }
  if (this.disposed) return;
  if (this.state.settings.biliOfficialFirst !== false) {
    try {
      let url = show.biliOfficialUrl;
      if (!url) {
        const names = C.biliNames(show, false);
        const queries = names;
        const normalize = (value) => String(value).replace(/<[^>]*>/g, "").replace(/[（(]?[仅僅]限.*$/, "").normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
        for (const query of queries) {
          try {
            const result = await this.http.json("https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=" + encodeURIComponent(query), "GET", undefined, { Referer: "https://www.bilibili.com/" });
            const matches = (result.data?.result || []).filter((item) => names.some((name) => [item.title, item.org_title].some((title) => title && normalize(name) === normalize(title))));
            for (const candidate of matches.filter((item) => this.state.settings.biliRegional || !/[仅僅]限|港澳台/.test(item.title)).sort((a, b) => Number(/[仅僅]限|港澳台/.test(a.title)) - Number(/[仅僅]限|港澳台/.test(b.title)))) {
              const candidateUrl = "https://www.bilibili.com/bangumi/play/ss" + candidate.season_id;
              try {
                if ((await this.biliSource(candidateUrl)).length) { url = candidateUrl; break; }
              } catch (error) { C.record(this.state, "官方区域来源不可用：" + error.message); }
            }
          } catch (error) { C.record(this.state, "官方番剧名称检索失败：" + error.message); }
          if (url) break;
        }
      }
      if (url) {
        const rows = await this.biliSource(url);
        const number = show.episodes.filter((item) => item.type === 0).sort((a, b) => a.sort - b.sort).findIndex((item) => item.id === episode.id) + 1;
        const matches = episode.type === 0 ? rows.filter(item => item.sort === number)
          : rows.filter(item => episode.title?.length >= 3 && item.title?.trim() === episode.title.trim());
        const match = matches.length === 1 ? matches[0] : null;
        if (match) {
          const response = await this.http.request("https://comment.bilibili.com/" + match.cid + ".xml");
          const document = new DOMParser().parseFromString(response.text, "text/xml");
          if (document.querySelector("parsererror") || document.documentElement.tagName !== "i") throw Error("官方弹幕响应无效");
          this.filterDanmaku(document);
          const cuts = this.state.settings.biliCutAlignment === false ? [] : await this.officialCuts(show, number, match.cid);
          const align = (time) => time + cuts.filter((cut) => time >= cut.at).reduce((total, cut) => total + cut.duration, 0);
          for (const node of document.querySelectorAll("d")) alignDanmakuNode(node, match.cid, align);
          const target = await this.localDanmakuTarget(file);
          try {
            const existing = await fs.readFile(target, "utf8");
            const previous = new DOMParser().parseFromString(existing, "text/xml");
            if (previous.querySelector("parsererror")) throw Error("已有弹幕 XML 无法解析，已保留原文件");
            if (!this.danmakuResetPaths?.has(target) &&
              (!file.danmakuOptions || file.danmakuOptions === danmakuOptions(this.state.settings, show, episode))) {
              const alignments = new Map([[String(match.cid), align]]);
              for (const node of (this.retainedDanmaku ? await this.retainedDanmaku(existing, document.querySelectorAll("d"), previous.querySelectorAll("d"), alignments, mergeDanmakuNodes) : mergeDanmakuNodes(document.querySelectorAll("d"), previous.querySelectorAll("d"), alignments)))
                document.documentElement.appendChild(document.importNode(node, true));
            }
          } catch (error) { if (error.code !== "ENOENT") throw error; }
          await fs.writeFile(target, new XMLSerializer().serializeToString(document), "utf8");
          file.danmakuPath = target;
          file.danmakuOptions = danmakuOptions(this.state.settings, show, episode);
          file.danmakuMatchVersion = 3;
          file.danmakuPreparedAt = Date.now();
          this.danmakuResetPaths?.delete(target);
          episode.danmaku = { ...episode.danmaku, cid: match.cid, official: true, cuts, xmlPath: target, biliMatchedAt: Date.now() };
          await this.persist();
          return { sources: [...(uploaderResult?.sources || []), { cid: match.cid }], count: document.querySelectorAll("d").length };
        }
      }
    } catch (error) { C.record(this.state, `${show.title} 第${episode.sort}集 · 官方弹幕获取失败：${error.message}`); }
  }
  episode.danmaku ||= {};
  episode.danmaku.officialCheckedAt = Date.now();
  await this.persist();
  return uploaderResult;
};
AniLink.prototype.applyRssDefaults = async function () {
  const settings = this.state.settings;
  for (const show of this.state.shows) {
    const sub = show.subscription;
    if (!sub?.feed || sub.customized || sub.profile) continue;
    Object.assign(sub, {
      quality: settings.rssDefaultQuality || "",
      language: settings.rssDefaultLanguage || "",
      exclude: settings.rssDefaultExclude || "",
    });
    await this.qb().setRule(show, sub);
  }
  await this.persist();
};

const settingsInstallSubscription = AniLink.prototype.installSubscription;
AniLink.prototype.prepareRevisions = async function (show, sub, feedRows) {
  const policy = C.revisionPolicy(this.state.settings, sub);
  if (policy === "standard") { sub.supersededTitles = []; for (const episode of show.episodes) delete episode.pendingRevision; }
  if (sub.enabled && ["latest", "upgrade"].includes(policy)) {
    const rows = feedRows || await this.readFeed(sub.feed);
    const latest = new Map();
    for (const row of rows.filter((row) => C.previewMatch(row.title, { ...sub, supersededTitles: [] }))) {
      const explicit = C.rssEpisodeId(show, row);
      if (explicit === null) continue;
      const episode = explicit ? show.episodes.find((item) => item.id === explicit) : C.resolveEpisode({ ...show, subscription: sub }, row.title);
      if (!episode || episode.watched) continue;
      const revision = C.revisionNumber(row.title);
      const previous = latest.get(episode.id);
      if (!previous || revision > previous.revision) latest.set(episode.id, { row, revision });
    }
    sub.supersededTitles = rows.filter((row) => {
      const episodeId = C.rssEpisodeId(show, row) || C.resolveEpisode({ ...show, subscription: sub }, row.title)?.id;
      const best = latest.get(episodeId);
      return best && C.revisionNumber(row.title) < best.revision;
    }).map((row) => row.title);
    if (policy === "upgrade") {
      for (const [episodeId, best] of latest) {
        const episode = show.episodes.find((episode) => episode.id === episodeId);
        const old = new Set((episode.files || []).filter((file) => file.hash && C.revisionNumber(file.taskTitle || file.name) < best.revision).map((file) => file.hash));
        if (!old.size) continue;
        const replacementHashes = await this.rssReleaseHashes(best.row);
        if (!replacementHashes.length) continue;
        for (const hash of old) {
          if (show.episodes.some((other) => other.id !== episodeId && other.files?.some((file) => file.hash === hash))) continue;
          if (!replacementHashes.includes(hash.toLowerCase())) {
            episode.pendingRevision = { hash, title: best.row.title, replacementHashes };
            break;
          }
        }
      }
    }
  }
  sub.appliedRevisionPolicy = policy;
};
AniLink.prototype.installSubscription = async function (show, sub) {
  await this.backgroundTasks?.get("清理完结订阅 " + show.id);
  await this.prepareRevisions(show, sub);
  const result = await settingsInstallSubscription.call(this, show, sub);
  delete show.pendingFeedRemoval;
  return result;
};
const revisionRefresh = async function (manual) {
  await this.refreshMetadata();
  if (manual && this.state.shows.some(show => show.subscription?.enabled && show.subscription.feed)) {
    try { await this.qb().call("app/version"); }
    catch { return "本地刷新完成，下载器未连接，已跳过 RSS"; }
    const errors = await this.refreshRssSubscriptions();
    if (errors) return "刷新完成，" + errors + " 个 RSS 订阅异常，请查看日志";
  }
  return "AniLink 刷新完成";
};
AniLink.prototype.refresh = function (manual) {
  if (this.activeRefresh) {
    if (!manual || this.refreshIsManual) return this.activeRefresh;
    return this.activeRefresh.then(() => this.refresh(true));
  }
  this.refreshIsManual = manual;
  this.activeRefresh = this.runRefresh(manual).finally(() => { this.activeRefresh = null; });
  return this.activeRefresh;
};
AniLink.prototype.runRefresh = async function (manual) {
  await this.retryFeedRemovals();
  const message = await revisionRefresh.call(this, manual);
  await this.refreshMedia();
  await this.refreshMappedDanmaku();
  await this.retryPendingCleanup();
  await this.retireRevisions();
  await this.persist();
  this.redraw();
  if (manual) this.notify("refresh", message);
};
AniLink.prototype.retireRevisions = async function () {
  for (const show of this.state.shows) {
    for (const episode of show.episodes.filter((episode) => C.revisionPolicy(this.state.settings, show.subscription) === "upgrade" && !episode.watched && episode.pendingRevision)) {
      const pending = episode.pendingRevision;
      const replacements = (episode.files || []).filter((file) => file.progress === 1 && file.localExists === true &&
        file.hash !== pending.hash && pending.replacementHashes?.includes(file.hash?.toLowerCase()));
      if (!replacements.length || !show.subscription.enabled) continue;
      if ([...(show.unmatched || []), ...show.episodes.filter((other) => other.id !== episode.id).flatMap((other) => other.files || [])]
        .some((file) => file.hash === pending.hash)) continue;
      const old = episode.files.filter(file => file.hash === pending.hash);
      if (!old.length || old.some(file => file.progress !== 1 || file.remotePath || file.localExists === false)) continue;
      // Retire only the exact old media, never an entire unverified torrent.
      if (old.some(file => !file.localIdentity || !file.path)) continue;
      if (old.length !== replacements.length || replacements.some(file => !file.localIdentity || !file.path ||
        old.some(previous => previous.localIdentity === file.localIdentity || C.mediaPathKey(previous.path) === C.mediaPathKey(file.path)))) continue;
      const safe = await Promise.all([...old, ...replacements].map(async file =>
        C.localMediaIdentity(await fs.stat(file.path).catch(() => null)) === file.localIdentity));
      if (!safe.every(Boolean) || episode.watched || episode.pendingRevision !== pending) continue;
      if (old.some(file => !file.localOnly)) {
        const list = await this.qb().files(pending.hash);
        if (!list?.length || list.some(row => C.VIDEO.test(row.name) && !old.some(file => file.index === row.index && file.name === row.name))) continue;
        await this.qb().call("torrents/delete", { hashes: pending.hash, deleteFiles: "false" });
      }
      for (const file of old) {
        if (this.disposed || episode.watched || !show.subscription.enabled || episode.pendingRevision !== pending ||
            !show.episodes.includes(episode) || !episode.files.includes(file) ||
            C.localMediaIdentity(await fs.stat(file.path).catch(() => null)) !== file.localIdentity) break;
        await (this.mediaOperation ? this.mediaOperation("unlink", file.path) : fs.unlink(file.path));
        episode.files = episode.files.filter(item => item !== file);
      }
      if (episode.files.some(file => file.hash === pending.hash)) continue;
      delete episode.pendingRevision;
      await this.persist();
    }
  }

};

const settingsOpenWebsite = AniLink.prototype.openWebsite;
AniLink.prototype.openWebsite = function (value) {
  const url = new URL(value);
  if (this.state.settings.bgmMirror && this.state.settings.bgmMirrorWeb !== false && ["bgm.tv", "www.bgm.tv"].includes(url.hostname))
    url.hostname = "bgm.lat";
  return settingsOpenWebsite.call(this, url.href);
};

Dashboard.prototype.renderDetail = function (el, show) {
  this.renderCleanSubscription(el, show);
  if (this.p.state.settings.bgmMirror && this.p.state.settings.bgmMirrorWeb !== false) {
    for (const guest of el.querySelectorAll("webview")) {
      const src = guest.getAttribute("src");
      if (!guest.dataset.previewBound && src?.startsWith("https://bgm.tv/")) guest.setAttribute("src", src.replace("https://bgm.tv/", "https://bgm.lat/"));
    }
  }
};

const settingsOnload = AniLink.prototype.onload;
AniLink.prototype.onload = async function () {
  await settingsOnload.call(this);
  const synchronize = async () => {
    if (this.settingsSyncRunning || !this.state.settings.bgmToken) return;
    this.settingsSyncRunning = true;
    try {
      await this.pullAccount();
      await this.sync();
      this.lastSettingsSync = Date.now();
    } finally {
      this.settingsSyncRunning = false;
    }
  };
  this.lastSettingsSync = Date.now();
  this.registerInterval(window.setInterval(() => {
    const minutes = Number(this.state.settings.bgmSyncMinutes);
    if (minutes > 0 && Date.now() - this.lastSettingsSync >= Math.max(1, minutes) * 60000)
      this.background("Bangumi 自动同步", synchronize);
  }, 30000));
  if (this.state.settings.bgmSyncStartup !== false) this.background("Bangumi 启动同步", synchronize);
};

const settingsUnload = AniLink.prototype.onunload;
AniLink.prototype.onunload = function () {
  for (const job of this.danmakuJobs?.values() || []) if (!job.running) job.resolve();
  this.danmakuJobs?.clear();
  for (const cache of [this.aniclipCache,this.biliUploaderCache,this.biliSearchCache,this.rssBindingFeedCache])
    cache?.clear();
  this.exitSyncRunning = true;
  const finish = async () => {
    await this.cleanupChain;
    if (this.state.settings.bgmSyncExit !== false && this.state.settings.bgmToken) {
      try { await this.pullAccount(); await this.sync(); } catch (error) { C.record(this.state, "退出同步失败：" + error.message); }
    }
    if ((this.state.settings.logRetention || "session") === "session") this.state.events = [];
    await this.saveChain;
    await this.saveData(JSON.parse(JSON.stringify(this.state)));
  };
  this.settingsUnloadTask = finish().finally(() => { this.exitSyncRunning = false; });
  this.settingsUnloadTask.catch((error) => console.error("AniLink 退出保存失败", error));
  settingsUnload.call(this);
};


const auditRenderCards = Dashboard.prototype.renderCards;
Dashboard.prototype.renderCards = function (cards) {
  const result = auditRenderCards.call(this, cards);
  cards.classList.toggle("al-cards-empty", !!cards.querySelector(":scope > .al-empty"));
  return result;
};

// Retain existing library folders without renaming or moving user files.
AniLink.prototype.showFolder = async function (show, root) {
  const local = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(this.state.settings.qbUrl || "http://127.0.0.1").hostname);
  if (show.subscription.savePath && (!local || C.isLocalPath(show.subscription.savePath))) return show.subscription.savePath;
  if (local && !C.isLocalPath(root)) root = path.join(os.homedir(), "Videos", "Anime");
  const target = path.join(root, C.folderName(show.title, show.id));
  const oldName = show.title.replace(/[<>:"/\\|?*]/g, "_");
  const legacy = path.resolve(root, oldName);
  const relative = path.relative(path.resolve(root), legacy);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    try { if ((await fs.stat(legacy)).isDirectory()) return legacy; } catch { /* Create a portable folder for new downloads. */ }
  }
  return target;
};

// Keep the installed login helper in sync with the bundled fixes on upgrades.
const schedulerUpgradeOnload = AniLink.prototype.onload;
AniLink.prototype.onload = async function () {
  await schedulerUpgradeOnload.call(this);
  this.notify("startup", "AniLink 已加载");
  if (this.state.settings.downloaderOnStartup)
    this.background("启动下载器", async () => {
      await this.ensureDownloader({ allowStart: true });
      try {
        await this.retryFeedRemovals();
        await this.refreshRssSubscriptions();
        await this.syncDownloadFiles();
        await this.persist();
      } finally {
        await this.armIdleShutdown();
      }
    });
  if (process.platform !== "win32") return;
  const shortcut = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "AniLink-downloads.lnk");
  if (fsSync.existsSync(shortcut))
    this.background("更新开机调度器", () => this.configureLoginScheduler(true, true));
};
