import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
type Operations = {
  scan: [{}, { added: number; removed: number; count: number }];
  list: [{}, Files];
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
    { source: string; target: string; verify: boolean },
    { offsetSeconds: number; verified: boolean },
  ];
};
export class Engine {
  private sequence = 0;
  private pending = new Map<
    number,
    { done: (v: unknown) => void; fail: (e: Error) => void }
  >();
  private child: ChildProcessWithoutNullStreams;
  private stopped = false;
  constructor(dir: string, hash: string) {
    const exe = join(
      dir,
      process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine",
    );
    if (createHash("sha256").update(readFileSync(exe)).digest("hex") !== hash)
      throw Error("引擎与插件版本不匹配");
    this.child = spawn(exe, [], { cwd: dir, windowsHide: true, stdio: "pipe" });
    const fail = (e: Error) => this.close(e);
    this.child.once("error", fail);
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
        if (r.error) task.fail(Error(r.error));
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
      const timer = setTimeout(() => this.close(Error("引擎超时")), 120000);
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
