import { expect, test } from "bun:test";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { leadGuardProblem } from "../cli/guard-check.js";

const win = test.skipIf(process.platform !== "win32");
let exe = null;
function rig() {
  if (!exe) {
    exe = join(realpathSync.native(mkdtempSync(join(tmpdir(), "wl-exe-"))), "loomr.exe");
    const r = Bun.spawnSync([process.execPath, "build", "--compile", "--minify", "--outfile", exe, join(import.meta.dir, "../cli/main.js")], { cwd: join(exe, "..") });
    if (r.exitCode) throw new Error(String(r.stderr));
  }
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "wl-"))), repo = join(home, "proj"), bin = join(home, ".local\\bin\\loomr.exe"), env = { ...process.env, HOME: home, USERPROFILE: home, FEED_FILE: join(home, "state\\loomr.db"), FEED_LIVE: "", HC_TERMINAL_ID: "t42" };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "REX_BLOCK", "FEED_TERMINAL"]) delete env[k];
  for (const d of [".local\\bin", ".claude", ".codex", ".gemini\\config", ".pi\\agent", "proj\\.git"]) mkdirSync(join(home, d), { recursive: true });
  linkSync(exe, bin);
  const spawned = [], markers = () => (existsSync(join(home, "state\\orchestrators")) ? readdirSync(join(home, "state\\orchestrators")) : []);
  const lead = async (agent, ...more) => {
    try { await run(["lead", "--dir", repo, "--agent", agent, ...more], { env, stdin: () => "", exec: async () => ({ code: 1, stdout: "", stderr: "" }), spawnTty: async (argv) => { spawned.push([argv, markers()]); return 0; }, ...(more.includes("--unguarded") ? {} : { guardCheck: leadGuardProblem }) }); return null; }
    catch (e) { return e.message; }
  };
  const trust = () => writeFileSync(join(home, ".codex\\config.toml"), "[hooks.state.'" + join(home, ".codex\\hooks.json") + ":pre_tool_use:0:0']\ntrusted_hash = \"sha256:x\"\n");
  return { home, repo, bin, env, spawned, markers, lead, trust, install: () => run(["guard", "install"], { env, stdin: () => "" }), settings: join(home, ".claude\\settings.json") };
}

win("a lead starts only when its registered hook refuses, for every engine; the refusal leaves no marker", async () => {
  const r = rig(), agents = ["claude", "codex", "agy", "pi"];
  for (const a of agents) expect([a, await r.lead(a), r.markers(), r.spawned.length]).toEqual([a, expect.stringContaining("lead refused, nothing started"), [], 0]);
  await r.install();
  expect(await r.lead("codex")).toContain("trust");
  r.trust();
  for (const a of agents) expect([a, await r.lead(a), r.spawned.at(-1)?.[1]]).toEqual([a, null, ["t42"]]);
  renameSync(r.bin, r.bin + ".gone");
  for (const a of agents) expect([a, await r.lead(a), r.markers()]).toEqual([a, expect.stringContaining("lead refused"), []]);
  expect(r.spawned.length).toBe(4);
}, 60_000);

win("an old hook, a narrow matcher, hooks turned off and no terminal to key on are each refused", async () => {
  const r = rig(), put = (change) => { const s = JSON.parse(readFileSync(r.settings, "utf8")); change(s); writeFileSync(r.settings, JSON.stringify(s)); };
  await r.install();
  put((s) => { s.hooks.PreToolUse[0].hooks[0].command = "$HOME/.local/bin/loomr guard"; });
  expect(await r.lead("claude")).toContain("let through");
  await r.install();
  put((s) => { s.hooks.PreToolUse[0].matcher = "Edit|Write|Bash"; });
  expect(await r.lead("claude")).toContain("does not cover every tool");
  await r.install();
  put((s) => { s.disableAllHooks = true; });
  expect(await r.lead("claude")).toContain("disableAllHooks");
  delete r.env.HC_TERMINAL_ID;
  expect(await r.lead("codex")).toContain("Nothing ties codex");
  expect(r.spawned).toEqual([]);
}, 60_000);

win("a claude lead carries its own hook, which refuses when loomr is gone and when it crashes, and touches no settings file", async () => {
  const r = rig();
  await r.install();
  const before = readFileSync(r.settings, "utf8");
  expect(await r.lead("claude")).toBeNull();
  const argv = r.spawned[0][0], h = JSON.parse(argv[argv.indexOf("--settings") + 1]).hooks.PreToolUse[0].hooks[0];
  const hooked = async (command) => Bun.spawn([h.command, ...h.args], { env: r.env, cwd: r.repo, stdin: new Blob([JSON.stringify({ session_id: "S9", cwd: r.repo, tool_name: "PowerShell", tool_input: { command } })]), stdout: "ignore", stderr: "ignore" }).exited;
  await run(["guard", "on", "--session", "S9"], { env: r.env, stdin: () => "" });
  expect([await hooked("git status"), await hooked("git apply x")]).toEqual([0, 2]);
  renameSync(r.bin, r.bin + ".gone");
  expect(await hooked("git status")).toBe(2);
  writeFileSync(r.bin, "not a program");
  expect([await hooked("git status"), readFileSync(r.settings, "utf8")]).toEqual([2, before]);
}, 60_000);

win("a droid lead takes its hook and model in a settings file of its own, which goes with it; the hook holds when loomr is gone; droid is no worker", async () => {
  const r = rig(), file = join(r.home, "state\\lead-settings\\t42.json"), seen = [];
  const lead = (check = leadGuardProblem) => run(["lead", "--dir", r.repo, "--agent", "droid", "--model", "custom:m", "--effort", "high"], { env: r.env, stdin: () => "", exec: async () => ({ code: 1, stdout: "", stderr: "" }), spawnTty: async (argv) => { seen.push([argv, JSON.parse(readFileSync(argv[argv.indexOf("--settings") + 1], "utf8"))]); return 0; }, guardCheck: check }).then(() => null, (e) => e.message);
  expect([await lead(), existsSync(file), r.markers()]).toEqual([null, false, []]);
  const [argv, settings] = seen[0], h = settings.hooks.PreToolUse[0];
  expect([argv[0], argv[argv.indexOf("--settings") + 1], argv.includes("-m"), argv.at(-2)]).toEqual(["droid", file, false, "--append-system-prompt"]);
  expect([settings.hooks.hooksDisabled, h.matcher, h.hooks[0].timeout > 3600, settings.sessionDefaultSettings]).toEqual([false, "", true, { model: "custom:m", reasoningEffort: "high" }]);
  await run(["guard", "on", "--session", "t42"], { env: r.env, stdin: () => "" });
  const hooked = (tool_name, tool_input) => Bun.spawn(["cmd.exe", "/d", "/s", "/c", h.hooks[0].command], { env: r.env, cwd: r.repo, windowsVerbatimArguments: true, stdin: new Blob([JSON.stringify({ session_id: "x", cwd: r.repo, tool_name, tool_input })]), stdout: "ignore", stderr: "ignore" }).exited;
  const code = join(r.repo, "a.js"), patch = "*** Begin Patch\n*** Update File: " + code + "\n*** End Patch";
  for (const [tool, input, want] of [["Execute", { command: "Set-Content a.js x" }, 2], ["Execute", { command: "loomr ls" }, 0], ["Create", { file_path: code, content: "x" }, 2], ["Create", { file_path: join(r.repo, "PLAN.md"), content: "x" }, 0], ["Edit", { file_path: code }, 2], ["ApplyPatch", { input: patch }, 2], ["Read", { file_path: code }, 2], ["Read", { file_path: code, limit: 40 }, 0], ["LS", { directory_path: r.repo }, 0]]) expect([tool, input, await hooked(tool, input)]).toEqual([tool, input, want]);
  mkdirSync(join(r.home, ".factory")); writeFileSync(join(r.home, ".factory\\org-managed-settings.cache.json"), JSON.stringify({ managedSettings: { general: { allowManagedHooksOnly: true } } }));
  expect(await lead()).toContain("our Factory organization");
  rmSync(join(r.home, ".factory"), { recursive: true });
  renameSync(r.bin, r.bin + ".gone");
  expect([await hooked("Execute", { command: "loomr ls" }), await lead(), existsSync(file)]).toEqual([2, expect.stringContaining("is missing"), false]);
  await run(["post", "--repo", "app", "--title", "x", "--thread", "D"], { env: r.env, stdin: () => "" });
  await expect(run(["dispatch", "D", "--launch", "--agent", "droid", "--repo-dir", r.repo], { env: r.env, stdin: () => "" })).rejects.toThrow("droid runs as a Lead only");
  for (const args of [["config", "set", "worker.agent", "droid"]]) await expect(run(args, { env: { ...r.env, LOOMR_CONFIG: join(r.home, "c.json") }, stdin: () => "" })).rejects.toThrow("droid runs as a Lead only");
}, 60_000);

win("an engine that npm installed as a batch file starts, and gets its many-line role whole", async () => {
  const r = rig(), dir = join(r.home, "npm"), out = join(r.home, "got.json");
  mkdirSync(join(dir, "node_modules\\pi"), { recursive: true });
  writeFileSync(join(dir, "node_modules\\pi\\cli.js"), "require('fs').writeFileSync(process.env.GOT, JSON.stringify(process.argv.slice(2)))");
  writeFileSync(join(dir, "pi.cmd"), '@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\node_modules\\pi\\cli.js" %*\r\n');
  try { linkSync(process.execPath, join(dir, "node.exe")); } catch { copyFileSync(process.execPath, join(dir, "node.exe")); }
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../cli/main.js"), "lead", "--dir", r.repo, "--agent", "pi", "--unguarded"], { env: { ...r.env, GOT: out, PATH: dir + ";" + r.env.PATH }, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  expect([await p.exited, await new Response(p.stderr).text()]).toEqual([0, ""]);
  const role = JSON.parse(readFileSync(out, "utf8")).at(-1);
  expect([role.includes("guard OFF"), role.split("\n").length > 2]).toEqual([true, true]);
}, 60_000);

win("--unguarded starts without a marker and tells the lead its guard is off", async () => {
  const r = rig();
  expect([await r.lead("claude", "--unguarded"), r.spawned[0][1]]).toEqual([null, []]);
  expect(r.spawned[0][0].at(-1)).toContain("guard OFF");
  expect(r.spawned[0][0].at(-1)).not.toContain("guard on");
});
