const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  { execFileSync } = require("node:child_process");
const dir = path.resolve("lab-dist");
const { id, version } = JSON.parse(
  fs.readFileSync(path.join(dir, "manifest.json")),
);
if (id !== "anilink-lab" || !/^2\.\d+\.\d+-alpha\.\d+$/.test(version))
  throw Error("unexpected package");
const engine =
  process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine";
const files = ["manifest.json", "main.js", "styles.css", engine];
if (process.platform !== "win32") fs.chmodSync(path.join(dir, engine), 0o755);
const hash = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
if (
  !fs
    .readFileSync(path.join(dir, "main.js"), "utf8")
    .includes(hash(path.join(dir, engine)))
)
  throw Error("engine mismatch");
fs.mkdirSync("test-results/packages", { recursive: true });
const name = path.resolve(
  "test-results/packages/" +
    [id, version, process.platform, process.arch].join("-") +
    ".tar.gz",
);
execFileSync("tar", ["-czf", name, "-C", dir, ...files]);
const assert = require("node:assert/strict");
assert.deepEqual(
  execFileSync("tar", ["-tzf", name], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/),
  files,
);
for (const file of files) {
  const content = execFileSync("tar", ["-xOzf", name, file], {
    maxBuffer: 128 * 1024 * 1024,
  });
  assert.ok(content.equals(fs.readFileSync(path.join(dir, file))));
}
fs.writeFileSync(
  name + ".sha256",
  hash(name) + "  " + path.basename(name) + "\n",
);
console.log(name);
