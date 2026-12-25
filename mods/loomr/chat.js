import * as D from "./core/design.js";
import { BAR, CONTROL, ICON_SIZE, MOTION, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg, image } from "gpui-kit";
import { fixed } from "./ui.js";
import { Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { run, shared, setShared, appHome, notify, machines, watchFolder } from "herdr";
import { theme } from "./paper.js";
import { oneLook } from "./snap.js";
import { held } from "./core/hold.js";
import { samePath } from "./core/path.js";
import { currentAgent, activeSpace, activeTab, tabTerminal, machineOf, icon, shownScreen, viewOnScreen, KEY_ASKED, KEY_FIND, KEY_TERM, screensSplit, typingIn, windowUp, watchEdge, endPeek, noteWindowHeight, KEY_WIN_H, appZoom, layoutPx } from "./state.js";
import { Appear } from "./motion.js";
import { now, record, flush, loadTiming } from "./timing.js";
import * as sidecar from "./sidecar.js";
import { emptyFeed, applyFeed, applyOlder, olderFrom, newerFrom, applyNewer, closeWindow, liveRows } from "./feedstate.js";
import { FindBar } from "./findbar.js";
import { FS, GUTTER, columnWidth, rowHeight, roughHeight, textY, textBox, pictureBox, rhythm } from "./estimate.js";
import { PictureLoader, picsOf, saidText, showsPictures, stripLayout, stripHit, drawable } from "./pictures.js";
import { ROW_PAD_Y, BUBBLE_PAD_X, BUBBLE_PAD_Y, BUBBLE_GAP, IMAGES_FS, bubbleWidth, bubbleTextWidth, CHIP_H, CHIP_PAD_Y, CHIP_GAP, OPEN_INDENT,
  CALL_H, SEP_H, FOOTER_H, STATUS_H, CARD_ROW_H, OTHER_H, PIC_W, PIC_MAX } from "./metrics.js";
import { Composer } from "./composer.js";
import { markdownView, codeBlockAt, codeBoxes, copyPlace, realCodeBoxes, underlay, COPY_W, COPY_H } from "./mdblocks.js";
import { textScale } from "./config.js";
import { openMenu, takeOpenPicture, takeChatQuote } from "./menu.js";
import { Cards, wanted } from "./cards.js";
import { startTop, BAR_H } from "./top.js";
import { HelperUI, isRemoteProblem } from "./helpercard.js";
import { KEY_JUMP, KEY_INPUT_H, term } from "./resources.js";
import { openViewer } from "./viewer.js";
import { openTerminal } from "./terminal.js";
import { visibleRows, isFoldId, foldLabel, shownIndexOf, rowQuote } from "./core/herd.js";
import { sideHidden, sideButton, KEY_QUOTE } from "./loomr.js";
import { pureOn } from "./leads.js";
import { KEY_FILL, round, extras, listed, menuItems, errorNote, panelButton, labelOf, iconOf, iconPath } from "./buttons.js";
import { fit, panelAway, escapePanel } from "./fit.js";
import { custom } from "./custom.js";
import { gateAt, startAt, onWindows, isMarked, KEY_GUARDED } from "./desk.js";
import { gateCard, failCard, engineName } from "./gatecard.js";
import { pendingCount, pollPending } from "./pending.js";
import { tr, trn, sayRow, forget, sayTool } from "./core/i18n.js";
const { div, h_flex, v_flex } = fixed;
const PART2 = "~part2";

export const POLL_MS = 2000;
const QUIET_MS = 8000, BUSY_AFTER_MS = 12_000, LOG_MS = 250, END_PX = 24, STUCK_MS = 6000;
export const READ_MS = 15000;
const CHECK_MS = 400;
const AUTO_OLDER = 5, FILL_PX = 400;
const JUMP_WAIT_MS = 15000;
const QUOTE = CONTROL.s, QUOTE_UP = SPACE.s3;
export const COPIED_MS = 1500;
const FIND_KEY_MS = 80;
const JUMP_PAGES = 32;
const HEIGHT_MS = 12, READY_MS = 60, SLICE_MS = 12, SLICE_GAP_MS = 8, DRAW_ROWS = 400;
export const MOST_ROWS = 9000;
const NEAR_ROWS = 600;
const REAL_ROWS = 12, REAL_CHARS = 65536, REST_MS = 140, REAL_MS = 8, HOLD_MS = [0, 60, 180, 400, 700];
export const ROW_STEP = 4;
const settleMs = (text) => 400 + text.length / 20, shrinkMs = (text) => (text.length < 600 ? 0 : 150);
const stepped = (h) => (onWindows() ? Math.ceil(h / ROW_STEP) * ROW_STEP : h);

function chip(t) {
  return h_flex().h(CHIP_H).px(SPACE.s2).gap(SPACE.s2).items_center().rounded(RADIUS.s).bg(t.raised)
    .text_size(TYPE.meta.size).line_height(TYPE.meta.line).text_color(t.muted);
}

export function chipIcon(symbol) {
  const s = String(symbol || "");
  if (s.startsWith("terminal")) return icon("terminal");
  if (s.startsWith("doc") || s.includes("pencil")) return icon("doc");
  if (s.includes("magnifyingglass")) return icon("search");
  return icon("tool");
}

export function spaceKey(e) {
  const m = e?.modifiers ?? {};
  const main = onWindows() ? m.control && !m.platform : (m.platform || m.cmd) && !m.control;
  if (!main || !m.alt || m.shift) return null;
  return e.key === "up" ? "space.prev" : e.key === "down" ? "space.next" : null;
}

export function oneLine(text) {
  const lines = String(text ?? "").split(/\r\n|\r|\n/).map((l) => l.replace(/\t/g, " ").trim());
  const i = lines.findIndex(Boolean);
  if (i < 0) return "";
  return lines.slice(i + 1).some(Boolean) ? `${lines[i]} …` : lines[i];
}

export function noteSender(from) {
  const [id, ...name] = String(from ?? "").trim().split(/\s+/);
  return name.join(" ") || id || "agent";
}

function noteInputHeight(size) {
  const h = layoutPx(size?.height);
  if (h > 0 && shared(KEY_INPUT_H) !== h) setShared(KEY_INPUT_H, h);
}

const KEYS_MS = 2000, KEYS_SETTLE_MS = 60;
export class ChatView {
  constructor(cx) {
    this.scroll = VirtualListScrollHandle.new();
    this.feeds = new Map();
    this.address = null;
    this.width = 0;
    this.follow = true;
    this.open = new Set();
    this.heights = new WeakMap();
    this.heightMs = HEIGHT_MS;
    this.real = new WeakMap(); this.range = null; this.wantReal = false; this.realSoon = false; this.wheelAt = 0; this.drawNo = 0; this.fixing = false;
    this.rough = 0;
    this.settling = false;
    this.bases = new WeakMap(); this.owed = false; this.lo = 0; this.wantLo = null;
    this.drawing = 0; this.painted = null; this.listing = null; this.solid = null; this.tightUntil = 0;
    this.split = null;
    this.busy = 0;
    this.lastPoll = 0;
    this.composer = new Composer(cx);
    this.composer.seen = (address) => { const f = this.feeds.get(address); return f ? { agent: f.agent ?? null, path: f.path ?? null } : null; };
    this.composer.rowsOf = (address) => { const f = this.feeds.get(address); return f ? liveRows(f) : null; };
    this.top = {}; startTop(cx, this.top, "chat");
    this.pictures = new PictureLoader((log, pic, box) => sidecar.picture(log, pic, box), () => appHome());
    this.press = null;
    this.drawn = { items: [], tops: [] };
    this.over = null;
    this.quoteAt = null;
    this.code = null;
    this.copied = null;
    this.boxes = new WeakMap();
    this.scaleWas = null;
    this.appear = new Appear();
    this.cards = new Cards(cx);
    this.helper = new HelperUI();
    this.refresh = (cx) => { this.lastPoll = 0; return this.poll(cx); };
    this.composer.onNewConversation = (_address, cx) => this.refresh(cx);
    this.composer.onSend = (address, cx) => { if (address === this.address) this.backToNewest(cx); };
    this.composer.onScreen = () => this.onScreen(); this.cards.onScreen = () => this.onScreen();
    this.cards.canFocus = () => this.composer?.empty !== false;
    this.findBar = new FindBar(cx, this);
    this.switchTo(currentAgent()?.address ?? null);
    const j = shared(KEY_JUMP);
    this.jumped = j?.at && Date.now() - j.at < JUMP_WAIT_MS ? null : j?.at ?? null;
    if (viewOnScreen("chat") !== false && windowUp()) cx.timer.after(0, (cx) => this.poll(cx));
    cx.timer.every(CHECK_MS, (cx) => this.tick(cx));
    cx.timer.every(onWindows() ? 250 : FIND_KEY_MS, (cx) => this.findBar.keys(cx));
    cx.spawn(async () => { if (await loadTiming()) cx.timer.every(1000, () => flush()); });
  }

  close(_cx) { this.findBar.drop(); this.watching = null; forget(this.composer, this.findBar); }

  shownRows(f = this.feed()) {
    if (!f || !f.rows.length) return [];
    const pure = pureOn(f.address), m = this.shown;
    let folds = "";
    for (const k of this.open) if (isFoldId(k)) folds += k + "\n";
    if (m && m.rows === f.rows && m.pure === pure && m.open === this.open && m.folds === folds) return m.out;
    const out = visibleRows(f.rows, { pure, expandedFolds: this.open });
    this.shown = { rows: f.rows, pure, open: this.open, folds, out, address: f.address };
    if (m && m.address === f.address && m.pure !== pure) { this.split = null; this.follow = true; this.toNewest(); }
    return out;
  }

  shownIndex(id, expand = true) {
    const rows = this.shownRows(), i = shownIndexOf(rows, id);
    if (i < 0 || rows[i].id === id || !expand) return i;
    this.open.add(rows[i].id);
    return this.shownRows().findIndex((r) => r.id === id);
  }

  fold(row, t) {
    return v_flex().w_full().py(CHIP_PAD_Y).child(h_flex().child(chip(t).child(foldLabel(row).slice(0, -2)).child(svg(icon(this.open.has(row.id) ? "chevron-up" : "chevron-down")).size(ICON_SIZE).flex_none().text_color(t.dim))));
  }

  feed() { return this.address ? this.feeds.get(this.address) : null; }

  switchTo(address) {
    this.address = address; this.cards.shown = address;
    if (address && !this.feeds.has(address)) this.feeds.set(address, emptyFeed(address));
    const f = address ? this.feeds.get(address) : null;
    if (f) closeWindow(f);
    this.findBar?.drop();
    this.hold = null; this.split = null; this.over = null; this.code = null; this.copied = null;
    this.lo = 0; this.wantLo = null;
    this.follow = true; this.open = new Set(); this.autoOlder = 0; this.pendingJump = null;
    this.toNewest();
  }

  jumpTo(id, cx) {
    const f = this.feed();
    if (f?.win && !f.rows.some((r) => r.id === id)) closeWindow(f);
    const i = f ? this.shownIndex(id) : -1;
    if (i < 0) return;
    this.follow = false; this.scroll.scroll_to_item(this.itemAt(i), "top"); cx.notify();
  }

  env() { const w = this.colWidth(), k = textScale(), zoom = appZoom(); return { w, k, zoom, key: `${w}|${k}|${zoom}`, opens: [...this.open].join("\n") }; }
  fits(base, rows, env) { return Boolean(base) && base.rows === rows && base.key === env.key && base.opens === env.opens; }
  baseFor(rows, env, by) {
    const f = this.feed() ?? this, was = this.bases.get(f);
    if (this.fits(was, rows, env)) return was;
    const n = rows.length, items = new Array(n), sizes = new Array(n), exact = new Array(n);
    let from = 0, to = n, left = 0;
    if (was && was.key === env.key && was.opens === env.opens) {
      const m = Math.min(n, was.rows.length);
      while (from < m && was.rows[from] === rows[from]) from++;
      const shift = was.rows.length - n;
      while (to > from && to + shift > from && was.rows[to + shift - 1] === rows[to - 1]) to--;
      for (let i = 0; i < from; i++) { items[i] = was.items[i]; sizes[i] = was.sizes[i]; if (!(exact[i] = was.exact[i])) left++; }
      for (let i = to; i < n; i++) { items[i] = was.items[i + shift]; sizes[i] = was.sizes[i + shift]; if (!(exact[i] = was.exact[i + shift])) left++; }
    }
    let counted = 0;
    for (let i = to - 1; i >= from; i--) {
      const row = rows[i];
      let h = this.known(row, env);
      exact[i] = h !== null;
      if (h === null && (!counted || Date.now() < by)) { counted++; exact[i] = true; h = this.count(row, env); }
      if (h === null) { left++; h = stepped(roughHeight(row, env.w, this.open.has(row.id), env.k, env.zoom, this.heights.get(row))); }
      items[i] = { row, key: row.id, h, top: 0 }; sizes[i] = h;
    }
    const base = { rows, key: env.key, opens: env.opens, items, sizes, exact, left, tops: new Array(n), rev: 0, at: n - 1, low: n };
    this.stack(base, 0);
    this.bases.set(f, base);
    return base;
  }
  stack(base, from) {
    const { sizes, tops } = base;
    let top = from > 0 ? tops[from - 1] + sizes[from - 1] : 0;
    for (let i = from; i < sizes.length; i++) { tops[i] = top; top += sizes[i]; }
    base.all = top; base.rev++;
  }
  refine(base, env, by) {
    let done = 0;
    for (; base.at >= 0 && base.left > 0; base.at--) {
      if (base.exact[base.at]) continue;
      if (done && Date.now() >= by) return;
      done++;
      const row = base.rows[base.at];
      if (this.known(row, env) === null) this.count(row, env);
      base.exact[base.at] = true; base.left--; base.low = Math.min(base.low, base.at);
    }
  }
  adopt(base, env) {
    if (base.low >= base.rows.length) return;
    let from = base.rows.length;
    for (let i = base.rows.length - 1; i >= base.low; i--) {
      const h = base.exact[i] ? this.known(base.rows[i], env) : null;
      if (h !== null && h !== base.sizes[i]) { base.sizes[i] = h; base.items[i] = { ...base.items[i], h }; from = i; }
    }
    base.low = base.rows.length;
    if (from < base.rows.length) this.stack(base, from);
  }
  low(n) { return n > MOST_ROWS ? Math.max(0, Math.min(this.lo, n - MOST_ROWS)) : 0; }
  bring(i, n) {
    const lo = this.low(n);
    if (n > MOST_ROWS && (i < lo || i >= lo + MOST_ROWS)) this.lo = Math.max(0, Math.min(n - MOST_ROWS, i - Math.floor(MOST_ROWS / 2)));
  }
  around(cx) {
    if (this.wantLo === null) return;
    this.lo = this.wantLo; this.wantLo = null; cx.notify();
  }
  laid(base) {
    const s = this.split, id = s ? `${s.id}|${s.cut}` : "", v = base.laid;
    if (v && v.rev === base.rev && v.id === id && v.lo === this.low(base.rows.length)) return v;
    let { items, sizes, tops } = base;
    const i = s && s.cut > 0 ? base.rows.findIndex((r) => r.id === s.id) : -1;
    if (i >= 0 && s.cut < sizes[i]) {
      const row = base.rows[i], h = sizes[i];
      items = items.slice(); sizes = sizes.slice(); tops = tops.slice();
      items.splice(i, 1, { row, key: row.id, h: s.cut, top: 0 }, { row, key: row.id + PART2, h: h - s.cut, top: s.cut });
      sizes.splice(i, 1, s.cut, h - s.cut); tops.splice(i + 1, 0, tops[i] + s.cut);
    }
    const n = base.rows.length, lo = this.low(n);
    if (n > MOST_ROWS) {
      const cut = i >= 0 && items.length > n, from = lo + (cut && i < lo ? 1 : 0), to = Math.min(items.length, lo + MOST_ROWS + (cut && i < lo + MOST_ROWS ? 1 : 0));
      const gap = (key, h) => ({ row: { id: key, k: "gap" }, key, h, top: 0 }), over = tops[from], end = tops[to - 1] + sizes[to - 1], under = base.all - end;
      items = items.slice(from, to); sizes = sizes.slice(from, to); tops = tops.slice(from, to);
      if (from > 0) { items.unshift(gap("gap-over", over)); sizes.unshift(over); tops.unshift(0); }
      if (under > 0) { items.push(gap("gap-under", under)); sizes.push(under); tops.push(end); }
    }
    return base.laid = { rev: base.rev, id, lo, items, sizes, tops, all: base.all };
  }
  items(rows) { return this.laid(this.baseFor(rows, this.env(), Date.now() + this.heightMs)).items; }

  prepare(cx) {
    this.owed = false;
    const t0 = now(), rows = this.shownRows();
    if (!rows.length || !(this.width > 0)) return;
    const env = this.env(), base = this.baseFor(rows, env, Date.now() + Math.max(this.heightMs, READY_MS));
    this.rough = base.left;
    if (this.follow) this.toNewest();
    record("chat.prepare", now() - t0, base.left);
    if (base.left) this.settle(cx);
  }
  settle(cx) {
    if (this.settling || !cx?.timer?.after) return;
    this.settling = true;
    cx.timer.after(SLICE_GAP_MS, (cx) => {
      this.settling = false;
      const t0 = now(), rows = this.shownRows(), env = this.env(), base = this.bases.get(this.feed() ?? this);
      if (!this.fits(base, rows, env)) { if (rows.length) this.prepare(cx); cx.notify(); return; }
      this.refine(base, env, Date.now() + Math.max(this.heightMs, SLICE_MS));
      this.rough = base.left;
      if (base.left) this.settle(cx);
      if (!this.follow && base.left) return;
      const top = this.follow ? null : this.topRow();
      this.adopt(base, env);
      if (this.follow) this.toNewest(); else if (top) { this.drawn = this.laid(base); this.holdRow(top, cx); }
      record("chat.slice", now() - t0);
      cx.notify();
    });
  }
  owe(cx) {
    if (this.owed || !cx?.timer?.after) return;
    this.owed = true;
    cx.timer.after(0, (cx) => { this.prepare(cx); cx.notify(); });
  }
  onScreen() { return this.listing !== null && this.listing !== this.solid ? this.solid : this.painted; }
  revive(cx) {
    if (!this.drawing && this.listing === null) return;
    this.drawing = 0; this.listing = null; this.tightUntil = Date.now() + 2000;
    this.prepare(cx); cx.notify();
  }
  splitIndex() { return this.split ? this.shownRows().findIndex((r) => r.id === this.split.id) : -1; }
  itemAt(i) { const n = this.shownRows().length, s = this.splitIndex(); this.bring(i, n); const lo = this.low(n); return i - lo + (lo ? 1 : 0) + (s >= lo && i > s ? 1 : 0); }
  rowAt(j) { const lo = this.low(this.shownRows().length), s = this.splitIndex(), at = j + lo - (lo ? 1 : 0); return Math.max(0, s >= lo && at > s ? at - 1 : at); }

  reveal(i, at) {
    const row = this.shownRows()[i];
    this.split = null;
    if (!row) return;
    const h = this.height(row);
    const seen = this.scroll.viewport_size?.()?.height;
    const view = Number.isFinite(seen) && seen > 0 ? seen : (shared(KEY_WIN_H) ?? 800) - 120;
    if (h <= view || !Number.isInteger(at)) { this.scroll.scroll_to_item(this.itemAt(i), "center"); return; }
    const y = textY(row, this.colWidth(), at, textScale(), appZoom());
    const cut = Math.min(h - 1, Math.round(y - view / 2));
    if (!Number.isFinite(cut) || cut <= 0) { this.scroll.scroll_to_item(this.itemAt(i), "top"); return; }
    this.split = { id: row.id, cut };
    this.scroll.scroll_to_item(this.itemAt(i) + 1, "top");
  }

  pace() {
    const a = currentAgent(), beat = a ? `${a.address}:${a.status}:${a.since}` : "", f = this.feed();
    if (beat !== this.beat) { this.beat = beat; this.lastPoll = 0; this.composer.statusAt = 0; this.quietAt = Date.now(); }
    if (!onWindows() || a?.status === "working" || !f?.rows.length || Date.now() - (this.quietAt ?? 0) < BUSY_AFTER_MS || this.composer.receiptsOf(this.address).length) return POLL_MS;
    return QUIET_MS;
  }

  watchLog(cx) {
    const f = this.feed(), path = onWindows() ? f?.path : null, dir = path ? path.replace(/[\\/][^\\/]*$/, "") : null;
    if (!dir || this.watching === dir) return;
    this.watching = dir;
    cx.spawn(async (cx) => {
      while (this.watching === dir) {
        let ch = null;
        try { ch = await watchFolder(dir); } catch { }
        if (!ch?.length) { if (this.watching === dir) this.watching = null; return; }
        const name = String(this.feed()?.path ?? "").split(/[\\/]/).pop();
        if (ch.some((p) => String(p).endsWith(name) || samePath(p, dir))) { this.quietAt = Date.now(); this.lastPoll = Math.min(this.lastPoll, Date.now() - POLL_MS + LOG_MS); }
      }
    });
  }

  unstick() {
    const f = this.feed(), t = Date.now();
    if (!f || f.loaded) { this.waitAt = null; return; }
    this.waitAt ??= t;
    if (t - this.waitAt > STUCK_MS && t - this.lastPoll > STUCK_MS) { this.busy = 0; this.lastPoll = 0; sidecar.forgetCommands(); }
  }

  tick(cx) {
    this.follows(cx); this.unstick(); this.revive(cx); this.around(cx);
    if ([this.over, this.code].some((h) => h && h.off !== this.scrollY())) this.clearHover(cx);
    const placed = viewOnScreen("chat"), up = windowUp();
    const screen = placed === null ? shownScreen() : placed ? "chat" : "away";
    const awake = placed !== false && up;
    if (screen === "chat" && up && (this.screen !== "chat" || !this.up)) {
      if (this.screen !== "chat") { const f = this.feed(); if (f) closeWindow(f); this.follow = true; this.toNewest(); }
      if (this.screen !== undefined) { this.wayIn = (this.wayIn ?? 0) + 1; this.lastPoll = 0; this.composer.statusAt = 0; this.cardsDue = true; }
      if (this.pendingJump) this.pendingJump.since = Date.now();
      cx.notify();
    }
    this.screen = screen; this.up = up;
    if (this.helper.changed() || (this.wantReal && Date.now() - this.wheelAt >= REST_MS)) cx.notify();
    if (!awake) return;
    if (panelAway()) cx.spawn((cx) => pollPending(cx));
    const j = shared(KEY_JUMP);
    if (j?.at && j.at !== this.jumped) { this.jumped = j.at; if (term(j.terminal) === term(this.address)) this.pendingJump = { row: j.row, pages: 0, path: null, since: Date.now() }; }
    this.showJump(cx);
    const op = takeOpenPicture(this.openedPic); if (op) this.openedPic = op;
    const cq = takeChatQuote(); if (cq) this.composer.setQuote(cq.address, cq, cx);
    cx.spawn((cx) => this.composer.pollStatus(cx));
    const agent = currentAgent();
    const due = this.cardsDue; this.cardsDue = false;
    cx.spawn((cx) => this.cards.poll(cx, this.address, wanted(agent, this.feed() ? liveRows(this.feed()) : null), due));
    if (this.wantOlder) { this.wantOlder = false; cx.spawn((cx) => this.loadOlder(cx)); }
    if (this.wantNewer) { this.wantNewer = false; cx.spawn((cx) => this.loadNewer(cx)); }
    cx.spawn((cx) => this.pictures.tick(() => cx.notify()));
    this.watchLog(cx);
    if (Date.now() - this.lastPoll >= this.pace()) return this.poll(cx);
  }

  showJump(cx) {
    const p = this.pendingJump, f = this.feed();
    if (!p || !f || viewOnScreen("chat") === false || !windowUp()) return;
    if (!f.loaded || f.path === null) {
      if (Date.now() - p.since < JUMP_WAIT_MS) return;
      this.pendingJump = null;
      notify({ title: tr("Could not show the message"), body: tr("The chat could not read this agent's conversation."), level: "info", timeout: 4000 });
      return;
    }
    if (held(this.olderBusy, Date.now())) return;
    if (f.win) closeWindow(f);
    if (p.path !== null && p.path !== f.path) { this.pendingJump = null; return; }
    if (this.shownIndex(p.row) >= 0) { this.pendingJump = null; this.jumpTo(p.row, cx); return; }
    if (f.readFor !== this.wayIn && Date.now() - p.since < JUMP_WAIT_MS) return;
    if (p.path === null) p.path = f.path;
    const back = olderFrom(f);
    if (back !== null && p.pages < JUMP_PAGES && !p.failed) {
      p.pages++;
      cx.spawn(async (cx) => {
        const n = f.rows.length;
        await this.loadOlder(cx);
        if (f.rows.length === n && olderFrom(f) === back) p.failed = true;
        this.showJump(cx);
      });
      return;
    }
    this.pendingJump = null;
    notify(back === null
      ? { title: tr("Message not found"), body: tr("Could not find this message in the chat's conversation."), level: "info", timeout: 4000 }
      : { title: tr("Message not loaded"), body: tr("This message is older than what the chat has loaded. Scroll up to load older messages, then try again."), level: "info", timeout: 4000 });
  }

  async loadOlder(cx) {
    const f = this.feed();
    const before = f ? olderFrom(f) : null;
    if (before === null || held(this.olderBusy, Date.now())) return;
    const mine = this.olderBusy = Date.now(); cx.notify();
    try {
      const t0 = now();
      const gen = f.gen;
      const answer = await sidecar.older(f.address, before, f.path, await this.picturesOn(f));
      record("feed.older", now() - t0);
      const added = applyOlder(f, answer, before, gen);
      if (added && f === this.feed()) this.prepare(cx);
      if (added && f === this.feed()) { if (this.follow) this.toNewest(); else this.scroll.scroll_to_item(this.itemAt(Math.max(0, this.shownIndex(f.rows[added]?.id, false))), "top"); }
      const back = olderFrom(f);
      if (!added && f === this.feed() && back !== null && back < before && this.autoOlder < AUTO_OLDER) { this.autoOlder++; this.wantOlder = true; }
    } finally { if (this.olderBusy === mine) this.olderBusy = 0; cx.notify(); }
  }

  async loadNewer(cx) {
    const f = this.feed();
    const from = f ? newerFrom(f) : null;
    if (!from || held(this.newerBusy, Date.now()) || f.win.stuck) return;
    const mine = this.newerBusy = Date.now();
    try {
      const gen = f.gen;
      const answer = await sidecar.newer(f.address, from.after, from.until, f.path, await this.picturesOn(f));
      const added = applyNewer(f, answer, from.after, gen);
      if (!added && !answer.error && f.win && f.win.end === from.after) f.win.stuck = true;
    } finally { if (this.newerBusy === mine) this.newerBusy = 0; cx.notify(); }
  }

  atEnd() {
    const all = this.scroll.content_size?.()?.height, seen = this.scroll.viewport_size?.()?.height;
    return !(all > 0 && seen > 0) || all - seen - this.scrollY() < END_PX;
  }
  place() { const it = this.itemUnder(0); return { row: it?.row.id ?? this.firstRow(), y: this.scrollY(), first: this.shownRows()[0]?.id ?? null, width: this.width }; }
  sameList(o) { return Number.isFinite(o.y) && o.first === (this.shownRows()[0]?.id ?? null) && o.width === this.width; }
  aim(y) {
    const { items, tops } = this.drawn, n = items.length, seen = this.scroll.viewport_size?.()?.height, real = this.scroll.content_size?.()?.height, all = n ? tops[n - 1] + items[n - 1].h : 0;
    if (!n || !(seen > 0) || !(real > 0)) return this.split;
    const mid = Math.min(all - 1, Math.max(0, (y + seen / 2) * (real > seen ? all / real : 1)));
    let j = n - 1;
    while (j > 0 && tops[j] > mid) j--;
    const row = items[j].row, h = this.height(row), into = mid - (tops[j] - items[j].top), late = 2 * into > h - 1;
    const i = this.shownRows().findIndex((r) => r.id === row.id);
    this.split = { id: row.id, cut: Math.min(h - 1, Math.max(1, Math.round(late ? 2 * into - h : 2 * into))) };
    this.scroll.scroll_to_item(this.itemAt(i) + (late ? 1 : 0), "center");
    return this.split;
  }
  firstRow() { return this.shownRows()[this.rowAt(this.rangeStart ?? 0)]?.id ?? null; }

  async poll(cx) {
    const f = this.feed();
    if (!f || (this.busy && Date.now() - this.busy < READ_MS)) return;
    const mine = Date.now();
    this.busy = mine; this.lastPoll = mine;
    if (onWindows()) cx.spawn((cx) => this.composer.pollStatus(cx));
    const way = this.wayIn;
    try {
      const t0 = now();
      const answer = await sidecar.feed(f.address, f.cursor, this.hasPicture !== undefined && !machineOf(f.address) ? this.hasPicture : await this.picturesOn(f));
      if (this.busy !== mine) return;
      const t1 = now();
      const path = f.path;
      const at = answer.held && path ? -1 : applyFeed(f, answer);
      if (f.path !== path) this.pictures.forget(f.path);
      if (!answer.error) f.readFor = way;
      record("feed.exec", t1 - t0);
      record("feed.apply", now() - t1, at >= 0 ? 1 : 0);
      if (at >= 0 && f === this.feed()) {
        this.prepare(cx);
        if (this.follow) this.toNewest();
        cx.notify();
      }
    } finally { if (this.busy === mine) this.busy = 0; }
  }

  backToNewest(cx) {
    const f = this.feed();
    if (this.follow && !f?.win) return;
    if (f) closeWindow(f);
    this.follow = true; this.toNewest(); cx.notify();
  }

  async picturesOn(f) {
    if (machineOf(f.address)) return false;
    if (this.hasPicture !== undefined) return this.hasPicture;
    return (this.hasPicture = await sidecar.hasCommand("picture"));
  }

  toNewest() {
    this.over = null;
    const n = this.shownRows().length;
    if (n) this.scroll.scroll_to_item(this.itemAt(n - 1), "top");
  }

  sized(raw) {
    const zoom = appZoom(), size = { width: raw.width / zoom, height: raw.height / zoom };
    this.raw = { ...raw, zoom };
    noteWindowHeight(size, BAR_H); fit(size.width, size.height);
    this.cards.room = { w: size.width, h: size.height };
    if (Math.abs(size.width - this.width) < 1) return false;
    this.width = size.width;
    if (this.shownRows().length > DRAW_ROWS) this.owed = true;
    if (this.follow) this.toNewest();
    return true;
  }

  colWidth() { return columnWidth(this.width); }
  columnPad() { return Math.max(GUTTER, Math.floor((this.width - this.colWidth()) / 2)); }

  known(row, { w, k, zoom, key }) {
    const open = this.open.has(row.id), c = this.heights.get(row);
    if (c && c.w === w && c.open === open && c.k === k && c.zoom === zoom) return c.h;
    const seen = this.real.get(row);
    if (seen?.done && seen.h > 0 && seen.key === `${open}|${key}`) { this.heights.set(row, { w, open, k, zoom, h: seen.h }); return seen.h; }
    return null;
  }
  count(row, { w, k, zoom }) {
    const open = this.open.has(row.id), h = stepped(rowHeight(row, w, open, k, zoom));
    this.heights.set(row, { w, open, k, zoom, h });
    return h;
  }
  height(row) { const env = this.env(); return this.known(row, env) ?? this.count(row, env); }

  sizeKey() { return `${this.colWidth()}|${textScale()}|${appZoom()}`; }
  realKey(row) { return `${this.open.has(row.id)}|${this.sizing && Date.now() - this.sizing.at < 100 ? this.sizing.key : this.sizeKey()}`; }
  unsure(row) {
    if ((row.k !== "user" && row.k !== "assistant") || !row.text || row.text.length > REAL_CHARS) return false;
    const r = this.real.get(row);
    return !r || !r.done || r.key !== this.realKey(row);
  }
  rested(cx) {
    const left = REST_MS - (Date.now() - this.wheelAt);
    if (left > 0) { cx.timer.after(left, (cx) => this.rested(cx)); return; }
    this.realSoon = false;
    if (this.wantReal) cx.notify();
  }
  measured(row, key, px, cx) {
    const seen = this.real.get(row);
    if (seen?.key !== key || key !== this.realKey(row)) return;
    seen.at = Date.now();
    const h = stepped(Math.ceil(px / appZoom()));
    seen.h = h;
    if (h > this.height(row)) return this.setHeight(row, h, cx);
    if (h < this.height(row) && h > 2 * ROW_PAD_Y + FS) cx?.timer?.after?.(shrinkMs(row.text), (cx) => { if (this.real.get(row) === seen && seen.h === h && key === this.realKey(row) && h < this.height(row)) this.setHeight(row, h, cx); });
  }
  setHeight(row, h, cx) {
    this.heights.set(row, { w: this.colWidth(), open: this.open.has(row.id), k: textScale(), zoom: appZoom(), h });
    const base = this.bases.get(this.feed() ?? this), i = base ? base.rows.lastIndexOf(row) : -1;
    if (i >= 0) { if (!base.exact[i]) { base.exact[i] = true; base.left--; } if (base.sizes[i] !== h) { base.sizes[i] = h; base.items[i] = { ...base.items[i], h }; this.stack(base, i); } }
    if (this.fixing || !cx?.timer?.after) return;
    this.fixing = true;
    const show = (cx) => { if (this.follow) this.toNewest(); cx.notify(); };
    cx.timer.after(0, (cx) => { this.fixing = false; show(cx); cx.timer.after(16, (cx) => { if (this.follow) show(cx); }); });
  }
  realHeights(t) {
    if (!onWindows()) return null;
    const { items } = this.drawn, n = items.length, [from, to] = this.range ?? [n - REAL_ROWS, n];
    this.wantReal = false;
    const at = Date.now();
    if (at - this.wheelAt < REST_MS) return null;
    const no = ++this.drawNo, rows = [];
    for (const row of new Set(items.slice(Math.max(0, from), Math.max(0, to)).map((it) => it.row))) {
      if (!this.unsure(row)) continue;
      const key = this.realKey(row);
      let r = this.real.get(row);
      if (r?.key !== key) this.real.set(row, r = { key, at, no });
      if (r.no < no - 1) r.at = at;
      r.no = no;
      if (at - r.at >= settleMs(row.text) * (r.h > 0 ? 1 : 5)) r.done = true; else rows.push(row);
    }
    if (!rows.length) return null;
    this.wantReal = true;
    const w = this.colWidth(), t0 = Date.now(), first = rows.findIndex((r) => r.id === this.realNext);
    this.realNext = null;
    const turn = first > 0 ? [...rows.slice(first), ...rows.slice(0, first)] : rows;
    return div().absolute().left(0).top(0).w(w).h(NUDGE.hair).overflow_hidden().opacity(0).child(v_flex().w(w).children(turn.map((row, i) => {
      if (this.realNext || (i && Date.now() - t0 >= REAL_MS)) { this.realNext ??= row.id; return null; }
      const key = this.realKey(row);
      return div().id(`real-${row.id}@${key}`).w_full().flex_none().on_size_change((size, cx) => this.measured(row, key, size.height, cx)).child(this.body(row, t, `real-${row.id}`));
    }).filter(Boolean)));
  }

  sizer(row, vid) {
    if (vid !== `real-${row.id}`) return null;
    const key = this.realKey(row), seen = this.real.get(row);
    return (i, px) => { if (seen?.key === key) { (seen.blocks ??= [])[i] = px / appZoom(); seen.rev = (seen.rev ?? 0) + 1; } };
  }

  body(row, t, vid = row.id) {
    const md = (text, w = this.colWidth()) => markdownView(`${vid}-${this.realKey(row)}`, text || "", t, w, textScale(), row.k === "assistant" ? row.links : null, this.findBar.marks(row.id), appZoom(), this.sizer(row, vid));
    switch (row.k) {
      case "user":
        if (row.from != null) return this.agentNote(row, t, md);
        return h_flex().w_full().justify_end().py(ROW_PAD_Y)
          .child(v_flex().max_w(bubbleWidth(this.colWidth())).px(BUBBLE_PAD_X).py(BUBBLE_PAD_Y).gap(BUBBLE_GAP).rounded(RADIUS.xl).bg(t.raised).text_color(t.foreground)
            .when(Boolean(saidText(row)), (el) => el.child(md(saidText(row), bubbleTextWidth(this.colWidth()))))
            .when(showsPictures(row), (el) => el.child(h_flex().w_full().justify_end().child(this.strip(row, t, stripLayout(picsOf(row), bubbleTextWidth(this.colWidth()))))))
            .when(!showsPictures(row) && Boolean(row.images), (el) => el.child(div().text_size(IMAGES_FS).text_color(t.muted).child(trn(row.images, "1 image", "{0} images")))));
      case "assistant":
        return div().w_full().py(ROW_PAD_Y).text_color(t.foreground).child(md(row.text));
      case "fold": return this.fold(row, t);
      case "tools": return this.tools(row, t);
      case "sep":
        return h_flex().w_full().h(SEP_H).items_center().justify_center().text_size(TYPE.meta.size).text_color(t.dim).child(sayRow(row.text));
      case "footer":
        return div().w_full().h(FOOTER_H).pt(SPACE.s1).text_size(TYPE.meta.size).text_color(t.dim).child(sayRow(row.text));
      case "status":
        return h_flex().w_full().h(STATUS_H).items_center().justify_center().text_size(TYPE.meta.size).text_color(t.muted).child(sayRow(row.text));
      case "perm": {
        const what = sayTool(oneLine(row.text || row.perm?.title || row.perm?.tool)) || tr("a tool");
        const pending = row.perm?.state === "pending";
        return h_flex().w_full().h(CARD_ROW_H).items_center().child(chip(t)
          .child(pending ? svg(icon("spinner")).size(ICON_SIZE).text_color(t.working).spin(MOTION.spin) : svg(icon("check")).size(ICON_SIZE).text_color(t.dim))
          .child(div().max_w(Math.floor(this.colWidth() * 0.8)).truncate().child(pending ? tr("Running · {0}", what) : what)));
      }
      case "question":
        return this.note(t, row.question?.state === "pending" ? tr("The agent asks a question") : tr("Question answered"));
      default:
        return div().h(OTHER_H);
    }
  }

  note(t, text) {
    return h_flex().w_full().h(CARD_ROW_H).items_center().child(div().px(SPACE.s3).py(SPACE.s2).rounded(RADIUS.m).bg(t.raised)
      .text_size(TYPE.ui.size).text_color(t.muted).truncate().child(oneLine(text)));
  }

  agentNote(row, t, md) {
    const open = this.open.has(row.id);
    const box = v_flex().w_full().py(CHIP_PAD_Y).gap(CHIP_GAP)
      .child(h_flex().child(chip(t)
        .child(div().max_w(this.colWidth() - 40).truncate().child(`↳ ${noteSender(row.from)}: ${oneLine(row.text)}`))
        .child(svg(icon(open ? "chevron-up" : "chevron-down")).size(ICON_SIZE).flex_none().text_color(t.dim))));
    if (!open) return box;
    return box.child(div().pl(OPEN_INDENT).text_color(t.muted).child(md(row.text, this.colWidth() - OPEN_INDENT)));
  }

  tools(row, t) {
    const open = this.open.has(row.id);
    const chips = row.chips || [];
    const running = chips.some((c) => (c.calls || []).some((k) => !k.done));
    const box = v_flex().w_full().py(CHIP_PAD_Y).gap(CHIP_GAP)
      .child(h_flex().gap(SPACE.s2).flex_wrap().children(chips.map((c) =>
        chip(t)
          .child(svg(chipIcon(c.symbol)).size(ICON_SIZE).flex_none())
          .child(sayTool(oneLine(c.text)))
          .when(running, (el) => el.child(svg(icon("spinner")).size(ICON_SIZE).text_color(t.working).spin(MOTION.spin)))
          .child(svg(icon(open ? "chevron-up" : "chevron-down")).size(ICON_SIZE).flex_none().text_color(t.dim)))));
    const pics = showsPictures(row) ? this.strip(row, t, stripLayout(picsOf(row), this.colWidth(), !open)) : null;
    if (!open) return pics ? box.child(pics) : box;
    const calls = chips.flatMap((c) => c.calls || []);
    return box.child(v_flex().pl(OPEN_INDENT).gap(0).children(calls.map((k) => h_flex().h(CALL_H).overflow_hidden().gap(SPACE.s2).items_center().text_size(TYPE.meta.size)
      .child(div().flex_none().text_color(t.foreground).child(oneLine(k.name) || tr("tool")))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(oneLine(k.summary)))
      .child(k.error ? h_flex().flex_none().gap(SPACE.s1).items_center().text_color(t.foreground).child(D.dot(div(), t.blocked)).child(tr("failed"))
        : k.done ? svg(icon("check")).size(ICON_SIZE).flex_none().text_color(t.dim)
        : svg(icon("spinner")).size(ICON_SIZE).flex_none().text_color(t.working).spin(MOTION.spin)))))
      .when(Boolean(pics), (el) => el.child(pics));
  }

  strip(row, t, layout) {
    const log = this.feed()?.path ?? null, all = drawable(picsOf(row)), z = appZoom();
    const box = { w: Math.round(PIC_W * z * 2), h: Math.round(layout.maxH * z * 2) };
    const tiles = layout.tiles.map((tile) => {
      const s = log ? this.pictures.want(log, all[tile.i], box) : { failed: true };
      const el = div().absolute().left(tile.x).top(tile.y).w(tile.w).h(tile.h).rounded(RADIUS.s).overflow_hidden().bg(t.chrome);
      if (s.src) return el.child(image(s.src).w(tile.w).h(tile.h));
      el.border(1).border_color(t.border);
      return s.failed && tile.w >= 64 ? el.flex().items_center().justify_center().px(SPACE.s1).text_size(TYPE.meta.size).text_color(t.dim).child(div().max_w_full().whitespace_normal().child(all[tile.i].attached ? tr("Picture not found: {0}", all[tile.i].file.split(/[\\/]/).at(-1)) : tr("Picture not available"))) : el;
    });
    const m = layout.more;
    if (m) tiles.push(div().absolute().left(m.x).top(m.y).w(m.w).h(m.h).rounded(RADIUS.s).bg(t.chrome).flex().items_center().justify_center()
      .text_size(TYPE.ui.size).text_color(t.muted).child(`+${m.n}`));
    return div().relative().flex_none().w(layout.w).h(layout.h).children(tiles);
  }

  pictureAt(row, x, y) {
    const pad = Math.max(GUTTER, Math.floor((this.width - this.colWidth()) / 2));
    const b = pictureBox(row, this.colWidth(), this.open.has(row.id), textScale(), appZoom());
    return b ? stripHit(b.layout, x - pad - b.x, y - b.y) : null;
  }

  pressIn(i) {
    const p = this.press;
    if (!p || Date.now() - p.at > 2000) return null;
    const rows = this.shownRows(), k = this.shrunk();
    const base = this.bases.get(this.feed()), top = base?.rows === rows ? base.tops[i] : rows.slice(0, i).reduce((a, r) => a + this.height(r), 0);
    return { x: p.x, y: p.y + (this.scroll.offset?.()?.y ?? 0) - top * k };
  }

  rowUnder(base) {
    const at = this.scrollY() / this.shrunk();
    let a = 0, b = base.tops.length;
    while (a < b) { const mid = (a + b) >> 1; if (base.tops[mid] <= at) a = mid + 1; else b = mid; }
    return Math.max(0, a - 1);
  }
  item(it, t) {
    if (it.row.k === "gap") return div().h(it.h).w_full();
    const pad = this.columnPad();
    const box = div().h(it.h).w_full().pl(pad).pr(pad).overflow_hidden();
    if (onWindows()) box.relative().child(underlay(it.key));
    if (!it.top) return box.child(this.body(it.row, t));
    return box.relative().child(div().absolute().top(-it.top).left(pad).right(pad).h(this.height(it.row)).child(this.body(it.row, t, it.key)));
  }

  rowMenu(key, e) {
    const rows = this.shownRows();
    const part2 = typeof key === "string" && key.endsWith(PART2);
    if (part2) key = key.slice(0, -PART2.length);
    const i = rows.findIndex((r) => r.id === key);
    const row = rows[i], y = e?.local_position?.y;
    const y0 = typeof y === "number" && part2 && this.split?.id === key ? y + this.split.cut : y;
    if (!row) return null;
    const z = appZoom(), lp = e?.local_position;
    const cut = part2 && this.split?.id === key ? this.split.cut : 0;
    const hit = lp && showsPictures(row) ? this.pictureAt(row, lp.x / z, lp.y / z + cut) : null;
    const pic = hit?.i != null ? { label: tr("Open picture"), act: "open-picture", args: { log: this.feed()?.path, pic: drawable(picsOf(row))[hit.i] } } : null;
    if (!(row.k === "assistant" || row.k === "user")) return pic ? openMenu(menuItems("消息菜单", [["打开图片", pic]])) : null;
    const items = pic ? [["打开图片", pic]] : [];
    const at = textBox(row, this.colWidth(), this.open.has(row.id));
    const real = at && typeof y0 === "number" && onWindows() ? this.codeBoxesOf(row).find((b) => y0 / z >= b.top && y0 / z <= b.bottom)?.text ?? null : undefined;
    const code = real !== undefined ? real : at && typeof y0 === "number" ? codeBlockAt(row.text || "", at.w, y0 - at.y, textScale(), appZoom()) : null;
    if (code !== null) items.push(["复制代码", { label: tr("Copy code"), act: "copy", args: { text: code } }]);
    items.push(["复制消息", { label: tr("Copy message"), act: "copy", args: { text: row.text || "" } }]);
    const q = rowQuote(row);
    if (q.anchor && this.address) items.push(["引用", { label: tr("Quote"), act: "quote", args: { address: this.address, ...q } }]);
    return openMenu(menuItems("消息菜单", items));
  }

  click(key, cx) {
    if (typeof key === "string" && key.endsWith(PART2)) key = key.slice(0, -PART2.length);
    const rows = this.shownRows();
    const row = rows.find((r) => r.id === key);
    if (!row) return;
    const i = rows.indexOf(row), at = showsPictures(row) ? this.pressIn(i) : null;
    const hit = at ? this.pictureAt(row, at.x, at.y) : null;
    this.press = null;
    if (hit?.i != null || hit?.more) { openViewer(this.feed()?.path, picsOf(row), hit.more ? PIC_MAX : hit.i); return; }
    if (row.k === "fold" || row.k === "tools" || (row.k === "user" && row.from != null)) {
      if (this.open.has(row.id)) this.open.delete(row.id); else this.open.add(row.id);
      this.prepare(cx); cx.notify();
    }
  }

  scrollY() { return this.scroll.offset?.()?.y ?? 0; }

  setOver(id, cx) {
    const off = this.scrollY();
    if (id === null ? !this.over : this.over?.id === id && this.over.off === off) return;
    this.over = id === null ? null : { id, off };
    cx.notify();
  }

  clearHover(cx) { this.setOver(null, cx); this.setCode(null, cx); }

  topRow() {
    const u = this.itemUnder(0);
    return u ? { id: u.row.id, part: (this.scrollY() / this.shrunk() - u.top) / Math.max(1, this.height(u.row)) } : null;
  }

  holdRow(at, cx) {
    const hold = this.hold = { at };
    for (const ms of HOLD_MS) cx.timer.after(ms, (cx) => {
      if (this.hold !== hold) return;
      if (this.follow) this.toNewest();
      else if (at) {
        const { items, tops } = this.drawn, i = items.findIndex((it) => it.row.id === at.id);
        const y = i < 0 ? null : (tops[i] - items[i].top + at.part * this.height(items[i].row)) * this.shrunk();
        if (y !== null && Math.abs(y - this.scrollY()) > 1) this.aim(y);
      }
      if (ms === HOLD_MS.at(-1)) this.hold = null;
      cx.notify();
    });
  }

  shrunk() {
    const { items, tops } = this.drawn, n = items.length, real = this.scroll.content_size?.()?.height, seen = this.scroll.viewport_size?.()?.height;
    const all = n ? tops[n - 1] + items[n - 1].h : 0;
    return onWindows() && real > seen && all > 0 && Math.abs(real - all) < all * 0.02 ? real / all : 1;
  }

  itemUnder(y) {
    const { items, tops } = this.drawn, at = (y + this.scrollY()) / this.shrunk();
    let lo = 0, hi = items.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tops[mid] <= at) lo = mid + 1; else hi = mid; }
    const it = items[lo - 1];
    return it && at < tops[lo - 1] + it.h ? { row: it.row, top: tops[lo - 1] - it.top } : null;
  }

  quotableAt(y) {
    const row = this.itemUnder(y)?.row;
    if (!row) return null;
    if (row.id === this.over?.id) return row.id;
    return (row.k === "assistant" || (row.k === "user" && row.from == null)) && rowQuote(row).anchor ? row.id : null;
  }

  hoverRow(e, cx) {
    const p = e?.local_position, z = appZoom(), b = this.quoteAt;
    if (!p || e.pressed_button) return this.clearHover(cx);
    const x = p.x / z, y = p.y / z;
    this.setCode(this.codeUnder(x, y), cx);
    if (this.over && b && x >= b.x - extras("消息悬停").length * (QUOTE + 4) && x < b.x + QUOTE && y >= b.y && y < b.y + QUOTE) return;
    this.setOver(this.quotableAt(y), cx);
  }

  quoteRow(id, cx) {
    const row = this.shownRows().find((r) => r.id === id), q = row ? rowQuote(row) : null;
    if (q?.anchor && this.address) this.composer.setQuote(this.address, q, cx);
  }

  quoteBox() {
    const { items, tops } = this.drawn, off = this.scrollY();
    if (!this.over || this.over.off !== off) return null;
    const i = items.findLastIndex((it) => it.row.id === this.over.id);
    if (i < 0) return null;
    const seen = this.scroll.viewport_size?.()?.height, view = seen > 0 ? seen : Infinity;
    const y = Math.min((tops[i] + items[i].h) * this.shrunk() - off - QUOTE_UP, view - QUOTE - 2);
    return y < 0 ? null : { x: this.columnPad() + this.colWidth() - QUOTE, y };
  }

  quoteButton(t) {
    const b = this.quoteAt = this.quoteBox(), id = this.over?.id;
    if (!b) return b;
    const mine = extras("消息悬停"), quote = listed("消息悬停", "引用") && D.button(div().id(`quote-${id}`).tooltip(labelOf("引用", tr("Quote"))), t, { kind: "ghost", small: true, icon: true, tab: false, fn: (cx) => this.quoteRow(id, cx) }).bg(t.background)
      .child(svg(iconPath(iconOf("引用", "quote"))).size(SPACE.s3));
    if (!mine.length) return quote && quote.absolute().left(b.x).top(b.y);
    const n = mine.length + (quote ? 1 : 0);
    return h_flex().id(`hover-${id}`).absolute().left(b.x - (n - 1) * (QUOTE + 4)).top(b.y).gap(SPACE.s1)
      .children([...mine.map((name) => round(t, name, { small: true })), ...(quote ? [quote] : [])]);
  }

  codeBoxesOf(row) {
    const w = this.colWidth(), open = this.open.has(row.id), k = textScale(), zoom = appZoom();
    const c = this.boxes.get(row);
    const real = this.real.get(row), rev = real?.key === this.realKey(row) ? real.rev ?? 0 : 0;
    if (c && c.w === w && c.open === open && c.k === k && c.zoom === zoom && c.rev === rev) return c.list;
    const at = textBox(row, w, open);
    const list = at ? ((rev ? realCodeBoxes(row.text, real.blocks) : null) ?? codeBoxes(row.text, at.w, k, zoom))
      .map((b) => ({ left: at.x, right: at.x + at.w, top: at.y + b.top, bottom: at.y + b.bottom, text: b.text })) : [];
    this.boxes.set(row, { w, open, k, zoom, rev, list });
    return list;
  }

  codeUnder(x, y) {
    const it = this.itemUnder(y);
    if (!it) return null;
    const cx = x - this.columnPad(), cy = y + this.scrollY() - it.top;
    const n = this.codeBoxesOf(it.row).findIndex((b) => cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom);
    return n < 0 ? null : { id: it.row.id, n };
  }

  setCode(at, cx) {
    const off = this.scrollY(), c = this.code;
    if (!at ? !c : c?.id === at.id && c.n === at.n && c.off === off) return;
    this.code = at && { ...at, off };
    cx.notify();
  }

  copyCode(at, text, cx) {
    cx.write_to_clipboard?.(text);
    const mark = this.copied = { id: at.id, n: at.n };
    cx.timer.after(COPIED_MS, (cx) => { if (this.copied === mark) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  copyChip(t, at, text) {
    const done = this.copied?.id === at.id && this.copied.n === at.n;
    return h_flex().id(`copy-code-${at.id}-${at.n}`).w(COPY_W).h(COPY_H).gap(SPACE.s1)
      .items_center().justify_center().rounded(RADIUS.s).bg(t.background).border(1).border_color(t.border)
      .text_size(TYPE.meta.size).text_color(done ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => this.copyCode(at, text, cx))
      .child(svg(icon(done ? "check" : "copy")).size(ICON_SIZE).flex_none())
      .child(done ? tr("Copied") : tr("Copy"));
  }

  copyButton(t) {
    const at = this.code, off = this.scrollY();
    if (!at || at.off !== off || !listed("消息悬停", "复制代码")) return null;
    const { items, tops } = this.drawn, i = items.findIndex((it) => it.row.id === at.id);
    const box = i < 0 ? null : this.codeBoxesOf(items[i].row)[at.n];
    if (!box) return null;
    const top = tops[i] - items[i].top, pad = this.columnPad(), seen = this.scroll.viewport_size?.()?.height;
    const p = copyPlace({ left: pad + box.left, right: pad + box.right, top: top + box.top, bottom: top + box.bottom }, off, seen > 0 ? seen : Infinity);
    if (!p) return null;
    return this.copyChip(t, at, box.text).absolute().left(p.x).top(p.y);
  }

  problem(t, err) {
    if (isRemoteProblem(err)) return this.helper.problem(t, err, machineOf(this.address), this.refresh);
    if (err.code === "remote-off") return this.center(t, err.message || tr("Loomr does not run its helper on other machines. To change it: Loomr settings."));
    const say = {
      "not-agent": tr("This terminal runs no agent."),
      "no-terminal": tr("This agent's terminal is gone."),
      "no-core": tr("herdr-core is not running."),
      core: tr("herdr-core did not answer. Trying again."),
      locate: tr("This agent's conversation was not found yet."),
      read: tr("This agent's conversation could not be read."),
      "no-sidecar": tr("The Flockbook helper is missing. Get it from github.com/minchenlee/flockbook/releases."),
      protocol: tr("The Flockbook helper does not match this version. Install both again."),
    }[err.code] ?? tr("The conversation could not be loaded.");
    return v_flex().size_full().items_center().justify_center().gap(SPACE.s2).px(SPACE.s8)
      .child(div().text_size(TYPE.ui.size).text_color(t.foreground).child(say))
      .child(div().max_w(560).text_size(TYPE.meta.size).text_color(t.dim).truncate().child(err.message || ""));
  }

  middle(card) { return v_flex().size_full().items_center().justify_center().px(SPACE.s6).child(card); }

  center(t, text) {
    return v_flex().size_full().items_center().justify_center().px(SPACE.s6).text_size(TYPE.ui.size).text_color(t.muted).child(text);
  }

  list(t, f, cx) {
    const rows = this.shownRows(f), env = this.env();
    let base = this.bases.get(f);
    if (!this.fits(base, rows, env)) {
      if (rows.length <= DRAW_ROWS) base = this.baseFor(rows, env, Date.now() < this.tightUntil ? 0 : Date.now() + this.heightMs);
      else { this.owe(cx); if (!base) return null; }
    }
    this.rough = base.left;
    const { items, sizes, all, lo = 0 } = this.drawn = this.laid(base), n = items.length, address = this.address, total = base.rows.length, under = items.at(-1)?.key === "gap-under";
    const box = v_flex().id("chat-rows").relative().flex_1().min_h(0)
      .on_mouse_move((e, cx) => this.hoverRow(e, cx))
      .on_hover((on, cx) => { if (!on) this.clearHover(cx); })
      .on_mouse_down("left", (e) => { const p = e?.local_position, z = appZoom(); this.press = p ? { x: p.x / z, y: p.y / z, at: Date.now() } : null; })
      .on_scroll_wheel((e, cx) => {
        const up = e?.delta?.y > 0;
        this.touched = true; this.hold = null;
        this.clearHover(cx);
        if (onWindows()) { this.wheelAt = Date.now(); if (!this.realSoon) { this.realSoon = true; cx.timer.after(REST_MS, (cx) => this.rested(cx)); } }
        if (this.follow && up) { this.follow = false; cx.notify(); }
        if (up && this.topSeen && olderFrom(f) !== null) this.wantOlder = true;
      })
      .child(v_virtual_list("chat", n, sizes, (i) => items[i].key, (range) => {
        const t0 = now();
        this.listing = address;
        if (total > MOST_ROWS && range.end > 1) {
          const mid = this.rowAt((range.start + range.end) >> 1), gap = items[(range.start + range.end) >> 1]?.row.k === "gap", row = gap ? this.rowUnder(base) : mid;
          if (gap || (lo > 0 && row < lo + NEAR_ROWS) || (under && row > lo + MOST_ROWS - NEAR_ROWS)) this.wantLo = Math.max(0, Math.min(total - MOST_ROWS, row - Math.floor(MOST_ROWS / 2)));
        }
        if (range.end >= n && !under) { if (f.win) { if (!f.win.stuck && !held(this.newerBusy, Date.now())) this.wantNewer = true; } else if (!this.hold && this.atEnd()) this.follow = true; }
        this.topSeen = range.start === 0 && lo === 0; this.rangeStart = range.start;
        this.range = [range.start, range.end]; if (onWindows()) this.wantReal = Date.now() - this.wheelAt < REST_MS || items.slice(range.start, range.end).some((it) => this.unsure(it.row));
        const fits = (range.end >= n && !under) || all < (shared(KEY_WIN_H) ?? 800) + FILL_PX;
        if (this.topSeen && fits && !this.wantOlder && !held(this.olderBusy, Date.now()) && this.autoOlder < AUTO_OLDER && olderFrom(f) !== null) {
          this.autoOlder++; this.wantOlder = true;
        }
        const out = [];
        this.sizing = { key: this.sizeKey(), at: Date.now() };
        for (let i = range.start; i < range.end; i++) out.push(this.item(items[i], t));
        this.sizing = null; this.listing = null; this.solid = address;
        record("chat.rows", now() - t0, range.end - range.start);
        return out;
      }).track_scroll(this.scroll).on_item_click((key, cx) => this.click(key, cx))
        .on_item_secondary_click((key, e) => this.rowMenu(key, e)))
      .child(Scrollbar.vertical("chat").absolute().inset_0());
    const real = this.realHeights(t);
    if (real) box.child(real);
    const quote = this.quoteButton(t);
    if (quote) box.child(quote);
    const copy = this.copyButton(t);
    if (copy) box.child(copy);
    if (n) {
      box.child(h_flex().absolute().bottom(12).left(0).right(0).justify_center()
        .child(D.button(div().id("jump").tooltip(tr("Back to newest")), t, { kind: "sec", icon: true, off: this.follow, tab: false, fn: (cx) => this.backToNewest(cx) }).shadow_sm()
          .opacity(this.follow ? 0 : 1).transition("opacity", MOTION.enter)
          .child(svg(icon("arrow-down")).size(ICON_SIZE))));
    }
    if (f.win) box.child(h_flex().absolute().top(6).left(0).right(0).justify_center()
      .child(D.toast(h_flex().id("window"), t)
        .child(tr("Showing an older part of the conversation ·"))
        .child(D.button(div().id("window-back"), t, { small: true, tab: false, fn: (cx) => this.backToNewest(cx) }).child(tr("Back to newest")))));
    if (held(this.olderBusy, Date.now())) box.child(h_flex().absolute().top(f.win ? 40 : 6).left(0).right(0).justify_center()
      .child(D.toast(h_flex().id("older"), t).pr(SPACE.s4)
        .child(svg(icon("spinner")).size(ICON_SIZE).spin(MOTION.spin)).child(tr("Loading earlier messages"))));
    return box;
  }

  topBar(t) {
    const names = extras("对话顶部").filter((n) => n !== "右栏" || panelAway());
    if (!names.length) return null;
    return h_flex().id("chat-top").w_full().h(BAR).flex_none().pr(SPACE.s2).pl(sideHidden() ? BAR + SPACE.s1 : SPACE.s3).gap(SPACE.s1).items_center().justify_end()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).children(names.map((n) => (n === "右栏" ? panelButton(t, pendingCount()) : round(t, n))));
  }

  hear(cx) {
    const asks = [KEY_FIND, KEY_QUOTE, KEY_FILL].map((k) => shared(k)?.at ?? 0).join();
    if (asks === this.heard) return;
    this.heard = asks;
    cx.timer?.after?.(0, (cx) => { this.findBar.keys(cx); this.composer.asks?.(cx); });
  }

  takeKeys(cx) {
    const at = shared(KEY_ASKED) ?? 0, space = activeSpace(), here = space ? `${space.id}:${activeTab()?.id}` : null;
    const asked = at !== this.askedAt && Date.now() - at <= KEYS_MS, moved = Boolean(here && this.hereWas) && here !== this.hereWas && !screensSplit(), held = this.held;
    this.askedAt = at; this.hereWas = here ?? this.hereWas; this.held = shared(KEY_TERM) ? (moved ? held : typingIn()) : null;
    if (!asked && (!moved || this.held)) return;
    this.giveKeys(cx);
  }
  giveKeys(cx) {
    cx.timer?.after?.(KEYS_SETTLE_MS, () => { if ((this.address || this.standsFor) && shownScreen() === "chat" && viewOnScreen("chat") !== false && !this.findBar.on && !this.cards.byAgent.get(this.address)?.card) this.composer.input.focus?.(); });
  }
  follows(cx, drawing = false) {
    this.takeKeys(cx);
    const a = currentAgent()?.address ?? null;
    if (a === this.address) return;
    this.switchTo(a); this.lastPoll = 0; this.busy = 0; this.waitAt = null; if (!drawing) cx.notify();
    if (a && viewOnScreen("chat") !== false && windowUp()) cx.timer?.after?.(0, (cx) => this.poll(cx));
  }

  render(cx) {
    const t0 = now();
    this.drawing = Date.now();
    this.follows(cx, true);
    if (onWindows()) this.hear(cx);
    try {
      const el = oneLook(() => this.draw(cx));
      this.painted = this.address; this.drawing = 0;
      return el;
    } finally { record("chat.render", now() - t0); }
  }

  draw(cx) {
    const t = theme(), raw = this.raw;
    if (raw && raw.zoom !== appZoom()) { this.width = raw.width / appZoom(); this.raw = { ...raw, zoom: appZoom() }; cx.timer.after(0, (cx) => { this.sized(this.raw); cx.notify(); }); }
    rhythm.whole = onWindows();
    const topWas = this.topRow(), scale = textScale(), rescaled = this.scaleWas !== null && this.scaleWas !== scale;
    this.scaleWas = scale;
    if (rhythm.line !== custom().style.line) { rhythm.line = custom().style.line; this.real = new WeakMap(); this.heights = new WeakMap(); this.boxes = new WeakMap(); }
    const f = this.feed();
    const tab = activeTab(), at = this.address ?? tabTerminal(tab), gate = gateAt(at), started = startAt(at);
    const stands = !f && at && !gate && started && !started.failed ? at : null;
    if (stands !== this.standsFor) { this.standsFor = stands; if (stands) this.giveKeys(cx); }
    let main;
    if (started?.failed) main = this.middle(failCard(t, started, tab));
    else if (gate && !f?.rows.length) main = this.middle(gateCard(t, gate, at));
    else if (!f && started) main = this.center(t, tr("Starting {0}…", engineName(started.agent)));
    else if (!f && (machines?.() ?? []).some((m) => m.name === null && m.layout === "loading")) main = this.center(t, tr("Loading…"));
    else if (!f) main = this.center(t, (at && isMarked(at) ? tr("Starting {0}…", engineName(shared(KEY_GUARDED)?.agents?.[at.replace(/^hc:/, "")])) : tr("No agent to show. Start one with +.")));
    else if (f.error && !f.rows.length) main = this.problem(t, f.error);
    else if (!f.loaded) main = this.center(t, this.waitAt && Date.now() - this.waitAt > STUCK_MS ? tr("Still reading this conversation. Trying again.") : tr("Loading…"));
    else if (!f.rows.length) main = this.center(t, f.path ? tr("No messages yet.") : tr("Loomr has not found this agent's log yet. A new agent writes one after its first message."));
    else {
      const top = rescaled && !this.follow ? topWas : null;
      if (rescaled) this.holdRow(top, cx);
      main = this.list(t, f, cx) ?? this.center(t, tr("Loading…"));
    }
    if (this.rough) this.settle(cx);
    const stop = (_e, cx) => cx.stop_propagation();
    if (f) this.composer.reconcile(f.address, liveRows(f));
    const top = this.topBar(t), note = errorNote(t, "custom-bad");
    const receipts = f ? this.composer.receiptsView(f.address, t, this.colWidth()) : null;
    return watchEdge(v_flex().id("root").relative().size_full().min_w(0).bg(t.background))
      .on_size_change((size, cx) => { if (this.sized(size)) { if (this.owed) this.prepare(cx); cx.notify(); } })
      .on_drop((e, cx) => this.composer.addFiles(e?.paths, cx))
      .on_key_down((e, cx) => { const go = spaceKey(e), shut = e?.key === "escape" && shared(KEY_TERM) && !typingIn(); if (go || shut) { cx.stop_propagation?.(); if (go) run(go); else openTerminal(null); } else if (e?.key === "escape" && (endPeek() || escapePanel())) cx.stop_propagation?.(); })
      .when(Boolean(top), (el) => el.child(top))
      .when(Boolean(note), (el) => el.child(div().w_full().px(SPACE.s4).py(SPACE.s2).flex_none().child(note)))
      .when(this.findBar.on && !this.findBar.floating(), (el) => el.child(this.findBar.view(t, stop)))
      .child(v_flex().id("chat-view").flex_1().min_h(0).when(onWindows(), (el) => el.on_size_change((_size, cx) => { if (this.follow) { this.toNewest(); cx.notify(); } }))
        .child(this.appear.wrap(main, "chat-body", this.address, cx).flex_1().min_h(0).flex().flex_col())
        .when(Boolean(receipts), (el) => el.child(div().id("receipts-col").w_full().flex_none().pl(this.columnPad()).pr(this.columnPad())
          .child(receipts))))
      .when(Boolean(this.helper.removeCard(t, this.refresh)), (el) => el.child(h_flex().w_full().px(SPACE.s4).pt(SPACE.s2).justify_center()
        .on_mouse_down("left", stop).child(this.helper.removeCard(t, this.refresh))))
      .when(Boolean(f) && f.error?.code !== "not-agent" && !isRemoteProblem(f.error), (el) => {
        const card = gate && f.rows.length && !(gate.kind === "permission" && this.cards.card(this.address)) ? gateCard(t, gate, this.address, "chat-gate") : this.cards.view(this.address, t, "chat-card");
        if (card) el.child(this.appear.wrap(h_flex().w_full().px(SPACE.s4).pt(SPACE.s2).justify_center().on_mouse_down("left", stop).child(card), "chat-card-in", `${this.address}:${this.cards.key?.(this.address) ?? ""}`, cx, 10));
        return el.child(div().id("composer-size").w_full().on_mouse_down("left", stop).on_size_change((size, cx) => { noteInputHeight(size); if (this.follow) { this.toNewest(); cx?.notify?.(); } }).child(this.composer.render(currentAgent(), t)));
      })
      .when(Boolean(stands), (el) => el.child(div().id("composer-size").w_full().on_mouse_down("left", stop).child(this.composer.render({ address: stands }, t))))
      .when(Boolean(this.findBar.floating()), (el) => el.child(this.findBar.view(t, stop)))
      .when(sideHidden(), (el) => el.child(sideButton(t)));
  }
}
