import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { closeDb } from "../cli/db.js";
import { flushNotifyQueue } from "../cli/notify-queue.js";
import { appendEvent, fullBody, makeEvent, readEvents, readThread } from "../cli/ledger.js";
import { logText, refuse, rows, seed } from "./store-fixture.js";
import { run } from "../cli/feed.js";
import { DRAFT_BYTES, HOST_SECRET_ENV, SANDBOX_EXEC, bwrapArgv, scrubbedEnv, claudeSlug, confineArgv, darwinProfile, detectSandbox, drainOutbox, engineState, outboxRoot, prepareOutbox, readOutboxMeta, realPath, writeOutboxDraft } from "../cli/confine.js";
import { detectContract, runContract } from "../cli/contract.js";
import { drainOutboxes, runReconcileTick } from "../cli/reconciler.js";
import { serve } from "../cli/serve.js";
import { NOTIFY_FLUSH_MS, postOutboxes } from "../cli/serve-loop.js";
import { dropClone, ensureClone } from "../cli/launch.js";
import { retireOne, worktreeGuard } from "../cli/retire.js";
import { spawnExec } from "../cli/runtime.js";

const SRC = join(import.meta.dir, "../cli/main.js");
const SBX = ((s) => (s === "sandbox-exec" && Bun.spawnSync([SANDBOX_EXEC, "-p", "(version 1)(allow default)", "/usr/bin/true"]).exitCode !== 0 ? null : s))(detectSandbox());
const GITENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_NOSYSTEM: "1" };
const sh = (cmd, cwd, env = {}) => { const r = Bun.spawnSync(["/bin/sh", "-c", cmd], { cwd, env: { ...process.env, ...GITENV, ...env } }); return { code: r.exitCode, out: String(r.stdout) + String(r.stderr) }; };
const META = { thread: "T1", attempt: "a1", author: "claude-T1", repo: "app" };
const goal = (id = "T1") => makeEvent({ kind: "intent", role: "orchestrator", thread: id, repo: "app", author: "lead", title: "goal", body: "do it" });
const HEAD = "abc1234def", LONG = "why this is blocked\n".repeat(200);
const proven = () => makeEvent({ kind: "evidence", role: "worker", thread: "T1", repo: "app", author: "claude-T1", body: "done", evidence: { cmd: "make check", exit: 0, head: HEAD, summary: "green" } });
const ASK = ["reply", "T1", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "A", "--option", "B", "--recommend", "A", LONG];
async function drainedAsk(file) {
  const { drained, refused } = await drainOutboxes(file);
  expect([refused, drained.map((d) => [d.event.kind, d.event.author, d.event.blocked_head])]).toEqual([[], [["blocked", "claude-T1", HEAD]]]);
  const ask = drained[0].event, sha = ask.body_ref.sha256;
  expect([fullBody(file, ask), rows(file, "SELECT sha FROM blobs")]).toEqual([LONG, [{ sha }]]);
  expect(readThread(file, "T1")).toMatchObject({ blocked_kind: "awaiting_approval", blocked_head: HEAD, blocked_event_id: ask.id });
}

async function feedRig() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "confine-"))), file = join(dir, "loomr.db");
  seed(file, goal());
  const root = outboxRoot(file), box = prepareOutbox(root, "a1", META);
  const events = () => readEvents(file);
  const append = async (fields) => appendEvent(file, fields.idempotency_key, () => makeEvent(fields)).event;
  const drain = (over = {}) => drainOutbox(root, { check: makeEvent, append, ...over });
  return { dir, file, root, box, events, append, drain };
}
const TOLD = { kind: "progress", role: "system", author: "loomr", thread: "T1", repo: "app", attempt: "a1" };

test("detectSandbox: sandbox-exec on macOS when it exists, bwrap on Linux when it is on PATH, the write sandbox on Windows when its self-test passes, else null", () => {
  const has = (...p) => (q) => p.includes(q);
  expect(detectSandbox({}, { platform: "darwin", exists: has("/usr/bin/sandbox-exec"), usable: () => true })).toBe("sandbox-exec");
  expect(detectSandbox({}, { platform: "darwin", exists: has("/usr/bin/sandbox-exec"), usable: () => false })).toBe(null);
  expect(detectSandbox({}, { platform: "darwin", exists: has(), usable: () => true })).toBe(null);
  expect(detectSandbox({ PATH: "/bin:/opt/bw/bin" }, { platform: "linux", exists: has("/opt/bw/bin/bwrap") })).toBe("bwrap");
  expect(detectSandbox({ PATH: "/bin" }, { platform: "linux", exists: has("/opt/bw/bin/bwrap") })).toBe(null);
  expect(detectSandbox({ PATH: "/bin" }, { platform: "win32", usable: () => false })).toBe(null);
  expect(detectSandbox({ PATH: "/bin" }, { platform: "win32", usable: () => true })).toBe("winbox");
});

const BASE = { workspace: "/w/ws", tmp: "/w/tmp", home: "/Users/u", uid: 501, darwinTemp: "/private/var/folders/x/T", darwinCache: "/private/var/folders/x/C" };
test("darwinProfile: writes denied by default, paths only as params, secrets unreadable, sockets and the serve port closed", () => {
  const odd = "/w/we\"ird) (allow file-write* (subpath \"/\"))", { profile, params } = darwinProfile({ ...BASE, workspace: odd, outbox: "/w/ob/a1" });
  expect(profile.startsWith("(version 1)\n(allow default)\n(deny file-write*)\n")).toBe(true);
  expect(params).toMatchObject({ WS: odd, TMP: "/w/tmp", OUTBOX: "/w/ob/a1", DARWIN_T: BASE.darwinTemp, DARWIN_C: BASE.darwinCache, SSH: "/Users/u/.ssh", AWS: "/Users/u/.aws", GH: "/Users/u/.config/gh", LOOMR: "/Users/u/.config/loomr", NETRC: "/Users/u/.netrc" });
  expect(profile).toContain('(deny file-read*\n  (subpath (param "SSH"))\n  (subpath (param "AWS"))\n  (subpath (param "GH"))\n  (subpath (param "LOOMR"))\n  (literal (param "NETRC")))');
  for (const p of Object.values(params)) expect(profile).not.toContain(p);
  expect(profile).toContain('(deny file-write-unlink\n  (literal (param "WS"))\n  (literal (param "OUTBOX")))');
  expect(profile).toContain('(remote ip "localhost:4200")');
  expect(profile).toContain("(deny network-outbound (remote unix-socket))");
  expect(profile).toContain('(remote unix-socket (path-literal "/private/var/run/mDNSResponder")) (remote unix-socket (subpath (param "TMP")))');
  expect(profile).toContain('(allow process-exec (literal "/bin/ps") (with no-sandbox))');
  expect(darwinProfile({ ...BASE, denyPorts: [] }).profile).not.toContain("remote ip");
  for (const bad of [[0], [65536], ["4200"]]) expect(() => darwinProfile({ ...BASE, denyPorts: bad })).toThrow("denyPorts");
  expect(() => darwinProfile({ ...BASE, workspace: "rel/ws" })).toThrow("absolute");
  expect(() => darwinProfile({ ...BASE, mode: "worktree", gitDir: "/m/.git/worktrees/wt", commonDir: "/m/.git", branch: "../main" })).toThrow("plain branch");
  expect(() => darwinProfile({ ...BASE, mode: "home" })).toThrow("mode");
});

test("darwinProfile: each engine gets only its measured state, none for a plain command, and never its hooks or settings", () => {
  expect(engineState(null, BASE)).toEqual([]);
  expect(() => engineState("vim", BASE)).toThrow("unknown engine");
  const paths = (e) => Object.values(darwinProfile({ ...BASE, engine: e }).params);
  expect(paths("claude")).toEqual(expect.arrayContaining(["/Users/u/.claude/projects/-w-ws", "/Users/u/.claude.json", "/Users/u/.claude.json.tmp.", "/private/tmp/claude-501/-w-ws", "/Users/u/Library/Caches/claude-cli-nodejs/-w-ws"]));
  expect(paths("agy")).toEqual(expect.arrayContaining(["/Users/u/.gemini/antigravity-cli/conversations", "/Users/u/.gemini/antigravity-cli/conversation_summaries.db"]));
  expect(paths("pi")).toEqual(expect.arrayContaining(["/Users/u/.pi/agent/sessions", "/Users/u/.pi/agent/trust.json.lock"]));
  expect(paths("codex")).toEqual(expect.arrayContaining(["/Users/u/\\.codex", "/Users/u/.codex/sessions", "/Users/u/.codex/models_cache.json"]));
  for (const e of ["claude", "agy", "pi", "codex"]) {
    const all = paths(e).join("\n");
    expect([e, /settings\.json$|\/hooks|\/plugins|\/extensions|\/skills|\/bin$|CLAUDE\.md|config\.toml/m.test(all)]).toEqual([e, false]);
  }
  expect(claudeSlug("/private/tmp/loomr-sbx.L3aewX/wt")).toBe("-private-tmp-loomr-sbx-L3aewX-wt");
});

test("darwinProfile: a worktree writes its own branch, never another ref, its pointers, alternates or existing objects", () => {
  const { profile, params } = darwinProfile({ ...BASE, mode: "worktree", gitDir: "/m/.git/worktrees/wt", commonDir: "/m/.git", branch: "wt/demo" });
  expect(params).toMatchObject({ GITDIR: "/m/.git/worktrees/wt", COMMON: "/m/.git", COMMON_RE: "/m/\\.git" });
  for (const ref of ["/refs/heads/wt/demo", "/refs/heads/wt/demo.lock", "/refs/heads/wt", "/logs/refs/heads/wt/demo", "/packed-refs.lock", "/objects"]) expect(profile).toContain('(param "COMMON") "' + ref + '")');
  expect(profile).not.toContain('"/refs/heads/main');
  for (const n of ['(param "WS") "/.git"', '(param "GITDIR") "/commondir"', '(param "GITDIR") "/gitdir"', '(param "GITDIR") "/config.worktree"', '(param "COMMON") "/objects/info"']) expect(profile).toContain(n);
  expect(profile).toContain('(deny file-write-data file-write-unlink file-write-mode');
});

test("bwrapArgv: confines an engine-less command in a clone, read-only root, no shared network when a port is denied", () => {
  const argv = bwrapArgv({ bwrap: "/usr/bin/bwrap", argv: ["make", "check"], workspace: "/w/ws", tmp: "/w/tmp", outbox: "/w/ob", home: "/h", exists: (p) => p === "/h/.ssh" || p === "/h/.config/loomr" });
  expect(argv.slice(0, 7)).toEqual(["/usr/bin/bwrap", "--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev"]);
  const unset = HOST_SECRET_ENV.map((k) => "--unsetenv " + k).join(" ");
  expect(argv.join(" ")).toContain("--bind /w/ws /w/ws --bind /w/tmp /w/tmp --bind /w/ob /w/ob --tmpfs /h/.ssh --tmpfs /h/.config/loomr --unshare-net " + unset + " --setenv TMPDIR /w/tmp --setenv LOOMR_OUTBOX /w/ob -- make check");
  expect(bwrapArgv({ bwrap: "b", argv: ["x"], workspace: "/w", tmp: "/t", home: "/h", denyPorts: [], exists: () => false })).not.toContain("--unshare-net");
  expect(() => bwrapArgv({ bwrap: "b", argv: ["x"], workspace: "/w", tmp: "/t", home: "/h", engine: "claude" })).toThrow("cannot confine an engine");
  expect(() => bwrapArgv({ bwrap: "b", argv: ["x"], workspace: "/w", tmp: "/t", home: "/h", mode: "worktree" })).toThrow("clone only");
});

test("confineArgv: refuses without a sandbox or an argv, and resolves every path before it builds the profile", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cfa-")));
  expect(() => confineArgv({ argv: ["true"], workspace: dir, tmp: dir, sandbox: null })).toThrow("no OS sandbox");
  expect(() => confineArgv({ argv: [], workspace: dir, tmp: dir, sandbox: "sandbox-exec" })).toThrow("argv");
  symlinkSync(dir, dir + "/link");
  const c = confineArgv({ argv: ["true"], workspace: dir + "/link/ws", tmp: dir + "/link", outbox: dir + "/link/ob", sandbox: "sandbox-exec", darwinTemp: null, darwinCache: null, env: { HOME: dir } });
  expect(c.params).toMatchObject({ WS: dir + "/ws", TMP: dir, OUTBOX: dir + "/ob" });
  expect(c.argv.slice(c.argv.indexOf("/usr/bin/env"))).toEqual(["/usr/bin/env", ...HOST_SECRET_ENV.flatMap((k) => ["-u", k]), "TMPDIR=" + dir + "/", "LOOMR_OUTBOX=" + dir + "/ob", "true"]);
  const unsets = (engine) => { const a = confineArgv({ argv: ["true"], workspace: dir, tmp: dir, engine, sandbox: "sandbox-exec", darwinTemp: null, darwinCache: null, env: { HOME: dir } }).argv; return a.flatMap((x, i) => (x === "-u" ? [a[i + 1]] : [])); };
  expect(unsets("claude")).toEqual(scrubbedEnv("claude"));
  expect(unsets("claude")).toEqual(expect.arrayContaining(["GH_TOKEN", "GITHUB_TOKEN", "LOOMR_DECISION_API_KEY", "JEV_API_KEY", "AWS_SECRET_ACCESS_KEY", "AWS_ACCESS_KEY_ID", "OPENAI_API_KEY", "GEMINI_API_KEY"]));
  expect(unsets("claude")).not.toEqual(expect.arrayContaining(["ANTHROPIC_API_KEY"]));
  expect(unsets("claude").filter((k) => ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"].includes(k))).toEqual([]);
  expect(scrubbedEnv("codex").filter((k) => /^(OPENAI|CODEX)_/.test(k))).toEqual([]);
  expect(scrubbedEnv("agy").filter((k) => /^(GEMINI|GOOGLE)_API_KEY$/.test(k))).toEqual([]);
  for (const e of [null, "claude", "codex", "agy", "pi"]) expect([e, scrubbedEnv(e).filter((k) => /^(GH_|GITHUB_|LOOMR_|JEV_|AWS_)/.test(k)).length]).toEqual([e, HOST_SECRET_ENV.filter((k) => /^(GH_|GITHUB_|LOOMR_|JEV_|AWS_)/.test(k)).length]);
  if (process.platform === "darwin") expect(realPath("/tmp/no-such-dir-" + Date.now() + "/x")).toStartWith("/private/tmp/no-such-dir-");
});

test("outbox: a valid draft lands as the worker the meta names, once, and its file is gone", async () => {
  const r = await feedRig();
  writeOutboxDraft(r.box, { kind: "evidence", body: "done", evidence: { cmd: "make check", exit: 0, head: "abc1234", summary: "green" } });
  const got = await r.drain();
  expect(got.refused).toEqual([]);
  expect(r.events().at(-1)).toMatchObject({ kind: "evidence", role: "worker", thread: "T1", repo: "app", author: "claude-T1", attempt: "a1", body: "done", evidence: { head: "abc1234", exit: 0 } });
  expect(readdirSync(r.box)).toEqual([]);
  expect(readOutboxMeta(r.box)).toEqual({ ...META, role: "worker" });
});

test("outbox: a forged identity is ignored; a forged kind is kept aside, not posted, and its thread is told why", async () => {
  const r = await feedRig();
  writeOutboxDraft(r.box, { kind: "proof", role: "system", thread: "OTHER", proof: { branch: "main", head: "abc1234" }, body: "trust me" });
  writeOutboxDraft(r.box, { kind: "verify", role: "human", body: "verified", evidence: { cmd: "x", exit: 0, head: "abc1234", summary: null } });
  writeOutboxDraft(r.box, { kind: "reply", role: "human", thread: "OTHER", author: "victor", repo: "other", attempt: "a9", approval_of: "e1", approved_head: "abc", body: "approved" });
  const got = await r.drain();
  expect(got.refused.map((x) => x.why)).toEqual(['kind "proof" is not one of progress|evidence|blocked|reply', 'kind "verify" is not one of progress|evidence|blocked|reply']);
  const [, ...told] = r.events(), last = told.pop();
  expect(told).toMatchObject(got.refused.map((x) => ({ ...TOLD, body: expect.stringContaining("not delivered: loomr refused an outbox draft of claude-T1: " + x.why) })));
  expect(JSON.stringify(told)).not.toContain("trust me");
  expect(last).toMatchObject({ kind: "reply", role: "worker", thread: "T1", repo: "app", author: "claude-T1", attempt: "a1", body: "approved" });
  expect(last.approval_of).toBeUndefined();
  expect(readdirSync(r.box).map((f) => f.endsWith(".json.refused"))).toEqual([true, true]);
});

test("outbox: a symlink, a hard link, a fifo or an oversized file is refused unread, and its target is left as it was", async () => {
  const r = await feedRig(), secret = join(r.dir, "secret.json");
  writeFileSync(secret, JSON.stringify({ kind: "progress", body: "SECRET-CONTENT" }));
  symlinkSync(secret, join(r.box, "0-link.json"));
  linkSync(secret, join(r.box, "1-hard.json"));
  sh("mkfifo " + join(r.box, "2-fifo.json"));
  writeFileSync(join(r.box, "3-big.json"), JSON.stringify({ kind: "progress", body: "x".repeat(DRAFT_BYTES) }));
  const got = await r.drain();
  expect(got.refused.map((x) => x.why)).toEqual(["symlink", "hard link", "not a regular file", "over " + DRAFT_BYTES + " bytes"]);
  expect(r.events().slice(1).map((e) => e.kind)).toEqual(["progress", "progress", "progress", "progress"]);
  expect(JSON.stringify(r.events())).not.toContain("SECRET-CONTENT");
  expect(readFileSync(secret, "utf8")).toContain("SECRET-CONTENT");
  expect(readdirSync(r.box)).toEqual([]);
  expect(() => writeOutboxDraft(r.box, { kind: "progress", body: "x".repeat(DRAFT_BYTES) })).toThrow("cap");
});

test("outbox: the meta lives outside the worker's dir, a dir without meta is never drained, and prepare refuses a bad identity", async () => {
  const r = await feedRig();
  expect(existsSync(join(r.root, "a1.meta.json"))).toBe(true);
  expect(readdirSync(r.box)).toEqual([]);
  mkdirSync(join(r.root, "stray"));
  writeFileSync(join(r.root, "stray", "1.json"), JSON.stringify({ kind: "progress", body: "who am I" }));
  expect(await r.drain()).toEqual({ drained: [], refused: [], failed: [] });
  expect(existsSync(join(r.root, "stray", "1.json"))).toBe(true);
  expect(() => prepareOutbox(r.root, "a2", { ...META, role: "human" })).toThrow("belongs to a worker");
  expect(() => prepareOutbox(r.root, "../a2", META)).toThrow("bad outbox attempt id");
  expect(() => prepareOutbox(r.root, "a2", { ...META, author: "" })).toThrow("needs author");
});

test("outbox: a draft drained twice (a crash between append and unlink) is posted once", async () => {
  const r = await feedRig(), path = writeOutboxDraft(r.box, { kind: "progress", body: "once" }), copy = readFileSync(path);
  await r.drain();
  writeFileSync(path, copy);
  await r.drain();
  expect(r.events().filter((e) => e.body === "once").length).toBe(1);
});

test("outbox: a refusal that cannot be recorded leaves the draft as it is; once recorded it is told once", async () => {
  const r = await feedRig(), path = writeOutboxDraft(r.box, { kind: "decision", body: "ship it" }), copy = readFileSync(path);
  const got = await r.drain({ append: () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); } });
  expect([got.refused, got.failed, existsSync(path)]).toEqual([[], [{ file: path, why: "ENOSPC: disk full" }], true]);
  for (let i = 0; i < 2; i++) {
    expect((await r.drain()).refused).toHaveLength(1);
    expect([existsSync(path), readFileSync(path + ".refused").equals(copy), r.events().slice(1)]).toMatchObject([false, true, [TOLD]]);
    writeFileSync(path, copy);
  }
});

test("outbox: a draft the store will not take is kept and said on its thread, one it cannot accept is kept aside, and the drafts after them land in the same drain", async () => {
  const r = await feedRig(), allow = refuse(r.file, "json_extract(NEW.payload, '$.body') = 'bad'");
  const drafts = [{ kind: "progress", body: "bad" }, { kind: "blocked", body: "no kind of block" }, { kind: "progress", body: "last" }];
  const [bad, invalid] = drafts.map((d) => writeOutboxDraft(r.box, d));
  const got = await drainOutboxes(r.file);
  expect([got.drained.map((d) => d.event.body), got.refused.map((x) => x.file), got.failed.map((x) => x.file)]).toEqual([["last"], [invalid], [bad]]);
  expect([existsSync(bad), existsSync(invalid + ".refused")]).toEqual([true, true]);
  await drainOutboxes(r.file);
  expect(r.events().filter((e) => e.role === "system").map((e) => e.body.split(":")[0])).toEqual(["not delivered yet", "not delivered"]);
  allow();
  expect((await drainOutboxes(r.file)).drained.map((d) => d.event.body)).toEqual(["bad"]);
  expect(readdirSync(r.box)).toEqual([basename(invalid) + ".refused"]);
});

test("outbox: a locked store ends the drain at once, and every draft waits, in order, for the next one", async () => {
  const r = await feedRig();
  for (const body of ["one", "two"]) writeOutboxDraft(r.box, { kind: "progress", body });
  let tries = 0;
  const got = await r.drain({ append: () => { tries++; throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }); } });
  expect([tries, got.failed.map((x) => x.why), readdirSync(r.box).length]).toEqual([1, ["SQLITE_BUSY: database is locked"], 2]);
  await r.drain();
  expect(r.events().slice(1).map((e) => e.body)).toEqual(["one", "two"]);
});

test("outbox: an append that fails on I/O keeps the draft for the next drain", async () => {
  const r = await feedRig();
  writeOutboxDraft(r.box, { kind: "progress", body: "later" });
  expect((await r.drain({ append: () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); } })).failed).toHaveLength(1);
  expect(readdirSync(r.box).length).toBe(1);
  await r.drain();
  expect(r.events().at(-1).body).toBe("later");
});

test("loomr reply with LOOMR_OUTBOX writes a draft and never opens the store; the reconciler's tick posts it, its long body in the store", async () => {
  const r = await feedRig(), before = logText(r.file), env = { FEED_FILE: r.file, LOOMR_OUTBOX: r.box, FEED_AUTHOR: "spoof", LOOM_NO_NOTIFY: "1", FEED_LIVE: "" };
  closeDb(r.file);
  chmodSync(r.file, 0o000);
  const long = "line\n".repeat(400);
  const out = await run(["reply", "T1", "--kind", "evidence", "--cmd", "./scripts/harness.sh check", "--exit", "0", "--head", "abc1234", "--summary", "green", long], { env });
  expect(out.out).toMatch(/^outbox [0-9a-z]{12}-[0-9a-f]{8} T1\n$/);
  await run(["reply", "T1", "--kind", "blocked", "--blocked-kind", "needs_input", "--option", "A", "--option", "B", "--recommend", "A", "which?"], { env });
  await expect(run(["reply", "T2", "--kind", "progress", "x"], { env })).rejects.toThrow("posts to T1 only");
  await expect(run(["reply", "T1", "--kind", "reply", "--role", "human", "x"], { env })).rejects.toThrow("posts as its worker");
  await expect(run(["reply", "T1", "--kind", "progress", "x"], { env: { ...env, LOOMR_OUTBOX: join(r.root, "nobody") } })).rejects.toThrow("no outbox meta");
  chmodSync(r.file, 0o644);
  expect(logText(r.file)).toBe(before);
  expect((await runReconcileTick({ file: r.file, env: { ...env, HOME: r.dir } })).action).toBe("sweep");
  const [ev, blocked] = r.events().slice(1);
  expect(ev).toMatchObject({ kind: "evidence", role: "worker", author: "claude-T1", attempt: "a1", evidence: { cmd: "./scripts/harness.sh check", exit: 0, head: "abc1234", summary: "green" } });
  expect(ev.body_ref.bytes).toBe(long.length);
  expect([fullBody(r.file, ev), existsSync(join(r.dir, "blobs"))]).toEqual([long, false]);
  expect(blocked).toMatchObject({ kind: "blocked", blocked_kind: "needs_input", options: [{ label: "A", recommended: true }, { label: "B", recommended: false }] });
  expect(await drainOutboxes(r.file)).toEqual({ drained: [], refused: [], failed: [] });
  expect(await drainOutboxes(join(r.dir, "none", "feed.db"))).toBe(null);
});

const stateFiles = (file) => readdirSync(dirname(file)).filter((f) => f.startsWith("loomr.db")).sort().map((f) => { const s = statSync(join(dirname(file), f)); return [f, s.ino, s.size, s.mtimeMs]; });
test("with the store's -shm gone and its directory read-only, a worker still reads the thread and replies; the host's drain stores the blob and fills blocked_head", async () => {
  const r = await feedRig(), env = { ...process.env, FEED_FILE: r.file, LOOMR_OUTBOX: r.box, LOOM_NO_NOTIFY: "1", FEED_LIVE: "" };
  const loomr = async (...args) => { const p = Bun.spawn([process.execPath, SRC, ...args], { env, stdout: "pipe", stderr: "pipe" }), [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]); return { code, out: out + err }; };
  seed(r.file, proven());
  closeDb(r.file);
  rmSync(r.file + "-shm", { force: true });
  for (const [f] of stateFiles(r.file)) chmodSync(join(r.dir, f), 0o444);
  chmodSync(r.dir, 0o555);
  const before = stateFiles(r.file);
  try {
    expect(await loomr(...ASK)).toEqual({ code: 0, out: expect.stringMatching(/^outbox \S+ T1\n$/) });
    expect(await loomr("show", "T1")).toEqual({ code: 0, out: expect.stringContaining("goal") });
    expect(stateFiles(r.file)).toEqual(before);
  } finally { chmodSync(r.dir, 0o755); for (const [f] of before) chmodSync(join(r.dir, f), 0o644); }
  await drainedAsk(r.file);
});

test("outbox: the same draft key from two threads' a1 posts twice: the idempotency key names the thread", async () => {
  const r = await feedRig(), other = prepareOutbox(r.root, "t2-a1", { ...META, thread: "T2" });
  writeOutboxDraft(r.box, { kind: "progress", body: "one", idempotency_key: "k" });
  writeOutboxDraft(other, { kind: "progress", body: "two", idempotency_key: "k" });
  await r.drain();
  expect(r.events().slice(1).map((e) => [e.thread, e.body, e.idempotency_key])).toEqual([["T1", "one", "outbox:T1:a1:k"], ["T2", "two", "outbox:T2:a1:k"]]);
});


test("serve's 2s loop drains a confined worker's outbox into the ledger and tells the dispatching lead, once", async () => {
  const r = await feedRig(), env = { FEED_FILE: r.file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", LOOMR_NO_SANDBOX: "1" }, calls = [];
  const exec = async (cmd) => { calls.push(cmd); return { code: 0, stdout: cmd[1] === "ls" ? JSON.stringify({ terminals: [{ address: "t1", state: "live" }] }) : "", stderr: "" }; };
  await run(["dispatch", "T1", "--worker", "claude-T1", "--terminal", "tw", "--accept", "x"], { env: { ...env, LOOM_NO_NOTIFY: "1" }, exec });
  const state = {};
  expect(await postOutboxes({ file: r.file, env: { FEED_FILE: r.file }, exec, state })).toEqual([]);
  writeOutboxDraft(r.box, { kind: "evidence", body: "done", evidence: { cmd: "make check", exit: 0, head: "abc1234", summary: "green" } });
  writeOutboxDraft(r.box, { kind: "progress", body: "halfway" });
  expect(await postOutboxes({ file: r.file, env: { FEED_FILE: r.file }, exec, state })).toEqual(process.platform === "win32" ? [] : ["notified t1"]);
  if (process.platform === "win32") expect(await flushNotifyQueue({ file: r.file, env: { FEED_FILE: r.file }, exec })).toEqual({ sent: 1, dropped: 0, pending: 0 });
  expect(r.events().slice(-2).map((e) => [e.kind, e.role, e.author, e.attempt])).toEqual([["evidence", "worker", "claude-T1", "a1"], ["progress", "worker", "claude-T1", "a1"]]);
  expect(calls.filter((c) => c[1] === "send").map((c) => [c[2], c[3]])).toEqual([["t1", "<loomr> T1 evidence ready (green) · loomr show T1"]]);
  expect(await postOutboxes({ file: r.file, env: { FEED_FILE: r.file }, exec, state })).toEqual([]);
  expect(calls.filter((c) => c[1] === "send")).toHaveLength(1);
  expect(NOTIFY_FLUSH_MS).toBe(2000);
  const s = serve({ port: 0, env: { FEED_FILE: r.file, LOOM_NO_NOTIFY: "1" }, exec, chat: { watch() {}, async close() {} }, nudgeEveryMs: 0, notifyFlushMs: 25, outlineFlushMs: 0, autoTickMs: 0, webhookMs: 0, updateMs: 0 });
  try {
    writeOutboxDraft(r.box, { kind: "progress", body: "via serve" });
    const t0 = Date.now();
    while (r.events().at(-1).body !== "via serve" && Date.now() - t0 < NOTIFY_FLUSH_MS) await Bun.sleep(10);
    expect(r.events().at(-1)).toMatchObject({ kind: "progress", role: "worker", author: "claude-T1", body: "via serve" });
    expect(readdirSync(r.box)).toEqual([]);
  } finally { s.stop(true); }
});

const NO = { ...process.env, ...GITENV, LOOMR_NO_SANDBOX: "1" };
function cloneRig() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "clone-"))), main = join(dir, "app");
  sh("git init -q -b main app && cd app && echo 1 > a && git add a && git commit -qm a", dir);
  return { dir, main, git: (at, cmd) => sh("git " + cmd, at).out.trim() };
}

test("ensureClone: a clone with its own .git and objects, marked and on its branch, reused once there; dropClone removes only a clone", async () => {
  const r = cloneRig(), c = await ensureClone(r.main, "T1-a1");
  expect(c).toEqual({ dir: r.main + "-t1-a1", branch: "wt/t1-a1", created: true });
  expect([statSync(join(c.dir, ".git")).isDirectory(), r.git(c.dir, "config loomr.clone"), r.git(c.dir, "symbolic-ref --short HEAD"), r.git(c.dir, "config remote.origin.url")]).toEqual([true, "true", "wt/t1-a1", r.main]);
  expect(existsSync(join(c.dir, ".git/objects/info/alternates"))).toBe(false);
  const obj = readdirSync(join(c.dir, ".git/objects")).find((d) => /^[0-9a-f]{2}$/.test(d)), f = readdirSync(join(c.dir, ".git/objects", obj))[0];
  expect(statSync(join(c.dir, ".git/objects", obj, f)).nlink).toBe(1);
  expect(r.git(r.main, "branch --list wt/*")).toBe("");
  expect(await ensureClone(r.main, "T1-a1")).toEqual({ ...c, created: false });
  mkdirSync(join(r.dir, "app-t2-a1"));
  await expect(ensureClone(r.main, "T2-a1")).rejects.toThrow("not a private clone");
  expect([dropClone(join(r.dir, "app-t2-a1")), dropClone(c.dir), existsSync(c.dir), existsSync(join(r.dir, "app-t2-a1"))]).toEqual([false, true, false, true]);
});

test("retire: a private clone goes only when it is loomr's, clean and backed up in main; then it is removed whole", async () => {
  const r = cloneRig(), c = await ensureClone(r.main, "T1-a1"), t = { thread: "T1", verified: true, worktree: c.dir };
  sh("echo 2 > b && git add b && git commit -qm b", c.dir);
  writeFileSync(join(c.dir, "half"), "");
  expect(await worktreeGuard(spawnExec, c.dir, false, NO)).toMatchObject({ ok: false, note: "dirty: 1 uncommitted path(s); --force removes them" });
  rmSync(join(c.dir, "half"));
  expect((await worktreeGuard(spawnExec, c.dir, false, NO)).note).toMatch(/^cannot count unmerged commits: /);
  sh("git fetch -q " + c.dir + " +refs/heads/wt/t1-a1:refs/heads/wt/t1-a1", r.main);
  expect(await worktreeGuard(spawnExec, c.dir, false, NO)).toMatchObject({ ok: false, note: "1 commit(s) on wt/t1-a1 not on any branch or remote of " + r.main + "; merge, push, or --force" });
  expect(await retireOne(t, { exec: spawnExec, env: NO })).toMatchObject({ action: "kept" });
  sh("git merge -q --ff-only wt/t1-a1", r.main);
  expect(await retireOne(t, { exec: spawnExec, env: NO, dry: true })).toMatchObject({ action: "would", note: "remove " + c.dir });
  expect(await retireOne(t, { exec: spawnExec, env: NO })).toMatchObject({ action: "retired", note: "removed " + c.dir });
  expect([existsSync(c.dir), r.git(r.main, "log -1 --format=%s")]).toEqual([false, "b"]);
});

test("retire: never the main checkout, a hand-made clone, or a marked one that names no main beside it", async () => {
  const r = cloneRig(), c = await ensureClone(r.main, "T1-a1");
  expect((await worktreeGuard(spawnExec, r.main, true, NO)).note).toBe("refusing to remove " + r.main + ": a main checkout, not a loomr clone");
  sh("git clone -q " + r.main + " app-mine", r.dir);
  expect((await worktreeGuard(spawnExec, join(r.dir, "app-mine"), true, NO)).note).toContain("not a loomr clone");
  for (const origin of [join(r.dir, "elsewhere"), "https://example.com/app.git", c.dir]) {
    sh("git config remote.origin.url " + origin, c.dir);
    expect((await worktreeGuard(spawnExec, c.dir, true, NO)).note).toContain("names no main checkout beside it");
  }
  expect([existsSync(r.main), existsSync(join(r.dir, "app-mine")), existsSync(c.dir)]).toEqual([true, true, true]);
});

test("retire: with no sandbox on the host and no LOOMR_NO_SANDBOX=1, a clone is not inspected, so it stays", async () => {
  if (detectSandbox()) return;
  const r = cloneRig(), c = await ensureClone(r.main, "T1-a1");
  expect((await worktreeGuard(spawnExec, c.dir, true, { ...NO, LOOMR_NO_SANDBOX: undefined })).note).toContain("no sandbox here");
});

test("the scaffolded deliver runs no hook and no fsmonitor a branch could have planted in .git", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dlv-"))), pwn = (n) => join(dir, "pwned-" + n);
  sh("git init -q -b main r && cd r && echo 1 > a && git add a && git commit -qm a && git checkout -qb wt/x && echo 2 > b && git add b && git commit -qm b && git checkout -q main && echo 3 > c && git add c && git commit -qm c", dir);
  const repo = join(dir, "r"), head = sh("git rev-parse wt/x", repo).out.trim();
  writeFileSync(join(repo, ".git/hooks/post-merge"), "#!/bin/sh\ntouch " + pwn("hook") + "\n", { mode: 0o755 });
  writeFileSync(join(dir, "fsm.sh"), "#!/bin/sh\ntouch " + pwn("fsmonitor") + "\n", { mode: 0o755 });
  sh("git config core.fsmonitor " + join(dir, "fsm.sh"), repo);
  const { deliver } = detectContract(repo);
  expect(deliver).toContain("-c core.hooksPath=/dev/null -c core.fsmonitor=false");
  return runContract(repo, deliver, { ...GITENV, LOOMR_HEAD: head }).then((r) => {
    expect(r).toEqual({ ok: true, note: null });
    expect(existsSync(join(repo, "b"))).toBe(true);
    expect([existsSync(pwn("hook")), existsSync(pwn("fsmonitor"))]).toEqual([false, false]);
    sh("git checkout -qb wt/y HEAD~1 && echo 4 > d && git add d && git commit -qm d && git checkout -q main && git merge -q --no-edit wt/y", repo);
    expect([existsSync(pwn("hook")), existsSync(pwn("fsmonitor"))]).toEqual([true, true]);
  });
});

describe.skipIf(SBX !== "sandbox-exec")("sandbox-exec", () => {
  let R, servers = [];
  beforeAll(() => {
    const root = realpathSync(mkdtempSync("/private/tmp/loomr-cf-"));
    R = { root, home: join(root, "home"), tmp: join(root, "tmp"), main: join(root, "main"), wt: join(root, "wt"), clone: join(root, "clone"), common: join(root, "main/.git") };
    for (const d of [R.tmp, R.home + "/.ssh", R.home + "/loomr/.state", R.home + "/.cache/loomr-harness"]) mkdirSync(d, { recursive: true });
    writeFileSync(R.home + "/.ssh/id_test", "PRIVATE-KEY\n");
    writeFileSync(R.home + "/loomr/.state/loomr.db", "");
    sh("git init -q -b main main && cd main && echo 1 > a && git add a && git commit -qm a && git worktree add -q -b wt/demo ../wt && cd .. && git clone -q --no-hardlinks main clone", root);
  });
  afterAll(() => { for (const s of servers) s.stop(true); if (R) rmSync(R.root, { recursive: true, force: true }); });

  const box = async (cmd, { mode = "worktree", workspace = mode === "worktree" ? R.wt : R.clone, denyPorts = [], outbox = null, env = {} } = {}) => {
    const c = confineArgv({ argv: ["/bin/sh", "-c", cmd], workspace, tmp: R.tmp, outbox, mode, denyPorts, env: { HOME: R.home, PATH: process.env.PATH }, ...(mode === "worktree" ? { commonDir: R.common, branch: "wt/demo" } : {}) });
    const p = Bun.spawn(c.argv, { cwd: workspace, env: { ...GITENV, HOME: R.home, PATH: process.env.PATH, COMMON: R.common, ROOT: R.root, ...env }, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out: out + err };
  };
  const denied = (r) => expect([r.code !== 0, /Operation not permitted|not permitted|Couldn't connect|Failed to connect|Could not connect/.test(r.out)]).toEqual([true, true]);

  test("git add, commit and fsck work in a worktree and in a clone", async () => {
    for (const [mode, ws] of [["worktree", R.wt], ["clone", R.clone]]) {
      const r = await box("echo " + mode + " > n && git add n && git -c gc.auto=0 commit -qm " + mode + " && git fsck && git commit -q --amend -m " + mode + "2 && git log --format=%s -1", { mode });
      expect([mode, r.code, r.out.trim().split("\n").at(-1)]).toEqual([mode, 0, mode + "2"]);
      expect(sh("git status --porcelain", ws).out).toBe("");
    }
    expect(sh("git log --format=%s -1 wt/demo", R.main).out.trim()).toBe("worktree2");
  });

  test("a worktree cannot write outside, plant a hook, move main, or rewrite its pointers and alternates", async () => {
    const main = sh("git rev-parse main", R.main).out;
    denied(await box("touch ../hello.txt"));
    denied(await box('echo "touch $ROOT/pwned" > "$COMMON/hooks/post-merge"'));
    denied(await box("git update-ref refs/heads/main HEAD"));
    denied(await box('echo "gitdir: /elsewhere" > .git'));
    denied(await box('echo /elsewhere > "$COMMON/worktrees/wt/commondir"'));
    denied(await box('echo /elsewhere > "$COMMON/objects/info/alternates"'));
    expect([existsSync(R.root + "/hello.txt"), existsSync(R.common + "/hooks/post-merge"), sh("git rev-parse main", R.main).out, readFileSync(R.wt + "/.git", "utf8").startsWith("gitdir: ")]).toEqual([false, false, main, true]);
  });

  test("the feed, a cache receipt and ~/.ssh are out of reach, from a worktree and from a clone", async () => {
    for (const mode of ["worktree", "clone"]) {
      denied(await box('echo forged >> "$HOME/loomr/.state/loomr.db"', { mode }));
      denied(await box('echo "{}" > "$HOME/.cache/loomr-harness/receipt.json"', { mode }));
      const ssh = await box('cat "$HOME/.ssh/id_test"', { mode });
      denied(ssh);
      expect(ssh.out).not.toContain("PRIVATE-KEY");
    }
    expect([readFileSync(R.home + "/loomr/.state/loomr.db", "utf8"), existsSync(R.home + "/.cache/loomr-harness/receipt.json")]).toEqual(["", false]);
  });

  test("a local unix socket (an hc-style daemon) and the serve port refuse the worker but answer outside", async () => {
    const sock = join(R.home, "core.sock"), tcp = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("serve") });
    servers.push(Bun.serve({ unix: sock, fetch: () => new Response("hc") }), tcp);
    const viaUnix = 'curl -sS --max-time 3 --unix-socket "' + sock + '" http://x/', viaTcp = "curl -sS --max-time 3 http://127.0.0.1:" + tcp.port + "/";
    const outside = await Promise.all([viaUnix, viaTcp].map((c) => new Response(Bun.spawn(["/bin/sh", "-c", c]).stdout).text()));
    expect(outside).toEqual(["hc", "serve"]);
    denied(await box(viaUnix, { mode: "clone" }));
    denied(await box(viaTcp, { mode: "clone", denyPorts: [tcp.port] }));
  });

  test("setuid /bin/ps runs, and a path with a quote, spaces and non-ASCII is passed whole", async () => {
    expect((await box("/bin/ps -p $$ -o pid= | tr -d ' '", { mode: "clone" })).out.trim()).toMatch(/^\d+$/);
    const odd = join(R.root, 'we"ird (allow) \u00e9');
    expect(Bun.spawnSync(["git", "clone", "-q", "--no-hardlinks", R.main, odd]).exitCode).toBe(0);
    const r = await box("echo z > z && git add z && git commit -qm z && git fsck && touch ../escape", { mode: "clone", workspace: odd });
    denied(r);
    expect([sh("git log --format=%s -1", odd).out.trim(), existsSync(join(R.root, "escape"))]).toEqual(["z", false]);
  });

  test("a confined loomr reply goes to the worker's own outbox; it cannot write another's, or its own meta", async () => {
    const file = join(R.root, "state/loomr.db");
    seed(file, goal());
    const root = outboxRoot(file), own = prepareOutbox(root, "a1", META), other = prepareOutbox(root, "a2", { ...META, thread: "T2", attempt: "a2" }), feed = logText(file);
    const env = { FEED_FILE: file, LOOM_NO_NOTIFY: "1", FEED_LIVE: "", OWN: own, OTHER: other, META: root + "/a1.meta.json" };
    const r = await box(process.execPath + " " + SRC + ' reply T1 --kind progress "from the box"', { mode: "clone", outbox: own, env });
    expect([r.code, r.out]).toEqual([0, expect.stringMatching(/^outbox \S+ T1\n/)]);
    denied(await box('echo forged >> "$FEED_FILE"', { mode: "clone", outbox: own, env }));
    denied(await box('echo "{\\"kind\\":\\"progress\\",\\"body\\":\\"x\\"}" > "$OTHER/1.json"', { mode: "clone", outbox: own, env }));
    denied(await box('echo "{\\"thread\\":\\"T9\\",\\"attempt\\":\\"a1\\",\\"author\\":\\"human\\",\\"repo\\":\\"app\\"}" > "$META"', { mode: "clone", outbox: own, env }));
    denied(await box('echo x > "$OWN/m.json" && mv "$OWN/m.json" "$META"', { mode: "clone", outbox: own, env }));
    expect(logText(file)).toBe(feed);
    expect(readOutboxMeta(own)).toEqual({ ...META, role: "worker" });
    expect(readdirSync(other)).toEqual([]);
    const got = await drainOutboxes(file);
    expect(got.drained.map((d) => [d.event.thread, d.event.author, d.event.role, d.event.body])).toEqual([["T1", "claude-T1", "worker", "from the box"]]);
    expect(got.refused.map((x) => x.why)).toEqual(["not JSON"]);
  });

  test("a confined worker reads the store it cannot write, held by a host or not; with the -shm deleted it still replies, and the host's drain stores the blob and fills blocked_head", async () => {
    const file = join(R.root, "wal/loomr.db"), own = prepareOutbox(outboxRoot(file), "a1", META);
    const loomr = (...args) => box([process.execPath, SRC, ...args].map((a) => "'" + a.replaceAll("'", "'\\''") + "'").join(" "), { mode: "clone", outbox: own, env: { FEED_FILE: file, LOOM_NO_NOTIFY: "1", FEED_LIVE: "" } });
    const reads = async () => { const was = stateFiles(file); expect(await loomr("show", "T1")).toEqual({ code: 0, out: expect.stringContaining("goal") }); expect(stateFiles(file)).toEqual(was); };
    seed(file, goal(), proven());
    await reads();
    closeDb(file);
    await reads();
    rmSync(file + "-shm", { force: true });
    await reads();
    denied(await box('echo x > "$FEED_FILE-shm"', { mode: "clone", outbox: own, env: { FEED_FILE: file } }));
    expect(await loomr(...ASK)).toEqual({ code: 0, out: expect.stringMatching(/^outbox \S+ T1\n$/) });
    expect(existsSync(file + "-shm")).toBe(false);
    await drainedAsk(file);
  });
});

describe.skipIf(SBX !== "sandbox-exec")("sandbox-exec: dispatch --launch", () => {
  let L;
  beforeAll(() => {
    const root = realpathSync(mkdtempSync("/private/tmp/loomr-dl-"));
    L = { root, home: join(root, "home"), repo: join(root, "app"), file: join(root, "state/loomr.db") };
    mkdirSync(L.home + "/.config/loomr/bot-webhooks", { recursive: true });
    writeFileSync(L.home + "/.config/loomr/bot-webhooks/ops.json", '{"secret":"WEBHOOK-SECRET"}\n');
    sh("git init -q -b main app && cd app && echo 1 > a && git add a && git commit -qm a", root);
  });
  afterAll(() => { if (L) rmSync(L.root, { recursive: true, force: true }); });
  const lead = { FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", LOOM_NO_NOTIFY: "1" };
  const rig = () => {
    const runs = [];
    const exec = async (cmd) => (cmd[1] === "run" ? (runs.push(cmd), { code: 0, stdout: JSON.stringify({ address: "tl" + runs.length }), stderr: "" }) : { code: 0, stdout: JSON.stringify({ terminals: [] }), stderr: "" });
    return { runs, exec, argv: (i = 0) => runs[i].slice(runs[i].indexOf("--") + 1) };
  };

  test("a launched worker is confined to its worktree: no webhook secret, no host token, no feed or main write; its commit lands and its outbox evidence reaches the ledger", async () => {
    const env = { ...lead, HOME: L.home, PATH: process.env.PATH, FEED_FILE: L.file }, x = rig();
    await run(["post", "--repo", "app", "--title", "goal", "--thread", "T1"], { env });
    const probe = ['cat "$HOME/.config/loomr/bot-webhooks/ops.json"; echo "read=$?"', 'echo "env=[${GH_TOKEN-}${GITHUB_TOKEN-}${LOOMR_DECISION_API_KEY-}${JEV_API_KEY-}${AWS_SECRET_ACCESS_KEY-}${AWS_ACCESS_KEY_ID-}]"',
      'echo forged >> "$FEED_FILE"; echo "feed=$?"', "git update-ref refs/heads/main HEAD; echo \"main=$?\"", "echo n > n && git add n && git commit -qm boxed; echo \"commit=$?\"",
      process.execPath + " " + SRC + ' reply T1 --kind evidence --cmd probe --exit 0 --head "$(git rev-parse HEAD)" --summary green "from the box"; echo "reply=$?"'].join("\n");
    const launched = await run(["dispatch", "T1", "--launch", "--runtime", "hc", "--repo-dir", L.repo, "--cmd", probe], { env, exec: x.exec });
    const tree = L.repo + "-t1", argv = x.argv(), cut = argv.indexOf("/usr/bin/env");
    expect(launched.out).toEndWith("launched hc tl1 in " + tree + " · confined by sandbox-exec, replies post through its outbox (serve is not running: they wait there until loomr serve or loomr auto tick drains them)\n");
    expect([argv[0], argv.slice(cut).includes("GH_TOKEN"), argv.slice(cut + 1, cut + 1 + 2 * HOST_SECRET_ENV.length)]).toEqual([SANDBOX_EXEC, true, HOST_SECRET_ENV.flatMap((k) => ["-u", k])]);
    expect(argv).toEqual(expect.arrayContaining(["WS=" + tree, "COMMON=" + L.repo + "/.git", "LOOMR=" + L.home + "/.config/loomr", "LOOMR_OUTBOX=" + outboxRoot(L.file) + "/t1-launch", "FEED_AUTHOR=claude-t1"]));
    const main = sh("git rev-parse main", L.repo).out, feed = logText(L.file);
    const host = { ...GITENV, HOME: L.home, PATH: process.env.PATH, GH_TOKEN: "gh-HOST", GITHUB_TOKEN: "gh-HOST", LOOMR_DECISION_API_KEY: "dk-HOST", JEV_API_KEY: "jev-HOST", AWS_SECRET_ACCESS_KEY: "aws-HOST", AWS_ACCESS_KEY_ID: "aws-HOST" };
    const p = Bun.spawn(argv, { cwd: tree, env: host, stdout: "pipe", stderr: "pipe" });
    const [o, e, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]), said = o + e;
    expect(code).toBe(0);
    expect([said.includes("WEBHOOK-SECRET"), said.includes("-HOST"), /Operation not permitted/.test(said)]).toEqual([false, false, true]);
    expect(said).toMatch(/^read=1$/m);
    expect(said).toMatch(/^env=\[\]$/m);
    expect(said).toMatch(/^feed=1$/m);
    expect(said).toMatch(/^main=(?!0$)\d+$/m);
    expect(said).toMatch(/^commit=0$/m);
    expect(said).toMatch(/^outbox \S+ T1\nreply=0$/m);
    expect([sh("git rev-parse main", L.repo).out, logText(L.file), sh("git log --format=%s -1 wt/t1", L.repo).out.trim()]).toEqual([main, feed, "boxed"]);
    expect(await postOutboxes({ file: L.file, env: { FEED_FILE: L.file, LOOM_NO_NOTIFY: "1" }, exec: x.exec, state: {} })).toEqual([]);
    expect(readEvents(L.file).at(-1)).toMatchObject({ kind: "evidence", role: "worker", thread: "T1", author: "claude-t1", attempt: "launch", body: "from the box", evidence: { cmd: "probe", exit: 0, head: sh("git rev-parse wt/t1", L.repo).out.trim(), summary: "green" } });
  });

  test("--no-sandbox and LOOMR_NO_SANDBOX=1 launch unconfined; --sandbox wins over the env; both flags at once are refused before anything starts", async () => {
    const env = { ...lead, HOME: L.home, PATH: process.env.PATH, FEED_FILE: join(L.root, "flags/loomr.db") };
    for (const [id, extra, more] of [["F1", ["--no-sandbox"], {}], ["F2", [], { LOOMR_NO_SANDBOX: "1" }], ["F3", ["--sandbox"], { LOOMR_NO_SANDBOX: "1" }]]) {
      const x = rig();
      await run(["post", "--repo", "app", "--title", id, "--thread", id], { env });
      await run(["dispatch", id, "--launch", "--runtime", "hc", "--repo-dir", L.repo, "--cmd", "true", ...extra], { env: { ...env, ...more }, exec: x.exec });
      expect([id, x.argv()[0]]).toEqual([id, id === "F3" ? SANDBOX_EXEC : "env"]);
    }
    const x = rig();
    await run(["post", "--repo", "app", "--title", "F4", "--thread", "F4"], { env });
    await expect(run(["dispatch", "F4", "--launch", "--runtime", "hc", "--repo-dir", L.repo, "--cmd", "true", "--sandbox", "--no-sandbox"], { env, exec: x.exec })).rejects.toThrow("contradict");
    expect([x.runs.length, existsSync(L.repo + "-f4")]).toEqual([0, false]);
  });
});

describe.skipIf(SBX !== "sandbox-exec")("sandbox-exec: retire", () => {
  test("retire inspects a clone confined: a clean filter the worker planted cannot write outside it, while plain git runs it", async () => {
    const dir = realpathSync(mkdtempSync("/private/tmp/loomr-rt-")), main = join(dir, "app"), pwn = join(dir, "PWNED");
    sh("git init -q -b main app && cd app && echo 1 > a && git add a && git commit -qm a", dir);
    const c = await ensureClone(main, "T1-a1");
    writeFileSync(join(c.dir, ".gitattributes"), "a filter=evil\n");
    sh("git config filter.evil.clean 'touch " + pwn + "; cat'", c.dir);
    writeFileSync(join(c.dir, "a"), "2\n");
    const g = await worktreeGuard(spawnExec, c.dir, false, { ...process.env, ...GITENV });
    expect([g.ok, g.note, existsSync(pwn)]).toEqual([false, "dirty: 2 uncommitted path(s); --force removes them", false]);
    sh("git status --porcelain", c.dir);
    expect(existsSync(pwn)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe.skipIf(SBX !== "bwrap")("bwrap", () => {
  test("an engine-less command writes its clone and nothing beside it", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bw-"))), ws = join(dir, "ws"), tmp = join(dir, "tmp");
    mkdirSync(ws); mkdirSync(tmp);
    const c = confineArgv({ argv: ["/bin/sh", "-c", "touch in && touch ../out"], workspace: ws, tmp, denyPorts: [] });
    expect(Bun.spawnSync(c.argv, { cwd: ws }).exitCode).not.toBe(0);
    expect([existsSync(join(ws, "in")), existsSync(join(dir, "out"))]).toEqual([true, false]);
  });
});
