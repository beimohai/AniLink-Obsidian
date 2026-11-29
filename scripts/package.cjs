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
