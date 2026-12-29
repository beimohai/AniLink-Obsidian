const fs = require("node:fs");
const shelf = [
  "shelf",
  "covers",
  "detail",
  "downloads",
  "controls",
  "player",
  "polling",
]
  .map((name) =>
    require("esbuild")
      .transformSync(fs.readFileSync("src/" + name + ".ts", "utf8"), {
        loader: "ts",
        target: "es2022",
        format: "esm",
      })
      .code.replace(/export \{[^}]*\};\s*$/, ""),
  )
  .join("\n");
module.exports = shelf + "\n";
