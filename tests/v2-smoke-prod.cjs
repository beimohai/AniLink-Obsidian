// Production clean-vault end-to-end smoke test for dist/main.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

function makeElement() {
  return {
    children: [],
    textContent: "",
    className: "",
    disabled: false,
    setText(t) {
      this.textContent = String(t);
    },
    createEl(_tag, opts = {}) {
      const el = makeElement();
      if (opts.text) el.textContent = String(opts.text);
      if (opts.cls) el.className = String(opts.cls);
      this.children.push(el);
      return el;
    },
    createDiv(cls = "") {
      return this.createEl("div", { cls });
    },
    empty() {
      this.children = [];
      this.textContent = "";
    },
    addClass() {},
    querySelector() {
      return null;
    },
  };
}

function loadProdModule(isDesktop, modalLog, download) {
  const origLoad = Module._load;
  const distMain = path.resolve("dist/main.js");
  delete require.cache[distMain];
  class FileSystemAdapter {
    constructor(base) {
      this.base = base;
    }
    getBasePath() {
      return this.base;
    }
    async exists(rel) {
      return fs.existsSync(path.join(this.base, rel));
    }
    async mkdir(rel) {
      fs.mkdirSync(path.join(this.base, rel), { recursive: true });
    }
    async list(rel) {
      const dir = path.join(this.base, rel);
      if (!fs.existsSync(dir)) return { files: [], folders: [] };
      return {
        files: fs
          .readdirSync(dir)
          .map((n) => rel.replace(/\/$/, "") + "/" + n),
        folders: [],
      };
    }
    async read(rel) {
      return fs.readFileSync(path.join(this.base, rel), "utf8");
    }
    async write(rel, data) {
      const full = path.join(this.base, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data, "utf8");
    }
    async rename(from, to) {
      fs.renameSync(path.join(this.base, from), path.join(this.base, to));
    }
    async remove(rel) {
      fs.unlinkSync(path.join(this.base, rel));
    }
  }
  class Component {
    constructor() {
      this._cleanups = [];
    }
    register(fn) {
      this._cleanups.push(fn);
    }
    registerEvent() {}
    registerInterval(id) {
      this._cleanups.push(() => clearInterval(id));
      return id;
    }
    unload() {
      for (const fn of this._cleanups.splice(0).reverse()) {
        try {
          fn();
        } catch {}
      }
    }
  }
  class Plugin extends Component {
    constructor(app, manifest) {
      super();
      this.app = app;
      this.manifest = manifest;
      this._commands = [];
    }
    async loadData() {
      const p = path.join(
        this.app.vault.adapter.getBasePath(),
        this.manifest.dir,
        "data.json",
      );
      if (!fs.existsSync(p)) return null;
      return JSON.parse(fs.readFileSync(p, "utf8"));
    }
    async saveData(data) {
      const p = path.join(
        this.app.vault.adapter.getBasePath(),
        this.manifest.dir,
        "data.json",
      );
      fs.writeFileSync(p, JSON.stringify(data), "utf8");
    }
    registerView() {}
    addRibbonIcon() {
      return makeElement();
    }
    addCommand(c) {
      this._commands.push(c);
    }
    addSettingTab() {}
  }
  class Modal {
    constructor() {
      this.titleEl = makeElement();
      this.contentEl = makeElement();
      this.modalEl = makeElement();
    }
    open() {
      modalLog.push(this.titleEl.textContent);
    }
    close() {}
  }
  const obsidianMock = {
    Platform: { isDesktop, isMobile: !isDesktop },
    FileSystemAdapter,
    Plugin,
    Modal,
    ItemView: class {},
    Notice: class {},
    Setting: class {},
    PluginSettingTab: class {},
    addIcon() {},
    requestUrl: async (req) => {
      if (req.url?.includes("/releases/download/")) {
        assert.ok(download, "unexpected engine download");
        return download(req.url);
      }
      return { status: 200, text: "{}", json: {} };
    },
  };
  const electronMock = {
    shell: { openExternal: async () => {} },
    remote: {},
  };
  globalThis.window = {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: clearTimeout,
  };
  globalThis.document = {
    hidden: true,
    addEventListener() {},
    removeEventListener() {},
  };
  Module._load = function (req, parent, isMain) {
    if (req === "obsidian") return obsidianMock;
    if (req === "electron") return electronMock;
    return origLoad.call(this, req, parent, isMain);
  };
  try {
    return { PluginClass: require(distMain), FileSystemAdapter };
  } finally {
    Module._load = origLoad;
  }
}

function makeApp(FileSystemAdapter, vaultBase) {
  return {
    vault: { adapter: new FileSystemAdapter(vaultBase) },
    workspace: {
      getLeavesOfType: () => [],
      onLayoutReady: () => {},
      on: () => ({}),
    },
  };
}

async function checkIdleOwnership(plugin) {
  const original = window.setInterval;
  const previous = plugin.qb;
  let tick, replaceDuringPoll = false;
  const calls = [];
  const child = () => ({ pid: 123, exitCode: null, signalCode: null });
  const client = { call: async (endpoint, params, again) => {
    if (endpoint === "app/shutdown") calls.push(again);
    if (replaceDuringPoll) plugin.ownedQbProcess = child();
    return [];
  }};
  try {
    plugin.qb = () => client;
    window.setInterval = fn => { tick = fn; return 0; };
    for (const state of ["moving", "checkingUP", "checkingDL", ""])
      assert.ok(plugin.isQbTaskActive({ state, progress: 1 }));
    for (replaceDuringPoll of [true, false]) {
      plugin.ownedQbProcess = child();
      plugin.ownedQbClient = client;
      plugin.downloaderStartedByAniLink = true;
      await plugin.armIdleShutdown();
      plugin.downloaderIdleSince = plugin.downloaderLastActivity = 0;
      tick();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(calls, replaceDuringPoll ? [] : [false]);
      plugin.revokeDownloaderOwnership();
    }
  } finally {
    window.setInterval = original;
    plugin.qb = previous;
  }
}

async function run() {
  const manifest = JSON.parse(fs.readFileSync("dist/manifest.json", "utf8"));
  assert.equal(manifest.id, "anilink");
  const engineName =
    process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-prod-smoke-"));
  const oldLocal = process.env.LOCALAPPDATA;
  const oldXdg = process.env.XDG_DATA_HOME;
  const oldHome = process.env.HOME;
  const oldDataDir = process.env.ANILINK_DATA_DIR;
  process.env.LOCALAPPDATA = path.join(tmp, "localappdata");
  process.env.XDG_DATA_HOME = path.join(tmp, "localappdata");
  if (process.platform === "darwin") {
    const fakeHome = path.join(tmp, "home");
    fs.mkdirSync(path.join(fakeHome, "Library", "Application Support"), {
      recursive: true,
    });
    process.env.HOME = fakeHome;
  }
  delete process.env.ANILINK_DATA_DIR;

  try {
    // 1. Fresh empty vault (4-file install)
    const v1 = path.join(tmp, "fresh-vault");
    const p1 = path.join(v1, ".obsidian", "plugins", "anilink");
    fs.mkdirSync(p1, { recursive: true });
    for (const f of ["manifest.json", "main.js", "styles.css", engineName]) {
      fs.copyFileSync(path.join("dist", f), path.join(p1, f));
    }
    const modals1 = [];
    const { PluginClass, FileSystemAdapter } = loadProdModule(true, modals1);
    const plugin1 = new PluginClass(makeApp(FileSystemAdapter, v1), {
      ...manifest,
      dir: ".obsidian/plugins/anilink",
    });
    if (process.platform !== "win32") fs.chmodSync(path.join(p1, engineName), 0o644);
    await plugin1.onload();
    if (process.platform !== "win32")
      assert.ok(fs.statSync(path.join(p1, engineName)).mode & 0o100);
    await checkIdleOwnership(plugin1);
    assert.equal(plugin1.activeMediaRoot(), fs.realpathSync(plugin1.state.settings.downloadRoot));
    assert.notEqual(plugin1.state.settings.qbUrl, "http://127.0.0.1:49187");
    assert.notEqual(plugin1.state.settings.cleanupMode, "none");
    assert.equal(plugin1.state.shows.length, 0);
    // A feed containing only another episode must reach the normal empty-result path.
    const requested = { id: 101, type: 0, sort: 1 };
    await assert.rejects(
      plugin1.downloadEpisode.call(
        { readFeed: async () => [{ bangumiEpisodeId: 102, title: "02", url: "https://example.org/2" }] },
        { episodes: [requested, { id: 102, type: 0, sort: 2 }], subscription: { feed: "test" } },
        requested,
      ),
      /选定版本暂无这一集/,
    );
    plugin1.state.shows.push({
      id: 4102,
      title: "乱马",
      name: "Ranma",
      status: 3,
      total: 12,
      rate: 8,
      comment: "good",
      private: false,
      blockedTitles: [],
      subscription: { enabled: false, feed: "" },
      episodes: [
        { id: 1001, sort: 1, ep: 1, type: 0, watched: true, files: [] },
      ],
    });
    await plugin1.persist();
    plugin1.onunload?.();
    plugin1.unload();
    await new Promise((r) => setTimeout(r, 250));

    // Reboot same vault -> data persists from SQLite
    const plugin1b = new PluginClass(makeApp(FileSystemAdapter, v1), {
      ...manifest,
      dir: ".obsidian/plugins/anilink",
    });
    await plugin1b.onload();
    assert.equal(plugin1b.activeMediaRoot(), fs.realpathSync(plugin1b.state.settings.downloadRoot));
    assert.equal(plugin1b.state.shows.length, 1);
    assert.equal(plugin1b.state.shows[0].id, 4102);
    assert.equal(plugin1b.state.shows[0].episodes[0].watched, true);
    plugin1b.onunload?.();
    plugin1b.unload();
    await new Promise((r) => setTimeout(r, 250));

    // 2. 3-file install (missing native engine) -> clean error + recovery modal, no corrupt data.json
    const v2 = path.join(tmp, "missing-engine-vault");
    const p2 = path.join(v2, ".obsidian", "plugins", "anilink");
    fs.mkdirSync(p2, { recursive: true });
    for (const f of ["manifest.json", "main.js", "styles.css"]) {
      fs.copyFileSync(path.join("dist", f), path.join(p2, f));
    }
    const modals2 = [];
    const { PluginClass: ProdMissing, FileSystemAdapter: FsAdapter2 } =
      loadProdModule(true, modals2, () => ({ status: 503 }));
    const plugin2 = new ProdMissing(makeApp(FsAdapter2, v2), {
      ...manifest,
      dir: ".obsidian/plugins/anilink",
    });
    await assert.rejects(plugin2.onload(), /原生引擎不可用/);
    assert.ok(modals2.some((t) => t.includes("恢复")));
    assert.equal(fs.existsSync(path.join(p2, "data.json")), false);

    // Exercise the real extractor, digest check and first launch without external requests.
    const pack = (dir) => require("node:child_process").execFileSync(
      "tar", ["-czf", "-", "-C", dir, engineName], { maxBuffer: 64 * 1024 * 1024 },
    );
    const boot = async (bytes) => {
      let calls = 0;
      const { PluginClass: Desktop, FileSystemAdapter: Adapter } =
        loadProdModule(true, [], (url) => {
          calls++;
          assert.ok(url.endsWith(`/${manifest.version}/anilink-${manifest.version}-${process.platform}-${process.arch}.tar.gz`));
          return { status: 200, arrayBuffer: bytes };
        });
      const plugin = new Desktop(makeApp(Adapter, v2), {
        ...manifest, dir: ".obsidian/plugins/anilink",
      });
      try {
        await plugin.onload();
        assert.equal(calls, 1);
        assert.equal(plugin.state.shows.length, 0);
        assert.deepEqual(fs.readFileSync(path.join(p2, engineName)), fs.readFileSync(path.join("dist", engineName)));
      } finally {
        if (plugin.state) plugin.onunload?.();
        plugin.unload();
      }
    };
    const archive = pack("dist");
    fs.writeFileSync(path.join(p2, engineName), "old engine");
    if (process.platform !== "win32") fs.chmodSync(path.join(p2, engineName), 0o644);
    await assert.rejects(boot(pack(p2)), /SHA-256/);
    if (process.platform !== "win32")
      assert.equal(fs.statSync(path.join(p2, engineName)).mode & 0o111, 0);
    assert.equal(fs.readFileSync(path.join(p2, engineName), "utf8"), "old engine");
    await boot(archive);
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.unlinkSync(path.join(p2, engineName));
    await boot(archive);
    console.log("Automatic engine install, upgrade and corrupt package rejection OK");

    // 3. v1 flat data.json lossless upgrade
    const v3 = path.join(tmp, "v1-upgrade-vault");
    const p3 = path.join(v3, ".obsidian", "plugins", "anilink");
    fs.mkdirSync(p3, { recursive: true });
    for (const f of ["manifest.json", "main.js", "styles.css", engineName]) {
      fs.copyFileSync(path.join("dist", f), path.join(p3, f));
    }
    fs.writeFileSync(
      path.join(p3, "data.json"),
      JSON.stringify({
        settings: { downloadRoot: path.join(tmp, "offline-volume"), qbUrl: "http://127.0.0.1:9090", cleanupMode: "watched" },
        shows: [
          {
            id: 500,
            title: "魂环",
            name: "Spirit Circle",
            status: 2,
            total: 1,
            rate: 9,
            comment: "classic",
            private: true,
            blockedTitles: [],
            subscription: { enabled: false, feed: "" },
            episodes: [
              { id: 5001, sort: 1, ep: 1, type: 0, watched: true, files: [] },
            ],
          },
        ],
        queue: [],
        hiddenShows: [],
      }),
    );
    const plugin3 = new PluginClass(makeApp(FileSystemAdapter, v3), {
      ...manifest,
      dir: ".obsidian/plugins/anilink",
    });
    await plugin3.onload();
    assert.equal(plugin3.activeMediaRoot(), path.join(tmp, "offline-volume"));
    const volume = plugin3.activeMediaRoot();
    await assert.rejects(plugin3.ensureDownloadFolder(path.join(volume, "show")), /离线/);
    assert.equal(fs.existsSync(volume), false);
    const bound = { hash: "a".repeat(40), index: 0, labVerified: true,
      path: path.join(volume, "ep.mkv"), episodeId: 5001 };
    const episode = plugin3.state.shows[0].episodes[0];
    episode.files.push(bound);
    await plugin3.reconcile(true);
    assert.ok(episode.files.includes(bound));
    episode.files.pop();
    fs.mkdirSync(volume);
    await plugin3.rebindMediaRoot();
    assert.equal((await plugin3.engine.call("roots", {})).offline, false);
    fs.renameSync(volume, volume + "-detached");
    // An unrelated directory linked at the old location is not a remount.
    const other = path.join(tmp, "unrelated-volume");
    fs.mkdirSync(other);
    fs.symlinkSync(other, volume, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(plugin3.ensureDownloadFolder(path.join(volume, "show")), /离线/);
    assert.equal(fs.existsSync(path.join(other, "show")), false);
    assert.equal((await plugin3.engine.call("scan", {})).offline, true);
    await plugin3.rebindMediaRoot();
    assert.equal((await plugin3.engine.call("roots", {})).offline, true);
    await assert.rejects(plugin3.engine.call("bind", { torrent: "x", paths: [] }), /offline/);
    fs.unlinkSync(volume);
    const snapshot = await plugin3.engine.call("bindingsSince", { revision: -1 });
    assert.equal(snapshot.offline, true);
    assert.equal(snapshot.rows, null);
    fs.renameSync(volume + "-detached", volume);
    await plugin3.rebindMediaRoot();
    assert.equal((await plugin3.engine.call("roots", {})).offline, false);
    assert.equal(plugin3.state.shows.length, 1);
    assert.equal(plugin3.state.shows[0].rate, 9);
    assert.equal(plugin3.state.shows[0].comment, "classic");
    assert.equal(plugin3.state.shows[0].private, true);
    assert.equal(plugin3.state.settings.qbUrl, "http://127.0.0.1:9090");
    plugin3.state.settings.downloadRoot = process.platform === "win32" ? "/Volumes/foreign" : "Z:\\foreign";
    await plugin3.persist();
    await plugin3.rebindMediaRoot();
    const foreign = await plugin3.engine.call("roots", {});
    assert.equal(foreign.offline, true);
    assert.equal(foreign.mediaRoot, plugin3.state.settings.downloadRoot);
    assert.equal((await plugin3.engine.call("bindingsSince", { revision: -1 })).rows, null);
    plugin3.state.settings.downloadRoot = volume;
    await plugin3.persist();
    await plugin3.rebindMediaRoot();
    assert.equal((await plugin3.engine.call("roots", {})).offline, false);
    const upgraded = JSON.parse(
      fs.readFileSync(path.join(p3, "data.json"), "utf8"),
    );
    assert.equal(upgraded.storage, "vault");
    assert.equal(upgraded.version, 3);
    plugin3.onunload?.();
    plugin3.unload();
    await new Promise((r) => setTimeout(r, 250));

    // 4. Mobile mode (no native engine required, no lab leaks)
    const modals4 = [];
    const { PluginClass: MobileClass } = loadProdModule(false, modals4);
    assert.equal(typeof MobileClass, "function");
    const prodCss = fs.readFileSync("dist/styles.css", "utf8");
    assert.ok(!prodCss.includes(".al2-"));

    console.log(
      "Production clean-vault smoke (fresh 4-file, missing-engine 3-file, v1 upgrade, mobile) OK",
    );
  } finally {
    if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocal;
    if (oldXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = oldXdg;
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    if (oldDataDir === undefined) delete process.env.ANILINK_DATA_DIR;
    else process.env.ANILINK_DATA_DIR = oldDataDir;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
