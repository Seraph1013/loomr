// Native Loomr integration: Lead detection and names, vertical sidebar tabs & tools, composer quote bridge, and local skills.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, terminals, agents, spaces, openOverlay, exec, checking, run } from "herdr";
import { spaceTabs, activeSpace, tabAgents, showTab, showAgent, showAgentAnywhere, openTerminal, currentTerminal, currentAgent, shownScreen, showScreen, icon, sidebarShown, toggleSidebar } from "./state.js";
import { statusMark, alertMark, lightsRoom } from "./top.js";
import { openMenu, tabItems, renameItem } from "./menu.js";
import { KEY_ON, resourcesButton } from "./resources.js";
import { setting } from "./config.js";
import { pureFor, orchestrators, readMarkers, repeatTags, bare, agentTitle, tabTitle, engineOf, treeRows, sideLayout, sideSections, sessionsLabel, sessionTitle, shellLike, spaceOpen, pickSpace, descendantCounts, lineSlot, linkedKids, foldTree, foldMark, mergeQuoteText, LEAD, SIDE_LINE, SIDE_ICON, SIDE_KID_ICON, SIDE_PL } from "./pure.js";

export const SIDE_HEAD_H = 56;
const KEY_GUARDED = "loomr.guarded";
// Every marker as "<file name>\t<json>" (pure.js readMarkers).
const GUARD_SH = 'd="${FEED_FILE:+$(dirname "$FEED_FILE")}"; awk \'FNR == 1 { f = FILENAME; sub(/.*\\//, "", f) } { print f "\\t" $0 }\' "${d:-$HOME/loomr/.state}"/orchestrators/* 2>/dev/null; true';

const NO_MARKS = { at: 0, ids: [], names: {} };
let reading = 0;
// Reads the markers now; an answer that a later read or a rename overtook is dropped.
function readGuard(g) {
  const turn = ++reading;
  setShared(KEY_GUARDED, { at: Date.now(), ids: g?.ids ?? [], names: g?.names ?? {} });
  return exec("sh", ["-c", GUARD_SH], { timeout: 3000 }).then((r) => {
    if (turn !== reading) return;
    const { ids, names } = readMarkers(r.stdout);
    setShared(KEY_GUARDED, { at: Date.now(), ids: [...ids], names });
  }, () => {});
}
function guarded() {
  const g = shared(KEY_GUARDED);
  if (!checking() && (!g?.names || Date.now() - g.at > 30_000)) readGuard(g);
  return g ?? NO_MARKS;
}

// Names a live Lead ("" for its default again) through the CLI, which owns the marker format and is what the web calls too.
// null when saved, else why not.
export async function renameLead(id, name) {
  let r;
  try { r = await exec("loomr", ["lead", "rename", id, "--name", name, "--json"], { timeout: 8000 }); }
  catch (e) { return String(e?.message ?? e); }
  if (r?.code !== 0) return String(r?.stderr || r?.stdout || "loomr did not answer").trim().split("\n")[0];
  const g = shared(KEY_GUARDED) ?? NO_MARKS, { [id]: _old, ...names } = g.names ?? {};
  await readGuard({ ...g, names: name ? { ...names, [id]: name } : names });
  return null;
}

let memo = { a: null, t: null, g: null, byAddr: new Map(), agentBy: new Map(), orch: new Set(), names: {} };
function frame() {
  const a = agents() ?? [], t = terminals?.() ?? [], g = guarded();
  if (memo.a !== a || memo.t !== t || memo.g !== g) {
    const byAddr = new Map(t.map((k) => [bare(k.address), k]));
    memo = { a, t, g, byAddr, agentBy: new Map(a.map((x) => [bare(x.address), x])), orch: orchestrators(a, t, new Set(g.ids)), names: g.names ?? {} };
  }
  return memo;
}
const termOf = (address) => frame().byAddr.get(bare(address)) ?? null;
export const isOrch = (a) => Boolean(a) && frame().orch.has(bare(a.address));
const parentOf = (a) => { const p = termOf(a?.address)?.parent; return p ? bare(p) : null; };
export const pureOn = (address) => address != null && pureFor(frame().orch.has(bare(address)), setting("orchestrator_mode"));
// The custom name of a Lead (its marker's), or null.
export const leadName = (a) => (isOrch(a) ? frame().names[bare(a.address)] ?? null : null);
const agentBase = (a) => leadName(a) ?? agentTitle(a, termOf(a.address), { orchestrator: isOrch(a) });
// A tab's lead agent: its Lead, else an agent whose parent is not in the same tab, else the first.
const leadOf = (tab, l = tabAgents(tab.id)) =>
  l.find(isOrch) ?? l.find((a) => !l.some((b) => bare(b.address) === parentOf(a))) ?? l[0] ?? null;
const tabBase = (tab, a = leadOf(tab)) => leadName(a) ?? tabTitle(tab, a, termOf(a?.address), { orchestrator: isOrch(a) });
// { id: "#n" } for the Leads of one workspace that read the same: one label, and one engine while nobody named them.
let tagMemo = { f: null, s: null, tags: {} };
function leadTags() {
  const f = frame(), s = spaces();
  if (tagMemo.f === f && tagMemo.s === s) return tagMemo.tags;
  const leads = [...f.orch].map((id) => {
    const a = f.agentBy.get(id), tab = tabOf(a), label = tab && leadOf(tab) === a ? tabBase(tab, a) : agentBase(a);
    return { id, space: a.space, label: leadName(a) ? [label] : [label, engineOf(a, termOf(a.address))] };
  });
  tagMemo = { f, s, tags: repeatTags(leads) };
  return tagMemo.tags;
}
// What leadname.js needs to open a Lead's field, or null when that terminal is no live Lead.
export function leadById(id) { const a = frame().agentBy.get(bare(id)); return isOrch(a) ? { name: leadName(a) ?? "", engine: engineOf(a, termOf(a.address)) } : null; }
const leadTag = (a) => (isOrch(a) ? leadTags()[bare(a.address)] ?? null : null);
const tagged = (label, a) => { const tag = leadTag(a); return tag ? `${label} ${tag}` : label; };
export const agentLabel = (a) => tagged(agentBase(a), a);
export const tabLabelOf = (tab) => tagged(tabBase(tab), leadOf(tab));
export const sideHidden = () => !sidebarShown();

const stop = (_e, cx) => cx.stop_propagation();
const button = (t, id, child, action, size = 26, tip = null) => div().id(id).when(Boolean(tip), (el) => el.tooltip(tip)).size(size).flex_none()
  .flex().items_center().justify_center().rounded(size / 2).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
  .on_mouse_down("left", stop).on_click(action).child(child);
export const openNewTab = () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 });

export function sideTools(t) {
  const cur = currentTerminal();
  const b = (id, child, action, _size, tip) => button(t, id, child, action, 28, tip);
  return h_flex().flex_none().gap(2).items_center()
    .when(Boolean(cur), (el) => el.child(b("terminal", svg(icon("terminal")).size(15), () => openTerminal(cur), 28, "Agent's terminal (⌃`)")))
    .when(shared(KEY_ON) === true && Boolean(cur), (el) => el.child(resourcesButton(t, cur, b)));
}

// A space's (the active one's) tabs and agents as a parent → child tree (HC `parent`): one row per tab (its lead agent)
// and one per other agent of a tab, so a worker in its parent's tab shows under it too. Then every live terminal
// whose parent chain leads to one of those rows but whose own tab is elsewhere (`ext`: a worker in a sibling
// worktree's space, or a terminal with no tab), at any depth. A terminal in a settled tab of this space stays out.
// `agentsOnly`: no shells.
export function sideRows(space = activeSpace(), agentsOnly = false) {
  const nodes = [], { t, agentBy } = frame();
  const skip = (a, term) => agentsOnly && shellLike(a, term);
  for (const tab of (space?.tabs ?? []).filter((x) => !x.settled)) {
    const list = tabAgents(tab.id), lead = leadOf(tab, list), home = lead ? bare(lead.address) : `tab:${tab.id}`;
    if (!skip(lead, termOf(lead?.address))) nodes.push({ key: home, parent: parentOf(lead), orch: isOrch(lead), tab, agent: lead, lead: true });
    for (const a of list) if (a !== lead && !skip(a, termOf(a.address))) nodes.push({ key: bare(a.address), parent: parentOf(a), home, tab, agent: a, lead: false });
  }
  const settled = new Set((space?.tabs ?? []).filter((x) => x.settled).map((x) => x.id));
  const terms = t.filter((k) => { const a = agentBy.get(bare(k.address)); return !(a && a.space === space?.id && settled.has(a.tab)) && !skip(a, k); });
  for (const { key, parent, term } of linkedKids(nodes.map((n) => n.key), terms)) {
    const a = agentBy.get(key) ?? null;
    nodes.push({ key, parent, ext: true, tab: a ? tabOf(a) : null, agent: a, term, lead: false });
  }
  return treeRows(nodes);
}
const tabOf = (a) => spaces().flatMap((s) => s.tabs ?? []).find((x) => x.id === a.tab) ?? null;

// Lead mode, the web rail's switch: the sidebar shows only the workspaces with a live Lead, and in them only the Leads and
// their workers. Off by default; shared() outlives a restart, and the peek window reads the same value. It changes what is
// drawn and nothing else, so turning it off brings the whole directory back with its folds. (The setting "Quiet Lead chat",
// `orchestrator_mode`, is another thing: it folds noise in a Lead's chat.)
export const KEY_ORCH_MODE = "loomr.side.orchMode";
export const orchMode = () => shared(KEY_ORCH_MODE) === true;
export const toggleOrchMode = () => setShared(KEY_ORCH_MODE, !orchMode());
// The workspaces with a live Lead: space id → its squads' rows (a Lead, then what runs under it, wherever its tab is).
export function orchSpaces() {
  const { orch, agentBy } = frame(), at = new Set([...orch].map((id) => agentBy.get(id)?.tab)), out = new Map();
  for (const s of spaces()) {
    if (!(s.tabs ?? []).some((x) => !x.settled && at.has(x.id))) continue;
    const { squads } = sideSections(sideRows(s, true));
    if (squads.length) out.set(s.id, squads);
  }
  return out;
}

// The workspaces somebody folded or opened against the default (pure.js spaceOpen), kept apart for Lead mode and the full
// directory, so a fold in one never changes the other.
export const KEY_SPACES = "loomr.side.spaces", KEY_LEAD_SPACES = "loomr.side.spaces.lead";
const spacesKey = () => (orchMode() ? KEY_LEAD_SPACES : KEY_SPACES);
export const isSpaceOpen = (space) => spaceOpen(shared(spacesKey()), space);
export const setSpaceOpen = (space, open) => setShared(spacesKey(), pickSpace(shared(spacesKey()), space, open, spaces()));

// Whether a row of sideRows waits for the human. A tab's status covers every agent in it, so a tab row answers for another
// agent only when that one has no blocked row of its own.
const rowBlocked = (r) => (r.agent?.status ?? r.term?.status) === "blocked"
  || (r.lead && r.tab.status === "blocked" && !tabAgents(r.tab.id).some((a) => a.status === "blocked"));
// The keys of the blocked rows in `rows`.
export const blockedKeys = (rows) => new Set(rows.filter(rowBlocked).map((r) => r.key));

// Subtrees hidden in the sidebar (row keys, and "sessions:<space id>" for a workspace's Sessions section), shared by the docked
// sidebar and its peek window. Default: none.
export const KEY_FOLDED = "loomr.side.folded";
const folded = () => new Set(shared(KEY_FOLDED) ?? []);
export function toggleFold(key) {
  const s = folded();
  s.has(key) ? s.delete(key) : s.add(key);
  setShared(KEY_FOLDED, [...s]);
}
export const sessionsKey = (space) => `sessions:${space?.id}`;

// An ext row's click: that agent in its own space and tab; a terminal with no agent opens its terminal window.
function openLinked(r) {
  if (r.agent) return showAgentAnywhere(r.agent);
  openTerminal({ address: r.term.address, name: agentTitle(null, r.term) });
}

// The rows under an open workspace: `rows`, its sideRows, or in Lead mode its squads alone (orchSpaces).
// `names`: the sidebar's leadname.js, which writes a Lead's name in its row; a double click or the row's menu starts it.
export function sideTabs(t, floating = false, space = activeSpace(), rows = sideRows(space), names = null) {
  const here = space?.active !== false, enter = () => { if (!here) run("space.select", { id: space.id }); };
  const all = rows, tabs = all.filter((r) => r.lead).map((r) => r.tab), cur = currentAgent();
  const split = new Set(all.filter((r) => !r.lead && !r.ext).map((r) => r.tab.id));
  const kidOn = Boolean(cur) && all.some((r) => !r.lead && !r.ext && r.agent.address === cur.address);
  const { squads, sessions, count } = sideSections(all), fold = folded(), shut = fold.has(sessionsKey(space));
  // A child's tree prefix, inline before its mark: one slot per level, as tall as the row. A "│" or "├" slot's rail
  // runs the whole row and on into the next, so consecutive children join with no gap; the bend of "├" / "└" ends at
  // the mark in a rounded ╰. Lines only reach up across the gap between rows: a top row draws none, and none enters it.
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
    : h_flex().w(SIDE_ICON).flex_none().justify_center().child(mark);
  // `under`: the blocked rows a fold of this row hides.
  const row = (r, g, session, under) => {
    const { tab, agent: a, lead, ext } = r;
    const id = lead ? `side-tab-${tab.id}` : `side-agent-${r.key}`, kids = lead && split.has(tab.id);
    const alert = alertMark(id, (rowBlocked(r) ? 1 : 0) + (r.collapsed ? under : 0), t);
    const on = here && !ext && tab.active && (lead ? !kidOn : cur?.address === a.address);
    const orch = isOrch(a);
    // An ext row is named against this space: its worktree folder may be its own space's name, and tells it apart here.
    const label = lead && session && !orch && !r.depth ? sessionTitle(tab, a, termOf(a?.address)) : lead ? tabBase(tab, a) : !a ? agentTitle(null, r.term) : ext ? agentTitle(a, r.term, { space: space?.name ?? "" }) : agentBase(a);
    const engine = orch ? engineOf(a, termOf(a.address)) : null, tag = leadTag(a), writing = orch && names?.id === r.key;
    const rename = (cx) => names?.open(r.key, leadById(r.key), cx);
    const open = lead ? () => { enter(); showTab(tab, kids ? a.address : null); } : ext ? () => openLinked(r) : () => { enter(); showAgent(a.address, here ? tab : { ...tab, active: false }); };
    const address = a?.address ?? r.term?.address;
    const menu = lead ? () => tabItems(tab, { lead: orch && names ? r.key : null, agent: tabAgents(tab.id)[0] ?? null, spaceId: here ? null : space.id, list: tabs }) : () => [orch && names ? renameItem(r.key) : null, { label: "Open terminal", act: "terminal", args: { address } }];
    const toggle = div().id(`${id}-fold`).flex_none().h(18).px(6).flex().items_center().rounded(9).text_size(11).text_color(t.dim)
      .tooltip(r.collapsed ? "Show workers" : "Hide workers").hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click((_e, cx) => { cx?.stop_propagation?.(); toggleFold(r.key); cx?.notify?.(); })
      .child(foldMark(r.count, r.collapsed));
    return h_flex().id(id).relative().flex_none().h(g.h).pl(g.pl).pr(12).gap(9).items_center().rounded(Math.floor(g.h / 2)).text_size(g.font)
      .when(g.gap > 0, (el) => el.mb(g.gap))
      .text_color(on ? t.foreground : g.kid ? t.dim : t.muted).when(on, (el) => el.bg(t.selected).font_weight(600))
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click((e, cx) => { if (writing) return; if (orch && names && e?.click_count === 2) rename(cx); else open(); })
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); openMenu(menu(), floating && e?.position ? { x: e.position.x, y: e.position.y } : "pointer"); })
      .child(markCol(id, g, statusMark(lead ? tab.status : a?.status ?? r.term?.status ?? null, t)))
      .child(writing ? names.field(t) : h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().min_w(0).truncate().when(orch, (el) => el.font_weight(600).text_color(label === LEAD ? t.accent : t.foreground)).child(label))
        .when(orch && label !== LEAD, (el) => el.child(div().id(`side-orch-${lead ? tab.id : r.key}`).flex_none().h(16).px(6).flex().items_center().rounded(8).border(1).border_color(t.accent).text_color(t.accent).text_size(10.5).font_weight(600).child(LEAD)))
        .when(Boolean(engine), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(engine)))
        .when(Boolean(tag), (el) => el.child(div().id(`side-tag-${r.key}`).flex_none().text_size(11).text_color(t.muted).child(tag))))
      .when(Boolean(alert), (el) => el.child(alert))
      .when(r.count > 0, (el) => el.child(toggle));
  };
  const list = (part, session) => {
    const shown = foldTree(part, fold), layout = sideLayout(shown), n = descendantCounts(part, rowBlocked), under = new Map(part.map((r, i) => [r.key, n[i]]));
    return shown.map((r, i) => row(r, layout[i], session, under.get(r.key)));
  };
  const hidden = shut ? alertMark(`sessions-${space.id}`, blockedKeys(sessions).size, t) : null;
  // The Sessions header: click folds the regular tabs away and back ("Sessions (N) ▾" / "▸").
  const head = h_flex().id(here ? "side-sessions" : `side-sessions-${space.id}`).h(28).pl(SIDE_PL).pr(12).gap(9).items_center().rounded(14)
    .when(squads.length > 0, (el) => el.mt(8))
    .text_size(11.5).font_semibold().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(shut ? "Show sessions" : "Hide sessions")
    .on_mouse_down("left", stop).on_click((_e, cx) => { cx?.stop_propagation?.(); toggleFold(sessionsKey(space)); cx?.notify?.(); })
    .child(div().flex_1().min_w(0).truncate().child(sessionsLabel(count, shut)))
    .when(Boolean(hidden), (el) => el.child(hidden));
  const kids = [...list(squads, false), ...(count ? [head, ...(shut ? [] : list(sessions, true))] : [])];
  return v_flex().id(here ? "side-tabs" : `side-tabs-${space.id}`).pl(12).pt(2).pb(6).gap(SIDE_LINE.bridge)
    .children(all.length ? kids : [div().px(SIDE_PL).h(26).flex().items_center().text_size(12.5).text_color(t.muted).child("No tabs in this space")]);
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
    const r = await exec("loomr", ["skills", ...(cwd ? ["--cwd", cwd] : []), "--json"], { timeout: 3000 });
    const j = JSON.parse(r.stdout);
    return j.ok ? j.skills : [];
  } catch { return []; }
}
