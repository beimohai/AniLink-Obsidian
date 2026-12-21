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

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('startup notifications default on and quiet persistent notices remain safe to update',()=>{
 class AniLink{};const notices=[];
 vm.runInNewContext(fs.readFileSync('src/notifications.js','utf8'),{AniLink,Notice:class{constructor(message,duration){notices.push({message,duration});}}});
 const p=new AniLink();p.state={settings:{}};p.notify('startup','loaded');assert.equal(notices.length,1);
 p.state.settings.startupNotifications=false;p.notify('startup','loaded');assert.equal(notices.length,1);
 p.state.settings.playbackNotifications=false;const notice=p.notify('playback','preparing',0);notice.setMessage('ready');notice.hide();assert.equal(notices.length,1);
 p.notify('progress','watched');assert.equal(notices.length,2);
});
