import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerLimit, makeRuntime, NoAnswer, spawnExec } from "../cli/runtime.js";
import { listLiveOrchestrators } from "../cli/terminals.js";
import { flushNotifyQueue, tickWorkerWatchdog } from "../cli/notify-queue.js";
import { nudgeIdle } from "../cli/serve-loop.js";
import { readEvents } from "../cli/ledger.js";
import { run } from "../cli/feed.js";
import { queued } from "./store-fixture.js";

const WIN = process.platform === "win32";
const fresh = () => realpathSync(mkdtempSync(join(tmpdir(), "runtime-")));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

test("only hc and rex calls have a limit; a send and an interrupt wait longer, git and a check never stop", () => {
  expect(answerLimit(["hc", "ls", "--json"])).toBe(15_000);
  expect(answerLimit(["C:/tools/hc.exe", "send", "t1", "x"])).toBe(75_000);
  expect(answerLimit(["hc", "run", "--bg"])).toBe(30_000);
  expect(answerLimit(["hc", "interrupt", "--json", "--timeout", "30", "t1"])).toBe(45_000);
  expect(answerLimit(["/opt/rex", "block", "ls"])).toBe(15_000);
  expect(answerLimit(["git", "status"])).toBeNull();
  expect(answerLimit(["sh", "-c", "hc ls"])).toBeNull();
});

function hungHc(dir) {
  const pidFile = join(dir, "pid"), script = join(dir, "hang.js");
  writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const bin = join(dir, WIN ? "hc.cmd" : "hc");
  writeFileSync(bin, WIN ? `@"${process.execPath}" "${script}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`);
  if (!WIN) chmodSync(bin, 0o755);
  return { bin, pidFile };
}

test("a hung hc call ends at its limit with a failure, and what it started is gone", async () => {
  const { bin, pidFile } = hungHc(fresh()), began = Date.now();
  const r = await spawnExec([bin, "ls", "--json"], { limitMs: 3000 });
  expect(r).toEqual({ code: 124, stdout: "", stderr: (WIN ? "hc.cmd" : "hc") + " ls timed out after 3s" });
  expect(Date.now() - began).toBeLessThan(10_000);
  expect(existsSync(pidFile)).toBe(true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(50);
  expect(alive(pid)).toBe(false);
}, 20_000);

const answers = {
  "a non-zero exit": async () => ({ code: 1, stdout: "", stderr: "daemon not running" }),
  "a timeout": async () => ({ code: 124, stdout: "", stderr: "hc ls timed out after 15s" }),
  "output that is no list": async () => ({ code: 0, stdout: "Usage: hc", stderr: "" }),
  "an object without terminals": async () => ({ code: 0, stdout: "{}", stderr: "" }),
  "a missing program": async () => { throw new Error("spawn hc ENOENT"); },
};

test("a runtime that fails or prints garbage is unknown, never an empty list", async () => {
  for (const exec of Object.values(answers)) {
    const rt = makeRuntime("hc", { exec });
    expect((await rt.status()).ok).toBe(false);
    await expect(rt.liveStatus()).rejects.toThrow(NoAnswer);
    await expect(rt.isLive("t1")).rejects.toThrow("hc did not answer");
    await expect(listLiveOrchestrators({ file: null, exec })).rejects.toThrow(NoAnswer);
  }
  const none = makeRuntime("hc", { exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }) });
  expect(await none.status()).toEqual({ ok: true, live: new Map(), why: null });
});

async function rig() {
  const dir = fresh(), repo = join(dir, "app"), file = join(dir, "feed.db"), live = new Set(), sends = [];
  const git = (args) => spawnExec(["git", ...args]);
  await git(["init", "-q", "-b", "main", repo]);
  await git(["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const hc = { down: false };
  const exec = async (cmd) => {
    if (cmd[0] !== "hc") return spawnExec(cmd);
    if (hc.down) return { code: 124, stdout: "", stderr: "hc ls timed out after 15s" };
    if (cmd[1] === "run") { live.add("t100"); return { code: 0, stdout: '{"address":"t100"}', stderr: "" }; }
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [...live].map((address) => ({ address, state: "live" })) }), stderr: "" };
    if (cmd[1] === "send") sends.push(cmd);
    if (cmd[1] === "kill") live.delete(cmd[2]);
    return { code: 0, stdout: "", stderr: "" };
  };
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" };
  const r = (args, more = {}) => run(args, { env: { ...env, ...more }, exec, stdin: () => "" });
  await r(["post", "--repo", "app", "--title", "T1", "--thread", "T1"]);
  await r(["dispatch", "T1", "--launch", "--runtime", "hc", "--repo-dir", repo, "--cmd", "true"]);
  const seat = (await readEvents(file)).findLast((e) => e.kind === "dispatch").assignee;
  return { file, exec, hc, r, live, sends, repo, seat };
}

test("with hc down, a thread is not dispatched again, is not pruned, and reads as unknown, not gone", async () => {
  const c = await rig();
  c.hc.down = true;
  await expect(c.r(["dispatch", "T1", "--worker", "w2", "--terminal", "t2", "--accept", "x"])).rejects.toThrow("may still hold T1");
  for (const args of [["ls"], ["show", "T1"], ["brief", "--repo", "app"], ["ls", "--filter", "live"]]) {
    const { out } = await c.r(args);
    expect(out).toContain("UNKNOWN:t100");
    expect(out).toContain("hc did not answer");
  }
  expect((await c.r(["ls", "--stale"])).out).not.toContain("T1");
  const later = await run(["prune", "--older-than", "48h"], { env: { FEED_FILE: c.file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1" }, exec: c.exec, now: Date.now() + 3 * 86400_000 });
  expect(later.out).toContain("nothing to prune");
  expect(later.out).toContain("their threads are kept");
  const sent = [];
  expect(await nudgeIdle({ file: c.file, env: {}, exec: c.exec, now: Date.now() + 3 * 86400_000, chat: { running: () => true, ipc: async (...a) => sent.push(a) } })).toBe(0);
  expect(sent).toEqual([]);
  expect((await readEvents(c.file)).some((e) => e.kind === "withdraw")).toBe(false);
});

test("with hc down, retiring keeps the worktree and the terminal, one question for all of them", async () => {
  const c = await rig();
  await c.r(["withdraw", "T1", "dropped"], { LOOMR_NO_SANDBOX: "1" });
  expect(existsSync(c.seat.worktree)).toBe(false);
  const d = await rig();
  d.hc.down = true;
  const out = (await d.r(["withdraw", "T1", "dropped"])).out;
  expect(out).toContain("kept T1 · hc did not answer");
  expect(existsSync(d.seat.worktree)).toBe(true);
  expect(d.live.has("t100")).toBe(true);
  await expect(d.r(["retire", "T1"])).resolves.toMatchObject({ code: 1 });
});

test("with hc down, a notice waits instead of being dropped, and a worker is not declared offline", async () => {
  const c = await rig();
  c.hc.down = true;
  const said = await c.r(["reply", "T1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "abc1234", "--summary", "green", "done"], { FEED_TERMINAL: "t100", FEED_AUTHOR: "w" });
  expect(said.out).toContain("waiting: hc did not answer");
  expect(queued(c.file).map((q) => q.thread)).toEqual(["T1"]);
  expect(await flushNotifyQueue({ file: c.file, env: {}, exec: c.exec })).toEqual({ sent: 0, dropped: 0, pending: 1 });
  const garbage = async () => ({ code: 0, stdout: "not json", stderr: "" });
  expect((await tickWorkerWatchdog({ file: c.file, exec: garbage, now: Date.now() + 3600_000 })).escalated).toEqual([]);
});
