// Frameless window controls (Windows/Linux with titlebar "none" and window().buttons === true).
// The rightmost visible header draws Minimize / Maximize-Restore / Close using the host's window commands.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, window, layout } from "herdr";

const stop = (_e, cx) => cx?.stop_propagation?.();

function windowButton(t, id, glyph, tip, cmd) {
  return div().id(id).flex_none().size(28).flex().items_center().justify_center().rounded(7)
    .cursor_pointer().text_size(13).text_color(t.muted).tooltip(tip).accessibility_label(tip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx?.stop_propagation?.(); run(cmd); })
    .child(glyph);
}

// Minimize / Maximize or Restore / Close; null when the host draws its own buttons.
export function windowControls(t, w = window()) {
  if (w?.buttons !== true) return null;
  return h_flex().id("window-controls").flex_none().items_center().gap(2)
    .child(windowButton(t, "win-min", "\u2013", "Minimize", "window.minimize"))
    .child(windowButton(t, "win-max", w.maximized ? "\u2750" : "\u25a1", w.maximized ? "Restore" : "Maximize", "window.maximize"))
    .child(windowButton(t, "win-close", "\u00d7", "Close", "window.close"));
}

// Whether the panel block is hidden (or absent) in the live layout tree: the chat header then holds the controls.
export function panelHidden() {
  const root = layout();
  if (!root) return true;
  let found = null;
  const walk = (n) => {
    if (found || !n || typeof n !== "object") return;
    if (n.id === "panel" || (n.type === "block" && n.content?.mod === "spec01-panel")) { found = n; return; }
    for (const c of n.children ?? []) walk(c);
  };
  walk(root);
  return found ? Boolean(found.hidden) : true;
}
