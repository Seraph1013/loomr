import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, constants as fsConstants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { atomicReplace } from "./modfeed/win.js";
import { dirname, join } from "node:path";
import { readEvents, readFeed, appendEvent, makeEvent, newEventId, feedSeq, usage, fail, LEAD_ROLE, DEFAULT_FILE } from "./ledger.js";
import { foldThreads } from "../core/ledger.js";
import { readBots, saveWebConfig, configPath } from "./config.js";
import { kvDrop, kvGet, kvUpdate } from "./store.js";
import { HTTP_URL } from "./decide.js";
import { noticeToLead } from "./commands.js";
import { liveSnapshot } from "./notify-queue.js";
import { spawnExec } from "./runtime.js";
import { SPEC, BOT_ID_RE, REV_RE, validate, exportMcp, exportOpenApi, relayBody, pendingRelay } from "../core/bot-contract.js";
import { foldWorkspaces, admitNewWorkspace, knownRepos, askOf as workspaceAsk, PHASE } from "../core/workspace.js";
import { clip } from "../core/view.js";
import { reworkRoundsOf, REWORK_LIMIT } from "../core/ratchet.js";
import { attentionOf, leadMessagesOf, ownKeysOf, initSpike, planSpike, commitSpike, failSpike, wakeOf, spikeIdFor, isRetryableWebhookStatus, formatWebhookAuth, WEBHOOK_AUTHS } from "../core/bot-spike.js";

export class BotError extends Error {
  constructor(code, message, allowed_next = [], fields = null) {
    if (!Object.hasOwn(SPEC.errors, code)) throw new Error("undeclared bot error code " + code);
    super(message);
    Object.assign(this, { code, allowed_next, fields });
  }
}
const E = (code, message, allowed_next = []) => new BotError(code, message, allowed_next);
export const errorOf = (e) => ({ ok: false, error_code: e.code, status: SPEC.errors[e.code].status, message: e.message, fix_hint: SPEC.errors[e.code].fix_hint,
  allowed_next: e.allowed_next, ...(e.fields ? { fields: e.fields } : {}) });

const LIVE = /\bLIVE:\S+/g, PATH = /(?:~|\/(?:Users|home|private|tmp|var|opt|Volumes|root|mnt|srv|workspace))\/[^\s"'`()<>[\]{},;]*/g;
const TERMINAL = /@?\b(?:hc:)?t\d[0-9a-z]{2,4}\b|\bblock:[\w-]+/g;
export const scrub = (s) => String(s ?? "").replace(LIVE, "working").replace(PATH, "[path]").replace(TERMINAL, "[terminal]");

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const revOf = (t) => (t?.blocked_event_id ? "r_" + sha256(t.blocked_event_id + "|" + (t.blocked_head ?? "")).slice(0, 12) : null);
const BY = { [LEAD_ROLE]: "lead", worker: "worker", human: "human", system: "loomr", bot: "bot" };
const KEY_HINT = "<stable per human message>";
const isApproval = (t) => t.blocked_kind === "awaiting_approval";
const stateOf = (t) => (t.retired ? "retired" : t.blocked_kind ? "asking" : t.verified && !t.observing ? "verified" : t.worker ? "dispatched" : "open");
const noteOf = (a) => (a.note?.trim() ? "\n\n" + a.note.trim() : "");
const answerBody = (a, approval) => (approval ? relayBody(a.decision, a.rev, a.note?.trim() || null) : a.decision === "choose" ? "choice: " + a.choice.trim() + noteOf(a) : "dismissed" + noteOf(a));
const answerBodies = (a) => (a.decision === "choose" ? [answerBody(a, false)] : a.decision === "dismiss" ? [answerBody(a, true), answerBody(a, false)] : [answerBody(a, true)]);
const proposalBody = (author, a) => "Proposed by " + author + " for the Lead to review and dispatch.\n\n" + a.body.trim();
const iso = (ms) => new Date(ms).toISOString();
function freshThread(feed, at) {
  for (;; at++) { const id = "t" + newEventId(at).slice(1, 11); if (!feed.thread(id)) return id; }
}

export function scopeOf(events, principal) {
  const author = "bot:" + principal.id, scope = new Set(principal.repos);
  for (const e of events) if (e.kind === "intent" && e.author === author && e.workspace?.op === "create") scope.add(e.repo);
  return scope;
}
const attentionFor = (events, snaps, { author, inScope, workspaces }) => attentionOf(snaps, { inScope,
  ownPendingWorkspaces: [...workspaces.values()].filter((w) => w.bot === author && w.state === "S1"), reworkTripped: (id) => reworkRoundsOf(events, id) });

export const workspacesOf = (events, { roster = [], now }) => foldWorkspaces(events, { knownRepos: knownRepos(events, roster), liveOrchs: [], now: iso(now) });
export const workspaceRevOf = (ask) => (ask ? "r_" + sha256("workspace|" + ask.key).slice(0, 12) : null);
export async function workspaceVerdict({ file, thread, verdict, rev, key = null, author, now = () => Date.now() }) {
  if (verdict !== "confirm" && verdict !== "decline") throw new BotError("INVALID_ARGS", "workspace is confirm or decline", [], [{ field: "workspace", problem: "must be confirm|decline" }]);
  if (typeof rev !== "string" || !new RegExp(REV_RE).test(rev)) throw new BotError("INVALID_ARGS", "rev must match " + REV_RE, [], [{ field: "rev", problem: "must match " + REV_RE }]);
  const w = appendEvent(file, key, (feed, stored) => {
    const intent = feed.timeline(thread).find((e) => e.kind === "intent");
    if (!intent) throw new BotError("NOT_FOUND", "no card " + thread);
    const ask = workspaceAsk(workspacesOf(feed.events(), { now: now() }), thread);
    if (!ask || workspaceRevOf(ask) !== rev) throw new BotError("STALE_REV", "card " + thread + (ask ? " now asks about rev " + workspaceRevOf(ask) + ", not " + rev : " asks no workspace question now: it was ruled on, declined, or has lapsed"));
    const what = ask.op === "create" ? "creating workspace " + ask.slug : "waking the Lead of " + ask.slug;
    return makeEvent({ kind: "reply", role: "human", author, terminal: null, thread, repo: intent.repo, idempotency_key: stored,
      body: (verdict === "confirm" ? "Confirmed: " : "Declined: ") + what + " (proposed by " + ask.bot + ")", workspace: { verdict, of: ask.proposal } }, now());
  }, { same: (e) => e.thread === thread && e.workspace?.verdict === verdict });
  if (w.conflict) throw new BotError("IDEMPOTENCY_CONFLICT", "that idempotency key was used for another request");
  return { event: w.event, duplicate: w.duplicate };
}

export function makeEngine({ file, principal, roster = [principal], now = () => Date.now(), env = process.env, exec = spawnExec }) {
  const author = "bot:" + principal.id, rosterRepos = roster.flatMap((b) => b.repos);
  let scope = new Set(principal.repos);
  const rescope = (events) => { scope = scopeOf(events, principal); };
  const inScope = (repo) => scope.has(repo);
  const tell = async (send) => {
    if (env.LOOM_NO_NOTIFY === "1") return;
    try { await send(liveSnapshot({ file, env, exec })); } catch {}
  };
  const toLead = (snap, target, kind, summary, text) => noticeToLead({ file, env, exec, snap, target, note: { kind, summary, text }, sender: null });
  const answered = (t, event) => tell(async (snap) => {
    const summary = clip(event.body, 80);
    await toLead(snap, t, "reply", summary, author + " answered (" + summary + ")");
  });
  const load = () => {
    const { events, threads: snaps } = readFeed(file), byId = new Map(snaps.map((t) => [t.thread, t])), of = new Map();
    for (const e of events) if (e.thread && byId.has(e.thread)) (of.get(e.thread) ?? of.set(e.thread, []).get(e.thread)).push(e);
    rescope(events);
    return { events, snaps, thread: (id) => byId.get(id), eventsOf: (id) => of.get(id) ?? [], workspaces: workspacesOf(events, { roster: rosterRepos, now: now() }) };
  };
  const askOf = (t, list) => {
    if (!t.blocked_kind) return null;
    const relay = isApproval(t) ? pendingRelay(list, t.blocked_event_id) : null;
    return { kind: isApproval(t) ? "approval" : "question", text: scrub(t.blocked_reason), options: (t.blocked_options ?? []).map((o) => o.label),
      recommended: (t.blocked_options ?? []).find((o) => o.recommended)?.label ?? null, rev: revOf(t), obsolete: false,
      relayed: relay ? { decision: relay.decision, by: relay.by, ts: relay.ts, waiting_for: "the human's confirmation in the Loomr Inbox" } : null };
  };
  const nextOf = (t) => {
    if (t.retired) return t.retired.successor ? [{ verb: "card", args: { card_id: t.retired.successor } }] : [{ verb: "inbox", args: {} }];
    if (!t.blocked_kind) return [{ verb: "events", args: {} }];
    const base = { card_id: t.thread, rev: revOf(t), idempotency_key: KEY_HINT };
    if (isApproval(t)) return [{ verb: "answer", args: { ...base, decision: "approve|reject" } }];
    return [{ verb: "answer", args: { ...base, decision: "choose", choice: (t.blocked_options ?? []).map((o) => o.label).join("|") || "<one of the options>" } }, { verb: "answer", args: { ...base, decision: "dismiss" } }];
  };
  const workspaceOf = (t, workspaces) => {
    const w = [...workspaces.values()].find((x) => x.thread === t.thread), ask = workspaceAsk(workspaces, t.thread);
    return w || ask ? { slug: (w ?? workspaces.get(ask.slug)).slug, phase: w ? w.state + " " + PHASE[w.state] + (w.why ? " " + w.why : "") : null, waiting_for: ask ? (ask.op === "create" ? "the human's confirm in the Loomr Inbox to create it" : "the human's confirm in the Loomr Inbox to wake its Lead") : null } : null;
  };
  const cardView = (t, all, list, workspaces) => {
    const r = reworkRoundsOf(all, t.thread), ws = workspaceOf(t, workspaces), pending = ws?.phase?.startsWith("S1 ");
    const out = { card_id: t.thread, repo: t.repo, title: scrub(t.title), state: pending ? "pending_workspace_confirm" : stateOf(t), ask: askOf(t, list), updated: t.updated,
      successor: t.retired?.successor ?? null, needs_open: t.needs_open ?? [], rework: { rounds: r.rounds, limit: REWORK_LIMIT, tripped: r.tripped }, ...(ws ? { workspace: ws } : {}) };
    if (r.tripped) out.attention = "Rework breaker tripped: " + r.rounds + " rounds of evidence and rework with no human ruling. Only the human can rule now (in Loomr), or the Lead must rethink. Tell the human; do not push for more rework.";
    return out;
  };
  const findCard = (from, id) => {
    const t = from.thread(id);
    if (!t || !t.title) throw E("NOT_FOUND", "no card " + id, [{ verb: "inbox", args: {} }]);
    if (!inScope(t.repo)) throw E("SCOPE_DENIED", "card " + id + " is in a repo outside this bot's scope");
    return t;
  };
  const write = async (key, same, check) => {
    const w = appendEvent(file, key, (feed, stored) => makeEvent({ ...check(feed), author, terminal: null, role: "bot", idempotency_key: stored }, now()), { scope: author, same });
    if (w.conflict) throw E("IDEMPOTENCY_CONFLICT", "idempotency_key " + key + " was used for another request, on " + w.event.thread, [{ verb: "card", args: { card_id: w.event.thread } }]);
    return w;
  };

  const verbs = {
    async inbox({ repo }) {
      if (repo && !inScope(repo)) throw E("SCOPE_DENIED", "repo " + repo + " is outside this bot's scope", [{ verb: "inbox", args: {} }]);
      const { events, snaps, eventsOf, workspaces } = load(), inRepo = (r) => inScope(r) && (!repo || r === repo);
      const row = (t) => ({ card_id: t.thread, repo: t.repo, title: scrub(t.title), ask: askOf(t, eventsOf(t.thread)) });
      const items = [...attentionFor(events, snaps, { author, inScope: inRepo, workspaces }).values()];
      const cards = items.filter((i) => i.kind === "approval" || i.kind === "question").map((i) => row(i.snap));
      const obsolete = [];
      const attention = items.filter((i) => i.kind === "rework_tripped").map((i) => ({ card_id: i.card_id, repo: i.repo, title: scrub(i.snap.title), why: "rework breaker tripped: needs a human ruling in Loomr" }));
      const pending_workspaces = items.filter((i) => i.kind === "pending_workspace").map((i) => ({ card_id: i.card_id, repo: i.repo, why: "a new workspace you proposed: waits for the human's confirm in the Loomr Inbox" }));
      return { cards, obsolete, attention, pending_workspaces, scope: principal.repos, allowed_next: cards.slice(0, 3).map((c) => ({ verb: "card", args: { card_id: c.card_id } })) };
    },
    async card({ card_id }) {
      const seen = load(), { events, eventsOf, workspaces } = seen, t = findCard(seen, card_id);
      return { card: cardView(t, events, eventsOf(t.thread), workspaces), allowed_next: nextOf(t) };
    },
    async answer(a) {
      const same = (e) => e.thread === a.card_id && answerBodies(a).includes(e.body);
      let question = null;
      const w = await write(a.idempotency_key, same, (feed) => {
        const t = findCard(feed, a.card_id);
        if (t.retired) throw E("CARD_RETIRED", "card " + t.thread + " is " + (t.retired.successor ? "superseded by " + t.retired.successor : "withdrawn"), nextOf(t));
        if (!t.blocked_kind) throw E("NOT_ASKING", "card " + t.thread + " asks nothing now", [{ verb: "card", args: { card_id: t.thread } }]);
        if (revOf(t) !== a.rev) throw E("STALE_REV", "card " + t.thread + " now asks a different question (rev " + revOf(t) + "), not the one at " + a.rev, [{ verb: "card", args: { card_id: t.thread } }]);
        const approval = isApproval(t), opts = (t.blocked_options ?? []).map((o) => o.label);
        if (approval && a.decision === "choose") throw E("DECISION_INVALID", "an approval takes approve, reject or dismiss, not choose", nextOf(t));
        if (approval && a.decision === "dismiss") throw E("DECISION_INVALID", "card " + t.thread + " still asks for approval: approve or reject it; dismiss is for an obsolete one", nextOf(t));
        if (!approval && (a.decision === "approve" || a.decision === "reject")) throw E("DECISION_INVALID", "a question takes choose (with a choice) or dismiss", nextOf(t));
        if (a.decision === "choose" && !opts.includes(a.choice.trim())) throw E("CHOICE_INVALID", "choice must be one of: " + opts.join(", "), nextOf(t));
        if (!approval) question = t;
        return { kind: approval || a.decision === "choose" ? "reply" : "decision", thread: t.thread, repo: t.repo, body: answerBody(a, approval) };
      });
      if (!w.duplicate && question) await answered(question, w.event);
      const relay = w.event.body.startsWith("relay ");
      return { card_id: w.event.thread, duplicate: w.duplicate, receipt: w.event.id, state: relay ? "pending_human_confirm" : "answered",
        message: relay ? "Relayed. The human confirms it with one tap in the Loomr Inbox; nothing is approved, merged or closed before that." : "Answered. It is on the card, and the repo's Lead is told: the Lead, not the bot, talks to its worker.",
        allowed_next: [{ verb: "card", args: { card_id: w.event.thread } }] };
    },
    async propose(a) {
      const needs = [...new Set(a.needs ?? [])], body = proposalBody(author, a);
      const same = (e) => e.kind === "intent" && e.repo === a.repo && e.title === a.title.trim() && e.body === body && e.needs.join() === needs.join();
      let op = null;
      const w = await write(a.idempotency_key, same, (feed) => {
        const events = feed.events();
        rescope(events);
        if (!principal.repos.includes(a.repo)) {
          const v = admitNewWorkspace({ slug: a.repo, bot: author, allowNew: principal.allow_new_repos === true, workspaces: workspacesOf(events, { roster: rosterRepos, now: now() }), knownRepos: knownRepos(events, rosterRepos) });
          if (v.error === "INVALID_ARGS") throw new BotError("INVALID_ARGS", v.message, [], [{ field: "repo", problem: v.message }]);
          if (v.error) throw E(v.error, v.message, [{ verb: "inbox", args: {} }]);
          op = v.op;
        }
        for (const n of needs) {
          const d = feed.thread(n);
          if (!d || !d.title) throw E("NOT_FOUND", "needs names no card " + n, [{ verb: "inbox", args: {} }]);
          if (!inScope(d.repo)) throw E("SCOPE_DENIED", "needs names a card outside this bot's scope: " + n);
          if (d.retired) throw E("DEP_RETIRED", "needed card " + n + " is " + (d.retired.successor ? "superseded by " + d.retired.successor : "withdrawn"),
            [{ verb: "propose", args: { ...a, idempotency_key: KEY_HINT, needs: needs.flatMap((x) => (x !== n ? [x] : d.retired.successor ? [d.retired.successor] : [])) } }]);
        }
        return { kind: "intent", thread: freshThread(feed, now()), repo: a.repo, title: a.title.trim(), needs, body, ...(op === "create" ? { workspace: { op: "create" } } : {}) };
      });
      const short = clip(a.title.trim(), 80), created = w.event.workspace?.op === "create";
      if (created || op === "attach") return { card_id: w.event.thread, duplicate: w.duplicate, state: "pending_workspace_confirm",
        message: created ? "Proposed a new workspace " + w.event.repo + ". The human confirms or declines it in the Loomr Inbox; nothing is made on disk and nothing starts before that, and it lapses unconfirmed after 72 hours."
          : "Proposed. Workspace " + w.event.repo + " still waits for the human's confirm in the Loomr Inbox; its Lead reviews this once it is made.",
        allowed_next: [{ verb: "card", args: { card_id: w.event.thread } }] };
      if (!w.duplicate) await tell((snap) => toLead(snap, w.event, "reply", short, author + " proposed a goal to review (" + short + ")"));
      return { card_id: w.event.thread, duplicate: w.duplicate, state: "proposed", message: "Proposed. The repo's Lead reviews and dispatches it; nothing runs before that.",
        allowed_next: [{ verb: "card", args: { card_id: w.event.thread } }] };
    },
    async events({ cursor, limit }) {
      const all = readEvents(file), max = limit ?? 50, out = [];
      rescope(all);
      let i = cursor ? Number(cursor.slice(1)) : 0;
      for (; i < all.length && out.length < max; i++) {
        const e = all[i];
        if (!e.thread || !inScope(e.repo)) continue;
        out.push({ cursor: "c" + (i + 1), card_id: e.thread, repo: e.repo, type: e.kind, by: BY[e.role] ?? "loomr", ts: e.ts, text: scrub(clip(e.kind === "intent" ? e.title : e.body ?? "", 240)) });
      }
      return { events: out, next_cursor: "c" + i, allowed_next: [{ verb: "events", args: { cursor: "c" + i } }] };
    },
  };

  return async function call(verb, args = {}) {
    try {
      if (typeof verb !== "string" || !Object.hasOwn(SPEC.verbs, verb)) throw E("UNKNOWN_VERB", "no verb " + verb + "; the verbs are " + Object.keys(SPEC.verbs).join(", "), [{ verb: "inbox", args: {} }]);
      const bad = validate(verb, args);
      if (bad) throw new BotError("INVALID_ARGS", bad.map((b) => b.field + ": " + b.problem).join("; "), [], bad);
      return { ok: true, ...(await verbs[verb](args)) };
    } catch (e) {
      if (e instanceof BotError) return errorOf(e);
      throw e;
    }
  };
}

export function principalOf(authorization, bots) {
  const m = /^Bearer\s+(\S{16,512})\s*$/i.exec(authorization ?? "");
  if (!m) return null;
  const got = Buffer.from(sha256(m[1]), "hex");
  return bots.find((b) => timingSafeEqual(got, Buffer.from(b.token_sha256, "hex"))) ?? null;
}

const route = (verb) => SPEC.verbs[verb].route;
const linkOf = ({ verb, args }) => {
  const [method, tpl] = route(verb), rest = { ...args };
  const href = tpl.replace(/\{(\w+)\}/g, (_, k) => { const v = rest[k]; delete rest[k]; return encodeURIComponent(v); });
  const query = method === "GET" ? new URLSearchParams(Object.entries(rest).map(([k, v]) => [k, String(v)])).toString() : "";
  return { verb, args, method, href: href + (query ? "?" + query : "") };
};
const send = (status, body, headers = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const refuse = (e, headers) => send(SPEC.errors[e.code].status, { ...errorOf(e), allowed_next: e.allowed_next.map(linkOf) }, headers);
const INDEX = () => ({ ok: true, name: SPEC.name, version: SPEC.version, verbs: Object.fromEntries(Object.entries(SPEC.verbs).map(([v, s]) => [v, s.route.join(" ")])),
  contract: { openapi: "GET /v1/openapi.json", mcp: "GET /v1/mcp (tools); POST /v1/mcp (MCP JSON-RPC)", stream: "GET /v1/events/stream" }, allowed_next: [{ verb: "inbox", args: {} }, { verb: "events", args: {} }] });

async function requestArgs(req, verb, fromPath) {
  const url = new URL(req.url), v = SPEC.verbs[verb];
  let args;
  if (route(verb)[0] === "GET") {
    args = Object.fromEntries(url.searchParams);
    if (args.limit !== undefined && /^\d+$/.test(args.limit)) args.limit = Number(args.limit);
  } else {
    if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) throw new BotError("INVALID_ARGS", "send the arguments as a JSON object, content-type application/json", [], [{ field: "body", problem: "must be JSON" }]);
    args = await req.json().catch(() => null);
    if (args === null || typeof args !== "object" || Array.isArray(args)) throw new BotError("INVALID_ARGS", "the body must be a JSON object", [], [{ field: "body", problem: "must be an object" }]);
    const header = req.headers.get("idempotency-key");
    if (header !== null && v.args.idempotency_key) {
      if (args.idempotency_key !== undefined && args.idempotency_key !== header) throw new BotError("INVALID_ARGS", "the Idempotency-Key header and idempotency_key differ", [], [{ field: "idempotency_key", problem: "differs from the header" }]);
      args = { ...args, idempotency_key: header };
    }
  }
  for (const [k, x] of Object.entries(fromPath)) {
    if (args[k] !== undefined && args[k] !== x) throw new BotError("INVALID_ARGS", k + " in the body differs from the path", [], [{ field: k, problem: "differs from the path" }]);
    args = { ...args, [k]: x };
  }
  return args;
}

export const MCP_PROTOCOL = "2026-07-28";
export const SUPPORTED_MCP_VERSIONS = [MCP_PROTOCOL];
const META_VERSION = "io.modelcontextprotocol/protocolVersion", META_CAPS = "io.modelcontextprotocol/clientCapabilities";
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const headerValue = (raw) => {
  const m = raw === null ? null : /^=\?base64\?(.*)\?=$/.exec(raw);
  if (!m) return raw;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))); } catch { return null; }
};
async function mcp(req, call) {
  const origin = req.headers.get("origin");
  if (origin !== null && URL.parse(origin)?.host !== req.headers.get("host")) return new Response(null, { status: 403 });
  const msg = await req.json().catch(() => undefined);
  const no = (status, code, message, data) => send(status, { jsonrpc: "2.0", id: msg?.id ?? null, error: { code, message, ...(data ? { data } : {}) } });
  if (!isObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return no(400, -32600, "one JSON-RPC 2.0 request per POST");
  if (msg.id === undefined) return new Response(null, { status: 202 });
  const p = isObject(msg.params) ? msg.params : {}, meta = isObject(p._meta) ? p._meta : {};
  const mirrored = [["MCP-Protocol-Version", meta[META_VERSION]], ["Mcp-Method", msg.method], ...(msg.method === "tools/call" ? [["Mcp-Name", p.name]] : [])];
  for (const [header, expected] of mirrored) {
    const raw = req.headers.get(header), received = header === "Mcp-Name" ? headerValue(raw) : raw;
    if (typeof expected === "string" && received === expected) continue;
    return no(400, -32020, "HeaderMismatch: " + header + (raw === null ? " header is required" : " header differs from the body"),
      { header, expected: expected ?? null, received, supportedVersions: SUPPORTED_MCP_VERSIONS });
  }
  const version = meta[META_VERSION];
  if (!SUPPORTED_MCP_VERSIONS.includes(version)) return no(400, -32022, "UnsupportedProtocolVersionError",
    { supported: SUPPORTED_MCP_VERSIONS, supportedVersions: SUPPORTED_MCP_VERSIONS, requested: version });
  if (!isObject(meta[META_CAPS])) return no(400, -32602, 'params._meta["' + META_CAPS + '"] is required');

  const serverInfo = { name: SPEC.name, version: String(SPEC.version) };
  const reply = (result) => send(200, { jsonrpc: "2.0", id: msg.id, result: { resultType: "complete", ...result, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } } });
  const cache = { ttlMs: 0, cacheScope: "private" };
  if (msg.method === "server/discover") return reply({ protocolVersion: MCP_PROTOCOL, supportedVersions: SUPPORTED_MCP_VERSIONS, supportedProtocolVersions: SUPPORTED_MCP_VERSIONS,
    capabilities: { tools: { listChanged: false } }, serverInfo, ...cache,
    instructions: "Five tools: read the inbox or a card, answer a card with the rev you showed the human, propose a goal, follow events. A refusal names its error_code, fix_hint and allowed_next." });
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools: exportMcp().tools, ...cache });
  if (msg.method === "tools/call") {
    const r = await call(p.name.startsWith("loomr_") ? p.name.slice(6) : p.name, p.arguments ?? {});
    return reply({ content: [{ type: "text", text: JSON.stringify(r) }], structuredContent: r, isError: !r.ok });
  }
  return no(404, -32601, "no method " + msg.method);
}

function stream(req, call, file, { tickMs, beatMs }) {
  const url = new URL(req.url), from = req.headers.get("last-event-id") ?? url.searchParams.get("cursor") ?? undefined;
  const enc = new TextEncoder();
  let timers = [];
  return (async () => {
    const first = await call("events", from === undefined ? {} : { cursor: from });
    if (!first.ok) return send(first.status, { ...first, allowed_next: first.allowed_next.map(linkOf) });
    let cursor = first.next_cursor, seen = feedSeq(file), busy = false;
    const body = new ReadableStream({
      start(c) {
        const out = (text) => { try { c.enqueue(enc.encode(text)); } catch { stop(); } };
        const stop = () => { for (const t of timers) clearInterval(t); timers = []; };
        const emit = (list) => { for (const e of list) out("id: " + e.cursor + "\nevent: event\ndata: " + JSON.stringify(e) + "\n\n"); };
        out(": loomr-bot events\n\n");
        emit(first.events);
        timers.push(setInterval(async () => {
          if (busy) return;
          busy = true;
          try {
            const seq = feedSeq(file);
            if (seq === seen) return;
            seen = seq;
            for (let r = await call("events", { cursor, limit: 100 }); r.ok; r = await call("events", { cursor, limit: 100 })) {
              emit(r.events); const moved = r.next_cursor !== cursor; cursor = r.next_cursor;
              if (!moved || r.events.length < 100) break;
            }
          } catch { stop(); } finally { busy = false; }
        }, tickMs), setInterval(() => out(": beat\n\n"), beatMs));
      },
      cancel() { for (const t of timers) clearInterval(t); timers = []; },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  })();
}

export const STREAM_TICK_MS = 1000, STREAM_BEAT_MS = 15_000;
export function botHandler({ file, bots, now = () => Date.now(), tickMs = STREAM_TICK_MS, beatMs = STREAM_BEAT_MS, env, exec }) {
  return async (req) => {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, "") || "/", method = req.method;
    let roster;
    try { roster = bots(); } catch { roster = null; }
    const principal = roster && principalOf(req.headers.get("authorization"), roster);
    if (!principal) return refuse(E("SCOPE_DENIED", roster ? "send Authorization: Bearer <token> with a token this server's config knows" : "this server's bot roster cannot be read: tell the human to check the bots section of loomr's config"), { "www-authenticate": 'Bearer realm="loomr"' });
    const call = makeEngine({ file, principal, roster, now, env, exec });
    if (method === "GET" && path === "/v1") return send(200, { ...INDEX(), allowed_next: INDEX().allowed_next.map(linkOf) });
    if (method === "GET" && path === "/v1/openapi.json") return send(200, exportOpenApi());
    if (path === "/v1/mcp") return method === "POST" ? mcp(req, call) : new Response(null, { status: 405, headers: { allow: "POST" } });
    if (method === "GET" && path === "/v1/events/stream") return stream(req, call, file, { tickMs, beatMs });
    let verb = null, fromPath = {}, m;
    if (path === "/v1/inbox") verb = "inbox";
    else if (path === "/v1/events") verb = "events";
    else if (path === "/v1/proposals") verb = "propose";
    else if ((m = /^\/v1\/cards\/([^/]+)$/.exec(path))) verb = "card";
    else if ((m = /^\/v1\/cards\/([^/]+)\/answers$/.exec(path))) verb = "answer";
    if (m) try { fromPath = { card_id: decodeURIComponent(m[1]) }; } catch { fromPath = { card_id: m[1] }; }
    if (!verb || route(verb)[0] !== method) return refuse(E("UNKNOWN_VERB", "no route " + method + " " + path + "; GET /v1 lists them", [{ verb: "inbox", args: {} }]));
    let args;
    try { args = await requestArgs(req, verb, fromPath); } catch (e) { if (e instanceof BotError) return refuse(e); throw e; }
    const r = await call(verb, args);
    if (!r.ok) return send(r.status, { ...r, allowed_next: r.allowed_next.map(linkOf) });
    return send(SPEC.verbs[verb].write && !r.duplicate ? 201 : 200, { ...r, allowed_next: r.allowed_next.map(linkOf) });
  };
}

export const WEBHOOK_TICK_MS = 1000, WEBHOOK_WINDOW_MS = 10_000, WEBHOOK_TIMEOUT_MS = 5000, WEBHOOK_BODY_CAP = 4096, WEBHOOK_WINDOW_MAX_S = 3600;
export const webhookDir = (env) => join(dirname(configPath(env)), "bot-webhooks");
export const webhookPath = (env, id) => join(webhookDir(env), id + ".json");
const WEBHOOK_STATE = "webhook_state";
export const webhookStore = (file) => ({ read: (id) => kvGet(file, WEBHOOK_STATE, id), update: (id, fn) => kvUpdate(file, WEBHOOK_STATE, id, fn), remove: (id) => kvDrop(file, WEBHOOK_STATE, [id]) });
const feedOf = (env) => env.FEED_FILE || DEFAULT_FILE;
const hmacSha256Hex = (key, data) => createHmac("sha256", key).update(data).digest("hex");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
export function webhookUrl(raw) {
  const u = typeof raw === "string" ? URL.parse(raw.trim()) : null;
  return u && (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname))) ? u : null;
}
const hostOf = (url) => URL.parse(url)?.host ?? "(bad url)";

export function readWebhook(env, id) {
  const p = webhookPath(env, id), refuse = (why) => { throw new Error("the webhook file of bot " + id + " " + why); };
  let fd;
  try { fd = openSync(p, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW); }
  catch (e) { if (e.code === "ENOENT") return null; refuse(e.code === "ELOOP" ? "is a symlink: refused" : "cannot be read (" + e.code + ")"); }
  let text;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) refuse("is not a regular file: refused");
    if ((st.mode & 0o077) !== 0) refuse("is mode 0" + (st.mode & 0o777).toString(8) + ", open beyond its owner: refused. Run chmod 600 on it, or set the webhook again");
    text = readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
  let h = null;
  try { h = JSON.parse(text); } catch {}
  if (!h || h.id !== id || !webhookUrl(h.url) || typeof h.secret !== "string" || !h.secret || !WEBHOOK_AUTHS.includes(h.auth) || !Number.isInteger(h.window_ms) || h.window_ms < 0)
    refuse("holds no valid webhook: set it again");
  return { id, url: h.url, secret: h.secret, auth: h.auth, window_ms: h.window_ms };
}
function writeWebhook(env, hook) {
  const dir = webhookDir(env), p = webhookPath(env, hook.id), tmp = p + "." + process.pid + "." + randomBytes(4).toString("hex") + ".tmp";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  try { writeFileSync(tmp, JSON.stringify(hook) + "\n", { mode: 0o600, flag: "wx" }); chmodSync(tmp, 0o600); atomicReplace(tmp, p); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
}
function dropWebhook(env, id) {
  rmSync(webhookPath(env, id), { force: true });
  webhookStore(feedOf(env)).remove(id);
}

const pushItem = (i) => (i.kind === "pending_workspace" ? { kind: i.kind, card_id: i.card_id, repo: i.repo }
  : i.kind === "lead_message" ? { kind: i.kind, card_id: i.card_id, repo: i.repo, event_id: i.event_id, title: scrub(i.title), body: scrub(i.body), at: i.at }
  : { kind: i.kind, card_id: i.card_id, repo: i.repo, title: scrub(i.snap.title), ...(i.kind === "rework_tripped" ? { rounds: i.rounds } : { rev: revOf(i.snap) }) });
export function webhookPlan({ events, threads: snaps = foldThreads(events), principal, roster = [principal], state, now, windowMs = WEBHOOK_WINDOW_MS }) {
  const author = "bot:" + principal.id, scope = scopeOf(events, principal), inScope = (r) => scope.has(r);
  const attention = attentionFor(events, snaps, { author, inScope, workspaces: workspacesOf(events, { roster: roster.flatMap((b) => b.repos), now }) });
  const news = new Map([...attention, ...leadMessagesOf(events, snaps, { inScope })]), keys = [...news.keys()];
  if (!state) return { state: { ...initSpike(keys), cursor: events.length }, keys, fire: null };
  let from = state.cursor ?? 0, foreign = false;
  const ownIds = new Set();
  if (from > events.length) { from = events.length; foreign = now; }
  for (let i = from; i < events.length; i++) {
    const e = events[i];
    if (e.role === "bot" && e.author === author) { ownIds.add(e.id); continue; }
    if (!scope.has(e.repo)) continue;
    const at = Date.parse(e.ts);
    foreign = Math.min(foreign === false ? Infinity : foreign, Number.isFinite(at) ? at : now);
  }
  const plan = planSpike(state, { keys, foreign, own: ownKeysOf(attention, ownIds), now, windowMs }), next = { ...plan.state, cursor: events.length };
  if (!plan.fire) return { state: next, keys, fire: null };
  const counts = { asking: 0, attention: 0, pending_workspaces: 0 };
  for (const i of attention.values()) counts[i.kind === "rework_tripped" ? "attention" : i.kind === "pending_workspace" ? "pending_workspaces" : "asking"]++;
  const spike_id = spikeIdFor(principal.id, plan.fire, sha256);
  const body = { event: "loomr.attention", spike_id, bot: principal.id, at: iso(now), cursor: "c" + events.length, counts,
    new: plan.fire.map((k) => pushItem(news.get(k))), allowed_next: [{ verb: "inbox", args: {} }] };
  return { state: next, keys, fire: plan.fire, spike_id, body };
}

async function cappedText(res, cap) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const parts = [];
  let n = 0;
  try { while (n < cap) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; } }
  catch {} finally { reader.cancel().catch(() => {}); }
  return new TextDecoder().decode(Buffer.concat(parts).subarray(0, cap));
}
export async function postWebhook({ hook, body, idempotencyKey, now, post = globalThis.fetch, timeoutMs = WEBHOOK_TIMEOUT_MS }) {
  const raw = JSON.stringify(body);
  const headers = { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey, "User-Agent": "loomr-webhook",
    ...formatWebhookAuth({ auth: hook.auth, secret: hook.secret, rawBody: raw, unixSec: Math.floor(now / 1000), hmacSha256Hex }) };
  let res;
  try { res = await post(hook.url, { method: "POST", headers, body: raw, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { return { ok: false, status: null, retryable: true, error: e?.name === "TimeoutError" || e?.name === "AbortError" ? "timed out after " + timeoutMs + " ms" : "network error" }; }
  if (res.status >= 200 && res.status < 300) { res.body?.cancel().catch(() => {}); return { ok: true, status: res.status, retryable: false }; }
  const retryable = isRetryableWebhookStatus(res.status, await cappedText(res, WEBHOOK_BODY_CAP));
  return { ok: false, status: res.status, retryable, error: "HTTP " + res.status };
}

export async function webhookBotTick({ events, threads, principal, roster, hook, store, now, post = globalThis.fetch, timeoutMs = WEBHOOK_TIMEOUT_MS }) {
  const id = principal.id, before = store.read(id), was = JSON.stringify(before);
  const plan = webhookPlan({ events, threads, principal, roster, state: before, now, windowMs: hook.window_ms });
  let raced = false;
  store.update(id, (cur) => (JSON.stringify(cur) === was ? plan.state : ((raced = true), undefined)));
  if (raced) return { id, raced: true };
  if (!before) return { id, init: true };
  if (!plan.fire) return { id };
  const r = await postWebhook({ hook, body: plan.body, idempotencyKey: plan.spike_id, now, post, timeoutMs });
  store.update(id, (cur) => (cur ? (r.ok ? commitSpike(cur, plan.keys) : failSpike(cur, { now, retryable: r.retryable })) : undefined));
  return { id, spike_id: plan.spike_id, fired: plan.fire.length, status: r.status,
    ...(r.ok ? {} : { error: hostOf(hook.url) + ": " + r.error + (r.retryable ? ", will retry" : ", not retried") }) };
}
export async function webhookTick({ file, bots, env = process.env, now = Date.now(), post = globalThis.fetch, store = webhookStore(file), memo = null, timeoutMs = WEBHOOK_TIMEOUT_MS }) {
  const roster = typeof bots === "function" ? bots() : bots, hooks = [], results = [];
  for (const b of roster) {
    try { const h = readWebhook(env, b.id); if (h) hooks.push([b, h]); } catch (e) { results.push({ id: b.id, error: e.message }); }
  }
  const seq = feedSeq(file), sig = sha256(JSON.stringify(hooks));
  if (memo && memo.seq === seq && memo.sig === sig && now < memo.wake) return { skipped: true, results };
  const feed = hooks.length ? readFeed(file) : null;
  results.push(...(await Promise.all(hooks.map(([b, hook]) => webhookBotTick({ ...feed, principal: b, roster, hook, store, now, post, timeoutMs })))));
  if (memo) Object.assign(memo, { seq, sig, wake: Math.min(Infinity, ...hooks.map(([b]) => { const s = store.read(b.id); return s ? wakeOf(s) : -Infinity; })) });
  return { skipped: false, results };
}

export const DEFAULT_BOT_HOST = "http://127.0.0.1:4200";
const WEBHOOK_FLAGS = "--url, --secret, --secret-stdin, --auth and --window go with bot webhook set only";
const webhookOf = (env, id) => { try { const h = readWebhook(env, id); return h ? { webhook: { host: hostOf(h.url), auth: h.auth, window_ms: h.window_ms } } : {}; } catch (e) { return { webhook: { error: e.message } }; } };
export async function botCommand({ args, repos, host, url, secret, secretStdin, auth, windowSec, env, stdin = async () => "", post = globalThis.fetch, now = Date.now() }) {
  const [sub, id, ...extra] = args;
  if (sub === "webhook") return webhookCommand({ args: args.slice(1), url, secret, secretStdin, auth, windowSec, env, stdin, post, now });
  if ([url, secret, secretStdin, auth, windowSec].some((x) => x !== undefined)) usage(WEBHOOK_FLAGS);
  if (!["add", "ls", "revoke"].includes(sub) || extra.length || (sub === "ls") !== (id === undefined)) usage("bot takes add <id> --repos <r1,r2> [--host <url>] | ls | revoke <id> | webhook set|clear|test <id>");
  if (sub !== "add" && (repos !== undefined || host !== undefined)) usage("--repos and --host go with bot add only");
  const bots = readBots(env);
  if (sub === "ls") {
    const data = bots.map((b) => ({ id: b.id, repos: b.repos, token_sha256: b.token_sha256.slice(0, 12), ...webhookOf(env, b.id) }));
    const hookText = (w) => (!w ? "" : w.error ? "\twebhook refused: " + w.error : "\twebhook " + w.host + " " + w.auth);
    return { data: { ok: true, bots: data }, text: data.map((b) => b.id + "\t" + b.repos.join(",") + "\t" + b.token_sha256 + hookText(b.webhook) + "\n").join("") || "no bots\n" };
  }
  const rest = bots.filter((b) => b.id !== id);
  if (sub === "revoke") {
    if (rest.length === bots.length) usage("no bot " + id);
    saveWebConfig(env, { bots: rest });
    dropWebhook(env, id);
    return { data: { ok: true, id, revoked: true }, text: "revoked " + id + "\n" };
  }
  if (!new RegExp(BOT_ID_RE).test(id)) usage("bot id must match " + BOT_ID_RE);
  if (rest.length !== bots.length) usage("bot " + id + " exists: loomr bot revoke " + id + " first");
  const list = [...new Set((repos ?? "").split(",").map((r) => r.trim()).filter(Boolean))];
  if (!list.length) usage("bot add needs --repos <r1,r2>");
  const base = (host ?? DEFAULT_BOT_HOST).replace(/\/+$/, "");
  if (!HTTP_URL.test(base)) usage("--host must be an http(s) URL, got " + JSON.stringify(host));
  const token = "lmr_bot_" + randomBytes(24).toString("hex"), mcpUrl = base + "/v1/mcp";
  saveWebConfig(env, { bots: [...bots, { id, token_sha256: sha256(token), repos: list }] });
  const mcpConfig = { mcpServers: { loomr: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer " + token } } } };
  return { data: { ok: true, id, repos: list, token, url: mcpUrl, mcp: mcpConfig },
    text: "added " + id + " · repos " + list.join(",") + "\ntoken  " + token + "\n       shown this once: only its sha256 is saved\nMCP client config (remote HTTP):\n" + JSON.stringify(mcpConfig, null, 2) + "\n" };
}

async function webhookCommand({ args, url, secret, secretStdin, auth, windowSec, env, stdin, post, now }) {
  const [sub, id, ...extra] = args;
  if (!["set", "clear", "test"].includes(sub) || id === undefined || extra.length)
    usage("bot webhook takes set <id> --url <https url> (--secret <s> | --secret-stdin) [--auth " + WEBHOOK_AUTHS.join("|") + "] [--window <seconds>] | clear <id> | test <id>");
  if (sub !== "set" && [url, secret, secretStdin, auth, windowSec].some((x) => x !== undefined)) usage(WEBHOOK_FLAGS);
  if (!new RegExp(BOT_ID_RE).test(id)) usage("bot id must match " + BOT_ID_RE);
  if (sub === "clear") {
    const had = existsSync(webhookPath(env, id));
    dropWebhook(env, id);
    return { data: { ok: true, id, cleared: had }, text: (had ? "cleared the webhook of " : "no webhook for ") + id + "\n" };
  }
  if (sub === "test") {
    let hook = null;
    try { hook = readWebhook(env, id); } catch (e) { fail(e.message); }
    if (!hook) usage("bot " + id + " has no webhook: loomr bot webhook set " + id + " --url <https url> --secret-stdin");
    const body = { event: "loomr.test", spike_id: "test_" + randomBytes(8).toString("hex"), bot: id, at: iso(now) }, h = hostOf(hook.url);
    const r = await postWebhook({ hook, body, idempotencyKey: body.spike_id, now, post });
    return { code: r.ok ? 0 : 1, data: { ok: r.ok, id, host: h, status: r.status, ...(r.ok ? {} : { error: r.error }) },
      text: "webhook test " + id + " -> " + h + ": " + (r.ok ? "HTTP " + r.status + " ok" : r.error + (r.retryable ? " (retryable)" : "")) + "\n" };
  }
  if (!readBots(env).some((b) => b.id === id)) usage("no bot " + id + ": loomr bot add " + id + " --repos <r1,r2> first");
  const u = webhookUrl(url);
  if (!u) usage("--url must be an https:// URL, or http:// to 127.0.0.1 or localhost");
  if ((secret !== undefined) === Boolean(secretStdin)) usage("bot webhook set takes its secret once: --secret <s>, or --secret-stdin to read it from stdin");
  const key = secretStdin ? (await stdin()).replace(/\r?\n$/, "") : secret;
  if (!/^[\x21-\x7e]{8,4096}$/.test(key)) usage("the secret must be 8 to 4096 printable ASCII characters with no space");
  const mode = auth ?? "hmac-sha256";
  if (!WEBHOOK_AUTHS.includes(mode)) usage("--auth must be " + WEBHOOK_AUTHS.join("|"));
  const w = windowSec ?? String(WEBHOOK_WINDOW_MS / 1000);
  if (!/^\d+(\.\d+)?$/.test(w) || Number(w) > WEBHOOK_WINDOW_MAX_S) usage("--window must be seconds, 0 to " + WEBHOOK_WINDOW_MAX_S);
  const window_ms = Math.round(Number(w) * 1000);
  let old = null;
  try { old = readWebhook(env, id); } catch {}
  writeWebhook(env, { id, url: u.href, secret: key, auth: mode, window_ms });
  if (old?.url !== u.href) webhookStore(feedOf(env)).remove(id);
  return { data: { ok: true, id, host: u.host, auth: mode, window_ms }, text: "webhook " + id + " -> " + u.host + " · " + mode + " · window " + window_ms / 1000 + "s\n" };
}
