const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  esbuild = require("esbuild");
const argChannel = process.argv.includes("--prod")
  ? "prod"
  : process.argv.includes("--lab")
    ? "lab"
    : process.env.ANILINK_CHANNEL || "lab";
if (argChannel !== "prod" && argChannel !== "lab")
  throw Error("invalid build channel: " + argChannel);
const isProd = argChannel === "prod";
const dir = isProd ? "dist" : "lab-dist";
fs.mkdirSync(dir, { recursive: true });
const name = "anilink-engine" + (process.platform === "win32" ? ".exe" : "");
const file = path.join(dir, name);
let hash = "";
const engineHashes = process.env.ANILINK_ENGINE_HASHES
  ? JSON.parse(process.env.ANILINK_ENGINE_HASHES)
  : {};
const nativeBin = "native/target/release/" + name;
if (fs.existsSync(nativeBin)) {
  fs.copyFileSync(nativeBin, file);
  if (process.platform !== "win32") fs.chmodSync(file, 0o755);
  hash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
  engineHashes[`${process.platform}-${process.arch}`] = hash;
} else if (Object.keys(engineHashes).length) {
  hash =
    engineHashes[`${process.platform}-${process.arch}`] ||
    Object.values(engineHashes)[0];
} else {
  throw Error("missing native engine binary: " + nativeBin);
}
const baseManifest = require("../manifest.json");
const manifest = isProd
  ? {
      ...baseManifest,
      version: process.env.ANILINK_VERSION || baseManifest.version,
      isDesktopOnly: false,
    }
  : {
      ...baseManifest,
      id: "anilink-lab",
      name: "AniLink 2.0 · 测试版",
      version: "2.0.0-alpha.23",
      description: "完整追番中心、独立设置与 Rust 媒体引擎。",
      isDesktopOnly: false,
    };
fs.writeFileSync(dir + "/manifest.json", JSON.stringify(manifest, null, 2));
const { createNamespace } = require("./namespace.cjs");
const { scope, legacy } = createNamespace(argChannel);
fs.writeFileSync(
  dir + "/styles.css",
  scope(
    fs.readFileSync("styles.css", "utf8") +
      "\n" +
      fs.readFileSync("v2/styles.css", "utf8"),
  ),
);
const compatibility = require("./classes.cjs")(legacy);
const defines = {
  ENGINE_HASH: JSON.stringify(hash),
  ENGINE_HASHES: JSON.stringify(engineHashes),
  ANILINK_CHANNEL: JSON.stringify(argChannel),
  ANILINK_PLUGIN_ID: JSON.stringify(manifest.id),
  ANILINK_VIEW_TYPE: JSON.stringify(
    isProd ? "anilink-dashboard" : "anilink-lab-dashboard",
  ),
  ANILINK_WEB_TYPE: JSON.stringify(isProd ? "anilink-web" : "anilink-lab-web"),
  ANILINK_WEB_PARTITION: JSON.stringify(
    isProd ? "persist:anilink-login" : "persist:anilink-lab-login",
  ),
  ANILINK_CSS_PREFIX: JSON.stringify(isProd ? "al-" : "al2-"),
  ANILINK_APP_DIR: JSON.stringify(isProd ? "AniLink" : "AniLinkLab"),
};
async function build() {
  await esbuild.build({
    entryPoints: ["v2/entry.cjs"],
    platform: "node",
    format: "cjs",
    bundle: true,
    target: "node20",
    outfile: dir + "/main.js",
    external: ["obsidian", "electron"],
    define: defines,
    minifySyntax: true,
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
  if (!isProd) {
    esbuild.buildSync({
      entryPoints: ["v2/test.ts"],
      external: ["electron"],
      platform: "node",
      bundle: true,
      define: defines,
      outfile: "test-results/lab.cjs",
    });
  }
}
build().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
