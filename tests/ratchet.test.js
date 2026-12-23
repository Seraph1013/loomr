import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { run } from "../cli/feed.js";
import { spawnExec } from "../cli/runtime.js";
import { evaluateRatchet, isFixThread, isProduction, reworkTrippedEver } from "../core/ratchet.js";
import { CRITICAL as HARD_SET } from "../core/contract.js";

const NOW = Date.parse("2026-12-16T12:00:00Z"), DAY = 864e5;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
let n = 0;
const ev = (kind, role, extra = {}) => ({ id: "e" + ++n, ts: ago(1), thread: "T", repo: "app", author: role, role, kind, evidence: null, ...extra });
const evidence = (head) => ev("evidence", "worker", { evidence: { cmd: "bun test", exit: 0, head, summary: null } });
const decision = () => ev("decision", "orchestrator", { body: "rejected" });
const rework = () => ev("reply", "orchestrator", { body: "redo" });
const T = { thread: "T", repo: "app", title: "feat: a thing", dead_ends: [] }, FIX = { ...T, title: "fix(cli): a thing" };
const verdict = (input) => evaluateRatchet({ thread: T, now: NOW, ...input });
const fixes = (file, days) => days.map((d, i) => ({ ref: "c" + file.length + "x" + i + "0000000", ts: ago(d), files: [file] }));

test("single thread: a dead end or two lead rejections trigger, each named in the reasons; several evidence heads alone do not", () => {
  const dead = verdict({ thread: { ...T, dead_ends: [{ id: "e1", text: "tried A; failed because B" }] } });
  expect([dead.trigger, dead.reasons, dead.deadEnds]).toEqual([true, ["1 dead end"], ["tried A; failed because B"]]);
  const heads = verdict({ events: [evidence("aaaaaaa1"), evidence("bbbbbbb2"), evidence("ccccccc3"), evidence("aaaaaaa")] });
  expect([heads.trigger, heads.reasons]).toEqual([false, []]);
  const rejected = verdict({ events: [evidence("aaaaaaa1"), decision(), evidence("aaaaaaa1"), decision()] });
  expect([rejected.trigger, rejected.reasons]).toEqual([true, ["2 lead rejections"]]);
});

test("a clean one-pass thread does not trigger, and decisions that answer no delivery are not rejections", () => {
  const clean = verdict({ events: [ev("intent", "orchestrator"), ev("dispatch", "orchestrator"), decision(), evidence("aaaaaaa1"), decision(), decision()] });
  expect(clean).toEqual({ trigger: false, reasons: [], deadEnds: [], hotFiles: [], brief: null });
  const other = verdict({ events: [evidence("aaaaaaa1"), { ...evidence("bbbbbbb2"), thread: "U" }, { ...decision(), thread: "U" }] });
  expect(other.trigger).toBe(false);
});

test("the rework breaker having tripped once triggers, even after a human ruling reset it; fewer rounds do not", () => {
  const rounds = (n) => Array.from({ length: n }, () => [evidence("aaaaaaa1"), rework()]).flat();
  const tripped = [...rounds(3), ev("reply", "human", { body: "go on" }), evidence("aaaaaaa1")];
  expect([reworkTrippedEver(tripped, "T"), reworkTrippedEver(rounds(2), "T"), reworkTrippedEver(tripped, "U")]).toEqual([true, false, false]);
  expect(verdict({ events: tripped })).toMatchObject({ trigger: true, reasons: ["rework breaker tripped (>=3 rounds)"] });
  expect(verdict({ events: [...rounds(2), ev("reply", "human", { body: "go on" }), ...rounds(2)] }).trigger).toBe(false);
});

test("hot files: on a fix thread, three fixes to one of its production files within 14 days trigger; ignored paths and older fixes never do", () => {
  const hot = verdict({ thread: FIX, changedFiles: ["cli/feed.js", "tests/x.test.js"], fileHistory: [...fixes("cli/feed.js", [1, 5, 13]), ...fixes("cli/other.js", [1, 2, 3])] });
  expect([hot.trigger, hot.hotFiles, hot.reasons]).toEqual([true, ["cli/feed.js"], ["cli/feed.js fixed 3 times in 14d"]]);
  for (const f of ["tests/feed-cli.test.js", "web/smoke.js", "web/dist/index.html", "README.md", "skills/lead/SKILL.md", "docs/a.js", "preview.png", "docs/plan/\u4e2d\u6587.md"]) {
    expect([f, isProduction(f), verdict({ thread: FIX, changedFiles: [f], fileHistory: fixes(f, [1, 2, 3]) }).trigger]).toEqual([f, false, false]);
  }
  expect(verdict({ thread: FIX, changedFiles: ["cli/feed.js"], fileHistory: fixes("cli/feed.js", [1, 2, 15]) }).trigger).toBe(false);
  expect(verdict({ thread: FIX, changedFiles: ["cli/feed.js"], fileHistory: fixes("cli/feed.js", [1, 2]), windowDays: 14 }).trigger).toBe(false);
  expect(verdict({ thread: FIX, changedFiles: [], fileHistory: fixes("cli/feed.js", [1, 2, 3]) }).trigger).toBe(false);
});

test("hot files count only on a fix thread: a feature that touches a hot file is no pitfall", () => {
  const input = { changedFiles: ["cli/feed.js"], fileHistory: fixes("cli/feed.js", [1, 2, 3]) };
  expect(verdict(input)).toMatchObject({ trigger: false, hotFiles: [] });
  for (const title of ["fix(cli): a thing", "hotfix: a", "Revert x", "a bug in feed", "close the bug", "\u4fee\u590d feed", "\u4fee feed"]) expect([title, isFixThread(title), verdict({ ...input, thread: { ...T, title } }).trigger]).toEqual([title, true, true]);
  for (const title of ["feat: a thing", "prefix the ids", "debug panel", null]) expect([title, isFixThread(title)]).toEqual([title, false]);
});

test("hot files count fix threads with files, once per commit, in the same repo only", () => {
  const thread = (id, head, extra = {}) => ({ thread: id, repo: "app", title: "fix(cli): " + id, updated: ago(2), evidence_head: head, files: ["cli/feed.js"], ...extra });
  const history = fixes("cli/feed.js", [1, 2]);
  const twoThreads = [thread("A", "aaaaaaa9"), thread("B", "bbbbbbb9")];
  expect(verdict({ thread: FIX, changedFiles: ["cli/feed.js"], fileHistory: history, allThreads: twoThreads }).hotFiles).toEqual(["cli/feed.js"]);
  const dupes = [thread("A", history[0].ref), thread("B", history[1].ref.slice(0, 8))];
  expect(verdict({ thread: FIX, changedFiles: ["cli/feed.js"], fileHistory: history, allThreads: dupes }).trigger).toBe(false);
  const elsewhere = [thread("A", "aaaaaaa9", { repo: "other" }), thread("B", "bbbbbbb9", { title: "feat: not a fix" }), thread("C", "ccccccc9", { updated: ago(20) })];
  expect(verdict({ thread: FIX, changedFiles: ["cli/feed.js"], fileHistory: history, allThreads: elsewhere }).trigger).toBe(false);
});

test("the brief is a minimal worker prompt: executable check only, red-before-green, standard ship for tests, critical halt", () => {
  const { brief } = verdict({ thread: { ...FIX, dead_ends: ["tried A; failed because B"] }, changedFiles: ["cli/feed.js"], fileHistory: fixes("cli/feed.js", [1, 2, 3]) });
  expect(brief).toStartWith("Ratchet T (fix(cli): a thing): ");
  for (const s of ["Why: 1 dead end; cli/feed.js fixed 3 times in 14d.", "- tried A; failed because B", "Hot files (fixed again and again): cli/feed.js",
    "executable regression test or lint check ONLY", "Never add prose warnings to AGENTS.md", "red-before-green", "passes on the current HEAD",
    "standard gate", HARD_SET.join(", "), "--ack-critical"]) expect(brief).toContain(s);
  expect(HARD_SET.join(", ")).toBe("cli/guard.js, cli/registry.js, cli/policy.js, core/policy.js, cli/kernel.js, cli/contract.js, core/contract.js, core/manifold.js, cli/cache.js, cli/confine.js, cli/box.js, cli/winbox.js, scripts/harness.sh, install.sh, tests/acyclic.test.js, tests/purity.test.js, tests/layers.test.js, tests/cache.test.js, tests/dst.test.js, tests/comments.test.js, core/bot-contract.js, core/bot-contract.lock.json, tests/bot-contract.test.js, tests/bot-redteam.test.js, core/workspace.js, tests/workspace-phase.test.js, core/bot-spike.js, tests/bot-webhook.test.js, core/ledger.js, core/reconciler.js, .loomr/contract.json");
});

function desk() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ratchet-"))), file = join(root, "loomr.db"), repo = join(root, "app");
  const git = (args, env = {}) => { const r = Bun.spawnSync(["git", "-C", repo, ...args], { env: { ...process.env, ...env } }); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  const commit = (path, msg, daysAgo = 0) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), msg + "\n");
    git(["add", "-A"]);
    const when = new Date(Date.now() - daysAgo * DAY).toISOString();
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg], { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });
    return git(["rev-parse", "HEAD"]);
  };
  const loomr = async (args, cwd = root) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" }, exec: spawnExec, stdin: () => "", cwd });
  const out = async (args, cwd) => (await loomr(args, cwd)).out;
  const thread = async (id, title) => out(["post", "--repo", "app", "--title", title, "--thread", id]);
  const deliver = (id, head) => out(["reply", id, "--kind", "evidence", "--role", "worker", "--cmd", "bun test", "--exit", "0", "--head", head, "proof"]);
  return { repo, commit, loomr, out, thread, deliver };
}

test("loomr ratchet <T> --json reads fix history from --repo-dir and the thread's own diff; a clean thread prints no brief", async () => {
  const d = desk();
  d.commit("cli/app.js", "feat: start", 1);
  d.commit("cli/app.js", "fix(cli): one", 30);
  d.commit("cli/app.js", "fix(cli): two", 3);
  d.commit("tests/app.test.js", "fix(tests): flaky smoke", 2);
  const head = d.commit("cli/app.js", "fix(cli): three", 0);
  await d.thread("T", "fix(cli): app again");
  await d.deliver("T", head);
  const two = JSON.parse(await d.out(["ratchet", "T", "--repo-dir", d.repo, "--json"]));
  expect([two.thread, two.trigger, two.changedFiles]).toEqual(["T", false, ["cli/app.js"]]);
  d.commit("cli/app.js", "fix(cli): four", 1);
  const hot = JSON.parse(await d.out(["ratchet", "T", "--repo-dir", d.repo, "--json"]));
  expect([hot.trigger, hot.hotFiles, hot.reasons]).toEqual([true, ["cli/app.js"], ["cli/app.js fixed 3 times in 14d"]]);
  expect(hot.brief).toContain("red-before-green");
  const tests = JSON.parse(await d.out(["ratchet", "T", "--repo-dir", d.repo, "--files", "tests/app.test.js", "--json"]));
  expect([tests.trigger, tests.changedFiles]).toEqual([false, ["tests/app.test.js"]]);
  const text = await d.out(["ratchet", "T", "--repo-dir", d.repo]);
  expect(text.split("\n").slice(0, 2)).toEqual(["ratchet T: 2-strike triggered", "reason cli/app.js fixed 3 times in 14d"]);
  expect(text).toContain("\nbrief:\nRatchet T (fix(cli): app again): ");
  await d.thread("C", "feat: calm");
  expect(await d.out(["ratchet", "C"])).toBe("ratchet C: clean, no strike\n");
  await expect(d.loomr(["ratchet", "NOPE"])).rejects.toMatchObject({ exit: 2 });
  await expect(d.loomr(["ratchet"])).rejects.toMatchObject({ exit: 2 });
});

test("loomr verify prints one ratchet line per struck thread it verifies and keeps its exit code; --json carries ratchet[]", async () => {
  const d = desk();
  const head = d.commit("cli/app.js", "feat: start");
  await d.thread("T", "feat: struggled");
  await d.out(["reply", "T", "--kind", "decision", "--role", "lead", "--dead-end", "tried A; failed because B", "rejected"]);
  await d.deliver("T", head);
  await d.thread("C", "feat: calm");
  await d.deliver("C", head);
  const passed = await d.loomr(["verify", "--repo", "app", "--head", head, "--", "true"], d.repo);
  const lines = passed.out.trim().split("\n");
  expect(passed.code).toBe(0);
  expect(lines.slice(1)).toEqual(["ratchet: 2-strike triggered (1 dead end) — run: loomr ratchet T"]);
  const json = JSON.parse((await d.loomr(["verify", "--repo", "app", "--head", head, "--json", "--", "true"], d.repo)).out);
  expect([json.exit, json.threads, json.ratchet.map((r) => [r.thread, r.trigger, r.reasons])]).toEqual([0, ["T", "C"], [["T", true, ["1 dead end"]]]]);
  expect(json.ratchet[0].brief).toContain("Ratchet T (feat: struggled)");
  const failed = await d.loomr(["verify", "--repo", "app", "--head", head, "--", "false"], d.repo);
  expect([failed.code, failed.out]).toEqual([1, expect.not.stringContaining("ratchet")]);
});

test("git paths are read unquoted: a non-ASCII .md path never counts as production, and a non-ASCII code path keeps its real name", async () => {
  const d = desk(), md = "docs/plan/\u4e2d\u6587.md", code = "cli/\u4e2d\u6587.js";
  for (const [i, days] of [4, 2].entries()) { d.commit(md, "fix(docs): md " + i, days); d.commit(code, "fix(cli): code " + i, days); }
  d.commit(md, "fix(docs): md 2", 0);
  const head = d.commit(code, "fix(cli): code 2", 0);
  await d.thread("T", "fix(cli): non-ASCII paths");
  await d.deliver("T", head);
  const both = JSON.parse(await d.out(["ratchet", "T", "--repo-dir", d.repo, "--files", md + "," + code, "--json"]));
  expect([both.trigger, both.hotFiles]).toEqual([true, [code]]);
  const own = JSON.parse(await d.out(["ratchet", "T", "--repo-dir", d.repo, "--json"]));
  expect([own.changedFiles, own.hotFiles]).toEqual([[code], [code]]);
  const mdOnly = JSON.parse(await d.out(["ratchet", "T", "--repo-dir", d.repo, "--files", md, "--json"]));
  expect([mdOnly.trigger, mdOnly.hotFiles]).toEqual([false, []]);
});

test("loomr verify run inside the verified repo reads its fix history for the cross-thread strike", async () => {
  const d = desk();
  d.commit("cli/app.js", "fix(cli): one", 4);
  d.commit("cli/app.js", "fix(cli): two", 2);
  const head = d.commit("cli/app.js", "fix(cli): three", 0);
  await d.thread("T", "fix(cli): app");
  await d.deliver("T", head);
  const args = ["verify", "--repo", "app", "--head", head, "--", "true"];
  expect((await d.out(args, d.repo)).trim().split("\n").at(-1)).toBe("ratchet: 2-strike triggered (cli/app.js fixed 3 times in 14d) — run: loomr ratchet T");
  const elsewhere = join(dirname(d.repo), "elsewhere");
  expect((await spawnExec(["git", "clone", "-q", d.repo, elsewhere])).code).toBe(0);
  expect(await d.out(args, elsewhere)).not.toContain("ratchet");
});
