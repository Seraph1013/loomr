import { test, expect } from "bun:test";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";
import { join } from "node:path";
import * as K from "../core/bot-spike.js";
import { makeEngine, webhookPlan, webhookBotTick, webhookTick, webhookPath, webhookStore, readWebhook, revOf } from "../cli/bot.js";
import { serve } from "../cli/serve.js";
import { run } from "../cli/feed.js";
import { readBots } from "../cli/config.js";
import { makeEvent, appendEvent, readEvents } from "../cli/ledger.js";
import { foldThreads } from "../core/ledger.js";
import { setRole } from "../cli/guard.js";
import { reworkRoundsOf } from "../core/ratchet.js";
import { sandbox, GROK, CARD, TOKEN } from "./bot-fixture.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const hmac = (k, d) => createHmac("sha256", k).update(d).digest("hex");
const LEAKS = [/\bLIVE:\S+/, /(?:~|\/(?:Users|home|private|tmp|var|opt|Volumes|root|mnt|srv|workspace))\/[^\s"'\x60()<>[\]{},;]*/, /@?\b(?:hc:)?t\d[0-9a-z]{2,4}\b|\bblock:[\w-]+/];
const leaks = (text) => LEAKS.filter((re) => re.test(text)).map(String);
const SECRET = "whsec_" + "k7".repeat(16), HOOK_PATH = "/hooks/p4th-" + "q".repeat(24);

test("planSpike: armed by foreign news only, fires the diff at due, disarms when it healed, forgets what left, keeps the bot's own", () => {
  const s0 = K.initSpike(["a"]), W = 10_000;
  expect(K.planSpike(s0, { keys: ["a", "ws1"], foreign: false, own: ["ws1"], now: 0, windowMs: W })).toEqual({ state: { ...s0, delivered: ["a", "ws1"], seen: ["a", "ws1"] }, fire: null });
  const quiet = K.planSpike(s0, { keys: ["a", "x"], foreign: false, now: 0, windowMs: W });
  expect([quiet.state.delivered, quiet.state.due]).toEqual([["a"], null]);
  expect(K.planSpike(quiet.state, { keys: ["a", "x"], foreign: 5, now: 5, windowMs: 0 }).fire).toEqual(["x"]);
  const armed = K.planSpike(s0, { keys: ["c", "a", "b"], foreign: 500, now: 1000, windowMs: W });
  expect([armed.state.due, armed.fire]).toEqual([10_500, null]);
  expect(K.planSpike(armed.state, { keys: ["c", "a", "b"], foreign: false, now: 10_499, windowMs: W }).fire).toBeNull();
  const due = K.planSpike(armed.state, { keys: ["c", "a", "b"], foreign: false, now: 10_500, windowMs: W });
  expect(due.fire).toEqual(["b", "c"]);
  expect(K.planSpike(s0, { keys: ["a"], foreign: true, now: 5, windowMs: W }).state.due).toBeNull();
  const healed = K.planSpike(armed.state, { keys: ["a"], foreign: true, now: 11_000, windowMs: W });
  expect([healed.fire, healed.state.due]).toEqual([null, null]);
  const gone = K.planSpike(K.initSpike(["a", "t3"]), { keys: ["a"], foreign: true, now: 0, windowMs: 0 });
  expect(gone.state.delivered).toEqual(["a"]);
  expect(K.planSpike(gone.state, { keys: ["a", "t3"], foreign: true, now: 1, windowMs: 0 }).fire).toEqual(["t3"]);
  const mixed = K.planSpike(s0, { keys: ["a", "ask", "ws9"], foreign: 0, own: ["ws9"], now: 0, windowMs: 0 });
  expect([mixed.fire, mixed.state.delivered]).toEqual([["ask"], ["a", "ws9"]]);
  const parked = K.failSpike(due.state, { now: 10_500, retryable: false });
  expect([parked.due, parked.next_retry_at]).toEqual([null, null]);
  expect(K.planSpike(parked, { keys: ["a", "b", "c"], foreign: false, now: 20_000, windowMs: W }).state.delivered).toEqual(["a"]);
  expect(K.planSpike(parked, { keys: ["a", "b", "c"], foreign: 20_000, now: 20_000, windowMs: 0 }).fire).toEqual(["b", "c"]);
});

test("commitSpike, failSpike and the backoff: only a 2xx delivers; a retryable failure backs off 5s, 15s, 45s, 120s, then 300s", () => {
  const armed = { ...K.initSpike(["a"]), seen: ["a", "b"], due: 100 };
  expect(K.commitSpike(armed, ["a", "b"])).toEqual({ delivered: ["a", "b"], seen: ["a", "b"], due: null, backoff_ms: 0, next_retry_at: null, failures: 0 });
  expect(K.commitSpike({ ...armed, seen: ["a", "b", "c"] }, ["a", "b"]).due).toBe(100);
  let s = armed;
  const waits = [];
  for (let i = 0; i < 7; i++) { s = K.failSpike(s, { now: 1000, retryable: true }); waits.push(s.next_retry_at - 1000); }
  expect(waits).toEqual([5_000, 15_000, 45_000, 120_000, 300_000, 300_000, 300_000]);
  expect([s.due, s.delivered, s.failures]).toEqual([100, ["a"], 7]);
  expect(K.planSpike(s, { keys: ["a", "b"], foreign: false, now: 300_999, windowMs: 0 }).fire).toBeNull();
  expect(K.planSpike(s, { keys: ["a", "b"], foreign: false, now: 301_000, windowMs: 0 }).fire).toEqual(["b"]);
  expect(K.nextBackoffMs(undefined)).toBe(5_000);
  expect(K.wakeOf(s)).toBe(301_000);
  expect(K.wakeOf(K.initSpike([]))).toBe(Infinity);
});

test("isRetryableWebhookStatus: network, 429, 5xx and Cursor's 400 rate limit retry; a redirect and any other 4xx do not", () => {
  for (const [status, body, want] of [[null, "", true], [0, "", true], [429, "", true], [500, "", true], [503, "x", true],
    [400, '{"error":"Automation run rate limit exceeded"}', true], [400, "RateLimit hit", true], [400, "rate-limit", true],
    [400, '{"error":"invalid payload"}', false], [401, "", false], [403, "rate limit", false], [404, "", false], [301, "", false], [302, "", false], [410, "", false]])
    expect([status, body, K.isRetryableWebhookStatus(status, body)]).toEqual([status, body, want]);
});

test("formatWebhookAuth signs the raw body three ways; spikeIdFor is the same for the same bot and keys, in any order", () => {
  const raw = '{"event":"loomr.attention","x":1}', base = { secret: SECRET, rawBody: raw, unixSec: 1766000000, hmacSha256Hex: hmac };
  expect(K.formatWebhookAuth(base)).toEqual({ "X-Hub-Signature-256": "sha256=" + hmac(SECRET, raw) });
  expect(K.formatWebhookAuth({ ...base, auth: "bearer" })).toEqual({ Authorization: "Bearer " + SECRET });
  expect(K.formatWebhookAuth({ ...base, auth: "stripe" })).toEqual({ "X-Loomr-Signature": "t=1766000000,v1=" + hmac(SECRET, "1766000000." + raw) });
  expect(() => K.formatWebhookAuth({ ...base, auth: "basic" })).toThrow(/hmac-sha256, bearer, stripe/);
  const id = K.spikeIdFor("grok", ["b", "a"], sha);
  expect(id).toMatch(/^spk_[0-9a-f]{32}$/);
  expect(K.spikeIdFor("grok", ["a", "b"], sha)).toBe(id);
  expect(new Set([id, K.spikeIdFor("rival", ["a", "b"], sha), K.spikeIdFor("grok", ["a"], sha)]).size).toBe(3);
});

test("ownKeysOf: a bot's own write raises only its proposal", () => {
  const ws = (proposal) => ({ kind: "pending_workspace", workspace: { proposal } });
  const att = new Map([["ask|t|e1|", { kind: "question" }], ["ws|a|e2", ws("e2")], ["ws|b|e3", ws("e3")], ["trip|t|3", { kind: "rework_tripped" }]]);
  expect(K.ownKeysOf(att, new Set(["e1", "e3"]))).toEqual(["ws|b|e3"]);
});

test("leadMessagesOf: a lead's to_bot reply on a live card in scope, in log order; not a plain reply, not another role, not a retired card", () => {
  const ev = (id, f) => ({ id, ts: "2026-12-20T08:00:0" + id.slice(-1) + ".000Z", kind: "reply", role: "orchestrator", body: "b" + id, ...f });
  const snaps = [{ thread: "ta", repo: "app", title: "A" }, { thread: "tb", repo: "app", title: "B", retired: { successor: null } }, { thread: "tc", repo: "infra", title: "C" }];
  const events = [ev("e1", { thread: "ta", to_bot: true }), ev("e2", { thread: "ta" }), ev("e3", { thread: "ta", role: "human", to_bot: true }), ev("e4", { thread: "tb", to_bot: true }),
    ev("e5", { thread: "tc", to_bot: true }), ev("e6", { thread: "ta", to_bot: true, kind: "decision" }), ev("e7", { thread: "ta", to_bot: true })];
  const m = K.leadMessagesOf(events, snaps, { inScope: (r) => r === "app" });
  expect([...m.keys()]).toEqual(["msg|ta|e1", "msg|ta|e7"]);
  expect(m.get("msg|ta|e1")).toEqual({ kind: "lead_message", card_id: "ta", repo: "app", event_id: "e1", title: "A", body: "be1", at: "2026-12-20T08:00:01.000Z" });
});

test("one attention set: the inbox lists exactly what the webhook's keys name (asks, trips, own pending workspaces)", async () => {
  const s = sandbox(), call = makeEngine({ file: s.file, principal: GROK, env: { LOOM_NO_NOTIFY: "1" } }), inbox = await call("inbox", {});
  const events = await readEvents(s.file), { keys } = webhookPlan({ events, principal: GROK, state: null, now: Date.now() });
  const ids = (prefix) => keys.filter((k) => k.startsWith(prefix)).map((k) => k.split("|")[1]);
  expect(inbox.cards.map((c) => c.card_id).sort()).toEqual(ids("ask|").sort());
  expect(inbox.attention.map((c) => c.card_id)).toEqual(ids("trip|"));
  expect(inbox.cards.map((c) => c.card_id)).toEqual([CARD.D, CARD.F, CARD.C, CARD.B, CARD.A]);
  expect(ids("trip|")).toEqual([CARD.E]);
  const ws = makeEngine({ file: s.file, principal: { ...GROK, allow_new_repos: true }, env: { LOOM_NO_NOTIFY: "1" } });
  const p = await ws("propose", { repo: "fresh-repo", title: "make fresh-repo", body: "b", idempotency_key: "p1" });
  const after = webhookPlan({ events: await readEvents(s.file), principal: GROK, state: null, now: Date.now() }).keys.filter((k) => k.startsWith("ws|"));
  expect((await call("inbox", {})).pending_workspaces).toEqual([{ card_id: p.card_id, repo: "fresh-repo", why: expect.any(String) }]);
  expect(after).toEqual([expect.stringMatching(/^ws\|fresh-repo\|e/)]);
});

const num = (k, d) => { const v = process.env[k]; if (v === undefined || v === "") return d; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(k + " must be a number, got " + v); return n; };
const ROUNDS = num("LOOMR_WEBHOOK_DST_ROUNDS", 2000), STEPS = num("LOOMR_WEBHOOK_DST_STEPS", 24), SEED0 = num("LOOMR_WEBHOOK_DST_SEED", 1);
const TICK = 1000, WINDOWS = [0, 1000, 2500, 10_000], HEAL_MS = 400_000;
const RERUN = (seed) => "LOOMR_WEBHOOK_DST_SEED=" + seed + " LOOMR_WEBHOOK_DST_ROUNDS=1 LOOMR_WEBHOOK_DST_STEPS=" + STEPS + " bun test tests/bot-webhook.test.js -t DST";
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
class Crash extends Error {}
const NOISE = ["", " at /Users/dev/app-wt", " LIVE:t3k1", " on t3k9", " in ~/secret/notes", " via block:abc-1"];
const PRINCIPALS = [{ id: "grok", repos: ["app", "docs"], allow_new_repos: true }, { id: "rival", repos: ["app"] }];
const AUTHS = ["hmac-sha256", "bearer", "stripe"];
const OUTCOMES = [[200, 0.5], [204, 0.08], [500, 0.08], [503, 0.04], [429, 0.06], ["ratelimit", 0.06], [400, 0.04], [401, 0.02], [302, 0.04], ["timeout", 0.05], ["net", 0.03]];
const bump = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };

async function simulate(seed) {
  const rnd = mulberry32(seed), pick = (xs) => xs[Math.floor(rnd() * xs.length)], chance = (p) => rnd() < p;
  const W = pick(WINDOWS), stat = { fires: 0, acks: 0, crashes: 0, resent: 0, absorbed: 0, retries: 0, keys: 0, messages: 0 }, viol = [];
  let clean = chance(0.4), now = Date.UTC(2026, 11, 20, 8), n = 0, events = [], cardN = 0, wsN = 0;
  const revokeStep = chance(0.3) ? Math.floor(rnd() * STEPS) : -1;
  let pcrash = clean ? 0 : 0.08;
  const strict = clean;
  const bad = (kind, detail) => viol.push({ kind, at: now, detail });
  const bots = PRINCIPALS.map((p) => {
    const b = { p, active: true, val: null, calls: 0, crash: null, crashCommit: false, version: -1, forced: true, inited: false, attempts: [], acked: new Map(), sig: new Map(),
      own: new Set(), episodes: new Map(), last: new Set(), revokedAt: Infinity,
      hook: { id: p.id, url: "https://peer.example" + HOOK_PATH + "-" + p.id, secret: SECRET + p.id, auth: pick(AUTHS), window_ms: W } };
    b.store = {
      read: () => (b.val ? JSON.parse(JSON.stringify(b.val)) : null),
      update: (_id, fn) => {
        const call = ++b.calls;
        if (call === 1 && b.crash === "before-look") throw new Crash();
        const next = fn(b.val ? JSON.parse(JSON.stringify(b.val)) : null);
        if (call === 2 && b.crashCommit) { b.crashCommit = false; throw new Crash(); }
        if (next !== undefined) b.val = next === null ? null : JSON.parse(JSON.stringify(next));
        if (call === 1 && b.crash === "after-look") throw new Crash();
        return b.val;
      },
      remove: () => { b.val = null; },
    };
    b.post = async (url, init) => {
      const raw = init.body, body = JSON.parse(raw), h = init.headers;
      const keys = body.new.map((i) => { const sig = i.kind === "lead_message" ? "msg|" + i.card_id + "|" + i.event_id : i.kind === "pending_workspace" ? "ws|" + i.repo + "|" + i.card_id : i.kind === "rework_tripped" ? "trip|" + i.card_id + "|" + i.rounds : "ask|" + i.card_id + "|" + i.rev; return b.sig.get(sig) ?? (bad("I1 unknown item", sig), sig); });
      const a = { t: now, spike_id: h["Idempotency-Key"], keys, outcome: null };
      b.attempts.push(a); stat.fires++;
      if (!b.active) bad("I5 POST after revoke", p.id);
      if (url !== b.hook.url || h["Content-Type"] !== "application/json" || init.redirect !== "manual" || !init.signal) bad("I7 request shape", JSON.stringify([url === b.hook.url, h["Content-Type"], init.redirect]));
      if (h["Idempotency-Key"] !== body.spike_id || body.spike_id !== K.spikeIdFor(p.id, keys, sha)) bad("I4 spike_id is not the hash of the new keys", body.spike_id);
      const auth = b.hook.auth, ts = Math.floor(now / 1000);
      const okSig = auth === "bearer" ? h.Authorization === "Bearer " + b.hook.secret : auth === "stripe" ? h["X-Loomr-Signature"] === "t=" + ts + ",v1=" + hmac(b.hook.secret, ts + "." + raw) : h["X-Hub-Signature-256"] === "sha256=" + hmac(b.hook.secret, raw);
      if (!okSig) bad("I7 signature", auth);
      if (leaks(raw).length || raw.includes(b.hook.secret) || raw.includes(HOOK_PATH)) bad("I6 leak", leaks(raw).join() + raw.slice(0, 200));
      for (const i of body.new) if (i.repo === "infra" || (!p.repos.includes(i.repo) && !(i.kind === "pending_workspace" || /^ws-/.test(i.repo)))) bad("I5 out of scope", p.id + " got " + i.repo);
      for (const k of keys) if (b.own.has(k)) bad("I2 echo: pushed a key the bot made itself", p.id + " " + k);
      if (!keys.length) bad("I2 empty wake", p.id);
      if (body.counts.asking + body.counts.attention + body.counts.pending_workspaces < keys.filter((k) => !k.startsWith("msg|")).length) bad("counts", JSON.stringify(body.counts));
      stat.messages += keys.filter((k) => k.startsWith("msg|")).length;
      const roll = rnd();
      let acc = 0, outcome = 200;
      if (!clean) for (const [o, p2] of OUTCOMES) { acc += p2; if (roll < acc) { outcome = o; break; } }
      a.outcome = outcome;
      if (outcome === "timeout") { const e = new Error("The operation timed out."); e.name = "TimeoutError"; throw e; }
      if (outcome === "net") throw new TypeError("fetch failed");
      const status = outcome === "ratelimit" ? 400 : outcome;
      if (status >= 200 && status < 300) {
        stat.acks++;
        if ([...b.acked.values()].some((x) => x.ids.has(a.spike_id))) stat.resent++;
        for (const k of keys) { const x = b.acked.get(k) ?? { ts: [], ids: new Set() }; x.ts.push(now); x.ids.add(a.spike_id); b.acked.set(k, x); }
        if (chance(pcrash)) b.crashCommit = true;
      } else stat.retries++;
      return new Response(outcome === "ratelimit" ? '{"error":"Automation run rate limit exceeded"}' : status === 400 ? '{"error":"bad payload"}' : "x",
        { status, headers: status === 302 ? { location: "https://elsewhere.example/" } : {} });
    };
    return b;
  });
  const roster = () => bots.filter((b) => b.active).map((b) => b.p);
  const isOwn = (b, e) => e.role === "bot" && e.author === "bot:" + b.p.id;
  const observe = (e) => {
    for (const b of bots) {
      if (!b.active) continue;
      const keys = new Set(webhookPlan({ events, principal: b.p, roster: roster(), state: null, now }).keys);
      for (const k of keys) {
        if (b.last.has(k)) continue;
        const [kind, a, c, d] = k.split("|");
        const sig = kind === "ask" ? "ask|" + a + "|" + revOf({ blocked_event_id: c, blocked_head: d || null }) : kind === "trip" || kind === "msg" ? k : "ws|" + a + "|" + events.find((x) => x.id === c)?.thread;
        b.sig.set(sig, k);
        const ep = b.episodes.get(k);
        if (ep && !ep.gone) { ep.closedAt = null; continue; }
        if (ep) check(b, k, ep);
        const own = isOwn(b, e);
        if (own) { b.own.add(k); stat.absorbed++; }
        b.episodes.set(k, { t0: now, own, closedAt: null, gone: false, init: !b.inited });
        stat.keys++;
      }
      for (const k of b.last) if (!keys.has(k)) b.episodes.get(k).closedAt = now;
      b.last = keys;
    }
  };
  const check = (b, k, ep, end = now) => {
    if (ep.own || ep.init || ep.checked) return;
    ep.checked = true;
    const until = ep.closedAt ?? end, deadline = ep.t0 + W + TICK;
    if (deadline > b.revokedAt) return;
    const first = b.attempts.find((a) => a.t >= ep.t0 && a.keys.includes(k));
    if (strict && until - ep.t0 >= W + TICK) {
      if (!(b.acked.get(k)?.ts ?? []).some((t) => t >= ep.t0 && t <= until)) bad("I1 missed", b.p.id + " " + k + " lived " + (until - ep.t0) + "ms");
      if (!first || first.t > deadline) bad("I3 late", b.p.id + " " + k + " first POST " + (first ? first.t - ep.t0 + "ms" : "never") + " after it appeared, W=" + W);
    }
  };
  const append = (f) => { const e = makeEvent({ author: "victor", terminal: null, ...f, id: "e" + String(++n).padStart(6, "0") }, now); events = events.concat([e]); observe(e); return e; };
  const tick = async () => {
    for (const b of bots) {
      if (!b.active) continue;
      if (!b.forced && b.version === events.length && now < (b.val ? K.wakeOf(b.val) : -Infinity)) continue;
      b.calls = 0; b.crash = chance(pcrash) ? pick(["before-look", "after-look"]) : null;
      const sent = b.attempts.length;
      try {
        await webhookBotTick({ events, principal: b.p, roster: roster(), hook: b.hook, store: b.store, now, post: b.post }); b.forced = false; b.version = events.length; b.inited = true;
        const a = b.attempts.length > sent ? b.attempts[b.attempts.length - 1] : null, o = a?.outcome;
        if (a && !(typeof o === "number" && o < 300)) {
          const retry = ["timeout", "net", "ratelimit", 429, 500, 503].includes(o);
          if (retry ? !(b.val.due !== null && b.val.next_retry_at >= now + 5000) : b.val.due !== null) bad("I7 " + (retry ? "a retryable failure was not retried" : "a refusal was retried"), b.p.id + " " + o);
        }
      }
      catch (e) { if (!(e instanceof Crash)) throw e; stat.crashes++; b.forced = true; }
      for (const k of b.val?.delivered ?? []) if (!b.acked.has(k) && !b.own.has(k) && !b.episodes.get(k)?.init) bad("I4 delivered ahead of a 2xx", b.p.id + " " + k);
    }
    for (const b of bots) for (const ep of b.episodes.values()) if (ep.closedAt !== null) ep.gone = true;
  };
  const advance = async (dt) => { const to = now + dt; for (let t = Math.ceil((now + 1) / TICK) * TICK; t <= to; t += TICK) { now = t; await tick(); } now = to; };

  const lead = { role: "orchestrator", author: "victor", terminal: "t2zq" }, worker = { role: "worker", author: "claude", terminal: "t3k5" }, human = { role: "human", author: "victor", terminal: null };
  const bot = (id) => ({ role: "bot", author: "bot:" + id, terminal: null });
  const H = () => { let s = ""; for (let i = 0; i < 5; i++) s += Math.floor(rnd() * 0x100000000).toString(16).padStart(8, "0"); return s; };
  const OPTS = [{ label: "btree", recommended: true }, { label: "gin", recommended: false }];
  const snaps = () => foldThreads(events).filter((t) => t.title && !t.retired);
  const pendingWs = () => { const out = []; for (const e of events) if (e.kind === "intent" && e.workspace?.op === "create" && !events.some((x) => x.workspace?.of === e.id)) out.push(e); return out; };
  const act = () => {
    const all = snaps(), cards = all.filter((t) => !t.workspace), asking = all.filter((t) => t.blocked_kind), r = rnd();
    const card = () => pick(cards.length ? cards : [null]);
    if (r < 0.14 || !cards.length) { const repo = pick(["app", "app", "docs", "infra"]), th = "tc" + ++cardN; append({ kind: "intent", ...lead, thread: th, repo, title: "Card " + cardN + pick(NOISE), body: "b" }); return; }
    if (r < 0.27) { const t = card(); append({ kind: "blocked", ...lead, thread: t.thread, repo: t.repo, blocked_kind: "awaiting_approval", body: "Approve?" + pick(NOISE), blocked_head: H(), options: [{ label: "Merge", recommended: true }, { label: "Not now", recommended: false }] }); return; }
    if (r < 0.37) { const t = card(); append({ kind: "blocked", ...worker, thread: t.thread, repo: t.repo, blocked_kind: "needs_input", body: "Which?" + pick(NOISE), options: OPTS }); return; }
    if (r < 0.50 && asking.length) {
      const t = pick(asking);
      if (t.blocked_kind === "awaiting_approval") append(chance(0.6) ? { kind: "reply", ...human, thread: t.thread, repo: t.repo, body: "yes", approval_of: t.blocked_event_id, approved_head: t.blocked_head } : { kind: "reply", ...human, thread: t.thread, repo: t.repo, body: "Not now" });
      else append({ kind: "reply", ...human, thread: t.thread, repo: t.repo, body: "btree" });
      return;
    }
    if (r < 0.62) { const t = card(); append({ kind: "evidence", ...worker, thread: t.thread, repo: t.repo, body: "done" + pick(NOISE), evidence: { cmd: "check", exit: 0, head: H(), summary: "ok" } }); append({ kind: "reply", ...lead, thread: t.thread, repo: t.repo, body: "again" }); return; }
    if (r < 0.66) { const t = pick(cards.filter((x) => x.evidence_head).concat([null])); if (t) append({ kind: "verify", role: "system", author: "loomr", terminal: null, thread: null, repo: t.repo, body: "verify", evidence: { cmd: "check", exit: 0, head: t.evidence_head, summary: "GREEN" } }); return; }
    if (r < 0.74) {
      const id = pick(["grok", "rival"]), mine = PRINCIPALS.find((x) => x.id === id), t = pick(asking.filter((x) => mine.repos.includes(x.repo)).concat([null]));
      if (!t || !bots.find((b) => b.p.id === id).active) return;
      append({ kind: "reply", ...bot(id), thread: t.thread, repo: t.repo, body: t.blocked_kind === "needs_input" ? "choice: btree" : "relay approve rev=" + revOf(t) });
      return;
    }
    if (r < 0.80) { const slug = "ws-" + ++wsN; append({ kind: "intent", ...bot("grok"), thread: "tw" + wsN, repo: slug, title: "make " + slug, body: "b", needs: [], workspace: { op: "create" } }); return; }
    if (r < 0.85) { const p = pick(pendingWs().concat([null])); if (p) append({ kind: "reply", ...human, thread: p.thread, repo: p.repo, body: "ruled", workspace: { verdict: pick(["confirm", "decline"]), of: p.id } }); return; }
    if (r < 0.91) { const t = card(); append({ kind: "reply", ...lead, thread: t.thread, repo: t.repo, body: "for the bot" + pick(NOISE), to_bot: true }); return; }
    const t = card(); append({ kind: "progress", ...pick([worker, lead]), thread: t.thread, repo: t.repo, body: "working" + pick(NOISE) });
  };

  await tick();
  for (let step = 0; step < STEPS; step++) {
    if (step === revokeStep) { const r = bots[1]; r.active = false; r.revokedAt = now; r.val = null; }
    const burst = chance(0.2) ? 2 + Math.floor(rnd() * 4) : 1;
    for (let i = 0; i < burst; i++) { await advance(1 + Math.floor(rnd() * 3)); act(); }
    await advance(chance(0.55) ? 10 + Math.floor(rnd() * 1500) : 1000 + Math.floor(rnd() * 14_000));
  }
  clean = true; pcrash = 0;
  bots.forEach((b) => { b.crashCommit = false; });
  const healSteps = HEAL_MS / TICK;
  append({ kind: "progress", ...lead, thread: snaps()[0]?.thread ?? "tc0", repo: "app", body: "nudge" });
  for (let i = 0; i < healSteps; i++) { now = (Math.floor(now / TICK) + 1) * TICK; for (const b of bots) b.crash = null; await tickNoCrash(); }
  async function tickNoCrash() {
    for (const b of bots) {
      if (!b.active || (!b.forced && b.version === events.length && now < (b.val ? K.wakeOf(b.val) : -Infinity))) continue;
      b.calls = 0; b.crash = null;
      await webhookBotTick({ events, principal: b.p, roster: roster(), hook: b.hook, store: b.store, now, post: b.post });
      b.forced = false; b.version = events.length;
    }
    for (const b of bots) for (const ep of b.episodes.values()) if (ep.closedAt !== null) ep.gone = true;
  }
  for (const b of bots) {
    for (const [k, ep] of b.episodes) check(b, k, ep, now);
    if (!b.active) { if (b.attempts.some((a) => a.t > b.revokedAt)) bad("I5 POST after revoke", b.p.id); continue; }
    for (const k of b.last) if (!b.own.has(k) && !b.episodes.get(k).init && (!b.acked.has(k) || !b.val.delivered.includes(k))) bad("I1 never delivered", b.p.id + " " + k);
    if (b.val.due !== null) bad("I1 still armed after the heal", b.p.id + " due " + b.val.due);
    const ids = new Map();
    for (const a of b.attempts) { const key = a.keys.join(","); if (ids.has(key) && ids.get(key) !== a.spike_id) bad("I4 two ids for one key set", key); ids.set(key, a.spike_id); }
  }
  return { viol, stat, W, strict };
}

test("DST: " + ROUNDS + " seeded rounds of asks, answers, trips, verifies, proposals, lead messages to the bots and bot writes against a flaky peer with crashes hold I1-I6", async () => {
  const total = {}, failures = [];
  for (let r = 0; r < ROUNDS; r++) {
    const seed = SEED0 + r, out = await simulate(seed);
    for (const [k, v] of Object.entries(out.stat)) bump(total, k, v);
    if (out.viol.length && failures.length < 5) failures.push({ seed, rerun: RERUN(seed), first: out.viol.slice(0, 3) });
  }
  console.log("webhook DST " + JSON.stringify({ rounds: ROUNDS, ...total }));
  expect(failures).toEqual([]);
  if (ROUNDS >= 200) for (const k of ["fires", "acks", "crashes", "resent", "absorbed", "retries", "messages"]) expect([k, total[k] > 0]).toEqual([k, true]);
}, ROUNDS * STEPS <= 2000 * 24 ? 120_000 : 3_600_000);

const envOf = (s) => ({ FEED_FILE: s.file, LOOMR_CONFIG: s.config, HOME: s.dir, PATH: "", LOOM_NO_NOTIFY: "1" });
const loomr = async (env, args, deps = {}) => { try { return { err: "", ...(await run(["bot", ...args], { env, ...deps })) }; } catch (e) { return { code: e.exit ?? 1, out: "", err: e.message }; } };
const setHook = (env, id, url, ...extra) => loomr(env, ["webhook", "set", id, "--url", url, "--secret-stdin", "--window", "0", ...extra], { stdin: async () => SECRET + "\n" });
function peer(answer = () => new Response("ok")) {
  const hits = [];
  const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const raw = await req.text(), hit = { path: new URL(req.url).pathname, raw, headers: Object.fromEntries(req.headers), body: JSON.parse(raw) };
    hits.push(hit);
    return answer(hit, hits.length);
  } });
  return { hits, host: "127.0.0.1:" + srv.port, url: "http://127.0.0.1:" + srv.port + HOOK_PATH, stop: () => srv.stop(true) };
}
let seq = 0;
async function newAsk(s, repo, text = "Which store? LIVE:t3k7 at /Users/dev/app-wt") {
  const thread = "tmxq" + ++seq + "ask", base = { author: "claude", terminal: "t3k7", thread, repo };
  await appendEvent(s.file, null, () => makeEvent({ kind: "intent", role: "orchestrator", author: "victor", terminal: "t2zq", thread, repo, title: "Store for " + repo, body: "pick one" }));
  await appendEvent(s.file, null, () => makeEvent({ kind: "blocked", role: "worker", ...base, blocked_kind: "needs_input", body: text, options: [{ label: "pg", recommended: true }, { label: "sqlite", recommended: false }] }));
  return thread;
}
const tick = (s, extra = {}) => webhookTick({ file: s.file, bots: () => readBots(envOf(s)), env: envOf(s), now: Date.now(), ...extra });
const modeOf = (p) => statSync(p).mode & 0o777;
const scan = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f))).filter((p) => statSync(p).isFile()).map((p) => [p, readFileSync(p, "utf8")]);

test("I6: webhook set keeps the secret in a 0600 file under a 0700 dir; ls, set, test and errors name the host only; 0644 is refused", async () => {
  const s = sandbox(), env = envOf(s), rx = peer();
  try {
    expect((await setHook(env, "nobody", rx.url)).err).toMatch(/no bot nobody/);
    expect((await setHook(env, "grok", "http://hooks.example.com" + HOOK_PATH)).err).toMatch(/https/);
    expect((await setHook(env, "grok", "ftp://127.0.0.1/x")).err).toMatch(/https/);
    expect((await loomr(env, ["webhook", "set", "grok", "--url", rx.url, "--secret", "short"])).err).toMatch(/secret/);
    expect((await loomr(env, ["webhook", "set", "grok", "--url", rx.url, "--secret", SECRET, "--auth", "basic"])).err).toMatch(/hmac-sha256/);
    expect((await loomr(env, ["ls", "--url", rx.url])).err).toMatch(/webhook set only/);
    const set = await setHook(env, "grok", rx.url);
    expect([set.code, set.out]).toEqual([0, "webhook grok -> " + rx.host + " · hmac-sha256 · window 0s\n"]);
    const p = webhookPath(env, "grok");
    expect([modeOf(p), modeOf(join(p, ".."))]).toEqual([0o600, 0o700]);
    expect(readWebhook(env, "grok")).toEqual({ id: "grok", url: rx.url, secret: SECRET, auth: "hmac-sha256", window_ms: 0 });
    expect(readFileSync(s.config, "utf8")).not.toContain(SECRET);
    const ls = JSON.parse((await loomr(env, ["ls", "--json"])).out).bots;
    expect(ls.find((b) => b.id === "grok").webhook).toEqual({ host: rx.host, auth: "hmac-sha256", window_ms: 0 });
    expect(ls.find((b) => b.id === "rival").webhook).toBeUndefined();
    const lsText = (await loomr(env, ["ls"])).out;
    expect(lsText).toContain("webhook " + rx.host + " hmac-sha256");
    const t = await loomr(env, ["webhook", "test", "grok"]);
    expect([t.code, t.out]).toEqual([0, "webhook test grok -> " + rx.host + ": HTTP 200 ok\n"]);
    const hit = rx.hits[0];
    expect([hit.path, hit.body.event, hit.body.bot, hit.headers["x-hub-signature-256"], hit.headers["idempotency-key"]]).toEqual([HOOK_PATH, "loomr.test", "grok", "sha256=" + hmac(SECRET, hit.raw), hit.body.spike_id]);
    chmodSync(p, 0o644);
    expect(JSON.parse((await loomr(env, ["ls", "--json"])).out).bots.find((b) => b.id === "grok").webhook.error).toMatch(/mode 0644.*refused/);
    expect((await loomr(env, ["webhook", "test", "grok"])).err).toMatch(/mode 0644.*refused/);
    const r = await tick(s);
    expect([r.results.find((x) => x.id === "grok").error, rx.hits.length]).toEqual([expect.stringMatching(/mode 0644.*refused/), 1]);
    chmodSync(p, 0o600);
    const other = join(s.dir, "elsewhere.json");
    writeFileSync(other, readFileSync(p), { mode: 0o600 });
    const { rmSync } = await import("node:fs");
    rmSync(p); symlinkSync(other, p);
    expect((await loomr(env, ["webhook", "test", "grok"])).err).toMatch(/webhook file of bot grok/);
    rmSync(p);
    expect((await setHook(env, "grok", rx.url)).code).toBe(0);
    const said = [set.out, lsText, t.out, JSON.stringify(ls), ...r.results.map((x) => x.error ?? "")].join("\n");
    expect([said.includes(SECRET), said.includes(HOOK_PATH)]).toEqual([false, false]);
    for (const [f, text] of scan(s.dir)) if (f !== p && f !== other) expect([f, text.includes(SECRET), text.includes(HOOK_PATH)]).toEqual([f, false, false]);
    expect(JSON.parse((await loomr(env, ["webhook", "clear", "grok", "--json"])).out)).toEqual(expect.objectContaining({ cleared: true }));
    expect(existsSync(p)).toBe(false);
    expect((await setHook(env, "grok", rx.url)).code).toBe(0);
    await tick(s);
    expect(webhookStore(s.file).read("grok")).not.toBeNull();
    expect((await loomr(env, ["revoke", "grok"])).code).toBe(0);
    expect([existsSync(p), webhookStore(s.file).read("grok")]).toEqual([false, null]);
  } finally { rx.stop(); }
});

test("I7: the first binding replays nothing; news is pushed once, signed over the raw body three ways, scrubbed, with its spike_id as Idempotency-Key", async () => {
  for (const auth of ["hmac-sha256", "bearer", "stripe"]) {
    const s = sandbox(), env = envOf(s), rx = peer();
    try {
      await setHook(env, "grok", rx.url, "--auth", auth);
      expect((await tick(s)).results).toEqual([{ id: "grok", init: true }]);
      expect((await tick(s)).results).toEqual([{ id: "grok" }]);
      expect(rx.hits).toEqual([]);
      const card = await newAsk(s, "app");
      const r = (await tick(s)).results.find((x) => x.id === "grok");
      expect([r.status, r.fired, rx.hits.length]).toEqual([200, 1, 1]);
      const { raw, body, headers } = rx.hits[0], unix = Math.floor(Date.parse(body.at) / 1000);
      expect(headers["content-type"]).toBe("application/json");
      expect(headers["idempotency-key"]).toBe(body.spike_id);
      if (auth === "hmac-sha256") expect(headers["x-hub-signature-256"]).toBe("sha256=" + hmac(SECRET, raw));
      if (auth === "bearer") expect(headers.authorization).toBe("Bearer " + SECRET);
      if (auth === "stripe") expect(headers["x-loomr-signature"]).toBe("t=" + unix + ",v1=" + hmac(SECRET, unix + "." + raw));
      expect(Object.keys(body)).toEqual(["event", "spike_id", "bot", "at", "cursor", "counts", "new", "allowed_next"]);
      expect([body.event, body.bot, body.new.map((i) => i.card_id), body.allowed_next]).toEqual(["loomr.attention", "grok", [card], [{ verb: "inbox", args: {} }]]);
      expect(body.counts).toEqual({ asking: 6, attention: 1, pending_workspaces: 0 });
      expect([leaks(raw), raw.includes(SECRET), raw.includes(HOOK_PATH)]).toEqual([[], false, false]);
      await tick(s); await tick(s);
      expect(rx.hits.length).toBe(1);
    } finally { rx.stop(); }
  }
});

test("I2 + I5: the bot's own answer and its own proposal wake nothing; a repo outside its scope wakes nothing; each bot hears its own scope only", async () => {
  const s = sandbox(), env = envOf(s), rg = peer(), rr = peer();
  try {
    await setHook(env, "grok", rg.url); await setHook(env, "rival", rr.url);
    await tick(s);
    const grok = makeEngine({ file: s.file, principal: { ...GROK, allow_new_repos: true }, env: { LOOM_NO_NOTIFY: "1" } });
    const f = (await grok("card", { card_id: CARD.F })).card;
    await grok("answer", { card_id: CARD.F, rev: f.ask.rev, decision: "choose", choice: f.ask.options[0].label, idempotency_key: "a1" });
    await grok("propose", { repo: "fresh-repo", title: "make fresh-repo", body: "b", idempotency_key: "p1" });
    await tick(s); await tick(s);
    expect([rg.hits.length, rr.hits.length]).toEqual([0, 0]);
    await newAsk(s, "infra"); await tick(s);
    expect([rg.hits.length, rr.hits.length]).toEqual([0, 0]);
    const docs = await newAsk(s, "docs-site"); await tick(s);
    expect([rg.hits.map((h) => h.body.new.map((i) => i.card_id)), rr.hits.length]).toEqual([[[docs]], 0]);
    const app = await newAsk(s, "app"); await tick(s);
    expect([rg.hits.at(-1).body.new.map((i) => i.card_id), rr.hits.map((h) => h.body.new.map((i) => i.card_id))]).toEqual([[app], [[app]]]);
    expect(new Set([rg.hits.at(-1).body.spike_id, rr.hits[0].body.spike_id]).size).toBe(2);
  } finally { rg.stop(); rr.stop(); }
});

test("Bot <-> Lead: a bot's answer wakes the Lead only; a lead's plain reply pushes nothing; --to-bot pushes one scrubbed lead_message, once, in scope only", async () => {
  const s = sandbox(), env = envOf(s), rg = peer(), rr = peer(), sent = [];
  setRole(s.file, "lead-app", true, { ts: new Date().toISOString(), terminal: "t99", repo: "app" });
  const live = ["t99", "t2zq", "t3k6"];
  const exec = async (cmd) => {
    if (cmd[1] === "send") sent.push(cmd[2]);
    return { code: 0, stderr: "", stdout: cmd[1] === "send" ? "" : JSON.stringify({ terminals: live.map((address) => ({ address, state: "live", status: "idle", agent: "claude" })) }) };
  };
  const loud = { ...env, LOOM_NO_NOTIFY: "0" };
  const lead = async (...args) => { try { return { code: 0, ...(await run(["reply", ...args], { env: { ...loud, FEED_TERMINAL: "t2zq", FEED_AUTHOR: "victor" }, exec })) }; } catch (e) { return { code: e.exit ?? 1, err: e.message }; } };
  const msgs = (rx) => rx.hits.map((h) => h.body.new.filter((i) => i.kind === "lead_message").map((i) => i.body));
  try {
    expect((await lead(CARD.A, "--to-bot", "old news")).code).toBe(0);
    await setHook(env, "grok", rg.url); await setHook(env, "rival", rr.url);
    await tick(s); await tick(s);
    expect([rg.hits.length, rr.hits.length]).toEqual([0, 0]);
    const call = makeEngine({ file: s.file, principal: GROK, env: loud, exec }), inbox0 = await call("inbox", {});

    sent.length = 0;
    const f = (await call("card", { card_id: CARD.F })).card;
    expect((await call("answer", { card_id: CARD.F, rev: f.ask.rev, decision: "choose", choice: "gin", idempotency_key: "q1" })).state).toBe("answered");
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((t) => t === "t3k6")).toEqual([]);
    expect(sent.every((t) => t === "t99" || t === "t2zq")).toBe(true);

    sent.length = 0;
    expect((await lead(CARD.F, "plain words for the worker")).code).toBe(0);
    expect(sent).toEqual(["t3k6"]);
    await tick(s); await tick(s);
    expect([rg.hits.length, rr.hits.length]).toEqual([0, 0]);

    sent.length = 0;
    const r = await lead(CARD.F, "--to-bot", "Use gin; LIVE:t3k6 at /Users/dev/app-wt");
    expect([r.code, r.event.to_bot, r.event.role, r.event.kind, sent]).toEqual([0, true, "orchestrator", "reply", []]);
    await tick(s);
    expect([msgs(rg), msgs(rr)]).toEqual([[["Use gin; working at [path]"]], [["Use gin; working at [path]"]]]);
    const item = rg.hits[0].body.new[0];
    expect(item).toEqual({ kind: "lead_message", card_id: CARD.F, repo: "app", event_id: r.event.id, title: "Add search index for orders", body: "Use gin; working at [path]", at: r.event.ts });
    expect([rg.hits[0].body.event, leaks(rg.hits[0].raw)]).toEqual(["loomr.attention", []]);
    await tick(s); await tick(s);
    expect([rg.hits.length, rr.hits.length]).toEqual([1, 1]);
    expect((await lead(CARD.C, "--to-bot", "changelog is next")).code).toBe(0);
    expect((await lead(CARD.I, "--to-bot", "infra words")).code).toBe(0);
    await tick(s); await tick(s);
    expect([msgs(rg), msgs(rr)]).toEqual([[["Use gin; working at [path]"], ["changelog is next"]], [["Use gin; working at [path]"]]]);
    expect(await call("inbox", {})).toEqual({ ...inbox0, cards: inbox0.cards.filter((c) => c.card_id !== CARD.F), allowed_next: expect.any(Array) });

    expect((await lead(CARD.E, "again")).code).toBe(2);
    expect((await lead(CARD.E, "--to-bot", "E needs a human ruling")).code).toBe(0);
    expect(reworkRoundsOf(await readEvents(s.file), CARD.E).rounds).toBe(3);
    for (const args of [[CARD.F, "--role", "worker", "--to-bot", "x"], [CARD.F, "--role", "human", "--to-bot", "x"], [CARD.F, "--kind", "progress", "--to-bot", "x"], [CARD.F, "--kind", "decision", "--to-bot", "x"]])
      expect([args.join(" "), (await lead(...args)).code]).toEqual([args.join(" "), 2]);
    await expect(run(["ls", "--to-bot"], { env })).rejects.toMatchObject({ exit: 2 });
    expect(() => makeEvent({ kind: "progress", role: "orchestrator", author: "victor", terminal: null, thread: CARD.F, repo: "app", body: "x", to_bot: true })).toThrow(/to_bot/);
    expect(() => makeEvent({ kind: "reply", role: "orchestrator", author: "victor", terminal: null, thread: CARD.F, repo: "app", body: "x", to_bot: "yes" })).toThrow(/to_bot/);
  } finally { rg.stop(); rr.stop(); }
});

test("I4: a crash before the POST loses nothing; a crash after the 2xx resends the same spike_id; delivered never runs ahead of a 2xx", async () => {
  const s = sandbox(), env = envOf(s), rx = peer(), base = webhookStore(s.file);
  let calls = 0, crashAt = 0;
  const store = { read: base.read, remove: base.remove, update: (id, fn) => { if (++calls === crashAt) throw new Error("crash"); return base.update(id, fn); } };
  const crashTick = async (at) => { calls = 0; crashAt = at; try { return await tick(s, { store }); } catch (e) { return { crashed: e.message }; } };
  try {
    await setHook(env, "grok", rx.url);
    await crashTick(0);
    const card = await newAsk(s, "app"), before = base.read("grok");
    expect(await crashTick(1)).toEqual({ crashed: "crash" });
    expect([rx.hits.length, base.read("grok")]).toEqual([0, before]);
    expect(await crashTick(2)).toEqual({ crashed: "crash" });
    expect(rx.hits.length).toBe(1);
    expect(base.read("grok").delivered.some((k) => k.includes(card))).toBe(false);
    expect((await crashTick(0)).results[0].status).toBe(200);
    expect(rx.hits.map((h) => h.headers["idempotency-key"])).toEqual([rx.hits[0].body.spike_id, rx.hits[0].body.spike_id]);
    expect(base.read("grok").delivered.some((k) => k.includes(card))).toBe(true);
    await crashTick(0);
    expect(rx.hits.length).toBe(2);
  } finally { rx.stop(); }
});

test("I7: a 302 is not followed and not retried; a 400 rate limit backs off 5s and retries; any other 400 does not", async () => {
  const s = sandbox(), env = envOf(s), other = peer();
  let answer = () => new Response("ok");
  const rx = peer((hit, n) => answer(hit, n));
  try {
    await setHook(env, "grok", rx.url);
    await tick(s);
    answer = () => new Response(null, { status: 302, headers: { location: other.url } });
    await newAsk(s, "app");
    const r1 = (await tick(s)).results[0];
    expect([r1.status, r1.error, other.hits.length]).toEqual([302, rx.host + ": HTTP 302, not retried", 0]);
    expect(base(s).due).toBeNull();
    await tick(s, { now: Date.now() + 60_000 });
    expect(rx.hits.length).toBe(1);
    answer = (hit, n) => (n === 2 ? new Response('{"error":"Automation run rate limit exceeded"}', { status: 400 }) : new Response("ok"));
    await newAsk(s, "app");
    const t0 = Date.now(), r2 = (await tick(s, { now: t0 })).results[0];
    expect([r2.status, r2.error, rx.hits.length]).toEqual([400, rx.host + ": HTTP 400, will retry", 2]);
    expect(base(s).next_retry_at).toBe(t0 + 5000);
    await tick(s, { now: t0 + 4999 });
    expect(rx.hits.length).toBe(2);
    expect((await tick(s, { now: t0 + 5000 })).results[0].status).toBe(200);
    expect([rx.hits.length, rx.hits[2].headers["idempotency-key"]]).toEqual([3, rx.hits[1].headers["idempotency-key"]]);
    expect(rx.hits[2].body.new.length).toBe(2);
    answer = () => new Response('{"error":"invalid payload"}', { status: 400 });
    await newAsk(s, "app");
    expect((await tick(s)).results[0].error).toBe(rx.host + ": HTTP 400, not retried");
    expect([base(s).due, base(s).next_retry_at]).toEqual([null, null]);
  } finally { rx.stop(); other.stop(); }
});
const base = (s) => webhookStore(s.file).read("grok");

test("I5: a bot revoked while its POST is in flight keeps no delivery state, and the next tick posts nothing", async () => {
  const s = sandbox(), env = envOf(s);
  let release;
  const held = new Promise((r) => { release = r; }), rx = peer(async () => { await held; return new Response("ok"); });
  try {
    await setHook(env, "grok", rx.url);
    await tick(s);
    await newAsk(s, "app");
    const inFlight = tick(s);
    while (!rx.hits.length) await Bun.sleep(5);
    expect((await loomr(env, ["revoke", "grok"])).code).toBe(0);
    release();
    expect((await inFlight).results[0].status).toBe(200);
    expect([webhookStore(s.file).read("grok"), existsSync(webhookPath(env, "grok"))]).toEqual([null, false]);
    await newAsk(s, "app");
    expect((await tick(s)).results).toEqual([]);
    expect(rx.hits.length).toBe(1);
  } finally { release(); rx.stop(); }
});

test("I7: a peer that hangs holds up neither /api nor /v1 of a running serve; the timeout is logged once, by host", async () => {
  const s = sandbox(), env = envOf(s), errors = [], logError = console.error;
  let release;
  const held = new Promise((r) => { release = r; }), rx = peer(async () => { await held; return new Response("ok"); });
  await setHook(env, "grok", rx.url);
  console.error = (...a) => errors.push(a.join(" "));
  const srv = serve({ host: "127.0.0.1", port: 0, env, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), chat: { watch: () => {}, close: async () => {} },
    nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, workspaceMs: 0, webhookMs: 50, webhook: (o) => webhookTick({ ...o, timeoutMs: 1500 }) });
  try {
    await Bun.sleep(200);
    await newAsk(s, "app");
    while (!rx.hits.length) await Bun.sleep(10);
    const at = "http://127.0.0.1:" + srv.port;
    for (const [path, headers] of [["/api/state", {}], ["/v1/inbox", { authorization: "Bearer " + TOKEN }]]) {
      const t = performance.now(), res = await fetch(at + path, { headers });
      expect([path, res.status, performance.now() - t < 1000]).toEqual([path, 200, true]);
    }
    while (!errors.some((e) => e.startsWith("loomr webhook grok"))) await Bun.sleep(25);
    await Bun.sleep(300);
    const logged = errors.filter((e) => e.startsWith("loomr webhook grok"));
    expect(logged).toEqual(["loomr webhook grok: " + rx.host + ": timed out after 1500 ms, will retry"]);
    expect([logged.join().includes(SECRET), logged.join().includes(HOOK_PATH)]).toEqual([false, false]);
  } finally { console.error = logError; srv.stop(true); release(); rx.stop(); }
}, 15_000);
