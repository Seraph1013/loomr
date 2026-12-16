// Pure 1v1 chat projection + orchestrator identity helpers (pure JS, no gpui/herdr).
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
export const foldLabel = (fold, open = false) => `${[fold.notes && count(fold.notes, "quiet worker note"), fold.tools && count(fold.tools, fold.notes ? "tool call" : "quiet tool call")].filter(Boolean).join(" · ")} ${open ? "▴" : "▾"}`;
export function shownIndexOf(shown, id) {
  const i = shown.findIndex((r) => r.id === id);
  return i >= 0 ? i : shown.findIndex((r) => r.k === "fold" && r.items.some((x) => x.id === id));
}

export const bare = (address) => String(address ?? "").replace(/^hc:/, "");
export function orchestrators(agents = [], terms = [], guarded = new Set()) {
  const parent = new Map(), parents = new Set();
  for (const k of terms) {
    parent.set(bare(k.address), k.parent ?? null);
    if (k.parent && (k.state ?? "live") === "live") parents.add(bare(k.parent));
  }
  const top = agents.filter((a) => !parent.get(bare(a.address)));
  const bySpace = new Map();
  for (const a of top) bySpace.set(a.space, (bySpace.get(a.space) ?? 0) + 1);
  const out = new Set();
  for (const a of top) {
    const id = bare(a.address);
    if (parents.has(id) || guarded.has(id) || bySpace.get(a.space) === 1) out.add(id);
  }
  return out;
}

export const pureFor = (isOrchestrator, mode = true) => Boolean(isOrchestrator) && mode !== false;
export function guardedTerminals(text) {
  const out = new Set();
  for (const line of String(text ?? "").split("\n")) {
    try { const t = JSON.parse(line)?.terminal; if (typeof t === "string" && t) out.add(bare(t)); } catch {}
  }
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
export function agentTitle(a, k, { orchestrator = false, space = null } = {}) {
  const prog = [a?.program?.name, a?.app, k?.agent];
  return [k?.name, a?.pane_name, a?.tab_name].map((x) => realName(x, prog)).find(Boolean)
    ?? realName(String(k?.cwd ?? "").split(/[\\/]/).filter(Boolean).pop(), [...prog, space ?? a?.space_name])
    ?? (orchestrator ? "LEAD" : a?.program?.name ?? a?.app ?? "Agent");
}
export const tabTitle = (tab, lead, k, opts) => (tab.named && realName(tab.name, [lead?.program?.name, lead?.app])) || (lead ? agentTitle(lead, k, opts) : tab.name);
export const orchestratorFirst = (tabs, isOrch) => [...tabs.filter(isOrch), ...tabs.filter((t) => !isOrch(t))];
export function mergeQuoteText(existing, quote) {
  const q = String(quote ?? "").replace(/^\s+/, "");
  if (!q.trim()) return String(existing ?? "");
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
  const q = String(query ?? "").toLowerCase(), at = (c) => String(c.name).toLowerCase().indexOf(q);
  const hit = (list ?? []).filter((c) => at(c) >= 0);
  return [...hit.filter((c) => at(c) === 0), ...hit.filter((c) => at(c) > 0)];
}
