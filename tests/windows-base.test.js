import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { closeDb } from "../cli/db.js";
import { makeEvent, readEvents } from "../cli/ledger.js";
import { migrate, rollback } from "../cli/migrate.js";

const WIN = process.platform === "win32", MAIN = join(import.meta.dir, "../cli/main.js"), GUARD = pathToFileURL(join(import.meta.dir, "../cli/guard.js")).href;
const temp = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)));

function sandbox() {
  const home = temp("wb-home-"), env = { ...process.env, HOME: home, USERPROFILE: home, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" };
  for (const key of ["FEED_FILE", "LOOMR_OUTBOX", "LOOMR_CONFIG", "HC_TERMINAL_ID", "REX_BLOCK", "CLAUDE_CODE_SESSION_ID"]) delete env[key];
  return { home, env };
}
// The write comes after the child is already waiting on the pipe, which is where Bun on Windows gave up.
async function loomr(args, { env, cwd, input }) {
  const p = Bun.spawn([process.execPath, MAIN, ...args], { env, cwd, stdin: input === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe" });
  if (input !== undefined) { await Bun.sleep(300); p.stdin.write(input); p.stdin.end(); }
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}
function leadWithRepo() {
  const { home, env } = sandbox(), repo = temp("wb-repo-");
  mkdirSync(join(repo, ".git"));
  writeFileSync(join(repo, "a.js"), "x\n");
  mkdirSync(join(home, "loomr/.state/orchestrators"), { recursive: true });
  return { home, env, repo, edit: JSON.stringify({ session_id: "S1", tool_name: "Edit", cwd: repo, tool_input: { file_path: join(repo, "a.js") } }) };
}

test("post --body - stores what arrives on stdin", async () => {
  const { home, env } = sandbox();
  const posted = await loomr(["post", "--repo", "demo", "--title", "t", "--body", "-"], { env, cwd: home, input: "body from stdin" });
  expect([posted.code, posted.out.startsWith("ok "), posted.err]).toEqual([0, true, ""]);
  expect(readEvents(join(home, "loomr/.state/loomr.db")).map((e) => e.body)).toEqual(["body from stdin"]);
  closeDb(join(home, "loomr/.state/loomr.db"));
});

test("guard reads the hook input from stdin and refuses a lead's repo edit", async () => {
  const { home, env, edit } = leadWithRepo();
  await loomr(["guard", "on", "--session", "S1"], { env, cwd: home });
  const hooked = await loomr(["guard"], { env, cwd: home, input: edit });
  expect([hooked.code, hooked.err.includes("A lead session does not edit repo code")]).toEqual([2, true]);
});

test("guard lets empty input and broken JSON through, as it always has", async () => {
  const { home, env } = leadWithRepo();
  await loomr(["guard", "on", "--session", "S1"], { env, cwd: home });
  for (const input of ["", "{not json"]) expect((await loomr(["guard"], { env, cwd: home, input })).code).toBe(0);
});

test.if(WIN)("without HOME the ledger, config and guard marker live in the user profile, not in the current directory", async () => {
  const { home, env } = sandbox(), cwd = temp("wb-cwd-");
  delete env.HOME;
  expect((await loomr(["post", "--repo", "demo", "--title", "t"], { env, cwd })).code).toBe(0);
  expect((await loomr(["guard", "on", "--session", "S1"], { env, cwd })).code).toBe(0);
  expect([existsSync(join(home, "loomr/.state/loomr.db")), existsSync(join(home, "loomr/.state/orchestrators")), readdirSync(cwd)]).toEqual([true, true, []]);
  const { configPath } = await import("../cli/config.js");
  expect(configPath({ USERPROFILE: home })).toBe(home + "/.config/loomr/config.json");
});

// repoRoot loops synchronously, so only a child process with a deadline can tell a hang from an answer.
function verdictOf(file, home) {
  const code = `const { verdict } = await import(${JSON.stringify(GUARD)}); process.stdout.write(String(verdict({ tool_name: "Edit", cwd: ${JSON.stringify(tmpdir())}, tool_input: { file_path: ${JSON.stringify(file)} } }, ${JSON.stringify(home)}) !== null));`;
  const p = Bun.spawnSync([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  return p.exitCode === 0 ? p.stdout.toString() : "no answer (exit " + p.exitCode + "): " + p.stderr.toString();
}

test("guard answers for a code file that is in no repo, up to the filesystem root", () => {
  const { home } = sandbox(), root = parse(tmpdir()).root;
  for (const file of [join(temp("wb-outside-"), "a.js"), join(root, "a.js")]) expect([file, verdictOf(file, home)]).toEqual([file, "false"]);
}, 30_000);

test.if(WIN)("guard answers for a code file on a UNC share", () => {
  const { home } = sandbox();
  for (const file of ["\\\\localhost\\loomr-no-such-share\\a.js", "\\\\localhost\\loomr-no-such-share\\deep\\dir\\a.js"]) expect([file, verdictOf(file, home)]).toEqual([file, "false"]);
}, 30_000);

test.if(WIN)("a repo under the user's .claude is still left alone however HOME is spelled", () => {
  const { home } = sandbox();
  mkdirSync(join(home, ".claude/.git"), { recursive: true });
  for (const spelled of [home, home.replaceAll("\\", "/"), home.toUpperCase()]) expect([spelled, verdictOf(join(home, ".claude", "a.js"), spelled)]).toEqual([spelled, "false"]);
}, 30_000);

function oldStore() {
  const dir = temp("wb-old-"), ts = Date.parse("2026-12-20T10:00:00Z");
  const events = ["A", "B"].map((thread, i) => makeEvent({ kind: "intent", repo: "app", author: "lead", role: "orchestrator", thread, title: thread }, ts + i));
  writeFileSync(join(dir, "feed-v2.jsonl"), events.map((e) => JSON.stringify(e) + "\n").join(""));
  mkdirSync(join(dir, "lead-cursors"));
  writeFileSync(join(dir, "lead-cursors/app%40t1.json"), JSON.stringify({ id: events[0].id, n: 1 }) + "\n");
  return { dir, events, feed: join(dir, "feed-v2.jsonl") };
}
const contents = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes("backup-pre-sqlite-") && !e.name.startsWith("loomr.db") && !e.parentPath.includes("loomr.db."))
  .map((e) => [join(e.parentPath, e.name).slice(dir.length), readFileSync(join(e.parentPath, e.name), "utf8")]));

test("migrate moves an old store and rollback puts it back byte for byte", () => {
  const { dir, events, feed } = oldStore(), before = contents(dir);
  const done = migrate({ feed });
  expect(readEvents(done.to)).toEqual(events);
  closeDb(done.to);
  expect(existsSync(feed)).toBe(false);
  rollback({ backup: done.backup });
  expect(contents(dir)).toEqual(before);
});

test("a migration that fails while moving leaves the old store as it was", () => {
  const { dir, feed } = oldStore(), before = contents(dir);
  let moved = 0;
  const move = (from, to) => { if (moved++) throw new Error("disk said no"); renameSync(from, to); };
  expect(() => migrate({ feed, move })).toThrow("disk said no");
  expect([contents(dir), readdirSync(dir).filter((n) => n.startsWith("loomr.db") || n.startsWith("backup-"))]).toEqual([before, []]);
});

const CLI = pathToFileURL(join(import.meta.dir, "../cli") + "/").href;
function child(body, ...args) {
  const script = join(temp("wb-script-"), "run.mjs");
  writeFileSync(script, body);
  return Bun.spawnSync([process.execPath, script, ...args], { stdout: "pipe", stderr: "pipe" });
}

test("a migration killed between two moves is named by the next run, and --rollback restores every file", () => {
  const { dir, feed } = oldStore(), before = contents(dir);
  const killed = child(`import { renameSync } from "node:fs"; const { migrate } = await import("${CLI}migrate.js");
let n = 0; migrate({ feed: process.argv[2], move: (a, b) => { if (n++) process.kill(process.pid, "SIGKILL"); renameSync(a, b); } });`, feed);
  expect(killed.exitCode).not.toBe(0);
  const backup = join(dir, readdirSync(dir).find((n) => n.startsWith("backup-pre-sqlite-")));
  expect(() => migrate({ feed })).toThrow("an earlier migration stopped halfway");
  rollback({ backup });
  expect(contents(dir)).toEqual(before);
});

// Windows will not rename a file another handle has open, so there the rollback waits for the reader to close.
test("a rollback keeps what a killed writer left in the log, also when a reader held the database at the first try", () => {
  const { dir, feed } = oldStore(), before = contents(dir), { backup, to } = migrate({ feed });
  const since = makeEvent({ kind: "intent", repo: "app", author: "lead", role: "orchestrator", thread: "C", title: "since" });
  const writer = child(`const { appendEvents } = await import("${CLI}ledger.js");
appendEvents(process.argv[2], () => [${JSON.stringify(since)}]); process.kill(process.pid, "SIGKILL");`, to);
  expect([writer.exitCode === 0, statSync(to + "-wal").size > 0]).toEqual([false, true]);
  const reader = new Database(to, { readonly: true });
  reader.query("SELECT COUNT(*) FROM events").get();
  if (WIN) expect(() => rollback({ backup })).toThrow("the rollback stopped halfway (EBUSY");
  if (WIN) expect([existsSync(to), existsSync(feed)]).toEqual([true, false]);
  reader.close();
  const { aside, written_since } = rollback({ backup });
  expect([contents(dir), written_since]).toEqual([before, 1]);
  const kept = new Database(aside, { readonly: true });
  expect(kept.query("SELECT COUNT(*) AS n FROM events").get().n).toBe(3);
  kept.close();
});

