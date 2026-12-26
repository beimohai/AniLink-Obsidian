import { SubjectView, webType } from "./browser";
import { subjectUrl } from "./navigation";
import Lab from "./main";
import { Plugin, Modal, Notice, FileSystemAdapter } from "obsidian";
import { join, relative, isAbsolute, basename } from "node:path";
import { readFile, readdir, stat } from "node:fs/promises";
import { Engine } from "./engine";
import type { Library } from "./domain";

declare const ENGINE_HASH: string;
declare const Base: typeof Plugin &
  (new (...args: ConstructorParameters<typeof Plugin>) => Runtime);
declare const core: {
  defaults(): AniLinkData.State;
  newShow(
    subject: AniLinkData.BangumiSubject,
    episodes: unknown[],
  ): AniLinkData.Show;
  localMediaIdentity(info: import("node:fs").Stats): string;
};
interface Runtime extends Plugin {
  state: AniLinkData.State;
  openWebsite(value: string): Promise<void>;
  persist(): Promise<void>;
  disposed?: boolean;
  refreshMedia(): Promise<void>;
  redraw(quiet?: boolean): void;
  open(): Promise<void>;
  alignSourceAudio(
    source: string,
    target: string,
    opts?: { verifyEpisode?: boolean },
  ): Promise<unknown>;
}
type Meta = {
  name: string;
  cover: string;
  date: string;
  episodes: Record<string, { title: string; airdate: string }>;
};
const view = "anilink-lab-dashboard";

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
  engine?: Engine;
  dir = "";
  private lastIndex = "";
  private joining?: Promise<void>;
  async loadData() {
    const raw = await super.loadData();
    if (raw?.storage === "vault" || raw?.version) return raw;
    if (raw && !Array.isArray(raw.shows)) throw Error("无法识别原测试数据");
    const meta = await readFile(join(this.dir, "metadata.json"), "utf8").catch(
      () => "{}",
    );
    return migrate(raw, JSON.parse(meta), this.dir);
  }
  private opening = new Map<string, Promise<void>>();
  async openWebsite(value: string) {
    const url = subjectUrl(value);
    if (!url || this.state.settings.browserMode !== "obsidian")
      return super.openWebsite(value);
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
      this.manifest.id !== "anilink-lab" ||
      !this.manifest.dir
    )
      throw Error("需要独立桌面插件目录");
    this.dir = join(this.app.vault.adapter.getBasePath(), this.manifest.dir);
    try {
      this.engine = new Engine(this.dir, ENGINE_HASH);
      this.register(() => this.engine?.close());
    } catch (e) {
      new Notice("原生引擎未加载，保留常规功能。" + String(e));
    }
    this.registerView(
      webType,
      (leaf) =>
        new SubjectView(leaf, async (url) => {
          await require("electron").shell.openExternal(url);
        }),
    );
    await super.onload();
    if (this.engine) {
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
      id: "open-lab",
      name: "打开独立测试书架",
      callback: () => this.open(),
    });
    if (this.engine) {
      await this.reconcile().catch((e) => console.warn("AniLink Lab", e));
      this.registerInterval(
        window.setInterval(() => {
          if (this.app.workspace.getLeavesOfType(view).length)
            this.reconcile().catch((e) => console.warn("AniLink Lab", e));
        }, 5000),
      );
    }
  }
  async refreshMedia() {
    await super.refreshMedia();
    if (!this.engine || this.disposed) return;
    try {
      await this.engine.call("scan", {});
      this.lastIndex = "";
      await this.reconcile();
    } catch (error) {
      console.warn("AniLink Lab 索引不可用", error);
    }
  }
  reconcile() {
    if (!this.joining)
      this.joining = this.applyIndex().finally(() => {
        this.joining = undefined;
      });
    return this.joining;
  }
  private async applyIndex() {
    if (!this.engine) return;
    const list = await this.engine.call("list", {});
    const files = list.filter((f) => f.hash && f.episode && f.index !== null);
    const signature = JSON.stringify([
      files,
      this.state.shows.map((s) => s.episodes.map((e) => e.id)),
    ]);
    if (this.lastIndex === signature) return;
    const media = join(this.dir, "media");
    const verified = new Map<string, AniLinkData.MediaFile>();
    const groups = new Map<number, AniLinkData.MediaFile[]>();
    const occupied = new Set<string>();
    for (const show of this.state.shows)
      for (const ep of show.episodes)
        for (const file of ep.files) {
          if (file.labVerified) continue;
          if (file.hash) occupied.add(file.hash + ":" + file.index);
          if (file.path) occupied.add(file.path);
        }
    let retry = false;

    for (const f of files) {
      const path = join(media, f.path);
      const key = f.hash + ":" + f.index;
      const rel = relative(media, path);
      if (
        rel.startsWith("..") ||
        isAbsolute(rel) ||
        occupied.has(key) ||
        occupied.has(path)
      )
        continue;
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.size !== f.size) {
        retry = true;
        continue;
      }
      const file: AniLinkData.MediaFile = {
        hash: f.hash!,
        index: f.index!,
        path,
        name: basename(path),
        size: f.size,
        progress: 1,
        localExists: true,
        episodeId: f.episode,
        labVerified: true,
        localOnly: true,
        localIdentity: core.localMediaIdentity(info),
      };
      verified.set(key, file);
      const group = groups.get(f.episode!) ?? [];
      group.push(file);
      groups.set(f.episode!, group);
    }
    if (this.disposed) return;
    let changed = false;
    for (const show of this.state.shows)
      for (const ep of show.episodes) {
        const retained = ep.files.filter(
          (f) =>
            !f.labVerified ||
            verified.get(f.hash + ":" + f.index)?.episodeId === ep.id,
        );
        if (retained.length !== ep.files.length) {
          ep.files = retained;
          changed = true;
        }
        for (const file of groups.get(ep.id) ?? []) {
          const old = ep.files.find(
            (f) => f.hash === file.hash && f.index === file.index,
          );
          if (!old) {
            ep.files.push(file);
            changed = true;
          } else if (
            old.labVerified &&
            (!old.localOnly ||
              old.path !== file.path ||
              old.localIdentity !== file.localIdentity ||
              old.localExists === false)
          ) {
            Object.assign(old, file);
            changed = true;
          }
        }
      }
    if (changed) {
      await this.persist();
      this.redraw(true);
    }
    this.lastIndex = retry ? "" : signature;
  }
  async alignSourceAudio(
    source: string,
    target: string,
    opts: { verifyEpisode?: boolean } = {},
  ) {
    const media = join(this.dir, "media");
    const rel = [source, target].map((f) => relative(media, f));
    if (
      this.engine &&
      rel.every((f) => !isAbsolute(f) && !f.startsWith("..")) &&
      [source, target].every(isAbsolute)
    ) {
      return this.engine.call("align", {
        source: rel[0],
        target: rel[1],
        verify: !!opts.verifyEpisode,
      });
    }
    return super.alignSourceAudio(source, target, opts);
  }
  diagnostics() {
    const modal = new Modal(this.app);
    modal.titleEl.setText("AniLink 2.0 · 原生引擎");
    const root = modal.contentEl;
    const actions = root.createDiv("al2-actions");
    const result = root.createEl("pre", {
      text: "测试媒体目录 " + join(this.dir, "media"),
    });
    const read = (f: string) => readFile(join(this.dir, "media", f), "utf8");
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
      const names = (await readdir(join(this.dir, "media"))).filter((n) =>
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
