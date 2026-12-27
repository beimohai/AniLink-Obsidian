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
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const vm = require("node:vm");
const C = require("../core");
const M = require("../src/sync-model");
async function fixture(t, saved, legacy) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anilink-storage-"));
  // Windows can briefly retain handles after the atomic identity-file rename.
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 }));
  const vault = path.join(root, "vault");
  const id = crypto
    .createHash("sha256")
    .update(vault)
    .digest("hex")
    .slice(0, 24);
  const folder = path.join(root, "AniLink");
  await fs.mkdir(folder);
  const oldFile = path.join(folder, id + ".json");
  if (legacy) await fs.writeFile(oldFile, JSON.stringify(legacy));
  let document = saved;
  class AniLink {
    async loadData() {
      return structuredClone(document);
    }
    async saveData(value) {
      document = structuredClone(value);
    }
    async onload() {
      this.state = await this.loadData();
      this.saveChain = Promise.resolve();
    }
    persist() {
      const snapshot = structuredClone(this.state);
      this.saveChain = this.saveChain.then(() => this.saveData(snapshot));
      return this.saveChain;
    }
    registerInterval() {}
    background() {}
    redraw() {}
  }
  const context = {
    AniLink,
    Connections: class {},
    fs,
    os,
    crypto,
    path,
    C,
    process: { env: { LOCALAPPDATA: root } },
    require: (name) => (name === "./sync-model" ? M : require(name)),
    window: {
      setInterval() {
        return 0;
      },
    },
  };
  vm.runInNewContext(await fs.readFile("src/device-sync.js", "utf8"), context);
  const p = new AniLink();
  p.app = { vault: { adapter: { getBasePath: () => vault } } };
  p.manifest = { dir: ".obsidian/plugins/anilink" };
  return {
    p,
    oldFile,
    get: () => document,
    set: (value) => {
      document = value;
    },
  };
}
function state() {
  const s = C.defaults();
  s.shows = [
    C.newShow({ id: 42, name: "Example" }, [{ id: 100, type: 0, sort: 1 }]),
  ];
  s.settings.bgmToken = "fixture-token";
  return JSON.parse(JSON.stringify(s));
}
test("legacy full state migrates into plugin data without deleting recovery source", async (t) => {
  const original = state();
  const f = await fixture(
    t,
    { version: 2, deviceStorage: 1 },
    { state: original, deviceId: "a".repeat(32) },
  );
  await f.p.onload();
  assert.equal(f.get().storage, "vault");
  assert.deepEqual(f.get().state, { ...original, settings: M.vaultSettings(original.settings) });
  assert.equal(f.p.state.settings.bgmToken, original.settings.bgmToken);
  assert.ok(Object.keys(f.get().records).length > 0);
  assert.ok(await fs.stat(f.oldFile));
});
test("copied plugin data wins over stale machine data and keeps a separate device identity", async (t) => {
  const expected = state();
  const f = await fixture(
    t,
    { storage: "vault", state: expected },
    { state: C.defaults(), deviceId: "a".repeat(32) },
  );
  await f.p.onload();
  assert.deepEqual(f.p.state, expected);
  assert.notEqual(f.p.deviceId, "a".repeat(32));
  const reopened = new f.p.constructor();
  reopened.app = f.p.app;
  reopened.manifest = f.p.manifest;
  await reopened.onload();
  assert.equal(f.get().state.shows.length, 1);
  assert.equal(reopened.deviceId, f.p.deviceId);
});

test("desktop connection settings survive another device's complete snapshot", async (t) => {
  const initial = state();
  initial.settings.qbExe = 'D:/device-one/qbittorrent.exe';
  initial.settings.qbPassword = 'device-one';
  const f = await fixture(t, { storage: 'vault', state: initial });
  await f.p.onload();
  const incoming = state();
  incoming.settings.qbExe = '/Applications/device-two.app';
  incoming.settings.qbPassword = 'device-two';
  incoming.settings.bgmToken = 'shared-new-token';
  f.set({ storage: 'vault', state: incoming });
  const next = new f.p.constructor();
  next.app = f.p.app;
  next.manifest = f.p.manifest;
  await next.onload();
  assert.equal(next.state.settings.qbExe, initial.settings.qbExe);
  assert.equal(next.state.settings.qbPassword, initial.settings.qbPassword);
  assert.equal(next.state.settings.bgmToken, initial.settings.bgmToken);
  assert.ok(!JSON.stringify(f.get()).includes('device-one'));
  assert.ok(!JSON.stringify(f.get()).includes('fixture-token'));
  assert.ok(!Object.values(f.get().records).some((record) => JSON.stringify(record.value).includes('device-one')));
});
test("invalid vault data stops loading and preserves the original document", async (t) => {
  const f = await fixture(t, { storage: "vault", state: { shows: "invalid" } });
  await assert.rejects(f.p.onload(), /格式无效/);
  assert.equal(f.get().state.shows, "invalid");
});
test("external progress merge retains a concurrent local rating", async (t) => {
  const f = await fixture(t, { storage: "vault", state: state() });
  await f.p.onload();
  const incoming = structuredClone(f.get());
  incoming.state.shows[0].episodes[0].watched = true;
  incoming.records = M.capture(
    incoming.records,
    M.project(f.p.state),
    M.project(incoming.state),
    "b".repeat(32),
  );
  f.p.state.shows[0].rate = 8;
  f.set(incoming);
  await f.p.onExternalSettingsChange();
  assert.equal(f.p.state.shows[0].rate, 8);
  assert.equal(f.p.state.shows[0].episodes[0].watched, true);
});

test("remote progress keeps collection retries and partial payload intact", async (t) => {
  const f = await fixture(t, { storage: "vault", state: state() });
  await f.p.onload();
  const local = f.p.state;
  const job = C.queueJob(local, { key: "collection:42", kind: "collection", showId: 42, payload: { type: local.shows[0].status } });
  job.attempts = 3;
  job.error = "offline";
  const episode = C.queueJob(local, { key: "episode:100", kind: "episode", showId: 42, episodeId: 100, payload: { type: 0 } });
  const incoming = structuredClone(f.get());
  incoming.state.shows[0].episodes[0].watched = true;
  incoming.records = M.capture(incoming.records, M.project(local), M.project(incoming.state), "b".repeat(32));
  f.set(incoming);
  await f.p.onExternalSettingsChange();
  assert.equal(job.attempts, 3);
  assert.equal(job.error, "offline");
  assert.deepEqual(Object.keys(job.payload), ["type"]);
  assert.equal(episode.payload.type, 2);
  assert.equal(episode.revision, 2);
});
