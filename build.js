/*
 * AniLink-Obsidian
 * Copyright (C) 2026 北漠海 (beimohai)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

"use strict";
const fs = require("fs");
const deviceSource = fs.readFileSync("src/device.ts", "utf8");
const deviceModule = require("esbuild").transformSync(deviceSource, {
  loader: "ts",
  format: "cjs",
  target: "es2022",
  platform: "browser",
}).code;
const releaseDate = JSON.parse(fs.readFileSync("package.json", "utf8")).releaseDate;
// Use the same strict domain rules in the desktop/mobile bundle and native engine.
const shared = require("esbuild")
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
const shelf = require("./scripts/shelf-source.cjs");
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
  "    get bundledFocusScript() { return " + JSON.stringify(focusScript) + "; }",
  "    get bundledSchedulerScripts() { return " +
    JSON.stringify(schedulerScripts) +
    "; }",
].join("\n");
const appCore = fs
  .readFileSync("src/app-core.js", "utf8")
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
        .replace(/^const \{ Platform \} = typeof window === "undefined"[^\n]*\n/m, "")
        .replace(/^const path = Platform\.isDesktop[^\n]*\n/m, "")}\nreturn module.exports;})()`,
  ),
);
console.log("Built main.js (no external runtime dependencies)");
