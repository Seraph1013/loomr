// The AGY log fallback (mods/loomr/agylog.js) and how the web bridge uses it: flockbook-modfeed answers path:null, the log
// is looked up, its cache patched, and it is asked exactly once more.
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agyLogPath, agyLost, conversationOf, openConversations, patchCache, recoverAgyLog } from "../mods/loomr/agylog.js";
import { modfeedCache, readOrchFeed } from "../cli/orch-bridge.js";
import { spawnExec } from "../cli/runtime.js";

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
function box({ argv = ["agy"], logs = [MAIN], open = [MAIN], trusts = true, hc = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "agylog-")), calls = [], env = { HOME: home, FLOCKBOOK_MODFEED: MODFEED };
  for (const u of logs) { mkdirSync(dirname(agyLogPath(home, u)), { recursive: true }); writeFileSync(agyLogPath(home, u), "{}\n"); }
  const info = { address: "t1", argv: ["/bin/zsh", "-l"], pid: 70, created_ms: 9, cwd: "/w", foreground: { argv, pid: 42, cwd: "/w" } };
  const exec = async (cmd) => {
    calls.push(cmd);
    const say = (stdout, code = 0) => ({ code, stdout, stderr: "" });
    if (cmd[0] === "ls") return spawnExec(cmd);
    if (cmd[0] === "lsof") return say(["p42", ...brains, ...open.map((u) => `n${home}/.gemini/antigravity-cli/conversations/${u}.db`)].join("\n"), 1);
    if (cmd[0] === "hc" && cmd[1] === "get") return hc ? say(JSON.stringify(info)) : say("", 1);
    if (cmd[0] === "hc") return say(JSON.stringify({ terminals: [{ address: "t1", agent: "antigravity", state: "live", status: "working" }] }));
    if (cmd[0] !== MODFEED) throw new Error("ENOENT " + cmd[0]);
    const at = cmd.indexOf("--cache"), path = trusts && at > 0 ? JSON.parse(readFileSync(cmd[at + 1], "utf8")).entries.t1?.path : null;
    return say(path ? jsonl({ type: "log", agent: "agy", path }, { type: "row", id: "u1", k: "user", text: "hello" }, { type: "end", ok: true }) : LOST);
  };
  const feeds = () => calls.filter((c) => c[0] === MODFEED);
  return { home, env, calls, exec, feeds, ran: (name) => calls.filter((c) => c[0] === name).length };
}

test("readOrchFeed: path:null is looked up, the cache patched, and modfeed asked once more", async () => {
  const b = box({ argv: ["agy", "--conversation=" + MAIN] });
  const r = await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec, pictures: true });
  expect(r).toMatchObject({ ok: true, status: "working", total: 1, log: agyLogPath(b.home, MAIN) });
  expect(r.rows.map((x) => x.text)).toEqual(["hello"]);
  const cache = modfeedCache(b.env), home = ["--home", b.home + "/.config/herdr-app"];
  expect(b.feeds()).toEqual([[MODFEED, "feed", "--terminal", "t1", "--pictures", ...home], [MODFEED, "feed", "--terminal", "t1", "--pictures", "--cache", cache, ...home]]);
  expect(b.ran("lsof")).toBe(0); // the command line already names it
  expect(JSON.parse(readFileSync(cache, "utf8")).entries.t1).toMatchObject({ kind: "agy", pids: [42, 70], process: "42@9", path: agyLogPath(b.home, MAIN) });
  expect(statSync(cache).mode & 0o777).toBe(0o600);
  expect(readdirSync(dirname(cache))).toEqual(["cache.json"]); // no temp file left
});

test("readOrchFeed: without --conversation the open database decides; of several, the log written last", async () => {
  const one = box({ logs: [SUB1, MAIN, SUB2] });
  expect((await readOrchFeed({ terminal: "t1", env: one.env, exec: one.exec })).log).toBe(agyLogPath(one.home, MAIN));
  const two = box({ logs: [MAIN, OTHER], open: [OTHER, MAIN, SUB1] }); // SUB1 has no log
  utimesSync(agyLogPath(two.home, OTHER), 1000, 1000);
  expect((await readOrchFeed({ terminal: "t1", env: two.env, exec: two.exec })).log).toBe(agyLogPath(two.home, MAIN));
  // a named conversation without a log falls through to the open one
  const gone = box({ argv: ["agy", "--conversation", OTHER] });
  expect((await readOrchFeed({ terminal: "t1", env: gone.env, exec: gone.exec })).log).toBe(agyLogPath(gone.home, MAIN));
});

test("readOrchFeed: what cannot be resolved stays the first empty answer, without a loop", async () => {
  const empty = { ok: true, terminal: "t1", status: "working", rows: [], total: 0, log: null };
  for (const [opts, runs] of [[{ open: [] }, 1], [{ logs: [] }, 1], [{ hc: false }, 1], [{ trusts: false }, 2]]) {
    const b = box(opts);
    expect(await readOrchFeed({ terminal: "t1", env: b.env, exec: b.exec })).toEqual(empty);
    expect(b.feeds()).toHaveLength(runs);
    expect(existsSync(modfeedCache(b.env))).toBe(runs === 2);
  }
  // the cache cannot be written: its folder's name is a file
  const ro = box();
  mkdirSync(ro.home + "/.config/herdr-app", { recursive: true });
  writeFileSync(ro.home + "/.config/herdr-app/flockbook", "");
  expect(await readOrchFeed({ terminal: "t1", env: ro.env, exec: ro.exec })).toEqual(empty);
  expect(ro.feeds()).toHaveLength(1);
  // a lookup that hangs ends with the timeout
  const hung = box(), slow = (cmd) => (cmd[0] === "lsof" ? new Promise(() => {}) : hung.exec(cmd));
  expect(await readOrchFeed({ terminal: "t1", env: hung.env, exec: slow, timeoutMs: 200 })).toEqual(empty);
});

test("recoverAgyLog: a cache written meanwhile is read again once; another machine's terminal is left alone", async () => {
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
