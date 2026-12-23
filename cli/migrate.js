import { Database } from "bun:sqlite";
import { chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { checkEvent, sha256 } from "./ledger.js";
import { closeDb, fail, insertEvent, pidDead, rebuild, stageStore, storePath, writeTx, Exit, LEGACY_FEED, STORE_FILE } from "./db.js";
import { serveAlive } from "./notify-queue.js";
import { validatePrompts } from "./prompts.js";
import { foldThreads } from "../core/ledger.js";
import { isObj, oneLine } from "../core/view.js";

const MANIFEST = "MANIFEST.json", TAILS = ["", "-wal", "-shm"], SHA = /^[0-9a-f]{64}$/;
const KEYED = { "lead-cursors": "lead_cursor", "worker-watchdog": "watchdog", "guard-stop-breaker": "breaker", "bot-webhook-state": "webhook_state", "workspace-dirs": "workspace_dir" };
const asObject = (value) => { if (!isObj(value)) throw new Error("not a JSON object"); };
const SINGLE = [["prompts.json", "prompts", validatePrompts], ["update-check.json", "update-check", asObject]], LAUNCHED = "observe-launched.json", QUEUE = "notify-queue.jsonl";
const CLAIMED = /^notify-queue\.jsonl\.(\d+)\.(?:[a-z0-9]+\.)?flushing$/, BESIDE = /^(?:prompts|update-check|observe-launched)\.json(?:\..+)?$/;
const PLAIN = new Set(["blobs", ...Object.keys(KEYED), QUEUE, "reconcile.lock", "workspace.lock"]), OUTLINE_LOCK = "outlines/.lock", BACKUP = "backup-pre-sqlite-";

const there = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const namesIn = (dir) => (there(dir) ? readdirSync(dir).sort() : []);
const stamp = (now) => new Date(now).toISOString().replace(/[-:]|\.\d+/g, "");
const syncFile = (path, flags) => { const fd = openSync(path, flags); try { fsyncSync(fd); } finally { closeSync(fd); } };
// Windows opens no directory for flushing (EPERM); NTFS journals the rename itself, and the manifest says where a cut-short move stands.
const syncDir = (dir) => { if (process.platform !== "win32") syncFile(dir, "r"); };
const count = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

function seal(path) {
  const hash = new Bun.CryptoHasher("sha256");
  let files = 0, bytes = 0;
  const walk = (at, rel) => {
    const st = lstatSync(at);
    if (st.isDirectory()) { hash.update("dir " + rel + "\0"); for (const name of namesIn(at)) walk(join(at, name), rel + "/" + name); return; }
    const data = st.isSymbolicLink() ? Buffer.from(readlinkSync(at)) : readFileSync(at);
    hash.update((st.isSymbolicLink() ? "link " : "file ") + rel + "\0" + data.length + "\0");
    hash.update(data);
    files++; bytes += data.length;
  };
  walk(path, "");
  return { files, bytes, sha256: hash.digest("hex") };
}

const readManifest = (backup) => { try { return JSON.parse(readFileSync(join(backup, MANIFEST), "utf8")); } catch { return null; } };
function pathsOf({ from, to, feed }) {
  const given = resolve(from ?? (feed.endsWith(".jsonl") ? feed : dirname(feed))), source = statSync(given, { throwIfNoEntry: false })?.isDirectory() ? join(given, LEGACY_FEED) : given;
  if (!source.endsWith(".jsonl")) fail("--from takes the store's directory or its .jsonl feed, not " + given);
  return { dir: dirname(source), source, target: storePath(to ?? (from === undefined && !feed.endsWith(".jsonl") ? feed : join(dirname(source), STORE_FILE))) };
}
function preflight({ dir, source, target }) {
  for (const at of new Set([dir, dirname(target)])) if (serveAlive(join(at, LEGACY_FEED))) fail("loomr serve is running on " + at + ": stop it, then run loomr migrate again");
  const halfway = namesIn(dir).find((name) => name.startsWith(BACKUP) && readManifest(join(dir, name))?.status === "moving");
  if (halfway) fail("an earlier migration stopped halfway: run loomr migrate --rollback " + join(dir, halfway) + ", then loomr migrate again");
  const taken = TAILS.map((tail) => target + tail).find(there);
  if (taken) fail(taken + " already exists: loomr migrate never writes over a store");
  if (!there(source)) fail("no feed to migrate at " + source);
  const held = namesIn(dir).find((name) => { const pid = Number(CLAIMED.exec(name)?.[1] ?? 0); return pid > 0 && !pidDead(pid); });
  if (held) fail("a live process is still delivering " + join(dir, held) + ": wait for it to end, then run loomr migrate again");
}

const cutName = (stem) => stem.length > 181 && stem[180] === "-";
const OWN_KEY = { workspace_dir: (v) => v.repo, watchdog: (v) => String(v.terminal ?? "").replace(/^hc:/, "") };
function keyOf(ns, stem, value) {
  const key = OWN_KEY[ns] ? OWN_KEY[ns](value) : cutName(stem) ? null : decodeURIComponent(stem);
  if (typeof key !== "string" || !key) throw new Error("its key cannot be read back from the file name");
  return key;
}
function versionOf(ns, value) {
  if (ns !== "lead_cursor") return 1;
  if (!Number.isInteger(value.n) || value.n < 0) throw new Error("the cursor has no event count");
  return value.n;
}

function readLegacy({ dir, source }) {
  const plan = { events: [], blobs: [], rows: [], queue: [], bad: [], repeats: [], missing: [] };
  const lines = (name, take) => { for (const [i, line] of readFileSync(join(dir, name), "utf8").split("\n").entries()) if (line) try { take(line, i + 1); } catch (e) { plan.bad.push({ item: name + ":" + (i + 1), why: oneLine(e.message) }); } };
  const json = (name, take, check = asObject) => { const path = join(dir, name); try { const value = JSON.parse(readFileSync(path, "utf8")); check(value); take(value, Math.trunc(statSync(path).mtimeMs)); } catch (e) { plan.bad.push({ item: name, why: oneLine(e.message) }); } };
  const row = (ns, key, value, at, version = 1) => plan.rows.push({ ns, key, value: JSON.stringify(value), version, at });

  const ids = new Set(), keys = new Set(), feed = basename(source);
  lines(feed, (line, at) => {
    const e = checkEvent(JSON.parse(line));
    if (ids.has(e.id) || (e.idempotency_key && keys.has(e.idempotency_key))) { plan.repeats.push({ item: feed + ":" + at, id: e.id }); return; }
    ids.add(e.id);
    if (e.idempotency_key) keys.add(e.idempotency_key);
    plan.events.push(e);
  });
  const shas = new Set();
  for (const name of namesIn(join(dir, "blobs")).filter((n) => SHA.test(n))) {
    const body = readFileSync(join(dir, "blobs", name), "utf8");
    if (sha256(body) === name) { shas.add(name); plan.blobs.push({ sha: name, body }); }
    else plan.bad.push({ item: "blobs/" + name, why: "does not match its sha256" });
  }
  for (const e of plan.events) if (e.body_ref && !shas.has(e.body_ref.sha256)) plan.missing.push({ id: e.id, sha256: e.body_ref.sha256 });
  for (const [folder, ns] of Object.entries(KEYED)) for (const name of namesIn(join(dir, folder)).filter((n) => n.endsWith(".json")))
    json(folder + "/" + name, (value, at) => row(ns, keyOf(ns, name.slice(0, -5), value), value, at, versionOf(ns, value)));
  for (const [name, key, check] of SINGLE) if (there(join(dir, name))) json(name, (value, at) => row("meta", key, value, at), check);
  if (there(join(dir, LAUNCHED))) json(LAUNCHED, (value, at) => { for (const [key, since] of Object.entries(value)) row("observe_launched", key, since, at); });
  const claims = namesIn(dir).filter((n) => CLAIMED.test(n)).map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs })).sort((a, b) => a.at - b.at).map((c) => c.name);
  for (const name of [...claims, QUEUE]) if (there(join(dir, name))) {
    const at = new Date(statSync(join(dir, name)).mtimeMs).toISOString();
    lines(name, (line) => { const item = JSON.parse(line); asObject(item); plan.queue.push({ payload: JSON.stringify(item), at: typeof item.ts === "string" ? item.ts : at }); });
  }
  return plan;
}
const legacyItems = ({ dir, source }) => [...namesIn(dir).filter((n) => PLAIN.has(n) || BESIDE.test(n) || CLAIMED.test(n) || n === basename(source)), ...(there(join(dir, OUTLINE_LOCK)) ? [OUTLINE_LOCK] : [])];

const EVENTS = "SELECT payload FROM events ORDER BY seq", BLOBS = "SELECT sha, body FROM blobs ORDER BY sha", ROWS = "SELECT ns, key, value, version, updated_at AS at FROM kv ORDER BY ns, key", QUEUED = "SELECT payload, enqueued_at AS at FROM notify_queue ORDER BY id";
function build(staging, { events, blobs, rows, queue }) {
  const db = stageStore(staging);
  try {
    writeTx(db, () => {
      for (const e of events) insertEvent(db, e);
      for (const { sha, body } of blobs) db.query("INSERT INTO blobs(sha, body) VALUES (?, ?)").run(sha, body);
      for (const r of rows) db.query("INSERT INTO kv(ns, key, value, version, updated_at) VALUES (?, ?, ?, ?, ?)").run(r.ns, r.key, r.value, r.version, r.at);
      for (const q of queue) db.query("INSERT INTO notify_queue(payload, enqueued_at) VALUES (?, ?)").run(q.payload, q.at);
      rebuild(db);
    });
    if (db.query("PRAGMA wal_checkpoint(TRUNCATE)").get().busy) throw new Error("its write-ahead log could not be folded in");
  } finally { db.close(); }
}
function prove(staging, { events, blobs, rows, queue }) {
  const db = new Database(staging, { readonly: true });
  const same = (what, got, want) => { if (got.length !== want.length) throw new Error(what + ": " + got.length + " stored, " + want.length + " read"); const at = got.findIndex((g, i) => g !== want[i]); if (at >= 0) throw new Error(what + ": row " + (at + 1) + " differs from the old store"); };
  const byKey = (a, b) => (a.ns + "\0" + a.key < b.ns + "\0" + b.key ? -1 : 1);
  try {
    const health = db.query("PRAGMA integrity_check").values().flat().join("; ");
    if (health !== "ok") throw new Error("integrity_check: " + health);
    const stored = db.query(EVENTS).values().flat(), seqs = db.query("SELECT COALESCE(MIN(seq), 1) AS first, COALESCE(MAX(seq), 0) AS last FROM events").get();
    same("events", stored, events.map((e) => JSON.stringify(e)));
    if (seqs.first !== 1 || seqs.last !== events.length) throw new Error("events: seq runs " + seqs.first + ".." + seqs.last + ", not 1.." + events.length);
    same("blobs", db.query(BLOBS).all().map((b) => (sha256(b.body) === b.sha ? b.sha : b.sha + " is damaged")), blobs.map((b) => b.sha));
    same("kv", db.query(ROWS).all().sort(byKey).map((r) => JSON.stringify(r)), [...rows].sort(byKey).map(({ ns, key, value, version, at }) => JSON.stringify({ ns, key, value, version, at })));
    same("notify_queue", db.query(QUEUED).all().map((q) => JSON.stringify(q)), queue.map((q) => JSON.stringify(q)));
    const threads = db.query("SELECT snapshot FROM threads ORDER BY rowid").values().flat();
    same("threads", threads, foldThreads(stored.map((payload) => JSON.parse(payload))).map((t) => JSON.stringify(t)));
    return threads.length;
  } finally { db.close(); }
}
const scrap = (path) => { for (const tail of TAILS) rmSync(path + tail, { force: true }); };
function stagingFor(target) {
  const prefix = basename(target) + ".staging.";
  for (const name of namesIn(dirname(target)).filter((n) => n.startsWith(prefix))) if (pidDead(Number.parseInt(name.slice(prefix.length), 10) || 0)) rmSync(join(dirname(target), name), { force: true });
  return target + ".staging." + process.pid;
}

function saveManifest(backup, manifest) {
  const path = join(backup, MANIFEST), next = path + ".next";
  writeFileSync(next, JSON.stringify(manifest, null, 2) + "\n");
  syncFile(next, "r+"); // Windows flushes only through a handle that may write
  renameSync(next, path);
  syncDir(backup);
}
function changedSince(dir, items) { return items.find((item) => !there(join(dir, item.name)) || seal(join(dir, item.name)).sha256 !== item.sha256)?.name; }
function dropBackup(backup) {
  for (const name of [MANIFEST, MANIFEST + ".next"]) rmSync(join(backup, name), { force: true });
  if (there(join(backup, "outlines"))) rmdirSync(join(backup, "outlines"));
  rmdirSync(backup);
}
function cutOver({ dir, target, staging, manifest, move }) {
  const { items } = manifest, backup = join(dir, BACKUP + stamp(Date.parse(manifest.created_at))), moved = [];
  mkdirSync(backup);
  let swapped = false;
  try {
    saveManifest(backup, { ...manifest, status: "moving" });
    linkSync(staging, target);
    swapped = true;
    unlinkSync(staging);
    syncDir(dirname(target));
    for (const { name } of items) {
      mkdirSync(dirname(join(backup, name)), { recursive: true });
      move(join(dir, name), join(backup, name));
      moved.push(name);
    }
    const late = changedSince(backup, items);
    if (late) throw new Error(late + " was written while it moved");
    syncDir(dir);
    saveManifest(backup, { ...manifest, status: "committed" });
  } catch (e) {
    try {
      for (const name of moved.reverse()) renameSync(join(backup, name), join(dir, name));
      if (swapped) scrap(target);
      dropBackup(backup);
    } catch (stuck) { throw new Exit(1, "the migration failed (" + e.message + "), and so did putting the old files back (" + stuck.message + "): fix that, then run loomr migrate --rollback " + backup); }
    throw e;
  }
  return backup;
}

const listed = (rows, line) => rows.slice(0, 5).map(line).join("; ") + (rows.length > 5 ? "; and " + (rows.length - 5) + " more" : "");
export function migrate({ from, to, feed, allowSkipBad = false, now = Date.now(), move = renameSync }) {
  const paths = pathsOf({ from, to, feed }), { dir, source, target } = paths;
  preflight(paths);
  const items = legacyItems(paths).map((name) => ({ name, ...seal(join(dir, name)) })), plan = readLegacy(paths);
  if (plan.bad.length && !allowSkipBad) throw new Exit(1, count(plan.bad.length, "entry", "entries") + " of the old store cannot be read, and nothing was changed: " + listed(plan.bad, (b) => b.item + " (" + b.why + ")") + ". Repair them, or pass --allow-skip-bad to leave them behind in the backup");
  mkdirSync(dirname(target), { recursive: true });
  const staging = stagingFor(target);
  try {
    build(staging, plan);
    chmodSync(staging, statSync(source).mode & 0o666);
    const threads = prove(staging, plan);
    for (const tail of TAILS.slice(1)) rmSync(staging + tail, { force: true });
    const late = changedSince(dir, items);
    if (late) throw new Error(join(dir, late) + " changed meanwhile: something still writes the old store. Stop it, then run loomr migrate again");
    const counts = { events: plan.events.length, threads, blobs: plan.blobs.length, kv: plan.rows.length, notices: plan.queue.length };
    const manifest = { version: 1, created_at: new Date(now).toISOString(), from: dir, feed: basename(source), to: target, counts, skipped: plan.bad, repeats: plan.repeats, missing_blobs: plan.missing, items };
    return { from: source, to: target, backup: cutOver({ dir, target, staging, manifest, move }), counts, skipped: plan.bad, repeats: plan.repeats, missing_blobs: plan.missing };
  } catch (e) { throw e instanceof Exit ? e : new Exit(1, "the migration failed and the old store is as it was: " + e.message); }
  finally { scrap(staging); }
}

function foldIn(target, events) {
  let db = null;
  try {
    db = new Database(target, { readwrite: true, create: false });
    db.run("PRAGMA busy_timeout = 1000");
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    return db.query("SELECT COUNT(*) AS n FROM events").get().n - events;
  } catch { return null; } finally { db?.close(); closeDb(target); }
}
export function rollback({ backup, now = Date.now(), move = renameSync }) {
  const at = resolve(backup), manifest = readManifest(at) ?? fail("--rollback takes the backup directory loomr migrate printed, and " + join(at, MANIFEST) + " cannot be read");
  const { status, from: dir, to: target, items, counts } = manifest;
  if (status !== "committed" && status !== "moving") fail(at + " was rolled back already");
  for (const home of new Set([dir, dirname(target)])) if (serveAlive(join(home, LEGACY_FEED))) fail("loomr serve is running on " + home + ": stop it, then roll back");
  const held = items.filter(({ name }) => there(join(at, name)));
  for (const { name } of items) {
    if (there(join(at, name)) ? there(join(dir, name)) : !there(join(dir, name))) fail(there(join(dir, name)) ? join(dir, name) + " exists again, and the rollback would write over it: move it away first" : name + " is in neither " + at + " nor " + dir);
  }
  const late = changedSince(at, held);
  if (late) fail(join(at, late) + " changed since the migration (its sha256 is not the manifest's): nothing was moved");
  const aside = manifest.aside ?? (TAILS.some((tail) => there(target + tail)) ? target + ".rolled-back-" + stamp(now) : null);
  if (aside && TAILS.some((tail) => there(target + tail) && there(aside + tail))) fail(manifest.aside ? target + " exists again, and an earlier rollback already moved the migrated one to " + aside + ": move it away first" : aside + " already exists: run the rollback again in a second");
  const since = there(target) ? foldIn(target, counts.events) : manifest.written_since ?? null;
  try {
    saveManifest(at, { ...manifest, aside, written_since: since });
    if (aside) for (const tail of TAILS) if (there(target + tail)) move(target + tail, aside + tail);
    for (const { name } of held) { mkdirSync(dirname(join(dir, name)), { recursive: true }); move(join(at, name), join(dir, name)); }
    syncDir(dir);
    saveManifest(at, { ...manifest, status: "rolled_back", rolled_back_at: new Date(now).toISOString(), aside, written_since: since });
  } catch (e) { throw new Exit(1, "the rollback stopped halfway (" + e.message + "): fix that, then run it again"); }
  return { restored: items.map((i) => i.name), dir, feed: join(dir, manifest.feed), aside, written_since: since };
}

export function formatMigration({ from, to, backup, counts: c, skipped, repeats, missing_blobs: missing }) {
  return ["migrated " + [count(c.events, "event"), count(c.threads, "thread"), count(c.blobs, "blob"), count(c.kv, "setting"), count(c.notices, "queued notice")].join(", ") + " into " + to,
    "the old store is in " + backup + " (loomr migrate --rollback " + backup + " puts it back)",
    skipped.length && "! left behind, unreadable: " + listed(skipped, (b) => b.item + " (" + b.why + ")"),
    repeats.length && "note: " + count(repeats.length, "repeated event") + " that every reader already ignored: " + listed(repeats, (r) => r.item + " " + r.id),
    missing.length && "! " + count(missing.length, "event") + " had lost its full body before this migration, and keeps its preview: " + listed(missing, (m) => m.id),
    dirname(from) !== dirname(to) && "! outbox/, orchestrators/, outlines/ and chat/ are still in " + dirname(from) + ": move them beside " + to,
    "next: start loomr serve. A worker launched before this still has FEED_FILE=" + from + " in its environment: its replies go through its outbox as before, and to read a thread it runs FEED_FILE=" + to + " loomr show <T>"].filter(Boolean).join("\n") + "\n";
}
export function formatRollback({ restored, dir, feed, aside, written_since: since }) {
  return ["restored " + count(restored.length, "item") + " in " + dir,
    aside && "the database is kept as " + aside + (since === null ? "; what it holds since the migration could not be counted" : since ? " with " + count(since, "event") + " written since the migration, which " + feed + " does not have" : "; nothing was written to it since the migration"),
    "next: install the loomr release that reads " + basename(feed) + ", then start loomr serve"].filter(Boolean).join("\n") + "\n";
}
