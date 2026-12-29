const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const read = (name) => fs.readFileSync(name, "utf8").replace(/\r\n?/g, "\n");
const program = read("lab-dist/main.js");
assert.doesNotMatch(
  program,
  /\b(?:Dashboard|AniLink|Connections)\.prototype\.\w+\s*=[^=]/,
);
const css = read("lab-dist/styles.css");
assert.equal(
  css
    .slice(0, css.indexOf("\n.anilab "))
    .trim()
    .replaceAll("al2-", "al-")
    .replaceAll("anilink-lab-dashboard", "anilink-dashboard"),
  read("styles.css").trim(),
);
for (const text of [
  '"anilink-lab-dashboard"',
  "persist:anilink-lab-login",
  '"AniLinkLab"',
  "AniLinkLab-downloads.lnk",
  "LabAniLink-",
])
  assert.ok(program.includes(text), text);
for (const text of [
  "session.defaultSession",
  "AniLink-downloads.lnk",
  'const VIEW = "anilink-dashboard"',
  'os.homedir(), "AniLink"',
])
  assert.ok(!program.includes(text), text);
const scope = (str) =>
  str.replace(/AniLink-(?=\$\{|\\d|\(\\d|SingleEpisode|\d)/g, "LabAniLink-");
fs.mkdirSync("test-results", { recursive: true });
fs.writeFileSync("test-results/lab-core.cjs", scope(read("core.js")));
require("esbuild").buildSync({
  entryPoints: ["src/engine.ts"],
  platform: "node",
  bundle: true,
  outfile: "test-results/engine.cjs",
});
const suites = [];
for (const name of ["quarter", "mobile", "mobile-capabilities"]) {
  const suite = scope(read("tests/" + name + ".test.js"))
    .replace(
      "module.exports.sharedSettings = Connections;",
      "const {Connections, Dashboard, MobileDashboard}=require_legacy();module.exports.sharedSettings = Connections;",
    )
    .replaceAll("../main.js", "../lab-dist/main.js")
    .replaceAll('"../main"', '"../lab-dist/main.js"')
    .replaceAll("../core.js", "./lab-core.cjs")
    .replaceAll('"../core"', '"./lab-core.cjs"')
    .replaceAll('"./app-source.cjs"', '"../tests/app-source.cjs"')
    .replaceAll("anilink-mobile-", "anilink-lab-mobile-");
  const file = "test-results/lab-" + name + ".test.cjs";
  fs.writeFileSync(
    file,
    suite +
      (name === "quarter" ? "\n" + read("tests/v2-batch.integration.cjs") : ""),
  );
  suites.push(file);
}
execFileSync(process.execPath, ["--test", ...suites], { stdio: "inherit" });
