import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { limitsFor, repoAt, untilOf } from "../cli/limits.js";
import { fullBody, readEvents, readThread } from "../cli/ledger.js";
import { limitsForUser, approvesForUser } from "../cli/guard-win.js";
import { briefHookFlag, leadSettings, orchPlan } from "../cli/orch.js";
import { setRole, verdict } from "../cli/guard.js";
import { deliverReply, choicesOf } from "../core/view.js";
import { LIMITS_MOST, LIMIT_CHARS } from "../core/limits.js";
import { OPEN, launchedArgv } from "./launch-fixture.js";

const win = test.skipIf(process.platform !== "win32"), NOW = Date.parse("2026-12-24T12:00:00Z");
const git = (...a) => { const r = Bun.spawnSync(["git", ...a]); if (r.exitCode) throw new Error(String(r.stderr)); };
const newRepo = (dir) => { git("init", "-q", "-b", "main", dir); git("-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"); return dir; };
function rig() {
  const dir = mkdtempSync(join(tmpdir(), "limits-")), repo = newRepo(join(dir, "app")), file = join(dir, "state", "loomr.db"), runs = [], state = { now: NOW };
  const exec = async (cmd) => { if (cmd[1] === "run") { runs.push(launchedArgv(cmd)); return { code: 0, stdout: JSON.stringify({ address: "t" + (50 + runs.length) }), stderr: "" }; } return { code: 0, stdout: JSON.stringify({ terminals: [] }), stderr: "" }; };
  const cli = async (args, { person = null, cwd = repo, stdin = "", env = {} } = {}) => { try { return await run(args, { env: { HOME: dir, FEED_FILE: file, FEED_AUTHOR: "a", FEED_TERMINAL: "t1", ...OPEN, ...env }, exec, cwd, stdin: () => stdin, now: state.now, person: async () => person, parent: () => "hc.exe" }); } catch (e) { return { code: e.exit ?? 99, out: "", err: e.message }; } };
  const ok = async (...a) => { const r = await cli(...a); expect([r.err, r.code]).toEqual([undefined, 0]); return r.out; };
  const id = (out) => /(?:asked|in force|dropped) (t\w+)/.exec(out)[1];
  const say = (t, text, approve = false, person = null) => deliverReply(async (a) => { const r = await cli(a, { person }); return { code: r.code, stdout: r.out, stderr: r.err }; }, readThread(file, t), text, approve);
  const prompt = async (at = repo) => { await ok(["post", "--repo", "app", "--title", "T", "--no-words", "--launch", "--runtime", "hc", "--repo-dir", at, "--model", "opus"]); return runs.at(-1).at(-1); };
  const hook = async (source, more = {}) => { const r = await cli(["guard", "brief"], { stdin: JSON.stringify({ session_id: "S1", cwd: repo, source, ...more }) }); return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : ""; };
  setRole(file, "S1", true, { terminal: "t1", cwd: repo, repo: "app" });
  return { dir, repo, file, cli, ok, id, say, prompt, hook, state, runs, active: (d = repo) => limitsFor(file, d, state.now).active.map((l) => l.text) };
}

test("a proposal is an approval card, in force only once the user approves that card; then every brief and worker carries it", async () => {
  const r = rig(), t = r.id(await r.ok(["limit", "propose", "先别动 billing 目录", "--until", "2d"]));
  const card = readThread(r.file, t), body = card.blocked_reason;
  expect(card).toMatchObject({ blocked_kind: "awaiting_approval", repo: "app", title: "加一条临时约束：先别动 billing 目录" });
  expect(choicesOf(card).map((c) => [c.label, c.approves ?? false])).toEqual([["批准", true], ["不加", false]]);
  expect(body).toContain("先别动 billing 目录");
  expect(r.active()).toEqual([]);
  for (const text of [await r.hook("compact"), await r.hook("startup"), await r.ok(["brief"])]) { expect(text).toContain("USER LIMITS in force: none."); expect(text).toContain("NOT in force: " + t); expect(text.split("\n").filter((l) => l.includes("先别动") && !l.includes("BLOCKED:awaiting_approval"))).toEqual([]); }
  expect(await r.prompt()).not.toMatch(/先别动|TEMPORARY LIMITS/);
  await r.say(t, "批准", true);
  expect(r.active()).toEqual(["先别动 billing 目录"]);
  for (const source of ["compact", "clear", "startup", "resume"]) expect(await r.hook(source)).toContain("[" + t + "] 先别动 billing 目录 · until 2026-12-26 ");
  expect(await r.hook("compact")).toContain("L0 brief");
  expect(await r.hook("startup")).not.toContain("L0 brief");
  expect(await r.prompt()).toContain("TEMPORARY LIMITS of this repo, each confirmed by the user");
  expect(readThread(r.file, t).retired).toBeTruthy();
});

test("a refusal, another answer and a withdrawn card leave the proposal out of force", async () => {
  const r = rig(), ask = async (text) => r.id(await r.ok(["limit", "propose", text]));
  const a = await ask("one"), b = await ask("two"), c = await ask("three");
  await r.say(a, "不加"); await r.say(b, "ok, but only the api folder"); await r.ok(["withdraw", c, "never mind"]);
  expect(r.active()).toEqual([]);
  expect(limitsFor(r.file, r.repo, NOW).asked).toEqual([]);
});

test("a dropped or expired limit is gone from the next brief and prompt, and the brief says so", async () => {
  const r = rig(), a = r.id(await r.ok(["limit", "add", "alpha"])), b = r.id(await r.ok(["limit", "add", "beta", "--until", "3h"]));
  expect(r.active()).toEqual(["alpha", "beta"]);
  expect(await r.ok(["limit", "drop", a])).toContain("running workers were not told");
  expect(await r.prompt()).not.toContain("alpha");
  expect(await r.prompt()).toContain("beta");
  r.state.now = NOW + 3 * 3600e3;
  expect(await r.prompt()).not.toMatch(/beta|LIMITS/);
  expect(await r.hook("compact")).toContain("USER LIMITS in force: none.");
  expect(await r.hook("compact")).not.toMatch(/alpha|beta/);
  expect((await r.cli(["limit", "drop", b])).err).toMatch(/ran out/);
});

test("a lead asks to drop one with a card of its own; only the approval drops it", async () => {
  const r = rig(), a = r.id(await r.ok(["limit", "add", "alpha"])), ask = async () => r.id(await r.ok(["limit", "propose", "--drop", a]));
  await r.say(await ask(), "保留");
  expect(r.active()).toEqual(["alpha"]);
  const t = await ask();
  expect((await r.cli(["limit", "propose", "--drop", a])).err).toMatch(/already asked/);
  await r.say(t, "批准", true);
  expect(r.active()).toEqual([]);
});

test("only a person confirms, adds or drops; what a lead does to the thread afterwards changes nothing", async () => {
  const r = rig(), agent = { person: "it comes from the agent session of process 7" }, t = r.id(await r.ok(["limit", "propose", "alpha"])), n = () => readEvents(r.file).length, before = n();
  for (const args of [["reply", t, "--kind", "reply", "--role", "human", "--approve", "ok"], ["reply", t, "--kind", "reply", "--role", "human", "批准"], ["limit", "add", "beta"], ["limit", "add", "-"], ["limit", "drop", t]]) { const x = await r.cli(args, { ...agent, stdin: "beta" }); expect([x.code, args.join(" ")]).toEqual([1, args.join(" ")]); expect(x.err).toMatch(/只能由用户本人/); }
  expect(n()).toBe(before);
  expect((await r.cli(["reply", t, "--kind", "decision", "--role", "lead", "批准"])).code).toBe(0);
  expect(r.active()).toEqual([]);
  await r.say(t, "批准", true);
  for (const args of [["reply", t, "--kind", "blocked", "--role", "lead", "--blocked-kind", "awaiting_approval", "again?"], ["withdraw", t, "gone"], ["reply", t, "--kind", "decision", "--role", "human", "dropped"]]) await r.cli(args, agent);
  expect(r.active()).toEqual(["alpha"]);
  expect((await r.cli(["limit", "propose", "x"], { env: { FEED_THREAD: "W" } })).err).toMatch(/not for a worker/);
});

test("one repo however it is spelled or checked out; another repo of the same name is another", async () => {
  const r = rig(), tree = join(r.dir, "tree"), twin = newRepo(join(r.dir, "elsewhere", "app"));
  mkdirSync(join(r.repo, "src")); git("-C", r.repo, "worktree", "add", "-q", "-b", "x", tree);
  await r.ok(["limit", "add", "alpha"], { cwd: tree });
  const spell = [r.repo, join(r.repo, "src"), tree, r.repo + "/", ...(process.platform === "win32" ? [r.repo.replaceAll("\\", "/"), r.repo.toUpperCase(), r.repo.replace(/^(\w):/, "/$1").replaceAll("\\", "/")] : [])];
  for (const s of spell) expect([s, r.active(s)]).toEqual([s, ["alpha"]]);
  expect(r.active(twin)).toEqual([]);
  expect(repoAt(twin).name).toBe("app");
  expect(await r.prompt(twin)).not.toContain("alpha");
  expect(await r.prompt(tree)).toContain("alpha");
  expect(await r.ok(["limit"], { cwd: twin, env: { FEED_TERMINAL: "t2" } })).toContain("0 in force");
});

test("length, number, total, time and hidden characters are refused with the reason, and nothing is written", async () => {
  const r = rig(), no = async (args, why) => { const n = readEvents(r.file).length, x = await r.cli(["limit", ...args]); expect(x.err).toMatch(why); expect(readEvents(r.file).length).toBe(n); };
  await r.ok(["limit", "add", "字".repeat(LIMIT_CHARS)]);
  await no(["add", "x".repeat(LIMIT_CHARS + 1)], /at most 200 characters, this one has 201/);
  await no(["add", "字".repeat(LIMIT_CHARS)], /already there/);
  await no(["add", "a\u202eb"], /invisible/);
  for (const u of ["yesterday", "2026-02-30", "2026-12-24T11:00Z", "0h"]) await no(["add", "x", "--until", u], /--until takes a time/);
  for (let i = 0; i < 5; i++) await r.ok(["limit", i % 2 ? "add" : "propose", String(i).repeat(195)]);
  await no(["add", "y".repeat(30)], /together, and 1200 is the most/);
  const s = rig();
  for (let i = 0; i < LIMITS_MOST; i++) await s.ok(["limit", "add", "limit " + i]);
  expect((await s.cli(["limit", "propose", "one more"])).err).toMatch(/already has 10 limits/);
});

test("limits made in the same millisecond never share an id, so none is swallowed", async () => {
  const r = rig(), real = crypto.getRandomValues;
  let n = 0;
  crypto.getRandomValues = (a) => { a.fill(7); a[a.length - 1] = n++; return a; };
  try { for (const t of ["a", "b", "c"]) await r.ok(["limit", t === "b" ? "propose" : "add", t]); } finally { crypto.getRandomValues = real; }
  expect([r.active(), limitsFor(r.file, r.repo, NOW).asked.map((l) => l.text)]).toEqual([["a", "c"], ["b"]]);
});

test("the longest card is kept whole in its event, so the Inbox shows all of it", async () => {
  const r = rig(), deep = newRepo(join(r.dir, "很长的目录名".repeat(8), "app")), text = "字".repeat(LIMIT_CHARS), t = r.id(await r.ok(["limit", "propose", text, "--dir", deep, "--until", "2026-12-31"])), e = readEvents(r.file).find((x) => x.thread === t && x.kind === "blocked");
  expect(e.body_ref).toBe(null);
  expect([fullBody(r.file, e).includes(text), readThread(r.file, t).title.includes(text)]).toEqual([true, true]);
});

test("--until: a day ends at its end here, a zone is kept, a span counts from now", () => {
  expect(Date.parse(untilOf("2026-12-31", NOW))).toBe(new Date(2026, 11, 31, 23, 59, 59).getTime());
  expect(untilOf("2026-12-31T18:00+08:00", NOW)).toBe("2026-12-31T18:00:00+08:00");
  expect(Date.parse(untilOf("2d", NOW))).toBe(NOW + 2 * 864e5);
});

win("a lead cannot type the user's part, not even into the user's own terminal", () => {
  const says = (c, d = "sh") => limitsForUser(c, d);
  for (const c of ["loomr limit add x", "loomr limit drop t1", "/c/x/loomr.exe limit --dir . add x", "hc send t1 'loomr limit drop t9'", "bash -c \"loomr limit add 'x y'\"", "V=drop; loomr limit $V t1", "feed limit drop t1"]) expect([c, says(c)]).toEqual([c, true]);
  for (const c of ["& loomr.exe limit drop t1", "$a='add'; loomr limit $a x", "pwsh -c \"loomr limit drop t1\"", "Start-Process loomr -ArgumentList 'limit','drop','t1'"]) expect([c, says(c, "ps")]).toEqual([c, true]);
  for (const c of ["loomr limit", "loomr limit ls", "loomr limit propose 'drop the old api'", "loomr limit propose --drop t1", "echo limit add"]) expect([c, says(c)]).toEqual([c, false]);
  expect(approvesForUser("loomr reply T --kind reply --role human --approve ok")).toBe(true);
  expect(verdict({ tool_name: "Bash", tool_input: { command: "loomr limit drop t1" }, cwd: "C:/" }, "C:/h")).toContain("只能由用户本人确认或撤销");
});

test("a lead's launch: with a start hook the limits stay out of the fixed prompt; without one they are in it, on --resume too", () => {
  const plan = (o) => orchPlan({ repo: "r", cwd: "/w", brief: "BRIEF", guard: { session: "t1", terminal: "t1", own: false }, ...o }).args.join("\n");
  expect(plan({ agent: "agy", limits: "LIMITS" })).toMatch(/LIMITS\n\nBRIEF/);
  expect(plan({ agent: "droid", limits: "LIMITS", resume: "x" })).toContain("LIMITS");
  expect(plan({ agent: "codex", briefing: briefHookFlag("C:/h") })).toContain("hooks.SessionStart=");
  expect(JSON.parse(leadSettings("C:/h")).hooks.SessionStart[0].matcher).toBe("startup|resume");
});

test("view hands the window the limits in force and which open question is about one; nothing when there is none", async () => {
  const r = rig(), view = async () => { const v = JSON.parse(await r.ok(["view", "--json"])); return [v.limits, v.limit_asks]; };
  expect(await view()).toEqual([undefined, undefined]);
  const a = r.id(await r.ok(["limit", "add", "alpha", "--until", "2d"])), b = r.id(await r.ok(["limit", "propose", "beta"])), c = r.id(await r.ok(["limit", "propose", "--drop", a]));
  const [limits, asks] = await view();
  expect(limits).toEqual([{ id: a, repo: "app", root: repoAt(r.repo).root, dir: repoAt(r.repo).dir, text: "alpha", until: expect.stringContaining("2026-12-26T") }]);
  expect(asks).toEqual({ [b]: { op: "add" }, [c]: { op: "drop", of: a } });
  await r.say(c, "\u6279\u51c6", true); await r.say(b, "\u4e0d\u52a0");
  expect(await view()).toEqual([undefined, undefined]);
  await r.ok(["limit", "add", "gamma", "--until", "1h"]);
  r.state.now = NOW + 2 * 3600e3;
  expect(await view()).toEqual([undefined, undefined]);
});
test("a limit that starts with a dash is a text after --", async () => {
  const r = rig();
  await r.ok(["limit", "add", "--dir", r.repo, "--until", "1d", "--", "--no-sandbox is off limits"]);
  expect(r.active()).toEqual(["--no-sandbox is off limits"]);
});
