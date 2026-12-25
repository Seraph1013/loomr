import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { run } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { nudgeIdle, nudgeText, DAY_MS } from "../cli/serve-loop.js";
import { setRole } from "../cli/guard.js";
import { customNames, nameTerminal, markerOf } from "../cli/registry.js";
import { AGENTS as LAUNCH_AGENTS } from "../cli/launch.js";
import { AGY_SETTINGS, ORCH_AGENTS, ORCH_ROLE, guardKey, orchPlan } from "../cli/orch.js";
import { stand } from "./verify-fixture.js";

const HOUR = 3600e3, BASE = Date.parse("2026-12-01T12:00:00Z");
const tmp = () => mkdtempSync(join(tmpdir(), "orch-idle-"));

function fakeHc(terminals = []) {
  const calls = [];
  const exec = async (cmd) => {
    calls.push(cmd);
    if (cmd[0] === "hc" && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals }), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { calls, exec, sends: () => calls.filter((c) => c[0] === "hc" && c[1] === "send") };
}

async function lead(args, env = {}, deps = {}) {
  const file = join(tmp(), "loomr.db"), repoDir = join(tmp(), "alpha");
  await Bun.write(join(repoDir, ".keep"), "");
  const e = { FEED_FILE: file, FEED_AUTHOR: "me", FEED_LIVE: "", HOME: tmp(), ...env };
  await run(["post", "--repo", "alpha", "--title", "Loose alpha", "--thread", "A1"], { env: e, now: BASE });
  const r = await run(["lead", "--dir", repoDir, ...args], { env: e, now: BASE, exec: fakeHc().exec, ...deps });
  return { r, file, repoDir };
}

test("loomr --help lists lead", async () => {
  const { out } = await run(["--help"]);
  expect(out).toContain("loomr lead [--dir <path>] [--agent agy|claude|codex|pi] [--model <m>] [--repo <r>] [--print-cmd]");
  expect(out).toContain("[--agent claude|agy|codex|pi]");
  expect(out).toContain("LOOMR_LEAD_AGENT");
  expect(out.split("\n").find((l) => l.startsWith("loomr lead "))).toContain("[--force]");
});

test("lead --print-cmd defaults to agy -i with role + L0 brief, no --model, no guard outside a terminal, no state change", async () => {
  const { r, file, repoDir } = await lead(["--print-cmd"]);
  expect(r.code).toBe(0);
  const plan = JSON.parse(r.out);
  expect(plan).toMatchObject({ agent: "agy", cwd: repoDir, repo: "alpha", cmd: "agy", guard: null });
  expect(plan.args).toHaveLength(4);
  expect(plan.args.slice(0, 3)).toEqual(["--settings", AGY_SETTINGS, "-i"]);
  expect(plan.args[3]).toContain("Loomr lead for repo alpha");
  expect(plan.args[3]).toContain("L0 brief · alpha");
  expect(plan.args).not.toContain("--model");
  expect(plan.args).not.toContain("--disallowedTools");
  expect(existsSync(dirname(file) + "/orchestrators")).toBe(false);
});

test("LOOMR_LEAD_AGENT picks the default agent; an explicit --agent still wins", async () => {
  const viaEnv = JSON.parse((await lead(["--print-cmd"], { LOOMR_LEAD_AGENT: "claude" })).r.out);
  expect(viaEnv).toMatchObject({ agent: "claude", cmd: "claude" });
  expect(viaEnv.args[viaEnv.args.indexOf("--disallowedTools") + 1]).toBe("Edit,Write,NotebookEdit");
  const flag = JSON.parse((await lead(["--agent", "agy", "--print-cmd"], { LOOMR_LEAD_AGENT: "claude" })).r.out);
  expect(flag).toMatchObject({ agent: "agy", cmd: "agy" });
  const empty = JSON.parse((await lead(["--print-cmd"], { LOOMR_LEAD_AGENT: "" })).r.out);
  expect(empty.agent).toBe("agy");
  await expect(lead(["--print-cmd"], { LOOMR_LEAD_AGENT: "vim" })).rejects.toThrow(/--agent for lead must be claude\|agy\|codex\|pi/);
});

test("lead --agent claude --print-cmd: Edit,Write,NotebookEdit denied, role + L0 brief appended, no Bash allow-list, no state change", async () => {
  const { r, file, repoDir } = await lead(["--agent", "claude", "--print-cmd"]);
  expect(r.code).toBe(0);
  const plan = JSON.parse(r.out);
  expect(plan).toMatchObject({ agent: "claude", cwd: repoDir, repo: "alpha", cmd: "claude" });
  expect(plan.args[plan.args.indexOf("--disallowedTools") + 1]).toBe("Edit,Write,NotebookEdit");
  const sys = plan.args[plan.args.indexOf("--append-system-prompt") + 1];
  expect(sys).toContain("Loomr lead for repo alpha");
  expect(sys).toContain("L0 brief · alpha");
  expect(plan.briefChars).toBeGreaterThan(0);
  expect(sys.length).toBeGreaterThan(plan.briefChars);
  expect(plan.args).not.toContain("--allowedTools");
  expect(plan.args.some((a) => /^Bash\(|allowed-tools/i.test(a))).toBe(false);
  expect(plan.args).not.toContain("--model");
  expect(plan.args[plan.args.indexOf("--session-id") + 1]).toBe(plan.guard.session);
  expect(existsSync(dirname(file) + "/orchestrators")).toBe(false);
});

test("lead --agent claude --print-cmd inside an hc terminal keys the guard on that terminal and passes --model", async () => {
  const { r } = await lead(["--agent", "claude", "--print-cmd", "--model", "opus", "--repo", "beta"], { HC_TERMINAL_ID: "t42" });
  const plan = JSON.parse(r.out);
  expect(plan.repo).toBe("beta");
  expect(plan.guard).toEqual({ session: "t42", terminal: "t42" });
  expect(plan.args).not.toContain("--session-id");
  expect(plan.args.slice(0, 4)).toEqual(["--disallowedTools", "Edit,Write,NotebookEdit", "--model", "opus"]);
});

test("lead --agent pi --print-cmd: edit and write off, role + L0 brief in the system prompt, its own session id outside a terminal", async () => {
  const bare = JSON.parse((await lead(["--agent", "pi", "--print-cmd"])).r.out);
  expect(bare).toMatchObject({ agent: "pi", cmd: "pi", repo: "alpha", guard: { terminal: null } });
  expect(bare.guard.session).toMatch(/^[0-9a-f-]{36}$/);
  expect(bare.args).toEqual(["--exclude-tools", "edit,write", "--session-id", bare.guard.session, "--append-system-prompt", expect.stringContaining("Loomr lead for repo alpha")]);
  expect(bare.args.at(-1)).toContain("L0 brief · alpha");
  const { r } = await lead(["--agent", "pi", "--model", "sonnet", "--print-cmd"], { HC_TERMINAL_ID: "t42" });
  const plan = JSON.parse(r.out);
  expect(plan).toMatchObject({ agent: "pi", cmd: "pi", guard: { session: "t42", terminal: "t42" } });
  expect(plan.args).toEqual(["--exclude-tools", "edit,write", "--model", "sonnet", "--append-system-prompt", expect.stringContaining("L0 brief · alpha")]);
  expect(JSON.parse((await lead(["--print-cmd"], { LOOMR_LEAD_AGENT: "pi" })).r.out).agent).toBe("pi");
});

test("orchPlan codex: the prompt is its one positional, --model becomes -m", () => {
  const plan = (model) => { const { cmd, args } = orchPlan({ agent: "codex", model, repo: "alpha", cwd: "/u/alpha", brief: "L0 brief · alpha\n" }); return [cmd, ...args]; };
  const prompt = plan(null).at(-1), role = ["codex", "--no-daemon", "-c", "developer_instructions=" + JSON.stringify(ORCH_ROLE("alpha"))];
  expect(prompt).toContain("Loomr lead for repo alpha");
  expect(prompt).toContain("L0 brief · alpha");
  expect(plan(null)).toEqual([...role, prompt]);
  expect(plan("gpt-x")).toEqual([...role, "-m", "gpt-x", prompt]);
});

test("lead --agent codex --print-cmd: role + L0 brief as the prompt, --model as -m, LOOMR_LEAD_AGENT=codex the same", async () => {
  const bare = JSON.parse((await lead(["--agent", "codex", "--print-cmd"])).r.out);
  expect(bare).toMatchObject({ agent: "codex", cmd: "codex", repo: "alpha", guard: null });
  expect(bare.args).toHaveLength(4);
  expect(bare.args[3]).toContain("Loomr lead for repo alpha");
  expect(bare.args[3]).toContain("L0 brief · alpha");
  const { r } = await lead(["--model", "gpt-x", "--print-cmd"], { HC_TERMINAL_ID: "t42", LOOMR_LEAD_AGENT: "codex" });
  const plan = JSON.parse(r.out);
  expect(plan).toMatchObject({ agent: "codex", cmd: "codex", guard: { session: "t42", terminal: "t42" } });
  expect(plan.args).toHaveLength(process.platform === "win32" ? 8 : 6);
  expect(plan.args.slice(3, 5)).toEqual(["-m", "gpt-x"]);
  if (process.platform === "win32") expect(plan.args.slice(5, 7)).toEqual(["-c", expect.stringMatching(/^hooks\.SessionStart=.*guard brief/)]);
  expect(plan.args.at(-1)).toContain("L0 brief · alpha");
});

test("pi argv: a worker trusts its worktree for the run, a lead loses edit and write", () => {
  expect(LAUNCH_AGENTS.pi("opus", "go")).toEqual(["pi", "--model", "opus", "--approve", "go"]);
  expect(LAUNCH_AGENTS.pi(null, "go")).toEqual(["pi", "--approve", "go"]);
  expect(ORCH_AGENTS.pi({ model: null, prompt: "p", session: null })).toEqual(["pi", "--exclude-tools", "edit,write", "--append-system-prompt", "p"]);
  expect(ORCH_AGENTS.pi({ model: "m", prompt: "p", session: "S" })).toEqual(["pi", "--exclude-tools", "edit,write", "--model", "m", "--session-id", "S", "--append-system-prompt", "p"]);
});

test("guardKey: the terminal keys the guard; outside one claude and pi get their own session, agy and codex none", () => {
  for (const agent of ["claude", "pi"]) expect(guardKey(agent, {}, () => "U")).toEqual({ session: "U", terminal: null, own: true });
  for (const agent of ["agy", "codex"]) expect(guardKey(agent, {}, () => "U")).toBeNull();
  for (const env of [{ HC_TERMINAL_ID: "t42" }, { REX_BLOCK: "t42" }]) expect(guardKey("pi", env)).toEqual({ session: "t42", terminal: "t42", own: false });
});

test("lead --agent agy --model gemini-4-neon-xhigh --print-cmd builds a clean agy -i", async () => {
  const { r } = await lead(["--agent", "agy", "--model", "gemini-4-neon-xhigh", "--print-cmd"], { HC_TERMINAL_ID: "t42" });
  const plan = JSON.parse(r.out);
  expect(plan).toMatchObject({ agent: "agy", cmd: "agy", repo: "alpha" });
  expect(plan.args).toHaveLength(6);
  expect(plan.args.slice(2, 5)).toEqual(["--model", "gemini-4-neon-xhigh", "-i"]);
  expect(plan.args[5]).toContain("L0 brief · alpha");
  expect(plan.args).not.toContain("--disallowedTools");
});

test("lead refuses an unknown agent or a missing --dir", async () => {
  await expect(lead(["--agent", "vim", "--print-cmd"])).rejects.toThrow(/--agent for lead must be claude\|agy\|codex\|pi/);
  await expect(run(["lead", "--dir", "/nonexistent/x", "--print-cmd"], { env: { FEED_FILE: join(tmp(), "f.jsonl"), FEED_LIVE: "" } })).rejects.toThrow(/not a directory/);
});

test("lead without --print-cmd turns the guard on for the terminal before the agent starts, and drops only its own marker after", async () => {
  let seen = null;
  const spawnTty = async (argv, { cwd, env }) => { seen = { argv, cwd, marker: JSON.parse(readFileSync(markerOf(env.FEED_FILE, "t42"), "utf8")) }; return 7; };
  const res = await lead([], { HC_TERMINAL_ID: "t42" }, { spawnTty });
  expect(res.r.code).toBe(7);
  expect(seen.argv[0]).toBe("agy");
  expect(seen.cwd).toBe(res.repoDir);
  expect(seen.marker).toMatchObject({ terminal: "t42", agent: "agy", repo: "alpha", cwd: res.repoDir });
  expect(existsSync(markerOf(res.file, "t42"))).toBe(false);

  const file2 = join(tmp(), "loomr.db");
  setRole(file2, "t43", true, { terminal: "t43" });
  const dir = tmp();
  await run(["lead", "--dir", dir], { env: { FEED_FILE: file2, FEED_LIVE: "", HC_TERMINAL_ID: "t43" }, exec: fakeHc().exec, spawnTty: async () => 0 });
  expect(existsSync(markerOf(file2, "t43"))).toBe(true);
});

test("lead --name: the name sits on the marker while the session runs and leaves with it; a bad one is a usage error", async () => {
  const seen = [], names = (file) => Object.fromEntries(customNames(file));
  const spy = { spawnTty: async (_, { env }) => { seen.push(JSON.parse(readFileSync(markerOf(env.FEED_FILE, "t42"), "utf8"))); return 0; } };
  const res = await lead(["--name", "  Atlas  desk "], { HC_TERMINAL_ID: "t42" }, spy);
  expect(seen[0]).toMatchObject({ terminal: "t42", agent: "agy", repo: "alpha", name: "Atlas desk" });
  expect([existsSync(markerOf(res.file, "t42")), names(res.file)]).toEqual([false, {}]);
  await lead([], { HC_TERMINAL_ID: "t42" }, spy);
  expect("name" in seen[1]).toBe(false);
  const file = join(tmp(), "loomr.db");
  nameTerminal(file, "t42", "Nova");
  await run(["lead", "--dir", tmp()], { env: { FEED_FILE: file, FEED_LIVE: "", HC_TERMINAL_ID: "t42" }, exec: fakeHc().exec, ...spy });
  expect(seen[2]).toMatchObject({ terminal: "t42", name: "Nova" });
  expect(seen[2].guard).toBeUndefined();
  expect(existsSync(markerOf(file, "t42"))).toBe(false);

  const plan = async (...args) => JSON.parse((await lead([...args, "--print-cmd"])).r.out);
  expect((await plan("--name", "Atlas")).name).toBe("Atlas");
  expect("name" in (await plan("--name", " "))).toBe(false);
  await expect(lead(["--name", "x".repeat(33), "--print-cmd"])).rejects.toMatchObject({ exit: 2 });
});

async function second(markers, { args = [], env = {}, terminals } = {}) {
  const dir = tmp(), file = join(dir, "loomr.db"), repoDir = join(tmp(), "alpha"), spawned = [], hc = fakeHc(terminals);
  await Bun.write(join(repoDir, ".keep"), "");
  for (const [session, m] of Object.entries(markers)) setRole(file, session, true, m);
  const files = () => readdirSync(dir, { recursive: true }).sort().map((p) => [p, statSync(join(dir, p)).isFile() ? readFileSync(join(dir, p), "utf8") : null]);
  const before = files(), e = { FEED_FILE: file, HOME: tmp(), HC_TERMINAL_ID: "t42", ...(terminals ? {} : { FEED_LIVE: "t42,t237,t5" }), ...env };
  const res = await run(["lead", "--dir", repoDir, ...args], { env: e, now: BASE, exec: hc.exec, spawnTty: async (argv) => { spawned.push(argv[0]); return 0; } }).catch((err) => err);
  return { res, spawned: spawned.length, untouched: JSON.stringify(files()) === JSON.stringify(before), hc };
}
const T237 = { terminal: "t237", agent: "agy", repo: "alpha", cwd: "/u/alpha" };

test("lead refuses a second live lead of the same repo: exit 1, names its terminal and agent, starts and writes nothing", async () => {
  const { res, spawned, untouched } = await second({ t237: T237 });
  expect(res).toBeInstanceOf(Error);
  expect([res.exit, res.message]).toEqual([1, "alpha already has a live lead: t237 (agy); reuse it, or pass --force to start another"]);
  expect([spawned, untouched]).toEqual([0, true]);
  const many = await second({ t237: T237, "S-1": { terminal: "t237", cwd: "/u/alpha" }, "S-2": { terminal: "t5", cwd: "/u/alpha" } });
  expect(many.res.message).toContain("live lead: t237 (agy), t5; reuse it");
  const asked = await second({ t237: T237 }, { terminals: [{ address: "t237", state: "live" }] });
  expect([asked.res.exit, asked.spawned]).toEqual([1, 0]);
});

test("lead starts beside a dead marker, this terminal's own, another repo's and one without a terminal; --force starts beside a live one", async () => {
  const starts = async (...a) => { const r = await second(...a); expect([r.res.code, r.spawned]).toEqual([0, 1]); return r; };
  await starts({ t237: T237 }, { env: { FEED_LIVE: "t42" } });
  await starts({ t237: T237 }, { terminals: [{ address: "t237", state: "exited" }, { address: "t42", state: "live" }] });
  await starts({ t42: { ...T237, terminal: "t42" }, "S-1": { ...T237, terminal: "t42" } });
  await starts({ t237: { ...T237, repo: "beta", cwd: "/u/beta" } });
  await starts({ t237: T237 }, { args: ["--repo", "beta"] });
  await starts({ "S-1": { ...T237, terminal: null } });
  await starts({ t237: T237 }, { args: ["--force"] });
  const printed = await second({ t237: T237 }, { args: ["--print-cmd"] });
  expect([printed.res.code, printed.spawned, printed.untouched]).toEqual([0, 0, true]);
  expect((await starts({}, { terminals: [] })).hc.calls).toEqual([]);
});

async function idleFeed() {
  const file = join(tmp(), "loomr.db"), hc = fakeHc();
  const at = (h) => (args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "o" }, now: BASE - h * HOUR, ...stand(args, hc.exec) });
  const old = at(25), fresh = at(1);
  await old(["post", "--repo", "alpha", "--title", "Idle", "--thread", "OLD1"]);
  await old(["post", "--repo", "alpha", "--title", "Live", "--thread", "LIVE1"]);
  await old(["dispatch", "LIVE1", "--worker", "w", "--terminal", "t9", "--accept", "go"]);
  await old(["post", "--repo", "alpha", "--title", "Blocked", "--thread", "BLK1"]);
  await old(["reply", "BLK1", "--kind", "blocked", "--blocked-kind", "needs_input", "q?"]);
  await old(["post", "--repo", "alpha", "--title", "Done", "--thread", "VER1"]);
  await old(["reply", "VER1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abcdef1234", "done"]);
  await old(["verify", "--repo", "alpha", "--head", "abcdef1234", "--", "true"]);
  await old(["post", "--repo", "alpha", "--title", "Gone", "--thread", "WD1"]);
  await old(["withdraw", "WD1", "no"]);
  await old(["post", "--repo", "alpha", "--title", "O", "--thread", "O2"]);
  await old(["post", "--repo", "alpha", "--title", "KR", "--thread", "K2", "--parent", "O2"]);
  await old(["dispatch", "K2", "--worker", "w2", "--terminal", "t9", "--accept", "go"]);
  await at(30)(["post", "--repo", "beta", "--title", "Parent", "--thread", "P3"]);
  await at(26)(["post", "--repo", "beta", "--title", "Child", "--thread", "C3", "--parent", "P3"]);
  await fresh(["post", "--repo", "alpha", "--title", "New", "--thread", "NEW1"]);
  return file;
}
const chatFake = (repos) => { const sent = []; return { sent, running: (r) => repos.includes(r), ipc: async (r, t) => { sent.push([r, t]); } }; };

test("nudgeIdle: one silent chat line per top-level thread idle > 24h with no live worker, then rate-limited for 24h", async () => {
  const file = await idleFeed(), chat = chatFake(["alpha", "beta"]), nudgedMap = new Map(), env = { FEED_LIVE: "t9" };
  expect(await nudgeIdle({ file, env, chat, now: BASE, nudgedMap })).toBe(2);
  expect(chat.sent).toEqual([
    ["alpha", "<loomr> IDLE: OLD1 (25h) has no live worker: re-dispatch, raise blocked, or withdraw"],
    ["beta", nudgeText("P3", "26h")],
  ]);
  expect([...nudgedMap.keys()].sort()).toEqual(["OLD1", "P3"]);
  expect(await nudgeIdle({ file, env, chat, now: BASE + 23 * HOUR, nudgedMap })).toBe(0);
  expect(chat.sent).toHaveLength(2);
  expect(await nudgeIdle({ file, env, chat, now: BASE + DAY_MS + 1, nudgedMap })).toBe(3);
  expect(chat.sent.slice(2).map(([, t]) => t.split(" ")[2]).sort()).toEqual(["NEW1", "OLD1", "P3"]);
});

test("nudgeIdle skips LIVE, BLOCKED, VERIFIED, withdrawn, < 24h and an O with a live KR", async () => {
  const file = await idleFeed(), chat = chatFake(["alpha", "beta"]);
  await nudgeIdle({ file, env: { FEED_LIVE: "t9" }, chat, now: BASE });
  const nudged = chat.sent.map(([, t]) => t.split(" ")[2]);
  for (const skip of ["LIVE1", "BLK1", "VER1", "WD1", "NEW1", "O2", "K2", "C3"]) expect(nudged).not.toContain(skip);
  const chat2 = chatFake(["alpha"]);
  expect(await nudgeIdle({ file, env: { FEED_LIVE: "" }, chat: chat2, now: BASE })).toBe(3);
  expect(chat2.sent.map(([, t]) => t.split(" ")[2]).sort()).toEqual(["LIVE1", "O2", "OLD1"]);
});

test("nudgeIdle falls back to a top-level non-shell hc agent of the repo, guarded first; never a worker, a child or a shell", async () => {
  const file = await idleFeed();
  const terminals = [
    { address: "t5", state: "live", agent: "zsh", cwd: "/u/alpha" },
    { address: "t6", state: "live", agent: "claude", parent: "t5", cwd: "/u/alpha" },
    { address: "t9", state: "live", agent: "claude", cwd: "/u/alpha" },
    { address: "t7", state: "live", agent: "claude", cwd: "/u/alpha" },
    { address: "t8", state: "live", agent: "agy", where: "alpha / main" },
    { address: "t1", state: "live", agent: "claude", cwd: "/u/gamma" },
  ];
  let hc = fakeHc(terminals);
  expect(await nudgeIdle({ file, env: { FEED_LIVE: "t9" }, exec: hc.exec, now: BASE })).toBe(1);
  expect(hc.sends()).toEqual([["hc", "send", "t7", nudgeText("OLD1", "25h")]]);

  setRole(file, "t8", true, { terminal: "t8" });
  hc = fakeHc(terminals);
  expect(await nudgeIdle({ file, env: { FEED_LIVE: "t9" }, exec: hc.exec, now: BASE })).toBe(1);
  expect(hc.sends()).toEqual([["hc", "send", "t8", nudgeText("OLD1", "25h")]]);
});

test("nudgeIdle with no live lead stays silent: returns 0, sends nothing, never throws", async () => {
  const file = await idleFeed(), hc = fakeHc([{ address: "t5", state: "live", agent: "zsh", cwd: "/u/alpha" }]), nudgedMap = new Map();
  expect(await nudgeIdle({ file, env: { FEED_LIVE: "t9" }, exec: hc.exec, chat: chatFake([]), now: BASE, nudgedMap })).toBe(0);
  expect(hc.sends()).toEqual([]);
  expect(nudgedMap.size).toBe(0);
  const boom = async () => { throw new Error("hc gone"); };
  expect(await nudgeIdle({ file, env: {}, exec: boom, now: BASE })).toBe(0);
  expect(await nudgeIdle({ file: join(tmp(), "missing.jsonl"), env: {}, exec: boom, now: BASE })).toBe(0);
});

const servers = [];
afterAll(() => { for (const s of servers) s.stop(true); });
test("serve runs the injected nudge on its interval with a shared nudgedMap and clears the timer on stop", async () => {
  const file = join(tmp(), "loomr.db"), calls = [];
  const chat = { watch() {}, running: () => false, ipc: async () => {} };
  const server = serve({ port: 0, env: { FEED_FILE: file }, exec: fakeHc().exec, chat, nudgeEveryMs: 15, nudge: async (o) => { calls.push(o); return 0; } });
  servers.push(server);
  for (let i = 0; i < 200 && calls.length < 2; i++) await Bun.sleep(10);
  expect(calls.length).toBeGreaterThan(1);
  expect(calls[0]).toMatchObject({ file, chat });
  expect(calls[1].nudgedMap).toBe(calls[0].nudgedMap);
  server.stop(true);
  const n = calls.length;
  await Bun.sleep(60);
  expect(calls.length).toBe(n);
  const off = serve({ port: 0, env: { FEED_FILE: file }, exec: fakeHc().exec, chat, nudgeEveryMs: 0, nudge: async () => { calls.push(null); } });
  servers.push(off);
  await Bun.sleep(40);
  expect(calls.length).toBe(n);
});
