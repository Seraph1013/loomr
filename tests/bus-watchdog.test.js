import { test, expect, afterEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readEvents } from "../cli/ledger.js";
import { run } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { spawnExec } from "../cli/runtime.js";
import { armWatchdog, evaluateWatchdog, flushNotifyQueue, kickText, readArms, tickWorkerWatchdog, workerNotice, KICK_TRIES, WATCHDOG_GRACE_MS } from "../cli/notify-queue.js";
import { kvKeys } from "../cli/store.js";
import { queued } from "./store-fixture.js";

function fakeHc(terms = {}) {
  const box = { terms, calls: [], heads: {}, failSend: new Set(), lsFails: false };
  box.exec = async (cmd) => {
    box.calls.push(cmd);
    if (cmd[0] === "git" && cmd[3] === "rev-parse") return box.heads[cmd[2]] ? { code: 0, stdout: box.heads[cmd[2]] + "\n", stderr: "" } : { code: 128, stdout: "", stderr: "not a repo" };
    if (cmd[0] !== "hc") return spawnExec(cmd);
    if (cmd[1] === "ls") {
      if (box.lsFails) return { code: 1, stdout: "", stderr: "herdr-core is not running" };
      return { code: 0, stdout: JSON.stringify({ terminals: Object.entries(box.terms).map(([address, s]) => ({ address, state: "live", ...(typeof s === "string" ? { status: s } : s) })) }), stderr: "" };
    }
    if (cmd[1] === "send" && box.failSend.has(cmd[2])) return { code: 1, stdout: "", stderr: "boom" };
    return { code: 0, stdout: "", stderr: "" };
  };
  box.sends = () => box.calls.filter((c) => c[0] === "hc" && c[1] === "send").map((c) => [c[2], c[3]]);
  box.reset = () => { box.calls.length = 0; };
  return box;
}
const tempFile = () => join(mkdtempSync(join(tmpdir(), "bus-")), "loomr.db");
const rawReceipt = (file) => join(dirname(file), "raw-sent.jsonl");
const armedAt = (file) => kvKeys(file, "watchdog");
const markLead = (file, terminal, repo = "app") => {
  mkdirSync(join(dirname(file), "orchestrators"), { recursive: true });
  writeFileSync(join(dirname(file), "orchestrators", terminal), JSON.stringify({ terminal, repo, agent: "claude", ts: new Date().toISOString() }) + "\n");
};

async function setup(terms = { t1: "idle", w1: { status: "working", turn: 3 } }) {
  const file = tempFile(), hc = fakeHc(terms);
  const as = (terminal, extra = {}) => (args, input = "") => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "x", FEED_TERMINAL: terminal ?? "", ...extra }, exec: hc.exec, stdin: () => input });
  await as("t1", { LOOM_NO_NOTIFY: "1" })(["post", "--repo", "app", "--title", "T", "--thread", "T"]);
  await as("t1", { LOOM_NO_NOTIFY: "1" })(["dispatch", "T", "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go"]);
  hc.reset();
  return { file, hc, as, lead: as("t1"), worker: as("w1"), human: as(null) };
}
const lastEvent = async (file) => (await readEvents(file)).at(-1);
const idOf = (out) => out.split(" ")[1];

const servers = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(true); });
const quietChat = { watch: () => {}, close: async () => {} };

test("workerNotice: <loomr> <T> <role> <kind> (<summary>) · loomr body <id>, the lead shown as lead, one line, clipped", () => {
  expect(workerNotice({ thread: "T", role: "orchestrator", kind: "reply", summary: "use B", eventId: "e1" })).toBe("<loomr> T lead reply (use B) · loomr body e1");
  expect(workerNotice({ thread: "T", role: "human", kind: "decision", summary: "a\n  b", eventId: "e2" })).toBe("<loomr> T human decision (a b) · loomr body e2");
  expect(workerNotice({ thread: "T", role: "human", kind: "reply", summary: "x".repeat(200), eventId: "e3" }).length).toBeLessThan(140);
});

test("lead reply, inferred: the dispatcher's bare `reply` is written as lead/reply and reaches the worker once", async () => {
  const s = await setup();
  const r = await s.lead(["reply", "T", "rebase on main first"]);
  expect(r.code).toBe(0);
  expect(await lastEvent(s.file)).toMatchObject({ role: "orchestrator", kind: "reply", terminal: "t1", body: "rebase on main first" });
  expect(s.hc.sends()).toEqual([["w1", "<loomr> T lead reply (rebase on main first) · loomr body " + idOf(r.out)]]);
  expect(r.out).toContain("notified w1");
  expect(existsSync(rawReceipt(s.file))).toBe(false);
});

test("lead reply, inferred from a guarded Lead of the repo that did not dispatch; another repo's Lead is not inferred", async () => {
  const s = await setup({ t1: "idle", t2: "idle", t3: "idle", w1: "working" });
  markLead(s.file, "t2");
  const r = await s.as("t2")(["reply", "T", "--kind", "decision", "take B"]);
  expect(await lastEvent(s.file)).toMatchObject({ role: "orchestrator", kind: "decision" });
  expect(s.hc.sends()).toEqual([["w1", "<loomr> T lead decision (take B) · loomr body " + idOf(r.out)]]);
  markLead(s.file, "t3", "other");
  await expect(s.as("t3")(["reply", "T", "hi"])).rejects.toThrow(/reply needs --kind/);
});

test("explicit --role and --kind always win over inference; the worker's own terminal never infers lead", async () => {
  const s = await setup();
  await s.lead(["reply", "T", "--role", "worker", "--kind", "progress", "a note"]);
  expect(await lastEvent(s.file)).toMatchObject({ role: "worker", kind: "progress" });
  await s.lead(["reply", "T", "--kind", "progress", "lead note"]);
  expect(await lastEvent(s.file)).toMatchObject({ role: "orchestrator", kind: "progress" });
  await expect(s.worker(["reply", "T", "no kind"])).rejects.toThrow(/reply needs --kind/);
  await s.worker(["reply", "T", "--kind", "reply", "answering the lead"]);
  expect(await lastEvent(s.file)).toMatchObject({ role: "worker", kind: "reply" });
  expect(s.hc.sends()).toEqual([]);
});

test("lead decision (explicit role), human reply (CLI) and human reply (Web) each deliver exactly once; no Lead copy, no receipt file", async () => {
  const s = await setup();
  const d = await s.as("t1")(["reply", "T", "--kind", "decision", "--role", "lead", "ship A"]);
  const h = await s.human(["reply", "T", "--kind", "reply", "--role", "human", "approved"]);
  const server = serve({ port: 0, env: { FEED_FILE: s.file, FEED_TERMINAL: "t1" }, exec: s.hc.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, workspaceMs: 0 });
  servers.push(server);
  const w = await fetch("http://127.0.0.1:" + server.port + "/api/reply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thread: "T", text: "go web" }) });
  expect(await w.json()).toEqual({ ok: true, thread: "T", sent: "w1" });
  const web = await lastEvent(s.file);
  expect(web).toMatchObject({ role: "human", kind: "reply", terminal: null, body: "go web" });
  expect(s.hc.sends()).toEqual([
    ["w1", "<loomr> T lead decision (ship A) · loomr body " + idOf(d.out)],
    ["w1", "<loomr> T human reply (approved) · loomr body " + idOf(h.out)],
    ["w1", "<loomr> T human reply (go web) · loomr body " + web.id],
  ]);
  expect(queued(s.file)).toEqual([]);
  expect(existsSync(rawReceipt(s.file))).toBe(false);
});

test("a duplicate (same idempotency key) and LOOM_NO_NOTIFY=1 deliver nothing; a notice never loops back to its sender", async () => {
  const s = await setup();
  await s.lead(["reply", "T", "--idempotency-key", "k1", "once"]);
  expect((await s.lead(["reply", "T", "--idempotency-key", "k1", "once"])).out).toStartWith("dup ");
  await s.as("t1", { LOOM_NO_NOTIFY: "1" })(["reply", "T", "muted"]);
  expect(s.hc.sends().length).toBe(1);
  await s.as("t1", { LOOM_NO_NOTIFY: "1" })(["post", "--repo", "app", "--title", "Q", "--thread", "Q"]);
  await s.as("t1", { LOOM_NO_NOTIFY: "1" })(["dispatch", "Q", "--worker", "lead", "--terminal", "t1", "--runtime", "hc", "--accept", "go"]);
  s.hc.reset();
  await s.as("t1")(["reply", "Q", "--kind", "decision", "--role", "lead", "self"]);
  expect(s.hc.sends()).toEqual([]);
  expect(readArms(s.file).map((a) => a.terminal)).toEqual(["w1"]);
});

test("a failed transport never fails the reply: exit 0, the event is written, the output says so", async () => {
  const s = await setup();
  s.hc.failSend.add("w1");
  const r = await s.lead(["reply", "T", "--kind", "decision", "use C"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("recorded only, not delivered to w1: boom");
  expect(await lastEvent(s.file)).toMatchObject({ kind: "decision", body: "use C" });
  expect(readArms(s.file)).toEqual([]);
});

for (const [state, terms, why] of [
  ["offline", { t1: "idle" }, "worker w1 is offline"],
  ["error", { t1: "idle", w1: "error" }, "worker w1 is error"],
]) {
  test(`human reply to an ${state} worker interrupts the repo's Lead (no deadlock), and the worker gets nothing`, async () => {
    const s = await setup(terms);
    const r = await s.human(["reply", "T", "--kind", "reply", "--role", "human", "approve the migration"]);
    expect(r.out).toContain("notified t1");
    expect(s.hc.sends()).toEqual([["t1", `<loomr> T human answered (approve the migration) · ${why} · loomr show T`]]);
    expect(readArms(s.file)).toEqual([]);
  });
}

test("a human reply to a live worker never interrupts the Lead; a Lead's reply to a dead worker never interrupts itself", async () => {
  const s = await setup({ t1: "idle", w1: "done" });
  await s.human(["reply", "T", "--kind", "reply", "--role", "human", "yes"]);
  expect(s.hc.sends().map((x) => x[0])).toEqual(["w1"]);
  delete s.hc.terms.w1; s.hc.reset();
  const r = await s.lead(["reply", "T", "anyone?"]);
  expect(r.out).toContain("recorded only, worker w1 is offline");
  expect(s.hc.sends()).toEqual([]);
});

test("a human reply to a dead worker while the Lead works is queued (interrupt class) and flushed once it is free", async () => {
  const s = await setup({ t1: "working" });
  writeFileSync(join(dirname(s.file), "serve.pid"), String(process.pid));
  expect((await s.human(["reply", "T", "--kind", "reply", "--role", "human", "go"])).out).toContain("queued t1 (working)");
  s.hc.terms.t1 = "idle";
  expect(await flushNotifyQueue({ file: s.file, exec: s.hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(s.hc.sends()).toEqual([["t1", "<loomr> T human answered (go) · worker w1 is offline · loomr show T"]]);
});

const arm0 = (over = {}) => ({ thread: "T", repo: "app", terminal: "w1", eventId: "e1", headAtSend: "aaa", turnAtSend: 3, sentAt: 1_000_000, kicks: 0, ...over });
const at = (ms) => 1_000_000 + ms;

test("evaluateWatchdog: the whole table", () => {
  const ev = (term, o = {}) => evaluateWatchdog(arm0(o.arm), { term, now: at(o.after ?? 4_000), hasNewEvent: o.news ?? false, headNow: o.head ?? null, graceMs: o.grace });
  expect(ev({ status: "done", turn: 3 })).toBe("WAIT");
  expect(ev({ status: "idle", turn: 3 })).toBe("WAIT");
  expect(ev({ status: "done", turn: 2 }, { after: 14_999 })).toBe("WAIT");
  expect(ev({ status: "working", turn: 9 }, { after: 3_600_000 })).toBe("WAIT");
  expect(ev({ status: "blocked", turn: 9 }, { after: 3_600_000, arm: { kicks: 1 } })).toBe("WAIT");
  expect(ev({ status: "done", turn: 4 }, { news: true })).toBe("HEALTHY_DISARM");
  expect(ev({ status: "done", turn: 4 }, { head: "bbb" })).toBe("HEALTHY_DISARM");
  expect(ev(null, { news: true })).toBe("HEALTHY_DISARM");
  expect(ev({ status: "working" }, { head: "bbb" })).toBe("HEALTHY_DISARM");
  expect(ev({ status: "done", turn: 4 }, { head: "aaa" })).toBe("KICK_ONCE");
  expect(ev({ status: "done", turn: 4 }, { head: "bbb", arm: { headAtSend: null } })).toBe("KICK_ONCE");
  expect(ev({ status: "done", turn: 4 })).toBe("KICK_ONCE");
  expect(ev({ status: "idle", turn: 4 })).toBe("KICK_ONCE");
  expect(ev({ status: "done", turn: 3 }, { after: WATCHDOG_GRACE_MS })).toBe("KICK_ONCE");
  expect(ev({ status: "done", turn: 3 }, { after: 2_000, grace: 1_000 })).toBe("KICK_ONCE");
  expect(ev({ status: "done", turn: 5 }, { arm: { kicks: 1, turnAtSend: 4 } })).toBe("ESCALATE");
  expect(ev({ status: "done", turn: 4 }, { arm: { kicks: 1, turnAtSend: 4 } })).toBe("WAIT");
  expect(ev(null)).toBe("ESCALATE");
  expect(ev({ status: "offline" })).toBe("ESCALATE");
  expect(ev({ status: "error", turn: 3 }, { after: 1 })).toBe("ESCALATE");
  expect(ev({ status: "done" }, { arm: { turnAtSend: null } })).toBe("WAIT");
});

test("a delivery arms the watchdog with its event, the worker's turn and its worktree HEAD; a newer one replaces it in the worker's one row", async () => {
  const s = await setup({ t1: "idle", w1: { status: "working", turn: 7 } });
  const t = (await readEvents(s.file)).find((e) => e.kind === "dispatch");
  const r = await s.lead(["reply", "T", "first"]);
  const [arm] = readArms(s.file);
  expect(arm).toMatchObject({ thread: "T", repo: "app", terminal: "w1", eventId: idOf(r.out), headAtSend: null, turnAtSend: 7, kicks: 0 });
  expect(typeof arm.sentAt).toBe("number");
  const r2 = await s.human(["reply", "T", "--kind", "reply", "--role", "human", "second"]);
  expect(readArms(s.file).map((a) => a.eventId)).toEqual([idOf(r2.out)]);
  expect(armedAt(s.file)).toEqual(["w1"]);
  expect(t.assignee.terminal).toBe("w1");
});

async function armed(terms = { t1: "idle", w1: { status: "working", turn: 3 } }) {
  const file = tempFile(), hc = fakeHc(terms);
  const as = (terminal, extra = {}) => (args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "x", FEED_TERMINAL: terminal ?? "", ...extra }, exec: hc.exec, stdin: () => "" });
  await as("t1", { LOOM_NO_NOTIFY: "1" })(["post", "--repo", "app", "--title", "T", "--thread", "T"]);
  const { appendEvent, makeEvent } = await import("../cli/ledger.js");
  await appendEvent(file, null, () => makeEvent({ author: "x", terminal: "t1", kind: "dispatch", role: "orchestrator", thread: "T", repo: "app", body: "go", assignee: { worker: "w", terminal: "w1", runtime: "hc", worktree: "/wt/T" } }));
  hc.heads["/wt/T"] = "aaa111";
  const sent = await as("t1")(["reply", "T", "do the thing"]);
  const arm = readArms(file)[0];
  hc.reset();
  const tick = (ms, o = {}) => tickWorkerWatchdog({ file, exec: hc.exec, now: arm.sentAt + ms, ...o });
  return { file, hc, as, arm, tick, eventId: idOf(sent.out) };
}

test("tick: nothing armed is free (no hc call); an hc that does not answer leaves every arm as it was", async () => {
  const file = tempFile(), hc = fakeHc();
  expect(await tickWorkerWatchdog({ file, exec: hc.exec })).toEqual({ kicked: [], escalated: [], disarmed: [], waiting: [] });
  expect(hc.calls).toEqual([]);
  const w = await armed();
  w.hc.lsFails = true;
  expect((await w.tick(60_000)).waiting).toEqual(["T"]);
  expect(readArms(w.file)).toEqual([w.arm]);
  expect(w.hc.sends()).toEqual([]);
});

test("tick WAIT: the race window right after the send (done, same turn, under 15 s) kicks nobody", async () => {
  const w = await armed();
  expect(w.arm).toMatchObject({ eventId: w.eventId, headAtSend: "aaa111", turnAtSend: 3 });
  w.hc.terms.w1 = { status: "done", turn: 3 };
  for (const ms of [1_000, 3_000, 14_000]) expect((await w.tick(ms)).waiting).toEqual(["T"]);
  w.hc.terms.w1 = { status: "working", turn: 4 };
  expect((await w.tick(600_000)).waiting).toEqual(["T"]);
  expect(w.hc.sends()).toEqual([]);
  expect(readArms(w.file)).toEqual([w.arm]);
});

test("tick HEALTHY_DISARM: a worker event after the arm, or a new commit, removes the arm without a word", async () => {
  const w = await armed();
  w.hc.terms.w1 = { status: "done", turn: 4 };
  await w.as("w1", { LOOM_NO_NOTIFY: "1" })(["reply", "T", "--kind", "progress", "on it"]);
  expect((await w.tick(4_000)).disarmed).toEqual(["T"]);
  expect(readArms(w.file)).toEqual([]);
  expect(armedAt(w.file)).toEqual([]);
  const c = await armed();
  c.hc.terms.w1 = { status: "done", turn: 4 };
  c.hc.heads["/wt/T"] = "bbb222";
  expect((await c.tick(4_000)).disarmed).toEqual(["T"]);
  expect(c.hc.sends()).toEqual([]);
  const l = await armed();
  l.hc.terms.w1 = { status: "done", turn: 4 };
  await l.as("t1", { LOOM_NO_NOTIFY: "1" })(["reply", "T", "--kind", "progress", "lead note"]);
  expect((await l.tick(4_000)).kicked).toEqual(["T"]);
});

test("tick KICK_ONCE -> ESCALATE: the 4 s silent stall is kicked exactly once; the second stall goes to the Lead as a hold", async () => {
  const w = await armed();
  w.hc.terms.w1 = { status: "done", turn: 4 };
  const r = await w.tick(4_000);
  expect(r.kicked).toEqual(["T"]);
  expect(w.hc.sends()).toEqual([["w1", kickText({ thread: "T", eventId: w.eventId })]]);
  expect(kickText({ thread: "T", eventId: w.eventId })).toBe(`<loomr> T watchdog: you stopped with no progress/evidence after ${w.eventId}. Run loomr show T --full and proceed or raise blocked.`);
  expect(readArms(w.file)).toEqual([{ ...w.arm, kicks: 1, turnAtSend: 4, sentAt: w.arm.sentAt + 4_000 }]);
  w.hc.reset();
  expect((await w.tick(6_000)).waiting).toEqual(["T"]);
  w.hc.terms.w1 = { status: "done", turn: 5 };
  expect((await w.tick(9_000)).escalated).toEqual(["T"]);
  expect(w.hc.sends()).toEqual([]);
  expect(readArms(w.file)).toEqual([]);
  expect(queued(w.file)).toEqual([expect.objectContaining({ to: "t1", thread: "T", repo: "app", role: "lead", kind: "hold", text: `watchdog: worker w1 stopped again after a kick, with no progress/evidence after ${w.eventId}` })]);
  expect((await w.tick(60_000)).escalated).toEqual([]);
  expect(await flushNotifyQueue({ file: w.file, exec: w.hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(w.hc.sends()).toEqual([["t1", `<loomr> T watchdog: worker w1 stopped again after a kick, with no progress/evidence after ${w.eventId} · loomr show T`]]);
});

test("tick: a kick that fails to send keeps the arm at kicks 0, counts the attempt and is tried again", async () => {
  const w = await armed();
  w.hc.terms.w1 = { status: "done", turn: 4 };
  w.hc.failSend.add("w1");
  expect((await w.tick(4_000)).kicked).toEqual([]);
  expect(readArms(w.file)).toEqual([{ ...w.arm, kickAttempts: 1 }]);
  w.hc.failSend.clear();
  expect((await w.tick(5_000)).kicked).toEqual(["T"]);
  expect(readArms(w.file)).toEqual([{ ...w.arm, kicks: 1, kickAttempts: 1, turnAtSend: 4, sentAt: w.arm.sentAt + 5_000 }]);
});

test("N-f: a worker no kick reaches escalates to the Lead after KICK_TRIES failed sends, once, instead of being retried forever", async () => {
  expect(KICK_TRIES).toBe(2);
  expect(evaluateWatchdog(arm0({ kickAttempts: 1 }), { term: { status: "done", turn: 4 }, now: at(4_000) })).toBe("KICK_ONCE");
  expect(evaluateWatchdog(arm0({ kickAttempts: 2 }), { term: { status: "done", turn: 4 }, now: at(4_000) })).toBe("ESCALATE");
  expect(evaluateWatchdog(arm0({ kickAttempts: 2 }), { term: { status: "working", turn: 4 }, now: at(4_000) })).toBe("WAIT");
  const w = await armed();
  w.hc.terms.w1 = { status: "done", turn: 4 };
  w.hc.failSend.add("w1");
  const ticks = [];
  for (let i = 0; i < 200; i++) ticks.push(await w.tick(4_000 + i * 20_000));
  const kicks = w.hc.sends().filter(([to]) => to === "w1"), escalated = ticks.flatMap((r) => r.escalated);
  expect([kicks.length, escalated]).toEqual([KICK_TRIES, ["T"]]);
  expect(readArms(w.file)).toEqual([]);
  expect(queued(w.file)).toEqual([expect.objectContaining({ to: "t1", thread: "T", role: "lead", kind: "hold", text: `watchdog: worker w1 could not be kicked (2 sends failed), with no progress/evidence after ${w.eventId}` })]);
  expect(await flushNotifyQueue({ file: w.file, exec: w.hc.exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(w.hc.sends().at(-1)[0]).toBe("t1");
});

for (const [name, change, why] of [
  ["error", (h) => { h.terms.w1 = { status: "error", turn: 3 }; }, "is in error"],
  ["offline", (h) => { delete h.terms.w1; }, "is offline"],
]) {
  test(`tick ESCALATE at once: a worker that went ${name} is reported to the Lead without a kick`, async () => {
    const w = await armed();
    change(w.hc);
    expect((await w.tick(500)).escalated).toEqual(["T"]);
    expect(w.hc.sends()).toEqual([]);
    expect(readArms(w.file)).toEqual([]);
    expect(queued(w.file)).toEqual([expect.objectContaining({ kind: "hold", text: `watchdog: worker w1 ${why}, with no progress/evidence after ${w.eventId}` })]);
  });
}

test("tick: a retired thread, or one handed to another terminal, drops its arm silently", async () => {
  const w = await armed();
  await w.as("t1", { LOOM_NO_NOTIFY: "1" })(["withdraw", "T", "not needed"]);
  delete w.hc.terms.w1;
  expect((await w.tick(60_000)).disarmed).toEqual(["T"]);
  expect([w.hc.sends(), queued(w.file)]).toEqual([[], []]);
  const h = await armed();
  await h.as("t1", { LOOM_NO_NOTIFY: "1" })(["dispatch", "T", "--worker", "w2", "--terminal", "w2", "--runtime", "hc", "--accept", "go", "--force"]);
  expect((await h.tick(60_000)).disarmed).toEqual(["T"]);
});

test("tick: a delivery that re-arms the same terminal while a kick is in flight wins over the kick's update", async () => {
  const w = await armed();
  w.hc.terms.w1 = { status: "done", turn: 4 };
  const real = w.hc.exec;
  w.hc.exec = async (cmd) => {
    if (cmd[0] === "hc" && cmd[1] === "send" && cmd[2] === "w1") armWatchdog(w.file, { thread: "T", repo: "app", terminal: "w1", eventId: "e-newer", sentAt: 7 });
    return real(cmd);
  };
  expect((await w.tick(4_000)).kicked).toEqual(["T"]);
  expect(readArms(w.file)).toEqual([expect.objectContaining({ eventId: "e-newer", kicks: 0, sentAt: 7 })]);
  expect(armedAt(w.file)).toEqual(["w1"]);
});

test("N-d: 8 processes arming their own worker at once lose no arm (one row per terminal, no read-modify-write)", async () => {
  const file = tempFile(), N = 8, ROUNDS = 40;
  const script = join(dirname(file), "arm.mjs");
  writeFileSync(script, `import { armWatchdog, readArms } from ${JSON.stringify(join(import.meta.dir, "../cli/notify-queue.js"))};
const [file, me, rounds] = process.argv.slice(2);
let lost = 0;
for (let i = 1; i <= Number(rounds); i++) {
  armWatchdog(file, { thread: "T" + me, repo: "app", terminal: "w" + me, eventId: me + ":" + i, sentAt: i });
  if (readArms(file).find((a) => a.terminal === "w" + me)?.eventId !== me + ":" + i) lost++;
}
console.log(JSON.stringify({ lost }));`);
  const procs = Array.from({ length: N }, (_, k) => Bun.spawn([process.execPath, script, file, String(k), String(ROUNDS)], { stdout: "pipe", stderr: "inherit" }));
  const outs = await Promise.all(procs.map(async (p) => { await p.exited; return JSON.parse(await new Response(p.stdout).text()); }));
  expect(outs.map((o) => o.lost)).toEqual(Array(N).fill(0));
  expect(readArms(file).map((a) => a.eventId)).toEqual(Array.from({ length: N }, (_, k) => k + ":" + ROUNDS));
}, 60_000);

test("tick keeps an arm a concurrent delivery wrote while it ran", async () => {
  const w = await armed({ t1: "idle", w1: { status: "working", turn: 3 }, w9: "working" });
  const real = w.hc.exec;
  w.hc.exec = async (cmd) => {
    if (cmd[0] === "hc" && cmd[1] === "ls") armWatchdog(w.file, { thread: "U", repo: "app", terminal: "w9", eventId: "eU", sentAt: 1 });
    return real(cmd);
  };
  await tickWorkerWatchdog({ file: w.file, exec: w.hc.exec, now: w.arm.sentAt + 1000 });
  expect(readArms(w.file).map((a) => a.terminal).sort()).toEqual(["w1", "w9"]);
});

test("dispatch --launch arms the watchdog on the first prompt (turn 0, the worktree's HEAD)", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bus-launch-"))), repo = dir + "/app";
  const git = (args) => spawnExec(["git", ...args]);
  await git(["init", "-q", "-b", "main", repo]);
  await git(["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const file = dir + "/feed.db", calls = [];
  const exec = async (cmd) => { if (cmd[0] !== "hc") return spawnExec(cmd); calls.push(cmd); return cmd[1] === "run" ? { code: 0, stdout: JSON.stringify({ address: "t101" }), stderr: "" } : { code: 0, stdout: "", stderr: "" }; };
  const res = await run(["post", "--repo", "app", "--title", "L", "--thread", "L1", "--launch", "--runtime", "hc", "--repo-dir", repo, "--cmd", "true"], { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t9" }, exec });
  expect(res.code).toBe(0);
  const dispatch = (await readEvents(file)).find((e) => e.kind === "dispatch");
  const head = (await spawnExec(["git", "-C", dispatch.assignee.worktree, "rev-parse", "HEAD"])).stdout.trim();
  expect(readArms(file)).toEqual([expect.objectContaining({ thread: "L1", repo: "app", terminal: "t101", eventId: dispatch.id, headAtSend: head, turnAtSend: 0, kicks: 0 })]);
});

test("serve ticks the watchdog before each notify flush: a stalled worker is kicked with no command run", async () => {
  const w = await armed();
  w.hc.terms.w1 = { status: "done", turn: 4 };
  const server = serve({ port: 0, env: { FEED_FILE: w.file }, exec: w.hc.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 20, outlineFlushMs: 0, workspaceMs: 0 });
  servers.push(server);
  for (let i = 0; i < 100 && !w.hc.sends().length; i++) await Bun.sleep(10);
  expect(w.hc.sends()).toEqual([["w1", kickText({ thread: "T", eventId: w.eventId })]]);
  expect(readArms(w.file)[0].kicks).toBe(1);
  const order = [];
  const quiet = serve({ port: 0, env: { FEED_FILE: tempFile() }, exec: fakeHc().exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, workspaceMs: 0, watchdog: async () => order.push("w") });
  servers.push(quiet);
  const ticking = serve({ port: 0, env: { FEED_FILE: tempFile() }, exec: fakeHc().exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 20, outlineFlushMs: 0, workspaceMs: 0, watchdog: async () => order.push("w"), flush: async () => order.push("f") });
  servers.push(ticking);
  for (let i = 0; i < 100 && order.length < 4; i++) await Bun.sleep(10);
  expect(order.slice(0, 4)).toEqual(["w", "f", "w", "f"]);
});
