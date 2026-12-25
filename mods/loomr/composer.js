import * as D from "./core/design.js";
import { CONTROL, ICON_SIZE, MOTION, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { Textarea, TextareaState } from "gpui-base";
import { div, v_flex, h_flex, host } from "./ui.js";
import { agents, panes, exec, hc, run, window, pickFiles } from "herdr";
import { icon, currentAgent, elsewhere, sayElsewhere } from "./state.js";
import { revealTerminal } from "./terminal.js";
import * as sidecar from "./sidecar.js";
import { setting, textScale } from "./config.js";
import { round, spec, iconPath } from "./buttons.js";
import { custom, inner } from "./custom.js";
import { gateAt, onWindows } from "./desk.js";
import { keepKeys } from "./keys.js";
import { watchComposerQuote, skillList } from "./loomr.js";
import { withFiles, AGENT_CHANGED, fuzzyCommands, mergeSkills, RECEIPT_STATE, receiptStuck, reconcileReceipts, userRowIds, filesLabel, receiptPreview, formatChatQuote, clipAnchor, bare, BOX_FULL, boxFull, AGENT_ASKS, agentAsks } from "./core/herd.js";
import { BUBBLE_PAD_X, BUBBLE_PAD_Y, BUBBLE_GAP, IMAGES_FS, bubbleWidth } from "./metrics.js";
import { tr, live } from "./core/i18n.js";
import { held } from "./core/hold.js";

export const STATUS_MS = 5000;
const STATUS_QUIET_MS = 30_000;
export const WENT_OUT = ["sent", "unconfirmed", "unsubmitted"];
export const UNSUBMITTED = "The text is in the agent's box but did not go. Press Enter in the terminal.";
export const NOT_SENT = "The message was not sent.";
export const BOX_HAS_TEXT = "Not sent: the agent's box in the terminal already has text in it. Clear and resend erases that text, then sends this message.";
export const BOX_KEPT = "Not sent: the text in the agent's box could not be cleared from here. Open the terminal, clear it there, then resend.";
export const BOX_ASKS = "Not sent: the agent is waiting for an answer in the terminal. Open it and answer there, then resend.";
export const STILL_ASKS = "Still not sent: the agent is still waiting for an answer in the terminal. Answer it there first, then retry.";
const ASKED = { result: "failed", code: AGENT_ASKS, note: BOX_ASKS };
const CLEAR_KEYS = [...Array(24).fill("ctrl+k"), ...Array(24).fill("ctrl+u")], CLEAR_ROUNDS = 4;
async function clearBox(address) {
  try { return (await hc(["keys", bare(address), ...CLEAR_KEYS]))?.code === 0; } catch { return false; }
}
const stopped = (address) => (agents() ?? []).find((x) => x.address === address)?.status === "blocked";
const asksNow = (address) => Boolean(gateAt(address));
export const RECEIPT_ROWS = 3;

export function paneOf(address) {
  return panes().find((p) => p.terminal === address) ?? null;
}

const LIVE_TAGS = ["model", "effort", "context"];
export function tagsFor(agent, status) {
  const seen = new Set();
  return (agent ? status?.tags ?? [] : []).filter((t) => LIVE_TAGS.includes(t.kind) && t.text && !seen.has(t.text) && seen.add(t.text))
    .map((t) => ({ kind: t.kind, text: t.text, warn: Boolean(t.warn) }));
}

export const canPick = () => ["macos", "windows"].includes(window()?.platform ?? "macos");

export async function chooseFiles() {
  if (onWindows()) {
    try { return { files: (await pickFiles({ multiple: true })) ?? [], error: null }; }
    catch { return { files: [], error: tr("The file dialog did not open. Drop the files on the chat instead.") }; }
  }
  const script = ['set l to choose file with prompt "Attach files" with multiple selections allowed',
    'set o to ""', "repeat with f in l", "set o to o & POSIX path of f & linefeed", "end repeat", "return o"];
  try {
    const r = await exec("osascript", script.flatMap((s) => ["-e", s]));
    if (r.code !== 0) return { files: [], error: /-128/.test(r.stderr) ? null : tr("The file dialog did not open. Drop the files on the chat instead.") };
    return { files: r.stdout.split("\n").map((s) => s.trim()).filter(Boolean), error: null };
  } catch {
    return { files: [], error: "The file dialog closes after 30 seconds. Drop the files on the chat instead." };
  }
}

const base = (p) => p.split(/[\\/]/).pop();

export const PASTE_ACTION = "flockbook_paste";
export const PASTE_CONTEXT = "FlockbookComposer";
const SPACE_KEYS = { "ctrl-alt-up": ["loomr_space_prev", "space.prev"], "ctrl-alt-down": ["loomr_space_next", "space.next"] };
const PASTE_KEYS = [{ keystroke: "secondary-v", action: PASTE_ACTION, context: `${PASTE_CONTEXT} > Input` }];
const MOVE_KEYS = () => (onWindows() ? Object.entries(SPACE_KEYS).map(([keystroke, [action]]) => ({ keystroke, action, context: `${PASTE_CONTEXT} > Input` })) : []);

export const SLASH_CONTEXT = "FlockbookSlash";
export const SLASH = { up: "flockbook_slash_up", down: "flockbook_slash_down", complete: "flockbook_slash_complete", close: "flockbook_slash_close" };
export const SLASH_ROWS = 8;
const CMDS_MS = 30000;
const SLASH_KEYS = [["up", SLASH.up], ["down", SLASH.down], ["tab", SLASH.complete], ["escape", SLASH.close]]
  .map(([keystroke, action]) => ({ keystroke, action, context: `${SLASH_CONTEXT} > Input` }));

export function slashToken(text, cursor) {
  const v = String(text ?? ""), end = cursor ?? /^\s*\/\S*/.exec(v)?.[0].length ?? -1;
  if (end < 0 || end > v.length) return null;
  const m = /(?:^|\s)\/(\S*)$/.exec(v.slice(0, end));
  return m ? { start: end - m[1].length - 1, end, query: m[1] } : null;
}
export const slashQuery = (text, cursor) => slashToken(text, cursor)?.query ?? null;

export function matchCommands(list, query) {
  return fuzzyCommands(list, query);
}

export function argItems(args) {
  return (Array.isArray(args) ? args : []).map((x) => (x && typeof x === "object"
    ? { name: String(x.value ?? ""), description: x.label ? String(x.label) : "" }
    : { name: String(x) })).filter((x) => x.name);
}

export function matchArgs(items, query) {
  const q = String(query ?? "").toLowerCase();
  return items.filter((x) => x.name.toLowerCase().includes(q) || (x.description ?? "").toLowerCase().includes(q));
}

export function argQuery(text) {
  const m = /^\s*\/([^\s]+) ([^\s]*)$/.exec(String(text ?? ""));
  return m ? { name: m[1], query: m[2] } : null;
}

export function screenNote(list, screens, text) {
  const m = /^\/(\S+)$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const name = m[1];
  if ((screens ?? []).includes(name)) return tr("/{0} opens a screen in the terminal. Use it there.", name);
  const c = (list ?? []).find((x) => x.name === name && x.screen);
  if (!c) return null;
  const example = argItems(c.args)[0]?.name || c.hint || "";
  return tr("/{0} opens a menu in the terminal. Add a value, like /{0} {1}.", name, example);
}

export function windowTop(top, pick, n, rows = SLASH_ROWS) {
  let t = Math.max(0, Math.min(top, Math.max(0, n - rows)));
  if (pick < t) t = pick;
  else if (pick >= t + rows) t = pick - rows + 1;
  return t;
}
const ROW_PX = CONTROL.m;


export function pastedFiles(lines) {
  const files = lines.find((l) => l.type === "files")?.paths;
  if (Array.isArray(files) && files.some(Boolean)) return files.filter((p) => typeof p === "string" && p);
  const image = lines.find((l) => l.type === "image")?.path;
  return image ? [image] : [];
}

export function withoutEnter(now, before) {
  if (typeof before !== "string" || now === before) return now;
  let i = 0;
  while (i < now.length && i < before.length && now[i] === before[i]) i++;
  let j = 0;
  while (j < now.length - i && j < before.length - i && now[now.length - 1 - j] === before[before.length - 1 - j]) j++;
  return now.slice(i, now.length - j) === "\n" ? before : now;
}

export class Composer {
  constructor(_cx) {
    for (const keys of [PASTE_KEYS, SLASH_KEYS, MOVE_KEYS]) keepKeys(_cx, keys);
    this.empty = true;
    this.typed = ["", ""];
    live(this, "input", () => TextareaState.new({ placeholder: tr("Reply to the agent"), rows: 1 }), (input) => this.wire(input));
    this.cmds = new Map();
    this.cmdsBusy = 0;
    this.agent = null;
    this.pick = 0;
    this.top = 0;
    this.wheel = 0;
    this.slashClosed = null;
    this.drafts = new Map();
    this.quotes = new Map();
    this.address = null;
    this.seen = null;
    this.onNewConversation = null;
    this.onSend = null;
    this.rowsOf = null;
    this.files = [];
    this.note = null;
    this.status = new Map();
    this.statusAt = 0;
    this.statusBusy = 0;
    this.receipts = new Map();
    this.receiptSeq = 0;
    this.lanes = new Map();
    this.onScreen = null;
    this.carry = null;
    watchComposerQuote(this, _cx);
  }

  wire(input) {
    input.set_auto_grow?.(1, 8);
    input.on("paste_other", (_e, cx) => cx.spawn((cx) => this.paste(cx, undefined)));
    input.on("submit", (e, cx) => {
      if (e?.shift) return;
      cx.spawn((cx) => this.submit(cx));
    });
    input.on("change", (_e, cx) => {
      const v = input.value();
      const entered = withoutEnter(v, this.typed[1]) !== v;
      if (v !== this.typed[1]) this.typed = [this.typed[1], v];
      const e = !v.trim(); if (e !== this.empty) { this.empty = e; cx.notify(); }
      if (!entered) {
        if (this.slashClosed !== null && v !== this.slashClosed) this.slashClosed = null;
        this.pick = 0; this.top = 0; this.wheel = 0;
      }
      if (slashToken(v, this.cursor()) || argQuery(v) !== null) cx.spawn((cx) => this.loadCommands(cx));
      cx.notify();
    });
  }

  setQuote(address, q, cx) {
    if (!address || !q?.anchor) return;
    this.quotes.set(address, { anchor: String(q.anchor), ts: q.ts ?? null, selected: Boolean(q.selected) });
    if (address === this.address) this.input.focus?.();
    cx?.notify?.();
  }

  quoteOf(address) { return (address && this.quotes.get(address)) || null; }

  clearQuote(address, cx) {
    if (this.quotes.delete(address)) cx?.notify?.();
  }

  setText(v) { this.input.set_value(v); this.typed = [v, v]; }

  box(agent) {
    this.agent = agent ?? null;
    const a = agent?.address ?? null;
    if (a !== this.address) {
      if (this.address) this.drafts.set(this.address, { text: this.input.value(), files: this.files });
      const c = this.carry; this.carry = null;
      if (c && a && c.to === a && c.from === this.address) { const d = this.drafts.get(a); this.drafts.delete(this.address); this.drafts.set(a, { text: [d?.text, c.text].filter((s) => s?.trim()).join("\n"), files: [...new Set([...(d?.files ?? []), ...c.files])] }); }
      const d = (a && this.drafts.get(a)) || { text: "", files: [] };
      this.drafts.delete(a);
      this.setText(d.text); this.files = d.files; this.empty = !d.text.trim();
      this.address = a; this.note = null; this.statusAt = 0;
    }
    return a ? this : null;
  }

  async loadCommands(cx) {
    const a = this.address;
    if (!a || !this.agent || held(this.cmdsBusy, Date.now())) return;
    const had = this.cmds.get(a);
    if (had && Date.now() - had.at < CMDS_MS) return;
    const mine = this.cmdsBusy = Date.now();
    try {
      if (!(await sidecar.hasCommand("commands"))) return;
      const r = await sidecar.commands(a);
      const line = r.error ? null : r.lines.find((l) => l.type === "commands");
      const list = mergeSkills(r.error ? had?.list ?? [] : (line?.commands ?? []), await skillList(paneOf(a)?.cwd));
      const screens = r.error ? had?.screens ?? [] : (line?.screens ?? []);
      this.cmds.set(a, { at: Date.now(), list, screens });
      cx.notify();
    } finally { if (this.cmdsBusy === mine) this.cmdsBusy = 0; }
  }

  cursor() {
    let r = null;
    try { r = this.input.selected_range?.(); } catch { }
    return !r ? this.input.value().length : r.start === r.end ? r.end : -1;
  }

  slash() {
    const v = this.input.value();
    return v === this.slashClosed ? null : this.slashFor(v, this.cursor());
  }

  slashFor(v, cursor) {
    if (!this.agent || !this.address) return null;
    const list = this.cmds.get(this.address)?.list ?? [], token = slashToken(v, cursor);
    let kind = "cmd", { query = null, start = 0, end = v.length } = token ?? {}, items, cmd = null;
    if (token) {
      const whole = query + /^\S*/.exec(v.slice(end))[0];
      if (whole !== query && list.some((c) => c.name === whole)) { query = whole; end = start + 1 + whole.length; }
      items = matchCommands(list, query);
    } else {
      const a = argQuery(v);
      cmd = a && list.find((c) => c.name === a.name && Array.isArray(c.args) && c.args.length);
      if (!cmd) return null;
      kind = "arg"; query = a.query; start = v.length - query.length;
      items = matchArgs(argItems(cmd.args), query);
    }
    if (!items.length) return null;
    const pick = Math.min(this.pick, items.length - 1);
    return { kind, query, items, pick, top: windowTop(this.top, pick, items.length), cmd, text: v, start, end };
  }

  complete(s, item, cx) {
    const rest = s.text.slice(s.end), name = s.kind === "arg" ? item.name : `/${item.name}`;
    const head = s.text.slice(0, s.start) + name + (s.kind === "arg" || /^\s/.test(rest) ? "" : " ");
    const text = head + rest, at = head.length + (s.kind === "cmd" && /^[^\S\r\n]/.test(rest) ? 1 : 0);
    this.setText(text);
    this.input.focus?.();
    try { this.input.set_selected_range?.({ start: at, end: at }); } catch { }
    this.empty = false; this.pick = 0; this.top = 0; this.wheel = 0;
    this.slashClosed = s.kind === "cmd" && /^[\r\n]/.test(rest) ? text : null;
    cx?.notify?.();
  }

  slashKey(what, cx) {
    const s = this.slash();
    if (!s) return cx.notify();
    if (what === "up") this.pick = Math.max(0, s.pick - 1);
    else if (what === "down") this.pick = Math.min(s.items.length - 1, s.pick + 1);
    else if (what === "complete") return this.complete(s, s.items[s.pick], cx);
    else if (what === "close") this.slashClosed = this.input.value();
    this.top = windowTop(s.top, this.pick, s.items.length);
    cx.notify();
  }

  slashWheel(e, cx) {
    const s = this.slash();
    if (!s || s.items.length <= SLASH_ROWS) return;
    this.wheel -= Number(e?.delta?.y) || 0;
    const rows = Math.trunc(this.wheel / ROW_PX);
    if (!rows) return;
    this.wheel -= rows * ROW_PX;
    this.top = Math.max(0, Math.min(s.items.length - SLASH_ROWS, s.top + rows));
    this.pick = Math.max(this.top, Math.min(this.top + SLASH_ROWS - 1, s.pick));
    cx.notify();
  }

  async pollStatus(cx) {
    const a = this.address;
    if (!a || held(this.statusBusy, Date.now()) || Date.now() - this.statusAt < (onWindows() && this.status.get(a) && this.agent?.status !== "working" ? STATUS_QUIET_MS : STATUS_MS)) return;
    const mine = this.statusBusy = this.statusAt = Date.now();
    try {
      const r = await sidecar.status(a);
      const line = r.error ? null : r.lines.find((l) => l.type === "status") ?? null;
      const before = JSON.stringify(this.status.get(a) ?? null);
      this.status.set(a, line);
      if (JSON.stringify(line) !== before) cx.notify();
    } finally { if (this.statusBusy === mine) this.statusBusy = 0; }
  }

  addFiles(paths, cx) {
    const add = [...new Set(paths || [])].filter((p) => p && !this.files.includes(p));
    if (!add.length) return;
    this.files = this.files.concat(add); this.note = null; cx.notify();
  }

  putText(text, cx) { this.input.replace(text); const v = this.input.value(); this.typed = [v, v]; this.empty = !v.trim(); cx.notify(); }

  async paste(cx, text) {
    const a = this.address;
    const r = await sidecar.pasteImage();
    if (this.address !== a) return;
    const files = r.error ? [] : pastedFiles(r.lines);
    if (files.length) return this.addFiles(files, cx);
    if (text) this.putText(text, cx);
    else if (r.error) this.note = { text: r.error.message, bad: true };
    cx.notify();
  }

  async attach(cx) {
    const a = this.address, r = await chooseFiles();
    if (this.address !== a) {
      if (a && r.files.length) { const d = this.drafts.get(a) ?? { text: "", files: [] }; this.drafts.set(a, { ...d, files: [...new Set([...d.files, ...r.files])] }); }
      return;
    }
    if (r.error) this.note = { text: r.error, bad: true };
    this.addFiles(r.files, cx);
    cx.notify();
  }

  receiptsOf(address) { return this.receipts.get(address) ?? []; }

  setReceipts(address, list) { list.length ? this.receipts.set(address, list) : this.receipts.delete(address); }

  reconcile(address, rows) {
    const had = this.receipts.get(address);
    if (!had?.length) return false;
    const left = reconcileReceipts(had, rows);
    if (left === had) return false;
    this.setReceipts(address, left);
    return true;
  }

  addReceipt(a, text, files) {
    const r = { id: ++this.receiptSeq, text, files, sent: withFiles(text, files), at: Date.now(), seen: userRowIds(this.rowsOf?.(a)),
      state: "sending", note: null };
    this.setReceipts(a, [...this.receiptsOf(a), r]);
    return r;
  }

  sendReceipt(a, r, cx, clear = false) {
    r.state = clear ? "clearing" : "sending"; r.note = null; r.code = null;
    cx?.notify?.();
    const sent = (this.lanes.get(a) ?? Promise.resolve()).then(() => this.deliverReceipt(a, r, cx, clear));
    const tail = sent.catch(() => {});
    this.lanes.set(a, tail);
    tail.then(() => { if (this.lanes.get(a) === tail) this.lanes.delete(a); });
    return sent;
  }

  async deliverReceipt(a, r, cx, clear = false) {
    const gone = () => !this.receiptsOf(a).includes(r);
    if (gone()) return;
    const still = r.asked === true, was = stopped(a);
    let out = asksNow(a) ? ASKED : await this.deliver(a, r.text, r.files, cx);
    for (let i = 0; clear && out.code === BOX_FULL; i++) {
      if (asksNow(a) || (!was && stopped(a))) { out = ASKED; break; }
      const cleared = i < CLEAR_ROUNDS && await clearBox(a);
      if (gone()) return;
      if (!cleared) { out = { ...out, note: BOX_KEPT }; break; }
      out = await this.deliver(a, r.text, r.files, cx);
    }
    const { result, note, code } = out;
    r.state = result === "unconfirmed" ? "waiting" : result;
    r.code = code ?? null;
    r.asked = false;
    r.note = result === "failed" || result === "unsubmitted" ? (still && code === AGENT_ASKS ? STILL_ASKS : note) : null;
    if (result === "sent" && /^\//.test(r.text.trim()) && !r.files.length) this.dropReceipt(a, r.id);
    cx?.notify?.();
  }

  retryReceipt(a, id, cx) {
    const r = this.receiptsOf(a).find((x) => x.id === id);
    if (!r || !receiptStuck(r)) return null;
    if (elsewhere(a, this.onScreen)) return sayElsewhere();
    if (asksNow(a)) { Object.assign(r, { state: "failed", code: AGENT_ASKS, note: agentAsks(r) ? STILL_ASKS : BOX_ASKS }); cx?.notify?.(); return null; }
    r.at = Date.now(); r.seen = userRowIds(this.rowsOf?.(a)); r.asked = agentAsks(r);
    return this.sendReceipt(a, r, cx, boxFull(r));
  }

  dropReceipt(a, id, cx) {
    this.setReceipts(a, this.receiptsOf(a).filter((x) => x.id !== id));
    cx?.notify?.();
  }

  async deliver(a, text, files, cx) {
    this.onSend?.(a, cx);
    const r = await sidecar.send(a, withFiles(text, files), files, this.seen?.(a) ?? null);
    const done = r.lines.find((l) => l.type === "done");
    const moved = sidecar.agentChanged(done), fresh = sidecar.newConversation(done);
    if (r.error || !done || !WENT_OUT.includes(done.result)) {
      if (fresh) this.onNewConversation?.(a, cx);
      const code = r.error?.code ?? done?.result ?? null;
      if (fresh || moved) return { result: "failed", code, note: fresh ? sidecar.NEW_CONVERSATION : AGENT_CHANGED };
      if (done?.result === AGENT_ASKS || (!r.error && asksNow(a))) return ASKED;
      return { result: "failed", code, note: code === BOX_FULL ? BOX_HAS_TEXT : (r.error?.message ?? done?.message) || NOT_SENT };
    }
    if (done.result === "unsubmitted") return { result: "unsubmitted", note: done.message || UNSUBMITTED };
    return { result: done.result, note: null };
  }

  async submit(cx) {
    const a = this.address, b = this;
    if (!a) return;
    const now = b.input.value(), raw = withoutEnter(now, now === this.typed[1] ? this.typed[0] : this.typed[1]);
    const text = raw.replace(/\s+$/, "");
    if (!text.trim() && !b.files.length) { b.setText(""); return; }
    if (elsewhere(a, this.onScreen)) {
      b.setText(raw); this.empty = !raw.trim();
      this.carry = { from: a, to: currentAgent()?.address ?? null, text: raw, files: b.files };
      cx?.notify?.();
      return sayElsewhere();
    }
    const had = this.cmds.get(a);
    const blocked = b.files.length ? null : screenNote(had?.list, had?.screens, text);
    if (blocked) { b.setText(text); this.note = { text: blocked, bad: true }; cx.notify(); return; }
    const at = this.cursor() - (raw === now ? 0 : 1), alone = /^\s*\/\S*$/.test(text);
    const closed = this.slashClosed !== null && (raw === this.slashClosed || text === this.slashClosed);
    const s = closed ? null : this.slashFor(text, at) ?? (alone ? this.slashFor(text, text.length) : null);
    if (s && !s.items.some((c) => c.name === s.query)) return this.complete(s, s.items[s.pick], cx);
    const files = b.files;
    const q = /^\//.test(text.trim()) ? null : this.quoteOf(a);
    if (q) this.quotes.delete(a);
    b.setText(""); b.files = []; this.empty = true; this.note = null;
    return this.sendReceipt(a, this.addReceipt(a, q ? formatChatQuote(q, text) : text, files), cx);
  }

  receiptsView(address, t, w) {
    const all = this.receiptsOf(address);
    if (!all.length) return null;
    const shown = all.slice(-RECEIPT_ROWS);
    const act = (id, label, fn, tip, strong = false) => div().id(id).flex_none().h(CONTROL.s).px(SPACE.s2).flex().items_center().rounded(RADIUS.s).text_size(TYPE.meta.size)
      .text_color(strong ? t.foreground : t.muted).when(strong, (el) => el.bg(t.raised).font_weight(600)).when(Boolean(tip), (el) => el.tooltip(tip)).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => fn(cx)).child(label);
    const again = (r) => (cx) => cx.spawn((cx) => this.retryReceipt(address, r.id, cx));
    const drop = (r) => act(`receipt-drop-${r.id}`, svg(icon("close")).size(ICON_SIZE), (cx) => this.dropReceipt(address, r.id, cx), tr("Dismiss"));
    const one = (r) => {
      const stuck = receiptStuck(r), full = boxFull(r), asks = agentAsks(r), wide = full || asks, files = filesLabel(r.files), text = receiptPreview(r.text);
      return v_flex().id(`receipt-${r.id}`).w_full().items_end().gap(SPACE.s1).py(SPACE.s2)
        .child(v_flex().max_w(bubbleWidth(w)).px(BUBBLE_PAD_X).py(BUBBLE_PAD_Y).gap(BUBBLE_GAP).rounded(RADIUS.xl).bg(t.raised).text_color(t.foreground)
          .when(Boolean(text), (el) => el.child(div().text_size(16 * textScale()).child(text)))
          .when(Boolean(files), (el) => el.child(div().text_size(IMAGES_FS).text_color(t.muted).child(files))))
        .child((wide ? v_flex().items_end() : h_flex().items_center()).id(`receipt-state-${r.id}`).max_w(bubbleWidth(w)).gap(SPACE.s1).text_size(TYPE.meta.size)
          .text_color(stuck ? t.foreground : t.muted)
          .when(r.state === "sending" || r.state === "clearing", (el) => el.child(svg(icon("spinner")).size(ICON_SIZE).text_color(t.dim).spin(MOTION.spin)))
          .child(h_flex().min_w(0).gap(SPACE.s2).items_center()
            .when(stuck, (el) => el.child(div().size(6).flex_none().rounded_full().bg(t.blocked)))
            .child(div().min_w(0).when(!wide, (el) => el.truncate()).child(stuck ? tr(r.note || NOT_SENT) : tr(RECEIPT_STATE[r.state] ?? ""))))
          .when(stuck && !wide, (el) => el.child(act(`receipt-retry-${r.id}`, tr("Retry"), again(r))).child(drop(r)))
          .when(wide, (el) => el.child(h_flex().gap(SPACE.s1).items_center()
            .child(full ? act(`receipt-clear-${r.id}`, tr("Clear and resend"), again(r), tr("Erases the text in the agent's box, then sends this message"), true)
              : act(`receipt-retry-${r.id}`, tr("Retry"), again(r), tr("Sends it once the agent's question is answered")))
            .child(act(`receipt-terminal-${r.id}`, tr("Open terminal"), () => revealTerminal(address)))
            .child(drop(r)))));
    };
    return v_flex().id("receipts").w_full().gap(0)
      .when(all.length > shown.length, (el) => el.child(h_flex().id("receipts-more").w_full().justify_end().h(CONTROL.s).text_size(TYPE.meta.size).text_color(t.dim)
        .child(tr("+{0} earlier", all.length - shown.length))))
      .children(shown.map(one));
  }

  tools(t, branch, empty) {
    const names = custom().buttons["输入框"], right = names.findIndex((n) => n === "分支" || n === "发送");
    const one = (n) => {
      if (n === "附件") return canPick() ? round(t, n, { id: "attach", tip: tr("Attach files"), onClick: (_e, cx) => cx.spawn((cx) => this.attach(cx)), child: svg(iconPath(spec(n).icon ?? "plus")).size(ICON_SIZE) }) : null;
      if (n === "分支") return branch ? h_flex().id("branch").min_w(0).gap(SPACE.s1).items_center().text_size(TYPE.meta.size).text_color(t.muted)
        .child(svg(iconPath(spec(n).icon ?? "branch")).size(ICON_SIZE).flex_none()).child(div().max_w(200).truncate().child(spec(n).label ?? branch)) : null;
      if (n === "发送") return D.button(div().id("send").tooltip(tr("Send")), t, { kind: empty ? "sec" : "pri", icon: true, round: inner(RADIUS.xl, SPACE.s2), fn: (cx) => cx.spawn((cx) => this.submit(cx)) }).when(empty, (el) => el.text_color(t.dim))
        .child(svg(iconPath(spec(n).icon ?? "send")).size(ICON_SIZE));
      return round(t, n);
    };
    return h_flex().gap(SPACE.s1).items_center().children(names.slice(0, right).map(one).filter(Boolean))
      .child(div().flex_1()).children(names.slice(right).map(one).filter(Boolean));
  }

  render(agent, t) {
    const tags = tagsFor(agent, agent ? this.status.get(agent.address) : null);
    const branch = agent ? paneOf(agent.address)?.branch : null;
    const b = this.box(agent);
    if (!b) return div();
    const s = this.slash();
    const shown = s ? s.items.slice(s.top, s.top + SLASH_ROWS) : [];
    const row = (c, j) => h_flex().id(`slash-${s.top + j}`).w_full().h(ROW_PX).px(SPACE.s3).gap(SPACE.s2).items_center().rounded(inner(RADIUS.l, SPACE.s1))
      .when(s.top + j === s.pick, (el) => el.bg(t.hover))
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => this.complete(s, c, cx))
      .child(div().flex_none().text_size(TYPE.ui.size).font_semibold().text_color(t.foreground).child(s.kind === "arg" ? c.name : `/${c.name}`))
      .when(Boolean(c.hint), (el) => el.child(div().flex_none().text_size(TYPE.meta.size).text_color(t.dim).child(c.hint)))
      .child(div().flex_1().min_w(0).truncate().text_size(TYPE.meta.size).text_color(t.muted).child(c.description || ""))
      .when(Boolean(c.screen), (el) => el.child(div().flex_none().text_size(TYPE.meta.size).text_color(t.dim).child(tr("needs a value"))));
    const more = s && s.items.length > SLASH_ROWS
      ? div().id("slash-more").w_full().px(SPACE.s3).py(SPACE.s1).text_size(TYPE.meta.size).text_color(t.dim)
        .child(tr("{0}–{1} of {2}", s.top + 1, s.top + shown.length, s.items.length))
      : null;
    const empty = !b.input.value().trim() && !b.files.length;
    const quote = this.quoteOf(this.address);
    const tag = (x) => h_flex().h(CONTROL.s).px(SPACE.s2).gap(SPACE.s1).items_center().rounded(RADIUS.s).flex_none().text_size(TYPE.meta.size)
      .bg(t.raised).text_color(x.warn ? t.foreground : t.muted).border(1).border_color(t.raised)
      .when(Boolean(x.warn), (el) => el.child(div().size(6).flex_none().rounded_full().bg(t.blocked)))      .child(div().max_w(220).truncate().child(x.text));
    const fileChip = (p, i) => h_flex().id(`file-${i}`).h(CONTROL.s).pl(SPACE.s2).pr(SPACE.s1).gap(SPACE.s1).items_center().rounded(RADIUS.m).bg(t.chrome).text_size(TYPE.meta.size).text_color(t.foreground)
      .child(div().max_w(180).truncate().child(base(p)))
      .child(div().id(`file-x-${i}`).size(ICON_SIZE).flex().items_center().justify_center().rounded(RADIUS.s).text_color(t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.files = this.files.filter((f) => f !== p); cx.notify(); }).child(svg(icon("close")).size(ICON_SIZE)));
    return v_flex().id("composer").w_full().px(SPACE.s4).pb(SPACE.s4).pt(SPACE.s2).gap(SPACE.s2).items_center()
      .key_context(PASTE_CONTEXT)
      .on_action(SPACE_KEYS["ctrl-alt-up"][0], () => run("space.prev")).on_action(SPACE_KEYS["ctrl-alt-down"][0], () => run("space.next"))
      .on_action(PASTE_ACTION, (_e, cx) => { const text = cx.read_from_clipboard?.(); if (text && onWindows()) return this.putText(text, cx); cx.spawn((cx) => this.paste(cx, text)); })
      .when(tags.length > 0 && setting("status_row") !== "hide", (el) => el.child(h_flex().id("tags").w_full().max_w(800).gap(SPACE.s1).items_center().overflow_x_scroll().children(tags.map(tag))))
      .when(Boolean(s), (el) => el.child(v_flex().id("slash").w_full().max_w(800).p(SPACE.s1).gap(0).rounded(RADIUS.l).bg(t.raised)
        .border(1).border_color(t.border).shadow_sm().on_scroll_wheel((e, cx) => this.slashWheel(e, cx))
        .children(shown.map(row)).when(Boolean(more), (l) => l.child(more))))
      .when(Boolean(quote), (el) => el.child(h_flex().id("quote").w_full().max_w(800).px(SPACE.s3).gap(SPACE.s2).items_center().text_size(TYPE.meta.size)
        .child(div().flex_none().text_color(t.dim).child(tr("Re")))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`"${clipAnchor(quote.anchor, quote.selected ? 60 : 40)}"`))
        .child(D.button(div().id("quote-x").tooltip(tr("Remove quote")), t, { kind: "ghost", small: true, icon: true, fn: (cx) => this.clearQuote(this.address, cx) }).child(svg(icon("close")).size(ICON_SIZE)))))
      .child(D.plate(v_flex().id("box").w_full(), host, "composer", { k: custom().style.radius, fill: t.raised, line: t.border }).max_w(800).shadow_sm().p(SPACE.s2 - 1).gap(SPACE.s2)
        .when(this.files.length > 0, (el) => el.child(h_flex().gap(SPACE.s2).flex_wrap().children(this.files.map(fileChip))))
        .child(div().id("slash-keys").w_full().px(SPACE.s2).pt(SPACE.s2)
          .when(Boolean(s), (el) => el.key_context(SLASH_CONTEXT))
          .on_action(SLASH.up, (_e, cx) => this.slashKey("up", cx))
          .on_action(SLASH.down, (_e, cx) => this.slashKey("down", cx))
          .on_action(SLASH.complete, (_e, cx) => this.slashKey("complete", cx))
          .on_action(SLASH.close, (_e, cx) => this.slashKey("close", cx))
          .child(Textarea.new(b.input).w_full().text_size(TYPE.chat.size)))
        .child(this.tools(t, branch, empty)))
      .when(Boolean(this.note), (el) => el.child(div().id("send-note").w_full().max_w(800).text_size(TYPE.meta.size)
        .text_color(this.note.bad ? t.foreground : t.muted).child(this.note.text)));
  }
}
