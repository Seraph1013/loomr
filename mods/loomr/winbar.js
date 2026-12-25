import { CONTROL, ICON_SIZE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { fixed } from "./ui.js";
import { run, window } from "herdr";
import { theme } from "./paper.js";
import { icon, activeSpace, sidebarShown, toggleSidebar, sideHint } from "./state.js";
import { followScreen, hearCommands } from "./top.js";
import { tr } from "./core/i18n.js";

const { div, h_flex } = fixed;
const BTN_W = 46;
const stop = (_e, cx) => cx?.stop_propagation?.();

export class WinBar {
  constructor(cx) { hearCommands(cx); followScreen(cx, this); }

  render(_cx) {
    const t = theme(), w = window();
    const button = (id, name, tip, command) => div().id(id).w(BTN_W).h_full().flex_none().flex().items_center().justify_center().text_color(t.muted)
      .tooltip(tip).accessibility_label(tip).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click((_e, cx) => { stop(_e, cx); run(command); }).child(svg(icon(name)).size(ICON_SIZE));
    return h_flex().id("winbar").size_full().items_center().bg(t.chrome)
      .when(!sidebarShown(), (el) => el.child(div().id("win-side").ml(SPACE.s2).size(CONTROL.s).flex_none().flex().items_center().justify_center().rounded(RADIUS.s).text_color(t.muted)
        .tooltip(tr("Sidebar ({0})", sideHint())).accessibility_label(tr("Sidebar ({0})", sideHint())).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click((_e, cx) => { stop(_e, cx); toggleSidebar(); }).child(svg(icon("sidebar")).size(ICON_SIZE))))
      .child(div().flex_1().min_w(0).pl(sidebarShown() ? SPACE.s4 : SPACE.s2).truncate().text_size(TYPE.meta.size).text_color(t.muted).child(activeSpace()?.name ?? "Loomr"))
      .when(w?.buttons === true, (el) => el.child(h_flex().id("window-controls").flex_none().h_full()
        .child(button("win-min", "minimize", tr("Minimize"), "window.minimize"))
        .child(button("win-max", w.maximized ? "restore" : "maximize", tr(w.maximized ? "Restore" : "Maximize"), "window.maximize"))
        .child(button("win-close", "close", tr("Close"), "window.close"))));
  }
}
