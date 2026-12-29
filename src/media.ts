import { relative, isAbsolute, join, sep, dirname, parse } from "node:path";
import {
  readdir,
  rename,
  unlink,
  rmdir,
  lstat,
  realpath,
  link,
} from "node:fs/promises";
import type { Engine } from "./engine";
type Action = "entries" | "move" | "unlink" | "rmdir";
function inside(root: string, target: string) {
  const rel = relative(root, target);
  return isAbsolute(target) &&
    rel !== ".." &&
    !rel.startsWith(".." + sep) &&
    !isAbsolute(rel)
    ? rel
    : undefined;
}
async function assertNoAncestorSymlink(target: string) {
  let cursor = target;
  const root = parse(target).root;
  while (cursor && cursor !== root) {
    if (
      process.platform === "darwin" &&
      (cursor === "/var" || cursor === "/tmp" || cursor === "/etc")
    ) {
      break;
    }
    const info = await lstat(cursor);
    if (info.isSymbolicLink())
      throw Error("路径包含符号链接或目录联接，已拒绝操作");
    const next = dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
}
async function assertSafeExternalPath(target: string, expect: "file" | "dir") {
  if (!isAbsolute(target)) throw Error("外部媒体路径必须为绝对路径");
  if (parse(target).root === target) throw Error("禁止操作磁盘根目录");
  await assertNoAncestorSymlink(target);
  const info = await lstat(target);
  if (expect === "file" && !info.isFile()) throw Error("目标不是普通文件");
  if (expect === "dir" && !info.isDirectory()) throw Error("目标不是目录");
  const realParent = await realpath(dirname(target));
  const realTarget = await realpath(target);
  if (inside(realParent, realTarget) === undefined)
    throw Error("真实路径越界，已拒绝操作");
  return info;
}
export async function mediaOperation(
  engine: Engine | undefined,
  dir: string,
  action: Action,
  path: string,
  target?: string,
) {
  for (const base of ["media", "media-cache"]) {
    const root = join(dir, base);
    const relativePath = inside(root, path);
    if (relativePath === undefined) continue;
    if (action !== "entries" && !relativePath)
      throw Error("禁止修改媒体根目录");
    if (!engine) {
      if (action !== "entries") throw Error("原生引擎不可用，暂缓修改测试媒体");
      continue;
    }
    const dest = target ? inside(root, target) : undefined;
    if (action === "move" && !dest) throw Error("移动目标超出媒体目录");
    const info =
      action === "unlink" || action === "move"
        ? await lstat(path, { bigint: true })
        : undefined;
    if (info && !info.isFile()) throw Error("媒体文件类型已变化");
    const items = await engine.call("media", {
      action,
      path: relativePath,
      target: dest,
      cache: base === "media-cache",
      size: info ? Number(info.size) : undefined,
      stamp: info?.mtimeNs.toString(),
    });
    return items?.map((item) => ({
      name: item.name,
      isFile: () => !item.directory,
      isDirectory: () => item.directory,
    }));
  }
  // User-managed libraries outside the plugin directory enforce unified safety checks.
  switch (action) {
    case "entries":
      return readdir(path, { withFileTypes: true });
    case "unlink":
      await assertSafeExternalPath(path, "file");
      return unlink(path);
    case "rmdir": {
      await assertSafeExternalPath(path, "dir");
      const items = await readdir(path);
      if (items.length > 0)
        throw Object.assign(Error("仅回收空目录，目录非空已跳过"), {
          code: "ENOTEMPTY",
        });
      return rmdir(path);
    }
    case "move": {
      if (!target || !isAbsolute(target)) throw Error("缺少有效的移动目标");
      await assertSafeExternalPath(path, "file");
      await assertNoAncestorSymlink(dirname(target));
      try {
        await link(path, target);
        await unlink(path);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === "EEXIST") throw Error("目标文件已存在，拒绝覆盖");
        if (code !== "EXDEV") throw e;
      }
      try {
        await lstat(target);
        throw Error("目标文件已存在，拒绝覆盖");
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
      }
      return rename(path, target);
    }
  }
}
