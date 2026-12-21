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
const path = require("node:path");
const C = require("../core");

test("local media paths reject the other desktop platform's root notation", () => {
  assert.equal(C.isLocalPath("D:\\Anime", path.win32), true);
  assert.equal(C.isLocalPath("\\\\server\\Anime", path.win32), true);
  assert.equal(C.isLocalPath("/Volumes/Anime", path.win32), false);
  assert.equal(C.isLocalPath("/Volumes/Anime", path.posix), true);
  assert.equal(C.isLocalPath("D:\\Anime", path.posix), false);
  assert.equal(C.isLocalPath("../Anime", path.posix), false);
});
