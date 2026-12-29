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
const fs = require("node:fs");
const vm = require("node:vm");
const C = require("../core");

function plugin(pages) {
  class AniLink {}
  const source = fs.readFileSync(require.resolve("../src/integration.js"), "utf8");
  const start = source.indexOf("AniLink.prototype.findSources =");
  const end = source.indexOf("AniLink.prototype.subscriptionModal =", start);
  vm.runInNewContext(source.slice(start, end), { AniLink, C, URL });
  const p = new AniLink();
  p.state = C.defaults();
  p.mikanDocument = async (url) => {
    if (url.includes("/Home/Search")) return { querySelectorAll: () => Object.keys(pages).map((id) => ({ getAttribute: () => "/Home/Bangumi/" + id })) };
    const page = pages[url.split("/").pop()];
    if (page instanceof Error) throw page;
    return page;
  };
  return p;
}

function page(subjectId) {
  return { querySelectorAll: (selector) => selector === "a[href]"
    ? [{ getAttribute: () => "https://bgm.tv/subject/" + subjectId }]
    : [{ getAttribute: () => "https://mikanani.me/RSS/Bangumi?bangumiId=3900&subgroupid=370", closest: () => ({ querySelector: () => ({ textContent: "LoliHouse" }) }) }],
  };
}

test("a failed candidate page does not discard a verified RSS search result", async () => {
  for (const pages of [
    { 1: Error("net::ERR_CONNECTION_RESET"), 2: page(552589) },
    { 1: page(552589), 2: Error("net::ERR_CONNECTION_RESET") },
  ]) {
    const p = plugin(pages);
    const matches = await p.findSources({ id: 552589 }, "迦楠");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].groups[0].name, "LoliHouse");
    assert.ok(p.state.events.some((event) => event.message.includes("ERR_CONNECTION_RESET")));
  }
});

test("candidate failures never allow a different Bangumi subject through RSS search", async () => {
  const p = plugin({ 1: Error("ECONNREFUSED"), 2: page(123) });
  await assert.rejects(p.findSources({ id: 552589 }, "迦楠"), /蜜柑条目核验失败.*ECONNREFUSED/);
});

test("missing candidate pages leave an empty search result rather than a connection error", async () => {
  const p = plugin({ 1: Error("请求失败 HTTP 404"), 2: page(123) });
  assert.equal((await p.findSources({ id: 552589 }, "迦楠")).length, 0);
});

 test("Mikan API verifies the subject and uses all official groups", async () => {
   const p = plugin({});
   p.http = { request: async url => ({text: JSON.stringify(url.includes("search?") ?
     {items:[{bangumiId:10},{bangumiId:11}]} :
     {id:Number(url.split("/").pop()),bangumiUrl:"https://bgm.tv/subject/"+(url.endsWith("10")?1:2),subtitleGroups:[{id:3,name:"A"},{id:4,name:"B"}]})}) };
   const [source] = await p.findSources({id:2},"乱马");
   assert.equal(source.id,"11");
   assert.equal(source.groups.length,2);
   assert.equal(source.groups[1].feed,"https://mikanani.me/RSS/Bangumi?bangumiId=11&subgroupid=4");
 });
 test("unclassified Spirit Circle offers separate exact title search feeds",async()=>{
   const p=plugin({});
   const titles=["【喵萌奶茶屋】★01月新番★[魂环 / Spirit Circle][07]","[SweetSub][魂环][01]","[SweetSub][魂环][02]","[天月搬运组] 魂环 / Spirit Circle - 01~07","[Other][魂环 第二季][01]"];
   p.http={request:async()=>({text:JSON.stringify({items:titles.map(title=>({title,bangumiId:0}))})})};
   const [source]=await p.findSources({id:718694,title:"魂环"},"魂环");
   assert.equal(source.groups.length,3);
   assert.ok(source.groups.every(g=>g.searchOnly && new URL(g.feed).searchParams.get("searchstr")==="魂环 "+g.name));
   assert.equal((await p.findSources({id:42,title:"魂环 第二季"},"魂环")).length,0);
 });
