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
const C = require("../core");

test("shared HTTP timeouts cover GET and WebDAV reads on every platform", async () => {
  for (const method of ["GET", "PROPFIND"]) {
    const http = new C.Http(() => new Promise(() => {}), 10);
    await assert.rejects(http.request("https://example.test/", method), /读取超时/);
  }
});

test("the read timeout does not interrupt a state-changing POST", async () => {
  const http = new C.Http(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    return { status: 200, text: "Ok." };
  }, 5);
  assert.equal((await http.request("https://example.test/collections", "POST")).text, "Ok.");
});

test("retry transient reads once and never replay writes or authentication errors", async()=>{
  for (const [method,status,expected] of [["GET",503,2],["GET",401,1],["POST",503,1]]) {
    let calls=0;
    const http=new C.Http(async()=>({status:++calls===1?status:200}));
    const request=http.request("https://example.test/",method);
    if(expected===2) assert.equal((await request).status,200);
    else await assert.rejects(request,/HTTP/);
    assert.equal(calls,expected);
  }
});
