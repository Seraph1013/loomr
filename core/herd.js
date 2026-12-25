import { pathKey, samePath } from "./path.js";
import { tr, trn } from "./i18n.js";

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

const count = (n, one) => trn(n, `{0} ${one}`, `{0} ${one}s`);
export const foldLabel = (fold, open = false) =>
  `${[fold.notes && count(fold.notes, "quiet worker note"), fold.tools && count(fold.tools, fold.notes ? "tool call" : "quiet tool call")].filter(Boolean).join(" · ")} ${open ? "▴" : "▾"}`;

export function shownIndexOf(shown, id) {
  const i = shown.findIndex((r) => r.id === id);
  return i >= 0 ? i : shown.findIndex((r) => r.k === "fold" && r.items.some((x) => x.id === id));
}

export const LEAD = "LEAD";
export const bare = (address) => String(address ?? "").replace(/^hc:/, "");
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "tmux"]);
export function orchestrators(agents = [], terms = [], guarded = new Set()) {
  const ids = agents.map((a) => bare(a.address)), known = new Set(ids), term = new Map(), busy = new Set();
  for (const k of terms) {
    const id = bare(k.address);
    term.set(id, k);
    const worker = k.agent ? !SHELLS.has(k.agent) : known.has(id);
    if (k.parent && worker && (k.state ?? "live") === "live") busy.add(bare(k.parent));
  }
  return new Set(ids.filter((id) => {
    const k = term.get(id);
    return !k?.parent && (k?.state ?? "live") === "live" && (busy.has(id) || guarded.has(id) || (k?.name != null && guarded.has(bare(k.name))));
  }));
}

export const pureFor = (isOrchestrator, mode = true) => Boolean(isOrchestrator) && mode !== false;

export function readMarkers(text) {
  const ids = new Set(), names = {}, cwds = {};
  for (const line of String(text ?? "").split("\n")) {
    const at = line.indexOf("\t"), key = at > 0 && line[0] !== "{" ? line.slice(0, at) : "";
    let m;
    try { m = JSON.parse(key ? line.slice(at + 1) : line); } catch { continue; }
    if (!m || typeof m !== "object") continue;
    const own = typeof m.terminal === "string" && m.terminal ? bare(m.terminal) : "";
    if (own && m.guard !== false) ids.add(own);
    if (typeof m.name === "string" && m.name && (own || key)) names[own || bare(key)] = m.name;
    if (typeof m.cwd === "string" && m.cwd && own) cwds[own] = m.cwd;
  }
  return { ids, names, cwds };
}
export const guardedTerminals = (text) => readMarkers(text).ids;

export function repeatTags(leads) {
  const same = new Map(), out = {};
  for (const l of leads) { const k = JSON.stringify([l.space ?? null, l.label]); same.set(k, [...(same.get(k) ?? []), l.id]); }
  for (const ids of same.values()) if (ids.length > 1) ids.sort().forEach((id, i) => { out[id] = `#${i + 1}`; });
  return out;
}

const GENERIC = new Set(["antigravity", "agy", "claude code", "claude-code", "claude", "codex", "pi", "droid", "factory-droid", "agent", "zsh", "bash", "fish", "shell"]);
export function realName(s, also = []) {
  const v = String(s ?? "").trim(), low = v.toLowerCase();
  if (!v || /^\d+$/.test(v) || /^tb\d+$/.test(v) || GENERIC.has(low)) return null;
  return also.some((x) => x != null && String(x).toLowerCase() === low) ? null : v;
}

const ENGINES = { "claude-code": "claude", claude: "claude", antigravity: "agy", "factory-droid": "droid" };
export function engineOf(a, k) {
  const app = String(k?.agent ?? a?.app ?? a?.program?.key ?? "").toLowerCase();
  return ENGINES[app] ?? (app || null);
}

const termName = (k) => (k?.name && (bare(k.name) === bare(k.address) || /^(hc:)?t\d+$/i.test(k.name)) ? null : k?.name);
const workDir = (k, orchestrator, cwd) => (orchestrator && cwd) || k?.foreground?.cwd || k?.cwd;
export function agentTitle(a, k, { orchestrator = false, space = null, cwd = null } = {}) {
  const prog = [a?.program?.name, a?.app, k?.agent];
  return [termName(k), a?.pane_name, a?.tab_name].map((x) => realName(x, prog)).find(Boolean)
    ?? realName(String(workDir(k, orchestrator, cwd) ?? "").split(/[\\/]/).filter(Boolean).pop(), [...prog, space ?? a?.space_name])
    ?? (orchestrator ? LEAD : a?.program?.name ?? a?.app ?? tr("Agent"));
}

export const tabTitle = (tab, lead, k, opts) =>
  (tab.named && realName(tab.name, [lead?.program?.name, lead?.app])) || (lead ? agentTitle(lead, k, opts) : tab.name);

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

export const SIDE_ROW = { top: { h: 30, font: 13 }, kid: { h: 26, font: 12 } };
export const SIDE_PL = 8, SIDE_FOLD = 18, SIDE_MARK_PL = SIDE_PL + SIDE_FOLD, SIDE_ICON = 22, SIDE_KID_ICON = 14, SIDE_GROUP_GAP = 7;
export const SIDE_LINE = { w: 9, mr: 4, stroke: 1.5, r: 6, bridge: 1 };
export function lineSlot(l, h) {
  const top = -SIDE_LINE.bridge;
  return {
    rail: l === "│" || l === "├" ? { top, bottom: 0 } : null,
    bend: l === "├" || l === "└" ? { top, h: Math.round(h / 2) - top } : null,
  };
}
export const SIDE_KID_PL = SIDE_MARK_PL + SIDE_ICON / 2 - 1;
export function sideLayout(rows) {
  const depth = (r) => r?.depth ?? 0;
  return rows.map((r, i) => {
    const d = depth(r), kid = d > 0, { h, font } = kid ? SIDE_ROW.kid : SIDE_ROW.top;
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

export function squadRows(rows) {
  let squad = false;
  return rows.filter((r) => { if ((r.depth ?? 0) === 0) squad = Boolean(r.orch); return squad; });
}
export const hasTabs = (space) => (space?.tabs ?? []).some((x) => !x.settled);
export const spaceOpen = (picks, space, base = hasTabs(space)) => picks?.[space.id] ?? base;
export function pickSpace(picks, space, open, spaces, base = hasTabs(space)) {
  const ids = new Set(spaces.map((s) => s.id)), out = Object.fromEntries(Object.entries(picks ?? {}).filter(([id]) => id !== space.id && ids.has(id)));
  return open === base ? out : { ...out, [space.id]: open };
}
export function buriedNeeds(needs, shown) {
  const seen = new Set([...shown].flatMap((id) => [...(needs.get(id) ?? [])]));
  return new Set([...needs.values()].flatMap((keys) => [...keys]).filter((k) => !seen.has(k))).size;
}
export const shellLike = (agent, term) => { const app = term?.agent ?? agent?.program?.key; return app ? SHELLS.has(app) : !agent; };

export const shortAddr = (address) => bare(address).split(/[:/]/).filter(Boolean).pop() ?? "";
export function sessionTitle(tab, lead, k) {
  const prog = [lead?.program?.name, lead?.app, k?.agent];
  const named = (tab?.named && realName(tab.name, prog)) || [k?.name, lead?.pane_name, lead?.tab_name].map((x) => realName(x, prog)).find(Boolean);
  if (named) return named;
  if (!lead) return realName(tab?.name) ?? tr("shell · tab {0}", tab?.index ?? "?");
  const engine = engineOf(lead, k) ?? (String(lead.program?.name ?? "").toLowerCase() || "shell");
  const addr = shortAddr(lead.address);
  return addr ? `${engine} · ${addr}` : engine;
}

export function linkedKids(have, terms = [], leadCwds = null, alive = null) {
  const known = new Set(have), out = [];
  const running = (terms ?? []).filter((k) => (k?.state ?? "live") === "live");
  const up = alive ?? new Set(running.map((k) => bare(k.address)));
  const leads = [...(leadCwds ?? [])].map((l) => (Array.isArray(l) ? { key: l[0], cwd: l[1] } : l))
    .filter((l) => l.cwd).sort((a, b) => b.cwd.length - a.cwd.length);
  const heir = (cwd) => cwd && leads.find((l) => samePath(cwd, l.cwd) || pathKey(cwd).startsWith(pathKey(l.cwd) + "-"));
  const live = running.filter((k) => k?.parent);
  for (let grew = true; grew;) {
    grew = false;
    for (const k of live) {
      const key = bare(k.address);
      if (!key || known.has(key)) continue;
      let p = bare(k.parent);
      if (!known.has(p)) p = up.has(p) ? null : bare(heir(k.cwd)?.key);
      if (p && known.has(p)) { known.add(key); out.push({ key, parent: p, term: k }); grew = true; }
    }
  }
  return out;
}

const within = (cwd, folder) => { const c = pathKey(cwd ?? ""), f = pathKey(folder ?? "").replace(/\/+$/, ""); return Boolean(c && f) && (c === f || c.startsWith(f + "-") || c.startsWith(f + "/")); };
export function strayWorkers({ work, terms, shells, leadCwds, spaces, inTab }) {
  const live = new Map((terms ?? []).filter((k) => (k?.state ?? "live") === "live").map((k) => [bare(k.address), k])), out = [];
  const places = spaces.filter((s) => s.folder).sort((a, b) => b.folder.length - a.folder.length);
  for (const [key, term] of live) {
    if (!work?.[key] || inTab(key)) continue;
    let up = bare(term.parent), taken = false;
    for (const seen = new Set([key]); up && !seen.has(up) && !shells.has(up); up = bare(live.get(up)?.parent)) { seen.add(up); if (inTab(up) || work[up]) { taken = true; break; } }
    if (taken) continue;
    const shell = shells.get(up);
    if (shell) out.push({ key, term, space: shell.space, parent: shell.key });
    else if (!term.parent || live.has(bare(term.parent)) || !leadCwds.some((c) => within(term.cwd, c))) { const at = places.find((s) => within(term.cwd, s.folder)); if (at) out.push({ key, term, space: at.id, parent: null }); }
  }
  return out;
}

export function descendantCounts(rows, is = () => true) {
  const depth = (r) => r?.depth ?? 0;
  return rows.map((r, i) => {
    let n = 0;
    for (let j = i + 1; j < rows.length && depth(rows[j]) > depth(r); j++) if (is(rows[j])) n++;
    return n;
  });
}

export function foldTree(rows, collapsed = new Set()) {
  const counts = descendantCounts(rows), out = [];
  let under = Infinity;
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
export function foldStatus(statuses) {
  const all = statuses.filter(Boolean);
  return ["working", "blocked"].find((s) => all.includes(s)) ?? (all.length && all.every((s) => s === "done") ? "done" : null);
}
export const foldIcon = (open) => (open ? "chevron-down" : "chevron-right");

export const RECEIPT_STATE = { sending: "Sending…", clearing: "Clearing the box, then sending…", sent: "Sent", waiting: "Waiting for agent…" };
export const RECEIPT_SKEW_MS = 60000;
export const receiptStuck = (r) => r?.state === "failed" || r?.state === "unsubmitted";
export const BOX_FULL = "box_not_empty";
export const boxFull = (r) => r?.state === "unsubmitted" || (r?.state === "failed" && r.code === BOX_FULL);
export const AGENT_ASKS = "agent_asks", LAST_FAILED = "The last request failed. You can send again.";
export const agentAsks = (r) => r?.state === "failed" && r?.code === AGENT_ASKS;
const ownUserRows = (rows) => (rows ?? []).filter((r) => r && r.k === "user" && r.from == null);
export const userRowIds = (rows) => new Set(ownUserRows(rows).map((r) => r.id));
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export function sameMessage(receipt, row) {
  const got = squash(row?.text).replace(/…$/, "");
  if (!got) return false;
  const sent = squash(receipt?.sent), typed = squash(receipt?.text);
  if (got === sent) return true;
  if (!typed) return false;
  return got.includes(typed.slice(0, 200)) || (got.length >= 200 && typed.startsWith(got.slice(0, 200)));
}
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
export function filesLabel(files) {
  const n = (files ?? []).length, img = (files ?? []).filter((p) => IMAGE_EXT.test(String(p))).length, other = n - img;
  const say = (k, w) => (k ? trn(k, `1 ${w}`, `{0} ${w}s`) : "");
  return [say(img, "image"), say(other, "file")].filter(Boolean).join(" · ");
}
export function receiptPreview(text, lines = 6, max = 400) {
  const all = String(text ?? "").replace(/\s+$/, "").split("\n");
  let s = all.slice(0, lines).join("\n");
  const cut = all.length > lines || s.length > max;
  if (s.length > max) s = s.slice(0, max);
  return cut ? s.trimEnd() + "…" : s;
}

const MD_LEAD = /^(?:\s*(?:#{1,6}(?=\s)|>|[-*+](?=\s)|\d+[.)](?=\s)|`+|\|))+\s*/;
const SENTENCE = /^(.+?[.!?\u3002\uFF01\uFF1F])(?=\s|$)/;
export function clipAnchor(text, max = 40) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim().replace(/"/g, "'");
  if (s.length <= max) return s;
  const cut = s.slice(0, Math.max(1, max - 1));
  const sp = cut.lastIndexOf(" ");
  return (sp >= Math.floor(max * 0.6) ? cut.slice(0, sp) : cut).replace(/[\s,;:.!?-]+$/, "") + "\u2026";
}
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
export function hhmm(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n < 1e9) return "";
  const d = new Date(n < 1e12 ? n * 1000 : n), two = (x) => String(x).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
export function rowQuote(row) {
  return { anchor: extractAnchor(row?.text ?? ""), ts: typeof row?.ts === "number" ? row.ts : null, selected: false };
}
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

export function mergeQuoteTextKeepTail(existing, quote) {
  const q = String(quote ?? "").replace(/^\s+/, "");
  if (!q.trim()) return String(existing ?? "");
  const cur = String(existing ?? "");
  if (!cur.trim()) return q;
  if (cur.includes(q)) return cur;
  return cur.endsWith("\n") ? cur + q : cur + "\n" + q;
}

export function mergeSkills(list, skills) {
  const have = new Set((list ?? []).map((c) => c.name));
  return [...(list ?? []), ...(skills ?? []).filter((s) => s?.name && !have.has(s.name))];
}

export function fuzzyCommands(list, query) {
  const q = String(query ?? "").toLowerCase(), head = [], rest = [];
  for (const c of list ?? []) {
    const i = String(c.name).toLowerCase().indexOf(q);
    if (i === 0) head.push(c);
    else if (i > 0) rest.push(c);
  }
  return head.concat(rest);
}

export function quoted(path) {
  return /^[A-Za-z0-9_\/.,:@%+=~-]+$/.test(path) ? path : "'" + path.replace(/'/g, "'\\''") + "'";
}
export function withFiles(text, files) {
  if (!files.length) return text;
  const paths = files.map(quoted).join(" ");
  return text ? `${text} ${paths}` : paths;
}
export const AGENT_CHANGED = "Another agent is in this pane now. Nothing was sent.";
