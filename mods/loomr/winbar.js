import { svg } from "gpui-kit";
import { fixed } from "./ui.js";
import { run, window } from "herdr";
import { theme } from "./paper.js";
import { icon, activeSpace } from "./state.js";
import { tr } from "./core/i18n.js";

const { div, h_flex } = fixed;
const BTN_W = 46;
const stop = (_e, cx) => cx?.stop_propagation?.();

export class WinBar {
  constructor(_cx) {}

  render(_cx) {
    const t = theme(), w = window();
    const button = (id, name, tip, command, danger = false) => div().id(id).w(BTN_W).h_full().flex_none().flex().items_center().justify_center().text_color(t.muted)
      .tooltip(tip).accessibility_label(tip).hover((s) => (danger ? s.bg("#c42b1c").text_color("#ffffff") : s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", stop).on_click((_e, cx) => { stop(_e, cx); run(command); }).child(svg(icon(name)).size(12));
    return h_flex().id("winbar").size_full().items_center().bg(t.chrome)
      .child(div().flex_1().min_w(0).pl(16).truncate().text_size(12).text_color(t.muted).child(activeSpace()?.name ?? "Loomr"))
      .when(w?.buttons === true, (el) => el.child(h_flex().id("window-controls").flex_none().h_full()
        .child(button("win-min", "minimize", tr("Minimize"), "window.minimize"))
        .child(button("win-max", w.maximized ? "restore" : "maximize", tr(w.maximized ? "Restore" : "Maximize"), "window.maximize"))
        .child(button("win-close", "close", tr("Close"), "window.close", true))));
  }
}
