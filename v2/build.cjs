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
  version: "2.0.0-alpha.1",
  description: "独立测试书架与本地媒体校验。仅处理测试目录。",
  isDesktopOnly: true,
};
fs.writeFileSync(dir + "/manifest.json", JSON.stringify(manifest, null, 2));
fs.copyFileSync("v2/styles.css", dir + "/styles.css");
esbuild.buildSync({
  entryPoints: ["v2/main.ts"],
  platform: "node",
  format: "cjs",
  bundle: true,
  target: "node20",
  external: ["obsidian"],
  outfile: dir + "/main.js",
  define: { ENGINE_HASH: JSON.stringify(hash) },
});
esbuild.buildSync({
  entryPoints: ["v2/test.ts"],
  platform: "node",
  bundle: true,
  outfile: "test-results/lab.cjs",
});
