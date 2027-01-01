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

class Dashboard extends ItemView {
    declare renderingSections: boolean;
    [key: string]: any;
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
            void 0;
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
                catch { void 0; }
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
        for (const q of quarters as string[])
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
        const view = root.ownerDocument?.defaultView || window;
        root.querySelector(".al-cards").scrollTop = scroll;
        this.alignWorkspace = () => {
            if (Platform.isMobile)
                return;
            const cards = root.querySelector(".al-cards"), head = root.querySelector(".al-detail-head");
            if (!cards || !head || !head.offsetWidth || !cards.offsetWidth) {
                root.style.removeProperty("--al-shelf-extra");
                root.style.removeProperty("--al-detail-head-height");
                return;
            }
            const extra = parseFloat(root.style.getPropertyValue("--al-shelf-extra")) || 0;
            const headTop = head.getBoundingClientRect().top;
            const cardTop = cards.getBoundingClientRect().top +
                parseFloat(view.getComputedStyle(cards).paddingTop) -
                extra;
            const hs = view.getComputedStyle(head);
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
            this.alignFrame = 0;
            const resize = () => {
                if (this.alignFrame)
                    return;
                this.alignFrame = view.requestAnimationFrame(() => {
                    this.alignFrame = 0;
                    if (this.contentEl?.isConnected)
                        this.alignWorkspace();
                });
            };
            view.addEventListener("resize", resize);
            this.register(() => {
                view.removeEventListener("resize", resize);
                if (this.alignFrame) {
                    view.cancelAnimationFrame(this.alignFrame);
                    this.alignFrame = 0;
                }
            });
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
            for (const [k, value] of Object.entries(pages) as [string, any][]) {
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
        if (Platform.isMobile) return;
        const root = this.contentEl;
        const view = root.ownerDocument.defaultView || window;
        this.fitInformation = () => {
            const detail = root.querySelector(".al-detail");
            const head = root.querySelector(".al-detail-head");
            const top = root.querySelector(".al-top>.al-actions");
            // A collapsed detail pane has a zero rect. Its edge cannot anchor
            // a visible toolbar, especially in a zoomed or split workspace.
            if (!detail?.offsetWidth || !top?.offsetWidth) {
                top?.style.removeProperty("padding-right");
                head?.style.removeProperty("padding-right");
                return;
            }
            const probe = root.ownerDocument.createElement("div");
            probe.classList.add("al-scrollbar-probe");
            root.appendChild(probe);
            const gutter = probe.offsetWidth - probe.clientWidth;
            probe.remove();
            const style = view.getComputedStyle(detail);
            const rect = detail.getBoundingClientRect();
            const scale = rect.width / detail.offsetWidth || 1;
            const right = rect.right / scale -
                parseFloat(style.paddingRight || "0") -
                parseFloat(style.borderRightWidth || "0") - gutter;
            for (const element of [head, top].filter(Boolean)) {
                element.style.setProperty("padding-right", Math.max(0, element.getBoundingClientRect().right / scale - right) + "px");
            }
            const body = root.querySelector(".al-flat-workspace"), panel = root.querySelector(".al-section-trend");
            if (!body || !panel)
                return;
            const height = body.clientHeight -
                parseFloat(view.getComputedStyle(body).paddingBottom || "0") -
                ((root.querySelector(".al-card") || body).getBoundingClientRect().top -
                    body.getBoundingClientRect().top) / scale;
            panel.style.maxHeight = height + "px";
            panel.style.setProperty("height", height + "px");
            for (const guest of panel.querySelectorAll("webview, iframe"))
                guest.style.setProperty("height", Math.max(120, height - 70) + "px");
        };
        let frame = 0;
        const resize = () => {
            if (frame) return;
            frame = view.requestAnimationFrame(() => {
                frame = 0;
                if (root.isConnected) this.fitInformation();
            });
        };
        const observer = new view.ResizeObserver(resize);
        observer.observe(root);
        this.register(() => {
            observer.disconnect();
            if (frame) view.cancelAnimationFrame(frame);
        });
        resize();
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
