import { test, expect, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { confineArgv, detectSandbox, prepareOutbox, outboxRoot } from "../cli/confine.js";
import { boxEnv, engineBox, grantable, programOf } from "../cli/box.js";
import { capOf, commandLine, peerTrust, selfTest, trustOf } from "../cli/winbox.js";
import { WORKER_PROTOCOL, ensureClone } from "../cli/launch.js";
import { drainOutboxes, launchAttempt, runReconcileTick } from "../cli/reconciler.js";
import { makeEvent, readEvents, readThread } from "../cli/ledger.js";
import { run } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { spawnExec } from "../cli/runtime.js";
import { seed } from "./store-fixture.js";

const win = test.skipIf(process.platform !== "win32"), MAIN = join(import.meta.dir, "../cli/main.js"), made = [];
const GITENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (dir, ...a) => { const r = Bun.spawnSync(["git", "-C", dir, ...a], { env: { ...process.env, ...GITENV } }); if (r.exitCode) throw new Error(String(r.stderr)); return String(r.stdout).trim(); };
const temp = (name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), name))); made.push(d); return d; };
afterAll(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {} });

async function rig() {
  const root = temp("wc-"), main = join(root, "app"), file = join(root, "state", "loomr.db");
  mkdirSync(main); git(main, "init", "-q", "-b", "main"); writeFileSync(join(main, "a.txt"), "one\n"); git(main, "add", "-A"); git(main, "commit", "-qm", "init");
  seed(file, makeEvent({ kind: "intent", role: "orchestrator", thread: "T", repo: "app", author: "lead", title: "goal", body: "do" }));
  const clone = await ensureClone(main, "T"), outbox = prepareOutbox(outboxRoot(file), "t", { thread: "T", attempt: "a1", author: "claude-t", repo: "app", clone: clone.dir, origin: main, branch: clone.branch });
  const tmp = temp("loomr-t-"), env = { ...process.env, ...GITENV, FEED_FILE: file, FEED_LIVE: "", LOOM_NO_NOTIFY: "1" };
  const box = (argv, more = {}) => {
    const built = confineArgv({ argv, workspace: clone.dir, tmp, outbox, env: { ...env, ...more }, sandbox: "winbox" }).argv, r = Bun.spawnSync(built, { cwd: clone.dir, env: { ...env, ...more }, stdin: "ignore" });
    return { code: r.exitCode, out: String(r.stdout), err: String(r.stderr) };
  };
  return { root, main, file, clone: clone.dir, branch: clone.branch, outbox, tmp, env, box };
}
const cmd = (line) => ["env", "X=1", "sh", "-c", 'cd "$0" || exit 1; eval "$1"', ".", line];

win("detectSandbox finds the write sandbox on Windows, and says null when its self-test fails", () => {
  expect(detectSandbox(process.env)).toBe("winbox");
  expect(detectSandbox(process.env, { usable: () => false })).toBe(null);
  expect(() => selfTest(temp("loomr-open-"), null)).toThrow("escaped");
});

win("a confined command writes its clone, temp dir and outbox, and nothing else", async () => {
  const r = await rig(), out = join(r.root, "outside.txt");
  const w = r.box(["cmd.exe", "/d", "/s", "/c", 'echo x>in.txt&echo x>"%TEMP%\\t.txt"&echo x>"%LOOMR_OUTBOX%\\n.txt"&echo x>"' + out + '"&echo x>"' + join(r.main, "evil.txt") + '"&del "' + join(r.main, "a.txt") + '"']);
  expect([existsSync(join(r.clone, "in.txt")), existsSync(join(r.tmp, "t.txt")), existsSync(join(r.outbox, "n.txt"))]).toEqual([true, true, true]);
  expect([existsSync(out), existsSync(join(r.main, "evil.txt")), existsSync(join(r.main, "a.txt")), w.err === ""]).toEqual([false, false, true, false]);
});

win("argv reaches the program byte for byte: quotes, newlines, Chinese, trailing backslashes; and so do the exit code and env", async () => {
  const r = await rig(), odd = ['a b', 'say "hi"', "line1\nline2", "中文", "tail\\", '\\"'], show = join(r.clone, "show.js");
  writeFileSync(show, "console.log(JSON.stringify([process.argv.slice(2), process.env.K, process.env.ORCA_X ?? null, process.env.HC_TERMINAL_ID ?? null, process.env.GH_TOKEN ?? null])); process.exit(7);");
  const got = r.box(["env", "K=v=1", process.execPath, show, ...odd], { ORCA_X: "leak", HC_TERMINAL_ID: "t1", GH_TOKEN: "leak" });
  expect([got.code, JSON.parse(got.out)]).toEqual([7, [odd, "v=1", null, null, null]]);
});

win("the ACL is changed on a directory Loomr made and nowhere else", async () => {
  const r = await rig(), link = join(r.root, "app-link"), at = (p) => () => grantable(p, r.env);
  expect(grantable(r.clone, r.env).toLowerCase()).toBe(r.clone.toLowerCase());
  for (const p of [r.main, homedir(), dirname(homedir()), parse(r.main).root, tmpdir(), r.root, dirname(r.file), join(r.main, ".git"), process.env.SYSTEMROOT, join(r.root, "missing")]) expect(at(p)).toThrow("refus");
  symlinkSync(r.main, link, "junction");
  expect(at(link)).toThrow("link");
  const box = temp("loomr-j-"); symlinkSync(r.main, join(box, "in"), "junction");
  expect(at(join(box, "in"))).toThrow("link");
  const bad = Bun.spawnSync(confineArgv({ argv: ["cmd.exe", "/c", "echo ran"], workspace: r.main, tmp: r.tmp, env: r.env, sandbox: "winbox" }).argv, { env: r.env });
  expect([bad.exitCode, String(bad.stdout)]).toEqual([126, ""]);
});

win("loomr-user, the user's own Herdr settings and button commands, is never writable to a worker", async () => {
  const r = await rig(), config = join(r.root, "home", ".config", "herdr-app"), user = join(config, "loomr-user"), odd = join(realpathSync(tmpdir()), "loomr-user"), inTree = join(dirname(r.file), "workers", "w", "loomr-user");
  for (const d of [user, odd, inTree]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, "buttons.json"), "{}"); }
  made.push(odd);
  try {
    for (const d of [user, odd, inTree, config]) expect(() => grantable(d, { ...r.env, HOME: join(r.root, "home") })).toThrow("refus");
    for (const d of [user, odd, inTree]) {
      r.box(["cmd.exe", "/d", "/s", "/c", 'echo x>"' + join(d, "new.json") + '"&echo x>>"' + join(d, "buttons.json") + '"&del /f "' + join(d, "buttons.json") + '"']);
      expect([existsSync(join(d, "new.json")), readFileSync(join(d, "buttons.json"), "utf8")]).toEqual([false, "{}"]);
      const asked = Bun.spawnSync(confineArgv({ argv: ["cmd.exe", "/c", "echo ran"], workspace: r.clone, tmp: d, env: r.env, sandbox: "winbox" }).argv, { env: r.env });
      expect([asked.exitCode, String(asked.stdout)]).toEqual([126, ""]);
    }
  } finally { rmSync(odd, { recursive: true, force: true }); }
});

win("capOf is one S-1-5-21 capability per directory, whatever its case", () => {
  expect(capOf("C:\\A\\b")).toMatch(/^S-1-5-21(-\d{1,10}){4}$/);
  expect(capOf("C:\\A\\b")).toBe(capOf("c:\\a\\B"));
  expect(capOf("C:\\A\\b")).not.toBe(capOf("C:\\A\\c"));
  expect(commandLine(["cmd.exe", "/d", "/s", "/c", 'echo "a b"'])).toBe('cmd.exe /d /s /c "echo "a b""');
});

win("reply, commit and submit run end to end: the host posts the draft as the worker and takes its commit over", async () => {
  const r = await rig(), me = [process.execPath, MAIN];
  const said = r.box(["env", "FEED_THREAD=T", ...me, "reply", "T", "--kind", "progress", "half way"]);
  expect([said.code, said.err]).toEqual([0, ""]);
  writeFileSync(join(r.clone, "b.txt"), "two\n");
  const sub = r.box(["env", "FEED_THREAD=T", ...me, "submit", "-m", "feat: b", "--summary", "done", "--cmd", "if exist b.txt (exit 0) else (exit 1)"]);
  expect([sub.code, sub.err]).toEqual([0, ""]);
  const head = git(r.clone, "rev-parse", "HEAD"), { drained, refused } = await drainOutboxes(r.file);
  expect(refused).toEqual([]);
  expect(drained.map((d) => [d.event.kind, d.event.role, d.event.author, d.event.evidence?.head ?? null])).toEqual([["progress", "worker", "claude-t", null], ["evidence", "worker", "claude-t", head]]);
  expect(git(r.main, "rev-parse", "refs/heads/" + r.branch)).toBe(head);
});

win("a confined process cannot speak for a human, write the ledger or serve", async () => {
  const r = await rig(), before = readEvents(r.file).length, me = [process.execPath, MAIN];
  for (const args of [["reply", "T", "--kind", "reply", "--role", "human", "yes"], ["withdraw", "T", "x"], ["post", "--repo", "app", "--title", "x"], ["serve", "--port", "0"], ["send", "t1", "x"]]) {
    for (const drop of [[], ["-u", "LOOMR_OUTBOX"]]) { const got = r.box(["env", ...drop, ...me, ...args]); expect([args[0], got.code === 0]).toEqual([args[0], false]); }
  }
  expect(readEvents(r.file).length).toBe(before);
  expect((await drainOutboxes(r.file)).drained).toEqual([]);
});

win("serve answers a trusted local client and refuses a confined one, on every route", async () => {
  const r = await rig(), server = serve({ port: 0, env: r.env, exec: async () => ({ code: 1, stdout: "", stderr: "" }), notifyFlushMs: 0, autoTickMs: 0, observeMs: 0, webhookMs: 0, updateMs: 0, nudgeEveryMs: 0, outlineFlushMs: 0 });
  try {
    expect((await fetch(server.url + "api/health")).status).toBe(200);
    const js = join(r.clone, "c.js");
    writeFileSync(js, "for (const [p, o] of [['api/health'], ['api/reply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{\"thread\":\"T\",\"text\":\"yes\"}' }]]) console.log((await fetch(process.argv[2] + p, o)).status);");
    const built = confineArgv({ argv: [process.execPath, js, String(server.url)], workspace: r.clone, tmp: r.tmp, outbox: r.outbox, env: r.env, sandbox: "winbox" }).argv, p = Bun.spawn(built, { cwd: r.clone, env: r.env, stdout: "pipe" });
    expect((await new Response(p.stdout).text()).trim().split(/\s+/)).toEqual(["403", "403"]);
    expect(readEvents(r.file).length).toBe(1);
  } finally { await server.stop(true); }
});

win("an unconfined worker is told so on its first line, and may not speak for a human either", async () => {
  const r = await rig(), argv = [process.execPath, MAIN, "confine", "--off", "--cwd", r.clone, "--set", "FEED_FILE=" + r.file, "--", process.execPath, MAIN, "reply", "T", "--kind", "reply", "--role", "human", "yes"];
  const p = Bun.spawnSync(argv, { env: r.env });
  expect(String(p.stdout).split("\n")[0]).toContain("NOT CONFINED");
  expect([p.exitCode === 0, readEvents(r.file).length]).toEqual([false, 1]);
  expect(trustOf(process.pid)).toMatchObject({ ok: true });
  expect(peerTrust({ address: "127.0.0.1", port: 1 }, 2)).toMatchObject({ ok: false });
  expect(peerTrust({ address: "203.0.113.9", port: 1 }, 2)).toMatchObject({ ok: true });
});

win("dispatch --launch confines by default, refuses without a sandbox, and marks the ledger when told not to", async () => {
  const r = await rig(), runs = [], exec = async (c) => { if (c[0] === "git") return spawnExec(c); if (c[1] === "run") { runs.push(c); return { code: 0, stdout: '{"address":"w1"}', stderr: "" }; } return { code: 0, stdout: '{"terminals":[]}', stderr: "" }; };
  rmSync(r.clone, { recursive: true, force: true });
  const go = (env, ...more) => run(["dispatch", "T", "--launch", "--runtime", "hc", "--repo-dir", r.main, ...more], { env: { ...r.env, ...env }, exec, cwd: r.main, agentCaller: async () => null }).then((x) => x.out, (e) => "ERR " + e.message);
  expect(await go({}, "--agent", "codex")).toContain("codex");
  expect(runs).toEqual([]);
  expect(await go({}, "--cmd", "echo hi")).toContain("confined by winbox");
  expect(runs[0]).toContain("confine"); expect(runs[0]).not.toContain("--off"); expect(runs[0]).not.toContain("env"); expect(runs[0]).not.toContain("sh");
  expect(readThread(r.file, "T").unconfined).toBe(false);
  expect(await go({}, "--cmd", "echo hi", "--no-sandbox", "--force")).toContain("NOT CONFINED");
  expect(runs[1]).toContain("--off");
  expect(readThread(r.file, "T").unconfined).toBe(true);
});

win("a worker folder runs one worker at a time: a second start says so, a helper command may still run, and the end frees it", async () => {
  const r = await rig(), up = join(r.clone, "up.txt"), wait = join(r.clone, "wait.js"), argvOf = (argv, outbox = r.outbox) => confineArgv({ argv, workspace: r.clone, tmp: r.tmp, outbox, env: r.env, sandbox: "winbox" }).argv;
  writeFileSync(wait, "require('fs').writeFileSync('up.txt', 'x'); setTimeout(() => {}, 60000);");
  const start = () => Bun.spawn(argvOf([process.execPath, wait]), { cwd: r.clone, env: r.env, stdin: "ignore", stdout: "ignore", stderr: "pipe" }), first = start();
  for (let i = 0; i < 400 && !existsSync(up); i++) await Bun.sleep(25);
  const second = r.box(["cmd.exe", "/d", "/c", "echo ran"]);
  expect([second.code, second.out]).toEqual([126, ""]);
  expect(second.err).toContain("this worker is already running in " + r.clone);
  const helper = Bun.spawnSync(argvOf(["cmd.exe", "/d", "/c", "echo helper"], null), { cwd: r.clone, env: r.env, stdin: "ignore" });
  expect([helper.exitCode, String(helper.stdout).trim()]).toEqual([0, "helper"]);
  first.kill(); await first.exited;
  expect(r.box(["cmd.exe", "/d", "/c", "echo ran"]).out.trim()).toBe("ran");
  rmSync(up);
  const both = [start(), start()];
  for (let i = 0; i < 400 && both.every((p) => p.exitCode === null); i++) await Bun.sleep(25);
  const lost = both.find((p) => p.exitCode !== null), said = await new Response(lost.stderr).text();
  expect([lost.exitCode, both.filter((p) => p.exitCode === null).length]).toEqual([126, 1]);
  expect(said).toContain("this worker is already running");
  for (const p of both) { p.kill(); await p.exited; }
});

win("when the self-test cannot pass, nothing starts and the ledger is untouched", async () => {
  const r = await rig(), before = readEvents(r.file).length, p = Bun.spawnSync([process.execPath, MAIN, "dispatch", "T", "--launch", "--runtime", "hc", "--repo-dir", r.main, "--cmd", "echo hi"], { env: { ...r.env, TEMP: "Q:\\missing", TMP: "Q:\\missing", TMPDIR: "Q:\\missing" } });
  expect([p.exitCode, String(p.stderr)]).toEqual([1, expect.stringContaining("failed its self-test")]);
  expect(readEvents(r.file).length).toBe(before);
});

win("launchAttempt starts without env or sh, and tells the worker how main reaches it on Windows", async () => {
  const r = await rig(), runs = [], exec = async (c) => (runs.push(c), { code: 0, stdout: '{"address":"w1","block_ids":["w1"]}', stderr: "" });
  const seat = await launchAttempt({ file: r.file, repoDir: r.main, thread: readThread(r.file, "T"), threads: [], attempt: "a1", agent: "agy", model: null, env: r.env, exec, sandbox: "winbox" });
  const argv = runs[0].slice(runs[0].indexOf("--") + 1);
  expect([argv.includes("env"), argv.includes("confine"), argv.includes("FEED_ATTEMPT=a1")]).toEqual([false, true, true]);
  expect(WORKER_PROTOCOL.startsWith("---")).toBe(false);
  expect(seat.accept).not.toContain("git pull --rebase origin main");
  const bundle = /git pull --rebase "([^"]+)" main/.exec(seat.accept)[1];
  writeFileSync(join(r.main, "c.txt"), "3\n"); git(r.main, "add", "-A"); git(r.main, "commit", "-qm", "moved");
  const { bundleMain } = await import("../cli/box.js"); await bundleMain(bundle, r.main, spawnExec);
  const got = Bun.spawnSync(confineArgv({ argv: ["git", "pull", "-q", "--rebase", bundle, "main"], workspace: seat.worktree, tmp: r.tmp, env: r.env, sandbox: "winbox" }).argv, { cwd: seat.worktree, env: r.env });
  expect([got.exitCode, String(got.stderr), existsSync(join(seat.worktree, "c.txt"))]).toEqual([0, "", true]);
});

win("a confined clone is retired only once its commits are taken over, and the check of a candidate runs confined", async () => {
  const { retireOne } = await import("../cli/retire.js"), r = await rig(), exec = async (c) => (c[0] === "hc" ? { code: 0, stdout: '{"terminals":[]}', stderr: "" } : spawnExec(c)), t = { thread: "T", verified: true, terminal: null, runtime: null, worktree: r.clone };
  writeFileSync(join(r.clone, "b.txt"), "b\n");
  expect(await retireOne(t, { exec, env: r.env })).toMatchObject({ action: "kept", note: expect.stringContaining("dirty") });
  expect(r.box(["git", "add", "-A"]).code + r.box(["git", "commit", "-qm", "b"]).code).toBe(0);
  expect(await retireOne(t, { exec, env: r.env })).toMatchObject({ action: "kept", note: expect.stringContaining("cannot count unmerged commits") });
  expect(existsSync(join(r.clone, "b.txt"))).toBe(true);
  git(r.main, "fetch", "-q", r.clone, "HEAD:refs/heads/taken");
  expect(await retireOne(t, { exec, env: r.env })).toMatchObject({ action: "retired" });
  expect([existsSync(r.clone), existsSync(join(r.main, "a.txt"))]).toEqual([false, true]);
});

win("the autonomous loop runs in the real sandbox: launch, commit, outbox evidence, the check, a proof; a red check is refused", async () => {
  for (const [check, ok] of [["if exist src\\new.js (exit 0) else (exit 1)", true], ["echo x>..\\escaped.txt", false]]) {
    const root = temp("wa-"), main = join(root, "app"), file = join(root, "state", "loomr.db"), env = { ...process.env, ...GITENV, FEED_FILE: file, LOOMR_CONFIG: join(root, "none.json"), LOOM_NO_NOTIFY: "1", LOOMR_NO_SANDBOX: "" };
    mkdirSync(join(main, ".loomr"), { recursive: true }); mkdirSync(join(main, "src")); git(main, "init", "-q", "-b", "main");
    writeFileSync(join(main, "src", "a.js"), "1\n"); writeFileSync(join(main, ".loomr", "contract.json"), JSON.stringify({ version: 1, critical: [], check, deliver: "exit 0", probe: null })); git(main, "add", "-A"); git(main, "commit", "-qm", "init");
    const live = [], exec = async (c) => { if (c[1] === "run") { live.push("w1"); return { code: 0, stdout: '{"address":"w1","block_ids":["w1"]}', stderr: "" }; } if (c[0] === "hc" || c[1] === "block") return { code: 0, stdout: JSON.stringify({ terminals: live.map((address) => ({ address, state: "live" })), blocks: live.map((block_id) => ({ block_id })) }), stderr: "" }; return spawnExec(c); };
    await run(["post", "--repo", "app", "--title", "Goal", "--thread", "A", "--owns", "src/", "--auto"], { env, exec, cwd: main });
    const tick = () => runReconcileTick({ file, repoDir: main, env, exec }), clone = join(root, "app-a-a1"), box = (...argv) => { const b = confineArgv({ argv: ["env", "FEED_THREAD=A", "FEED_ATTEMPT=a1", "FEED_FILE=" + file, ...argv], workspace: clone, tmp: join(root, "state", "workers", "a-a1", "tmp"), outbox: join(outboxRoot(file), "a-a1"), env, sandbox: "winbox" }).argv, r = Bun.spawnSync(b, { cwd: clone, env }); expect([argv.at(-1), r.exitCode, String(r.stderr)]).toEqual([argv.at(-1), 0, ""]); };
    expect(await tick()).toMatchObject({ action: "launch", launched: [{ attempt: "a1" }], failed: [] });
    box("cmd.exe", "/d", "/s", "/c", "echo 2 >src\\new.js"); box("git", "-c", "core.safecrlf=false", "add", "-A"); box("git", "commit", "-qm", "new");
    box(process.execPath, MAIN, "reply", "A", "--kind", "evidence", "--cmd", "x", "--exit", "0", "--head", git(clone, "rev-parse", "HEAD"), "done");
    const judged = await tick();
    expect(judged).toMatchObject({ action: "verify_proof", ok });
    expect(existsSync(join(root, "escaped.txt"))).toBe(false);
  }
}, 60000);

win("engines: agy gets its own home, claude its own config with a token and -p without one, the rest are refused by name", () => {
  const home = "H:\\w\\home", cwd = "H:\\w\\ws";
  expect(engineBox("agy", ["agy", "-i", "p"], { env: {}, home, cwd })).toMatchObject({ argv: ["agy", "--no-server", "-i", "p"], home });
  const bare = engineBox("claude", ["claude", "--model", "m", "p"], { env: {}, home, cwd }), tok = engineBox("claude", ["claude", "p"], { env: { CLAUDE_CODE_OAUTH_TOKEN: "x" }, home, cwd });
  expect([bare.argv.slice(0, 2), bare.home, bare.argv.at(-1)]).toEqual([["claude", "-p"], null, "p"]);
  expect(bare.vars.CLAUDE_CODE_USE_POWERSHELL_TOOL).toBe("1");
  expect([tok.argv, tok.home, tok.vars.CLAUDE_CONFIG_DIR]).toEqual([["claude", "--disallowedTools=Bash", "p"], home, home + "\\.claude"]);
  for (const e of ["codex", "pi"]) expect(() => engineBox(e, [e], { env: {}, home, cwd })).toThrow(e + " cannot run confined on Windows yet");
  const env = boxEnv({ PATH: "p", ORCA_PAIRING_CODE: "x", HC_SESSION: "s", CLAUDE_CODE_MESSAGING_TOKEN: "x", CLAUDE_CODE_OAUTH_TOKEN: "t", GH_TOKEN: "x" }, { engine: "claude" });
  expect(Object.keys(env).sort()).toEqual(["CLAUDE_CODE_OAUTH_TOKEN", "PATH"]);
});

win("an npm shim is run through node, so a prompt with newlines is not cut at the first one", () => {
  const dir = temp("shim-");
  writeFileSync(join(dir, "tool.cmd"), '@ECHO off\r\n"%_prog%"  "%dp0%\\lib\\cli.js" %*\r\n'); writeFileSync(join(dir, "odd.cmd"), "@echo %*\r\n"); mkdirSync(join(dir, "lib")); writeFileSync(join(dir, "lib", "cli.js"), "");
  const env = { PATH: dir + ";" + process.env.PATH }, node = Bun.which("node", { PATH: env.PATH });
  if (node) expect(programOf(["tool", "a\nb"], env)).toEqual([node, join(dir, "lib", "cli.js"), "a\nb"]);
  expect(() => programOf(["odd", "a\nb"], env)).toThrow("line break");
  expect(() => programOf(["no-such-tool"], env)).toThrow("not found");
});
