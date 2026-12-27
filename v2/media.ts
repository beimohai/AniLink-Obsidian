import { relative, isAbsolute, join, sep } from "node:path";
import { readdir, rename, unlink, rmdir, stat } from "node:fs/promises";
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
    if (!engine || relativePath === undefined) continue;
    const dest = target ? inside(root, target) : undefined;
    if (action === "move" && !dest) throw Error("移动目标超出媒体目录");
    const info =
      action === "unlink" || action === "move"
        ? await stat(path, { bigint: true })
        : undefined;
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
  // User-managed libraries outside the lab remain under the original file adapter.
  switch (action) {
    case "entries":
      return readdir(path, { withFileTypes: true });
    case "unlink":
      return unlink(path);
    case "rmdir":
      return rmdir(path);
    case "move":
      if (!target) throw Error("缺少移动目标");
      return rename(path, target);
  }
}
