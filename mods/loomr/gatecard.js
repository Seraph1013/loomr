import * as D from "./core/design.js";
import { CARD, SPACE, TYPE } from "./core/design.js";
import { div, h_flex, host, v_flex } from "./ui.js";
import { custom, inner } from "./custom.js";
import { revealTerminal } from "./terminal.js";
import { openNewLead } from "./buttons.js";
import { closeTab } from "./state.js";
import { dropStart } from "./starts.js";
import { spaces } from "herdr";
import { GATE_TITLE, GATE_SAY } from "./core/gate.js";
import { ENGINE_NAMES } from "./core/models.js";
import { tr } from "./core/i18n.js";

export const engineName = (a) => ENGINE_NAMES[a] ?? a ?? tr("Agent");
const button = (t, id, label, primary, fn) => D.button(div().id(id), t, { kind: primary ? "pri" : "sec", round: inner(CARD.round, CARD.inset), fn }).child(label);
const box = (t, id) => D.plate(D.card(v_flex().id(id), t), host, id, { k: custom().style.radius, fill: t.background, line: t.border }).max_w(640);
const top = (t, text, about) => D.cardHead(v_flex()).child(h_flex().gap(SPACE.s2).items_start().child(D.dot(div(), t.blocked).mt(D.NUDGE.dot)).child(D.title(div().flex_1().min_w(0), t).child(text))).child(D.words(div().w_full(), t).child(about));

export function gateCard(t, gate, address, id = "gate-card") {
  return box(t, id).child(top(t, tr(GATE_TITLE[gate.kind], engineName(gate.agent)), tr(GATE_SAY[gate.kind])))
    .child(h_flex().child(button(t, `${id}-open`, tr("Open terminal"), true, () => revealTerminal(address))));
}

export function failCard(t, s, tab) {
  return box(t, "start-failed").child(top(t, tr(s.up ? "The Lead stopped" : "The Lead did not start"), s.failed.code === null ? tr("{0} is no longer running in this terminal.", engineName(s.agent)) : tr("{0} ended with exit code {1}.", engineName(s.agent), s.failed.code)))
    .when(Boolean(s.failed.said), (el) => el.child(D.small(div().px(SPACE.s2), t).child(tr("What it last said")))
      .child(div().id("start-said").w_full().max_h(220).overflow_y_scrollbar().px(SPACE.s3).py(SPACE.s2).rounded(inner(CARD.round, CARD.inset)).bg(t.raised).whitespace_normal().text_size(TYPE.meta.size).font_family(custom().mono).text_color(t.foreground).child(s.failed.said)))
    .child(h_flex().gap(SPACE.s2)
      .child(button(t, "start-again", tr("Start again…"), true, () => openNewLead(spaces().find((x) => x.active) ?? null)))
      .child(button(t, "start-terminal", tr("Open terminal"), false, () => revealTerminal(s.address)))
      .when(Boolean(tab), (el) => el.child(button(t, "start-close", tr("Close this tab"), false, () => { dropStart(s.id); closeTab(tab.id); }))));
}
