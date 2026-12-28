const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  esbuild = require("esbuild");
const dir = "lab-dist";
fs.mkdirSync(dir, { recursive: true });
const name = "anilink-engine" + (process.platform === "win32" ? ".exe" : "");
const file = path.join(dir, name);
fs.copyFileSync("native/target/release/" + name, file);
const hash = crypto
  .createHash("sha256")
  .update(fs.readFileSync(file))
  .digest("hex");
const manifest = {
  ...require("../manifest.json"),
  id: "anilink-lab",
  name: "AniLink 2.0 · 测试版",
  version: "2.0.0-alpha.16",
  description: "完整追番中心、独立设置与 Rust 媒体引擎。",
  isDesktopOnly: false,
};
fs.writeFileSync(dir + "/manifest.json", JSON.stringify(manifest, null, 2));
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
fs.writeFileSync(
  dir + "/styles.css",
  scope(fs.readFileSync("styles.css", "utf8")) +
    "\n" +
    fs.readFileSync("v2/styles.css", "utf8"),
);
const compatibility = require("./classes.cjs")(legacy);
async function build() {
  await esbuild.build({
    entryPoints: ["v2/entry.cjs"],
    platform: "node",
    format: "cjs",
    bundle: true,
    target: "node20",
    outfile: dir + "/main.js",
    external: ["obsidian", "electron"],
    define: { ENGINE_HASH: JSON.stringify(hash) },
    plugins: [
      {
        name: "legacy-adapter",
        setup(api) {
          api.onResolve({ filter: /^anilink:legacy$/ }, () => ({
            path: "legacy",
            namespace: "compat",
          }));
          api.onLoad({ filter: /.*/, namespace: "compat" }, () => ({
            contents:
              compatibility +
              "\nmodule.exports={Base:module.exports,core:C,Connections,Dashboard,MobileDashboard};",
            loader: "js",
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  esbuild.buildSync({
    entryPoints: ["v2/test.ts"],
    platform: "node",
    bundle: true,
    outfile: "test-results/lab.cjs",
  });
}
build().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
