// Shared top-level coordination: status mark, macOS traffic-lights room, key commands, screen sync & Resources badge polling.
// No 56 px top bar is rendered (BAR_H = 0); SideView owns startTop(..., "side").
import { div, svg } from "gpui-kit";
import { layout, window, settings, run, setAgentOrder, nextCommand, shared, setShared } from "herdr";
import { spaceAgents, spaceTabs, activeTab, currentTerminal, screenFor, openTerminal, icon, SPIN_MS,
  toggleSidebar, loadSidebar, showScreen, showSettings, KEY_FIND, viewOnScreen, windowUp } from "./state.js";
import { loadConfig, stepTextSize } from "./config.js";
import { toggleResources, pollResources, KEY_ON } from "./resources.js";
import { hasCommand } from "./sidecar.js";

export const BAR_H = 0;
const SYNC_MS = 300;
const KEY_CMD = "loomr.command";   // last key command and timestamp, so copies don't double-act

// The status mark at the start of a tab: spinner while working, check when done, dot when waiting, empty ring otherwise.
export function statusMark(status, t) {
  if (status === "working") return svg(icon("spinner")).size(13).flex_none().text_color(t.working).spin(SPIN_MS);
  if (status === "done") return svg(icon("check")).size(13).flex_none().text_color(t.done);
  if (status === "blocked") return div().size(9).m(2).flex_none().rounded(5).bg(t.blocked);
  return div().size(12).m(0.5).flex_none().rounded(6).border(1.3).border_color(t.dim);
}

// The one loud mark of the sidebar: something waits for the human. "!" for one, "! N" for more; null for none.
export function alertMark(id, n, t, tip = n > 1 ? `${n} need you` : "Needs you") {
  if (!n) return null;
  return div().id(`alert-${id}`).flex_none().h(16).min_w(16).px(5).flex().items_center().justify_center().rounded(8).bg(t.blocked)
    .text_color(t.background).text_size(11).font_weight(700).tooltip(tip).child(n > 1 ? `! ${n}` : "!");
}

// Room left of the header for macOS window buttons (no title bar), else a plain margin.
export function lightsRoom() {
  const root = layout(), w = window();
  return w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
    ? (root.traffic_lights[0] + 60) / (settings().zoom ?? 1) : 12;
}

// Keys bound to "loomr.<command>" in keys.json.
export function command(c) {
  const tabs = spaceTabs(), tab = activeTab(), i = tabs.findIndex((x) => x.id === tab?.id);
  if (c === "terminal") return openTerminal(currentTerminal());
  if (c === "sidebar") return toggleSidebar();
  if (c === "settings") return showSettings();
  if (c === "resources") {
    if (shared(KEY_ON) === true) return toggleResources();
    return hasCommand("resources").then((on) => { if (on) { setShared(KEY_ON, true); toggleResources(); } });
  }
  if (c === "find" || c === "find-next" || c === "find-prev") return setShared(KEY_FIND, { c, at: Date.now() });
  if (c === "text-smaller" || c === "text-larger" || c === "text-default") return stepTextSize(c);
  if ((c === "move-left" || c === "move-right") && i >= 0) {
    const to = i + (c === "move-left" ? -1 : 1);
    if (to >= 0 && to < tabs.length) run("tab.move", { id: tab.id, index: tabs[to].index });
  }
}

export function startTop(cx, owner, view) {
  owner.seen = undefined;
  cx?.timer?.every(SYNC_MS, () => syncScreen(owner));
  cx?.spawn?.(async (cx) => {
    for (;;) {
      const c = await nextCommand();
      const last = shared(KEY_CMD), at = Date.now();
      if (last && last.c === c && at - last.at < 150) continue;
      setShared(KEY_CMD, { c, at });
      command(c); cx.notify();
    }
  });
  cx?.spawn?.(async (cx) => { await loadSidebar(); cx.notify(); });
  const refreshConfig = async (cx) => { await loadConfig(); cx.notify(); };
  cx?.spawn?.(refreshConfig);
  cx?.timer?.every(60_000, (cx) => cx.spawn(refreshConfig));
  // Resources badge polling is owned by the sidebar view while visible on screen.
  if (view !== "side") return;
  const badge = (cx) => { if (viewOnScreen("side") !== false && windowUp()) cx?.spawn?.((cx) => pollResources(cx)); };
  badge(cx);
  cx?.timer?.every(SYNC_MS * 10, badge);
}

// Keeps agent order and active screen (chat vs split/shell panes) synced to the active tab.
export function syncScreen(owner) {
  const order = spaceAgents().map((a) => a.address);
  if (order.join("\n") !== owner.order) { owner.order = order.join("\n"); setAgentOrder(order); }
  const tab = activeTab();
  const now = tab ? `${tab.id}:${screenFor(tab)}` : null;
  if (now === owner.seen) return;
  owner.seen = now;
  if (!tab) return;
  showScreen(screenFor(tab));
}
