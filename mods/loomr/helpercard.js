// Terminals on another machine (`m/t7`, Rust sidecar only): the chat runs the Flockbook helper on
// that machine. Putting a program on another machine, or taking it off, needs a press: a card says
// which machine, where, how big and its checksum. Nothing here runs on a timer.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { KEY_REMOVE } from "./state.js";
import { uiFont } from "./fonts.js";
import * as sidecar from "./sidecar.js";
import { sidecarText } from "./cli-text.js";

const REMOTE = new Set(["remote_helper_missing", "remote_helper_outdated", "remote_helper_unsupported", "remote_failed", "bad_terminal"]);
export const isRemoteProblem = (err) => REMOTE.has(err?.code);
export const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

export class HelperUI {
  constructor() {
    this.state = new Map();   // machine → { step: "busy" | "failed" | "cancelled", message }
    this.removing = null;     // { machine, step: "busy" | "failed" | "done", message }
    this.asked = null;        // the KEY_REMOVE value last drawn
  }

  // KEY_REMOVE is set by the tab menu (another copy of this mod). True when the view must redraw.
  changed() {
    const m = shared(KEY_REMOVE) ?? null;
    if (m === this.asked) return false;
    this.asked = m;
    if (m) this.removing = null;
    return true;
  }

  button(t, id, label, kind, action) {
    const primary = kind === "primary", danger = kind === "danger";
    return div().id(id).h(30).px(14).flex().items_center().rounded(8).text_size(13)
      .bg(primary || danger ? t.accent : t.chrome).text_color(primary || danger ? t.background : t.foreground)
      .border(1).border_color(primary || danger ? t.accent : t.border)
      .hover((s) => s.opacity(0.9)).on_click((_e, cx) => action(cx))
      .child(label);
  }

  box(t) { return v_flex().w_full().max_w(620).p(16).gap(10).rounded(14).bg(t.raised).font_family(uiFont()); }

  // The words (and the install card) for a remote error. `refresh(cx)` polls the chat again.
  problem(t, err, at, refresh) {
    const machine = err.install?.machine ?? at ?? "那台机器";
    const small = (text) => div().max_w(560).text_size(11.5).text_color(t.dim).child(text || "");
    const wrap = (...kids) => v_flex().size_full().items_center().justify_center().gap(8).px(32).font_family(uiFont()).children(kids.filter(Boolean));
    const say = (text) => div().text_size(13.5).text_color(t.foreground).child(text);
    switch (err.code) {
      case "remote_helper_unsupported": return wrap(say(`Flockbook 辅助程序暂时无法在 ${machine} 上运行（仅支持 Linux 和 macOS）。`), small(sidecarText(err)));
      case "remote_failed": return wrap(say("另一台机器没有响应，正在重试。"), small(sidecarText(err)));
      case "bad_terminal": return wrap(say("Flockbook 无法识别这个终端地址。"), small(sidecarText(err)));
    }
    const other = err.code === "remote_helper_outdated" ? err.remote?.sidecar : null;
    const why = other ? `位于 ${machine} 的辅助程序是另一个版本（${other}）。` : `${machine} 上还没有 Flockbook 辅助程序，因此对话无法读取它的 agent。`;
    if (!err.install) return wrap(say(why), say("这个 Flockbook 没有适配那台机器的辅助程序。请安装包含该辅助程序的 Flockbook 版本。"), small(sidecarText(err)));
    const i = err.install, s = this.state.get(i.machine);
    if (s?.step === "cancelled") return wrap(say(why), small("未安装。此机器的对话保持关闭。"),
      this.button(t, "helper-again", "安装…", "plain", (cx) => { this.state.delete(i.machine); cx.notify(); }));
    const row = (k, v) => h_flex().gap(10).items_start().text_size(12)
      .child(div().w(76).flex_none().text_color(t.muted).child(k))
      .child(div().flex_1().min_w(0).text_color(t.foreground).child(v));
    const card = this.box(t).id("helper-card")
      .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child(`要在 ${i.machine} 上安装 Flockbook 辅助程序吗？`))
      .child(div().text_size(12).text_color(t.muted).child(other ? `${why} 这会把当前 Flockbook 的版本放到它旁边。` : why))
      .when(i.source === "dev", (el) => el.child(div().id("helper-dev").px(8).py(4).rounded(6).bg(t.selected).text_color(t.foreground)
        .text_size(12).font_semibold().child("开发源（FLOCKBOOK_REMOTE_HELPERS），不是发布文件")))
      .child(row("机器", i.machine))
      .child(row("路径", i.path))
      .child(row("大小", mb(i.bytes)))
      .child(row("平台", i.target))
      .child(row("SHA-256", i.sha256));
    if (s?.step === "busy") card.child(div().text_size(12).text_color(t.muted).child(`正在 ${i.machine} 上安装…`));
    else {
      if (s?.step === "failed") card.child(div().id("helper-note").text_size(12).text_color(t.foreground).child(`未安装任何内容。${s.message}`));
      card.child(h_flex().gap(8).justify_end()
        .child(this.button(t, "helper-cancel", "取消", "plain", (cx) => { this.state.set(i.machine, { step: "cancelled" }); cx.notify(); }))
        .child(this.button(t, "helper-install", "安装", "primary", (cx) => this.install(cx, i, refresh))));
    }
    return wrap(card);
  }

  install(cx, i, refresh) {
    this.state.set(i.machine, { step: "busy" }); cx.notify();
    return cx.spawn(async (cx) => {
      const r = await sidecar.installHelper(i.machine, i.sha256);
      const done = r.lines.find((l) => l.type === "installed");
      if (r.error || !done) this.state.set(i.machine, { step: "failed", message: r.error ? sidecarText(r.error) : "辅助程序没有确认已安装。" });
      else { this.state.delete(i.machine); await refresh(cx); }
      cx.notify();
    });
  }

  // The remove card, when the tab menu asked for it; else null.
  removeCard(t, refresh) {
    const m = this.asked;
    const r = this.removing;
    if (!m && !r) return null;
    const card = this.box(t).id("helper-remove-card");
    if (r?.step === "done") return card.child(div().text_size(12.5).text_color(t.foreground).child(`已从 ${r.machine} 移除 Flockbook 辅助程序。`))
      .child(h_flex().justify_end().child(this.button(t, "helper-ok", "好的", "plain", (cx) => { this.removing = null; cx.notify(); })));
    const machine = m ?? r.machine;
    card.child(div().text_size(13.5).font_semibold().text_color(t.foreground).child(`要从 ${machine} 移除 Flockbook 辅助程序吗？`))
      .child(div().text_size(12).text_color(t.muted).child(`这会删除 ${machine} 上的 ~/.local/share/flockbook/helper。在重新安装前，它的 agent 对话将保持关闭。`));
    if (r?.step === "busy") return card.child(div().text_size(12).text_color(t.muted).child(`正在从 ${machine} 移除…`));
    if (r?.step === "failed") card.child(div().text_size(12).text_color(t.foreground).child(r.message));
    return card.child(h_flex().gap(8).justify_end()
      .child(this.button(t, "helper-keep", "保留", "plain", (cx) => { this.removing = null; setShared(KEY_REMOVE, null); this.asked = null; cx.notify(); }))
      .child(this.button(t, "helper-remove", "移除", "danger", (cx) => this.remove(cx, machine, refresh))));
  }

  remove(cx, machine, refresh) {
    this.removing = { machine, step: "busy" }; cx.notify();
    return cx.spawn(async (cx) => {
      const r = await sidecar.removeHelper(machine);
      setShared(KEY_REMOVE, null); this.asked = null;
      this.removing = r.error ? { machine, step: "failed", message: sidecarText(r.error) } : { machine, step: "done" };
      await refresh(cx);
      cx.notify();
    });
  }
}
