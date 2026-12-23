import { test, expect } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvents } from "../cli/ledger.js";
import { foldThreads } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { logText } from "./store-fixture.js";
import { OPEN } from "./launch-fixture.js";

const HEADER = "Dead ends (do NOT retry these failed paths):";

function desk() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dead-end-"))), file = join(root, "loomr.db"), repo = join(root, "app");
  const g = (...args) => Bun.spawnSync(["git", "-C", repo, ...args]);
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const prompts = [];
  const exec = async (cmd) => {
    if (cmd[1] === "run") { prompts.push(cmd.at(-1)); return { code: 0, stdout: JSON.stringify({ address: "tl" + prompts.length }), stderr: "" }; }
    return { code: 0, stdout: JSON.stringify({ terminals: [] }), stderr: "" };
  };
  const loomr = async (...args) => (await run(args, { env: { ...OPEN, FEED_FILE: file, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" }, exec, stdin: () => "" })).out;
  const launch = async () => { await loomr("dispatch", "T", "--launch", "--runtime", "hc", "--repo-dir", repo, "--model", "opus"); return prompts.at(-1); };
  return { file, loomr, launch, post: () => loomr("post", "--repo", "app", "--title", "Try things", "--thread", "T") };
}
const texts = async (file) => foldThreads(await readEvents(file))[0].dead_ends.map((d) => d.text);

test("reply --dead-end persists on the event and folds in order, trimmed and deduped by exact text", async () => {
  const { file, loomr, post } = desk();
  await post();
  await loomr("reply", "T", "--kind", "decision", "--role", "lead", "--dead-end", "  tried A; failed because B  ", "--dead-end=tried C; failed because D", "rejected");
  await loomr("reply", "T", "--kind", "progress", "--dead-end", "tried A; failed because B", "note");
  await loomr("reply", "T", "--kind", "evidence", "--dead-end", "tried E; failed because F", "proof");
  await loomr("reply", "T", "--kind", "blocked", "--blocked-kind", "needs_input", "--dead-end", "Tried E; failed because F", "stuck");
  expect((await readEvents(file))[1].dead_ends).toEqual(["tried A; failed because B", "tried C; failed because D"]);
  expect(await texts(file)).toEqual(["tried A; failed because B", "tried C; failed because D", "tried E; failed because F", "Tried E; failed because F"]);
});

test("a dead end appended after a fold is folded too, and earlier snapshots keep their list", async () => {
  const { file, loomr, post } = desk();
  await post();
  await loomr("reply", "T", "--kind", "progress", "--dead-end", "one", "note");
  const before = foldThreads(await readEvents(file))[0];
  await loomr("reply", "T", "--kind", "progress", "--dead-end", "two", "note");
  expect(await texts(file)).toEqual(["one", "two"]);
  expect(before.dead_ends.map((d) => d.text)).toEqual(["one"]);
});

test("--dead-end refuses an empty text and --kind reply, writing nothing", async () => {
  const { file, loomr, post } = desk();
  await post();
  const log = logText(file);
  await expect(loomr("reply", "T", "--kind", "progress", "--dead-end", "  ", "note")).rejects.toMatchObject({ exit: 2 });
  await expect(loomr("reply", "T", "--kind", "reply", "--dead-end", "x", "note")).rejects.toMatchObject({ exit: 2 });
  expect(logText(file)).toBe(log);
});

test("show lists the dead ends above the log, also with --since, and --json carries them; none means no block", async () => {
  const { loomr, post } = desk();
  await post();
  expect(await loomr("show", "T")).not.toContain("Dead ends");
  await loomr("reply", "T", "--kind", "decision", "--dead-end", "tried A; failed because B", "rejected");
  const shown = await loomr("show", "T");
  expect(shown.split("\n").slice(2, 4)).toEqual(["Dead ends:", expect.stringMatching(/^- tried A; failed because B \(lead e\w+\)$/)]);
  const { cursor, thread } = JSON.parse(await loomr("show", "T", "--json"));
  expect(thread.dead_ends).toEqual([{ id: cursor, ts: expect.any(String), author: "lead", text: "tried A; failed because B" }]);
  expect(await loomr("show", "T", "--since", cursor)).toContain("Dead ends:\n- tried A");
});

test("dispatch --launch puts the 5 most recent dead ends in the prompt, and no section when there are none", async () => {
  const { loomr, launch, post } = desk();
  await post();
  expect(await launch()).not.toContain("Dead ends");
  for (let n = 1; n <= 7; n++) await loomr("reply", "T", "--kind", "decision", "--dead-end", "path " + n, "rejected");
  const prompt = await launch();
  expect(prompt.slice(prompt.indexOf(HEADER)).split("\n")).toEqual([HEADER, "- path 3", "- path 4", "- path 5", "- path 6", "- path 7"]);
});

const DAY = 86400000;
const snap = (thread, over = {}) => ({ thread, repo: "app", title: thread, status: "OPEN", owns: null, changed_files: [], dead_ends: [], parent_thread: null, needs: [], retired: null, ...over });
const de = (text, ts) => ({ id: "e" + text, ts, author: "w", text });

test("recallDeadEnds: OWNS overlap with a past thread's owns or proof changedFiles recalls its dead ends, newest first, same repo, 60-day window, at most 3 and 300 chars", async () => {
  const { recallDeadEnds, RECALL } = await import("../cli/launch.js");
  const now = Date.parse("2026-12-20T00:00:00Z"), at = (d) => new Date(now - d * DAY).toISOString();
  const target = snap("NEW", { owns: ["cli/launch.js"] });
  const all = [
    target,
    snap("OWNS-DIR", { owns: ["cli/"], dead_ends: [de("tried A", at(1))] }),
    snap("PROOF", { changed_files: ["cli/launch.js", "README.md"], dead_ends: [de("tried B", at(2))] }),
    snap("GLOB", { owns: ["cli/*.js"], dead_ends: [de("tried C", at(3)), de("tried D", at(4))] }),
    snap("OLD", { owns: ["cli/launch.js"], dead_ends: [de("tried E", at(61))] }),
    snap("FAR", { repo: "other", owns: ["cli/launch.js"], dead_ends: [de("tried F", at(0))] }),
    snap("APART", { owns: ["web/"], changed_files: ["web/a.js"], dead_ends: [de("tried G", at(0))] }),
  ];
  expect(recallDeadEnds(target, all, now).map((r) => r.thread + ":" + r.text)).toEqual(["OWNS-DIR:tried A", "PROOF:tried B", "GLOB:tried C"]);
  expect(recallDeadEnds({ ...target, owns: null }, all, now)).toEqual([]);
  expect(recallDeadEnds({ ...target, dead_ends: [de("tried A", at(1))] }, all, now).map((r) => r.text)).toEqual(["tried B", "tried C", "tried D"]);
  const long = [target, ...[1, 2, 3].map((n) => snap("L" + n, { owns: ["cli/launch.js"], dead_ends: [de(n + " " + "x".repeat(400), at(n))] }))];
  const lines = recallDeadEnds(target, long, now).map((r) => "- [" + r.thread + "] " + r.text);
  expect(lines.join("\n").length).toBeLessThanOrEqual(RECALL.chars);
  expect(lines.length).toBeGreaterThanOrEqual(1);
});

test("dispatch --launch: a thread with no parent or needs gets a past same-repo thread's dead ends when their OWNS overlap, and none when they do not", async () => {
  const { loomr, launch } = desk();
  await loomr("post", "--repo", "app", "--title", "Old work", "--thread", "OLD", "--owns", "cli/launch.js,cli/feed.js");
  await loomr("reply", "OLD", "--kind", "decision", "--dead-end", "tried bun:sqlite; failed because no db files", "rejected");
  await loomr("post", "--repo", "app", "--title", "Web work", "--thread", "WEB", "--owns", "web/");
  await loomr("reply", "WEB", "--kind", "decision", "--dead-end", "tried a canvas rail", "rejected");
  await loomr("post", "--repo", "app", "--title", "Try things", "--thread", "T", "--owns", "cli/");
  const prompt = await launch();
  expect(prompt.slice(prompt.indexOf(HEADER)).split("\n")).toEqual([HEADER, "- [OLD] tried bun:sqlite; failed because no db files"]);
  expect(prompt).not.toContain("Related threads");
  expect(prompt).not.toContain("canvas rail");
});

test("firstPrompt: recalled dead ends join the thread's own under one header, ahead of the prior-attempt checkpoint", async () => {
  const { firstPrompt } = await import("../cli/launch.js");
  const p = firstPrompt("T", "x", [{ rel: "parent", thread: "P", title: "Parent", status: "OPEN" }, { rel: "dead_end", thread: "OLD", title: "Old", status: "OPEN", text: "tried Y" }], [{ text: "tried X" }], "CHECKPOINT");
  expect(p.slice(p.indexOf("Related threads")).split("\n")).toEqual(["Related threads (loomr show <ID> as needed):", "- [parent] P: Parent", HEADER, "- tried X", "- [OLD] tried Y", expect.stringMatching(/^The last attempt at this thread failed/), "CHECKPOINT"]);
});
