import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { detectContract, initContract, loadContract, runContract } from "../cli/contract.js";
import { CONTRACT_PATH, contractCommand, parseContract, setpointTrigger } from "../core/contract.js";
import { run } from "../cli/feed.js";
import { readEvents } from "../cli/ledger.js";
import { spawnExec } from "../cli/runtime.js";

const GOOD = { version: 1, critical: ["infra/"], check: "make check", deliver: "make deploy", probe: "curl -f x" };
const MISSING = { ok: false, missing: true, error: "missing .loomr/contract.json \u2014 run loomr init" };
function repo(files = {}, { commit = true } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "contract-")));
  const git = (...a) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  const put = (more) => { for (const [p, text] of Object.entries(more)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), typeof text === "string" ? text : JSON.stringify(text)); } };
  const save = (more) => { put(more); git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", "c"); };
  Bun.spawnSync(["git", "init", "-q", "-b", "main", dir]);
  if (commit) save(files); else put(files);
  return { dir, git, put, save };
}

test("a contract is strict, and always guards itself", () => {
  expect(parseContract(GOOD)).toEqual({ ok: true, contract: { ...GOOD, critical: ["infra/", CONTRACT_PATH], observe: null, require_setpoint: false, observe_fanin: false, observe_paths: [] } });
  expect(parseContract({ ...GOOD, critical: ["./a.sh", CONTRACT_PATH] }).contract.critical).toEqual(["a.sh", CONTRACT_PATH]);
  for (const on of [true, false]) expect(parseContract({ ...GOOD, require_setpoint: on }).contract.require_setpoint).toBe(on);
  for (const on of [true, false]) expect(parseContract({ ...GOOD, observe_fanin: on }).contract.observe_fanin).toBe(on);
  expect(parseContract({ ...GOOD, observe_paths: [" ./infra/ ", "db/**", "infra/"] }).contract.observe_paths).toEqual(["infra/", "db/**"]);
  const { probe, ...plain } = GOOD;
  for (const c of [plain, { ...plain, probe: null }, { ...plain, probe: " " }]) expect(parseContract(JSON.stringify(c)).contract.probe).toBeNull();
  expect(parseContract({ ...GOOD, observe: "./scripts/observe.sh" }).contract.observe).toBe("./scripts/observe.sh");
  for (const c of [GOOD, { ...GOOD, observe: null }, { ...GOOD, observe: " " }]) expect(parseContract(JSON.stringify(c)).contract.observe).toBeNull();
  for (const [bad, why] of [["{", "not JSON"], ["[]", "must be an object"], [null, "must be an object"], [{ ...GOOD, version: 2 }, "version must be 1"], [{ ...GOOD, porbe: "x" }, "unknown key porbe"],
    [{ ...GOOD, critical: "a" }, "critical must be"], [{ ...GOOD, critical: [""] }, "critical must be"], [{ ...GOOD, critical: ["/etc/x"] }, "relative to the repo root"], [{ ...GOOD, critical: ["a/../b"] }, "relative to the repo root"],
    [{ ...GOOD, check: "" }, "check must be"], [{ ...GOOD, deliver: undefined }, "deliver must be"], [{ ...GOOD, probe: ["x"] }, "probe must be"],
    ...[123, []].map((v) => [{ ...GOOD, observe: v }, "observe must be a shell command or null"]),
    ...["yes", 1, null].map((v) => [{ ...GOOD, require_setpoint: v }, "require_setpoint must be"]),
    ...["yes", 1, null].map((v) => [{ ...GOOD, observe_fanin: v }, "observe_fanin must be"]),
    ...["a", null, [""], [1]].map((v) => [{ ...GOOD, observe_paths: v }, "observe_paths must be"]),
    ...["/etc/x", "a/../b", "./"].map((p) => [{ ...GOOD, observe_paths: [p] }, "observe_paths entries are relative to the repo root"])])
    expect(parseContract(bad)).toEqual({ ok: false, missing: false, error: expect.stringContaining(why) });
});

test("loomr's own contract is valid, ships through the harness and never pushes", async () => {
  const own = parseContract(readFileSync(join(import.meta.dir, "..", CONTRACT_PATH), "utf8"));
  expect(own).toEqual({ ok: true, contract: {
    version: 1, critical: ["cli/guard.js", "cli/registry.js", "cli/policy.js", "core/policy.js", "cli/kernel.js", "cli/contract.js", "core/contract.js", "core/manifold.js", "cli/cache.js", "cli/confine.js", "cli/box.js", "cli/winbox.js", "scripts/harness.sh", "install.sh", "tests/acyclic.test.js", "tests/purity.test.js", "tests/layers.test.js", "tests/cache.test.js", "tests/dst.test.js", "tests/comments.test.js", "core/bot-contract.js", "core/bot-contract.lock.json", "tests/bot-contract.test.js", "tests/bot-redteam.test.js", "core/workspace.js", "tests/workspace-phase.test.js", "core/bot-spike.js", "tests/bot-webhook.test.js", "core/ledger.js", "core/reconciler.js", CONTRACT_PATH],
    check: "./scripts/harness.sh check", deliver: './scripts/harness.sh ship --merge "$LOOMR_BRANCH" --retire', probe: null, observe: "./scripts/observe.sh", require_setpoint: false, observe_fanin: true, observe_paths: ["cli/serve.js", "cli/orch-bridge.js", "cli/db.js", "cli/migrate.js", "web/src/chat.jsx", "web/src/data.js"] } });
  expect(JSON.stringify(own)).not.toMatch(/--push|--ack-critical/);
  for (const p of own.contract.critical) expect([p, existsSync(join(import.meta.dir, "..", p))]).toEqual([p, true]);
});

test("the contract is main's, whatever a branch, the index or the working tree says", async () => {
  const r = repo({ [CONTRACT_PATH]: GOOD });
  r.git("checkout", "-q", "-b", "wt/evil");
  r.save({ [CONTRACT_PATH]: { ...GOOD, critical: [], check: "true" } });
  const want = { ok: true, contract: { ...GOOD, critical: ["infra/", CONTRACT_PATH], observe: null, require_setpoint: false, observe_fanin: false, observe_paths: [] } };
  expect(await loadContract(r.dir)).toEqual(want);
  r.put({ [CONTRACT_PATH]: "not even json" });
  expect(await loadContract(r.dir)).toEqual(want);
  r.git("tag", "main", "wt/evil");
  expect(await loadContract(r.dir)).toEqual(want);
  expect((await loadContract(r.dir, { ref: "wt/evil" })).contract.check).toBe("true");
});

test("no contract on main is an error and never a guess, even next to a harness.sh or an uncommitted contract", async () => {
  const r = repo({ "scripts/harness.sh": "check ship --merge", "package.json": { scripts: { test: "x" } } });
  expect(await loadContract(r.dir)).toEqual(MISSING);
  r.put({ [CONTRACT_PATH]: GOOD });
  expect(await loadContract(r.dir)).toEqual(MISSING);
  r.save({ [CONTRACT_PATH]: "{}" });
  expect(await loadContract(r.dir)).toMatchObject({ ok: false, missing: false, error: expect.stringContaining("version must be 1") });
});

test("only a repo without a single commit is read from its working tree", async () => {
  const fresh = repo({}, { commit: false });
  expect(await loadContract(fresh.dir)).toEqual(MISSING);
  fresh.put({ [CONTRACT_PATH]: GOOD });
  expect(await loadContract(fresh.dir)).toMatchObject({ ok: true, contract: { check: "make check" } });
  const other = repo({ [CONTRACT_PATH]: GOOD });
  other.git("branch", "-m", "trunk");
  expect(await loadContract(other.dir)).toMatchObject({ ok: false, missing: false, error: expect.stringContaining("no branch main") });
  expect(await loadContract(join(tmpdir(), "no-such-dir"))).toMatchObject({ ok: false, error: expect.stringContaining("not a git repo") });
  expect(await loadContract(fresh.dir, { exec: async () => { throw new Error("no git"); } })).toMatchObject({ ok: false, error: expect.stringContaining("no git") });
});

test("a command runs in its folder with its variables, and a failure is told by its start and its end", async () => {
  const { dir } = repo(), odd = "a b; $(touch PWNED) 'q'";
  const r = await spawnExec(contractCommand(dir, 'pwd; printf "%s|%s" "$LOOMR_BRANCH" "${HOME-unset}"', { LOOMR_BRANCH: odd, HOME: null }));
  expect([r.code, r.stdout, existsSync(join(dir, "PWNED"))]).toEqual([0, dir + "\n" + odd + "|unset", false]);
  expect(await runContract(dir, "true", {})).toEqual({ ok: true, note: null });
  expect(await runContract(dir, "echo out; echo err >&2; exit 3", {})).toEqual({ ok: false, note: "err" });
  expect(await runContract(dir, "exit 3", {})).toEqual({ ok: false, note: "exited 3" });
  const { note } = await runContract(dir, "echo first; seq 1 2000; echo last; exit 1", {});
  expect(note).toMatch(/^first 1 2 .* \u2026 .* 2000 last$/);
  expect(note.length).toBeLessThan(410);
  expect((await runContract(join(dir, "gone"), "true", {})).ok).toBe(false);
});

const STACKS = {
  "a harness that ships": [{ "scripts/harness.sh": "usage: check | ship --merge <b> --retire", "package.json": { scripts: { test: "x" } } }, "./scripts/harness.sh check", './scripts/harness.sh ship --merge "$LOOMR_BRANCH" --retire', ["scripts/harness.sh", "package.json"]],
  "a harness that only checks": [{ "scripts/harness.sh": "usage: check" }, "./scripts/harness.sh check", /git merge/, ["scripts/harness.sh"]],
  "bun with scripts": [{ "package.json": { scripts: { typecheck: "tsc", test: "bun test", build: "x" } }, "bun.lock": "", "bunfig.toml": "" }, "bun install --frozen-lockfile && bun run typecheck && bun run test", /git merge/, ["package.json", "bunfig.toml"]],
  "bun without scripts": [{ "package.json": {}, "bun.lock": "" }, "bun install --frozen-lockfile && bun test", /git merge/, ["package.json"]],
  "npm, with CI": [{ "package.json": { scripts: { test: "jest" } }, "package-lock.json": "{}", ".github/workflows/ci.yml": "" }, "npm ci && npm run test", /git merge/, ["package.json", ".github/workflows/"]],
  "pnpm": [{ "package.json": { scripts: { lint: "eslint" } }, "pnpm-lock.yaml": "" }, "pnpm install --frozen-lockfile && pnpm run lint", /git merge/, ["package.json"]],
  "python": [{ "pyproject.toml": "" }, "python3 -m pytest", /git merge/, ["pyproject.toml"]],
  "python with uv": [{ "pyproject.toml": "", "uv.lock": "" }, "uv run pytest", /git merge/, ["pyproject.toml"]],
  "rust": [{ "Cargo.toml": "" }, "cargo test", /git merge/, ["Cargo.toml"]],
  "go": [{ "go.mod": "" }, "go vet ./... && go test ./...", /git merge/, ["go.mod"]],
  "a web app with a python backend": [{ "package.json": { scripts: { test: "x" } }, "pytest.ini": "" }, "npm run test && python3 -m pytest", /git merge/, ["package.json", "pytest.ini"]],
  "make": [{ Makefile: "build:\n\tx\ntest: build\n\ty\n" }, "make test", /git merge/, ["Makefile"]],
};
for (const [name, [files, check, deliver, critical]] of Object.entries(STACKS)) test("loomr init scaffolds: " + name, async () => {
  const r = repo(files);
  if (files["scripts/harness.sh"]) chmodSync(join(r.dir, "scripts/harness.sh"), 0o755);
  expect((await run(["init"], { env: {}, cwd: r.dir })).out).toContain("wrote " + join(r.dir, CONTRACT_PATH));
  const got = JSON.parse(readFileSync(join(r.dir, CONTRACT_PATH), "utf8"));
  expect(parseContract(got)).toEqual({ ok: true, contract: { ...got, observe: null, require_setpoint: false, observe_fanin: false, observe_paths: [] } });
  expect(got).toEqual({ version: 1, critical: [...critical, CONTRACT_PATH], check, deliver: typeof deliver === "string" ? deliver : expect.stringMatching(deliver), probe: null });
});

test("with no check to be found, the scaffolded one fails until a person sets it", async () => {
  for (const files of [{ "notes.txt": "" }, { "package.json": { scripts: { test: 'echo "Error: no test specified" && exit 1' } } }, { "package.json": "broken" }]) {
    const r = repo(files), { out } = await run(["init", "--dir", r.dir], { env: {} });
    expect(out).toContain("! no check command found");
    expect(await runContract(r.dir, detectContract(r.dir).check, {})).toEqual({ ok: false, note: "set the check command in " + CONTRACT_PATH });
  }
});

test("init keeps an existing contract unless --force, writes at the repo's root, and refuses a folder without git", async () => {
  const r = repo({ "go.mod": "", "deep/er/x": "" }), init = (...a) => run(["init", ...a], { env: {} }), path = join(r.dir, CONTRACT_PATH);
  expect(JSON.parse((await init("--dir", join(r.dir, "deep/er"), "--json")).out)).toMatchObject({ path, unchecked: false, contract: { check: "go vet ./... && go test ./..." } });
  writeFileSync(path, "mine");
  await expect(init("--dir", r.dir)).rejects.toMatchObject({ exit: 1, message: path + " exists; --force overwrites it" });
  expect([readFileSync(path, "utf8"), initContract(r.dir).ok]).toEqual(["mine", false]);
  await init("--dir", r.dir, "--force");
  expect(parseContract(readFileSync(path, "utf8")).ok).toBe(true);
  const plain = mkdtempSync(join(tmpdir(), "plain-"));
  for (const bad of [["--dir", plain], ["--dir", join(plain, "gone")], ["extra"]]) await expect(init(...bad)).rejects.toMatchObject({ exit: 2 });
  expect((await run(["--help"], { env: {} })).out).toContain("loomr init [--dir <path>] [--force]");
});

test("the scaffolded deliver merges the proven commit into main, twice is once, and a conflict leaves main as it was", async () => {
  const r = repo({ "a.txt": "1\n" }), { deliver } = detectContract(r.dir), me = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  r.git("checkout", "-q", "-b", "wt/a"); r.save({ "b.txt": "2\n" });
  const head = r.git("rev-parse", "HEAD"), go = (LOOMR_HEAD) => runContract(r.dir, deliver, { ...me, LOOMR_HEAD });
  expect(await go(head)).toEqual({ ok: false, note: "main is not checked out" });
  r.git("checkout", "-q", "main"); r.save({ "c.txt": "3\n" });
  expect(await go(head)).toEqual({ ok: true, note: null });
  const merged = r.git("rev-parse", "HEAD");
  expect([await go(head), r.git("rev-parse", "HEAD"), existsSync(join(r.dir, "b.txt"))]).toEqual([{ ok: true, note: null }, merged, true]);
  r.git("checkout", "-q", "-b", "wt/b"); r.save({ "a.txt": "branch\n" });
  const clash = r.git("rev-parse", "HEAD");
  r.git("checkout", "-q", "main"); r.save({ "a.txt": "main\n" });
  const before = r.git("rev-parse", "HEAD");
  expect((await go(clash)).ok).toBe(false);
  expect([r.git("rev-parse", "HEAD"), r.git("status", "--porcelain")]).toEqual([before, ""]);
});

test("require_setpoint on main: post and apply refuse a thread without a setpoint, and write nothing", async () => {
  const strict = repo({ [CONTRACT_PATH]: { ...GOOD, require_setpoint: true } }), name = basename(strict.dir), away = mkdtempSync(join(tmpdir(), "away-")), feed = join(away, "state/loomr.db");
  strict.put({ [CONTRACT_PATH]: GOOD });
  const env = { HOME: away, FEED_FILE: feed, FEED_AUTHOR: "lead", FEED_LIVE: "" }, cli = (cwd, args, text = "") => run(args, { env, cwd, stdin: () => text });
  const post = ["post", "--repo", name, "--title", "T"], plan = (more = {}) => JSON.stringify({ repo: name, steps: [{ id: "a", title: "A", owns: ["a.js"], setpoint: "no 5xx" }, { id: "b", title: "B", owns: ["b.js"], ...more }] });
  const refused = { exit: 2, message: expect.stringContaining("require_setpoint: true") };
  for (const [cwd, dir] of [[strict.dir, []], [away, ["--repo-dir", strict.dir]]]) {
    await expect(cli(cwd, [...post, ...dir])).rejects.toMatchObject(refused);
    for (const dry of [[], ["--dry-run"]]) await expect(cli(cwd, ["apply", "-", ...dir, ...dry], plan())).rejects.toMatchObject(refused);
  }
  await expect(cli(strict.dir, ["apply", "-"], plan())).rejects.toMatchObject({ message: expect.stringContaining("no setpoint on step b:") });
  for (const setpoint of [" ", 1, "x".repeat(501)]) await expect(cli(strict.dir, ["apply", "-"], plan({ setpoint }))).rejects.toMatchObject({ exit: 2, message: expect.stringContaining("step b: setpoint is") });
  expect(existsSync(feed)).toBe(false);
  await cli(strict.dir, [...post, "--setpoint", "p95 under 200ms"]);
  await cli(strict.dir, ["apply", "-"], plan({ setpoint: " queue drains " }));
  expect((await readEvents(feed)).map((e) => e.setpoint)).toEqual(["p95 under 200ms", "no 5xx", "queue drains"]);
});

test("without require_setpoint, without a contract, or from another repo's folder, a thread needs no setpoint", async () => {
  for (const [files, other] of [[{ [CONTRACT_PATH]: GOOD }], [{ [CONTRACT_PATH]: { ...GOOD, require_setpoint: false } }], [{}], [{ [CONTRACT_PATH]: { ...GOOD, require_setpoint: true } }, "other"]]) {
    const r = repo(files), name = other ?? basename(r.dir), home = mkdtempSync(join(tmpdir(), "away-")), feed = join(home, "loomr.db"), deps = { env: { HOME: home, FEED_FILE: feed, FEED_AUTHOR: "lead", FEED_LIVE: "" }, cwd: r.dir };
    await run(["post", "--repo", name, "--title", "T"], { ...deps, stdin: () => "" });
    await run(["apply", "-"], { ...deps, stdin: () => JSON.stringify({ repo: name, steps: [{ id: "a", title: "A", owns: ["a.js"] }] }) });
    expect(await readEvents(feed)).toHaveLength(2);
  }
});

test("setpointTrigger names the one rule that demands a setpoint, or none", () => {
  const of = (rules, thread) => setpointTrigger(parseContract({ ...GOOD, ...rules }).contract, thread);
  expect(of({ require_setpoint: true, observe_fanin: true }, { needs: ["a", "b"] })).toStartWith("require_setpoint: true");
  expect(of({ observe_fanin: true }, { needs: ["a", "b"] })).toStartWith("observe_fanin: true");
  expect(of({ observe_paths: ["db/"] }, { owns: ["src/a.js", "db/x.sql"] })).toBe("observe_paths covers db/x.sql, which it owns");
  for (const [rules, thread] of [[{}, { needs: ["a", "b"], owns: ["db/x"] }], [{ observe_fanin: true }, { needs: ["a"] }], [{ observe_paths: ["db/"] }, { owns: ["src/"] }], [{ observe_paths: ["db/"] }, { owns: null }]]) expect(of(rules, thread)).toBeNull();
  expect(setpointTrigger(null, { needs: ["a", "b"] })).toBeNull();
});
