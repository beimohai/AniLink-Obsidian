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
const deviceSource = fs.readFileSync("v2/device.ts", "utf8");
const deviceModule = require("esbuild").transformSync(deviceSource,{
  loader:"ts",format:"cjs",target:"es2022",platform:"browser",
}).code;
fs.writeFileSync("src/sync-model.js",deviceSource.slice(0,deviceSource.indexOf("*/")+2)+"\n// Generated from v2/device.ts. Do not edit.\n"+deviceModule);
const releaseDate = JSON.parse(fs.readFileSync("package.json", "utf8")).releaseDate;
// Use the same strict domain rules in the legacy bundle and the isolated desktop lab.
const shared = require("esbuild").transformSync(["v2/shared.ts","v2/clients.ts"].map(name=>fs.readFileSync(name,"utf8")).join("\n"), {
  loader: "ts", target: "es2022", format: "esm"
}).code.replace(/export \{[^}]*\};\s*$/, "");
const core = fs.readFileSync("core.js", "utf8").replace(/\r\n?/g, "\n").replace(
  /\/\/ BEGIN GENERATED SHARED TS[^]*?\/\/ END GENERATED SHARED TS/,
  () => "// BEGIN GENERATED SHARED TS — edit v2/shared.ts and v2/clients.ts\n" + shared + "// END GENERATED SHARED TS"
);
fs.writeFileSync("core.js", core);
const icon = fs.readFileSync("assets/branding/anilink-icon-white.svg", "utf8").replace(/\r\n?/g, "\n").replace(/#fff/g, "currentColor");
const iconBody = '<g transform="scale(0.09765625)">' + icon.replace(/<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '') + '</g>';
const communityImages = {
  sponsor: "data:image/png;base64," + fs.readFileSync("assets/community/support.png", "base64"),
  feedback: "data:image/jpeg;base64," + fs.readFileSync("assets/community/qq-group.jpg", "base64"),
};
const header = [
  "\"use strict\";",
  "const ANI_RELEASE_DATE = " + JSON.stringify(releaseDate) + ";",
  "const ANI_ICON = " + JSON.stringify(icon) + ";",
  "const ANI_ICON_BODY = " + JSON.stringify(iconBody) + ";",
  "const communityImages = " + JSON.stringify(communityImages) + ";",
  "",
].join("\n");
const shelf=require("./scripts/shelf-source.cjs");
const source = header + shelf + "\n" + fs
  .readFileSync("src/main.js", "utf8")
  .replace(/^"use strict";\s*/m, "")
  .replace(
    /module\.exports\s*=\s*AniLink\s*;/,
    () =>
      [
        "integration",
        "workspace",
        "backends",
        "polish",
        "tasks",
        "experience",
        "control",
        "workflow",
        "remote",
        "preview",
        "subtitles",
        "ux",
        "settings",
        "device-sync",
        "preferences-runtime",
        "aniclip",
        "notifications",
        "mobile",
        "local-library",
        "display-metadata",
      ]
        .map((f) =>
          fs
            .readFileSync("src/" + f + ".js", "utf8")
            .replace(
              /require\("\.\/sync-model"\)/,
              () =>
                `(()=>{const module={exports:{}};${fs.readFileSync("src/sync-model.js", "utf8").replace(/^"use strict";/m, "")}\nreturn module.exports;})()`,
            ),
        )
        .join("\n") + "\nmodule.exports=Platform?.isMobile ? MobileAniLink : AniLink;",
  );
fs.writeFileSync(
  "main.js",
  source.replace(/\r\n?/g, "\n").replace(
    /require\((['"])\.\/core\1\)/,
    () => `(()=>{const module={exports:{}};${core.replace(/^"use strict";/m, "").replace(/^const \{ Platform \} = typeof window === "undefined"[^\n]*\n/m, '').replace(/^const path = Platform\.isDesktop[^\n]*\n/m, '')}\nreturn module.exports;})()`,
  ),
);
console.log("Built main.js (no external runtime dependencies)");


const audio = fs.readFileSync("scripts/align-audio.py", "utf8").replace(/\r\n?/g, "\n");
fs.appendFileSync("main.js", "\nAniLink.prototype.bundledAudioScript = " + JSON.stringify(audio) + ";\n");
fs.appendFileSync("main.js", "\nAniLink.prototype.bundledFocusScript = " + JSON.stringify(fs.readFileSync("scripts/focus-player.ps1", "utf8").replace(/\r\n?/g, "\n")) + ";\n");

const schedulerScripts = Object.fromEntries(
  ["download-scheduler.ps1", "install-scheduler.ps1"].map((name) => [
    name,
    fs.readFileSync("scripts/" + name, "utf8").replace(/\r\n?/g, "\n"),
  ]),
);
fs.appendFileSync("main.js", "\nAniLink.prototype.bundledSchedulerScripts = " + JSON.stringify(schedulerScripts) + ";\n");
