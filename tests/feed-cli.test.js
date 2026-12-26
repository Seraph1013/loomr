import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync, existsSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeEvent, appendEvent, readEvents, readThreads, INLINE_BYTES } from "../cli/ledger.js";
import { reduceThreads, foldThreads } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { briefView, formatBrief, unlockedBy, BRIEF_BYTES } from "../cli/commands.js";
import { pidPath, buildDeltaDigest } from "../cli/notify-queue.js";
import { closeDb } from "../cli/db.js";
import { change, queued, rows, seed as put } from "./store-fixture.js";
import { stand } from "./verify-fixture.js";
import { makeRuntime, runtimeOf, spawnExec } from "../cli/runtime.js";
import { worktreeGuard } from "../cli/retire.js";
import { convertBoard } from "../cli/import-sample.js";
import * as panel from "../core/view.js";
import { OPEN, launchedArgv } from "./launch-fixture.js";

const SRC = join(import.meta.dir, "../cli/main.js");
const tempFile = () => join(mkdtempSync(join(tmpdir(), "feed-")), "loomr.db");

const listing = { hc: (live) => ({ terminals: live.map((address) => ({ address, state: "live" })).concat([{ address: "tdead", state: "finished" }]) }), rex: (live) => ({ blocks: live.map((block_id) => ({ block_id })) }) };
function fakeRuntimes(live = { hc: [], rex: [] }) {
  const calls = [];
  const exec = async (cmd) => {
    calls.push(cmd);
    const rex = cmd[1] === "block";
    if (cmd.includes("ls")) return { code: 0, stdout: JSON.stringify(rex ? listing.rex(live.rex) : listing.hc(live.hc)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { live, calls, exec };
}

async function feed(file, args, { live, author = "orch", terminal = "t1", input = "", exec = fakeRuntimes().exec, now } = {}) {
  const env = { FEED_FILE: file, FEED_AUTHOR: author, FEED_TERMINAL: terminal, LOOMR_NO_SANDBOX: "1", ...(live === undefined ? {} : { FEED_LIVE: live }) };
  try {
    const { code, out } = await run(args, { env, ...stand(args, exec), stdin: () => input, ...(now === undefined ? {} : { now }) });
    return { code, out, err: "" };
  } catch (err) {
    return { code: err.exit ?? 2, out: "", err: err.message };
  }
}

const idOf = (r) => r.out.split(" ")[1];
const lines = (file) => rows(file, "SELECT payload FROM events ORDER BY seq").map((r) => r.payload);

async function seed(file) {
  await feed(file, ["post", "--repo", "nawaban", "--title", "Parent work", "--thread", "P"]);
  await feed(file, ["post", "--repo", "nawaban", "--title", "Child work", "--thread", "C", "--parent", "P", "--needs", "P", "--body", "-"], { input: "full spec\nline 2" });
  await feed(file, ["dispatch", "C", "--worker", "w1", "--terminal", "t9", "--accept", "tests green"]);
}

test("post, dispatch, reply and verify write explicit events that ls, ls --json and show render", async () => {
  const file = tempFile();
  await seed(file);
  const reply = await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "--summary", "9 pass", "done"], { author: "w1", terminal: "t9" });
  expect(reply.code).toBe(0);
  expect((await feed(file, ["verify", "--repo", "nawaban", "--head", "abc1234", "--summary", "PASS", "--", "true"])).code).toBe(0);

  const events = (await readEvents(file));
  expect(events.map((e) => e.role + "/" + e.kind)).toEqual(["orchestrator/intent", "orchestrator/intent", "orchestrator/dispatch", "worker/evidence", "system/verify"]);
  expect(events[2].assignee).toEqual({ worker: "w1", terminal: "t9", runtime: "hc" });
  expect(events[3].evidence).toEqual({ cmd: "bun test", exit: 0, head: "abc1234def", summary: "9 pass" });
  expect(events[1].body).toBe("full spec\nline 2");
  for (const e of events) expect(Object.keys(e)).toHaveLength(19);

  const ls = (await feed(file, ["ls"], { live: "" })).out.trim().split("\n");
  expect(ls[0]).toBe("2 threads · blocked 0 · live 0 · open 0");
  expect(ls.slice(1).sort()).toEqual(["C VERIFIED:abc1234 nawaban ^P needs:P✓ v:abc1234✓ now Child work", "P VERIFIED:children nawaban v:abc1234✓ now Parent work"]);

  const [p, c] = JSON.parse((await feed(file, ["ls", "--json"], { live: "" })).out).sort((a, b) => a.thread.localeCompare(b.thread)).reverse();
  expect(c).toMatchObject({ thread: "C", status: "VERIFIED:abc1234", parent_thread: "P", needs: ["P"], needs_open: [], blocked_kind: null, terminal: "t9", runtime: "hc", verified: true });
  expect(p).toMatchObject({ thread: "P", children: ["C"], status: "VERIFIED:children", verified: true, shell: true });

  const show = (await feed(file, ["show", "C"], { live: "" })).out;
  expect(show).toContain("[lead/dispatch] orch@t1 → w1@t9\n  tests green");
  expect(show).toContain("[worker/evidence] w1@t9\n  done\n  ⊢ $ bun test · exit 0 · @abc1234 · 9 pass");
  const view = JSON.parse((await feed(file, ["show", "C", "--json"], { live: "" })).out);
  expect(view.events).toHaveLength(3);
  expect(view.cursor).toBe(events[3].id);
});

test("show --since prints only events after the cursor and rejects foreign cursors", async () => {
  const file = tempFile();
  await seed(file);
  const first = idOf(await feed(file, ["reply", "C", "--kind", "progress", "step one"]));
  await feed(file, ["reply", "C", "--kind", "decision", "--role", "orchestrator", "go with B"]);
  const delta = (await feed(file, ["show", "C", "--since", first], { live: "" })).out;
  expect(delta).not.toMatch(/step one|full spec/);
  expect(delta).toContain("[lead/decision] orch@t1\n  go with B");
  const last = delta.trim().split("\n").at(-1).split(" ")[1];
  expect((await feed(file, ["show", "C", "--since", last], { live: "" })).out).toContain("no events after");
  const parentEvent = (await readEvents(file)).find((e) => e.thread === "P").id;
  expect((await feed(file, ["show", "C", "--since", parentEvent], { live: "" })).code).toBe(2);
});

test("24 concurrent processes: same idempotency key lands once, distinct keys all land, every row whole", async () => {
  const file = tempFile();
  await seed(file);
  const filler = makeEvent({ thread: "P", repo: "nawaban", author: "w", role: "worker", kind: "progress", body: "filler" });
  put(file, Array.from({ length: 20000 }, (_, i) => ({ ...filler, id: "f" + i })));
  const before = lines(file).length;
  const spawnOne = (args) => Bun.spawn(["bun", SRC, ...args], { env: { ...process.env, FEED_FILE: file, FEED_LIVE: "", FEED_AUTHOR: "w" }, stdout: "pipe", stderr: "pipe" });
  const procs = [
    ...Array.from({ length: 12 }, () => spawnOne(["reply", "C", "--kind", "progress", "--idempotency-key", "race", "same"])),
    ...Array.from({ length: 12 }, (_, i) => spawnOne(["reply", "C", "--kind", "progress", "--idempotency-key", "d" + i, "n" + i])),
  ];
  const codes = await Promise.all(procs.map((p) => p.exited));
  const outs = await Promise.all(procs.map((p) => new Response(p.stdout).text()));
  expect(new Set(codes)).toEqual(new Set([0]));
  expect(outs.slice(0, 12).filter((o) => o.startsWith("ok ")).length).toBe(1);
  expect(new Set(outs.slice(0, 12).map((o) => o.split(" ")[1])).size).toBe(1);
  const after = lines(file);
  expect(after.length).toBe(before + 13);
  for (const line of after) JSON.parse(line);
  expect((await readEvents(file)).filter((e) => e.idempotency_key === "race")).toHaveLength(1);
});

test("a writer waits while another process holds the write lock, and a writer killed mid-transaction leaves nothing behind", async () => {
  const file = tempFile();
  await seed(file);
  const holder = `import { Database } from "bun:sqlite";
const db = globalThis.held = new Database(process.argv[2]);
db.run("BEGIN IMMEDIATE");
db.run("INSERT INTO events(id, ts, repo, kind, role, payload) VALUES ('torn', 't', 'r', 'progress', 'worker', '{')");
console.log("held");
setInterval(() => {}, 1e3);`, script = join(dirname(file), "hold.mjs");
  writeFileSync(script, holder);
  const hold = Bun.spawn(["bun", script, file], { cwd: dirname(file), stdout: "pipe" });
  expect(new TextDecoder().decode((await hold.stdout.getReader().read()).value)).toBe("held\n");
  const child = Bun.spawn(["bun", SRC, "reply", "C", "--kind", "progress", "waited"], { env: { ...process.env, FEED_FILE: file, FEED_LIVE: "" } });
  await Bun.sleep(400);
  expect([child.exitCode, lines(file).length]).toEqual([null, 3]);
  hold.kill("SIGKILL");
  expect(await child.exited).toBe(0);
  expect((await readEvents(file)).slice(3).map((e) => e.body)).toEqual(["waited"]);
  expect((await feed(file, ["reply", "C", "--kind", "progress", "after torn"])).code).toBe(0);
  expect((await readEvents(file)).at(-1).body).toBe("after torn");
});

test("the store refuses a second event under one id or one idempotency key, so output never repeats", async () => {
  const file = tempFile(), e = makeEvent({ thread: "X", repo: "r", author: "a", role: "orchestrator", kind: "intent", title: "x", idempotency_key: "k" });
  put(file, e);
  for (const twin of [{ ...e, id: "other" }, { ...e, idempotency_key: null }, e]) expect(() => put(file, twin)).toThrow("UNIQUE constraint failed");
  expect(await readEvents(file)).toEqual([e]);
});

test("dispatch refuses to collide with a live hc terminal, lets --force take over, and frees the thread once the terminal exits", async () => {
  const file = tempFile();
  await seed(file);
  const rt = fakeRuntimes({ hc: ["t9"], rex: [] });
  const busy = await feed(file, ["dispatch", "C", "--worker", "w2", "--terminal", "t10", "--accept", "again"], { exec: rt.exec });
  expect(busy.code).toBe(1);
  expect(busy.err).toBe("busy: C is held by live hc terminal t9 (worker w1); --force takes it over");
  expect((await readEvents(file)).filter((e) => e.kind === "dispatch")).toHaveLength(1);
  expect(rt.calls).toEqual([["hc", "ls", "--json"]]);

  const forced = await feed(file, ["dispatch", "C", "--worker", "w2", "--terminal", "t10", "--force", "--accept", "take over"], { exec: rt.exec });
  expect(forced.code).toBe(0);

  rt.live.hc = [];
  expect((await feed(file, ["dispatch", "C", "--worker", "w3", "--terminal", "block:abc", "--accept", "rex now"], { exec: rt.exec })).code).toBe(0);
  expect((await readEvents(file)).at(-1).assignee).toEqual({ worker: "w3", terminal: "block:abc", runtime: "rex" });

  rt.live.rex = ["block:abc"];
  const rexBusy = await feed(file, ["dispatch", "C", "--worker", "w4", "--terminal", "t11", "--accept", "x"], { exec: rt.exec });
  expect(rexBusy.code).toBe(1);
  expect(rexBusy.err).toContain("live rex terminal block:abc");
  expect(rt.calls.at(-1)).toEqual([expect.stringMatching(/rex$/), "block", "ls", "--json"]);
});

test("ls asks only the runtimes that own a dispatched terminal and shows LIVE from them", async () => {
  const file = tempFile();
  await seed(file);
  const rt = fakeRuntimes({ hc: ["t9"], rex: [] });
  const out = (await feed(file, ["ls"], { exec: rt.exec })).out;
  expect(out).toContain("\nC LIVE:t9 nawaban");
  expect(rt.calls).toEqual([["hc", "ls", "--json"]]);
  const quiet = fakeRuntimes();
  await feed(file, ["ls"], { live: "", exec: quiet.exec });
  expect(quiet.calls).toEqual([]);
});

test("hc and rex adapters parse live terminals, send text, and a missing runtime is unknown, not empty", async () => {
  const rt = fakeRuntimes({ hc: ["t1"], rex: ["block:1"] });
  const hc = makeRuntime("hc", { env: {}, exec: rt.exec });
  const rex = makeRuntime("rex", { env: { REX_BIN: "/x/rex" }, exec: rt.exec });
  expect(await hc.liveTerminals()).toEqual(["t1"]);
  expect(await hc.isLive("tdead")).toBe(false);
  expect(await rex.liveTerminals()).toEqual(["block:1"]);
  expect(await hc.send("t1", "hi")).toEqual({ ok: true, note: null });
  expect(await rex.send("block:1", "hi")).toEqual({ ok: true, note: null });
  expect(rt.calls.slice(-3)).toEqual([["hc", "send", "t1", "hi"], ["/x/rex", "send", "-b", "block:1", "hi"], ["/x/rex", "send-key", "-b", "block:1", "enter"]]);

  const missing = makeRuntime("hc", { env: {}, exec: async () => { throw new Error("ENOENT: hc"); } });
  await expect(missing.liveTerminals()).rejects.toThrow("hc did not answer: ENOENT: hc");
  expect(await missing.send("t1", "x")).toEqual({ ok: false, note: "ENOENT: hc" });
  const refused = makeRuntime("hc", { env: {}, exec: async () => ({ code: 11, stdout: "", stderr: "error: t1 has finished\nmore" }) });
  expect(await refused.send("t1", "x")).toEqual({ ok: false, note: "error: t1 has finished" });

  expect(runtimeOf("t7")).toBe("hc");
  expect(runtimeOf("block:01a2")).toBe("rex");
  expect(runtimeOf("t7", "rex")).toBe("rex");
  expect(() => runtimeOf("t7", "tmux")).toThrow(/runtime must be/);
});

test("feed send routes through the runtime and exits 1 with the runtime's reason on failure", async () => {
  const file = tempFile();
  const rt = fakeRuntimes();
  expect((await feed(file, ["send", "block:9", "<hc> hello"], { exec: rt.exec })).out).toBe("sent rex block:9\n");
  expect((await feed(file, ["send", "t3", "--runtime", "hc", "-"], { exec: rt.exec, input: "<loomr> from stdin" })).out).toBe("sent hc t3\n");
  expect(rt.calls.at(-1)).toEqual(["hc", "send", "t3", "<loomr> from stdin"]);
  const bad = await feed(file, ["send", "t3", "<hc> x"], { exec: async () => ({ code: 11, stdout: "", stderr: "error: t3 has finished" }) });
  expect(bad).toMatchObject({ code: 1, err: "send to hc t3 failed: error: t3 has finished" });
  expect((await feed(file, ["send", "t3", "--runtime", "tmux", "<hc> x"])).code).toBe(2);
});

test("send refuses an agent message without an <hc>/<loomr> envelope (exit 2, runtime never called); envelopes and --raw go through", async () => {
  const file = tempFile(), rt = fakeRuntimes();
  for (const text of ["hello", "  please rebase", "<hcx> nope", "x <hc> late"]) {
    const res = await feed(file, ["send", "t3", text], { exec: rt.exec });
    expect([text, res.code, res.err]).toEqual([text, 2, "refused: agent-to-agent message must start with <hc> or <loomr> (pass --raw for raw input)"]);
  }
  expect((await feed(file, ["send", "t3", "-"], { exec: rt.exec, input: "from stdin" })).code).toBe(2);
  expect(rt.calls).toEqual([]);
  for (const text of ["<hc> rebase", "<hc from=t2> x", "  <loomr> T1 decision: B", "<LOOMR>x"]) expect((await feed(file, ["send", "t3", text], { exec: rt.exec })).out).toBe("sent hc t3\n");
  expect((await feed(file, ["send", "--raw", "t3", "plain human text"], { exec: rt.exec })).out).toBe("sent hc t3\n");
  expect(rt.calls.filter((c) => c[1] === "send").map((c) => c[3])).toEqual(["<hc> rebase", "<hc from=t2> x", "  <loomr> T1 decision: B", "<LOOMR>x", "plain human text"]);
});

test("VERIFIED is a fact about a head: later verifies of other heads keep it, a later failing verify of the same head drops it", () => {
  const intent = (thread, repo, needs = []) => makeEvent({ thread, repo, author: "o", role: "orchestrator", kind: "intent", title: thread, needs });
  const ev = (thread, repo, head) => makeEvent({ thread, repo, author: "w", role: "worker", kind: "evidence", body: "x", evidence: { cmd: null, exit: null, head, summary: "commit" } });
  const verify = (repo, head, exit) => makeEvent({ thread: null, repo, author: "ci", role: "system", kind: "verify", evidence: { cmd: "check", exit, head, summary: null } });
  const status = (events) => Object.fromEntries(reduceThreads(events).map((t) => [t.thread, t.status]));
  const base = [intent("A", "alpha"), intent("B", "beta"), intent("N", "alpha", ["A"]), ev("A", "alpha", "aaaaaaa1"), ev("B", "beta", "bbbbbbb1")];

  expect(status([...base, verify("alpha", "aaaaaaa", 0)])).toEqual({ A: "VERIFIED:aaaaaaa", B: "OPEN", N: "OPEN" });
  expect(status([...base, verify("alpha", "aaaaaaa", 0), verify("alpha", "ccccccc", 0)])).toEqual({ A: "VERIFIED:aaaaaaa", B: "OPEN", N: "OPEN" });
  expect(status([...base, verify("alpha", "aaaaaaa", 0), verify("alpha", "aaaaaaa1", 1)])).toEqual({ A: "STALE", B: "OPEN", N: "OPEN" });
  expect(status([...base, verify("alpha", "ccccccc", 0)]).A).toBe("STALE");
  expect(reduceThreads([...base, verify("alpha", "aaaaaaa", 0)]).find((t) => t.thread === "N").needs_open).toEqual([]);
  expect(reduceThreads(base).find((t) => t.thread === "N").needs_open).toEqual(["A"]);
  const foreign = [intent("A", "alpha"), makeEvent({ thread: "A", repo: "gamma", author: "w", role: "worker", kind: "evidence", evidence: { cmd: null, exit: null, head: "ddddddd", summary: null } }), verify("alpha", "eeeeeee", 0)];
  expect(status(foreign).A).toBe("OPEN");
});

test("status precedence: blocked clears on a non-system reply, live needs a live terminal, a gone terminal is STALE", async () => {
  const file = tempFile();
  await seed(file);
  await feed(file, ["reply", "C", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "A or B?"]);
  const ls = async (live, filter = "all") => (await feed(file, ["ls", "--filter", filter], { live })).out;
  expect(await ls("t9")).toMatch(/\nC BLOCKED:awaiting_approval .*⟂ A or B\?/);
  expect(await ls("", "blocked")).toMatch(/^1 threads/);
  await appendEvent(file, null, () => makeEvent({ thread: "C", repo: "nawaban", author: "sys", role: "system", kind: "progress", body: "heartbeat" }));
  expect(await ls("t9")).toContain("C BLOCKED:awaiting_approval");
  await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "B"]);
  expect(await ls("t9")).toContain("C LIVE:t9");
  expect(await ls("t9", "live")).toMatch(/^1 threads/);
  expect(await ls("")).toContain("C STALE nawaban ^P needs:P✗ @t9");
});

test("schema rejects guessed or inconsistent fields, and close no longer exists", async () => {
  const ok = { thread: "T", repo: "r", author: "a", role: "worker", kind: "reply", body: "x" };
  expect(() => makeEvent({ ...ok, kind: "close" })).toThrow(/kind must be/);
  expect(() => makeEvent({ ...ok, resolution: "done" })).toThrow(/unknown fields/);
  expect(() => makeEvent({ ...ok, kind: "blocked" })).toThrow(/blocked_kind/);
  expect(() => makeEvent({ ...ok, blocked_kind: "needs_input" })).toThrow(/blocked_kind/);
  expect(() => makeEvent({ ...ok, title: "x" })).toThrow(/title/);
  expect(() => makeEvent({ ...ok, role: "robot" })).toThrow(/role/);
  const bot = { ...ok, role: "bot", author: "bot:grok", terminal: null };
  expect(makeEvent(bot).role).toBe("bot");
  expect(() => makeEvent({ ...ok, role: "bot" })).toThrow(/bot:<id>/);
  expect(() => makeEvent({ ...bot, terminal: "t39x" })).toThrow(/bot:<id>/);
  expect(() => makeEvent({ ...bot, kind: "evidence", evidence: { cmd: "c", exit: 0, head: "h" } })).toThrow(/a bot writes/);
  for (const field of [{ approval_of: "e1" }, { approved_head: "abc" }]) expect(() => makeEvent({ ...bot, ...field })).toThrow(/only a human approves/);
  expect(() => makeEvent({ ...bot, kind: "intent", title: "x", tier: "L1" })).toThrow(/carries no tier/);
  expect(() => makeEvent({ ...ok, evidence: { cmd: "x" } })).toThrow(/evidence/);
  expect(() => makeEvent({ ...ok, kind: "verify", thread: null })).toThrow(/verify needs evidence/);
  expect(() => makeEvent({ ...ok, needs: ["A"] })).toThrow(/intent events only/);
  expect(() => makeEvent({ ...ok, kind: "dispatch", assignee: { worker: "w", terminal: "t", runtime: "tmux" } })).toThrow(/assignee/);
  const file = tempFile();
  await seed(file);
  for (const args of [["close", "C", "--done"], ["reply", "C", "--kind", "blocked", "x"], ["reply", "NOPE", "--kind", "reply", "x"], ["dispatch", "C", "--worker", "w"],
    ["verify", "--repo", "r", "--head", "h", "--"], ["post", "--repo", "nawaban", "--title", "x", "--needs", "NOPE"],
    ["post", "--repo", "nawaban", "--title", "again", "--thread", "P", "--idempotency-key", "fresh"], ["ls", "--filter", "done"]]) {
    expect((await feed(file, args, { live: "" })).code).toBe(2);
  }
  expect((await feed(file, ["post", "--repo", "nawaban", "--title", "D", "--thread", "D", "--idempotency-key", "dk"])).out).toMatch(/^ok /);
  expect((await feed(file, ["post", "--repo", "nawaban", "--title", "D", "--thread", "D", "--idempotency-key", "dk"])).out).toMatch(/^dup /);
});

test("ls stays one line per thread and under 5KB for 25 long-titled threads, 5 of them blocked", async () => {
  const file = tempFile();
  const events = [];
  for (let i = 0; i < 25; i++) {
    events.push(makeEvent({ thread: "ROUBAO-LONG-THREAD-KEY-" + i, repo: "roubao", author: "o", role: "orchestrator", kind: "intent", title: "生产写入口装机前加固：cancel 未接、锁丢失与过期复查、40001 提示、stdin 上限", parent_thread: i ? "ROUBAO-LONG-THREAD-KEY-0" : null }));
    if (i % 5 === 0) events.push(makeEvent({ thread: "ROUBAO-LONG-THREAD-KEY-" + i, repo: "roubao", author: "w", role: "worker", kind: "blocked", blocked_kind: "needs_input", body: "要读生产：在生产跑一次只读 sayings --audit 数存量命中，批不批？".repeat(3) }));
  }
  put(file, events);
  const out = (await feed(file, ["ls"], { live: "" })).out;
  expect(out.trim().split("\n")).toHaveLength(26);
  expect(Buffer.byteLength(out)).toBeLessThan(5120);
});

test("board import maps roles and kinds from explicit board signals; a completed ticket is a decision, not a state", () => {
  const at = (s) => "2026-12-06T10:00:" + String(s).padStart(2, "0") + ".000Z";
  const by = (profile) => ({ actor: profile ? "local:user:v+" + profile : "local:user:v", principal: "local:user:v", profile });
  const reply = (id, s, text, profile = null) => ({ id, re: 1, createdAt: at(s), text, by: by(profile) });
  const fence = (name, payload) => "```json#nawaban-" + name + "@1\n" + JSON.stringify(payload) + "\n```";
  const events = convertBoard({
    tickets: [{ id: 1, channel: "roubao", createdAt: at(0), text: "# Fix it\nbody", labels: { key: "FIX", parent: "EPIC" }, task: { needs: [9], owner: "local:user:v" }, by: by(null) }],
    replies: [
      reply(2, 1, fence("dispatch", { worker: "fix", terminal: "t5", orchestrator: "t0", accept: "green" }), "agy-1"),
      reply(3, 3, "进展：half"),
      reply(4, 4, fence("decision", { question: "q", verdict: "v", rejected: ["r"], by: "user" })),
      reply(5, 5, fence("link", { kind: "commit", ref: "/Users/v/herdr-spec01@abc1234" })),
      reply(6, 6, fence("ask", { decision: "A?", options: [{ choice: "a", tradeoff: "t", door: "two-way" }] })),
      reply(8, 8, "retire: 收了 t5", "victor"),
      { id: 10, re: 1, createdAt: at(9), text: "PR merged", by: { actor: "github:user:1", principal: "github:user:1", profile: null } },
    ],
    taskEvents: [
      { idx: 20, event_type: "task.claimed", created_at: Date.parse(at(2)), payload: { id: 1, by: by("cc-77") } },
      { idx: 21, event_type: "task.blocked", created_at: Date.parse(at(6)), payload: { id: 1, kind: "awaiting_approval", reason: "A?", by: by(null) } },
      { idx: 22, event_type: "task.completed", created_at: Date.parse(at(7)), payload: { id: 1, result: "merged", by: by("cc-77") } },
    ],
    keysById: new Map([[9, "DEP"]]),
    verify: { id: "v1", ts: at(10), thread: null, repo: "roubao", role: "system", kind: "verify", author: "ci", evidence: { cmd: "check", exit: 0, head: "fff0000", summary: "PASS" } },
  });
  expect(events.map((e) => e.id + ":" + e.role + "/" + e.kind)).toEqual([
    "b1:orchestrator/intent", "b2:orchestrator/dispatch", "b3:worker/progress", "b4:human/decision", "b5:worker/evidence",
    "b6:worker/blocked", "a22:worker/decision", "b8:system/progress", "b10:system/reply", "v1:system/verify",
  ]);
  const [intent, dispatch, , , link, ask, done] = events;
  expect([intent.title, intent.parent_thread, intent.needs]).toEqual(["Fix it", "EPIC", ["DEP"]]);
  expect(dispatch.assignee).toEqual({ worker: "fix", terminal: "t5" });
  expect(dispatch.terminal).toBe("t0");
  expect([link.repo, link.evidence.head]).toEqual(["herdr-spec01", "abc1234"]);
  expect(ask.blocked_kind).toBe("awaiting_approval");
  expect(done.body).toBe("Completed: merged");
  expect(reduceThreads(events).find((t) => t.thread === "FIX").status).toBe("BLOCKED:awaiting_approval");
});

const sha = (data) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
const bigLog = (tag, kb) => Array.from({ length: kb * 16 }, (_, i) => tag + " line " + i + " ok " + "·".repeat(40)).join("\n");

test("a long body lands in one write: the log line keeps a preview and body_ref, and feed body reads back the exact bytes", async () => {
  const file = tempFile();
  await seed(file);
  const log = "验收日志 ✓\n" + bigLog("acceptance", 4) + "\n";
  const r = await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234", "--summary", "pass", "--idempotency-key", "big", "-"], { input: log });
  expect(r.code).toBe(0);
  const line = lines(file).at(-1);
  expect(Buffer.byteLength(line)).toBeLessThan(INLINE_BYTES);
  const e = JSON.parse(line);
  expect(e.body_ref).toEqual({ sha256: sha(log), bytes: Buffer.byteLength(log) });
  expect(e.body.startsWith("验收日志 ✓\nacceptance line 0")).toBe(true);
  expect(e.body.endsWith(" …")).toBe(true);
  expect(rows(file, "SELECT body FROM blobs WHERE sha = ?", sha(log))).toEqual([{ body: log }]);

  const back = await feed(file, ["body", e.id]);
  expect(back.code).toBe(0);
  expect(sha(back.out)).toBe(sha(log));
  expect((await feed(file, ["show", "C"], { live: "" })).out).toContain("⋯ +" + (Buffer.byteLength(log) - Buffer.byteLength(e.body)) + "B · feed body " + e.id);
  expect((await feed(file, ["show", "C", "--full"], { live: "" })).out).toContain("  acceptance line 63 ok");
  expect(JSON.parse((await feed(file, ["show", "C", "--json"], { live: "" })).out).events.at(-1)).toMatchObject({ body: e.body, body_ref: e.body_ref });
  expect(JSON.parse((await feed(file, ["show", "C", "--full", "--json"], { live: "" })).out).events.at(-1).body).toBe(log);
  expect((await feed(file, ["reply", "C", "--kind", "evidence", "--idempotency-key", "big", "-"], { input: log })).out).toBe("dup " + e.id + " C\n");
  expect(lines(file).at(-1)).toBe(line);

  expect(change(file, "UPDATE blobs SET body = ? WHERE sha = ?", log.replace("line 7", "line 8"), sha(log))).toBe(1);
  expect(await feed(file, ["body", e.id])).toMatchObject({ code: 1, err: expect.stringContaining("fails its sha256") });
  expect((await feed(file, ["body", "nope"])).code).toBe(2);
  expect((await feed(file, ["reply", "C", "--kind", "progress", "x".repeat(INLINE_BYTES)])).code).toBe(0);
  expect(JSON.parse(lines(file).at(-1)).body_ref).toBeNull();
});

test("show folds routine history to one line, keeps intent, accept, decisions and the latest events whole, and says how to expand", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "r", "--title", "Long thread", "--thread", "L", "--body", "intent: keep the feed small"]);
  await feed(file, ["dispatch", "L", "--worker", "w", "--terminal", "t9", "--accept", "accept: default show is 60% smaller"]);
  const { body_ref, ...legacy } = makeEvent({ thread: "L", repo: "r", author: "w", role: "worker", kind: "progress", body: bigLog("legacy", 3) });
  put(file, legacy);
  for (let i = 0; i < 8; i++) await feed(file, ["reply", "L", "--kind", "progress", "-"], { input: bigLog("run" + i, 2) });
  await feed(file, ["reply", "L", "--kind", "decision", "--role", "orchestrator", "decision: blobs beside the log"]);
  for (let i = 0; i < 6; i++) put(file, makeEvent({ thread: "L", repo: "r", author: "w", role: "worker", kind: "reply", body: bigLog("inline" + i, 2) }));
  await feed(file, ["reply", "L", "--kind", "progress", "latest: 2 of 3 suites green"]);
  await feed(file, ["reply", "L", "--kind", "blocked", "--blocked-kind", "needs_input", "A or B?"]);

  const events = await readEvents(file);
  expect(events.find((e) => e.id === legacy.id).body_ref).toBeNull();
  const def = (await feed(file, ["show", "L"], { live: "" })).out;
  const full = (await feed(file, ["show", "L", "--full"], { live: "" })).out;
  expect(Buffer.byteLength(def)).toBeLessThan(0.4 * Buffer.byteLength(full));
  for (const kept of ["  intent: keep the feed small", "  accept: default show is 60% smaller", "  decision: blobs beside the log", "  latest: 2 of 3 suites green", "  A or B?"]) expect(def).toContain(kept);
  expect(def).toContain("⋯ 9 progress events hidden · loomr show L --kind progress");
  expect(def).not.toContain(legacy.id + " ");
  expect(def).toContain("⋯ 6 of 11 bodies cut");
  expect(def).toContain("all: feed show L --full · one: feed body <id>");
  expect(def.trim().split("\n").at(-1)).toBe("cursor " + events.at(-1).id);
  for (const e of events) expect(full).toContain(e.body_ref ? (await feed(file, ["body", e.id])).out.split("\n").at(-1) : e.body.split("\n").at(-1));
  const prog = (await feed(file, ["show", "L", "--kind", "progress"], { live: "" })).out;
  expect(prog).toContain(legacy.id + " ");
  expect(prog).not.toContain("progress events hidden");
  const tail = (await feed(file, ["show", "L", "--since", events.at(-3).id], { live: "" })).out;
  expect(tail).toContain("  latest: 2 of 3 suites green");
  expect(tail).not.toContain("legacy line");
});

test("withdraw and supersede are immutable facts: ls hides retired threads, --all keeps the audit chain, downstream needs say why they hang, dispatch refuses a restart", async () => {
  const file = tempFile();
  for (const [thread, needs] of [["A", ""], ["A2", ""], ["B", "A"], ["X", ""], ["D", "X,A2"]]) await feed(file, ["post", "--repo", "r", "--title", thread + " work", "--thread", thread, ...(needs ? ["--needs", needs] : [])]);
  expect((await feed(file, ["supersede", "A", "--by", "A2", "scope moved to A2"])).code).toBe(0);
  expect((await feed(file, ["withdraw", "X", "--role", "human", "-"], { input: "not needed" })).code).toBe(0);

  const ls = (await feed(file, ["ls"], { live: "" })).out.trim().split("\n");
  expect(ls[0]).toBe("3 threads · blocked 0 · live 0 · open 3 · 2 retired hidden, --all shows them");
  expect(ls.some((l) => /^(A|X) /.test(l))).toBe(false);
  expect(ls).toContain("B OPEN r needs:A⊘→A2 now B work");
  expect(ls).toContain("D OPEN r needs:X⊘,A2✗ now D work");
  expect((await feed(file, ["ls", "--filter", "open"], { live: "" })).out).not.toMatch(/\n(A|X) /);

  const all = (await feed(file, ["ls", "--all"], { live: "" })).out.trim().split("\n");
  expect(all[0]).toBe("5 threads · blocked 0 · live 0 · open 3");
  expect(all.slice(-2).map((l) => l.split(" ").slice(0, 2).join(" ")).sort()).toEqual(["A SUPERSEDED:A2", "X WITHDRAWN"]);
  const snap = Object.fromEntries(JSON.parse((await feed(file, ["ls", "--all", "--json"], { live: "" })).out).map((t) => [t.thread, t]));
  expect(snap.A.retired).toMatchObject({ successor: "A2" });
  expect(snap.X.retired).toMatchObject({ successor: null });
  expect(snap.B).toMatchObject({ needs_open: ["A"], needs_retired: { A: "A2" } });
  expect(snap.D).toMatchObject({ needs_open: ["X", "A2"], needs_retired: { X: null } });
  expect(snap.A2).toMatchObject({ retired: null, needs_retired: {}, status: "OPEN" });

  const show = (await feed(file, ["show", "A"], { live: "" })).out;
  expect(show).toContain("[lead/supersede] orch@t1 → A2\n  scope moved to A2");
  expect((await feed(file, ["show", "X"], { live: "" })).out).toContain("[human/withdraw] orch@t1\n  not needed");

  for (const args of [["dispatch", "A", "--worker", "w", "--terminal", "t2", "--accept", "x"], ["dispatch", "X", "--worker", "w", "--terminal", "t2", "--force", "--accept", "x"]]) {
    const r = await feed(file, args);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^retired: (A is SUPERSEDED:A2|X is WITHDRAWN) since e/);
  }
  const count = (await readEvents(file)).length;
  for (const args of [["supersede", "A2"], ["withdraw", "A2", "--by", "B"], ["supersede", "A2", "--by", "A2"], ["supersede", "A2", "--by", "NOPE"], ["withdraw", "NOPE"], ["withdraw", "A2", "--role", "worker"]]) {
    expect((await feed(file, args)).code).toBe(2);
  }
  expect(await readEvents(file)).toHaveLength(count);
  const ok = { thread: "T", repo: "r", author: "a", role: "orchestrator", body: null };
  expect(() => makeEvent({ ...ok, kind: "supersede" })).toThrow(/successor/);
  expect(() => makeEvent({ ...ok, kind: "withdraw", successor: "U" })).toThrow(/successor/);
  expect(makeEvent({ ...ok, kind: "withdraw" }).successor).toBeNull();
});

test("a content hash signs off non-code work through the same evidence and verify facts as a git head, and a tampered file fails loudly", async () => {
  const file = tempFile();
  const doc = join(mkdtempSync(join(tmpdir(), "doc-")), "research.md");
  writeFileSync(doc, "# 架构调研\n结论：A\n");
  const digest = sha(readFileSync(doc));
  for (const [thread, repo, needs] of [["R", "docs", ""], ["N", "docs", "R"], ["K", "code", ""], ["M", "code", "K,R"]]) await feed(file, ["post", "--repo", repo, "--title", thread, "--thread", thread, ...(needs ? ["--needs", needs] : [])]);

  expect((await feed(file, ["reply", "R", "--kind", "evidence", "--file", doc, "调研完成"])).code).toBe(0);
  expect((await readEvents(file)).at(-1).evidence).toEqual({ cmd: "sha256 " + doc, exit: 0, head: digest, summary: null });
  await feed(file, ["reply", "K", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"]);
  const snap = async () => Object.fromEntries(JSON.parse((await feed(file, ["ls", "--json"], { live: "" })).out).map((t) => [t.thread, t]));
  expect((await snap()).N.needs_open).toEqual(["R"]);

  expect((await feed(file, ["verify", "--repo", "docs", "--head", digest, "--file", doc])).code).toBe(0);
  expect((await feed(file, ["verify", "--repo", "code", "--head", "abc1234", "--", "true"])).code).toBe(0);
  let s = await snap();
  expect([s.R.status, s.K.status]).toEqual(["VERIFIED:" + digest.slice(0, 7), "VERIFIED:abc1234"]);
  expect([s.N.needs_open, s.M.needs_open]).toEqual([[], []]);

  writeFileSync(doc, "# 架构调研\n结论：B\n");
  const tampered = sha(readFileSync(doc));
  await feed(file, ["post", "--repo", "docs", "--title", "R3", "--thread", "R3"]);
  await feed(file, ["reply", "R3", "--kind", "evidence", "--head", digest.replace(/^./, (c) => (c === "0" ? "1" : "0")), "--file", doc, "claimed"]).then((r) => expect(r).toMatchObject({ code: 1, err: expect.stringContaining("sha256 mismatch: file is " + tampered) }));
  const bad = await feed(file, ["verify", "--repo", "docs", "--head", digest, "--file", doc]);
  expect(bad.code).toBe(1);
  expect(bad.err).toMatch(new RegExp("^sha256 mismatch: file is " + tampered + ", not " + digest + " \\(.*research.md\\); recorded ok e"));
  expect((await readEvents(file)).at(-1).evidence).toEqual({ cmd: "sha256 " + doc, exit: 1, head: digest, summary: "sha256 mismatch: file is " + tampered });
  s = await snap();
  expect([s.R.status, s.R.verify.exit, s.N.needs_open, s.M.needs_open, s.K.status]).toEqual(["STALE", 1, ["R"], ["R"], "VERIFIED:abc1234"]);
  expect((await feed(file, ["ls"], { live: "" })).out).toContain("R STALE docs v:" + digest.slice(0, 7) + "✗");

  for (const args of [["reply", "R", "--kind", "evidence", "--file", doc, "--cmd", "x", "y"], ["verify", "--repo", "docs", "--file", doc], ["verify", "--repo", "docs", "--head", digest, "--file", doc + ".missing"], ["verify", "--repo", "docs", "--head", digest, "--file", doc, "--", "true"]]) {
    expect((await feed(file, args)).code).toBe(2);
  }
});

function launchRig({ fail = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-")));
  const repo = join(root, "app");
  const g = (...args) => Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const live = new Set();
  const runs = [];
  let n = 0;
  const exec = async (cmd) => {
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify(listing.hc([...live])), stderr: "" };
    if (cmd[1] === "run") {
      runs.push(cmd);
      if (fail) return { code: 1, stdout: "", stderr: "hc: server down" };
      const address = "tl" + ++n;
      live.add(address);
      return { code: 0, stdout: JSON.stringify({ address }), stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const worktrees = () => g("worktree", "list", "--porcelain").stdout.toString().split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
  return { root, repo, live, runs, exec, worktrees, branches: () => g("branch", "--format=%(refname:short)").stdout.toString().trim().split("\n") };
}

test("dispatch --launch builds a wt/<slug> worktree beside the repo, starts the worker there with FEED_FILE, and records terminal and worktree", async () => {
  const file = tempFile();
  const rig = launchRig();
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  const r = await feed(file, ["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--model", "opus", "--accept", "tests green"], { exec: rig.exec });
  expect(r.code).toBe(0);
  const tree = rig.repo + "-ship-it";
  expect(r.out).toEndWith("launched hc tl1 in " + tree + "\n");
  expect(rig.worktrees()).toEqual([rig.repo, tree]);
  expect(rig.branches()).toContain("wt/ship-it");
  const run = rig.runs[0];
  expect(run.slice(run.indexOf("--cwd"), run.indexOf("--cwd") + 2)).toEqual(["--cwd", tree]);
  const argv = launchedArgv(run);
  expect(argv.slice(0, 7)).toEqual(["env", "FEED_FILE=" + file, "FEED_THREAD=SHIP-IT", "FEED_AUTHOR=claude-ship-it", "claude", "--model", "opus"]);
  expect(argv[7]).toContain("loomr show SHIP-IT");
  expect(argv[7]).toContain("You own the implementation. Aim for the best first-principles solution without legacy baggage or compat shims inside your OWNS. Raise `blocked` only for an irreversible action or conflicting requirements.");
  expect(argv[7].match(/You own the implementation/g)).toHaveLength(1);
  expect(argv[7]).not.toMatch(/red line/i);
  expect(argv[7]).toContain("tests green");
  const dispatch = (await readEvents(file)).at(-1);
  expect(dispatch.assignee).toEqual({ worker: "claude-ship-it", terminal: "tl1", runtime: "hc", worktree: tree });
  expect(dispatch.body).toBe("tests green");
});

test("dispatch --launch starts agy with no prompt to answer: its worktree trusted for the session, tool calls auto-approved, no settings file written", async () => {
  const file = tempFile();
  const rig = launchRig();
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  expect((await feed(file, ["dispatch", "SHIP-IT", "--launch", "--agent", "agy", "--model", "gemini-x", "--runtime", "hc", "--repo-dir", rig.repo], { exec: rig.exec })).code).toBe(0);
  const argv = launchedArgv(rig.runs[0]);
  expect(argv.slice(4, -1)).toEqual(["agy", "--model", "gemini-x", "--settings", JSON.stringify({ trustedWorkspaces: [rig.repo + "-ship-it"] }), "--dangerously-skip-permissions", "-i"]);
  expect(argv.at(-1)).toContain("loomr show SHIP-IT");
});

test("post|dispatch --launch --worker <profile> takes the named profile's agent, model and effort from config.json; a flag overrides its own field; an unknown name is refused before anything is written", async () => {
  const file = tempFile(), rig = launchRig(), config = join(rig.root, "config.json");
  writeFileSync(config, JSON.stringify({ worker: { agent: "agy" }, workers: [{ name: "docs", agent: "claude", model: "sonnet", effort: "high", when: "docs and small fixes" }, { name: "Deep", agent: "codex", model: "gpt-5", effort: "xhigh" }] }));
  const loomr = async (args) => {
    try { return await run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", LOOMR_CONFIG: config, LOOMR_NO_SANDBOX: "1" }, exec: rig.exec, stdin: () => "" }); }
    catch (err) { return { code: err.exit ?? 2, out: "", err: err.message }; }
  };
  const agentArgv = () => { return launchedArgv(rig.runs.at(-1)).slice(4, -1); };
  const posted = await loomr(["post", "--repo", "app", "--title", "Docs", "--thread", "DOCS", "--launch", "--worker", "docs", "--runtime", "hc", "--repo-dir", rig.repo]);
  expect(posted.code).toBe(0);
  expect(posted.out).toContain("worker profile docs: claude · sonnet · high\n");
  expect(agentArgv()).toEqual(["claude", "--model", "sonnet", "--effort", "high"]);
  expect((await readEvents(file)).at(-1).assignee.worker).toBe("claude-docs");
  await loomr(["post", "--repo", "app", "--title", "Deep", "--thread", "DEEP"]);
  expect((await loomr(["dispatch", "DEEP", "--launch", "--worker", "deep", "--runtime", "hc", "--repo-dir", rig.repo])).code).toBe(0);
  expect(agentArgv()).toEqual(["codex", "-m", "gpt-5", "-c", "model_reasoning_effort=xhigh"]);
  await loomr(["post", "--repo", "app", "--title", "Tuned", "--thread", "TUNED"]);
  expect((await loomr(["dispatch", "TUNED", "--launch", "--worker", "Deep", "--model", "gpt-5.5", "--effort", "low", "--runtime", "hc", "--repo-dir", rig.repo])).code).toBe(0);
  expect(agentArgv()).toEqual(["codex", "-m", "gpt-5.5", "-c", "model_reasoning_effort=low"]);
  await loomr(["post", "--repo", "app", "--title", "Other", "--thread", "OTHER"]);
  expect((await loomr(["dispatch", "OTHER", "--launch", "--worker", "docs", "--agent", "agy", "--runtime", "hc", "--repo-dir", rig.repo])).code).toBe(0);
  expect(agentArgv().slice(0, 2)).toEqual(["agy", "--settings"]);
  const before = (await readEvents(file)).length, launched = rig.runs.length;
  for (const [args, err] of [
    [["post", "--repo", "app", "--title", "Nope", "--thread", "NOPE", "--launch", "--worker", "nope", "--runtime", "hc", "--repo-dir", rig.repo], 'unknown worker profile "nope": config ' + config + " has docs, Deep"],
    [["post", "--repo", "app", "--title", "Bad", "--thread", "BAD", "--launch", "--worker", "docs", "--effort", "xhigh", "--runtime", "hc", "--repo-dir", rig.repo], '--effort "xhigh" is not a level of claude'],
    [["post", "--repo", "app", "--title", "Cmd", "--thread", "CMD", "--launch", "--worker", "docs", "--cmd", "true", "--runtime", "hc", "--repo-dir", rig.repo], "--cmd runs no agent: drop --worker and --effort"],
  ]) {
    const r = await loomr(args);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining(err)]);
  }
  expect([(await readEvents(file)).length, rig.runs.length]).toEqual([before, launched]);
});

test("dispatch --launch from inside a terminal makes it the worker's hc parent, so the rail nests the worker under it", async () => {
  const file = tempFile();
  const rig = launchRig();
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  const r = await run(["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"],
    { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", HC_TERMINAL_ID: "orch-7" }, exec: rig.exec, stdin: () => "" });
  expect(r.code).toBe(0);
  const run0 = rig.runs[0];
  expect(run0.slice(run0.indexOf("--parent"), run0.indexOf("--parent") + 3)).toEqual(["--parent", "orch-7", "--outlive-parent"]);
  expect(run0).not.toContain("--no-parent");
});

test("dispatch --launch refuses a live thread, and relaunches into the same worktree once the terminal is gone", async () => {
  const file = tempFile();
  const rig = launchRig();
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  const launch = () => feed(file, ["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"], { exec: rig.exec });
  expect((await launch()).code).toBe(0);
  writeFileSync(rig.repo + "-ship-it/wip.txt", "half done");
  const busy = await launch();
  expect(busy.code).toBe(1);
  expect(busy.err).toStartWith("busy: SHIP-IT is held by live hc terminal tl1");
  expect(rig.runs).toHaveLength(1);
  expect((await readEvents(file)).filter((e) => e.kind === "dispatch")).toHaveLength(1);

  rig.live.clear();
  const again = await launch();
  expect(again.code).toBe(0);
  expect(again.out).toContain("launched hc tl2 in " + rig.repo + "-ship-it");
  expect(launchedArgv(rig.runs[1])).toEqual(["env", "FEED_FILE=" + file, "FEED_THREAD=SHIP-IT", "FEED_AUTHOR=claude-ship-it", ...(process.platform === "win32" ? ["cmd.exe", "/d", "/s", "/c"] : ["sh", "-c"]), "cat"]);
  expect(rig.worktrees()).toEqual([rig.repo, rig.repo + "-ship-it"]);
  expect(readFileSync(rig.repo + "-ship-it/wip.txt", "utf8")).toBe("half done");
  expect((await launch()).code).toBe(1);
});

test("dispatch --launch leaves no event, worktree or branch when the runtime fails to start", async () => {
  const file = tempFile();
  const rig = launchRig({ fail: true });
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  const before = lines(file);
  const r = await feed(file, ["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"], { exec: rig.exec });
  expect(r.code).toBe(1);
  expect(r.err).toBe("launch on hc failed: hc: server down");
  expect(lines(file)).toEqual(before);
  expect(rig.worktrees()).toEqual([rig.repo]);
  expect(rig.branches()).toEqual(["main"]);
});

test("dispatch --launch closes its terminal and drops its worktree when the thread went to someone else while it started", async () => {
  const file = tempFile(), rig = launchRig(), closed = [];
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  const exec = async (cmd) => {
    if (cmd[1] === "run") put(file, makeEvent({ kind: "dispatch", repo: "app", thread: "SHIP-IT", author: "auto", role: "system", assignee: { worker: "other", terminal: "t9", runtime: "hc" } }));
    if (cmd[1] === "kill" || cmd[1] === "rm") closed.push(cmd.slice(1, 3));
    return rig.exec(cmd);
  };
  const r = await feed(file, ["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"], { exec });
  expect([r.code, r.err]).toEqual([1, "busy: SHIP-IT was dispatched to another terminal meanwhile"]);
  expect(closed).toEqual([["kill", "tl1"], ["rm", "tl1"]]);
  expect([rig.worktrees(), rig.branches()]).toEqual([[rig.repo], ["main"]]);
  expect(readEvents(file).filter((e) => e.kind === "dispatch").map((e) => e.assignee.worker)).toEqual(["other"]);
});

test("two launches of one thread at once start one worker: the second waits, then finds the first one's terminal live", async () => {
  const file = tempFile(), rig = launchRig(), slow = async (cmd) => { if (cmd[1] === "run") await Bun.sleep(30); return rig.exec(cmd); };
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  const launch = () => feed(file, ["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"], { exec: slow });
  const [won, lost] = (await Promise.all([launch(), launch()])).sort((a, b) => a.code - b.code);
  expect([won.code, lost.code, lost.err]).toEqual([0, 1, expect.stringMatching(/^busy: SHIP-IT is held by live hc terminal tl1/)]);
  expect([rig.runs.length, readEvents(file).filter((e) => e.kind === "dispatch").length, rows(file, "SELECT * FROM locks")]).toEqual([1, 1, []]);
});

test("dispatch --launch rejects a retired thread, a non-repo dir, an unknown agent and an explicit --terminal", async () => {
  const file = tempFile();
  const rig = launchRig();
  await feed(file, ["post", "--repo", "app", "--title", "Gone", "--thread", "GONE"]);
  await feed(file, ["withdraw", "GONE", "dropped"]);
  const go = (extra) => feed(file, ["dispatch", "GONE", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, ...extra], { exec: rig.exec });
  expect((await go([])).err).toContain("--launch with claude needs --model");
  expect((await go(["--model", "opus"])).err).toStartWith("retired: GONE is WITHDRAWN");
  expect((await go(["--agent", "vim"])).err).toBe("--agent must be claude|codex|agy|pi");
  expect((await go(["--terminal", "t1"])).err).toBe("--launch starts its own terminal; drop --terminal");
  expect((await feed(file, ["dispatch", "GONE", "--launch", "--model", "opus", "--runtime", "hc", "--repo-dir", rig.root], { exec: rig.exec })).err).toStartWith("--repo-dir is not inside a git repo");
  expect(rig.runs).toHaveLength(0);
  expect(rig.worktrees()).toEqual([rig.repo]);
});

test("blocked takes options and one recommended answer, exports them in ls and show, and a plain blocked has none", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "nawaban", "--title", "Pick", "--thread", "OPT"]);
  const r = await feed(file, ["reply", "OPT", "--kind", "blocked", "--blocked-kind", "needs_input", "--option", "A", "--option", "B", "--recommend", "B", "A or B?"]);
  expect(r.code).toBe(0);
  const options = [{ label: "A", recommended: false }, { label: "B", recommended: true }];
  expect((await readEvents(file)).at(-1).options).toEqual(options);
  const [t] = JSON.parse((await feed(file, ["ls", "--json"], { live: "" })).out);
  expect(t).toMatchObject({ status: "BLOCKED:needs_input", blocked_reason: "A or B?", blocked_options: options });
  expect((await feed(file, ["show", "OPT", "--json"], { live: "" })).out).toContain('"options":[{"label":"A","recommended":false},{"label":"B","recommended":true}]');
  expect((await feed(file, ["show", "OPT"], { live: "" })).out).toContain("  options: A | B (recommended)");
  expect((await feed(file, ["ls"], { live: "" })).out).toContain("OPT BLOCKED:needs_input nawaban");

  await feed(file, ["reply", "OPT", "--kind", "reply", "--role", "human", "B"]);
  await feed(file, ["reply", "OPT", "--kind", "blocked", "--blocked-kind", "needs_input", "plain question"]);
  const [again] = JSON.parse((await feed(file, ["ls", "--json"], { live: "" })).out);
  expect(again.blocked_options).toBeNull();
});

test("reply --option and --recommend are checked: two distinct labels, the recommended one among them, blocked only", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "nawaban", "--title", "Pick", "--thread", "OPT"]);
  const base = ["reply", "OPT", "--kind", "blocked", "--blocked-kind", "needs_input"];
  for (const args of [
    [...base, "--option", "A", "--recommend", "A", "q"],
    [...base, "--option", "A", "--option", "A", "q"],
    [...base, "--option", "A", "--option", "B", "--recommend", "C", "q"],
    [...base, "--option", "A", "--option", "", "q"],
    [...base, "--recommend", "A", "q"],
    ["reply", "OPT", "--kind", "reply", "--role", "human", "--option", "A", "--option", "B", "x"],
  ]) {
    expect((await feed(file, args)).code).toBe(2);
  }
  expect(lines(file)).toHaveLength(1);
  expect(() => makeEvent({ thread: "T", repo: "r", author: "a", role: "worker", kind: "blocked", blocked_kind: "needs_input", body: "x", options: [{ label: "A", recommended: true }, { label: "B", recommended: true }] })).toThrow(/options/);
  expect(() => makeEvent({ thread: "T", repo: "r", author: "a", role: "worker", kind: "reply", body: "x", options: [{ label: "A", recommended: false }] })).toThrow(/blocked events only/);
});

test("dispatch --launch names the terminal after the thread and parents it to the orchestrator's terminal, else it has no parent", async () => {
  const file = tempFile();
  const rig = launchRig();
  await feed(file, ["post", "--repo", "app", "--title", "Ship it", "--thread", "SHIP-IT"]);
  await feed(file, ["post", "--repo", "app", "--title", "Ship two", "--thread", "SHIP-TWO"]);
  const withParent = await run(["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"],
    { env: { FEED_FILE: file, FEED_AUTHOR: "orch", HC_TERMINAL_ID: "t7" }, exec: rig.exec });
  expect(withParent.code).toBe(0);
  const alone = await run(["dispatch", "SHIP-TWO", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--cmd", "cat"],
    { env: { FEED_FILE: file, FEED_AUTHOR: "orch" }, exec: rig.exec });
  expect(alone.code).toBe(0);
  const [first, second] = rig.runs;
  expect(first).toEqual(expect.arrayContaining(["--name", "ship-it", "--parent", "t7", "--outlive-parent"]));
  expect(first).not.toContain("--no-parent");
  expect(second).toEqual(expect.arrayContaining(["--name", "ship-two", "--no-parent"]));
  expect(second).not.toContain("--parent");
});

function fakeHc() {
  const live = new Set();
  const calls = [];
  let n = 0;
  const ok = { code: 0, stdout: "", stderr: "" };
  const exec = async (cmd) => {
    if (cmd[0] !== "hc") return spawnExec(cmd);
    calls.push(cmd.slice(1));
    if (cmd[1] === "run") { const address = "t" + (100 + ++n); live.add(address); return { code: 0, stdout: JSON.stringify({ address }), stderr: "" }; }
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [...live].map((address) => ({ address, state: "live" })) }), stderr: "" };
    if (cmd[1] === "kill") live.delete(cmd[2]);
    return ok;
  };
  return { live, calls, exec };
}

const git = (args) => spawnExec(["git", ...args]);
async function repoWithThread(thread = "T1") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "retire-")));
  const repo = dir + "/app";
  await git(["init", "-q", "-b", "main", repo]);
  await git(["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const file = dir + "/feed.db";
  const fake = fakeHc();
  const env = { ...OPEN, FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" };
  let worktree = repo;
  const r = (args, exec = fake.exec) => run(args, { env, exec, stdin: () => "", ...(args[0] === "verify" && { cwd: worktree }) }).catch((err) => ({ code: err.exit ?? 2, out: "", err: err.message }));
  await r(["post", "--repo", "app", "--title", thread, "--thread", thread]);
  const launch = await r(["dispatch", thread, "--launch", "--runtime", "hc", "--repo-dir", repo, "--cmd", "true"]);
  expect(launch.code).toBe(0);
  const { assignee } = JSON.parse((await r(["show", thread, "--json"])).out).events.at(-1);
  worktree = assignee.worktree;
  return { file, repo, fake, r, worktree, terminal: assignee.terminal, env };
}
const headOf = async (dir) => (await git(["-C", dir, "rev-parse", "HEAD"])).stdout.trim();
const verifyThread = async (ctx, thread = "T1") => {
  const head = await headOf(ctx.worktree);
  expect((await ctx.r(["reply", thread, "--kind", "evidence", "--cmd", "true", "--exit", "0", "--head", head, "ok"])).code).toBe(0);
  expect((await ctx.r(["verify", "--repo", "app", "--head", head, "--", "true"])).code).toBe(0);
  return head;
};
const eventCount = async (ctx) => JSON.parse((await ctx.r(["show", "T1", "--json"])).out).events.length;

test("retire dry-run lists the plan and changes nothing", async () => {
  const ctx = await repoWithThread();
  await verifyThread(ctx);
  const before = await eventCount(ctx);
  const dry = await ctx.r(["retire", "T1", "--dry-run"]);
  expect(dry.code).toBe(0);
  expect(dry.out).toContain("would retire T1");
  expect(dry.out).toContain("close " + ctx.terminal);
  expect(ctx.fake.calls.filter((c) => c[1] === "kill")).toEqual([]);
  expect(existsSync(ctx.worktree)).toBe(true);
  expect(await eventCount(ctx)).toBe(before);
});

test("retire closes a verified thread's terminal, removes its clean worktree and keeps the branch", async () => {
  const ctx = await repoWithThread();
  await verifyThread(ctx);
  const done = await ctx.r(["retire", "T1"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain("retired T1 · closed " + ctx.terminal + " · removed " + ctx.worktree);
  expect(ctx.fake.calls).toContainEqual(["kill", ctx.terminal]);
  expect(ctx.fake.live.has(ctx.terminal)).toBe(false);
  expect(existsSync(ctx.worktree)).toBe(false);
  expect((await git(["-C", ctx.repo, "rev-parse", "--verify", "--quiet", "refs/heads/wt/t1"])).code).toBe(0);
  const last = JSON.parse((await ctx.r(["show", "T1", "--json"])).out).events.at(-1);
  expect(last.role + "/" + last.kind).toBe("system/progress");
  expect(last.body).toContain("retired: closed " + ctx.terminal);
  const again = await ctx.r(["retire", "T1"]);
  expect(again.code).toBe(0);
  expect(again.out).toContain("nothing to reclaim T1");
});

test("retire refuses a dirty worktree and leaves the window open; --force removes it", async () => {
  const ctx = await repoWithThread();
  await verifyThread(ctx);
  writeFileSync(ctx.worktree + "/notes.txt", "unsaved");
  const kept = await ctx.r(["retire", "T1"]);
  expect(kept.code).toBe(1);
  expect(kept.out).toContain("kept T1 · dirty: 1 uncommitted");
  expect(ctx.fake.calls.filter((c) => c[1] === "kill")).toEqual([]);
  expect(existsSync(ctx.worktree + "/notes.txt")).toBe(true);
  const forced = await ctx.r(["retire", "T1", "--force"]);
  expect(forced.code).toBe(0);
  expect(existsSync(ctx.worktree)).toBe(false);
});

test("retire refuses unmerged commits on the worktree branch unless --force", async () => {
  const ctx = await repoWithThread();
  await verifyThread(ctx);
  await git(["-C", ctx.worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work"]);
  const kept = await ctx.r(["retire", "T1"]);
  expect(kept.code).toBe(1);
  expect(kept.out).toContain("1 commit(s) on wt/t1 not on any other branch");
  expect(existsSync(ctx.worktree)).toBe(true);
  expect((await ctx.r(["retire", "T1", "--force"])).code).toBe(0);
  expect(existsSync(ctx.worktree)).toBe(false);
});

async function repoWithOrigin({ push }) {
  const ctx = await repoWithThread(), origin = ctx.repo + "-origin.git";
  const ok = async (args) => { const r = await git(args); expect(r.code, args.join(" ") + "\n" + r.stderr).toBe(0); return r.stdout.trim(); };
  await ok(["clone", "-q", "--bare", ctx.repo, origin]);
  await ok(["-C", ctx.repo, "remote", "add", "origin", origin]);
  await ok(["-C", ctx.repo, "fetch", "-q", "origin"]);
  await ok(["-C", ctx.repo, "remote", "set-head", "origin", "main"]);
  await ok(["-C", ctx.worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work"]);
  if (push) await ok(["-C", ctx.worktree, "push", "-q", "origin", "HEAD:refs/heads/pr-1"]);
  await ok(["-C", ctx.repo, "fetch", "-q", "origin"]);
  expect(await ok(["-C", ctx.repo, "symbolic-ref", "refs/remotes/origin/HEAD"])).toBe("refs/remotes/origin/main");
  expect(await ok(["-C", ctx.repo, "rev-list", "--count", "main..wt/t1"])).toBe("1");
  return { ...ctx, ok, head: await verifyThread(ctx) };
}

test("retire reclaims a worktree whose commits are on a remote but not in local main, and keeps the branch", async () => {
  const ctx = await repoWithOrigin({ push: true });
  const done = await ctx.r(["retire", "T1"]);
  expect(done.out).toContain("retired T1 · closed " + ctx.terminal + " · removed " + ctx.worktree);
  expect(done.code).toBe(0);
  expect(ctx.fake.live.has(ctx.terminal)).toBe(false);
  expect(existsSync(ctx.worktree)).toBe(false);
  expect(await ctx.ok(["-C", ctx.repo, "rev-parse", "refs/heads/wt/t1"])).toBe(ctx.head);
});

test("retire refuses a dirty worktree even when its commits are on a remote", async () => {
  const ctx = await repoWithOrigin({ push: true });
  writeFileSync(ctx.worktree + "/notes.txt", "unsaved");
  const kept = await ctx.r(["retire", "T1"]);
  expect(kept.code).toBe(1);
  expect(kept.out).toContain("kept T1 · dirty: 1 uncommitted");
  expect(ctx.fake.live.has(ctx.terminal)).toBe(true);
  expect(existsSync(ctx.worktree + "/notes.txt")).toBe(true);
});

test("retire refuses a commit no remote holds, whatever origin/HEAD points at", async () => {
  const ctx = await repoWithOrigin({ push: false });
  await ctx.ok(["-C", ctx.repo, "tag", "wt/t1", "main"]);
  for (const target of ["refs/remotes/origin/main", "refs/remotes/origin/gone", "refs/heads/wt/t1"]) {
    await ctx.ok(["-C", ctx.repo, "symbolic-ref", "refs/remotes/origin/HEAD", target]);
    const kept = await ctx.r(["retire", "T1"]);
    expect(kept.code).toBe(1);
    expect(kept.out).toContain("kept T1 · 1 commit(s) on wt/t1 not on any other branch or remote; merge, push, or --force");
    expect(ctx.fake.live.has(ctx.terminal)).toBe(true);
    expect(existsSync(ctx.worktree)).toBe(true);
  }
});

test("retire refuses an unfinished live thread and touches nothing", async () => {
  const ctx = await repoWithThread();
  const r = await ctx.r(["retire", "T1"]);
  expect(r.code).toBe(1);
  expect(r.out).toContain("skipped T1 · not finished: LIVE:" + ctx.terminal);
  expect(ctx.fake.calls.filter((c) => c[1] === "kill")).toEqual([]);
  expect(existsSync(ctx.worktree)).toBe(true);
});

test("retire --all reclaims finished threads and skips unfinished ones silently", async () => {
  const ctx = await repoWithThread();
  await verifyThread(ctx);
  await ctx.r(["post", "--repo", "app", "--title", "other", "--thread", "T2"]);
  const all = await ctx.r(["retire", "--all"]);
  expect(all.code).toBe(0);
  expect(all.out).toContain("retired T1");
  expect(all.out).not.toContain("T2");
  expect(ctx.fake.live.size).toBe(0);
});

test("withdraw reclaims the live terminal and clean worktree, leaving retire nothing to do", async () => {
  const ctx = await repoWithThread();
  const gone = await ctx.r(["withdraw", "T1", "dropped"]);
  expect(gone.code).toBe(0);
  expect(gone.out).toContain("retired T1 · closed " + ctx.terminal + " · removed " + ctx.worktree);
  expect(ctx.fake.calls).toContainEqual(["kill", ctx.terminal]);
  expect(existsSync(ctx.worktree)).toBe(false);
  const done = await ctx.r(["retire", "T1"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain("nothing to reclaim T1");
});

test("worktreeGuard never plans to remove the main checkout", async () => {
  const ctx = await repoWithThread();
  const g = await worktreeGuard(spawnExec, ctx.repo, false);
  expect(g.ok).toBe(false);
  expect(g.note).toContain("main checkout");
  expect(existsSync(ctx.repo)).toBe(true);
});

test("verify --retire closes the probe and removes the clean worktree; a failing verify is recorded and retires nothing", async () => {
  const ctx = await repoWithThread();
  const head = await headOf(ctx.worktree);
  await ctx.r(["reply", "T1", "--kind", "evidence", "--cmd", "true", "--exit", "0", "--head", head, "ok"]);
  const bad = await ctx.r(["verify", "--repo", "app", "--head", head, "--retire", "--", "false"]);
  expect(bad.code).toBe(1);
  expect((await readEvents(ctx.file)).at(-1)).toMatchObject({ kind: "verify", evidence: { cmd: "false", exit: 1, head, tree: head } });
  expect([bad.out.includes("retired"), ctx.fake.live.has(ctx.terminal), existsSync(ctx.worktree)]).toEqual([false, true, true]);
  const good = await ctx.r(["verify", "--repo", "app", "--head", head, "--retire", "--", "true"]);
  expect(good.code).toBe(0);
  expect(good.out).toContain("retired T1 · closed " + ctx.terminal);
  expect(ctx.fake.live.has(ctx.terminal)).toBe(false);
  expect(existsSync(ctx.worktree)).toBe(false);
});

test("verify --thread binds to the thread's evidence head, marks it VERIFIED and retires it", async () => {
  const ctx = await repoWithThread();
  const head = await headOf(ctx.worktree);
  await ctx.r(["reply", "T1", "--kind", "evidence", "--cmd", "true", "--exit", "0", "--head", head, "ok"]);
  const done = await ctx.r(["verify", "--thread", "T1", "--retire", "--json", "--", "true"]);
  expect(done.code).toBe(0);
  const out = JSON.parse(done.out);
  expect([out.repo, out.head, out.threads]).toEqual(["app", head, ["T1"]]);
  expect(out.retired).toContain("retired T1 · closed " + ctx.terminal);
  const event = (await readEvents(ctx.file)).find((e) => e.id === out.id);
  expect([event.kind, event.role, event.thread, event.repo, event.evidence.head]).toEqual(["verify", "system", "T1", "app", head]);
  expect(JSON.parse((await ctx.r(["ls", "--all", "--json"])).out)[0].verified).toBe(true);
  expect(ctx.fake.live.has(ctx.terminal)).toBe(false);
  expect(existsSync(ctx.worktree)).toBe(false);
});

test("verify --thread exits 2 and records nothing without an evidence head, on an unknown thread, or on a conflicting --head or --repo", async () => {
  const ctx = await repoWithThread();
  const verify = (...args) => ctx.r(["verify", ...args, "--", "true"]);
  const refused = async (args, message) => {
    const before = await eventCount(ctx), r = await verify(...args);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining(message)]);
    expect(await eventCount(ctx)).toBe(before);
  };
  await refused(["--thread", "T1"], "thread T1 has no evidence head to verify");
  await refused(["--thread", "NOPE"], "unknown thread: NOPE");
  const head = await headOf(ctx.worktree);
  await ctx.r(["reply", "T1", "--kind", "evidence", "--cmd", "true", "--exit", "0", "--head", head, "ok"]);
  await refused(["--thread", "T1", "--head", (head[0] === "0" ? "1" : "0") + head.slice(1)], "conflicts with thread T1 evidence head");
  await refused(["--thread", "T1", "--repo", "other"], "conflicts with thread T1 in repo app");
  expect((await verify("--thread", "T1", "--repo", "app", "--head", head.slice(0, 7))).code).toBe(0);
  expect((await readEvents(ctx.file)).at(-1).evidence.head).toBe(head);
});

test("verify --thread signs off that thread alone, however many threads share its head; --repo --head still signs off all", async () => {
  const file = tempFile(), head = "abc1234def5678";
  for (const t of ["T1", "T2"]) {
    await feed(file, ["post", "--repo", "r", "--thread", t, "--title", t]);
    await feed(file, ["reply", t, "--kind", "evidence", "--role", "worker", "--cmd", "true", "--exit", "0", "--head", head, "ok"]);
  }
  const state = async () => Object.fromEntries(foldThreads(await readEvents(file)).map((t) => [t.thread, t.verified]));
  const tagged = async () => (await feed(file, ["ls"])).out.split("\n").filter((l) => l.includes("v:abc1234")).map((l) => l.split(" ")[0]).sort();
  const verify = (...args) => feed(file, ["verify", ...args, "--", "true"]);
  const digested = async () => (await buildDeltaDigest(file, { repo: "r", terminal: "lead" })).items.map((i) => i.thread);
  await digested();
  expect((await verify("--thread", "T1")).code).toBe(0);
  expect(await state()).toEqual({ T1: true, T2: false });
  expect(await tagged()).toEqual(["T1"]);
  expect(await digested()).toEqual(["T1"]);
  expect((await feed(file, ["verify", "--thread", "T2", "--", "false"])).code).toBe(1);
  expect(await state()).toEqual({ T1: true, T2: false });
  expect((await verify("--repo", "r", "--head", head)).code).toBe(0);
  expect(await state()).toEqual({ T1: true, T2: true });
  expect((await readEvents(file)).filter((e) => e.kind === "verify").map((e) => e.thread)).toEqual(["T1", "T2", null]);
  expect(() => makeEvent({ thread: "", repo: "r", author: "ci", role: "system", kind: "verify", evidence: { cmd: "c", exit: 0, head, summary: null } })).toThrow(/null or a thread id/);
});

test("runtime close: hc kills then removes, rex closes its block", async () => {
  const calls = [];
  const exec = async (cmd) => { calls.push(cmd); return { code: 0, stdout: "", stderr: "" }; };
  expect((await makeRuntime("hc", { exec }).close("t9")).ok).toBe(true);
  expect(calls).toEqual([["hc", "kill", "t9"], ["hc", "rm", "t9"]]);
  calls.length = 0;
  expect((await makeRuntime("rex", { env: { REX_BIN: "rex-bin" }, exec }).close("block:7")).ok).toBe(true);
  expect(calls).toEqual([["rex-bin", "block", "close", "block:7"]]);
});

test("post --launch writes intent and dispatch in one command and starts the worker", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "post-launch-")));
  const repo = dir + "/app";
  await git(["init", "-q", "-b", "main", repo]);
  await git(["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const file = dir + "/feed.db";
  const fake = fakeHc();
  const res = await run(["post", "--repo", "app", "--title", "One-shot", "--thread", "ONE-SHOT", "--body", "deliver X", "--launch", "--runtime", "hc", "--repo-dir", repo, "--cmd", "true"],
    { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t9" }, exec: fake.exec });
  expect(res.code).toBe(0);
  expect(res.out).toContain("launched hc t101");
  const evs = lines(file).map((s) => JSON.parse(s));
  expect(evs.map((e) => e.kind)).toEqual(["intent", "dispatch"]);
  expect(evs[0].body).toBe("deliver X");
  expect(evs[1].assignee.terminal).toBe("t101");
  expect(evs[1].terminal).toBe("t9");
});

test("reply --kind evidence notifies the live lead terminal; reply --kind decision notifies the live worker", async () => {
  const ctx = await repoWithThread("NOTIFY-1");
  ctx.fake.live.add("t1");
  const head = await headOf(ctx.worktree);
  const evRes = await run(["reply", "NOTIFY-1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", head, "--summary", "all green", "done"],
    { env: { FEED_FILE: ctx.file, FEED_AUTHOR: "w", FEED_TERMINAL: ctx.terminal }, exec: ctx.fake.exec });
  expect(evRes.code).toBe(0);
  expect(evRes.out).toContain("notified t1");
  const evSend = ctx.fake.calls.find((c) => c[0] === "send" && c[1] === "t1");
  expect(evSend).toBeTruthy();
  expect(evSend[2]).toContain("NOTIFY-1 evidence ready");
  ctx.fake.calls.length = 0;
  const decRes = await run(["reply", "NOTIFY-1", "--kind", "decision", "--role", "orchestrator", "use approach B"],
    { env: { FEED_FILE: ctx.file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: ctx.fake.exec });
  expect(decRes.code).toBe(0);
  expect(decRes.out).toContain("notified " + ctx.terminal);
  const decSend = ctx.fake.calls.find((c) => c[0] === "send" && c[1] === ctx.terminal);
  expect(decSend).toBeTruthy();
  expect(decSend[2]).toBe(`<loomr> NOTIFY-1 lead decision (use approach B) · loomr body ${decRes.out.split(" ")[1]}`);
  ctx.fake.calls.length = 0;
  const muted = await run(["reply", "NOTIFY-1", "--kind", "decision", "--role", "orchestrator", "quiet"],
    { env: { FEED_FILE: ctx.file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", LOOM_NO_NOTIFY: "1" }, exec: ctx.fake.exec });
  expect(muted.code).toBe(0);
  expect(muted.out).not.toContain("notified");
  expect(ctx.fake.calls.some((c) => c[0] === "send")).toBe(false);
});

test("a human's answer wakes who asked: the Lead for a card it filed, though the worker is live, and the live worker for its own", async () => {
  const ctx = await repoWithThread("ASK-1");
  ctx.fake.live.add("t1");
  const as = (terminal, author) => (args) => run(args, { env: { FEED_FILE: ctx.file, FEED_AUTHOR: author, ...(terminal ? { FEED_TERMINAL: terminal } : {}) }, exec: ctx.fake.exec });
  const lead = as("t1", "orch"), worker = as(ctx.terminal, "w"), human = as(null, "victor");
  const snap = async () => reduceThreads(await readEvents(ctx.file)).find((t) => t.thread === "ASK-1");
  const answer = async (text, kind = "reply") => {
    ctx.fake.calls.length = 0;
    const r = await human(["reply", "ASK-1", "--kind", kind, "--role", "human", text]);
    expect(r.code).toBe(0);
    return { out: r.out, sends: ctx.fake.calls.filter((c) => c[0] === "send").map((c) => c.slice(1, 3)) };
  };
  const ask = (by, kind, ...extra) => by(["reply", "ASK-1", "--kind", "blocked", "--blocked-kind", kind, ...extra, "ship it?"]);

  for (const [kind, text, answerKind] of [["awaiting_approval", "Approve", "reply"], ["needs_input", "use B", "decision"]]) {
    expect((await ask(lead, kind, "--role", "lead")).code).toBe(0);
    expect(await snap()).toMatchObject({ blocked_kind: kind, blocked_role: "orchestrator" });
    const toLead = await answer(text, answerKind);
    expect(toLead.sends).toEqual([["t1", `<loomr> ASK-1 human answered (${text}) · loomr show ASK-1`]]);
    expect(toLead.out).toContain("notified t1");
    expect(await snap()).toMatchObject({ blocked_kind: null, blocked_role: null });
  }

  const after = await answer("one more thing");
  expect(after.sends.map(([to]) => to)).toEqual([ctx.terminal]);

  expect((await ask(worker, "awaiting_approval")).code).toBe(0);
  expect(await snap()).toMatchObject({ blocked_kind: "awaiting_approval", blocked_role: "worker" });
  const toWorker = await answer("Approve");
  expect(toWorker.sends.map(([to]) => to)).toEqual([ctx.terminal]);
  expect(toWorker.out).toContain("notified " + ctx.terminal);
  expect(await snap()).toMatchObject({ blocked_kind: null, blocked_role: null });
});

test("ls --ready and ls --stale filter ready queue and stale threads accurately", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "app", "--title", "Ready now", "--thread", "R1"]);
  await feed(file, ["post", "--repo", "app", "--title", "Waiting on R1", "--thread", "R2", "--needs", "R1"]);
  await feed(file, ["post", "--repo", "app", "--title", "Stale worker", "--thread", "S1"]);
  await feed(file, ["dispatch", "S1", "--worker", "w1", "--terminal", "t99", "--accept", "ok"], { env: { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_LIVE: "" } });
  const ready = JSON.parse((await feed(file, ["ls", "--ready", "--json"], { env: { FEED_FILE: file, FEED_LIVE: "" } })).out);
  expect(ready.map((t) => t.thread)).toEqual(["R1"]);
  const stale = JSON.parse((await feed(file, ["ls", "--stale", "--json"], { env: { FEED_FILE: file, FEED_LIVE: "" } })).out);
  expect(stale.map((t) => t.thread)).toEqual(["S1"]);
});

test("send auto-logs a reply to the bound active thread unless --raw is set", async () => {
  const ctx = await repoWithThread("SEND-LOG");
  const logged = await run(["send", ctx.terminal, "<hc> please add test"], { env: { FEED_FILE: ctx.file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: ctx.fake.exec });
  expect(logged.code).toBe(0);
  expect(logged.out).toContain("logged ");
  expect(logged.out).toContain("SEND-LOG");
  const evs1 = await readEvents(ctx.file);
  expect(evs1.at(-1).kind).toBe("reply");
  expect(evs1.at(-1).body).toBe("<hc> please add test");
  const raw = await run(["send", "--raw", ctx.terminal, "panel raw"], { env: { FEED_FILE: ctx.file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: ctx.fake.exec });
  expect(raw.code).toBe(0);
  expect(raw.out).not.toContain("logged ");
  expect((await readEvents(ctx.file)).length).toBe(evs1.length);
});


async function treeSeed(file) {
  const post = (thread, title, extra = [], repo = "r") => feed(file, ["post", "--repo", repo, "--title", title, "--thread", thread, ...extra]);
  await post("O1", "Main");
  await post("K1", "kid one", ["--parent", "O1"]);
  await post("K2", "kid two", ["--parent", "O1"]);
  await post("G1", "grand", ["--parent", "K2"]);
  await post("O2", "Idle");
  await post("O3", "Blocked");
  await post("B1", "stuck kid", ["--parent", "O3"]);
  await post("O4", "Other repo", [], "elsewhere");
  await post("O5", "Gone");
  await post("L1", "lone live");
  await post("L2", "lone ready");
  await post("L3", "lone stale");
  await feed(file, ["reply", "K1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"]);
  await feed(file, ["verify", "--repo", "r", "--head", "abc1234", "--", "true"]);
  for (const [t, term] of [["G1", "t5"], ["L1", "t6"], ["L3", "t7"]]) await feed(file, ["dispatch", t, "--worker", "w", "--terminal", term, "--accept", "go"]);
  await feed(file, ["reply", "B1", "--kind", "blocked", "--blocked-kind", "needs_input", "which way?"]);
  await feed(file, ["withdraw", "O5", "dropped"]);
}

test("a log from before OKR was removed still reads: goal: true on an old intent is ignored, and ls, show, brief, post and prune run on it", async () => {
  const file = tempFile(), now = Date.now(), then = now - 3 * 86400e3;
  const old = (thread, extra) => ({ ...makeEvent({ thread, repo: "r", author: "a", role: "orchestrator", kind: "intent", title: thread + " title", parent_thread: thread === "O" ? null : "O" }, then), ...extra });
  put(file, old("O", { goal: true }), old("K", { goal: false }), old("ODD", { goal: "yes" }));
  const events = await readEvents(file);
  expect(events.map((e) => e.thread)).toEqual(["O", "K", "ODD"]);
  for (const t of reduceThreads(events)) expect("goal" in t).toBe(false);
  for (const args of [["ls"], ["show", "O"], ["brief"], ["brief", "--json"]]) expect((await feed(file, args, { live: "", now })).code).toBe(0);
  expect((await feed(file, ["brief"], { live: "", now })).out).toStartWith("L0 brief · all repos\nIDLE 2: K(3d), ODD(3d)\nBLOCKED 0\nLIVE 0\nready 2\n");
  expect((await feed(file, ["post", "--repo", "r", "--title", "new", "--thread", "N", "--parent", "O"], { now })).code).toBe(0);
  expect("goal" in JSON.parse(lines(file).at(-1))).toBe(false);
  const picked = (out) => out.split("\n").slice(1).filter(Boolean).map((l) => l.split(" ")[0]).sort();
  expect(picked((await feed(file, ["prune", "--dry-run"], { live: "", now })).out)).toEqual(["K", "ODD"]);
  await feed(file, ["withdraw", "N", "no"], { now });
  expect(picked((await feed(file, ["prune", "--dry-run"], { live: "", now: now + 3 * 86400e3 })).out)).toEqual(["K", "O", "ODD"]);
  expect(() => makeEvent({ thread: "X", repo: "r", author: "a", role: "orchestrator", kind: "intent", title: "x", goal: true })).toThrow("unknown fields: goal");
});

test("brief never prints Force, active Os or loose, in text or --json, and loomr okr and post --okr exit 2 and write nothing", async () => {
  const file = tempFile();
  await treeSeed(file);
  for (const args of [["brief"], ["brief", "--repo", "r"], ["brief", "--json"]]) {
    const r = await feed(file, args, { live: "t5,t6" });
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/Force|active Os|\(\d+ loose\)|◎|KR✓|okr/);
  }
  const view = JSON.parse((await feed(file, ["brief", "--json"], { live: "t5,t6" })).out);
  expect(Object.keys(view).sort()).toEqual(["blocked", "idle", "live", "observing", "ratchet", "ready", "repo", "seq", "stale"]);
  const n = lines(file).length;
  for (const [args, msg] of [[["okr"], "okr"], [["post", "--repo", "r", "--title", "x", "--thread", "X", "--okr"], "--okr"]]) {
    const r = await feed(file, args);
    expect(r.code).toBe(2);
    expect(r.err).toContain(msg);
  }
  expect(lines(file)).toHaveLength(n);
  expect((await feed(file, ["--help"])).out ?? "").not.toMatch(/okr/i);
});

test("reparent hangs a top-level thread on a parent, moves it to another and detaches it; ls and show follow at once with no ghost children", async () => {
  const file = tempFile();
  await treeSeed(file);
  const snap = async (id) => JSON.parse((await feed(file, ["ls", "--all", "--json"], { live: "t5,t6" })).out).find((t) => t.thread === id);
  const n = lines(file).length;

  const up = await feed(file, ["reparent", "L1", "--parent", "O2", "predates O2"]);
  expect(up).toMatchObject({ code: 0, err: "" });
  expect(up.out).toMatch(/^ok e\w+ L1\n$/);
  expect(lines(file)).toHaveLength(n + 1);
  const ev = (await readEvents(file)).at(-1);
  expect(ev).toMatchObject({ kind: "reparent", role: "orchestrator", thread: "L1", repo: "r", parent_thread: "O2", needs: [], body: "predates O2" });
  expect((await snap("L1")).parent_thread).toBe("O2");
  expect((await snap("O2")).children).toEqual(["L1"]);
  expect((await feed(file, ["ls"], { live: "t5,t6" })).out).toMatch(/^L1 LIVE:t6 r \^O2 /m);
  const show = (await feed(file, ["show", "O2"], { live: "t5,t6" })).out;
  expect(show.split("\n")[0]).toContain("children:L1");
  expect((await feed(file, ["show", "L1"], { live: "t5,t6" })).out).toMatch(/\[lead\/reparent\] orch@t1 → \^O2\n  predates O2/);

  expect((await feed(file, ["reparent", "L1", "--parent", "O1", "--role", "human"])).code).toBe(0);
  expect((await snap("O2")).children).toEqual([]);
  expect((await snap("O1")).children).toEqual(["K1", "K2", "L1"]);

  expect((await feed(file, ["reparent", "L1", "--parent", "none"])).code).toBe(0);
  expect((await snap("L1")).parent_thread).toBe(null);
  expect((await snap("O1")).children).toEqual(["K1", "K2"]);
  expect((await feed(file, ["ls"], { live: "t5,t6" })).out).toMatch(/^L1 LIVE:t6 r v:abc1234✓ now lone live$/m);
  expect((await readEvents(file)).at(-1)).toMatchObject({ kind: "reparent", parent_thread: null, role: "orchestrator" });
});

test("reparent keeps a blocked thread blocked, dedupes on --idempotency-key, and rejects every bad input with exit 2 and zero events", async () => {
  const file = tempFile();
  await treeSeed(file);
  await feed(file, ["post", "--repo", "r", "--title", "A", "--thread", "A"]);
  await feed(file, ["post", "--repo", "r", "--title", "B", "--thread", "B", "--parent", "A"]);
  await feed(file, ["post", "--repo", "r", "--title", "C", "--thread", "C", "--parent", "B"]);

  expect((await feed(file, ["reparent", "B1", "--parent", "O1"])).code).toBe(0);
  const b1 = JSON.parse((await feed(file, ["ls", "--json"], { live: "" })).out).find((t) => t.thread === "B1");
  expect(b1).toMatchObject({ parent_thread: "O1", status: "BLOCKED:needs_input", blocked_reason: "which way?" });

  const first = await feed(file, ["reparent", "L2", "--parent", "O2", "--idempotency-key", "k1"]);
  const again = await feed(file, ["reparent", "L2", "--parent", "O1", "--idempotency-key", "k1"]);
  expect(again.out).toBe(first.out.replace(/^ok/, "dup"));

  const n = lines(file).length;
  const bad = [
    [["reparent", "L2"], /reparent needs --parent/],
    [["reparent", "--parent", "O1"], /reparent needs <thread>/],
    [["reparent", "NOPE", "--parent", "O1"], /unknown thread: NOPE/],
    [["reparent", "L2", "--parent", "NOPE"], /unknown thread: NOPE/],
    [["reparent", "A", "--parent", "A"], /cannot be its own parent/],
    [["reparent", "A", "--parent", "B"], /cycle: B is under A/],
    [["reparent", "A", "--parent", "C"], /cycle: C is under A/],
    [["reparent", "O5", "--parent", "O1"], /retired: O5 is WITHDRAWN/],
    [["reparent", "L2", "--parent", "O5"], /retired: O5 is WITHDRAWN/],
    [["reparent", "L2", "--parent", "O1", "--role", "worker"], /--role for reparent must be lead\|human/],
  ];
  for (const [args, msg] of bad) {
    const r = await feed(file, args);
    expect([args.join(" "), r.code]).toEqual([args.join(" "), 2]);
    expect(r.err).toMatch(msg);
  }
  expect(lines(file)).toHaveLength(n);
  expect(() => makeEvent({ kind: "reparent", role: "orchestrator", thread: "A", repo: "r", author: "o", parent_thread: "B", needs: ["C"] })).toThrow(/needs are set on intent events only/);
  expect(() => makeEvent({ kind: "progress", role: "worker", thread: "A", repo: "r", author: "o", parent_thread: "B" })).toThrow(/parent_thread is set on intent and reparent events only/);
});


async function rollupFeed() {
  const file = tempFile();
  const post = (thread, extra = []) => feed(file, ["post", "--repo", "r", "--title", thread, "--thread", thread, ...extra]);
  const pass = async (thread, head) => {
    await feed(file, ["reply", thread, "--kind", "evidence", "--cmd", "t", "--exit", "0", "--head", head, "ok"]);
    await feed(file, ["verify", "--repo", "r", "--head", head, "--", "true"]);
  };
  const snap = async () => Object.fromEntries(JSON.parse((await feed(file, ["ls", "--all", "--json"], { live: "" })).out).map((t) => [t.thread, t]));
  const ready = async () => JSON.parse((await feed(file, ["ls", "--ready", "--json"], { live: "" })).out).map((t) => t.thread).sort();
  return { file, post, pass, snap, ready };
}

test("rollup: parents with a non-retired child leave --ready; A, then O, is VERIFIED:children once A1 and A2 are, releasing needs; a new open child reopens both", async () => {
  const { file, post, pass, snap, ready } = await rollupFeed();
  await post("O");
  await post("A", ["--parent", "O"]);
  await post("A1", ["--parent", "A"]);
  await post("A2", ["--parent", "A"]);
  await post("D", ["--needs", "A"]);
  await post("W", ["--parent", "A"]);
  await feed(file, ["withdraw", "W", "dropped"]);
  await post("E");
  await post("EX", ["--parent", "E"]);
  await feed(file, ["withdraw", "EX", "dropped"]);
  expect(await ready()).toEqual(["A1", "A2", "E"]);

  await pass("A1", "a1a1a1a1");
  expect((await snap()).A.status).toBe("OPEN");
  await pass("A2", "a2a2a2a2");
  let s = await snap();
  expect([s.A.status, s.A.verified, s.D.needs_open, s.E.status, s.O.status]).toEqual(["VERIFIED:children", true, [], "OPEN", "VERIFIED:children"]);
  expect(await ready()).toEqual(["D", "E"]);
  expect((await feed(file, ["ls", "--filter", "open", "--json"], { live: "" })).out).not.toContain('"thread":"A"');

  await post("A3", ["--parent", "A"]);
  s = await snap();
  expect([s.A.status, s.A.verified, s.D.needs_open, s.O.status]).toEqual(["OPEN", false, ["A"], "OPEN"]);
  await feed(file, ["withdraw", "A3", "dropped"]);
  expect((await snap()).A.status).toBe("VERIFIED:children");
  await post("A4");
  await feed(file, ["reparent", "A4", "--parent", "A"]);
  expect((await snap()).A.status).toBe("OPEN");
});

test("rollup: O → A → A1 → A1a propagates bottom-up; a dispatched, evidenced or blocked parent keeps its own rule; a parent cycle stays unverified", async () => {
  const { file, post, pass, snap } = await rollupFeed();
  await post("O");
  await post("A", ["--parent", "O"]);
  await post("A1", ["--parent", "A"]);
  await post("A1a", ["--parent", "A1"]);
  for (const p of ["P", "Q", "B"]) { await post(p, ["--parent", "O"]); await post(p + "1", ["--parent", p]); }
  await feed(file, ["dispatch", "P", "--worker", "w", "--terminal", "t9", "--accept", "go"]);
  await feed(file, ["reply", "Q", "--kind", "evidence", "--cmd", "t", "--exit", "0", "--head", "deadbeef", "mine"]);
  await feed(file, ["reply", "B", "--kind", "blocked", "--blocked-kind", "needs_input", "which?"]);
  expect((await snap()).A.status).toBe("OPEN");
  await pass("A1a", "1a1a1a1a");
  for (const p of ["P", "Q", "B"]) await pass(p + "1", p.charCodeAt(0).toString(16).repeat(4));
  const s = await snap();
  expect(["A1", "A"].map((id) => s[id].status)).toEqual(["VERIFIED:children", "VERIFIED:children"]);
  expect(["P", "Q", "B"].map((id) => [s[id].status, s[id].verified])).toEqual([["STALE", false], ["STALE", false], ["BLOCKED:needs_input", false]]);
  expect([s.O.status, s.O.verified]).toEqual(["OPEN", false]);

  const ev = (thread, kind, extra = {}) => makeEvent({ thread, repo: "r", author: "a", role: "orchestrator", kind, ...extra });
  const loop = reduceThreads([ev("X", "intent", { title: "x", parent_thread: "Y" }), ev("Y", "intent", { title: "y", parent_thread: "X" })]);
  expect(loop.map((t) => [t.thread, t.status, t.verified])).toEqual([["X", "OPEN", false], ["Y", "OPEN", false]]);
});

test("brief: BLOCKED/LIVE with cursor, ready/stale top 5 with +N more, --repo and --json, <= 3KB at 40 threads", async () => {
  const file = tempFile();
  const post = (args) => feed(file, ["post", ...args]);
  await post(["--repo", "r", "--title", "Win the launch", "--thread", "O1"]);
  await post(["--repo", "r", "--title", "kid done", "--thread", "K1", "--parent", "O1"]);
  await post(["--repo", "r", "--title", "kid running", "--thread", "K2", "--parent", "O1"]);
  await feed(file, ["reply", "K1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "ok"]);
  await feed(file, ["verify", "--repo", "r", "--head", "abc1234", "--", "true"]);
  await feed(file, ["dispatch", "K2", "--worker", "w", "--terminal", "tlive", "--accept", "go"]);
  const k2cursor = idOf(await feed(file, ["reply", "K2", "--kind", "progress", "half way"]));
  await post(["--repo", "r", "--title", "Needs a call", "--thread", "B1", "--parent", "O1"]);
  const b1cursor = idOf(await feed(file, ["reply", "B1", "--kind", "blocked", "--blocked-kind", "needs_input", "A or B?"]));
  for (let i = 1; i <= 7; i++) await post(["--repo", "r", "--title", "ready " + i, "--thread", "R" + i]);
  for (let i = 1; i <= 6; i++) {
    await post(["--repo", "r", "--title", "stale " + i, "--thread", "S" + i]);
    await feed(file, ["dispatch", "S" + i, "--worker", "w", "--terminal", "tdead" + i, "--accept", "go"]);
  }
  await post(["--repo", "other", "--title", "elsewhere", "--thread", "X1"]);

  const out = (await feed(file, ["brief"], { live: "tlive" })).out;
  const lines = out.trimEnd().split("\n");
  expect(lines[0]).toBe("L0 brief · all repos");
  expect(lines[1]).toBe("BLOCKED 1");
  expect(out).toContain("BLOCKED 1\n  B1 BLOCKED:needs_input r cursor:" + b1cursor + " now Needs a call\n");
  expect(out).toContain("LIVE 1\n  K2 LIVE:tlive r cursor:" + k2cursor + " now kid running\n");
  const block = (name) => lines.slice(lines.findIndex((l) => l.startsWith(name + " ")), lines.findIndex((l) => l.startsWith(name + " ")) + 7);
  expect(block("ready")[0]).toBe("ready 8");
  expect(block("ready").slice(1, 6).every((l) => / cursor:e\w+ now /.test(l))).toBe(true);
  expect(block("ready")[6]).toBe("  +3 more");
  expect(block("stale")[0]).toBe("stale 6");
  expect(block("stale")[6]).toBe("  +1 more");
  expect(lines.at(-2)).toBe("L1: loomr show <T> --since <cursor> · L2: loomr body <event_id>");
  expect(lines.at(-1)).toMatch(/^seq \d+$/);
  expect(out).not.toContain("half way");

  const scoped = (await feed(file, ["brief", "--repo", "other"], { live: "tlive" })).out;
  expect(scoped).toContain("L0 brief · other\n");
  expect(scoped).toContain("ready 1\n  X1 cursor:");
  expect(scoped).toContain("BLOCKED 0\nLIVE 0\n");
  const view = JSON.parse((await feed(file, ["brief", "--repo", "r", "--json"], { live: "tlive" })).out);
  expect(view.blocked.map((t) => [t.thread, t.cursor])).toEqual([["B1", b1cursor]]);
  expect([view.ready.count, view.ready.top.length, view.stale.count, view.stale.top.length]).toEqual([7, 5, 6, 5]);

  const big = tempFile();
  const long = "渐进式披露热启动层编排者上下文压缩恢复钩子全局地图".repeat(3);
  for (let i = 0; i < 40; i++) {
    await feed(big, ["post", "--repo", "roubao-mainline", "--title", long + i, "--thread", "ROUBAO-LONG-THREAD-" + i]);
    if (i % 2) await feed(big, ["dispatch", "ROUBAO-LONG-THREAD-" + i, "--worker", "w", "--terminal", "t" + i, "--accept", "go"]);
    else await feed(big, ["reply", "ROUBAO-LONG-THREAD-" + i, "--kind", "blocked", "--blocked-kind", "awaiting_approval", "pick"]);
  }
  const live = Array.from({ length: 40 }, (_, i) => "t" + i).join(",");
  for (const args of [["brief"], ["brief", "--repo", "roubao-mainline"]]) {
    const text = (await feed(big, args, { live })).out;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(3072);
    expect(text).toContain("BLOCKED 20\n");
    expect(text).toMatch(/\+\d+ more/);
    expect(text.trimEnd().split("\n").at(-2)).toBe("L1: loomr show <T> --since <cursor> · L2: loomr body <event_id>");
    expect(text.trimEnd().split("\n").at(-1)).toMatch(/^seq \d+$/);
  }
});

test("reply --kind evidence --url stores evidence.url sparsely, show prints it, and old evidence without url still reads", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "r", "--title", "t", "--thread", "T"]);
  expect((await feed(file, ["reply", "T", "--kind", "evidence", "--cmd", "c", "--exit", "0", "--head", "abcdef12", "--summary", "首页", "--url", " http://100.110.54.23:8765/ ", "ok"])).code).toBe(0);
  expect((await feed(file, ["reply", "T", "--kind", "evidence", "--cmd", "c", "--exit", "0", "--head", "abcdef13", "plain"])).code).toBe(0);
  const raw = lines(file).map((l) => JSON.parse(l));
  expect(raw[1].evidence).toEqual({ cmd: "c", exit: 0, head: "abcdef12", summary: "首页", url: "http://100.110.54.23:8765/" });
  expect("url" in raw[2].evidence).toBe(false);
  const old = makeEvent({ thread: "T", repo: "r", author: "a", role: "worker", kind: "evidence", body: "legacy", evidence: { cmd: "x", exit: 0, head: "abcdef14", summary: null } });
  put(file, old);
  expect((await readEvents(file)).filter((e) => e.kind === "evidence")).toHaveLength(3);
  const shown = (await feed(file, ["show", "T"])).out;
  expect(shown).toContain("⊢ $ c · exit 0 · @abcdef1 · 首页 · 🔗 http://100.110.54.23:8765/");
  expect(reduceThreads(await readEvents(file))[0].artifacts).toMatchObject([{ url: "http://100.110.54.23:8765/", label: "首页", thread: "T", explicit: true }]);

  for (const [args, msg] of [
    [["reply", "T", "--kind", "progress", "--url", "http://x", "p"], "--url goes with reply --kind evidence only"],
    [["reply", "T", "--kind", "evidence", "--url", "  ", "p"], "--url needs a non-empty"],
    [["verify", "--repo", "r", "--head", "abcdef12", "--url", "http://x", "--", "true"], "--url goes with reply --kind evidence only"],
  ]) {
    const r = await feed(file, args);
    expect(r.code).toBe(2);
    expect(r.err).toContain(msg);
  }
  expect(lines(file)).toHaveLength(4);
  expect(() => makeEvent({ thread: "T", repo: "r", author: "a", role: "worker", kind: "evidence", body: "x", evidence: { cmd: null, exit: null, head: null, summary: null, url: "" } })).toThrow("evidence.url");
  expect(() => makeEvent({ thread: "T", repo: "r", author: "a", role: "worker", kind: "evidence", body: "x", evidence: { cmd: null, exit: null, head: null, summary: null, link: "x" } })).toThrow("evidence keys");
});

test("a thread's artifacts are its own latest 2 pins: explicit --url first, newest first, links in cmd/summary as fallback", async () => {
  const file = tempFile();
  const step = async (args) => { expect((await feed(file, args)).code).toBe(0); await Bun.sleep(3); };
  for (const k of ["K1", "K2", "K3"]) await step(["post", "--repo", "r", "--title", k, "--thread", k]);
  await step(["reply", "K1", "--kind", "evidence", "--cmd", "curl https://a.example/x.", "--exit", "0", "--head", "abcdef12", "inferred"]);
  await step(["reply", "K1", "--kind", "evidence", "--summary", "B 版", "--url", "https://b.example/", "explicit"]);
  await step(["reply", "K1", "--kind", "evidence", "--cmd", "curl https://newest-inferred.example/", "--exit", "0", "--head", "abcdef13", "inferred later"]);
  await step(["reply", "K2", "--kind", "evidence", "--summary", "预览 见 https://c.example/p。", "legacy style"]);
  const pins = Object.fromEntries(reduceThreads(await readEvents(file)).map((t) => [t.thread, t.artifacts.map((a) => [a.url, a.label, a.explicit])]));
  expect(pins.K1.map(([url]) => url)).toEqual(["https://b.example/", "https://newest-inferred.example/"]);
  expect(pins.K2).toEqual([["https://c.example/p", "预览 见 。", false]]);
  expect(pins.K3).toEqual([]);
});

const CLI_DIR = join(import.meta.dir, "../cli");
const specifiers = (file) => [...readFileSync(join(CLI_DIR, file), "utf8").matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'`]([^"'`]+)["'`]/gm)].map((m) => m[1]);
test("cli/db.js imports no cli/ module and cli/ledger.js only cli/db.js, statically or dynamically: the rest is node:, bun: and the pure kernel", () => {
  const outside = (file) => { const specs = specifiers(file); expect(specs.length).toBeGreaterThan(0); return [...new Set(specs.filter((s) => !s.startsWith("node:") && !s.startsWith("bun:") && !s.startsWith("../core/")))]; };
  expect([outside("db.js"), outside("ledger.js")]).toEqual([[], ["./db.js"]]);
});
test("no cli/ module but main.js imports cli/feed.js or cli/serve.js, none imports cli/main.js, and both adapters load cli/commands.js", () => {
  const importers = (name) => readdirSync(CLI_DIR).filter((f) => f.endsWith(".js") && specifiers(f).some((s) => new RegExp("(^|/)" + name + "\\.js$").test(s) && (s.startsWith("./") || s.includes("/cli/")))).sort();
  expect(importers("feed")).toEqual(["main.js"]);
  expect(importers("commands")).toEqual(expect.arrayContaining(["feed.js", "serve.js"]));
  expect(importers("serve")).toEqual(["main.js"]);
  expect(importers("main")).toEqual([]);
});
test("cli/feed.js re-exports nothing of cli/ledger.js or cli/commands.js", async () => {
  const [feed, ledger, commands] = await Promise.all([import("../cli/feed.js"), import("../cli/ledger.js"), import("../cli/commands.js")]);
  expect(Object.keys(feed).filter((k) => k in ledger || k in commands)).toEqual([]);
  expect(readFileSync(join(CLI_DIR, "feed.js"), "utf8")).not.toMatch(/^export\s*(\*|\{[^}]*\}\s*from)/m);
});
test("ledger.js terminalRuntime draws runtime.js runtimeOf's auto line, and the fold uses it", async () => {
  const { terminalRuntime } = await import("../core/ledger.js");
  for (const id of ["block:abc", "block:", "t1", "hc:t1", "blocks", "x:block:1"]) expect([id, terminalRuntime(id)]).toEqual([id, runtimeOf(id)]);
  const at = (terminal) => makeEvent({ thread: "R", repo: "r", author: "a", role: "lead", kind: "dispatch", assignee: { worker: "w", terminal } });
  const runtimes = (terminal) => foldThreads([makeEvent({ thread: "R", repo: "r", author: "a", role: "lead", kind: "intent", title: "t" }), at(terminal)])[0].runtime;
  expect([runtimes("block:9"), runtimes("t9")]).toEqual(["rex", "hc"]);
});

async function pruneSeed(file) {
  const post = (thread, extra = [], repo = "r") => feed(file, ["post", "--repo", repo, "--title", "t " + thread, "--thread", thread, ...extra]);
  await post("O");
  await post("K", ["--parent", "O"]);
  await post("G", ["--parent", "K"]);
  for (const t of ["OPEN1", "STALE1", "LIVE1", "BLOCKED1", "VER1", "FRESH1", "P", "NEEDED"]) await post(t);
  await post("C", ["--parent", "P"]);
  await post("NEEDER", ["--needs", "NEEDED"]);
  await post("ZS", [], "s");
  await feed(file, ["dispatch", "STALE1", "--worker", "w", "--terminal", "tgone", "--accept", "go"]);
  for (const [t, term] of [["LIVE1", "t6"], ["C", "t8"], ["NEEDER", "t9"]]) await feed(file, ["dispatch", t, "--worker", "w", "--terminal", term, "--accept", "go"]);
  await feed(file, ["reply", "BLOCKED1", "--kind", "blocked", "--blocked-kind", "needs_input", "which way?"]);
  await feed(file, ["reply", "VER1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"]);
  await feed(file, ["verify", "--repo", "r", "--head", "abc1234", "--", "true"]);
}

test("prune withdraws OPEN/STALE threads idle past --older-than, whole idle subtrees included; dry-run previews and writes nothing; LIVE, BLOCKED, VERIFIED, fresh and depended-on threads survive", async () => {
  const file = tempFile();
  await pruneSeed(file);
  const later = Date.now() + 3 * 86400e3;
  const live = "t6,t8,t9";
  await feed(file, ["reply", "FRESH1", "--kind", "progress", "still on it"], { now: later - 3600e3 });
  const before = lines(file).length;
  const dry = await feed(file, ["prune", "--dry-run"], { live, now: later });
  expect(dry.code).toBe(0);
  expect(dry.out).toStartWith("would prune 6 threads idle > 48h (dry run, nothing written)\n");
  const named = (out) => out.split("\n").slice(1).filter(Boolean).map((l) => l.split(" ")[0]).sort();
  expect(named(dry.out)).toEqual(["G", "K", "O", "OPEN1", "STALE1", "ZS"]);
  expect(lines(file).length).toBe(before);
  expect((await feed(file, ["prune", "--older-than", "4d", "--dry-run"], { live, now: later })).out).toBe("nothing to prune: no OPEN/STALE thread idle > 4d\n");
  const r = await feed(file, ["prune", "--older-than", "48h", "--repo", "r"], { live, now: later });
  expect(r.code).toBe(0);
  expect(r.out).toStartWith("pruned 5 threads idle > 48h\n");
  expect(lines(file).length).toBe(before + 5);
  const added = (await readEvents(file)).slice(-5);
  expect(added.map((e) => [e.kind, e.thread, e.body]).sort()).toEqual(["G", "K", "O", "OPEN1", "STALE1"].map((t) => ["withdraw", t, "pruned: stale thread > 48h"]));
  const status = Object.fromEntries(reduceThreads(await readEvents(file), live.split(",")).map((t) => [t.thread, t.status]));
  expect(status).toMatchObject({ OPEN1: "WITHDRAWN", STALE1: "WITHDRAWN", O: "WITHDRAWN", K: "WITHDRAWN", G: "WITHDRAWN", LIVE1: "LIVE:t6", BLOCKED1: "BLOCKED:needs_input", FRESH1: "OPEN", P: "OPEN", C: "LIVE:t8", NEEDED: "OPEN", NEEDER: "LIVE:t9", ZS: "OPEN" });
  expect(status.VER1).toStartWith("VERIFIED:");
  expect((await feed(file, ["prune", "--repo", "r"], { live, now: later })).out).toStartWith("nothing to prune");
  expect(lines(file).length).toBe(before + 5);
  expect((await feed(file, ["show", "OPEN1"])).out).toContain("[lead/intent]");
});

test("prune rejects a malformed --older-than with exit 2 and writes nothing; Nm, Nh and Nd parse", async () => {
  const file = tempFile();
  await pruneSeed(file);
  const before = lines(file).length;
  for (const bad of ["2w", "48", "h", "0h", "-1d", "1.5h", "abc", ""]) {
    const r = await feed(file, ["prune", "--older-than", bad], { live: "", now: Date.now() + 9e9 });
    expect([bad, r.code, r.err]).toEqual([bad, 2, "--older-than must be <N>m|<N>h|<N>d, e.g. 48h"]);
  }
  expect(lines(file).length).toBe(before);
  for (const ok of ["90m", "2h", "1d"]) expect((await feed(file, ["prune", "--older-than", ok, "--dry-run"], { live: "" })).code).toBe(0);
  expect((await feed(file, ["prune", "--older-than", "1m", "--dry-run"], { live: "", now: Date.now() + 120e3 })).out).toStartWith("would prune");
});

test("incremental cache matches a full parse/fold across steady reads, appends here and elsewhere, a replaced store and a deleted one", async () => {
  const file = tempFile(), now = Date.parse("2026-12-09T10:00:00Z");
  const check = async (live = ["t9"]) => {
    const cached = await readEvents(file);
    const cold = lines(file).map((l) => JSON.parse(l));
    expect(cached).toEqual(cold);
    expect(readThreads(file)).toEqual(foldThreads(cold));
    expect(reduceThreads(cached, live)).toEqual(reduceThreads(cold, live));
    expect(briefView(cached, reduceThreads(cached, live), { now })).toEqual(briefView(cold, reduceThreads(cold, live), { now }));
    return cached;
  };
  await feed(file, ["post", "--repo", "r", "--title", "O1", "--thread", "O1"], { now });
  await feed(file, ["post", "--repo", "r", "--title", "K1", "--thread", "K1", "--parent", "O1"], { now: now + 1000 });
  await feed(file, ["dispatch", "K1", "--worker", "w1", "--terminal", "t9", "--accept", "go"], { now: now + 2000 });
  const r1 = await check();
  expect(await readEvents(file)).toBe(r1);
  for (const step of [
    ["reply", "K1", "--kind", "progress", "trivial step 1"],
    ["reply", "K1", "--kind", "progress", "trivial step 2"],
    ["reply", "K1", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "--recommend", "A", "choose?"],
    ["reply", "K1", "--kind", "reply", "--role", "human", "A"],
    ["reply", "K1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abcdef1234", "--url", "https://example.com/pr/1", "done"],
    ["verify", "--repo", "r", "--head", "abcdef1", "--", "true"],
    ["reparent", "K1", "--parent", "none", "detach"],
  ]) {
    await feed(file, step, { now: now + 5000 });
    await check(["t9"]);
    await check([]);
  }
  expect(await Bun.spawn(["bun", SRC, "reply", "K1", "--kind", "progress", "from another process"], { env: { ...process.env, FEED_FILE: file, FEED_LIVE: "" }, stdout: "ignore" }).exited).toBe(0);
  expect((await check()).at(-1).body).toBe("from another process");
  const other = tempFile(), gone = () => { for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true }); };
  put(other, JSON.parse(lines(file)[0]));
  closeDb(other);
  gone();
  renameSync(other, file);
  expect((await check()).length).toBe(1);
  gone();
  expect([await readEvents(file), readThreads(file), existsSync(file)]).toEqual([[], [], false]);
});


test("brief flags IDLE threads: unfinished, nothing running, not a shell, quiet > 1h; oldest first in text and --json, <= 3KB at 40 idle threads", async () => {
  const file = tempFile(), now = Date.now(), ago = (h) => now - h * 3600e3;
  const at = (h, args) => feed(file, args, { now: ago(h) });
  await at(5, ["post", "--repo", "r", "--title", "old open", "--thread", "A"]);
  await at(3, ["post", "--repo", "r", "--title", "dead worker", "--thread", "B"]);
  await at(3, ["dispatch", "B", "--worker", "w", "--terminal", "tdead", "--accept", "go"]);
  await at(0, ["post", "--repo", "r", "--title", "fresh", "--thread", "C"]);
  await at(4, ["post", "--repo", "r", "--title", "running", "--thread", "D"]);
  await at(4, ["dispatch", "D", "--worker", "w", "--terminal", "tlive", "--accept", "go"]);
  await at(4, ["post", "--repo", "r", "--title", "asks", "--thread", "E"]);
  await at(4, ["reply", "E", "--kind", "blocked", "--blocked-kind", "needs_input", "A or B?"]);
  await at(4, ["post", "--repo", "r", "--title", "done", "--thread", "F"]);
  await at(4, ["reply", "F", "--kind", "evidence", "--cmd", "t", "--exit", "0", "--head", "fff1234aa", "ok"]);
  await at(4, ["verify", "--repo", "r", "--head", "fff1234", "--", "true"]);
  await at(4, ["post", "--repo", "r", "--title", "shell", "--thread", "P"]);
  await at(2, ["post", "--repo", "r", "--title", "kid", "--thread", "G", "--parent", "P"]);
  await at(4, ["post", "--repo", "r", "--title", "gone", "--thread", "W"]);
  await at(4, ["withdraw", "W", "no"]);
  await at(6, ["post", "--repo", "other", "--title", "elsewhere", "--thread", "X"]);

  const text = (await feed(file, ["brief", "--repo", "r"], { live: "tlive" })).out;
  expect(text).toContain("\nIDLE 3: A(5h), B(3h), G(2h)\nBLOCKED 1\n");
  const view = JSON.parse((await feed(file, ["brief", "--json"], { live: "tlive" })).out);
  expect(view.idle.map((t) => [t.thread, t.status])).toEqual([["X", "OPEN"], ["A", "OPEN"], ["B", "STALE"], ["G", "OPEN"]]);
  expect(view.idle[0].cursor).toMatch(/^e\w+/);
  expect((await feed(file, ["brief"], { live: "tlive", now: ago(10) })).out).not.toContain("IDLE");

  const big = tempFile(), long = "空转自检交付物结项账本老板视角投影".repeat(3);
  for (let i = 0; i < 40; i++) await feed(big, ["post", "--repo", "roubao-mainline", "--title", long + i, "--thread", "ROUBAO-IDLE-THREAD-" + i], { now: ago(2 + i / 10) });
  for (const args of [["brief"], ["brief", "--repo", "roubao-mainline"]]) {
    const out = (await feed(big, args, { live: "" })).out;
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(3072);
    expect(out).toMatch(/^IDLE 40: ROUBAO-IDLE-THREAD-39\(5h\), .*\+\d+ more$/m);
  }
});

test("closes keep no side ledger: verify, withdraw, supersede and prune create no journal dir beside the feed", async () => {
  const file = tempFile(), now = Date.parse("2026-12-09T10:00:00Z"), dir = join(file, "..", "journal");
  const f = (args) => feed(file, args, { now });
  await f(["post", "--repo", "loomr", "--title", "V", "--thread", "V"]);
  await f(["reply", "V", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "aa9020c1234", "--url", "https://preview.example/v", "done"]);
  expect((await f(["verify", "--repo", "loomr", "--head", "aa9020c", "--", "true"])).code).toBe(0);
  await f(["post", "--repo", "loomr", "--title", "dropped", "--thread", "W"]);
  await f(["withdraw", "W", "not needed"]);
  await f(["post", "--repo", "loomr", "--title", "old plan", "--thread", "S"]);
  await f(["supersede", "S", "--by", "V", "moved"]);
  await f(["post", "--repo", "loomr", "--title", "dusty", "--thread", "D"]);
  await feed(file, ["prune", "--older-than", "1h"], { now: now + 7200e3 });
  expect(existsSync(dir)).toBe(false);
  expect(reduceThreads(await readEvents(file)).find((t) => t.thread === "V").artifacts[0].url).toBe("https://preview.example/v");
});

test("skills: both SKILL.md stay short, share the launch prompt's axis verbatim, carry the deliverable, exception, routing, low-water and --url rules, and name no model ID", async () => {
  const { firstPrompt } = await import("../cli/launch.js");
  const read = (n) => readFileSync(join(import.meta.dir, "../skills", n, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
  const orch = read("lead"), worker = read("loomr"), axis = worker.split("\n").find((l) => l.startsWith("> "));
  expect(orch.trimEnd().split("\n").length).toBeLessThanOrEqual(32);
  expect(worker.trimEnd().split("\n").length).toBeLessThanOrEqual(24);
  expect(orch).toContain(axis);
  expect(firstPrompt("T", "")).toContain(axis);
  for (const k of ["Own boundaries", "Mission Command", "Management by Exception", "Reversible decisions", "experiment", "taste preferences", "event-sourced `decision`", "deliverable a human cares about", "Artifact-centric", "--parent", "Route by capability", "Reconcile `IDLE`", "withdraw", "user's pick always wins", "Progressive disclosure", "/compact", "low water", "`HEAD`-bound attestation", "2-round verification circuit breaker"]) expect(orch).toContain(k);
  expect(orch.split("\n").find((l) => l.startsWith("1. "))).toMatch(/hard boundaries.*disjoint `OWNS` \/ `MUST NOT TOUCH`/);
  expect(orch.split("\n").find((l) => l.startsWith("2. "))).toMatch(/`blocked`.*Chat.*`loomr reply <T> --kind decision`.*`withdraw` in the feed.*never a bare `hc send`/);
  expect(orch).not.toMatch(/gemini|opus|sonnet|gpt-|neon/i);
  for (const p of ["skills/lead/SKILL.md", "skills/loomr/SKILL.md", "AGENT.md", "RECIPE.md"]) expect(readFileSync(join(import.meta.dir, "..", p), "utf8")).not.toMatch(/\bokrs?\b|active Os?\b|\bForce:? \d|WIP limit/i);
  for (const k of ["--url", "delivered outcome in plain words", "PR"]) expect(worker).toContain(k);
});

test("skills: the harness rule is one line in both SKILL.md (Golden Path, Drift & Stop-the-line, Contract Ratcheting and Pruning), and no version-step jargon comes back", () => {
  const read = (p) => readFileSync(join(import.meta.dir, "..", p), "utf8");
  const ruleOf = (p) => read(p).split("\n").filter((l) => l.includes("scripts/harness.sh"));
  const skills = ["skills/lead/SKILL.md", "skills/loomr/SKILL.md"], [orch, worker] = skills.map(ruleOf);
  for (const rule of [orch, worker]) {
    expect(rule.length).toBe(1);
    for (const k of ["If the repo has a harness entry", "Golden Path", "the only default path", "never hand-assemble a substitute", "contract drift", "Drift & Stop-the-line", "fail fast", "fix the contract and its regression test, then rerun", "Never bypass it", "Contract Ratcheting", "Contract Pruning: drop an outdated rule only by changing contract and test in one commit"]) expect(rule[0]).toContain(k);
  }
  expect(orch[0]).toMatch(/^6\. .*versioned with the code.*`GREEN`/);
  expect(worker[0]).toMatch(/evidence `--cmd`.*`RED`.*`OWNS`.*`blocked`/);
  for (const k of ["Golden Path", "Drift & Stop-the-line", "Contract Ratcheting", "Contract Pruning"]) expect(read("README.md")).toContain(k);
  for (const p of [...skills, "README.md", "scripts/harness.sh"]) expect(read(p)).not.toMatch(/\bA ?\+ ?\d|Living Harness/i);
});

test("blocked survives orchestrator/worker progress and worker evidence; decision, human reply, dispatch and a later passing verify clear a needs_input", async () => {
  const file = tempFile();
  await seed(file);
  const status = async () => JSON.parse((await feed(file, ["ls", "--json"], { live: "t9" })).out).find((t) => t.thread === "C").status;
  const block = (kind = "needs_input") => feed(file, ["reply", "C", "--kind", "blocked", "--blocked-kind", kind, "A or B?"], { author: "w1", terminal: "t9" });
  await block("awaiting_approval");
  await feed(file, ["reply", "C", "--kind", "progress", "--role", "orchestrator", "顺手记一条进度"]);
  await feed(file, ["reply", "C", "--kind", "progress", "still waiting"], { author: "w1", terminal: "t9" });
  await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"], { author: "w1", terminal: "t9" });
  expect(await status()).toBe("BLOCKED:awaiting_approval");
  expect(JSON.parse((await feed(file, ["ls", "--json", "--filter", "blocked"], { live: "t9" })).out).map((t) => t.thread)).toEqual(["C"]);
  await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "B"]);
  expect(await status()).toBe("LIVE:t9");
  await block();
  await feed(file, ["reply", "C", "--kind", "decision", "--role", "orchestrator", "go A"]);
  expect(await status()).toBe("LIVE:t9");
  await block();
  await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "B"]);
  expect(await status()).toBe("LIVE:t9");
  await block();
  await feed(file, ["dispatch", "C", "--worker", "w2", "--terminal", "t7", "--force", "--accept", "x"]);
  expect(await status()).toBe("STALE");
  await block();
  expect(await status()).toBe("BLOCKED:needs_input");
  await feed(file, ["verify", "--repo", "nawaban", "--head", "abc1234", "--", "true"]);
  expect(await status()).toMatch(/^VERIFIED:abc1234/);
});

test("an awaiting_approval question is a human's: worker/lead replies, decisions and dispatch leave it open; a later verify clears it while preserving approval_asked; a refusal closes it approving nothing", async () => {
  const file = tempFile();
  await seed(file);
  const snap = async (live = "t9") => JSON.parse((await feed(file, ["ls", "--json"], { live })).out).find((t) => t.thread === "C");
  await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"], { author: "w1", terminal: "t9" });
  const ask = () => feed(file, ["reply", "C", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "ship it?"], { author: "w1", terminal: "t9" });
  await ask();
  for (const args of [["reply", "C", "--kind", "reply", "one more detail"], ["reply", "C", "--kind", "reply", "--role", "lead", "fine by me"], ["reply", "C", "--kind", "decision", "--role", "lead", "go"],
    ["dispatch", "C", "--worker", "w1", "--terminal", "t9", "--force", "--accept", "x"]]) {
    expect((await feed(file, args, { author: "w1", terminal: "t9" })).code).toBe(0);
    expect(await snap()).toMatchObject({ status: "BLOCKED:awaiting_approval", blocked_head: "abc1234def", approval: null, approval_asked: true });
  }
  expect((await feed(file, ["verify", "--repo", "nawaban", "--head", "abc1234def", "--", "true"], { author: "w1", terminal: "t9" })).code).toBe(0);
  expect(await snap("")).toMatchObject({ status: "VERIFIED:abc1234", verified: true, blocked_kind: null, approval: null, approval_asked: true });
  for (const no of ["Not now", "no", "Deny", "reject", "cancel", "do NOT merge this yet"]) {
    await ask();
    expect(await snap()).toMatchObject({ status: "BLOCKED:awaiting_approval", blocked_head: "abc1234def", approval: null, approval_asked: true });
    const r = await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", no]);
    expect(r.out).not.toContain("approves");
    expect(await snap()).toMatchObject({ blocked_kind: null, approval: null });
  }
  await ask();
  await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "Approve"]);
  expect(await snap()).toMatchObject({ blocked_kind: null, approval: { head: "abc1234def" } });
});

test("Live is hc's working; an idle/done terminal, or one without a status, is Unverified whatever it handed in", async () => {
  const file = tempFile();
  await seed(file);
  let hcStatus = "working";
  const exec = async (cmd) => (cmd.includes("ls") ? { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t9", state: "live", status: hcStatus }] }), stderr: "" } : { code: 0, stdout: "", stderr: "" });
  const now = Date.now();
  const snapC = async (opts = { exec }) => JSON.parse((await feed(file, ["ls", "--json"], opts)).out).find((t) => t.thread === "C");
  const bareC = () => snapC({ live: "t9" });
  const groupOf = (t) => Object.entries(panel.deliverableGroups([t], new Map(), { now })).find(([, v]) => Array.isArray(v) && v.some((c) => c.thread.thread === "C"))?.[0];
  await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"], { author: "w1", terminal: "t9" });
  await feed(file, ["reply", "C", "--kind", "progress", "--role", "orchestrator", "note"]);
  let c = await snapC();
  expect(c).toMatchObject({ status: "LIVE:t9", terminal_status: "working" });
  expect(c.delivered_at).toBeTruthy();
  expect(groupOf(c)).toBe("live");
  for (const s of ["idle", "done"]) {
    hcStatus = s;
    c = await snapC();
    expect(c).toMatchObject({ status: "LIVE:t9", terminal_status: s });
    expect(groupOf(c)).toBe("unverified");
  }
  const bare = await bareC();
  expect(bare.terminal_status).toBeNull();
  expect(groupOf(bare)).toBe("unverified");
  await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "one more fix"]);
  c = await snapC();
  expect(c.delivered_at).toBeNull();
  expect(groupOf(c)).toBe("unverified");
  expect(groupOf(await bareC())).toBe("unverified");
  await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "fixed"], { author: "w1", terminal: "t9" });
  expect(groupOf(await bareC())).toBe("unverified");
  await feed(file, ["dispatch", "C", "--worker", "w1", "--terminal", "t9", "--force", "--accept", "redo"]);
  c = await bareC();
  expect(c.delivered_at).toBeNull();
  expect(groupOf(c)).toBe("unverified");
  hcStatus = "working";
  expect(groupOf(await snapC())).toBe("live");
});

test("relatedThreads: same-repo parent, then needs, then verified/evidenced siblings newest first; capped at 3, deduped, never cross-repo or retired", async () => {
  const { relatedThreads } = await import("../cli/launch.js");
  const T = (thread, x = {}) => ({ thread, repo: "app", title: thread + " title", status: "OPEN", parent_thread: null, needs: [], verified: false, evidence_head: null, retired: null, updated: "2026-12-01T00:00:00Z", ...x });
  const P = T("P"), N1 = T("N1"), N2 = T("N2");
  const S1 = T("S1", { parent_thread: "P", verified: true, status: "VERIFIED:aaa1111", updated: "2026-12-03T00:00:00Z" });
  const S2 = T("S2", { parent_thread: "P", evidence_head: "bbb2222", status: "STALE", updated: "2026-12-05T00:00:00Z" });
  const S3 = T("S3", { parent_thread: "P" });
  const target = T("ME", { parent_thread: "P", needs: ["N1"] });
  const all = [P, N1, N2, S1, S2, S3, target];
  expect(relatedThreads(target, all)).toEqual([
    { rel: "parent", thread: "P", title: "P title", status: "OPEN" },
    { rel: "needs", thread: "N1", title: "N1 title", status: "OPEN" },
    { rel: "sibling", thread: "S2", title: "S2 title", status: "STALE" },
  ]);
  expect(relatedThreads({ ...target, needs: ["N1", "N2"] }, all).map((r) => r.rel + ":" + r.thread)).toEqual(["parent:P", "needs:N1", "needs:N2"]);
  expect(relatedThreads(target, all, 5).map((r) => r.rel + ":" + r.thread)).toEqual(["parent:P", "needs:N1", "sibling:S2", "sibling:S1"]);
  expect(relatedThreads({ ...target, needs: ["P", "S1"] }, all, 5).map((r) => r.rel + ":" + r.thread)).toEqual(["parent:P", "needs:S1", "sibling:S2"]);
  const far = [T("P", { repo: "other" }), T("N1", { retired: { event: "e", ts: "t", successor: null }, status: "WITHDRAWN" }),
    T("S1", { parent_thread: "P", verified: true, retired: { event: "e", ts: "t", successor: "S2" }, status: "SUPERSEDED:S2" }),
    T("S2", { parent_thread: "P", evidence_head: "c", repo: "other" }), target];
  expect(relatedThreads({ ...target, needs: ["N1", "ME"] }, far)).toEqual([]);
  expect(relatedThreads(T("LONE", { needs: ["NOPE"] }), [T("A", { verified: true }), T("LONE")])).toEqual([]);
});

test("firstPrompt: every launched worker gets the body of skills/loomr/SKILL.md, which stays manual-load, and no frontmatter leaks", async () => {
  const { firstPrompt, WORKER_PROTOCOL } = await import("../cli/launch.js");
  const skill = readFileSync(join(import.meta.dir, "../skills/loomr/SKILL.md"), "utf8");
  const front = skill.match(/^---\n([\s\S]*?)\n---\n/);
  expect(front[1].split("\n")).toContain("disable-model-invocation: true");
  expect(WORKER_PROTOCOL).toBe(skill.slice(front[0].length).trim());
  const p = firstPrompt("T", "x", [{ rel: "parent", thread: "P", title: "Parent", status: "OPEN" }], [{ text: "tried X" }]);
  expect(p).toContain(WORKER_PROTOCOL);
  for (const k of ["Golden Path", "Drift & Stop-the-line", "Contract Ratcheting", "Contract Pruning", "OWNS", "Open no side threads"]) expect(p).toContain(k);
  expect(p).not.toMatch(/disable-model-invocation|^---$|^name: loomr$/m);
  expect(p).toStartWith(WORKER_PROTOCOL + "\n");
  const lines = p.slice(WORKER_PROTOCOL.length + 1).split("\n");
  expect(lines[0]).toBe("You are the worker for thread T. Note: x");
  expect(lines[1]).toBe('Run loomr show T first. Non-blocking environment or tool fault: log it with harness-friction --tool <name> "<symptom>" and keep going.');
  expect(p.slice(WORKER_PROTOCOL.length)).not.toContain("loomr reply");
  expect(p.split("\n").filter((l) => l.startsWith("> You own the implementation")).length).toBe(1);
  expect(p).toEndWith("Related threads (loomr show <ID> as needed):\n- [parent] P: Parent\nDead ends (do NOT retry these failed paths):\n- tried X");
});

test("firstPrompt: prefix-cache layout puts WORKER_PROTOCOL first, so two unrelated threads share a byte-identical prefix from offset 0 and diverge only after it", async () => {
  const { firstPrompt, WORKER_PROTOCOL, DEFAULT_ACCEPT } = await import("../cli/launch.js");
  const a = firstPrompt("ALPHA-1", DEFAULT_ACCEPT);
  const b = firstPrompt("zeta_99", "Ship the schema first.", [{ rel: "parent", thread: "EPIC", title: "Epic", status: "OPEN" }, { rel: "sibling", thread: "S", title: "Sib", status: "STALE" }], [{ text: "tried a full rewrite" }, { text: "tried pinning the old version" }]);
  const prefix = WORKER_PROTOCOL + "\n";
  expect(a.slice(0, prefix.length)).toBe(prefix);
  expect(b.slice(0, prefix.length)).toBe(prefix);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  expect(i).toBeGreaterThanOrEqual(prefix.length);
  for (const dyn of ["ALPHA-1", "zeta_99", "Ship the schema first.", "EPIC", "tried a full rewrite"]) expect(WORKER_PROTOCOL).not.toContain(dyn);
});

test("firstPrompt: no related threads keeps the prompt byte-identical; related ones append door numbers only, never bodies", async () => {
  const { firstPrompt, WORKER_PROTOCOL } = await import("../cli/launch.js");
  const base = firstPrompt("T", "x");
  expect(firstPrompt("T", "x", [])).toBe(base);
  expect(base.split("\n")).toHaveLength(2 + WORKER_PROTOCOL.split("\n").length);
  const withRel = firstPrompt("T", "x", [{ rel: "parent", thread: "P", title: "Parent work", status: "OPEN" }, { rel: "needs", thread: "N", title: "Need", status: "VERIFIED:a" }, { rel: "sibling", thread: "S", title: "Sib", status: "STALE" }]);
  expect(withRel).toBe(base + "\nRelated threads (loomr show <ID> as needed):\n- [parent] P: Parent work\n- [needs] N: Need\n- [sibling] S: Sib");
});

test("dispatch --launch hands the worker its same-repo parent/needs/sibling door numbers, and a thread with none gets the plain prompt", async () => {
  const file = tempFile();
  const rig = launchRig();
  const post = (...a) => feed(file, ["post", "--repo", "app", ...a]);
  await post("--title", "Epic", "--thread", "EPIC", "--body", "SECRET-PARENT-BODY");
  await post("--title", "Schema first", "--thread", "SCHEMA");
  await post("--title", "Done sibling", "--thread", "SIB-OK", "--parent", "EPIC");
  await post("--title", "Idle sibling", "--thread", "SIB-IDLE", "--parent", "EPIC");
  await post("--title", "Dropped sibling", "--thread", "SIB-GONE", "--parent", "EPIC");
  await feed(file, ["post", "--repo", "other", "--title", "Foreign sibling", "--thread", "SIB-FAR", "--parent", "EPIC"]);
  await feed(file, ["reply", "SIB-OK", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234def", "done"], { author: "w1", terminal: "t9" });
  await feed(file, ["reply", "SIB-FAR", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "fff1234def", "done"], { author: "w2", terminal: "t8" });
  await feed(file, ["reply", "SIB-GONE", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "eee1234def", "done"], { author: "w3", terminal: "t7" });
  await feed(file, ["withdraw", "SIB-GONE", "dropped"]);
  await post("--title", "Ship it", "--thread", "SHIP-IT", "--parent", "EPIC", "--needs", "SCHEMA");
  await post("--title", "Alone", "--thread", "ALONE");
  expect((await feed(file, ["dispatch", "SHIP-IT", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--model", "opus"], { exec: rig.exec })).code).toBe(0);
  expect((await feed(file, ["dispatch", "ALONE", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--model", "opus"], { exec: rig.exec })).code).toBe(0);
  const promptOf = (i) => rig.runs[i].at(-1);
  const { firstPrompt, DEFAULT_ACCEPT } = await import("../cli/launch.js");
  expect(promptOf(0)).toBe(firstPrompt("SHIP-IT", DEFAULT_ACCEPT) + "\nRelated threads (loomr show <ID> as needed):\n- [parent] EPIC: Epic\n- [needs] SCHEMA: Schema first\n- [sibling] SIB-OK: Done sibling");
  expect(promptOf(0)).not.toContain("SECRET-PARENT-BODY");
  expect(promptOf(1)).toBe(firstPrompt("ALONE", DEFAULT_ACCEPT));
  expect(promptOf(1)).toContain("harness-friction --tool");
});

test("worker clock: FEED_THREAD worker gets wall-clock, elapsed, idle and 1h cache-TTL pacing on show and reply; lead and other threads stay unchanged", async () => {
  const file = tempFile();
  const t0 = Date.parse("2026-12-10T10:00:00.000Z");
  await feed(file, ["post", "--repo", "app", "--title", "Timed task", "--thread", "TIMED"], { now: t0 });
  await feed(file, ["post", "--repo", "app", "--title", "Other task", "--thread", "OTHER"], { now: t0 });
  await feed(file, ["dispatch", "TIMED", "--worker", "w1", "--terminal", "t9", "--accept", "ship"], { now: t0 });

  const workerCall = (args, now) => run(args, {
    env: { FEED_FILE: file, FEED_THREAD: "TIMED", FEED_AUTHOR: "w1", FEED_TERMINAL: "t9", FEED_LIVE: "t9", LOOM_NO_NOTIFY: "1" },
    exec: fakeRuntimes().exec,
    stdin: () => "",
    now,
  });

  const orchShow = await feed(file, ["show", "TIMED"], { live: "t9", now: t0 + 25 * 60e3 });
  expect(orchShow.out).not.toContain("clock ");

  const otherShow = await workerCall(["show", "OTHER"], t0 + 25 * 60e3);
  expect(otherShow.out).not.toContain("clock ");

  const show25 = (await workerCall(["show", "TIMED"], t0 + 25 * 60e3)).out.trim().split("\n");
  expect(show25.at(-1)).toMatch(/^cursor e/);
  expect(show25.at(-2)).toBe("clock 2026-12-10T10:25:00.000Z · elapsed 25m · idle 25m");

  const rep65 = await workerCall(["reply", "TIMED", "--kind", "progress", "halfway"], t0 + 65 * 60e3);
  const repLines = rep65.out.trim().split("\n");
  expect(repLines[0]).toMatch(/^ok e\S+ TIMED$/);
  expect(repLines[1]).toBe("clock 2026-12-10T11:05:00.000Z · elapsed 1h5m · idle 1h5m · cache-ttl near 1h: report progress or close out");

  const showAfter = (await workerCall(["show", "TIMED"], t0 + 65.5 * 60e3)).out.trim().split("\n");
  expect(showAfter.at(-2)).toBe("clock 2026-12-10T11:05:30.000Z · elapsed 1h5m · idle <1m");
});

test("post rejects a stray positional (a thread id missing its --thread) with exit 2 and writes nothing", async () => {
  const file = tempFile();
  for (const args of [["post", "MY-THREAD", "--repo", "r", "--title", "t"], ["post", "--repo", "r", "--title", "t", "MY-THREAD"]]) {
    const res = await feed(file, args);
    expect([res.code, res.err]).toEqual([2, "post takes no positional arguments — pass --thread <id> (got: MY-THREAD)"]);
  }
  expect(existsSync(file)).toBe(false);
  const ok = await feed(file, ["post", "--repo", "r", "--title", "t", "--thread", "MY-THREAD"]);
  expect([ok.code, ok.out.trim().split(" ")[2]]).toEqual([0, "MY-THREAD"]);
});


test("versioned approval: a blocked pins its head, a human reply approves that one question and head, and a newer question voids it", async () => {
  const file = tempFile();
  await seed(file);
  await feed(file, ["reply", "C", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "aaaaaaa1111", "built"], { author: "w1", terminal: "t9" });
  const ask = await feed(file, ["reply", "C", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "Ship", "--option", "Wait", "ship it?"], { author: "w1", terminal: "t9" });
  expect(ask.code).toBe(0);
  const snap = async () => reduceThreads(await readEvents(file)).find((t) => t.thread === "C");
  expect(await snap()).toMatchObject({ blocked_event_id: idOf(ask), blocked_head: "aaaaaaa1111", approval: null });
  expect((await readEvents(file)).at(-1)).toMatchObject({ kind: "blocked", blocked_head: "aaaaaaa1111" });
  expect((await readEvents(file)).at(-1).evidence).toBeNull();

  const before = lines(file).length;
  for (const pin of [["--for-event", "enot"], ["--for-head", "bbbbbbb2222"]]) {
    const r = await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", ...pin, "Ship"]);
    expect(r.code).toBe(2);
    expect(r.err).toStartWith("approval stale: C ");
  }
  expect(lines(file).length).toBe(before);
  expect((await feed(file, ["reply", "C", "--kind", "progress", "--for-event", idOf(ask), "x"])).err).toContain("--for-event and --for-head go with --kind reply --role human only");

  const ok = await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "--for-event", idOf(ask), "--for-head", "aaaaaaa", "--approve", "Ship"], { author: "victor", terminal: null });
  expect(ok.code).toBe(0);
  expect((await readEvents(file)).at(-1)).toMatchObject({ kind: "reply", role: "human", approval_of: idOf(ask), approved_head: "aaaaaaa1111" });
  const approved = await snap();
  expect(approved).toMatchObject({ blocked_kind: null, blocked_event_id: null, blocked_head: null, approval: { event_id: idOf(ask), head: "aaaaaaa1111", reply_id: idOf(ok), author: "victor" } });
  expect((await feed(file, ["show", "C"])).out).toContain("approves " + idOf(ask) + "@aaaaaaa");
  expect((await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "--for-event", idOf(ask), "Ship"])).err).toBe("approval stale: C asks nothing now, not " + idOf(ask));

  const again = await feed(file, ["reply", "C", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--head", "ccccccc3333", "and now?"], { author: "w1", terminal: "t9" });
  expect(await snap()).toMatchObject({ blocked_event_id: idOf(again), blocked_head: "ccccccc3333", approval: null });
  expect((await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "--for-event", idOf(ask), "Ship"])).err).toBe("approval stale: C now asks " + idOf(again) + ", not " + idOf(ask));
  await feed(file, ["reply", "C", "--kind", "decision", "go on"]);
  const q = await feed(file, ["reply", "C", "--kind", "blocked", "--blocked-kind", "needs_input", "which file?"], { author: "w1", terminal: "t9" });
  expect(await snap()).toMatchObject({ blocked_event_id: idOf(q), blocked_head: null });
  await feed(file, ["reply", "C", "--kind", "reply", "--role", "human", "--for-event", idOf(q), "a.js"]);
  const answer = (await readEvents(file)).at(-1);
  expect([answer.approval_of, answer.approved_head, (await snap()).approval]).toEqual([undefined, undefined, null]);
});

test("versioned approval keys are checked: blocked_head on a blocked only, approval_of on a human reply only, approved_head beside it", () => {
  const base = { repo: "r", author: "a", thread: "T" };
  expect(() => makeEvent({ ...base, role: "worker", kind: "progress", blocked_head: "abc1234" })).toThrow("blocked_head is a non-empty string, on blocked events only");
  expect(() => makeEvent({ ...base, role: "worker", kind: "reply", approval_of: "e1" })).toThrow("approval_of is a non-empty string, on a human reply only");
  expect(() => makeEvent({ ...base, role: "human", kind: "reply", approved_head: "abc1234" })).toThrow("approved_head is a non-empty string, next to approval_of only");
  expect(makeEvent({ ...base, role: "human", kind: "reply", body: "ok", approval_of: "e1", approved_head: "abc1234" })).toMatchObject({ approval_of: "e1", approved_head: "abc1234" });
  expect(reduceThreads([makeEvent({ ...base, role: "worker", kind: "blocked", blocked_kind: "needs_input", body: "?" })])[0]).toMatchObject({ blocked_kind: "needs_input", blocked_head: null, approval: null });
});

test("loomr config apply: invalid JSON, unknown keys, another vendor's model, a bad effort or a duplicate worker name exit 2 naming it on stderr, and config.json stays byte for byte", () => {
  const dir = mkdtempSync(join(tmpdir(), "apply-")), path = join(dir, "config.json");
  const before = '{"lead":{"agent":"claude","model":"opus"},  "note": "hand-written, kept as typed"}\n';
  writeFileSync(path, before);
  const env = { HOME: mkdtempSync(join(tmpdir(), "apply-home-")), LOOMR_CONFIG: path, PATH: "" };
  const apply = (input, ...args) => {
    const p = Bun.spawnSync([process.execPath, SRC, "config", "apply", ...args], { env, stdin: new TextEncoder().encode(input) });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  const refused = [
    ['{"lead": {"agent": "claude",', "config apply: not valid JSON: "],
    ["", "config apply needs a JSON object on stdin or --file, e.g. {"],
    ["[]", "config apply needs a non-empty JSON object with any of lead, worker, workers, auto, decision"],
    ["{}", "config apply needs a non-empty JSON object with any of lead, worker, workers, auto, decision"],
    ['{"leed": {"agent": "claude"}}', "settings take lead, worker, workers, auto, decision, bots, not leed"],
    ['{"lead": {"agent": "claude", "efort": "high"}}', "lead takes agent, model, effort, not efort"],
    ['{"auto": {"wip": 2, "l2": ["claude:opus"]}}', "auto takes wip, l0, l1, not l2"],
    ['{"auto": {"l0": [{"agent": "claude", "model": "opus", "tier": "L0"}]}}', "auto.l0[0] takes agent, model, effort, not tier"],
    ['{"workers": [{"name": "docs", "agent": "claude", "model": "sonnet", "whne": "docs"}]}', "workers[0] takes name, agent, model, effort, when, not whne"],
    ['{"decision": {"provider": "custom", "api_key": "sk-x"}}', "decision takes provider, model, base_url, api_format, api_key_env, light_model, heavy_model, not api_key"],
    ['{"worker": {"agent": "claude", "model": "gpt-5"}}', 'worker: model "gpt-5" belongs to codex, not claude'],
    ['{"workers": [{"name": "deep", "agent": "agy", "model": "opus"}]}', 'workers.deep: model "opus" belongs to claude, not agy'],
    ['{"lead": {"agent": "codex", "effort": "max"}}', 'lead.effort "max" is not a level of codex: pick low|medium|high|xhigh'],
    ['{"auto": {"l1": ["claude:opus", "codex::max"]}}', 'auto.l1: effort "max" is not a level of codex: pick low|medium|high|xhigh, got "codex::max"'],
    ['{"workers": [{"name": "docs", "agent": "claude", "model": "sonnet"}, {"name": "Docs", "agent": "codex"}]}', "workers.Docs: the name is taken twice (names ignore case)"],
    ['{"worker": {"agent": "claude"}}', "worker: claude workers need a model"],
  ];
  for (const [input, reason] of refused) {
    const r = apply(input);
    expect([input, r.code, r.out, r.err.startsWith("feed: " + reason) || r.err]).toEqual([input, 2, "", true]);
    expect([input, readFileSync(path, "utf8")]).toEqual([input, before]);
  }
  const missing = apply("", "--file", join(dir, "nope.json"));
  expect([missing.code, missing.err.startsWith("feed: config apply: cannot read " + join(dir, "nope.json"))]).toEqual([2, true]);
  expect([apply("{}", "extra").code, readFileSync(path, "utf8"), readdirSync(dir)]).toEqual([2, before, ["config.json"]]);
  const ok = apply('{"worker": {"agent": "codex", "model": "gpt-5", "effort": "high"}, "workers": [{"name": "docs", "agent": "claude", "model": "sonnet", "when": "docs and small fixes"}]}');
  expect([ok.code, ok.err, ok.out.split("\n")[0]]).toEqual([0, "", "applied worker, workers to " + path]);
  expect(ok.out).toContain("profile docs · claude:sonnet · docs and small fixes");
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ lead: { agent: "claude", model: "opus" }, note: "hand-written, kept as typed", worker: { agent: "codex", model: "gpt-5", effort: "high" }, workers: [{ name: "docs", agent: "claude", model: "sonnet", when: "docs and small fixes" }] });
  writeFileSync(join(dir, "patch.json"), '{"auto": {"wip": 3, "l0": ["claude:opus:high"], "l1": ["claude:opus", "agy::low"]}}');
  const viaFile = apply("", "--file", join(dir, "patch.json"), "--json"), j = JSON.parse(viaFile.out);
  expect([viaFile.code, j.ok, j.applied, j.path, j.auto.wip, j.auto.l0]).toEqual([0, true, ["auto"], path, 3, [{ agent: "claude", model: "opus", effort: "high" }]]);
  expect(readdirSync(dir).sort()).toEqual(["config.json", "patch.json"]);
});


test("verify wakes the Lead with needs_unlocked exactly once per edge: A1+A2 -> B, A1 -> C-SINGLE, and never an --auto thread", async () => {
  const file = tempFile(), terms = { t1: "working" }, sends = [];
  const exec = async (cmd) => {
    if (cmd[0] === "hc" && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: Object.entries(terms).map(([address, status]) => ({ address, state: "live", status })) }), stderr: "" };
    if (cmd[0] === "hc" && cmd[1] === "send") sends.push(cmd.slice(2));
    return { code: 0, stdout: "", stderr: "" };
  };
  const as = (extra) => (args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "x", ...extra }, ...stand(args, exec), stdin: () => "" });
  const quiet = as({ LOOM_NO_NOTIFY: "1" }), human = as({});
  mkdirSync(join(dirname(file), "orchestrators"), { recursive: true });
  writeFileSync(join(dirname(file), "orchestrators", "t1"), JSON.stringify({ terminal: "t1", repo: "app", agent: "claude", ts: new Date().toISOString() }) + "\n");
  writeFileSync(pidPath(file), String(process.pid));
  const head = { A1: "a1a1a1a1a1", A2: "b2b2b2b2b2" };
  for (const id of ["A1", "A2"]) await quiet(["post", "--repo", "app", "--title", id, "--thread", id]);
  await quiet(["post", "--repo", "app", "--title", "B", "--thread", "B", "--needs", "A1,A2"]);
  await quiet(["post", "--repo", "app", "--title", "C single", "--thread", "C-SINGLE", "--needs", "A1"]);
  await quiet(["post", "--repo", "app", "--title", "B auto", "--thread", "B-AUTO", "--needs", "A1,A2", "--auto", "--owns", "src/"]);
  for (const id of ["A1", "A2"]) await quiet(["reply", id, "--kind", "evidence", "--role", "worker", "--cmd", "t", "--exit", "0", "--head", head[id], "done"]);
  const verify = (id, ...extra) => human(["verify", "--repo", "app", "--head", head[id], ...extra, "--", "true"]);
  const unlocks = () => queued(file).filter((i) => i.kind === "needs_unlocked");

  const v1 = await verify("A1");
  expect(v1.out.split("\n").filter((l) => l.startsWith("unlocked"))).toEqual(["unlocked C-SINGLE (needs A1 verified) · queued t1 (working)"]);
  expect(unlocks().map((i) => [i.thread, i.to, i.kind])).toEqual([["C-SINGLE", "t1", "needs_unlocked"]]);

  const v2 = JSON.parse((await verify("A2", "--json")).out);
  expect(v2.unlocked).toEqual(["B"]);
  expect(unlocks().map((i) => i.thread)).toEqual(["C-SINGLE", "B"]);
  expect(unlocks()[1]).toMatchObject({ kind: "needs_unlocked", repo: "app", msg: "<loomr> B needs_unlocked (needs A1,A2 verified: ready to dispatch) · loomr show B" });

  for (const summary of ["once more", "and again"]) expect((await verify("A2", "--summary", summary)).out).not.toContain("unlocked");
  expect(unlocks().map((i) => i.thread)).toEqual(["C-SINGLE", "B"]);
  terms.t1 = "idle";
  await quiet(["post", "--repo", "app", "--title", "D", "--thread", "D", "--needs", "A1"]);
  await quiet(["post", "--repo", "app", "--title", "A3", "--thread", "A3"]);
  await quiet(["post", "--repo", "app", "--title", "E", "--thread", "E", "--needs", "A3"]);
  await quiet(["reply", "A3", "--kind", "evidence", "--role", "worker", "--cmd", "t", "--exit", "0", "--head", "c3c3c3c3c3", "done"]);
  expect((await human(["verify", "--repo", "app", "--head", "c3c3c3c3c3", "--", "true"])).out).toContain("unlocked E (needs A3 verified) · notified t1");
  expect(sends.at(-1)).toEqual(["t1", "<loomr> E needs_unlocked (needs A3 verified: ready to dispatch) · loomr show E"]);
  expect(unlocks().map((i) => i.thread)).toEqual(["C-SINGLE", "B"]);
});

test("unlockedBy is the edge alone: needs all verified now, some open before; retired, verified and tier threads never", () => {
  const t = (thread, needs_open, extra = {}) => ({ thread, needs: ["A"], needs_open, retired: null, verified: false, tier: null, ...extra });
  const before = [t("B", ["A"]), t("R", ["A"]), t("V", ["A"]), t("L", ["A"]), t("S", [])], after = [t("B", []), t("R", [], { retired: { event: "e" } }), t("V", [], { verified: true }), t("L", [], { tier: "L0" }), t("S", [])];
  const edge = (was) => unlockedBy(after.map((t, i) => ({ thread: t.thread, before: was[i] ?? null, after: t }))).map((x) => x.thread);
  expect([edge(before), edge(after), edge([])]).toEqual([["B"], [], []]);
});

test("brief sums up verified threads whose rework breaker tripped, newest first, at most 5, within 14 days and BRIEF_BYTES", async () => {
  const file = tempFile(), quiet = (args, extra = {}) => feed(file, args, { ...extra, exec: fakeRuntimes().exec });
  const opts = (who) => ({ author: who, terminal: who === "lead" ? "t1" : "w1" });
  const post = (id) => quiet(["post", "--repo", "app", "--title", "goal " + id, "--thread", id]);
  const ev = (id, head) => quiet(["reply", id, "--kind", "evidence", "--role", "worker", "--cmd", "t", "--exit", "0", "--head", head, "done"], opts("w"));
  const redo = (id) => quiet(["reply", id, "--kind", "reply", "--role", "lead", "redo"], opts("lead"));
  const verify = (head) => quiet(["verify", "--repo", "app", "--head", head, "--", "true"]);
  await post("R");
  for (let i = 0; i < 3; i++) { await ev("R", "a0a0a0a0a0"); expect((await redo("R")).code).toBe(0); }
  await ev("R", "a0a0a0a0a0");
  await post("N");
  await ev("N", "b1b1b1b1b1"); await ev("N", "b2b2b2b2b2");
  await verify("b1b1b1b1b1"); await verify("b2b2b2b2b2"); await verify("a0a0a0a0a0");
  const events = await readEvents(file), now = Date.now();
  const view = briefView(events, reduceThreads(events), { now });
  expect(view.ratchet.map((r) => [r.thread, r.reasons])).toEqual([["R", ["rework breaker tripped (>=3 rounds)"]]]);
  expect(view.ratchet[0].cursor).toMatch(/^e\w+/);
  const text = (await feed(file, ["brief"])).out;
  expect(text).toContain("\nRATCHET 1: R(rework breaker tripped (>=3 rounds)) · loomr ratchet <T>\n");
  expect(briefView(events, reduceThreads(events), { now: now + 15 * 864e5 }).ratchet).toEqual([]);
  expect(briefView(events, reduceThreads(events), { now, repo: "other" }).ratchet).toEqual([]);
  const rows = (n, len) => Array.from({ length: n }, (_, i) => ({ thread: "T" + i, status: "BLOCKED:needs_input", repo: "app", cursor: "e" + "x".repeat(20), updated: new Date(now - i * 7200e3).toISOString(), title: "t".repeat(len) }));
  const big = { repo: null, idle: rows(40, 10), blocked: rows(40, 80), live: rows(40, 80), ready: { count: 40, top: rows(5, 80) }, stale: { count: 40, top: rows(5, 80) },
    ratchet: rows(5, 10).map((r) => ({ ...r, reasons: ["rework breaker tripped (>=3 rounds)", "2 dead ends", "3 lead rejections"] })) };
  const out = formatBrief(big, now);
  expect(Buffer.byteLength(out)).toBeLessThanOrEqual(BRIEF_BYTES);
  expect(out).toMatch(/\nRATCHET 5: /);
  for (let k = 7; k > 0; k--) {
    await post("M" + k);
    for (let i = 0; i < 3; i++) { await ev("M" + k, "c" + k + "c".repeat(9)); await redo("M" + k); }
    await ev("M" + k, "c" + k + "c".repeat(9)); await verify("c" + k + "c".repeat(9));
  }
  const many = await readEvents(file);
  expect(briefView(many, foldThreads(many), { now: Date.now() }).ratchet.map((r) => r.thread)).toEqual(["M1", "M2", "M3", "M4", "M5"]);
});

test("view: the threads ls prints for the same flags, and the events show prints for each streamed or named thread", async () => {
  const file = tempFile();
  expect((await feed(file, ["post", "--repo", "a", "--title", "A", "--thread", "A1"])).code).toBe(0);
  expect((await feed(file, ["post", "--repo", "b", "--title", "B", "--thread", "B1"])).code).toBe(0);
  expect((await feed(file, ["reply", "B1", "--kind", "blocked", "--blocked-kind", "needs_input", "q?"])).code).toBe(0);
  expect((await feed(file, ["post", "--repo", "a", "--title", "G", "--thread", "G1"])).code).toBe(0);
  expect((await feed(file, ["withdraw", "G1"])).code).toBe(0);
  const json = async (args) => JSON.parse((await feed(file, args, { live: "" })).out);
  for (const flags of [[], ["--all"], ["--repo", "a"], ["--filter", "blocked"], ["--threads", "A1,G1,NOPE"], ["--all", "--threads", "G1"]]) {
    const view = await json(["view", ...flags, "--json"]), lsFlags = flags.includes("--threads") ? flags.slice(0, flags.indexOf("--threads")) : flags;
    expect(view.threads).toEqual(await json(["ls", ...lsFlags, "--json"]));
    expect(Object.keys(view.events)).toEqual(panel.viewedThreads(view.threads).map((t) => t.thread));
    for (const [id, events] of Object.entries(view.events)) expect(events).toEqual((await json(["show", id, "--json"])).events);
  }
  const all = await json(["view", "--all", "--json"]);
  expect(all.threads.map((t) => t.thread)).toContain("G1");
  expect(Object.keys(all.events)).toEqual(["B1", "A1"]);
  const text = await feed(file, ["view"], { live: "" });
  expect(text.out).toEndWith("events of 2 threads: --json prints them\n");
  expect(text.out).toContain("B1 BLOCKED:needs_input");
  expect(await feed(file, ["view", "B1"])).toMatchObject({ code: 2, err: expect.stringContaining("--threads <a,b> names threads") });
});

test("I3_OWNS_VISIBLE: 2000B+ intent with --owns still prints OWNS: in loomr show header and firstPrompt", async () => {
  const file = tempFile(), rig = launchRig();
  const longBody = "Detailed context paragraph.\n".repeat(120);
  expect(Buffer.byteLength(longBody)).toBeGreaterThan(2000);
  expect((await feed(file, ["post", "--repo", "app", "--title", "Big owned task", "--thread", "BIG-OWNS", "--owns", "cli/db.js,cli/feed.js", "--body", "-"], { input: longBody })).code).toBe(0);

  const shown = (await feed(file, ["show", "BIG-OWNS"], { live: "" })).out;
  const headerLines = shown.split("\n").slice(0, 4);
  expect(headerLines[1]).toBe("# Big owned task");
  expect(headerLines[2]).toBe("OWNS: cli/db.js, cli/feed.js");

  const { firstPrompt } = await import("../cli/launch.js");
  expect(firstPrompt("BIG-OWNS", "ship", [], [], null, ["cli/db.js", "cli/feed.js"])).toContain("\nOWNS: cli/db.js, cli/feed.js");

  expect((await feed(file, ["dispatch", "BIG-OWNS", "--launch", "--runtime", "hc", "--repo-dir", rig.repo, "--model", "opus"], { exec: rig.exec })).code).toBe(0);
  expect(rig.runs[0].at(-1)).toContain("\nOWNS: cli/db.js, cli/feed.js");
});

test("I4_BUDGET_NEVER_SILENT: clipped ls, collapsed show, and brief --after print exact counts / seq footer and exit 2 on invalid args", async () => {
  const file = tempFile();
  for (let i = 1; i <= 35; i++) await feed(file, ["post", "--repo", "app", "--title", "Task " + i, "--thread", "T" + String(i).padStart(2, "0")]);

  const lsDef = (await feed(file, ["ls"], { live: "" })).out;
  expect(lsDef).toContain("30 threads · ");
  expect(lsDef.trimEnd().split("\n").at(-1)).toBe("⋯ 5 more threads hidden · loomr ls --limit 0");

  const lsAll = (await feed(file, ["ls", "--limit", "0"], { live: "" })).out;
  expect(lsAll).toContain("35 threads · ");
  expect(lsAll).not.toContain("more threads hidden");

  const lsFive = (await feed(file, ["ls", "--limit", "5"], { live: "" })).out;
  expect(lsFive).toContain("5 threads · ");
  expect(lsFive.trimEnd().split("\n").at(-1)).toBe("⋯ 30 more threads hidden · loomr ls --limit 0");

  expect(JSON.parse((await feed(file, ["ls", "--json"], { live: "" })).out)).toHaveLength(35);
  expect(JSON.parse((await feed(file, ["ls", "--json", "--limit", "5"], { live: "" })).out)).toHaveLength(5);

  for (const bad of ["-1", "abc", "1.5", ""]) {
    expect((await feed(file, ["ls", "--limit", bad], { live: "" })).code).toBe(2);
    expect((await feed(file, ["brief", "--after", bad], { live: "" })).code).toBe(2);
  }
  expect((await feed(file, ["show", "T01", "--kind", "bogus"], { live: "" })).code).toBe(2);

  for (let i = 1; i <= 6; i++) await feed(file, ["reply", "T01", "--kind", "progress", "step " + i]);
  const showDef = (await feed(file, ["show", "T01"], { live: "" })).out;
  expect(showDef).toContain("⋯ 3 progress events hidden · loomr show T01 --kind progress");
  expect(showDef).toContain("  step 6");
  expect(showDef).not.toContain("  step 1");
  const showProg = (await feed(file, ["show", "T01", "--kind", "progress"], { live: "" })).out;
  expect(showProg).toContain("  step 1");
  expect(showProg).toContain("  step 6");
  expect(showProg).not.toContain("progress events hidden");

  const b1 = (await feed(file, ["brief"], { live: "" })).out;
  const seq1 = Number(b1.trimEnd().split("\n").at(-1).match(/^seq (\d+)$/)[1]);
  expect(seq1).toBe(41);

  const b2 = (await feed(file, ["brief", "--after", String(seq1)], { live: "" })).out;
  expect(b2).toContain("ready 0\n");
  expect(b2.trimEnd().split("\n").at(-1)).toBe("seq " + seq1);
  expect((await feed(file, ["brief", "--after", String(seq1)], { live: "" })).out).toBe(b2);

  await feed(file, ["reply", "T02", "--kind", "progress", "new work"]);
  const b3 = JSON.parse((await feed(file, ["brief", "--after", String(seq1), "--json"], { live: "" })).out);
  expect(b3.seq).toBe(seq1 + 1);
  expect(b3.ready.count).toBe(1);
  expect(b3.ready.top[0].thread).toBe("T02");
});
