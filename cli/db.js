import { Database, constants } from "bun:sqlite";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir, uptime } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { advance, foldLedger, shortHead, FOLD_VERSION } from "../core/ledger.js";

export class Exit extends Error { constructor(code, message, usage = false) { super(message); this.exit = code; this.usage = usage; } }
export const fail = (m) => { throw new Exit(2, m); };
export const usage = (m) => { throw new Exit(2, m, true); };

export const homeOf = (env) => (process.platform === "win32" ? env.HOME || env.USERPROFILE || homedir() : env.HOME);
export const STORE_FILE = "loomr.db", DEFAULT_FILE = homeOf(process.env) + "/loomr/.state/" + STORE_FILE, LEGACY_FEED = "feed-v2.jsonl", SCHEMA_VERSION = "2";
const STORE_NAME = /\.(db|sqlite|sqlite3)$/, OPEN_MAX = 16, WAL_TRIES = 10, WAL_WAIT_MS = 50;
const READ_ONLY = constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI, NO_INDEX = /^SQLITE_(CANTOPEN|READONLY)/;

const EVENTS_FTS_SQL = "CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(title, dead_ends, body, content='', tokenize='unicode61')";

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, ts TEXT NOT NULL, thread TEXT, repo TEXT NOT NULL, kind TEXT NOT NULL, role TEXT NOT NULL, idempotency_key TEXT, payload TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_events_thread ON events(thread, seq)",
  "CREATE INDEX IF NOT EXISTS idx_events_repo ON events(repo, seq)",
  "CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind, seq)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_events_idem ON events(idempotency_key) WHERE idempotency_key IS NOT NULL",
  "CREATE TABLE IF NOT EXISTS blobs(sha TEXT PRIMARY KEY, body TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS threads_raw(thread TEXT PRIMARY KEY, repo TEXT NOT NULL, data TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_threads_raw_head ON threads_raw(repo, substr(json_extract(data, '$.evidence_head'), 1, 7))",
  "CREATE INDEX IF NOT EXISTS idx_threads_raw_parent ON threads_raw(json_extract(data, '$.parent_thread'))",
  "CREATE TABLE IF NOT EXISTS threads(thread TEXT PRIMARY KEY, repo TEXT NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL, last_seq INTEGER NOT NULL, retired INTEGER NOT NULL, blocked_kind TEXT, verified INTEGER NOT NULL, observing INTEGER NOT NULL, snapshot TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_threads_repo_status ON threads(repo, retired, status, updated)",
  "CREATE TABLE IF NOT EXISTS verifies(seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, repo TEXT NOT NULL, thread TEXT, head TEXT NOT NULL, short_head TEXT NOT NULL, exit INTEGER NOT NULL, ts TEXT NOT NULL, cmd TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_verifies_repo_short ON verifies(repo, thread, short_head, seq)",
  "CREATE TABLE IF NOT EXISTS seats(thread TEXT NOT NULL, attempt TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(thread, attempt))",
  "CREATE TABLE IF NOT EXISTS kv(ns TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY(ns, key))",
  "CREATE TABLE IF NOT EXISTS notify_queue(id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed')) DEFAULT 'pending', claim_owner_pid INTEGER, claim_token TEXT, claimed_at INTEGER, enqueued_at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_notify_state ON notify_queue(state, id)",
  "CREATE TABLE IF NOT EXISTS locks(name TEXT PRIMARY KEY, owner_pid INTEGER NOT NULL, token TEXT NOT NULL, acquired_at INTEGER NOT NULL)",
  EVENTS_FTS_SQL,
];

const HAN_RUN = /\p{Script=Han}+/gu;
const FTS_TOKEN = /[\p{L}\p{N}\p{M}]+/gu;
const HEX_PREFIX = /^[0-9a-f]{7,}$/i;
const SNIPPET_MAX = 140;

export function cjk2gram(s) {
  return String(s ?? "").toLowerCase().replace(HAN_RUN, (run) => {
    const chars = [...run];
    if (chars.length < 2) return " " + run + " ";
    const grams = [];
    for (let i = 0; i < chars.length - 1; i++) grams.push(chars[i] + chars[i + 1]);
    return " " + grams.join(" ") + " ";
  }).replace(/\s+/g, " ").trim();
}

export function buildFtsQuery(raw) {
  const text = cjk2gram(raw);
  if (!text) return "";
  const tokens = text.split(/\s+/).filter(Boolean);
  return tokens.length ? tokens.map((t) => '"' + t.replaceAll('"', '""') + '"').join(" ") : "";
}

export const hasEventsFts = (db) => Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events_fts'").get());

export function storePath(path) {
  const file = resolve(path);
  if (STORE_NAME.test(file)) return file;
  const moved = join(dirname(file), STORE_FILE);
  return fail("the store is one SQLite file named *.db, *.sqlite or *.sqlite3, not " + path + ": " + (existsSync(moved) ? "that feed was migrated, set FEED_FILE=" + moved : "move a JSONL feed over once with loomr migrate"));
}
const inode = (path) => { const st = statSync(path, { throwIfNoEntry: false }); return st ? st.dev + ":" + st.ino : null; };
const refuseUnmigrated = (file) => { if (existsSync(join(dirname(file), LEGACY_FEED))) fail(dirname(file) + " still holds " + LEGACY_FEED + " and no " + basename(file) + ": stop loomr serve, then run loomr migrate"); };

const settled = (out) => {
  if (typeof out?.then !== "function") return out;
  Promise.resolve(out).catch(() => {});
  throw new TypeError("a transaction is synchronous: finish every await before it opens");
};
export const writeTx = (db, fn) => db.transaction(() => settled(fn())).immediate();

const metaOf = (db) => (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() ? Object.fromEntries(db.query("SELECT key, value FROM meta").values()) : null);
const setMeta = (db, key, value) => db.query("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
const foldNumber = (v) => (/^\d+$/.test(v ?? "") ? Number(v) : 0);
const refuseNewerFold = (fold, store = "this store") => {
  if (foldNumber(fold) > foldNumber(FOLD_VERSION)) throw new Exit(1, store + " is at fold " + fold + ", written by a newer loomr than this one (fold " + FOLD_VERSION + "): nothing was written. Run it again with the newer loomr");
};
export function foldCurrent(db) {
  const fold = db.query("SELECT value FROM meta WHERE key = 'fold_version'").get()?.value;
  refuseNewerFold(fold);
  return fold === FOLD_VERSION;
}

function enterWal(db) {
  for (let tries = 1; ; tries++) {
    try {
      if (db.query("PRAGMA journal_mode").get().journal_mode === "wal" || db.query("PRAGMA journal_mode = WAL").get().journal_mode === "wal") return;
      if (tries >= WAL_TRIES) throw new Exit(1, "SQLite would not switch " + db.filename + " to WAL");
    } catch (e) { if (!String(e.code).startsWith("SQLITE_BUSY") || tries >= WAL_TRIES) throw e; }
    Bun.sleepSync(WAL_WAIT_MS);
  }
}
function prepare(db) {
  db.run("PRAGMA busy_timeout = 5000");
  enterWal(db);
  for (const pragma of ["synchronous = FULL", "journal_size_limit = 67108864", "wal_autocheckpoint = 1000", "foreign_keys = ON"]) db.run("PRAGMA " + pragma);
  return db;
}
const refused = (file, e) => (e instanceof Exit ? e : new Exit(1, "cannot open " + file + ": " + e.message));
function laidDown(db, file) {
  const check = () => {
    const meta = metaOf(db);
    return { meta, empty: meta ? false : !db.query("SELECT 1 FROM sqlite_master LIMIT 1").get() };
  };
  const { meta, empty } = db.inTransaction ? check() : db.transaction(check).deferred();
  if (!meta) {
    refuseUnmigrated(file);
    if (!empty) fail(file + " is a SQLite file, but not a loomr store");
    return false;
  }
  if (meta.schema_version !== SCHEMA_VERSION) fail(file + " has schema " + meta.schema_version + ", this loomr reads schema " + SCHEMA_VERSION);
  refuseNewerFold(meta.fold_version, file);
  return true;
}
function attach(file, query) {
  const db = new Database("file:" + encodeURI(file).replaceAll("?", "%3F").replaceAll("#", "%23") + "?" + query, READ_ONLY);
  try {
    db.run("PRAGMA busy_timeout = 5000");
    if (laidDown(db, file)) return { db, frozen: query === "immutable=1", current: foldCurrent(db) };
  } catch (e) { db.close(); throw e; }
  db.close();
  return null;
}
function connectReader(file) {
  try {
    for (let tries = 1, why; ; tries++) {
      for (const query of ["readonly_shm=1", "mode=ro"]) try { return attach(file, query); } catch (e) { if (!NO_INDEX.test(e.code)) throw e; why = e; }
      if (why.code !== "SQLITE_READONLY_RECOVERY" || tries >= WAL_TRIES) break;
      Bun.sleepSync(WAL_WAIT_MS);
    }
    if (statSync(file + "-wal", { throwIfNoEntry: false })?.size) throw new Exit(1, file + " has a write-ahead log this process cannot index: its -shm file is gone or stale, and may not be written here. Open the store once outside the sandbox");
    return attach(file, "immutable=1");
  } catch (e) { throw refused(file, e); }
}
const layDown = (db) => writeTx(db, () => {
  for (const sql of SCHEMA) db.run(sql);
  for (const [key, value] of [["schema_version", SCHEMA_VERSION], ["fold_version", FOLD_VERSION]]) db.query("INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)").run(key, value);
});
export function stageStore(file) {
  const db = prepare(new Database(file, { create: true, readwrite: true }));
  layDown(db);
  return db;
}
function connectWriter(file) {
  let db;
  try {
    db = new Database(file, { create: true, readwrite: true });
    prepare(db);
    if (!laidDown(db, file)) layDown(db);
    if (!foldCurrent(db)) try { writeTx(db, () => { if (!foldCurrent(db)) rebuild(db); }); } catch (e) { if (!NO_INDEX.test(e.code)) throw e; }
    return db;
  } catch (e) { db?.close(); throw refused(file, e); }
}

const OPEN = new Map(), MEMOS = new WeakMap();
export const memoOf = (db) => MEMOS.get(db);
const dropReader = (slot) => { slot.reader?.close(); slot.reader = null; };
const shut = (file) => { const slot = OPEN.get(file); OPEN.delete(file); if (slot) { dropReader(slot); slot.writer?.close(); } };
const hold = (slot, role, db) => { MEMOS.set(db, slot.memo); return (slot[role] = db); };
function slotOf(file) {
  const at = inode(file);
  if (OPEN.has(file) && OPEN.get(file).at !== at) shut(file);
  if (at === null) { refuseUnmigrated(file); return null; }
  const slot = OPEN.get(file) ?? { at, reader: null, writer: null, frozen: false, memo: {} };
  OPEN.delete(file);
  if (OPEN.size >= OPEN_MAX) shut(OPEN.keys().next().value);
  OPEN.set(file, slot);
  return slot;
}
export function openDb(path, { create = true } = {}) {
  const file = storePath(path), found = slotOf(file);
  if (!found && !create) return null;
  const same = found ? [...OPEN.values()].filter((slot) => slot.at === found.at) : [];
  if (same.some((slot) => slot.reader?.inTransaction)) throw new TypeError("a read view cannot write: return from it before writing " + file);
  if (found?.writer) return found.writer;
  if (!found) mkdirSync(dirname(file), { recursive: true });
  for (const slot of same) dropReader(slot);
  const db = connectWriter(file);
  const slot = slotOf(file);
  if (slot) return hold(slot, "writer", db);
  db.close();
  throw new Exit(1, file + " was removed while it opened");
}
function readDb(file) {
  const slot = slotOf(file);
  if (!slot) return null;
  if (slot.frozen && !slot.reader?.inTransaction) dropReader(slot);
  if (slot.reader) return slot.reader;
  let got = connectReader(file);
  if (got && !got.frozen && !got.current) {
    got.db.close();
    try { openDb(file); } catch (e) { if (!(e instanceof Exit)) throw e; }
    got = connectReader(file);
  }
  if (!got) return null;
  slot.frozen = got.frozen;
  return hold(slot, "reader", got.db);
}
export function readTx(path, fn) {
  const file = storePath(path);
  for (let tries = 1; ; tries++) {
    const db = readDb(file);
    if (!db || db.inTransaction) return settled(fn(db));
    let pinned = false;
    try { return db.transaction(() => { foldCurrent(db); pinned = true; return settled(fn(db)); }).deferred(); }
    catch (e) { if (pinned || tries > 1 || !NO_INDEX.test(e.code)) throw e; dropReader(slotOf(file)); }
  }
}
export function closeDb(path) {
  const file = storePath(path), slot = OPEN.get(file);
  if (!slot) return;
  dropReader(slot);
  try { slot.writer?.query("PRAGMA wal_checkpoint(TRUNCATE)").get(); } finally { shut(file); }
}

const SHORT = "substr(json_extract(data, '$.evidence_head'), 1, 7)", PARENT = "json_extract(data, '$.parent_thread')";
const VERIFY = "SELECT seq, id, thread, ts, head, exit, cmd FROM verifies WHERE repo = ?1";
const checked = ({ seq, ...verify }) => ({ seq, verify });
function sqlStore(db) {
  const parsed = (rows) => rows.map((r) => JSON.parse(r.data));
  return {
    raw(id) { const r = db.query("SELECT data FROM threads_raw WHERE thread = ?").get(id); return r ? JSON.parse(r.data) : undefined; },
    put(t) { db.query("INSERT INTO threads_raw(thread, repo, data) VALUES (?, ?, ?) ON CONFLICT(thread) DO UPDATE SET repo = excluded.repo, data = excluded.data").run(t.thread, t.repo, JSON.stringify(t)); },
    seat(thread, attempt) { const r = attempt && db.query("SELECT data FROM seats WHERE thread = ? AND attempt = ?").get(thread, attempt); return r ? JSON.parse(r.data) : undefined; },
    putSeat(thread, attempt, seat) { db.query("INSERT INTO seats(thread, attempt, data) VALUES (?, ?, ?) ON CONFLICT(thread, attempt) DO UPDATE SET data = excluded.data").run(thread, attempt, JSON.stringify(seat)); },
    addVerify(repo, { seq, verify: v }) { db.query("INSERT INTO verifies(seq, id, repo, thread, head, short_head, exit, ts, cmd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(seq, v.id, repo, v.thread, v.head, shortHead(v.head), v.exit, v.ts, v.cmd); },
    lastVerify(repo) { const r = db.query(VERIFY + " ORDER BY seq DESC LIMIT 1").get(repo); return r ? checked(r) : undefined; },
    verifies: (repo, thread, short) => db.query(VERIFY + " AND thread = ?2 AND short_head = ?3 UNION ALL " + VERIFY + " AND thread IS NULL AND short_head = ?3 ORDER BY seq DESC").all(repo, thread, short).map(checked),
    heads: (repo, short) => db.query("SELECT json_extract(data, '$.evidence_head') FROM threads_raw WHERE repo = ?1 AND " + SHORT + " = ?2 UNION SELECT head FROM verifies WHERE repo = ?1 AND short_head = ?2").values(repo, short).flat(),
    headed: (repo, short) => parsed(db.query("SELECT data FROM threads_raw WHERE repo = ? AND " + SHORT + " = ? ORDER BY rowid").all(repo, short)),
    inRepo: (repo) => db.query("SELECT thread FROM threads_raw WHERE repo = ? ORDER BY rowid").values(repo).flat(),
    children: (id) => db.query("SELECT thread, json_extract(data, '$.retired') AS retired FROM threads_raw WHERE " + PARENT + " = ? ORDER BY rowid").all(id),
    needing: (id) => parsed(db.query("SELECT data FROM threads_raw WHERE instr(data, ?) > 0").all(JSON.stringify(id))).filter((t) => t.needs.includes(id)).map((t) => t.thread),
    snapshot(id) { const r = db.query("SELECT snapshot FROM threads WHERE thread = ?").get(id); return r ? JSON.parse(r.snapshot) : undefined; },
    putSnapshot(t, seq) {
      db.query("INSERT INTO threads(thread, repo, status, updated, last_seq, retired, blocked_kind, verified, observing, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(thread) DO UPDATE SET repo = excluded.repo, status = excluded.status, updated = excluded.updated, last_seq = excluded.last_seq, retired = excluded.retired, blocked_kind = excluded.blocked_kind, verified = excluded.verified, observing = excluded.observing, snapshot = excluded.snapshot WHERE excluded.snapshot <> threads.snapshot OR excluded.last_seq <> threads.last_seq")
        .run(t.thread, t.repo, t.status, t.updated, seq, t.retired ? 1 : 0, t.blocked_kind, t.verified ? 1 : 0, t.observing ? 1 : 0, JSON.stringify(t));
    },
  };
}

const resolveFtsBody = (db, e) => {
  if (!e.body_ref?.sha256) return e.body ?? "";
  return db.query("SELECT body FROM blobs WHERE sha = ?").get(e.body_ref.sha256)?.body ?? e.body ?? "";
};
function indexEventFts(db, seq, e) {
  if (!e.thread) return;
  const dead = [...(e.dead_ends ?? []), ...(e.dead_end ? [e.dead_end] : [])];
  const body = [
    resolveFtsBody(db, e),
    e.evidence?.cmd,
    e.evidence?.summary,
    e.evidence?.head,
    e.evidence?.head && shortHead(e.evidence.head),
    e.summary,
    ...(e.options ?? []).map((o) => o.label),
  ].filter(Boolean);
  db.query("INSERT INTO events_fts(rowid, title, dead_ends, body) VALUES (?1, ?2, ?3, ?4)")
    .run(seq, cjk2gram(e.title ?? ""), cjk2gram(dead.join("\n")), cjk2gram(body.join("\n")));
}

export function rebuild(db) {
  db.run("DROP TABLE IF EXISTS events_fts");
  db.run(EVENTS_FTS_SQL);
  for (const table of ["threads_raw", "threads", "verifies", "seats"]) db.run("DELETE FROM " + table);
  const entries = db.query("SELECT seq, payload FROM events ORDER BY seq").all().map((r) => ({ seq: r.seq, event: JSON.parse(r.payload) }));
  const memory = foldLedger(entries), store = sqlStore(db);
  for (const raw of memory.raws.values()) { store.put(raw); store.putSnapshot(memory.snapshots.get(raw.thread), raw.last_seq); }
  for (const { repo, ...entry } of memory.checks) store.addVerify(repo, entry);
  for (const [thread, seats] of memory.seats) for (const [attempt, seat] of seats) store.putSeat(thread, attempt, seat);
  for (const { seq, event } of entries) indexEventFts(db, seq, event);
  setMeta(db, "fold_version", FOLD_VERSION);
}
export const insertEvent = (db, e) => Number(db.query("INSERT INTO events(id, ts, thread, repo, kind, role, idempotency_key, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(e.id, e.ts, e.thread, e.repo, e.kind, e.role, e.idempotency_key || null, JSON.stringify(e)).lastInsertRowid);
export function recordEvents(db, events) {
  if (!foldCurrent(db)) rebuild(db);
  return advance(sqlStore(db), events.map((event) => {
    const seq = insertEvent(db, event);
    indexEventFts(db, seq, event);
    return { event, seq };
  }));
}

const REGEX_META = /[.*+?^${}()|[\]\\]/g;
const WRAP_PUNCT = /^["'`()[\]{}]+|["'`()[\]{}]+$/g;
const ASCII_WORD_START = /^[a-z0-9]/i;
const ASCII_WORD_END = /[a-z0-9]$/i;
const escapeRegex = (s) => s.replace(REGEX_META, "\\$&");

function snippetNeedles(rawQuery) {
  const seen = new Map();
  const add = (s) => {
    const trimmed = String(s ?? "").trim();
    if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  };
  for (const chunk of String(rawQuery ?? "").trim().split(/\s+/)) {
    const cleaned = chunk.replace(WRAP_PUNCT, "");
    add(cleaned);
    for (const m of cleaned.match(HAN_RUN) ?? []) add(m);
    for (const m of cleaned.match(FTS_TOKEN) ?? []) add(m);
  }
  return [...seen.values()].sort((a, b) => b.length - a.length);
}

function findSnippetSpans(text, needles) {
  if (!text || !needles.length) return [];
  const collect = (bounded) => {
    const pattern = needles.map((n) => {
      const esc = escapeRegex(n);
      if (!bounded) return esc;
      return (ASCII_WORD_START.test(n) ? "(?<![a-zA-Z0-9])" : "") + esc + (ASCII_WORD_END.test(n) ? "(?![a-zA-Z0-9])" : "");
    }).join("|");
    const spans = [];
    for (const m of text.matchAll(new RegExp(pattern, "gi"))) {
      if (m[0].length > 0) spans.push([m.index, m.index + m[0].length, m[0].toLowerCase()]);
    }
    return spans;
  };
  const strict = collect(true);
  return strict.length ? strict : collect(false);
}

function safeSlice(s, start, end) {
  let a = Math.max(0, start), b = Math.min(s.length, end);
  if (a > 0 && a < s.length && (s.charCodeAt(a) & 0xfc00) === 0xdc00) a++;
  if (b > a && b < s.length && (s.charCodeAt(b - 1) & 0xfc00) === 0xd800) b--;
  return s.slice(a, b);
}

function formatSnippetWindow(text, spans, maxLen = SNIPPET_MAX) {
  if (!text) return "";
  if (!spans.length) {
    if (text.length <= maxLen) return text;
    return safeSlice(text, 0, maxLen - 1).trimEnd() + "…";
  }
  const [firstStart] = spans[0];
  let winStart = Math.max(0, firstStart - 40);
  if (winStart > 0) {
    const space = text.indexOf(" ", winStart);
    if (space > winStart && space < firstStart && space - winStart <= 12) winStart = space + 1;
  }
  const leadEllipsis = winStart > 0 ? "…" : "";
  let budget = maxLen - leadEllipsis.length;
  let out = "";
  let pos = winStart;
  let truncated = false;

  const pushPlain = (from, to) => {
    if (to <= from) return true;
    const chunk = text.slice(from, to);
    const reserve = to < text.length ? 1 : 0;
    if (out.length + chunk.length + reserve <= budget) {
      out += chunk;
      pos = to;
      return true;
    }
    const avail = Math.max(0, budget - 1 - out.length);
    out += safeSlice(chunk, 0, avail).trimEnd();
    truncated = true;
    return false;
  };

  for (const [s, e] of spans) {
    if (e <= pos) continue;
    const ms = Math.max(s, pos);
    if (!pushPlain(pos, ms)) break;
    const matchText = text.slice(ms, e);
    const wrapped = "[" + matchText + "]";
    const reserve = e < text.length ? 1 : 0;
    if (out.length + wrapped.length + reserve <= budget) {
      out += wrapped;
      pos = e;
    } else {
      const avail = budget - 3 - out.length;
      if (avail > 0) out += "[" + safeSlice(matchText, 0, avail) + "]";
      truncated = true;
      break;
    }
  }
  if (!truncated && pos < text.length) pushPlain(pos, text.length);
  return leadEllipsis + out + (truncated ? "…" : "");
}

function buildSnippet(db, e, rawQuery, maxLen = SNIPPET_MAX) {
  const fields = [
    e.title,
    ...(e.dead_ends ?? []),
    e.dead_end,
    resolveFtsBody(db, e),
    e.evidence?.summary,
    e.evidence?.cmd,
    e.evidence?.head,
    e.summary,
    ...(e.options ?? []).map((o) => o.label),
  ].map((s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "")).filter(Boolean);
  if (!fields.length) return "";
  const needles = snippetNeedles(rawQuery);
  let bestField = fields[0], bestSpans = [], bestScore = -1;
  for (const field of fields) {
    const spans = findSnippetSpans(field, needles);
    if (!spans.length) continue;
    const distinct = new Set(spans.map((x) => x[2])).size;
    if (distinct > bestScore) {
      bestScore = distinct;
      bestField = field;
      bestSpans = spans;
    }
  }
  return formatSnippetWindow(bestField, bestSpans, maxLen);
}

export function searchFts(db, rawQuery, { repo = null, all = false, limit = 5 } = {}) {
  if (!db) return { hits: [], total: 0 };
  if (!foldCurrent(db) || !hasEventsFts(db)) fail("search index is missing or stale (fold_version mismatch): reopen the store writable to rebuild");
  const allFlag = all ? 1 : 0;
  const total = db.query("SELECT COUNT(*) AS n FROM threads WHERE (?1 IS NULL OR repo = ?1) AND (?2 = 1 OR retired = 0)").get(repo, allFlag).n;
  const ftsQuery = buildFtsQuery(rawQuery);
  if (!ftsQuery || !total) return { hits: [], total };

  const merged = new Map();
  const words = String(rawQuery ?? "").trim().split(/\s+/).filter(Boolean);
  for (const w of words) {
    const byId = db.query("SELECT thread, updated, snapshot FROM threads WHERE thread = ?1 AND (?2 IS NULL OR repo = ?2) AND (?3 = 1 OR retired = 0)").get(w, repo, allFlag);
    if (byId && !merged.has(byId.thread)) {
      const ev = db.query("SELECT id FROM events WHERE thread = ? ORDER BY seq DESC LIMIT 1").get(byId.thread);
      const snap = JSON.parse(byId.snapshot);
      merged.set(byId.thread, { thread: snap, score: 1000, event_id: ev?.id ?? null, snippet: snap.title ?? "", updated: byId.updated, ftsSeq: null });
    }
    if (HEX_PREFIX.test(w)) {
      const short = w.slice(0, 7).toLowerCase(), low = w.toLowerCase();
      const headRows = repo === null
        ? db.query("SELECT r.thread, t.updated, t.snapshot, json_extract(r.data, '$.evidence_head') AS head FROM threads_raw r JOIN threads t ON t.thread = r.thread WHERE substr(json_extract(r.data, '$.evidence_head'), 1, 7) = ?1 AND (?2 = 1 OR t.retired = 0)").all(short, allFlag)
        : db.query("SELECT r.thread, t.updated, t.snapshot, json_extract(r.data, '$.evidence_head') AS head FROM threads_raw r JOIN threads t ON t.thread = r.thread WHERE r.repo = ?1 AND substr(json_extract(r.data, '$.evidence_head'), 1, 7) = ?2 AND (?3 = 1 OR t.retired = 0)").all(repo, short, allFlag);
      for (const r of headRows) {
        if (!r.head || !String(r.head).toLowerCase().startsWith(low) || merged.has(r.thread)) continue;
        const ev = db.query("SELECT id, json_extract(payload, '$.evidence.summary') AS summary, json_extract(payload, '$.evidence.cmd') AS cmd FROM events WHERE thread = ? AND kind = 'evidence' ORDER BY seq DESC LIMIT 1").get(r.thread)
          ?? db.query("SELECT id FROM events WHERE thread = ? ORDER BY seq DESC LIMIT 1").get(r.thread);
        const snap = JSON.parse(r.snapshot);
        merged.set(r.thread, { thread: snap, score: 1000, event_id: ev?.id ?? null, snippet: [r.head, ev?.summary || ev?.cmd].filter(Boolean).join(" · "), updated: r.updated, ftsSeq: null });
      }
    }
  }

  const ftsRows = db.query(`
    WITH ranked AS MATERIALIZED (
      SELECT
        e.seq,
        e.id AS event_id,
        e.thread,
        bm25(events_fts, 3.0, 2.0, 1.0) AS rank,
        t.snapshot,
        t.updated
      FROM events_fts
      JOIN events e ON e.seq = events_fts.rowid
      JOIN threads t ON t.thread = e.thread
      WHERE events_fts MATCH ?1
        AND (?2 IS NULL OR t.repo = ?2)
        AND (?3 = 1 OR t.retired = 0)
    )
    SELECT seq, event_id, thread, MIN(rank) AS rank, snapshot, updated
    FROM ranked
    GROUP BY thread
    ORDER BY rank ASC, updated DESC
    LIMIT ?4
  `).all(ftsQuery, repo, allFlag, limit + merged.size);

  for (const r of ftsRows) {
    const ftsScore = Math.max(1e-9, -r.rank);
    const prev = merged.get(r.thread);
    if (prev) {
      prev.score += ftsScore;
      prev.ftsSeq = r.seq;
      if (r.event_id && !prev.event_id) prev.event_id = r.event_id;
    } else {
      merged.set(r.thread, { thread: JSON.parse(r.snapshot), score: ftsScore, event_id: r.event_id, snippet: "", updated: r.updated, ftsSeq: r.seq });
    }
  }

  const top = [...merged.values()]
    .sort((a, b) => b.score - a.score || (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
    .slice(0, limit);

  const hits = top.map(({ ftsSeq, ...hit }) => {
    if (ftsSeq != null) {
      const row = db.query("SELECT payload FROM events WHERE seq = ?").get(ftsSeq);
      if (row) {
        const excerpt = buildSnippet(db, JSON.parse(row.payload), rawQuery);
        if (excerpt) hit.snippet = excerpt;
      }
    }
    return hit;
  });
  return { hits, total };
}

const TOKENS = new Set(), CLOCK_SLACK_MS = 60_000, PS = { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, bootedAt = () => Date.now() - uptime() * 1000;
export const pidDead = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e?.code === "ESRCH"; } };
export const newClaim = () => { const token = crypto.randomUUID(); TOKENS.add(token); return token; };
export const dropClaim = (token) => TOKENS.delete(token);
const bornAt = (pid) => { try { return Date.parse(Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], PS).stdout.toString().trim() + " UTC"); } catch { return Number.NaN; } };
let proven = null;
function pidReused({ pid, token, at }) {
  if (token === proven) return false;
  const reused = bornAt(pid) > at + CLOCK_SLACK_MS;
  if (!reused) proven = token;
  return reused;
}
export const claimGone = (claim) => claim.at < bootedAt() || (claim.pid === process.pid ? !TOKENS.has(claim.token) : pidDead(claim.pid) || pidReused(claim));

export function tryLock(path, name) {
  const db = openDb(path), holder = () => db.query("SELECT owner_pid AS pid, token, acquired_at AS at FROM locks WHERE name = ?").get(name), seen = holder();
  if (seen && !claimGone(seen)) return null;
  const token = newClaim();
  let mine = false;
  try {
    mine = writeTx(db, () => {
      if (holder()?.token !== seen?.token) return false;
      db.query("INSERT INTO locks(name, owner_pid, token, acquired_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET owner_pid = excluded.owner_pid, token = excluded.token, acquired_at = excluded.acquired_at").run(name, process.pid, token, Date.now());
      return true;
    });
  } finally { if (!mine) dropClaim(token); }
  return mine ? () => { dropClaim(token); const now = openDb(path); writeTx(now, () => now.query("DELETE FROM locks WHERE name = ? AND token = ?").run(name, token)); } : null;
}

const QUEUES = new Map(), LOCK_POLL_MS = 10;
export async function withLock(path, name, fn) {
  const at = resolve(path) + "\0" + name, ahead = QUEUES.get(at) ?? Promise.resolve();
  let release, unlock = null;
  const mine = ahead.then(() => new Promise((r) => { release = r; }));
  QUEUES.set(at, mine);
  await ahead;
  try {
    while (!(unlock = tryLock(path, name))) await Bun.sleep(LOCK_POLL_MS);
    return await fn();
  } finally {
    try { unlock?.(); } finally { release(); if (QUEUES.get(at) === mine) QUEUES.delete(at); }
  }
}
