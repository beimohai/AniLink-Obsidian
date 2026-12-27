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
const {
  Plugin,
  ItemView,
  Modal,
  Notice,
  requestUrl,
  Setting,
  PluginSettingTab,
  Platform,
  addIcon,
  setIcon,
} = /** @type {typeof import("obsidian")} */ (require("obsidian"));
/** @type {AniLinkDesktop.Electron} */
let desktop;
/** @type {AniLinkDesktop.Electron['shell']} */
let shell;
/** @type {typeof import('node:fs/promises')} */
let fs;
/** @type {typeof import('node:path')} */
let path;
/** @type {typeof import('node:child_process').execFile} */
let execFile;
/** @type {typeof import('node:child_process').spawn} */
let spawn;
/** @type {typeof import('node:fs')} */
let fsSync;
/** @type {typeof import('node:os')} */
let os;
/** @type {typeof import('node:crypto')} */
let crypto;
if (Platform.isDesktop) {
  desktop = /** @type {AniLinkDesktop.Electron} */ (require("electron"));
  ({ shell } = desktop);
  fs = /** @type {typeof import("node:fs/promises")} */ (require("fs/promises"));
  path = /** @type {typeof import("node:path")} */ (require("path"));
  ({ execFile, spawn } = /** @type {typeof import("node:child_process")} */ (require("child_process")));
  fsSync = /** @type {typeof import("node:fs")} */ (require("fs"));
  os = /** @type {typeof import("node:os")} */ (require("os"));
  crypto = /** @type {typeof import("node:crypto")} */ (require("crypto"));
}
const C = /** @type {typeof import("./core")} */ (require("./core"));
const VIEW = "anilink-dashboard";
let fieldCounter = 0;
/** @param {unknown} message */
function isConnectionFailure(message) {
  return /connection_error|err_connection|err_connection_refused|econnrefused|connection refused|net::err_/i.test(
    String(message || ""),
  );
}
/** @param {HTMLElement} el @param {string} text @param {() => unknown} fn @param {string} cls */
function button(el, text, fn, cls = "") {
  const b = el.createEl("button", { text, cls });
  b.onclick = () => fn();
  return b;
}
/** @param {HTMLElement} el @param {string} label @param {unknown} value @param {string} type */
function field(el, label, value = "", type = "text") {
  const wrap = el.createDiv("al-field"),
    id = "al-field-" + ++fieldCounter;
  wrap.createEl("label", { text: label, attr: { for: id } });
  const input = wrap.createEl(type === "textarea" ? "textarea" : "input", {
    attr: { id },
  });
  if (type !== "textarea") input.type = type;
  else wrap.addClass("al-textarea-field");
  input.value = String(value ?? "");
  return input;
}
/** @param {HTMLElement} el @param {string} label @param {unknown} value @param {Record<string, string>} options */
function select(el, label, value, options) {
  const wrap = el.createDiv("al-field"),
    id = "al-field-" + ++fieldCounter;
  wrap.createEl("label", { text: label, attr: { for: id } });
  const s = wrap.createEl("select", { attr: { id } });
  for (const [v, text] of Object.entries(options))
    s.createEl("option", { value: v, text });
  s.value = String(value);
  return s;
}
/** @param {HTMLElement} el @param {string} text @param {string} url */
function link(el, text, url) {
  button(
    el,
    text,
    () => {
      try {
        const u = new URL(url);
        if (!["http:", "https:"].includes(u.protocol)) throw Error();
        shell.openExternal(u.href);
      } catch {
        new Notice("链接地址无效");
      }
    },
    "al-link",
  );
}
/** @param {number | string | Date} t */
function time(t, format) {
  const date = C.formatDate(t, format);
  return date ? date + " " + new Date(t).toLocaleTimeString("zh-CN", { hour12: false }) : "尚未同步";
}
/** @param {AniLinkData.Show} show */
function allFiles(show) {
  return [
    ...show.episodes.flatMap((e) => e.files || []),
    ...(show.unmatched || []),
  ];
}
function mediaFileKey(file) {
  if (file.remotePath) return "remote:" + (file.remoteStore || "") + ":" + C.remoteMediaPath(file.remotePath);
  if (file.hash) return "torrent:" + file.hash.toLowerCase() + ":" + file.index;
  return "local:" + C.mediaPathKey(file.path);
}
class Panel extends Modal {
  /** @param {AniLink} p @param {string} title @param {(el: HTMLElement, panel: Panel) => unknown} render */
  constructor(p, title, render) {
    super(p.app);
    this.p = p;
    this.title = title;
    this.draw = render;
  }
  onOpen() {
    this.p.panels ??= new Set();
    this.p.panels.add(this);
    this.modalEl.addClass("al-modal");
    this.contentEl.createEl("h2", { text: this.title });
    this.draw(this.contentEl, this);
  }
  onClose() {
    this.p.panels?.delete(this);
    this.contentEl.empty();
  }
}
class Dashboard extends ItemView {
  /** @param {import("obsidian").WorkspaceLeaf} leaf @param {AniLink} p */
  constructor(leaf, p) {
    super(leaf);
    this.p = p;
    this.filter = "watch";
    this.query = "";
    this.tab = "episodes";
    this.selected = null;
    this.selectFirstShow = !!p.state.settings.openFirstShow;
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return "AniLink";
  }
  getIcon() {
    return "tv";
  }
  async onOpen() {
    this.render();
  }
  render() {
    const scroll = this.contentEl.querySelector(".al-cards")?.scrollTop || 0;
    this.applyShelfDefaults();
    this.contentEl.dataset.columns = this.p.state.settings.shelfColumns || "auto";
    this.renderWithScroll();
    this.bindDashboardActions();
    this.applyShelfControls();
    this.renderQuarterControls();
    this.tidyDashboard();
    this.alignDashboard(scroll);
    this.bindRefreshAction();
    this.bindShelfDefaults();
    this.fitInformation();
    this.bindConnections();
    this.orderToolbar();
    this.adaptDashboard();
    this.hideLegacySettings();
  }
  renderBase() {
    const p = this.p,
      root = this.contentEl;
    root.querySelector(":scope > .al-top")?.remove();
    root.querySelector(":scope > .al-footer")?.remove();
    root.addClass("al-root");
    const top = root.createDiv("al-top");
    root.prepend(top);
    const brand = top.createDiv();
    brand.createEl("h1", { text: "AniLink" });
    const actions = top.createDiv("al-actions");
    button(actions, "＋ 添加番剧", () => p.searchModal(), "mod-cta");
    button(actions, "刷新整个插件", () => p.run(() => p.refresh(true)));
    button(actions, `任务 ${p.state.queue.length}`, () => p.jobs());
    button(actions, "设置", () => p.settingsModal());
    button(actions, "RSS 订阅", () => p.subscriptionsManager());
    button(actions, "打开下载器", () => p.run(() => p.openDownloader()));

    const layout =
        root.querySelector(":scope > .al-layout") ||
        root.createDiv("al-layout"),
      nav =
        layout.querySelector(":scope > .al-nav") || layout.createDiv("al-nav");
    nav.empty();
    const filters = {
      watch: "在看",
      ready: "待看",
      wish: "想看",
      done: "看过",
      paused: "搁置",
      all: "全部番剧",
    };
    for (const [key, label] of Object.entries(filters))
      button(
        nav,
        label,
        () => {
          this.filter = key;
          this.render();
        },
        this.filter === key ? "al-active" : "",
      );
    nav.createEl("p", {
      text: "订阅由 qBittorrent 持续运行；关闭 Obsidian 不会停止下载。",
      cls: "al-muted",
    });
    const shelf =
      layout.querySelector(":scope > .al-shelf") ||
      layout.createDiv("al-shelf");
    shelf.empty();
    const search = shelf.createEl("input", {
      type: "search",
      placeholder: "搜索番剧",
      cls: "al-search",
    });
    search.value = this.query;
    search.oninput = () => {
      this.query = search.value;
      this.renderCards(cards);
    };
    const cards = shelf.createDiv("al-cards");
    this.renderCards(cards);
    if (this.selectFirstShow) {
      this.selectFirstShow = false;
      this.selected = Number(cards.querySelector("[data-show-id]")?.dataset.showId) || null;
      this.renderCards(cards);
    }
    const detail =
      layout.querySelector(":scope > .al-detail") ||
      layout.createDiv("al-detail");
    const show = p.state.shows.find((s) => s.id === this.selected && !(p.state.hiddenShows || []).includes(s.id));
    if (show) this.renderDetail(detail, show);
    else {
      detail.empty();
      detail.createEl("h2", { text: "下一集，等你来看" });
      detail.createEl("p", {
        text: "收藏期待的新番，接住每一次更新",
        cls: "al-muted",
      });
      button(detail, "搜索番剧", () => p.searchModal(), "mod-cta");
    }
    const footer = root.createDiv("al-footer");
    footer.createEl("span", {
      text: p.state.events[0]
        ? `${time(p.state.events[0].at, p.state.settings.dateFormat)} · ${p.state.events[0].message}`
        : "还没有任务。先添加一部想看的番剧。",
    });
  }
  renderCards(cards) {
    const top = cards.scrollTop;
    cards.onscroll = null;
    cards.empty();
    const list = this.p.state.shows.filter((s) => {
      const ready = s.episodes.some(
        (e) =>
          !e.watched &&
          e.files?.some((f) => f.progress === 1 && f.localExists !== false),
      );
      return (
        (this.filter === "all" ||
          (this.filter === "watch" && s.status === 3) ||
          (this.filter === "ready" && ready) ||
          (this.filter === "wish" && s.status === 1) ||
          (this.filter === "done" && s.status === 2) ||
          (this.filter === "paused" && [4, 5].includes(s.status))) &&
        `${s.title} ${s.name}`.toLowerCase().includes(this.query.toLowerCase())
      );
    });
    if (!list.length)
      cards.createEl("p", {
        text: "这里还没有番剧。",
        cls: "al-empty",
      });
    const virtual = !Platform.isMobile && list.length > 60 && cards.clientHeight > 0;
    cards.classList.toggle("al-virtual", virtual);
    let start = 0, end = list.length, remaining = 0;
    const spacer = height => {
      if (height > 0) cards.createDiv("al-card-space").style.setProperty("height", height + "px");
    };
    if (virtual) {
      const win = cards.ownerDocument.defaultView;
      const css = win.getComputedStyle(cards);
      const columns = css.gridTemplateColumns.split(" ").length;
      const gap = parseFloat(css.rowGap) || 0;
      const stride = (parseFloat(css.getPropertyValue("--al-row-height")) || 141) + gap;
      const rows = Math.ceil(list.length / columns);
      const visible = Math.ceil(cards.clientHeight / stride) + 1;
      const first = scroll => Math.max(0, Math.min(rows-visible, Math.floor(scroll/stride)));
      const page = scroll => Math.floor(first(scroll)/6);
      const current = page(top);
      const from = Math.max(0,current*6-6);
      const until = Math.min(rows,current*6+visible+12);
      start = from*columns;
      end = until*columns;
      spacer(from*stride-gap);
      remaining = (rows-until)*stride-gap;
      let scheduled = false;
      cards.onscroll = () => {
        if (scheduled || current === page(cards.scrollTop)) return;
        scheduled = true;
        const handler = cards.onscroll;
        win.requestAnimationFrame(() => {
          scheduled = false;
          if (cards.isConnected && cards.onscroll === handler && current !== page(cards.scrollTop))
            this.renderCards(cards);
        });
      };
    }
    const today = C.japanBroadcastDate();
    this.contentEl.classList.toggle("al-hide-original", this.p.state.settings.showOriginalName === false);
    for (const s of list.slice(start,end)) {
      const card = cards.createEl("button", {
        cls: "al-card" + (this.selected === s.id ? " al-selected" : ""),
      });
      card.dataset.showId = String(s.id);
      card.onclick = () => {
        this.selected = s.id;
        // On narrow screens the shelf and detail act as a master/detail pair.
        // CSS decides when this state becomes visible, so desktop behavior is
        // unchanged while a selected show opens its own mobile page.
        this.mobilePane = "detail";
        this.render();
      };
      if (s.cover) {
        const img = card.createEl("img", {
          attr: {
            src: s.cover,
            loading: "lazy",
            referrerpolicy: "no-referrer",
          },
        });
        img.onerror = async () => {
          img.onerror = null;
          try {
            const cached = await this.p.loadCoverImage(s.cover);
            if (img.isConnected) img.src = cached;
          } catch (error) {
            if (!img.isConnected) return;
            const placeholder = card.createDiv({ text: "番", cls: "al-cover-placeholder" });
            img.replaceWith(placeholder);
            C.record(this.p.state, `${s.title} · 封面加载失败：${error.message}`);
          }
        };
      } else card.createDiv({ text: "番", cls: "al-cover-placeholder" });
      const show = s;
      const meta = card.createDiv();
      const episodes = show.episodes.filter((e) => e.type === 0);
      const watched = episodes.filter((e) => e.watched).length;
      const update = shelfUpdate(show, today);
      const date = C.formatDate(update.date, this.p.state.settings.dateFormat);
      const dateLabel = date ? date + " " + update.label : "";
      meta.createEl("strong", { text: show.title });
      if (this.p.state.settings.showOriginalName !== false && show.name && show.name !== show.title)
        meta.createEl("p", { text: show.name, cls: "al-original-name" });
      const summary = meta.createEl("p", {
        text: `${C.STATUS[show.status]} · ${watched}/${show.total || episodes.length || "待定"}集`,
        cls: "al-card-summary",
      });
      if (dateLabel)
        summary.createSpan({
          text: " · " + dateLabel,
          cls: "al-update-date",
        });
      meta.createEl("p", {
        text: show.subscription.feed
          ? show.subscription.enabled
            ? "订阅中"
            : "已暂停"
          : "未订阅",
        cls: "al-subscription-caption",
      });
      meta.createEl("progress", {
        attr: {
          value: String(watched),
          max: String(show.total || episodes.length || 1),
          "aria-label": "观看进度",
        },
      });
      const ready = readyEpisodes(show);
      const hasMain = ready.some((episode) => episode.type === 0);
      if (hasMain) card.createSpan({ text: String(ready.length) + " 集待看", cls: "al-unwatched-badge" });
      card.toggleClass("al-has-unwatched", hasMain);
    }
    spacer(remaining);
    if (virtual) cards.scrollTop = top;
  }
  /** @param {HTMLElement} el @param {AniLinkData.Show} s */
  renderBaseDetail(el, s) {
    const p = this.p;
    const head = el.createDiv("al-detail-head");
    const titleBlock = head.createDiv("al-title-block");
    titleBlock.createEl("h2", { text: s.title });
    if (s.name && s.name !== s.title)
      titleBlock.createEl("p", { text: s.name, cls: "al-muted" });
    const links = head.createDiv("al-actions");
    button(links, "Bangumi", () =>
      p.openWebsite(`https://bgm.tv/subject/${s.id}`),
    );
    button(links, "番库", () => p.run(() => p.openFanku(s)));
    button(links, "移出书架", () => p.removeShow(s));
    if (s.status === 1) button(links, "取消想看", () => p.cancelWish(s));
    if (s.cancelRemotePending) {
      links.createEl("span", {
        text: "Bangumi 取消收藏待确认",
        cls: "al-muted",
      });
      link(links, "去 Bangumi 取消", "https://bgm.tv/subject/" + s.id);
    }
    const states = head.createDiv("al-status-buttons");
    for (const n of [1, 3, 2, 4, 5]) {
      const b = button(
        states,
        C.STATUS[n],
        () => p.run(() => p.changeStatus(s, n)),
        s.status === n ? "al-active" : "",
      );
      b.setAttribute("aria-pressed", String(s.status === n));
    }
    const tabs = el.createDiv("al-tabs");
    for (const [key, label] of Object.entries({
      episodes: "集数",

      danmaku: "弹幕",
      review: "评价",
    }))
      button(
        tabs,
        label,
        () => {
          this.tab = key;
          this.render();
        },
        this.tab === key ? "al-active" : "",
      );
    const body = el.createDiv("al-tab-body");
    if (this.tab === "episodes") {
      // Episode content is rendered by the dedicated progress panel.
    } else if (this.tab === "subscription") {
      const sub = s.subscription;
      body.createEl("h3", {
        text: sub.feed ? (sub.enabled ? "订阅中" : "已暂停") : "未订阅",
      });
      body.createEl("p", {
        text: sub.feed ? "" : "尚未选择字幕组",
        cls: "al-muted",
      });
      body.createEl("p", {
        text: sub.feed ? sub.sourceGroup || sub.group || "已订阅" : "",
      });
      if (sub.feed) {
        const tags = body.createDiv("al-version-tags");
        for (const value of [
          sub.profile?.quality || sub.quality,
          sub.profile?.language || sub.language,
          sub.profile?.codec,
          sub.profile?.subtitle,
        ].filter((v) => v && v !== "未标注"))
          tags.createSpan({ text: value });
      }
      button(body, sub.feed ? "更换字幕组" : "选择字幕组", () => p.subscriptionModal(s), "mod-cta");
      if (sub.feed) {
        button(body, sub.enabled ? "暂停" : "恢复", () =>
          p.toggleSubscription(s),
        );
        button(body, "移除", () =>
          p.confirm(
            "移除自动订阅？",
            "将移除这部番剧的 RSS 和规则，保留已下载文件、观看与评价记录。",
            () => p.removeSubscriptionWithFeedback(s),
          ),
        );
        button(body, "自定义 RSS", () => p.customRssModal(s));
      }
    } else if (this.tab === "danmaku") {
      body.createEl("h3", { text: "B站弹幕" });
      body.createEl("p", {
        text: "解析 B站整季 / BV 分P链接后确认集数对应。弹幕保存为视频旁的同名 XML，弹弹play可自动读取。已有 XML 不会被覆盖。",
        cls: "al-muted",
      });
      button(body, "批量关联 B站弹幕", () => p.danmakuModal(s), "mod-cta");
      for (const e of s.episodes.filter((e) => e.danmaku))
        body.createEl("p", {
          text: `第 ${e.sort} 集 · CID ${e.danmaku.cid} · 偏移 ${e.danmaku.offset || 0} 秒${e.danmaku.saved ? " · 已保存" : ""}`,
        });
    } else {
      this.reviewDrafts = this.reviewDrafts || {};
      const draft = this.reviewDrafts[s.id] || {
        rate: s.rate,
        comment: s.comment,
        private: s.private,
      };
      const reviewOptions = body.createDiv("al-review-options");
      const rate = select(reviewOptions, "评分", draft.rate, {
        0: "未评分",
        ...Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [i + 1, `${i + 1} 分`]),
        ),
      });
      const comment = field(body, "短评", draft.comment, "textarea");
      const privacy = select(reviewOptions, "可见性", draft.private ? "1" : "0", {
        0: "公开",
        1: "私密",
      });
      const keepDraft = () => {
        this.reviewDrafts[s.id] = {
          rate: Number(rate.value),
          comment: comment.value,
          private: privacy.value === "1",
        };
      };
      rate.onchange = keepDraft;
      comment.oninput = keepDraft;
      privacy.onchange = keepDraft;
      button(
        body,
        "保存并同步评价",
        () =>
          p.run(async () => {
            if (s.status === 0) throw Error("请先选择追番状态，再同步评价");
            s.localRevision = (s.localRevision || 0) + 1;
            s.rate = Number(rate.value);
            s.comment = comment.value;
            s.private = privacy.value === "1";
            delete this.reviewDrafts[s.id];
            if (!s.demo)
              C.queueJob(p.state, {
                key: `collection:${s.id}`,
                kind: "collection",
                showId: s.id,
                payload: {
                  rate: s.rate,
                  comment: s.comment,
                  private: s.private,
                  type: s.status,
                },
              });
            await p.persist();
            p.background("Bangumi 推送", () => p.sync());
          }),
        "mod-cta",
      );
      body.createEl("p", {
        text: `最近成功同步：${time(s.lastSync, this.p.state.settings.dateFormat)}`,
        cls: "al-muted",
      });
      button(body, "打开番库", () => p.fankuModal(s));
    }
  }
}
class AniLink extends Plugin {
  async onload() {
    const saved = /** @type {Partial<AniLinkData.State> | null} */ (await this.loadData());
    /** @type {AniLinkData.State} */
    this.state = {
      ...C.defaults(),
      ...saved,
      settings: { ...C.defaults().settings, ...saved?.settings, rssRefreshMinutes: saved?.settings?.rssRefreshMinutes ?? Math.max(1, (Number(saved?.settings?.pollSeconds) || 60) / 60) },
    };
    C.migrateBiliUploaders(this.state.settings);
    this.health = {};
    this.busy = false;
    this.saveChain = Promise.resolve();
    this.http = new C.Http(requestUrl);
    this.registerView(VIEW, (leaf) => new Dashboard(leaf, this));
    addIcon("anilink-logo", ANI_ICON_BODY);
    this.addRibbonIcon("tv", "打开 AniLink", () => this.open());
    this.addCommand({
      id: "open",
      name: "打开追番中心",
      callback: () => this.open(),
    });
    this.addCommand({
      id: "refresh",
      name: "刷新下载与待同步任务",
      callback: () => this.refreshAndReopen(),
    });
    // Commands deliberately define no `hotkeys`: Obsidian exposes them in its
    // native shortcut editor, while users keep full control over assignments.
    this.addCommand({
      id: "open-settings",
      name: "打开插件设置",
      callback: () => {
        this.app.setting.open();
        this.app.setting.openTabById(this.manifest.id);
      },
    });
    this.addCommand({
      id: "open-next-episode",
      name: "播放当前番剧的下一集",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(Dashboard);
        const show = this.state.shows.find((s) => s.id === view?.selected);
        const episode = show?.episodes.find(
          (e) => !e.watched && e.files?.some((f) => f.progress === 1 && f.localExists !== false),
        );
        if (!show || !episode) return false;
        if (!checking) this.run(() => this.play(show, episode, episode.files.find((f) => f.progress === 1 && f.localExists !== false)));
        return true;
      },
    });
    this.addCommand({
      id: "mark-next-episode-watched",
      name: "标记当前番剧的下一集已看",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(Dashboard);
        const show = this.state.shows.find((s) => s.id === view?.selected);
        const episode = show?.episodes.find((e) => e.type === 0 && !e.watched);
        if (!show || !episode) return false;
        if (!checking) this.run(() => this.markWatched(show, episode, true));
        return true;
      },
    });
    this.addSettingTab(new Connections(this.app, this));
    this.registerInterval(
      window.setInterval(() => {
        if (
          this.state.settings.autoRefresh !== false &&
          Date.now() - (this.lastPoll || 0) >=
            Math.max(1, Number(this.state.settings.rssRefreshMinutes) || 1) * 60000
        )
          this.run(async () => {
            const online = await this.qb().call("app/version").then(() => true, () => false);
            if (online) await this.refreshRssSubscriptions();
            await this.refresh(false);
          }, true);
      }, 10000),
    );
  }
  async open() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    for (const { view } of this.app.workspace.getLeavesOfType(VIEW)) {
      if (typeof view.render !== "function") continue;
      view.filter = "watch";
      view.render();
    }
  }
  async refreshAndReopen() {
    return this.run(async () => {
      await this.refresh(true);
      const leaves = this.app.workspace.getLeavesOfType(VIEW);
      this.redraw();
      if (!leaves.length) await this.open();
    });
  }
  redraw() {
    for (const l of this.app.workspace.getLeavesOfType(VIEW)) {
      if (!l.view?.contentEl || typeof l.view.render !== "function") continue;
      const active = l.view.contentEl.ownerDocument?.activeElement;
      if (
        active &&
        l.view.contentEl.contains(active) &&
        active.matches("input,textarea,select")
      )
        continue;
      l.view.render();
    }
  }
  persist() {
    const data = JSON.parse(JSON.stringify(this.state));
    this.saveChain = this.saveChain
      .catch(() => {})
      .then(() => this.saveData(data));
    return this.saveChain;
  }
  qb() {
    const settings = this.state.settings;
    const identity = JSON.stringify([settings.qbUrl, settings.qbUser, settings.qbPassword]);
    if (!this.qbClient || this.qbIdentity !== identity) {
      this.qbClient = new C.QBittorrent(this.http, settings);
      this.qbIdentity = identity;
    }
    return this.qbClient;
  }
  bgm() {
    return new C.Bangumi(this.http, this.state.settings.bgmToken, this.state.settings.bgmMirror && this.state.settings.bgmMirrorApi !== false ? "https://api.bgm.lat" : "https://api.bgm.tv");
  }
  confirm(title, text, fn) {
    new Panel(this, title, (el, m) => {
      el.createEl("p", { text });
      const a = el.createDiv("al-actions");
      button(a, "取消", () => m.close());
      button(
        a,
        "确认",
        () => {
          m.close();
          fn();
        },
        "mod-warning",
      );
    }).open();
  }
  async refreshAccount() {
    this.lastPoll = Date.now();
    await this.sync();
  }
  async markWatched(s, e, value) {
    s.localRevision = (s.localRevision || 0) + 1;
    e.watched = value;
    if (!s.demo) {
      if (
        !this.state.queue.some((j) => j.key === `collection:${s.id}`) &&
        !s.lastSync
      )
        C.queueJob(this.state, {
          key: `collection:${s.id}`,
          kind: "collection",
          showId: s.id,
          payload: { type: s.status },
        });
      C.queueJob(this.state, {
        key: `episode:${e.id}`,
        kind: "episode",
        showId: s.id,
        episodeId: e.id,
        payload: { type: value ? 2 : 0 },
      });
    }
    C.record(
      this.state,
      `${s.title} 第 ${e.sort} 集${value ? "已看" : "设为未看"}`,
    );
    await this.persist();
    await this.sync();
  }
  customRssModal(s) {
    if (s.demo) {
      new Notice("演练模式不创建真实订阅");
      return;
    }
    new Panel(this, "自定义 RSS", (el, m) => {
      m.modalEl.addClass("al-custom-rss");
      const form = el.createDiv("al-rss-form");
      const actions = el.createDiv("al-actions al-form-footer");
      const sub = s.subscription;
      const feed = field(form, "RSS 地址", sub.feed);
      const keyword = { value: sub.keyword || "" };
      const group = { value: sub.group || "" };
      const quality = { value: sub.quality || "" };
      const language = { value: sub.language || "" };
      const exclude = { value: sub.exclude || "" };
      const range = form.createDiv("al-two");
      const start = field(range, "起始集", sub.start, "number"),
        end = field(range, "结束集", sub.end, "number");
      const folder = field(
        form,
        "下载目录",
        sub.savePath || this.state.settings.downloadRoot,
      );
      const enabled = select(form, "下载", "1", {
        0: "仅保存配置，不下载",
        1: "自动下载",
      });
      enabled.value = sub.enabled ? "1" : "0";
      const paused = select(form, "添加下载任务后", sub.addPaused ? "1" : "0", { 0: "立即开始", 1: "暂停等待手动开始" });
      const ignoreDays = field(form, "同集重复下载间隔（天）", sub.ignoreDays || 0, "number");
      const revisions = select(form, "资源更新策略", sub.revisionPolicy || "default", { default: "跟随全局设置", standard: "按当前订阅规则", latest: "仅下载当前最新版本", upgrade: "未看集自动更新，已看集保留" });
      const result = form.createDiv("al-results");
      const read = () => ({
        customized: true,
        profile: sub.profile,
        specialTitles: feed.value.trim() === sub.feed ? sub.specialTitles : undefined,
        verifiedSubject: feed.value.trim() === sub.feed ? sub.verifiedSubject : undefined,
        singleTargets: feed.value.trim() === sub.feed ? sub.singleTargets : undefined,
        singleTitles: feed.value.trim() === sub.feed ? sub.singleTitles : undefined,
        addPaused: paused.value === "1",
        ignoreDays: Math.max(0, Number(ignoreDays.value) || 0),
        revisionPolicy: revisions.value === "default" ? undefined : revisions.value,
        feed: feed.value.trim(),
        keyword: keyword.value.trim(),
        group: group.value.trim(),
        quality: quality.value.trim(),
        language: language.value.trim(),
        exclude: exclude.value.trim(),
        start: Number(start.value),
        end: Number(end.value),
        savePath: folder.value.trim(),
        enabled: enabled.value === "1",
      });
      button(actions, "检查匹配", () =>
        this.runSubscriptionAction(s, "检查 RSS 匹配", async () => {
          const draft = read();
          C.buildRule(s, draft);
          result.empty();
          result.createEl("p", {
            text: "正在刷新 RSS，首次获取可能需要稍等后再次预览…",
          });
          await this.ensureDownloader({ allowStart: true });
          const rows = await this.qb().articles(s, draft);
          result.empty();
          if (!rows.length)
            result.createEl("p", { text: "RSS 暂无条目，请稍后再次预览。" });
          for (const a of rows.slice(0, 50))
            result.createEl("p", {
              text: `${C.previewMatch(a.title, draft) ? "✓" : "—"} ${a.title}`,
            });
          return `RSS 检查完成，共读取 ${rows.length} 个条目`;
        }),
      );
      button(
        actions,
        "保存订阅",
        () =>
          this.runSubscriptionAction(s, "保存订阅", async () => {
            const draft = read();
            draft.customized = true;
            C.buildRule(s, draft);
            await this.installSubscription(s, draft);
            s.subscription = draft;
            C.record(
              this.state,
              `${s.title}：订阅已${draft.enabled ? "启用" : "保存"}`,
            );
            await this.persist();
            m.close();
            return draft.enabled ? "RSS 订阅已启用" : "RSS 订阅已暂存";
          }),
        "mod-cta",
      );
    }).open();
  }
  pickFile(s, e, files) {
    if (files.length === 1) this.run(() => this.play(s, e, files[0]));
    else
      new Panel(this, "选择播放版本", (el, m) => {
        for (const f of files)
          button(el, f.name, () => {
            m.close();
            this.run(() => this.play(s, e, f));
          });
      }).open();
  }
  localPlayerName() {
    const name = String(this.state.settings.playerExe || "").split(/[\\/]/).pop().replace(/\.(exe|app)$/i, "");
    if (/^dandanplay/i.test(name)) return "弹弹play";
    if (/^potplayer/i.test(name)) return "PotPlayer";
    if (/^vlc$/i.test(name)) return "VLC";
    if (/^mpv$/i.test(name)) return "mpv";
    return name || "播放器";
  }
  async play(s, e, f, showOpenedNotice = true, danmakuPath) {
    if (s.demo) {
      new Notice("这是演练文件，不会启动真实播放器");
      return;
    }
    await fs.access(f.path);
    const exe = this.state.settings.playerExe;
    if (!exe || !path.isAbsolute(exe))
      throw Error("请先在连接设置中填写播放器可执行文件的绝对路径");
    await fs.access(exe);
    const files = [];
    if (process.platform === "win32" && this.localPlayerName() === "弹弹play") {

      if (danmakuPath) files.push(danmakuPath);
      try {
        const subtitle = await this.preferredDandanSubtitle(f.path, exe);
        if (subtitle) files.push(subtitle);
      } catch (error) { C.record(this.state, "自动选择字幕失败：" + error.message); }
    }
    const launch = C.playerLaunch(exe, process.platform, f.path, files);
    await new Promise((resolve, reject) => {
      const child = spawn(launch.command, launch.args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
    C.record(this.state, `已交给${this.localPlayerName()}：${s.title} 第 ${e.sort} 集`);
    await this.persist();
    if (showOpenedNotice) this.notify("playback", "已打开" + this.localPlayerName());
  }
  async mappingModal(s) {
    const settings = this.state.settings;
    if (settings.remoteEnabled) {
      try { await this.scanRemoteVideos(); }
      catch (error) { new Notice("读取远程视频失败：" + error.message); return; }
    }
    new Panel(this, "手动绑定未识别文件", (el, m) => {
      const choices = {
        "": "暂不绑定",
        ...Object.fromEntries(
          s.episodes.map((e) => [
            e.id,
            `${e.type === 0 ? "正片" : "特别篇"} ${e.ep || e.sort} · ${e.title}`,
          ]),
        ),
      };
      m.modalEl.addClass("al-mapping-modal");
      const groups = new Map();
      for (const file of s.unmatched || []) {
        const key = file.hash || "";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(file);
      }
      const rows = [];
      for (const [hash, files] of groups) {
        const box = el.createDiv("al-mapping-group");
        box.createEl("strong", { text: hash ? "任务 " + hash.slice(0,10) + " · " + files.length + " 个视频" : "本地视频" });
        const entries = files.sort((a,b) => a.index - b.index).map(file => ({
          key: mediaFileKey(file), identity: file.localIdentity,
          input: select(box, hash ? "#" + file.index + " · " + file.name : file.remotePath || file.path || file.name, "", choices),
        }));
        rows.push(...entries);
        if (hash && entries.length > 1) {
          button(box, "从首行起按文件索引连排", () => {
            const start = s.episodes.find(e => e.id === Number(entries[0].input.value));
            if (!start) return new Notice("请先选择第一行对应的分集");
            const seq = s.episodes.filter(e => e.type === start.type && e.sort >= start.sort).sort((a,b) => a.sort - b.sort);
            if (seq.length < entries.length || entries.some((_,i) => seq[i].sort !== start.sort + i))
              return new Notice("连续分集不足，请逐项选择");
            entries.forEach((entry,i) => { entry.input.value = String(seq[i].id); });
          });
          box.createEl("p", { cls: "al-muted", text: "连排只预填选择。请核对顺序、特典及不同版本后再保存。" });
        }
      }
      let remote, remoteEpisode;
      const catalog = settings.remoteEnabled && this.remoteMedia;
      if (catalog) {
        const claimed = new Set(this.state.shows.flatMap((show) =>
          show.episodes.flatMap((episode) => (episode.files || [])
            .filter((file) => file.remotePath && (!file.remoteStore || file.remoteStore === catalog.store))
            .map((file) => C.remoteMediaPath(file.remotePath)))));
        const paths = [...catalog.files.keys()].filter((filename) => !claimed.has(filename)).sort();
        if (paths.length) {
          remote = select(el, "远程视频", "", { "": "选择具体文件", ...Object.fromEntries(paths.map((name) => [name, name])) });
          remoteEpisode = select(el, "绑定到分集", "", choices);
        }
      }
      if (!rows.length && !remote) {
        el.createEl("p", { text: "当前没有可绑定的视频。" });
        return;
      }
      button(
        el,
        "保存绑定",
        () =>
          this.run(async () => {
            const selected = rows.filter(({ input }) => input.value).map(({ key, identity, input }) => ({
              file: (s.unmatched || []).find((candidate) => mediaFileKey(candidate) === key &&
                (!identity || candidate.localIdentity === identity)),
              episode: s.episodes.find((episode) => episode.id === Number(input.value)),
            }));
            const changes = [...selected];
            const remotePath = remote?.value;
            if (remotePath) {
              const name = catalog.files.get(remotePath);
              changes.push({
                file: name && { name, remotePath, remoteStore: catalog.store, progress: 1, localExists: true },
                episode: s.episodes.find((episode) => episode.id === Number(remoteEpisode.value)),
              });
            }
            const checked = new Map();
            for (const { file, episode } of changes) {
              if (!file || !episode) throw Error("请选择有效的视频与分集");
              if (file.remotePath || (file.hash && file.progress !== 1)) continue;
              const filename = file.path;
              const identity = file.localIdentity;
              const stat = filename && await fs.stat(filename).catch(() => null);
              const actual = C.localMediaIdentity(stat);
              if (!stat?.isFile() || !stat.size || (file.size && file.size !== stat.size) || (identity && identity !== actual))
                throw Error("视频文件已变化，请先刷新");
              checked.set(file, { filename, identity, actual });
            }
            if (!this.state.shows.includes(s) || changes.some(({ episode }) => !s.episodes.includes(episode)) ||
              selected.some(({ file }) => !(s.unmatched || []).includes(file)) ||
              [...checked].some(([file, { filename, identity }]) => file.path !== filename || file.localIdentity !== identity))
              throw Error("视频或分集记录已更新，请重新打开绑定窗口");
            const current = this.state.settings;
            if (remotePath && (!current.remoteEnabled || catalog.store !== C.remoteMediaStore(current) ||
              this.remoteMedia?.store !== catalog.store || !this.remoteMedia.files.has(remotePath)))
              throw Error("远程媒体库或视频已变化，请重新选择文件");
            const pending = new Set();
            for (const { file } of changes) {
              const keys = [mediaFileKey(file)];
              const identity = checked.get(file)?.actual || file.localIdentity;
              if (identity) keys.push("disk:" + identity);
              if (!file.remotePath && file.path) keys.push("path:" + C.mediaPathKey(file.path));
              if (keys.some((key) => pending.has(key))) throw Error("同一视频只能绑定到一个分集");
              for (const key of keys) pending.add(key);
              const used = this.state.shows.some((show) => show.episodes.some((ep) => (ep.files || []).some((other) => {
                if (file.remotePath) return !!other.remotePath &&
                  (!other.remoteStore || !file.remoteStore || other.remoteStore === file.remoteStore) &&
                  C.remoteMediaPath(other.remotePath) === C.remoteMediaPath(file.remotePath);
                return !other.remotePath && ((file.hash && other.hash && mediaFileKey(other) === mediaFileKey(file)) ||
                  (identity && identity === other.localIdentity) ||
                  (file.path && other.localExists !== false && C.mediaPathKey(other.path) === C.mediaPathKey(file.path)));
              })));
              if (used) throw Error("此视频已绑定到分集");
            }
            for (const { file, episode } of changes) {
              for (const show of this.state.shows) show.unmatched = (show.unmatched || []).filter((item) =>
                item !== file && (file.remotePath || item.remotePath || C.mediaPathKey(item.path) !== C.mediaPathKey(file.path)));
              const identity = checked.get(file)?.actual;
              if (identity) file.localIdentity = identity;
              file.episodeId = episode.id;
              C.rememberMedia(s, file, episode.id, true);
              delete episode.skipBackfill;
              episode.files.push(file);
            }
            await this.persist();
            m.close();
          }),
        "mod-cta",
      );
    }).open();
  }
  jobs() {
    new Panel(this, "后台任务与操作记录", (el, m) => {
      el.createEl("p", {
        text: "未配置 Token 的操作先保存在本地，配置后点击重试。撤销队列不会自动回滚本地状态，可重新读取线上记录。",
        cls: "al-muted",
      });
      button(
        el,
        "重试同步",
        () =>
          this.run(async () => {
            if (!this.state.settings.bgmToken)
              throw Error("请先配置 Bangumi Token");
            await this.sync();
            m.close();
            this.jobs();
          }),
        "mod-cta",
      );
      for (const j of this.state.queue) {
        const row = el.createDiv("al-file");
        row.createEl("strong", {
          text: `${this.state.shows.find((s) => s.id === j.showId)?.title || j.showId} · ${j.kind === "episode" ? "分集进度" : "收藏 / 评价"}`,
        });
        row.createEl("p", {
          text: j.error ? `失败 ${j.attempts} 次：${j.error}` : "等待同步",
        });
        button(row, "撤销待同步更改", () =>
          this.confirm(
            "撤销这个待同步任务？",
            "不会撤销本地标记，也不会删除线上已有记录。",
            () =>
              this.run(async () => {
                this.state.queue = this.state.queue.filter((x) => x !== j);
                await this.persist();
                m.close();
                this.jobs();
              }),
          ),
        );
      }
      el.createEl("h3", { text: "下载任务" });
      for (const s of this.state.shows) {
        const files = allFiles(s);
        for (const hash of new Set(files.map((f) => f.hash))) {
          const list = files.filter((f) => f.hash === hash);
          el.createEl("p", {
            text:
              s.title +
              " · " +
              list[0].taskTitle +
              " · " +
              Math.round(
                (list.reduce((n, f) => n + f.progress, 0) / list.length) * 100,
              ) +
              "%",
            cls: "al-muted",
          });
        }
      }
      el.createEl("h3", { text: "最近记录" });
      for (const e of this.state.events.slice(0, 30))
        el.createEl("p", {
          text: `${time(e.at, this.state.settings.dateFormat)} · ${e.message}`,
          cls: "al-muted",
        });
    }).open();
  }
  async biliSource(value) {
    let endpoint;
    const text = value.trim(),
      bv = text.match(/BV[\w]+/),
      ss = text.match(/(?:ss)(\d+)/),
      ep = text.match(/(?:ep)(\d+)/);
    if (bv)
      endpoint = "https://api.bilibili.com/x/web-interface/view?bvid=" + bv[0];
    else if (ss || ep)
      endpoint =
        "https://api.bilibili.com/pgc/view/web/season?" +
        (ss ? "season_id=" + ss[1] : "ep_id=" + ep[1]);
    else throw Error("请输入包含 ss / ep / BV 编号的 B站链接");
    const r = await this.http.json(endpoint, "GET", undefined, {
      Referer: "https://www.bilibili.com/",
    });
    if (r.code !== 0)
      throw Error(`B站来源读取失败（${r.code}），可改用手动 CID`);
    return bv
      ? (r.data.pages || []).map((x) => ({
          sort: x.page,
          cid: x.cid,
          title: x.part,
        }))
      : (r.result.episodes || [])
          .map((x) => ({
            sort: Number(x.title),
            cid: x.cid,
            title: x.long_title || x.title,
          }))
          .filter((x) => x.cid && (Number.isFinite(x.sort) || x.title));
  }
}
class Connections extends PluginSettingTab {
  /** @param {import("obsidian").App} app @param {AniLink} p */
  constructor(app, p) {
    super(app, p);
    this.p = p;
  }
}
// Preserve the media launcher independently of optional network enrichment.
const launchLocalMedia = AniLink.prototype.play;
module.exports = AniLink;
