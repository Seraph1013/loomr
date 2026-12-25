import { RADIUS, SPACE, TYPE } from "./core/design.js";
import { div, h_flex, v_flex } from "./ui.js";
import { custom } from "./custom.js";
import { revealTerminal } from "./terminal.js";
import { openNewLead } from "./buttons.js";
import { closeTab } from "./state.js";
import { dropStart } from "./starts.js";
import { spaces } from "herdr";
import { GATE_TITLE, GATE_SAY } from "./core/gate.js";
import { ENGINE_NAMES } from "./core/models.js";
import { tr } from "./core/i18n.js";

export const engineName = (a) => ENGINE_NAMES[a] ?? a ?? tr("Agent");
const button = (t, id, label, primary, fn) => div().id(id).h(30).px(14).flex().items_center().rounded(RADIUS.m).text_size(TYPE.ui.size).bg(primary ? t.accent : t.chrome).text_color(primary ? t.background : t.foreground)
  .border(1).border_color(primary ? t.accent : t.border).hover((s) => s.opacity(0.9)).on_click((_e, cx) => fn(cx)).child(label);
const box = (t, id) => v_flex().id(id).w_full().max_w(640).p(18).gap(SPACE.s3).rounded(14).bg(t.raised);
const head = (t, text) => h_flex().gap(9).items_start().child(div().size(8).mt(6).flex_none().rounded_full().bg(t.blocked)).child(div().flex_1().min_w(0).whitespace_normal().text_size(14.5).font_semibold().text_color(t.foreground).child(text));
const say = (t, text) => div().w_full().whitespace_normal().text_size(TYPE.ui.size).text_color(t.muted).child(text);

export function gateCard(t, gate, address, id = "gate-card") {
  return box(t, id).child(head(t, tr(GATE_TITLE[gate.kind], engineName(gate.agent)))).child(say(t, tr(GATE_SAY[gate.kind])))
    .child(h_flex().child(button(t, `${id}-open`, tr("Open terminal"), true, () => revealTerminal(address))));
}

export function failCard(t, s, tab) {
  return box(t, "start-failed").child(head(t, tr(s.up ? "The Lead stopped" : "The Lead did not start"))).child(say(t, s.failed.code === null ? tr("{0} is no longer running in this terminal.", engineName(s.agent)) : tr("{0} ended with exit code {1}.", engineName(s.agent), s.failed.code)))
    .when(Boolean(s.failed.said), (el) => el.child(div().text_size(TYPE.meta.size).text_color(t.muted).child(tr("What it last said")))
      .child(div().id("start-said").w_full().max_h(220).overflow_y_scrollbar().px(10).py(SPACE.s2).rounded(RADIUS.m).bg(t.background).whitespace_normal().text_size(TYPE.meta.size).font_family(custom().mono).text_color(t.foreground).child(s.failed.said)))
    .child(h_flex().gap(SPACE.s2)
      .child(button(t, "start-again", tr("Start again…"), true, () => openNewLead(spaces().find((x) => x.active) ?? null)))
      .child(button(t, "start-terminal", tr("Open terminal"), false, () => revealTerminal(s.address)))
      .when(Boolean(tab), (el) => el.child(button(t, "start-close", tr("Close this tab"), false, () => { dropStart(s.id); closeTab(tab.id); }))));
}
