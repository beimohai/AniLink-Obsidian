import { join, resolve } from "node:path";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { binaryDigest } from "./engine";
declare const ANILINK_CHANNEL: string | undefined;
type LoginSettings = Pick<
  AniLinkData.State["settings"],
  "qbUrl" | "qbProfile" | "qbExe" | "downloadRoot"
>;
export type LoginPlan = {
  target: string;
  cwd: string;
  args: string;
  argv: string[];
  description: string;
};
function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function desktopExecArg(arg: string) {
  if (!/[\s"\\$`]/.test(arg)) return arg;
  return '"' + arg.replace(/([\\"$`])/g, "\\$1") + '"';
}
export function renderLaunchAgentPlist(label: string, plan: LoginPlan) {
  const programArgs = [plan.target, ...plan.argv]
    .map((item) => `    <string>${xmlEscape(item)}</string>`)
    .join("\n");
  return (
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key>",
      `  <string>${xmlEscape(label)}</string>`,
      "  <key>ProgramArguments</key>",
      "  <array>",
      programArgs,
      "  </array>",
      "  <key>WorkingDirectory</key>",
      `  <string>${xmlEscape(plan.cwd)}</string>`,
      "  <key>RunAtLoad</key>",
      "  <true/>",
      "  <key>StandardOutPath</key>",
      "  <string>/dev/null</string>",
      "  <key>StandardErrorPath</key>",
      "  <string>/dev/null</string>",
      "</dict>",
      "</plist>",
    ].join("\n") + "\n"
  );
}
export function renderDesktopEntry(plan: LoginPlan) {
  const execLine = [plan.target, ...plan.argv].map(desktopExecArg).join(" ");
  return (
    [
      "[Desktop Entry]",
      "Type=Application",
      "Version=1.0",
      `Name=${plan.description}`,
      `Comment=${plan.description}`,
      `Exec=${execLine}`,
      `Path=${plan.cwd}`,
      "Terminal=false",
      "X-GNOME-Autostart-enabled=true",
      `X-AniLink-Vault=${plan.cwd}`,
    ].join("\n") + "\n"
  );
}
export function planLogin(
  dir: string,
  s: LoginSettings,
  feeds: string[],
  channel = typeof ANILINK_CHANNEL === "string" ? ANILINK_CHANNEL : "lab",
  platform = process.platform,
): LoginPlan {
  const isProd = channel === "prod";
  const eq = (a: string, b: string) => platform === "win32"
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);
  let qbUrl: URL;
  try {
    qbUrl = new URL(s.qbUrl || "");
  } catch {
    throw Error("qBittorrent 地址无效");
  }
  if (
    qbUrl.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(qbUrl.hostname) ||
    qbUrl.username || qbUrl.password || qbUrl.search || qbUrl.hash ||
    qbUrl.pathname !== "/" || !Number(qbUrl.port)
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
  const qbBase = (s.qbExe ? s.qbExe.split(/[\\/]/).pop() || "" : "").toLowerCase();
  const validQb =
    qbBase === "qbittorrent.exe" ||
    qbBase === "qbittorrent" ||
    qbBase === "qbittorrent.app";
  if (!s.qbExe || !validQb || /["\r\n]/.test(s.qbExe))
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
  const target = join(
    dir,
    platform === "win32" ? "anilink-engine.exe" : "anilink-engine",
  );
  const resolvedExe = resolve(s.qbExe);
  if (!isProd && origins.length <= 1) {
    return {
      target,
      cwd: dir,
      args: '--lab-login "' + resolvedExe + '" ' + originsArg,
      argv: ["--lab-login", resolvedExe, originsArg],
      description: "AniLink Lab 独立下载服务",
    };
  }
  const resolvedProfile = s.qbProfile ? resolve(s.qbProfile) : "-";
  const profileArg = s.qbProfile ? '"' + resolvedProfile + '"' : "-";
  return {
    target,
    cwd: dir,
    args:
      '--login "' +
      resolvedExe +
      '" ' +
      qbUrl.origin +
      " " +
      profileArg +
      " " +
      originsArg,
    argv: ["--login", resolvedExe, qbUrl.origin, resolvedProfile, originsArg],
    description: isProd ? "AniLink 独立下载服务" : "AniLink Lab 独立下载服务",
  };
}
// Only touch the exact LaunchAgent format emitted here. Unrecognized files
// (including symlinks and plists without an owner) belong to someone else.
function ownsLaunchAgent(file: string, label: string, cwd: string) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const text = readFileSync(file, "utf8");
  const args = text.match(/<array>\s*([\s\S]*?)\s*<\/array>/)?.[1] || "";
  const values = [...args.matchAll(/<string>([^<]*)<\/string>/g)].map((m) =>
    m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&"),
  );
  const [target, ...argv] = values;
  if (target !== join(cwd, "anilink-engine") ||
      !((argv[0] === "--login" && argv.length === 5) ||
        (argv[0] === "--lab-login" && argv.length === 3))) return false;
  return text === renderLaunchAgentPlist(label, { target, cwd, argv, args: "", description: "" });
}
function ownsDesktopEntry(file: string, cwd: string) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const field = (key: string) => {
    const rows = lines.filter(line => line.startsWith(key + "="));
    return rows.length === 1 ? rows[0].slice(key.length + 1) : undefined;
  };
  const command = field("Exec");
  const target = desktopExecArg(join(cwd, "anilink-engine"));
  return lines[0] === "[Desktop Entry]" && field("Type") === "Application" &&
    field("Path") === cwd && field("X-AniLink-Vault") === cwd &&
    !!command && ["--login", "--lab-login"].some(flag =>
      command.startsWith(target + " " + flag + " "));
}
function ownsShortcut(file: string, cwd: string) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    const link = require("electron").shell.readShortcutLink(file);
    const target = resolve(link.target).toLowerCase();
    if (target === join(cwd, "anilink-engine.exe").toLowerCase())
      return !!link.cwd && resolve(link.cwd).toLowerCase() === cwd.toLowerCase() &&
        /^--(?:lab-)?login /.test(link.args);
    const script = /^-NoProfile -WindowStyle Hidden -File "([^"]+)" -Once$/i.exec(link.args);
    return target.endsWith("\\powershell.exe") && !!script &&
      resolve(script[1]).toLowerCase() === join(cwd, "download-scheduler.ps1").toLowerCase();
  } catch {
    return false;
  }
}
export function isLoginConfigured(
  dir: string,
  channel = typeof ANILINK_CHANNEL === "string" ? ANILINK_CHANNEL : "lab",
  platform = process.platform,
): boolean {
  const resolvedDir = resolve(dir);
  if (platform === "darwin") {
    const home = process.env.HOME;
    if (!home) return false;
    const label = `com.beimohai.${channel === "prod" ? "anilink" : "anilink-lab"}.downloads`;
    const plistPath = join(home, "Library", "LaunchAgents", `${label}.plist`);
    return ownsLaunchAgent(plistPath, label, resolvedDir);
  }
  if (platform === "linux") {
    const configHome =
      process.env.XDG_CONFIG_HOME ||
      (process.env.HOME ? join(process.env.HOME, ".config") : "");
    if (!configHome) return false;
    const desktopPath = join(
      configHome,
      "autostart",
      `${channel === "prod" ? "anilink" : "anilink-lab"}-downloads.desktop`,
    );
    return ownsDesktopEntry(desktopPath, resolvedDir);
  }
  if (platform === "win32" && process.env.APPDATA) {
    const prefix = channel === "prod" ? "AniLink" : "AniLinkLab";
    const file = join(
      process.env.APPDATA,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Startup",
      prefix + "-downloads.lnk",
    );
    return ownsShortcut(file, resolvedDir);
  }
  return false;
}
export function configureLogin(
  dir: string,
  s: LoginSettings,
  feeds: string[],
  hash: string,
  enabled: boolean,
  channel = typeof ANILINK_CHANNEL === "string" ? ANILINK_CHANNEL : "lab",
) {
  const resolvedDir = resolve(dir);
  if (process.platform === "darwin") {
    const home = process.env.HOME;
    if (!home) throw Error("缺少 HOME 环境变量，无法配置 macOS 登录调度");
    const label = `com.beimohai.${channel === "prod" ? "anilink" : "anilink-lab"}.downloads`;
    const agentsDir = join(home, "Library", "LaunchAgents");
    const plistPath = join(agentsDir, `${label}.plist`);
    if (lstatSync(plistPath, { throwIfNoEntry: false })) {
      if (!ownsLaunchAgent(plistPath, label, resolvedDir))
        throw Error("检测到其他仓库或外部登录任务，未改动");
      if (!enabled) {
        const listed = spawnSync("launchctl", ["list", label], {
          stdio: "ignore",
        });
        if (!listed.error && listed.status === 0) {
          const rm = spawnSync("launchctl", ["remove", label], {
            encoding: "utf8",
          });
          if (rm.error) throw rm.error;
          if (rm.status !== 0)
            throw Error(
              `移除 macOS LaunchAgent 失败 (${rm.status}): ${(rm.stderr || "").trim()}`,
            );
        }
        unlinkSync(plistPath);
        return;
      }
    }
    if (!enabled) return;
    const plan = planLogin(resolvedDir, s, feeds, channel, "darwin");
    if (!existsSync(s.qbExe) || binaryDigest(plan.target) !== hash)
      throw Error("下载器不存在或引擎版本不匹配");
    mkdirSync(agentsDir, { recursive: true });
    // Register LaunchAgent plist for next login without forcing immediate RunAtLoad execution.
    writeFileSync(plistPath, renderLaunchAgentPlist(label, plan), "utf8");
    return;
  }
  if (process.platform === "linux") {
    const configHome =
      process.env.XDG_CONFIG_HOME ||
      (process.env.HOME ? join(process.env.HOME, ".config") : "");
    if (!configHome) throw Error("缺少配置目录环境变量，无法配置 Linux 登录调度");
    const autostartDir = join(configHome, "autostart");
    const desktopPath = join(
      autostartDir,
      `${channel === "prod" ? "anilink" : "anilink-lab"}-downloads.desktop`,
    );
    if (lstatSync(desktopPath, { throwIfNoEntry: false })) {
      if (!ownsDesktopEntry(desktopPath, resolvedDir))
        throw Error("检测到其他仓库或外部登录任务，未改动");
      if (!enabled) {
        unlinkSync(desktopPath);
        return;
      }
    }
    if (!enabled) return;
    const plan = planLogin(resolvedDir, s, feeds, channel, "linux");
    if (!existsSync(s.qbExe) || binaryDigest(plan.target) !== hash)
      throw Error("下载器不存在或引擎版本不匹配");
    mkdirSync(autostartDir, { recursive: true });
    writeFileSync(desktopPath, renderDesktopEntry(plan), "utf8");
    return;
  }
  if (process.platform !== "win32" || !process.env.APPDATA)
    throw Error("当前系统不支持登录调度");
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
  if (lstatSync(file, { throwIfNoEntry: false })) {
    if (!ownsShortcut(file, resolvedDir))
      throw Error("检测到其他仓库或外部登录任务，未改动");
    if (!enabled) {
      unlinkSync(file);
      return;
    }
  }
  if (!enabled) return;
  const plan = planLogin(dir, s, feeds, channel, "win32");
  if (!existsSync(s.qbExe) || binaryDigest(plan.target) !== hash)
    throw Error("下载器不存在或引擎版本不匹配");
  if (
    !require("electron").shell.writeShortcutLink(
      file,
      existsSync(file) ? "replace" : "create",
      plan,
    )
  )
    throw Error("写入登录任务失败");
}
