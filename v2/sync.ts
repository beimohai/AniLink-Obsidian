import type { Show, Library } from "./domain";
export type Review = { rate: number; comment: string; private: boolean };
type Collection = Review & { type: number };
type Change =
  | { kind: "collection"; id: number; value: Collection }
  | { kind: "episode"; id: number; value: { type: 0 | 2 } };
export type Pending = {
  showId: number;
  change: Change;
  revision: number;
  error?: string;
};
export type Snapshot = {
  collection: Collection;
  episodes: Record<number, boolean>;
};
export type SyncState = {
  pending?: Record<string, Pending>;
  mirror?: Record<number, Snapshot>;
};
export const review = (show: Show): Review =>
  show.review ?? { rate: 0, comment: "", private: false };
export function queue(library: Library, show: Show, previous: EpisodeMap) {
  const pending = (library.pending ??= {});
  const put = (change: Change) => {
    const key = change.kind + ":" + change.id;
    pending[key] = {
      showId: show.id,
      change,
      revision: (pending[key]?.revision ?? 0) + 1,
    };
  };
  put({
    id: show.id,
    kind: "collection",
    value: { ...review(show), type: show.status },
  });
  for (const ep of show.episodes) {
    if (previous.get(ep.id) !== ep.watched)
      put({ id: ep.id, kind: "episode", value: { type: ep.watched ? 2 : 0 } });
  }
}
export type EpisodeMap = Map<number, boolean>;
export function progress(show: Show): EpisodeMap {
  return new Map(show.episodes.map((e) => [e.id, e.watched]));
}
export type Transport = (job: Pending) => Promise<void>;
export function sandbox(library: Library): Transport {
  return async ({ showId, change }) => {
    const mirror = (library.mirror ??= {});
    if (change.kind === "collection") {
      mirror[showId] = {
        collection: { ...change.value },
        episodes: mirror[showId]?.episodes ?? {},
      };
    } else {
      if (!mirror[showId]) throw Error("当前条目还未同步");
      mirror[showId].episodes[change.id] = change.value.type === 2;
    }
  };
}
export async function flush(library: Library, send: Transport) {
  const blocked = new Set<number>();
  const entries = Object.entries(library.pending ?? {}).sort(
    (a, b) =>
      Number(a[1].change.kind === "episode") -
      Number(b[1].change.kind === "episode"),
  );
  for (const [key, job] of entries) {
    if (library.pending?.[key] !== job || blocked.has(job.showId)) continue;
    try {
      await send(job);
      if (library.pending?.[key] === job) delete library.pending[key];
    } catch (e) {
      job.error = String(e);
      if (job.change.kind === "collection") blocked.add(job.showId);
    }
  }
}
export function restore(library: Library, show: Show) {
  if (Object.values(library.pending ?? {}).some((j) => j.showId === show.id))
    throw Error("请先处理未同步修改");
  const copy = library.mirror?.[show.id];
  if (!copy) throw Error("尚无测试记录");
  const { type, ...review } = copy.collection;
  show.status = type;
  if ([2, 4, 5].includes(type)) show.subscribed = false;
  show.review = { ...review };
  for (const ep of show.episodes)
    if (ep.id in copy.episodes) ep.watched = copy.episodes[ep.id];
}
