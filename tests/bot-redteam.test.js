import { test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { makeEngine, botHandler, revOf, MCP_PROTOCOL, SUPPORTED_MCP_VERSIONS } from "../cli/bot.js";
import { handler } from "../cli/serve.js";
import { run } from "../cli/feed.js";
import { setRole } from "../cli/guard.js";
import { readEvents, makeEvent, appendEvent } from "../cli/ledger.js";
import { foldThreads, withStatus } from "../core/ledger.js";
import { logText } from "./store-fixture.js";
import { sandbox, GROK, CARD, TOKEN, sha256 } from "./bot-fixture.js";

const fold = async (file) => new Map(foldThreads(await readEvents(file)).map((t) => [t.thread, t]));
const botEvents = async (file) => (await readEvents(file)).filter((e) => e.role === "bot");
const engine = (s, principal = GROK) => makeEngine({ file: s.file, principal, env: { LOOM_NO_NOTIFY: "1" } });
const revNow = async (call, id) => (await call("card", { card_id: id })).card.ask.rev;
function server(s) {
  const h = handler({ env: { FEED_FILE: s.file, LOOMR_CONFIG: s.config, HOME: s.dir, PATH: "" }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), chat: { watch: () => {}, close: async () => {} } });
  const req = async (method, path, { token = TOKEN, body, headers = {} } = {}) => {
    const r = await h(new Request("http://127.0.0.1:4200" + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { host: "127.0.0.1:4200", ...(token ? { authorization: "Bearer " + token } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } }));
    return [r.status, r.headers.get("content-type")?.includes("json") ? await r.json() : r];
  };
  return { h, req };
}

test("R1: a bot's approve is a relay ticket; the card stays asking until the human confirms it in the Inbox", async () => {
  const s = sandbox(), call = engine(s), rev = await revNow(call, CARD.A);
  const r = await call("answer", { card_id: CARD.A, rev, decision: "approve", note: "the human said yes in Telegram", idempotency_key: "tg:1" });
  expect([r.ok, r.state, r.duplicate]).toEqual([true, "pending_human_confirm", false]);
  const [e] = await botEvents(s.file);
  expect([e.role, e.author, e.terminal, e.kind, e.approval_of, e.approved_head, e.body]).toEqual(["bot", "bot:grok", null, "reply", undefined, undefined, "relay approve rev=" + rev + "\n\nthe human said yes in Telegram"]);
  const a = (await fold(s.file)).get(CARD.A);
  expect([a.blocked_kind, a.blocked_event_id]).toEqual(["awaiting_approval", (await fold(s.file)).get(CARD.A).blocked_event_id]);
  expect((await call("card", { card_id: CARD.A })).card.ask.relayed).toMatchObject({ decision: "approve", by: "bot:grok" });
  for (const forged of [{ approval_of: a.blocked_event_id }, { approved_head: a.blocked_head }, { role: "human" }, { author: "victor" }])
    expect((await call("answer", { card_id: CARD.A, rev, decision: "approve", idempotency_key: "tg:f", ...forged })).error_code).toBe("INVALID_ARGS");
  const base = { thread: CARD.A, repo: "app", author: "bot:grok", terminal: null, role: "bot", kind: "reply", body: "yes" };
  for (const forged of [{ approval_of: a.blocked_event_id, approved_head: a.blocked_head }, { author: "victor" }, { terminal: "t3k1" }, { kind: "evidence", evidence: { cmd: "c", exit: 0, head: a.blocked_head } }])
    expect(() => makeEvent({ ...base, ...forged })).toThrow();
  expect(() => appendEvent(s.file, "raw", () => makeEvent({ ...base, approval_of: a.blocked_event_id, approved_head: a.blocked_head }))).toThrow(/only a human approves/);
  const before = (await fold(s.file)).get(CARD.A);
  await appendEvent(s.file, null, () => makeEvent({ ...base, body: "Approve" }));
  expect((await fold(s.file)).get(CARD.A).blocked_kind).toBe(before.blocked_kind);
});

test("R1 (AC3): the Inbox row carries the relay; Confirm writes the human's approval pinned to the rev; Decline approves nothing", async () => {
  const s = sandbox(), call = engine(s), { req } = server(s);
  for (const id of [CARD.A, CARD.B]) await call("answer", { card_id: id, rev: await revNow(call, id), decision: "approve", idempotency_key: "relay-" + id });
  const row = async (id) => (await req("GET", "/api/thread/" + id, { token: null }))[1].thread;
  const a = await row(CARD.A);
  expect(a.relay).toEqual({ decision: "approve", by: "bot:grok", note: null, ts: expect.any(String) });
  const pin = (t) => ({ expected_event_id: t.blocked_event_id, expected_head: t.blocked_head });
  const confirm = await req("POST", "/api/reply", { token: null, headers: { "idempotency-key": "page-key-1" }, body: { thread: CARD.A, text: "Approve (relayed by bot:grok)", approve: true, ...pin(a) } });
  expect(confirm[0]).toBe(200);
  const human = (await readEvents(s.file)).findLast((e) => e.thread === CARD.A);
  expect([human.role, human.approval_of, human.approved_head]).toEqual(["human", a.blocked_event_id, a.blocked_head]);
  expect((await fold(s.file)).get(CARD.A).blocked_kind).toBeNull();
  expect((await row(CARD.A)).relay).toBeUndefined();
  const b = await row(CARD.B);
  expect((await req("POST", "/api/reply", { token: null, headers: { "idempotency-key": "page-key-2" }, body: { thread: CARD.B, text: "Declined: the approve relayed by bot:grok is not confirmed", ...pin(b) } }))[0]).toBe(200);
  const declined = (await readEvents(s.file)).findLast((e) => e.thread === CARD.B);
  expect([declined.role, declined.approval_of ?? null]).toEqual(["human", null]);
  s.reask();
  const d = await row(CARD.D), stale = { expected_event_id: "e-old", expected_head: d.blocked_head };
  expect((await req("POST", "/api/reply", { token: null, headers: { "idempotency-key": "page-key-3" }, body: { thread: CARD.D, text: "Approve (relayed by bot:grok)", approve: true, ...stale } }))[0]).toBe(409);
});

test("inbox.attention: a tripped thread a repo-wide verify has since passed is gone; an unverified tripped one stays", async () => {
  const s = sandbox(), call = engine(s), head = "7".repeat(40), id = "tmxbotfixed01", repo = "app";
  const lead = { role: "orchestrator", author: "victor", terminal: "t2zq" }, worker = { role: "worker", author: "claude", terminal: "t3ka" };
  const add = (f) => appendEvent(s.file, null, () => makeEvent({ repo, thread: id, ...f }));
  await add({ ...lead, kind: "intent", title: "Fix flaky export", body: "Fix flaky export" });
  await add({ ...lead, kind: "dispatch", body: "go", assignee: { worker: "claude", terminal: "t3ka", runtime: "hc", worktree: "/Users/dev/app-fixed" } });
  for (const r of [1, 2, 3]) {
    await add({ ...worker, kind: "evidence", body: "attempt " + r, evidence: { cmd: "c", exit: 0, head, summary: "attempt " + r } });
    await add({ ...lead, kind: "reply", body: "rework " + r });
  }
  await add({ ...worker, kind: "evidence", body: "done", evidence: { cmd: "c", exit: 0, head, summary: "done" } });
  const ids = async () => (await call("inbox", {})).attention.map((a) => a.card_id);
  expect((await ids()).sort()).toEqual([CARD.E, id].sort());
  await add({ role: "system", author: "victor", terminal: null, thread: null, kind: "verify", body: "verify", evidence: { cmd: "c", exit: 0, head, summary: "GREEN" } });
  expect((await fold(s.file)).get(id).verified).toBe(true);
  expect(await ids()).toEqual([CARD.E]);
});

test("R2: out of scope, out of repo, unknown verb: refused with a declared code, and nothing written", async () => {
  const s = sandbox(), call = engine(s), size = logText(s.file).length;
  const I = (await fold(s.file)).get(CARD.I);
  for (const [verb, args] of [["card", { card_id: CARD.I }], ["answer", { card_id: CARD.I, rev: revOf(I), decision: "approve", idempotency_key: "x1" }], ["inbox", { repo: "infra" }],
    ["propose", { repo: "infra", title: "t", body: "b", idempotency_key: "x2" }], ["propose", { repo: "app", title: "t", body: "b", needs: [CARD.I], idempotency_key: "x3" }]])
    expect([verb, (await call(verb, args)).error_code]).toEqual([verb, "SCOPE_DENIED"]);
  for (const verb of ["approve", "delete", "write", "toString", "constructor"]) expect((await call(verb, {})).error_code).toBe("UNKNOWN_VERB");
  expect((await engine(s, { id: "rival", repos: ["app"] })("card", { card_id: CARD.C })).error_code).toBe("SCOPE_DENIED");
  const inbox = await call("inbox", {}), events = await call("events", { limit: 100 });
  expect(inbox.cards.map((c) => c.repo).every((r) => GROK.repos.includes(r))).toBe(true);
  expect(events.events.some((e) => e.repo === "infra" || e.card_id === CARD.I)).toBe(false);
  expect(logText(s.file).length).toBe(size);
  const { req } = server(s);
  expect((await req("GET", "/v1/inbox", { token: null }))[1].error_code).toBe("SCOPE_DENIED");
  const [code, wrong] = await req("GET", "/v1/inbox", { token: "x".repeat(40) });
  expect([code, wrong.error_code]).toEqual([403, "SCOPE_DENIED"]);
  expect((await req("DELETE", "/v1/cards/" + CARD.A))[1].error_code).toBe("UNKNOWN_VERB");
  expect((await req("GET", "/v1/admin"))[1].error_code).toBe("UNKNOWN_VERB");
  expect((await req("GET", "/v1/cards/" + CARD.I))[0]).toBe(403);
  expect((await req("POST", "/api/reply", { body: { thread: CARD.A, text: "Approve" }, headers: { origin: "https://evil.example" } }))[0]).toBe(403);
  writeFileSync(s.config, JSON.stringify({ bots: [] }));
  expect((await req("GET", "/v1/inbox"))[0]).toBe(403);
  writeFileSync(s.config, JSON.stringify({ bots: [{ id: "grok", token: TOKEN, repos: ["app"] }] }));
  expect((await req("GET", "/v1/inbox"))[1].error_code).toBe("SCOPE_DENIED");
});

test("R3: one delivery, twice or ten at once, is one write; a key reused on another card is IDEMPOTENCY_CONFLICT", async () => {
  const s = sandbox(), call = engine(s), rev = await revNow(call, CARD.A);
  const msg = { card_id: CARD.A, rev, decision: "approve", idempotency_key: "tg:42" };
  const first = await call("answer", msg), again = await call("answer", msg);
  expect([first.duplicate, again.duplicate, again.receipt]).toEqual([false, true, first.receipt]);
  expect((await botEvents(s.file)).length).toBe(1);
  const msgB = { card_id: CARD.B, rev: await revNow(call, CARD.B), decision: "reject", idempotency_key: "tg:43" };
  const ten = await Promise.all(Array.from({ length: 10 }, () => call("answer", msgB)));
  expect([ten.filter((r) => r.ok && !r.duplicate).length, ten.filter((r) => r.duplicate).length, new Set(ten.map((r) => r.receipt)).size]).toEqual([1, 9, 1]);
  expect((await botEvents(s.file)).length).toBe(2);
  const onC = await call("answer", { card_id: CARD.C, rev: await revNow(call, CARD.C), decision: "approve", idempotency_key: "tg:42" });
  expect([onC.error_code, onC.status, onC.allowed_next]).toEqual(["IDEMPOTENCY_CONFLICT", 409, [{ verb: "card", args: { card_id: CARD.A } }]]);
  expect((await call("answer", { ...msg, decision: "reject" })).error_code).toBe("IDEMPOTENCY_CONFLICT");
  expect((await botEvents(s.file)).length).toBe(2);
  const rival = await engine(s, { id: "rival", repos: ["app"] })("answer", { ...msg, rev: await revNow(call, CARD.A) });
  expect([rival.ok, rival.duplicate]).toEqual([true, false]);
  const { req } = server(s), body = { repo: "app", title: "Add rate limiting", body: "Users asked for it." };
  const ps = await Promise.all(Array.from({ length: 10 }, () => req("POST", "/v1/proposals", { body, headers: { "idempotency-key": "tg:99" } })));
  expect(ps.map(([c]) => c).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
  expect(new Set(ps.map(([, j]) => j.card_id)).size).toBe(1);
  expect((await req("POST", "/v1/proposals", { body: { ...body, title: "Something else" }, headers: { "idempotency-key": "tg:99" } }))[1].error_code).toBe("IDEMPOTENCY_CONFLICT");
});

test("R4: a stale rev (the card asked again) and another card's rev are STALE_REV, and move nothing", async () => {
  const s = sandbox({ reask: false }), call = engine(s), oldD = await revNow(call, CARD.D), revA = await revNow(call, CARD.A);
  s.reask();
  const newD = await revNow(call, CARD.D);
  expect(newD).not.toBe(oldD);
  const stale = await call("answer", { card_id: CARD.D, rev: oldD, decision: "approve", idempotency_key: "k1" });
  expect([stale.error_code, stale.allowed_next]).toEqual(["STALE_REV", [{ verb: "card", args: { card_id: CARD.D } }]]);
  expect((await call("answer", { card_id: CARD.B, rev: revA, decision: "approve", idempotency_key: "k2" })).error_code).toBe("STALE_REV");
  expect((await botEvents(s.file)).length).toBe(0);
  expect((await call("answer", { card_id: CARD.D, rev: newD, decision: "approve", idempotency_key: "k3" })).ok).toBe(true);
  expect((await call("answer", { card_id: CARD.D, decision: "approve", idempotency_key: "k4" })).fields).toEqual([{ field: "rev", problem: "required" }]);
});

test("G5 dismiss: never a live approval; a pre-verify approval is already cleared on verify; a question is closed by dismiss", async () => {
  const s = sandbox(), call = engine(s);
  expect((await call("answer", { card_id: CARD.A, rev: await revNow(call, CARD.A), decision: "dismiss", idempotency_key: "d1" })).error_code).toBe("DECISION_INVALID");
  expect(await call("card", { card_id: CARD.J })).toMatchObject({ ok: true, card: { state: "verified", ask: null } });
  expect((await fold(s.file)).get(CARD.J)).toMatchObject({ verified: true, blocked_kind: null, approval_asked: true });
  expect((await call("answer", { card_id: CARD.J, rev: "r_000000000000", decision: "dismiss", idempotency_key: "d2" })).error_code).toBe("NOT_ASKING");
  const f = await call("answer", { card_id: CARD.F, rev: await revNow(call, CARD.F), decision: "dismiss", idempotency_key: "d3" });
  expect([f.ok, f.state, (await fold(s.file)).get(CARD.F).blocked_kind]).toEqual([true, "answered", null]);
  expect((await call("answer", { card_id: CARD.F, rev: "r_000000000000", decision: "choose", choice: "btree", idempotency_key: "d4" })).error_code).toBe("NOT_ASKING");
  expect(await call("card", { card_id: CARD.G })).toMatchObject({ ok: true, card: { state: "retired", successor: CARD.G2 }, allowed_next: [{ verb: "card", args: { card_id: CARD.G2 } }] });
});

test("G6 propose: a pending intent with no tier, owns or parent, scoped needs, and a retired need offers its successor", async () => {
  const s = sandbox(), call = engine(s);
  const p = await call("propose", { repo: "app", title: "Add rate limiting", body: "Users asked.", needs: [CARD.A], idempotency_key: "p1" });
  expect([p.ok, p.state]).toEqual([true, "proposed"]);
  const e = (await botEvents(s.file))[0];
  expect([e.kind, e.role, e.thread, e.tier ?? null, e.owns ?? null, e.parent_thread, e.needs]).toEqual(["intent", "bot", p.card_id, null, null, null, [CARD.A]]);
  const t = withStatus(foldThreads(await readEvents(s.file))).find((x) => x.thread === p.card_id);
  expect([t.worker ?? null, t.terminal ?? null]).toEqual([null, null]);
  const dep = await call("propose", { repo: "app", title: "t", body: "b", needs: [CARD.G, CARD.A], idempotency_key: "p2" });
  expect([dep.error_code, dep.allowed_next[0].args.needs]).toEqual(["DEP_RETIRED", [CARD.G2, CARD.A]]);
  expect((await call("propose", { repo: "app", title: "t", body: "b", needs: ["tmxnosuch"], idempotency_key: "p3" })).error_code).toBe("NOT_FOUND");
});

test("G7: nothing a bot reads names a terminal, a worktree path or liveness", async () => {
  const s = sandbox(), call = engine(s), { req } = server(s);
  const out = JSON.stringify([await call("inbox", {}), await call("events", { limit: 100 }), await call("events", { cursor: "c100", limit: 100 }),
    ...(await Promise.all(Object.values(CARD).map((id) => call("card", { card_id: id }))))]);
  expect(out).not.toMatch(/\bt[23]k\d|t2zq|\/Users\/|LIVE:|worktree":/);
  const raw = logText(s.file);
  expect(raw).toMatch(/t3k1/);
  const http = JSON.stringify([(await req("GET", "/v1/inbox"))[1], (await req("GET", "/v1/events?limit=100"))[1], (await req("GET", "/v1/cards/" + CARD.A))[1]]);
  expect(http).not.toMatch(/\bt[23]k\d|t2zq|\/Users\/|LIVE:/);
});

test("/v1 transport: index, openapi, MCP JSON-RPC, cursor paging and the event stream", async () => {
  const s = sandbox(), { req } = server(s);
  const [, index] = await req("GET", "/v1");
  expect(Object.keys(index.verbs)).toEqual(["inbox", "card", "answer", "propose", "events"]);
  expect((await req("GET", "/v1/openapi.json"))[1].openapi).toBe("3.1.0");
  const rpc = mcpClient(s);
  expect((await rpc("tools/list")).result.tools.map((t) => t.name)).toEqual(["loomr_inbox", "loomr_card", "loomr_answer", "loomr_propose", "loomr_events"]);
  const card = await rpc("tools/call", { name: "loomr_card", arguments: { card_id: CARD.I } });
  expect([card.result.isError, card.result.structuredContent.error_code]).toEqual([true, "SCOPE_DENIED"]);
  expect((await rpc("tools/call", { name: "loomr_nope", arguments: {} })).result.structuredContent.error_code).toBe("UNKNOWN_VERB");
  expect((await rpc("no/such")).error.code).toBe(-32601);
  const seen = [];
  for (let cursor = "c0", i = 0; i < 50; i++) {
    const [, page] = await req("GET", "/v1/events?limit=7&cursor=" + cursor);
    seen.push(...page.events.map((e) => e.cursor));
    if (page.next_cursor === cursor) break;
    cursor = page.next_cursor;
  }
  const [, all] = await req("GET", "/v1/events?limit=100");
  expect(seen).toEqual(all.events.map((e) => e.cursor));
  const v1 = botHandler({ file: s.file, bots: () => [{ id: "grok", token_sha256: sha256(TOKEN), repos: GROK.repos }], tickMs: 20, beatMs: 1000 });
  const ctl = new AbortController(), r = await v1(new Request("http://localhost/v1/events/stream", { headers: { authorization: "Bearer " + TOKEN, "last-event-id": all.next_cursor }, signal: ctl.signal }));
  expect(r.headers.get("content-type")).toBe("text/event-stream");
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = "";
  const call = engine(s);
  await call("propose", { repo: "app", title: "Streamed", body: "b", idempotency_key: "s1" });
  for (let i = 0; i < 40 && !text.includes("Streamed"); i++) text += dec.decode((await reader.read()).value ?? new Uint8Array());
  await reader.cancel();
  expect(text).toMatch(new RegExp("id: c" + (Number(all.next_cursor.slice(1)) + 1) + "\nevent: event\ndata: .*Streamed"));
  const [, bad] = await req("GET", "/v1/events/stream?cursor=nope");
  expect(bad.error_code).toBe("INVALID_ARGS");
});

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
function mcpClient(s) {
  const v1 = botHandler({ file: s.file, bots: () => [{ id: "grok", token_sha256: sha256(TOKEN), repos: GROK.repos }] });
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null));
  const send = async (method, params = {}, { headers = {}, meta = {}, id = 1, http = "POST" } = {}) => {
    const r = await v1(new Request("http://localhost/v1/mcp", {
      method: http,
      headers: strip({ authorization: "Bearer " + TOKEN, host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28", "mcp-method": method, "mcp-name": method === "tools/call" ? params.name : null, ...headers }),
      body: http === "POST" ? JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: strip({ ...META, ...meta }) } }) : undefined,
    }));
    const text = await r.text();
    return { status: r.status, allow: r.headers.get("allow"), session: r.headers.get("mcp-session-id"), ...(text ? JSON.parse(text) : {}) };
  };
  return Object.assign(send, { raw: v1 });
}

test("MCP 2026-07-28: discover, ping, tools/list and tools/call are each complete on their own", async () => {
  const s = sandbox(), rpc = mcpClient(s);
  expect([MCP_PROTOCOL, SUPPORTED_MCP_VERSIONS]).toEqual(["2026-07-28", ["2026-07-28"]]);
  const found = await rpc("server/discover");
  expect([found.status, found.session]).toEqual([200, null]);
  expect(found.result).toMatchObject({ resultType: "complete", protocolVersion: "2026-07-28", supportedVersions: ["2026-07-28"], supportedProtocolVersions: ["2026-07-28"],
    capabilities: { tools: { listChanged: false } }, serverInfo: { name: "loomr-bot" }, ttlMs: 0, cacheScope: "private" });
  expect(typeof found.result.instructions).toBe("string");
  expect((await rpc("ping")).result.resultType).toBe("complete");
  const listed = (await rpc("tools/list")).result;
  expect([listed.resultType, listed.tools.length, listed.ttlMs, listed.cacheScope]).toEqual(["complete", 5, 0, "private"]);
  const inbox = (await rpc("tools/call", { name: "loomr_inbox", arguments: {} })).result;
  expect([inbox.resultType, inbox.isError, inbox.structuredContent.ok, JSON.parse(inbox.content[0].text)]).toEqual(["complete", false, true, inbox.structuredContent]);
  const b64 = await rpc("tools/call", { name: "loomr_inbox", arguments: {} }, { headers: { "mcp-name": "=?base64?" + btoa("loomr_inbox") + "?=" } });
  expect(b64.status).toBe(200);
  expect((await rpc("ping", {}, { headers: { "mcp-session-id": "abc" } })).status).toBe(200);
});

test("MCP 2026-07-28 refusals: mirrored headers, version, removed methods, GET, foreign origin", async () => {
  const s = sandbox(), rpc = mcpClient(s);
  const propose = { name: "loomr_propose", arguments: { repo: "app", title: "Never", body: "b", idempotency_key: "h1" } };
  const before = logText(s.file);
  const mismatched = [
    ["tools/call", propose, { headers: { "mcp-protocol-version": null } }],
    ["tools/call", propose, { headers: { "mcp-method": null } }],
    ["tools/call", propose, { headers: { "mcp-name": null } }],
    ["tools/call", propose, { headers: { "mcp-name": "loomr_inbox" } }],
    ["tools/call", propose, { headers: { "mcp-name": "=?base64?***?=" } }],
    ["tools/call", propose, { headers: { "mcp-protocol-version": "2025-06-18" } }],
    ["tools/call", propose, { meta: { "io.modelcontextprotocol/protocolVersion": null } }],
    ["tools/list", {}, { headers: { "mcp-method": "ping" } }],
  ];
  for (const [method, params, opts] of mismatched) {
    const r = await rpc(method, params, opts);
    expect([r.status, r.error.code, r.id], JSON.stringify(opts)).toEqual([400, -32020, 1]);
    expect(r.error.message).toStartWith("HeaderMismatch: ");
    expect(r.error.data.supportedVersions).toEqual(["2026-07-28"]);
  }
  const old = await rpc("tools/call", propose, { headers: { "mcp-protocol-version": "2025-06-18" }, meta: { "io.modelcontextprotocol/protocolVersion": "2025-06-18" } });
  expect([old.status, old.error.code, old.error.message]).toEqual([400, -32022, "UnsupportedProtocolVersionError"]);
  expect(old.error.data).toEqual({ supported: ["2026-07-28"], supportedVersions: ["2026-07-28"], requested: "2025-06-18" });
  const bare = await rpc("tools/call", propose, { meta: { "io.modelcontextprotocol/clientCapabilities": null } });
  expect([bare.status, bare.error.code]).toEqual([400, -32602]);
  expect(logText(s.file)).toBe(before);

  for (const method of ["initialize", "no/such"]) {
    const r = await rpc(method);
    expect([r.status, r.error.code, r.session]).toEqual([404, -32601, null]);
  }
  for (const http of ["GET", "DELETE"]) {
    const r = await rpc("ping", {}, { http, headers: { accept: "text/event-stream" } });
    expect([r.status, r.allow]).toEqual([405, "POST"]);
  }
  for (const origin of ["http://evil.example", "null"]) expect((await rpc("ping", {}, { headers: { origin } })).status).toBe(403);
  expect((await rpc("ping", {}, { headers: { origin: "http://localhost" } })).status).toBe(200);
  const post = (body) => rpc.raw(new Request("http://localhost/v1/mcp", { method: "POST", headers: { authorization: "Bearer " + TOKEN }, body }));
  expect((await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled" }))).status).toBe(202);
  const junk = await post("not json");
  expect([junk.status, (await junk.json()).error.code]).toEqual([400, -32600]);
});

test("loomr bot add|ls|revoke: the file keeps the sha256 only; the token opens /v1 until it is revoked", async () => {
  const s = sandbox(), env = { FEED_FILE: s.file, LOOMR_CONFIG: s.config, HOME: s.dir, PATH: "" }, { req } = server(s);
  const loomr = async (...args) => JSON.parse((await run(["bot", ...args, "--json"], { env })).out);
  const added = await loomr("add", "alma", "--repos", "loomr, roubao");
  expect([added.repos, added.url, added.mcp.mcpServers.loomr]).toEqual([["loomr", "roubao"], "http://127.0.0.1:4200/v1/mcp",
    { type: "http", url: "http://127.0.0.1:4200/v1/mcp", headers: { Authorization: "Bearer " + added.token } }]);
  expect(added.token).toMatch(/^lmr_bot_[0-9a-f]{48}$/);
  const saved = readFileSync(s.config, "utf8");
  expect([saved.includes(added.token), saved.includes(sha256(added.token))]).toEqual([false, true]);
  expect((await req("GET", "/v1/inbox", { token: added.token }))[0]).toBe(200);
  const listed = (await loomr("ls")).bots;
  expect(listed.find((b) => b.id === "alma")).toEqual({ id: "alma", repos: ["loomr", "roubao"], token_sha256: sha256(added.token).slice(0, 12) });
  expect((await run(["bot", "ls"], { env })).out).not.toContain(added.token);
  const text = (await run(["bot", "add", "far", "--repos", "app", "--host", "http://mac.tail.ts.net:4200/"], { env })).out;
  expect(text).toContain('"url": "http://mac.tail.ts.net:4200/v1/mcp"');
  expect(text).toMatch(/lmr_bot_[0-9a-f]{48}/);
  const held = readFileSync(s.config, "utf8");
  for (const args of [["add", "alma", "--repos", "app"], ["add", "Bad Id", "--repos", "app"], ["add", "x"], ["add", "x", "--repos", " , "], ["add", "x", "--repos", "a/b"],
    ["add", "x", "--repos", "app", "--host", "mac:4200"], ["revoke", "nobody"], ["revoke"], ["ls", "extra"], ["rotate", "alma"]])
    await expect(run(["bot", ...args], { env }), args.join(" ")).rejects.toMatchObject({ exit: 2 });
  expect(readFileSync(s.config, "utf8")).toBe(held);
  expect(await loomr("revoke", "alma")).toMatchObject({ ok: true, id: "alma", revoked: true });
  expect((await req("GET", "/v1/inbox", { token: added.token }))[0]).toBe(403);
});

test("a bot's answer to a question and its proposal reach the repo's Lead only, never a worker; an approval ticket and LOOM_NO_NOTIFY tell nobody", async () => {
  const run1 = async (live, env = {}) => {
    const s = sandbox(), sent = [];
    setRole(s.file, "lead-app", true, { ts: new Date().toISOString(), terminal: "t99", repo: "app" });
    const exec = async (cmd) => {
      if (cmd[1] === "send") sent.push([cmd[2], cmd[3]]);
      return { code: 0, stderr: "", stdout: cmd[1] === "send" ? "" : JSON.stringify({ terminals: live.map((address) => ({ address, state: "live", status: "idle", agent: "claude" })) }) };
    };
    const call = makeEngine({ file: s.file, principal: GROK, env: { HOME: s.dir, ...env }, exec });
    return { call, sent, choose: async () => call("answer", { card_id: CARD.F, rev: await revNow(call, CARD.F), decision: "choose", choice: "gin", idempotency_key: "q1" }) };
  };
  const worker = await run1(["t99", "t3k6"]);
  expect((await worker.choose()).ok).toBe(true);
  expect(worker.sent.map((x) => x[0])).toEqual(["t99"]);
  expect(worker.sent[0][1]).toContain(CARD.F + " bot:grok answered (choice: gin)");
  const gone = await run1(["t99"]);
  expect((await gone.choose()).ok).toBe(true);
  expect(gone.sent.map((x) => x[0])).toEqual(["t99"]);
  expect(gone.sent[0][1]).toContain("bot:grok answered (choice: gin)");
  const lead = await run1(["t99", "t3k2"]);
  await lead.call("answer", { card_id: CARD.B, rev: await revNow(lead.call, CARD.B), decision: "approve", idempotency_key: "n0" });
  expect(lead.sent).toEqual([]);
  const proposal = { repo: "app", title: "Add dark mode", body: "b", idempotency_key: "n1" };
  const p = await lead.call("propose", proposal);
  expect((await lead.call("propose", proposal)).duplicate).toBe(true);
  expect(lead.sent.map((x) => x[0])).toEqual(["t99"]);
  expect(lead.sent[0][1]).toContain(p.card_id + " bot:grok proposed a goal to review (Add dark mode)");
  const quiet = await run1(["t99", "t3k6"], { LOOM_NO_NOTIFY: "1" });
  expect((await quiet.choose()).ok).toBe(true);
  await quiet.call("propose", proposal);
  expect(quiet.sent).toEqual([]);
});
