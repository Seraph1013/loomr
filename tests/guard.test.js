import { test, expect } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readEvents } from "../cli/ledger.js";
import { foldThreads } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { installPi, piExtension, hook, verdict, bashTargets, bareHcSend, install, asksHuman, asksToContinue, pseudoPromptVerdict, stopVerdict, lastAssistantText, TRANSCRIPT_TAIL, PIPELINE_REASON, STOP_REASON, preToolUse, stopGate, evidenceReason, questionReason, WAITING_REASON, EVIDENCE_WINDOW_MS, breakerAt, owedEvidence, ASK_QUESTION_REASON, brainBulkCopy, BRAIN_WATCH_REASON, installAgent, uninstall, homeBin, AGENT_HOOKS, HOOK_MATCHER, BRIEF_MATCHER, LEAD_READ_REASON, LEAD_READ_SLICE_MAX, LEAD_OBSERVE_OK_REASON, leadObserveOk } from "../cli/guard.js";
import { isOrchestrator, customNames, guardedTerminals, markerOf, nameTerminal } from "../cli/registry.js";
import { checkWaitingForHuman, WAITING_QUESTION } from "../cli/decide.js";
import { kvKeys } from "../cli/store.js";
import { stand } from "./verify-fixture.js";
import { EXE, WIN, fakeExe } from "./fake-exe.js";

const hookBin = (b) => (WIN ? b.home.replaceAll("\\", "/") + "/.local/bin/loomr.exe" : "$HOME/.local/bin/loomr");
const link = (to, at) => { try { symlinkSync(to, at); return true; } catch (e) { if (!WIN || e.code !== "EPERM") throw e; writeFileSync(at, readFileSync(to)); return false; } };

const box = () => {
  const home = mkdtempSync(join(tmpdir(), "guard-home-"));
  const repo = join(home, "proj");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(home, ".claude", ".git"), { recursive: true });
  return { home, repo, feed: join(home, "state", "loomr.db") };
};

async function cli(b, args, input = "", extra = {}) {
  const env = { HOME: b.home, FEED_FILE: b.feed, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", ...extra };
  try { return { ...(await run(args, { env, ...stand(args), stdin: () => input })), err: "" }; } catch (err) { return { code: err.exit ?? 2, out: "", err: err.message }; }
}

const call = (b, tool, tool_input, extra = {}) => JSON.stringify({ session_id: "S1", cwd: b.repo, hook_event_name: "PreToolUse", tool_name: tool, tool_input, ...extra });
const edits = (b) => [
  ["Edit", { file_path: join(b.repo, "cli/a.js"), old_string: "a", new_string: "b" }],
  ["Write", { file_path: join(b.repo, "src/x.ts"), content: "x" }],
  ["MultiEdit", { file_path: join(b.repo, "app.py"), edits: [] }],
  ["NotebookEdit", { notebook_path: join(b.repo, "n.ipynb"), new_source: "" }],
];
const writes = ["echo x > cli/a.js", "cat >> src/b.ts <<'EOF'\nconst a = 1;\nEOF", "sed -i '' 's/a b/c/' cli/a.js", "printf x | tee -a cli/a.js", "perl -pi -e s/a/b/ app.py", "FOO=1 sed -i.bak s/a/b/ cli/a.js", 'echo x >"cli/a.js"', "echo x &> cli/a.js", "nohup tee cli/a.js", "loomr verify --thread T -- sed -i '' s/a/b/ cli/a.js", "cd . && loomr verify --thread T --retire -- env A=1 tee cli/a.js"];
const duties = [
  "loomr post --repo r --title t --launch --model opus --repo-dir . --body - <<'EOF'\n\u628a a > b.js \u6539\u6389\uff0csed -i \u4e5f\u522b\u7528\nEOF",
  'loomr reply T --kind decision "x > y.js"', "hc ls --json", "git status", "git log --oneline -5", "git diff main", "git merge --no-ff wt/x", "gh pr view 3",
  "bun test 2>&1 | tail -20", "bun test > /tmp/out.log 2>&1", "rex block ls --json", "cat cli/a.js", "rg foo cli", "node -e 'x=>x'", "echo notes > README.md",
  "cd ../app-t && loomr verify --thread T --retire -- ./scripts/harness.sh check", "loomr verify --thread T -- sh -c 'bun test 2>&1 | tail -5'", "loomr verify --thread T -- sed -n 1,5p cli/a.js",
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
    ["Read", { file_path: join(b.repo, "README.md") }],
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

const bareSends = ['hc send t1 hello', 'hc send t1 "please rebase"', "hc send t1 'ok go'", 'cd x && hc send --if idle t1 "hi" 2>&1 | tail -1', 'FOO=1 /opt/bin/hc send t1 "hi $X"', "loomr verify --thread T -- hc send t1 hello", '"$HOME/bin/hc" send t1 hello', '"${HOME}/.local/bin/loomr" verify --thread T -- hc send t1 hello'];
const envelopedSends = ['hc send t1 "<hc> please rebase"', "hc send t1 '<loomr> T1 decision: B'", 'hc send t1 "<hc from=t2> x"', 'hc send --from t2 t1 "plain"', 'hc send --from=t2 t1 plain', "hc send --help", "hc send -h",
  "hc send t1 -", "echo hi | hc send t1 -", 'hc send t1 "$MSG"', 'git commit -m "hc send t1 hi"', "echo 'hc send t1 hi'", "cat <<'EOF'\nhc send t1 hi\nEOF", "# hc send t1 hi\ngit status", "hc ls --json", "loomr send t1 hi", "loomr verify --thread T -- hc ls --json"];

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
    expect((await cli(b, ["guard"], bash(c))).code).toBe(0);
  }
  for (const c of envelopedSends) expect([c, (await cli(b, ["guard"], bash(c), hcEnv)).code]).toEqual([c, 0]);
  await cli(b, ["guard", "on", "--session", "t7"]);
  for (const c of bareSends) {
    const orch = await cli(b, ["guard"], bash(c), hcEnv);
    expect([c, orch.code, orch.err]).toEqual([c, 2, 'blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."']);
  }
  for (const c of envelopedSends) expect([c, (await cli(b, ["guard"], bash(c), hcEnv)).code]).toEqual([c, 0]);
  expect((await cli(b, ["guard"], bash("echo x > cli/a.js"), hcEnv)).err).toContain("loomr post");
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
  expect((await cli(b, ["guard", "install"])).out).toBe("installed PreToolUse+Stop+SessionStart loomr guard in " + path + "\n");
  expect((await cli(b, ["guard", "install"])).out).toBe("ok     PreToolUse+Stop+SessionStart loomr guard in " + path + "\n");
  const cliHooks = JSON.parse(readFileSync(path, "utf8")).hooks;
  expect([cliHooks.PreToolUse.length, cliHooks.Stop.length, cliHooks.SessionStart.length]).toEqual([2, 2, 2]);
  expect(cliHooks.SessionStart[1]).toEqual({ matcher: "compact|clear", hooks: [{ type: "command", command: hookBin(b) + " guard brief", timeout: 10 }] });
  expect(cliHooks.Stop[1].hooks[0].command).toBe(hookBin(b) + " guard stop");
});

const stop = (b, msg, extra = {}) => JSON.stringify({ session_id: "S1", cwd: b.repo, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: msg, ...extra });
const asks = ["\u7b49\u4f60\uff1a1. \u5148\u5408 A 2. A/B \u54ea\u4e2a", "\u4e24\u6761\u8def\uff0c\u7b49\u4f60\u62cd\u677f\u3002", "\u9009 A \u8fd8\u662f B\uff1f", "\u4f60\u56de\u300c1\u300d\u6211\u5c31\u63a8\u8fdb", "\u8fd9\u4e2a\u4f60\u5b9a\u5427\u3002", "\u8981\u4e0d\u8981\u987a\u624b\u628a\u65e7\u8868\u5220\u4e86\uff1f", "Waiting for your decision on the schema.", "Should I merge it now?"];
const reports = ["LOOMR-STOP-GUARD \u5b8c\u6210\uff1abun test \u5168\u7eff\uff0cPR #12 \u5df2\u5408\u5e76\u3002", "\u8fdb\u5c55\uff1aworker \u5df2\u542f\u52a8\uff0ce2e 12/12 \u901a\u8fc7\uff0c\u7ee7\u7eed\u76ef CI\u3002", "\u6309\u4f60\u5b9a\u7684\u65b9\u6848\u5df2\u4e0a\u7ebf\uff0c\u65e0\u5f85\u529e\u3002", "Done: merged, CI green."];

test("asksHuman: asking phrases trip, plain progress/completion reports do not", () => {
  for (const m of asks) expect([m, asksHuman(m)]).toEqual([m, true]);
  for (const m of reports) expect([m, asksHuman(m)]).toEqual([m, false]);
  expect(asksHuman(undefined)).toBe(false);
});

test("stop: non-lead, worker, subagent and stop_hook_active all pass", async () => {
  const b = box();
  const ask = asks[0];
  expect((await cli(b, ["guard", "stop"], stop(b, ask))).code).toBe(0);
  await cli(b, ["guard", "on", "--session", "S1"]);
  expect((await cli(b, ["guard", "stop"], stop(b, ask, { session_id: "W9" }))).code).toBe(0);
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
  const msg = stop(b, "\u5df2\u6302\u5f85\u51b3\uff0c\u7b49\u4f60\u62cd\u677f\uff1aA \u8fd8\u662f B\u3002");
  await cli(b, ["post", "--repo", "r", "--title", "t", "--thread", "T1"]);
  expect((await cli(b, ["guard", "stop"], msg)).code).toBe(2);
  expect((await cli(b, ["reply", "T1", "--role", "lead", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "--recommend", "A", "pick"])).code).toBe(0);
  expect((await cli(b, ["guard", "stop"], msg)).code).toBe(0);
  const later = Date.now() + 11 * 60 * 1000;
  const env = { HOME: b.home, FEED_FILE: b.feed };
  await expect(run(["guard", "stop"], { env, stdin: () => msg, now: later })).rejects.toMatchObject({ exit: 2 });
  await cli(b, ["reply", "T1", "--kind", "decision", "--role", "human", "A"]);
  expect((await cli(b, ["guard", "stop"], msg)).code).toBe(2);
});

const continues = ["Step B is merged. Should I continue to step C?", "Want me to proceed with D?", "B is verified. Ready for step C.", "Shall I move on to the next step?", "Let me know if you want me to continue.", "Would you like me to go ahead with phase 2?",
  "B \u5df2\u5408\u5e76\uff0c\u8981\u4e0d\u8981\u7ee7\u7eed\u63a8\u8fdb\uff1f", "\u662f\u5426\u7ee7\u7eed\u63a8\u8fdb C", "\u63a5\u4e0b\u6765\u8981\u4e0d\u8981\u505a D\uff1f", "\u8981\u6211\u7ee7\u7eed\u5417", "B \u5b8c\u6210\u4e86\uff0c\u9700\u8981\u6211\u73b0\u5728\u5f00\u59cb\u4e0b\u4e00\u6b65\u5417\uff1f", "\u53ef\u4ee5\u7ee7\u7eed\u63a8\u8fdb\u5230\u6b65\u9aa4 C \u5417\uff1f"];
const summaries = ["Pipeline done: A, B, C and D are verified, main is green.", "Worker launched on step C; CI continues.", "B is verified, so I dispatched C and will continue with D once it lands.", "\u8fdb\u5c55\uff1aC \u5df2\u6d3e\u53d1\uff0c\u7ee7\u7eed\u76ef CI\u3002", "A\u3001B\u3001C\u3001D \u5168\u90e8\u9a8c\u6536\u901a\u8fc7\uff0c\u6d41\u6c34\u7ebf\u5df2\u5230\u7ec8\u6001\u3002"];
async function pipeline() {
  const b = box();
  await cli(b, ["guard", "on", "--session", "S1"]);
  const goal = (id, ...more) => cli(b, ["post", "--repo", "proj", "--title", id, "--thread", id, "--tier", "L0", "--owns", "src/", ...more]);
  await goal("A"); await goal("B", "--needs", "A"); await cli(b, ["post", "--repo", "proj", "--title", "C", "--thread", "C", "--tier", "L2", "--needs", "B"]);
  const verify = async (id, head) => { await cli(b, ["reply", id, "--kind", "evidence", "--cmd", "t", "--exit", "0", "--head", head, "done"]); expect((await cli(b, ["verify", "--repo", "proj", "--head", head, "--", "true"])).code).toBe(0); };
  const said = async (msg, now = Date.now()) => (await stopVerdict(stop(b, msg), b.feed, {}, now))?.reason ?? null;
  return { b, goal, verify, said, cli: (...a) => cli(b, a) };
}
const LATER = () => Date.now() + 11 * 60 * 1000;

test("asksToContinue: leave to go on is caught in English and Chinese, reports and other questions are not", () => {
  for (const m of continues) expect([m, asksToContinue(m)]).toEqual([m, true]);
  for (const m of [...summaries, ...reports, "Should I merge it now?", "\u9009 A \u8fd8\u662f B\uff1f", "\u8981\u4e0d\u8981\u987a\u624b\u628a\u65e7\u8868\u5220\u4e86\uff1f"]) expect([m, asksToContinue(m)]).toEqual([m, false]);
  expect(asksToContinue(undefined)).toBe(false);
});

test("stop: asking whether to go on is refused while a goal is ready or running", async () => {
  const p = await pipeline();
  for (const m of continues) {
    expect([m, await p.said(m)]).toEqual([m, PIPELINE_REASON]);
    expect([m, await pseudoPromptVerdict(m, p.b.feed, "proj")]).toEqual([m, PIPELINE_REASON]);
  }
  for (const m of summaries) expect([m, await p.said(m)]).toEqual([m, null]);
  const r = await cli(p.b, ["guard", "stop"], stop(p.b, continues[0]));
  expect([r.code, r.err]).toEqual([2, PIPELINE_REASON]);
  expect((await cli(p.b, ["guard", "stop"], stop(p.b, continues[0], { stop_hook_active: true }))).code).toBe(0);
  await p.cli("dispatch", "A", "--worker", "w", "--terminal", "w1", "--accept", "go");
  expect(await p.said(continues[0])).toBe(PIPELINE_REASON);
  expect(await pseudoPromptVerdict(continues[0], p.b.feed, "elsewhere")).toBeNull();
  await p.verify("A", "a".repeat(40));
  expect(await p.said(continues[0])).toBe(PIPELINE_REASON);
});

test("stop: at E = 0, or with only an L2 approval left, asking to go on is allowed; any other question still needs its card", async () => {
  const p = await pipeline();
  await p.verify("A", "a".repeat(40)); await p.verify("B", "b".repeat(40));
  for (const m of [...continues, ...summaries]) expect([m, await p.said(m)]).toEqual([m, null]);
  await p.verify("C", "c".repeat(40));
  for (const m of [...continues, ...summaries]) expect([m, await p.said(m)]).toEqual([m, null]);
  for (const m of asks) expect([m, await p.said(m)]).toEqual([m, STOP_REASON]);
  expect(await p.said("\u8981\u4e0d\u8981\u7ee7\u7eed\uff1f\u53e6\u5916\u9009 A \u8fd8\u662f B\uff1f")).toBe(STOP_REASON);
});

test("stop: a hold, a pause and a blocked card are real barriers, however old; what they do not hold up still moves", async () => {
  const held = await pipeline();
  await held.cli("auto", "hold", "A", "--reason", "kernel refused it");
  expect(await held.said(continues[0], LATER())).toBeNull();
  await held.goal("X");
  expect(await held.said(continues[0], LATER())).toBe(PIPELINE_REASON);
  await held.cli("auto", "pause", "--repo", "proj", "--reason", "freeze");
  expect(await held.said(continues[0], LATER())).toBeNull();

  const asked = await pipeline(), card = (t) => ["reply", t, "--role", "lead", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "drop the table?"];
  await asked.cli(...card("A"));
  for (const now of [Date.now(), LATER()]) for (const m of continues) expect([m, await asked.said(m, now)]).toEqual([m, null]);
  await asked.cli("reply", "A", "--kind", "decision", "--role", "human", "B");
  expect(await asked.said(continues[0])).toBe(PIPELINE_REASON);

  const l2 = await pipeline();
  await l2.cli(...card("C"));
  expect(await l2.said(continues[0])).toBeNull();
  expect(await l2.said(continues[0], LATER())).toBe(PIPELINE_REASON);
});

test("stop: the plan is the one of the lead's own repo; with no autonomous goal there the Inbox rule stands", async () => {
  const p = await pipeline();
  expect(await stopVerdict(stop(p.b, continues[0], { session_id: "W9" }), p.b.feed, {}, Date.now())).toBeNull();
  const other = join(p.b.home, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  const from = async (cwd, msg) => (await stopVerdict(stop(p.b, msg, { cwd }), p.b.feed, {}, Date.now()))?.reason ?? null;
  expect(await from(other, continues[0])).toBe(STOP_REASON);
  expect(await from(other, "B is verified. Ready for step C.")).toBeNull();
  writeFileSync(markerOf(p.b.feed, "S1"), JSON.stringify({ repo: "proj", terminal: null, cwd: other }));
  expect(await from(other, continues[0])).toBe(PIPELINE_REASON);
});

const SOFT_WAIT = "\u4fdd\u6301\u5f85\u547d\uff0c\u7b49\u5f85\u4f60\u7684\u660e\u786e\u6307\u4ee4\u518d\u52a8\u3002";
const WAIT_ON_WORKERS = "C is dispatched to a worker; CI is running and I will verify it when the evidence lands.";
const model = (answer) => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (answer === "error") throw new Error("connection refused");
    if (answer === "hang") return new Promise(() => {});
    if (answer === "500") return new Response("down", { status: 500 });
    return Response.json({ answers: { waiting: { type: "noul", noul: answer ? 0.93 : 0.04, confidence: 0.9 } } });
  };
  return { calls, fetch };
};
async function momentum() {
  const b = box(), env = { HOME: b.home, LOOMR_DECISION_PROVIDER: "jev-omni", JEV_OMNI_BASE_URL: "http://decide.test/v1" };
  await cli(b, ["guard", "on", "--session", "S1"]);
  await cli(b, ["post", "--repo", "proj", "--title", "T", "--thread", "T1"]);
  const gate = async (msg, m, now = Date.now(), opts = {}) => {
    const v = await stopGate(stop(b, msg), b.feed, opts.env ?? env, now, null, { fetch: m.fetch, ...opts });
    return v && [v.layer, v.allow];
  };
  const evidence = (head, t = "T1") => cli(b, ["reply", t, "--kind", "evidence", "--role", "worker", "--cmd", "t", "--exit", "0", "--head", head, "done"]);
  const verify = (head, extra = {}) => cli(b, ["verify", "--repo", "proj", "--head", head, "--", "true"], "", extra);
  return { b, env, gate, evidence, verify, cli: (...a) => cli(b, a) };
}

test("checkWaitingForHuman: one noul question on the message's tail; null when the model is off, the text empty or the call fails", async () => {
  const env = { LOOMR_DECISION_PROVIDER: "jev-omni", JEV_OMNI_BASE_URL: "http://decide.test/v1" };
  const yes = model(true), no = model(false);
  expect(await checkWaitingForHuman(SOFT_WAIT, { env, fetchImpl: yes.fetch })).toEqual({ waiting: true });
  expect(await checkWaitingForHuman(WAIT_ON_WORKERS, { env, fetchImpl: no.fetch })).toEqual({ waiting: false });
  expect(yes.calls[0].url).toBe("http://decide.test/v1/decisions");
  expect(yes.calls[0].body.questions).toEqual({ waiting: WAITING_QUESTION });
  expect(yes.calls[0].body.input).toBe(SOFT_WAIT);
  await checkWaitingForHuman("x".repeat(9000) + " " + SOFT_WAIT, { env, fetchImpl: yes.fetch });
  expect(yes.calls[1].body.input.length).toBe(4000);
  expect(yes.calls[1].body.input.endsWith(SOFT_WAIT)).toBe(true);
  expect(await checkWaitingForHuman(SOFT_WAIT, { env: {}, fetchImpl: yes.fetch })).toBeNull();
  expect(await checkWaitingForHuman("  ", { env, fetchImpl: yes.fetch })).toBeNull();
  expect(yes.calls.length).toBe(2);
  for (const a of ["error", "500"]) expect(await checkWaitingForHuman(SOFT_WAIT, { env, fetchImpl: model(a).fetch })).toBeNull();
  expect(await checkWaitingForHuman(SOFT_WAIT, { env, fetchImpl: model("hang").fetch, timeoutMs: 30 })).toBeNull();
});

test("momentum S5: fresh unanswered worker evidence on the lead's repo blocks at L1, before any decision model call", async () => {
  const p = await momentum(), m = model(true);
  await p.evidence("a".repeat(40));
  for (const msg of [SOFT_WAIT, "Done: merged, CI green.", ""]) expect([msg, await p.gate(msg, m)]).toEqual([msg, ["L1_STRUCTURE", false]]);
  expect(m.calls.length).toBe(0);
  const v = await stopVerdict(stop(p.b, "ok"), p.b.feed, p.env, Date.now(), null, { fetch: m.fetch });
  expect(v).toEqual({ reason: evidenceReason(["T1"]), agy: false, layer: "L1_STRUCTURE" });
  const r = await cli(p.b, ["guard", "stop"], stop(p.b, "Done."));
  expect([r.code, r.err]).toEqual([2, evidenceReason(["T1"])]);
  expect(r.err).toContain("loomr verify");
  expect(await stopGate(JSON.stringify({ conversationId: "S1", cwd: p.b.repo }), p.b.feed, p.env, Date.now(), "agy")).toMatchObject({ layer: "L1_STRUCTURE", agy: true });
  expect((await cli(p.b, ["guard", "stop"], stop(p.b, "Done.", { stop_hook_active: true }))).code).toBe(0);
  expect(await p.gate("Done.", m, Date.now() + EVIDENCE_WINDOW_MS + 60_000)).toEqual(["PURE_CHAT", true]);
});

test("momentum L1: a verify naming the head, a lead's rework reply or decision, a new dispatch or a blocked card answers evidence; other repos, retired threads and autonomous goals never owe", async () => {
  const m = model(false);
  const verified = await momentum();
  await verified.evidence("a".repeat(40));
  await verified.verify("b".repeat(40));
  expect(await verified.gate("Done.", m)).toEqual(["L1_STRUCTURE", false]);
  await verified.verify("a".repeat(40));
  expect((await verified.gate("Done.", m))[0]).not.toBe("L1_STRUCTURE");
  await verified.evidence("c".repeat(40));
  expect(await verified.gate("Done.", m)).toEqual(["L1_STRUCTURE", false]);
  for (const answer of [["reply", "T1", "--kind", "reply", "--role", "lead", "redo the migration"], ["reply", "T1", "--kind", "decision", "--role", "human", "B"], ["dispatch", "T1", "--worker", "w", "--terminal", "w2", "--accept", "go"], ["reply", "T1", "--role", "lead", "--kind", "blocked", "--blocked-kind", "needs_input", "which db?"]]) {
    const p = await momentum();
    await p.evidence("a".repeat(40));
    await p.cli(...answer);
    expect([answer[0], (await p.gate("Done.", m))[0]]).not.toEqual([answer[0], "L1_STRUCTURE"]);
  }
  const p = await momentum();
  await p.evidence("a".repeat(40));
  await p.cli("reply", "T1", "--kind", "progress", "--role", "lead", "looking");
  expect(await p.gate("Done.", m)).toEqual(["L1_STRUCTURE", false]);
  await p.cli("withdraw", "T1", "dropped");
  expect((await p.gate("Done.", m))[0]).not.toBe("L1_STRUCTURE");
  await p.cli("post", "--repo", "elsewhere", "--title", "X", "--thread", "X1");
  await p.evidence("d".repeat(40), "X1");
  await p.cli("post", "--repo", "proj", "--title", "G", "--thread", "G1", "--tier", "L0", "--owns", "src/");
  await p.evidence("e".repeat(40), "G1");
  expect((await p.gate("Done.", m))[0]).not.toBe("L1_STRUCTURE");
});

test("momentum S5: a worker's open question is the Lead's: no INBOX_PRESENT, fresh or old, it holds the stop until it is answered, dropped or passed on to the human", async () => {
  const m = model(true), later = 11 * 60_000, ask = (p, kind, role) => p.cli("reply", "T1", "--kind", "blocked", "--blocked-kind", kind, "--role", role, "widen OWNS?");
  const gates = async (p, want, says = ["Done.", SOFT_WAIT, ""]) => { for (const wait of [0, later, 2 * EVIDENCE_WINDOW_MS]) for (const msg of says) expect([wait, msg, await p.gate(msg, m, Date.now() + wait)]).toEqual([wait, msg, want]); };
  for (const [kind, ways] of [["needs_input", ["decision", "withdraw", "lead"]], ["awaiting_approval", ["withdraw", "lead"]]]) for (const way of ways) {
    const p = await momentum();
    await ask(p, kind, "worker");
    await gates(p, ["L1_STRUCTURE", false], ["Done.", SOFT_WAIT, "Which one do you want?", ""]);
    if (way === "decision") await p.cli("reply", "T1", "--kind", "decision", "--role", "lead", "yes, widened");
    if (way === "withdraw") await p.cli("withdraw", "T1", "dropped");
    if (way === "lead") { await ask(p, "needs_input", "lead"); await gates(p, ["INBOX_PRESENT", true]); }
    else expect([kind, way, (await p.gate("Done.", m, Date.now() + later))[0]]).not.toEqual([kind, way, "L1_STRUCTURE"]);
  }
  const p = await momentum();
  await ask(p, "awaiting_approval", "worker");
  await p.cli("reply", "T1", "--kind", "decision", "--role", "lead", "yes");
  expect(await p.gate("Done.", m)).toEqual(["L1_STRUCTURE", false]);
  const r = await cli(p.b, ["guard", "stop"], stop(p.b, "Done."));
  expect([r.code, r.err]).toEqual([2, questionReason(["T1"])]);
  expect((await cli(p.b, ["guard", "stop"], stop(p.b, "Done.", { stop_hook_active: true }))).code).toBe(0);
});

test("momentum S5: evidence and a question owed on two threads are told in one stop; a question in another repo, or a Lead's card beside it, changes neither", async () => {
  const p = await momentum(), m = model(true), ask = (t, role) => p.cli("reply", t, "--kind", "blocked", "--blocked-kind", "needs_input", "--role", role, "which?");
  await p.cli("post", "--repo", "elsewhere", "--title", "X", "--thread", "X1");
  await ask("X1", "worker");
  expect((await p.gate("Done.", m))[0]).not.toBe("L1_STRUCTURE");
  expect(await p.gate("Which one do you want?", m)).toEqual(["KEYWORD", false]);
  await p.evidence("a".repeat(40));
  for (const t of ["Q1", "C1"]) await p.cli("post", "--repo", "proj", "--title", t, "--thread", t);
  await ask("Q1", "worker");
  await ask("C1", "lead");
  const v = await stopVerdict(stop(p.b, "ok"), p.b.feed, p.env, Date.now(), null, { fetch: m.fetch });
  expect(v).toEqual({ reason: evidenceReason(["T1"]) + "\n" + questionReason(["Q1"]), agy: false, layer: "L1_STRUCTURE" });
});

test("momentum S1 + S6: a declarative soft wait after a recent verify, with no Inbox card, blocks once at L2; the same ledger cursor then lets it stop", async () => {
  const p = await momentum(), m = model(true);
  await p.evidence("a".repeat(40));
  await p.verify("a".repeat(40));
  expect(asksHuman(SOFT_WAIT) || asksToContinue(SOFT_WAIT)).toBe(false);
  expect(await p.gate(SOFT_WAIT, m)).toEqual(["L2_SEMANTIC", false]);
  expect(m.calls.length).toBe(1);
  expect(m.calls[0].body.input).toBe(SOFT_WAIT);
  const v = await stopVerdict(stop(p.b, SOFT_WAIT), p.b.feed, p.env, Date.now(), null, { fetch: model(true).fetch });
  expect(v).toBeNull();
  expect(kvKeys(p.b.feed, "breaker")).toEqual(["proj@t1"]);
  expect(breakerAt(p.b.feed, "proj@t1")).toBe((await readEvents(p.b.feed)).at(-1).id);
  expect(await p.gate(SOFT_WAIT, m)).toEqual(["CIRCUIT_BREAKER", true]);
  expect(m.calls.length).toBe(1);
  await p.cli("reply", "T1", "--kind", "progress", "--role", "lead", "still here");
  expect(await p.gate(SOFT_WAIT, m)).toEqual(["L2_SEMANTIC", false]);
  expect(await p.gate(SOFT_WAIT, m)).toEqual(["CIRCUIT_BREAKER", true]);
  expect(m.calls.length).toBe(2);
  const q = await momentum();
  await q.verify("a".repeat(40));
  const r = await stopVerdict(stop(q.b, SOFT_WAIT), q.b.feed, q.env, Date.now(), null, { fetch: model(true).fetch });
  expect(r).toEqual({ reason: WAITING_REASON, agy: false, layer: "L2_SEMANTIC" });
  expect(WAITING_REASON).toContain("--kind blocked");
});

test("G2: the Stop gate's owed evidence agrees with foldThreads' verified: a verified thread is never owed, an unverified one owes until answered", async () => {
  const m = model(false);
  const same = await momentum(), sha = "1111111a" + "0".repeat(32);
  await same.evidence(sha);
  await same.verify(sha);
  await same.evidence(sha);
  const t = foldThreads(await readEvents(same.b.feed)).find((x) => x.thread === "T1");
  expect([t.status, t.verified]).toEqual(["STALE", false]);
  expect(await same.gate("Done.", m)).toEqual(["L1_STRUCTURE", false]);
  await same.verify(sha);
  const t2 = foldThreads(await readEvents(same.b.feed)).find((x) => x.thread === "T1");
  expect([t2.status, t2.verified]).toEqual(["VERIFIED:1111111", true]);
  expect((await same.gate("Done.", m))[0]).not.toBe("L1_STRUCTURE");
  const red = await momentum();
  await red.evidence("a".repeat(40));
  await red.cli("verify", "--repo", "proj", "--head", "a".repeat(40), "--", "false");
  expect(foldThreads(await readEvents(red.b.feed)).find((x) => x.thread === "T1").verified).toBe(false);
  expect(await red.gate("Done.", m)).toEqual(["L1_STRUCTURE", false]);
  await red.cli("reply", "T1", "--kind", "reply", "--role", "lead", "fix the failing test");
  expect((await red.gate("Done.", m))[0]).not.toBe("L1_STRUCTURE");
});

test("G2 property: over random ledgers, owed ⇔ not verified (as the fold reads it) and the latest worker evidence has no answer after it", async () => {
  const heads = ["a".repeat(40), "b".repeat(40), "a".repeat(7)];
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const ops = [
    (p) => p.evidence(heads[rnd(2)]),
    (p) => p.cli("verify", "--repo", "proj", "--head", heads[rnd(3)], "--", rnd(2) ? "false" : "true"),
    (p) => p.cli("reply", "T1", "--kind", "reply", "--role", "lead", "rework"),
    (p) => p.cli("reply", "T1", "--kind", "progress", "--role", "lead", "note"),
  ];
  for (let trial = 0; trial < 24; trial++) {
    const p = await momentum();
    for (let i = 0, n = 1 + rnd(6); i < n; i++) {
      await ops[rnd(ops.length)](p);
      const events = await readEvents(p.b.feed), threads = foldThreads(events), t = threads.find((x) => x.thread === "T1");
      const last = events.findLastIndex((e) => e.thread === "T1" && e.kind === "evidence" && e.role === "worker");
      const answered = last >= 0 && events.slice(last + 1).some((e) => e.thread === "T1" && e.kind === "reply" && e.role !== "worker");
      const expected = last >= 0 && !t.verified && !answered;
      expect([trial, i, owedEvidence(events, threads, "proj", Date.now()).includes("T1")]).toEqual([trial, i, expected]);
      if (t.verified) expect((await p.gate("Done.", model(false)))[0]).not.toBe("L1_STRUCTURE");
    }
  }
}, 60_000);

test("G1: 8 leads of one repo stopping at once each keep their own 1-shot breaker: every second stop on the same cursor passes", async () => {
  const b = box(), N = 8, ROUNDS = 4, env = { HOME: b.home, LOOMR_DECISION_PROVIDER: "jev-omni", JEV_OMNI_BASE_URL: "http://decide.test/v1" };
  for (let k = 0; k < N; k++) {
    await cli(b, ["guard", "on", "--session", "S" + k], "", { FEED_TERMINAL: "t" + k });
    await cli(b, ["post", "--repo", "proj", "--title", "T" + k, "--thread", "T" + k], "", { FEED_TERMINAL: "t" + k });
  }
  const script = join(b.home, "stop.mjs");
  writeFileSync(script, `import { stopGate } from ${JSON.stringify(join(import.meta.dir, "../cli/guard.js"))};
import { kvDrop } from ${JSON.stringify(join(import.meta.dir, "../cli/store.js"))};
const [feed, repo, k, rounds, env] = [process.argv[2], process.argv[3], process.argv[4], Number(process.argv[5]), JSON.parse(process.argv[6])];
const fetch = async () => Response.json({ answers: { waiting: { type: "noul", noul: 0.93, confidence: 0.9 } } });
const input = JSON.stringify({ session_id: "S" + k, cwd: repo, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Standing by for your explicit go-ahead." });
const pairs = [];
for (let r = 0; r < rounds; r++) {
  kvDrop(feed, "breaker", ["proj@t" + k]);
  const first = await stopGate(input, feed, { ...env, FEED_TERMINAL: "t" + k }, Date.now(), null, { fetch });
  const second = await stopGate(input, feed, { ...env, FEED_TERMINAL: "t" + k }, Date.now(), null, { fetch });
  pairs.push(first.layer + ">" + second.layer);
}
console.log(JSON.stringify(pairs));`);
  const procs = Array.from({ length: N }, (_, k) => Bun.spawn([process.execPath, script, b.feed, b.repo, String(k), String(ROUNDS), JSON.stringify(env)], { stdout: "pipe", stderr: "inherit" }));
  const outs = await Promise.all(procs.map(async (p) => { await p.exited; return JSON.parse(await new Response(p.stdout).text()); }));
  expect(outs).toEqual(Array(N).fill(Array(ROUNDS).fill("L2_SEMANTIC>CIRCUIT_BREAKER")));
  expect(kvKeys(b.feed, "breaker")).toEqual(Array.from({ length: N }, (_, k) => "proj@t" + k));
}, 60_000);

test("momentum S2: an open blocked card on the lead's repo lets it stop, however old, with no model call", async () => {
  const p = await momentum(), m = model(true);
  await p.verify("a".repeat(40));
  await p.cli("reply", "T1", "--role", "lead", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "--recommend", "A", "drop the table?");
  expect(await p.gate(SOFT_WAIT, m)).toEqual(["INBOX_PRESENT", true]);
  expect(await p.gate(SOFT_WAIT, m, Date.now() + 11 * 60 * 1000)).toEqual(["INBOX_PRESENT", true]);
  expect(m.calls.length).toBe(0);
  await p.cli("reply", "T1", "--kind", "decision", "--role", "human", "A");
  expect(await p.gate(SOFT_WAIT, m)).toEqual(["L2_SEMANTIC", false]);
});

test("momentum S3: talk with no recent state change by this lead passes at 0 ms with no model call", async () => {
  const m = model(true);
  const quiet = await momentum();
  expect(await quiet.gate(SOFT_WAIT, m, Date.now() + 11 * 60 * 1000)).toEqual(["PURE_CHAT", true]);
  const fresh = box();
  await cli(fresh, ["guard", "on", "--session", "S1"]);
  expect((await stopGate(stop(fresh, "The fold is a reduce over the log."), fresh.feed, {}, Date.now(), null, { fetch: m.fetch })).layer).toBe("PURE_CHAT");
  const other = box();
  await cli(other, ["guard", "on", "--session", "S1"]);
  await cli(other, ["post", "--repo", "proj", "--title", "T", "--thread", "T1"], "", { FEED_TERMINAL: "t2" });
  await cli(other, ["verify", "--repo", "proj", "--head", "a".repeat(40), "--", "true"], "", { FEED_TERMINAL: "t2" });
  await cli(other, ["reply", "T1", "--kind", "progress", "--role", "lead", "note"]);
  expect((await stopGate(stop(other, SOFT_WAIT), other.feed, {}, Date.now(), null, { fetch: m.fetch })).layer).toBe("PURE_CHAT");
  expect(m.calls.length).toBe(0);
});

test("momentum S4: waiting on live workers, as the model reads it, lets the lead stop", async () => {
  const p = await momentum(), m = model(false);
  await p.cli("dispatch", "T1", "--worker", "w", "--terminal", "w1", "--accept", "go");
  expect(await p.gate(WAIT_ON_WORKERS, m)).toEqual(["L2_CLEAR", true]);
  expect(m.calls.length).toBe(1);
  expect(kvKeys(p.b.feed, "breaker")).toEqual([]);
});

test("momentum S7: no decision model, a timeout, an error or a bad status fails open", async () => {
  const p = await momentum();
  await p.verify("a".repeat(40));
  expect(await p.gate(SOFT_WAIT, model(true), Date.now(), { env: { HOME: p.b.home } })).toEqual(["FAIL_OPEN", true]);
  expect(await p.gate(SOFT_WAIT, model("hang"), Date.now(), { timeoutMs: 30 })).toEqual(["FAIL_OPEN", true]);
  expect(await p.gate(SOFT_WAIT, model("error"))).toEqual(["FAIL_OPEN", true]);
  expect(await p.gate(SOFT_WAIT, model("500"))).toEqual(["FAIL_OPEN", true]);
  expect((await cli(p.b, ["guard", "stop"], stop(p.b, SOFT_WAIT))).code).toBe(0);
  expect(kvKeys(p.b.feed, "breaker")).toEqual([]);
});

const PASS_MS = process.env.LOOMR_BENCH === "1" ? 15 : 80;
test("compiled binary: the non-lead pass path lets the call through, its median under " + PASS_MS + "ms", async () => {
  const b = box();
  const bin = join(b.home, "loomr");
  const built = Bun.spawnSync(["bun", "build", "--compile", "--minify", "--bytecode", join(import.meta.dir, "../cli/main.js"), "--outfile", bin], { cwd: b.home });
  expect(built.exitCode).toBe(0);
  const input = Buffer.from(call(b, ...edits(b)[0]));
  const env = { HOME: b.home, FEED_FILE: b.feed, PATH: process.env.PATH };
  for (let i = 0; i < 3; i++) Bun.spawnSync([bin, "guard"], { stdin: input, env });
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
  expect(median).toBeLessThan(PASS_MS);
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
  expect(hcMedian).toBeLessThan(PASS_MS);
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

test("a store that cannot be read, such as one not migrated yet, never blocks a session: the tool guard needs no store, and stop and brief exit 1, not 2", async () => {
  const b = box(), legacy = join(dirname(b.feed), "feed-v2.jsonl"), [tool, input] = edits(b)[0];
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const tail of ["", "-wal", "-shm"]) rmSync(b.feed + tail, { force: true });
  writeFileSync(legacy, "{}\n");
  expect((await cli(b, ["guard"], call(b, "Bash", { command: "git status" }))).code).toBe(0);
  expect((await cli(b, ["guard"], call(b, tool, input))).err).toContain("loomr post");
  for (const [sub, text] of [["stop", stop(b, asks[0])], ["brief", start(b)]]) expect(await cli(b, ["guard", sub], text)).toEqual({ code: 1, out: "", err: expect.stringMatching(new RegExp("^guard " + sub + ": .* still holds feed-v2\\.jsonl and no loomr\\.db: stop loomr serve, then run loomr migrate$")) });
  expect(existsSync(b.feed)).toBe(false);
});

test("brief hook: non-lead, worker, subagent and junk input print nothing and exit 0", async () => {
  const b = box();
  expect(await cli(b, ["guard", "brief"], start(b))).toEqual({ code: 0, out: "", err: "" });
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
  expect(h.additionalContext).toContain("L0 brief · proj\n");
  expect(h.additionalContext).toContain("  P1 cursor:");
  expect(h.additionalContext).not.toContain("E1");
  expect(h.additionalContext).toContain("L1: loomr show <T> --since <cursor>");
  const all = JSON.parse((await cli(b, ["guard", "brief"], start(b, { cwd: b.home }))).out).hookSpecificOutput.additionalContext;
  expect(all).toContain("L0 brief · all repos\n");
  expect(all).toContain("E1");
});

test("brief hook on /clear: the terminal's old lead marker moves to the new session id", async () => {
  const b = box();
  const env = { HOME: b.home, FEED_FILE: b.feed, HC_TERMINAL_ID: "t237", CLAUDE_CODE_SESSION_ID: "OLD" };
  expect((await run(["guard", "on"], { env, stdin: () => "" })).out).toBe("lead OLD\n");
  const fresh = start(b, { session_id: "NEW", source: "clear" });
  const other = { HOME: b.home, FEED_FILE: b.feed, HC_TERMINAL_ID: "t999" };
  expect((await run(["guard", "brief"], { env: other, stdin: () => fresh })).out).toBe("");
  expect((await run(["guard", "brief"], { env: { ...other, HC_TERMINAL_ID: "t237" }, stdin: () => start(b, { session_id: "NEW" }) })).out).toBe("");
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
  await guard(["on"]);
  expect([isOrchestrator(b.feed, "OLD"), names()]).toEqual([true, { t237: "Nova" }]);
  await guard(["brief"], { CLAUDE_CODE_SESSION_ID: "" }, start(b, { session_id: "NEW", source: "clear" }));
  expect([isOrchestrator(b.feed, "NEW"), names()]).toEqual([true, { t237: "Nova" }]);
  expect((await guard(["off", "--session", "NEW"])).out).toBe("not lead NEW\n");
  expect([[...guardedTerminals(b.feed)], names()]).toEqual([[], { t237: "Nova" }]);
  nameTerminal(b.feed, "t237", "");
  expect([existsSync(markerOf(b.feed, "t237")), names()]).toEqual([false, {}]);
  writeFileSync(markerOf(b.feed, "t5"), "junk");
  nameTerminal(b.feed, "t5", "Odd");
  expect([isOrchestrator(b.feed, "t5"), names()]).toEqual([true, { t5: "Odd" }]);
});

const agy = (b, name, args, extra = {}) => JSON.stringify({ toolCall: { id: "c1", name, args }, conversationId: "A1", rootConversationId: "A1", cwd: b.repo, hookEventName: "PreToolUse", workspacePaths: [b.repo], ...extra });
const codex = (b, tool_name, command, extra = {}) => JSON.stringify({ session_id: "X1", turn_id: "u1", cwd: b.repo, hook_event_name: "PreToolUse", model: "m", permission_mode: "default", tool_name, tool_input: { command }, tool_use_id: "c1", ...extra });
const patch = (...lines) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
const agyEdits = (b) => [["edit_file", { Path: join(b.repo, "cli/a.js"), Target: "a", Replacement: "b" }], ["write_file", { Path: join(b.repo, "src/x.ts"), Content: "x" }], ...writes.map((CommandLine) => ["run_command", { CommandLine, WaitMsBeforeAsync: 500 }])];
const codexEdits = [
  ["apply_patch", patch("*** Update File: src/a.js", "@@", "-a", "+b")], ["apply_patch", patch("*** Add File: src/b.js", "+x")], ["apply_patch", patch("*** Delete File: src/a.js")],
  ["apply_patch", patch("*** Update File: notes.md", "*** Move to: src/c.js", "@@", "-a", "+b")], ["apply_patch", patch("*** Update File: notes.md", "@@", "-a", "+b", "*** Update File: src/a.js", "@@", "-a", "+b")],
  ["Bash", "apply_patch <<'EOF'\n" + patch("*** Add File: src/b.js", "+x") + "\nEOF"], ["Bash", "\"$HOME/.local/bin/loomr\" verify --thread T -- apply_patch '" + patch("*** Add File: src/b.js", "+x") + "'"], ...writes.map((c) => ["Bash", c]),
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
  expect((await check(agy(b, ...agyEdits(b)[0], { conversationId: "A2" }))).out).toContain("deny");
  for (const env of [{ HC_TERMINAL_ID: "t43" }, {}]) expect((await check(agy(b, ...agyEdits(b)[0]), env)).out).toBe("");
  const ok = [...duties, "hc send t1 rebase onto main"].map((CommandLine) => ["run_command", { CommandLine }]);
  for (const [n, a] of [...ok, ["write_file", { Path: join(b.repo, "PLAN.md") }], ["write_file", { Path: "/tmp/elsewhere/a.js" }], ["read_file", { Path: join(b.repo, "README.md") }], ["edit_file", {}], ["edit_file", undefined]]) expect([a, await check(agy(b, n, a))]).toEqual([a, { code: 0, out: "", err: "" }]);
  for (const junk of ["", "{", "null", "[]", "{}"]) expect(await check(junk)).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "off"], "", at);
  expect((await check(agy(b, ...agyEdits(b)[0]))).out).toBe("");
});

test("AGY: an armed lead's ask_question is denied and sent to the Loomr Inbox (a blocked card); nobody else is stopped", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" };
  const ask = agy(b, "ask_question", { questions: [{ question: "Ship A or B?", options: ["A", "B"] }] });
  const check = (input, env = at) => cli(b, ["guard", "check", "--agent", "agy"], input, env);
  expect(AGENT_HOOKS.agy.matcher.split("|")).toContain("ask_question");
  expect(await check(ask)).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "on"], "", at);
  const r = await check(ask), said = JSON.parse(r.out);
  expect([r.code, said.decision, said.reason]).toEqual([0, "deny", ASK_QUESTION_REASON]);
  for (const part of ["flockbook-modfeed", "loomr reply <T> --kind blocked --blocked-kind awaiting_approval", "--option", "--recommend", "loomr post"]) expect(ASK_QUESTION_REASON).toContain(part);
  expect(preToolUse(ask, b.feed, b.home, at, "agy")).toEqual({ reason: ASK_QUESTION_REASON, agy: true });
  expect((await check(ask, { HC_TERMINAL_ID: "t43" })).out).toBe("");
  expect(preToolUse(call(b, "ask_question", {}), b.feed, b.home, at)).toBeNull();
  await cli(b, ["guard", "off"], "", at);
  expect((await check(ask)).out).toBe("");
});

const OPEN = ["package.json", "web/package.json", "mods/loomr/mod.json", "tsconfig.json", "jsconfig.json", "biome.json", ".loomr/contract.json", "README.md", "run.log", "notes.txt"];
const SOURCE = ["cli/a.js", "src/x.ts", "app.py", "data.json", "ci.yml", "src/.loomr/a.js", ".loomr/../cli/a.js", ".loomrx/a.js", "my-package.json"];

test("AGY: an armed lead's read_file takes repo source only as a slice of at most 80 lines; docs, manifests and files outside a repo are open", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" };
  const read = (Path, range = {}, extra = {}, env = at) => cli(b, ["guard", "check", "--agent", "agy"], agy(b, "read_file", { Path, ...range }, extra), env);
  const pass = { code: 0, out: "", err: "" }, denied = { code: 0, out: JSON.stringify({ decision: "deny", reason: LEAD_READ_REASON }) + "\n", err: "" };
  expect(LEAD_READ_SLICE_MAX).toBe(80);
  for (const part of ["read-only subagent", "flash/haiku", "only the conclusion", "80 lines"]) expect(LEAD_READ_REASON).toContain(part);
  expect(AGENT_HOOKS.agy.matcher.split("|")).toContain("read_file");
  expect(await read(join(b.repo, "cli/a.js"))).toEqual(pass);
  await cli(b, ["guard", "on"], "", at);
  for (const f of SOURCE) for (const p of [b.repo + "/" + f, f, "~/proj/" + f]) expect([p, await read(p)]).toEqual([p, denied]);
  const big = [{ StartLine: 1, EndLine: 81 }, { StartLine: 100, EndLine: 5000 }, { StartLine: 1 }, { EndLine: 40 }, { StartLine: 0, EndLine: 40 }, { StartLine: -10, EndLine: 5 }, { StartLine: 50, EndLine: 49 }, { StartLine: 1.5, EndLine: 9.5 }, { StartLine: "1", EndLine: "40" }, { StartLine: 1, EndLine: null }];
  for (const r of big) expect([r, await read("cli/a.js", r)]).toEqual([r, denied]);
  for (const r of [{ StartLine: 1, EndLine: 80 }, { StartLine: 401, EndLine: 480 }, { StartLine: 7, EndLine: 7 }]) expect([r, await read("cli/a.js", r)]).toEqual([r, pass]);
  for (const f of OPEN) expect([f, await read(join(b.repo, f))]).toEqual([f, pass]);
  for (const p of ["/tmp/elsewhere/a.js", join(b.home, "scratch/tool.py"), join(b.home, ".claude/hooks/x.sh"), "", undefined]) expect([p, await read(p)]).toEqual([p, pass]);
  expect(await read("cli/a.js", {}, {}, { HC_TERMINAL_ID: "t43" })).toEqual(pass);
});

test("AGY: a lead's subagent reads repo source in full and still cannot write it", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" }, sub = { conversationId: "A2", rootConversationId: "A1" };
  const check = (name, args, extra) => preToolUse(agy(b, name, args, extra), b.feed, b.home, at, "agy");
  const file = { Path: join(b.repo, "cli/a.js") };
  await cli(b, ["guard", "on"], "", at);
  await cli(b, ["guard", "on", "--session", "A1"]);
  expect(check("read_file", file, sub)).toBeNull();
  for (const [n, a] of agyEdits(b)) expect(check(n, a, sub)?.reason).toContain("loomr post");
  for (const ids of [{}, { conversationId: undefined }, { rootConversationId: undefined }]) expect([ids, check("read_file", file, ids)]).toEqual([ids, { reason: LEAD_READ_REASON, agy: true }]);
});

test("Claude: an armed lead's Read takes repo source only with limit at most 80; docs, manifests, subagents and other sessions are open", async () => {
  const b = box();
  const read = (file_path, ti = {}, extra = {}) => cli(b, ["guard"], call(b, "Read", { file_path, ...ti }, extra));
  const pass = { code: 0, out: "", err: "" }, denied = { code: 2, out: "", err: LEAD_READ_REASON };
  for (const t of ["Read", "Grep", "Glob"]) expect(HOOK_MATCHER.split("|")).toContain(t);
  expect(await read("cli/a.js")).toEqual(pass);
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const f of SOURCE) for (const p of [b.repo + "/" + f, f]) expect([p, await read(p)]).toEqual([p, denied]);
  for (const ti of [{ limit: 100 }, { limit: 81 }, { limit: 0 }, { limit: -5 }, { limit: 2.5 }, { limit: "50" }, { limit: null }, { offset: 10 }]) expect([ti, await read("cli/a.js", ti)]).toEqual([ti, denied]);
  for (const ti of [{ limit: 50 }, { limit: 80 }, { offset: 4000, limit: 80 }, { limit: 1 }]) expect([ti, await read("cli/a.js", ti)]).toEqual([ti, pass]);
  for (const f of OPEN) expect([f, await read(join(b.repo, f))]).toEqual([f, pass]);
  for (const p of ["/tmp/elsewhere/a.js", join(b.home, "scratch/tool.py"), undefined]) expect([p, await read(p)]).toEqual([p, pass]);
  for (const extra of [{ agent_id: "agent-1", agent_type: "Explore" }, { session_id: "S2" }]) expect([extra, await read("cli/a.js", {}, extra)]).toEqual([extra, pass]);
  for (const command of ["cat cli/a.js", "sed -n 1,400p cli/a.js", "rg foo cli", "git diff main"]) expect([command, hook(call(b, "Bash", { command }), b.feed, b.home)]).toEqual([command, null]);
});

test("Claude: an armed lead's Grep and Glob are refused with no path, in a repo or above the lead's own; a path outside every repo and subagents pass", async () => {
  const b = box(), outside = join(b.home, "scratch");
  const search = (tool, ti, extra) => hook(call(b, tool, { pattern: "foo", ...ti }, extra), b.feed, b.home);
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const tool of ["Grep", "Glob"]) {
    for (const path of [undefined, "", ".", "..", "cli", "README.md", b.repo, join(b.repo, "cli"), "~/proj", "~", b.home, "/", join(outside, "../proj")]) {
      expect([tool, path, search(tool, { path })]).toEqual([tool, path, LEAD_READ_REASON]);
      expect([tool, path, search(tool, { path }, { agent_id: "agent-1" })]).toEqual([tool, path, null]);
      expect([tool, path, search(tool, { path }, { session_id: "S2" })]).toEqual([tool, path, null]);
    }
    for (const path of [outside, "~/scratch", "/tmp/elsewhere", join(b.home, ".claude/skills")]) expect([tool, path, search(tool, { path })]).toEqual([tool, path, null]);
  }
  for (const pattern of [b.repo + "/**/*.js", "../proj/cli/*.js"]) expect([pattern, search("Glob", { path: outside, pattern })]).toEqual([pattern, LEAD_READ_REASON]);
  expect(search("Glob", { path: outside, pattern: "**/*.js" })).toBeNull();
  expect(search("Grep", { path: outside, pattern: b.repo + "/x" })).toBeNull();
  expect((await cli(b, ["guard"], call(b, "Grep", { pattern: "foo" }))).code).toBe(2);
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
  for (const [n, c] of [...duties.map((d) => ["Bash", d]), ["Bash", "hc send t1 rebase onto main"], ["apply_patch", patch("*** Update File: PLAN.md", "@@", "+*** Add File: src/b.js")], ["Bash", "loomr post --body - <<'EOF'\n" + patch("*** Add File: src/b.js", "+x") + "\nEOF"], ["apply_patch", undefined]])
    expect([c, (await check(codex(b, n, c))).code]).toEqual([c, 0]);
});

test("Codex's shared background server: its env names another terminal, so only the session's own id arms the hook there", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" }, input = codex(b, ...codexEdits[0]);
  await cli(b, ["guard", "on"], "", at);
  expect(preToolUse(input, b.feed, b.home, at, "codex", () => false)?.agy).toBe(false);
  expect(preToolUse(input, b.feed, b.home, at, "codex", () => true)).toBeNull();
  const fake = join(b.home, "codex" + EXE), env = { ...at, PATH: process.env.PATH, HOME: b.home, FEED_FILE: b.feed };
  fakeExe(fake, '#!/bin/sh\nsh -c \'"$0" "$@"; exit $?\' "$BUN" "$FEED" guard --agent codex\nexit $?\n', { argv: [process.execPath, join(import.meta.dir, "../cli/main.js"), "guard", "--agent", "codex"], env: null });
  const under = (...args) => Bun.spawnSync([fake, ...args], { stdin: Buffer.from(input), env: { ...env, BUN: process.execPath, FEED: join(import.meta.dir, "../cli/main.js") } }).exitCode;
  expect(under("app-server", "--listen", "unix://")).toBe(0);
  expect(under("--no-daemon", "-c", "x=1", "read /bin/codex app-server")).toBe(2);
  await cli(b, ["guard", "on", "--session", "X1"]);
  expect(under("app-server", "--listen", "unix://")).toBe(2);
});

const agySteps = (said) => [
  { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>\nship the plan\n</USER_REQUEST>" },
  { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Checking the plan.", tool_calls: [{ name: "run_command", args: { CommandLine: "loomr auto status" } }] },
  { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", content: "Created At: 2026-12-18T07:00:00Z\nOutput: ok" },
  { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: said },
];
const jsonl = (path, lines) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n"); return path; };
const agyStop = (b, said, extra = {}) => JSON.stringify({ conversationId: "A1", rootConversationId: "A1", cwd: b.repo, workspacePaths: [b.repo], hookEventName: "Stop", executionNum: 0,
  terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false, transcriptPath: jsonl(join(b.home, "agy-logs", "transcript.jsonl"), agySteps(said)), ...extra });
const goOn = (reason) => ({ code: 0, out: JSON.stringify({ decision: "continue", reason }) + "\n", err: "" });
const STOPS = [["guard", "stop", "--agent", "agy"], ["guard", "stop"]];

test("lastAssistantText: AGY's last PLANNER_RESPONSE or the last role=assistant line, from the file's tail; \"\" when there is none", () => {
  const b = box(), at = (name, lines) => lastAssistantText(jsonl(join(b.home, "t", name), lines));
  expect(at("agy.jsonl", agySteps("Should I continue to step C?"))).toBe("Should I continue to step C?");
  expect(at("role.jsonl", [{ role: "user", content: "go" }, { role: "assistant", content: "First." }, { role: "tool", content: "x" }, { role: "assistant", content: [{ type: "text", text: "A or B?" }, { type: "tool_use", name: "x" }, "\u7b49\u4f60\u62cd\u677f"] }])).toBe("A or B?\n\u7b49\u4f60\u62cd\u677f");
  expect(at("message.jsonl", [{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Your call." }] } }, "not json", ""])).toBe("Your call.");
  expect(at("user-last.jsonl", [...agySteps("Should I continue?"), { source: "USER_EXPLICIT", type: "USER_INPUT", content: "yes" }])).toBe("");
  expect(at("tools-only.jsonl", [{ source: "MODEL", type: "PLANNER_RESPONSE", content: "Should I continue?" }, { source: "MODEL", type: "PLANNER_RESPONSE", tool_calls: [{ name: "x" }] }])).toBe("");
  expect(at("empty.jsonl", [])).toBe("");
  for (const missing of [join(b.home, "nope.jsonl"), b.home, ""]) expect(lastAssistantText(missing)).toBe("");
  const big = { source: "MODEL", type: "PLANNER_RESPONSE", content: "Should I continue? " + "x".repeat(TRANSCRIPT_TAIL) };
  expect(at("big-first.jsonl", [big, { source: "MODEL", type: "GENERIC", content: "ok" }, { source: "MODEL", type: "PLANNER_RESPONSE", content: "Done." }])).toBe("Done.");
  expect(at("big-last.jsonl", [{ source: "MODEL", type: "PLANNER_RESPONSE", content: "Done." }, big])).toBe("");
});

test("AGY stop: an armed lead that asks in chat with no Inbox card is sent on by {decision: continue} on stdout, exit 0; reports stop", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" };
  for (const args of STOPS) expect(await cli(b, args, agyStop(b, asks[0]), at)).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "on"], "", at);
  for (const args of STOPS) for (const m of asks) expect([m, await cli(b, args, agyStop(b, m), at)]).toEqual([m, goOn(STOP_REASON)]);
  for (const m of reports) expect([m, await cli(b, STOPS[0], agyStop(b, m), at)]).toEqual([m, { code: 0, out: "", err: "" }]);
  expect(await cli(b, ["guard", "stop"], stop(b, asks[0]), at)).toEqual({ code: 2, out: "", err: STOP_REASON });
  const c = box();
  await cli(c, ["guard", "on", "--session", "R1"]);
  expect(await cli(c, STOPS[0], agyStop(c, asks[0], { conversationId: "A9", rootConversationId: "R1" }))).toEqual(goOn(STOP_REASON));
  expect(await cli(c, STOPS[0], agyStop(c, asks[0], { conversationId: "R1", rootConversationId: "R0" }))).toEqual(goOn(STOP_REASON));
  expect((await cli(c, STOPS[0], agyStop(c, asks[0], { conversationId: "A9", rootConversationId: "A8" }))).out).toBe("");
  expect(await cli(b, STOPS[0], agyStop(b, asks[0]), { REX_BLOCK: "t42" })).toEqual(goOn(STOP_REASON));
});

test("AGY stop: asking to go on mid-plan while an E > 0 goal moves is sent on with the pipeline reason; at E = 0 it may stop", async () => {
  const p = await pipeline(), at = { HC_TERMINAL_ID: "t42" };
  await cli(p.b, ["guard", "on"], "", at);
  for (const m of continues) expect([m, await cli(p.b, STOPS[0], agyStop(p.b, m), at)]).toEqual([m, goOn(PIPELINE_REASON)]);
  for (const m of summaries) expect([m, (await cli(p.b, STOPS[0], agyStop(p.b, m), at)).out]).toEqual([m, ""]);
  await p.verify("A", "a".repeat(40)); await p.verify("B", "b".repeat(40));
  for (const m of continues) expect([m, (await cli(p.b, STOPS[0], agyStop(p.b, m), at)).out]).toEqual([m, ""]);
  expect(await cli(p.b, STOPS[0], agyStop(p.b, asks[0]), at)).toEqual(goOn(STOP_REASON));
});

test("AGY stop: continuationActive, a stop it did not choose, another lead, a fresh Inbox card, no transcript or junk all let it stop", async () => {
  const p = await pipeline(), at = { HC_TERMINAL_ID: "t42" }, none = { code: 0, out: "", err: "" };
  await cli(p.b, ["guard", "on"], "", at);
  const said = (msg, extra = {}, env = at) => cli(p.b, STOPS[0], agyStop(p.b, msg, extra), env);
  for (const msg of [asks[0], continues[0]]) {
    expect(await said(msg, { continuationActive: true, executionNum: 1 })).toEqual(none);
    for (const terminationReason of ["USER_CANCELED", "ERROR", "MAX_INVOCATIONS", "MAX_FORCED_INVOCATIONS", "MAX_TOKEN_BUDGET_EXCEEDED", "TERMINAL_STEP_TYPE"]) expect([terminationReason, await said(msg, { terminationReason })]).toEqual([terminationReason, none]);
    for (const env of [{ HC_TERMINAL_ID: "t43" }, {}]) expect(await said(msg, {}, env)).toEqual(none);
    expect(await said(msg, { transcriptPath: join(p.b.home, "missing.jsonl") })).toEqual(none);
    expect(await said(msg, { transcriptPath: undefined })).toEqual(none);
  }
  expect(await said(asks[0], { terminationReason: undefined })).toEqual(goOn(STOP_REASON));
  for (const junk of ["", "{", "null", "[]", "{}", '{"continuationActive":false}']) expect(await cli(p.b, STOPS[0], junk, at)).toEqual(none);
  await p.cli("reply", "A", "--role", "lead", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "drop the table?");
  for (const msg of [asks[0], continues[0]]) expect(await said(msg)).toEqual(none);
});

test("guard install/uninstall: AGY's and Codex's hooks come and go, the user's own stay byte for byte, positions too", async () => {
  const b = box(), j = (x) => JSON.stringify(x, null, 2) + "\n", bin = hookBin(b);
  const ag = join(b.home, ".gemini/config/hooks.json"), cx = join(b.home, ".codex/hooks.json"), real = join(b.home, "dotfiles-hooks.json");
  mkdirSync(join(b.home, ".gemini/config"), { recursive: true });
  mkdirSync(join(b.home, ".codex"));
  const mine = (c) => ({ hooks: [{ type: "command", command: c }] });
  const agUser = j({ "user-hook": { enabled: false, PreToolUse: [{ matcher: "*", ...mine("user-agy") }], Stop: [{ type: "command", command: "user-agy-stop" }] } }), cxUser = j({ hooks: { PreToolUse: [{ matcher: "Bash", ...mine("user-codex") }], Stop: [mine("user-stop")] } }).trimEnd();
  writeFileSync(ag, agUser);
  writeFileSync(real, cxUser, { mode: 0o600 });
  const linked = link(real, cx);
  const first = await cli(b, ["guard", "install"]);
  expect(first.out).toContain("installed PreToolUse+Stop loomr guard in " + ag + "\n");
  expect(first.out).toContain("installed PreToolUse loomr guard in " + cx + "\n");
  expect(first.out).toContain("only after you trust it");
  const entry = (a) => ({ matcher: AGENT_HOOKS[a].matcher, hooks: [{ type: "command", command: bin + " guard --agent " + a, timeout: 5 }] });
  const agyStopHook = { type: "command", command: bin + " guard stop --agent agy", timeout: 5 };
  expect(JSON.parse(readFileSync(ag, "utf8"))).toEqual({ ...JSON.parse(agUser), "loomr-guard": { PreToolUse: [entry("agy")], Stop: [agyStopHook] } });
  expect(JSON.parse(readFileSync(cx, "utf8")).hooks).toEqual({ PreToolUse: [{ matcher: "Bash", ...mine("user-codex") }, entry("codex")], Stop: [mine("user-stop")] });
  expect([lstatSync(cx).isSymbolicLink(), WIN || (statSync(real).mode & 0o777) === 0o600]).toEqual([linked, true]);
  const texts = () => [ag, cx].map((p) => readFileSync(p, "utf8")), installed = texts();
  const again = await cli(b, ["guard", "install"]);
  expect(again.out).not.toMatch(/installed|trust/);
  expect(texts()).toEqual(installed);
  const old = join(b.home, "old.json"), after = { matcher: "x", ...mine("later") };
  writeFileSync(old, j({ hooks: { PreToolUse: [{ matcher: "Bash", ...mine("/old/loomr guard --agent codex") }, after] } }));
  expect(installAgent(old, bin, "codex")).toBe(true);
  expect(JSON.parse(readFileSync(old, "utf8")).hooks.PreToolUse).toEqual([entry("codex"), after]);
  const oldAgy = join(b.home, "old-agy.json"), userStop = { type: "command", command: "user-stop-in-ours" };
  writeFileSync(oldAgy, j({ "loomr-guard": { PreToolUse: [entry("agy")], Stop: [{ type: "command", command: "/old/loomr guard stop --agent agy" }, userStop] } }));
  expect(installAgent(oldAgy, bin, "agy")).toBe(true);
  expect(JSON.parse(readFileSync(oldAgy, "utf8"))["loomr-guard"].Stop).toEqual([agyStopHook, userStop]);
  expect(uninstall(oldAgy, { key: "loomr-guard", drop: true })).toEqual(["PreToolUse: " + bin + " guard --agent agy", "Stop: " + bin + " guard stop --agent agy"]);
  expect(JSON.parse(readFileSync(oldAgy, "utf8"))).toEqual({ "loomr-guard": { Stop: [userStop] } });
  const dry = await cli(b, ["guard", "uninstall", "--dry-run"]);
  for (const a of ["agy", "codex"]) expect(dry.out).toContain("would  unhook PreToolUse: " + bin + " guard --agent " + a);
  expect(dry.out).toContain("would  unhook Stop: " + bin + " guard stop --agent agy in " + ag);
  expect(dry.out).not.toContain("user-agy-stop");
  expect(texts()).toEqual(installed);
  expect((await cli(b, ["guard", "uninstall"])).code).toBe(0);
  expect(texts()).toEqual([agUser, cxUser]);
  expect(lstatSync(cx).isSymbolicLink()).toBe(linked);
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

const pi = (b, tool_name, tool_input, extra = {}) => JSON.stringify({ session_id: "P1", cwd: b.repo, tool_name, tool_input, ...extra });
const piEdits = (b) => [["edit", { path: "cli/a.js", edits: [{ oldText: "a", newText: "b" }] }], ["edit", { path: "@" + join(b.repo, "cli/a.js"), edits: [] }], ["write", { path: join(b.repo, "src/x.ts"), content: "x" }], ...writes.map((command) => ["bash", { command }])];

test("Pi: an armed lead's edit, write and bash writes to repo code exit 2; reads, duties and files outside a repo pass, and so does everybody else", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" };
  const check = (input, env = at, args = ["guard", "--agent", "pi"]) => cli(b, args, input, env);
  for (const [n, ti] of piEdits(b)) expect(await check(pi(b, n, ti))).toEqual({ code: 0, out: "", err: "" });
  await cli(b, ["guard", "on"], "", at);
  for (const [n, ti] of piEdits(b)) for (const c of CHECKS) {
    const r = await check(pi(b, n, ti, { cwd: ti.path?.startsWith("@") ? b.home : b.repo }), at, c.at(-1) === "--agent" ? [...c, "pi"] : c);
    expect([n, ti, r.code, r.out]).toEqual([n, ti, 2, ""]);
    expect(r.err).toContain("loomr post");
  }
  const ok = [...duties.map((command) => ["bash", { command }]), ["read", { path: "cli/a.js" }], ["write", { path: "PLAN.md" }], ["write", { path: "/tmp/elsewhere/a.js" }], ["write", { path: "~/scratch/tool.py" }], ["edit", {}]];
  for (const [n, ti] of ok) expect([ti, await check(pi(b, n, ti))]).toEqual([ti, { code: 0, out: "", err: "" }]);
  for (const env of [{ HC_TERMINAL_ID: "t43" }, {}]) expect((await check(pi(b, ...piEdits(b)[0]), env)).code).toBe(0);
  await cli(b, ["guard", "on", "--session", "P1"]);
  expect((await check(pi(b, ...piEdits(b)[0]), {})).code).toBe(2);
});

test("Pi: inside an hc terminal a bare hc send is refused for workers too, with no lead anywhere; envelopes and --from pass", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t7" };
  const send = (command, env = at) => cli(b, ["guard", "--agent", "pi"], pi(b, "bash", { command }), env);
  const all = async () => {
    for (const c of bareSends) expect([c, await send(c)]).toEqual([c, { code: 2, out: "", err: 'blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."' }]);
    for (const c of envelopedSends) expect([c, (await send(c)).code]).toEqual([c, 0]);
    expect((await send(bareSends[0], {})).code).toBe(0);
  };
  expect(existsSync(join(b.home, "state/orchestrators"))).toBe(false);
  await all();
  await cli(b, ["guard", "on"], "", at);
  await all();
});

test("guard install/uninstall: Pi's extension comes and goes alone, --dry-run writes nothing, no Pi means no folder, a foreign file stays", async () => {
  const b = box(), dir = join(b.home, ".pi/agent"), ours = join(dir, "extensions/loomr-guard.ts"), theirs = join(dir, "extensions/herdr-agent-state.ts");
  for (const sub of ["install", "uninstall"]) expect((await cli(b, ["guard", sub])).out).not.toContain(".pi");
  expect(existsSync(join(b.home, ".pi"))).toBe(false);
  mkdirSync(dir, { recursive: true });
  expect((await cli(b, ["guard", "install", "--dry-run"])).out).toContain("would  install Pi extension loomr guard in " + ours + "\n");
  expect(existsSync(join(dir, "extensions"))).toBe(false);
  mkdirSync(join(dir, "extensions"));
  writeFileSync(theirs, "// theirs\n");
  expect((await cli(b, ["guard", "install"])).out).toContain("installed Pi extension loomr guard in " + ours + "\n");
  const text = readFileSync(ours, "utf8");
  const piBin = '(process.env.HOME || homedir()) + "/.local/bin/loomr' + EXE + '"';
  expect(text).toContain(piBin);
  expect(text).not.toContain(b.home);
  expect((await cli(b, ["guard", "install"])).out).toContain("ok     Pi extension loomr guard in " + ours + "\n");
  expect(installPi(ours, "/new/loomr")).toBe(true);
  expect(readFileSync(ours, "utf8")).toBe(text.replace(piBin, '"/new/loomr"'));
  expect((await cli(b, ["guard", "uninstall", "--dry-run"])).out).toContain("would  remove " + ours + "\n");
  expect(existsSync(ours)).toBe(true);
  expect((await cli(b, ["guard", "uninstall"])).out).toContain("remove " + ours + "\n");
  expect([existsSync(ours), readFileSync(theirs, "utf8")]).toEqual([false, "// theirs\n"]);
  expect((await cli(b, ["guard", "uninstall"])).out).toContain("ok     no loomr guard extension at " + ours + "\n");
  writeFileSync(ours, "// my own\n");
  const r = await cli(b, ["guard", "install"]);
  expect([r.code, r.err.includes("refuse: " + ours + " is not loomr's, left untouched")]).toEqual([1, true]);
  expect((await cli(b, ["guard", "uninstall"])).code).toBe(0);
  expect(readFileSync(ours, "utf8")).toBe("// my own\n");
  mkdirSync(join(b.home, "pi2"));
  await cli(b, ["guard", "install"], "", { PI_CODING_AGENT_DIR: "~/pi2" });
  expect(existsSync(join(b.home, "pi2/extensions/loomr-guard.ts"))).toBe(true);
});

test("guard install writes $HOME, not the home path: an old absolute entry is rewritten in place, uninstall removes both forms, a bin outside home stays absolute", async () => {
  expect([homeBin("/h/.local/bin/loomr", "/h"), homeBin("/hx/loomr", "/h"), homeBin("/o/loomr", "/h"), homeBin("/.local/bin/loomr", "")]).toEqual(["$HOME/.local/bin/loomr", "/hx/loomr", "/o/loomr", "/.local/bin/loomr"]);
  expect(piExtension("/o/loomr")).toContain('const LOOMR = "/o/loomr";');
  const b = box(), abs = b.home.replaceAll("\\", "/") + "/.local/bin/loomr", rel = hookBin(b);
  const cc = join(b.home, ".claude/settings.json"), ag = join(b.home, ".gemini/config/hooks.json"), cx = join(b.home, ".codex/hooks.json"), pi = join(b.home, ".pi/agent/extensions/loomr-guard.ts");
  for (const d of [".gemini/config", ".codex", ".pi/agent/extensions"]) mkdirSync(join(b.home, d), { recursive: true });
  const old = () => { install(cc, abs); installAgent(ag, abs, "agy"); installAgent(cx, abs, "codex"); installPi(pi, abs); };
  const texts = () => [cc, ag, cx, pi].map((p) => readFileSync(p, "utf8"));
  old();
  const before = texts();
  for (const t of before) expect(t).toContain(abs);
  await cli(b, ["guard", "install"]);
  const after = texts();
  for (const i of [0, 1, 2]) expect(after[i]).toBe(before[i].replaceAll(abs, rel));
  expect(after[3]).toBe(before[3].replace(JSON.stringify(abs), '(process.env.HOME || homedir()) + "/.local/bin/loomr' + EXE + '"'));
  for (const t of WIN ? after.slice(3) : after) expect(t).not.toContain(abs.slice(0, -"/.local/bin/loomr".length));
  expect((await cli(b, ["guard", "install"])).out).not.toMatch(/installed/);
  await cli(b, ["guard", "uninstall"]);
  expect([JSON.parse(readFileSync(cc, "utf8")), existsSync(ag), existsSync(cx), existsSync(pi)]).toEqual([{}, false, false, false]);
  old();
  await cli(b, ["guard", "uninstall"]);
  expect([JSON.parse(readFileSync(cc, "utf8")), existsSync(ag), existsSync(cx), existsSync(pi)]).toEqual([{}, false, false, false]);
});

test("guard install --dry-run writes no Claude, AGY or Codex file either", async () => {
  const b = box();
  for (const d of [".gemini/config", ".codex"]) mkdirSync(join(b.home, d), { recursive: true });
  const r = await cli(b, ["guard", "install", "--dry-run"]);
  expect(r.out.match(/^would  install /gm)).toHaveLength(3);
  for (const p of [".claude/settings.json", ".gemini/config/hooks.json", ".codex/hooks.json"]) expect([p, existsSync(join(b.home, p))]).toEqual([p, false]);
});

async function piHost(b, terminal) {
  mkdirSync(join(b.home, ".pi/agent"), { recursive: true });
  mkdirSync(join(b.home, ".local/bin"), { recursive: true });
  const bin = join(b.home, ".local/bin/loomr" + EXE), child = { PATH: process.env.PATH, HOME: b.home, FEED_FILE: b.feed, FEED_LIVE: "", ...(WIN ? { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP } : {}), ...(terminal ? { HC_TERMINAL_ID: terminal } : {}) };
  fakeExe(bin, '#!/bin/sh\nexec env -i PATH="$PATH" HOME="' + b.home + '" FEED_FILE="' + b.feed + '" FEED_LIVE="" ' + (terminal ? "HC_TERMINAL_ID=" + terminal : "") + ' "' + process.execPath + '" "' + join(import.meta.dir, "../cli/main.js") + '" "$@"\n', { argv: [process.execPath, join(import.meta.dir, "../cli/main.js")], env: child });
  await cli(b, ["guard", "install"]);
  const on = {}, ctx = { cwd: b.repo, sessionManager: { getSessionId: () => "P1" } };
  const home = process.env.HOME;
  process.env.HOME = b.home;
  const ext = await import(join(b.home, ".pi/agent/extensions/loomr-guard.ts")).finally(() => { process.env.HOME = home; });
  ext.default({ on: (name, fn) => { on[name] = fn; } });
  const settle = (text, extra = {}) => on.agent_before_settle({ entries: [{ type: "custom", customType: "x" }], continue: false, outcome: "completed", context: { contextMessages: [{ role: "assistant", content: [{ type: "text", text: "older" }] }, { role: "assistant", content: [{ type: "thinking", thinking: "t" }, { type: "text", text }] }, { role: "user", content: "u" }] }, ...extra }, ctx);
  return { bin, tool: (toolName, input) => on.tool_call({ toolName, input }, ctx), settle, start: (reason) => on.session_start({ reason }, ctx), compact: () => on.session_compact({}, ctx), run: () => on.before_agent_start({ systemPrompt: "BASE" }, ctx) };
}

test("Pi extension: a lead's repo edits and any bare hc send are blocked with the reason; a missing loomr blocks nothing", async () => {
  const b = box(), h = await piHost(b, "t42"), bash = (command) => h.tool("bash", { command });
  expect(await bash(bareSends[0])).toEqual({ block: true, reason: expect.stringContaining("must start with <hc> or <loomr>") });
  expect(await h.tool("edit", { path: "cli/a.js" })).toBeUndefined();
  await cli(b, ["guard", "on"], "", { HC_TERMINAL_ID: "t42" });
  for (const r of [await h.tool("edit", { path: "cli/a.js" }), await h.tool("write", { path: "cli/a.js" }), await bash(writes[0])]) expect(r).toEqual({ block: true, reason: expect.stringContaining("loomr post") });
  for (const r of [await h.tool("read", { path: "cli/a.js" }), await bash("git status"), await h.tool("write", { path: "PLAN.md" })]) expect(r).toBeUndefined();
  if (WIN) renameSync(h.bin, h.bin + ".gone"); else writeFileSync(h.bin, "#!/no/such/interpreter\n");
  expect(await h.tool("edit", { path: "cli/a.js" })).toBeUndefined();
  process.env.LOOMR_LEAD_GUARD = "1";
  try { expect(await h.tool("edit", { path: "cli/a.js" })).toEqual({ block: true, reason: expect.stringContaining("did not answer") }); } finally { delete process.env.LOOMR_LEAD_GUARD; }
}, 30000);

test("Pi extension: a lead that asks in chat goes on once with the Stop reason, then settles; a new prompt starts over", async () => {
  const b = box(), h = await piHost(b, null), ask = asks[0];
  expect(await h.settle(ask)).toBeUndefined();
  await cli(b, ["guard", "on", "--session", "P1"]);
  const on = { entries: [{ type: "custom", customType: "x" }, { type: "custom_message", customType: "loomr-stop-guard", content: expect.stringContaining("--kind blocked"), display: false }], continue: true };
  expect(await h.settle(reports[0])).toBeUndefined();
  expect(await h.settle(ask, { outcome: "error" })).toBeUndefined();
  expect(await h.settle(ask, { continue: true })).toBeUndefined();
  expect(await h.settle(ask)).toEqual(on);
  expect(await h.settle(ask)).toBeUndefined();
  expect(await h.settle(ask)).toEqual(on);
  await h.run();
  expect(await h.settle(ask)).toEqual(on);
}, 30000);

test("Pi extension: after a compaction or /new the lead's runs carry a fresh L0 brief; a startup and a worker get none", async () => {
  const b = box(), h = await piHost(b, null);
  h.compact();
  expect(await h.run()).toBeUndefined();
  await cli(b, ["guard", "on", "--session", "P1"]);
  await cli(b, ["post", "--repo", "proj", "--title", "Mine", "--thread", "P1"]);
  h.start("startup");
  expect(await h.run()).toBeUndefined();
  h.compact();
  const first = await h.run();
  expect(first.systemPrompt).toStartWith("BASE\n\nloomr L0 brief");
  expect(first.systemPrompt).toContain("  P1 cursor:");
  await cli(b, ["post", "--repo", "proj", "--title", "More", "--thread", "P2"]);
  expect(await h.run()).toEqual(first);
  h.start("new");
  expect((await h.run()).systemPrompt).toContain("  P2 cursor:");
}, 30000);

const HOME = "/Users/u", BRAIN = HOME + "/.gemini/antigravity-cli/brain/id1";

test("brainBulkCopy: tree copies and node_modules/.git into brain/ trip, in every spelling of the path", () => {
  const trips = [
    "cp -r proto ~/.gemini/antigravity-cli/brain/id1/3191-s1/proto", `cp -a dir ${BRAIN}/x`, "ditto src $HOME/.gemini/antigravity-cli/brain/id1/dst",
    `cp -r proto "${"${HOME}"}/.gemini/antigravity-cli/brain/id1/p"`, `cp --recursive a ${BRAIN}`, `cp -L a ${BRAIN}/a`, `rsync -a src ${BRAIN}/dst`,
    `rsync -av --exclude=.git src/ ${BRAIN}/dst/`, `ln -s /repo/node_modules ${BRAIN}/nm`, `mv repo/.git ${BRAIN}/g`, `mv "$REPO/node_modules" ${BRAIN}/`,
    `cp -r -t ${BRAIN} a b`, `cd ${BRAIN} && cp -r /repo/proto .`, `FOO=1 sudo env command exec /bin/cp -R a ${BRAIN}/a`, `ls; rsync -r a ${BRAIN}/$SUB`,
  ];
  for (const c of trips) expect([c, brainBulkCopy(c, { cwd: "/repo", home: HOME })]).toEqual([c, true]);
  for (const c of ["cp -R ./a ./b", "cp -r /repo/x sub", "ln -s /repo/node_modules"]) expect([c, brainBulkCopy(c, { cwd: BRAIN, home: HOME })]).toEqual([c, true]);
});

test("brainBulkCopy: single files, excluding rsync, copies elsewhere and prose pass", () => {
  const passes = [
    `cp report.md ${BRAIN}/scratch/report.md`, `cp img.png ${BRAIN}/a.png`, `rsync -a --exclude=node_modules --exclude=.git src/ ${BRAIN}/dst/`,
    `rsync -a --exclude node_modules --exclude .git src/ ${BRAIN}/dst/`, "cp -r proto /tmp/proto", `cp -r ${BRAIN}/out /tmp/out`,
    `cp -r proto ${HOME}/.gemini/antigravity-cli/brainy`, `echo "cp -r a ${BRAIN}"`, `cd ${BRAIN} && cd /tmp && cp -r a b`,
  ];
  for (const c of passes) expect([c, brainBulkCopy(c, { cwd: "/repo", home: HOME })]).toEqual([c, false]);
  expect(brainBulkCopy("cp -r a $OUT", { cwd: BRAIN, home: HOME })).toBe(false);
});

test("preToolUse refuses a bulk copy into brain/ to every agent, armed or not", async () => {
  const b = box(), command = "cp -r proto ~/.gemini/antigravity-cli/brain/id1/proto", deny = (agy) => ({ reason: BRAIN_WATCH_REASON, agy });
  const agyCall = JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: command } }, conversationId: "c1" });
  expect(preToolUse(agyCall, b.feed, b.home, {}, "agy")).toEqual(deny(true));
  expect(preToolUse(call(b, "Bash", { command }, { agent_id: "sub1" }), b.feed, b.home)).toEqual(deny(false));
  expect(preToolUse(call(b, "Bash", { command }), b.feed, b.home, {}, "codex")).toEqual(deny(false));
  expect(preToolUse(call(b, "bash", { command }), b.feed, b.home)).toEqual(deny(false));
  const inBrain = JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: "cp -r /repo/x .", Cwd: join(b.home, ".gemini/antigravity-cli/brain/id1") } } });
  expect(preToolUse(inBrain, b.feed, b.home, {}, "agy")).toEqual(deny(true));
  await cli(b, ["guard", "on", "--session", "another-lead"]);
  const r = await cli(b, ["guard"], call(b, "Bash", { command }));
  expect([r.code, r.err]).toEqual([2, BRAIN_WATCH_REASON]);
});

const observeOks = ["loomr observe ok T1 --head abc1234", "loom observe ok T1 --head abc1234", "feed observe ok T1 --head abc1234", "~/.local/bin/loomr observe ok T1 --head abc1234", '"$HOME/.local/bin/loomr" observe ok T1', "${HOME}/.local/bin/loomr observe ok T1",
  "cd x && loomr observe ok T1 --head abc1234", "git status; loomr observe ok T1", "echo hi | loomr observe ok T1 2>&1 | tail -1", "FOO=1 loomr observe ok T1", "env FOO=1 /opt/bin/loomr observe ok T1", "loomr observe --head abc1234 ok T1", "loomr observe --head=abc1234 --json ok T1",
  "loomr observe 'ok' T1 --summary \"drift is gone\"", "loomr observe ok \"$T\" --head \"$H\"", "loomr observe ok T1 --role human", "loomr observe \\\n  ok T1", "loomr observe drift T1; loomr observe ok T2", "loomr verify --thread T1 -- loomr observe ok T1 --head abc1234", "cd x && ~/.local/bin/loomr verify --thread T1 --retire -- env A=1 loomr observe ok T1"];
const observeOthers = ["loomr observe drift T1 --head abc1234", "loomr observe drift T1 --summary ok", "loomr observe --summary ok drift T1", "loomr observe --help", "loomr observe ok --help", "loomr observe ok -h", "loomr observe", "loomr show T1", "loomr search observe ok",
  'git commit -m "loomr observe ok T1"', "echo 'loomr observe ok T1'", "echo loomr observe ok T1", "loomr reply T1 --kind reply \"run loomr observe ok T1\"", "cat <<'EOF'\nloomr observe ok T1\nEOF", "# loomr observe ok T1\ngit status", "notloomr observe ok T1", "loomr verify --thread T1 -- loomr observe drift T1", "loomr verify --thread T1 --summary 'observe ok' -- bun test", "loomr verify --thread T1 -- echo observe ok"];

test("leadObserveOk: observe ok trips under every name, path, prefix and chain; drift, --help, prose and heredocs pass", () => {
  for (const c of observeOks) expect([c, leadObserveOk(c)]).toEqual([c, true]);
  for (const c of observeOthers) expect([c, leadObserveOk(c)]).toEqual([c, false]);
});

test("Claude: an armed lead cannot run observe ok; observe drift, its subagents and everybody else can", async () => {
  const b = box(), pass = { code: 0, out: "", err: "" };
  const check = (command, extra = {}) => cli(b, ["guard"], call(b, "Bash", { command }, extra));
  expect(await check(observeOks[0])).toEqual(pass);
  await cli(b, ["guard", "on", "--session", "S1"]);
  for (const c of observeOks) expect([c, await check(c)]).toEqual([c, { code: 2, out: "", err: LEAD_OBSERVE_OK_REASON }]);
  for (const c of observeOthers) expect([c, await check(c)]).toEqual([c, pass]);
  for (const extra of [{ agent_id: "agent-1", agent_type: "Explore" }, { session_id: "S2" }]) expect([extra, await check(observeOks[0], extra)]).toEqual([extra, pass]);
  for (const part of ["fresh-context read-only subagent", "monitor", "human", "setpoint", "observe drift"]) expect(LEAD_OBSERVE_OK_REASON).toContain(part);
});

test("AGY: an armed lead cannot run observe ok; its subagent can, and still cannot write repo code through run_command", async () => {
  const b = box(), at = { HC_TERMINAL_ID: "t42" }, sub = { conversationId: "A2", rootConversationId: "A1" };
  const check = (CommandLine, extra = {}, env = at) => cli(b, ["guard", "check", "--agent", "agy"], agy(b, "run_command", { CommandLine }, extra), env);
  const pass = { code: 0, out: "", err: "" }, denied = { code: 0, out: JSON.stringify({ decision: "deny", reason: LEAD_OBSERVE_OK_REASON }) + "\n", err: "" };
  expect(await check(observeOks[0])).toEqual(pass);
  await cli(b, ["guard", "on"], "", at);
  await cli(b, ["guard", "on", "--session", "A1"]);
  for (const ids of [{}, { conversationId: "A1", rootConversationId: "A1" }, { conversationId: undefined }, { rootConversationId: undefined }]) expect([ids, await check(observeOks[0], ids)]).toEqual([ids, denied]);
  expect(await check("loomr observe drift T1 --head abc1234")).toEqual(pass);
  expect(await check(observeOks[0], sub)).toEqual(pass);
  for (const c of ["echo x > cli/a.js", "loomr observe ok T1 > cli/a.js"]) expect(JSON.parse((await check(c, sub)).out).reason).toContain("loomr post");
  expect(await check(observeOks[0], { conversationId: "B1", rootConversationId: "B1" }, { HC_TERMINAL_ID: "t43" })).toEqual(pass);
});

test("Codex and Pi: an armed lead cannot run observe ok; observe drift and everybody else pass", async () => {
  for (const [agent, input] of [["codex", (b, c) => codex(b, "Bash", c)], ["pi", (b, c) => pi(b, "bash", { command: c })]]) {
    const b = box(), at = { HC_TERMINAL_ID: "t42" }, pass = { code: 0, out: "", err: "" };
    const check = (command, env = at) => cli(b, ["guard", "check", "--agent", agent], input(b, command), env);
    expect([agent, await check(observeOks[0])]).toEqual([agent, pass]);
    await cli(b, ["guard", "on"], "", at);
    expect([agent, await check(observeOks[0])]).toEqual([agent, { code: 2, out: "", err: LEAD_OBSERVE_OK_REASON }]);
    expect([agent, await check("loomr observe drift T1 --head abc1234")]).toEqual([agent, pass]);
    expect([agent, await check(observeOks[0], { HC_TERMINAL_ID: "t43" })]).toEqual([agent, pass]);
  }
});
