const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const { promisify } = require("node:util");
const code = transformSync(fs.readFileSync("src/mac-ffmpeg.ts", "utf8"), {
  loader: "ts",
  format: "cjs",
}).code;

function mockMac(arch, installed, timeout = false) {
  let downloads = 0, executable = true, denied = false;
  const probes = [];
  const execFile = () => {};
  execFile[promisify.custom] = async (file) => {
    probes.push(file);
    if (!executable) throw Error("EACCES");
    return { stdout: "ffmpeg version 7" };
  };
  const unavailable = async () => {
    const code = denied ? "EACCES" : "ENOENT";
    throw Object.assign(Error(code), { code });
  };
  const mocks = {
    "node:path": require("node:path").posix,
    "node:child_process": { execFile },
    "node:os": { homedir: () => "/Users/test" },
    "node:fs/promises": {
      stat: async (file) =>
        file === installed ? { isFile: () => true, mtimeMs: 1, mode: executable ? 0o755 : 0o644 } : unavailable(),
      readFile: unavailable,
      mkdir: async () => {},
      unlink: unavailable,
    },
    obsidian: {
      requestUrl: async ({ url }) => {
        downloads++;
        if (timeout) return new Promise(() => {});
        assert.ok(url.endsWith(arch === "arm64" ? "arm64.whl" : "x86_64.whl"));
        return { status: 200, arrayBuffer: Buffer.from("invalid") };
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    require: (name) => mocks[name] ?? require(name),
    Buffer,
    window: { setTimeout: timeout ? queueMicrotask : setTimeout, clearTimeout },
    process: { arch, env: { PATH: "/usr/bin:/bin" } },
  });
  return {
    tool: new module.exports.MacFFmpeg("AniLink"),
    probes,
    setExecutable(value) { executable = value; },
    setDenied(value) { denied = value; },
    downloads: () => downloads,
  };
}
for (const [arch, file] of [
  ["arm64", "/opt/homebrew/bin/ffmpeg"],
  ["x64", "/usr/local/bin/ffmpeg"],
]) {
  test("Mac FFmpeg resolves outside Finder PATH " + arch, async () => {
    const m = mockMac(arch, file);
    assert.deepEqual(await Promise.all([m.tool.resolve(), m.tool.resolve()]), [
      file,
      file,
    ]);
    assert.deepEqual(m.probes, [file]);
    assert.equal(m.downloads(), 0);
  });
  test(
    "Mac FFmpeg rejects corrupt package, backs off, allows manual retry " +
      arch,
    async () => {
      const m = mockMac(arch);
      await assert.rejects(m.tool.resolve(), /校验失败/);
      await assert.rejects(m.tool.resolve(), /暂不可用/);
      await assert.rejects(m.tool.resolve(true), /校验失败/);
      assert.equal(m.downloads(), 2);
      assert.deepEqual(m.probes, []);
    },
  );
}

test("FFmpeg invalidates a chmod-only change and recovers a working installation during backoff", async () => {
  const file = "/opt/homebrew/bin/ffmpeg";
  const m = mockMac("arm64", file);
  assert.equal(await m.tool.resolve(), file);
  m.setExecutable(false);
  m.setDenied(true);
  await assert.rejects(m.tool.resolve(), { code: "EACCES" });
  await assert.rejects(m.tool.resolve(), /暂不可用/);
  m.setExecutable(true);
  assert.equal(await m.tool.resolve(), file);
  assert.equal(m.downloads(), 0);
});

test("unreadable FFmpeg cache pauses automatic downloads and permits a manual retry", async () => {
  const m = mockMac("x64");
  m.setDenied(true);
  await assert.rejects(m.tool.resolve(), { code: "EACCES" });
  assert.equal(m.downloads(), 0);
  m.setDenied(false);
  await assert.rejects(m.tool.resolve(), /暂不可用/);
  await assert.rejects(m.tool.resolve(true), /校验失败/);
  assert.equal(m.downloads(), 1);
});

test("FFmpeg timeout releases the pending promise, backs off and permits explicit retry", async () => {
  const m = mockMac("arm64", undefined, true);
  await assert.rejects(m.tool.resolve(), /超时/);
  await assert.rejects(m.tool.resolve(), /暂不可用/);
  await assert.rejects(m.tool.resolve(true), /超时/);
  assert.equal(m.downloads(), 2);
});
