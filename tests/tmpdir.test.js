import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strays } from "./strays.js";

const ROOT = join(import.meta.dir, ".."), SCOPE = join(import.meta.dir, "tmpdir.js");
const LEAK = (name) => `import { expect, test } from "bun:test"; import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
test("${name}", () => { expect(tmpdir()).toMatch(/loomr-test-\\d+-/); const d = mkdtempSync(join(tmpdir(), "${name}-")); writeFileSync(join(d, "f"), "x"); if (process.env.KILL) process.kill(process.pid, "SIGKILL"); });`;
const SPAWN = `import { test } from "bun:test"; import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
test("spawn", () => {
  const d = mkdtempSync(join(tmpdir(), "reconcile-")), side = join(d, "side");
  const group = Bun.spawn(["sh", "-c", '(cd / && exec sleep 600) & echo $! > side; exec sleep 600'], { cwd: d, detached: true, stdio: ["ignore", "ignore", "ignore"] });
  const child = Bun.spawn(["sleep", "600"], { cwd: d, stdio: ["ignore", "ignore", "ignore"] });
  while (!existsSync(side) || !readFileSync(side, "utf8").trim()) Bun.sleepSync(10);
  writeFileSync(process.env.OUT, JSON.stringify([group.pid, Number(readFileSync(side, "utf8")), child.pid]));
  if (process.env.KILL) process.kill(process.pid, "SIGKILL");
});`;
const fixture = (names, body = LEAK) => {
  const dir = mkdtempSync(join(tmpdir(), "scope-")), base = join(dir, "tmp"), files = names.map((n) => `${n}.test.js`);
  mkdirSync(base);
  names.forEach((n) => writeFileSync(join(dir, `${n}.test.js`), typeof body === "function" ? body(n) : body));
  const run = (args = [], env = {}) => Bun.spawnSync([process.execPath, "test", "--preload", SCOPE, ...args, ...files], { cwd: dir, env: { ...process.env, TMPDIR: base, ...env }, stdout: "pipe", stderr: "pipe" });
  return { dir, base, run, done: () => rmSync(dir, { recursive: true, force: true }) };
};

test("bun test loads the TMPDIR scope before anything else", () => {
  expect(readFileSync(join(ROOT, "bunfig.toml"), "utf8")).toMatch(/preload = \["\.\/tests\/tmpdir\.js"/);
});

const SEALED = `import { expect, test } from "bun:test"; import { join } from "node:path";
test("sealed", async () => {
  const { DEFAULT_FILE } = await import(join(process.env.CLI, "db.js")), { makeRuntime } = await import(join(process.env.CLI, "runtime.js"));
  const scope = process.env.TMPDIR.replaceAll("\\\\", "/"), inside = (p) => p.replaceAll("\\\\", "/").startsWith(scope);
  expect(["FEED_THREAD", "FEED_TERMINAL", "HC_TERMINAL_ID", "REX_BLOCK", "LOOMR_OUTBOX"].filter((k) => k in process.env)).toEqual([]);
  expect([inside(process.env.FEED_FILE), inside(DEFAULT_FILE)]).toEqual([true, true]);
  for (const name of ["hc", "rex"]) expect(Bun.spawnSync([name, "ls"], { stderr: "pipe" }).stderr.toString()).toContain("a test run has no terminals");
  await expect(makeRuntime("hc").liveStatus()).rejects.toThrow(/hc did not answer/);
  const child = Bun.spawnSync([process.execPath, "-e", "console.log(process.env.FEED_THREAD ?? 'none')"], { stdout: "pipe" });
  expect(child.stdout.toString().trim()).toBe("none");
});`;

test("a run inside a Loomr worker sees none of its ledger, terminal or outbox, and no real hc or rex", () => {
  const f = fixture(["sealed"], SEALED), leak = join(f.dir, "leak");
  const r = f.run([], { CLI: join(ROOT, "cli"), FEED_FILE: join(leak, "loomr.db"), FEED_THREAD: "T1", FEED_TERMINAL: "t1", HC_TERMINAL_ID: "t1", REX_BLOCK: "b1", LOOMR_OUTBOX: leak });
  expect([r.exitCode, r.stderr.toString()]).toEqual([0, expect.stringContaining(" 0 fail")]);
  f.done();
});

for (const [how, args] of [["one file", null], ["several files in one process", []], ["--parallel, a fresh scope per file", ["--parallel=2"]]])
  test(`what a run leaves in its TMPDIR is gone when it ends: ${how}`, () => {
    const f = fixture(args ? ["uninstall", "lead", "self"] : ["uninstall"]), r = f.run(args ?? []);
    expect([r.exitCode, r.stderr.toString()]).toEqual([0, expect.stringContaining(" 0 fail")]);
    expect(readdirSync(f.base)).toEqual([]);
    f.done();
  });

test("a run killed by SIGKILL cannot clean up; the next run removes its dir by the dead pid and leaves a live run's alone", () => {
  const f = fixture(["self"]);
  expect(f.run([], { KILL: "1" }).signalCode).toBe("SIGKILL");
  expect(readdirSync(f.base)).toEqual([expect.stringMatching(/^loomr-test-\d+-/)]);
  const live = `loomr-test-${process.pid}-live`;
  mkdirSync(join(f.base, live));
  expect(f.run().exitCode).toBe(0);
  expect(readdirSync(f.base)).toEqual([live]);
  f.done();
});

const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };
const allGone = (pids) => { for (let i = 0; i < 200 && !pids.every(gone); i++) Bun.sleepSync(10); return pids.filter((p) => !gone(p)); };

test("no process a test started in its temp dir outlives the run: each one's whole group is killed", () => {
  const f = fixture(["reconcile"], SPAWN), out = join(f.dir, "pids"), r = f.run([], { OUT: out });
  const pids = JSON.parse(readFileSync(out, "utf8"));
  expect([r.exitCode, r.stderr.toString()]).toEqual([0, expect.stringMatching(/killed 2 processes a test left/)]);
  expect([strays([f.base]), allGone(pids)]).toEqual([[], []]);
  f.done();
});

test("a run killed by SIGKILL leaves its processes behind; the next run kills them before it removes their dir", () => {
  const f = fixture(["reconcile"], SPAWN), out = join(f.dir, "pids");
  expect(f.run([], { OUT: out, KILL: "1" }).signalCode).toBe("SIGKILL");
  const pids = JSON.parse(readFileSync(out, "utf8"));
  expect(strays([f.base]).map((p) => p.pid).sort()).toEqual([pids[0], pids[2]].sort());
  expect(f.run([], { OUT: join(f.dir, "pids2") }).exitCode).toBe(0);
  expect([readdirSync(f.base), strays([f.base]), allGone(pids)]).toEqual([[], [], []]);
  f.done();
});
