// Shared view state across layout blocks (stored in herdr shared()).
import { agents, panes, focused, shared, setShared, run, spaces, openOverlay, closeOverlay, appHome, readTextFile, layout, window, settings } from "herdr";
import { loadConfig } from "./config.js";
import { theme } from "./paper.js";
import { tabLabelOf, agentLabel } from "./loomr.js";

export const KEY_AGENT = "loomr.agent";
export const KEY_SCREEN = "loomr.screen";
export const KEY_FIND = "loomr.find";
export const KEY_REMOVE = "flockbook.helper.remove";

// "box/t7" (or "hc:box/t7") → "box"; a local terminal → null. Only one level.
export function machineOf(address) {
  const p = String(address ?? "").replace(/^hc:/, "").split("/");
  return p.length === 2 && p[0] && p[1] ? p[0] : null;
}

// Only "chat" and "tab" exist in the stack; any older saved screen ("settings", "needs", "overview") falls back to "chat".
export const shownScreen = () => (shared(KEY_SCREEN) === "tab" ? "tab" : "chat");
export function showScreen(child) {
  setShared(KEY_SCREEN, child);
  run("layout.select", { stack: "screen", child });
}

// Whether a view ("chat", "side") is on screen in the live layout tree; null when the layout has no block for it.
const isView = (node, view) => node?.content?.mod === "loomr" && node.content.props?.view === view;
const holds = (node, view) => Boolean(node && typeof node === "object" && (isView(node, view) || (node.children ?? []).some((c) => holds(c, view))));
function onPath(node, view) {
  if (!node || typeof node !== "object" || node.hidden) return false;
  if (isView(node, view)) return true;
  const kids = Array.isArray(node.children) ? node.children : [];
  if (node.type !== "stack") return kids.some((c) => onPath(c, view));
  return onPath(kids.find((c) => c?.id === node.active) ?? (node.active ? null : kids[0]), view);
}
export function viewOnScreen(view) {
  const root = layout();
  return holds(root, view) ? onPath(root, view) : null;
}
export const windowUp = () => window()?.visible !== false;
export const appZoom = () => { const z = Number(settings?.()?.zoom); return z > 0 ? z : 1; };

const MOD = "mods/loomr";
export const icon = (name) => `${MOD}/icons/${name}.svg`;

export const SPIN_MS = 900;
export const FADE = { duration: 180, easing: "ease-out" };
export const SPRING = { response: 320, damping: 0.82 };

export const KEY_SIDEBAR = "loomr.sidebar";
export const sidebarShown = () => shared(KEY_SIDEBAR) === true;
export function toggleSidebar() {
  const show = !sidebarShown();
  endPeek();
  setShared(KEY_SIDEBAR, show);
  run(show ? "layout.show" : "layout.hide", { id: "sidebar" });
}

export const KEY_PEEK = "loomr.sidebar.peek";
export const EDGE_PX = 4;
export const PEEK_W = 260, PEEK_GAP = 8;
export const KEY_WIN_H = "loomr.window.height";
export const KEY_WIN_W = "loomr.window.width";

export function noteWindowHeight(size, above = 0) {
  const h = Math.round(size?.height ?? 0) + (size?.height > 0 ? above : 0);
  if (h > 0 && shared(KEY_WIN_H) !== h) setShared(KEY_WIN_H, h);
  const w = Math.round(size?.width ?? 0);
  if (w > 0 && shared(KEY_WIN_W) !== w) setShared(KEY_WIN_W, w);
}

export function peekAtEdge(e) {
  if (sidebarShown() || shared(KEY_PEEK) || (e?.position?.x ?? 99) > EDGE_PX) return;
  const id = openOverlay({ mod: "loomr", props: { view: "side", peek: true }, kind: "window", frame: "none",
    at: { x: PEEK_GAP, y: PEEK_GAP }, width: PEEK_W, height: (shared(KEY_WIN_H) ?? 800) - PEEK_GAP * 2 });
  setShared(KEY_PEEK, id);
}
export function endPeek() {
  const id = shared(KEY_PEEK);
  if (!id) return;
  setShared(KEY_PEEK, null);
  closeOverlay(id);
}
export function peekClosed(id) {
  if (shared(KEY_PEEK) === id) setShared(KEY_PEEK, null);
}
export const watchEdge = (el) => el.on_mouse_move((e) => peekAtEdge(e));

export async function loadSidebar() {
  if (shared(KEY_SIDEBAR) !== undefined) return;
  let hidden = false;
  try {
    const text = await readTextFile(`${appHome()}/layouts/.state/loomr.json`);
    const v = text ? JSON.parse(text)?.nodes?.sidebar?.hidden : undefined;
    if (typeof v === "boolean") hidden = v;
  } catch { /* no saved state: visible by default */ }
  if (shared(KEY_SIDEBAR) === undefined) setShared(KEY_SIDEBAR, !hidden);
}

export function spaceAgents() {
  const space = spaces().find((s) => s.active);
  const all = agents();
  return space ? all.filter((a) => a.space === space.id) : all;
}

export function activeSpace() { return spaces().find((s) => s.active) ?? null; }
export function spaceTabs() { return (activeSpace()?.tabs ?? []).filter((t) => !t.settled); }
export function activeTab() { return activeSpace()?.tabs?.find((t) => t.active) ?? null; }
export function tabAgents(id) { return agents().filter((a) => a.tab === id); }

export function currentAgent() {
  const tab = activeTab();
  const list = tab ? tabAgents(tab.id) : spaceAgents();
  const picked = shared(KEY_AGENT);
  const f = focused();
  return list.find((a) => a.address === picked)
    ?? list.find((a) => f && (a.address === f.agent || a.address === f.terminal))
    ?? list[0] ?? null;
}

export function currentTerminal() {
  const a = currentAgent();
  if (a) return a;
  const tab = activeTab();
  if (!tab) return null;
  const list = (panes() ?? []).filter((p) => p.tab === tab.id && p.terminal);
  const f = focused();
  const p = list.find((x) => x.focused) ?? list.find((x) => f && x.terminal === f.terminal) ?? list[0];
  return p ? { address: p.terminal, tab: p.tab, tab_name: tab.named ? tab.name : null, program: p.program, app: p.app } : null;
}

export function tabLabel(tab) { return tabLabelOf(tab); }
export const screenFor = (tab) => (tab && tabAgents(tab.id).length && (tab.panes ?? 1) <= 1 ? "chat" : "tab");

// `focus`: the agent to focus in the tab (its lead, when the tab also holds child workers).
export function showTab(tab, focus = null) {
  setShared(KEY_AGENT, null);
  run("tab.select", { id: tab.id });
  if (focus) run("agent.focus", { terminal: focus });
  showScreen(screenFor(tab));
}
export function closeTab(id) { run("tab.close", { id }); }
export const closeAgent = (a) => closeTab(a.tab);

export function agentName(a) { return a ? agentLabel(a) : ""; }

// `tab`: the agent's tab, selected first when it is not the shown one.
export function showAgent(address, tab = null) {
  setShared(KEY_AGENT, address);
  if (tab && !tab.active) run("tab.select", { id: tab.id });
  run("agent.focus", { terminal: address });
  showScreen("chat");
}

// An agent in any space (a worker whose tab sits in another space): its space and tab are selected first.
export function showAgentAnywhere(a) {
  const sp = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === a.tab)) ?? spaces().find((s) => s.id === a.space);
  setShared(KEY_AGENT, a.address);
  if (sp && !sp.active) run("space.select", { id: sp.id });
  run("tab.select", { id: a.tab });
  run("agent.focus", { terminal: a.address });
  showScreen("chat");
}

export const KEY_SETTINGS = "flockbook.settings";
export const SETTINGS_W = 640, SETTINGS_H = 0.8;
export function showSettings() {
  loadConfig();
  const open = shared(KEY_SETTINGS);
  if (open) closeOverlay(open);
  setShared(KEY_SETTINGS, openOverlay({ mod: "loomr", props: { view: "settings" }, kind: "dialog", width: SETTINGS_W, height: SETTINGS_H }));
}
export function settingsClosed(id) {
  if (id && shared(KEY_SETTINGS) === id) setShared(KEY_SETTINGS, null);
}

export function openTab(spaceId, tab) {
  setShared(KEY_AGENT, null);
  run("space.select", { id: spaceId });
  run("tab.select", { id: tab.id });
  showScreen(screenFor(tab));
}

export function showSpace(id) {
  setShared(KEY_AGENT, null);
  run("space.select", { id });
  showScreen("chat");
}

export const KEY_TERM = "flockbook.terminal";
export function openTerminal(a) {
  const open = shared(KEY_TERM);
  if (open) { setShared(KEY_TERM, null); closeOverlay(open); return; }
  if (!a) return;
  const id = openOverlay({
    kind: "window", key: "flockbook-terminal", width: 0.7, height: 0.7, frame: "none",
    layout: { type: "column", background: "background", radius: 16, border: { width: 1, color: theme().border }, shadow: "lg", children: [
      { type: "block", size: { px: 42 }, content: { mod: "loomr", props: { view: "termbar", terminal: a.address, name: agentName(a) } } },
      { type: "block", content: { terminal: a.address } },
    ] },
  });
  setShared(KEY_TERM, id);
}
// Shows `address`'s terminal window, also when one is open already (openTerminal alone would only close that one).
export function revealTerminal(address) {
  if (shared(KEY_TERM)) openTerminal(null);
  openTerminal(agents().find((a) => a.address === address) ?? { address });
}
