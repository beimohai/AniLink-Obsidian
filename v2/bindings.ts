import {
  basename,
  join,
  relative,
  isAbsolute,
  normalize,
  sep,
} from "node:path";
import { stat, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import type { Binding } from "./engine";
type File = AniLinkData.MediaFile;
type Shelf = { episodes: Pick<AniLinkData.Episode, "id" | "files">[] }[];
const key = (file: Pick<File, "hash" | "index">) =>
  file.hash.toLowerCase() + ":" + file.index;
function pathKey(path: string) {
  const value = normalize(path);
  return process.platform === "win32" ? value.toLowerCase() : value;
}
function outside(root: string, path: string) {
  const rel = relative(root, path);
  return !rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
}
export function bindingState(shows: Shelf) {
  return JSON.stringify(
    shows.map((show) =>
      show.episodes.map((ep) => [
        ep.id,
        ep.files.map((f) => [
          f.hash,
          f.index,
          f.path,
          f.labVerified,
          f.localExists,
          f.localOnly,
          f.localIdentity,
          f.episodeId,
        ]),
      ]),
    ),
  );
}

export async function readBindings(
  root: string,
  rows: Binding[],
  identity: (info: Stats) => string,
) {
  const valid: File[] = [];
  let retry = false;
  if (!rows.length) return { valid, retry };
  const base = await realpath(root);
  const inspect = async (row: Binding): Promise<File | undefined> => {
    const path = join(root, row.path);
    if (isAbsolute(row.path) || outside(root, path)) return;
    try {
      if (outside(base, await realpath(path))) return;
      const info = await stat(path);
      const exact = await stat(path, { bigint: true });
      if (
        !info.isFile() ||
        info.size !== row.size ||
        exact.size !== BigInt(row.size) ||
        exact.mtimeNs.toString() !== row.stamp
      ) {
        retry = true;
        return;
      }
      return {
        hash: row.hash,
        index: row.index,
        path,
        name: basename(path),
        size: row.size,
        progress: 1,
        localExists: true,
        episodeId: row.episode,
        labVerified: true,
        localOnly: true,
        localIdentity: identity(info),
      };
    } catch {
      retry = true;
      return;
    }
  };
  for (let i = 0; i < rows.length; i += 8) {
    for (const file of await Promise.all(rows.slice(i, i + 8).map(inspect)))
      if (file) valid.push(file);
  }
  return { valid, retry };
}

// Read manual assignments after filesystem awaits, then commit synchronously.
export function mergeBindings(shows: Shelf, files: File[]) {
  const occupied = new Set<string>(),
    paths = new Set<string>();
  const episodes = shows.flatMap((s) => s.episodes);
  for (const ep of episodes)
    for (const f of ep.files) {
      if (f.labVerified) continue;
      if (f.hash) occupied.add(key(f));
      if (f.path) paths.add(pathKey(f.path));
    }
  const groups = new Map<number, Map<string, File>>();
  for (const file of files) {
    const id = file.episodeId;
    if (!id || occupied.has(key(file)) || paths.has(pathKey(file.path)))
      continue;
    const group = groups.get(id) ?? new Map<string, File>();
    group.set(key(file), file);
    groups.set(id, group);
    occupied.add(key(file));
    paths.add(pathKey(file.path));
  }
  let changed = false;
  for (const ep of episodes) {
    const group = groups.get(ep.id);
    const kept = ep.files.filter((old) => {
      if (!old.labVerified) return true;
      const file = group?.get(key(old));
      if (!file) return false;
      group?.delete(key(old));
      if (Object.entries(file).some(([k, v]) => old[k] !== v)) {
        Object.assign(old, file);
        changed = true;
      }
      return true;
    });
    if (kept.length !== ep.files.length || group?.size) {
      ep.files = group ? [...kept, ...group.values()] : kept;
      changed = true;
    }
  }
  return changed;
}
