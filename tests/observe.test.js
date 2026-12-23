import { test, expect, describe, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeEvent, readEvents } from "../cli/ledger.js";
import { BRIEF_BYTES, observeExpired, tickObserveLaunch, tickObserveTimeouts } from "../cli/commands.js";
import { checkoutOf } from "../cli/reconciler.js";
import { spawnExec } from "../cli/runtime.js";
import { kvKeys } from "../cli/store.js";
import { seed } from "./store-fixture.js";
import { stand } from "./verify-fixture.js";
import { CONTRACT_PATH } from "../core/contract.js";
import { ROLE } from "../cli/chat.js";
import { ORCH_ROLE } from "../cli/orch.js";
import { run } from "../cli/feed.js";
import { LIVE_HEAD, serve } from "../cli/serve.js";
import { advance, foldThreads, memoryStore, reduceThreads } from "../core/ledger.js";
import { confirmed, energyOf, foldAutoState, goalState, openGoals, planReconcile, stopReason } from "../core/reconciler.js";
import { blockedTag, compactThread, isPending, isSettled, taskStatus, threadState } from "../core/view.js";

const H1 = "a1".repeat(20), H2 = "b2".repeat(20), H3 = "c3".repeat(20), T0 = Date.parse("2026-01-01T00:00:00Z");
const s7 = (h) => h.slice(0, 7);
const oneByOne = (events) => { const store = memoryStore(); events.forEach((event, i) => advance(store, [{ event, seq: i + 1 }])); return [...store.snapshots.values()]; };
function log() {
  const events = [];
  const put = (o) => { events.push(makeEvent({ author: "x", repo: "app", role: "orchestrator", thread: "T", ...o }, T0 + events.length * 1000)); return api; };
  const api = {
    events, put,
    intent: (o = {}) => put({ kind: "intent", title: o.thread ?? "T", setpoint: "p95 under 200ms", ...o }),
    evidence: (head, o = {}) => put({ kind: "evidence", role: "worker", evidence: { cmd: "check", exit: 0, head, summary: null }, body: "done", ...o }),
    verify: (head, o = {}) => put({ kind: "verify", role: "system", thread: null, evidence: { cmd: "check", exit: 0, head, summary: null }, ...o }),
    ok: (head, o = {}) => put({ kind: "observe_ok", head, summary: "held", ...o }),
    drift: (head, o = {}) => put({ kind: "observe_drift", head, summary: "missed at " + s7(head), ...o }),
    timeout: (o = {}) => put({ kind: "blocked", blocked_kind: "observe_timeout", body: "no ruling", ...o }),
    at: (id = "T") => foldThreads([...events]).find((t) => t.thread === id),
    goal: (id = "T") => foldAutoState(events).threads.get(id),
    plan: () => planReconcile({ threads: foldThreads([...events]), autoState: foldAutoState(events), liveTerminals: new Set() }),
  };
  return api;
}
const upTo = (head, o) => log().intent(o).evidence(head).verify(head);

describe("the fold", () => {
  test("legacy: a thread with no setpoint is VERIFIED on its verify, satisfies its dependents and reads E0", () => {
    const l = log().intent({ setpoint: undefined }).intent({ thread: "D", setpoint: undefined, needs: ["T"] }).evidence(H1).verify(H1), t = l.at();
    expect(t).toMatchObject({ status: "VERIFIED:" + s7(H1), verified: true, observing: false, setpoint: null, observe_window_s: null, observed_ok_head: null, observe_drift_heads: [] });
    expect([l.at("D").needs_open, confirmed(t, null), energyOf(t, null)]).toEqual([[], true, 0]);
  });

  test("happy path: intent(setpoint) -> evidence -> verify -> OBSERVING -> observe_ok -> VERIFIED", () => {
    const l = log().intent({ observe_window_s: 600 });
    expect(l.at()).toMatchObject({ status: "OPEN", setpoint: "p95 under 200ms", observe_window_s: 600, verified_at: null, observing: false });
    l.evidence(H1).verify(H1);
    expect(l.at()).toMatchObject({ status: "OBSERVING:" + s7(H1), observing: true, verified: true, verified_at: l.events.at(-1).ts, observed_ok_head: null });
    l.ok(H1);
    expect(l.at()).toMatchObject({ status: "VERIFIED:" + s7(H1), observing: false, observed_ok_head: H1 });
  });

  test("live, blocked and retired keep their precedence over OBSERVING", () => {
    const l = log().intent().put({ kind: "dispatch", assignee: { worker: "w", terminal: "w1" } }).evidence(H1).verify(H1);
    expect(reduceThreads([...l.events], ["w1"])[0].status).toBe("LIVE:w1");
    l.timeout();
    expect(l.at()).toMatchObject({ status: "BLOCKED:observe_timeout", observing: false });
    l.put({ kind: "withdraw", body: "no" });
    expect(l.at()).toMatchObject({ status: "WITHDRAWN", observing: false });
  });

  test("R1: ok or drift for a head the evidence has left changes nothing", () => {
    const l = upTo(H1).evidence(H2).verify(H2).ok(H1).drift(H1);
    expect(l.at()).toMatchObject({ status: "OBSERVING:" + s7(H2), observed_ok_head: null, observe_drift_heads: [], dead_ends: [] });
    expect(l.ok(s7(H2)).at().status).toBe("VERIFIED:" + s7(H2));
  });

  test("an ok holds for its head only: new evidence has to be verified and observed again", () => {
    const l = upTo(H1).ok(H1).evidence(H2);
    expect(l.at().status).toBe("STALE");
    expect(l.verify(H2).at().status).toBe("OBSERVING:" + s7(H2));
  });

  test("R2: the same head drifting twice is one round, pins one dead end and trips nothing", () => {
    const l = upTo(H1).drift(H1, { dead_end: "cache off; p95 900ms" }).drift(s7(H1), { dead_end: "said again" });
    expect(l.at()).toMatchObject({ status: "STALE", verified: false, observing: false, blocked_kind: null, observe_drift_heads: [s7(H1)] });
    expect(l.at().dead_ends.map((d) => d.text)).toEqual(["cache off; p95 900ms"]);
  });

  test("a drifted head never verifies again, by a new verify, new evidence or a late ok; a new head does", () => {
    const l = upTo(H1).drift(H1).verify(H1).evidence(H1).verify(H1).ok(H1);
    expect(l.at()).toMatchObject({ status: "STALE", verified: false, observed_ok_head: null });
    expect(l.at().dead_ends.map((d) => d.text)).toEqual(["missed at " + s7(H1)]);
    expect(l.evidence(H2).verify(H2).at().status).toBe("OBSERVING:" + s7(H2));
  });

  test("drift after an ok takes the verdict back", () => {
    expect(upTo(H1).ok(H1).drift(H1).at()).toMatchObject({ status: "STALE", verified: false, observed_ok_head: null, observe_drift_heads: [s7(H1)] });
  });

  test("R3: drift on a second head trips the breaker, stops the repo, and no later verify lifts it, only a ruling", () => {
    const l = log().intent({ tier: "L0", owns: ["src/"] }).evidence(H1).verify(H1).drift(H1).evidence(H2).verify(H2).drift(H2), hit = l.events.at(-1);
    expect(l.at()).toMatchObject({ status: "BLOCKED:observe_breaker", blocked_reason: hit.summary, blocked_event_id: hit.id, blocked_at: hit.ts, blocked_head: H2, observe_drift_heads: [s7(H1), s7(H2)] });
    expect(stopReason("app", foldThreads([...l.events]), foldAutoState(l.events))).toBe("blocked: T waits for an answer");
    expect(l.evidence(H3).verify(H3).at().status).toBe("BLOCKED:observe_breaker");
    expect(l.put({ kind: "decision", body: "try a queue" }).at().status).toBe("OBSERVING:" + s7(H3));
    expect(l.drift(H3).at().status).toBe("BLOCKED:observe_breaker");
  });

  test("R3: the breaker stops the repo for an L2 goal with no attempt too", () => {
    const l = log().intent({ tier: "L2" }).evidence(H1).verify(H1).drift(H1).evidence(H2).verify(H2).drift(H2), threads = foldThreads([...l.events]), auto = foldAutoState(l.events);
    expect(stopReason("app", threads, auto)).toBe("blocked: T waits for an answer");
    expect(goalState(auto.threads.get("T"), threads[0], true, () => true)).toBe("blocked");
  });

  test("R4: a dependent waits in needs_open, and the thread is unconfirmed at E1, until observe_ok", () => {
    const l = log().intent().intent({ thread: "D", setpoint: undefined, needs: ["T"] }).evidence(H1).verify(H1);
    expect([l.at("D").needs_open, confirmed(l.at(), null), energyOf(l.at(), null)]).toEqual([["T"], false, 1]);
    l.timeout();
    expect([l.at("D").needs_open, confirmed(l.at(), null), energyOf(l.at(), null)]).toEqual([["T"], false, 1]);
    l.ok(H1);
    expect([l.at().status, l.at("D").needs_open, confirmed(l.at(), null), energyOf(l.at(), null)]).toEqual(["VERIFIED:" + s7(H1), [], true, 0]);
  });

  test("an OBSERVING thread withdrawn before its ok satisfies no dependent", () => {
    const l = log().intent().intent({ thread: "D", setpoint: undefined, needs: ["T"] }).evidence(H1).verify(H1).put({ kind: "withdraw", body: "dropped" });
    expect(l.at("D")).toMatchObject({ needs_open: ["T"], needs_retired: { T: null } });
  });

  test("a parent is not verified through a child still under observation; with a setpoint of its own it is dated by its last child", () => {
    const l = log().intent({ thread: "P", setpoint: undefined }).intent({ parent_thread: "P" }).evidence(H1).verify(H1);
    expect(l.at("P").verified).toBe(false);
    expect(l.ok(H1).at("P").status).toBe("VERIFIED:children");
    const own = log().intent({ thread: "P" }).intent({ parent_thread: "P", setpoint: undefined }).evidence(H1).verify(H1);
    expect(own.at("P")).toMatchObject({ status: "OBSERVING:children", observing: true, verified_at: own.at().verified_at });
  });

  test("a timeout block is lifted by an ok, by a first drift, and by a new verify that restarts the window", () => {
    expect(upTo(H1).timeout().ok(H1).at().status).toBe("VERIFIED:" + s7(H1));
    expect(upTo(H1).timeout().drift(H1).at()).toMatchObject({ status: "STALE", blocked_kind: null });
    const l = upTo(H1).timeout().verify(H1);
    expect(l.at()).toMatchObject({ status: "OBSERVING:" + s7(H1), verified_at: l.events.at(-1).ts });
  });

  test("an ok does not answer an unrelated question", () => {
    expect(upTo(H1).put({ kind: "blocked", blocked_kind: "awaiting_approval", body: "ship?" }).ok(H1).at().status).toBe("BLOCKED:awaiting_approval");
  });

  test("folding event by event ends where one fold of the whole log does", () => {
    const l = log().intent().intent({ thread: "D", setpoint: undefined, needs: ["T"] }).evidence(H1).verify(H1).timeout().drift(H1).evidence(H2).verify(H2).ok(H2).drift(H2);
    expect(oneByOne(l.events)).toEqual(foldThreads(l.events));
  });
});

describe("the planner", () => {
  const proof = (head) => ({ branch: "wt/t-a1", head, tier: "standard", stats: {}, changedFiles: ["src/a.js"], ts: "2026-01-01T00:00:00Z" });
  const shipped = (head, attempt, l = log().intent({ tier: "L0", owns: ["src/"] })) => l
    .put({ kind: "dispatch", attempt, assignee: { worker: "w", terminal: "w-" + attempt } }).evidence(head, { attempt })
    .put({ kind: "proof", role: "system", attempt, proof: proof(head), evidence: { cmd: "kernel", exit: 0, head, summary: null } })
    .verify(head).put({ kind: "auto_ship_ok", role: "system", attempt, body: "shipped" });
  const state = (l) => goalState(l.goal(), l.at(), !confirmed(l.at(), l.goal()), () => true);

  test("a shipped goal under observation is open at E1, takes no step and holds up its dependent until the ok", () => {
    const l = shipped(H1, "a1").intent({ thread: "D", setpoint: undefined, tier: "L0", owns: ["src/"], needs: ["T"] });
    expect([confirmed(l.at(), l.goal()), energyOf(l.at(), l.goal()), state(l)]).toEqual([false, 1, "observing"]);
    expect(openGoals(foldThreads([...l.events]), foldAutoState(l.events)).map((g) => g.thread)).toEqual(["T", "D"]);
    expect(l.plan()).toEqual({ action: "noop" });
    l.ok(H1);
    expect([energyOf(l.at(), l.goal()), state(l), l.plan()]).toMatchObject([0, "verified", { action: "launch", thread: "D" }]);
  });

  test("drift reopens a shipped goal: it launches again with its dead end instead of resting at E0 or being held", () => {
    const l = shipped(H1, "a1").drift(H1, { dead_end: "no index" });
    expect([confirmed(l.at(), l.goal()), energyOf(l.at(), l.goal())]).toEqual([false, 4]);
    expect(l.goal().attempts).toMatchObject([{ id: "a1", status: "drifted", retired: true, reason: "no index" }]);
    expect(l.plan()).toMatchObject({ action: "launch", thread: "T", phase: "L0->L1" });
    shipped(H2, "a2", l);
    expect([l.at().status, energyOf(l.at(), l.goal()), l.plan()]).toEqual(["OBSERVING:" + s7(H2), 1, { action: "noop" }]);
    l.drift(H2);
    expect(l.plan().action).toBe("noop");
    expect(l.at().status).toBe("BLOCKED:observe_breaker");
  });

  test("a stale drift leaves a shipped goal alone", () => {
    const l = shipped(H1, "a1").evidence(H2, { attempt: "a1" }).verify(H2).ok(H2).drift(H1);
    expect([l.goal().attempts[0].status, l.at().status, energyOf(l.at(), l.goal())]).toEqual(["shipped", "VERIFIED:" + s7(H2), 0]);
  });
});

describe("the view", () => {
  test("OBSERVING is neither settled nor verified on the page, and says so", () => {
    const l = upTo(H1), card = compactThread(l.at(), l.events);
    for (const t of [l.at(), card]) expect([isSettled(t), threadState(t), taskStatus(t).label]).toEqual([false, "unverified", "Observing"]);
    l.ok(H1);
    expect([isSettled(l.at()), taskStatus(compactThread(l.at(), l.events)).label]).toEqual([true, "Verified"]);
  });
  test("a tripped breaker waits in the Inbox with the drift that tripped it as its question", () => {
    const l = upTo(H1).drift(H1).evidence(H2).verify(H2).drift(H2, { dead_end: "lock held" }), card = compactThread(l.at(), l.events);
    expect([isPending(card), card.ask, card.latest.summary, blockedTag(card.blocked_kind)]).toEqual([true, { id: l.events.at(-1).id, body: "missed at " + s7(H2) + " · dead end: lock held" }, "missed at " + s7(H2), "Drifted twice"]);
  });
});

const SEEN = ["--summary", "held for an hour", "--url", "https://dash.test/1"];
const rig = ({ terms = {}, now } = {}) => {
  const file = join(mkdtempSync(join(tmpdir(), "observe-")), "loomr.db"), sent = [];
  const exec = async (cmd) => {
    if (cmd[0] === "git") return spawnExec(cmd);
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: Object.entries(terms).map(([address, status]) => ({ address, state: "live", status })) }), stderr: "" };
    if (cmd[1] === "send") sent.push(cmd.slice(2));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const env = { FEED_FILE: file, FEED_AUTHOR: "lead", HOME: dirname(file), FEED_TERMINAL: "mon" };
  const cli = async (...args) => (await run(args, { env, ...stand(args, exec), stdin: () => "", ...(now ? { now } : {}) })).out;
  const no = async (...args) => { try { await cli(...args); } catch (e) { return [e.exit, e.message]; } return "accepted"; };
  const mark = (terminal) => { mkdirSync(join(dirname(file), "orchestrators"), { recursive: true }); writeFileSync(join(dirname(file), "orchestrators", terminal), JSON.stringify({ terminal, repo: "app", agent: "claude", ts: new Date().toISOString() }) + "\n"); };
  const deliver = async (head, id = "T") => { await cli("reply", id, "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", head, "done"); return cli("verify", "--thread", id, "--", "true"); };
  return { file, env, exec, sent, cli, no, mark, deliver, post: (id = "T", ...more) => cli("post", "--repo", "app", "--title", id, "--thread", id, ...more), thread: async (id = "T") => foldThreads(await readEvents(file)).find((t) => t.thread === id), events: () => readEvents(file) };
};

describe("the command line", () => {
  test("post, verify, observe ok: dependents unlock on the ok, not on the verify", async () => {
    const r = rig();
    await r.post("T", "--setpoint", "p95 under 200ms", "--observe-window", "600"); await r.post("D", "--needs", "T");
    const said = await r.deliver(H1);
    expect(said).toContain("observing T @" + s7(H1));
    expect(said).not.toContain("unlocked");
    expect(await r.cli("show", "T")).toContain("Setpoint: p95 under 200ms · window 600s");
    const out = JSON.parse(await r.cli("observe", "ok", "T", "--head", s7(H1), "--summary", "p95 at 180ms", "--witness", '{"p95_ms":180}', "--url", "https://dash.test/1", "--json"));
    expect(out).toMatchObject({ duplicate: false, thread: "T", head: H1, status: "VERIFIED:" + s7(H1), unlocked: ["D"] });
    expect((await r.events()).at(-1)).toMatchObject({ kind: "observe_ok", role: "orchestrator", head: H1, summary: "p95 at 180ms", witness: { p95_ms: 180 }, url: "https://dash.test/1" });
    expect(JSON.parse(await r.cli("observe", "ok", "T", "--head", H1, ...SEEN, "--json"))).toMatchObject({ id: out.id, duplicate: true, unlocked: [] });
    expect(await r.cli("show", "T")).toContain("⊙ @" + s7(H1) + " · p95 at 180ms · {\"p95_ms\":180} · 🔗 https://dash.test/1");
  });

  test("a head rolled back to is observed again: its earlier ok is not taken for a duplicate", async () => {
    const r = rig();
    await r.post("T", "--setpoint", "no 5xx");
    for (const head of [H1, H2]) { await r.deliver(head); await r.cli("observe", "ok", "T", "--head", head, ...SEEN); }
    await r.deliver(H1);
    expect((await r.thread()).status).toBe("OBSERVING:" + s7(H1));
    expect(await r.cli("observe", "ok", "T", "--head", H1, ...SEEN)).toContain("T is VERIFIED:" + s7(H1));
  });

  test("drift wakes the repo's Lead once below the breaker, and the second head goes to the Inbox instead", async () => {
    const r = rig({ terms: { lead1: "idle" } });
    r.mark("lead1");
    await r.post("T", "--setpoint", "no 5xx"); await r.deliver(H1); r.sent.length = 0;
    expect(await r.cli("observe", "drift", "T", "--head", H1, "--summary", "5xx at 2%", "--dead-end", "retry storm")).toContain("T is STALE\nnotified lead1");
    expect(r.sent).toHaveLength(1);
    expect(JSON.stringify(r.sent[0])).toContain("T observe_drift @" + s7(H1) + " (retry storm)");
    expect(await r.cli("observe", "drift", "T", "--head", H1, "--summary", "still")).toStartWith("dup ");
    expect((await r.thread()).dead_ends.map((d) => d.text)).toEqual(["retry storm"]);
    await r.deliver(H2); r.sent.length = 0;
    expect(await r.cli("observe", "drift", "T", "--head", H2)).toContain("T is BLOCKED:observe_breaker");
    expect(r.sent).toEqual([]);
    expect(await r.thread()).toMatchObject({ blocked_reason: "setpoint missed: no 5xx", blocked_head: H2 });
    expect(await r.cli("ls", "--filter", "blocked")).toContain("T BLOCKED:observe_breaker");
  });

  test("an observation the fold would ignore is refused with exit 2 and never written", async () => {
    const r = rig();
    await r.post("T", "--setpoint", "x"); await r.post("L");
    await r.cli("reply", "T", "--kind", "evidence", "--cmd", "c", "--exit", "0", "--head", H1, "done");
    expect((await r.no("observe", "ok", "T", "--head", H1, ...SEEN))[1]).toContain("not verified at " + s7(H1));
    await r.cli("verify", "--thread", "T", "--", "true"); await r.deliver(H1, "L");
    const n = (await r.events()).length;
    for (const [args, why] of [
      [["ok", "T", "--head", H2, ...SEEN], "stale observation"], [["drift", "T", "--head", H2], "stale observation"], [["ok", "L", "--head", H1, ...SEEN], "no setpoint"], [["ok", "Z", "--head", H1, ...SEEN], "unknown thread"],
      [["maybe", "T", "--head", H1], "ok|drift"], [["ok", "T"], "--head"], [["ok", "T", "--head", "abc123"], "--head"], [["ok", "T", "--head", "../../etc"], "--head"],
      [["ok", "T", "--head", H1, "--dead-end", "x"], "--dead-end"], [["drift", "T", "--head", H1, "--dead-end", "x", "--dead-end", "y"], "--dead-end"], [["ok", "T", "--head", H1, "--role", "worker"], "--role"],
    ]) {
      const [exit, message] = await r.no("observe", ...args);
      expect([args.join(" "), exit, message.includes(why)]).toEqual([args.join(" "), 2, true]);
    }
    expect(await r.events()).toHaveLength(n);
    r.env.LOOMR_OUTBOX = dirname(r.file);
    expect((await r.no("observe", "ok", "T", "--head", H1))[1]).toContain("does not observe its own work");
  });

  test("ok is never empty-handed: without a summary, or without a witness or a url, it exits 2 and writes nothing", async () => {
    const r = rig();
    await r.post("T", "--setpoint", "no 5xx"); await r.deliver(H1);
    const n = (await r.events()).length, ok = ["observe", "ok", "T", "--head", H1], witness = ["--witness", '{"p95_ms":180}'], url = ["--url", "https://dash.test/1"];
    for (const [args, why] of [[[], "needs --summary"], [[...witness, ...url], "needs --summary"], [["--summary", " ", ...url], "--summary is 1 to 500"], [["--summary", "held"], "needs proof"], [["--summary", "held", "--witness", "{}"], "needs proof"], [["--summary", "held", "--url", " "], "--url needs"]]) {
      const [exit, message] = await r.no(...ok, ...args);
      expect([args, exit, message.includes(why)]).toEqual([args, 2, true]);
    }
    expect(await r.events()).toHaveLength(n);
    expect((await r.thread()).status).toBe("OBSERVING:" + s7(H1));
    for (const proof of [witness, url]) {
      const one = rig();
      await one.post("T", "--setpoint", "no 5xx"); await one.deliver(H1);
      expect(await one.cli(...ok, "--summary", "held", ...proof)).toContain("T is VERIFIED:" + s7(H1));
    }
  });

  test("drift stays easy: a dead end alone, or a summary alone, is enough", async () => {
    for (const said of [["--dead-end", "retry storm"], ["--summary", "5xx at 2%"]]) {
      const r = rig();
      await r.post("T", "--setpoint", "no 5xx"); await r.deliver(H1);
      expect(await r.cli("observe", "drift", "T", "--head", H1, ...said)).toContain("T is STALE");
    }
  });

  test("R6: an oversized or non-object witness, a long summary or setpoint, and a bad window are refused", async () => {
    const r = rig();
    await r.post("T", "--setpoint", "x".repeat(500), "--observe-window", "60"); await r.deliver(H1);
    const n = (await r.events()).length, ok = ["observe", "ok", "T", "--head", H1];
    for (const [args, why] of [
      [[...ok, "--witness", JSON.stringify({ a: "x".repeat(2048) })], "2048 bytes"], [[...ok, "--witness", "[1,2]"], "JSON object"], [[...ok, "--witness", '{"rows":[{"email":"a"}]}'], "no array"], [[...ok, "--witness", '{"a":{"b":[1]}}'], "no array"],
      [[...ok, "--witness", '"text"'], "JSON object"], [[...ok, "--witness", "null"], "JSON object"], [[...ok, "--witness", "{"], "not valid JSON"], [[...ok, "--summary", "x".repeat(501)], "--summary"], [[...ok, "--summary", " "], "--summary"],
      ...["x".repeat(501), "", "  "].map((s) => [["post", "--repo", "app", "--title", "N", "--setpoint", s], "--setpoint"]),
      ...["59", "86401", "1.5", "1h", "-60", ""].map((w) => [["post", "--repo", "app", "--title", "N", "--setpoint", "x", "--observe-window", w], "--observe-window"]),
      [["post", "--repo", "app", "--title", "N", "--observe-window", "600"], "--observe-window goes with --setpoint"],
    ]) {
      const [exit, message] = await r.no(...args);
      expect([args.at(-1).slice(0, 40), exit, message.includes(why)]).toEqual([args.at(-1).slice(0, 40), 2, true]);
    }
    expect(await r.events()).toHaveLength(n);
    expect(await r.cli(...ok, "--summary", "x".repeat(500), "--witness", JSON.stringify({ a: "x".repeat(2040) }))).toStartWith("ok ");
  });

  test("R6: the log refuses the same events whoever writes them", () => {
    const base = { thread: "T", repo: "app", author: "x", role: "human" }, seen = { ...base, kind: "observe_ok", head: H1, summary: "s" };
    const bad = [{ ...seen, witness: [1] }, { ...seen, witness: { a: "x".repeat(2048) } }, { ...seen, summary: "x".repeat(501) }, { ...seen, summary: undefined }, { ...seen, head: "abc" }, { ...seen, dead_end: "x" }, { ...base, kind: "progress", body: "b", head: H1 },
      { ...base, kind: "progress", body: "b", setpoint: "x" }, { ...base, kind: "intent", title: "t", setpoint: "x".repeat(501) }, { ...base, kind: "intent", title: "t", setpoint: "x", observe_window_s: 59 }, { ...base, kind: "intent", title: "t", observe_window_s: 60 },
      ...[{ setpoint: " " }, { setpoint: "x", observe_window_s: 60 }].map((o) => ({ ...base, kind: "verify", role: "system", evidence: { cmd: "c", exit: 0, head: H1, summary: null }, ...o })), { ...seen, role: "bot", author: "bot:b" }];
    for (const e of bad) expect(() => makeEvent(e)).toThrow();
    expect(makeEvent(seen)).toMatchObject({ kind: "observe_ok", head: H1 });
  });
});

describe("R5: the window", () => {
  const servers = [];
  afterAll(() => { for (const s of servers) s.stop(true); });
  const waiting = async () => { const r = rig(); await r.post("T", "--setpoint", "no 5xx", "--observe-window", "60"); await r.post("D", "--needs", "T"); await r.deliver(H1); return r; };

  test("it expires only past the window, and only for a thread that has one and is under observation", () => {
    const t = { observing: true, observe_window_s: 60, verified_at: new Date(T0).toISOString() };
    expect([observeExpired(t, T0 + 60_000), observeExpired(t, T0 + 60_001), observeExpired({ ...t, observing: false }, T0 + 1e9), observeExpired({ ...t, observe_window_s: null }, T0 + 1e9)]).toEqual([false, true, false, false]);
  });

  test("an expired window blocks the thread once, passes nothing, and does not ask again after an answer until a new verify", async () => {
    const r = await waiting(), at = Date.parse((await r.thread()).verified_at), late = at + 60_001;
    expect(await tickObserveTimeouts({ file: r.file, now: at + 60_000 })).toEqual([]);
    const wrote = (await Promise.all([1, 2, 3].map(() => tickObserveTimeouts({ file: r.file, now: late })))).flat();
    expect(wrote).toMatchObject([{ kind: "blocked", blocked_kind: "observe_timeout", thread: "T", blocked_head: H1 }]);
    expect(await r.thread()).toMatchObject({ status: "BLOCKED:observe_timeout", observing: false });
    expect((await r.thread("D")).needs_open).toEqual(["T"]);
    await r.cli("reply", "T", "--kind", "reply", "--role", "human", "keep watching");
    expect((await r.thread()).status).toBe("OBSERVING:" + s7(H1));
    expect(await tickObserveTimeouts({ file: r.file, now: late + 60_000 })).toEqual([]);
    await r.cli("verify", "--thread", "T", "--summary", "again", "--", "true");
    const seen = await readEvents(r.file), realMap = seen.map;
    let scans = 0;
    seen.map = function (...args) { scans++; return realMap.apply(this, args); };
    let fired;
    try { fired = await tickObserveTimeouts({ file: r.file, now: Date.parse((await r.thread()).verified_at) + 60_001 }); }
    finally { delete seen.map; }
    expect(scans).toBe(1);
    expect(fired).toHaveLength(1);
    expect(await r.cli("observe", "ok", "T", "--head", H1, ...SEEN)).toContain("unlocked D");
  });

  test("only serve files a timeout", async () => {
    const r = await waiting();
    expect((await r.no("reply", "T", "--kind", "blocked", "--blocked-kind", "observe_timeout", "x"))[1]).toContain("serve alone");
  });

  test("serve ticks it on the real clock and stops with the server", async () => {
    const r = await waiting(), calls = [];
    const s = serve({ port: 0, env: r.env, exec: r.exec, chat: { watch() {}, async close() {} }, nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, autoTickMs: 0, webhookMs: 0, updateMs: 0, observeMs: 5,
      observeTick: (o) => { calls.push(o); return tickObserveTimeouts({ ...o, now: o.now + 61_000 }); } });
    servers.push(s);
    for (let i = 0; i < 300 && (await r.thread()).status !== "BLOCKED:observe_timeout"; i++) await Bun.sleep(10);
    expect((await r.thread()).status).toBe("BLOCKED:observe_timeout");
    expect([calls[0].file, Math.abs(calls[0].now - Date.now()) < 60_000]).toEqual([r.file, true]);
    s.stop(true);
    const n = calls.length;
    await Bun.sleep(40);
    expect(calls).toHaveLength(n);
  });
});

describe("lead discovery", () => {
  test("ORCH_ROLE and ROLE both force-feed --setpoint and loomr observe", () => {
    for (const prompt of [ORCH_ROLE("roubao"), ROLE("roubao")]) {
      expect(prompt).toContain("--setpoint");
      expect(prompt).toContain("loomr observe");
    }
  });

  test("brief surfaces OBSERVING right after LIVE with setpoint and observe hint, omits it when empty, and stays within BRIEF_BYTES", async () => {
    const r = rig();
    await r.post("L");
    expect(await r.cli("brief")).not.toContain("OBSERVING");
    expect(JSON.parse(await r.cli("brief", "--json")).observing).toEqual([]);

    const longSetpoint = "p95 latency under 200ms across all public routes in production";
    await r.post("T", "--setpoint", longSetpoint, "--observe-window", "600");
    await r.deliver(H1, "T");
    await r.cli("post", "--repo", "other", "--title", "O", "--thread", "O", "--setpoint", "zero 5xx");
    await r.cli("reply", "O", "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", H2, "done");
    await r.cli("verify", "--thread", "O", "--", "true");

    const text = await r.cli("brief");
    const lines = text.trimEnd().split("\n");
    const liveIdx = lines.findIndex((l) => l.startsWith("LIVE "));
    expect(lines[liveIdx + 1]).toBe("OBSERVING 2");
    const obsLines = lines.slice(liveIdx + 2, liveIdx + 4);
    const tLine = obsLines.find((l) => l.startsWith("  T "));
    const oLine = obsLines.find((l) => l.startsWith("  O "));
    expect(tLine).toContain(`T @${s7(H1)} app`);
    expect(tLine).toContain("p95 latency under 200ms");
    expect(tLine).toContain(`loomr observe ok|drift T --head ${s7(H1)}`);
    expect(oLine).toBe(`  O @${s7(H2)} other zero 5xx · loomr observe ok|drift O --head ${s7(H2)}`);

    const scoped = await r.cli("brief", "--repo", "app");
    expect(scoped).toContain("OBSERVING 1\n");
    expect(scoped).not.toContain("O @");
    const view = JSON.parse(await r.cli("brief", "--repo", "app", "--json"));
    expect(view.observing).toMatchObject([{ thread: "T", status: "OBSERVING:" + s7(H1), repo: "app", head: H1, setpoint: longSetpoint, observe_window_s: 600 }]);

    await r.cli("observe", "ok", "T", "--head", H1, ...SEEN);
    expect(await r.cli("brief", "--repo", "app")).not.toContain("OBSERVING");

    const big = rig();
    for (let i = 0; i < 40; i++) {
      const head = String(i + 10).padStart(2, "0").repeat(20);
      await big.post("OBS-" + i, "--setpoint", "x".repeat(120));
      await big.deliver(head, "OBS-" + i);
    }
    const capped = await big.cli("brief");
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(BRIEF_BYTES);
    expect(capped).toContain("OBSERVING 40\n");
    expect(capped).toMatch(/\+\d+ more/);
  });
});

describe("the contract's observer", () => {
  const servers = [];
  afterAll(() => { for (const s of servers) s.stop(true); });
  const git = (dir, ...a) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (r.exitCode) throw new Error(r.stderr.toString()); };
  const checkout = (home, observe, name = "app") => {
    const dir = join(realpathSync(home), name);
    mkdirSync(join(dir, dirname(CONTRACT_PATH)), { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    const commit = (file = CONTRACT_PATH, text = null) => {
      if (text !== null) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); }
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "c");
      const r = Bun.spawnSync(["git", "-C", dir, "rev-parse", "HEAD"]);
      if (r.exitCode) throw new Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    const save = (command) => { writeFileSync(join(dir, CONTRACT_PATH), JSON.stringify({ version: 1, critical: [], check: "true", deliver: "true", observe: command })); return commit(); };
    const head = save(observe);
    return { dir, head, save, commit };
  };
  const launcher = (observe = "./scripts/observe.sh") => {
    const r = rig(), app = checkout(r.env.HOME, observe), spawned = [];
    const env = { ...r.env, PATH: "/usr/bin:/bin", HC_TERMINAL_ID: "t42", REX_BLOCK: "b7" };
    const marks = () => kvKeys(r.file, "observe_launched");
    const tick = (o = {}) => tickObserveLaunch({ file: r.file, repos: async (repo) => (repo === "app" ? app.dir : null), env, spawn: (cmd, opts) => { spawned.push({ cmd, ...opts, marks: marks() }); }, ...o });
    return { ...r, app, spawned, marks, tick, env };
  };

  test("it starts once per verified head, in the checkout, marked first, with the thread's facts and no Lead identity", async () => {
    const r = launcher();
    await r.post("T", "--setpoint", "no 5xx", "--observe-window", "600");
    expect(await r.tick()).toEqual([]);
    await r.deliver(H1);
    const verify = (await r.thread()).verify.id, key = ["T", s7(H1), verify].join(":");
    expect(await r.tick()).toEqual([{ thread: "T", head: H1, verify }]);
    const [{ cmd, cwd, env, detached, marks }] = r.spawned;
    expect([cmd, cwd, detached, marks]).toEqual([["sh", "-c", "./scripts/observe.sh"], r.app.dir, true, [key]]);
    const { HC_TERMINAL_ID, REX_BLOCK, ...plain } = r.env;
    expect(env).toEqual({ ...plain, FEED_FILE: r.file, LOOMR_THREAD: "T", LOOMR_HEAD: H1, LOOMR_SETPOINT: "no 5xx", LOOMR_REPO: "app", LOOMR_OBSERVE_WINDOW_S: "600" });
    expect([HC_TERMINAL_ID, REX_BLOCK]).toEqual(["t42", "b7"]);
    for (let i = 0; i < 3; i++) expect(await r.tick()).toEqual([]);
    expect((await Promise.all([1, 2, 3].map(() => r.tick()))).flat()).toEqual([]);
    expect(r.spawned).toHaveLength(1);
  });

  test("concurrent ticks claim a head once, and a thread without a window gets no window variable", async () => {
    const r = launcher();
    await r.post("T", "--setpoint", "no 5xx"); await r.deliver(H1);
    expect((await Promise.all([1, 2, 3].map(() => r.tick()))).flat()).toHaveLength(1);
    expect(r.spawned).toHaveLength(1);
    expect(r.spawned[0].env).not.toHaveProperty("LOOMR_OBSERVE_WINDOW_S");
  });

  test("a drift starts nothing; the next verified head starts it once more, and a ruling clears the mark", async () => {
    const r = launcher();
    await r.post("T", "--setpoint", "no 5xx"); await r.deliver(H1); await r.tick();
    await r.cli("observe", "drift", "T", "--head", H1);
    expect([await r.tick(), r.marks()]).toEqual([[], []]);
    await r.deliver(H2); await r.tick(); await r.tick();
    expect(r.spawned.map((s) => s.env.LOOMR_HEAD)).toEqual([H1, H2]);
    expect(r.marks()).toEqual([["T", s7(H2), (await r.thread()).verify.id].join(":")]);
    await r.cli("observe", "ok", "T", "--head", H2, ...SEEN);
    expect([await r.tick(), r.marks(), r.spawned.length]).toEqual([[], [], 2]);
  });

  test("an answered timeout goes back under observation without a second start", async () => {
    const r = launcher();
    await r.post("T", "--setpoint", "no 5xx", "--observe-window", "60"); await r.deliver(H1); await r.tick();
    await tickObserveTimeouts({ file: r.file, now: Date.parse((await r.thread()).verified_at) + 60_001 });
    expect((await r.thread()).status).toBe("BLOCKED:observe_timeout");
    expect(await r.tick()).toEqual([]);
    await r.cli("reply", "T", "--kind", "reply", "--role", "human", "keep watching");
    expect((await r.thread()).status).toBe("OBSERVING:" + s7(H1));
    expect([await r.tick(), r.spawned.length]).toEqual([[], 1]);
  });

  test("no command on main, no known checkout or no setpoint starts and marks nothing; a command added later starts it", async () => {
    const r = launcher(null);
    await r.post("T", "--setpoint", "no 5xx"); await r.post("L"); await r.deliver(H1); await r.deliver(H1, "L");
    expect([await r.tick(), await r.tick({ repos: async () => null }), await r.tick({ repos: async () => { throw new Error("no hc"); } }), r.marks()]).toEqual([[], [], [], []]);
    r.app.save("./observe.sh");
    expect((await r.tick()).map((l) => l.thread)).toEqual(["T"]);
  });

  test("a spawn that throws is not retried and does not stop the other threads", async () => {
    const r = launcher(), tried = [], spawn = (_, { env }) => { tried.push(env.LOOMR_THREAD); throw new Error("ENOENT"); };
    for (const id of ["T", "U"]) { await r.post(id, "--setpoint", "no 5xx"); await r.deliver(id === "T" ? H1 : H2, id); }
    await r.tick({ spawn }); await r.tick({ spawn });
    expect(tried.sort()).toEqual(["T", "U"]);
  });

  test("a worker's linked worktree resolves to the main checkout, so its branch never supplies the observer", async () => {
    const r = rig(), app = checkout(r.env.HOME, "./observe.sh"), tree = join(r.env.HOME, "tree");
    git(app.dir, "worktree", "add", "-q", "-b", "wt/x", tree);
    await r.post("T", "--setpoint", "no 5xx");
    seed(r.file, makeEvent({ kind: "dispatch", author: "x", role: "orchestrator", repo: "app", thread: "T", assignee: { worker: "w", terminal: "t9", runtime: "hc", worktree: tree } }));
    expect((await r.thread()).worktree).toBe(tree);
    expect(await checkoutOf({ file: r.file, repo: "app", env: r.env, exec: (cmd) => (cmd[0] === "git" ? spawnExec(cmd) : r.exec(cmd)) })).toBe(app.dir);
  });

  test("end to end: serve starts the repo's own command, whose observe ok turns OBSERVING into VERIFIED", async () => {
    const r = rig(), home = r.env.HOME, bin = join(home, "bin"), out = join(home, "launches");
    mkdirSync(bin);
    writeFileSync(join(bin, "loomr"), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "../cli/main.js")}" "$@"\n`, { mode: 0o755 });
    writeFileSync(join(bin, "hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const app = checkout(home, 'echo "$PWD|${HC_TERMINAL_ID-none}|${REX_BLOCK-none}" >> "$HOME/launches"; loomr observe ok "$LOOMR_THREAD" --head "$LOOMR_HEAD" --summary "auto" --witness \'{"ok":true}\'');
    await r.post("T", "--setpoint", "no 5xx"); await r.post("D", "--needs", "T"); await r.deliver(H1);
    expect((await r.thread()).status).toBe("OBSERVING:" + s7(H1));
    const s = serve({ port: 0, env: { ...r.env, PATH: bin + ":" + process.env.PATH, LOOM_NO_NOTIFY: "1", HC_TERMINAL_ID: "t42", REX_BLOCK: "b7" }, exec: (cmd) => (cmd[0] === "git" ? spawnExec(cmd) : r.exec(cmd)), chat: { watch() {}, async close() {} },
      nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, autoTickMs: 0, webhookMs: 0, updateMs: 0, observeMs: 10 });
    servers.push(s);
    for (let i = 0; i < 800 && !(await r.thread()).status.startsWith("VERIFIED"); i++) await Bun.sleep(10);
    expect(await r.thread()).toMatchObject({ status: "VERIFIED:" + s7(H1), observing: false, observed_ok_head: H1 });
    expect((await r.events()).at(-1)).toMatchObject({ kind: "observe_ok", summary: "auto", witness: { ok: true }, terminal: "mon" });
    expect((await r.thread("D")).needs_open).toEqual([]);
    await Bun.sleep(60);
    expect(existsSync(out) && readFileSync(out, "utf8")).toBe(app.dir + "|none|none\n");
  }, 15_000);

  test("stale liveHead skips claiming and spawning; updated descendant liveHead claims once and spawns", async () => {
    const r = launcher();
    const oldHead = r.app.head;
    const targetHead = r.app.commit("src/feature.js", "export const v = 1;\n");
    const descendantHead = r.app.commit("src/followup.js", "export const v = 2;\n");
    await r.post("T", "--setpoint", "no 5xx");
    await r.deliver(targetHead);
    const verify = (await r.thread()).verify.id, key = ["T", s7(targetHead), verify].join(":");

    expect(await r.tick({ liveHead: oldHead })).toEqual([]);
    expect(r.marks()).toEqual([]);
    expect(r.spawned).toEqual([]);

    expect(await r.tick({ liveHead: descendantHead })).toEqual([{ thread: "T", head: targetHead, verify }]);
    expect(r.marks()).toEqual([key]);
    expect(r.spawned).toHaveLength(1);
    expect(r.spawned[0].env.LOOMR_HEAD).toBe(targetHead);

    expect(await r.tick({ liveHead: descendantHead })).toEqual([]);
    expect(r.spawned).toHaveLength(1);
  });

  test("unrelated repo whose cwd does not contain liveHead is never blocked", async () => {
    const r = launcher();
    const oldHead = r.app.head;
    const targetHead = r.app.commit("src/feature.js", "export const v = 1;\n");
    const roubao = checkout(r.env.HOME, "./scripts/observe.sh", "roubao");
    await r.post("T", "--setpoint", "no 5xx");
    await r.deliver(targetHead, "T");
    await r.cli("post", "--repo", "roubao", "--title", "R", "--thread", "R", "--setpoint", "healthy");
    await r.cli("reply", "R", "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", roubao.head, "done");
    await r.cli("verify", "--thread", "R", "--", "true");

    const launched = await r.tick({
      repos: async (repo) => (repo === "app" ? r.app.dir : repo === "roubao" ? roubao.dir : null),
      liveHead: oldHead,
    });
    expect(launched.map((x) => x.thread)).toEqual(["R"]);
    expect(r.spawned).toHaveLength(1);
    expect(r.spawned[0].cwd).toBe(roubao.dir);
    expect(r.spawned[0].env.LOOMR_HEAD).toBe(roubao.head);
    expect(r.marks()).toEqual([["R", s7(roubao.head), (await r.thread("R")).verify.id].join(":")]);
  });

  test("liveHead === null preserves uncompiled dev/test launch behavior, and serve forwards liveHead", async () => {
    expect(LIVE_HEAD).toBeNull();
    const r = launcher();
    const targetHead = r.app.commit("src/feature.js", "export const v = 1;\n");
    await r.post("T", "--setpoint", "no 5xx");
    await r.deliver(targetHead);
    expect(await r.tick({ liveHead: null })).toHaveLength(1);
    expect(r.spawned).toHaveLength(1);

    const seen = [];
    const s = serve({
      port: 0,
      env: r.env,
      exec: r.exec,
      liveHead: r.app.head,
      chat: { watch() {}, async close() {} },
      nudgeEveryMs: 0,
      notifyFlushMs: 0,
      outlineFlushMs: 0,
      autoTickMs: 0,
      webhookMs: 0,
      updateMs: 0,
      observeMs: 5,
      observeTick: () => [],
      observeLaunch: (o) => { seen.push(o.liveHead); return []; },
    });
    servers.push(s);
    for (let i = 0; i < 200 && seen.length === 0; i++) await Bun.sleep(10);
    s.stop(true);
    expect(seen[0]).toBe(r.app.head);
  });
});

describe("selective triggers", () => {
  const gated = (rules = {}) => {
    const r = rig(), dir = join(realpathSync(r.env.HOME), "app");
    const git = (...a) => { const p = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (p.exitCode) throw new Error(p.stderr.toString()); return p.stdout.toString().trim(); };
    const commit = (files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); } git("add", "-A"); git("commit", "-q", "-m", "c"); return git("rev-parse", "HEAD"); };
    mkdirSync(dir); git("init", "-q", "-b", "main");
    commit({ [CONTRACT_PATH]: JSON.stringify({ version: 1, critical: [], check: "true", deliver: "true", ...rules }), "db/old.sql": "1\n2\n3\n" });
    const evidence = (head, id = "T") => r.cli("reply", id, "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", head, "done");
    const refused = async (why, ...args) => {
      const n = (await r.events()).length, [exit, message] = await r.no(...args);
      expect([exit, message]).toEqual([2, expect.stringContaining(why)]);
      expect(await r.events()).toHaveLength(n);
      return message;
    };
    const pass = ["--", "true"];
    return { ...r, dir, git, commit, evidence, refused, pass, here: ["--repo-dir", dir] };
  };
  const PATHS = { observe_paths: ["db/"] };

  test("post and apply refuse a fan-in of 2 without a setpoint; a repeated need counts once", async () => {
    const r = gated({ observe_fanin: true }), apply = async (step) => { const plan = join(r.env.HOME, "plan.json"); writeFileSync(plan, JSON.stringify({ repo: "app", steps: [{ id: "a", title: "A", owns: ["a"] }, { id: "b", title: "B", owns: ["b"] }, { id: "c", title: "C", owns: ["c"], ...step }] })); return ["apply", plan, ...r.here]; };
    await r.post("t1"); await r.post("t2");
    await r.refused("observe_fanin: true", "post", "--repo", "app", "--title", "F", "--needs", "t1,t2", ...r.here);
    await r.refused("no setpoint on step c: observe_fanin: true", ...(await apply({ needs: ["a", "b"] })));
    await r.post("one", "--needs", "t1,t1", ...r.here);
    expect((await r.events()).at(-1).needs).toEqual(["t1"]);
    await r.post("two", "--needs", "t1,t2", "--setpoint", "no 5xx", ...r.here);
    await r.cli(...(await apply({ needs: ["a", "a"] })));
    await r.cli(...(await apply({ needs: ["a", "b"], setpoint: "no 5xx" })));
  });

  test("post and apply refuse owns that hit observe_paths without a setpoint, declared by flag or in the body", async () => {
    const r = gated(PATHS), plan = join(r.env.HOME, "plan.json");
    await r.refused("observe_paths covers db/x.sql", "post", "--repo", "app", "--title", "F", "--owns", "src/,db/x.sql", ...r.here);
    await r.refused("observe_paths covers db/x.sql", "post", "--repo", "app", "--title", "F", "--body", "OWNS:\n- db/x.sql", ...r.here);
    writeFileSync(plan, JSON.stringify({ repo: "app", steps: [{ id: "a", title: "A", owns: ["src/"] }, { id: "b", title: "B", owns: ["db/x.sql"] }] }));
    await r.refused("no setpoint on step b: observe_paths covers db/x.sql", "apply", plan, ...r.here);
    await r.post("T", "--owns", "src/", ...r.here);
  });

  test("verify reads git, not the thread: an earlier commit, a rename, a merge or a repo-wide verify that hits observe_paths is refused", async () => {
    const r = gated(PATHS);
    await r.post(); await r.post("U");
    r.git("checkout", "-q", "-b", "wt/t"); r.commit({ "db/x.sql": "1" });
    const two = r.commit({ "README.md": "x" });
    await r.evidence(two); await r.evidence(two, "U");
    expect(await r.thread()).toMatchObject({ owns: null, changed_files: [], setpoint: null });
    const said = await r.refused("touches observe_paths", "verify", "--thread", "T", ...r.pass);
    for (const part of ["db/x.sql", "Revert", "--setpoint"]) expect(said).toContain(part);
    expect(said).not.toContain("README.md");
    expect(await r.refused("db/x.sql", "verify", "--repo", "app", "--head", two, ...r.pass)).toContain("T, U has no setpoint");
    r.git("checkout", "-q", "main"); r.git("merge", "-q", "--no-ff", "-m", "m", "wt/t");
    const merged = r.git("rev-parse", "HEAD");
    await r.evidence(merged);
    await r.refused("db/x.sql", "verify", "--thread", "T", ...r.pass);
    r.git("mv", "db/old.sql", "old.sql");
    const moved = r.commit({});
    await r.evidence(moved);
    await r.refused("db/old.sql", "verify", "--thread", "T", ...r.pass);
    await r.refused("nothing ran", "verify", "--thread", "T", "--", "touch", join(r.env.HOME, "ran"));
    expect(existsSync(join(r.env.HOME, "ran"))).toBe(false);
  });

  test("a thread that delivers the head while its verify runs is held to the same rule: nothing is written", async () => {
    const r = gated(PATHS);
    await r.post("T", "--setpoint", "no 5xx"); await r.post("U");
    const late = `env 'FEED_FILE=${r.file}' FEED_LIVE= LOOM_NO_NOTIFY=1 '${process.execPath}' '${join(import.meta.dir, "../cli/main.js")}' reply U --kind evidence --role worker --cmd check --exit 0 --head "$LOOMR_HEAD" done`;
    r.commit({ [CONTRACT_PATH]: JSON.stringify({ version: 1, critical: [], check: late, deliver: "true", ...PATHS }) });
    r.git("checkout", "-q", "-b", "wt/t");
    const head = r.commit({ "db/x.sql": "1" });
    await r.evidence(head);
    expect(await r.no("verify", "--repo", "app", "--head", head)).toEqual([2, expect.stringMatching(/^verify refused, nothing was written: [0-9a-f]{7} touches observe_paths and U has no setpoint: db\/x\.sql/)]);
    expect((await r.events()).map((e) => [e.kind, e.thread])).toEqual([["intent", "T"], ["intent", "U"], ["evidence", "T"], ["evidence", "U"]]);
  });

  test("a clean head passes, and so does a branch that only merged a main whose own commits hit observe_paths", async () => {
    const r = gated(PATHS);
    await r.post(); await r.post("U");
    r.git("checkout", "-q", "-b", "wt/t");
    const clean = r.commit({ "src/a.js": "1" });
    r.git("checkout", "-q", "main"); r.commit({ "db/main.sql": "1" });
    r.git("checkout", "-q", "wt/t"); r.git("merge", "-q", "-m", "m", "main");
    for (const [head, id] of [[clean, "T"], [r.git("rev-parse", "HEAD"), "U"]]) { await r.evidence(head, id); await r.cli("verify", "--thread", id, ...r.pass); expect((await r.thread(id)).status).toBe("VERIFIED:" + s7(head)); }
    r.commit({ "db/late.sql": "1" }); r.git("merge", "-q", "--no-edit", "main");
    await r.evidence(r.git("rev-parse", "HEAD"));
    await r.refused("db/late.sql", "verify", "--thread", "T", ...r.pass);
  });

  test("verify fails closed when git, the checkout or the contract cannot tell; a file's digest is no commit", async () => {
    const r = gated(PATHS), plan = join(r.env.HOME, "report.txt");
    await r.post(); await r.evidence(H1);
    await r.refused("cannot be read in " + r.dir, "verify", "--thread", "T", ...r.pass);
    await r.refused("--repo-dir is not a checkout of app", "verify", "--thread", "T", "--repo-dir", join(r.env.HOME, "gone"), ...r.pass);
    writeFileSync(plan, "x");
    await r.post("F"); await r.cli("reply", "F", "--kind", "evidence", "--file", plan, "done");
    await r.cli("verify", "--thread", "F", "--file", plan);
    expect((await r.thread("F")).verified).toBe(true);
    r.commit({ [CONTRACT_PATH]: "{" });
    await r.refused("observe_paths cannot be read", "verify", "--thread", "T", ...r.pass);
  });

  test("verify --setpoint starts the observation, holds dependents, and a rework after drift needs no second one", async () => {
    const r = gated(PATHS);
    await r.post(); await r.post("D", "--needs", "T");
    r.git("checkout", "-q", "-b", "wt/t");
    const one = r.commit({ "db/x.sql": "1" });
    await r.evidence(one);
    for (const s of [" ", "x".repeat(501)]) await r.refused("--setpoint", "verify", "--thread", "T", "--setpoint", s, ...r.pass);
    expect(await r.cli("verify", "--thread", "T", "--setpoint", " no 5xx ", ...r.pass)).toContain("observing T @" + s7(one));
    expect((await r.events()).at(-1)).toMatchObject({ kind: "verify", setpoint: "no 5xx" });
    expect(await r.thread()).toMatchObject({ status: "OBSERVING:" + s7(one), setpoint: "no 5xx" });
    expect((await r.thread("D")).needs_open).toEqual(["T"]);
    await r.cli("observe", "drift", "T", "--head", one, "--summary", "5xx at 2%");
    const next = r.commit({ "db/x.sql": "2" });
    await r.evidence(next); await r.cli("verify", "--thread", "T", ...r.pass);
    expect(await r.thread()).toMatchObject({ status: "OBSERVING:" + s7(next), setpoint: "no 5xx" });
    expect((await r.thread("D")).needs_open).toEqual(["T"]);
    await r.cli("observe", "ok", "T", "--head", next, ...SEEN);
    expect((await r.thread("D")).needs_open).toEqual([]);
  });

  test("a verify's setpoint reaches only the threads it names, and never replaces an intent's", () => {
    const l = log().intent().intent({ thread: "B", setpoint: undefined }).intent({ thread: "O", setpoint: undefined }).evidence(H1).evidence(H1, { thread: "B" }).evidence(H2, { thread: "O" }).verify(H1, { setpoint: "queue drains" });
    expect(["T", "B", "O"].map((id) => l.at(id).setpoint)).toEqual(["p95 under 200ms", "queue drains", null]);
    expect(oneByOne(l.events)).toEqual(foldThreads(l.events));
  });
});
