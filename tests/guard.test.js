import { test, expect } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { IS_WIN } from "../cli/platform.js";
import { hook, verdict, bashTargets, bareHcSend, install, asksHuman, isOrchestrator, preToolUse, installAgent, uninstall, AGENT_HOOKS, customNames, guardedTerminals, markerOf, nameTerminal, HOOK_MATCHER, BRIEF_MATCHER } from "../cli/guard.js";

const box = () => {
  const home = mkdtempSync(join(tmpdir(), "guard-home-"));
  const repo = join(home, "proj");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(home, ".claude", ".git"), { recursive: true });
  return { home, repo, feed: join(home, "state", "feed-v2.jsonl") };
};

async function cli(b, args, input = "", extra = {}) {
  const env = { HOME: b.home, FEED_FILE: b.feed, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", ...extra };
  try { return { ...(await run(args, { env, stdin: () => input })), err: "" }; } catch (err) { return { code: err.exit ?? 2, out: "", err: err.message }; }
}

const binFor = (home) => {
  const p = IS_WIN ? join(home, ".local", "bin", "loomr.exe").replace(/\\/g, "/") : join(home, ".local", "bin", "loomr");
  return IS_WIN && p.includes(" ") ? '"' + p + '"' : p;
};
const call = (b, tool, tool_input, extra = {}) => JSON.stringify({ session_id: "S1", cwd: b.repo, hook_event_name: "PreToolUse", tool_name: tool, tool_input, ...extra });
const edits = (b) => [
  ["Edit", { file_path: join(b.repo, "cli/a.js"), old_string: "a", new_string: "b" }],
  ["Write", { file_path: join(b.repo, "src/x.ts"), content: "x" }],
  ["MultiEdit", { file_path: join(b.repo, "app.py"), edits: [] }],
  ["NotebookEdit", { notebook_path: join(b.repo, "n.ipynb"), new_source: "" }],
];
const writes = ["echo x > cli/a.js", "cat >> src/b.ts <<'EOF'\nconst a = 1;\nEOF", "sed -i '' 's/a b/c/' cli/a.js", "printf x | tee -a cli/a.js", "perl -pi -e s/a/b/ app.py", "FOO=1 sed -i.bak s/a/b/ cli/a.js", 'echo x >"cli/a.js"', "echo x &> cli/a.js"];
const duties = [
  "loomr post --repo r --title t --launch --model opus --repo-dir . --body - <<'EOF'\n把 a > b.js 改掉，sed -i 也别用\nEOF",
  'loomr reply T --kind decision "x > y.js"', "hc ls --json", "git status", "git log --oneline -5", "git diff main", "git merge --no-ff wt/x", "gh pr view 3",
  "bun test 2>&1 | tail -20", "bun test > /tmp/out.log 2>&1", "rex block ls --json", "cat cli/a.js", "rg foo cli", "node -e 'x=>x'", "echo notes > README.md",
];

test("non-lead and worker sessions pass every Edit/Write/Bash call", () => {
  const b = box();
  for (const [tool, ti] of edits(b)) expect(hook(call(b, tool, ti), b.feed, b.home)).toBeNull();
  for (const command of writes) expect(hook(call(b, "Bash", { command }), b.feed, b.home)).toBeNull();
});

test("lead: Edit/Write/MultiEdit/NotebookEdit on repo code is blocked and points at loomr post --launch", async () => {
  const b = box();
  expect((await cli(b, ["guard", "on", "--session", "S1"])).out).toBe("lead S1\n");
  for (const [tool, ti] of edits(b)) {
    const r = await cli(b, ["guard"], call(b, tool, ti));
    expect([tool, r.code]).toEqual([tool, 2]);
    expect(r.err).toContain("loomr post");
    expect(r.err).toContain("--launch");
  }
});

test("lead: repo code written through Bash redirects, tee and sed/perl -i is blocked", () => {
  const b = box();
  return cli(b, ["guard", "on", "--session", "S1"]).then(() => {
    for (const command of writes) expect([command, hook(call(b, "Bash", { command }), b.feed, b.home) !== null]).toEqual([command, true]);
  });
});

test("lead: loomr/hc/git/gh/bun/read-only commands, docs and non-repo files pass", async () => {
  const b = box();
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const command of duties) expect([command, hook(call(b, "Bash", { command }), b.feed, b.home)]).toEqual([command, null]);
  const ok = [
    ["Write", { file_path: join(b.repo, "PLAN.md") }],
    ["Write", { file_path: join(b.home, ".claude/hooks/x.sh") }],
    ["Write", { file_path: join(b.home, "scratch/tool.py") }],
    ["Edit", { file_path: "/tmp/elsewhere/a.js" }],
    ["Read", { file_path: join(b.repo, "cli/a.js") }],
  ];
  for (const [tool, ti] of ok) expect([ti.file_path, hook(call(b, tool, ti), b.feed, b.home)]).toEqual([ti.file_path, null]);
});

test("subagents of a lead, other sessions and junk input pass; guard off restores", async () => {
  const b = box();
  await cli(b, ["guard", "on", "--session", "S1"]);
  const [tool, ti] = edits(b)[0];
  expect(hook(call(b, tool, ti, { agent_id: "agent-1", agent_type: "Explore" }), b.feed, b.home)).toBeNull();
  expect(hook(call(b, tool, ti, { session_id: "S2" }), b.feed, b.home)).toBeNull();
  expect(hook(call(b, tool, ti, { session_id: "../S1" }), b.feed, b.home)).toBeNull();
  expect(hook("not json", b.feed, b.home)).toBeNull();
  expect((await cli(b, ["guard", "status", "--session", "S1"])).out).toBe("lead S1\n");
  expect((await cli(b, ["guard", "off", "--session", "S1"])).out).toBe("not lead S1\n");
  expect((await cli(b, ["guard"], call(b, tool, ti))).code).toBe(0);
  expect((await cli(b, ["guard", "on"])).code).toBe(2);
});

test("terminal key: guard on with only HC_TERMINAL_ID (or rex block:id) arms the hook for that terminal alone", async () => {
  const b = box();
  const env = { HOME: b.home, FEED_FILE: b.feed, HC_TERMINAL_ID: "t237" };
  expect((await run(["guard", "on"], { env, stdin: () => "" })).out).toBe("lead t237\n");
  const input = call(b, ...edits(b)[0], { session_id: "unknown-session" });
  expect(hook(input, b.feed, b.home, { HC_TERMINAL_ID: "t237" })).toContain("loomr post");
  expect(hook(input, b.feed, b.home, { HC_TERMINAL_ID: "t999" })).toBeNull();
  expect(hook(input, b.feed, b.home, {})).toBeNull();
  await run(["guard", "on"], { env: { HOME: b.home, FEED_FILE: b.feed, REX_BLOCK: "block:ab12" }, stdin: () => "" });
  expect(hook(input, b.feed, b.home, { REX_BLOCK: "block:ab12" })).toContain("loomr post");
  expect(hook(input, b.feed, b.home, { REX_BLOCK: "block:ab12", HC_TERMINAL_ID: "t999" })).toContain("loomr post");
  await expect(run(["guard", "off"], { env, stdin: () => "" })).resolves.toEqual({ code: 0, out: "not lead t237\n" });
  expect(hook(input, b.feed, b.home, { HC_TERMINAL_ID: "t237" })).toBeNull();
});

test("bashTargets ignores heredoc bodies and quoted prose, keeps real targets", () => {
  expect(bashTargets("loomr reply T - <<EOF\necho > a.js\nEOF")).toEqual([]);
  expect(bashTargets("cat > a.js <<EOF\nx\nEOF")).toEqual(["a.js"]);
  expect(bashTargets("cmd 2>/dev/null >&2")).toEqual(["/dev/null"]);
  expect(verdict({ tool_name: "Bash", cwd: "/", tool_input: { command: "echo > ~/proj/a.js" } }, "/nohome")).toBeNull();
});

const bareSends = ['hc send t1 hello', 'hc send t1 "please rebase"', "hc send t1 'ok go'", 'cd x && hc send --if idle t1 "hi" 2>&1 | tail -1', 'FOO=1 /opt/bin/hc send t1 "hi $X"'];
const envelopedSends = ['hc send t1 "<hc> please rebase"', "hc send t1 '<loomr> T1 decision: B'", 'hc send t1 "<hc from=t2> x"', 'hc send --from t2 t1 "plain"', 'hc send --from=t2 t1 plain', "hc send --help", "hc send -h",
  "hc send t1 -", "echo hi | hc send t1 -", 'hc send t1 "$MSG"', 'git commit -m "hc send t1 hi"', "echo 'hc send t1 hi'", "cat <<'EOF'\nhc send t1 hi\nEOF", "# hc send t1 hi\ngit status", "hc ls --json", "loomr send t1 hi"];

test("bareHcSend: inline unwrapped hc send trips; envelopes, --from, --help, stdin, expansions and quoted prose pass", () => {
  for (const c of bareSends) expect([c, bareHcSend(c)]).toEqual([c, true]);
  for (const c of envelopedSends) expect([c, bareHcSend(c)]).toEqual([c, false]);
});

test("envelope gate: inside an hc terminal a bare hc send exits 2 for workers and leads; enveloped sends and non-hc shells pass", async () => {
  const b = box(), hcEnv = { HC_TERMINAL_ID: "t7" };
  const bash = (command, extra) => call(b, "Bash", { command }, extra);
  for (const c of bareSends) {
    const worker = await cli(b, ["guard"], bash(c), hcEnv);
    expect([c, worker.code]).toEqual([c, 2]);
    expect(worker.err).toBe('blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."');
    expect((await cli(b, ["guard"], bash(c, { agent_id: "sub1" }), hcEnv)).code).toBe(2);
    expect((await cli(b, ["guard"], bash(c))).code).toBe(0); // not an hc terminal: untouched
  }
  for (const c of envelopedSends) expect([c, (await cli(b, ["guard"], bash(c), hcEnv)).code]).toEqual([c, 0]);
  await cli(b, ["guard", "on", "--session", "t7"]);
  for (const c of bareSends) {
    const orch = await cli(b, ["guard"], bash(c), hcEnv);
    expect([c, orch.code, orch.err]).toEqual([c, 2, 'blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."']);
  }
  for (const c of envelopedSends) expect([c, (await cli(b, ["guard"], bash(c), hcEnv)).code]).toEqual([c, 0]);
  expect((await cli(b, ["guard"], bash("echo x > cli/a.js"), hcEnv)).err).toContain("loomr post"); // the write guard still applies after it
});

test("install registers PreToolUse + Stop + SessionStart(compact|clear) once each, keeps other hooks, replaces older loomr guard entries", async () => {
  const b = box();
  const path = join(b.home, ".claude/settings.json");
  const other = { hooks: [{ type: "command", command: "other" }] };
  writeFileSync(path, JSON.stringify({ env: { A: "1" }, hooks: {
    PreToolUse: [{ matcher: "*", ...other }, { matcher: "Edit", hooks: [{ type: "command", command: "/old/bin/loomr guard" }] }],
    Stop: [other, { hooks: [{ type: "command", command: "/old/bin/loomr guard stop" }] }],
    SessionStart: [{ matcher: "startup", ...other }, { matcher: "compact", hooks: [{ type: "command", command: "/old/bin/loomr guard brief" }] }],
  } }));
  expect(install(path, "/h/.local/bin/loomr")).toBe(true);
  const first = readFileSync(path, "utf8");
  expect(install(path, "/h/.local/bin/loomr")).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(first);
  const s = JSON.parse(first);
  expect(s.env).toEqual({ A: "1" });
  expect(s.hooks.PreToolUse).toEqual([{ matcher: "*", ...other }, { matcher: HOOK_MATCHER, hooks: [{ type: "command", command: "/h/.local/bin/loomr guard", timeout: 5 }] }]);
  expect(s.hooks.Stop).toEqual([other, { hooks: [{ type: "command", command: "/h/.local/bin/loomr guard stop", timeout: 5 }] }]);
  expect(s.hooks.SessionStart).toEqual([{ matcher: "startup", ...other }, { matcher: BRIEF_MATCHER, hooks: [{ type: "command", command: "/h/.local/bin/loomr guard brief", timeout: 10 }] }]);
  expect(BRIEF_MATCHER).toBe("compact|clear");
  const fresh = join(b.home, "new/settings.json");
  expect(install(fresh, "x/loomr")).toBe(true);
  expect(Object.values(JSON.parse(readFileSync(fresh, "utf8")).hooks).map((e) => e.length)).toEqual([1, 1, 1]);
  // the CLI path: HOME-relative binary, rerun is a no-op
  expect((await cli(b, ["guard", "install"])).out).toBe("installed PreToolUse+Stop+SessionStart loomr guard in " + path + "\n");
  expect((await cli(b, ["guard", "install"])).out).toBe("ok     PreToolUse+Stop+SessionStart loomr guard in " + path + "\n");
  const cliHooks = JSON.parse(readFileSync(path, "utf8")).hooks;
  expect([cliHooks.PreToolUse.length, cliHooks.Stop.length, cliHooks.SessionStart.length]).toEqual([2, 2, 2]);
  expect(cliHooks.SessionStart[1]).toEqual({ matcher: "compact|clear", hooks: [{ type: "command", command: binFor(b.home) + " guard brief", timeout: 10 }] });
  expect(cliHooks.Stop[1].hooks[0].command).toBe(binFor(b.home) + " guard stop");
});

const stop = (b, msg, extra = {}) => JSON.stringify({ session_id: "S1", cwd: b.repo, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: msg, ...extra });
const asks = ["等你：1. 先合 A 2. A/B 哪个", "两条路，等你拍板。", "选 A 还是 B？", "你回「1」我就推进", "这个你定吧。", "要不要顺手把旧表删了？", "Waiting for your decision on the schema.", "Should I merge it now?"];
const reports = ["LOOMR-STOP-GUARD 完成：bun test 全绿，PR #12 已合并。", "进展：worker 已启动，e2e 12/12 通过，继续盯 CI。", "按你定的方案已上线，无待办。", "Done: merged, CI green."];

test("asksHuman: asking phrases trip, plain progress/completion reports do not", () => {
  for (const m of asks) expect([m, asksHuman(m)]).toEqual([m, true]);
  for (const m of reports) expect([m, asksHuman(m)]).toEqual([m, false]);
  expect(asksHuman(undefined)).toBe(false);
});

test("stop: non-lead, worker, subagent and stop_hook_active all pass", async () => {
  const b = box();
  const ask = asks[0];
  expect((await cli(b, ["guard", "stop"], stop(b, ask))).code).toBe(0); // nobody armed
  await cli(b, ["guard", "on", "--session", "S1"]);
  expect((await cli(b, ["guard", "stop"], stop(b, ask, { session_id: "W9" }))).code).toBe(0); // worker session
  expect((await cli(b, ["guard", "stop"], stop(b, ask, { agent_id: "a1", agent_type: "Explore" }))).code).toBe(0);
  expect((await cli(b, ["guard", "stop"], stop(b, ask, { stop_hook_active: true }))).code).toBe(0);
  expect((await cli(b, ["guard", "stop"], "not json")).code).toBe(0);
});

test("stop: lead reports pass; asking in chat with no blocked card is exit 2 pointing at loomr reply --kind blocked", async () => {
  const b = box();
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const m of reports) expect([m, (await cli(b, ["guard", "stop"], stop(b, m))).code]).toEqual([m, 0]);
  for (const m of asks) {
    const r = await cli(b, ["guard", "stop"], stop(b, m));
    expect([m, r.code]).toEqual([m, 2]);
    expect(r.err).toContain("--kind blocked");
    expect(r.err).toContain("Inbox");
  }
});

test("stop: a fresh blocked card that is still blocked lets the lead stop; stale or answered cards do not", async () => {
  const b = box();
  await cli(b, ["guard", "on", "--session", "S1"]);
  const msg = stop(b, "已挂待决，等你拍板：A 还是 B。");
  await cli(b, ["post", "--repo", "r", "--title", "t", "--thread", "T1"]);
  expect((await cli(b, ["guard", "stop"], msg)).code).toBe(2); // thread exists, nothing blocked
  expect((await cli(b, ["reply", "T1", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "--recommend", "A", "pick"])).code).toBe(0);
  expect((await cli(b, ["guard", "stop"], msg)).code).toBe(0);
  const later = Date.now() + 11 * 60 * 1000; // the card is older than the 10-minute window
  const env = { HOME: b.home, FEED_FILE: b.feed };
  await expect(run(["guard", "stop"], { env, stdin: () => msg, now: later })).rejects.toMatchObject({ exit: 2 });
  await cli(b, ["reply", "T1", "--kind", "decision", "--role", "human", "A"]); // answered → no longer blocked
  expect((await cli(b, ["guard", "stop"], msg)).code).toBe(2);
});

test("compiled binary: non-lead pass path median < 15ms", async () => {
  const b = box();
  const bin = join(b.home, "loomr");
  const built = Bun.spawnSync(["bun", "build", "--compile", "--minify", "--bytecode", join(import.meta.dir, "../cli/feed.js"), "--outfile", bin]);
  expect(built.exitCode).toBe(0);
  const input = Buffer.from(call(b, ...edits(b)[0]));
  const env = { HOME: b.home, FEED_FILE: b.feed, PATH: process.env.PATH };
  for (let i = 0; i < 3; i++) Bun.spawnSync([bin, "guard"], { stdin: input, env }); // warm the page cache after the fresh build
  const times = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    const r = Bun.spawnSync([bin, "guard"], { stdin: input, env });
    times.push(performance.now() - t0);
    expect(r.exitCode).toBe(0);
  }
  expect(Bun.spawnSync([bin, "guard", "stop"], { stdin: Buffer.from(stop(b, asks[0])), env }).exitCode).toBe(0);
  const quiet = Bun.spawnSync([bin, "guard", "brief"], { stdin: Buffer.from(JSON.stringify({ session_id: "S1", cwd: b.repo, source: "compact" })), env });
  expect([quiet.exitCode, quiet.stdout.toString()]).toEqual([0, ""]);
  const median = times.sort((x, y) => x - y)[12];
  console.log("guard pass path median " + median.toFixed(1) + "ms");
  expect(median).toBeLessThan(IS_WIN ? 100 : 15);
  const hcEnv = { ...env, HC_TERMINAL_ID: "t7" }, wrapped = Buffer.from(call(b, "Bash", { command: 'hc send t1 "<hc> rebase onto main"' }));
  const hcTimes = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    const r = Bun.spawnSync([bin, "guard"], { stdin: wrapped, env: hcEnv });
    hcTimes.push(performance.now() - t0);
    expect(r.exitCode).toBe(0);
  }
  const hcMedian = hcTimes.sort((x, y) => x - y)[12];
  console.log("guard hc-terminal envelope pass path median " + hcMedian.toFixed(1) + "ms");
  expect(hcMedian).toBeLessThan(IS_WIN ? 100 : 15);
  const bare = Bun.spawnSync([bin, "guard"], { stdin: Buffer.from(call(b, "Bash", { command: "hc send t1 rebase onto main" })), env: hcEnv });
  expect([bare.exitCode, bare.stderr.toString()]).toEqual([2, 'feed: blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."\n']);
  await cli(b, ["guard", "on", "--session", "S1"]);
  const blocked = Bun.spawnSync([bin, "guard"], { stdin: input, env });
  expect(blocked.exitCode).toBe(2);
  expect(blocked.stderr.toString()).toContain("loomr post");
  const as = (agent, input, e = hcEnv) => { const r = Bun.spawnSync([bin, "guard", "check", "--agent", agent], { stdin: Buffer.from(input), env: e }); return [r.exitCode, r.stdout.toString(), r.stderr.toString()]; };
  const inputs = { agy: agy(b, ...agyEdits(b)[0]), codex: codex(b, ...codexEdits[0]) };
  for (const a of ["agy", "codex"]) expect(as(a, inputs[a])).toEqual([0, "", ""]);
  await cli(b, ["guard", "on"], "", { HC_TERMINAL_ID: "t7" });
  expect(as("agy", inputs.agy)).toEqual([0, expect.stringContaining('{"decision":"deny","reason":"A lead session does not edit repo code'), ""]);
  expect(as("codex", inputs.codex)).toEqual([2, "", expect.stringContaining("loomr post")]);
}, 60000);

const start = (b, extra = {}) => JSON.stringify({ session_id: "S1", cwd: b.repo, hook_event_name: "SessionStart", source: "compact", ...extra });

test("brief hook: non-lead, worker, subagent and junk input print nothing and exit 0", async () => {
  const b = box();
  expect(await cli(b, ["guard", "brief"], start(b))).toEqual({ code: 0, out: "", err: "" }); // nobody armed
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const input of [start(b, { session_id: "W9" }), start(b, { agent_id: "a1" }), "not json"]) {
    expect([input, await cli(b, ["guard", "brief"], input)]).toEqual([input, { code: 0, out: "", err: "" }]);
  }
});

test("brief hook: an armed lead gets SessionStart JSON carrying the L0 brief of the cwd's repo", async () => {
  const b = box();
  await cli(b, ["guard", "on", "--session", "S1"]);
  await cli(b, ["post", "--repo", "proj", "--title", "Mine", "--thread", "P1"]);
  await cli(b, ["post", "--repo", "elsewhere", "--title", "Theirs", "--thread", "E1"]);
  const r = await cli(b, ["guard", "brief"], start(b, { cwd: join(b.repo, "cli") }));
  expect(r.code).toBe(0);
  const { hookSpecificOutput: h } = JSON.parse(r.out);
  expect(h.hookEventName).toBe("SessionStart");
  expect(h.additionalContext).toContain("L0 brief · proj · ");
  expect(h.additionalContext).toContain("  P1 cursor:");
  expect(h.additionalContext).not.toContain("E1");
  expect(h.additionalContext).toContain("L1: loomr show <T> --since <cursor>");
  const all = JSON.parse((await cli(b, ["guard", "brief"], start(b, { cwd: b.home }))).out).hookSpecificOutput.additionalContext;
  expect(all).toContain("L0 brief · all repos · ");
  expect(all).toContain("E1");
});

test("brief hook on /clear: the terminal's old lead marker moves to the new session id", async () => {
  const b = box();
  const env = { HOME: b.home, FEED_FILE: b.feed, HC_TERMINAL_ID: "t237", CLAUDE_CODE_SESSION_ID: "OLD" };
  expect((await run(["guard", "on"], { env, stdin: () => "" })).out).toBe("lead OLD\n");
  const fresh = start(b, { session_id: "NEW", source: "clear" });
  const other = { HOME: b.home, FEED_FILE: b.feed, HC_TERMINAL_ID: "t999" };
  expect((await run(["guard", "brief"], { env: other, stdin: () => fresh })).out).toBe(""); // another terminal inherits nothing
  expect((await run(["guard", "brief"], { env: { ...other, HC_TERMINAL_ID: "t237" }, stdin: () => start(b, { session_id: "NEW" }) })).out).toBe(""); // compact keeps ids, no handoff
  const r = await run(["guard", "brief"], { env: { ...other, HC_TERMINAL_ID: "t237" }, stdin: () => fresh });
  expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toContain("L0 brief");
  expect(isOrchestrator(b.feed, "NEW")).toBe(true);
  expect(isOrchestrator(b.feed, "OLD")).toBe(false);
  expect(hook(call(b, ...edits(b)[0], { session_id: "NEW" }), b.feed, b.home)).toContain("loomr post");
});

test("a custom name outlives guard on, /clear and guard off, and never arms or disarms the guard by itself", async () => {
  const b = box(), names = () => Object.fromEntries(customNames(b.feed)), env = { HOME: b.home, FEED_FILE: b.feed, HC_TERMINAL_ID: "t237", CLAUDE_CODE_SESSION_ID: "OLD" };
  const guard = (sub, extra = {}, input = "") => run(["guard", ...sub], { env: { ...env, ...extra }, stdin: () => input });
  nameTerminal(b.feed, "t237", "Atlas");
  expect([isOrchestrator(b.feed, "t237"), [...guardedTerminals(b.feed)], names()]).toEqual([false, [], { t237: "Atlas" }]);
  const [tool, ti] = edits(b)[0];
  expect(hook(call(b, tool, ti, { session_id: "OLD" }), b.feed, b.home, { HC_TERMINAL_ID: "t237" })).toBeNull();
  await guard(["on"]);
  nameTerminal(b.feed, "hc:t237", "Nova");
  await guard(["on"]); // again, as the skill does on every start
  expect([isOrchestrator(b.feed, "OLD"), names()]).toEqual([true, { t237: "Nova" }]);
  await guard(["brief"], { CLAUDE_CODE_SESSION_ID: "" }, start(b, { session_id: "NEW", source: "clear" }));
  expect([isOrchestrator(b.feed, "NEW"), names()]).toEqual([true, { t237: "Nova" }]);
  expect((await guard(["off", "--session", "NEW"])).out).toBe("not lead NEW\n");
  expect([[...guardedTerminals(b.feed)], names()]).toEqual([[], { t237: "Nova" }]);
  nameTerminal(b.feed, "t237", "");
  expect([existsSync(markerOf(b.feed, "t237")), names()]).toEqual([false, {}]);
  // a marker that does not parse still guards, and naming its terminal keeps it so
  writeFileSync(markerOf(b.feed, "t5"), "junk");
  nameTerminal(b.feed, "t5", "Odd");
  expect([isOrchestrator(b.feed, "t5"), names()]).toEqual([true, { t5: "Odd" }]);
});

// AGY and Codex payloads as agy 1.5.30 and codex-cli 0.172.0 send them.
const agy = (b, name, args, extra = {}) => JSON.stringify({ toolCall: { id: "c1", name, args }, conversationId: "A1", rootConversationId: "A1", cwd: b.repo, hookEventName: "PreToolUse", workspacePaths: [b.repo], ...extra });
const codex = (b, tool_name, command, extra = {}) => JSON.stringify({ session_id: "X1", turn_id: "u1", cwd: b.repo, hook_event_name: "PreToolUse", model: "m", permission_mode: "default", tool_name, tool_input: { command }, tool_use_id: "c1", ...extra });
const patch = (...lines) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
const agyEdits = (b) => [["edit_file", { Path: join(b.repo, "cli/a.js"), Target: "a", Replacement: "b" }], ["write_file", { Path: join(b.repo, "src/x.ts"), Content: "x" }], ...writes.map((CommandLine) => ["run_command", { CommandLine, WaitMsBeforeAsync: 500 }])];
const codexEdits = [
  ["apply_patch", patch("*** Update File: src/a.js", "@@", "-a", "+b")], ["apply_patch", patch("*** Add File: src/b.js", "+x")], ["apply_patch", patch("*** Delete File: src/a.js")],
  ["apply_patch", patch("*** Update File: notes.md", "*** Move to: src/c.js", "@@", "-a", "+b")], ["apply_patch", patch("*** Update File: notes.md", "@@", "-a", "+b", "*** Update File: src/a.js", "@@", "-a", "+b")],
  ["Bash", "apply_patch <<'EOF'\n" + patch("*** Add File: src/b.js", "+x") + "\nEOF"], ...writes.map((c) => ["Bash", c]),
];
const CHECKS = [["guard", "check"], ["guard", "check", "--agent"], ["guard", "--agent"]];

test("AGY: an armed lead's edit_file, write_file and shell writes are denied by JSON on stdout, exit 0; nobody else gets a byte", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" };
  const check = (input, env = at, args = ["guard", "check", "--agent", "agy"]) => cli(b, args, input, env);
  for (const [n, a] of agyEdits(b)) expect(await check(agy(b, n, a))).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "on"], "", at);
  for (const [n, a] of agyEdits(b)) for (const c of CHECKS) {
    const r = await check(agy(b, n, a), at, c.at(-1) === "--agent" ? [...c, "agy"] : c), said = JSON.parse(r.out);
    expect([n, r.code, said.decision]).toEqual([n, 0, "deny"]);
    expect(said.reason).toContain("loomr post");
  }
  // an AGY subagent shares the terminal and is held too; another terminal, or none, is not
  expect((await check(agy(b, ...agyEdits(b)[0], { conversationId: "A2" }))).out).toContain("deny");
  for (const env of [{ HC_TERMINAL_ID: "t43" }, {}]) expect((await check(agy(b, ...agyEdits(b)[0]), env)).out).toBe("");
  const ok = [...duties, "hc send t1 rebase onto main"].map((CommandLine) => ["run_command", { CommandLine }]);
  for (const [n, a] of [...ok, ["write_file", { Path: join(b.repo, "PLAN.md") }], ["write_file", { Path: "/tmp/elsewhere/a.js" }], ["read_file", { Path: join(b.repo, "cli/a.js") }], ["edit_file", {}], ["edit_file", undefined]]) expect([a, await check(agy(b, n, a))]).toEqual([a, { code: 0, out: "", err: "" }]);
  for (const junk of ["", "{", "null", "[]", "{}"]) expect(await check(junk)).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "off"], "", at);
  expect((await check(agy(b, ...agyEdits(b)[0]))).out).toBe("");
});

test("Codex: an armed lead's apply_patch and shell writes exit 2 with the reason; nobody else is stopped", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" };
  const check = (input, env = at, args = ["guard", "check", "--agent", "codex"]) => cli(b, args, input, env);
  for (const [n, c] of codexEdits) expect(await check(codex(b, n, c))).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "on"], "", at);
  for (const [n, c] of codexEdits) for (const args of CHECKS) {
    const r = await check(codex(b, n, c), at, args.at(-1) === "--agent" ? [...args, "codex"] : args);
    expect([c, r.code, r.out]).toEqual([c, 2, ""]);
    expect(r.err).toContain("loomr post");
  }
  expect((await check(codex(b, ...codexEdits[0]), { HC_TERMINAL_ID: "t43" })).code).toBe(0);
  // patch text is data: a doc whose content names a patch header, or a command that only quotes one, edits no code
  for (const [n, c] of [...duties.map((d) => ["Bash", d]), ["Bash", "hc send t1 rebase onto main"], ["apply_patch", patch("*** Update File: PLAN.md", "@@", "+*** Add File: src/b.js")], ["Bash", "loomr post --body - <<'EOF'\n" + patch("*** Add File: src/b.js", "+x") + "\nEOF"], ["apply_patch", undefined]])
    expect([c, (await check(codex(b, n, c))).code]).toEqual([c, 0]);
});

test("Codex's shared background server: its env names another terminal, so only the session's own id arms the hook there", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" }, input = codex(b, ...codexEdits[0]);
  await cli(b, ["guard", "on"], "", at);
  expect(preToolUse(input, b.feed, b.home, at, "codex", () => false)?.agy).toBe(false);
  expect(preToolUse(input, b.feed, b.home, at, "codex", () => true)).toBeNull();
  // the real process tree: a program called codex runs the hook, as the server or as the terminal's own process
  const env = { ...at, PATH: process.env.PATH, HOME: b.home, FEED_FILE: b.feed };
  let fake, under;
  const feedJs = join(import.meta.dir, "../cli/feed.js");
  if (IS_WIN) {
    const src = join(b.home, "fake-codex.js");
    writeFileSync(src, `const p = Bun.spawnSync([${JSON.stringify(process.execPath)}, ${JSON.stringify(feedJs)}, "guard", "--agent", "codex"], { stdin: "inherit", stdout: "inherit", stderr: "inherit", env: process.env }); process.exit(p.exitCode);`);
    fake = join(b.home, "codex.exe");
    const built = Bun.spawnSync([process.execPath, "build", "--compile", src, "--outfile", fake]);
    expect(built.exitCode).toBe(0);
    under = (...args) => Bun.spawnSync([fake, ...args], { stdin: Buffer.from(input), env: { ...env, BUN: process.execPath, FEED: feedJs } }).exitCode;
  } else {
    fake = join(b.home, "codex");
    writeFileSync(fake, '#!/bin/sh\nsh -c \'"$0" "$@"; exit $?\' "$BUN" "$FEED" guard --agent codex\nexit $?\n');
    chmodSync(fake, 0o755);
    under = (...args) => Bun.spawnSync([fake, ...args], { stdin: Buffer.from(input), env: { ...env, BUN: process.execPath, FEED: feedJs } }).exitCode;
  }
  expect(under("app-server", "--listen", "unix://")).toBe(0);
  expect(under("--no-daemon", "-c", "x=1", "read /bin/codex app-server")).toBe(2);
  await cli(b, ["guard", "on", "--session", "X1"]);
  expect(under("app-server", "--listen", "unix://")).toBe(2);
});

test("guard install/uninstall: AGY's and Codex's hooks come and go, the user's own stay byte for byte, positions too", async () => {
  const b = box(), j = (x) => JSON.stringify(x, null, 2) + "\n", bin = binFor(b.home);
  const ag = join(b.home, ".gemini/config/hooks.json"), cx = join(b.home, ".codex/hooks.json"), real = join(b.home, "dotfiles-hooks.json");
  mkdirSync(join(b.home, ".gemini/config"), { recursive: true });
  mkdirSync(join(b.home, ".codex"));
  const mine = (c) => ({ hooks: [{ type: "command", command: c }] });
  const agUser = j({ "user-hook": { enabled: false, PreToolUse: [{ matcher: "*", ...mine("user-agy") }] } }), cxUser = j({ hooks: { PreToolUse: [{ matcher: "Bash", ...mine("user-codex") }], Stop: [mine("user-stop")] } }).trimEnd();
  writeFileSync(ag, agUser);
  writeFileSync(real, cxUser, { mode: 0o600 });
  let linked = true;
  try { symlinkSync(real, cx); } catch { linked = false; writeFileSync(cx, cxUser, { mode: 0o600 }); }
  const first = await cli(b, ["guard", "install"]);
  expect(first.out).toContain("installed PreToolUse loomr guard in " + ag + "\n");
  expect(first.out).toContain("installed PreToolUse loomr guard in " + cx + "\n");
  expect(first.out).toContain("only after you trust it");
  const entry = (a) => ({ matcher: AGENT_HOOKS[a].matcher, hooks: [{ type: "command", command: bin + " guard --agent " + a, timeout: 5 }] });
  expect(JSON.parse(readFileSync(ag, "utf8"))).toEqual({ ...JSON.parse(agUser), "loomr-guard": { PreToolUse: [entry("agy")] } });
  expect(JSON.parse(readFileSync(cx, "utf8")).hooks).toEqual({ PreToolUse: [{ matcher: "Bash", ...mine("user-codex") }, entry("codex")], Stop: [mine("user-stop")] });
  if (linked) expect([lstatSync(cx).isSymbolicLink(), statSync(real).mode & 0o777]).toEqual([true, 0o600]);
  const texts = () => [ag, cx].map((p) => readFileSync(p, "utf8")), installed = texts();
  const again = await cli(b, ["guard", "install"]);
  expect(again.out).not.toMatch(/installed|trust/);
  expect(texts()).toEqual(installed);
  // an older entry is renewed where it stands: the user hook after it keeps its index, hence its trust
  const old = join(b.home, "old.json"), after = { matcher: "x", ...mine("later") };
  writeFileSync(old, j({ hooks: { PreToolUse: [{ matcher: "Bash", ...mine("/old/loomr guard --agent codex") }, after] } }));
  expect(installAgent(old, bin, "codex")).toBe(true);
  expect(JSON.parse(readFileSync(old, "utf8")).hooks.PreToolUse).toEqual([entry("codex"), after]);
  const dry = await cli(b, ["guard", "uninstall", "--dry-run"]);
  for (const a of ["agy", "codex"]) expect(dry.out).toContain("would  unhook PreToolUse: " + bin + " guard --agent " + a);
  expect(texts()).toEqual(installed);
  expect((await cli(b, ["guard", "uninstall"])).code).toBe(0);
  expect(texts()).toEqual([agUser, cxUser]);
  if (linked) expect(lstatSync(cx).isSymbolicLink()).toBe(true);
});

test("guard install: no file is made for a CLI that is not here, a file loomr made goes with it, broken JSON is left alone and the rest done", async () => {
  const b = box(), ag = join(b.home, ".gemini/config/hooks.json"), cx = join(b.home, "cx/hooks.json"), env = { CODEX_HOME: join(b.home, "cx") };
  await cli(b, ["guard", "install"], "", env);
  expect([existsSync(join(b.home, ".gemini")), existsSync(join(b.home, "cx"))]).toEqual([false, false]);
  mkdirSync(join(b.home, ".gemini/config"), { recursive: true });
  mkdirSync(join(b.home, "cx"));
  await cli(b, ["guard", "install"], "", env);
  expect([existsSync(ag), existsSync(cx)]).toEqual([true, true]);
  await cli(b, ["guard", "uninstall"], "", env);
  expect([existsSync(ag), existsSync(cx)]).toEqual([false, false]);
  writeFileSync(ag, "{ not json");
  for (const sub of ["install", "uninstall"]) {
    const r = await cli(b, ["guard", sub], "", env);
    expect([r.code, readFileSync(ag, "utf8"), existsSync(cx)]).toEqual([1, "{ not json", sub === "install"]);
    expect(r.err).toContain("refuse: " + ag + " is not valid JSON, left untouched");
  }
  expect(uninstall(ag.replace("hooks", "none"), { key: "loomr-guard", drop: true })).toEqual([]);
});
