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

Dashboard.prototype.renderFullDetail = function (el, s) {
  this.renderBaseDetail(el, s);
  if (this.tab !== "episodes") return;
  const p = this.p,
    body = el.querySelector(".al-tab-body");
  body.empty();
  const selected = detailGrid.call(this, body, s, p);
  if (!selected) {
    body.createEl("p", {
      text: s.metadataError
        ? "分集读取失败，将自动重试"
        : "分集尚未公布，稍后自动更新",
    });
    return;
  }
  const e = selected,
    focus = body.createDiv("al-episode-focus");
  focus.createEl("h3", {
    text: `${e.type === 0 ? "第 " + (e.ep || e.sort) + " 集" : "特别篇 " + e.sort} · ${e.title || "标题未公布"}`,
  });
  focus.createEl("p", {
    text: [C.formatDate(e.airdate, p.state.settings.dateFormat), e.watched ? "已看" : "未看"].filter(Boolean).join(" · "),
    cls: "al-muted",
  });
  const actions = focus.createDiv("al-actions"),
    files = (e.files || []).filter(
      (f) => f.progress === 1 && f.localExists !== false,
    ),
    airState = C.episodeAirState(e.airdate, C.japanBroadcastDate()),
      future = airState === "future";
  if (!e.watched && !Platform.isMobile && !files.length && e.files?.some(f => f.localExists === false)) {
    button(actions, "重新检查文件", () => p.run(async () => {
      await p.scanLocalVideos([s]);
      await p.persist();
      p.redraw();
      new Notice(e.files.some(f => f.localExists && f.progress === 1) ? "已恢复绑定" : "未找到相同文件，请检查目录或手动绑定");
    }));
  }
  if (files.length)
    button(actions, "播放", () => p.pickFile(s, e, files), "mod-cta");
  else if (!future)
    button(
      actions,
      "下载本集",
      () => p.run(() => p.downloadEpisode(s, e)),
      "mod-cta",
    );
  const mark = button(
    actions,
    e.watched ? "已看到这里" : "看到这里",
    () => {
      mark.disabled = true;
      mark.textContent = "标记中…";
      p.run(() => p.markThrough(s, e)).finally(() => {
        if (mark.isConnected) { mark.disabled = !!e.watched; mark.textContent = e.watched ? "已看到这里" : "看到这里"; }
      });
    },
  );
  mark.disabled =
    !!future ||
    e.watched;
  if (e.watched)
    button(actions, "设为未看", () => p.run(() => p.markWatched(s, e, false)));
  if (files.length) {
    button(actions, "打开文件位置", () =>
      shell.showItemInFolder(files[0].path),
    );
    button(actions, "删除文件", () => p.deleteEpisodeFiles(s, e));
  }
  if (!e.watched && !e.files?.some(f => f.localExists !== false) && airState !== "future" &&
      (p.state.settings.remoteEnabled || (Platform.isDesktop && s.unmatched?.length)))
    button(actions, "绑定未识别文件", () => p.mappingModal(s));
};
// Use stable subject IDs, not titles, for card metadata (different seasons can share titles).
Dashboard.prototype.bindDashboardActions = function () {
  const refreshButton = [...this.contentEl.querySelectorAll("button")].find(
    (b) => b.textContent === "刷新",
  );
  if (refreshButton)
    refreshButton.onclick = () =>
      this.p.background("下载刷新", () => this.p.refresh(true));
  const syncButton = [...this.contentEl.querySelectorAll("button")].find(
    (b) => b.textContent === "同步 Bangumi",
  );
  if (syncButton) {
    syncButton.onclick = () =>
      this.p.background("Bangumi 同步", () => this.p.syncBangumi());
    syncButton.textContent = this.p.accountPromise ? "同步中…" : "同步 Bangumi";
    syncButton.disabled = !!this.p.accountPromise;
  }
};
