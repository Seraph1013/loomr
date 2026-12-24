import { test, expect, afterAll, setSystemTime } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { readEvents } from "../cli/ledger.js";
import { reduceThreads, foldThreads } from "../core/ledger.js";
import { run } from "../cli/main.js";
import { serve, handler, hostOk, state, terminalsView, configHandoffText, DISMISS_TEXT } from "../cli/serve.js";
import { setRole } from "../cli/guard.js";
import { chatHub, spawnAgent } from "../cli/chat.js";
import { deliverableGroups, quoteTextFor, SNOOZE_1D_MS, SNOOZE_3D_MS, cardStatus, compactRow, isCompactGroup, withLive } from "../core/view.js";
import { mergeQuoteTextKeepTail } from "../core/herd.js";
import { SNOOZE_KEY, snoozeStore } from "../web/src/snooze.js";
import { chatMode, orchLabel, pickOrch, quietText, quietDetail, pendingOf, settled, prunePending, withPending, orchKey, orchNote, orchStale, composing, NO_ECHO, PENDING_TTL_MS } from "../web/src/orch.js";
import { SEND_NOTE } from "../cli/runtime.js";
import { CODEX_FALLBACK, DECISION_PROVIDERS, EFFORT_LEVELS } from "../cli/config.js";
import { AUTO_DEFAULTS } from "../core/reconciler.js";
import { API_FORMATS } from "../cli/decide.js";
import { VERSION } from "../cli/update.js";
import { closeDb } from "../cli/db.js";
import { refuse, seed } from "./store-fixture.js";
import { stand } from "./verify-fixture.js";

function fakeHc() {
  const calls = [];
  const box = { calls, sendFails: false, sendAnswer: null, onSend: null };
  box.exec = async (cmd) => {
    calls.push(cmd);
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t9", state: "live", status: box.status }] }), stderr: "" };
    if (cmd[1] === "send" && box.sendFails) return { code: 1, stdout: "", stderr: "no such terminal t9" };
    if (cmd[1] === "send" && box.sendAnswer) return box.sendAnswer;
    if (cmd[1] === "send" && box.onSend) box.onSend(cmd);
    if (cmd[1] === "read") return cmd[2] === "t1" ? { code: 0, stdout: "$ bun test\n 145 pass\n", stderr: "" } : { code: 1, stdout: "", stderr: "no terminal " + cmd[2] };
    return { code: 0, stdout: "", stderr: "" };
  };
  return box;
}

const servers = [];
const hubs = [];
afterAll(async () => { for (const s of servers) s.stop(true); for (const h of hubs) await h.close(); });

async function setup(opts = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "serve-")), "loomr.db");
  const hc = fakeHc();
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" };
  const feed = (args, input = "") => run(args, { env, exec: hc.exec, stdin: () => input });
  await feed(["post", "--repo", "alpha", "--title", "Parent", "--thread", "O1"]);
  await feed(["post", "--repo", "alpha", "--title", "Blocked child", "--thread", "B1", "--parent", "O1", "--body", "-"], "x".repeat(3000) + "\nTAIL");
  await feed(["dispatch", "B1", "--worker", "w1", "--terminal", "t9", "--accept", "go"]);
  await feed(["reply", "B1", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "--recommend", "A", "--role", "worker", "A or B? <script>alert(1)</script>"]);
  await Bun.sleep(3);
  await feed(["post", "--repo", "beta", "--title", "Beta task", "--thread", "L1"]);
  await feed(["post", "--repo", "beta", "--title", "Gone", "--thread", "G1"]);
  await feed(["withdraw", "G1"]);
  const log = join(dirname(file), "stdin.log");
  const chat = chatHub({ dir: join(dirname(file), "chat"), env: { ...process.env, FAKE_LOG: log }, cwdOf: () => dirname(file), brief: async () => "", spawn: (argv, opts) => spawnAgent(["bun", join(import.meta.dir, "fake-agent.js"), ...argv.slice(1)], opts) });
  hubs.push(chat);
  const server = serve({ port: 0, env, exec: hc.exec, chat, ...opts });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const post = (body, headers = { "content-type": "application/json" }) => fetch(base + "/api/reply", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  const stdinOf = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { file, hc, base, post, stdinOf };
}

test("GET / serves the built web/dist page whole: scripts, styles and fonts inlined, nothing fetched from a static path", async () => {
  const { base } = await setup();
  const r = await fetch(base + "/");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toStartWith("text/html");
  const html = await r.text();
  expect(html).toBe(readFileSync(join(import.meta.dir, "../web/dist/index.html"), "utf8"));
  for (const s of ['<div id="root">', "Inbox", "Threads", "apple-mobile-web-app-capable", "theme-color", "loomr.theme", "data:font/woff2"]) expect(html).toContain(s);
  expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+rel="stylesheet"/);
  expect((await fetch(base + "/panel.js")).status).toBe(404);
});

test("GET /api/state returns non-retired threads, each with its latest event only, and repos, with no okr, and ?repo= scopes them", async () => {
  const { base } = await setup();
  const r = await fetch(base + "/api/state");
  expect(r.status).toBe(200);
  const s = await r.json();
  expect(s.threads.map((t) => t.thread).sort()).toEqual(["B1", "L1", "O1"]);
  expect(s.threads[0]).toMatchObject({ thread: "B1", status: "BLOCKED:awaiting_approval", blocked_options: [{ label: "A", recommended: true }, { label: "B", recommended: false }] });
  expect(s.threads[0]).toMatchObject({ event_count: 3, latest: { kind: "blocked", summary: "A or B? <script>alert(1)</script>" }, ask: { body: "A or B? <script>alert(1)</script>" } });
  expect(Object.keys(s).sort()).toEqual(["chat_repo", "now", "repo", "repos", "threads", "update", "verified_total"]);
  expect(s.update).toBeNull();
  expect(s.repos).toEqual([{ repo: "alpha", blocked: 1, verified: 0 }, { repo: "beta", blocked: 0, verified: 0 }]);
  expect(s.chat_repo).toBe("beta");
  expect(Number.isNaN(Date.parse(s.now))).toBe(false);

  const beta = await (await fetch(base + "/api/state?repo=beta")).json();
  expect(beta.threads.map((t) => t.thread)).toEqual(["L1"]);
  expect(beta.repos).toEqual(s.repos);

  const etag = r.headers.get("etag");
  expect((await fetch(base + "/api/state", { headers: { "if-none-match": etag } })).status).toBe(304);
});

test("GET /api/thread/:id returns the thread with all of its events behind an ETag, and 404 for an unknown or withdrawn one", async () => {
  const { base } = await setup();
  const r = await fetch(base + "/api/thread/B1"), j = await r.json();
  expect([r.status, j.ok, j.thread.thread, j.thread.event_count]).toEqual([200, true, "B1", 3]);
  expect(j.events.map((e) => e.kind)).toEqual(["intent", "dispatch", "blocked"]);
  expect(j.events[0].body_ref.bytes).toBeGreaterThan(1024);
  expect((await fetch(base + "/api/thread/B1", { headers: { "if-none-match": r.headers.get("etag") } })).status).toBe(304);
  for (const id of ["nope", "G1", "%E0%A4%A"]) expect((await fetch(base + "/api/thread/" + id)).status).toBe(404);
});

test("chat_repo is the repo with the most recently updated non-retired thread", async () => {
  const { base, file } = await setup();
  const feed = (args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: fakeHc().exec, stdin: () => "" });
  await Bun.sleep(3);
  await feed(["post", "--repo", "aardvark", "--title", "Dusty", "--thread", "D1"]);
  expect((await (await fetch(base + "/api/state")).json()).chat_repo).toBe("aardvark");
  await feed(["withdraw", "D1"]);
  expect((await (await fetch(base + "/api/state")).json()).chat_repo).toBe("beta");
});

test("GET /api/body returns the full text behind a >1KB preview", async () => {
  const { base, file } = await setup();
  const intent = (await readEvents(file)).find((e) => e.thread === "B1" && e.kind === "intent");
  expect(intent.body_ref).not.toBeNull();
  const r = await fetch(base + "/api/body?id=" + intent.id);
  expect(r.status).toBe(200);
  expect((await r.json()).body).toBe("x".repeat(3000) + "\nTAIL");
});

const lastNotice = async (file) => { const e = (await readEvents(file)).at(-1); return `<loomr> ${e.thread} ${e.role} ${e.kind} (${e.body}) · loomr body ${e.id}`; };

test("POST /api/reply records the human reply first, then the one bus gives the live worker one notice naming it, and unblocks", async () => {
  const { file, hc, post } = await setup();
  hc.calls.length = 0;
  const r = await post({ thread: "B1", text: "-h" });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, thread: "B1", sent: "t9" });
  const events = await readEvents(file);
  expect(events.at(-1)).toMatchObject({ thread: "B1", kind: "reply", role: "human", body: "-h", terminal: null });
  expect(hc.calls.filter((c) => c[1] === "send")).toEqual([["hc", "send", "t9", await lastNotice(file)]]);
  expect(existsSync(join(dirname(file), "raw-sent.jsonl"))).toBe(false);
  const b1 = reduceThreads(events, ["t9"]).find((t) => t.thread === "B1");
  expect(b1.status).toBe("LIVE:t9");

  hc.calls.length = 0;
  expect(await (await post({ thread: "L1", text: "note" })).json()).toEqual({ ok: true, thread: "L1", sent: null });
  expect(hc.calls.some((c) => c[1] === "send")).toBe(false);
});

const HC_BLOCKED = { code: 9, stdout: JSON.stringify({ error: { kind: "blocked", message: "t9 is blocked (question): answer it first or pass --force" } }), stderr: "" };
const HC_UNSTARTED = { code: 0, stdout: JSON.stringify({ started: false, status: "idle", turn: 3 }), stderr: "" };

test("POST /api/reply: a send the worker refuses (gone, blocked, unstarted) still records the answer, 200 sent null, tried once", async () => {
  for (const fail of [{ sendFails: true }, { sendAnswer: HC_BLOCKED }, { sendAnswer: HC_UNSTARTED }]) {
    const { file, hc, post } = await setup();
    Object.assign(hc, fail);
    hc.calls.length = 0;
    const r = await post({ thread: "B1", text: "A" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, thread: "B1", sent: null });
    expect((await readEvents(file)).at(-1)).toMatchObject({ kind: "reply", role: "human", body: "A" });
    expect(hc.calls.filter((c) => c[1] === "send" && c[2] === "t9").length).toBe(1);
  }
});

test("POST /api/reply: a log that refuses the write is a 500 at the reply step, and nothing reaches any terminal", async () => {
  const { file, hc, post } = await setup();
  const before = (await readEvents(file)).length;
  hc.calls.length = 0;
  const allow = refuse(file), r = await post({ thread: "B1", text: "A" });
  allow();
  expect(r.status).toBe(500);
  const j = await r.json();
  expect(j).toMatchObject({ ok: false, step: "reply" });
  expect(j.sent).toBeUndefined();
  expect(hc.calls.some((c) => c[1] === "send")).toBe(false);
  expect((await readEvents(file)).length).toBe(before);
});

test("bad parameters, unknown threads and cross-site requests get 4xx", async () => {
  const { base, post } = await setup();
  expect((await fetch(base + "/api/body")).status).toBe(400);
  expect((await fetch(base + "/api/body?id=nope")).status).toBe(404);
  expect((await fetch(base + "/api/state?repo=nope")).status).toBe(404);
  expect((await fetch(base + "/nope")).status).toBe(404);
  expect((await fetch(base + "/api/reply")).status).toBe(405);
  expect((await post({ thread: "NOPE", text: "hi" })).status).toBe(404);
  expect((await post({ thread: "G1", text: "hi" })).status).toBe(404);
  expect((await post({ thread: "B1", text: "   " })).status).toBe(400);
  expect((await post({ thread: 7, text: "hi" })).status).toBe(400);
  expect((await post("{not json")).status).toBe(400);
  expect((await post({ thread: "B1", text: "hi" }, { "content-type": "text/plain" })).status).toBe(415);
  for (const origin of ["https://evil.example", "null", "not a url"]) expect((await post({ thread: "B1", text: "hi" }, { "content-type": "application/json", origin })).status).toBe(403);
  expect((await fetch(base + "/api/state", { headers: { host: "evil.example:4200" } })).status).toBe(403);
  expect([hostOk("127.0.0.1:4200"), hostOk("localhost:4200"), hostOk(hostname().split(".")[0].toUpperCase() + ":4200"), hostOk("mac.tail1234.ts.net"), hostOk("[::1]:4200")]).toEqual([true, true, true, true, true]);
  expect([hostOk("evil.example"), hostOk(""), hostOk(null), hostOk("intranet:4200"), hostOk("localhost.evil")]).toEqual([false, false, false, false, false]);
});

test("loomr serve rejects a bad --port", async () => {
  await expect(run(["serve", "--port", "abc"], { env: {} })).rejects.toThrow("--port must be 0-65535");
});

test("GET /api/state carries each thread's pinned artifacts, and the page renders them safely", async () => {
  const { base, file } = await setup();
  const env = { FEED_FILE: file, FEED_AUTHOR: "w", FEED_TERMINAL: "t2" };
  const feed = (args) => run(args, { env, exec: fakeHc().exec, stdin: () => "" });
  expect((await feed(["reply", "B1", "--kind", "evidence", "--summary", "官网", "--url", "https://ok.example/", "ok"])).code).toBe(0);
  await Bun.sleep(3);
  expect((await feed(["reply", "B1", "--kind", "evidence", "--summary", "<img src=x onerror=alert(1)>", "--url", "javascript:alert(1)", "xss"])).code).toBe(0);
  const s = await (await fetch(base + "/api/state")).json();
  expect(s.threads.find((t) => t.thread === "B1").artifacts.map((a) => a.url)).toEqual(["https://ok.example/"]);
  expect(deliverableGroups(s.threads, {}, { now: Date.now() }).needsYou[0].artifacts.map((a) => a.url)).toEqual(["javascript:alert(1)", "https://ok.example/"]);
  expect(await (await fetch(base + "/")).text()).toContain("noopener noreferrer");
});

const until = async (cond, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (await cond()) return;
  throw new Error("timed out waiting for " + cond);
};

test("GET / holds the pure Lead chat pane beside the Inbox | Threads workbench (no OKR, no 动态), English UI copy, 3 tabs on a phone and a terminal drawer", async () => {
  const { base } = await setup();
  const html = await (await fetch(base + "/")).text();
  for (const s of ["OKR", "动态", "data-okr-card"]) expect(html).not.toContain(s);
  for (const s of ["Search threads…", "Live", "Unverified", "Verified", "Nothing live", " older", "Snoozed", "Show more", "Show less", "Unsnooze", "Quote", "Quoted", "Recommended", "No pending decisions", "No threads yet", SNOOZE_KEY]) expect(html).toContain(s);
  for (const s of ["Lead · 1v1", "1v1 · "]) expect(html).not.toContain(s);
  for (const s of ["Projects", "Live", "Lead", "Show shell", "New", "Connected", "Ask Lead…", "to send", "for newline", "Needs input", "Approval", "Verified", "Re: "]) expect(html).toContain(s);
  for (const s of ["待决", "交付物", "延后", "编排者", "搜索说过没"]) expect(html).not.toContain(s);
  for (const s of ["Chat", "agy", "/api/chat/stream?repo=", "/api/chat/history?repo=", "/api/chat/", "chat_repo", "loomr.chat.repo", "(min-width: 1024px)", "/api/terminal?id=", "/api/terminal/send", "/api/body?id=", "/api/reply"]) expect(html).toContain(s);
  expect(html).not.toContain("/api/chat/ipc");
});

test("GET / Chat prefers the live Herdr lead: /api/orch/list → /api/orch/feed (ETag) → /api/orch/send, capsules replace claude|agy + New", async () => {
  const { base } = await setup();
  const html = await (await fetch(base + "/")).text();
  for (const s of ["/api/orch/list?repo=", "/api/orch/list", "/api/orch/feed?terminal=", "&limit=", "/api/orch/send", "if-none-match", "visibilitychange", "Live agents", "loomr.orch.", "quiet tool call", "data-quiet", "Looking for a live lead", "Herdr feed unavailable"]) expect(html).toContain(s);
  for (const s of ["/api/chat/stream?repo=", "Lead agent", "New session?"]) expect(html).toContain(s);
});

test("web/src/orch.js: a failed poll over a shown conversation is a quiet Retrying status, never the bottom note", () => {
  const err = { note: "", error: "flockbook-modfeed timed out after 15000ms" };
  expect([orchStale(err, 3), orchNote(err, 3)]).toEqual([true, ""]);
  expect([orchStale(err, 0), orchNote(err, 0)]).toEqual([false, "Herdr feed unavailable · flockbook-modfeed timed out after 15000ms"]);
  expect(orchNote({ ...err, note: "Send failed → t1 · x" }, 3)).toBe("Send failed → t1 · x");
  expect([orchStale({ note: "", error: null }, 3), orchNote({ note: "", error: null }, 0)]).toEqual([false, ""]);
});

test("web/src/orch.js: guarded-first pick that sticks, mode gate, quiet chip copy, optimistic sends settled only by a new feed row", () => {
  const list = [{ terminal: "t2rb", agent: "antigravity", guarded: true }, { terminal: "t1fh", agent: "claude-code" }];
  expect(list.map(orchLabel)).toEqual(["t2rb · agy", "t1fh · claude"]);
  expect(pickOrch(list)).toBe("t2rb");
  expect(pickOrch(list, "t1fh", "t2rb")).toBe("t1fh");
  expect(pickOrch(list, "gone", "t1fh")).toBe("t1fh");
  expect(pickOrch([], "t1fh")).toBeNull();
  expect(orchKey("roubao")).toBe("loomr.orch.roubao");
  expect(chatMode({ repo: "", loaded: false, list: [] })).toBe("local");
  expect(chatMode({ repo: "a", loaded: false, list: [] })).toBe("loading");
  expect(chatMode({ repo: "a", loaded: true, list: [] })).toBe("local");
  expect(chatMode({ repo: "a", loaded: true, list })).toBe("herdr");
  expect(quietText({ count: 3, notes: 0, tools: 3 })).toBe("3 quiet tool calls");
  expect(quietText({ count: 4, notes: 2, tools: 4 })).toBe("2 notes · 4 quiet tool calls");
  expect(quietText({ count: 1, notes: 1, tools: 0 })).toBe("1 note");
  expect(quietDetail({ count: 4, notes: 2, tools: 1 })).toEqual(["1 tool call (read, edit, shell…) done without a reply", "2 collaboration notes from <loomr> / <hc> (worker evidence, idle nudges)", "4 folded rows"]);
  const rows = [{ id: "u1", k: "user", text: "继续" }, { id: "a1", k: "assistant", text: "好" }];
  const p = pendingOf(rows, " 继续 ", 1000);
  expect(p).toMatchObject({ text: "继续", at: 1000, before: ["u1"] });
  expect(settled(p, rows, 2000)).toBe(false);
  expect(withPending(rows, [p]).map((r) => [r.k, r.text, Boolean(r.pending)])).toEqual([["user", "继续", false], ["assistant", "好", false], ["user", "继续", true]]);
  const echoed = [...rows, { id: "u2", k: "user", text: "继续\n" }];
  expect(settled(p, echoed, 2000)).toBe(true);
  expect(prunePending([p], echoed, 2000)).toEqual([]);
  const before = [p];
  expect(prunePending(before, rows, 1000 + PENDING_TTL_MS)).toBe(before);
  const late = prunePending(before, rows, 1000 + PENDING_TTL_MS + 1);
  expect(late).toEqual([{ ...p, failed: true, unconfirmed: true, error: NO_ECHO }]);
  expect(prunePending(late, rows, 1000 + 2 * PENDING_TTL_MS)).toBe(late);
  expect(withPending(rows, late).at(-1)).toMatchObject({ text: "继续", failed: true, unconfirmed: true, error: NO_ECHO });
  expect(prunePending(late, echoed, 1000 + 2 * PENDING_TTL_MS)).toEqual([]);
  const refused = [{ ...p, failed: true, error: "t1 is waiting on a question" }];
  expect(prunePending(refused, echoed, 1000 + 2 * PENDING_TTL_MS)).toBe(refused);
});

test("web/src/orch.js: composing() holds Enter while an IME is composing, Safari's keyCode 229 included", () => {
  expect([composing({ isComposing: true, keyCode: 13 }), composing({ isComposing: false, keyCode: 229 }), composing({ isComposing: false, keyCode: 13 }), composing({}), composing(null)]).toEqual([true, true, false, false, false]);
});

test("web/src/orch.js: rapid-fire and multi-line optimistic sends settle on newline-merged user rows without substring false positives", () => {
  const base = [{ id: "u0", k: "user", text: "msg1\nmsg0" }, { id: "a0", k: "assistant", text: "ok" }];
  const p1 = pendingOf(base, "msg1", 1000);
  const p2 = pendingOf(base, "msg2", 1001);
  expect([p1.before, p2.before]).toEqual([["u0"], []]);
  expect([settled(p1, base), settled(p2, base)]).toEqual([false, false]);
  const merged = [...base, { id: "u1", k: "user", text: "[since last turn: t1 shipped a]\nmsg1\nmsg2" }];
  expect([settled(p1, merged), settled(p2, merged)]).toEqual([true, true]);
  expect(prunePending([p1, p2], merged, 2000)).toEqual([]);

  const multi = pendingOf(base, "a\r\nb", 1002);
  expect(multi.text).toBe("a\nb");
  expect(settled(multi, base)).toBe(false);
  expect(settled(multi, [...base, { id: "u2", k: "user", text: "a\nb\nc" }])).toBe(true);
  expect(settled(multi, [...base, { id: "u3", k: "user", text: "x\r\n a  \r\n\r\n b \r\n c" }])).toBe(true);
  expect(withPending(base, [multi]).at(-1)).toMatchObject({ text: "a\nb", pending: true });

  const one = pendingOf(base, "1", 1003);
  const go = pendingOf(base, "go", 1004);
  const nearMiss = [...base, { id: "u4", k: "user", text: "100x" }, { id: "u5", k: "user", text: "good" }, { id: "u6", k: "user", text: "100x\ngood\nlet's go" }];
  expect([settled(one, nearMiss), settled(go, nearMiss)]).toEqual([false, false]);
  const exactLine = [...nearMiss, { id: "u7", k: "user", text: "1\ngo" }];
  expect([settled(one, exactLine), settled(go, exactLine)]).toEqual([true, true]);
});

test("GET /api/terminals lists hc's live terminals tied to threads and repos, and degrades to [] when hc fails", async () => {
  const { base, file } = await setup();
  const hcOut = { terminals: [
    { address: "t9", name: "w1", agent: "claude-code", state: "live", status: "working", parent: "t1", cwd: "/x/alpha-wt", where: "other / 1", turn: 3, extra: "dropped" },
    { address: "t1", agent: "antigravity", state: "live", status: "done", cwd: "/x/nawaban", where: "nawaban / 5" },
    { address: "t5", agent: "zsh", state: "live", cwd: "/Users/me/商务中心/roubao" },
    { address: "t6", agent: "zsh", state: "live", cwd: "/x/beta", where: "" },
    { address: "t3", agent: "claude-code", state: "exited", where: "gone / 1" },
  ] };
  const env = { FEED_FILE: file };
  const view = (stdout, code = 0) => terminalsView(file, { env, exec: async (cmd) => (cmd[1] === "ls" && cmd[2] === "--json" ? { code, stdout, stderr: "" } : { code: 1, stdout: "", stderr: "" }) });
  const { terminals, live } = await view(JSON.stringify(hcOut));
  expect(terminals).toEqual([
    { address: "t9", name: "w1", agent: "claude-code", state: "live", status: "working", parent: "t1", cwd: "/x/alpha-wt", where: "other / 1", turn: 3, repo: "alpha", workspace: "other", thread: "B1" },
    { address: "t1", name: null, agent: "antigravity", state: "live", status: "done", parent: null, cwd: "/x/nawaban", where: "nawaban / 5", turn: null, repo: "nawaban", workspace: "nawaban", thread: null },
    { address: "t5", name: null, agent: "zsh", state: "live", status: null, parent: null, cwd: "/Users/me/商务中心/roubao", where: null, turn: null, repo: "roubao", workspace: null, thread: null },
    { address: "t6", name: null, agent: "zsh", state: "live", status: null, parent: null, cwd: "/x/beta", where: "", turn: null, repo: "beta", workspace: null, thread: null },
  ]);
  expect(live).toEqual({ t9: "working" });
  await run(["dispatch", "L1", "--worker", "w2", "--terminal", "t6", "--accept", "go"], { env, exec: async () => ({ code: 0, stdout: "{}", stderr: "" }), stdin: () => "" });
  expect((await view(JSON.stringify(hcOut))).terminals.find((t) => t.address === "t6").thread).toBe("L1");
  await run(["withdraw", "L1"], { env, stdin: () => "" });
  expect((await view(JSON.stringify(hcOut))).terminals.find((t) => t.address === "t6").thread).toBe(null);
  for (const [out, code] of [["not json", 0], [JSON.stringify(hcOut), 1], ["{}", 0], ['{"terminals":{}}', 0]]) expect((await view(out, code)).terminals).toEqual([]);
  expect((await terminalsView(file, { env, exec: async () => { throw new Error("spawn hc ENOENT"); } })).terminals).toEqual([]);
  const r = await fetch(base + "/api/terminals"), s = await r.json();
  expect((await fetch(base + "/api/terminals", { headers: { "if-none-match": r.headers.get("etag") } })).status).toBe(304);
  const h = handler({ env: { ...env, HOME: "/h" }, exec: async () => ({ code: 0, stdout: JSON.stringify(hcOut), stderr: "" }), chat: { watch: () => {}, close: async () => {} } });
  const scope = async (repo) => (await h(new Request("http://127.0.0.1:4200/api/state?repo=" + repo, { headers: { host: "127.0.0.1:4200" } }))).status;
  expect([await scope("nawaban"), await scope("nowhere")]).toEqual([200, 404]);
  expect(s.terminals.map((t) => [t.address, t.repo, t.thread])).toEqual([["t9", "alpha", "B1"]]);
});

test("GET /api/terminal returns hc read for a valid id and 400 for an id that could inject", async () => {
  const { base, hc } = await setup();
  hc.calls.length = 0;
  const r = await fetch(base + "/api/terminal?id=t1");
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, id: "t1", text: "$ bun test\n 145 pass\n" });
  expect(hc.calls).toEqual([["hc", "read", "t1"]]);
  for (const id of ["t 1", "t1;rm -rf ~", "../t1", "", "a".repeat(33), "block:1"]) expect((await fetch(base + "/api/terminal?id=" + encodeURIComponent(id))).status).toBe(400);
  expect(hc.calls).toHaveLength(1);
  expect((await fetch(base + "/api/terminal?id=t404")).status).toBe(502);
});

test("POST /api/terminal/send sends raw text to an unbound live terminal and writes nothing to the feed", async () => {
  const { base, file, hc } = await setup();
  const send = (body, headers = { "content-type": "application/json" }) => fetch(base + "/api/terminal/send", { method: "POST", headers, body: JSON.stringify(body) });
  const before = (await readEvents(file)).length;
  hc.calls.length = 0;
  const r = await send({ id: "t5", text: "  -h  " });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, id: "t5" });
  expect(hc.calls.filter((c) => c[1] === "send")).toEqual([["hc", "send", "t5", "-h"]]);
  expect((await readEvents(file)).length).toBe(before);

  hc.calls.length = 0;
  for (const id of ["t 1", "t1;rm -rf ~", "../t1", "", "a".repeat(33), 7]) expect((await send({ id, text: "hi" })).status).toBe(400);
  for (const text of ["", "   ", 7, null]) expect((await send({ id: "t5", text })).status).toBe(400);
  expect((await send({ id: "t5", text: "hi" }, { "content-type": "application/json", origin: "https://evil.example" })).status).toBe(403);
  expect((await send({ id: "t5", text: "hi" }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(base + "/api/terminal/send")).status).toBe(405);
  expect(hc.calls.some((c) => c[1] === "send")).toBe(false);

  hc.sendFails = true;
  const failed = await send({ id: "t9", text: "hi" });
  expect(failed.status).toBe(502);
  expect((await failed.json()).error).toContain("no such terminal t9");

  hc.sendFails = false;
  hc.sendAnswer = HC_BLOCKED;
  const blocked = await send({ id: "t9", text: "hi" });
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toEqual({ ok: false, id: "t9", kind: "blocked", error: SEND_NOTE.blocked("t9") });
});

test("chat over HTTP: send streams over SSE and persists; ipc reaches stdin but never /api/chat/history; reset clears", async () => {
  const { base, post: _p, stdinOf } = await setup();
  const post = (action, body, headers = { "content-type": "application/json" }) => fetch(base + "/api/chat/" + action, { method: "POST", headers, body: JSON.stringify(body) });
  const ctl = new AbortController();
  const sse = await fetch(base + "/api/chat/stream?repo=alpha", { signal: ctl.signal });
  expect(sse.headers.get("content-type")).toStartWith("text/event-stream");
  const reader = sse.body.getReader();
  let streamed = "";
  const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; streamed += new TextDecoder().decode(value); } } catch {} })();

  expect(await (await post("send", { repo: "alpha", text: "ship it?" })).json()).toEqual({ ok: true, repo: "alpha" });
  await until(() => streamed.includes('"type":"assistant"'));
  const deltas = [...streamed.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1])).filter((m) => m.type === "delta").map((m) => m.text);
  expect(deltas).toEqual([..."echo: ship it?"]);
  expect((await post("ipc", { repo: "alpha", text: "<hc from=t9>noise</hc>" })).status).toBe(200);
  await until(() => stdinOf().includes("noise"));
  await Bun.sleep(100);
  const h = await (await fetch(base + "/api/chat/history?repo=alpha")).json();
  expect(h).toMatchObject({ ok: true, repo: "alpha", agent: "claude", session_id: "sid-1" });
  expect(h.messages.map((m) => [m.role, m.text])).toEqual([["human", "ship it?"], ["assistant", "echo: ship it?"]]);
  expect(streamed).not.toContain("noise");

  const reset = await (await post("reset", { repo: "alpha", agent: "agy" })).json();
  expect(reset).toMatchObject({ ok: true, agent: "agy", session_id: null, messages: [] });
  await until(() => streamed.includes('"type":"reset"'));
  ctl.abort();
  await pump;

  expect((await fetch(base + "/api/chat/history?repo=../x")).status).toBe(400);
  expect((await post("send", { repo: "alpha", text: "  " })).status).toBe(400);
  expect((await post("send", { repo: "a/b", text: "hi" })).status).toBe(400);
  expect((await post("reset", { repo: "alpha", agent: "gpt" })).status).toBe(400);
  expect((await post("send", { repo: "alpha", text: "hi" }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post("send", { repo: "alpha", text: "hi" }, { "content-type": "application/json", origin: "https://evil.example" })).status).toBe(403);
  expect((await fetch(base + "/api/chat/send")).status).toBe(405);
  expect((await fetch(base + "/api/chat/nope")).status).toBe(404);
});

test("GET /api/state caches steady 304 polls, deduplicates hc ls within TTL, isolates ?repo=, and invalidates on feed write", async () => {
  const { base, file, hc } = await setup();
  hc.calls.length = 0;
  const r1 = await fetch(base + "/api/state");
  expect(r1.status).toBe(200);
  const etag = r1.headers.get("etag");
  const d1 = await r1.json();
  const lsCalls = hc.calls.filter((c) => c[1] === "ls").length;
  expect(lsCalls).toBe(1);

  const r2 = await fetch(base + "/api/state", { headers: { "if-none-match": etag } });
  expect(r2.status).toBe(304);
  expect(hc.calls.filter((c) => c[1] === "ls").length).toBe(lsCalls);

  const scoped = await fetch(base + "/api/state?repo=alpha");
  expect(scoped.status).toBe(200);
  expect(scoped.headers.get("etag")).not.toBe(etag);
  expect((await scoped.json()).threads.every((t) => t.repo === "alpha")).toBe(true);

  await run(["reply", "B1", "--kind", "progress", "fresh update"], { env: { FEED_FILE: file, FEED_AUTHOR: "w1", FEED_TERMINAL: "t9", LOOM_NO_NOTIFY: "1" }, exec: hc.exec });
  const r3 = await fetch(base + "/api/state", { headers: { "if-none-match": etag } });
  expect(r3.status).toBe(200);
  expect(r3.headers.get("etag")).not.toBe(etag);
  const d3 = await r3.json();
  const count = (d) => d.threads.find((t) => t.thread === "B1").event_count;
  expect(count(d3)).toBe(count(d1) + 1);
});

async function listen(base) {
  const ctl = new AbortController(), r = await fetch(base + "/api/state/stream", { signal: ctl.signal });
  const box = { r, events: [], ended: false, stop: () => ctl.abort() };
  (async () => {
    const dec = new TextDecoder();
    let text = "";
    for await (const chunk of r.body) {
      text += dec.decode(chunk, { stream: true });
      for (let at; (at = text.indexOf("\n\n")) >= 0; text = text.slice(at + 2)) if (text.startsWith("data: ")) box.events.push({ at: performance.now(), ...JSON.parse(text.slice(6, at)) });
    }
    box.ended = true;
  })().catch(() => {});
  box.until = async (n, ms = 2000) => { const end = performance.now() + ms; while (box.events.length < n && performance.now() < end) await Bun.sleep(5); return box.events.length; };
  return box;
}
const noNotify = (file) => ({ FEED_FILE: file, FEED_AUTHOR: "w1", FEED_TERMINAL: "t9", LOOM_NO_NOTIFY: "1" });

test("GET /api/state/stream sends the current etag on connect, then a new one within 2000 ms of an outside write, a store moved into its place and a /api/reply", async () => {
  const { base, file, hc, post } = await setup();
  const s = await listen(base);
  expect(s.r.status).toBe(200);
  expect(s.r.headers.get("content-type")).toBe("text/event-stream");
  expect(s.r.headers.get("cache-control")).toContain("no-store");
  expect(await s.until(1)).toBe(1);
  const now = async () => { const r = await fetch(base + "/api/state"); return { etag: r.headers.get("etag"), state: await r.json() }; };
  expect(s.events[0].etag).toBe((await now()).etag);

  let t0 = performance.now();
  expect(await Bun.spawn(["bun", join(import.meta.dir, "../cli/main.js"), "reply", "B1", "--kind", "progress", "from outside"], { env: { ...process.env, ...noNotify(file), FEED_LIVE: "" }, stdout: "ignore" }).exited).toBe(0);
  const last = readEvents(file).at(-1);
  t0 = Math.max(t0, Date.parse(last.ts) - performance.timeOrigin);
  expect(await s.until(2)).toBe(2);
  expect(s.events[1].at - t0).toBeLessThan(2000);
  const outside = await now();
  expect(outside.state.threads.find((t) => t.thread === "B1").latest.summary).toBe("from outside");
  expect(s.events[1].etag).toBe(outside.etag);

  const other = join(dirname(file), "other.db");
  seed(other, readEvents(file), { ...last, id: "renamed", body: "renamed in" });
  closeDb(other);
  t0 = performance.now();
  for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
  renameSync(other, file);
  expect(await s.until(3)).toBe(3);
  expect(s.events[2].at - t0).toBeLessThan(2000);
  const renamed = await now();
  expect(renamed.state.threads.find((t) => t.thread === "B1").latest.summary).toBe("renamed in");
  expect(s.events[2].etag).toBe(renamed.etag);

  t0 = performance.now();
  await run(["reply", "B1", "--kind", "progress", "after the rename"], { env: noNotify(file), exec: hc.exec });
  expect(await s.until(4)).toBe(4);
  expect(s.events[3].at - t0).toBeLessThan(2000);
  const afterRename = await now();
  expect(afterRename.state.threads.find((t) => t.thread === "B1").latest.summary).toBe("after the rename");
  expect(s.events[3].etag).toBe(afterRename.etag);

  const seen = s.events.length;
  t0 = performance.now();
  expect((await post({ thread: "L1", text: "from the page" })).status).toBe(200);
  expect(await s.until(seen + 1)).toBeGreaterThan(seen);
  expect(s.events[seen].at - t0).toBeLessThan(2000);
  const replied = await now();
  expect(replied.state.threads.find((t) => t.thread === "L1").latest.summary).toBe("from the page");
  expect(s.events[seen].etag).toBe(replied.etag);
  s.stop();
});

test("GET /api/state/stream invalidates cached hc ls on a fallback tick when the feed changes", async () => {
  const { base, file, hc } = await setup({ stateTickMs: 120, stateStampMs: 0 });
  const s = await listen(base);
  expect(await s.until(1)).toBe(1);
  hc.status = "working";
  await run(["reply", "B1", "--kind", "progress", "fresh while hc cached"], { env: noNotify(file), exec: hc.exec });
  expect(await s.until(2, 1000)).toBe(2);
  expect(s.events[1].etag).not.toBe(s.events[0].etag);
  expect(s.events[1].termEtag).not.toBe(s.events[0].termEtag);
  expect((await (await fetch(base + "/api/terminals")).json()).live.t9).toBe("working");
  s.stop();
});

test("a build names the page: GET / is web/dist/index.html to the byte, and its x-loomr-build is the one the lanes (a 304 too) and the stream report", async () => {
  const dist = readFileSync(join(import.meta.dir, "../web/dist/index.html"));
  const buildOf = async (base) => {
    const page = await fetch(base + "/"), build = page.headers.get("x-loomr-build"), seen = [];
    expect(Buffer.from(await page.arrayBuffer()).equals(dist)).toBe(true);
    for (const path of ["/api/state", "/api/terminals"]) {
      const r = await fetch(base + path), same = await fetch(base + path, { headers: { "if-none-match": r.headers.get("etag") } });
      expect([r.status, same.status]).toEqual([200, 304]);
      seen.push(r.headers.get("x-loomr-build"), same.headers.get("x-loomr-build"));
    }
    const s = await listen(base);
    expect(await s.until(1)).toBe(1);
    s.stop();
    expect([...seen, s.events[0].build]).toEqual(Array(5).fill(build));
    return build;
  };
  const builds = [];
  for (const opts of [{ buildId: "one" }, { buildId: "two" }, {}]) builds.push(await buildOf((await setup(opts)).base));
  expect(builds).toEqual(["one", "two", Bun.hash(dist.toString()).toString(36)]);
});

const TICK = { stateTickMs: 200 }, LOOK_MS = 2000;
test.concurrent("GET /api/state/stream never repeats a state: a touched feed, a write beside it and the ticks push nothing; a terminal's new status does", async () => {
  const { base, file, hc } = await setup(TICK);
  const s = await listen(base), other = await listen(base);
  expect(await s.until(1)).toBe(1);
  const ls = () => hc.calls.filter((c) => c[1] === "ls").length, before = ls();
  utimesSync(file, new Date(), new Date());
  writeFileSync(join(dirname(file), "beside"), "x");
  const end = performance.now() + LOOK_MS;
  while (ls() <= before && performance.now() < end) await Bun.sleep(TICK.stateTickMs / 4);
  expect(ls()).toBeGreaterThan(before);
  await Bun.sleep(2 * TICK.stateTickMs);
  expect(s.events.length).toBe(1);
  expect(other.events).toMatchObject([{ etag: s.events[0].etag }]);
  hc.status = "working";
  expect(await s.until(2, LOOK_MS)).toBe(2);
  expect(s.events[1].termEtag).not.toBe(s.events[0].termEtag);
  expect(s.events[1].etag).toBe(s.events[0].etag);
  s.stop(); other.stop();
}, 15_000);

test.concurrent("GET /api/state/stream leaves nothing behind: a gone reader ends the checks, and server.stop closes the open ones so the process can exit", async () => {
  const { base, hc } = await setup(TICK);
  const s = await listen(base);
  expect(await s.until(1)).toBe(1);
  s.stop();
  await Bun.sleep(100);
  const ls = hc.calls.filter((c) => c[1] === "ls").length;
  await Bun.sleep(LOOK_MS);
  expect(hc.calls.filter((c) => c[1] === "ls").length).toBe(ls);

  const dir = mkdtempSync(join(tmpdir(), "serve-stop-")), script = join(dir, "stop.js");
  writeFileSync(script, `import { serve } from ${JSON.stringify(join(import.meta.dir, "../cli/serve.js"))};
const server = serve({ port: 0, env: { FEED_FILE: ${JSON.stringify(join(dir, "loomr.db"))} }, exec: async () => ({ code: 0, stdout: "", stderr: "" }), chat: { watch() {} } });
const reader = (await fetch("http://127.0.0.1:" + server.port + "/api/state/stream")).body.getReader();
await reader.read();
server.stop();
while (!(await reader.read()).done);
console.log("closed");`);
  const p = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "inherit" }), timer = setTimeout(() => p.kill(), 5000);
  const text = await new Response(p.stdout).text(), code = await p.exited;
  clearTimeout(timer);
  expect([text.trim(), code]).toEqual(["closed", 0]);
}, 15_000);

test("snooze 1d/3d persists under loomr.snooze, moves an Inbox card to Snoozed, and an expired entry rebounds and is pruned", () => {
  const box = new Map(), storage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, String(v)) };
  const store = snoozeStore(storage), t0 = Date.parse("2026-12-10T08:00:00Z");
  const threads = [
    { thread: "P1", title: "Pick A or B", status: "BLOCKED:awaiting_approval", blocked_kind: "awaiting_approval", repo: "alpha", terminal: "t7", updated: "2026-12-10T07:59:00Z", needs: [], needs_open: [] },
    { thread: "P2", title: "Pick C or D", status: "BLOCKED:needs_input", blocked_kind: "needs_input", repo: "alpha", terminal: null, updated: "2026-12-10T07:58:00Z", needs: [], needs_open: [] },
  ];
  const groupOf = (map, now, id) => Object.entries(deliverableGroups(threads, {}, { now, snoozed: map })).find(([, v]) => Array.isArray(v) && v.some((c) => c.thread.thread === id))?.[0];

  expect(store.snooze("P1", SNOOZE_1D_MS, t0)).toEqual({ P1: t0 + 86400000 });
  expect(store.snooze("P2", SNOOZE_3D_MS, t0)).toEqual({ P1: t0 + 86400000, P2: t0 + 3 * 86400000 });
  expect(JSON.parse(box.get(SNOOZE_KEY))).toEqual({ P1: t0 + 86400000, P2: t0 + 3 * 86400000 });
  expect(groupOf(store.read(t0), t0, "P1")).toBe("snoozed");
  expect(groupOf(store.read(t0), t0, "P2")).toBe("snoozed");

  const later = t0 + 86400000 + 1;
  expect(store.prune(later)).toEqual({ P2: t0 + 3 * 86400000 });
  expect(JSON.parse(box.get(SNOOZE_KEY))).toEqual({ P2: t0 + 3 * 86400000 });
  expect(groupOf(store.read(later), later, "P1")).toBe("needsYou");
  expect(groupOf(store.read(later), later, "P2")).toBe("snoozed");

  expect(store.unsnooze("P2", later)).toEqual({});
  expect(groupOf(store.read(later), later, "P2")).toBe("needsYou");
  box.set(SNOOZE_KEY, "{not json");
  expect(store.read(later)).toEqual({});
});

test('Quote quotes a thread as Re: "title" (@terminal|thread): and merges into a draft once', () => {
  const q1 = quoteTextFor({ thread: "WEB-DIST", title: "确认构建产物入库方式", terminal: "t7" });
  const q2 = quoteTextFor({ thread: "WEB-HIST", title: "前十明星候选页", terminal: null });
  expect([q1, q2]).toEqual(['Re: "确认构建产物入库方式" (@t7): ', 'Re: "前十明星候选页" (WEB-HIST): ']);
  expect(mergeQuoteTextKeepTail("", q1)).toBe(q1);
  expect(mergeQuoteTextKeepTail(q1, q1)).toBe(q1);
  expect(mergeQuoteTextKeepTail("先看这个", q2)).toBe("先看这个\n" + q2);
});

const liveRows = async (file, status) => {
  const [s, t] = await Promise.all([state(file), terminalsView(file, { env: {}, hcData: { list: [{ address: "t9", state: "live", status }], sig: status } })]);
  return withLive(s.threads, t.live);
};

test("terminalsView() carries hc terminal status, so the Web Threads tab files an idle terminal with handed-in evidence under Unverified", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "serve-idle-")), "loomr.db");
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t0" };
  await run(["post", "--repo", "r", "--title", "Ship", "--thread", "S"], { env });
  await run(["dispatch", "S", "--worker", "w", "--terminal", "t9", "--accept", "x"], { env, exec: async () => ({ code: 0, stdout: "{}", stderr: "" }) });
  await run(["reply", "S", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234", "done"], { env: { ...env, FEED_AUTHOR: "w", FEED_TERMINAL: "t9" } });
  const at = async (status) => {
    const threads = await liveRows(file, status), t = threads.find((x) => x.thread === "S");
    return { t, group: Object.entries(deliverableGroups(threads, {}, { now: Date.now() })).find(([, v]) => Array.isArray(v) && v.some((c) => c.thread.thread === "S"))?.[0] };
  };
  const idle = await at("idle");
  expect(idle.t).toMatchObject({ status: "LIVE:t9", terminal_status: "idle" });
  expect(idle.group).toBe("unverified");
  expect((await at("working")).group).toBe("live");
});

test("terminalsView() carries hc terminal_status blocked: the thread leaves Live for Unverified and badges a loud Blocked; the built page folds non-Live rows", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "serve-tblocked-")), "loomr.db");
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t0" };
  await run(["post", "--repo", "r", "--title", "Stuck on trust prompt", "--thread", "K"], { env });
  await run(["dispatch", "K", "--worker", "w", "--terminal", "t9", "--accept", "x"], { env, exec: async () => ({ code: 0, stdout: "{}", stderr: "" }) });
  await run(["reply", "K", "--kind", "progress", "editing"], { env: { ...env, FEED_AUTHOR: "w", FEED_TERMINAL: "t9" } });
  const at = async (status) => {
    const threads = await liveRows(file, status), t = threads.find((x) => x.thread === "K"), g = deliverableGroups(threads, {}, { now: Date.now() });
    return { t, card: [...g.live, ...g.unverified].find((c) => c.thread.thread === "K"), group: g.live.some((c) => c.thread.thread === "K") ? "live" : "unverified" };
  };
  const stuck = await at("blocked");
  expect(stuck.t).toMatchObject({ status: "LIVE:t9", terminal_status: "blocked" });
  expect(stuck.group).toBe("unverified");
  expect(cardStatus(stuck.card, "unverified")).toEqual({ label: "Blocked", tone: "blocked", terminal: true });
  expect(compactRow(stuck.card, "unverified").label).toBe("Blocked");
  const fine = await at("working");
  expect(fine.group).toBe("live");
  expect(cardStatus(fine.card, "live")).toEqual({ label: "Live", tone: "working" });
  expect(isCompactGroup("live")).toBe(false);
  expect(isCompactGroup("unverified")).toBe(true);
  const html = readFileSync(join(import.meta.dir, "../web/dist/index.html"), "utf8");
  for (const s of ["data-compact-row", "data-row-time", "data-terminal-blocked", "Terminal blocked: @"]) expect(html).toContain(s);
});

async function bigFeed() {
  const file = join(mkdtempSync(join(tmpdir(), "serve-big-")), "loomr.db"), events = [];
  let at = Date.parse("2026-11-01T00:00:00.000Z");
  const base = { parent_thread: null, needs: [], author: "orch", role: "orchestrator", terminal: "t1", blocked_kind: null, idempotency_key: null, title: null, body: null, body_ref: null, evidence: null, assignee: null, successor: null, options: null };
  const add = (e) => { const n = events.length; events.push({ id: "em" + String(n).padStart(6, "0"), ts: new Date((at += 60_000)).toISOString(), ...base, ...e }); };
  for (let i = 0; i < 320; i++) {
    const active = i >= 310, repo = i % 3 ? "alpha" : "beta", thread = "tmx" + String(i).padStart(4, "0"), terminal = "t" + (100 + i), head = (0x1000000 + i).toString(16), worker = { thread, repo, role: "worker", author: "claude:" + thread, terminal };
    add({ thread, repo, kind: "intent", title: "fix(module-" + i + "): keep the list stable while a page of it loads", body: "Goal and acceptance of " + thread + ". " + "Why it matters, in a few sentences. ".repeat(20) });
    add({ thread, repo, kind: "dispatch", body: "The tests pass. " + "One more criterion. ".repeat(10), assignee: { worker: "claude:" + thread, terminal, runtime: "hc" } });
    for (let k = 0; k < 4; k++) add({ ...worker, kind: "progress", body: (i === 7 && k === 1 ? "The needle-in-old-history cause is found. " : "") + "Step " + k + " of " + thread + ": read the code, changed the fold, ran the tests. ".repeat(8) });
    add({ ...worker, kind: "evidence", body: "Done: " + "the list keeps its rows, checked at three widths. ".repeat(8), evidence: { cmd: "bun test tests/module-" + i + ".test.js", exit: 0, head, summary: "All green, 0 fail" } });
    if (active) add({ ...worker, kind: "progress", body: "Still at it. " + "Looking at the next case. ".repeat(10) });
    else add({ thread: null, repo, kind: "verify", role: "system", evidence: { cmd: "./scripts/harness.sh check", exit: 0, head, summary: "ok" } });
  }
  seed(file, events);
  return { file, events };
}

test("memory budget with 320 threads and 2,560 events: a 25 KB state, a 4 KB terminals lane that alone moves with a terminal, no minute in an ETag, history on demand", async () => {
  const { file, events } = await bigFeed();
  expect(events).toHaveLength(2560);
  const hc = { status: "working", turn: 1 }, terms = () => Array.from({ length: 10 }, (_, i) => ({ address: "t" + (410 + i), name: "w" + i, agent: "claude-code", state: "live", status: i ? "working" : hc.status, parent: "t1", cwd: "/w/alpha-tmx0" + (310 + i), where: "alpha / " + i, turn: hc.turn }));
  const server = serve({ port: 0, env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: async (cmd) => ({ code: 0, stdout: cmd[1] === "ls" ? JSON.stringify({ terminals: terms() }) : "", stderr: "" }), chat: { watch() {}, close: async () => {} } });
  servers.push(server);
  const get = async (path, etag) => {
    const r = await fetch("http://127.0.0.1:" + server.port + path, { headers: etag ? { "if-none-match": etag } : {} }), text = await r.text();
    return { status: r.status, etag: r.headers.get("etag"), bytes: Buffer.byteLength(text), body: text ? JSON.parse(text) : null };
  };
  const [s0, t0] = [await get("/api/state"), await get("/api/terminals")];

  expect(s0.bytes).toBeLessThanOrEqual(25_000);
  expect([s0.body.threads.length, s0.body.threads.filter((t) => t.verified).length, s0.body.verified_total]).toEqual([30, 20, 310]);
  expect(s0.body.threads.filter((t) => t.verified).map((t) => t.thread)).toEqual(Array.from({ length: 20 }, (_, i) => "tmx0" + (309 - i)));
  expect("events" in s0.body).toBe(false);
  for (const t of s0.body.threads) expect(t.latest.summary.length).toBeLessThanOrEqual(240);

  expect(t0.bytes).toBeLessThanOrEqual(4096);
  hc.status = "idle"; hc.turn = 2;
  try {
    setSystemTime(new Date(Date.now() + 2000));
    const t1 = await get("/api/terminals", t0.etag);
    expect([t1.status, t1.body.live.t410]).toEqual([200, "idle"]);
    expect(t1.bytes).toBeLessThanOrEqual(4096);
    expect((await get("/api/state", s0.etag)).status).toBe(304);

    for (const ms of [60_000, 3600_000]) {
      setSystemTime(new Date(Date.now() + ms));
      expect([(await get("/api/state", s0.etag)).status, (await get("/api/terminals", t1.etag)).status]).toEqual([304, 304]);
    }
  } finally { setSystemTime(); }

  const own = events.filter((e) => e.thread === "tmx0007");
  expect((await get("/api/thread/tmx0007")).body).toMatchObject({ ok: true, thread: { thread: "tmx0007", event_count: 7 }, events: own });
  const seen = [];
  for (let offset = 0; ; offset += 100) {
    const { body } = await get("/api/threads?group=verified&limit=100&offset=" + offset);
    expect(body.total).toBe(310);
    if (!body.threads.length) break;
    seen.push(...body.threads.map((t) => t.thread));
  }
  expect(seen).toEqual(Array.from({ length: 310 }, (_, i) => "tmx" + String(309 - i).padStart(4, "0")));
  const beta = (await get("/api/threads?group=verified&repo=beta&limit=5&offset=5")).body;
  expect([beta.total, beta.threads.map((t) => t.thread)]).toEqual([104, [294, 291, 288, 285, 282].map((i) => "tmx0" + i)]);
  expect((await get("/api/state")).body.repos.find((r) => r.repo === "beta").verified).toBe(104);
  const found = (await get("/api/threads?group=verified&q=" + encodeURIComponent("NEEDLE-in-old-history cause"))).body;
  expect([found.total, found.threads[0].thread, found.threads[0].hit.id]).toEqual([1, "tmx0007", own[3].id]);
  expect((await get("/api/threads?q=tmx0315")).body.threads.map((t) => t.thread)).toEqual(["tmx0315"]);
  expect((await get("/api/threads?group=verified&q=tmx0315")).body.total).toBe(0);
  expect((await get("/api/threads?ids=tmx0003,nope,tmx0312")).body.threads.map((t) => t.thread)).toEqual(["tmx0003", "tmx0312"]);
  for (const bad of ["group=old", "limit=0", "limit=x", "offset=-1"]) expect((await get("/api/threads?" + bad)).status).toBe(400);
}, 20_000);

function configRig(initial, { env = {}, exec = async () => ({ code: 0, stdout: "{}", stderr: "" }) } = {}) {
  const home = mkdtempSync(join(tmpdir(), "serve-config-")), bin = join(home, "bin"), path = join(home, "config.json");
  mkdirSync(bin);
  for (const c of ["claude", "agy"]) { writeFileSync(join(bin, c), "#!/bin/sh\n"); chmodSync(join(bin, c), 0o755); }
  if (initial !== undefined) writeFileSync(path, JSON.stringify(initial));
  const h = handler({ env: { FEED_FILE: join(home, "loomr.db"), LOOMR_CONFIG: path, PATH: bin, HOME: home, ...env }, exec, chat: { watch: () => {}, close: async () => {} } });
  const call = async (method, body, headers = {}, url = "/api/config") => {
    const r = await h(new Request("http://127.0.0.1:4200" + url, { method, headers: { host: "127.0.0.1:4200", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return [r.status, await r.json()];
  };
  return { home, path, get: () => call("GET"), post: (body, headers) => call("POST", body, headers), models: (query = "") => call("GET", undefined, {}, "/api/models" + query), saved: () => JSON.parse(readFileSync(path, "utf8")) };
}
const NO_DECISION = { provider: null, model: null, base_url: null, api_format: null, api_key_env: null, light_model: null, heavy_model: null,
  status: { active: false, provider: null, from: null, keyEnv: null, keySet: false, model: null, base_url: null, api_format: null, reason: expect.stringContaining("no decision model") } };

test("GET /api/config: the file's lead and worker, auto as it runs (defaults where unset), the CLIs on PATH and the defaults", async () => {
  const empty = configRig();
  const [code, view] = await empty.get();
  expect(code).toBe(200);
  expect(view).toEqual({ ok: true, path: empty.path, agents: ["agy", "claude", "codex", "pi"], installed: ["agy", "claude"], efforts: EFFORT_LEVELS, lead: { agent: null, model: null, effort: null }, worker: { agent: null, model: null, effort: null }, workers: [],
    auto: AUTO_DEFAULTS, autoProblem: null, defaults: AUTO_DEFAULTS, decision: NO_DECISION, decisionProviders: DECISION_PROVIDERS, apiFormats: API_FORMATS });
  expect(view.decisionProviders.map((p) => p.name)).toEqual(["gemini-decision-2", "jev", "jev-omni", "custom"]);
  const set = configRig({ lead: { agent: "agy", effort: "xhigh" }, worker: { agent: "claude", model: "opus" }, auto: { wip: 3, l0: ["claude:sonnet:max"], l1: ["claude:opus", { agent: "agy", effort: "none" }, "agy::low"] } });
  const [, v] = await set.get();
  expect([v.lead, v.worker, v.auto]).toEqual([{ agent: "agy", model: null, effort: "xhigh" }, { agent: "claude", model: "opus", effort: null },
    { wip: 3, l0: [{ agent: "claude", model: "sonnet", effort: "max" }], l1: [{ agent: "claude", model: "opus", effort: null }, { agent: "agy", model: null, effort: "none" }, { agent: "agy", model: null, effort: "low" }] }]);
  const keyed = configRig({ decision: { provider: "custom", base_url: "http://box:8000/v1", model: "m1", api_format: "openai-chat", api_key: "sk-inline-secret", light_model: "sonnet", heavy_model: "opus" } });
  const [, k] = await keyed.get();
  expect(k.decision).toEqual({ provider: "custom", model: "m1", base_url: "http://box:8000/v1", api_format: "openai-chat", api_key_env: null, light_model: "sonnet", heavy_model: "opus",
    status: { active: true, provider: "custom", from: keyed.path, keyEnv: "LOOMR_DECISION_API_KEY", keySet: true, model: "m1", base_url: "http://box:8000/v1", api_format: "openai-chat", reason: null } });
  expect(JSON.stringify(k)).not.toContain("sk-inline-secret");
  const [, missing] = await configRig({ decision: { provider: "gemini-decision-2" } }).get();
  expect(missing.decision.status).toMatchObject({ active: false, provider: "gemini-decision-2", keyEnv: "GEMINI_API_KEY", keySet: false, model: "gemini-decision-2", reason: "GEMINI_API_KEY is not set" });
  const [, on] = await configRig({ decision: { provider: "gemini-decision-2" } }, { env: { GEMINI_API_KEY: "g-secret-key" } }).get();
  expect([on.decision.status.active, on.decision.status.keySet, JSON.stringify(on).includes("g-secret-key")]).toEqual([true, true, false]);
  const [, broken] = await configRig({ auto: { wip: 0 } }).get();
  expect([broken.auto, broken.autoProblem]).toEqual([AUTO_DEFAULTS, expect.stringContaining("auto.wip must be a positive integer")]);
  const notJson = configRig();
  writeFileSync(notJson.path, "{");
  const [badCode, bad] = await notJson.get();
  expect([badCode, bad.ok, bad.error]).toEqual([500, false, expect.stringContaining("is not valid JSON")]);
});

test("POST /api/config saves lead, worker and auto, keeps every other key (decision), and reads back the same", async () => {
  const c = configRig({ decision: { provider: "gemini-decision-2", light_model: "flash" }, lead: { agent: "claude", model: "opus", note: "mine" }, auto: { wip: 2, extra: true } });
  const body = { lead: { agent: "agy", model: "" }, worker: { agent: "claude", model: " sonnet " }, auto: { wip: 4, l0: [{ agent: "claude", model: "opus" }], l1: [{ agent: "claude", model: "opus" }, { agent: "agy", model: null }, "codex:gpt-5"] } };
  const [code, out] = await c.post(body);
  expect(code).toBe(200);
  expect(c.saved()).toEqual({ decision: { provider: "gemini-decision-2", light_model: "flash" }, lead: { agent: "agy", note: "mine" }, worker: { agent: "claude", model: "sonnet" },
    auto: { wip: 4, extra: true, l0: ["claude:opus"], l1: ["claude:opus", "agy", "codex:gpt-5"] } });
  const [, back] = await c.get();
  expect(back.decision).toMatchObject({ provider: "gemini-decision-2", light_model: "flash" });
  expect(out).toEqual(back);
  expect([back.lead, back.worker, back.auto.wip, back.auto.l1.map((x) => x.agent)]).toEqual([{ agent: "agy", model: null, effort: null }, { agent: "claude", model: "sonnet", effort: null }, 4, ["claude", "agy", "codex"]]);
  await c.post({ lead: { agent: null, model: null } });
  expect(c.saved().lead).toEqual({ note: "mine" });
  expect(c.saved().worker).toEqual({ agent: "claude", model: "sonnet" });
  const fresh = configRig();
  await fresh.post({ worker: { agent: "", model: "" } });
  expect(fresh.saved()).toEqual({});
  expect(readdirSync(dirname(c.path)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

test("POST /api/config refuses a mismatched model, an unknown agent, wip < 1, an empty or bad portfolio, with a 400 and the file untouched", async () => {
  const start = { decision: { provider: "off" }, worker: { agent: "claude", model: "opus" } };
  const c = configRig(start);
  const cases = [
    [{ lead: { agent: "claude", model: "gpt-5" } }, 'lead: model "gpt-5" belongs to codex, not claude'],
    [{ worker: { agent: "agy", model: "opus" } }, 'worker: model "opus" belongs to claude, not agy'],
    [{ worker: { agent: "cursor", model: "x" } }, "worker.agent must be agy|claude|codex|pi"],
    [{ worker: { agent: "claude", model: "" } }, "worker: claude workers need a model"],
    [{ lead: "claude" }, "lead must be an object"],
    [{ auto: { wip: 0, l0: ["claude:opus"], l1: ["agy"] } }, "auto.wip must be a positive integer"],
    [{ auto: { wip: 1.5 } }, "auto.wip must be a positive integer"],
    [{ auto: { wip: 2, l0: [], l1: ["agy"] } }, "auto.l0 must be a non-empty array"],
    [{ auto: { wip: 2, l0: ["claude:opus"], l1: [{ agent: "claude", model: null }] } }, "auto.l1: claude needs a model"],
    [{ auto: { wip: 2, l0: [{ agent: "agy", model: "opus" }], l1: ["agy"] } }, 'auto.l0: model "opus" belongs to claude, not agy'],
    [{ auto: { wip: 2, l0: ["vim"], l1: ["agy"] } }, "auto.l0: the agent must be agy|claude|codex|pi"],
    [{ lead: { agent: "claude", effort: "xhigh" } }, 'lead.effort "xhigh" is not a level of claude: pick low|medium|high|max'],
    [{ worker: { agent: "", model: "", effort: "high" } }, "worker.effort needs an agent"],
    [{ auto: { wip: 2, l0: ["claude::high"], l1: ["agy"] } }, "auto.l0: claude needs a model"],
    [{ auto: { wip: 2, l0: ["agy::max"], l1: ["codex::none"] } }, 'auto.l1: effort "none" is not a level of codex'],
    [{ auto: { wip: 2, l0: [{ agent: "pi", effort: "huge" }], l1: ["agy"] } }, 'auto.l0: effort "huge" is not a level of pi'],
    [{ decision: { provider: "openai" } }, "decision.provider must be off|gemini-decision-2|jev|jev-omni|custom"],
    [{ decision: { provider: "custom", api_format: "grpc" } }, "decision.api_format must be decisions|systemone|openai-chat"],
    [{ decision: { provider: "jev", api_format: "decisions" } }, "decision.api_format: jev speaks systemone only"],
    [{ decision: { provider: "custom", base_url: "ftp://box" } }, "decision.base_url must be an http(s) URL"],
    [{ decision: { provider: "custom", api_key_env: "MY KEY" } }, "decision.api_key_env must be an environment variable name"],
    [{ decision: { provider: "gemini-decision-2", api_key_env: "MY_KEY" } }, "decision.api_key_env is for custom; gemini-decision-2 reads GEMINI_API_KEY"],
    [{ decision: { provider: "custom", api_key: "sk-1" } }, "decision takes provider, model, base_url, api_format, api_key_env, light_model, heavy_model, not api_key"],
    [{ decision: { provider: "custom", model: 5 } }, "decision.model must be a string"],
    [{ decision: "gemini" }, "decision must be an object"],
    [{ prefs: {} }, "settings take lead, worker, workers, auto, decision, bots, not prefs"],
    [null, "settings must be an object"],
  ];
  for (const [body, error] of cases) {
    const [code, out] = await c.post(body);
    expect([JSON.stringify(body), code, out.ok, out.error]).toEqual([JSON.stringify(body), 400, false, expect.stringContaining(error)]);
  }
  expect(c.saved()).toEqual(start);
  expect((await c.post({ lead: { agent: "agy" } }, { origin: "http://evil.example" }))[0]).toBe(403);
  expect((await c.post({ lead: { agent: "agy" } }, { "content-type": "text/plain" }))[0]).toBe(415);
  expect(c.saved()).toEqual(start);
});

test("POST /api/config saves each role's effort and every shorthand of an auto entry, and reads them back", async () => {
  const c = configRig({ lead: { agent: "claude", model: "opus", effort: "high" } });
  const [code, out] = await c.post({ lead: { agent: "codex", model: "gpt-5", effort: "xhigh" }, worker: { agent: "pi", model: "ollama/qwen3:8b", effort: "minimal" },
    auto: { wip: 2, l0: [{ agent: "claude", model: "opus", effort: "max" }], l1: ["agy::high", "pi:ollama/qwen3:8b", "pi:ollama/qwen3:8b:off", { agent: "codex", model: null, effort: "low" }] } });
  expect(code).toBe(200);
  expect(c.saved()).toEqual({ lead: { agent: "codex", model: "gpt-5", effort: "xhigh" }, worker: { agent: "pi", model: "ollama/qwen3:8b", effort: "minimal" },
    auto: { wip: 2, l0: ["claude:opus:max"], l1: ["agy::high", "pi:ollama/qwen3:8b", "pi:ollama/qwen3:8b:off", "codex::low"] } });
  expect([out.lead, out.worker]).toEqual([{ agent: "codex", model: "gpt-5", effort: "xhigh" }, { agent: "pi", model: "ollama/qwen3:8b", effort: "minimal" }]);
  expect(out.auto.l1).toEqual([{ agent: "agy", model: null, effort: "high" }, { agent: "pi", model: "ollama/qwen3:8b", effort: null }, { agent: "pi", model: "ollama/qwen3:8b", effort: "off" }, { agent: "codex", model: null, effort: "low" }]);
  await c.post({ lead: { agent: "codex", model: "gpt-5", effort: "" } });
  expect(c.saved().lead).toEqual({ agent: "codex", model: "gpt-5" });
});

test("GET and POST /api/config carry the named worker profiles whole: saved in order, read back the same, every other key kept, a bad one refused with the file untouched", async () => {
  const c = configRig({ lead: { agent: "agy" }, worker: { agent: "claude", model: "opus" }, note: "mine" });
  const [, empty] = await c.get();
  expect(empty.workers).toEqual([]);
  const workers = [{ name: "docs", agent: "claude", model: " sonnet ", effort: "low", when: "docs & small fixes" }, { name: "deep", agent: "codex", model: "gpt-5", effort: "xhigh", when: "" }, { name: "scout", agent: "agy", model: null, effort: null, when: null }];
  const [code, out] = await c.post({ workers });
  expect(code).toBe(200);
  expect(c.saved()).toEqual({ lead: { agent: "agy" }, worker: { agent: "claude", model: "opus" }, note: "mine",
    workers: [{ name: "docs", agent: "claude", model: "sonnet", effort: "low", when: "docs & small fixes" }, { name: "deep", agent: "codex", model: "gpt-5", effort: "xhigh" }, { name: "scout", agent: "agy" }] });
  const read = [{ name: "docs", agent: "claude", model: "sonnet", effort: "low", when: "docs & small fixes" }, { name: "deep", agent: "codex", model: "gpt-5", effort: "xhigh", when: null }, { name: "scout", agent: "agy", model: null, effort: null, when: null }];
  expect(out.workers).toEqual(read);
  const [, back] = await c.get();
  expect([back.workers, back.lead, back.worker]).toEqual([read, { agent: "agy", model: null, effort: null }, { agent: "claude", model: "opus", effort: null }]);
  await c.post({ lead: { agent: "claude", model: "opus" } });
  expect(c.saved().workers).toHaveLength(3);
  const before = c.saved();
  for (const [body, error] of [[[{ name: "a", agent: "claude", model: "opus" }, { name: "A", agent: "agy" }], "workers.A: the name is taken twice"],
    [[{ name: "docs", agent: "claude" }], "workers.docs.model: claude needs a model"], [[{ name: "x", agent: "codex", model: "opus" }], 'workers.x: model "opus" belongs to claude, not codex'],
    [[{ name: "bad name!", agent: "agy" }], "workers[0].name must be 1-32"], [{ name: "x" }, "workers must be an array"]]) {
    const [refused, why] = await c.post({ workers: body });
    expect([refused, why.error]).toEqual([400, expect.stringContaining(error)]);
  }
  expect(c.saved()).toEqual(before);
  await c.post({ workers: [] });
  expect("workers" in c.saved()).toBe(false);
});

test("POST /api/config saves the decision model whole, keeps a key the file holds, and reports what it comes to", async () => {
  const c = configRig({ decision: { provider: "custom", api_key: "sk-kept", note: "mine" }, lead: { agent: "agy" } });
  const body = { provider: "custom", model: " qwen-dec ", base_url: "http://box:8000/v1/", api_format: "openai-chat", api_key_env: "BOX_KEY", light_model: "sonnet", heavy_model: "opus" };
  const [code, out] = await c.post({ decision: body });
  expect(code).toBe(200);
  expect(c.saved()).toEqual({ lead: { agent: "agy" }, decision: { provider: "custom", api_key: "sk-kept", note: "mine", model: "qwen-dec", base_url: "http://box:8000/v1", api_format: "openai-chat", api_key_env: "BOX_KEY", light_model: "sonnet", heavy_model: "opus" } });
  expect(out.decision).toMatchObject({ provider: "custom", model: "qwen-dec", base_url: "http://box:8000/v1", api_format: "openai-chat", api_key_env: "BOX_KEY", status: { active: true, keyEnv: "BOX_KEY", keySet: true } });
  expect(JSON.stringify(out)).not.toContain("sk-kept");
  await c.post({ decision: { provider: "off", model: "", base_url: null, api_format: "", api_key_env: "", light_model: "", heavy_model: "" } });
  expect(c.saved().decision).toEqual({ provider: "off", api_key: "sk-kept", note: "mine" });
  const [refused, why] = await c.post({ decision: { provider: "jev" } });
  expect([refused, why.error]).toEqual([400, expect.stringContaining("decision.api_key in the config file is for custom; jev reads JEV_API_KEY")]);
  expect(c.saved().decision.provider).toBe("off");
  const g = configRig();
  const [, gv] = await g.post({ decision: { provider: "gemini-decision-2", light_model: "flash", heavy_model: "pro" } });
  expect(g.saved()).toEqual({ decision: { provider: "gemini-decision-2", light_model: "flash", heavy_model: "pro" } });
  expect(gv.decision.status).toMatchObject({ active: false, keyEnv: "GEMINI_API_KEY", keySet: false, model: "gemini-decision-2", base_url: "https://generativelanguage.googleapis.com", reason: "GEMINI_API_KEY is not set" });
  await g.post({ decision: { provider: "" } });
  expect(g.saved()).toEqual({});
});

test("GET /api/models: each CLI's live models, cached for a minute, asked again on ?refresh=1; never an error", async () => {
  let agyList = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n";
  const asked = [];
  const exec = async (argv) => { asked.push(argv.join(" ")); return argv[0] === "agy" && argv[1] === "models" ? { code: 0, stdout: agyList, stderr: "" } : { code: 0, stdout: "{}", stderr: "" }; };
  const c = configRig(undefined, { exec });
  mkdirSync(join(c.home, ".codex"));
  writeFileSync(join(c.home, ".codex/models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-hidden", visibility: "hide", priority: 0 }, { slug: "gpt-6-luna", visibility: "list", priority: 2 }, { slug: "gpt-5.6-luna", visibility: "list", priority: 1 }] }));
  const [code, first] = await c.models();
  expect(code).toBe(200);
  expect(first).toEqual({ ok: true, models: { claude: ["opus", "sonnet", "haiku"], agy: ["gemini-4-neon-high", "claude-opus-5-5-low"], codex: ["gpt-5.6-luna", "gpt-6-luna"], pi: [] },
    sources: { claude: "claude aliases", agy: "agy models", codex: join(c.home, ".codex/models_cache.json"), pi: "pi is not on PATH" }, efforts: EFFORT_LEVELS, fetchedAt: expect.any(String) });
  expect(asked).toEqual(["agy models"]);
  agyList = "gemini-5-pro\tGemini 5 Pro\n";
  const [, cached] = await c.models();
  expect([cached.models.agy, cached.fetchedAt, asked.length]).toEqual([["gemini-4-neon-high", "claude-opus-5-5-low"], first.fetchedAt, 1]);
  const [, fresh] = await c.models("?refresh=1");
  expect([fresh.models.agy, asked.length]).toEqual([["gemini-5-pro"], 2]);
  const broken = configRig(undefined, { exec: async () => { throw new Error("boom"); } });
  const [okCode, b] = await broken.models();
  expect([okCode, b.ok, b.models.agy, b.sources.agy, b.models.codex, b.sources.codex]).toEqual([200, true, [], "agy models failed: boom", CODEX_FALLBACK, expect.stringContaining("fallback: no ")]);
});


test("POST /api/reply with the question's version: a match approves it, a stale event id or head is a 409 that sends and writes nothing", async () => {
  const { base, file, hc, post } = await setup();
  const row = (await (await fetch(base + "/api/state")).json()).threads.find((t) => t.thread === "B1");
  const ask = (await readEvents(file)).findLast((e) => e.thread === "B1" && e.kind === "blocked");
  expect(row.blocked_event_id).toBe(ask.id);
  const before = (await readEvents(file)).length;
  hc.calls.length = 0;
  for (const pin of [{ expected_event_id: "eolder" }, { expected_event_id: ask.id, expected_head: "abcdef1" }]) {
    const r = await post({ thread: "B1", text: "A", ...pin });
    expect(r.status).toBe(409);
    const j = await r.json();
    expect(j).toMatchObject({ ok: false, stale: true });
    expect(j.error).toStartWith("approval stale: B1 ");
  }
  expect((await post({ thread: "B1", text: "A", expected_event_id: 7 })).status).toBe(400);
  expect(hc.calls.some((c) => c[1] === "send")).toBe(false);
  expect((await readEvents(file)).length).toBe(before);

  const r = await post({ thread: "B1", text: "A", approve: true, expected_event_id: ask.id });
  expect(r.status).toBe(200);
  expect((await readEvents(file)).at(-1)).toMatchObject({ kind: "reply", role: "human", body: "A", approval_of: ask.id });
  expect(foldThreads(await readEvents(file)).find((t) => t.thread === "B1").approval).toMatchObject({ event_id: ask.id, head: null });
  const late = await post({ thread: "B1", text: "B", expected_event_id: ask.id });
  expect(late.status).toBe(409);
  expect((await late.json()).error).toBe("approval stale: B1 asks nothing now, not " + ask.id);
});

test("POST /api/reply: the row carries a pinned head, and an answer naming it approves that head", async () => {
  const { base, file, post } = await setup();
  const env = { FEED_FILE: file, FEED_AUTHOR: "w1", FEED_TERMINAL: "t9" };
  await run(["reply", "B1", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--head", "1234567abc", "new ask"], { env, stdin: () => "" });
  const row = (await (await fetch(base + "/api/state")).json()).threads.find((t) => t.thread === "B1");
  expect(row.blocked_head).toBe("1234567abc");
  const r = await post({ thread: "B1", text: "A", approve: true, expected_event_id: row.blocked_event_id, expected_head: row.blocked_head });
  expect(r.status).toBe(200);
  expect((await readEvents(file)).at(-1)).toMatchObject({ approval_of: row.blocked_event_id, approved_head: "1234567abc" });
});

test("GET /api/state: a card raised after the verify is counted, and served with the open rows rather than the verified window", async () => {
  const { base, file, hc } = await setup();
  const w = { FEED_FILE: file, HERDR_CORE_TERMINAL_ID: "t9", PWD: "/w/alpha" };
  const loomr = async (...args) => expect((await run(args, { env: w, ...stand(args, hc.exec), stdin: () => "" })).code).toBe(0);
  await loomr("reply", "B1", "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", "1234567abc", "delivered");
  await loomr("verify", "--thread", "B1", "--", "true");
  await Bun.sleep(5);
  await loomr("reply", "B1", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "Ship", "--option", "Hold", "--recommend", "Ship", "merge it?");  const s = await (await fetch(base + "/api/state")).json();
  expect(s.repos.find((x) => x.repo === "alpha").blocked).toBe(1);
  expect(deliverableGroups(s.threads, new Map(), { now: Date.now() }).needsYou.map((c) => c.thread.thread)).toEqual(["B1"]);
  const page = await (await fetch(base + "/api/threads?group=active")).json();
  expect(page.threads.map((t) => t.thread)).toContain("B1");
});

test("POST /api/reply {dismiss: true}: a human decision closes the awaiting_approval card, approves nothing, and wakes nobody", async () => {
  const { base, file, hc, post } = await setup();
  const ask = (await readEvents(file)).findLast((e) => e.thread === "B1" && e.kind === "blocked");
  for (const [body, why] of [[{ thread: "B1", dismiss: "yes" }, "dismiss is true when set"], [{ thread: "B1", dismiss: true, text: "A" }, "dismiss takes no text"], [{ dismiss: true }, null]]) {
    const r = await post(body);
    expect(r.status).toBe(400);
    if (why) expect((await r.json()).error).toBe(why);
  }
  const before = (await readEvents(file)).length;
  hc.calls.length = 0;
  const stale = await post({ thread: "B1", dismiss: true, expected_event_id: "eolder" });
  expect([stale.status, (await stale.json()).stale]).toEqual([409, true]);
  expect((await readEvents(file)).length).toBe(before);

  const r = await post({ thread: "B1", dismiss: true, expected_event_id: ask.id });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, thread: "B1", dismissed: true, sent: null });
  const last = (await readEvents(file)).at(-1);
  expect(last).toMatchObject({ thread: "B1", kind: "decision", role: "human", body: DISMISS_TEXT });
  expect(last.approval_of ?? null).toBeNull();
  const b1 = foldThreads(await readEvents(file)).find((t) => t.thread === "B1");
  expect([b1.approval, b1.blocked_kind, b1.status.startsWith("BLOCKED")]).toEqual([null, null, false]);
  await Bun.sleep(50);
  expect(hc.calls.filter((c) => c[1] === "send")).toEqual([]);
  const s = await (await fetch(base + "/api/state")).json();
  expect(s.repos.find((x) => x.repo === "alpha").blocked).toBe(0);
  const again = await post({ thread: "B1", dismiss: true });
  expect(again.status).toBe(409);
  expect((await again.json()).error).toBe("dismiss: B1 asks nothing now");
  expect((await readEvents(file)).length).toBe(before + 1);
});

test("GET /api/state: a verify after an earlier awaiting_approval unblocks the thread cleanly in ledger, SQLite, and Web UI while preserving approval_asked", async () => {
  const { base, file, hc, post } = await setup();
  const w = { FEED_FILE: file, FEED_AUTHOR: "w1", FEED_TERMINAL: "t9", LOOM_NO_NOTIFY: "1" };
  await run(["reply", "B1", "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", "abc1234def5678", "done"], { env: w, exec: hc.exec, stdin: () => "" });
  const verify = ["verify", "--thread", "B1", "--", "true"];
  await run(verify, { env: w, ...stand(verify, hc.exec), stdin: () => "" });
  const b1 = foldThreads(await readEvents(file)).find((t) => t.thread === "B1");
  expect(b1).toMatchObject({ status: "VERIFIED:abc1234", verified: true, blocked_kind: null, approval: null, approval_asked: true });
  const s = await (await fetch(base + "/api/state")).json();
  expect(s.repos.find((x) => x.repo === "alpha")).toMatchObject({ blocked: 0, verified: 2 });
  expect(deliverableGroups(s.threads, new Map(), { now: Date.now() }).needsYou).toEqual([]);
  expect(s.threads.find((t) => t.thread === "B1")).toMatchObject({ status: "VERIFIED:abc1234", verified: true });
  expect(s.threads.find((t) => t.thread === "B1").blocked_kind).toBeUndefined();
  hc.calls.length = 0;
  expect((await post({ thread: "B1", dismiss: true })).status).toBe(409);
  expect(hc.calls.filter((c) => c[1] === "send")).toEqual([]);
});

function handoffRig({ terminals = [], sendFails = false, chat = { watch: () => {}, close: async () => {} } } = {}) {
  const home = mkdtempSync(join(tmpdir(), "serve-handoff-")), file = join(home, "loomr.db"), path = join(home, "config.json"), sends = [];
  const exec = async (cmd) => {
    if (cmd[0] === "hc" && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals }), stderr: "" };
    if (cmd[0] === "hc" && cmd[1] === "send") { if (sendFails) return { code: 1, stdout: "", stderr: "herdr-core is not running" }; sends.push([cmd[2], cmd[3]]); }
    return { code: 0, stdout: "", stderr: "" };
  };
  const h = handler({ env: { FEED_FILE: file, LOOMR_CONFIG: path, HOME: home, PATH: "" }, exec, chat });
  const call = async (body, { method = "POST", headers = {} } = {}) => {
    const r = await h(new Request("http://127.0.0.1:4200/api/config/handoff", { method, headers: { host: "127.0.0.1:4200", "content-type": "application/json", ...headers }, body: method === "POST" ? JSON.stringify(body) : undefined }));
    return [r.status, await r.json()];
  };
  return { file, path, sends, call };
}
const liveAgent = (address, cwd, agent = "claude") => ({ address, state: "live", agent, cwd });

test("POST /api/config/handoff delivers <loomr> CONFIG: to the live Lead it finds now: the named terminal, else the repo's Lead, else any guarded Lead", async () => {
  const r = handoffRig({ terminals: [liveAgent("t5", "/w/alpha"), liveAgent("t6", "/w/alpha"), liveAgent("t7", "/w/gamma", "agy"), liveAgent("t8", "/w/alpha", "zsh")] });
  setRole(r.file, "S-guard", true, { terminal: "t7", agent: "agy", repo: "gamma" });
  const text = configHandoffText(r.path);
  expect(text.split("\n")[0]).toStartWith("<loomr> CONFIG:");
  for (const s of ["loomr config --schema", "pi --list-models", "propose a concrete config", "loomr config apply", "never edit the file by hand",
    "verify end to end", "loomr lead --print-cmd", "named worker profile", "decision model status", "Config file: " + r.path]) expect(text).toContain(s);
  const cases = [
    [{ repo: "alpha" }, { terminal: "t5", repo: "alpha", mode: "repo_lead" }],
    [{ repo: "alpha", terminal: "t6" }, { terminal: "t6", repo: "alpha", mode: "terminal" }],
    [{ repo: "alpha", terminal: "hc:t6" }, { terminal: "t6", repo: "alpha", mode: "terminal" }],
    [{ repo: "alpha", terminal: "t9" }, { terminal: "t5", repo: "alpha", mode: "repo_lead" }],
    [{ repo: "beta" }, { terminal: "t7", repo: "gamma", mode: "any_lead" }],
    [{}, { terminal: "t7", repo: "gamma", mode: "any_lead" }],
  ];
  for (const [body, delivered] of cases) {
    const before = r.sends.length;
    expect([body, ...(await r.call(body))]).toEqual([body, 200, { ok: true, delivered, path: r.path }]);
    expect(r.sends.slice(before)).toEqual([[delivered.terminal, text]]);
  }
  for (const [body, opts, status] of [[{ repo: "../x" }, {}, 400], [{ terminal: 5 }, {}, 400], [{ terminal: "a b" }, {}, 400], [null, { method: "GET" }, 405],
    [{}, { headers: { origin: "http://evil.example" } }, 403], [{}, { headers: { "content-type": "text/plain" } }, 415]]) expect([body, (await r.call(body, opts))[0]]).toEqual([body, status]);
  expect(r.sends.length).toBe(cases.length);
});

test("POST /api/config/handoff falls back to the repo's web Chat, and with no Lead and no Chat (or a failed send) answers delivered: null with a reason, never a 500", async () => {
  const gone = [{ address: "t3", state: "finished", agent: "claude", cwd: "/w/alpha" }, liveAgent("t4", "/w/alpha", "zsh")];
  const none = handoffRig({ terminals: gone });
  expect(await none.call({ repo: "alpha" })).toEqual([200, { ok: true, delivered: null, path: none.path, reason: "no live Lead, and no web Chat for alpha" }]);
  expect(await none.call({})).toEqual([200, { ok: true, delivered: null, path: none.path, reason: "no live Lead, and no project picked" }]);
  expect(none.sends).toEqual([]);
  const got = [], chatty = handoffRig({ terminals: gone, chat: { watch: () => {}, close: async () => {}, send: async (repo, text) => { got.push([repo, text]); } } });
  expect(await chatty.call({ repo: "alpha" })).toEqual([200, { ok: true, delivered: { terminal: null, repo: "alpha", mode: "chat" }, path: chatty.path }]);
  expect(got).toEqual([["alpha", configHandoffText(chatty.path)]]);
  expect((await chatty.call({}))[1].delivered).toBe(null);
  const broken = handoffRig({ chat: { watch: () => {}, close: async () => {}, send: async () => { throw new Error("claude is not on PATH"); } } });
  expect(await broken.call({ repo: "alpha" })).toEqual([200, { ok: true, delivered: null, path: broken.path, reason: "the web Chat of alpha did not start: claude is not on PATH" }]);
  const down = handoffRig({ terminals: [liveAgent("t5", "/w/alpha")], sendFails: true });
  const [code, body] = await down.call({ repo: "alpha" });
  expect([code, body.ok, body.delivered, body.reason]).toEqual([200, true, null, expect.stringMatching(/^the send to Lead t5 failed: /)]);
});

test("POST /api/reply with one idempotency key logs one event however often it comes, even after the question it answered closed", async () => {
  const { file, hc, post } = await setup();
  const count = async () => (await readEvents(file)).length, before = await count();
  hc.calls.length = 0;
  const body = { thread: "B1", text: "A", idempotency_key: "k-12345678" };
  const first = await post(body);
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ ok: true, thread: "B1", sent: "t9" });
  const again = await post(body);
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ ok: true, thread: "B1", sent: null, duplicate: true });
  expect(await count()).toBe(before + 1);
  expect((await readEvents(file)).at(-1)).toMatchObject({ thread: "B1", kind: "reply", role: "human", body: "A", idempotency_key: "web:B1:k-12345678" });
  expect(hc.calls.filter((c) => c[1] === "send").length).toBe(1);

  const keyed = (k) => ({ "content-type": "application/json", "idempotency-key": k });
  expect(await (await post({ thread: "L1", text: "note" }, keyed("k-12345678"))).json()).toEqual({ ok: true, thread: "L1", sent: null });
  expect(await (await post({ thread: "L1", text: "note" }, keyed("k-12345678"))).json()).toEqual({ ok: true, thread: "L1", sent: null, duplicate: true });
  expect(await count()).toBe(before + 2);

  const twin = { thread: "L1", text: "twice", idempotency_key: "tap-87654321" };
  const both = await Promise.all([post(twin), post(twin)].map(async (r) => (await r).json()));
  expect(both.filter((j) => j.ok).length).toBe(2);
  expect(both.filter((j) => j.duplicate).length).toBe(1);
  expect(await count()).toBe(before + 3);

  await run(["reply", "B1", "--kind", "blocked", "--blocked-kind", "needs_input", "again?"], { env: { FEED_FILE: file, FEED_AUTHOR: "w1", FEED_TERMINAL: "t9" }, exec: hc.exec, stdin: () => "" });
  const dismiss = { thread: "B1", dismiss: true, idempotency_key: "dismiss-0001" };
  expect(await (await post(dismiss)).json()).toEqual({ ok: true, thread: "B1", dismissed: true, sent: null });
  expect(await (await post(dismiss)).json()).toEqual({ ok: true, thread: "B1", dismissed: true, sent: null, duplicate: true });
  expect(await count()).toBe(before + 5);

  for (const [b, h] of [[{ thread: "L1", text: "x", idempotency_key: "short" }], [{ thread: "L1", text: "x", idempotency_key: 7 }], [{ thread: "L1", text: "x", idempotency_key: "k-aaaaaaaa" }, keyed("k-bbbbbbbb")], [{ thread: "L1", text: "x" }, keyed("bad key!")]]) {
    expect((await post(b, h)).status).toBe(400);
  }
  expect(await count()).toBe(before + 5);
});

test("the page's write() keeps one key across its retries: a reply whose answer a weak network lost is logged once", async () => {
  const { write, writeKey } = await import("../web/src/data.js");
  const { base, file } = await setup();
  const before = (await readEvents(file)).length, real = globalThis.fetch, sent = [];
  let calls = 0, drop = true;
  globalThis.fetch = async (path, init) => {
    calls++;
    sent.push(init.headers["idempotency-key"]);
    expect(JSON.parse(init.body).idempotency_key).toBeUndefined();
    const r = await real(base + path, init);
    if (drop) { drop = false; throw new TypeError("The network connection was lost."); }
    return r;
  };
  try {
    expect(await write("/api/reply", { thread: "L1", text: "weak" }, { backoffMs: 1 })).toEqual({ ok: true, thread: "L1", sent: null, duplicate: true });
    expect(calls).toBe(2);
    expect(sent[0]).toBe(sent[1]);
    const events = await readEvents(file);
    expect(events.length).toBe(before + 1);
    expect(events.at(-1)).toMatchObject({ thread: "L1", body: "weak", idempotency_key: "web:L1:" + sent[0] });
    calls = 0;
    await expect(write("/api/reply", { thread: "NOPE", text: "x" }, { backoffMs: 1 })).rejects.toThrow("unknown or retired thread");
    expect(calls).toBe(1);
  } finally { globalThis.fetch = real; }
  const k = writeKey();
  expect(k).toMatch(/^[0-9a-z]{26}$/);
  expect(writeKey()).not.toBe(k);
});

test("GET /api/health returns 200 JSON with ok, version, head, build, observing, errors_5xx, client_errors, last_error, respecting host boundary", async () => {
  const { base, file, hc } = await setup({ buildId: "bld-health", liveHead: "a1".repeat(20) });
  const r0 = await fetch(base + "/api/health");
  expect(r0.status).toBe(200);
  expect(r0.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(r0.headers.get("cache-control")).toBe("no-store");
  expect(await r0.json()).toEqual({
    ok: true,
    version: VERSION,
    head: "a1".repeat(20),
    build: "bld-health",
    observing: 0,
    errors_5xx: 0,
    client_errors: 0,
    last_error: null,
  });
  expect((await fetch(base + "/api/health", { headers: { host: "evil.example:4200" } })).status).toBe(403);

  const env = { FEED_FILE: file, FEED_AUTHOR: "lead", FEED_TERMINAL: "t1", LOOM_NO_NOTIFY: "1" };
  const head = "a1".repeat(20);
  const feed = (args) => run(args, { env, ...stand(args, hc.exec), stdin: () => "" });
  expect((await feed(["post", "--repo", "gamma", "--title", "Observed task", "--thread", "OBS1", "--setpoint", "p95 under 200ms"])).code).toBe(0);
  expect((await feed(["reply", "OBS1", "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", head, "done"])).code).toBe(0);
  expect((await feed(["verify", "--thread", "OBS1", "--", "true"])).code).toBe(0);
  const r1 = await fetch(base + "/api/health");
  expect(r1.status).toBe(200);
  expect(r1.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(r1.headers.get("cache-control")).toBe("no-store");
  expect(await r1.json()).toEqual({
    ok: true,
    version: VERSION,
    head: "a1".repeat(20),
    build: "bld-health",
    observing: 1,
    errors_5xx: 0,
    client_errors: 0,
    last_error: null,
  });
  expect((await fetch(base + "/api/health", { method: "POST" })).status).toBe(404);

  const uncompiled = await setup();
  const hUncompiled = await (await fetch(uncompiled.base + "/api/health")).json();
  expect(hUncompiled.head).toBeNull();
  expect(typeof hUncompiled.build).toBe("string");
  expect(hUncompiled.build.length).toBeGreaterThan(0);
});

test("I2_5XX_DRIFT: HTTP 5xx responses increment /api/health.errors_5xx and populate last_error", async () => {
  const { base, file, post } = await setup();
  const before = await (await fetch(base + "/api/health")).json();
  expect([before.errors_5xx, before.client_errors, before.last_error]).toEqual([0, 0, null]);

  const r502 = await fetch(base + "/api/terminal?id=t404");
  expect(r502.status).toBe(502);
  const after502 = await (await fetch(base + "/api/health")).json();
  expect(after502.errors_5xx).toBe(1);
  expect(after502.last_error).toContain("HTTP 502 GET /api/terminal");

  const allow = refuse(file);
  const r500 = await post({ thread: "B1", text: "A" });
  allow();
  expect(r500.status).toBe(500);
  const after500 = await (await fetch(base + "/api/health")).json();
  expect(after500.errors_5xx).toBe(2);
  expect(after500.last_error).toContain("HTTP 500 POST /api/reply");

  expect((await fetch(base + "/nope")).status).toBe(404);
  expect((await (await fetch(base + "/api/health")).json()).errors_5xx).toBe(2);
});

test("I3_CLIENT_ERR_SCOPED: POST /api/client-error enforces Host, 2KB limit, build scoping, and 20-entry ring cap", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "serve-ce-")), "loomr.db");
  const h = handler({
    env: { FEED_FILE: file, HOME: dirname(file) },
    exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }),
    chat: { watch: () => {}, close: async () => {} },
    buildId: "cur-build-1",
    liveHead: "b2".repeat(20),
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: h });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const sendErr = (body, headers = {}) =>
    fetch(base + "/api/client-error", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  expect((await sendErr({ message: "x", build: "cur-build-1" }, { host: "evil.example:4200" })).status).toBe(403);
  expect((await sendErr({ message: "x", build: "cur-build-1" }, { origin: "https://evil.example" })).status).toBe(403);
  expect((await fetch(base + "/api/client-error")).status).toBe(405);
  expect((await sendErr("{not-json")).status).toBe(400);
  expect((await sendErr({ message: "", build: "cur-build-1" })).status).toBe(400);
  expect((await sendErr({ message: "x" })).status).toBe(400);

  const huge = JSON.stringify({ message: "x".repeat(2100), build: "cur-build-1" });
  expect(Buffer.byteLength(huge)).toBeGreaterThan(2048);
  expect((await sendErr(huge)).status).toBe(413);

  const staleRes = await sendErr({ message: "old tab crash", stack: "at old.js:1", build: "old-build-0" });
  expect(staleRes.status).toBe(204);
  const afterStale = await (await fetch(base + "/api/health")).json();
  expect([afterStale.client_errors, afterStale.last_error, h.telemetry.ring.length]).toEqual([0, null, 0]);

  for (let i = 1; i <= 25; i++) {
    const r = await sendErr({ message: `boom #${i}`, stack: `Error: boom #${i}\n  at app.js:${i}`, build: "cur-build-1" });
    expect(r.status).toBe(204);
  }
  const afterMatch = await (await fetch(base + "/api/health")).json();
  expect(afterMatch.client_errors).toBe(25);
  expect(afterMatch.last_error).toContain("boom #25");
  expect(h.telemetry.ring).toHaveLength(20);
  expect(h.telemetry.ring[0].message).toBe("boom #6");
  expect(h.telemetry.ring[19].message).toBe("boom #25");
});

test("POST /api/orch/rename invalidates hcBox and pokes /api/state/stream on success only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-rename-poke-")), file = join(dir, "loomr.db");
  let status = "idle", lsCalls = 0;
  const exec = async (cmd) => {
    if (cmd[1] === "ls") {
      lsCalls++;
      return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t1", agent: "claude-code", cwd: "/w/alpha", state: "live", status }] }), stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const server = serve({ port: 0, env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec, chat: { watch() {}, close: async () => {} }, stateTickMs: 60_000, stateStampMs: 0, nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, autoTickMs: 0, webhookMs: 0, updateMs: 0, observeMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const post = (body) => fetch(base + "/api/orch/rename", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const s = await listen(base);
  expect(await s.until(1)).toBe(1);
  const before = lsCalls;

  expect((await post({ terminal: "t99", name: "Ghost" })).status).toBe(404);
  expect((await post({ terminal: "t1", name: "x".repeat(33) })).status).toBe(400);
  await Bun.sleep(50);
  expect([lsCalls, s.events.length]).toEqual([before, 1]);

  status = "working";
  const ok = await post({ terminal: "t1", name: "Atlas" });
  expect([ok.status, await ok.json()]).toEqual([200, { ok: true, terminal: "t1", name: "Atlas" }]);
  expect(await s.until(2, 1000)).toBe(2);
  expect(lsCalls).toBeGreaterThan(before);
  expect(s.events[1].termEtag).not.toBe(s.events[0].termEtag);
  expect((await (await fetch(base + "/api/terminals")).json()).terminals[0].status).toBe("working");
  s.stop();
});
