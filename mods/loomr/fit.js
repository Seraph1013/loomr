import { layout, run, shared, setShared, openOverlay, closeOverlay } from "herdr";
import { sidebarShown, viewOnScreen, windowUp, KEY_WIN_H } from "./state.js";
import { KEY_SIDE_W } from "./resources.js";
import { custom } from "./custom.js";

export const KEY_FIT = "loomr.fit", KEY_PANEL_PEEK = "loomr.panel.peek";
export const CHAT_MIN = 440, CHAT_BARE = 380, PEEK = 360, GAP = 8, SLACK = 20, CHAT_LOW = 300;

function find(node, id, above = null) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return { node, above };
  for (const c of node.children ?? []) { const f = find(c, id, node); if (f) return f; }
  return null;
}
export const nodeOf = (id) => find(layout(), id);
export const panelShown = () => { const f = nodeOf("panel"); return Boolean(f) && f.node.hidden !== true; };
const px = (id, d) => nodeOf(id)?.node.size?.px ?? d;
const below = () => nodeOf("panel")?.above?.type === "column";

export function fit(width, height) {
  const was = shared(KEY_FIT) ?? {}, cfg = custom(), hide = (id) => { setShared(KEY_FIT, { ...was, [id]: px(id, id === "panel" ? 380 : 250) }); run("layout.hide", { id }); };
  const show = (id) => { setShared(KEY_FIT, { ...was, [id]: null }); if (id === "panel") closePanelPeek(); run("layout.show", { id }); };
  if (!(width >= 0) || !nodeOf("panel") || viewOnScreen("chat") === false || !windowUp()) return;
  if (below()) {
    if (panelShown() && height > 0 && height < CHAT_LOW) return hide("panel");
    if (was.panel && !panelShown() && height - was.panel >= CHAT_LOW + SLACK) return cfg.panel.shown ? show("panel") : setShared(KEY_FIT, { ...was, panel: null });
  } else {
    if (panelShown() && width < CHAT_MIN) return hide("panel");
    if (was.panel && !panelShown() && !was.sidebar && width - was.panel >= CHAT_MIN + SLACK) return cfg.panel.shown ? show("panel") : setShared(KEY_FIT, { ...was, panel: null });
  }
  if (sidebarShown() && width < CHAT_BARE) { setShared("loomr.sidebar", false); return hide("sidebar"); }
  if (was.sidebar && !sidebarShown() && width - was.sidebar >= CHAT_BARE + SLACK) { setShared("loomr.sidebar", true); return show("sidebar"); }
}

export function closePanelPeek() {
  const id = shared(KEY_PANEL_PEEK);
  if (!id) return false;
  setShared(KEY_PANEL_PEEK, null); closeOverlay(id);
  return true;
}
export function togglePanel() {
  if (closePanelPeek()) return;
  if (panelShown()) return run("layout.hide", { id: "panel" });
  const w = shared("loomr.window.width") ?? 0, h = shared(KEY_WIN_H) ?? 800, f = nodeOf("panel");
  const room = f && (below() ? h - px("panel", 300) >= CHAT_LOW : w - px("panel", 380) >= CHAT_MIN);
  if (room) { setShared(KEY_FIT, { ...(shared(KEY_FIT) ?? {}), panel: null }); return run("layout.show", { id: "panel" }); }
  const order = custom().order, left = sidebarShown() && order.indexOf("侧栏") < order.indexOf("对话") ? shared(KEY_SIDE_W) ?? 250 : 0;
  const width = Math.min(PEEK, Math.max(260, w - GAP * 2));
  setShared(KEY_PANEL_PEEK, openOverlay({ mod: "spec01-panel", props: { skin: "linear-light", floating: true }, kind: "window", frame: "none",
    at: { x: Math.max(GAP, left + w - width - GAP), y: 52 }, width, height: Math.max(240, h - 60) }));
}
