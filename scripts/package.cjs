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
const fs = require("fs"),
  path = require("path"),
  crypto = require("crypto"),
  cp = require("child_process");
cp.execFileSync(process.execPath, ["build.js"], { stdio: "inherit" });
cp.execFileSync(process.execPath, ["scripts/review-audit.cjs"], {
  stdio: "inherit",
});
const manifest = JSON.parse(fs.readFileSync("manifest.json")),
  target = path.resolve("dist", "anilink");
const assets = ["main.js", "manifest.json", "styles.css"];
const embedded = ["align-audio.py", "download-scheduler.ps1", "install-scheduler.ps1"];
fs.mkdirSync(target, { recursive: true });
const entries = fs.readdirSync(target, { withFileTypes: true });
for (const entry of entries)
  if (!entry.isFile() || ![...assets, ...embedded].includes(entry.name))
    throw Error("Unexpected file in package: " + entry.name);
for (const entry of entries)
  if (embedded.includes(entry.name)) fs.unlinkSync(path.join(target, entry.name));
const sums = [];
for (const name of assets) {
  const bytes = fs.readFileSync(name);
  fs.writeFileSync(path.join(target, name), bytes);
  sums.push(
    crypto.createHash("sha256").update(bytes).digest("hex") +
      "  " +
      name,
  );
}
fs.writeFileSync(
  path.resolve("dist", "SHA256SUMS.txt"),
  sums.join("\n") + "\n",
);
console.log(
  "Prepared local install folder: " +
    target +
    " (" +
    manifest.version +
    "). No publishing performed.",
);
