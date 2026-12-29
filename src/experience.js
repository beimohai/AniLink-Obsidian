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

Dashboard.prototype.renderFullDetail = function (el, s) {
  this.renderBaseDetail(el, s);
  if (this.tab !== "episodes") return;
  const p = this.p,
    body = el.querySelector(".al-tab-body");
  body.empty();
  detailActions.call(this, body, s, p);
};
// Use stable subject IDs, not titles, for card metadata (different seasons can share titles).
Dashboard.prototype.bindDashboardActions = function () {
  const refreshButton = [...this.contentEl.querySelectorAll("button")].find(
    (b) => b.textContent === "刷新",
  );
  if (refreshButton)
    refreshButton.onclick = () =>
      this.p.background("下载刷新", () => this.p.refresh(true));
  const syncButton = [...this.contentEl.querySelectorAll("button")].find(
    (b) => b.textContent === "同步 Bangumi",
  );
  if (syncButton) {
    syncButton.onclick = () =>
      this.p.background("Bangumi 同步", () => this.p.syncBangumi());
    syncButton.textContent = this.p.accountPromise ? "同步中…" : "同步 Bangumi";
    syncButton.disabled = !!this.p.accountPromise;
  }
};
