import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, home } from "herdr";
import { headerModel, paneKeys } from "./model.js";
import { INK, skin, shape } from "./kit/tokens.js";
import { uiFont, monoFont } from "./kit/fonts.js";

export default class Spec01Pane extends View {
  microKey(model, key) {
    const P = INK.pane, clean = INK.clean;
    return shape(div().id(`pk-${key.label}-${model.pane}`).flex_none().h(clean ? 20 : 18).px(clean ? 7 : 6).flex().items_center(), clean ? 5 : 3).cursor_pointer()
      .bg(P.key).border(1).border_color(clean ? INK.edge : P.rule).when(clean, (el) => el.shadow_2xs())
      .text_size(clean ? 10 : 9.5).font_family(uiFont()).text_color(key.lit ? P.ink : clean ? INK.muted : P.silk)
      .hover((s) => s.text_color(P.ink).border_color(P.silk).when(clean, (h) => h.bg(INK.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); run(key.command, key.args); }).child(key.label);
  }

  render() {
    const P = skin().pane, clean = INK.clean;
    const p = panes().find((x) => x.pane === props()?.pane);
    if (!p) return div().size_full().bg(P.bg);
    const m = headerModel(p, home(), P), ledDot = div().size(6).flex_none().rounded_full().bg(m.led);
    const led = clean && m.led !== P.off && m.led !== P.silk ? div().size(12).flex_none().flex().items_center().justify_center().rounded_full().bg(m.led + "24").child(ledDot) : ledDot;
    return h_flex().id("spec01-pane-" + m.pane).size_full().px(clean ? 10 : 8).gap(8).items_center().bg(P.bg).border_b(1).border_color(P.rule).text_size(11).font_family(monoFont())
      .on_click(() => run("pane.focus", { pane: m.pane })).child(led)
      .child(shape(div().flex_none().h(clean ? 20 : 18).px(clean ? 6 : 5).flex().items_center(), clean ? 5 : 3).border(1)
        .when(clean, (el) => el.bg(P.key).shadow_2xs().font_semibold()).border_color(m.focused ? (clean ? INK.accent + "70" : P.silk) : P.rule).text_color(P.ink).text_size(10.5).child(m.id))
      .child(div().flex_1().min_w(0).when(clean, (el) => el.ml(2)).truncate().text_color(clean ? INK.muted : P.silk).child(m.path))
      .when(Boolean(m.branch), (el) => el.child(div().flex_none().max_w(140).truncate()
        .when(clean, (b) => b.h(20).px(6).flex().items_center().rounded(5).bg(INK.well).text_size(10.5).text_color(INK.muted))
        .when(!clean, (b) => b.text_color(P.silk)).child("⎇ " + m.branch)))
      .child(h_flex().flex_none().items_center().gap(clean ? 4 : 8).children(paneKeys(m).map((k) => this.microKey(m, k))));
  }
}
