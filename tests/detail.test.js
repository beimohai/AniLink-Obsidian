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

const test = require("node:test"),
  assert = require("node:assert/strict"),
  vm = require("node:vm");
const labels = [];
const el = { createDiv: () => el, createSpan: () => el, createEl: () => el };
const { detailGrid, rankFeeds, taskRelease } = vm.runInNewContext(
  require("../scripts/shelf-source.cjs") +
    ";({detailGrid,rankFeeds,taskRelease})",
  {
    C: require("../core"),
    button: (_, label) => {
      labels.push(label);
      return el;
    },
  },
);
test("partial main episode metadata cannot mark the season complete", () => {
  const e = { id: 1, type: 0, sort: 1, watched: true, files: [] };
  const show = { episodes: [e], total: 12 };
  assert.equal(detailGrid.call({}, el, show, {}), e);
  assert.ok(!labels.some((x) => x.includes("标记完成")));
  show.total = 1;
  detailGrid.call({}, el, show, {});
  assert.ok(labels.some((x) => x.includes("标记完成")));
});
test("task aliases must agree on an episode", () => {
  const task = { hash: "AA", infohash_v2: "bb" };
  const map = new Map([
    ["aa", new Map([[10, false]])],
    ["bb", new Map([[10, true]])],
  ]);
  assert.equal(taskRelease(task, map).rssSingleEpisode, true);
  map.get("bb").set(11, true);
  assert.equal(taskRelease(task, map), undefined);
});
test("rank feeds by explicit episodes and publication time even if a feed fails", async () => {
  const groups = ["late", "offline", "early"].map((feed) => ({
    feed,
    name: feed,
  }));
  const rows = await rankFeeds(
    { episodes: [{ type: 0, id: 123, sort: 7 }] },
    groups,
    false,
    async (feed) => {
      if (feed === "offline") throw Error("offline");
      return [
        {
          title: "x",
          bangumiEpisodeId: 123,
          date: feed === "late" ? "2026-01-02" : "2026-01-01",
        },
      ];
    },
    () => true,
  );
  assert.deepEqual(
    Array.from(rows, (x) => x.group.name),
    ["early", "late", "offline"],
  );
  assert.equal(rows[0].number, 7);
});

test("multi-video coordinates require unique indexes, matching sizes and current episode IDs", () => {
  const { taskVideos, knownCoordinates } = vm.runInNewContext(
    require("../scripts/shelf-source.cjs") + ";({taskVideos,knownCoordinates})",
    { C: require("../core") },
  );
  const a = { index: 1, name: "folder/x.mkv", size: 2 },
    b = { index: 2, name: "folder/y.mp4", size: 3 };
  const s = {
    episodes: [{ id: 10 }, { id: 11, type: 1 }],
    torrentBindings: {
      "abc:1": { id: 10, size: 2 },
      "abc:2": { id: 11, size: 3 },
    },
  };
  assert.equal(taskVideos([a, a]), undefined);
  assert.equal(taskVideos([a, { ...b, name: "../z.mp4" }]), undefined);
  assert.equal(knownCoordinates(s, "ABC", taskVideos([a, b])), true);
  assert.equal(knownCoordinates(s, "ABC", [a, { ...b, size: 4 }]), false);
  s.episodes.pop();
  assert.equal(knownCoordinates(s, "ABC", [a, b]), false);
});

test("polling coalesces timers, retires before RSS and stops on unload", async () => {
  const events = [],
    tasks = [];
  let tick;
  const poll = vm.runInNewContext(
    require("../scripts/shelf-source.cjs") + ";installPolling",
    {
      window: {
        setInterval(fn) {
          tick = fn;
          return 1;
        },
      },
    },
  );
  const p = {
    state: { settings: { autoRefresh: true } },
    registerInterval() {},
    background(k, fn) {
      tasks.push(fn());
    },
    qb: () => ({ call: async () => true }),
    retryFeedRemovals: async () => events.push("remove"),
    refreshRssSubscriptions: async () => events.push("rss"),
    refresh: async () => events.push("scan"),
  };
  poll(p);
  tick();
  tick();
  await Promise.all(tasks);
  assert.deepEqual(events, ["remove", "rss", "scan"]);
  p.disposed = true;
  tick();
  assert.equal(tasks.length, 1);
});

test("pending identical writes coalesce, changed snapshots stay ordered and failed writes retry", async () => {
  const save = vm.runInNewContext(
    require("../scripts/shelf-source.cjs") + ";saveSnapshot",
  );
  const seen = [];
  const p = {
    state: { n: 1 },
    saveChain: Promise.resolve(),
    saveData: async (s) => {
      seen.push(s.n);
      if (seen.length === 3) throw Error("offline");
    },
  };
  const first = save(p);
  assert.equal(save(p), first);
  p.state.n = 2;
  await save(p);
  await assert.rejects(save(p), /offline/);
  await save(p);
  assert.deepEqual(seen, [1, 2, 2, 2]);
});
