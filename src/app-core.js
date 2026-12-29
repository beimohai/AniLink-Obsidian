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

const { Plugin, ItemView, Modal, Notice, requestUrl, Setting, PluginSettingTab, Platform, addIcon, setIcon, } = (require("obsidian"));
let desktop;
let shell;
let fs;
let path;
let execFile;
let spawn;
let fsSync;
let os;
let crypto;
if (Platform.isDesktop) {
    desktop = (require("electron"));
    ({ shell } = desktop);
    fs = (require("fs/promises"));
    path = (require("path"));
    ({ execFile, spawn } = (require("child_process")));
    fsSync = (require("fs"));
    os = (require("os"));
    crypto = (require("crypto"));
}
const C = (require("./core"));
const VIEW = "anilink-dashboard";
let fieldCounter = 0;
function isConnectionFailure(message) {
    return /connection_error|err_connection|err_connection_refused|econnrefused|connection refused|net::err_/i.test(String(message || ""));
}
function button(el, text, fn, cls = "") {
    const b = el.createEl("button", { text, cls });
    b.onclick = () => fn();
    return b;
}
function field(el, label, value = "", type = "text") {
    const wrap = el.createDiv("al-field"), id = "al-field-" + ++fieldCounter;
    wrap.createEl("label", { text: label, attr: { for: id } });
    const input = wrap.createEl(type === "textarea" ? "textarea" : "input", {
        attr: { id },
    });
    if (type !== "textarea")
        input.type = type;
    else
        wrap.addClass("al-textarea-field");
    input.value = String(value ?? "");
    return input;
}
function select(el, label, value, options) {
    const wrap = el.createDiv("al-field"), id = "al-field-" + ++fieldCounter;
    wrap.createEl("label", { text: label, attr: { for: id } });
    const s = wrap.createEl("select", { attr: { id } });
    for (const [v, text] of Object.entries(options))
        s.createEl("option", { value: v, text });
    s.value = String(value);
    return s;
}
function link(el, text, url) {
    button(el, text, () => {
        try {
            const u = new URL(url);
            if (!["http:", "https:"].includes(u.protocol))
                throw Error();
            shell.openExternal(u.href);
        }
        catch {
            new Notice("链接地址无效");
        }
    }, "al-link");
}
function time(t, format) {
    const date = C.formatDate(t, format);
    return date ? date + " " + new Date(t).toLocaleTimeString("zh-CN", { hour12: false }) : "尚未同步";
}
function allFiles(show) {
    return [
        ...show.episodes.flatMap((e) => e.files || []),
        ...(show.unmatched || []),
    ];
}
function mediaFileKey(file) {
    if (file.remotePath)
        return "remote:" + (file.remoteStore || "") + ":" + C.remoteMediaPath(file.remotePath);
    if (file.hash)
        return "torrent:" + file.hash.toLowerCase() + ":" + file.index;
    return "local:" + C.mediaPathKey(file.path);
}
class Panel extends Modal {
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
        const p = this.p, root = this.contentEl;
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
        const layout = root.querySelector(":scope > .al-layout") ||
            root.createDiv("al-layout"), nav = layout.querySelector(":scope > .al-nav") || layout.createDiv("al-nav");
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
            button(nav, label, () => {
                this.filter = key;
                this.render();
            }, this.filter === key ? "al-active" : "");
        nav.createEl("p", {
            text: "订阅由 qBittorrent 持续运行；关闭 Obsidian 不会停止下载。",
            cls: "al-muted",
        });
        const shelf = layout.querySelector(":scope > .al-shelf") ||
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
        const detail = layout.querySelector(":scope > .al-detail") ||
            layout.createDiv("al-detail");
        const show = p.state.shows.find((s) => s.id === this.selected && !(p.state.hiddenShows || []).includes(s.id));
        if (show)
            this.renderDetail(detail, show);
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
    __auditRenderCards(cards) { renderShelf.call(this, cards); }
    renderCards(cards) {
        const result = auditRenderCards.call(this, cards);
        cards.classList.toggle("al-cards-empty", !!cards.querySelector(":scope > .al-empty"));
        return result;
    }
    renderBaseDetail(el, s) {
        const p = this.p;
        const head = el.createDiv("al-detail-head");
        const titleBlock = head.createDiv("al-title-block");
        titleBlock.createEl("h2", { text: s.title });
        if (s.name && s.name !== s.title)
            titleBlock.createEl("p", { text: s.name, cls: "al-muted" });
        const links = head.createDiv("al-actions");
        button(links, "Bangumi", () => p.openWebsite(`https://bgm.tv/subject/${s.id}`));
        button(links, "番库", () => p.run(() => p.openFanku(s)));
        button(links, "移出书架", () => p.removeShow(s));
        if (s.status === 1)
            button(links, "取消想看", () => p.cancelWish(s));
        if (s.cancelRemotePending) {
            links.createEl("span", {
                text: "Bangumi 取消收藏待确认",
                cls: "al-muted",
            });
            link(links, "去 Bangumi 取消", "https://bgm.tv/subject/" + s.id);
        }
        const states = head.createDiv("al-status-buttons");
        for (const n of [1, 3, 2, 4, 5]) {
            const b = button(states, C.STATUS[n], () => p.run(() => p.changeStatus(s, n)), s.status === n ? "al-active" : "");
            b.setAttribute("aria-pressed", String(s.status === n));
        }
        const tabs = el.createDiv("al-tabs");
        for (const [key, label] of Object.entries({
            episodes: "集数",
            danmaku: "弹幕",
            review: "评价",
        }))
            button(tabs, label, () => {
                this.tab = key;
                this.render();
            }, this.tab === key ? "al-active" : "");
        const body = el.createDiv("al-tab-body");
        if (this.tab === "episodes") {
            /* handled in watch section */
        }
        else if (this.tab === "subscription") {
            detailSubscription(body, s, p);
        }
        else if (this.tab === "danmaku") {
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
        }
        else {
            this.reviewDrafts = this.reviewDrafts || {};
            const draft = this.reviewDrafts[s.id] || {
                rate: s.rate,
                comment: s.comment,
                private: s.private,
            };
            const reviewOptions = body.createDiv("al-review-options");
            const rate = select(reviewOptions, "评分", draft.rate, {
                0: "未评分",
                ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, `${i + 1} 分`])),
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
            button(body, "保存并同步评价", () => p.run(async () => {
                if (s.status === 0)
                    throw Error("请先选择追番状态，再同步评价");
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
            }), "mod-cta");
            body.createEl("p", {
                text: `最近成功同步：${time(s.lastSync, this.p.state.settings.dateFormat)}`,
                cls: "al-muted",
            });
            button(body, "打开番库", () => p.fankuModal(s));
        }
    }
    renderWithScroll() {
        const shelf = this.contentEl.querySelector(".al-cards"), body = this.contentEl.querySelector(".al-tab-body");
        const left = shelf?.scrollTop || 0, right = body?.scrollTop || 0;
        this.renderBase();
        const a = this.contentEl.querySelector(".al-cards"), b = this.contentEl.querySelector(".al-tab-body");
        if (a)
            a.scrollTop = left;
        if (b)
            b.scrollTop = right;
    }
    renderFullDetail(el, s) {
        this.renderBaseDetail(el, s);
        if (this.tab !== "episodes")
            return;
        const p = this.p, body = el.querySelector(".al-tab-body");
        body.empty();
        detailActions.call(this, body, s, p);
    }
    bindDashboardActions() {
        const refreshButton = [...this.contentEl.querySelectorAll("button")].find((b) => b.textContent === "刷新");
        if (refreshButton)
            refreshButton.onclick = () => this.p.background("下载刷新", () => this.p.refresh(true));
        const syncButton = [...this.contentEl.querySelectorAll("button")].find((b) => b.textContent === "同步 Bangumi");
        if (syncButton) {
            syncButton.onclick = () => this.p.background("Bangumi 同步", () => this.p.syncBangumi());
            syncButton.textContent = this.p.accountPromise ? "同步中…" : "同步 Bangumi";
            syncButton.disabled = !!this.p.accountPromise;
        }
    }
    applyShelfControls() {
        const root = this.contentEl, s = this.p.state.settings;
        root.dataset.columns = s.shelfColumns || "auto";
        root.dataset.density = s.cardDensity || "comfortable";
        root.classList.toggle("al-hide-original", s.showOriginalName === false);
        root.querySelector(".al-services")?.remove();
        const shelf = root.querySelector(".al-shelf");
        if (shelf) {
            const tools = shelf.createDiv("al-shelf-tools");
            shelf.insertBefore(tools, shelf.firstChild);
            const input = shelf.querySelector(".al-search");
            if (input)
                tools.appendChild(input);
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
            const p = this.p, failed = p.state.queue.filter((j) => j.error).length;
            footer.createSpan({
                text: p.accountProgress || p.backgroundTasks?.size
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
    }
    renderReviewActions(el, s) {
        this.renderFullDetail(el, s);
        if (this.tab === "review")
            button(el.querySelector(".al-tab-body"), "核对此番剧远端进度", () => this.p.remoteShowModal(s), "al-link");
        if (this.tab === "subscription" && s.ruleError)
            el.querySelector(".al-tab-body")?.createEl("p", {
                text: "订阅暂停待重试：" + s.ruleError,
                cls: "al-error",
            });
    }
    bindInformationPreview(page, isActive, retry, fallbackUrl) {
        const guest = page.guest;
        guest.dataset.previewBound = "1";
        let timeout, recovery, timedOut = false;
        const listeners = [];
        const current = () => page.guest === guest && guest.isConnected;
        const listen = (name, handler) => {
            guest.addEventListener(name, handler);
            listeners.push([name, handler]);
        };
        const pending = () => {
            guest.classList.add("al-preview-unavailable");
            page.loading.textContent = "加载中…";
            page.loading.hidden = !isActive();
        };
        const fail = (reason, recover = false) => {
            if (!current() || page.failed)
                return;
            window.clearTimeout(timeout);
            page.failed = true;
            page.ready = false;
            guest.classList.add("al-preview-unavailable");
            page.loading.textContent = "预览加载失败，可重新点击当前页面重试。";
            page.loading.hidden = !isActive();
            C.record(this.p.state, `网页预览 ${page.url} · ${reason}`);
            this.p.persist();
            if ((recover || fallbackUrl) && isActive() && !page.recoveryAttempted) {
                page.recoveryAttempted = true;
                recovery = window.setTimeout(() => {
                    if (current() && page.failed && isActive()) {
                        if (fallbackUrl)
                            page.url = fallbackUrl;
                        retry().catch((error) => new Notice(error.message));
                    }
                }, 500);
            }
        };
        const watch = () => {
            window.clearTimeout(timeout);
            timeout = window.setTimeout(() => {
                if (current() && !page.ready && !page.failed) {
                    timedOut = true;
                    fail("加载超过 30 秒", true);
                }
            }, 30000);
        };
        const ready = () => {
            if (!current() || (page.failed && !timedOut))
                return;
            if (guest.tagName === "WEBVIEW") {
                try {
                    if (!/^https?:\/\//i.test(guest.getURL()))
                        return;
                }
                catch {
                    return;
                }
            }
            window.clearTimeout(timeout);
            window.clearTimeout(recovery);
            page.failed = false;
            timedOut = false;
            page.ready = true;
            page.loading.hidden = true;
            guest.classList.remove("al-preview-unavailable");
        };
        listen("did-start-loading", () => {
            if (!current())
                return;
            page.failed = false;
            timedOut = false;
            if (!page.ready)
                pending();
            watch();
        });
        listen(guest.tagName === "IFRAME" ? "load" : "did-finish-load", ready);
        if (guest.tagName === "WEBVIEW" && guest.executeJavaScript) {
            listen("dom-ready", async () => {
                if (!current())
                    return;
                try {
                    const url = guest.getURL();
                    const visible = await guest.executeJavaScript("Boolean(document.body?.innerText.trim())");
                    if (visible && current() && url === guest.getURL())
                        ready();
                }
                catch { /* ignore */ }
            });
        }
        listen("error", () => fail("网页加载错误"));
        listen("render-process-gone", (event) => fail(event.reason || event.details?.reason || "预览进程退出", true));
        listen("did-fail-load", (event) => {
            if (event.errorCode !== -3 && event.isMainFrame !== false)
                fail(`${event.errorCode} ${event.errorDescription}`);
        });
        pending();
        watch();
        page.dispose = () => {
            window.clearTimeout(timeout);
            window.clearTimeout(recovery);
            for (const [name, handler] of listeners)
                guest.removeEventListener(name, handler);
        };
        if (!this.previewGuests) {
            this.previewGuests = new Map();
            this.register(() => {
                for (const dispose of this.previewGuests.values())
                    dispose();
                this.previewGuests.clear();
            });
        }
        for (const [previous, dispose] of this.previewGuests) {
            if (previous.isConnected && previous !== guest)
                continue;
            dispose();
            this.previewGuests.delete(previous);
        }
        this.previewGuests.set(guest, page.dispose);
    }
    renderSubscriptionStrip(el, s) {
        this.renderReviewActions(el, s);
        const head = el.querySelector(".al-detail-head");
        if (head) {
            const row = head.createDiv("al-subscription-strip");
            row.createSpan({
                text: s.subscription?.feed
                    ? [
                        s.subscription.sourceGroup || "已订阅",
                        s.subscription.quality,
                        s.subscription.enabled ? "自动下载" : "暂停",
                    ]
                        .filter(Boolean)
                        .join(" · ")
                    : "未订阅",
            });
            button(row, s.subscription?.feed ? "更换字幕组" : "选择字幕组", () => this.p.subscriptionModal(s));
        }
    }
    renderQuarterControls() {
        const nav = this.contentEl.querySelector(".al-nav");
        if (!nav)
            return;
        const selectEl = nav.createEl("select", { attr: { "aria-label": "季度" } });
        const tools = this.contentEl.querySelector(".al-shelf-tools");
        tools?.insertBefore(selectEl, tools.querySelector("select"));
        selectEl.createEl("option", { value: "", text: "全部季度" });
        const quarters = [
            ...new Set(this.p.state.shows
                .filter((s) => s.date)
                .map((s) => `${s.date.slice(0, 4)}-${Math.ceil(Number(s.date.slice(5, 7)) / 3)}`)),
        ]
            .sort()
            .reverse();
        for (const q of quarters)
            selectEl.createEl("option", {
                value: q,
                text: q.split("-")[0] +
                    "年" +
                    String(1 + 3 * (Number(q.split("-")[1]) - 1)).padStart(2, "0") +
                    "月",
            });
        selectEl.value = this.seasonFilter || "";
        selectEl.onchange = () => {
            this.seasonFilter = selectEl.value;
            this.render();
        };
    }
    renderFlatWorkspace(el, s) {
        const previous = this.tab;
        this.tab = "episodes";
        this.renderSubscriptionStrip(el, s);
        el.querySelector(".al-tabs")?.remove();
        el.querySelector(".al-subscription-strip")?.remove();
        const body = el.querySelector(".al-tab-body");
        body.addClass("al-flat-workspace");
        const episode = body.createDiv("al-work-section al-watch-section");
        const content = [...body.children].filter((n) => n !== episode);
        episode.createEl("h3", { text: "观看" });
        for (const n of content)
            episode.appendChild(n);
        for (const [tab, title] of [
            ["subscription", "订阅"],
            ["review", "评价"],
        ]) {
            const temp = el.createDiv();
            this.tab = tab;
            this.renderSubscriptionStrip(temp, s);
            const section = body.createDiv("al-work-section al-section-" + tab);
            section.createEl("h3", { text: title });
            const source = temp.querySelector(".al-tab-body");
            if (source)
                while (source.firstChild)
                    section.appendChild(source.firstChild);
            if (tab === "review") {
                const links = el.querySelector(".al-detail-head > .al-actions");
                if (links)
                    section.insertBefore(links, section.children[1] || null);
                if (links)
                    button(links, "弹幕", () => this.p.danmakuModal(s));
                for (const b of section.querySelectorAll("button")) {
                    if (b.textContent === "移出书架") {
                        const states = el.querySelector(".al-detail-head>.al-status-buttons");
                        if (states) {
                            const controls = el
                                .querySelector(".al-detail-head")
                                .createDiv("al-header-status");
                            controls.appendChild(b);
                            controls.appendChild(states);
                        }
                    }
                    if (b.textContent === "打开番库")
                        b.remove();
                    if (b.textContent === "核对此番剧远端进度")
                        b.textContent = "核对进度";
                    if (b.textContent === "保存并同步评价")
                        b.textContent = "保存评价";
                }
                const reviewActions = section.createDiv("al-actions al-review-actions");
                for (const b of [...section.querySelectorAll("button")])
                    if (["保存评价", "核对进度"].includes(b.textContent))
                        reviewActions.appendChild(b);
            }
            for (const p of section.querySelectorAll("p.al-muted"))
                if (p.textContent.length > 60)
                    p.remove();
            if (tab === "subscription")
                for (const heading of [...section.querySelectorAll(":scope > h3")].slice(1))
                    heading.remove();
            temp.remove();
        }
        this.tab = previous;
        if (this.renderingSections)
            return;
        const trend = body.createDiv("al-work-section al-section-trend"), bar = trend.createDiv("al-actions");
        bar.createEl("h3", { text: "番剧信息" });
        bar.createEl("button", { text: "打开网页" });
        this.trendGuest = null;
    }
    tidyDashboard() {
        const root = this.contentEl, tools = root.querySelector(".al-top>.al-actions"), footer = root.querySelector(".al-footer");
        if (tools) {
            for (const b of [...tools.querySelectorAll("button")]) {
                if (b.textContent.startsWith("任务 ") || b.textContent === "连接设置")
                    b.remove();
                if (b.textContent === "同步管理")
                    b.textContent = "同步";
            }
        }
        if (footer) {
            const details = [...footer.querySelectorAll("button")].find((b) => b.textContent === "同步详情");
            if (details)
                details.remove();
        }
    }
    renderWatchSection(el, s) {
        this.renderFlatWorkspace(el, s);
        const watch = el.querySelector(".al-watch-section"), sub = el.querySelector(".al-section-subscription");
        if (watch && sub) {
            watch.querySelector("h3").textContent = "观看进度";
            sub.classList.remove("al-work-section");
            sub.classList.add("al-inline-subscription");
            watch.appendChild(sub);
            for (const p of sub.querySelectorAll("p"))
                if (!p.textContent.trim())
                    p.remove();
            const heading = sub.createDiv("al-subscription-heading");
            sub.prepend(heading);
            heading.appendChild(sub.querySelector("h3"));
            heading.createSpan({
                text: s.subscription.feed
                    ? s.subscription.enabled
                        ? "订阅中"
                        : "已暂停"
                    : "未订阅",
                cls: "al-subscription-state",
            });
            const actions = sub.createDiv("al-actions al-subscription-actions");
            for (const b of [...sub.querySelectorAll(":scope > button")])
                actions.appendChild(b);
            for (const p of sub.querySelectorAll(":scope > p"))
                if (p.textContent === "尚未选择字幕组")
                    p.remove();
        }
    }
    renderStableWorkspace(el, s) {
        const trend = el.querySelector(".al-section-trend"), body = el.querySelector(".al-flat-workspace");
        if (trend &&
            body &&
            this.trendSubject === s.id &&
            this.trendGuest?.isConnected) {
            if (renderSections(this, el, s))
                return;
        }
        el.empty();
        this.renderWatchSection(el, s);
        this.alignWorkspace?.();
        this.fitInformation?.();
    }
    alignDashboard(scroll) {
        const root = this.contentEl;
        root.querySelector(".al-cards").scrollTop = scroll;
        this.alignWorkspace = () => {
            if (Platform.isMobile)
                return;
            const cards = root.querySelector(".al-cards"), head = root.querySelector(".al-detail-head");
            if (!cards || !head)
                return;
            const extra = parseFloat(root.style.getPropertyValue("--al-shelf-extra")) || 0;
            const headTop = head.getBoundingClientRect().top;
            const cardTop = cards.getBoundingClientRect().top +
                parseFloat(window.getComputedStyle(cards).paddingTop) -
                extra;
            const hs = window.getComputedStyle(head);
            const rowHeights = hs.gridTemplateRows
                .split(" ")
                .map(parseFloat)
                .filter(Number.isFinite);
            const naturalBottom = headTop +
                rowHeights.reduce((a, b) => a + b, 0) +
                Math.max(0, rowHeights.length - 1) * (parseFloat(hs.rowGap) || 0) +
                parseFloat(hs.paddingTop) +
                parseFloat(hs.paddingBottom) +
                4;
            const target = Math.max(cardTop, naturalBottom);
            root.style.setProperty("--al-shelf-extra", Math.max(0, target - cardTop) + "px");
            root.style.setProperty("--al-detail-head-height", Math.max(0, target - headTop - 4) + "px");
        };
        if (!this.alignmentObserver) {
            this.alignmentObserver = true;
            const resize = () => window.requestAnimationFrame(() => this.alignWorkspace());
            window.addEventListener("resize", resize);
            this.register(() => window.removeEventListener("resize", resize));
        }
        this.alignWorkspace();
    }
    renderInformationPanel(el, s) {
        this.renderStableWorkspace(el, s);
        const panel = el.querySelector(".al-section-trend");
        for (const b of el.querySelectorAll(".al-section-review > .al-actions button"))
            if (["Bangumi", "番库"].includes(b.textContent))
                b.remove();
        if (!panel || panel.dataset.information)
            return;
        if (this.p.state.settings.informationPanel === false) {
            panel.remove();
            return;
        }
        panel.dataset.information = "1";
        const bar = panel.querySelector(".al-actions");
        const opener = bar.querySelector("button");
        const wrap = bar.createDiv("al-header-status");
        const tabs = wrap.createDiv("al-status-buttons");
        bar.insertBefore(wrap, opener);
        const viewport = panel.createDiv("al-preview-viewport");
        const pages = {
            trend: { url: `https://netaba.re/subject/${s.id}` },
            bangumi: { url: `https://${this.p.state.settings.bgmMirror && this.p.state.settings.bgmMirrorWeb !== false ? "bgm.lat" : "bgm.tv"}/subject/${s.id}` },
            fanku: {
                url: s.fankuUrl || null,
            },
        };
        let active = this.informationActive || this.p.state.settings.informationPage || "none";
        let navigation = 0;
        let lastPage = active === "none" ? this.lastInformationPage || "bangumi" : active;
        let lookup;
        const resolvePage = (page) => {
            if (page.url)
                return Promise.resolve(page.url);
            lookup ||= this.p.resolveFanku(s)
                .catch(() => "https://fankuhub.com/anime?q=" + encodeURIComponent(s.title))
                .then((url) => (page.url = url));
            return lookup;
        };
        const updateTabs = () => {
            for (const b of tabs.children) {
                b.classList.toggle("al-active", b.dataset.page === active);
                b.setAttribute("aria-pressed", String(b.dataset.page === active));
            }
        };
        for (const guest of panel.querySelectorAll("webview, iframe"))
            guest.hidden = true;
        let activate = async (key) => {
            const revision = ++navigation;
            active = key;
            this.informationActive = key;
            for (const guest of panel.querySelectorAll("webview, iframe"))
                guest.hidden = true;
            for (const loading of panel.querySelectorAll(".al-web-loading"))
                loading.hidden = true;
            if (key === "none") {
                updateTabs();
                return;
            }
            this.lastInformationPage = lastPage = key;
            const page = pages[key];
            if (Platform.isMobile) {
                panel.addClass("al-mobile-information");
                page.loading ||= viewport.createDiv({ cls: "al-web-loading", text: "点击上方“打开网页”查看番剧信息。" });
                page.loading.hidden = false;
                updateTabs();
                return;
            }
            if (!page.url)
                await resolvePage(page);
            if (!panel.isConnected || revision !== navigation)
                return;
            if (page.failed && page.guest) {
                page.dispose?.();
                page.guest.remove();
                page.loading?.remove();
                page.guest = null;
                page.ready = false;
                page.failed = false;
            }
            if (!page.guest) {
                page.loading = viewport.createDiv({
                    cls: "al-web-loading",
                    text: "加载中…",
                });
                page.guest = viewport.createEl(Platform.isMobile ? "iframe" : "webview", {
                    attr: { partition: "anilink-preview-v2", allowpopups: "true", useragent: desktop.remote.getCurrentWebContents().getUserAgent().replace(/\s(?:obsidian|Electron)\/[^\s]+/gi, "") },
                });
                page.guest.addClass("al-trend-frame");
                this.trendGuest = page.guest;
                this.trendSubject = s.id;
                this.bindInformationPreview(page, () => active === key, () => activate(key), key === "bangumi"
                    && page.url.startsWith("https://bgm.lat/") ? `https://bgm.tv/subject/${s.id}` : undefined);
                page.guest.setAttribute("src", page.url);
            }
            active = key;
            for (const [k, value] of Object.entries(pages)) {
                if (value.guest)
                    value.guest.hidden = k !== key;
                if (value.loading)
                    value.loading.hidden = k !== key || !!value.ready;
            }
            updateTabs();
        };
        for (const [key, label] of [
            ["bangumi", "Bangumi"],
            ["fanku", "番库"],
            ["trend", "评分趋势"],
        ]) {
            const b = button(tabs, label, () => {
                const action = key === active && key !== "none" && !pages[key].failed ? "none" : key;
                activate(action).catch((error) => new Notice(error.message));
            }, key === active ? "al-active" : "");
            b.dataset.page = key;
        }
        opener.onclick = async () => {
            if (opener.disabled)
                return;
            opener.disabled = true;
            const revision = navigation;
            let timer;
            try {
                const page = pages[lastPage];
                const url = page.url || await Promise.race([
                    resolvePage(page),
                    new Promise((resolve) => {
                        timer = window.setTimeout(() => resolve("https://fankuhub.com/anime?q=" + encodeURIComponent(s.title)), 6000);
                    }),
                ]);
                if (opener.isConnected && revision === navigation)
                    await this.p.openWebsite(url);
            }
            catch (error) {
                new Notice(error.message);
            }
            finally {
                window.clearTimeout(timer);
                opener.disabled = false;
            }
        };
        bar.insertBefore(opener, wrap);
        opener.addClass("al-link");
        const empty = viewport.createEl("p", {
            text: "未加载预览。",
            cls: "al-muted al-information-empty",
        });
        const activateInformation = activate;
        activate = async (key) => {
            empty.hidden = key !== "none";
            return activateInformation(key);
        };
        activate(active).catch((error) => new Notice(error.message));
        for (const b of el.querySelectorAll(".al-section-review > .al-actions button"))
            if (["Bangumi", "番库"].includes(b.textContent))
                b.remove();
    }
    renderInlineSubscription(el, show) {
        this.renderInformationPanel(el, show);
        const sub = el.querySelector(".al-inline-subscription");
        const state = sub?.querySelector(".al-subscription-state");
        const group = sub?.querySelector(":scope > p");
        if (state && group) {
            const line = sub.createDiv("al-subscription-meta");
            group.before(line);
            line.append(group, state);
        }
    }
    bindRefreshAction() {
        const bar = this.contentEl.querySelector(".al-top>.al-actions");
        const refresh = [...bar.children].find((b) => b.textContent === "刷新整个插件");
        if (refresh) {
            refresh.textContent = "刷新";
            refresh.onclick = () => this.p.refreshAndReopen();
        }
        button(bar, "新番表", () => this.p.openWebsite(seasonUrl()));
    }
    renderSubscriptionToggle(el, show) {
        this.renderInlineSubscription(el, show);
        const sub = el.querySelector(".al-inline-subscription");
        const state = sub?.querySelector(".al-subscription-state");
        const toggle = [...(sub?.querySelectorAll("button") || [])].find((b) => /暂停|恢复/.test(b.textContent));
        if (toggle && state) {
            toggle.classList.toggle("al-subscription-enabled", !!show.subscription.enabled);
            toggle.setAttribute("aria-pressed", String(!!show.subscription.enabled));
            state.remove();
        }
    }
    applyShelfDefaults() {
    }
    bindShelfDefaults() {
        const settings = this.p.state.settings;
        const root = this.contentEl;
        const season = root.querySelector('select[aria-label="季度"]');
        if (season)
            season.addEventListener("change", () => {
                settings.lastShelfQuarter = season.value;
                this.p.persist();
            });
        const toolbar = root.querySelector(".al-top>.al-actions");
        const rss = [...toolbar.children].find((b) => b.textContent === "RSS订阅" || b.textContent === "RSS 订阅");
        if (rss)
            toolbar.appendChild(rss);
        const detail = root.querySelector(".al-detail");
        detail?.classList.toggle("al-empty-detail", !this.p.state.shows.some((s) => s.id === this.selected));
    }
    renderVisibleTrend(el, show) {
        this.renderSubscriptionToggle(el, show);
        const panel = el.querySelector(".al-section-trend");
        if (!panel || panel.dataset.visibleLoading)
            return;
        panel.dataset.visibleLoading = "1";
        const update = () => {
            if (!panel.isConnected)
                return;
            const bar = panel.querySelector(":scope > .al-actions");
            if (bar)
                panel.style.setProperty("--al-preview-toolbar-height", bar.offsetHeight + "px");
        };
        const body = el.querySelector(".al-flat-workspace");
        body.addEventListener("scroll", update, { passive: true });
        const observer = new ResizeObserver(update);
        observer.observe(body);
        this.register(() => {
            observer.disconnect();
            body.removeEventListener("scroll", update);
        });
        panel.addEventListener("click", () => window.requestAnimationFrame(update));
        window.requestAnimationFrame(update);
    }
    fitInformation() {
        const root = this.contentEl;
        this.fitInformation = () => {
            if (Platform.isMobile)
                return;
            const detail = root.querySelector(".al-detail");
            const head = root.querySelector(".al-detail-head");
            const top = root.querySelector(".al-top>.al-actions");
            if (detail && top) {
                const probe = root.ownerDocument.createElement("div");
                probe.classList.add("al-scrollbar-probe");
                root.appendChild(probe);
                const gutter = probe.offsetWidth - probe.clientWidth;
                probe.remove();
                const style = window.getComputedStyle(detail);
                const right = detail.getBoundingClientRect().right -
                    parseFloat(style.paddingRight || "0") -
                    parseFloat(style.borderRightWidth || "0") - gutter;
                for (const element of [head, top].filter(Boolean)) {
                    element.style.setProperty("padding-right", Math.max(0, element.getBoundingClientRect().right - right) + "px");
                }
            }
            const body = root.querySelector(".al-flat-workspace"), panel = root.querySelector(".al-section-trend");
            if (!body || !panel)
                return;
            const height = body.clientHeight -
                parseFloat(window.getComputedStyle(body).paddingBottom || "0") -
                ((root.querySelector(".al-card") || body).getBoundingClientRect().top -
                    body.getBoundingClientRect().top);
            panel.style.maxHeight = height + "px";
            panel.style.setProperty("height", height + "px");
            for (const guest of panel.querySelectorAll("webview, iframe"))
                guest.style.setProperty("height", Math.max(120, height - 70) + "px");
        };
        if (!this.informationSizeObserver) {
            this.informationSizeObserver = true;
            const resize = () => window.requestAnimationFrame(() => this.fitInformation());
            window.addEventListener("resize", resize);
            this.register(() => window.removeEventListener("resize", resize));
        }
        window.requestAnimationFrame(() => this.fitInformation());
    }
    renderCleanSubscription(el, show) {
        this.renderVisibleTrend(el, show);
        const sub = el.querySelector(".al-inline-subscription");
        for (const node of sub?.querySelectorAll("p,.al-error,.al-subscription-state") || []) {
            if (/未订阅|ERR_|err_connection|连接失败|请求失败/i.test(node.textContent))
                node.remove();
        }
        const panel = el.querySelector(".al-section-trend");
        if (!panel)
            return;
        const bar = panel.querySelector(":scope>.al-actions");
        const height = panel.clientHeight - bar.offsetHeight - 32;
        for (const guest of panel.querySelectorAll("webview, iframe"))
            guest.style.setProperty("height", Math.max(100, height) + "px");
    }
    bindConnections() {
        const toolbar = this.contentEl.querySelector(".al-top>.al-actions");
        if (!toolbar)
            return;
        const connection = [...toolbar.children].find((b) => b.textContent === "设置");
        if (connection) {
            connection.textContent = "连接配置";
            connection.onclick = () => this.p.settingsModal();
        }
        button(toolbar, "设置", () => {
            this.app.setting.open();
            this.app.setting.openTabById(this.p.manifest.id);
        });
    }
    orderToolbar() {
        const bar = this.contentEl.querySelector(".al-top>.al-actions");
        if (!bar)
            return;
        const order = this.p.state.settings.toolbarOrder || [
            "添加番剧",
            "刷新",
            "设置",
            "同步",
            "连接配置",
            "新番表",
            "RSS订阅",
        ];
        for (const name of order) {
            const button = [...bar.children].find((b) => b.textContent.replace(/[+＋\s]/g, "") === name);
            if (button)
                bar.appendChild(button);
        }
        const rss = [...bar.children].find((control) => /RSS\s*订阅/.test(control.textContent));
        const downloader = [...bar.children].find((control) => control.textContent === "打开下载器");
        if (rss && downloader)
            rss.after(downloader);
    }
    adaptDashboard() {
        const root = this.contentEl;
        root.querySelectorAll(".al-mobile-back").forEach((back) => back.remove());
        const compact = Platform?.isMobile || root.clientWidth <= 620;
        if (compact && !Platform?.isMobile && !this.mobilePane && this.selected && this.p.state.settings.openFirstShow)
            this.mobilePane = "detail";
        root.classList.toggle("al-mobile-detail", compact && this.mobilePane === "detail");
        if (!Platform?.isMobile && !this.masterDetailObserver) {
            this.masterDetailCompact = compact;
            this.masterDetailObserver = new ResizeObserver(() => {
                const next = root.clientWidth <= 620;
                const shelf = root.querySelector(".al-cards.al-virtual");
                if (shelf && root.isConnected && next === this.masterDetailCompact)
                    this.renderCards(shelf);
                if (root.isConnected && next !== this.masterDetailCompact) {
                    this.masterDetailCompact = next;
                    this.render();
                }
            });
            this.masterDetailObserver.observe(root);
            this.register(() => this.masterDetailObserver.disconnect());
        }
        const detail = root.querySelector(".al-detail");
        if (!compact || !detail || this.mobilePane !== "detail")
            return;
        const head = detail.querySelector(".al-detail-head");
        if (!head)
            return;
        const back = button(head, "← 返回番单", () => {
            this.mobilePane = "shelf";
            this.render();
        }, "al-mobile-back");
        back.setAttribute("aria-label", "返回番单");
    }
    hideLegacySettings() {
        const toolbar = this.contentEl.querySelector(".al-top > .al-actions");
        for (const control of toolbar?.querySelectorAll("button") || [])
            if (control.textContent === "连接配置")
                control.remove();
    }
    __sourceDetail(el, show) {
        this.renderCleanSubscription(el, show);
        if (this.p.state.settings.bgmMirror && this.p.state.settings.bgmMirrorWeb !== false) {
            for (const guest of el.querySelectorAll("webview")) {
                const src = guest.getAttribute("src");
                if (!guest.dataset.previewBound && src?.startsWith("https://bgm.tv/"))
                    guest.setAttribute("src", src.replace("https://bgm.tv/", "https://bgm.lat/"));
            }
        }
    }
    renderDetail(el, show) {
        sourceDetail.call(this, el, show);
        const metadata = displayShow(show, this.p.state.settings);
        const title = el.querySelector(".al-title-block h2");
        if (title)
            title.textContent = metadata.title;
    }
}
class AniLink extends Plugin {
    /* __BUNDLED_SCRIPTS__ */

    loadCoverImage(address) { return loadShelfCover.call(this, address); }
    async __v02Onload() {
        const saved = (await this.loadData());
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
                const episode = show?.episodes.find((e) => !e.watched && e.files?.some((f) => f.progress === 1 && f.localExists !== false));
                if (!show || !episode)
                    return false;
                if (!checking)
                    this.run(() => this.play(show, episode, episode.files.find((f) => f.progress === 1 && f.localExists !== false)));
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
                if (!show || !episode)
                    return false;
                if (!checking)
                    this.run(() => this.markWatched(show, episode, true));
                return true;
            },
        });
        this.addSettingTab(new Connections(this.app, this));
    }
    async __baseTaskOnload() {
        await v02Onload.call(this);
        this.state.shows = this.state.shows.filter((s) => !s.demo && s.id > 0);
        this.state.queue = this.state.queue.filter((j) => j.showId > 0);
        for (const s of this.state.shows) {
            const normal = s.episodes.filter((e) => e.type === 0);
            if (normal.length &&
                s.total === s.episodes.length &&
                s.episodes.some((e) => e.type !== 0))
                s.total = normal.length;
        }
        if (!this.state.settings.downloadRoot ||
            /Application[\\/]qBittorrent[\\/]downloads/i.test(this.state.settings.downloadRoot))
            this.state.settings.downloadRoot = path.join(os.homedir(), "Videos", "Anime");
        this.app.workspace.onLayoutReady(() => this.run(async () => {
            if (this.state.settings.bgmToken)
                try {
                    if (!this.state.lastAccountSync && !this.state.shows.length) {
                        this.importPolicy = "remote";
                        try {
                            await this.syncBangumi();
                        }
                        finally {
                            this.importPolicy = null;
                        }
                    }
                    else
                        await this.sync();
                }
                catch (e) {
                    this.state.accountSyncError = e.message;
                    C.record(this.state, "启动同步失败，保留本地缓存：" + e.message);
                }
            await this.refresh(false);
        }, true));
    }
    async __browserSessionOnload() {
        await baseTaskOnload.call(this);
        this.disposed = false;
        this.retryFeedRemovals();
        if (this.state.shows.some(s => s.status === 2 && (s.subscription?.feed || s.ruleError)))
            await this.persist();
    }
    async __detectPlayerOnload() {
        await browserSessionOnload.call(this);
        const original = this.http.transport;
        const browserFetch = this.http.withTimeout(async (options) => {
            const session = desktop.remote.session.defaultSession;
            const response = await session.fetch(options.url, {
                method: options.method,
                headers: options.headers,
                body: options.body,
                credentials: "include",
            });
            return {
                status: response.status,
                text: await response.text(),
                headers: {},
            };
        });
        this.http.transport = async (options) => {
            const host = new URL(options.url).hostname;
            return host === "bilibili.com" || host.endsWith(".bilibili.com") ? browserFetch(options) : original(options);
        };
    }
    async __deviceOnload() {
        await detectPlayerOnload.call(this);
        if (!this.state.settings.playerExe) {
            const found = await this.detectPlayer();
            if (found) {
                this.state.settings.playerExe = found;
                await this.persist();
            }
        }
    }
    async __settingsOnload() {
        const base = this.app.vault.adapter.getBasePath();
        const id = crypto.createHash("sha256").update(base).digest("hex").slice(0, 24);
        const localFolder = path.join(process.env.LOCALAPPDATA || os.homedir(), "AniLink");
        this.legacyDeviceFile = path.join(localFolder, id + ".json");
        this.deviceIdentityFile = path.join(localFolder, id + ".device.json");
        this.deviceFile = path.join(base, this.manifest.dir, "data.json");
        const writeIdentity = async (settings) => {
            const temp = this.deviceIdentityFile + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
            try {
                await fs.writeFile(temp, JSON.stringify({ deviceId: this.deviceId, settings }), { encoding: "utf8", mode: 0o600 });
                await fs.rename(temp, this.deviceIdentityFile);
            }
            finally {
                await fs.unlink(temp).catch(() => { });
            }
        };
        const digest = state => crypto.createHash("sha256").update(JSON.stringify(state)).digest("hex");
        const sharedDigest = state => digest([state.settings, state.shows.map(s => [s.id, s.subscription, s.pendingFeedRemoval])]);
        let committed, published;
        this.records = {};
        this.deviceBaseline = {};
        this.rawLoadData = this.loadData.bind(this);
        this.rawSaveData = this.saveData.bind(this);
        this.loadData = async () => {
            const primary = await this.readPrimary?.();
            let external;
            try {
                external = await this.rawLoadData();
            }
            catch (error) {
                if (!primary || !(error instanceof SyntaxError || error.name === "SyntaxError"))
                    throw error;
                await fs.copyFile(this.deviceFile, this.deviceFile + ".invalid-" + crypto.randomBytes(8).toString("hex"));
            }
            const saved = primary || external;
            let local;
            if (saved?.storage !== "vault" && (!saved || saved.deviceStorage === 1)) {
                try {
                    local = JSON.parse(await fs.readFile(this.legacyDeviceFile, "utf8"));
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        throw Error("旧版 AniLink 数据读取失败，已停止迁移");
                }
            }
            let identity;
            try {
                identity = JSON.parse(await fs.readFile(this.deviceIdentityFile, "utf8"));
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    throw Error("AniLink 设备标识读取失败");
            }
            this.deviceId = identity?.deviceId || local?.deviceId || crypto.randomBytes(16).toString("hex");
            this.deviceLocalSettings = identity?.settings;
            this.deviceLocalSettingsJSON = JSON.stringify(this.deviceLocalSettings);
            await fs.mkdir(localFolder, { recursive: true });
            if (!identity?.deviceId)
                await writeIdentity(this.deviceLocalSettings);
            if (saved?.storage === "vault" && (!saved.state || !Array.isArray(saved.state.shows)))
                throw Error("AniLink 库内数据格式无效，已停止加载以免覆盖数据");
            const document = saved?.storage === "vault" ? saved : local;
            this.records = DeviceModel.merge(document?.records);
            if (!this.writePrimary && saved?.version === 3 && saved.storage === "vault" &&
                Object.keys(this.records).length && DeviceModel.sameRecords(this.records, saved.records)) {
                committed = { records: this.records, digest: digest(saved.state) };
            }
            const state = document?.state || (saved?.deviceStorage === 1 ? C.defaults() : saved) || C.defaults();
            if (primary && external?.storage === "vault" && external.records) {
                const union = DeviceModel.merge(this.records, external.records);
                if (DeviceModel.sameRecords(this.records, external.records) && Array.isArray(external.state?.shows))
                    published = { records: this.records, share: sharedDigest(external.state) };
                if (!DeviceModel.sameRecords(union, this.records)) {
                    DeviceModel.apply(state, union, C.newShow);
                    C.reconcileQueue(state);
                    this.records = union;
                }
            }
            state.settings ||= {};
            Object.assign(state.settings, DeviceModel.localSettings(this.deviceLocalSettings));
            this.deviceBaseline = DeviceModel.project(state);
            if (saved?.deviceStorage === 1 && !local)
                state.needsDeviceSetup = true;
            return state;
        };
        this.saveData = async (data) => {
            const settings = DeviceModel.localSettings(data.settings);
            const settingsJSON = JSON.stringify(settings);
            if (settingsJSON !== this.deviceLocalSettingsJSON || !this.deviceLocalSettings) {
                await writeIdentity(settings);
                this.deviceLocalSettings = settings;
                this.deviceLocalSettingsJSON = settingsJSON;
            }
            const state = { ...data, settings: DeviceModel.vaultSettings(data.settings) };
            const signature = this.writePrimary ? undefined : digest(state);
            if (!this.writePrimary && committed?.records === this.records && committed.digest === signature) {
                try {
                    const file = await fs.stat(this.deviceFile);
                    if (file.isFile() && file.size > 0)
                        return;
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        throw error;
                }
            }
            const after = DeviceModel.project(data);
            const records = DeviceModel.captureLocal(this.records, Object.keys(this.records).length ? this.deviceBaseline : {}, after, this.deviceId);
            committed = undefined;
            const snapshot = { version: 3, storage: "vault", records, state };
            if (this.writePrimary)
                await this.writePrimary(snapshot);
            const share = this.writePrimary && sharedDigest(state);
            if (!this.writePrimary || published?.records !== records || published.share !== share ||
                !await fs.stat(this.deviceFile).then(f => f.isFile() && f.size > 0, () => false)) {
                await this.rawSaveData(snapshot);
                published = { records, share };
            }
            committed = { records, digest: signature };
            this.records = records;
            this.deviceBaseline = after;
        };
        await deviceOnload.call(this);
        registerDeltaExchange(this, false);
        await this.persist();
    }
    async __schedulerUpgradeOnload() {
        await settingsOnload.call(this);
        installPolling(this);
    }
    async onload() {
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
                }
                finally {
                    await this.armIdleShutdown();
                }
            });
        if (process.platform !== "win32")
            return;
        const shortcut = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "AniLink-downloads.lnk");
        if (fsSync.existsSync(shortcut))
            this.background("更新开机调度器", () => this.configureLoginScheduler(true, true));
    }
    async open() {
        let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
        if (!leaf) {
            leaf = this.app.workspace.getLeaf("tab");
            await leaf.setViewState({ type: VIEW, active: true });
        }
        await this.app.workspace.revealLeaf(leaf);
        for (const { view } of this.app.workspace.getLeavesOfType(VIEW)) {
            if (typeof view.render !== "function")
                continue;
            view.filter = "watch";
            view.render();
        }
    }
    async refreshAndReopen() {
        return this.run(async () => {
            await this.refresh(true);
            const leaves = this.app.workspace.getLeavesOfType(VIEW);
            this.redraw();
            if (!leaves.length)
                await this.open();
        });
    }
    __settingsRedraw() {
        for (const l of this.app.workspace.getLeavesOfType(VIEW)) {
            if (!l.view?.contentEl || typeof l.view.render !== "function")
                continue;
            const active = l.view.contentEl.ownerDocument?.activeElement;
            if (active &&
                l.view.contentEl.contains(active) &&
                active.matches("input,textarea,select"))
                continue;
            l.view.render();
        }
    }
    redraw(background = false) {
        if (this.app.setting?.containerEl?.isShown())
            return;
        if (background || (this.backgroundTasks?.size && !this.busy)) {
            for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
                const cards = leaf.view.contentEl?.querySelector(".al-cards");
                if (cards)
                    leaf.view.renderCards(cards);
            }
            return;
        }
        return settingsRedraw.call(this);
    }
    __beforePersist() {
        return saveSnapshot(this);
    }
    persist() {
        if (this.disposed && !this.exitSyncRunning)
            return Promise.resolve();
        for (const show of this.state.shows)
            this.retireCompletedFeed(show);
        return beforePersist.call(this);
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
    __removalConfirm(title, text, fn) {
        new Panel(this, title, (el, m) => {
            el.createEl("p", { text });
            const a = el.createDiv("al-actions");
            button(a, "取消", () => m.close());
            button(a, "确认", () => {
                m.close();
                fn();
            }, "mod-warning");
        }).open();
    }
    confirm(title, text, fn, selected) {
        if (title !== "移出书架？")
            return removalConfirm.call(this, title, text, fn);
        new Panel(this, title, (el, m) => {
            m.modalEl.addClass("al-remove-modal");
            if (selected)
                el.createEl("p", { text: selected.title, cls: "al-remove-title" });
            el.createEl("p", {
                text: "保留视频与 Bangumi 收藏，移除订阅及待同步任务。",
                cls: "al-muted",
            });
            const actions = el.createDiv("al-actions");
            const links = actions.createDiv("al-remove-links");
            const decisions = actions.createDiv("al-actions");
            if (selected)
                button(links, "取消 Bangumi 收藏", () => this.openWebsite(`https://bgm.tv/subject/${selected.id}#panelInterest`));
            button(decisions, "取消", () => m.close());
            button(decisions, "移出书架", () => {
                m.close();
                fn();
            }, "mod-warning");
        }).open();
    }
    async refreshAccount() {
        this.lastPoll = Date.now();
        await this.sync();
    }
    async __baseMarkWatched(s, e, value) {
        s.localRevision = (s.localRevision || 0) + 1;
        e.watched = value;
        if (!s.demo) {
            if (!this.state.queue.some((j) => j.key === `collection:${s.id}`) &&
                !s.lastSync)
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
        C.record(this.state, `${s.title} 第 ${e.sort} 集${value ? "已看" : "设为未看"}`);
        await this.persist();
        await this.sync();
    }
    async markWatched(s, e, value) {
        if (s.status === 0 && value)
            await this.changeStatus(s, 3);
        return baseMarkWatched.call(this, s, e, value);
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
            const start = field(range, "起始集", sub.start, "number"), end = field(range, "结束集", sub.end, "number");
            const folder = field(form, "下载目录", sub.savePath || this.state.settings.downloadRoot);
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
            button(actions, "检查匹配", () => this.runSubscriptionAction(s, "检查 RSS 匹配", async () => {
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
            }));
            button(actions, "保存订阅", () => this.runSubscriptionAction(s, "保存订阅", async () => {
                const draft = read();
                draft.customized = true;
                C.buildRule(s, draft);
                await this.installSubscription(s, draft);
                s.subscription = draft;
                C.record(this.state, `${s.title}：订阅已${draft.enabled ? "启用" : "保存"}`);
                await this.persist();
                m.close();
                return draft.enabled ? "RSS 订阅已启用" : "RSS 订阅已暂存";
            }), "mod-cta");
        }).open();
    }
    pickFile(s, e, files) {
        if (files.length === 1)
            this.run(() => this.play(s, e, files[0]));
        else
            new Panel(this, "选择播放版本", (el, m) => {
                for (const f of files)
                    button(el, f.name, () => {
                        m.close();
                        this.run(() => this.play(s, e, f));
                    });
            }).open();
    }
    localPlayerName() { return playerLabel(this.state.settings.playerExe); }
    __launchLocalMedia(...args) { return playLocal.apply(this, args); }
    async __settingsPlay(show, episode, file, onPrepared) {
        if (file.remotePath)
            await this.cacheRemoteVideo(file);
        const target = await this.localDanmakuTarget(file);
        if (!target)
            return launchLocalMedia.call(this, show, episode, file, !onPrepared);
        const uploaderIds = C.biliUploaderIds(this.state.settings.biliUploaders).sort().join(",");
        const sourceOptions = danmakuOptions(this.state.settings, show, episode);
        const changed = file.danmakuOptions && file.danmakuOptions !== sourceOptions;
        if (changed) {
            this.danmakuResetPaths ||= new Set();
            this.danmakuResetPaths.add(target);
        }
        const cached = (episode.watched || Date.now() - file.danmakuPreparedAt < 6 * 3600000) && file.danmakuMatchVersion === 3 && file.danmakuOptions === sourceOptions &&
            file.danmakuPath === target && await fs.access(target).then(() => true, () => false);
        let prepared;
        if (!cached) {
            try {
                prepared = await this.prepareUploaderDanmaku(show, episode, file);
            }
            catch (error) {
                C.record(this.state, `${show.title} 第${episode.sort}集 · UP ${uploaderIds}：弹幕匹配失败 ${error.message}`);
            }
            finally {
                this.danmakuResetPaths?.delete(target);
            }
            if (!prepared && changed && file.danmakuPath === target && target.endsWith(".anilink.xml")) {
                await (this.mediaOperation ? this.mediaOperation("unlink", target) : fs.unlink(target)).catch((error) => { if (error.code !== "ENOENT")
                    C.record(this.state, error.message); });
                delete file.danmakuPath;
                delete file.danmakuOptions;
            }
        }
        let danmakuPath;
        if (prepared || cached)
            danmakuPath = target;
        else {
            for (const candidate of await pairedDanmakuPaths(file)) {
                if (await fs.access(candidate).then(() => true, () => false)) {
                    danmakuPath = candidate;
                    break;
                }
            }
        }
        if (onPrepared && !show.demo) {
            let count = prepared?.count || 0;
            if (!prepared) {
                try {
                    const xml = danmakuPath && await fs.readFile(danmakuPath, "utf8");
                    if (xml)
                        count = new DOMParser().parseFromString(xml, "text/xml").querySelectorAll("i > d").length;
                }
                catch { /* ignore */ }
            }
            const videos = new Set((prepared?.sources || []).map((source) => String(source.cid))).size;
            onPrepared({ videos, count, cached, reusedLocal: !prepared && count > 0 });
        }
        const result = await launchLocalMedia.call(this, show, episode, file, !onPrepared, danmakuPath);
        if (show.episodes && !this.danmakuPrefetchRunning) {
            this.danmakuPrefetchRunning = true;
            this.background("后续剧集弹幕", async () => {
                try {
                    for (const next of show.episodes.filter((item) => item.type === 0 && !item.watched && item.sort > episode.sort)) {
                        if (this.disposed)
                            break;
                        const media = next.files?.find((item) => item.path && item.progress === 1 && item.localExists !== false && !item.remotePath);
                        if (!media || (media.danmakuOptions === danmakuOptions(this.state.settings, show, next) && Date.now() - media.danmakuPreparedAt < 6 * 3600000))
                            continue;
                        try {
                            await this.prepareUploaderDanmaku(show, next, media, true);
                        }
                        catch (error) {
                            C.record(this.state, "预抓取弹幕：" + error.message);
                        }
                    }
                }
                finally {
                    this.danmakuPrefetchRunning = false;
                }
            });
        }
        return result;
    }
    async play(show, episode, file) {
        if (this.playPreparing) {
            this.notify("playback", "正在准备播放，请稍候");
            return;
        }
        this.playPreparing = true;
        const buttons = [...document.querySelectorAll(".al-root button")].filter((button) => button.textContent === "播放");
        for (const button of buttons) {
            button.disabled = true;
            button.textContent = "准备弹幕…";
        }
        const settings = this.state.settings;
        const networkName = settings.remoteEnabled && { kodi: "Kodi", jellyfin: "Jellyfin", emby: "Emby" }[settings.networkPlayer];
        const notice = this.notify("playback", networkName ? `正在打开 ${networkName}…` : "正在匹配来源、抓取并校准弹幕…", 0);
        try {
            if (settings.remoteEnabled && settings.networkPlayer && settings.networkPlayer !== "local") {
                const base = new URL(settings.networkPlayerUrl);
                if (!["http:", "https:"].includes(base.protocol))
                    throw Error("播放器服务地址须为 HTTP(S)");
                if (!file.remotePath || (file.remoteStore && file.remoteStore !== C.remoteMediaStore(settings)))
                    throw Error("请先绑定此媒体库里的远程视频");
                const mediaPath = (settings.networkPlayerRoot || "").replace(/[\\/]$/, "") + C.remoteMediaPath(file.remotePath);
                if (settings.networkPlayer === "kodi") {
                    const result = await this.http.json(new URL("jsonrpc", base.href.endsWith("/") ? base : base.href + "/").href, "POST", { jsonrpc: "2.0", id: 1, method: "Player.Open", params: { item: { file: mediaPath } } });
                    if (result.error)
                        throw Error("Kodi 播放失败：" + result.error.message);
                }
                else {
                    const headers = { "X-Emby-Token": settings.networkPlayerToken || "" };
                    const root = base.href.replace(/\/$/, "");
                    const pathKey = (value) => {
                        const normalized = String(value || "").replace(/\\/g, "/");
                        return /^(?:[A-Za-z]:\/|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
                    };
                    const key = pathKey(mediaPath);
                    const ids = new Set();
                    for (let start = 0;;) {
                        const response = await this.http.json(root + "/Items?Recursive=true&Fields=Path&IncludeItemTypes=Episode,Movie,Video&Limit=200&StartIndex=" + start, "GET", undefined, headers);
                        const rows = response.Items || [];
                        for (const item of rows)
                            if (item.Id && pathKey(item.Path) === key)
                                ids.add(item.Id);
                        start += rows.length;
                        if (!rows.length || start >= (response.TotalRecordCount ?? start) || ids.size > 1)
                            break;
                    }
                    if (ids.size !== 1)
                        throw Error("网络媒体库未找到唯一文件，请核对媒体路径");
                    if (!settings.networkPlayerSession)
                        throw Error("请填写在线播放器会话 ID");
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
            try {
                await this.focusLocalPlayer?.();
            }
            catch (error) {
                C.record(this.state, "播放器窗口置前失败：" + error.message);
            }
            return result;
        }
        finally {
            this.playPreparing = false;
            notice.hide();
            for (const button of buttons) {
                button.disabled = false;
                button.textContent = "播放";
            }
        }
    }
    seasonUrl(now) { return seasonUrl(now); }
    validateSetting(key, value) { return validateSetting(key, value); }
    searchPage(...args) { return searchPage(...args); }
    async mappingModal(s) {
        const settings = this.state.settings;
        if (settings.remoteEnabled) {
            try {
                await this.scanRemoteVideos();
            }
            catch (error) {
                new Notice("读取远程视频失败：" + error.message);
                return;
            }
        }
        new Panel(this, "手动绑定未识别文件", (el, m) => {
            const choices = {
                "": "暂不绑定",
                ...Object.fromEntries(s.episodes.map((e) => [
                    e.id,
                    `${e.type === 0 ? "正片" : "特别篇"} ${e.ep || e.sort} · ${e.title}`,
                ])),
            };
            m.modalEl.addClass("al-mapping-modal");
            const groups = new Map();
            for (const file of s.unmatched || []) {
                const key = file.hash || "";
                if (!groups.has(key))
                    groups.set(key, []);
                groups.get(key).push(file);
            }
            const rows = [];
            for (const [hash, files] of groups) {
                const box = el.createDiv("al-mapping-group");
                box.createEl("strong", { text: hash ? "任务 " + hash.slice(0, 10) + " · " + files.length + " 个视频" : "本地视频" });
                const entries = files.sort((a, b) => a.index - b.index).map(file => ({
                    key: mediaFileKey(file), identity: file.localIdentity,
                    input: select(box, hash ? "#" + file.index + " · " + file.name : file.remotePath || file.path || file.name, "", choices),
                }));
                rows.push(...entries);
                if (hash && entries.length > 1) {
                    button(box, "从首行起按文件索引连排", () => {
                        const start = s.episodes.find(e => e.id === Number(entries[0].input.value));
                        if (!start)
                            return new Notice("请先选择第一行对应的分集");
                        const seq = s.episodes.filter(e => e.type === start.type && e.sort >= start.sort).sort((a, b) => a.sort - b.sort);
                        if (seq.length < entries.length || entries.some((_, i) => seq[i].sort !== start.sort + i))
                            return new Notice("连续分集不足，请逐项选择");
                        entries.forEach((entry, i) => { entry.input.value = String(seq[i].id); });
                    });
                    box.createEl("p", { cls: "al-muted", text: "连排只预填选择。请核对顺序、特典及不同版本后再保存。" });
                }
            }
            let remote, remoteEpisode;
            const catalog = settings.remoteEnabled && this.remoteMedia;
            if (catalog) {
                const claimed = new Set(this.state.shows.flatMap((show) => show.episodes.flatMap((episode) => (episode.files || [])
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
            button(el, "保存绑定", () => this.run(async () => {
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
                    if (!file || !episode)
                        throw Error("请选择有效的视频与分集");
                    if (file.remotePath || (file.hash && file.progress !== 1))
                        continue;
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
                    if (identity)
                        keys.push("disk:" + identity);
                    if (!file.remotePath && file.path)
                        keys.push("path:" + C.mediaPathKey(file.path));
                    if (keys.some((key) => pending.has(key)))
                        throw Error("同一视频只能绑定到一个分集");
                    for (const key of keys)
                        pending.add(key);
                    const used = this.state.shows.some((show) => show.episodes.some((ep) => (ep.files || []).some((other) => {
                        if (file.remotePath)
                            return !!other.remotePath &&
                                (!other.remoteStore || !file.remoteStore || other.remoteStore === file.remoteStore) &&
                                C.remoteMediaPath(other.remotePath) === C.remoteMediaPath(file.remotePath);
                        return !other.remotePath && ((file.hash && other.hash && mediaFileKey(other) === mediaFileKey(file)) ||
                            (identity && identity === other.localIdentity) ||
                            (file.path && other.localExists !== false && C.mediaPathKey(other.path) === C.mediaPathKey(file.path)));
                    })));
                    if (used)
                        throw Error("此视频已绑定到分集");
                }
                for (const { file, episode } of changes) {
                    for (const show of this.state.shows)
                        show.unmatched = (show.unmatched || []).filter((item) => item !== file && (file.remotePath || item.remotePath || C.mediaPathKey(item.path) !== C.mediaPathKey(file.path)));
                    const identity = checked.get(file)?.actual;
                    if (identity)
                        file.localIdentity = identity;
                    file.episodeId = episode.id;
                    C.rememberMedia(s, file, episode.id, true);
                    delete episode.skipBackfill;
                    episode.files.push(file);
                }
                await this.persist();
                m.close();
            }), "mod-cta");
        }).open();
    }
    jobs() {
        new Panel(this, "后台任务与操作记录", (el, m) => {
            el.createEl("p", {
                text: "未配置 Token 的操作先保存在本地，配置后点击重试。撤销队列不会自动回滚本地状态，可重新读取线上记录。",
                cls: "al-muted",
            });
            button(el, "重试同步", () => this.run(async () => {
                if (!this.state.settings.bgmToken)
                    throw Error("请先配置 Bangumi Token");
                await this.sync();
                m.close();
                this.jobs();
            }), "mod-cta");
            for (const j of this.state.queue) {
                const row = el.createDiv("al-file");
                row.createEl("strong", {
                    text: `${this.state.shows.find((s) => s.id === j.showId)?.title || j.showId} · ${j.kind === "episode" ? "分集进度" : "收藏 / 评价"}`,
                });
                row.createEl("p", {
                    text: j.error ? `失败 ${j.attempts} 次：${j.error}` : "等待同步",
                });
                button(row, "撤销待同步更改", () => this.confirm("撤销这个待同步任务？", "不会撤销本地标记，也不会删除线上已有记录。", () => this.run(async () => {
                    this.state.queue = this.state.queue.filter((x) => x !== j);
                    await this.persist();
                    m.close();
                    this.jobs();
                })));
            }
            el.createEl("h3", { text: "下载任务" });
            for (const s of this.state.shows) {
                const files = allFiles(s);
                for (const hash of new Set(files.map((f) => f.hash))) {
                    const list = files.filter((f) => f.hash === hash);
                    el.createEl("p", {
                        text: s.title +
                            " · " +
                            list[0].taskTitle +
                            " · " +
                            Math.round((list.reduce((n, f) => n + f.progress, 0) / list.length) * 100) +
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
        const text = value.trim(), bv = text.match(/BV[\w]+/), ss = text.match(/(?:ss)(\d+)/), ep = text.match(/(?:ep)(\d+)/);
        if (bv)
            endpoint = "https://api.bilibili.com/x/web-interface/view?bvid=" + bv[0];
        else if (ss || ep)
            endpoint =
                "https://api.bilibili.com/pgc/view/web/season?" +
                    (ss ? "season_id=" + ss[1] : "ep_id=" + ep[1]);
        else
            throw Error("请输入包含 ss / ep / BV 编号的 B站链接");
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
    focusShow(s) {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
            if (typeof leaf.view.render !== "function")
                continue;
            leaf.view.selected = s.id;
            leaf.view.tab = "episodes";
            leaf.view.render();
        }
    }
    __removeLocal(s) {
        return this.confirm("移出书架？", `${s.title}：保留已下载文件与 Bangumi 收藏，移除订阅和待同步任务。`, () => this.run(async () => {
            if (s.subscription.feed && !s.demo) {
                await this.ensureDownloader({ allowStart: true });
                await this.removeManagedSubscription(s);
            }
            this.state.shows = this.state.shows.filter((x) => x !== s);
            this.state.queue = this.state.queue.filter((j) => j.showId !== s.id);
            await this.persist();
        }), s);
    }
    removeShow(s) {
        const confirm = this.confirm;
        this.confirm = (title, text, fn) => confirm.call(this, title, text, async () => {
            this.state.hiddenShows = [
                ...new Set([...(this.state.hiddenShows || []), s.id]),
            ];
            await fn();
        });
        try {
            return removeLocal.call(this, s);
        }
        finally {
            this.confirm = confirm;
        }
    }
    async __sourceEpisodes(s, persist = true) {
        if (s.demo)
            return;
        this.metadataRequests ||= new Map();
        if (this.metadataRequests.has(s.id))
            return this.metadataRequests.get(s.id);
        const pending = this.loadEpisodeMetadata(s, persist).finally(() => this.metadataRequests.delete(s.id));
        this.metadataRequests.set(s.id, pending);
        return pending;
    }
    async updateEpisodes(show, persist = true) {
        if (show.demo)
            return;
        const settings = this.state.settings;
        const subject = await sourceEpisodes.call(this, show, false);
        const sameSource = !settings.bgmMirror || (settings.bgmMirrorApi !== false) === (settings.bgmMirrorData !== false);
        try {
            await this.displayMetadata(show, sameSource && subject);
        }
        catch (error) {
            C.record(this.state, `${show.title} · 显示数据读取失败：${error.message}`);
        }
        if (persist)
            await this.persist();
    }
    async loadEpisodeMetadata(s, persist) {
        const [subject, rows] = await Promise.all([
            this.bgm().call(`/v0/subjects/${s.id}`),
            this.bgm().episodes(s.id),
        ]);
        const aliases = C.bangumiAliases(subject);
        if (aliases && Number(subject.id) === Number(s.id))
            s.bangumiAliases = aliases;
        const old = new Map(s.episodes.map((e) => [e.id, e]));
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
        if (persist)
            await this.persist();
        return subject;
    }
    ensureBangumiAliases(show) {
        const id = Number(show.id);
        if (show.demo || !Number.isSafeInteger(id) || id <= 0 || Array.isArray(show.bangumiAliases))
            return Promise.resolve();
        this.bangumiAliasRequests ||= new Map();
        let entry = this.bangumiAliasRequests.get(id);
        if (!entry || Date.now() - entry.at >= 300000) {
            const request = Promise.resolve().then(() => this.bgm().call("/v0/subjects/" + id)).then((subject) => Number(subject?.id) === id ? C.bangumiAliases(subject) : undefined).catch(() => undefined);
            entry = { at: Date.now(), request };
            this.bangumiAliasRequests.set(id, entry);
        }
        return entry.request.then(async (aliases) => {
            if (!aliases || Array.isArray(show.bangumiAliases) || this.disposed)
                return;
            show.bangumiAliases = aliases;
            await this.persist();
        }).catch((error) => C.record(this.state, show.title + " · 保存 Bangumi 别名失败：" + error.message));
    }
    async refreshMetadata() {
        const canceled = this.state.shows.filter((s) => s.cancelRemotePending);
        if (canceled.length && this.state.settings.bgmToken)
            try {
                const me = await this.bgm().call("/v0/me");
                for (const s of canceled) {
                    if (Date.now() - (s.cancelCheckAt || 0) < 60000)
                        continue;
                    s.cancelCheckAt = Date.now();
                    try {
                        await this.bgm().call(`/v0/users/${encodeURIComponent(me.username)}/collections/${s.id}`);
                    }
                    catch (e) {
                        if (/HTTP 404\b/.test(e.message)) {
                            s.cancelRemotePending = false;
                            C.record(this.state, `${s.title}：已确认 Bangumi 收藏已取消`);
                        }
                    }
                }
            }
            catch { /* ignore */ }
        const due = this.state.shows.filter((s) => !s.demo &&
            (s.status === 1 || s.status === 3 || s.subscription.enabled) &&
            Date.now() - (s.metadataAttempt || s.metadataAt || 0) >
                6 * 3600000);
        let cursor = 0;
        const worker = async () => {
            while (!this.disposed && cursor < due.length) {
                const s = due[cursor++];
                s.metadataAttempt = Date.now();
                try {
                    await this.updateEpisodes(s, false);
                }
                catch (e) {
                    s.metadataError = e.message;
                    C.record(this.state, s.title + " · 分集资料更新失败：" + e.message);
                    s.metadataAttempt = Date.now() - 5 * 3600000;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(3, due.length) }, worker));
        if (due.length)
            await this.persist();
        await this.refreshAccount();
    }
    async addWish(subject) {
        const existing = this.state.shows.find((s) => s.id === Number(subject.id));
        if (existing)
            return existing;
        const full = await this.bgm().call(`/v0/subjects/${subject.id}`);
        let episodes = [], error = "";
        try {
            episodes = await this.bgm().episodes(subject.id);
        }
        catch (e) {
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
    }
    cancelWish(s) {
        return this.confirm("取消想看", "取消本地想看并暂停订阅。Bangumi 公开 API 不提供删除收藏；已同步的想看需要在其条目页取消，插件会保留待确认提示。", () => this.run(async () => {
            if (s.subscription.enabled) {
                const next = { ...s.subscription, enabled: false };
                if (!next.backendId)
                    await this.ensureDownloader({ allowStart: true });
                await this.updateSubscriptionRule(s, next);
                s.subscription = next;
            }
            const pending = this.state.queue.some((j) => j.key === `collection:${s.id}`);
            this.state.queue = this.state.queue.filter((j) => j.showId !== s.id);
            s.status = 0;
            s.cancelRemotePending = !!s.lastSync || !pending;
            await this.persist();
        }));
    }
    searchModal() {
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
            let offset = 0, generation = 0, lastQuery = "";
            const load = async (reset = false) => {
                const keyword = q.value.trim();
                if (!keyword) {
                    new Notice("请输入关键词");
                    return;
                }
                if (reset || keyword !== lastQuery)
                    offset = 0;
                lastQuery = keyword;
                const g = ++generation;
                results.empty();
                results.createEl("p", { text: "搜索中…" });
                prev.disabled = next.disabled = true;
                try {
                    const page = searchPage(keyword, offset, sort.value, !!this.state.settings.bgmMirror && this.state.settings.bgmMirrorApi !== false);
                    const id = page.id;
                    const fetchResults = async () => id
                        ? { data: [await this.bgm().call("/v0/subjects/" + id)], total: 1 }
                        : await this.bgm().search(keyword, offset, sort.value);
                    const cacheKey = page?.key;
                    const data = this.queries ? await this.queries.get(cacheKey, fetchResults) : await fetchResults();
                    if (g !== generation || !results.isConnected || keyword !== q.value.trim())
                        return;
                    results.empty();
                    results.scrollTop = 0;
                    for (const s of data.data || []) {
                        if (s.type !== 2)
                            continue;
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
                        button(actions, "Bangumi", () => (this.suspendSearch(m),
                            this.openWebsite(`https://bgm.tv/subject/${s.id}`)));
                        button(actions, "番库", () => (this.suspendSearch(m),
                            this.openFanku(s).catch((e) => new Notice(e.message))));
                        for (const status of this.state.shows.some((x) => x.id === s.id)
                            ? []
                            : (this.state.settings.searchStatuses || [3]).filter((status) => [1, 3].includes(status)))
                            button(actions, C.STATUS[status], () => this.run(async () => {
                                const current = this.state.shows.find((x) => x.id === s.id);
                                if (current?.status === Number(status)) {
                                    this.removeShow(current);
                                    return;
                                }
                                const added = await this.addSearchStatus(s, Number(status));
                                this.focusShow(added);
                                for (const b of actions.querySelectorAll(".al-search-status")) {
                                    const chosen = b.textContent.replace("✓ ", "") === C.STATUS[status];
                                    b.classList.toggle("al-active", chosen);
                                    b.textContent = b.textContent.replace("✓ ", "");
                                }
                                this.notify("progress", `已设为${C.STATUS[status]}`);
                            }), "al-search-status");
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
                    label.setText(`第 ${Math.floor(offset / 20) + 1} 页 · 共 ${data.total || 0} 条`);
                    prev.disabled = offset === 0;
                    next.disabled = !!id || offset + 20 >= (data.total || 0);
                }
                catch (e) {
                    if (g === generation && results.isConnected) {
                        prev.disabled = offset === 0;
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
            q.addEventListener("input", () => {
                generation++;
                prev.disabled = next.disabled = true;
                results.empty();
                label.setText("");
            });
            q.onkeydown = (e) => {
                if (e.key === "Enter")
                    load(true);
            };
            sort.onchange = () => load(true);
        }).open();
    }
    async mikanDocument(url) {
        const r = await this.http.request(url);
        return new DOMParser().parseFromString(r.text, "text/html");
    }
    async __sourceSearchWithAliases(s, query) {
        const base = "https://mikanani.me";
        const api = async (path) => this.mikanApi ? this.mikanApi(path) : JSON.parse((await this.http.request(base + "/api/v1/" + path)).text);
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
                    if (!exact || item.bangumiId !== 0 || query.trim().length < 2)
                        continue;
                    const title = String(item.title || "").normalize("NFKC");
                    const name = title.match(/^\s*[\[【]([^\]】]{2,48})[\]】]/u)?.[1]?.trim();
                    if (!name || !/^[\p{L}\p{N} ._&+-]+$/u.test(name) || /^(?:\d+p|合集|搬运|整理搬运|新番)$/i.test(name))
                        continue;
                    const labels = [...title.matchAll(/[\[【]([^\]】]+)[\]】]/gu)].slice(1);
                    const leading = title.replace(/^\s*[\[【][^\]】]+[\]】]/u, "").split(" / ")[0].trim();
                    if (leading !== query.trim().normalize("NFKC") && !labels.some(m => m[1].split("/").some(t => t.trim() === query.trim().normalize("NFKC"))))
                        continue;
                    searched.set(name, { id: "search-" + name, name, searchOnly: true,
                        feed: base + "/RSS/Search?searchstr=" + encodeURIComponent(query.trim() + " " + name) });
                }
            }
            catch { /* ignore */ }
        }
        const matches = [];
        const pending = [];
        for (const id of [...candidates].slice(0, 16)) {
            try {
                const info = await api("bangumi/" + id);
                if (String(info.id) !== id || !info.bangumiUrl) {
                    pending.push(id);
                    continue;
                }
                const link = new URL(info.bangumiUrl);
                if (!["bgm.tv", "bangumi.tv", "chii.in"].includes(link.hostname) ||
                    link.pathname.replace(/\/$/, "") !== "/subject/" + s.id)
                    continue;
                const groups = new Map();
                for (const group of info.subtitleGroups || []) {
                    if (!Number.isSafeInteger(group.id) || group.id <= 0 || !group.name)
                        continue;
                    groups.set(group.id, { id: String(group.id), name: group.name,
                        feed: base + "/RSS/Bangumi?bangumiId=" + id + "&subgroupid=" + group.id });
                }
                if (groups.size)
                    return [{ id, groups: [...groups.values()] }];
                pending.push(id);
            }
            catch {
                pending.push(id);
            }
        }
        const fallback = () => [{ id: "search", groups: [...searched.values()] }];
        if (!candidates.size && searched.size)
            return fallback();
        const doc = await this.mikanDocument("https://mikanani.me/Home/Search?searchstr=" + encodeURIComponent(query));
        const ids = [
            ...new Set([...pending, ...[...doc.querySelectorAll("a[href]")]
                    .map((a) => a.getAttribute("href").match(/^\/Home\/Bangumi\/(\d+)/)?.[1])
                    .filter(Boolean).filter(id => !candidates.has(id))]),
        ].slice(0, 16);
        let failure;
        for (const id of ids) {
            let page;
            try {
                page = await this.mikanDocument("https://mikanani.me/Home/Bangumi/" + id);
            }
            catch (error) {
                if (/HTTP 404/.test(error.message))
                    continue;
                failure = error;
                C.record(this.state, `蜜柑候选条目 ${id} 读取失败：${error.message}`);
                continue;
            }
            const verified = [...page.querySelectorAll("a[href]")].some((a) => {
                try {
                    const u = new URL(a.getAttribute("href"));
                    return (["bgm.tv", "bangumi.tv", "chii.in"].includes(u.hostname) &&
                        u.pathname.replace(/\/$/, "") === `/subject/${s.id}`);
                }
                catch {
                    return false;
                }
            });
            if (!verified)
                continue;
            const groups = [];
            for (const a of page.querySelectorAll('a[href*="subgroupid="]')) {
                const u = new URL(a.getAttribute("href"), "https://mikanani.me");
                const gid = u.searchParams.get("subgroupid");
                if (groups.some((g) => g.id === gid))
                    continue;
                const parent = a.closest(".subgroup-text");
                const name = parent?.querySelector('a[href*="PublishGroup"]')?.textContent?.trim() ||
                    parent?.textContent?.trim().split("\n")[0] ||
                    `字幕组 ${gid}`;
                groups.push({ id: gid, name, feed: u.href });
            }
            matches.push({ id, groups });
        }
        if (!matches.some(match => match.groups.length) && searched.size)
            return fallback();
        if (!matches.some((match) => match.groups.length) && failure)
            throw Error("蜜柑条目核验失败：" + failure.message);
        return matches;
    }
    async findSources(show, query) {
        const names = C.sourceQueries(show, query);
        let failure;
        for (const name of names) {
            try {
                const sources = await sourceSearchWithAliases.call(this, show, name);
                if (sources.some((source) => source.groups.length))
                    return sources;
            }
            catch (err) {
                failure = err;
            }
        }
        if (failure)
            throw failure;
        return [];
    }
    runSubscriptionAction(show, action, fn) {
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
            }
            catch (error) {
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
    }
    toggleSubscription(show, onChanged) {
        const enabled = !show.subscription.enabled;
        return this.runSubscriptionAction(show, enabled ? "恢复订阅" : "暂停订阅", async () => {
            const next = { ...show.subscription, enabled };
            await this.installSubscription(show, next);
            show.subscription = next;
            await this.persist();
            onChanged?.();
            return `《${show.title}》的订阅已${enabled ? "恢复" : "暂停"}`;
        });
    }
    removeSubscriptionWithFeedback(show, onRemoved) {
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
    }
    subscriptionModal(s) {
        if (s.demo) {
            new Notice("演练条目不创建真实下载");
            return;
        }
        new Panel(this, "选择字幕组与版本", (el, m) => {
            m.modalEl.addClass("al-source-modal");
            const header = el.createDiv("al-source-header");
            const query = field(header, "资源名称", s.title || s.name);
            const output = el.createDiv("al-results");
            let gen = 0;
            const load = async () => {
                const current = ++gen;
                output.empty();
                output.createEl("p", { text: "正在核对来源与字幕组…" });
                try {
                    const sources = await this.findSources(s, query.value.trim());
                    if (current !== gen)
                        return;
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
                    const ranked = await rankFeeds(s, groups, single, feed => this.readFeed(feed), () => current === gen);
                    if (current !== gen)
                        return;
                    output.empty();
                    if (!ranked.length)
                        output.createEl("p", { text: "没有符合筛选条件的字幕组。" });
                    for (const item of ranked) {
                        const { group, articles: cachedArticles } = item;
                        const row = groupRow(output, item, single, this.state.settings.dateFormat);
                        button(row, "选择", () => this.run(async () => {
                            const articles = cachedArticles ?? await this.readFeed(group.feed);
                            new Panel(this, `${group.name} · 选择版本`, (body, modal) => {
                                modal.modalEl.addClass("al-version-modal");
                                const enabled = select(body, "下载", "1", {
                                    0: "暂存订阅",
                                    1: "自动下载",
                                });
                                const versions = body.createDiv("al-version-list");
                                const filtered = articles.filter((a) => {
                                    if (single && !C.singleTarget(s, a))
                                        return false;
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
                                            C.resolveEpisode({ ...s, subscription: { verifiedSubject: s.id } }, row.title));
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
                                        ...new Set(profile.rows
                                            .map((a) => C.resolveEpisode({ ...s, subscription: {} }, a.title))
                                            .filter(Boolean)
                                            .map((e) => e.ep || e.sort)),
                                    ].sort((a, b) => a - b);
                                    info.createEl("p", {
                                        text: single || specialOnly ? `${[...new Set(targets.map(t => t.label))].sort((a, b) => a === "正片" ? -1 : b === "正片" ? 1 : a.localeCompare(b, "zh", { numeric: true })).join("、")} · ${profile.rows.length} 个资源` : episodes.length
                                            ? `${C.episodeRanges(episodes)}集 · RSS 共 ${profile.rows.length} 个资源 · Bangumi 共 ${s.total || "待确认"} 集`
                                            : `RSS 共 ${profile.rows.length} 个资源 · 已识别 0 集 · Bangumi 共 ${s.total || "待确认"} 集`,
                                        cls: "al-muted",
                                    });
                                    for (const row of targets)
                                        info.createEl("p", { text: row.label + " · " + row.title, cls: "al-muted" });
                                    button(box, "订阅", () => this.runSubscriptionAction(s, "保存订阅", async () => {
                                        const eps = s.episodes
                                            .filter((e) => e.type === 0)
                                            .sort((a, b) => a.sort - b.sort);
                                        if (!eps.length)
                                            throw Error("尚无分集元数据，暂不能建立自动下载规则");
                                        const sample = profile.rows
                                            .map((a) => ({
                                            title: a.title,
                                            n: C.parseEpisode(a.title),
                                        }))
                                            .filter((a) => a.n !== null);
                                        const absolute = sample.every((a) => eps.some((e) => e.sort === a.n)), local = sample.every((a) => a.n >= 1 && a.n <= eps.length);
                                        const typed = sample.every((a) => /S\d+E\d+/i.test(a.title));
                                        if (!single && !specialOnly && (!sample.length ||
                                            (absolute &&
                                                local &&
                                                eps[0].sort !== 1 &&
                                                !typed) ||
                                            (!absolute && !local)))
                                            throw Error("资源编号存在歧义，自动下载未启用。需要来源提供明确季数或连续编号。");
                                        const numbering = single || specialOnly || typed || !absolute ? "local" : "absolute";
                                        const sub = {
                                            ...s.subscription,
                                            feed: group.feed,
                                            verifiedSubject: group.searchOnly ? undefined : s.id,
                                            specialTitles: single ? undefined : targets.filter(t => t.label.startsWith("SP ")).map(t => t.title),
                                            singleTargets: single || specialOnly ? targets.map(({ title, id }) => ({ title, id })) : undefined,
                                            singleTitles: single || specialOnly ? profile.rows.map(row => row.title) : undefined,
                                            keyword: "",
                                            group: "",
                                            quality: profile.tags.quality === "未标注"
                                                ? ""
                                                : profile.tags.quality,
                                            language: profile.tags.language === "简繁"
                                                ? "简繁"
                                                : profile.tags.language === "简中"
                                                    ? "简"
                                                    : profile.tags.language === "繁中"
                                                        ? "繁"
                                                        : "",
                                            exclude: "",
                                            start: numbering === "local" ? 1 : eps[0].sort,
                                            end: numbering === "local"
                                                ? eps.length
                                                : eps.at(-1).sort,
                                            numbering,
                                            enabled: enabled.value === "1",
                                            savePath: await this.showFolder(s, this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime")),
                                            rssUpdatedAt: latest || 0,
                                            profile: profile.tags,
                                            sourceGroup: group.name,
                                        };
                                        if (!single && !specialOnly && !sub.quality && !sub.language)
                                            throw Error("此版本缺少可用于筛选的画质或语言，请使用高级 RSS 配置");
                                        const valid = profile.rows.filter((a) => C.previewMatch(a.title, sub));
                                        if (!valid.length)
                                            throw Error("规则未匹配资源，未保存");
                                        if (s.subscription.feed &&
                                            s.subscription.feed !== sub.feed) {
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
                                    }), "mod-cta");
                                }
                            }).open();
                        }));
                    }
                }
                catch (e) {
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
                                if (selected.has(value))
                                    selected.delete(value);
                                else
                                    selected.add(value);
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
    }
    async autoConfigure(useSystemProxy = false) {
        const settings = this.state.settings;
        await this.ensureDownloader({ allowStart: true });
        const preferences = await this.qb().call("app/preferences");
        const local = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(settings.qbUrl || "http://127.0.0.1").hostname);
        if (!settings.downloadRoot || (local && !C.isLocalPath(settings.downloadRoot)))
            settings.downloadRoot = preferences.save_path || path.join(os.homedir(), "Videos", "Anime");
        if (C.isLocalPath(settings.downloadRoot))
            await fs.mkdir(settings.downloadRoot, { recursive: true });
        await this.qb().call("app/setPreferences", {
            json: JSON.stringify({
                rss_processing_enabled: true,
                rss_auto_downloading_enabled: true,
            }),
        });
        if (useSystemProxy && process.platform === "win32") {
            const registry = await new Promise((resolve, reject) => execFile("reg.exe", [
                "query",
                "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
            ], { windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out))));
            const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(registry);
            const address = registry
                .match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i)?.[1]
                ?.trim();
            const local = address?.match(/^(?:http=)?(127\.0\.0\.1|localhost):(\d+)$/i);
            if (enabled && local) {
                const qb = this.qb(), prefs = await qb.call("app/preferences");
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
            }
            else
                C.record(this.state, "未检测到启用的本机 HTTP 代理，保留下载器网络设置");
        }
        await this.persist();
        await this.checkConnections();
        return this.health;
    }
    async fankuCandidates(subject) {
        const q = (subject.name || subject.title || subject.name_cn)
            .replace(/第[一二三四五六七八九十0-9]+季|Season\s*\d+/gi, "")
            .trim();
        const doc = await this.mikanDocument("https://fankuhub.com/anime?q=" + encodeURIComponent(q));
        return [
            ...new Set([...doc.querySelectorAll('a[href^="/anime/"]')]
                .sort((a, b) => Number(b.textContent.includes(q)) -
                Number(a.textContent.includes(q)))
                .map((a) => a.getAttribute("href"))
                .filter((h) => /^\/anime\/[a-z0-9]+$/i.test(h))),
        ];
    }
    async resolveFanku(subject) {
        if (subject.fankuUrl)
            return subject.fankuUrl;
        const candidates = await this.fankuCandidates(subject);
        for (const candidate of candidates.slice(0, 12)) {
            const doc = await this.mikanDocument("https://fankuhub.com" + candidate);
            let detail = null;
            let flight = "";
            for (const script of doc.querySelectorAll("script")) {
                const text = script.textContent;
                const start = text.indexOf("self.__next_f.push(");
                if (start < 0)
                    continue;
                try {
                    const data = JSON.parse(text.slice(start + 19, -1));
                    if (typeof data[1] === "string")
                        flight += data[1];
                }
                catch { /* ignore */ }
            }
            const walk = (o) => {
                if (!o || typeof o !== "object")
                    return;
                if (o.detail?.id === candidate.split("/").at(-1))
                    detail = o.detail;
                for (const v of Object.values(o))
                    if (typeof v === "object")
                        walk(v);
            };
            for (const line of flight.split("\n"))
                try {
                    walk(JSON.parse(line.slice(line.indexOf(":") + 1)));
                }
                catch { /* ignore */ }
            const norm = (v) => String(v || "")
                .normalize("NFKC")
                .replace(/[\s\p{P}\p{S}]/gu, "")
                .toLowerCase();
            const exact = detail &&
                norm(detail.titleJa) === norm(subject.name) &&
                subject.date &&
                String(detail.airDate).slice(0, 10) === String(subject.date).slice(0, 10);
            if (exact ||
                [...doc.querySelectorAll("a[href]")].some((a) => {
                    try {
                        const u = new URL(a.getAttribute("href"));
                        return (["bgm.tv", "bangumi.tv", "chii.in"].includes(u.hostname) &&
                            u.pathname.replace(/\/$/, "") === `/subject/${subject.id}`);
                    }
                    catch {
                        return false;
                    }
                })) {
                subject.fankuUrl = "https://fankuhub.com" + candidate;
                const saved = this.state.shows.find((s) => s.id === Number(subject.id));
                if (saved) {
                    saved.fankuUrl = subject.fankuUrl;
                    await this.persist();
                }
                return subject.fankuUrl;
            }
        }
        throw Error("番库暂未找到可核对 Bangumi ID 的条目，已打开站内检索，可直接选择结果。");
    }
    webPanel(title, url) {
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
                if (e.errorCode !== -3)
                    new Notice("页面加载失败，可点击在浏览器打开");
            });
            m.modalEl.addClass("al-web-modal");
        }).open();
    }
    fankuModal(s) {
        return this.run(() => this.openFanku(s));
    }
    async cachedArticles(show, feeds) {
        const name = C.feedPath(show), url = show.subscription.feed;
        const live = feeds?.[name];
        if (live?.url === url && live.articles?.length)
            return live.articles.map(row => ({ ...row, url: row.torrentURL || row.url }));
        const { qbExe, qbProfile, qbUrl } = this.state.settings;
        if (!qbExe || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(qbUrl).hostname))
            return [];
        const root = path.join(qbProfile || path.join(path.dirname(qbExe), "profile"), "qBittorrent");
        const config = JSON.parse(await fs.readFile(path.join(root, "config", "rss", "feeds.json"), "utf8"));
        const feed = config[name];
        if (!feed || feed.url !== url)
            return [];
        const uid = String(feed.uid).replace(/[{}-]/g, "");
        if (!/^[a-f0-9]{32}$/i.test(uid))
            return [];
        const data = JSON.parse(await fs.readFile(path.join(root, "data", "rss", "articles", uid + ".json"), "utf8"));
        return Object.values(data).filter(row => row.title).map(row => ({ title: row.title, date: row.date, id: row.id, link: row.link, url: row.torrentURL }));
    }
    readFeed(url) {
        this.feedRequests ||= new Map();
        if (!this.feedRequests.has(url))
            this.feedRequests.set(url, this.fetchFeed(url).finally(() => this.feedRequests.delete(url)));
        return this.feedRequests.get(url);
    }
    async fetchFeed(url) {
        const r = await this.http.request(url);
        if (this.parseNativeFeed) {
            const parsed = await this.parseNativeFeed(r.text);
            if (parsed)
                return parsed;
        }
        const doc = new DOMParser().parseFromString(r.text, "application/xml");
        if (doc.querySelector("parsererror"))
            throw Error("RSS 数据格式错误");
        return [...doc.querySelectorAll("item")].map((item) => ({
            title: item.querySelector("title")?.textContent || "",
            date: item.querySelector("pubDate")?.textContent || "",
            url: item.querySelector("enclosure")?.getAttribute("url") ||
                item.querySelector("link")?.textContent?.match(/^magnet:\?\S+/i)?.[0] || "",
            link: item.querySelector("link")?.textContent || "",
            id: item.querySelector("guid")?.textContent || "",
            bangumiEpisodeId: [...item.children].find((node) => node.localName.toLowerCase() === "bangumiepisodeid")?.textContent?.trim(),
        }));
    }
    async rssReleaseHashes(article) {
        const url = article.url || article.torrentURL || article.link;
        const published = C.rssTorrentHash(url) || C.rssTorrentHash(article.link);
        if (published)
            return published.length === 64 ? [published, published.slice(0, 40)] : [published];
        if (!/^https?:\/\//i.test(url || ""))
            return [];
        this.rssMetainfo ||= new Map();
        if (this.rssMetainfo.has(url))
            return this.rssMetainfo.get(url);
        const pending = this.http.request(url).then((response) => torrentHashes(Buffer.from(response.arrayBuffer))).catch(() => {
            this.rssMetainfo.delete(url);
            return [];
        });
        if (this.rssMetainfo.size >= 128)
            this.rssMetainfo.delete(this.rssMetainfo.keys().next().value);
        this.rssMetainfo.set(url, pending);
        return pending;
    }
    rssFileBindings(show, cached) {
        return indexFeed(this, show, cached);
    }
    syncDownloadFiles() {
        return scanTasks(this);
    }
    async readDownloadFiles() {
        const settings = this.state.settings;
        const shows = new Map(this.state.shows.filter((show) => !show.demo && show.status > 0)
            .map((show) => [C.feedPath(show), show]));
        if (!shows.size)
            return;
        if (!this.engine && !settings.clearCompletedTasks && ![...shows.values()].some((show) => show.subscription.feed || allFiles(show).some((file) => file.hash && !file.localOnly)))
            return;
        const qb = this.qb();
        let tasks;
        try {
            tasks = await qb.call("torrents/info");
        }
        catch (error) {
            if (!isConnectionFailure(error.message))
                C.record(this.state, "读取下载任务失败：" + error.message);
            return;
        }
        if (!Array.isArray(tasks) || this.disposed || tasks.some(task => typeof task?.hash !== "string" || !task.hash))
            return;
        const active = new Set(tasks.map((task) => task.hash.toLowerCase()));
        const rssBindings = new Map();
        let feeds;
        const completed = [];
        const imported = [];
        for (const show of shows.values()) {
            for (const file of allFiles(show)) {
                if (!file.hash || file.localOnly || file.remotePath || active.has(file.hash.toLowerCase()))
                    continue;
                if (file.progress === 1)
                    file.localOnly = true;
                else if (file.episodeId) {
                    const episode = show.episodes.find((episode) => episode.id === file.episodeId);
                    if (episode)
                        episode.files = episode.files.filter((item) => item !== file);
                }
                else
                    show.unmatched = show.unmatched.filter((item) => item !== file);
            }
        }
        for (const task of tasks) {
            const show = shows.get(task.category);
            const canClear = !this.localAutoScan && settings.clearCompletedTasks && !/checking|moving|allocating/i.test(task.state) &&
                (task.progress >= 1 || (task.state === "missingFiles" && task.completion_on > 0));
            if (!show)
                continue;
            try {
                if (!task.save_path || !C.isLocalPath(C.localPath(task.save_path, settings)))
                    continue;
                const list = await qb.files(task.hash);
                if (!Array.isArray(list) || !list.length || this.disposed)
                    continue;
                const videos = taskVideos(list);
                if (!videos?.length)
                    continue;
                if (this.taskFiles)
                    await this.taskFiles(show, task.hash, videos);
                if (this.disposed)
                    return;
                const identified = await identifyDownload(this, show, task, videos, async (feed) => {
                    feeds ||= qb.call("rss/items?withData=true").catch(() => null);
                    const key = JSON.stringify([task.category, feed]);
                    if (!rssBindings.has(key)) {
                        const cached = (await feeds)?.[task.category];
                        if (show.subscription.feed !== feed || this.disposed)
                            return new Map();
                        rssBindings.set(key, this.rssFileBindings(show, cached));
                    }
                    return rssBindings.get(key);
                });
                if (!identified)
                    continue;
                const files = C.mergeFiles(show, [identified], [list], settings).filter((file) => file.hash === task.hash);
                for (const file of files) {
                    if (file.progress !== 1) {
                        file.localExists = undefined;
                        continue;
                    }
                    const stat = C.isLocalPath(file.path) && await fs.stat(file.path).catch(() => null);
                    const identity = stat && C.localMediaIdentity(stat);
                    file.localExists = !!stat?.isFile() && stat.size > 0 && (!file.size || stat.size === file.size) &&
                        (!file.localIdentity || !identity || file.localIdentity === identity);
                    if (file.localExists && identity)
                        file.localIdentity = identity;
                    const owner = this.state.shows.flatMap((item) => item.episodes.flatMap((episode) => (episode.files || []).map((media) => ({ show: item, episode, media })))).find(({ media }) => media !== file && !media.remotePath && media.localExists !== false &&
                        ((file.localIdentity && file.localIdentity === media.localIdentity) ||
                            C.mediaPathKey(media.path) === C.mediaPathKey(file.path)));
                    if (!owner)
                        continue;
                    const episode = show.episodes.find((item) => item.id === file.episodeId);
                    if (episode)
                        episode.files = episode.files.filter((media) => media !== file);
                    if (file.localExists && owner.show === show && !owner.media.hash && identity === owner.media.localIdentity &&
                        (!episode || episode.id === owner.episode.id)) {
                        owner.episode.files = owner.episode.files.filter((media) => media !== owner.media);
                        Object.assign(file, { episodeId: owner.episode.id, danmakuPath: owner.media.danmakuPath, danmakuOptions: owner.media.danmakuOptions });
                        show.unmatched = show.unmatched.filter((media) => media !== file);
                        owner.episode.files.push(file);
                    }
                    else {
                        file.episodeId = null;
                        if (!show.unmatched.includes(file))
                            show.unmatched.push(file);
                    }
                }
                for (const file of files)
                    C.rememberMedia(show, file, file.episodeId);
                if (this.taskFiles)
                    await this.taskFiles(show, task.hash, videos, true);
                if (canClear && verifiedTaskFiles(show, videos, files)) {
                    completed.push(task.hash);
                    imported.push(...files);
                }
            }
            catch (error) {
                C.record(this.state, `${show.title} · 读取下载文件失败：${error.message}`);
            }
        }
        if (!completed.length || this.disposed)
            return;
        await this.persist();
        if (this.disposed)
            return;
        try {
            await qb.call("torrents/delete", { hashes: completed.join("|"), deleteFiles: "false" });
            for (const file of imported)
                file.localOnly = true;
            C.record(this.state, `已清除 ${completed.length} 个已完成的下载任务，保留文件`);
        }
        catch (error) {
            C.record(this.state, `自动清除下载任务失败：${error.message}`);
        }
    }
    async downloadRelease(s, article, allowStart = false, episodeId, expectedSubscription) {
        const obsolete = () => this.disposed || expectedSubscription && (s.subscription !== expectedSubscription ||
            !expectedSubscription.enabled || !this.state.shows.includes(s) || !s.episodes.some(e => e.id === episodeId &&
            !e.watched && !e.skipBackfill && !e.files?.some(f => f.localExists !== false)));
        if (obsolete())
            return;
        if (!article.url)
            throw Error("资源没有 torrent 地址");
        const url = new URL(article.url);
        if (!["https:", "http:", "magnet:"].includes(url.protocol) || url.username || url.password)
            throw Error("无效种子地址");
        const ep = s.episodes.find((episode) => episode.id === episodeId);
        if (!ep)
            throw Error("无法确定集数，已阻止下载");
        const explicit = C.rssEpisodeId(s, article);
        if (explicit === null || (explicit && explicit !== ep.id))
            throw Error("来源标注的分集与选定分集不一致");
        let magnet = url.protocol === "magnet:";
        let bytes = null;
        if (!magnet) {
            try {
                bytes = Buffer.from((await this.http.request(url.href)).arrayBuffer);
            }
            catch (error) {
                if (!article.hash || url.hostname !== "mikanani.me" || C.rssTorrentHash(url.href) !== article.hash || !/^[a-f0-9]{40}$/.test(article.hash))
                    throw error;
                magnet = true;
            }
        }
        const hashes = magnet ? await this.rssReleaseHashes(article) : torrentHashes(bytes);
        if (!hashes.length)
            throw Error("种子缺少有效的下载哈希");
        if (article.hash && !hashes.includes(String(article.hash).toLowerCase()))
            throw Error("蜜柑资源与实际种子哈希不一致");
        if (obsolete())
            return;
        await this.ensureDownloader({ allowStart });
        if (obsolete())
            return;
        const tag = C.episodeDownloadTag(s.id, ep.id);
        const taskTags = C.isSingleRelease(s, article.title, ep.id)
            ? `${tag},${C.SINGLE_EPISODE_TASK_TAG}`
            : tag;
        const qb = this.qb();
        const saved = allFiles(s).filter((file) => file.hash && hashes.includes(file.hash.toLowerCase()));
        if (saved.some((file) => file.episodeId && file.episodeId !== ep.id))
            throw Error("此资源已绑定到其他分集");
        if (saved.some((file) => file.episodeId === ep.id && file.localOnly && file.localExists !== false))
            throw Error("此资源已经下载并绑定到本集");
        const tasks = await qb.call("torrents/info");
        if (obsolete())
            return;
        const existing = tasks.find((task) => torrentTaskHashes(task).some((hash) => hashes.includes(hash)));
        if (existing) {
            if (existing.category !== C.feedPath(s))
                throw Error("此资源已在其他下载分类中");
            const tags = (existing.tags || "").split(",").map((value) => value.trim()).filter((value) => /^AniLink-\d+-Episode-\d+$/.test(value));
            if (tags.some((value) => value !== tag))
                throw Error("此资源已绑定到其他分集");
            if (tags.includes(tag) && expectedSubscription) {
                if (!s.releaseBindings?.[existing.hash.toLowerCase()]) {
                    C.rememberRelease(s, hashes, ep.id, taskTags !== tag);
                    await this.taskReceipt?.(s.id, hashes, ep.id, taskTags !== tag);
                    await this.persist();
                }
                return existing.save_path;
            }
            if (tags.includes(tag))
                throw Error("此资源已在下载队列");
            await qb.call("torrents/addTags", { hashes: existing.hash, tags: taskTags });
            C.rememberRelease(s, hashes, ep.id, taskTags !== tag);
            await this.taskReceipt?.(s.id, hashes, ep.id, taskTags !== tag);
            await this.syncDownloadFiles();
            await this.persist();
            new Notice("此资源已在下载队列，已记录本集绑定");
            return existing.save_path;
        }
        const folder = await this.showFolder(s, this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime"));
        await fs.mkdir(folder, { recursive: true });
        const cats = await qb.call("torrents/categories");
        if (!cats[C.feedPath(s)])
            await qb.call("torrents/createCategory", {
                category: C.feedPath(s),
                savePath: folder,
            });
        if (obsolete())
            return;
        await this.reserveRelease?.(s.id, hashes, ep.id, taskTags !== tag);
        if (!await C.submitDownload(this.http, qb, this.state.settings.qbUrl, folder, C.feedPath(s), taskTags, !allowStart && !!s.subscription.addPaused, magnet ? (url.protocol === "magnet:" ? url.href : "magnet:?xt=urn:btih:" + article.hash) : null, bytes, obsolete))
            return;
        C.rememberRelease(s, hashes, ep.id, taskTags !== tag);
        await this.taskReceipt?.(s.id, hashes, ep.id, taskTags !== tag);
        if (allowStart)
            delete ep.skipBackfill;
        C.record(this.state, `${s.title}：已开始下载本季第 ${ep.ep || ep.sort} 集`);
        await this.persist();
        if (allowStart && !this.managedSubmission)
            await this.refresh(false);
        return folder;
    }
    async downloadEpisode(s, e) {
        if (!s.subscription.feed) {
            this.subscriptionModal(s);
            return;
        }
        const releases = (await this.readFeed(s.subscription.feed)).filter((article) => {
            const explicit = C.rssEpisodeId(s, article);
            const target = subscriptionEpisodeId(s, article);
            if ((s.subscription.singleTitles?.length || e.type === 1 || s.episodes.some(ep => ep.type === 1 && ep.id === target)) && target !== e.id)
                return false;
            return article.url && (explicit === undefined || explicit === e.id) &&
                C.previewMatch(article.title, s.subscription, !explicit && e.type !== 1);
        });
        const suggested = releases.filter((article) => (C.rssEpisodeId(s, article) || C.resolveEpisode(s, article.title)?.id) === e.id);
        if (!releases.length)
            throw Error("选定版本暂无这一集，可在订阅中更换字幕组或版本");
        new Panel(this, e.type === 1 ? `下载 SP ${e.sort}` : `下载本季第 ${e.ep || e.sort} 集`, (el, m) => {
            el.createEl("p", { text: "保存到 " + this.state.settings.downloadRoot });
            const addRelease = (parent, row) => button(parent, row.title, () => this.run(async () => {
                await this.downloadRelease(s, row, true, e.id);
                m.close();
            }));
            for (const row of suggested)
                addRelease(el, row);
            const others = releases.filter((row) => !suggested.includes(row));
            if (others.length) {
                const details = el.createEl("details", { attr: suggested.length ? {} : { open: "" } });
                details.createEl("summary", { text: "其他资源，选择前请核对集数" });
                for (const row of others)
                    addRelease(details, row);
            }
        }).open();
    }
    async restoreOfflineTasks(show) {
        const files = (show.unmatched || []).filter(f => f.localOnly && !f.hash && f.localIdentity && f.localExists);
        if (!files.length)
            return;
        const rows = show.subscription?.feed ? await this.cachedArticles(show).catch(() => []) : [];
        const saved = new Set(Object.keys(show.torrentBindings || {}).filter(k => /^[a-f0-9]{40}:\d+$/.test(k)).map(k => k.split(":")[0]));
        const recorded = Object.entries(show.releaseBindings || {}).filter(([hash, record]) => /^[a-f0-9]{40}$/i.test(hash) && record?.id);
        if (this.engine && show.id > 0) {
            const receipts = await this.engine.call("subjectReceipts", { subject: show.id }).catch(() => []);
            for (const [hash, id] of receipts)
                if (!Object.hasOwn(show.releaseBindings || {}, hash))
                    recorded.push([hash, { id }]);
        }
        if (!rows.length && !saved.size && !recorded.length)
            return;
        const { qbProfile, qbExe } = this.state.settings;
        const roots = qbProfile ? [qbProfile] : [qbExe && path.join(path.dirname(qbExe), "profile"), process.env.LOCALAPPDATA];
        const backups = roots.filter(Boolean).map(dir => path.join(dir, "qBittorrent", "data", "BT_backup"));
        const hashes = new Map();
        for (const row of rows) {
            const hash = C.rssTorrentHash(row.url) || C.rssTorrentHash(row.link);
            if (!hash || !/^[a-f0-9]{40}$/i.test(hash))
                continue;
            const id = C.releaseEpisode(show, row);
            hashes.set(hash, hashes.has(hash) && hashes.get(hash) !== id ? null : id);
        }
        for (const [hash, record] of recorded) {
            const key = hash.toLowerCase();
            if (!hashes.has(key))
                hashes.set(key, record.id);
            else if (hashes.get(key) !== record.id)
                hashes.set(key, null);
        }
        for (const hash of saved)
            if (!hashes.has(hash))
                hashes.set(hash, null);
        for (const [hash, id] of hashes) {
            const ep = id && show.episodes.find(e => e.id === id);
            if (this.disposed)
                return;
            if (!ep && !saved.has(hash))
                continue;
            try {
                let filename;
                for (const dir of backups) {
                    const candidate = path.join(dir, hash + ".torrent");
                    if ((await fs.stat(candidate).catch(() => null))?.isFile()) {
                        filename = candidate;
                        break;
                    }
                }
                if (!filename)
                    continue;
                if ((await fs.stat(filename)).size > 16777216)
                    continue;
                const meta = {};
                if (torrentHashes(await fs.readFile(filename), meta)[0] !== hash)
                    continue;
                const block = meta["piece length"];
                if (!Number.isSafeInteger(block) || block < 1 || block > 33554432 ||
                    !meta.length || meta.pieces?.length !== 20 * Math.ceil(meta.length / block))
                    continue;
                const conflict = show.releaseBindings?.[hash] && show.releaseBindings[hash].id !== id;
                const entries = meta.pack || [{ size: meta.length, index: 0, offset: 0 }];
                const variant = ep && !conflict && rows.some(row => (C.rssTorrentHash(row.url) || C.rssTorrentHash(row.link)) === hash &&
                    /(?:TV|放送).*?(?:无修|無修|解除|uncensored)/i.test(row.title) && C.isSingleRelease(show, row.title, id));
                let joined;
                for (const entry of entries) {
                    const prior = allFiles(show).filter(f => f.hash === hash && f.index === entry.index);
                    if (prior.length > 1 || prior.some(f => f.localExists !== false || f.remotePath || f.progress !== 1))
                        continue;
                    const binding = show.torrentBindings?.[hash + ":" + entry.index];
                    if (binding?.size && binding.size !== entry.size)
                        continue;
                    if (conflict && !binding)
                        continue;
                    if (meta.pack && (!variant || entries.length !== 2) && !binding)
                        continue;
                    const target = binding ? show.episodes.find(e => e.id === binding.id) : ep;
                    if (!target || !entry.size)
                        continue;
                    const matches = [];
                    const end = entry.offset + entry.size;
                    const nextOffset = entries[entry.index + 1]?.offset ?? meta.length;
                    if (!entry.digest && (entry.offset % block || (end % block && nextOffset < meta.length && nextOffset < Math.ceil(end / block) * block))) {
                        joined ??= verifyJoinedPieces(this, meta, [
                            ...files.filter(f => !f.hash),
                            ...allFiles(show).filter(f => f.hash === hash),
                        ]);
                        const verified = (await joined)?.get(entry.size);
                        if (verified && !verified.hash && files.includes(verified))
                            matches.push(verified);
                    }
                    else
                        for (const file of files) {
                            if (file.hash || (await fs.stat(file.path).catch(() => null))?.size !== entry.size)
                                continue;
                            const handle = await fs.open(file.path, "r");
                            try {
                                const next = entries.find(item => item.index === entry.index + 1);
                                const tail = entry.size % block;
                                const padded = tail && entry.offset + entry.size < meta.length &&
                                    (next?.offset ?? meta.length) >= entry.offset + entry.size + block - tail;
                                const buffer = Buffer.alloc(padded ? block : Math.min(block, entry.size));
                                const aligned = entry.offset % block === 0 && (!tail || padded || entry.offset + entry.size === meta.length);
                                const digest = !aligned && entry.digest?.length === 20 ? crypto.createHash("sha1") : null;
                                if (!digest && !aligned)
                                    continue;
                                let offset = 0;
                                while (offset < entry.size && !this.disposed) {
                                    const count = Math.min(block, entry.size - offset);
                                    if ((await handle.read(buffer, 0, count, offset)).bytesRead !== count)
                                        break;
                                    if (padded && count < block)
                                        buffer.fill(0, count);
                                    const chunk = buffer.subarray(0, padded && aligned ? block : count);
                                    if (digest)
                                        digest.update(chunk);
                                    else {
                                        const index = 20 * ((entry.offset + offset) / block);
                                        if (!crypto.createHash("sha1").update(chunk).digest().equals(meta.pieces.subarray(index, index + 20)))
                                            break;
                                    }
                                    offset += count;
                                }
                                if (offset === entry.size && (!digest || digest.digest().equals(entry.digest)) &&
                                    C.localMediaIdentity(await handle.stat()) === file.localIdentity)
                                    matches.push(file);
                            }
                            finally {
                                await handle.close();
                            }
                        }
                    const file = matches[0];
                    if (matches.length !== 1 || !show.unmatched.includes(file) || !show.episodes.includes(target) ||
                        this.disposed || C.localMediaIdentity(await fs.stat(file.path)) !== file.localIdentity)
                        continue;
                    Object.assign(file, { hash, index: entry.index, size: entry.size, episodeId: target.id, localOnly: false });
                    if (prior.length) {
                        if (!target.files.includes(prior[0]) || prior[0].localExists !== false)
                            continue;
                        Object.assign(prior[0], file, { unavailable: false });
                    }
                    else
                        target.files.push(file);
                    show.unmatched = show.unmatched.filter(f => f !== file);
                    C.rememberMedia(show, file, target.id);
                    if (ep && target === ep && (!meta.pack || variant))
                        C.rememberRelease(show, [hash], id, true);
                    C.record(this.state, show.title + " · 已通过种子校验恢复分集 " + target.id);
                }
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    C.record(this.state, show.title + " · 离线任务校验失败：" + error.message);
            }
        }
    }
    ani() {
        return new AniRssClient(this);
    }
    ab() {
        return new AutoBangumiClient(this);
    }
    async updateSubscriptionRule(s, sub) {
        if (sub.backend === "ani" && sub.backendId)
            return this.ani().enable(sub.backendId, !!sub.enabled);
        if (sub.backend === "ab" && sub.backendId)
            return this.ab().enable(sub.backendId, !!sub.enabled);
        return this.qb().setRule(s, sub);
    }
    async removeManagedSubscription(s) {
        const sub = s.subscription;
        if (sub.backend === "ani" && sub.backendId)
            await this.ani().remove(sub.backendId);
        else if (sub.backend === "ab" && sub.backendId)
            await this.ab().remove(sub.backendId);
        await this.qb().removeSubscription(s);
    }
    async __settingsInstallSubscription(s, sub) {
        await this.ensureDownloader({ allowStart: true });
        const backend = sub.backend || this.state.settings.defaultBackend || "native";
        if (backend === "native") {
            await this.qb().install(s, sub);
            await this.armIdleShutdown();
            delete s.rssError;
            delete s.ruleError;
            return;
        }
        if (sub.feed !== s.subscription.feed && sub.backendId)
            throw Error("请先移除旧订阅，再更换来源");
        const native = { ...sub, enabled: false };
        await this.qb().install(s, native);
        await this.armIdleShutdown();
        const result = await (backend === "ani" ? this.ani() : this.ab()).install(s, sub);
        Object.assign(sub, result);
        delete s.rssError;
        delete s.ruleError;
    }
    async installSubscription(show, sub) {
        await this.backgroundTasks?.get("清理完结订阅 " + show.id);
        await this.prepareRevisions(show, sub);
        const result = await settingsInstallSubscription.call(this, show, sub);
        delete show.pendingFeedRemoval;
        return result;
    }
    backendModal() {
        new Panel(this, "追番后端", (el, m) => {
            el.createEl("p", {
                text: "每部番剧由一个后端管理。ANI-RSS 提供订阅、备用源和洗版；AutoBangumi 提供解析、整理和媒体库功能。",
            });
            const preferred = select(el, "新订阅默认后端", this.state.settings.defaultBackend || "native", { ani: "ANI-RSS", ab: "AutoBangumi", native: "qBittorrent 原生 RSS" });
            button(el, "保存默认后端", () => this.run(async () => {
                this.state.settings.defaultBackend = preferred.value;
                await this.persist();
                new Notice("默认后端已保存");
            }));
            for (const [label, urlKey, tokenKey, fallback, connect] of [
                ["ANI-RSS", "aniUrl", "aniKey", "http://127.0.0.1:7789", () => this.ani()],
                ["AutoBangumi", "abUrl", "abToken", "http://127.0.0.1:7892", () => this.ab()],
            ]) {
                el.createEl("h3", { text: label });
                const url = field(el, "服务地址", this.state.settings[urlKey] || fallback);
                const token = field(el, label === "ANI-RSS" ? "API Key" : "API Token", this.state.settings[tokenKey], "password");
                button(el, "保存并测试连接", () => this.run(async () => {
                    const address = new URL(url.value.trim() || fallback);
                    if (!["http:", "https:"].includes(address.protocol) || address.username || address.password || address.search || address.hash)
                        throw Error("请输入不含账号、查询参数或片段的 HTTP(S) 服务地址");
                    this.state.settings[urlKey] = C.baseUrl(address.href);
                    this.state.settings[tokenKey] = token.value.trim();
                    await this.persist();
                    await connect().list();
                    new Notice(label + " 连接正常");
                }));
            }
            button(el, "内嵌 ANI-RSS 完整管理页面", () => this.webPanel("ANI-RSS", this.state.settings.aniUrl || "http://127.0.0.1:7789"));
            button(el, "内嵌 AutoBangumi 完整管理页面", () => this.webPanel("AutoBangumi", this.state.settings.abUrl || "http://127.0.0.1:7892"));
            for (const s of this.state.shows.filter((s) => s.subscription.feed)) {
                const row = el.createDiv("al-result");
                row.createEl("strong", { text: s.title });
                row.createEl("p", {
                    text: `当前：${s.subscription.backend || "native"} · ${s.subscription.enabled ? "启用" : "暂停"}`,
                });
                for (const [key, label] of [
                    ["ani", "ANI-RSS"],
                    ["ab", "AutoBangumi"],
                ])
                    button(row, "用 " + label + " 解析 RSS", () => this.run(async () => {
                        const data = await (key === "ani" ? this.ani() : this.ab()).parse(s, s.subscription);
                        new Panel(this, label + " 解析结果", (body) => body.createEl("pre", { text: JSON.stringify(data, null, 2) })).open();
                    }));
                button(row, "交给默认后端管理", () => this.runSubscriptionAction(s, "建立后端订阅", async () => {
                    if (s.subscription.backendId)
                        throw Error("此订阅已由后端管理，换后端前请先移除订阅");
                    const sub = {
                        ...s.subscription,
                        backend: preferred.value,
                        enabled: false,
                        backendId: undefined,
                    };
                    await this.installSubscription(s, sub);
                    s.subscription = sub;
                    await this.persist();
                    return "后端订阅已建立，保持暂停；可在订阅页启用";
                }));
            }
        }).open();
    }
    background(key, fn) {
        this.backgroundTasks ??= new Map();
        if (this.backgroundTasks.has(key))
            return this.backgroundTasks.get(key);
        const task = Promise.resolve()
            .then(fn)
            .catch(async (e) => {
            if (!this.disposed) {
                C.record(this.state, `${key}失败：${e.message}`);
                await this.persist();
            }
        })
            .finally(() => {
            this.backgroundTasks.delete(key);
            if (!this.disposed)
                this.redraw(true);
        });
        this.backgroundTasks.set(key, task);
        this.redraw(true);
        return task;
    }
    syncBangumi() {
        if (this.accountPromise)
            return this.accountPromise;
        this.accountPromise = this.pullAccount().finally(() => {
            this.accountPromise = null;
            this.accountProgress = "";
            if (!this.disposed)
                this.redraw();
        });
        return this.accountPromise;
    }
    async __pullLocalFirst() {
        if (!this.state.settings.bgmToken)
            throw Error("请先填写 Bangumi Token");
        await this.sync();
        const bgm = this.bgm(), me = await bgm.call("/v0/me");
        const rows = await bgm.pages(`/v0/users/${encodeURIComponent(me.username)}/collections?subject_type=2`);
        if (this.disposed)
            return;
        let done = 0;
        const errors = [];
        const pending = (id) => this.state.queue.some((j) => j.showId === id);
        const revision = (s) => JSON.stringify([
            s.status,
            s.rate,
            s.comment,
            s.private,
            s.localRevision || 0,
        ]);
        for (let start = 0; start < rows.length; start += 4) {
            if (this.disposed)
                return;
            await Promise.all(rows.slice(start, start + 4).map(async (row) => {
                const id = Number(row.subject_id);
                if (pending(id))
                    return;
                let s = this.state.shows.find((s) => s.id === id);
                if (!s) {
                    s = C.newShow({ ...row.subject, id }, []);
                    this.state.shows.push(s);
                }
                const before = revision(s);
                let states;
                try {
                    const due = !s.progressAt || Date.now() - s.progressAt > 5 * 60000;
                    if (due) {
                        const progress = await bgm.pages(`/v0/users/-/collections/${id}/episodes`);
                        states = new Map(progress.map((r) => [r.episode.id, r.type]));
                    }
                    if (!s.episodes.length)
                        await this.updateEpisodes(s);
                }
                catch (e) {
                    errors.push(`${s.title}：${e.message}`);
                }
                if (this.disposed || pending(id) || revision(s) !== before)
                    return;
                Object.assign(s, {
                    status: row.type,
                    rate: row.rate || 0,
                    comment: row.comment || "",
                    private: !!row.private,
                    lastSync: Date.now(),
                    remoteMissing: false,
                });
                if (states) {
                    for (const e of s.episodes)
                        if (states.has(e.id))
                            e.watched = states.get(e.id) === 2;
                    s.progressAt = Date.now();
                }
                done++;
            }));
            this.accountProgress = `同步 ${Math.min(start + 4, rows.length)} / ${rows.length}`;
            this.redraw();
        }
        if (this.disposed)
            return;
        const ids = new Set(rows.map((r) => Number(r.subject_id)));
        for (const s of this.state.shows)
            if (!ids.has(s.id) && !pending(s.id) && s.lastSync) {
                s.status = 0;
                s.remoteMissing = true;
            }
        this.state.lastAccountSync = Date.now();
        this.state.accountSyncError = errors.length
            ? `${errors.length} 部分集暂未更新`
            : "";
        C.record(this.state, `Bangumi 已同步 ${done} 部${errors.length ? "；" + errors.length + " 部分集失败，保留原记录" : ""}`);
        await this.persist();
        return done;
    }
    async pullAccount() {
        if (this.importPolicy === "remote")
            return pullLocalFirst.call(this);
        if (!this.state.settings.bgmToken)
            throw Error("请先填写 Bangumi Token");
        if (this.state.settings.bgmConflictPolicy !== "remote")
            await this.sync();
        const bgm = this.bgm(), me = await bgm.call("/v0/me");
        if (me?.username)
            this.state.bgmAccountId = "bgm:" + me.username;
        const rows = await bgm.pages(`/v0/users/${encodeURIComponent(me.username)}/collections?subject_type=2`);
        let added = 0;
        const conflicts = [];
        const hidden = new Set(this.state.hiddenShows || []);
        for (const row of rows) {
            const id = Number(row.subject_id);
            if (hidden.has(id))
                continue;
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
            }
            else if (JSON.stringify(fieldsOf(s)) !== JSON.stringify(remote)) {
                s.remoteConflict = remote;
                if (this.state.settings.bgmConflictPolicy === "remote") {
                    Object.assign(s, remote);
                    this.state.queue = this.state.queue.filter((job) => job.showId !== s.id || job.kind !== "collection");
                    s.remoteConflict = null;
                    s.syncBase = remote;
                }
                else if (this.state.settings.bgmConflictPolicy === "local") {
                    C.queueJob(this.state, { key: "collection:" + s.id, kind: "collection", showId: s.id, payload: { type: s.status, rate: s.rate, comment: s.comment, private: s.private } });
                    s.remoteConflict = null;
                }
                conflicts.push(id);
            }
            else {
                s.remoteConflict = null;
                s.syncBase = remote;
            }
        }
        this.state.lastAccountSync = Date.now();
        this.state.accountSyncError = "";
        await this.persist();
        this.redraw();
        return added;
    }
    __settingsUnload() {
        this.disposed = true;
        for (const panel of this.panels || [])
            panel.close();
    }
    onunload() {
        for (const job of this.danmakuJobs?.values() || [])
            if (!job.running)
                job.resolve();
        this.danmakuJobs?.clear();
        for (const cache of [this.aniclipCache, this.biliUploaderCache, this.biliSearchCache, this.rssBindingFeedCache])
            cache?.clear();
        this.exitSyncRunning = true;
        const finish = async () => {
            await this.cleanupChain;
            if (this.state.settings.bgmSyncExit !== false && this.state.settings.bgmToken) {
                try {
                    await this.pullAccount();
                    await this.sync();
                }
                catch (error) {
                    C.record(this.state, "退出同步失败：" + error.message);
                }
            }
            if ((this.state.settings.logRetention || "session") === "session")
                this.state.events = [];
            await this.saveChain;
            await this.saveData(JSON.parse(JSON.stringify(this.state)));
        };
        this.settingsUnloadTask = finish().finally(() => { this.exitSyncRunning = false; });
        this.settingsUnloadTask.catch((error) => console.error("AniLink 退出保存失败", error));
        settingsUnload.call(this);
    }
    sync() {
        if (this.syncPromise)
            return this.syncPromise;
        this.syncPromise = (async () => {
            const token = this.state.settings.bgmToken;
            if (!token)
                return;
            const cooldown = Number(this.state.bgmCooldownUntil || 0);
            if (cooldown > Date.now()) {
                window.clearTimeout(this.pushRetryTimer);
                this.pushRetryTimer = window.setTimeout(() => {
                    if (!this.disposed)
                        this.background("重试推送", () => this.sync());
                }, Math.max(1000, cooldown - Date.now()));
                this.pushRetryTimer.unref?.();
                this.register(() => window.clearTimeout(this.pushRetryTimer));
                return;
            }
            const currentAccount = this.state.bgmAccountId || bgmAccountTag(token);
            const failed = new Set();
            let failure = "";
            for (let pass = 0; pass < 5; pass++) {
                const jobs = this.state.queue.filter((job) => !failed.has(job.showId) &&
                    (!job.account || job.account === currentAccount));
                if (!jobs.length)
                    break;
                for (const job of jobs) {
                    if ((this.disposed && !this.exitSyncRunning) || this.state.settings.bgmToken !== token)
                        return;
                    if (failed.has(job.showId) || !this.state.queue.includes(job))
                        continue;
                    const version = job.revision, snapshot = JSON.parse(JSON.stringify(job));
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
                        if (this.state.settings.bgmToken !== token)
                            return;
                        const s = this.state.shows.find((s) => s.id === job.showId);
                        if (job.revision === version)
                            this.state.queue = this.state.queue.filter((x) => x !== job);
                        if (s)
                            s.lastSync = Date.now();
                        if (s && job.kind === "collection") {
                            s.syncBase = {
                                ...(s.syncBase || {}),
                                ...Object.fromEntries(Object.entries(snapshot.payload).map(([k, v]) => [
                                    k === "type" ? "status" : k,
                                    v,
                                ])),
                            };
                        }
                        this.state.lastPush = Date.now();
                        this.state.syncError = failure;
                    }
                    catch (e) {
                        if (this.state.settings.bgmToken !== token)
                            return;
                        if (job.revision !== version)
                            continue;
                        job.account ||= currentAccount;
                        const status = bgmHttpStatus(e);
                        failed.add(job.showId);
                        job.attempts++;
                        const msg = status === 401
                            ? "Bangumi 授权已过期或 Token 无效 (401)，请重新登录"
                            : status === 429
                                ? "Bangumi 请求过于频繁 (429)，已暂停本轮推送并延后重试"
                                : e.message;
                        failure = msg;
                        job.error = msg;
                        this.state.syncError = msg;
                        if (status === 401) {
                            await this.persist();
                            return;
                        }
                        const delay = status === 429
                            ? bgmRetryAfterMs(e)
                            : Math.min(300000, 15000 * 2 ** Math.min(job.attempts - 1, 5));
                        if (status === 429)
                            this.state.bgmCooldownUntil = Date.now() + delay;
                        window.clearTimeout(this.pushRetryTimer);
                        this.pushRetryTimer = window.setTimeout(() => {
                            if (!this.disposed)
                                this.background("重试推送", () => this.sync());
                        }, delay);
                        this.pushRetryTimer.unref?.();
                        this.register(() => window.clearTimeout(this.pushRetryTimer));
                        await this.persist();
                        if (status === 429)
                            return;
                        continue;
                    }
                    await this.persist();
                }
            }
        })().finally(() => {
            this.syncPromise = null;
            if (!this.disposed)
                this.redraw();
        });
        return this.syncPromise;
    }
    async __lifecycleStatus(s, status) {
        if (status === 0)
            return this.cancelWish(s);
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
        if ([2, 4, 5].includes(status))
            await this.pauseCompletedSubscription(s);
    }
    async changeStatus(show, status) {
        await lifecycleStatus.call(this, show, status);
        if (Number(status) === 5)
            await this.cleanupShow(show, { allowStart: true });
    }
    async pauseCompletedSubscription(s) {
        if (s.status === 2) {
            if (this.retireCompletedFeed(s)) {
                await this.persist();
            }
            this.redraw(!!this.incrementalProgress);
            return;
        }
        if (s.subscription.enabled) {
            s.subscription.enabled = false;
            await this.persist();
            this.background(`订阅暂停 ${s.id}`, async () => {
                try {
                    await this.updateSubscriptionRule(s, s.subscription);
                    s.ruleError = "";
                }
                catch (e) {
                    s.ruleError = e.message;
                    C.record(this.state, "状态已保存；订阅暂停待重试：" + e.message);
                }
                await this.persist();
            });
        }
    }
    retireCompletedFeed(s) {
        const sub = s.subscription;
        if (s.status !== 2 || !sub)
            return false;
        if (!sub.feed && !sub.enabled && !s.ruleError && !s.rssError)
            return false;
        if (sub.feed || sub.backendId || s.ruleError)
            s.pendingFeedRemoval = { backend: sub.backend, backendId: sub.backendId };
        Object.assign(sub, { enabled: false, feed: "", group: "" });
        for (const key of ["sourceGroup", "profile", "specialTitles", "singleTitles", "singleTargets", "verifiedSubject", "backendId"])
            delete sub[key];
        delete s.ruleError;
        delete s.rssError;
        return true;
    }
    flushFeedRemoval(show) {
        const pending = show.pendingFeedRemoval;
        if (!pending || this.disposed)
            return;
        return this.background("清理完结订阅 " + show.id, async () => {
            if (show.pendingFeedRemoval !== pending || show.subscription.feed)
                return;
            try {
                if (pending.backendId && ["ani", "ab"].includes(pending.backend)) {
                    await this[pending.backend]().remove(pending.backendId);
                    delete pending.backendId;
                }
                if (this.disposed || show.subscription.feed || show.pendingFeedRemoval !== pending)
                    return;
                await this.qb().removeSubscription(show);
            }
            catch (error) {
                if (!/ERR_CONNECTION_REFUSED|ECONNREFUSED/.test(error.message))
                    C.record(this.state, show.title + " · 完结订阅清理待重试：" + error.message);
                return;
            }
            if (show.pendingFeedRemoval === pending)
                delete show.pendingFeedRemoval;
            await this.persist();
        });
    }
    retryFeedRemovals() {
        return Promise.all(this.state.shows.filter(s => s.pendingFeedRemoval || s.deferredWatched).map(async (show) => {
            if (show.pendingFeedRemoval)
                await this.flushFeedRemoval(show);
            const pending = show.deferredWatched;
            if (!pending || this.disposed || show.pendingFeedRemoval)
                return;
            if (show.status !== 2 || show.subscription.feed || this.state.settings.cleanupMode === "none") {
                delete show.deferredWatched;
                return;
            }
            const episodes = show.episodes.filter(e => e.watched && pending.ids.includes(e.id));
            await this.qb().call("app/version").then(() => {
                if (this.disposed || show.deferredWatched !== pending || show.subscription.feed || show.status !== 2)
                    return;
                delete show.deferredWatched;
                this.queueWatchedCleanup(show, episodes, true, pending.hashes);
            }, () => { });
        }));
    }
    async __resolveWithEpisodes(s, remote) {
        if (remote) {
            Object.assign(s, s.remoteConflict);
            this.state.queue = this.state.queue.filter((j) => j.showId !== s.id || j.kind !== "collection");
            s.localRevision = (s.localRevision || 0) + 1;
        }
        else {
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
    }
    async resolveConflict(s, remote) {
        const states = s.remoteConflict?.episodeStates;
        if (remote && states) {
            for (const e of s.episodes)
                if (Object.hasOwn(states, e.id))
                    e.watched = states[e.id];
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
        if (s.remoteConflict)
            delete s.remoteConflict.episodeStates;
        return resolveWithEpisodes.call(this, s, remote);
    }
    async refreshMedia() {
        const beforeReady = new Set(this.state.shows.flatMap((s) => readyEpisodes(s).flatMap((e) => e.files.map(mediaFileKey))));
        try {
            await this.syncDownloadFiles();
        }
        catch (error) {
            C.record(this.state, "下载器同步失败，继续检查本地文件：" + error.message);
        }
        if (this.disposed)
            return;
        const checked = await this.scanLocalVideos();
        for (const s of this.state.shows) {
            for (const e of s.episodes)
                for (const f of e.files || []) {
                    if (f.progress !== 1 || f.remotePath)
                        continue;
                    try {
                        const stat = await (checked?.get(C.mediaPathKey(f.path)) || fs.stat(f.path));
                        f.localExists = !!stat?.isFile() && (!f.size || stat.size === f.size) && (!f.localIdentity || f.localIdentity === C.localMediaIdentity(stat));
                        if (!f.completedAt)
                            f.completedAt = Date.now();
                    }
                    catch {
                        f.localExists = false;
                    }
                }
        }
        if (this.state.settings.downloadNotifications !== false)
            for (const s of this.state.shows) {
                const fresh = readyEpisodes(s).filter((e) => e.files.some((f) => f.progress === 1 &&
                    f.localExists === true &&
                    !beforeReady.has(mediaFileKey(f))));
                s.notifiedDownloads ||= [];
                const unseen = fresh.filter((f) => !s.notifiedDownloads.includes(String(f.id)));
                if (unseen.length)
                    new Notice(`${s.title}：${unseen.length} 集已下载`);
                s.notifiedDownloads = [
                    ...new Set([...s.notifiedDownloads, ...fresh.map((f) => String(f.id))]),
                ].slice(-1000);
            }
    }
    async configureDownloadSchedule() {
        this.state.schedulePending = this.state.settings.downloadMode !== "off";
        await this.persist();
        if (this.state.schedulePending)
            new Notice("调度参数已保存；请按安装文档配置独立调度器");
    }
    async inspectRemoteShow(s) {
        if (!this.state.settings.bgmToken)
            throw Error("请先填写 Bangumi Token");
        if (this.state.queue.some((j) => j.showId === s.id))
            throw Error("此番剧还有待推送修改，请先推送");
        const revision = s.localRevision || 0, bgm = this.bgm(), me = await bgm.call("/v0/me");
        const [collection, rows] = await Promise.all([
            bgm.call(`/v0/users/${encodeURIComponent(me.username)}/collections/${s.id}`),
            bgm.pages(`/v0/users/-/collections/${s.id}/episodes`),
        ]);
        if (this.disposed ||
            revision !== (s.localRevision || 0) ||
            this.state.queue.some((j) => j.showId === s.id))
            throw Error("读取期间本地记录已变化，请重新检查");
        s.remoteConflict = {
            status: collection.type,
            rate: collection.rate || 0,
            comment: collection.comment || "",
            private: !!collection.private,
            episodeStates: Object.fromEntries(rows.map((r) => [r.episode.id, r.type === 2])),
        };
        await this.persist();
        return s.remoteConflict;
    }
    remoteShowModal(s) {
        new Panel(this, "核对远端 · " + s.title, (el, m) => {
            const result = el.createDiv();
            button(el, "读取此番剧状态与进度", () => this.background("核对此番剧", async () => {
                const remote = await this.inspectRemoteShow(s);
                result.empty();
                result.createEl("p", {
                    text: `本地 ${C.STATUS[s.status]} · 已看 ${s.episodes.filter((e) => e.watched).length} 集；远端 ${C.STATUS[remote.status]} · 已看 ${Object.values(remote.episodeStates).filter(Boolean).length} 集`,
                });
                button(result, "保留本地并推送", () => this.run(async () => {
                    await this.resolveConflict(s, false);
                    m.close();
                }));
                button(result, "采用远端", () => this.run(async () => {
                    await this.resolveConflict(s, true);
                    m.close();
                }));
            }), "mod-cta");
        }).open();
    }
    completeWatchedShow(show, target) {
        const normal = show.episodes.filter((episode) => episode.type === 0).sort((a, b) => a.sort - b.sort);
        if (this.state.settings.bgmAutoComplete === false || target.type !== 0 || target.id !== normal.at(-1)?.id
            || normal.length < Number(show.total || 1) || !normal.every((episode) => episode.watched))
            return;
        show.status = 2;
        C.queueJob(this.state, { key: `collection:${show.id}`, kind: "collection", showId: show.id, payload: { type: 2 } });
        return true;
    }
    async markThrough(s, target) {
        s.localRevision = (s.localRevision || 0) + 1;
        const affected = target.type === 0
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
            if (e.watched)
                continue;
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
            if (leaf.view.selected !== s.id)
                continue;
            const next = C.nextEpisode(s, target);
            if (next)
                leaf.view.episodeFocus = next.id;
            if (!this.updateProgressView?.(leaf.view))
                leaf.view.render();
        }
        this.notify("progress", `已看到 ${target.type === 1 ? "SP " + target.sort : "第 " + (target.ep || target.sort) + " 集"}`);
        await this.persist();
        if (completed)
            await this.pauseCompletedSubscription(s);
        this.background("Bangumi 推送", () => this.sync());
        const cleanupMode = this.state.settings.cleanupMode ||
            (this.state.settings.cleanupAfterWatch === false ? "none" : "watched");
        if (cleanupMode !== "none")
            this.queueWatchedCleanup(s, cleanupMode === "current" ? [target] : s.episodes.filter(e => e.watched), completed);
        C.record(this.state, `${s.title}：已看到 ${target.type === 1 ? "SP " + target.sort : "第 " + (target.ep || target.sort) + " 集"}`);
        await this.persist();
    }
    queueWatchedCleanup(show, episodes, completed = false, retryHashes) {
        const savedFolders = [
            show.subscription?.savePath,
            ...episodes.flatMap((e) => (e.files || []).filter((f) => !f.remotePath && C.isLocalPath(f.path)).map((f) => path.dirname(path.resolve(f.path)))),
        ].filter((p) => p && C.isLocalPath(p));
        this.cleanupChain = (this.cleanupChain || Promise.resolve()).catch(() => { }).then(async () => {
            try {
                if (completed && Number(show.status) !== 2)
                    return;
                await this.cleanupWatched(show, episodes, completed, retryHashes);
                const normal = show.episodes.filter((e) => e.type === 0);
                const allMainWatched = normal.length > 0 && normal.length >= Number(show.total || 1) && normal.every((e) => e.watched);
                if (completed || (allMainWatched && Number(show.status) === 2))
                    await this.removeEmptyShowFolder(show, savedFolders);
                await this.persist();
                this.redraw(true);
            }
            catch (error) {
                C.record(this.state, `${show.title} · 进度已保存，自动清理失败：${error.message}`);
                await this.persist();
                new Notice("进度已保存，自动清理失败，请查看日志", 8000);
            }
        });
    }
    async removeEmptyShowFolder(show, extraFolders = []) {
        if (Number(show.status) !== 2)
            return;
        const configuredDownloadRoot = this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime");
        const configuredRoots = [
            configuredDownloadRoot,
            this.state.settings.libraryRoot,
            ...(this.state.settings.extraLibraryRoots || []),
        ].filter((r) => r && C.isLocalPath(r)).map((r) => path.resolve(r));
        if (!configuredRoots.length)
            return;
        const inside = (parent, child) => {
            const relative = path.relative(parent, child);
            return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
        };
        const candidates = new Set();
        for (const r of configuredRoots) {
            const sf = await this.showFolder(show, r).catch(() => null);
            if (sf && C.isLocalPath(sf))
                candidates.add(path.resolve(sf));
        }
        for (const ef of [show.subscription?.savePath, ...(extraFolders || [])]) {
            if (ef && C.isLocalPath(ef))
                candidates.add(path.resolve(ef));
        }
        const removeWithRetry = async (dir) => {
            const delays = [0, 150, 300, 500, 700, 900];
            for (let i = 0; i < delays.length; i++) {
                if (delays[i])
                    await new Promise((r) => setTimeout(r, delays[i]));
                try {
                    await (this.mediaOperation ? this.mediaOperation("rmdir", dir) : fs.rmdir(dir));
                    return true;
                }
                catch (error) {
                    if (error.code === "ENOENT")
                        return false;
                    if (["ENOTEMPTY", "EBUSY", "EPERM"].includes(error.code) && i < delays.length - 1)
                        continue;
                    if (["ENOTEMPTY", "EEXIST", "EBUSY", "EPERM"].includes(error.code))
                        return false;
                    throw error;
                }
            }
            return false;
        };
        for (const folder of candidates) {
            const root = configuredRoots.find((r) => inside(r, folder));
            if (!root)
                continue;
            if (this.state.shows.some((other) => other.id !== show.id &&
                [other.subscription?.savePath, ...allFiles(other).map((file) => file.path)].some((candidate) => candidate && C.isLocalPath(candidate) &&
                    (path.relative(folder, path.resolve(candidate)) === "" || inside(folder, path.resolve(candidate))))))
                continue;
            try {
                const [realRoot, realFolder, info] = await Promise.all([fs.realpath(root), fs.realpath(folder), fs.lstat(folder)]);
                if (!info.isDirectory() || info.isSymbolicLink() || !inside(realRoot, realFolder))
                    continue;
                const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
                for (const entry of entries) {
                    if (entry.isDirectory() && !entry.isSymbolicLink()) {
                        await removeWithRetry(path.join(folder, entry.name)).catch(() => { });
                    }
                }
                if (await removeWithRetry(folder)) {
                    C.record(this.state, `${show.title}：已清理空番剧目录`);
                }
            }
            catch (error) {
                if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code))
                    throw error;
            }
        }
    }
    async removeEmptyDownloadFolders(show, files) {
        const folders = new Set(files.filter((file) => !file.remotePath && C.isLocalPath(file.path))
            .map((file) => path.dirname(path.resolve(file.path))));
        if (!folders.size)
            return;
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
            if (!root || !inside(root, folder))
                continue;
            const realRoot = await fs.realpath(root).catch(() => null);
            if (!realRoot)
                continue;
            while (inside(root, folder)) {
                try {
                    const [realFolder, stat] = await Promise.all([fs.realpath(folder), fs.lstat(folder)]);
                    if (!stat.isDirectory() ||
                        C.mediaPathKey(realFolder) !== C.mediaPathKey(path.resolve(realRoot, path.relative(root, folder))))
                        break;
                    await (this.mediaOperation ? this.mediaOperation("rmdir", folder) : fs.rmdir(folder));
                }
                catch (error) {
                    if (error.code !== "ENOENT") {
                        if (!["ENOTEMPTY", "EEXIST"].includes(error.code))
                            C.record(this.state, `${show.title} · 空目录清理失败：${error.message}`);
                        break;
                    }
                }
                folder = path.dirname(folder);
            }
        }
    }
    async localDanmakuTarget(file) {
        if (process.platform === "win32" && this.localPlayerName() === "弹弹play")
            return file.path + ".anilink.xml";
        const [exact, legacy] = await pairedDanmakuPaths(file);
        return legacy || exact;
    }
    async cleanupWatched(s, episodes, completed = false, retryHashes) {
        if (this.state.settings.cleanupMode === "none")
            return;
        const watched = (episode) => episode.watched && episodes.includes(episode);
        for (const episode of retryHashes ? [] : episodes.filter(watched)) {
            for (const file of [...(episode.files || [])]) {
                if (file.progress !== 1 || file.localExists === false || (file.hash && !file.localOnly))
                    continue;
                if (file.localIdentity && !file.remotePath) {
                    const stat = await fs.stat(file.path).catch(() => null);
                    if (C.localMediaIdentity(stat) !== file.localIdentity)
                        continue;
                }
                if (!watched(episode))
                    continue;
                if (file.remotePath)
                    await this.deleteRemoteMedia(file);
                for (const target of [file.path, ...await pairedDanmakuPaths(file)].filter(Boolean)) {
                    try {
                        await (this.mediaOperation ? this.mediaOperation("unlink", target) : fs.unlink(target));
                    }
                    catch (error) {
                        if (error.code !== "ENOENT")
                            throw error;
                    }
                }
                episode.files = episode.files.filter((item) => item !== file);
                await this.removeEmptyDownloadFolders(s, [file]);
                await this.persist();
            }
            if (!(episode.files || []).some((file) => file.progress === 1))
                delete episode.danmaku;
        }
        const files = allFiles(s), hashes = new Set(episodes
            .flatMap((e) => e.files || [])
            .filter((f) => f.progress === 1 && f.hash && !f.localOnly)
            .map((f) => f.hash));
        if (retryHashes)
            for (const hash of hashes)
                if (!retryHashes.includes(hash))
                    hashes.delete(hash);
        if (completed && hashes.size) {
            if (s.pendingFeedRemoval || !await this.qb().call("app/version").then(() => true, () => false)) {
                s.deferredWatched = { ids: episodes.filter(watched).map(e => e.id), hashes: [...hashes] };
                return;
            }
        }
        else if (hashes.size && this.ensureDownloader)
            await this.ensureDownloader({ allowStart: true });
        for (const hash of hashes) {
            const qb = this.qb();
            const group = files.filter((f) => f.hash === hash);
            if (group.some((f) => f.progress !== 1 || f.localExists === false ||
                !s.episodes.some((e) => watched(e) && e.id === f.episodeId))) {
                C.record(this.state, "已保留含未看或未识别分集的下载任务");
                continue;
            }
            if (s.subscription.backendId) {
                C.record(this.state, "已保留外部后端管理的文件，请在后端设置清理与防止补下载");
                continue;
            }
            try {
                const actual = await qb.files(hash);
                if (!Array.isArray(actual) ||
                    !actual.length ||
                    actual.some((f) => {
                        if (!C.VIDEO.test(f.name))
                            return false;
                        const known = group.find((item) => item.index === f.index);
                        return !known || f.progress !== 1 ||
                            (known.name && known.name.replace(/\\/g, "/") !== f.name.replace(/\\/g, "/"));
                    })) {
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
                    if (!file.localIdentity)
                        return true;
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
                if (s.subscription.feed)
                    await qb.setRule(s);
                if (group.some(f => !episodes.some(e => e.id === f.episodeId && watched(e))))
                    continue;
                if (this.state.settings.deleteTorrentWithFiles !== false) {
                    await qb.delete(hash);
                }
                else {
                    await qb.call("torrents/stop", { hashes: hash });
                    for (const media of group) {
                        try {
                            await (this.mediaOperation ? this.mediaOperation("unlink", media.path) : fs.unlink(media.path));
                        }
                        catch (error) {
                            if (error.code !== "ENOENT")
                                throw error;
                        }
                    }
                }
                for (const e of s.episodes) {
                    for (const f of (e.files || []).filter((f) => f.hash === hash)) {
                        for (const xml of await pairedDanmakuPaths(f)) {
                            await (this.mediaOperation ? this.mediaOperation("unlink", xml) : fs.unlink(xml)).catch(() => { });
                            if (e.danmaku?.ownedPaths)
                                e.danmaku.ownedPaths = e.danmaku.ownedPaths.filter((p) => p !== xml);
                        }
                    }
                    e.files = (e.files || []).filter((f) => f.hash !== hash);
                }
                await this.removeEmptyDownloadFolders(s, group);
            }
            catch (e) {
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
                            if (!root)
                                throw Error("自动清理文件不在已启用番剧库目录内");
                            const relative = path.relative(root, path.resolve(media.path));
                            if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
                                throw Error("自动清理文件不在番剧库目录内");
                            const owner = s.episodes.find((episode) => episode.id === media.episodeId);
                            if (media.localIdentity) {
                                const stat = await fs.stat(media.path).catch(() => null);
                                if (C.localMediaIdentity(stat) !== media.localIdentity)
                                    continue;
                            }
                            const targets = new Set([media.path, ...await pairedDanmakuPaths(media)]);
                            for (const target of targets) {
                                const targetRelative = path.relative(root, path.resolve(target));
                                if (!targetRelative || targetRelative.startsWith("..") || path.isAbsolute(targetRelative))
                                    throw Error("弹幕清理文件不在番剧库目录内");
                                try {
                                    await (this.mediaOperation ? this.mediaOperation("unlink", target) : fs.unlink(target));
                                }
                                catch (error) {
                                    if (error.code !== "ENOENT")
                                        throw error;
                                }
                            }
                            if (media.taskTitle && !s.blockedTitles.includes(media.taskTitle))
                                s.blockedTitles.push(media.taskTitle);
                            if (owner) {
                                owner.files = owner.files.filter((file) => file !== media);
                                if (!owner.files.length)
                                    delete owner.danmaku;
                            }
                            removed.push(media);
                        }
                        await this.removeEmptyDownloadFolders(s, removed);
                        if (s.subscription.feed)
                            await qb.setRule(s);
                        C.record(this.state, `${s.title} · 已清理下载任务移除后遗留的视频与弹幕`);
                        await this.persist();
                        continue;
                    }
                }
                C.record(this.state, "进度已保存，清理失败：" + e.message);
                new Notice("进度已保存，文件清理失败，请查看日志", 8000);
            }
        }
    }
    async downloadMappedDanmaku(s, { force = false } = {}) {
        let written = 0, skipped = 0;
        const errors = [];
        for (const e of s.episodes.filter((e) => e.danmaku?.cid)) {
            if (!force && Date.now() - (e.danmaku.retryAt || 0) < 3600000)
                continue;
            for (const f of (e.files || []).filter((f) => f.progress === 1 && f.localExists !== false)) {
                if (!f.path)
                    continue;
                const target = await this.localDanmakuTarget(f);
                try {
                    await fs.access(f.path);
                    try {
                        await fs.access(target);
                        skipped++;
                        continue;
                    }
                    catch { /* ignore */ }
                    const r = await this.http.request(`https://comment.bilibili.com/${e.danmaku.cid}.xml`);
                    const xml = new DOMParser().parseFromString(r.text, "text/xml");
                    if (xml.querySelector("parsererror") ||
                        xml.documentElement.tagName !== "i")
                        throw Error("弹幕响应格式无效");
                    for (const d of xml.querySelectorAll("d")) {
                        const attrs = (d.getAttribute("p") || "").split(","), at = Number(attrs[0]) + Number(e.danmaku.offset || 0);
                        if (!Number.isFinite(at))
                            throw Error("弹幕时间无效");
                        if (at < 0)
                            d.remove();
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
                }
                catch (err) {
                    e.danmaku.error = err.message;
                    e.danmaku.retryAt = Date.now();
                    errors.push(`第 ${e.ep || e.sort} 集：${err.message}`);
                }
            }
        }
        await this.persist();
        return { written, skipped, errors };
    }
    danmakuModal(s) {
        new Panel(this, "批量关联 B站弹幕", (el, m) => {
            const source = field(el, "B站整季／BV 分P链接", s.biliSource || "");
            const suggestions = el.createDiv("al-bili-suggestions");
            button(el, "搜索弹幕源", () => this.run(async () => {
                suggestions.empty();
                const response = await this.http.json("https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=" +
                    encodeURIComponent(s.title), "GET", undefined, { Referer: "https://www.bilibili.com/" });
                if (response.code !== 0)
                    throw Error("B站搜索暂不可用，请粘贴来源链接");
                const candidates = response.data?.result || [];
                if (!candidates.length)
                    suggestions.createEl("p", { text: "暂无匹配来源" });
                for (const item of candidates) {
                    if (!Number.isInteger(Number(item.season_id)) ||
                        !Number(item.season_id))
                        continue;
                    const title = new DOMParser().parseFromString(item.title || "", "text/html").body.textContent;
                    button(suggestions, title || "选择来源", () => {
                        source.value =
                            "https://www.bilibili.com/bangumi/play/ss" +
                                Number(item.season_id);
                        new Notice("来源已填入，请核对分集");
                    });
                }
            }));
            const numbering = select(el, "来源集数编号", s.biliNumbering || "local", {
                local: "本季编号（1、2、3…）",
                absolute: "累计编号",
            });
            const rows = el.createDiv("al-danmaku-rows");
            let inputs = [], candidates = [];
            const draw = () => {
                rows.empty();
                inputs = s.episodes.map((e) => {
                    const row = rows.createDiv("al-danmaku-row"), n = numbering.value === "local" ? e.ep || e.sort : e.sort;
                    row.createSpan({
                        text: e.type === 0 ? `第 ${e.ep || e.sort} 集` : "SP " + e.sort,
                    });
                    const match = e.type === 0 ? candidates.find((c) => c.sort === n) : null;
                    const cid = field(row, "CID", e.danmaku?.cid || match?.cid || ""), offset = field(row, "偏移秒", e.danmaku?.offset || 0, "number");
                    if (match)
                        cid.title = match.title;
                    return { e, cid, offset };
                });
            };
            draw();
            numbering.onchange = draw;
            const result = el.createDiv();
            button(el, "解析来源", () => this.run(async () => {
                candidates = await this.biliSource(source.value);
                draw();
                result.setText(`已读取 ${candidates.length} 集，请核对对应关系。`);
            }));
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
                    else
                        delete e.danmaku;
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
    }
    async refreshMappedDanmaku() {
        for (const s of this.state.shows.filter((s) => s.episodes.some((e) => e.danmaku?.cid))) {
            const r = await this.downloadMappedDanmaku(s);
            for (const error of r.errors)
                C.record(this.state, error);
        }
    }
    async checkConnections() {
        for (const [key, fn] of [
            ["bgm", () => this.bgm().call("/v0/me")],
            ["qb", () => this.qb().call("app/version")],
            ["player", () => fs.access(this.state.settings.playerExe)],
        ]) {
            try {
                const r = await fn();
                this.health[key] = {
                    ok: true,
                    text: key === "bgm"
                        ? r.nickname || r.username
                        : key === "qb"
                            ? String(r)
                            : "播放器路径可用",
                };
            }
            catch (e) {
                this.health[key] = { ok: false, text: e.message };
            }
        }
        return this.health;
    }
    async installRclone() {
        new Notice("正在下载官方 rclone 组件…");
        const root = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "tools");
        await fs.mkdir(root, { recursive: true });
        const archive = path.join(root, "rclone.zip");
        const system = { win32: "windows", darwin: "osx", linux: "linux" }[process.platform];
        const architecture = { x64: "amd64", arm64: "arm64" }[process.arch];
        if (!system || !architecture)
            throw Error("当前系统架构需要手动安装 rclone");
        const suffix = system + "-" + architecture;
        const response = await requestUrl({ url: "https://downloads.rclone.org/rclone-current-" + suffix + ".zip" });
        await fs.writeFile(archive, Buffer.from(response.arrayBuffer));
        const quote = (value) => "'" + value.replace(/'/g, "''") + "'";
        const command = "Expand-Archive -LiteralPath " + quote(archive) + " -DestinationPath " + quote(root) + " -Force";
        const program = process.platform === "win32" ? "powershell.exe" : "unzip";
        const args = process.platform === "win32" ? ["-NoProfile", "-WindowStyle", "Hidden", "-Command", command] : ["-o", archive, "-d", root];
        await new Promise((resolve, reject) => execFile(program, args, { windowsHide: true }, (error) => error ? reject(error) : resolve()));
        const directory = (await fs.readdir(root)).find((name) => name.startsWith("rclone-") && name.endsWith(suffix));
        if (!directory)
            throw Error("rclone 安装包中未找到程序");
        const binary = process.platform === "win32" ? "rclone.exe" : "rclone";
        const executable = path.join(root, binary);
        await fs.copyFile(path.join(root, directory, binary), executable);
        if (process.platform !== "win32")
            await fs.chmod(executable, 0o755);
        this.state.settings.rcloneExe = executable;
        await this.persist();
        new Notice("rclone 组件已安装");
    }
    async remoteCommand(settings, args, input) {
        let executable = settings.rcloneExe;
        if (!executable) {
            const bundled = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "tools", process.platform === "win32" ? "rclone.exe" : "rclone");
            try {
                await fs.access(bundled);
                executable = bundled;
            }
            catch {
                executable = "rclone";
            }
        }
        const execute = (parameters, env, stdin) => new Promise((resolve, reject) => {
            const child = execFile(executable, parameters, {
                windowsHide: true, timeout: 120000, maxBuffer: 32 * 1024 * 1024, env,
            }, (error, stdout) => error
                ? reject(Error(error.code === "ENOENT" ? "请先安装远程组件 rclone" : "远程操作失败，请检查地址、账号、目录及连接"))
                : resolve(stdout));
            child.stdin?.end(stdin || "");
        });
        const env = { ...process.env };
        const prefix = "RCLONE_CONFIG_ANILINKREMOTE_";
        const protocol = settings.remoteProtocol || "webdav";
        if (!["webdav", "sftp", "ftp", "ftps", "smb"].includes(protocol))
            throw Error("请选择远程协议");
        const address = String(settings.remoteAddress || "").trim();
        if (!address)
            throw Error("请填写远程服务地址");
        const url = new URL(address.includes("://") ? address : protocol + "://" + address);
        if (url.username || url.password)
            throw Error("账号和密码请填写在对应输入框中");
        env[prefix + "TYPE"] = protocol === "ftps" ? "ftp" : protocol;
        env[prefix + "USER"] = settings.remoteUser || "";
        if (protocol === "webdav") {
            if (!["http:", "https:"].includes(url.protocol))
                throw Error("WebDAV 地址应使用 HTTP(S)");
            env[prefix + "URL"] = url.href;
            env[prefix + "VENDOR"] = "other";
        }
        else {
            env[prefix + "HOST"] = url.hostname;
            if (url.port)
                env[prefix + "PORT"] = url.port;
            if (protocol === "ftps")
                env[prefix + "EXPLICIT_TLS"] = "true";
            if (protocol === "sftp")
                env[prefix + "KNOWN_HOSTS_FILE"] = path.join(os.homedir(), ".ssh", "known_hosts");
        }
        if (settings.remotePassword) {
            env[prefix + "PASS"] = (await execute(["obscure", "-"], env, settings.remotePassword)).trim();
        }
        return execute([...args, "--retries", "1", "--low-level-retries", "1", "--contimeout", "15s"], env, input);
    }
    remoteTarget(directory) {
        const value = String(directory || "").replace(/\\/g, "/");
        if (value.split("/").includes("..") || /[\r\n\0]/.test(value))
            throw Error("远程目录无效");
        return "anilinkremote:" + value;
    }
    async remoteDirectories(settings, directory) {
        return JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(directory), "--dirs-only"]));
    }
    async scanRemoteVideos() {
        const settings = { ...this.state.settings };
        const scan = this.remoteScan = {};
        if (!settings.remoteEnabled)
            return;
        const rows = JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(settings.remoteDirectory), "--recursive", "--max-depth", "3", "--files-only"]));
        const store = C.remoteMediaStore(settings);
        const files = new Map();
        for (const row of rows.filter((item) => C.VIDEO.test(item.Name))) {
            const remotePath = C.remoteMediaPath((settings.remoteDirectory || "/") + "/" + row.Path);
            if (remotePath)
                files.set(remotePath, row.Name);
        }
        const current = this.state.settings;
        if (this.remoteScan !== scan || this.disposed || !current.remoteEnabled ||
            current.remoteDirectory !== settings.remoteDirectory || C.remoteMediaStore(current) !== store)
            return;
        this.remoteMedia = { store, files };
        C.reconcileRemoteMedia(this.state.shows, store, files);
    }
    async cacheRemoteVideo(file) {
        if (!file.remotePath)
            return;
        const settings = { ...this.state.settings };
        const store = C.remoteMediaStore(settings);
        if (file.remoteStore && file.remoteStore !== store)
            throw Error("视频绑定在另一远程媒体库");
        const key = crypto.createHash("sha256").update(store + "\n" + file.remotePath).digest("hex");
        file.path = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "media-cache", key, path.posix.basename(file.remotePath));
        await fs.mkdir(path.dirname(file.path), { recursive: true });
        const copy = async (source, target) => {
            const temporary = target + "." + crypto.randomUUID() + ".part";
            try {
                await this.remoteCommand(settings, ["copyto", this.remoteTarget(source), temporary]);
                await (this.mediaOperation ? this.mediaOperation("move", temporary, target) : fs.rename(temporary, target));
            }
            finally {
                await fs.unlink(temporary).catch(() => { });
            }
        };
        if (!await fs.access(file.path).then(() => true, () => false))
            await copy(file.remotePath, file.path);
        const exactXml = file.path + ".anilink.xml";
        const legacyXml = file.path.replace(/\.[^.]+$/, ".xml");
        const directory = path.posix.dirname(file.remotePath);
        try {
            const target = await this.localDanmakuTarget(file);
            if (target === legacyXml && file.danmakuPath === legacyXml && file.danmakuMatchVersion === 3 &&
                await fs.access(legacyXml).then(() => true, () => false))
                return;
            if (!await fs.access(exactXml).then(() => true, () => false)) {
                await fs.unlink(legacyXml).catch((error) => { if (error.code !== "ENOENT")
                    throw error; });
                const rows = JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(directory), "--files-only"]));
                const [name] = remoteDanmakuNames(file.remotePath, rows);
                if (!name)
                    return;
                await copy(path.posix.join(directory, name), exactXml);
            }
            if (target === legacyXml)
                await fs.copyFile(exactXml, legacyXml);
        }
        catch (error) {
            C.record(this.state, "远程弹幕读取失败：" + error.message);
        }
    }
    async deleteRemoteMedia(file) {
        const settings = { ...this.state.settings };
        if (file.remoteStore && file.remoteStore !== C.remoteMediaStore(settings))
            throw Error("视频绑定在另一远程媒体库");
        const directory = path.posix.dirname(file.remotePath);
        const rows = JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(directory), "--files-only"]));
        const companions = remoteDanmakuNames(file.remotePath, rows);
        await this.remoteCommand(settings, ["deletefile", this.remoteTarget(file.remotePath)]);
        for (const name of companions) {
            try {
                await this.remoteCommand(settings, ["deletefile", this.remoteTarget(path.posix.join(directory, name))]);
            }
            catch (error) {
                C.record(this.state, "远程视频已删除，弹幕清理失败：" + error.message);
            }
        }
    }
    chooseRemoteDirectory(settings, input) {
        new Panel(this, "选择远程目录", (el, modal) => {
            let current = input.value || "/";
            const location = el.createEl("p");
            const listing = el.createDiv("al-results");
            const load = async () => {
                location.setText(current);
                listing.empty();
                const rows = await this.remoteDirectories(settings, current);
                for (const row of rows)
                    button(listing, row.Name, () => this.run(async () => {
                        current = path.posix.join(current, row.Name);
                        await load();
                    }));
            };
            const actions = el.createDiv("al-actions");
            button(actions, "上一级", () => this.run(async () => { current = path.posix.dirname(current); await load(); }));
            button(actions, "选择此目录", () => { input.value = current; input.dispatchEvent(new Event("input", { bubbles: true })); modal.close(); });
            this.run(load);
        }).open();
    }
    async preferredDandanSubtitle(video, exe) {
        const options = await siblingSubtitles(video);
        if (!options.some((item) => item.rank === 0)) {
            try {
                const ffprobe = await dandanMediaTool(exe, "ffprobe");
                const result = JSON.parse(await subtitleTool(ffprobe, ["-v", "error", "-select_streams", "s",
                    "-show_entries", "stream=index,codec_name:stream_tags=language,title:stream_disposition=default", "-of", "json", video], 12000));
                for (const track of result.streams || []) {
                    const extension = EMBEDDED_SUBTITLE[track.codec_name];
                    if (extension && Number.isSafeInteger(track.index))
                        options.push({
                            extension, index: track.index, rank: subtitleLanguage([track.tags?.language, track.tags?.title]),
                            default: track.disposition?.default || 0,
                        });
                }
            }
            catch (error) {
                C.record(this.state, "读取内封字幕失败：" + (error.code || error.message));
            }
        }
        options.sort((a, b) => a.rank - b.rank || Number(!!b.path) - Number(!!a.path) ||
            b.default - a.default || (a.path && b.path ? a.path.localeCompare(b.path) : a.index - b.index));
        for (const option of options) {
            if (option.path)
                return option.path;
            try {
                const file = await extractDandanSubtitle(video, exe, option);
                if (file)
                    return file;
            }
            catch (error) {
                C.record(this.state, "提取内封字幕失败：" + (error.code || error.message));
            }
        }
        return null;
    }
    run(fn, quiet = false, progressOnly = false) {
        if (quiet)
            return this.background("下载刷新", fn);
        const execute = async () => {
            if (this.disposed)
                return;
            this.busy = true;
            try {
                return await fn();
            }
            catch (e) {
                if (isConnectionFailure(e.message))
                    return;
                const message = String(e.message || "操作失败");
                C.record(this.state, message);
                await this.persist();
                new Notice(message, 8000);
            }
            finally {
                this.busy = false;
                this.redraw(progressOnly && !!this.incrementalProgress);
            }
        };
        this.foregroundChain = (this.foregroundChain || Promise.resolve()).then(execute, execute);
        return this.foregroundChain;
    }
    async __settingsOpenWebsite(value) {
        try {
            const url = new URL(value);
            if (!["https:", "http:"].includes(url.protocol))
                throw Error("链接地址无效");
            if (this.state.settings.browserMode !== "obsidian")
                return await shell.openExternal(url.href);
            if (!this.app.viewRegistry.getViewCreatorByType("webviewer")) {
                return await shell.openExternal(url.href);
            }
            const leaf = this.app.workspace.getLeaf("tab");
            try {
                let timer;
                try {
                    await Promise.race([
                        leaf.setViewState({ type: "webviewer", state: { url: url.href }, active: true }),
                        new Promise((_, reject) => { timer = window.setTimeout(() => reject(Error("Web viewer 打开超时")), 10000); }),
                    ]);
                }
                finally {
                    window.clearTimeout(timer);
                }
            }
            catch (e) {
                leaf.detach();
                C.record(this.state, "Web viewer 打开失败：" + e.message);
                await this.persist();
                new Notice("内置网页打开失败，已转到默认浏览器");
                await shell.openExternal(url.href);
                return;
            }
            await this.app.workspace.revealLeaf(leaf);
        }
        catch (e) {
            throw Error(`网页未能打开：${String(e.message || "未知错误")}`);
        }
    }
    openWebsite(value) {
        const url = new URL(value);
        if (this.state.settings.bgmMirror && this.state.settings.bgmMirrorWeb !== false && ["bgm.tv", "www.bgm.tv"].includes(url.hostname))
            url.hostname = "bgm.lat";
        return settingsOpenWebsite.call(this, url.href);
    }
    async openFanku(subject) {
        let url;
        try {
            url = await this.resolveFanku(subject);
        }
        catch {
            url =
                "https://fankuhub.com/anime?q=" +
                    encodeURIComponent(subject.title || subject.name_cn || subject.name);
        }
        await this.openWebsite(url);
    }
    async addSearchStatus(subject, status) {
        let show = this.state.shows.find((s) => s.id === Number(subject.id));
        if (!show) {
            show = C.newShow(subject, []);
            show.metadataAt = 0;
            this.state.shows.push(show);
        }
        await this.changeStatus(show, status);
        this.background(`分集 ${show.id}`, () => this.updateEpisodes(show).then(() => this.persist()));
        return show;
    }
    subscriptionsManager() {
        new Panel(this, "RSS 订阅", (el, m) => {
            m.modalEl.addClass("al-source-modal");
            const list = el.createDiv("al-results");
            const shows = this.state.shows.filter((s) => s.subscription?.feed);
            const connected = this.qb().call("app/version").then(() => true, () => false);
            m.modalEl.addClass("al-health-modal");
            const snapshot = connected.then(ok => ok ? this.qb().call("rss/items?withData=true").catch(() => null) : null);
            if (!shows.length)
                list.createEl("p", { text: "暂无订阅" });
            for (const s of shows) {
                const row = list.createDiv("al-group-row"), info = row.createDiv();
                info.createEl("strong", { text: s.title });
                row.addClass("al-rss-manager-row");
                info.createEl("p", { text: s.subscription.sourceGroup || s.subscription.group || "未指定字幕组" });
                const tags = info.createDiv("al-version-tags");
                for (const tag of [s.subscription.profile?.quality || s.subscription.quality, s.subscription.profile?.language || s.subscription.language, s.subscription.profile?.codec, s.subscription.profile?.subtitle].filter((value) => value && value !== "未标注"))
                    tags.createSpan({ text: tag });
                const status = info.createEl("p", { cls: "al-muted" });
                const showUpdate = () => status.setText((s.subscription.enabled ? "自动下载" : "已暂停") + " · 最近更新 " + (s.subscription.rssUpdatedAt ? C.formatDate(s.subscription.rssUpdatedAt, this.state.settings.dateFormat) : "暂无记录"));
                showUpdate();
                const summary = info.createDiv("al-health-summary");
                summary.setText("正在检查…");
                let live = false;
                const display = (rows, online, cached) => {
                    if (!summary.isConnected)
                        return;
                    const health = C.subscriptionHealth(s, rows, online);
                    if (cached && live)
                        return;
                    if (!cached)
                        live = true;
                    if (cached)
                        health.messages.unshift("qB 缓存 · 正在核对在线来源");
                    summary.empty();
                    summary.createDiv({ text: health.stats });
                    summary.createDiv({ cls: health.messages.length ? "al-health-warning" : "al-health-ok", text: health.messages.join(" · ") || "订阅正常" });
                    s.subscription.rssUpdatedAt = Math.max(0, ...rows.map((item) => Date.parse(item.date)).filter(Number.isFinite));
                    if (status.isConnected)
                        showUpdate();
                };
                const fallback = snapshot.then(feeds => this.cachedArticles(s, feeds)).catch(() => []);
                Promise.all([fallback, connected]).then(([rows, online]) => {
                    if (rows.length)
                        display(rows, online, true);
                }).catch(() => { });
                Promise.all([this.readFeed(s.subscription.feed), connected]).then(([rows, online]) => display(rows, online, false))
                    .catch(async (error) => {
                    const cached = await fallback;
                    if (!summary.isConnected)
                        return;
                    if (cached.length && summary.lastElementChild)
                        summary.lastElementChild.setText(summary.lastElementChild.textContent.replace("正在核对在线来源", "在线读取失败"));
                    else
                        summary.setText("RSS 检查失败 · " + error.message);
                    summary.addClass("al-health-warning");
                });
                const actions = row.createDiv("al-actions");
                if (s.unmatched?.length)
                    button(actions, "绑定视频", () => { m.close(); this.mappingModal(s); });
                button(actions, "更换", () => {
                    m.close();
                    this.subscriptionModal(s);
                });
                button(actions, s.subscription.enabled ? "暂停" : "恢复", () => this.toggleSubscription(s, () => {
                    m.close();
                    this.subscriptionsManager();
                }));
                button(actions, "自定义 RSS", () => { m.close(); this.customRssModal(s); });
                button(actions, "移除", () => this.removeSubscriptionWithFeedback(s, () => {
                    m.close();
                    this.subscriptionsManager();
                }));
            }
        }).open();
    }
    async scanLocalVideos(shows = this.state.shows) {
        if (this.state.settings.remoteEnabled) {
            await this.scanRemoteVideos();
            return;
        }
        const byPath = new Map();
        const byIdentity = new Map();
        for (const show of this.state.shows) {
            for (const episode of show.episodes)
                for (const file of episode.files || []) {
                    C.rememberMedia(show, file, episode.id);
                    if (!file.path || file.remotePath)
                        continue;
                    const key = C.mediaPathKey(file.path);
                    if (byPath.has(key))
                        byPath.get(key).push(file);
                    else
                        byPath.set(key, [file]);
                    if (!file.localIdentity || !file.localOnly)
                        continue;
                    if (byIdentity.has(file.localIdentity))
                        byIdentity.get(file.localIdentity).push(file);
                    else
                        byIdentity.set(file.localIdentity, [file]);
                }
            for (const file of show.unmatched || []) {
                if (!file.hash || file.remotePath || !file.path)
                    continue;
                const key = C.mediaPathKey(file.path);
                if (!byPath.has(key))
                    byPath.set(key, [file]);
            }
        }
        const checked = new Map();
        const inspect = (filename) => {
            const key = C.mediaPathKey(filename);
            if (!checked.has(key))
                checked.set(key, fs.stat(filename).catch(() => null));
            return checked.get(key);
        };
        const folders = new Map();
        const active = shows.filter(s => s.status !== 0);
        for (let i = 0; i < active.length; i += 8) {
            if (this.disposed)
                return;
            await Promise.all(active.slice(i, i + 8).map(async (s) => folders.set(s, await this.libraryDirectories(s))));
        }
        for (const s of active) {
            if (this.disposed)
                return;
            const pending = new Map();
            const history = new Map();
            for (const [coordinate, record] of Object.entries(s.torrentBindings || {})) {
                if (!record.identity)
                    continue;
                history.set(record.identity, history.has(record.identity) ? null : { coordinate, record });
            }
            const directories = folders.get(s);
            const visited = new Set();
            const walk = async (dir, depth) => {
                const folder = C.mediaPathKey(dir);
                if (visited.has(folder))
                    return;
                visited.add(folder);
                let entries;
                try {
                    entries = this.mediaOperation ? await this.mediaOperation("entries", dir) : await fs.readdir(dir, { withFileTypes: true });
                }
                catch {
                    return;
                }
                for (const item of entries) {
                    const full = path.join(dir, item.name);
                    if (item.isDirectory() && depth < 12) {
                        await walk(full, depth + 1);
                        continue;
                    }
                    if (!item.isFile() || !C.VIDEO.test(item.name))
                        continue;
                    const key = C.mediaPathKey(full);
                    const st = await inspect(full);
                    if (!st?.isFile() || !st.size)
                        continue;
                    const identity = C.localMediaIdentity(st);
                    const existing = byPath.get(key) || [];
                    for (const file of existing) {
                        if (file.progress !== 1)
                            continue;
                        file.localExists = (!file.size || file.size === st.size) &&
                            (!file.localIdentity || !identity || file.localIdentity === identity);
                        if (file.localExists && identity)
                            file.localIdentity = identity;
                    }
                    if (existing.some((file) => file.localExists !== false))
                        continue;
                    const original = identity && byIdentity.get(identity);
                    if (original?.length === 1 && C.localMediaIdentity(await inspect(original[0].path)) !== identity) {
                        const file = original[0];
                        const oldKey = C.mediaPathKey(file.path);
                        byPath.set(oldKey, byPath.get(oldKey).filter((item) => item !== file));
                        Object.assign(file, { path: full, name: item.name, localExists: true });
                        byPath.set(key, [...existing, file]);
                        continue;
                    }
                    const prior = identity && history.get(identity);
                    if (prior && !original && !existing.length) {
                        const [hash, index] = prior.coordinate.split(":");
                        const episode = s.episodes.find(ep => ep.id === prior.record.id);
                        if (episode && !allFiles(s).some(f => f.hash === hash && f.index === Number(index))) {
                            const restored = { hash, index: Number(index), name: item.name, path: full, size: st.size,
                                progress: 1, localExists: true, localOnly: true, localIdentity: identity, episodeId: episode.id };
                            episode.files.push(restored);
                            byPath.set(key, [restored]);
                            byIdentity.set(identity, [restored]);
                            continue;
                        }
                    }
                    pending.set(key, {
                        name: item.name,
                        path: full,
                        index: 0,
                        progress: 1,
                        localExists: true,
                        localIdentity: identity,
                        episodeId: null,
                        completedAt: st.mtimeMs,
                        localOnly: true,
                    });
                }
            };
            for (const directory of directories)
                await walk(directory, 0);
            s.unmatched = [...(s.unmatched || []).filter((file) => file.hash || file.remotePath), ...pending.values()];
            if (pending.size)
                await this.restoreOfflineTasks(s);
            for (const episode of s.episodes)
                for (const file of episode.files || []) {
                    if (file.remotePath || !file.path || !file.localOnly || file.progress !== 1)
                        continue;
                    const stat = await inspect(file.path);
                    file.unavailable = !stat && !(await inspect(path.dirname(file.path)))?.isDirectory();
                    file.localExists = !!stat?.isFile() && (!file.localIdentity || file.localIdentity === C.localMediaIdentity(stat));
                    if (file.localExists)
                        file.localIdentity ||= C.localMediaIdentity(stat);
                }
        }
        return checked;
    }
    async openDownloader({ refreshSubscriptions = true } = {}) {
        const exe = this.state.settings.qbExe;
        if (!exe)
            throw Error("请在连接配置中选择qBittorrent程序路径");
        await fs.access(exe);
        const wasRunning = await this.qb().call("app/version").then(() => true, () => false);
        const args = this.state.settings.qbProfile ? ["--profile=" + this.state.settings.qbProfile, "--no-splash"] : ["--no-splash"];
        await new Promise((resolve, reject) => {
            const macApplication = process.platform === "darwin" && exe.endsWith(".app");
            const child = execFile(macApplication ? "open" : exe, macApplication ? ["-a", exe, "--args", ...args] : args, { windowsHide: false }, () => { });
            child.once("error", reject);
            child.once("spawn", resolve);
        });
        if (!wasRunning)
            this.downloaderStartedByAniLink = true;
        if (refreshSubscriptions) {
            await this.waitForDownloader();
            try {
                await this.retryFeedRemovals();
                await this.refreshRssSubscriptions();
                await this.syncDownloadFiles();
                await this.persist();
            }
            finally {
                await this.armIdleShutdown();
            }
        }
    }
    async waitForDownloader() {
        for (let i = 0; i < 60; i++) {
            try {
                await this.qb().call("app/version");
                return;
            }
            catch (error) {
                if (!/ERR_CONNECTION_REFUSED|ECONNREFUSED/.test(error.message))
                    throw error;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 500));
        }
        throw Error("下载器启动超时，请检查 Web UI 地址");
    }
    async prepareSchedulerScripts(root) {
        for (const [name, content] of Object.entries(this.bundledSchedulerScripts))
            if (await fs.readFile(path.join(root, name), "utf8").catch(() => "") !== content)
                await fs.writeFile(path.join(root, name), content, "utf8");
    }
    async runScheduler(args = []) {
        const root = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir);
        const script = path.join(root, "download-scheduler.ps1");
        const config = path.join(root, "scheduler.json");
        const exe = this.state.settings.qbExe;
        if (!exe)
            throw Error("请先选择 qBittorrent 程序路径");
        await this.prepareSchedulerScripts(root);
        await fs.access(exe);
        const temporary = config + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
        await fs.writeFile(temporary, JSON.stringify({ dataFile: this.deviceFile, deviceSettingsFile: this.deviceIdentityFile, exe, profile: this.state.settings.qbProfile || "" }), "utf8");
        await fs.rename(temporary, config);
        const powerShell = path.join(process.env.SystemRoot || "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        await new Promise((resolve, reject) => {
            const child = execFile(powerShell, ["-NoProfile", "-WindowStyle", "Hidden", "-File", script, ...args], { windowsHide: true }, () => { });
            child.once("error", reject);
            child.once("spawn", resolve);
        });
    }
    async configureLoginScheduler(enable, automatic = false) {
        const root = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir);
        const script = path.join(root, "install-scheduler.ps1");
        const exe = this.state.settings.qbExe;
        if (enable && !exe)
            throw Error("请先选择 qBittorrent 程序路径");
        if (enable && automatic && process.env.LOCALAPPDATA) {
            const folder = path.join(process.env.LOCALAPPDATA, "AniLink", "services");
            const config = await fs.readFile(path.join(folder, "scheduler.json"), "utf8")
                .then(text => JSON.parse(text.replace(/^\uFEFF/, ""))).catch(() => null);
            if (config?.exe === exe && config.deviceSettingsFile === this.deviceIdentityFile &&
                config.dataFile === this.deviceFile && config.profile === (this.state.settings.qbProfile || "") &&
                await fs.readFile(path.join(folder, "download-scheduler.ps1"), "utf8").catch(() => "") === this.bundledSchedulerScripts["download-scheduler.ps1"])
                return;
        }
        await this.prepareSchedulerScripts(root);
        if (enable)
            await fs.access(exe);
        if (enable)
            this.state.settings.downloadMode = "once";
        await this.persist();
        const powerShell = path.join(process.env.SystemRoot || "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const args = ["-NoProfile", "-WindowStyle", "Hidden", "-File", script];
        if (enable) {
            args.push("-PluginDataPath", this.deviceFile, "-QbExe", exe);
            if (this.deviceIdentityFile)
                args.push("-DeviceSettingsPath", this.deviceIdentityFile);
            if (this.state.settings.qbProfile)
                args.push("-QbProfile", this.state.settings.qbProfile);
        }
        else
            args.push("-Uninstall");
        await new Promise((resolve, reject) => execFile(powerShell, args, { windowsHide: true }, (error) => error ? reject(error) : resolve()));
        if (!automatic)
            new Notice(enable ? "已启用 AniLink 登录检查" : "已停用 AniLink 登录检查");
    }
    async armIdleShutdown() {
        if (typeof process !== "undefined" && process.platform !== "win32")
            return;
        if (!this.downloaderStartedByAniLink || Number(this.state.settings.idleMinutes || 10) <= 0)
            return;
        await this.runScheduler(["-Once", "-ManageRunning"]);
    }
    deleteEpisodeFiles(show, episode) {
        const files = (episode.files || []).filter((f) => f.progress === 1 && f.localExists !== false);
        this.confirm("删除文件？", `删除本集 ${files.length} 个视频及其绑定的弹幕 XML，并清理空的下载子文件夹。保留观看记录。`, () => this.run(async () => {
            for (const file of files) {
                if (!file.remotePath && file.localIdentity) {
                    const stat = await fs.stat(file.path).catch(() => null);
                    if (stat && C.localMediaIdentity(stat) !== file.localIdentity)
                        throw Error("视频文件已变化，请刷新后再操作");
                }
            }
            const removedTasks = new Set();
            for (const file of files) {
                if (this.state.settings.deleteTorrentWithFiles !== false && file.hash && !file.localOnly &&
                    !removedTasks.has(file.hash) &&
                    allFiles(show).filter((media) => media.hash === file.hash).every((media) => files.includes(media))) {
                    await this.qb().call("torrents/delete", { hashes: file.hash, deleteFiles: "false" });
                    removedTasks.add(file.hash);
                }
                if (file.remotePath)
                    await this.deleteRemoteMedia(file);
                for (const target of [file.path, ...await pairedDanmakuPaths(file)].filter(Boolean))
                    await (this.mediaOperation ? this.mediaOperation("unlink", target) : fs.unlink(target)).catch((err) => {
                        if (err.code !== "ENOENT")
                            throw err;
                    });
                if (file.taskTitle && !show.blockedTitles.includes(file.taskTitle))
                    show.blockedTitles.push(file.taskTitle);
            }
            if (files.length)
                episode.skipBackfill = true;
            episode.files = (episode.files || []).filter((f) => !files.includes(f));
            await this.removeEmptyDownloadFolders(show, files);
            delete episode.danmaku;
            await this.persist();
            if (show.subscription.feed) {
                try {
                    await this.qb().setRule(show);
                }
                catch {
                    show.ruleError = "删除已完成，订阅规则更新待重试";
                    await this.persist();
                }
            }
            C.record(this.state, show.title + "：已删除本集文件");
        }));
    }
    logsModal() {
        new Panel(this, "日志", (el) => {
            const logs = [
                ...this.state.queue
                    .filter((j) => j.error)
                    .map((j) => ({ at: Date.now(), message: j.error })),
                ...this.state.events,
            ];
            const bar = el.createDiv("al-actions");
            button(bar, "导出日志", () => this.run(async () => {
                const file = path.join(path.dirname(this.deviceFile), "AniLink-log-" + Date.now() + ".txt");
                await fs.writeFile(file, logs
                    .map((l) => new Date(l.at).toISOString() + " " + l.message)
                    .join("\n"), "utf8");
                shell.showItemInFolder(file);
            }));
            const list = el.createDiv("al-log-list");
            for (const log of logs) {
                const row = list.createDiv("al-log-row");
                row.createEl("time", { text: time(log.at, this.state.settings.dateFormat) });
                row.createEl("p", { text: log.message });
            }
        }).open();
    }
    __autoCloseLogin(service) {
        const urls = {
            bili: "https://passport.bilibili.com/login",
            bangumi: "https://bgm.tv/login",
            fanku: "https://fankuhub.com/",
        };
        new Panel(this, "网页登录", (el, m) => {
            m.modalEl.addClass("al-web-modal");
            const guest = el.createEl("webview", { attr: { src: urls[service] } });
            guest.addClass("al-webview");
            button(el, "检查登录", () => this.run(async () => {
                if (service === "bili") {
                    const result = await this.http.json("https://api.bilibili.com/x/web-interface/nav");
                    new Notice(result.code === 0 && result.data?.isLogin
                        ? "B站已登录"
                        : "B站尚未登录");
                }
                else
                    new Notice("登录状态由网站保存，可在番剧信息中查看");
            }));
        }).open();
    }
    websiteLogin(service) {
        autoCloseLogin.call(this, service);
        if (service !== "bili")
            return;
        const modal = [...(this.panels || [])].at(-1);
        let pending = false;
        const timer = window.setInterval(async () => {
            if (!modal?.containerEl.isConnected) {
                window.clearInterval(timer);
                return;
            }
            if (pending)
                return;
            pending = true;
            try {
                const result = await this.http.json("https://api.bilibili.com/x/web-interface/nav");
                if (result.code === 0 && result.data?.isLogin) {
                    window.clearInterval(timer);
                    modal.close();
                    new Notice("已登录 " + result.data.uname);
                    await this.biliProfileRefresh?.();
                    this.biliProfileRefresh = null;
                }
            }
            catch { /* ignore */ }
            finally {
                pending = false;
            }
        }, 2500);
        this.register(() => window.clearInterval(timer));
    }
    async __settingsUploader(show, episode, file) {
        const started = Date.now();
        const uploaders = new Set(C.biliUploaderIds(this.state.settings.biliUploaders));
        if (!uploaders.size)
            return;
        const normal = show.episodes
            .filter((e) => e.type === 0)
            .sort((a, b) => a.sort - b.sort);
        const position = normal.findIndex((e) => e.id === episode.id) + 1;
        if (position < 1)
            throw Error("无法确定本季集数");
        const number = Number(episode.ep) || position;
        const candidates = new Map();
        const pendingAliases = this.ensureBangumiAliases(show);
        const names = C.biliNames(show, false);
        const shortName = names.filter((name) => !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name))
            .sort((a, b) => a.length - b.length)[0] || names[0];
        const queries = new Map(names.map((name, index) => [name + " 第" + number + "话", index < 2 ? 2 : 1]));
        for (const name of new Set([names[0], shortName, shortName && shortName + " 4K修复"].filter(Boolean)))
            queries.set(name, 1);
        if (shortName && Number(episode.sort) > 0 && Number(episode.sort) !== number)
            queries.set(shortName + " 第" + episode.sort + "话", 1);
        this.biliSearchCache ||= new Map();
        for (const [key, value] of this.biliSearchCache)
            if (Date.now() - value.at >= 90000)
                this.biliSearchCache.delete(key);
        const search = async (keyword, limit) => {
            try {
                for (let page = 1; page <= limit; page++) {
                    const key = JSON.stringify([keyword, page]);
                    let cached = this.biliSearchCache.get(key);
                    if (!cached || Date.now() - cached.at >= 90000) {
                        const response = await this.http.json("https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=" +
                            encodeURIComponent(keyword) + "&page=" + page, "GET", undefined, { Referer: "https://www.bilibili.com/" });
                        if (response.code !== 0)
                            throw Error(response.message || String(response.code));
                        cached = { at: Date.now(), data: response.data };
                        if (this.biliSearchCache.size >= 128)
                            this.biliSearchCache.delete(this.biliSearchCache.keys().next().value);
                        this.biliSearchCache.set(key, cached);
                    }
                    for (const candidate of cached.data?.result || [])
                        if (/^BV[0-9A-Za-z]+$/.test(candidate.bvid) && uploaders.has(String(candidate.mid)))
                            candidates.set(candidate.bvid, candidate);
                    if (page >= Number(cached.data?.numPages || 1))
                        break;
                }
            }
            catch (error) {
                C.record(this.state, `${show.title} 第${number}集 · 搜索词 ${keyword}：${error.message}`);
            }
        };
        for (const [keyword, limit] of queries)
            await search(keyword, limit);
        if (!Array.isArray(show.bangumiAliases)) {
            let timer;
            try {
                await Promise.race([pendingAliases, new Promise((resolve) => { timer = setTimeout(resolve, 1500); })]);
            }
            finally {
                clearTimeout(timer);
            }
        }
        const aliases = C.biliNames(show).filter((name) => !names.includes(name) && /[\p{L}\p{N}]/u.test(name))
            .sort((a, b) => Number(/\p{Script=Han}/u.test(b)) - Number(/\p{Script=Han}/u.test(a))).slice(0, 4);
        for (const name of aliases)
            await search(name + " 第" + number + "话", 1);
        if (aliases[0] && !queries.has(aliases[0]))
            await search(aliases[0], 1);
        const freshNodes = new Map();
        const sources = [], comments = new Map();
        const matchedCids = new Set();
        for (const candidate of candidates.values()) {
            try {
                const detail = await this.http.json("https://api.bilibili.com/x/web-interface/view?bvid=" +
                    encodeURIComponent(candidate.bvid));
                if (detail.code !== 0) {
                    C.record(this.state, `${show.title} 第${number}集 · UP ${candidate.mid} · ${candidate.bvid}：视频详情读取失败 ${detail.code} ${detail.message || ""}`);
                    continue;
                }
                if (!uploaders.has(String(detail.data?.owner?.mid)))
                    continue;
                const title = detail.data.title || "";
                const pages = C.biliMatchingPages(show, episode, detail.data);
                for (const { page, verifyEpisode } of pages) {
                    try {
                        if (matchedCids.has(page.cid))
                            continue;
                        if (verifyEpisode && this.state.settings.calibrateDanmaku === false) {
                            C.record(this.state, `${show.title} 第${number}集 · ${candidate.bvid} P${page.page}：需用正片音轨确认`);
                            continue;
                        }
                        let calibration = { offsetSeconds: 0, disabled: true };
                        if (this.state.settings.calibrateDanmaku !== false) {
                            const play = await this.http.json("https://api.bilibili.com/x/player/playurl?bvid=" +
                                candidate.bvid +
                                "&cid=" +
                                page.cid +
                                "&fnval=16");
                            const audio = play.data?.dash?.audio?.at(-1);
                            const audioUrl = audio?.baseUrl || audio?.base_url;
                            if (!audioUrl)
                                throw Error("来源音轨不可用");
                            try {
                                calibration = await this.queueAlignment(audioUrl, file.path, { verifyEpisode });
                            }
                            catch (error) {
                                if (verifyEpisode || !/Opening audio confidence|Ambiguous opening audio/i.test(error.message))
                                    throw error;
                                calibration = await this.queueAlignment(audioUrl, file.path, { verifyEpisode: true });
                            }
                        }
                        const result = await this.http.request("https://comment.bilibili.com/" + page.cid + ".xml");
                        const doc = new DOMParser().parseFromString(result.text, "text/xml");
                        this.filterDanmaku?.(doc);
                        if (doc.querySelector("parsererror") ||
                            doc.documentElement.tagName !== "i")
                            throw Error("B站弹幕格式错误");
                        let count = 0;
                        for (const node of doc.querySelectorAll("d")) {
                            const identity = alignDanmakuNode(node, page.cid, (time) => time + calibration.offsetSeconds);
                            if (Number(node.getAttribute("p").split(",")[0]) < 0)
                                continue;
                            freshNodes.set(identity, node);
                            comments.set(identity, new XMLSerializer().serializeToString(node));
                            count++;
                        }
                        matchedCids.add(page.cid);
                        sources.push({
                            bvid: candidate.bvid,
                            cid: page.cid,
                            page: page.page,
                            calibration,
                            mid: detail.data.owner.mid,
                            title,
                            count,
                        });
                    }
                    catch (error) {
                        C.record(this.state, `${show.title} 第${number}集 · UP ${candidate.mid} · ${candidate.bvid} P${page.page}：${error.message}`);
                    }
                }
            }
            catch (error) {
                C.record(this.state, `${show.title} 第${number}集 · UP ${candidate.mid} · ${candidate.bvid}：${error.message}`);
            }
        }
        for (const uid of uploaders)
            if (!sources.some((source) => String(source.mid) === uid)) {
                const found = [...candidates.values()].filter((item) => String(item.mid) === uid).map((item) => item.bvid);
                C.record(this.state, `${show.title} 第${number}集 · ${this.biliUploaderCache?.get(uid)?.name || "UP"}（UID ${uid}）：${found.length ? "候选未确认到可用的同集分 P · " + found.join("、") : "未搜到候选视频"}`);
            }
        if (!sources.length)
            throw Error(`${show.title} 第${number}集 · UP ${[...uploaders].join(",")}：没有通过校验的弹幕来源`);
        if (!comments.size)
            throw Error(`${show.title} 第${number}集：已匹配 ${sources.length} 个来源，来源弹幕为空或均被屏蔽`);
        const target = await this.localDanmakuTarget(file);
        let existing = "";
        try {
            existing = await fs.readFile(target, "utf8");
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
        if (existing && !this.danmakuResetPaths?.has(target) &&
            (!file.danmakuOptions || file.danmakuOptions === danmakuOptions(this.state.settings, show, episode))) {
            const old = new DOMParser().parseFromString(existing, "text/xml");
            if (old.querySelector("parsererror"))
                throw Error("已有弹幕 XML 无法解析，已保留原文件");
            const alignments = new Map(sources.map(({ cid, calibration }) => [String(cid), (time) => time + calibration.offsetSeconds]));
            for (const node of (this.retainedDanmaku ? await this.retainedDanmaku(existing, freshNodes.values(), old.querySelectorAll("d"), alignments, mergeDanmakuNodes) : mergeDanmakuNodes(freshNodes.values(), old.querySelectorAll("d"), alignments))) {
                const identity = node.getAttribute("anilink-key") || node.getAttribute("p") + "|" + node.textContent;
                comments.set(identity, new XMLSerializer().serializeToString(node));
            }
        }
        await fs.writeFile(target, '<?xml version="1.0" encoding="UTF-8"?><i>' +
            [...comments.values()].join("") +
            "</i>", "utf8");
        this.danmakuResetPaths?.delete(target);
        file.danmakuPath = target;
        file.danmakuOptions = danmakuOptions(this.state.settings, show, episode);
        file.danmakuMatchVersion = 3;
        file.danmakuPreparedAt = Date.now();
        episode.danmaku = {
            ...episode.danmaku,
            sources,
            xmlPath: target,
            count: comments.size,
            saved: true,
            biliMatchedAt: Date.now(),
        };
        await this.persist();
        return { sources, count: comments.size, elapsedMs: Date.now() - started };
    }
    prepareUploaderDanmaku(show, episode, file, background = false) {
        if (this.disposed)
            return Promise.resolve();
        const jobs = this.danmakuJobs ||= new Map();
        const key = JSON.stringify([show.id, episode.id, mediaFileKey(file), file.path, file.localIdentity]);
        const pending = jobs.get(key);
        if (pending) {
            if (!background)
                pending.background = false;
            this.pumpDanmaku();
            return pending.promise;
        }
        const job = { show, episode, file, background, key };
        job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
        jobs.set(key, job);
        this.pumpDanmaku();
        return job.promise;
    }
    suspendSearch(modal) {
        if (this.state.settings.browserMode !== "obsidian")
            return;
        modal.containerEl.hidden = true;
        const event = this.app.workspace.on("active-leaf-change", (leaf) => {
            if (leaf?.view?.getViewType() !== VIEW)
                return;
            modal.containerEl.hidden = false;
            this.app.workspace.offref(event);
        });
        this.register(() => this.app.workspace.offref(event));
    }
    async cleanupShow(show, { allowStart = false } = {}) {
        show.subscription.enabled = false;
        show.cleanupPending = true;
        await this.persist();
        const root = path.resolve(this.state.settings.downloadRoot || path.join(os.homedir(), "Videos", "Anime"));
        const configured = show.subscription.savePath;
        const folder = path.resolve(configured || await this.showFolder(show, root));
        const relative = path.relative(root, folder);
        if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
            throw Error("清理目录必须是番剧下载目录内的独立文件夹");
        const shared = this.state.shows.some((other) => other.id !== show.id &&
            allFiles(other).some((file) => file.path &&
                (file.path === folder || file.path.startsWith(folder + path.sep))));
        if (shared)
            throw Error("其他番剧仍使用该文件夹，清理已保留");
        const hashes = [
            ...new Set(allFiles(show)
                .filter((file) => file.hash && !file.localOnly)
                .map((file) => file.hash)),
        ];
        if (show.subscription.feed || hashes.length) {
            await this.ensureDownloader({ allowStart });
            if (show.subscription.feed)
                await this.removeManagedSubscription(show);
            for (const hash of hashes)
                await this.qb().call("torrents/delete", { hashes: hash, deleteFiles: "false" });
        }
        await fs.rm(folder, { recursive: true, force: true });
        for (const episode of show.episodes)
            episode.files = [];
        show.unmatched = [];
        show.subscription.feed = "";
        show.cleanupPending = false;
        C.record(this.state, show.title + "：已清理番剧目录与RSS任务");
        await this.persist();
    }
    async retryPendingCleanup() {
        for (const show of this.state.shows.filter((s) => s.cleanupPending)) {
            try {
                await this.cleanupShow(show);
            }
            catch (error) {
                C.record(this.state, "番剧清理待重试：" + error.message);
            }
        }
    }
    buildConnectionsModal() {
        new Panel(this, "连接配置", (el, modal) => {
            modal.modalEl.addClass("al-connections-flat");
            const inputs = {}, settings = this.state.settings;
            const section = (title) => {
                const area = el.createDiv("al-connection-section");
                area.createEl("h3", { text: title });
                return area;
            };
            const add = (area, key, label, type = "text") => (inputs[key] = field(area, label, settings[key] || "", type));
            const bgm = section("Bangumi");
            const tokenRow = bgm.createDiv("al-token-row");
            const token = add(tokenRow, "bgmToken", "Access Token", "password");
            const inputWrap = token.parentElement.createDiv("al-token-input");
            inputWrap.appendChild(token);
            const paste = button(inputWrap, "", () => {
                token.value = desktop.remote.clipboard.readText().trim();
            });
            paste.setAttribute("aria-label", "粘贴 Token");
            setIcon(paste, "clipboard-paste");
            button(tokenRow, "获取 Token", () => this.openWebsite("https://next.bgm.tv/demo/access-token"));
            const qb = section("qBittorrent");
            if (!settings.qbUrl)
                settings.qbUrl = "http://127.0.0.1:8080";
            add(qb, "qbUrl", "Web UI 地址");
            const qbExe = add(qb, "qbExe", "程序路径");
            this.pathPicker(qbExe, false);
            add(qb, "qbUser", "用户名");
            add(qb, "qbPassword", "密码", "password");
            const directory = add(qb, "downloadRoot", "下载目录");
            this.pathPicker(directory, true);
            const storage = section("远程服务");
            inputs.remoteEnabled = select(storage, "启用远程媒体", String(!!settings.remoteEnabled), { false: "关闭", true: "开启" });
            inputs.remoteProtocol = select(storage, "服务类型", settings.remoteProtocol || "webdav", {
                webdav: "WebDAV", sftp: "SFTP", ftp: "FTP", ftps: "FTPS", smb: "SMB",
            });
            add(storage, "remoteAddress", "服务地址");
            add(storage, "remoteUser", "用户名");
            const remotePassword = add(storage, "remotePassword", "密码", "password");
            const passwordRow = remotePassword.parentElement.createDiv("al-token-row");
            const passwordBox = passwordRow.createDiv("al-token-input");
            passwordBox.appendChild(remotePassword);
            const readRemote = () => ({ ...settings, ...Object.fromEntries(Object.entries(inputs).map(([key, node]) => [key, node.value.trim()])) });
            const remoteStatus = storage.createEl("p", { cls: "al-muted" });
            button(passwordRow, "检查连接", () => this.run(async () => {
                await this.remoteDirectories(readRemote(), inputs.remoteDirectory.value || "/");
                remoteStatus.setText("连接成功");
            }));
            const remoteDirectory = add(storage, "remoteDirectory", "远程目录");
            const directoryRow = remoteDirectory.parentElement.createDiv("al-path-picker");
            directoryRow.appendChild(remoteDirectory);
            button(directoryRow, "选择路径", () => this.chooseRemoteDirectory(readRemote(), remoteDirectory));
            qb.createEl("p", {
                text: "在 qBittorrent 工具 → 选项 → Web UI 中启用服务，自行设置用户名和密码，然后填写到这里。",
                cls: "al-muted",
            });
            const player = section("播放器");
            player.createEl("p", {
                text: "推荐使用弹弹play；PotPlayer、mpv、VLC等视频播放器，需要安装对应弹幕扩展。",
                cls: "al-muted",
            });
            const executable = add(player, "playerExe", "程序路径");
            this.pathPicker(executable, false);
            button(player, "自动检测", () => this.run(async () => {
                executable.value = (await this.detectPlayer()) || executable.value;
            }));
            const bili = section("bilibili");
            this.biliAccountPanel(bili);
            renderBiliUploaders(this, bili);
            const save = async () => {
                const values = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.trim()]));
                Object.assign(settings, values);
                settings.remoteEnabled = values.remoteEnabled === "true";
                await this.persist();
            };
            button(el, "保存", () => this.run(async () => {
                await save();
                modal.close();
            }), "mod-cta");
        }).open();
    }
    pathPicker(input, directory) {
        const row = input.parentElement.createDiv("al-path-picker");
        row.appendChild(input);
        button(row, "选择路径", () => this.run(async () => {
            const result = await desktop.remote.dialog.showOpenDialog({
                properties: [directory ? "openDirectory" : "openFile"],
                filters: directory
                    ? undefined
                    : [{ name: "程序", extensions: ["exe"] }],
            });
            if (!result.canceled && result.filePaths[0])
                input.value = result.filePaths[0];
        }));
    }
    async detectPlayer() {
        const candidates = [
            "D:/Application/DanDanPlay/dandanplay.exe",
            path.join(process.env.ProgramFiles || "C:/Program Files", "DanDanPlay/dandanplay.exe"),
            path.join(process.env.LOCALAPPDATA || "", "DanDanPlay/dandanplay.exe"),
        ];
        for (const file of candidates) {
            try {
                await fs.access(file);
                return file;
            }
            catch { /* ignore */ }
        }
        new Notice("未检测到播放器，请手动选择程序");
        return null;
    }
    biliAccountPanel(el) {
        const profile = el.createDiv("al-bili-profile"), actions = el.createDiv("al-actions");
        const refresh = async () => {
            profile.empty();
            try {
                const result = await this.http.json("https://api.bilibili.com/x/web-interface/nav");
                const loggedIn = result.code === 0 && result.data?.isLogin;
                for (const control of actions.children) {
                    if (control.textContent === "登录")
                        control.hidden = !!loggedIn;
                    if (control.textContent === "退出登录")
                        control.hidden = !loggedIn;
                }
                if (!loggedIn) {
                    profile.setText("未登录");
                    return;
                }
                const user = result.data;
                const identity = profile.createDiv("al-bili-identity");
                if (user.face)
                    identity.createEl("img", {
                        attr: { src: user.face, referrerpolicy: "no-referrer", alt: "" },
                    });
                identity.createSpan({ text: user.uname + " · UID " + user.mid });
                button(profile.createDiv("al-bili-profile-actions"), "打开主页", () => this.openWebsite("https://space.bilibili.com/" + user.mid));
            }
            catch (error) {
                profile.setText("登录状态检查失败");
                C.record(this.state, error.message);
            }
        };
        button(actions, "登录", () => {
            this.biliProfileRefresh = refresh;
            this.websiteLogin("bili");
        });
        button(actions, "测试登录状态", () => this.run(refresh));
        button(actions, "退出登录", () => this.run(async () => {
            const session = desktop.remote.session.defaultSession;
            const cookies = await session.cookies.get({ domain: ".bilibili.com" });
            for (const cookie of cookies)
                await session.cookies.remove("https://" + cookie.domain.replace(/^\./, "") + cookie.path, cookie.name);
            await session.cookies.flushStore();
            await refresh();
        }));
        refresh().catch((error) => profile.setText("登录状态读取失败：" + error.message));
        [...actions.children].find((control) => control.textContent === "退出登录")?.addClass("mod-warning");
    }
    settingsModal() {
        this.buildConnectionsModal();
        const modal = [...(this.panels || [])].at(-1);
        if (!modal)
            return;
        modal.titleEl.empty();
        modal.modalEl.addClass("al-refined-connections");
        for (const input of modal.contentEl.querySelectorAll("input[type=password]")) {
            const row = input.parentElement;
            const eye = button(row, "", () => {
                input.type = input.type === "password" ? "text" : "password";
                setIcon(eye, input.type === "password" ? "eye-off" : "eye");
                eye.setAttribute("aria-label", input.type === "password" ? "显示密码" : "隐藏密码");
            });
            eye.addClass("al-password-eye");
            eye.setAttribute("aria-label", "显示密码");
            setIcon(eye, "eye-off");
        }
        for (const button of [...modal.contentEl.querySelectorAll("button")]) {
            if (button.textContent === "自动检测")
                button.remove();
            if (button.textContent === "保存")
                button.addClass("al-save-connections");
            if (button.textContent === "退出登录")
                button.addClass("mod-warning");
        }
        for (const p of modal.contentEl.querySelectorAll("p"))
            if (p.textContent.includes("弹弹play支持"))
                p.setText("推荐使用弹弹play；PotPlayer、mpv、VLC等视频播放器，需要安装对应弹幕扩展。");
        const player = [...modal.contentEl.querySelectorAll(".al-connection-section")].find((section) => section.querySelector("h3")?.textContent === "播放器");
        if (!player)
            return;
        const calibration = player.createDiv("al-calibration-settings");
        calibration.createEl("h3", { text: "弹幕偏移纠正" });
        const enabled = calibration.createEl("input", { attr: { type: "checkbox" } });
        enabled.checked = this.state.settings.calibrateDanmaku !== false;
        const label = calibration.createEl("label", { text: "播放前校准弹幕" });
        label.prepend(enabled);
        enabled.onchange = async () => {
            this.state.settings.calibrateDanmaku = enabled.checked;
            await this.persist();
        };
        const status = calibration.createEl("p", { cls: "al-calibration-status" });
        const check = calibration.createDiv("al-actions al-calibration-actions");
        const installers = calibration.createDiv("al-actions al-calibration-installers");
        const installButtons = {};
        const inspect = async () => {
            const result = await this.calibrationDependencies();
            status.setText(`Python：${result.python ? "已就绪" : "未找到"}；NumPy：${result.numpy ? "已就绪" : "未安装"}；FFmpeg：${result.ffmpeg ? "已就绪" : "未找到"}`);
            for (const [key, control] of Object.entries(installButtons))
                control.hidden = result[key];
            return result;
        };
        installButtons.python = button(installers, "安装 Python", () => this.openWebsite(process.platform === "win32" ? "https://www.python.org/downloads/windows/" : "https://www.python.org/downloads/"));
        installButtons.numpy = button(installers, "安装 NumPy", () => this.run(async () => {
            if (!(await this.calibrationDependencies()).python)
                throw Error("未找到 Python，请先安装 Python 后重新打开 Obsidian");
            await this.installCalibrationNumpy();
            await inspect();
        }));
        installButtons.ffmpeg = button(installers, "安装 FFmpeg", () => this.openWebsite("https://ffmpeg.org/download.html"));
        for (const control of Object.values(installButtons))
            control.hidden = true;
        button(check, "检查依赖", () => this.run(inspect));
        inspect().catch(() => status.setText("无法检查依赖"));
    }
    async calibrationPython() {
        const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
        for (const program of candidates) {
            const found = await new Promise((resolve) => execFile(program, ["--version"], { windowsHide: true, timeout: 10000 }, (error) => resolve(!error)));
            if (found)
                return program;
        }
        throw Error("未找到 Python，请安装后重新检查依赖");
    }
    async calibrationDependencies() {
        const probe = (program, args) => new Promise((resolve) => execFile(program, args, { windowsHide: true, timeout: 10000 }, (error) => resolve(!error)));
        const program = await this.calibrationPython().catch(() => null);
        const [numpy, ffmpeg] = await Promise.all([
            program ? probe(program, ["-c", "import numpy"]) : false,
            probe("ffmpeg", ["-version"]),
        ]);
        return { python: !!program, numpy, ffmpeg };
    }
    async installCalibrationNumpy() {
        const program = await this.calibrationPython();
        return new Promise((resolve, reject) => execFile(program, ["-m", "pip", "install", "--user", "numpy"], { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 }, (error, _stdout, stderr) => error ? reject(Error(String(stderr || "NumPy 安装失败"))) : resolve()));
    }
    async alignSourceAudio(source, target, { verifyEpisode = false } = {}) {
        const program = await this.calibrationPython();
        const script = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "align-audio.py");
        await fs.writeFile(script, this.bundledAudioScript, "utf8");
        return new Promise((resolve, reject) => execFile(program, [script, source, target, ...(verifyEpisode ? ["--verify-episode"] : [])], { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
            if (error) {
                const cause = String(stderr).match(/ValueError:\s*([^\r\n]+)/)?.[1];
                reject(Error(cause === "Episode audio does not match" ? "正片音轨未通过同集核验" :
                    cause || "音频校准失败，请检查 Python、NumPy、FFmpeg 与来源音轨"));
                return;
            }
            try {
                resolve(JSON.parse(stdout));
            }
            catch {
                reject(Error("音频校准结果无效"));
            }
        }));
    }
    async ensureDownloader({ allowStart = true } = {}) {
        try {
            await this.qb().call("app/version");
            return;
        }
        catch (error) {
            if (!/ERR_CONNECTION_REFUSED|ECONNREFUSED/.test(error.message))
                throw error;
            if (!allowStart)
                throw Error("下载器未运行；刷新只会记录状态，不会自动启动它");
        }
        const host = new URL(this.state.settings.qbUrl).hostname;
        if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host))
            throw Error("远程下载器不可达，请检查服务");
        if (!this.downloaderStarting)
            this.downloaderStarting = (async () => {
                await this.openDownloader({ refreshSubscriptions: false });
                this.downloaderStartedByAniLink = true;
                await this.waitForDownloader();
            })().finally(() => {
                this.downloaderStarting = null;
            });
        return this.downloaderStarting;
    }
    async onExternalSettingsChange() {
        await this.saveChain;
        const incoming = await this.rawLoadData();
        if (incoming?.storage !== "vault" || !Array.isArray(incoming.state?.shows))
            return;
        const local = DeviceModel.captureLocal(this.records, this.deviceBaseline, DeviceModel.project(this.state), this.deviceId);
        const combined = DeviceModel.merge(local, incoming.records);
        if (DeviceModel.sameRecords(combined, this.records)) {
            if (!incoming.records || DeviceModel.sameRecords(combined, incoming.records))
                return;
            this.records = combined;
            await this.persist();
            return;
        }
        DeviceModel.apply(this.state, combined, C.newShow);
        this.records = combined;
        this.deviceBaseline = DeviceModel.project(this.state);
        C.reconcileQueue(this.state);
        await this.persist();
        this.redraw();
    }
    syncModal() {
        this.app.setting.open();
        this.app.setting.openTabById(this.manifest.id);
    }
    async syncBiliFilters() {
        const response = await this.http.json("https://api.bilibili.com/x/dm/filter/user", "GET", undefined, { Referer: "https://www.bilibili.com/" });
        if (response.code !== 0 || !Array.isArray(response.data?.rule))
            throw Error("屏蔽词同步失败，请确认 B站登录有效");
        this.state.settings.biliFilterRules = response.data.rule.filter((rule) => [0, 1, 2].includes(rule.type));
        this.state.settings.biliFilterRevision = (this.state.settings.biliFilterRevision || 0) + 1;
        await this.persist();
        this.notify("sync", "已同步 " + this.state.settings.biliFilterRules.length + " 条屏蔽规则");
    }
    filterDanmaku(document) {
        for (const node of document.querySelectorAll("d")) {
            const blocked = (this.state.settings.biliFilterRules || []).some((rule) => {
                if (rule.enabled === false)
                    return false;
                if (rule.type === 0)
                    return node.textContent.includes(rule.filter);
                if (rule.type === 2)
                    return node.getAttribute("p")?.split(",")[6] === rule.filter;
                try {
                    return new RegExp(rule.filter, "i").test(node.textContent);
                }
                catch {
                    return false;
                }
            });
            if (blocked)
                node.remove();
        }
    }
    filterRulesModal() {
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
                for (const control of tabs.children)
                    control.classList.toggle("mod-cta", control.textContent === ["关键词", "正则表达式", "屏蔽用户"][Number(kind.value)]);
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
                if (!filter)
                    throw Error("请输入屏蔽内容");
                if (kind.value === "1") {
                    try {
                        new RegExp(filter);
                    }
                    catch {
                        throw Error("正则表达式无效");
                    }
                }
                if (editedRule && rules.includes(editedRule))
                    Object.assign(editedRule, { type: Number(kind.value), filter });
                else
                    rules.push({ type: Number(kind.value), filter, enabled: true });
                editedRule = null;
                await persistRules();
                value.value = "";
                render();
            }));
            render();
            el.appendChild(list);
        }).open();
    }
    async refreshRssSubscriptions() {
        if (this.rssRefreshPromise)
            return this.rssRefreshPromise;
        this.rssRefreshPromise = this.refreshActiveFeeds().finally(() => { this.rssRefreshPromise = null; });
        return this.rssRefreshPromise;
    }
    async refreshActiveFeeds() {
        let errors = 0;
        const active = this.state.shows.filter(item => item.subscription?.enabled && item.subscription.feed);
        let cursor = 0;
        const worker = async () => {
            while (!this.disposed && cursor < active.length) {
                const show = active[cursor++];
                const sub = show.subscription;
                if (!sub.enabled || !sub.feed)
                    continue;
                try {
                    if ((show.subscription.backend || this.state.settings?.defaultBackend || "native") === "native") {
                        try {
                            await this.queueTaggedRssEpisodes(show);
                        }
                        catch (error) {
                            errors++;
                            C.record(this.state, show.title + " · RSS 检查失败：" + error.message);
                        }
                        if (sub !== show.subscription || !sub.enabled || this.disposed)
                            continue;
                        await this.qb().setRule(show);
                    }
                    await this.qb().call("rss/refreshItem", { itemPath: C.feedPath(show) });
                }
                catch (error) {
                    errors++;
                    C.record(this.state, `${show.title} · RSS 刷新失败：${error.message}`);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(3, active.length) }, worker));
        return errors;
    }
    async queueTaggedRssEpisodes(show) {
        if (this.taggedRssQueue?.has(show.id))
            return;
        this.taggedRssQueue ||= new Set();
        this.taggedRssQueue.add(show.id);
        try {
            const sub = show.subscription;
            const rows = await this.readFeed(sub.feed).catch(async (error) => {
                const feeds = await this.qb().call("rss/items?withData=true").catch(() => null);
                const live = feeds?.[C.feedPath(show)];
                if (live?.url !== sub.feed || !live.articles?.length)
                    throw error;
                C.record(this.state, show.title + " · 在线读取失败，使用下载器中的订阅记录");
                return live.articles.map(row => ({ ...row, url: row.torrentURL || row.url }));
            });
            if (sub !== show.subscription || !sub.enabled || this.disposed)
                return;
            if (sub.verifiedSubject === show.id && !sub.singleTitles?.length) {
                const titles = new Set(sub.specialTitles || []);
                for (const row of rows)
                    if (C.singleTarget(show, row)?.type === 1 && C.previewMatch(row.title, sub, false))
                        titles.add(row.title);
                sub.specialTitles = [...titles];
            }
            if (sub.singleTitles?.length) {
                const titles = new Set(sub.singleTitles);
                for (const row of rows) {
                    const target = C.singleTarget(show, row) || (!C.singleMain(show) && C.parseEpisode(row.title) === null &&
                        C.resolveEpisode({ ...show, subscription: { verifiedSubject: show.id } }, row.title));
                    const sameKind = C.singleMain(show) || sub.singleTargets?.some(t => show.episodes.some(e => e.id === t.id && e.type === target?.type));
                    if (!titles.has(row.title) && target && sameKind &&
                        C.previewMatch(row.title, { ...sub, singleTitles: [row.title] })) {
                        titles.add(row.title);
                        (sub.singleTargets ||= []).push({ title: row.title, id: target.id });
                    }
                }
                sub.singleTitles = [...titles];
            }
            if (this.prepareRevisions)
                await this.prepareRevisions(show, sub, rows);
            await this.rememberMikanFeed?.(show, rows).catch(error => C.record(this.state, "后台追番计划保存失败 " + error.message));
            const candidates = C.missingReleases(show, rows);
            const gaps = this.planFeed ? await this.planFeed(show, candidates) : candidates;
            let failed = 0;
            for (const { ep, article } of gaps) {
                if (!sub.enabled || sub !== show.subscription || this.disposed)
                    break;
                try {
                    const current = show.episodes.find(e => e.id === ep.id);
                    if (!current || current.watched || current.skipBackfill || current.files?.some(f => f.localExists !== false))
                        continue;
                    await this.downloadRelease(show, article, false, ep.id, sub);
                }
                catch (error) {
                    failed++;
                    C.record(this.state, show.title + " · RSS 入队失败：" + error.message);
                }
            }
            if (failed)
                throw Error(failed + " 个分集入队失败");
        }
        finally {
            this.taggedRssQueue.delete(show.id);
        }
    }
    async focusLocalPlayer() {
        if (process.platform !== "win32")
            return;
        const script = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "focus-player.ps1");
        await fs.writeFile(script, this.bundledFocusScript, "utf8");
        await new Promise((resolve, reject) => execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-File", script, "-Executable", this.state.settings.playerExe], { windowsHide: true }, (error) => error ? reject(error) : resolve()));
    }
    queueAlignment(...args) {
        const task = (this.alignmentTail || Promise.resolve()).then(() => {
            if (this.disposed)
                throw Error("插件已卸载");
            return this.alignSourceAudio(...args);
        });
        this.alignmentTail = task.then(() => undefined, () => undefined);
        return task;
    }
    pumpDanmaku() {
        const jobs = [...this.danmakuJobs.values()];
        const active = jobs.filter(j => j.running);
        if (this.disposed || active.length >= 2)
            return;
        const job = jobs.find(j => !j.running && !j.background) ||
            (!active.length && jobs.find(j => !j.running));
        if (!job)
            return;
        job.running = true;
        const finish = () => {
            this.danmakuJobs.delete(job.key);
            this.pumpDanmaku();
        };
        this.runDanmakuJob(job.show, job.episode, job.file).then(result => { finish(); job.resolve(result); }, error => { finish(); job.reject(error); });
    }
    async runDanmakuJob(show, episode, file) {
        let uploaderResult;
        try {
            uploaderResult = await settingsUploader.call(this, show, episode, file);
        }
        catch (error) {
            C.record(this.state, `${show.title} 第${episode.sort}集 · UP ${C.biliUploaderIds(this.state.settings.biliUploaders).join(",")} · 弹幕获取失败：${error.message}`);
        }
        if (this.disposed)
            return;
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
                                    if ((await this.biliSource(candidateUrl)).length) {
                                        url = candidateUrl;
                                        break;
                                    }
                                }
                                catch (error) {
                                    C.record(this.state, "官方区域来源不可用：" + error.message);
                                }
                            }
                        }
                        catch (error) {
                            C.record(this.state, "官方番剧名称检索失败：" + error.message);
                        }
                        if (url)
                            break;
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
                        if (document.querySelector("parsererror") || document.documentElement.tagName !== "i")
                            throw Error("官方弹幕响应无效");
                        this.filterDanmaku(document);
                        const cuts = this.state.settings.biliCutAlignment === false ? [] : await this.officialCuts(show, number, match.cid);
                        const align = (time) => time + cuts.filter((cut) => time >= cut.at).reduce((total, cut) => total + cut.duration, 0);
                        for (const node of document.querySelectorAll("d"))
                            alignDanmakuNode(node, match.cid, align);
                        const target = await this.localDanmakuTarget(file);
                        try {
                            const existing = await fs.readFile(target, "utf8");
                            const previous = new DOMParser().parseFromString(existing, "text/xml");
                            if (previous.querySelector("parsererror"))
                                throw Error("已有弹幕 XML 无法解析，已保留原文件");
                            if (!this.danmakuResetPaths?.has(target) &&
                                (!file.danmakuOptions || file.danmakuOptions === danmakuOptions(this.state.settings, show, episode))) {
                                const alignments = new Map([[String(match.cid), align]]);
                                for (const node of (this.retainedDanmaku ? await this.retainedDanmaku(existing, document.querySelectorAll("d"), previous.querySelectorAll("d"), alignments, mergeDanmakuNodes) : mergeDanmakuNodes(document.querySelectorAll("d"), previous.querySelectorAll("d"), alignments)))
                                    document.documentElement.appendChild(document.importNode(node, true));
                            }
                        }
                        catch (error) {
                            if (error.code !== "ENOENT")
                                throw error;
                        }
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
            }
            catch (error) {
                C.record(this.state, `${show.title} 第${episode.sort}集 · 官方弹幕获取失败：${error.message}`);
            }
        }
        episode.danmaku ||= {};
        episode.danmaku.officialCheckedAt = Date.now();
        await this.persist();
        return uploaderResult;
    }
    async applyRssDefaults() {
        const settings = this.state.settings;
        for (const show of this.state.shows) {
            const sub = show.subscription;
            if (!sub?.feed || sub.customized || sub.profile)
                continue;
            Object.assign(sub, {
                quality: settings.rssDefaultQuality || "",
                language: settings.rssDefaultLanguage || "",
                exclude: settings.rssDefaultExclude || "",
            });
            await this.qb().setRule(show, sub);
        }
        await this.persist();
    }
    async prepareRevisions(show, sub, feedRows) {
        const policy = C.revisionPolicy(this.state.settings, sub);
        if (policy === "standard") {
            sub.supersededTitles = [];
            for (const episode of show.episodes)
                delete episode.pendingRevision;
        }
        if (sub.enabled && ["latest", "upgrade"].includes(policy)) {
            const rows = feedRows || await this.readFeed(sub.feed);
            const latest = new Map();
            for (const row of rows.filter((row) => C.previewMatch(row.title, { ...sub, supersededTitles: [] }))) {
                const explicit = C.rssEpisodeId(show, row);
                if (explicit === null)
                    continue;
                const episode = explicit ? show.episodes.find((item) => item.id === explicit) : C.resolveEpisode({ ...show, subscription: sub }, row.title);
                if (!episode || episode.watched)
                    continue;
                const revision = C.revisionNumber(row.title);
                const previous = latest.get(episode.id);
                if (!previous || revision > previous.revision)
                    latest.set(episode.id, { row, revision });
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
                    if (!old.size)
                        continue;
                    const replacementHashes = await this.rssReleaseHashes(best.row);
                    if (!replacementHashes.length)
                        continue;
                    for (const hash of old) {
                        if (show.episodes.some((other) => other.id !== episodeId && other.files?.some((file) => file.hash === hash)))
                            continue;
                        if (!replacementHashes.includes(hash.toLowerCase())) {
                            episode.pendingRevision = { hash, title: best.row.title, replacementHashes };
                            break;
                        }
                    }
                }
            }
        }
        sub.appliedRevisionPolicy = policy;
    }
    refresh(manual) {
        if (this.activeRefresh) {
            if (!manual || this.refreshIsManual)
                return this.activeRefresh;
            return this.activeRefresh.then(() => this.refresh(true));
        }
        this.refreshIsManual = manual;
        this.activeRefresh = this.runRefresh(manual).finally(() => { this.activeRefresh = null; });
        return this.activeRefresh;
    }
    async runRefresh(manual) {
        let message;
        if (manual)
            await this.refreshMedia();
        try {
            await this.retryFeedRemovals();
            message = await revisionRefresh.call(this, manual);
        }
        finally {
            if (!this.disposed && (!manual || this.state.shows.some(show => show.subscription?.enabled)))
                await this.refreshMedia();
        }
        await this.refreshMappedDanmaku();
        await this.retryPendingCleanup();
        await this.retireRevisions();
        await this.persist();
        this.redraw();
        if (manual)
            this.notify("refresh", message);
    }
    async retireRevisions() {
        for (const show of this.state.shows) {
            for (const episode of show.episodes.filter((episode) => C.revisionPolicy(this.state.settings, show.subscription) === "upgrade" && !episode.watched && episode.pendingRevision)) {
                const pending = episode.pendingRevision;
                const replacements = (episode.files || []).filter((file) => file.progress === 1 && file.localExists === true &&
                    file.hash !== pending.hash && pending.replacementHashes?.includes(file.hash?.toLowerCase()));
                if (!replacements.length || !show.subscription.enabled)
                    continue;
                if ([...(show.unmatched || []), ...show.episodes.filter((other) => other.id !== episode.id).flatMap((other) => other.files || [])]
                    .some((file) => file.hash === pending.hash))
                    continue;
                const old = episode.files.filter(file => file.hash === pending.hash);
                if (!old.length || old.some(file => file.progress !== 1 || file.remotePath || file.localExists === false))
                    continue;
                if (old.some(file => !file.localIdentity || !file.path))
                    continue;
                if (old.length !== replacements.length || replacements.some(file => !file.localIdentity || !file.path ||
                    old.some(previous => previous.localIdentity === file.localIdentity || C.mediaPathKey(previous.path) === C.mediaPathKey(file.path))))
                    continue;
                const safe = await Promise.all([...old, ...replacements].map(async (file) => C.localMediaIdentity(await fs.stat(file.path).catch(() => null)) === file.localIdentity));
                if (!safe.every(Boolean) || episode.watched || episode.pendingRevision !== pending)
                    continue;
                if (old.some(file => !file.localOnly)) {
                    const list = await this.qb().files(pending.hash);
                    if (!list?.length || list.some(row => C.VIDEO.test(row.name) && !old.some(file => file.index === row.index && file.name === row.name)))
                        continue;
                    await this.qb().call("torrents/delete", { hashes: pending.hash, deleteFiles: "false" });
                }
                for (const file of old) {
                    if (this.disposed || episode.watched || !show.subscription.enabled || episode.pendingRevision !== pending ||
                        !show.episodes.includes(episode) || !episode.files.includes(file) ||
                        C.localMediaIdentity(await fs.stat(file.path).catch(() => null)) !== file.localIdentity)
                        break;
                    await (this.mediaOperation ? this.mediaOperation("unlink", file.path) : fs.unlink(file.path));
                    episode.files = episode.files.filter(item => item !== file);
                }
                if (episode.files.some(file => file.hash === pending.hash))
                    continue;
                delete episode.pendingRevision;
                await this.persist();
            }
        }
    }
    async __libraryFolder(show, root) {
        const local = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(this.state.settings.qbUrl || "http://127.0.0.1").hostname);
        if (show.subscription.savePath && (!local || C.isLocalPath(show.subscription.savePath)))
            return show.subscription.savePath;
        if (local && !C.isLocalPath(root))
            root = path.join(os.homedir(), "Videos", "Anime");
        const target = path.join(root, C.folderName(show.title, show.id));
        const oldName = show.title.replace(/[<>:"/\\|?*]/g, "_");
        const legacy = path.resolve(root, oldName);
        const relative = path.relative(path.resolve(root), legacy);
        if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
            try {
                if ((await fs.stat(legacy)).isDirectory())
                    return legacy;
            }
            catch { /* ignore */ }
        }
        return target;
    }
    showFolder(show, root) {
        if (C.isLocalPath(show.localLibraryPath) && show.status > 0)
            return Promise.resolve(show.localLibraryPath);
        return libraryFolder.call(this, show, root);
    }
    async officialCuts(show, episode, sourceCid) {
        if (!show.date)
            return [];
        const date = new Date(show.date);
        if (!Number.isFinite(date.getTime()))
            return [];
        const quarter = date.getUTCFullYear() + "." + (Math.floor(date.getUTCMonth() / 3) * 3 + 1);
        this.aniclipCache ||= new Map();
        try {
            if (!this.aniclipCache.has(quarter)) {
                const data = await this.http.json("https://aniclip.xrzyun.eu.org/timeline/" + quarter + ".json");
                if (this.aniclipCache.size >= 12)
                    this.aniclipCache.delete(this.aniclipCache.keys().next().value);
                this.aniclipCache.set(quarter, data);
            }
            const document = this.aniclipCache.get(quarter);
            const names = C.biliNames(show);
            const entry = Object.values(document.data?.[quarter] || {}).find((item) => item && names.includes(item.title));
            const seconds = (value) => String(value || "").split(":").reduce((total, part) => total * 60 + Number(part), 0);
            const cuts = [];
            for (const cut of entry?.list?.[String(episode)] || []) {
                if (cut.type !== "v_l" || !cut.t || !cut.source || !/b23\.tv|bilibili\.com/.test(cut.source))
                    continue;
                const sourceEpisode = cut.source.match(/ep(\d+)/)?.[1];
                if (!sourceEpisode)
                    continue;
                const response = await this.http.json("https://api.bilibili.com/pgc/view/web/season?ep_id=" + sourceEpisode);
                const matched = response.result?.episodes?.find((item) => String(item.id) === sourceEpisode);
                if (Number(matched?.cid) !== Number(sourceCid))
                    continue;
                const duration = seconds(cut.t), at = seconds(cut.ss);
                if (duration > 0 && Number.isFinite(at))
                    cuts.push({ at, duration, source: cut.source, attribution: "AniClip / 汇总酱 · CC BY-NC-SA 4.0" });
            }
            return cuts;
        }
        catch (error) {
            C.record(this.state, "删减时间数据读取失败：" + error.message);
            return [];
        }
    }
    notify(kind, message, duration) {
        const keys = { startup: "startupNotifications", playback: "playbackNotifications", progress: "progressNotifications", download: "downloadNotifications", refresh: "refreshNotifications", sync: "syncNotifications" };
        const fallback = kind !== "download";
        if ((this.state.settings[keys[kind]] ?? fallback) === false)
            return { hide() { }, setMessage() { } };
        return new Notice(message, duration);
    }
    libraryRoots() {
        const settings = this.state.settings;
        const configured = [C.isLocalPath(settings.libraryRoot) ? settings.libraryRoot : settings.downloadRoot,
            ...(settings.multiLibraryEnabled && Array.isArray(settings.extraLibraryRoots) ? settings.extraLibraryRoots : [])];
        configured.push(settings.downloadRoot);
        const roots = new Map();
        for (const value of configured) {
            if (typeof value !== "string" || !value.trim() || !C.isLocalPath(value.trim()))
                continue;
            const resolved = path.resolve(value.trim());
            const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
            roots.set(key, resolved);
        }
        return [...roots.values()];
    }
    async libraryDirectories(show) {
        const roots = this.libraryRoots();
        const directories = new Set();
        const saved = show.subscription?.savePath;
        if (saved && C.isLocalPath(saved) && path.isAbsolute(saved) &&
            !roots.some(root => C.mediaPathKey(root) === C.mediaPathKey(saved)) &&
            path.resolve(saved) !== path.parse(saved).root)
            directories.add(path.resolve(saved));
        if (roots.length)
            directories.add(await this.showFolder(show, roots[0]));
        for (const root of roots) {
            directories.add(path.join(root, C.folderName(show.title, show.id)));
            directories.add(path.join(root, show.title.replace(/[<>:"/\\|?*]/g, "_")));
        }
        return [...directories].filter((directory) => path.isAbsolute(directory));
    }
    async attachLocalLibrary(subject, directory, status) {
        if (!this.state.settings.bgmToken)
            throw Error("请先配置 Bangumi 访问令牌");
        const allowed = this.libraryRoots().some((root) => {
            const relative = path.relative(root, path.resolve(directory));
            return relative && !relative.startsWith("..") && !path.isAbsolute(relative);
        });
        if (!allowed || !(await fs.stat(directory)).isDirectory())
            throw Error("请选择已启用番剧库内的番剧目录");
        const me = await this.bgm().call("/v0/me");
        let remote;
        try {
            remote = await this.bgm().call(`/v0/users/${encodeURIComponent(me.username)}/collections/${subject.id}`);
        }
        catch (error) {
            if (!/404/.test(error.message))
                throw error;
        }
        if (!remote?.type) {
            if (![1, 2, 3, 4, 5].includes(status))
                throw Error("请选择收藏状态");
            await this.bgm().call(`/v0/users/-/collections/${subject.id}`, "POST", { type: status });
        }
        let show = this.state.shows.find((item) => item.id === Number(subject.id));
        if (!show) {
            show = C.newShow(subject);
            show.status = remote?.type || status;
            if (remote)
                Object.assign(show, { rate: remote.rate || 0, comment: remote.comment || "", private: !!remote.private });
            await this.updateEpisodes(show);
            this.state.shows.push(show);
        }
        show.status = remote?.type || status;
        show.localLibraryPath = directory;
        this.state.hiddenShows = (this.state.hiddenShows || []).filter((id) => id !== show.id);
        await this.scanLocalVideos();
        await this.persist();
        this.redraw();
        new Notice("已收藏并关联本地目录");
    }
    localLibraryModal() {
        new Panel(this, "手动关联本地番剧", (el, modal) => {
            modal.modalEl.addClass("al-local-library-modal");
            const query = field(el, "Bangumi 条目 ID 或番剧名称");
            const directory = field(el, "本地番剧目录");
            for (const input of [query, directory])
                input.parentElement.addClass("al-library-field");
            button(directory.parentElement, "选择目录", () => this.run(async () => {
                const result = await desktop.remote.dialog.showOpenDialog({ properties: ["openDirectory"] });
                if (!result.canceled)
                    directory.value = result.filePaths[0] || "";
            }));
            const status = select(el, "未收藏时加入", "3", { 1: "想看", 3: "在看", 2: "看过" });
            const results = el.createDiv("al-results");
            button(query.parentElement, "搜索条目", () => this.run(async () => {
                const value = query.value.trim();
                if (!value)
                    throw Error("请输入 Bangumi 条目 ID 或名称");
                const response = /^\d+$/.test(value) ? { data: [await this.bgm().call("/v0/subjects/" + value)] } : await this.bgm().search(value);
                results.empty();
                for (const subject of response.data || []) {
                    if (subject.type !== 2)
                        continue;
                    new Setting(results).setName(subject.name_cn || subject.name).setDesc(`${subject.id} · ${C.formatDate(subject.date, this.state.settings.dateFormat) || "日期未定"}`)
                        .addButton((control) => control.setButtonText("关联并收藏").onClick(() => this.run(async () => {
                        await this.attachLocalLibrary(subject, directory.value.trim(), Number(status.value));
                        modal.close();
                    })));
                }
            }));
        }).open();
    }
    async displayMetadata(show, cached) {
        const settings = this.state.settings;
        const base = settings.bgmMirror && settings.bgmMirrorData !== false ? "https://api.bgm.lat" : "https://api.bgm.tv";
        const read = () => new C.Bangumi(this.http, "", base).call("/v0/subjects/" + show.id);
        const subject = cached || await (this.queries ? this.queries.get(base + "/subjects/" + show.id, read, 300000) : read());
        if (!Array.isArray(show.bangumiAliases) && Number(subject.id) === Number(show.id)) {
            const aliases = C.bangumiAliases(subject);
            if (aliases)
                show.bangumiAliases = aliases;
        }
        show.displayMetadata = { title: subject.name_cn || subject.name, name: subject.name, cover: subject.images?.medium || subject.images?.common || "", source: "bangumi" };
    }
    async refreshDisplayMetadata() {
        for (const show of this.state.shows) {
            try {
                await this.displayMetadata(show);
            }
            catch (error) {
                C.record(this.state, `${show.title} · 显示数据读取失败：${error.message}`);
            }
        }
        await this.persist();
        this.redraw();
    }
}
class Connections extends PluginSettingTab {
    constructor(app, p) {
        super(app, p);
        this.p = p;
    }
    display() {
        const el = this.containerEl;
        const p = this.p;
        const s = p.state.settings;
        el.empty();
        el.addClass("al-plugin-settings", "al-settings-v2");
        const heading = (name) => new Setting(el).setName(name).setHeading().settingEl.addClass("al-settings-section-header");
        const save = async (key, value) => {
            if (["bgmToken", "bgmMirror", "bgmMirrorApi", "bgmMirrorData"].includes(key))
                p.queries?.clear();
            s[key] = value;
            await p.persist();
            if (["bgmMirror", "bgmMirrorWeb", "bgmMirrorApi", "bgmMirrorData"].includes(key))
                p.background("更新番剧数据源", () => p.refreshDisplayMetadata());
            if (key === "rssDefaultQuality" || key === "rssDefaultLanguage" || key === "rssDefaultExclude")
                await p.applyRssDefaults();
        };
        const { text, choice, toggle } = settingsControls(el, s, save, fn => p.run(fn));
        const picker = (row, getInput, directory) => sideAction(row, "选择路径", () => p.run(async () => {
            const result = await desktop.remote.dialog.showOpenDialog({
                properties: [directory ? "openDirectory" : "openFile"],
                filters: directory || process.platform !== "win32" ? undefined : [{ name: "程序", extensions: ["exe"] }],
            });
            if (!result.canceled && result.filePaths[0]) {
                getInput().value = result.filePaths[0];
                getInput().dispatchEvent(new Event("input", { bubbles: true }));
            }
        }));
        const sideAction = (row, label, action) => {
            row.settingEl.addClass("al-setting-has-side-action");
            row.addButton((control) => control.setButtonText(label).onClick(action));
        };
        function renderGeneralSettings() {
            heading("通用");
            choice("日期格式", "dateFormat", { "yyyy/mm/dd": "YYYY/MM/DD", "yyyy-mm-dd": "YYYY-MM-DD", "yyyy.mm.dd": "YYYY.MM.DD", "yyyymmdd": "YYYYMMDD",
                "mm/dd/yyyy": "MM/DD/YYYY", "mm-dd-yyyy": "MM-DD-YYYY",
                "dd/mm/yyyy": "DD/MM/YYYY", "dd-mm-yyyy": "DD-MM-YYYY", "dd.mm.yyyy": "DD.MM.YYYY",
                "yyyy年mm月dd日": "YYYY年MM月DD日",
            }, "yyyy/mm/dd").setClass("al-wide-select-setting");
            choice("网页打开方式", "browserMode", { external: "默认浏览器", obsidian: "Obsidian 内置" }, "external").setClass("al-wide-select-setting");
            toggle("默认打开第一个番剧", "openFirstShow", false);
            new Setting(el).setName("运行日志").setClass("al-log-setting").addButton((b) => b.setButtonText("查看日志").onClick(() => p.logsModal()));
            choice("日志记录范围", "logScope", { all: "全量操作", errors: "错误信息" }, "all");
            choice("日志缓存时间", "logRetention", { session: "退出后清除", day: "一天", week: "七天", forever: "长期保留" }, "session");
            toggle("启动通知", "startupNotifications", true);
            if (Platform.isDesktop)
                toggle("播放准备通知", "playbackNotifications", true);
            toggle("进度与状态通知", "progressNotifications", true);
            if (Platform.isDesktop)
                toggle("下载完成通知", "downloadNotifications", false);
            toggle("刷新完成通知", "refreshNotifications", true);
            toggle("同步完成通知", "syncNotifications", true);
        }
        function renderPageSettings() {
            heading("页面设置");
            choice("默认季度", "shelfQuarterDefault", { all: "全部季度", current: "当前季度", last: "上次设置" }, "all");
            choice("默认排序", "shelfSort", { ready: "最近更新", title: "名称", progress: "观看进度", added: "最近加入" }, "ready");
            if (Platform.isDesktop)
                choice("书架列数", "shelfColumns", { auto: "自动", 1: "单列", 2: "双列" }, "auto");
            toggle("显示标题原文", "showOriginalName", true);
            for (const status of [1, 3])
                new Setting(el).setName("搜索界面按钮展示 · " + C.STATUS[status]).addToggle((control) => control.setValue((s.searchStatuses || [3]).includes(status)).onChange((enabled) => p.run(async () => { const selected = new Set(s.searchStatuses || [3]); if (enabled)
                    selected.add(status);
                else
                    selected.delete(status); s.searchStatuses = [...selected]; await p.persist(); })));
            toggle("显示番剧信息面板", "informationPanel", true, "", (value) => { information.settingEl.hidden = !value; });
            const information = choice("默认番剧信息", "informationPage", { none: "不预览", fanku: "番库", bangumi: "Bangumi", trend: "评分趋势" }, "none");
            information.settingEl.hidden = s.informationPanel === false;
        }
        function renderBangumiSettings() {
            heading("Bangumi");
            const token = text("访问令牌", "bgmToken", "用于同步收藏、进度与评价。", true);
            sideAction(token.row, "获取 Token", () => p.openWebsite("https://next.bgm.tv/demo/access-token"));
            toggle("使用镜像网站", "bgmMirror", false, "使用 bgm.lat 镜像。", (enabled) => { mirrorControls.hidden = !enabled; });
            const mirrorControls = el.createDiv("al-settings-conditional");
            mirrorControls.hidden = !s.bgmMirror;
            for (const [name, key] of [["网页使用镜像网站", "bgmMirrorWeb"], ["API使用镜像网站", "bgmMirrorApi"], ["数据源使用镜像网站", "bgmMirrorData"]]) {
                const control = toggle(name, key, true);
                mirrorControls.appendChild(control.row.settingEl);
            }
            const syncInterval = text("自动同步间隔（分钟）", "bgmSyncMinutes", "0 为关闭定时同步。");
            syncInterval.row.settingEl.addClass("al-sync-interval-setting");
            syncInterval.input().inputMode = "numeric";
            toggle("启动时自动同步", "bgmSyncStartup", true);
            toggle("退出时自动同步", "bgmSyncExit", true);
            toggle("看到最后一集自动标记看过", "bgmAutoComplete", true);
            choice("冲突处理", "bgmConflictPolicy", { ask: "询问", remote: "以远端为准", local: "以本地为准" }, "ask");
            new Setting(el).setName("同步操作").setClass("al-sync-actions")
                .addButton((b) => b.setButtonText("推送").onClick(() => p.run(async () => { await p.sync(); if (!p.state.syncError)
                p.notify("sync", "Bangumi 推送完成"); })))
                .addButton((b) => b.setButtonText("拉取").onClick(() => p.run(async () => { await p.pullAccount(); p.notify("sync", "Bangumi 拉取完成"); })));
            for (const show of p.state.shows.filter((show) => show.remoteConflict))
                new Setting(el).setName(show.title).setDesc("本地与远端资料存在差异。")
                    .addButton((b) => b.setButtonText("采用远端").onClick(() => p.run(() => p.resolveConflict(show, true))))
                    .addButton((b) => b.setButtonText("保留本地").onClick(() => p.run(() => p.resolveConflict(show, false))));
            new Setting(el).setName("追番后端")
                .setDesc("配置 ANI-RSS 或 AutoBangumi 的服务地址和 API 凭据。")
                .addButton((b) => b.setButtonText("配置").onClick(() => p.backendModal()));
        }
        renderGeneralSettings();
        renderPageSettings();
        renderBangumiSettings();
        if (Platform.isDesktop) {
            heading("qBittorrent");
            text("WebUI 地址", "qbUrl");
            text("用户名", "qbUser");
            text("密码", "qbPassword", "", true);
            const qbExe = text("程序路径", "qbExe");
            picker(qbExe.row, qbExe.input, false);
            const root = text("下载目录", "downloadRoot");
            picker(root.row, root.input, true);
            text("空闲后退出（分钟）", "idleMinutes");
            const startupSetting = new Setting(el).setName("开机自动启动").addToggle((control) => {
                const startup = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "AniLink-downloads.lnk");
                control.setValue(fsSync.existsSync(startup));
                control.setDisabled(process.platform !== "win32");
                control.onChange((enabled) => p.run(() => p.configureLoginScheduler(enabled)));
            });
            const connectionSetting = new Setting(el).setName("检查连接").addButton((b) => b.setButtonText("检查连接").onClick(() => p.run(async () => {
                b.setButtonText("检查中…").setDisabled(true);
                connectionSetting.setDesc("正在检查连接…");
                new Notice("正在检查 qBittorrent 连接…");
                try {
                    await p.qb().call("app/version");
                    connectionSetting.setDesc("qBittorrent 连接正常");
                    new Notice("qBittorrent 连接正常");
                }
                catch (error) {
                    const message = C.qbConnectionMessage(error);
                    connectionSetting.setDesc(message);
                    new Notice(message, 8000);
                    C.record(p.state, "qBittorrent 连接检查失败：" + error.message);
                    await p.persist();
                }
                finally {
                    b.setButtonText("检查连接").setDisabled(false);
                }
            })));
            new Setting(el).setName("RSS 自动配置").setDesc("检查本机下载器并写入 AniLink 的 RSS 规则。").addButton((b) => b.setButtonText("一键配置").onClick(() => p.run(() => p.autoConfigure(false))));
            el.appendChild(startupSetting.settingEl);
            toggle("打开插件自动启动", "downloaderOnStartup", false);
            toggle("自动刷新 RSS 订阅", "autoRefresh", true, "", (value) => { polling.settingEl.hidden = !value; });
            const polling = text("自动刷新 RSS 订阅（分钟）", "rssRefreshMinutes").row;
            polling.settingEl.hidden = s.autoRefresh === false;
            toggle("有 v2 版本自动替换未看视频", "rssUpgradeUnwatched", false);
            toggle("自动清除已完成的任务", "clearCompletedTasks", false, "只移除 AniLink 已完成且已核对绑定的任务，保留视频和其他分类的任务。");
            heading("本地管理");
            const library = text("番剧库路径", "libraryRoot", "留空时默认使用 qBittorrent 下载目录。");
            picker(library.row, library.input, true);
            toggle("多路径管理", "multiLibraryEnabled", false, "", (enabled) => { extraLibraries.hidden = !enabled; });
            const extraLibraries = el.createDiv("al-settings-conditional");
            extraLibraries.hidden = !s.multiLibraryEnabled;
            const renderLibraries = () => {
                extraLibraries.empty();
                if (!Array.isArray(s.extraLibraryRoots))
                    s.extraLibraryRoots = [];
                s.extraLibraryRoots.forEach((value, index) => {
                    const row = new Setting(extraLibraries).setName("附加番剧库路径");
                    row.settingEl.addClass("al-input-setting", "al-setting-has-side-action");
                    let input;
                    row.addText((control) => {
                        input = control.inputEl;
                        control.setValue(value).onChange((next) => p.run(async () => {
                            s.extraLibraryRoots[index] = next.trim();
                            await p.persist();
                        }));
                    });
                    picker(row, () => input, true);
                    row.addButton((control) => control.setButtonText("移除").onClick(() => p.run(async () => {
                        s.extraLibraryRoots.splice(index, 1);
                        await p.persist();
                        renderLibraries();
                    })));
                });
                new Setting(extraLibraries).setName("新增路径").addButton((control) => control.setButtonText("新增路径").onClick(() => p.run(async () => {
                    s.extraLibraryRoots.push("");
                    await p.persist();
                    renderLibraries();
                })));
            };
            renderLibraries();
            new Setting(el).setName("手动关联本地番剧").setClass("al-local-association-setting").addButton((control) => control.setButtonText("关联 Bangumi 条目").onClick(() => p.localLibraryModal()));
            choice("点击看到这里", "cleanupMode", { none: "不清理", current: "清理当前文件", watched: "清理已看文件" }, s.cleanupAfterWatch === false ? "none" : "watched").settingEl.addClass("al-cleanup-setting");
            toggle("删除文件时同步删除种子", "deleteTorrentWithFiles", true);
        }
        heading("远程服务");
        const remoteToggle = new Setting(el).setName("启用远程服务").setDesc("开启后使用远程服务管理媒体库。关闭时采用本地目录。");
        let networkControls = [];
        const remoteControls = el.createDiv("al-settings-conditional");
        remoteToggle.addToggle((control) => control.setValue(s.remoteEnabled ?? false).onChange((value) => p.run(async () => {
            remoteControls.hidden = !value;
            for (const node of networkControls)
                node.hidden = !value;
            await save("remoteEnabled", value);
        })));
        const remoteSetting = (fn) => {
            const before = el.children.length;
            fn();
            const nodes = [...el.children].slice(before);
            for (const node of nodes)
                remoteControls.appendChild(node);
        };
        remoteSetting(() => choice("服务类型", "remoteProtocol", { webdav: "WebDAV", sftp: "SFTP", ftp: "FTP", ftps: "FTPS", smb: "SMB" }, "webdav"));
        if (Platform.isMobile) {
            remoteToggle.setDesc("开启后通过 WebDAV 管理远程媒体库。");
            const protocols = remoteControls.querySelector("select");
            for (const option of protocols.options)
                option.disabled = option.value !== "webdav";
        }
        remoteSetting(() => text("服务地址", "remoteAddress"));
        remoteSetting(() => text("用户名", "remoteUser"));
        let remotePassword;
        remoteSetting(() => { remotePassword = text("密码", "remotePassword", "", true); });
        sideAction(remotePassword.row, "检查连接", () => p.run(async () => { await p.remoteDirectories(p.state.settings, p.state.settings.remoteDirectory || "/"); new Notice("远程服务连接正常"); }));
        let remoteDir;
        remoteSetting(() => { remoteDir = text("远程目录", "remoteDirectory"); });
        sideAction(remoteDir.row, "选择路径", () => p.chooseRemoteDirectory(p.state.settings, remoteDir.input()));
        if (Platform.isDesktop)
            remoteSetting(() => new Setting(el).setName("远程组件 rclone").setDesc("用于访问远程媒体库。").addButton((b) => b.setButtonText("安装组件").onClick(() => p.run(() => p.installRclone()))));
        remoteControls.hidden = !(s.remoteEnabled ?? false);
        if (Platform.isDesktop) {
            heading("播放器与弹幕");
            el.createEl("p", { text: "推荐使用弹弹play；PotPlayer、mpv、VLC等视频播放器，需要安装对应弹幕扩展。", cls: "setting-item-description" });
            const player = text("播放器路径", "playerExe");
            picker(player.row, player.input, false);
            const networkStart = el.children.length;
            choice("网络播放器", "networkPlayer", { local: "本地播放器", kodi: "Kodi", jellyfin: "Jellyfin", emby: "Emby" }, "local");
            text("播放器服务地址", "networkPlayerUrl");
            text("播放器访问密钥", "networkPlayerToken", "", true);
            text("播放会话 ID", "networkPlayerSession", "Jellyfin / Emby 当前在线客户端的会话 ID。");
            text("播放器媒体路径前缀", "networkPlayerRoot", "Kodi 可访问的媒体根目录，Jellyfin / Emby 用于匹配媒体库文件路径。");
            networkControls = [...el.children].slice(networkStart);
            for (const node of networkControls)
                node.hidden = !s.remoteEnabled;
            toggle("播放前校准弹幕", "calibrateDanmaku", true, "", (value) => { dependency.hidden = !value && !s.calibrationStatus; });
            toggle("启用官方番剧弹幕", "biliOfficialFirst", true);
            toggle("启用港澳台弹幕（需要对应网络环境）", "biliRegional", false);
            toggle("删减番剧弹幕校准", "biliCutAlignment", true);
            const dependency = el.createDiv("al-settings-dependency");
            const dependencyStatus = new Setting(dependency).setName("依赖状态").setDesc("播放前校准弹幕所需的依赖。");
            const installers = dependency.createDiv("al-actions al-calibration-installers");
            const install = {
                python: button(installers, "安装 Python", () => p.openWebsite(process.platform === "win32" ? "https://www.python.org/downloads/windows/" : "https://www.python.org/downloads/")),
                numpy: button(installers, "安装 NumPy", () => p.run(async () => {
                    if (!(await p.calibrationDependencies()).python)
                        throw Error("未找到 Python，请先安装 Python 后重新打开 Obsidian");
                    await p.installCalibrationNumpy();
                    await inspect();
                })),
                ffmpeg: button(installers, "安装 FFmpeg", () => p.openWebsite("https://ffmpeg.org/download.html")),
            };
            const showDependencies = (ready) => {
                dependencyStatus.setDesc(ready
                    ? `Python：${ready.python ? "已就绪" : "未找到"}；NumPy：${ready.numpy ? "已就绪" : "未安装"}；FFmpeg：${ready.ffmpeg ? "已就绪" : "未找到"}。`
                    : "点击检查依赖以查看状态。");
                for (const [key, control] of Object.entries(install)) {
                    control.classList.toggle("al-dependency-unneeded", !ready || !!ready[key]);
                    control.disabled = !ready || ready[key];
                }
            };
            const inspect = async () => {
                const ready = await p.calibrationDependencies();
                s.calibrationStatus = ready;
                await p.persist();
                showDependencies(ready);
            };
            dependencyStatus.addButton((b) => b.setButtonText("检查依赖").onClick(() => p.run(inspect)));
            dependency.hidden = !(s.calibrateDanmaku ?? true) && !s.calibrationStatus;
            showDependencies(s.calibrationStatus);
            heading("bilibili");
            p.biliAccountPanel(el);
            new Setting(el).setName("弹幕屏蔽").addButton((b) => b.setButtonText("同步").onClick(() => p.run(() => p.syncBiliFilters()))).addButton((b) => b.setButtonText("屏蔽词库").onClick(() => p.filterRulesModal()));
        }
        else
            heading("bilibili");
        renderBiliUploaders(p, el);
        const openExternal = (url) => Platform.isMobile || url.startsWith("https://space.bilibili.com/") ? p.openWebsite(url) : shell.openExternal(url);
        const communityStart = el.children.length;
        for (const [kind, name, text, icon] of [["sponsor", "赞助与支持", "打开赞助面板", "heart"], ["feedback", "问题反馈", "打开反馈面板", "message-square-warning"]]) {
            new Setting(el).setName(name).addButton((b) => b.setButtonText(text).setIcon(icon).onClick(() => new Panel(p, name, (body) => {
                body.parentElement.addClass("al-community-modal");
                const artwork = kind === "sponsor"
                    ? body.createDiv({ cls: "al-sponsor-codes", attr: { role: "region", "aria-label": "收款码", tabindex: "0" } })
                    : body;
                const alt = kind === "sponsor" ? "微信支付、支付宝和 USDT（Aptos）收款码" : name;
                artwork.createEl("img", { attr: { src: communityImages[kind], alt }, cls: "al-community-image" });
                new Setting(body).setName("作者GitHub主页").addButton((link) => link.setButtonText("打开GitHub").setIcon("github").onClick(() => openExternal("https://github.com/beimohai")));
                new Setting(body).setName("作者B站主页").addButton((link) => link.setButtonText("打开B站").setIcon("external-link").onClick(() => openExternal("https://space.bilibili.com/1065768987")));
                if (kind === "feedback")
                    new Setting(body).setName("问题反馈").addButton((link) => link.setButtonText("打开 GitHub Issues").setIcon("message-square-warning").onClick(() => openExternal("https://github.com/beimohai/AniLink-Obsidian/issues")));
            }).open()));
        }
        const pageHeader = [...el.children].find((node) => node.classList.contains("setting-item-heading") && node.textContent === "页面设置");
        for (const node of [...el.children].slice(communityStart))
            el.insertBefore(node, pageHeader);
        for (const control of el.querySelectorAll(".al-setting-has-side-action .setting-item-control")) {
            const action = control.querySelector("button");
            if (action)
                control.prepend(action);
        }
        for (const row of el.querySelectorAll(".setting-item")) {
            row.classList.toggle("al-setting-no-description", !row.querySelector(".setting-item-description"));
            row.classList.toggle("al-toggle-setting", !!row.querySelector(".checkbox-container"));
            row.classList.toggle("al-input-setting", !!row.querySelector('input[type="text"], input[type="password"], input[type="number"]'));
            row.classList.toggle("al-select-setting", !!row.querySelector("select"));
        }
        const footer = el.createDiv("al-plugin-footer");
        const logo = new DOMParser().parseFromString(ANI_ICON, "image/svg+xml").documentElement;
        footer.createEl("a", { cls: "al-plugin-footer-logo", attr: { href: "https://github.com/beimohai/AniLink-Obsidian", target: "_blank" } }).appendChild(document.importNode(logo, true));
        const details = footer.createDiv("al-plugin-footer-details");
        for (const [label, url] of [["AniLink", "https://github.com/beimohai/AniLink-Obsidian"], ["作者：北漠海", "https://space.bilibili.com/1065768987"], ["版本号：" + p.manifest.version, "https://github.com/beimohai/AniLink-Obsidian/releases"], ["更新日期：" + ANI_RELEASE_DATE, "https://github.com/beimohai/AniLink-Obsidian/releases"]])
            details.createEl("a", { text: label, attr: { href: url, target: "_blank" } });
        footer.createDiv({ text: "本项目基于 MIT License 开源", cls: "al-plugin-footer-license" });
        const authorLinks = el.createDiv("al-author-links");
        for (const [name, label, icon, url] of [
            ["作者GitHub主页", "打开GitHub", "github", "https://github.com/beimohai"],
            ["作者B站主页", "打开B站", "external-link", "https://space.bilibili.com/1065768987"],
        ])
            new Setting(authorLinks).setName(name).addButton((control) => control.setButtonText(label).setIcon(icon).onClick(() => openExternal(url)));
        el.insertBefore(authorLinks, footer);
    }
}
const launchLocalMedia = AniLink.prototype.__launchLocalMedia;
const baseMarkWatched = AniLink.prototype.__baseMarkWatched;
const v02Onload = AniLink.prototype.__v02Onload;
function torrentHashes(bytes, metadata = null) {
    const invalid = () => Error("种子文件响应无效");
    const string = (start) => {
        const colon = bytes.indexOf(58, start);
        const length = colon > start && colon - start <= 10 ? bytes.toString("ascii", start, colon) : "";
        if (!/^(0|[1-9]\d*)$/.test(length))
            throw invalid();
        const end = colon + 1 + Number(length);
        if (end > bytes.length)
            throw invalid();
        return [colon + 1, end];
    };
    const skip = (start, depth) => {
        if (depth > 64 || start >= bytes.length)
            throw invalid();
        switch (bytes[start]) {
            case 105: {
                const end = bytes.indexOf(101, start + 1);
                if (end < 0 || !/^-?(0|[1-9]\d*)$/.test(bytes.toString("ascii", start + 1, end)))
                    throw invalid();
                return end + 1;
            }
            case 100:
            case 108: {
                let cursor = start + 1;
                while (bytes[cursor] !== 101) {
                    if (bytes[start] === 100)
                        cursor = string(cursor)[1];
                    cursor = skip(cursor, depth + 1);
                }
                return cursor + 1;
            }
            default:
                return string(start)[1];
        }
    };
    if (bytes[0] !== 100)
        throw invalid();
    let info;
    let cursor = 1;
    while (bytes[cursor] !== 101) {
        const [key, value] = string(cursor);
        cursor = skip(value, 0);
        if (bytes.toString("ascii", key, value) !== "info")
            continue;
        if (info || bytes[value] !== 100)
            throw invalid();
        info = bytes.subarray(value, cursor);
    }
    if (!info || cursor !== bytes.length - 1)
        throw invalid();
    if (metadata) {
        let pos = info.byteOffset - bytes.byteOffset + 1;
        while (bytes[pos] !== 101) {
            const [start, value] = string(pos);
            const name = bytes.toString("ascii", start, value);
            pos = skip(value, 0);
            if (name === "pieces") {
                const [a, b] = string(value);
                metadata.pieces = bytes.subarray(a, b);
            }
            else if (name === "length" || name === "piece length") {
                if (bytes[value] === 105)
                    metadata[name] = Number(bytes.toString("ascii", value + 1, pos - 1));
            }
            else if (name === "files") {
                metadata.pack = [];
                if (bytes[value] !== 108)
                    throw invalid();
                let row = value + 1, offset = 0, index = 0;
                while (row < pos - 1) {
                    if (bytes[row++] !== 100)
                        throw invalid();
                    const entry = { offset };
                    while (bytes[row] !== 101) {
                        const [a, b] = string(row);
                        const field = bytes.toString("ascii", a, b);
                        row = skip(b, 1);
                        if (field === "length")
                            entry.size = Number(bytes.toString("ascii", b + 1, row - 1));
                        if (field === "attr" || field === "filehash") {
                            const [first, last] = string(b);
                            if (field === "attr")
                                entry.pad = bytes.toString("ascii", first, last).includes("p");
                            else
                                entry.digest = bytes.subarray(first, last);
                        }
                    }
                    row++;
                    if (!Number.isSafeInteger(entry.size) || entry.size < 0)
                        throw invalid();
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
async function verifyJoinedPieces(plugin, meta, files) {
    const block = meta["piece length"];
    const candidates = new Map();
    for (const f of files) {
        if (!f.path || !f.localIdentity)
            continue;
        const stat = await fs.stat(f.path).catch(() => null);
        if (stat && C.localMediaIdentity(stat) === f.localIdentity)
            candidates.set(stat.size, candidates.has(stat.size) ? null : f);
    }
    const sizes = new Set();
    for (const entry of meta.pack) {
        if (!entry.size)
            continue;
        if (!candidates.get(entry.size) || sizes.has(entry.size))
            return;
        sizes.add(entry.size);
    }
    const buffer = Buffer.alloc(Math.min(block, 1048576));
    let position = 0, digest = crypto.createHash("sha1");
    async function consume(end, handle) {
        while (position < end) {
            if (plugin.disposed)
                return false;
            const n = Math.min(end - position, block - position % block, buffer.length);
            if (handle) {
                if ((await handle.read(buffer, 0, n, null)).bytesRead !== n)
                    return false;
            }
            else
                buffer.fill(0, 0, n);
            digest.update(buffer.subarray(0, n));
            position += n;
            if (position % block === 0 || position === meta.length) {
                const at = 20 * Math.floor((position - 1) / block);
                if (!digest.digest().equals(meta.pieces.subarray(at, at + 20)))
                    return false;
                digest = crypto.createHash("sha1");
            }
        }
        return true;
    }
    for (const entry of meta.pack) {
        if (!entry.size)
            continue;
        if (!await consume(entry.offset))
            return;
        const file = candidates.get(entry.size);
        const handle = await fs.open(file.path, "r");
        try {
            if (!await consume(entry.offset + entry.size, handle) ||
                C.localMediaIdentity(await handle.stat()) !== file.localIdentity)
                return;
        }
        finally {
            await handle.close();
        }
    }
    if (await consume(meta.length))
        return candidates;
}
class AniRssClient {
    constructor(p) {
        this.p = p;
    }
    async call(endpoint, body = {}, method = "POST") {
        const s = this.p.state.settings;
        if (!s.aniKey)
            throw Error("ANI-RSS 尚未连接，请打开追番后端配置");
        const r = await this.p.http.json(C.baseUrl(s.aniUrl || "http://127.0.0.1:7789") + "/api/" + endpoint, method, body, { "api-key": s.aniKey });
        if (r.code !== 200)
            throw Error("ANI-RSS：" + (r.message || r.code));
        return r.data;
    }
    list() {
        return this.call("listAni");
    }
    parse(show, sub) {
        return this.call("rssToAni", {
            url: sub.feed,
            type: "mikan",
            bgmUrl: `https://bgm.tv/subject/${show.id}`,
            subgroup: sub.sourceGroup || sub.group,
            enable: false,
        });
    }
    async install(show, sub) {
        const ani = await this.parse(show, sub);
        const rule = C.buildRule(show, sub);
        Object.assign(ani, {
            enable: !!sub.enabled,
            title: show.title,
            jpTitle: show.name,
            bgmUrl: `https://bgm.tv/subject/${show.id}`,
            customDownloadPath: true,
            customDownloadPathTemplate: sub.savePath,
            match: [rule.mustContain],
            exclude: [rule.mustNotContain],
            downloadNew: false,
        });
        if (sub.backendId)
            ani.id = sub.backendId;
        await this.call(sub.backendId ? "setAni" : "addAni", ani);
        return { backend: "ani", backendId: ani.id };
    }
    enable(id, value) {
        return this.call("batchEnable?value=" + value, [id]);
    }
    remove(id) {
        return this.call("deleteAni?deleteFiles=false", [id]);
    }
}
class AutoBangumiClient {
    constructor(p) {
        this.p = p;
    }
    async call(endpoint, body, method = body === undefined ? "GET" : "POST") {
        const s = this.p.state.settings;
        if (!s.abToken)
            throw Error("AutoBangumi 尚未连接，请打开追番后端配置");
        const r = await this.p.http.json(C.baseUrl(s.abUrl || "http://127.0.0.1:7892") + "/api/v1/" + endpoint, method, body, { Authorization: "Bearer " + s.abToken });
        if (r?.status === false)
            throw Error("AutoBangumi：" + (r.msg_zh || r.msg_en || "操作失败"));
        return r;
    }
    list() {
        return this.call("rss");
    }
    parse(show, sub) {
        return this.call("rss/analysis", {
            url: sub.feed,
            name: show.title,
            aggregate: false,
            parser: "mikan",
        });
    }
    async install(show, sub) {
        if (!sub.enabled)
            throw Error("AutoBangumi 的订阅接口会立即补历史集，不能当作暂停草稿保存。请先解析预览，再在其管理页确认订阅。");
        const data = await this.parse(show, sub);
        const rule = C.buildRule(show, sub);
        Object.assign(data, {
            official_title: show.title,
            save_path: sub.savePath,
            filter: rule.mustNotContain,
            rss_link: sub.feed,
        });
        await this.call("rss/subscribe", {
            data,
            rss: {
                url: sub.feed,
                name: show.title,
                aggregate: false,
                parser: "mikan",
                enabled: !!sub.enabled,
            },
        });
        const rss = (await this.list()).find((r) => r.url === sub.feed);
        if (!rss)
            throw Error("AutoBangumi 未返回新订阅");
        if (!sub.enabled)
            await this.enable(rss.id, false);
        return { backend: "ab", backendId: rss.id };
    }
    enable(id, value) {
        return this.call(value ? "rss/enable/many" : `rss/disable/${id}`, value ? [id] : undefined, value ? "POST" : "PATCH");
    }
    remove(id) {
        return this.call(`rss/delete/${id}`, undefined, "DELETE");
    }
}
const baseTaskOnload = AniLink.prototype.__baseTaskOnload;
const beforePersist = AniLink.prototype.__beforePersist;
const fieldsOf = (s) => ({
    status: s.status,
    rate: s.rate || 0,
    comment: s.comment || "",
    private: !!s.private,
});
function bgmAccountTag(token) {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return "acct:" + (hash >>> 0).toString(16).padStart(8, "0");
}
function bgmHttpStatus(error) {
    if (typeof error?.status === "number")
        return error.status;
    const m = String(error?.message ?? error).match(/\b(401|403|429)\b/);
    return m ? Number(m[1]) : 0;
}
function bgmRetryAfterMs(error) {
    if (typeof error?.retryAfter === "number" && error.retryAfter > 0)
        return Math.min(600000, error.retryAfter * 1000);
    const raw = error?.headers?.["retry-after"] || error?.headers?.["Retry-After"];
    const sec = Number(raw);
    return Number.isFinite(sec) && sec > 0 ? Math.min(600000, sec * 1000) : 60000;
}
const pullLocalFirst = AniLink.prototype.__pullLocalFirst;
const removeLocal = AniLink.prototype.__removeLocal;
const resolveWithEpisodes = AniLink.prototype.__resolveWithEpisodes;
async function pairedDanmakuPaths(file) {
    if (!file.path)
        return [];
    const stem = path.basename(file.path, path.extname(file.path)).toLowerCase();
    const paths = [file.path + ".anilink.xml"];
    const siblings = await fs.readdir(path.dirname(file.path)).catch(() => null);
    const anotherVideo = siblings?.some((name) => C.VIDEO.test(name) &&
        C.mediaPathKey(path.join(path.dirname(file.path), name)) !== C.mediaPathKey(file.path) &&
        path.basename(name, path.extname(name)).toLowerCase() === stem);
    if (siblings && !anotherVideo)
        paths.push(file.path.replace(/\.[^.]+$/, ".xml"));
    return paths;
}
function remoteDanmakuNames(file, rows) {
    const filename = path.posix.basename(file);
    const stem = path.posix.basename(filename, path.posix.extname(filename));
    const names = new Set(rows.map((row) => row.Name));
    const candidates = [filename + ".anilink.xml"];
    const shared = rows.some(({ Name }) => Name !== filename && C.VIDEO.test(Name) &&
        path.posix.basename(Name, path.posix.extname(Name)).toLowerCase() === stem.toLowerCase());
    if (!shared)
        candidates.push(stem + ".xml");
    return candidates.filter((name) => names.has(name));
}
const DANDAN_SUBTITLE = /\.(ass|ssa|srt|vtt|sup|idx)$/i;
const EMBEDDED_SUBTITLE = {
    ass: "ass", ssa: "ass", subrip: "srt", webvtt: "srt",
    mov_text: "srt", text: "srt", hdmv_pgs_subtitle: "sup",
};
function subtitleLanguage(values) {
    const text = values.filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
    const simplified = /简体|簡體|简中|簡中|简日|簡日|简英|簡英|(?:^|[\s[(【])[简簡](?=$|[\s\])】])|\b(?:simplified|hans|chs|zhs|sc|gbk?|gb2312|zh[-_. ]?(?:cn|sg))\b/.test(text);
    const traditional = /繁[体體中日英]|(?:^|[\s[(【])繁(?=$|[\s\])】])|\b(?:traditional|hant|cht|zht|tc|big5|zh[-_. ]?(?:tw|hk|mo))\b/.test(text);
    if (simplified)
        return 0;
    if (traditional)
        return 1;
    if (/中文|汉语|漢語|\b(?:chi|zho|zh|cmn|chinese)\b/.test(text))
        return 2;
    return 3;
}
function matchesSubtitlePrefix(name, prefix) {
    return name === prefix || (name.startsWith(prefix) && /^[. _\-[（(【]/.test(name.slice(prefix.length)));
}
async function siblingSubtitles(video) {
    const directory = path.dirname(video);
    const basename = path.basename(video).toLowerCase();
    const stem = basename.slice(0, -path.extname(basename).length);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const videos = entries.filter((entry) => entry.isFile() && C.VIDEO.test(entry.name))
        .map((entry) => entry.name.toLowerCase());
    const sharesStem = videos.some((name) => name !== basename && name.slice(0, -path.extname(name).length) === stem);
    return entries.flatMap((entry) => {
        if (!entry.isFile() || !DANDAN_SUBTITLE.test(entry.name))
            return [];
        const name = entry.name.slice(0, -path.extname(entry.name).length).toLowerCase();
        const match = [basename, ...(sharesStem ? [] : [stem])].find((prefix) => matchesSubtitlePrefix(name, prefix));
        if (!match)
            return [];
        const suffix = name.slice(match.length);
        if (videos.some((other) => other !== basename && [other, other.slice(0, -path.extname(other).length)]
            .some((prefix) => prefix.length > match.length && matchesSubtitlePrefix(name, prefix))))
            return [];
        return [{ path: path.join(directory, entry.name), rank: subtitleLanguage([suffix]), default: 0 }];
    });
}
async function dandanMediaTool(exe, tool) {
    const bundled = path.join(path.dirname(exe), "ffmpeg", tool + ".exe");
    return await fs.access(bundled).then(() => bundled, () => tool);
}
function subtitleTool(program, args, timeout) {
    return new Promise((resolve, reject) => execFile(program, args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
}
async function extractDandanSubtitle(video, exe, track) {
    const stat = await fs.stat(video);
    const key = crypto.createHash("sha256")
        .update(JSON.stringify([video, stat.size, stat.mtimeMs, stat.ino, track.index])).digest("hex");
    const directory = path.join(os.tmpdir(), "anilink-subtitles");
    const target = path.join(directory, key + "." + track.extension);
    const available = await fs.stat(target).catch(() => null);
    if (available?.size)
        return target;
    await fs.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, key + "." + crypto.randomUUID() + "." + track.extension);
    try {
        const ffmpeg = await dandanMediaTool(exe, "ffmpeg");
        await subtitleTool(ffmpeg, ["-nostdin", "-v", "error", "-i", video, "-map", "0:" + track.index,
            "-c:s", track.extension === "sup" ? "copy" : track.extension, temporary], 60000);
        if (!(await fs.stat(temporary)).size)
            return null;
        await fs.rename(temporary, target);
        return target;
    }
    finally {
        await fs.unlink(temporary).catch(() => { });
    }
}
const removalConfirm = AniLink.prototype.__removalConfirm;
const sourceSearchWithAliases = AniLink.prototype.__sourceSearchWithAliases;
const browserSessionOnload = AniLink.prototype.__browserSessionOnload;
function alignDanmakuNode(node, cid, align) {
    const fields = node.getAttribute("p").split(",");
    const original = Number(fields[0]);
    const key = String(cid) + ":" + (fields[7] || fields.join(",") + "|" + node.textContent);
    node.setAttribute("anilink-key", key);
    if (!Number.isFinite(original))
        return key;
    node.setAttribute("anilink-source-time", String(original));
    fields[0] = String(align(original));
    node.setAttribute("p", fields.join(","));
    return key;
}
function mergeDanmakuNodes(fresh, saved, alignments) {
    const freshNodes = Array.from(fresh);
    const keys = new Set(Array.from(freshNodes, (node) => node.getAttribute("anilink-key")));
    const rowIds = new Set(Array.from(freshNodes, (node) => node.getAttribute("p").split(",")[7]).filter(Boolean));
    const retained = [];
    for (const node of saved) {
        const fields = node.getAttribute("p").split(",");
        const sourceKey = node.getAttribute("anilink-key");
        const rowId = fields[7];
        const key = sourceKey || (rowId ? "legacy:" + rowId : fields.join(",") + "|" + node.textContent);
        if (keys.has(key) || (!sourceKey && rowId && rowIds.has(rowId)))
            continue;
        const align = sourceKey && alignments.get(sourceKey.split(":", 1)[0]);
        const rawTime = node.getAttribute("anilink-source-time");
        if (align && rawTime !== null && Number.isFinite(Number(rawTime))) {
            const stamp = align(Number(rawTime));
            if (stamp < 0)
                continue;
            fields[0] = String(stamp);
            node.setAttribute("p", fields.join(","));
        }
        keys.add(key);
        retained.push(node);
    }
    return retained;
}
function danmakuOptions(settings, show, episode) {
    return JSON.stringify([show.id, episode.id, settings.biliOfficialFirst !== false,
        !!settings.biliRegional, settings.biliCutAlignment !== false, settings.calibrateDanmaku !== false,
        C.biliUploaderIds(settings.biliUploaders).sort(), settings.biliFilterRevision || 0]);
}
const lifecycleStatus = AniLink.prototype.__lifecycleStatus;
const detectPlayerOnload = AniLink.prototype.__detectPlayerOnload;
const autoCloseLogin = AniLink.prototype.__autoCloseLogin;
function renderBiliUploaders(p, el) {
    const s = p.state.settings;
    const uploaders = new Setting(el).setName("弹幕来源 UP 主 UID").setClass("al-uploader-setting")
        .setDesc("粘贴 UID、B 站个人主页链接或「UID：数字」即可添加。手动输入后按回车。");
    let reset, uploaderInput;
    uploaders.addButton((control) => {
        reset = control.setButtonText("恢复默认");
        reset.onClick(() => p.run(() => updateUploaders(C.DEFAULT_BILI_UPLOADERS)));
    }).addText((control) => {
        uploaderInput = control.setPlaceholder("粘贴 UID 或个人主页链接").inputEl;
        uploaderInput.addEventListener("paste", (event) => {
            const value = event.clipboardData?.getData("text");
            if (!value)
                return;
            event.preventDefault();
            uploaderInput.value = value;
            addUploaders();
        });
        uploaderInput.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" || event.isComposing)
                return;
            event.preventDefault();
            addUploaders();
        });
    });
    const uploaderProfiles = el.createDiv("al-bili-uploaders");
    const updateUploaders = async (value) => {
        if (value !== s.biliUploaders) {
            const previous = s.biliUploaders;
            s.biliUploaders = value;
            try {
                await p.persist();
            }
            catch (error) {
                s.biliUploaders = previous;
                throw error;
            }
        }
        uploaderInput.value = "";
        renderUploaders();
    };
    const addUploaders = () => p.run(async () => {
        if (!uploaderInput.value.trim())
            return;
        const ids = C.biliUploaderIds(uploaderInput.value);
        if (!ids.length)
            throw Error("请输入有效的 B 站 UID 或个人主页链接");
        const current = C.biliUploaderIds(s.biliUploaders);
        await updateUploaders([...new Set([...current, ...ids])].join(","));
    });
    const renderUploaders = () => {
        uploaderProfiles.empty();
        p.biliUploaderCache ||= new Map();
        const uids = C.biliUploaderIds(s.biliUploaders);
        reset.buttonEl.hidden = [...uids].sort().join(",") === C.biliUploaderIds(C.DEFAULT_BILI_UPLOADERS).sort().join(",");
        for (const uid of uids) {
            const profile = uploaderProfiles.createDiv("al-bili-profile");
            const identity = profile.createDiv("al-bili-identity");
            const label = identity.createSpan({ text: "UID " + uid });
            const actions = profile.createDiv("al-bili-profile-actions");
            const remove = button(actions, "", () => p.run(() => updateUploaders(C.biliUploaderIds(s.biliUploaders).filter((id) => id !== uid).join(","))), "clickable-icon");
            remove.setAttribute("aria-label", "删除 UP 主 UID " + uid);
            remove.title = "删除此来源";
            setIcon(remove, "trash-2");
            button(actions, "打开主页", () => p.openWebsite("https://space.bilibili.com/" + uid));
            const showUser = (user) => {
                if (!profile.isConnected)
                    return;
                label.setText(user.name + " · UID " + uid);
                if (user.face)
                    identity.prepend(identity.createEl("img", { attr: { src: user.face, referrerpolicy: "no-referrer", alt: "" } }));
            };
            const cached = p.biliUploaderCache.get(uid);
            if (cached)
                showUser(cached);
            else
                void p.http.json("https://api.bilibili.com/x/web-interface/card?mid=" + uid, "GET", undefined, { Referer: "https://www.bilibili.com/" })
                    .then((response) => {
                    if (response.code !== 0 || !response.data?.card)
                        return;
                    if (p.biliUploaderCache.size >= 128)
                        p.biliUploaderCache.delete(p.biliUploaderCache.keys().next().value);
                    p.biliUploaderCache.set(uid, response.data.card);
                    showUser(response.data.card);
                }).catch(() => { });
        }
    };
    renderUploaders();
}
const DeviceModel = require("./sync-model");
function registerDeltaExchange(plugin, mobile) {
    if (!["anilink", "anilink-lab"].includes(plugin.manifest?.id) || !plugin.manifest.dir || !plugin.addCommand)
        return;
    let active = false;
    const runExchange = async (silent = false) => {
        if (active || plugin.disposed)
            return null;
        active = true;
        try {
            await plugin.persist();
            const device = mobile ? plugin.mobileDeviceId : plugin.deviceId;
            const before = mobile ? plugin.document.records : plugin.records;
            const result = await DeviceModel.exchange(plugin.app.vault.adapter, plugin.manifest.dir + "/changes", device, before, { resilient: silent });
            if (plugin.disposed)
                return result;
            await plugin.saveChain;
            if (plugin.disposed)
                return result;
            const current = mobile ? plugin.document.records : plugin.records;
            const baseline = mobile ? plugin.mobileBaseline : plugin.deviceBaseline;
            const local = DeviceModel.captureLocal(current, baseline, DeviceModel.project(plugin.state), device);
            const union = DeviceModel.merge(local, result.records);
            if (!DeviceModel.sameRecords(union, current)) {
                DeviceModel.apply(plugin.state, union, C.newShow);
                if (mobile) {
                    plugin.document = { ...plugin.document, records: union };
                    plugin.mobileBaseline = DeviceModel.project(plugin.state);
                }
                else {
                    plugin.records = union;
                    plugin.deviceBaseline = DeviceModel.project(plugin.state);
                }
                C.reconcileQueue(plugin.state);
                await plugin.persist();
                plugin.redraw();
            }
            if (!silent)
                new Notice("增量交换完成，发出 " + result.sent + " 条字段记录");
            return result;
        }
        catch (error) {
            const msg = DeviceModel.redactSecrets ? DeviceModel.redactSecrets(String(error), plugin.state?.settings) : String(error);
            if (!silent)
                new Notice("增量交换失败 " + msg);
            return null;
        }
        finally {
            active = false;
        }
    };
    plugin.exchangeDeltas = runExchange;
    plugin.addCommand({ id: "exchange-records", name: "跨设备增量交换", callback: () => void runExchange(false) });
}
const deviceOnload = AniLink.prototype.__deviceOnload;
const settingsRedraw = AniLink.prototype.__settingsRedraw;
const settingsPlay = AniLink.prototype.__settingsPlay;
const settingsUploader = AniLink.prototype.__settingsUploader;
const settingsInstallSubscription = AniLink.prototype.__settingsInstallSubscription;
const revisionRefresh = async function (manual) {
    await this.refreshMetadata();
    if (manual && this.state.shows.some(show => show.subscription?.enabled && show.subscription.feed)) {
        try {
            await this.qb().call("app/version");
        }
        catch {
            return "本地刷新完成，下载器未连接，已跳过 RSS";
        }
        const errors = await this.refreshRssSubscriptions();
        if (errors)
            return "刷新完成，" + errors + " 个 RSS 订阅异常，请查看日志";
    }
    return "AniLink 刷新完成";
};
const settingsOpenWebsite = AniLink.prototype.__settingsOpenWebsite;
const settingsOnload = AniLink.prototype.__settingsOnload;
const settingsUnload = AniLink.prototype.__settingsUnload;
const auditRenderCards = Dashboard.prototype.__auditRenderCards;
const schedulerUpgradeOnload = AniLink.prototype.__schedulerUpgradeOnload;
class MobileAniLink extends AniLink {
    async onload() {
        this.document = await this.loadData();
        if (this.document?.storage === "vault" && !Array.isArray(this.document.state?.shows))
            throw Error("AniLink 库内数据格式无效，已停止加载以免覆盖数据");
        const saved = this.document?.state || this.document || {};
        this.state = { ...C.defaults(), ...saved, settings: { ...C.defaults().settings, ...saved.settings } };
        const localSettings = this.app.loadLocalStorage("anilink-mobile-settings");
        if (localSettings && typeof localSettings === "object")
            Object.assign(this.state.settings, DeviceModel.localSettings(localSettings));
        C.migrateBiliUploaders(this.state.settings);
        this.mobileLocalSettingsJSON = JSON.stringify(localSettings);
        this.mobileBaseline = DeviceModel.project(this.state);
        const deviceKey = "anilink-mobile-device";
        const savedDeviceId = this.app.loadLocalStorage(deviceKey);
        const legacyDeviceId = typeof savedDeviceId === "string" ? savedDeviceId : window.localStorage.getItem(deviceKey);
        this.mobileDeviceId = legacyDeviceId;
        if (!/^[a-f0-9]{32}$/.test(this.mobileDeviceId || "")) {
            this.mobileDeviceId = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
            for (const record of Object.values(this.document?.records || {}))
                if (record.device === legacyDeviceId)
                    record.device = this.mobileDeviceId;
        }
        if (this.document?.records)
            this.document.records = DeviceModel.merge(this.document.records);
        this.app.saveLocalStorage(deviceKey, this.mobileDeviceId);
        this.http = new C.Http(requestUrl);
        this.health = {};
        this.saveChain = Promise.resolve();
        this.backgroundTasks = new Map();
        this.disposed = false;
        if ((this.state.settings.logRetention || "session") === "session")
            this.state.events = [];
        this.registerView(VIEW, (leaf) => new MobileDashboard(leaf, this));
        this.addRibbonIcon("tv", "打开 AniLink", () => this.open());
        this.addCommand({ id: "open", name: "打开", callback: () => this.open() });
        this.addCommand({ id: "open-settings", name: "打开插件设置", callback: () => this.settingsModal() });
        this.addSettingTab(new Connections(this.app, this));
        if (typeof registerDeltaExchange === "function") {
            registerDeltaExchange(this, true);
            if (this.app.workspace?.onLayoutReady) {
                this.app.workspace.onLayoutReady(() => {
                    if (!this.disposed)
                        void this.exchangeDeltas?.(true);
                });
            }
            this.registerInterval(window.setInterval(() => {
                if (!this.disposed && !document.hidden)
                    void this.exchangeDeltas?.(true);
            }, 120000));
        }
        this.notify("startup", "AniLink 已加载");
        const synchronize = () => this.background("Bangumi 自动同步", () => this.syncMobile());
        this.lastMobileSync = Date.now();
        this.registerInterval(window.setInterval(() => {
            const minutes = Number(this.state.settings.bgmSyncMinutes);
            if (minutes > 0 && Date.now() - this.lastMobileSync >= Math.max(1, minutes) * 60000)
                synchronize();
        }, 30000));
        if (this.state.settings.bgmToken && this.state.settings.bgmSyncStartup !== false)
            synchronize();
    }
    async persistMobile() {
        const state = JSON.parse(JSON.stringify(this.state));
        const localSettings = DeviceModel.localSettings(state.settings);
        const settingsJSON = JSON.stringify(localSettings);
        if (settingsJSON !== this.mobileLocalSettingsJSON) {
            this.app.saveLocalStorage("anilink-mobile-settings", localSettings);
            this.mobileLocalSettingsJSON = settingsJSON;
        }
        const after = DeviceModel.project(state);
        const records = DeviceModel.captureLocal(this.document?.records || {}, this.mobileBaseline, after, this.mobileDeviceId);
        state.settings = DeviceModel.vaultSettings(state.settings);
        const document = { version: 3, storage: "vault", records, state };
        await this.saveData(document);
        this.document = document;
        this.mobileBaseline = after;
    }
    persist() {
        this.saveChain = this.saveChain.catch(() => { }).then(() => this.persistMobile());
        return this.saveChain;
    }
    async onExternalSettingsChange() {
        await this.saveChain;
        const incoming = await this.loadData();
        if (incoming?.storage !== "vault" || !incoming.state)
            return;
        const local = DeviceModel.captureLocal(this.document?.records || {}, this.mobileBaseline, DeviceModel.project(this.state), this.mobileDeviceId);
        const combined = DeviceModel.merge(local, incoming.records);
        if (DeviceModel.sameRecords(combined, this.document?.records || {})) {
            if (!incoming.records || DeviceModel.sameRecords(combined, incoming.records))
                return;
            this.document = { ...this.document, records: combined };
            await this.persist();
            return;
        }
        DeviceModel.apply(this.state, combined, C.newShow);
        this.document = { ...incoming, records: combined, state: this.state };
        this.mobileBaseline = DeviceModel.project(this.state);
        C.reconcileQueue(this.state);
        await this.persist();
        this.redraw();
    }
    async open() {
        const leaf = this.app.workspace.getLeavesOfType(VIEW)[0] || this.app.workspace.getLeaf("tab");
        await leaf.setViewState({ type: VIEW, active: true });
        await this.app.workspace.revealLeaf(leaf);
    }
    settingsModal() {
        this.app.setting.open();
        this.app.setting.openTabById(this.manifest.id);
    }
    async openWebsite(value) {
        const url = new URL(value);
        if (!["https:", "http:"].includes(url.protocol))
            throw Error("链接地址无效");
        if (this.state.settings.bgmMirror && this.state.settings.bgmMirrorWeb !== false && ["bgm.tv", "bangumi.tv", "www.bgm.tv"].includes(url.hostname))
            url.hostname = "bgm.lat";
        if (this.state.settings.browserMode === "obsidian" && this.app.viewRegistry?.getViewCreatorByType("webviewer")) {
            const leaf = this.app.workspace.getLeaf("tab");
            try {
                await leaf.setViewState({ type: "webviewer", state: { url: url.href }, active: true });
            }
            catch (error) {
                leaf.detach();
                throw error;
            }
            await this.app.workspace.revealLeaf(leaf);
        }
        else
            window.open(url.href, "_blank");
    }
    async pullAccount() {
        await AniLink.prototype.pullAccount.call(this);
        const shows = this.state.shows.filter((item) => item.status !== 0);
        for (let i = 0; i < shows.length && !this.disposed; i += 4) {
            await Promise.all(shows.slice(i, i + 4).map(async (show) => {
                try {
                    await this.loadMobileEpisodes(show);
                }
                catch (error) {
                    const msg = DeviceModel.redactSecrets ? DeviceModel.redactSecrets(error.message, this.state.settings) : error.message;
                    C.record(this.state, `${show.title} · 分集同步失败：${msg}`);
                }
            }));
        }
        await this.persist();
    }
    async loadMobileEpisodes(show) {
        const listed = this.state.shows.includes(show);
        const revision = show.localRevision || 0;
        await this.updateEpisodes(show);
        const progress = await this.bgm().pages(`/v0/users/-/collections/${show.id}/episodes`);
        if ((show.localRevision || 0) !== revision)
            return;
        if (this.disposed || (listed && !this.state.shows.includes(show)))
            return;
        C.applyMobileProgress(this.state, show, progress);
    }
    async syncMobile() {
        if (this.mobileSyncTask)
            return this.mobileSyncTask;
        this.mobileSyncTask = (async () => {
            await this.pullAccount();
            await this.sync();
            this.lastMobileSync = Date.now();
            await this.persist();
            this.redraw();
        })().finally(() => { this.mobileSyncTask = null; });
        return this.mobileSyncTask;
    }
    async refresh() {
        if (this.state.settings.bgmToken)
            await this.syncMobile();
        if (this.state.settings.remoteEnabled)
            await this.scanRemoteVideos();
        this.redraw();
    }
    async refreshAndReopen() { return this.run(() => this.refresh()); }
    async markWatched(show, episode, watched) {
        episode.watched = watched;
        show.localRevision = (show.localRevision || 0) + 1;
        C.queueJob(this.state, { key: `episode:${episode.id}`, kind: "episode", showId: show.id, episodeId: episode.id, payload: { type: watched ? 2 : 0 } });
        await this.persist();
        this.background("Bangumi 推送", () => this.sync());
    }
    async markThrough(show, target) {
        const episodes = target.type === 0 ? show.episodes.filter((episode) => episode.type === 0 && episode.sort <= target.sort) : [target];
        for (const episode of episodes) {
            if (episode.watched)
                continue;
            episode.watched = true;
            C.queueJob(this.state, { key: `episode:${episode.id}`, kind: "episode", showId: show.id, episodeId: episode.id, payload: { type: 2 } });
        }
        if ([0, 1].includes(show.status))
            await this.changeStatus(show, 3);
        show.localRevision = (show.localRevision || 0) + 1;
        this.completeWatchedShow(show, target);
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
            if (leaf.view.selected !== show.id)
                continue;
            leaf.view.episodeFocus = C.nextEpisode(show, target)?.id || target.id;
            leaf.view.render();
        }
        this.redraw();
        this.notify("progress", `已看到第 ${target.ep || target.sort} 集`);
        await this.persist();
        this.background("Bangumi 推送", () => this.sync());
    }
    async changeStatus(show, status) {
        show.status = status;
        show.localRevision = (show.localRevision || 0) + 1;
        C.queueJob(this.state, { key: `collection:${show.id}`, kind: "collection", showId: show.id, payload: { type: status } });
        await this.persist();
        this.background("Bangumi 推送", () => this.sync());
    }
    removeShow(show) {
        this.confirm("移出书架？", "保留 Bangumi 收藏与媒体文件。", () => this.run(async () => {
            this.state.hiddenShows ||= [];
            this.state.hiddenShows.push(show.id);
            this.state.shows = this.state.shows.filter((item) => item !== show);
            this.state.queue = this.state.queue.filter((job) => job.showId !== show.id);
            await this.persist();
        }));
    }
    logsModal() {
        new Panel(this, "日志", (el) => {
            const logs = [...this.state.queue.filter((job) => job.error).map((job) => ({ at: Date.now(), message: job.error })), ...this.state.events];
            button(el, "导出日志", () => this.run(async () => {
                const file = "AniLink-log-" + Date.now() + ".txt";
                await this.app.vault.create(file, logs.map((log) => time(log.at, this.state.settings.dateFormat) + " " + log.message).join("\n"));
                new Notice("日志已导出到仓库根目录");
            }));
            const list = el.createDiv("al-log-list");
            for (const log of logs) {
                const row = list.createDiv("al-log-row");
                row.createEl("time", { text: time(log.at, this.state.settings.dateFormat) });
                row.createEl("p", { text: log.message });
            }
        }).open();
    }
    async onunload() {
        this.disposed = true;
        this.exitSyncRunning = true;
        for (const panel of this.panels || [])
            panel.close();
        try {
            await this.saveChain;
            if (this.state.settings.bgmSyncExit !== false && this.state.settings.bgmToken)
                await this.sync();
        }
        catch (error) {
            C.record(this.state, "退出同步失败：" + error.message);
        }
        if ((this.state.settings.logRetention || "session") === "session")
            this.state.events = [];
        try {
            await this.persist();
        }
        finally {
            this.exitSyncRunning = false;
        }
    }
    mobileRemoteUrl(settings, relative = "") {
        if ((settings.remoteProtocol || "webdav") !== "webdav")
            throw Error("手机端支持 WebDAV，请使用 WebDAV 服务地址");
        const base = new URL(settings.remoteAddress);
        if (!["http:", "https:"].includes(base.protocol) || base.username || base.password)
            throw Error("请使用 HTTP(S) 服务地址，并在账号输入框填写凭据");
        const segments = String(relative).replace(/\\/g, "/").split("/").filter(Boolean);
        if (segments.some((part) => part === ".." || /[\r\n\0]/.test(part)))
            throw Error("远程目录无效");
        base.pathname = base.pathname.replace(/\/$/, "") + "/" + segments.map(encodeURIComponent).join("/");
        return base;
    }
    async mobileRemoteList(settings, directory) {
        const url = this.mobileRemoteUrl(settings, directory);
        if (!url.pathname.endsWith("/"))
            url.pathname += "/";
        const headers = { Depth: "1", "Content-Type": "application/xml" };
        if (settings.remoteUser || settings.remotePassword) {
            const bytes = new TextEncoder().encode((settings.remoteUser || "") + ":" + (settings.remotePassword || ""));
            headers.Authorization = "Basic " + btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
        }
        const response = await this.http.request(url.href, "PROPFIND", '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:displayname/></d:prop></d:propfind>', headers);
        const xml = new DOMParser().parseFromString(response.text, "application/xml");
        if (xml.querySelector("parsererror"))
            throw Error("WebDAV 返回的目录数据无效");
        const rows = [];
        for (const item of xml.getElementsByTagNameNS("DAV:", "response")) {
            const status = item.getElementsByTagNameNS("DAV:", "status")[0]?.textContent;
            if (status && !/HTTP\/\S+\s+2\d\d/.test(status))
                continue;
            const href = item.getElementsByTagNameNS("DAV:", "href")[0]?.textContent;
            if (!href)
                continue;
            const resolved = new URL(href, url);
            if (resolved.origin !== url.origin)
                continue;
            let pathname;
            try {
                pathname = decodeURIComponent(resolved.pathname).replace(/\/$/, "");
            }
            catch {
                continue;
            }
            if (pathname === decodeURIComponent(url.pathname).replace(/\/$/, ""))
                continue;
            const root = decodeURIComponent(new URL(settings.remoteAddress).pathname).replace(/\/$/, "") + "/";
            if (!pathname.startsWith(root))
                continue;
            const relative = pathname.slice(root.length);
            rows.push({ Name: relative.split("/").pop(), Path: relative, IsDir: !!item.getElementsByTagNameNS("DAV:", "collection").length });
        }
        return rows;
    }
    async remoteDirectories(settings, directory) {
        return (await this.mobileRemoteList(settings, directory)).filter((row) => row.IsDir);
    }
    chooseRemoteDirectory(settings, input) {
        new Panel(this, "选择远程目录", (el, modal) => {
            let current = input.value || "/";
            const location = el.createEl("p");
            const list = el.createDiv("al-results");
            const load = async () => {
                location.setText(current);
                list.empty();
                for (const row of await this.remoteDirectories(settings, current))
                    button(list, row.Name, () => this.run(async () => { current = row.Path; await load(); }));
            };
            const actions = el.createDiv("al-actions");
            button(actions, "上一级", () => this.run(async () => { current = current.split("/").filter(Boolean).slice(0, -1).join("/"); await load(); }));
            button(actions, "选择此目录", () => { input.value = current; input.dispatchEvent(new Event("input", { bubbles: true })); modal.close(); });
            this.run(load);
        }).open();
    }
    async scanRemoteVideos() {
        const settings = { ...this.state.settings };
        const scan = this.remoteScan = {};
        if (!settings.remoteEnabled)
            return;
        const store = C.remoteMediaStore(settings);
        const files = new Map();
        const walk = async (directory, depth) => {
            for (const row of await this.mobileRemoteList(settings, directory)) {
                if (row.IsDir) {
                    if (depth < 3)
                        await walk(row.Path, depth + 1);
                    continue;
                }
                if (!C.VIDEO.test(row.Name))
                    continue;
                const remotePath = C.remoteMediaPath(row.Path);
                if (remotePath)
                    files.set(remotePath, row.Name);
            }
        };
        await walk(settings.remoteDirectory || "/", 0);
        const current = this.state.settings;
        if (this.remoteScan !== scan || this.disposed || !current.remoteEnabled ||
            current.remoteDirectory !== settings.remoteDirectory || C.remoteMediaStore(current) !== store)
            return;
        this.remoteMedia = { store, files };
        C.reconcileRemoteMedia(this.state.shows, store, files);
        await this.persist();
    }
    pickFile(show, episode, files) {
        const remote = files.filter((file) => file.remotePath);
        if (remote.length === 1)
            return this.play(show, episode, remote[0]);
        new Panel(this, "选择播放文件", (el) => {
            for (const file of remote)
                button(el, file.name, () => this.play(show, episode, file));
        }).open();
    }
    async play(show, episode, file) {
        return this.run(async () => {
            const settings = this.state.settings;
            if (file.remoteStore && file.remoteStore !== C.remoteMediaStore(settings))
                throw Error("视频绑定在另一远程媒体库");
            const url = this.mobileRemoteUrl(settings, file.remotePath);
            new Panel(this, `${show.title} · 第${episode.sort}集`, (el) => {
                if (settings.remoteUser || settings.remotePassword)
                    el.createEl("p", { text: "此服务需要认证，请打开网页，在浏览器中登录后播放。" });
                else {
                    const video = el.createEl("video", { attr: { controls: "", playsinline: "", src: url.href }, cls: "al-mobile-video" });
                    video.addEventListener("error", () => new Notice("视频无法播放，请检查网络及视频编码支持，或点击打开网页。", 8000));
                }
                button(el, "打开网页", () => this.openWebsite(url.href));
            }).open();
        });
    }
}
class MobileDashboard extends Dashboard {
    withMobileFiles(shows, render) {
        const saved = [];
        for (const show of shows)
            for (const episode of show.episodes || []) {
                saved.push([episode, episode.files]);
                episode.files = (episode.files || []).filter((file) => this.p.state.settings.remoteEnabled && file.remotePath && file.localExists !== false);
            }
        try {
            return render();
        }
        finally {
            for (const [episode, files] of saved)
                episode.files = files;
        }
    }
    renderCards(cards) {
        super.renderCards(cards);
        for (const caption of cards.querySelectorAll(".al-subscription-caption"))
            if (caption.textContent === "未订阅")
                caption.remove();
    }
    render() {
        const pane = this.mobilePane || "shelf";
        const previous = this.mobileRenderedPane;
        if (previous === "shelf" && pane === "detail")
            this.mobileShelfScroll = this.contentEl.scrollTop;
        this.mobileRenderedPane = pane;
        super.render();
        this.contentEl.addClass("al-mobile-dashboard");
        this.contentEl.dataset.columns = "1";
        const back = this.contentEl.querySelector(".al-mobile-back");
        if (back)
            back.onclick = () => { this.mobilePane = "shelf"; this.render(); };
        const toolbar = this.contentEl.querySelector(".al-top > .al-actions");
        for (const control of toolbar?.querySelectorAll("button") || [])
            if (/RSS|下载器|任务/.test(control.textContent))
                control.remove();
            else if (/添加番剧/.test(control.textContent))
                control.textContent = "添加番剧";
        if (previous !== pane)
            this.contentEl.scrollTop = pane === "shelf" ? this.mobileShelfScroll || 0 : 0;
        if (this.selectFirstShow === false && this.selected && this.p.state.settings.openFirstShow && !this.mobilePane) {
            this.mobilePane = "detail";
            this.contentEl.addClass("al-mobile-detail");
            this.render();
        }
    }
    renderDetail(el, show) {
        this.withMobileFiles([show], () => super.renderDetail(el, show));
        if (this.mobilePane === "detail" && !el.querySelector(".al-mobile-back")) {
            const head = el.querySelector(".al-detail-head");
            if (head)
                button(head, "← 返回番单", () => { this.mobilePane = "shelf"; this.render(); }, "al-mobile-back");
        }
        el.querySelectorAll(".al-section-subscription,.al-inline-subscription,.al-subscription-strip").forEach((node) => node.remove());
        const normal = show.episodes.filter((episode) => episode.type === 0).sort((a, b) => a.sort - b.sort);
        const selected = show.episodes.find((episode) => episode.id === this.episodeFocus)
            || show.episodes.find((episode) => !episode.watched && this.p.state.settings.remoteEnabled && episode.files?.some((file) => file.remotePath && file.localExists !== false))
            || normal.find((episode) => !episode.watched) || normal.at(-1);
        const remoteFiles = (selected?.files || []).filter((file) => file.remotePath && file.localExists !== false);
        if (!this.p.state.settings.remoteEnabled) {
            const summary = el.querySelector(".al-episode-summary");
            if (summary)
                summary.textContent = summary.textContent.split(" · ")[0];
        }
        for (const control of el.querySelectorAll("button")) {
            if (/下载本集|打开文件位置|删除文件|刷新文件|弹幕|取消想看/.test(control.textContent))
                control.remove();
            if (control.textContent === "播放") {
                if (!this.p.state.settings.remoteEnabled || !remoteFiles.length)
                    control.remove();
            }
        }
        for (const label of el.querySelectorAll(".al-episode-tile span"))
            if (["未下载", "文件缺失", "下载中", "下载停滞"].includes(label.textContent))
                label.textContent = "未看";
        if (!show.progressAt && !show.mobileLoading && this.p.state.settings.bgmToken) {
            show.mobileLoading = true;
            this.p.background("读取分集 " + show.id, async () => {
                try {
                    await this.p.loadMobileEpisodes(show);
                    await this.p.persist();
                }
                finally {
                    delete show.mobileLoading;
                }
                if (this.selected === show.id)
                    this.renderDetail(el, show);
            });
        }
    }
}
const libraryFolder = AniLink.prototype.__libraryFolder;
const sourceEpisodes = AniLink.prototype.__sourceEpisodes;
const sourceDetail = Dashboard.prototype.__sourceDetail;
module.exports = Platform?.isMobile ? MobileAniLink : AniLink;
