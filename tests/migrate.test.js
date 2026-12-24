import { test, expect, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { closeDb } from "../cli/db.js";
import { fullBody, makeEvent, preview, readEvents, readThreads, sha256 } from "../cli/ledger.js";
import { migrate, rollback } from "../cli/migrate.js";
import { holdsQueue, queueHeld, readArms, readLeadCursor } from "../cli/notify-queue.js";
import { readPrompts } from "../cli/prompts.js";
import { kvGet } from "../cli/store.js";
import { breakerAt } from "../cli/guard.js";
import { webhookStore } from "../cli/bot.js";
import { workspaceList } from "../cli/workspace.js";
import { foldThreads } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { rows, seed } from "./store-fixture.js";

const CLI = join(import.meta.dir, "../cli"), OLD = Date.parse("2026-12-20T10:00:00Z"), HEAD = "a".repeat(40), BIG = 'line · 中文 🎉 \\ "q"\n'.repeat(200), DEAD = Bun.spawnSync(["true"]).pid;
const LONG = "长".repeat(40), CUT = encodeURIComponent(LONG).slice(0, 180) + "-29kt902cngfsa", ts = new Date(OLD).toISOString();
const PROMPTS = [{ id: "ship-it", label: "Ship it", text: "Ship the change\nand report", pin: false, autoSend: false }, { id: "prompt", label: "复查", text: "再查一遍", pin: true, autoSend: false }];
const ARM = { thread: "A", repo: "app", terminal: "hc:t9", eventId: "e9", headAtSend: null, turnAtSend: 0, sentAt: OLD, kicks: 1, kickAttempts: 1 };
const HOOK = { delivered: [], seen: ["ask|B|e7|" + HEAD], due: null, backoff_ms: 0, next_retry_at: null, failures: 0, cursor: 7 };
const RELEASE = { latest: "1.2.3", url: "https://github.com/victorGPT/loomr/releases/tag/v1.2.3", checked_at: OLD }, OBSERVED = { "C:bbbbbbb:e1": ts, "C:ccccccc:e2": ts };
const KEPT = [
  ["guard-stop-breaker/app%40t1.json", "breaker", "app@t1", { cursor: "c5", ts }], ["lead-cursors/app%40t1.json", "lead_cursor", "app@t1", { id: "e1", n: 5, ts }, 5],
  ["prompts.json", "meta", "prompts", PROMPTS], ["update-check.json", "meta", "update-check", RELEASE], ["worker-watchdog/t9.json", "watchdog", "t9", ARM], ["bot-webhook-state/alma.json", "webhook_state", "alma", HOOK],
  ["workspace-dirs/app.json", "workspace_dir", "app", { repo: "app", dir: import.meta.dir, ts }], ["workspace-dirs/" + CUT + ".json", "workspace_dir", LONG, { repo: LONG, dir: "/tmp/long", ts }],
];
const temp = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)));
const refusal = (act) => { try { act(); return null; } catch (e) { return [e.exit, e.message]; } };
const refused = (promise) => promise.then(() => null, (e) => [e.exit, e.message]);
const isAside = (name) => /^(?:backup-pre-sqlite-|loomr\.db\.rolled-back-)/.test(name);
const tree = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).filter((name) => !isAside(name)).sort().map((name) => { const st = statSync(join(dir, name)); return [name, st.isDirectory() ? "dir" : [st.ino, st.mode, st.mtimeMs, sha256(readFileSync(join(dir, name)))].join(" ")]; }));
const backupOf = (dir) => join(dir, readdirSync(dir).filter((name) => name.startsWith("backup-pre-sqlite-")).sort().at(-1));
const manifestOf = (backup) => JSON.parse(readFileSync(join(backup, "MANIFEST.json"), "utf8"));

function legacy(dir = temp("mig-")) {
  const feed = join(dir, "feed-v2.jsonl"), file = join(dir, "loomr.db"), env = { HOME: temp("mig-home-"), FEED_FILE: file, FEED_AUTHOR: "lead", FEED_LIVE: "", LOOM_NO_NOTIFY: "1" };
  const put = (name, text, at = OLD) => { const path = join(dir, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); utimesSync(path, at / 1000, at / 1000); };
  let clock = OLD;
  const event = (fields) => makeEvent({ repo: "app", author: "lead", role: "orchestrator", ...fields }, (clock += 60_000));
  const ask = { kind: "blocked", thread: "B", author: "w2", role: "worker", blocked_kind: "awaiting_approval", blocked_head: HEAD, options: [{ label: "ship", recommended: true }], body: "ship it?" };
  const events = [
    event({ kind: "intent", thread: "A", title: "Alpha", body: preview(BIG), body_ref: { sha256: sha256(BIG), bytes: Buffer.byteLength(BIG) } }),
    event({ kind: "intent", thread: "B", title: "Beta", needs: ["A"], idempotency_key: "k1" }),
    event({ kind: "intent", thread: "C", repo: "web", title: "Gamma", parent_thread: "A", setpoint: "p95 under 200ms", observe_window_s: 60 }),
    event({ kind: "dispatch", thread: "A", assignee: { worker: "w1", terminal: "t9", runtime: "hc" } }),
    event({ kind: "evidence", thread: "A", author: "w1", role: "worker", evidence: { cmd: "check", exit: 0, head: HEAD, summary: "done" } }),
    event({ kind: "verify", thread: null, author: "check", role: "system", evidence: { cmd: "check", exit: 0, head: HEAD, summary: null } }),
    event(ask),
  ];
  events.push(event({ kind: "reply", thread: "B", author: "boss", role: "human", body: "ok", approval_of: events[6].id, approved_head: HEAD }));
  const notice = (n) => JSON.stringify({ to: "t1", runtime: "hc", thread: "A", msg: "m" + n, text: "notice " + n, ...(n > 1 && { ts: "2026-12-20T09:0" + n + ":00Z" }) });
  put("feed-v2.jsonl", events.map((e) => JSON.stringify(e) + "\n").join(""));
  put("blobs/" + sha256(BIG), BIG); put("blobs/.tmp-left-behind", "half");
  for (const [name, , , value] of KEPT) put(name, JSON.stringify(value, null, name === "prompts.json" ? 2 : 0) + "\n");
  put("observe-launched.json", JSON.stringify(OBSERVED) + "\n");
  put("notify-queue.jsonl", notice(3) + "\n" + notice(4) + "\n"); put("notify-queue.jsonl." + DEAD + ".flushing", notice(2) + "\n", OLD - 1000); put("notify-queue.jsonl." + DEAD + ".x1.flushing", notice(1) + "\n", OLD - 2000);
  for (const lock of ["reconcile.lock", "workspace.lock", "outlines/.lock"]) put(lock, "");
  put("outlines/app.md", "# app"); put("orchestrators/s1.json", "{}"); put("outbox/A-launch/1.json", "{}"); put("chat/A.json", "[]"); put("serve.pid", String(DEAD));
  return { dir, feed, file, env, put, events, notice, loomr: (args) => run(args, { env, stdin: () => "", cwd: dir }) };
}
const KV = "SELECT ns, key, value, version, updated_at AS at FROM kv ORDER BY ns, key";
const SETTINGS = [...KEPT.map(([, ...row]) => row), ...Object.entries(OBSERVED).map(([key, since]) => ["observe_launched", key, since])]
  .map(([ns, key, value, version = 1]) => ({ ns, key, value: JSON.stringify(value), version, at: OLD })).sort((a, b) => (a.ns + "\0" + a.key < b.ns + "\0" + b.key ? -1 : 1));
function holdsAll({ file, events, notice }) {
  expect(rows(file, "SELECT seq, payload FROM events ORDER BY seq")).toEqual(events.map((e, i) => ({ seq: i + 1, payload: JSON.stringify(e) })));
  expect(rows(file, "SELECT snapshot FROM threads ORDER BY rowid").map((t) => t.snapshot)).toEqual(foldThreads(events).map((t) => JSON.stringify(t)));
  expect(rows(file, "SELECT * FROM blobs")).toEqual([{ sha: sha256(BIG), body: BIG }]);
  expect(rows(file, KV)).toEqual(SETTINGS);
  expect(rows(file, "SELECT id, payload, state, claim_owner_pid AS pid, enqueued_at AS at FROM notify_queue ORDER BY id")).toEqual([new Date(OLD - 2000).toISOString(), "2026-12-20T09:02:00Z", "2026-12-20T09:03:00Z", "2026-12-20T09:04:00Z"].map((at, i) => ({ id: i + 1, payload: notice(i + 1), state: "pending", pid: null, at })));
}

test("loomr migrate moves every event, body, setting and queued notice into loomr.db, and every old file into a backup", async () => {
  const old = legacy(), { dir, file, events, loomr } = old, before = tree(dir), { code, out } = await loomr(["migrate"]), backup = backupOf(dir), manifest = manifestOf(backup);
  holdsAll(old);
  expect([readEvents(file), readThreads(file), fullBody(file, events[0])]).toEqual([events, foldThreads(events), BIG]);
  closeDb(file);
  expect(readdirSync(dir).filter((name) => !name.startsWith("loomr.db-")).sort()).toEqual([basename(backup), "chat", "loomr.db", "orchestrators", "outbox", "outlines", "serve.pid"]);
  expect(readdirSync(join(dir, "outlines"))).toEqual(["app.md"]);
  const moved = Object.entries(before).filter(([name]) => !/^(?:chat|orchestrators|outbox|serve\.pid|outlines$|outlines\/app\.md)/.test(name));
  const { "MANIFEST.json": _, outlines, ...kept } = tree(backup);
  expect([kept, outlines]).toEqual([Object.fromEntries(moved), "dir"]);
  const counts = { events: 8, threads: 3, blobs: 1, kv: 10, notices: 4 };
  expect(manifest).toMatchObject({ version: 1, status: "committed", from: dir, feed: "feed-v2.jsonl", to: file, counts, skipped: [], repeats: [], missing_blobs: [] });
  expect(manifest.items.map((i) => i.name).sort()).toEqual([...new Set(moved.map(([name]) => (name.startsWith("outlines") ? name : name.split("/")[0])))].sort());
  expect([code, out.split("\n").slice(0, 2)]).toEqual([0, ["migrated 8 events, 3 threads, 1 blob, 10 settings, 4 queued notices into " + file, "the old store is in " + backup + " (loomr migrate --rollback " + backup + " puts it back)"]]);
  expect((await loomr(["show", "B"])).out).toContain("ship it?");
  await loomr(["reply", "A", "--kind", "progress", "after the move"]);
  expect(readEvents(file).length).toBe(9);
});

test("every setting keeps the shape the JSONL release wrote, and the code that uses it reads it back", async () => {
  const { feed, file, env } = legacy();
  migrate({ feed });
  expect([readPrompts(file), readLeadCursor(file, "app@t1"), readArms(file), breakerAt(file, "app@t1"), webhookStore(file).read("alma"), kvGet(file, "meta", "update-check")])
    .toEqual([PROMPTS, { id: "e1", n: 5 }, [ARM], "c5", HOOK, RELEASE]);
  expect((await workspaceList({ file, env, exec: async () => ({ code: 1, stdout: "", stderr: "" }), terminals: [], leads: [] })).map((w) => [w.repo, w.dir])).toEqual([["app", import.meta.dir]]);
});

test("with no FEED_FILE it migrates ~/loomr/.state, and an environment that still names the .jsonl feed migrates that one", () => {
  const HOME = temp("mig-user-"), plain = legacy(join(HOME, "loomr/.state")), named = legacy(), { FEED_FILE: _, LOOMR_OUTBOX: __, ...clean } = process.env;
  for (const [old, env] of [[plain, { ...clean, HOME }], [named, { ...clean, HOME, FEED_FILE: named.feed }]]) {
    const p = Bun.spawnSync(["bun", join(CLI, "main.js"), "migrate", "--json"], { env });
    expect([p.exitCode, p.stderr.toString(), JSON.parse(p.stdout.toString())]).toEqual([0, "", expect.objectContaining({ from: old.feed, to: old.file, backup: backupOf(old.dir) })]);
    holdsAll(old);
  }
}, 30_000);

test("--from and --to name another directory, and the report says what stays behind", async () => {
  const old = legacy(), to = join(temp("mig-to-"), "deeper", "new.sqlite3"), { out } = await old.loomr(["migrate", "--from", old.dir, "--to", to]);
  holdsAll({ ...old, file: to });
  expect(out).toContain("! outbox/, orchestrators/, outlines/ and chat/ are still in " + old.dir);
  expect(readdirSync(old.dir)).not.toContain("loomr.db");
  for (const args of [["--from", join(old.dir, "chat/A.json")], ["--to", join(old.dir, "x.json")], ["stray"], ["--rollback", "x", "--from", "y"]]) expect((await refused(old.loomr(["migrate", ...args])))[0]).toBe(2);
});

const REFUSED = {
  "while a server runs on the store": [({ put }) => put("serve.pid", String(process.pid), Date.now()), /^loomr serve is running on .*: stop it, then run loomr migrate again$/],
  "while a live process delivers the queue": [({ put }) => put("notify-queue.jsonl." + process.pid + ".x1.flushing", "{}\n"), /^a live process is still delivering .*\.flushing/],
  "over a database that exists": [({ put }) => put("loomr.db", ""), /loomr\.db already exists: loomr migrate never writes over a store$/],
  "over a database's write-ahead log": [({ put }) => put("loomr.db-wal", ""), /loomr\.db-wal already exists/],
  "without a feed": [({ feed }) => rmSync(feed), /^no feed to migrate at /],
};
for (const [when, [spoil, why]] of Object.entries(REFUSED)) test("it refuses " + when + ", and changes nothing", async () => {
  const old = legacy();
  spoil(old);
  const before = tree(old.dir);
  expect([await refused(old.loomr(["migrate"])), tree(old.dir), readdirSync(old.dir).filter(isAside)]).toEqual([[2, expect.stringMatching(why)], before, []]);
});

test("a queue left by a dead process is moved even when its number now belongs to another program; one a loomr claimed after it started is not", async () => {
  if (process.platform !== "win32") return;
  const other = Bun.spawn(["ping.exe", "-n", "30", "127.0.0.1"], { stdout: "ignore" });
  try {
    const old = legacy();
    old.put("notify-queue.jsonl." + other.pid + ".x2.flushing", "");
    expect(queueHeld(join(old.dir, "notify-queue.jsonl." + other.pid + ".x2.flushing"), other.pid)).toBe(false);
    await old.loomr(["migrate"]);
    holdsAll(old);
  } finally { other.kill(); await other.exited; }
  const dir = temp("mig-claim-"), queue = join(dir, "notify-queue.jsonl"), claim = queue + "." + process.pid + ".x1.flushing";
  writeFileSync(queue, "{}\n"); utimesSync(queue, OLD / 1000, OLD / 1000); renameSync(queue, claim);
  expect([statSync(claim).mtimeMs, queueHeld(claim, process.pid)]).toEqual([OLD, true]);
  const at = Date.now();
  expect([["loomr.exe", at - 5000], ["loom.exe", at], ["feed.exe", at - 1], ["bun.exe", at - 9], ["loomr.exe", at + 60_000], ["bun.exe", at + 60_000], ["chrome.exe", at - 5000], ["notloomr.exe", at - 5000]].map(([name, started]) => holdsQueue({ name, started, claimed: at })))
    .toEqual([true, true, true, true, false, false, false, false]);
}, 30_000);

test("an entry it cannot read stops the migration by name; --allow-skip-bad leaves it behind, listed in the manifest and kept in the backup", async () => {
  const old = legacy(), { dir, feed, file, events, put, notice, loomr } = old, last = makeEvent({ kind: "progress", repo: "app", author: "w1", role: "worker", thread: "A", body: "after the torn line" }, OLD + 3600_000);
  const torn = '{"id":"torn"', odd = JSON.stringify({ ...events[0], id: "odd", kind: "nonsense" }), long = "bot-webhook-state/" + "x".repeat(180) + "-abc.json";
  appendFileSync(feed, torn + "\n" + odd + "\n" + JSON.stringify(last) + "\n");
  put("blobs/" + "0".repeat(64), "not its digest"); put("lead-cursors/web%40t2.json", '{"id":"e1"}'); put(long, "{}"); put("prompts.json", "[1]"); put("notify-queue.jsonl", notice(3) + "\nbroken\n" + notice(4) + "\n");
  const bad = ["feed-v2.jsonl:9", "feed-v2.jsonl:10", "blobs/" + "0".repeat(64), "lead-cursors/web%40t2.json", long, "prompts.json", "notify-queue.jsonl:2"], before = tree(dir);
  const [exit, message] = await refused(loomr(["migrate"]));
  expect([exit, message.startsWith("7 entries of the old store cannot be read, and nothing was changed: feed-v2.jsonl:9 ("), message.includes("; and 2 more. Repair them, or pass --allow-skip-bad"), tree(dir)]).toEqual([1, true, true, before]);
  const { out } = await loomr(["migrate", "--allow-skip-bad"]), backup = backupOf(dir);
  expect(out).toContain("! left behind, unreadable: feed-v2.jsonl:9 (");
  expect(manifestOf(backup).skipped.map((b) => b.item).sort()).toEqual([...bad].sort());
  expect([readEvents(file), rows(file, "SELECT COUNT(*) AS n FROM notify_queue"), rows(file, KV)]).toEqual([[...events, last], [{ n: 4 }], SETTINGS.filter((s) => s.key !== "prompts")]);
  expect(readFileSync(join(backup, "feed-v2.jsonl"), "utf8")).toContain(torn + "\n" + odd);
});

test("an event repeated in the feed is kept once, as every reader saw it, and a body that was already lost is reported", async () => {
  const old = legacy(), { dir, feed, file, events, loomr } = old;
  appendFileSync(feed, JSON.stringify({ ...events[1], title: "Beta again" }) + "\n" + JSON.stringify({ ...events[1], id: "other-id" }) + "\n");
  rmSync(join(dir, "blobs", sha256(BIG)));
  const { out } = await loomr(["migrate"]), { repeats, missing_blobs } = manifestOf(backupOf(dir));
  expect([repeats, missing_blobs]).toEqual([[{ item: "feed-v2.jsonl:9", id: events[1].id }, { item: "feed-v2.jsonl:10", id: "other-id" }], [{ id: events[0].id, sha256: sha256(BIG) }]]);
  expect(readEvents(file)).toEqual(events);
  expect(out).toContain("note: 2 repeated events that every reader already ignored");
  expect(out).toContain("! 1 event had lost its full body before this migration");
});

function whileProving(act) {
  const query = Database.prototype.query;
  let done = false;
  return spyOn(Database.prototype, "query").mockImplementation(function (sql) { if (!done && sql === "PRAGMA integrity_check") { done = true; act(this.filename); } return query.call(this, sql); });
}
const sql = (text) => (staging) => { const db = new Database(staging); db.run(text); db.close(); };
const DAMAGE = {
  "an event reads differently": [sql("UPDATE events SET payload = replace(payload, 'Beta', 'Bets') WHERE seq = 2"), /events: row 2 differs from the old store$/],
  "an event is gone": [sql("DELETE FROM events WHERE seq = 8"), /events: 7 stored, 8 read$/],
  "the sequence has a hole": [sql("UPDATE events SET seq = 90 WHERE seq = 8"), /events: seq runs 1\.\.90, not 1\.\.8$/],
  "the sequence starts elsewhere": [sql("UPDATE events SET seq = 0 WHERE seq = 1"), /events: seq runs 0\.\.8, not 1\.\.8$/],
  "an index disagrees with its table": [(staging) => { const db = new Database(staging, { readonly: true }), { page } = db.query("SELECT rootpage AS page FROM sqlite_master WHERE name = 'idx_events_repo'").get(); db.close(); const bytes = readFileSync(staging); bytes[bytes.lastIndexOf("web", page * 4096)] ^= 1; writeFileSync(staging, bytes); }, /integrity_check: .*idx_events_repo/],
  "a body is not its digest's": [sql("UPDATE blobs SET body = 'x'"), /blobs: row 1 differs/],
  "a setting reads differently": [sql("UPDATE kv SET value = '1' WHERE ns = 'breaker'"), /kv: row 1 differs/],
  "a notice is gone": [sql("DELETE FROM notify_queue WHERE id = 1"), /notify_queue: 3 stored, 4 read$/],
  "a thread is not what its events fold to": [sql("UPDATE threads SET snapshot = '{}' WHERE thread = 'B'"), /threads: row 2 differs/],
  "a page is damaged": [(staging) => { const bytes = readFileSync(staging); bytes.fill(0xff, 4096 * 2, 4096 * 6); writeFileSync(staging, bytes); }, /malformed|integrity_check/],
};
for (const [when, [damage, why]] of Object.entries(DAMAGE)) test("the staging copy is refused when " + when + ", and the old store stays as it was", () => {
  const { dir, feed } = legacy(), before = tree(dir), spy = whileProving(damage);
  try { expect(refusal(() => migrate({ feed }))).toEqual([1, expect.stringMatching(why)]); } finally { spy.mockRestore(); }
  expect([tree(dir), readdirSync(dir).filter(isAside)]).toEqual([before, []]);
  expect(refusal(() => migrate({ feed }))).toBe(null);
});

test("a write to the old store during the migration stops it, and is still there after", () => {
  const late = '{"late":true}\n', whole = readFileSync, text = (path) => whole(path, "utf8");
  const early = legacy(), spy = whileProving(() => appendFileSync(early.feed, late)), was = text(early.feed), before = tree(early.dir);
  try { expect(refusal(() => migrate({ feed: early.feed }))).toEqual([1, expect.stringContaining("feed-v2.jsonl changed meanwhile: something still writes the old store")]); } finally { spy.mockRestore(); }
  const moving = legacy(), wasMoving = text(moving.feed), beforeMoving = tree(moving.dir);
  expect(refusal(() => migrate({ feed: moving.feed, move: (a, b) => { renameSync(a, b); if (a === moving.feed) appendFileSync(b, late); } }))).toEqual([1, expect.stringContaining("feed-v2.jsonl was written while it moved")]);
  for (const [{ dir, feed }, old, then] of [[early, was, before], [moving, wasMoving, beforeMoving]]) {
    expect(text(feed)).toBe(old + late);
    expect([{ ...tree(dir), "feed-v2.jsonl": 0 }, readdirSync(dir).filter(isAside)]).toEqual([{ ...then, "feed-v2.jsonl": 0 }, []]);
  }
});

const failing = (at, act) => { let n = 0; return (a, b) => { if (n++ === at) act(); renameSync(a, b); }; };
test("a failure at any step of the swap puts every old file back and leaves no database", () => {
  const { dir, feed } = legacy(), before = tree(dir);
  let step = 0;
  for (; ; step++) {
    const why = refusal(() => migrate({ feed, move: failing(step, () => { throw new Error("disk full"); }) }));
    if (!why) break;
    expect([step, why, tree(dir), readdirSync(dir).filter(isAside)]).toEqual([step, [1, "the migration failed and the old store is as it was: disk full"], before, []]);
  }
  expect(step).toBe(manifestOf(backupOf(dir)).items.length);
});

test("a migration killed halfway is named by the next one, and --rollback restores every old file", async () => {
  const path = join(temp("mig-script-"), "run.js");
  writeFileSync(path, `import { renameSync } from "node:fs"; import { migrate } from ${JSON.stringify(join(CLI, "migrate.js"))};\nlet n = 0; migrate({ feed: process.argv[2], move: (a, b) => { if (n++ === Number(process.argv[3])) process.kill(process.pid, "SIGKILL"); renameSync(a, b); } });`);
  for (const step of [0, 1, 6, 15]) {
    const old = legacy(), { dir, feed, loomr } = old, before = tree(dir);
    expect(Bun.spawnSync(["bun", path, feed, String(step)]).signalCode).toBe("SIGKILL");
    const backup = backupOf(dir), halfway = tree(dir);
    expect(manifestOf(backup).status).toBe("moving");
    expect([await refused(loomr(["migrate"])), tree(dir)]).toEqual([[2, "an earlier migration stopped halfway: run loomr migrate --rollback " + backup + ", then loomr migrate again"], halfway]);
    await loomr(["migrate", "--rollback", backup]);
    expect([step, tree(dir)]).toEqual([step, before]);
    migrate({ feed, now: Date.now() + 5000 });
    holdsAll(old);
  }
}, 30_000);

test("--rollback puts every old file back byte for byte, and keeps the database beside them with what was written since", async () => {
  const old = legacy(), { dir, feed, events, loomr } = old, before = tree(dir);
  await loomr(["migrate"]);
  const backup = backupOf(dir);
  await loomr(["reply", "A", "--kind", "progress", "only in the database"]);
  const { out } = await loomr(["migrate", "--rollback", backup]);
  expect(tree(dir)).toEqual(before);
  const aside = join(dir, readdirSync(dir).find((name) => /^loomr\.db\.rolled-back-\w+$/.test(name))), copy = join(temp("mig-aside-"), "loomr.db");
  expect(out.split("\n").slice(0, 2)).toEqual(["restored 16 items in " + dir, "the database is kept as " + aside + " with 1 event written since the migration, which " + feed + " does not have"]);
  copyFileSync(aside, copy);
  expect(readEvents(copy).map((e) => e.body).slice(events.length)).toEqual(["only in the database"]);
  expect(manifestOf(backup)).toMatchObject({ status: "rolled_back", aside, written_since: 1 });
  expect(await refused(loomr(["migrate", "--rollback", backup]))).toEqual([2, backup + " was rolled back already"]);
  migrate({ feed, now: Date.now() + 5000 });
  holdsAll(old);
});

const SINCE = { kind: "progress", repo: "app", author: "w1", role: "worker", thread: "A", body: "since" };
const stops = (step) => failing(step, () => { throw new Error("disk full"); }), HALFWAY = [1, "the rollback stopped halfway (disk full): fix that, then run it again"];
const databases = (dir) => readdirSync(dir).filter((name) => name.startsWith("loomr.db")).map((name) => join(dir, name));
function setAside(aside, tails = ["", "-wal"]) {
  const copy = join(temp("mig-aside-"), "loomr.db");
  for (const tail of tails) if (databases(dirname(aside)).includes(aside + tail)) copyFileSync(aside + tail, copy + tail);
  return readEvents(copy).at(-1).body;
}
function writtenThenKilled(file) {
  const path = join(temp("mig-writer-"), "run.js");
  writeFileSync(path, `import { appendEvents, makeEvent } from ${JSON.stringify(join(CLI, "ledger.js"))};\nappendEvents(process.argv[2], () => [makeEvent(${JSON.stringify(SINCE)})]); process.kill(process.pid, "SIGKILL");`);
  return [Bun.spawnSync(["bun", path, file]).signalCode, statSync(file + "-wal").size > 0];
}
test("a rollback that stops at any step is finished by running it again, and the database it set aside is whole", () => {
  let step = 0;
  for (; ; step++) {
    const { dir, feed, file } = legacy(), before = tree(dir), { backup } = migrate({ feed });
    seed(file, makeEvent(SINCE));
    const why = refusal(() => rollback({ backup, move: stops(step) }));
    if (!why) break;
    const { aside, restored, written_since } = rollback({ backup });
    expect([step, why, tree(dir), restored.length, written_since, databases(dir).filter((path) => !path.startsWith(aside)), setAside(aside)]).toEqual([step, HALFWAY, before, 16, 1, [], "since"]);
  }
  expect(step).toBeGreaterThan(16);
}, 30_000);

test("a rollback folds the write-ahead log of a killed process into the database it sets aside, also while another one has it open", () => {
  const { dir, feed, file } = legacy(), before = tree(dir), { backup } = migrate({ feed });
  expect(writtenThenKilled(file)).toEqual(["SIGKILL", true]);
  const idle = new Database(file, { readonly: true });
  idle.query("SELECT COUNT(*) FROM events").get();
  const { aside, written_since } = rollback({ backup });
  idle.close();
  expect([tree(dir), written_since, setAside(aside, [""])]).toEqual([before, 1, "since"]);
});

test("a rollback while a process still reads an older view of the database keeps the write-ahead log with it, even if it stops between the two", () => {
  const { dir, feed, file } = legacy(), before = tree(dir), { backup } = migrate({ feed });
  expect(writtenThenKilled(file)).toEqual(["SIGKILL", true]);
  const reader = new Database(file, { readonly: true });
  reader.run("BEGIN");
  reader.query("SELECT COUNT(*) FROM events").get();
  expect(writtenThenKilled(file)).toEqual(["SIGKILL", true]);
  expect([refusal(() => rollback({ backup, move: stops(1) })), statSync(file + "-wal").size > 0]).toEqual([HALFWAY, true]);
  reader.close();
  const { aside, written_since } = rollback({ backup });
  expect([tree(dir), written_since, databases(dir).filter((path) => !path.startsWith(aside)), setAside(aside)]).toEqual([before, 2, [], "since"]);
});

const STUCK = {
  "while a server runs": [({ put }) => put("serve.pid", String(process.pid), Date.now()), /^loomr serve is running on .*: stop it, then roll back$/],
  "when an old file exists again": [({ feed }) => writeFileSync(feed, "{}\n"), /feed-v2\.jsonl exists again, and the rollback would write over it: move it away first$/],
  "when a backed-up file changed": [(_, backup) => appendFileSync(join(backup, "feed-v2.jsonl"), "x"), /feed-v2\.jsonl changed since the migration/],
  "when a backed-up file is gone": [(_, backup) => rmSync(join(backup, "prompts.json")), /^prompts\.json is in neither /],
  "without its manifest": [(_, backup) => rmSync(join(backup, "MANIFEST.json")), /^--rollback takes the backup directory loomr migrate printed/],
  "when a new database appeared after it stopped halfway": [({ put }, backup) => { refusal(() => rollback({ backup, move: stops(1) })); put("loomr.db", ""); }, /loomr\.db exists again, and an earlier rollback already moved the migrated one to .*: move it away first$/],
};
for (const [when, [spoil, why]] of Object.entries(STUCK)) test("--rollback refuses " + when + ", and moves nothing", () => {
  const old = legacy(), { backup } = migrate({ feed: old.feed });
  spoil(old, backup);
  const before = [tree(old.dir), tree(backup)];
  expect(refusal(() => rollback({ backup }))).toEqual([2, expect.stringMatching(why)]);
  expect([tree(old.dir), tree(backup)]).toEqual(before);
});
