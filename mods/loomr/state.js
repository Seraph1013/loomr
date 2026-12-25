import { run, openOverlay, closeOverlay, appHome, readTextFile, layout, window, settings, notify } from "herdr";
import { agents, panes, focused, shared, setShared, spaces } from "./snap.js";
import { loadConfig } from "./config.js";
import { keyHint, tr } from "./core/i18n.js";
import { gateAt, startAt, isMarked } from "./desk.js";

export const KEY_AGENT = "loomr.agent";
export const KEY_SCREEN = "loomr.screen";
export const KEY_FIND = "loomr.find";
export const KEY_REMOVE = "flockbook.helper.remove";

export function machineOf(address) {
  const p = String(address ?? "").replace(/^hc:/, "").split("/");
  return p.length === 2 && p[0] && p[1] ? p[0] : null;
}

const split = (node) => Boolean(node && typeof node === "object" && ((node.id === "screen" && ["row", "column"].includes(node.type)) || (node.children ?? []).some(split)));
export const screensSplit = () => split(layout());
export const shownScreen = () => (!screensSplit() && shared(KEY_SCREEN) === "tab" ? "tab" : "chat");
export function showScreen(child) {
  setShared(KEY_SCREEN, child);
  if (!screensSplit()) run("layout.select", { stack: "screen", child });
}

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
export const elsewhere = (address, onScreen) => (currentAgent()?.address ?? null) !== address || Boolean(onScreen && onScreen() !== address);
export const sayElsewhere = (address = null) => { notify({ title: tr("Not sent"), body: address && !currentAgent() && startAt(address) ? tr("The agent is still starting. Send again once it is up; what you wrote is kept.") : tr("The screen has not changed to this conversation yet. Send again once it shows; what you wrote is kept."), level: "warning", timeout: 6000 }); return null; };
export const windowUp = () => window()?.visible !== false;
export const appZoom = () => { const z = Number(settings?.()?.zoom); return z > 0 ? z : 1; };

export const hint = (chord) => keyHint(chord, window()?.platform);

const MOD = "mods/loomr";
export const icon = (name) => `${MOD}/icons/${name}.svg`;

const windows = () => window()?.platform === "windows";
export const sideHint = () => hint(shownScreen() === "tab" && windows() ? "ctrl+shift+b" : "mod+b");
export const terminalHint = () => (windows() ? `${hint("ctrl+`")} / ${hint("ctrl+alt+t")}` : hint("ctrl+`"));

export const KEY_SIDEBAR = "loomr.sidebar";
export const sidebarShown = () => viewOnScreen("side") ?? shared(KEY_SIDEBAR) === true;
export const CHAT_BARE = 380;
export function findNode(node, id, above = null) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return { node, above };
  for (const c of node.children ?? []) { const f = findNode(c, id, node); if (f) return f; }
  return null;
}
function sideFits() {
  const chat = shared(KEY_WIN_W), panel = findNode(layout(), "panel"), beside = panel && panel.node.hidden !== true && panel.above?.type !== "column" ? panel.node.size?.px ?? 380 : 0;
  return !(chat > 0) || viewOnScreen("chat") === false || chat + beside - (findNode(layout(), "sidebar")?.node.size?.px ?? 250) >= CHAT_BARE;
}
export function toggleSidebar() {
  const show = !sidebarShown(), had = endPeek();
  if (show && !sideFits()) { if (!had) openPeek(true); return; }
  setShared(KEY_SIDEBAR, show);
  run(show ? "layout.show" : "layout.hide", { id: "sidebar" });
}

export const KEY_PEEK = "loomr.sidebar.peek", KEY_MENU = "loomr.menu.open";
export const EDGE_PX = 4;
export const PEEK_W = 260, PEEK_GAP = 8;
export const KEY_WIN_H = "loomr.window.height";
export const KEY_WIN_W = "loomr.window.width";

export const layoutPx = (n, zoom = appZoom()) => Math.round((n ?? 0) / zoom);

export function noteWindowHeight(size, above = 0) {
  const h = Math.round(size?.height ?? 0) + (size?.height > 0 ? above : 0);
  if (h > 0 && shared(KEY_WIN_H) !== h) setShared(KEY_WIN_H, h);
  const w = Math.round(size?.width ?? 0);
  if (w > 0 && shared(KEY_WIN_W) !== w) setShared(KEY_WIN_W, w);
}

export function peekAtEdge(e) {
  if (sidebarShown() || shared(KEY_PEEK) || (e?.position?.x ?? 99) > EDGE_PX) return;
  openPeek();
}
function openPeek(stay = false) {
  const id = openOverlay({ mod: "loomr", props: { view: "side", peek: true, ...(stay ? { stay } : {}) }, kind: "window", frame: "none",
    at: { x: PEEK_GAP, y: PEEK_GAP + barTop() }, width: PEEK_W, height: (shared(KEY_WIN_H) ?? 800) - PEEK_GAP * 2 });
  setShared(KEY_PEEK, id);
}
export function endPeek() {
  const id = shared(KEY_PEEK);
  if (!id) return false;
  setShared(KEY_PEEK, null);
  closeOverlay(id);
  return true;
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
  } catch { }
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

export const tabTerminal = (tab) => { const l = tab ? (panes() ?? []).filter((p) => p.tab === tab.id && p.terminal) : []; return l.length === 1 ? l[0].terminal : null; };
const needsChat = (tab) => { const k = tabTerminal(tab); return Boolean(k && (startAt(k) || gateAt(k) || isMarked(k))); };
export const screenFor = (tab) => (tab && (tab.panes ?? 1) <= 1 && (tabAgents(tab.id).length || needsChat(tab)) ? "chat" : "tab");
export const screenKey = (tab) => (tab ? `${tab.id}:${screenFor(tab)}` : null);
let picked = null;
export function pickScreen(child) { picked = screenKey(activeTab()); showScreen(child); }
export function takePick() { const was = picked; picked = null; return was; }
export const barTop = () => (window()?.buttons === true ? 32 : 0);

export const KEY_ASKED = "loomr.switch.asked";
export const asked = () => setShared(KEY_ASKED, Date.now());
export function typingIn() {
  const f = focused();
  return f?.terminal && (shownScreen() === "tab" || f.pane === null) ? f.terminal : null;
}
export const IN_WINDOW = "window", keysAt = () => { const at = typingIn(); return at && !focused()?.pane ? IN_WINDOW : at; };
export const keysBack = (from = null) => { if (from && from !== IN_WINDOW) run("pane.focus", { terminal: from }); else if (!from && !screensSplit()) asked(); };
export function showTab(tab, focus = null) {
  asked();
  setShared(KEY_AGENT, null);
  run("tab.select", { id: tab.id });
  if (focus) run("agent.focus", { terminal: focus });
  showScreen(screenFor(tab));
}
export function closeTab(id) { run("tab.close", { id }); }
export const closeAgent = (a) => closeTab(a.tab);

export function showAgent(address, tab = null) {
  asked();
  setShared(KEY_AGENT, address);
  if (tab && !tab.active) run("tab.select", { id: tab.id });
  run("agent.focus", { terminal: address });
  showScreen("chat");
}

export function showAgentAnywhere(a) {
  asked();
  const sp = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === a.tab)) ?? spaces().find((s) => s.id === a.space);
  setShared(KEY_AGENT, a.address);
  if (sp && !sp.active) run("space.select", { id: sp.id });
  run("tab.select", { id: a.tab });
  run("agent.focus", { terminal: a.address });
  showScreen("chat");
}

export const openDialog = (props, { width, height, modal = false }) => openOverlay({ mod: "loomr", props, kind: "dialog", modal, width, height, frame: "none" });
export const KEY_SETTINGS = "flockbook.settings";
export const SETTINGS_W = 840, SETTINGS_H = 640;
const DIALOG_SHARE = 0.86;
export const fitted = (want, seen) => (Number.isFinite(seen) && seen < want ? DIALOG_SHARE : want);
export function showSettings(page = "general") {
  loadConfig();
  const open = shared(KEY_SETTINGS);
  if (open) closeOverlay(open);
  setShared(KEY_SETTINGS, openDialog({ view: "settings", page, from: keysAt() }, { width: fitted(SETTINGS_W, shared(KEY_WIN_W)), height: fitted(SETTINGS_H, shared(KEY_WIN_H)) }));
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
  asked();
  const tab = spaces().find((s) => s.id === id)?.tabs?.find((t) => t.active);
  setShared(KEY_AGENT, null);
  run("space.select", { id });
  showScreen(tab ? screenFor(tab) : "chat");
}

export const KEY_TERM = "flockbook.terminal";
