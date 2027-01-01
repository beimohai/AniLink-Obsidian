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
type Article = AniLinkData.Article;
type Reading = { at: number; articles: Promise<Article[]> };
type Releases = Map<string, Map<number, boolean>>;
interface DownloadHost {
  disposed?: boolean;
  downloadFileSync?: Promise<void>;
  downloadRescanRequested?: boolean;
  readDownloadFiles(): Promise<void>;
  rssBindingFeedCache?: Map<string, Reading>;
  readFeed(url: string): Promise<Article[]>;
  rssReleaseHashes(article: Article): Promise<string[]>;
}
declare const C: {
  releaseEpisode(s: Show, row: Article): number | null | undefined;
  isSingleRelease(s: Show, title: string, id: number): boolean;
  VIDEO: RegExp;
  SINGLE_EPISODE_TASK_TAG: string;
  rememberRelease(
    show: Show,
    hashes: string[],
    episode: number,
    single: boolean,
  ): void;
};
export function scanTasks(host: DownloadHost) {
  if (host.downloadFileSync) {
    host.downloadRescanRequested = true;
    return host.downloadFileSync;
  }
  host.downloadFileSync = Promise.resolve().then(async () => {
    try {
      do {
        host.downloadRescanRequested = false;
        if (host.disposed) return;
        await host.readDownloadFiles();
      } while (host.downloadRescanRequested);
    } finally {
      host.downloadFileSync = undefined;
    }
  });
  return host.downloadFileSync;
}
export async function indexFeed(
  host: DownloadHost,
  show: Show,
  cached?: { url: string; articles: Article[] },
) {
  const sub = show.subscription,
    url = sub.feed;
  const matches: Releases = new Map();
  const active = () =>
    !host.disposed && show.subscription === sub && sub.feed === url;
  if (!url || !active()) return matches;
  const cache = (host.rssBindingFeedCache ??= new Map<string, Reading>());
  let read = cache.get(url);
  if (!read || Date.now() - read.at >= 60000) {
    const entry: Reading = {
      at: Date.now(),
      articles: Promise.resolve()
        .then(() => host.readFeed(url))
        .catch(() => {
          if (cache.get(url) === entry) cache.delete(url);
          return [];
        }),
    };
    if (cache.size >= 64 && !cache.has(url))
      cache.delete(cache.keys().next().value!);
    cache.set(url, entry);
    read = entry;
  }
  const rows =
    cached?.url === url && Array.isArray(cached.articles)
      ? cached.articles
      : [];
  const seen = new Set<string>();
  for (const article of [...rows, ...(await read.articles)]) {
    if (!active()) return new Map<string, Map<number, boolean>>();
    const id = C.releaseEpisode(show, article);
    if (!id) continue;
    const single = C.isSingleRelease(show, article.title, id);
    const source = article.url || article.torrentURL || article.link;
    if (typeof source === "string" && source) {
      const key = JSON.stringify([source, article.link, id, single]);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    for (const value of await host.rssReleaseHashes(article)) {
      const hash = value.toLowerCase();
      if (!hash || /^0+$/.test(hash)) continue;
      const episodes = matches.get(hash) ?? new Map<number, boolean>();
      episodes.set(id, single || episodes.get(id) === true);
      matches.set(hash, episodes);
    }
  }
  return active() ? matches : new Map<string, Map<number, boolean>>();
}
export function taskVideos(list: AniLinkData.TorrentFile[]) {
  const indexes = new Set<number>();
  for (const f of list) {
    if (
      !f ||
      !Number.isSafeInteger(f.index) ||
      f.index < 0 ||
      indexes.has(f.index) ||
      typeof f.name !== "string" ||
      !f.name ||
      /^(?:[\\/]|[A-Za-z]:)/.test(f.name) ||
      f.name.split(/[\\/]/).includes("..")
    )
      return;
    indexes.add(f.index);
  }
  return list.filter((f) => C.VIDEO.test(f.name));
}
export function knownCoordinates(
  show: Show,
  hash: string,
  videos: AniLinkData.TorrentFile[],
) {
  const records = show.torrentBindings as
    Record<string, { id: number; size?: number }> | undefined;
  return videos.every((file) => {
    const row = records?.[hash.toLowerCase() + ":" + file.index];
    return (
      !!row &&
      (!row.size || !file.size || row.size === file.size) &&
      show.episodes.some((e) => e.id === row.id)
    );
  });
}

type Task = AniLinkData.Torrent;
type Video = AniLinkData.TorrentFile;
type Media = AniLinkData.MediaFile;
declare function allFiles(show: Show): Media[];
declare function torrentTaskHashes(task: Task): string[];
declare function taskRelease(
  task: Task,
  releases: Releases,
): { rssEpisodeId: number; rssSingleEpisode: boolean } | undefined;
interface TaskHost {
  disposed?: boolean;
  state: AniLinkData.State;
  taskReceipt?(
    subject: number,
    hashes: string[],
  ): Promise<{ episode: number; single: boolean } | undefined>;
}
export function downloadGuard(host: TaskHost, shows = host.state.shows) {
  const { settings } = host.state;
  const { qbUrl, qbUser, qbPassword, remoteRoot, localRoot, downloadRoot } = settings;
  const sources = new Map(shows.map((show) => [
    show, { status: show.status, sub: show.subscription, feed: show.subscription?.feed, enabled: show.subscription?.enabled },
  ]));
  return (show: Show) => {
    const source = sources.get(show);
    return !host.disposed && host.state.settings === settings &&
      settings.qbUrl === qbUrl && settings.qbUser === qbUser &&
      settings.qbPassword === qbPassword && settings.remoteRoot === remoteRoot &&
      settings.localRoot === localRoot && settings.downloadRoot === downloadRoot &&
      !!source && host.state.shows.includes(show) &&
      show.status === source.status && show.subscription === source.sub &&
      show.subscription?.enabled === source.enabled &&
      show.subscription?.feed === source.feed;
  };
}
export function taskIndex(tasks: Task[]) {
  if (!Array.isArray(tasks)) return;
  const index = new Map<string, Task>();
  for (const task of tasks) {
    const hash = task?.hash;
    if (typeof hash !== "string" || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(hash) ||
        /^0+$/.test(hash) || index.has(hash.toLowerCase())) return;
    index.set(hash.toLowerCase(), task);
  }
  return index;
}
export function completedTask(current: Task | undefined, previous?: Task) {
  return !!current && (!previous || (current.category === previous.category &&
    current.save_path === previous.save_path && current.tags === previous.tags &&
    current.completion_on === previous.completion_on)) &&
    !/checking|moving|allocating/i.test(current.state || "") &&
    (current.progress === 1 || (current.state === "missingFiles" && (current.completion_on ?? 0) > 0));
}
export async function identifyDownload(
  host: TaskHost,
  show: Show,
  task: Task,
  videos: Video[],
  lookup: (url: string) => Promise<Releases>,
  stillActive: (show: Show) => boolean = () => true,
) {
  const sub = show.subscription,
    url = sub.feed;
  const current = () =>
    !host.disposed && stillActive(show) &&
    host.state.shows.includes(show) &&
    show.subscription === sub &&
    sub.feed === url;
  if (!current()) return;
  const tags = (task.tags || "").split(",").map((tag) => tag.trim());
  const hasEpisodeTag = tags.some((tag) =>
    /^AniLink-\d+-Episode-\d+$/.test(tag),
  );
  const boundIndexes = new Set(
    allFiles(show)
      .filter((file) => file.hash === task.hash && file.episodeId)
      .map((file) => file.index),
  );
  const identified = { ...task };
  const mapped = knownCoordinates(show, task.hash, videos);
  if (
    !mapped &&
    !hasEpisodeTag &&
    host.taskReceipt &&
    !(show.releaseBindings as Record<string, unknown> | undefined)?.[
      task.hash.toLowerCase()
    ]
  ) {
    const saved = await host.taskReceipt(show.id, torrentTaskHashes(task));
    if (!current()) return;
    if (saved && show.episodes.some((ep) => ep.id === saved.episode)) {
      identified.rssEpisodeId = saved.episode;
      identified.rssSingleEpisode = saved.single;
    }
  }
  if (
    !identified.rssEpisodeId &&
    !mapped &&
    show.subscription.feed &&
    videos.some((file) => !boundIndexes.has(file.index)) &&
    (!hasEpisodeTag ||
      (videos.length > 1 && !tags.includes(C.SINGLE_EPISODE_TASK_TAG)))
  ) {
    const requestedFeed = show.subscription.feed;
    const releases = await lookup(requestedFeed);
    if (!current()) return;
    const match = taskRelease(task, releases);
    if (match) Object.assign(identified, match);
  }
  if (!current()) return;
  if (identified.rssEpisodeId)
    C.rememberRelease(
      show,
      torrentTaskHashes(task),
      identified.rssEpisodeId,
      !!identified.rssSingleEpisode,
    );

  return identified;
}
export function verifiedTaskFiles(show: Show, videos: Video[], files: Media[]) {
  if (!videos.length || videos.length !== files.length) return false;
  const matched = new Map(files.map((f) => [f.index, f]));
  return videos.every((video) => {
    const f = matched.get(video.index);
    return (
      f &&
      f.progress === 1 &&
      f.localExists &&
      f.episodeId &&
      show.episodes.some((ep) => ep.id === f.episodeId && ep.files.includes(f))
    );
  });
}
