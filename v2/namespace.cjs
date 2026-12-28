const fs = require("node:fs");
// Reuse the production implementation, keeping CSS, webview sessions, device
// secrets, login tasks and qBittorrent namespaces separate for side-by-side use.
const scope = (input) =>
  input
    .replace(/\bal-/g, "al2-")
    .replaceAll("anilink-dashboard", "anilink-lab-dashboard");
const legacy = scope(fs.readFileSync("main.js", "utf8"))
  .replaceAll("anilink-mobile-", "anilink-lab-mobile-")
  .replaceAll("anilink-logo", "anilink-lab-logo")
  .replaceAll("persist:anilink-", "persist:anilink-lab-")
  .replaceAll(
    "desktop.remote.session.defaultSession",
    'desktop.remote.session.fromPartition("persist:anilink-lab-login")',
  )
  .replaceAll(
    "attr: { src: urls[service] }",
    'attr: { partition: "persist:anilink-lab-login", src: urls[service] }',
  )
  .replaceAll("anilink-preview-v2", "anilink-lab-preview-v2")
  .replaceAll("anilink-subtitles", "anilink-lab-subtitles")
  .replaceAll("AniLink-downloads.lnk", "AniLinkLab-downloads.lnk")
  .replaceAll("AniLinkDownloadScheduler", "AniLinkLabDownloadScheduler")
  .replaceAll("AniLink*", "LabAniLink-*")
  .replaceAll("AniLink\\\\services", "AniLinkLab\\\\services")
  .replaceAll('os.homedir(), "AniLink"', 'os.homedir(), "AniLinkLab"')
  .replaceAll(
    'process.env.LOCALAPPDATA, "AniLink"',
    'process.env.LOCALAPPDATA, "AniLinkLab"',
  )
  .replace(/AniLink-(?=\$\{|\\d|\(\\d|SingleEpisode)/g, "LabAniLink-")
  .replaceAll('打开 AniLink"', '打开 AniLink 2.0 测试版"')
  .replace('return "AniLink";', 'return "AniLink 2.0 · 测试";');
if (
  !legacy.includes('os.homedir(), "AniLinkLab"') ||
  legacy.includes("AniLink-downloads.lnk") ||
  legacy.includes("session.defaultSession") ||
  !legacy.includes('partition: "persist:anilink-lab-login"') ||
  !legacy.includes('const VIEW = "anilink-lab-dashboard"')
)
  throw Error("lab namespace missing");
module.exports = { scope, legacy };
