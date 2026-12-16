import { openSync, closeSync, readSync, writeSync, readFileSync, statSync, mkdirSync, existsSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { makeRuntime, runtimeOf, spawnExec } from "./runtime.js";
import { enqueueNotification, recordRawSend, serveAlive, wasRawSent } from "./notify-queue.js";
import { withFileLock } from "./lock.js";
import { IS_WIN, homeDir, DOC_EXTS, PIC_EXTS, resolveWinSpawn, whichBin, selfLaunchArgv, validateOpenCheckPath, openSafeLocalFile, atomicReplace } from "./platform.js";
import { pinArtifacts, hrefOf, clip, oneLine, buildOkr, markOf, isLive, isReady, isStale } from "../mods/spec01-panel/panel.js";

export { pinArtifacts, hrefOf, clip };
// The lead's role is stored as "orchestrator", the value every log already holds and every older reader knows (one it does not
// know makes it drop the whole event). "lead" is the name people use: taken wherever a role is given or read, and shown.
export const ROLES = ["orchestrator", "worker", "human", "system"], LEAD_ROLE = "orchestrator";
export const storedRole = (r) => (r === "lead" ? LEAD_ROLE : r);
export const shownRole = (r) => (r === LEAD_ROLE ? "lead" : r);
export const KINDS = ["intent", "dispatch", "progress", "evidence", "decision", "blocked", "reply", "verify", "withdraw", "supersede", "reparent"];
export const RETIRE_KINDS = ["withdraw", "supersede"];
export const BLOCKED_KINDS = ["needs_input", "awaiting_approval"];
export const FIELDS = ["id", "ts", "thread", "parent_thread", "needs", "repo", "author", "role", "terminal", "kind", "blocked_kind", "idempotency_key", "title", "body", "body_ref", "evidence", "assignee", "successor", "options"];
export const SPARSE = ["goal"];
export const INLINE_BYTES = 1024, OKR_CAP = 3, BRIEF_BYTES = 3072, SHOW_TAIL = 3, IDLE_MS = 3600e3;
export const BRIEF_HINT = "L1: loomr show <T> --since <cursor> · L2: loomr body <event_id>";
export const DEFAULT_FILE = join(homeDir(process.env), "loomr", ".state", "feed-v2.jsonl");

const ROLE_SET = new Set(ROLES), KIND_SET = new Set(KINDS), RETIRE_SET = new Set(RETIRE_KINDS), BLOCKED_SET = new Set(BLOCKED_KINDS);
// Only these answer a blocked question; progress (a note), evidence and intent leave it in the Inbox. A passing verify of the
// evidence head written after the blocked also clears it (finalizeFold).
const UNBLOCK_SET = new Set(["reply", "decision", "dispatch", "withdraw", "supersede"]);
const FIELD_SET = new Set([...FIELDS, ...SPARSE]);
const ISO_FAST = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?Z$/;
const SHA64 = /^[0-9a-f]{64}$/, LINK = /https?:\/\/[^\s"'<>()[\]{}，。、；！？]+/i;

export class Exit extends Error { constructor(code, message, usage = false) { super(message); this.exit = code; this.usage = usage; } }
const fail = (m) => { throw new Exit(2, m); };
const usage = (m) => { throw new Exit(2, m, true); };

export const newEventId = (now = Date.now()) => "e" + now.toString(36) + [...crypto.getRandomValues(new Uint8Array(3))].map((b) => b.toString(16).padStart(2, "0")).join("");
const isText = (v) => typeof v === "string" && v.length > 0;
const isTextOrNull = (v) => v === null || typeof v === "string";
const isIntOrNull = (v) => v === null || Number.isInteger(v);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Zero-allocation object shape check: exact required keys + allowed optional keys.
function checkKeys(o, req, opt, msg) {
  if (!isObj(o)) fail(msg);
  let n = 0;
  for (const k in o) { if (req.has(k)) n++; else if (!opt?.has(k)) fail(msg); }
  if (n !== req.size) fail(msg);
}
const EV_REQ = new Set(["cmd", "exit", "head", "summary"]), EV_OPT = new Set(["url"]);
const AS_REQ = new Set(["worker", "terminal"]), AS_OPT = new Set(["runtime", "worktree"]);
const BR_REQ = new Set(["sha256", "bytes"]), OPT_REQ = new Set(["label", "recommended"]);

export function checkEvent(e) {
  if (!isText(e.id)) fail("id required");
  if (!isText(e.ts) || (!ISO_FAST.test(e.ts) && Number.isNaN(Date.parse(e.ts)))) fail("ts must be an ISO time");
  if (!KIND_SET.has(e.kind)) fail("kind must be one of " + KINDS.join("|"));
  e.role = storedRole(e.role);
  if (!ROLE_SET.has(e.role)) fail("role must be one of " + ROLES.map(shownRole).join("|"));
  if (!isText(e.repo)) fail("repo required");
  if (!isText(e.author)) fail("author required");
  if (e.kind !== "verify" && !isText(e.thread)) fail(e.kind + " needs a thread");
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
  if ((e.kind === "supersede") !== isText(e.successor)) fail("successor is set on supersede events and only there");
  if ("goal" in e && (typeof e.goal !== "boolean" || (e.goal && (e.kind !== "intent" || e.parent_thread !== null)))) fail("goal is a boolean, true only on a top-level intent");
  if (e.evidence !== null) {
    checkKeys(e.evidence, EV_REQ, EV_OPT, "evidence keys must be exactly cmd, exit, head, summary, and an optional url");
    if ("url" in e.evidence && !isText(e.evidence.url)) fail("evidence.url is a non-empty string when set");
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
  for (const k of SPARSE) if (input[k] !== undefined && input[k] !== null) event[k] = input[k];
  event.id ??= newEventId(now); event.ts ??= new Date(now).toISOString();
  return checkEvent(event);
}

function parseInto(text, seenIds, seenKeys, out) {
  for (let pos = 0, len = text.length; pos < len;) {
    let nl = text.indexOf("\n", pos); if (nl < 0) nl = len;
    const line = text.slice(pos, nl).replace(/\r$/, "");
    if (line.length > 0) {
      let ev;
      try { ev = checkEvent(JSON.parse(line)); } catch { pos = nl + 1; continue; }
      if (!seenIds.has(ev.id) && (!ev.idempotency_key || !seenKeys.has(ev.idempotency_key))) {
        seenIds.add(ev.id); if (ev.idempotency_key) seenKeys.add(ev.idempotency_key); out.push(ev);
      }
    }
    pos = nl + 1;
  }
}
export function parseEvents(text) { const out = []; parseInto(text ?? "", new Set(), new Set(), out); return out; }

const FEED_CACHE = new Map(), DELTA_PARENT = new WeakMap(), FOLD_CACHE = new WeakMap(), SNAP_META = new WeakMap(), OKR_CACHE = new WeakMap(), EMPTY_SET = new Set();
export function feedStamp(path) {
  try { const st = statSync(path, { bigint: true }); return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`; }
  catch (err) { if (err.code === "ENOENT") return "0"; throw err; }
}
function readCachedSync(path) {
  let st;
  try { st = statSync(path, { bigint: true }); }
  catch (err) { if (err.code === "ENOENT") { FEED_CACHE.delete(path); return { events: [], size: 0n, endsWithNl: true }; } throw err; }
  const c = FEED_CACHE.get(path);
  if (c && c.ino === st.ino && c.size === st.size && c.mtimeNs === st.mtimeNs && c.ctimeNs === st.ctimeNs) return c;
  if (c && c.ino === st.ino && st.size > c.size && c.size > 0n && c.tail.length > 0 && c.endsWithNl) {
    const oldSize = Number(c.size), tLen = c.tail.length, want = tLen + (Number(st.size) - oldSize), buf = Buffer.allocUnsafe(want);
    const fd = openSync(path, "r");
    let got = 0;
    try { got = readSync(fd, buf, 0, want, oldSize - tLen); } finally { closeSync(fd); }
    if (got === want && buf.subarray(0, tLen).equals(c.tail)) {
      const added = [];
      parseInto(buf.subarray(tLen).toString("utf8"), c.seenIds, c.seenKeys, added);
      const events = added.length ? c.events.concat(added) : c.events;
      if (added.length) DELTA_PARENT.set(events, { prev: c.events, from: c.events.length });
      c.size = st.size; c.mtimeNs = st.mtimeNs; c.ctimeNs = st.ctimeNs; c.events = events;
      c.tail = Buffer.from(buf.subarray(Math.max(0, buf.length - 64))); c.endsWithNl = !c.tail.length || c.tail[c.tail.length - 1] === 10;
      return c;
    }
  }
  const buf = readFileSync(path), seenIds = new Set(), seenKeys = new Set(), events = [];
  parseInto(buf.toString("utf8"), seenIds, seenKeys, events);
  const tail = buf.length ? Buffer.from(buf.subarray(Math.max(0, buf.length - 64))) : Buffer.alloc(0);
  if (FEED_CACHE.size >= 16) FEED_CACHE.delete(FEED_CACHE.keys().next().value);
  const entry = { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, tail, endsWithNl: !tail.length || tail[tail.length - 1] === 10, seenIds, seenKeys, events };
  FEED_CACHE.set(path, entry);
  return entry;
}
export async function readEvents(path) { return readCachedSync(path).events; }

export const blobPath = (file, sha) => join(dirname(file), "blobs", sha);
const sha256 = (data) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
export function preview(text, lines, chars) {
  const cut = [...text.split("\n").slice(0, lines).join("\n")].slice(0, chars).join("");
  return cut === text ? text : cut.trimEnd() + " …";
}
export async function externalize(file, fields) {
  if (!fields.body || Buffer.byteLength(fields.body) <= INLINE_BYTES) return fields;
  const bytes = Buffer.from(fields.body), sha = sha256(bytes), path = blobPath(file, sha);
  if (!existsSync(path)) { mkdirSync(dirname(path), { recursive: true }); const tmp = path + "." + process.pid + ".tmp"; writeFileSync(tmp, bytes); atomicReplace(tmp, path); }
  return { ...fields, body: preview(fields.body, 6, 280), body_ref: { sha256: sha, bytes: bytes.length } };
}
export async function fullBody(file, e) {
  if (!e.body_ref) return e.body;
  const path = blobPath(file, e.body_ref.sha256), data = await Bun.file(path).bytes().catch(() => null);
  if (!data) throw new Exit(1, "body of " + e.id + " is missing at " + path);
  if (sha256(data) !== e.body_ref.sha256) throw new Exit(1, "body of " + e.id + " fails its sha256 at " + path);
  return new TextDecoder().decode(data);
}

export async function appendEvent(path, idempotencyKey, build) {
  return withFileLock(path, async (fd) => {
    const { events, size, endsWithNl } = readCachedSync(path);
    const existing = idempotencyKey && events.find((e) => e.idempotency_key === idempotencyKey);
    if (existing) return { event: existing, duplicate: true };
    const event = checkEvent(await build(events));
    writeSync(fd, (size > 0n && !endsWithNl ? "\n" : "") + JSON.stringify(event) + "\n");
    return { event, duplicate: false };
  });
}

export const shortHead = (h) => (h ?? "").slice(0, 7);
export const sameHead = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a)) && Math.min(a.length, b.length) >= 7;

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

const blankThread = (thread, e) => ({
  thread, status: "OPEN", repo: e.repo, title: null, goal: false, parent_thread: null, needs: [], needs_open: [], children: [],
  author: e.author, created: e.ts, updated: e.ts, events: 0, terminal: null, runtime: null, worker: null, worktree: null, dispatcher_terminal: null,
  blocked_kind: null, blocked_reason: null, blocked_options: null, blocked_at: null, dispatched_at: null, delivered_at: null, terminal_status: null, evidence_head: null, verified: false, verify: null, retired: null, needs_retired: {}, artifacts: [],
});

function foldOne(state, e) {
  if (e.kind === "verify") {
    let b = state.verifies.get(e.repo);
    if (!b) state.verifies.set(e.repo, (b = { list: [], byShort: new Map() }));
    const v = { id: e.id, ts: e.ts, head: e.evidence.head, exit: e.evidence.exit, cmd: e.evidence.cmd };
    state.seq.set(v, ++state.n);
    b.list.push(v); if (v.head.length >= 7) b.byShort.set(v.head.slice(0, 7), v);
    return;
  }
  let t = state.threads.get(e.thread);
  if (!t) state.threads.set(e.thread, (t = blankThread(e.thread, e)));
  t.events++; if (e.ts > t.updated) t.updated = e.ts;
  const k = e.kind;
  if (k === "intent") { t.title = e.title; t.goal = e.goal === true; t.repo = e.repo; t.parent_thread = e.parent_thread; t.needs = e.needs; t.author = e.author; t.created = e.ts; }
  else if (k === "dispatch") { const a = e.assignee; t.worker = a.worker; t.terminal = a.terminal; t.dispatched_at = e.ts; t.runtime = a.terminal ? a.runtime ?? runtimeOf(a.terminal) : null; if (a.worktree !== undefined) t.worktree = a.worktree; if (e.terminal != null) t.dispatcher_terminal = e.terminal; }
  else if (k === "reparent") t.parent_thread = e.parent_thread;
  else if (RETIRE_SET.has(k)) t.retired = { event: e.id, ts: e.ts, successor: e.successor };
  if (e.role !== "system") {
    if (k === "blocked") { t.blocked_kind = e.blocked_kind; t.blocked_reason = e.body; t.blocked_options = e.options; t.blocked_at = e.ts; state.seq.set(t, ++state.n); }
    else if (UNBLOCK_SET.has(k)) { t.blocked_kind = null; t.blocked_reason = null; t.blocked_options = null; }
    // Delivered: the worker's latest evidence with no dispatch or human reply after it.
    if (k === "evidence" && e.role === "worker") t.delivered_at = e.ts;
    else if (k === "dispatch" || (k === "reply" && e.role === "human")) t.delivered_at = null;
  }
  if (e.evidence) {
    if (e.evidence.head && e.repo === t.repo) t.evidence_head = e.evidence.head;
    const pin = artifactOf(e); if (pin) t.artifacts = pinArtifacts([pin, ...t.artifacts]);
  }
}

function finalizeFold(state) {
  const byId = new Map(), baseSnaps = [], indexById = new Map();
  for (const raw of state.threads.values()) {
    const t = { ...raw, children: [], needs_open: [], needs_retired: {}, verify: null, verified: false, shell: false };
    byId.set(t.thread, t); indexById.set(t.thread, baseSnaps.length); baseSnaps.push(t);
  }
  for (const t of baseSnaps) {
    const own = state.verifies.get(t.repo);
    if (own) {
      let hit = null;
      if (t.evidence_head && t.evidence_head.length >= 7) {
        const fast = own.byShort.get(t.evidence_head.slice(0, 7));
        hit = fast && sameHead(fast.head, t.evidence_head) ? fast : own.list.findLast((v) => sameHead(v.head, t.evidence_head));
      }
      t.verify = hit || own.list[own.list.length - 1] || null;
      t.verified = Boolean(t.evidence_head && t.verify?.exit === 0 && sameHead(t.evidence_head, t.verify.head));
      if (t.verified && t.blocked_kind && state.seq.get(t.verify) > state.seq.get(state.threads.get(t.thread))) { t.blocked_kind = null; t.blocked_reason = null; t.blocked_options = null; }
    }
    if (t.parent_thread) byId.get(t.parent_thread)?.children.push(t.thread);
  }
  for (const t of baseSnaps) {
    let hasKid = false;
    for (const id of t.children) if (!byId.get(id)?.retired) { hasKid = true; break; }
    t.shell = hasKid;
  }
  const seen = new Set();
  const rolled = (t) => {
    if (t.verified || seen.has(t.thread)) return t.verified;
    seen.add(t.thread);
    if (!t.goal && !t.retired && !t.blocked_kind && !t.worker && !t.evidence_head && t.shell) {
      let allOk = true;
      for (const id of t.children) { const c = byId.get(id); if (c && !c.retired && !rolled(c)) { allOk = false; break; } }
      t.verified = allOk;
    }
    return t.verified;
  };
  for (const t of baseSnaps) rolled(t);
  for (const t of baseSnaps) {
    t.status = threadStatus(t, EMPTY_SET);
    if (t.needs.length) {
      const open = [], ret = {};
      for (const k of t.needs) { const x = byId.get(k); if (!x?.verified) open.push(k); if (x?.retired) ret[k] = x.retired.successor; }
      t.needs_open = open; t.needs_retired = ret;
    }
  }
  return { baseSnaps, indexById };
}

const cloneSnaps = (base) => {
  const n = base.length, out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { ...base[i] };
  SNAP_META.set(out, { base, liveKey: "" });
  return out;
};
const isTrivialDelta = (state, e) => (e.kind === "progress" || e.kind === "reply" || e.kind === "decision") && !e.evidence && state.threads.has(e.thread) && !state.threads.get(e.thread).blocked_kind;

export function foldThreads(events) {
  const cached = FOLD_CACHE.get(events);
  if (cached && cached.len === events.length) return cloneSnaps(cached.baseSnaps);
  const delta = DELTA_PARENT.get(events), prev = delta && FOLD_CACHE.get(delta.prev);
  let state, baseSnaps, indexById;
  if (prev && prev.state.applied === delta.from) {
    state = prev.state;
    let trivial = true;
    for (let i = delta.from; i < events.length; i++) if (!isTrivialDelta(state, events[i])) { trivial = false; break; }
    for (let i = delta.from; i < events.length; i++) foldOne(state, events[i]);
    state.applied = events.length;
    if (trivial) {
      baseSnaps = prev.baseSnaps.slice(); indexById = prev.indexById;
      for (let i = delta.from; i < events.length; i++) {
        const idx = indexById.get(events[i].thread), raw = state.threads.get(events[i].thread);
        baseSnaps[idx] = { ...baseSnaps[idx], events: raw.events, updated: raw.updated, delivered_at: raw.delivered_at };
      }
    } else ({ baseSnaps, indexById } = finalizeFold(state));
  } else {
    state = { verifies: new Map(), threads: new Map(), applied: events.length, seq: new WeakMap(), n: 0 };
    for (let i = 0; i < events.length; i++) foldOne(state, events[i]);
    ({ baseSnaps, indexById } = finalizeFold(state));
  }
  FOLD_CACHE.set(events, { len: events.length, state, baseSnaps, indexById });
  return cloneSnaps(baseSnaps);
}

export function threadStatus(t, live) {
  if (t.retired) return t.retired.successor ? "SUPERSEDED:" + t.retired.successor : "WITHDRAWN";
  if (t.blocked_kind) return "BLOCKED:" + t.blocked_kind;
  if (t.terminal && live.has(t.terminal)) return "LIVE:" + t.terminal;
  if (t.verified) return "VERIFIED:" + (t.evidence_head ? shortHead(t.verify.head) : "children");
  return (t.evidence_head && t.verify) || t.terminal ? "STALE" : "OPEN";
}

// live: terminal ids (array or Set), or a Map id → runtime status (hc: working|idle|done|blocked|…, rex: null).
export function withStatus(snapshots, live = []) {
  const set = live instanceof Set || live instanceof Map ? live : live.length ? new Set(live) : EMPTY_SET;
  const stamp = (t, s) => { t.status = threadStatus(t, s); t.terminal_status = s instanceof Map && t.terminal ? s.get(t.terminal) ?? null : null; };
  const meta = SNAP_META.get(snapshots);
  if (meta) {
    if (set.size) {
      for (const t of snapshots) stamp(t, set);
      meta.liveKey = [...set].sort().join("\0");
    } else {
      if (meta.liveKey) for (const t of snapshots) stamp(t, EMPTY_SET);
      meta.liveKey = "";
    }
    return snapshots;
  }
  let byId = null;
  for (const t of snapshots) {
    stamp(t, set);
    if (!t.needs.length) { t.needs_open = []; t.needs_retired = {}; continue; }
    if (!byId) { byId = new Map(); for (const x of snapshots) byId.set(x.thread, x); }
    const open = [], ret = {};
    for (const k of t.needs) { const x = byId.get(k); if (!x?.verified) open.push(k); if (x?.retired) ret[k] = x.retired.successor; }
    t.needs_open = open; t.needs_retired = ret;
  }
  return snapshots;
}
export const reduceThreads = (events, live = []) => withStatus(foldThreads(events), live);

const activeOs = (snapshots, repo) => snapshots.filter((t) => t.goal && !t.parent_thread && !t.retired && t.repo === repo);
export const parseDuration = (s) => { const m = /^([1-9]\d*)([mhd])$/.exec(s ?? ""); return m ? Number(m[1]) * { m: 60e3, h: 3600e3, d: 86400e3 }[m[2]] : null; };
export function pruneCandidates(snapshots, { repo = null, olderThan, now = Date.now() }) {
  const byId = new Map(snapshots.map((t) => [t.thread, t]));
  const underO = (t) => { for (let p = t, n = 0; p && n <= byId.size; p = byId.get(p.parent_thread), n++) if (p.goal && !p.parent_thread && !p.retired) return true; return false; };
  const picked = new Set(snapshots.filter((t) => !t.retired && !t.goal && (!repo || t.repo === repo) && (t.status === "OPEN" || t.status === "STALE") && now - Date.parse(t.updated) > olderThan && !underO(t)).map((t) => t.thread));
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
export function workerClockLine(t, now = Date.now(), prevUpdated = t?.updated) {
  if (!t?.dispatched_at) return null;
  const elapsed = now - Date.parse(t.dispatched_at), idle = prevUpdated ? now - Date.parse(prevUpdated) : 0;
  if (!Number.isFinite(elapsed) || !Number.isFinite(idle)) return null;
  return `clock ${new Date(now).toISOString()} · elapsed ${fmtElapsed(elapsed)} · idle ${fmtElapsed(idle)}${idle >= 45 * 60e3 ? " · cache-ttl near 1h: report progress or close out" : ""}`;
}

const verifyTag = (v) => (v ? `v:${shortHead(v.head)}${v.exit === 0 ? "✓" : "✗"}` : null);
const needsTag = (t) => t.needs.length && "needs:" + t.needs.map((k) => k + (k in t.needs_retired ? "⊘" + (t.needs_retired[k] ? "→" + t.needs_retired[k] : "") : t.needs_open.includes(k) ? "✗" : "✓")).join(",");
export const formatLsLine = (t, now = Date.now()) => [
  t.thread, t.status, t.repo, t.parent_thread && "^" + t.parent_thread, needsTag(t),
  t.terminal && FILTERS.open(t) && !isLive(t) && "@" + t.terminal,
  verifyTag(t.verify), relTime(t.updated, now), clip(t.title ?? "(no intent)", 40), t.blocked_kind && "⟂ " + clip(t.blocked_reason, 36),
].filter(Boolean).join(" ");
export function formatLs(shown, now = Date.now(), hidden = 0) {
  const c = (p) => shown.filter((t) => t.status.startsWith(p)).length;
  return [`${shown.length} threads · blocked ${c("BLOCKED")} · live ${c("LIVE")} · open ${shown.filter(FILTERS.open).length}${hidden ? ` · ${hidden} retired hidden, --all shows them` : ""}`, ...shown.map((t) => formatLsLine(t, now))].join("\n") + "\n";
}

export function okrView(snapshots, { repo = null, all = false, now = Date.now() } = {}) {
  const meta = SNAP_META.get(snapshots);
  let r;
  if (meta) {
    let byKey = OKR_CACHE.get(meta.base);
    if (!byKey) OKR_CACHE.set(meta.base, (byKey = new Map()));
    const k = `${meta.liveKey}|${repo ?? ""}|${all ? 1 : 0}`;
    r = byKey.get(k);
    if (!r) { r = buildOkr(snapshots, { repo, all }); byKey.set(k, r); }
  } else r = buildOkr(snapshots, { repo, all });
  return {
    summary: { live: r.liveTotal, live_on_o: r.liveOnO, live_loose: r.liveTotal - r.liveOnO, active_o: r.activeO, retired_hidden: r.hidden },
    okrs: r.okrs.map(({ o, sub, verified, total, live, blocked, last, stalled, done, artifacts }) => ({
      thread: o.thread, title: o.title, repo: o.repo, status: o.status, retired: Boolean(o.retired),
      kr: { verified, total }, live, blocked, last_active: last, stalled, stalled_for: stalled ? relTime(last, now) : null, done,
      artifacts: artifacts.map((a) => ({ ...a, href: hrefOf(a.url) })),
      children: sub.filter((s) => all || !s.t.retired).map(({ t, depth }) => ({ thread: t.thread, title: t.title, status: t.status, verified: t.verified, depth })),
    })),
    loose: r.loose,
  };
}
const powerStats = (s) => `${s.live_on_o}/${s.live} LIVE on active Os (${s.live_loose} loose) · active Os ${s.active_o}`;
export function formatOkr({ summary: s, okrs, loose }) {
  const lines = [`Force: ${powerStats(s)}${s.retired_hidden ? ` · ${s.retired_hidden} retired hidden, --all shows them` : ""}`];
  if (!okrs.length) lines.push("No active O: mark 1-3 current campaigns with loomr post --okr --repo <r> --title <t>");
  for (const o of okrs) {
    const tail = o.retired ? o.status : o.stalled ? "stalled " + o.stalled_for : o.done ? "all KR✓, close out" : "active";
    lines.push(`◎ ${o.thread} ${o.repo} ` + [`${o.kr.verified}/${o.kr.total} KR✓`, `LIVE ${o.live}`, o.blocked && `⟂ ${o.blocked}`, tail, clip(o.title, 40)].filter(Boolean).join(" · "));
    for (const a of o.artifacts) lines.push("  🔗 " + (a.label ? clip(a.label, 40) + " · " : "") + a.url + " ^" + a.thread);
    for (const c of o.children) lines.push(`${"  ".repeat(c.depth)}${markOf(c.status)} ${c.thread} ${c.status} ${clip(c.title ?? "(no intent)", 40)}`);
  }
  return [...lines, `Loose (no O): LIVE ${loose.live} · ready ${loose.ready} · stale ${loose.stale}`].join("\n") + "\n";
}

export function briefView(events, snapshots, { repo = null, now = Date.now() } = {}) {
  const cursor = new Map(); for (const e of events) if (e.thread) cursor.set(e.thread, e.id);
  const row = (t) => ({ thread: t.thread, status: t.status, repo: t.repo, cursor: cursor.get(t.thread), updated: t.updated, title: t.title });
  const pick = (filter) => selectThreads(snapshots, { filter, repo }).map(row);
  const queue = (filter) => { const all = pick(filter); return { count: all.length, top: all.slice(0, 5) }; };
  // Idle (ORCA nothingRuns): unfinished, nothing running it (not LIVE, BLOCKED, VERIFIED, retired, nor a shell over live children), quiet > 1h; oldest first.
  const idle = snapshots.filter((t) => (!repo || t.repo === repo) && (t.status === "OPEN" || t.status === "STALE") && !t.shell && now - Date.parse(t.updated) > IDLE_MS)
    .sort((a, b) => (a.updated < b.updated ? -1 : a.updated > b.updated ? 1 : 0)).map(row);
  const { summary, okrs } = okrView(snapshots, { repo, now });
  return { repo, summary, okrs: okrs.map(({ thread, title, kr, live, blocked }) => ({ thread, title, kr, live, blocked })), idle, blocked: pick("blocked"), live: pick("live"), ready: queue("ready"), stale: queue("stale") };
}
export function formatBrief(view, now = Date.now()) {
  const head = `L0 brief · ${view.repo ?? "all repos"} · Force ${powerStats(view.summary)}`;
  const oLine = (o) => "◎ " + [`${o.thread} ${o.kr.verified}/${o.kr.total} KR✓`, `LIVE ${o.live}`, o.blocked && `⟂ ${o.blocked}`, clip(o.title, 28)].filter(Boolean).join(" · ");
  const tLine = (st) => (t) => "  " + [t.thread, st && t.status, !view.repo && t.repo, "cursor:" + t.cursor, relTime(t.updated, now), clip(t.title ?? "(no intent)", 28)].filter(Boolean).join(" ");
  let out;
  for (let cap = 8; cap >= 0; cap--) {
    const fold = (rows, total, line) => { const shown = rows.slice(0, cap); return [...shown.map(line), ...(total > shown.length ? [`  +${total - shown.length} more`] : [])]; };
    const idle = [...view.idle.slice(0, cap).map((t) => `${t.thread}(${relTime(t.updated, now)})`), view.idle.length > cap && `+${view.idle.length - cap} more`].filter(Boolean);
    out = [head, ...fold(view.okrs, view.okrs.length, oLine), ...(view.idle.length ? [`IDLE ${view.idle.length}: ${idle.join(", ")}`] : []), "BLOCKED " + view.blocked.length, ...fold(view.blocked, view.blocked.length, tLine(true)), "LIVE " + view.live.length, ...fold(view.live, view.live.length, tLine(true)), "ready " + view.ready.count, ...fold(view.ready.top, view.ready.count, tLine(false)), "stale " + view.stale.count, ...fold(view.stale.top, view.stale.count, tLine(false)), BRIEF_HINT].join("\n") + "\n";
    if (Buffer.byteLength(out) <= BRIEF_BYTES) break;
  }
  return out;
}
// Close-out ledger: one Markdown line per (thread, status) in <feed dir>/journal/<YYYY-MM>.md, dated by the closing event (UTC), no LLM.
// ponytail: dedup reads only that month's file and is not under the feed lock; two racing closes of one thread may both append.
export function journal(file, t, status, ts) {
  try {
    const path = join(dirname(file), "journal", ts.slice(0, 7) + ".md"), cell = (s) => oneLine(s).replaceAll("|", "\\|");
    if (existsSync(path) && readFileSync(path, "utf8").split("\n").some((l) => { const f = l.replace(/\r$/, "").split(" | "); return f[1] === t.thread && f[2] === status; })) return;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, ["- " + ts.slice(0, 10), t.thread, status, cell(t.title ?? "(no intent)"), t.artifacts[0] && cell(t.artifacts[0].url)].filter(Boolean).join(" | ") + "\n");
  } catch {} // the ledger is a convenience: a failed append never fails the verify or retirement it follows
}
const journalRetired = async (file, ids) => {
  const set = new Set(ids);
  for (const t of foldThreads(await readEvents(file))) if (set.has(t.thread) && t.retired) journal(file, t, threadStatus(t, EMPTY_SET), t.retired.ts);
};
export const repoOfCwd = (cwd, repos) => (cwd ?? "").split(/[\\/]/).reverse().find((s) => repos.has(s)) ?? null;

export function threadDocs(events, threads) {
  const by = new Map(threads.map((t) => [t.thread, { id: t.thread, ts: t.updated, title: t.title ?? "", meta: [t.repo, t.worker, t.terminal, t.parent_thread].filter(Boolean).join(" "), body: [], exact: [t.thread] }]));
  for (const e of events) {
    const d = by.get(e.thread); if (!d) continue;
    if (e.body) d.body.push(e.body);
    if (e.evidence) { d.body.push([e.evidence.cmd, e.evidence.summary].filter(Boolean).join(" ")); if (e.evidence.head) d.exact.push(e.evidence.head); }
  }
  return by.size ? [...by.values()].map((d) => ({ ...d, body: d.body.join("\n") })) : [];
}
export function threadView(events, snapshots, thread, since = null) {
  const own = events.filter((e) => e.thread === thread);
  if (!own.length) usage("unknown thread: " + thread);
  let shown = own;
  if (since) { const at = own.findIndex((e) => e.id === since); if (at < 0) usage(`event ${since} is not in thread ${thread}`); shown = own.slice(at + 1); }
  return { thread: snapshots.find((t) => t.thread === thread), events: shown, cursor: own.at(-1).id };
}
const KEEP_KINDS = new Set(["intent", "dispatch", "decision"]);
export function formatShow({ thread: t, events, cursor }, { since = null, now = Date.now(), full = false, workerThread = null } = {}) {
  const lines = [
    [t.thread, t.status, t.repo, t.parent_thread && "^" + t.parent_thread, needsTag(t), t.children.length && "children:" + t.children.join(","), verifyTag(t.verify), relTime(t.updated, now)].filter(Boolean).join(" "),
    "# " + (t.title ?? "(no intent)"),
  ];
  let cut = 0, hiddenBytes = 0;
  events.forEach((e, i) => {
    lines.push([e.id, relTime(e.ts, now), `[${shownRole(e.role)}/${e.kind}]`, e.author + (e.terminal ? "@" + e.terminal : ""), e.blocked_kind, e.assignee && "→ " + e.assignee.worker + (e.assignee.terminal ? "@" + e.assignee.terminal : ""), e.successor && "→ " + e.successor, e.kind === "reparent" && "→ ^" + (e.parent_thread ?? "none")].filter(Boolean).join(" "));
    if (e.body) {
      const kept = KEEP_KINDS.has(e.kind) || i >= events.length - SHOW_TAIL;
      const total = !full && e.body_ref ? e.body_ref.bytes : Buffer.byteLength(e.body);
      const text = full ? e.body : kept ? preview(e.body, 12, 1200) : clip(e.body, 100);
      const hidden = text === e.body && (full || !e.body_ref) ? 0 : Math.max(0, total - Buffer.byteLength(text));
      const more = hidden ? `⋯ +${hidden}B · feed body ${e.id}` : null;
      lines.push(kept ? text.split("\n").map((l) => "  " + l).join("\n") + (more ? "\n  " + more : "") : "  " + text + (more ? " " + more : ""));
      if (hidden) { cut++; hiddenBytes += hidden; }
    }
    if (e.options) lines.push("  options: " + e.options.map((o) => o.label + (o.recommended ? " (recommended)" : "")).join(" | "));
    if (e.evidence) { const ev = e.evidence; lines.push("  ⊢ " + [ev.cmd && "$ " + ev.cmd, ev.exit !== null && "exit " + ev.exit, ev.head && "@" + shortHead(ev.head), ev.summary, ev.url && "🔗 " + ev.url].filter(Boolean).join(" · ")); }
  });
  if (!events.length) lines.push(`(no events after ${since})`);
  if (cut) lines.push(`⋯ ${cut} of ${events.length} bodies cut, ${hiddenBytes}B hidden · all: feed show ${t.thread} --full · one: feed body <id>`);
  const clock = workerThread === t.thread && workerClockLine(t, now);
  if (clock) lines.push(clock);
  return [...lines, "cursor " + cursor].join("\n") + "\n";
}

const USAGE = [
  "loomr skills [--cwd <dir>] [--json] | open --path <p> [--kind doc|picture]",
  "loomr ls [--repo <r>] [--filter current|open|ready|stale|blocked|live|all] [--ready|--stale|--all] [--json]",
  "loomr show <thread> [--since <id>] [--full] [--json] | body <event_id> | search <query> [--repo <r>] [--limit N] [--all] [--json]",
  "loomr brief [--repo <r>] [--json] | okr [--repo <r>] [--all] [--json]",
  "loomr lead [--dir <path>] [--agent agy|claude|codex|pi] [--model <m>] [--repo <r>] [--print-cmd] [--force] [--name <label>]   start the repo's lead here (agent and model: see loomr config; --name: what the web and Herdr call it, at most 32 characters): L0 brief warm-start, guard on; claude and agy also deny file edits, codex by its hook; refused while the repo has another live lead, unless --force",
  "loomr lead rename <terminal> --name <label>   name a live lead, --name \"\" for its default again",
  "loomr config [--json] | config set lead.agent|lead.model|worker.agent|worker.model <value>   show which agent and model the lead and the workers get and where each comes from, or save one (\"\" clears it). Order: --agent/--model, env, config file, first agent CLI on PATH (lead: agy, claude, codex, pi; worker: claude, codex, agy, pi); another vendor's model is refused, except on pi",
  "loomr post --repo <r> --title <t> [--thread <id>] [--okr [--force] | --parent <t>] [--needs <a,b>] [--body <t>|-] [--launch --model <m> ...]",
  "loomr dispatch <t> (--worker <w> --terminal <id> --accept <t>|- | --launch --model <m> [--repo-dir <d>] [--agent claude|agy|codex|pi] [--cmd <c>]) [--runtime auto|hc|rex] [--force]",
  "loomr reply <t> --kind progress|evidence|decision|blocked|reply [--role worker|lead|human] [--blocked-kind needs_input|awaiting_approval] [--option <a> ... [--recommend <a>]] [--cmd <c> --exit <n> --head <h> | --file <p>] [--summary <s>] [--url <u>] <text>|-",
  "loomr verify --repo <r> --head <h> (--cmd <c> --exit <n> | --file <p>) [--summary <s>] [--retire]",
  "loomr withdraw|supersede|reparent <t> [--by <t>|--parent <t>|none] [<reason>|-] | retire [<t>|--all] [--dry-run] [--force] | prune [--repo <r>] [--older-than 48h] [--dry-run]",
  "loomr send <terminal> [--runtime auto|hc|rex] [--raw] <text>|- | serve [--host 127.0.0.1] [--port 4200] | guard [on|off|status|install|uninstall [--dry-run]|check [--agent agy|codex]|stop|brief|markers]",
  "env: FEED_FILE, FEED_AUTHOR, FEED_TERMINAL, FEED_LIVE, REX_BIN, LOOM_NO_NOTIFY=1, LOOMR_LEAD_AGENT, LOOMR_LEAD_MODEL, LOOMR_WORKER_AGENT, LOOMR_WORKER_MODEL, LOOMR_CONFIG (config file, ~/.config/loomr/config.json)",
].join("\n");

const FLAGS = new Set(["json", "force", "help", "full", "all", "launch", "dry-run", "retire", "ready", "stale", "raw", "okr", "print-cmd"]);
const VALUES = new Set(["repo", "filter", "since", "title", "thread", "parent", "needs", "role", "idempotency-key", "body", "worker", "terminal", "accept", "runtime", "kind", "blocked-kind", "cmd", "exit", "head", "summary", "file", "by", "repo-dir", "agent", "model", "limit", "option", "recommend", "session", "settings", "host", "port", "url", "older-than", "cwd", "dir", "name", "path"]);
export function parseArgv(args) {
  const values = {}, positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h") { values.help = true; continue; }
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const eq = arg.indexOf("="), name = arg.slice(2, eq < 0 ? undefined : eq);
    if (FLAGS.has(name) && eq < 0) values[name] = true;
    else if (VALUES.has(name)) {
      if (eq < 0 && i + 1 >= args.length) usage("--" + name + " needs a value");
      const val = eq < 0 ? args[++i] : arg.slice(eq + 1);
      if (name === "option") (values.option ??= []).push(val); else values[name] = val;
    } else usage("unknown option: " + arg);
  }
  return { values, positionals };
}

const ROLE_CHOICES = { post: ["lead", "human"], reply: ["worker", "lead", "human"], withdraw: ["lead", "human"], supersede: ["lead", "human"], reparent: ["lead", "human"] };
// Who hears about a reply, besides the log: the lead gets evidence, a human's answer and a worker's blocked; the
// worker gets decisions. A lead that is the thread's own terminal already got the human's answer as raw text.
function routeReply({ kind, role, target, body, summary, blockedKind }) {
  const lead = target.dispatcher_terminal, short = clip(summary || body, 80);
  if (kind === "evidence" && lead) return { kind, to: lead, summary: short, text: `evidence ready (${short})` };
  if (kind === "reply" && role === "human" && lead && lead !== target.terminal) return { kind, to: lead, summary: short, text: `human answered (${short})` };
  if (kind === "blocked" && role !== LEAD_ROLE && lead) return { kind, to: lead, summary: short, text: `BLOCKED:${blockedKind} (${short})` };
  if (kind === "decision" && target.terminal) return { kind, to: target.terminal, runtime: target.runtime, text: `decision: ${clip(body, 120)}` };
  return null;
}
const REPLY_KINDS = ["progress", "evidence", "decision", "blocked", "reply"];
const textArg = async (v, stdin) => (v === "-" ? await stdin() : v ?? null);
const parseExit = (v) => (v === undefined ? null : /^-?\d+$/.test(v) ? Number(v) : usage("--exit must be an integer"));
// --role orchestrator, the old name, is still taken.
const pickRole = (cmd, role, fb) => (role === undefined ? fb : ROLE_CHOICES[cmd].includes(shownRole(role)) ? storedRole(role) : usage(`--role for ${cmd} must be ${ROLE_CHOICES[cmd].join("|")}`));
const pickRuntime = (t, c) => { try { return runtimeOf(t, c ?? "auto"); } catch (e) { usage(e.message); } };

function optionsFrom(v) {
  if (v.option === undefined && v.recommend === undefined) return null;
  if (v.kind !== "blocked") usage("--option and --recommend go with --kind blocked only");
  const labels = (v.option ?? []).map((s) => s.trim()), rec = v.recommend?.trim();
  if (labels.length < 2) usage("--option needs at least two choices");
  if (labels.some((l) => !l)) usage("--option needs a non-empty label");
  if (new Set(labels).size !== labels.length) usage("--option labels must differ");
  if (rec !== undefined && !labels.includes(rec)) usage("--recommend must repeat one of the --option labels");
  return labels.map((label) => ({ label, recommended: label === rec }));
}
async function evidenceFrom(v) {
  if (v.url !== undefined && v.kind !== "evidence") usage("--url goes with reply --kind evidence only");
  const url = v.url === undefined ? {} : { url: v.url.trim() || usage("--url needs a non-empty url or path") };
  if (v.file !== undefined) {
    if (v.cmd !== undefined || v.exit !== undefined) usage("--file sets cmd and exit itself");
    const digest = sha256(await Bun.file(v.file).bytes().catch(() => usage("cannot read --file " + v.file))), head = v.head ?? digest;
    return { cmd: "sha256 " + v.file, exit: head === digest ? 0 : 1, head, summary: head === digest ? v.summary ?? null : "sha256 mismatch: file is " + digest, ...url };
  }
  return ["cmd", "exit", "head", "summary", "url"].some((k) => v[k] !== undefined)
    ? { cmd: v.cmd ?? null, exit: parseExit(v.exit), head: v.head ?? null, summary: v.summary ?? null, ...url } : null;
}
export async function liveTerminals(snapshots, env, exec) {
  if (env.FEED_LIVE !== undefined) return env.FEED_LIVE.split(",").map((t) => t.trim()).filter(Boolean);
  return new Map((await Promise.all([...new Set(liveCandidates(snapshots).map((t) => t.runtime))].map((n) => makeRuntime(n, { env, exec }).liveStatus()))).flatMap((m) => [...m]));
}

let guardMod;
async function runGuard(rest, { env, stdin, now, exec }) {
  const file = env.FEED_FILE || DEFAULT_FILE, home = homeDir(env);
  if (((!rest.length && !env.HC_TERMINAL_ID) || rest[0] === "--agent" || (rest.length === 1 && (rest[0] === "stop" || rest[0] === "brief"))) && !existsSync(join(dirname(file), "orchestrators"))) return { code: 0, out: "" };
  guardMod ??= await import("./guard.js");
  const parsed = rest.length ? parseArgv(rest) : { values: {}, positionals: [] };
  if (parsed.values.help) return { code: 0, out: USAGE + "\n" };
  const sub = parsed.positionals[0], v = parsed.values;
  if (sub === "markers") return { code: 0, out: guardMod.formatMarkers(file) };
  if (!sub || sub === "check") {   // check: the bare hook by name
    const no = guardMod.preToolUse(await stdin(), file, home, env, v.agent);
    if (no && !no.agy) throw new Exit(2, no.reason);
    return { code: 0, out: no ? JSON.stringify({ decision: "deny", reason: no.reason }) + "\n" : "" };
  }
  if (sub === "stop") {
    const reason = await guardMod.stopHook(await stdin(), file, env, now, async () => { const events = await readEvents(file); return { events, threads: foldThreads(events) }; });
    if (reason) throw new Exit(2, reason);
    return { code: 0, out: "" };
  }
  if (sub === "brief") {
    const out = await guardMod.briefHook(await stdin(), file, env, async (cwd) => {
      const events = await readEvents(file), snaps = foldThreads(events);
      withStatus(snaps, await liveTerminals(snaps, env, exec));
      return formatBrief(briefView(events, snaps, { repo: repoOfCwd(cwd, new Set(snaps.map((t) => t.repo))), now }), now);
    });
    return { code: 0, out: out ? out + "\n" : "" };
  }
  if (sub === "install" || sub === "uninstall") {
    const rawBin = IS_WIN ? join(home, ".local", "bin", "loomr.exe") : join(home, ".local", "bin", "loomr");
    const bin = IS_WIN ? (rawBin.replace(/\\/g, "/").includes(" ") ? '"' + rawBin.replace(/\\/g, "/") + '"' : rawBin.replace(/\\/g, "/")) : rawBin;
    const settings = v.settings ?? join(home, ".claude", "settings.json"), dry = Boolean(v["dry-run"]), bad = [];
    // --settings names one Claude file; without it AGY's and Codex's hooks go along. A file that does not parse is left
    // alone and reported after the others are done.
    let out = "";
    for (const { agent, path } of [{ agent: "claude", path: settings }, ...(v.settings ? [] : guardMod.agentHookFiles(home, env))]) {
      try {
        if (sub === "uninstall") {
          const removed = guardMod.uninstall(path, { dryRun: dry, ...(agent === "claude" ? {} : { key: guardMod.AGENT_HOOKS[agent].key, drop: true }) });
          out += removed.map((r) => (dry ? "would  unhook " : "unhook ") + r + " in " + path + "\n").join("") || "ok     no loomr guard hook in " + path + "\n";
        } else if (agent === "claude") out += (guardMod.install(path, bin) ? "installed " : "ok     ") + "PreToolUse+Stop+SessionStart loomr guard in " + path + "\n";
        else {
          const fresh = guardMod.installAgent(path, bin, agent);
          out += (fresh ? "installed " : "ok     ") + "PreToolUse loomr guard in " + path + "\n";
          if (fresh && agent === "codex") out += "note   Codex runs a new hook only after you trust it: start codex once and accept the review, or open /hooks\n";
        }
      } catch (e) { bad.push("refuse: " + path + " is not valid JSON, left untouched (" + e.message + ")"); }
    }
    if (bad.length) throw new Exit(1, out + bad.join("\n"));
    return { code: 0, out };
  }
  if (!["on", "off", "status"].includes(sub)) usage("guard takes on|off|status|install|uninstall|check|stop|brief|markers, or hook input on stdin");
  const session = v.session ?? env.CLAUDE_CODE_SESSION_ID ?? env.HC_TERMINAL_ID ?? env.REX_BLOCK;
  if (!session) usage(`guard ${sub} needs --session <id> (or run it inside Claude Code, hc or rex)`);
  const terminal = env.FEED_TERMINAL || env.HC_TERMINAL_ID || env.REX_BLOCK || null;
  if (sub !== "status" && !guardMod.setRole(file, session, sub === "on", { ts: new Date(now).toISOString(), terminal, cwd: env.PWD ?? null })) usage("bad session id: " + session);
  return { code: 0, out: (guardMod.isOrchestrator(file, session) ? "lead " : "not lead ") + session + "\n" };
}

async function runExec(rest, env) {
  let i = 0;
  const overrides = {};
  for (; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--") { i++; break; }
    if (a === "--env") {
      const kv = rest[++i];
      const eq = kv === undefined ? -1 : kv.indexOf("=");
      if (eq <= 0) usage("_exec --env needs K=V");
      overrides[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else usage("_exec takes --env K=V ... -- <argv...>");
  }
  const argv = rest.slice(i);
  if (!argv.length) usage("_exec needs a command after --");
  const childEnv = { ...env, ...overrides };
  const spawnArgv = IS_WIN ? resolveWinSpawn(argv, childEnv) : argv;
  const ignore = () => {};
  process.on("SIGINT", ignore);
  try {
    const proc = Bun.spawn(spawnArgv, { env: childEnv, stdio: ["inherit", "inherit", "inherit"] });
    const code = await proc.exited;
    return { code, out: "" };
  } finally {
    process.off("SIGINT", ignore);
  }
}

export async function run(argv, deps = {}) {
  const env = deps.env ?? process.env, stdin = deps.stdin ?? (() => Bun.stdin.text()), now = deps.now ?? Date.now(), exec = deps.exec ?? spawnExec;
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") return { code: 0, out: USAGE + "\n" };
  if (command === "guard") return runGuard(rest, { env, stdin, now, exec });
  if (command === "_exec") return runExec(rest, env);
  const { values: v, positionals } = parseArgv(rest);
  if (v.help) return { code: 0, out: USAGE + "\n" };
  if (command === "open") {
    if (!v.path) usage("open needs --path <p>");
    const kind = v.kind ?? "doc";
    if (kind !== "doc" && kind !== "picture") usage("--kind must be doc|picture");
    let check;
    if (kind === "picture") {
      const { herdrHome } = await import("./orch-bridge.js");
      check = validateOpenCheckPath(v.path, PIC_EXTS, { underDir: join(herdrHome(env), "flockbook", "pictures") });
    } else check = validateOpenCheckPath(v.path, DOC_EXTS);
    if (!check.ok) throw new Exit(1, check.why);
    try { await openSafeLocalFile(check.path); } catch (e) { throw new Exit(1, String(e?.message ?? e)); }
    return { code: 0, out: "" };
  }
  if (command === "skills") {
    const { scanSkills } = await import("./skills.js"), skills = scanSkills({ cwd: v.cwd ?? null, home: env.HOME, env });
    return { code: 0, out: v.json ? JSON.stringify({ ok: true, skills }) + "\n" : skills.map((k) => k.name + "\t" + k.description).join("\n") + "\n" };
  }
  if (command === "config") {
    const { configView, formatConfig, setConfig } = await import("./config.js"), [sub, name, value, ...extra] = positionals;
    if (!sub) { const view = configView(env); return { code: 0, out: v.json ? JSON.stringify(view) + "\n" : formatConfig(view) }; }
    if (sub !== "set" || name === undefined || value === undefined || extra.length) usage("config takes nothing, or set lead.agent|lead.model|worker.agent|worker.model <value>");
    return { code: 0, out: setConfig(env, name, value.trim()) };
  }
  const file = env.FEED_FILE || DEFAULT_FILE, author = env.FEED_AUTHOR || env.USER || env.USERNAME || "unknown";
  const terminal = env.FEED_TERMINAL || env.HC_TERMINAL_ID || env.REX_BLOCK || null, key = v["idempotency-key"] ?? null;
  const emit = (val, text) => ({ code: 0, out: v.json ? JSON.stringify(val) + "\n" : text });
  const load = async () => { const events = await readEvents(file), snapshots = foldThreads(events); withStatus(snapshots, await liveTerminals(snapshots, env, exec)); return { events, snapshots }; };
  const threadIn = (events, id) => { if (!id) usage(command + " needs <thread>"); return foldThreads(events).find((x) => x.thread === id) ?? usage("unknown thread: " + id); };
  const write = async (build, k = key) => {
    const { event, duplicate } = await appendEvent(file, k, async (events) => makeEvent({ author, terminal, idempotency_key: k, ...(await externalize(file, await build(events))) }, now));
    return { code: 0, out: `${duplicate ? "dup " : "ok "}${event.id} ${event.thread ?? event.repo}\n`, event, duplicate };
  };
  const claimable = async (events, id = positionals[0]) => {
    const t = threadIn(events, id);
    if (t.retired) throw new Exit(1, `retired: ${t.thread} is ${threadStatus(t, new Set())} since ${t.retired.event}; post a new thread instead`);
    if (t.terminal && !v.force && await makeRuntime(t.runtime, { env, exec }).isLive(t.terminal)) throw new Exit(1, `busy: ${t.thread} is held by live ${t.runtime} terminal ${t.terminal} (worker ${t.worker}); --force takes it over`);
    return t;
  };
  // Checked before anything is written, so a refused agent or model leaves no thread behind.
  const launchAgent = async () => {
    if (v.terminal) usage("--launch starts its own terminal; drop --terminal");
    const [{ AGENTS }, { resolveAgent, checkModel }] = await Promise.all([import("./launch.js"), import("./config.js")]);
    // --cmd runs no agent: the name only labels the worker.
    const picked = v.cmd ? { agent: v.agent ?? "claude", agentFrom: "--agent", model: null } : resolveAgent("worker", { flags: v, env });
    if (!AGENTS[picked.agent]) usage("--agent must be " + Object.keys(AGENTS).join("|") + (picked.agentFrom === "--agent" ? "" : ` (${picked.agentFrom} is "${picked.agent}")`));
    if (!v.cmd && picked.agent === "claude" && !picked.model) usage("--launch with claude needs --model <m> (e.g. opus|sonnet), or a default: loomr config set worker.model opus");
    checkModel(picked);
    return picked;
  };
  const launchThread = async (threadId, acceptText, { agent, model }, k = key) => {
    const [{ AGENTS, DEFAULT_ACCEPT, slugOf, nameOf, firstPrompt, relatedThreads, gitRoot, ensureWorktree, dropWorktree }] = await Promise.all([import("./launch.js")]);
    const runtime = (v.runtime ?? "auto") === "auto" ? (Bun.which("hc") ? "hc" : "rex") : pickRuntime("", v.runtime);
    const repo = await gitRoot(v["repo-dir"] ?? process.cwd()) ?? usage("--repo-dir is not inside a git repo: " + (v["repo-dir"] ?? process.cwd()));
    const body = acceptText || DEFAULT_ACCEPT;
    let started = null;
    const done = await write(async (events) => {
      const t = await claimable(events, threadId), worker = v.worker ?? `${agent}-${slugOf(t.thread)}`;
      const tree = await ensureWorktree(repo, t.thread).catch((e) => { throw new Exit(1, e.message); });
      const promptArgv = v.cmd ? null : AGENTS[agent](model, firstPrompt(t.thread, body, relatedThreads(t, foldThreads(events))));
      const argv = IS_WIN
        ? [...selfLaunchArgv(import.meta.url), "_exec", "--env", "FEED_FILE=" + resolve(file), "--env", "FEED_THREAD=" + t.thread, "--env", "FEED_AUTHOR=" + worker, "--", ...(v.cmd ? [whichBin("pwsh", env) || whichBin("powershell", env) || "powershell.exe", "-NoProfile", "-Command", v.cmd] : promptArgv)]
        : ["env", "FEED_FILE=" + resolve(file), "FEED_THREAD=" + t.thread, "FEED_AUTHOR=" + worker, ...(v.cmd ? ["sh", "-c", v.cmd] : promptArgv)];
      started = await makeRuntime(runtime, { env, exec }).launch({ cwd: tree.worktree, argv, label: t.thread, name: nameOf(t.thread), parent: env.HC_TERMINAL_ID || null, agent: v.cmd ? null : agent });
      if (!started.ok) { await dropWorktree(repo, tree); throw new Exit(1, `launch on ${runtime} failed: ${started.note}`); }
      started.worktree = tree.worktree;
      return { kind: "dispatch", role: LEAD_ROLE, thread: t.thread, repo: t.repo, assignee: { worker, terminal: started.id, runtime, worktree: tree.worktree }, body };
    }, k);
    return started ? { code: 0, out: done.out + `launched ${runtime} ${started.id} in ${started.worktree}\n` } : done;
  };
  const reclaim = async (targets, opts = {}) => {
    const { retireOne, retireLine } = await import("./retire.js"), results = [];
    for (const t of targets) results.push(await retireOne(t, { exec, env, ...opts, record: (x, body) => write(() => ({ kind: "progress", role: "system", thread: x.thread, repo: x.repo, body })) }));
    return { results, retireLine, text: results.filter((r) => r.action !== "skip" && r.action !== "nothing").map(retireLine).join("\n") };
  };
  // Says whether the worker has the human's answer; "already sent" needs the receipt of a raw send, a live worker is not enough.
  const workerGotIt = async (t, text, rt, live) => {
    if (t.terminal && wasRawSent(file, t.terminal, text)) return `already sent to ${t.terminal}, no need to relay`;
    const up = t.terminal && (t.runtime === rt.name ? live : await makeRuntime(t.runtime, { env, exec }).liveStatus()).has(t.terminal);
    return up ? `recorded only, not sent to ${t.terminal}` : "recorded only, no live worker";
  };
  const signed = (ev, done) => { if (v.file !== undefined && ev.exit) throw new Exit(1, `${ev.summary}, not ${ev.head} (${v.file}); recorded ${done.out.trim()}`); return done; };

  if (command === "search") {
    const query = positionals.join(" ").trim() || usage("search needs <query>");
    const limit = v.limit === undefined ? 5 : /^[1-9]\d*$/.test(v.limit) ? Number(v.limit) : usage("--limit must be a positive integer");
    const [{ search }, events] = await Promise.all([import("./search.js"), readEvents(file)]);
    const snapshots = foldThreads(events), pool = snapshots.filter((t) => (v.all || !t.retired) && (!v.repo || t.repo === v.repo));
    const hits = search(threadDocs(events, pool), query, { now, limit });
    if (hits.length) withStatus(snapshots, await liveTerminals(snapshots, env, exec));
    const byId = new Map(snapshots.map((t) => [t.thread, t])), ranked = hits.map((h) => ({ ...byId.get(h.id), score: h.score }));
    return emit(ranked, ranked.length ? ranked.map((t) => formatLsLine(t, now)).join("\n") + "\n" : `no hits for "${query}" in ${pool.length} threads (--all includes retired)\n`);
  }
  if (command === "ls") {
    const { snapshots } = await load(), repo = v.repo ?? null, filter = v.all ? "all" : v.ready ? "ready" : v.stale ? "stale" : v.filter ?? "current";
    const shown = selectThreads(snapshots, { filter, repo }), set = new Set(shown);
    return emit(shown, formatLs(shown, now, snapshots.filter((t) => (!repo || t.repo === repo) && t.retired && !set.has(t)).length));
  }
  if (command === "show") {
    if (!positionals[0]) usage("show needs <thread>");
    const { events, snapshots } = await load(), view = threadView(events, snapshots, positionals[0], v.since ?? null);
    if (v.full) view.events = await Promise.all(view.events.map(async (e) => (e.body_ref ? { ...e, body: await fullBody(file, e) } : e)));
    return emit(view, formatShow(view, { since: v.since ?? null, now, full: Boolean(v.full), workerThread: env.FEED_THREAD ?? null }));
  }
  if (command === "brief") { const { events, snapshots } = await load(), view = briefView(events, snapshots, { repo: v.repo ?? null, now }); return emit(view, formatBrief(view, now)); }
  if (command === "lead" || command === "orch") {   // orch: its old name
    if (positionals[0] === "rename") {
      if (!positionals[1] || positionals.length > 2 || v.name === undefined) usage("lead rename needs <terminal> and --name <label>");
      const { renameOrch } = await import("./orch-bridge.js"), r = await renameOrch({ terminal: positionals[1], name: v.name, file, env, exec });
      if (!r.ok) throw new Exit(r.code === 400 ? 2 : 1, r.error);
      return emit(r, `named ${r.terminal} ${r.name ?? "(default)"}\n`);
    }
    const [{ ORCH_AGENTS, orchPlan, codexInstructions, guardKey, startOrch, otherOrchs, refusal }, { cleanName }, { resolve, basename }, { resolveAgent, checkModel }] = await Promise.all([import("./orch.js"), import("./guard.js"), import("node:path"), import("./config.js")]);
    const picked = resolveAgent("lead", { flags: v, env }), { agent, model } = picked, cwd = resolve(v.dir ?? process.cwd());
    if (!ORCH_AGENTS[agent]) usage("--agent for lead must be " + Object.keys(ORCH_AGENTS).join("|") + (picked.agentFrom === "--agent" ? "" : ` (${picked.agentFrom} is "${agent}")`));
    checkModel(picked);
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) usage("--dir is not a directory: " + cwd);
    let name = null;
    if (v.name !== undefined) try { name = cleanName(v.name) || null; } catch (e) { usage("--name: " + e.message); }
    const repo = v.repo ?? basename(cwd), { events, snapshots } = await load();
    const plan = orchPlan({ agent, model, repo, cwd, brief: formatBrief(briefView(events, snapshots, { repo, now }), now), guard: guardKey(agent, env), name, instructions: agent === "codex" ? codexInstructions(env) : "" });
    if (v["print-cmd"]) return { code: 0, out: JSON.stringify(plan) + "\n" };
    const others = v.force ? [] : otherOrchs(file, { repo, env });
    if (others.length) {
      const up = await liveTerminals(others.map((o) => ({ terminal: o.terminal, runtime: runtimeOf(o.terminal) })), env, exec);
      const ids = new Set(up instanceof Map ? up.keys() : up), live = others.filter((o) => ids.has(o.terminal));
      if (live.length) throw new Exit(1, refusal(repo, live));
    }
    return { code: (await startOrch(plan, { file, env, now, spawn: deps.spawnTty })) ?? 0, out: "" };
  }
  if (command === "okr") { const view = okrView((await load()).snapshots, { repo: v.repo ?? null, all: Boolean(v.all), now }); return emit(view, formatOkr(view)); }
  if (command === "body") {
    if (!positionals[0]) usage("body needs <event_id>");
    const e = (await readEvents(file)).find((x) => x.id === positionals[0]) ?? usage("unknown event: " + positionals[0]);
    return { code: 0, out: (await fullBody(file, e)) ?? "" };
  }
  if (command === "post") {
    // A bare word here is almost always a thread id missing its --thread; posting anyway would bury it under a random t… slug.
    if (positionals.length) usage(`post takes no positional arguments — pass --thread <id> (got: ${positionals.join(" ")})`);
    if (!v.repo || !v.title) usage("post needs --repo and --title");
    if (v.okr && v.parent) usage("--okr marks a top-level O; drop --parent");
    const picked = v.launch ? await launchAgent() : null;
    const needs = (v.needs ?? "").split(",").map((t) => t.trim()).filter(Boolean), thread = v.thread ?? "t" + newEventId(now).slice(1, 11), body = await textArg(v.body, stdin);
    const posted = await write((events) => {
      const snapshots = foldThreads(events), known = new Set(snapshots.map((t) => t.thread));
      for (const ref of [v.parent, ...needs].filter(Boolean)) if (!known.has(ref)) usage("unknown thread: " + ref);
      if (known.has(thread)) usage("thread exists: " + thread);
      const active = v.okr && !v.force ? activeOs(snapshots, v.repo) : [];
      if (active.length >= OKR_CAP) throw new Exit(1, `okr cap: ${v.repo} already has ${active.length} active Os (max ${OKR_CAP}); close one first (loomr withdraw <O> "met"), or --force:\n` + active.map((t) => `  ◎ ${t.thread} ${clip(t.title, 40)}`).join("\n"));
      return { kind: "intent", role: pickRole("post", v.role, LEAD_ROLE), thread, repo: v.repo, title: v.title, parent_thread: v.parent ?? null, needs, body, goal: v.okr ? true : null };
    });
    if (!v.launch) return posted;
    const launched = await launchThread(posted.event.thread, v.accept && v.accept !== "-" ? v.accept : null, picked, key ? key + ":dispatch" : null);
    return { code: 0, out: posted.out + launched.out };
  }
  if (command === "dispatch") {
    if (v.launch) { const picked = await launchAgent(); return launchThread(positionals[0], await textArg(v.accept, stdin), picked); }
    if (!v.worker || !v.terminal || !v.accept) usage("dispatch needs --worker, --terminal and --accept");
    const runtime = pickRuntime(v.terminal, v.runtime), body = await textArg(v.accept, stdin);
    return write(async (events) => { const t = await claimable(events); return { kind: "dispatch", role: LEAD_ROLE, thread: t.thread, repo: t.repo, assignee: { worker: v.worker, terminal: v.terminal, runtime }, body }; });
  }
  if (command === "reply") {
    if (!REPLY_KINDS.includes(v.kind)) usage("reply needs --kind " + REPLY_KINDS.join("|"));
    if ((v.kind === "blocked") !== Boolean(v["blocked-kind"])) usage("--blocked-kind goes with --kind blocked, and only there");
    const role = pickRole("reply", v.role, "worker"), evidence = await evidenceFrom(v), options = optionsFrom(v), body = await textArg(positionals[1], stdin);
    if (!body) usage("reply needs a body (text or -)");
    let target = null, prevUpdated = null;
    const written = await write((events) => { target = threadIn(events, positionals[0]); prevUpdated = target.updated; return { kind: v.kind, role, thread: target.thread, repo: target.repo, blocked_kind: v["blocked-kind"] ?? null, body, evidence, options }; });
    const done = signed(evidence, written);
    const clock = !written.duplicate && target && env.FEED_THREAD === target.thread ? workerClockLine(target, now, prevUpdated) : null;
    const tail = clock ? clock + "\n" : "";
    if (!written.duplicate && target && env.LOOM_NO_NOTIFY !== "1") {
      const note = routeReply({ kind: v.kind, role, target, body, summary: evidence?.summary, blockedKind: v["blocked-kind"] });
      if (note && note.to !== terminal) {
        try {
          const rt = makeRuntime(note.runtime ?? runtimeOf(note.to), { env, exec }), live = await rt.liveStatus();
          if (live.has(note.to)) {
            if (note.kind === "reply") note.text += " · " + await workerGotIt(target, body, rt, live);
            const msg = `<loomr> ${target.thread} ${note.text} · loomr show ${target.thread}`;
            // Interrupt-free: a lead mid-turn gets its copy later, merged, from serve's flush (cli/notify-queue.js).
            if (note.kind !== "decision" && live.get(note.to) === "working" && serveAlive(file)) {
              enqueueNotification(file, { to: note.to, runtime: rt.name, thread: target.thread, kind: note.kind, summary: note.summary, text: note.text, msg });
              return { code: 0, out: done.out + `queued ${note.to} (working)\n` + tail };
            }
            if ((await rt.send(note.to, msg)).ok) return { code: 0, out: done.out + `notified ${note.to}\n` + tail };
          }
        } catch {}
      }
    }
    return tail ? { ...done, out: done.out + tail } : done;
  }
  if (command === "verify") {
    if (!v.repo || !v.head || (v.file === undefined && (!v.cmd || v.exit === undefined))) usage("verify needs --repo, --head, and --cmd with --exit or --file");
    const evidence = await evidenceFrom(v);
    if (v.retire && evidence.exit !== 0) usage("--retire needs a passing verify");
    const written = await write(() => ({ kind: "verify", role: "system", thread: null, repo: v.repo, evidence, body: null }));
    const named = evidence.exit === 0 ? foldThreads(await readEvents(file)).filter((t) => t.repo === v.repo && sameHead(t.evidence_head, evidence.head)) : [];
    for (const t of named) if (t.verified && !t.retired) journal(file, t, "VERIFIED:" + shortHead(evidence.head), written.event.ts);
    const done = signed(evidence, written);
    if (!v.retire) return done;
    const { retirable } = await import("./retire.js");
    const { text } = await reclaim(named.filter(retirable));
    return { code: 0, out: done.out + (text ? text + "\n" : "") };
  }
  if (RETIRE_SET.has(command) || command === "reparent") {
    if (command === "reparent" && !v.parent) usage("reparent needs --parent <thread>|none");
    if (command !== "reparent" && (command === "supersede") !== Boolean(v.by)) usage(command === "supersede" ? "supersede needs --by <thread>" : "--by goes with supersede only");
    const role = pickRole(command, v.role, LEAD_ROLE), body = await textArg(positionals[1], stdin);
    const done = await write((events) => {
      if (command !== "reparent") {
        const t = threadIn(events, positionals[0]);
        if (v.by && threadIn(events, v.by).thread === t.thread) usage("a thread cannot supersede itself");
        return { kind: command, role, thread: t.thread, repo: t.repo, successor: v.by ?? null, body };
      }
      const byId = new Map(foldThreads(events).map((x) => [x.thread, x]));
      const open = (id) => { if (!id) usage("reparent needs <thread>"); const x = byId.get(id) ?? usage("unknown thread: " + id); if (x.retired) usage(`retired: ${id} is ${threadStatus(x, new Set())}`); return x; };
      const t = open(positionals[0]), parent = v.parent === "none" ? null : open(v.parent).thread;
      for (let p = parent, n = 0; p && n <= byId.size; p = byId.get(p)?.parent_thread, n++) if (p === t.thread) usage(p === parent ? "a thread cannot be its own parent" : `cycle: ${parent} is under ${t.thread}`);
      return { kind: "reparent", role, thread: t.thread, repo: t.repo, parent_thread: parent, body };
    });
    if (command !== "reparent") await journalRetired(file, [done.event.thread]);
    return done;
  }
  if (command === "prune") {
    const dur = v["older-than"] ?? "48h", olderThan = parseDuration(dur) ?? usage("--older-than must be <N>m|<N>h|<N>d, e.g. 48h");
    const stale = pruneCandidates((await load()).snapshots, { repo: v.repo ?? null, olderThan, now });
    if (!stale.length) return { code: 0, out: `nothing to prune: no loose OPEN/STALE thread idle > ${dur}\n` };
    const rows = stale.map((t) => formatLsLine(t, now)).join("\n") + "\n";
    if (v["dry-run"]) return { code: 0, out: `would prune ${stale.length} loose threads idle > ${dur} (dry run, nothing written)\n${rows}` };
    let out = `pruned ${stale.length} loose threads idle > ${dur}\n${rows}`;
    for (const t of stale) out += (await write(() => ({ kind: "withdraw", role: LEAD_ROLE, thread: t.thread, repo: t.repo, body: `pruned: stale loose thread > ${dur}` }), "prune:" + t.thread)).out;
    await journalRetired(file, stale.map((t) => t.thread));
    return { code: 0, out };
  }
  if (command === "retire") {
    const all = v.all !== undefined;
    if (all === Boolean(positionals[0])) usage(all ? "retire takes <thread> or --all, not both" : "retire needs <thread> or --all");
    const { snapshots } = await load(), named = all ? null : snapshots.find((t) => t.thread === positionals[0]) ?? usage("unknown thread: " + positionals[0]);
    const { results, retireLine, text } = await reclaim(named ? [named] : snapshots, { dry: Boolean(v["dry-run"]), force: Boolean(v.force) });
    return named ? { code: ["skip", "kept", "partial"].includes(results[0].action) ? 1 : 0, out: retireLine(results[0]) + "\n" } : { code: 0, out: text ? text + "\n" : "no finished threads to retire\n" };
  }
  if (command === "serve") {
    const port = v.port === undefined ? 4200 : /^\d+$/.test(v.port) && Number(v.port) < 65536 ? Number(v.port) : usage("--port must be 0-65535");
    const { serve } = await import("./serve.js"), server = serve({ host: v.host ?? "127.0.0.1", port, env, exec });
    return { code: 0, out: `loomr serve on ${server.url} · ${file}\n` };
  }
  if (command === "send") {
    const target = positionals[0] || usage("send needs <terminal>"), text = (await textArg(positionals[1], stdin)) || usage("send needs a text (or -)");
    guardMod ??= await import("./guard.js");
    if (!v.raw && !guardMod.ENVELOPE.test(text)) throw new Exit(2, "refused: agent-to-agent message must start with <hc> or <loomr> (pass --raw for raw input)");
    const name = pickRuntime(target, v.runtime), sent = await makeRuntime(name, { env, exec }).send(target, text);
    if (!sent.ok) throw new Exit(1, `send to ${name} ${target} failed: ${sent.note}`);
    if (v.raw) recordRawSend(file, target, text);
    let logged = "";
    if (!v.raw) {
      const bound = sortThreads(foldThreads(await readEvents(file)).filter((t) => !t.retired && t.terminal === target))[0];
      if (bound) logged = `logged ${(await write(() => ({ kind: "reply", role: pickRole("reply", v.role, LEAD_ROLE), thread: bound.thread, repo: bound.repo, body: text }), null)).event.id} ${bound.thread}\n`;
    }
    return { code: 0, out: `sent ${name} ${target}\n${logged}` };
  }
  usage("unknown command: " + command);
}

export async function main(argv, deps) {
  try { const { code, out } = await run(argv, deps); if (out) await Bun.write(Bun.stdout, out); return code; }
  catch (err) { await Bun.write(Bun.stderr, `feed: ${err.message}\n${err.usage ? "usage: feed --help\n" : ""}`); return err instanceof Exit ? err.exit : 2; }
}
if (import.meta.main) {
  const a = process.argv.slice(2);
  if (a[0] === "guard" && ((a.length === 1 && !process.env.HC_TERMINAL_ID) || (a.length === 2 && (a[1] === "stop" || a[1] === "brief"))) && !existsSync(join(dirname(process.env.FEED_FILE || DEFAULT_FILE), "orchestrators"))) process.exit(0);
  // Bun on Windows can exit before a pending stdin read resolves in a .then chain; keep the loop alive until main settles.
  const keep = IS_WIN ? setInterval(() => {}, 1000) : null;
  main(a).then((code) => { if (keep) clearInterval(keep); process.exitCode = code; });
}
