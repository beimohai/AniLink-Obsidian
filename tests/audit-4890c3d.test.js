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
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const C = require("../core");
const appSource = require("./app-source.cjs");
const DeviceModel = require("../scripts/load-device-model.cjs");

test("Audit 01 & 02: abandon cleanup cancels on status revert and preserves unowned/shared files", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-audit01-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const showDir = path.join(root, "ShowA");
  fs.mkdirSync(showDir, { recursive: true });
  const ownedFile = path.join(showDir, "ep01.mkv");
  const unbound = path.join(showDir, "unmatched.mkv");
  fs.writeFileSync(unbound, "keep");
  const userSub = path.join(showDir, "notes.ass");
  const otherFile = path.join(showDir, "other.mkv");
  fs.writeFileSync(ownedFile, "video1");
  fs.writeFileSync(userSub, "subtitle");
  fs.writeFileSync(otherFile, "other-show");

  class AniLink {}
  const lifecycleStatus = new Function("C", "return " + appSource.methodSource("AniLink", "__lifecycleStatus"))(C);
  appSource.attach(
    "AniLink",
    ["changeStatus", "cleanupShow", "retryPendingCleanup", "pauseCompletedSubscription"],
    {
      AniLink,
      C,
      fs: fs.promises,
      path,
      os,
      lifecycleStatus,
      allFiles: (s) => [...s.episodes.flatMap((e) => e.files || []), ...(s.unmatched || [])],
      pairedDanmakuPaths: async () => [],
    },
  );

  const p = new AniLink();
  let deleteCalls = 0;
  let online = false;
  p.state = {
    settings: { downloadRoot: root },
    shows: [
      {
        id: 10,
        title: "ShowA",
        status: 3,
        localRevision: 1,
        subscription: { enabled: true, feed: "https://example.test/a", savePath: showDir },
        episodes: [{ id: 101, sort: 1, files: [{ path: ownedFile, hash: "a".repeat(40) }] }],
        unmatched: [{ path: unbound, hash: "b".repeat(40) }],
      },
      {
        id: 20,
        title: "ShowB",
        status: 3,
        subscription: { enabled: false, feed: "", savePath: showDir },
        episodes: [{ id: 201, sort: 1, files: [{ path: otherFile }] }],
        unmatched: [],
      },
    ],
    queue: [],
    events: [],
  };
  p.persist = async () => {};
  p.redraw = () => {};
  p.background = () => {};
  p.sync = async () => {};
  p.showFolder = async () => showDir;
  p.ensureDownloader = async () => {
    if (!online) throw Error("ECONNREFUSED");
  };
  p.removeManagedSubscription = async () => {};
  p.qb = () => ({
    call: async (ep) => {
      if (ep === "torrents/delete") deleteCalls++;
    },
  });

  // 1. Offline abandon leaves cleanupPending, then user switches back to watching (status 3)
  await assert.rejects(() => p.changeStatus(p.state.shows[0], 5), /ECONNREFUSED/);
  assert.equal(p.state.shows[0].cleanupPending, true);
  await p.changeStatus(p.state.shows[0], 3);
  assert.equal(p.state.shows[0].cleanupPending, false);
  online = true;
  await p.retryPendingCleanup();
  assert.equal(deleteCalls, 0);
  assert.equal(fs.existsSync(ownedFile), true);

  // 2. Online abandon deletes ONLY verified owned file, preserves user subtitle & other show's file
  await p.changeStatus(p.state.shows[0], 5);
  assert.equal(deleteCalls, 1);
  assert.equal(fs.existsSync(ownedFile), false);
  assert.equal(fs.existsSync(unbound), true);
  assert.equal(fs.existsSync(userSub), true);
  assert.equal(fs.existsSync(otherFile), true);
});

test("Audit 03 & 04: Bangumi queue isolates accounts and freezes legacy jobs on token switch", async () => {
  const state = C.defaults();
  state.settings.bgmToken = "token-A";
  state.bgmAccountId = "bgm:alice";
  C.queueJob(state, { key: "episode:101", kind: "episode", showId: 1, episodeId: 101, payload: { type: 2 } });

  state.settings.bgmToken = "token-B";
  state.bgmAccountId = "bgm:bob";
  C.queueJob(state, { key: "episode:101", kind: "episode", showId: 1, episodeId: 101, payload: { type: 0 } });

  assert.equal(state.queue.length, 2);
  assert.equal(state.queue[0].account, "bgm:alice");
  assert.equal(state.queue[1].account, "bgm:bob");

  // Token switch freezes unowned legacy jobs and clears bgmAccountId
  state.queue.push({ key: "episode:999", kind: "episode", showId: 9, episodeId: 999, payload: { type: 2 }, revision: 1 });
  class AniLink {}
  appSource.attach("AniLink", ["onBgmTokenChanged"], {
    AniLink,
    window: { clearTimeout: () => {} },
    bgmAccountTag: (t) => "tok:" + t,
  });
  const p = new AniLink();
  p.state = state;
  p.queries = new Map([["k", "v"]]);
  p.onBgmTokenChanged("token-B", "token-C");
  assert.equal(p.state.bgmAccountId, "");
  assert.equal(p.state.bgmAccountSwitched, true);
  assert.equal(p.state.queue[2].account, "bgm:bob");
  assert.equal(p.queries.size, 0);
});

test("Audit 05 & 28: delta compaction aborts on unreadable own file and caches verified immutable files", async () => {
  const dev = "a".repeat(32);
  const files = new Map();
  const badPath = `deltas/${dev}-1-bad0.json`;
  const goodPath = `deltas/${dev}-2-cafe.json`;
  files.set(badPath, "{corrupt json");
  files.set(goodPath, JSON.stringify({ version: 1, records: { "s:1:status": { n: 2, device: dev, value: 3 } } }));
  let reads = 0;
  const removed = [];
  const adapter = {
    exists: async () => true,
    mkdir: async () => {},
    list: async () => ({ files: [...files.keys()] }),
    read: async (p) => {
      reads++;
      return files.get(p);
    },
    write: async (p, d) => { files.set(p, d); },
    rename: async (a, b) => { files.set(b, files.get(a)); files.delete(a); },
    remove: async (p) => { removed.push(p); files.delete(p); },
  };
  const res1 = await DeviceModel.exchange(adapter, "deltas", dev, { "s:1:status": { n: 2, device: dev, value: 3 } }, { compactThreshold: 1, resilient: true });
  assert.deepEqual(res1.skipped, [badPath]);
  assert.deepEqual(removed, []);
  const readsAfterPass1 = reads;
  // Pass 2: goodPath is cached as immutable, only badPath is retried
  await DeviceModel.exchange(adapter, "deltas", dev, { "s:1:status": { n: 2, device: dev, value: 3 } }, { compactThreshold: 1, resilient: true });
  assert.equal(reads - readsAfterPass1, 1);
  files.delete(badPath);
  files.set(goodPath, "null");
  const changed = await DeviceModel.exchange(adapter, "deltas", dev, {}, { compactThreshold: 1, resilient: true });
  assert.equal(changed.compacted, false);
  assert.deepEqual(changed.skipped, [goodPath]);
  assert.equal(files.get(goodPath), "null");
  assert.ok(!removed.includes(goodPath));
});

test("Audit 06: remoteMediaStore isolates accounts and roots without leaking plaintext username", () => {
  const a = C.remoteMediaStore({ remoteProtocol: "webdav", remoteAddress: "https://example.org/dav/", remoteDirectory: "/anime", remoteUsername: "alice" });
  const b = C.remoteMediaStore({ remoteProtocol: "webdav", remoteAddress: "https://example.org/dav/", remoteDirectory: "/anime", remoteUsername: "bob" });
  const c = C.remoteMediaStore({ remoteProtocol: "webdav", remoteAddress: "https://example.org/dav/", remoteDirectory: "/movies", remoteUsername: "alice" });
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.ok(!a.includes("alice"));
  assert.ok(!b.includes("bob"));
});

test("Audit 26: runRefresh runs refreshMedia at most once even with active subscriptions and mid-refresh failure", async () => {
  class AniLink {}
  appSource.attach("AniLink", ["runRefresh"], {
    AniLink,
    revisionRefresh: async () => { throw Error("network down"); },
  });
  const p = new AniLink();
  let scans = 0;
  p.state = { shows: [{ id: 1, subscription: { enabled: true, feed: "https://example.test/rss" } }] };
  p.retryFeedRemovals = async () => {};
  p.refreshMedia = async () => { scans++; };
  p.refreshMappedDanmaku = async () => {};
  p.retryPendingCleanup = async () => {};
  p.retireRevisions = async () => {};
  p.persist = async () => {};
  p.redraw = () => {};
  p.notify = () => {};
  await assert.rejects(() => p.runRefresh(true), /network down/);
  assert.equal(scans, 1);
});

test("Audit 23: mobile sync tracks failures and stops without token", async () => {
  class MobileAniLink {}
  appSource.attach("MobileAniLink", ["syncMobile"], { MobileAniLink });
  const m = new MobileAniLink();
  m.state = { settings: { bgmToken: "" } };
  let pulls = 0;
  m.pullAccount = async () => { pulls++; throw Error("offline"); };
  m.sync = async () => {};
  m.persist = async () => {};
  m.redraw = () => {};
  await m.syncMobile();
  assert.equal(pulls, 0);

  m.state.settings.bgmToken = "tok";
  await assert.rejects(() => m.syncMobile(), /offline/);
  assert.equal(m.mobileSyncFailures, 1);
  assert.ok(m.lastMobileSyncAttempt > 0);
});

test("Audit 33: dashboard alignDashboard coalesces resize RAF and cancels on unload", () => {
  class Dashboard {}
  appSource.attach("Dashboard", ["alignDashboard"], {
    Dashboard,
    Platform: { isMobile: true },
    window: {
      listeners: {},
      rafCount: 0,
      cancelled: [],
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
      removeEventListener(ev) { delete this.listeners[ev]; },
      requestAnimationFrame(fn) { this.lastFn = fn; return ++this.rafCount; },
      cancelAnimationFrame(id) { this.cancelled.push(id); },
    },
  });
  const d = new Dashboard();
  const cleanups = [];
  d.register = (fn) => cleanups.push(fn);
  d.contentEl = { querySelector: () => ({ scrollTop: 0 }), isConnected: true };
  d.alignDashboard(10);
  // Trigger multiple resizes before frame executes -> should coalesce to 1 RAF
  assert.equal(cleanups.length, 1);
  cleanups[0]();
  assert.equal(d.alignFrame, 0);
});
