// Lead is the one name for what was ORCH / orchestrator: `loomr lead` and LOOMR_LEAD_AGENT lead, `loomr orch` and
// LOOMR_ORCH_AGENT stay quiet aliases, and the feed, the markers and old logs keep the value they always had.
import { test, expect } from "bun:test";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, parseEvents } from "../cli/feed.js";
import { customNames, guardedTerminals, isOrchestrator, markerOf, setRole } from "../cli/guard.js";
import { IS_WIN, normPath } from "../cli/platform.js";

const ROOT = join(import.meta.dir, ".."), tmp = () => mkdtempSync(join(tmpdir(), "lead-"));
const TERMS = [
  { address: "t10", agent: "antigravity", cwd: "/w/alpha", state: "live", status: "idle" },
  { address: "t11", agent: "claude-code", cwd: "/w/alpha", state: "live", status: "idle" },
];
function desk(env = {}) {
  const dir = tmp(), file = join(dir, "feed-v2.jsonl");
  const exec = async (cmd) => (cmd[1] === "ls" ? { code: 0, stdout: JSON.stringify({ terminals: TERMS }), stderr: "" } : { code: 0, stdout: "", stderr: "" });
  const loomr = (...args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "me", FEED_LIVE: "", HOME: dir, LOOM_NO_NOTIFY: "1", ...env }, exec });
  return { dir, file, loomr };
}

test("loomr lead and its old name loomr orch print the same plan", async () => {
  const { dir, loomr } = desk(), plan = async (...args) => JSON.parse((await loomr(...args, "--dir", dir, "--repo", "alpha", "--print-cmd")).out);
  const lead = await plan("lead");
  expect(lead).toMatchObject({ agent: "agy", repo: "alpha" });
  expect(await plan("orch")).toEqual(lead);
  expect(JSON.stringify(lead)).not.toMatch(/\borch(estrator)?\b/i);
});

test("LOOMR_LEAD_AGENT picks the agent, LOOMR_ORCH_AGENT only while it is unset or empty, --agent over both", async () => {
  const agent = async (env, ...args) => { const { dir, loomr } = desk(env); return JSON.parse((await loomr("lead", "--dir", dir, "--print-cmd", ...args)).out).agent; };
  expect(await agent({ LOOMR_ORCH_AGENT: "claude" })).toBe("claude");
  expect(await agent({ LOOMR_LEAD_AGENT: "pi", LOOMR_ORCH_AGENT: "claude" })).toBe("pi");
  expect(await agent({ LOOMR_LEAD_AGENT: "", LOOMR_ORCH_AGENT: "claude" })).toBe("claude");
  expect(await agent({ LOOMR_LEAD_AGENT: "pi" }, "--agent", "agy")).toBe("agy");
});

test("--help speaks of the lead only", async () => {
  const { out } = await run(["--help"], { env: {} });
  for (const s of ["loomr lead [--dir", "loomr lead rename <terminal> --name <label>", "LOOMR_LEAD_AGENT", "--role worker|lead|human"]) expect(out).toContain(s);
  expect(out).not.toMatch(/orchestrator|LOOMR_ORCH|loomr orch/i);
});

test("--role lead and --role orchestrator store the same event; show reads lead", async () => {
  const { file, loomr } = desk();
  await loomr("post", "--repo", "alpha", "--title", "One", "--thread", "L1", "--role", "lead");
  await loomr("reply", "L1", "--kind", "decision", "--role", "lead", "new word");
  await loomr("reply", "L1", "--kind", "decision", "--role", "orchestrator", "old word");
  expect(readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l).role)).toEqual(["orchestrator", "orchestrator", "orchestrator"]);
  const { out } = await loomr("show", "L1", "--full");
  expect(out.match(/\[lead\/(intent|decision)\]/g)).toEqual(["[lead/intent]", "[lead/decision]", "[lead/decision]"]);
  expect(out).not.toContain("orchestrator");
});

test("a log with either role word reads the same, no line dropped", async () => {
  const { file, loomr } = desk();
  await loomr("post", "--repo", "alpha", "--title", "Old", "--thread", "L1");
  await loomr("reply", "L1", "--kind", "decision", "--role", "orchestrator", "kept");
  const old = readFileSync(file, "utf8"), lead = old.replaceAll('"role":"orchestrator"', '"role":"lead"');
  expect(lead).not.toBe(old);
  expect(parseEvents(lead)).toEqual(parseEvents(old));
  writeFileSync(file, lead);
  expect((await loomr("show", "L1")).out).toContain("[lead/decision]");
});

test("loomr lead rename names a live Lead on its marker, clears it with an empty name, and never arms a guard", async () => {
  const { dir, file, loomr } = desk();
  setRole(file, "t10", true, { terminal: "t10", agent: "agy", repo: "alpha" });
  expect((await loomr("lead", "rename", "t10", "--name", " Atlas  desk ")).out).toBe("named t10 Atlas desk\n");
  expect(JSON.parse((await loomr("lead", "rename", "t11", "--name", "Nova", "--json")).out)).toMatchObject({ ok: true, terminal: "t11", name: "Nova" });
  expect(Object.fromEntries(customNames(file))).toEqual({ t10: "Atlas desk", t11: "Nova" });
  expect([[...guardedTerminals(file)], isOrchestrator(file, "t11")]).toEqual([["t10"], false]);
  expect((await loomr("lead", "rename", "t11", "--name", "")).out).toBe("named t11 (default)\n");
  expect(Object.fromEntries(customNames(file))).toEqual({ t10: "Atlas desk" });
  expect(existsSync(join(dir, "orchestrators"))).toBe(true); // the folder running sessions were guarded from
  await expect(loomr("lead", "rename", "t77", "--name", "x")).rejects.toMatchObject({ exit: 1, message: "no live lead in hc: t77" });
  for (const bad of [["t10"], ["--name", "x"], ["t10", "t11", "--name", "x"], ["t10", "--name", "x".repeat(33)], ["../t10", "--name", "x"]])
    await expect(loomr("lead", "rename", ...bad)).rejects.toMatchObject({ exit: 2 });
});

test("the skill is skills/lead, and it uses the new words only", () => {
  expect(existsSync(join(ROOT, "skills/orchestrator"))).toBe(false);
  const skill = readFileSync(join(ROOT, "skills/lead/SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  expect(skill).toMatch(/^---\nname: lead\n/);
  for (const n of ["lead", "loomr"]) expect(readFileSync(join(ROOT, "skills", n, "SKILL.md"), "utf8")).not.toMatch(/orchestrator|loomr orch\b/i);
});

// The real process, from the source and as the compiled binary: what a terminal runs when somebody types `loomr lead`.
const SRC = join(ROOT, "cli/feed.js");
// A stub agent: says who it is, keeps the marker it found, checks SIGPIPE still kills, echoes a line of stdin, exits 7.
const STUB = `#!/bin/sh
{ echo "pid $$"; echo "ppid $PPID"; echo "cwd $(pwd -P)"; echo "argc $#"; } > "$OUT/who"
cp "$FEED_DIR"/orchestrators/* "$OUT/marker" 2>/dev/null
/bin/sh -c 'kill -PIPE $$; echo ignored > "$OUT/sigpipe"'
read -r line; echo "agent got $line"
exit 7
`;
// Windows stub: node script run via the npm .cmd shim parser (no cmd.exe); same observations as the POSIX shell stub.
const WIN_STUB = [
  'import { writeFileSync, readFileSync, readdirSync } from "node:fs";',
  'import { join } from "node:path";',
  'const out = process.env.OUT, dir = process.env.FEED_DIR;',
  'const lines = ["pid " + process.pid, "ppid " + process.ppid, "cwd " + process.cwd(), "argc " + (process.argv.length - 2)];',
  'writeFileSync(join(out, "who"), lines.join("\\n") + "\\n");',
  'try { const od = join(dir, "orchestrators"); const files = readdirSync(od); if (files.length) writeFileSync(join(out, "marker"), readFileSync(join(od, files[0]))); } catch {}',
  'const chunks = []; for await (const c of process.stdin) chunks.push(c);',
  'const line = Buffer.concat(chunks).toString("utf8").split(/\\r?\\n/)[0];',
  'console.log("agent got " + line);',
  'process.exit(7);',
].join("\n");
let winToolsDir = null;
function winNodeDir() {
  if (winToolsDir) return winToolsDir;
  const dir = tmp(), dst = join(dir, "node.exe");
  try { linkSync(process.execPath, dst); } catch { copyFileSync(process.execPath, dst); }
  return (winToolsDir = dir);
}
function launch(cmd, agent, { env = {}, stub = IS_WIN ? WIN_STUB : STUB } = {}) {
  const dir = tmp(), out = tmp(), bin = tmp(), repo = realpathSync(tmp()), file = join(dir, "feed-v2.jsonl");
  const missingNode = IS_WIN && stub === "missing-node";
  if (stub) {
    if (IS_WIN) {
      writeFileSync(join(bin, "stub.js"), missingNode ? WIN_STUB : stub);
      writeFileSync(join(bin, agent + ".cmd"), '@echo off\r\n"%_prog%" "%dp0%\\stub.js" %*\r\n');
    } else { writeFileSync(join(bin, agent), stub); chmodSync(join(bin, agent), 0o755); }
  }
  const path = IS_WIN ? (missingNode || !stub ? bin : bin + ";" + winNodeDir()) : bin + ":/usr/bin:/bin";
  const p = Bun.spawn([...cmd, "lead", "--agent", agent, "--dir", repo, "--repo", "alpha"], { stdin: Buffer.from("hello\n"), stdout: "pipe", stderr: "pipe",
    env: { PATH: path, HOME: dir, FEED_FILE: file, FEED_DIR: dir, FEED_LIVE: "t42,t43", OUT: out, ...env } });
  const done = Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]).then(([code, stdout, stderr]) => ({ code, stdout, stderr }));
  const who = () => Object.fromEntries(readFileSync(join(out, "who"), "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf(" ")), l.slice(l.indexOf(" ") + 1)]));
  const marks = () => (existsSync(join(dir, "orchestrators")) ? readdirSync(join(dir, "orchestrators")) : []);
  return { pid: p.pid, done, who, marks, file, repo, out };
}

test("loomr lead becomes the agent: same pid, no loomr left above it, the marker written first and ending with it", async () => {
  const bin = join(tmp(), "loomr");
  expect(Bun.spawnSync(["bun", "build", "--compile", "--minify", "--bytecode", SRC, "--outfile", bin]).exitCode).toBe(0);
  for (const [cmd, agent] of [[[process.execPath, SRC], "agy"], ...["agy", "claude", "codex", "pi"].map((a) => [[bin], a])]) {
    const l = launch(cmd, agent, { env: { HC_TERMINAL_ID: "t42" } });
    expect(await l.done).toEqual({ code: 7, stdout: "agent got hello\n", stderr: "" });
    const who = l.who();
    expect(normPath(who.cwd)).toBe(normPath(l.repo));
    if (IS_WIN) expect(who.ppid).toBe(String(l.pid)); // no execve on Windows: the lead runs the agent as its child
    else expect(who).toMatchObject({ pid: String(l.pid), ppid: String(process.pid), cwd: l.repo });
    expect(JSON.parse(readFileSync(join(l.out, "marker"), "utf8"))).toMatchObject({ terminal: "t42", agent, repo: "alpha", cwd: l.repo, pid: l.pid });
    expect(existsSync(join(l.out, "sigpipe"))).toBe(false);
    // the agent is gone while its terminal lives on as a shell: no guard, no lead, and the next reader drops the file
    expect(l.marks()).toEqual(IS_WIN ? [] : ["t42"]);
    expect(isOrchestrator(l.file, "t42")).toBe(false);
    expect([[...guardedTerminals(l.file)], l.marks()]).toEqual([[], []]);
  }
  // claude outside a terminal keys its own session, and goes the same way
  const own = launch([bin], "claude");
  expect((await own.done).code).toBe(7);
  if (IS_WIN) expect(own.who().ppid).toBe(String(own.pid));
  else expect(own.who().pid).toBe(String(own.pid));
  expect(JSON.parse(readFileSync(join(own.out, "marker"), "utf8"))).toMatchObject({ terminal: null, pid: own.pid });
  expect([[...guardedTerminals(own.file)], own.marks()]).toEqual([[], []]);
  // no such agent, or one the kernel refuses: a clear line, 127, no marker
  const badStubs = IS_WIN ? [[null, /not found on PATH/], ["missing-node", /not found on PATH/]] : [[null, /not found on PATH/], ["#!/no/such/interpreter\n", /ENOENT/]];
  for (const [stub, why] of badStubs) {
    const l = launch([bin], "agy", { stub, env: { HC_TERMINAL_ID: "t42" } }), r = await l.done;
    expect([r.code, r.stdout, l.marks()]).toEqual([127, "", []]);
    expect(r.stderr).toMatch(/^feed: cannot start agy: /);
    expect(r.stderr).toMatch(why);
  }
}, 60000);

test("a marker with a pid holds while that process lives, over guard on and a rename; one without a pid never ends", async () => {
  const { file, loomr } = desk({ HC_TERMINAL_ID: "t10" }), p = Bun.spawn(process.platform === "win32" ? [process.execPath, "-e", "setTimeout(()=>{},60000)"] : ["sleep", "60"]);
  setRole(file, "t10", true, { terminal: "t10", agent: "agy", repo: "alpha", pid: p.pid });
  setRole(file, "t11", true, { terminal: "t11", repo: "beta" });
  await loomr("guard", "on", "--session", "t10");
  await loomr("lead", "rename", "t10", "--name", "Atlas");
  expect(JSON.parse(readFileSync(markerOf(file, "t10"), "utf8"))).toMatchObject({ pid: p.pid, name: "Atlas" });
  expect([...guardedTerminals(file)].sort()).toEqual(["t10", "t11"]);
  p.kill(); await p.exited;
  expect([isOrchestrator(file, "t10"), isOrchestrator(file, "t11")]).toEqual([false, true]);
  expect([[...guardedTerminals(file)], customNames(file).size, existsSync(markerOf(file, "t10"))]).toEqual([["t11"], 0, false]);
});

test("agy and codex leads start disarmed for this session only: source and compiled binary print the same flags", async () => {
  const dir = tmp(), home = tmp(), bin = join(tmp(), "loomr");
  expect(Bun.spawnSync(["bun", "build", "--compile", "--minify", "--bytecode", SRC, "--outfile", bin]).exitCode).toBe(0);
  const env = { PATH: process.env.PATH, HOME: home, FEED_FILE: join(dir, "feed-v2.jsonl"), FEED_LIVE: "", HC_TERMINAL_ID: "t42" };
  const plans = (agent, extra = {}) => [[process.execPath, SRC], [bin]].map((cmd) => JSON.parse(Bun.spawnSync([...cmd, "lead", "--agent", agent, "--dir", dir, "--repo", "alpha", "--print-cmd"], { env: { ...env, ...extra } }).stdout.toString()));
  for (const { cmd, args } of plans("agy")) {
    expect([cmd, args[0], JSON.parse(args[1]), args[2]]).toEqual(["agy", "--settings", { permissions: { deny: ["write_file(*)"] } }, "-i"]);
    expect(args).toHaveLength(4);
  }
  const said = ({ args }) => Bun.TOML.parse(args[2]).developer_instructions;
  for (const plan of plans("codex")) {
    expect([plan.cmd, ...plan.args.slice(0, 2)]).toEqual(["codex", "--no-daemon", "-c"]);
    expect(said(plan)).toStartWith("You are the Loomr lead for repo alpha, guard on.");
    expect(plan.args[3]).toContain("L0 brief");
    expect(plan.args).toHaveLength(4);
  }
  // the user's own developer_instructions stay in front of the role; a broken config.toml is as good as none
  const codex = tmp();
  writeFileSync(join(codex, "config.toml"), 'developer_instructions = """\nSay "hi".\n"""\n');
  for (const plan of plans("codex", { CODEX_HOME: codex })) expect(said(plan)).toStartWith('Say "hi".\n\nYou are the Loomr lead');
  writeFileSync(join(codex, "config.toml"), "= broken");
  for (const plan of plans("codex", { CODEX_HOME: codex })) expect(said(plan)).toStartWith("You are the Loomr lead");
}, 60000);
