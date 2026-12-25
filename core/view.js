import { tr } from "./i18n.js";
import { LOOMR } from "./place.js";
import { saysApprove } from "./approval.js";

export const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export const STREAM_LIMIT = 40, POST_LIMIT = 120, POST_CHARS = 240, SUMMARY_CHARS = 130, RECEIPT_MS = 3000, HISTORY_PAGE = 10, HISTORY_STEP = 20;
export const ACTOR = { orchestrator: "O", worker: "W", human: "Y", system: "S" };
export const ROLE_NAME = { orchestrator: "Lead", worker: "worker", human: "You", system: "System" };
export const ROLE_TAG = { orchestrator: "LEAD", worker: "WORKER", human: "YOU", system: "SYS" };
export const ACTION = { intent: "intent", dispatch: "dispatched", progress: "progress", evidence: "evidence", decision: "decided", blocked: "blocked", reply: "replied", verify: "verified", reparent: "moved", observe_ok: "observed ok", observe_drift: "observed drift",
  withdraw: "withdrew", supersede: "replaced it", attempt_fail: "attempt failed", attempt_bounce: "sent back", attempt_cancel: "attempt dropped", proof: "passed the automatic check", auto_hold: "put on hold", auto_resume: "took off hold", auto_pause: "paused automatic work", auto_unpause: "resumed automatic work",
  auto_delivered: "merged", auto_ship_fail: "did not ship", auto_ship_ok: "shipped", workspace_hold: "workspace waits", workspace_ready: "workspace is ready" };
export const JUDGED = Object.freeze({ check: "Check failed", owns: "Changed files outside its task", policy: "Touches files only you may merge", goodhart: "Weakened the tests", manifold: "Repo health got worse", rebase: "Conflicts with main", proof: "The proof no longer fits", git: "Git could not go on", sandbox: "No sandbox to run the check in" });
const DEFAULT_NOTE = "Post evidence for each acceptance criterion in the thread.";

export const feedBin = (h) => LOOMR ?? `${h}/.local/bin/loomr`;
export const stateDir = (h) => `${h}/loomr/.state`;
export const firstLine = (s) => String(s ?? "").trim().split("\n")[0];
export const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

function cpCut(s, max) {
  if (s.length <= max) return { done: true, cut: s.length };
  let i = 0, n = 0, cut = 0;
  while (i < s.length && n < max) {
    const step = s.codePointAt(i) > 0xffff ? 2 : 1;
    if (n < max - 1) cut = i + step;
    i += step; n++;
  }
  return { done: i >= s.length, cut: cut || i };
}

export function clip(text, max) {
  const s = oneLine(text), { done, cut } = cpCut(s, max);
  return done ? s : s.slice(0, cut) + "…";
}

export const isPending = (t) => t.status.startsWith("BLOCKED");
export const isLive = (t) => t.status.startsWith("LIVE");
export const isReady = (t) => !t.retired && !t.shell && t.status === "OPEN" && t.needs_open.length === 0;
export const isStale = (t) => !t.retired && t.status === "STALE";
export const pendingOf = (threads) => threads.filter(isPending);
const SAID = new Set(["Approve", "Not now"]);
export const choiceSays = (label) => (SAID.has(label) ? tr(label) : label);
export const choicesOf = (t) => (t.blocked_options ?? []).map((o) => ({ label: String(o.label), recommended: o.recommended === true, ...(t.blocked_kind === "awaiting_approval" && saysApprove(o.label) ? { approves: true } : {}) }));

export const stuckOf = (threads, { gates = {}, leads = {} } = {}) => {
  const at = new Map(threads.filter((t) => t.terminal && !t.retired).map((t) => [t.terminal, t])), out = [];
  for (const [id, g] of Object.entries(gates)) { const t = at.get(id) ?? null; if (!t || !isPending(t)) out.push({ terminal: id, kind: g.kind, agent: g.agent ?? leads[id]?.agent ?? null, thread: t, repo: t?.repo ?? leads[id]?.repo ?? null, name: t?.title ?? leads[id]?.name ?? leads[id]?.repo ?? null }); }
  for (const t of threads) if (t.terminal && !gates[t.terminal] && !t.retired && !isPending(t) && (t.terminal_status === "blocked" || t.terminal_status === "error")) out.push({ terminal: t.terminal, kind: t.terminal_status === "error" ? "error" : "permission", agent: null, thread: t, repo: t.repo, name: t.title });
  return out;
};
export const unsentOf = (threads, { unsent = [], gates = {} } = {}) => unsent.flatMap((u) => { const t = threads.find((x) => x.thread === u.thread); return t && !t.retired ? [{ ...u, title: t.title ?? t.thread, repo: u.repo ?? t.repo, why: u.to && gates[u.to] ? "blocked" : u.why }] : []; });
export const unsentWhy = (why) => tr(why === "no-lead" ? "This project's Lead is not running. Start one with New Lead, and it gets the answer." : why === "blocked" ? "The Lead's terminal waits for a confirmation. Answer it there first."
  : why === "working" ? "The Lead is busy. It gets the answer when it stops." : why === "box_not_empty" || why === "not_started" ? "The Lead's input box still holds text. Send or clear it in the terminal." : "The Lead could not be reached yet. Loomr keeps trying.");
export const waitingIn = (threads, desk) => [...pendingOf(threads), ...stuckOf(threads, desk), ...unsentOf(threads, desk).filter((u) => u.why !== "working")];

const lowKey = (s) => String(s ?? "").trim().toLowerCase();
export function scopeRepo(space, repos = []) {
  const known = [...new Set(repos)];
  const names = [space?.name, String(space?.folder ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop()].map(lowKey).filter((n) => n && n !== "~");
  for (const n of names) { const hit = known.find((r) => lowKey(r) === n); if (hit) return hit; }
  for (const n of names) { const hits = known.filter((r) => lowKey(r).startsWith(n + "-")); if (hits.length === 1) return hits[0]; }
  return null;
}
export const shownRepo = (mode, space, repos) => (mode === "project" ? scopeRepo(space, repos) : null);
export const inScope = (threads, repo) => (repo ? threads.filter((t) => t.repo === repo) : threads);
export const offScopeBlocked = (threads, repo) => (repo ? threads.reduce((n, t) => n + (t.repo !== repo && isPending(t) ? 1 : 0), 0) : 0);
export const threadRepos = (threads) => [...new Set(threads.map((t) => t.repo).filter(Boolean))].sort();
export const defaultScope = (space, threads) => scopeRepo(space, threadRepos(threads));
export function scopeChips(threads, picked = null) {
  const blocked = new Map();
  let allBlocked = 0;
  for (const t of threads) if (isPending(t)) { allBlocked++; blocked.set(t.repo, (blocked.get(t.repo) ?? 0) + 1); }
  const repos = [...new Set([...threadRepos(threads), ...(picked ? [picked] : [])])].sort();
  return [{ repo: null, label: "All", blocked: allBlocked }, ...repos.map((r) => ({ repo: r, label: r, blocked: blocked.get(r) ?? 0 }))];
}

export const receiptOf = (ok, text, now) => ({ ok, text, until: now + RECEIPT_MS });
export const liveReceipt = (r, now) => (r && now < r.until ? r : null);
export const LED_COLOR = Object.freeze({ blocked: "red", working: "green", unverified: "amber", idle: "amber", offline: "hollow" });
const toneOf = (status) => (status === "blocked" || status === "error" ? "blocked" : status === "working" ? "working" : "idle");

export const TERMINAL_STATES = Object.freeze({
  blocked: Object.freeze({ label: "Blocked", tone: "blocked" }),
  working: Object.freeze({ label: "Working", tone: "working" }),
  idle: Object.freeze({ label: "Idle", tone: "idle" }),
  offline: Object.freeze({ label: "Offline", tone: "offline" }),
});
export const terminalState = (term, thread = null) => TERMINAL_STATES[!term ? "offline" : thread && isPending(thread) ? "blocked" : toneOf(term.status)];
export const leadState = ({ mode, status = null, waiting = false, link = "idle" }) => {
  if (mode === "herdr") return terminalState({ status });
  if (mode === "loading") return TERMINAL_STATES.idle;
  return TERMINAL_STATES[waiting ? "working" : link === "error" ? "blocked" : link === "idle" ? "offline" : "idle"];
};

export const STATES = Object.freeze({
  live: Object.freeze({ label: "Live", tone: "working" }),
  unverified: Object.freeze({ label: "Unverified", tone: "unverified" }),
  failed: Object.freeze({ label: "Failed", tone: "blocked" }),
  gone: Object.freeze({ label: "Worker gone", tone: "blocked" }),
  own: Object.freeze({ label: "Verified · own check", tone: "done", mark: "✓", own: true }),
  observing: Object.freeze({ label: "Observing", tone: "unverified" }),
  verified: Object.freeze({ label: "Verified", tone: "done", mark: "✓" }),
});
const JUDGES = new Set(["evidence", "verify", "dispatch"]), REFUSED = new Set(["attempt_fail", "attempt_bounce"]);
export function troubleOf(t, events = []) {
  if (!t || t.retired || isWorking(t) || isVerified(t) || t.observing || isPending(t)) return null;
  if (t.trouble) return t.trouble;
  const last = events.findLast((e) => REFUSED.has(e.kind) || JUDGES.has(e.kind) && (e.kind === "dispatch" || (e.evidence && e.evidence.exit != null)));
  const own = t.verify?.head && t.evidence_head && (!t.verify.thread || t.verify.thread === t.thread) && t.verify.head.slice(0, 7) === t.evidence_head.slice(0, 7) ? t.verify : null;
  if (own && own.exit !== 0 && !(last && last.ts > own.ts)) return { kind: "failed", exit: own.exit };
  if (REFUSED.has(last?.kind)) return { kind: "failed", exit: last.evidence?.exit ?? null, gate: last.gate ?? null };
  if (last && last.kind !== "dispatch" && last.evidence.exit !== 0) return { kind: "failed", exit: last.evidence.exit };
  return t.status === "STALE" && t.terminal && !t.evidence_head ? { kind: "gone" } : null;
}
const failedIn = (t, events) => { const x = troubleOf(t, events); return x?.kind === "failed" ? x : null; };
export const basisOf = (t, events = []) => t?.basis ?? events.findLast((e) => e.kind === "verify" && e.evidence?.exit === 0)?.evidence?.basis ?? null;
export const unconfinedOf = (t, events = []) => t?.unconfined === true || events.findLast((e) => e.kind === "dispatch")?.assignee?.unconfined === true;
export const isWorking = (t) => t?.terminal_status === "working";
export const isVerified = (t) => t?.verified === true && !t.observing;
export const threadState = (t) => (isWorking(t) ? "live" : isVerified(t) ? "verified" : "unverified");
export const terminalBlocked = (t) => toneOf(t?.terminal_status) === "blocked";
export const terminalAlert = (t) => (t.terminal_status === "error" ? tr("Terminal error: @{0}", t.terminal ?? "?") : tr("Terminal blocked: @{0} waits on a prompt", t.terminal ?? "?"));
export function taskStatus(t) {
  if (isPending(t)) return { label: "Blocked", tone: "blocked" };
  if (terminalBlocked(t)) return { label: "Blocked", tone: "blocked", terminal: true };
  return STATES[t?.observing && !isWorking(t) ? "observing" : threadState(t)];
}
export function cardStatus(c, group, now) {
  const grp = group ?? c.group ?? null;
  if (grp === "snoozed" && c.snoozedUntil) return { label: snoozeLeft(c.snoozedUntil, now), tone: "offline" };
  if (c.trouble) return STATES[c.trouble.kind];
  const st = taskStatus(c.thread);
  return st === STATES.verified && c.basis === "own" ? STATES.own : st;
}
const SETTLED_RE = /^(VERIFIED|WITHDRAWN|SUPERSEDED)/;
export function rowTerminal(t, e = null) {
  const term = t?.terminal || (e?.role === "worker" ? e.terminal : null);
  return term && !(SETTLED_RE.test(String(t?.status ?? "")) && !t?.terminal_status) ? term : null;
}
export function pastWorker(t, e = null, events = []) {
  if (!events.length && t?.past_worker) return t.past_worker;
  const by = events.findLast((x) => x.role === "worker") ?? (e?.role === "worker" ? e : null), term = t?.terminal || by?.terminal;
  if (term) return "@" + term;
  const name = t?.worker || (by ? handleOf(by) : null);
  return name && name !== "?" ? name : null;
}
export const COMPACT_GROUPS = new Set(["failed", "unverified", "verified", "snoozed"]);
export const isCompactGroup = (g) => COMPACT_GROUPS.has(g);
export function compactRow(c, group, now) {
  const t = c.thread, grp = group ?? c.group ?? null, st = cardStatus(c, grp, now);
  return { title: t.title ?? t.thread, label: st.label, tone: st.tone, time: grp === "snoozed" && c.snoozedUntil ? st.label : age(t.updated, now), mark: st.mark ?? null, own: st.own === true };
}
export const BLOCKED_TAG = Object.freeze({ awaiting_approval: "Approval", needs_input: "Needs input", observe_breaker: "Drifted twice", observe_timeout: "Observation overdue" });
export const blockedTag = (k) => BLOCKED_TAG[k] ?? BLOCKED_TAG.needs_input;

export function pinArtifacts(list, max = 2) {
  if (!list.length || max <= 0) return [];
  const seen = new Set(), out = [];
  for (const a of [...list].sort((a, b) => (b.explicit - a.explicit) || (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))) {
    if (seen.has(a.url)) continue;
    seen.add(a.url); out.push(a);
    if (out.length === max) break;
  }
  return out;
}
export const hrefOf = (url) => (/^https?:\/\/[^\s]+$/i.test(String(url ?? "")) ? url : null);
export const openTarget = (url, home) => { const u = String(url ?? ""); return hrefOf(u) ?? (u.startsWith("/") ? u : u.startsWith("~/") ? home + u.slice(1) : null); };

export const streamOf = (threads) => threads.filter((t) => !t.retired).sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0)).slice(0, STREAM_LIMIT);

export function viewedThreads(threads, extra = []) {
  const want = streamOf(threads);
  if (extra.length) {
    const seen = new Set(want.map((t) => t.thread)), need = new Set(extra);
    for (const t of threads) if (!t.retired && need.has(t.thread) && !seen.has(t.thread)) want.push(t);
  }
  return want;
}
const parsed = (r) => { if (r.code !== 0) throw new Error(firstLine(r.stderr || r.stdout) || "feed exit " + r.code); return JSON.parse(r.stdout); };
const extrasOf = (view) => ({ ...(view.limits ? { limits: view.limits } : {}), ...(view.limit_asks ? { limitAsks: view.limit_asks } : {}) });
export async function loadFeed(feed, cache = new Map(), extra = [], { desk = false } = {}) {
  const view = parsed(await feed(["view", "--json", ...(desk ? ["--desk"] : []), ...(extra.length ? ["--threads", extra.join(",")] : [])]));
  const byId = new Map(view.threads.map((t) => [t.thread, t]));
  const entries = Object.entries(view.events).map(([id, events]) => {
    const t = byId.get(id), stamp = t.updated + "|" + t.events, hit = cache.get(id);
    return [id, hit?.stamp === stamp ? hit : { stamp, events }];
  });
  return { threads: view.threads, events: new Map(entries), ...extrasOf(view), ...(desk ? { leads: view.leads ?? {}, gates: view.gates ?? {}, unsent: view.unsent ?? [] } : {}) };
}

const MD_HINT = /[`~#>\-*+[_]/;
const MARKDOWN = [[/^\s{0,3}(```|~~~).*$/gm, ""], [/^\s{0,3}#{1,6}\s.*$/gm, ""], [/^\s{0,3}>\s?/gm, ""], [/^\s*[-*+]\s+/gm, ""], [/!?\[([^\]]*)\]\([^)]*\)/g, "$1"], [/\*\*|__|~~|`/g, ""]];
export function lru({ entries, bytes = Infinity, weigh = () => 0, onDrop = () => {} }) {
  const kept = new Map();
  let held = 0;
  const drop = (k) => { held -= weigh(k, kept.get(k)); kept.delete(k); };
  return {
    get size() { return kept.size; }, get bytes() { return held; }, all: () => kept.entries(),
    get(k) { const v = kept.get(k); if (v !== undefined) { kept.delete(k); kept.set(k, v); } return v; },
    set(k, v) {
      if (kept.has(k)) drop(k);
      const w = weigh(k, v);
      if (w > bytes) return;
      kept.set(k, v); held += w;
      while (kept.size > entries || held > bytes) { const old = kept.keys().next().value; drop(old); onDrop(old); }
    },
    delete: (k) => { if (kept.has(k)) drop(k); },
  };
}
const PLAIN_CACHE = lru({ entries: 4096, bytes: 2 ** 21, weigh: (raw, out) => 2 * (raw.length + out.length) });
export function plain(text) {
  if (!text) return "";
  const raw = String(text), hit = PLAIN_CACHE.get(raw);
  if (hit !== undefined) return hit;
  const out = oneLine(MD_HINT.test(raw) ? MARKDOWN.reduce((s, [re, to]) => s.replace(re, to), raw) : raw);
  PLAIN_CACHE.set(raw, out);
  return out;
}

const tidy = (s) => s.split("\n").map(oneLine).join("\n").replace(/\n{3,}/g, "\n\n").trim();
export function plainLines(text) {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  return tidy(MD_HINT.test(raw) ? MARKDOWN.reduce((s, [re, to]) => s.replace(re, to), raw) : raw) || tidy(raw);
}
export const BODY_LINES = 10, BODY_CHARS = 400;
export function bodyOf(text) {
  const full = plainLines(text);
  if (!full.includes("\n")) return summaryOf(text, SUMMARY_CHARS);
  const all = full.split("\n"), shown = [];
  let room = BODY_CHARS;
  for (const line of all) { if (shown.length === BODY_LINES || room < 1) break; const { done, cut } = cpCut(line, room); shown.push(done ? line : line.slice(0, cut) + "\u2026"); room -= line.length; }
  const cut = shown.join("\n").trimEnd();
  return { text: cut, full, clipped: cut !== full };
}

const PATH_NOISE = /([a-z][a-z0-9+.-]*:\/\/[^\s，。、；：！？）》】"']+)|((?:~\/|\/)[^\s/，。、；：！？（）()【】《》"']+(?:\/[^\s/，。、；：！？（）()【】《》"']+){2,}\/?)|([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){2,}\.[A-Za-z0-9]{1,8})/g;
const calmPlain = (base) => (!base || !base.includes("/") ? base : oneLine(base.replace(PATH_NOISE, (m, uri) => {
  if (uri) return uri;
  const tail = m.match(/[.,;:!?]+$/)?.[0] ?? "", core = tail ? m.slice(0, -tail.length) : m, name = core.replace(/\/+$/, "").split("/").pop();
  return (name ? name + (core.endsWith("/") ? "/" : "") : core) + tail;
})));
export const calmText = (text) => calmPlain(plain(text) || oneLine(text));

const SUMMARY_CACHE = lru({ entries: 256, bytes: 2 ** 20, weigh: (k, r) => 2 * (k.length + r.text.length + r.full.length) });
export function summaryOf(text, max = SUMMARY_CHARS) {
  const k = max + "\0" + (text ?? ""), hit = SUMMARY_CACHE.get(k);
  if (hit) return hit;
  const full = plain(text) || oneLine(text), calm = calmPlain(full), { done, cut } = cpCut(calm, max);
  let res;
  if (done) res = Object.freeze({ text: calm, full, clipped: calm !== full });
  else {
    const head = calm.slice(0, cut), floor = Math.floor(head.length * 0.7);
    let pos = -1;
    for (let i = head.length - 1; i >= floor; i--) if ("。！？；;".includes(head[i])) { pos = i + 1; break; }
    if (pos < 0) for (let i = head.length - 1; i >= floor; i--) if ("，、, ".includes(head[i])) { pos = i; break; }
    const out = (pos > 0 ? head.slice(0, pos) : head).replace(/[，、,;；：:\s]+$/, "") || head.trim();
    res = Object.freeze({ text: out + (/[。！？]$/.test(out) ? "" : "…"), full, clipped: true });
  }
  SUMMARY_CACHE.set(k, res);
  return res;
}

export const fullPostText = (e) => (e.kind === "dispatch" ? ["→ " + (e.assignee?.worker ?? "?"), plain(e.body)] : e.kind === "intent" ? [plain(e.title), plain(e.body)] : [plain(e.body)]).filter(Boolean).join(" · ");
export const postText = (e) => clip(fullPostText(e), POST_CHARS);
export const handleOf = (e) => e.terminal || String(e.author ?? "?").split(":").at(-1);
export const postByline = (e) => (e.role === "human" ? tr("You") : e.role === "system" ? tr("System") : e.role === "orchestrator" ? (handleOf(e) === "?" ? "Lead" : `Lead ${handleOf(e)}`) : handleOf(e));

const THREAD_POSTS_CACHE = new WeakMap();
export function postsOf(threads, events, limit = POST_LIMIT) {
  const posts = [];
  for (const t of threads) {
    const list = events.get(t.thread)?.events;
    if (!list?.length) continue;
    let cached = THREAD_POSTS_CACHE.get(list);
    if (!cached || cached.len !== list.length || cached.title !== t.title || cached.threadId !== t.thread) {
      const quote = { thread: t.thread, title: plain(t.title) || t.thread }, items = [];
      let last = null;
      for (const e of list) {
        if (e.role === "system" && e.kind === "progress") continue;
        const text = postText(e);
        if (!text && !e.evidence) continue;
        const said = text + "|" + (e.evidence?.summary ?? "");
        if (said === last) continue;
        last = said;
        items.push({ event: e, text, quote: e.kind === "intent" ? null : quote });
      }
      THREAD_POSTS_CACHE.set(list, (cached = { len: list.length, title: t.title, threadId: t.thread, items }));
    }
    for (const item of cached.items) posts.push({ event: item.event, thread: t, text: item.text, quote: item.quote });
  }
  return posts.sort((a, b) => (a.event.ts < b.event.ts ? 1 : a.event.ts > b.event.ts ? -1 : 0)).slice(0, limit);
}

export const evidenceLine = (ev) => "⊢ " + [ev.cmd && "$ " + ev.cmd, ev.exit != null && "exit " + ev.exit, ev.head && "@" + ev.head.slice(0, 7), ev.summary && plain(ev.summary)].filter(Boolean).join(" · ");
const EV_LINK = /https?:\/\/[^\s"'<>)\]}]+/i;
export function evidenceUrl(ev) {
  if (!ev) return null;
  if (ev.url) return ev.url;
  const hit = (ev.summary?.includes("http") && ev.summary.match(EV_LINK)) || (ev.cmd?.includes("http") && ev.cmd.match(EV_LINK));
  return hit ? hit[0].replace(/[.,;:!?]+$/, "") : null;
}
export const foldHint = (e) => (e.body_ref ? "⋯ " + tr("+{0}B · feed body {1}", e.body_ref.bytes, e.id) : null);

export function eventsFor(events, threadId) {
  if (!events) return [];
  if (events instanceof Map) { const v = events.get(threadId); return Array.isArray(v) ? v : v?.events ?? []; }
  const v = events[threadId];
  return Array.isArray(v) ? v : v?.events ?? [];
}
const plainOne = plain;
export const eventLines = (e) => (e?.body?.includes("\n") && !REFUSED.has(e.kind) ? eventBodyText(e, plainLines) : null);
const isObservation = (e) => e.kind === "observe_ok" || e.kind === "observe_drift";
const refusal = (e) => { const cut = `${e.gate} gate: `, said = plain(e.body); return JUDGED[e.gate] ? tr("{0}: {1}", tr(JUDGED[e.gate]), said.startsWith(cut) ? said.slice(cut.length) : said) : said; };
export function eventBodyText(e, plain = plainOne) {
  if (!e) return "";
  if (REFUSED.has(e.kind)) return refusal(e);
  if (isObservation(e)) return [plain(e.summary), e.dead_end && e.dead_end !== e.summary && tr("dead end: {0}", plain(e.dead_end))].filter(Boolean).join(" · ");
  if (e.kind === "dispatch") return ["→ " + (e.assignee?.worker ?? "?"), e.body === DEFAULT_NOTE ? tr(DEFAULT_NOTE) : plain(e.body)].filter(Boolean).join(" · ");
  if (e.kind === "reparent") return plain(e.body) || (e.parent_thread ? tr("Moved under {0}", e.parent_thread) : tr("Detached from parent"));
  return plain(e.body);
}
export const isNoiseEvent = (e) => !e || (e.role === "system" && e.kind === "progress") || (!plain(e.body) && !e.evidence && !isObservation(e) && e.kind !== "dispatch" && e.kind !== "intent" && e.kind !== "reparent");
export function latestEventOf(list) {
  if (!list?.length) return null;
  for (let i = list.length - 1; i >= 0; i--) if (!isNoiseEvent(list[i])) return list[i];
  return list[list.length - 1];
}
export const eventSummary = (e) => (!e ? { text: "", clipped: false } : e.summary !== undefined ? { text: e.summary, clipped: Boolean(e.clipped) } : summaryOf(eventBodyText(e), SUMMARY_CHARS));
export function historySlice(events, limit = HISTORY_PAGE) {
  const total = events?.length ?? 0;
  if (!total) return { items: [], rest: 0, total: 0 };
  const n = Math.min(total, Math.max(1, limit));
  const items = [];
  for (let i = total - 1; i >= total - n; i--) items.push(events[i]);
  return { items, rest: total - n, total };
}

const EVENT_HAY_CACHE = new WeakMap();
function eventHay(e) {
  let h = EVENT_HAY_CACHE.get(e);
  if (h === undefined) {
    h = [e.title, e.body, e.author, e.terminal, e.assignee?.worker, e.evidence?.cmd, e.evidence?.summary, e.evidence?.url, e.summary].filter(Boolean).join("\n").toLowerCase();
    EVENT_HAY_CACHE.set(e, h);
  }
  return h;
}
const threadHay = (t) => [t.thread, t.title, t.repo, t.terminal, t.worker, t.blocked_reason, ...(t.artifacts ?? []).flatMap((a) => [a.label, a.url])].filter(Boolean).join("\n").toLowerCase();

export function matches(t, events = [], query = "") {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const head = threadHay(t), miss = words.filter((w) => !head.includes(w));
  if (!miss.length) return true;
  const seen = new Set();
  for (const e of events) {
    const h = eventHay(e);
    for (const w of miss) if (!seen.has(w) && h.includes(w)) seen.add(w);
    if (seen.size === miss.length) return true;
  }
  return false;
}

export function streamCards(threads, events, query = "") {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const active = threads.filter((t) => !t.retired).sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
  const out = [];
  for (const t of active) {
    const own = eventsFor(events, t.thread), list = own.length ? own : t.latest ? [t.latest] : [];
    const latest = latestEventOf(list), count = own.length || t.event_count || t.events || 0;
    if (!words.length) {
      out.push({ thread: t, event: t.hit ?? latest, latest, count, matched: false, matchedHistory: Boolean(t.hit) });
      continue;
    }
    const head = threadHay(t), miss = words.filter((w) => !head.includes(w));
    if (!miss.length) {
      out.push({ thread: t, event: latest, latest, count, matched: true, matchedHistory: false });
      continue;
    }
    const covered = new Set();
    let exactNonNoise = null, exactAny = null, partialNonNoise = null, partialNonNoiseN = 0, partialAny = null, partialAnyN = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i], h = eventHay(e);
      let hits = 0;
      for (const w of miss) if (h.includes(w)) { hits++; covered.add(w); }
      if (!hits) continue;
      const noise = isNoiseEvent(e);
      if (hits === miss.length) {
        if (!noise && !exactNonNoise) exactNonNoise = e;
        if (!exactAny) exactAny = e;
      } else {
        if (!noise && hits > partialNonNoiseN) { partialNonNoise = e; partialNonNoiseN = hits; }
        if (hits > partialAnyN) { partialAny = e; partialAnyN = hits; }
      }
      if (exactNonNoise && covered.size === miss.length) break;
    }
    if (covered.size < miss.length) continue;
    const hit = exactNonNoise ?? exactAny ?? partialNonNoise ?? partialAny ?? latest;
    out.push({ thread: t, event: hit, latest, count, matched: true, matchedHistory: Boolean(hit && latest && hit.id !== latest.id) });
  }
  return out;
}
export const GROUP_ROWS = 5, FRESH_WINDOW_MS = 48 * 3600 * 1000;
export const SNOOZE_1D_MS = 24 * 3600 * 1000, SNOOZE_3D_MS = 3 * 24 * 3600 * 1000;
export const QUOTE_SHARED_KEY = "loomr.composer.quote";
export const snoozeFile = (h) => `${stateDir(h)}/snooze.json`;

export function parseSnooze(raw) {
  let obj = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return {};
    try { obj = JSON.parse(raw); } catch { return {}; }
  }
  if (!obj || typeof obj !== "object") return {};
  const entries = obj instanceof Map ? obj.entries() : Object.entries(obj);
  const out = {};
  for (const [k, v] of entries) {
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}
export function pruneSnooze(map, now) {
  const out = {};
  for (const [k, v] of Object.entries(parseSnooze(map))) if (v > now) out[k] = v;
  return out;
}
export function snoozeUntilOf(snoozed, threadId) {
  if (!snoozed || !threadId) return 0;
  const v = snoozed instanceof Map ? snoozed.get(threadId) : snoozed[threadId];
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
export function setSnoozeEntry(map, thread, untilMs) {
  const out = { ...parseSnooze(map) };
  if (Number.isFinite(untilMs) && untilMs > 0) out[thread] = untilMs;
  else delete out[thread];
  return out;
}
export function nextSnoozeExpiry(map, now) {
  let min = null;
  for (const v of Object.values(parseSnooze(map))) if (v > now && (min === null || v < min)) min = v;
  return min;
}
export function snoozeLeft(untilMs, now) {
  const rem = Math.max(0, Number(untilMs) - now);
  if (rem < 60_000) return tr("due now");
  const mins = Math.ceil(rem / 60_000);
  if (mins < 60) return tr("in {0}m", mins);
  const hrs = Math.floor(rem / 3600_000);
  if (hrs < 24) return tr("in {0}h", hrs);
  const days = Math.floor(hrs / 24), remH = hrs % 24;
  return remH ? tr("in {0}d {1}h", days, remH) : tr("in {0}d", days);
}
export function quoteTextFor(t) {
  const title = plain(t?.title) || t?.thread || "";
  const term = rowTerminal(t), ref = term ? `(@${term})` : t?.thread ? `(${t.thread})` : "";
  return `Re: "${title}"${ref ? " " + ref : ""}: `;
}
export function sliceGroup(items, limit = GROUP_ROWS) {
  if (limit === true) return { shown: items, rest: 0 };
  const cap = typeof limit === "number" ? Math.max(1, limit) : GROUP_ROWS;
  if (items.length <= cap) return { shown: items, rest: 0 };
  return { shown: items.slice(0, cap), rest: items.length - cap };
}

const parseMs = (ts) => { const n = Date.parse(ts || ""); return Number.isFinite(n) ? n : 0; };
function artifactsOf(t, list) {
  const all = [];
  if (Array.isArray(t.artifacts)) for (const a of t.artifacts) if (a?.url) all.push({ url: a.url, label: a.label ?? "", thread: a.thread ?? t.thread, ts: a.ts ?? t.updated ?? "", explicit: Boolean(a.explicit) });
  for (const e of list) {
    if (!e?.evidence) continue;
    const url = evidenceUrl(e.evidence);
    if (!url) continue;
    all.push({ url, label: clip(oneLine(e.evidence.summary).replace(url, "") || plain(e.body ?? e.summary), 80), thread: t.thread, ts: e.ts ?? t.updated ?? "", explicit: Boolean(e.evidence.url) });
  }
  return all.length ? pinArtifacts(all, 3) : [];
}

const ROW_TEXT = 120;
const present = (o) => { for (const k of Object.keys(o)) if (o[k] == null || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };
const refOf = (e) => (e.body_ref ? { bytes: e.body_ref.bytes } : null);
function compactEvidence(ev) {
  if (!ev) return null;
  const cmd = ev.cmd && clip(ev.cmd, ROW_TEXT), summary = ev.summary && clip(plain(ev.summary), ROW_TEXT);
  const cut = (ev.cmd?.length ?? 0) > ROW_TEXT || (ev.summary?.length ?? 0) > ROW_TEXT;
  return present({ cmd, exit: ev.exit, head: ev.head?.slice(0, 7), summary, url: cut ? evidenceUrl(ev) : ev.url, cut: cut || null });
}
export function compactEvent(e) {
  if (!e) return null;
  const { text, clipped } = eventSummary(e);
  return present({ id: e.id, kind: e.kind, role: e.role, author: e.author, terminal: e.terminal, ts: e.ts, summary: text, clipped: clipped || null, body_ref: refOf(e), evidence: compactEvidence(e.evidence) });
}
export const isSettled = (t) => isVerified(t) && !isPending(t);
export const askEventOf = (t, list) => list.findLast((e) => (t.blocked_event_id ? e.id === t.blocked_event_id : e.kind === "blocked" && e.role !== "system")) ?? null;
export function compactThread(t, list = [], hit = null) {
  const latest = compactEvent(latestEventOf(list)), shown = latest?.evidence && evidenceUrl(latest.evidence);
  const ask = isPending(t) ? askEventOf(t, list) : null;
  return present({
    thread: t.thread, title: t.title, repo: t.repo, status: t.status, terminal: t.terminal, updated: t.updated, event_count: list.length || t.events || 0,
    needs: t.needs, needs_open: t.needs_open, verified: isVerified(t) || null, observing: t.observing || null, verify: isVerified(t) && t.verify ? { ts: t.verify.ts, exit: t.verify.exit } : null,
    blocked_kind: t.blocked_kind, blocked_at: t.blocked_at, blocked_options: t.blocked_options, blocked_event_id: t.blocked_event_id, blocked_head: t.blocked_head, ask: ask && present({ id: ask.id, body: ask.body ?? eventBodyText(ask), body_ref: refOf(ask) }),
    trouble: failedIn(t, list), evidence_head: t.evidence_head?.slice(0, 7), basis: isVerified(t) ? basisOf(t, list) : null, unconfined: unconfinedOf(t, list) || null,
    artifacts: artifactsOf(t, list).filter((a) => a.url !== shown).slice(0, 2).map((a) => present({ url: a.url, label: a.label || null })), past_worker: t.terminal ? null : pastWorker(t, null, list), latest, hit: compactEvent(hit),
  });
}
export const withLive = (threads, live) => threads.map((t) => (!t.terminal || !Object.hasOwn(live, t.terminal) ? t
  : { ...t, status: isPending(t) ? t.status : "LIVE:" + t.terminal, terminal_status: live[t.terminal] }));
export const activityMs = (t) => Math.max(parseMs(t.updated), isVerified(t) && t.verify?.exit === 0 ? parseMs(t.verify.ts) : 0);
export const byActivity = (a, b) => activityMs(b) - activityMs(a) || (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0);

export function deliverableGroups(threads, events, { now, snoozed = {}, query = "" }) {
  const out = { needsYou: [], snoozed: [], live: [], failed: [], unverified: [], verified: [] };
  for (const c of streamCards(threads, events, query)) {
    const t = c.thread, list = eventsFor(events, t.thread);
    const actMs = Math.max(activityMs(t), parseMs(c.latest?.ts));
    const snoozedUntil = snoozeUntilOf(snoozed, t.thread);
    const base = { ...c, artifacts: artifactsOf(t, list.length || !t.latest ? list : [t.latest]), actMs, snoozedUntil: null, group: "", trouble: troubleOf(t, list), basis: isVerified(t) ? basisOf(t, list) : null, unconfined: unconfinedOf(t, list) };
    if (isPending(t) && snoozedUntil > now) { base.snoozedUntil = snoozedUntil; base.group = "snoozed"; }
    else base.group = isPending(t) ? "needsYou" : base.trouble ? "failed" : threadState(t);
    out[base.group].push(base);
  }
  const newest = (a, b) => b.actMs - a.actMs || (a.thread.updated < b.thread.updated ? 1 : a.thread.updated > b.thread.updated ? -1 : 0);
  out.failed.sort(newest); out.unverified.sort(newest); out.verified.sort(newest);
  out.snoozed.sort((a, b) => a.snoozedUntil - b.snoozedUntil || (a.thread.updated < b.thread.updated ? 1 : a.thread.updated > b.thread.updated ? -1 : 0));
  const total = Object.values(out).reduce((n, l) => n + l.length, 0);
  return { ...out, total, query: String(query ?? "").trim() };
}
export function freshCount(items, now) {
  let n = 0;
  while (n < items.length && now - items[n].actMs <= FRESH_WINDOW_MS) n++;
  return Math.min(items.length, Math.max(GROUP_ROWS, n));
}
export const replyArgs = (t, text, approve = false) => ["reply", t.thread, "--kind", "reply", "--role", "human", ...(approve ? ["--approve"] : []), text];
export async function deliverReply(feed, thread, text, approve = false) {
  const body = String(text ?? "").trim();
  if (!body) return null;
  const r = await feed(replyArgs(thread, body, approve));
  if (r.code !== 0) return { ok: false, step: "reply", target: thread.terminal ?? thread.thread, note: firstLine(r.stderr || r.stdout) || "exit " + r.code };
  const workerLive = Boolean(thread.terminal) && String(r.stdout ?? "").split("\n").includes("notified " + thread.terminal);
  const waiting = String(r.stdout ?? "").split("\n").find((l) => l.startsWith("waiting: "))?.slice(9).trim() ?? null;
  return { ok: true, target: workerLive ? thread.terminal : thread.thread, workerLive, ...(waiting ? { waiting } : {}) };
}
export const focusCommand = (terminal, { agents = [], panes = [] } = {}) =>
  panes.some((p) => p.terminal === terminal) ? ["pane.focus", { terminal }] : agents.some((a) => a.address === terminal) ? ["agent.focus", { terminal }] : ["terminal.peek", { terminal }];
export function age(ts, now) {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  return s < 60 ? tr("{0}s", s) : s < 3600 ? tr("{0}m", Math.floor(s / 60)) : s < 86400 ? tr("{0}h", Math.floor(s / 3600)) : tr("{0}d", Math.floor(s / 86400));
}
