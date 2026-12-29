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
  version: "2.0.0-alpha.21",
  description: "完整追番中心、独立设置与 Rust 媒体引擎。",
  isDesktopOnly: false,
};
fs.writeFileSync(dir + "/manifest.json", JSON.stringify(manifest, null, 2));
const { scope, legacy } = require("./namespace.cjs");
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
    external: ["electron"],
    platform: "node",
    bundle: true,
    outfile: "test-results/lab.cjs",
  });
}
build().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
