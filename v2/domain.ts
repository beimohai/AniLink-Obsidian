import { rssEpisodeId, rssTorrentHash } from "./shared";
import type { SyncState, Review } from "./sync-types";
import type { Article, Engine, Job } from "./engine";
export type Episode = {
  id: number;
  sort: number;
  ep?: number;
  type: number;
  watched: boolean;
};
export type Show = {
  id: number;
  title: string;
  episodes: Episode[];
  status: number;
  total: number;
  subscribed: boolean;
  review?: Review;
};
export type Settings = {
  showOriginalName: boolean;
  cardDensity: string;
  shelfColumns: string;
  dateFormat: string;
};
export type Library = SyncState & { settings: Settings; shows: Show[] };
export function mark(show: Show, ep: Episode) {
  if (!show.episodes.includes(ep)) throw Error("分集不属于当前番剧");
  for (const item of show.episodes)
    if (
      item === ep ||
      (ep.type === 0 && item.type === 0 && item.sort <= ep.sort)
    )
      item.watched = true;
  const normal = show.episodes.filter((item) => item.type === 0);
  if (
    ep.type === 0 &&
    normal.length >= Math.max(1, show.total) &&
    normal.every((item) => item.watched)
  ) {
    show.status = 2;
    show.subscribed = false;
  }
}
export function intent(show: Show, row: Article): Omit<Job, "index"> | null {
  if (!show.subscribed || ![1, 3].includes(show.status)) return null;
  const id = rssEpisodeId(show, row);
  const ep = show.episodes.find((x) => x.id === id && !x.watched);
  const hash = rssTorrentHash(row.url);
  return ep && hash?.length === 40
    ? { episode: ep.id, hash: hash.toLowerCase() }
    : null;
}
export async function ingest(engine: Engine, show: Show, xml: string) {
  const rows = await engine.call("xml", { xml });
  let queued = 0;
  for (const row of rows) {
    if (!("url" in row)) continue;
    const task = intent(show, row);
    if (task) queued += await engine.call("release", task);
  }
  return queued;
}

export function label(ep: Episode) {
  return ep.type === 1 ? "SP " + ep.sort : String(ep.ep || ep.sort);
}
export function undo(show: Show, ep: Episode) {
  if (!show.episodes.includes(ep)) throw Error("未知分集");
  ep.watched = false;
  if (show.status === 2 && ep.type === 0) show.status = 3;
}
