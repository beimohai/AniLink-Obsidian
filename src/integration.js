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

// Desktop integration UI. Included in main.js by build.js.
AniLink.prototype.focusShow = function (s) {
  for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
    if (typeof leaf.view.render !== "function") continue;
    leaf.view.selected = s.id;
    leaf.view.tab = "episodes";
    leaf.view.render();
  }
};
AniLink.prototype.removeShow = function (s) {
  return this.confirm(
    "移出书架？",
    `${s.title}：保留已下载文件与 Bangumi 收藏，移除订阅和待同步任务。`,
    () =>
      this.run(async () => {
        if (s.subscription.feed && !s.demo) {
          await this.ensureDownloader({ allowStart: true });
          await this.removeManagedSubscription(s);
        }
        this.state.shows = this.state.shows.filter((x) => x !== s);
        this.state.queue = this.state.queue.filter((j) => j.showId !== s.id);
        await this.persist();
      }),
    s,
  );
};
AniLink.prototype.updateEpisodes = async function (s, persist = true) {
  if (s.demo) return;
  this.metadataRequests ||= new Map();
  if (this.metadataRequests.has(s.id)) return this.metadataRequests.get(s.id);
  const pending = this.loadEpisodeMetadata(s, persist).finally(() => this.metadataRequests.delete(s.id));
  this.metadataRequests.set(s.id, pending);
  return pending;
};
AniLink.prototype.loadEpisodeMetadata = async function (s, persist) {
  const [subject, rows] = await Promise.all([
    this.bgm().call(`/v0/subjects/${s.id}`),
    this.bgm().episodes(s.id),
  ]);
  const aliases = C.bangumiAliases(subject);
  if (aliases && Number(subject.id) === Number(s.id)) s.bangumiAliases = aliases;
  const old = new Map(s.episodes.map((e) => [e.id, e]));
  // An empty or regressed API response must never erase watched files or IDs.
  if (rows.length) {
    const ids = new Set(rows.map((e) => e.id));
    s.episodes = [
      ...rows.map((e) => ({
        ...old.get(e.id),
        id: e.id,
        sort: e.sort,
        ep: e.ep,
        title: e.name_cn || e.name || "",
        type: e.type ?? 0,
        airdate: e.airdate || "",
        watched: old.get(e.id)?.watched || false,
        files: old.get(e.id)?.files || [],
      })),
      ...s.episodes.filter((e) => !ids.has(e.id)),
    ].sort((a, b) => a.type - b.type || a.sort - b.sort);
  }
  s.total =
    subject.eps ||
    s.episodes.filter((e) => e.type === 0).length ||
    subject.total_episodes;
  s.metadataAt = Date.now();
  s.metadataError = "";
  if (persist) await this.persist();
  return subject;
};
AniLink.prototype.ensureBangumiAliases = function (show) {
  const id = Number(show.id);
  if (show.demo || !Number.isSafeInteger(id) || id <= 0 || Array.isArray(show.bangumiAliases)) return Promise.resolve();
  this.bangumiAliasRequests ||= new Map();
  let entry = this.bangumiAliasRequests.get(id);
  if (!entry || Date.now() - entry.at >= 300000) {
    const request = Promise.resolve().then(() => this.bgm().call("/v0/subjects/" + id)).then((subject) =>
      Number(subject?.id) === id ? C.bangumiAliases(subject) : undefined).catch(() => undefined);
    entry = { at: Date.now(), request };
    this.bangumiAliasRequests.set(id, entry);
  }
  return entry.request.then(async (aliases) => {
    if (!aliases || Array.isArray(show.bangumiAliases) || this.disposed) return;
    show.bangumiAliases = aliases;
    await this.persist();
  }).catch((error) => C.record(this.state, show.title + " · 保存 Bangumi 别名失败：" + error.message));
};
AniLink.prototype.refreshMetadata = async function () {
  const canceled = this.state.shows.filter((s) => s.cancelRemotePending);
  if (canceled.length && this.state.settings.bgmToken)
    try {
      const me = await this.bgm().call("/v0/me");
      for (const s of canceled) {
        if (Date.now() - (s.cancelCheckAt || 0) < 60000) continue;
        s.cancelCheckAt = Date.now();
        try {
          await this.bgm().call(
            `/v0/users/${encodeURIComponent(me.username)}/collections/${s.id}`,
          );
        } catch (e) {
          if (/HTTP 404\b/.test(e.message)) {
            s.cancelRemotePending = false;
            C.record(this.state, `${s.title}：已确认 Bangumi 收藏已取消`);
          }
        }
      }
    } catch  { /* Best-effort optional operation; retain the existing state on failure. */ }
  const due = this.state.shows.filter(
    (s) =>
      !s.demo &&
      (s.status === 1 || s.status === 3 || s.subscription.enabled) &&
      Date.now() - (s.metadataAttempt || s.metadataAt || 0) >
        6 * 3600000,
  );
  let cursor = 0;
  const worker = async () => {
    while (!this.disposed && cursor < due.length) {
      const s = due[cursor++];
      s.metadataAttempt = Date.now();
      try {
        await this.updateEpisodes(s, false);
      } catch (e) {
        s.metadataError = e.message;
        C.record(this.state, s.title + " · 分集资料更新失败：" + e.message);
        s.metadataAttempt = Date.now() - 5 * 3600000;
      }
    }
  };
  await Promise.all(Array.from({length:Math.min(3,due.length)},worker));
  if (due.length) await this.persist();
  await this.refreshAccount();
};
AniLink.prototype.addWish = async function (subject) {
  const existing = this.state.shows.find((s) => s.id === Number(subject.id));
  if (existing) return existing;
  const full = await this.bgm().call(`/v0/subjects/${subject.id}`);
  let episodes = [],
    error = "";
  try {
    episodes = await this.bgm().episodes(subject.id);
  } catch (e) {
    error = e.message;
  }
  const s = C.newShow(full, episodes);
  s.metadataAt = error ? 0 : Date.now();
  s.metadataError = error;
  this.state.shows.push(s);
  C.queueJob(this.state, {
    key: `collection:${s.id}`,
    kind: "collection",
    showId: s.id,
    payload: { type: 1 },
  });
  await this.persist();
  await this.sync();
  this.focusShow(s);
  return s;
};
AniLink.prototype.cancelWish = function (s) {
  return this.confirm(
    "取消想看",
    "取消本地想看并暂停订阅。Bangumi 公开 API 不提供删除收藏；已同步的想看需要在其条目页取消，插件会保留待确认提示。",
    () =>
      this.run(async () => {
        if (s.subscription.enabled) {
          const next = { ...s.subscription, enabled: false };
          if (!next.backendId) await this.ensureDownloader({ allowStart: true });
          await this.updateSubscriptionRule(s, next);
          s.subscription = next;
        }
        const pending = this.state.queue.some(
          (j) => j.key === `collection:${s.id}`,
        );
        this.state.queue = this.state.queue.filter((j) => j.showId !== s.id);
        s.status = 0;
        s.cancelRemotePending = !!s.lastSync || !pending;
        await this.persist();
      }),
  );
};
const baseMarkWatched = AniLink.prototype.markWatched;
AniLink.prototype.markWatched = async function (s, e, value) {
  if (s.status === 0 && value) await this.changeStatus(s, 3);
  return baseMarkWatched.call(this, s, e, value);
};
AniLink.prototype.searchModal = function () {
  new Panel(this, "搜索番剧", (el, m) => {
    m.modalEl.addClass("al-search-modal");
    const controls = el.createDiv("al-search-header");
    const q = field(controls, "名称、条目 ID 或 Bangumi 链接");
    q.placeholder = "例如：前桥魔女 / 511207";
    const sort = select(controls, "排序", "match", {
      match: "相关程度",
      heat: "热度",
      rank: "排名",
      score: "评分",
    });
    const searchActions = controls.createDiv("al-actions al-search-controls");
    const results = el.createDiv("al-results");
    const pager = el.createDiv("al-actions al-search-pager");
    let offset = 0,
      generation = 0,
      lastQuery = "";
    const load = async (reset = false) => {
      const keyword = q.value.trim();
      if (!keyword) {
        new Notice("请输入关键词");
        return;
      }
      if (reset || keyword !== lastQuery) offset = 0;
      lastQuery = keyword;
      const g = ++generation;
      results.empty();
      results.createEl("p", { text: "搜索中…" });
      prev.disabled = next.disabled = true;
      try {
        const id = keyword.match(
          /^(?:https?:\/\/(?:bgm\.tv|bangumi\.tv|chii\.in|bangumi\.lat|bgm\.lat)\/subject\/)?(\d+)\/?$/,
        )?.[1];
        const data = id
          ? { data: [await this.bgm().call("/v0/subjects/" + id)], total: 1 }
          : await this.bgm().search(keyword, offset, sort.value);
        if (g !== generation) return;
        results.empty();
        results.scrollTop = 0;
        for (const s of data.data || []) {
          if (s.type !== 2) continue;
          const row = results.createDiv("al-search-card");
          const cover = s.images?.medium || s.images?.common;
          row.toggleClass("al-search-text-only", !cover);
          if (cover)
            row.createEl("img", {
              attr: {
                src: cover,
                loading: "lazy",
                referrerpolicy: "no-referrer",
              },
            });
          const info = row.createDiv();
          info.createEl("h3", { text: s.name_cn || s.name });
          if (s.name_cn && s.name_cn !== s.name)
            info.createEl("p", { text: s.name, cls: "al-muted" });
          info.createEl("p", {
            text: `${C.formatDate(s.date, this.state.settings.dateFormat) || "日期未定"} · ${s.platform || "动画"} · ${s.eps || s.total_episodes || "待定"} 集`,
          });
          info.createEl("p", {
            text: `★ ${s.rating?.score || "暂无评分"} · ${s.rating?.total || 0} 人评分${s.rating?.rank ? " · 排名 " + s.rating.rank : ""}`,
            cls: "al-muted",
          });
          const actions = info.createDiv("al-actions");
          button(
            actions,
            "Bangumi",
            () => (
              this.suspendSearch(m),
              this.openWebsite(`https://bgm.tv/subject/${s.id}`)
            ),
          );
          button(
            actions,
            "番库",
            () => (
              this.suspendSearch(m),
              this.openFanku(s).catch((e) => new Notice(e.message))
            ),
          );
          for (const status of this.state.shows.some((x) => x.id === s.id)
            ? []
            : (this.state.settings.searchStatuses || [3]).filter((status) => [1, 3].includes(status)))
            button(
              actions,
              C.STATUS[status],
              () =>
                this.run(async () => {
                  const current = this.state.shows.find((x) => x.id === s.id);
                  if (current?.status === Number(status)) {
                    this.removeShow(current);
                    return;
                  }
                  const added = await this.addSearchStatus(s, Number(status));
                  this.focusShow(added);
                  for (const b of actions.querySelectorAll(
                    ".al-search-status",
                  )) {
                    const chosen =
                      b.textContent.replace("✓ ", "") === C.STATUS[status];
                    b.classList.toggle("al-active", chosen);
                    b.textContent = b.textContent.replace("✓ ", "");
                  }
                  this.notify("progress", `已设为${C.STATUS[status]}`);
                }),
              "al-search-status",
            );
          const existing = this.state.shows.find((x) => x.id === s.id);
          if (existing)
            button(actions, "书架", () => {
              this.focusShow(existing);
              m.close();
              this.redraw();
            });
        }
        if (!results.children.length)
          results.createEl("p", { text: "这里还没有番剧。", cls: "al-search-empty" });
        label.setText(
          `第 ${Math.floor(offset / 20) + 1} 页 · 共 ${data.total || 0} 条`,
        );
        prev.disabled = offset === 0;
        next.disabled = !!id || offset + 20 >= (data.total || 0);
      } catch (e) {
        if (g === generation) {
          results.empty();
          results.createEl("p", { text: e.message });
        }
      }
    };
    const prev = button(pager, "上一页", () => {
      offset = Math.max(0, offset - 20);
      load();
    });
    const label = pager.createSpan();
    const next = button(pager, "下一页", () => {
      offset += 20;
      load();
    });
    prev.disabled = next.disabled = true;
    button(searchActions, "搜索", () => load(true), "mod-cta");
    q.onkeydown = (e) => {
      if (e.key === "Enter") load(true);
    };
    sort.onchange = () => load(true);
  }).open();
};

AniLink.prototype.mikanDocument = async function (url) {
  const r = await this.http.request(url);
  return new DOMParser().parseFromString(r.text, "text/html");
};
AniLink.prototype.findSources = async function (s, query) {
  const base = "https://mikanani.me";
   const api = async path => JSON.parse((await this.http.request(base + "/api/v1/" + path)).text);
   const candidates = new Set();
   const searched = new Map();
   const exact = [s.title, s.name, s.name_cn].some(name => name && name.trim() === query.trim());
   if (this.http?.request) {
     try {
       const result = await api("search?q=" + encodeURIComponent(query));
       for (const item of result.items) {
         if (Number.isSafeInteger(item.bangumiId) && item.bangumiId > 0) {
           candidates.add(String(item.bangumiId));
           continue;
         }
         if (!exact || item.bangumiId !== 0 || query.trim().length < 2) continue;
         const title = String(item.title || "").normalize("NFKC");
         const name = title.match(/^\s*[\[【]([^\]】]{2,48})[\]】]/u)?.[1]?.trim();
         if (!name || !/^[\p{L}\p{N} ._&+-]+$/u.test(name) || /^(?:\d+p|合集|搬运|整理搬运|新番)$/i.test(name)) continue;
         const labels = [...title.matchAll(/[\[【]([^\]】]+)[\]】]/gu)].slice(1);
         const leading = title.replace(/^\s*[\[【][^\]】]+[\]】]/u, "").split(" / ")[0].trim();
        if (leading !== query.trim().normalize("NFKC") && !labels.some(m => m[1].split("/").some(t => t.trim() === query.trim().normalize("NFKC")))) continue;
         searched.set(name, { id: "search-" + name, name, searchOnly: true,
           feed: base + "/RSS/Search?searchstr=" + encodeURIComponent(query.trim() + " " + name) });
       }
     } catch { /* Old mirrors may only serve HTML. */ }
   }
   const matches = [];
   const pending = [];
   for (const id of [...candidates].slice(0,16)) {
     try {
       const info = await api("bangumi/" + id);
       if (String(info.id) !== id || !info.bangumiUrl) { pending.push(id); continue; }
       const link = new URL(info.bangumiUrl);
       if (!["bgm.tv","bangumi.tv","chii.in"].includes(link.hostname) ||
           link.pathname.replace(/\/$/, "") !== "/subject/" + s.id) continue;
       const groups = new Map();
       for (const group of info.subtitleGroups || []) {
         if (!Number.isSafeInteger(group.id) || group.id <= 0 || !group.name) continue;
         groups.set(group.id, { id: String(group.id), name: group.name,
           feed: base + "/RSS/Bangumi?bangumiId=" + id + "&subgroupid=" + group.id });
       }
       if (groups.size) return [{ id, groups: [...groups.values()] }];
       pending.push(id);
     } catch { pending.push(id); }
   }
   const fallback = () => [{ id: "search", groups: [...searched.values()] }];
   if (!candidates.size && searched.size) return fallback();
   const doc = await this.mikanDocument(
    "https://mikanani.me/Home/Search?searchstr=" + encodeURIComponent(query),
  );
  const ids = [
    ...new Set([...pending, ...[...doc.querySelectorAll("a[href]")]
        .map(
          (a) => a.getAttribute("href").match(/^\/Home\/Bangumi\/(\d+)/)?.[1],
        )
        .filter(Boolean).filter(id => !candidates.has(id))]),
  ].slice(0, 16);
  let failure;
  for (const id of ids) {
    let page;
    try {
      page = await this.mikanDocument("https://mikanani.me/Home/Bangumi/" + id);
    } catch (error) {
      if (/HTTP 404/.test(error.message)) continue;
      failure = error;
      C.record(this.state, `蜜柑候选条目 ${id} 读取失败：${error.message}`);
      continue;
    }
    const verified = [...page.querySelectorAll("a[href]")].some((a) => {
      try {
        const u = new URL(a.getAttribute("href"));
        return (
          ["bgm.tv", "bangumi.tv", "chii.in"].includes(u.hostname) &&
          u.pathname.replace(/\/$/, "") === `/subject/${s.id}`
        );
      } catch {
        return false;
      }
    });
    if (!verified) continue;
    const groups = [];
    for (const a of page.querySelectorAll('a[href*="subgroupid="]')) {
      const u = new URL(a.getAttribute("href"), "https://mikanani.me");
      const gid = u.searchParams.get("subgroupid");
      if (groups.some((g) => g.id === gid)) continue;
      const parent = a.closest(".subgroup-text");
      const name =
        parent?.querySelector('a[href*="PublishGroup"]')?.textContent?.trim() ||
        parent?.textContent?.trim().split("\n")[0] ||
        `字幕组 ${gid}`;
      groups.push({ id: gid, name, feed: u.href });
    }
    matches.push({ id, groups });
  }
  if (!matches.some(match => match.groups.length) && searched.size) return fallback();
  if (!matches.some((match) => match.groups.length) && failure)
    throw Error("蜜柑条目核验失败：" + failure.message);
  return matches;
};
AniLink.prototype.runSubscriptionAction = function (show, action, fn) {
  this.subscriptionActions ??= new Set();
  if (this.subscriptionActions.has(show.id)) {
    new Notice(`${show.title}的订阅操作正在处理中`);
    return;
  }
  this.subscriptionActions.add(show.id);
  const pending = new Notice(`正在${action}《${show.title}》…`, 0);
  return this.run(async () => {
    try {
      const message = await fn();
      new Notice(message, 6000);
    } catch (error) {
      const detail = error?.message || String(error);
      const message = `${action}失败：${isConnectionFailure(detail) ? C.qbConnectionMessage(error) : detail}`;
      new Notice(message, 10000);
      C.record(this.state, message);
      await this.persist();
    }
  }).finally(() => {
    pending.hide();
    this.subscriptionActions.delete(show.id);
  });
};
AniLink.prototype.toggleSubscription = function (show, onChanged) {
  const enabled = !show.subscription.enabled;
  return this.runSubscriptionAction(show, enabled ? "恢复订阅" : "暂停订阅", async () => {
    const next = { ...show.subscription, enabled };
    await this.installSubscription(show, next);
    show.subscription = next;
    await this.persist();
    onChanged?.();
    return `《${show.title}》的订阅已${enabled ? "恢复" : "暂停"}`;
  });
};
AniLink.prototype.removeSubscriptionWithFeedback = function (show, onRemoved) {
  return this.runSubscriptionAction(show, "移除订阅", async () => {
    await this.ensureDownloader({ allowStart: true });
    await this.syncDownloadFiles();
    await this.removeManagedSubscription(show);
    Object.assign(show.subscription, { enabled: false, feed: "", group: "" });
    delete show.subscription.sourceGroup;
    delete show.subscription.profile;
    delete show.subscription.specialTitles;
    delete show.subscription.singleTitles;
    delete show.subscription.singleTargets;
    delete show.subscription.verifiedSubject;
    delete show.subscription.backendId;
    delete show.ruleError;
    delete show.rssError;
    await this.persist();
    onRemoved?.();
    return `已移除《${show.title}》的订阅，已下载文件保留`;
  });
};
AniLink.prototype.subscriptionModal = function (s) {
  if (s.demo) {
    new Notice("演练条目不创建真实下载");
    return;
  }
  new Panel(this, "选择字幕组与版本", (el, m) => {
    m.modalEl.addClass("al-source-modal");
    const header = el.createDiv("al-source-header");
    const query = field(
      header,
      "资源名称",
      s.title || s.name,
    );
    const output = el.createDiv("al-results");
    let gen = 0;
    const load = async () => {
      const current = ++gen;
      output.empty();
      output.createEl("p", { text: "正在核对来源与字幕组…" });
      try {
        const sources = await this.findSources(s, query.value.trim());
        if (current !== gen) return;
        if (!sources.length) {
          output.empty();
          output.createEl("p", {
            text: "暂无来源，试试其他译名。",
          });
          return;
        }
        const groups = sources.flatMap((source) => source.groups)
          .filter((group) => !s.sourceSearch?.group || group.name.includes(s.sourceSearch.group));
        const single = C.singleMain(s);
        const ranked = [];
        const episodesById = new Map(s.episodes.map((episode) => [episode.id, episode]));
        for (let offset = 0; offset < groups.length && current === gen; offset += 6) {
          ranked.push(...await Promise.all(groups.slice(offset, offset + 6).map(async (group) => {
            const articles = await this.readFeed(group.feed).catch(() => null);
            const kinds = new Set();
            let number = 0;
            let date = Infinity;
            for (const article of articles || []) {
              const explicit = C.rssEpisodeId(s, article);
              const episode = single ? C.singleTarget(s, article) : explicit === undefined
                ? C.resolveEpisode(s, article.title, null)
                : episodesById.get(explicit);
              if (!episode || (!single && episode.type !== 0)) continue;
              if (single) kinds.add(episode.type === 0 ? "正片" : "SP");
              const episodeNumber = single ? 1 : episode.ep || episode.sort;
              const published = Date.parse(article.date);
              if (episodeNumber > number) {
                number = episodeNumber;
                date = Infinity;
              }
              if (episodeNumber === number && Number.isFinite(published))
                date = single && Number.isFinite(date) ? Math.max(date, published) : Math.min(date, published);
            }
            return { group, articles, number, date, label: [...kinds].sort().reverse().join("+") };
          })));
        }
        if (current !== gen) return;
        output.empty();
        if (!ranked.length) output.createEl("p", { text: "没有符合筛选条件的字幕组。" });
        ranked.sort((a, b) => b.number - a.number || a.date - b.date);
        for (const { group, articles: cachedArticles, number, date, label } of ranked) {
            const row = output.createDiv("al-result al-group-row");
            row.createEl("strong", { text: group.name + (group.searchOnly ? " · 搜索源" : "") });
            row.createSpan({
              cls: "al-group-episode",
              text: number && single ? label : number ? `第 ${number} 集` : "—",
              attr: { title: number ? "最新集数" : cachedArticles ? "暂无可识别集数" : "更新信息暂不可用" },
            });
            row.createSpan({
              cls: "al-group-date",
              text: Number.isFinite(date) ? C.formatDate(date, this.state.settings.dateFormat) : "—",
              attr: { title: "更新日期" },
            });
            button(row, "选择", () =>
              this.run(async () => {
                const articles = cachedArticles ?? await this.readFeed(group.feed);
                new Panel(this, `${group.name} · 选择版本`, (body, modal) => {
                  modal.modalEl.addClass("al-version-modal");
                  const enabled = select(body, "下载", "1", {
                    0: "暂存订阅",
                    1: "自动下载",
                  });
                  const versions = body.createDiv("al-version-list");
                  const filtered = articles.filter((a) => {
                    if (single && !C.singleTarget(s, a)) return false;
                    const search = s.sourceSearch || {};
                    return !(search.exclude && search.exclude.split(/[\s|]+/).some((word) => word.trim() && a.title.includes(word.trim())));
                  });
                  const profiles = C.releaseProfiles(filtered).filter((profile) => C.matchesSourceSearch(profile.tags, s.sourceSearch || {}));
                  if (!profiles.length)
                    body.createEl("p", {
                      text: single ? "该字幕组暂无可对应的正片或 SP。" : "该字幕组暂无资源，稍后重试。",
                    });
                  for (const profile of profiles) {
                    const targets = profile.rows.flatMap(row => {
                      const ep = C.singleTarget(s, row) || (C.parseEpisode(row.title) === null &&
                        C.resolveEpisode({ ...s, subscription: { verifiedSubject: s.id } },row.title));
                      return ep ? [{ title: row.title, id: ep.id, label: ep.type === 0 ? (single ? "正片" : "正片 " + ep.sort) : "SP " + ep.sort }] : [];
                    });
                    const specialOnly = !single && targets.length === profile.rows.length;
                    const box = versions.createDiv("al-version-card");
                    const info = box.createDiv("al-version-info");
                    const latest = profile.rows
                      .map((a) => Date.parse(a.date))
                      .filter(Number.isFinite)
                      .sort((a, b) => b - a)[0];
                    if (latest)
                      info.createEl("p", {
                        text: `更新于 ${C.formatDate(latest, this.state.settings.dateFormat)}`,
                        cls: "al-muted",
                      });
                    const tags = info.createDiv("al-version-tags");
                    for (const value of [profile.tags.language, profile.tags.quality, profile.tags.codec, profile.tags.subtitle]
                      .filter((v) => v && v !== "未标注"))
                      tags.createSpan({ text: value });
                    const episodes = [
                      ...new Set(
                        profile.rows
                          .map((a) =>
                            C.resolveEpisode(
                              { ...s, subscription: {} },
                              a.title,
                            ),
                          )
                          .filter(Boolean)
                          .map((e) => e.ep || e.sort),
                      ),
                    ].sort((a, b) => a - b);
                    info.createEl("p", {
                      text: single || specialOnly ? `${[...new Set(targets.map(t => t.label))].sort((a, b) => a === "正片" ? -1 : b === "正片" ? 1 : a.localeCompare(b, "zh", { numeric: true })).join("、")} · ${profile.rows.length} 个资源` : episodes.length
                        ? `${C.episodeRanges(episodes)}集 · RSS 共 ${profile.rows.length} 个资源 · Bangumi 共 ${s.total || "待确认"} 集`
                        : `RSS 共 ${profile.rows.length} 个资源 · 已识别 0 集 · Bangumi 共 ${s.total || "待确认"} 集`,
                      cls: "al-muted",
                    });
                    for (const row of targets) info.createEl("p", { text: row.label + " · " + row.title, cls: "al-muted" });
                    button(
                      box,
                      "订阅",
                      () =>
                        this.runSubscriptionAction(s, "保存订阅", async () => {
                          const eps = s.episodes
                            .filter((e) => e.type === 0)
                            .sort((a, b) => a.sort - b.sort);
                          if (!eps.length)
                            throw Error(
                              "尚无分集元数据，暂不能建立自动下载规则",
                            );
                          const sample = profile.rows
                            .map((a) => ({
                              title: a.title,
                              n: C.parseEpisode(a.title),
                            }))
                            .filter((a) => a.n !== null);
                          const absolute = sample.every((a) =>
                              eps.some((e) => e.sort === a.n),
                            ),
                            local = sample.every(
                              (a) => a.n >= 1 && a.n <= eps.length,
                            );
                          const typed = sample.every((a) =>
                            /S\d+E\d+/i.test(a.title),
                          );
                          if (
                            !single && !specialOnly && (!sample.length ||
                            (absolute &&
                              local &&
                              eps[0].sort !== 1 &&
                              !typed) ||
                            (!absolute && !local))
                          )
                            throw Error(
                              "资源编号存在歧义，自动下载未启用。需要来源提供明确季数或连续编号。",
                            );
                          const numbering =
                            single || specialOnly || typed || !absolute ? "local" : "absolute";
                          const sub = {
                            ...s.subscription,
                            feed: group.feed,
                            verifiedSubject: group.searchOnly ? undefined : s.id,
                            specialTitles: single ? undefined : targets.filter(t => t.label.startsWith("SP ")).map(t => t.title),
                            singleTargets: single || specialOnly ? targets.map(({ title, id }) => ({ title, id })) : undefined,
                            singleTitles: single || specialOnly ? profile.rows.map(row => row.title) : undefined,
                            keyword: "",
                            group: "",
                            quality:
                              profile.tags.quality === "未标注"
                                ? ""
                                : profile.tags.quality,
                            language:
                              profile.tags.language === "简繁"
                                ? "简繁"
                                : profile.tags.language === "简中"
                                  ? "简"
                                  : profile.tags.language === "繁中"
                                    ? "繁"
                                    : "",
                            exclude: "",
                            start: numbering === "local" ? 1 : eps[0].sort,
                            end:
                              numbering === "local"
                                ? eps.length
                                : eps.at(-1).sort,
                            numbering,
                            enabled: enabled.value === "1",
                            savePath:
                              await this.showFolder(s, this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime")),
                            rssUpdatedAt: latest || 0,
                            profile: profile.tags,
                            sourceGroup: group.name,
                          };
                          if (!single && !specialOnly && !sub.quality && !sub.language)
                            throw Error(
                              "此版本缺少可用于筛选的画质或语言，请使用高级 RSS 配置",
                            );
                          const valid = profile.rows.filter((a) =>
                            C.previewMatch(a.title, sub),
                          );
                          if (!valid.length)
                            throw Error("规则未匹配资源，未保存");
                          // Replacing a feed is explicit and cannot leave an active old rule behind.
                          if (
                            s.subscription.feed &&
                            s.subscription.feed !== sub.feed
                          ) {
                            await this.ensureDownloader({ allowStart: true });
                            await this.syncDownloadFiles();
                            await this.removeManagedSubscription(s);
                            delete sub.backendId;
                          }
                          await this.installSubscription(s, sub);
                          s.subscription = sub;
                          await this.persist();
                          modal.close();
                          m.close();
                          return `已订阅 ${group.name}，${sub.enabled ? "自动下载已启用" : "已暂存订阅"}`;
                        }),
                      "mod-cta",
                    );
                  }
                }).open();
              }),
            );
          }
      } catch (e) {
        if (current === gen) {
          output.empty();
          output.createEl("p", { text: `来源读取失败：${e.message}` });
        }
      }
    };
    button(header, "搜索", load, "mod-cta");
    button(header, "自定义搜索", () => {
      new Panel(this, "自定义搜索", (body, modal) => {
        modal.modalEl.addClass("al-custom-search-modal");
        const name = field(body, "番剧名称", query.value);
        const group = field(body, "字幕组名称", s.sourceSearch?.group || "");
        const exclude = field(body, "排除关键词（空格分隔）", (s.sourceSearch?.exclude || "").replace(/\|/g, " "));
        const chips = (label, key, options) => {
          const selected = new Set(Array.isArray(s.sourceSearch?.[key]) ? s.sourceSearch[key] : [s.sourceSearch?.[key]].filter(Boolean));
          const row = body.createDiv("al-search-facet");
          row.createEl("strong", { text: label });
          const choices = row.createDiv("al-search-chips");
          for (const [value, text] of Object.entries(options)) {
            const control = button(choices, text, () => {
              if (selected.has(value)) selected.delete(value); else selected.add(value);
              control.classList.toggle("al-active", selected.has(value));
              control.setAttribute("aria-pressed", String(selected.has(value)));
            }, selected.has(value) ? "al-active" : "");
            control.setAttribute("aria-pressed", String(selected.has(value)));
          }
          return selected;
        };
        const language = chips("语言", "language", { 简中: "简体", 繁中: "繁体", 简繁: "简繁", 简日: "简日", 繁日: "繁日", 双语: "双语", 生肉: "生肉" });
        const quality = chips("分辨率", "quality", { "720": "720p", "1080": "1080p", "2160": "2160p/4K" });
        const codec = chips("编码", "codec", { HEVC: "HEVC / H.265", AVC: "AVC / H.264", AV1: "AV1" });
        const subtitle = chips("字幕", "subtitle", { 内嵌: "内嵌", 内封: "内封", 外挂: "外挂", 无字幕: "无字幕" });
        button(body, "应用并搜索", () => this.run(async () => {
          s.sourceSearch = { group: group.value.trim(), quality: [...quality], language: [...language], codec: [...codec], subtitle: [...subtitle], exclude: exclude.value.trim() };
          query.value = name.value.trim();
          await this.persist();
          modal.close();
          await load();
        }));
      }).open();
    });
    load();
  }).open();
};

AniLink.prototype.autoConfigure = async function (useSystemProxy = false) {
  const settings = this.state.settings;
  // Respect the configured executable and the downloader's existing profile.
  await this.ensureDownloader({ allowStart: true });
  const preferences = await this.qb().call("app/preferences");
  const local = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(settings.qbUrl || "http://127.0.0.1").hostname);
  if (!settings.downloadRoot || (local && !C.isLocalPath(settings.downloadRoot)))
    settings.downloadRoot = preferences.save_path || path.join(os.homedir(), "Videos", "Anime");
  if (C.isLocalPath(settings.downloadRoot)) await fs.mkdir(settings.downloadRoot, { recursive: true });
  await this.qb().call("app/setPreferences", {
    json: JSON.stringify({
      rss_processing_enabled: true,
      rss_auto_downloading_enabled: true,
    }),
  });
  if (useSystemProxy && process.platform === "win32") {
    const registry = await new Promise((resolve, reject) =>
      execFile(
        "reg.exe",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
        ],
        { windowsHide: true },
        (e, out) => (e ? reject(e) : resolve(out)),
      ),
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(registry);
    const address = registry
      .match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)?.[1]
      ?.trim();
    const local = address?.match(/^(?:http=)?(127\.0\.0\.1|localhost):(\d+)$/i);
    if (enabled && local) {
      const qb = this.qb(),
        prefs = await qb.call("app/preferences");
      if (prefs.proxy_type === "None") {
        settings.previousQbProxy = {
          proxy_type: prefs.proxy_type,
          proxy_ip: prefs.proxy_ip,
          proxy_port: prefs.proxy_port,
          proxy_rss: prefs.proxy_rss,
          proxy_bittorrent: prefs.proxy_bittorrent,
          proxy_peer_connections: prefs.proxy_peer_connections,
          proxy_misc: prefs.proxy_misc,
          proxy_hostname_lookup: prefs.proxy_hostname_lookup,
        };
        await qb.call("app/setPreferences", {
          json: JSON.stringify({
            proxy_type: "HTTP",
            proxy_ip: local[1],
            proxy_port: Number(local[2]),
            proxy_rss: true,
            proxy_bittorrent: false,
            proxy_peer_connections: false,
            proxy_misc: true,
            proxy_hostname_lookup: true,
          }),
        });
        C.record(this.state, "下载器 RSS 与种子文件请求已使用 Windows 当前本机代理");
      }
    } else
      C.record(this.state, "未检测到启用的本机 HTTP 代理，保留下载器网络设置");
  }
  await this.persist();
  await this.checkConnections();
  return this.health;
};
