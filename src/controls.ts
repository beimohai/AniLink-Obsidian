declare const Setting: typeof import("obsidian").Setting;
export function seasonUrl(now = new Date()) {
  const month = 1 + 3 * Math.floor(now.getMonth() / 3);
  return (
    "https://yuc.wiki/" +
    now.getFullYear() +
    String(month).padStart(2, "0") +
    "/"
  );
}
export function settingsControls(
  el: HTMLElement,
  s: Record<string, unknown>,
  save: (key: string, value: string | boolean | number) => Promise<void>,
  run: (fn: () => Promise<void>) => void,
) {
  const choice = (
    name: string,
    key: string,
    values: Record<string, string>,
    fallback: string,
    description = "",
  ) =>
    new Setting(el)
      .setName(name)
      .setDesc(description)
      .addDropdown((c) =>
        c
          .addOptions(values)
          .setValue(String(s[key] ?? fallback))
          .onChange((value) => {
            if (Object.hasOwn(values, value)) run(() => save(key, value));
          }),
      );
  const toggle = (
    name: string,
    key: string,
    fallback: boolean,
    description = "",
    changed: (value: boolean) => void = () => {},
  ) => {
    const row = new Setting(el).setName(name).setDesc(description);
    let input: HTMLElement;
    row.addToggle((c) => {
      input = c.toggleEl;
      c.setValue(typeof s[key] === "boolean" ? s[key] : fallback).onChange(
        (value) => {
          changed(value);
          run(() => save(key, value));
        },
      );
    });
    return { row, input: () => input };
  };
  const text = (
    name: string,
    key: string,
    description = "",
    password = false,
  ) => {
    const row = new Setting(el).setName(name).setDesc(description);
    let input: HTMLInputElement;
    row.addText((control) => {
      input = control.inputEl;
      control.setValue(String(s[key] ?? ""));
      input.type = password ? "password" : "text";
      input.addEventListener("blur", () => {
        if (!input.validity.valid) input.reportValidity();
      });
      control.onChange((value) => {
        const raw = password ? value : value.trim();
        const error = validateSetting(key, raw) || "";
        input.setCustomValidity(error);
        if (!error) {
          const normalized =
            key === "idleMinutes" ? (raw === "" ? 0 : Number(raw)) : raw;
          run(() => save(key, normalized));
        }
      });
    });
    if (password) row.settingEl.addClass("al-password-setting");
    if (password)
      row.addExtraButton((control) => {
        const refresh = () =>
          control.setIcon(input.type === "password" ? "eye-off" : "eye");
        refresh();
        control.setTooltip("显示或隐藏密码").onClick(() => {
          input.type = input.type === "password" ? "text" : "password";
          refresh();
        });
      });
    return { row, input: () => input! };
  };
  return { choice, toggle, text };
}

type DetailView = {
  renderingSections: boolean;
  renderWatchSection(el: HTMLElement, show: AniLinkData.Show): void;
  alignWorkspace?(): void;
  fitInformation?(): void;
};
export function renderSections(
  view: DetailView,
  el: HTMLElement,
  show: AniLinkData.Show,
) {
  const body = el.querySelector<HTMLElement>(".al-flat-workspace");
  const preview = body?.querySelector<HTMLElement>(".al-section-trend");
  const head = el.querySelector(".al-detail-head");
  if (!body || !preview || !head) return false;
  const temp = el.ownerDocument.createElement("div");
  view.renderingSections = true;
  try {
    view.renderWatchSection(temp, show);
  } finally {
    view.renderingSections = false;
  }
  const updated = temp.querySelector(".al-detail-head");
  const sections = temp.querySelector(".al-flat-workspace");
  if (!updated || !sections) return false;
  head.replaceWith(updated);
  for (const c of Array.from(body.children)) if (c !== preview) c.remove();
  for (const c of Array.from(sections.children))
    if (!c.classList.contains("al-section-trend"))
      body.insertBefore(c, preview);
  view.alignWorkspace?.();
  view.fitInformation?.();
  return true;
}
export function validateSetting(key: string, value: string) {
  if (
    [
      "rssRefreshMinutes",
      "bgmSyncMinutes",
      "idleMinutes",
      "wakeMinutes",
    ].includes(key)
  ) {
    if (
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(+value) ||
      (+value === 0 && ["rssRefreshMinutes", "wakeMinutes"].includes(key))
    )
      return ["rssRefreshMinutes", "wakeMinutes"].includes(key)
        ? "请输入正整数分钟"
        : "请输入非负整数分钟";
  }
  if (
    ["qbUrl", "aniUrl", "abUrl", "playerUrl", "networkPlayerUrl"].includes(
      key,
    ) &&
    value
  ) {
    try {
      const url = new URL(value);
      if (
        !/^https?:$/.test(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw Error();
    } catch {
      return "请输入 HTTP 或 HTTPS 地址，账号和密码请单独填写";
    }
  }
  return "";
}
export function searchPage(
  keyword: string,
  offset: number,
  sort: string,
  mirror: boolean,
) {
  const id = keyword.match(
    /^(?:https?:\/\/(?:bgm\.tv|bangumi\.tv|chii\.in|bangumi\.lat|bgm\.lat)\/subject\/)?(\d+)\/?(?:[?#].*)?$/i,
  )?.[1];
  return {
    id,
    key: JSON.stringify([
      "search",
      id || keyword,
      id ? 0 : offset,
      id ? "" : sort,
      mirror,
    ]),
  };
}
