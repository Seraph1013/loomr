import { CLEAR, CONTROL, ICON_SIZE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { InputState, Input } from "gpui-base";
import { div, v_flex, h_flex } from "./ui.js";
import { exec, checking, home, spaces, shared, appHome, readTextFile, watchFolder, window } from "herdr";
import { INK, alpha, txt, flexCenter, softFill } from "./kit/tokens.js";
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

const INDENT = 18, EDIT_SETTLE_MS = 300, TYPE_SAVE_MS = 350;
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
  constructor(host, cx) {
    this.host = host;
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

  key(id, label, tip, on, fn) {
    return flexCenter().id(id).h(22).min_w(22).px(5).rounded(INK.clean ? 7 : 3).text_size(11.5).tooltip(tip)
      .when(on, (el) => el.cursor_pointer().text_color(INK.muted).hover((s) => s.bg(INK.well).text_color(INK.foreground)).on_click(stop(fn)))
      .when(!on, (el) => el.text_color(alpha(INK.dim, "80")))
      .child(label);
  }

  pill(id, label, color, extra = null) {
    return h_flex().id(id).flex_none().h(18).pl(7).pr(extra ? 3 : 7).gap(SPACE.s1).items_center().rounded(INK.clean ? 9 : 3)
      .bg(alpha(color, "1f")).text_size(10.5).font_medium().text_color(color).child(label).when(Boolean(extra), (el) => el.child(extra));
  }

  refChip(c) {
    const color = this.host.toneColor(c.tone), on = c.tone !== "missing";
    return h_flex().id("oref-" + c.thread).flex_none().h(18).px(6).gap(SPACE.s1).items_center().rounded(INK.clean ? 9 : 3)
      .bg(alpha(INK.well, "ff")).tooltip(on ? tr("Open in Threads") : tr("Not in the feed"))
      .when(on, (el) => el.cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.host.openThread(c.thread, cx))))
      .child(div().size(6).flex_none().rounded_full().bg(color))
      .child(div().text_size(10.5).text_color(INK.muted).child(c.thread))
      .child(div().text_size(10.5).font_medium().text_color(color).child(tr(c.label)));
  }

  repoBar() {
    const clean = INK.clean;
    return h_flex().id("outline-repo").flex_none().px(clean ? 18 : 14).pt(clean ? 2 : 0).pb(clean ? SPACE.s2 : 0).gap(5).items_center()
      .child(txt(tr("Outline ·"), 11.5, INK.dim))
      .child(div().min_w(0).truncate().text_size(11.5).font_medium().text_color(INK.foreground).child(this.repo));
  }

  crumbBar(crumbs) {
    const clean = INK.clean;
    return h_flex().id("outline-crumbs").flex_none().flex_wrap().items_center().gap(2).px(clean ? SPACE.s4 : SPACE.s3).pb(clean ? SPACE.s2 : 0)
      .children(crumbs.flatMap((c, i) => {
        const last = i === crumbs.length - 1;
        const el = div().id("crumb-" + (c.id ?? "top")).px(6).py(2).rounded(clean ? 7 : 3).text_size(11.5).text_color(last ? INK.foreground : INK.dim)
          .when(last, (x) => x.font_medium())
          .when(!last, (x) => x.cursor_pointer().hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => this.hoist(c.id, cx)))
          .child(c.label);
        return i ? [txt("›", 11.5), el] : [el];
      }));
  }

  statusLine() {
    const clean = INK.clean, ro = this.readOnly(), bad = this.saveError ?? this.error;
    const text = bad ?? tr("Read-only · start loomr serve to edit and send");
    return h_flex().id("outline-status").flex_none().mx(clean ? 18 : 14).mb(clean ? SPACE.s2 : 0).items_center().gap(7).px(clean ? SPACE.s3 : 10).h(clean ? 30 : 26)
      .rounded(clean ? 10 : RADIUS.s).bg(clean ? softFill() : INK.well)
      .child(div().size(5).flex_none().rounded_full().bg(bad ? INK.blocked : INK.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(bad ? INK.blocked : INK.muted).child(ro && bad ? tr("{0} · read-only", bad) : text));
  }

  sendDrawer(n, nodes, pad) {
    const s = this.send, clean = INK.clean, repos = this.repos(), ready = Boolean(s.repo) && Boolean(n.text.trim()) && !sendBusy(s);
    const button = (id, label, solid, on, fn) => flexCenter().id(id).h(clean ? 28 : CONTROL.s).px(clean ? SPACE.s3 : 10).rounded(clean ? 14 : RADIUS.s).text_size(TYPE.meta.size).font_medium()
      .when(on, (el) => el.cursor_pointer().on_click(stop(fn)).hover((x) => x.opacity(0.88)))
      .bg(solid && on ? (clean ? INK.foreground : INK.solid) : clean ? INK.well : INK.surface)
      .text_color(solid && on ? (clean ? INK.chrome : INK.solidForeground) : on ? INK.foreground : INK.dim)
      .child(label);
    const sw = (on) => div().flex_none().relative().w(22).h(12).rounded(6).bg(on ? INK.muted : INK.edge)
      .child(div().absolute().top(2).left(on ? 12 : 2).size(8).rounded_full().bg(INK.chrome));
    return v_flex().id("osend-" + n.id).ml(pad).mr(clean ? 14 : 10).mt(2).mb(SPACE.s2).p(SPACE.s3).gap(10).rounded(clean ? RADIUS.l : RADIUS.s)
      .bg(clean ? softFill() : INK.well).when(!clean, (el) => el.border(1).border_color(INK.edge)).on_click(stopOnly)
      .child(h_flex().items_center().gap(SPACE.s2)
        .child(div().flex_1().min_w(0).text_size(12.5).font_semibold().text_color(INK.foreground).child(tr("Send to Lead")))
        .child(txt(O.contextCount(nodes, n.id), 11, INK.dim)))
      .child(h_flex().items_start().gap(SPACE.s2)
        .child(txt(tr("Workspace"), 11.5, INK.dim).mt(3))
        .child(repos.length
          ? h_flex().flex_1().min_w(0).flex_wrap().gap(SPACE.s1).children(repos.map((r) => {
            const on = s.repo === r;
            return div().id("osend-repo-" + r).flex_none().h(22).px(9).flex().items_center().rounded(clean ? 11 : 3).cursor_pointer().text_size(11.5)
              .bg(on ? (clean ? INK.foreground : INK.solid) : clean ? INK.chrome : INK.surface).text_color(on ? (clean ? INK.chrome : INK.solidForeground) : INK.muted)
              .when(!on, (el) => el.hover((x) => x.bg(INK.hover).text_color(INK.foreground)))
              .on_click(stop((cx) => this.pickRepo(r, cx))).child(r);
          }))
          : txt(tr("No workspace yet"), 11.5, INK.dim)))
      .when(n.depth > 0, (el) => el.child(h_flex().id("osend-parents").self_start().items_center().gap(7).cursor_pointer().text_size(11.5)
        .text_color(s.withParents ? INK.foreground : INK.muted).on_click(stop((cx) => this.toggleParents(cx)))
        .child(sw(s.withParents)).child(tr("Include parent context"))))
      .when(Boolean(s.error), (el) => el.child(h_flex().id("osend-error").items_start().gap(6)
        .child(div().size(5).mt(6).flex_none().rounded_full().bg(INK.blocked))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(11.5).line_height("17px").text_color(INK.blocked).child(s.error))))
      .child(h_flex().items_center().justify_end().gap(6)
        .child(button("osend-cancel", tr("Cancel"), false, !sendBusy(s), (cx) => { this.send = null; cx.notify(); }))
        .child(button("osend-queue", sendBusy(s) === "queue" ? tr("Queuing…") : tr("Queue for idle"), false, ready, (cx) => this.promote(n.id, "queue", cx)))
        .child(button("osend-now", sendBusy(s) === "now" ? tr("Sending…") : tr("Send now"), true, ready, (cx) => this.promote(n.id, "now", cx))));
  }

  row(r, nodes, threads, floor) {
    const n = r.node, id = n.id, clean = INK.clean, sent = O.isSent(n), ro = this.readOnly(), editing = this.editing === id;
    const hot = this.hover === id || this.send?.id === id, base = clean ? 12 : 8, pad = base + r.depth * INDENT;
    const chips = O.refChips(n.text, threads);
    const fold = r.kids
      ? flexCenter().id("ofold-" + id).size(ICON_SIZE).mt(2).rounded(RADIUS.s).cursor_pointer().text_size(9.5).text_color(INK.dim).tooltip(n.collapsed ? tr("Expand") : tr("Collapse"))
        .hover((s) => s.bg(INK.well).text_color(INK.foreground)).on_click(stop((cx) => this.toggle(id, cx))).child(n.collapsed ? "▸" : "▾")
      : div().size(ICON_SIZE).flex_none();
    const folded = r.kids && n.collapsed;
    const bullet = flexCenter().id("obullet-" + id).size(ICON_SIZE).mt(2).rounded_full().cursor_pointer().tooltip(tr("Focus this item"))
      .when(folded, (el) => el.bg(INK.well)).hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.hoist(id, cx)))
      .child(div().size(6).flex_none().rounded_full().bg(sent ? INK.dim : INK.muted));
    const text = editing
      ? this.keys.reduce((el, [action, fn]) => el.on_action(action, (_e, cx) => fn(cx)),
        h_flex().id("oedit-" + id).key_context(this.editInput.value() === "" ? EMPTY : EDIT).flex_1().min_w(0).h(22).items_center())
        .child(Input.new(this.editInput).w_full().h_full().bg(CLEAR).border_0().text_size(TYPE.ui.size).text_color(INK.foreground))
      : div().id("otext-" + id).w_full().min_h(20).whitespace_normal().text_size(TYPE.ui.size).line_height(TYPE.ui.line).text_color(sent ? INK.dim : INK.foreground)
        .when(sent, (el) => el.line_through())
        .when(!ro, (el) => el.cursor_text().on_click(stop((cx) => (sent ? this.insertAfter(id, cx) : this.startEdit(id, cx)))))
        .child(n.text);
    const marks = [
      ...(sent ? [this.pill("osent-" + id, tr("Sent · {0}", n.promoted.repo), INK.dim,
        ro ? null : flexCenter().id("ounsent-" + id).size(14).rounded_full().cursor_pointer().text_size(10).tooltip(tr("Unmark sent · write on it again"))
          .hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.promote(id, "unpromote", cx))).child("×"))] : []),
      ...(n.queued && !sent ? [this.pill("oqueued-" + id, tr("Queued · {0}", n.queued.repo), INK.muted,
        ro ? null : flexCenter().id("ocancel-" + id).size(14).rounded_full().cursor_pointer().text_size(10).tooltip(tr("Cancel queue"))
          .hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.promote(id, "cancel_queue", cx))).child("×"))] : []),
      ...chips.map((c) => this.refChip(c)),
    ];
    const i = r.index, keys = ro || editing ? [] : sent
      ? [
        this.key("oadd-" + id, "+", tr("Add line below"), true, (cx) => this.insertAfter(id, cx)),
        this.key("odel-" + id, "×", tr("Delete"), true, (cx) => this.remove(id, cx)),
      ]
      : [
        this.key("oout-" + id, "⇤", tr("Outdent"), n.depth > floor, (cx) => this.outdent(id, cx)),
        this.key("oin-" + id, "⇥", tr("Indent"), C.prevSibling(nodes, i) >= 0, (cx) => this.indent(id, cx)),
        this.key("odel-" + id, "×", tr("Delete"), true, (cx) => this.remove(id, cx)),
        this.key("osendkey-" + id, tr("Send"), tr("Send to Lead"), Boolean(n.text.trim()), (cx) => this.openSend(id, cx)),
      ];
    return v_flex().id("orow-" + id).w_full()
      .child(h_flex().id("oline-" + id).w_full().min_h(clean ? CONTROL.m : 28).pl(pad).pr(clean ? SPACE.s3 : SPACE.s2).py(SPACE.s1).gap(3).items_start()
        .on_hover((inside, cx) => { const was = this.hover; this.hover = inside ? id : this.hover === id ? null : this.hover; if (was !== this.hover) cx.notify(); })
        .child(fold).child(bullet)
        .child(v_flex().flex_1().min_w(0).gap(SPACE.s1).pl(3).pt(1).child(text)
          .when(marks.length > 0, (el) => el.child(h_flex().flex_wrap().gap(SPACE.s1).items_center().children(marks))))
        .when(hot && keys.length > 0, (el) => el.child(h_flex().flex_none().gap(1).mt(1).items_center().children(keys))))
      .when(this.send?.id === id, (el) => el.child(this.sendDrawer(n, nodes, pad + 38)));
  }

  newLine() {
    const clean = INK.clean;
    return h_flex().id("outline-new").w_full().min_h(clean ? CONTROL.m : 28).pl((clean ? 12 : 8) + 16).pr(clean ? SPACE.s3 : SPACE.s2).py(SPACE.s1).gap(3).items_start().cursor_text()
      .on_click(stop((cx) => this.append(cx)))
      .child(flexCenter().size(ICON_SIZE).mt(2).child(div().size(6).flex_none().rounded_full().bg(INK.dim)))
      .child(div().flex_1().min_w(0).pl(3).pt(1).text_size(TYPE.ui.size).line_height(TYPE.ui.line).text_color(INK.dim).child(tr("Write a note…")));
  }

  body() {
    const clean = INK.clean, nodes = this.nodes ?? [], root = O.liveRoot(nodes, this.root), threads = this.host.threads ?? [];
    const rows = C.visibleRows(nodes, root), crumbs = O.breadcrumbs(nodes, root), floor = C.floorOf(nodes, root);
    const ro = this.readOnly(), status = ro || Boolean(this.saveError) || Boolean(this.error);
    const writable = !ro && this.nodes !== null;
    const empty = !this.repo ? tr("No workspace yet · pick a project to open its outline") : this.nodes === null ? (this.error ? tr("Outline unavailable") : tr("Loading outline…"))
      : root ? tr("Nothing under this item yet") : tr("No ideas yet");
    return v_flex().id("outline-pane").flex_1().min_h(0).gap(clean ? 0 : SPACE.s2).when(clean, (el) => el.bg(INK.chrome))
      .when(Boolean(this.repo), (el) => el.child(this.repoBar()))
      .when(crumbs.length > 0, (el) => el.child(this.crumbBar(crumbs)))
      .when(status, (el) => el.child(this.statusLine()))
      .child(v_flex().id("outline-list").flex_1().min_h(0).overflow_y_scrollbar().when(!clean, (el) => el.border_t(1).border_color(INK.hair))
        .when(rows.length === 0 && !writable, (el) => el.child(div().px(18).child(this.host.empty(empty))))
        .children(rows.map((r) => this.row(r, nodes, threads, floor)))
        .when(writable && !O.blankEnd(rows), (el) => el.child(this.newLine()))
        .child(div().id("outline-tail").w_full().min_h(40).flex_1().when(writable, (el) => el.cursor_text().on_click(stop((cx) => this.append(cx))))));
  }
}
