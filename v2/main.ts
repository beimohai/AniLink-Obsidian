import { queue, progress, flush, sandbox, restore, review } from "./sync";
import {
  Plugin,
  ItemView,
  WorkspaceLeaf,
  FileSystemAdapter,
  Notice,
} from "obsidian";
import { join } from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { Engine } from "./engine";
import { Library, Show, mark, ingest, label, undo } from "./domain";
declare const ENGINE_HASH: string;
const VIEW = "anilink-lab-shelf";
class Lab extends Plugin {
  engine!: Engine;
  library!: Library;
  base!: string;
  private saves = Promise.resolve();
  async onload() {
    if (
      !(this.app.vault.adapter instanceof FileSystemAdapter) ||
      !this.manifest.dir
    )
      throw Error("需要桌面版");
    this.base = join(this.app.vault.adapter.getBasePath(), this.manifest.dir);
    this.library = (await this.loadData()) ?? { settings: {}, shows: [] };
    if (Object.keys(this.library.pending ?? {}).length) {
      await flush(this.library, sandbox(this.library));
      await this.save();
    }
    this.engine = new Engine(this.base, ENGINE_HASH);
    this.register(() => this.engine.close());
    let polling = false;
    this.registerInterval(
      window.setInterval(async () => {
        if (polling || !this.library.shows.some((s) => s.subscribed)) return;
        polling = true;
        try {
          const text = await readFile(
            join(this.base, "media", "feed.xml"),
            "utf8",
          );
          for (const show of this.library.shows.filter((s) => s.subscribed))
            await ingest(this.engine, show, text);
        } catch (error) {
          console.warn("AniLink lab RSS", error);
        } finally {
          polling = false;
        }
      }, 30000),
    );
    this.registerView(VIEW, (leaf) => new Shelf(leaf, this));
    const open = async () => {
      const ws = this.app.workspace;
      const leaf = ws.getLeavesOfType(VIEW)[0] ?? ws.getLeaf("tab");
      if (leaf.view.getViewType() !== VIEW)
        await leaf.setViewState({ type: VIEW, active: true });
      await ws.revealLeaf(leaf);
    };
    this.addCommand({ id: "open", name: "打开独立测试书架", callback: open });
    this.addRibbonIcon("flask-conical", "AniLink 2.0 测试书架", open);
  }
  private syncTail = Promise.resolve();
  async modify(show: Show, fn: () => void) {
    const before = progress(show);
    fn();
    queue(this.library, show, before);
    await this.save();
    this.syncTail = this.syncTail
      .catch(() => {})
      .then(async () => {
        await flush(this.library, sandbox(this.library));
        await this.save();
      });
    return this.syncTail;
  }
  save() {
    const snapshot = structuredClone(this.library);
    this.saves = this.saves.catch(() => {}).then(() => this.saveData(snapshot));
    return this.saves;
  }
}
class Shelf extends ItemView {
  selected?: Show;
  query = "";
  constructor(
    leaf: WorkspaceLeaf,
    private lab: Lab,
  ) {
    super(leaf);
  }
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return "AniLink 2.0 · 测试";
  }
  async onOpen() {
    this.render();
    this.registerInterval(
      window.setInterval(() => this.updateBindings?.(), 3000),
    );
  }
  updateBindings?: () => void;
  render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("anilab");
    const lab = this.lab,
      { shows, settings } = lab.library;
    const top = el.createDiv("anilab-top");
    top.createEl("h2", { text: "AniLink 2.0" });
    top.createSpan({
      text: "独立测试库 · " + shows.length + " 部 · 不连接真实账号或下载器",
    });
    const body = el.createDiv("anilab-body");
    const shelf = body.createDiv();
    const field = shelf.createEl("input", {
      type: "search",
      placeholder: "搜索测试番单",
    });
    field.value = this.query;
    const list = shelf.createDiv("anilab-list");
    const detail = body.createDiv("anilab-detail");
    const renderDetail = () => {
      detail.empty();
      const show = this.selected;
      const result = detail.createEl("pre", {
        text: "仅处理 anilink-lab/media 目录中的测试文件",
      });
      function action(
        parent: HTMLElement,
        label: string,
        fn: () => Promise<unknown>,
      ) {
        const btn = parent.createEl("button", { text: label });
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            result.textContent = JSON.stringify(await fn(), null, 2);
          } catch (e) {
            result.textContent = String(e);
            new Notice(String(e));
          } finally {
            btn.disabled = false;
          }
        };
      }
      const read = (name: string) =>
        readFile(join(lab.base, "media", name), "utf8");
      if (show) {
        detail.createEl("h3", { text: show.title });
        const bindings = detail.createDiv();
        let signature = "";
        let refreshing = false;
        const refreshBindings = async () => {
          if (refreshing) return;
          refreshing = true;
          try {
            const files = await lab.engine.call("list", {});
            if (!bindings.isConnected) return;
            const next = JSON.stringify(files);
            if (next === signature) return;
            signature = next;
            bindings.empty();
            for (const ep of show.episodes) {
              for (const f of files.filter((f) => f.episode === ep.id))
                bindings.createDiv({
                  text: "第 " + label(ep) + " 集 · " + f.path + " · 已校验",
                });
            }
          } finally {
            refreshing = false;
          }
        };
        this.updateBindings = () =>
          refreshBindings().catch((e) => {
            bindings.textContent = String(e);
          });
        this.updateBindings();
        const row = detail.createDiv("anilab-row");
        action(
          row,
          show.subscribed ? "取消测试订阅" : "订阅测试源",
          async () => {
            if (!show.subscribed && ![1, 3].includes(show.status))
              throw Error("请先设为想看或在看");
            show.subscribed = !show.subscribed;
            await lab.save();
            draw();
            renderDetail();
          },
        );
        action(row, "读取 feed.xml", async () =>
          ingest(lab.engine, show, await read("feed.xml")),
        );

        const status = row.createEl("select");
        for (const [n, label] of [
          "想看",
          "看过",
          "在看",
          "搁置",
          "弃番",
        ].entries()) {
          status.createEl("option", { text: label, value: String(n + 1) });
        }
        status.value = String(show.status);
        status.onchange = async () => {
          await lab.modify(show, () => {
            show.status = Number(status.value);
            if ([2, 4, 5].includes(show.status)) show.subscribed = false;
          });
          draw();
          renderDetail();
        };
        const main = show.episodes.filter((e) => e.type === 0);
        detail.createEl("h4", {
          text:
            "观看进度 · " +
            main.filter((e) => e.watched).length +
            " / " +
            show.total,
        });
        detail.createEl("small", {
          text: "点击未看集标记看到这里，再点已看集可撤销该集。",
        });
        const episodes = detail.createDiv("anilab-row");
        for (const ep of show.episodes.filter((e) => [0, 1].includes(e.type))) {
          const b = episodes.createEl("button", {
            text: label(ep),
          });
          if (ep.watched) b.addClass("mod-cta");
          b.onclick = async () => {
            await lab.modify(show, () =>
              ep.watched ? undo(show, ep) : mark(show, ep),
            );
            draw();
            renderDetail();
          };
        }
        detail.createEl("h4", { text: "评价 · 仅同步到测试副本" });
        const editor = detail.createDiv("anilab-row");
        const draft = review(show);
        const rate = editor.createEl("select");
        for (let n = 0; n <= 10; n++)
          rate.createEl("option", {
            text: n ? n + " 分" : "未评分",
            value: String(n),
          });
        rate.value = String(draft.rate);
        const privacy = editor.createEl("select");
        privacy.createEl("option", { text: "公开", value: "0" });
        privacy.createEl("option", { text: "私密", value: "1" });
        privacy.value = draft.private ? "1" : "0";
        const comment = detail.createEl("textarea", {
          placeholder: "测试短评",
        });
        comment.value = draft.comment;
        comment.maxLength = 380;
        const actions = detail.createDiv("anilab-row");
        action(actions, "保存评价", async () => {
          await lab.modify(show, () => {
            show.review = {
              rate: Number(rate.value),
              comment: comment.value,
              private: privacy.value === "1",
            };
          });
          return "已保存至测试副本";
        });
        action(actions, "读取测试副本", async () => {
          restore(lab.library, show);
          await lab.save();
          draw();
          renderDetail();
        });
      }
      detail.createEl("h3", { text: "本地引擎" });
      const tools = detail.createDiv("anilab-row");
      action(tools, "刷新索引", () => lab.engine.call("scan", {}));
      action(tools, "查看绑定", () => lab.engine.call("list", {}));
      action(tools, "校验 task.json", async () => {
        const task = JSON.parse(await read("task.json"));
        await lab.engine.call("scan", {});
        const done = await lab.engine.call("verifyTask", {
          torrent: task.torrent,
          paths: task.paths,
          jobs: task.jobs,
        });
        renderDetail();
        return done;
      });
      const adjust = detail.createDiv("anilab-row");
      adjust.createSpan({ text: "弹幕偏移（秒）" });
      const offset = adjust.createEl("input", { type: "number", value: "0" });
      offset.step = "0.01";
      const filters = adjust.createEl("input", {
        placeholder: "屏蔽词，用逗号分隔",
      });
      action(tools, "合并弹幕", async () => {
        const names = (await readdir(join(lab.base, "media"))).filter((s) =>
          /^danmaku(-[a-z0-9]+)?[.]xml$/i.test(s),
        );
        const sources = await Promise.all(
          names.map(async (name) => ({
            xml: await read(name),
            offset: Number(offset.value),
          })),
        );
        const rows = await lab.engine.call("merge", {
          sources,
          blocked: filters.value
            .split(/[,，]/)
            .map((x) => x.trim())
            .filter(Boolean),
        });
        return {
          来源: names.length,
          条数: rows.length,
          预览: rows.slice(0, 50),
        };
      });
      action(tools, "音频校准", async () => {
        const match = await lab.engine.call("align", {
          source: "source.wav",
          target: "target.wav",
          verify: false,
        });
        offset.value = String(match.offsetSeconds);
        return {
          偏移秒数: match.offsetSeconds,
          说明: "仅校准测试片段，未核验正片身份",
        };
      });
      detail.appendChild(result);
    };
    const draw = () => {
      const top = list.scrollTop;
      list.empty();
      for (const show of shows.filter((s) =>
        s.title.toLowerCase().includes(this.query.toLowerCase()),
      )) {
        const b = list.createEl("button");
        b.createSpan({ text: show.title });
        b.createEl("small", {
          text:
            show.status === 2 ? "看过" : show.subscribed ? "订阅中" : "未订阅",
        });
        if (this.selected === show) b.addClass("is-active");
        if (settings.cardDensity === "compact") b.addClass("compact");
        b.onclick = () => {
          this.selected = show;
          draw();
          renderDetail();
        };
      }
      list.scrollTop = top;
    };
    field.oninput = () => {
      this.query = field.value;
      draw();
    };
    this.selected ??= shows[0];
    draw();
    renderDetail();
  }
}
export = Lab;
