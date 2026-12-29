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

Dashboard.prototype.renderWithScroll = function () {
  const shelf = this.contentEl.querySelector(".al-cards"),
    body = this.contentEl.querySelector(".al-tab-body");
  const left = shelf?.scrollTop || 0,
    right = body?.scrollTop || 0;
  this.renderBase();
  const a = this.contentEl.querySelector(".al-cards"),
    b = this.contentEl.querySelector(".al-tab-body");
  if (a) a.scrollTop = left;
  if (b) b.scrollTop = right;
};
