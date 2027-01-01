/*
 * AniLink-Obsidian
 * Copyright (C) 2026 北漠海 (beimohai)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const vm = require("vm");
const C = require("../core");
test("verified Bilibili translation matches the correct cour and rejects other seasons", () => {
  const show = { id: 634210, title: "魔法姐妹露露特莉莉 第2部分", name: "魔法の姉妹ルルットリリィ 第2クール" };
  assert.ok(C.biliTitleMatches(show, "『魔法的姐妹露露和莉莉 第二季』第5话"));
  assert.equal(C.parseEpisode("『魔法的姐妹露露和莉莉 第二季』第5话"), 5);
  assert.equal(C.biliTitleMatches(show, "『魔法的姐妹露露和莉莉 第一季』第5话"), false);
  assert.equal(C.biliTitleMatches(show, "『魔法的姐妹露露和莉莉 第二季』第5话 解说"), false);
  assert.equal(C.biliTitleMatches({ ...show, id: 501796, title: "魔法姐妹露露特莉莉", name: "魔法の姉妹ルルットリリィ" }, "『魔法的姐妹露露和莉莉 第二季』第5话"), false);
});
test("optional danmaku failure still launches local media", async () => {
  const appSource = require("./app-source.cjs");
  let launched = 0;
  let playbackXml;
  const Plugin = function () {};
  const { danmakuOptions } = appSource.loadFns(["danmakuOptions"], { C });
  appSource.attach(
    "AniLink",
    ["__settingsPlay"],
    {
      AniLink: Plugin,
      C,
      document: { querySelector: () => null, querySelectorAll: () => [] },
      fs: { access: async () => {} },
      pairedDanmakuPaths: async (file) => [file.path + ".anilink.xml"],
      launchLocalMedia: async (show, episode, file, showNotice, xml) => { launched++; playbackXml = xml; },
      danmakuOptions,
    },
  );
  Plugin.prototype.play = Plugin.prototype.__settingsPlay;
  const p = new Plugin();
  p.state = C.defaults();
  p.notify = () => ({ setMessage() {}, hide() {} });
  p.localDanmakuTarget = (file) => file.path + ".anilink.xml";
  let refreshes = 0;
  p.prepareUploaderDanmaku = async () => { refreshes++; throw Error("没有匹配来源"); };
  const show = { id: 1 };
  const episode = { id: 2, watched: false };
  const file = { path: "D:/Anime/episode.mkv", danmakuMatchVersion: 3 };
  file.danmakuOptions = danmakuOptions(p.state.settings, show, episode);
  file.danmakuPath = p.localDanmakuTarget(file);
  await p.play(show, episode, file);
  assert.equal(refreshes, 1);
  assert.equal(launched, 1);
  episode.watched = true;
  await p.play(show, episode, file);
  assert.equal(refreshes, 1);
  assert.equal(launched, 2);
  assert.equal(playbackXml, file.danmakuPath);
  await p.play(show, episode, { ...file, path: "D:/Anime/episode.mp4" });
  assert.equal(refreshes, 2);
  assert.equal(launched, 3);
  assert.equal(playbackXml, "D:/Anime/episode.mp4.anilink.xml");
});
function fixture() {
  return C.newShow(
    { id: 42, name: "Star Rail", name_cn: "星海列车", eps: 12 },
    Array.from({ length: 12 }, (_, i) => ({
      id: 100 + i,
      sort: i + 1,
      name: `Story ${i + 1}`,
      type: 0,
    })),
  );
}
function harness() {
  const state = {
    rules: {},
    feeds: {},
    articles: {},
    tasks: [],
    files: {},
    collections: {},
    episodes: {},
    requests: [],
    failBgm: false,
  };
  const transport = async (req) => {
    const u = new URL(req.url);
    state.requests.push(req);
    const ok = (data = "", headers = {}) => ({
      status: 200,
      text: typeof data === "string" ? data : JSON.stringify(data),
      headers,
    });
    if (u.hostname === "api.bgm.tv") {
      if (state.failBgm) return { status: 503, text: "", headers: {} };
      if (u.pathname.includes("/collections/-/episodes/")) {
        state.episodes[u.pathname.split("/").pop()] = JSON.parse(req.body);
        return { status: 204, text: "" };
      }
      if (u.pathname.includes("/collections/")) {
        const id = u.pathname.split("/").pop();
        state.collections[id] = {
          ...state.collections[id],
          ...JSON.parse(req.body),
        };
        return { status: 204, text: "" };
      }
    }
    const p = new URLSearchParams(req.body),
      route = u.pathname.replace("/api/v2/", "");
    switch (route) {
      case "app/version":
        return ok("v5.3.0");
      case "auth/login":
        return ok("Ok.", { "set-cookie": "SID=test; HttpOnly; Path=/" });
      case "app/preferences":
        return ok({
          rss_processing_enabled: true,
          rss_auto_downloading_enabled: true,
        });
      case "rss/items":
        return ok(
          u.searchParams.get("withData")
            ? Object.fromEntries(
                Object.entries(state.feeds).map(([k, v]) => [
                  k,
                  { url: v, articles: state.articles[k] || [] },
                ]),
              )
            : state.feeds,
        );
      case "rss/addFeed":
        state.feeds[p.get("path")] = p.get("url");
        return ok();
      case "rss/refreshItem":
        return ok();
      case "torrents/categories":
        return ok({});
      case "torrents/createCategory":
        return ok();
      case "rss/setRule":
        state.rules[p.get("ruleName")] = JSON.parse(p.get("ruleDef"));
        return ok();
      case "rss/rules":
        return ok(state.rules);
      case "rss/removeRule":
        delete state.rules[p.get("ruleName")];
        return ok();
      case "rss/removeItem":
        delete state.feeds[p.get("path")];
        return ok();
      case "torrents/info":
        return ok(state.tasks);
      case "torrents/files":
        return ok(state.files[u.searchParams.get("hash")]);
      case "torrents/delete": {
        const hashes = p.get("hashes").split("|");
        state.tasks = state.tasks.filter((t) => !hashes.includes(t.hash));
        for (const hash of hashes) delete state.files[hash];
        return ok();
      }
      default:
        throw Error("Unhandled request " + req.method + " " + req.url);
    }
  };
  return { state, http: new C.Http(transport) };
}
function plugin(http, Notice = class {}, Modal = class {}) {
  const sandbox = {
    require: (id) =>
      id === "obsidian"
        ? {
            Platform: { isDesktop: true, isMobile: false },
            Plugin: class {
              register() {}
            },
            ItemView: class {},
            Modal,
            Notice,
            PluginSettingTab: class {},
            Setting: class {},
            requestUrl: () => {
              throw Error("No live network in tests");
            },
          }
        : id === "electron"
          ? { shell: {} }
          : require(id),
    module: { exports: {} },
    process: { platform: process.platform, env: {} },
    console,
    window: { setTimeout, clearTimeout, setInterval, clearInterval },
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    Buffer,
    Date,
    DOMParser: undefined,
  };
  vm.runInNewContext(
    fs.readFileSync(require.resolve("../main"), "utf8"),
    sandbox,
  );
  const p = new sandbox.module.exports();
  p.state = C.defaults();
  p.state.settings.bgmToken = "mock-token";
  p.http = http;
  p.saveChain = Promise.resolve();
  p.saveData = async () => {};
  p.health = {};
  p.redraw = () => {};
  p.scanLocalVideos = async () => {};
  return p;
}
test("opening the dashboard waits until its deferred view is ready and skips hidden placeholders", async () => {
  const p = plugin(harness().http);
  let finish, renders = 0;
  const active = { view: {} }, hidden = { view: {} };
  p.app = { workspace: {
    getLeavesOfType: () => [active, hidden],
    revealLeaf: (leaf) => new Promise((resolve) => {
      assert.equal(leaf, active);
      finish = () => {
        active.view = { filter: "all", render() { renders++; } };
        resolve();
      };
    }),
  } };
  const opening = p.open();
  await Promise.resolve();
  assert.equal(renders, 0);
  finish();
  await opening;
  assert.equal(active.view.filter, "watch");
  assert.equal(renders, 1);
  assert.deepEqual(hidden.view, {});
});

test("foreground status clicks persist while a remote request is still pending", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  let release;
  p.sync = () =>
    new Promise((r) => {
      release = r;
    });
  await p.run(() => p.changeStatus(s, 3));
  assert.equal(p.busy, false);
  assert.equal(s.status, 3);
  assert.equal(p.state.queue.length, 1);
  await p.run(() => p.changeStatus(s, 1));
  assert.equal(p.busy, false);
  assert.equal(s.status, 1);
  assert.equal(p.state.queue[0].payload.type, 1);
  release();
  await Promise.all([...p.backgroundTasks.values()]);
});
test("release parsing refuses batches, detects common subtitle naming and revisions", () => {
  for (const [title, num] of [
    ["[组] Star Rail - 01 [1080p].mkv", 1],
    ["[Group][Star Rail][12v2][1080p].mp4", 12],
    ["Star.Rail.S02E03.1080p.mkv", 3],
    ["星海列车 第4话.mkv", 4],
    ["[Group] Star Rail EP05.mkv", 5],
  ])
    assert.equal(C.parseEpisode(title), num, title);
  for (const name of [
    "Star Rail [01-12].mkv",
    "Star Rail Complete.mkv",
    "Star Rail 1080p.mkv",
  ])
    assert.equal(C.parseEpisode(name), null, name);
});
test("RSS query strings, literal subtitle names, ranges and deletion exclusions work in actual rule regex", () => {
  const s = fixture();
  s.subscription = {
    feed: "https://example.test/rss?group=12&token=abc",
    keyword: "Star Rail",
    group: "A+B",
    quality: "1080",
    start: 3,
    end: 12,
    enabled: true,
  };
  const rule = C.buildRule(s);
  assert.equal(rule.episodeFilter, "");
  assert.equal(rule.affectedFeeds[0], s.subscription.feed);
  const yes = (t) =>
    new RegExp(rule.mustContain, "i").test(t) &&
    !new RegExp(rule.mustNotContain, "i").test(t);
  assert.ok(yes("[A+B] Star Rail - 03 [1080p]"));
  assert.ok(yes("[A+B] Star Rail [12v2] [1080p]"));
  assert.ok(!yes("[A+B] Star Rail - 02 [1080p]"));
  assert.ok(!yes("[A+B] Star Rail - 13 [1080p]"));
  assert.ok(!yes("[AAB] Star Rail - 03 [1080p]"));
  assert.ok(!yes("[A+B] Star Rail [01-12] [1080p]"));
  s.blockedTitles = ["[A+B] Star Rail - 03 [1080p]"];
  assert.ok(
    new RegExp(C.buildRule(s).mustNotContain, "i").test(s.blockedTitles[0]),
  );
  assert.throws(() => C.buildRule(s, { ...s.subscription, start: 4, end: 2 }));
  assert.throws(() =>
    C.buildRule(s, { ...s.subscription, feed: "file:///secret" }),
  );
});
test("NAS path mapping respects directory boundary and never marks absent specials as regular episodes", () => {
  assert.equal(
    C.localPath("/downloads/anime/a.mkv", {
      remoteRoot: "/downloads/anime",
      localRoot: "D:\\Anime",
    }),
    require("path").join("D:\\Anime", "a.mkv"),
  );
  assert.equal(
    C.localPath("/downloads/anime2/a.mkv", {
      remoteRoot: "/downloads/anime",
      localRoot: "D:\\Anime",
    }),
    "/downloads/anime2/a.mkv",
  );
  const s = fixture();
  C.mergeFiles(
    s,
    [{ hash: "pack", name: "season", save_path: "D:\\Anime" }],
    [
      [
        { index: 0, name: "Star Rail - 01.mkv", progress: 1 },
        { index: 1, name: "Special.mkv", progress: 1 },
      ],
    ],
    {},
  );
  assert.equal(s.episodes[0].files.length, 0);
  assert.equal(s.unmatched[0].path, "D:\\Anime\\Star Rail - 01.mkv");
  assert.equal(s.unmatched.length, 2);
});
test("complete 12-week quarter: subscribe, download, watch, outage retry, delete, finish and review", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows.push(s);
  s.subscription = {
    ...s.subscription,
    feed: "https://example.test/rss?show=42",
    keyword: "Star Rail",
    quality: "1080",
    start: 1,
    end: 12,
    enabled: true,
  };
  await p.qb().install(s);
  assert.ok(h.state.rules["AniLink-42"].enabled);
  assert.equal(h.state.feeds["AniLink-42"], s.subscription.feed);
  await p.changeStatus(s, 3);
  assert.equal(h.state.collections["42"].type, 3);
  for (let week = 1; week <= 12; week++) {
    const title = `[Group] Star Rail - ${String(week).padStart(2, "0")} [1080p].mkv`,
      hash = week.toString(16).padStart(40, "0");
    h.state.articles[C.feedPath(s)] = [{
      title, torrentURL: "magnet:?xt=urn:btih:" + hash, link: "https://bgm.tv/ep/" + s.episodes[week - 1].id,
    }];
    h.state.tasks.push({
      hash,
      name: title,
      save_path: "D:\\Anime",
      progress: 1,
    });
    h.state.files[hash] = [{ index: 0, name: title, progress: 1 }];
    h.state.tasks.at(-1).category = C.feedPath(s);
    h.state.tasks.at(-1).save_path = require("node:os").tmpdir();
    await p.refresh(false);
    const e = s.episodes[week - 1];
    assert.equal(e.files.length, 1);
    assert.equal(e.files[0].progress, 1);
    assert.ok(!e.watched);
    if (week === 4) h.state.failBgm = true;
    await p.markWatched(s, e, true);
    if (week === 4) {
      assert.equal(p.state.queue.length, 1);
      assert.equal(p.state.queue[0].attempts, 1);
      h.state.failBgm = false;
      await p.sync();
      assert.equal(p.state.queue.length, 0);
    }
    assert.equal(h.state.episodes[e.id].type, 2);
    s.blockedTitles.push(title);
    await p.qb().setRule(s);
    await p.qb().delete(hash);
    e.files = [];
    await p.refresh(false);
    assert.equal(e.files.length, 0);
    assert.ok(e.watched);
  }
  await p.changeStatus(s, 2);
  await Promise.all([...p.backgroundTasks.values()]);
  assert.ok(!s.subscription.enabled);
  assert.ok(s.pendingFeedRemoval);
  assert.ok(h.state.rules["AniLink-42"]);
  await p.retryFeedRemovals();
  assert.equal(h.state.rules["AniLink-42"], undefined);
  assert.equal(s.subscription.feed, "");
  assert.equal(h.state.collections["42"].type, 2);
  C.queueJob(p.state, {
    key: "collection:42",
    kind: "collection",
    showId: 42,
    payload: { rate: 8, comment: "一季度追番结束。", private: true },
  });
  await p.sync();
  assert.equal(h.state.collections["42"].rate, 8);
  assert.equal(h.state.collections["42"].comment, "一季度追番结束。");
  assert.equal(h.state.collections["42"].private, true);
  assert.equal(Object.keys(h.state.rules).length, 0);
  assert.equal(Object.keys(h.state.feeds).length, 0);
  assert.equal(s.episodes.filter((e) => e.watched).length, 12);
  assert.ok(h.state.requests.every((r) => !r.url.includes("mock-token")));
  assert.ok(
    h.state.requests
      .filter(
        (r) => r.url.includes("/api/v2/") && !r.url.includes("auth/login"),
      )
      .every((r) => r.headers.Cookie === "SID=test"),
  );
});
test("offline changes coalesce, persist, and undo watched status syncs type 0", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows = [s];
  p.state.settings.bgmToken = "";
  await p.markWatched(s, s.episodes[0], true);
  await p.markWatched(s, s.episodes[0], false);
  assert.equal(p.state.queue.length, 2);
  assert.equal(p.state.queue.find((j) => j.kind === "episode").payload.type, 0);
  p.state.settings.bgmToken = "mock-token";
  await p.sync();
  assert.equal(h.state.episodes["100"].type, 0);
  assert.equal(p.state.queue.length, 0);
});
test("search uses the selected mirror and preserves pagination, sort and filters", async () => {
  let request;
  const bgm = new C.Bangumi(
    new C.Http(async (r) => {
      request = r;
      return { status: 200, text: '{"data":[],"total":0}' };
    }),
    "",
    "https://api.bgm.lat",
  );
  await bgm.search("冰之城墙", 20, "score");
  assert.equal(request.url, "https://api.bgm.lat/v0/search/subjects?limit=20&offset=20");
  assert.equal(request.method, "POST");
  assert.deepEqual(JSON.parse(request.body), {
    keyword: "冰之城墙",
    sort: "score",
    filter: { type: [2] },
  });
});
test("qBittorrent 5.3 login accepts HTTP 204 and forwards its session cookie", async () => {
  const calls = [];
  const http = new C.Http(async (r) => {
    calls.push(r);
    if (r.url.endsWith("/auth/login"))
      return {
        status: 204,
        text: "",
        headers: { "set-cookie": "SID=new-version; HttpOnly; Path=/" },
      };
    assert.equal(r.headers.Cookie, "SID=new-version");
    return { status: 200, text: "v5.3.0", headers: {} };
  });
  const qb = new C.QBittorrent(http, {
    qbUrl: "http://127.0.0.1:8080",
    qbUser: "test",
    qbPassword: "test",
  });
  assert.equal(await qb.call("app/version"), "v5.3.0");
  assert.equal(calls.length, 2);
});

test("qBittorrent reuses its session and replaces it when connection credentials change", async () => {
  const h = harness(), p = plugin(h.http);
  const first = p.qb();
  await first.call("app/version");
  await p.qb().call("app/version");
  assert.equal(h.state.requests.filter((request) => request.url.endsWith("/auth/login")).length, 1);
  p.state.settings.qbUrl = "http://localhost:8081";
  p.state.settings.qbUser = "changed";
  const next = p.qb();
  assert.notEqual(first, next);
  assert.notEqual(first.settings.qbUrl, next.settings.qbUrl);
  await next.call("app/version");
  assert.equal(h.state.requests.filter((request) => request.url.endsWith("/auth/login")).length, 2);
});
test("second season maps local ep to stable Bangumi IDs and refuses ambiguity or wrong season", () => {
  const s = C.newShow(
    { id: 665390, name_cn: "冰之城墙 第二季", name: "氷の城壁 第2期" },
    Array.from({ length: 12 }, (_, i) => ({
      id: 1748923 + i,
      sort: 15 + i,
      ep: i + 1,
      type: 0,
    })),
  );
  assert.equal(C.resolveEpisode(s, "Ice.S02E06.1080p.mkv").id, 1748928);
  assert.equal(C.resolveEpisode(s, "Ice - 20 [1080p]").id, 1748928);
  assert.equal(C.resolveEpisode(s, "Ice.S01E06.1080p.mkv"), null);
  assert.equal(C.parseEpisode("Ice.S02E06.1080p"), 6);
  const overlap = C.newShow(
    { id: 1, name: "Show" },
    Array.from({ length: 12 }, (_, i) => ({
      id: 10 + i,
      sort: 8 + i,
      type: 0,
    })),
  );
  assert.equal(C.resolveEpisode(overlap, "Show - 08.mkv"), null);
  overlap.subscription.numbering = "absolute";
  assert.equal(C.resolveEpisode(overlap, "Show - 08.mkv").id, 10);
  s.episodes = s.episodes.filter((e) => e.ep !== 3);
  assert.equal(C.resolveEpisode(s, "Ice.S02E06.mkv").id, 1748928);
});
test("version rules distinguish simplified, dual subtitles, codec and subtitle format", () => {
  const sub = {
    feed: "https://example.test/rss",
    quality: "1080",
    start: 1,
    end: 12,
    profile: { language: "简中", codec: "HEVC", subtitle: "内封" },
  };
  assert.ok(
    C.previewMatch("[Group] Show - 01 [1080p HEVC][简日内封字幕]", sub),
  );
  for (const title of [
    "[Group] Show - 01 [1080p HEVC][简繁内封字幕]",
    "[Group] Show - 01 [1080p AVC][简日内封字幕]",
    "[Group] Show - 01 [1080p HEVC][简日内嵌字幕]",
  ])
    assert.ok(!C.previewMatch(title, sub), title);
  assert.equal(C.releaseTags("[1080p HEVC][简繁日内封字幕]").language, "简繁");
});
test("adding want-to-watch persists an offline sync job and syncs when token arrives", async () => {
  const h = harness(),
    p = plugin(h.http);
  p.state.settings.bgmToken = "";
  p.focusShow = () => {};
  p.bgm = () => ({
    call: async () => ({ id: 81, name: "New Show", eps: 1 }),
    episodes: async () => [{ id: 800, sort: 1, ep: 1, type: 0 }],
    send: async (job) => {
      h.state.collections[job.showId] = job.payload;
    },
  });
  const s = await p.addWish({ id: 81 });
  assert.equal(s.status, 1);
  assert.equal(p.state.queue[0].payload.type, 1);
  assert.equal(s.episodes[0].ep, 1);
  p.state.settings.bgmToken = "mock-token";
  await p.sync();
  assert.equal(h.state.collections[81].type, 1);
  assert.equal(p.state.queue.length, 0);
  assert.equal(await p.addWish({ id: 81 }), s);
  assert.equal(p.state.shows.length, 1);
});
test("metadata refresh retains watched files and episode IDs when upstream is empty or incomplete", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  s.episodes[0].watched = true;
  s.episodes[0].files = [{ path: "D:\\Anime\\one.mkv" }];
  let rows = [];
  p.bgm = () => ({
    call: async () => ({ total_episodes: 12 }),
    episodes: async () => rows,
  });
  await p.updateEpisodes(s);
  assert.equal(s.episodes.length, 12);
  assert.equal(s.episodes[0].watched, true);
  rows = [{ id: 100, sort: 1, ep: 1, type: 0, name: "Revised" }];
  await p.updateEpisodes(s);
  assert.equal(s.episodes.length, 12);
  assert.equal(s.episodes[0].title, "Revised");
  assert.equal(s.episodes[0].files[0].path, "D:\\Anime\\one.mkv");
});

test("older library entries fetch and persist Bangumi aliases once by their subject ID", async () => {
  const p = plugin(harness().http), show = fixture(), requests = [];
  p.state.shows = [show];
  let saved = 0;
  p.persist = async () => { saved++; };
  p.bgm = () => ({ call: async (route) => {
    requests.push(route);
    return { id: show.id, name: show.name, name_cn: show.title,
      infobox: [{ key: "别名", value: [{ v: "星轨故事" }] }] };
  } });
  await Promise.all([p.ensureBangumiAliases(show), p.ensureBangumiAliases(show)]);
  await p.ensureBangumiAliases(show);
  assert.deepEqual(requests, ["/v0/subjects/" + show.id]);
  assert.deepEqual(Array.from(show.bangumiAliases), ["星轨故事"]);
  assert.equal(saved, 1);
});
test("cancel want-to-watch pauses the rule and removes pending writes without inventing a DELETE API", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows = [s];
  p.state.settings.bgmToken = "";
  C.queueJob(p.state, {
    key: "collection:42",
    showId: 42,
    kind: "collection",
    payload: { type: 1 },
  });
  p.confirm = (_t, _d, fn) => fn();
  p.redraw = () => {};
  await p.cancelWish(s);
  assert.equal(s.status, 0);
  assert.equal(p.state.queue.length, 0);
  assert.equal(s.cancelRemotePending, false);
  assert.equal(h.state.requests.length, 0);
});
test("opening an existing search result selects the show and exposes removal without quarter discovery", () => {
  const p = plugin(harness().http),
    view = {
      selected: null,
      filter: "wish",
      tab: "review",
      render() {
        this.rendered = true;
      },
    };
  p.app = { workspace: { getLeavesOfType: () => [{ view }] } };
  p.focusShow({ id: 665390 });
  assert.equal(view.selected, 665390);
  assert.equal(view.filter, "wish");
  assert.equal(view.tab, "episodes");
  assert.equal(view.rendered, true);
  assert.equal(typeof p.removeShow, "function");
  assert.equal(p.seasonModal, undefined);
});

test("manual mark-through marks only earlier normal episodes and queues them without watching future or specials", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.settings.bgmToken = "";
  s.status = 3;
  p.state.shows = [s];
  s.episodes.push({ id: 999, sort: 1, type: 1, watched: false, files: [] });
  await p.markThrough(s, s.episodes[3]);
  await p.cleanupChain;
  assert.equal(s.episodes.filter((e) => e.watched).length, 4);
  assert.equal(s.episodes[4].watched, false);
  assert.equal(s.episodes.at(-1).watched, false);
  assert.equal(p.state.queue.filter((j) => j.kind === "episode").length, 4);
});

test("background refresh does not block foreground actions and deduplicates concurrent polls", async () => {
  const p = plugin(harness().http);
  let finish,
    started = 0,
    clicked = false;
  const background = p.run(() => {
    started++;
    return new Promise((r) => {
      finish = r;
    });
  }, true);
  await Promise.resolve();
  await p.run(async () => {
    clicked = true;
  });
  assert.equal(clicked, true);
  assert.equal(p.busy, false);
  const duplicate = p.run(async () => {
    started++;
  }, true);
  assert.equal(duplicate, background);
  assert.equal(started, 1);
  finish();
  await background;
  assert.equal(p.backgroundTasks.size, 0);
});
test("background failure and foreground failure both release their own task state", async () => {
  const p = plugin(harness().http);
  await p.run(async () => {
    throw Error("network failed");
  }, true);
  assert.equal(p.backgroundTasks.size, 0);
  assert.equal(p.busy, undefined);
  await p.run(async () => {
    throw Error("action failed");
  });
  assert.equal(p.busy, false);
  let ok = false;
  await p.run(async () => {
    ok = true;
  });
  assert.ok(ok);
});
test("account sync retains progress on partial failures and never overwrites a concurrent local edit", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  s.status = 3;
  s.episodes[0].watched = true;
  const row = {
    subject_id: 42,
    type: 2,
    rate: 9,
    comment: "remote",
    subject: { id: 42, name: "Star Rail" },
  };
  p.bgm = () => ({
    call: async () => ({ username: "test" }),
    pages: async (endpoint) => {
      if (endpoint.includes("subject_type")) return [row];
      s.localRevision = (s.localRevision || 0) + 1;
      throw Error("offline");
    },
  });
  await p.syncBangumi();
  assert.equal(s.status, 3);
  assert.equal(s.episodes[0].watched, true);
  assert.equal(p.accountPromise, null);
  assert.equal(p.busy, undefined);
});
test("cleanup refuses a pack containing an unwatched episode", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.settings.bgmToken = "";
  p.state.shows = [s];
  s.status = 3;
  for (const [i, e] of s.episodes.slice(0, 2).entries())
    e.files = [
      {
        hash: "pack",
        index: i,
        episodeId: e.id,
        progress: 1,
        taskTitle: "pack",
      },
    ];
  h.state.tasks = [{ hash: "pack" }];
  await p.markThrough(s, s.episodes[0]);
  await p.cleanupChain;
  assert.equal(h.state.tasks.length, 1);
  assert.equal(s.episodes[0].files.length, 1);
  assert.equal(s.episodes[1].watched, false);
});
test("cleanup deletes a watched single-episode task and retains its watch record", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.settings.bgmToken = "";
  p.state.shows = [s];
  s.status = 3;
  s.episodes[0].files = [
    { hash: "one", index: 0, episodeId: 100, progress: 1, taskTitle: "one" },
  ];
  h.state.tasks = [{ hash: "one" }];
  h.state.files.one = [{ index: 0, name: "Show - 01.mkv", progress: 1 }];
  await p.markThrough(s, s.episodes[0]);
  await p.cleanupChain;
  assert.equal(h.state.tasks.length, 0);
  assert.equal(s.episodes[0].files.length, 0);
  assert.equal(s.episodes[0].watched, true);
});

test("status push succeeds even when pausing the downloader fails and preserves review fields", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows = [s];
  s.rate = 9;
  s.comment = "existing review";
  s.private = true;
  s.subscription.enabled = true;
  p.updateSubscriptionRule = async () => {
    throw Error("downloader offline");
  };
  await p.changeStatus(s, 5);
  await Promise.all([...p.backgroundTasks.values()]);
  assert.equal(s.status, 5);
  assert.equal(h.state.collections[42].type, 5);
  assert.equal(h.state.collections[42].rate, 9);
  assert.equal(h.state.collections[42].comment, "existing review");
  assert.equal(h.state.collections[42].private, true);
  assert.match(s.ruleError, /offline/);
  assert.equal(p.state.queue.length, 0);
});
test("checking remote collections keeps local intent, records conflicts and never fetches every episode", async () => {
  const p = plugin(harness().http),
    s = fixture();
  s.status = 3;
  p.state.shows = [s];
  p.bgm = () => ({
    call: async () => ({ username: "me" }),
    pages: async (route) => {
      assert.match(route, /subject_type=2/);
      return [
        { subject_id: 42, type: 2, rate: 8, subject: { id: 42, name: "show" } },
      ];
    },
  });
  await p.syncBangumi();
  assert.equal(s.status, 3);
  assert.equal(s.remoteConflict.status, 2);
  assert.equal(s.episodes.length, 12);
  await p.resolveConflict(s, true);
  assert.equal(s.status, 2);
  assert.equal(s.rate, 8);
  assert.equal(s.remoteConflict, null);
});
test("manual account check respects removed shelf entries and imports only missing subjects", async () => {
  const p = plugin(harness().http);
  p.state.hiddenShows = [7];
  p.bgm = () => ({
    call: async () => ({ username: "me" }),
    pages: async () => [
      { subject_id: 7, type: 1, subject: { id: 7, name: "hidden" } },
      { subject_id: 8, type: 3, subject: { id: 8, name: "new" } },
    ],
  });
  assert.equal(await p.syncBangumi(), 1);
  assert.equal(p.state.shows.length, 1);
  assert.equal(p.state.shows[0].id, 8);
  assert.equal(p.state.shows[0].status, 3);
});
test("a newer edit arriving during a push is drained without losing its queue revision", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows = [s];
  let sends = [];
  p.bgm = () => ({
    send: async (job) => {
      sends.push(job.payload.type);
      if (sends.length === 1)
        C.queueJob(p.state, {
          key: "collection:42",
          kind: "collection",
          showId: 42,
          payload: { type: 5 },
        });
    },
  });
  C.queueJob(p.state, {
    key: "collection:42",
    kind: "collection",
    showId: 42,
    payload: { type: 3 },
  });
  await p.sync();
  assert.deepEqual(sends, [3, 5]);
  assert.equal(p.state.queue.length, 0);
});
test("disabled cleanup preserves watched files and download tasks", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows = [s];
  p.state.settings.cleanupAfterWatch = false;
  s.status = 3;
  s.episodes[0].files = [
    { hash: "keep", index: 0, episodeId: 100, progress: 1, taskTitle: "keep" },
  ];
  h.state.tasks = [{ hash: "keep" }];
  await p.markThrough(s, s.episodes[0]);
  await p.cleanupChain;
  assert.equal(h.state.tasks.length, 1);
  assert.equal(s.episodes[0].watched, true);
  assert.equal(s.episodes[0].files.length, 1);
});
test("watched cleanup prunes empty torrent subfolders and keeps folders with other files", async (t) => {
  const p = plugin(harness().http), show = fixture();
  const os = require("node:os"), path = require("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-empty-release-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  p.state.shows = [show];
  p.state.settings.downloadRoot = root;
  const series = path.join(root, show.title);
  p.libraryDirectories = async () => [series];
  p.showFolder = async () => series;
  const release = path.join(series, "episode pack");
  const nested = path.join(release, "videos");
  const shared = path.join(series, "shared");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, "notes.txt"), "keep");
  show.subscription.savePath = series;
  const episode = show.episodes[0];
  episode.watched = true;
  episode.files = [path.join(nested, "tv.mp4"), path.join(release, "alternate.mkv"), path.join(shared, "video.mp4")]
    .map((filename, index) => {
      fs.writeFileSync(filename, "video");
      fs.writeFileSync(filename + ".anilink.xml", "<i/>");
      return { path: filename, hash: "pack", index, localOnly: true, progress: 1, episodeId: episode.id };
    });
  await p.cleanupWatched(show, [episode]);
  assert.equal(episode.files.length, 0);
  assert.equal(fs.existsSync(release), false);
  assert.deepEqual(fs.readdirSync(shared), ["notes.txt"]);
  assert.ok(fs.existsSync(series));
});

test("download ordering timestamp comes from completed local release, not the broadcast date", () => {
  const s = fixture();
  s.date = "2099-01-01";
  C.mergeFiles(
    s,
    [
      {
        hash: "h",
        name: "Show - 01.mkv",
        save_path: "D:\\Anime",
        completion_on: 100,
        tags: C.episodeDownloadTag(s.id, s.episodes[0].id),
      },
    ],
    [[{ index: 0, name: "Show - 01.mkv", progress: 1 }]],
    {},
  );
  assert.equal(s.episodes[0].files[0].completedAt, 100000);
  C.mergeFiles(
    s,
    [
      {
        hash: "h",
        name: "Another name",
        save_path: "D:\\Anime",
        completion_on: 200,
      },
    ],
    [[{ index: 0, name: "Renamed to deceptive - 09.mkv", progress: 1 }]],
    {},
  );
  assert.equal(s.episodes[0].files[0].completedAt, 100000);
  assert.equal(s.episodes[0].files[0].name, "Renamed to deceptive - 09.mkv");
});

test("season episode codes take priority over a hyphenated number in the show title", () => {
  const show = C.newShow({ id: 42, name: "Fixture 第三季" }, [
    { id: 8, sort: 32, ep: 8, type: 0 },
    { id: 9, sort: 33, ep: 9, type: 0 },
  ]);
  show.subscription = { ...show.subscription, feed: "https://example.test/rss", numbering: "local", start: 8, end: 9 };
  const single = "Fixture.1-2.2024.S03E08.Title.1080p.mkv";
  const batch = "Fixture.1-2.2024.S03E08-E09.1080p.mkv";
  assert.equal(C.resolveEpisode(show, single, null).id, 8);
  assert.equal(C.resolveEpisode(show, single.replace("S03", "S02"), null), null);
  assert.equal(C.resolveEpisode(show, batch, null), null);
  assert.ok(C.previewMatch(single, show.subscription));
  assert.equal(C.previewMatch(batch, show.subscription), false);
  assert.equal(C.resolveEpisode(show, "Fixture - 32.mkv", null).id, 8);
  show.subscription.numbering = "absolute";
  assert.equal(C.resolveEpisode(show, single, null).id, 8);
});

test("a scan discards stale file lists and rechecks completion after saving", async (t) => {
  const path = require("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "anilink-scan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "opaque.mkv"), "video");
  for (const change of ["feed", "client", "moving", "checkingUP", "category", "disabled", "removed", "session", "stable"]) {
    const h = harness(), p = plugin(h.http), show = fixture();
    p.state.settings.clearCompletedTasks = true;
    p.state.shows = [show];
    const hash = "e".repeat(40), episode = show.episodes[2];
    const task = { hash, category: C.feedPath(show), save_path: root, progress: 1,
      state: "uploading", tags: C.episodeDownloadTag(show.id, episode.id) };
    h.state.tasks.push(task);
    const client = p.qb();
    let deletes = 0;
    const transport = p.http.transport;
    p.http.transport = async (request) => {
      if (change === "session" && request.url.endsWith("/torrents/delete") && ++deletes === 1)
        return { status: 403, text: "expired", headers: {} };
      return transport(request);
    };
    client.files = async () => {
      if (change === "feed") show.subscription.feed = "https://example.test/new";
      if (change === "client") p.state.settings.qbUser = "changed";
      return [{ index: 3, name: "opaque.mkv", size: 5, progress: 1 }];
    };
    p.persist = async () => {
      if (change === "category") task.category = "other";
      if (change === "disabled") p.state.settings.clearCompletedTasks = false;
      if (change === "removed") episode.files = [];
      if (change === "moving" || change === "checkingUP") task.state = change;
    };
    await p.syncDownloadFiles();
    if (change === "session") assert.equal(deletes, 1);
    assert.equal(h.state.tasks.length, change === "stable" ? 0 : 1, change);
    if (["feed", "client", "removed"].includes(change)) assert.equal(episode.files.length, 0, change);
    else {
      assert.equal(episode.files[0].index, 3, change);
      assert.equal(episode.files[0].localOnly, change === "stable", change);
    }
  }
});

test("download association uses the episode tag and RSS hash before cleaning completed tasks", async (t) => {
  const h = harness(), p = plugin(h.http), show = fixture();
  const os = require("node:os"), path = require("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-download-bind-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  p.state.shows = [show];
  p.state.settings.clearCompletedTasks = true;
  show.subscription.feed = "https://example.test/rss";
  const category = C.feedPath(show);
  const rssHash = "a".repeat(40);
  const titleOnly = "b".repeat(40);
  const rssWithoutId = "c".repeat(40);
  const samples = [
    { hash: "d".repeat(40), file: "Unnumbered.mkv", tags: C.episodeDownloadTag(show.id, show.episodes[2].id) },
    { hash: rssHash, file: "Renamed - 02.mkv" },
    { hash: titleOnly, file: "Fixture - 01.mkv" },
    { hash: rssWithoutId, file: "Arbitrarily renamed.mkv" },
  ];
  for (const { hash, file, tags } of samples) {
    fs.writeFileSync(path.join(root, file), "sample");
    h.state.tasks.push({ hash, name: "Renamed task", category, tags, save_path: root, progress: 1 });
    h.state.files[hash] = [{ index: 0, name: file, progress: 1 }];
  }
  h.state.feeds[category] = show.subscription.feed;
  h.state.articles[category] = [
    { title: "Fixture - 01", torrentURL: "https://mikanani.me/Download/20261129/" + rssHash + ".torrent",
      link: "https://bgm.tv/ep/" + show.episodes[3].id },
    { title: "Fixture - 02", torrentURL: "https://mikanani.me/Download/20261129/" + rssWithoutId + ".torrent" },
  ];
  p.ensureDownloader = async () => { throw Error("refresh should not start the downloader"); };
  const saved = [];
  p.saveData = async (state) => { saved.push(state); };
  await p.refresh(true);
  assert.deepEqual(h.state.tasks.map((task) => task.hash), [titleOnly]);
  assert.equal(show.episodes[0].files.length, 0);
  assert.equal(show.episodes[1].files[0].name, samples[3].file);
  assert.equal(show.episodes[2].files[0].name, samples[0].file);
  assert.equal(show.episodes[3].files[0].name, samples[1].file);
  assert.equal(show.unmatched[0].name, samples[2].file);
  assert.ok(saved.some((state) => state.shows[0].episodes[3].files.some((file) => file.hash === rssHash)));
  show.subscription = { ...show.subscription, feed: "https://example.test/other", numbering: "absolute" };
  await p.refresh(true);
  assert.equal(show.episodes[3].files[0].localOnly, true);
  assert.equal(show.episodes[3].files[0].hash, rssHash);
  assert.ok(fs.existsSync(path.join(root, samples[1].file)));
});

test("single-episode releases bind both torrent variants by index while packs stay unassigned", async (t) => {
  const h = harness(), p = plugin(h.http), show = fixture();
  const os = require("node:os"), path = require("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-variants-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  p.state.shows = [show];
  p.state.settings.clearCompletedTasks = true;
  show.subscription.feed = "https://example.test/rss";
  const category = C.feedPath(show);
  const episode = show.episodes[0];
  const tag = C.episodeDownloadTag(show.id, episode.id);
  const variants = "d".repeat(40), pack = "e".repeat(40), newRelease = "f".repeat(40);
  for (const [hash, tags, names] of [
    [variants, tag, ["broadcast.mp4", "alternative.mp4"]],
    [pack, tag, ["part-a.mp4", "part-b.mp4"]],
    [newRelease, `${tag},${C.SINGLE_EPISODE_TASK_TAG}`, ["first.mkv", "second.mkv"]],
  ]) {
    h.state.tasks.push({ hash, tags, category, name: "Renamed task", save_path: root, progress: 1 });
    h.state.files[hash] = names.map((name, index) => {
      fs.writeFileSync(path.join(root, name), "video");
      return { index, name, progress: 1 };
    });
  }
  h.state.feeds[category] = show.subscription.feed;
  h.state.articles[category] = [
    { title: "Fixture - EP01 [Two Versions]", torrentURL: `magnet:?xt=urn:btih:${variants}` },
    { title: "Fixture - 01-02", torrentURL: `magnet:?xt=urn:btih:${pack}` },
  ];
  h.state.tasks[0].progress = 0.75;
  h.state.tasks[0].state = "stalledDL";
  h.state.files[variants][1].progress = 0.5;
  episode.files.push({ hash: variants, index: 1, episodeId: episode.id, progress: 0.5 });
  show.unmatched = [{ hash: variants, index: 0, episodeId: null, progress: 1 }];
  await p.refresh(true);
  const partial = episode.files.filter((file) => file.hash === variants);
  assert.equal(partial.length, 2);
  assert.equal(partial.find((file) => file.index === 0).localExists, true);
  assert.equal(partial.find((file) => file.index === 1).downloadState, "stalledDL");
  assert.ok(h.state.tasks.some((task) => task.hash === variants));
  h.state.tasks[0].progress = 1;
  h.state.tasks[0].state = "uploading";
  h.state.files[variants][1].progress = 1;
  await p.refresh(true);
  const bindings = Array.from(episode.files).sort((a, b) => a.hash.localeCompare(b.hash) || a.index - b.index);
  assert.deepEqual(bindings.map((file) => [file.hash, file.index, file.localExists]), [
    [variants, 0, true], [variants, 1, true], [newRelease, 0, true], [newRelease, 1, true],
  ]);
  assert.deepEqual(Array.from(show.unmatched, (file) => file.hash), [pack, pack]);
  assert.deepEqual(h.state.tasks.map((task) => task.hash), [pack]);
});

test("changing downloader during reservation never forwards the old session to another server", async () => {
  const h = harness(), p = plugin(h.http), show = fixture();
  p.state.shows = [show];
  p.showFolder = async () => require("node:os").tmpdir();
  p.reserveRelease = async () => { p.state.settings.qbUrl = "http://localhost:49999"; };
  await p.downloadRelease(show, { title: "Opaque", url: "magnet:?xt=urn:btih:" + "a".repeat(40) }, true, 104);
  assert.equal(p.state.settings.qbUrl, "http://localhost:49999");
  assert.ok(!h.state.requests.some(req => req.url.endsWith("/torrents/add")));
});

test("manual download sends the episode already selected by the caller as a qBittorrent tag", async () => {
  const h = harness(), p = plugin(h.http), show = fixture();
  let reserved = false;
  if (p.reserveRelease) p.engine = { async call(op, args) {
    if (op === "scan") return {};
    if (op === "bindingsSince") return {revision:0,rows:[]};
    assert.equal(op, "receipt");
    if (args.strict) {
      assert.equal(args.subject, 42);
      assert.equal(args.episode, 104);
      assert.equal(args.hashes[0].length, 40);
      reserved = true;
    }
    return {episode:104,single:false};
  }};
  p.state.shows = [show];
  p.showFolder = async () => require("node:os").tmpdir();
  const request = p.http.request.bind(p.http);
  p.http.request = async (url, method, body) => {
    if (url === "https://example.test/sample.torrent")
      return { arrayBuffer: Uint8Array.from(Buffer.from("d4:infod4:name6:sampleee")).buffer };
    if (url.endsWith("/torrents/add")) {
      if (p.reserveRelease) assert.equal(reserved, true);
      assert.match(Buffer.from(body).toString(), /name="tags"\r\n\r\nAniLink-42-Episode-104\r\n/);
      return { text: "Ok." };
    }
    return request(url, method, body);
  };
  await p.downloadRelease(show, { title: "Unnumbered", url: "https://example.test/sample.torrent" }, true, 104);
  await assert.rejects(p.downloadRelease(show, { title: "Unnumbered", url: "https://example.test/sample.torrent",
    link: "https://bgm.tv/ep/999" }, true, 104), /选定分集不一致/);
});

test("local scanning keeps a bound file after a rename and leaves a plausible title unassigned", async (t) => {
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const root = fs.mkdtempSync(join(tmpdir(), "anilink-local-identity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = plugin(harness().http);
  const show = fixture();
  p.state.shows = [show];
  p.libraryDirectories = async () => [root];
  const scan = () => Object.getPrototypeOf(p).scanLocalVideos.call(p);
  const original = join(root, "source.mkv"), renamed = join(root, "Fixture - 07.mkv");
  fs.writeFileSync(original, "video");
  fs.writeFileSync(join(root, "Star Rail - 02.mkv"), "unassigned");
  const binding = { episodeId: 100, path: original, localOnly: true, progress: 1 };
  show.episodes[0].files.push(binding);
  await scan();
  assert.ok(binding.localIdentity);
  assert.equal(show.episodes[1].files.length, 0);
  assert.equal(show.unmatched.length, 1);
  fs.renameSync(original, renamed);
  await scan();
  assert.equal(binding.path, renamed);
  assert.equal(binding.localExists, true);
  assert.equal(show.unmatched.length, 1);
});

test("cleanup preserves torrents containing videos absent from local metadata", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  p.state.shows = [s];
  s.status = 3;
  s.episodes[0].files = [
    {
      hash: "unknown",
      index: 0,
      episodeId: 100,
      progress: 1,
      taskTitle: "unknown",
    },
  ];
  h.state.tasks = [{ hash: "unknown" }];
  h.state.files.unknown = [
    { index: 0, name: "Show - 01.mkv", progress: 1 },
    { index: 1, name: "Bonus.mkv", progress: 1 },
  ];
  await p.markThrough(s, s.episodes[0]);
  await p.cleanupChain;
  assert.equal(h.state.tasks.length, 1);
  assert.equal(s.episodes[0].files.length, 1);
  assert.equal(s.episodes[0].watched, true);
});

test("first-time binding saves a current video once and rejects a row removed while validating", async (t) => {
  const path = require("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "anilink-bind-once-"));
  t.after(() => {
    assert.ok(path.basename(root).startsWith("anilink-bind-once-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  let chooser, save;
  const element = {
    addClass() {},
    empty() {},
    createDiv() { return this; },
    createEl(tag, options) {
      const child = { createEl() {}, value: "" };
      if (tag === "select") chooser = child;
      if (tag === "button" && options.text === "保存绑定") save = child;
      return child;
    },
  };
  class Modal {
    modalEl = element;
    contentEl = element;
    open() { this.onOpen(); }
    close() { this.onClose(); }
  }
  const p = plugin(harness().http, undefined, Modal);
  p.run = (fn) => fn();
  const show = fixture();
  const episode = show.episodes[0];
  const file = { path: path.join(root, "unnumbered.mkv"), progress: 1, localOnly: true };
  fs.writeFileSync(file.path, "fixture video");
  p.state.shows = [show];
  show.unmatched = [file];
  await p.mappingModal(show);
  chooser.value = String(episode.id);
  const staleSave = save.onclick();
  show.unmatched = [];
  await assert.rejects(staleSave, /记录已更新/);
  assert.equal(episode.files.length, 0);
  show.unmatched = [file];
  await p.mappingModal(show);
  chooser.value = String(episode.id);
  await save.onclick();
  assert.equal(episode.files[0], file);
  assert.equal(file.episodeId, episode.id);
  assert.equal(file.localIdentity, C.localMediaIdentity(fs.statSync(file.path)));
  assert.equal(show.unmatched.length, 0);
});

test("cleanup preserves active torrents when their video is replaced or their save directory moves", async (t) => {
  const path = require("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "anilink-active-cleanup-"));
  t.after(() => {
    assert.ok(path.basename(root).startsWith("anilink-active-cleanup-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const h = harness();
  const p = plugin(h.http);
  const show = fixture(), episode = show.episodes[0];
  p.state.shows = [show];
  episode.watched = true;
  const filename = "video.mkv";
  const video = path.join(root, filename);
  fs.writeFileSync(video, "original");
  const file = { name: filename, path: video, localIdentity: C.localMediaIdentity(fs.statSync(video)),
    hash: "active", index: 0, progress: 1, episodeId: episode.id };
  episode.files = [file];
  h.state.tasks = [{ hash: "active", save_path: root }];
  h.state.files.active = [{ name: filename, index: 0, progress: 1 }];

  const moved = path.join(root, "moved");
  fs.mkdirSync(moved);
  fs.writeFileSync(path.join(moved, filename), "another release");
  h.state.tasks[0].save_path = moved;
  await p.cleanupWatched(show, [episode]);
  assert.equal(h.state.tasks.length, 1);
  assert.equal(fs.readFileSync(path.join(moved, filename), "utf8"), "another release");

  h.state.tasks[0].save_path = root;
  fs.renameSync(video, path.join(root, "original.mkv"));
  fs.writeFileSync(video, "replacement");
  await p.cleanupWatched(show, [episode]);
  assert.equal(h.state.tasks.length, 1);
  assert.equal(episode.files[0], file);
  assert.equal(fs.readFileSync(video, "utf8"), "replacement");
});
test("single subject inspection refuses an edit that arrived during remote reads", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  p.bgm = () => ({
    call: async (route) =>
      route === "/v0/me" ? { username: "me" } : { type: 2, rate: 9 },
    pages: async () => {
      s.localRevision = 1;
      return [];
    },
  });
  await assert.rejects(p.inspectRemoteShow(s), /本地记录已变化/);
  assert.equal(s.status, 1);
  assert.equal(s.remoteConflict, undefined);
});
test("explicit remote adoption merges episode records without deleting local files", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.state.shows = [s];
  s.episodes[0].files = [{ path: "keep.mkv" }];
  s.remoteConflict = {
    status: 3,
    rate: 7,
    comment: "remote",
    private: false,
    episodeStates: { 100: true, 101: false },
  };
  await p.resolveConflict(s, true);
  assert.equal(s.episodes[0].watched, true);
  assert.equal(s.episodes[1].watched, false);
  assert.equal(s.episodes[0].files[0].path, "keep.mkv");
  assert.equal(s.rate, 7);
  assert.equal(s.episodeStates, undefined);
});
test("declared regular episode count is distinct from total including specials", async () => {
  const p = plugin(harness().http),
    s = fixture();
  p.bgm = () => ({
    call: async () => ({ eps: 12, total_episodes: 14 }),
    episodes: async () => [
      ...s.episodes.map((e) => ({ ...e, name: e.title })),
      { id: 999, sort: 1, type: 1 },
      { id: 998, sort: 2, type: 1 },
    ],
  });
  await p.updateEpisodes(s);
  assert.equal(s.total, 12);
  assert.equal(s.episodes.length, 14);
});
test("unloading closes owned modals without detaching workspace leaves", () => {
  const p = plugin(harness().http);
  let closed = 0;
  p.panels = new Set([
    {
      close() {
        closed++;
      },
    },
  ]);
  p.app = {
    workspace: {
      detachLeavesOfType() {
        throw Error("must not detach");
      },
    },
  };
  p.onunload();
  assert.equal(p.disposed, true);
  assert.equal(closed, 1);
});
test("season label before episode separator is not mistaken for an episode range", () => {
  assert.equal(
    C.parseEpisode("[Tsukigakirei] Ao no Hako Season 2 - 05 [1080P].mp4"),
    5,
  );
  assert.equal(C.parseEpisode("Ao no Hako Season 2 - 01-12 [1080P].mkv"), null);
  const show = C.newShow(
    { id: 548156, name_cn: "青之箱 第二季" },
    Array.from({ length: 12 }, (_, i) => ({
      id: 500 + i,
      type: 0,
      sort: 26 + i,
      ep: 1 + i,
    })),
  );
  show.subscription.numbering = "local";
  assert.equal(
    C.resolveEpisode(show, "Ao no Hako Season 2 - 05 [1080P].mp4")?.id,
    504,
  );
});

test("release profiles merge resolution casing and keep different subtitle formats separate", () => {
  const a = C.releaseTags("[Group] Anime - 01 [1080p avc][简日内嵌]");
  const b = C.releaseTags("[Group] Anime - 02 [1080P AVC][简日内嵌]");
  assert.deepEqual(a, b);
  assert.notDeepEqual(
    a,
    C.releaseTags("[Group] Anime - 03 [1080P AVC][简日内封]"),
  );
});
test("Mikan fallback includes original title and a short title without losing subject verification", () => {
  const names = C.sourceQueries(
    {
      title: "魔法姐妹露露特莉莉 第2部分",
      name: "魔法の姉妹ルルットリリィ 第2クール",
    },
    "魔法姐妹露露特莉莉 第2部分",
  );
  assert.ok(names.includes("魔法の姉妹ルルットリリィ"));
  assert.ok(names.includes("露露特莉莉"));
});
test("subscription waits for downloader readiness before creating its feed and rule", async () => {
  const h = harness(),
    p = plugin(h.http),
    s = fixture();
  s.rssError = "net::ERR_CONNECTION_REFUSED";
  let ready = false;
  p.ensureDownloader = async () => {
    ready = true;
  };
  const install = p.qb().install;
  const client = p.qb();
  client.install = async function (...args) {
    assert.equal(ready, true);
    return install.apply(this, args);
  };
  p.qb = () => client;
  await p.installSubscription(s, {
    ...s.subscription,
    feed: "https://example.test/rss",
    keyword: "Star",
    start: 1,
    end: 12,
    enabled: false,
  });
  assert.ok(h.state.rules["AniLink-42"]);
  assert.equal(s.rssError, undefined);
});

test("concurrent local downloader starts wait for one startup before retrying Web UI", async () => {
  const h = harness(),
    p = plugin(h.http);
  let started = false,
    starts = 0;
  p.state.settings.qbUrl = "http://127.0.0.1:8080";
  p.qb = () => ({
    call: async () => {
      if (!started) throw Error("net::ERR_CONNECTION_REFUSED");
      return "v5.3.0";
    },
  });
  p.openDownloader = async () => {
    starts++;
    started = true;
  };
  await Promise.all([p.ensureDownloader(), p.ensureDownloader()]);
  assert.equal(starts, 1);
});

test("season prefix before episode separator is not rejected as a batch in download rules", () => {
 const title = "[LoliHouse] 青之芦苇 第二季 / Ao Ashi S2 - 06 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕]";
 const profile = C.releaseTags(title);
 assert.ok(C.previewMatch(title, {feed:"https://example.test/rss",profile,quality:profile.quality,language:profile.language,start:1,end:12}));
 assert.ok(C.sourceQueries({title:"赛博朋克：边缘行者 2"}, "").includes("边缘行者"));
});

test("mark through updates the focused episode before background cleanup finishes", async () => {
  const h = harness(), p = plugin(h.http), s = fixture();
  p.state.settings.bgmToken = "";
  p.state.shows = [s];
  let release;
  p.cleanupWatched = () => new Promise((resolve) => { release = resolve; });
  let rendered = 0;
  const view = { selected: s.id, render() { rendered++; } };
  p.app = { workspace: { getLeavesOfType: () => [{ view }] } };
  await p.markThrough(s, s.episodes[1]);
  assert.equal(s.episodes[0].watched, true);
  assert.equal(s.episodes[1].watched, true);
  assert.equal(view.episodeFocus, s.episodes[2].id);
  assert.ok(rendered > 0);
  release();
  await p.cleanupChain;
});

test("last episode completion follows the Bangumi preference", () => {
  const h = harness(), p = plugin(h.http), s = fixture();
  s.status = 3;
  for (const episode of s.episodes) episode.watched = true;
  p.state.settings.bgmAutoComplete = false;
  p.completeWatchedShow(s, s.episodes.at(-1));
  assert.equal(s.status, 3);
  p.state.settings.bgmAutoComplete = true;
  p.completeWatchedShow(s, s.episodes.at(-1));
  assert.equal(s.status, 2);
  assert.equal(p.state.queue.find((job) => job.kind === "collection").payload.type, 2);
});

test("subscription actions show progress and surface connection failures", async () => {
  const notices = [];
  const p = plugin(harness().http, class {
    constructor(message) { this.message = message; notices.push(this); }
    hide() { this.hidden = true; }
  });
  const show = fixture();
  show.subscription.feed = "https://example.test/rss";
  p.ensureDownloader = async () => { throw Error("ECONNREFUSED"); };
  const pending = p.removeSubscriptionWithFeedback(show);
  assert.match(notices[0].message, /正在移除订阅/);
  await pending;
  assert.equal(notices[0].hidden, true);
  assert.match(notices[1].message, /移除订阅失败.*qBittorrent/);
  assert.equal(show.subscription.feed, "https://example.test/rss");
  p.ensureDownloader = async () => {};
  p.removeManagedSubscription = async () => {};
  await p.removeSubscriptionWithFeedback(show);
  assert.match(notices.at(-1).message, /已移除/);
  assert.equal(show.subscription.feed, "");
});

test("collection status alone preserves files until a confirmed episode cleanup", async (t) => {
  const h = harness(), p = plugin(h.http), s = fixture();
  const path = require("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "anilink-watched-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "show");
  fs.mkdirSync(folder);
  const media = path.join(folder, "episode.mkv");
  fs.writeFileSync(media, "");
  const unrelated = path.join(folder, "keep.txt");
  fs.writeFileSync(unrelated, "");
  p.state.settings.downloadRoot = root;
  p.state.shows = [s];
  s.subscription.savePath = folder;
  s.episodes[0].files = [{ path: media, localOnly: true, progress: 1 }];
  await p.changeStatus(s, 2);
  await p.cleanupChain;
  assert.equal(fs.existsSync(media), true);
  s.episodes[0].watched = true;
  p.queueWatchedCleanup(s, [s.episodes[0]], true);
  await p.cleanupChain;
  assert.equal(fs.existsSync(media), false);
  assert.equal(fs.existsSync(unrelated), true);
  fs.unlinkSync(unrelated);
  p.queueWatchedCleanup(s, [s.episodes[0]], true);
  await p.cleanupChain;
  assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.existsSync(root), true);
});

test("exit synchronization can drain the queue after normal background work is disposed", async () => {
  const h = harness(), p = plugin(h.http), s = fixture();
  p.state.shows = [s];
  C.queueJob(p.state, { key: `collection:${s.id}`, kind: "collection", showId: s.id, payload: { type: 3 } });
  p.disposed = true;
  await p.sync();
  assert.equal(p.state.queue.length, 1);
  p.exitSyncRunning = true;
  await p.sync();
  assert.equal(p.state.queue.length, 0);
});

test("danmaku merge replaces shifted duplicates and recalibrates saved-only entries", () => {
  const appSource = require("./app-source.cjs");
  const api = appSource.loadFns(["alignDanmakuNode", "mergeDanmakuNodes"]);
  const node = (time, id) => {
    const attrs = new Map([["p", [time, 1, 25, 0, 1, 0, "user", id].join(",")]]);
    return { textContent: "same text", getAttribute: (key) => attrs.get(key) ?? null, setAttribute: (key, value) => attrs.set(key, value) };
  };
  const fresh = node(82, "123");
  const old = node(82, "123");
  const legacy = node(81, "123");
  const savedOnly = node(90, "124");
  api.alignDanmakuNode(fresh, 42, (time) => time + 0.9);
  for (const entry of [old, savedOnly]) api.alignDanmakuNode(entry, 42, (time) => time + 0.4);
  const kept = api.mergeDanmakuNodes([fresh].values(), [old, legacy, savedOnly], new Map([["42", (time) => time + 0.9]]));
  assert.equal(kept.length, 1);
  assert.equal(kept[0], savedOnly);
  assert.equal(Number(savedOnly.getAttribute("p").split(",")[0]), 90.9);
  assert.equal(Number(fresh.getAttribute("p").split(",")[0]), 82.9);
});

test("date-only episode schedules use the Japan day and keep the broadcast day provisional", () => {
  const before = C.japanBroadcastDate(new Date("2026-11-22T14:59:59Z"));
  const after = C.japanBroadcastDate(new Date("2026-11-22T15:00:00Z"));
  assert.equal(C.episodeAirState("2026-11-23", before), "future");
  assert.equal(C.episodeAirState("2026-11-23", after), "today");
  assert.equal(C.episodeAirState("2026-11-22", after), "past");
  assert.equal(C.episodeAirState("", after), "unknown");
});

test("recent updates sort resource waits and upcoming episodes in ascending date order", () => {
  const rows = vm.runInNewContext(require("../scripts/shelf-source.cjs")+";shelfRows", {
    C: { ...C, japanBroadcastDate: () => "2026-11-24" },
  });
  const show = (id, airdate) => ({
    id, title: String(id), episodes: [{ type: 0, watched: false, files: [], airdate }],
  });
  const original = [show(22, "2026-11-22"), show(26, "2026-11-26"),
    show(21, "2026-11-21"), show(25, "2026-11-25")];
  const view = {filter:"all",query:""};
  view.p = { state: { shows: original, settings: { shelfSort: "ready" } } };
  for (const dateFormat of ["yyyy/mm/dd", "mm/dd/yyyy", "dd/mm/yyyy", "yyyymmdd"]) {
    view.p.state.settings.dateFormat = dateFormat;
    assert.deepEqual(Array.from(rows(view), row=>row.show.id), [21, 22, 25, 26]);
    assert.equal(view.p.state.shows, original);
  }
});
test("single feature subscriptions isolate the film from extras and respect watched state", () => {
  const main = { id: 1554175, type: 0, sort: 1, watched: false };
  const show = { id: 578262, total: 1, episodes: [main, { type: 1, title: "特别舞台问候" }] };
  const rows = ["观影礼仪讲座剧场","特别舞台问候","[Movie]","[PV1]"].map(suffix =>
    ({ title: "[组] 剧场版「BanG Dream! Ave Mujica prima aurora」" + suffix + " [1080P AVC][简体内嵌]" }));
  const singleTitles = rows.filter(row => C.singleFeature(show, row)).map(row => row.title);
  assert.deepEqual(singleTitles, [rows[2].title]);
  const sub = show.subscription = { feed: "https://example.org/rss", singleTitles, quality: "1080p", profile: C.releaseTags(rows[2].title), start: 1, end: 1 };
  assert.deepEqual(rows.map(row => C.previewMatch(row.title, sub)), [false,false,true,false]);
  assert.equal(C.resolveEpisode(show, rows[2].title), main);
  assert.equal(C.resolveEpisode(show, rows[0].title), null);
  const accepts = title => {
    const rule = C.buildRule(show, sub);
    return new RegExp(rule.mustContain,"i").test(title) && !new RegExp(rule.mustNotContain,"i").test(title);
  };
  assert.deepEqual(rows.map(row => accepts(row.title)), [false,false,true,false]);
  main.watched = true;
  assert.equal(accepts(rows[2].title), false);
  assert.ok(C.previewMatch(rows[2].title, sub));
  assert.ok(C.singleFeature(show, { title: "[OVA] Example" }));
  assert.ok(!C.singleFeature({ ...show, total: 12 }, rows[2]));
  assert.ok(!C.singleFeature(show, { ...rows[2], bangumiEpisodeId: 999 }));
});
test("a watched movie does not suppress either independently identified SP", () => {
  const episodes = ["正片","观影礼仪讲座剧场","特别舞台问候"].map((title,i) =>
    ({ title, id: 10+i, type: i ? 1 : 0, sort: i || 1, watched: !i }));
  const singleTitles = episodes.map(e => "剧场版「Example」" + e.title);
  const show = { id: 1, total: 1, episodes, subscription: { feed: "https://example.org/rss", singleTitles } };
  const allowed = () => singleTitles.map(title => !new RegExp(C.buildRule(show).mustNotContain,"i").test(title));
  assert.deepEqual(singleTitles.map(title => C.resolveEpisode(show,title)?.id), [10,11,12]);
  assert.deepEqual(allowed(), [false,true,true]);
  episodes[1].watched = true;
  assert.deepEqual(allowed(), [false,false,true]);
  assert.equal(C.singleTarget(show,{title:"Example SP02"}), episodes[2]);
  assert.equal(C.singleTarget(show,{title:"Example SP01 特别舞台问候"}), null);
  assert.equal(C.singleTarget(show,{title:"Example SP01-02"}), null);
});
test("finishing a movie honors all cleanup modes and retires the feed despite unwatched SP", async () => {
  for (const mode of ["none","current","watched"]) {
    const p = plugin(harness().http), s = fixture();
    s.total = 1;
    s.episodes = s.episodes.slice(0,3);
    s.episodes[1].type = s.episodes[2].type = 1;
    s.subscription.feed = "https://example.test/rss";
    s.subscription.enabled = true;
    p.state.settings.cleanupMode = mode;
    p.state.shows = [s];
    p.background = () => {};
    const queued = [];
    p.queueWatchedCleanup = (_, episodes) => queued.push(...episodes.map(e => e.id));
    await p.markThrough(s, s.episodes[0]);
    assert.deepEqual(queued, mode === "none" ? [] : [100]);
    assert.equal(s.subscription.enabled, false);
    assert.equal(s.subscription.feed, "");
    assert.ok(s.pendingFeedRemoval);
    assert.deepEqual(s.episodes.map(e => e.watched), [true,false,false]);
    assert.equal(C.nextEpisode(s,s.episodes[1]).id,102);
  }
});
test("a failed collection blocks only its own dependent episodes", async () => {
  const p = plugin(harness().http), sent = [];
  for (const [id,kind] of [[42,"collection"],[42,"episode"],[43,"episode"]])
    C.queueJob(p.state, { key: kind + id, kind, showId:id, payload:{type:2} });
  p.bgm = () => ({ send: async job => {
    sent.push(job.showId);
    if (job.showId === 42) throw Error("HTTP 404");
  }});
  await p.sync();
  clearTimeout(p.pushRetryTimer);
  assert.deepEqual(sent,[42,43]);
  assert.equal(p.state.queue.length,2);
  assert.equal(p.state.queue[1].attempts,0);
  assert.match(p.state.syncError,/404/);
});
test("mirror retries a missing collection route on official API but not an uncertain write", async () => {
  const calls = [];
  const client = new C.Bangumi({json:async url => {
    calls.push(url);
    if (url.includes(".lat")) throw Error("HTTP 404");
  }}, "test", "https://api.bgm.lat");
  await client.send({kind:"collection",showId:42,payload:{type:2}});
  assert.equal(calls.length,2);
  assert.ok(calls[1].startsWith("https://api.bgm.tv/"));
  client.http.json = async url => { calls.push(url); throw Error("timeout"); };
  await assert.rejects(client.send({kind:"collection",showId:42,payload:{type:2}}));
  assert.equal(calls.length,3);
});
test("verified TV feeds keep SP separate and standalone revision marks work", () => {
  const s = fixture();
  s.subscription.verifiedSubject = s.id;
  s.episodes.push({id:999,type:1,sort:1,title:"舞台问候"});
  assert.equal(C.resolveEpisode(s,"Show SP01 [1080p]").id,999);
  assert.equal(C.resolveEpisode(s,"Show SP01-02"),null);
  assert.equal(C.resolveEpisode(s,"Show - 01").id,100);
  assert.equal(C.revisionNumber("Movie [v3]"),3);
  assert.equal(C.revisionNumber("Movie 修正版"),2);
  assert.equal(C.revisionNumber("Movie AV1"),1);
});

test("real queue path reads the feed once, refreshes rules and queues only unwatched SP", async () => {
  const p = plugin(harness().http), s = fixture(), sent = [];
  s.total = 1;
  s.episodes = s.episodes.slice(0,3);
  s.episodes[0].watched = true;
  s.episodes[1].type = s.episodes[2].type = 1;
  const titles = ["Movie 正片", "Movie 观影礼仪讲座剧场", "Movie 特别舞台问候"];
  s.episodes[1].title = "观影礼仪讲座剧场";
  s.episodes[2].title = "特别舞台问候";
  s.subscription = { feed:"https://example.test/rss", enabled:true, singleTitles:titles.slice(0,1), verifiedSubject:s.id };
  p.state.shows = [s];
  let reads = 0;
  p.readFeed = async () => { reads++; return titles.map((title,i) => ({ title, url:"https://example.test/item/"+i })); };
  p.downloadRelease = async (_,row,allowStart,id) => { sent.push([id,allowStart]); };
  p.qb = () => ({ setRule: async () => sent.push("rule"), call: async name => sent.push(name) });
  assert.equal(await p.refreshRssSubscriptions(),0);
  assert.equal(reads,1);
  assert.deepEqual(sent,[[101,false],[102,false],"rule","rss/refreshItem"]);
});

test("persistent file indexes restore distinct pack episodes after task and feed removal", () => {
  const s = fixture(), hash = "a".repeat(40);
  C.rememberMedia(s,{hash,index:1,size:20},101,true);
  C.rememberMedia(s,{hash,index:0,size:10},100,true);
  const restored = JSON.parse(JSON.stringify(s));
  const files = C.mergeFiles(restored,[{hash,save_path:"C:/video"}],[[{index:1,name:"a.mp4",size:20},{index:0,name:"z.mp4",size:10}]],{});
  assert.deepEqual(files.map(f => [f.index,f.episodeId]),[[0,100],[1,101]]);
  assert.equal(restored.unmatched.length,0);
});
test("gap checks skip watched, offline, skipped, future, filtered and conflicting episodes", () => {
  const s=fixture();
  s.subscription={enabled:true,feed:"https://example.test/rss",quality:"1080p",start:1,end:12};
  s.episodes[0].watched=true;
  s.episodes[1].skipBackfill=true;
  s.episodes[2].files=[{localExists:false,unavailable:true}];
  s.episodes[3].airdate="2099-01-01";
  const rows=s.episodes.slice(0,8).map((e,i)=>({title:"Show - 0"+(i+1)+" ["+(i===4?"720p":"1080p")+"]",url:"https://example.test/"+(i===6?5:i)}));
  assert.deepEqual(C.missingReleases(s,rows).map(x=>x.ep.id),[107]);
  assert.ok(C.subscriptionHealth(s,rows,false).messages.includes("下载器未连接"));
  assert.ok(C.subscriptionHealth(s,rows,true).messages.includes("待补 8"));
});
test("an expired RSS feed can recover a recorded release without guessing video names",()=>{
  const s=fixture(),hash="c".repeat(40);
  C.rememberRelease(s,[hash],101,false);
  const files=C.mergeFiles(s,[{hash,save_path:"C:/video"}],[[{index:0,name:"random.mkv"}]],{});
  assert.equal(files[0].episodeId,101);
});

test("verified OVA and movie parts map to the exact episode and skip packs",()=>{
  const s=fixture();
  s.subscription.verifiedSubject=s.id;
  assert.equal(C.resolveEpisode(s,"Series OVA 02").id,101);
  assert.equal(C.resolveEpisode(s,"Series Movie 03").id,102);
  assert.equal(C.resolveEpisode(s,"Series OVA 01-04"),null);
  assert.equal(C.resolveEpisode(s,"Series Movie 02 PV"),null);
});
test("deep local scan restores a lost binding by unique recorded file identity", async t=>{
  const path=require("node:path");
  const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"anilink-repair-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,"a","b","c","d");
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"no-number.mkv");
  fs.writeFileSync(file,"video");
  const s=fixture(),p=plugin(harness().http);
  p.state.shows=[s];p.libraryDirectories=async()=>[root];
  C.rememberMedia(s,{hash:"f".repeat(40),index:7,localIdentity:C.localMediaIdentity(fs.statSync(file))},103,true);
  await Object.getPrototypeOf(p).scanLocalVideos.call(p);
  assert.equal(s.episodes[3].files[0].path,file);
  assert.equal(s.episodes[3].files[0].index,7);
  assert.equal(s.unmatched.length,0);
});

test("offline recovery verifies every torrent piece, including the final short piece", async t => {
  const path = require("node:path"), crypto = require("node:crypto");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"anilink-proof-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const base = path.join(root,"qBittorrent","data","BT_backup");
  fs.mkdirSync(base,{recursive:true});
  const sha = data => crypto.createHash("sha1").update(data).digest();
  const info = Buffer.concat([Buffer.from("d6:lengthi5e4:name5:x.mkv12:piece lengthi3e6:pieces40:"),sha("abc"),sha("de"),Buffer.from("e")]);
  const hash = sha(info).toString("hex");
  fs.writeFileSync(path.join(base,hash+".torrent"),Buffer.concat([Buffer.from("d4:info"),info,Buffer.from("e")]));
  const p=plugin(harness().http),s=fixture();
  p.state.settings.qbProfile=root;
  s.subscription.feed="https://example.test/feed";
  p.cachedArticles=async()=>[{url:"magnet:?xt=urn:btih:"+hash,title:"Show - 11"}];
  const filename=path.join(root,"renamed.mkv");
  for (const data of ["abcdf","abcde"]) {
    fs.writeFileSync(filename,data);
    s.unmatched=[{path:filename,localOnly:true,localExists:true,localIdentity:C.localMediaIdentity(fs.statSync(filename))}];
    await p.restoreOfflineTasks(s);
    assert.equal(s.episodes[10].files.length,Number(data==="abcde"));
  }
  assert.equal(s.episodes[10].files[0].hash,hash);
  assert.equal(s.unmatched.length,0);
});

test("offline dual variants verify padded pieces and preserve real file indexes", async t => {
  const path = require("node:path"), crypto = require("node:crypto");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"anilink-dual-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const base = path.join(root,"qBittorrent","data","BT_backup");
  fs.mkdirSync(base,{recursive:true});
  const sha = data => crypto.createHash("sha1").update(data).digest();
  const info = Buffer.concat([Buffer.from("d5:filesld6:lengthi2e4:pathl5:a.mkvee" +
    "d4:attr1:p6:lengthi1e4:pathl3:padee" +
    "d6:lengthi3e4:pathl5:b.mkveee4:name4:show12:piece lengthi3e6:pieces40:"),sha(Buffer.from([97,98,0])),sha("xyz"),Buffer.from("e")]);
  const hash = sha(info).toString("hex");
  fs.writeFileSync(path.join(base,hash+".torrent"),Buffer.concat([Buffer.from("d4:info"),info,Buffer.from("e")]));
  const p=plugin(harness().http),s=fixture();
  p.state.settings.qbProfile=root;
  s.subscription.feed="https://example.test/feed";
  let title="Show - 11";
  p.cachedArticles=async()=>[{url:"magnet:?xt=urn:btih:"+hash,title}];
  s.unmatched=["xyz","ab","ax"].map(data=>{
    const filename=path.join(root,data+".mkv");
    fs.writeFileSync(filename,data);
    return {path:filename,localOnly:true,localExists:true,localIdentity:C.localMediaIdentity(fs.statSync(filename))};
  });
  await p.restoreOfflineTasks(s);
  assert.equal(s.unmatched.length,3);
  title="[TV版&无修版] Show - EP11";
  await p.restoreOfflineTasks(s);
  assert.deepEqual(s.episodes[10].files.map(f=>f.index),[0,1]);
  assert.equal(s.unmatched.length,1);
});
test("batch metadata refresh bounds parallelism and persists only once",async()=>{
  const p=plugin(harness().http);
  let saves=0,active=0,peak=0,calls=0;
  p.state.shows=Array.from({length:9},(_,i)=>({...fixture(),id:i+1,status:3}));
  p.persist=async()=>{saves++};
  p.refreshAccount=async()=>{};
  p.bgm=()=>({call:async endpoint=>{
    calls++;peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,5));
    active--;return {id:Number(endpoint.split("/").pop()),name:"Test"};
  },episodes:async()=>[]});
  await p.refreshMetadata();
  assert.equal(calls,9);
  assert.equal(peak,3);
  assert.equal(saves,1);
  assert.ok(p.state.shows.every(s=>s.displayMetadata?.title==="Test"));
});
test("paused subscriptions cannot enqueue after a delayed torrent request",async()=>{
  const p=plugin(harness().http),s=fixture();
  p.state.shows=[s];
  s.subscription.enabled=true;
  p.ensureDownloader=async()=>{s.subscription.enabled=false};
  p.qb=()=>({call:async endpoint=>{assert.equal(endpoint,"torrents/info");return []}});
  await p.downloadRelease(s,{url:"magnet:?xt=urn:btih:"+"c".repeat(40),title:"Show - 11"},false,110,s.subscription);
});

test("cross-file pieces require trusted coordinates and correct boundary bytes", async t => {
  const path = require("node:path"), crypto = require("node:crypto");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"anilink-dual-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const base = path.join(root,"qBittorrent","data","BT_backup");
  fs.mkdirSync(base,{recursive:true});
  const sha = data => crypto.createHash("sha1").update(data).digest();
  const info = Buffer.concat([Buffer.from("d5:filesld6:lengthi2e4:pathl5:a.mkvee" +
    "d6:lengthi3e4:pathl5:b.mkveee4:name4:show12:piece lengthi3e6:pieces40:"),sha("abx"),sha("yz"),Buffer.from("e")]);
  const hash = sha(info).toString("hex");
  fs.writeFileSync(path.join(base,hash+".torrent"),Buffer.concat([Buffer.from("d4:info"),info,Buffer.from("e")]));
  const p=plugin(harness().http),s=fixture();
  p.state.settings.qbProfile=root;
  s.torrentBindings={[hash+":0"]:{id:101},[hash+":1"]:{id:100}};
  for (const bytes of ["qyz","xyz"]) {
    s.unmatched=[bytes,"ab"].map(data=>{
      const filename=path.join(root,data+".mkv");
      fs.writeFileSync(filename,data);
      return {path:filename,localOnly:true,localExists:true,localIdentity:C.localMediaIdentity(fs.statSync(filename))};
    });
    await p.restoreOfflineTasks(s);
    assert.equal(s.unmatched.length,bytes==="xyz"?0:2);
  }
  assert.equal(s.episodes[0].files[0].index,1);
  assert.equal(s.episodes[1].files[0].index,0);
});

test("danmaku work coalesces, reserves foreground capacity and serializes alignment", async()=>{
  const p=plugin(harness().http), s=fixture(), started=[], finish=[];
  p.runDanmakuJob=async(_,ep)=>new Promise(resolve=>{started.push(ep.id);finish.push(resolve);});
  const queue=(n,bg)=>p.prepareUploaderDanmaku(s,s.episodes[n],{path:n+".mkv"},bg);
  const a=queue(0,true), b=queue(1,true);
  assert.equal(queue(0,true),a);
  const c=queue(2,false);
  assert.deepEqual(started,[100,102]);
  finish.shift()();finish.shift()();
  await Promise.all([a,c]);
  finish.shift()();await b;
  assert.equal(p.danmakuJobs.size,0);
  let active=0;
  p.alignSourceAudio=async()=>{assert.equal(++active,1);await Promise.resolve();active--;};
  await Promise.all([p.queueAlignment(),p.queueAlignment()]);
});

test("final mark defers RSS and task cleanup until downloader reconnects", async () => {
  const p = plugin(harness().http), s = fixture();
  s.total = 1;
  s.status = 3;
  s.episodes = s.episodes.slice(0,1);
  const e = s.episodes[0];
  e.files = [{hash:"last",index:0,episodeId:e.id,progress:1}];
  s.subscription.feed = "https://example.test/rss";
  s.subscription.enabled = true;
  p.state.shows = [s];
  Object.assign(p.state.settings,{bgmToken:"",cleanupMode:"watched",deleteTorrentWithFiles:true});
  const events = [];
  p.ensureDownloader = async () => events.push("launch");
  p.qb = () => ({
    call:async () => { events.push("check"); },
    removeSubscription:async () => events.push("rss"),
    files:async () => [{index:0,name:"last.mkv",progress:1}],
    delete:async () => events.push("delete")
  });
  await p.markThrough(s,e);
  await p.cleanupChain;
  assert.deepEqual(events,[]);
  assert.ok(s.pendingFeedRemoval && s.deferredWatched);
  await p.retryFeedRemovals();
  await p.cleanupChain;
  assert.deepEqual(events.filter(x=>x!=="check"),["rss","delete"]);
  assert.equal(e.watched,true);
});
test("completed shows detach offline, keep ratings editable and retry cleanup on reconnect", async () => {
  const h=harness(), p=plugin(h.http), s=fixture();
  p.state.shows=[s];
  s.subscription.feed="https://example.test/rss";
  s.ruleError="net::ERR_CONNECTION_REFUSED";
  s.status=2;
  let online=false, removed=0;
  p.qb=()=>({removeSubscription:async()=>{if(!online) throw Error("ECONNREFUSED"); removed++;}});
  await p.persist();
  assert.equal(p.backgroundTasks?.size || 0,0);
  assert.equal(s.subscription.feed,"");
  assert.equal(s.ruleError,undefined);
  assert.ok(s.pendingFeedRemoval);
  s.rate=9;
  await p.changeStatus(s,2);
  await Promise.all([...p.backgroundTasks.values()]);
  assert.equal(h.state.collections[42].rate,9);
  online=true;
  p.retryFeedRemovals();
  await Promise.all([...p.backgroundTasks.values()]);
  assert.equal(removed,1);
  assert.equal(s.pendingFeedRemoval,undefined);
});
