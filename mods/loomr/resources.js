import * as D from "./core/design.js";
import { BAR, CONTROL, ICON_SIZE, MOTION, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, shared, setShared, openOverlay, closeOverlay, exec, window } from "herdr";
import { theme } from "./paper.js";
import { currentAgent, machineOf, hint, icon, showScreen, sidebarShown, keysAt, keysBack, KEY_WIN_H, KEY_WIN_W } from "./state.js";
import { bare } from "./core/herd.js";
import * as sidecar from "./sidecar.js";
import { GUTTER, columnWidth } from "./estimate.js";
import { isFullPath, isWinPath } from "./core/path.js";
import { tr, trn } from "./core/i18n.js";

export const KEY_DATA = "flockbook.res.data";
export const KEY_ON = "flockbook.res.on";
export const KEY_OPEN = "flockbook.res.open";
export const KEY_RUN = "flockbook.res.run";
export const KEY_SCOPE = "flockbook.res.scope";
export const KEY_JUMP = "flockbook.res.jump";
export const KEY_COLLAPSED = "flockbook.res.collapsed";
export { KEY_WIN_W };
export const KEY_SIDE_W = "loomr.sidebar.width";
export const seenKey = (t) => `flockbook.res.seen.${t}`;
export const removedKey = (t) => `flockbook.res.removed.${t}`;
export const term = bare;

export const RES_MS = 5000;
export const CACHE_MAX = 8;
export const ROW_LIMIT = 30;
export const PANEL_W = 320;
export const READ_GAP = 24;
export const NARROW_W = 720;
const GAP = 12, TOP = 60;
export const RES_TOP = TOP;
export const KEY_FIND_ON = "loomr.find.on";
export const FIND_PILL_H = CONTROL.m;
export const INPUT_GUESS = 160;
const MIN_PANEL = 260;
export const KEY_INPUT_H = "loomr.input.height";
const INPUT_W = 800, INPUT_SIDE = 16;
const REFIT_PX = 8;
export const KEY_FRAME = "flockbook.res.frame";
export const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const GROUPS = [
  { id: "markdown", label: "Markdown", kinds: ["doc"], exts: ["md"], icon: "doc" },
  { id: "web", label: "Web pages", kinds: ["doc"], exts: ["html", "htm"], icon: "globe" },
  { id: "pdfs", label: "PDFs", kinds: ["doc"], exts: ["pdf"], icon: "file-text" },
  { id: "images", label: "Images", kinds: ["doc"], exts: ["png", "svg"], icon: "image" },
  { id: "otherdocs", label: "Other docs", kinds: ["doc"], icon: "doc" },
  { id: "artifacts", label: "Artifacts", kinds: ["artifact"] },
  { id: "github", label: "PRs & CI", kinds: ["pr", "issue", "ci"] },
  { id: "commands", label: "Commands", kinds: ["cmd"] },
  { id: "links", label: "Links", kinds: ["link", "local"] },
];
export const ACT_ICONS = { jump: "message", copy: "copy", remove: "eye-off" };
const ICON = { doc: "doc", artifact: "grid", pr: "branch", issue: "branch", ci: "refresh", local: "terminal", link: "link", cmd: "terminal" };
export const OPENS = ["md", "html", "htm", "pdf", "png", "svg"];

export function extOf(target) {
  const name = String(target ?? "").split(/[\\/]/).pop();
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}
const BY_EXT = new Map(GROUPS.flatMap((g) => (g.exts ?? []).map((x) => [x, g.id])));
const BY_KIND = new Map(GROUPS.filter((g) => !g.exts && g.id !== "otherdocs").flatMap((g) => g.kinds.map((k) => [k, g.id])));
export function groupOf(item) {
  if (item?.kind === "doc") return BY_EXT.get(extOf(item.target)) ?? "otherdocs";
  return BY_KIND.get(item?.kind) ?? null;
}
const GROUP_ICON = new Map(GROUPS.map((g) => [g.id, g.icon]));
const iconOf = (item) => (item.kind === "doc" ? GROUP_ICON.get(groupOf(item)) : ICON[item.kind]) ?? "link";

const byNewest = (a, b) => (b.last_ts ?? -Infinity) - (a.last_ts ?? -Infinity);

const HELPER_HINT = { remote_helper_outdated: "old", remote_helper_missing: "missing" };
export function applyAnswer(prev, terminal, answer, at = Date.now()) {
  const code = answer?.error?.code;
  const hint = HELPER_HINT[code] ?? (code === "usage" && machineOf(terminal) ? "old" : undefined);
  if (hint) return prev?.terminal === terminal && prev.error === hint ? prev : { terminal, cursor: null, items: [], at, error: hint };
  if (code === "read") return prev?.terminal === terminal && (prev.items.length || prev.loading || prev.error === "unreadable") ? prev : { terminal, cursor: null, items: [], at, error: "unreadable" };
  if (answer?.error || !answer?.end) return prev ?? null;
  const lines = (answer.lines ?? []).filter((l) => l.type === "res" && l.id);
  const full = answer.end.full !== false || !prev || prev.terminal !== terminal;
  if (full && !lines.length && (answer.end.cursor ?? null) === null) {
    return prev?.terminal === terminal && prev.error === "nolog" ? prev : { terminal, cursor: null, items: [], at, error: "nolog" };
  }
  const more = answer.end.more === true && answer.end.size > 0 ? { loading: { read: Number(answer.end.read) || 0, size: Number(answer.end.size) } } : {};
  if (!full && !lines.length) {
    const cursor = answer.end.cursor ?? null;
    return cursor === prev.cursor && !prev.error && !prev.loading ? prev : { terminal, cursor, items: prev.items, at };
  }
  let items;
  if (full) items = lines;
  else {
    const by = new Map(prev.items.map((i) => [i.id, i]));
    for (const l of lines) by.set(l.id, l);
    items = [...by.values()];
  }
  items = items.map(({ type: _t, ...rest }) => rest).sort(byNewest);
  return { terminal, cursor: answer.end.cursor ?? null, items, at, ...more };
}

export function sameItems(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    const kx = Object.keys(x);
    if (kx.length !== Object.keys(y).length) return false;
    for (const k of kx) {
      if (x[k] === y[k]) continue;
      if (typeof x[k] !== "object" || JSON.stringify(x[k]) !== JSON.stringify(y[k])) return false;
    }
  }
  return true;
}

export const newest = (items) => (items ?? []).reduce((m, i) => Math.max(m, i.last_ts ?? 0), 0);

export function removedOf(list) {
  return (Array.isArray(list) ? list : []).map((r) => (typeof r === "string" ? { id: r, last_ts: null } : r)).filter((r) => r?.id);
}

export function isRemoved(item, removed) {
  const r = removed.find((x) => x.id === item.id);
  return Boolean(r) && (r.last_ts === null || r.last_ts === undefined || (item.last_ts ?? 0) <= r.last_ts);
}

export function visible(items, removed) {
  const rm = removedOf(removed);
  return (items ?? []).filter((i) => !isRemoved(i, rm));
}

export const isNew = (item, seen) => seen !== null && seen !== undefined && (item.last_ts ?? 0) > seen;

export function badgeCount(items, seen, removed) {
  return visible(items, removed).filter((i) => isNew(i, seen)).length;
}

export function grouped(items) {
  const by = new Map(GROUPS.map((g) => [g.id, []]));
  for (const i of items) by.get(groupOf(i))?.push(i);
  return GROUPS.map((g) => ({ ...g, items: by.get(g.id) })).filter((g) => g.items.length);
}

export function layoutGroups(items, collapsed = [], expanded = [], limit = ROW_LIMIT) {
  const folded = new Set(Array.isArray(collapsed) ? collapsed : []), open = new Set(expanded ?? []);
  return grouped(items).map((g) => {
    if (folded.has(g.id)) return { ...g, collapsed: true, shown: [], rest: 0 };
    const shown = open.has(g.id) ? g.items : g.items.slice(0, limit);
    return { ...g, collapsed: false, shown, rest: g.items.length - shown.length };
  });
}

export function toggleGroup(id) {
  const now = Array.isArray(shared(KEY_COLLAPSED)) ? shared(KEY_COLLAPSED) : [];
  setShared(KEY_COLLAPSED, now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return tr("{0}m", Math.floor(s / 60));
  if (s < 86400) return tr("{0}h", Math.floor(s / 3600));
  return tr("{0}d", Math.floor(s / 86400));
}

export function openPlan(item, address, platform = window()?.platform) {
  if (!item) return { why: tr("Nothing to open.") };
  if (item.kind === "cmd") return typeof item.target === "string" && item.target ? { copy: item.target } : { why: tr("Nothing to copy.") };
  if (item.kind !== "doc") {
    return /^https?:\/\//i.test(item.target ?? "") ? { url: item.target } : { why: tr("Only web addresses open from here.") };
  }
  const path = String(item.target ?? "");
  const m = machineOf(address);
  if (m) return { why: tr("This file is on {0}. Open it there.", m) };
  const win = platform === "windows";
  if (win ? !isWinPath(path) : !path.startsWith("/")) return { why: tr("Not a full path.") };
  const ext = (path.split(win ? /[\\/]/ : "/").pop().split(".").pop() ?? "").toLowerCase();
  if (!OPENS.includes(ext)) return { why: tr("Flockbook does not open this kind of file.") };
  if (item.exists !== true) return { why: tr("File not found.") };
  return win ? { cmd: "rundll32.exe", args: ["url.dll,FileProtocolHandler", path] } : { cmd: platform === "macos" ? "open" : "xdg-open", args: [path] };
}

export async function openItem(item, address, cx, run = exec) {
  const p = openPlan(item, address);
  if (p.url) { cx?.open_url?.(p.url); return p; }
  if (p.copy) { cx?.write_to_clipboard?.(p.copy); return p; }
  if (!p.cmd) return p;
  if (!(await sidecar.hasCommand("open-check"))) return { why: tr("Update the Flockbook helper to open files.") };
  const a = await sidecar.openCheck(p.args.at(-1));
  const o = a.lines?.find((l) => l.type === "openable");
  if (a.error || !o) return { why: a.error?.message ?? tr("Could not look at the file.") };
  if (o.ok !== true || typeof o.path !== "string" || !isFullPath(o.path)) return { why: o.why || tr("Flockbook does not open this file.") };
  const plan = { cmd: p.cmd, args: [...p.args.slice(0, -1), o.path] };
  run(plan.cmd, plan.args);
  return plan;
}

export function removeItem(item, terminal) {
  const list = removedOf(shared(removedKey(terminal))).filter((r) => r.id !== item.id);
  list.push({ id: item.id, last_ts: item.last_ts ?? null });
  setShared(removedKey(terminal), list);
}

export function jumpTo(item, terminal) {
  setShared(KEY_JUMP, { terminal, row: item.row, at: Date.now() });
  showScreen("chat");
}

const cache = new Map();
function remember(d) {
  cache.delete(d.terminal); cache.set(d.terminal, d);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}
export function putData(d) {
  remember(d);
  const s = { terminal: d.terminal, cursor: d.cursor ?? null, count: d.items?.length ?? 0, at: d.at, v: (shared(KEY_DATA)?.v ?? 0) + 1 };
  if (d.error) s.error = d.error;
  setShared(KEY_DATA, s);
}

export function dataFor(address) {
  return address ? cache.get(term(address)) ?? null : null;
}

export function badgeFor(address) {
  const d = dataFor(address);
  if (!d) return 0;
  const t = term(address);
  return badgeCount(d.items, shared(seenKey(t)), shared(removedKey(t)));
}

export const BUSY_MS = 15000;
export const PART_MS = 60000;
export const CHUNK = 8 * 1024 * 1024;
let busy = 0, busyAt = 0, busyMs = BUSY_MS, last = 0, lastT = null, wantFull = false;
export const forgetResources = () => { busy = 0; busyAt = 0; busyMs = BUSY_MS; last = 0; lastT = null; wantFull = false; };
export const forgetCache = () => cache.clear();
export async function pollResources(cx, force = false, full = false) {
  const address = currentAgent()?.address ?? null;
  if (!address) return;
  if (busy && Date.now() - busyAt < busyMs) { if (full) wantFull = true; return; }
  if (full) wantFull = false;
  const t = term(address);
  let was = cache.get(t) ?? null;
  if (!force && was && lastT === t && Date.now() - last < RES_MS) return;
  const mine = Date.now(); busy = mine; busyAt = mine; busyMs = BUSY_MS; last = mine; lastT = t;
  try {
    const on = await sidecar.hasCommand("resources");
    if (busy !== mine) return;
    if (shared(KEY_ON) !== on) { setShared(KEY_ON, on); cx?.notify?.(); }
    if (!on) return;
    let since = was && (!full || was.loading) ? was.cursor : null;
    for (;;) {
      busyMs = since && was?.loading ? PART_MS : BUSY_MS;
      const r = await sidecar.resources(address, since, CHUNK);
      if (busy !== mine) return;
      const next = applyAnswer(since ? was : null, t, r);
      if (!next) return;
      if (!next.error && (next.items.length || !next.loading) && (shared(seenKey(t)) === undefined || shared(seenKey(t)) === null)) setShared(seenKey(t), newest(next.items));
      if (!was || (was.error ?? null) !== (next.error ?? null) || was.loading?.read !== next.loading?.read || !sameItems(was.items, next.items)) {
        putData(next); cx?.notify?.();
      } else if (next !== was) remember(next);
      else remember(was);
      if (!next.loading || next === was || term(currentAgent()?.address) !== t) return;
      if (was?.loading && next.cursor === was.cursor && next.loading.read <= was.loading.read) return;
      was = next; since = next.cursor; busyAt = Date.now(); last = busyAt;
    }
  } finally {
    if (busy === mine) busy = 0;
    if (wantFull && !busy) { wantFull = false; await pollResources(cx, true, true); }
  }
}

export function placement(winW, winH, _count = 0, _groups = 0, paneW = winW, inputH = 0, findOn = false) {
  const h = winH > 0 ? winH : 800;
  const w = winW > 0 ? winW : 1200;
  const pane = paneW > 0 ? Math.min(paneW, w) : w;
  const bottom = h - (inputH > 0 ? inputH : INPUT_GUESS) - GAP;
  if (w < NARROW_W) return { at: { x: Math.max(0, w - PANEL_W), y: 0 }, width: PANEL_W, height: Math.max(80, bottom), drawer: true, right: 0 };
  const r = readingLayout(pane, null);
  const room = w - (w - pane + r.left + r.width) - READ_GAP - GAP;
  const width = room >= MIN_PANEL ? Math.min(PANEL_W, room) : PANEL_W;
  const top = TOP + (findOn && room >= MIN_PANEL ? FIND_PILL_H + GAP : 0);
  const height = Math.max(80, bottom - top);
  return { at: { x: Math.max(0, w - GAP - width), y: top }, width, height, drawer: false, right: width + GAP };
}

export function findColumn(paneW) {
  const pane = paneW > 0 ? paneW : 0;
  if (!pane || pane < NARROW_W) return null;
  const r = readingLayout(pane, null);
  const room = pane - r.left - r.width - READ_GAP - GAP;
  if (room < MIN_PANEL) return null;
  return { y: TOP, right: GAP, width: Math.min(PANEL_W, room) };
}

export const openFrame = () => (panelOpen() ? shared(KEY_FRAME) ?? null : null);

export function readingLayout(paneW, _frame = null) {
  const w = paneW || 800;
  const width = columnWidth(w);
  const a = w - 2 * INPUT_SIDE;
  return { inset: 0, left: Math.max(GUTTER, Math.floor((w - width) / 2)), width, composerRight: INPUT_SIDE + (a + Math.min(INPUT_W, a)) / 2 };
}

export function needsRefit(prev, next, inside = false) {
  if (!prev || !next) return false;
  if (prev.drawer !== next.drawer || prev.at?.x !== next.at?.x || prev.at?.y !== next.at?.y || prev.width !== next.width) return true;
  const d = (next.height ?? 0) - (prev.height ?? 0);
  if (Math.abs(d) < REFIT_PX) return false;
  return d > 0 || !inside;
}

export function placeNow() {
  const paneW = shared(KEY_WIN_W) ?? 0;
  const winW = paneW + (sidebarShown() ? shared(KEY_SIDE_W) ?? 0 : 0);
  return placement(winW, shared(KEY_WIN_H) ?? 0, 0, 0, paneW, shared(KEY_INPUT_H) ?? 0, Boolean(shared(KEY_FIND_ON)));
}

function openPanel(p, extra = {}, old = null) {
  if (shared(KEY_RUN) !== RUN) setShared(KEY_RUN, RUN);
  setShared(KEY_FRAME, p);
  const id = openOverlay({ mod: "loomr", props: { view: "resources", drawer: p.drawer, ...extra }, kind: "window", frame: "none",
    at: p.at, width: p.width, height: p.height });
  setShared(KEY_OPEN, id);
  if (old && old !== id) closeOverlay(old);
}

export const panelOpen = () => Boolean(shared(KEY_OPEN)) && shared(KEY_RUN) === RUN;

export function resourcesButton(t, cur, button) {
  const on = panelOpen(), n = badgeFor(cur.address);
  return button("resources", svg(icon("link")).size(ICON_SIZE), () => toggleResources(), 30, tr("Resources ({0})", hint("mod+shift+r"))).relative()
    .when(on, (b) => b.bg(t.selected).text_color(t.foreground))
    .when(n > 0, (b) => b.child(div().id("resources-badge").absolute().top(2).right(1).min_w(ICON_SIZE).h(ICON_SIZE).px(SPACE.s1).rounded_full().flex().items_center().justify_center()
      .bg(t.accent).text_color(t.on_accent).text_size(TYPE.meta.size).line_height(TYPE.meta.line).font_weight(600).child(n > 99 ? "99+" : String(n))));
}

export function toggleResources() {
  const open = shared(KEY_OPEN);
  if (open && panelOpen()) { setShared(KEY_OPEN, null); closeOverlay(open); keysBack(); return; }
  if (open) closeOverlay(open);
  setShared(KEY_SCOPE, shared(KEY_SCOPE) ?? "agent");
  openPanel(placeNow(), { from: keysAt() });
}

export function emptyText(address, error = null, d = undefined) {
  const m = machineOf(address) ?? tr("this machine");
  if (!address) return [tr("No agent here"), tr("Open an agent's tab to see what it pointed you to.")];
  if (error === "old") return [tr("Helper too old"), tr("The Flockbook helper on {0} is too old to list resources. Update it to see them here.", m)];
  if (error === "missing") return [tr("No helper there"), tr("{0} has no Flockbook helper yet. Install it from the chat to see resources here.", m)];
  if (error === "nolog") return [tr("Can't find this chat's log"), tr("Resources show up here once the agent's conversation has a log.")];
  if (error === "unreadable") return [tr("Can't read this chat's log"), tr("Flockbook could not open the agent's log. It tries again in a moment.")];
  if (d?.loading) return [tr("Reading this chat…"), loadingText(d.loading)];
  if (d === null) return [tr("Reading this chat…"), tr("Docs, artifacts and links show up here as they are found.")];
  return [tr("No resources yet"), tr("Docs, artifacts and links the agent mentions in its replies show up here.")];
}

export const loadingText = (loading) => tr("Loading earlier… {0}%", Math.min(99, Math.floor((loading.read * 100) / loading.size)));

export class ResourcesView {
  constructor(cx) {
    this.h = cx?.focus_handle?.() ?? null;
    this.address = currentAgent()?.address ?? null;
    const p = props() ?? {};
    this.seenAtOpen = p.refit ? p.seenAtOpen ?? null : this.address ? shared(seenKey(term(this.address))) ?? null : null;
    this.inside = false;
    this.note = null;
    this.hover = null;
    this.expanded = new Set(p.refit && Array.isArray(p.expanded) ? p.expanded : []);
    cx?.spawn?.((cx) => (p.refit ? pollResources(cx) : pollResources(cx, true, true)));
    cx?.timer?.every?.(1000, (cx) => this.tick(cx));
    if (!p.refit || p.focus) cx?.timer?.after?.(16, () => this.h?.focus?.());
  }

  tick(cx) {
    const a = currentAgent()?.address ?? null;
    if (a !== this.address) {
      this.address = a; this.seenAtOpen = a ? shared(seenKey(term(a))) ?? null : null; this.note = null; this.expanded = new Set(); cx?.notify?.();
      if (a) cx?.spawn?.((cx) => pollResources(cx, true, true));
    }
    cx?.spawn?.((cx) => pollResources(cx));
    this.markSeen();
    this.refit();
  }

  refit() {
    if (!panelOpen()) return;
    const p = placeNow([...this.expanded]);
    if (!needsRefit(shared(KEY_FRAME), p, this.inside || this.hover !== null)) return;
    openPanel(p, { refit: true, focus: Boolean(this.h?.is_focused?.()), seenAtOpen: this.seenAtOpen, expanded: [...this.expanded], from: props()?.from ?? null }, props()?.overlay ?? shared(KEY_OPEN));
  }

  markSeen() {
    const d = dataFor(this.address);
    if (!d) return;
    const k = seenKey(term(this.address)), n = newest(d.items);
    if ((shared(k) ?? 0) < n) setShared(k, n);
  }

  closeSelf() {
    const id = props()?.overlay ?? shared(KEY_OPEN);
    if (shared(KEY_OPEN)) setShared(KEY_OPEN, null);
    const from = props()?.from ?? null;
    if (id) closeOverlay(id);
    keysBack(from);
  }

  close(_cx) { const id = props()?.overlay; if (id && shared(KEY_OPEN) === id) setShared(KEY_OPEN, null); }

  render(cx) {
    const t = theme();
    const stop = (_e, cx) => cx?.stop_propagation?.();
    const address = this.address, tk = term(address);
    const d = dataFor(address);
    const removed = address ? shared(removedKey(tk)) : [];
    const items = d ? visible(d.items, removed) : [];
    const hidden = d ? d.items.length - items.length : 0;
    const now = Date.now();
    const iconBtn = (id, name, tip, action) => D.button(div().id(id).tooltip(tip), t, { kind: "ghost", small: true, icon: true, fn: (cx, e) => action(e, cx) }).child(svg(icon(name)).size(ICON_SIZE));

    const header = h_flex().id("res-head").h(BAR).flex_none().px(SPACE.s4).gap(SPACE.s2).items_center()
      .child(div().text_size(TYPE.ui.size).font_weight(600).text_color(t.foreground).child(tr("Resources")))
      .child(div().id("res-scope").h(CONTROL.s).px(SPACE.s2).flex().items_center().rounded(RADIUS.s).bg(t.selected).text_size(TYPE.meta.size).text_color(t.muted).child(tr("This agent")))
      .child(div().flex_1())
      .child(div().id("res-count").flex_none().text_size(TYPE.meta.size).text_color(t.muted)
        .child(trn(items.length, "{0} item", "{0} items") + (hidden ? tr(" · {0} removed", hidden) : "")))
      .child(iconBtn("res-close", "close", tr("Close (Esc)"), () => this.closeSelf()));

    const row = (it) => {
      const gone = it.kind === "doc" && it.exists !== true;
      const fresh = isNew(it, this.seenAtOpen);
      const sub = gone ? tr("{0} · File not found", it.detail) : it.detail;
      return h_flex().id(`res-${it.id}`).relative().px(SPACE.s2).py(SPACE.s2).mx(SPACE.s1).gap(SPACE.s2).items_start().rounded(RADIUS.m)
        .hover((s) => s.bg(t.hover))
        .on_hover((inside, cx) => { const was = this.hover; this.hover = inside ? it.id : this.hover === it.id ? null : this.hover; if (was !== this.hover) cx?.notify?.(); })
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          const pending = openItem(it, address, cx);
          cx?.spawn?.(async (acx) => { const p = await pending; this.note = p.why ? { id: it.id, text: p.why } : p.copy ? { id: it.id, text: tr("Copied."), ok: true } : null; acx?.notify?.(); });
        })
        .when(fresh, (el) => el.child(div().id(`res-new-${it.id}`).absolute().left(1).top(16).size(NUDGE.dot).rounded_full().bg(t.accent)))
        .child(div().size(CONTROL.s).flex_none().rounded(RADIUS.s).bg(t.raised).flex().items_center().justify_center()
          .when(gone, (el) => el.opacity(0.5)).child(svg(icon(iconOf(it))).size(ICON_SIZE).text_color(t.muted)))
        .child(v_flex().flex_1().min_w(0).gap(0)
          .child(h_flex().gap(SPACE.s2).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(TYPE.ui.size).font_weight(550).text_color(gone ? t.dim : t.foreground)
              .when(gone, (el) => el.line_through()).child(it.title || it.target))
            .child(div().flex_none().text_size(TYPE.meta.size).text_color(t.dim).child(ago(it.last_ts, now))))
          .child(div().truncate().text_size(TYPE.meta.size).text_color(t.muted).when(it.kind === "doc" || it.kind === "cmd", (el) => el.font_family("mono")).child(sub || it.target))
          .when(this.note?.id === it.id, (el) => el.child(div().text_size(TYPE.meta.size).text_color(this.note.ok ? t.muted : t.foreground).child(this.note.text))))
        .when(this.hover === it.id, (el) => el.child(h_flex().id(`res-acts-${it.id}`).gap(0).flex_none()
          .child(iconBtn(`res-jump-${it.id}`, ACT_ICONS.jump, tr("Show in chat"), () => jumpTo(it, tk)))
          .when(it.kind !== "cmd", (a) => a.child(iconBtn(`res-copy-${it.id}`, ACT_ICONS.copy, tr("Copy"), (_e, cx) => cx?.write_to_clipboard?.(it.target))))
          .child(iconBtn(`res-remove-${it.id}`, ACT_ICONS.remove, tr("Remove from list"), (_e, cx) => { removeItem(it, tk); cx?.notify?.(); }))));
    };

    const title = (g) => h_flex().id(`res-group-head-${g.id}`).px(SPACE.s2).mx(SPACE.s1).pt(SPACE.s2).pb(SPACE.s1).gap(SPACE.s1).items_center().rounded(RADIUS.s)
      .hover((s) => s.text_color(t.foreground)).text_color(t.muted)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx?.stop_propagation?.(); toggleGroup(g.id); cx?.notify?.(); })
      .child(svg(icon(g.collapsed ? "chevron-right" : "chevron-down")).id(`res-chev-${g.id}`).size(ICON_SIZE).flex_none())
      .child(div().flex_1().text_size(TYPE.meta.size).font_weight(600).child(g.label))
      .child(div().text_size(TYPE.meta.size).font_weight(600).child(String(g.items.length)));
    const more = (g) => div().id(`res-more-${g.id}`).px(SPACE.s2).mx(SPACE.s1).py(SPACE.s1).rounded(RADIUS.m).text_size(TYPE.meta.size).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx?.stop_propagation?.(); this.expanded.add(g.id); cx?.notify?.(); })
      .child(tr("Show {0} more", g.rest));
    const body = items.length
      ? v_flex().id("res-list").flex_1().min_h(0).py(SPACE.s1).overflow_y_scrollbar().children(layoutGroups(items, shared(KEY_COLLAPSED), [...this.expanded]).map((g) => v_flex().id(`res-group-${g.id}`)
        .child(title(g))
        .children(g.shown.map(row))
        .when(g.rest > 0, (el) => el.child(more(g)))))
        .when(Boolean(d?.loading), (el) => el.child(h_flex().id("res-loading").px(SPACE.s4).py(SPACE.s2).gap(SPACE.s2).items_center().text_size(TYPE.meta.size).text_color(t.muted)
          .child(svg(icon("spinner")).size(ICON_SIZE).flex_none().spin(MOTION.spin)).child(loadingText(d.loading))))
      : v_flex().id("res-empty").flex_1().px(SPACE.s6).py(SPACE.s8).gap(SPACE.s2).items_center().justify_center()
        .when(Boolean(address) && (d === null || Boolean(d?.loading)), (el) => el.child(svg(icon("spinner")).size(ICON_SIZE).text_color(t.muted).spin(MOTION.spin)))
        .child(div().text_size(TYPE.ui.size).font_weight(600).text_color(t.foreground).child(emptyText(address, d?.error, d)[0]))
        .child(div().text_size(TYPE.meta.size).text_color(t.muted).text_center().child(emptyText(address, d?.error, d)[1]));

    const root = v_flex().id("res-root").size_full().bg(t.background).border(1).border_color(t.border)
      .when(props()?.drawer !== true, (el) => el.rounded(RADIUS.l))
      .on_hover((inside) => { this.inside = Boolean(inside); })
      .on_mouse_down("left", (_e, cx) => { cx?.stop_propagation?.(); this.h?.focus?.(); })
      .on_key_down((e, cx) => { if (e?.key === "escape") { cx?.stop_propagation?.(); this.closeSelf(); } });
    if (this.h) root.track_focus(this.h);
    return root.child(header).child(body);
  }
}
