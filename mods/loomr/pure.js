// Lead 1v1 chat projection, Lead identity/naming, sidebar tree, composer delivery receipts, quote merge & fuzzy command helpers (pure JS, no gpui/herdr).
export const FOLD = "__loomr_fold_";
export const isFoldId = (id) => typeof id === "string" && id.startsWith(FOLD);
const isNote = (r) => r?.k === "user" && r.from != null;
const isTool = (r) => r?.k === "tools" || r?.k === "tool";
export const isNoise = (r) => isNote(r) || isTool(r);
export const isBlankAssistant = (r) => r?.k === "assistant" && !String(r.text ?? "").trim() && !r.pics?.length && !r.images;
export const toolCalls = (r) => (r.chips?.length ? r.chips.reduce((n, c) => n + Math.max(1, c.calls?.length ?? 0), 0) : 1);

export function visibleRows(rows, { pure = false, expandedFolds = new Set() } = {}) {
  if (!pure) return rows;
  const out = [];
  let run = null;
  const end = () => {
    if (!run) return;
    const items = run, fold = { id: FOLD + items[0].id, k: "fold", count: items.length, notes: 0, tools: 0, items };
    for (const r of items) isNote(r) ? fold.notes++ : (fold.tools += toolCalls(r));
    out.push(fold);
    if (expandedFolds.has(fold.id)) out.push(...items);
    run = null;
  };
  for (const row of rows) {
    if (isBlankAssistant(row)) continue;
    if (isNoise(row)) (run ??= []).push(row);
    else { end(); out.push(row); }
  }
  end();
  return out;
}

const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
export const foldLabel = (fold, open = false) =>
  `${[fold.notes && count(fold.notes, "quiet worker note"), fold.tools && count(fold.tools, fold.notes ? "tool call" : "quiet tool call")].filter(Boolean).join(" · ")} ${open ? "▴" : "▾"}`;

export function shownIndexOf(shown, id) {
  const i = shown.findIndex((r) => r.id === id);
  return i >= 0 ? i : shown.findIndex((r) => r.k === "fold" && r.items.some((x) => x.id === id));
}

export const LEAD = "LEAD";
export const bare = (address) => String(address ?? "").replace(/^hc:/, "");
// Agent names may be full executable paths (Windows: C:\\...\\pwsh.exe); normalize basename and suffix.
const shellKey = (s) => String(s ?? "").trim().split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, "");
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "powershell", "tmux", "cmd", "conhost", "wsl", "wt", "shell"]);
export const isShellAgent = (name) => SHELLS.has(shellKey(name));
// The real Leads, the same rule as the web rail's leadsOf: a live top-level agent that is guarded (its address or its
// name) or has a live worker (an agent, not a shell) right under it. One alone in its space is a plain session.
export function orchestrators(agents = [], terms = [], guarded = new Set()) {
  const ids = agents.map((a) => bare(a.address)), known = new Set(ids), term = new Map(), busy = new Set();
  for (const k of terms) {
    const id = bare(k.address);
    term.set(id, k);
    const worker = k.agent ? !isShellAgent(k.agent) : known.has(id);
    if (k.parent && worker && (k.state ?? "live") === "live") busy.add(bare(k.parent));
  }
  return new Set(ids.filter((id) => {
    const k = term.get(id);
    return !k?.parent && (k?.state ?? "live") === "live" && (busy.has(id) || guarded.has(id) || (k?.name != null && guarded.has(bare(k.name))));
  }));
}

export const pureFor = (isOrchestrator, mode = true) => Boolean(isOrchestrator) && mode !== false;

// The marker files of <feed dir>/orchestrators, one "<file name>\t<json>" a line (the file name may be missing): `ids`, the
// guarded terminals, and `names`, terminal → the custom name a person gave its Lead. A name-only marker ({guard: false, name},
// cli/guard.js) has no `terminal`, its file name is the terminal; it names and never guards.
export function readMarkers(text) {
  const ids = new Set(), names = {};
  for (const line of String(text ?? "").split("\n")) {
    const at = line.indexOf("\t"), key = at > 0 && line[0] !== "{" ? line.slice(0, at) : "";
    let m;
    try { m = JSON.parse(key ? line.slice(at + 1) : line); } catch { continue; }
    if (!m || typeof m !== "object") continue;
    const own = typeof m.terminal === "string" && m.terminal ? bare(m.terminal) : "";
    if (own && m.guard !== false) ids.add(own);
    if (typeof m.name === "string" && m.name && (own || key)) names[own || bare(key)] = m.name;
  }
  return { ids, names };
}
export const guardedTerminals = (text) => readMarkers(text).ids;

// Leads of one workspace that read the same get "#1", "#2": numbered by terminal id, not by place, so a number stays with its
// Lead (as web/src/orch.js repeatTags). `leads`: [{ id, space, label }] → { id: "#n" }.
export function repeatTags(leads) {
  const same = new Map(), out = {};
  for (const l of leads) { const k = JSON.stringify([l.space ?? null, l.label]); same.set(k, [...(same.get(k) ?? []), l.id]); }
  for (const ids of same.values()) if (ids.length > 1) ids.sort().forEach((id, i) => { out[id] = `#${i + 1}`; });
  return out;
}

const GENERIC = new Set(["antigravity", "agy", "claude code", "claude-code", "claude", "codex", "pi", "agent", "zsh", "bash", "fish", "shell"]);
export function realName(s, also = []) {
  const v = String(s ?? "").trim(), low = v.toLowerCase();
  if (!v || /^\d+$/.test(v) || /^tb\d+$/.test(v) || GENERIC.has(low)) return null;
  return also.some((x) => x != null && String(x).toLowerCase() === low) ? null : v;
}

const ENGINES = { "claude-code": "claude", claude: "claude", antigravity: "agy" };
export function engineOf(a, k) {
  const app = String(k?.agent ?? a?.app ?? a?.program?.key ?? "").toLowerCase();
  return ENGINES[app] ?? (app || null);
}

// The name Herdr has for a terminal, unless it is only its address ("t237").
const termName = (k) => (k?.name && (bare(k.name) === bare(k.address) || /^(hc:)?t\d+$/i.test(k.name)) ? null : k?.name);
export function agentTitle(a, k, { orchestrator = false, space = null } = {}) {
  const prog = [a?.program?.name, a?.app, k?.agent];
  return [termName(k), a?.pane_name, a?.tab_name].map((x) => realName(x, prog)).find(Boolean)
    ?? realName(String(k?.cwd ?? "").split(/[\\/]/).filter(Boolean).pop(), [...prog, space ?? a?.space_name])
    ?? (orchestrator ? LEAD : a?.program?.name ?? a?.app ?? "Agent");
}

export const tabTitle = (tab, lead, k, opts) =>
  (tab.named && realName(tab.name, [lead?.program?.name, lead?.app])) || (lead ? agentTitle(lead, k, opts) : tab.name);

// Sidebar rows as a parent → child tree, flattened depth first; each row gets its `depth`.
// Node: { key, parent?, home?, orch? }. A node hangs under `parent` when that key is listed, else under `home`
// (a same-tab agent's tab lead), else at the top. Top-level Lead subtrees come first; siblings keep
// list order; a parent cycle is cut where the walk meets it again.
export function treeRows(nodes) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const up = (n) => [n.parent, n.home].find((k) => k != null && k !== n.key && byKey.has(k)) ?? null;
  const kids = new Map(), seen = new Set(), out = [];
  for (const n of nodes) { const p = up(n); if (p != null) kids.set(p, [...(kids.get(p) ?? []), n]); }
  const walk = (n, depth) => {
    if (seen.has(n.key)) return;
    seen.add(n.key);
    out.push({ ...n, depth });
    for (const c of kids.get(n.key) ?? []) walk(c, depth + 1);
  };
  const tops = nodes.filter((n) => up(n) == null);
  for (const n of [...tops.filter((n) => n.orch), ...tops.filter((n) => !n.orch), ...nodes]) walk(n, 0);
  return out;
}

// The sidebar tree's geometry, stock Herdr `agents/main.js` tree lines: a top row (a Lead or a tab on its own)
// keeps SIDE_ROW.top and draws no line at all; a row under a parent steps down to SIDE_ROW.kid and starts at
// SIDE_KID_PL, under its top row's status mark, with one SIDE_LINE slot per depth in front of its mark. Every row, top or
// kid, keeps a SIDE_FOLD column at SIDE_PL for its fold chevron, empty when nothing is under it, so siblings line up.
export const SIDE_ROW = { top: { h: 30, font: 13 }, kid: { h: 26, font: 12 } };
export const SIDE_PL = 8, SIDE_FOLD = 18, SIDE_MARK_PL = SIDE_PL + SIDE_FOLD, SIDE_ICON = 22, SIDE_KID_ICON = 14, SIDE_GROUP_GAP = 7;
// A line slot: 9 wide, 4 px before the next, 1.5 px lines, the bend (╰) rounded 6. `bridge`: the flex gap between
// sidebar rows, which every line crosses upward so a line joins the row above (never reaching into it).
export const SIDE_LINE = { w: 9, mr: 4, stroke: 1.5, r: 6, bridge: 1 };
// What a slot draws in a row `h` tall, from its `sideLayout` line: `rail`, a straight left line down the whole row
// (into the next row: "│" a level that goes on, "├" a child with a later sibling); `bend`, a left + bottom line
// with a rounded corner from the top down to the mark's middle ("├" and "└", the last child ending in ╰).
export function lineSlot(l, h) {
  const top = -SIDE_LINE.bridge;
  return {
    rail: l === "│" || l === "├" ? { top, bottom: 0 } : null,
    bend: l === "├" || l === "└" ? { top, h: Math.round(h / 2) - top } : null,
  };
}
// The first slot's line sits on the axis of a top row's status mark (centred in its SIDE_ICON column).
export const SIDE_KID_PL = SIDE_MARK_PL + SIDE_ICON / 2 - 1;
// For each row of `treeRows` (in order): its height, font size and left padding; `lines`, stock's tree prefix
// ("├" a child with a later sibling, "└" the last child, "│" an ancestor level that goes on, "" one that ended;
// [] for a top row); and `gap`, the space after the last row of a squad before the next top row.
export function sideLayout(rows) {
  const depth = (r) => r?.depth ?? 0;
  return rows.map((r, i) => {
    const d = depth(r), kid = d > 0, { h, font } = kid ? SIDE_ROW.kid : SIDE_ROW.top;
    // Whether a row at depth k + 1 comes later, before any row at depth k or less: that level goes on.
    const goesOn = (k) => {
      for (let j = i + 1; j < rows.length; j++) { const e = depth(rows[j]); if (e <= k) return false; if (e === k + 1) return true; }
      return false;
    };
    const lines = [];
    for (let k = 0; k < d - 1; k++) lines.push(goesOn(k) ? "│" : "");
    if (kid) lines.push(goesOn(d - 1) ? "├" : "└");
    const gap = kid && i + 1 < rows.length && depth(rows[i + 1]) === 0 ? SIDE_GROUP_GAP : 0;
    return { h, font, pl: kid ? SIDE_KID_PL : SIDE_MARK_PL, kid, lines, gap };
  });
}

// The squads in a space's rows: each Lead top row with everything under it. Every other top row (a regular session) goes,
// with what is under it.
export function squadRows(rows) {
  let squad = false;
  return rows.filter((r) => { if ((r.depth ?? 0) === 0) squad = Boolean(r.orch); return squad; });
}
// A workspace's fold in the sidebar: the person's own choice (`picks`: space id → open?), else open while it has a live tab.
export const hasTabs = (space) => (space?.tabs ?? []).some((x) => !x.settled);
export const spaceOpen = (picks, space) => picks?.[space.id] ?? hasTabs(space);
// `picks` with `space` open or folded: a choice that is the default again is forgotten, and so is one for a space that is gone.
export function pickSpace(picks, space, open, spaces) {
  const ids = new Set(spaces.map((s) => s.id)), out = Object.fromEntries(Object.entries(picks ?? {}).filter(([id]) => id !== space.id && ids.has(id)));
  return open === hasTabs(space) ? out : { ...out, [space.id]: open };
}
// Lead mode: how many blocked rows its filter hides. `needs`: space id → the keys of its blocked rows; `shown`: the space ids
// on screen. A worker that also sits under a shown Lead is not hidden.
export function buriedNeeds(needs, shown) {
  const seen = new Set([...shown].flatMap((id) => [...(needs.get(id) ?? [])]));
  return new Set([...needs.values()].flatMap((keys) => [...keys]).filter((k) => !seen.has(k))).size;
}
// A row that runs no agent (a shell, a plain program): Lead mode leaves it out, as the web rail does.
export const shellLike = (agent, term) => { const app = term?.agent ?? agent?.program?.key; return app ? isShellAgent(app) : !agent; };

// A terminal address's short form ("hc:t2qm" → "t2qm").
export const shortAddr = (address) => bare(address).split(/[:/]/).filter(Boolean).pop() ?? "";
// A regular session's title: a name the person set (the tab's, the terminal's, the pane's), else its engine and short
// address ("agy · t2qm"), never a bare tab number or a generic app name.
export function sessionTitle(tab, lead, k) {
  const prog = [lead?.program?.name, lead?.app, k?.agent];
  const named = (tab?.named && realName(tab.name, prog)) || [k?.name, lead?.pane_name, lead?.tab_name].map((x) => realName(x, prog)).find(Boolean);
  if (named) return named;
  if (!lead) return realName(tab?.name) ?? `shell · tab ${tab?.index ?? "?"}`;
  const engine = engineOf(lead, k) ?? (String(lead.program?.name ?? "").toLowerCase() || "shell");
  const addr = shortAddr(lead.address);
  return addr ? `${engine} · ${addr}` : engine;
}

// Cross-directory children: live terminals whose HC `parent` chain reaches a key in `have` (the rows already
// listed), though their own tab is elsewhere (a worker started in a sibling worktree, so another space). Each once,
// a parent before its children; a key already listed is never added again. Item: { key, parent, term }.
export function linkedKids(have, terms = []) {
  const known = new Set(have), out = [];
  const live = (terms ?? []).filter((k) => k?.parent && (k.state ?? "live") === "live");
  for (let grew = true; grew;) {
    grew = false;
    for (const k of live) {
      const key = bare(k.address), p = bare(k.parent);
      if (key && !known.has(key) && known.has(p)) { known.add(key); out.push({ key, parent: p, term: k }); grew = true; }
    }
  }
  return out;
}

// For each row of `treeRows`: how many rows sit under it (every deeper row before the next row at its depth or less).
// `is`: counts only the rows it holds for.
export function descendantCounts(rows, is = () => true) {
  const depth = (r) => r?.depth ?? 0;
  return rows.map((r, i) => {
    let n = 0;
    for (let j = i + 1; j < rows.length && depth(rows[j]) > depth(r); j++) if (is(rows[j])) n++;
    return n;
  });
}

// The rows left shown when the rows keyed in `collapsed` hide what is under them. Each row gets `count`, its
// descendants in the whole tree (hidden ones too), and `collapsed`; a row with nothing under it never collapses.
export function foldTree(rows, collapsed = new Set()) {
  const counts = descendantCounts(rows), out = [];
  let under = Infinity;   // rows deeper than this are inside a collapsed subtree
  rows.forEach((r, i) => {
    const d = r.depth ?? 0;
    if (d > under) return;
    under = Infinity;
    const shut = counts[i] > 0 && collapsed.has(r.key);
    out.push({ ...r, count: counts[i], collapsed: shut });
    if (shut) under = d;
  });
  return out;
}
// The icon of every sidebar fold, a workspace's or a row's: one outline chevron, down while open, right while folded.
export const foldIcon = (open) => (open ? "chevron-down" : "chevron-right");

// Delivery receipts: a message sent from the composer shows at once as a bubble at the bottom of its agent's chat,
// with how its send went, until the real user row arrives in the feed. A receipt:
// { id, text, files, sent, at, seen, state, note, code }. `sent`: the text that went (files named); `at`: when (ms);
// `seen`: the user row ids the feed had then; `state`: "sending", "clearing" (the agent's box is emptied, then it
// goes), "sent", "waiting" (unconfirmed), "unsubmitted" (the text sits in the agent's box) or "failed"; `note`: the reason
// for the last two; `code`: the helper's result.
export const RECEIPT_STATE = { sending: "Sending…", clearing: "Clearing the box, then sending…", sent: "Sent", waiting: "Waiting for agent…" };
// Rows written on another machine can carry a clock this far behind.
export const RECEIPT_SKEW_MS = 60000;
// A receipt that needs the user: it never reconciles by "a newer user turn", only by its own text.
export const receiptStuck = (r) => r?.state === "failed" || r?.state === "unsubmitted";
// Text in the agent's own box stops this one: sending it again as it is would fail again until that box is empty.
export const BOX_FULL = "box_not_empty";
export const boxFull = (r) => r?.state === "unsubmitted" || (r?.state === "failed" && r.code === BOX_FULL);
// The user rows of a feed (not notes from other agents).
const ownUserRows = (rows) => (rows ?? []).filter((r) => r && r.k === "user" && r.from == null);
// The ids of the user rows now, for a receipt's `seen`.
export const userRowIds = (rows) => new Set(ownUserRows(rows).map((r) => r.id));
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// The row is that message: the same text as sent, or the typed text inside it (the agent may write file names
// another way). A text cut by the helper (20 000 characters and "…") matches on its start.
export function sameMessage(receipt, row) {
  const got = squash(row?.text).replace(/…$/, "");
  if (!got) return false;
  const sent = squash(receipt?.sent), typed = squash(receipt?.text);
  if (got === sent) return true;
  if (!typed) return false;
  return got.includes(typed.slice(0, 200)) || (got.length >= 200 && typed.startsWith(got.slice(0, 200)));
}
// The receipts still to show once the feed has `rows`: a receipt goes when a user row newer than its send has its
// text, or (when it is not stuck) when any newer user row came, oldest receipt first. A row ends one receipt only.
// Returns the same array when nothing goes.
export function reconcileReceipts(receipts, rows, skew = RECEIPT_SKEW_MS) {
  if (!receipts?.length) return receipts ?? [];
  const users = ownUserRows(rows);
  if (!users.length) return receipts;
  const used = new Set(), gone = new Set();
  const newer = (p, r) => !used.has(r.id) && !p.seen?.has(r.id) && (typeof r.ts !== "number" || r.ts >= p.at - skew);
  for (const p of receipts) {
    const r = users.find((r) => newer(p, r) && sameMessage(p, r));
    if (r) { used.add(r.id); gone.add(p.id); }
  }
  for (const p of receipts) {
    if (gone.has(p.id) || receiptStuck(p)) continue;
    const r = users.find((r) => newer(p, r));
    if (r) { used.add(r.id); gone.add(p.id); }
  }
  return gone.size ? receipts.filter((p) => !gone.has(p.id)) : receipts;
}
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp)$/i;
// What a receipt says about its files: "1 image", "2 images · 1 file".
export function filesLabel(files) {
  const n = (files ?? []).length, img = (files ?? []).filter((p) => IMAGE_EXT.test(String(p))).length, other = n - img;
  const say = (k, w) => (k ? `${k} ${w}${k === 1 ? "" : "s"}` : "");
  return [say(img, "image"), say(other, "file")].filter(Boolean).join(" · ");
}
// A receipt's text in its bubble: at most `lines` lines and `max` characters, then "…".
export function receiptPreview(text, lines = 6, max = 400) {
  const all = String(text ?? "").replace(/\s+$/, "").split("\n");
  let s = all.slice(0, lines).join("\n");
  const cut = all.length > lines || s.length > max;
  if (s.length > max) s = s.slice(0, max);
  return cut ? s.trimEnd() + "…" : s;
}

// Chat Quote: a short pointer to one message (its first words, or the words the user picked), never the message
// itself. The agent already has the message; the pointer only says which one the reply is about.
const MD_LEAD = /^(?:\s*(?:#{1,6}(?=\s)|>|[-*+](?=\s)|\d+[.)](?=\s)|`+|\|))+\s*/;
const SENTENCE = /^(.+?[.!?\u3002\uFF01\uFF1F])(?=\s|$)/;
// `text` on one line, at most `max` characters with "…" when longer; cut at a word when one ends close to the end.
export function clipAnchor(text, max = 40) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim().replace(/"/g, "'");
  if (s.length <= max) return s;
  const cut = s.slice(0, Math.max(1, max - 1));
  const sp = cut.lastIndexOf(" ");
  return (sp >= Math.floor(max * 0.6) ? cut.slice(0, sp) : cut).replace(/[\s,;:.!?-]+$/, "") + "\u2026";
}
// The first words of a message that say which one it is: the first line with words (no markdown marks, no code
// fence), its first sentence, at most `max` characters.
export function extractAnchor(text, max = 40) {
  for (const raw of String(text ?? "").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) continue;
    const line = raw.replace(MD_LEAD, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|`)/g, "")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    const m = SENTENCE.exec(line);
    return clipAnchor(m ? m[1] : line, max);
  }
  return "";
}
// A row's time as HH:MM, local; "" for none. `ts` in ms (seconds are taken too).
export function hhmm(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n < 1e9) return "";
  const d = new Date(n < 1e12 ? n * 1000 : n), two = (x) => String(x).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
// The quote of a chat row: its anchor and time (no selection: list rows report none).
export function rowQuote(row) {
  return { anchor: extractAnchor(row?.text ?? ""), ts: typeof row?.ts === "number" ? row.ts : null, selected: false };
}
// The text that goes out: the pointer, then what the user typed.
export function formatChatQuote({ anchor, ts, selected } = {}, userText = "") {
  const said = String(userText ?? "").trim() ? ` \u2014 ${userText}` : "";
  if (selected) return `Re: "${clipAnchor(anchor, 60)}"${said}`;
  const at = hhmm(ts);
  return `Re${at ? ` [${at}]` : ""} "${clipAnchor(anchor, 40)}"${said}`;
}

export function mergeQuoteText(existing, quote) {
  const q = String(quote ?? "").trim();
  if (!q) return String(existing ?? "");
  const cur = String(existing ?? "");
  if (!cur.trim()) return q;
  if (cur.includes(q)) return cur;
  return cur.endsWith("\n") ? cur + q : cur + "\n" + q;
}

// Local Skills join the helper's command list: the helper's entries (builtin, plugin, args) win on name.
export function mergeSkills(list, skills) {
  const have = new Set((list ?? []).map((c) => c.name));
  return [...(list ?? []), ...(skills ?? []).filter((s) => s?.name && !have.has(s.name))];
}

// "/<query>": names starting with it first, then names containing it (any case); each group in list order.
export function fuzzyCommands(list, query) {
  const q = String(query ?? "").toLowerCase(), head = [], rest = [];
  for (const c of list ?? []) {
    const i = String(c.name).toLowerCase().indexOf(q);
    if (i === 0) head.push(c);
    else if (i > 0) rest.push(c);
  }
  return head.concat(rest);
}
