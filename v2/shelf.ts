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

type Show = AniLinkData.Show;
type State = AniLinkData.State;
type Episode = AniLinkData.Episode;
interface Shelf {
  p: { state: State; loadCoverImage(address: string): Promise<string> };
  filter: string;
  query: string;
  seasonFilter?: string;
  sortMode?: string;
  contentEl: HTMLElement;
  selected?: number;
  mobilePane: string;
  render(): void;
  renderCards(cards: HTMLElement): void;
}
declare const Platform: { isMobile: boolean };
declare const C: {
  japanBroadcastDate(): string;
  shelfBroadcastDates(
    episodes: Episode[],
    today: string,
  ): { latest: string; next: string };
  formatDate(date: string | number, format: string): string;
  STATUS: Record<number, string>;
  record(state: State, message: string): void;
};
export function displayShow(show: Show, settings: State["settings"]): Show {
  const expected = "bangumi";
  const data = show.displayMetadata as
    | (Partial<Pick<Show, "title" | "name" | "cover">> & { source?: string })
    | undefined;
  const metadata = data?.source === expected ? data : {};
  const cover = metadata.cover || show.cover;
  const mirror = settings.bgmMirror && settings.bgmMirrorData !== false;
  const image = cover?.replace(
    /^https:\/\/lain\.(?:bgm\.tv|bgm\.lat|bangumi\.lat)\//,
    mirror ? "https://lain.bgm.lat/" : "https://lain.bgm.tv/",
  );
  if (
    image === show.cover &&
    (!metadata.title || metadata.title === show.title) &&
    (!metadata.name || metadata.name === show.name)
  )
    return show;
  return {
    ...show,
    title: metadata.title || show.title,
    name: metadata.name || show.name,
    cover: image,
  };
}
export const readyEpisodes = (s: Show) =>
  s.episodes.filter(
    (e) =>
      !e.watched &&
      e.files?.some((f) => f.progress === 1 && f.localExists !== false),
  );

function shelfUpdate(show: Show, today: string, ready: Episode[]) {
  if (ready.length) {
    let date = 0;
    for (const e of ready)
      for (const f of e.files)
        if (f.progress === 1 && f.localExists !== false)
          date = Math.max(date, f.completedAt || 0);
    return { group: 0, date, label: "待看" };
  }
  const { latest, next } = C.shelfBroadcastDates(show.episodes, today);
  if (
    latest &&
    show.episodes.some(
      (e) => e.type === 0 && !e.watched && e.airdate === latest,
    )
  )
    return { group: 1, date: latest, label: "暂无" };
  if (next) return { group: 2, date: next, label: "下集" };
  return { group: 3, date: latest, label: "上次播出" };
}

let titles: Intl.Collator | undefined;
function compareTitle(a: string, b: string) {
  return (titles ??= new Intl.Collator("zh-CN")).compare(a, b);
}
export function shelfRows(view: Shelf, mobile = false) {
  const { shows, settings, hiddenShows } = view.p.state;
  const hidden = new Set(hiddenShows);
  const { filter, seasonFilter } = view;
  const query = view.query.toLowerCase();
  const mode = view.sortMode || settings.shelfSort || "ready";
  const today = C.japanBroadcastDate();
  const rows = [];
  for (const raw of shows) {
    if (hidden.has(raw.id)) continue;
    if (
      seasonFilter &&
      (!raw.date ||
        raw.date.slice(0, 4) +
          "-" +
          Math.ceil(Number(raw.date.slice(5, 7)) / 3) !==
          seasonFilter)
    )
      continue;
    if (!(
      filter === "all" ||
      filter === "ready" ||
      (filter === "watch" && raw.status === 3) ||
      (filter === "done" && raw.status === 2) ||
      (filter === "wish" && raw.status === 1) ||
      (filter === "paused" && [4, 5].includes(raw.status))
    ))
      continue;
    const show = displayShow(raw, settings);
    if (query && !(show.title + " " + show.name).toLowerCase().includes(query))
      continue;
    const ready = mobile
      ? settings.remoteEnabled
        ? readyEpisodes(show).flatMap((e) => {
            const files = e.files.filter(
              (f) => f.remotePath && f.localExists !== false,
            );
            return files.some((f) => f.progress === 1) ? [{ ...e, files }] : [];
          })
        : []
      : readyEpisodes(show);
    if (filter === "ready" && !ready.length) continue;
    const progress =
      mode === "progress"
        ? show.episodes.reduce((n, e) => n + Number(!!e.watched), 0)
        : 0;
    rows.push({
      show,
      ready,
      progress,
      update: shelfUpdate(show, today, ready),
    });
  }
  return rows.sort((a, b) => {
    if (mode === "title") return compareTitle(a.show.title, b.show.title);
    if (mode === "progress") return b.progress - a.progress;
    if (mode === "added")
      return (b.show.addedAt || b.show.id) - (a.show.addedAt || a.show.id);
    const left = a.update,
      right = b.update;
    return (
      left.group - right.group ||
      (left.group === 0
        ? Number(right.date) - Number(left.date)
        : left.group === 1 || left.group === 2
          ? String(left.date).localeCompare(String(right.date))
          : String(right.date).localeCompare(String(left.date))) ||
      compareTitle(a.show.title, b.show.title)
    );
  });
}

export function renderShelf(this: Shelf, cards: HTMLElement) {
  renderWindow.call(this, cards, shelfRows(this, Platform.isMobile));
}
function renderWindow(
  this: Shelf,
  cards: HTMLElement,
  list: ReturnType<typeof shelfRows>,
) {
  const top = cards.scrollTop;
  cards.onscroll = null;
  cards.empty();
  if (!list.length)
    cards.createEl("p", {
      text: "这里还没有番剧。",
      cls: "al-empty",
    });
  const virtual =
    !Platform.isMobile && list.length > 60 && cards.clientHeight > 0;
  cards.classList.toggle("al-virtual", virtual);
  let start = 0,
    end = list.length,
    remaining = 0;
  const spacer = (height: number) => {
    if (height > 0)
      cards
        .createDiv("al-card-space")
        .style.setProperty("height", height + "px");
  };
  if (virtual) {
    const win = cards.ownerDocument.defaultView!;
    const css = win.getComputedStyle(cards);
    const columns = css.gridTemplateColumns.split(" ").length;
    const gap = parseFloat(css.rowGap) || 0;
    const stride =
      (parseFloat(css.getPropertyValue("--al-row-height")) || 141) + gap;
    const rows = Math.ceil(list.length / columns);
    const visible = Math.ceil(cards.clientHeight / stride) + 1;
    const first = (scroll: number) =>
      Math.max(0, Math.min(rows - visible, Math.floor(scroll / stride)));
    const page = (scroll: number) => Math.floor(first(scroll) / 6);
    const current = page(top);
    const from = Math.max(0, current * 6 - 6);
    const until = Math.min(rows, current * 6 + visible + 12);
    start = from * columns;
    end = until * columns;
    spacer(from * stride - gap);
    remaining = (rows - until) * stride - gap;
    let scheduled = false;
    cards.onscroll = () => {
      if (scheduled || current === page(cards.scrollTop)) return;
      scheduled = true;
      const handler = cards.onscroll;
      const refresh = () => {
        scheduled = false;
        if (
          cards.isConnected &&
          cards.onscroll === handler &&
          current !== page(cards.scrollTop)
        )
          renderWindow.call(this, cards, list);
      };
      // Electron suspends animation frames in hidden windows.
      if (cards.ownerDocument.hidden) win.setTimeout(refresh, 0);
      else win.requestAnimationFrame(refresh);
    };
  }

  this.contentEl.classList.toggle(
    "al-hide-original",
    this.p.state.settings.showOriginalName === false,
  );
  for (const { show: s, ready, update } of list.slice(start, end)) {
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
          const placeholder = card.createDiv({
            text: "番",
            cls: "al-cover-placeholder",
          });
          img.replaceWith(placeholder);
          C.record(
            this.p.state,
            `${s.title} · 封面加载失败：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      };
    } else card.createDiv({ text: "番", cls: "al-cover-placeholder" });
    const show = s;
    const meta = card.createDiv();
    const episodes = show.episodes.filter((e) => e.type === 0);
    const watched = episodes.filter((e) => e.watched).length;

    const date = C.formatDate(update.date, this.p.state.settings.dateFormat);
    const dateLabel = date ? date + " " + update.label : "";
    meta.createEl("strong", { text: show.title });
    if (
      this.p.state.settings.showOriginalName !== false &&
      show.name &&
      show.name !== show.title
    )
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
    if (show.demo) meta.createSpan({ text: " 演练", cls: "al-muted" });
    meta.createEl("progress", {
      attr: {
        value: String(watched),
        max: String(show.total || episodes.length || 1),
        "aria-label": "观看进度",
      },
    });

    const hasMain = ready.some((episode) => episode.type === 0);
    if (hasMain)
      card.createSpan({
        text: String(ready.length) + " 集待看",
        cls: "al-unwatched-badge",
      });
    card.toggleClass("al-has-unwatched", hasMain);
  }
  spacer(remaining);
  if (virtual) cards.scrollTop = top;
}
