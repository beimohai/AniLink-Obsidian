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
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

test("audio checks, dependency installation and alignment use the available platform interpreter", async () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    class AniLink {}
    const calls = [];
    const source = fs.readFileSync("src/ux.js", "utf8");
    const start = source.indexOf("AniLink.prototype.calibrationPython =");
    const end = source.indexOf("AniLink.prototype.ensureDownloader =", start);
    vm.runInNewContext(source.slice(start, end), {
      AniLink, process: { platform }, path,
      fs: { writeFile: async () => {} },
      execFile: (program, args, options, callback) => {
        calls.push({ program, args });
        callback(program === "python" ? Error("not installed") : null, JSON.stringify({ offsetSeconds: 0 }), "");
      },
    });
    const p = new AniLink();
    p.app = { vault: { adapter: { getBasePath: () => path.resolve("test-vault") } } };
    p.manifest = { dir: ".obsidian/plugins/anilink" };
    p.bundledAudioScript = "fixture";
    assert.equal((await p.calibrationDependencies()).numpy, true);
    await p.installCalibrationNumpy();
    assert.equal((await p.alignSourceAudio("source.mp4", "target.mp4")).offsetSeconds, 0);
    await p.alignSourceAudio("verification.mp4", "target.mp4", { verifyEpisode: true });
    assert.ok(calls.find((call) => call.args.includes("verification.mp4")).args.includes("--verify-episode"));
    assert.equal(calls.find((call) => call.args.includes("pip")).program, "python3");
    assert.equal(calls.find((call) => call.args.includes("source.mp4")).program, "python3");
  }
});
