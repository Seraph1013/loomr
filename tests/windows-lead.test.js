import { expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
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

win("--unguarded starts without a marker and tells the lead its guard is off", async () => {
  const r = rig();
  expect([await r.lead("claude", "--unguarded"), r.spawned[0][1]]).toEqual([null, []]);
  expect(r.spawned[0][0].at(-1)).toContain("guard OFF");
  expect(r.spawned[0][0].at(-1)).not.toContain("guard on");
});
