// scripts/harness.sh in a sealed sandbox: a throwaway git repo with a bare origin, HOME and PATH of its own, shims for bun,
// gh, loomr and launchctl, and a loopback server that answers GET only (HEAD / is 404, as cli/serve.js does). Nothing here
// reaches the real repo, feed, service, GitHub or gh account. Each fault must stop the run at its own stage, in <= 2 KB,
// with nothing after it having run. The last tests tie the script to the real files it names, so a rename breaks here.
import { test as bunTest, expect, afterAll } from "bun:test";
const test = process.platform === "win32" ? bunTest.skip : bunTest;
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REPO = join(import.meta.dir, ".."), HARNESS = join(REPO, "scripts/harness.sh");
const made = [];
afterAll(() => { for (const b of made) { b.server.stop(true); rmSync(b.root, { recursive: true, force: true }); } });
const write = (p, text, mode) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); if (mode) chmodSync(p, mode); };
const bytes = (s) => Buffer.byteLength(s);

// FAULT picks the one thing that goes wrong; every shim logs its call to $BOX/calls.
const SHIMS = {
  bun: '#!/bin/sh\n' +
    'echo "bun $*" >> "$BOX/calls"\n' +
    'case "$1 $2" in\n' +
    '"install --frozen-lockfile") mkdir -p node_modules/.bin; : > node_modules/.bin/vite ;;\n' +
    '"run build")\n' +
    '  [ -e node_modules/.bin/vite ] || { echo "vite: command not found"; exit 127; }\n' +
    '  mkdir -p "$4"; { printf "page "; cat src.txt; } > "$4/index.html"\n' +
    '  [ "$FAULT" != build ] || echo "$4" >> "$4/index.html" ;;\n' +
    '"test --timeout")\n' +
    '  env > "$BOX/test-env"\n' +
    '  [ "$FAULT" != silent ] || exit 0\n' +
    '  if [ "$FAULT" = test ]; then\n' +
    '    i=0; while [ $i -lt 400 ]; do echo "(pass) 通过的用例 $i: access denied is handled"; i=$((i+1)); [ $i != 200 ] || echo "(fail) CULPRIT 失败的用例"; done\n' +
    '    printf " 400 pass\\n 1 fail\\n"; exit 1\n' +
    '  fi\n' +
    '  [ "$FAULT" != stray ] || echo stray >> web/src.txt\n' +
    '  [ "$FAULT" != commit ] || git commit -q --allow-empty -m stray\n' +
    '  printf " 12 pass\\n 0 fail\\nRan 12 tests\\n" ;;\n' +
    '"web/smoke.js ") echo "57/57 checks passed" ;;\n' +
    '*) echo "unexpected: bun $*"; exit 64 ;;\n' +
    'esac\n',
  gh: '#!/bin/sh\n' +
    'echo "gh $*" >> "$BOX/calls"\n' +
    'for last; do :; done\n' +
    'case "$1 $2" in\n' +
    '"config get") cat "$BOX/gh-user" ;;\n' +
    '"auth token") grep -x "$last" "$BOX/gh-known" ;;\n' +
    '"auth switch") echo "$last" > "$BOX/gh-user"; [ "$FAULT $last" != "switch publisher" ] ;;\n' +
    '*) exit 64 ;;\n' +
    'esac\n',
  loomr: '#!/bin/sh\necho "loomr $*" >> "$BOX/calls"\necho "verified"\n[ "$FAULT" != kept ] || echo "kept T1 · dirty: 1 uncommitted path(s)"\n',
  // The restart is what makes the freshly built page live.
  launchctl: '#!/bin/sh\necho "launchctl $*" >> "$BOX/calls"\n[ "$FAULT" != restart ] || { echo "Could not find service"; exit 113; }\n[ "$FAULT" = live ] || cp "$BOX/repo/web/dist/index.html" "$BOX/served.html"\n',
};

function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loomr-harness-test-"))), repo = join(root, "repo"), origin = join(root, "origin.git");
  const env = {
    BOX: root, HOME: join(root, "home"), PATH: join(root, "shims") + ":/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (dir, ...args) => {
    const r = Bun.spawnSync(["git", "-C", dir, ...args], { env });
    if (r.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr);
    return r.stdout.toString().trim();
  };
  mkdirSync(env.HOME);
  for (const [name, text] of Object.entries(SHIMS)) write(join(root, "shims", name), text, 0o755);
  write(join(root, "gh-user"), "owner\n"); write(join(root, "gh-known"), "owner\npublisher\n");
  write(join(root, "served.html"), "an old page\n"); write(join(root, "calls"), "");
  write(join(repo, ".gitignore"), "node_modules/\n");
  write(join(repo, "install.sh"), '#!/bin/sh\necho "install.sh" >> "$BOX/calls"\n[ "$FAULT" != install ]\n', 0o755);
  write(join(repo, "web/package.json"), "{}\n"); write(join(repo, "web/bun.lock"), "{}\n"); write(join(repo, "web/smoke.js"), "\n");
  write(join(repo, "web/src.txt"), "one\n"); write(join(repo, "web/dist/index.html"), "page one\n");
  git(root, "init", "-q", "-b", "main", repo); git(repo, "add", "."); git(repo, "commit", "-qm", "local first");
  // origin/main has its own history and the same tree, like the public repo.
  git(root, "init", "-q", "--bare", "-b", "main", origin); git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", git(repo, "commit-tree", "HEAD^{tree}", "-m", "public first") + ":refs/heads/main");
  const methods = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    methods.push(req.method);
    return req.method === "GET" ? new Response(readFileSync(join(root, "served.html"))) : new Response(null, { status: 404 });
  } });
  const b = {
    root, repo, origin, git, server, methods,
    calls: () => readFileSync(join(root, "calls"), "utf8").split("\n").filter(Boolean),
    ghUser: () => readFileSync(join(root, "gh-user"), "utf8").trim(),
    // A finished worker: its branch, checked out in its own worktree, one commit ahead of main.
    branch(name, text) {
      const wt = join(root, "wt-" + name);
      git(repo, "worktree", "add", "-q", "-b", name, wt);
      write(join(wt, "web/src.txt"), text + "\n"); write(join(wt, "web/dist/index.html"), "page " + text + "\n");
      git(wt, "commit", "-qam", "feat: " + text);
      return wt;
    },
    state: () => ({
      head: git(repo, "rev-parse", "HEAD"), status: git(repo, "status", "--porcelain"), branches: git(repo, "branch", "--format=%(refname)"),
      worktrees: git(repo, "worktree", "list", "--porcelain"), origin: git(origin, "rev-parse", "main"), gh: b.ghUser(), page: readFileSync(join(root, "served.html"), "utf8"),
    }),
    async run(args, extra = {}) {
      writeFileSync(join(root, "calls"), "");
      const p = Bun.spawn([HARNESS, ...args], { cwd: root, stdout: "pipe", stderr: "pipe", env: {
        ...env, LOOMR_ROOT: repo, LOOMR_LIVE_URL: server.url.href, LOOMR_LIVE_WAIT: "1", LOOMR_LOG_BASE: root, LOOMR_PUSH_URL: origin, LOOMR_PUSH_USER: "publisher", ...extra,
      } });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { code, out, err };
    },
  };
  made.push(b);
  return b;
}

// No temp file, lock or foreign gh account outlives a run; only logs do.
function expectClean(b) {
  expect(b.ghUser()).toBe("owner");
  expect(existsSync(join(b.repo, ".git/harness-ship.lock"))).toBe(false);
  for (const d of readdirSync(b.root).filter((n) => n.startsWith("loomr-harness."))) expect(existsSync(join(b.root, d, "work"))).toBe(false);
}
function expectGreen(r, mode) {
  expect(r.err.replace(/^restored.*\n/gm, "")).toBe("");
  expect(r.code).toBe(0);
  expect(r.out).toStartWith("GREEN " + mode);
  expect(bytes(r.out)).toBeLessThanOrEqual(1024);
}
function expectRed(b, r, stage, breach, code = 1) {
  expect(r.err).toContain("stage: " + stage + "\n");
  expect(r.err).toMatch(breach);
  expect(r.code).toBe(code);
  expect(r.out).toBe("");
  expect(bytes(r.out + r.err)).toBeLessThanOrEqual(2048);
  // A broken contract says how the harness evolves; a typo in the arguments does not need to.
  expect(/^next: .*scripts\/harness\.sh and tests\/harness\.test\.js in one commit, then rerun/m.test(r.err)).toBe(stage !== "arguments");
  expect(r.err).not.toContain("�");
  expectClean(b);
}
const ran = (b, what) => b.calls().some((c) => c.startsWith(what));

test("check: all green in <= 1 KB, installs missing deps, writes nothing tracked, hides the session's feed from the suites", async () => {
  const b = sandbox(), before = b.state();
  const r = await b.run(["check"], { FEED_FILE: "/real/feed.jsonl", HC_TERMINAL_ID: "t1" });
  expectGreen(r, "check"); expectClean(b);
  expect(b.calls().map((c) => c.split(" --outDir")[0])).toEqual(["bun install --frozen-lockfile", "bun run build", "bun run build", "bun test --timeout 30000", "bun web/smoke.js"]);
  expect(readFileSync(join(b.root, "test-env"), "utf8")).not.toMatch(/^(FEED_|HC_|LOOMR_)/m);
  expect(b.state()).toEqual(before);
  expect(r.out).toMatch(new RegExp("^tree +" + before.head + " clean$", "m"));
}, 30000);

test("check on uncommitted work is green but says it is no evidence for the commit", async () => {
  const b = sandbox();
  write(join(b.repo, "new.txt"), "draft\n"); write(join(b.repo, "install.sh"), "#!/bin/sh\n", 0o755);
  const r = await b.run(["check"]);
  expectGreen(r, "check");
  expect(r.out).toContain(b.state().head + " + 2 uncommitted path(s): not evidence for that commit");
}, 30000);

test("fault 6: a suite that writes a tracked file, edits one already dirty, or commits is red at tree; ship installs nothing", async () => {
  const b = sandbox();
  expectRed(b, await b.run(["check"], { FAULT: "stray" }), "tree", /changed during the run[^]*M web\/src\.txt/);
  // Now the path is dirty before the run too: only its content tells. The page is rebuilt to match so build passes.
  const page = () => write(join(b.repo, "web/dist/index.html"), "page " + readFileSync(join(b.repo, "web/src.txt"), "utf8"));
  page();
  expectRed(b, await b.run(["check"], { FAULT: "stray" }), "tree", /changed during the run/);
  b.git(b.repo, "checkout", "-q", ".");
  expectRed(b, await b.run(["check"], { FAULT: "commit" }), "tree", /changed during the run/);
  expectRed(b, await b.run(["ship"], { FAULT: "stray" }), "tree", /M web\/src\.txt/);
  expect(ran(b, "install.sh")).toBe(false);
  rmSync(join(b.repo, ".git"), { recursive: true });
  expectRed(b, await b.run(["check"]), "contract", /not a git checkout/, 2);
}, 60000);

test("ship without --push: goes live locally, only ever GETs the page, never calls gh or touches origin", async () => {
  const b = sandbox(), origin = b.state().origin;
  const r = await b.run(["ship"]);
  expectGreen(r, "ship"); expectClean(b);
  expect(b.state()).toMatchObject({ origin, page: "page one\n" });
  expect(new Set(b.methods)).toEqual(new Set(["GET"]));
  expect(ran(b, "gh")).toBe(false); expect(ran(b, "loomr")).toBe(false);
}, 30000);

test("ship --merge --retire --push: every stage in order, worktree then branch gone, one commit on origin; a rerun changes nothing", async () => {
  const b = sandbox(), wt = b.branch("feat", "two"), tip = b.git(wt, "rev-parse", "HEAD"), was = b.state().origin;
  const args = ["ship", "--merge", "feat", "--retire", "--push"];
  const first = await b.run(args);
  expectGreen(first, "ship"); expectClean(b);
  const at = (s) => b.calls().findIndex((c) => c.startsWith(s));
  const order = ["bun install", "bun run build", "bun test", "bun web/smoke.js", "install.sh", "launchctl kickstart -k gui/", "loomr verify --repo loomr --head " + tip, "gh auth switch -h github.com -u publisher", "gh auth switch -h github.com -u owner"].map(at);
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((x, y) => x - y));
  const after = b.state();
  expect(after).toMatchObject({ head: tip, status: "", branches: "refs/heads/main", gh: "owner", page: "page two\n" });
  expect(existsSync(wt)).toBe(false);
  expect(b.git(b.origin, "log", "-1", "--format=%P %s", "main")).toBe(was + " feat: two");
  expect(b.git(b.origin, "rev-parse", "main^{tree}")).toBe(b.git(b.repo, "rev-parse", "HEAD^{tree}"));

  for (let i = 0; i < 2; i++) {
    const again = await b.run(args);
    expectGreen(again, "ship"); expectClean(b);
    expect(b.state()).toEqual(after);
    expect(ran(b, "gh auth switch")).toBe(false);
  }
}, 60000);

test("fault 1: two builds that differ stop at build, before any suite", async () => {
  const b = sandbox(), r = await b.run(["check"], { FAULT: "build" });
  expectRed(b, r, "build", /not deterministic: index\.html sha1 [0-9a-f]{40} then [0-9a-f]{40}/);
  expect(ran(b, "bun test")).toBe(false);
}, 30000);

test("a committed web/dist that the sources no longer build stops at build", async () => {
  const b = sandbox();
  write(join(b.repo, "web/src.txt"), "newer\n");
  expectRed(b, await b.run(["check"]), "build", /web\/dist\/index\.html is stale/);
}, 30000);

test("fault 2: a failing test is named out of a long log, the merge is undone and nothing is installed", async () => {
  const b = sandbox(); b.branch("feat", "two");
  const before = b.state(), r = await b.run(["ship", "--merge", "feat", "--retire", "--push"], { FAULT: "test" });
  expectRed(b, r, "test", /\(fail\) CULPRIT 失败的用例/);
  expect(r.err).toContain("undone: merge");
  expect(r.err).not.toMatch(/^\d+:\(pass\)/m);
  const log = r.err.match(/^log: (.+)$/m)[1];
  expect(readFileSync(log, "utf8").split("\n").length).toBeGreaterThan(400);
  expect(b.state()).toEqual(before);
  for (const later of ["bun web/smoke.js", "install.sh", "launchctl", "loomr", "gh auth switch"]) expect(ran(b, later)).toBe(false);
}, 30000);

test("a suite that exits 0 without reporting passes is not green", async () => {
  const b = sandbox();
  expectRed(b, await b.run(["check"], { FAULT: "silent" }), "test", /without reporting passes/);
}, 30000);

test("fault 3: HTTP 200 with other bytes stops at live, before retire and push", async () => {
  const b = sandbox(); b.branch("feat", "two");
  const origin = b.state().origin, r = await b.run(["ship", "--merge", "feat", "--retire", "--push"], { FAULT: "live" });
  expectRed(b, r, "live", /want HTTP 200 sha1 [0-9a-f]{40}, got HTTP 200 sha1 [0-9a-f]{40}/);
  expect(ran(b, "loomr")).toBe(false); expect(ran(b, "gh auth switch")).toBe(false);
  expect(b.state()).toMatchObject({ origin, branches: "refs/heads/feat\nrefs/heads/main" });
  // The same command, once the cause is gone, finishes the job.
  expectGreen(await b.run(["ship", "--merge", "feat", "--retire", "--push"]), "ship");
  expect(b.state()).toMatchObject({ branches: "refs/heads/main", page: "page two\n" });
}, 30000);

test("fault 4: a missing dependency, a missing path or a bad argument exits 2 before anything runs", async () => {
  const b = sandbox();
  for (const [args, breach] of [
    [[], /unknown command: \(none\)/], [["deploy"], /unknown command: deploy/], [["check", "--push"], /unknown argument for check: --push/],
    [["ship", "--merge"], /--merge needs a value/], [["ship", "--merge", "--push"], /--merge needs a value/], [["ship", "--head", "abc1234"], /--head goes with --retire/],
  ]) expectRed(b, await b.run(args), "arguments", breach, 2);
  expectRed(b, await b.run(["check"], { LOOMR_ROOT: "/nowhere" }), "arguments", /no such directory: LOOMR_ROOT=\/nowhere/, 2);
  expectRed(b, await b.run(["ship", "--merge", "typo"]), "preflight", /unknown branch: typo/, 2);
  writeFileSync(join(b.root, "gh-known"), "owner\n");
  expectRed(b, await b.run(["ship", "--push"]), "preflight", /gh is not logged in as publisher/, 2);
  rmSync(join(b.root, "shims/bun"));
  for (const [args, stage] of [[["check"], "contract"], [["ship"], "preflight"]]) expectRed(b, await b.run(args), stage, /missing dependency: bun/, 2);
  expect(b.calls()).toEqual([]);
  write(join(b.root, "shims/bun"), SHIMS.bun, 0o755);
  rmSync(join(b.repo, "web/smoke.js"));
  expectRed(b, await b.run(["check"]), "contract", /missing required path: .*web\/smoke\.js/, 2);
  expect(b.calls()).toEqual([]);
}, 60000);

test("ship refuses a linked worktree, a dirty main and a dirty worker worktree", async () => {
  const b = sandbox(), wt = b.branch("feat", "two");
  expectRed(b, await b.run(["ship"], { LOOMR_ROOT: wt }), "preflight", /not the worktree/, 2);
  write(join(wt, "left.txt"), "unsaved\n");
  expectRed(b, await b.run(["ship", "--merge", "feat"]), "preflight", /uncommitted changes in the worktree of feat[^]*left\.txt/, 2);
  write(join(b.repo, "mine.txt"), "unsaved\n");
  expectRed(b, await b.run(["ship"]), "preflight", /uncommitted changes in [^]*mine\.txt/, 2);
  expect(b.calls()).toEqual([]);
}, 30000);

test("a failing install.sh or restart stops there and keeps the accepted merge, so a rerun picks up from it", async () => {
  const b = sandbox(), tip = b.git(b.branch("feat", "two"), "rev-parse", "HEAD");
  expectRed(b, await b.run(["ship", "--merge", "feat"], { FAULT: "install" }), "install", /install\.sh failed \(exit 1\)/);
  expect(ran(b, "launchctl")).toBe(false);
  expectRed(b, await b.run(["ship", "--merge", "feat"], { FAULT: "restart" }), "restart", /\(exit 113\)[^]*Could not find service/);
  expect(b.state()).toMatchObject({ head: tip, page: "an old page\n" });
  expectGreen(await b.run(["ship", "--merge", "feat"]), "ship");
}, 30000);

test("a merge conflict is aborted and main is left as it was", async () => {
  const b = sandbox(); b.branch("feat", "two");
  write(join(b.repo, "web/src.txt"), "three\n"); b.git(b.repo, "commit", "-qam", "three");
  const before = b.state();
  expectRed(b, await b.run(["ship", "--merge", "feat"]), "merge", /CONFLICT/);
  expect(b.state()).toEqual(before);
}, 30000);

test("a finished thread loomr could not retire is red, and its worktree and branch stay", async () => {
  const b = sandbox(), wt = b.branch("feat", "two");
  expectRed(b, await b.run(["ship", "--merge", "feat", "--retire"], { FAULT: "kept" }), "retire", /kept T1/);
  expect(existsSync(wt)).toBe(true);
}, 30000);

test("fault 5: --push that fails at the switch, at the remote or by a signal always gives the gh account back", async () => {
  const b = sandbox(), hook = join(b.origin, "hooks/pre-receive");
  write(join(b.repo, "web/src.txt"), "two\n"); write(join(b.repo, "web/dist/index.html"), "page two\n"); b.git(b.repo, "commit", "-qam", "two");
  const before = { ...b.state(), page: "page two\n" };
  const failed = async (extra, breach) => {
    expectRed(b, await b.run(["ship", "--push"], extra), "push", breach);
    expect(b.calls().filter((c) => c.startsWith("gh auth switch")).map((c) => c.split(" ").at(-1))).toEqual(["publisher", "owner"]);
    expect(b.state()).toEqual(before);
  };
  await failed({ FAULT: "switch" }, /gh auth switch to publisher failed/);
  write(hook, "#!/bin/sh\necho 'Permission denied to owner'\nexit 1\n", 0o755);
  await failed({}, /git push to .* failed \(exit 1\)[^]*Permission denied/);

  // The account comes back only once the push it was switched for has ended.
  write(hook, '#!/bin/sh\nkill -TERM "$(cat "$BOX/repo/.git/harness-ship.lock/pid")"\nsleep 0.5\necho "push ended" >> "$BOX/calls"\nexit 1\n', 0o755);
  const killed = await b.run(["ship", "--push"]);
  expect(killed.code).toBe(143); expect(killed.out).toBe("");
  expect(b.calls().filter((c) => /^(gh auth switch|push ended)/.test(c)).map((c) => c.split(" ").at(-1))).toEqual(["publisher", "ended", "owner"]);
  expectClean(b); expect(b.state()).toEqual(before);
}, 60000);

test("--push refuses to revert work that only origin has, before switching accounts", async () => {
  const b = sandbox(), blob = Bun.spawnSync(["git", "-C", b.origin, "mktree"], { stdin: Buffer.from("") }).stdout.toString().trim();
  b.git(b.origin, "update-ref", "refs/heads/main", b.git(b.origin, "-c", "user.name=t", "commit-tree", blob, "-p", "main", "-m", "theirs"));
  expectRed(b, await b.run(["ship", "--push"]), "push", /holds a tree local main never had/);
  expect(ran(b, "gh auth switch")).toBe(false);
}, 30000);

test("a second ship is refused while one runs; a lock left by a dead one is taken over", async () => {
  const b = sandbox(), lock = join(b.repo, ".git/harness-ship.lock/pid");
  write(lock, process.pid + "\n");
  const r = await b.run(["ship"]);
  expect(r.code).toBe(2); expect(r.err).toContain("another ship is running (pid " + process.pid + ")");
  expect(existsSync(lock)).toBe(true);
  const dead = Bun.spawnSync(["true"]).pid;
  write(lock, dead + "\n");
  expectGreen(await b.run(["ship"]), "ship"); expectClean(b);
}, 30000);

// --- against the real repo: what the script names must still be there --------------------------------------------------
const real = (p) => readFileSync(join(REPO, p), "utf8");

test("no rot: every path the script requires exists, and the repo still honours what it parses", () => {
  const script = real("scripts/harness.sh"), paths = script.match(/for p in (.+); do/)[1].split(" ");
  for (const p of ["install.sh", "web/package.json", "web/smoke.js"]) expect(paths).toContain(p);
  for (const p of paths) expect([p, existsSync(join(REPO, p))]).toEqual([p, true]);
  expect(statSync(HARNESS).mode & 0o111).not.toBe(0);
  expect(JSON.parse(real("web/package.json")).scripts.build).toBe("vite build");
  expect(real("web/smoke.js")).toContain('" checks passed"');
  expect(script).toContain("http://127.0.0.1:4200/");
  expect(real("cli/feed.js")).toContain("v.port === undefined ? 4200");
  expect(real("cli/feed.js")).toMatch(/loomr verify --repo <r> --head <h> \(--cmd <c> --exit <n> .*--summary <s>\] \[--retire\]/);
  expect(real("cli/retire.js")).toContain('kept: "kept", partial: "partial"');
});

test("no rot: it parses under macOS /bin/bash 3.2 and its help names every flag it takes", () => {
  expect(Bun.spawnSync(["/bin/bash", "-n", HARNESS]).exitCode).toBe(0);
  const help = Bun.spawnSync([HARNESS, "--help"]).stdout.toString();
  for (const flag of new Set(real("scripts/harness.sh").match(/(?<='ship )--[a-z]+/g))) expect(help).toContain(flag);
});
