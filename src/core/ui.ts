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

const { Plugin: ObsidianPlugin, ItemView, Modal, Notice, requestUrl, Setting, PluginSettingTab, Platform, addIcon, setIcon, } = (require("obsidian"));
let desktop: any;
let shell: any;
let fs: any;
let path: any;
let execFile: any;
let spawn: any;
let os: any;
var crypto: Crypto;
if (Platform.isDesktop) {
    desktop = (require("electron"));
    ({ shell } = desktop);
    fs = (require("fs/promises"));
    path = (require("path"));
    ({ execFile, spawn } = (require("child_process")));
    os = (require("os"));
    crypto = (require("crypto"));
}
const C = (require("./core"));
const VIEW = "anilink-dashboard";
let fieldCounter = 0;
function isConnectionFailure(message) {
    return /connection_error|err_connection|err_connection_refused|econnrefused|connection refused|net::err_/i.test(String(message || ""));
}
function button(el, text, fn, cls = "") {
    const b = el.createEl("button", { text, cls });
    b.onclick = () => fn();
    return b;
}
function field(el, label, value = "", type = "text") {
    const wrap = el.createDiv("al-field"), id = "al-field-" + ++fieldCounter;
    wrap.createEl("label", { text: label, attr: { for: id } });
    const input = wrap.createEl(type === "textarea" ? "textarea" : "input", {
        attr: { id },
    });
    if (type !== "textarea")
        input.type = type;
    else
        wrap.addClass("al-textarea-field");
    input.value = String(value ?? "");
    return input;
}
function select(el, label, value, options) {
    const wrap = el.createDiv("al-field"), id = "al-field-" + ++fieldCounter;
    wrap.createEl("label", { text: label, attr: { for: id } });
    const s = wrap.createEl("select", { attr: { id } });
    for (const [v, text] of Object.entries(options))
        s.createEl("option", { value: v, text });
    s.value = String(value);
    return s;
}
function link(el, text, url) {
    button(el, text, () => {
        try {
            const u = new URL(url);
            if (!["http:", "https:"].includes(u.protocol))
                throw Error();
            shell.openExternal(u.href);
        }
        catch {
            new Notice("链接地址无效");
        }
    }, "al-link");
}
function time(t, format) {
    const date = C.formatDate(t, format);
    return date ? date + " " + new Date(t).toLocaleTimeString("zh-CN", { hour12: false }) : "尚未同步";
}
function allFiles(show) {
    return [
        ...show.episodes.flatMap((e) => e.files || []),
        ...(show.unmatched || []),
    ];
}
function mediaFileKey(file) {
    if (file.remotePath)
        return "remote:" + (file.remoteStore || "") + ":" + C.remoteMediaPath(file.remotePath);
    if (file.hash)
        return "torrent:" + file.hash.toLowerCase() + ":" + file.index;
    return "local:" + C.mediaPathKey(file.path);
}
class Panel extends Modal {
    [key: string]: any;
    constructor(p, title, render) {
        super(p.app);
        this.p = p;
        this.title = title;
        this.draw = render;
    }
    onOpen() {
        this.p.panels ??= new Set();
        this.p.panels.add(this);
        this.modalEl.addClass("al-modal");
        this.contentEl.createEl("h2", { text: this.title });
        this.draw(this.contentEl, this);
    }
    onClose() {
        this.p.panels?.delete(this);
        this.contentEl.empty();
    }
}
