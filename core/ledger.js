import { pinArtifacts, clip, oneLine } from "./view.js";

export const RETIRE_KINDS = ["withdraw", "supersede"];
const RETIRE_SET = new Set(RETIRE_KINDS);
const UNBLOCK_SET = new Set(["reply", "decision", "dispatch", "withdraw", "supersede"]);
const REFUSAL = /^(?:no|nope|nah|not|never|deny|denied|declined?|reject(?:ed)?|refused?|cancel(?:l?ed)?|abort(?:ed)?|stop|hold|wait|later|don'?t|do\s+not)\b/i;
export const refusesApproval = (body) => REFUSAL.test(String(body ?? "").replace(/^[\s"'`*_>(\[-]+/, ""));
const LINK = /https?:\/\/[^\s"'<>()[\]{}\uff0c\u3002\u3001\uff1b\uff01\uff1f]+/i;
export const FOLD_VERSION = "4";

export const shortHead = (h) => (h ?? "").slice(0, 7);
export const sameHead = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a)) && Math.min(a.length, b.length) >= 7;
export const askedHead = (blockedKind, thread) => (blockedKind === "awaiting_approval" ? thread?.evidence_head ?? null : null);
export const OBSERVE_BREAKER = 2, SETPOINT_CHARS = 500, OBSERVE_WINDOW = [60, 86400];
export const isSetpoint = (v) => typeof v === "string" && v.trim().length > 0 && v.length <= SETPOINT_CHARS;
export const isObserveWindow = (v) => Number.isInteger(v) && v >= OBSERVE_WINDOW[0] && v <= OBSERVE_WINDOW[1];
export const awaitsObservation = (t) => Boolean(t?.observing || (t?.verified && t.setpoint && !sameHead(t.observed_ok_head, t.evidence_head)));
export const drifted = (t) => Boolean(t?.evidence_head && t.observe_drift_heads?.includes(shortHead(t.evidence_head)));
export const observeBlocked = (t) => t.blocked_kind === "observe_breaker" || t.blocked_kind === "observe_timeout";
export function expansions(short, known) {
  const longer = [...new Set(known)].filter((h) => h && h.length > short.length && h.startsWith(short)).sort((a, b) => b.length - a.length);
  return longer.filter((h, i) => !longer.slice(0, i).some((x) => x.startsWith(h)));
}

export function artifactOf(e) {
  const ev = e.evidence;
  if (!ev || !e.thread) return null;
  let url = ev.url;
  if (url === undefined) {
    const hit = (ev.summary?.includes("http") && ev.summary.match(LINK)) || (ev.cmd?.includes("http") && ev.cmd.match(LINK));
    url = hit?.[0]?.replace(/[.,;:!?]+$/, "");
  }
  return url ? { url, label: clip(oneLine(ev.summary).replace(url, "") || e.body, 80), thread: e.thread, ts: e.ts, explicit: "url" in ev } : null;
}

export const terminalRuntime = (id) => (id.startsWith("block:") ? "rex" : "hc");

const blankThread = (thread, e) => ({
  thread, status: "OPEN", repo: e.repo, title: null, parent_thread: null, needs: [], needs_open: [], children: [], tier: null,
  author: e.author, created: e.ts, updated: e.ts, events: 0, terminal: null, runtime: null, worker: null, worktree: null, unconfined: false, dispatcher_terminal: null,
  blocked_kind: null, blocked_reason: null, blocked_options: null, blocked_at: null, blocked_event_id: null, blocked_head: null, blocked_role: null, approval: null, approval_asked: false, dispatched_at: null, delivered_at: null, terminal_status: null, evidence_head: null, verified: false, verify: null, retired: null, needs_retired: {}, artifacts: [], dead_ends: [], owns: null, changed_files: [],
  setpoint: null, observe_window_s: null, verified_at: null, observed_ok_head: null, observe_drift_heads: [], observing: false,
  blocked_seq: 0, evidence_seq: 0, last_seq: 0,
});

const closesQuestion = (t, e) => t.blocked_kind !== "awaiting_approval" || RETIRE_SET.has(e.kind) || ((e.kind === "reply" || e.kind === "decision") && e.role === "human");
const approves = (t, e) => e.kind === "reply" && e.role === "human" && t.blocked_kind === "awaiting_approval" && Boolean(t.blocked_event_id) && e.approval_of === t.blocked_event_id
  && (e.approved_head ?? null) === t.blocked_head && !refusesApproval(e.body);
const unblock = (t) => Object.assign(t, { blocked_kind: null, blocked_reason: null, blocked_options: null, blocked_event_id: null, blocked_head: null, blocked_role: null });
const pinDeadEnd = (t, e, text) => { if (text && !t.dead_ends.some((d) => d.text === text)) t.dead_ends = [...t.dead_ends, { id: e.id, ts: e.ts, author: e.author, text }]; };

function foldObserve(t, e, seq) {
  if (!sameHead(e.head, t.evidence_head)) return;
  if (e.kind === "observe_ok") {
    if (drifted(t)) return;
    t.observed_ok_head = e.head;
    if (t.blocked_kind === "observe_timeout") unblock(t);
    return;
  }
  if (drifted(t)) return;
  t.observe_drift_heads = [...t.observe_drift_heads, shortHead(e.head)];
  t.observed_ok_head = null;
  pinDeadEnd(t, e, e.dead_end || e.summary);
  if (t.observe_drift_heads.length >= OBSERVE_BREAKER) {
    Object.assign(t, { blocked_kind: "observe_breaker", blocked_reason: e.body || e.summary, blocked_options: null, blocked_at: e.ts, blocked_event_id: e.id, blocked_head: e.head, blocked_role: null, approval: null, blocked_seq: seq });
  } else if (t.blocked_kind === "observe_timeout") unblock(t);
}

export function foldEvent(store, e, seq) {
  if (e.kind === "verify") {
    const { head, exit, cmd } = e.evidence;
    store.addVerify(e.repo, { seq, verify: { id: e.id, thread: e.thread ?? null, ts: e.ts, head, exit, cmd } });
    if (isSetpoint(e.setpoint)) for (const t of store.headed(e.repo, shortHead(head))) if ((!e.thread || e.thread === t.thread) && sameHead(t.evidence_head, head) && t.setpoint === null) store.put({ ...t, setpoint: e.setpoint });
    return;
  }
  if (!e.thread) return;
  const t = store.raw(e.thread) ?? blankThread(e.thread, e), k = e.kind;
  t.events++; t.last_seq = seq; if (e.ts > t.updated) t.updated = e.ts;
  if (k === "intent") { t.title = e.title; t.repo = e.repo; t.parent_thread = e.parent_thread; t.needs = e.needs; t.tier = e.tier ?? null; t.owns = e.owns ?? null; t.setpoint = isSetpoint(e.setpoint) ? e.setpoint : null; t.observe_window_s = isObserveWindow(e.observe_window_s) ? e.observe_window_s : null; t.author = e.author; t.created = e.ts; }
  else if (k === "dispatch") {
    const a = e.assignee;
    t.worker = a.worker; t.terminal = a.terminal; t.dispatched_at = e.ts; t.runtime = a.terminal ? a.runtime ?? terminalRuntime(a.terminal) : null;
    if (a.worktree !== undefined) t.worktree = a.worktree;
    t.unconfined = a.unconfined === true;
    if (e.terminal != null) t.dispatcher_terminal = e.terminal;
    if (e.attempt) store.putSeat(e.thread, e.attempt, { worker: t.worker, terminal: t.terminal, runtime: t.runtime, worktree: a.worktree ?? null });
  } else if (k === "proof") { Object.assign(t, store.seat(e.thread, e.attempt)); if (Array.isArray(e.proof.changedFiles)) t.changed_files = [...new Set([...t.changed_files, ...e.proof.changedFiles])]; }
  else if (k === "observe_ok" || k === "observe_drift") foldObserve(t, e, seq);
  else if (k === "reparent") t.parent_thread = e.parent_thread;
  else if (RETIRE_SET.has(k)) t.retired = { event: e.id, ts: e.ts, successor: e.successor };
  if (e.role !== "system") {
    if (k === "blocked") {
      Object.assign(t, { blocked_kind: e.blocked_kind, blocked_reason: e.body, blocked_options: e.options, blocked_at: e.ts, blocked_event_id: e.id, blocked_head: e.blocked_head ?? null, blocked_role: e.role ?? null, approval: null, blocked_seq: seq });
      if (e.blocked_kind === "awaiting_approval") t.approval_asked = true;
    } else if (UNBLOCK_SET.has(k) && closesQuestion(t, e)) {
      if (approves(t, e)) t.approval = { event_id: t.blocked_event_id, head: t.blocked_head, reply_id: e.id, ts: e.ts, author: e.author };
      unblock(t);
    }
    if (k === "evidence" && e.role === "worker") t.delivered_at = e.ts;
    else if (k === "dispatch" || (k === "reply" && e.role === "human")) t.delivered_at = null;
  }
  for (const text of e.dead_ends ?? []) pinDeadEnd(t, e, text);
  if (e.evidence) {
    if (e.evidence.head && e.repo === t.repo) { t.evidence_head = e.evidence.head; t.evidence_seq = seq; }
    const pin = artifactOf(e); if (pin) t.artifacts = pinArtifacts([pin, ...t.artifacts]);
  }
  store.put(t);
}

export function projector(store) {
  const bases = new Map(), last = new Map(), seen = new Set();
  const lastVerify = (repo) => { if (!last.has(repo)) last.set(repo, store.lastVerify(repo) ?? null); return last.get(repo); };
  const hitOf = (t) => {
    const head = t.evidence_head, short = shortHead(head);
    if (short.length < 7) return null;
    let known;
    const only = (h) => expansions(h.length < head.length ? h : head, (known ??= store.heads(t.repo, short))).length === 1;
    return store.verifies(t.repo, t.thread, short).find(({ verify: v }) => v.head === head || (sameHead(v.head, head) && only(v.head))) ?? null;
  };
  const baseOf = ({ blocked_seq, evidence_seq, last_seq: _, ...raw }) => {
    const t = { ...raw, children: [], needs_open: [], needs_retired: {}, verify: null, verified: false, verified_at: null, observing: false, shell: false };
    const latest = lastVerify(t.repo);
    if (latest) {
      const hit = hitOf(t);
      t.verify = (hit ?? latest).verify;
      t.verified = Boolean(hit && hit.verify.exit === 0 && hit.seq > evidence_seq) && !drifted(t);
      if (t.verified) t.verified_at = hit.verify.ts;
      if (t.verified && t.blocked_kind && t.blocked_kind !== "observe_breaker" && hit.seq > blocked_seq) unblock(t);
    }
    for (const kid of store.children(t.thread)) { t.children.push(kid.thread); if (!kid.retired) t.shell = true; }
    return t;
  };
  const settle = (id) => {
    let t = bases.get(id);
    if (!t) { const raw = store.raw(id); if (!raw) return null; bases.set(id, (t = baseOf(raw))); }
    if (t.verified || seen.has(id)) return t;
    seen.add(id);
    if (t.retired || t.blocked_kind || t.worker || t.evidence_head || !t.shell) return t;
    let at = null;
    for (const kid of t.children) {
      const c = settle(kid);
      if (c.retired) continue;
      if (!c.verified || awaitsObservation(c)) return t;
      if (at === null || c.verified_at > at) at = c.verified_at;
    }
    t.verified = true; t.verified_at = at;
    return t;
  };
  return (id) => {
    const t = settle(id);
    if (!t) return null;
    t.observing = !t.retired && !t.blocked_kind && awaitsObservation(t);
    t.status = threadStatus(t, NOBODY);
    t.needs_open = []; t.needs_retired = {};
    for (const k of t.needs) { const x = settle(k); if (!x?.verified || awaitsObservation(x)) t.needs_open.push(k); if (x?.retired) t.needs_retired[k] = x.retired.successor; }
    return t;
  };
}

const outward = (t) => t && JSON.stringify([t.parent_thread, t.retired, t.verified, t.verified_at, awaitsObservation(t)]);

export function advance(store, entries) {
  const folded = new Set(), checked = new Set(), changes = [];
  const session = { ...store, put(t) { folded.add(t.thread); store.put(t); }, addVerify(repo, entry) { checked.add(repo); store.addVerify(repo, entry); } };
  for (const { event, seq } of entries) foldEvent(session, event, seq);
  const project = projector(store), queue = new Set(folded);
  for (const repo of checked) for (const id of store.inRepo(repo)) queue.add(id);
  for (const id of folded) {
    const was = store.snapshot(id), now = store.raw(id);
    if (was?.repo === now.repo && was?.evidence_head === now.evidence_head) continue;
    for (const x of [was, now]) if (x?.evidence_head) for (const peer of store.headed(x.repo, shortHead(x.evidence_head))) queue.add(peer.thread);
  }
  for (const id of queue) {
    const before = store.snapshot(id) ?? null, after = project(id);
    if (!after) continue;
    changes.push({ thread: id, before, after });
    if (outward(before) === outward(after)) continue;
    for (const parent of [before?.parent_thread, after.parent_thread]) if (parent) queue.add(parent);
    for (const needer of store.needing(id)) queue.add(needer);
  }
  for (const { after } of changes) store.putSnapshot(after, store.raw(after.thread).last_seq);
  return changes;
}

export function memoryStore() {
  const raws = new Map(), seats = new Map(), snapshots = new Map(), checks = [], lanes = new Map(), latest = new Map();
  const none = [], lane = (repo, short) => repo + "\0" + short;
  let kids = null;
  const all = (pick) => [...raws.values()].filter(pick);
  return {
    raws, seats, checks, snapshots,
    raw: (id) => raws.get(id),
    put(t) { raws.set(t.thread, t); kids = null; },
    seat: (thread, attempt) => seats.get(thread)?.get(attempt),
    putSeat(thread, attempt, seat) { if (!seats.has(thread)) seats.set(thread, new Map()); seats.get(thread).set(attempt, seat); },
    addVerify(repo, entry) {
      const key = lane(repo, shortHead(entry.verify.head));
      checks.push({ repo, ...entry }); latest.set(repo, entry);
      if (!lanes.has(key)) lanes.set(key, []);
      lanes.get(key).unshift(entry);
    },
    lastVerify: (repo) => latest.get(repo),
    verifies: (repo, thread, short) => (lanes.get(lane(repo, short)) ?? none).filter(({ verify: v }) => !v.thread || v.thread === thread),
    heads: (repo, short) => [...all((t) => t.repo === repo && shortHead(t.evidence_head) === short).map((t) => t.evidence_head), ...(lanes.get(lane(repo, short)) ?? none).map((x) => x.verify.head)],
    headed: (repo, short) => all((t) => t.repo === repo && shortHead(t.evidence_head) === short),
    inRepo: (repo) => all((t) => t.repo === repo).map((t) => t.thread),
    children(id) {
      if (!kids) { kids = new Map(); for (const t of raws.values()) if (t.parent_thread) { if (!kids.has(t.parent_thread)) kids.set(t.parent_thread, []); kids.get(t.parent_thread).push(t); } }
      return kids.get(id) ?? none;
    },
    needing: (id) => all((t) => t.needs.includes(id)).map((t) => t.thread),
    snapshot: (id) => snapshots.get(id),
    putSnapshot(t) { snapshots.set(t.thread, t); },
  };
}

export function foldLedger(entries) {
  const store = memoryStore();
  for (const { event, seq } of entries) foldEvent(store, event, seq);
  const project = projector(store);
  for (const id of store.raws.keys()) store.putSnapshot(project(id));
  return store;
}
export const foldThreads = (events) => [...foldLedger(events.map((event, i) => ({ event, seq: i + 1 }))).snapshots.values()];

const NOBODY = new Set();
export function threadStatus(t, live) {
  if (t.retired) return t.retired.successor ? "SUPERSEDED:" + t.retired.successor : "WITHDRAWN";
  if (t.blocked_kind) return "BLOCKED:" + t.blocked_kind;
  if (t.terminal && live.has(t.terminal)) return "LIVE:" + t.terminal;
  if (t.observing) return "OBSERVING:" + (t.evidence_head ? shortHead(t.evidence_head) : "children");
  if (t.verified) return "VERIFIED:" + (t.evidence_head ? shortHead(t.verify.head) : "children");
  return (t.evidence_head && t.verify) || t.terminal ? "STALE" : "OPEN";
}

export function withStatus(snapshots, live = []) {
  const set = live instanceof Set || live instanceof Map ? live : new Set(live);
  for (const t of snapshots) { t.status = threadStatus(t, set); t.terminal_status = set instanceof Map && t.terminal ? set.get(t.terminal) ?? null : null; }
  return snapshots;
}
export const reduceThreads = (events, live = []) => withStatus(foldThreads(events), live);
