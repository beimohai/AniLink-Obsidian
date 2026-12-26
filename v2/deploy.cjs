const fs = require("node:fs"),
  path = require("node:path"),
  { execFileSync } = require("node:child_process");
const vault = "D:/Documents/Obsidian_test",
  main = "D:/Documents/Obsidian";
const target = path.join(vault, ".obsidian/plugins/anilink-lab");
const media = path.join(target, "media");
const cli = (...args) =>
  execFileSync(
    "D:/Application/Obsidian/Obsidian.com",
    ["vault=Obsidian_test", ...args],
    { encoding: "utf8" },
  ).trim();
if (
  !cli("eval", "code=app.vault.adapter.getBasePath()").includes("Obsidian_test")
)
  throw Error("vault mismatch");
fs.mkdirSync(media, { recursive: true });
if (fs.realpathSync(media) !== path.resolve(media))
  throw Error("unexpected real path");
const manifest = path.join(target, "manifest.json");
if (
  fs.existsSync(manifest) &&
  JSON.parse(fs.readFileSync(manifest)).id !== "anilink-lab"
)
  throw Error("wrong plugin");
if (cli("eval", "code=!!app.plugins.plugins['anilink-lab']").endsWith("true"))
  console.log(cli("plugin:disable", "id=anilink-lab"));
for (const name of [
  "anilink-engine.exe",
  "styles.css",
  "main.js",
  "manifest.json",
]) {
  const to = path.join(target, name),
    from = path.join("lab-dist", name);
  fs.copyFileSync(from, to);
  if (!fs.readFileSync(to).equals(fs.readFileSync(from))) throw Error(name);
}
const config = path.join(target, "data.json");
if (
  !fs.existsSync(config) ||
  !fs.existsSync(path.join(target, "metadata.json"))
) {
  const state = JSON.parse(
    fs.readFileSync(
      path.join(main, ".obsidian/plugins/anilink/data.json"),
      "utf8",
    ),
  ).state;
  const settings = {
    cardDensity: state.settings.cardDensity,
    showOriginalName: state.settings.showOriginalName,
    shelfColumns: state.settings.shelfColumns,
    dateFormat: state.settings.dateFormat,
  };
  const shows = state.shows
    .filter((s) => [665390, 555605, 634210, 637802].includes(s.id))
    .map((s) => ({
      id: s.id,
      title: s.title,
      total: s.total,
      status: 3,
      subscribed: false,
      episodes: s.episodes.map(({ id, sort, type, ep }) => ({
        id,
        sort,
        ep,
        type,
        watched: false,
      })),
    }));
  const metadata = Object.fromEntries(
    state.shows
      .filter((s) => shows.some((item) => s.id === item.id))
      .map((s) => [
        s.id,
        {
          name: s.name,
          cover: s.cover,
          date: s.date,
          episodes: Object.fromEntries(
            s.episodes.map((e) => [
              e.id,
              { title: e.title, airdate: e.airdate },
            ]),
          ),
        },
      ]),
  );
  fs.writeFileSync(
    path.join(target, "metadata.json"),
    JSON.stringify(metadata),
  );
  if (!fs.existsSync(config))
    fs.writeFileSync(config, JSON.stringify({ settings, shows }, null, 2), {
      flag: "wx",
    });
}
cli("eval", "code=app.plugins.loadManifests()");
console.log(cli("plugin:enable", "id=anilink-lab"));
