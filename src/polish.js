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
const priorCards = Dashboard.prototype.renderCards;
Dashboard.prototype.renderCards = function (cards) {
  priorCards.call(this, cards);
  for (const card of cards.querySelectorAll(".al-card")) {
    const id = Number(card.dataset.showId),
      s = this.p.state.shows.find((s) => s.id === id);
    if (!s) continue;
    const meta = card.querySelector("div:last-child");
    if (!meta) continue;
    meta.createEl("p", { text: s.name || "", cls: "al-original-name" });
    const eps = s.episodes.filter((e) => e.type === 0),
      count = eps.filter((e) => e.watched).length,
      total = s.total || eps.length;
    const progress = meta.createEl("progress", {
      attr: { max: Math.max(1, total), value: count },
    });
    progress.setAttribute("aria-label", `已看 ${count} / ${total} 集`);
    const ready = eps.filter(
      (e) =>
        !e.watched &&
        e.files?.some((f) => f.progress === 1 && f.localExists !== false),
    ).length;
    if (ready)
      card.createSpan({ text: String(ready), cls: "al-unwatched-badge" });
    card.toggleClass("al-has-unwatched", !!ready);
  }
};
