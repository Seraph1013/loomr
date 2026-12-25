import { CONTROL, SPACE, TYPE } from "./core/design.js";
import { Input, InputState } from "gpui-base";
import { div, h_flex } from "./ui.js";
import { checking, notify, shared } from "herdr";
import { LEAD } from "./core/herd.js";
import { renameLead, leadById } from "./leads.js";
import { takeLeadRename, KEY_LEAD_RENAME } from "./menu.js";
import { onWindows } from "./desk.js";
import { keepKeys } from "./keys.js";
import { tr } from "./core/i18n.js";

const CONTEXT = "LoomrLeadName", CLOSE = "loomr_lead_name_close";
const SETTLE_MS = 500;
const NAME_KEYS = [{ keystroke: "escape", action: CLOSE, context: `${CONTEXT} > Input` }];

export class LeadNames {
  constructor(cx) {
    this.id = null;
    this.was = "";
    this.hint = "";
    this.error = null;
    this.at = 0;
    this.input = InputState.new({});
    keepKeys(cx, NAME_KEYS);
    this.input.on("change", (_e, cx) => cx?.notify?.());
    this.input.on("submit", (_e, cx) => this.end(true, cx));
    this.input.on("blur", (_e, cx) => { if (this.id && Date.now() - this.at < SETTLE_MS) this.input.focus(); else this.end(true, cx); });
    if (!checking()) cx?.timer?.every?.(onWindows() ? 1000 : 150, (cx) => this.ask(cx));
  }

  hear(cx) { if (onWindows() && shared(KEY_LEAD_RENAME)?.at) cx?.timer?.after?.(0, (cx) => this.ask(cx)); }

  ask(cx) {
    const id = takeLeadRename(), lead = id ? leadById(id) : null;
    if (lead) this.open(id, lead, cx);
  }

  open(id, { name = "", engine = null } = {}, cx, text = name, error = null) {
    Object.assign(this, { id, was: name, engine, hint: engine ? tr("Default ({0})", engine) : tr("Default"), error, at: Date.now() });
    this.input.set_value(text);
    this.input.focus();
    try { this.input.set_selected_range({ start: 0, end: text.length }); } catch { }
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
    notify({ title: tr("Lead name not saved"), body: why, level: "info", timeout: 4000 });
    if (!this.id) this.open(id, { name: was, engine }, cx, name, why);
  }

  field(t) {
    return h_flex().id("side-lead-name").key_context(CONTEXT).on_action(CLOSE, (_e, cx) => this.end(false, cx))
      .flex_1().min_w(0).gap(SPACE.s2).items_center().when(Boolean(this.error), (el) => el.tooltip(this.error))
      .child(div().flex_none().text_size(TYPE.meta.size).font_weight(600).text_color(t.accent).child(LEAD))
      .child(h_flex().relative().flex_1().min_w(0).h(CONTROL.s).items_center().border_b(1).border_color(this.error ? t.accent : t.border)
        .child(Input.new(this.input).w_full().h_full().text_size(TYPE.ui.size).text_color(t.foreground))
        .when(!this.input.value(), (el) => el.child(div().id("side-lead-hint").absolute().left(0).text_size(TYPE.ui.size).text_color(t.dim).child(this.hint))));
  }
}
