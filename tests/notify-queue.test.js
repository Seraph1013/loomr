import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, readEvents } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { enqueueNotification, flushNotifyQueue, recordRawSend, wasRawSent, formatMergedNotification, queuePath, pidPath, serveAlive, feedThreads } from "../cli/notify-queue.js";

// hc fake: 'ls' lists every terminal in `status` as live with that status; 'send' is recorded.
function fakeHc(status = {}) {
  const calls = [];
  const exec = async (cmd) => {
    calls.push(cmd.slice(1));
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: Object.entries(status).map(([address, s]) => ({ address, state: "live", status: s })) }), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { status, calls, exec, sends: () => calls.filter((c) => c[0] === "send") };
}
const tempFile = () => join(mkdtempSync(join(tmpdir(), "notify-")), "feed-v2.jsonl");
const queued = (file) => (existsSync(queuePath(file)) ? readFileSync(queuePath(file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const markServe = (file, pid = process.pid) => writeFileSync(pidPath(file), String(pid));
const DEAD_PID = 2 ** 22 - 3;

// Lead t1 posts and dispatches thread T to worker terminal w1; returns a reply helper for the worker.
async function setup(threads = ["T"], status = { t1: "working", w1: "working" }) {
  const file = tempFile(), hc = fakeHc(status);
  const orch = (args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: hc.exec, stdin: () => "" });
  for (const t of threads) {
    await orch(["post", "--repo", "app", "--title", t, "--thread", t]);
    await orch(["dispatch", t, "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go"]);
  }
  hc.calls.length = 0;
  const evidence = (t, summary) => run(["reply", t, "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234", "--summary", summary, "done"],
    { env: { FEED_FILE: file, FEED_AUTHOR: "w", FEED_TERMINAL: "w1" }, exec: hc.exec, stdin: () => "" });
  return { file, hc, orch, evidence };
}

test("evidence for a working lead is queued, not sent, while serve is alive", async () => {
  const { file, hc, evidence } = await setup();
  markServe(file);
  const r = await evidence("T", "all green");
  expect(r.code).toBe(0);
  expect(r.out).toContain("queued t1 (working)");
  expect(r.out).not.toContain("notified");
  expect(hc.sends()).toEqual([]);
  expect(queued(file)).toEqual([expect.objectContaining({ to: "t1", runtime: "hc", thread: "T", summary: "all green", msg: "<loomr> T evidence ready (all green) · loomr show T" })]);
});

test("evidence goes out at once when the lead is idle/done, or no serve is running", async () => {
  for (const s of ["idle", "done"]) {
    const { file, hc, evidence } = await setup(["T"], { t1: s, w1: "working" });
    markServe(file);
    const r = await evidence("T", "green " + s);
    expect(r.out).toContain("notified t1");
    expect(hc.sends()).toEqual([["send", "t1", "<loomr> T evidence ready (green " + s + ") · loomr show T"]]);
    expect(queued(file)).toEqual([]);
  }
  const noServe = await setup();
  expect((await noServe.evidence("T", "x")).out).toContain("notified t1");
  expect(noServe.hc.sends().length).toBe(1);
  const deadServe = await setup();
  markServe(deadServe.file, DEAD_PID);
  expect(serveAlive(deadServe.file)).toBe(false);
  expect((await deadServe.evidence("T", "x")).out).toContain("notified t1");
  expect(queued(deadServe.file)).toEqual([]);
});

test("decision to a working worker is never queued", async () => {
  const { file, hc, orch } = await setup();
  markServe(file);
  const r = await orch(["reply", "T", "--kind", "decision", "--role", "orchestrator", "use B"]);
  expect(r.out).toContain("notified w1");
  expect(hc.sends()[0][1]).toBe("w1");
  expect(queued(file)).toEqual([]);
});

test("formatMergedNotification: one thread keeps the plain line, ×N on repeats; many threads merge into one line", () => {
  const it = (thread, summary) => ({ to: "t1", runtime: "hc", thread, summary });
  expect(formatMergedNotification([it("A", "s1")])).toBe("<loomr> A evidence ready (s1) · loomr show A");
  expect(formatMergedNotification([it("A", "s1"), it("A", "s2"), it("A", "s3")])).toBe("<loomr> A evidence ready (s3) ×3 · loomr show A");
  expect(formatMergedNotification([it("A", "a1"), it("B", "b1"), it("A", "a2")])).toBe("<loomr> 2 threads evidence ready: A (a2) ×2 · B (b1) · loomr show <T>");
});

test("flushNotifyQueue: empty is free; waits while working; merges once idle; maxWait fallback; offline target dropped", async () => {
  const { file, hc, evidence } = await setup(["A", "B"]);
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 0, dropped: 0, pending: 0 });
  expect(hc.calls).toEqual([]); // no queue file → no runtime query
  markServe(file);
  for (const s of ["a1", "a2", "a3"]) expect((await evidence("A", s)).out).toContain("queued t1 (working)");
  hc.calls.length = 0;
  // Still working → nothing sent, all kept.
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 0, dropped: 0, pending: 3 });
  expect(hc.sends()).toEqual([]);
  expect(queued(file).length).toBe(3);
  // Idle → one merged line with ×3, queue emptied.
  hc.status.t1 = "idle";
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 3, dropped: 0, pending: 0 });
  expect(hc.sends()).toEqual([["send", "t1", "<loomr> A evidence ready (a3) ×3 · loomr show A"]]);
  expect(existsSync(queuePath(file))).toBe(false);
  // Two threads → one message.
  hc.status.t1 = "working";
  await evidence("A", "a4"); await evidence("B", "b1");
  hc.calls.length = 0; hc.status.t1 = "done";
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 2, dropped: 0, pending: 0 });
  expect(hc.sends()).toEqual([["send", "t1", "<loomr> 2 threads evidence ready: A (a4) · B (b1) · loomr show <T>"]]);
  // Still working but the oldest waited past maxWaitMs → sent anyway.
  hc.status.t1 = "working";
  await evidence("B", "b2");
  hc.calls.length = 0;
  expect((await flushNotifyQueue({ file, exec: hc.exec, now: Date.now(), maxWaitMs: 60_000 })).sent).toBe(0);
  expect(await flushNotifyQueue({ file, exec: hc.exec, now: Date.now() + 61_000, maxWaitMs: 60_000 })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(hc.sends()).toEqual([["send", "t1", "<loomr> B evidence ready (b2) · loomr show B"]]);
  // Target terminal closed → its items dropped, nothing sent.
  await evidence("A", "a5");
  hc.calls.length = 0; delete hc.status.t1;
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 0, dropped: 1, pending: 0 });
  expect(hc.sends()).toEqual([]);
  expect(queued(file)).toEqual([]);
});

test("a failed send keeps the items for the next flush", async () => {
  const file = tempFile(), hc = fakeHc({ t1: "idle" });
  enqueueNotification(file, { to: "t1", runtime: "hc", thread: "A", summary: "s", msg: "m" });
  const failing = async (cmd) => (cmd[1] === "send" ? { code: 1, stdout: "", stderr: "boom" } : hc.exec(cmd));
  expect(await flushNotifyQueue({ file, exec: failing })).toEqual({ sent: 0, dropped: 0, pending: 1 });
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
});

// Settled threads: a queued notice whose thread got verified, withdrawn or superseded before the flush is dropped unsent.
async function settledSetup(threads) {
  const { file, hc, orch } = await setup(threads, { t1: "working", w1: "working" });
  markServe(file);
  const ev = (t, head) => run(["reply", t, "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", head, "--summary", t + " green", "done"],
    { env: { FEED_FILE: file, FEED_AUTHOR: "w", FEED_TERMINAL: "w1" }, exec: hc.exec, stdin: () => "" });
  for (const [i, t] of threads.entries()) expect((await ev(t, "head" + i + "aaaaaa")).out).toContain("queued t1 (working)");
  const verify = (i) => orch(["verify", "--repo", "app", "--head", "head" + i + "aaaaaa", "--cmd", "bun test", "--exit", "0"]);
  hc.calls.length = 0; hc.status.t1 = "idle";
  return { file, hc, orch, verify };
}

for (const [name, settle] of [
  ["verified", ({ verify }) => verify(0)],
  ["withdrawn", ({ orch }) => orch(["withdraw", "A", "no longer needed"])],
  ["superseded", ({ orch }) => orch(["supersede", "A", "--by", "Z", "handed over"])],
]) {
  test(`flushNotifyQueue drops a ${name} thread's notices before sending`, async () => {
    const s = await settledSetup(["A", "Z"]);
    expect((await settle(s)).code).toBe(0);
    s.hc.calls.length = 0;
    // Z's notice is still due; A's is not. Queue A twice to show every settled item counts.
    enqueueNotification(s.file, { to: "t1", runtime: "hc", thread: "A", summary: "again", msg: "m" });
    const r = await flushNotifyQueue({ file: s.file, exec: s.hc.exec });
    expect(r).toEqual({ sent: 1, dropped: 2, pending: 0 });
    expect(s.hc.sends()).toEqual([["send", "t1", "<loomr> Z evidence ready (Z green) · loomr show Z"]]);
    expect(queued(s.file)).toEqual([]);
  });
}

test("flushNotifyQueue: an all-settled batch sends nothing and never queries the runtime", async () => {
  const s = await settledSetup(["A"]);
  await s.verify(0);
  s.hc.calls.length = 0;
  expect(await flushNotifyQueue({ file: s.file, exec: s.hc.exec })).toEqual({ sent: 0, dropped: 1, pending: 0 });
  expect(s.hc.calls).toEqual([]);
  expect(queued(s.file)).toEqual([]);
});

test("flushNotifyQueue: mixed batch sends only the open thread; verified one dropped", async () => {
  const s = await settledSetup(["A", "B"]);
  await s.verify(0); // A verified, B still open
  s.hc.calls.length = 0;
  expect(await flushNotifyQueue({ file: s.file, exec: s.hc.exec })).toEqual({ sent: 1, dropped: 1, pending: 0 });
  expect(s.hc.sends()).toEqual([["send", "t1", "<loomr> B evidence ready (B green) · loomr show B"]]);
});

test("flushNotifyQueue: settled threads still pending while the lead works are dropped, open ones kept", async () => {
  const s = await settledSetup(["A", "B"]);
  await s.verify(0);
  s.hc.status.t1 = "working"; s.hc.calls.length = 0;
  expect(await flushNotifyQueue({ file: s.file, exec: s.hc.exec })).toEqual({ sent: 0, dropped: 1, pending: 1 });
  expect(queued(s.file).map((i) => i.thread)).toEqual(["B"]);
});

test("flushNotifyQueue: a missing or unreadable feed log fails open and still delivers", async () => {
  const file = tempFile(), hc = fakeHc({ t1: "idle" });
  expect(existsSync(file)).toBe(false);
  expect(await feedThreads(file)).toEqual(new Map());
  enqueueNotification(file, { to: "t1", runtime: "hc", thread: "A", summary: "s", msg: "m" });
  expect(await flushNotifyQueue({ file, exec: hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(hc.sends()).toEqual([["send", "t1", "<loomr> A evidence ready (s) · loomr show A"]]);
  const dir = tempFile(); mkdirSync(dir); // a directory where the log should be: unreadable as a file
  enqueueNotification(dir, { to: "t1", runtime: "hc", thread: "A", summary: "s", msg: "m" });
  expect(await feedThreads(dir)).toEqual(new Map());
  expect(await flushNotifyQueue({ file: dir, exec: hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
});

const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(true); });
const quietChat = { watch: () => {}, close: async () => {} };

test("serve lifecycle: writes serve.pid, flushes on its interval, stop() clears the timer and its pid", async () => {
  const file = tempFile(), hc = fakeHc({ t1: "idle" });
  let flushes = 0;
  const flush = async (o) => { flushes++; expect(o.file).toBe(file); return flushNotifyQueue(o); };
  enqueueNotification(file, { to: "t1", runtime: "hc", thread: "A", summary: "s", msg: "m" });
  const server = serve({ port: 0, env: { FEED_FILE: file }, exec: hc.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 20, flush });
  servers.push(server);
  expect(readFileSync(pidPath(file), "utf8")).toBe(String(process.pid));
  expect(serveAlive(file)).toBe(true);
  for (let i = 0; i < 50 && !hc.sends().length; i++) await Bun.sleep(10);
  expect(flushes).toBeGreaterThan(0);
  expect(hc.sends()).toEqual([["send", "t1", "<loomr> A evidence ready (s) · loomr show A"]]);
  servers.pop().stop(true);
  expect(existsSync(pidPath(file))).toBe(false);
  expect(serveAlive(file)).toBe(false);
  const after = flushes;
  await Bun.sleep(80);
  expect(flushes).toBe(after);
});

test("serve stop() leaves a serve.pid that belongs to another process; notifyFlushMs 0 disables flushing", async () => {
  const file = tempFile();
  let flushes = 0;
  const server = serve({ port: 0, env: { FEED_FILE: file }, exec: fakeHc().exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0, flush: async () => { flushes++; } });
  markServe(file, 1);
  server.stop(true);
  expect(readFileSync(pidPath(file), "utf8")).toBe("1");
  expect(flushes).toBe(0);
});

// Copies to the orchestrator: a human's answer and a worker's blocked take the same interrupt-free path as evidence.
const toOrch = (hc) => hc.sends().filter((c) => c[1] === "t1").map((c) => c[2]);
const as = (ctx, terminal, extra = {}) => (args) =>
  run(args, { env: { FEED_FILE: ctx.file, FEED_AUTHOR: "x", FEED_TERMINAL: terminal, ...extra }, exec: ctx.hc.exec, stdin: () => "" });
const answer = (t, text) => ["reply", t, "--kind", "reply", "--role", "human", text];
const block = (t, text, kind = "needs_input") => ["reply", t, "--kind", "blocked", "--blocked-kind", kind, text];
async function api(ctx, env = {}) {
  const server = serve({ port: 0, env: { FEED_FILE: ctx.file, ...env }, exec: ctx.hc.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server);
  return (thread, text) => fetch("http://127.0.0.1:" + server.port + "/api/reply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thread, text }) });
}

test("human answer (CLI): an idle lead is told at once, and 'already sent' needs a raw send that arrived", async () => {
  const ctx = await setup(["T"], { t1: "idle", w1: "working" }), human = as(ctx, "");
  markServe(ctx.file);
  // Recorded by hand: the worker is live but never got the text.
  expect((await human(answer("T", "pick B"))).out).toContain("notified t1");
  expect(toOrch(ctx.hc)).toEqual(["<loomr> T human answered (pick B) · recorded only, not sent to w1 · loomr show T"]);
  // The panel's two commands: raw send, then the record.
  ctx.hc.calls.length = 0;
  await human(["send", "--raw", "w1", "pick C"]);
  await human(answer("T", "pick C"));
  expect(ctx.hc.sends()).toEqual([["send", "w1", "pick C"], ["send", "t1", "<loomr> T human answered (pick C) · already sent to w1, no need to relay · loomr show T"]]);
  // No live worker: says so.
  ctx.hc.calls.length = 0; delete ctx.hc.status.w1;
  await human(answer("T", "pick D"));
  expect(toOrch(ctx.hc)).toEqual(["<loomr> T human answered (pick D) · recorded only, no live worker · loomr show T"]);
  expect(queued(ctx.file)).toEqual([]);
});

test("human answer (CLI): a working lead gets it queued, never sent mid-turn", async () => {
  const ctx = await setup();
  markServe(ctx.file);
  expect((await as(ctx, "")(answer("T", "pick B"))).out).toContain("queued t1 (working)");
  expect(ctx.hc.sends()).toEqual([]);
  expect(queued(ctx.file)).toEqual([expect.objectContaining({ to: "t1", thread: "T", kind: "reply", summary: "pick B" })]);
  ctx.hc.status.t1 = "done";
  expect(await flushNotifyQueue({ file: ctx.file, exec: ctx.hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(toOrch(ctx.hc)).toEqual(["<loomr> T human answered (pick B) · recorded only, not sent to w1 · loomr show T"]);
});

test("POST /api/reply: raw text to the worker, then the orchestrator's copy — sent when idle, queued when working", async () => {
  const idle = await setup(["T"], { t1: "idle", w1: "working" });
  expect(await (await (await api(idle))("T", "ship it")).json()).toEqual({ ok: true, thread: "T", sent: "w1" });
  const copy = "<loomr> T human answered (ship it) · already sent to w1, no need to relay · loomr show T";
  expect(idle.hc.sends()).toEqual([["send", "w1", "ship it"], ["send", "t1", copy]]);

  const busy = await setup();
  expect((await (await api(busy))("T", "ship it")).status).toBe(200);
  expect(busy.hc.sends()).toEqual([["send", "w1", "ship it"]]);
  expect(queued(busy.file)).toEqual([expect.objectContaining({ to: "t1", thread: "T", kind: "reply", msg: copy })]);
});

test("POST /api/reply: a worker that is gone is not claimed as reached; serve started from the orchestrator's terminal still copies it", async () => {
  const ctx = await setup(["T"], { t1: "idle" });
  expect(await (await (await api(ctx, { FEED_TERMINAL: "t1" }))("T", "note")).json()).toEqual({ ok: true, thread: "T", sent: null });
  expect(ctx.hc.sends()).toEqual([["send", "t1", "<loomr> T human answered (note) · recorded only, no live worker · loomr show T"]]);
  expect((await readEvents(ctx.file)).at(-1)).toMatchObject({ kind: "reply", role: "human", terminal: null });
});

test("POST /api/reply: a failed send to the worker is 502, writes nothing and tells the lead nothing", async () => {
  for (const s of ["idle", "working"]) {
    const ctx = await setup(["T"], { t1: s, w1: "idle" }), real = ctx.hc.exec;
    ctx.hc.exec = async (cmd) => { const r = await real(cmd); return cmd[1] === "send" && cmd[2] === "w1" ? { code: 1, stdout: "", stderr: "boom" } : r; };
    const before = (await readEvents(ctx.file)).length;
    const r = await (await api(ctx))("T", "ship it");
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ ok: false, step: "send" });
    expect((await readEvents(ctx.file)).length).toBe(before);
    expect(toOrch(ctx.hc)).toEqual([]);
    expect(queued(ctx.file)).toEqual([]);
    expect(wasRawSent(ctx.file, "w1", "ship it")).toBe(false);
  }
});

test("an orchestrator's own question: the human's answer reaches its terminal once, as raw text", async () => {
  const ctx = await setup([], { t1: "idle" });
  await ctx.orch(["post", "--repo", "app", "--title", "Q", "--thread", "Q"]);
  await ctx.orch(["dispatch", "Q", "--worker", "orch", "--terminal", "t1", "--runtime", "hc", "--accept", "go"]);
  await ctx.orch([...block("Q", "A or B?"), "--role", "orchestrator"]);
  expect(ctx.hc.sends()).toEqual([]);
  expect((await (await api(ctx))("Q", "A")).status).toBe(200);
  expect(ctx.hc.sends()).toEqual([["send", "t1", "A"]]);
});

test("worker blocked: told at once when the lead is idle, queued while it works", async () => {
  const line = "<loomr> T BLOCKED:awaiting_approval (drop the table?) · loomr show T";
  for (const s of ["idle", "done"]) {
    const ctx = await setup(["T"], { t1: s, w1: "working" });
    markServe(ctx.file);
    expect((await as(ctx, "w1")(block("T", "drop the table?", "awaiting_approval"))).out).toContain("notified t1");
    expect(ctx.hc.sends()).toEqual([["send", "t1", line]]);
  }
  const ctx = await setup();
  markServe(ctx.file);
  expect((await as(ctx, "w1")(block("T", "drop the table?", "awaiting_approval"))).out).toContain("queued t1 (working)");
  expect(ctx.hc.sends()).toEqual([]);
  ctx.hc.status.t1 = "idle";
  expect((await flushNotifyQueue({ file: ctx.file, exec: ctx.hc.exec })).sent).toBe(1);
  expect(ctx.hc.sends()).toEqual([["send", "t1", line]]);
});

test("an orchestrator's blocked is not copied to itself, by role or by terminal", async () => {
  const ctx = await setup(["T"], { t1: "idle", w1: "working" });
  await as(ctx, "")([...block("T", "which?"), "--role", "orchestrator"]);
  await as(ctx, "t1")(block("T", "which?"));
  expect(ctx.hc.sends()).toEqual([]);
});

test("LOOM_NO_NOTIFY=1 and a duplicate event neither send nor queue a copy", async () => {
  for (const s of ["idle", "working"]) for (const args of [answer("T", "B"), block("T", "B?")]) {
    const ctx = await setup(["T"], { t1: s, w1: "working" });
    markServe(ctx.file);
    await as(ctx, "w1", { LOOM_NO_NOTIFY: "1" })(args);
    expect([ctx.hc.sends(), queued(ctx.file)]).toEqual([[], []]);
    const keyed = [...args, "--idempotency-key", "k1"], count = () => ctx.hc.sends().length + queued(ctx.file).length;
    await as(ctx, "w1")(keyed);
    expect(count()).toBe(1);
    expect((await as(ctx, "w1")(keyed)).out).toStartWith("dup ");
    expect(count()).toBe(1);
  }
});

test("flush: an answered blocked is dropped, an open one survives its thread's verify, a human answer outlives it too", async () => {
  const ctx = await setup(["A", "B"]), worker = as(ctx, "w1");
  markServe(ctx.file);
  await worker(block("A", "A?"));
  await as(ctx, "")(answer("A", "yes"));
  await ctx.evidence("B", "green");
  await ctx.orch(["verify", "--repo", "app", "--head", "abc1234", "--cmd", "bun test", "--exit", "0"]);
  await worker(block("B", "merge?"));
  ctx.hc.calls.length = 0; ctx.hc.status.t1 = "idle";
  // Dropped: A's answered question and B's verified evidence.
  expect(await flushNotifyQueue({ file: ctx.file, exec: ctx.hc.exec })).toEqual({ sent: 2, dropped: 2, pending: 0 });
  expect(toOrch(ctx.hc)).toEqual(["<loomr> 2 notices: A human answered (yes) · recorded only, not sent to w1 | B BLOCKED:needs_input (merge?) · loomr show <T>"]);
});

test("formatMergedNotification: mixed kinds list every distinct answer and only the latest question", () => {
  const n = (thread, kind, text) => ({ thread, kind, text, summary: "s" });
  expect(formatMergedNotification([n("A", "blocked", "BLOCKED:needs_input (1?)"), n("A", "blocked", "BLOCKED:needs_input (2?)")])).toBe("<loomr> A BLOCKED:needs_input (2?) ×2 · loomr show A");
  expect(formatMergedNotification([n("A", "reply", "human answered (x)"), n("A", "reply", "human answered (y)"), { thread: "A", summary: "old item" }]))
    .toBe("<loomr> 3 notices: A human answered (x) | A human answered (y) | A evidence ready (old item) · loomr show A");
});

test("raw-send receipts match the terminal and the text, expire, and never hold the text", () => {
  const file = tempFile(), t0 = Date.now();
  expect(wasRawSent(file, "w1", "secret")).toBe(false);
  recordRawSend(file, "w1", "secret", t0);
  expect(wasRawSent(file, "w1", "secret", t0 + 1000)).toBe(true);
  expect(wasRawSent(file, "w2", "secret", t0)).toBe(false);
  expect(wasRawSent(file, "w1", "other", t0)).toBe(false);
  expect(wasRawSent(file, "w1", "secret", t0 + 61_000)).toBe(false);
  const p = join(file, "../raw-sent.jsonl");
  expect(readFileSync(p, "utf8")).not.toContain("secret");
  writeFileSync(p, "x".repeat(65 * 1024) + "\n");
  recordRawSend(file, "w1", "again", t0);
  expect(readFileSync(p, "utf8").length).toBeLessThan(200);
  expect(wasRawSent(file, "w1", "again", t0)).toBe(true);
});
