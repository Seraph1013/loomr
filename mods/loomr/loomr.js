import * as D from "./core/design.js";
import { BAR, CONTROL, ICON_SIZE, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { div, h_flex, v_flex } from "./ui.js";
import { exec, checking, home, run } from "herdr";
import { shared, setShared, spaces, panes } from "./snap.js";
import { spaceTabs, activeSpace, tabAgents, showTab, showAgent, showAgentAnywhere, currentTerminal, currentAgent, tabTerminal, shownScreen, showScreen, icon, sidebarShown, toggleSidebar, barTop, hint, terminalHint, elsewhere } from "./state.js";
import { openTerminal } from "./terminal.js";
import { frame, termOf, isOrch, parentOf, agentBase, leadOf, tabBase, leadById, leadTag, tabOf } from "./leads.js";
import { statusMark, alertMark, lightsRoom } from "./top.js";
import { openMenu, tabItems, renameItem, spaceItems } from "./menu.js";
import { dragger, dropPlace } from "./drag.js";
import { openNewTab, round, spec, iconPath, extras, KEY_FILL } from "./buttons.js";
import { KEY_ON, resourcesButton } from "./resources.js";
import { gateAt, isMarked, loomrName, onWindows, KEY_GUARDED } from "./desk.js";
import { GATE_SHORT, KEY_WORK } from "./core/gate.js";
import { bare, agentTitle, engineOf, treeRows, sideLayout, squadRows, sessionTitle, shellLike, spaceOpen, hasTabs, pickSpace, descendantCounts, lineSlot, linkedKids, strayWorkers, foldTree, foldIcon, foldStatus, mergeQuoteText, LEAD, SIDE_LINE, SIDE_KID_ICON, SIDE_FOLD } from "./core/herd.js";
import { tr } from "./core/i18n.js";

export const SIDE_HEAD_H = BAR;
export const sideHidden = () => !sidebarShown() && !barTop();

const stop = (_e, cx) => cx.stop_propagation();
const button = (t, id, child, action, tip = null) => D.button(div().id(id).when(Boolean(tip), (el) => el.tooltip(tip)), t, { kind: "ghost", icon: true, fn: action }).child(child);
export { openNewTab };

export function sideTools(t) {
  const cur = currentTerminal();
  const b = (id, child, action, _size, tip) => button(t, id, child, action, tip);
  return h_flex().flex_none().items_center().children(extras("侧栏顶部").filter((n) => n !== "收起侧栏").map((n) => {
    if (n === "终端") return cur ? b("terminal", svg(iconPath(spec(n).icon)).size(ICON_SIZE), () => openTerminal(cur), 28, spec(n).label ?? tr("Agent's terminal ({0})", terminalHint())) : null;
    if (n === "资源") return shared(KEY_ON) === true && cur ? resourcesButton(t, cur, b) : null;
    return round(t, n);
  }).filter(Boolean));
}

let strayMemo = { key: [], list: [] };
function strays() {
  const { t, agentBy, orch, cwds } = frame(), work = shared(KEY_WORK), key = [t, agentBy, spaces(), panes(), work];
  if (key.every((k, i) => k === strayMemo.key[i])) return strayMemo.list;
  const shells = new Map(), inTab = (k) => Boolean(agentBy.get(k) && tabOf(agentBy.get(k)));
  for (const s of spaces()) for (const tab of (s.tabs ?? []).filter((x) => !x.settled)) { const at = tabAgents(tab.id).length ? null : tabTerminal(tab); if (at && !isMarked(at)) shells.set(bare(at), { space: s.id, key: `tab:${tab.id}` }); }
  const leadCwds = [...orch].map((id) => cwds[id] || termOf(id)?.cwd).filter(Boolean);
  strayMemo = { key, list: work ? strayWorkers({ work, terms: t, shells, leadCwds, spaces: spaces(), inTab }) : [] };
  return strayMemo.list;
}
export function sideRows(space = activeSpace(), agentsOnly = false) {
  const nodes = [], { t, agentBy } = frame();
  const skip = (a, term) => agentsOnly && shellLike(a, term);
  for (const tab of (space?.tabs ?? []).filter((x) => !x.settled)) {
    const list = tabAgents(tab.id), lead = leadOf(tab, list), home = lead ? bare(lead.address) : `tab:${tab.id}`;
    const lone = lead ? null : tabTerminal(tab), marked = lone && isMarked(lone);
    if (marked) nodes.push({ key: bare(lone), parent: null, orch: true, tab, agent: null, term: termOf(lone), lead: true, waits: true });
    else if (!skip(lead, termOf(lead?.address))) nodes.push({ key: home, parent: parentOf(lead), orch: isOrch(lead), tab, agent: lead, lead: true });
    for (const a of list) if (a !== lead && !skip(a, termOf(a.address))) nodes.push({ key: bare(a.address), parent: parentOf(a), home, tab, agent: a, lead: false });
  }
  if (!agentsOnly) for (const { key, parent, term } of strays().filter((x) => x.space === space?.id && !nodes.some((n) => n.key === x.key))) {
    const a = agentBy.get(key) ?? null;
    nodes.push({ key, parent, ext: true, stray: true, tab: null, agent: a, term, lead: false });
  }
  const settled = new Set((space?.tabs ?? []).filter((x) => x.settled).map((x) => x.id));
  const terms = t.filter((k) => { const a = agentBy.get(bare(k.address)); return !(a && a.space === space?.id && settled.has(a.tab)) && !skip(a, k); });
  const leadCwds = nodes.filter((n) => isOrch(n.agent)).map((n) => {
    const k = termOf(n.key);
    return { key: n.key, cwd: frame().cwds[n.key] || k?.foreground?.cwd || k?.cwd };
  });
  const alive = new Set(t.filter((k) => (k.state ?? "live") === "live").map((k) => bare(k.address)));
  for (const { key, parent, term } of linkedKids(nodes.map((n) => n.key), terms, leadCwds, alive)) {
    const a = agentBy.get(key) ?? null;
    nodes.push({ key, parent, ext: true, tab: a ? tabOf(a) : null, agent: a, term, lead: false });
  }
  return treeRows(nodes);
}

const markedAgent = (id) => shared(KEY_GUARDED)?.agents?.[id] ?? null;
const waitingName = (id, term) => frame().names[id] ?? agentTitle(null, term, { orchestrator: true, cwd: frame().cwds[id] ?? null });
export const KEY_ORCH_MODE = "loomr.side.orchMode";
export const orchMode = () => shared(KEY_ORCH_MODE) === true;
export const toggleOrchMode = () => setShared(KEY_ORCH_MODE, !orchMode());
export function orchSpaces() {
  const { orch, agentBy } = frame(), at = new Set([...orch].map((id) => agentBy.get(id)?.tab)), out = new Map();
  for (const s of spaces()) {
    if (!(s.tabs ?? []).some((x) => !x.settled && at.has(x.id))) continue;
    const squads = squadRows(sideRows(s, true));
    if (squads.length) out.set(s.id, squads);
  }
  return out;
}

export const KEY_SPACES = "loomr.side.spaces", KEY_LEAD_SPACES = "loomr.side.spaces.lead";
const spacesKey = () => (orchMode() ? KEY_LEAD_SPACES : KEY_SPACES);
const startsOpen = (space) => hasTabs(space) || strays().some((x) => x.space === space.id);
export const isSpaceOpen = (space) => spaceOpen(shared(spacesKey()), space, startsOpen(space));
export const setSpaceOpen = (space, open) => setShared(spacesKey(), pickSpace(shared(spacesKey()), space, open, spaces(), startsOpen(space)));

const workOf = (key) => shared(KEY_WORK)?.[key] ?? null;
const rowBlocked = (r) => Boolean(gateAt(r.key)) || workOf(r.key)?.asks === true || (r.agent?.status ?? r.term?.status) === "blocked"
  || (r.lead && r.tab.status === "blocked" && !tabAgents(r.tab.id).some((a) => a.status === "blocked"));
export const blockedKeys = (rows) => new Set(rows.filter(rowBlocked).map((r) => r.key));

const rowStatus = (r) => {
  const work = workOf(r.key), status = (r.lead ? r.tab.status : r.agent?.status ?? r.term?.status) ?? null;
  return gateAt(r.key) || work?.asks ? "blocked" : work?.failed && status !== "working" ? "failed" : status;
};
export const spaceStatus = (rows) => foldStatus(rows.flatMap((r) => { const s = rowStatus(r); return s === "failed" ? ["blocked"] : [s, r.agent?.status]; }));

export const KEY_FOLDED = "loomr.side.folded";
const folded = () => new Set(shared(KEY_FOLDED) ?? []);
export function toggleFold(key) {
  const s = folded();
  s.has(key) ? s.delete(key) : s.add(key);
  setShared(KEY_FOLDED, [...s]);
}
export const foldButton = (t, id, open, tip, toggle) => div().id(id).size(SIDE_FOLD).flex_none().flex().items_center().justify_center()
  .rounded(RADIUS.s).text_color(t.dim).tooltip(tip).hover((s) => s.bg(t.hover).text_color(t.foreground))
  .on_mouse_down("left", stop).on_click((_e, cx) => { cx?.stop_propagation?.(); toggle(); cx?.notify?.(); })
  .child(svg(icon(foldIcon(open))).size(ICON_SIZE));

const tabDrag = dragger("y");
export const cancelTabDrag = (cx) => tabDrag.cancel(cx);
export function dropTab(cx) {
  const d = tabDrag.release(cx), list = d ? spaces().map((s) => (s.tabs ?? []).filter((x) => !x.settled)).find((l) => l.some((x) => x.id === d.id)) ?? [] : [];
  const to = d ? dropPlace(list, d) : -1;
  if (to >= 0) run("tab.move", { id: d.id, index: list[to].index });
}

function openLinked(r) {
  if (r.agent) return showAgentAnywhere(r.agent);
  openTerminal({ address: r.term.address, name: agentTitle(null, r.term) });
}

export function aloneIn(rows) {
  const top = rows.filter((r) => !r.depth && !r.stray);
  return top.length === 1 && top[0].orch && top[0].lead ? top[0] : null;
}
const ROW_PL = { alone: SPACE.s2, top: SPACE.s8, underAlone: SPACE.s4, kid: SPACE.s8 + SPACE.s2 };

export function sideTabs(t, floating = false, space = activeSpace(), rows = sideRows(space), names = null, grab = null) {
  const alone = aloneIn(rows);
  const here = space?.active !== false, enter = () => { if (!here) run("space.select", { id: space.id }); };
  const all = rows, tabs = all.filter((r) => r.lead).map((r) => r.tab), cur = currentAgent();
  const split = new Set(all.filter((r) => !r.lead && !r.ext).map((r) => r.tab.id));
  const kidOn = Boolean(cur) && all.some((r) => !r.lead && !r.ext && r.agent.address === cur.address);
  const shown = foldTree(all, folded()), layout = sideLayout(shown).map((g) => ({ ...g, h: CONTROL.m, gap: g.gap ? SPACE.s1 : 0, pl: g.kid ? (alone ? ROW_PL.underAlone : ROW_PL.kid) : alone ? ROW_PL.alone : ROW_PL.top })), blocked = descendantCounts(all, rowBlocked);
  const under = new Map(all.map((r, i) => [r.key, blocked[i]]));
  const held = tabDrag.shown, mark = held && dropPlace(tabs, held) >= 0 ? held.target : null;
  const slot = (id, l, k, h) => {
    const s = lineSlot(l, h);
    return div().id(`${id}-line-${k}`).relative().w(SIDE_LINE.w).h(h).mr(SIDE_LINE.mr).flex_none()
      .when(Boolean(s.rail), (el) => el.child(div().id(`${id}-rail-${k}`).absolute().left(0).top(s.rail.top).bottom(s.rail.bottom)
        .w(SIDE_LINE.w).border_l(SIDE_LINE.stroke).border_color(t.border)))
      .when(Boolean(s.bend), (el) => el.child(div().id(`${id}-bend-${k}`).absolute().left(0).top(s.bend.top).w(SIDE_LINE.w).h(s.bend.h)
        .border_l(SIDE_LINE.stroke).border_b(SIDE_LINE.stroke).rounded_bl(SIDE_LINE.r).border_color(t.border)));
  };
  const markCol = (id, g, mark) => g.kid
    ? h_flex().id(`${id}-tree`).h_full().flex_none().items_center().children(g.lines.map((l, k) => slot(id, l, k, g.h)))
      .child(h_flex().w(SIDE_KID_ICON).flex_none().justify_center().child(mark))
    : h_flex().w(ICON_SIZE).flex_none().justify_center().child(mark);
  const fold = (id, r) => foldButton(t, `${id}-fold`, !r.collapsed, r.collapsed ? tr("Show workers") : tr("Hide workers"), () => toggleFold(r.key));
  const row = (r, g) => {
    const { tab, agent: a, lead, ext } = r, one = alone && r.key === alone.key ? space : null, own = one ? tabBase(tab, a) : null;
    const id = lead ? `side-tab-${tab.id}` : `side-agent-${r.key}`, kids = lead && split.has(tab.id);
    const gate = gateAt(r.key), alert = alertMark(id, (rowBlocked(r) ? 1 : 0) + (r.collapsed ? under.get(r.key) : 0) + (one ? grab?.left ?? 0 : 0), t, ...(gate && !r.collapsed ? [tr(GATE_SHORT[gate.kind])] : []));
    const on = here && !ext && tab.active && (lead ? !kidOn : cur?.address === a.address);
    const orch = isOrch(a) || r.waits === true;
    const label = one ? one.name : !orch && workOf(r.key) && !a?.pane_name ? workOf(r.key).title : r.waits ? waitingName(r.key, r.term) : lead && !orch && !r.depth ? sessionTitle(tab, a, termOf(a?.address)) : lead ? tabBase(tab, a) : !a ? agentTitle(null, r.term) : ext ? agentTitle(a, r.term, { space: space?.name ?? "" }) : agentBase(a);
    const engine = r.waits ? markedAgent(r.key) : orch ? engineOf(a, termOf(a.address)) : null, tag = leadTag(a), writing = orch && names?.id === r.key;
    const rename = (cx) => names?.open(r.key, leadById(r.key), cx);
    const open = lead ? () => { enter(); showTab(tab, kids ? a?.address : null); } : ext ? () => openLinked(r) : () => { enter(); showAgent(a.address, here ? tab : { ...tab, active: false }); };
    const address = a?.address ?? r.term?.address;
    const menu = one ? () => [...tabItems(tab, { lead: names ? r.key : null, agent: tabAgents(tab.id)[0] ?? null, spaceId: here ? null : space.id, list: tabs }), ...spaceItems(space).map((x, i) => (i ? x : { ...x, sep: true }))] : lead ? () => tabItems(tab, { lead: orch && names ? r.key : null, agent: tabAgents(tab.id)[0] ?? null, spaceId: here ? null : space.id, list: tabs }) : () => [orch && names ? renameItem(r.key) : null, { label: tr("Open terminal"), act: "terminal", args: { address } }];
    return D.row(h_flex().id(id).relative().flex_none(), t, { on, plain: true, ink: g.kid ? t.dim : t.muted }).pl(g.pl)
      .when(g.gap > 0, (el) => el.mb(g.gap))
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .when(held?.id === tab?.id && lead && !one, (el) => el.opacity(0.45))
      .when(Boolean(one && grab?.dim), (el) => el.opacity(0.45)).when(Boolean(one && grab?.line), (el) => el.child(grab?.line))
      .when(lead && mark?.id === tab.id, (el) => el.child(div().id("tab-drop-line").absolute().left(4).right(4).h(NUDGE.edge).bg(t.accent)
        .when(mark.after, (l) => l.bottom(-1.5)).when(!mark.after, (l) => l.top(-1.5))))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); if (writing) return; if (one) grab?.press(e); else if (lead) tabDrag.press(tab.id, e); })
      .on_mouse_move((e, cx) => { if (one) { if (grab?.over(e)) cx.notify?.(); } else if (lead && tabs.some((x) => x.id === tabDrag.held) && tabDrag.over(tab.id, e)) cx.notify?.(); })
      .on_click((e, cx) => { if (writing || tabDrag.shown || (one && grab?.busy())) return; if (orch && names && e?.click_count === 2) rename(cx); else open(); })
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); openMenu(menu(), floating && e?.position ? { x: e.position.x, y: e.position.y } : "pointer"); })
      .child(markCol(id, g, statusMark(one && r.collapsed ? spaceStatus(all) : rowStatus(r), t)))
      .child(writing ? names.field(t) : h_flex().flex_1().min_w(0).gap(SPACE.s2).items_center()
        .child(div().min_w(0).truncate().when(label === LEAD, (el) => el.text_color(t.accent)).child(label))
        .when(Boolean(own) && own !== LEAD && own !== label, (el) => el.child(D.small(div().id(`side-named-${tab?.id}`).min_w(0).flex_shrink(999).truncate(), t, t.muted).child(own)))
        .when(Boolean(engine), (el) => el.child(div().flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(engine)))
        .when(Boolean(tag), (el) => el.child(div().id(`side-tag-${r.key}`).flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(tag))))
      .when(Boolean(workOf(r.key)?.unconfined), (el) => el.child(D.tag(div().id(`side-bare-${r.key}`), t, t.unverified).tooltip(tr("This worker runs without a sandbox: it can write anywhere you can, and an approval in this repo's ledger may not be yours.")).child(tr("Not isolated"))))
      .when(Boolean(alert), (el) => el.child(alert))
      .when(r.count > 0, (el) => el.child(div().id(`${id}-count`).flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(String(r.count))))
      .when(r.count > 0, (el) => el.child(fold(id, r)));
  };
  return v_flex().id(here ? "side-tabs" : `side-tabs-${space.id}`).gap(shown.some((r) => r.depth) ? SIDE_LINE.bridge : SPACE.s1)
    .children(all.length ? shown.map((r, i) => row(r, layout[i])) : [div().pl(ROW_PL.top).pr(SPACE.s3).h(CONTROL.m).flex().items_center().text_size(TYPE.ui.size).text_color(t.muted).child(tr("No tabs in this space"))]);
}

export const sideButton = (t) => button(t, "side-open", svg(icon("sidebar")).size(ICON_SIZE), () => toggleSidebar(), tr("Sidebar ({0})", hint("mod+b")))
  .absolute().top(SPACE.s3).left(lightsRoom()).bg(t.chrome).border(1).border_color(t.border);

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
export function applyFill(composer, cx) {
  const q = shared(KEY_FILL);
  if (!q?.at || q.at === composer.fillAt || !composer.address) return false;
  if (elsewhere(composer.address, composer.onScreen) && Date.now() - q.at <= 10_000) return false;
  composer.fillAt = q.at;
  if (Date.now() - q.at > 10_000) return false;
  const was = composer.input.value(), next = was.trim() ? `${was.replace(/\s+$/, "")}\n${q.text}` : q.text;
  composer.setText(next); composer.empty = !next.trim(); composer.input.focus?.();
  try { composer.input.set_selected_range?.({ start: next.length, end: next.length }); } catch {}
  cx?.notify?.();
  return true;
}
export function watchComposerQuote(composer, cx) {
  const q = shared(KEY_QUOTE);
  composer.quoteAt = q?.at && Date.now() - q.at >= 15_000 ? q.at : null;
  composer.quoteSwitchAt = null;
  composer.fillAt = shared(KEY_FILL)?.at ?? null;
  composer.asks = (c) => { applyComposerQuote(composer, c); applyFill(composer, c); };
  if (!checking() && cx?.timer?.every) cx.timer.every(onWindows() ? 1000 : 80, composer.asks);
}

export async function skillList(cwd) {
  try {
    const r = await exec(loomrName(home()), ["skills", ...(cwd ? ["--cwd", cwd] : []), "--json"], { timeout: 3000 });
    const j = JSON.parse(r.stdout);
    return j.ok ? j.skills : [];
  } catch { return []; }
}
