// Offline staging: never modify a live vault or activate a migrated profile.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  assert = require("node:assert/strict");
const esbuild = require("esbuild");
const deviceCode = esbuild.transformSync(
  fs.readFileSync(path.join(__dirname, "../src/device.ts"), "utf8"),
  { loader: "ts", format: "cjs", target: "node20", platform: "node" },
).code;
const deviceMod = { exports: {} };
new Function("module", "exports", deviceCode)(deviceMod, deviceMod.exports);
const { localSettings, vaultSettings } = deviceMod.exports;
const digest = (b) => crypto.createHash("sha256").update(b).digest("hex");
function convert(bytes) {
  const source = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  const vault = source.storage === "vault";
  if (
    (vault && source.version !== 3) ||
    (!vault && source.storage !== undefined)
  )
    throw Error("不支持的存储版本");
  const state = vault ? source.state : source;
  if (
    !Array.isArray(state?.shows) ||
    !state.settings ||
    Array.isArray(state.settings) ||
    typeof state.settings !== "object" ||
    !Array.isArray(state.queue)
  )
    throw Error("库结构无效或缺少本机数据");
  const counts = {
    shows: 0,
    episodes: 0,
    watched: 0,
    bindings: 0,
    queued: state.queue.length,
  };
  const ids = new Set();
  for (const show of state.shows) {
    if (
      !Number.isSafeInteger(show.id) ||
      ids.has(show.id) ||
      !Array.isArray(show.episodes)
    )
      throw Error("番剧 ID 重复或分集缺失");
    ids.add(show.id);
    counts.shows++;
    const episodes = new Set();
    for (const ep of show.episodes) {
      if (
        !Number.isSafeInteger(ep.id) ||
        episodes.has(ep.id) ||
        !Array.isArray(ep.files)
      )
        throw Error("分集 ID 或文件列表无效");
      episodes.add(ep.id);
      counts.episodes++;
      counts.watched += Number(!!ep.watched);
      counts.bindings += ep.files.length;
    }
  }
  const device = localSettings(state.settings);
  const output = {
    ...(vault ? source : {}),
    storage: "vault",
    version: 3,
    records: source.records ?? {},
    state: { ...state, settings: vaultSettings(state.settings) },
  };
  const parsed = JSON.parse(JSON.stringify(output));
  assert.deepStrictEqual(
    { ...parsed.state, settings: { ...parsed.state.settings, ...device } },
    state,
  );
  if (vault) assert.deepStrictEqual(parsed.records, source.records ?? {});
  return { counts, output, device };
}
function stage(file, dir) {
  const bytes = fs.readFileSync(file);
  const { counts, output, device } = convert(bytes);
  if (!dir) return counts;
  const target = path.resolve(dir);
  if (target.split(path.sep).some((p) => p.toLowerCase() === ".obsidian"))
    throw Error("必须使用插件目录之外的新暂存目录");
  fs.mkdirSync(target, { mode: 0o700 });
  const hashes = {};
  for (const [name, value] of Object.entries({
    "original.bin": bytes,
    "data.json": JSON.stringify(output),
    "device-settings.json": JSON.stringify(device),
  })) {
    const dest = path.join(target, name);
    fs.writeFileSync(dest, value, { flag: "wx", mode: 0o600 });
    hashes[name] = digest(value);
    assert.equal(digest(fs.readFileSync(dest)), hashes[name]);
  }
  assert.equal(
    digest(fs.readFileSync(file)),
    hashes["original.bin"],
    "源文件已经变化",
  );
  fs.writeFileSync(
    path.join(target, "migration.json"),
    JSON.stringify({ counts, hashes }),
    { flag: "wx", mode: 0o600 },
  );
  return counts;
}
function rollback(dir, dest) {
  const { hashes } = JSON.parse(
    fs.readFileSync(path.join(dir, "migration.json"), "utf8"),
  );
  const original = fs.readFileSync(path.join(dir, "original.bin"));
  for (const name of ["original.bin", "data.json", "device-settings.json"])
    assert.equal(
      digest(fs.readFileSync(path.join(dir, name))),
      hashes[name],
      "暂存数据已变化",
    );
  if (
    path
      .resolve(dest)
      .split(path.sep)
      .some((p) => p.toLowerCase() === ".obsidian")
  )
    throw Error("请恢复到独立文件");
  fs.writeFileSync(dest, original, { flag: "wx", mode: 0o600 });
  assert.equal(digest(fs.readFileSync(dest)), hashes["original.bin"]);
}
function preflight(file) {
  const bytes = fs.readFileSync(file);
  const { counts, output, device } = convert(bytes);
  const second = convert(Buffer.from(JSON.stringify(output), "utf8"));
  assert.deepStrictEqual(second.output, output);
  const warnings = [];
  let diskFreeBytes = null;
  try {
    const stat = fs.statfsSync(path.dirname(path.resolve(file)));
    diskFreeBytes = stat.bavail * stat.bsize;
    if (diskFreeBytes < Math.max(bytes.length * 4, 16 * 1024 * 1024))
      warnings.push("磁盘可用空间偏低，建议至少预留 16 MB");
  } catch {
    warnings.push("无法读取磁盘剩余空间");
  }
  const hasReviews = output.state.shows.some(
    (s) => Number(s.rating) > 0 || Boolean(s.comment),
  );
  const hasHidden = output.state.shows.some((s) => Boolean(s.hidden));
  const hasCredentials = Object.keys(device).some((k) =>
    /token|pass|cookie|auth|secret|key/i.test(k) && Boolean(device[k]),
  );
  return {
    ok: true,
    storageVersion: output.version,
    sourceBytes: bytes.length,
    requiredBytes: Math.max(bytes.length * 4, 16 * 1024 * 1024),
    diskFreeBytes,
    counts,
    hasReviews,
    hasHidden,
    hasQueue: counts.queued > 0,
    hasBindings: counts.bindings > 0,
    hasCredentials,
    warnings,
  };
}
function verifyRoundtrip(v1Bytes, exportedV3Bytes) {
  const first = convert(v1Bytes);
  const exported = convert(exportedV3Bytes);
  assert.deepStrictEqual(exported.counts, first.counts);
  assert.deepStrictEqual(exported.output.state.shows, first.output.state.shows);
  assert.deepStrictEqual(exported.output.state.queue, first.output.state.queue);
  return exported.counts;
}
if (require.main === module) {
  const [mode, source, target] = process.argv.slice(2);
  if (mode === "preflight" && source)
    console.log(JSON.stringify(preflight(source), null, 2));
  else if (mode === "check" && source) console.log(stage(source));
  else if (mode === "stage" && source && target)
    console.log(stage(source, target));
  else if (mode === "rollback" && source && target) rollback(source, target);
  else
    throw Error(
      "preflight <data.json> | check <data.json> | stage <data.json> <new-dir> | rollback <dir> <new-file>",
    );
}
module.exports = { convert, preflight, stage, rollback, verifyRoundtrip };
