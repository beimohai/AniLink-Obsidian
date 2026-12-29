const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const version = require("../lab-dist/manifest.json").version;
// Only exercise the synthetic vault. No downloader, account or remote media traffic.
async function check(homepage = false) {
  const p = app.plugins.plugins["anilink-lab"];
  if (
    app.vault.getName() !== "Obsidian_test" ||
    !p?.engine ||
    p.manifest.id !== "anilink-lab"
  )
    throw Error("wrong vault or plugin");
  const state = p.state,
    s = state.settings;
  if (
    s.bgmToken ||
    s.autoRefresh ||
    s.cleanupMode !== "none" ||
    s.downloadMode !== "off" ||
    s.remoteEnabled ||
    state.shows.some((x) => x.subscription.enabled)
  )
    throw Error("requires isolated test settings");
  await p.open();
  const v = app.workspace.activeLeaf.view,
    root = v.contentEl;
  if (v.getViewType() !== "anilink-lab-dashboard")
    throw Error("dashboard unavailable");
  const active = () => root.querySelector("button.al2-active")?.innerText;
  const button = (name) =>
    [...root.querySelectorAll("button")].find((b) => b.innerText === name);
  const original = active(),
    selected = v.selected;
  const tick = () => new Promise((r) => setTimeout(r, 100));
  const before = JSON.stringify(
    state.shows.map((x) => [
      x.id,
      x.status,
      x.rate,
      x.episodes.map((e) => [e.id, e.watched]),
    ]),
  );
  const started = performance.now();
  if (homepage) {
    if (s.browserMode !== "obsidian" || p.panels?.size || p.settingsBrowser)
      throw Error("Requires idle settings and internal browser");
    p.settingsModal();
    const panel = [...p.panels].at(-1);
    try {
      [...panel.modalEl.querySelectorAll("button")]
        .find((b) => b.textContent === "打开主页")
        .click();
      const popup = p.settingsBrowser;
      const guest = popup.contentEl.querySelector("webview");
      if (!guest.src.startsWith("https://space.bilibili.com/"))
        throw Error("Wrong homepage");
      for (let i = 0; i < 150; i++) {
        await tick();
        if (
          popup.contentEl.innerText.includes("space.bilibili.com · ") &&
          guest.clientHeight > 100 &&
          guest.getTitle().includes("哔哩哔哩")
        )
          break;
        if (i === 149) throw Error("Homepage did not load");
      }
      popup.close();
      if (guest.isConnected || !panel.modalEl.isConnected || p.settingsBrowser)
        throw Error("Homepage cleanup failed");
    } finally {
      p.settingsBrowser?.close();
      panel.close();
    }
  }
  const dashboardStart = performance.now();
  let cards;
  try {
    button("全部番剧").click();
    await tick();
    cards = root.querySelectorAll(".al2-card").length;
    if (active() !== "全部番剧" || cards !== state.shows.length)
      throw Error("all shows mismatch");
    const box = root.createDiv("al2-cards");
    box.style.cssText =
      "position:absolute;visibility:hidden;width:600px;height:420px;overflow:auto;display:grid;grid-template-columns:1fr 1fr";
    try {
      const shows = Array.from({ length: 240 }, (_, i) => ({
        id: i + 1,
        title: String(i + 1),
        demo: i === 239,
        episodes: [],
        subscription: {},
        status: 3,
      }));
      const fake = {
        contentEl: box,
        p: { state: { shows, settings: s } },
        filter: "all",
        query: "",
        sortMode: "added",
        renderCards: v.renderCards,
      };
      fake.renderCards(box);
      const count = () => box.querySelectorAll(".al2-card").length;
      if (!count() || count() >= 240 || !box.classList.contains("al2-virtual"))
        throw Error("windowing failed");
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event("scroll"));
      for (let i = 0; i < 20 && !box.querySelector('[data-show-id="1"]'); i++)
        await tick();
      if (
        !box.querySelector('[data-show-id="1"]') ||
        box.querySelector('[data-show-id="240"]')
      )
        throw Error(
          "last row missing " +
            [
              box.scrollTop,
              box.scrollHeight,
              box.clientHeight,
              count(),
              box.querySelector(".al2-card")?.dataset.showId,
              getComputedStyle(box).gridTemplateColumns,
            ],
        );
      fake.query = "240";
      fake.renderCards(box);
      if (
        count() !== 1 ||
        box.onscroll ||
        !box.querySelector('[data-show-id="240"]')?.textContent.includes("演练")
      )
        throw Error("search after scroll failed");
    } finally {
      box.remove();
    }
    button("在看").click();
    await tick();
    if (
      !root.clientWidth ||
      !root.clientHeight ||
      !button("打开网页") ||
      !button("刷新")
    )
      throw Error("missing dashboard controls");
    const existing = [...root.querySelectorAll(".al2-card")];
    p.redraw(true);
    p.redraw(true);
    await tick();
    if (!existing.length || existing.some((card) => !card.isConnected))
      throw Error("unchanged cards replaced");
    const rows = await p.engine.call("bindings", {});
    await Promise.all([p.reconcile(true), p.reconcile(true)]);
    const bound = state.shows.flatMap((x) =>
      x.episodes.flatMap((e) =>
        e.files.filter(
          (f) =>
            f.labVerified &&
            f.localExists &&
            rows.some(
              (r) =>
                r.hash === f.hash && r.index === f.index && r.episode === e.id,
            ),
        ),
      ),
    );
    if (
      !bound.length ||
      bound.length !== rows.length ||
      new Set(bound.map((f) => f.path)).size !== bound.length
    )
      throw Error("binding mismatch");
    if (
      before !==
      JSON.stringify(
        state.shows.map((x) => [
          x.id,
          x.status,
          x.rate,
          x.episodes.map((e) => [e.id, e.watched]),
        ]),
      )
    )
      throw Error("unexpected progress change");
    const elapsed = Math.round(performance.now() - dashboardStart);
    return JSON.stringify({
      version: p.manifest.version,
      homepageMs: homepage ? Math.round(dashboardStart - started) : undefined,
      cards,
      verified: bound.length,
      virtualCards: 240,
      elapsed,
    });
  } finally {
    button(original)?.click();
    if (v.selected !== selected) {
      v.selected = selected;
      v.render();
    }
  }
}
const result = execFileSync(
  "D:/Application/Obsidian/Obsidian.com",
  [
    "vault=Obsidian_test",
    "eval",
    "code=" +
      require("esbuild")
        .transformSync(
          "(" +
            check.toString() +
            ")(" +
            process.argv.includes("--homepage") +
            ")",
          {
            minify: true,
            charset: "utf8",
          },
        )
        .code.trim(),
  ],
  { encoding: "utf8", timeout: 30000 },
).trim();
if (!result.startsWith("=>")) throw Error(result || "CLI no response");
const record = JSON.parse(result.replace(/^=>\s*/, ""));
assert.equal(record.version, version);
assert.ok(record.elapsed < 10000);
console.log(record);
