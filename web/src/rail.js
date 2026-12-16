// Pure helpers for the left rail's Workspace tree: no framework, no DOM, so bun test imports them.
// Every row reads as a human label (Lead, a thread title, Session, Shell) plus its engine; the raw hc address
// (t237, t2rb) only ever goes into the row's title tooltip.
import { orchAgent, repeatTags } from "./orch.js";

export const SHELLS = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "tmux"]);
const AGENT = { "claude-code": "claude", antigravity: "agy" };
export const isShell = (t) => !t.thread && SHELLS.has(t.agent);
export const agentOf = (a) => AGENT[a] ?? a;

// /api/orch/list names every live top-level agent; only a real lead is a Lead: a guarded one, or one with a live
// worker (an agent, not a shell) right under it. Each entry gets `orch`, and the Leads come first, else in the list's order.
// Any other entry is a plain session, however alone it is in its workspace.
export function leadsOf(list = [], terms = []) {
  const busy = new Set(terms.filter((t) => t.parent && t.parent !== t.address && (t.thread || (t.agent && !SHELLS.has(t.agent)))).map((t) => t.parent));
  const out = list.map((o) => ({ ...o, orch: o.guarded === true || busy.has(o.terminal) }));
  return [...out.filter((o) => o.orch), ...out.filter((o) => !o.orch)];
}

export function treeOf(terms) {
  const shown = new Map(terms.map((t) => [t.address, t])), kids = new Map(), out = [], seen = new Set();
  for (const t of terms) if (shown.has(t.parent) && t.parent !== t.address) (kids.get(t.parent) ?? kids.set(t.parent, []).get(t.parent)).push(t);
  const walk = (t, depth) => { if (seen.has(t.address)) return; seen.add(t.address); out.push({ t, depth }); for (const k of kids.get(t.address) ?? []) walk(k, depth + 1); };
  for (const t of terms) if (!shown.has(t.parent) || t.parent === t.address) walk(t, 0);
  for (const t of terms) walk(t, 0);
  return out;
}

// The rail's directory: Map(repo → { repo, orchs, sessions, away }). `list` is /api/orch/list's answer (the Chat capsules'
// list); its real Leads (leadsOf) are `orchs`, each with its whole subtree as `workers`. A worker stays under the Lead that
// runs it even when its thread belongs to another repo: that repo only counts it in `away` ([{ t, repo: where it sits }]).
// Every other root, with its own subtree, is a session of its repo. A Lead somebody named carries `name`; Leads of one repo that
// would read the same (one name, or unnamed on one engine) also get `tag`, the "#1"/"#2" of their Chat capsules.
export function spacesOf(terms, list = []) {
  const out = new Map(), at = (repo) => out.get(repo) ?? out.set(repo, { repo, orchs: [], sessions: [], away: [] }).get(repo);
  const leads = new Map(), names = new Map(list.filter((o) => o.custom_name).map((o) => [o.terminal, o.custom_name]));
  for (const o of leadsOf(list, terms)) {
    if (!o.orch || leads.has(o.terminal)) continue;
    const lead = { id: o.terminal, repo: o.repo, t: { address: o.terminal, agent: o.agent, status: o.status, cwd: o.cwd }, workers: [], ...(o.custom_name ? { name: o.custom_name } : {}) };
    leads.set(o.terminal, lead); at(o.repo).orchs.push(lead);
  }
  let home = null;
  for (const { t, depth } of treeOf(terms.map((t) => (leads.has(t.address) ? { ...t, parent: null } : t)))) {
    const lead = depth ? null : leads.get(t.address);
    if (lead) { lead.t = t; home = { repo: lead.repo, rows: lead.workers }; continue; }
    if (!depth) home = { repo: t.repo, rows: at(t.repo).sessions };
    home.rows.push({ t: !depth && names.has(t.address) ? { ...t, name: names.get(t.address) } : t, depth });
    if (t.repo !== home.repo) at(t.repo).away.push({ t, repo: home.repo });
  }
  for (const { orchs } of out.values()) {
    const tags = repeatTags(orchs.map((o) => ({ terminal: o.id, label: o.name ?? orchAgent(o.t.agent) })), (o) => o.label);
    for (const o of orchs) if (tags[o.id]) o.tag = tags[o.id];
  }
  return out;
}

// Lead mode: only the workspaces with a live Lead, and in them only the Leads and their workers.
export const orchOnly = (spaces) => new Map([...spaces].filter(([, s]) => s.orchs.length).map(([repo, s]) => [repo, { ...s, sessions: [], away: [] }]));

// A workspace is live while a Lead, a worker or a session runs in it; a shell alone is no agent.
export const isLive = (s) => Boolean(s && (s.orchs.length || s.sessions.some((x) => !isShell(x.t))));
// A workspace's fold: the reader's own choice (`picks`: Map repo → open?), else open while it is live.
export const spaceOpen = (picks, repo, space) => picks.get(repo) ?? isLive(space);
// `picks` with `repo` open or folded; a choice that is the default again is forgotten.
export function pickSpace(picks, repo, open, space) {
  const out = new Map(picks);
  if (open === isLive(space)) out.delete(repo); else out.set(repo, open);
  return out;
}

// What waits for the human, by workspace: Map(repo → Set(key)). Its blocked threads, and the blocked agents in its rows; a blocked
// thread and the terminal that runs it are one key, so they count once. `byId`: thread id → thread.
export const isBlocked = (th) => Boolean(th?.status?.startsWith("BLOCKED"));
export const needKey = (t, byId) => (isBlocked(byId.get(t.thread)) ? t.thread : t.status === "blocked" ? t.address : null);
export function needsOf(spaces, byId) {
  const out = new Map(), add = (repo, key) => key && (out.get(repo) ?? out.set(repo, new Set()).get(repo)).add(key);
  for (const th of byId.values()) if (isBlocked(th)) add(th.repo, th.thread);
  for (const s of spaces.values()) for (const t of [...s.orchs.flatMap((o) => [o.t, ...o.workers.map((x) => x.t)]), ...s.sessions.map((x) => x.t)]) add(s.repo, needKey(t, byId));
  return out;
}
// How many of them there are, each once; `shown` (repos on screen) counts only the ones no shown workspace carries: what Lead mode hides.
export function countNeeds(needs, shown = []) {
  const seen = new Set([...shown].flatMap((r) => [...(needs.get(r) ?? [])]));
  return new Set([...needs.values()].flatMap((keys) => [...keys]).filter((k) => !seen.has(k))).size;
}

// Where a terminal sits in that directory: { repo, group } with group the fold it hides under (foldKey), or null.
export const foldKey = { orch: (id) => "orch:" + id };
export function placeOf(spaces, address) {
  for (const s of spaces.values()) {
    for (const o of s.orchs) {
      if (o.id === address) return { repo: s.repo, group: null };
      if (o.workers.some((r) => r.t.address === address)) return { repo: s.repo, group: foldKey.orch(o.id) };
    }
    if (s.sessions.some((r) => r.t.address === address)) return { repo: s.repo, group: null };
  }
  return null;
}

// The one grey row of the whole rail: the focused agent, else All Workspaces while it is the scope and no Lead was picked
// from the rail, else the Lead the Chat shows.
export const currentRow = ({ focus, repo, orchPicked, orchRow }) => focus || (!repo && !orchPicked ? "*" : orchRow);

// The desk's left column, remembered: "open" | "closed", or null (the width decides) until the reader folds it once.
export const SIDE_KEY = "loomr.side";
export const readSide = (store) => ({ open: true, closed: false })[store.getItem(SIDE_KEY)] ?? null;
export const writeSide = (store, open) => store.setItem(SIDE_KEY, open ? "open" : "closed");

// Lead mode, remembered; off until the reader turns it on.
export const LEAD_MODE_KEY = "loomr.leadMode", OLD_MODE_KEY = "loomr.orchMode"; // the key before the rename, read while the new one is unset
export const readOrchMode = (store) => (store.getItem(LEAD_MODE_KEY) ?? store.getItem(OLD_MODE_KEY)) === "on";
export const writeOrchMode = (store, on) => store.setItem(LEAD_MODE_KEY, on ? "on" : "off");

// A row's human label and its quiet meta line. Leads: Lead + engine (a named one, `name`, keeps its engine in the tip). Bound workers: the thread's title,
// "Worker · engine · THREAD". Shells: Shell + zsh. Anything else: its explicit name (never one that is just its
// address) or Session, + engine. `tip` is the only place the raw address appears.
export function rowLabel(t, { threads = new Map(), orchs = new Set(), name = "" } = {}) {
  const engine = agentOf(t.agent) || "?", where = t.cwd ? t.address + " · " + t.cwd : t.address;
  let label, role, thread = "";
  if (orchs.has(t.address)) [label, role] = ["Lead", "Lead"];
  else if (t.thread) {
    const title = threads.get(t.thread)?.title;
    [label, role] = [title || t.thread, "Worker"];
    if (title && title !== t.thread) thread = t.thread;
  } else if (SHELLS.has(t.agent)) [label, role] = ["Shell", "Shell"];
  else [label, role] = [t.name && t.name !== t.address ? t.name : "会话", "Session"];
  const roleName = { Lead: "Lead", Worker: "worker", Shell: "Shell", Session: "会话" }[role] ?? role;
  const meta = [label === roleName ? "" : roleName, engine, thread].filter(Boolean).join(" · ");
  return { label, meta, engine, role, tip: (name ? label + " " + name + " · " + engine : label) + " · " + where };
}
