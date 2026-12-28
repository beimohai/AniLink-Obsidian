import { join, resolve, basename } from "node:path";
import { existsSync, unlinkSync } from "node:fs";
import { binaryDigest } from "./engine";
type LoginSettings = Pick<
  AniLinkData.State["settings"],
  "qbUrl" | "qbProfile" | "qbExe" | "downloadRoot"
>;
export function planLogin(dir: string, s: LoginSettings, feeds: string[]) {
  const eq = (a: string, b: string) =>
    resolve(a).toLowerCase() === resolve(b).toLowerCase();
  if (
    !/^http:\/\/127\.0\.0\.1:49187\/?$/.test(s.qbUrl) ||
    !s.qbProfile ||
    !eq(s.qbProfile, join(dir, "qb-profile")) ||
    !s.downloadRoot ||
    !eq(s.downloadRoot, join(dir, "media"))
  )
    throw Error("仅支持测试端口 49187、独立 qb-profile 和 media 目录");
  if (
    !s.qbExe ||
    basename(s.qbExe).toLowerCase() !== "qbittorrent.exe" ||
    /["\r\n]/.test(s.qbExe)
  )
    throw Error("请先选择 qBittorrent 程序");
  const origins = new Set(
    feeds
      .map((feed) => new URL(feed))
      .map((url) => {
        if (url.protocol !== "https:" || url.username || url.password)
          throw Error("独立服务需要 HTTPS 订阅源");
        return url.origin;
      }),
  );
  if (origins.size > 1) throw Error("独立服务目前仅支持同一来源的订阅");
  return {
    target: join(dir, "anilink-engine.exe"),
    cwd: dir,
    args: '--lab-login "' + resolve(s.qbExe) + '" ' + ([...origins][0] || "-"),
    description: "AniLink Lab 独立下载服务",
  };
}
export function configureLogin(
  dir: string,
  s: LoginSettings,
  feeds: string[],
  hash: string,
  enabled: boolean,
) {
  if (process.platform !== "win32" || !process.env.APPDATA)
    throw Error("仅支持 Windows 登录调度");
  const file = join(
    process.env.APPDATA,
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Startup",
    "AniLinkLab-downloads.lnk",
  );
  const shell = require("electron").shell;
  if (existsSync(file)) {
    const old = shell.readShortcutLink(file);
    if (
      resolve(old.target).toLowerCase() !==
      resolve(dir, "anilink-engine.exe").toLowerCase()
    )
      throw Error("检测到其他登录任务，未改动");
    if (!enabled) {
      unlinkSync(file);
      return;
    }
  }
  if (!enabled) return;
  const plan = planLogin(dir, s, feeds);
  if (!existsSync(s.qbExe) || binaryDigest(plan.target) !== hash)
    throw Error("下载器不存在或引擎版本不匹配");
  if (
    !shell.writeShortcutLink(
      file,
      existsSync(file) ? "replace" : "create",
      plan,
    )
  )
    throw Error("写入登录任务失败");
}
