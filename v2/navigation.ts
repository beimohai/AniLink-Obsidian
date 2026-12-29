export function subjectUrl(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      return;
    if (settingsPage(url)) return url;
    if (
      url.hostname === "yuc.wiki" &&
      /^\/\d{4}(01|04|07|10)\/$/.test(url.pathname)
    )
      return url;
    if (
      url.hostname === "fankuhub.com"
        ? /^\/anime(?:\/[\w-]+)?\/?$/.test(url.pathname)
        : ["bgm.tv", "bgm.lat", "netaba.re"].includes(url.hostname) &&
          /^\/subject\/\d+\/?$/.test(url.pathname)
    )
      return url;
    return undefined;
  } catch {
    return;
  }
}
export function retryUrl(value: string) {
  const url = subjectUrl(value);
  if (!url) throw Error("无效的番剧链接");
  if (url.hostname === "bgm.lat") url.hostname = "bgm.tv";
  return url.href;
}

export function settingsPage(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    return;
  if (
    url.hostname === "space.bilibili.com" &&
    /^\/[1-9]\d*\/?$/.test(url.pathname)
  )
    return "哔哩哔哩 · UP 主主页";
  if (url.hostname === "next.bgm.tv" && url.pathname === "/demo/access-token")
    return "Bangumi · 获取 Token";
  if (
    url.hostname === "www.python.org" &&
    /^\/downloads\/(windows\/)?$/.test(url.pathname)
  )
    return "Python 下载";
  if (url.hostname === "ffmpeg.org" && url.pathname === "/download.html")
    return "FFmpeg 下载";
  return undefined;
}
