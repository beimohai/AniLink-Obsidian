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

AniLink.prototype.libraryRoots = function () {
  const settings = this.state.settings;
  const configured = [C.isLocalPath(settings.libraryRoot) ? settings.libraryRoot : settings.downloadRoot,
    ...(settings.multiLibraryEnabled && Array.isArray(settings.extraLibraryRoots) ? settings.extraLibraryRoots : [])];
  configured.push(settings.downloadRoot);
  const roots = new Map();
  for (const value of configured) {
    if (typeof value !== "string" || !value.trim() || !C.isLocalPath(value.trim())) continue;
    const resolved = path.resolve(value.trim());
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    roots.set(key, resolved);
  }
  return [...roots.values()];
};
AniLink.prototype.libraryDirectories = async function (show) {
  const roots = this.libraryRoots();
  const directories = new Set();
  const saved = show.subscription?.savePath;
  if (saved && C.isLocalPath(saved) && path.isAbsolute(saved) &&
      !roots.some(root => C.mediaPathKey(root) === C.mediaPathKey(saved)) &&
      path.resolve(saved) !== path.parse(saved).root)
    directories.add(path.resolve(saved));
  if (roots.length) directories.add(await this.showFolder(show, roots[0]));
  for (const root of roots) {
    directories.add(path.join(root, C.folderName(show.title, show.id)));
    directories.add(path.join(root, show.title.replace(/[<>:"/\\|?*]/g, "_")));
  }
  return [...directories].filter((directory) => path.isAbsolute(directory));
};
const libraryFolder = AniLink.prototype.showFolder;
AniLink.prototype.showFolder = function (show, root) {
  if (C.isLocalPath(show.localLibraryPath) && show.status > 0) return Promise.resolve(show.localLibraryPath);
  return libraryFolder.call(this, show, root);
};
AniLink.prototype.attachLocalLibrary = async function (subject, directory, status) {
  if (!this.state.settings.bgmToken) throw Error("请先配置 Bangumi 访问令牌");
  const allowed = this.libraryRoots().some((root) => {
    const relative = path.relative(root, path.resolve(directory));
    return relative && !relative.startsWith("..") && !path.isAbsolute(relative);
  });
  if (!allowed || !(await fs.stat(directory)).isDirectory()) throw Error("请选择已启用番剧库内的番剧目录");
  const me = await this.bgm().call("/v0/me");
  let remote;
  try { remote = await this.bgm().call(`/v0/users/${encodeURIComponent(me.username)}/collections/${subject.id}`); }
  catch (error) { if (!/404/.test(error.message)) throw error; }
  if (!remote?.type) {
    if (![1,2,3,4,5].includes(status)) throw Error("请选择收藏状态");
    await this.bgm().call(`/v0/users/-/collections/${subject.id}`, "POST", { type: status });
  }
  let show = this.state.shows.find((item) => item.id === Number(subject.id));
  if (!show) {
    show = C.newShow(subject);
    show.status = remote?.type || status;
    if (remote) Object.assign(show, { rate: remote.rate || 0, comment: remote.comment || "", private: !!remote.private });
    await this.updateEpisodes(show);
    this.state.shows.push(show);
  }
  show.status = remote?.type || status;
  show.localLibraryPath = directory;
  this.state.hiddenShows = (this.state.hiddenShows || []).filter((id) => id !== show.id);
  await this.scanLocalVideos();
  await this.persist();
  this.redraw();
  new Notice("已收藏并关联本地目录");
};
AniLink.prototype.localLibraryModal = function () {
  new Panel(this, "手动关联本地番剧", (el, modal) => {
    modal.modalEl.addClass("al-local-library-modal");
    const query = field(el, "Bangumi 条目 ID 或番剧名称");
    const directory = field(el, "本地番剧目录");
    for (const input of [query, directory]) input.parentElement.addClass("al-library-field");
    button(directory.parentElement, "选择目录", () => this.run(async () => {
      const result = await desktop.remote.dialog.showOpenDialog({ properties: ["openDirectory"] });
      if (!result.canceled) directory.value = result.filePaths[0] || "";
    }));
    const status = select(el, "未收藏时加入", "3", { 1: "想看", 3: "在看", 2: "看过" });
    const results = el.createDiv("al-results");
    button(query.parentElement, "搜索条目", () => this.run(async () => {
      const value = query.value.trim();
      if (!value) throw Error("请输入 Bangumi 条目 ID 或名称");
      const response = /^\d+$/.test(value) ? { data: [await this.bgm().call("/v0/subjects/" + value)] } : await this.bgm().search(value);
      results.empty();
      for (const subject of response.data || []) {
        if (subject.type !== 2) continue;
        new Setting(results).setName(subject.name_cn || subject.name).setDesc(`${subject.id} · ${C.formatDate(subject.date, this.state.settings.dateFormat) || "日期未定"}`)
          .addButton((control) => control.setButtonText("关联并收藏").onClick(() => this.run(async () => {
            await this.attachLocalLibrary(subject, directory.value.trim(), Number(status.value));
            modal.close();
          })));
      }
    }));
  }).open();
};
