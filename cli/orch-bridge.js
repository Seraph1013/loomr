import { basename, dirname, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync, realpathSync, statSync, readdirSync, unlinkSync } from "node:fs";
import { atomicReplace } from "./modfeed/win.js";
import { createHash, randomBytes } from "node:crypto";
import { spawnExec, makeRuntime } from "./runtime.js";
import { cleanName, nameTerminal } from "./registry.js";
import { bare, hcTerminals, listLiveOrchestrators } from "./terminals.js";
import { DEFAULT_FILE } from "./ledger.js";
import { agyLost, recoverAgyLog } from "../core/agylog.js";
import { withFiles } from "../core/herd.js";
import { deliverToLead } from "./notify-queue.js";
import { homeOf } from "./db.js";

export const ORCH_TERMINAL_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const FEED_LIMIT = 80, FEED_MAX = 500, MODFEED_TIMEOUT_MS = 15000, ANSWER_TIMEOUT_MS = 40000;
const WIN = process.platform === "win32";
const errOf = (e) => String(e?.message ?? e);

const installedAt = (home) => { try { const at = JSON.parse(readFileSync(join(home, ".local/share/loomr/installed.json"), "utf8")).herdr; return typeof at === "string" ? at : null; } catch { return null; } };
function herdrDir(env) {
  const home = homeOf(env) || homedir(), at = WIN ? env.HERDR_APP_HOME || installedAt(home) : null;
  return at ? at.replaceAll("\\", "/") : home + "/.config/herdr-app";
}
export const modfeedBin = (env = process.env) => env.FLOCKBOOK_MODFEED || herdrDir(env) + "/flockbook/bin/flockbook-modfeed" + (WIN ? ".exe" : "");
export const herdrHome = (env = process.env) => env.HERDR_HOME || herdrDir(env);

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

export function parseModfeed(text) {
  let rows = [], error = null, log = null, lost = false;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o?.type === "splice" && Number.isInteger(o.at) && o.at < rows.length) rows = rows.slice(0, Math.max(0, o.at));
    else if (o?.type === "row" && o.k) { const { type, ...row } = o; rows.push(row); }
    else if (o?.type === "error") error = o.message || o.code || "modfeed error";
    else if (o?.type === "log" && typeof o.path === "string") log = o.path;
    else if (agyLost([o])) lost = true;
  }
  return { rows, error, log, lost };
}

const NOTE_RE = /^\s*<(?:loomr|hc)(?:\s|>)/i;
const DECISION_NOTE_RE = /^\s*<loomr>\s+(?:OUTLINE:|CONFIG:|.*\bBLOCKED\b)/i;
export const DIGEST_LINE_RE = /^\s*\[since last turn: [^\n]*\]\r?\n/;
export const isNote = (r) => r?.k === "user" && (r.from != null || NOTE_RE.test(String(r.text ?? "").replace(DIGEST_LINE_RE, "")));
export const isDecisionNote = (r) => isNote(r) && DECISION_NOTE_RE.test(String(r.text ?? "").replace(DIGEST_LINE_RE, ""));
export const isTool = (r) => r?.k === "tools" || r?.k === "tool" || r?.k === "tool_group";
const blank = (r) => r?.k === "assistant" && !String(r.text ?? "").trim() && !r.pics?.length && !r.images;
const calls = (r) => (r.chips?.length ? r.chips.reduce((n, c) => n + Math.max(1, c.calls?.length ?? 0), 0) : Math.max(1, r.calls?.length ?? 0));
const count = (n, one) => n + " " + one + (n === 1 ? "" : "s");
export const quietLabel = (q) => "Handled quietly: " + [q.notes && count(q.notes, "worker note"), q.tools && count(q.tools, "tool call")].filter(Boolean).join(" · ");

export function foldOrch(rows) {
  const out = [];
  let run = null, turnBg = false;
  const end = () => {
    if (!run) return;
    const q = { id: "quiet-" + run[0].id, k: "quiet", count: run.length, notes: 0, tools: 0, ts: run.at(-1).ts ?? null, label: "" };
    for (const r of run) isNote(r) ? q.notes++ : (q.tools += calls(r));
    if (q.notes > 0) turnBg = !run.some(isDecisionNote);
    const pics = run.flatMap((r) => (Array.isArray(r.pics) ? r.pics : [])), images = run.reduce((n, r) => n + Math.max(Number(r.images) || 0, Array.isArray(r.pics) ? r.pics.length : 0), 0);
    if (pics.length) q.pics = pics;
    if (images) q.images = images;
    q.label = quietLabel(q);
    if (turnBg) q.bg = true;
    out.push(q);
    run = null;
  };
  for (const r of rows) {
    if (blank(r)) continue;
    if (isNote(r) || isTool(r)) (run ??= []).push(r);
    else {
      end();
      if (r?.k === "user" || r?.k === "question") { turnBg = false; out.push(r); }
      else if (r?.k === "assistant" || r?.k === "footer") out.push(turnBg ? { ...r, bg: true } : r);
      else out.push(r);
    }
  }
  end();
  return out;
}

export const liveTerminal = (list, id) => list.find((t) => t?.state === "live" && (bare(t.address) === id || t.name === id));

const withTimeout = (p, ms) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("flockbook-modfeed timed out after " + ms + "ms")), ms);
  p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
});

function cacheDir(env) {
  const dir = join(homeOf(env), ".cache", "loomr", "modfeed");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

async function withAgyCache({ terminal, env, exec }, ask) {
  let cache = null;
  const write = (text) => {
    const target = join(cacheDir(env), terminal + ".agy.json");
    const tmp = target + "." + process.pid + "." + randomBytes(4).toString("hex") + ".tmp";
    try { writeFileSync(tmp, text, { mode: 0o600, flag: "wx" }); chmodSync(tmp, 0o600); atomicReplace(tmp, target); cache = target; }
    catch (e) { rmSync(tmp, { force: true }); throw e; }
  };
  return (await recoverAgyLog({ terminal, home: homeOf(env), exec, read: () => null, write, clock: Date.now })) && cache ? await ask(cache) : null;
}

function feedCache(id, env) {
  try { return ["--cache", join(cacheDir(env), id + ".json")]; } catch { return []; }
}

export async function readOrchFeed({ terminal, limit = FEED_LIMIT, env = process.env, exec = spawnExec, terminals = null, timeoutMs = MODFEED_TIMEOUT_MS, pictures = false } = {}) {
  const id = bare(terminal);
  if (!ORCH_TERMINAL_RE.test(id)) return { ok: false, terminal: id, error: "terminal must match " + ORCH_TERMINAL_RE.source, rows: [] };
  const n = Math.min(FEED_MAX, Math.max(1, Number.parseInt(limit, 10) || FEED_LIMIT));
  const ask = (...more) => exec([modfeedBin(env), "feed", "--terminal", id, ...(pictures ? ["--pictures"] : []), ...more, "--home", herdrHome(env)]);
  const again = () => withAgyCache({ terminal: id, env, exec }, (cache) => ask("--cache", cache));
  try {
    const [first, list] = await Promise.all([
      withTimeout(Promise.resolve().then(() => ask(...feedCache(id, env))), timeoutMs),
      terminals ? Promise.resolve(terminals) : hcTerminals(exec),
    ]);
    const live = liveTerminal(list, id);
    let r = first, got = parseModfeed(r?.stdout);
    if (got.lost && !got.error && !WIN) {
      const r2 = await withTimeout(again(), timeoutMs).catch(() => null), got2 = parseModfeed(r2?.stdout);
      if (got2.log && !got2.error) [r, got] = [r2, got2];
    }
    const { rows, error, log } = got;
    if (error || (r?.code !== 0 && !rows.length)) return { ok: false, terminal: id, error: error || String(r?.stderr ?? "").trim().split("\n")[0] || "flockbook-modfeed exited " + r?.code, rows: [] };
    const shown = foldOrch(rows);
    return { ok: true, terminal: id, status: live?.status ?? null, rows: shown.slice(-n), total: shown.length, log };
  } catch (e) { return { ok: false, terminal: id, error: errOf(e), rows: [] }; }
}

export const sendCode = (kind) => ({ blocked: 409, box_not_empty: 409, not_started: 409, not_found: 404 })[kind] ?? 502;

export async function sendToOrch({ terminal, text, files, env = process.env, exec = spawnExec, terminals = null, feed = null, repo = null, interrupt = false } = {}) {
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
    if (interrupt) {
      const ir = await interruptOrch({ terminal: id, env, exec, terminals: list });
      if (!ir.ok) return ir;
    }
    const hc = makeRuntime("hc", { env, exec });
    let r, synced = null;
    if (feed) {
      const lead = (await listLiveOrchestrators({ file: feed, env, exec, terminals: list })).find((o) => o.terminal === id), leadRepo = lead?.repo ?? repo;
      if (leadRepo) ({ result: r, synced } = await deliverToLead({ file: feed, repo: leadRepo, terminal: id, msg: body, send: (line) => hc.send(id, line) }));
      else { r = await hc.send(id, body); synced = []; }
    } else r = await hc.send(id, body);
    return r.ok ? { ok: true, terminal: id, ...(synced ? { synced } : {}) } : { ok: false, code: sendCode(r.kind), terminal: id, ...(r.kind ? { kind: r.kind } : {}), error: r.note };
  } catch (e) { return { ok: false, code: 502, terminal: id, error: errOf(e) }; }
}

export const INTERRUPT_TIMEOUT = 10, INTERRUPT_TIMEOUT_MAX = 30;
export async function interruptOrch({ terminal, timeout = INTERRUPT_TIMEOUT, env = process.env, exec = spawnExec, terminals = null } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (code, error) => ({ ok: false, code, terminal: id, error });
  if (!ORCH_TERMINAL_RE.test(id)) return no(400, "terminal must match " + ORCH_TERMINAL_RE.source);
  const t = timeout ?? INTERRUPT_TIMEOUT;
  if (typeof t !== "number" || !Number.isFinite(t)) return no(400, "timeout must be a number of seconds");
  const secs = Math.min(INTERRUPT_TIMEOUT_MAX, Math.max(1, Math.round(t)));
  try {
    const list = terminals ?? (await hcTerminals(exec));
    if (!list.some((x) => x?.state === "live" && (bare(x.address) === id || x.name === id))) return no(404, "terminal not live in hc: " + id);
    const r = await exec(["hc", "interrupt", "--json", "--timeout", String(secs), id]);
    let result = null;
    try { const o = JSON.parse(String(r?.stdout ?? "").trim()); if (o && typeof o === "object") result = o; } catch {}
    if (r?.code === 0) return { ok: true, terminal: id, result };
    const said = [result?.error?.message, result?.error, result?.message].find((s) => typeof s === "string" && s.trim());
    const line = String(r?.stderr ?? "").trim().split("\n")[0] || (result ? "" : String(r?.stdout ?? "").trim().split("\n")[0]);
    return no(502, said || line || "hc interrupt exited " + r?.code);
  } catch (e) { return no(502, errOf(e)); }
}

export const ALLOWED_KEYS = new Set(["up", "down", "left", "right", "enter", "esc", "tab", "space", "backspace", "ctrl+c", "ctrl+d", "1", "2", "3", "4", "5", "y", "n"]);
export const SEND_KEYS_MAX = 8;

export async function sendKeysOrch({ terminal, keys, env = process.env, exec = spawnExec, terminals = null } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (code, error) => ({ ok: false, code, terminal: id, error });
  if (!ORCH_TERMINAL_RE.test(id)) return no(400, "terminal must match " + ORCH_TERMINAL_RE.source);
  if (!Array.isArray(keys) || !keys.length || keys.length > SEND_KEYS_MAX || !keys.every((k) => ALLOWED_KEYS.has(k))) return no(400, "keys must be 1 to " + SEND_KEYS_MAX + " of: " + [...ALLOWED_KEYS].join(", "));
  try {
    const list = terminals ?? (await hcTerminals(exec));
    if (!list.some((t) => t?.state === "live" && (bare(t.address) === id || t.name === id))) return no(404, "terminal not live in hc: " + id);
    const r = await exec(["hc", "keys", "--json", id, ...keys]);
    if (r?.code === 0) return { ok: true, terminal: id, keys };
    return no(502, String(r?.stderr || r?.stdout || "").trim().split("\n")[0] || "hc keys exited " + r?.code);
  } catch (e) { return no(502, errOf(e)); }
}

export const CARD_REQUEST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
export const CARD_MAX_QUESTIONS = 16, CARD_MAX_OPTIONS = 100, CARD_OTHER_MAX = 4000, CARD_QUESTION_MAX = 64 * 1024;

export function parseHelper(r) {
  const out = { header: null, end: null, error: null, lines: [] };
  for (const raw of String(r?.stdout ?? "").split("\n")) {
    if (!raw.trim()) continue;
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o?.type === "header") out.header = o;
    else if (o?.type === "end") out.end = o;
    else if (o?.type === "error") out.error = o.message || o.code || "flockbook-modfeed error";
    else if (o) out.lines.push(o);
  }
  if (!out.error && (!out.header || !out.end)) out.error = "flockbook-modfeed did not answer: " + (String(r?.stderr ?? "").trim().split("\n")[0] || "exit " + (r?.code ?? "?"));
  return out;
}

export function cleanAnswers(v, { draft = false } = {}) {
  if (!Array.isArray(v) || !v.length || v.length > CARD_MAX_QUESTIONS) throw new Error("answers must be an array of 1-" + CARD_MAX_QUESTIONS + " { picks, other? }");
  return v.map((a, i) => {
    if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error("answers[" + i + "] must be { picks, other? }");
    const picks = a.picks ?? [];
    if (!Array.isArray(picks) || !picks.every((n) => Number.isInteger(n) && n >= 0 && n < CARD_MAX_OPTIONS)) throw new Error("answers[" + i + "].picks must be option numbers");
    if (a.other !== undefined && a.other !== null && typeof a.other !== "string") throw new Error("answers[" + i + "].other must be a string");
    const other = String(a.other ?? "").trim();
    if (other.length > CARD_OTHER_MAX) throw new Error("answers[" + i + "].other is over " + CARD_OTHER_MAX + " characters");
    if (!draft && !picks.length && !other) throw new Error("answers[" + i + "] needs a pick or an own answer");
    const p = [...new Set(picks)].sort((x, y) => x - y);
    return other ? { picks: p, other } : { picks: p };
  });
}


async function askCard({ terminal, cmd, more = [], env, exec, terminals, timeoutMs }) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (code, error) => ({ ok: false, code, terminal: id, error });
  if (!ORCH_TERMINAL_RE.test(id)) return { no: no(400, "terminal must match " + ORCH_TERMINAL_RE.source) };
  try {
    const list = terminals ?? (await hcTerminals(exec));
    if (!liveTerminal(list, id)) return { no: no(404, "terminal not live in hc: " + id) };
    const ask = (...cache) => withTimeout(Promise.resolve().then(() => exec([modfeedBin(env), cmd, "--terminal", id, ...more, ...cache, "--home", herdrHome(env)])), timeoutMs);
    let a = parseHelper(await ask());
    if (!WIN && !a.error && agyLost(a.lines) && !a.lines.some((l) => l.type === "done" && l.result === "sent")) {
      const again = await withTimeout(withAgyCache({ terminal: id, env, exec }, (cache) => ask("--cache", cache)), timeoutMs).catch(() => null);
      const b = again && parseHelper(again);
      if (b && !b.error) a = b;
    }
    return a.error ? { no: no(502, a.error) } : { id, lines: a.lines };
  } catch (e) { return { no: no(502, errOf(e)) }; }
}

export async function readOrchCard({ terminal, all = false, answers = null, question = null, env = process.env, exec = spawnExec, terminals = null, timeoutMs = MODFEED_TIMEOUT_MS } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (error) => ({ ok: false, code: 400, terminal: id, error });
  const more = [];
  if (typeof all !== "boolean") return no("all must be a boolean");
  if (all) more.push("--all");
  if (answers !== null && answers !== undefined) {
    try { more.push("--answers", JSON.stringify(cleanAnswers(answers, { draft: true }))); } catch (e) { return no(errOf(e)); }
  }
  if (question !== null && question !== undefined) {
    const text = question && typeof question === "object" && !Array.isArray(question) && Array.isArray(question.questions) ? JSON.stringify(question) : "";
    if (!text || text.length > CARD_QUESTION_MAX) return no("question must be a card's question object under " + CARD_QUESTION_MAX / 1024 + " KB");
    more.push("--question", text);
  }
  const r = await askCard({ terminal, cmd: "card", more, env, exec, terminals, timeoutMs });
  if (r.no) return r.no;
  const line = r.lines.find((l) => l.type === "card");
  const card = line?.kind ? (({ type, ...c }) => c)(line) : null;
  return { ok: true, terminal: r.id, card, ...(line?.failed === true ? { failed: true } : {}) };
}

function doneOf(r) {
  if (r.no) return r.no;
  const done = r.lines.find((l) => l.type === "done");
  if (!done) return { ok: false, code: 502, terminal: r.id, error: "flockbook-modfeed did not say whether the keys went out" };
  const result = String(done.result ?? "");
  return { ok: true, terminal: r.id, sent: result === "sent", result, message: typeof done.message === "string" && done.message ? done.message : null };
}

const requestError = (request) => (typeof request === "string" && CARD_REQUEST_RE.test(request) ? null : "request must match " + CARD_REQUEST_RE.source);

export async function answerOrch({ terminal, request, answers, env = process.env, exec = spawnExec, terminals = null, timeoutMs = ANSWER_TIMEOUT_MS } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (error) => ({ ok: false, code: 400, terminal: id, error });
  if (!ORCH_TERMINAL_RE.test(id)) return no("terminal must match " + ORCH_TERMINAL_RE.source);
  const bad = requestError(request);
  if (bad) return no(bad);
  let list;
  try { list = cleanAnswers(answers); } catch (e) { return no(errOf(e)); }
  return doneOf(await askCard({ terminal: id, cmd: "answer", more: ["--request", request, "--answers", JSON.stringify(list)], env, exec, terminals, timeoutMs }));
}

export async function approveOrch({ terminal, request, allow, env = process.env, exec = spawnExec, terminals = null, timeoutMs = MODFEED_TIMEOUT_MS } = {}) {
  const id = typeof terminal === "string" ? bare(terminal) : "", no = (error) => ({ ok: false, code: 400, terminal: id, error });
  if (!ORCH_TERMINAL_RE.test(id)) return no("terminal must match " + ORCH_TERMINAL_RE.source);
  const bad = requestError(request);
  if (bad) return no(bad);
  if (typeof allow !== "boolean") return no("allow must be true or false");
  return doneOf(await askCard({ terminal: id, cmd: "approve", more: ["--request", request, allow ? "--allow" : "--deny"], env, exec, terminals, timeoutMs }));
}

export const UPLOAD_MAX = 10 * 1024 * 1024, SEND_FILES_MAX = 10, PIC_BOX = "640x640", PASTE_KEEP_MS = 24 * 3600 * 1000;
export const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
export const EXT_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
export const pasteDir = (env = process.env) => herdrHome(env) + "/flockbook/paste";
export const picturesDir = (env = process.env) => herdrHome(env) + "/flockbook/pictures";
const extOf = (p) => (/\.([A-Za-z0-9]+)$/.exec(String(p)) ?? [])[1]?.toLowerCase() ?? "";
export const typeOfPath = (p) => EXT_TYPES[extOf(p)] ?? null;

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
function imageIn(path, dir) {
  if (typeof path !== "string" || !path || path.length > 4096 || path.includes("\0") || !isAbsolute(path)) return null;
  const root = real(dir), p = real(path);
  if (!root || !p || dirname(p) !== root || !typeOfPath(p)) return null;
  try { return statSync(p).isFile() ? dir.replace(/\/+$/, "") + "/" + basename(p) : null; } catch { return null; }
}
export const pasteFile = (path, env = process.env) => imageIn(path, pasteDir(env));
export const pasteUrl = (path) => "/api/orch/pic?path=" + encodeURIComponent(path);

const stamp = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("") + "-" + [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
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
    try { for (const f of readdirSync(dir)) if (/^web-.*\.(png|jpg|webp|gif)$/.test(f)) { const p = dir + "/" + f; if (now - statSync(p).mtimeMs > PASTE_KEEP_MS) unlinkSync(p); } } catch {}
    const name = "web-" + stamp(new Date(now)) + "-" + rand() + "." + ext, path = dir + "/" + name;
    writeFileSync(path, b, { flag: "wx", mode: 0o600 });
    return { ok: true, path, name, url: pasteUrl(path), bytes: b.length, type: mime };
  } catch (e) { return { ok: false, code: 500, error: "the picture could not be saved: " + errOf(e) }; }
}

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
export function pastePaths(text, env = process.env) {
  const dir = pasteDir(env), s = String(text ?? ""), out = [];
  for (let i = s.indexOf(dir + "/"); i >= 0; i = s.indexOf(dir + "/", i + 1)) {
    const name = PASTE_NAME.exec(s.slice(i + dir.length + 1))?.[0];
    const p = name && pasteFile(dir + "/" + name, env);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}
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

export async function helperCommands({ env = process.env, exec = spawnExec, timeoutMs = 5000 } = {}) {
  try {
    const r = await withTimeout(Promise.resolve().then(() => exec([modfeedBin(env), "version", "--home", herdrHome(env)])), timeoutMs);
    for (const line of String(r?.stdout ?? "").split("\n")) {
      try { const o = JSON.parse(line); if (o?.type === "version" && Array.isArray(o.commands)) return o.commands.map(String); } catch {}
    }
  } catch {}
  return [];
}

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
