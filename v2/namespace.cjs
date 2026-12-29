const fs = require("node:fs");
// Build channel namespaces:
// - "lab": isolates CSS, webview sessions, device secrets, login tasks and qBittorrent rules for side-by-side testing.
// - "prod": preserves v1 production identity while isolating the login webview partition from defaultSession.
function createNamespace(channel = "lab") {
  const raw = fs.readFileSync("main.js", "utf8");
  if (channel === "prod") {
    const scope = (input) => input;
    const legacy = raw
      .replaceAll(
        "desktop.remote.session.defaultSession",
        'desktop.remote.session.fromPartition("persist:anilink-login")',
      )
      .replaceAll(
        "attr: { src: urls[service] }",
        'attr: { partition: "persist:anilink-login", src: urls[service] }',
      );
    if (
      legacy.includes("session.defaultSession") ||
      !legacy.includes('partition: "persist:anilink-login"') ||
      !legacy.includes('const VIEW = "anilink-dashboard"')
    )
      throw Error("prod namespace invalid");
    return { scope, legacy };
  }
  const scope = (input) =>
    input
      .replace(/\bal-/g, "al2-")
      .replaceAll("anilink-dashboard", "anilink-lab-dashboard");
  const legacy = scope(raw)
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
  return { scope, legacy };
}
const lab = createNamespace("lab");
module.exports = { createNamespace, scope: lab.scope, legacy: lab.legacy };
