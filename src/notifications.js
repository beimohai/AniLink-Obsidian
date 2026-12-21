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

AniLink.prototype.notify = function (kind, message, duration) {
  const keys = { startup: "startupNotifications", playback: "playbackNotifications", progress: "progressNotifications", download: "downloadNotifications", refresh: "refreshNotifications", sync: "syncNotifications" };
  const fallback = kind !== "download";
  if ((this.state.settings[keys[kind]] ?? fallback) === false) return { hide() {}, setMessage() {} };
  return new Notice(message, duration);
};
