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

// Remote protocol operations use rclone's backend implementations. Credentials
// are passed in the child environment and never embedded in command arguments.
AniLink.prototype.installRclone = async function () {
  new Notice("正在下载官方 rclone 组件…");
  const root = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "tools");
  await fs.mkdir(root, { recursive: true });
  const archive = path.join(root, "rclone.zip");
  const system = { win32: "windows", darwin: "osx", linux: "linux" }[process.platform];
  const architecture = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (!system || !architecture) throw Error("当前系统架构需要手动安装 rclone");
  const suffix = system + "-" + architecture;
  const response = await requestUrl({ url: "https://downloads.rclone.org/rclone-current-" + suffix + ".zip" });
  await fs.writeFile(archive, Buffer.from(response.arrayBuffer));
  const quote = (value) => "'" + value.replace(/'/g, "''") + "'";
  const command = "Expand-Archive -LiteralPath " + quote(archive) + " -DestinationPath " + quote(root) + " -Force";
  const program = process.platform === "win32" ? "powershell.exe" : "unzip";
  const args = process.platform === "win32" ? ["-NoProfile", "-WindowStyle", "Hidden", "-Command", command] : ["-o", archive, "-d", root];
  await new Promise((resolve, reject) => execFile(program, args, { windowsHide: true }, (error) => error ? reject(error) : resolve()));
  const directory = (await fs.readdir(root)).find((name) => name.startsWith("rclone-") && name.endsWith(suffix));
  if (!directory) throw Error("rclone 安装包中未找到程序");
  const binary = process.platform === "win32" ? "rclone.exe" : "rclone";
  const executable = path.join(root, binary);
  await fs.copyFile(path.join(root, directory, binary), executable);
  if (process.platform !== "win32") await fs.chmod(executable, 0o755);
  this.state.settings.rcloneExe = executable;
  await this.persist();
  new Notice("rclone 组件已安装");
};
AniLink.prototype.remoteCommand = async function (settings, args, input) {
  let executable = settings.rcloneExe;
  if (!executable) {
    const bundled = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "tools", process.platform === "win32" ? "rclone.exe" : "rclone");
    try { await fs.access(bundled); executable = bundled; }
    catch { executable = "rclone"; }
  }
  const execute = (parameters, env, stdin) => new Promise((resolve, reject) => {
    const child = execFile(executable, parameters, {
      windowsHide: true, timeout: 120000, maxBuffer: 32 * 1024 * 1024, env,
    }, (error, stdout) => error
      ? reject(Error(error.code === "ENOENT" ? "请先安装远程组件 rclone" : "远程操作失败，请检查地址、账号、目录及连接"))
      : resolve(stdout));
    child.stdin?.end(stdin || "");
  });
  const env = { ...process.env };
  const prefix = "RCLONE_CONFIG_ANILINKREMOTE_";
  const protocol = settings.remoteProtocol || "webdav";
  if (!["webdav", "sftp", "ftp", "ftps", "smb"].includes(protocol)) throw Error("请选择远程协议");
  const address = String(settings.remoteAddress || "").trim();
  if (!address) throw Error("请填写远程服务地址");
  const url = new URL(address.includes("://") ? address : protocol + "://" + address);
  if (url.username || url.password) throw Error("账号和密码请填写在对应输入框中");
  env[prefix + "TYPE"] = protocol === "ftps" ? "ftp" : protocol;
  env[prefix + "USER"] = settings.remoteUser || "";
  if (protocol === "webdav") {
    if (!["http:", "https:"].includes(url.protocol)) throw Error("WebDAV 地址应使用 HTTP(S)");
    env[prefix + "URL"] = url.href;
    env[prefix + "VENDOR"] = "other";
  } else {
    env[prefix + "HOST"] = url.hostname;
    if (url.port) env[prefix + "PORT"] = url.port;
    if (protocol === "ftps") env[prefix + "EXPLICIT_TLS"] = "true";
    if (protocol === "sftp") env[prefix + "KNOWN_HOSTS_FILE"] = path.join(os.homedir(), ".ssh", "known_hosts");
  }
  if (settings.remotePassword) {
    env[prefix + "PASS"] = (await execute(["obscure", "-"], env, settings.remotePassword)).trim();
  }
  return execute([...args, "--retries", "1", "--low-level-retries", "1", "--contimeout", "15s"], env, input);
};
AniLink.prototype.remoteTarget = function (directory) {
  const value = String(directory || "").replace(/\\/g, "/");
  if (value.split("/").includes("..") || /[\r\n\0]/.test(value)) throw Error("远程目录无效");
  return "anilinkremote:" + value;
};
AniLink.prototype.remoteDirectories = async function (settings, directory) {
  return JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(directory), "--dirs-only"]));
};
AniLink.prototype.scanRemoteVideos = async function () {
  const settings = { ...this.state.settings };
  const scan = this.remoteScan = {};
  if (!settings.remoteEnabled) return;
  const rows = JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(settings.remoteDirectory), "--recursive", "--max-depth", "3", "--files-only"]));
  const store = C.remoteMediaStore(settings);
  const files = new Map();
  for (const row of rows.filter((item) => C.VIDEO.test(item.Name))) {
    const remotePath = C.remoteMediaPath((settings.remoteDirectory || "/") + "/" + row.Path);
    if (remotePath) files.set(remotePath, row.Name);
  }
  const current = this.state.settings;
  if (this.remoteScan !== scan || this.disposed || !current.remoteEnabled ||
      current.remoteDirectory !== settings.remoteDirectory || C.remoteMediaStore(current) !== store) return;
  this.remoteMedia = { store, files };
  C.reconcileRemoteMedia(this.state.shows, store, files);
};
function remoteDanmakuNames(file, rows) {
  const filename = path.posix.basename(file);
  const stem = path.posix.basename(filename, path.posix.extname(filename));
  const names = new Set(rows.map((row) => row.Name));
  const candidates = [filename + ".anilink.xml"];
  const shared = rows.some(({ Name }) => Name !== filename && C.VIDEO.test(Name) &&
    path.posix.basename(Name, path.posix.extname(Name)).toLowerCase() === stem.toLowerCase());
  if (!shared) candidates.push(stem + ".xml");
  return candidates.filter((name) => names.has(name));
}
AniLink.prototype.cacheRemoteVideo = async function (file) {
  if (!file.remotePath) return;
  const settings = { ...this.state.settings };
  const store = C.remoteMediaStore(settings);
  if (file.remoteStore && file.remoteStore !== store) throw Error("视频绑定在另一远程媒体库");
  const key = crypto.createHash("sha256").update(store + "\n" + file.remotePath).digest("hex");
  file.path = path.join(this.app.vault.adapter.getBasePath(), this.manifest.dir, "media-cache", key, path.posix.basename(file.remotePath));
  await fs.mkdir(path.dirname(file.path), { recursive: true });
  const copy = async (source, target) => {
    const temporary = target + "." + crypto.randomUUID() + ".part";
    try {
      await this.remoteCommand(settings, ["copyto", this.remoteTarget(source), temporary]);
      await (this.mediaOperation ? this.mediaOperation("move", temporary, target) : fs.rename(temporary, target));
    } finally {
      await fs.unlink(temporary).catch(() => { /* Copy may have failed or output may have moved. */ });
    }
  };
  if (!await fs.access(file.path).then(() => true, () => false)) await copy(file.remotePath, file.path);
  const exactXml = file.path + ".anilink.xml";
  const legacyXml = file.path.replace(/\.[^.]+$/, ".xml");
  const directory = path.posix.dirname(file.remotePath);
  try {
    const target = await this.localDanmakuTarget(file);
    if (target === legacyXml && file.danmakuPath === legacyXml && file.danmakuMatchVersion === 3 &&
      await fs.access(legacyXml).then(() => true, () => false)) return;
    if (!await fs.access(exactXml).then(() => true, () => false)) {
      // Existing caches may contain a legacy XML fetched without checking other videos.
      await fs.unlink(legacyXml).catch((error) => { if (error.code !== "ENOENT") throw error; });
      const rows = JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(directory), "--files-only"]));
      const [name] = remoteDanmakuNames(file.remotePath, rows);
      if (!name) return;
      await copy(path.posix.join(directory, name), exactXml);
    }
    if (target === legacyXml) await fs.copyFile(exactXml, legacyXml);
  } catch (error) { C.record(this.state, "远程弹幕读取失败：" + error.message); }
};
AniLink.prototype.deleteRemoteMedia = async function (file) {
  const settings = { ...this.state.settings };
  if (file.remoteStore && file.remoteStore !== C.remoteMediaStore(settings)) throw Error("视频绑定在另一远程媒体库");
  const directory = path.posix.dirname(file.remotePath);
  const rows = JSON.parse(await this.remoteCommand(settings, ["lsjson", this.remoteTarget(directory), "--files-only"]));
  const companions = remoteDanmakuNames(file.remotePath, rows);
  await this.remoteCommand(settings, ["deletefile", this.remoteTarget(file.remotePath)]);
  for (const name of companions) {
    try { await this.remoteCommand(settings, ["deletefile", this.remoteTarget(path.posix.join(directory, name))]); }
    catch (error) { C.record(this.state, "远程视频已删除，弹幕清理失败：" + error.message); }
  }
};
AniLink.prototype.chooseRemoteDirectory = function (settings, input) {
  new Panel(this, "选择远程目录", (el, modal) => {
    let current = input.value || "/";
    const location = el.createEl("p");
    const listing = el.createDiv("al-results");
    const load = async () => {
      location.setText(current);
      listing.empty();
      const rows = await this.remoteDirectories(settings, current);
      for (const row of rows) button(listing, row.Name, () => this.run(async () => {
        current = path.posix.join(current, row.Name);
        await load();
      }));
    };
    const actions = el.createDiv("al-actions");
    button(actions, "上一级", () => this.run(async () => { current = path.posix.dirname(current); await load(); }));
    button(actions, "选择此目录", () => { input.value = current; input.dispatchEvent(new Event("input", { bubbles: true })); modal.close(); });
    this.run(load);
  }).open();
};
