import * as D from "./core/design.js";
import { ICON_SIZE, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { Input, InputState } from "gpui-base";
import { div, h_flex } from "./ui.js";
import { shared, setShared, notify } from "herdr";
import * as sidecar from "./sidecar.js";
import { newFind, searchFrom, applySearch, label, step, current, marksFor } from "./find.js";
import { openWindow, closeWindow, liveRows } from "./feedstate.js";
import { icon, shownScreen, KEY_FIND } from "./state.js";
import { findColumn, KEY_FIND_ON, FIND_PILL_H } from "./resources.js";
import { BAR_H } from "./top.js";
import { keepKeys } from "./keys.js";
import { tr, live } from "./core/i18n.js";
import { held } from "./core/hold.js";

export const FIND_CONTEXT = "FlockbookFind";
export const FIND_CLOSE = "flockbook_find_close";
const TYPE_MS = 250, SPLIT_MS = [40, 140, 320];
const setOn = (on) => { if (Boolean(shared(KEY_FIND_ON)) !== on) setShared(KEY_FIND_ON, on); };

const FIND_KEYS = [{ keystroke: "escape", action: FIND_CLOSE, context: `${FIND_CONTEXT} > Input` }];

export class FindBar {
  constructor(cx, chat) {
    this.chat = chat;
    this.on = false;
    this.s = null;
    this.gen = 0;
    this.dirty = false; this.typedAt = 0;
    this.origin = null;
    this.can = null;
    this.reading = null;
    this.seenKey = shared(KEY_FIND)?.at ?? null;
    keepKeys(cx, FIND_KEYS);
    live(this, "input", () => InputState.new({ placeholder: tr("Find in chat") }), (input) => {
      input.on("change", (_e, cx) => { this.dirty = true; this.typedAt = Date.now(); this.s = null; cx.notify(); });
      input.on("submit", (e, cx) => this.go(e?.shift ? -1 : 1, cx));
    });
  }

  keys(cx) {
    const k = shared(KEY_FIND);
    if (k?.at && k.at !== this.seenKey) { this.seenKey = k.at; this.command(k.c, cx); }
    if (this.on && this.dirty && Date.now() - this.typedAt >= TYPE_MS) { this.dirty = false; this.start(cx); }
  }

  command(c, cx) {
    if (shownScreen() !== "chat" || !this.chat.feed()) return;
    if (c === "find") return this.open(cx);
    if (!this.on) return this.open(cx);
    this.go(c === "find-prev" ? -1 : 1, cx);
  }

  open(cx) {
    if (!this.on) {
      this.on = true;
      setOn(true);
      this.origin = { follow: this.chat.follow, ...this.chat.place(), top: this.chat.topRow() };
      if (this.input.value().trim()) { this.dirty = true; this.typedAt = 0; }
      if (this.can !== true) cx.spawn(async (cx) => { this.can = await sidecar.hasCommand("search"); cx.notify(); });
    }
    this.input.focus();
    try { this.input.set_selected_range({ start: 0, end: this.input.value().length }); } catch { }
    cx.notify();
  }

  close(cx) {
    if (!this.on) return;
    const chat = this.chat, f = chat.feed(), o = this.origin;
    this.drop();
    chat.split = null;
    if (f) closeWindow(f);
    const i = o && !o.follow && f ? chat.shownIndex(o.row) : -1;
    if (i >= 0) { chat.follow = false; chat.touched = false; if (o.top) chat.holdRow(o.top, cx); else if (chat.sameList(o)) this.goBack(o.y, cx); else chat.scroll.scroll_to_item(chat.itemAt(i), "top"); }
    else { chat.follow = true; chat.toNewest(); }
    this.input.blur?.();
    cx.notify();
  }

  goBack(y, cx) {
    const chat = this.chat;
    let want = y, mine = chat.aim(want);
    for (const ms of SPLIT_MS) cx.timer.after(ms, (cx) => {
      if (this.on || chat.touched || chat.split !== mine) return;
      const off = y - chat.scrollY();
      if (Math.abs(off) <= 1) return;
      want += off; mine = chat.aim(want); cx.notify();
    });
  }

  drop() { if (this.on) setOn(false); this.on = false; this.s = null; this.origin = null; this.dirty = false; this.reading = null; }

  floating() { return this.on ? findColumn(this.chat.width) : null; }

  start(cx) {
    const chat = this.chat, f = chat.feed();
    if (!f || this.can === false) { this.s = null; return; }
    const s = newFind(this.input.value(), ++this.gen);
    s.address = f.address;
    this.s = s;
    cx.notify();
    if (searchFrom(s)) cx.spawn((cx) => this.run(cx, s));
  }

  async run(cx, s) {
    for (;;) {
      const from = searchFrom(s);
      if (!from || this.s !== s) return;
      const answer = await sidecar.search(s.address, s.q, from.before, from.path);
      if (this.s !== s) return;
      const had = s.matches.length;
      applySearch(s, answer, from);
      if (!had && s.matches.length) this.show(cx);
      cx.notify();
    }
  }

  go(dir, cx) {
    if (this.dirty) { this.dirty = false; this.start(cx); return; }
    const s = this.s;
    if (!s) return;
    if (step(s, dir)) this.show(cx);
    cx.notify();
  }

  show(cx) {
    const s = this.s, m = s && current(s), chat = this.chat, f = chat.feed();
    if (!m || !f || f.address !== s.address) return;
    const seek = () => {
      const i = chat.shownIndex(m.row);
      if (i < 0) return false;
      const r = chat.shownRows(f)[i];
      if (r.k === "user" && r.from != null) chat.open.add(r.id);
      chat.follow = false; chat.reveal(i, m.start);
      return true;
    };
    if (seek()) return;
    if (f.win && liveRows(f).some((r) => r.id === m.row)) { closeWindow(f); if (seek()) return; }
    if ((this.reading === s && held(this.readingAt, Date.now())) || f.path === null || f.path !== s.path || !Number.isInteger(m.hit?.upto)) return;
    this.reading = s; this.readingAt = Date.now();
    cx.spawn(async (cx) => {
      let ok = false;
      try {
        const gen = f.gen;
        const answer = await sidecar.older(f.address, m.hit.upto, f.path);
        if (this.s !== s || chat.feed() !== f) return;
        ok = openWindow(f, answer, m.hit.upto, gen) && current(s) === m && seek();
      } finally { if (this.reading === s) this.reading = null; cx.notify(); }
      if (this.s !== s) return;
      if (current(s) !== m) this.show(cx);
      else if (!ok) notify({ title: tr("Could not show the match"), body: tr("This part of the conversation could not be read."), level: "info", timeout: 4000 });
    });
  }

  marks(rowId) { return this.on && this.s ? marksFor(this.s, rowId) : null; }

  view(t, stop) {
    if (!this.on) return null;
    const s = this.s, l = s ? label(s) : { count: "", searching: "" };
    const count = this.can === false ? tr("Update the Flockbook helper to search") : l.count;
    const button = (id, name, tip, act) => D.button(div().id(id).tooltip(tip), t, { kind: "ghost", small: true, icon: true, fn: act }).child(svg(icon(name)).size(ICON_SIZE));
    const col = this.floating(), pad = this.chat.columnPad();
    const wrap = col
      ? div().id("find").absolute().top(col.y - BAR_H).right(col.right).w(col.width)
      : h_flex().id("find").w_full().pl(pad).pr(pad).pt(SPACE.s2).justify_end();
    return wrap.on_mouse_down("left", stop)
      .child(h_flex().id("find-bar").when(Boolean(col), (el) => el.w_full()).when(!col, (el) => el.w(340).max_w_full()).h(FIND_PILL_H).pl(SPACE.s3).pr(SPACE.s1 - NUDGE.hair).gap(SPACE.s1).items_center().rounded(RADIUS.m)
        .bg(t.background).border(1).border_color(t.border).shadow_sm().text_size(TYPE.ui.size)
        .key_context(FIND_CONTEXT).on_action(FIND_CLOSE, (_e, cx) => this.close(cx))
        .child(svg(icon("search")).size(ICON_SIZE).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).child(Input.new(this.input).w_full().h_full().text_size(TYPE.ui.size).text_color(t.foreground)))
        .when(Boolean(l.searching), (el) => el.child(div().flex_none().text_size(TYPE.meta.size).text_color(t.dim).child(l.searching)))
        .when(Boolean(count), (el) => el.child(div().id("find-count").flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(count)))
        .child(button("find-prev", "chevron-up", tr("Older match"), (cx) => this.go(1, cx)))
        .child(button("find-next", "chevron-down", tr("Newer match"), (cx) => this.go(-1, cx)))
        .child(button("find-close", "close", tr("Close (Esc)"), (cx) => this.close(cx))));
  }
}
