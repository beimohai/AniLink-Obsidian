"use strict";
const fs = require("node:fs");
const path = require("node:path");
const code = require("esbuild").transformSync(
  fs.readFileSync(path.join(__dirname, "../src/device.ts"), "utf8"),
  { loader: "ts", format: "cjs", target: "node20", platform: "node" },
).code;
const mod = { exports: {} };
new Function("module", "exports", code)(mod, mod.exports);
module.exports = mod.exports;
