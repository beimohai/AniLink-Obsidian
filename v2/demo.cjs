// Only writes synthetic fixtures under the lab plugin, never in a media library.
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  { execFileSync } = require("node:child_process");
const dir = path.resolve(
  "D:/Documents/Obsidian_test/.obsidian/plugins/anilink-lab/media",
);
if (fs.realpathSync(dir) !== dir) throw Error("unexpected root");
const store = (name, data) => {
  if (!fs.existsSync(path.join(dir, name)))
    fs.writeFileSync(path.join(dir, name), data, { flag: "wx" });
};
const sha = (data) => crypto.createHash("sha1").update(data).digest();
const files = ["amber.mkv", "blue.mkv"];
for (const [i, name] of files.entries()) {
  if (!fs.existsSync(path.join(dir, name)))
    execFileSync(
      "ffmpeg",
      [
        "-n",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=" + (i ? "blue" : "orange") + ":s=128x72:d=1",
        "-c:v",
        "ffv1",
        name,
      ],
      { cwd: dir },
    );
}
const data = files.map((f) => fs.readFileSync(path.join(dir, f)));
const joined = Buffer.concat(data),
  pieces = [];
for (let i = 0; i < joined.length; i += 1024)
  pieces.push(sha(joined.subarray(i, i + 1024)));
const info = Buffer.concat([
  Buffer.from(
    "d5:filesl" +
      data
        .map((d, i) => "d6:lengthi" + d.length + "e4:pathl5:" + i + ".mkvee")
        .join("") +
      "e4:name4:demo12:piece lengthi1024e6:pieces" +
      pieces.length * 20 +
      ":",
  ),
  ...pieces,
  Buffer.from("e"),
]);
const hash = sha(info).toString("hex");
const document = JSON.parse(fs.readFileSync(path.join(dir, "../data.json")));
const show = (document.state ?? document).shows.find((s) => s.id === 665390);
const jobs = show.episodes
  .filter((e) => e.type === 0)
  .slice(0, 2)
  .map((e, index) => ({ episode: e.id, index, hash }));
store(
  "pack.torrent",
  Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]),
);
store(
  "task.json",
  JSON.stringify({ jobs, torrent: "pack.torrent", paths: files }),
);
store(
  "feed.xml",
  "<rss><channel><item><link>https://bgm.tv/ep/" +
    jobs[0].episode +
    '</link><enclosure url="magnet:?xt=urn:btih:' +
    hash +
    '"/></item></channel></rss>',
);
store(
  "danmaku.xml",
  '<i><d p="1,1">测试弹幕</d><d p="1,1">测试弹幕</d><d p="2,1">第二条</d></i>',
);
const pcm = Buffer.alloc(2000 * 32 * 2);
let seed = 77;
for (let i = 0; i < pcm.length; i += 2) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  pcm.writeInt16LE(seed >> 16, i);
}
for (const [name, input] of [
  ["source.wav", pcm],
  ["target.wav", Buffer.concat([Buffer.alloc(8000), pcm])],
]) {
  if (!fs.existsSync(path.join(dir, name)))
    execFileSync(
      "ffmpeg",
      ["-n", "-v", "error", "-ar", "2000", "-f", "s16le", "-i", "pipe:0", name],
      { cwd: dir, input },
    );
}

store(
  "danmaku-extra.xml",
  '<i><d p="1,1">测试弹幕</d><d p="3,1">第二来源</d></i>',
);
