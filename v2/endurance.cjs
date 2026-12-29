const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict"),
  { spawn } = require("node:child_process"),
  { once } = require("node:events"),
  { createInterface } = require("node:readline");
const root = fs.mkdtempSync(
  path.join(require("node:os").tmpdir(), "anilink-soak-"),
);
const exe = path.resolve(
  "lab-dist/anilink-engine" + (process.platform === "win32" ? ".exe" : ""),
);
let worker,
  seq = 0,
  waiting = new Map();
function start() {
  const child = (worker = spawn(exe, [], {
    cwd: root,
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  }));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const r = JSON.parse(line),
      job = waiting.get(r.id);
    waiting.delete(r.id);
    if (!job) return;
    if (r.error) job.reject(Error(r.error));
    else job.resolve(r.value);
  });
  child.once("exit", () => {
    for (const job of waiting.values()) job.reject(Error("exit"));
    waiting.clear();
  });
}
function call(op, args = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    worker.stdin.write(JSON.stringify({ id, op, ...args }) + "\n");
  });
}
async function stop() {
  if (worker && worker.exitCode === null && !worker.signalCode) {
    const done = once(worker, "exit");
    worker.kill();
    await done;
  }
}
(async () => {
  start();
  const patch = [],
    order = [],
    tasks = [];
  const put = (k, v) => patch.push([k, JSON.stringify(v)]);
  for (let i = 1; i <= 1000; i++) {
    order.push(i);
    put("show:" + i, {
      id: i,
      title: "Show " + i,
      status: 3,
      subscription: { enabled: true },
    });
    const ids = [];
    for (let j = 1; j <= 20; j++) {
      const id = (i - 1) * 20 + j;
      ids.push(id);
      put("ep:" + i + ":" + id, { id, watched: false, files: [] });
    }
    put("order:" + i, ids);
    tasks.push({ key: "q" + i, subject: i });
    put("job:q" + i, tasks.at(-1));
  }
  put(
    "jobs",
    tasks.map((t) => t.key),
  );
  put("order", order);
  const count = patch.length,
    begin = Date.now();
  await call("shelfCommit", { count, patch, revision: 0 });
  const load = Date.now() - begin;
  for (let i = 1; i <= 1000; i++)
    await call("enqueue", {
      episode: i,
      index: 0,
      hash: i.toString(16).padStart(40, "0"),
    });
  const changed = [
    ["ep:1:1", JSON.stringify({ id: 1, watched: true, files: [] })],
  ];
  await assert.rejects(
    call("shelfCommit", { count: count + 1, revision: 1, patch: changed }),
  );
  assert.equal((await call("shelfRead")).revision, 1);
  let revision = 1;
  const cycles = Number(process.argv[2] || 500);
  if (!Number.isSafeInteger(cycles) || cycles < 1)
    throw Error("invalid cycle count");
  for (let i = 0; i < cycles; i++) {
    const result = await call("shelfCommit", {
      count,
      revision,
      patch: i % 2 ? [patch[1]] : changed,
    });
    assert.equal(result.changed, 1);
    revision = result.revision;
    if (i % 100 === 0) {
      await stop();
      start();
      assert.equal((await call("shelfRead")).revision, revision);
    }
  }
  const restored = await call("shelfRead");
  assert.equal(restored.rows.length, count);
  if (cycles % 2 === 0)
    assert.deepEqual(new Map(restored.rows), new Map(patch));
  const health = await call("health");
  assert.equal(health.integrity, "ok");
  console.log({
    shows: 1000,
    episodes: 20000,
    jobs: 1000,
    cycles,
    load,
    elapsed: Date.now() - begin,
    bytes: fs.statSync(path.join(root, "library.sqlite")).size,
    checkpoint: health.checkpoint,
  });
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
