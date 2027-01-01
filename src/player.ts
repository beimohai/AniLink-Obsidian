declare const fs: typeof import("node:fs/promises"),
  path: typeof import("node:path"),
  spawn: typeof import("node:child_process").spawn,
  Notice: typeof import("obsidian").Notice;
declare const C: {
  remoteMediaStore(settings: AniLinkData.Settings): string;
  record(state: AniLinkData.State, message: string): void;
  playerLaunch(
    exe: string,
    platform: string,
    file: string,
    extras: string[],
  ): { command: string; args: string[] };
};
interface Host {
  disposed?: boolean;
  state: AniLinkData.State;
  localPlayerName(): string;
  preferredDandanSubtitle(
    file: string,
    exe: string,
  ): Promise<string | undefined>;
  persist(): Promise<void>;
  notify(key: string, text: string): void;
}
export function playerLabel(executable: string) {
  const name = String(executable || "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(exe|app)$/i, "");
  if (/^dandanplay/i.test(name)) return "弹弹play";
  if (/^potplayer/i.test(name)) return "PotPlayer";
  if (/^vlc$/i.test(name)) return "VLC";
  if (/^mpv$/i.test(name)) return "mpv";
  return name || "播放器";
}
export async function playLocal(
  this: Host,
  s: AniLinkData.Show,
  e: AniLinkData.Episode,
  f: AniLinkData.MediaFile,
  showOpenedNotice = true,
  danmakuPath?: string,
) {
  if (s.demo) {
    new Notice("这是演练文件，不会启动真实播放器");
    return;
  }
  const info = await fs.stat(f.path);
  if (!info.isFile()) throw Error("媒体路径不是有效视频文件");
  const exe = this.state.settings.playerExe;
  if (!exe || !path.isAbsolute(exe))
    throw Error("请先在连接设置中填写播放器可执行文件的绝对路径");
  await fs.access(exe);
  const files = [];
  if (process.platform === "win32" && this.localPlayerName() === "弹弹play") {
    if (danmakuPath) files.push(danmakuPath);
    try {
      const subtitle = await this.preferredDandanSubtitle(f.path, exe);
      if (subtitle) files.push(subtitle);
    } catch (error) {
      C.record(this.state, "自动选择字幕失败：" + String(error));
    }
  }
  if (this.disposed) return;
  if (f.remotePath && f.remoteStore !== C.remoteMediaStore(this.state.settings))
    throw Error("远程媒体库已切换，已取消播放");
  const launch = C.playerLaunch(exe, process.platform, f.path, files);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const child = spawn(launch.command, launch.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      if (signal || code !== 0) {
        settled = true;
        reject(Error(`播放器启动失败（${signal || "退出码 " + code}）`));
      } else if (launch.command === "open") {
        settled = true;
        resolve();
      }
    });
    child.once("spawn", () => {
      if (launch.command === "open") return;
      const timer = (typeof window !== "undefined" && typeof window.setTimeout === "function" ? window : { setTimeout, clearTimeout }).setTimeout(() => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve();
      }, 200);
      if (typeof timer !== "number") timer.unref?.();
    });
  });
  if (this.disposed) return;
  C.record(
    this.state,
    `已交给${this.localPlayerName()}：${s.title} 第 ${e.sort} 集`,
  );
  await this.persist();
  if (showOpenedNotice)
    this.notify("playback", "已打开" + this.localPlayerName());
}
