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
  fs = require("node:fs"),
  vm = require("node:vm");
const shelfSource = require("../scripts/shelf-source.cjs");
function fixture() {
  const p = {
    state: {
      settings: {},
      hiddenShows: [],
      shows: [
        {
          id: 1,
          title: "Canonical",
          name: "Original",
          episodes: [],
          cover: "https://lain.bgm.tv/cover.jpg",
          displayMetadata: {
            title: "Fanku title",
            cover: "https://assets.fankuhub.cn/i/anime/one/cover.webp",
            source: "fanku",
          },
        },
      ],
    },
  };
  const rows = vm.runInNewContext(shelfSource + ";shelfRows", {
    C: require("../core"),
  });
  const v = {
    p,
    filter: "all",
    query: "",
    renderCards() {
      this.rendered = rows(this).map((r) => r.show);
    },
  };
  return { p, v };
}
test("legacy Fanku preference restores canonical Bangumi metadata", () => {
  const { p, v } = fixture();
  p.state.settings.animeDataSource = "fanku";
  v.renderCards({});
  assert.equal(v.rendered[0].title, "Canonical");
  assert.equal(p.state.shows[0].title, "Canonical");
});
test("cover mirrors follow the data flag independently of the API flag", () => {
  const { p, v } = fixture();
  Object.assign(p.state.settings, {
    bgmMirror: true,
    bgmMirrorApi: false,
    bgmMirrorData: true,
  });
  v.renderCards({});
  assert.equal(v.rendered[0].cover, "https://lain.bgm.lat/cover.jpg");
  p.state.settings.bgmMirrorData = false;
  v.renderCards({});
  assert.equal(v.rendered[0].cover, "https://lain.bgm.tv/cover.jpg");
});
test("removed associations stay hidden after field records restore their metadata", () => {
  const { p, v } = fixture();
  p.state.hiddenShows = [1];
  v.renderCards({});
  assert.equal(v.rendered.length, 0);
  assert.equal(p.state.shows.length, 1);
});

test("isolated cover requests are shared and reject non-image responses", async () => {
  class AniLink {}
  class Dashboard {}
  Dashboard.prototype.renderCards = () => {};
  Dashboard.prototype.renderDetail = () => {};
  AniLink.prototype.updateEpisodes = async () => {};
  let calls = 0;
  const transport = async () => {
    calls++;
    return {
      status: 200,
      headers: { get: () => "image/webp" },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    };
  };
  AniLink.prototype.loadCoverImage = vm.runInNewContext(
    shelfSource + fs.readFileSync("src/display-metadata.js", "utf8")+";loadShelfCover",
    {
      AniLink,
      Dashboard,
      C: {},
      URL,
      Blob,
      Platform: { isDesktop: true },
      window: { setTimeout, clearTimeout },
      desktop: {
        remote: { session: { fromPartition: () => ({ fetch: transport }) } },
      },
    },
  );
  const p = new AniLink();
  p.register = () => {};
  const url = "https://assets.fankuhub.cn/i/anime/fixture/cover.webp";
  const first = p.loadCoverImage(url),
    second = p.loadCoverImage(url);
  assert.equal(first, second);
  const value = await first;
  assert.ok(value.startsWith("blob:"));
  assert.equal(calls, 1);
  URL.revokeObjectURL(value);
  await assert.rejects(
    p.loadCoverImage("https://example.com/cover.jpg"),
    /不支持/,
  );
});

test("combined filters respect hidden IDs and never replace the shelf", () => {
  const { p, v } = fixture();
  const show = p.state.shows[0];
  Object.assign(show, {
    status: 3,
    date: "2026-05-01",
    episodes: [{ type: 0, files: [{ progress: 1 }] }],
  });
  const list = [
    show,
    { ...show, id: 2 },
    { ...show, id: 3, date: "2026-07-01" },
    { ...show, id: 4, episodes: [] },
  ];
  p.state.hiddenShows = [2];
  Object.defineProperty(p.state, "shows", {
    get: () => list,
    set: () => assert.fail("render mutated state"),
  });
  Object.assign(v, {
    filter: "ready",
    seasonFilter: "2026-2",
    query: "ORIGINAL",
  });
  v.renderCards();
  assert.deepEqual(
    Array.from(v.rendered, (s) => s.id),
    [1],
  );
});
test("mobile cover timeout evicts the failed request and permits retry", async () => {
  let attempts = 0;
  const load = vm.runInNewContext(shelfSource + ";loadShelfCover", {
    Platform: { isDesktop: false },
    URL,
    Blob,
    window: { setTimeout: (fn) => setTimeout(fn, 10), clearTimeout },
    requestUrl: async () =>
      ++attempts === 1
        ? new Promise(() => {})
        : {
            status: 200,
            headers: { "Content-Type": "image/png" },
            arrayBuffer: new Uint8Array([1]).buffer,
          },
  });
  const p = { register() {} },
    url = "https://lain.bgm.tv/image";
  await assert.rejects(load.call(p, url), /超时/);
  const blob = await load.call(p, url);
  assert.match(blob, /^blob:/);
  URL.revokeObjectURL(blob);
  assert.equal(attempts, 2);
});

test("mobile shelf counts remote files only and preserves original episode files", () => {
  const { p, v } = fixture();
  const files = Object.freeze([
    { progress: 1, completedAt: 99 },
    { progress: 1, remotePath: "a", completedAt: 42 },
  ]);
  p.state.shows[0].episodes = [Object.freeze({ type: 0, files })];
  v.filter = "ready";
  const rows = vm.runInNewContext(shelfSource + ";shelfRows", {
    C: require("../core"),
  });
  assert.equal(rows(v, true).length, 0);
  p.state.settings.remoteEnabled = true;
  assert.equal(rows(v, true)[0].update.date, 42);
  assert.equal(rows(v, false)[0].update.date, 99);
});
