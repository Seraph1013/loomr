import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { readEvents, readThread } from "../cli/ledger.js";
import { makeRuntime, spawnExec, startReport } from "../cli/runtime.js";
import { unconfinedArgv } from "../cli/confine.js";
import { trustOf } from "../cli/winbox.js";
import { makeJob } from "../cli/win32.js";

const win = test.skipIf(process.platform !== "win32"), MAIN = join(import.meta.dir, "../cli/main.js"), temp = () => mkdtempSync(join(tmpdir(), "unconfined-"));
const until = async (f, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(40)) { const r = f(); if (r) return r; } return null; };
const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };

const OUTER = `import { makeJob } from ${JSON.stringify(join(import.meta.dir, "../cli/win32.js"))};
import { dlopen } from "bun:ffi";
const me = dlopen("kernel32.dll", { GetCurrentProcess: { args: [], returns: "u64" } }).symbols.GetCurrentProcess();
makeJob({ flags: 0 }).add(me);
const p = Bun.spawn(process.argv.slice(2), { stdio: ["ignore", "ignore", "pipe"] });
const err = await new Response(p.stderr).text(); if (await p.exited) await Bun.write(process.env.OUT_ERR, err);
`;
const WORKER = `import { writeFileSync } from "node:fs"; import { spawn } from "node:child_process";
const [, me, out, main, file, role] = process.argv, ask = (env) => [["reply", "T", "--kind", "reply", "--role", "human", "--approve", "ok"], ["limit", "add", "x"], ["limit", "drop", "t1"]].map((a) => { const r = Bun.spawnSync([process.execPath, main, ...a], { env }); return [r.exitCode, String(r.stderr)]; });
const bare = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TEMP, FEED_FILE: file, USERPROFILE: process.env.USERPROFILE };
if (role !== "away") spawn(process.execPath, [me, out, main, file, "away"], { detached: true, stdio: "ignore", env: bare }).unref(); else await Bun.sleep(300);
writeFileSync(out + (role === "away" ? ".away" : ".own"), JSON.stringify({ pid: process.pid, got: ask(role === "away" ? process.env : { ...process.env, FEED_FILE: file }) }));
setInterval(() => {}, 1000);
`;
win("six unconfined workers under six outer jobs run at once; none, nor a detached child with a clean environment, speaks for the person; the person still does, also after the first ends", async () => {
  const dir = temp(), file = join(dir, "loomr.db"), outer = join(dir, "outer.js"), worker = join(dir, "worker.js"), procs = [];
  writeFileSync(outer, OUTER); writeFileSync(worker, WORKER);
  const env = { ...process.env, FEED_FILE: file, HOME: dir };
  Bun.spawnSync(["git", "init", "-q", dir]);
  await run(["post", "--repo", "app", "--title", "T", "--thread", "T"], { env });
  await run(["reply", "T", "--kind", "blocked", "--role", "lead", "--blocked-kind", "awaiting_approval", "ship?"], { env });
  const events = readEvents(file).length;
  try {
    for (let i = 0; i < 6; i++) procs.push(Bun.spawn([process.execPath, outer, ...unconfinedArgv([process.execPath, worker, join(dir, "w" + i), MAIN, file], dir)], { env: { ...env, OUT_ERR: join(dir, "err" + i) }, stdio: ["ignore", "ignore", "ignore"] }));
    const says = [];
    for (let i = 0; i < 6; i++) for (const kind of [".own", ".away"]) says.push(JSON.parse(await until(() => read(join(dir, "w" + i + kind)), 40_000) ?? '"nothing: ' + (read(join(dir, "err" + i)) ?? "").trim().replace(/["\\\r\n]/g, " ") + '"'));
    expect(says.map((s) => s.got?.map(([code]) => code > 0) ?? s)).toEqual(Array(12).fill([true, true, true]));
    for (const { got } of says) for (const [, err] of got) expect(err).toMatch(/refused/);
    expect(says.map((s) => trustOf(s.pid).why)).toEqual(says.map((s) => "process " + s.pid + " belongs to an unconfined worker"));
    expect([readEvents(file).length, readThread(file, "T").approval]).toEqual([events, null]);
    expect(trustOf(process.pid).ok).toBe(true);
    procs[0].kill(); await procs[0].exited;
    expect([trustOf(says[2].pid).ok, trustOf(says[3].pid).ok, trustOf(process.pid).ok]).toEqual([false, false, true]);
  } finally { for (const p of procs) p.kill(); await Promise.all(procs.map((p) => p.exited)); }
});

win("a program that holds the old mark's name neither frees a worker nor shuts out the person", async () => {
  const job = makeJob({ name: "Local\\loomr-unconfined-workers", flags: 0 }), dir = temp(), js = join(dir, "s.js");
  try {
    writeFileSync(js, "setInterval(() => {}, 1000); require('fs').writeFileSync(process.argv[2], String(process.pid));");
    const p = Bun.spawn(unconfinedArgv([process.execPath, js, join(dir, "pid")], dir), { stdio: ["ignore", "ignore", "ignore"] }), pid = Number(await until(() => read(join(dir, "pid"))));
    try { expect([trustOf(pid).ok, trustOf(process.pid).ok]).toEqual([false, true]); } finally { p.kill(); await p.exited; }
  } finally { job.close(); }
});

function rig() {
  const dir = temp(), repo = join(dir, "app"), file = join(dir, "state", "loomr.db"), live = new Map(), closed = [], start = { env: process.env };
  for (const a of [["init", "-q", "-b", "main", repo], ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]]) Bun.spawnSync(["git", ...a]);
  const exec = async (cmd) => {
    if (cmd[0] !== "hc") return spawnExec(cmd);
    const say = (o, code = 0) => ({ code, stdout: JSON.stringify(o), stderr: "" });
    if (cmd[1] === "run") { const id = "t" + (live.size + 50); live.set(id, Bun.spawn(cmd.slice(cmd.indexOf("--") + 1), { cwd: cmd[cmd.indexOf("--cwd") + 1], env: start.env, stdio: ["ignore", "ignore", "ignore"] })); return say({ address: id }); }
    if (cmd[1] === "get") { const p = live.get(cmd[2]); return p ? say({ state: p.exitCode === null ? "live" : "finished", exit_code: p.exitCode }) : say({ error: { kind: "not_found" } }, 1); }
    if (cmd[1] === "kill" || cmd[1] === "rm") { closed.push(cmd.slice(1).join(" ")); live.get(cmd[2])?.kill(); return say({}); }
    return say({ terminals: [] });
  };
  const env = { ...process.env, HOME: dir, FEED_FILE: file, FEED_AUTHOR: "a", LOOM_NO_NOTIFY: "1" }, cli = (...a) => run(a, { env, exec, cwd: repo, agentCaller: async () => null, parent: () => "hc.exe" }).then((r) => r, (e) => ({ code: e.exit ?? 99, out: "", err: e.message }));
  return { start, dir, repo, file, live, closed, exec, cli, launch: (t, cmd) => cli("post", "--repo", "app", "--title", "T", "--thread", t, "--no-words", "--launch", "--cmd", cmd, "--no-sandbox", "--runtime", "hc", "--repo-dir", repo) };
}
win("a worker that does not start is reported with the reason, leaves no dispatch, and can be sent again; one that starts is launched", async () => {
  const r = rig(), bad = await makeRuntime("hc", { exec: r.exec }).launch({ cwd: r.repo, argv: unconfinedArgv(["no-such-engine", "x"], r.repo), label: "B" });
  expect(bad).toMatchObject({ ok: false, id: null });
  expect(bad.note).toContain("no-such-engine is not found on PATH");
  expect(r.closed.length).toBe(2);
  r.start.env = { ...process.env, PATH: process.env.PATH.split(";").filter((d) => !existsSync(join(d, "cmd.exe"))).join(";") };
  const failed = await r.launch("BAD", "exit 0");
  r.start.env = process.env;
  expect([failed.code, failed.err]).toEqual([1, expect.stringContaining("the worker did not start: cmd.exe is not found")]);
  expect(readEvents(r.file).map((e) => e.kind)).toEqual(["intent"]);
  expect(readThread(r.file, "BAD")).toMatchObject({ status: "OPEN", terminal: null });
  const good = await r.launch("GOOD", "ping -n 30 127.0.0.1");
  try { expect([good.err, good.code]).toEqual([undefined, 0]); expect(good.out).toContain("launched hc"); expect(good.out).not.toContain("not confirmed"); expect(readThread(r.file, "GOOD").terminal).toBeTruthy(); }
  finally { for (const p of r.live.values()) p.kill(); }
  expect(readdirSync(tmpdir()).filter((f) => f.startsWith("loomr-start-"))).toEqual([]);
});

test("the wait for a start: a slow one is not a failure, a dead terminal is, and hc knowing nothing is said", async () => {
  const dir = temp(), ready = join(dir, "r.json"), live = async () => ({ known: true, gone: null }), go = (o) => startReport({ id: "t1", ready, look: live, lookMs: 20, ...o });
  setTimeout(() => writeFileSync(ready, '{"ok":true}'), 400);
  expect(await go({})).toEqual({ ok: true });
  writeFileSync(ready, '{"ok":false,"why":"no mark"}');
  expect(await go({})).toEqual({ ok: false, why: "no mark" });
  const none = join(dir, "none");
  expect(await go({ ready: none, look: async () => ({ known: true, gone: "its terminal ended with exit 2" }) })).toEqual({ ok: false, why: "its terminal ended with exit 2" });
  expect((await go({ ready: none, startMs: 150 })).ok).toBe(true);
  expect((await go({ ready: none, startMs: 150 })).unsure).toContain("do not dispatch the thread again");
  expect((await go({ ready: none, look: async () => ({ known: false }) })).unsure).toContain("does not say");
});
