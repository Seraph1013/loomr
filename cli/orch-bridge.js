// loomr lead bridge: lets `loomr serve` (:4200) talk to the lead already live in Herdr instead of starting a second one.
// list: hc ls --json → top-level non-shell agents (guarded first); feed: flockbook-modfeed's structured rows, folded like
// the Flockbook Lead mode; send: hc send. Nothing here throws: every failure comes back as { ok: false, error }.
import { basename, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync, statSync, readdirSync, unlinkSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { IS_WIN, SHELL_NAMES, homeDir, normPath, isShellAgent, quotedPath } from "./platform.js";
import { spawnExec, makeRuntime } from "./runtime.js";
import { cleanName, customNames, guardedTerminals, nameTerminal } from "./guard.js";
import { readEvents, foldThreads, DEFAULT_FILE } from "./feed.js";
import { agyLost, recoverAgyLog } from "../mods/loomr/agylog.js";

export const ORCH_TERMINAL_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const FEED_LIMIT = 80, FEED_MAX = 500, MODFEED_TIMEOUT_MS = 15000;
const bare = (a) => String(a ?? "").replace(/^hc:/, "");
const errOf = (e) => String(e?.message ?? e);

const homeOf = (env) => homeDir(env);
export const herdrHome = (env = process.env) => env.HERDR_APP_HOME || env.HERDR_HOME || join(homeDir(env), ".config", "herdr-app");
export const modfeedBin = (env = process.env) => env.FLOCKBOOK_MODFEED || join(herdrHome(env), "flockbook", "bin", IS_WIN ? "flockbook-modfeed.exe" : "flockbook-modfeed");

// hc ls --json → its terminal list; a missing or failing hc reads as no terminals.
export async function hcTerminals(exec = spawnExec) {
  const r = await exec(["hc", "ls", "--json"]).catch(() => null);
  if (r?.code !== 0) return [];
  try { const l = JSON.parse(r.stdout).terminals; return Array.isArray(l) ? l : []; } catch { return []; }
}

// A lead's custom name: the one on its marker, else the name Herdr has for the terminal when a person gave it one
// (not its address, a number, or just the agent's own name). null for none.
const GENERIC = new Set([...SHELL_NAMES, "antigravity", "agy", "claude code", "claude-code", "claude", "codex", "pi", "agent", "terminal"]);
function customName(t, names) {
  const id = bare(t.address), own = String(t.name ?? "").trim(), low = own.toLowerCase();
  const plain = !own || bare(low) === id.toLowerCase() || /^(hc:)?t?\d+$/.test(low) || GENERIC.has(low) || low === String(t.agent ?? "").toLowerCase();
  return names.get(id) ?? (plain ? null : own);
}

const repoOf = (t) => String(t.where ?? "").split(" / ")[0].trim() || (t.cwd ? basename(t.cwd) : null) || null;

// Live Herdr leads: live, top-level (no parent), a real agent (not a shell), not a dispatched worker's terminal.
// A guarded terminal (.state/orchestrators/* marker) always counts and sorts first; then working before idle, then busiest.
// `name` is Herdr's own; `custom_name` is there only for a named one.
export async function listLiveOrchestrators({ file = DEFAULT_FILE, env = process.env, exec = spawnExec, repo = null, terminals = null } = {}) {
  try {
    const list = terminals ?? (await hcTerminals(exec));
    const guarded = new Set([...(file ? guardedTerminals(file) : [])].map(bare));
    const names = file ? customNames(file) : new Map();
    let workers = new Set();
    if (file) {
      try { workers = new Set(foldThreads(await readEvents(file)).filter((t) => !t.retired && t.terminal).map((t) => bare(t.terminal))); } catch {}
    }
    const out = [];
    for (const t of list) {
      if (t?.state !== "live" || !t.address || t.parent) continue;
      const id = bare(t.address), agent = t.agent ? String(t.agent) : null, g = guarded.has(id) || (t.name != null && guarded.has(bare(t.name)));
      if (!g && (!agent || isShellAgent(agent) || workers.has(id))) continue;
      const r = repoOf(t);
      if (repo && r !== repo) continue;
      const custom = customName(t, names);
      out.push({ terminal: id, repo: r, cwd: t.cwd ?? null, agent, name: t.name ?? null, status: t.status ?? null, guarded: g, turn: Number.isFinite(t.turn) ? t.turn : null, ...(custom ? { custom_name: custom } : {}) });
    }
    const busy = (o) => (o.status === "working" ? 1 : 0);
    return out.sort((a, b) => Number(b.guarded) - Number(a.guarded) || busy(b) - busy(a) || (b.turn ?? 0) - (a.turn ?? 0) || a.terminal.localeCompare(b.terminal));
  } catch { return []; }
}

// Names a live lead, "" back to its default. code: 400 bad terminal or name, 404 not a live lead.
// `name` in the answer is what the list now calls it (null for the default).
export async function renameOrch({ terminal, name, file = DEFAULT_FILE, env = process.env, exec = spawnExec, terminals = null } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (code, error) => ({ ok: false, code, terminal: id, error });
  if (!ORCH_TERMINAL_RE.test(id)) return no(400, "terminal must match " + ORCH_TERMINAL_RE.source);
  let label;
  try { label = cleanName(name); } catch (e) { return no(400, errOf(e)); }
  const list = terminals ?? (await hcTerminals(exec)), find = async () => (await listLiveOrchestrators({ file, env, exec, terminals: list })).find((o) => o.terminal === id);
  if (!(await find())) return no(404, "no live lead in hc: " + id);
  try { if (!nameTerminal(file, id, label)) return no(400, "this terminal cannot be named: " + id); } catch (e) { return no(500, "the name could not be saved: " + errOf(e)); }
  return { ok: true, terminal: id, name: (await find())?.custom_name ?? null };
}

// modfeed JSONL → its rows in order (a splice at N cuts the rows back to N before the next ones arrive), and the log it read
// (the `log` line's path: `picture --log` needs it to read a row picture back). `lost`: an AGY agent whose log it did not find.
export function parseModfeed(text) {
  let rows = [], error = null, log = null, lost = false;
  for (const line of String(text ?? "").split("\n")) {
    const clean = line.replace(/\r$/, "");
    if (!clean.trim()) continue;
    let o;
    try { o = JSON.parse(clean); } catch { continue; }
    if (o?.type === "splice" && Number.isInteger(o.at) && o.at < rows.length) rows = rows.slice(0, Math.max(0, o.at));
    else if (o?.type === "row" && o.k) { const { type, ...row } = o; rows.push(row); }
    else if (o?.type === "error") error = o.message || o.code || "modfeed error";
    else if (o?.type === "log" && typeof o.path === "string") log = o.path;
    else if (agyLost([o])) lost = true;
  }
  return { rows, error, log, lost };
}

// Lead mode: loomr/hc collaboration notes and tool rows collapse into one quiet chip per run; blank assistant rows drop.
const NOTE_RE = /^\s*<(loomr|hc)>/;
export const isNote = (r) => r?.k === "user" && (r.from != null || NOTE_RE.test(String(r.text ?? "")));
export const isTool = (r) => r?.k === "tools" || r?.k === "tool" || r?.k === "tool_group";
const blank = (r) => r?.k === "assistant" && !String(r.text ?? "").trim() && !r.pics?.length && !r.images;
const calls = (r) => (r.chips?.length ? r.chips.reduce((n, c) => n + Math.max(1, c.calls?.length ?? 0), 0) : Math.max(1, r.calls?.length ?? 0));
const count = (n, one) => n + " " + one + (n === 1 ? "" : "s");
export const quietLabel = (q) => "Handled quietly: " + [q.notes && count(q.notes, "worker note"), q.tools && count(q.tools, "tool call")].filter(Boolean).join(" · ");

export function foldOrch(rows) {
  const out = [];
  let run = null;
  const end = () => {
    if (!run) return;
    const q = { id: "quiet-" + run[0].id, k: "quiet", count: run.length, notes: 0, tools: 0, ts: run.at(-1).ts ?? null, label: "" };
    for (const r of run) isNote(r) ? q.notes++ : (q.tools += calls(r));
    // A folded row's pictures (a tool's screenshot, a note's image) are never folded away: the chip carries them.
    const pics = run.flatMap((r) => (Array.isArray(r.pics) ? r.pics : [])), images = run.reduce((n, r) => n + Math.max(Number(r.images) || 0, Array.isArray(r.pics) ? r.pics.length : 0), 0);
    if (pics.length) q.pics = pics;
    if (images) q.images = images;
    q.label = quietLabel(q);
    out.push(q);
    run = null;
  };
  for (const r of rows) {
    if (blank(r)) continue;
    if (isNote(r) || isTool(r)) (run ??= []).push(r);
    else { end(); out.push(r); }
  }
  end();
  return out;
}

const withTimeout = (p, ms) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("flockbook-modfeed timed out after " + ms + "ms")), ms);
  p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
});

// The lead's structured conversation: modfeed rows, Orch-folded, newest `limit`. Degrades to { ok: false, rows: [] }.
export async function readOrchFeed({ terminal, limit = FEED_LIMIT, env = process.env, exec = spawnExec, terminals = null, timeoutMs = MODFEED_TIMEOUT_MS, pictures = false } = {}) {
  const id = bare(terminal);
  if (!ORCH_TERMINAL_RE.test(id)) return { ok: false, terminal: id, error: "terminal must match " + ORCH_TERMINAL_RE.source, rows: [] };
  const n = Math.min(FEED_MAX, Math.max(1, Number.parseInt(limit, 10) || FEED_LIMIT));
  const ask = (...more) => exec([modfeedBin(env), "feed", "--terminal", id, ...(pictures ? ["--pictures"] : []), ...more, "--home", herdrHome(env)]);
  // The log modfeed did not find is looked up here (agylog.js) and named in a cache of its own, for this one ask: in Herdr's
  // cache.json the helpers Herdr runs write over it.
  const again = async () => {
    const dir = mkdtempSync(join(tmpdir(), "loomr-agylog-")), cache = join(dir, "cache.json");
    try {
      return (await recoverAgyLog({ terminal: id, home: homeOf(env), exec, read: () => null, write: (text) => writeFileSync(cache, text, { mode: 0o600 }) })) ? await ask("--cache", cache) : null;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  try {
    const [first, list] = await Promise.all([
      withTimeout(Promise.resolve().then(() => ask()), timeoutMs),
      terminals ? Promise.resolve(terminals) : hcTerminals(exec),
    ]);
    const live = list.find((t) => t?.state === "live" && (bare(t.address) === id || t.name === id));
    let r = first, got = parseModfeed(r?.stdout);
    if (got.lost && !got.error) {
      const r2 = await withTimeout(again(), timeoutMs).catch(() => null), got2 = parseModfeed(r2?.stdout);
      if (got2.log && !got2.error) [r, got] = [r2, got2];
    }
    const { rows, error, log } = got;
    if (error || (r?.code !== 0 && !rows.length)) return { ok: false, terminal: id, error: error || String(r?.stderr ?? "").trim().split("\n")[0] || "flockbook-modfeed exited " + r?.code, rows: [] };
    const shown = foldOrch(rows);
    return { ok: true, terminal: id, status: live?.status ?? null, rows: shown.slice(-n), total: shown.length, log };
  } catch (e) { return { ok: false, terminal: id, error: errOf(e), rows: [] }; }
}

// hc send to a live lead. code: 400 bad input, 404 not live, 502 hc send failed. `files`: pictures uploaded to the
// paste folder (each must be one of them); the text then names them the way the Herdr composer does (withFiles), so
// the lead reads the same message whichever side sent it. With files the text may be empty.
export async function sendToOrch({ terminal, text, files, env = process.env, exec = spawnExec, terminals = null } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "";
  if (!ORCH_TERMINAL_RE.test(id)) return { ok: false, code: 400, terminal: id, error: "terminal must match " + ORCH_TERMINAL_RE.source };
  if (files !== undefined && files !== null && !Array.isArray(files)) return { ok: false, code: 400, terminal: id, error: "files must be an array of paths" };
  const list0 = files ?? [];
  if (list0.length > SEND_FILES_MAX) return { ok: false, code: 400, terminal: id, error: "at most " + SEND_FILES_MAX + " files per message" };
  const paths = [];
  for (const f of list0) {
    const p = pasteFile(f, env);
    if (!p) return { ok: false, code: 400, terminal: id, error: "file is not an uploaded picture: " + String(f).slice(0, 200) };
    if (!paths.includes(p)) paths.push(p);
  }
  const typed = typeof text === "string" ? text.trim() : "", body = withFiles(typed, paths);
  if (!body) return { ok: false, code: 400, terminal: id, error: "send needs a non-empty text or files" };
  try {
    const list = terminals ?? (await hcTerminals(exec));
    if (!list.some((t) => t?.state === "live" && (bare(t.address) === id || t.name === id))) return { ok: false, code: 404, terminal: id, error: "terminal not live in hc: " + id };
    const r = await makeRuntime("hc", { env, exec }).send(id, body);
    return r.ok ? { ok: true, terminal: id } : { ok: false, code: 502, terminal: id, error: r.note };
  } catch (e) { return { ok: false, code: 502, terminal: id, error: errOf(e) }; }
}

// ── Pictures ────────────────────────────────────────────────────────────────────────────────────────────────────────
// The web composer uploads into the same paste folder the Herdr composer's ⌘V fills (paste-image --dir), and a row's
// pictures are read back by the same helper the Herdr chat asks (`picture`). Nothing outside those folders is served.
export const UPLOAD_MAX = 10 * 1024 * 1024, SEND_FILES_MAX = 10, PIC_BOX = "640x640", PASTE_KEEP_MS = 24 * 3600 * 1000;
export const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
export const EXT_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
export const pasteDir = (env = process.env) => join(herdrHome(env), "flockbook", "paste");
export const picturesDir = (env = process.env) => join(herdrHome(env), "flockbook", "pictures");
const extOf = (p) => (/\.([A-Za-z0-9]+)$/.exec(String(p)) ?? [])[1]?.toLowerCase() ?? "";
export const typeOfPath = (p) => EXT_TYPES[extOf(p)] ?? null;

// Shared with mods/loomr/composer.js and cli/modfeed/actions.js: Windows paths with spaces or shell chars go double-quoted.
export function quoted(path) {
  return quotedPath(path);
}
export function withFiles(text, files) {
  if (!files.length) return text;
  const paths = files.map(quoted).join(" ");
  return text ? `${text} ${paths}` : paths;
}

// The image kind its first bytes say (png, jpg, gif, webp), else null.
export function sniffImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const at = (i, s) => [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  if (b.length >= 8 && b[0] === 0x89 && at(1, "PNG\r\n\x1a\n")) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 6 && (at(0, "GIF87a") || at(0, "GIF89a"))) return "gif";
  if (b.length >= 12 && at(0, "RIFF") && at(8, "WEBP")) return "webp";
  return null;
}

const real = (p) => { try { return realpathSync(p); } catch { return null; } };
// A path under `dir` (links resolved): when it is a regular image file directly inside it, that file named under `dir` as
// given (not its real path: Herdr names pastes under its home as is, and rows are matched against that form), else null.
function imageIn(path, dir) {
  if (typeof path !== "string" || !path || path.length > 4096 || path.includes("\0") || !isAbsolute(path)) return null;
  const root = real(dir), p = real(path);
  if (!root || !p || !typeOfPath(p)) return null;
  const sep = IS_WIN ? "\\" : "/", nr = normPath(root), np = normPath(p);
  const prefix = nr.endsWith(sep) ? nr : nr + sep;
  if (!np.startsWith(prefix)) return null;
  const rel = np.slice(prefix.length);
  if (rel.includes("/") || rel.includes("\\")) return null;
  try { return statSync(p).isFile() ? join(dir, basename(p)) : null; } catch { return null; }
}
// One of the uploaded / pasted pictures (the paste folder), else null.
export const pasteFile = (path, env = process.env) => imageIn(path, pasteDir(env));
export const pasteUrl = (path) => "/api/orch/pic?path=" + encodeURIComponent(path);

const stamp = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("") + "-" + [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
// Saves one uploaded picture as <paste>/web-<ts>-<rand>.<ext> (folder 700, file 600). code: 400 empty, 413 too big,
// 415 not png/jpeg/webp/gif (by its type and by its bytes). Our own web-* pastes older than a day go, like Herdr's.
export function saveUpload({ bytes, type, env = process.env, now = Date.now(), rand = () => randomBytes(3).toString("hex").toUpperCase() } = {}) {
  const mime = String(type ?? "").split(";")[0].trim().toLowerCase(), ext = IMAGE_TYPES[mime];
  if (!ext) return { ok: false, code: 415, error: "only png, jpeg, webp or gif pictures" };
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  if (!b.length) return { ok: false, code: 400, error: "empty upload" };
  if (b.length > UPLOAD_MAX) return { ok: false, code: 413, error: "picture over " + UPLOAD_MAX / 1048576 + " MB" };
  if (sniffImage(b) !== ext) return { ok: false, code: 415, error: "the bytes are not a " + ext + " picture" };
  const dir = pasteDir(env);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { for (const f of readdirSync(dir)) if (/^web-.*\.(png|jpg|webp|gif)$/.test(f)) { const p = join(dir, f); if (now - statSync(p).mtimeMs > PASTE_KEEP_MS) unlinkSync(p); } } catch {}
    const name = "web-" + stamp(new Date(now)) + "-" + rand() + "." + ext, path = join(dir, name);
    writeFileSync(path, b, { flag: "wx", mode: 0o600 });
    return { ok: true, path, name, url: pasteUrl(path), bytes: b.length, type: mime };
  } catch (e) { return { ok: false, code: 500, error: "the picture could not be saved: " + errOf(e) }; }
}

// The feed's row pictures, allowlisted: a picture can be read back only after a feed named it. Keyed by an opaque
// token (a digest of the log and the picture's place), so the page never sends a path or a log to read.
export class PicRegistry {
  constructor(max = 5000) { this.max = max; this.map = new Map(); }
  add(log, pic) {
    const t = createHash("sha256").update([log, pic.digest ?? "", pic.offset ?? pic.file ?? "", pic.index ?? 0].join("\0")).digest("hex").slice(0, 32);
    this.map.delete(t);
    this.map.set(t, { log, pic });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return t;
  }
  get(t) { return typeof t === "string" && /^[0-9a-f]{32}$/.test(t) ? this.map.get(t) ?? null : null; }
}
const drawableRaw = (p) => p && typeof p === "object" && Number(p.width) > 0 && Number(p.height) > 0;
const PASTE_NAME = /^[A-Za-z0-9._-]+/;
// Uploaded pictures a user row names by path (a web or Herdr send), in order, without repeats.
export function pastePaths(text, env = process.env) {
  const dir = pasteDir(env), s = String(text ?? ""), out = [];
  const esc = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = dir.split(/([\\/]+)/).map((part) => /^[\\/]+$/.test(part) ? "[\\\\/]+" : esc(part)).join("");
  if (!pattern) return out;
  const re = new RegExp(pattern + "[\\\\/]+", IS_WIN ? "gi" : "g");
  for (let m; (m = re.exec(s));) {
    const name = PASTE_NAME.exec(s.slice(m.index + m[0].length))?.[0];
    const p = name && pasteFile(join(dir, name), env);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}
// Gives each row picture a url (and a viewer-size `view`) the page can load: modfeed pics through the allowlist, and,
// for a user row without them, the uploaded pictures its text names. Rows are copied, never changed in place.
export function attachPics(rows, { log = null, registry, env = process.env } = {}) {
  return rows.map((r) => {
    const raw = Array.isArray(r.pics) ? r.pics : [];
    if (raw.some(drawableRaw) && log) {
      return { ...r, pics: raw.map((p) => { if (!drawableRaw(p)) return p; const t = registry.add(log, p), u = "/api/orch/pic?t=" + t; return { ...p, url: u, view: u + "&size=view" }; }) };
    }
    if (r.k === "user" && !raw.length) {
      const files = pastePaths(r.text, env);
      if (files.length) return { ...r, pics: files.map((f) => ({ file: f, paste: true, url: pasteUrl(f), view: pasteUrl(f) })) };
    }
    return r;
  });
}

// The helper's commands (`version`), or [] when it does not answer.
export async function helperCommands({ env = process.env, exec = spawnExec, timeoutMs = 5000 } = {}) {
  try {
    const r = await withTimeout(Promise.resolve().then(() => exec([modfeedBin(env), "version", "--home", herdrHome(env)])), timeoutMs);
    for (const line of String(r?.stdout ?? "").split("\n")) {
      try { const o = JSON.parse(line); if (o?.type === "version" && Array.isArray(o.commands)) return o.commands.map(String); } catch {}
    }
  } catch {}
  return [];
}

// One allowlisted row picture as a file in the pictures folder (the helper's `picture`): a thumbnail (PIC_BOX) or the
// viewer's size. { ok, path, type } or { ok: false, code, error }. The answer's path must be an image in that folder.
export async function readPicture({ log, pic, size = "thumb", env = process.env, exec = spawnExec, timeoutMs = MODFEED_TIMEOUT_MS } = {}) {
  const dir = picturesDir(env);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const r = await withTimeout(Promise.resolve().then(() => exec([modfeedBin(env), "picture", "--log", log, "--pic", JSON.stringify(pic), "--dir", dir,
      ...(size === "view" ? ["--view"] : ["--box", PIC_BOX]), "--home", herdrHome(env)])), timeoutMs);
    let line = null, error = null;
    for (const l of String(r?.stdout ?? "").split("\n")) {
      try { const o = JSON.parse(l); if (o?.type === "picture") line = o; else if (o?.type === "error") error = o.message || o.code; } catch {}
    }
    if (!line) return { ok: false, code: 502, error: error || "the picture helper did not answer" };
    if (line.ok !== true) return { ok: false, code: 404, error: line.why || "the picture is not available" };
    const path = imageIn(line.path, dir);
    return path ? { ok: true, path, type: typeOfPath(path) } : { ok: false, code: 502, error: "the picture helper answered a path outside its folder" };
  } catch (e) { return { ok: false, code: 502, error: errOf(e) }; }
}
