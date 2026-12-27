export function subjectUrl(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      return;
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
