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

// Display data is kept separate from Bangumi identity, progress and media paths.
AniLink.prototype.displayMetadata = async function (show, cached) {
  const settings = this.state.settings;
  const base = settings.bgmMirror && settings.bgmMirrorData !== false ? "https://api.bgm.lat" : "https://api.bgm.tv";
  const read = () => new C.Bangumi(this.http, "", base).call("/v0/subjects/" + show.id);
  const subject = cached || await (this.queries ? this.queries.get(base + "/subjects/" + show.id, read, 300000) : read());
  if (!Array.isArray(show.bangumiAliases) && Number(subject.id) === Number(show.id)) {
    const aliases = C.bangumiAliases(subject);
    if (aliases) show.bangumiAliases = aliases;
  }
  show.displayMetadata = { title: subject.name_cn || subject.name, name: subject.name, cover: subject.images?.medium || subject.images?.common || "", source: "bangumi" };
};
AniLink.prototype.refreshDisplayMetadata = async function () {
  for (const show of this.state.shows) {
    try { await this.displayMetadata(show); }
    catch (error) { C.record(this.state, `${show.title} · 显示数据读取失败：${error.message}`); }
  }
  await this.persist();
  this.redraw();
};
const sourceEpisodes = AniLink.prototype.updateEpisodes;
AniLink.prototype.updateEpisodes = async function (show, persist = true) {
  if (show.demo) return;
  const settings = this.state.settings;
  const subject = await sourceEpisodes.call(this, show, false);
  const sameSource = !settings.bgmMirror || (settings.bgmMirrorApi !== false) === (settings.bgmMirrorData !== false);
  try { await this.displayMetadata(show, sameSource && subject); }
  catch (error) { C.record(this.state, `${show.title} · 显示数据读取失败：${error.message}`); }
  if (persist) await this.persist();
};
const sourceDetail = Dashboard.prototype.renderDetail;
Dashboard.prototype.renderDetail = function (el, show) {
  sourceDetail.call(this, el, show);
  const metadata = displayShow(show, this.p.state.settings);
  const title = el.querySelector(".al-title-block h2");
  if (title) title.textContent = metadata.title;
};
