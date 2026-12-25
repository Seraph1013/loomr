import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isLive, isReady, isStale, isObj } from "../core/view.js";
import { CHECKPOINT_BYTES, utf8Bytes } from "../core/checkpoint.js";
import { wordsOf } from "../core/words.js";
import { TOKEN_KEYS } from "../core/telemetry.js";
import { foldThreads, isObserveWindow, isSetpoint, sameHead, shortHead, OBSERVE_WINDOW, SETPOINT_CHARS } from "../core/ledger.js";
import { fail, foldCurrent, memoOf, openDb, readTx, recordEvents, searchFts, usage, writeTx, Exit } from "./db.js";
export { DEFAULT_FILE, Exit, fail, usage } from "./db.js";

export const ROLES = ["orchestrator", "worker", "human", "system", "bot"], LEAD_ROLE = "orchestrator";
export const storedRole = (r) => (r === "lead" ? LEAD_ROLE : r);
export const shownRole = (r) => (r === LEAD_ROLE ? "lead" : r);
export const KINDS = ["intent", "dispatch", "progress", "evidence", "decision", "blocked", "reply", "verify", "withdraw", "supersede", "reparent",
  "attempt_fail", "attempt_bounce", "attempt_cancel", "proof", "auto_hold", "auto_resume", "auto_pause", "auto_unpause", "auto_delivered", "auto_ship_fail", "auto_ship_ok",
  "workspace_hold", "workspace_ready", "observe_ok", "observe_drift"];
export const BLOCKED_KINDS = ["needs_input", "awaiting_approval", "observe_timeout"];
export const FIELDS = ["id", "ts", "thread", "parent_thread", "needs", "repo", "author", "role", "terminal", "kind", "blocked_kind", "idempotency_key", "title", "body", "body_ref", "evidence", "assignee", "successor", "options"];
export const OPTIONAL_FIELDS = ["dead_ends", "tier", "owns", "attempt", "branch", "gate", "proof", "blocked_head", "approval_of", "approved_head", "approve", "rethink", "workspace", "to_bot", "usage", "checkpoint", "setpoint", "observe_window_s", "head", "summary", "dead_end", "witness", "url", "words", "limit"], AUTO_TIERS = ["L0", "L1", "L2"];
export const WITNESS_BYTES = 2048, OBSERVE_SUMMARY_CHARS = 500;
export const INLINE_BYTES = 1024, IDLE_MS = 3600e3;

const BOT_KINDS = new Set(["reply", "decision", "intent"]), BOT_AUTHOR = /^bot:[a-z0-9][a-z0-9_-]{0,31}$/;
const ROLE_SET = new Set(ROLES), KIND_SET = new Set(KINDS), BLOCKED_SET = new Set(BLOCKED_KINDS);
const FIELD_SET = new Set([...FIELDS, ...OPTIONAL_FIELDS]);
const REPO_KINDS = new Set(["auto_pause", "auto_unpause"]), SYSTEM_KINDS = new Set(["attempt_fail", "attempt_bounce", "attempt_cancel", "proof", "auto_delivered", "auto_ship_fail", "auto_ship_ok", "workspace_hold", "workspace_ready"]);
const ISO_FAST = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?Z$/;
const SHA64 = /^[0-9a-f]{64}$/;

export const newEventId = (now = Date.now()) => "e" + now.toString(36) + [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
const isText = (v) => typeof v === "string" && v.length > 0;
const isTextOrNull = (v) => v === null || typeof v === "string";
const isIntOrNull = (v) => v === null || Number.isInteger(v);

function checkKeys(o, req, opt, msg) {
  if (!isObj(o)) fail(msg);
  let n = 0;
  for (const k in o) { if (req.has(k)) n++; else if (!opt?.has(k)) fail(msg); }
  if (n !== req.size) fail(msg);
}
const EV_REQ = new Set(["cmd", "exit", "head", "summary"]), EV_OPT = new Set(["url", "tree", "basis"]);
const AS_REQ = new Set(["worker", "terminal"]), AS_OPT = new Set(["runtime", "worktree", "unconfined"]);
const BR_REQ = new Set(["sha256", "bytes"]), OPT_REQ = new Set(["label", "recommended"]);
const WS_STEP = new Set(["op", "of", "dir"]), WS_VERDICT = new Set(["verdict", "of"]);
const USAGE_COUNTS = new Set([...TOKEN_KEYS, "wall_ms"]);
const isCount = (v) => Number.isInteger(v) && v >= 0;
function checkUsage(e) {
  if (e.usage === undefined) return;
  const msg = "usage is {" + [...USAGE_COUNTS].join(", ") + ": int >= 0, cache_hit_rate: 0..1 | null}, each optional, on attempt_fail and proof events only";
  if ((e.kind !== "attempt_fail" && e.kind !== "proof") || !isObj(e.usage) || !Object.keys(e.usage).length) fail(msg);
  for (const [k, v] of Object.entries(e.usage)) if (USAGE_COUNTS.has(k) ? !isCount(v) : k !== "cache_hit_rate" || !(v === null || (typeof v === "number" && v >= 0 && v <= 1))) fail(msg);
}
function checkWorkspace(e) {
  const ws = e.workspace;
  if (e.kind === "workspace_hold" || e.kind === "workspace_ready") {
    const msg = e.kind + " carries workspace {op: create|wake, of: <proposal event id>, dir: path|null}";
    checkKeys(ws, WS_STEP, null, msg);
    if ((ws.op !== "create" && ws.op !== "wake") || !isText(ws.of) || !isTextOrNull(ws.dir) || !isText(e.body)) fail(msg);
  } else if (ws === undefined) return;
  else if (e.kind === "intent") { if (e.role !== "bot" || !isObj(ws) || Object.keys(ws).length !== 1 || ws.op !== "create") fail('workspace on an intent is {op: "create"}, on a bot\'s proposal of a new workspace only'); }
  else if (e.kind === "reply") {
    if (e.role !== "human") fail("workspace on a reply is a human's ruling only: a bot never confirms a workspace");
    checkKeys(ws, WS_VERDICT, null, "workspace on a reply is {verdict: confirm|decline, of: <proposal event id>}");
    if ((ws.verdict !== "confirm" && ws.verdict !== "decline") || !isText(ws.of)) fail("workspace on a reply is {verdict: confirm|decline, of: <proposal event id>}");
  } else fail("workspace is set on intent, reply, workspace_hold and workspace_ready events only");
}

const OBSERVE_KINDS = new Set(["observe_ok", "observe_drift"]), OBSERVE_FIELDS = ["head", "summary", "dead_end", "witness", "url"], OBSERVED_HEAD = /^[0-9a-z]{7,64}$/i;
const holdsList = (v) => Array.isArray(v) || (isObj(v) && Object.values(v).some(holdsList));
export const setpointProblem = (v) => (isSetpoint(v) ? null : "setpoint is a non-blank string of at most " + SETPOINT_CHARS + " characters");
export const observeWindowProblem = (v) => (isObserveWindow(v) ? null : "observe_window_s is a whole number of seconds in " + OBSERVE_WINDOW.join(".."));
export function witnessProblem(v) {
  if (!isObj(v) || holdsList(v)) return "witness is a JSON object of aggregates: no array at any depth, so no raw rows reach the ledger";
  return utf8Bytes(JSON.stringify(v)) > WITNESS_BYTES ? "witness is at most " + WITNESS_BYTES + " bytes of JSON" : null;
}
function checkObserve(e) {
  if (e.setpoint !== undefined || e.observe_window_s !== undefined) {
    if (e.setpoint === undefined || (e.kind !== "intent" && e.kind !== "verify")) fail("setpoint is set on intent and verify events only, and observe_window_s next to it");
    if (e.kind === "verify" && e.observe_window_s !== undefined) fail("observe_window_s is set on intent events only");
    const no = setpointProblem(e.setpoint) ?? (e.observe_window_s === undefined ? null : observeWindowProblem(e.observe_window_s));
    if (no) fail(no);
  }
  if (!OBSERVE_KINDS.has(e.kind)) { for (const k of OBSERVE_FIELDS) if (e[k] !== undefined) fail(k + " is set on observe_ok and observe_drift events only"); return; }
  if (typeof e.head !== "string" || !OBSERVED_HEAD.test(e.head)) fail(e.kind + " names the head it observed: 7 to 64 letters and digits");
  if (!isText(e.summary) || e.summary.length > OBSERVE_SUMMARY_CHARS) fail(e.kind + " carries a summary of 1 to " + OBSERVE_SUMMARY_CHARS + " characters");
  if (e.dead_end !== undefined && (e.kind !== "observe_drift" || !isText(e.dead_end))) fail("dead_end is a non-empty string, on observe_drift events only");
  if (e.url !== undefined && !isText(e.url)) fail("url is a non-empty string when set");
  const no = e.witness === undefined ? null : witnessProblem(e.witness);
  if (no) fail(no);
}

const WORDS_REF = new Set(["sha256", "bytes"]), LIMIT_ADD = new Set(["op", "root", "text"]), LIMIT_DROP = new Set(["op", "of", "root", "text"]);
function checkWords(e) {
  if (e.words === undefined) return;
  const msg = "words is {sha256, bytes} of a stored text, or {none: true}, on a human's or lead's intent and on dispatch events only";
  if ((e.kind !== "intent" && e.kind !== "dispatch") || e.role === "bot" || !isObj(e.words)) fail(msg);
  if (Object.keys(e.words).join() === "none" && e.words.none === true) return;
  checkKeys(e.words, WORDS_REF, null, msg);
  if (!SHA64.test(e.words.sha256) || !Number.isInteger(e.words.bytes) || e.words.bytes < 1) fail(msg);
}
function checkLimit(e) {
  if (e.limit === undefined) return;
  const l = e.limit, msg = "limit is {op: add, root, text, until?} or {op: drop, of, root, text}, on a lead's awaiting_approval question or a human's decision only";
  if (!(e.kind === "blocked" && e.blocked_kind === "awaiting_approval" && e.role === LEAD_ROLE) && !(e.kind === "decision" && e.role === "human")) fail(msg);
  checkKeys(l, l?.op === "drop" ? LIMIT_DROP : LIMIT_ADD, l?.op === "drop" ? null : new Set(["until"]), msg);
  if (!["add", "drop"].includes(l.op) || !isText(l.root) || !isText(l.text) || (l.op === "drop" && !isText(l.of)) || (l.until !== undefined && (!isText(l.until) || Number.isNaN(Date.parse(l.until))))) fail(msg);
}

export function checkEvent(e) {
  if (!isText(e.id)) fail("id required");
  if (!isText(e.ts) || (!ISO_FAST.test(e.ts) && Number.isNaN(Date.parse(e.ts)))) fail("ts must be an ISO time");
  if (!KIND_SET.has(e.kind)) fail("kind must be one of " + KINDS.join("|"));
  e.role = storedRole(e.role);
  if (!ROLE_SET.has(e.role)) fail("role must be one of " + ROLES.map(shownRole).join("|"));
  if (!isText(e.repo)) fail("repo required");
  if (!isText(e.author)) fail("author required");
  if (REPO_KINDS.has(e.kind) ? e.thread !== null : e.kind !== "verify" && !isText(e.thread)) fail(e.kind + (REPO_KINDS.has(e.kind) ? " is about a repo and takes no thread" : " needs a thread"));
  if (e.kind === "verify" && e.thread !== null && !isText(e.thread)) fail("a verify's thread is null or a thread id");
  if (SYSTEM_KINDS.has(e.kind) && e.role !== "system") fail(e.kind + " is written by the system only");
  if (e.role === "bot") {
    if (!BOT_KINDS.has(e.kind)) fail("a bot writes reply, decision or intent only, not " + e.kind);
    if (!BOT_AUTHOR.test(e.author) || e.terminal !== null) fail("a bot writes as bot:<id>, from no terminal");
    for (const k of ["approval_of", "approved_head", "approve", "tier", "owns", "rethink", "dead_ends", "attempt"]) if (e[k] !== undefined) fail("a bot's event carries no " + k + ": only a human approves");
  }
  if (!isTextOrNull(e.thread) || !isTextOrNull(e.parent_thread) || !isTextOrNull(e.terminal) || !isTextOrNull(e.idempotency_key) || !isTextOrNull(e.body)) fail("thread, parent_thread, terminal, idempotency_key, body are string|null");
  if (!Array.isArray(e.needs) || !e.needs.every(isText)) fail("needs must be string[]");
  if ((e.kind === "intent") !== isText(e.title)) fail("title is set on intent events and only there");
  if (e.kind !== "intent" && e.needs.length) fail("needs are set on intent events only");
  if (e.kind !== "intent" && e.kind !== "reparent" && e.parent_thread !== null) fail("parent_thread is set on intent and reparent events only");
  if ((e.kind === "blocked") !== (e.blocked_kind !== null)) fail("blocked_kind is set on blocked events and only there");
  if (e.blocked_kind !== null && !BLOCKED_SET.has(e.blocked_kind)) fail("blocked_kind must be " + BLOCKED_KINDS.join("|"));
  e.body_ref ??= null; e.successor ??= null; e.options ??= null;
  if (e.body_ref !== null) {
    checkKeys(e.body_ref, BR_REQ, null, "body_ref must be {sha256, bytes} next to a preview body, or null");
    if (!SHA64.test(e.body_ref.sha256) || !Number.isInteger(e.body_ref.bytes) || e.body_ref.bytes < 1 || !isText(e.body)) fail("body_ref must be {sha256, bytes} next to a preview body, or null");
  }
  if (e.options !== null) {
    const msg = "options must be [{label, recommended}] with at most one recommended, or null";
    if (!Array.isArray(e.options) || !e.options.length) fail(msg);
    let recs = 0;
    for (const o of e.options) { checkKeys(o, OPT_REQ, null, msg); if (!isText(o.label) || typeof o.recommended !== "boolean" || (o.recommended && ++recs > 1)) fail(msg); }
    if (e.kind !== "blocked") fail("options are set on blocked events only");
  }
  if (e.dead_ends !== undefined && (!Array.isArray(e.dead_ends) || !e.dead_ends.length || !e.dead_ends.every(isText))) fail("dead_ends must be a non-empty string[] when set");
  if (e.tier !== undefined && (e.kind !== "intent" || !AUTO_TIERS.includes(e.tier))) fail("tier is " + AUTO_TIERS.join("|") + ", on intent events only");
  if (e.owns !== undefined && (e.kind !== "intent" || !Array.isArray(e.owns) || !e.owns.length || !e.owns.every(isText))) fail("owns is a non-empty string[], on intent events only");
  if (e.attempt !== undefined && !isText(e.attempt)) fail("attempt is a non-empty string when set");
  if (e.branch !== undefined && (e.kind !== "dispatch" || !isText(e.branch))) fail("branch is a non-empty string, on dispatch events only");
  if (e.gate !== undefined && ((e.kind !== "attempt_fail" && e.kind !== "attempt_bounce") || !isText(e.gate))) fail("gate is a non-empty string, on attempt_fail and attempt_bounce events only");
  if (e.kind === "attempt_bounce" && (!isText(e.attempt) || !isText(e.gate))) fail("attempt_bounce names its attempt and gate");
  if (e.blocked_head !== undefined && (e.kind !== "blocked" || !isText(e.blocked_head))) fail("blocked_head is a non-empty string, on blocked events only");
  if (e.approval_of !== undefined && (e.kind !== "reply" || e.role !== "human" || !isText(e.approval_of))) fail("approval_of is a non-empty string, on a human reply only");
  if (e.approved_head !== undefined && (e.approval_of === undefined || !isText(e.approved_head))) fail("approved_head is a non-empty string, next to approval_of only");
  if (e.approve !== undefined && (e.approve !== true || e.approval_of === undefined)) fail("approve is true, next to approval_of only");
  if (e.to_bot !== undefined && (e.to_bot !== true || e.kind !== "reply" || e.role !== LEAD_ROLE)) fail("to_bot is true, on a lead's reply only");
  if (e.rethink !== undefined && ((e.kind !== "reply" && e.kind !== "decision" && e.kind !== "dispatch") || e.role !== LEAD_ROLE || !isText(e.rethink))) fail("rethink is a non-empty string, on a lead's reply, decision or dispatch only");
  if ((e.kind === "proof") !== (e.proof !== undefined) || (e.proof !== undefined && (!isObj(e.proof) || !isText(e.proof.branch) || !isText(e.proof.head) || !isText(e.attempt)))) fail("proof is {branch, head, ...} with an attempt, on proof events and only there");
  if ((e.kind === "supersede") !== isText(e.successor)) fail("successor is set on supersede events and only there");
  checkWorkspace(e);
  checkUsage(e);
  checkObserve(e);
  checkWords(e);
  checkLimit(e);
  if (e.checkpoint !== undefined && (e.kind !== "attempt_fail" || !isText(e.checkpoint) || utf8Bytes(e.checkpoint) > CHECKPOINT_BYTES)) fail("checkpoint is a non-empty string of at most " + CHECKPOINT_BYTES + " bytes, on attempt_fail events only");
  if (e.evidence !== null) {
    checkKeys(e.evidence, EV_REQ, EV_OPT, "evidence keys must be exactly cmd, exit, head, summary, and an optional url, tree or basis");
    if ("url" in e.evidence && !isText(e.evidence.url)) fail("evidence.url is a non-empty string when set");
    if ("basis" in e.evidence && (e.kind !== "verify" || !["contract", "own"].includes(e.evidence.basis))) fail("evidence.basis says whose command a verify ran: contract or own, on verify events only");
    if ("tree" in e.evidence && (e.kind !== "verify" || !isText(e.evidence.tree))) fail("evidence.tree is the commit a verify ran on: a non-empty string, on verify events only");
    if (!isTextOrNull(e.evidence.cmd) || !isIntOrNull(e.evidence.exit) || !isTextOrNull(e.evidence.head) || !isTextOrNull(e.evidence.summary)) fail("evidence field types: cmd string|null, exit int|null, head string|null, summary string|null");
  }
  if (e.kind === "verify" && (!e.evidence || !isText(e.evidence.head) || !isText(e.evidence.cmd) || e.evidence.exit === null)) fail("verify needs evidence with cmd, exit and head");
  if ((e.kind === "dispatch") !== (e.assignee !== null)) fail("assignee is set on dispatch events and only there");
  if (e.assignee !== null) {
    const a = e.assignee, msg = "assignee must be {worker, terminal|null, runtime?: hc|rex, worktree?: path}";
    checkKeys(a, AS_REQ, AS_OPT, msg);
    if (!isText(a.worker) || !isTextOrNull(a.terminal) || (a.runtime !== undefined && a.runtime !== "hc" && a.runtime !== "rex") || (a.worktree !== undefined && !isText(a.worktree))) fail(msg);
  }
  return e;
}

export function makeEvent(input, now = Date.now()) {
  const extra = Object.keys(input).filter((k) => !FIELD_SET.has(k));
  if (extra.length) fail("unknown fields: " + extra.join(", "));
  const event = Object.fromEntries(FIELDS.map((k) => [k, input[k] ?? (k === "needs" ? [] : null)]));
  for (const k of OPTIONAL_FIELDS) if (input[k] != null) event[k] = input[k];
  event.id ??= newEventId(now); event.ts ??= new Date(now).toISOString();
  return checkEvent(event);
}

const HEAD = "SELECT seq, id FROM events ORDER BY seq DESC LIMIT 1";
const parsed = (rows) => rows.map((r) => JSON.parse(r.payload));
const tailOf = (db) => (memoOf(db).tail ??= { seq: 0, id: null, events: [], foldedAt: undefined, snaps: [] });
function eventsOf(db) {
  const tail = tailOf(db), head = db.query(HEAD).get();
  if ((head?.id ?? null) === tail.id) return tail.events;
  if (tail.id !== null && db.query("SELECT id FROM events WHERE seq = ?").get(tail.seq)?.id !== tail.id) Object.assign(tail, { seq: 0, id: null, events: [] });
  if (!head) return tail.events;
  const fresh = parsed(db.query("SELECT payload FROM events WHERE seq > ? ORDER BY seq").all(tail.seq));
  return Object.assign(tail, head, { events: [...tail.events, ...fresh] }).events;
}
function threadsOf(db) {
  const tail = tailOf(db), at = db.query(HEAD).get()?.id ?? null;
  if (tail.foldedAt !== at) {
    const held = new Map(tail.snaps.map((s) => [s.thread, s]));
    tail.snaps = foldCurrent(db)
      ? db.query("SELECT thread, snapshot FROM threads ORDER BY rowid").all().map((r) => { const s = held.get(r.thread); return s?.text === r.snapshot ? s : { thread: r.thread, text: r.snapshot, snap: JSON.parse(r.snapshot) }; })
      : foldThreads(eventsOf(db)).map((snap) => ({ thread: snap.thread, text: null, snap }));
    tail.foldedAt = at;
  }
  return tail.snaps.map((s) => ({ ...s.snap }));
}
function threadOf(db, id) {
  if (!foldCurrent(db)) return threadsOf(db).find((t) => t.thread === id) ?? null;
  const row = db.query("SELECT snapshot FROM threads WHERE thread = ?").get(id);
  return row ? JSON.parse(row.snapshot) : null;
}
function lsSql(db, { filter = "current", repo = null, liveIds = [], limit = 0 } = {}) {
  if (!FILTERS[filter]) usage("filter must be one of " + Object.keys(FILTERS).join("|"));
  if (!foldCurrent(db)) {
    const snaps = threadsOf(db), liveSet = new Set(liveIds);
    for (const t of snaps) if (!t.retired && !t.blocked_kind && t.terminal && liveSet.has(t.terminal)) t.status = "LIVE:" + t.terminal;
    const all = selectThreads(snaps, { filter, repo });
    const retiredHidden = filter === "all" ? 0 : snaps.filter((t) => (!repo || t.repo === repo) && t.retired).length;
    return { rows: limit > 0 ? all.slice(0, limit) : all, total: all.length, retiredHidden };
  }
  const retiredHidden = filter === "all" ? 0 : db.query("SELECT COUNT(*) AS n FROM threads WHERE (?1 IS NULL OR repo = ?1) AND retired = 1").get(repo).n;
  const termExpr = "json_extract(snapshot, '$.terminal')";
  const placeholders = liveIds.map(() => "?").join(",");
  const hasLive = liveIds.length > 0;
  if (filter === "live" && !hasLive) return { rows: [], total: 0, retiredHidden };

  const conds = [], params = [];
  if (repo !== null) { conds.push("repo = ?"); params.push(repo); }
  if (filter !== "all") conds.push("retired = 0");
  if (filter === "open") {
    if (hasLive) { conds.push(`(status NOT LIKE 'VERIFIED%' OR (blocked_kind IS NULL AND ${termExpr} IN (${placeholders})))`); params.push(...liveIds); }
    else conds.push("status NOT LIKE 'VERIFIED%'");
  } else if (filter === "blocked") {
    conds.push("blocked_kind IS NOT NULL");
  } else if (filter === "live") {
    conds.push("blocked_kind IS NULL");
    conds.push(`${termExpr} IN (${placeholders})`);
    params.push(...liveIds);
  } else if (filter === "ready") {
    conds.push("status = 'OPEN'");
    conds.push("json_extract(snapshot, '$.shell') = 0");
    conds.push("json_array_length(json_extract(snapshot, '$.needs_open')) = 0");
  } else if (filter === "stale") {
    conds.push("status = 'STALE'");
    if (hasLive) { conds.push(`(${termExpr} IS NULL OR ${termExpr} NOT IN (${placeholders}))`); params.push(...liveIds); }
  }
  const where = conds.length ? " WHERE " + conds.join(" AND ") : "";
  const total = db.query("SELECT COUNT(*) AS n FROM threads" + where).get(...params).n;
  if (!total) return { rows: [], total: 0, retiredHidden };

  const liveWhen = hasLive ? `WHEN blocked_kind IS NULL AND ${termExpr} IN (${placeholders}) THEN 1` : "";
  const rankExpr = `CASE WHEN retired = 1 THEN 4 WHEN blocked_kind IS NOT NULL THEN 0 ${liveWhen} WHEN verified = 1 AND observing = 0 THEN 3 ELSE 2 END`;
  const orderParams = [...params, ...(hasLive ? liveIds : []), ...(limit > 0 ? [limit] : [])];
  const sql = `SELECT snapshot FROM threads${where} ORDER BY ${rankExpr} ASC, updated DESC, rowid ASC${limit > 0 ? " LIMIT ?" : ""}`;
  return { rows: db.query(sql).all(...orderParams).map((r) => JSON.parse(r.snapshot)), total, retiredHidden };
}

function briefRowsSql(db, { repo = null, after = null } = {}) {
  if (foldCurrent(db)) {
    return db.query("SELECT t.snapshot, e.id AS cursor FROM threads t LEFT JOIN events e ON e.seq = t.last_seq WHERE (?1 IS NULL OR t.repo = ?1) AND (?2 IS NULL OR t.last_seq > ?2) ORDER BY t.rowid")
      .all(repo, after)
      .map((r) => ({ snap: JSON.parse(r.snapshot), cursor: r.cursor }));
  }
  const events = eventsOf(db), cursor = new Map(), lastSeq = new Map();
  events.forEach((e, i) => { if (e.thread) { cursor.set(e.thread, e.id); lastSeq.set(e.thread, i + 1); } });
  return threadsOf(db)
    .filter((t) => (!repo || t.repo === repo) && (after === null || (lastSeq.get(t.thread) ?? 0) > after))
    .map((snap) => ({ snap, cursor: cursor.get(snap.thread) ?? null }));
}

const one = (row) => (row ? JSON.parse(row.payload) : null);
function verifiesOf(db, repos) {
  if (!repos.length) return [];
  if (foldCurrent(db)) return db.query("SELECT seq, id, repo, thread, head, exit, ts, cmd FROM verifies WHERE repo IN (" + repos.map(() => "?").join(",") + ") ORDER BY seq").all(...repos);
  const set = new Set(repos);
  return eventsOf(db).flatMap((e, i) => (e.kind === "verify" && set.has(e.repo) ? [{ seq: i + 1, id: e.id, repo: e.repo, thread: e.thread ?? null, head: e.evidence.head, exit: e.evidence.exit, ts: e.ts, cmd: e.evidence.cmd }] : []));
}
function failedVerifiesOf(db, repo, head) {
  const same = (h) => h === head || sameHead(h, head);
  const evidence = db.query("SELECT seq, json_extract(payload, '$.evidence.head') AS head FROM events WHERE kind = 'evidence' AND repo = ? AND json_extract(payload, '$.evidence.head') IS NOT NULL ORDER BY seq DESC").all(repo).find((e) => same(e.head));
  return verifiesOf(db, [repo]).filter((v) => v.exit !== 0 && v.seq > (evidence?.seq ?? 0) && same(v.head));
}
const viewOf = (db) => ({
  db,
  seq: () => db.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get().seq,
  tail: () => { const head = db.query(HEAD).get(); return { id: head?.id ?? null, n: head?.seq ?? 0 }; },
  seqOf: (id) => db.query("SELECT seq FROM events WHERE id = ?").get(id)?.seq ?? null,
  idAt: (seq) => db.query("SELECT id FROM events WHERE seq = ?").get(seq)?.id ?? null,
  event: (id) => one(db.query("SELECT payload FROM events WHERE id = ?").get(id)),
  keyed: (key) => one(db.query("SELECT payload FROM events WHERE idempotency_key = ?").get(key)),
  events: () => eventsOf(db),
  since: (seq, repo) => parsed(repo === undefined ? db.query("SELECT payload FROM events WHERE seq > ? ORDER BY seq").all(seq) : db.query("SELECT payload FROM events WHERE repo = ? AND seq > ? ORDER BY seq").all(repo, seq)),
  timeline: (thread, after = 0, upto = Number.MAX_SAFE_INTEGER) => parsed(db.query("SELECT payload FROM events WHERE thread = ? AND seq > ? AND seq <= ? ORDER BY seq").all(thread, after, upto)),
  trail: (thread) => parsed(db.query("SELECT payload FROM events WHERE thread = ?1 OR (kind = 'verify' AND thread IS NULL) ORDER BY seq").all(thread)),
  threads: () => threadsOf(db),
  thread: (id) => threadOf(db, id),
  repos: () => (foldCurrent(db) ? db.query("SELECT DISTINCT repo FROM threads").values().flat() : [...new Set(threadsOf(db).map((t) => t.repo))]),
  repoThreads: (repo) => (foldCurrent(db) ? db.query("SELECT snapshot FROM threads WHERE repo = ? ORDER BY rowid").all(repo).map((r) => JSON.parse(r.snapshot)) : threadsOf(db).filter((t) => t.repo === repo)),
  repoDeadEndCandidates: (repo) => (foldCurrent(db) ? db.query("SELECT data FROM threads_raw WHERE repo = ? AND json_array_length(json_extract(data, '$.dead_ends')) > 0 ORDER BY rowid").all(repo).map((r) => JSON.parse(r.data)) : threadsOf(db).filter((t) => t.repo === repo && t.dead_ends?.length)),
  lsLiveCandidates: (repo = null) => (foldCurrent(db) ? db.query("SELECT snapshot FROM threads WHERE (?1 IS NULL OR repo = ?1) AND retired = 0 AND blocked_kind IS NULL AND json_extract(snapshot, '$.terminal') IS NOT NULL").all(repo).map((r) => JSON.parse(r.snapshot)) : liveCandidates(threadsOf(db)).filter((t) => !repo || t.repo === repo)),
  ls: (opts) => lsSql(db, opts),
  briefRows: (opts) => briefRowsSql(db, opts),
  verifiesIn: (repos) => verifiesOf(db, repos),
  failedVerifies: (repo, head) => failedVerifiesOf(db, repo, head),
  threadEventsWithSeq: (thread) => db.query("SELECT seq, payload FROM events WHERE thread = ? ORDER BY seq").all(thread).map((r) => ({ seq: r.seq, event: JSON.parse(r.payload) })),
  limitEvents: () => parsed(db.query("SELECT payload FROM events WHERE thread IN (SELECT thread FROM events WHERE kind IN ('blocked', 'decision') AND json_extract(payload, '$.limit') IS NOT NULL) ORDER BY seq").all()),
  search: (query, opts) => searchFts(db, query, opts),
});
const none = () => null, empty = () => [];
const VOID = { db: null, seq: () => 0, tail: () => ({ id: null, n: 0 }), seqOf: none, idAt: none, event: none, keyed: none, events: empty, since: empty, timeline: empty, trail: empty, threads: empty, thread: none, repos: empty, repoThreads: empty, repoDeadEndCandidates: empty, lsLiveCandidates: empty, ls: () => ({ rows: [], total: 0, retiredHidden: 0 }), briefRows: empty, verifiesIn: empty, failedVerifies: empty, threadEventsWithSeq: empty, limitEvents: empty, search: () => ({ hits: [], total: 0 }) };
export const look = (path, fn) => readTx(path, (db) => fn(db ? viewOf(db) : VOID));
export const readEvents = (path) => look(path, (feed) => feed.events());
export const readThreads = (path) => look(path, (feed) => feed.threads());
export const readFeed = (path) => look(path, (feed) => ({ events: feed.events(), threads: feed.threads() }));
export const readThread = (path, id) => look(path, (feed) => feed.thread(id));
export const feedSeq = (path) => readTx(path, (db) => db?.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get().seq ?? 0);

export const WAKE = "deliver.wake";
export function ringDeliverer(path) { if (process.platform === "win32") try { writeFileSync(join(dirname(path), WAKE), crypto.randomUUID()); } catch {} }
export function commitEvents(path, build) {
  const db = openDb(path);
  const done = writeTx(db, () => {
    const made = build(viewOf(db));
    if (!Array.isArray(made)) throw new TypeError("a build returns its events as an array, with no await inside the write transaction");
    const events = made.map(checkEvent);
    return { events, changes: events.length ? recordEvents(db, events) : [] };
  });
  if (done.events.length) ringDeliverer(path);
  return done;
}
export const appendEvents = (path, build) => commitEvents(path, build).events;
export function appendEvent(path, idempotencyKey, build, { scope = null, same = null } = {}) {
  const key = idempotencyKey && scope ? scope + ":" + idempotencyKey : idempotencyKey;
  let existing = null;
  const { events: [event], changes } = commitEvents(path, (feed) => {
    existing = key ? feed.keyed(key) : null;
    return existing ? [] : [build(feed, key)];
  });
  if (!existing) return { event, duplicate: false, changes };
  return same && !same(existing) ? { event: existing, duplicate: false, conflict: true, changes } : { event: existing, duplicate: true, changes };
}

export const sha256 = (data) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
export function preview(text, lines, chars) {
  const cut = [...text.split("\n").slice(0, lines).join("\n")].slice(0, chars).join("");
  return cut === text ? text : cut.trimEnd() + " …";
}
export function storeBlob({ db }, text) {
  const sha = sha256(text);
  db.query("INSERT OR IGNORE INTO blobs(sha, body) VALUES (?, ?)").run(sha, text);
  return { sha256: sha, bytes: Buffer.byteLength(text) };
}
export function externalize(feed, fields) {
  const bytes = fields.body ? Buffer.byteLength(fields.body) : 0;
  return bytes <= INLINE_BYTES ? fields : { ...fields, body: preview(fields.body, 6, 280), body_ref: storeBlob(feed, fields.body) };
}
function readBlob(path, sha, what) {
  const body = readTx(path, (db) => db?.query("SELECT body FROM blobs WHERE sha = ?").get(sha)?.body);
  if (body === undefined) throw new Exit(1, what + " is missing: no blob " + sha + " in " + path);
  if (sha256(body) !== sha) throw new Exit(1, what + " fails its sha256: blob " + sha + " in " + path);
  return body;
}
export const fullBody = (path, e) => (e.body_ref ? readBlob(path, e.body_ref.sha256, "body of " + e.id) : e.body);
export const storedWords = (path, events) => wordsOf(events).map((e) => ({ text: readBlob(path, e.words.sha256, "the user's words of " + e.id), sha: e.words.sha256, event: e.id, ts: e.ts }));
export const threadWords = (path, thread) => storedWords(path, look(path, (feed) => feed.timeline(thread)));
export const bodyOrPreview = (path, e) => { try { return fullBody(path, e); } catch (err) { if (err instanceof Exit && err.exit === 1) return e.body; throw err; } };

export const parseDuration = (s) => { const m = /^([1-9]\d*)([mhd])$/.exec(s ?? ""); return m ? Number(m[1]) * { m: 60e3, h: 3600e3, d: 86400e3 }[m[2]] : null; };
export function pruneCandidates(snapshots, { repo = null, olderThan, now = Date.now() }) {
  const picked = new Set(snapshots.filter((t) => !t.retired && (!repo || t.repo === repo) && (t.status === "OPEN" || t.status === "STALE") && now - Date.parse(t.updated) > olderThan).map((t) => t.thread));
  for (let changed = true; changed;) {
    changed = false;
    for (const t of snapshots) if (!t.retired && !picked.has(t.thread)) for (const id of [t.parent_thread, ...t.needs]) if (picked.delete(id)) changed = true;
  }
  return sortThreads(snapshots.filter((t) => picked.has(t.thread)));
}

export const liveCandidates = (snapshots) => snapshots.filter((t) => t.terminal && !t.blocked_kind);
const RANK = ({ status, retired }) => (retired ? 4 : status.startsWith("BLOCKED") ? 0 : status.startsWith("LIVE") ? 1 : status.startsWith("VERIFIED") ? 3 : 2);
export const sortThreads = (snapshots) => [...snapshots].sort((a, b) => RANK(a) - RANK(b) || (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
export const FILTERS = { all: () => true, current: (t) => !t.retired, open: (t) => !t.retired && !t.status.startsWith("VERIFIED"), ready: isReady, stale: isStale, blocked: (t) => t.status.startsWith("BLOCKED"), live: isLive };
export function selectThreads(snapshots, { filter = "current", repo = null } = {}) {
  if (!FILTERS[filter]) usage("filter must be one of " + Object.keys(FILTERS).join("|"));
  return sortThreads(snapshots).filter((t) => (!repo || t.repo === repo) && FILTERS[filter](t));
}
export function relTime(ts, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  return s < 60 ? "now" : s < 3600 ? Math.floor(s / 60) + "m" : s < 172800 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d";
}
export function fmtElapsed(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  return m < 1 ? "<1m" : m < 60 ? m + "m" : Math.floor(m / 60) + "h" + (m % 60 ? (m % 60) + "m" : "");
}
export const repoOfCwd = (cwd, repos) => (cwd ?? "").split(process.platform === "win32" ? /[\\/]/ : "/").reverse().find((s) => repos.has(s)) ?? null;
export function staleApproval(t, forEvent = null, forHead = null) {
  if (forEvent && t.blocked_event_id !== forEvent) return "approval stale: " + t.thread + (t.blocked_event_id ? " now asks " + t.blocked_event_id : " asks nothing now") + ", not " + forEvent;
  if (forHead && !sameHead(t.blocked_head, forHead)) return "approval stale: " + t.thread + " asks about " + (t.blocked_head ? shortHead(t.blocked_head) : "no head") + ", not " + shortHead(forHead);
  return null;
}
