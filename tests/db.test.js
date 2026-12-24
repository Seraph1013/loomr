import { test, expect, afterAll, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { closeDb, openDb, rebuild, recordEvents, stageStore, tryLock, withLock, writeTx } from "../cli/db.js";
import { WAKE, appendEvents, externalize, feedSeq, fullBody, look, makeEvent, readEvents, readThreads, sha256 } from "../cli/ledger.js";
import { kvAdvance, kvAll, kvClaim, kvDrop, kvGet, kvKeys, kvPin, kvPut, kvUpdate } from "../cli/store.js";
import { foldThreads, FOLD_VERSION } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { history, rng } from "./histories.js";
import { change, memoryStore, rows, seed } from "./store-fixture.js";
import { stand } from "./verify-fixture.js";

const CLI = join(import.meta.dir, "../cli"), servers = [];
afterAll(() => { for (const s of servers) s.stop(true); });
const temp = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)));
function home() {
  const dir = temp("db-"), file = join(dir, "loomr.db"), env = { HOME: temp("db-home-"), FEED_FILE: file, FEED_AUTHOR: "lead", FEED_TERMINAL: "t1", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" };
  return { dir, file, env, loomr: (args, stdin = "") => run(args, { env, stdin: () => stdin, cwd: dir, ...stand(args) }) };
}
const goal = (thread) => makeEvent({ kind: "intent", repo: "app", author: "lead", role: "orchestrator", thread, title: "Goal " + thread });
const refusal = (act) => { try { act(); return null; } catch (e) { return [e.exit, e.message]; } };
const script = (body) => { const path = join(temp("db-script-"), "run.js"); writeFileSync(path, body); return path; };
const from = (name) => JSON.stringify(join(CLI, name));
function serving(file) {
  const exec = async (cmd) => ({ code: 0, stdout: cmd[1] === "ls" ? '{"terminals":[]}' : "", stderr: "" });
  const server = serve({ port: 0, env: { FEED_FILE: file, FEED_AUTHOR: "lead", FEED_TERMINAL: "t1" }, exec, chat: { watch() {}, close: async () => {} }, stateTickMs: 40, stateStampMs: 10 });
  servers.push(server);
  return { server, base: "http://127.0.0.1:" + server.port };
}

const WRITER = `import { appendEvents, makeEvent } from ${from("ledger.js")};
const [file, who, each] = process.argv.slice(2);
for (let i = 0; i < Number(each); i++) appendEvents(file, () => [makeEvent({ kind: i ? "progress" : "intent", repo: "app", author: who, role: "worker", thread: who, title: i ? null : who, body: who + " " + i })]);`;
async function race(file, { writers, each }, meanwhile = () => Bun.sleep(5)) {
  const path = script(WRITER), procs = Array.from({ length: writers }, (_, i) => Bun.spawn(["bun", path, file, "w" + i, String(each)], { cwd: dirname(file), stdout: "ignore", stderr: "pipe" }));
  let racing = true;
  const done = Promise.all(procs.map(async (p) => [await p.exited, await new Response(p.stderr).text()])).finally(() => { racing = false; });
  while (racing) await meanwhile();
  expect(await done).toEqual(Array(writers).fill([0, ""]));
}
function whole(file, count) {
  const events = readEvents(file);
  expect(rows(file, "SELECT MIN(seq) AS first, MAX(seq) AS last, COUNT(*) AS n FROM events")).toEqual([{ first: 1, last: count, n: count }]);
  expect(events.length).toBe(count);
  expect(readThreads(file)).toEqual(foldThreads(events));
  return (thread) => events.filter((e) => e.thread === thread).map((e) => e.body);
}
const said = (who, each) => Array.from({ length: each }, (_, i) => who + " " + i);

test("eight processes append while a server reads, streams and writes: nobody is told the store is busy, no row is lost, and its stop empties the log", async () => {
  const { file, loomr } = home();
  await loomr(["post", "--repo", "app", "--title", "Main", "--thread", "MAIN"]);
  const { server, base } = serving(file), statuses = new Set(), stream = (await fetch(base + "/api/state/stream")).body.getReader();
  let notes = 0, pushed = 0;
  const following = (async () => { while (!(await stream.read()).done) pushed++; })().catch(() => {});
  await race(file, { writers: 8, each: 40 }, async () => {
    const answers = await Promise.all([fetch(base + "/api/state"), fetch(base + "/api/reply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thread: "MAIN", text: "note " + notes++ }) })]);
    for (const r of answers) { statuses.add(r.status); await r.arrayBuffer(); }
  });
  const bodies = whole(file, 1 + 8 * 40 + notes);
  for (let i = 0; i < 8; i++) expect(bodies("w" + i)).toEqual(said("w" + i, 40));
  expect(bodies("MAIN").slice(1)).toEqual(said("note", notes));
  expect([[...statuses], notes > 0, pushed > 1]).toEqual([[200], true, true]);
  server.stop(true);
  await following;
  expect(statSync(file + "-wal").size).toBe(0);
}, 60_000);

test("eight processes that reach a missing store at once create one between them", async () => {
  for (let round = 0; round < 10; round++) {
    const { file } = home();
    await race(file, { writers: 8, each: 4 });
    const bodies = whole(file, 8 * 4);
    for (let i = 0; i < 8; i++) expect(bodies("w" + i)).toEqual(said("w" + i, 4));
  }
}, 60_000);

test("laidDown reads meta and sqlite_master in one snapshot so a concurrent layDown never triggers a false non-loomr error", () => {
  const emptyWalStore = () => {
    const { file } = home(), init = new Database(file, { create: true });
    init.run("PRAGMA journal_mode = WAL");
    init.close();
    return file;
  };
  const withConcurrentLayDown = (file, act) => {
    const origQuery = Database.prototype.query;
    let injected = false;
    const spy = spyOn(Database.prototype, "query").mockImplementation(function (sql, ...args) {
      const stmt = origQuery.call(this, sql, ...args);
      if (!injected && String(sql).includes("name = 'meta'")) {
        const origGet = stmt.get.bind(stmt);
        stmt.get = (...gargs) => {
          const res = origGet(...gargs);
          if (!res && !injected) {
            injected = true;
            const other = stageStore(file);
            try { writeTx(other, () => recordEvents(other, [goal("RACE")])); } finally { other.close(); }
          }
          return res;
        };
      }
      return stmt;
    });
    try { return { out: act(), injected }; } finally { spy.mockRestore(); }
  };

  const writerFile = emptyWalStore();
  expect(withConcurrentLayDown(writerFile, () => {
    const db = openDb(writerFile);
    return db.query("SELECT value FROM meta WHERE key = 'schema_version'").get();
  })).toEqual({ out: { value: "2" }, injected: true });
  expect(readEvents(writerFile).map((e) => e.thread)).toEqual(["RACE"]);

  const readerFile = emptyWalStore();
  expect(withConcurrentLayDown(readerFile, () => readEvents(readerFile))).toEqual({ out: [], injected: true });
  expect(readEvents(readerFile).map((e) => e.thread)).toEqual(["RACE"]);
});

test("a store is one .db file: a .jsonl or .json path, and a directory whose feed was never migrated, are refused with exit 2 and left alone", async () => {
  const { dir, file, env } = home(), legacy = join(dir, "feed-v2.jsonl");
  const acts = (path) => [() => openDb(path), () => readEvents(path), () => feedSeq(path), () => seed(path, goal("T")), () => kvGet(path, "meta", "prompts"), () => kvPut(path, "meta", "prompts", []), () => tryLock(path, "outline"), () => serving(path)];
  for (const path of [legacy, join(dir, "feed.json"), join(dir, "loomr")]) for (const act of acts(path)) expect(refusal(act)).toEqual([2, expect.stringMatching(/named \*\.db.*loomr migrate/)]);
  expect(readdirSync(dir)).toEqual([]);
  writeFileSync(legacy, JSON.stringify(goal("OLD")) + "\n");
  for (const act of acts(file)) expect(refusal(act)).toEqual([2, expect.stringMatching(/still holds feed-v2\.jsonl and no loomr\.db: stop loomr serve, then run loomr migrate/)]);
  for (const args of [["ls"], ["post", "--repo", "app", "--title", "T"]]) {
    const p = Bun.spawnSync(["bun", join(CLI, "main.js"), ...args], { env: { ...process.env, ...env } });
    expect([p.exitCode, p.stdout.toString(), p.stderr.toString()]).toEqual([2, "", expect.stringContaining("run loomr migrate")]);
  }
  expect(readdirSync(dir)).toEqual(["feed-v2.jsonl"]);
  rmSync(legacy);
  seed(file, goal("T"));
  expect(refusal(() => readEvents(legacy))).toEqual([2, expect.stringContaining("that feed was migrated, set FEED_FILE=" + file)]);
});

test("the write-ahead log is folded back as it grows, and a stopped server leaves it at 0 bytes even while another process has the store open", () => {
  const { file } = home(), { server } = serving(file), size = () => statSync(file + "-wal").size, MB = 1024 * 1024;
  let highest = 0;
  for (let i = 0; i < 200; i++) { kvPut(file, "meta", "filler", String.fromCharCode(97 + (i % 26)).repeat(100_000)); highest = Math.max(highest, size()); }
  expect(highest).toBeGreaterThan(3 * MB);
  expect(highest).toBeLessThan(6 * MB);
  const other = new Database(file, { readonly: true });
  expect([other.query("SELECT COUNT(*) AS n FROM kv").get().n, size() > 3 * MB]).toEqual([1, true]);
  server.stop(true);
  expect([size(), kvGet(file, "meta", "filler").length]).toEqual([0, 100_000]);
  other.close();
});

test("a server stopped by a signal, as launchd and Ctrl-C do it, leaves every event in loomr.db itself and takes its serve.pid with it", async () => {
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130]]) {
    const { dir, file, env } = home(), bin = temp("db-bin-"), pid = join(dir, "serve.pid");
    writeFileSync(join(bin, "hc"), '#!/bin/sh\necho \'{"terminals":[]}\'\n', { mode: 0o755 });
    const p = Bun.spawn(["bun", join(CLI, "main.js"), "serve", "--port", "0"], { cwd: dir, env: { ...process.env, ...env, PATH: bin + ":" + process.env.PATH, LOOMR_NO_UPDATE_CHECK: "1" }, stdout: "pipe", stderr: "ignore" });
    try {
      expect(new TextDecoder().decode((await p.stdout.getReader().read()).value)).toContain("loomr serve on http");
      seed(file, goal("T"));
      expect([statSync(file + "-wal").size > 0, existsSync(pid)]).toEqual([true, true]);
      p.kill(signal);
      expect([await p.exited, statSync(file + "-wal").size, existsSync(pid)]).toEqual([code, 0, false]);
    } finally { p.kill("SIGKILL"); }
    const copy = join(temp("db-copy-"), "loomr.db");
    copyFileSync(file, copy);
    expect(readEvents(copy).map((e) => e.thread)).toEqual(["T"]);
  }
}, 30_000);

test("one process writes many large bodies at once: each event keeps its own body, a repeated one is stored once, and none lands on disk beside the store", async () => {
  const { dir, file, loomr } = home(), body = (i) => ("body " + i + " 你好 🚀 ").repeat(4000);
  await loomr(["post", "--repo", "app", "--title", "T", "--thread", "T"]);
  await Promise.all(Array.from({ length: 24 }, (_, i) => loomr(["reply", "T", "--kind", "progress", "-"], body(i % 20))));
  const events = readEvents(file).slice(1), count = {};
  expect(events.length).toBe(24);
  for (const e of events) { const i = Number(/^body (\d+) /.exec(e.body)[1]); count[i] = (count[i] ?? 0) + 1; expect([e.body_ref.bytes, fullBody(file, e) === body(i).trimEnd() || fullBody(file, e) === body(i)]).toEqual([Buffer.byteLength(fullBody(file, e)), true]); }
  expect(Object.entries(count).map(([i, n]) => [Number(i), n])).toEqual(Array.from({ length: 20 }, (_, i) => [i, i < 4 ? 2 : 1]));
  expect(rows(file, "SELECT COUNT(*) AS n FROM blobs")).toEqual([{ n: 20 }]);
  closeDb(file);
  expect(readdirSync(dir).filter((name) => !name.startsWith("loomr.db") && name !== WAKE)).toEqual([]);
});

test("a body comes back as it was written, from its event or from blobs: a byte order mark, a NUL, joined emoji, odd line ends", () => {
  const { file } = home(), odd = ["\uFEFFmarked", "a\0b\0", "👩‍👩‍👧 e\u0301 é", "a\r\nb\u2028c"], bodies = odd.flatMap((s) => [s, s + "x".repeat(2000) + s]);
  for (const [i, body] of bodies.entries()) appendEvents(file, (feed) => [makeEvent(externalize(feed, { kind: "intent", repo: "app", author: "lead", role: "orchestrator", thread: "T" + i, title: "goal", body }))]);
  expect(readEvents(file).map((e) => [fullBody(file, e), Boolean(e.body_ref)])).toEqual(bodies.map((body, i) => [body, i % 2 === 1]));
});

test("a store opens in WAL with synchronous FULL, a 5 s busy timeout and the agreed limits, on schema 2", () => {
  const { file } = home(), db = openDb(file), pragma = (name) => db.query("PRAGMA " + name).values()[0][0];
  const set = ["journal_mode", "synchronous", "busy_timeout", "journal_size_limit", "wal_autocheckpoint", "foreign_keys"];
  expect(Object.fromEntries(set.map((name) => [name, pragma(name)]))).toEqual({ journal_mode: "wal", synchronous: 2, busy_timeout: 5000, journal_size_limit: 67108864, wal_autocheckpoint: 1000, foreign_keys: 1 });
  expect(rows(file, "SELECT key, value FROM meta ORDER BY key")).toEqual([{ key: "fold_version", value: FOLD_VERSION }, { key: "schema_version", value: "2" }]);
  const columns = (table) => db.query("PRAGMA table_info(" + table + ")").all().map((c) => c.name).join(" ");
  expect(rows(file, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'events_fts_%' ORDER BY name").map((t) => t.name + ": " + columns(t.name))).toEqual([
    "blobs: sha body",
    "events: seq id ts thread repo kind role idempotency_key payload",
    "events_fts: title dead_ends body",
    "kv: ns key value version updated_at",
    "locks: name owner_pid token acquired_at",
    "meta: key value",
    "notify_queue: id payload state claim_owner_pid claim_token claimed_at enqueued_at",
    "seats: thread attempt data",
    "threads: thread repo status updated last_seq retired blocked_kind verified observing snapshot",
    "threads_raw: thread repo data",
    "verifies: seq id repo thread head short_head exit ts cmd",
  ]);
});

test("the switch to WAL is tried ten times, 50 ms apart, while another process still holds the file in its old mode", () => {
  const { file } = home(), reader = new Database(file, { create: true }), run = Database.prototype.run, naps = [];
  const open = (release) => {
    naps.length = 0;
    const impatient = spyOn(Database.prototype, "run").mockImplementation(function (sql, ...args) { return run.call(this, sql.replace("busy_timeout = 5000", "busy_timeout = 0"), ...args); });
    const nap = spyOn(Bun, "sleepSync").mockImplementation((ms) => { if (naps.push(ms) === release) run.call(reader, "COMMIT"); });
    try { return refusal(() => openDb(file)); } finally { nap.mockRestore(); impatient.mockRestore(); }
  };
  reader.run("CREATE TABLE old(x)"); reader.run("DROP TABLE old");
  reader.run("BEGIN");
  reader.query("SELECT COUNT(*) FROM sqlite_master").get();
  expect([open(Infinity), naps]).toEqual([[1, "cannot open " + file + ": database is locked"], Array(9).fill(50)]);
  expect([open(3), naps]).toEqual([null, [50, 50, 50]]);
  expect(openDb(file).query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  reader.close();
});

test("a store an older fold wrote is rebuilt when it opens; another schema, and a database that is no store, are refused", () => {
  const { dir, file } = home(), db = openDb(file);
  writeTx(db, () => recordEvents(db, history(3, 60)));
  const want = readThreads(file), seats = rows(file, "SELECT * FROM seats ORDER BY thread, attempt");
  expect([want.length > 5, seats.length > 0]).toEqual([true, true]);
  change(file, "UPDATE threads SET snapshot = '{}'"); change(file, "DELETE FROM seats"); change(file, "UPDATE meta SET value = 'older' WHERE key = 'fold_version'");
  closeDb(file);
  expect(readThreads(file)).toEqual(want);
  expect([rows(file, "SELECT * FROM seats ORDER BY thread, attempt"), rows(file, "SELECT value FROM meta WHERE key = 'fold_version'")]).toEqual([seats, [{ value: FOLD_VERSION }]]);
  change(file, "UPDATE meta SET value = '3' WHERE key = 'schema_version'");
  closeDb(file);
  for (const act of [() => openDb(file), () => readEvents(file)]) expect(refusal(act)).toEqual([2, file + " has schema 3, this loomr reads schema 2"]);
  const other = join(dir, "other.db"), mine = new Database(other, { create: true });
  mine.run("CREATE TABLE mine(x)"); mine.close();
  for (const act of [() => openDb(other), () => readEvents(other)]) expect(refusal(act)).toEqual([2, other + " is a SQLite file, but not a loomr store"]);
  const torn = join(dir, "torn.db");
  writeFileSync(torn, "not a database at all, but long enough to be read as a page header. ".repeat(20));
  for (const act of [() => openDb(torn), () => readEvents(torn)]) expect(refusal(act)).toEqual([1, "cannot open " + torn + ": file is not a database"]);
});

test("I5: the fold only moves forward: a store a newer loomr wrote is refused with exit 1, read or write, held open or opened anew, and nothing in it changes", async () => {
  const { file, loomr } = home(), newer = String(Number(FOLD_VERSION) + 7), why = " is at fold " + newer + ", written by a newer loomr than this one (fold " + FOLD_VERSION + "): nothing was written. Run it again with the newer loomr";
  await loomr(["post", "--repo", "app", "--title", "Goal", "--thread", "T"]);
  await loomr(["reply", "T", "--kind", "evidence", "--cmd", "check", "--exit", "0", "--head", "1234567abcdef", "done"]);
  readThreads(file);
  const theirs = new Database(file), all = () => ["meta", "events", "threads", "threads_raw", "verifies", "seats", "blobs"].map((t) => theirs.query("SELECT * FROM " + t).values());
  theirs.run("PRAGMA busy_timeout = 5000"); theirs.run("UPDATE meta SET value = '" + newer + "' WHERE key = 'fold_version'");
  const before = all(), acts = [() => readThreads(file), () => readEvents(file), () => look(file, (feed) => feed.thread("T")), () => seed(file, goal("U"))];
  for (const act of acts) expect(refusal(act)).toEqual([1, "this store" + why]);
  closeDb(file);
  for (const act of [...acts, () => openDb(file)]) expect(refusal(act)).toEqual([1, file + why]);
  for (const args of [["ls"], ["show", "T"], ["brief"], ["post", "--repo", "app", "--title", "U"], ["reply", "T", "--kind", "progress", "x"], ["verify", "--thread", "T", "--", "true"]]) await expect(loomr(args)).rejects.toMatchObject({ exit: 1, message: file + why });
  expect(all()).toEqual(before);
  theirs.run("UPDATE meta SET value = '" + FOLD_VERSION + "' WHERE key = 'fold_version'"); theirs.close();
  expect(readThreads(file).map((t) => t.thread)).toEqual(["T"]);
});

test("I5: a server that finds its store moved on answers 500 with the reason, writes nothing, and serves again once the store is its own", async () => {
  const { file, loomr } = home();
  await loomr(["post", "--repo", "app", "--title", "Goal", "--thread", "T"]);
  const { base } = serving(file), theirs = new Database(file), at = (fold) => theirs.run("UPDATE meta SET value = '" + fold + "' WHERE key = 'fold_version'");
  const ask = async (path, body) => { const r = await fetch(base + path, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return [r.status, (await r.json()).error]; };
  theirs.run("PRAGMA busy_timeout = 5000");
  expect((await ask("/api/state"))[0]).toBe(200);
  at(Number(FOLD_VERSION) + 1);
  for (const call of [["/api/state"], ["/api/reply", { thread: "T", text: "note" }]]) expect(await ask(...call)).toEqual([500, expect.stringContaining("written by a newer loomr than this one")]);
  await Bun.sleep(200);
  expect([theirs.query("SELECT COUNT(*) FROM events").values(), theirs.query("SELECT value FROM meta WHERE key = 'fold_version'").values()]).toEqual([[[1]], [[String(Number(FOLD_VERSION) + 1)]]]);
  at(FOLD_VERSION); theirs.close();
  expect([await ask("/api/state"), await ask("/api/reply", { thread: "T", text: "note" })].map(([status]) => status)).toEqual([200, 200]);
});

const stamps = (dir) => readdirSync(dir).sort().map((name) => { const st = statSync(join(dir, name), { bigint: true }); return [name, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(" "); });
test("a read changes no file of the store, whether a server holds it or not; a write does", async () => {
  const { dir, file, env, loomr } = home(), cli = async (...args) => expect(await Bun.spawn(["bun", join(CLI, "main.js"), ...args], { env: { ...process.env, ...env }, stdout: "ignore", stderr: "inherit" }).exited).toBe(0);
  await loomr(["post", "--repo", "app", "--title", "T", "--thread", "T"]);
  for (const held of [true, false]) {
    if (!held) closeDb(file);
    const before = stamps(dir);
    for (const args of [["ls"], ["ls", "--all", "--json"], ["show", "T"], ["search", "T"], ["brief"]]) await cli(...args);
    expect([held, stamps(dir)]).toEqual([held, before]);
  }
  const before = stamps(dir);
  await cli("reply", "T", "--kind", "progress", "x");
  expect(stamps(dir)).not.toEqual(before);
}, 30_000);

test.skipIf(process.getuid?.() === 0)("a reader that may write nothing reads a store whose -shm is gone, and refuses one whose log it cannot index", () => {
  const { dir, file } = home(), locked = (act) => { const files = readdirSync(dir).map((name) => join(dir, name)); for (const f of files) chmodSync(f, 0o444); chmodSync(dir, 0o555); try { return act(); } finally { chmodSync(dir, 0o755); for (const f of files) chmodSync(f, 0o644); } };
  seed(file, goal("T"));
  closeDb(file);
  rmSync(file + "-shm");
  expect(locked(() => [readEvents(file).map((e) => e.thread), readdirSync(dir).sort()])).toEqual([["T"], ["loomr.db", "loomr.db-wal"]]);
  closeDb(file);
  const copy = home();
  seed(file, goal("U"));
  for (const tail of ["", "-wal"]) copyFileSync(file + tail, copy.file + tail);
  chmodSync(copy.file, 0o444); chmodSync(copy.file + "-wal", 0o444); chmodSync(copy.dir, 0o555);
  try { expect(refusal(() => readEvents(copy.file))).toEqual([1, expect.stringContaining("has a write-ahead log this process cannot index")]); }
  finally { chmodSync(copy.dir, 0o755); chmodSync(copy.file, 0o644); chmodSync(copy.file + "-wal", 0o644); }
  expect(readEvents(copy.file).map((e) => e.thread)).toEqual(["T", "U"]);
});

test("a write never waits for a promise and never starts inside a read; before and after one it is free", () => {
  const { file } = home();
  seed(file, goal("T"));
  expect(() => look(file, () => seed(file, goal("U")))).toThrow("a read view cannot write");
  expect(() => writeTx(openDb(file), async () => { openDb(file).run("DELETE FROM events"); })).toThrow("a transaction is synchronous");
  expect(() => appendEvents(file, async () => [goal("U")])).toThrow("with no await inside the write transaction");
  expect(readEvents(file).map((e) => e.thread)).toEqual(["T"]);
  seed(file, goal("U"));
  expect(readEvents(file).map((e) => e.thread)).toEqual(["T", "U"]);
});

test("kv keeps namespaces apart, counts versions, and a cursor only moves forward", () => {
  const { file } = home(), version = (ns, key) => rows(file, "SELECT version FROM kv WHERE ns = ? AND key = ?", ns, key)[0]?.version;
  expect([kvGet(file, "a", "k"), kvAll(file, "a"), kvKeys(file, "a"), existsSync(file)]).toEqual([null, [], [], false]);
  kvPut(file, "a", "k", { n: 1 }); kvPut(file, "a", "k", { n: 2 }); kvPut(file, "b", "k", "other");
  expect([kvGet(file, "a", "k"), version("a", "k"), kvGet(file, "b", "k")]).toEqual([{ n: 2 }, 2, "other"]);
  expect([kvAdvance(file, "c", "lead", { n: 7 }, 7), kvAdvance(file, "c", "lead", { n: 5 }, 5), kvAdvance(file, "c", "lead", { n: 7, again: true }, 7), kvGet(file, "c", "lead"), kvAdvance(file, "c", "lead", { n: 9 }, 9), version("c", "lead")]).toEqual([true, false, false, { n: 7 }, true, 9]);
  kvPin(file, "c", "lead", { n: 3 }, 3);
  expect([kvGet(file, "c", "lead"), version("c", "lead")]).toEqual([{ n: 3 }, 3]);
  expect([kvClaim(file, "d", "once", 1), kvClaim(file, "d", "once", 2), kvGet(file, "d", "once")]).toEqual([true, false, 1]);
  expect([kvUpdate(file, "a", "k", (v) => ({ n: v.n + 1 })), kvUpdate(file, "a", "k", () => undefined), kvUpdate(file, "a", "k", () => null), kvGet(file, "a", "k")]).toEqual([{ n: 3 }, { n: 3 }, null, null]);
  kvPut(file, "a", "x", 1); kvPut(file, "a", "y", 2);
  kvDrop(file, "a", ["x"]);
  expect([kvKeys(file, "a"), kvAll(file, "a"), kvGet(file, "b", "k")]).toEqual([["y"], [2], "other"]);
});

test("a lock has one holder: the next in line waits, another process is told no, and a holder that died, predates this boot, or left its pid to a younger process holds nothing", async () => {
  const { file } = home(), log = [], work = (name, id, ms) => withLock(file, name, async () => { log.push("+" + id); await Bun.sleep(ms); log.push("-" + id); return id; });
  expect(await Promise.all([work("one", "a", 40), work("one", "b", 1), work("two", "c", 1)])).toEqual(["a", "b", "c"]);
  expect(log.filter((x) => !x.endsWith("c"))).toEqual(["+a", "-a", "+b", "-b"]);
  expect(log.indexOf("-c")).toBeLessThan(log.indexOf("-a"));
  await expect(withLock(file, "one", async () => { throw new Error("inside"); })).rejects.toThrow("inside");
  expect(rows(file, "SELECT * FROM locks")).toEqual([]);

  const holder = Bun.spawn(["bun", script(`import { tryLock } from ${from("db.js")};\nconsole.log(tryLock(process.argv[2], "one") !== null);\nsetInterval(() => {}, 1000);`), file], { cwd: dirname(file), stdout: "pipe" });
  expect(new TextDecoder().decode((await holder.stdout.getReader().read()).value)).toBe("true\n");
  expect([tryLock(file, "one"), rows(file, "SELECT owner_pid AS pid FROM locks")]).toEqual([null, [{ pid: holder.pid }]]);
  const earlier = (name, ms) => change(file, "INSERT INTO locks(name, owner_pid, token, acquired_at) VALUES (?, ?, ?, ?)", name, holder.pid, "earlier " + ms, Date.now() - ms);
  earlier("two", 120_000);
  earlier("clock stepped back", 30_000);
  expect(tryLock(file, "clock stepped back")).toBeNull();
  const inherited = tryLock(file, "two");
  expect(rows(file, "SELECT name, owner_pid AS pid FROM locks ORDER BY name")).toEqual([{ name: "clock stepped back", pid: holder.pid }, { name: "one", pid: holder.pid }, { name: "two", pid: process.pid }]);
  inherited();
  change(file, "DELETE FROM locks WHERE name = 'clock stepped back'");
  const uuid = spyOn(crypto, "randomUUID").mockImplementationOnce(() => { change(file, "INSERT INTO locks(name, owner_pid, token, acquired_at) VALUES ('two', 1, 'first', ?)", Date.now()); return "second"; });
  try { expect([tryLock(file, "two"), rows(file, "SELECT token FROM locks WHERE name = 'two'")]).toEqual([null, [{ token: "first" }]]); } finally { uuid.mockRestore(); }
  change(file, "DELETE FROM locks WHERE name = 'two'");
  holder.kill(9);
  await holder.exited;
  const release = tryLock(file, "one");
  expect([typeof release, rows(file, "SELECT owner_pid AS pid FROM locks")]).toEqual(["function", [{ pid: process.pid }]]);
  change(file, "UPDATE locks SET owner_pid = 1, token = 'theirs', acquired_at = 0");
  const mine = tryLock(file, "one");
  release();
  expect(rows(file, "SELECT owner_pid AS pid FROM locks")).toEqual([{ pid: process.pid }]);
  mine();
  expect(rows(file, "SELECT * FROM locks")).toEqual([]);
}, 30_000);

const texts = (list) => list.map((x) => JSON.stringify(x));
test("after every batch the tables say what a whole fold of the log says, and a rebuild changes nothing", () => {
  const tables = (db) => ["SELECT * FROM threads_raw ORDER BY rowid", "SELECT * FROM threads ORDER BY rowid", "SELECT * FROM verifies ORDER BY seq", "SELECT * FROM seats ORDER BY thread, attempt", "SELECT rowid FROM events_fts ORDER BY rowid", "SELECT id, sz FROM events_fts_docsize ORDER BY id"].map((sql) => db.query(sql).all());
  for (let n = 1; n <= 60; n++) {
    const db = memoryStore(), events = history(n, 10 + n), r = rng(n * 7);
    for (let i = 0; i < events.length;) {
      const batch = events.slice(i, i + 1 + Math.floor(r() * 4));
      i += batch.length;
      writeTx(db, () => recordEvents(db, batch));
      if (r() < 0.3 || i === events.length) expect([n, i, db.query("SELECT snapshot FROM threads ORDER BY rowid").values().flat()]).toEqual([n, i, texts(foldThreads(events.slice(0, i)))]);
    }
    const before = tables(db);
    writeTx(db, () => rebuild(db));
    expect([n, tables(db)]).toEqual([n, before]);
    db.close();
  }
});

test("a fold that says something new carries a new FOLD_VERSION, or stores already on disk would keep the old words", () => {
  const words = sha256(Array.from({ length: 80 }, (_, i) => texts(foldThreads(history(i + 1, 70))).join("\n")).join("\n")).slice(0, 16);
  expect([FOLD_VERSION, words]).toEqual(["5", "80b3b1a69b04e759"]);
});

test("I1_NO_FULL_SCAN_CLI: ls, brief, show and search never run a full events table scan", async () => {
  const { file, loomr } = home();
  await loomr(["post", "--repo", "app", "--title", "Alpha rate-limit 切库", "--thread", "T1", "--owns", "cli/db.js"]);
  await loomr(["reply", "T1", "--kind", "progress", "step one"]);
  await loomr(["reply", "T1", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "1234567abcdef", "--summary", "green", "done"]);
  await loomr(["verify", "--repo", "app", "--head", "1234567", "--", "true"]);
  await loomr(["post", "--repo", "other", "--title", "Beta task", "--thread", "T2"]);

  const seen = [];
  const origQuery = Database.prototype.query;
  const spy = spyOn(Database.prototype, "query").mockImplementation(function (sql, ...args) {
    seen.push(String(sql));
    return origQuery.call(this, sql, ...args);
  });
  try {
    for (const args of [
      ["ls"],
      ["ls", "--repo", "app", "--limit", "10"],
      ["ls", "--all", "--json"],
      ["brief"],
      ["brief", "--repo", "app"],
      ["brief", "--after", "1"],
      ["show", "T1"],
      ["show", "T1", "--kind", "progress"],
      ["search", "切库"],
      ["search", "1234567"],
    ]) {
      seen.length = 0;
      const r = await loomr(args);
      expect(r.code).toBe(0);
      const bad = seen.filter((sql) => /SELECT\s+payload\s+FROM\s+events\s+(?:ORDER\s+BY\s+seq|WHERE\s+seq\s*>)/i.test(sql));
      expect([args, bad]).toEqual([args, []]);
      const db = openDb(file);
      for (const sql of seen.filter((s) => /\bFROM\s+events\b/i.test(s) && !/events_fts/i.test(s))) {
        const plan = origQuery.call(db, "EXPLAIN QUERY PLAN " + sql).all().map((row) => row.detail);
        expect([args, sql, plan.filter((d) => /\bSCAN\s+events\b/i.test(d))]).toEqual([args, sql, []]);
      }
    }
  } finally {
    spy.mockRestore();
  }
});

test("I1_ZERO_CONTENT_DUP: events_fts is contentless with no events_fts_content table and double rebuild is idempotent", () => {
  const { file } = home(), db = openDb(file);
  seed(file, goal("T1"), goal("T2"));
  expect(rows(file, "SELECT name FROM sqlite_master WHERE name = 'events_fts_content'")).toEqual([]);
  expect(rows(file, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'events_fts'")[0].sql).toContain("content=''");
  writeTx(db, () => rebuild(db));
  const afterFirst = rows(file, "SELECT rowid FROM events_fts ORDER BY rowid");
  writeTx(db, () => rebuild(db));
  const afterSecond = rows(file, "SELECT rowid FROM events_fts ORDER BY rowid");
  expect(afterFirst).toEqual([{ rowid: 1 }, { rowid: 2 }]);
  expect(afterSecond).toEqual(afterFirst);
  expect(rows(file, "SELECT name FROM sqlite_master WHERE name = 'events_fts_content'")).toEqual([]);
});

test("S1_WRITE: a failed writeTx rolls back events_fts together with events", () => {
  const { file } = home(), db = openDb(file);
  seed(file, goal("OK"));
  expect(rows(file, "SELECT COUNT(*) AS n FROM events_fts")).toEqual([{ n: 1 }]);
  expect(() => writeTx(db, () => {
    recordEvents(db, [goal("ROLLBACK_ME")]);
    throw new Error("boom");
  })).toThrow("boom");
  expect(rows(file, "SELECT rowid FROM events_fts")).toEqual([{ rowid: 1 }]);
  expect(rows(file, "SELECT rowid FROM events_fts WHERE events_fts MATCH '\"rollback\"'")).toEqual([]);
  expect(rows(file, "SELECT thread FROM events")).toEqual([{ thread: "OK" }]);
});
