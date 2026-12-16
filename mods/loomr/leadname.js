// A Lead's name, written in its sidebar row: a double click on the row, or "Rename Lead…" in its menu. Enter or leaving the
// field saves, Esc does not, an empty one brings the default back. The same field and rules as the web rail's (herd.jsx).
import { div } from "gpui-kit";
import { h_flex, Input, InputState } from "gpui-base";
import { checking, notify } from "herdr";
import { LEAD } from "./pure.js";
import { uiFont } from "./fonts.js";
import { renameLead, leadById } from "./loomr.js";
import { takeLeadRename } from "./menu.js";

const CONTEXT = "LoomrLeadName", CLOSE = "loomr_lead_name_close";
const SETTLE_MS = 500;   // the click that opened the field also showed its tab, whose composer may take the keyboard once
let bound = false;
function bindClose(cx) {
  if (bound || typeof cx?.bind_keys !== "function") return;
  try { cx.bind_keys([{ keystroke: "escape", action: CLOSE, context: `${CONTEXT} > Input` }]); bound = true; }
  catch { /* no Esc: leaving the field unchanged saves nothing */ }
}

export class LeadNames {
  constructor(cx) {
    this.id = null;      // the terminal whose name is being written
    this.was = "";       // its name before
    this.hint = "";
    this.error = null;
    this.at = 0;
    this.input = InputState.new({});
    bindClose(cx);
    this.input.on("change", (_e, cx) => cx?.notify?.());
    this.input.on("submit", (_e, cx) => this.end(true, cx));
    this.input.on("blur", (_e, cx) => { if (this.id && Date.now() - this.at < SETTLE_MS) this.input.focus(); else this.end(true, cx); });
    if (!checking()) cx?.timer?.every?.(150, (cx) => this.ask(cx));
  }

  // The menu's ask (menu.js): the popup is another copy of the mod.
  ask(cx) {
    const id = takeLeadRename(), lead = id ? leadById(id) : null;
    if (lead) this.open(id, lead, cx);
  }

  open(id, { name = "", engine = null } = {}, cx, text = name, error = null) {
    Object.assign(this, { id, was: name, engine, hint: engine ? `默认 (${engine})` : "默认", error, at: Date.now() });
    this.input.set_value(text);
    this.input.focus();
    try { this.input.set_selected_range({ start: 0, end: text.length }); } catch { /* the cursor stays */ }
    cx?.notify?.();
  }

  async end(save, cx) {
    if (!this.id) return;
    const { id, was, engine } = this, name = this.input.value().replace(/\s+/g, " ").trim();
    this.id = null;
    this.input.blur?.();
    cx?.notify?.();
    if (!save || name === was) return;
    const why = await renameLead(id, name);
    if (!why) return;
    notify({ title: "未能保存 Lead 名称", body: why, level: "info", timeout: 4000 });
    if (!this.id) this.open(id, { name: was, engine }, cx, name, why);
  }

  // The row's text while it is written: the badge, then the name on a hairline, no box.
  field(t) {
    return h_flex().id("side-lead-name").key_context(CONTEXT).on_action(CLOSE, (_e, cx) => this.end(false, cx))
      .flex_1().min_w(0).gap(6).items_center().when(Boolean(this.error), (el) => el.tooltip(this.error))
      .child(div().flex_none().text_size(10.5).font_weight(600).text_color(t.accent).child(LEAD))
      .child(h_flex().relative().flex_1().min_w(0).h(22).items_center().border_b(1).border_color(this.error ? t.accent : t.border)
        .child(Input.new(this.input).w_full().h_full().text_size(13).font_family(uiFont()).text_color(t.foreground))
        .when(!this.input.value(), (el) => el.child(div().id("side-lead-hint").absolute().left(0).text_size(13).text_color(t.dim).child(this.hint))));
  }
}
