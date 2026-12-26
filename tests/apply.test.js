import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvents, fullBody } from "../cli/ledger.js";
import { foldThreads } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { logText, refuse } from "./store-fixture.js";

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "apply-")), file = join(dir, "state/loomr.db"), env = { HOME: dir, FEED_FILE: file, FEED_AUTHOR: "lead", FEED_TERMINAL: "t1", FEED_LIVE: "" };
  const cli = async (args, stdin = "", now) => (await run(args, { env, stdin: () => stdin, cwd: dir, ...(now ? { now } : {}) })).out;
  const apply = (plan, args = [], now) => cli(["apply", "-", ...args], typeof plan === "string" ? plan : JSON.stringify(plan), now);
  return { dir, file, cli, apply, log: () => (existsSync(file) ? logText(file) : ""), events: () => readEvents(file) };
}
const step = (id, needs = [], more = {}) => ({ id, title: "Step " + id, body: "do " + id, owns: ["cli/" + id + ".js"], needs, ...more });
const PLAN = { repo: "app", steps: [step("a"), step("b", ["a"]), step("c", ["b"], { owns: ["deploy/"] })] };

test("apply posts every step as a thread, with local needs turned into the new thread ids", async () => {
  const r = rig(), out = JSON.parse(await r.apply(PLAN, ["--json"]));
  const [a, b, c] = out.created.map((x) => x.thread);
  expect(out).toEqual({ ok: true, repo: "app", created: [
    { alias: "a", thread: a, needs: [], owns: ["cli/a.js"] },
    { alias: "b", thread: b, needs: [a], owns: ["cli/b.js"] },
    { alias: "c", thread: c, needs: [b], owns: ["deploy/"] },
  ] });
  expect(new Set([a, b, c]).size).toBe(3);
  const events = await r.events();
  expect(events.map((e) => [e.kind, e.role, e.author, e.terminal, e.repo, e.thread, e.title, e.body, e.owns, e.needs])).toEqual([
    ["intent", "orchestrator", "lead", "t1", "app", a, "Step a", "do a", ["cli/a.js"], []],
    ["intent", "orchestrator", "lead", "t1", "app", b, "Step b", "do b", ["cli/b.js"], [a]],
    ["intent", "orchestrator", "lead", "t1", "app", c, "Step c", "do c", ["deploy/"], [b]],
  ]);
  const threads = foldThreads(events);
  expect(threads.map((t) => t.needs_open)).toEqual([[], [a], [b]]);
});

test("steps are written in topological order whatever the plan's order, ties in the plan's own", async () => {
  const r = rig(), plan = { repo: "app", steps: [step("d", ["b", "c"]), step("c", ["a"]), step("b", ["a"]), step("a")] };
  const { created } = JSON.parse(await r.apply(plan, ["--json"])), id = Object.fromEntries(created.map((x) => [x.alias, x.thread]));
  expect(created.map((x) => x.alias)).toEqual(["a", "c", "b", "d"]);
  expect(created.at(-1).needs).toEqual([id.b, id.c]);
  expect((await r.events()).map((e) => e.thread)).toEqual(created.map((x) => x.thread));
});

test("needs may name an existing thread; owns may be left out, --repo wins over the plan", async () => {
  const r = rig();
  await r.cli(["post", "--repo", "app", "--title", "old", "--thread", "T1"]);
  const plan = { repo: "app", steps: [{ id: "a", title: "A", owns: ["./src/", "src/"], needs: ["T1", "T1"] }, { id: "z", title: "Z", needs: ["a"] }] };
  const out = JSON.parse(await r.apply(plan, ["--json", "--repo", "other"]));
  expect(out).toMatchObject({ repo: "other", created: [{ needs: ["T1"], owns: ["src/", "src/"] }, { needs: [out.created[0].thread], owns: [] }] });
  expect((await r.events()).slice(1).map((e) => [e.repo, "owns" in e, e.body])).toEqual([["other", true, null], ["other", false, null]]);
});

const BAD = {
  "not JSON": ["{", /not valid JSON/],
  "no object": ["[]", /must be an object/],
  "no repo": [{ steps: [step("a")] }, /names no repo/],
  "no steps": [{ repo: "app", steps: [] }, /non-empty array/],
  "steps missing": [{ repo: "app" }, /non-empty array/],
  "unknown plan key": [{ ...PLAN, step: [] }, /unknown key: step/],
  "unknown step key": [{ repo: "app", steps: [step("a"), step("b", [], { need: ["a"] })] }, /step b has an unknown key: need/],
  "step is no object": [{ repo: "app", steps: ["a"] }, /step 1 is not an object/],
  "no id": [{ repo: "app", steps: [step("")] }, /step 1 needs a non-empty id/],
  "duplicate id": [{ repo: "app", steps: [step("a"), step("a")] }, /duplicate step id: a/],
  "blank title": [{ repo: "app", steps: [step("a", [], { title: " " })] }, /non-empty title/],
  "body no string": [{ repo: "app", steps: [step("a", [], { body: 1 })] }, /body must be a string/],
  "a tier": [{ repo: "app", steps: [step("a", [], { tier: "L0" })] }, /step a has an unknown key: tier/],
  "owns no array": [{ repo: "app", steps: [step("a", [], { owns: "cli/" })] }, /owns must be an array/],
  "needs no array": [{ repo: "app", steps: [step("a"), step("b", "a")] }, /needs must be an array/],
  "unknown reference": [{ repo: "app", steps: [step("a"), step("b", ["ghost"])] }, /step b needs ghost, which is neither/],
  "ambiguous reference": [{ repo: "app", steps: [step("T1"), step("b", ["T1"])] }, /both a step and an existing thread/],
  "self cycle": [{ repo: "app", steps: [step("a", ["a"])] }, /cycle: a -> a/],
  "cycle behind a good step": [{ repo: "app", steps: [step("x"), step("a", ["c", "x"]), step("b", ["a"]), step("c", ["b"])] }, /cycle: a -> c -> b -> a/],
};
for (const [name, [plan, message]] of Object.entries(BAD)) {
  test("a faulty plan is refused whole, nothing written: " + name, async () => {
    const r = rig();
    await r.cli(["post", "--repo", "app", "--title", "old", "--thread", "T1"]);
    const before = r.log();
    for (const args of [[], ["--dry-run"]]) await expect(r.apply(plan, args)).rejects.toMatchObject({ exit: 2, message: expect.stringMatching(message) });
    expect(r.log()).toBe(before);
  });
}

test("--dry-run prints the resolved order with placeholders and never touches the log", async () => {
  const r = rig(), plan = { ...PLAN, steps: [...PLAN.steps].reverse() };
  expect(await r.apply(plan, ["--dry-run"])).toBe("would apply 3 steps to app (dry run, nothing written)\n  1. a owns:cli/a.js\n  2. b needs:<a> owns:cli/b.js\n  3. c needs:<b> owns:deploy/\n");
  expect(JSON.parse(await r.apply(plan, ["--dry-run", "--json"]))).toEqual({ ok: true, repo: "app", dryRun: true, planned: [
    { alias: "a", thread: "<a>", needs: [], owns: ["cli/a.js"] }, { alias: "b", thread: "<b>", needs: ["<a>"], owns: ["cli/b.js"] }, { alias: "c", thread: "<c>", needs: ["<b>"], owns: ["deploy/"] },
  ] });
  expect(existsSync(join(r.dir, "state"))).toBe(false);
});

test("the plan comes from a file, - or a bare stdin; a missing file and a second argument are refused", async () => {
  const r = rig(), path = join(r.dir, "plan.json");
  writeFileSync(path, JSON.stringify(PLAN));
  expect(await r.cli(["apply", path])).toMatch(/^applied 3 steps to app\n  1\. a t\w{10} owns:cli\/a\.js\n  2\. b t\w{10} needs:t\w{10} owns:cli\/b\.js\n  3\. c /);
  expect(await r.cli(["apply"], JSON.stringify({ repo: "app", steps: [step("a")] }))).toStartWith("applied 1 step to app\n");
  await expect(r.cli(["apply", join(r.dir, "none.json")])).rejects.toMatchObject({ exit: 2 });
  await expect(r.cli(["apply", path, "x"])).rejects.toMatchObject({ exit: 2 });
  expect((await r.events()).length).toBe(4);
  expect(await r.cli(["apply", "--help"])).toContain("loomr apply [<file>|-] [--repo <r>] [--dry-run] [--json]");
});

test("a long body goes to its blob whole, and 400 steps within one millisecond get 400 threads", async () => {
  const r = rig(), long = "context ".repeat(400), now = Date.now();
  await r.apply({ repo: "app", steps: [step("a", [], { body: long })] });
  const [e] = await r.events();
  expect(e.body_ref.bytes).toBe(long.length);
  expect(await fullBody(r.file, e)).toBe(long);
  const { created } = JSON.parse(await r.apply({ repo: "app", steps: Array.from({ length: 400 }, (_, i) => step("s" + i, i ? ["s" + (i - 1)] : [])) }, ["--json"], now));
  expect(new Set(created.map((x) => x.thread)).size).toBe(400);
  expect(foldThreads(await r.events()).length).toBe(401);
});

test("a plan the store refuses halfway leaves no step behind, and the next apply lands it whole", async () => {
  const r = rig();
  await r.cli(["post", "--repo", "app", "--title", "old", "--thread", "T1"]);
  const before = r.log(), allow = refuse(r.file, "NEW.payload LIKE '%Step c%'");
  await expect(r.apply(PLAN)).rejects.toThrow("the store refused");
  expect(r.log()).toBe(before);
  allow();
  await r.apply(PLAN);
  expect((await r.events()).map((e) => e.title)).toEqual(["old", "Step a", "Step b", "Step c"]);
});
