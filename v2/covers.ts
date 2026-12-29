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

interface CoverHost {
  coverImageCache?: Map<string, Promise<string>>;
  coverImageCleanupRegistered?: boolean;
  disposed?: boolean;
  register(cleanup: () => void): void;
}
declare const Platform: { isDesktop: boolean };
declare const desktop: {
  remote: { session: { fromPartition(key: string): { fetch: typeof fetch } } };
};
declare const requestUrl: typeof import("obsidian").requestUrl;
export function loadShelfCover(
  this: CoverHost,
  address: string,
): Promise<string> {
  const url = new URL(address);
  if (
    url.protocol !== "https:" ||
    ![
      "assets.fankuhub.cn",
      "img.fankuhub.com",
      "lain.bgm.tv",
      "lain.bgm.lat",
      "lain.bangumi.lat",
    ].includes(url.hostname)
  )
    return Promise.reject(Error("不支持的封面地址"));
  const cache = (this.coverImageCache ||= new Map<string, Promise<string>>());
  if (cache.has(url.href)) {
    const hit = cache.get(url.href)!;
    cache.delete(url.href);
    cache.set(url.href, hit);
    return hit;
  }
  if (!this.coverImageCleanupRegistered) {
    this.coverImageCleanupRegistered = true;
    this.register(() => {
      for (const result of cache.values())
        result.then(
          (cached) => URL.revokeObjectURL(cached),
          () => {},
        );
      cache.clear();
    });
  }
  const request = (async () => {
    let expired = false;
    let timer: number | undefined;
    const fetchImage = async () => {
      const read = async () => {
        if (Platform.isDesktop) {
          const response = await desktop.remote.session
            .fromPartition("persist:anilink-images")
            .fetch(url.href, {
              headers: {
                Referer: url.hostname.includes("fanku")
                  ? "https://fankuhub.com/"
                  : "https://bgm.tv/",
              },
            });
          return {
            status: response.status,
            type: response.headers.get("content-type") || "",
            body: () => response.arrayBuffer(),
          };
        }
        const response = await requestUrl({ url: url.href, throw: false });
        return {
          status: response.status,
          type:
            response.headers["content-type"] ||
            response.headers["Content-Type"] ||
            "",
          body: () => response.arrayBuffer,
        };
      };
      const { status, type, body } = await read();
      if (status !== 200 || !/^image\//i.test(type || ""))
        throw Error("封面响应无效 HTTP " + status);
      const bytes = await body();
      if (bytes.byteLength > 8 * 1024 * 1024 || !bytes.byteLength)
        throw Error("封面大小无效");
      if (this.disposed || expired) throw Error("插件已退出");
      return URL.createObjectURL(new Blob([bytes], { type }));
    };
    try {
      return await Promise.race([
        fetchImage(),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => {
            expired = true;
            reject(Error("封面读取超时"));
          }, 12000);
        }),
      ]);
    } finally {
      window.clearTimeout(timer);
    }
  })().catch((error) => {
    if (cache.get(url.href) === request) cache.delete(url.href);
    throw error;
  });
  cache.set(url.href, request);
  if (cache.size > 64) {
    const oldest = cache.keys().next().value!;
    cache.get(oldest)!.then(
      (cached) => URL.revokeObjectURL(cached),
      () => {},
    );
    cache.delete(oldest);
  }
  return request;
}
