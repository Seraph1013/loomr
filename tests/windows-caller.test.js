import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentCaller, ancestry, typedByPerson } from "../cli/caller.js";
import { markerOf, writeMarker } from "../cli/registry.js";
import { verdict } from "../cli/guard.js";
import { run } from "../cli/feed.js";
import { readEvents, readThread } from "../cli/ledger.js";

const win = test.skipIf(process.platform !== "win32"), dir = mkdtempSync(join(tmpdir(), "caller-")), file = join(dir, "loomr.db");
const line = (...names) => names.map((n, i) => ({ pid: 100 + i, name: n + ".exe" })), good = () => ({ ok: true });
const ask = (names, { commands = {}, env = {}, terminals = [], trust = good } = {}) =>
  agentCaller({ file, env, line: line(...names), said: (pid) => commands[names[pid - 100]] ?? "", trust, exec: async () => ({ code: 0, stdout: JSON.stringify({ terminals }), stderr: "" }) });

win("a person in a terminal of their own may; an agent's session may not, whatever the names it goes through", async () => {
  expect(await ask(["loomr", "pwsh", "hc"])).toBe(null);
  expect(await ask(["loomr", "bash", "mintty"])).toBe(null);
  expect(await ask(["loomr", "cmd", "WindowsTerminal", "explorer"])).toBe(null);
  const lead = { loomr: '"C:\\b\\loomr.exe" lead --agent claude' };
  expect(await agentCaller({ file, env: {}, trust: good, line: line("loomr", "sh", "python", "claude", "loomr", "pwsh", "hc"), said: (pid) => (pid === 104 ? lead.loomr : "") })).toContain("process 104");
  expect(await ask(["loomr", "pwsh", "bun", "hc"], { commands: { bun: "bun E:\\x\\cli\\main.js lead --agent pi" } })).toContain("agent session");
  expect(await ask(["loomr", "pwsh", "hc"], { commands: { pwsh: "pwsh -c echo loomr lead" } })).toBe(null);
});

win("one whose starter is gone cannot be told from an agent, so it may not", async () => {
  for (const top of ["pwsh", "cmd", "node", "python3.12", "loomr"]) expect([top, await ask(["loomr", top])]).toEqual([top, expect.stringContaining("gone")]);
  expect(await ask(["loomr", "pwsh", "hc"], { trust: () => ({ ok: false, why: "process 1 belongs to an unconfined worker" }) })).toContain("unconfined worker");
});

win("a terminal a Lead opened, directly or through another, is the Lead's", async () => {
  writeMarker(markerOf(file, "s1"), { terminal: "t1", repo: "r", cwd: dir, agent: "claude", guard: true });
  const terminals = [{ address: "t1" }, { address: "t2", parent: "t1" }, { address: "t3", parent: "t2" }, { address: "t4" }];
  expect(await ask(["loomr", "pwsh", "hc"], { env: { HC_TERMINAL_ID: "t3" }, terminals })).toContain("Lead t1");
  expect(await ask(["loomr", "pwsh", "hc"], { env: { HC_TERMINAL_ID: "t4" }, terminals })).toBe(null);
});

win("the real chain of a process under a Lead is seen, with its variables wiped and through a script", async () => {
  mkdirSync(join(dir, "cli"), { recursive: true });
  writeFileSync(join(dir, "cli", "main.js"), 'const p = Bun.spawnSync(["cmd.exe", "/d", "/c", process.env.BAT], { env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, BUN: process.env.BUN, PROBE: process.env.PROBE } }); process.stdout.write(p.stdout);');
  writeFileSync(join(dir, "probe.mjs"), `import { agentCaller } from ${JSON.stringify(join(import.meta.dir, "../cli/caller.js").replaceAll("\\", "/"))}; console.log("said:" + await agentCaller({ env: {}, file: ${JSON.stringify(file)} }));`);
  writeFileSync(join(dir, "go.bat"), '@"%BUN%" "%PROBE%"\r\n');
  const as = (word) => Bun.spawnSync([process.execPath, join(dir, "cli", "main.js"), word], { env: { ...process.env, BUN: process.execPath, BAT: join(dir, "go.bat"), PROBE: join(dir, "probe.mjs") } }).stdout.toString();
  expect(as("lead")).toContain("said:it runs inside the agent session");
  expect(as("ls")).not.toContain("agent session");
  expect(ancestry()[0].pid).toBe(process.pid);
});

win("dispatch from an agent's session starts nothing and says in Chinese what to do", async () => {
  const f = join(dir, "d.db"), env = { FEED_FILE: f, FEED_AUTHOR: "a", LOOM_NO_NOTIFY: "1" }, ran = [], exec = async (c) => { ran.push(c); return { code: 0, stdout: "{}", stderr: "" }; };
  await run(["post", "--repo", "r", "--title", "x", "--thread", "T", "--role", "lead"], { env });
  for (const [args, more] of [[["--no-sandbox"], {}], [[], { LOOMR_NO_SANDBOX: "1" }]]) {
    const e = await run(["dispatch", "T", "--launch", "--agent", "codex", ...args], { env: { ...env, ...more }, exec, agentCaller: async () => "it runs inside the agent session of process 7" }).then(() => "", (x) => x.message);
    expect(e).toContain("只能由用户本人决定"); expect(e).toContain("loomr dispatch T --launch --agent codex --no-sandbox"); expect(e).toContain("claude");
  }
  expect(ran.filter((c) => c[0] === "hc" && c[1] === "run")).toEqual([]);
});

win("the guard answers the same before the command runs, however it is spelled, and lets a search through", () => {
  const no = (command, tool_name = "Bash") => verdict({ tool_name, tool_input: { command }, cwd: dir }, dir) ?? "";
  for (const c of ["loomr dispatch T --launch --agent pi --no-sandbox", "LOOMR_NO_SANDBOX=1 loomr dispatch T --launch", "hc run -- 'C:/b/loomr.exe' dispatch T --no-sandbox", "env LOOMR_NO_SANDBOX=1 sh go.sh", "setx LOOMR_NO_SANDBOX 1"])
    expect([c, no(c).includes("只能由用户本人决定")]).toEqual([c, true]);
  for (const c of ["$env:LOOMR_NO_SANDBOX = '1'; loomr dispatch T --launch", "[Environment]::SetEnvironmentVariable('LOOMR_NO_SANDBOX','1','User')"]) expect([c, no(c, "PowerShell").includes("只能由用户本人决定")]).toEqual([c, true]);
  for (const c of ["loomr dispatch T --launch --agent claude --model haiku", "rg LOOMR_NO_SANDBOX docs", "chrome --no-sandbox --headless"]) expect([c, no(c).includes("只能由用户本人决定")]).toEqual([c, false]);
});

win("a task the person posts and dispatches in a terminal of their own is theirs in the ledger; an agent's stays the Lead's, and --role still wins", async () => {
  const own = join(dir, "own.db"), env = { HOME: dir, FEED_FILE: own, FEED_AUTHOR: "a", FEED_TERMINAL: "t9", LOOM_NO_NOTIFY: "1" }, go = (person, ...args) => run(args, { env, byPerson: async () => person, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), parent: () => "hc.exe" });
  await go(true, "post", "--repo", "app", "--title", "T", "--thread", "MINE", "--no-words"); await go(true, "dispatch", "MINE", "--worker", "w", "--terminal", "t1", "--accept", "go");
  await go(false, "post", "--repo", "app", "--title", "T", "--thread", "LEADS", "--no-words"); await go(false, "dispatch", "LEADS", "--worker", "w", "--terminal", "t2", "--accept", "go");
  await go(true, "post", "--repo", "app", "--title", "T", "--thread", "SAID", "--role", "lead", "--no-words");
  expect(readEvents(own).map((e) => [e.thread, e.kind, e.role])).toEqual([["MINE", "intent", "human"], ["MINE", "dispatch", "human"], ["LEADS", "intent", "orchestrator"], ["LEADS", "dispatch", "orchestrator"], ["SAID", "intent", "orchestrator"]]);
  expect(readThread(own, "MINE")).toMatchObject({ terminal: "t1", dispatcher_terminal: "t9" });
  expect(await typedByPerson({ file: own, env, trust: good, line: line("loomr", "claude", "hc"), console: () => true, said: () => "" })).toBe(false);
  expect(await typedByPerson({ file: own, env, trust: good, line: line("loomr", "pwsh", "hc"), console: () => true, said: () => "" })).toBe(true);
});
