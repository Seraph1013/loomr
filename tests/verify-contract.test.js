import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb } from "../cli/db.js";
import { contractSteps, findSh } from "../cli/contract.js";
import { run } from "../cli/feed.js";
import { readEvents, readThread } from "../cli/ledger.js";

const WIN = process.platform === "win32", made = [], win = test.skipIf(!WIN);
afterAll(() => { for (const d of made) { closeDb(join(d, "loomr.db")); rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } });

async function rig(check) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "vc-"))), repo = join(root, "app"), tree = join(root, "app-t"), file = join(root, "loomr.db");
  made.push(root);
  const git = (dir, ...args) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]); if (r.exitCode) throw new Error(args.join(" ") + ": " + r.stderr); return r.stdout.toString().trim(); };
  const commit = (dir, name, text = name) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), text); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", name); return git(dir, "rev-parse", "HEAD"); };
  const contract = (text) => JSON.stringify({ version: 1, critical: [], check: text, deliver: "true" });
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  commit(repo, "a.txt");
  if (check) commit(repo, ".loomr/contract.json", contract(check));
  git(repo, "worktree", "add", "-q", "-b", "wt/t", tree);
  const head = commit(tree, "b.txt"), env = { ...process.env, HOME: root, USERPROFILE: root, FEED_FILE: file, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" };
  const cli = async (args, deps = {}) => { try { return { err: "", ...(await run(args, { env, stdin: () => "", cwd: tree, ...deps })) }; } catch (e) { if (!e.exit) throw e; return { code: e.exit, out: "", err: e.message }; } };
  const evidence = (h) => cli(["reply", "T", "--kind", "evidence", "--role", "worker", "--cmd", "check", "--exit", "0", "--head", h, "done"]);
  await cli(["post", "--repo", "app", "--title", "Goal", "--thread", "T"]);
  await evidence(head);
  return { root, repo, tree, file, head, git, commit, contract, evidence, cli, verify: (argv, ...more) => cli(["verify", "--thread", "T", ...more, ...(argv ? ["--", ...argv] : [])]), of: (kind) => readEvents(file).filter((e) => e.kind === kind), verified: () => readThread(file, "T").verified };
}

test("with a contract check on main only that check proves: another command is a note, exits 1 and names what to run", async () => {
  const r = await rig("git --version && git status"), own = await r.verify(["git", "--version"]);
  expect([own.code, r.verified(), r.of("verify")]).toEqual([1, false, []]);
  expect(own.out).toContain("REFERENCE T @" + r.head.slice(0, 7) + " · exit 0 · not verified");
  expect(own.out).toContain("loomr verify --thread T");
  expect(own.out).toContain("git --version && git status");
  expect(r.of("progress").at(-1)).toMatchObject({ role: "system", thread: "T", evidence: null, body: expect.stringContaining("reference only") });
  const pass = await r.verify(null);
  expect([pass.code, r.verified(), r.of("verify").at(-1).evidence]).toEqual([0, true, expect.objectContaining({ cmd: "git --version && git status", exit: 0, head: r.head, basis: "contract" })]);
  expect((await r.cli(["show", "T"])).out).toContain("contract check");
}, 30_000);

test("a thread filed under a repo name no checkout here has is held to the contract of the checkout it is verified in", async () => {
  const r = await rig("git --version");
  await r.cli(["post", "--repo", "elsewhere", "--title", "G", "--thread", "X"]);
  await r.cli(["reply", "X", "--kind", "evidence", "--role", "worker", "--cmd", "c", "--exit", "0", "--head", r.head, "done"]);
  expect([(await r.cli(["verify", "--thread", "X", "--", "git", "status"])).code, readThread(r.file, "X").verified]).toEqual([1, false]);
}, 30_000);

test("the check typed out in full is the check; --retire on another command removes nothing", async () => {
  const r = await rig("git --version");
  r.git(r.repo, "merge", "-q", "--no-edit", "wt/t");
  expect([(await r.verify(["git", "status"], "--retire")).code, existsSync(r.tree)]).toEqual([1, true]);
  expect([(await r.verify(["git", "--version"])).code, r.of("verify").at(-1).evidence.basis]).toEqual([0, "contract"]);
}, 30_000);

test("a failing check is recorded with its exit and stops at the step that failed", async () => {
  const r = await rig("git --version && git rev-parse --verify nope && git init -q made");
  const v = await r.verify(null);
  expect([v.code, r.verified(), r.of("verify").at(-1).evidence.exit, existsSync(join(r.tree, "made"))]).toEqual([1, false, 128, false]);
}, 30_000);

test("the check is the one on main: a branch that rewrites its contract changes nothing", async () => {
  const r = await rig("git rev-parse --verify nope"), head = r.commit(r.tree, ".loomr/contract.json", r.contract("git --version"));
  await r.evidence(head);
  expect([(await r.verify(null)).code, r.verified()]).toEqual([1, false]);
  expect([(await r.verify(["git", "--version"])).code, r.verified()]).toEqual([1, false]);
}, 30_000);

test("a contract on main that cannot be read refuses; nothing runs", async () => {
  const r = await rig("git --version");
  r.commit(r.repo, ".loomr/contract.json", "{ broken");
  const v = await r.verify(["git", "init", "-q", "ran"]);
  expect([v.code, v.err.includes("contract"), existsSync(join(r.tree, "ran"))]).toEqual([2, true, false]);
}, 30_000);

test("without a contract a chosen command still proves, and the ledger and loomr show say it was chosen", async () => {
  const r = await rig(null);
  expect([(await r.verify(null)).code, (await r.verify(["git", "--version"])).code, r.verified(), r.of("verify").at(-1).evidence.basis]).toEqual([2, 0, true, "own"]);
  expect((await r.cli(["show", "T"])).out).toContain("self-chosen command");
}, 30_000);

win("Windows: plain && steps run without a shell and keep the whole exit code; shell syntax goes to sh, which is said", async () => {
  expect(contractSteps("bun install --frozen-lockfile && bun run test")).toEqual({ steps: [["bun", "install", "--frozen-lockfile"], ["bun", "run", "test"]], note: null });
  for (const line of ["echo 'x' >&2; exit 1", "./scripts/harness.sh check", "bash scripts/harness.sh check", "FOO=1 bun test"]) expect([line, contractSteps(line).steps.length, /sh(\.exe)?$/i.test(contractSteps(line).steps[0][0]), contractSteps(line).note]).toEqual([line, 1, true, expect.stringContaining("256")]);
  const direct = await rig("cmd /c exit 256");
  expect([(await direct.verify(null)).code, direct.of("verify").at(-1).evidence.exit]).toEqual([1, 256]);
  const shell = await rig("echo 'set the check' >&2; exit 1");
  expect([(await shell.verify(null)).code, shell.of("verify").at(-1).evidence]).toEqual([1, expect.objectContaining({ exit: 1, summary: expect.stringContaining("256") })]);
}, 60_000);

win("Windows: a check of several lines runs every line, and one that fails is no proof", async () => {
  for (const eol of ["\n", "\r\n  ", "\n\n"]) {
    const r = await rig("git --version" + eol + "git init -q ran"), plain = await rig("git --version" + eol + "git no-such-command");
    expect([(await r.verify(null)).code, existsSync(join(r.tree, "ran"))]).toEqual([0, true]);
    expect([(await plain.verify(null)).code, plain.verified()]).toEqual([1, false]);
  }
}, 90_000);

win("Windows: what runs without a shell means the same to sh, for every way of writing it", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "same-"))), out = join(dir, "out"), env = { ...process.env, OUT: out, HOME: dir };
  writeFileSync(join(dir, "say.js"), 'require("fs").appendFileSync(process.env.OUT, JSON.stringify(process.argv.slice(2)) + "\\n");'); writeFileSync(join(dir, "a1.txt"), "");
  const run = (steps) => { rmSync(out, { force: true }); for (const s of steps) if (Bun.spawnSync(s, { cwd: dir, env, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exitCode !== 0) return "failed"; return existsSync(out) ? readFileSync(out, "utf8") : ""; };
  const lines = ["a b", "a\nbun say.js b", "a\r\nbun say.js b", "a\rb", "a\u00a0b", "a\u2028b", "a\fb", "a\vb", "'a b'", '"a b"', "a#b", "a #b", "~", "~/x", "a~1", "x=~/y", "*.txt", "a?.txt", "{a,b}", "FOO=1", "a&&bun say.js b", "a && bun say.js b", "a \\\nb", "a\\b", "a; bun say.js b", "$HOME", "%OS%", "-- a", "http://a/b"].map((x) => "bun say.js " + x);
  for (const line of [...lines, "FOO=1 bun say.js a", "true && bun say.js a", "test a = b && bun say.js a", "echo a && bun say.js b", "time bun say.js a", "cd . && bun say.js a"]) {
    const { steps, note } = contractSteps(line);
    expect([line, run(steps)]).toEqual([line, note === null ? run([[findSh(), "-c", line]]) : expect.any(String)]);
    if (/[^\t -~]|~\/|^(?:true|test|echo|time|cd)\b/.test(line)) expect([line, note === null]).toEqual([line, /x=~/.test(line)]);
  }
}, 90_000);
