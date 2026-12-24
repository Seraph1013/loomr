import { test, expect } from "bun:test";
import * as DB from "../cli/db.js";
import * as L from "../cli/ledger.js";
import * as RC from "../core/reconciler.js";
import * as K from "../core/ledger.js";
import * as NQ from "../cli/notify-queue.js";
import * as RT from "../core/ratchet.js";
import { memoryStore } from "./store-fixture.js";

const num = (k, d) => { const v = process.env[k]; if (v === undefined || v === "") return d; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(k + " must be a number, got " + v); return n; };
const ROUNDS = num("LOOMR_DST_ROUNDS", 2000), STEPS_N = num("LOOMR_DST_STEPS", 60), SEED0 = num("LOOMR_DST_SEED", 1), PCRASH = num("LOOMR_DST_PCRASH", 0.06), REPLAY = Math.min(50, ROUNDS);
const BUDGET_MS = ROUNDS * STEPS_N <= 2000 * 60 ? 60_000 : 3_600_000;
const ALIVE = new Set(["running", "candidate", "proven", "delivered"]), BOUNCE_GATES = new Set(["policy", "owns", "goodhart", "manifold", "check", "rebase"]);
const LEAD = L.LEAD_ROLE, REPOS = ["alpha", "beta"], WIP = 2, MAX_GOALS = 6;
const CONFIG = { l0: [{ agent: "claude", model: "m1", effort: null }], l1: [{ agent: "claude", model: "m1", effort: null }, { agent: "agy", model: null, effort: null }] };
const CONTRACT = { alpha: { deliver: "deliver", probe: null }, beta: { deliver: "deliver", probe: "probe" } };
const OPTIONS = ["Approve", "Not now"].map((label) => ({ label, recommended: false }));
const RERUN = (seed) => "LOOMR_DST_SEED=" + seed + " LOOMR_DST_ROUNDS=1 LOOMR_DST_STEPS=" + STEPS_N + " LOOMR_DST_PCRASH=" + PCRASH + " bun test tests/dst.test.js";

const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const deepFreeze = (o) => { if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, "0"); };
class Crash extends Error {}
class Moved extends Error {}
const bump = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };

function newWorld(seed, pcrash = PCRASH) {
  const rnd = mulberry32(seed);
  const w = { seed, rnd, pcrash, now: Date.UTC(2026, 0, 1), n: 0, events: [], terms: new Map(), termSeq: 0, goalSeq: 0, arms: new Map(), faults: 0, steps: 0, plans: 0, viol: [],
    main: Object.fromEntries(REPOS.map((r) => [r, r + "@0"])), mainSeq: 0, base: new Map(), merged: new Set(), judged: [], passedOn: new Set(), clones: 0,
    stat: { plan: {}, wd: {}, fault: {}, ship: {}, crashes: 0, refusals: 0 } };
  w.pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  w.chance = (p) => rnd() < p;
  w.fault = (kind) => { w.faults++; bump(w.stat.fault, kind); };
  w.sha = () => { let s = ""; for (let i = 0; i < 5; i++) s += Math.floor(rnd() * 0x100000000).toString(16).padStart(8, "0"); return s; };
  return w;
}
const viol = (w, kind, detail = "") => { w.viol.push({ kind, at: w.events.length, detail }); };
function appendAll(w, inputs) {
  const out = inputs.map((input) => { w.now += 1000 + Math.floor(w.rnd() * 4000); return deepFreeze(L.makeEvent({ id: "e" + String(++w.n).padStart(4, "0"), ...input }, w.now)); });
  w.events = w.events.concat(out);
  return out;
}
const append = (w, input) => appendAll(w, [input])[0];
const VIEW = new WeakMap();
const view = (w) => { let v = VIEW.get(w.events); if (!v) VIEW.set(w.events, (v = { threads: K.foldThreads(w.events), autoState: RC.foldAutoState(w.events) })); return v; };
const newTerm = (w) => { const id = "w" + (++w.termSeq); w.terms.set(id, { status: "working", turn: 0 }); return id; };
const arm = (w, thread, terminal, eventId) => w.arms.set(terminal, { thread, terminal, eventId, headAtSend: null, turnAtSend: w.terms.get(terminal)?.turn ?? 0, sentAt: w.now, kicks: 0, kickAttempts: 0, quiet: 0 });

function leadNewGoal(w) {
  if (w.goalSeq >= MAX_GOALS) return false;
  const repo = w.pick(REPOS), r = w.rnd(), tier = r < 0.55 ? "L0" : r < 0.85 ? "L1" : "L2", id = "t" + (++w.goalSeq);
  const earlier = [...view(w).autoState.threads.values()].filter((g) => g.repo === repo).map((g) => g.thread);
  append(w, { thread: id, repo, author: "lead", role: LEAD, kind: "intent", title: "goal " + id, body: "do " + id, tier, owns: ["src/" + id + "/**"], needs: earlier.length && w.chance(0.2) ? [w.pick(earlier)] : [] });
  return true;
}
function workerAct(w) {
  const v = view(w), seats = [];
  for (const g of v.autoState.threads.values()) for (const a of g.attempts) if (a.terminal && w.terms.has(a.terminal) && (a.status === "running" || a.status === "candidate" || a.status === "proven")) seats.push([g, a]);
  if (!seats.length) return false;
  const [g, a] = w.pick(seats), term = w.terms.get(a.terminal), r = w.rnd();
  const base = { thread: g.thread, repo: g.repo, author: a.worker ?? "worker", role: "worker", terminal: a.terminal };
  if (r < 0.2) append(w, { ...base, kind: "progress", body: "working" });
  else if (r < 0.6) { const head = w.sha(); w.base.set(head, w.main[g.repo]); append(w, { ...base, kind: "evidence", body: "done", evidence: { cmd: "check", exit: 0, head, summary: "ok" }, ...(w.chance(0.5) ? { attempt: a.id } : {}) }); term.status = "done"; term.turn++; }
  else if (r < 0.7) append(w, { ...base, kind: "evidence", body: "red", evidence: { cmd: "check", exit: 1, head: w.sha(), summary: "red" } });
  else if (r < 0.76) {
    const approval = w.chance(0.5);
    append(w, { ...base, kind: "blocked", blocked_kind: approval ? "awaiting_approval" : "needs_input", ...(approval && a.evidence?.head ? { blocked_head: a.evidence.head } : {}), body: approval ? "may this head ship?" : "which way?" });
  }
  else if (r < 0.9) { term.status = w.pick(["done", "idle"]); term.turn++; w.fault("silent_worker"); }
  else term.status = "working";
  return true;
}
function humanAct(w) {
  const v = view(w), blocked = v.threads.filter((t) => t.blocked_kind && !t.retired), goals = [...v.autoState.threads.values()], held = goals.filter((g) => g.held), r = w.rnd();
  const open = REPOS.filter((repo) => (v.autoState.repos.get(repo)?.consecFailures ?? 0) >= RC.BREAKER || v.autoState.repos.get(repo)?.paused);
  if (blocked.length && r < 0.55) {
    const t = w.pick(blocked), base = { thread: t.thread, repo: t.repo, author: "human", role: "human", kind: "reply" };
    if (t.blocked_kind === "needs_input") append(w, { ...base, body: "go left" });
    else {
      const q = w.rnd(), head = t.blocked_head ? { approved_head: t.blocked_head } : {};
      if (q < 0.7) append(w, { ...base, body: "Approve", approval_of: t.blocked_event_id, ...head });
      else if (q < 0.9) append(w, { ...base, body: "Not now", approval_of: t.blocked_event_id, ...head });
      else { append(w, { ...base, body: "Approve", approval_of: "e0000" }); w.fault("answer_to_another_question"); }
    }
    return true;
  }
  if (held.length && r < 0.8) { const g = w.pick(held); append(w, { thread: g.thread, repo: g.repo, author: "human", role: "human", kind: "auto_resume", body: "resume" }); return true; }
  if (open.length && r < 0.9) { append(w, { thread: null, repo: w.pick(open), author: "human", role: "human", kind: "auto_unpause" }); return true; }
  const l2 = goals.filter((g) => g.tier === "L2" && g.attempts.some((a) => a.status === "candidate"));
  if (l2.length && r < 0.96) { const g = w.pick(l2), a = g.attempts.find((x) => x.status === "candidate"); append(w, { thread: null, repo: g.repo, author: "human", role: "human", kind: "verify", evidence: { cmd: "check", exit: 0, head: a.evidence.head, summary: "by hand" } }); return true; }
  if (r > 0.98) { append(w, { thread: null, repo: w.pick(REPOS), author: "human", role: "human", kind: "auto_pause", body: "maintenance" }); return true; }
  return false;
}
function gate(w, thread) {
  if (!RT.reworkRoundsOf(w.events, thread).tripped) return {};
  w.stat.refusals++;
  return w.chance(0.4) ? { rethink: "root cause is the boundary; new approach: split the module" } : null;
}
function leadAct(w) {
  const v = view(w), r = w.rnd();
  if (r < 0.35) return leadNewGoal(w);
  if (r < 0.6) {
    const ready = [...v.autoState.threads.values()].filter((g) => { const t = v.threads.find((x) => x.thread === g.thread); return g.tier === "L2" && g.parked && !t.blocked_kind && !t.retired && t.approval; });
    if (!ready.length) return false;
    const g = w.pick(ready), ok = gate(w, g.thread);
    if (!ok) return true;
    const term = w.chance(0.9) ? newTerm(w) : null;
    const ev = append(w, { thread: g.thread, repo: g.repo, author: "lead", role: LEAD, kind: "dispatch", body: "go", assignee: { worker: "claude", terminal: term, ...(term ? { runtime: "hc" } : {}) }, ...ok });
    if (term) arm(w, g.thread, term, ev.id);
    return true;
  }
  if (r < 0.92) {
    const cands = v.threads.filter((t) => t.delivered_at && !t.retired && !t.blocked_kind && t.terminal);
    if (!cands.length) return false;
    const rounds = (x) => RT.reworkRoundsOf(w.events, x.thread).rounds;
    const t = w.chance(0.7) ? cands.reduce((a, b) => (rounds(b) > rounds(a) ? b : a)) : w.pick(cands), ok = gate(w, t.thread);
    if (!ok) return true;
    const ev = append(w, { thread: t.thread, repo: t.repo, author: "lead", role: LEAD, kind: "reply", body: "rework: tighten it", ...ok });
    if (w.terms.has(t.terminal)) arm(w, t.thread, t.terminal, ev.id);
    return true;
  }
  if (r > 0.975) {
    const open = v.threads.filter((t) => !t.retired);
    if (!open.length) return false;
    const t = w.pick(open);
    append(w, { thread: t.thread, repo: t.repo, author: "lead", role: LEAD, kind: "withdraw", body: "no longer needed" });
    if (v.threads.some((x) => !x.retired && (x.needs ?? []).includes(t.thread))) w.fault("withdrawn_need");
    return true;
  }
  return false;
}
function watchdogTick(w) {
  if (!w.arms.size) return false;
  w.now += 2000;
  const v = view(w);
  for (const [key, a] of [...w.arms]) {
    const t = v.threads.find((x) => x.thread === a.thread);
    if (!t || t.retired || t.terminal !== a.terminal) { w.arms.delete(key); bump(w.stat.wd, "disarmed_moved"); continue; }
    const at = w.events.findIndex((e) => e.id === a.eventId), hasNewEvent = at >= 0 && w.events.slice(at + 1).some((e) => e.thread === a.thread && e.role === "worker");
    const term = w.terms.get(a.terminal) ?? null, verdict = NQ.evaluateWatchdog(a, { term, hasNewEvent, headNow: null, now: w.now });
    bump(w.stat.wd, verdict);
    const quietNow = term && (term.status === "done" || term.status === "idle") && w.now - a.sentAt >= NQ.WATCHDOG_GRACE_MS;
    if (verdict === "HEALTHY_DISARM" || verdict === "ESCALATE") w.arms.delete(key);
    else if (verdict === "WAIT") w.arms.set(key, { ...a, quiet: quietNow ? a.quiet + 1 : 0 });
    else if (verdict === "KICK_ONCE") {
      const ok = w.chance(0.8);
      if (!ok) w.fault("kick_failed");
      w.arms.set(key, ok ? { ...a, kicks: 1, turnAtSend: term.turn, sentAt: w.now, quiet: 0 } : { ...a, kickAttempts: a.kickAttempts + 1, quiet: a.quiet + 1 });
      if (ok && w.chance(0.5)) term.status = "working";
    } else viol(w, "watchdog_verdict_outside_table", String(verdict));
    const b = w.arms.get(key);
    if (b && (b.kicks > 1 || b.kickAttempts > NQ.KICK_TRIES)) viol(w, "watchdog_kick_bound", JSON.stringify(b));
    if (b && b.quiet > NQ.KICK_TRIES + 3) viol(w, "watchdog_quiet_arm_never_resolves", JSON.stringify(b));
  }
  return true;
}

const hold = (c, reason) => { c.write({ kind: "auto_hold", body: reason }); return { held: reason }; };
const settle = (c) => { const goal = view(c.w).autoState.threads.get(c.t.thread), left = goal.attempts.filter((a) => ALIVE.has(a.status)); return left.length || goal.held ? { alive: left.length } : hold(c, "every attempt failed"); };
const failAttempt = (c, { gate, reason }) => { c.write({ kind: "attempt_fail", attempt: c.attempt.id, gate, body: gate + " gate: " + reason }); return { ok: false, gate, ...settle(c) }; };
function bounce(c, v) {
  const { id, terminal } = c.attempt, w = c.w;
  if (!terminal || !w.terms.has(terminal)) return null;
  if (!w.chance(0.9)) { w.fault("send_failed"); return null; }
  c.write({ kind: "attempt_bounce", attempt: id, gate: v.gate, evidence: { cmd: "loomr kernel", exit: 1, head: v.head ?? null, summary: v.gate + " gate refused " + v.branch }, body: v.gate + " gate: " + v.reason });
  w.terms.get(terminal).status = "working";
  return terminal;
}
const reject = (c, v) => { const to = BOUNCE_GATES.has(v.gate) && c.attempt.bounces < 1 ? bounce(c, v) : null; return to ? { ok: false, gate: v.gate, bounced: to } : failAttempt(c, v); };
const threadOf = (c) => view(c.w).threads.find((x) => x.thread === c.t.thread);
const writeProof = (c, proof) => c.write({ kind: "proof", attempt: c.attempt.id, proof, evidence: { cmd: "loomr kernel", exit: 0, head: proof.head, summary: proof.tier + " tier" }, body: "kernel proof for " + proof.branch });
const restoreHead = (c, proof) => { if (!K.sameHead(threadOf(c).evidence_head, proof.head)) writeProof(c, proof); };
function cancelSiblings(c) {
  const out = [];
  for (const a of view(c.w).autoState.threads.get(c.t.thread).attempts.filter((x) => ALIVE.has(x.status) && x.id !== c.attempt.id)) { if (a.terminal) c.w.terms.delete(a.terminal); c.write({ kind: "attempt_cancel", attempt: a.id, body: c.attempt.id + " won" }); out.push(a.id); }
  return out;
}
function confirm(c, proof, cmd) {
  const cancelled = cancelSiblings(c);
  restoreHead(c, proof);
  c.writeAll([...(threadOf(c).verified ? [] : [{ kind: "verify", thread: null, evidence: { cmd, exit: 0, head: proof.head, summary: "auto-shipped " + c.t.thread } }]), { kind: "auto_ship_ok", attempt: c.attempt.id, body: "shipped " + proof.branch }]);
  if (c.attempt.terminal) c.w.terms.delete(c.attempt.terminal);
  return { ok: true, cancelled };
}
const red = (c, reason) => { c.write({ kind: "auto_ship_fail", attempt: c.attempt.id, body: reason }); return { ok: false, ...hold(c, reason) }; };
const moveMain = (w, repo) => { w.main[repo] = repo + "@" + ++w.mainSeq; };
const fresh = (w, head, main) => w.base.get(head) === main;
const pairKind = (w, head, main) => { if (fresh(w, head, main)) return "fresh"; const h = parseInt(fnv(w.seed + ":" + head + ":" + main), 16) % 100; return h < 15 ? "text" : h < 25 ? "semantic" : "clean"; };
const mergeId = (head, main) => "m" + fnv(head + ">" + main) + fnv(main + "<" + head);
const ownBug = (head) => parseInt(fnv("bug:" + head), 16) % 10 === 0;
function integrate(c, rec, use) {
  const w = c.w;
  w.clones++;
  try {
    if (c.faults && w.chance(0.04)) { w.fault("integrate_crash"); w.stat.crashes++; rec.crashed = true; const e = new Crash(); e.integrating = true; throw e; }
    if (rec.kind === "text") { w.fault("text_conflict"); return { conflicts: ["src/" + c.t.thread + "/a.js"] }; }
    if (rec.kind === "semantic") w.fault("semantic_conflict");
    return use(mergeId(rec.head, rec.main));
  } finally { w.clones--; }
}
function judge(c, branch, { atShip = false } = {}) {
  const w = c.w, head = c.attempt.evidence?.head ?? w.sha(), main = w.main[c.repo];
  const rec = { thread: c.t.thread, attempt: c.attempt.id, head, main, kind: pairKind(w, head, main), gate: null, checkRuns: 0, integrated: null, at: w.events.length };
  w.judged.push(rec);
  const no = (gate, more = {}) => { rec.gate = gate; return { ok: false, gate, reason: "refused", branch, head, ...more }; };
  const verdict = (tree) => {
    rec.integrated = tree;
    if (!atShip && w.chance(0.2)) { w.fault("gate_refused"); return no(w.pick(["owns", "policy", "manifold", "git", "decision"])); }
    rec.checkRuns++;
    const flaky = w.chance(0.15);
    if (flaky) w.fault("check_flaky");
    if (rec.kind === "semantic" || ownBug(head) || flaky) return no("check", tree ? { integrated: tree } : {});
    if (tree) w.passedOn.add(tree);
    return { ok: true, proof: { branch, head, tier: c.goal.tier, changedFiles: ["src/" + c.t.thread + "/a.js"], main, integrated: tree } };
  };
  const v = rec.kind === "fresh" ? verdict(null) : integrate(c, rec, verdict);
  return v.conflicts ? no("rebase", { conflicts: v.conflicts }) : v;
}
function merge(c, head) {
  const w = c.w, main = w.main[c.repo], last = w.judged.findLast((r) => r.thread === c.t.thread && r.attempt === c.attempt.id);
  if (!last || last.head !== head || !(last.main === main || fresh(w, head, main))) viol(w, "ship_onto_unjudged_main", c.t.thread + " judged=" + last?.main + " main=" + main);
  if (pairKind(w, head, main) === "semantic") viol(w, "semantic_conflict_reached_main", c.t.thread + " " + head.slice(0, 7) + " onto " + main);
  w.merged.add(head);
  moveMain(w, c.repo);
}
function midLaunch(c) {
  const at = { thread: c.t.thread, repo: c.t.repo, author: "human", role: "human" };
  append(c.w, c.w.pick([{ ...at, thread: null, kind: "auto_pause", body: "maintenance" }, { ...at, kind: "auto_hold", body: "wait" }, { ...at, author: "lead", role: LEAD, kind: "withdraw", body: "no longer needed" }, { ...at, author: "lead", role: LEAD, kind: "progress", body: "a note" }]));
}
const STEPS = {
  reap_dead_attempt(c) {
    if (view(c.w).autoState.threads.get(c.t.thread).attempts.find((a) => a.id === c.attempt.id)?.status !== "running") throw new Moved();
    c.write({ kind: "attempt_fail", attempt: c.attempt.id, body: "terminal " + c.attempt.terminal + " ended without passing evidence" });
    return settle(c);
  },
  hold_exhausted: (c) => settle(c),
  hold: (c, { reason }) => hold(c, reason),
  ship(c, { proof }) {
    const w = c.w;
    if (w.chance(0.03)) { w.fault("git_sync_failed"); return failAttempt(c, { gate: "git", reason: "sync failed" }); }
    if (c.attempt.evidence && !K.sameHead(c.attempt.evidence.head, proof.head)) return { rejudged: true, ...STEPS.verify_proof(c) };
    const merged = w.merged.has(proof.head), proven = proof.main === w.main[c.repo];
    bump(w.stat.ship, merged ? "already_merged" : proven ? "proof_reused" : "judged_again");
    if (!merged && !proven) {
      const v = judge(c, proof.branch, { atShip: true });
      if (!v.ok) return v.gate === "rebase" || v.integrated ? reject(c, v) : failAttempt(c, v);
    }
    restoreHead(c, proof);
    if (w.chance(0.12)) { w.fault("ship_red"); return red(c, "ship of " + proof.branch + " is RED"); }
    if (!w.merged.has(proof.head)) merge(c, proof.head);
    if (!c.contract.probe) return confirm(c, proof, c.contract.deliver);
    c.write({ kind: "auto_delivered", attempt: c.attempt.id, evidence: { cmd: c.contract.deliver, exit: 0, head: proof.head, summary: null }, body: "delivered " + proof.branch });
    return { ok: true, delivered: true };
  },
  probe(c, { proof }) { if (c.w.chance(0.15)) { c.w.fault("probe_red"); return red(c, "probe of " + proof.branch + " is RED"); } return confirm(c, proof, c.contract.probe ?? c.contract.deliver); },
  verify_proof(c) {
    const branch = c.attempt.branch, v = !branch ? { ok: false, gate: "git", reason: "the attempt names no branch" } : judge(c, branch);
    if (!v.ok) return reject(c, v);
    writeProof(c, v.proof);
    return { ok: true, cancelled: cancelSiblings(c) };
  },
  launch(c, { models }) {
    const w = c.w, launched = [], base = c.goal.attempts.length;
    const launchable = (i) => {
      const now = view(w), t = threadOf(c), g = now.autoState.threads.get(c.t.thread);
      return !(t.retired || t.blocked_kind || g.held || now.autoState.repos.get(c.t.repo)?.paused || g.attempts.length !== base + i);
    };
    for (const [i, m] of models.entries()) {
      const id = "a" + (base + 1 + i);
      if (!launchable(i)) { if (launched.length) break; throw new Moved(); }
      if (w.chance(0.1)) { w.fault("launch_failed"); c.write({ kind: "attempt_fail", attempt: id, body: m.agent + " did not start" }); continue; }
      const term = newTerm(w);
      if (c.faults && w.chance(0.04)) midLaunch(c);
      if (!launchable(i)) { w.terms.delete(term); w.fault("moved_mid_launch"); if (launched.length) break; throw new Moved(); }
      c.write({ kind: "dispatch", role: LEAD, attempt: id, branch: "wt/" + c.t.thread + "-" + id, assignee: { worker: m.agent, terminal: term, runtime: "hc" }, body: null });
      launched.push(id);
    }
    return { launched, ...(launched.length ? {} : settle(c)) };
  },
  stale_approval(c, { proof, reason }) {
    const t = threadOf(c);
    if (t.blocked_kind || t.approval?.head === proof.head) throw new Moved();
    c.write({ kind: "blocked", role: LEAD, blocked_kind: "awaiting_approval", blocked_head: proof.head, options: OPTIONS, body: reason });
    return hold(c, reason);
  },
  park_l2(c) {
    const g = view(c.w).autoState.threads.get(c.t.thread);
    if (!(g.tier === "L2" && g.attempts.every((a) => a.retired))) throw new Moved();
    c.write({ kind: "blocked", role: LEAD, blocked_kind: "awaiting_approval", options: OPTIONS, body: "L2 goal, ready to start" });
    return {};
  },
};

function approvalOracle(events, thread) {
  let q = null, approved = null, asked = false;
  for (const e of events) {
    if (e.thread !== thread || e.role === "system") continue;
    if (e.kind === "blocked") { q = { id: e.id, head: e.blocked_head ?? null, approval: e.blocked_kind === "awaiting_approval" }; approved = null; if (q.approval) asked = true; continue; }
    if (!q) continue;
    const retire = e.kind === "withdraw" || e.kind === "supersede", humanAnswer = (e.kind === "reply" || e.kind === "decision") && e.role === "human";
    if (q.approval) { if (retire || humanAnswer) { if (e.kind === "reply" && humanAnswer && e.approval_of === q.id && (e.approved_head ?? null) === q.head && e.body === "Approve") approved = q.head; q = null; } }
    else if (["reply", "decision", "dispatch", "withdraw", "supersede"].includes(e.kind)) q = null;
  }
  return { asked, approved };
}
function reworkOracle(events, thread) {
  let rounds = 0, submitted = false, repo = null, head = null;
  for (const e of events) {
    if (e.kind === "verify") { if ((e.thread ?? thread) === thread && e.evidence?.exit === 0 && repo !== null && e.repo === repo && K.sameHead(e.evidence.head, head)) [rounds, submitted] = [0, false]; continue; }
    if (e.thread !== thread) continue;
    repo ??= e.repo;
    if (e.rethink || (e.role === "human" && (e.kind === "reply" || e.kind === "decision"))) [rounds, submitted] = [0, false];
    else if (e.kind === "evidence" && e.role === "worker") { submitted = true; head = e.evidence?.head || head; }
    else if (submitted && e.author === "lead" && ["reply", "decision", "dispatch"].includes(e.kind)) { rounds++; submitted = false; }
  }
  return rounds;
}
const aliveGoals = (v, repo, movableOnly) => {
  const byId = new Map(v.threads.map((t) => [t.thread, t])), stop = RC.stopReason(repo, v.threads, v.autoState);
  return [...v.autoState.threads.values()].filter((g) => { const t = byId.get(g.thread); return g.repo === repo && g.tier !== "L2" && !t.retired && g.attempts.some((a) => ALIVE.has(a.status)) && (!movableOnly || (!RC.confirmed(t, g) && !g.held && !stop)); }).length;
};
function checkPlan(w, repo, step, v) {
  if (step.action === "launch" && aliveGoals(v, repo, true) >= WIP) viol(w, "launch_over_wip", step.thread);
  if (step.action === "ship") {
    const proofs = w.events.filter((e) => e.kind === "proof" && e.thread === step.thread && e.attempt === step.attempt);
    if (!proofs.length || proofs.at(-1).proof.head !== step.proof.head) viol(w, "ship_without_matching_proof", step.thread);
    const ap = approvalOracle(w.events, step.thread);
    if (ap.asked && ap.approved !== step.proof.head) viol(w, "ship_without_approval_of_this_head", step.thread + " approved=" + ap.approved + " proof=" + step.proof.head);
  }
}
function checkIntegration(w) {
  const judgedBefore = (e, at) => w.judged.findLast((r) => r.thread === e.thread && r.attempt === e.attempt && r.at <= at);
  for (const r of w.judged) {
    if (r.checkRuns > 1) viol(w, "check_run_more_than_once", r.thread + " runs=" + r.checkRuns);
    if (r.gate !== null && r.gate !== "check" && r.checkRuns > 0) viol(w, "gate_" + r.gate + "_checked", r.thread);
    if (r.gate === null && !r.crashed && r.checkRuns === 0) viol(w, "proof_without_a_check", r.thread);
  }
  w.events.forEach((e, at) => {
    if (e.kind === "attempt_bounce" && e.gate === "rebase" && judgedBefore(e, at)?.kind !== "text") viol(w, "rebase_bounce_without_conflict", e.thread + " " + judgedBefore(e, at)?.kind);
    if (e.kind !== "proof") return;
    const p = e.proof;
    if (!fresh(w, p.head, p.main) && (!p.integrated || p.integrated !== mergeId(p.head, p.main) || !w.passedOn.has(p.integrated))) viol(w, "stale_proof_not_checked_on_merge", e.thread + " main=" + p.main + " integrated=" + p.integrated);
    const r = w.judged.findLast((x) => x.thread === e.thread && x.attempt === e.attempt && x.head === p.head && x.main === p.main && x.gate === null && !x.crashed && x.at <= at);
    if (r?.checkRuns !== 1) viol(w, "proof_not_from_one_green_run", e.thread + " runs=" + r?.checkRuns);
  });
}
const STORE = { world: null, held: 0, db: memoryStore() };
function storeOf(w) {
  if (STORE.world === w) return STORE;
  for (const table of ["events", "threads_raw", "threads", "verifies", "seats", "sqlite_sequence"]) STORE.db.run("DELETE FROM " + table);
  return Object.assign(STORE, { world: w, held: 0 });
}
const column = (db, sql) => db.query(sql).values().flat().join("\n"), text = (list) => list.map((x) => JSON.stringify(x)).join("\n");
function aborts(w, db, kind, act) {
  w.fault(kind);
  try { DB.writeTx(db, act); } catch (e) { if (e instanceof Crash || e.code === "SQLITE_CONSTRAINT_UNIQUE") return; throw e; }
  viol(w, kind + "_was_committed");
}
function checkStore(w, threads) {
  const s = storeOf(w), db = s.db, fresh = w.events.slice(s.held);
  if (w.chance(0.03)) { db.run("UPDATE meta SET value = 'older' WHERE key = 'fold_version'"); db.run("UPDATE threads SET snapshot = '{}'"); db.run("DELETE FROM seats"); w.fault("older_fold"); }
  if (fresh.length && w.chance(0.5)) aborts(w, db, "torn_commit", () => { DB.recordEvents(db, fresh.slice(0, 1 + Math.floor(w.rnd() * fresh.length))); throw new Crash(); });
  const cut = w.chance(0.5) ? Math.floor(w.rnd() * fresh.length) : fresh.length;
  for (const batch of [fresh.slice(0, cut), fresh.slice(cut)]) DB.writeTx(db, () => DB.recordEvents(db, batch));
  s.held = w.events.length;
  if (s.held && w.chance(0.1)) aborts(w, db, "duplicate_event", () => DB.recordEvents(db, [w.pick(w.events)]));
  if (column(db, "SELECT payload FROM events ORDER BY seq") !== text(w.events)) viol(w, "store_events_differ_from_the_log");
  if (column(db, "SELECT snapshot FROM threads ORDER BY rowid") !== text(threads)) viol(w, "store_threads_differ_from_the_fold");
}
function checkState(w) {
  checkIntegration(w);
  const v = view(w);
  if (JSON.stringify(v.threads) !== JSON.stringify(K.foldThreads(w.events.slice()))) viol(w, "fold_threads_not_a_function_of_the_log");
  const a1 = RC.foldAutoState(w.events), a2 = RC.foldAutoState(w.events.slice());
  if (JSON.stringify([...a1.threads]) !== JSON.stringify([...a2.threads]) || JSON.stringify([...a1.repos]) !== JSON.stringify([...a2.repos])) viol(w, "fold_auto_not_a_function_of_the_log");
  checkStore(w, v.threads);
  const byId = new Map(v.threads.map((t) => [t.thread, t]));
  for (const g of v.autoState.threads.values()) {
    const e = RC.energyOf(byId.get(g.thread), g, CONTRACT[g.repo]);
    if (![0, 1, 2, 3, 4].includes(e)) viol(w, "energy_out_of_range", g.thread + "=" + e);
    const rw = RT.reworkRoundsOf(w.events, g.thread);
    if (rw.rounds > RT.REWORK_LIMIT) viol(w, "rework_rounds_over_limit", g.thread + "=" + rw.rounds);
    const lead = reworkOracle(w.events, g.thread);
    if (rw.rounds !== lead) viol(w, "rework_rounds_not_the_leads", g.thread + " breaker=" + rw.rounds + " lead=" + lead);
  }
}

function reconcilerTick(w, { faults = true, repo = w.pick(REPOS) } = {}) {
  const outage = faults && w.chance(0.05);
  if (outage) w.fault("runtime_outage");
  const v = view(w), step = RC.planReconcile({ threads: v.threads, autoState: v.autoState, liveTerminals: outage ? null : new Set(w.terms.keys()), wipLimit: WIP, repo, config: CONFIG });
  w.plans++; bump(w.stat.plan, step.action);
  checkPlan(w, repo, step, v);
  if (step.action === "noop") return step;
  const t = v.threads.find((x) => x.thread === step.thread), goal = v.autoState.threads.get(step.thread), attempt = goal.attempts.find((a) => a.id === step.attempt);
  const c = { w, repo, t, goal, attempt, contract: CONTRACT[repo], faults }, logged = w.events.length, seats = new Set(w.terms.keys());
  const orphans = () => { const named = new Set(w.events.map((e) => e.assignee?.terminal)); for (const id of w.terms.keys()) if (!seats.has(id) && !named.has(id)) viol(w, "launch_left_an_orphan_terminal", t.thread + " " + id); };
  c.writeAll = (list) => { if (faults && w.chance(w.pcrash)) { w.fault("crash"); w.stat.crashes++; throw new Crash(); } return appendAll(w, list.map((fields) => ({ author: "loomr-auto", role: "system", terminal: null, thread: t.thread, repo: t.repo, ...fields }))); };
  c.write = (fields) => c.writeAll([fields])[0];
  if (!STEPS[step.action]) { viol(w, "planner_step_the_model_does_not_know", step.action); return step; }
  try { const done = { ...step, ...(STEPS[step.action](c, step) ?? {}) }; orphans(); return done; }
  catch (e) {
    if (e instanceof Crash) { if (e.integrating && w.events.length !== logged) viol(w, "integrate_crash_wrote_the_ledger", t.thread); return { ...step, crashed: true }; }
    if (e instanceof Moved) { orphans(); return { action: "noop", reason: "moved" }; }
    throw e;
  } finally { if (w.clones !== 0) viol(w, "integrate_clone_left_behind", t.thread + " open=" + w.clones); }
}
function drain(w) {
  for (let n = 0; ; n++) {
    let acted = false;
    for (const repo of REPOS) if (reconcilerTick(w, { faults: false, repo }).action !== "noop") acted = true;
    if (!acted) return n;
    if (n > 400) { viol(w, "livelock_in_drain"); return n; }
  }
}
function classify(w) {
  const v = view(w), byId = new Map(v.threads.map((t) => [t.thread, t])), out = {}, list = [];
  const conf = (id) => RC.confirmed(byId.get(id), v.autoState.threads.get(id));
  for (const g of v.autoState.threads.values()) {
    const t = byId.get(g.thread), alive = g.attempts.filter((a) => ALIVE.has(a.status)), stop = RC.stopReason(g.repo, v.threads, v.autoState);
    let why;
    if (t.retired) why = "retired";
    else if (RC.confirmed(t, g)) why = g.attempts.some((a) => a.status === "shipped") ? "done" : g.tier === "L2" ? "done_by_hand" : "DONE_WITHOUT_AUTO_SHIP_OK";
    else if (g.held) why = "held";
    else if (stop) why = "repo_stopped:" + stop.split(/[:\s]/)[0];
    else if (g.tier === "L2" && (alive.length || g.parked)) why = alive.length ? "l2_by_hand" : "l2_parked";
    else if (alive.some((a) => a.status !== "running")) why = "STALL:" + alive.find((a) => a.status !== "running").status + "_and_noop";
    else if (alive.some((a) => a.terminal && w.terms.has(a.terminal))) why = "waits_for_worker";
    else if (alive.some((a) => !a.terminal)) why = "ORPHAN:running_without_terminal";
    else if (alive.length) why = "STALL:dead_terminal_not_reaped";
    else if (g.attempts.some((a) => !a.retired)) why = "STALL:exhausted_not_held";
    else if (t.blocked_kind) why = "blocked";
    else if (t.shell) why = "shell";
    else if (!(t.needs ?? []).every(conf)) why = (t.needs ?? []).some((id) => byId.get(id)?.retired) ? "NEEDS_A_RETIRED_THREAD" : "needs_unmet";
    else why = aliveGoals(v, g.repo, true) >= WIP ? "wip_saturated" : "STALL:not_launched";
    bump(out, why); list.push(g.thread + ":" + why);
    if (/^[A-Z]/.test(why)) viol(w, why, g.thread);
  }
  return { out, list };
}

function runOne(seed, steps = STEPS_N, pcrash = PCRASH) {
  const w = newWorld(seed, pcrash);
  leadNewGoal(w); leadNewGoal(w);
  for (let i = 0; i < steps; i++) {
    const r = w.rnd();
    if (r < 0.36) reconcilerTick(w);
    else if (r < 0.64) workerAct(w);
    else if (r < 0.76) humanAct(w);
    else if (r < 0.87) leadAct(w);
    else if (r < 0.92) { const ids = [...w.terms.keys()]; if (ids.length) { w.terms.delete(w.pick(ids)); w.fault("terminal_killed"); } }
    else if (r < 0.94) { moveMain(w, w.pick(REPOS)); w.fault("main_moved"); }
    else watchdogTick(w);
    w.steps++;
    if ((i & 7) === 7) checkState(w);
  }
  const drained = drain(w);
  checkState(w);
  const cls = classify(w);
  return { seed, hash: fnv(JSON.stringify(w.events)), events: w.events.length, steps: w.steps + drained, drained, cls, w };
}

const trace = (w) => w.events.map((e) => [e.id, e.kind.padEnd(15), (e.thread ?? "-").padEnd(3), e.repo.padEnd(5), e.role.padEnd(12), e.attempt ?? "", e.gate ?? "", e.terminal ?? e.assignee?.terminal ?? "", e.evidence?.head?.slice(0, 7) ?? "", e.blocked_kind ?? "", e.rethink ? "rethink" : "", String(e.body ?? "").slice(0, 40)].join(" ").replace(/\s+$/, ""));
function report(s) {
  const kinds = Object.entries(s.viol).sort((a, b) => a[0].localeCompare(b[0]));
  const worst = kinds.map(([k]) => s.witness[k]).sort((a, b) => a.events - b.events)[0];
  return ["DST: " + kinds.length + " invariant(s) broken over seeds " + SEED0 + ".." + (SEED0 + ROUNDS - 1) + " x " + STEPS_N + " steps",
    ...kinds.map(([k, n]) => "  " + k + " x" + n + ": smallest seed " + s.witness[k].seed + " (" + s.witness[k].events + " events) " + s.witness[k].detail),
    "rerun: " + RERUN(worst.seed),
    "seed " + worst.seed + " ends " + JSON.stringify(worst.cls) + ", log:",
    ...worst.trace.slice(0, 60), ...(worst.trace.length > 60 ? ["... " + (worst.trace.length - 60) + " more events"] : [])].join("\n");
}

function sweep() {
  const s = { runs: 0, steps: 0, events: 0, plans: 0, faults: 0, crashes: 0, refusals: 0, viol: {}, witness: {}, cls: {}, plan: {}, wd: {}, fault: {}, ship: {}, hashes: [] };
  const t0 = performance.now();
  for (let i = 0; i < ROUNDS; i++) {
    const r = runOne(SEED0 + i), w = r.w;
    s.hashes.push(r.hash); s.runs++; s.steps += r.steps; s.events += r.events; s.plans += w.plans; s.faults += w.faults; s.crashes += w.stat.crashes; s.refusals += w.stat.refusals;
    for (const x of w.viol) {
      bump(s.viol, x.kind);
      const f = s.witness[x.kind];
      if (!f || r.events < f.events) s.witness[x.kind] = { seed: r.seed, events: r.events, detail: x.detail, cls: r.cls.list, trace: trace(w) };
    }
    for (const [k, n] of Object.entries(r.cls.out)) bump(s.cls, k, n);
    for (const [k, n] of Object.entries(w.stat.plan)) bump(s.plan, k, n);
    for (const [k, n] of Object.entries(w.stat.wd)) bump(s.wd, k, n);
    for (const [k, n] of Object.entries(w.stat.fault)) bump(s.fault, k, n);
    for (const [k, n] of Object.entries(w.stat.ship)) bump(s.ship, k, n);
  }
  s.ms = Math.round(performance.now() - t0);
  return s;
}
let SWEEP = null;
const swept = () => (SWEEP ??= sweep());

test("DST: " + ROUNDS + " seeded rounds x " + STEPS_N + " steps keep every invariant, and every goal ends for a reason", () => {
  const s = swept();
  console.log("dst " + JSON.stringify({ seeds: SEED0 + ".." + (SEED0 + ROUNDS - 1), steps: s.steps, events: s.events, plans: s.plans, faults: s.faults, crashes: s.crashes, ms: s.ms, faults_per_s: Math.round(s.faults / s.ms * 1000) }));
  if (Object.keys(s.viol).length) throw new Error(report(s));
  expect([s.cls.DONE_WITHOUT_AUTO_SHIP_OK ?? 0, s.cls.NEEDS_A_RETIRED_THREAD ?? 0, s.viol.rework_rounds_over_limit ?? 0]).toEqual([0, 0, 0]);
  if (ROUNDS < 2000) return;
  for (const k of ["noop", "launch", "verify_proof", "ship", "probe", "reap_dead_attempt", "hold_exhausted", "hold", "stale_approval", "park_l2"]) expect([k, (s.plan[k] ?? 0) > 0]).toEqual([k, true]);
  for (const k of ["crash", "terminal_killed", "runtime_outage", "duplicate_event", "older_fold", "torn_commit", "silent_worker", "answer_to_another_question", "withdrawn_need", "send_failed", "kick_failed", "launch_failed", "git_sync_failed", "gate_refused", "ship_red", "probe_red", "main_moved", "integrate_crash", "text_conflict", "semantic_conflict", "check_flaky", "moved_mid_launch"]) expect([k, (s.fault[k] ?? 0) > 0]).toEqual([k, true]);
  for (const k of ["already_merged", "proof_reused", "judged_again"]) expect([k, (s.ship[k] ?? 0) > 0]).toEqual([k, true]);
  for (const k of ["HEALTHY_DISARM", "WAIT", "KICK_ONCE", "ESCALATE"]) expect([k, (s.wd[k] ?? 0) > 0]).toEqual([k, true]);
  for (const k of ["done", "done_by_hand", "held", "retired", "waits_for_worker", "l2_parked"]) expect([k, (s.cls[k] ?? 0) > 0]).toEqual([k, true]);
  expect(s.refusals).toBeGreaterThan(0);
}, BUDGET_MS);

test("DST: the same seed writes the same log, " + REPLAY + " seeds replayed in reverse order", () => {
  const s = swept(), differ = [];
  for (let i = REPLAY - 1; i >= 0; i--) { const r = runOne(SEED0 + i); if (r.hash !== s.hashes[i]) differ.push(SEED0 + i); }
  if (differ.length) throw new Error("DST: nondeterministic seeds " + differ.join(", ") + "; rerun: " + RERUN(differ[0]));
  expect(differ).toEqual([]);
}, BUDGET_MS);

function world(inputs) {
  const w = newWorld(0, 0);
  for (const x of inputs) append(w, { repo: "alpha", author: "lead", role: LEAD, ...x });
  return w;
}
const intent = (thread, extra = {}) => ({ thread, kind: "intent", title: "goal " + thread, body: "do " + thread, tier: "L0", owns: ["src/**"], ...extra });
const kinds = (w) => w.viol.map((x) => x.kind);

const HEAD = "94010cf0000000000000000000000000000000000";
const delivered = [intent("t1"), { thread: "t1", kind: "dispatch", attempt: "a1", branch: "wt/t1-a1", assignee: { worker: "claude", terminal: null }, body: null },
  { thread: "t1", author: "claude", role: "worker", kind: "evidence", attempt: "a1", body: "done", evidence: { cmd: "check", exit: 0, head: HEAD, summary: "ok" } }];
const verify = { thread: null, author: "human", role: "human", kind: "verify", evidence: { cmd: "deliver", exit: 0, head: HEAD, summary: "by hand" } };

test("DST oracles: a goal confirmed with no auto_ship_ok ends DONE_WITHOUT_AUTO_SHIP_OK; confirm's old crash window is not confirmed, and the next ticks end it", () => {
  const byHand = world([...delivered, verify]);
  expect([classify(byHand).list, kinds(byHand)]).toEqual([["t1:DONE_WITHOUT_AUTO_SHIP_OK"], ["DONE_WITHOUT_AUTO_SHIP_OK"]]);
  const proof = { thread: "t1", author: "loomr-auto", role: "system", kind: "proof", attempt: "a1", proof: { branch: "wt/t1-a1", head: HEAD, tier: "L0", changedFiles: ["src/a.js"] }, evidence: { cmd: "loomr kernel", exit: 0, head: HEAD, summary: "L0 tier" }, body: "proof" };
  const torn = world([...delivered, proof, { ...verify, author: "loomr-auto", role: "system" }]);
  expect(classify(torn).list).toEqual(["t1:STALL:proven_and_noop"]);
  const healed = world([...delivered, proof, { ...verify, author: "loomr-auto", role: "system" }]);
  drain(healed);
  expect(kinds((classify(healed), healed))).toEqual([]);
});

test("DST oracles: a goal whose need was withdrawn reads NEEDS_A_RETIRED_THREAD until the planner holds it", () => {
  const w = world([intent("t1"), intent("t2", { needs: ["t1"] }), { thread: "t1", kind: "withdraw", body: "no longer needed" }]);
  expect(classify(w).list).toEqual(["t1:retired", "t2:NEEDS_A_RETIRED_THREAD"]);
  const after = world([intent("t1"), intent("t2", { needs: ["t1"] }), { thread: "t1", kind: "withdraw", body: "no longer needed" }]);
  drain(after);
  expect([classify(after).list, kinds(after)]).toEqual([["t1:retired", "t2:held"], []]);
});

test("DST oracles: a rebase bounce on a clean merge, a stale proof never checked on its merge, and a ship onto a main nobody judged are each caught", () => {
  const w = world([intent("t1"), { thread: "t1", kind: "dispatch", attempt: "a1", branch: "wt/t1-a1", assignee: { worker: "claude", terminal: null }, body: null }]);
  w.base.set(HEAD, "alpha@0"); moveMain(w, "alpha");
  const rec = (o) => w.judged.push({ thread: "t1", attempt: "a1", head: HEAD, main: "alpha@1", kind: "clean", gate: null, checkRuns: 1, integrated: null, at: w.events.length, ...o });
  rec({ gate: "rebase", checkRuns: 0 });
  append(w, { thread: "t1", repo: "alpha", author: "loomr-auto", role: "system", kind: "attempt_bounce", attempt: "a1", gate: "rebase", evidence: { cmd: "loomr kernel", exit: 1, head: HEAD, summary: "rebase gate refused" }, body: "rebase gate: refused" });
  rec({});
  append(w, { thread: "t1", repo: "alpha", author: "loomr-auto", role: "system", kind: "proof", attempt: "a1", proof: { branch: "wt/t1-a1", head: HEAD, tier: "L0", changedFiles: ["src/a.js"], main: "alpha@1", integrated: null }, evidence: { cmd: "loomr kernel", exit: 0, head: HEAD, summary: "L0 tier" }, body: "proof" });
  checkIntegration(w);
  moveMain(w, "alpha");
  merge({ w, repo: "alpha", t: { thread: "t1" }, attempt: { id: "a1" } }, HEAD);
  expect(kinds(w)).toEqual(["rebase_bounce_without_conflict", "stale_proof_not_checked_on_merge", "ship_onto_unjudged_main"]);
});

test("DST oracles: a fourth round of the Lead's rework is caught, and the reconciler's relaunch is no round", () => {
  const evidence = (n) => ({ thread: "t1", author: "claude", role: "worker", kind: "evidence", terminal: "w1", body: "done", evidence: { cmd: "check", exit: 0, head: String(n).repeat(7), summary: "ok" } });
  const relaunch = (n, attempt) => ({ thread: "t1", kind: "dispatch", ...(attempt ? { author: "loomr-auto", attempt: "a" + n, branch: "wt/t1-a" + n } : {}), assignee: { worker: "claude", terminal: "w1", runtime: "hc" }, body: null });
  const rounds = (attempt) => [intent("t1"), ...[1, 2, 3, 4].flatMap((n) => [evidence(n), relaunch(n, attempt)])];
  const lead = world(rounds(false)), auto = world(rounds(true));
  checkState(lead); checkState(auto);
  expect([kinds(lead), kinds(auto)]).toEqual([["rework_rounds_over_limit"], []]);
});
