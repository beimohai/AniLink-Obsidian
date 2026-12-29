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

type SubjectKey = { id: number };
type History = {
  torrentBindings?: Record<
    string,
    { id: number; size: number; manual: boolean; identity?: string }
  >;
  releaseBindings?: Record<string, { id: number | null; single?: boolean }>;
};
export function feedPath(show: SubjectKey) {
  return `AniLink-${show.id}`;
}
export function ruleName(show: SubjectKey) {
  return `AniLink-${show.id}`;
}
export function episodeRanges(values: number[]) {
  const numbers = [...new Set(values)].sort((a, b) => a - b);
  const ranges = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i];
    let last = first;
    while (i + 1 < numbers.length && numbers[i + 1] === last + 1)
      last = numbers[++i];
    ranges.push(first === last ? String(first) : first + "-" + last);
  }
  return ranges.join("、");
}
export function episodeDownloadTag(showId: number, episodeId: number) {
  return `AniLink-${showId}-Episode-${episodeId}`;
}
export function accountTag(token?: string) {
  const raw = String(token || "");
  if (!raw) return "";
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return "acct:" + (hash >>> 0).toString(16).padStart(8, "0");
}
export function queueJob(
  state: Pick<AniLinkData.State, "queue"> & {
    bgmAccountId?: string;
    settings?: Partial<AniLinkData.Settings>;
  },
  job: AniLinkData.Job & { account?: string },
) {
  const account =
    job.account ||
    state.bgmAccountId ||
    accountTag(state.settings?.bgmToken) ||
    "";
  const found = state.queue.find(
    (x) =>
      x.key === job.key &&
      ((x as AniLinkData.Job & { account?: string }).account || "") === account,
  ) as (AniLinkData.Job & { account?: string }) | undefined;
  if (found) {
    found.payload = { ...found.payload, ...job.payload };
    found.error = "";
    found.attempts = 0;
    found.updated = Date.now();
    found.revision = (found.revision || 0) + 1;
    if (account) found.account = account;
    return found;
  }
  const item = {
    ...job,
    ...(account ? { account } : {}),
    attempts: 0,
    error: "",
    updated: Date.now(),
    revision: 1,
  };
  state.queue.push(item);
  return item;
}
export function rssTorrentHash(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "magnet:") {
      let v2;
      for (const topic of url.searchParams.getAll("xt")) {
        const hash = topic.match(
          /^urn:btih:([a-f0-9]{40}|[a-z2-7]{32})$/i,
        )?.[1];
        if (hash?.length === 40) return hash.toLowerCase();
        if (hash) {
          const bits = [...hash.toUpperCase()]
            .map((char) =>
              "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
                .indexOf(char)
                .toString(2)
                .padStart(5, "0"),
            )
            .join("");
          return bits
            .match(/.{8}/g)!
            .map((byte) => parseInt(byte, 2).toString(16).padStart(2, "0"))
            .join("");
        }
        v2 ||= topic.match(/^urn:btmh:1220([a-f0-9]{64})$/i)?.[1].toLowerCase();
      }
      return v2;
    }
    // Mikan permalinks and enclosure paths expose the v1 info hash.
    if (
      ["https:", "http:"].includes(url.protocol) &&
      ["mikanani.me", "mikanime.tv"].includes(url.hostname)
    )
      return (url.pathname.match(
        /^\/Download\/\d{8}\/([a-f0-9]{40})\.torrent$/i,
      ) ||
        url.pathname.match(
          /^\/Home\/Episode\/([a-f0-9]{40})\/?$/i,
        ))?.[1].toLowerCase();
    return undefined;
  } catch {
    return undefined;
  }
}
export function rssEpisodeId(
  show: { episodes: SubjectKey[] },
  article: { link?: string; id?: string; bangumiEpisodeId?: string | number },
) {
  const ids = new Set<number>();
  const explicit = String(article.bangumiEpisodeId ?? "");
  if (/^[1-9]\d*$/.test(explicit)) ids.add(Number(explicit));
  for (const value of [article.link, article.id]) {
    try {
      const url = new URL(String(value));
      if (
        !["http:", "https:"].includes(url.protocol) ||
        !["bgm.tv", "bangumi.tv", "chii.in"].includes(url.hostname)
      )
        continue;
      const id = url.pathname.match(/^\/ep\/([1-9]\d*)\/?$/)?.[1];
      if (id) ids.add(Number(id));
    } catch {
      continue;
    }
  }
  if (!ids.size) return undefined;
  if (ids.size !== 1) return null;
  const id = [...ids][0];
  return show.episodes.some((episode) => episode.id === id) ? id : null;
}
export function rememberMedia(
  show: History,
  file: { hash: string; index: number; size?: number; localIdentity?: string },
  id: number,
  manual = false,
) {
  if (
    !id ||
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(file.hash || "") ||
    !Number.isInteger(file.index) ||
    file.index < 0
  )
    return;
  const history = (show.torrentBindings ??= {} as NonNullable<
    History["torrentBindings"]
  >);
  const key = file.hash.toLowerCase() + ":" + file.index;
  if (history[key]?.manual && !manual) {
    if (history[key].id === id && file.localIdentity)
      history[key].identity = file.localIdentity;
    return;
  }
  history[key] = {
    id,
    size: file.size || 0,
    manual,
    identity: file.localIdentity || history[key]?.identity,
  };
}
export function rememberRelease(
  show: History,
  hashes: string[],
  id: number,
  single: boolean,
) {
  for (const hash of hashes) {
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(hash)) continue;
    const key = hash.toLowerCase();
    const history = (show.releaseBindings ??= {} as NonNullable<
      History["releaseBindings"]
    >);
    const old = history[key];
    history[key] = old && old.id !== id ? { id: null } : { id, single };
  }
}
export function localMediaIdentity(stat: {
  dev: number;
  ino: number;
  birthtimeMs: number;
  mtimeMs: number;
  size: number;
}) {
  return stat?.ino && stat.birthtimeMs
    ? `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.size}:${stat.mtimeMs}`
    : "";
}

export function reconcileQueue(state: AniLinkData.State) {
  const shows = new Map(state.shows.map((s) => [s.id, s]));
  for (const job of state.queue) {
    const s = shows.get(job.showId);
    if (!s) continue;
    let current: AniLinkData.Job["payload"];
    if (job.kind === "collection")
      current = {
        type: s.status,
        rate: s.rate,
        comment: s.comment,
        private: s.private,
      };
    else if (job.kind === "episode") {
      const ep = s.episodes.find((e) => e.id === job.episodeId);
      if (!ep) continue;
      current = { type: ep.watched ? 2 : 0 };
    } else continue;
    const changed = Object.entries(current).filter(
      ([key, value]) =>
        job.payload &&
        Object.hasOwn(job.payload, key) &&
        value !== job.payload[key],
    );
    if (changed.length)
      queueJob(state, { ...job, payload: Object.fromEntries(changed) });
  }
}
export function applyMobileProgress(
  state: AniLinkData.State,
  show: AniLinkData.Show,
  entries: { episode?: { id: number }; type: number }[],
) {
  const pending = new Set(
    state.queue.filter((j) => j.kind === "episode").map((j) => j.episodeId),
  );
  const episodes = new Map(show.episodes.map((e) => [e.id, e]));
  for (const row of entries) {
    const ep = row?.episode && episodes.get(row.episode.id);
    if (ep && !pending.has(ep.id) && Number.isInteger(row.type))
      ep.watched = row.type === 2;
  }
  show.progressAt = Date.now();
}
export function playerLaunch(
  exe: string,
  platform: string,
  video: string,
  extras: string[],
) {
  const files = [video, ...new Set(extras.filter((v) => v && v !== video))];
  if (
    files.some((v) => v.includes("\0") || (files.length > 1 && v.includes("|")))
  )
    throw Error("无效播放路径");
  const arg =
    files.length > 1 ? "ddplay:" + encodeURIComponent(files.join("|")) : video;
  const mac = platform === "darwin" && /\.app$/i.test(exe);
  return { command: mac ? "open" : exe, args: mac ? ["-a", exe, arg] : [arg] };
}
export function groupUpdate(
  rows: { date?: string; title: string }[] | null,
  single: boolean,
  resolve: (row: { title: string }) => AniLinkData.Episode | undefined | null,
) {
  const kinds = new Set<string>();
  let number = 0,
    date = Infinity;
  for (const row of rows || []) {
    const e = resolve(row);
    if (!e || (!single && e.type !== 0)) continue;
    if (single) kinds.add(e.type === 0 ? "正片" : "SP");
    const n = single ? 1 : e.ep || e.sort;
    const published = Date.parse(row.date || "");
    if (n > number) {
      number = n;
      date = Infinity;
    }
    if (n === number && Number.isFinite(published))
      date =
        single && Number.isFinite(date)
          ? Math.max(date, published)
          : Math.min(date, published);
  }
  return { number, date, label: [...kinds].sort().reverse().join("+") };
}
export function compareGroups(
  a: { number: number; date: number },
  b: { number: number; date: number },
) {
  return b.number - a.number || (a.date === b.date ? 0 : a.date - b.date);
}
