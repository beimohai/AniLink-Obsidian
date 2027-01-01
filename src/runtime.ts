import {
  followPlan,
  diagnoseFollowPlan,
  resources,
  upgrade,
  feedKey,
} from "./mikan";
import { configureLogin, isLoginConfigured } from "./login";
import { ShelfStore, type VaultDocument } from "./store";
import { QueryCache, ShelfUpdates } from "./interface";
import { Lane } from "./scheduler";
import {
  type SyncHost,
  pushChanges,
  pullChanges,
  resolveChanges,
} from "./bangumi";
import { mediaOperation } from "./media";
import { createHash } from "node:crypto";
import {
  SettingsBrowser,
  SubjectView,
  webType,
  clearWebPartitionSession,
} from "./browser";
import { redactSecrets } from "./device";
import { settingsPage, subjectUrl } from "./navigation";
import Lab from "./main";
import { Plugin, Modal, FileSystemAdapter, requestUrl } from "obsidian";
import { join, relative, isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { access, lstat, mkdir, readFile, readdir } from "node:fs/promises";
import { bindingState, readBindings, mergeBindings } from "./bindings";
import {
  Engine,
  EngineInstallRequired,
  expectedEngineHash,
  installEngineFromRelease,
} from "./engine";
import { MacFFmpeg } from "./mac-ffmpeg";
import type { Library } from "./domain";

declare const ENGINE_HASH: string;
declare const ENGINE_HASHES: Record<string, string> | undefined;
declare const ANILINK_CHANNEL: string | undefined;
declare const ANILINK_PLUGIN_ID: string | undefined;
declare const ANILINK_VIEW_TYPE: string | undefined;
declare const ANILINK_CSS_PREFIX: string | undefined;
declare const ANILINK_APP_DIR: string | undefined;
const CHANNEL = typeof ANILINK_CHANNEL === "string" ? ANILINK_CHANNEL : "lab";
const PLUGIN_ID =
  typeof ANILINK_PLUGIN_ID === "string" ? ANILINK_PLUGIN_ID : "anilink-lab";
const CSS_PREFIX =
  typeof ANILINK_CSS_PREFIX === "string" ? ANILINK_CSS_PREFIX : "al2-";
const APP_DIR =
  typeof ANILINK_APP_DIR === "string" ? ANILINK_APP_DIR : "AniLinkLab";
const {
  Base,
  core,
}: {
  Base: typeof Plugin &
    (new (...args: ConstructorParameters<typeof Plugin>) => Runtime);
  core: {
    record(state: AniLinkData.State, message: string): void;
    resolveEpisode(show: Show, title: string): AniLinkData.Episode | undefined;
    previewMatch(
      title: string,
      sub: AniLinkData.Subscription,
      required: boolean,
    ): boolean;
    feedPath(show: Show): string;
    rssEpisodeId(show: Show, article: Article): number | null | undefined;
    queueJob(state: AniLinkData.State, job: AniLinkData.Job): unknown;
    defaults(): AniLinkData.State;
    newShow(
      subject: AniLinkData.BangumiSubject,
      episodes: unknown[],
    ): AniLinkData.Show;
    localMediaIdentity(info: import("node:fs").Stats): string;
  };
} = require("anilink:legacy");
type Show = AniLinkData.Show;
type Article = AniLinkData.Article;
type Candidate = { article: Article; key: string; ep: AniLinkData.Episode };
interface Runtime extends Plugin, SyncHost {
  detectPlayer(): Promise<string | null>;
  deviceLocalSettings?: Partial<AniLinkData.Settings>;
  importPolicy?: string;
  qb(): {
    install(s: Show, sub: AniLinkData.Subscription): Promise<unknown>;
    removeSubscription(s: Show): Promise<unknown>;
    setRule(s: Show): Promise<unknown>;
    call(endpoint: string, params: Record<string, string>, again?: boolean): Promise<unknown>;
  };
  findSources(
    show: Show,
    query: string,
  ): Promise<
    { groups: { name: string; feed: string; searchOnly?: boolean }[] }[]
  >;
  queueTaggedRssEpisodes(show: Show): Promise<void>;
  pullAccount(): Promise<number>;
  refresh(manual: boolean): Promise<void>;
  fetchFeed(url: string): Promise<Article[]>;
  downloadRelease(
    s: Show,
    article: Article,
    manual: boolean,
    episodeId?: number,
    expected?: AniLinkData.Subscription,
  ): Promise<string | undefined>;
  background(key: string, run: () => Promise<unknown>): Promise<unknown>;
  state: AniLinkData.State;
  openWebsite(value: string): Promise<void>;
  persist(): Promise<void>;
  disposed?: boolean;
  refreshMedia(): Promise<void>;
  redraw(quiet?: boolean): void;
  open(): Promise<void>;
  run(fn: () => Promise<void>): Promise<unknown>;
  calibrationDependencies(ffmpegReady?: boolean): Promise<{python:boolean; numpy:boolean; ffmpeg:boolean}>;
  installCalibrationFFmpeg(inspect: () => Promise<void>): Promise<unknown>;
  alignSourceAudio(
    source: string,
    target: string,
    opts?: { verifyEpisode?: boolean; ffmpeg?: string },
  ): Promise<unknown>;
}
type Meta = {
  name: string;
  cover: string;
  date: string;
  episodes: Record<string, { title: string; airdate: string }>;
};
const view =
  typeof ANILINK_VIEW_TYPE === "string"
    ? ANILINK_VIEW_TYPE
    : "anilink-lab-dashboard";

function migrate(
  previous: Library | undefined,
  metadata: Record<string, Meta>,
  dir: string,
) {
  const state = core.defaults();
  const old = previous?.settings;
  if (old)
    for (const k of [
      "cardDensity",
      "dateFormat",
      "showOriginalName",
      "shelfColumns",
    ] as const) {
      if (old[k] !== undefined) Object.assign(state.settings, { [k]: old[k] });
    }
  Object.assign(state.settings, {
    qbUrl: "http://127.0.0.1:49187",
    qbProfile: join(dir, "qb-profile"),
    downloadRoot: join(dir, "media"),
    libraryRoot: join(dir, "media"),
    cleanupMode: "none",
    bgmSyncExit: false,
    bgmSyncStartup: false,
    clearCompletedTasks: false,
    deleteTorrentWithFiles: false,
    downloaderOnStartup: false,
    autoRefresh: false,
    downloadMode: "off",
  });
  for (const item of previous?.shows ?? []) {
    const meta = metadata[item.id];
    const s = core.newShow(
      {
        id: item.id,
        name: meta?.name || item.title,
        name_cn: item.title,
        date: meta?.date,
        eps: item.total,
        images: { medium: meta?.cover },
      },
      item.episodes.map((e) => ({
        ...e,
        name_cn: meta?.episodes[e.id]?.title,
        airdate: meta?.episodes[e.id]?.airdate,
      })),
    );
    s.status = item.status;
    s.metadataAt = Date.now();
    Object.assign(s, item.review ?? {});
    for (const ep of s.episodes)
      ep.watched = item.episodes.some((e) => e.id === ep.id && e.watched);
    state.shows.push(s);
  }
  state.labV1 = previous;
  return state;
}

class Desktop extends (Base as new (
  ...args: ConstructorParameters<typeof Plugin>
) => Runtime) {
  readonly macFFmpeg = process.platform === "darwin" ? new MacFFmpeg(APP_DIR) : undefined;
  engine?: Engine;
  dir = "";
  private fileRevision = -1;
  private lastIndex = "";
  private checkAfter = 0;
  private rescanRequested = false;
  private pendingIndexSave = false;
  private joining?: Promise<void>;
  private primary?: ShelfStore;
  private idleShutdownTimer?: number;
  private downloaderIdleSince: number | null = null;
  private downloaderLastActivity = 0;
  declare private ownedQbProcess?: import("node:child_process").ChildProcess;
  declare private ownedQbClient?: ReturnType<Runtime["qb"]>;
  declare private downloaderStartedByAniLink?: boolean;
  private engineRoots?: {
    mediaRoot: string;
    mediaRootId: string;
    cacheRoot: string;
    cacheRootId: string;
    offline?: boolean;
  };
  private activeMediaRoot() {
    return this.engineRoots?.mediaRoot || join(this.dir, "media");
  }
  private activeCacheRoot() {
    return this.engineRoots?.cacheRoot || join(this.dir, "media-cache");
  }
  private ownsDownloader() {
    const child = this.ownedQbProcess;
    return !this.disposed && this.downloaderStartedByAniLink && !!child?.pid &&
      child.exitCode === null && child.signalCode === null &&
      this.qb() === this.ownedQbClient;
  }
  private isQbTaskActive(row: {
    state?: string;
    progress?: number;
    dlspeed?: number;
    amount_left?: number;
  }) {
    if (!row.state || Number(row.dlspeed ?? 0) > 0) return true;
    const state = String(row.state || "");
    if (
      /downloading|forceddl|metadl|queueddl|stalleddl|checking|moving|allocating|unknown/i.test(
        state,
      )
    )
      return true;
    if (
      (Number(row.progress ?? 0) < 1 || Number(row.amount_left ?? 0) > 0) &&
      !/missing|error|paused|stopped/i.test(state)
    )
      return true;
    return false;
  }
  noteDownloaderActivity() {
    this.downloaderIdleSince = null;
    this.downloaderLastActivity = Date.now();
  }
  private revokeDownloaderOwnership() {
    this.downloaderStartedByAniLink = false;
    this.ownedQbProcess = undefined;
    this.ownedQbClient = undefined;
    this.downloaderIdleSince = null;
    window.clearInterval(this.idleShutdownTimer);
    this.idleShutdownTimer = undefined;
  }
  async armIdleShutdown() {
    this.noteDownloaderActivity();
    const child = this.ownedQbProcess;
    const client = this.ownedQbClient;
    if (!client || !this.ownsDownloader() || Number(this.state.settings.idleMinutes ?? 5) <= 0) {
      this.revokeDownloaderOwnership();
      return;
    }
    if (this.idleShutdownTimer !== undefined) return;
    let polling = false;
    const poll = async () => {
      if (polling || child !== this.ownedQbProcess) return;
      if (!this.ownsDownloader() || Number(this.state.settings.idleMinutes ?? 5) <= 0) return this.revokeDownloaderOwnership();
      polling = true;
      try {
        const rows = await client.call("torrents/info", {});
        // A previous poll may finish after exit, unload, or a new launch.
        if (child !== this.ownedQbProcess) return;
        if (!this.ownsDownloader()) return this.revokeDownloaderOwnership();
        const minutes = Number(this.state.settings.idleMinutes ?? 5);
        if (!(minutes > 0) || !Array.isArray(rows) ||
            rows.some((row) => this.isQbTaskActive(row))) {
          this.downloaderIdleSince = null;
          return;
        }
        const now = Date.now();
        this.downloaderIdleSince ??= now;
        const since = Math.max(this.downloaderIdleSince, this.downloaderLastActivity);
        if (now - since >= Math.max(5, minutes) * 60000) {
          this.revokeDownloaderOwnership();
          // Do not retry a shutdown with a fresh session on a replacement instance.
          await client.call("app/shutdown", {}, false);
        }
      } catch {
        if (child === this.ownedQbProcess) this.revokeDownloaderOwnership();
      } finally {
        polling = false;
      }
    };
    this.idleShutdownTimer = window.setInterval(() => {
      void poll();
    }, 15000);
    (this.idleShutdownTimer as unknown as NodeJS.Timeout).unref?.();
  }
  async detectPlayer() {
    if (process.platform !== "darwin") return super.detectPlayer();
    const locations = ["/Applications", join(homedir(), "Applications"), "/System/Applications"];
    for (const name of ["AniXPlayer", "IINA", "VLC", "mpv", "DS Player", "QuickTime Player"]) {
      for (const dir of locations) {
        const app = join(dir, name + ".app");
        if (await access(join(app, "Contents", "Info.plist")).then(() => true, () => false))
          return app;
      }
    }
    return null;
  }
  async prepareMediaRoot() {
    const root = this.state.settings.downloadRoot;
    // Only the default may be created. A missing custom volume must stay offline.
    const created = root === join(homedir(), "Videos", "Anime")
      && await mkdir(root, { recursive: true });
    if (created || this.deviceLocalSettings?.downloadRoot !== root) {
      await this.persist();
      await this.rebindMediaRoot();
    }
  }
  async ensureDownloadFolder(folder: string) {
    const root = this.state.settings.downloadRoot;
    if (!root || (root === join(homedir(), "Videos", "Anime") && (folder === root || resolve(folder, "..") === root))) {
      await mkdir(folder, { recursive: true });
      return;
    }
    // Never recreate the mount point of an offline custom volume.
    if (!isAbsolute(root) || !await lstat(root).then((info) => info.isDirectory(), () => false))
      throw Error("自定义下载目录离线，已暂停下载");
    if (resolve(folder) === resolve(root)) return;
    await mkdir(folder).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST" || !(await lstat(folder)).isDirectory()) throw error;
    });
  }
  async rebindMediaRoot() {
    if (!this.engine) return;
    this.engineRoots = await this.engine.call("rebindRoot", {});
    this.fileRevision = -1;
  }
  isLoginSchedulerEnabled() {
    return isLoginConfigured(this.dir, CHANNEL);
  }
  async configureLoginScheduler(enabled: boolean, automatic = false) {
    if (automatic && !this.isLoginSchedulerEnabled()) return;
    const targetHash = expectedEngineHash(
      typeof ENGINE_HASHES === "object" && ENGINE_HASHES
        ? ENGINE_HASHES
        : ENGINE_HASH,
    );
    configureLogin(
      this.dir,
      this.state.settings,
      this.state.shows
        .filter((s) => s.subscription.enabled && s.subscription.feed)
        .map((s) => s.subscription.feed),
      targetHash,
      enabled,
      CHANNEL,
    );
  }
  async readPrimary() {
    if (!this.engine) throw Error("原生引擎不可用，已停止加载书架");
    this.primary = new ShelfStore(this.engine);
    return this.primary.open();
  }
  async writePrimary(doc: VaultDocument) {
    if (!this.primary) throw Error("书架数据库不可用");
    return this.primary.commit(doc);
  }
  async loadData() {
    const raw = await super.loadData();
    if (raw?.storage === "vault" || raw?.version) return raw;
    if (CHANNEL === "prod") {
      if (!raw) return core.defaults();
      if (Array.isArray(raw.shows) && raw.settings) return raw;
      throw Error("无法识别原插件数据，已停止加载");
    }
    if (raw && !Array.isArray(raw.shows)) throw Error("无法识别原测试数据");
    const meta = await readFile(join(this.dir, "metadata.json"), "utf8").catch(
      () => "{}",
    );
    return migrate(raw, JSON.parse(meta), this.dir);
  }
  readonly incrementalProgress = true;
  readonly queries = new QueryCache();
  private shelfUpdates = new ShelfUpdates();
  private cancelFrame?: () => void;
  updateProgressView(target: Parameters<ShelfUpdates["update"]>[0]) {
    if (!target.contentEl?.querySelector(`.${CSS_PREFIX}cards`)?.isConnected)
      return false;
    this.shelfUpdates.update(target, this.state);
    return true;
  }
  redraw(quiet = false) {
    if (
      !quiet ||
      !this.dir ||
      typeof window.requestAnimationFrame !== "function"
    )
      return super.redraw(quiet);
    if (this.cancelFrame || this.disposed) return;
    const paint = () => {
      this.cancelFrame?.();
      this.cancelFrame = undefined;
      if (this.disposed) return;
      for (const leaf of this.app.workspace.getLeavesOfType(view)) {
        this.shelfUpdates.update(
          leaf.view as unknown as Parameters<ShelfUpdates["update"]>[0],
          this.state,
        );
      }
    };
    // A window can be minimized after requesting the frame.
    const frame = window.requestAnimationFrame(paint);
    const fallback = window.setTimeout(paint, 250);
    this.cancelFrame = () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
    };
  }
  private readonly subscriptions = new Lane(3, 600000);
  private readonly reads = new Lane(4);
  private readonly submissions = new Lane(1);
  private pushTask?: Promise<void>;
  private pullTask?: Promise<number>;
  private retryTimer?: number;
  readonly managedSubmission = true;
  private readonly submitted = new Map<string, number>();
  sync() {
    if (this.pushTask) return this.pushTask;
    window.clearTimeout(this.retryTimer);
    this.pushTask = pushChanges(this, (delay) => {
      if (this.disposed) return;
      this.retryTimer = window.setTimeout(() => {
        if (!this.disposed) void this.background("重试推送", () => this.sync());
      }, delay);
      (this.retryTimer as unknown as NodeJS.Timeout).unref?.();
    }).finally(() => {
      this.pushTask = undefined;
      if (!this.disposed) this.redraw(true);
    });
    return this.pushTask;
  }
  pullAccount() {
    const full = this.importPolicy === "remote";
    return (this.pullTask ??= pullChanges(this, core, full).finally(() => {
      this.pullTask = undefined;
    }));
  }
  resolveConflict(s: Show, remote: boolean) {
    return resolveChanges(this, core, s, remote);
  }
  private apiLane = new Lane(3);
  private upgradeDue = new Map<number, number>();
  private upgradingShows = new Set<number>();
  mikanApi(path: string) {
    return this.apiLane.run(path, 0, () =>
      this.engine!.call("mikan", { path }),
    );
  }
  fetchFeed(url: string) {
    return this.reads.run(
      url,
      0,
      () =>
        this.engine
          ? resources(
              url,
              this.engine,
              (path) => this.mikanApi(path),
              () => super.fetchFeed(url),
            )
          : super.fetchFeed(url),
      1,
    );
  }
  async refreshActiveFeeds() {
    let errors = 0;
    const active = this.state.shows.filter(
      (s) => s.subscription?.enabled && s.subscription.feed,
    );
    await Promise.all(
      active.map(async (show) => {
        const before = show.subscription;
        if (
          this.engine &&
          before.sourceGroup &&
          feedKey(before.feed)?.path.startsWith("search?") &&
          !this.upgradingShows.has(show.id) &&
          (this.upgradeDue.get(show.id) || 0) < Date.now()
        ) {
          this.upgradingShows.add(show.id);
          this.upgradeDue.set(show.id, Date.now() + 3600000);
          try {
            const sources = await this.findSources(show, show.title).catch(
              () => [],
            );
            if (this.disposed || !this.state.shows.includes(show)) return;
            const trial = { ...show };
            if (
              (before.backend ||
                this.state.settings.defaultBackend ||
                "native") === "native" &&
              show.subscription === before &&
              upgrade(
                trial,
                before,
                sources.flatMap((x) => x.groups),
              )
            ) {
              const qb = this.qb();
              try {
                const items = (await qb.call("rss/items", {})) as Record<
                  string,
                  string | { url: string }
                >;
                const old = items[core.feedPath(show)];
                if (
                  old &&
                  (typeof old === "string" ? old : old.url) !== before.feed
                )
                  return;
                if (
                  show.subscription !== before ||
                  !before.enabled ||
                  this.disposed
                )
                  return;
                const pendingSwitch = {
                  from: before.feed,
                  to: trial.subscription.feed,
                  at: Date.now(),
                };
                (
                  show as AniLinkData.Show & {
                    pendingFeedUpgrade?: typeof pendingSwitch;
                  }
                ).pendingFeedUpgrade = pendingSwitch;
                await this.persist();
                let removedOld = false;
                let committed = false;
                try {
                  if (old) {
                    await qb.removeSubscription(show);
                    removedOld = true;
                  }
                  if (
                    show.subscription !== before ||
                    !before.enabled ||
                    this.disposed
                  )
                    return;
                  await qb.install(show, trial.subscription);
                  if (
                    show.subscription !== before ||
                    !before.enabled ||
                    this.disposed
                  )
                    return;
                  show.subscription = trial.subscription;
                  delete (
                    show as AniLinkData.Show & {
                      pendingFeedUpgrade?: typeof pendingSwitch;
                    }
                  ).pendingFeedUpgrade;
                  await this.persist();
                  committed = true;
                  core.record(this.state, show.title + " · 已切换蜜柑官方分类源");
                } catch (error) {
                  if (show.subscription === trial.subscription)
                    show.subscription = before;
                  throw error;
                } finally {
                  if (
                    removedOld &&
                    !committed &&
                    show.subscription === before &&
                    before.enabled &&
                    !this.disposed
                  ) {
                    await qb.removeSubscription(show).catch(() => {});
                    await qb.install(show, before).catch(() => {});
                    delete (
                      show as AniLinkData.Show & {
                        pendingFeedUpgrade?: typeof pendingSwitch;
                      }
                    ).pendingFeedUpgrade;
                    await this.persist().catch(() => {});
                  }
                }
              } catch (e) {
                core.record(
                  this.state,
                  show.title + " · 分类切换失败 " + String(e),
                );
                errors++;
              }
            }
          } finally {
            this.upgradingShows.delete(show.id);
          }
        }
        const sub = show.subscription;
        const feed = sub.feed;
        const current = () =>
          !this.disposed &&
          sub.enabled &&
          show.subscription === sub &&
          sub.feed === feed &&
          this.state.shows.includes(show);
        const report = (what: string, e: unknown) => {
          if (!current()) return;
          errors++;
          core.record(
            this.state,
            show.title +
              " · RSS " +
              what +
              "失败：" +
              (e instanceof Error ? e.message : String(e)),
          );
        };
        await this.subscriptions
          .run(String(show.id), 0, async () => {
            if (!current()) return;
            if (
              (sub.backend ||
                this.state.settings.defaultBackend ||
                "native") === "native"
            ) {
              try {
                await this.queueTaggedRssEpisodes(show);
              } catch (e) {
                report("检查", e);
              }
              if (!current()) return;
              await this.qb().setRule(show);
            }
            if (current())
              await this.qb().call("rss/refreshItem", {
                itemPath: core.feedPath(show),
              });
          })
          .catch((e) => report("刷新", e));
      }),
    );
    return errors;
  }
  async retainedDanmaku(
    xml: string,
    fresh: Iterable<Element>,
    saved: Iterable<Element>,
    align: Map<string, (t: number) => number>,
    fallback: (
      a: Element[],
      b: Element[],
      m: Map<string, (t: number) => number>,
    ) => Element[],
  ) {
    const incoming = Array.from(fresh),
      allSaved = Array.from(saved),
      previous = allSaved.filter((n) => n.hasAttribute("p"));
    if (this.engine) {
      try {
        const pairs = incoming.map((n) => [
          n.getAttribute("anilink-key") || "",
          n.getAttribute("p")?.split(",")[7] || "",
        ]);
        if (previous.length !== allSaved.length)
          throw Error("invalid saved row");
        const indices = await this.engine.call("retainComments", {
          xml,
          fresh: pairs,
        });
        return fallback(
          [],
          indices.map((i) => previous[i]).filter(Boolean),
          align,
        );
      } catch (e) {
        console.warn("AniLink Lab 弹幕合并", e);
      }
    }
    return fallback(incoming, previous, align);
  }
  private feedXml = new QueryCache();
  async parseNativeFeed(xml: string) {
    if (!this.engine) return;
    try {
      const engine = this.engine;
      if (xml.length > 524288) return await engine.call("feed", { xml });
      const key = createHash("sha256").update(xml).digest("hex");
      const rows = await this.feedXml.get(
        key,
        () => engine.call("feed", { xml }),
        60000,
      );
      return rows.map((row) => ({ ...row }));
    } catch {
      return undefined;
    } // DOM parser retains compatibility with unusual XML.
  }
  async rememberMikanFeed(show: Show, rows: Article[]) {
    const sub = show.subscription,
      key = feedKey(sub.feed);
    if (
      !this.engine ||
      !key ||
      (key.subject ? sub.verifiedSubject !== show.id : !sub.sourceGroup)
    )
      return;
    const resolve = (t: string) => core.resolveEpisode(show, t)?.id;
    const accept = (t: string) =>
      !show.blockedTitles?.includes(t) && core.previewMatch(t, sub, false);
    const diag = diagnoseFollowPlan(show, rows, resolve, accept);
    (show as Show & { followDiagnosis?: string }).followDiagnosis = diag.reason;
    const plan = followPlan(show, rows, resolve, accept);
    if (!plan.length) return;
    await this.engine.call("follow", {
      subject: show.id,
      feed: sub.feed,
      rows: plan,
    });
  }
  async planFeed(show: Show, candidates: Candidate[]) {
    if (!this.engine) return candidates;
    const rows = candidates.map((c) => ({
      episode: c.ep.id,
      resource: createHash("sha256").update(c.key).digest("hex"),
    }));
    try {
      const order = await this.engine.call("planFeed", {
        subject: show.id,
        rows,
      });
      return order.map((item) => candidates[item.index]);
    } catch (e) {
      console.warn("AniLink Lab RSS", e);
      return candidates;
    }
  }
  async taskFiles(
    show: Show,
    hash: string,
    videos: AniLinkData.TorrentFile[],
    save = false,
  ) {
    if (!this.engine || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(hash)) return;
    const history = (show.torrentBindings ??= {}) as Record<
      string,
      { id: number; size: number; manual?: boolean }
    >;
    const key = (i: number) => hash.toLowerCase() + ":" + i;
    const rows = videos.flatMap((f) => {
      const record = history[key(f.index)];
      if (!f.size || !record?.id || record.size !== f.size) return [];
      return [
        {
          index: f.index,
          episode: record.id,
          size: f.size,
          manual: !!record.manual,
        },
      ];
    });
    if (save ? !rows.length : rows.length === videos.length) return;
    try {
      const result = await this.engine.call("coordinates", {
        subject: show.id,
        hash,
        rows: save ? rows : undefined,
      });
      if (save || this.disposed) return;
      const sizes = new Map(videos.map((f) => [f.index, f.size]));
      for (const r of result) {
        if (
          sizes.get(r.index) !== r.size ||
          !show.episodes.some((e) => e.id === r.episode)
        )
          continue;
        history[key(r.index)] ??= {
          id: r.episode,
          size: r.size,
          manual: r.manual,
        };
      }
    } catch (e) {
      console.warn("AniLink Lab 分集坐标", e);
    }
  }
  async cancelTaskReceipt(subject: number, hash: string) {
    if (!this.engine || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(hash))
      return false;
    const res = await this.engine.call("cancelReceipt", { subject, hash });
    return res.cancelled;
  }
  async reserveRelease(
    subject: number,
    hashes: string[],
    episode: number,
    single: boolean,
  ) {
    if (!this.engine) throw Error("下载绑定数据库不可用");
    const receipt = await this.engine.call("receipt", {
      subject,
      hashes,
      episode,
      single,
      strict: true,
    });
    if (receipt?.episode !== episode) throw Error("下载任务分集冲突");
  }
  async taskReceipt(
    subject: number,
    values: string[],
    episode?: number,
    single?: boolean,
  ) {
    const hashes = values.filter(
      (h) => /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(h) && !/^0+$/.test(h),
    );
    if (!this.engine || !hashes.length) return;
    try {
      return await this.engine.call("receipt", {
        subject,
        hashes,
        episode,
        single,
      });
    } catch (e) {
      console.warn("AniLink Lab 任务记录", e);
      return;
    }
  }
  async downloadRelease(
    s: Show,
    article: Article,
    manual = false,
    episodeId?: number,
    expected?: AniLinkData.Subscription,
  ) {
    const explicit = core.rssEpisodeId(s, article);
    if (explicit === null || (explicit !== undefined && explicit !== episodeId))
      throw Error("来源标注的分集与选定分集不一致");
    const key = JSON.stringify([
      s.id,
      episodeId,
      article.url,
      article.bangumiEpisodeId,
      article.link,
      article.id,
      manual,
    ]);
    const folder = await this.submissions.run(key, manual ? 1 : 0, async () => {
      if (this.disposed) return;
      // qBittorrent can acknowledge a submission before torrents/info sees it.
      const resource = createHash("sha256")
        .update(JSON.stringify([s.id, episodeId, article.url]))
        .digest("hex");
      const now = Date.now();
      for (const [id, until] of this.submitted)
        if (until <= now) this.submitted.delete(id);
      if (this.submitted.has(resource)) {
        if (manual) throw Error("此资源已在下载队列");
        return;
      }
      const result = await super.downloadRelease(
        s,
        article,
        manual,
        episodeId,
        expected,
      );
      if (result) {
        this.submitted.set(resource, Date.now() + 10000);
        this.noteDownloaderActivity();
      }
      return result;
    });
    if (folder && manual && !this.disposed) await this.refresh(false);
    return folder;
  }
  mediaOperation(
    action: Parameters<typeof mediaOperation>[2],
    path: string,
    target?: string,
  ) {
    return mediaOperation(this.engine, this.dir, action, path, target, {
      mediaRoot: this.activeMediaRoot(),
      cacheRoot: this.activeCacheRoot(),
      mediaRootId: this.engineRoots?.mediaRootId,
      cacheRootId: this.engineRoots?.cacheRootId,
    });
  }
  private opening = new Map<string, Promise<void>>();
  private settingsBrowser?: SettingsBrowser;
  async openWebsite(value: string) {
    const url = subjectUrl(value);
    if (!url || this.state.settings.browserMode !== "obsidian")
      return super.openWebsite(value);
    if (settingsPage(url)) {
      this.settingsBrowser?.close();
      const popup = new SettingsBrowser(this.app, url, () => {
        if (this.settingsBrowser === popup) this.settingsBrowser = undefined;
      });
      this.settingsBrowser = popup;
      popup.open();
      return;
    }
    if (
      this.state.settings.bgmMirror &&
      this.state.settings.bgmMirrorWeb !== false &&
      url.hostname === "bgm.tv"
    )
      url.hostname = "bgm.lat";
    const key = url.href;
    const pending = this.opening.get(key);
    if (pending) return pending;
    const task = this.openSubject(key);
    this.opening.set(key, task);
    try {
      await task;
    } finally {
      this.opening.delete(key);
    }
  }
  private async openSubject(url: string) {
    const workspace = this.app.workspace;
    const existing = workspace
      .getLeavesOfType(webType)
      .find((l) => l.getViewState().state?.url === url);
    const leaf = existing ?? workspace.getLeaf("tab");
    try {
      if (!existing)
        await leaf.setViewState({
          type: webType,
          state: { url },
          active: true,
        });
      await workspace.revealLeaf(leaf);
      workspace.setActiveLeaf(leaf, { focus: true });
      if (existing && leaf.view instanceof SubjectView)
        leaf.view.ensureSubject();
    } catch (e) {
      if (!existing) leaf.detach();
      throw e;
    }
  }
  async onload() {
    if (
      !(this.app.vault.adapter instanceof FileSystemAdapter) ||
      this.manifest.id !== PLUGIN_ID ||
      !this.manifest.dir
    )
      throw Error(`需要独立桌面插件目录 (${PLUGIN_ID})`);
    const vaultBase = this.app.vault.adapter.getBasePath();
    this.dir = join(vaultBase, this.manifest.dir);
    const localBase =
      process.env.LOCALAPPDATA ||
      process.env.HOME ||
      process.env.USERPROFILE ||
      "";
    const deviceFile = localBase
      ? join(
          localBase,
          APP_DIR,
          createHash("sha256").update(vaultBase).digest("hex").slice(0, 24) +
            ".device.json",
        )
      : "";
    try {
      const targetHash = expectedEngineHash(
        typeof ENGINE_HASHES === "object" && ENGINE_HASHES
          ? ENGINE_HASHES
          : ENGINE_HASH,
      );
      const start = () => new Engine(this.dir, targetHash, true, 120000, {
        ...(this.macFFmpeg ? { PATH: this.macFFmpeg.enginePath } : {}),
        ANILINK_APP_DIR: APP_DIR,
        ANILINK_CHANNEL: CHANNEL,
        ...(deviceFile ? { ANILINK_DEVICE_FILE: deviceFile } : {}),
      });
      try {
        this.engine = start();
      } catch (error) {
        if (CHANNEL !== "prod" || !(error instanceof EngineInstallRequired))
          throw error;
        let cancelled = false;
        this.register(() => { cancelled = true; });
        await installEngineFromRelease(
          this.dir, this.manifest.version, targetHash, PLUGIN_ID, requestUrl,
        );
        if (cancelled || this.disposed) return;
        this.engine = start();
      }
      this.register(() => {
        const pending = (
          this as unknown as { settingsUnloadTask?: Promise<unknown> }
        ).settingsUnloadTask;
        if (pending)
          void Promise.resolve(pending).catch(() => {}).finally(() => {
            this.engine?.close();
          });
        else this.engine?.close();
      });
      this.engineRoots = await this.engine.call("roots", {});
    } catch (e) {
      void this.openRecoveryModal(
        "原生引擎启动失败，已保留原始数据并停止加载。",
        String(e),
      );
      throw Error("原生引擎不可用，保留原始数据并停止加载。" + String(e));
    }
    this.registerView(
      webType,
      (leaf) =>
        new SubjectView(leaf, async (url) => {
          await require("electron").shell.openExternal(url);
        }),
    );
    this.register(() => {
      this.settingsBrowser?.close();
      this.queries.clear();
      this.feedXml.clear();
      this.cancelFrame?.();
      this.cancelFrame = undefined;
      this.subscriptions.close();
      this.submissions.close();
      this.reads.close();
      this.apiLane.close();
      window.clearTimeout(this.retryTimer);
      this.revokeDownloaderOwnership();
    });
    try {
      await super.onload();
    } catch (e) {
      this.openRecoveryModal("书架数据库打开或校验失败，已禁止用空库覆盖。", String(e));
      throw e;
    }
    if (this.engine && CHANNEL === "lab") {
      const library = (this.state.labV1 ??= { settings: {}, shows: [] });
      const consoleView = new Lab(
        this,
        this.engine,
        library as Library,
        this.dir,
        () => this.persist(),
      );
      await consoleView.attach();
    }

    this.addCommand({
      id: "engine",
      name: "打开原生引擎诊断",
      callback: () => this.diagnostics(),
    });
    this.addCommand({
      id: "recovery",
      name: "打开数据库恢复信息（只读）",
      callback: () => void this.openRecoveryModal("只读恢复检查"),
    });
    if (CHANNEL === "lab") {
      this.addCommand({
        id: "open-lab",
        name: "打开独立测试书架",
        callback: () => this.open(),
      });
    }
    this.addCommand({
      id: "clear-web-session",
      name: "清除内置网页登录会话",
      callback: () => void clearWebPartitionSession(),
    });
    if (this.engine) {
      const visiblePoll = () => {
        if (
          this.disposed ||
          document.hidden ||
          !this.app.workspace.getLeavesOfType(view).length
        )
          return;
        void this.checkLocalMedia().catch((e) =>
          console.warn(
            "AniLink 本地刷新",
            redactSecrets(String(e), this.state?.settings),
          ),
        );
      };
      this.app.workspace.onLayoutReady(() => {
        visiblePoll();
        const exchange = (
          this as unknown as {
            exchangeDeltas?: (silent?: boolean) => Promise<unknown>;
          }
        ).exchangeDeltas;
        if (exchange) void exchange(true);
      });
      this.registerEvent(
        this.app.workspace.on("active-leaf-change", visiblePoll),
      );
      document.addEventListener("visibilitychange", visiblePoll);
      this.register(() =>
        document.removeEventListener("visibilitychange", visiblePoll),
      );
      this.registerInterval(window.setInterval(visiblePoll, 5000));
      this.registerInterval(
        window.setInterval(() => {
          if (this.disposed || document.hidden) return;
          const exchange = (
            this as unknown as {
              exchangeDeltas?: (silent?: boolean) => Promise<unknown>;
            }
          ).exchangeDeltas;
          if (exchange) void exchange(true);
        }, 120000),
      );
    }
  }
  private mediaPass?: Promise<void>;
  private nextLocalCheck = 0;
  private pendingLocalSave = false;
  localAutoScan = false;
  private mediaSnapshot() {
    return JSON.stringify(
      this.state.shows.map((s) => [
        s.id,
        s.unmatched,
        s.torrentBindings,
        s.releaseBindings,
        s.episodes.filter((e) => e.files?.length).map((e) => [e.id, e.files]),
      ]),
    );
  }
  async checkLocalMedia() {
    if (this.disposed || this.mediaPass || this.state.settings.remoteEnabled)
      return;
    if (Date.now() < this.nextLocalCheck) return this.reconcile();
    const hasActiveSub = this.state.shows.some(
      (s) => s.subscription?.enabled && s.subscription.feed,
    );
    this.nextLocalCheck = Date.now() + (hasActiveSub ? 15000 : 45000);
    return this.startMediaPass(true);
  }
  async refreshMedia() {
    while (this.mediaPass) await this.mediaPass.catch(() => {});
    if (!this.disposed) await this.startMediaPass(false);
  }
  private startMediaPass(automatic: boolean) {
    this.localAutoScan = automatic;
    const run = Promise.resolve()
      .then(async () => {
        const before = this.mediaSnapshot();
        try {
          await super.refreshMedia();
        } finally {
          if (!this.disposed) {
            if (this.engine) {
              try {
                if (!automatic) await this.engine.call("scan", {});
                await this.reconcile(!automatic);
              } catch (error) {
                console.warn("AniLink Lab 索引不可用", error);
              }
            }
            this.pendingLocalSave ||= before !== this.mediaSnapshot();
            if (this.pendingLocalSave && !this.disposed) {
              await this.persist();
              this.pendingLocalSave = false;
              if (!this.disposed) this.redraw(true);
            }
          }
        }
      })
      .finally(() => {
        this.localAutoScan = false;
        this.mediaPass = undefined;
      });
    this.mediaPass = run;
    return run;
  }
  reconcile(force = false) {
    if (force) this.rescanRequested = true;
    return (this.joining ??= this.drainIndex());
  }
  private async drainIndex() {
    try {
      do {
        if (this.rescanRequested) this.lastIndex = "";
        this.rescanRequested = false;
        await this.applyIndex();
      } while (this.rescanRequested && !this.disposed);
    } finally {
      this.joining = undefined;
    }
  }
  private async applyIndex() {
    if (!this.engine) return;
    // Fast-path: query engine revision before serializing the full shelf binding state.
    if (
      !this.pendingIndexSave &&
      this.fileRevision >= 0 &&
      Date.now() < this.checkAfter &&
      this.lastIndex
    ) {
      const probe = await this.engine.call("bindingsSince", {
        revision: this.fileRevision,
      });
      if (probe.offline || !probe.rows) return;
    }
    const cached =
      !this.pendingIndexSave &&
      Date.now() < this.checkAfter &&
      this.lastIndex ===
        this.fileRevision +
          ":" +
          (this.engineRoots?.mediaRootId || "") +
          ":" +
          bindingState(this.state.shows);
    const {
      rows: files,
      offline,
      revision,
      rootId,
      mediaRoot,
    } = await this.engine.call("bindingsSince", {
      revision: cached ? this.fileRevision : -1,
    });
    if (offline) return;
    if (mediaRoot && rootId) {
      this.engineRoots = {
        mediaRoot,
        mediaRootId: rootId,
        cacheRoot: this.activeCacheRoot(),
        cacheRootId: this.engineRoots?.cacheRootId || "",
      };
    }
    if (!files) return;
    this.fileRevision = revision;
    if (this.disposed) return;
    const snapshot = revision + ":" + (rootId || "") + ":";
    const signature = () => snapshot + bindingState(this.state.shows);
    const before = signature();
    const { valid, retry } = await readBindings(
      mediaRoot || this.activeMediaRoot(),
      files,
      core.localMediaIdentity,
    );
    if (mediaRoot && (retry || !files.length)) await access(mediaRoot);
    if (this.disposed || this.fileRevision !== revision || rootId !== this.engineRoots?.mediaRootId) return;
    const changed = mergeBindings(this.state.shows, valid);
    const next = retry ? "" : changed ? signature() : before;
    this.pendingIndexSave ||= changed;
    if (this.pendingIndexSave) {
      await this.persist();
      this.pendingIndexSave = false;
      if (!this.disposed) this.redraw(true);
    }
    this.lastIndex = next;
    this.checkAfter = Date.now() + 60000;
  }
  async calibrationDependencies() {
    const ready = await this.macFFmpeg?.resolve().then(() => true, () => false);
    return super.calibrationDependencies(ready);
  }
  async installCalibrationFFmpeg(inspect: () => Promise<void>) {
    if (!this.macFFmpeg) return super.installCalibrationFFmpeg(inspect);
    return this.run(async () => {
      await this.macFFmpeg?.resolve(true);
      await inspect();
    });
  }
  async alignSourceAudio(
    source: string,
    target: string,
    opts: { verifyEpisode?: boolean } = {},
  ) {
    const media = this.activeMediaRoot();
    const rel = [source, target].map((f) => relative(media, f));
    const ffmpeg = await this.macFFmpeg?.resolve();
    if (
      this.engine &&
      rel.every((f) => !isAbsolute(f) && !f.startsWith("..")) &&
      [source, target].every(isAbsolute)
    ) {
      return this.engine.call("align", {
        ffmpeg,
        source: rel[0],
        target: rel[1],
        verify: !!opts.verifyEpisode,
      });
    }
    return super.alignSourceAudio(source, target, { ...opts, ffmpeg });
  }
  async openRecoveryModal(reason: string, detail = "") {
    const modal = new Modal(this.app);
    modal.titleEl.setText("AniLink 2.0 · 只读恢复与健康状态");
    const root = modal.contentEl;
    root.createEl("p", { text: reason });
    const pre = root.createEl("pre", { text: detail || "正在读取只读恢复信息…" });
    modal.open();
    if (this.engine) {
      try {
        const info = await this.engine.call("recoveryInfo", {});
        pre.textContent = JSON.stringify(
          { reason, detail: detail || undefined, ...info },
          null,
          2,
        );
      } catch (e) {
        pre.textContent = JSON.stringify(
          { reason, detail, error: String(e), pluginDir: this.dir },
          null,
          2,
        );
      }
    } else {
      let offlineHealth: unknown = null;
      try {
        const vid = (
          await readFile(join(this.dir, ".anilink-vault-id"), "utf8")
        ).trim();
        const localBase =
          process.platform === "win32"
            ? join(process.env.LOCALAPPDATA || "", APP_DIR)
            : process.platform === "darwin"
              ? join(
                  process.env.HOME || "",
                  "Library",
                  "Application Support",
                  APP_DIR,
                )
              : join(
                  process.env.XDG_DATA_HOME ||
                    join(process.env.HOME || "", ".local", "share"),
                  APP_DIR,
                );
        offlineHealth = JSON.parse(
          await readFile(join(localBase, vid, "health.json"), "utf8"),
        );
      } catch {
        // No offline health sidecar available yet.
      }
      const actions = root.createDiv(`${CSS_PREFIX}actions`);
      const btn = actions.createEl("button", {
        text: "自动下载并校验当前平台原生引擎",
        cls: "mod-cta",
      });
      btn.onclick = async () => {
        btn.disabled = true;
        pre.textContent = "正在从 GitHub Release 下载并校验原生引擎，请稍候…";
        try {
          const targetHash = expectedEngineHash(
            typeof ENGINE_HASHES === "object" && ENGINE_HASHES
              ? ENGINE_HASHES
              : ENGINE_HASH,
          );
          const installed = await installEngineFromRelease(
            this.dir,
            this.manifest.version,
            targetHash,
            PLUGIN_ID,
            requestUrl,
          );
          pre.textContent = JSON.stringify(
            {
              status: "ok",
              message: "引擎已下载并通过 SHA-256 校验，请重启或重载 Obsidian 插件。",
              ...installed,
            },
            null,
            2,
          );
        } catch (err) {
          pre.textContent = JSON.stringify(
            {
              status: "error",
              error: String(err),
              guidance:
                "也可手动从 GitHub Releases 下载对应平台的 .tar.gz 压缩包并解压到插件目录。",
            },
            null,
            2,
          );
        } finally {
          btn.disabled = false;
        }
      };
      const releaseBtn = actions.createEl("button", {
        text: "打开 GitHub Releases 下载页",
      });
      releaseBtn.onclick = () => {
        const tag = String(this.manifest.version || "").replace(/^v/, "");
        void require("electron").shell.openExternal(
          `https://github.com/beimohai/AniLink-Obsidian/releases/tag/${encodeURIComponent(tag)}`,
        );
      };
      pre.textContent = JSON.stringify(
        {
          reason,
          detail,
          pluginDir: this.dir,
          channel: CHANNEL,
          appDir: APP_DIR,
          offlineHealth,
          guidance:
            "不会用空库覆盖现有数据。可点击上方按钮自动下载并校验当前平台引擎，或从 Release 压缩包手动补齐后重载。",
        },
        null,
        2,
      );
    }
  }
  diagnostics() {
    const modal = new Modal(this.app);
    modal.titleEl.setText("AniLink 2.0 · 原生引擎");
    const root = modal.contentEl;
    const actions = root.createDiv(`${CSS_PREFIX}actions`);
    const mediaDir = this.activeMediaRoot();
    const result = root.createEl("pre", {
      text: "媒体目录 " + mediaDir,
    });
    const read = (f: string) => readFile(join(mediaDir, f), "utf8");
    const run = (name: string, fn: (engine: Engine) => Promise<unknown>) => {
      const b = actions.createEl("button", { text: name });
      b.onclick = async () => {
        b.disabled = true;
        try {
          if (!this.engine) throw Error("引擎未连接");
          result.textContent = JSON.stringify(await fn(this.engine), null, 2);
        } catch (e) {
          result.textContent = String(e);
        } finally {
          b.disabled = false;
        }
      };
    };
    run("数据库健康检查", (e) => e.call("health", {}));
    run("只读恢复信息", (e) => e.call("recoveryInfo", {}));
    run("创建数据库快照备份", (e) => e.call("backup", {}));
    run("任务绑定诊断", (e) => e.call("diagnostics", {}));
    run("刷新索引", async (e) => {
      await e.call("scan", {});
      await this.reconcile();
      return e.call("list", {});
    });
    run("校验任务", async (e) => {
      const { torrent, paths, jobs } = JSON.parse(await read("task.json"));
      await e.call("scan", {});
      const r = await e.call("verifyTask", { torrent, paths, jobs });
      await this.reconcile();
      return r;
    });
    run("音频校准", (e) =>
      e.call("align", {
        source: "source.wav",
        target: "target.wav",
        verify: false,
      }),
    );
    run("合并弹幕", async (e) => {
      const names = (await readdir(mediaDir)).filter((n) =>
        /^danmaku(-[a-z0-9]+)?[.]xml$/i.test(n),
      );
      return e.call("merge", {
        sources: await Promise.all(
          names.map(async (n) => ({ xml: await read(n), offset: 0 })),
        ),
        blocked: [],
      });
    });
    modal.open();
  }
}
export = Desktop;
