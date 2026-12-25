import * as D from "./core/design.js";
import { CLEAR, CONTROL, ICON_SIZE, NUDGE, RADIUS, SPACE } from "./core/design.js";
import { svg } from "gpui-kit";
import { InputState, Input } from "gpui-base";
import { div, v_flex, h_flex, look, host, inner, custom } from "./ui.js";
import { exec, checking, home, openOverlay, spaces, shared, appHome, readTextFile, watchFolder, window } from "herdr";
import { clip, threadRepos } from "./core/view.js";
import * as O from "./outline.js";
import * as C from "./core/outline.js";
import { tr, live } from "./core/i18n.js";
import { held } from "./core/hold.js";
import { keyKeeper } from "./core/keys.js";

const EDIT = "Spec01OutlineEdit", EMPTY = "Spec01OutlineEmpty";
export const OUTLINE_ACTIONS = {
  indent: "spec01_outline_indent", outdent: "spec01_outline_outdent", up: "spec01_outline_up", down: "spec01_outline_down",
  moveUp: "spec01_outline_move_up", moveDown: "spec01_outline_move_down", undo: "spec01_outline_undo", redo: "spec01_outline_redo",
  escape: "spec01_outline_escape", drop: "spec01_outline_drop_empty",
};
const CHORDS = [["tab", "indent"], ["shift-tab", "outdent"], ["up", "up"], ["down", "down"], ["alt-up", "moveUp"], ["alt-down", "moveDown"],
  ["secondary-shift-up", "moveUp"], ["secondary-shift-down", "moveDown"], ["secondary-z", "undo"], ["secondary-shift-z", "redo"], ["escape", "escape"]];
export const OUTLINE_KEYS = [
  ...[EDIT, EMPTY].flatMap((ctx) => CHORDS.map(([keystroke, a]) => ({ keystroke, action: OUTLINE_ACTIONS[a], context: ctx + " > Input" }))),
  { keystroke: "backspace", action: OUTLINE_ACTIONS.drop, context: EMPTY + " > Input" },
];
const keeper = keyKeeper({ now: Date.now, watch: () => watchFolder(appHome()), look: async () => { try { return `${shared("layout")}\n${await readTextFile(`${appHome()}/keys.json`)}`; } catch { return null; } } });

const INDENT = 16, EDIT_SETTLE_MS = 300, TYPE_SAVE_MS = 350;
const rangeOf = (caret, len) => {
  const at = (x) => Math.max(0, Math.min(x, len));
  if (caret && typeof caret === "object") return { start: at(caret.start), end: at(caret.end) };
  const c = typeof caret === "number" ? at(caret) : len;
  return { start: c, end: c };
};
const stop = (fn) => (_e, cx) => { cx.stop_propagation?.(); fn(cx); };
const stopOnly = (_e, cx) => cx.stop_propagation?.();

const sendBusy = (s) => (s?.busy && held(s.busyAt, Date.now()) ? s.busy : null);

class Sheet {
  constructor(repo) {
    this.repo = repo;
    this.nodes = null; this.via = null; this.error = null; this.saveError = null; this.root = null;
    this.dirty = false; this.seq = 0; this.saves = 0; this.inflight = null; this.sentAt = 0; this.retrying = false;
    this.busy = 0; this.again = false; this.lastRead = 0;
    this.history = C.createHistory(); this.typing = 0;
  }
  sending() { return Boolean(this.inflight) && held(this.sentAt, Date.now()); }
  pending() { return this.dirty || this.sending(); }
  mark() { return this.seq + ":" + this.saves; }
}

export class OutlineTab {
  constructor(owner, cx) {
    this.host = owner;
    this.sheets = new Map(); this.sheet = new Sheet(null);
    this.hover = null; this.editing = null; this.editAt = 0; this.send = null;
    live(this, "editInput", () => InputState.new({ placeholder: tr("Write a note…") }), (input) => {
      input.on("change", (_e, cx) => this.typed(cx));
      input.on("submit", (_e, cx) => this.enter(cx));
      input.on("blur", (_e, cx) => this.blurred(cx));
    });
    if (!checking()) { keeper.bind(cx, OUTLINE_KEYS); if (window()?.platform !== "linux") keeper.watch(cx); }
    this.keys = [
      [OUTLINE_ACTIONS.indent, (cx) => this.keyEdit((nodes, id) => C.indent(nodes, id), cx)],
      [OUTLINE_ACTIONS.outdent, (cx) => this.keyEdit((nodes, id) => C.outdent(nodes, id, { floor: this.floor() }), cx)],
      [OUTLINE_ACTIONS.up, (cx) => this.hop(-1, cx)],
      [OUTLINE_ACTIONS.down, (cx) => this.hop(1, cx)],
      [OUTLINE_ACTIONS.moveUp, (cx) => this.keyEdit((nodes, id) => C.move(nodes, id, -1), cx)],
      [OUTLINE_ACTIONS.moveDown, (cx) => this.keyEdit((nodes, id) => C.move(nodes, id, 1), cx)],
      [OUTLINE_ACTIONS.undo, (cx) => this.step(false, cx)],
      [OUTLINE_ACTIONS.redo, (cx) => this.step(true, cx)],
      [OUTLINE_ACTIONS.escape, (cx) => this.endEdit(cx)],
      [OUTLINE_ACTIONS.drop, (cx) => this.dropEmpty(cx)],
    ];
    if (!checking()) cx.timer.after(0, (cx) => this.follow(cx));
  }

  get repo() { return this.sheet.repo; }
  get nodes() { return this.sheet.nodes; } set nodes(v) { this.sheet.nodes = v; }
  get via() { return this.sheet.via; } set via(v) { this.sheet.via = v; }
  get error() { return this.sheet.error; } set error(v) { this.sheet.error = v; }
  get saveError() { return this.sheet.saveError; } set saveError(v) { this.sheet.saveError = v; }
  get root() { return this.sheet.root; } set root(v) { this.sheet.root = v; }

  readOnly() { return this.via === "cli"; }
  queued() { return O.queuedCount(this.nodes); }
  find(id) { return (this.nodes ?? []).find((n) => n.id === id) ?? null; }
  pending() { return this.sheet.pending(); }
  stale(now = Date.now()) { return Boolean(this.repo) && now - this.sheet.lastRead > O.OUTLINE_REFRESH_MS; }

  want() { return O.outlineRepo({ scope: this.host.repo, workspace: this.host.workspaceRepo(), folder: spaces().find((s) => s.active)?.folder ?? null, home: home(), repos: threadRepos(this.host.threads) }); }
  follow(cx) {
    const repo = this.want() ?? null, was = this.sheet;
    if (repo === was.repo) return false;
    if (this.editing) this.endEdit(cx);
    this.hover = null; this.send = null;
    if (was.dirty) this.save(cx, was);
    if (repo && !this.sheets.has(repo)) this.sheets.set(repo, new Sheet(repo));
    this.sheet = repo ? this.sheets.get(repo) : new Sheet(null);
    this.refresh(cx);
    return true;
  }

  async close() { await Promise.allSettled([this.sheet, ...this.sheets.values()].filter((s, i, all) => s.repo && s.dirty && all.indexOf(s) === i).map((s) => this.flush(s))); }

  refresh(cx) {
    const sh = this.sheet;
    if (checking() || !sh.repo) return;
    const now = Date.now();
    if (sh.dirty && sh.inflight && !sh.sending()) this.save(cx, sh);
    if (sh.busy && now - sh.busy < O.OUTLINE_READ_MS) { sh.again = true; return; }
    const mine = now, before = sh.pending() ? null : sh.mark(), fresh = sh.nodes === null;
    sh.busy = mine; sh.lastRead = mine;
    cx.spawn(async (cx) => {
      try {
        const r = await O.readOutlineVia(exec, this.host.bin(), sh.repo);
        if (sh.busy !== mine) return;
        if (!r.ok) { sh.error = tr("Outline read failed · {0}", r.error); cx.notify(); return; }
        const local = sh.nodes, quiet = !sh.pending() && (fresh ? !local : before === sh.mark());
        sh.nodes = !local || quiet ? r.nodes : C.adoptMarks(local, r.nodes);
        sh.via = r.via; sh.error = null;
        this.settle(sh);
        cx.notify();
      } finally {
        if (sh.busy === mine) { sh.busy = 0; if (sh.again && sh === this.sheet) { sh.again = false; this.refresh(cx); } else sh.again = false; }
      }
    });
  }

  async flush(sh = this.sheet) {
    while (sh.sending()) { const last = sh.inflight; await last; if (sh.inflight === last) sh.inflight = null; }
    if (!sh.dirty) return { ok: true };
    sh.dirty = false; sh.saves++;
    const p = O.saveOutlineVia(exec, sh.repo, sh.nodes ?? []).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    sh.inflight = p; sh.sentAt = Date.now();
    const r = await p;
    if (sh.inflight === p) sh.inflight = null;
    if (r.ok) this.adopt(r.nodes, sh); else sh.dirty = true;
    return r;
  }
  save(cx, sh = this.sheet) {
    cx.spawn(async (cx) => {
      const r = await this.flush(sh);
      if (r.ok) { if (!sh.pending()) sh.saveError = null; }
      else { sh.saveError = tr("Not saved · {0}", r.error); this.retry(cx, sh); }
      cx.notify();
    });
  }
  retry(cx, sh = this.sheet) {
    if (sh.retrying) return;
    sh.retrying = true;
    cx.timer.after(O.OUTLINE_RETRY_MS, (cx) => { sh.retrying = false; if (sh.dirty) this.save(cx, sh); });
  }
  adopt(server, sh = this.sheet) { const next = C.adoptMarks(sh.nodes ?? [], server); if (next !== sh.nodes) { sh.nodes = next; this.settle(sh); } }
  settle(sh = this.sheet) {
    sh.root = O.liveRoot(sh.nodes ?? [], sh.root);
    if (sh !== this.sheet) return;
    if (this.editing && !O.editable(this.find(this.editing))) { this.editing = null; this.editInput.blur(); }
    if (this.send && !O.editable(this.find(this.send.id)) && !sendBusy(this.send)) this.send = null;
  }

  apply(r, cx, { key = null, soon = false } = {}) {
    if (!r || this.readOnly() || this.nodes === null) return false;
    const sh = this.sheet;
    sh.history = C.record(sh.history, { nodes: sh.nodes, focus: this.caret() }, { key, at: Date.now() });
    sh.nodes = r.nodes; sh.seq++; sh.dirty = true;
    this.settle();
    if (soon) this.saveSoon(cx, sh); else this.save(cx, sh);
    cx.notify();
    return true;
  }
  saveSoon(cx, sh) {
    const mine = ++sh.typing;
    cx.timer.after(TYPE_SAVE_MS, (cx) => { if (sh.typing === mine && sh.dirty) this.save(cx, sh); });
  }

  floor() { return C.floorOf(this.nodes ?? [], O.liveRoot(this.nodes ?? [], this.root)); }
  caret() { return this.editing ? { id: this.editing, caret: this.editInput.selected_range().start } : null; }

  focusLine(id, caret, cx) {
    const n = this.find(id);
    if (!O.editable(n) || this.readOnly()) return false;
    this.editing = id; this.editAt = Date.now();
    if (this.editInput.value() !== n.text) this.editInput.set_value(n.text);
    this.editInput.set_selected_range(rangeOf(caret, n.text.length));
    this.editInput.focus();
    cx.notify();
    return true;
  }
  startEdit(id, cx) { this.focusLine(id, "end", cx); }

  typed(cx) {
    const id = this.editing;
    if (id) this.apply(O.setText(this.nodes ?? [], id, this.editInput.value()), cx, { key: "text:" + id, soon: true });
    cx.notify();
  }
  endEdit(cx) {
    if (!this.editing) return;
    this.typed(cx);
    const sh = this.sheet;
    this.editing = null;
    this.editInput.blur();
    if (sh.dirty) this.save(cx, sh);
    cx.notify();
  }
  blurred(cx) {
    if (!this.editing) return;
    if (Date.now() - this.editAt < EDIT_SETTLE_MS) { this.editInput.focus(); return; }
    this.endEdit(cx);
  }

  keyEdit(make, cx) {
    const id = this.editing;
    if (!id || this.readOnly() || this.nodes === null) return;
    this.typed(cx);
    const range = this.editInput.selected_range(), r = make(this.nodes, id, range);
    if (!r || (!r.same && !this.apply(r, cx))) return;
    if (!r.focus) { this.endEdit(cx); return; }
    this.focusLine(r.focus.id, r.focus.caret ?? (r.focus.id === id ? range : "end"), cx);
  }
  enter(cx) {
    this.keyEdit((nodes, id, { start, end }) => {
      const v = this.editInput.value(), set = O.setText(nodes, id, v.slice(0, start) + v.slice(end));
      return O.split(set?.nodes ?? nodes, id, start, C.newId(Math.random, Date.now()), { floor: this.floor() });
    }, cx);
  }
  dropEmpty(cx) {
    const v = this.editInput.value();
    if (v) {
      const { start, end } = this.editInput.selected_range();
      const from = start !== end ? start : Math.max(0, start - (start > 1 && /[\uDC00-\uDFFF]/.test(v[start - 1]) ? 2 : 1));
      if (from === end) return;
      this.editInput.set_value(v.slice(0, from) + v.slice(end));
      this.editInput.set_selected_range({ start: from, end: from });
      this.typed(cx);
      return;
    }
    this.keyEdit((nodes, id) => O.dropEmpty(nodes, id, { rootId: O.liveRoot(nodes, this.root) }), cx);
  }
  hop(dir, cx) {
    const id = this.editing;
    if (!id || this.nodes === null) return;
    this.typed(cx);
    const to = O.neighbor(this.nodes, O.liveRoot(this.nodes, this.root), id, dir);
    if (to) this.focusLine(to, this.editInput.selected_range().start, cx);
  }
  step(redo, cx) {
    const sh = this.sheet;
    if (this.readOnly() || sh.nodes === null) return;
    if (this.editing) this.typed(cx);
    const r = (redo ? C.redo : C.undo)(sh.history, { nodes: sh.nodes, focus: this.caret() });
    if (!r) return;
    const here = this.editing ? { id: this.editing, caret: this.editInput.selected_range() } : null;
    sh.history = r.history; sh.nodes = r.nodes; sh.seq++; sh.dirty = true;
    this.settle();
    this.save(cx, sh);
    const f = r.focus ?? here;
    if (!f || !this.focusLine(f.id, f.caret ?? "end", cx)) this.endEdit(cx);
    cx.notify();
  }
  append(cx) {
    if (this.readOnly() || this.nodes === null) return;
    this.writeOn(O.appendNode(this.nodes, O.liveRoot(this.nodes, this.root), C.newId(Math.random, Date.now())), cx);
  }
  insertAfter(id, cx) {
    if (this.readOnly() || this.nodes === null) return;
    this.writeOn(O.insertAfter(this.nodes, id, C.newId(Math.random, Date.now()), { floor: this.floor() }), cx);
  }
  writeOn(r, cx) { if (r && (r.same || this.apply(r, cx))) this.focusLine(r.focus.id, r.focus.caret, cx); }

  indent(id, cx) { this.apply(C.indent(this.nodes ?? [], id), cx); }
  outdent(id, cx) { this.apply(C.outdent(this.nodes ?? [], id, { floor: this.floor() }), cx); }
  toggle(id, cx) { const n = this.find(id); if (n) this.apply(C.setCollapsed(this.nodes, id, !n.collapsed), cx); }
  remove(id, cx) {
    if (this.send?.id === id) this.send = null;
    this.apply(O.remove(this.nodes ?? [], id, { rootId: O.liveRoot(this.nodes ?? [], this.root) }), cx);
  }
  hoist(id, cx) {
    if (this.editing) this.endEdit(cx);
    this.root = O.liveRoot(this.nodes ?? [], id); this.hover = null;
    cx.notify();
  }

  repos() { return [...new Set([...threadRepos(this.host.threads), ...(this.repo ? [this.repo] : [])])].sort(); }
  openSend(id, cx) {
    const n = this.find(id);
    if (this.send?.id === id) { if (!sendBusy(this.send)) this.send = null; cx.notify(); return; }
    if (!O.editable(n) || this.readOnly() || !this.repo) return;
    this.send = { id, repo: this.repo, withParents: n.depth > 0, busy: null, error: null };
    cx.notify();
  }
  pickRepo(repo, cx) { if (this.send && !sendBusy(this.send)) { this.send.repo = repo; this.send.error = null; cx.notify(); } }
  toggleParents(cx) { if (this.send && !sendBusy(this.send)) { this.send.withParents = !this.send.withParents; cx.notify(); } }

  promote(id, mode, cx) {
    const n = this.find(id), s = this.send?.id === id ? this.send : null, sh = this.sheet;
    const unmark = mode === "unpromote";
    if (!n || Boolean(n.promoted) !== unmark || this.readOnly() || sendBusy(s) || !sh.repo) return;
    const repo = unmark ? sh.repo : mode === "cancel_queue" ? n.queued?.repo ?? sh.repo : s?.repo;
    if ((mode === "now" || mode === "queue") && (!repo || !n.text.trim())) return;
    if (s) { s.busy = mode; s.busyAt = Date.now(); s.error = null; }
    cx.notify();
    cx.spawn(async (cx) => {
      const saved = await this.flush(sh);
      const r = saved.ok ? await O.promoteVia(exec, { repo: sh.repo, nodeId: id, targetRepo: repo, includeAncestors: s?.withParents ?? true, mode }) : saved;
      if (r.ok) {
        this.adopt(r.nodes, sh);
        if (this.send?.id === id) this.send = null;
        const to = repo + (r.delivered?.terminal ? " · " + r.delivered.terminal : "");
        this.host.toast(true, mode === "now" ? tr(r.alreadyPromoted ? "Already sent · {0}" : "Sent to Lead → {0}", to)
          : mode === "queue" ? tr("Queued for idle → {0}", repo) : tr(unmark ? "Unmarked · {0}" : "Queue cancelled · {0}", clip(n.text, 24)));
        if (mode === "now" && sh === this.sheet) this.refresh(cx);
      } else {
        const msg = saved.ok ? C.promoteError(r.error, repo) : tr("Not saved · {0}", r.error);
        if (this.send?.id === id) { this.send.busy = null; this.send.error = msg; }
        this.host.toast(false, msg);
      }
      cx.notify();
    });
  }

  btn(id, label, fn, opts = {}) { return D.button(div().id(id).role("button"), look(), { small: true, ...opts, fn }).child(label); }
  icon(name) { return svg("mods/loomr/icons/" + name + ".svg").size(ICON_SIZE).flex_none(); }
  key(id, name, tip, on, fn, hot) {
    return D.button(div().id(id).role("button").accessibility_label(tip).tooltip(tip), look(), { kind: "ghost", small: true, icon: true, off: !on, fn }).bg(CLEAR).when(!hot, (el) => el.opacity(0).focus((s) => s.opacity(1))).child(this.icon(name));
  }
  pill(id, label, ink, drop = null) {
    const t = look();
    return D.tag(h_flex().id(id).gap(SPACE.s1), t, ink, t.border).child(label).when(Boolean(drop), (el) => el.child(D.press(div().id(drop.id).role("button").accessibility_label(drop.tip).tooltip(drop.tip).rounded(RADIUS.s).border(1).border_color(CLEAR).hover((s) => s.text_color(t.foreground)), t, drop.fn, { lined: true }).child(this.icon("close"))));
  }
  refChip(c) {
    const t = look(), color = this.host.toneColor(c.tone), on = c.tone !== "missing";
    const el = D.tag(h_flex().id("oref-" + c.thread).gap(SPACE.s1).tooltip(on ? tr("Open in Threads") : tr("Not in the feed")), t, t.muted, t.border).child(D.dot(div(), color)).child(c.thread).child(div().text_color(color).child(tr(c.label)));
    return on ? D.press(el.role("button").hover((s) => s.bg(t.hover)), t, (cx) => this.host.openThread(c.thread, cx), { lined: true }) : el;
  }
  repoBar() {
    const t = look();
    return D.small(h_flex().id("outline-repo").flex_none().px(SPACE.s4).pb(SPACE.s2).gap(SPACE.s1).items_center(), t).child(tr("Outline ·")).child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(this.repo));
  }
  crumbBar(crumbs) {
    return h_flex().id("outline-crumbs").flex_none().flex_wrap().items_center().px(SPACE.s2).pb(SPACE.s2)
      .children(crumbs.flatMap((c, i) => {
        const el = i === crumbs.length - 1 ? D.small(div().id("crumb-" + (c.id ?? "top")).px(SPACE.s2).font_medium(), look(), look().foreground).child(c.label) : this.btn("crumb-" + (c.id ?? "top"), c.label, (cx) => this.hoist(c.id, cx), { kind: "ghost" });
        return i ? [this.icon("chevron-right").text_color(look().dim), el] : [el];
      }));
  }
  statusLine() {
    const t = look(), ro = this.readOnly(), bad = this.saveError ?? this.error, id = "outline-status";
    return h_flex().flex_none().px(SPACE.s2).pb(SPACE.s2).child(D.plate(D.card(v_flex().id(id), t), host, id, { k: custom().style.radius, fill: t.background, line: t.border })
      .child(D.words(div().w_full().px(SPACE.s2).py(SPACE.s1), t).text_color(bad ? t.blocked : t.muted).child(bad ? (ro ? tr("{0} · read-only", bad) : bad) : tr("The outline can only be read now: the background service is not running."))).when(ro, (el) => el.child(h_flex().child(this.btn("outline-service", tr("Start the background service…"), () => this.openSettings(), { small: false, round: inner(D.CARD.round, D.CARD.inset) })))));
  }

  openSettings() {
    openOverlay({ kind: "dialog", width: 840, height: 640, frame: "none", layout: { type: "column", background: "background", radius: D.DIALOG.round, border: { width: 1, color: "border" }, shadow: "lg", children: [{ type: "block", content: { mod: "loomr", props: { view: "settings", page: "general" } } }] } });
  }

  sendDrawer(n, nodes, pad) {
    const s = this.send, t = look(), repos = this.repos(), ready = Boolean(s.repo) && Boolean(n.text.trim()) && !sendBusy(s);
    return v_flex().id("osend-" + n.id).ml(pad).mr(SPACE.s2).mt(SPACE.s1).mb(SPACE.s2).p(SPACE.s3).gap(SPACE.s3).rounded(RADIUS.l).bg(t.raised).on_click(stopOnly)
      .child(h_flex().items_center().gap(SPACE.s2).child(D.title(div().flex_1().min_w(0), t).child(tr("Send to Lead"))).child(D.small(div(), t).child(O.contextCount(nodes, n.id))))
      .child(v_flex().gap(SPACE.s1).child(D.small(div(), t).child(tr("Workspace")))
        .child(repos.length ? h_flex().w_full().flex_wrap().gap(SPACE.s1).children(repos.map((r) => this.btn("osend-repo-" + r, r, (cx) => this.pickRepo(r, cx), { kind: s.repo === r ? "pri" : "sec" }))) : D.small(div(), t).child(tr("No workspace yet"))))
      .when(n.depth > 0, (el) => el.child(D.press(D.small(h_flex().id("osend-parents").role("checkbox").aria_checked(s.withParents).self_start().items_center().gap(SPACE.s2).rounded(RADIUS.s).border(2).border_color(CLEAR), t, s.withParents ? t.foreground : t.muted), t, (cx) => this.toggleParents(cx))
        .child(D.radio(div(), t, s.withParents, false).mt(0)).child(tr("Include parent context"))))
      .when(Boolean(s.error), (el) => el.child(D.words(div().id("osend-error").w_full(), t).text_color(t.blocked).child(s.error)))
      .child(h_flex().items_center().justify_end().gap(SPACE.s1)
        .child(this.btn("osend-cancel", tr("Cancel"), (cx) => { this.send = null; cx.notify(); }, { kind: "ghost", off: Boolean(sendBusy(s)) }))
        .child(this.btn("osend-queue", sendBusy(s) === "queue" ? tr("Queuing…") : tr("Queue for idle"), (cx) => this.promote(n.id, "queue", cx), { off: !ready }))
        .child(this.btn("osend-now", sendBusy(s) === "now" ? tr("Sending…") : tr("Send now"), (cx) => this.promote(n.id, "now", cx), { kind: "pri", off: !ready })));
  }

  row(r, nodes, threads, floor) {
    const n = r.node, id = n.id, t = look(), sent = O.isSent(n), ro = this.readOnly(), editing = this.editing === id;
    const hot = this.hover === id || this.send?.id === id, pad = SPACE.s2 + r.depth * INDENT, folded = r.kids && n.collapsed;
    const spot = (el, tip, fn) => D.press(el.role("button").accessibility_label(tip).tooltip(tip).size(CONTROL.s).flex_none().items_center().justify_center().rounded(RADIUS.s).border(2).border_color(CLEAR).hover((s) => s.bg(t.hover)), t, fn);
    const fold = r.kids ? spot(h_flex().id("ofold-" + id), n.collapsed ? tr("Expand") : tr("Collapse"), (cx) => this.toggle(id, cx)).child(this.icon(n.collapsed ? "chevron-right" : "chevron-down").text_color(t.dim)) : div().size(CONTROL.s).flex_none();
    const bullet = spot(h_flex().id("obullet-" + id), tr("Focus this item"), (cx) => this.hoist(id, cx)).when(folded, (el) => el.bg(t.selected)).child(D.dot(div(), sent ? t.dim : t.muted));
    const line = () => D.words(div().id("otext-" + id).w_full().px(SPACE.s1).py(NUDGE.edge).rounded(RADIUS.s).border(1).border_color(CLEAR), t).text_color(sent ? t.dim : t.foreground).when(sent, (el) => el.line_through());
    const text = editing
      ? this.keys.reduce((el, [action, fn]) => el.on_action(action, (_e, cx) => fn(cx)),
        h_flex().id("oedit-" + id).key_context(this.editInput.value() === "" ? EMPTY : EDIT).flex_1().min_w(0).h(CONTROL.s).px(SPACE.s1).items_center())
        .child(D.typing(Input.new(this.editInput), t).w_full())
      : ro ? line().child(n.text) : D.press(line(), t, (cx) => (sent ? this.insertAfter(id, cx) : this.startEdit(id, cx)), { lined: true }).cursor_text().child(n.text);
    const marks = [
      ...(sent ? [this.pill("osent-" + id, tr("Sent · {0}", n.promoted.repo), t.dim, ro ? null : { id: "ounsent-" + id, tip: tr("Unmark sent · write on it again"), fn: (cx) => this.promote(id, "unpromote", cx) })] : []),
      ...(n.queued && !sent ? [this.pill("oqueued-" + id, tr("Queued · {0}", n.queued.repo), t.muted, ro ? null : { id: "ocancel-" + id, tip: tr("Cancel queue"), fn: (cx) => this.promote(id, "cancel_queue", cx) })] : []),
      ...O.refChips(n.text, threads).map((c) => this.refChip(c)),
    ];
    const del = () => this.key("odel-" + id, "trash", tr("Delete"), true, (cx) => this.remove(id, cx), hot);
    const keys = ro || editing ? [] : sent ? [this.key("oadd-" + id, "plus", tr("Add line below"), true, (cx) => this.insertAfter(id, cx), hot), del()]
      : [
        this.key("oout-" + id, "outdent", tr("Outdent"), n.depth > floor, (cx) => this.outdent(id, cx), hot),
        this.key("oin-" + id, "indent", tr("Indent"), C.prevSibling(nodes, r.index) >= 0, (cx) => this.indent(id, cx), hot),
        del(), this.key("osendkey-" + id, "send", tr("Send to Lead"), Boolean(n.text.trim()), (cx) => this.openSend(id, cx), hot),
      ];
    return v_flex().id("orow-" + id).w_full()
      .child(h_flex().id("oline-" + id).relative().w_full().min_h(CONTROL.m).pl(pad).pr(SPACE.s2).py(SPACE.s1).items_start()
        .on_hover((inside, cx) => { const was = this.hover; this.hover = inside ? id : this.hover === id ? null : this.hover; if (was !== this.hover) cx.notify(); })
        .child(fold).child(bullet)
        .child(v_flex().flex_1().min_w(0).gap(SPACE.s1).child(text)
          .when(marks.length > 0, (el) => el.child(h_flex().flex_wrap().gap(SPACE.s1).px(SPACE.s1).items_center().children(marks))))
        .when(keys.length > 0, (el) => el.child(h_flex().absolute().top(4).right(8).rounded(RADIUS.s).when(hot, (x) => x.bg(t.chrome)).children(keys))))
      .when(this.send?.id === id, (el) => el.child(this.sendDrawer(n, nodes, pad + 2 * CONTROL.s)));
  }

  newLine() {
    const t = look();
    return D.press(h_flex().id("outline-new").role("button").w_full().h(CONTROL.m).px(SPACE.s2 - NUDGE.edge).items_center().rounded(RADIUS.m).border(2).border_color(CLEAR), t, (cx) => this.append(cx)).cursor_text()
      .child(div().size(CONTROL.s).flex_none()).child(h_flex().size(CONTROL.s).flex_none().items_center().justify_center().child(D.dot(div(), t.dim)))
      .child(D.words(div().flex_1().min_w(0).px(SPACE.s1), t).text_color(t.dim).child(tr("Write a note…")));
  }

  body() {
    const nodes = this.nodes ?? [], root = O.liveRoot(nodes, this.root), threads = this.host.threads ?? [];
    const rows = C.visibleRows(nodes, root), crumbs = O.breadcrumbs(nodes, root), floor = C.floorOf(nodes, root);
    const ro = this.readOnly(), status = ro || Boolean(this.saveError) || Boolean(this.error);
    const writable = !ro && this.nodes !== null;
    const empty = !this.repo ? tr("No workspace yet · pick a project to open its outline") : this.nodes === null ? (this.error ? tr("Outline unavailable") : tr("Loading outline…"))
      : root ? tr("Nothing under this item yet") : tr("No ideas yet");
    return v_flex().id("outline-pane").flex_1().min_h(0)
      .when(Boolean(this.repo), (el) => el.child(this.repoBar()))
      .when(crumbs.length > 0, (el) => el.child(this.crumbBar(crumbs)))
      .when(status, (el) => el.child(this.statusLine()))
      .child(v_flex().id("outline-list").flex_1().min_h(0).overflow_y_scrollbar()
        .when(rows.length === 0 && !writable, (el) => el.child(this.host.empty(empty)))
        .children(rows.map((r) => this.row(r, nodes, threads, floor)))
        .when(writable && !O.blankEnd(rows), (el) => el.child(this.newLine()))
        .child(div().id("outline-tail").w_full().min_h(CONTROL.m + SPACE.s2).flex_1().when(writable, (el) => el.cursor_text().on_click(stop((cx) => this.append(cx))))));
  }
}
