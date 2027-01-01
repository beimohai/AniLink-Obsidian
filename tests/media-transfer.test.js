const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { transformSync } = require("esbuild");

test("cross-volume moves preserve conflicting targets and changed sources", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anilink-transfer-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const src = path.join(dir, "source.mkv");
  const dst = path.join(dir, "target.mkv");
  const data = Buffer.alloc(3 * 1024 * 1024 + 37, 123);
  await fs.writeFile(src, data);
  let mutate = false, noSpace = false;
  const io = {
    ...fs,
    async link(from, to) {
      if (from === src) throw Object.assign(Error("cross-device"), { code: "EXDEV" });
      return fs.link(from, to);
    },
    async open(file, flags) {
      const handle = await fs.open(file, flags);
      if (flags === "wx" && noSpace)
        handle.writeFile = async () => { throw Object.assign(Error("full"), { code: "ENOSPC" }); };
      if (flags === "wx" && mutate) {
        handle.sync = async () => fs.appendFile(src, "changed");
      }
      return handle;
    },
  };
  const mod = {};
  const { code } = transformSync(await fs.readFile("src/media.ts", "utf8"), {
    loader: "ts", format: "cjs",
  });
  new Function("require", "module", code)((id) => id === "node:fs/promises" ? io : require(id), mod);
  const move = () => mod.exports.mediaOperation(undefined, dir, "move", src, dst);
  await fs.writeFile(dst, "original");
  await assert.rejects(move(), /已存在/);
  assert.equal(await fs.readFile(dst, "utf8"), "original");
  await fs.unlink(dst);
  noSpace = true;
  await assert.rejects(move(), { code: "ENOSPC" });
  assert.deepEqual(await fs.readdir(dir), ["source.mkv"]);
  assert.deepEqual(await fs.readFile(src), data);
  noSpace = false;
  mutate = true;
  await assert.rejects(move(), /源文件发生变化/);
  assert.deepEqual(await fs.readdir(dir), ["source.mkv"]);
  mutate = false;
  await move();
  assert.deepEqual(await fs.readFile(dst), Buffer.concat([data, Buffer.from("changed")]));
  assert.deepEqual(await fs.readdir(dir), ["target.mkv"]);
});
