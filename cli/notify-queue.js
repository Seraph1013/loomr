import { readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { NoAnswer, RUNTIMES, makeRuntime, runtimeOf } from "./runtime.js";
import { LEAD_ROLE, ringDeliverer, look, readThreads } from "./ledger.js";
import { claimGone, dropClaim, newClaim, openDb, pidDead, readTx, writeTx } from "./db.js";
import { sameHead } from "../core/ledger.js";
import { kvAdvance, kvAll, kvGet, kvPin, kvPut, kvUpdate } from "./store.js";
import { markerOf, terminalMarkers } from "./registry.js";
import { processInfo, processTable } from "./win32.js";
import { hcRows, listLiveOrchestrators, queryHc } from "./terminals.js";

export const pidPath = (file) => join(dirname(file), "serve.pid");

const UNIX_AT = 11644473600000, SLACK_MS = 2000, OURS = /^(?:loomr|loom|feed)\.exe$/i;
export function runsServe({ name, command, started, wrote }) {
  const args = String(command ?? "").trim().replace(/^(?:"[^"]*"|\S+)\s*/, ""), inTime = started <= wrote + SLACK_MS;
  if (OURS.test(name)) return command ? /^serve\b/.test(args) : inTime;
  return /^bun\.exe$/i.test(name) && (/(?:main|feed)\.js"?\s+serve\b/.test(args) || inTime);
}
export const holdsQueue = ({ name, started, claimed }) => (OURS.test(name) || /^bun\.exe$/i.test(name)) && started <= claimed + SLACK_MS;
export function queueHeld(path, pid) {
  if (!(pid > 0) || pidDead(pid)) return false;
  if (process.platform !== "win32") return true;
  const table = processTable(), p = table.get(pid);
  if (!table.size) return true;
  try { return Boolean(p) && holdsQueue({ name: p.name, started: Number(p.start / 10000n) - UNIX_AT, claimed: statSync(path).ctimeMs }); } catch { return true; }
}
export function servePid(file) {
  const path = pidPath(file);
  try {
    const pid = Number.parseInt(readFileSync(path, "utf8"), 10);
    if (!(pid > 0)) return null;
    if (process.platform !== "win32") { try { process.kill(pid, 0); return pid; } catch (e) { return e?.code === "EPERM" ? pid : null; } }
    const wrote = statSync(path).mtimeMs, table = processTable(), p = table.get(pid);
    if (!table.size) return pid;
    if (p && runsServe({ name: p.name, command: processInfo(pid)?.command, started: Number(p.start / 10000n) - UNIX_AT, wrote })) return pid;
    return null;
  } catch { return null; }
}
export function serveAlive(file) {
  const path = pidPath(file), read = () => { try { return readFileSync(path, "utf8") + statSync(path).mtimeMs; } catch { return null; } }, seen = read();
  if (seen === null) return false;
  if (servePid(file) !== null) return true;
  if (process.platform === "win32" && read() === seen) try { unlinkSync(path); } catch {}
  return false;
}
export const serveStop = (pid) => (process.platform === "win32" ? "process " + pid + "; press Ctrl+C in its terminal, or run taskkill /PID " + pid + " /F" : "process " + pid);
export const writeServePid = (file) => writeFileSync(pidPath(file), String(process.pid));
export function clearServePid(file) {
  try { if (readFileSync(pidPath(file), "utf8").trim() === String(process.pid)) unlinkSync(pidPath(file)); } catch {}
}

export function enqueueNotification(file, { to, runtime, thread, repo = null, role = "lead", kind = "evidence", summary, text = `evidence ready (${summary})`, msg, why, at = null, ts = new Date().toISOString() }) {
  const db = openDb(file), item = { to, runtime, thread, repo, role, kind, summary, text, msg, ts, ...(why ? { why } : {}), ...(at ? { at } : {}) };
  writeTx(db, () => db.query("INSERT INTO notify_queue(payload, enqueued_at) VALUES (?, ?)").run(JSON.stringify(item), ts));
  ringDeliverer(file);
}

export function formatMergedNotification(items) {
  if (items.some((i) => (i.kind ?? "evidence") !== "evidence" || i.gone)) return formatMixed(items);
  const by = new Map();
  for (const i of items) by.set(i.thread, { summary: i.summary, n: (by.get(i.thread)?.n ?? 0) + 1 });
  const part = ([t, { summary, n }]) => `${t} (${summary})${n > 1 ? " ×" + n : ""}`;
  const all = [...by];
  if (all.length === 1) { const [t, { summary, n }] = all[0]; return `<loomr> ${t} evidence ready (${summary})${n > 1 ? " ×" + n : ""} · loomr show ${t}`; }
  return `<loomr> ${all.length} threads evidence ready: ${all.map(part).join(" · ")} · loomr show <T>`;
}

function formatMixed(items) {
  const by = new Map();
  for (const i of items) {
    const kind = i.kind ?? "evidence", text = i.text ?? `evidence ready (${i.summary})`, k = [i.thread, kind, kind === "reply" ? text : ""].join("\0");
    by.set(k, { thread: i.thread, text, n: (by.get(k)?.n ?? 0) + 1 });
  }
  const parts = [...by.values()], threads = new Set(parts.map((p) => p.thread));
  const lines = parts.map(({ thread, text, n }) => `${thread} ${text}${n > 1 ? " ×" + n : ""}`);
  return `<loomr> ${parts.length > 1 ? parts.length + " notices: " : ""}${lines.join(" | ")} · loomr show ${threads.size === 1 ? parts[0].thread : "<T>"}`;
}

export function feedThreads(file) {
  try { return new Map(readThreads(file).map((t) => [t.thread, t])); } catch { return new Map(); }
}

const bare = (t) => String(t ?? "").replace(/^hc:/, "");
const WIN = process.platform === "win32", ANSWER_MS = 24 * 3600_000;
const queued = (file) => { try { return readTx(file, (db) => db?.query("SELECT payload FROM notify_queue ORDER BY id").all() ?? []).map((r) => JSON.parse(r.payload)); } catch { return []; } };
export const seatName = (file) => "loomr-deliver-" + createHash("sha256").update(resolve(file).toLowerCase()).digest("hex").slice(0, 32);
export const unsentCount = (file) => queued(file).length;
export const waitsForLead = (file) => { const all = queued(file); return { any: all.length > 0, only: all.length > 0 && all.every((i) => i.why === "no-lead") }; };
export function registerPosts(file, from, seq, items, ts = new Date().toISOString()) {
  const db = openDb(file), made = writeTx(db, () => {
    const cur = db.query("SELECT value FROM kv WHERE ns = 'deliver' AND key = 'seen'").get();
    if (cur && Number(cur.value) !== from) return false;
    for (const item of items) db.query("INSERT INTO notify_queue(payload, enqueued_at) VALUES (?, ?)").run(JSON.stringify({ ...item, ts }), ts);
    db.query("INSERT INTO kv(ns, key, value, version, updated_at) VALUES ('deliver', 'seen', ?1, 1, ?2) ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, version = kv.version + 1, updated_at = excluded.updated_at").run(String(seq), Date.now());
    return true;
  });
  if (made && items.length) ringDeliverer(file);
  return made;
}
export const unsentAnswers = (file, now = Date.now()) => queued(file).filter((i) => i.kind === "reply" && (i.why || now - Date.parse(i.ts) > 4000))
  .map((i) => ({ thread: i.thread, repo: i.repo ?? null, to: i.at ?? i.to ?? null, why: i.why ?? "slow", ts: i.ts }));
const openerOf = (file, thread) => { try { return look(file, (feed) => feed.timeline(thread).find((e) => e.kind === "intent" && e.role === LEAD_ROLE)?.terminal ?? null); } catch { return null; } };
export const ownerOf = (file, t) => t.dispatcher_terminal ?? openerOf(file, t.thread);
const mtimeOf = (p) => { try { return statSync(p).mtimeMs; } catch { return Number.NaN; } };

const onlyShell = (agent) => /(?:^|[\\/])(?:pwsh|powershell|cmd|bash|sh|zsh|fish|nu)(?:\.exe)?$/i.test(String(agent ?? ""));
export function liveSnapshot({ file, env = process.env, exec } = {}) {
  const lives = new Map(), leads = new Map();
  let asked = null, starts = null;
  const hcList = () => (asked ??= hcRows(exec));
  const live = async (runtime) => {
    if (!lives.has(runtime)) lives.set(runtime, runtime === "hc" ? new Map(RUNTIMES.hc.live({ terminals: await hcList() })) : await makeRuntime(runtime, { env, exec }).liveStatus());
    return lives.get(runtime);
  };
  const leadsOf = async (repo) => {
    if (!leads.has(repo)) leads.set(repo, repo ? await listLiveOrchestrators({ file, env, exec, repo, terminals: await hcList() }) : []);
    return leads.get(repo);
  };
  const startOf = async (id) => {
    if (!starts) {
      starts = new Map();
      try {
        for (const m of terminalMarkers(file)) {
          const t = bare(m.terminal), s = Date.parse(m.ts ?? "") || mtimeOf(markerOf(file, m.terminal));
          if (Number.isFinite(s) && !(starts.get(t) >= s)) starts.set(t, s);
        }
      } catch {}
    }
    return starts.get(bare(id)) ?? null;
  };
  async function lead({ repo = null, preferred = null, runtime = null, since = null } = {}) {
    let newest = null, top = -Infinity, silent = null;
    const leadsSeen = await leadsOf(repo).catch((e) => { if (!(e instanceof NoAnswer)) throw e; silent = e; return []; });
    if (WIN && preferred) {
      const own = leadsSeen.find((l) => l.guarded && bare(l.terminal) === bare(preferred));
      if (own) return { to: own.terminal, runtime: "hc", status: own.status ?? null };
    }
    for (const l of leadsSeen) {
      if (!l.guarded) continue;
      const s = (await startOf(l.terminal)) ?? -Infinity;
      if (!newest || s > top) { newest = l; top = s; }
    }
    if (preferred && !(WIN && (await hcList().catch(() => [])).some((x) => x.state === "live" && bare(x.address) === bare(preferred) && onlyShell(x.agent)))) {
      const rt = runtime ?? runtimeOf(preferred), map = await live(rt), key = [preferred, bare(preferred)].find((k) => map.has(k));
      if (key !== undefined) {
        const own = (await startOf(preferred)) ?? (Date.parse(since ?? "") || Infinity);
        if (!newest || bare(newest.terminal) === bare(preferred) || !(top > own)) return { to: preferred, runtime: rt, status: map.get(key) ?? null };
      }
    }
    if (!newest && silent) throw silent;
    return newest ? { to: newest.terminal, runtime: "hc", status: newest.status ?? null, ...(WIN && preferred ? { instead: bare(preferred) } : {}) } : null;
  }
  const terminal = async (id) => (await hcList()).find((t) => t.state === "live" && (bare(t.address) === bare(id) || t.name === id)) ?? null;
  return { live, lead, terminal };
}

export const leadKey = (repo, terminal) => repo + "@" + bare(terminal);
const validCursor = (c) => Boolean(c && typeof c === "object" && Number.isInteger(c.n) && c.n >= 0 && (c.id === null || typeof c.id === "string"));
const stamped = (cursor) => ({ id: cursor.id, n: cursor.n, ts: new Date().toISOString() });
const resetCursor = (file, key, cursor) => kvPin(file, "lead_cursor", key, stamped(cursor), cursor.n);
export const readLeadCursor = (file, key) => { const c = kvGet(file, "lead_cursor", key); return validCursor(c) ? { id: c.id, n: c.n } : null; };
export const commitLeadCursor = (file, key, cursor) => validCursor(cursor) && kvAdvance(file, "lead_cursor", key, stamped(cursor), cursor.n);

const INTERRUPT_KINDS = new Set(["blocked", "hold", "reply", "critical", "needs_unlocked", "attempt_failed"]);
const PIGGYBACK_KINDS = new Set(["shipped", "verified", "retired"]);
export function classifyInterrupt(item) {
  const kind = item?.kind ?? "evidence";
  if (INTERRUPT_KINDS.has(kind)) return "interrupt";
  if (PIGGYBACK_KINDS.has(kind)) return "piggyback";
  return kind === "evidence" && item?.auto ? "piggyback" : "interrupt";
}

const oneLineOf = (s, n = 120) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "\u2026" : t; };
const byteLen = (s) => Buffer.byteLength(s, "utf8");
const MORE = (n) => "+" + n + " more (loomr ls)";
export function formatDigest(items, maxBytes = 400) {
  if (!items.length) return "";
  const part = (i) => i.thread + " " + i.kind + (i.sha ? " " + i.sha : "");
  const line = (shown, rest) => "[since last turn: " + [...shown.map(part), ...(rest ? [MORE(rest)] : [])].join(" \u00b7 ") + "]";
  const all = line(items, 0);
  if (byteLen(all) <= maxBytes) return all;
  for (let k = Math.min(3, items.length - 1); k >= 0; k--) { const s = line(items.slice(0, k), items.length - k); if (byteLen(s) <= maxBytes) return s; }
  return line([], items.length).slice(0, maxBytes);
}

function newsFor(file, { repo, terminal, key }) {
  const cur = readLeadCursor(file, key);
  return look(file, (feed) => {
    const tail = feed.tail(), from = !cur ? null : cur.n === 0 || feed.idAt(cur.n) === cur.id ? cur.n : cur.id && feed.seqOf(cur.id);
    const fresh = from === null ? [] : feed.since(from, repo).filter((e) => !(e.terminal && bare(e.terminal) === bare(terminal)));
    return { tail, lost: from === null, fresh, snaps: new Map(fresh.length ? feed.threads().map((t) => [t.thread, t]) : []) };
  });
}
export function buildDeltaDigest(file, { repo, terminal, maxBytes = 400 } = {}) {
  const none = (nextCursor) => ({ text: "", items: [], nextCursor });
  if (!repo || !terminal) return none(null);
  const key = leadKey(repo, terminal), latest = new Map();
  let news;
  try { news = newsFor(file, { repo, terminal, key }); } catch { return none(null); }
  const { tail, lost, fresh, snaps } = news;
  if (lost) resetCursor(file, key, tail);
  if (!fresh.length) return none(tail);
  const sha7 = (h) => (typeof h === "string" && h.length >= 7 ? h.slice(0, 7) : null);
  for (const e of fresh) {
    if (e.kind === "auto_ship_ok" && e.thread) latest.set(e.thread, { thread: e.thread, kind: "shipped", summary: oneLineOf(e.body), sha: sha7(snaps.get(e.thread)?.evidence_head) });
    else if (e.kind === "verify" && e.evidence?.exit === 0 && e.evidence.head) {
      for (const t of snaps.values()) if (t.repo === repo && (!e.thread || t.thread === e.thread) && !t.retired && t.verified && sameHead(t.evidence_head, e.evidence.head))
        latest.set(t.thread, { thread: t.thread, kind: "verified", summary: oneLineOf(e.evidence.summary ?? e.evidence.cmd), sha: sha7(e.evidence.head) });
    } else if ((e.kind === "withdraw" || e.kind === "supersede") && e.thread) latest.set(e.thread, { thread: e.thread, kind: "retired", summary: oneLineOf(e.body ?? e.kind), sha: null });
  }
  const items = [...latest.values()].sort((a, b) => (a.thread < b.thread ? -1 : a.thread > b.thread ? 1 : 0));
  return { text: formatDigest(items, maxBytes), items, nextCursor: tail };
}

export async function deliverToLead({ file, repo, terminal, msg, send }) {
  let digest = { text: "", items: [], nextCursor: null };
  try { digest = buildDeltaDigest(file, { repo, terminal }); } catch {}
  const text = digest.text ? (msg ? digest.text + "\n" + msg : digest.text) : msg;
  const result = await send(text);
  if (result?.ok && digest.text && digest.nextCursor) { try { commitLeadCursor(file, leadKey(repo, terminal), digest.nextCursor); } catch {} }
  return { ok: Boolean(result?.ok), result, synced: result?.ok ? digest.items : [] };
}

export const holds = (status) => status === "working" || status === "blocked";

const moot = (t, kind = "evidence") => Boolean(t && (t.retired || (kind === "evidence" && t.verified) || (kind === "blocked" && !t.blocked_kind)));

const RELEASED = "state = 'pending', claim_owner_pid = NULL, claim_token = NULL, claimed_at = NULL";
function claimQueued(file, token) {
  const seen = readTx(file, (db) => db?.query("SELECT state, claim_owner_pid AS pid, claim_token AS token, MIN(claimed_at) AS at FROM notify_queue GROUP BY 1, 2, 3").all() ?? []);
  const gone = seen.filter((r) => r.state === "claimed" && claimGone(r)).map((r) => r.token);
  if (!gone.length && !seen.some((r) => r.state === "pending")) return [];
  const db = openDb(file);
  return writeTx(db, () => {
    const free = db.query("SELECT id, payload, state, claim_token AS token FROM notify_queue ORDER BY id").all().filter((r) => r.state === "pending" || gone.includes(r.token));
    for (const { id } of free) db.query("UPDATE notify_queue SET state = 'claimed', claim_owner_pid = ?, claim_token = ?, claimed_at = ? WHERE id = ?").run(process.pid, token, Date.now(), id);
    return free.map((r) => ({ id: r.id, item: JSON.parse(r.payload) }));
  });
}
function settleClaim(file, token, keep) {
  const db = openDb(file);
  return writeTx(db, () => {
    for (const { id, item } of keep) db.query("UPDATE notify_queue SET payload = ?, " + RELEASED + " WHERE id = ? AND claim_token = ?").run(JSON.stringify(item), id, token);
    db.query("DELETE FROM notify_queue WHERE claim_token = ?").run(token);
    return db.query("SELECT COUNT(*) AS n FROM notify_queue WHERE state = 'pending'").get().n;
  });
}

export async function flushNotifyQueue({ file, env = process.env, exec, now = Date.now(), maxWaitMs = 5 * 60 * 1000 } = {}) {
  const token = newClaim();
  try {
    const rows = claimQueued(file, token);
    if (!rows.length) return { sent: 0, dropped: 0, pending: 0 };
    let out;
    try { out = await deliverBatch(rows, { file, env, exec, now, maxWaitMs }); } catch { out = { sent: 0, dropped: 0, keep: rows }; }
    return { sent: out.sent, dropped: out.dropped, pending: settleClaim(file, token, out.keep) };
  } finally { dropClaim(token); }
}

const replaced = (file, t, i) => {
  if (!t || !i.event) return false;
  if (i.kind === "blocked") return t.blocked_event_id !== i.event;
  return i.kind === "evidence" && look(file, (feed) => feed.timeline(t.thread).findLast((e) => e.kind === "evidence" || e.kind === "dispatch"))?.id !== i.event;
};
const because = (held, why) => (WIN ? held.map(({ id, item }) => ({ id, item: { ...item, why } })) : held);
export const insteadOf = (text, gone) => (text.includes(" is gone]") ? text : text + " [its own Lead " + gone + " is gone]");
async function deliverBatch(rows, { file, env, exec, now, maxWaitMs }) {
  const groups = new Map(), keep = [];
  let sent = 0, dropped = 0, snap = null;
  const threads = feedThreads(file), lastEvidence = new Map();
  for (const { id, item: i } of rows) if ((i.kind ?? "evidence") === "evidence") lastEvidence.set(i.thread, id);
  for (const row of rows) {
    const { id, item: i } = row;
    const t = threads.get(i.thread);
    const kind = i.kind ?? "evidence", own = WIN && (i.role ?? "lead") === "lead", answer = own && kind === "reply", stays = answer || (own && Boolean(t) && (kind === "evidence" || kind === "blocked"));
    if (own && replaced(file, t, i)) { dropped++; continue; }
    if ((!answer && moot(t, i.kind)) || classifyInterrupt(i) === "piggyback" || ((i.kind ?? "evidence") === "evidence" && lastEvidence.get(i.thread) !== id)) { dropped++; continue; }
    let dest;
    try {
      snap ??= liveSnapshot({ file, env, exec });
      dest = (i.role ?? "lead") === "lead"
        ? await snap.lead({ repo: i.repo ?? t?.repo ?? null, preferred: i.to, runtime: i.runtime, since: t?.dispatched_at ?? null })
        : (await snap.live(i.runtime)).has(i.to) ? { to: i.to, runtime: i.runtime, status: (await snap.live(i.runtime)).get(i.to) ?? null } : null;
    } catch (e) { keep.push(...(e instanceof NoAnswer ? because([row], "no-answer") : [row])); continue; }
    if (!dest && stays && (!t?.retired || now - Date.parse(i.ts) < ANSWER_MS)) { const { at: _at, ...item } = i; keep.push({ id, item: { ...item, why: "no-lead" } }); continue; }
    if (!dest) { dropped++; continue; }
    const k = dest.runtime + "\0" + dest.to;
    if (!groups.has(k)) groups.set(k, { dest, held: [] });
    const repo = i.repo ?? t?.repo ?? null, sends = { ...i, ...(dest.instead ? { text: insteadOf(i.text ?? `evidence ready (${i.summary})`, dest.instead), gone: true } : {}), to: dest.to, runtime: dest.runtime, repo };
    groups.get(k).held.push({ id, sends, item: own ? { ...i, at: dest.to, repo } : sends });
  }
  for (const { dest: { to, runtime, status }, held } of groups.values()) {
    try {
      const group = held.map((h) => h.sends);
      const oldest = Math.min(...group.map((i) => Date.parse(i.ts) || now));
      if (holds(status) && now - oldest < maxWaitMs) { keep.push(...because(held, status)); continue; }
      const rt = makeRuntime(runtime, { env, exec }), msg = formatMergedNotification(group);
      const lead = group.every((i) => (i.role ?? "lead") === "lead"), repo = lead ? [...new Set(group.map((i) => i.repo).filter(Boolean))][0] ?? null : null;
      const said = repo ? (await deliverToLead({ file, repo, terminal: to, msg, send: (text) => rt.send(to, text) })).result : await rt.send(to, msg);
      if (said?.ok) sent += held.length; else keep.push(...because(held, said?.kind ?? "failed"));
    } catch { keep.push(...because(held, "failed")); }
  }
  return { sent, dropped, keep };
}

const shown = (role) => (role === "orchestrator" ? "lead" : role);
export const workerNotice = ({ thread, role, kind, summary, eventId }) =>
  `<loomr> ${thread} ${shown(role)} ${kind} (${oneLineOf(summary, 80)}) · loomr body ${eventId}`;

export const WATCHDOG_GRACE_MS = 15_000;
export const KICK_TRIES = 2;
const validArm = (x) => Boolean(x && typeof x === "object" && !Array.isArray(x) && x.terminal && x.thread && x.eventId);
export const readArms = (file) => kvAll(file, "watchdog").filter(validArm).sort((a, b) => (bare(a.terminal) < bare(b.terminal) ? -1 : bare(a.terminal) > bare(b.terminal) ? 1 : 0));
export function armWatchdog(file, { thread, repo = null, terminal, eventId, headAtSend = null, turnAtSend = null, sentAt = Date.now() }) {
  try {
    const arm = { thread, repo, terminal, eventId, headAtSend: headAtSend || null, turnAtSend: Number.isInteger(turnAtSend) ? turnAtSend : 0, sentAt, kicks: 0, kickAttempts: 0 };
    kvPut(file, "watchdog", bare(terminal), arm);
    ringDeliverer(file);
    return arm;
  } catch { return null; }
}
const sameArm = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const advanceArm = (file, arm, next) => kvUpdate(file, "watchdog", bare(arm.terminal), (cur) => (sameArm(cur, arm) ? next : undefined));
const workerMoved = (file, arm) => look(file, (feed) => { const at = feed.seqOf(arm.eventId); return at !== null && feed.timeline(arm.thread, at).some((e) => e.role === "worker"); });

const QUIET = new Set(["done", "idle"]);
export function evaluateWatchdog(arm, { term = null, hasNewEvent = false, headNow = null, now = Date.now(), graceMs = WATCHDOG_GRACE_MS } = {}) {
  if (hasNewEvent || (headNow && arm.headAtSend && headNow !== arm.headAtSend)) return "HEALTHY_DISARM";
  const status = term?.status ?? null;
  if (!term || status === "offline" || status === "error") return "ESCALATE";
  if (!QUIET.has(status)) return "WAIT";
  const turn = Number.isInteger(term.turn) ? term.turn : 0, armed = Number.isInteger(arm.turnAtSend) ? arm.turnAtSend : 0;
  if (turn <= armed && now - arm.sentAt < graceMs) return "WAIT";
  return arm.kicks >= 1 || (arm.kickAttempts ?? 0) >= KICK_TRIES ? "ESCALATE" : "KICK_ONCE";
}

export const kickText = (arm) => `<loomr> ${arm.thread} watchdog: you stopped with no progress/evidence after ${arm.eventId}. Run loomr show ${arm.thread} --full and proceed or raise blocked.`;

export async function tickWorkerWatchdog({ file, env = process.env, exec, now = Date.now(), graceMs = WATCHDOG_GRACE_MS } = {}) {
  const out = { kicked: [], escalated: [], disarmed: [], waiting: [] };
  const arms = readArms(file);
  if (!arms.length) return out;
  const { ok, list: terminals } = await queryHc(exec);
  if (!ok) return { ...out, waiting: arms.map((a) => a.thread) };
  const threads = new Map(readThreads(file).map((t) => [t.thread, t]));
  for (const arm of arms) {
    const t = threads.get(arm.thread);
    if (!t || t.retired || bare(t.terminal) !== bare(arm.terminal)) { advanceArm(file, arm, null); out.disarmed.push(arm.thread); continue; }
    const hasNewEvent = workerMoved(file, arm);
    let headNow = null;
    if (t.worktree && arm.headAtSend) {
      const r = await exec(["git", "-C", t.worktree, "rev-parse", "HEAD"]).catch(() => null);
      headNow = r?.code === 0 ? String(r.stdout ?? "").trim() || null : null;
    }
    const term = terminals.find((x) => x.state === "live" && (bare(x.address) === bare(arm.terminal) || x.name === arm.terminal)) ?? null;
    const verdict = evaluateWatchdog(arm, { term, hasNewEvent, headNow, now, graceMs });
    if (verdict === "HEALTHY_DISARM") { advanceArm(file, arm, null); out.disarmed.push(arm.thread); continue; }
    if (verdict === "WAIT") { out.waiting.push(arm.thread); continue; }
    if (verdict === "KICK_ONCE") {
      const sent = await makeRuntime(t.runtime ?? runtimeOf(arm.terminal), { env, exec }).send(arm.terminal, kickText(arm)).catch(() => ({ ok: false }));
      advanceArm(file, arm, sent.ok ? { ...arm, kicks: 1, turnAtSend: Number.isInteger(term?.turn) ? term.turn : arm.turnAtSend, sentAt: now } : { ...arm, kickAttempts: (arm.kickAttempts ?? 0) + 1 });
      if (sent.ok) out.kicked.push(arm.thread);
      continue;
    }
    const why = !term ? "is offline" : term.status === "error" ? "is in error" : arm.kicks >= 1 ? "stopped again after a kick" : `could not be kicked (${arm.kickAttempts} sends failed)`;
    enqueueNotification(file, { to: t.dispatcher_terminal ?? null, runtime: "hc", thread: arm.thread, repo: arm.repo ?? t.repo ?? null, role: "lead", kind: "hold",
      summary: why, text: `watchdog: worker ${arm.terminal} ${why}, with no progress/evidence after ${arm.eventId}`, ts: new Date(now).toISOString() });
    advanceArm(file, arm, null);
    out.escalated.push(arm.thread);
  }
  return out;
}
