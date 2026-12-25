import { CONTROL, SPACE, TYPE } from "./core/design.js";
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
    return h_flex().size_full().pl(SPACE.s3).pr(10).gap(10).items_center()
      .child(div().size(CONTROL.s).flex_none().rounded(7).flex().items_center().justify_center().bg(t.raised)
        .child(svg(icon("terminal")).size(13).text_color(t.muted)))
      .child(h_flex().flex_1().min_w(0).gap(SPACE.s2).items_center()
        .child(div().min_w(0).truncate().text_size(TYPE.ui.size).font_semibold().text_color(t.foreground).child(p.name || tr("Agent")))
        .child(div().flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(tr("Terminal"))))
      .child(div().id("term-close").size(26).flex_none().flex().items_center().justify_center().rounded(13)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tr("Close ({0})", terminalHint()))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => { setShared(KEY_TERM, null); closeOverlay(p.overlay); }).child(svg(icon("close")).size(14)));
  }
}
