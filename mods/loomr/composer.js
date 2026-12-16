// Under the chat: the status tag row (model, effort, context; no row while there is none) and the
// box to reply in. Enter always sends at once through the sidecar's `send`, also while the agent works (the agent
// keeps its own queue); "+" or a drop attaches files. Each sent message shows at once as a receipt bubble at the
// bottom of its agent's chat (Sending…, Sent, Waiting for agent…, or a warning with what to do about it) until its real
// row comes in the feed.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState } from "gpui-base";
import { agents, panes, exec, hc, window } from "herdr";
import * as herdr from "herdr";
import { icon, SPIN_MS, revealTerminal } from "./state.js";
import * as sidecar from "./sidecar.js";
import { setting, textScale } from "./config.js";
import { watchComposerQuote, skillList } from "./loomr.js";
import { fuzzyCommands, mergeSkills, RECEIPT_STATE, receiptStuck, reconcileReceipts, userRowIds, filesLabel, receiptPreview, formatChatQuote, clipAnchor, bare, BOX_FULL, boxFull } from "./pure.js";
import { BUBBLE_PAD_X, BUBBLE_PAD_Y, BUBBLE_GAP, IMAGES_FS, bubbleWidth } from "./metrics.js";

export const STATUS_MS = 5000;
// The send results after which the text is out of the composer (it went, may still arrive, or sits in the agent's box).
export const WENT_OUT = ["sent", "unconfirmed", "unsubmitted"];
export const UNSUBMITTED = "The text is in the agent's box but did not go. Press Enter in the terminal.";
export const NOT_SENT = "The message was not sent.";
// The agent's own box holds text (a draft typed in the terminal): the helper sends nothing over it.
export const BOX_HAS_TEXT = "Not sent: the agent's box in the terminal already has text in it. Clear and resend erases that text, then sends this message.";
export const BOX_KEPT = "Not sent: the text in the agent's box could not be cleared from here. Open the terminal, clear it there, then resend.";
export const BOX_ASKS = "Not sent: the agent is waiting for an answer in the terminal. Open it and answer there, then resend.";
// Emptying that box: Ctrl+K takes what is after the cursor and Ctrl+U what is before it, a line (or its break) a press; on
// an empty box both do nothing, and neither stops the agent (Esc and Ctrl+C would). Checked in Claude Code, Codex and agy.
// A draft longer than one round goes over several; the helper's own check before each send says when the box is empty.
const CLEAR_KEYS = [...Array(24).fill("ctrl+k"), ...Array(24).fill("ctrl+u")], CLEAR_ROUNDS = 4;
async function clearBox(address) {
  try { return (await hc(["keys", bare(address), ...CLEAR_KEYS]))?.code === 0; } catch { return false; }
}
const asksNow = (address) => (agents() ?? []).find((x) => x.address === address)?.status === "blocked";
// The newest receipts that show in a chat; older ones still waiting are counted above them.
export const RECEIPT_ROWS = 3;

// The pane of a terminal address: its folder and branch.
export function paneOf(address) {
  return panes().find((p) => p.terminal === address) ?? null;
}

// The tags to show: the sidecar's live model, effort and context, in its order. Where the agent runs and who it is are said
// elsewhere (the sidebar, the branch by the send button). A text shown twice is shown once.
const LIVE_TAGS = ["model", "effort", "context"];
export function tagsFor(agent, status) {
  const seen = new Set();
  return (agent ? status?.tags ?? [] : []).filter((t) => LIVE_TAGS.includes(t.kind) && t.text && !seen.has(t.text) && seen.add(t.text))
    .map((t) => ({ kind: t.kind, text: t.text, warn: Boolean(t.warn) }));
}

// The "+" button opens Herdr's native file picker where the app has one (all platforms), else macOS's osascript dialog.
export const canPick = () => typeof herdr.pickFiles === "function" || (window()?.platform ?? "macos") === "macos";

// The file dialog: Herdr's native picker when available, else osascript on macOS (exec stops after 30 s).
export async function chooseFiles() {
  if (typeof herdr.pickFiles === "function") {
    try {
      const picked = await herdr.pickFiles({ prompt: "Attach files", multiple: true });
      return { files: Array.isArray(picked) ? picked.filter((p) => typeof p === "string" && p) : [], error: null };
    } catch {
      return { files: [], error: "The file dialog did not open. Drop the files on the chat instead." };
    }
  }
  const script = ['set l to choose file with prompt "Attach files" with multiple selections allowed',
    'set o to ""', "repeat with f in l", "set o to o & POSIX path of f & linefeed", "end repeat", "return o"];
  try {
    const r = await exec("osascript", script.flatMap((s) => ["-e", s]));
    if (r.code !== 0) return { files: [], error: /-128/.test(r.stderr) ? null : "The file dialog did not open. Drop the files on the chat instead." };
    return { files: r.stdout.split("\n").map((s) => s.trim()).filter(Boolean), error: null };
  } catch {
    return { files: [], error: "The file dialog closes after 30 seconds. Drop the files on the chat instead." };
  }
}

const isWinPath = (p) => /^[A-Za-z]:/.test(p) || p.includes("\\");
export const base = (p) => String(p ?? "").split(/[\\/]/).pop();

// A path as the agent reads it: shell-safe paths stay bare; POSIX uses single quotes, Windows paths
// (backslash or drive letter) use double quotes so single quotes in folder names stay literal.
export function quoted(path) {
  const p = String(path ?? "");
  if (isWinPath(p)) return /^[A-Za-z0-9_\\\/.,:@%+=~-]+$/.test(p) ? p : '"' + p.replace(/"/g, '\\"') + '"';
  return /^[A-Za-z0-9_\/.,:@%+=~-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\''") + "'";
}

// The text to send: the typed text, then each attached file's path. The sidecar's `send --file`
// expects the text to name every file (docs/protocol.md).
export function withFiles(text, files) {
  if (!files.length) return text;
  const paths = files.map(quoted).join(" ");
  return text ? `${text} ${paths}` : paths;
}

// ⌘V in the box (Ctrl+V on Linux). The box's own paste runs before any key handler and types the clipboard's
// text, so a file copied in Finder came in as its name. The mod binds the chord under its own key context
// instead (the keymap is the app's; the context keeps it to this box) and asks the sidecar first.
export const PASTE_ACTION = "flockbook_paste";
export const PASTE_CONTEXT = "FlockbookComposer";
let pasteBound = false;
function bindPaste(cx) {
  if (pasteBound || typeof cx?.bind_keys !== "function") return;
  try {
    cx.bind_keys([{ keystroke: "secondary-v", action: PASTE_ACTION, context: `${PASTE_CONTEXT} > Input` }]);
    pasteBound = true;
  } catch { /* the box's own paste stays, and paste_other still attaches an image */ }
}

// "/" commands (docs/protocol.md, commands; the helper lists them for Claude Code, Codex, pi and agy, and none for
// other agents): while the cursor is right after a "/" and a part of a name, wherever in the text that word starts, a
// list of the agent's commands shows above the box; after "/model " (a built-in with values) its values. All the
// matches are in the list; SLASH_ROWS show at a time, and the window follows the pick (↑ ↓ stop at the ends, no
// wrap) or the wheel. Tab or Enter completes, Esc closes.
// The box takes ↑ ↓ and Tab itself (as ⌘V), so they are bound under a key context the box's wrapper has only while
// the list shows: without the list they move the cursor as before. Only full names go out: Claude Code's own "/"
// menu takes the Enter of a part of a name and runs its first match.
export const SLASH_CONTEXT = "FlockbookSlash";
export const SLASH = { up: "flockbook_slash_up", down: "flockbook_slash_down", complete: "flockbook_slash_complete", close: "flockbook_slash_close" };
export const SLASH_ROWS = 8;
const CMDS_MS = 30000;   // the list is asked again after this long
let slashBound = false;
function bindSlash(cx) {
  if (slashBound || typeof cx?.bind_keys !== "function") return;
  try {
    cx.bind_keys([["up", SLASH.up], ["down", SLASH.down], ["tab", SLASH.complete], ["escape", SLASH.close]]
      .map(([keystroke, action]) => ({ keystroke, action, context: `${SLASH_CONTEXT} > Input` })));
    slashBound = true;
  } catch { /* no keys for the list: a click on a row and Enter still complete */ }
}

// The "/<part>" right before the cursor, at the start of the text or after whitespace: { start, end, query }, `end` the
// cursor; else null. What follows the cursor is the user's own text, also with no space between ("/i|fix this").
// Without a `cursor`: the "/" word the text starts with.
export function slashToken(text, cursor) {
  const v = String(text ?? ""), end = cursor ?? /^\s*\/\S*/.exec(v)?.[0].length ?? -1;
  if (end < 0 || end > v.length) return null;
  const m = /(?:^|\s)\/(\S*)$/.exec(v.slice(0, end));
  return m ? { start: end - m[1].length - 1, end, query: m[1] } : null;
}
export const slashQuery = (text, cursor) => slashToken(text, cursor)?.query ?? null;

// The commands matching `query` (prefix first, then case-insensitive substring), in list order.
export function matchCommands(list, query) {
  return fuzzyCommands(list, query);
}

// A command's values as list items: { name: value, description: label }. A value is a string, or
// { value, label } (the helper's /model lists).
export function argItems(args) {
  return (Array.isArray(args) ? args : []).map((x) => (x && typeof x === "object"
    ? { name: String(x.value ?? ""), description: x.label ? String(x.label) : "" }
    : { name: String(x) })).filter((x) => x.name);
}

// The values that have `query` in their value or label (any case), in the list's order: a model can be found by a
// part of its name ("sonnet", "flash").
export function matchArgs(items, query) {
  const q = String(query ?? "").toLowerCase();
  return items.filter((x) => x.name.toLowerCase().includes(q) || (x.description ?? "").toLowerCase().includes(q));
}

// "/<name> <part>" (one space, no other) as the whole text: the command and the part of a value typed after it; else null.
export function argQuery(text) {
  const m = /^\s*\/([^\s]+) ([^\s]*)$/.exec(String(text ?? ""));
  return m ? { name: m[1], query: m[2] } : null;
}

// A screen command sent bare ("/model", spaces trimmed) opens a screen in the terminal the chat cannot show: why it is
// not sent, or null. `list`: the agent's commands (a listed screen takes a value); `screens`: the names the helper
// left out (they take none). The helper's `send` checks the same and builds the same text (commands.rs).
export function screenNote(list, screens, text) {
  const m = /^\/(\S+)$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const name = m[1];
  if ((screens ?? []).includes(name)) return `/${name} opens a screen in the terminal. Use it there.`;
  const c = (list ?? []).find((x) => x.name === name && x.screen);
  if (!c) return null;
  const example = argItems(c.args)[0]?.name || c.hint || "";
  return `/${name} opens a menu in the terminal. Add a value, like /${name} ${example}.`;
}

// The first shown row so that `pick` is shown, from the window's last top. Keeps the window still while it can.
export function windowTop(top, pick, n, rows = SLASH_ROWS) {
  let t = Math.max(0, Math.min(top, Math.max(0, n - rows)));
  if (pick < t) t = pick;
  else if (pick >= t + rows) t = pick - rows + 1;
  return t;
}
const ROW_PX = 30;   // a list row; the wheel moves the window a row per ROW_PX


// What `paste-image` found to attach: copied files, else the saved image. Empty: paste the text.
export function pastedFiles(lines) {
  const files = lines.find((l) => l.type === "files")?.paths;
  if (Array.isArray(files) && files.some(Boolean)) return files.filter((p) => typeof p === "string" && p);
  const image = lines.find((l) => l.type === "image")?.path;
  return image ? [image] : [];
}

// Enter in the box puts a new line at the cursor (over a selection) before it reports the submit, so in the
// middle of the text that line went out. `before` is the text just before the key: when `now` is `before` with
// one span turned into "\n", the text to send is `before`. Anything else is sent as it is.
export function withoutEnter(now, before) {
  if (typeof before !== "string" || now === before) return now;
  let i = 0;
  while (i < now.length && i < before.length && now[i] === before[i]) i++;
  let j = 0;
  while (j < now.length - i && j < before.length - i && now[now.length - 1 - j] === before[before.length - 1 - j]) j++;
  return now.slice(i, now.length - j) === "\n" ? before : now;
}

export class Composer {
  // One input box, made here: herdr-app does not let a view make input state while it draws.
  // Each agent's unsent text and files are kept in `drafts` and swapped in when the agent changes.
  constructor(_cx) {
    this.input = TextareaState.new({ placeholder: "Reply to the agent", rows: 1 });
    this.input.set_auto_grow?.(1, 8);
    bindPaste(_cx);
    bindSlash(_cx);
    // A paste that found no text, when the binding above is missing: the clipboard's image, if any.
    this.input.on("paste_other", (_e, cx) => cx.spawn((cx) => this.paste(cx, undefined)));
    // Enter sends, whatever the agent is doing. On Shift+Enter the box puts the new line in itself (at the cursor,
    // over a selection); the submit with shift only reports it, so do nothing here. Adding "\n" here gives two new lines.
    this.input.on("submit", (e, cx) => {
      if (e?.shift) return;
      cx.spawn((cx) => this.submit(cx));
    });
    this.empty = true;
    // The last two texts the box reported, so a submit knows the text before Enter's new line (the box
    // reports that line's change before or after the submit).
    this.typed = ["", ""];
    this.input.on("change", (_e, cx) => {
      const v = this.input.value();
      // Enter's own new line, reported before its submit: the list keeps its pick, or stays closed, for that submit.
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
    this.cmds = new Map();      // address → { at, list } of a Claude Code agent's "/" commands
    this.cmdsBusy = false;
    this.agent = null;          // the agent the box is for (its kind decides the list)
    this.pick = 0;              // the chosen match of the list
    this.top = 0;               // the first shown match
    this.wheel = 0;             // wheel pixels not yet a whole row
    this.slashClosed = null;    // the text Esc closed the list at
    this.drafts = new Map();   // address → { text, files } of agents not shown
    this.quotes = new Map();   // address → { anchor, ts, selected }: the chat message the next send replies to
    this.address = null;
    // address → { agent, path } the chat showed last (set by the chat); send is bound to it.
    this.seen = null;
    // (address, cx): the send found a new conversation of the same agent; the chat reads its feed again (set by the chat).
    this.onNewConversation = null;
    this.onSend = null;          // (address, cx): a message goes out (the chat leaves a jump window)
    // address → the feed rows the chat has for it (set by the chat): a receipt notes the user rows there were.
    this.rowsOf = null;
    this.files = [];
    this.note = null;          // { text, bad } under the box (a screen command, a paste, the file dialog)
    this.status = new Map();   // address → status line
    this.statusAt = 0;
    this.statusBusy = false;
    this.receipts = new Map();  // address → [receipt] (pure.js) sent from here, not in the feed yet
    this.receiptSeq = 0;
    this.lanes = new Map();     // address → the last send's promise: one agent's sends go out one after another
    watchComposerQuote(this, _cx);
  }

  // Quote (chat.js rowMenu): the next message to `address` starts with a short pointer to that chat message.
  // One per agent, so another agent's chat never gets it. The box takes the keys when it is the shown agent's.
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

  // Sets the box's text from here (no change report counts on it).
  setText(v) { this.input.set_value(v); this.typed = [v, v]; }

  // Shows `agent`'s draft in the box. Safe while drawing: it only sets values.
  box(agent) {
    this.agent = agent ?? null;
    const a = agent?.address ?? null;
    if (a !== this.address) {
      if (this.address) this.drafts.set(this.address, { text: this.input.value(), files: this.files });
      const d = (a && this.drafts.get(a)) || { text: "", files: [] };
      this.drafts.delete(a);
      this.setText(d.text); this.files = d.files; this.empty = !d.text.trim();
      this.address = a; this.note = null; this.statusAt = 0;
    }
    return a ? this : null;
  }

  // Asks the helper for the shown agent's commands (at most every CMDS_MS), if it has `commands`. An agent it lists
  // none for gets an empty list: no list shows.
  async loadCommands(cx) {
    const a = this.address;
    if (!a || !this.agent || this.cmdsBusy) return;
    const had = this.cmds.get(a);
    if (had && Date.now() - had.at < CMDS_MS) return;
    this.cmdsBusy = true;
    try {
      if (!(await sidecar.hasCommand("commands"))) return;
      const r = await sidecar.commands(a);
      const line = r.error ? null : r.lines.find((l) => l.type === "commands");
      const list = mergeSkills(r.error ? had?.list ?? [] : (line?.commands ?? []), await skillList(paneOf(a)?.cwd));
      const screens = r.error ? had?.screens ?? [] : (line?.screens ?? []);
      this.cmds.set(a, { at: Date.now(), list, screens });
      cx.notify();
    } finally { this.cmdsBusy = false; }
  }

  // Where the cursor is in the box's text; -1 with text selected. A Herdr that does not say: the end.
  cursor() {
    let r = null;
    try { r = this.input.selected_range?.(); } catch { /* the end */ }
    return !r ? this.input.value().length : r.start === r.end ? r.end : -1;
  }

  // The list to show now: { kind, query, items, pick, top, cmd, text, start, end } or null. `kind` "cmd": commands for
  // "/<part>" at the cursor; "arg": the values of `cmd` for "/<cmd> <part>" (items are { name: value, description: label }).
  // `start` to `end` of `text` is what completing replaces.
  slash() {
    const v = this.input.value();
    return v === this.slashClosed ? null : this.slashFor(v, this.cursor());
  }

  slashFor(v, cursor) {
    if (!this.agent || !this.address) return null;
    const list = this.cmds.get(this.address)?.list ?? [], token = slashToken(v, cursor);
    let kind = "cmd", { query = null, start = 0, end = v.length } = token ?? {}, items, cmd = null;
    if (token) {
      // The cursor inside a whole name ("/comp|act"): that name, not its first part.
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

  // Replaces what was typed and nothing else. A command: "/<name>" and a space (which closes the list or opens its
  // values), the one already there when there is one; before a line break none is needed. A value: itself.
  complete(s, item, cx) {
    const rest = s.text.slice(s.end), name = s.kind === "arg" ? item.name : `/${item.name}`;
    const head = s.text.slice(0, s.start) + name + (s.kind === "arg" || /^\s/.test(rest) ? "" : " ");
    const text = head + rest, at = head.length + (s.kind === "cmd" && /^[^\S\r\n]/.test(rest) ? 1 : 0);
    this.setText(text);
    this.input.focus?.();
    try { this.input.set_selected_range?.({ start: at, end: at }); } catch { /* the cursor stays */ }
    this.empty = false; this.pick = 0; this.top = 0; this.wheel = 0;
    this.slashClosed = s.kind === "cmd" && /^[\r\n]/.test(rest) ? text : null;   // the cursor is still at the name's end
    cx?.notify?.();
  }

  slashKey(what, cx) {
    const s = this.slash();
    if (!s) return cx.notify();   // the cursor left the word: the list goes
    if (what === "up") this.pick = Math.max(0, s.pick - 1);
    else if (what === "down") this.pick = Math.min(s.items.length - 1, s.pick + 1);
    else if (what === "complete") return this.complete(s, s.items[s.pick], cx);
    else if (what === "close") this.slashClosed = this.input.value();
    this.top = windowTop(s.top, this.pick, s.items.length);
    cx.notify();
  }

  // Wheel or trackpad over the list: the window moves a row per ROW_PX (small steps add up), and the pick stays on
  // a shown row.
  slashWheel(e, cx) {
    const s = this.slash();
    if (!s || s.items.length <= SLASH_ROWS) return;
    this.wheel -= Number(e?.delta?.y) || 0;   // y > 0: up
    const rows = Math.trunc(this.wheel / ROW_PX);
    if (!rows) return;
    this.wheel -= rows * ROW_PX;
    this.top = Math.max(0, Math.min(s.items.length - SLASH_ROWS, s.top + rows));
    this.pick = Math.max(this.top, Math.min(this.top + SLASH_ROWS - 1, s.pick));
    cx.notify();
  }

  async pollStatus(cx) {
    const a = this.address;
    if (!a || this.statusBusy || Date.now() - this.statusAt < STATUS_MS) return;
    this.statusBusy = true; this.statusAt = Date.now();
    try {
      const r = await sidecar.status(a);
      const line = r.error ? null : r.lines.find((l) => l.type === "status") ?? null;
      const before = JSON.stringify(this.status.get(a) ?? null);
      this.status.set(a, line);
      if (JSON.stringify(line) !== before) cx.notify();
    } finally { this.statusBusy = false; }
  }

  addFiles(paths, cx) {
    const add = [...new Set(paths || [])].filter((p) => p && !this.files.includes(p));
    if (!add.length) return;
    this.files = this.files.concat(add); this.note = null; cx.notify();
  }

  // ⌘V: copied files (Finder) are attached like picked files; plain text is typed at the cursor, also with a
  // picture beside it (spreadsheet cells); an image alone (a screenshot, a browser's Copy Image) is attached.
  // The sidecar decides (paste-image). `text` is the clipboard's text when the key was pressed. A broken
  // sidecar still lets text paste.
  async paste(cx, text) {
    const a = this.address;
    const r = await sidecar.pasteImage();
    if (this.address !== a) return;
    const files = r.error ? [] : pastedFiles(r.lines);
    if (files.length) return this.addFiles(files, cx);
    if (text) { this.input.replace(text); const v = this.input.value(); this.typed = [v, v]; this.empty = !v.trim(); }
    else if (r.error) this.note = { text: r.error.message, bad: true };
    cx.notify();
  }

  async pick(cx) {
    const r = await chooseFiles();
    if (r.error) this.note = { text: r.error, bad: true };
    this.addFiles(r.files, cx);
    cx.notify();
  }

  receiptsOf(address) { return this.receipts.get(address) ?? []; }

  setReceipts(address, list) { list.length ? this.receipts.set(address, list) : this.receipts.delete(address); }

  // The feed of `address` has `rows` now: the receipts whose real row came go (pure.js reconcileReceipts).
  // Returns whether any went.
  reconcile(address, rows) {
    const had = this.receipts.get(address);
    if (!had?.length) return false;
    const left = reconcileReceipts(had, rows);
    if (left === had) return false;
    this.setReceipts(address, left);
    return true;
  }

  // A new receipt for a message going to `a` now: at the bottom of that agent's chat.
  addReceipt(a, text, files) {
    const r = { id: ++this.receiptSeq, text, files, sent: withFiles(text, files), at: Date.now(), seen: userRowIds(this.rowsOf?.(a)),
      state: "sending", note: null };
    this.setReceipts(a, [...this.receiptsOf(a), r]);
    return r;
  }

  // Sends receipt `r` to `a`, after the agent's sends before it (two sends at once would type into each other).
  // `clear`: empty the agent's box first when it has text. Resolves when it has gone (or not).
  sendReceipt(a, r, cx, clear = false) {
    r.state = clear ? "clearing" : "sending"; r.note = null; r.code = null;
    cx?.notify?.();
    const run = (this.lanes.get(a) ?? Promise.resolve()).then(() => this.deliverReceipt(a, r, cx, clear));
    const tail = run.catch(() => {});
    this.lanes.set(a, tail);
    tail.then(() => { if (this.lanes.get(a) === tail) this.lanes.delete(a); });
    return run;
  }

  async deliverReceipt(a, r, cx, clear = false) {
    const gone = () => !this.receiptsOf(a).includes(r);
    if (gone()) return;   // dismissed, or its row came, while it waited its turn
    let out = await this.deliver(a, r.text, r.files, cx);
    // Keys go out only right after the helper said "this agent's box has text" (so it is the same agent, at its box), and
    // never while it asks something: there they would answer. Then the same send again, which checks the box itself.
    for (let i = 0; clear && out.code === BOX_FULL; i++) {
      const why = asksNow(a) ? BOX_ASKS : i < CLEAR_ROUNDS && await clearBox(a) ? null : BOX_KEPT;
      if (gone()) return;
      if (why) { out = { ...out, note: why }; break; }
      out = await this.deliver(a, r.text, r.files, cx);
    }
    const { result, note, code } = out;
    r.state = result === "unconfirmed" ? "waiting" : result;
    r.code = code ?? null;
    r.note = result === "failed" || result === "unsubmitted" ? note : null;
    // A "/" command runs in the terminal; it makes no chat message to wait for.
    if (result === "sent" && /^\//.test(r.text.trim()) && !r.files.length) this.dropReceipt(a, r.id);
    cx?.notify?.();
  }

  // Retry: the same text and files again. When the agent's box is full a plain second send would fail the same way, so that
  // one empties the box first ("Clear and resend").
  retryReceipt(a, id, cx) {
    const r = this.receiptsOf(a).find((x) => x.id === id);
    if (!r || !receiptStuck(r)) return null;
    r.at = Date.now(); r.seen = userRowIds(this.rowsOf?.(a));
    return this.sendReceipt(a, r, cx, boxFull(r));
  }

  dropReceipt(a, id, cx) {
    this.setReceipts(a, this.receiptsOf(a).filter((x) => x.id !== id));
    cx?.notify?.();
  }

  // One sidecar send: { result: "sent", "unconfirmed", "unsubmitted" or "failed", note: the reason to show,
  // code: the helper's own word for a failure }.
  async deliver(a, text, files, cx) {
    this.onSend?.(a, cx);
    const r = await sidecar.send(a, withFiles(text, files), files, this.seen?.(a) ?? null);
    const done = r.lines.find((l) => l.type === "done");
    const moved = sidecar.agentChanged(done), fresh = sidecar.newConversation(done);
    // "sent", "unconfirmed" (it may still arrive) and "unsubmitted" (it sits in the agent's box) mean the text went
    // out: a second send would type it twice. Any other result did not send.
    // The mod never presses Enter itself: the sidecar's send already checked the agent's box (docs/protocol.md, done).
    if (r.error || !done || !WENT_OUT.includes(done.result)) {
      if (fresh) this.onNewConversation?.(a, cx);
      const code = r.error?.code ?? done?.result ?? null;
      return { result: "failed", code, note: fresh ? sidecar.NEW_CONVERSATION : moved ? sidecar.AGENT_CHANGED
        : code === BOX_FULL ? BOX_HAS_TEXT : (r.error?.message ?? done?.message) || NOT_SENT };
    }
    if (done.result === "unsubmitted") return { result: "unsubmitted", note: done.message || UNSUBMITTED };
    return { result: done.result, note: null };
  }

  // Enter: the text and files go now, whatever the agent is doing, and show at once as a receipt in its chat.
  async submit(cx) {
    const a = this.address, b = this;
    if (!a) return;
    const now = b.input.value(), raw = withoutEnter(now, now === this.typed[1] ? this.typed[0] : this.typed[1]);
    const text = raw.replace(/\s+$/, "");
    if (!text.trim() && !b.files.length) { b.setText(""); return; }
    // A screen command alone ("/model", "/status"): not sent; the text stays for a value to be added.
    const had = this.cmds.get(a);
    const blocked = b.files.length ? null : screenNote(had?.list, had?.screens, text);
    if (blocked) { b.setText(text); this.note = { text: blocked, bad: true }; cx.notify(); return; }
    // The list shows and the name is not whole yet: Enter completes it (a part of a name would run another command).
    // The cursor before Enter's new line; a lone "/<part>" counts wherever the cursor is.
    const at = this.cursor() - (raw === now ? 0 : 1), alone = /^\s*\/\S*$/.test(text);
    const closed = this.slashClosed !== null && (raw === this.slashClosed || text === this.slashClosed);
    const s = closed ? null : this.slashFor(text, at) ?? (alone ? this.slashFor(text, text.length) : null);
    if (s && !s.items.some((c) => c.name === s.query)) return this.complete(s, s.items[s.pick], cx);
    const files = b.files;
    // A quote goes first, as a pointer; a "/" command goes bare and the quote waits for the next message.
    const q = /^\//.test(text.trim()) ? null : this.quoteOf(a);
    if (q) this.quotes.delete(a);
    b.setText(""); b.files = []; this.empty = true; this.note = null;
    return this.sendReceipt(a, this.addReceipt(a, q ? formatChatQuote(q, text) : text, files), cx);
  }

  // The receipts of `address` as bubbles at the bottom of its chat, right like the user's own rows: the text (and
  // its files), and under it how the send went in one muted line. Stuck ones say why, with Retry and ×; one the agent's
  // full box stopped has no Retry (it could only fail again) but Clear and resend, and the way to the terminal.
  // `w`: the chat's reading column. Null when there are none.
  receiptsView(address, t, w) {
    const all = this.receiptsOf(address);
    if (!all.length) return null;
    const shown = all.slice(-RECEIPT_ROWS);
    const act = (id, label, fn, tip, strong = false) => div().id(id).flex_none().h(20).px(6).flex().items_center().rounded(5).text_size(11.5)
      .text_color(strong ? t.foreground : t.muted).when(strong, (el) => el.bg(t.raised).font_weight(600)).when(Boolean(tip), (el) => el.tooltip(tip)).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => fn(cx)).child(label);
    const again = (r) => (cx) => cx.spawn((cx) => this.retryReceipt(address, r.id, cx));
    const drop = (r) => act(`receipt-drop-${r.id}`, "×", (cx) => this.dropReceipt(address, r.id, cx), "Dismiss");
    const one = (r) => {
      const stuck = receiptStuck(r), full = boxFull(r), files = filesLabel(r.files), text = receiptPreview(r.text);
      return v_flex().id(`receipt-${r.id}`).w_full().items_end().gap(4).py(6)
        .child(v_flex().max_w(bubbleWidth(w)).px(BUBBLE_PAD_X).py(BUBBLE_PAD_Y).gap(BUBBLE_GAP).rounded(16).bg(t.raised).text_color(t.foreground)
          .when(Boolean(text), (el) => el.child(div().text_size(16 * textScale()).child(text)))
          .when(Boolean(files), (el) => el.child(div().text_size(IMAGES_FS).text_color(t.muted).child(files))))
        .child((full ? v_flex().items_end() : h_flex().items_center()).id(`receipt-state-${r.id}`).max_w(bubbleWidth(w)).gap(4).text_size(11.5)
          .text_color(stuck ? t.foreground : t.muted)
          .when(r.state === "sending" || r.state === "clearing", (el) => el.child(svg(icon("spinner")).size(10).text_color(t.dim).spin(SPIN_MS)))
          .child(h_flex().min_w(0).gap(6).items_center()
            .when(stuck, (el) => el.child(div().size(6).flex_none().rounded(3).bg(t.blocked)))
            .child(div().min_w(0).when(!full, (el) => el.truncate()).child(stuck ? r.note || NOT_SENT : RECEIPT_STATE[r.state] ?? "")))
          .when(stuck && !full, (el) => el.child(act(`receipt-retry-${r.id}`, "Retry", again(r))).child(drop(r)))
          .when(full, (el) => el.child(h_flex().gap(4).items_center()
            .child(act(`receipt-clear-${r.id}`, "Clear and resend", again(r), "Erases the text in the agent's box, then sends this message", true))
            .child(act(`receipt-terminal-${r.id}`, "Open terminal", () => revealTerminal(address)))
            .child(drop(r)))));
    };
    return v_flex().id("receipts").w_full().gap(0)
      .when(all.length > shown.length, (el) => el.child(h_flex().id("receipts-more").w_full().justify_end().h(18).text_size(11).text_color(t.dim)
        .child(`+${all.length - shown.length} earlier`)))
      .children(shown.map(one));
  }

  render(agent, t) {
    const tags = tagsFor(agent, agent ? this.status.get(agent.address) : null);
    const branch = agent ? paneOf(agent.address)?.branch : null;
    const b = this.box(agent);
    if (!b) return div();
    const s = this.slash();
    const shown = s ? s.items.slice(s.top, s.top + SLASH_ROWS) : [];
    const row = (c, j) => h_flex().id(`slash-${s.top + j}`).w_full().h(ROW_PX).px(10).gap(10).items_center().rounded(8)
      .when(s.top + j === s.pick, (el) => el.bg(t.hover))
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => this.complete(s, c, cx))
      .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(s.kind === "arg" ? c.name : `/${c.name}`))
      .when(Boolean(c.hint), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(c.hint)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(c.description || ""))
      // Sent bare, it opens a screen in the terminal (a picker, settings): it goes out only with a value.
      .when(Boolean(c.screen), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("needs a value")));
    const more = s && s.items.length > SLASH_ROWS
      ? div().id("slash-more").w_full().px(10).pt(2).text_size(11).text_color(t.dim)
        .child(`${s.top + 1}–${s.top + shown.length} of ${s.items.length}`)
      : null;
    const empty = !b.input.value().trim() && !b.files.length;
    const quote = this.quoteOf(this.address);
    const tag = (x) => h_flex().h(22).px(8).gap(4).items_center().rounded(11).flex_none().text_size(11.5)
      .bg(t.raised).text_color(x.warn ? t.foreground : t.muted).border(1).border_color(t.raised)
      .when(Boolean(x.warn), (el) => el.child(div().size(6).flex_none().rounded(3).bg(t.blocked)))      .child(div().max_w(220).truncate().child(x.text));
    const fileChip = (p, i) => h_flex().id(`file-${i}`).h(24).pl(8).pr(4).gap(4).items_center().rounded(8).bg(t.chrome).text_size(12).text_color(t.foreground)
      .child(div().max_w(180).truncate().child(base(p)))
      .child(div().id(`file-x-${i}`).size(16).flex().items_center().justify_center().rounded(4).text_color(t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.files = this.files.filter((f) => f !== p); cx.notify(); }).child("×"));
    return v_flex().id("composer").w_full().px(16).pb(14).pt(6).gap(6).items_center()
      .key_context(PASTE_CONTEXT)
      .on_action(PASTE_ACTION, (_e, cx) => { const text = cx.read_from_clipboard?.(); cx.spawn((cx) => this.paste(cx, text)); })
      .when(tags.length > 0 && setting("status_row") !== "hide", (el) => el.child(h_flex().id("tags").w_full().max_w(800).gap(5).items_center().overflow_x_scroll().children(tags.map(tag))))
      .when(Boolean(s), (el) => el.child(v_flex().id("slash").w_full().max_w(800).p(4).gap(0).rounded(12).bg(t.raised)
        .border(1).border_color(t.border).shadow_sm().on_scroll_wheel((e, cx) => this.slashWheel(e, cx))
        .children(shown.map(row)).when(Boolean(more), (l) => l.child(more))))
      .when(Boolean(quote), (el) => el.child(h_flex().id("quote").w_full().max_w(800).px(12).gap(6).items_center().text_size(12)
        .child(div().flex_none().text_color(t.dim).child("Re"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`"${clipAnchor(quote.anchor, quote.selected ? 60 : 40)}"`))
        .child(div().id("quote-x").size(18).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim)
          .tooltip("Remove quote").hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.clearQuote(this.address, cx)).child("×"))))
      .child(v_flex().id("box").w_full().max_w(800).rounded(16).bg(t.raised).border(1).border_color(t.border).shadow_sm().px(12).pt(10).pb(8).gap(6)
        .when(this.files.length > 0, (el) => el.child(h_flex().gap(6).flex_wrap().children(this.files.map(fileChip))))
        .child(div().id("slash-keys").w_full()
          .when(Boolean(s), (el) => el.key_context(SLASH_CONTEXT))
          .on_action(SLASH.up, (_e, cx) => this.slashKey("up", cx))
          .on_action(SLASH.down, (_e, cx) => this.slashKey("down", cx))
          .on_action(SLASH.complete, (_e, cx) => this.slashKey("complete", cx))
          .on_action(SLASH.close, (_e, cx) => this.slashKey("close", cx))
          .child(Textarea.new(b.input).w_full()))
        .child(h_flex().gap(8).items_center()
          .when(canPick(), (el) => el.child(div().id("attach").size(28).flex_none().flex().items_center().justify_center().rounded(14).text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => cx.spawn((cx) => this.pick(cx))).child(svg(icon("plus")).size(15))))
          .child(div().flex_1())
          .when(Boolean(branch), (el) => el.child(h_flex().id("branch").gap(4).items_center().text_size(12).text_color(t.muted)
            .child(svg(icon("branch")).size(12)).child(div().max_w(200).truncate().child(branch))))
          .child(div().id("send").size(28).flex_none().flex().items_center().justify_center().rounded(14)
            .bg(empty ? t.chrome : t.accent).text_color(empty ? t.dim : t.background)
            .on_click((_e, cx) => cx.spawn((cx) => this.submit(cx)))
            .child(svg(icon("send")).size(14)))))
      .when(Boolean(this.note), (el) => el.child(div().id("send-note").w_full().max_w(800).text_size(12)
        .text_color(this.note.bad ? t.foreground : t.muted).child(this.note.text)));
  }
}
