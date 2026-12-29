// Appended to the desktop harness by parity.cjs to exercise the built plugin.
test("desktop RSS through Rust, tagged submission, lost-tag recovery and renamed media", async (t) => {
  const path = require("node:path");
  const root = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "anilink-desktop-"),
  );
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  const exe =
    process.platform === "win32" ? "anilink-engine.exe" : "anilink-engine";
  const binary = path.join(root, exe);
  fs.copyFileSync(path.join("lab-dist", exe), binary);
  p.dir = root;
  p.engine = new (require("./engine.cjs").Engine)(
    root,
    require("node:crypto")
      .createHash("sha256")
      .update(fs.readFileSync(binary))
      .digest("hex"),
  );
  t.after(async () => {
    p.engine.close();
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const folder = path.join(root, "media", "show");
  fs.mkdirSync(folder, { recursive: true });
  const hash = "a".repeat(40);
  s.status = 3;
  s.subscription = {
    enabled: true,
    feed: "https://example.test/rss",
    keyword: "Star Rail",
    start: 1,
    end: 12,
    verifiedSubject: 42,
  };
  p.state.shows = [s];
  p.state.settings.clearCompletedTasks = false;
  p.showFolder = async () => folder;
  p.ensureDownloader = async ({ allowStart }) =>
    assert.equal(allowStart, false);
  let posts = 0;
  const request = p.http.request.bind(p.http);
  p.http.request = async (url, method, body, ...rest) => {
    if (url === s.subscription.feed) {
      const row =
        '<item><title>Star Rail - 05</title><link>https://bgm.tv/ep/104</link><enclosure url="magnet:?xt=urn:btih:' +
        hash +
        '"/></item>';
      return { text: "<rss><channel>" + row + row + "</channel></rss>" };
    }
    if (url.endsWith("/torrents/add")) {
      posts++;
      assert.ok(
        Buffer.from(body).toString().includes(C.episodeDownloadTag(42, 104)),
      );
      return { text: "Ok." };
    }
    return request(url, method, body, ...rest);
  };
  const start = performance.now();
  await Promise.all([p.queueTaggedRssEpisodes(s), p.queueTaggedRssEpisodes(s)]);
  await p.queueTaggedRssEpisodes(s);
  assert.equal(posts, 1);
  const saved = await p.taskReceipt(42, [hash]);
  assert.equal(saved.episode, 104);
  delete s.releaseBindings;
  s.subscription.feed = "";
  const file = "random-name.mkv";
  fs.writeFileSync(path.join(folder, file), "video");
  h.state.tasks = [
    {
      category: C.feedPath(s),
      hash,
      tags: "",
      save_path: folder,
      progress: 1,
      name: "renamed",
    },
  ];
  h.state.files[hash] = [{ index: 0, name: file, size: 5, progress: 1 }];
  s.subscription.feed = "https://example.test/expired";
  await p.syncDownloadFiles();
  assert.equal(s.episodes[4].files[0]?.name, file);
  assert.equal(s.episodes[4].files[0]?.localExists, true);
  delete s.torrentBindings;
  await p.taskFiles(s, hash, [{ index: 0, size: 99 }]);
  assert.equal(s.torrentBindings[hash + ":0"], undefined);
  await p.taskFiles(s, hash, [{ index: 0, size: 5 }]);
  assert.equal(s.torrentBindings[hash + ":0"].id, 104);
  const elapsed = performance.now() - start;
  console.log(
    "RSS -> tagged task -> receipt recovery (ms)",
    elapsed.toFixed(1),
  );
  assert.ok(elapsed < 15000);
});

test("desktop stale account response cannot discard a newer rating", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  p.state.settings.bgmConflictPolicy = "remote";
  p.bgm = () => ({
    call: async () => ({ username: "fixture" }),
    pages: async () => {
      s.rate = 9;
      C.queueJob(p.state, {
        kind: "collection",
        key: "collection:42",
        showId: 42,
        payload: { rate: 9 },
      });
      return [{ subject_id: 42, rate: 3, type: 2 }];
    },
  });
  await p.pullAccount();
  assert.equal(s.rate, 9);
  assert.equal(p.state.queue.length, 1);
});

test("accepting remote episode progress removes only the corresponding queued edits", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  p.state.settings.bgmToken = "";
  s.remoteConflict = {
    status: 3,
    comment: "",
    private: false,
    rate: 9,
    episodeStates: { 100: true },
  };
  for (const id of [100, 101])
    C.queueJob(p.state, {
      key: "episode:" + id,
      kind: "episode",
      showId: 42,
      episodeId: id,
      payload: { type: 0 },
    });
  await p.resolveConflict(s, true);
  assert.equal(s.episodes[0].watched, true);
  assert.deepEqual(
    Array.from(p.state.queue, (j) => j.episodeId),
    [101],
  );
});

test("full Bangumi import updates exact episode IDs and retains a pending local edit", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  p.importPolicy = "remote";
  p.bgm = () => ({
    call: async () => ({ username: "fixture" }),
    pages: async (route) =>
      route.endsWith("/episodes")
        ? [{ episode: { id: 103 }, type: 2 }]
        : [{ subject_id: 42, rate: 7, type: 3 }],
  });
  await p.pullAccount();
  assert.equal(s.rate, 7);
  assert.equal(s.episodes[3].watched, true);
  assert.equal(s.episodes[4].watched, false);
  s.progressAt = 0;
  p.bgm = () => ({
    call: async () => ({ username: "fixture" }),
    pages: async (route) => {
      if (!route.endsWith("/episodes"))
        return [{ subject_id: 42, rate: 6, type: 3 }];
      s.rate = 10;
      C.queueJob(p.state, {
        key: "collection:42",
        kind: "collection",
        showId: 42,
        payload: { rate: 10 },
      });
      return [{ episode: { id: 103 }, type: 0 }];
    },
  });
  await p.pullAccount();
  assert.equal(s.rate, 10);
  assert.equal(s.episodes[3].watched, true);
});
test("disabled subscriptions cannot trigger a delayed rule refresh", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  s.subscription.enabled = true;
  s.subscription.feed = "https://example.test/feed";
  p.queueTaggedRssEpisodes = async () => {};
  let refresh = 0;
  p.qb = () => ({
    setRule: async () => {
      s.subscription.enabled = false;
    },
    call: async () => refresh++,
  });
  await p.refreshRssSubscriptions();
  assert.equal(refresh, 0);
});

test("season boundaries, settings validation and search links", () => {
  const p = plugin(harness().http);
  for (const [m, month] of [
    [0, "01"],
    [2, "01"],
    [3, "04"],
    [8, "07"],
    [11, "10"],
  ])
    assert.equal(
      p.seasonUrl(new Date(2026, m, 1)),
      "https://yuc.wiki/2026" + month + "/",
    );
  assert.ok(p.validateSetting("qbUrl", "file:///tmp"));
  assert.equal(p.validateSetting("qbUrl", "http://localhost:8080"), "");
  assert.ok(p.validateSetting("rssRefreshMinutes", "0"));
  assert.equal(p.validateSetting("bgmSyncMinutes", "0"), "");
  assert.equal(
    p.searchPage("https://bgm.tv/subject/665390?test", 0, "match", false).id,
    "665390",
  );
});
test("query cache shares work, retries failures, expires and clears", async () => {
  const cache = plugin(harness().http).queries;
  let calls = 0;
  const read = async () => ++calls;
  assert.deepEqual(
    await Promise.all([cache.get("a", read), cache.get("a", read)]),
    [1, 1],
  );
  await assert.rejects(
    cache.get("b", async () => {
      throw Error("test");
    }),
  );
  assert.equal(await cache.get("b", read), 2);
  await cache.get("c", read, 0);
  assert.equal(await cache.get("c", read), 4);
  cache.clear();
  assert.equal(await cache.get("a", read), 5);
});

test("player arguments preserve paths, subtitle and XML without shell splitting", () => {
  const video = "D:/作品 A/1.mkv";
  const plan = C.playerLaunch("dandanplay.exe", "win32", video, [
    "a.xml",
    "字幕.ass",
    "a.xml",
  ]);
  assert.equal(
    decodeURIComponent(plan.args[0]),
    "ddplay:" + video + "|a.xml|字幕.ass",
  );
  assert.deepEqual(
    C.playerLaunch("/Applications/VLC.app", "darwin", video, []).args,
    ["-a", "/Applications/VLC.app", video],
  );
  assert.throws(() => C.playerLaunch("mpv", "win32", video, ["x|y"]));
});
test("subtitle group ordering uses the latest episode then its earliest release", () => {
  const stat = (rows) =>
    C.groupUpdate(rows, false, (row) => ({ ep: row.n, type: 0 }));
  const a = stat([
    { n: 8, date: "2026-09-01" },
    { n: 9, date: "2026-10-11" },
    { n: 9, date: "2026-10-10" },
  ]);
  const b = stat([{ n: 9, date: "2026-10-12" }]);
  const c = stat([{ n: 10, date: "invalid" }]);
  assert.equal(a.date, Date.parse("2026-10-10"));
  assert.deepEqual([b, a, c].sort(C.compareGroups), [c, a, b]);
});

test("scan requests during an active snapshot coalesce into a fresh pass", async () => {
  const p = plugin(harness().http);
  let scans = 0;
  p.readDownloadFiles = async () => {
    if (++scans === 1) {
      p.syncDownloadFiles();
      p.syncDownloadFiles();
    }
  };
  await p.syncDownloadFiles();
  assert.equal(scans, 2);
  p.readDownloadFiles = async () => {
    throw Error("offline");
  };
  await assert.rejects(p.syncDownloadFiles(), /offline/);
  p.readDownloadFiles = async () => {
    scans++;
  };
  await p.syncDownloadFiles();
  assert.equal(scans, 3);
});
test("feed errors can retry immediately and replaced feeds cannot bind", async () => {
  const p = plugin(harness().http),
    s = fixture();
  s.subscription.feed = "https://example.test/a";
  const row = { title: "unrelated", url: "x", bangumiEpisodeId: 100 };
  let reads = 0;
  p.readFeed = async () => {
    if (++reads === 1) throw Error("offline");
    return [row];
  };
  p.rssReleaseHashes = async () => ["ABC"];
  assert.equal((await p.rssFileBindings(s)).size, 0);
  assert.ok((await p.rssFileBindings(s)).get("abc").has(100));
  p.rssReleaseHashes = async () => {
    s.subscription.feed = "https://example.test/b";
    return ["ABC"];
  };
  assert.equal((await p.rssFileBindings(s)).size, 0);
});
test("account switch during failed push leaves job untouched", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  C.queueJob(p.state, {
    key: "collection:42",
    showId: 42,
    kind: "collection",
    payload: { rate: 8 },
  });
  const before = JSON.stringify(p.state.queue);
  p.bgm = () => ({
    send: async () => {
      p.state.settings.bgmToken = "another";
      throw Error("old token");
    },
  });
  await p.sync();
  assert.equal(JSON.stringify(p.state.queue), before);
});
test("duplicate collection pages cannot overwrite local ratings", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  s.rate = 9;
  p.state.settings.bgmConflictPolicy = "remote";
  const row = { subject_id: s.id, type: 2, rate: 1 };
  p.bgm = () => ({
    call: async () => ({ username: "test" }),
    pages: async () => [row, row],
  });
  await assert.rejects(p.pullAccount(), /重复/);
  assert.equal(s.rate, 9);
});

test("concurrent task refresh cannot consume a native index rescan", async () => {
  const p = plugin(harness().http);
  p.rescanRequested = true;
  p.readDownloadFiles = async () => {};
  await p.syncDownloadFiles();
  assert.equal(p.rescanRequested, true);
});

test("desktop progress action requests incremental repaint", async () => {
  const p = plugin(harness().http);
  const draws = [];
  p.redraw = (quiet) => draws.push(quiet);
  await p.run(async () => {}, false, true);
  assert.deepEqual(draws, [true]);
});

test("automatic local refresh recovers renamed files from recorded task without RSS or downloader", async (t) => {
  const path = require("node:path"),
    crypto = require("node:crypto");
  const root = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "anilink-refresh-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, "qBittorrent", "data", "BT_backup"),
    folder = path.join(root, "custom", "nested");
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  const sha = (v) => crypto.createHash("sha1").update(v).digest();
  const info = Buffer.concat([
    Buffer.from("d6:lengthi5e4:name5:x.mkv12:piece lengthi3e6:pieces40:"),
    sha("abc"),
    sha("de"),
    Buffer.from("e"),
  ]);
  const hash = sha(info).toString("hex");
  fs.writeFileSync(
    path.join(base, hash + ".torrent"),
    Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]),
  );
  const p = plugin(harness().http),
    s = fixture();
  delete p.scanLocalVideos;
  p.dir = root;
  s.status = 3;
  s.subscription = {
    enabled: false,
    feed: "",
    savePath: path.join(root, "custom"),
  };
  s.releaseBindings = { [hash]: { id: 104, single: true } };
  p.state.shows = [s];
  Object.assign(p.state.settings, {
    autoRefresh: false,
    qbProfile: root,
    libraryRoot: path.join(root, "library"),
    downloadRoot: path.join(root, "downloads"),
  });
  let writes = 0,
    paints = 0;
  p.persist = async () => {
    writes++;
  };
  p.redraw = () => {
    paints++;
  };
  p.syncDownloadFiles = async () => {
    throw Error("offline");
  };
  p.ensureDownloader = () => assert.fail("must not launch");
  fs.writeFileSync(path.join(folder, "Show - 05.mkv"), "xxxxx");
  fs.writeFileSync(path.join(folder, "random.mkv"), "abcde");
  await p.checkLocalMedia();
  const f = s.episodes.find((e) => e.id === 104).files[0];
  assert.equal(f?.name, "random.mkv");
  assert.equal(f.localExists, true);
  assert.equal(f.progress, 1);
  assert.ok(writes && paints);
  assert.equal(s.unmatched.length, 1);
  fs.unlinkSync(f.path);
  await p.refreshMedia();
  assert.equal(f.localExists, false);
  fs.writeFileSync(f.path, "xxxxx");
  await p.refreshMedia();
  assert.equal(f.localExists, false);
  fs.writeFileSync(f.path, "abcde");
  await p.refreshMedia();
  assert.equal(f.localExists, true);
  assert.equal(s.episodes.find((e) => e.id === 104).files.length, 1);
  const unchanged = writes;
  await p.refreshMedia();
  assert.equal(writes, unchanged);
});
