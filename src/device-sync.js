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

const DeviceModel = require("./sync-model");
const deviceOnload = AniLink.prototype.onload;
AniLink.prototype.onload = async function () {
  const base = this.app.vault.adapter.getBasePath();
  const id = crypto.createHash("sha256").update(base).digest("hex").slice(0, 24);
  const localFolder = path.join(process.env.LOCALAPPDATA || os.homedir(), "AniLink");
  this.legacyDeviceFile = path.join(localFolder, id + ".json");
  this.deviceIdentityFile = path.join(localFolder, id + ".device.json");
  this.deviceFile = path.join(base, this.manifest.dir, "data.json");
  const writeIdentity = async settings => {
    const temp = this.deviceIdentityFile + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
    try {
      await fs.writeFile(temp, JSON.stringify({ deviceId: this.deviceId, settings }), { encoding: "utf8", mode: 0o600 });
      await fs.rename(temp, this.deviceIdentityFile);
    } finally { await fs.unlink(temp).catch(() => {}); }
  };
  this.records = {};
  this.deviceBaseline = {};
  this.rawLoadData = this.loadData.bind(this);
  this.rawSaveData = this.saveData.bind(this);
  this.loadData = async () => {
    const saved = await this.rawLoadData();
    let local;
    if (saved?.storage !== "vault" && (!saved || saved.deviceStorage === 1)) {
      try { local = JSON.parse(await fs.readFile(this.legacyDeviceFile, "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw Error("旧版 AniLink 数据读取失败，已停止迁移"); }
    }
    let identity;
    try { identity = JSON.parse(await fs.readFile(this.deviceIdentityFile, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw Error("AniLink 设备标识读取失败"); }
    this.deviceId = identity?.deviceId || local?.deviceId || crypto.randomBytes(16).toString("hex");
    this.deviceLocalSettings = identity?.settings;
    this.deviceLocalSettingsJSON = JSON.stringify(this.deviceLocalSettings);
    await fs.mkdir(localFolder, { recursive: true });
    if (!identity?.deviceId) await writeIdentity(this.deviceLocalSettings);
    if (saved?.storage === "vault" && (!saved.state || !Array.isArray(saved.state.shows)))
      throw Error("AniLink 库内数据格式无效，已停止加载以免覆盖数据");
    const document = saved?.storage === "vault" ? saved : local;
    this.records = DeviceModel.merge(document?.records);
    const state = document?.state || (saved?.deviceStorage === 1 ? C.defaults() : saved) || C.defaults();
    state.settings ||= {};
    Object.assign(state.settings, DeviceModel.localSettings(this.deviceLocalSettings));
    this.deviceBaseline = DeviceModel.project(state);
    if (saved?.deviceStorage === 1 && !local) state.needsDeviceSetup = true;
    return state;
  };
  this.saveData = async (data) => {
    const settings = DeviceModel.localSettings(data.settings);
    const settingsJSON = JSON.stringify(settings);
    if (settingsJSON !== this.deviceLocalSettingsJSON || !this.deviceLocalSettings) {
      await writeIdentity(settings);
      this.deviceLocalSettings = settings;
      this.deviceLocalSettingsJSON = settingsJSON;
    }
    const after = DeviceModel.project(data);
    this.records = DeviceModel.capture(this.records, Object.keys(this.records).length ? this.deviceBaseline : {}, after, this.deviceId);
    const vaultSettings = DeviceModel.vaultSettings(data.settings);
    await this.rawSaveData({ version: 3, storage: "vault", records: this.records, state: { ...data, settings: vaultSettings } });
    this.deviceBaseline = after;
  };
  await deviceOnload.call(this);
  await this.persist();
};

AniLink.prototype.onExternalSettingsChange = async function () {
  await this.saveChain;
  const incoming = await this.rawLoadData();
  if (incoming?.storage !== "vault" || !Array.isArray(incoming.state?.shows)) return;
  const local = DeviceModel.capture(this.records, this.deviceBaseline, DeviceModel.project(this.state), this.deviceId);
  const combined = DeviceModel.merge(local, incoming.records);
  if (JSON.stringify(combined) === JSON.stringify(this.records)) return;
  DeviceModel.apply(this.state, combined, C.newShow);
  this.records = combined;
  this.deviceBaseline = DeviceModel.project(this.state);
  for (const job of this.state.queue) {
    const show = this.state.shows.find((show) => show.id === job.showId);
    if (!show) continue;
    // Preserve partial updates and retry state when unrelated records change.
    let payload;
    if (job.kind === "collection") {
      const current = { type: show.status, rate: show.rate, comment: show.comment, private: show.private };
      payload = Object.fromEntries(Object.keys(job.payload || {}).filter((key) => Object.hasOwn(current, key)).map((key) => [key, current[key]]));
    } else if (job.kind === "episode") {
      const episode = show.episodes.find((episode) => episode.id === job.episodeId);
      if (episode) payload = { type: episode.watched ? 2 : 0 };
    }
    if (payload && Object.keys(payload).some((key) => job.payload?.[key] !== payload[key]))
      C.queueJob(this.state, { ...job, payload });
  }
  await this.persist();
  this.redraw();
};
