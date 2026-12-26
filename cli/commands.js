import { listLiveOrchestrators } from "./terminals.js";
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { makeRuntime, NoAnswer, noAnswer, runtimeOf, spawnExec } from "./runtime.js";
import { SAFE_GIT, realPath } from "./confine.js";
import { nameTaken, selfTrust } from "./winbox.js";
import { loadContract } from "./contract.js";
import { kvClaim, kvDrop, kvKeys } from "./store.js";
import { seatName, insteadOf, ownerOf, armWatchdog, classifyInterrupt, deliverToLead, enqueueNotification, holds, liveSnapshot, serveAlive, workerNotice } from "./notify-queue.js";
import { terminalMarkers } from "./registry.js";
import { quoted } from "../core/herd.js";
import { exitReader, holdTree } from "./win32.js";
import { clip, firstLine } from "../core/view.js";
import { approvesNow } from "../core/approval.js";
import { evaluateRatchet, reworkRoundsOf, breakerRefusal, WINDOW_DAYS } from "../core/ratchet.js";
import { closeAsk, limitsText, settledLimit } from "./limits.js";
import { fail, usage, WITNESS_BYTES, OBSERVE_SUMMARY_CHARS, witnessProblem, appendEvents, LEAD_ROLE, storedRole, shownRole, IDLE_MS, Exit, look, makeEvent, readThread, readThreads, externalize, appendEvent, liveCandidates, selectThreads, sortThreads, relTime, repoOfCwd, staleApproval } from "./ledger.js";
import { askedHead, awaitsObservation, withStatus, sameHead, shortHead } from "../core/ledger.js";

export const BRIEF_BYTES = 3072;
export const BRIEF_HINT = "L1: loomr show <T> --since <cursor> · L2: loomr body <event_id>";
export class Stale extends Exit { constructor(message) { super(2, message); this.stale = true; } }

export const callerOf = (env) => ({
  author: env.FEED_AUTHOR || env.USER || "unknown", terminal: env.FEED_TERMINAL || env.HC_TERMINAL_ID || env.REX_BLOCK || null,
  outbox: env.LOOMR_OUTBOX || null, thread: env.FEED_THREAD || null, attempt: env.FEED_ATTEMPT || null,
});
export const humanCaller = (env) => ({ author: callerOf(env).author, terminal: null, outbox: null, thread: null, attempt: null });

export const appendAs = ({ file, caller, key = null, now = Date.now() }, build) =>
  appendEvent(file, key, (feed) => makeEvent({ author: caller.author, terminal: caller.terminal, idempotency_key: key, ...externalize(feed, build(feed)) }, now));

export async function liveTerminals(snapshots, env, exec) {
  if (env.FEED_LIVE !== undefined) return { live: new Map(env.FEED_LIVE.split(",").map((t) => t.trim()).filter(Boolean).map((id) => [id, null])), unknown: new Map() };
  const names = [...new Set(liveCandidates(snapshots).filter((t) => !t.retired).map((t) => t.runtime))], seen = await Promise.all(names.map((n) => makeRuntime(n, { env, exec }).status()));
  return { live: new Map(seen.flatMap((s) => [...s.live])), unknown: new Map(names.flatMap((n, i) => (seen[i].ok ? [] : [[n, seen[i].why]]))) };
}
export function showStatus(snapshots, { live, unknown }) {
  withStatus(snapshots, live);
  for (const t of snapshots) if (t.status === "STALE" && t.terminal && unknown.has(t.runtime)) t.status = "UNKNOWN:" + t.terminal;
  return snapshots;
}
export const unknownNote = (unknown) => (unknown.size ? "terminals unknown (" + [...unknown].map(([name, why]) => noAnswer(name, why)).join("; ") + ")" : null);
export async function liveThreads({ file, env, exec }) {
  const { seq, threads } = look(file, (feed) => ({ seq: feed.seq(), threads: feed.threads() }));
  const seen = await liveTerminals(threads, env, exec);
  return { seq, threads: showStatus(threads, seen), unknown: seen.unknown };
}
function buildBriefView(snapshots, { repo = null, now = Date.now(), seq = 0, after = null, cursor, ratchet, unknown = new Map() }) {
  const row = (t) => ({ thread: t.thread, status: t.status, repo: t.repo, cursor: cursor.get(t.thread), updated: t.updated, title: t.title });
  const pick = (filter) => selectThreads(snapshots, { filter, repo }).map(row);
  const queue = (filter) => { const all = pick(filter); return { count: all.length, top: all.slice(0, 5) }; };
  const idle = snapshots.filter((t) => (!repo || t.repo === repo) && (t.status === "OPEN" || t.status === "STALE") && !t.shell && now - Date.parse(t.updated) > IDLE_MS)
    .sort((a, b) => (a.updated < b.updated ? -1 : a.updated > b.updated ? 1 : 0)).map(row);
  const observing = sortThreads(snapshots).filter((t) => (!repo || t.repo === repo) && t.observing)
    .map((t) => ({ ...row(t), head: t.evidence_head, setpoint: t.setpoint, observe_window_s: t.observe_window_s, verified_at: t.verified_at }));
  const note = unknownNote(unknown), dark = note && { why: note, threads: sortThreads(snapshots).filter((t) => (!repo || t.repo === repo) && t.status.startsWith("UNKNOWN")).map(row) };
  return { repo, seq, ...(after !== null ? { after } : {}), ...(dark ? { unknown: dark } : {}), idle, blocked: pick("blocked"), live: pick("live"), observing, ready: queue("ready"), stale: queue("stale"), ratchet };
}

export function briefView(events, snapshots, { repo = null, now = Date.now(), seq = events.length } = {}) {
  const cursor = new Map(); for (const e of events) if (e.thread) cursor.set(e.thread, e.id);
  return buildBriefView(snapshots, { repo, now, seq, cursor, ratchet: ratchetRows(events, snapshots, { repo, now, cursor }) });
}
const RATCHET_TOP = 5;
function ratchetRows(events, snapshots, { repo, now, cursor }) {
  const since = now - WINDOW_DAYS * 864e5, ts = (t) => Date.parse(t.verify?.ts ?? "");
  const cands = snapshots.filter((t) => t.verified && !t.retired && (!repo || t.repo === repo) && ts(t) >= since);
  if (!cands.length) return [];
  const own = new Map(cands.map((t) => [t.thread, []])), byRepo = new Map(), at = new Map();
  for (const t of cands) { if (!byRepo.has(t.repo)) byRepo.set(t.repo, []); byRepo.get(t.repo).push(own.get(t.thread)); }
  for (const [i, e] of events.entries()) {
    if (e.kind === "verify") { at.set(e.id, i); for (const list of byRepo.get(e.repo) ?? []) list.push(e); }
    else if (e.thread && own.has(e.thread)) own.get(e.thread).push(e);
  }
  cands.sort((a, b) => ts(b) - ts(a) || (at.get(b.verify.id) ?? 0) - (at.get(a.verify.id) ?? 0));
  const rows = [];
  for (const t of cands) {
    const r = evaluateRatchet({ thread: t, events: own.get(t.thread), now });
    if (r.trigger) rows.push({ thread: t.thread, repo: t.repo, cursor: cursor.get(t.thread), verified: t.verify.ts, title: t.title, reasons: r.reasons });
    if (rows.length === RATCHET_TOP) break;
  }
  return rows;
}
function ratchetRowsTargeted({ cands, verifies, trails, now, cursor }) {
  if (!cands.length) return [];
  const ts = (t) => Date.parse(t.verify?.ts ?? ""), at = new Map(), byRepo = new Map();
  for (const v of verifies) {
    at.set(v.id, v.seq);
    const ev = { seq: v.seq, event: { id: v.id, kind: "verify", repo: v.repo, thread: v.thread, ts: v.ts, evidence: { head: v.head, exit: v.exit, cmd: v.cmd } } };
    if (!byRepo.has(v.repo)) byRepo.set(v.repo, []);
    byRepo.get(v.repo).push(ev);
  }
  cands.sort((a, b) => ts(b) - ts(a) || (at.get(b.verify.id) ?? 0) - (at.get(a.verify.id) ?? 0));
  const rows = [];
  for (const t of cands) {
    const own = trails.get(t.thread) ?? [], rv = byRepo.get(t.repo) ?? [];
    const merged = [...own, ...rv].sort((a, b) => a.seq - b.seq).map((x) => x.event);
    const r = evaluateRatchet({ thread: t, events: merged, now });
    if (r.trigger) rows.push({ thread: t.thread, repo: t.repo, cursor: cursor.get(t.thread), verified: t.verify.ts, title: t.title, reasons: r.reasons });
    if (rows.length === RATCHET_TOP) break;
  }
  return rows;
}
export function formatBrief(view, now = Date.now()) {
  const head = `L0 brief · ${view.repo ?? "all repos"}`;
  const tLine = (st) => (t) => "  " + [t.thread, st && t.status, !view.repo && t.repo, "cursor:" + t.cursor, relTime(t.updated, now), clip(t.title ?? "(no intent)", 28)].filter(Boolean).join(" ");
  const obsLine = (t) => {
    const sh = t.head ? shortHead(t.head) : null;
    return "  " + [t.thread, "@" + (sh ?? "children"), !view.repo && t.repo, t.setpoint && clip(t.setpoint, 40), "· loomr observe ok|drift " + t.thread + " --head " + (sh ?? "<sha>")].filter(Boolean).join(" ");
  };
  const seqLine = `seq ${view.seq ?? 0}`;
  let out;
  for (let cap = 8; cap >= 0; cap--) {
    const fold = (rows, total, line) => { const shown = rows.slice(0, cap); return [...shown.map(line), ...(total > shown.length ? [`  +${total - shown.length} more`] : [])]; };
    const idle = [...view.idle.slice(0, cap).map((t) => `${t.thread}(${relTime(t.updated, now)})`), view.idle.length > cap && `+${view.idle.length - cap} more`].filter(Boolean);
    const obs = view.observing ?? [];
    const rat = view.ratchet ?? [], ratchet = [...rat.slice(0, cap).map((t) => `${t.thread}(${clip(t.reasons.join("; "), 48)})`), rat.length > cap && `+${rat.length - cap} more`].filter(Boolean);
    out = [head, ...(view.idle.length ? [`IDLE ${view.idle.length}: ${idle.join(", ")}`] : []), "BLOCKED " + view.blocked.length, ...fold(view.blocked, view.blocked.length, tLine(true)), "LIVE " + view.live.length, ...fold(view.live, view.live.length, tLine(true)), ...(view.unknown ? [view.unknown.why + " " + view.unknown.threads.length, ...fold(view.unknown.threads, view.unknown.threads.length, tLine(true))] : []), ...(obs.length ? ["OBSERVING " + obs.length, ...fold(obs, obs.length, obsLine)] : []), "ready " + view.ready.count, ...fold(view.ready.top, view.ready.count, tLine(false)), "stale " + view.stale.count, ...fold(view.stale.top, view.stale.count, tLine(false)), ...(rat.length ? [`RATCHET ${rat.length}: ${ratchet.join(", ")} · loomr ratchet <T>`] : []), BRIEF_HINT, seqLine].join("\n") + "\n";
    if (Buffer.byteLength(out) <= BRIEF_BYTES) break;
  }
  return out;
}
export async function executeBrief({ file, repo = null, cwd = undefined, dir = null, after = null, env, exec, now = Date.now() }) {
  const { seq, scope, rows, verifies, trails } = look(file, (feed) => {
    const scope = cwd === undefined ? repo : repoOfCwd(cwd, new Set(feed.repos()));
    const rows = feed.briefRows({ repo: scope, after });
    const since = now - WINDOW_DAYS * 864e5;
    const cands = rows.filter(({ snap: t }) => t.verified && !t.retired && Date.parse(t.verify?.ts ?? "") >= since);
    const candRepos = [...new Set(cands.map(({ snap: t }) => t.repo))];
    const verifies = feed.verifiesIn(candRepos);
    const trails = new Map(cands.map(({ snap: t }) => [t.thread, feed.threadEventsWithSeq(t.thread)]));
    return { seq: feed.seq(), scope, rows, verifies, trails };
  });
  const snapshots = rows.map((r) => r.snap);
  const cursor = new Map(rows.map((r) => [r.snap.thread, r.cursor]));
  const seen = await liveTerminals(snapshots, env, exec);
  showStatus(snapshots, seen);
  const since = now - WINDOW_DAYS * 864e5;
  const cands = snapshots.filter((t) => t.verified && !t.retired && (!scope || t.repo === scope) && Date.parse(t.verify?.ts ?? "") >= since);
  const ratchet = ratchetRowsTargeted({ cands, verifies, trails, now, cursor });
  const view = buildBriefView(snapshots, { repo: scope, now, seq, after, cursor, ratchet, unknown: seen.unknown });
  const limits = dir ? limitsText(file, dir, now) : "";
  return { view: limits ? { ...view, limits } : view, text: (limits ? limits + "\n\n" : "") + formatBrief(view, now) };
}

export const bareId = (t) => String(t ?? "").replace(/^hc:/, "");
function routeReply({ kind, role, body, summary, blockedKind }) {
  const short = clip(summary || body, 80);
  if (kind === "evidence") return { kind, lead: true, summary: short, text: `evidence ready (${short})` };
  if (kind === "blocked" && role !== LEAD_ROLE) return { kind, lead: true, summary: short, text: `BLOCKED:${blockedKind} (${short})` };
  return null;
}
const routineOf = (feed, thread) => feed.timeline(thread).some((e) => e.kind === "intent" && (e.tier === "L0" || e.tier === "L1"));
export async function noticeOutboxPosts({ file, env, exec, posted }) {
  if (!posted.length || env.LOOM_NO_NOTIFY === "1") return [];
  const snap = liveSnapshot({ file, env, exec }), said = [];
  for (const e of posted) {
    const { target, routine } = look(file, (feed) => ({ target: feed.thread(e.thread), routine: routineOf(feed, e.thread) })), note = target && routeReply({ kind: e.kind, role: e.role, body: e.body, summary: e.evidence?.summary || e.body, blockedKind: e.blocked_kind });
    if (note && classifyInterrupt({ kind: note.kind, auto: routine }) !== "piggyback") said.push(await noticeToLead({ file, env, exec, snap, target, note, sender: null }).catch(() => null));
  }
  return said;
}
const WIN = process.platform === "win32";
export function outboxNotices(file, posted) {
  return posted.flatMap((e) => {
    const { target, routine } = look(file, (feed) => ({ target: feed.thread(e.thread), routine: routineOf(feed, e.thread) }));
    const note = target && routeReply({ kind: e.kind, role: e.role, body: e.body, summary: e.evidence?.summary || e.body, blockedKind: e.blocked_kind });
    if (!note || classifyInterrupt({ kind: note.kind, auto: routine }) === "piggyback") return [];
    return [{ to: ownerOf(file, target), runtime: "hc", thread: target.thread, repo: target.repo, role: "lead", kind: note.kind, summary: note.summary, text: note.text, event: e.id }];
  });
}
const delivering = (file) => nameTaken(seatName(file));
export async function foreignLead(file, { caller, t, env, exec }) {
  if (!WIN || !t || !caller) return null;
  const own = ownerOf(file, t), me = bareId(caller);
  if (!own || bareId(own) === me) return null;
  let listed;
  try { listed = await listLiveOrchestrators({ file, env, exec, repo: t.repo }); }
  catch (e) {
    if (!(e instanceof NoAnswer)) throw e;
    return "thread " + t.thread + " belongs to Lead " + bareId(own) + ", which may still be live: " + e.message + ". If the human told you to take it over, pass --force";
  }
  const leads = listed.filter((l) => l.guarded).map((l) => bareId(l.terminal));
  return leads.includes(me) && leads.includes(bareId(own)) ? "thread " + t.thread + " belongs to Lead " + bareId(own) + ", which is live and gets its answers and evidence. Leave it to that Lead. If the human told you to take it over, pass --force" : null;
}
export async function noticeToLead({ file, env, exec, snap, target, note, sender }) {
  let silent = null;
  const dest = await snap.lead({ repo: target.repo, preferred: WIN ? ownerOf(file, target) : target.dispatcher_terminal, since: target.dispatched_at })
    .catch((e) => { if (!(e instanceof NoAnswer)) throw e; silent = e.message; return null; });
  const to = dest?.to, answer = WIN && note.kind === "reply";
  const later = (why, runtime = dest?.runtime ?? "hc") => { enqueueNotification(file, { to: ownerOf(file, target) ?? to, at: to, runtime, thread: target.thread, repo: target.repo, role: "lead", kind: note.kind, summary: note.summary, text: note.text, why }); return "waiting: " + why; };
  if (silent) return later(silent);
  if (!dest && answer) return later("no-lead");
  const rt = !dest || bareId(to) === bareId(sender) ? null : makeRuntime(dest.runtime, { env, exec }), live = rt ? await snap.live(rt.name) : null;
  if (!live?.has(to)) return null;
  const msg = `<loomr> ${target.thread} ${dest.instead ? insteadOf(note.text, dest.instead) : note.text} · loomr show ${target.thread}`;
  if (holds(live.get(to)) && serveAlive(file)) {
    enqueueNotification(file, { to: (WIN && ownerOf(file, target)) || to, runtime: rt.name, thread: target.thread, repo: target.repo, role: "lead", kind: note.kind, summary: note.summary, text: note.text, msg });
    return `queued ${to} (${live.get(to)})`;
  }
  if (WIN && holds(live.get(to)) && (answer || delivering(file))) return later(live.get(to));
  const sent = await deliverToLead({ file, repo: target.repo, terminal: to, msg, send: (text) => rt.send(to, text) });
  return sent.ok ? "notified " + to : answer ? later(sent.result?.kind ?? "failed") : null;
}
async function isGuardedLead(file, terminal, repo) {
  try { return terminalMarkers(file).some((m) => bareId(m.terminal) === bareId(terminal) && m.repo === repo); } catch { return false; }
}
export async function headOf(exec, dir) {
  if (!dir) return null;
  const r = await exec(["git", "-C", dir, "rev-parse", "HEAD"]).catch(() => null);
  return r?.code === 0 ? String(r.stdout ?? "").trim() || null : null;
}

export async function tellLead({ file, env, exec, thread, sender, summary, text }) {
  if (env.LOOM_NO_NOTIFY === "1") return null;
  try { return await noticeToLead({ file, env, exec, snap: liveSnapshot({ file, env, exec }), target: readThread(file, thread), note: { kind: "reply", lead: true, summary: clip(summary, 80), text }, sender }); } catch { return null; }
}

export const VERIFY_LIMIT_MS = 900e3, VERIFY_FAILS = 2, VERIFY_TAIL_BYTES = 1200;
const COMMIT = /^[0-9a-f]{7,64}$/, LOOMR_ENV = /^(?:FEED_|HC_|LOOMR_OUTBOX$)/, STOPS = ["SIGHUP", "SIGINT", "SIGTERM"];
function lastBytes(fd, bytes) {
  const size = fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, bytes));
  readSync(fd, buf, 0, buf.length, size - buf.length);
  return Bun.stripANSI(buf.toString("utf8")).replaceAll("\uFFFD", "").trim();
}
export async function runCheck(argv, { cwd, env = process.env, limitMs = VERIFY_LIMIT_MS }) {
  const cmd = argv.map(quoted).join(" "), log = join(mkdtempSync(join(tmpdir(), "loomr-verify-")), "output.log"), fd = openSync(log, "w+");
  let child = null, timer = null, expired = false, exit = null, exitOf = null;
  const tree = process.platform === "win32" ? holdTree() ?? fail("verify could not hold the command and all it starts in one Windows job, nothing ran") : null;
  const killGroup = () => { if (tree) tree.kill(); else if (child) try { process.kill(-child.pid, "SIGKILL"); } catch {} };
  const stop = (signal) => { killGroup(); for (const s of STOPS) process.off(s, stop); process.kill(process.pid, signal); };
  for (const s of STOPS) process.on(s, stop);
  try {
    try { child = Bun.spawn(argv, { cwd, env: Object.fromEntries(Object.entries(env).filter(([k]) => !LOOMR_ENV.test(k))), stdio: ["ignore", fd, fd], ...(tree ? { windowsHide: true } : { detached: true }) }); if (tree) exitOf = exitReader(child.pid); }
    catch (e) { fail("verify could not start " + cmd + ", nothing ran: " + firstLine(e.message) + ". -- takes the command as separate words; a shell line goes as -- sh -c '<line>'"); }
    timer = setTimeout(() => { expired = true; killGroup(); }, limitMs);
    await child.exited;
    const whole = tree && !expired ? exitOf?.() ?? fail("verify could not read how " + cmd + " ended, nothing was written") : null;
    exit = expired ? 124 : whole ?? child.exitCode ?? 128 + (osConstants.signals[child.signalCode] ?? 0);
    return { cmd, exit, expired, tail: lastBytes(fd, VERIFY_TAIL_BYTES), log: exit === 0 ? null : log };
  } finally {
    clearTimeout(timer);
    for (const s of STOPS) process.off(s, stop);
    killGroup();
    tree?.release();
    closeSync(fd);
    if (!exit) rmSync(dirname(log), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
function elsewhere(cwd, worktrees) {
  const here = realPath(cwd), away = [...new Set(worktrees)].filter((dir) => dir && existsSync(dir) && !(here + sep).startsWith(realPath(dir) + sep));
  return away.length ? ". Go where that commit is checked out: " + away.map((dir) => "cd " + quoted(dir)).join(" or ") : "";
}
async function standingTree({ exec, cwd, head, no, named }) {
  const git = async (...args) => {
    const r = await Promise.resolve().then(() => exec(["git", ...SAFE_GIT, "-C", cwd, ...args])).catch((e) => ({ code: 127, stderr: e.message }));
    return { code: r.code, out: String(r.stdout ?? "").trim(), said: firstLine(r.stderr) };
  };
  const at = await git("rev-parse", "--verify", "HEAD"), tree = at.out;
  if (at.code !== 0 || !tree) no(cwd + " is not a git checkout with a commit");
  const meant = await git("rev-parse", "--verify", head + "^{commit}");
  if (meant.code === 0 && !meant.out.startsWith(head)) named();
  const holds = await git("merge-base", "--is-ancestor", "--end-of-options", head, tree);
  if (holds.code !== 0) no("HEAD " + shortHead(tree) + " of " + cwd + " does not contain " + shortHead(head) + (holds.code === 1 ? "" : " (" + (holds.said || "git exited " + holds.code) + ")"));
  const status = await git("status", "--porcelain", "--untracked-files=normal"), dirty = status.out.split("\n").filter(Boolean);
  if (status.code !== 0) no("git status failed in " + cwd + ": " + (status.said || "exited " + status.code));
  if (dirty.length) no(dirty.length + " uncommitted path(s) in " + cwd + ", so no commit is what would run: " + clip(dirty.map((l) => l.trim()).join(", "), 160));
  return tree;
}
export async function executeVerify({ file, caller, key = null, thread = null, repo, head, argv, summary = null, setpoint = null, admit = async () => () => {}, plan = null, cwd, env, exec, limitMs = VERIFY_LIMIT_MS, now = undefined }) {
  const { prior, worktrees } = look(file, (feed) => ({
    prior: key === null ? null : feed.keyed(key),
    worktrees: (thread === null ? feed.repoThreads(repo).filter((t) => sameHead(t.evidence_head, head)) : [feed.thread(thread)]).map((t) => t.worktree),
  }));
  const no = (why) => fail("verify refused, nothing ran: " + why + elsewhere(cwd, worktrees)), spent = (e) => "--idempotency-key " + key + " already names " + e.id;
  plan ??= { basis: null, steps: argv.length ? [argv] : [], check: null, note: null, vars: {} };
  if (plan.error) no("the contract on main cannot be used: " + plan.error);
  if (!plan.steps.length) no("there is no command after --, and a verdict is the exit of a command loomr runs itself");
  const named = () => fail("verify refused, nothing ran: " + (thread === null ? "--head is " + head : "the evidence of " + thread + " names " + head) + ", no commit sha, and a name can move. " + (thread === null ? "Give the sha git rev-parse prints for it" : "Hand it back with loomr reply: its worker posts evidence again with the sha"));
  if (!COMMIT.test(head)) named();
  if (prior) {
    if (prior.kind !== "verify" || prior.thread !== thread || prior.repo !== repo || !sameHead(prior.evidence.head, head)) fail("verify refused, nothing ran: " + spent(prior) + ", which is no verify of " + shortHead(head));
    return { event: prior, duplicate: true, changes: [], log: null };
  }
  const tree = await standingTree({ exec, cwd, head, no, named }), gate = await admit();
  const allowed = (feed, so) => {
    const failed = feed.failedVerifies(repo, head);
    if (failed.length >= VERIFY_FAILS) fail("verify refused, " + so + ": " + failed.length + " verifies of " + shortHead(head) + " failed since its last evidence (" + failed.map((f) => f.id + " exit " + f.exit).join(", ") + "). Hand it back with loomr reply: once its worker posts evidence again, verify again");
    gate(feed, so);
  };
  appendEvents(file, (feed) => { allowed(feed, "nothing ran"); return []; });
  const at = plan.basis === "contract" ? resolve(String((await exec(["git", "-C", cwd, "rev-parse", "--show-toplevel"])).stdout).trim() || cwd) : cwd;
  const runSteps = async ([argv, ...rest]) => {
    const ran = await runCheck(argv, { cwd: at, env: { ...env, ...plan.vars }, limitMs });
    return ran.exit === 0 && rest.length ? runSteps(rest) : ran;
  };
  const ran = await runSteps(plan.steps);
  if (plan.basis === "contract") ran.cmd = plan.check;
  try {
    const after = await headOf(exec, cwd);
    if (after !== tree) throw new Exit(1, "verify wrote nothing: HEAD of " + cwd + " moved from " + shortHead(tree) + " to " + (after ? shortHead(after) : "nothing") + " while the command ran (exit " + ran.exit + "), so no one commit was measured. Run it again");
    if (plan.basis === "reference") {
      const about = look(file, (feed) => (thread === null ? feed.repoThreads(repo).filter((t) => sameHead(t.evidence_head, head)).map((t) => t.thread) : [thread]));
      const body = "reference only, not a verify: $ " + ran.cmd + " · exit " + ran.exit + " · @" + shortHead(head) + ". The contract check on main is: " + plan.check;
      for (const t of about) appendAs({ file, caller, now: now ?? Date.now() }, () => ({ kind: "progress", role: "system", thread: t, repo, body }));
      return { reference: { cmd: ran.cmd, exit: ran.exit, check: plan.check, threads: about, tail: ran.exit === 0 ? null : ran.tail }, changes: [], log: ran.log };
    }
    const said = [ran.expired && "killed after " + limitMs / 1000 + "s", plan.note, summary].filter(Boolean).join(" · ") || null;
    const { event, duplicate, changes } = appendAs({ file, caller, key, now: now ?? Date.now() }, (feed) => {
      allowed(feed, "nothing was written");
      return { kind: "verify", role: "system", thread, repo, evidence: { cmd: ran.cmd, exit: ran.exit, head, tree, summary: said, ...(plan.basis ? { basis: plan.basis } : {}) }, setpoint, body: ran.exit === 0 ? null : ran.tail || null };
    });
    if (duplicate) fail("verify refused, nothing was written: " + spent(event) + ", written while this command ran (exit " + ran.exit + ")");
    return { event, duplicate, changes, log: ran.log };
  } catch (e) {
    if (e instanceof Exit && ran.log) e.message += "\nlog: " + ran.log;
    throw e;
  }
}

const ROLE_CHOICES = { post: ["lead", "human"], observe: ["lead", "human"], reply: ["worker", "lead", "human"], withdraw: ["lead", "human"], supersede: ["lead", "human"], reparent: ["lead", "human"] };
const speaksFor = (role) => { const who = role === "human" ? selfTrust() : null; if (who?.ok === false) fail("--role human is refused: " + who.why + ", so this is not a human speaking"); return role; };
export const pickRole = (cmd, role, fb) => (role === undefined || role === null ? fb : ROLE_CHOICES[cmd].includes(shownRole(role)) ? speaksFor(storedRole(role)) : usage(`--role for ${cmd} must be ${ROLE_CHOICES[cmd].join("|")}`));
export const reworkGate = (events, id, rethink) => { if (rethink) return; const r = reworkRoundsOf(events, id); if (r.tripped) fail(breakerRefusal(id, r.rounds)); };

export const REPLY_KINDS = ["progress", "evidence", "decision", "blocked", "reply"];
function replyOptions(kind, labels, recommend) {
  if (labels == null && recommend == null) return null;
  if (kind !== "blocked") usage("--option and --recommend go with --kind blocked only");
  const list = (labels ?? []).map((s) => s.trim()), rec = recommend?.trim();
  if (list.length < 2) usage("--option needs at least two choices");
  if (list.some((l) => !l)) usage("--option needs a non-empty label");
  if (new Set(list).size !== list.length) usage("--option labels must differ");
  if (rec !== undefined && !list.includes(rec)) usage("--recommend must repeat one of the --option labels");
  return list.map((label) => ({ label, recommended: label === rec }));
}
function replyDeadEnds(kind, deadEnds) {
  if (deadEnds == null) return null;
  if (kind === "reply") usage("--dead-end goes with --kind progress|evidence|decision|blocked");
  const texts = deadEnds.map((s) => s.trim());
  if (texts.some((s) => !s)) usage("--dead-end needs a non-empty text");
  return [...new Set(texts)];
}

export async function outboxMeta(caller, thread) {
  const { readOutboxMeta } = await import("./confine.js"), meta = readOutboxMeta(caller.outbox);
  if (!meta) fail("LOOMR_OUTBOX " + caller.outbox + " has no outbox meta beside it: nothing would post it");
  if (thread !== meta.thread) usage("this outbox posts to " + meta.thread + " only, not " + thread);
  return meta;
}

export async function executeReply({ file, caller, thread, kind, role, body, blockedKind = null, blockedHead = null, options = null, recommend = null, deadEnds = null, evidence = null,
  forEvent = null, forHead = null, idempotencyKey = null, rethink = null, toBot = false, takeOver = false, approve = false, person = null, noNotify = false, env, exec, now = Date.now() }) {
  if ((role === undefined || role === null) && caller.terminal && !caller.outbox && thread) {
    const t = readThread(file, thread);
    if (t && bareId(caller.terminal) !== bareId(t.terminal) && (bareId(caller.terminal) === bareId(t.dispatcher_terminal) || (await isGuardedLead(file, caller.terminal, t.repo)))) { role = "lead"; kind ??= "reply"; }
  }
  if (!REPLY_KINDS.includes(kind)) usage("reply needs --kind " + REPLY_KINDS.join("|"));
  if ((kind === "blocked") !== Boolean(blockedKind)) usage("--blocked-kind goes with --kind blocked, and only there");
  if (blockedKind === "observe_timeout") usage("--blocked-kind must be needs_input|awaiting_approval: serve alone files observe_timeout");
  role = pickRole("reply", role, "worker");
  const pinned = forEvent != null || forHead != null;
  if (pinned && (kind !== "reply" || role !== "human")) usage("--for-event and --for-head go with --kind reply --role human only");
  if (approve && (kind !== "reply" || role !== "human")) usage("--approve goes with --kind reply --role human only");
  if (toBot && (role !== LEAD_ROLE || kind !== "reply")) usage("--to-bot goes with a lead's --kind reply only");
  const rework = role === LEAD_ROLE && (kind === "reply" || kind === "decision") && !toBot;
  if (rethink && !rework) usage("--rethink goes with a lead's --kind reply or decision only");
  const blocking = kind === "blocked", opts = replyOptions(kind, options, recommend), dead = replyDeadEnds(kind, deadEnds);
  if (!body) usage("reply needs a body (text or -)");
  if (caller.outbox) {
    if (role !== "worker") usage("an outbox posts as its worker: drop --role " + shownRole(role));
    await outboxMeta(caller, thread);
    const { writeOutboxDraft } = await import("./confine.js"), path = writeOutboxDraft(caller.outbox, { kind, body, evidence, options: opts, dead_ends: dead, idempotency_key: idempotencyKey, blocked_kind: blockedKind ?? null, blocked_head: blocking ? blockedHead : null });
    return { outbox: path, thread };
  }
  let target = null, prevUpdated = null, routine = false, unclear = false, limit = null, agreed = false;
  const foreign = rework && !takeOver ? await foreignLead(file, { caller: caller.terminal, t: readThread(file, thread), env, exec }) : null;
  if (foreign) fail(foreign);
  const says = kind === "reply" && role === "human" && approvesNow({ approve, body });
  let asked = null;
  if (says && !look(file, (feed) => Boolean(idempotencyKey && feed.keyed(idempotencyKey)))) {
    const t = readThread(file, thread);
    if (t?.blocked_kind === "awaiting_approval") {
      const { notPerson, notYourApproval } = await import("./caller.js"), why = await (person ?? (() => notPerson({ file, env, exec })))();
      if (why) throw Object.assign(new Exit(1, notYourApproval(why)), { notPerson: true });
      asked = t.blocked_event_id;
    }
  }
  const written = appendAs({ file, caller, key: idempotencyKey, now }, (feed) => {
    target = threadIn(feed, thread); prevUpdated = target.updated;
    if (rework) reworkGate(feed.trail(target.thread), target.thread, rethink);
    routine = routineOf(feed, target.thread);
    const stale = pinned && staleApproval(target, forEvent, forHead);
    if (stale) throw new Stale(stale);
    const approves = says && target.blocked_kind === "awaiting_approval";
    if (approves && target.blocked_event_id !== asked) throw new Stale(target.thread + " asked again just now: read the new question and answer that");
    if (approve && !approves) throw new Stale("nothing in " + target.thread + " waits for an approval now");
    limit = role === "human" && (kind === "reply" || kind === "decision") && target.blocked_event_id ? feed.event(target.blocked_event_id)?.limit ?? null : null; agreed = approves;
    unclear = !approves && kind === "reply" && role === "human" && target.blocked_kind === "awaiting_approval";
    return { kind, role, thread: target.thread, repo: target.repo, blocked_kind: blockedKind ?? null, body, evidence, options: opts, dead_ends: dead, attempt: caller.thread === target.thread ? caller.attempt : null,
      blocked_head: blocking ? blockedHead ?? askedHead(blockedKind, target) : null,
      approval_of: approves ? target.blocked_event_id : null, approved_head: approves ? target.blocked_head : null, approve: approves && approve ? true : null, rethink, to_bot: toBot || null };
  });
  const notes = unclear && !written.duplicate ? ["recorded as a reply, not as an approval: to approve, say just approve, or pass --approve"] : [];
  let delivered = null;
  if (!written.duplicate && target && !noNotify && env.LOOM_NO_NOTIFY !== "1") {
    try {
      const snap = liveSnapshot({ file, env, exec }), summary = evidence?.summary || body;
      let note = routeReply({ kind, role, body, summary, blockedKind });
      if (role !== "worker" && (kind === "reply" || kind === "decision") && !toBot) {
        const leadAsked = role === "human" && Boolean(target.blocked_kind) && target.blocked_role === LEAD_ROLE;
        const wt = !leadAsked && target.terminal && bareId(target.terminal) !== bareId(caller.terminal) ? target.terminal : null;
        let miss = null;
        if (wt) {
          const rt = makeRuntime(target.runtime ?? runtimeOf(wt), { env, exec }), live = await snap.live(rt.name).catch((e) => { if (!(e instanceof NoAnswer)) throw e; return null; });
          const key = live && [wt, bareId(wt)].find((k) => live.has(k)), status = key === undefined ? "offline" : live?.get(key);
          if (!live) miss = `not delivered to ${wt}: ${rt.name} did not answer`;
          else if (status === "offline" || status === "error") miss = `worker ${wt} is ${status}`;
          else {
            const sent = await rt.send(wt, workerNotice({ thread: target.thread, role, kind, summary, eventId: written.event.id }));
            if (sent.ok) {
              delivered = wt;
              notes.push("notified " + wt);
              if (rt.name === "hc" && bareId(wt) !== bareId(target.dispatcher_terminal)) {
                armWatchdog(file, { thread: target.thread, repo: target.repo, terminal: wt, eventId: written.event.id, headAtSend: await headOf(exec, target.worktree),
                  turnAtSend: (await snap.terminal(wt).catch(() => null))?.turn ?? null, sentAt: now });
              }
            } else miss = `not delivered to ${wt}: ${sent.note}`;
          }
        }
        note = role === "human" && !delivered ? { kind: "reply", lead: true, summary: clip(summary, 80), text: limit ? settledLimit(limit, agreed, clip(summary, 80), now) : `human answered (${clip(summary, 80)})${miss ? " · " + miss : ""}` } : null;
        if (miss && !note) notes.push("recorded only, " + miss);
      }
      if (note && classifyInterrupt({ kind: note.kind, auto: routine }) !== "piggyback") {
        const said = await noticeToLead({ file, env, exec, snap, target, note, sender: caller.terminal });
        if (said) notes.push(said);
      }
    } catch {}
  }
  if (limit && !written.duplicate) appendAs({ file, caller, now }, () => closeAsk(target.thread, target.repo));
  if (toBot && !written.duplicate) notes.push("for the bots of " + target.repo + ": serve's webhook pushes it");
  return { event: written.event, duplicate: written.duplicate, thread: target, prevUpdated, delivered, notes };
}
const threadIn = (feed, id) => { if (!id) usage("reply needs <thread>"); return feed.thread(id) ?? usage("unknown thread: " + id); };

export const unlockedBy = (changes) => changes.filter(({ before, after: t }) => !t.retired && !t.verified && !t.tier && t.needs.length > 0 && t.needs_open.length === 0 && (before?.needs_open.length ?? 0) > 0)
  .map((c) => c.after).sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
export async function announceUnlocked({ file, env, exec, sender, changes }) {
  const unlocked = unlockedBy(changes), lines = [];
  const snap = !unlocked.length || env.LOOM_NO_NOTIFY === "1" ? null : liveSnapshot({ file, env, exec });
  for (const t of unlocked) {
    const needs = t.needs.join(","), note = { kind: "needs_unlocked", summary: "needs " + needs + " verified", text: `needs_unlocked (needs ${needs} verified: ready to dispatch)` };
    let said = null;
    if (snap) try { said = await noticeToLead({ file, env, exec, snap, target: t, note, sender }); } catch {}
    lines.push(`unlocked ${t.thread} (needs ${needs} verified)${said ? " · " + said : ""}`);
  }
  return { unlocked, lines };
}

export function parseWitness(text) {
  if (text == null) return null;
  if (Buffer.byteLength(text) > WITNESS_BYTES) usage("--witness is at most " + WITNESS_BYTES + " bytes of JSON");
  let v;
  try { v = JSON.parse(text); } catch (e) { usage("--witness is not valid JSON: " + e.message); }
  const no = witnessProblem(v);
  return no ? usage("--" + no) : v;
}
const observeRefusal = (t, verdict, head) =>
  !t.setpoint ? "thread " + t.thread + " has no setpoint to observe: post it with --setpoint"
    : t.retired ? "thread " + t.thread + " is retired: " + t.status
    : !t.evidence_head ? "thread " + t.thread + " has no evidence head to observe: file and verify evidence naming the head it runs first"
    : !sameHead(head, t.evidence_head) ? "stale observation: --head " + head + " is not the evidence head " + shortHead(t.evidence_head) + " of " + t.thread
    : !t.verified ? "thread " + t.thread + " is not verified at " + shortHead(t.evidence_head) + ", so there is nothing to observe yet: " + t.status
    : verdict === "ok" && !awaitsObservation(t) ? "thread " + t.thread + " is already observed ok at " + shortHead(t.evidence_head) : null;

export async function executeObserve({ file, caller, verdict, thread, head, summary = null, deadEnds = null, witness = null, url = null, role = null, idempotencyKey = null, env, exec, now = Date.now() }) {
  if (verdict !== "ok" && verdict !== "drift") usage("observe takes ok|drift <thread>");
  if (caller.outbox) usage("a confined worker does not observe its own work: a fresh-context observer, a human or a monitor does");
  if (!thread) usage("observe " + verdict + " needs <thread>");
  if (!/^[0-9a-z]{7,64}$/i.test(head ?? "")) usage("observe needs --head <sha>: the observed head, 7 to 64 letters and digits");
  if (deadEnds && (verdict !== "drift" || deadEnds.length > 1)) usage("--dead-end goes once, with observe drift only");
  const said = summary?.trim(), dead = deadEnds?.[0].trim(), link = url?.trim(), proof = parseWitness(witness), kind = "observe_" + verdict;
  if (said === "" || said?.length > OBSERVE_SUMMARY_CHARS) usage("--summary is 1 to " + OBSERVE_SUMMARY_CHARS + " characters");
  if (dead === "") usage("--dead-end needs a non-empty text");
  if (link === "") usage("--url needs a non-empty url or path");
  const by = pickRole("observe", role, LEAD_ROLE);
  if (verdict === "ok" && !said) usage("observe ok needs --summary: what was seen in the running system");
  if (verdict === "ok" && !link && !Object.keys(proof ?? {}).length) usage("observe ok needs proof: --witness <json object with what was measured> or --url <link to it>");
  let before = null;
  const found = readThread(file, thread) ?? usage("unknown thread: " + thread);
  if (!found.setpoint || !sameHead(head, found.evidence_head)) usage(observeRefusal(found, verdict, head));
  const key = idempotencyKey ?? ["observe", verdict, found.thread, shortHead(head).toLowerCase(), ...(verdict === "ok" ? [found.verify?.id] : [])].join(":");
  const written = appendAs({ file, caller, key, now }, (feed) => {
    before = feed.thread(found.thread);
    const no = observeRefusal(before, verdict, head);
    if (no) usage(no);
    return { kind, role: by, thread: before.thread, repo: before.repo, body: null, head: before.evidence_head, dead_end: dead ?? null, witness: proof, url: link ?? null,
      summary: said ?? clip("setpoint missed: " + before.setpoint, OBSERVE_SUMMARY_CHARS / 2 - 1) };
  });
  const after = readThread(file, found.thread), notes = [after.thread + " is " + after.status];
  if (written.duplicate) return { event: written.event, duplicate: true, thread: after, notes, unlocked: [] };
  if (verdict === "ok") {
    const { unlocked, lines } = await announceUnlocked({ file, env, exec, sender: caller.terminal, changes: written.changes });
    return { event: written.event, duplicate: false, thread: after, notes: [...notes, ...lines], unlocked: unlocked.map((t) => t.thread) };
  }
  if (after.blocked_kind !== "observe_breaker" && env.LOOM_NO_NOTIFY !== "1") {
    const short = clip(dead ?? written.event.summary, 80), note = { kind, summary: short, text: `observe_drift @${shortHead(written.event.head)} (${short}): rework needed, dead end pinned` };
    const told = await noticeToLead({ file, env, exec, snap: liveSnapshot({ file, env, exec }), target: after, note, sender: caller.terminal }).catch(() => null);
    if (told) notes.push(told);
  }
  return { event: written.event, duplicate: false, thread: after, notes, unlocked: [] };
}

export const observeExpired = (t, now) => Boolean(t.observing && t.observe_window_s && t.verified_at && now - Date.parse(t.verified_at) > t.observe_window_s * 1000);
export function tickObserveTimeouts({ file, now = Date.now() }) {
  const due = (feed) => feed.threads().filter((t) => observeExpired(t, now)).map((t) => ({ t, key: ["observe_timeout", t.thread, t.evidence_head ? t.verify.id : "children:" + t.verified_at].join(":") })).filter(({ key }) => !feed.keyed(key));
  if (!look(file, due).length) return [];
  return appendEvents(file, (feed) => due(feed).map(({ t, key }) => makeEvent({ kind: "blocked", blocked_kind: "observe_timeout", role: LEAD_ROLE, author: "loomr", thread: t.thread, repo: t.repo, idempotency_key: key, blocked_head: t.evidence_head,
    body: `No observation of ${t.evidence_head ? shortHead(t.evidence_head) : "its children"} arrived within ${t.observe_window_s}s of its verify. Setpoint: ${t.setpoint}. Check it, then run loomr observe ok|drift ${t.thread} --head <sha>; a new verify of the same head restarts the window.` }, now)));
}

const LAUNCHED = "observe_launched";
const observeKey = (t) => [t.thread, shortHead(t.evidence_head), t.verify?.id ?? ""].join(":");
function observerEnv({ env, file, t }) {
  const { HC_TERMINAL_ID: _hc, REX_BLOCK: _rex, ...rest } = env;
  return { ...rest, FEED_FILE: resolve(file), LOOMR_THREAD: t.thread, LOOMR_HEAD: t.evidence_head, LOOMR_SETPOINT: t.setpoint, LOOMR_REPO: t.repo, ...(t.observe_window_s ? { LOOMR_OBSERVE_WINDOW_S: String(t.observe_window_s) } : {}) };
}
function startObserver({ command, cwd, env, thread, spawn }) {
  const failed = (why) => console.error("loomr observe " + thread + ": the observer " + why);
  try {
    const child = spawn(["sh", "-c", command], { cwd, env, detached: true, stdio: ["ignore", "inherit", "inherit"] });
    child?.unref?.();
    Promise.resolve(child?.exited).then((code) => { if (code) failed("exited " + code); }, (e) => failed("failed: " + (e?.message ?? e)));
  } catch (e) { failed("did not start: " + (e?.message ?? e)); }
}
export async function tickObserveLaunch({ file, repos, env = process.env, exec = spawnExec, spawn = Bun.spawn, liveHead = null, now = Date.now() }) {
  const waiting = readThreads(file).filter((t) => !t.retired && t.setpoint && t.evidence_head && awaitsObservation(t));
  const current = new Set(waiting.map(observeKey)), before = new Set(kvKeys(file, LAUNCHED));
  kvDrop(file, LAUNCHED, [...before].filter((k) => !current.has(k)));
  const seats = new Map(), launched = [];
  const hasLiveHead = typeof liveHead === "string" && liveHead.length > 0;
  const seatOf = async (repo) => {
    const cwd = await repos(repo), read = cwd ? await loadContract(cwd, { exec }) : null;
    if (!read?.contract?.observe) return null;
    const known = hasLiveHead
      ? await exec(["git", "-C", cwd, "rev-parse", "--verify", "--quiet", "--end-of-options", liveHead + "^{commit}"]).catch(() => null)
      : null;
    return { cwd, command: read.contract.observe, checkLiveHead: known?.code === 0 };
  };
  const liveReady = async (seat, targetHead) => {
    if (!seat.checkLiveHead) return true;
    if (liveHead === targetHead || liveHead.startsWith(targetHead)) return true;
    const anc = await exec(["git", "-C", seat.cwd, "merge-base", "--is-ancestor", "--end-of-options", targetHead, liveHead]).catch(() => null);
    return anc?.code === 0;
  };
  for (const t of waiting) {
    const key = observeKey(t);
    if (!t.observing || before.has(key)) continue;
    if (!seats.has(t.repo)) seats.set(t.repo, await seatOf(t.repo).catch(() => null));
    const seat = seats.get(t.repo);
    if (!seat || !(await liveReady(seat, t.evidence_head)) || !kvClaim(file, LAUNCHED, key, new Date(now).toISOString())) continue;
    startObserver({ ...seat, env: observerEnv({ env, file, t }), thread: t.thread, spawn });
    launched.push({ thread: t.thread, head: t.evidence_head, verify: t.verify?.id ?? null });
  }
  return launched;
}
