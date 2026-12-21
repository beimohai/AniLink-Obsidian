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
  vm = require("vm"),
  assert = require("node:assert/strict");
const manifest = JSON.parse(fs.readFileSync("manifest.json")),
  pkg = JSON.parse(fs.readFileSync("package.json")),
  lock = JSON.parse(fs.readFileSync("package-lock.json")),
  versions = JSON.parse(fs.readFileSync("versions.json"));
assert.equal(manifest.id, "anilink");
assert.equal(manifest.version, pkg.version);
assert.equal(lock.version, manifest.version);
assert.equal(lock.packages[""].version, manifest.version);
if (process.env.GITHUB_REF_TYPE === "tag")
  assert.equal(process.env.GITHUB_REF_NAME, manifest.version, "Release tag must match the manifest version");
assert.equal(versions[manifest.version], manifest.minAppVersion);
assert.match(pkg.releaseDate, /^\d{4}-\d{2}-\d{2}$/);
assert.equal(manifest.isDesktopOnly, false);
assert.match(manifest.description, /[.。]$/);
assert.ok(manifest.description.length <= 250);
const source = fs.readFileSync("main.js", "utf8");
assert.ok(source.includes("const ANI_RELEASE_DATE = " + JSON.stringify(pkg.releaseDate)));
for (const name of ["README.md", "README_EN.md"]) {
  const text = fs.readFileSync(name, "utf8");
  assert.ok(text.includes("**" + manifest.version + "**"), "Missing current version in " + name);
  assert.ok(text.includes("**" + pkg.releaseDate + "**"), "Missing release date in " + name);
}
const releaseHeading = "## " + manifest.version + " — " + pkg.releaseDate;
const headings = fs.readFileSync("CHANGELOG.md", "utf8").split(/\r?\n/);
assert.equal(headings.filter((line) => line === releaseHeading).length, 1, "Missing or duplicate current changelog heading");
new vm.Script(source);
new vm.Script(fs.readFileSync("core.js", "utf8"));
for (const pattern of [
  /\.innerHTML\s*=/,
  /\.outerHTML\s*=/,
  /insertAdjacentHTML\s*\(/,
  /\.style\.[a-z]+\s*=/,
  /detachLeavesOfType\s*\(/,
  /window\.app\b/,
  /\b(?:eval|new Function)\s*\(/,
])
  assert.ok(!pattern.test(source), "Forbidden source pattern: " + pattern);
for (const name of [
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "docs/INSTALL.md",
  "docs/WORKFLOW.md",
  "docs/TESTING.md",
])
  assert.ok(fs.existsSync(name), "Missing " + name);
assert.ok(source.includes("registerInterval("));
assert.ok(source.includes("requestUrl"));
console.log(
  "Manifest, syntax, lifecycle conventions and documentation audit passed.",
);
