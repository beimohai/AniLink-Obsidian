type Show = AniLinkData.Show;
type Job = AniLinkData.Job;
type Fields = {
  status: number;
  rate: number;
  comment: string;
  private: boolean;
};
type Remote = Fields & { episodeStates?: Record<number, boolean> };
type Row = {
  subject_id: number;
  subject: AniLinkData.BangumiSubject;
  type: number;
  rate?: number;
  comment?: string;
  private?: boolean;
};
export interface SyncHost {
  state: AniLinkData.State;
  updateEpisodes(show: Show): Promise<unknown>;
  accountProgress?: string;
  disposed?: boolean;
  exitSyncRunning?: boolean;
  persist(): Promise<void>;
  redraw(quiet?: boolean): void;
  bgm(): {
    send(job: Job): Promise<unknown>;
    call(path: string): Promise<{ username: string }>;
    pages<T = Row>(path: string): Promise<T[]>;
  };
  sync(): Promise<void>;
}
type Rules = {
  queueJob(state: AniLinkData.State, job: Job): unknown;
  newShow(subject: AniLinkData.BangumiSubject, episodes: unknown[]): Show;
};
const fields = (s: Show): Fields => ({
  status: s.status,
  rate: s.rate || 0,
  comment: s.comment || "",
  private: !!s.private,
});
const payload = (s: Show) => ({
  type: s.status,
  rate: s.rate || 0,
  comment: s.comment || "",
  private: !!s.private,
});
const stopped = (host: SyncHost) => host.disposed && !host.exitSyncRunning;
function queueCollection(host: SyncHost, s: Show, rules: Rules) {
  rules.queueJob(host.state, {
    key: "collection:" + s.id,
    kind: "collection",
    showId: s.id,
    payload: payload(s),
  });
}
function accountTag(token: string) {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return "acct:" + (hash >>> 0).toString(16).padStart(8, "0");
}
function httpStatus(error: unknown) {
  const err = error as { status?: number; message?: string };
  if (typeof err?.status === "number") return err.status;
  const m = String(err?.message ?? error).match(/\b(401|403|429)\b/);
  return m ? Number(m[1]) : 0;
}
function retryAfterMs(error: unknown) {
  const err = error as { headers?: Record<string, string>; retryAfter?: number };
  if (typeof err?.retryAfter === "number" && err.retryAfter > 0)
    return Math.min(600000, err.retryAfter * 1000);
  const raw = err?.headers?.["retry-after"] || err?.headers?.["Retry-After"];
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return Math.min(600000, sec * 1000);
  return 60000;
}
export async function pushChanges(host: SyncHost, retry: (ms: number) => void) {
  const state = host.state as AniLinkData.State & {
    bgmAccountId?: string;
    bgmCooldownUntil?: number;
    bgmCooldowns?: Record<string, number>;
    bgmAccountSwitched?: boolean;
  };
  const token = state.settings.bgmToken;
  if (!token) return;
  const tokTag = accountTag(token);
  const cooldownMap = state.bgmCooldowns || {};
  const cooldown = Number(
    cooldownMap[state.bgmAccountId || tokTag] ??
      (!state.bgmCooldowns ? state.bgmCooldownUntil || 0 : 0),
  );
  if (cooldown > Date.now()) {
    if (!stopped(host)) retry(Math.max(1000, cooldown - Date.now()));
    return;
  }
  if (
    state.bgmAccountSwitched &&
    !state.bgmAccountId &&
    typeof host.bgm().call === "function"
  ) {
    try {
      const me = (await host.bgm().call("/v0/me")) as { username?: string };
      if (stopped(host) || state.settings.bgmToken !== token) return;
      if (!me?.username) throw Error("Bangumi 账号未确认");
      const verified = "bgm:" + me.username;
      state.bgmAccountId = verified;
      for (const j of state.queue as (Job & { account?: string })[]) {
        if (j.account === tokTag) j.account = verified;
      }
    } catch (e) {
      if (stopped(host) || state.settings.bgmToken !== token) return;
      const status = httpStatus(e);
      const wait = status === 429 ? retryAfterMs(e) : 60000;
      if (status === 429)
        state.bgmCooldowns = { ...cooldownMap, [tokTag]: Date.now() + wait };
      state.syncError = status === 401
        ? "Bangumi 授权已过期或 Token 无效 (401)，请重新登录"
        : status === 429 ? "Bangumi 账号验证限流 (429)，已延后重试" : "Bangumi 账号验证失败，已暂停推送";
      await host.persist();
      if (status !== 401 && !stopped(host) && state.settings.bgmToken === token) retry(wait);
      return;
    }
  }
  const currentAccount = state.bgmAccountId || tokTag;
  const accountCooldown = cooldownMap[currentAccount];
  if (accountCooldown > Date.now()) {
    retry(Math.max(1000, accountCooldown - Date.now()));
    return;
  }
  const isOwnedJob = (j: Job & { account?: string }) =>
    j.account === currentAccount ||
    j.account === tokTag ||
    (!j.account && !state.bgmAccountSwitched);
  const failed = new Set<number>();
  let authFailed = false;
  let rateLimited = false;
  let delay = Infinity;
  for (let pass = 0; pass < 5; pass++) {
    const jobs = state.queue.filter(
      (j) => !failed.has(j.showId) && isOwnedJob(j as Job & { account?: string }),
    );
    if (!jobs.length) break;
    for (const job of jobs) {
      if (
        stopped(host) ||
        state.settings.bgmToken !== token ||
        authFailed ||
        rateLimited
      )
        return;
      if (failed.has(job.showId) || !state.queue.includes(job)) continue;
      const version = job.revision;
      const subject = state.shows.find((s) => s.id === job.showId);
      const full = subject && job.kind === "collection" ? payload(subject) : {};
      const snapshot: Job = { ...job, payload: { ...full, ...job.payload } };
      const current = () =>
        state.queue.includes(job) && version === job.revision;
      try {
        await host.bgm().send(snapshot);
      } catch (e) {
        if (state.settings.bgmToken !== token || stopped(host)) return;
        if (!current()) continue;
        (job as Job & { account?: string }).account ||= currentAccount;
        const status = httpStatus(e);
        failed.add(job.showId);
        job.attempts = (job.attempts ?? 0) + 1;
        job.error =
          status === 401
            ? "Bangumi 授权已过期或 Token 无效 (401)，请重新登录"
            : status === 429
              ? "Bangumi 请求过于频繁 (429)，已暂停本轮推送并延后重试"
              : e instanceof Error
                ? e.message
                : String(e);
        state.syncError = job.error;
        if (status === 401) {
          authFailed = true;
          await host.persist();
          return;
        }
        if (status === 429) {
          rateLimited = true;
          const wait = retryAfterMs(e);
          state.bgmCooldowns = {
            ...(state.bgmCooldowns || {}),
            [currentAccount]: Date.now() + wait,
          };
          state.bgmCooldownUntil = Date.now() + wait;
          await host.persist();
          if (!stopped(host)) retry(wait);
          return;
        }
        const backoff = Math.min(
          300000,
          15000 * 2 ** Math.min(job.attempts - 1, 5),
        );
        delay = Math.min(delay, backoff);
        await host.persist();
        continue;
      }
      if (state.settings.bgmToken !== token || stopped(host)) return;
      if (current()) state.queue = state.queue.filter((j) => j !== job);
      const show = state.shows.find((s) => s.id === job.showId);
      if (show) {
        Object.assign(show, { lastSync: Date.now() });
        if (job.kind === "collection") {
          const base = {
            ...((show.syncBase as Partial<Fields>) || {}),
          } as Record<string, unknown>;
          for (const [key, value] of Object.entries(snapshot.payload))
            base[key === "type" ? "status" : key] = value;
          show.syncBase = base;
        }
      }
      state.lastPush = Date.now();
      state.syncError =
        state.queue.find(
          (j) => j.error && isOwnedJob(j as Job & { account?: string }),
        )?.error || "";
      await host.persist();
    }
  }
  const remaining = state.queue.some((j) =>
    isOwnedJob(j as Job & { account?: string }),
  );
  if (remaining && !stopped(host) && !authFailed)
    retry(Number.isFinite(delay) ? delay : 1000);
}
export async function pullChanges(host: SyncHost, rules: Rules, full = false) {
  const { state } = host;
  const token = state.settings.bgmToken;
  if (!token) throw Error("请先填写 Bangumi Token");
  const policy = state.settings.bgmConflictPolicy;
  if (full || policy !== "remote") await host.sync();
  if (stopped(host) || state.settings.bgmToken !== token) return 0;
  const revisions = new Map(
    state.shows.map((s) => [
      s.id,
      JSON.stringify([s.localRevision, fields(s)]),
    ]),
  );
  const bgm = host.bgm();
  const me = await bgm.call("/v0/me");
  if (stopped(host) || state.settings.bgmToken !== token) return 0;
  if (me?.username) {
    (state as AniLinkData.State & { bgmAccountId?: string }).bgmAccountId =
      "bgm:" + me.username;
  }
  const rows = await bgm.pages(
    "/v0/users/" +
      encodeURIComponent(me.username) +
      "/collections?subject_type=2",
  );
  if (stopped(host) || token !== state.settings.bgmToken) return 0;
  const unique = new Set<number>();
  for (const row of rows) {
    const id = Number(row?.subject_id);
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !Number.isInteger(row.type) ||
      row.type < 1 ||
      row.type > 5 ||
      unique.has(id)
    )
      throw Error("Bangumi 收藏列表不完整或重复，请重新同步");
    unique.add(id);
  }
  const hidden = new Set(state.hiddenShows);
  const byId = new Map(state.shows.map((s) => [s.id, s]));
  if (full) {
    const pending = (id: number) =>
      state.queue.some((job) => job.showId === id);
    const unchanged = (s: Show) =>
      !pending(s.id) &&
      revisions.get(s.id) === JSON.stringify([s.localRevision, fields(s)]);
    const cancelled = () => stopped(host) || token !== state.settings.bgmToken;
    const ids = new Set(rows.map((r) => Number(r.subject_id)));
    let done = 0,
      errors = 0;
    for (let start = 0; start < rows.length; start += 4) {
      if (cancelled()) return done;
      await Promise.all(
        rows.slice(start, start + 4).map(async (row) => {
          const id = Number(row.subject_id);
          if (
            !Number.isSafeInteger(id) ||
            id <= 0 ||
            hidden.has(id) ||
            pending(id)
          )
            return;
          let s = byId.get(id);
          if (!s) {
            if (revisions.has(id)) return;
            s = rules.newShow({ ...row.subject, id }, []);
            state.shows.push(s);
            byId.set(id, s);
            revisions.set(id, JSON.stringify([s.localRevision, fields(s)]));
          }
          if (!unchanged(s)) return;
          const before = s.episodes
            .map((e) => [e.id, e.watched].join(":"))
            .join(",");
          let watched: Map<number, boolean> | undefined;
          try {
            if (!s.progressAt || Date.now() - s.progressAt > 300000) {
              const list = await bgm.pages<{
                episode: { id: number };
                type: number;
              }>("/v0/users/-/collections/" + id + "/episodes");
              watched = new Map(list.map((r) => [r.episode.id, r.type === 2]));
            }
            if (!s.episodes.length && !cancelled() && unchanged(s))
              await host.updateEpisodes(s);
          } catch {
            errors++;
          }
          if (cancelled() || !state.shows.includes(s) || !unchanged(s)) return;
          const remote = {
            status: row.type,
            rate: row.rate || 0,
            comment: row.comment || "",
            private: !!row.private,
          };
          Object.assign(s, remote, {
            syncBase: remote,
            lastSync: Date.now(),
            remoteMissing: false,
            remoteConflict: null,
          });
          if (
            watched &&
            (!before ||
              before ===
                s.episodes.map((e) => [e.id, e.watched].join(":")).join(","))
          ) {
            for (const ep of s.episodes)
              if (watched.has(ep.id)) ep.watched = watched.get(ep.id)!;
            s.progressAt = Date.now();
          }
          done++;
        }),
      );
      host.accountProgress =
        "同步 " + Math.min(start + 4, rows.length) + " / " + rows.length;
      host.redraw();
    }
    if (cancelled()) return done;
    for (const s of state.shows)
      if (!ids.has(s.id) && s.lastSync && unchanged(s)) {
        s.status = 0;
        s.remoteMissing = true;
      }
    state.lastAccountSync = Date.now();
    state.accountSyncError = errors ? errors + " 部分集暂未更新" : "";
    await host.persist();
    return done;
  }
  let added = 0;
  for (const row of rows) {
    const id = Number(row.subject_id);
    if (!Number.isSafeInteger(id) || id <= 0 || hidden.has(id)) continue;
    const s = byId.get(id);
    const remote = {
      status: row.type,
      rate: row.rate || 0,
      comment: row.comment || "",
      private: !!row.private,
    };
    if (!s) {
      if (revisions.has(id)) continue;
      const created = rules.newShow({ ...row.subject, id }, []);
      Object.assign(created, remote, {
        syncBase: remote,
        lastSync: Date.now(),
      });
      state.shows.push(created);
      byId.set(id, created);
      added++;
    } else if (
      revisions.get(id) !== JSON.stringify([s.localRevision, fields(s)])
    ) {
      // A local edit made during the fetch wins over the stale response.
      continue;
    } else if (JSON.stringify(fields(s)) === JSON.stringify(remote)) {
      s.syncBase = remote;
      s.remoteConflict = null;
    } else if (policy === "remote") {
      Object.assign(s, remote, { syncBase: remote, remoteConflict: null });
      state.queue = state.queue.filter(
        (j) => j.showId !== id || j.kind !== "collection",
      );
    } else if (policy === "local") {
      if (!state.queue.some((j) => j.showId === id && j.kind === "collection"))
        queueCollection(host, s, rules);
      s.remoteConflict = null;
    } else s.remoteConflict = remote;
  }
  state.lastAccountSync = Date.now();
  state.accountSyncError = "";
  await host.persist();
  host.redraw();
  return added;
}
export async function resolveChanges(
  host: SyncHost,
  rules: Rules,
  s: Show,
  remote: boolean,
) {
  const conflict = s.remoteConflict as Remote | undefined;
  if (!conflict) return;
  const { episodeStates, ...collection } = conflict;
  if (remote) {
    Object.assign(s, collection, {
      syncBase: collection,
      localRevision: (s.localRevision ?? 0) + 1,
    });
    host.state.queue = host.state.queue.filter(
      (j) =>
        j.showId !== s.id ||
        (j.kind !== "collection" &&
          !(
            j.kind === "episode" &&
            episodeStates &&
            j.episodeId &&
            Object.hasOwn(episodeStates, j.episodeId)
          )),
    );
  } else queueCollection(host, s, rules);
  if (episodeStates)
    for (const ep of s.episodes) {
      if (!Object.hasOwn(episodeStates, ep.id)) continue;
      if (remote) ep.watched = episodeStates[ep.id];
      else
        rules.queueJob(host.state, {
          key: "episode:" + ep.id,
          kind: "episode",
          showId: s.id,
          episodeId: ep.id,
          payload: { type: ep.watched ? 2 : 0 },
        });
    }
  s.remoteConflict = null;
  await host.persist();
  await host.sync();
  host.redraw();
}
