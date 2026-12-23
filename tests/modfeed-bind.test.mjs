import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bindSession, processLevels, stateDirs } from "../cli/modfeed/bind.js";
import { processTable } from "../cli/win32.js";

const ROOT = mkdtempSync(join(tmpdir(), "loomr-bind-")), WIN32 = JSON.stringify(join(import.meta.dir, "..", "cli", "win32.js"));
const HOLD = join(ROOT, "pi-coding-agent-hold.mjs"), live = new Set();
writeFileSync(HOLD, `import { openSync } from "node:fs";
import { lockFile } from ${WIN32};
const held = new Map();
let text = "";
process.stdin.setEncoding("utf8").on("data", (part) => {
  text += part;
  for (let at; (at = text.indexOf("\\n")) >= 0; text = text.slice(at + 1)) {
    const [what, path] = JSON.parse(text.slice(0, at));
    let said = "ok";
    if (what === "lock") { const free = lockFile(path, 0); if (free) held.set(path, free); else said = "busy"; }
    if (what === "open") openSync(path, "r");
    if (what === "free") { held.get(path)?.(); held.delete(path); }
    if (what === "child") { const p = Bun.spawn([process.execPath, import.meta.path], { stdin: "pipe", stdout: "ignore" }); held.set("child", p); p.stdin.write(JSON.stringify(["lock", path]) + "\\n"); p.stdin.flush(); }
    console.log(said);
  }
});
const parent = process.ppid;
setInterval(() => { try { process.kill(parent, 0); } catch { process.exit(); } }, 500);
console.log("up");
`);
afterAll(() => { for (const a of live) a.proc.kill(); try { rmSync(ROOT, { recursive: true, force: true }); } catch {} });

async function agent() {
  const proc = Bun.spawn([process.execPath, HOLD], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }), out = proc.stdout.getReader(), stdin = proc.stdin;
  const word = async () => new TextDecoder().decode((await out.read()).value).trim();
  await word();
  const a = { proc, stdin, pid: proc.pid, last: null, cache: {}, screen: "", argv: [], turn: 0, tell: async (...what) => { stdin.write(JSON.stringify(what) + "\n"); stdin.flush(); return word(); }, stop: async () => { proc.kill(); await proc.exited; live.delete(a); } };
  live.add(a);
  return a;
}

let home, n = 0;
beforeEach(() => { home = join(ROOT, "h" + ++n); for (const d of [".claude/sessions", ".codex/thread-writer-locks", ".gemini/antigravity-cli/presence", ".gemini/antigravity-cli/conversations", ".pi/agent/sessions", ".pi/agent/loomr-sessions", ".factory/logs"]) mkdirSync(join(home, d), { recursive: true }); });
const CWD = "E:\\work\\same";
let ids = 0;
const uuid = (at = Date.now()) => { const t = at.toString(16).padStart(12, "0"); return t.slice(0, 8) + "-" + t.slice(8) + "-7000-8000-" + String(++ids).padStart(12, "0"); };
const put = (path, ...records) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, records.map((r) => JSON.stringify(r) + "\n").join("")); return path; };

async function where(kind, a, over = {}) {
  const found = await bindSession({ kind, info: { pid: a.pid, turn: a.turn }, argv: a.argv, cwd: CWD, dirs: stateDirs(over.home ?? home, {}, over.extra ?? []), last: a.last, cache: a.cache, screen: async () => a.screen });
  a.last = found.state === "bound" ? found : a.last;
  return found;
}

const agyLog = (id) => join(home, ".gemini/antigravity-cli/brain", id, ".system_generated/logs/transcript_full.jsonl");
const agyLock = (id) => join(home, ".gemini/antigravity-cli/presence", id + ".lock");
const piStart = (a) => Number(processTable().get(a.pid).start / 10000n) - 11644473600000;
const piFile = (at, id) => join(home, ".pi/agent/sessions/--E--work-same--", new Date(at).toISOString().replace(/[:.]/g, "-") + "_" + id + ".jsonl");
const piSession = (at, id, text) => put(piFile(at, id), { type: "session", id, cwd: CWD }, { type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const droidLine = (pid, id, mode = "terminal-ui", at = Date.now()) => appendFileSync(join(home, ".factory/logs/droid-log-single.log"), `[${new Date(at).toISOString()}] INFO: [App] x | Context: {"tags":{"clientMode":"tui","droidMode":"${mode}","sessionId":"${id}"},"process.pid":${pid}}\n`);

const ENGINES = {
  claude: async (a, id = uuid()) => {
    writeFileSync(join(home, ".claude/sessions", a.pid + ".json"), JSON.stringify({ pid: a.pid, sessionId: id, cwd: CWD, procStart: String(processTable().get(a.pid).start) }));
    return put(join(home, ".claude/projects/E--work-same", id + ".jsonl"), { type: "user", cwd: CWD });
  },
  codex: async (a, id = uuid()) => {
    if (a.codex) await a.tell("free", a.codex);
    a.codex = join(home, ".codex/thread-writer-locks", id + ".lock");
    expect(await a.tell("lock", a.codex)).toBe("ok");
    const d = new Date();
    return put(join(home, ".codex/sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"), "rollout-x-" + id + ".jsonl"), { type: "session_meta", payload: { id, cwd: CWD, source: "cli" } });
  },
  agy: async (a, id = uuid()) => {
    if (a.agy) await a.tell("free", a.agy);
    a.agy = agyLock(id);
    expect(await a.tell("lock", a.agy)).toBe("ok");
    return put(agyLog(id), { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT" });
  },
  pi: async (a, id = uuid()) => {
    const file = piSession(Date.now(), id, "hello");
    writeFileSync(join(home, ".pi/agent/loomr-sessions", a.pid + ".json"), JSON.stringify({ pid: a.pid, file, at: Date.now() }));
    return file;
  },
  droid: async (a, id = uuid()) => {
    droidLine(a.pid, id);
    return put(join(home, ".factory/sessions/-E-work-same", id + ".jsonl"), { type: "session_start", id, cwd: CWD });
  },
};
const orders = (list) => (list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.toSpliced(i, 1)).map((rest) => [x, ...rest])));

for (const [kind, begin] of Object.entries(ENGINES)) describe.skipIf(process.platform !== "win32")(kind, () => {
  for (const count of [2, 3]) test(count + " in one folder: each terminal shows only its own conversation, in every order of first messages", async () => {
    const agents = await Promise.all(Array.from({ length: count }, agent));
    for (const order of orders(agents.map((_, i) => i))) {
      for (const a of agents) { a.last = null; a.cache = {}; if (a[kind]) { await a.tell("free", a[kind]); a[kind] = null; } }
      const base = home; home = join(base, "o" + order.join(""));
      for (const d of [".claude/sessions", ".codex/thread-writer-locks", ".gemini/antigravity-cli/presence", ".pi/agent/loomr-sessions", ".pi/agent/sessions", ".factory/logs"]) mkdirSync(join(home, d), { recursive: true });
      if (kind === "pi") for (const a of agents) writeFileSync(join(home, ".pi/agent/loomr-sessions", a.pid + ".json"), JSON.stringify({ pid: a.pid, file: join(home, "not-written-yet.jsonl"), at: Date.now() }));
      const own = new Map();
      for (const i of order) {
        own.set(i, await begin(agents[i]));
        for (let j = 0; j < count; j++) {
          const found = await where(kind, agents[j]);
          expect({ j, order, path: found.path, why: found.why, agentExit: agents[j].proc.exitCode }).toEqual({ j, order, path: own.get(j) ?? null, why: undefined, agentExit: null });
        }
      }
      home = base;
    }
    await Promise.all(agents.map((a) => a.stop()));
  }, 30000);

  test("a new conversation, a restart and a resume move only their own terminal", async () => {
    const [a, b] = await Promise.all([agent(), agent()]), id = uuid();
    await begin(a, id);
    const second = await begin(b), next = await begin(a);
    expect([(await where(kind, a)).path, (await where(kind, b)).path]).toEqual([next, second]);
    await b.stop();
    const c = await agent();
    expect((await where(kind, c)).path).toBeNull();
    const old = await begin(c, id);
    expect([(await where(kind, a)).path, (await where(kind, c)).path]).toEqual([next, old]);
    await Promise.all([a.stop(), c.stop()]);
  }, 30000);

  test("what a dead process left behind names nobody, and an agent that ran without evidence is said to be unknown", async () => {
    const a = await agent();
    await begin(a);
    await a.stop();
    const b = await agent();
    expect(await where(kind, b)).toMatchObject({ state: "pending", path: null });
    b.turn = 1;
    if (kind !== "pi") expect(await where(kind, b)).toMatchObject({ state: "unsure", path: null });
    await b.stop();
  }, 30000);

  test("a state folder given for a sandboxed worker is searched too", async () => {
    const a = await agent(), path = await begin(a);
    expect((await where(kind, a, { home: join(ROOT, "elsewhere") })).path).toBeNull();
    a.last = null; a.cache = {};
    expect((await where(kind, a, { home: join(ROOT, "elsewhere"), extra: [home] })).path).toBe(path);
    await a.stop();
  }, 30000);
});

describe.skipIf(process.platform !== "win32")("one engine only", () => {
  test("agy: a child agent's conversation is not its parent's, and a sub-agent's lock is ignored", async () => {
    const a = await agent(), mine = await ENGINES.agy(a), child = uuid();
    put(agyLog(child), { source: "USER_EXPLICIT" });
    await a.tell("child", agyLock(child));
    for (let i = 0; i < 50 && (await agyFree(child)); i++) await Bun.sleep(50);
    expect((await where("agy", a)).path).toBe(mine);
    const sub = uuid();
    put(agyLog(sub), { source: "SYSTEM" });
    await a.tell("lock", agyLock(sub));
    expect((await where("agy", a)).path).toBe(mine);
    await a.stop();
  });

  test("agy: a starting process that opens a dead conversation's database for a moment is not bound to it", async () => {
    const dead = uuid(), wal = join(home, ".gemini/antigravity-cli/conversations", dead + ".db-wal"), a = await agent();
    put(agyLog(dead), { source: "USER_EXPLICIT" });
    writeFileSync(wal, "");
    writeFileSync(agyLock(dead), "");
    await a.tell("open", wal);
    expect(await where("agy", a)).toMatchObject({ state: "pending", path: null });
    const own = await ENGINES.agy(a);
    expect((await where("agy", a)).path).toBe(own);
    await a.tell("free", a.agy);
    expect(await where("agy", a)).toMatchObject({ state: "unsure", path: null });
    await a.stop();
  });

  test("agy: a conversation that leaves one live window for another is found there, although it was known as the other's", async () => {
    const [a, b] = await Promise.all([agent(), agent()]), id = uuid(), path = await ENGINES.agy(a, id), was = await ENGINES.agy(b);
    expect([(await where("agy", a)).path, (await where("agy", b)).path]).toEqual([path, was]);
    expect(Object.keys(b.cache.others)).toEqual([agyLock(id)]);
    const next = await ENGINES.agy(a);
    await ENGINES.agy(b, id);
    expect([(await where("agy", b)).path, (await where("agy", a)).path]).toEqual([path, next]);
    await Promise.all([a.stop(), b.stop()]);
  });

  test("agy: two conversations locked by one process are not guessed between", async () => {
    const a = await agent();
    for (const id of [uuid(), uuid()]) { put(agyLog(id), { source: "USER_EXPLICIT" }); await a.tell("lock", agyLock(id)); }
    expect(await where("agy", a)).toMatchObject({ state: "unsure", path: null });
    await a.stop();
  });

  test("agy: a second window on a conversation already open elsewhere shows that conversation", async () => {
    const [a, b] = await Promise.all([agent(), agent()]), id = uuid();
    b.argv = ["agy", "--conversation", id];
    put(agyLog(id), { source: "USER_EXPLICIT" });
    expect((await where("agy", b)).state).toBe("pending");
    const path = await ENGINES.agy(a, id);
    expect([(await where("agy", a)).path, (await where("agy", b)).path]).toEqual([path, path]);
    await Promise.all([a.stop(), b.stop()]);
  });

  test("codex: after /new it keeps both threads locked, and the one it opened or wrote last is shown", async () => {
    const [a, b] = await Promise.all([agent(), agent()]), old = await ENGINES.codex(a), other = await ENGINES.codex(b), id = uuid();
    await Bun.sleep(30);
    await a.tell("lock", join(home, ".codex/thread-writer-locks", id + ".lock"));
    expect(await where("codex", a)).toMatchObject({ state: "pending", path: null });
    a.codex = null;
    const now = put(join(dirname(old), "rollout-x-" + id + ".jsonl"), { type: "session_meta", payload: { id, cwd: CWD, source: "cli" } });
    expect((await where("codex", a)).path).toBe(now);
    const sub = uuid();
    await a.tell("lock", join(home, ".codex/thread-writer-locks", sub + ".lock"));
    put(join(dirname(old), "rollout-x-" + sub + ".jsonl"), { type: "session_meta", payload: { id: sub, source: { subagent: { other: "x" } } } });
    expect((await where("codex", a)).path).toBe(now);
    await Bun.sleep(30);
    appendFileSync(old, "{}\n");
    appendFileSync(other, "{}\n");
    expect([(await where("codex", a)).path, (await where("codex", b)).path]).toEqual([old, other]);
    await Promise.all([a.stop(), b.stop()]);
  });

  test("droid: after /new the old session's background lines do not bring it back", async () => {
    const a = await agent(), old = uuid(), now = uuid();
    await ENGINES.droid(a, old);
    const path = await ENGINES.droid(a, now);
    droidLine(a.pid, old, "interactive-cli");
    expect((await where("droid", a)).path).toBe(path);
    droidLine(a.pid, old, "terminal-ui", Date.now() - 3600000);
    a.cache = {}; a.last = null;
    expect((await where("droid", a)).path).toBe(path);
    await a.stop();
  });

  test("droid: a resumed session shows before its log names it, and the log wins once it does", async () => {
    const [a, b] = await Promise.all([agent(), agent()]), id = uuid(), path = await ENGINES.droid(a, id);
    b.argv = ["droid", "--resume", id];
    expect((await where("droid", b)).path).toBe(path);
    const next = await ENGINES.droid(b);
    expect([(await where("droid", b)).path, (await where("droid", a)).path]).toEqual([next, path]);
    await Promise.all([a.stop(), b.stop()]);
  });

  test("pi without the extension: start time and screen must agree on one session, else nothing is shown", async () => {
    const a = await agent(), path = piSession(piStart(a) + 400, uuid(), "count to three please");
    expect(await where("pi", a)).toMatchObject({ state: "unsure", path: null });
    a.screen = "> count to\n  three please";
    expect((await where("pi", a)).path).toBe(path);
    const b = await agent();
    expect(await where("pi", b)).toMatchObject({ path: null });
    piSession(piStart(b) + 300, uuid(), "count to three please");
    a.last = null;
    b.screen = a.screen;
    expect([(await where("pi", a)).state, (await where("pi", b)).state]).toEqual(["unsure", "unsure"]);
    await Promise.all([a.stop(), b.stop()]);
  });

  test("pi: the installed extension records the session of its own process, follows a change, and clears what dead processes left", async () => {
    const { piExtension } = await import("../cli/guard.js"), dir = join(home, ".pi/agent/loomr-sessions"), own = join(dir, process.pid + ".json"), on = {}, file = join(home, "loomr-guard.ts");
    writeFileSync(file, piExtension("C:/none/loomr.exe"));
    writeFileSync(join(dir, "4294967.json"), "{}");
    const was = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = join(home, ".pi/agent");
    try {
      (await import(file)).default({ on: (name, f) => { (on[name] ??= []).push(f); } });
      const say = (name, event, path) => { for (const f of on[name]) f(event, { sessionManager: { getSessionFile: () => path } }); };
      expect(readdirSync(dir)).toEqual([]);
      for (const path of ["C:\\s\\one.jsonl", "C:\\s\\two.jsonl"]) { say("session_start", { reason: "new" }, path); expect(JSON.parse(readFileSync(own, "utf8"))).toMatchObject({ pid: process.pid, file: path }); }
      say("session_shutdown", { reason: "new" });
      expect(readdirSync(dir)).toHaveLength(1);
      say("session_shutdown", { reason: "quit" });
      expect(readdirSync(dir)).toEqual([]);
    } finally { if (was === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = was; }
  });

  test("processLevels: a reused pid's older process is no child", () => {
    const p = (parent, start) => ({ parent, start: BigInt(start), name: "x" });
    expect(processLevels(1, new Map([[1, p(0, 10)], [2, p(1, 11)], [3, p(1, 5)], [4, p(2, 12)]]))).toEqual([[1], [2], [4]]);
    expect(processLevels(9, new Map())).toEqual([]);
  });
});
async function agyFree(id) { const { fileLocked } = await import("../cli/win32.js"); return !fileLocked(agyLock(id)); }
