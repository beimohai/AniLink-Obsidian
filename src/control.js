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

const readyEpisodes = (s) =>
  s.episodes.filter(
    (e) =>
      !e.watched &&
      e.files?.some((f) => f.progress === 1 && f.localExists !== false),
  );
const newestReady = (s) =>
  Math.max(
    0,
    ...readyEpisodes(s).flatMap((e) =>
      e.files
        .filter((f) => f.progress === 1 && f.localExists !== false)
        .map((f) => f.completedAt || 0),
    ),
  );
function shelfUpdate(show, today) {
  const { latest, next } = C.shelfBroadcastDates(show.episodes, today);
  if (readyEpisodes(show).length) return { group: 0, date: newestReady(show), label: "待看" };
  if (latest && show.episodes.some((e) => e.type === 0 && !e.watched && e.airdate === latest))
    return { group: 1, date: latest, label: "暂无" };
  if (next) return { group: 2, date: next, label: "下集" };
  return { group: 3, date: latest, label: "上次播出" };
}
const fieldsOf = (s) => ({
  status: s.status,
  rate: s.rate || 0,
  comment: s.comment || "",
  private: !!s.private,
});
AniLink.prototype.sync = function () {
  if (this.syncPromise) return this.syncPromise;
  this.syncPromise = (async () => {
    if (!this.state.settings.bgmToken) return;
    const failed = new Set();
    let failure = "";
    for (let pass = 0; pass < 5; pass++) {
      const jobs = this.state.queue.filter(job => !failed.has(job.showId));
      if (!jobs.length) break;
      for (const job of jobs) {
        if (this.disposed && !this.exitSyncRunning) return;
        if (failed.has(job.showId) || !this.state.queue.includes(job)) continue;
        const version = job.revision,
          snapshot = JSON.parse(JSON.stringify(job));
        const subject = this.state.shows.find((s) => s.id === job.showId);
        if (subject && job.kind === "collection")
          snapshot.payload = {
            rate: subject.rate || 0,
            comment: subject.comment || "",
            private: !!subject.private,
            type: subject.status,
            ...snapshot.payload,
          };
        try {
          await this.bgm().send(snapshot);
          const s = this.state.shows.find((s) => s.id === job.showId);
          if (job.revision === version)
            this.state.queue = this.state.queue.filter((x) => x !== job);
          if (s) s.lastSync = Date.now();
          if (s && job.kind === "collection") {
            s.syncBase = {
              ...(s.syncBase || {}),
              ...Object.fromEntries(
                Object.entries(snapshot.payload).map(([k, v]) => [
                  k === "type" ? "status" : k,
                  v,
                ]),
              ),
            };
          }
          this.state.lastPush = Date.now();
          this.state.syncError = failure;
        } catch (e) {
          if (job.revision !== version) continue;
          failed.add(job.showId);
          failure = e.message;
          job.attempts++;
          job.error = e.message;
          window.clearTimeout(this.pushRetryTimer);
          this.pushRetryTimer = window.setTimeout(
            () => {
              if (!this.disposed)
                this.background("重试推送", () => this.sync());
            },
            Math.min(300000, 15000 * 2 ** Math.min(job.attempts - 1, 5)),
          );
          this.pushRetryTimer.unref?.();
          this.register(() => window.clearTimeout(this.pushRetryTimer));
          this.state.syncError = e.message;
          await this.persist();
          continue;
        }
        await this.persist();
      }
    }
  })().finally(() => {
    this.syncPromise = null;
    if (!this.disposed) this.redraw();
  });
  return this.syncPromise;
};
AniLink.prototype.changeStatus = async function (s, status) {
  if (status === 0) return this.cancelWish(s);
  s.localRevision = (s.localRevision || 0) + 1;
  s.status = status;
  s.localChangedAt = Date.now();
  s.cancelRemotePending = false;
  C.queueJob(this.state, {
    key: `collection:${s.id}`,
    kind: "collection",
    showId: s.id,
    payload: { type: status },
  });
  await this.persist();
  this.redraw();
  this.background("Bangumi 推送", () => this.sync());
  if ([2, 4, 5].includes(status)) await this.pauseCompletedSubscription(s);
};
AniLink.prototype.pauseCompletedSubscription = async function (s) {
  if (s.status === 2) {
    if (this.retireCompletedFeed(s)) {
      await this.persist();
    }
    this.redraw();
    return;
  }
  if (s.subscription.enabled) {
    s.subscription.enabled = false;
    await this.persist();
    this.background(`订阅暂停 ${s.id}`, async () => {
      try {
        await this.updateSubscriptionRule(s, s.subscription);
        s.ruleError = "";
      } catch (e) {
        s.ruleError = e.message;
        C.record(this.state, "状态已保存；订阅暂停待重试：" + e.message);
      }
      await this.persist();
    });
  }
};
// Keep downloader cleanup separate from Bangumi jobs and media cleanup.
AniLink.prototype.retireCompletedFeed = function (s) {
  const sub = s.subscription;
  if (s.status !== 2 || !sub) return false;
  if (!sub.feed && !sub.enabled && !s.ruleError && !s.rssError) return false;
  if (sub.feed || sub.backendId || s.ruleError)
    s.pendingFeedRemoval = { backend: sub.backend, backendId: sub.backendId };
  Object.assign(sub, { enabled:false, feed:"", group:"" });
  for (const key of ["sourceGroup","profile","specialTitles","singleTitles","singleTargets","verifiedSubject","backendId"])
    delete sub[key];
  delete s.ruleError;
  delete s.rssError;
  return true;
};
AniLink.prototype.flushFeedRemoval = function (show) {
  const pending = show.pendingFeedRemoval;
  if (!pending || this.disposed) return;
  return this.background("清理完结订阅 " + show.id, async () => {
    if (show.pendingFeedRemoval !== pending || show.subscription.feed) return;
    try {
      if (pending.backendId && ["ani","ab"].includes(pending.backend)) {
        await this[pending.backend]().remove(pending.backendId);
        delete pending.backendId;
      }
      if (this.disposed || show.subscription.feed || show.pendingFeedRemoval !== pending) return;
      await this.qb().removeSubscription(show);
    } catch (error) {
      if (!/ERR_CONNECTION_REFUSED|ECONNREFUSED/.test(error.message))
        C.record(this.state, show.title + " · 完结订阅清理待重试：" + error.message);
      return;
    }
    if (show.pendingFeedRemoval === pending) delete show.pendingFeedRemoval;
    await this.persist();
  });
};
AniLink.prototype.retryFeedRemovals = function () {
  return Promise.all(this.state.shows.filter(s => s.pendingFeedRemoval || s.deferredWatched).map(async show => {
    if (show.pendingFeedRemoval) await this.flushFeedRemoval(show);
    const pending = show.deferredWatched;
    if (!pending || this.disposed || show.pendingFeedRemoval) return;
    if (show.status !== 2 || show.subscription.feed || this.state.settings.cleanupMode === "none") {
      delete show.deferredWatched;
      return;
    }
    const episodes = show.episodes.filter(e => e.watched && pending.ids.includes(e.id));
    await this.qb().call("app/version").then(() => {
      if (this.disposed || show.deferredWatched !== pending || show.subscription.feed || show.status !== 2) return;
      delete show.deferredWatched;
      this.queueWatchedCleanup(show, episodes, true, pending.hashes);
    }, () => {});
  }));
};
const pullLocalFirst = AniLink.prototype.pullAccount;
AniLink.prototype.pullAccount = async function () {
  if (this.importPolicy === "remote") return pullLocalFirst.call(this);
  if (!this.state.settings.bgmToken) throw Error("请先填写 Bangumi Token");
  if (this.state.settings.bgmConflictPolicy !== "remote") await this.sync();
  const bgm = this.bgm(),
    me = await bgm.call("/v0/me"),
    rows = await bgm.pages(
      `/v0/users/${encodeURIComponent(me.username)}/collections?subject_type=2`,
    );
  let added = 0;
  const conflicts = [];
  const hidden = new Set(this.state.hiddenShows || []);
  for (const row of rows) {
    const id = Number(row.subject_id);
    if (hidden.has(id)) continue;
    let s = this.state.shows.find((s) => s.id === id);
    const remote = {
      status: row.type,
      rate: row.rate || 0,
      comment: row.comment || "",
      private: !!row.private,
    };
    if (!s) {
      s = C.newShow({ ...row.subject, id }, []);
      Object.assign(s, remote, { lastSync: Date.now(), syncBase: remote });
      this.state.shows.push(s);
      added++;
    } else if (JSON.stringify(fieldsOf(s)) !== JSON.stringify(remote)) {
      s.remoteConflict = remote;
      if (this.state.settings.bgmConflictPolicy === "remote") {
        Object.assign(s, remote);
        this.state.queue = this.state.queue.filter((job) => job.showId !== s.id || job.kind !== "collection");
        s.remoteConflict = null;
        s.syncBase = remote;
      } else if (this.state.settings.bgmConflictPolicy === "local") {
        C.queueJob(this.state, { key: "collection:" + s.id, kind: "collection", showId: s.id, payload: { type: s.status, rate: s.rate, comment: s.comment, private: s.private } });
        s.remoteConflict = null;
      }
      conflicts.push(id);
    } else {
      s.remoteConflict = null;
      s.syncBase = remote;
    }
  }
  this.state.lastAccountSync = Date.now();
  this.state.accountSyncError = "";
  await this.persist();
  this.redraw();
  return added;
};
AniLink.prototype.resolveConflict = async function (s, remote) {
  if (remote) {
    Object.assign(s, s.remoteConflict);
    this.state.queue = this.state.queue.filter(
      (j) => j.showId !== s.id || j.kind !== "collection",
    );
    s.localRevision = (s.localRevision || 0) + 1;
  } else {
    const f = fieldsOf(s);
    C.queueJob(this.state, {
      key: `collection:${s.id}`,
      kind: "collection",
      showId: s.id,
      payload: {
        type: f.status,
        rate: f.rate,
        comment: f.comment,
        private: f.private,
      },
    });
  }
  s.remoteConflict = null;
  await this.persist();
  await this.sync();
  this.redraw();
};
AniLink.prototype.refreshMedia = async function () {
  const beforeReady = new Set(
    this.state.shows.flatMap((s) =>
      readyEpisodes(s).flatMap((e) =>
        e.files.map(mediaFileKey),
      ),
    ),
  );
  await this.syncDownloadFiles();
  const checked = await this.scanLocalVideos();
  for (const s of this.state.shows) {
    for (const e of s.episodes)
      for (const f of e.files || []) {
        if (f.progress !== 1 || f.remotePath) continue;
        try {
          const stat = await (checked?.get(C.mediaPathKey(f.path)) || fs.stat(f.path));
          f.localExists = !!stat?.isFile() && (!f.size || stat.size === f.size) && (!f.localIdentity || f.localIdentity === C.localMediaIdentity(stat));
          if (!f.completedAt) f.completedAt = Date.now();
        } catch {
          f.localExists = false;
        }
      }
  }
  if (this.state.settings.downloadNotifications !== false)
    for (const s of this.state.shows) {
      const fresh = readyEpisodes(s).filter((e) =>
        e.files.some(
          (f) =>
            f.progress === 1 &&
            f.localExists === true &&
            !beforeReady.has(mediaFileKey(f)),
        ),
      );
      s.notifiedDownloads ||= [];
      const unseen = fresh.filter(
        (f) => !s.notifiedDownloads.includes(String(f.id)),
      );
      if (unseen.length) new Notice(`${s.title}：${unseen.length} 集已下载`);
      s.notifiedDownloads = [
        ...new Set([...s.notifiedDownloads, ...fresh.map((f) => String(f.id))]),
      ].slice(-1000);
    }
};
const removeLocal = AniLink.prototype.removeShow;
AniLink.prototype.removeShow = function (s) {
  const confirm = this.confirm;
  this.confirm = (title, text, fn) =>
    confirm.call(this, title, text, async () => {
      this.state.hiddenShows = [
        ...new Set([...(this.state.hiddenShows || []), s.id]),
      ];
      await fn();
    });
  try {
    return removeLocal.call(this, s);
  } finally {
    this.confirm = confirm;
  }
};
const cardControl = Dashboard.prototype.renderCards;
Dashboard.prototype.renderCards = function (cards) {
  const original = this.p.state.shows,
    mode = this.sortMode || this.p.state.settings.shelfSort || "ready";
  const dates = new Map();
  const today = C.japanBroadcastDate();
  if (mode === "ready") {
    for (const show of original) dates.set(show, shelfUpdate(show, today));
  }
  const compareUpdates = (a, b) => {
    const left = dates.get(a), right = dates.get(b);
    return left.group - right.group ||
      (left.group === 0 ? Number(right.date) - Number(left.date)
        : left.group === 1 || left.group === 2 ? String(left.date).localeCompare(String(right.date))
        : String(right.date).localeCompare(String(left.date))) ||
      a.title.localeCompare(b.title, "zh-CN");
  };
  const compare = (a, b) =>
    mode === "title"
      ? a.title.localeCompare(b.title, "zh-CN")
      : mode === "progress"
        ? b.episodes.filter((e) => e.watched).length -
          a.episodes.filter((e) => e.watched).length
        : mode === "added"
          ? (b.addedAt || b.id) - (a.addedAt || a.id)
          : compareUpdates(a, b);
  this.p.state.shows = [...original].sort(compare);
  try {
    cardControl.call(this, cards);
  } finally {
    this.p.state.shows = original;
  }
  for (const card of cards.querySelectorAll(".al-card")) {
    const s = original.find((s) => s.id === Number(card.dataset.showId));
    if (!s) continue;
    const badge = card.querySelector(".al-unwatched-badge");
    if (badge) badge.textContent = `${readyEpisodes(s).length} 集待看`;
  }
};
Dashboard.prototype.applyShelfControls = function () {
  const root = this.contentEl,
    s = this.p.state.settings;
  root.dataset.columns = s.shelfColumns || "auto";
  root.dataset.density = s.cardDensity || "comfortable";
  root.classList.toggle("al-hide-original", s.showOriginalName === false);
  root.querySelector(".al-services")?.remove();
  const shelf = root.querySelector(".al-shelf");
  if (shelf) {
    const tools = shelf.createDiv("al-shelf-tools");
    shelf.insertBefore(tools, shelf.firstChild);
    const input = shelf.querySelector(".al-search");
    if (input) tools.appendChild(input);
    const sort = tools.createEl("select", {
      attr: { "aria-label": "书架排序" },
    });
    for (const [k, v] of Object.entries({
      ready: "最近更新",
      title: "名称",
      progress: "进度",
      added: "最近加入",
    }))
      sort.createEl("option", { value: k, text: v });
    sort.value = this.sortMode || s.shelfSort || "ready";
    sort.onchange = () => {
      this.sortMode = sort.value;
      this.renderCards(shelf.querySelector(".al-cards"));
    };
  }
  const footer = root.querySelector(".al-footer");
  if (footer) {
    footer.empty();
    const p = this.p,
      failed = p.state.queue.filter((j) => j.error).length;
    footer.createSpan({
      text:
        p.accountProgress || p.backgroundTasks?.size
          ? "后台更新中"
          : failed
            ? `${failed} 项推送失败`
            : p.state.queue.length
              ? `${p.state.queue.length} 项待同步`
              : "本地已保存",
      cls: failed ? "al-error" : "",
    });
    footer.createSpan({
      text: `Bangumi ${p.state.lastPush ? "已推送 " + time(p.state.lastPush, p.state.settings.dateFormat) : "待推送"}`,
    });
    button(footer, "同步详情", () => p.syncModal(), "al-link");
  }
};
AniLink.prototype.configureDownloadSchedule = async function () {
  this.state.schedulePending = this.state.settings.downloadMode !== "off";
  await this.persist();
  if (this.state.schedulePending)
    new Notice("调度参数已保存；请按安装文档配置独立调度器");
};
