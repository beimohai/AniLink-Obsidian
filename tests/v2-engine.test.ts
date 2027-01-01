import { resources, upgrade, followPlan, diagnoseFollowPlan } from "../src/mikan";
import {
  planLogin,
  renderDesktopEntry,
  renderLaunchAgentPlist,
} from "../src/login";
import { exchange, merge as mergeDevices, redactSecrets } from "../src/device";
import { validateSetting } from "../src/controls";
import { ShelfStore, type VaultDocument } from "../src/store";
import { Lane } from "../src/scheduler";
import { mediaOperation } from "../src/media";
import { bindingState, mergeBindings, readBindings } from "../src/bindings";
import { queue, progress, flush, sandbox, restore } from "../src/sync";
import { Library, label, undo } from "../src/domain";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Engine } from "../src/engine";
import { mark, ingest, Show } from "../src/domain";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  copyFileSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const sha = (b: Buffer | string) => createHash("sha1").update(b).digest();
const root = mkdtempSync(join(tmpdir(), "anilink-test-"));
const media = join(root, "media");
mkdirSync(media);
const exe = "anilink-engine" + (process.platform === "win32" ? ".exe" : "");
copyFileSync(join("lab-dist", exe), join(root, exe));
const hash = createHash("sha256")
  .update(readFileSync(join(root, exe)))
  .digest("hex");
const write = (name: string, b: string | Buffer) =>
  writeFileSync(join(media, name), b);
const pause = (n: number) => new Promise((resolve) => setTimeout(resolve, n));
const loginFixture = {
  qbUrl: "http://127.0.0.1:49187",
  qbProfile: join(root, "qb-profile"),
  downloadRoot: join(root, "media"),
  qbExe: join(root, "qBittorrent.exe"),
};
assert.ok(
  !planLogin(root, loginFixture, [
    "https://example.org/rss?secret=private",
  ]).args.includes("private"),
);
assert.throws(() =>
  planLogin(root, { ...loginFixture, qbUrl: "http://127.0.0.1:8080" }, []),
);
assert.throws(() => planLogin(root, { ...loginFixture, qbProfile: root }, []));
let engine = new Engine(root, hash, true);
async function test() {
  assert.throws(() => new Engine(root, "f".repeat(64)), /不匹配/);
  const lane = new Lane(1);
  const callsInOrder: number[] = [];
  const work = (n: number) =>
    lane.run(String(n), n, async () => {
      callsInOrder.push(n);
      return n;
    });
  await Promise.all([work(1), work(2), work(3), work(3)]);
  assert.deepEqual(callsInOrder, [1, 3, 2]);
  let tries = 0;
  await lane.run(
    "retry",
    0,
    async () => {
      if (++tries === 1) throw Error("ECONNRESET");
    },
    1,
  );
  assert.equal(tries, 2);
  const cancelled = work(4);
  lane.close();
  await assert.rejects(cancelled, /取消/);
  const shortLane = new Lane(1, 10);
  const slow = shortLane.run("a", 0, () => pause(40));
  await assert.rejects(
    shortLane.run("b", 0, async () => 0),
    /排队超时/,
  );
  await slow;
  const mkFeed =
    "https://mikanani.me/RSS/Bangumi?bangumiId=4102&subgroupid=370";
  const mkRow = (hash: string, grp = 370) => ({
    hash,
    subtitleGroupId: grp,
    bangumiId: 4102,
    title: "[Test][01]",
    torrentUrl: "http://mikanani.me/Download/20261223/" + hash + ".torrent",
    size: "1MB",
    publishedAt: "2026-12-23",
  });
  const entries = await resources(
    mkFeed,
    engine,
    async (path) =>
      path.includes("?")
        ? { items: [mkRow("c".repeat(40))], page: 2 }
        : {
            items: [
              mkRow("b".repeat(40), 123),
              mkRow("c".repeat(40)),
              mkRow("d".repeat(40)),
            ],
            hasMore: true,
          },
    async () => {
      throw Error("unexpected fallback");
    },
  );
  assert.equal(entries.length, 2);
  assert.deepEqual(
    await resources(
      mkFeed,
      engine,
      async () => {
        throw Error("offline");
      },
      async () => [{ title: "rss" }],
    ),
    [{ title: "rss" }],
  );
  const demo = {
    id: 8,
    episodes: [1, 2, 3].map((id) => ({ id, ep: id, type: 0 })),
    subscription: {
      enabled: true,
      feed: "https://mikanani.me/RSS/Search?searchstr=test",
      sourceGroup: "Test",
    },
  } as unknown as AniLinkData.Show;
  assert.ok(upgrade(demo, demo.subscription, [{ feed: mkFeed, name: "Test" }]));
  const examples = [
    { title: "[Test][01][1080p]" },
    { title: "[Test][02][1080p]" },
  ];
  assert.equal(
    followPlan(
      demo,
      examples,
      (t) => Number(t.slice(7, 9)),
      () => true,
    ).length,
    3,
  );
  assert.equal(
    followPlan(
      demo,
      examples.slice(0, 1),
      () => 1,
      () => true,
    ).length,
    1,
  );
  demo.subscription.end = 2;
  assert.equal(
    followPlan(
      demo,
      examples,
      (t) => Number(t.slice(7, 9)),
      () => true,
    ).length,
    2,
  );
  const offline = {
    call: async () => ({ items: [mkRow("e".repeat(40))] }),
  } as unknown as Engine;
  assert.equal(
    (
      await resources(
        mkFeed,
        offline,
        async () => {
          throw Error("api offline");
        },
        async () => {
          throw Error("rss offline");
        },
      )
    )[0].hash,
    "e".repeat(40),
  );
  const articles = await engine.call("feed", {
    xml: '<rss xmlns:x="urn:example"><channel><item><title><![CDATA[A & B]]></title><pubDate>today</pubDate><link>magnet:?xt=test</link><x:bangumiEpisodeId>100</x:bangumiEpisodeId></item></channel></rss>',
  });
  assert.equal(articles[0].title, "A & B");
  assert.equal(articles[0].url, "magnet:?xt=test");
  assert.equal(articles[0].bangumiEpisodeId, "100");
  assert.equal(articles[0].date, "today");
  const a = { episode: 100, resource: "a".repeat(64) };
  const b = { episode: 101, resource: "b".repeat(64) };
  const plan = (...rows: (typeof a)[]) =>
    engine.call("planFeed", { subject: 1, rows });
  assert.deepEqual(await plan(a, a), [{ index: 0, changed: true }]);
  assert.deepEqual(await plan(a, b), [
    { index: 1, changed: true },
    { index: 0, changed: false },
  ]);
  assert.deepEqual(await plan(a, { ...a, episode: 101 }), []);
  const receipt = { subject: 1, hashes: ["d".repeat(40)] };
  await engine.call("receipt", { ...receipt, episode: 100, single: true });
  await assert.rejects(
    engine.call("receipt", { ...receipt, episode: 777, strict: true }),
    /conflicting/,
  );
  assert.deepEqual(await engine.call("subjectReceipts", { subject: 1 }), [
    ["d".repeat(40), 100],
  ]);
  assert.equal((await engine.call("receipt", receipt))?.episode, 100);
  await assert.rejects(
    engine.call("receipt", {
      ...receipt,
      episode: 102,
      hashes: [...receipt.hashes, "invalid"],
    }),
  );
  const worker = (
    engine as unknown as {
      worker: { child: import("node:child_process").ChildProcess };
    }
  ).worker;
  worker.child.kill();
  await once(worker.child, "exit");
  assert.deepEqual(await engine.call("receipt", receipt), {
    episode: 100,
    single: true,
  });
  assert.equal(await engine.call("receipt", { ...receipt, subject: 2 }), null);
  assert.equal(
    await engine.call("receipt", { ...receipt, episode: 102 }),
    null,
  );
  const folder = join(media, "nested");
  mkdirSync(folder);
  const source = join(folder, "a.tmp"),
    dest = join(folder, "b.tmp");
  writeFileSync(source, "original");
  writeFileSync(dest, "existing");
  await assert.rejects(mediaOperation(engine, root, "move", source, dest));
  assert.equal(readFileSync(dest, "utf8"), "existing");
  await mediaOperation(engine, root, "unlink", dest);
  await mediaOperation(engine, root, "move", source, dest);
  assert.equal(readFileSync(dest, "utf8"), "original");
  await assert.rejects(mediaOperation(engine, root, "rmdir", folder), {
    code: "ENOTEMPTY",
  });
  await assert.rejects(
    engine.call("media", {
      action: "unlink",
      path: "nested/b.tmp",
      stamp: "0",
      size: 8,
    }),
    /changed/,
  );
  await assert.rejects(engine.call("media", { action: "rmdir", path: ".." }));
  await mediaOperation(engine, root, "unlink", dest);
  await mediaOperation(engine, root, "rmdir", folder);
  console.log(
    "Scheduler, feed, receipt rollback, restart and guarded media operations OK",
  );
  assert.deepEqual(
    await engine.call("retainComments", {
      fresh: [["1:2", "2"]],
      xml: '<i><d p="0,1,1,1,1,1,1,2">old</d><d p="1" anilink-key="1:2">old</d><d p="2" anilink-key="9:3">keep</d><d p="3" anilink-key="9:3">duplicate</d></i>',
    }),
    [2],
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const revisionFor = (value: boolean) => ({
    "e:2:1:watched": { n: 1, device: "b".repeat(32), value },
  });
  assert.deepEqual(
    mergeDevices(revisionFor(true), revisionFor(false)),
    mergeDevices(revisionFor(false), revisionFor(true)),
  );
  assert.equal((await engine.call("health", {})).integrity, "ok");
  const packets = new Map<string, string>();
  const adapter = {
    async exists() {
      return true;
    },
    async mkdir() {},
    async list() {
      return { files: [...packets.keys()] };
    },
    async read(k: string) {
      return packets.get(k)!;
    },
    async write(k: string, v: string) {
      packets.set(k, v);
    },
    async rename(k: string, to: string) {
      packets.set(to, packets.get(k)!);
      packets.delete(k);
    },
  };
  const peerA = "a".repeat(32),
    peerB = "b".repeat(32);
  const base = {
    "s:1:rate": { n: 1, device: peerA, value: 7 },
    "e:1:1:watched": { n: 2, device: peerA, value: false },
  };
  assert.equal((await exchange(adapter, "delta", peerA, base)).sent, 2);
  assert.equal((await exchange(adapter, "delta", peerA, base)).sent, 0);
  const updated = {
    ...base,
    "e:1:1:watched": { n: 3, device: peerB, value: true },
  };
  assert.equal((await exchange(adapter, "delta", peerB, updated)).sent, 1);
  assert.deepEqual(
    (await exchange(adapter, "delta", peerA, base)).records,
    updated,
  );
  packets.set("delta/" + peerA + "-4-abc.json", "{");
  await assert.rejects(exchange(adapter, "delta", peerA, base));
  const initialClock = await engine.call("bindingsSince", { revision: -1 });
  assert.deepEqual(initialClock.rows, []);
  assert.equal(
    (await engine.call("bindingsSince", { revision: initialClock.revision }))
      .rows,
    null,
  );
  await assert.rejects(engine.call("list", circular), /circular/i);
  assert.deepEqual(await engine.call("bindings", {}), []);
  const show: Show = {
    id: 10,
    title: "Test",
    subscribed: true,
    total: 2,
    status: 3,
    episodes: [1, 2, 3].map((id) => ({
      id,
      type: id === 3 ? 1 : 0,
      watched: false,
      sort: id,
    })),
  };
  const sample = structuredClone(show);
  const library: Library = {
    shows: [sample],
    settings: {
      showOriginalName: false,
      dateFormat: "",
      shelfColumns: "1",
      cardDensity: "compact",
    },
  };
  assert.equal(label({ ...sample.episodes[0], ep: 1, sort: 15 }), "1");
  const before = progress(sample);
  mark(sample, sample.episodes[1]);
  sample.review = { rate: 9, private: true, comment: "test" };
  queue(library, sample, before);
  let calls = 0;
  await flush(library, async () => {
    calls++;
    throw Error("offline");
  });
  assert.equal(calls, 1);
  assert.equal(Object.keys(library.pending!).length, 3);
  await flush(library, sandbox(library));
  assert.equal(Object.keys(library.pending!).length, 0);
  undo(sample, sample.episodes[1]);
  sample.review.rate = 2;
  restore(library, sample);
  assert.equal(sample.status, 2);
  assert.equal(sample.review.rate, 9);
  assert.equal(sample.episodes[1].watched, true);
  assert.equal(sample.episodes[2].watched, false);
  const info = Buffer.concat([
    Buffer.from(
      "d5:filesld6:lengthi2e4:pathl5:a.mkveed6:lengthi3e4:pathl5:b.mkveee4:name4:show12:piece lengthi3e6:pieces40:",
    ),
    sha("abx"),
    sha("yz"),
    Buffer.from("e"),
  ]);
  const torrent = Buffer.concat([
    Buffer.from("d4:info"),
    info,
    Buffer.from("e"),
  ]);
  const h = sha(info).toString("hex");
  const feed =
    '<rss><channel><item><link>https://bgm.tv/ep/2</link><enclosure url="magnet:?xt=urn:btih:' +
    h +
    '"/></item></channel></rss>';
  assert.equal(await ingest(engine, show, feed), 1);
  assert.equal(await ingest(engine, show, feed), 0);
  write("pack.torrent", torrent);
  await assert.rejects(
    engine.call("verifyTask", {
      torrent: "pack.torrent",
      paths: ["foo.mkv"],
      jobs: [{ hash: h, index: 0, episode: 99 }],
    }),
    /incomplete task coordinates/,
  );
  // A feed association cannot claim file zero of a multi-file torrent.
  assert.equal(
    await engine.call("enqueue", { episode: 2, hash: h, index: 0 }),
    1,
  );
  await assert.rejects(
    engine.call("enqueue", { episode: 1, hash: h, index: 0 }),
    /conflicting/,
  );
  const job = { episode: 1, hash: h, index: 1 };
  await engine.call("enqueue", job);
  assert.equal(
    await engine.call("enqueue", {
      hash: h.toUpperCase(),
      index: 1,
      episode: 1,
    }),
    0,
  );
  write("foo.mkv", "ab");
  write("bar.mkv", "qyz");
  const task = { torrent: "pack.torrent", paths: ["foo.mkv", "bar.mkv"] };
  await engine.call("scan", {});
  await assert.rejects(engine.call("bind", task), /piece mismatch/);
  assert.ok((await engine.call("list", {})).every((x) => !x.episode));
  assert.deepEqual(await engine.call("bindings", {}), []);
  write("bar.mkv", "xyz");
  await engine.call("scan", {});
  assert.equal((await engine.call("bind", task)).verified, 2);
  const store = new ShelfStore(engine);
  assert.equal(await store.open(), undefined);
  const doc = JSON.parse(
    JSON.stringify({
      version: 3,
      storage: "vault",
      state: {
        settings: {},
        queue: [{ key: "episode:8", kind: "episode" }],
        shows: [
          {
            id: 5,
            episodes: [
              { id: 8, watched: false, files: [{ name: "a.mkv" }] },
              { id: 9, type: 1 },
            ],
          },
        ],
        unknown: { test: 1 },
      },
      records: { "s:5:rate": { value: 6, n: 1 } },
    }),
  ) as VaultDocument;
  await store.commit(doc);
  assert.equal(await store.commit(doc), 0);
  const stale = new ShelfStore(engine);
  assert.deepEqual(await stale.open(), doc);
  doc.state.shows[0].episodes[0].watched = true;
  assert.equal(await store.commit(doc), 1);
  await assert.rejects(stale.commit(doc), /stale shelf/);
  engine.close();
  await pause(300);
  engine = new Engine(root, hash);
  const restored = new ShelfStore(engine);
  assert.deepEqual(await restored.open(), doc);
  doc.state.shows[0].episodes.pop();
  assert.equal(await restored.commit(doc), 2);
  assert.deepEqual(await new ShelfStore(engine).open(), doc);
  console.log(
    "SQLite shelf restart, stale writer, incremental edits and removal OK",
  );
  assert.deepEqual(
    (await engine.call("list", {})).map((x) => x.episode),
    [1, 2],
  );
  await assert.rejects(
    engine.call("bind", { ...task, torrent: "../library.sqlite" }),
    /outside/,
  );
  {
    const rows = await engine.call("bindings", {});
    assert.deepEqual(
      (await engine.call("bindingsSince", { revision: initialClock.revision }))
        .rows,
      rows,
    );
    assert.ok((await engine.call("diagnostics", {})).tasks.length);
    assert.equal(rows.length, 2);
    const identify = (info: import("node:fs").Stats) => String(info.mtimeMs);
    const result = await readBindings(media, rows, identify);
    assert.equal(result.retry, false);
    const episodes = [1, 2].map((id) => ({
      id,
      files: [] as AniLinkData.MediaFile[],
    }));
    const shelf = [{ episodes }];
    assert.equal(mergeBindings(shelf, result.valid), true);
    assert.deepEqual(
      episodes.map((ep) => ep.files[0].name),
      ["bar.mkv", "foo.mkv"],
    );
    assert.equal(mergeBindings(shelf, result.valid), false);
    const duplicates = [
      {
        episodes: [
          { id: 1, files: [] },
          { id: 1, files: [] },
        ],
      },
    ];
    assert.equal(mergeBindings(duplicates, result.valid), false);
    const before = bindingState(shelf);
    episodes[0].files[0].progress = 0;
    assert.notEqual(bindingState(shelf), before);
    episodes[0].files[0].progress = 1;
    const manual = {
      ...episodes[0].files[0],
      hash: h.toUpperCase(),
      labVerified: false,
      episodeId: 2,
    };
    episodes[1].files.push(manual);
    assert.notEqual(bindingState(shelf), before);
    assert.equal(mergeBindings(shelf, result.valid), true);
    assert.equal(episodes[0].files.length, 0);
    assert.ok(episodes[1].files.includes(manual));
    episodes[1].files.pop();
    assert.equal(mergeBindings(shelf, result.valid), true);
    assert.equal(episodes[0].files.length, 1);
    await pause(30);
    write("bar.mkv", "abc");
    const stale = await readBindings(media, rows, identify);
    assert.equal(stale.retry, true);
    assert.deepEqual(
      stale.valid.map((f) => f.name),
      ["foo.mkv"],
    );
    assert.equal(mergeBindings(shelf, stale.valid), true);
    assert.equal(episodes[0].files.length, 0);
    console.log(
      "Native task bindings, manual conflict and same-size replacement OK",
    );
  }
  write("bar.mkv", "replaced");
  for (let i = 0; i < 24; i++) {
    await pause(125);
    if (!(await engine.call("list", {}))[0].episode) break;
  }
  assert.equal((await engine.call("list", {}))[0].episode, null);
  mark(show, show.episodes[1]);
  assert.equal(show.subscribed, false);
  assert.equal(show.episodes[2].watched, false);
  assert.equal(await ingest(engine, show, feed), 0);
  const rows = await engine.call("xml", {
    xml: '<i><d p="1,0">Hi</d><d p="1,0">Hi</d><d p="2">mute</d></i>',
    blocked: ["mute"],
    offset: 2,
  });
  assert.deepEqual(rows, [{ at: 3, text: "Hi", p: "1,0" }]);
  const merged = await engine.call("merge", {
    sources: [
      { xml: '<i><d p="4">B</d><d p="5">spam</d></i>', offset: 0 },
      { xml: '<i><d p="3">B</d><d p="1">A</d></i>', offset: 1 },
    ],
    blocked: ["spam"],
  });
  assert.deepEqual(
    merged.map((x) => [x.at, x.text]),
    [
      [2, "A"],
      [4, "B"],
    ],
  );
  const pcm = Buffer.alloc(2000 * 32 * 2);
  let seed = 77;
  for (let i = 0; i < pcm.length; i += 2) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pcm.writeInt16LE(seed >> 16, i);
  }
  write("source.raw", pcm);
  write("target.raw", Buffer.concat([Buffer.alloc(8000), pcm]));
  for (const name of ["source", "target"])
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-ar",
        "2000",
        "-f",
        "s16le",
        "-i",
        name + ".raw",
        name + ".wav",
      ],
      { cwd: media },
    );
  const pair = { source: "source.wav", target: "target.wav" };
  const result = await engine.call("align", { ...pair, verify: false });
  assert.equal(result.offsetSeconds, 2);
  if (process.platform === "darwin") {
    const ffmpeg = execFileSync("/usr/bin/which", ["ffmpeg"], { encoding: "utf8" }).trim();
    const explicit = await engine.call("align", { ...pair, verify: false, ffmpeg });
    assert.equal(explicit.offsetSeconds, 2);
    await assert.rejects(
      engine.call("align", { ...pair, verify: false, ffmpeg: join(root, "missing", "ffmpeg") }),
      /No such file|os error 2|ENOENT/i,
    );
  }
  await assert.rejects(
    engine.call("align", { ...pair, verify: true }),
    /weak match/,
  );
  engine.close();
  const singleInfo = Buffer.concat([
    Buffer.from("d6:lengthi3e4:name5:x.mkv12:piece lengthi3e6:pieces20:"),
    sha("xyz"),
    Buffer.from("e"),
  ]);
  const singleHash = sha(singleInfo).toString("hex");
  const singleTorrent = Buffer.concat([
    Buffer.from("d4:info"),
    singleInfo,
    Buffer.from("e"),
  ]);
  let singlePosts = 0,
    feedReads = 0;
  let origin = "";
  const rssDir = join(root, "rss-native");
  mkdirSync(join(rssDir, "media"), { recursive: true });
  copyFileSync(join(root, exe), join(rssDir, exe));
  let posts = 0,
    filesRead = 0;
  const server = createServer((req, res) => {
    const url = req.url || "";
    if (url === "/api/v2/auth/login") {
      res.writeHead(204, { "Set-Cookie": "SID=fixture; HttpOnly" });
      res.end();
      return;
    }
    if (url.startsWith("/api/v2/") && req.headers.cookie !== "SID=fixture") {
      res.writeHead(403).end();
      return;
    }
    if (url === "/rss") {
      feedReads++;
      res.end(
        '<rss><channel><item><bangumiEpisodeId>77</bangumiEpisodeId><enclosure url="' +
          origin +
          '/torrent"/></item></channel></rss>',
      );
    } else if (url === "/torrent") res.end(singleTorrent);
    else if (url === "/api/v2/torrents/info?hashes=" + singleHash)
      res.end(
        JSON.stringify(singlePosts ? [{ hash: singleHash, progress: 1 }] : []),
      );
    else if (url === "/api/v2/torrents/files?hash=" + singleHash)
      res.end(JSON.stringify([{ index: 0, name: "opaque.mkv", progress: 1 }]));
    else if (url.startsWith("/api/v2/torrents/info?hashes=" + h))
      res.end(
        JSON.stringify(posts ? [{ hash: h.toUpperCase(), progress: 1 }] : []),
      );
    else if (url === "/api/v2/torrents/add" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (x) => chunks.push(x));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (body.includes(singleTorrent)) {
          singlePosts++;
          writeFileSync(join(rssDir, "media", "opaque.mkv"), "xyz");
          res.end("Ok.");
          return;
        }
        if (!body.includes(torrent) || !body.includes("AniLinkLab-" + h)) {
          res.end("Fail.");
          return;
        }
        posts++;
        res.end(JSON.stringify({ failure_count: 0, added_torrent_ids: [h] }));
        setTimeout(
          () => writeFileSync(join(other, "media", "bar.mkv"), "xyz"),
          300,
        );
      });
    } else if (url.startsWith("/api/v2/torrents/files?hash=" + h)) {
      filesRead++;
      res.end(
        JSON.stringify([
          { index: 1, name: "bar.mkv", progress: 1 },
          { index: 0, name: "foo.mkv", progress: 1 },
        ]),
      );
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("server");
  const other = join(root, "worker");
  mkdirSync(join(other, "media"), { recursive: true });
  for (const file of ["foo.mkv", "pack.torrent"])
    copyFileSync(join(media, file), join(other, "media", file));
  writeFileSync(
    join(other, "media", "auto.task.json"),
    JSON.stringify({
      ...task,
      jobs: [
        { ...job, hash: h.toUpperCase() },
        { episode: 2, index: 0, hash: h },
      ],
    }),
  );
  writeFileSync(
    join(other, "data.json"),
    JSON.stringify({
      shows: [
        {
          ...show,
          subscribed: true,
          status: 3,
          episodes: show.episodes.map((ep) => ({ ...ep, watched: false })),
        },
      ],
    }),
  );
  const cache = join(root, "media-cache");
  mkdirSync(cache, { recursive: true });
  const target = join(cache, "test.mkv");
  const partial = target + ".fixture.part";
  writeFileSync(target, "old");
  writeFileSync(partial, "new");
  const cacheEngine = new Engine(root, hash);
  try {
    await assert.rejects(mediaOperation(cacheEngine, root, "replaceCache", partial, join(media, "foo.mkv")));
    await assert.rejects(mediaOperation(cacheEngine, root, "replaceCache", join(media, "foo.mkv"), target));
    await mediaOperation(cacheEngine, root, "replaceCache", partial, target);
    assert.equal(readFileSync(target, "utf8"), "new");
  } finally {
    cacheEngine.close();
  }
  const idleRoot = join(root, "idle");
  mkdirSync(join(idleRoot, "media"), { recursive: true });
  copyFileSync(join(root, exe), join(idleRoot, exe));
  const sleepy = new Engine(idleRoot, hash, true, 40);
  try {
    await sleepy.call("shelfCommit", {
      revision: 0,
      count: 1,
      patch: [["order", "[]"]],
    });
    await pause(180);
    assert.equal(Reflect.get(sleepy, "sleeping"), true);
    assert.equal((await sleepy.call("shelfRead", {})).revision, 1);
    const worker = Reflect.get(sleepy, "worker");
    const child = Reflect.get(worker, "child");
    const exited = once(child, "exit");
    child.kill();
    await exited;
    assert.equal((await sleepy.call("shelfRead", {})).revision, 1);
    assert.notEqual(Reflect.get(sleepy, "worker"), worker);
  } finally {
    sleepy.close();
  }
  await assert.rejects(sleepy.call("shelfRead", {}), /停止/);
  const idleDaemon = spawn(join(root, exe), ["--daemon"], {
    cwd: idleRoot,
    windowsHide: true,
    env: { ...process.env, ANILINK_LAB_IDLE_SECONDS: "1" },
  });
  const idleTimer = setTimeout(() => idleDaemon.kill(), 6000);
  const [idleCode] = await once(idleDaemon, "exit");
  clearTimeout(idleTimer);
  assert.equal(idleCode, 0);
  const daemon = spawn(join(root, exe), ["--daemon"], {
    cwd: other,
    windowsHide: true,
    env: { ...process.env, ANILINK_QB_USER: "fixture", ANILINK_QB_PASS: "fixture", ANILINK_LAB_QB_PORT: String(addr.port) },
  });
  try {
    for (let i = 0; i < 64 && !filesRead; i++) await pause(100);
    assert.equal(posts, 1);
    assert.ok(filesRead);
    origin = "http://127.0.0.1:" + addr.port;
    const rssWorker = new Engine(rssDir, hash);
    try {
      await rssWorker.call("shelfCommit", {
        revision: 0,
        count: 4,
        patch: [
          ["order", "[9]"],
          ["order:9", "[77]"],
          [
            "show:9",
            JSON.stringify({
              id: 9,
              status: 3,
              subscription: { enabled: true, feed: origin + "/rss" },
            }),
          ],
          ["ep:9:77", JSON.stringify({ id: 77, watched: false, files: [] })],
        ],
      });
      for (let pass = 0; pass < 2; pass++) {
        const service = spawn(join(rssDir, exe), ["--daemon"], {
          cwd: rssDir,
          windowsHide: true,
          env: {
            ...process.env,
            ANILINK_QB_USER: "fixture", ANILINK_QB_PASS: "fixture", ANILINK_LAB_QB_PORT: String(addr.port),
            ANILINK_LAB_RSS_ORIGIN: origin,
          },
        });
        service.stderr.on("data", (d) => console.warn(String(d)));
        try {
          for (let i = 0; i < 70; i++) {
            await pause(100);
            if (
              feedReads > pass &&
              (await rssWorker.call("bindings", {})).length
            )
              break;
          }
          assert.equal(feedReads, pass + 1);
          assert.equal(singlePosts, 1);
          const bindings = await rssWorker.call("bindings", {});
          assert.deepEqual(bindings.map(({hash, index, episode, path}) => [hash, index, episode, path]),
            [[singleHash, 0, 77, "opaque.mkv"]]);
        } finally {
          const done = once(service, "exit");
          service.kill();
          await done;
        }
      }
      console.log("Native RSS -> simulated authenticated qBittorrent -> renamed video -> restart OK");
    } finally {
      rssWorker.close();
    }
    const duplicate = spawn(join(root, exe), ["--daemon"], {
      cwd: other,
      windowsHide: true,
    });
    const timeout = setTimeout(() => duplicate.kill(), 3000);
    const [code] = await once(duplicate, "exit");
    clearTimeout(timeout);
    assert.ok(typeof code === "number" && code !== 0);
    await pause(400);
  } finally {
    daemon.kill();
    server.close();
    server.closeAllConnections();
    await pause(300);
  }
  copyFileSync(join(root, exe), join(other, exe));
  rmSync(join(other, "media", "auto.task.json"));
  engine = new Engine(other, hash);
  assert.deepEqual(
    (await engine.call("list", {})).map((x) => x.episode),
    [1, 2],
  );
  console.log("Standalone daemon + loopback qBittorrent fixture OK");
  // Batch 1-4 regression checks: recoveryInfo/backup, prod multi-origin login, follow diagnosis, redaction, external media guard, setting validation.
  const bak = await engine.call("backup", {});
  assert.equal(bak.integrity, "ok");
  const rec = await engine.call("recoveryInfo", {});
  assert.equal(rec.integrity, "ok");
  assert.equal(rec.hasBackup, true);
  const prodPlan = planLogin(
    root,
    {
      qbUrl: "http://127.0.0.1:8080",
      qbProfile: join(root, "custom-profile"),
      qbExe: "C:\\Program Files\\qBittorrent\\qbittorrent.exe",
      downloadRoot: join(root, "downloads"),
    },
    [
      "https://mikanani.me/RSS/Bangumi?bangumiId=1&subgroupid=2",
      "https://acg.rip/.xml",
    ],
    "prod",
  );
  assert.ok(prodPlan.args.includes("--login"));
  assert.ok(prodPlan.args.includes("https://mikanani.me,https://acg.rip"));
  const macPlan = planLogin(
    root,
    {
      qbUrl: "http://127.0.0.1:8080",
      qbProfile: "",
      qbExe: "/Applications/qbittorrent.app",
      downloadRoot: join(root, "downloads"),
    },
    ["https://mikanani.me/RSS/Bangumi?bangumiId=1"],
    "prod",
    "darwin",
  );
  assert.ok(macPlan.target.endsWith("anilink-engine"));
  const plist = renderLaunchAgentPlist("com.beimohai.anilink.downloads", macPlan);
  assert.ok(plist.includes("<string>com.beimohai.anilink.downloads</string>"));
  assert.ok(plist.includes("<key>WorkingDirectory</key>"));
  assert.ok(plist.includes("<string>--login</string>"));
  const linuxPlan = planLogin(
    root,
    {
      qbUrl: "http://127.0.0.1:8080",
      qbProfile: "",
      qbExe: "/usr/bin/qbittorrent",
      downloadRoot: join(root, "downloads"),
    },
    ["https://mikanani.me/RSS/Bangumi?bangumiId=1"],
    "prod",
    "linux",
  );
  const desktopEntry = renderDesktopEntry(linuxPlan);
  assert.ok(desktopEntry.includes("[Desktop Entry]"));
  assert.ok(desktopEntry.includes("X-GNOME-Autostart-enabled=true"));
  assert.ok(desktopEntry.includes(`X-AniLink-Vault=${linuxPlan.cwd}`));
  const diag = diagnoseFollowPlan(
    {
      id: 99,
      title: "Diag",
      episodes: [],
      subscription: { enabled: false, feed: "" },
    } as unknown as AniLinkData.Show,
    [],
    () => undefined,
    () => true,
  );
  assert.equal(diag.ready, false);
  assert.ok(diag.reason.includes("未启用"));
  const scrubbed = redactSecrets(
    "https://u:secretpass@host/api?token=abc123&ok=1 Bearer mysecretvalue99",
    { bgmToken: "mysecretvalue99" },
  );
  assert.ok(!scrubbed.includes("secretpass"));
  assert.ok(!scrubbed.includes("abc123"));
  assert.ok(!scrubbed.includes("mysecretvalue99"));
  assert.ok(validateSetting("aniUrl", "https://u:p@ani.local").length > 0);
  assert.equal(validateSetting("aniUrl", "https://ani.local:7789"), "");
  const extDir = join(root, "external-guard");
  mkdirSync(extDir, { recursive: true });
  writeFileSync(join(extDir, "a.mkv"), "1");
  writeFileSync(join(extDir, "b.mkv"), "2");
  await assert.rejects(
    mediaOperation(undefined, root, "move", join(extDir, "a.mkv"), join(extDir, "b.mkv")),
    /已存在/,
  );
  await assert.rejects(
    mediaOperation(undefined, root, "rmdir", extDir),
    /非空/,
  );
  console.log("Batch 1-4 recovery / login / redaction / media guard OK");
  console.log(
    "RSS / conflict / verification / watcher / restart / isolation / SP / XML / audio OK",
  );
}
test().finally(async () => {
  engine.close();
  await pause(350);
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
});

import { subjectUrl, retryUrl } from "../src/navigation";
assert.equal(
  retryUrl("https://bgm.lat/subject/665390#x"),
  "https://bgm.tv/subject/665390#x",
);
for (const value of [
  "https://space.bilibili.com/1065768987",
  "https://next.bgm.tv/demo/access-token",
  "https://www.python.org/downloads/windows/",
  "https://ffmpeg.org/download.html",
  "https://fankuhub.com/anime?q=test",
  "https://netaba.re/subject/665390",
])
  assert.equal(subjectUrl(value)?.href, value);
for (const value of [
  "javascript:void(0)",
  "https://space.bilibili.com.evil.test/123",
  "https://space.bilibili.com/abc",
  "https://bgm.tv.evil.test/subject/1",
  "https://u@bgm.tv/subject/1",
  "https://bgm.tv/login",
])
  assert.equal(subjectUrl(value), undefined);
