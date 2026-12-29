import type { Engine } from "./engine";
import { rssTorrentHash } from "./shared";
type Release = {
  bangumiId: number;
  subtitleGroupId: number;
  hash: string;
  title: string;
  torrentUrl: string;
  publishedAt: string;
  size: string;
};
export type Page = {
  items?: Release[];
  hasMore?: boolean;
  page?: number;
  id?: number;
  bangumiUrl?: string;
  subtitleGroups?: { id: number; name: string }[];
};
type Row = AniLinkData.Article;
export function feedKey(url: string) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  if (u.origin !== "https://mikanani.me" || u.username || u.password) return;
  const params = u.searchParams;
  if (u.pathname === "/RSS/Bangumi" && [...params.keys()].length === 2) {
    const subject = Number(params.get("bangumiId")),
      group = Number(params.get("subgroupid"));
    if ([subject, group].every((n) => Number.isSafeInteger(n) && n > 0))
      return { subject, group, path: "bangumi/" + subject + "/episodes" };
  }
  if (
    u.pathname === "/RSS/Search" &&
    [...params.keys()].length === 1 &&
    params.get("searchstr")
  )
    return {
      subject: 0,
      group: 0,
      path: "search?q=" + encodeURIComponent(params.get("searchstr")!),
    };
  return undefined;
}
export function convert(
  page: Page,
  key: NonNullable<ReturnType<typeof feedKey>>,
) {
  const rows: Row[] = [];
  for (const item of page.items || []) {
    if (
      key.subject &&
      (item.bangumiId !== key.subject || item.subtitleGroupId !== key.group)
    )
      continue;
    if (
      !item.title ||
      !item.torrentUrl ||
      !/^[a-f0-9]{40}$/i.test(item.hash) ||
      /^0+$/.test(item.hash)
    )
      continue;
    const hash = item.hash.toLowerCase(),
      url = item.torrentUrl.replace(/^http:/, "https:");
    if (
      !/^https:\/\/mikanani\.me\/Download\/\d{8}\/[a-f0-9]{40}\.torrent$/i.test(
        url,
      ) ||
      rssTorrentHash(url) !== hash
    )
      continue;
    rows.push({
      title: item.title,
      date: item.publishedAt,
      id: hash,
      hash,
      url,
      size: item.size,
      link: "https://mikanani.me/Home/Episode/" + hash,
    });
  }
  return rows;
}
export async function resources(
  url: string,
  engine: Engine,
  get: (path: string) => Promise<Page>,
  rss: () => Promise<Row[]>,
) {
  const key = feedKey(url);
  if (!key) return rss();
  const rows = new Map<string, Row>();
  const add = (entries: Row[]) => {
    for (const item of entries) {
      const id =
        rssTorrentHash(String(item.url || item.link || "")) ||
        String(item.url || item.title);
      if (!rows.has(id)) rows.set(id, item);
    }
  };
  let failed = false;
  try {
    for (let page = 1; page <= 100; page++) {
      const endpoint =
        key.path +
        (page === 1 ? "" : (key.subject ? "?" : "&") + "page=" + page);
      let data: Page;
      try {
        data = await get(endpoint);
      } catch {
        await new Promise((r) => setTimeout(r, 200));
        data = await get(endpoint);
      }
      if (!data.items || (page > 1 && data.page !== page))
        throw Error("蜜柑分页异常");
      const before = rows.size;
      add(convert(data, key));
      if (!data.hasMore || (page > 1 && before === rows.size && !key.subject))
        break;
    }
  } catch {
    failed = true;
  }
  if (failed || !rows.size || !key.subject) {
    try {
      add(await rss());
    } catch (error) {
      if (key.subject)
        add(
          convert(
            await engine.call("mikan", {
              subject: key.subject,
              group: key.group,
            }),
            key,
          ),
        );
      if (!rows.size) throw error;
    }
  }
  return [...rows.values()].sort(
    (a, b) => Date.parse(String(b.date)) - Date.parse(String(a.date)),
  );
}
export function upgrade(
  show: AniLinkData.Show,
  sub: AniLinkData.Subscription,
  groups: { name: string; feed: string; searchOnly?: boolean }[],
) {
  if (
    show.subscription !== sub ||
    !sub.enabled ||
    feedKey(sub.feed)?.path.startsWith("search?") !== true ||
    !sub.sourceGroup
  )
    return false;
  const matches = groups.filter(
    (g) =>
      !g.searchOnly && g.name === sub.sourceGroup && feedKey(g.feed)?.subject,
  );
  if (matches.length !== 1) return false;
  show.subscription = {
    ...sub,
    feed: matches[0].feed,
    verifiedSubject: show.id,
  };
  return true;
}

// Only infer future release titles when independent episode IDs support the same exact template.
export function followPlan(
  show: AniLinkData.Show,
  rows: Row[],
  resolve: (title: string) => number | undefined,
  accept: (title: string) => boolean,
) {
  const sub = show.subscription;
  const patterns = new Map<
    string,
    { prefix: string; suffix: string; width: number; ids: Set<number> }
  >();
  const entries = new Map<string, number>();
  const number = (ep: AniLinkData.Episode) =>
    sub.numbering === "absolute" ? ep.sort : ep.ep || ep.sort;
  const episodes = new Map(
    show.episodes.filter((ep) => ep.type === 0).map((ep) => [ep.id, ep]),
  );
  if (!sub.enabled || sub.addPaused || sub.singleTitles?.length) return [];
  const eligible = (ep: AniLinkData.Episode) => {
    const n = number(ep);
    return (
      Number.isInteger(n) &&
      n >= Number(sub.start || 1) &&
      n <= Number(sub.end || 999)
    );
  };
  for (const row of rows) {
    const title = row.title,
      id = resolve(title),
      ep = id ? episodes.get(id) : undefined;
    if (
      !ep ||
      !accept(title) ||
      !eligible(ep) ||
      /合集|全集|\d\s*[~～]\s*\d/u.test(title)
    )
      continue;
    entries.set(title, ep.id);
    const tokens = [
      ...title.matchAll(/(?:\[| - )(\d{1,3})(?=\]|\s|$)/g),
    ].filter((m) => Number(m[1]) === number(ep));
    if (tokens.length !== 1) continue;
    const m = tokens[0],
      end = m.index! + m[0].length,
      prefix = title.slice(0, end - m[1].length),
      suffix = title.slice(end),
      width = m[1].startsWith("0") ? m[1].length : 1;
    const key = JSON.stringify([prefix, suffix, width]);
    const template = patterns.get(key) ?? {
      prefix,
      suffix,
      width,
      ids: new Set<number>(),
    };
    template.ids.add(ep.id);
    patterns.set(key, template);
  }
  for (const { prefix, suffix, width, ids } of patterns.values()) {
    if (ids.size < 2) continue;
    for (const ep of episodes.values()) {
      if (!eligible(ep) || ep.watched || ep.skipBackfill || ep.files?.length)
        continue;
      const title = prefix + String(number(ep)).padStart(width, "0") + suffix;
      if (accept(title) && resolve(title) === ep.id) entries.set(title, ep.id);
    }
  }
  return [...entries].map(([title, episode]) => ({ title, episode }));
}

export function diagnoseFollowPlan(
  show: AniLinkData.Show,
  rows: Row[],
  resolve: (title: string) => number | undefined,
  accept: (title: string) => boolean,
) {
  const sub = show.subscription;
  if (!sub.enabled) return { ready: false, count: 0, reason: "订阅未启用" };
  if (sub.addPaused) return { ready: false, count: 0, reason: "已启用暂停添加，独立后台不会自动下载" };
  if (sub.singleTitles?.length)
    return { ready: false, count: 0, reason: "单集/单篇标题模式仅由桌面端处理" };
  const entries = followPlan(show, rows, resolve, accept);
  if (entries.length > 0)
    return { ready: true, count: entries.length, reason: `已建立 ${entries.length} 条可信分集计划` };
  return {
    ready: false,
    count: 0,
    reason: "缺少至少两集一致命名模板或可靠分集映射，请先在桌面端确认分集",
  };
}
