import { Setting } from "obsidian";

export class QueryCache {
  private entries = new Map<
    string,
    { expires: number; result: Promise<unknown> }
  >();
  get<T>(key: string, load: () => Promise<T>, ttl = 60000): Promise<T> {
    const prev = this.entries.get(key);
    if (prev && prev.expires > Date.now()) {
      this.entries.delete(key);
      this.entries.set(key, prev);
      return prev.result as Promise<T>;
    }
    this.entries.delete(key);
    const result = Promise.resolve()
      .then(load)
      .catch((error) => {
        if (this.entries.get(key)?.result === result) this.entries.delete(key);
        throw error;
      });
    this.entries.set(key, { expires: Date.now() + ttl, result });
    if (this.entries.size > 64)
      this.entries.delete(this.entries.keys().next().value!);
    return result;
  }
  clear() {
    this.entries.clear();
  }
}
export function seasonUrl(now = new Date()) {
  const month = 1 + 3 * Math.floor(now.getMonth() / 3);
  return (
    "https://yuc.wiki/" +
    now.getFullYear() +
    String(month).padStart(2, "0") +
    "/"
  );
}
type View = {
  contentEl: HTMLElement;
  filter: string;
  query: string;
  seasonFilter?: string;
  selected?: number;
  renderCards(cards: HTMLElement): void;
  renderDetail(el: HTMLElement, s: AniLinkData.Show): void;
};
export class ShelfUpdates {
  private snapshots = new WeakMap<
    HTMLElement,
    { list: string; detail: string; owner?: AniLinkData.Show }
  >();
  private deferred = new WeakSet<Element>();
  update(view: View, state: AniLinkData.State) {
    const root = view.contentEl;
    const cards = root?.querySelector<HTMLElement>(".al2-cards");
    if (!cards?.isConnected) return;
    const show = state.shows.find((s) => s.id === view.selected);
    const list = JSON.stringify([
      view.filter,
      view.query,
      view.seasonFilter,
      view.selected,
      state.hiddenShows,
      state.settings.shelfSort,
      state.settings.showOriginalName,
      state.shows.map((s) => [
        s.id,
        s.title,
        s.name,
        s.cover,
        s.displayMetadata,
        s.date,
        s.total,
        s.status,
        s.subscription.enabled,
        s.subscription.feed,
        s.ruleError,
        s.episodes.map((e) => [
          e.id,
          e.watched,
          e.airdate,
          e.files.map((f) => [f.progress === 1, f.localExists, f.completedAt]),
        ]),
      ]),
    ]);
    const previous = this.snapshots.get(cards);
    if (previous?.list !== list) {
      const old = new Map(
        Array.from(
          cards.querySelectorAll<HTMLElement>("[data-show-id]"),
          (n) => [n.dataset.showId, n],
        ),
      );
      view.renderCards(cards);
      for (const fresh of cards.querySelectorAll<HTMLElement>(
        "[data-show-id]",
      )) {
        const prior = old.get(fresh.dataset.showId);
        if (prior?.isEqualNode(fresh)) fresh.replaceWith(prior);
      }
    }
    const detail = JSON.stringify([
      show?.id,
      show?.displayMetadata,
      show?.title,
      show?.episodes,
      show?.subscription,
      show?.status,
      show?.rate,
      show?.private,
      show?.comment,
      show?.lastSync,
      show?.ruleError,
      show?.unmatched,
    ]);
    const pane = root.querySelector<HTMLElement>(".al2-detail");
    const active = root.ownerDocument.activeElement;
    const editing =
      active &&
      pane?.contains(active) &&
      active.matches("input,textarea,select,[contenteditable=true]");
    if (active && editing && !this.deferred.has(active)) {
      this.deferred.add(active);
      active.addEventListener(
        "blur",
        () => {
          this.deferred.delete(active);
          root.ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (cards.isConnected) this.update(view, state);
          });
        },
        { once: true },
      );
    }
    if (
      show &&
      pane &&
      (previous?.detail !== detail || previous?.owner !== show) &&
      !editing
    ) {
      const scroll = pane.scrollTop;
      view.renderDetail(pane, show);
      pane.scrollTop = scroll;
      this.snapshots.set(cards, { list, detail, owner: show });
    } else
      this.snapshots.set(cards, {
        list,
        detail: previous?.detail ?? "",
        owner: previous?.owner,
      });
  }
}
export function settingsControls(
  el: HTMLElement,
  s: Record<string, unknown>,
  save: (key: string, value: string | boolean) => Promise<void>,
  run: (fn: () => Promise<void>) => void,
) {
  const choice = (
    name: string,
    key: string,
    values: Record<string, string>,
    fallback: string,
    description = "",
  ) =>
    new Setting(el)
      .setName(name)
      .setDesc(description)
      .addDropdown((c) =>
        c
          .addOptions(values)
          .setValue(String(s[key] ?? fallback))
          .onChange((value) => {
            if (Object.hasOwn(values, value)) run(() => save(key, value));
          }),
      );
  const toggle = (
    name: string,
    key: string,
    fallback: boolean,
    description = "",
    changed: (value: boolean) => void = () => {},
  ) => {
    const row = new Setting(el).setName(name).setDesc(description);
    let input: HTMLElement;
    row.addToggle((c) => {
      input = c.toggleEl;
      c.setValue(typeof s[key] === "boolean" ? s[key] : fallback).onChange(
        (value) => {
          changed(value);
          run(() => save(key, value));
        },
      );
    });
    return { row, input: () => input };
  };
  return { choice, toggle };
}

type DetailView = {
  renderingSections: boolean;
  renderWatchSection(el: HTMLElement, show: AniLinkData.Show): void;
  alignWorkspace?(): void;
  fitInformation?(): void;
};
export function renderSections(
  view: DetailView,
  el: HTMLElement,
  show: AniLinkData.Show,
) {
  const body = el.querySelector<HTMLElement>(".al2-flat-workspace");
  const preview = body?.querySelector<HTMLElement>(".al2-section-trend");
  const head = el.querySelector(".al2-detail-head");
  if (!body || !preview || !head) return false;
  const temp = el.ownerDocument.createElement("div");
  view.renderingSections = true;
  try {
    view.renderWatchSection(temp, show);
  } finally {
    view.renderingSections = false;
  }
  const updated = temp.querySelector(".al2-detail-head");
  const sections = temp.querySelector(".al2-flat-workspace");
  if (!updated || !sections) return false;
  head.replaceWith(updated);
  for (const c of Array.from(body.children)) if (c !== preview) c.remove();
  for (const c of Array.from(sections.children)) body.insertBefore(c, preview);
  view.alignWorkspace?.();
  view.fitInformation?.();
  return true;
}
export function validateSetting(key: string, value: string) {
  if (["rssRefreshMinutes", "bgmSyncMinutes"].includes(key)) {
    if (
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(+value) ||
      (+value === 0 && key === "rssRefreshMinutes")
    )
      return key === "rssRefreshMinutes"
        ? "请输入正整数分钟"
        : "请输入非负整数分钟";
  }
  if (key === "qbUrl" && value) {
    try {
      const url = new URL(value);
      if (
        !/^https?:$/.test(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw Error();
    } catch {
      return "请输入 HTTP 或 HTTPS 地址，账号和密码请单独填写";
    }
  }
  return "";
}
export function searchPage(
  keyword: string,
  offset: number,
  sort: string,
  mirror: boolean,
) {
  const id = keyword.match(
    /^(?:https?:\/\/(?:bgm\.tv|bangumi\.tv|chii\.in|bangumi\.lat|bgm\.lat)\/subject\/)?(\d+)\/?(?:[?#].*)?$/i,
  )?.[1];
  return {
    id,
    key: JSON.stringify([
      "search",
      id || keyword,
      id ? 0 : offset,
      id ? "" : sort,
      mirror,
    ]),
  };
}
