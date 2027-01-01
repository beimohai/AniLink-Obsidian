import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import {
  openSync,
  readSync,
  closeSync,
  existsSync,
  statSync,
  chmodSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
export type Job = { episode: number; hash: string; index: number };
export type Binding = Job & { path: string; size: number; stamp: string };
type Files = {
  stamp: string;
  path: string;
  episode: number | null;
  size: number;
  hash: string | null;
  index: number | null;
}[];
export type Article = { link: string; id: string; title: string; url: string };
export type DirectoryItem = { name: string; directory: boolean };
export type Coordinate = {
  index: number;
  episode: number;
  size: number;
  manual: boolean;
};
type Operations = {
  follow: [
    {
      subject: number;
      feed: string;
      rows: { title: string; episode: number }[];
    },
    number,
  ];
  mikan: [
    { path: string } | { subject: number; group: number },
    import("./mikan").Page,
  ];
  shelfRead: [{}, { revision: number; rows: [string, string][] }];
  shelfCommit: [
    { revision: number; count: number; patch: [string, string | null][] },
    { revision: number; changed: number },
  ];
  retainComments: [{ xml: string; fresh: string[][] }, number[]];
  coordinates: [
    { subject: number; hash: string; rows?: Coordinate[] },
    Coordinate[],
  ];
  feed: [
    { xml: string },
    (Article & { date: string; bangumiEpisodeId?: string | null })[],
  ];
  planFeed: [
    { subject: number; rows: { resource: string; episode: number }[] },
    { index: number; changed: boolean }[],
  ];
  subjectReceipts: [{ subject: number }, [string, number][]];
  receipt: [
    {
      subject: number;
      hashes: string[];
      strict?: boolean;
      episode?: number;
      single?: boolean;
    },
    { episode: number; single: boolean } | null,
  ];
  cancelReceipt: [
    { subject: number; hash: string },
    { cancelled: boolean },
  ];
  roots: [
    {},
    {
      mediaRoot: string;
      mediaRootId: string;
      cacheRoot: string;
      cacheRootId: string;
      offline?: boolean;
    },
  ];
  rebindRoot: [
    {},
    {
      mediaRoot: string;
      mediaRootId: string;
      cacheRoot: string;
      cacheRootId: string;
      offline?: boolean;
    },
  ];
  media: [
    {
      action: "entries" | "move" | "replaceCache" | "unlink" | "rmdir";
      path: string;
      cache?: boolean;
      target?: string;
      size?: number;
      stamp?: string;
      rootId?: string;
    },
    DirectoryItem[] | null,
  ];
  scan: [{}, { added: number; removed: number; count: number }];
  list: [{}, Files];
  diagnostics: [{}, { tasks: unknown[]; errors: unknown[] }];
  health: [
    {},
    {
      integrity: string;
      path: string;
      schema: number;
      checkpoint: number[];
      revision?: number;
    },
  ];
  backup: [{}, { backupPath: string; revision: number; integrity: string }];
  recoveryInfo: [
    {},
    {
      path: string | null;
      integrity: string;
      schema: number;
      revision: number;
      hasBackup: boolean;
      backupPath: string | null;
      lastHealthy: unknown;
      scope: string;
    },
  ];
  bindingsSince: [
    { revision: number },
    { revision: number; rootId?: string; mediaRoot?: string; offline?: boolean; rows: Binding[] | null },
  ];
  bindings: [{}, Binding[]];
  enqueue: [Job, number];
  release: [Omit<Job, "index">, number];
  verifyTask: [
    { torrent: string; paths: string[]; jobs: Job[] },
    { verified: number; hash: string },
  ];
  bind: [
    { torrent: string; paths: string[] },
    { verified: number; hash: string },
  ];
  merge: [
    { sources: { xml: string; offset: number }[]; blocked: string[] },
    { at: number; text: string; p: string }[],
  ];
  xml: [
    { xml: string; offset?: number; blocked?: string[] },
    (Article | { at: number; text: string; p: string })[],
  ];
  align: [
    { source: string; target: string; verify: boolean; ffmpeg?: string },
    { offsetSeconds: number; verified: boolean },
  ];
};
export function expectedEngineHash(
  hashes: Record<string, string> | string,
  platform = process.platform,
  arch = process.arch,
) {
  if (typeof hashes === "string") return hashes;
  const key = `${platform}-${arch}`;
  const found = hashes[key];
  if (!found)
    throw Error(
      `当前平台 (${key}) 不在本次发布支持的原生引擎列表中（支持：${Object.keys(hashes).join(", ") || "无"}）`,
    );
  return found;
}

export function binaryDigest(exe: string) {
  const digest = createHash("sha256");
  const chunk = Buffer.allocUnsafe(128 * 1024);
  const fd = openSync(exe, "r");
  try {
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (!n) return digest.digest("hex");
      digest.update(chunk.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
}

export class EngineInstallRequired extends Error {}

const engineInstalls = new Map<string, Promise<{ path: string; sha256: string }>>();
export async function installEngineFromRelease(
  dir: string,
  version: string,
  expectedHash: string,
  pluginId: string,
  request: typeof import("obsidian").requestUrl,
) {
  const key = JSON.stringify([dir, version, expectedHash, pluginId]);
  const pending = engineInstalls.get(key);
  if (pending) return pending;
  const task = (async () => {
    const engineName =
      process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine";
    const archiveName = `${pluginId}-${version}-${process.platform}-${process.arch}.tar.gz`;
    const tag = version.replace(/^v/, "");
    const url = `https://github.com/beimohai/AniLink-Obsidian/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(archiveName)}`;
    // Obsidian's native HTTP client can follow GitHub asset redirects without renderer CORS.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const res = await Promise.race([
      request({ url, method: "GET", throw: false }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error("下载原生引擎超时")), 60000);
      }),
    ]).finally(() => clearTimeout(timeout));
    if (res.status !== 200)
      throw Error(`下载引擎包失败 (HTTP ${res.status}): ${archiveName}`);
    const archiveBytes = Buffer.from(res.arrayBuffer);
    if (archiveBytes.length > 64 * 1024 * 1024)
      throw Error("引擎压缩包体积超出上限，已中止安装");
    const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tmpArchive = join(dir, `.${archiveName}.${nonce}.tmp`);
    const tmpEngine = join(dir, `.${engineName}.${nonce}.tmp`);
    const destEngine = join(dir, engineName);
    try {
      writeFileSync(tmpArchive, archiveBytes);
      const extracted = await new Promise<Buffer>((resolve, reject) => {
        const proc = spawn("tar", ["-xOzf", tmpArchive, engineName], {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 60000,
        });
        const chunks: Buffer[] = [];
        let total = 0;
        let errText = "";
        proc.stdout.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > 64 * 1024 * 1024) {
            proc.kill();
            reject(Error("解压引擎超出体积限制"));
            return;
          }
          chunks.push(chunk);
        });
        proc.stderr.on("data", (chunk: Buffer) => {
          errText += chunk.toString();
        });
        proc.once("error", reject);
        proc.once("close", (code) => {
          if (code === 0) resolve(Buffer.concat(chunks));
          else reject(Error(`解压引擎失败 (${code}): ${errText.trim()}`));
        });
      });
      writeFileSync(tmpEngine, extracted);
      const actualHash = binaryDigest(tmpEngine);
      if (actualHash !== expectedHash)
        throw Error(
          `引擎 SHA-256 校验失败（期望 ${expectedHash.slice(0, 12)}，实际 ${actualHash.slice(0, 12)}）`,
        );
      if (process.platform !== "win32") chmodSync(tmpEngine, 0o755);
      renameSync(tmpEngine, destEngine);
      return { path: destEngine, sha256: actualHash };
    } finally {
      for (const f of [tmpArchive, tmpEngine]) {
        try {
          if (existsSync(f)) unlinkSync(f);
        } catch {
          // Ignore temp cleanup failure.
        }
      }
    }
  })().finally(() => {
    engineInstalls.delete(key);
  });
  engineInstalls.set(key, task);
  return task;
}
class Worker {
  private sequence = 0;
  private pending = new Map<
    number,
    { done: (v: unknown) => void; fail: (e: Error) => void }
  >();
  private child: ChildProcessWithoutNullStreams;
  private stopped = false;
  constructor(
    dir: string,
    hash: string,
    private crashed: (e: Error) => void,
    shelfFirst: boolean,
    env?: Record<string, string>,
  ) {
    const exe = join(
      dir,
      process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine",
    );
    if (!existsSync(exe))
      throw new EngineInstallRequired(
        `缺少当前平台 (${process.platform}-${process.arch}) 的原生引擎文件: ${exe}`,
      );
    if (binaryDigest(exe) !== hash)
      throw new EngineInstallRequired(
        `引擎与插件版本不匹配 (${process.platform}-${process.arch})，请重新安装对应平台的完整包`,
      );
    if (process.platform !== "win32") {
      try {
        const mode = statSync(exe).mode;
        if ((mode & 0o111) === 0) chmodSync(exe, 0o755);
      } catch (e) {
        throw Error("原生引擎缺少可执行权限且无法修复: " + String(e));
      }
    }
    this.child = spawn(exe, shelfFirst ? ["--shelf-first"] : [], {
      cwd: dir,
      env: env ? { ...process.env, ...env } : process.env,
      windowsHide: true,
      stdio: "pipe",
    });
    const fail = (e: Error) => {
      if (!this.stopped) {
        this.close(e);
        this.crashed(e);
      }
    };
    this.child.once("error", fail);
    this.child.stdout.on("error", fail);
    this.child.stderr.on("error", fail);
    this.child.stdin.on("error", fail);
    this.child.once("exit", () => fail(Error("引擎已退出")));
    this.child.stderr.on("data", (line) =>
      console.warn("AniLink Lab", String(line)),
    );
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      try {
        const r = JSON.parse(line);
        const task = this.pending.get(r.id);
        if (!task) return;
        this.pending.delete(r.id);
        if (r.error) task.fail(Object.assign(Error(r.error), { code: r.code }));
        else task.done(r.value);
      } catch {
        fail(Error("引擎响应格式无效"));
      }
    });
  }
  call<K extends keyof Operations>(
    op: K,
    args: Operations[K][0],
  ): Promise<Operations[K][1]> {
    if (this.stopped) return Promise.reject(Error("引擎已停止"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const line = JSON.stringify({ ...args, id, op }) + "\n";
      const timer = setTimeout(() => {
        if (!this.stopped) {
          const error = Error("引擎超时");
          this.close(error);
          this.crashed(error);
        }
      }, 120000);
      this.pending.set(id, {
        done: (v) => {
          clearTimeout(timer);
          resolve(v as Operations[K][1]);
        },
        fail: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.child.stdin.write(line);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }
  close(e = Error("已停止")) {
    if (this.stopped) return;
    this.stopped = true;
    this.child.stdin.end();
    this.child.kill();
    for (const t of this.pending.values()) t.fail(e);
    this.pending.clear();
  }
}

// Retry pure reads once. Writes whose acknowledgement was lost require reconciliation.
export class Engine {
  private worker?: Worker;
  private restarting?: Promise<void>;
  private wake?: () => void;
  private stopped = false;
  private failures = 0;
  private sleeping = false;
  private inFlight = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private sleepLater() {
    if (this.stopped || !this.shelfFirst || this.inFlight || !this.worker)
      return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.inFlight || this.stopped) return;
      const worker = this.worker;
      this.worker = undefined;
      this.sleeping = true;
      worker?.close();
    }, this.idleMs);
  }
  constructor(
    private dir: string,
    private hash: string,
    private shelfFirst = false,
    private idleMs = 120000,
    private env?: Record<string, string>,
  ) {
    this.start();
  }
  private start() {
    const worker = new Worker(
      this.dir,
      this.hash,
      () => {
        if (worker !== this.worker || this.stopped) return;
        this.worker = undefined;
        this.recover().catch((e) => console.warn("AniLink", e));
      },
      this.shelfFirst,
      this.env,
    );
    this.worker = worker;
    this.sleeping = false;
    this.sleepLater();
  }
  private recover() {
    if (this.restarting) return this.restarting;
    this.restarting = (async () => {
      const delay = Math.min(15000, 250 * 2 ** Math.min(6, this.failures++));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      if (!this.stopped && !this.worker) this.start();
    })().finally(() => {
      this.restarting = undefined;
      this.wake = undefined;
    });
    return this.restarting;
  }
  async call<K extends keyof Operations>(
    op: K,
    args: Operations[K][0],
  ): Promise<Operations[K][1]> {
    clearTimeout(this.idleTimer);
    this.inFlight++;
    try {
      if (this.sleeping && !this.stopped) this.start();
      for (let attempt = 0; ; attempt++) {
        if (!this.worker && !this.stopped) await this.recover();
        const client = this.worker;
        if (!client || this.stopped) throw Error("引擎已停止");
        try {
          const result = await client.call(op, args);
          this.failures = 0;
          return result;
        } catch (e) {
          if (
            this.stopped ||
            client === this.worker ||
            attempt ||
            ![
              "shelfRead",
              "list",
              "bindings",
              "bindingsSince",
              "diagnostics",
              "health",
              "xml",
              "feed",
              "merge",
            ].includes(op)
          )
            throw e;
        }
      }
    } finally {
      this.inFlight--;
      this.sleepLater();
    }
  }
  close() {
    clearTimeout(this.idleTimer);
    this.stopped = true;
    this.wake?.();
    this.worker?.close();
    this.worker = undefined;
  }
}
