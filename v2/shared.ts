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
export function queueJob(
  state: Pick<AniLinkData.State, "queue">,
  job: AniLinkData.Job,
) {
  const found = state.queue.find((x) => x.key === job.key);
  if (found) {
    found.payload = { ...found.payload, ...job.payload };
    found.error = "";
    found.attempts = 0;
    found.updated = Date.now();
    found.revision = (found.revision || 0) + 1;
    return found;
  }
  const item = {
    ...job,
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
