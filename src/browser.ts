import { Modal, App, ItemView, WorkspaceLeaf, Notice } from "obsidian";
import { settingsPage, subjectUrl, retryUrl } from "./navigation";

declare const ANILINK_WEB_TYPE: string | undefined;
declare const ANILINK_WEB_PARTITION: string | undefined;

export const webType =
  typeof ANILINK_WEB_TYPE === "string" ? ANILINK_WEB_TYPE : "anilink-lab-web";
export const webPartition =
  typeof ANILINK_WEB_PARTITION === "string"
    ? ANILINK_WEB_PARTITION
    : "persist:anilink-lab-login";

export async function clearWebPartitionSession() {
  try {
    const electron = require("electron");
    const session = electron?.remote?.session?.fromPartition?.(webPartition);
    if (session?.clearStorageData) await session.clearStorageData();
  } catch {
    // Non-Electron or already closed.
  }
}
type Guest = HTMLElement & {
  executeJavaScript(code: string): Promise<boolean>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  goBack(): void;
  canGoForward(): boolean;
  goForward(): void;
};

export class SubjectView extends ItemView {
  private url = "";
  private title = "番剧信息";
  private page?: WebPage;
  ensureSubject() {
    this.page?.ensureSubject();
  }
  constructor(
    leaf: WorkspaceLeaf,
    private external: (url: string) => Promise<void>,
  ) {
    super(leaf);
  }
  getViewType() {
    return webType;
  }
  getDisplayText() {
    return this.title;
  }
  getState() {
    return { url: this.url };
  }
  async setState(
    state: Record<string, unknown>,
    result: Parameters<ItemView["setState"]>[1],
  ) {
    const url = subjectUrl(state.url);
    if (!url) throw Error("无效的番剧页面");
    await super.setState(state, result);
    this.url = url.href;
    this.title =
      settingsPage(url) ??
      (url.hostname === "yuc.wiki"
        ? "新番表"
        : url.hostname === "fankuhub.com"
          ? "番库"
          : url.hostname === "netaba.re"
            ? "评分趋势"
            : "Bangumi");
    this.page?.close();
    this.page = new WebPage(this.contentEl, this.url, this.external);
  }
  async onClose() {
    this.page?.close();
  }
}
export class SettingsBrowser extends Modal {
  private page?: WebPage;
  private previousFocus?: HTMLElement | null;
  constructor(
    app: App,
    private url: URL,
    private done: () => void,
  ) {
    super(app);
  }
  onOpen() {
    this.previousFocus = this.contentEl.ownerDocument
      .activeElement as HTMLElement | null;
    this.modalEl.addClass("anilab-settings-web");
    this.titleEl.setText(settingsPage(this.url) || "网页");
    this.page = new WebPage(this.contentEl, this.url.href, async (url) =>
      require("electron").shell.openExternal(url),
    );
  }
  onClose() {
    this.page?.close();
    this.contentEl.empty();
    this.done();
    if (this.previousFocus?.isConnected) this.previousFocus.focus();
  }
}
class WebPage {
  constructor(
    private contentEl: HTMLElement,
    private url: string,
    private external: (url: string) => Promise<void>,
  ) {
    this.navigate(url, true);
  }
  close() {
    this.stop?.();
  }
  private current = "";
  private needsRetry = false;
  ensureSubject() {
    if (
      this.needsRetry ||
      (this.current &&
        this.current !== this.url &&
        this.current !== retryUrl(this.url))
    )
      this.navigate(this.url, true);
  }
  private stop?: () => void;
  private navigate(target: string, auto: boolean) {
    this.stop?.();
    this.current = "";
    this.needsRetry = false;
    const root = this.contentEl;
    root.empty();
    root.addClass("anilab-web");
    const bar = root.createDiv("anilab-web-tools");
    const guest = root.ownerDocument.createElement("webview") as Guest;
    guest.classList.add("anilink-web-guest");
    guest.setAttribute("partition", webPartition);
    guest.setAttribute(
      "useragent",
      navigator.userAgent.replace(/\s(?:obsidian|Electron)\/[^\s]+/gi, ""),
    );
    const action = (text: string, fn: () => void) => {
      const btn = bar.createEl("button", { text });
      btn.setAttribute("aria-label", text);
      btn.onclick = fn;
    };
    action("后退", () => {
      if (ready && guest.canGoBack()) guest.goBack();
    });
    action("前进", () => {
      if (ready && guest.canGoForward()) guest.goForward();
    });
    action("重新加载", () =>
      this.navigate(subjectUrl(this.current)?.href || this.url, true),
    );
    const status = bar.createEl("span");
    status.setAttribute("role", "status");
    action(
      "浏览器打开",
      () =>
        void this.external(subjectUrl(this.current)?.href || this.url).catch(
          (e) => new Notice(String(e)),
        ),
    );
    let revision = 0;
    let committed = false;
    let probe: number;
    let timer: number,
      closed = false,
      ready = false,
      failed = false;
    this.stop = () => {
      closed = true;
      window.clearInterval(probe);
      window.clearTimeout(timer);
      guest.remove();
    };
    const fail = (message: string) => {
      if (closed || failed) return;
      failed = true;
      revision++;
      this.needsRetry = true;
      window.clearInterval(probe);
      window.clearTimeout(timer);
      if (auto && !ready) {
        this.navigate(retryUrl(target), false);
        return;
      }
      status.textContent = message + "，可重新加载";
    };
    const watch = () => {
      if (closed) return;
      failed = false;
      this.needsRetry = false;
      revision++;
      committed = false;
      window.clearInterval(probe);
      window.clearTimeout(timer);
      status.textContent = "正在加载 " + new URL(target).hostname + "…";
      probe = window.setInterval(() => void show(), 1000);
      timer = window.setTimeout(() => fail("加载超时"), 30000);
    };
    guest.addEventListener("did-start-navigation", (event) => {
      const e = event as Event & { isMainFrame: boolean; isInPlace: boolean };
      if (e.isMainFrame && !e.isInPlace) watch();
    });
    guest.addEventListener("did-fail-load", (e) => {
      const err = e as Event & {
        errorCode: number;
        isMainFrame: boolean;
        errorDescription: string;
      };
      if (err.isMainFrame !== false && err.errorCode !== -3)
        fail(err.errorDescription || "加载失败");
    });
    guest.addEventListener("render-process-gone", () => fail("网页进程已退出"));
    let checking = -1;
    const show = async () => {
      if (closed || !committed || failed) return;
      const version = revision;
      let address: string;
      try {
        address = guest.getURL();
      } catch {
        return;
      }
      if (!/^https?:\/\//i.test(address)) return;
      if (checking === version) return;
      checking = version;
      try {
        const visible = await guest.executeJavaScript(
          'Boolean(document.body?.innerText.trim() || document.querySelector("video,canvas,iframe,img")?.getBoundingClientRect().width)',
        );
        if (
          closed ||
          version !== revision ||
          guest.getURL() !== address ||
          !visible
        )
          return;
      } catch {
        return;
      } finally {
        if (checking === version) checking = -1;
      }
      window.clearInterval(probe);
      window.clearTimeout(timer);
      failed = false;
      this.current = address;
      ready = true;
      status.textContent = new URL(address).host + " · " + guest.getTitle();
    };
    const documentReady = () => {
      if (closed) return;
      committed = true;
      void show();
    };
    guest.addEventListener("dom-ready", documentReady);
    guest.addEventListener("did-finish-load", documentReady);
    guest.addEventListener("did-stop-loading", () => {
      if (!failed) void show();
    });
    guest.addEventListener("did-navigate-in-page", () => {
      if (ready) void show();
    });
    guest.addEventListener("page-title-updated", () => {
      if (!failed) void show();
    });
    watch();
    guest.setAttribute("src", target);
    root.appendChild(guest);
  }
}
