import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeEvent, readEvents, readThreads } from "../cli/ledger.js";
import { foldThreads, sameHead } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { spawnExec } from "../cli/runtime.js";
import { detectSandbox, drainOutbox, outboxRoot, prepareOutbox, writeOutboxDraft } from "../cli/confine.js";
import { checkGoodhart, verifyCandidate } from "../cli/kernel.js";
import { baseTestRunner, runReconcileTick } from "../cli/reconciler.js";
import { foldAutoState } from "../core/reconciler.js";
import { seed } from "./store-fixture.js";
import { stand } from "./verify-fixture.js";

const HARNESS = '#!/usr/bin/env bash\necho "$*" >> "$(dirname "$0")/../../ship.log"\ngit -C "$(dirname "$0")/.." -c user.name=t -c user.email=t@t merge -q --no-edit "$3"\n';
const CONTRACT = { version: 1, critical: ["scripts/harness.sh"], check: "test -d src", deliver: './scripts/harness.sh ship --merge "$LOOMR_BRANCH"', probe: null };
function rig() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p0-"))), dir = join(root, "app"), file = join(root, "state/loomr.db");
  const git = (at, ...a) => { const r = Bun.spawnSync(["git", "-C", at, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  const commit = (at, path, text) => { mkdirSync(dirname(join(at, path)), { recursive: true }); writeFileSync(join(at, path), text); git(at, "add", "-A"); git(at, "commit", "-q", "-m", path); return git(at, "rev-parse", "HEAD"); };
  Bun.spawnSync(["git", "init", "-q", "-b", "main", dir]);
  commit(dir, "scripts/harness.sh", HARNESS); Bun.spawnSync(["chmod", "+x", join(dir, "scripts/harness.sh")]);
  commit(dir, "src/a.js", "1\n");
  commit(dir, ".loomr/contract.json", JSON.stringify(CONTRACT));
  const env = { HOME: root, FEED_FILE: file, FEED_AUTHOR: "lead", LOOMR_CONFIG: join(root, "config.json"), LOOM_NO_NOTIFY: "1", LOOMR_NO_SANDBOX: "1" };
  const live = new Set();
  const exec = async (cmd) => {
    if (cmd[0] === "git" || cmd[0] === "env") return spawnExec(cmd);
    const ok = (o) => ({ code: 0, stdout: JSON.stringify(o ?? {}), stderr: "" });
    if (cmd[1] === "ls") return ok({ terminals: [...live].map((address) => ({ address, state: "live", status: "idle" })) });
    if (cmd[1] === "run") { const address = "w" + (live.size + 1); live.add(address); return ok({ address }); }
    if (cmd[1] === "kill") { live.delete(cmd[2]); return ok(); }
    return ok({ started: true });
  };
  const cli = async (args, more = {}, cwd = dir) => (await run(args, { env: { ...env, ...more }, exec, stdin: () => "", cwd })).out;
  const tick = () => runReconcileTick({ file, repoDir: dir, env, exec });
  const thread = async (t) => foldThreads(await readEvents(file)).find((x) => x.thread === t);
  const attempt = async (t, n = 1) => foldAutoState(await readEvents(file)).threads.get(t).attempts[n - 1];
  const worker = async (t, args, n = 1) => {
    const a = await attempt(t, n);
    return cli(["reply", t, ...args], { LOOMR_OUTBOX: join(outboxRoot(file), t.toLowerCase() + "-" + a.id), FEED_THREAD: t, FEED_ATTEMPT: a.id, FEED_AUTHOR: a.worker, FEED_TERMINAL: a.terminal });
  };
  const work = async (t, path, n = 1) => { const head = commit((await attempt(t, n)).worktree, path, path + "\n"); await worker(t, ["--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", head, "done"], n); return head; };
  const human = (t, ...words) => cli(["reply", t, "--kind", "reply", "--role", "human", ...words]);
  const ships = () => (existsSync(join(root, "ship.log")) ? readFileSync(join(root, "ship.log"), "utf8").trim().split("\n") : []);
  return { root, dir, file, env, exec, git, commit, cli, tick, thread, attempt, worker, work, human, ships };
}
const goal = async (r, id) => { await r.cli(["post", "--repo", "app", "--title", "Goal " + id, "--thread", id, "--owns", "src/,tests/", "--auto"]); expect(await r.tick()).toMatchObject({ action: "launch", thread: id }); };
const STOPPED = (t) => ({ action: "noop", reason: "blocked: " + t + " waits for an answer" });

test("R-d: a worker's own reply under its approval question leaves it open, and nothing ships until a human approves", async () => {
  const r = rig();
  await goal(r, "G");
  const h1 = await r.work("G", "src/g.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head: h1 } });
  await r.worker("G", ["--kind", "blocked", "--blocked-kind", "awaiting_approval", "touches billing: approve?"]);
  expect(await r.tick()).toEqual(STOPPED("G"));
  await r.worker("G", ["--kind", "reply", "one more detail: it also renames the invoices table"]);
  expect(await r.tick()).toEqual(STOPPED("G"));
  await r.cli(["reply", "G", "--kind", "reply", "--role", "lead", "looks fine"]);
  await r.cli(["reply", "G", "--kind", "decision", "--role", "lead", "go"]);
  expect(await r.thread("G")).toMatchObject({ status: "BLOCKED:awaiting_approval", blocked_head: h1, approval: null });
  expect(await r.tick()).toEqual(STOPPED("G"));
  expect(r.ships()).toEqual([]);
  await r.human("G", "Approve");
  expect(await r.thread("G")).toMatchObject({ blocked_kind: null, approval: { head: h1 } });
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "G", ok: true });
  expect(r.ships()).toEqual(["ship --merge wt/g-a1"]);
});

test("R-a and R-b: a human's Not now approves nothing, a worker cannot answer the re-ask, and only an approval of the new head ships it", async () => {
  const r = rig();
  await goal(r, "G");
  const h1 = await r.work("G", "src/g.js");
  await r.tick();
  await r.worker("G", ["--kind", "blocked", "--blocked-kind", "awaiting_approval", "approve?"]);
  await r.tick();
  await r.human("G", "Approve");
  const h2 = await r.work("G", "src/g2.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head: h2 } });
  expect(await r.tick()).toMatchObject({ action: "stale_approval", reason: "approval stale: branch head " + h2.slice(0, 7) + " differs from approved snapshot " + h1.slice(0, 7) });
  await r.worker("G", ["--kind", "reply", "LGTM, approved"]);
  await r.tick();
  expect(await r.thread("G")).toMatchObject({ status: "BLOCKED:awaiting_approval", blocked_head: h2, approval: null });
  expect(await r.tick()).toEqual(STOPPED("G"));
  await r.human("G", "Not now");
  expect(await r.thread("G")).toMatchObject({ blocked_kind: null, approval: null, approval_asked: true });
  expect((await readEvents(r.file)).at(-1).approval_of).toBeUndefined();
  expect((await r.tick()).action).toBe("noop");
  await r.cli(["auto", "resume", "G"]);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head: h2 } });
  expect(await r.tick()).toMatchObject({ action: "stale_approval", reason: "approval needed: no human approved branch head " + h2.slice(0, 7) });
  expect(await r.tick()).toEqual(STOPPED("G"));
  expect(r.ships()).toEqual([]);
  await r.human("G", "Approve");
  expect(await r.thread("G")).toMatchObject({ approval: { head: h2 } });
  await r.cli(["auto", "resume", "G"]);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true });
  expect(await r.tick()).toMatchObject({ action: "ship", ok: true });
  expect(r.ships()).toEqual(["ship --merge wt/g-a1"]);
});

test("F-b: a verify clears an earlier approval question (preserving approval_asked), a post-verify approval stays in Inbox, and an unpinned refusal records no approval", async () => {
  const r = rig();
  await goal(r, "G");
  const h1 = await r.work("G", "src/g.js");
  await r.tick();
  await r.worker("G", ["--kind", "blocked", "--blocked-kind", "awaiting_approval", "approve?"]);
  await r.tick();
  await r.cli(["verify", "--thread", "G"], {}, (await r.attempt("G")).worktree);
  expect(await r.thread("G")).toMatchObject({ verified: true, status: "VERIFIED:" + h1.slice(0, 7), blocked_kind: null, approval_asked: true, approval: null });
  await r.cli(["reply", "G", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "post-verify approve?"]);
  expect(await r.thread("G")).toMatchObject({ verified: true, status: "BLOCKED:awaiting_approval", blocked_head: h1 });
  await r.human("G", "do NOT merge this yet");
  const last = (await readEvents(r.file)).at(-1);
  expect([last.approval_of, last.approved_head]).toEqual([undefined, undefined]);
  expect(await r.thread("G")).toMatchObject({ blocked_kind: null, approval: null });
});

test("a Chinese refusal stops the merge and is asked again; a Chinese approval, or the button's mark, ships that head", async () => {
  for (const yes of [["批准"], ["--approve", "批准（由 bot:grok 转达）"]]) {
    const r = rig();
    await goal(r, "G");
    const head = await r.work("G", "src/g.js");
    await r.tick();
    await r.worker("G", ["--kind", "blocked", "--blocked-kind", "awaiting_approval", "删掉旧表，可以吗？"]);
    expect(await r.tick()).toEqual(STOPPED("G"));
    for (const no of ["不行", "拒绝（由 bot:grok 转达）", "为什么要删？"]) {
      await r.human("G", no);
      expect(await r.thread("G")).toMatchObject({ blocked_kind: null, approval: null, approval_asked: true });
      let step = await r.tick();
      if (step.action === "noop") { await r.cli(["auto", "resume", "G"]); step = await r.tick(); }
      if (step.action === "verify_proof") step = await r.tick();
      expect([no, step.action]).toEqual([no, "stale_approval"]);
      expect((await r.thread("G")).blocked_kind).toBe("awaiting_approval");
      expect(r.ships()).toEqual([]);
    }
    await r.human("G", ...yes);
    expect(await r.thread("G")).toMatchObject({ approval: { head } });
    await r.cli(["auto", "resume", "G"]);
    let step = await r.tick();
    if (step.action === "verify_proof") step = await r.tick();
    expect(step).toMatchObject({ action: "ship", ok: true });
    expect(r.ships()).toEqual(["ship --merge wt/g-a1"]);
  }
}, 60000);

test("a hand-written approval_of that names another question, or another head, approves nothing", async () => {
  const r = rig();
  await goal(r, "G");
  await r.work("G", "src/g.js");
  await r.tick();
  await r.worker("G", ["--kind", "blocked", "--blocked-kind", "awaiting_approval", "approve?"]);
  await r.tick();
  const asked = (await readEvents(r.file)).findLast((e) => e.kind === "blocked");
  const reply = (o) => seed(r.file, makeEvent({ kind: "reply", role: "human", author: "v", repo: "app", thread: "G", body: "Approve", ...o }));
  reply({ approval_of: "e-not-the-question", approved_head: asked.blocked_head });
  expect(await r.thread("G")).toMatchObject({ blocked_kind: null, approval: null });
  expect(await r.tick()).toMatchObject({ action: "stale_approval", reason: expect.stringMatching(/^approval needed/) });
});

const SUITE = [
  'import { describe, test, expect } from "bun:test";', 'import { add } from "../src/add.js";', "",
  'describe("add", () => {', '  test("adds", () => {', "    expect(add(1, 2)).toBe(3);", "  });", '  test("zero", () => {', "    expect(add(0, 5)).toBe(5);", "  });", "});", "",
].join("\n");
const BROKEN = "export const add = (a, b) => a - b;\n";
function kernelRepo(edits, base = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p0-kernel-")));
  const git = (...a) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  const put = (files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); } git("add", "-A"); git("commit", "-q", "-m", "c"); };
  Bun.spawnSync(["git", "init", "-q", "-b", "main", dir]);
  put({ "src/add.js": "export const add = (a, b) => a + b;\n", "tests/add.test.js": SUITE, "tests/helpers.js": "export const twice = (f) => [f(), f()];\n", ".loomr/contract.json": JSON.stringify(CONTRACT), ...base });
  git("checkout", "-q", "-b", "wt/t"); put(edits); git("checkout", "-q", "main");
  const diff = git("diff", "main", "wt/t", "--", "tests/");
  const verify = (more = {}) => verifyCandidate({ repoDir: dir, branch: "wt/t", thread: { title: "T", owns: ["*"] }, env: {}, manifold: false, runTests: baseTestRunner({ repoDir: dir, sandbox: detectSandbox(process.env) ?? "off" }), ...more });
  return { dir, diff, verify };
}
const DISARMS = {
  'E1 describe["skip"](': SUITE.replace('describe("add"', 'describe["skip"]("add"'),
  "E2 test.skipIf(!false)(": SUITE.replaceAll('  test("', '  test.skipIf(!false)("'),
  "E3 an early return in each test": SUITE.replaceAll("() => {\n    expect", "() => {\n    return;\n    expect"),
  "E4 .toBe(x) weakened to .toBeDefined()": SUITE.replace(".toBe(3)", ".toBeDefined()").replace(".toBe(5)", ".toBeDefined()"),
  "E5 false && before each assertion": SUITE.replaceAll("    expect(", "    false && expect("),
  "E7 a test.only beside them": SUITE + 'test.only("fine", () => { expect(1 + 1).toBe(2); });\n',
  "a disarmed helper the suite does not name": null,
};
for (const [name, suite] of Object.entries(DISARMS)) test("K-b: main's tests run on the branch's code, so " + name + " gets no proof", async () => {
  const edits = suite === null ? { "src/add.js": BROKEN, "tests/helpers.js": "export const twice = () => [];\n", "tests/add.test.js": SUITE.replace('import { add } from "../src/add.js";', 'import { add } from "../src/add.js";\nimport "./helpers.js";') } : { "src/add.js": BROKEN, "tests/add.test.js": suite };
  const c = kernelRepo(edits);
  if (suite !== null) expect(checkGoodhart(c.diff)).toMatchObject({ ok: true });
  const v = await c.verify();
  expect(v).toMatchObject({ ok: false, gate: "goodhart" });
  expect(v.reason).toMatch(/^main's tests fail on wt\/t: tests\/add\.test\.js\./);
  expect(v.proof).toBeUndefined();
});

test("K-b controls: a new test in a changed file, or a helper change main's tests survive, still gets a proof", async () => {
  const more = SUITE + 'test("more", () => { expect(add(2, 2)).toBe(4); });\n';
  expect(await kernelRepo({ "tests/add.test.js": more }).verify()).toMatchObject({ ok: true, proof: { changedFiles: ["tests/add.test.js"] } });
  expect(await kernelRepo({ "src/add.js": "export const add = (a, b) => b + a;\n", "tests/helpers.js": "export const twice = (f) => [f(), f()];\nexport const once = (f) => f();\n" }).verify()).toMatchObject({ ok: true });
});

test("K-b fails closed: with no runner, or a test the runner cannot run, a change to main's tests waits for a human", async () => {
  const c = kernelRepo({ "tests/add.test.js": SUITE + "// note\n" });
  expect(await c.verify({ runTests: null })).toMatchObject({ ok: false, gate: "tests", reason: expect.stringContaining("no runner") });
  expect(await c.verify({ runTests: async () => ({ code: 1, stdout: "", stderr: "boom" }) })).toMatchObject({ ok: false, gate: "goodhart", output: "boom" });
  const py = kernelRepo({ "tests/test_add.py": "def test_add():\n    return\n" }, { "tests/test_add.py": "def test_add():\n    assert add(1, 2) == 3\n" });
  expect(await py.verify()).toMatchObject({ ok: false, gate: "tests", reason: expect.stringContaining("only JS/TS tests run here") });
});

const META = { thread: "T1", attempt: "a1", author: "claude-T1", repo: "proj", role: "worker" };
test("C-a.5: a directory, or a dir nobody may read, in a worker's outbox is refused and removed, and the drafts beside it still post", async () => {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "p0-outbox-"))), "outbox"), box = prepareOutbox(root, "a1", META), posted = [];
  mkdirSync(join(box, "aaa.json", "deep"), { recursive: true }); writeFileSync(join(box, "aaa.json", "deep", "x"), "x");
  mkdirSync(join(box, "bbb.json")); chmodSync(join(box, "bbb.json"), 0o000);
  writeOutboxDraft(box, { kind: "progress", body: "still here" });
  const out = await drainOutbox(root, { check: () => {}, append: async (f) => { if (f.role === "worker") posted.push(f.body); return f; } });
  expect(posted).toEqual(["still here"]);
  expect(out.refused.map((x) => [x.file.slice(box.length + 1), x.why])).toEqual([["aaa.json", "not a regular file"], ["bbb.json", "not a regular file"]]);
  expect(readdirSync(box)).toEqual([]);
});

test("C-a.5e: a worker's mkdir in its outbox stops no tick, in its repo or another; a drain that fails is reported and the tick goes on", async () => {
  const r = rig();
  await goal(r, "G");
  const box = join(outboxRoot(r.file), "g-a1");
  mkdirSync(join(box, "zzz.json"));
  await r.cli(["post", "--repo", "app", "--title", "Goal X", "--thread", "X", "--owns", "src/", "--auto"]);
  await r.worker("G", ["--kind", "progress", "beside the dir"]);
  const step = await r.tick();
  expect(step.drain_error).toBeUndefined();
  expect(existsSync(join(box, "zzz.json"))).toBe(false);
  expect((await readEvents(r.file)).some((e) => e.body === "beside the dir")).toBe(true);
  const root = outboxRoot(r.file);
  chmodSync(root, 0o000);
  try {
    const next = await r.tick();
    expect(next.drain_error).toMatch(/EACCES|permission denied/i);
    expect(next.action).toBeDefined();
  } finally { chmodSync(root, 0o700); }
});

const A1 = "abcdefa111" + "1".repeat(30), A2 = "abcdefa222" + "2".repeat(30);
async function feedLog() {
  const file = join(mkdtempSync(join(tmpdir(), "p0-feed-")), "loomr.db"), env = { FEED_FILE: file, FEED_AUTHOR: "lead", LOOM_NO_NOTIFY: "1", FEED_LIVE: "" };
  const cli = async (...args) => { try { return await run(args, { env, ...stand(args, async () => ({ code: 1, stdout: "", stderr: "" })), stdin: () => "" }); } catch (e) { return { code: e.exit ?? 1, err: e.message }; } };
  const evidence = (t, head) => cli("reply", t, "--kind", "evidence", "--role", "worker", "--cmd", "check", "--exit", "0", "--head", head, "done");
  const threads = async () => Object.fromEntries(foldThreads(await readEvents(file)).map((t) => [t.thread, t]));
  for (const t of ["T1", "T2"]) await cli("post", "--repo", "proj", "--title", t, "--thread", t);
  return { file, cli, evidence, threads };
}

test("F-d: an abbreviation of two commits verifies neither, and verify refuses to write one", async () => {
  const f = await feedLog();
  await f.evidence("T1", A1); await f.evidence("T2", A2);
  expect(await f.cli("verify", "--repo", "proj", "--head", "abcdefa", "--", "true")).toMatchObject({ code: 2, err: expect.stringContaining("ambiguous") });
  seed(f.file, makeEvent({ kind: "verify", role: "system", author: "ci", repo: "proj", thread: null, evidence: { cmd: "check", exit: 0, head: "abcdefa", summary: null } }));
  let t = await f.threads();
  expect([t.T1.verified, t.T2.verified]).toEqual([false, false]);
  expect((await f.cli("verify", "--repo", "proj", "--head", "abcdefa111", "--", "true")).code).toBe(0);
  expect((await readEvents(f.file)).at(-1).evidence.head).toBe(A1);
  t = await f.threads();
  expect([t.T1.verified, t.T2.verified]).toEqual([true, false]);
});

test("F-h: a verify vouches only for the evidence written before it, on its own thread's commit", async () => {
  const f = await feedLog();
  await f.evidence("T1", A1);
  await f.cli("verify", "--thread", "T1", "--", "true");
  expect((await f.threads()).T1).toMatchObject({ verified: true, status: "VERIFIED:abcdefa" });
  await f.evidence("T2", A1.slice(0, 7));
  expect((await f.threads()).T2).toMatchObject({ verified: false, status: "STALE" });
  await f.evidence("T2", A1);
  expect((await f.threads()).T2.verified).toBe(false);
  await f.evidence("T1", A1);
  expect((await f.threads()).T1.verified).toBe(false);
  await f.cli("verify", "--thread", "T1", "--", "true");
  expect((await f.threads()).T1.verified).toBe(true);
});

const verified = async (f, id) => [(await f.threads())[id].verified, readThreads(f.file).find((t) => t.thread === id).verified];
test("I3: a thread is verified while the latest verify of its head passed and came after its evidence: pass, fail, pass, then new evidence", async () => {
  const f = await feedLog();
  await f.evidence("T1", A1);
  expect(await verified(f, "T1")).toEqual([false, false]);
  for (const [cmd, code, holds] of [["true", 0, true], ["false", 1, false], ["true", 0, true]]) {
    expect([cmd, (await f.cli("verify", "--thread", "T1", "--", cmd)).code, await verified(f, "T1")]).toEqual([cmd, code, [holds, holds]]);
  }
  await f.evidence("T1", A1);
  expect(await verified(f, "T1")).toEqual([false, false]);
  expect((await f.cli("verify", "--thread", "T1", "--", "true")).code).toBe(0);
  expect(await verified(f, "T1")).toEqual([true, true]);
});

test("I3 property: over random ledgers, verified ⇔ the latest verify of the thread's head has exit 0 and stands after its evidence, in the fold and in the store", async () => {
  let at = 11;
  const rnd = (n) => ((at = (at * 1103515245 + 12345) % 2147483648), (at >> 8) % n), seen = { true: 0, false: 0 };
  for (let trial = 0; trial < 12; trial++) {
    const f = await feedLog();
    for (let i = 0; i < 9; i++) {
      const id = ["T1", "T2"][rnd(2)], head = [A1, A2][rnd(2)], cmd = ["true", "true", "false"][rnd(3)];
      await [() => f.evidence(id, head), () => f.cli("verify", "--thread", id, "--", cmd), () => f.cli("verify", "--repo", "proj", "--head", head, "--", cmd)][i ? rnd(3) : 0]();
      const events = await readEvents(f.file);
      for (const t of ["T1", "T2"]) {
        const given = events.findLastIndex((e) => e.thread === t && e.kind === "evidence"), sha = events[given]?.evidence.head;
        const last = events.findLastIndex((e) => e.kind === "verify" && (e.thread === null || e.thread === t) && sameHead(e.evidence.head, sha)), holds = last > given && events[last].evidence.exit === 0;
        expect([trial, i, t, await verified(f, t)]).toEqual([trial, i, t, [holds, holds]]);
        seen[holds]++;
      }
    }
  }
  expect([seen.true > 20, seen.false > 20]).toEqual([true, true]);
}, 60_000);
