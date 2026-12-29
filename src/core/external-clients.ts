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

const launchLocalMedia = AniLink.prototype.__launchLocalMedia;
const baseMarkWatched = AniLink.prototype.__baseMarkWatched;
const v02Onload = AniLink.prototype.__v02Onload;
function torrentHashes(bytes, metadata = null) {
    const invalid = () => Error("种子文件响应无效");
    const string = (start) => {
        const colon = bytes.indexOf(58, start);
        const length = colon > start && colon - start <= 10 ? bytes.toString("ascii", start, colon) : "";
        if (!/^(0|[1-9]\d*)$/.test(length))
            throw invalid();
        const end = colon + 1 + Number(length);
        if (end > bytes.length)
            throw invalid();
        return [colon + 1, end];
    };
    const skip = (start, depth) => {
        if (depth > 64 || start >= bytes.length)
            throw invalid();
        switch (bytes[start]) {
            case 105: {
                const end = bytes.indexOf(101, start + 1);
                if (end < 0 || !/^-?(0|[1-9]\d*)$/.test(bytes.toString("ascii", start + 1, end)))
                    throw invalid();
                return end + 1;
            }
            case 100:
            case 108: {
                let cursor = start + 1;
                while (bytes[cursor] !== 101) {
                    if (bytes[start] === 100)
                        cursor = string(cursor)[1];
                    cursor = skip(cursor, depth + 1);
                }
                return cursor + 1;
            }
            default:
                return string(start)[1];
        }
    };
    if (bytes[0] !== 100)
        throw invalid();
    let info;
    let cursor = 1;
    while (bytes[cursor] !== 101) {
        const [key, value] = string(cursor);
        cursor = skip(value, 0);
        if (bytes.toString("ascii", key, value) !== "info")
            continue;
        if (info || bytes[value] !== 100)
            throw invalid();
        info = bytes.subarray(value, cursor);
    }
    if (!info || cursor !== bytes.length - 1)
        throw invalid();
    if (metadata) {
        let pos = info.byteOffset - bytes.byteOffset + 1;
        while (bytes[pos] !== 101) {
            const [start, value] = string(pos);
            const name = bytes.toString("ascii", start, value);
            pos = skip(value, 0);
            if (name === "pieces") {
                const [a, b] = string(value);
                metadata.pieces = bytes.subarray(a, b);
            }
            else if (name === "length" || name === "piece length") {
                if (bytes[value] === 105)
                    metadata[name] = Number(bytes.toString("ascii", value + 1, pos - 1));
            }
            else if (name === "files") {
                metadata.pack = [];
                if (bytes[value] !== 108)
                    throw invalid();
                let row = value + 1, offset = 0, index = 0;
                while (row < pos - 1) {
                    if (bytes[row++] !== 100)
                        throw invalid();
                    const entry: Record<string, any> = { offset };
                    while (bytes[row] !== 101) {
                        const [a, b] = string(row);
                        const field = bytes.toString("ascii", a, b);
                        row = skip(b, 1);
                        if (field === "length")
                            entry.size = Number(bytes.toString("ascii", b + 1, row - 1));
                        if (field === "attr" || field === "filehash") {
                            const [first, last] = string(b);
                            if (field === "attr")
                                entry.pad = bytes.toString("ascii", first, last).includes("p");
                            else
                                entry.digest = bytes.subarray(first, last);
                        }
                    }
                    row++;
                    if (!Number.isSafeInteger(entry.size) || entry.size < 0)
                        throw invalid();
                    offset += entry.size;
                    if (!entry.pad) {
                        entry.index = index++;
                        metadata.pack.push(entry);
                    }
                }
                metadata.length = offset;
            }
        }
    }
    const v1 = crypto.createHash("sha1").update(info).digest("hex");
    const v2 = crypto.createHash("sha256").update(info).digest("hex");
    return [v1, v2, v2.slice(0, 40)];
}
async function verifyJoinedPieces(plugin, meta, files) {
    const block = meta["piece length"];
    const candidates = new Map();
    for (const f of files) {
        if (!f.path || !f.localIdentity)
            continue;
        const stat = await fs.stat(f.path).catch(() => null);
        if (stat && C.localMediaIdentity(stat) === f.localIdentity)
            candidates.set(stat.size, candidates.has(stat.size) ? null : f);
    }
    const sizes = new Set();
    for (const entry of meta.pack) {
        if (!entry.size)
            continue;
        if (!candidates.get(entry.size) || sizes.has(entry.size))
            return;
        sizes.add(entry.size);
    }
    const buffer = Buffer.alloc(Math.min(block, 1048576));
    let position = 0, digest = crypto.createHash("sha1");
    async function consume(end, handle?) {
        while (position < end) {
            if (plugin.disposed)
                return false;
            const n = Math.min(end - position, block - position % block, buffer.length);
            if (handle) {
                if ((await handle.read(buffer, 0, n, null)).bytesRead !== n)
                    return false;
            }
            else
                buffer.fill(0, 0, n);
            digest.update(buffer.subarray(0, n));
            position += n;
            if (position % block === 0 || position === meta.length) {
                const at = 20 * Math.floor((position - 1) / block);
                if (!digest.digest().equals(meta.pieces.subarray(at, at + 20)))
                    return false;
                digest = crypto.createHash("sha1");
            }
        }
        return true;
    }
    for (const entry of meta.pack) {
        if (!entry.size)
            continue;
        if (!await consume(entry.offset))
            return;
        const file = candidates.get(entry.size);
        const handle = await fs.open(file.path, "r");
        try {
            if (!await consume(entry.offset + entry.size, handle) ||
                C.localMediaIdentity(await handle.stat()) !== file.localIdentity)
                return;
        }
        finally {
            await handle.close();
        }
    }
    if (await consume(meta.length))
        return candidates;
}
class AniRssClient {
    [key: string]: any;
    constructor(p) {
        this.p = p;
    }
    async call(endpoint, body = {}, method = "POST") {
        const s = this.p.state.settings;
        if (!s.aniKey)
            throw Error("ANI-RSS 尚未连接，请打开追番后端配置");
        const r = await this.p.http.json(C.baseUrl(s.aniUrl || "http://127.0.0.1:7789") + "/api/" + endpoint, method, body, { "api-key": s.aniKey });
        if (r.code !== 200)
            throw Error("ANI-RSS：" + (r.message || r.code));
        return r.data;
    }
    list() {
        return this.call("listAni");
    }
    parse(show, sub) {
        return this.call("rssToAni", {
            url: sub.feed,
            type: "mikan",
            bgmUrl: `https://bgm.tv/subject/${show.id}`,
            subgroup: sub.sourceGroup || sub.group,
            enable: false,
        });
    }
    async install(show, sub) {
        const ani = await this.parse(show, sub);
        const rule = C.buildRule(show, sub);
        Object.assign(ani, {
            enable: !!sub.enabled,
            title: show.title,
            jpTitle: show.name,
            bgmUrl: `https://bgm.tv/subject/${show.id}`,
            customDownloadPath: true,
            customDownloadPathTemplate: sub.savePath,
            match: [rule.mustContain],
            exclude: [rule.mustNotContain],
            downloadNew: false,
        });
        if (sub.backendId)
            ani.id = sub.backendId;
        await this.call(sub.backendId ? "setAni" : "addAni", ani);
        return { backend: "ani", backendId: ani.id };
    }
    enable(id, value) {
        return this.call("batchEnable?value=" + value, [id]);
    }
    remove(id) {
        return this.call("deleteAni?deleteFiles=false", [id]);
    }
}
class AutoBangumiClient {
    [key: string]: any;
    constructor(p) {
        this.p = p;
    }
    async call(endpoint, body?, method = body === undefined ? "GET" : "POST") {
        const s = this.p.state.settings;
        if (!s.abToken)
            throw Error("AutoBangumi 尚未连接，请打开追番后端配置");
        const r = await this.p.http.json(C.baseUrl(s.abUrl || "http://127.0.0.1:7892") + "/api/v1/" + endpoint, method, body, { Authorization: "Bearer " + s.abToken });
        if (r?.status === false)
            throw Error("AutoBangumi：" + (r.msg_zh || r.msg_en || "操作失败"));
        return r;
    }
    list() {
        return this.call("rss");
    }
    parse(show, sub) {
        return this.call("rss/analysis", {
            url: sub.feed,
            name: show.title,
            aggregate: false,
            parser: "mikan",
        });
    }
    async install(show, sub) {
        if (!sub.enabled)
            throw Error("AutoBangumi 的订阅接口会立即补历史集，不能当作暂停草稿保存。请先解析预览，再在其管理页确认订阅。");
        const data = await this.parse(show, sub);
        const rule = C.buildRule(show, sub);
        Object.assign(data, {
            official_title: show.title,
            save_path: sub.savePath,
            filter: rule.mustNotContain,
            rss_link: sub.feed,
        });
        await this.call("rss/subscribe", {
            data,
            rss: {
                url: sub.feed,
                name: show.title,
                aggregate: false,
                parser: "mikan",
                enabled: !!sub.enabled,
            },
        });
        const rss = (await this.list()).find((r) => r.url === sub.feed);
        if (!rss)
            throw Error("AutoBangumi 未返回新订阅");
        if (!sub.enabled)
            await this.enable(rss.id, false);
        return { backend: "ab", backendId: rss.id };
    }
    enable(id, value) {
        return this.call(value ? "rss/enable/many" : `rss/disable/${id}`, value ? [id] : undefined, value ? "POST" : "PATCH");
    }
    remove(id) {
        return this.call(`rss/delete/${id}`, undefined, "DELETE");
    }
}
