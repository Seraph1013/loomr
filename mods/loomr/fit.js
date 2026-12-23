import { layout, run, shared, setShared, openOverlay, closeOverlay } from "herdr";
import { barTop, sidebarShown, viewOnScreen, windowUp, KEY_WIN_H } from "./state.js";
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
export const panelAway = () => Boolean(nodeOf("panel")) && !panelShown();
const px = (id, d) => nodeOf(id)?.node.size?.px ?? d;
const below = () => nodeOf("panel")?.above?.type === "column";

const placeName = () => String(shared("layout") ?? "");
const folded = () => shared(KEY_FIT)?.[placeName()] ?? {};
const fold = (id, size) => setShared(KEY_FIT, { ...(shared(KEY_FIT) ?? {}), [placeName()]: { ...folded(), [id]: size } });
const hide = (id) => { fold(id, px(id, id === "panel" ? 380 : 250)); run("layout.hide", { id }); };
function show(id, wanted) {
  fold(id, null);
  if (id === "panel") closePanelPeek();
  if (wanted) run("layout.show", { id });
}

export function fit(width, height) {
  if (!(width >= 0) || !nodeOf("panel") || viewOnScreen("chat") === false || !windowUp()) return;
  const was = folded(), cfg = custom(), low = below();
  if (panelShown() && (low ? height > 0 && height < CHAT_LOW : width < CHAT_MIN)) return hide("panel");
  if (sidebarShown() && width < CHAT_BARE) return hide("sidebar");
  if (was.sidebar && !sidebarShown() && width - was.sidebar >= CHAT_BARE + SLACK) return show("sidebar", cfg.side.shown);
  if (was.panel && !panelShown() && !(was.sidebar && !sidebarShown()) && (low ? height - was.panel >= CHAT_LOW + SLACK : width - was.panel >= CHAT_MIN + SLACK)) show("panel", cfg.panel.shown);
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
  if (room) { fold("panel", null); return run("layout.show", { id: "panel" }); }
  const order = custom().order, left = sidebarShown() && order.indexOf("侧栏") < order.indexOf("对话") ? shared(KEY_SIDE_W) ?? 250 : 0;
  const width = Math.min(PEEK, Math.max(260, w - GAP * 2));
  setShared(KEY_PANEL_PEEK, openOverlay({ mod: "spec01-panel", props: { skin: "linear-light", floating: true }, kind: "window", frame: "none",
    at: { x: Math.max(GAP, left + w - width - GAP), y: 52 + barTop() }, width, height: Math.max(240, h - 60) }));
}
