const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict"),
  { execFileSync } = require("node:child_process");
const channel = process.argv.includes("--prod")
  ? "prod"
  : process.argv.includes("--lab")
    ? "lab"
    : process.env.ANILINK_CHANNEL || "lab";
const isProd = channel === "prod";
const dir = path.resolve(isProd ? "dist" : "lab-dist");
const engine =
  process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine";
if (
  !fs.existsSync(path.join(dir, "manifest.json")) ||
  !fs.existsSync(path.join(dir, "main.js")) ||
  !fs.existsSync(path.join(dir, engine))
) {
  execFileSync(
    "cargo",
    ["build", "--locked", "--manifest-path", "native/Cargo.toml", "--release"],
    { stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    ["scripts/v2-build.cjs", isProd ? "--prod" : "--lab"],
    { stdio: "inherit" },
  );
}
const { id, version } = JSON.parse(
  fs.readFileSync(path.join(dir, "manifest.json"), "utf8"),
);
if (isProd) {
  if (id !== "anilink" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
    throw Error("unexpected production package: " + id + "@" + version);
} else {
  if (id !== "anilink-lab" || !/^2\.\d+\.\d+-alpha\.\d+$/.test(version))
    throw Error("unexpected lab package: " + id + "@" + version);
}
const files = ["manifest.json", "main.js", "styles.css", engine];
if (process.platform !== "win32") fs.chmodSync(path.join(dir, engine), 0o755);
const hash = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const engineHash = hash(path.join(dir, engine));
const mainSource = fs.readFileSync(path.join(dir, "main.js"), "utf8");
if (!mainSource.includes(engineHash)) throw Error("engine mismatch");
if (isProd && mainSource.includes("anilink-lab-dashboard"))
  throw Error("production bundle contains lab view id");
fs.mkdirSync("test-results/packages", { recursive: true });
const name = path.resolve(
  "test-results/packages/" +
    [id, version, process.platform, process.arch].join("-") +
    ".tar.gz",
);
execFileSync("tar", ["-czf", name, "-C", dir, ...files]);
assert.deepEqual(
  execFileSync("tar", ["-tzf", name], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/),
  files,
);
const assetManifest = {
  id,
  channel,
  version,
  platform: process.platform,
  arch: process.arch,
  archive: path.basename(name),
  engine,
  engineSha256: engineHash,
  files: {},
};
for (const file of files) {
  const full = path.join(dir, file);
  const content = execFileSync("tar", ["-xOzf", name, file], {
    maxBuffer: 128 * 1024 * 1024,
  });
  const expected = fs.readFileSync(full);
  assert.ok(content.equals(expected));
  assetManifest.files[file] = {
    bytes: expected.length,
    sha256: hash(full),
  };
}
const archiveHash = hash(name);
assetManifest.archiveSha256 = archiveHash;
fs.writeFileSync(
  name + ".sha256",
  archiveHash + "  " + path.basename(name) + "\n",
);
fs.writeFileSync(
  name + ".manifest.json",
  JSON.stringify(assetManifest, null, 2) + "\n",
);
console.log(name);
