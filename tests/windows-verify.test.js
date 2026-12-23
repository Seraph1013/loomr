import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb } from "../cli/db.js";
import { run } from "../cli/feed.js";
import { readEvents, readThread } from "../cli/ledger.js";

const win = test.skipIf(process.platform !== "win32"), MAIN = join(import.meta.dir, "../cli/main.js"), made = [];
afterAll(() => { for (const d of made) { closeDb(join(d, "loomr.db")); rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(what, act) { for (let i = 0; i < 1000; i++) { if (act()) return; await Bun.sleep(10); } throw new Error("still waiting for " + what); }
const pidIn = async (path) => { await until(path, () => existsSync(path) && readFileSync(path, "utf8").trim()); return Number(readFileSync(path, "utf8")); };

async function rig() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wv-"))), repo = join(root, "app"), file = join(root, "loomr.db");
  made.push(root);
  const git = (...args) => { const r = Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]); if (r.exitCode) throw new Error(args.join(" ") + ": " + r.stderr); return r.stdout.toString().trim(); };
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "a.txt"), "a\n"); git("add", "-A"); git("commit", "-q", "-m", "a");
  const head = git("rev-parse", "HEAD"), env = { ...process.env, HOME: root, USERPROFILE: root, FEED_FILE: file, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" };
  const cli = async (args, deps = {}) => { try { return { err: "", ...(await run(args, { env, stdin: () => "", cwd: repo, ...deps })) }; } catch (e) { if (!e.exit) throw e; return { code: e.exit, out: "", err: e.message }; } };
  await cli(["post", "--repo", "app", "--title", "Goal", "--thread", "T"]);
  await cli(["reply", "T", "--kind", "evidence", "--role", "worker", "--cmd", "check", "--exit", "0", "--head", head, "done"]);
  return { root, repo, file, env, head, git, cli, verify: (argv, deps) => cli(["verify", "--thread", "T", "--", ...argv], deps), receipts: () => readEvents(file).filter((e) => e.kind === "verify"), status: () => readThread(file, "T").status };
}

win("the whole exit code is recorded: one whose low byte is 0 is a failure, a crash keeps its code", async () => {
  for (const [said, exit] of [["256", 256], ["65536", 65536], ["-1073741819", 3221225477], ["-1", 4294967295]]) {
    const r = await rig(), v = await r.verify(["cmd", "/c", "exit", said]);
    expect([said, v.code, r.receipts().map((e) => e.evidence.exit), readThread(r.file, "T").verified]).toEqual([said, 1, [exit], false]);
  }
}, 30_000);

const GRANDCHILD = (path) => "const p = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(300000)'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] }); p.unref(); require('fs').writeFileSync(" + JSON.stringify(path) + ", String(p.pid));";

win("a detached process the command leaves behind dies with it, and so does the tree of one past its deadline", async () => {
  const r = await rig(), left = join(r.root, "left"), late = join(r.root, "late");
  expect((await r.verify([process.execPath, "-e", GRANDCHILD(left) + " process.exit(0)"])).code).toBe(0);
  const a = await pidIn(left);
  await until("the detached process to die", () => !alive(a));
  const slow = await r.verify([process.execPath, "-e", GRANDCHILD(late) + " console.log('started'); await Bun.sleep(300000)"], { limitMs: 4000 }), b = await pidIn(late);
  expect([slow.code, r.receipts().at(-1).evidence.exit, r.receipts().at(-1).evidence.summary]).toEqual([1, 124, "killed after 4s"]);
  await until("the late process to die", () => !alive(b));
}, 30_000);

win("a loomr killed mid-run takes the whole tree with it and writes nothing", async () => {
  const r = await rig(), at = join(r.root, "at");
  const p = Bun.spawn([process.execPath, MAIN, "verify", "--thread", "T", "--", process.execPath, "-e", GRANDCHILD(at) + " await Bun.sleep(300000)"], { cwd: r.repo, env: r.env, stdio: ["ignore", "ignore", "ignore"] }), pid = await pidIn(at);
  p.kill("SIGKILL");
  await p.exited;
  await until("the tree to die", () => !alive(pid));
  expect([r.receipts(), r.status()]).toEqual([[], "OPEN"]);
}, 30_000);

win("a refusal inside the right worktree does not send the caller to where they already are", async () => {
  const r = await rig();
  await r.cli(["dispatch", "T", "--worker", "w", "--terminal", "t1", "--worktree", r.repo, "--accept", "go"]);
  writeFileSync(join(r.repo, "new.txt"), "x");
  mkdirSync(join(r.repo, "deep"));
  const v = await r.verify(["cmd", "/c", "exit", "0"], { cwd: join(r.repo, "deep") });
  expect([v.code, v.err.includes("uncommitted path"), v.err.includes("Go where that commit")]).toEqual([2, true, false]);
});
