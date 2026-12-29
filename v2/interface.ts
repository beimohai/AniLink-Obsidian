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
      .then((value) => {
        const entry = this.entries.get(key);
        if (entry?.result === result) entry.expires = Date.now() + ttl;
        return value;
      })
      .catch((error) => {
        if (this.entries.get(key)?.result === result) this.entries.delete(key);
        throw error;
      });
    this.entries.set(key, { expires: Infinity, result });
    if (this.entries.size > 64)
      this.entries.delete(this.entries.keys().next().value!);
    return result;
  }
  clear() {
    this.entries.clear();
  }
}
type View = {
  contentEl: HTMLElement;
  filter: string;
  query: string;
  seasonFilter?: string;
  sortMode?: string;
  selected?: number;
  episodeFocus?: number;
  renderCards(cards: HTMLElement): void;
  renderDetail(el: HTMLElement, s: AniLinkData.Show): void;
};
declare const ANILINK_CSS_PREFIX: string | undefined;
const CSS_PREFIX =
  typeof ANILINK_CSS_PREFIX === "string" ? ANILINK_CSS_PREFIX : "al2-";
export class ShelfUpdates {
  private snapshots = new WeakMap<
    HTMLElement,
    { list: string; detail: string; owner?: AniLinkData.Show }
  >();
  private deferred = new WeakSet<Element>();
  update(view: View, state: AniLinkData.State) {
    const root = view.contentEl;
    const cards = root?.querySelector<HTMLElement>(`.${CSS_PREFIX}cards`);
    if (!cards?.isConnected) return;
    const show = state.shows.find((s) => s.id === view.selected);
    const list = JSON.stringify([
      view.filter,
      view.query,
      view.seasonFilter,
      view.sortMode,
      state.settings.dateFormat,
      state.settings.bgmMirror,
      state.settings.bgmMirrorData,
      view.selected,
      state.hiddenShows,
      state.settings.shelfSort,
      state.settings.showOriginalName,
      state.shows.map((s) => [
        s.id,
        s.title,
        s.demo,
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
          e.type,
          e.sort,
          e.ep,
          e.watched,
          e.airdate,
          e.files.map((f) => [f.progress === 1, f.localExists, f.completedAt]),
        ]),
      ]),
    ]);
    const previous = this.snapshots.get(cards);
    if (previous?.list !== list) {
      const listScroll = cards.scrollTop;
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
      cards.scrollTop = listScroll;
    }
    const detail = JSON.stringify([
      view.episodeFocus,
      state.settings.dateFormat,
      show?.name,
      show?.total,
      show?.metadataError,
      show?.remoteConflict,
      show?.rssError,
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
    const pane = root.querySelector<HTMLElement>(`.${CSS_PREFIX}detail`);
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
