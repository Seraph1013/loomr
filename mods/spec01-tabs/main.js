import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, layout, run } from "herdr";
import { INK, skin, hwNav, hwKey, hwLed } from "./kit/tokens.js";
import { PANEL_ID, panelOn, tabKeys } from "./tabs.js";
import { uiFont } from "./kit/fonts.js";

const stop = (_e, cx) => cx.stop_propagation();

export default class Spec01Tabs extends View {
  render() {
    skin();
    const keys = tabKeys(spaces().find((s) => s.active), panes()), on = panelOn(layout());
    return h_flex().size_full().items_center().gap(16).pl(14).pr(12).bg(INK.chrome).font_family(uiFont())
      .when(INK.clean, (el) => el.border_b(1).border_color(INK.hair))
      .child(h_flex().id("spec01-tab-strip").flex_1().min_w(0).h_full().items_center().gap(INK.clean ? 4 : INK.card ? 6 : 22).overflow_x_scrollbar()
        .children(keys.map((k) => hwNav(k.label, k.on).id("tab-" + k.id).cursor_pointer().on_mouse_down("left", stop).on_click(() => run("tab.select", { id: k.id })))))
      .child(hwKey(h_flex().gap(6).items_center()
        .child(INK.clean && on ? div().size(11).flex_none().flex().items_center().justify_center().rounded_full().bg(INK.working + "24").child(div().size(5).rounded_full().bg(INK.working)) : hwLed(on ? "working" : "idle", on, INK.clean ? 5 : 6))
        .child(on ? "面板开" : "面板关"), { lit: on })
        .id("panel-switch").cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => { run("layout.toggle", { id: PANEL_ID }); cx.notify(); }));
  }
}
