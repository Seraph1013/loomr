// The AGY log fallback (mods/loomr/agylog.js) and how the web bridge uses it: flockbook-modfeed answers path:null, the log
// is looked up, named in a cache made for that, and it is asked exactly once more.
import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agyLogPath, agyLost, conversationOf, openBrains, openConversations, patchCache, presentConversations, recoverAgyLog } from "../mods/loomr/agylog.js";
import { readOrchFeed } from "../cli/orch-bridge.js";
import { spawnExec } from "../cli/runtime.js";
import { IS_WIN } from "../cli/platform.js";

const MODFEED = "/fake/flockbook-modfeed";
const id = (n) => String(n).repeat(8) + "-1111-4111-8111-" + String(n).repeat(12);
const [MAIN, SUB1, SUB2, OTHER] = [1, 2, 3, 4].map(id);
const jsonl = (...xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
const LOST = jsonl({ type: "header", cmd: "feed", protocol: 1 }, { type: "log", agent: "agy", path: null }, { type: "splice", at: 0, count: 0 }, { type: "end", ok: true });
const G = "/Users/me/.gemini/antigravity-cli";
const brains = [SUB1, SUB2, MAIN].flatMap((u) => [`n${G}/brain/${u}`, `n${G}/brain/${u}/.system_generated`, `n${G}/brain/${u}/scratch`]);

test("conversationOf: --conversation=<uuid> and --conversation <uuid>; nothing else", () => {
  expect(conversationOf(["agy", "--conversation=" + MAIN])).toBe(MAIN);
  expect(conversationOf(["agy", "--model", "x", "--conversation", MAIN])).toBe(MAIN);
  for (const argv of [["agy"], ["agy", "--conversation"], ["agy", "--conversation=../../etc"], ["agy", "--conversation=" + MAIN + "/.."], ["agy", "see " + MAIN], null, undefined, "agy"]) expect(conversationOf(argv)).toBeNull();
});

test("openConversations: the open database names the conversation, whatever brain/<sub-uuid> folders are open", () => {
  const lsof = ["p4242", "fcwd", "n/w/app", `n${G}/conversation_summaries.db`, `n${G}/conversation_summaries.db-wal`, ...brains,
    `n${G}/conversations/${MAIN}.db-shm`, `n${G}/conversations/${MAIN}.db`, `n${G}/conversations/${MAIN}.db-wal`, `n${G}/conversations/${OTHER}.db-shm`, `n${G}/conversations`].join("\n");
  expect(openConversations(lsof)).toEqual([MAIN]);
  expect(openConversations(`n${G}/conversations/${OTHER}.db-wal\nn${G}/conversations/${OTHER}.db-shm\n`)).toEqual([OTHER]);
  expect(openConversations(`n${G}/conversations/${MAIN}.db\nn${G}/conversations/${OTHER}.db\n`)).toEqual([MAIN, OTHER]);
  expect(openConversations(brains.join("\n"))).toEqual([]);
  expect(openConversations(null)).toEqual([]);
});

test("presentConversations: the presence lock names the conversation, each once; nothing else does", () => {
  const lsof = ["p4242", "fcwd", "n/w/app", ...brains, `n${G}/conversations/${OTHER}.db`, `n${G}/presence`, `n${G}/presence/${MAIN}.lock`, `n${G}/presence/${MAIN.toUpperCase()}.lock`].join("\n");
  expect(presentConversations(lsof)).toEqual([MAIN]);
  expect(presentConversations(`n${G}/presence/${MAIN}.lock\nn${G}/presence/${OTHER}.lock\n`)).toEqual([MAIN, OTHER]);
  for (const none of [null, brains.join("\n"), `n${G}/presence/${MAIN}.lock.tmp`, `n${G}/presence/x.lock`, `n/w/presence/${MAIN}.lock`]) expect(presentConversations(none)).toEqual([]);
});

test("openBrains: every open brain folder, once, whatever is open inside it", () => {
  expect(openBrains(brains.join("\n"))).toEqual([SUB1, SUB2, MAIN]);
  for (const none of [null, `n${G}/brain`, `n${G}/presence/${MAIN}.lock`, `n${G}/brain/${MAIN}x`]) expect(openBrains(none)).toEqual([]);
});

test("agyLost: only an AGY log line without a path", () => {
  expect(agyLost([{ type: "log", agent: "agy", path: null }])).toBe(true);
  expect(agyLost([{ type: "log", agent: "agy", path: "/x" }, { type: "row" }])).toBe(false);
  expect(agyLost([{ type: "log", agent: "claude", path: null }])).toBe(false);
});

test("patchCache: sets path and checked, keeps what the helper wrote, and makes an entry of another process anew", () => {
  const info = { pid: 70, created_ms: 1797255023933, cwd: "/w", foreground: { pid: 42, cwd: "/w/app", argv: ["agy"] } }, now = 1797256277680;
  const own = { kind: "agy", cwd: "/kept", pids: [42, 70], process: "42@1797255023933", checked: 5, extra: 1 };
  const t9 = { kind: "claude", cwd: "/z", pids: [1], process: "1@1", path: "/z.jsonl", checked: 2 }, feeds = { t9: { start: 3, hashes: ["a"] } };
  expect(JSON.parse(patchCache(JSON.stringify({ entries: { t1: own, t9 }, feeds }), "t1", info, "/log", now))).toEqual({ entries: { t1: { ...own, path: "/log", checked: 1797256277.68 }, t9 }, feeds });
  const made = { kind: "agy", cwd: "/w/app", pids: [42, 70], process: "42@1797255023933", path: "/log", checked: 1797256277.68 };
  expect(JSON.parse(patchCache(JSON.stringify({ entries: { t1: { ...own, process: "41@1" } }, feeds }), "t1", info, "/log", now))).toEqual({ entries: { t1: made }, feeds });
  for (const none of [null, "", "{torn", "[]"]) expect(JSON.parse(patchCache(none, "t1", info, "/log", now))).toEqual({ entries: { t1: made }, feeds: {} });
  // an agent that is the terminal's own process: one pid
  expect(JSON.parse(patchCache(null, "t1", { ...info, pid: 42 }, "/log", now)).entries.t1.pids).toEqual([42]);
});

// A home with logs, and an exec whose modfeed finds t1's log only through a cache entry, as the real one does. `ls` is real.
function box({ argv = ["agy"], logs = [MAIN], open = [MAIN], locks = [], trusts = true, hc = true, first = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), "agylog-")), calls = [], caches = [], env = { HOME: home, FLOCKBOOK_MODFEED: MODFEED };
  for (const u of logs) { mkdirSync(dirname(agyLogPath(home, u)), { recursive: true }); writeFileSync(agyLogPath(home, u), first[u] ? jsonl({ step_index: 0, source: first[u], type: "X", content: 'a "source":"USER_EXPLICIT" quoted' }) : "{}\n"); }
  const info = { address: "t1", argv: ["/bin/zsh", "-l"], pid: 70, created_ms: 9, cwd: "/w", foreground: { argv, pid: 42, cwd: "/w" } };
  const exec = async (cmd) => {
    calls.push(cmd);
    const say = (stdout, code = 0) => ({ code, stdout, stderr: "" });
    if (cmd[0] === "ls" || cmd[0] === "head") return spawnExec(cmd);
    if (cmd[0] === "lsof") return say(["p42", ...brains, ...open.map((u) => `n${home}/.gemini/antigravity-cli/conversations/${u}.db`), ...locks.map((u) => `n${home}/.gemini/antigravity-cli/presence/${u}.lock`)].join("\n"), 1);
    if (cmd[0] === "hc" && cmd[1] === "get") return hc ? say(JSON.stringify(info)) : say("", 1);
    if (cmd[0] === "hc") return say(JSON.stringify({ terminals: [{ address: "t1", agent: "antigravity", state: "live", status: "working" }] }));
    if (cmd[0] !== MODFEED) throw new Error("ENOENT " + cmd[0]);
    const at = cmd.indexOf("--cache"), cache = at > 0 ? JSON.parse(readFileSync(cmd[at + 1], "utf8")) : null, path = trusts ? cache?.entries.t1?.path : null;
    if (cache) caches.push({ path: cmd[at + 1], mode: statSync(cmd[at + 1]).mode & 0o777, entry: cache.entries.t1 });
    return say(path ? jsonl({ type: "log", agent: "agy", path }, { type: "row", id: "u1", k: "user", text: "hello" }, { type: "end", ok: true }) : LOST);
  };
  const feeds = () => calls.filter((c) => c[0] === MODFEED);
  return { home, env, calls, caches, exec, feeds, ran: (name) => calls.filter((c) => c[0] === name).length };
}

test.skipIf(IS_WIN)("readOrchFeed: path:null is looked up, and modfeed asked once more with a cache that names it, gone after", async () => {
  const b = box({ argv: ["agy", "--conversation=" + MAIN], open: [] });
  const r = await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec, pictures: true });
  expect(r).toMatchObject({ ok: true, status: "working", total: 1, log: agyLogPath(b.home, MAIN) });
  expect(r.rows.map((x) => x.text)).toEqual(["hello"]);
  const [cache] = b.caches, home = ["--home", b.home + "/.config/herdr-app"];
  expect(b.feeds()).toEqual([[MODFEED, "feed", "--terminal", "t1", "--pictures", ...home], [MODFEED, "feed", "--terminal", "t1", "--pictures", "--cache", cache.path, ...home]]);
  expect(b.ran("lsof")).toBe(1);
  expect(cache.entry).toMatchObject({ kind: "agy", pids: [42, 70], process: "42@9", path: agyLogPath(b.home, MAIN) });
  expect(cache.mode).toBe(0o600);
  expect(existsSync(dirname(cache.path))).toBe(false);
  expect(existsSync(b.home + "/.config/herdr-app")).toBe(false); // Herdr's own cache.json is not written: its helpers do that all the time
});

test.skipIf(IS_WIN)("readOrchFeed: without --conversation the open database decides; of several, the log written last", async () => {
  const one = box({ logs: [SUB1, MAIN, SUB2] });
  expect((await readOrchFeed({ terminal: "t1", env: one.env, exec: one.exec })).log).toBe(agyLogPath(one.home, MAIN));
  const two = box({ logs: [MAIN, OTHER], open: [OTHER, MAIN, SUB1] }); // SUB1 has no log
  utimesSync(agyLogPath(two.home, OTHER), 1000, 1000);
  expect((await readOrchFeed({ terminal: "t1", env: two.env, exec: two.exec })).log).toBe(agyLogPath(two.home, MAIN));
  // a named conversation without a log falls through to the open one
  const gone = box({ argv: ["agy", "--conversation", OTHER] });
  expect((await readOrchFeed({ terminal: "t1", env: gone.env, exec: gone.exec })).log).toBe(agyLogPath(gone.home, MAIN));
});

test.skipIf(IS_WIN)("readOrchFeed: an idle AGY, its database closed and three brain folders open, is found by its presence lock", async () => {
  const b = box({ logs: [SUB1, MAIN, SUB2], open: [], locks: [MAIN] });
  utimesSync(agyLogPath(b.home, MAIN), 1000, 1000); // the subagents wrote last
  const r = await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec });
  expect(r).toMatchObject({ ok: true, total: 1, log: agyLogPath(b.home, MAIN) });
  expect(r.rows.map((x) => x.text)).toEqual(["hello"]);
  expect(b.feeds()).toHaveLength(2);
});

test.skipIf(IS_WIN)("readOrchFeed: presence lock, then open database, then --conversation; of several locks, the log written last", async () => {
  const stale = ["agy", "--conversation=" + OTHER], logs = [MAIN, SUB1, OTHER];
  for (const [opts, want] of [
    [{ argv: stale, open: [], locks: [MAIN] }, MAIN],           // switched conversations in place
    [{ argv: stale, open: [SUB1], locks: [MAIN] }, MAIN],
    [{ argv: stale, open: [SUB1] }, SUB1],
    [{ argv: stale, open: [] }, OTHER],
    [{ argv: stale, open: [SUB1], locks: [SUB2] }, SUB1],       // the locked one has no log yet
    [{ open: [], locks: [OTHER, MAIN] }, MAIN],
  ]) {
    const b = box({ logs, ...opts });
    utimesSync(agyLogPath(b.home, MAIN), 2000, 2000);
    utimesSync(agyLogPath(b.home, OTHER), 1000, 1000);
    expect((await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec })).log).toBe(agyLogPath(b.home, want));
  }
});

test.skipIf(IS_WIN)("readOrchFeed: no lock, no database, no --conversation: the open folder of a person's conversation, never a subagent's", async () => {
  const first = { [SUB1]: "SYSTEM", [SUB2]: "SYSTEM_SDK", [MAIN]: "USER_EXPLICIT" };
  const b = box({ logs: [MAIN, SUB1, SUB2], open: [], first });
  utimesSync(agyLogPath(b.home, MAIN), 1000, 1000); // the subagents wrote last
  expect((await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec })).log).toBe(agyLogPath(b.home, MAIN));
  const subs = box({ logs: [SUB1, SUB2], open: [], first });
  expect((await readOrchFeed({ terminal: "t1", env: subs.env, exec: subs.exec })).log).toBeNull();
  expect(subs.feeds()).toHaveLength(1);
});

// An app started from Finder: PATH names neither hc (~/.local/bin) nor, on macOS, lsof (/usr/sbin).
const lsofThere = ["/usr/sbin/lsof", "/usr/bin/lsof"].some((p) => existsSync(p));
test.skipIf(!lsofThere)("recoverAgyLog: with PATH=/usr/bin:/bin, hc and lsof are run from where they are installed", async () => {
  const home = mkdtempSync(join(tmpdir(), "agylog-path-")), g = home + "/.gemini/antigravity-cli", ran = [];
  for (const u of [SUB1, MAIN, SUB2]) { mkdirSync(dirname(agyLogPath(home, u)), { recursive: true }); writeFileSync(agyLogPath(home, u), "{}\n"); }
  mkdirSync(g + "/presence");
  writeFileSync(`${g}/presence/${MAIN}.lock`, "");
  const fds = [...[SUB1, MAIN, SUB2].map((u) => `${g}/brain/${u}`), `${g}/presence/${MAIN}.lock`].map((p) => openSync(p, "r"));
  const child = spawn("/bin/sleep", ["60"], { stdio: ["ignore", "ignore", "ignore", ...fds] });
  fds.forEach((fd) => closeSync(fd));
  mkdirSync(home + "/.local/bin", { recursive: true });
  writeFileSync(home + "/.local/bin/hc", `#!/bin/sh\necho '${JSON.stringify({ address: "t1", pid: child.pid, created_ms: 9, cwd: "/w", foreground: { argv: ["agy"], pid: child.pid, cwd: "/w" } })}'\n`, { mode: 0o755 });
  const env = { HOME: home, PATH: "/usr/bin:/bin" };
  const exec = async (cmd) => {
    const bin = cmd[0].includes("/") ? cmd[0] : Bun.which(cmd[0], { PATH: env.PATH });
    if (!bin) throw new Error("ENOENT " + cmd[0]);
    ran.push(bin);
    const p = Bun.spawn([bin, ...cmd.slice(1)], { env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    return { stdout: await new Response(p.stdout).text(), code: await p.exited };
  };
  try {
    expect(Bun.which("hc", { PATH: env.PATH })).toBeNull();
    let cache = null;
    expect(await recoverAgyLog({ terminal: "t1", home, exec, read: () => cache, write: (text) => { cache = text; } })).toBe(true);
    expect(JSON.parse(cache).entries.t1.path).toBe(agyLogPath(home, MAIN));
    expect(ran[0]).toBe(home + "/.local/bin/hc");
  } finally { child.kill(); }
});

test("readOrchFeed: what cannot be resolved stays the first empty answer, without a loop", async () => {
  const empty = { ok: true, terminal: "t1", status: "working", rows: [], total: 0, log: null };
  for (const [opts, runs] of [[{ open: [] }, 1], [{ logs: [] }, 1], [{ hc: false }, 1], [{ trusts: false }, 2]]) {
    const b = box(opts);
    expect(await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec })).toEqual(empty);
    expect(b.feeds()).toHaveLength(IS_WIN && opts.trusts === false ? 1 : runs); // Windows skips AGY log recovery
    for (const c of b.caches) expect(existsSync(c.path)).toBe(false);
  }
  // a lookup that hangs ends with the timeout
  const hung = box(), slow = (cmd) => (cmd[0] === "lsof" ? new Promise(() => {}) : hung.exec(cmd));
  expect(await readOrchFeed({ terminal: "t1", env: hung.env, exec: slow, timeoutMs: 200 })).toEqual(empty);
});

test.skipIf(IS_WIN)("recoverAgyLog: a cache written meanwhile is read again once; another machine's terminal is left alone", async () => {
  const b = box(), texts = ['{"entries":{}}', '{"entries":{"t9":{"kind":"pi"}}}'], wrote = [];
  const opts = { terminal: "t1", home: b.home, exec: b.exec, read: () => texts[Math.min(wrote.length, 1)], write: (text, was) => { wrote.push([text, was]); if (wrote.length === 1) throw new Error("stale"); } };
  expect(await recoverAgyLog(opts)).toBe(true);
  expect(wrote.map((w) => w[1])).toEqual(texts);
  expect(Object.keys(JSON.parse(wrote[1][0]).entries)).toEqual(["t9", "t1"]);
  let tries = 0;
  expect(await recoverAgyLog({ ...opts, write: () => { tries++; throw new Error("stale"); } })).toBe(false);
  expect(tries).toBe(2);
  const n = b.calls.length;
  expect(await recoverAgyLog({ ...opts, terminal: "box/t1" })).toBe(false);
  expect(b.calls).toHaveLength(n);
});
