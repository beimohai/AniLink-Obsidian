"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  esbuild = require("esbuild");

const CORE_MODULES = [
  "src/core/ui.ts",
  "src/core/dashboard.ts",
  "src/core/plugin.ts",
  "src/core/connections.ts",
  "src/core/external-clients.ts",
  "src/core/helpers.ts",
  "src/core/mobile.ts",
];

function stripLicense(source) {
  return source.replace(/^\/\*[\s\S]*?\*\/\s*/, "");
}

function buildBase() {
  const deviceSource = fs.readFileSync("src/device.ts", "utf8");
  const deviceModule = esbuild.transformSync(deviceSource, {
    loader: "ts",
    format: "cjs",
    target: "es2022",
    platform: "browser",
  }).code;
  const releaseDate = JSON.parse(
    fs.readFileSync("package.json", "utf8"),
  ).releaseDate;
  // Use the same strict domain rules in the desktop/mobile bundle and native engine.
  const shared = esbuild
    .transformSync(
      ["src/shared.ts", "src/clients.ts"]
        .map((name) => fs.readFileSync(name, "utf8"))
        .join("\n"),
      {
        loader: "ts",
        target: "es2022",
        format: "esm",
      },
    )
    .code.replace(/export \{[^}]*\};\s*$/, "");
  const core = fs
    .readFileSync("core.js", "utf8")
    .replace(/\r\n?/g, "\n")
    .replace(
      /\/\/ BEGIN GENERATED SHARED TS[^]*?\/\/ END GENERATED SHARED TS/,
      () =>
        "// BEGIN GENERATED SHARED TS — edit src/shared.ts and src/clients.ts\n" +
        shared +
        "// END GENERATED SHARED TS",
    );
  fs.writeFileSync("core.js", core);
  const icon = fs
    .readFileSync("assets/branding/anilink-icon-white.svg", "utf8")
    .replace(/\r\n?/g, "\n")
    .replace(/#fff/g, "currentColor");
  const iconBody =
    '<g transform="scale(0.09765625)">' +
    icon.replace(/<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "") +
    "</g>";
  const communityImages = {
    sponsor:
      "data:image/png;base64," +
      fs.readFileSync("assets/community/support.png", "base64"),
    feedback:
      "data:image/jpeg;base64," +
      fs.readFileSync("assets/community/qq-group.jpg", "base64"),
  };
  const header = [
    '"use strict";',
    "const ANI_RELEASE_DATE = " + JSON.stringify(releaseDate) + ";",
    "const ANI_ICON = " + JSON.stringify(icon) + ";",
    "const ANI_ICON_BODY = " + JSON.stringify(iconBody) + ";",
    "const communityImages = " + JSON.stringify(communityImages) + ";",
    "",
  ].join("\n");
  const shelf = require("./shelf-source.cjs");
  const audio = fs
    .readFileSync("scripts/align-audio.py", "utf8")
    .replace(/\r\n?/g, "\n");
  const focusScript = fs
    .readFileSync("scripts/focus-player.ps1", "utf8")
    .replace(/\r\n?/g, "\n");
  const schedulerScripts = Object.fromEntries(
    ["download-scheduler.ps1", "install-scheduler.ps1"].map((name) => [
      name,
      fs.readFileSync("scripts/" + name, "utf8").replace(/\r\n?/g, "\n"),
    ]),
  );
  const bundledGetters = [
    "    get bundledAudioScript() { return " + JSON.stringify(audio) + "; }",
    "    get bundledFocusScript() { return " +
      JSON.stringify(focusScript) +
      "; }",
    "    get bundledSchedulerScripts() { return " +
      JSON.stringify(schedulerScripts) +
      "; }",
  ].join("\n");
  const licenseHeader = fs
    .readFileSync(CORE_MODULES[0], "utf8")
    .replace(/\r\n?/g, "\n")
    .match(/^\/\*[\s\S]*?\*\/\s*/)?.[0] || "";
  const combinedCore =
    licenseHeader +
    CORE_MODULES.map((file) =>
      esbuild.transformSync(
        stripLicense(fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n")),
        { loader: "ts", target: "es2022" },
      ).code,
    )
      .join("\n")
      .replace(/(\bcatch\s*\{)\s*\}/g, "$1 /* ignore */ }")
      .replace(/(if\s*\([^)]+\)\s*\{)\s*\}/g, "$1 /* ignore */ }");
  const appCore = combinedCore
    .replace(/^"use strict";\s*/m, "")
    .replace("/* __BUNDLED_SCRIPTS__ */", () => bundledGetters)
    .replace(
      /require\("\.\/sync-model"\)/,
      () =>
        `(()=>{const module={exports:{}};${deviceModule.replace(/^"use strict";/m, "")}\nreturn module.exports;})()`,
    );
  const source = header + shelf + "\n" + appCore;
  fs.writeFileSync(
    "main.js",
    source.replace(/\r\n?/g, "\n").replace(
      /require\((['"])\.\/core\1\)/,
      () =>
        `(()=>{const module={exports:{}};${core
          .replace(/^"use strict";/m, "")
          .replace(
            /^const \{ Platform \} = typeof window === "undefined"[^\n]*\n/m,
            "",
          )
          .replace(/^const path = Platform\.isDesktop[^\n]*\n/m, "")}\nreturn module.exports;})()`,
    ),
  );
  console.log("Built main.js (no external runtime dependencies)");
}

if (process.argv.includes("--base")) {
  buildBase();
  process.exit(0);
}

buildBase();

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
const { createNamespace } = require("./v2-namespace.cjs");
const { scope, legacy } = createNamespace(argChannel);
fs.writeFileSync(
  dir + "/styles.css",
  scope(
    fs.readFileSync("styles.css", "utf8") +
      "\n" +
      fs.readFileSync("src/styles-v2.css", "utf8"),
  ),
);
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
    entryPoints: ["src/entry.cjs"],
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
              legacy +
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
      entryPoints: ["tests/v2-engine.test.ts"],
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
