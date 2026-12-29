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
type Episode = AniLinkData.Episode;
type Article = AniLinkData.Article;
type Group = { searchOnly?: boolean; name: string; feed: string };
type Stats = { number: number; date: number; label: string };
type Ranked = Stats & { group: Group; articles: Article[] | null };
type Releases = Map<string, Map<number, boolean>>;
interface PluginActions {
  state: AniLinkData.State;
  run(
    fn: () => unknown,
    quiet?: boolean,
    progressOnly?: boolean,
  ): Promise<unknown>;
  scanLocalVideos(shows: Show[]): Promise<void>;
  persist(): Promise<void>;
  redraw(): void;
  pickFile(show: Show, e: Episode, files: AniLinkData.MediaFile[]): unknown;
  downloadEpisode(show: Show, e: Episode): unknown;
  markThrough(show: Show, e: Episode): unknown;
  markWatched(show: Show, e: Episode, watched: boolean): unknown;
  deleteEpisodeFiles(show: Show, e: Episode): unknown;
  mappingModal(show: Show): unknown;
  changeStatus(s: Show, n: number): unknown;
  subscriptionModal(s: Show): void;
  toggleSubscription(s: Show): void;
  customRssModal(s: Show): void;
  confirm(title: string, msg: string, fn: () => unknown): void;
  removeSubscriptionWithFeedback(s: Show): unknown;
}
declare function button(
  el: HTMLElement,
  label: string,
  fn: () => unknown,
  cls?: string,
): HTMLButtonElement;
declare const C: {
  japanBroadcastDate(): string;
  episodeAirState(date: string, today: string): string;
  rssEpisodeId(s: Show, a: Article): number | null | undefined;
  singleTarget(s: Show, a: Article): Episode | null | undefined;
  resolveEpisode(s: Show, title: string, x: null): Episode | null | undefined;
  groupUpdate(
    rows: Article[] | null,
    single: boolean,
    fn: (a: Article) => Episode | null | undefined,
  ): Stats;
  compareGroups(a: Stats, b: Stats): number;
  formatDate(n: number | string, format: string): string;
};
export function detailGrid(
  this: {
    episodeFocus?: number;
    contentEl: HTMLElement;
    renderDetail(el: HTMLElement, s: Show): void;
  },
  body: HTMLElement,
  s: Show,
  p: PluginActions,
) {
  const normal = s.episodes
    .filter((e) => e.type === 0)
    .sort((a, b) => a.sort - b.sort);
  const watched = normal.filter((e) => e.watched).length,
    ready = s.episodes.filter(
      (e) =>
        !e.watched &&
        e.files?.some((f) => f.progress === 1 && f.localExists !== false),
    ).length;
  body.createEl("p", {
    text: `已看 ${watched} / ${s.total || normal.length || "待定"} 集 · ${ready} 集待看`,
    cls: "al-episode-summary",
  });
  if (
    normal.length &&
    watched >= (s.total || normal.length) &&
    watched === normal.length &&
    s.status !== 2
  )
    button(
      body,
      "本季已看完 · 标记完成",
      () => p.run(() => p.changeStatus(s, 2)),
      "mod-cta",
    );

  const grid = body.createDiv("al-episode-grid");
  const selected =
    s.episodes.find((e) => e.id === this.episodeFocus) ||
    s.episodes.find(
      (e) =>
        !e.watched &&
        e.files?.some((f) => f.progress === 1 && f.localExists !== false),
    ) ||
    normal.find((e) => !e.watched) ||
    normal.at(-1) ||
    s.episodes[0];
  const special = s.episodes.filter((e) => e.type !== 0);
  let spGrid: HTMLElement;
  if (special.length) {
    const details = body.createEl("details", { cls: "al-specials" });
    details.open =
      (!!selected && special.includes(selected)) ||
      special.some(
        (e) =>
          !e.watched &&
          e.files?.some((f) => f.progress === 1 && f.localExists !== false),
      );
    details.createEl("summary", { text: `特别篇（${special.length}）` });
    spGrid = details.createDiv("al-episode-grid");
  }
  const today = C.japanBroadcastDate();
  for (const e of s.episodes) {
    const downloaded = e.files?.some(
        (f) => f.progress === 1 && f.localExists !== false,
      ),
      airState = C.episodeAirState(e.airdate, today),
      future = airState === "future";
    const unbroadcast = future || airState === "today";
    const tile = button(
      e.type === 0 ? grid : spGrid!,
      "",
      () => {
        this.episodeFocus = e.id;
        this.renderDetail(
          this.contentEl.querySelector<HTMLElement>(".al-detail")!,
          s,
        );
      },
      "al-episode-tile" +
        (unbroadcast && !e.watched && !e.files?.length ? " is-future" : "") +
        (!e.watched &&
        !downloaded &&
        e.files?.length &&
        e.files.every((f) => f.localExists === false)
          ? " is-missing"
          : "") +
        (downloaded && !e.watched ? " is-ready" : "") +
        (e.watched ? " is-watched" : "") +
        (e.id === selected?.id ? " is-current" : ""),
    );
    const statusText = e.watched
      ? "已看"
      : downloaded
        ? "待看"
        : e.files?.length
          ? e.files.every((f) => f.localExists === false)
            ? e.files.some((f) => f.unavailable)
              ? "目录离线"
              : "文件缺失"
            : e.files.every((f) => f.downloadState === "stalledDL")
              ? "下载停滞"
              : "下载中"
          : unbroadcast
            ? "未播"
            : airState === "unknown"
              ? "播期待定"
              : "未下载";
    tile.title = `${e.type === 0 ? "正篇" : "特别篇"} ${e.ep || e.sort} · ${e.title || "标题未公布"}`;
    tile.setAttribute?.("aria-label", `${tile.title}（${statusText}）`);
    tile.setAttribute?.("aria-pressed", String(e.id === selected?.id));
    tile.createEl("strong", {
      text: e.type === 0 ? String(e.ep || e.sort) : "SP " + e.sort,
    });
    tile.createSpan({ text: statusText });
  }
  return selected;
}
export function detailSubscription(
  body: HTMLElement,
  s: Show,
  p: PluginActions,
) {
  const sub = s.subscription;
  body.createEl("h3", {
    text: sub.feed ? (sub.enabled ? "订阅中" : "已暂停") : "未订阅",
  });
  body.createEl("p", {
    text: sub.feed ? "" : "尚未选择字幕组",
    cls: "al-muted",
  });
  body.createEl("p", {
    text: sub.feed
      ? (typeof sub.sourceGroup === "string" && sub.sourceGroup) ||
        sub.group ||
        "已订阅"
      : "",
  });
  if (sub.feed) {
    const tags = body.createDiv("al-version-tags");
    for (const value of [
      sub.profile?.quality || sub.quality,
      sub.profile?.language || sub.language,
      sub.profile?.codec,
      sub.profile?.subtitle,
    ].filter((v) => v && v !== "未标注"))
      tags.createSpan({ text: value! });
  }
  button(
    body,
    sub.feed ? "更换字幕组" : "选择字幕组",
    () => p.subscriptionModal(s),
    "mod-cta",
  );
  if (sub.feed) {
    button(body, sub.enabled ? "暂停" : "恢复", () => p.toggleSubscription(s));
    button(body, "移除", () =>
      p.confirm(
        "移除自动订阅？",
        "将移除这部番剧的 RSS 和规则，保留已下载文件、观看与评价记录。",
        () => p.removeSubscriptionWithFeedback(s),
      ),
    );
    button(body, "自定义 RSS", () => p.customRssModal(s));
  }
}
export async function rankFeeds(
  s: Show,
  groups: Group[],
  single: boolean,
  read: (feed: string) => Promise<Article[]>,
  active: () => boolean,
) {
  const ranked: Ranked[] = [];
  const episodesById = new Map(
    s.episodes.map((episode) => [episode.id, episode]),
  );
  for (let offset = 0; offset < groups.length && active(); offset += 6) {
    ranked.push(
      ...(await Promise.all(
        groups.slice(offset, offset + 6).map(async (group) => {
          const articles = await read(group.feed).catch(() => null);
          const stats = C.groupUpdate(articles, single, (article) => {
            const explicit = C.rssEpisodeId(s, article);
            return single
              ? C.singleTarget(s, article)
              : explicit === undefined
                ? C.resolveEpisode(s, article.title, null)
                : explicit === null
                  ? null
                  : episodesById.get(explicit);
          });
          return { group, articles, ...stats };
        }),
      )),
    );
  }
  return ranked.sort(C.compareGroups);
}
export function groupRow(
  output: HTMLElement,
  { group, articles: cachedArticles, number, date, label }: Ranked,
  single: boolean,
  format: string,
) {
  const row = output.createDiv("al-result al-group-row");
  row.createEl("strong", { text: group.name + (group.searchOnly ? " · 搜索源" : "") });
  row.createSpan({
    cls: "al-group-episode",
    text: number && single ? label : number ? `第 ${number} 集` : "—",
    attr: {
      title: number
        ? "最新集数"
        : cachedArticles
          ? "暂无可识别集数"
          : "更新信息暂不可用",
    },
  });
  row.createSpan({
    cls: "al-group-date",
    text: Number.isFinite(date) ? C.formatDate(date, format) : "—",
    attr: { title: "更新日期" },
  });
  return row;
}

export function torrentTaskHashes(task: AniLinkData.Torrent) {
  return [
    ...new Set(
      [task.hash, task.infohash_v1, task.infohash_v2].flatMap((h) =>
        typeof h === "string" && h.trim() ? [h.trim().toLowerCase()] : [],
      ),
    ),
  ];
}
export function taskRelease(task: AniLinkData.Torrent, releases: Releases) {
  const candidates = new Map<number, boolean>();
  for (const hash of torrentTaskHashes(task)) {
    for (const [id, single] of releases.get(hash) || [])
      candidates.set(id, single || candidates.get(id) === true);
  }
  if (candidates.size !== 1) return undefined;
  const [[rssEpisodeId, rssSingleEpisode]] = candidates;
  return { rssEpisodeId, rssSingleEpisode };
}

declare const Notice: typeof import("obsidian").Notice,
  Platform: typeof import("obsidian").Platform,
  shell: { showItemInFolder(path: string): void };
export function detailActions(
  this: ThisParameterType<typeof detailGrid>,
  body: HTMLElement,
  s: Show,
  p: PluginActions,
) {
  const selected = detailGrid.call(this, body, s, p);
  if (!selected) {
    body.createEl("p", {
      text: s.metadataError
        ? "分集读取失败，将自动重试"
        : "分集尚未公布，稍后自动更新",
    });
    return;
  }
  const e = selected,
    focus = body.createDiv("al-episode-focus");
  focus.createEl("h3", {
    text: `${e.type === 0 ? "第 " + (e.ep || e.sort) + " 集" : "特别篇 " + e.sort} · ${e.title || "标题未公布"}`,
  });
  focus.createEl("p", {
    text: [
      C.formatDate(e.airdate, p.state.settings.dateFormat),
      e.watched ? "已看" : "未看",
    ]
      .filter(Boolean)
      .join(" · "),
    cls: "al-muted",
  });
  const actions = focus.createDiv("al-actions"),
    files = (e.files || []).filter(
      (f) => f.progress === 1 && f.localExists !== false,
    ),
    airState = C.episodeAirState(e.airdate, C.japanBroadcastDate()),
    future = airState === "future";
  if (
    !e.watched &&
    !Platform.isMobile &&
    !files.length &&
    e.files?.some((f) => f.localExists === false)
  ) {
    button(actions, "重新检查文件", () =>
      p.run(async () => {
        await p.scanLocalVideos([s]);
        await p.persist();
        p.redraw();
        new Notice(
          e.files.some((f) => f.localExists && f.progress === 1)
            ? "已恢复绑定"
            : "未找到相同文件，请检查目录或手动绑定",
        );
      }),
    );
  }
  if (files.length)
    button(actions, "播放", () => p.pickFile(s, e, files), "mod-cta");
  else if (!future)
    button(
      actions,
      "下载本集",
      () => p.run(() => p.downloadEpisode(s, e)),
      "mod-cta",
    );
  const mark = button(actions, e.watched ? "已看到这里" : "看到这里", () => {
    mark.disabled = true;
    mark.textContent = "标记中…";
    p.run(() => p.markThrough(s, e), false, true).finally(() => {
      if (mark.isConnected) {
        mark.disabled = !!e.watched;
        mark.textContent = e.watched ? "已看到这里" : "看到这里";
      }
    });
  });
  mark.disabled = !!future || e.watched;
  if (e.watched)
    button(actions, "设为未看", () =>
      p.run(() => p.markWatched(s, e, false), false, true),
    );
  if (files.length) {
    button(actions, "打开文件位置", () =>
      shell.showItemInFolder(files[0].path),
    );
    button(actions, "删除文件", () => p.deleteEpisodeFiles(s, e));
  }
  if (
    !e.watched &&
    !e.files?.some((f) => f.localExists !== false) &&
    airState !== "future" &&
    (p.state.settings.remoteEnabled ||
      (Platform.isDesktop && s.unmatched?.length))
  )
    button(actions, "绑定未识别文件", () => p.mappingModal(s));
}
