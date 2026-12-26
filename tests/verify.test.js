import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { evidenceReason } from "../cli/guard.js";
import { fullBody, makeEvent, readEvents, readThread } from "../cli/ledger.js";
import { FOLD_VERSION } from "../core/ledger.js";
import { quoted } from "../core/herd.js";
import { closeDb } from "../cli/db.js";
import { seed } from "./store-fixture.js";
import { pathWithIdleHc } from "./hc-stub.js";

const MAIN = join(import.meta.dir, "../cli/main.js"), made = [];
afterAll(() => { for (const root of made) { closeDb(join(root, "loomr.db")); rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } });
const short = (sha) => sha.slice(0, 7);
const WIN = process.platform === "win32", literally = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), LEFT = WIN ? "cat /proc/$!/winpid" : "echo $!";
async function until(what, act) {
  for (let i = 0; i < 1000; i++) { if (act()) return; await Bun.sleep(10); }
  throw new Error("still waiting for " + what);
}
const gone = (pid) => until("process " + pid + " to die", () => { try { process.kill(pid, 0); return false; } catch { return true; } });
const pidIn = async (path) => { await until(path, () => existsSync(path) && readFileSync(path, "utf8").endsWith("\n")); return Number(readFileSync(path, "utf8")); };

async function rig() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "verify-"))), repo = join(root, "app"), tree = join(root, "app-t"), file = join(root, "loomr.db"), ran = join(root, "ran");
  made.push(root);
  const git = (dir, ...args) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]); if (r.exitCode) throw new Error(args.join(" ") + ": " + r.stderr); return r.stdout.toString().trim(); };
  const commit = (dir, name) => { writeFileSync(join(dir, name), name + "\n"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", name); return git(dir, "rev-parse", "HEAD"); };
  git(root, "init", "-q", "-b", "main", repo);
  const base = commit(repo, "a.txt");
  git(repo, "worktree", "add", "-q", "-b", "wt/t", tree);
  const head = commit(tree, "b.txt");
  const env = { PATH: pathWithIdleHc(), HOME: root, TMPDIR: root, FEED_FILE: file, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1", LOOMR_NO_SANDBOX: "1" };
  const cli = async (args, deps = {}) => {
    try { return { err: "", ...(await run(args, { env, stdin: () => "", cwd: tree, ...deps })) }; }
    catch (e) { if (!e.exit) throw e; return { code: e.exit, out: "", err: e.message }; }
  };
  const events = () => readEvents(file), receipts = () => events().filter((e) => e.kind === "verify");
  const refused = async (args, deps) => {
    const before = events().length, r = await cli(["verify", ...args], deps);
    expect([r.code, r.out, events().length - before, existsSync(ran)]).toEqual([2, "", 0, false]);
    return r.err;
  };
  const evidence = () => cli(["reply", "T", "--kind", "evidence", "--role", "worker", "--cmd", "check", "--exit", "0", "--head", head, "done"]);
  await cli(["post", "--repo", "app", "--title", "Goal", "--thread", "T"]);
  seed(file, makeEvent({ kind: "dispatch", role: "orchestrator", author: "lead", repo: "app", thread: "T", assignee: { worker: "w", terminal: "t9", runtime: "hc", worktree: tree } }));
  await evidence();
  return { root, repo, tree, file, ran, git, commit, base, head, env, cli, events, receipts, refused, evidence, touch: ["--", "touch", ran], inner: (...args) => ["env", "FEED_FILE=" + file, "FEED_AUTHOR=lead", "FEED_LIVE=", "LOOM_NO_NOTIFY=1", process.execPath, MAIN, ...args], status: () => readThread(file, "T").status,
    verify: (argv, deps) => cli(["verify", "--thread", "T", "--", ...argv], deps), spawn: (args, more = {}) => Bun.spawn([process.execPath, MAIN, ...args], { cwd: tree, env, stdout: "pipe", stderr: "pipe", ...more }) };
}

test("a passing command is the proof: one receipt of what ran, on which tree and how it ended; the thread is VERIFIED, or OBSERVING with a setpoint", async () => {
  const r = await rig(), ok = await r.cli(["verify", "--thread", "T", "--summary", "all green", "--", "sh", "-c", "echo fine; test -f b.txt"]);
  expect([ok.code, ok.err, r.status()]).toEqual([0, "", "VERIFIED:" + short(r.head)]);
  expect(r.receipts()).toEqual([expect.objectContaining({ thread: "T", repo: "app", role: "system", author: "lead", body: null, evidence: { cmd: "sh -c 'echo fine; test -f b.txt'", exit: 0, head: r.head, tree: r.head, summary: "all green", basis: "own" } })]);
  await r.evidence();
  const watched = await r.cli(["verify", "--thread", "T", "--setpoint", "no 5xx", "--json", "--", "true"]);
  expect([watched.code, JSON.parse(watched.out), r.status()]).toEqual([0, expect.objectContaining({ id: r.receipts()[1].id, duplicate: false, repo: "app", head: r.head, tree: r.head, exit: 0, threads: ["T"], log: null }), "OBSERVING:" + short(r.head)]);
});

test("a failing command is a receipt too: loomr exits 1, the thread stays unverified, and the command ran once", async () => {
  const r = await rig(), tally = join(r.root, "tally"), bad = await r.verify(["sh", "-c", 'echo run >> "$0"; echo out; echo err >&2; exit 7', tally]);
  expect([bad.code, readFileSync(tally, "utf8"), readThread(r.file, "T").verified]).toEqual([1, "run\n", false]);
  expect(r.receipts()).toEqual([expect.objectContaining({ thread: "T", body: "out\nerr", evidence: expect.objectContaining({ exit: 7, head: r.head, tree: r.head }) })]);
  expect(bad.out).toStartWith("RED T @" + short(r.head) + " · exit 7 · not verified, recorded " + r.receipts()[0].id + "\nout\nerr\nlog: ");
  expect(readFileSync(bad.out.match(/^log: (.+)$/m)[1], "utf8")).toBe("out\nerr\n");
  expect((await r.verify(["sh", "-c", "kill -TERM $$"])).code).toBe(1);
  expect(r.receipts()[1].evidence.exit).toBe(WIN ? 15 << 8 : 143);
});

test("a failing command's receipt keeps at most the last 1200 bytes it said, in whole characters and without colour", async () => {
  const r = await rig();
  await r.verify([process.execPath, "-e", 'for (let i = 0; i < 400; i++) console.log("\\x1b[31m✗→ü line " + i + "\\x1b[0m"); process.exit(3)']);
  const body = fullBody(r.file, r.receipts()[0]), bytes = Buffer.byteLength(body);
  expect([bytes > 600, bytes <= 1200, body.endsWith("\n✗→ü line 399"), /[\u001b\uFFFD]/.test(body)]).toEqual([true, true, true, false]);
});

test("I1: --cmd and --exit are refused with the command line to run instead; nothing runs and nothing is written", async () => {
  const r = await rig(), pair = ["--repo", "app", "--head", r.head];
  for (const [args, instead] of [
    [["--thread", "T", "--cmd", "bun test", "--exit", "0"], "loomr verify --thread T -- bun test"],
    [[...pair, "--cmd", "bun test && echo 'ok'", "--exit", "0", "--retire"], "loomr verify --repo app --head " + r.head + " -- sh -c "],
    [["--thread", "T", "--cmd", "touch " + r.ran], "loomr verify --thread T -- " + (quoted(r.ran) === r.ran ? "touch " + r.ran : "sh -c " + quoted("touch " + r.ran))],
    [["--thread", "T", "--exit", "0"], "loomr verify --thread T -- <argv>"],
    [["--thread", "T", "--cmd", "x", "--exit", "0", ...r.touch], "loomr verify --thread T -- x"],
    [[...pair, "--exit", "0", ...r.touch], "loomr verify --repo app --head " + r.head + " -- <argv>"],
  ]) expect(await r.refused(args)).toContain("drop --cmd and --exit, stand where the commit is checked out and run " + instead);
  for (const args of [["--thread", "T"], ["--thread", "T", "--"], ["T", ...r.touch], ["--thread", "T", "--file", r.ran, ...r.touch]]) await r.refused(args);
  expect(r.receipts()).toEqual([]);
});

test("I4: verify stands only where the commit is: on main an unmerged branch is refused with the worktree to go to, and passes there or once main holds it", async () => {
  const r = await rig(), away = "HEAD " + short(r.base) + " of " + r.repo + " does not contain " + short(r.head), go = ". Go where that commit is checked out: cd " + quoted(r.tree);
  for (const target of [["--thread", "T"], ["--repo", "app", "--head", r.head], ["--repo", "app", "--head", short(r.head)]]) expect(await r.refused([...target, ...r.touch], { cwd: r.repo })).toBe("verify refused, nothing ran: " + away + go);
  expect(await r.refused(["--thread", "T", "--"], { cwd: r.repo })).toBe("verify refused, nothing ran: there is no command after --, and a verdict is the exit of a command loomr runs itself" + go);
  expect(await r.refused(["--thread", "T", ...r.touch], { cwd: r.root })).toBe("verify refused, nothing ran: " + r.root + " is not a git checkout with a commit" + go);
  expect(await r.refused(["--repo", "app", "--head", "f".repeat(40), ...r.touch])).toMatch(/does not contain fffffff \(.+\)$/);
  mkdirSync(join(r.tree, "deep"));
  expect((await r.verify(["test", "-f", "../b.txt"], { cwd: join(r.tree, "deep") })).code).toBe(0);
  r.git(r.repo, "merge", "-q", "--no-ff", "--no-edit", "wt/t");
  expect((await r.verify(["test", "-f", "b.txt"], { cwd: r.repo })).code).toBe(0);
  const merged = r.git(r.repo, "rev-parse", "HEAD");
  expect(r.receipts().map((e) => [e.evidence.head, e.evidence.tree])).toEqual([[r.head, r.head], [r.head, merged]]);
  expect(merged).not.toBe(r.head);
});

test("I4: a head that is no commit sha is refused, given or in the evidence, even a branch whose name reads like one: a name moves, so its receipt would hold for no commit", async () => {
  const r = await rig(), why = ", no commit sha, and a name can move. ";
  r.git(r.tree, "branch", "20261223");
  for (const name of ["HEAD", "wt/t", "refs/heads/wt/t", "20261223", r.head + "^{commit}", r.base.slice(0, 6)]) expect(await r.refused(["--repo", "app", "--head", name, ...r.touch])).toBe("verify refused, nothing ran: --head is " + name + why + "Give the sha git rev-parse prints for it");
  for (const name of ["refs/heads/wt/t", "20261223"]) {
    await r.cli(["reply", "T", "--kind", "evidence", "--role", "worker", "--cmd", "check", "--exit", "0", "--head", name, "done"]);
    expect(await r.refused(["--thread", "T", ...r.touch])).toBe("verify refused, nothing ran: the evidence of T names " + name + why + "Hand it back with loomr reply: its worker posts evidence again with the sha");
  }
});

test("I4: an uncommitted path is refused, edited, staged or untracked, even where git is told not to mention it; an ignored one is no part of the tree", async () => {
  const r = await rig(), clean = () => { r.git(r.tree, "reset", "-q", "--hard"); r.git(r.tree, "clean", "-qfd"); }, put = (name) => writeFileSync(join(r.tree, name), "draft\n");
  r.git(r.repo, "config", "status.showUntrackedFiles", "no");
  for (const [path, dirty] of [["b.txt", () => put("b.txt")], ["b.txt", () => { put("b.txt"); r.git(r.tree, "add", "b.txt"); }], ["new.txt", () => put("new.txt")], ["b.txt", () => rmSync(join(r.tree, "b.txt"))]]) {
    dirty();
    expect(await r.refused(["--thread", "T", ...r.touch])).toMatch(new RegExp("^verify refused, nothing ran: 1 uncommitted path\\(s\\) in " + literally(r.tree) + ", so no commit is what would run: .*" + path + "$"));
    clean();
  }
  writeFileSync(join(r.repo, ".git/info/exclude"), "*.log\n"); put("build.log");
  expect((await r.verify(["true"])).code).toBe(0);
});

test("I4: a HEAD that moves while the command runs leaves no receipt, whatever the command says, and loomr exits 1", async () => {
  const r = await rig(), before = r.events().length;
  for (const tail of ["", "; exit 3"]) {
    const from = short(r.git(r.tree, "rev-parse", "HEAD")), moved = await r.verify(["sh", "-c", "git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved" + tail]);
    const [said, log] = moved.err.split("\nlog: ");
    expect([moved.code, moved.out, said, log !== undefined && existsSync(log)]).toEqual([1, "", "verify wrote nothing: HEAD of " + r.tree + " moved from " + from + " to " + short(r.git(r.tree, "rev-parse", "HEAD")) + " while the command ran (exit " + (tail ? 3 : 0) + "), so no one commit was measured. Run it again", tail !== ""]);
  }
  expect([r.events().length, r.status()]).toEqual([before, "STALE"]);
});

test("I4: two failures on a head since its last evidence, counted by thread or by head, close it until its worker posts evidence again", async () => {
  const r = await rig(), pair = ["--repo", "app", "--head", r.head], next = (x) => x.out.match(/^next: .+$/m)[0];
  const first = await r.verify(["false"]), second = await r.cli(["verify", ...pair, "--", "false"]);
  expect([first.code, second.code, next(first), next(second)]).toEqual([1, 1, expect.stringContaining("failure 1 of 2 on this head"), expect.stringContaining("nothing verifies it until its worker posts evidence again")]);
  for (const target of [["--thread", "T"], pair]) expect(await r.refused([...target, ...r.touch])).toStartWith("verify refused, nothing ran: 2 verifies of " + short(r.head) + " failed since its last evidence (" + r.receipts().map((e) => e.id + " exit 1").join(", ") + ")");
  const later = r.commit(r.tree, "c.txt");
  expect((await r.cli(["verify", "--repo", "app", "--head", later, "--", "true"])).code).toBe(0);
  await r.evidence();
  expect([(await r.cli(["verify", "--thread", "T", ...r.touch])).code, existsSync(r.ran), r.status()]).toEqual([0, true, "VERIFIED:" + short(r.head)]);
});

test("I4: two failures that others record while a verify runs close the head to it too: its own pass is not written", async () => {
  const r = await rig(), late = await r.verify(["sh", "-c", '"$@"; "$@"; exit 0', "sh", ...r.inner("verify", "--repo", "app", "--head", r.head, "--", "false")]);
  expect([late.code, late.out, late.err, r.receipts().map((e) => e.evidence.exit), r.status()]).toEqual([2, "", expect.stringContaining("verify refused, nothing was written: 2 verifies of " + short(r.head)), [1, 1], "STALE"]);
});

test("I4: the command sees none of the caller's feed, terminal or outbox, stands where verify stands and has nothing on stdin", async () => {
  const r = await rig(), seen = join(r.root, "seen"), session = { FEED_TERMINAL: "t1", FEED_THREAD: "T", HC_TERMINAL_ID: "t1", HC_SCOPE: "s", LOOMR_OUTBOX: join(r.root, "outbox"), LOOMR_LIVE_WAIT: "3" };
  expect(await r.spawn(["verify", "--thread", "T", "--", ...(WIN ? [process.execPath, "-e", 'require("fs").writeFileSync(process.argv.at(-1), [...Object.entries(process.env).map((e) => e.join("=")), process.cwd(), (await Bun.stdin.text()) + "end"].join("\\n"))'] : ["sh", "-c", 'env > "$0"; { pwd -P; cat; echo end; } >> "$0"']), seen], { env: { ...r.env, ...session }, stdin: new Blob(["typed by the caller\n"]) }).exited).toBe(0);
  const lines = readFileSync(seen, "utf8").trim().split("\n");
  expect(lines.filter((l) => /^(?:FEED_|HC_|LOOMR_OUTBOX)/.test(l))).toEqual([]);
  expect(lines).toEqual(expect.arrayContaining(["LOOMR_LIVE_WAIT=3", "HOME=" + r.root]));
  expect(lines.slice(-2)).toEqual([r.tree, "end"]);
});

test("I4: what the command leaves in the background dies with it, and a command past the deadline is killed with its group and recorded as exit 124", async () => {
  const r = await rig(), left = join(r.root, "left"), late = join(r.root, "late");
  expect((await r.verify(["sh", "-c", 'sleep 300 & ' + LEFT + ' > "$0"', left])).code).toBe(0);
  await gone(await pidIn(left));
  const slow = await r.verify(["sh", "-c", 'trap "" TERM; echo started; sleep 300 & ' + LEFT + ' > "$0"; wait', late], { limitMs: 5000 });
  expect([slow.code, r.receipts().at(-1)]).toEqual([1, expect.objectContaining({ body: "started", evidence: expect.objectContaining({ exit: 124, summary: "killed after 5s" }) })]);
  await gone(await pidIn(late));
}, 30_000);

test("a loomr stopped or killed mid-run writes nothing, and the Stop gate still owes the evidence", async () => {
  const r = await rig(), before = r.events().length;
  for (const signal of WIN ? ["SIGTERM", "SIGKILL"] : ["SIGHUP", "SIGINT", "SIGTERM", "SIGKILL"]) {
    const at = join(r.root, signal), p = r.spawn(["verify", "--thread", "T", "--", "sh", "-c", WIN ? 'sleep 300 & ' + LEFT + ' > "$0"; wait' : 'echo $$ > "$0"; exec sleep 300', at]), pid = await pidIn(at);
    p.kill(signal);
    await p.exited;
    if (signal === "SIGKILL" && !WIN) process.kill(-pid, "SIGKILL");
    await gone(pid);
    expect([signal, p.signalCode ?? (WIN && p.exitCode ? signal : null), r.events().length]).toEqual([signal, signal, before]);
  }
  await r.cli(["guard", "on", "--session", "S1"]);
  const stop = () => r.cli(["guard", "stop"], { stdin: () => JSON.stringify({ session_id: "S1", cwd: r.repo, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done." }) });
  expect(await stop()).toMatchObject({ code: 2, err: evidenceReason(["T"]) });
  await r.verify(["true"]);
  expect((await stop()).code).toBe(0);
}, 30_000);

test("a command that cannot start says nothing of the commit: exit 2, and no receipt", async () => {
  const r = await rig();
  for (const argv of [["no-such-command-here"], ["./b.txt"], [""], ["bun test"]]) expect(await r.refused(["--thread", "T", "--", ...argv])).toMatch(/^verify could not start .+, nothing ran: .+a shell line goes as -- sh -c '<line>'$/);
  expect(r.receipts()).toEqual([]);
});

test("a retried verify with the same --idempotency-key runs the command once; a key that names another event is refused", async () => {
  const r = await rig(), tally = join(r.root, "tally"), keyed = (key, ...argv) => ["--thread", "T", "--idempotency-key", key, "--json", "--", ...argv];
  const [first, again] = [await r.cli(["verify", ...keyed("k1", "sh", "-c", 'echo run >> "$0"', tally)]), await r.cli(["verify", ...keyed("k1", "sh", "-c", 'echo run >> "$0"', tally)])].map((x) => JSON.parse(x.out));
  expect([again.id, first.duplicate, again.duplicate, readFileSync(tally, "utf8")]).toEqual([first.id, false, true, "run\n"]);
  await r.cli(["reply", "T", "--kind", "progress", "--idempotency-key", "k2", "a note"]);
  expect(await r.refused(keyed("k2", "touch", r.ran))).toContain("--idempotency-key k2 already names ");
});

test("a key that another event takes while the command runs is never this run's receipt: nothing is written, and a red run is not reported green", async () => {
  const r = await rig();
  for (const [key, ...args] of [["k3", "reply", "T", "--kind", "progress", "a note"], ["k4", "verify", "--thread", "T"]]) {
    const taker = r.inner(...args, "--idempotency-key", key, ...(args[0] === "verify" ? ["--", "true"] : [])), before = r.events().length;
    const late = await r.cli(["verify", "--thread", "T", "--idempotency-key", key, "--", "sh", "-c", '"$@"; echo reason; exit 3', "sh", ...taker]), [said, log] = late.err.split("\nlog: ");
    expect([late.code, late.out, r.events().length - before]).toEqual([2, "", 1]);
    expect(said).toBe("verify refused, nothing was written: --idempotency-key " + key + " already names " + r.events().at(-1).id + ", written while this command ran (exit 3)");
    expect(readFileSync(log, "utf8")).toEndWith("reason\n");
  }
});

test("verify --retire may stand in the very worktree it removes; a red one removes nothing", async () => {
  const r = await rig();
  r.git(r.repo, "merge", "-q", "--no-edit", "wt/t");
  const red = r.spawn(["verify", "--thread", "T", "--retire", "--", "false"]);
  expect([await red.exited, existsSync(r.tree)]).toEqual([1, true]);
  const green = r.spawn(["verify", "--thread", "T", "--retire", "--", "true"]), out = await new Response(green.stdout).text();
  expect([await green.exited, existsSync(r.tree), out]).toEqual([0, false, expect.stringContaining("removed " + r.tree)]);
  expect(r.receipts().map((e) => e.evidence.exit)).toEqual([1, 0]);
}, 30_000);

test("I5: a store a newer loomr moved on, before the command or while it ran, takes no receipt: exit 1 and rerun with the newer one", async () => {
  const r = await rig(), before = r.events().length, newer = String(Number(FOLD_VERSION) + 7);
  const upgrade = 'import { Database } from "bun:sqlite"; const db = new Database(process.argv.at(-1)); db.run("PRAGMA busy_timeout = 5000"); db.run("UPDATE meta SET value = \'' + newer + '\' WHERE key = \'fold_version\'"); db.close();';
  for (const argv of [[process.execPath, "-e", upgrade, r.file], ["touch", r.ran]]) expect(await r.verify(argv)).toEqual({ code: 1, out: "", err: expect.stringMatching(new RegExp("is at fold " + newer + ", written by a newer loomr than this one \\(fold " + FOLD_VERSION + "\\): nothing was written\\. Run it again with the newer loomr$")) });
  const db = new Database(r.file, { readonly: true });
  try { expect([existsSync(r.ran), db.query("SELECT COUNT(*) FROM events").values(), db.query("SELECT value FROM meta WHERE key = 'fold_version'").values()]).toEqual([false, [[before]], [[newer]]]); } finally { db.close(); }
});
