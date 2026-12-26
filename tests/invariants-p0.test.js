import { test, expect } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeEvent, readEvents, readThreads } from "../cli/ledger.js";
import { foldThreads, sameHead } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { drainOutbox, prepareOutbox, writeOutboxDraft } from "../cli/confine.js";
import { seed } from "./store-fixture.js";
import { stand } from "./verify-fixture.js";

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
