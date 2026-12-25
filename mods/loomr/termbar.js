import * as D from "./core/design.js";
import { CONTROL, ICON_SIZE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { div, h_flex } from "./ui.js";
import { props, closeOverlay, setShared } from "herdr";
import { theme } from "./paper.js";
import { icon, terminalHint, KEY_TERM } from "./state.js";
import { tr } from "./core/i18n.js";

export class TermBar {
  constructor(_cx) {}

  render(_cx) {
    const t = theme();
    const p = props() ?? {};
    return h_flex().size_full().pl(SPACE.s3).pr(SPACE.s2).gap(SPACE.s2).items_center()
      .child(div().size(CONTROL.s).flex_none().rounded(RADIUS.s).flex().items_center().justify_center().bg(t.raised)
        .child(svg(icon("terminal")).size(ICON_SIZE).text_color(t.muted)))
      .child(h_flex().flex_1().min_w(0).gap(SPACE.s2).items_center()
        .child(div().min_w(0).truncate().text_size(TYPE.ui.size).font_semibold().text_color(t.foreground).child(p.name || tr("Agent")))
        .child(div().flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(tr("Terminal"))))
      .child(D.button(div().id("term-close").tooltip(tr("Close ({0})", terminalHint())), t, { kind: "ghost", icon: true, fn: () => { setShared(KEY_TERM, null); closeOverlay(p.overlay); } }).child(svg(icon("close")).size(ICON_SIZE)));
  }
}
