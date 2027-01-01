import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { requestUrl } from "obsidian";

// imageio-ffmpeg 0.8.2 macOS wheels. Pin the archive and extracted program independently.
const builds = {
  arm64: {
    path: "dc/4d/6dd3d55215c69761ffcdd5042ac761cc8b70f2777f363e0e7850336523d0/imageio_ffmpeg-0.8.2-py3-none-macosx_12_0_arm64.whl",
    archive: "113f7c0b6ea4bbc67005ddb0d8b63ed27a35b01c13c79ea9c459442f627aa4f3",
    member: "ffmpeg-macos-aarch64-v9.0",
    digest: "591260c945d0eef150e3bf82b0ef988bd36a9cecc18ff05d6679617159f0a95e",
  },
  x64: {
    path: "9a/ba/3fec33193ac1ac28eb1a096d753955fa1db6cb09affc9eb935f3f6abbb2f/imageio_ffmpeg-0.8.2-py3-none-macosx_10_13_x86_64.whl",
    archive: "f9cbd6416cf0238f0e94167d91b3326b22d4588eeae1fd788c2e7cac9fc0c7c5",
    member: "ffmpeg-macos-x86_64-v9.0.2",
    digest: "a45b462cf91ed89148ae218c4577e30896485d7a6792c3673bcf5f823fa01b63",
  },
};
const run = promisify(execFile);
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
async function works(file: string) {
  try {
    const { stdout } = await run(file, ["-version"], { timeout: 5000 });
    return stdout.startsWith("ffmpeg version");
  } catch {
    return false;
  }
}
export class MacFFmpeg {
  private pending?: Promise<string>;
  private found?: { path: string; info: import("node:fs").Stats };
  private retryAt = 0;
  readonly enginePath = [...new Set([
    ...(process.env.PATH || "/usr/bin:/bin").split(":").filter(p => p.startsWith("/")),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ])].join(":");
  constructor(private appDir: string) {}

  async resolve(manual = false): Promise<string> {
    if (this.pending) return this.pending;
    this.pending = this.prepare(manual).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async prepare(manual: boolean) {
    const home = homedir();
    const arch = process.arch;
    if (this.found && !manual) {
      const cached = this.found;
      const info = await stat(cached.path).catch(() => null);
      if (info?.isFile() && info.dev === cached.info.dev && info.ino === cached.info.ino &&
          info.mtimeMs === cached.info.mtimeMs && info.ctimeMs === cached.info.ctimeMs &&
          info.mode === cached.info.mode)
        return cached.path;
    }
    this.found = undefined;
    const dirs = new Set([
      ...this.enginePath.split(":"),
      "/usr/local/ffmpeg/bin",
      "/opt/ffmpeg/bin",
      join(home, "ffmpeg/bin"),
      "/opt/local/bin",
      "/opt/homebrew/opt/ffmpeg/bin",
      "/usr/local/opt/ffmpeg/bin",
      join(home, ".local/bin"),
      join(home, "bin"),
      "/Applications",
      join(home, "Applications"),
    ]);
    const remember = async (path: string) => {
      this.found = { path, info: await stat(path) };
      return path;
    };
    for (const dir of dirs) {
      const file = join(dir, "ffmpeg");
      if ((await stat(file).catch(() => null))?.isFile() && (await works(file)))
        return remember(file);
    }
    if (arch !== "arm64" && arch !== "x64")
      throw Error("未找到适用于当前架构的 FFmpeg");
    const build = builds[arch];
    const dir = join(
      home,
      "Library/Application Support",
      this.appDir,
      "tools",
      arch,
    );
    const file = join(dir, "ffmpeg");
    if (!manual && Date.now() < this.retryAt)
      throw Error("FFmpeg 暂不可用，可在设置中重试");
    const tmp = join(dir, randomUUID());
    const archive = tmp + ".whl";
    try {
      const local = await readFile(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (local && hash(local) === build.digest) {
        if (await works(file)) return remember(file);
        await chmod(file, 0o755);
        if (await works(file)) return remember(file);
      }
      await mkdir(dir, { recursive: true });
      let timer: number | undefined;
      const res = await Promise.race([
        requestUrl({
          url: "https://files.pythonhosted.org/packages/" + build.path,
          throw: false,
        }),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(
            () => reject(Error("下载 FFmpeg 超时")),
            90000,
          );
        }),
      ]).finally(() => window.clearTimeout(timer));
      if (res.status !== 200)
        throw Error("下载 FFmpeg 失败，HTTP " + res.status);
      const bytes = Buffer.from(res.arrayBuffer);
      if (hash(bytes) !== build.archive) throw Error("FFmpeg 安装包校验失败");
      await writeFile(archive, bytes, { flag: "wx" });
      const { stdout } = await run(
        "/usr/bin/unzip",
        ["-p", archive, "imageio_ffmpeg/binaries/" + build.member],
        { encoding: "buffer", timeout: 60000, maxBuffer: 100 * 1024 * 1024 },
      );
      if (hash(stdout) !== build.digest) throw Error("FFmpeg 程序校验失败");
      await writeFile(tmp, stdout, { mode: 0o755, flag: "wx" });
      if (!(await works(tmp)))
        throw Error("FFmpeg 无法启动，请检查 macOS 版本及执行权限");
      await rename(tmp, file);
      return remember(file);
    } catch (e) {
      this.retryAt = Date.now() + 300000;
      throw e;
    } finally {
      await Promise.all([archive, tmp].map((f) => unlink(f).catch(() => {})));
    }
  }
}
