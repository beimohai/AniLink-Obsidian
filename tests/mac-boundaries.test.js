"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { transformSync } = require("esbuild");
const { attach } = require("./app-source.cjs");
const C = require("../core");

function load(name, globals = {}, mocks = {}) {
  const module = {};
  const { code } = transformSync(fs.readFileSync("src/" + name + ".ts", "utf8"), {
    loader: "ts", format: "cjs",
  });
  new Function("require", "module", ...Object.keys(globals), code)(
    id => mocks[id] ?? require(id), module, ...Object.values(globals),
  );
  return module.exports;
}

test("macOS launches the bundle child on the configured port and never claims an existing instance", async () => {
  class AniLink {}
  const launches = [];
  const launch = (exe, args) => {
    const child = new EventEmitter();
    launches.push({ exe, args: Array.from(args), child });
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
  attach("AniLink", ["openDownloader", "ensureDownloader"], {
    AniLink, path: path.posix, process: { platform: "darwin" }, URL,
    fs: { access: async () => {} }, execFile: launch, spawn: launch,
  });
  const p = new AniLink();
  const exe = "/Applications/qBittorrent.app";
  p.state = { settings: { qbExe: exe, qbProfile: "/test & only", qbUrl: "http://127.0.0.1:49187" } };
  let probes = 0;
  p.qb = () => ({ call: async () => { if (++probes === 1) throw Error("ECONNREFUSED"); } });
  p.waitForDownloader = async () => {};
  await p.ensureDownloader(); // Another instance started between probes.
  assert.equal(launches[0].exe, "open");
  assert.ok(!p.downloaderStartedByAniLink);
  probes = 0;
  await p.openDownloader({ refreshSubscriptions: false });
  assert.equal(launches[1].exe, exe + "/Contents/MacOS/qbittorrent");
  assert.deepEqual(launches[1].args, ["--profile=/test & only", "--no-splash", "--webui-port=49187"]);
  assert.equal(p.ownedQbProcess, launches[1].child);
  p.revokeDownloaderOwnership = () => { p.ownedQbProcess = undefined; };
  launches[1].child.emit("exit");
  assert.equal(p.ownedQbProcess, undefined);
});

test("only AniLink's own escaped plist is recognized, malformed or linked tasks stay untouched", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-plist-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const login = load("login", { process: { platform: "darwin", env: { HOME: home } } },
    { "./engine": {}, "node:child_process": { spawnSync: () => assert.fail("real launchctl forbidden") } });
  const dir = path.join(home, "A & B");
  const label = "com.beimohai.anilink.downloads";
  const file = path.join(home, "Library", "LaunchAgents", label + ".plist");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const settings = { qbExe: "/Applications/qBittorrent.app", qbUrl: "http://localhost:49187" };
  const plan = login.planLogin(dir, settings, [], "prod");
  const text = login.renderLaunchAgentPlist(label, plan);
  fs.writeFileSync(file, text);
  assert.equal(login.isLoginConfigured(dir, "prod"), true);
  assert.equal(login.isLoginConfigured(home, "prod"), false);
  for (const foreign of ["<plist/>", text.replace("anilink-engine", "other")]) {
    fs.writeFileSync(file, foreign);
    assert.throws(() => login.configureLogin(dir, settings, [], "", false, "prod"), /未改动/);
    assert.equal(fs.readFileSync(file, "utf8"), foreign);
  }
  if (process.platform !== "win32") {
    fs.renameSync(file, file + ".other");
    fs.symlinkSync(file + ".other", file);
    assert.throws(() => login.configureLogin(dir, settings, [], "", false, "prod"), /未改动/);
  }
});

test("Linux autostart requires the exact vault, engine and regular desktop file", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-xdg-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const login = load("login", { process: { platform: "linux", env: { XDG_CONFIG_HOME: home } } },
    { "./engine": {} });
  const dir = path.join(home, "Test Vault");
  const file = path.join(home, "autostart", "anilink-downloads.desktop");
  fs.mkdirSync(path.dirname(file));
  const settings = { qbExe: "/usr/bin/qbittorrent", qbUrl: "http://localhost:49187" };
  const text = login.renderDesktopEntry(login.planLogin(dir, settings, [], "prod"));
  const disable = () => login.configureLogin(dir, settings, [], "", false, "prod");
  for (const foreign of ["[Desktop Entry]\nExec=other\n", text.replace("anilink-engine", "other"),
    text + "Exec=other\n", text.replace("X-AniLink-Vault=", "Other=")]) {
    fs.writeFileSync(file, foreign);
    assert.equal(login.isLoginConfigured(dir, "prod"), false);
    assert.throws(disable, /未改动/);
    assert.equal(fs.readFileSync(file, "utf8"), foreign);
  }
  fs.writeFileSync(file, text);
  assert.equal(login.isLoginConfigured(dir, "prod"), true);
  assert.equal(login.isLoginConfigured(home, "prod"), false);
  disable();
  assert.equal(fs.existsSync(file), false);
  if (process.platform !== "win32") {
    fs.symlinkSync(file + ".absent", file);
    assert.throws(disable, /未改动/);
    assert.ok(fs.lstatSync(file).isSymbolicLink());
  }
});

test("Windows shortcuts do not match a sibling vault or a malformed legacy command", () => {
  const dir = "D:\\Test Vault";
  let link, removed = 0;
  const login = load("login", { process: { platform: "win32", env: { APPDATA: "D:\\fixture" } } }, {
    "./engine": {}, "node:path": path.win32,
    "node:fs": { lstatSync: () => ({ isFile: () => true }), unlinkSync: () => removed++ },
    electron: { shell: { readShortcutLink: () => link } },
  });
  const disable = () => login.configureLogin(dir, {}, [], "", false, "prod");
  const own = { target: dir + "\\anilink-engine.exe", cwd: dir, args: '--login "qbittorrent.exe" http://localhost:8080 - -' };
  for (link of [{ ...own, cwd: dir + " copy" }, { ...own, args: "--other" },
    { target: "C:\\Windows\\powershell.exe", args: '-NoProfile -WindowStyle Hidden -File "D:\\Test Vault copy\\download-scheduler.ps1" -Once' }]) {
    assert.equal(login.isLoginConfigured(dir, "prod"), false);
    assert.throws(disable, /未改动/);
  }
  assert.equal(removed, 0);
  link = own;
  assert.equal(login.isLoginConfigured(dir.toLowerCase(), "prod"), true);
  disable();
  assert.equal(removed, 1);
});

test("task snapshots reject malformed, duplicate and ambiguous hashes", () => {
  const { taskIndex } = load("downloads");
  const task = { hash: "a".repeat(40) };
  for (const hash of ["all", task.hash.toUpperCase(), "0".repeat(40), task.hash + "|all", null])
    assert.equal(taskIndex([task, { hash }]), undefined);
  assert.equal(taskIndex([task, { hash: "b".repeat(64) }]).size, 2);
});

test("a late task receipt cannot start another feed lookup or bind after subscription replacement", async () => {
  const { identifyDownload } = load("downloads", { allFiles: () => [], torrentTaskHashes: () => [], C });
  const show = { subscription: { feed: "old" }, episodes: [] };
  const host = { state: { shows: [show] }, taskReceipt: async () => { show.subscription = { feed: "new" }; } };
  assert.equal(await identifyDownload(host, show, { hash: "a".repeat(40) }, [{ index: 1 }],
    () => assert.fail("stale lookup")), undefined);
});

test("Bangumi identity errors leave pending edits untouched and honor rate limits before retrying", async () => {
  const { pushChanges } = load("bangumi");
  for (const status of [401, 429, 503]) {
    const state = C.defaults();
    state.settings.bgmToken = "fixture";
    state.bgmAccountSwitched = true;
    C.queueJob(state, { key: "collection:1", kind: "collection", showId: 1, payload: { rate: 9 } });
    let requests = 0, sends = 0;
    const waits = [];
    const host = { state, persist: async () => {}, bgm: () => ({
      call: async () => { requests++; throw { status, retryAfter: 42 }; },
      send: async () => sends++,
    }) };
    await pushChanges(host, ms => waits.push(ms));
    if (status === 429) {
      assert.equal(waits[0], 42000);
      await pushChanges(host, ms => waits.push(ms));
    }
    assert.equal(requests, 1);
    assert.equal(sends, 0);
    assert.equal(state.queue.length, 1);
    if (status === 401) assert.deepEqual(waits, []);
  }
});

test("macOS waits for open to finish, reports cancellation and never marks a launch watched", async () => {
  let signal = "SIGTERM", launches = 0;
  const { playLocal } = load("player", {
    path: path.posix, C, process: { platform: "darwin" },
    fs: { stat: async () => ({ isFile: () => true }), access: async () => {} },
    spawn: (exe, args) => {
      launches++;
      assert.equal(exe, "open");
      assert.deepEqual(args, ["-a", "/Applications/AniXPlayer.app", "/test/frame.mp4"]);
      const child = new EventEmitter();
      queueMicrotask(() => {
        child.emit("spawn");
        child.emit("exit", signal ? null : 0, signal);
      });
      return child;
    },
  });
  const state = C.defaults();
  state.settings.playerExe = "/Applications/AniXPlayer.app";
  const host = { state, localPlayerName: () => "AniXPlayer", persist: async () => {}, notify: () => {} };
  const episode = { sort: 1, watched: false };
  const file = { path: "/test/frame.mp4" };
  const play = () => playLocal.call(host, { title: "fixture" }, episode, file);
  await assert.rejects(play(), /SIGTERM/);
  assert.equal(state.events.length, 0);
  signal = null;
  await play();
  assert.equal(episode.watched, false);
  assert.equal(state.queue.length, 0);
  Object.assign(file, { remotePath: "/anime/frame.mp4", remoteStore: "old" });
  await assert.rejects(play(), /取消播放/);
  host.disposed = true;
  await play();
  assert.equal(launches, 2);
});

test("engine installer shares only identical requests and releases timed-out requests for retry", async () => {
  const { installEngineFromRelease } = load("engine", {
    setTimeout: callback => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {},
  });
  let calls = 0;
  const install = dir => installEngineFromRelease(dir, "2.0.3", "fixture", "anilink",
    () => { calls++; return new Promise(() => {}); });
  await Promise.all(["a", "a", "b"].map(dir => assert.rejects(install(dir), /超时/)));
  assert.equal(calls, 2);
  await assert.rejects(install("a"), /超时/);
  assert.equal(calls, 3);
});

test("completed shows preserve unowned empty subdirectories, shared files and task hashes", async t => {
  class AniLink {}
  attach("AniLink", ["removeEmptyShowFolder", "cleanupWatched"], {
    AniLink, C, path, fs: fs.promises,
    allFiles: show => show.episodes.flatMap(ep => ep.files),
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-clean-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "show");
  const keep = path.join(folder, "user");
  fs.mkdirSync(keep, { recursive: true });
  const p = new AniLink();
  const show = { id: 1, status: 2, subscription: { savePath: folder }, episodes: [] };
  p.state = C.defaults();
  p.state.settings.downloadRoot = root;
  p.state.shows = [show];
  await p.removeEmptyShowFolder(show);
  assert.ok(fs.existsSync(keep));
  const file = { hash: "shared", episodeId: 1, path: path.join(folder, "video.mkv"), progress: 1 };
  show.episodes = [{ id: 1, watched: true, files: [file] }];
  p.state.shows.push({ id: 2, episodes: [{ files: [{ ...file, hash: "SHARED" }] }] });
  p.qb = () => ({ files: () => assert.fail("shared task must not be cleaned") });
  await p.cleanupWatched(show, show.episodes);
  assert.equal(show.episodes[0].files[0], file);
  assert.equal(p.state.events.length, 0);
});

test("hidden detail removes toolbar padding in its owning window and disconnects resize work", () => {
  class Dashboard {}
  let refresh, frame, detached, cancelled, cleanup;
  const view = {
    ResizeObserver: class {
      constructor(fn) { refresh = fn; }
      observe() {}
      disconnect() { detached = true; }
    },
    requestAnimationFrame(fn) { frame = fn; return 10; },
    cancelAnimationFrame(id) { cancelled = id; },
  };
  const top = { offsetWidth: 480, style: { removeProperty(key) { delete this[key]; }, "padding-right": "942px" } };
  const detail = { offsetWidth: 0 };
  attach("Dashboard", ["fitInformation"], { Dashboard, Platform: { isMobile: false } });
  const d = new Dashboard();
  d.contentEl = {
    ownerDocument: { defaultView: view }, isConnected: true,
    querySelector: selector => ({ ".al-detail": detail, ".al-top>.al-actions": top })[selector],
  };
  d.register = fn => { cleanup = fn; };
  d.fitInformation();
  frame();
  assert.equal(top.style["padding-right"], undefined);
  refresh();
  cleanup();
  assert.ok(detached);
  assert.equal(cancelled, 10);
});
