import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, terminals, agents, openOverlay, exec, checking, appHome, readTextFile, window } from "herdr";
import { spaceTabs, tabAgents, showTab, closeTab, openTerminal, currentTerminal, currentAgent, shownScreen, showScreen, icon, sidebarShown, toggleSidebar } from "./state.js";
import { statusMark, lightsRoom, resourcesButton } from "./top.js";
import { openMenu, tabItems } from "./menu.js";
import { KEY_ON } from "./resources.js";
import { setting } from "./config.js";
import { pureFor, orchestrators, guardedTerminals, bare, agentTitle, tabTitle, engineOf, orchestratorFirst, mergeQuoteText } from "./pure.js";

export const SIDE_HEAD_H = 56;
const KEY_GUARDED = "loomr-flockbook.guarded";
const GUARD_SH = 'd="${FEED_FILE:+$(dirname "$FEED_FILE")}"; cat "${d:-$HOME/loomr/.state}"/orchestrators/* 2>/dev/null; true';

// Platform and path helpers (pure JS; this mod also runs inside QuickJS).
const isWin = (p) => { const w = typeof window === "function" ? window() : null; if (w) return w.platform === "windows"; const s = String(p ?? ""); return /^[A-Za-z]:/.test(s) || s.includes("\\"); };
const join = (base, ...parts) => {
  const sep = isWin(base) ? "\\" : "/";
  const raw = String(base ?? "");
  let out = raw.replace(/[\\/]+$/, "");
  if (!out && /^[\\/]/.test(raw)) out = sep;
  if (sep === "\\") out = out.replace(/\//g, "\\"); else out = out.replace(/\\/g, "/");
  for (const part of parts) {
    const p = String(part ?? "").replace(/[\\/]+/g, sep).replace(/^[\\/]+|[\\/]+$/g, "");
    if (!p) continue;
    out = out === sep ? `${sep}${p}` : out ? `${out}${sep}${p}` : p;
  }
  return out;
};
let binCache = { home: null, bin: null };
export const forgetLoomrBin = () => { binCache = { home: null, bin: null }; };
// The loomr CLI: <appHome>/loomr/paths.json names it after install; else "loomr" on PATH.
export async function loomrBin() {
  const home = appHome();
  if (binCache.home === home && binCache.bin !== null) return binCache.bin;
  let bin = "loomr";
  try {
    const raw = await readTextFile(join(home, "loomr", "paths.json"));
    if (raw) { const j = JSON.parse(raw); if (typeof j?.loomr === "string" && j.loomr) bin = j.loomr; }
  } catch { /* fall back to PATH */ }
  binCache = { home, bin };
  return bin;
}
if (typeof globalThis !== "undefined") globalThis.__loomrFlockbookForgetBin = forgetLoomrBin;

let reading = 0;
async function readGuard() {
  const turn = ++reading;
  try {
    let r = null;
    try { r = await exec(await loomrBin(), ["guard", "markers"], { timeout: 3000 }); } catch { r = null; }
    let text = r?.code === 0 ? r.stdout : null;
    if (text == null && !isWin(appHome())) {
      try { const sh = await exec("sh", ["-c", GUARD_SH], { timeout: 3000 }); if (sh?.code === 0) text = sh.stdout; } catch {}
    }
    if (turn !== reading || text == null) return;
    setShared(KEY_GUARDED, { at: Date.now(), ids: [...guardedTerminals(text)] });
  } catch { /* keep the previous markers */ }
}
function guarded() {
  const g = shared(KEY_GUARDED);
  if (!checking() && (!g || Date.now() - g.at > 30_000)) {
    setShared(KEY_GUARDED, { at: Date.now(), ids: g?.ids ?? [] });
    readGuard();
  }
  return g?.ids ?? [];
}

let memo = { a: null, t: null, g: null, byAddr: new Map(), orch: new Set() };
function frame() {
  const a = agents() ?? [], t = terminals?.() ?? [], g = guarded();
  if (memo.a !== a || memo.t !== t || memo.g !== g) {
    const byAddr = new Map(t.map((k) => [bare(k.address), k]));
    memo = { a, t, g, byAddr, orch: orchestrators(a, t, new Set(g)) };
  }
  return memo;
}
const termOf = (address) => frame().byAddr.get(bare(address)) ?? null;
export const isOrch = (a) => Boolean(a) && frame().orch.has(bare(a.address));
const isWorker = (a) => Boolean(termOf(a?.address)?.parent);
export const pureOn = (address) => address != null && pureFor(frame().orch.has(bare(address)), setting("orchestrator_mode"));
export const agentLabel = (a) => agentTitle(a, termOf(a.address), { orchestrator: isOrch(a) });
const leadOf = (tab) => { const l = tabAgents(tab.id); return l.find(isOrch) ?? l[0] ?? null; };
export function tabLabelOf(tab) { const a = leadOf(tab); return tabTitle(tab, a, termOf(a?.address), { orchestrator: isOrch(a) }); }
export const sideHidden = () => !sidebarShown();

const stop = (_e, cx) => cx.stop_propagation();
const button = (t, id, child, action, size = 26, tip = null) => div().id(id).when(Boolean(tip), (el) => el.tooltip(tip)).size(size).flex_none()
  .flex().items_center().justify_center().rounded(size / 2).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
  .on_mouse_down("left", stop).on_click(action).child(child);
const newTab = () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 });

export function sideTools(t) {
  const cur = currentTerminal();
  const b = (id, child, action, _size, tip) => button(t, id, child, action, 28, tip);
  return h_flex().flex_none().gap(2).items_center()
    .when(Boolean(cur), (el) => el.child(b("terminal", svg(icon("terminal")).size(15), () => openTerminal(cur), 28, "Agent's terminal (⌃`)")))
    .when(shared(KEY_ON) === true && Boolean(cur), (el) => el.child(resourcesButton(t, cur, b)));
}

let hovered = null;
export function sideTabs(t, floating = false) {
  const tabs = orchestratorFirst(spaceTabs(), (tab) => isOrch(leadOf(tab)));
  const row = (tab) => {
    const on = tab.active, x = on || hovered === tab.id, a = leadOf(tab), orch = isOrch(a), label = tabLabelOf(tab);
    const engine = orch ? engineOf(a, termOf(a.address)) : null;
    return h_flex().id(`side-tab-${tab.id}`).h(30).pl(isWorker(a) ? 22 : 10).pr(10).gap(9).items_center().rounded(7).text_size(13)
      .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected).font_weight(600))
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .on_hover((inside, cx) => { const h = inside ? tab.id : hovered === tab.id ? null : hovered; if (h !== hovered) { hovered = h; cx?.notify?.(); } })
      .on_mouse_down("left", stop).on_click(() => showTab(tab))
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); openMenu(tabItems(tab, { agent: tabAgents(tab.id)[0] ?? null, list: tabs }), floating && e?.position ? { x: e.position.x, y: e.position.y } : "pointer"); })
      .child(h_flex().w(22).flex_none().justify_center().child(statusMark(tab.status, t)))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().min_w(0).truncate().when(orch, (el) => el.font_weight(600).text_color(label === "LEAD" ? t.accent : t.foreground)).child(label))
        .when(orch && label !== "LEAD", (el) => el.child(div().id(`side-orch-${tab.id}`).flex_none().h(16).px(5).flex().items_center().rounded(4).border(1).border_color(t.accent).text_color(t.accent).text_size(10.5).font_weight(600).child("LEAD")))
        .when(Boolean(engine), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(engine))))
      .when(x, (el) => el.child(button(t, `side-close-${tab.id}`, "×", (_e, cx) => { cx?.stop_propagation?.(); closeTab(tab.id); }, 18).text_size(15)));
  };
  return v_flex().id("side-tabs").pl(12).pt(2).pb(6).gap(1)
    .child(h_flex().h(28).pl(10).pr(4).gap(6).items_center()
      .child(div().flex_1().text_size(11.5).font_semibold().text_color(t.muted).child("Tabs"))
      .child(button(t, "side-tab-new", svg(icon("plus")).size(12), newTab, 20, "New tab (⌘T)")))
    .children(tabs.length ? tabs.map(row) : [div().px(10).h(26).flex().items_center().text_size(12.5).text_color(t.muted).child("No tabs in this space")]);
}

export const sideButton = (t) => button(t, "side-open", svg(icon("sidebar")).size(16), () => toggleSidebar(), 28, "Sidebar (⌘B)")
  .absolute().top(14).left(lightsRoom()).bg(t.chrome).border(1).border_color(t.border);

export const KEY_QUOTE = "loomr.composer.quote";
export function applyComposerQuote(composer, cx) {
  const q = shared(KEY_QUOTE);
  if (!q?.at || typeof q.text !== "string" || !q.text.trim() || q.at === composer.quoteAt) return false;
  const cur = currentAgent();
  const orchTab = !isOrch(cur) ? spaceTabs().find((tab) => isOrch(leadOf(tab))) : null;
  if (orchTab && composer.quoteSwitchAt !== q.at) {
    composer.quoteSwitchAt = q.at;
    showTab(orchTab);
    return false;
  }
  if (shownScreen() !== "chat") showScreen("chat");
  const target = currentAgent();
  if (target && composer.address !== target.address) composer.box(target);
  if (!composer.address) return false;
  composer.quoteAt = q.at;
  const next = mergeQuoteText(composer.input.value(), q.text);
  composer.setText(next);
  composer.empty = !next.trim();
  composer.input.focus?.();
  try { composer.input.set_selected_range?.({ start: next.length, end: next.length }); } catch {}
  cx?.notify?.();
  return true;
}
export function watchComposerQuote(composer, cx) {
  const q = shared(KEY_QUOTE);
  composer.quoteAt = q?.at && Date.now() - q.at >= 15_000 ? q.at : null;
  composer.quoteSwitchAt = null;
  if (!checking() && cx?.timer?.every) cx.timer.every(80, (c) => applyComposerQuote(composer, c));
}

// Every local Skill for a folder, from `loomr skills`; [] when it is missing or fails.
export async function skillList(cwd) {
  try {
    const r = await exec(await loomrBin(), ["skills", ...(cwd ? ["--cwd", cwd] : []), "--json"], { timeout: 3000 });
    const j = JSON.parse(r.stdout);
    return j.ok ? j.skills : [];
  } catch { return []; }
}
