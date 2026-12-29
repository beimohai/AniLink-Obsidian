"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const assetsDir = process.argv[2] || "final-assets";
const manifestPath = path.join(assetsDir, "release-manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const archive = `anilink-${manifest.version}-${process.platform}-${process.arch}.tar.gz`;
const archivePath = path.join(assetsDir, archive);
if (!fs.existsSync(archivePath)) {
  throw Error(`Missing final platform archive: ${archivePath}`);
}
fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist", { recursive: true });
execFileSync("tar", ["-xzf", archivePath, "-C", "dist"], { stdio: "inherit" });
console.log(`Unpacked ${archive} into dist/`);
