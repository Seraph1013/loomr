import { tr } from "../../core/i18n.js";
import { isPending, terminalState } from "../../core/view.js";
import { orchAgent, repeatTags } from "./orch.js";

export const SHELLS = new Set(["zsh", "bash", "sh", "fish", "nu", "pwsh", "tmux"]);
const AGENT = { "claude-code": "claude", antigravity: "agy" };
export const isShell = (t) => !t.thread && SHELLS.has(t.agent);
export const agentOf = (a) => AGENT[a] ?? a;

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

export function spacesOf(terms, list = []) {
  const out = new Map(), at = (repo) => out.get(repo) ?? out.set(repo, { repo, workspace: null, orchs: [], sessions: [], away: [] }).get(repo);
  const leads = new Map(), names = new Map(list.filter((o) => o.custom_name).map((o) => [o.terminal, o.custom_name]));
  for (const o of leadsOf(list, terms)) {
    if (!o.orch || leads.has(o.terminal)) continue;
    const lead = { id: o.terminal, repo: o.repo, t: { address: o.terminal, agent: o.agent, status: o.status, cwd: o.cwd, workspace: o.workspace ?? null }, workers: [], ...(o.custom_name ? { name: o.custom_name } : {}) };
    leads.set(o.terminal, lead); at(o.repo).orchs.push(lead);
  }
  const live = new Set(terms.filter((t) => (t.state ?? "live") === "live").map((t) => t.address));
  const rehomed = terms.map((t) => {
    if (leads.has(t.address)) return { ...t, parent: null };
    const heir = t.thread && t.parent && live.has(t.address) && !live.has(t.parent) && out.get(t.repo)?.orchs[0];
    return heir ? { ...t, parent: heir.id } : t;
  });
  let home = null;
  for (const { t, depth } of treeOf(rehomed)) {
    const lead = depth ? null : leads.get(t.address);
    if (lead) { lead.t = t; home = { repo: lead.repo, rows: lead.workers }; continue; }
    if (!depth) home = { repo: t.repo, rows: at(t.repo).sessions };
    home.rows.push({ t: !depth && names.has(t.address) ? { ...t, name: names.get(t.address) } : t, depth });
    if (t.repo !== home.repo) at(t.repo).away.push({ t, repo: home.repo });
  }
  for (const s of out.values()) {
    const { orchs } = s;
    s.workspace = [...orchs.map((o) => o.t), ...s.sessions.map((x) => x.t)].map((t) => t.workspace).find(Boolean) ?? null;
    const tags = repeatTags(orchs.map((o) => ({ terminal: o.id, label: o.name ?? orchAgent(o.t.agent) })), (o) => o.label);
    for (const o of orchs) if (tags[o.id]) o.tag = tags[o.id];
  }
  return out;
}

export const orchOnly = (spaces) => new Map([...spaces].filter(([, s]) => s.orchs.length).map(([repo, s]) => [repo, { ...s, sessions: [], away: [] }]));

export const sideRepos = (spaces, scoped = "") => [...new Set([...spaces.keys(), scoped].filter(Boolean))].sort();
export const closedWorkspaces = (list = []) => list.filter((w) => !w.active && w.dir);

export const isLive = (s) => Boolean(s && (s.orchs.length || s.sessions.some((x) => !isShell(x.t))));
export const spaceOpen = (picks, repo, space) => picks.get(repo) ?? isLive(space);
export function pickSpace(picks, repo, open, space) {
  const out = new Map(picks);
  if (open === isLive(space)) out.delete(repo); else out.set(repo, open);
  return out;
}

export const needKey = (t, byId) => {
  const th = byId.get(t.thread);
  return terminalState(t, th).tone !== "blocked" ? null : th && isPending(th) ? t.thread : t.address;
};
export function needsOf(spaces, byId) {
  const out = new Map(), add = (repo, key) => key && (out.get(repo) ?? out.set(repo, new Set()).get(repo)).add(key);
  for (const th of byId.values()) if (isPending(th)) add(th.repo, th.thread);
  for (const s of spaces.values()) for (const t of [...s.orchs.flatMap((o) => [o.t, ...o.workers.map((x) => x.t)]), ...s.sessions.map((x) => x.t)]) add(s.repo, needKey(t, byId));
  return out;
}
export function countNeeds(needs, shown = []) {
  const seen = new Set([...shown].flatMap((r) => [...(needs.get(r) ?? [])]));
  return new Set([...needs.values()].flatMap((keys) => [...keys]).filter((k) => !seen.has(k))).size;
}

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

export const currentRow = ({ focus, repo, orchPicked, orchRow }) => focus || (!repo && !orchPicked ? "*" : orchRow);

export const SIDE_KEY = "loomr.side";
export const readSide = (store) => ({ open: true, closed: false })[store.getItem(SIDE_KEY)] ?? null;
export const writeSide = (store, open) => store.setItem(SIDE_KEY, open ? "open" : "closed");

export const LEAD_MODE_KEY = "loomr.leadMode", OLD_MODE_KEY = "loomr.orchMode";
export const readOrchMode = (store) => (store.getItem(LEAD_MODE_KEY) ?? store.getItem(OLD_MODE_KEY)) === "on";
export const writeOrchMode = (store, on) => store.setItem(LEAD_MODE_KEY, on ? "on" : "off");

export function rowLabel(t, { threads = new Map(), orchs = new Set(), name = "" } = {}) {
  const engine = agentOf(t.agent) || "?", where = t.cwd ? t.address + " · " + t.cwd : t.address;
  let label, role, thread = "";
  if (orchs.has(t.address)) [label, role] = [tr("Lead"), tr("Lead")];
  else if (t.thread) {
    const title = threads.get(t.thread)?.title;
    [label, role] = [title || t.thread, tr("Worker")];
    if (title && title !== t.thread) thread = t.thread;
  } else if (SHELLS.has(t.agent)) [label, role] = [tr("Shell"), tr("Shell")];
  else [label, role] = [t.name && t.name !== t.address ? t.name : tr("Session"), tr("Session")];
  const meta = [label === role ? "" : role, engine, thread].filter(Boolean).join(" · ");
  return { label, meta, engine, role, tip: (name ? label + " " + name + " · " + engine : label) + " · " + where };
}
