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
const vm = require("node:vm");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const C = require("../core");

test("desktop remote scanning reconciles missing files without changing local media", async () => {
  const appSource = require("./app-source.cjs");
  class AniLink {}
  appSource.attach("AniLink", ["scanRemoteVideos"], { AniLink, C, path });
  const p = new AniLink();
  p.state = C.defaults();
  Object.assign(p.state.settings, { remoteEnabled: true, remoteDirectory: "/anime" });
  const local = { path: "local.mkv", localExists: true };
  const missing = { remotePath: "/anime/gone.mkv", localExists: true };
  const present = { remotePath: "/anime/unlabelled.mkv", localExists: true };
  p.state.shows = [{ title: "Example", episodes: [{ id: 2, sort: 1, type: 0, files: [local, missing, present] }] }];
  p.remoteTarget = (directory) => directory;
  p.remoteCommand = async () => JSON.stringify([
    { Name: "unlabelled.mkv", Path: "unlabelled.mkv" },
    { Name: "Example - 01.mkv", Path: "Example - 01.mkv" },
  ]);
  await p.scanRemoteVideos();
  assert.equal(local.localExists, true);
  assert.equal(missing.localExists, false);
  assert.equal(present.localExists, true);
  assert.equal(p.state.shows[0].episodes[0].files.length, 3);
  assert.equal(p.remoteMedia.files.get("/anime/Example - 01.mkv"), "Example - 01.mkv");
  const last = p.remoteMedia;
  p.remoteCommand = async () => {
    p.state.settings.remoteDirectory = "/other";
    return "[]";
  };
  await p.scanRemoteVideos();
  assert.equal(p.remoteMedia, last);
  assert.equal(present.localExists, true);
  missing.localExists = true;
  p.remoteCommand = async () => { throw Error("offline"); };
  await assert.rejects(p.scanRemoteVideos(), /offline/);
  assert.equal(missing.localExists, true);
});

function remoteCacheFixture(t, rows, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-remote-xml-"));
  t.after(() => {
    assert.ok(path.basename(root).startsWith("anilink-remote-xml-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const appSource = require("./app-source.cjs");
  class AniLink {}
  appSource.attach("AniLink", ["scanRemoteVideos", "cacheRemoteVideo", "deleteRemoteMedia"], { AniLink, C, fs: fs.promises, path, crypto }, ["remoteDanmakuNames"]);
  const p = new AniLink();
  p.state = C.defaults();
  Object.assign(p.state.settings, { remoteAddress: "https://example.test/dav", remoteDirectory: "/anime" });
  p.manifest = { dir: "plugin" };
  p.app = { vault: { adapter: { getBasePath: () => root } } };
  p.localDanmakuTarget = (file) => file.path + ".anilink.xml";
  p.remoteTarget = (name) => name;
  const requests = [];
  p.remoteCommand = async (_settings, args) => {
    requests.push(Array.from(args).slice(0, 2));
    const [command, source, target] = args;
    if (command === "lsjson") return JSON.stringify(rows.map((Name) => ({ Name })));
    if (command === "deletefile") return;
    const content = files[source];
    if (content === undefined) {
      await fs.promises.writeFile(target, "partial");
      throw Error("optional XML inaccessible");
    }
    await fs.promises.writeFile(target, content);
  };
  return { p, requests };
}

test("remote danmaku uses the exact video name and discards ambiguous legacy XML caches", async (t) => {
  const { p, requests } = remoteCacheFixture(t,
    ["same.mkv", "same.mp4", "same.xml", "same.mkv.anilink.xml"],
    { "/anime/same.mkv": "first video", "/anime/same.mp4": "second video", "/anime/same.mkv.anilink.xml": "exact XML" });
  const first = { remotePath: "/anime/same.mkv", remoteStore: C.remoteMediaStore(p.state.settings) };
  const second = { remotePath: "/anime/same.mp4", remoteStore: C.remoteMediaStore(p.state.settings) };
  await assert.rejects(() => p.deleteRemoteMedia({ remotePath: "/anime/legacy.mkv" }), /归属标识/);
  await p.cacheRemoteVideo(first);
  await p.cacheRemoteVideo(second);
  const oldCache = path.join(path.dirname(second.path), "same.xml");
  fs.writeFileSync(oldCache, "ambiguous stale XML");
  await p.cacheRemoteVideo(second);
  assert.equal(fs.readFileSync(first.path + ".anilink.xml", "utf8"), "exact XML");
  assert.equal(fs.existsSync(second.path + ".anilink.xml"), false);
  assert.equal(fs.existsSync(oldCache), false);
  assert.ok(!requests.some(([command, source]) => command === "copyto" && source === "/anime/same.xml"));
  await p.deleteRemoteMedia(first);
  assert.deepEqual(requests.filter(([command]) => command === "deletefile"),
    [["deletefile", "/anime/same.mkv"], ["deletefile", "/anime/same.mkv.anilink.xml"]]);
});

test("optional remote XML failure leaves a complete playable video and removes partial XML", async (t) => {
  const { p } = remoteCacheFixture(t,
    ["single.mkv", "single.xml"], { "/anime/single.mkv": "playable video" });
  const file = { remotePath: "/anime/single.mkv" };
  await p.cacheRemoteVideo(file);
  assert.equal(fs.readFileSync(file.path, "utf8"), "playable video");
  assert.deepEqual(fs.readdirSync(path.dirname(file.path)), ["single.mkv"]);
  assert.ok(p.state.events.some(({ message }) => message.includes("远程弹幕读取失败")));
});

test("remoteUser isolates same-path accounts, even during async download and deletion", async t => {
  const remotePath = "/anime/shared.mkv";
  const { p } = remoteCacheFixture(t, ["shared.mkv"], { [remotePath]: "first" });
  const settings = p.state.settings;
  settings.remoteUser = "User";
  const first = { remotePath };
  await p.cacheRemoteVideo(first);
  settings.remoteUser = "user";
  await assert.rejects(p.cacheRemoteVideo(first), /另一远程媒体库/);
  const second = { remotePath };
  await p.cacheRemoteVideo(second);
  assert.notEqual(first.path, second.path);
  assert.notEqual(first.remoteStore, second.remoteStore);
  assert.ok(!first.remoteStore.includes("User"));
  const original = p.remoteCommand;
  p.remoteCommand = async (...args) => {
    const result = await original(...args);
    if (args[1][0] === "copyto") settings.remoteUser = "different";
    return result;
  };
  settings.remoteUser = "third";
  const late = { remotePath };
  await assert.rejects(p.cacheRemoteVideo(late), /切换/);
  assert.equal(late.path, undefined);
  settings.remoteUser = "user";
  p.remoteCommand = async (_, [op]) => {
    assert.equal(op, "lsjson");
    settings.remoteUser = "different";
    return "[]";
  };
  await assert.rejects(p.deleteRemoteMedia(second), /切换/);
});

test("same-name update preserves the last good cache on failure, then replaces it on retry", async t => {
  const remotePath = "/anime/updated.mkv";
  const { p } = remoteCacheFixture(t, [], {});
  let version = "old", fail = false;
  const actions = [];
  p.mediaOperation = async (action, src, dest) => {
    actions.push(action);
    await fs.promises.rename(src, dest);
  };
  p.remoteCommand = async (_, [op, source, target]) => {
    if (op === "lsjson") return JSON.stringify([{ Name: "updated.mkv", ETag: version }]);
    await fs.promises.writeFile(target, version);
    if (fail) throw Error("offline");
  };
  const file = { remotePath };
  await p.cacheRemoteVideo(file);
  version = "new";
  fail = true;
  await assert.rejects(p.cacheRemoteVideo(file), /offline/);
  assert.equal(fs.readFileSync(file.path, "utf8"), "old");
  fail = false;
  await p.cacheRemoteVideo(file);
  assert.equal(fs.readFileSync(file.path, "utf8"), "new");
  assert.deepEqual(actions, ["move", "replaceCache"]);
});
