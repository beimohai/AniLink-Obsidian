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

// AniClip data remains remote and carries CC BY-NC-SA 4.0 attribution.
AniLink.prototype.officialCuts = async function (show, episode, sourceCid) {
  if (!show.date) return [];
  const date = new Date(show.date);
  if (!Number.isFinite(date.getTime())) return [];
  const quarter = date.getUTCFullYear() + "." + (Math.floor(date.getUTCMonth() / 3) * 3 + 1);
  this.aniclipCache ||= new Map();
  try {
    if (!this.aniclipCache.has(quarter)) {
      const data = await this.http.json("https://aniclip.xrzyun.eu.org/timeline/" + quarter + ".json");
      if (this.aniclipCache.size >= 12) this.aniclipCache.delete(this.aniclipCache.keys().next().value);
      this.aniclipCache.set(quarter,data);
    }
    const document = this.aniclipCache.get(quarter);
    const names = C.biliNames(show);
    const entry = Object.values(document.data?.[quarter] || {}).find((item) => item && names.includes(item.title));
    const seconds = (value) => String(value || "").split(":").reduce((total, part) => total * 60 + Number(part), 0);
    const cuts = [];
    for (const cut of entry?.list?.[String(episode)] || []) {
      if (cut.type !== "v_l" || !cut.t || !cut.source || !/b23\.tv|bilibili\.com/.test(cut.source)) continue;
      const sourceEpisode = cut.source.match(/ep(\d+)/)?.[1];
      if (!sourceEpisode) continue;
      const response = await this.http.json("https://api.bilibili.com/pgc/view/web/season?ep_id=" + sourceEpisode);
      const matched = response.result?.episodes?.find((item) => String(item.id) === sourceEpisode);
      if (Number(matched?.cid) !== Number(sourceCid)) continue;
      const duration = seconds(cut.t), at = seconds(cut.ss);
      if (duration > 0 && Number.isFinite(at)) cuts.push({ at, duration, source: cut.source, attribution: "AniClip / 汇总酱 · CC BY-NC-SA 4.0" });
    }
    return cuts;
  } catch (error) {
    C.record(this.state, "删减时间数据读取失败：" + error.message);
    return [];
  }
};
