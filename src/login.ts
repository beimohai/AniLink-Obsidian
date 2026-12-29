import { join, resolve } from "node:path";
import { existsSync, unlinkSync } from "node:fs";
import { binaryDigest } from "./engine";
declare const ANILINK_CHANNEL: string | undefined;
type LoginSettings = Pick<
  AniLinkData.State["settings"],
  "qbUrl" | "qbProfile" | "qbExe" | "downloadRoot"
>;
export function planLogin(
  dir: string,
  s: LoginSettings,
  feeds: string[],
  channel = typeof ANILINK_CHANNEL === "string" ? ANILINK_CHANNEL : "lab",
) {
  const isProd = channel === "prod";
  const eq = (a: string, b: string) =>
    resolve(a).toLowerCase() === resolve(b).toLowerCase();
  let qbUrl: URL;
  try {
    qbUrl = new URL(s.qbUrl || "");
  } catch {
    throw Error("qBittorrent 地址无效");
  }
  if (
    qbUrl.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(qbUrl.hostname) ||
    !qbUrl.port
  )
    throw Error("独立后台服务仅支持本机回环 qBittorrent WebUI");
  if (
    !isProd &&
    (qbUrl.hostname !== "127.0.0.1" ||
      qbUrl.port !== "49187" ||
      !s.qbProfile ||
      !eq(s.qbProfile, join(dir, "qb-profile")) ||
      !s.downloadRoot ||
      !eq(s.downloadRoot, join(dir, "media")))
  )
    throw Error("测试版仅支持端口 49187、独立 qb-profile 和 media 目录");
  if (
    !s.qbExe ||
    (s.qbExe.split(/[\\/]/).pop() || "").toLowerCase() !== "qbittorrent.exe" ||
    /["\r\n]/.test(s.qbExe)
  )
    throw Error("请先选择 qBittorrent 程序");
  if (s.qbProfile && /["\r\n]/.test(s.qbProfile))
    throw Error("qBittorrent 配置目录包含非法字符");
  const origins = [
    ...new Set(
      feeds
        .map((feed) => new URL(feed))
        .map((url) => {
          if (url.protocol !== "https:" || url.username || url.password)
            throw Error("独立服务需要 HTTPS 订阅源");
          return url.origin;
        }),
    ),
  ];
  const originsArg = origins.length ? origins.join(",") : "-";
  const target = join(dir, "anilink-engine.exe");
  if (!isProd && origins.length <= 1) {
    return {
      target,
      cwd: dir,
      args: '--lab-login "' + resolve(s.qbExe) + '" ' + originsArg,
      description: "AniLink Lab 独立下载服务",
    };
  }
  const profileArg = s.qbProfile ? '"' + resolve(s.qbProfile) + '"' : "-";
  return {
    target,
    cwd: dir,
    args:
      '--login "' +
      resolve(s.qbExe) +
      '" ' +
      qbUrl.origin +
      " " +
      profileArg +
      " " +
      originsArg,
    description: isProd ? "AniLink 独立下载服务" : "AniLink Lab 独立下载服务",
  };
}
export function configureLogin(
  dir: string,
  s: LoginSettings,
  feeds: string[],
  hash: string,
  enabled: boolean,
  channel = typeof ANILINK_CHANNEL === "string" ? ANILINK_CHANNEL : "lab",
) {
  if (process.platform !== "win32" || !process.env.APPDATA)
    throw Error("仅支持 Windows 登录调度");
  const prefix = channel === "prod" ? "AniLink" : "AniLinkLab";
  const shortcut = prefix + "-downloads.lnk";
  const file = join(
    process.env.APPDATA,
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Startup",
    shortcut,
  );
  const shell = require("electron").shell;
  if (existsSync(file)) {
    const old = shell.readShortcutLink(file);
    const oldTarget = resolve(old.target || "").toLowerCase();
    const expectedTarget = resolve(dir, "anilink-engine.exe").toLowerCase();
    const isLegacyPs =
      oldTarget.endsWith("\\powershell.exe") &&
      String(old.args || "").includes("download-scheduler.ps1") &&
      String(old.args || "")
        .toLowerCase()
        .includes(resolve(dir).toLowerCase());
    if (oldTarget !== expectedTarget && !isLegacyPs)
      throw Error("检测到其他仓库或外部登录任务，未改动");
    if (!enabled) {
      unlinkSync(file);
      return;
    }
  }
  if (!enabled) return;
  const plan = planLogin(dir, s, feeds, channel);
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
