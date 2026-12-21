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

const DANDAN_SUBTITLE = /\.(ass|ssa|srt|vtt|sup|idx)$/i;
const EMBEDDED_SUBTITLE = {
  ass: "ass", ssa: "ass", subrip: "srt", webvtt: "srt",
  mov_text: "srt", text: "srt", hdmv_pgs_subtitle: "sup",
};
function subtitleLanguage(values) {
  const text = values.filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
  const simplified = /简体|簡體|简中|簡中|简日|簡日|简英|簡英|(?:^|[\s[(【])[简簡](?=$|[\s\])】])|\b(?:simplified|hans|chs|zhs|sc|gbk?|gb2312|zh[-_. ]?(?:cn|sg))\b/.test(text);
  const traditional = /繁[体體中日英]|(?:^|[\s[(【])繁(?=$|[\s\])】])|\b(?:traditional|hant|cht|zht|tc|big5|zh[-_. ]?(?:tw|hk|mo))\b/.test(text);
  if (simplified) return 0;
  if (traditional) return 1;
  if (/中文|汉语|漢語|\b(?:chi|zho|zh|cmn|chinese)\b/.test(text)) return 2;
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
    if (!entry.isFile() || !DANDAN_SUBTITLE.test(entry.name)) return [];
    const name = entry.name.slice(0, -path.extname(entry.name).length).toLowerCase();
    const match = [basename, ...(sharesStem ? [] : [stem])].find((prefix) => matchesSubtitlePrefix(name, prefix));
    if (!match) return [];
    const suffix = name.slice(match.length);
    if (videos.some((other) => other !== basename && [other, other.slice(0, -path.extname(other).length)]
      .some((prefix) => prefix.length > match.length && matchesSubtitlePrefix(name, prefix)))) return [];
    return [{ path: path.join(directory, entry.name), rank: subtitleLanguage([suffix]), default: 0 }];
  });
}
async function dandanMediaTool(exe, tool) {
  const bundled = path.join(path.dirname(exe), "ffmpeg", tool + ".exe");
  return await fs.access(bundled).then(() => bundled, () => tool);
}
function subtitleTool(program, args, timeout) {
  return new Promise((resolve, reject) =>
    execFile(program, args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)));
}
async function extractDandanSubtitle(video, exe, track) {
  const stat = await fs.stat(video);
  const key = crypto.createHash("sha256")
    .update(JSON.stringify([video, stat.size, stat.mtimeMs, stat.ino, track.index])).digest("hex");
  const directory = path.join(os.tmpdir(), "anilink-subtitles");
  const target = path.join(directory, key + "." + track.extension);
  const available = await fs.stat(target).catch(() => null);
  if (available?.size) return target;
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, key + "." + crypto.randomUUID() + "." + track.extension);
  try {
    const ffmpeg = await dandanMediaTool(exe, "ffmpeg");
    await subtitleTool(ffmpeg, ["-nostdin", "-v", "error", "-i", video, "-map", "0:" + track.index,
      "-c:s", track.extension === "sup" ? "copy" : track.extension, temporary], 60000);
    if (!(await fs.stat(temporary)).size) return null;
    await fs.rename(temporary, target);
    return target;
  } finally {
    await fs.unlink(temporary).catch(() => { /* The output may already have been renamed. */ });
  }
}
AniLink.prototype.preferredDandanSubtitle = async function (video, exe) {
  const options = await siblingSubtitles(video);
  // An explicitly simplified sidecar already has the highest priority.
  if (!options.some((item) => item.rank === 0)) {
    try {
      const ffprobe = await dandanMediaTool(exe, "ffprobe");
      const result = JSON.parse(await subtitleTool(ffprobe, ["-v", "error", "-select_streams", "s",
        "-show_entries", "stream=index,codec_name:stream_tags=language,title:stream_disposition=default", "-of", "json", video], 12000));
      for (const track of result.streams || []) {
        const extension = EMBEDDED_SUBTITLE[track.codec_name];
        if (extension && Number.isSafeInteger(track.index)) options.push({
          extension, index: track.index, rank: subtitleLanguage([track.tags?.language, track.tags?.title]),
          default: track.disposition?.default || 0,
        });
      }
    } catch (error) {
      C.record(this.state, "读取内封字幕失败：" + (error.code || error.message));
    }
  }
  options.sort((a, b) => a.rank - b.rank || Number(!!b.path) - Number(!!a.path) ||
    b.default - a.default || (a.path && b.path ? a.path.localeCompare(b.path) : a.index - b.index));
  for (const option of options) {
    if (option.path) return option.path;
    try {
      const file = await extractDandanSubtitle(video, exe, option);
      if (file) return file;
    } catch (error) { C.record(this.state, "提取内封字幕失败：" + (error.code || error.message)); }
  }
  return null;
};
