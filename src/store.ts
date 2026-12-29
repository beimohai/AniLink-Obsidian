import type { Engine } from "./engine";
type RowMap = Map<string, string>;
export type VaultDocument = {
  version: 3;
  storage: "vault";
  state: AniLinkData.State;
  records: Record<string, unknown>;
};
function ids(items: { id: number }[]) {
  const order = items.map((item) => item.id);
  if (
    order.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
    new Set(order).size !== order.length
  )
    throw Error("书架 ID 缺失或重复，已停止写入");
  return order;
}
// Revisions are mutable. Check all three fields and serialize nested values afresh.
const revisions = new WeakMap<
  object,
  { n: number; device: string; value: unknown; encoded: string }
>();
function encodeRevision(input: unknown) {
  if (!input || typeof input !== "object") return JSON.stringify(input);
  const { n, device, value } = input as {
    n: number;
    device: string;
    value: unknown;
  };
  if (
    typeof n !== "number" ||
    typeof device !== "string" ||
    typeof value === "object" ||
    Object.keys(input).length !== 3 ||
    !Object.hasOwn(input, "value")
  )
    return JSON.stringify(input);
  const known = revisions.get(input);
  if (
    known &&
    known.n === n &&
    known.device === device &&
    known.value === value
  )
    return known.encoded;
  const encoded = JSON.stringify(input);
  revisions.set(input, { n, device, value, encoded });
  return encoded;
}
const episodesCache = new WeakMap<
  AniLinkData.Episode,
  {
    id: number;
    watched: boolean;
    skipBackfill: unknown;
    filesLen: number;
    danmakuRef: unknown;
    title: unknown;
    airdate: unknown;
    encoded: string;
  }
>();
function encodeEpisode(ep: AniLinkData.Episode) {
  const filesLen = Array.isArray(ep.files) ? ep.files.length : -1;
  const cached = episodesCache.get(ep);
  if (
    cached &&
    cached.id === ep.id &&
    cached.watched === !!ep.watched &&
    cached.skipBackfill === ep.skipBackfill &&
    cached.filesLen === filesLen &&
    cached.danmakuRef === ep.danmaku &&
    cached.title === ep.title &&
    cached.airdate === ep.airdate &&
    filesLen === 0
  )
    return cached.encoded;
  const encoded = JSON.stringify(ep);
  if (filesLen === 0) {
    episodesCache.set(ep, {
      id: ep.id,
      watched: !!ep.watched,
      skipBackfill: ep.skipBackfill,
      filesLen,
      danmakuRef: ep.danmaku,
      title: ep.title,
      airdate: ep.airdate,
      encoded,
    });
  }
  return encoded;
}
function encode(doc: VaultDocument) {
  const rows: RowMap = new Map();
  const { shows, queue, ...rest } = doc.state;
  const jobs = queue.map((j) => j.key);
  if (
    jobs.some((k) => typeof k !== "string" || !k) ||
    new Set(jobs).size !== jobs.length
  )
    throw Error("同步队列标识异常");
  rows.set("jobs", JSON.stringify(jobs));
  for (const job of queue) rows.set("job:" + job.key, JSON.stringify(job));
  rows.set("order", JSON.stringify(ids(shows)));
  for (const [key, value] of Object.entries(rest))
    rows.set("state:" + key, JSON.stringify(value));
  for (const { episodes, ...show } of shows) {
    rows.set("show:" + show.id, JSON.stringify(show));
    rows.set("order:" + show.id, JSON.stringify(ids(episodes)));
    for (const ep of episodes)
      rows.set("ep:" + show.id + ":" + ep.id, encodeEpisode(ep));
  }
  for (const [key, value] of Object.entries(doc.records))
    rows.set("sync:" + key, encodeRevision(value));
  return rows;
}
function decode(rows: RowMap): VaultDocument {
  const get = (key: string) => JSON.parse(rows.get(key) ?? "");
  const order: number[] = get("order");
  const fields = (prefix: string) =>
    Object.fromEntries(
      Array.from(rows)
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => [k.slice(prefix.length), JSON.parse(v)]),
    );
  const shows = order.map((id) => {
    const show = get("show:" + id);
    const episodes = get("order:" + id).map((eid: number) => {
      const ep = get("ep:" + id + ":" + eid);
      if (ep.id !== eid) throw Error("分集索引不一致");
      return ep;
    });
    if (show.id !== id) throw Error("番剧索引不一致");
    return { ...show, episodes };
  });
  const queue = get("jobs").map((key: string) => {
    const job = get("job:" + key);
    if (job.key !== key) throw Error("队列索引不一致");
    return job;
  });
  const state = { ...fields("state:"), shows, queue } as AniLinkData.State;
  if (!Array.isArray(state.queue) || !state.settings)
    throw Error("书架设置或队列缺失");
  const doc: VaultDocument = {
    storage: "vault",
    version: 3,
    state,
    records: fields("sync:"),
  };
  const verify = encode(doc);
  if (verify.size !== rows.size) throw Error("书架包含未识别记录，停止迁移");
  return doc;
}
export class ShelfStore {
  private revision = -1;
  private rows: RowMap = new Map();
  private uncertain?: { revision: number; rows: RowMap };
  constructor(private engine: Engine) {}
  async open() {
    const snapshot = await this.engine.call("shelfRead", {});
    const rows = new Map(snapshot.rows);
    if (!snapshot.revision && rows.size) throw Error("异常的初始书架");
    const result = snapshot.revision ? decode(rows) : undefined;
    this.rows = rows;
    this.revision = snapshot.revision;
    return result;
  }
  async commit(doc: VaultDocument) {
    if (this.revision < 0) throw Error("未打开书架");
    if (this.uncertain) {
      const actual = await this.engine.call("shelfRead", {});
      const wanted = this.uncertain;
      if (actual.revision !== this.revision) {
        if (
          actual.revision !== wanted.revision ||
          actual.rows.length !== wanted.rows.size ||
          actual.rows.some(([k, v]) => wanted.rows.get(k) !== v)
        )
          throw Error("书架已被其他进程修改，请重新加载");
        this.revision = actual.revision;
        this.rows = wanted.rows;
      }
      this.uncertain = undefined;
    }
    const rows = encode(doc);
    const patch: [string, string | null][] = [];
    for (const [k, v] of rows) if (this.rows.get(k) !== v) patch.push([k, v]);
    for (const k of this.rows.keys()) if (!rows.has(k)) patch.push([k, null]);
    if (!patch.length) return 0;
    this.uncertain = { revision: this.revision + 1, rows };
    const result = await this.engine.call("shelfCommit", {
      revision: this.revision,
      count: rows.size,
      patch,
    });
    if (
      result.changed !== patch.length ||
      result.revision !== this.revision + 1
    )
      throw Error("书架提交校验失败");
    if (!this.revision) {
      const stored = await this.engine.call("shelfRead", {});
      if (
        stored.revision !== result.revision ||
        stored.rows.length !== rows.size ||
        stored.rows.some(([k, v]) => rows.get(k) !== v)
      )
        throw Error("首次导入校验失败");
    }
    this.revision = result.revision;
    this.rows = rows;
    this.uncertain = undefined;
    return result.changed;
  }
}
