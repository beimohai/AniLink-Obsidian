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

const baseTaskOnload = AniLink.prototype.__baseTaskOnload;
const beforePersist = AniLink.prototype.__beforePersist;
const fieldsOf = (s) => ({
    status: s.status,
    rate: s.rate || 0,
    comment: s.comment || "",
    private: !!s.private,
});
function bgmAccountTag(token) {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return "acct:" + (hash >>> 0).toString(16).padStart(8, "0");
}
function bgmHttpStatus(error) {
    if (typeof error?.status === "number")
        return error.status;
    const m = String(error?.message ?? error).match(/\b(401|403|429)\b/);
    return m ? Number(m[1]) : 0;
}
function bgmRetryAfterMs(error) {
    if (typeof error?.retryAfter === "number" && error.retryAfter > 0)
        return Math.min(600000, error.retryAfter * 1000);
    const raw = error?.headers?.["retry-after"] || error?.headers?.["Retry-After"];
    const sec = Number(raw);
    return Number.isFinite(sec) && sec > 0 ? Math.min(600000, sec * 1000) : 60000;
}
const pullLocalFirst = AniLink.prototype.__pullLocalFirst;
const removeLocal = AniLink.prototype.__removeLocal;
const resolveWithEpisodes = AniLink.prototype.__resolveWithEpisodes;
async function pairedDanmakuPaths(file) {
    if (!file.path)
        return [];
    const stem = path.basename(file.path, path.extname(file.path)).toLowerCase();
    const paths = [file.path + ".anilink.xml"];
    const siblings = await fs.readdir(path.dirname(file.path)).catch(() => null);
    const anotherVideo = siblings?.some((name) => C.VIDEO.test(name) &&
        C.mediaPathKey(path.join(path.dirname(file.path), name)) !== C.mediaPathKey(file.path) &&
        path.basename(name, path.extname(name)).toLowerCase() === stem);
    if (siblings && !anotherVideo)
        paths.push(file.path.replace(/\.[^.]+$/, ".xml"));
    return paths;
}
function remoteDanmakuNames(file, rows) {
    const filename = path.posix.basename(file);
    const stem = path.posix.basename(filename, path.posix.extname(filename));
    const names = new Set(rows.map((row) => row.Name));
    const candidates = [filename + ".anilink.xml"];
    const shared = rows.some(({ Name }) => Name !== filename && C.VIDEO.test(Name) &&
        path.posix.basename(Name, path.posix.extname(Name)).toLowerCase() === stem.toLowerCase());
    if (!shared)
        candidates.push(stem + ".xml");
    return candidates.filter((name) => names.has(name));
}
const DANDAN_SUBTITLE = /\.(ass|ssa|srt|vtt|sup|idx)$/i;
const EMBEDDED_SUBTITLE = {
    ass: "ass", ssa: "ass", subrip: "srt", webvtt: "srt",
    mov_text: "srt", text: "srt", hdmv_pgs_subtitle: "sup",
};
function subtitleLanguage(values) {
    const text = values.filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
    const simplified = /简体|簡體|简中|簡中|简日|簡日|简英|簡英|(?:^|[\s[(【])[简簡](?=$|[\s\])】])|\b(?:simplified|hans|chs|zhs|sc|gbk?|gb2312|zh[-_. ]?(?:cn|sg))\b/.test(text);
    const traditional = /繁[体體中日英]|(?:^|[\s[(【])繁(?=$|[\s\])】])|\b(?:traditional|hant|cht|zht|tc|big5|zh[-_. ]?(?:tw|hk|mo))\b/.test(text);
    if (simplified)
        return 0;
    if (traditional)
        return 1;
    if (/中文|汉语|漢語|\b(?:chi|zho|zh|cmn|chinese)\b/.test(text))
        return 2;
    return 3;
}
function matchesSubtitlePrefix(name, prefix) {
    return name === prefix || (name.startsWith(prefix) && /^[. _\-[（(【]/.test(name.slice(prefix.length)));
}
async function siblingSubtitles(video) {
    const directory = path.dirname(video);
    const basename = path.basename(video).toLowerCase();
    const stem = basename.slice(0, -path.extname(basename).length);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const videos = entries.filter((entry) => entry.isFile() && C.VIDEO.test(entry.name))
        .map((entry) => entry.name.toLowerCase());
    const sharesStem = videos.some((name) => name !== basename && name.slice(0, -path.extname(name).length) === stem);
    return entries.flatMap((entry) => {
        if (!entry.isFile() || !DANDAN_SUBTITLE.test(entry.name))
            return [];
        const name = entry.name.slice(0, -path.extname(entry.name).length).toLowerCase();
        const match = [basename, ...(sharesStem ? [] : [stem])].find((prefix) => matchesSubtitlePrefix(name, prefix));
        if (!match)
            return [];
        const suffix = name.slice(match.length);
        if (videos.some((other) => other !== basename && [other, other.slice(0, -path.extname(other).length)]
            .some((prefix) => prefix.length > match.length && matchesSubtitlePrefix(name, prefix))))
            return [];
        return [{ path: path.join(directory, entry.name), rank: subtitleLanguage([suffix]), default: 0 }];
    });
}
async function dandanMediaTool(exe, tool) {
    const bundled = path.join(path.dirname(exe), "ffmpeg", tool + ".exe");
    return await fs.access(bundled).then(() => bundled, () => tool);
}
function subtitleTool(program, args, timeout) {
    return new Promise((resolve, reject) => execFile(program, args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
}
async function extractDandanSubtitle(video, exe, track) {
    const stat = await fs.stat(video);
    const key = crypto.createHash("sha256")
        .update(JSON.stringify([video, stat.size, stat.mtimeMs, stat.ino, track.index])).digest("hex");
    const directory = path.join(os.tmpdir(), "anilink-subtitles");
    const target = path.join(directory, key + "." + track.extension);
    const available = await fs.stat(target).catch(() => null);
    if (available?.size)
        return target;
    await fs.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, key + "." + crypto.randomUUID() + "." + track.extension);
    try {
        const ffmpeg = await dandanMediaTool(exe, "ffmpeg");
        await subtitleTool(ffmpeg, ["-nostdin", "-v", "error", "-i", video, "-map", "0:" + track.index,
            "-c:s", track.extension === "sup" ? "copy" : track.extension, temporary], 60000);
        if (!(await fs.stat(temporary)).size)
            return null;
        await fs.rename(temporary, target);
        return target;
    }
    finally {
        await fs.unlink(temporary).catch(() => { });
    }
}
const removalConfirm = AniLink.prototype.__removalConfirm;
const sourceSearchWithAliases = AniLink.prototype.__sourceSearchWithAliases;
const browserSessionOnload = AniLink.prototype.__browserSessionOnload;
function alignDanmakuNode(node, cid, align) {
    const fields = node.getAttribute("p").split(",");
    const original = Number(fields[0]);
    const key = String(cid) + ":" + (fields[7] || fields.join(",") + "|" + node.textContent);
    node.setAttribute("anilink-key", key);
    if (!Number.isFinite(original))
        return key;
    node.setAttribute("anilink-source-time", String(original));
    fields[0] = String(align(original));
    node.setAttribute("p", fields.join(","));
    return key;
}
function mergeDanmakuNodes(fresh, saved, alignments) {
    const freshNodes = Array.from(fresh) as any[];
    const keys = new Set(Array.from(freshNodes, (node) => node.getAttribute("anilink-key")));
    const rowIds = new Set(Array.from(freshNodes, (node) => node.getAttribute("p").split(",")[7]).filter(Boolean));
    const retained = [];
    for (const node of saved) {
        const fields = node.getAttribute("p").split(",");
        const sourceKey = node.getAttribute("anilink-key");
        const rowId = fields[7];
        const key = sourceKey || (rowId ? "legacy:" + rowId : fields.join(",") + "|" + node.textContent);
        if (keys.has(key) || (!sourceKey && rowId && rowIds.has(rowId)))
            continue;
        const align = sourceKey && alignments.get(sourceKey.split(":", 1)[0]);
        const rawTime = node.getAttribute("anilink-source-time");
        if (align && rawTime !== null && Number.isFinite(Number(rawTime))) {
            const stamp = align(Number(rawTime));
            if (stamp < 0)
                continue;
            fields[0] = String(stamp);
            node.setAttribute("p", fields.join(","));
        }
        keys.add(key);
        retained.push(node);
    }
    return retained;
}
function danmakuOptions(settings, show, episode) {
    return JSON.stringify([show.id, episode.id, settings.biliOfficialFirst !== false,
        !!settings.biliRegional, settings.biliCutAlignment !== false, settings.calibrateDanmaku !== false,
        C.biliUploaderIds(settings.biliUploaders).sort(), settings.biliFilterRevision || 0]);
}
const lifecycleStatus = AniLink.prototype.__lifecycleStatus;
const detectPlayerOnload = AniLink.prototype.__detectPlayerOnload;
const autoCloseLogin = AniLink.prototype.__autoCloseLogin;
function renderBiliUploaders(p, el) {
    const s = p.state.settings;
    const uploaders = new Setting(el).setName("弹幕来源 UP 主 UID").setClass("al-uploader-setting")
        .setDesc("粘贴 UID、B 站个人主页链接或「UID：数字」即可添加。手动输入后按回车。");
    let reset, uploaderInput;
    uploaders.addButton((control) => {
        reset = control.setButtonText("恢复默认");
        reset.onClick(() => p.run(() => updateUploaders(C.DEFAULT_BILI_UPLOADERS)));
    }).addText((control) => {
        uploaderInput = control.setPlaceholder("粘贴 UID 或个人主页链接").inputEl;
        uploaderInput.addEventListener("paste", (event) => {
            const value = event.clipboardData?.getData("text");
            if (!value)
                return;
            event.preventDefault();
            uploaderInput.value = value;
            addUploaders();
        });
        uploaderInput.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" || event.isComposing)
                return;
            event.preventDefault();
            addUploaders();
        });
    });
    const uploaderProfiles = el.createDiv("al-bili-uploaders");
    const updateUploaders = async (value) => {
        if (value !== s.biliUploaders) {
            const previous = s.biliUploaders;
            s.biliUploaders = value;
            try {
                await p.persist();
            }
            catch (error) {
                s.biliUploaders = previous;
                throw error;
            }
        }
        uploaderInput.value = "";
        renderUploaders();
    };
    const addUploaders = () => p.run(async () => {
        if (!uploaderInput.value.trim())
            return;
        const ids = C.biliUploaderIds(uploaderInput.value);
        if (!ids.length)
            throw Error("请输入有效的 B 站 UID 或个人主页链接");
        const current = C.biliUploaderIds(s.biliUploaders);
        await updateUploaders([...new Set([...current, ...ids])].join(","));
    });
    const renderUploaders = () => {
        uploaderProfiles.empty();
        p.biliUploaderCache ||= new Map();
        const uids = C.biliUploaderIds(s.biliUploaders);
        reset.buttonEl.hidden = [...uids].sort().join(",") === C.biliUploaderIds(C.DEFAULT_BILI_UPLOADERS).sort().join(",");
        for (const uid of uids) {
            const profile = uploaderProfiles.createDiv("al-bili-profile");
            const identity = profile.createDiv("al-bili-identity");
            const label = identity.createSpan({ text: "UID " + uid });
            const actions = profile.createDiv("al-bili-profile-actions");
            const remove = button(actions, "", () => p.run(() => updateUploaders(C.biliUploaderIds(s.biliUploaders).filter((id) => id !== uid).join(","))), "clickable-icon");
            remove.setAttribute("aria-label", "删除 UP 主 UID " + uid);
            remove.title = "删除此来源";
            setIcon(remove, "trash-2");
            button(actions, "打开主页", () => p.openWebsite("https://space.bilibili.com/" + uid));
            const showUser = (user) => {
                if (!profile.isConnected)
                    return;
                label.setText(user.name + " · UID " + uid);
                if (user.face)
                    identity.prepend(identity.createEl("img", { attr: { src: user.face, referrerpolicy: "no-referrer", alt: "" } }));
            };
            const cached = p.biliUploaderCache.get(uid);
            if (cached)
                showUser(cached);
            else
                void p.http.json("https://api.bilibili.com/x/web-interface/card?mid=" + uid, "GET", undefined, { Referer: "https://www.bilibili.com/" })
                    .then((response) => {
                    if (response.code !== 0 || !response.data?.card)
                        return;
                    if (p.biliUploaderCache.size >= 128)
                        p.biliUploaderCache.delete(p.biliUploaderCache.keys().next().value);
                    p.biliUploaderCache.set(uid, response.data.card);
                    showUser(response.data.card);
                }).catch(() => { });
        }
    };
    renderUploaders();
}
const DeviceModel = require("./sync-model");
function registerDeltaExchange(plugin, mobile) {
    if (!["anilink", "anilink-lab"].includes(plugin.manifest?.id) || !plugin.manifest.dir || !plugin.addCommand)
        return;
    let active = false;
    const runExchange = async (silent = false) => {
        if (active || plugin.disposed)
            return null;
        active = true;
        try {
            await plugin.persist();
            const device = mobile ? plugin.mobileDeviceId : plugin.deviceId;
            const before = mobile ? plugin.document.records : plugin.records;
            const result = await DeviceModel.exchange(plugin.app.vault.adapter, plugin.manifest.dir + "/changes", device, before, { resilient: silent });
            if (plugin.disposed)
                return result;
            await plugin.saveChain;
            if (plugin.disposed)
                return result;
            const current = mobile ? plugin.document.records : plugin.records;
            const baseline = mobile ? plugin.mobileBaseline : plugin.deviceBaseline;
            const local = DeviceModel.captureLocal(current, baseline, DeviceModel.project(plugin.state), device);
            const union = DeviceModel.merge(local, result.records);
            if (!DeviceModel.sameRecords(union, current)) {
                DeviceModel.apply(plugin.state, union, C.newShow);
                if (mobile) {
                    plugin.document = { ...plugin.document, records: union };
                    plugin.mobileBaseline = DeviceModel.project(plugin.state);
                }
                else {
                    plugin.records = union;
                    plugin.deviceBaseline = DeviceModel.project(plugin.state);
                }
                C.reconcileQueue(plugin.state);
                await plugin.persist();
                plugin.redraw();
            }
            if (!silent)
                new Notice("增量交换完成，发出 " + result.sent + " 条字段记录");
            return result;
        }
        catch (error) {
            const msg = DeviceModel.redactSecrets ? DeviceModel.redactSecrets(String(error), plugin.state?.settings) : String(error);
            if (!silent)
                new Notice("增量交换失败 " + msg);
            return null;
        }
        finally {
            active = false;
        }
    };
    plugin.exchangeDeltas = runExchange;
    plugin.addCommand({ id: "exchange-records", name: "跨设备增量交换", callback: () => void runExchange(false) });
}
const deviceOnload = AniLink.prototype.__deviceOnload;
const settingsRedraw = AniLink.prototype.__settingsRedraw;
const settingsPlay = AniLink.prototype.__settingsPlay;
const settingsUploader = AniLink.prototype.__settingsUploader;
const settingsInstallSubscription = AniLink.prototype.__settingsInstallSubscription;
const revisionRefresh = async function (manual) {
    await this.refreshMetadata();
    if (manual && this.state.shows.some(show => show.subscription?.enabled && show.subscription.feed)) {
        try {
            await this.qb().call("app/version");
        }
        catch {
            return "本地刷新完成，下载器未连接，已跳过 RSS";
        }
        const errors = await this.refreshRssSubscriptions();
        if (errors)
            return "刷新完成，" + errors + " 个 RSS 订阅异常，请查看日志";
    }
    return "AniLink 刷新完成";
};
const settingsOpenWebsite = AniLink.prototype.__settingsOpenWebsite;
const settingsOnload = AniLink.prototype.__settingsOnload;
const settingsUnload = AniLink.prototype.__settingsUnload;
const auditRenderCards = Dashboard.prototype.__auditRenderCards;
const schedulerUpgradeOnload = AniLink.prototype.__schedulerUpgradeOnload;
