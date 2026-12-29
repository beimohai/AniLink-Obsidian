const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { convert, stage, rollback } = require("../scripts/v2-migrate.cjs");
test("migration round trip preserves unknown fields and offline edits and refuses changed stage", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anilink-stage-"));
  t.after(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }),
  );
  const input = path.join(root, "old.json"),
    dir = path.join(root, "stage"),
    restored = path.join(root, "restored.json");
  const state = {
    settings: { bgmToken: "private", dateFormat: "yyyy" },
    shows: [
      { id: 1, episodes: [{ id: 3, watched: true, files: [{ index: 0 }] }] },
    ],
    queue: [{ kind: "episode" }],
    future: { flag: true },
  };
  const raw = JSON.stringify(state);
  fs.writeFileSync(input, raw);
  assert.deepEqual(stage(input, dir), {
    shows: 1,
    episodes: 1,
    watched: 1,
    bindings: 1,
    queued: 1,
  });
  const output = JSON.parse(fs.readFileSync(path.join(dir, "data.json")));
  assert.equal(output.state.settings.bgmToken, undefined);
  assert.deepEqual(convert(JSON.stringify(output)).output, output);
  assert.throws(() => stage(input, dir));
  rollback(dir, restored);
  assert.equal(fs.readFileSync(restored, "utf8"), raw);
  assert.throws(() => rollback(dir, restored));
  fs.appendFileSync(path.join(dir, "data.json"), " ");
  assert.throws(() => rollback(dir, path.join(root, "second.json")));
  assert.equal(fs.readFileSync(input, "utf8"), raw);
  assert.throws(() =>
    convert(
      JSON.stringify({ ...state, shows: [...state.shows, ...state.shows] }),
    ),
  );
});
