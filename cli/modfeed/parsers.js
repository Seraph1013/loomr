// Session log parsers + feed/cursor/splice + search + links/resources for flockbook-modfeed (Protocol v1).
// Native JS, no external programs: Claude Code, pi, Codex and AGY logs all become Protocol v1 rows.
import { createHash } from "node:crypto";
import {
  closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute as nodeIsAbs, join as nodeJoin, resolve as nodeResolve } from "node:path";
import { DOC_EXTS, normPath } from "../platform.js";

export const TEXT_CAP = 20000;
export const OUTPUT_CAP = 400;
export const BYTES = 2 * 1024 * 1024;           // initial tail and one --before / --after page
export const MAX_SPAN = 8 * 1024 * 1024;        // largest range re-read on growth
export const SEARCH_MAX = 8 * 1024 * 1024;      // largest empty-range step-back
export const SEARCH_BYTES = 64 * 1024 * 1024;   // default search read
export const SEARCH_LIMIT = 500;
export const MAX_LINE = 64 * 1024 * 1024;
const MAX_OUTPUT_RAW = 4096;

// ── small helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK64 = (1n << 64n) - 1n;

export function fnv1a(s) {
  let h = FNV_OFFSET;
  const bytes = Buffer.from(String(s ?? ""), "utf8");
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * FNV_PRIME) & MASK64;
  }
  return h.toString(16);
}

export function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function fingerprintBase64(b64) {
  return sha256Hex(Buffer.from(String(b64 ?? ""), "utf8")).slice(0, 16);
}

export function fingerprintPath(p) {
  return sha256Hex(Buffer.from(String(p ?? ""), "utf8")).slice(0, 16);
}

export function cutText(s, n = TEXT_CAP) {
  const str = String(s ?? "");
  if (str.length <= n) return str;
  return str.slice(0, n) + "…";
}

export function trimText(s) {
  return String(s ?? "").trim();
}

function capDetail(s, n = MAX_OUTPUT_RAW) {
  const str = String(s ?? "");
  if (str.length <= n) return str;
  return str.slice(0, n) + "…";
}

function parseJsonLine(line) {
  const t = String(line ?? "").trim();
  if (!t) return null;
  try {
    const v = JSON.parse(t);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/;
export function parseTimestamp(v) {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v > 1e11 ? Math.round(v) : Math.round(v * 1000);
  }
  if (typeof v !== "string") return null;
  const m = ISO_RE.exec(v.trim());
  if (!m) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  const [, y, mo, d, h, mi, s, frac, zone] = m;
  let ms = 0;
  if (frac) ms = Number((frac + "000").slice(0, 3));
  const local = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms);
  if (!Number.isFinite(local)) return null;
  let offMin = 0;
  if (zone !== "Z") {
    const sign = zone[0] === "-" ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const oh = Number(digits.slice(0, 2));
    const om = Number(digits.slice(2));
    if (oh > 23 || om > 59) return null;
    offMin = sign * (oh * 60 + om);
  }
  return local - offMin * 60000;
}

function isObj(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}

function str(v) {
  return typeof v === "string" ? v : undefined;
}

function hasPrefix(s, p) {
  return typeof s === "string" && s.startsWith(p);
}

// ── images: pure-JS header parse, base64 decode, fingerprint, refs ──────────────────────────────────────────────────────
export function decodeBase64(text) {
  // Like Foundation's Data(base64Encoded:options:.ignoreUnknownCharacters): skip non-alphabet chars, require groups of 4.
  const s = String(text ?? "");
  let clean = "";
  let pad = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s[i];
    if (ch === "=") { pad++; continue; }
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || ch === "+" || ch === "/") {
      if (pad > 0) return null;
      clean += ch;
    }
  }
  if (((clean.length + pad) & 3) !== 0 || pad > 2) return null;
  // pad the base64 string with '=' to a multiple of 4 for Buffer
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  try {
    return Buffer.from(padded, "base64");
  } catch {
    return null;
  }
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Pure JS image header parse: PNG, GIF, WebP (VP8/VP8L/VP8X), JPEG segments.
export function headerFromBytes(b) {
  if (!b || b.length < 4) return null;
  const be16 = (i) => (b[i] << 8) | b[i + 1];
  const le16 = (i) => b[i] | (b[i + 1] << 8);
  const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const ok = (format, w, h) => (w > 0 && h > 0 ? { format, width: w, height: h } : null);
  if (b.length >= 24 && b.subarray(0, 8).equals(PNG_SIG) && b.subarray(12, 16).toString("latin1") === "IHDR") {
    return ok("png", (be16(16) << 16) | be16(18), (be16(20) << 16) | be16(22));
  }
  if (b.length >= 10) {
    const sig = b.subarray(0, 6).toString("latin1");
    if (sig === "GIF87a" || sig === "GIF89a") return ok("gif", le16(6), le16(8));
  }
  if (b.length >= 16 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") {
    const four = b.subarray(12, 16).toString("latin1");
    if (four === "VP8X") {
      if (b.length < 30) return null;
      return ok("webp", le24(24) + 1, le24(27) + 1);
    }
    if (four === "VP8L") {
      if (b.length < 25 || b[20] !== 0x2f) return null;
      const bits = le16(21) | (le16(23) << 16);
      return ok("webp", (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (four === "VP8 ") {
      if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
      return ok("webp", le16(26) & 0x3fff, le16(28) & 0x3fff);
    }
    return null;
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i += 1; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xda || m === 0xd9) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 > b.length) return null;
      return ok("jpeg", be16(i + 7), be16(i + 5));
    }
    const len = be16(i + 2);
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

export function headerBase64(b64) {
  const s = String(b64 ?? "");
  for (const chars of [64, 87384]) {
    const head = s.slice(0, chars);
    const cut = head.slice(0, Math.floor(head.length / 4) * 4);
    const bytes = decodeBase64(cut);
    if (bytes) {
      const h = headerFromBytes(bytes);
      if (h) return h;
      if (!(head.length === chars && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8)) return null;
    } else {
      return null;
    }
  }
  return null;
}

function base64OfBlock(b) {
  if (!isObj(b)) return null;
  if (b.type === "image") {
    if (isObj(b.source)) return b.source.type === "base64" && typeof b.source.data === "string" ? b.source.data : null;
    return typeof b.data === "string" ? b.data : null;
  }
  if (b.type === "input_image") {
    const url = str(b.image_url);
    if (!url || !url.startsWith("data:image/")) return null;
    const comma = url.indexOf(",");
    if (comma < 0) return null;
    if (!url.slice(0, comma).endsWith(";base64")) return null;
    return url.slice(comma + 1);
  }
  return null;
}

function foundBlocks(v, call, out) {
  if (!Array.isArray(v)) return;
  for (const b of v) {
    if (!isObj(b)) continue;
    const b64 = base64OfBlock(b);
    if (b64 != null) { out.push({ base64: b64, call }); continue; }
    if (b.type === "tool_result" && typeof b.tool_use_id === "string") foundBlocks(b.content, b.tool_use_id, out);
  }
}

function foundCodex(payload) {
  const ty = str(payload?.type) ?? "";
  const out = [];
  if (ty === "message") foundBlocks(payload.content, null, out);
  else if (ty.endsWith("_output")) foundBlocks(payload.output, str(payload.call_id) ?? null, out);
  return out;
}

function foundMessage(m) {
  const call = str(m?.role) === "toolResult" ? (str(m.toolCallId) ?? null) : null;
  const out = [];
  foundBlocks(m?.content, call, out);
  return out;
}

// Exposed for `picture` and tests: the pictures in a parsed log line, in order.
export function foundInLine(o) {
  if (!isObj(o)) return [];
  if (isObj(o.payload)) return foundCodex(o.payload);
  if (isObj(o.message)) return foundMessage(o.message);
  return [];
}

export function imageRefs(found, offset) {
  const out = [];
  found.forEach((f, i) => {
    const h = headerBase64(f.base64);
    if (!h) return;
    out.push({ format: h.format, width: h.width, height: h.height, offset: offset ?? null, index: i, digest: fingerprintBase64(f.base64), call: f.call ?? null, file: null });
  });
  return out;
}

export function fileUrlPath(uri) {
  if (typeof uri !== "string") return null;
  const low = uri.slice(0, 7).toLowerCase();
  if (low !== "file://") return null;
  let rest = uri.slice(7);
  if (rest.slice(0, 9).toLowerCase() === "localhost") rest = rest.slice(9);
  else if (!rest.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(rest)) return null;
  const cut = rest.search(/[?#]/);
  if (cut >= 0) rest = rest.slice(0, cut);
  if (!rest.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(rest)) return null;
  let decoded;
  try { decoded = decodeURIComponent(rest); } catch { return null; }
  if (decoded.includes("\0") || decoded.includes("\n") || decoded.includes("\r")) return null;
  if (decoded.split("/").includes("..")) return null;
  // file:///C:/... on Windows -> C:/...
  if (/^\/[A-Za-z]:[\\/]/.test(decoded)) decoded = decoded.slice(1);
  if (decoded.startsWith("//")) return null;
  return decoded;
}

export function fileRef(uri, index) {
  const path = fileUrlPath(uri);
  if (!path) return null;
  let st;
  try { st = statSync(path); } catch { return null; }
  if (!st.isFile() || st.size > 32 * 1024 * 1024) return null;
  let head;
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(Math.min(64 * 1024, st.size));
      const n = readSync(fd, buf, 0, buf.length, 0);
      head = buf.subarray(0, n);
    } finally { closeSync(fd); }
  } catch { return null; }
  const h = headerFromBytes(head);
  if (!h) return null;
  return { format: h.format, width: h.width, height: h.height, offset: null, index, digest: fingerprintPath(path), call: null, file: path };
}

// ── hc note + user text semantics ───────────────────────────────────────────────────────────────────────────────────────
const HC_RE = /^<hc((?:\s+[\w-]+="[^"]*")*)\s*>([\s\S]*)<\/hc>$/;
const HC_FROM_RE = /\sfrom="([^"]*)"/;
const VISIBLE_TAGS = new Set(["pasted_content", "hc"]);
const TAG_RE = /^<([A-Za-z_][\w-]*)/;
const PASTED_RE = /<pasted_content(?: id="([^"]*)")?>/;

export function hcNote(t) {
  const s = trimText(t);
  const m = HC_RE.exec(s);
  if (!m) return null;
  const body = m[2] ?? "";
  if (body.includes("</hc>")) return null;
  const fm = HC_FROM_RE.exec(m[1] ?? "");
  return { from: fm ? fm[1] : "", text: trimText(body) };
}

function unwrapPasted(t) {
  const parts = [];
  let rest = t;
  while (true) {
    const open = PASTED_RE.exec(rest);
    if (!open) break;
    const whole = open[0];
    parts.push(rest.slice(0, open.index));
    const close = open[1] != null ? `</pasted_content id="${open[1]}">` : "</pasted_content>";
    const body = rest.slice(open.index + whole.length);
    const c = body.indexOf(close);
    if (c >= 0) { parts.push(body.slice(0, c)); rest = body.slice(c + close.length); }
    else { parts.push(body); rest = ""; }
  }
  parts.push(rest);
  return parts.map((p) => trimText(p)).filter((p) => p.length > 0).join("\n\n");
}

function isInjected(t) {
  if (hasPrefix(t, "<")) return true;
  if (hasPrefix(t, "[Request interrupted")) return true;
  if (hasPrefix(t, "Caveat:")) return true;
  return false;
}

export function userVisible(t) {
  if (hasPrefix(t, "<")) {
    const m = TAG_RE.exec(t);
    if (!m) return null;
    if (!VISIBLE_TAGS.has(m[1])) return null;
  } else if (isInjected(t)) {
    return null;
  }
  if (!t.includes("<pasted_content")) return t;
  const out = unwrapPasted(t);
  return out.length ? out : null;
}

export function rowUserText(s) {
  const note = hcNote(s);
  if (note) return { text: cutText(note.text, TEXT_CAP), from: note.from };
  return { text: cutText(s, TEXT_CAP), from: null };
}

// ── tool labels/helpers ──────────────────────────────────────────────────────────────────────────────────────────────────
const LABEL_DEFS = {
  Read: ["doc.text", "Read a file", "Read %d files"],
  Edit: ["pencil", "Edited a file", "Edited %d files"],
  MultiEdit: ["pencil", "Edited a file", "Edited %d files"],
  NotebookEdit: ["pencil", "Edited a file", "Edited %d files"],
  Write: ["square.and.pencil", "Wrote a file", "Wrote %d files"],
  Bash: ["terminal", "Ran a command", "Ran %d commands"],
  BashOutput: ["terminal", "Ran a command", "Ran %d commands"],
  Monitor: ["terminal", "Ran a command", "Ran %d commands"],
  Grep: ["magnifyingglass", "Searched the code", "Searched the code %d times"],
  Glob: ["magnifyingglass", "Searched the code", "Searched the code %d times"],
  WebFetch: ["globe", "Searched the web", "Searched the web %d times"],
  WebSearch: ["globe", "Searched the web", "Searched the web %d times"],
  Agent: ["person.2", "Delegated a task", "Delegated %d tasks"],
  Task: ["person.2", "Delegated a task", "Delegated %d tasks"],
  TodoWrite: ["checklist", "Updated the to-do list", null],
};

function label(tool) {
  if (LABEL_DEFS[tool]) {
    const [symbol, singular, plural] = LABEL_DEFS[tool];
    return { symbol, singular, plural };
  }
  if (hasPrefix(tool, "mcp__")) return { symbol: "puzzlepiece.extension", singular: "Used a connector", plural: "Used connectors %d times" };
  return { symbol: "wrench", singular: `Used ${tool}`, plural: null };
}

function verb(tool) {
  switch (tool) {
    case "Bash": return "run a command";
    case "Edit": case "MultiEdit": case "NotebookEdit": return "edit a file";
    case "Write": return "write a file";
    case "Read": return "read a file";
    case "WebFetch": case "WebSearch": return "use the web";
    default: return `use ${tool}`;
  }
}

const CODEX_LABELS = {
  exec: ["terminal", "Ran a command", "Ran %d commands"],
  exec_command: ["terminal", "Ran a command", "Ran %d commands"],
  shell: ["terminal", "Ran a command", "Ran %d commands"],
  local_shell: ["terminal", "Ran a command", "Ran %d commands"],
  "container.exec": ["terminal", "Ran a command", "Ran %d commands"],
  write_stdin: ["terminal", "Ran a command", "Ran %d commands"],
  apply_patch: ["pencil", "Edited files", "Edited files %d times"],
  web_search: ["globe", "Searched the web", "Searched the web %d times"],
  "web.run": ["globe", "Searched the web", "Searched the web %d times"],
  update_plan: ["checklist", "Updated the plan", null],
};

function codexLabel(tool) {
  if (CODEX_LABELS[tool]) {
    const [symbol, singular, plural] = CODEX_LABELS[tool];
    return { symbol, singular, plural };
  }
  return { symbol: "wrench", singular: `Used ${tool}`, plural: null };
}

function piTool(name) {
  switch (name) {
    case "bash": return "Bash";
    case "read": return "Read";
    case "edit": return "Edit";
    case "write": return "Write";
    case "grep": return "Grep";
    case "find": case "ls": return "Glob";
    case "subagent": case "subagent_start": return "Agent";
    default: return name;
  }
}

function agyTool(name) {
  switch (name) {
    case "run_command": return "Bash";
    case "view_file": case "read_file": return "Read";
    case "write_to_file": case "write_file": return "Write";
    case "replace_file_content": case "multi_replace_file_content": return "Edit";
    case "grep_search": case "find_by_name": case "list_dir": case "code_search": return "Grep";
    case "read_url_content": case "search_web": case "execute_url": return "WebFetch";
    case "invoke_subagent": return "Agent";
    default: return name;
  }
}

function summaryText(name, input) {
  const keys = name === "Bash" ? ["command"]
    : (name === "Read" || name === "Write" || name === "Edit" || name === "MultiEdit") ? ["file_path", "path"]
    : name === "NotebookEdit" ? ["notebook_path", "file_path"]
    : (name === "Task" || name === "Agent") ? ["description", "prompt"]
    : [];
  for (const k of keys) {
    const s = str(input?.[k]);
    if (s) return s;
  }
  const sorted = Object.keys(input ?? {}).sort();
  for (const k of sorted) {
    const s = str(input[k]);
    if (s) return s;
  }
  return name;
}

function commandText(name, input) {
  for (const k of ["command", "file_path", "path", "url", "query", "pattern", "description"]) {
    const s = str(input?.[k]);
    if (s) return s;
  }
  return name;
}

function resultText(v) {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.filter(isObj).map((b) => str(b.text) ?? "").join("\n");
  return "";
}

function resultTextCut(v) {
  if (typeof v === "string") return cutText(v, MAX_OUTPUT_RAW);
  return cutText(resultText(v), MAX_OUTPUT_RAW);
}

// ── questions from logs ─────────────────────────────────────────────────────────────────────────────────────────────────
const RECOMMENDED_SUFFIXES = ["(Recommended)", "\uff08Recommended\uff09", "\uff08\u5efa\u8b70\uff09", "(\u5efa\u8b70)", "\uff08\u63a8\u85a6\uff09", "(\u63a8\u85a6)"];

function stripRecommended(raw) {
  const label = trimText(raw);
  for (const suf of RECOMMENDED_SUFFIXES) {
    if (label.endsWith(suf)) return { label: trimText(label.slice(0, -suf.length)), recommended: true };
  }
  return { label, recommended: false };
}

function questionFromQuestions(agent, toolUseId, questions, delivery = "picker") {
  return { toolUseId, agent, delivery, state: "pending", questions };
}

function claudeQuestion(id, input) {
  const qs = input?.questions;
  if (!Array.isArray(qs) || qs.length === 0) return null;
  const questions = qs.filter(isObj).map((q) => {
    const text = str(q.question) ?? "";
    const options = Array.isArray(q.options)
      ? q.options.filter(isObj).map((o) => {
          const { label: l, recommended } = stripRecommended(str(o.label) ?? "");
          return { label: l, detail: str(o.description) ?? "", recommended };
        })
      : [];
    return { id: text, header: str(q.header) ?? "", text, multi: Boolean(q.multiSelect), options };
  });
  return questionFromQuestions("claude", id, questions, "picker");
}

function unescapeQuoted(s) {
  return s.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function claudeQuestionState(q, isError, toolUseResult, text) {
  if (isError) return { state: "declined", answers: null };
  let byQuestion = null;
  let result = null;
  if (isObj(toolUseResult)) result = toolUseResult;
  else if (typeof toolUseResult === "string") {
    try { const v = JSON.parse(toolUseResult); if (isObj(v)) result = v; } catch {}
  }
  if (result && isObj(result.answers)) {
    byQuestion = {};
    for (const [k, v] of Object.entries(result.answers)) if (typeof v === "string") byQuestion[k] = v;
  } else {
    byQuestion = {};
    const re = /"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(text ?? ""))) byQuestion[unescapeQuoted(m[1])] = unescapeQuoted(m[2]);
  }
  const any = q.questions.some((x) => byQuestion[x.id] != null);
  if (!any) return { state: "answered", answers: null };
  return { state: "answered", answers: q.questions.map((x) => byQuestion[x.id] ?? "") };
}

function codexQuestion(name, callId, argumentsRaw) {
  if (name !== "request_user_input" && name !== "request_user_input_async") return null;
  let o;
  try { o = JSON.parse(argumentsRaw ?? ""); } catch { return null; }
  const qs = o?.questions;
  if (!Array.isArray(qs) || qs.length === 0) return null;
  const questions = qs.filter(isObj).map((q, k) => {
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const options = rawOpts.map((o2) => {
      if (typeof o2 === "string") { const { label, recommended } = stripRecommended(o2); return { label, detail: "", recommended }; }
      if (!isObj(o2)) return null;
      const { label, recommended } = stripRecommended(str(o2.label) ?? "");
      return { label, detail: str(o2.description) ?? "", recommended };
    }).filter(Boolean);
    const text = str(q.question) ?? str(q.title) ?? "";
    return { id: str(q.id) ?? `q${k}`, header: str(q.header) ?? "", text, multi: Boolean(q.multiSelect ?? q.multi_select), options };
  });
  const delivery = name === "request_user_input" ? "picker" : "message";
  return questionFromQuestions("codex", callId, questions, delivery);
}

function codexQuestionState(q, output) {
  let o = null;
  try { o = JSON.parse(output ?? ""); } catch {}
  if (q.delivery === "message" && isObj(o) && o.accepted === true) return null;
  if (!isObj(o) || !isObj(o.answers)) return { state: "declined", answers: null };
  const any = q.questions.some((question) => {
    const a = o.answers[question.id];
    return isObj(a) && Array.isArray(a.answers);
  });
  if (!any) return { state: "answered", answers: null };
  const answers = q.questions.map((question) => {
    const a = o.answers[question.id];
    const list = isObj(a) && Array.isArray(a.answers) ? a.answers.filter((x) => typeof x === "string") : [];
    if (!list.length) return "";
    const notes = list.filter((x) => x.startsWith("user_note: ")).map((x) => x.slice(11));
    let picks = list.filter((x) => !x.startsWith("user_note: "));
    if (notes.length) picks = picks.filter((x) => x !== "None of the above");
    picks = picks.concat(notes);
    return picks.join(", ");
  });
  return { state: "answered", answers };
}

function agyQuestion(id, input) {
  const qs = input?.questions;
  if (!Array.isArray(qs) || qs.length === 0) return null;
  const questions = qs.filter(isObj).map((q, k) => ({
    id: `q${k}`,
    header: "",
    text: str(q.question) ?? "",
    multi: Boolean(q.is_multi_select),
    options: Array.isArray(q.options) ? q.options.filter((x) => typeof x === "string").map((l) => ({ label: l, detail: "", recommended: false })) : [],
  }));
  return questionFromQuestions("agy", id, questions, "picker");
}

function agyQuestionState(q, text) {
  const byIndex = new Map();
  const re = /^A(\d+): (.*)$/gm;
  let m;
  while ((m = re.exec(text ?? ""))) {
    const i = Number(m[1]);
    if (Number.isFinite(i)) byIndex.set(i - 1, trimText(m[2]));
  }
  if (byIndex.size > 0 && [...byIndex.values()].every((v) => v === "User Skipped")) return { state: "declined", answers: null };
  const vals = [];
  let any = false;
  for (let i = 0; i < q.questions.length; i++) {
    const v = byIndex.get(i);
    if (v != null && v !== "User Skipped") { vals.push(v); any = true; } else vals.push("");
  }
  if (!any) return { state: "answered", answers: null };
  return { state: "answered", answers: vals };
}

function setQuestionState(q, st) {
  q.state = st.state;
  if (st.answers) q.answers = st.answers;
  else delete q.answers;
}

export function serializeQuestion(q) {
  const out = {
    toolUseId: q.toolUseId,
    agent: q.agent,
    delivery: q.delivery || "picker",
    state: q.state || "pending",
    questions: (q.questions || []).map((x) => ({
      id: x.id ?? "",
      header: x.header ?? "",
      text: x.text ?? "",
      multi: Boolean(x.multi),
      options: (x.options || []).map((o) => ({ label: o.label ?? "", detail: o.detail ?? "", recommended: Boolean(o.recommended) })),
    })),
  };
  if (Array.isArray(q.answers)) out.answers = q.answers;
  return out;
}

// ── AGY helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function agyRequest(raw) {
  const s = String(raw ?? "");
  const a = s.indexOf("<USER_REQUEST>");
  if (a >= 0) {
    const rest = s.slice(a + "<USER_REQUEST>".length);
    const e = rest.indexOf("</USER_REQUEST>");
    return trimText(e >= 0 ? rest.slice(0, e) : rest);
  }
  const t = trimText(s);
  if (t.startsWith("<")) return null;
  return t;
}

function agySummary(args, fallback) {
  for (const k of ["CommandLine", "AbsolutePath", "TargetFile", "Path", "DirectoryPath", "SearchPath", "Query", "Pattern", "Url", "toolSummary"]) {
    const s = str(args?.[k]);
    if (s) return s;
  }
  return fallback;
}

function agyResult(raw) {
  const lines = String(raw ?? "").split("\n")
    .filter((l) => !l.startsWith("Created At: ") && !l.startsWith("Completed At: "))
    .map((l) => l.replace(/^\t+/, ""));
  return trimText(lines.join("\n"));
}

function agyMedia(o) {
  if (!Array.isArray(o?.media)) return [];
  const out = [];
  o.media.forEach((m, i) => {
    if (!isObj(m) || !(str(m.mime_type) ?? "").startsWith("image/")) return;
    const uri = str(m.uri);
    if (!uri) return;
    const ref = fileRef(uri, i);
    if (ref) out.push(ref);
  });
  return out;
}

const PI_TYPES = new Set([
  "session", "message", "model_change", "thinking_level_change", "custom", "custom_message", "session_info",
  "compaction", "context_edit", "branch_summary", "title", "title_change", "model_usage", "service_tier_change",
  "label", "session_init", "reset_boundary", "mode_change", "ttsr_injection", "credential_pin",
]);

function piRenders(o) {
  if (o.type === "message") return str(o.message?.role) !== "system";
  return o.type === "compaction" || o.type === "custom_message";
}

function isAgy(o) {
  return !("uuid" in o) && typeof o.step_index === "number" && typeof o.type === "string" && typeof o.source === "string";
}

// ── Conversation Parser (Claude / Codex / pi / AGY) ──────────────────────────────────────────────────────────────────────
export class ConversationParser {
  constructor() {
    this.done = [];
    this.run = [];
    this.runKey = "";
    this.openToolUses = new Map();
    this.openDetails = new Map();
    this.openOrder = [];
    this.callTs = new Map();
    this.lineTs = null;
    this.lineOffset = null;
    this.lineCwd = null;
    this.cwds = [];
    this.callById = new Map();
    this.runsByKey = new Map();
    this.questionAt = new Map();
    this.continuedIn = null;
    this.thought = null;
    this.pi = { parent: new Map(), lines: new Map(), offsets: new Map(), last: null, replaying: false };
    this.agy = { slot: new Map(), slotOf: new Map(), early: new Map(), injected: new Set(), callStep: new Map() };
    this.codexSeq = 0;
    this.late = 0;
    this.seq = 0;
  }

  // info and list getters for search/resources
  piOffset(id) {
    const pi = this.pi;
    if (pi.offsets.has(id)) return pi.offsets.get(id);
    const k = id.lastIndexOf("-");
    if (k > 0) {
      const base = id.slice(0, k);
      if (pi.offsets.has(base)) return pi.offsets.get(base);
    }
    return undefined;
  }

  makeChips(run, key, at) {
    const order = [];
    const counts = new Map();
    const labels = new Map();
    const groups = new Map();
    for (const r of run) {
      const k = r.label.singular;
      if (!counts.has(k)) { order.push(k); labels.set(k, r.label); }
      counts.set(k, (counts.get(k) || 0) + 1);
      const call = this.callById.get(r.id);
      if (call) {
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(call);
      }
    }
    const chips = order.map((k) => {
      const l = labels.get(k);
      const n = counts.get(k);
      const text = n > 1 && l.plural ? l.plural.replace("%d", String(n)) : l.singular;
      return { symbol: l.symbol, text, calls: groups.get(k) || [] };
    });
    return { id: `tools-${key}`, kind: "tools", ts: at ?? null, chips };
  }

  buildItems() {
    const out = this.done.map((it) => {
      if (it.kind === "tools" && it._key != null) return this.makeChips(this.runsByKey.get(it._key) || [], it._key, it.ts);
      return it;
    });
    const run = this.run.slice();
    let perm = null;
    if (this.openOrder.length) {
      const last = this.openOrder[this.openOrder.length - 1];
      if (this.openToolUses.has(last)) {
        let idx = -1;
        for (let i = run.length - 1; i >= 0; i--) if (run[i].id === last) { idx = i; break; }
        if (idx >= 0) {
          const t = run.splice(idx, 1)[0];
          const title = `Wants to ${verb(t.tool)}`;
          perm = {
            id: `perm-${last}`, kind: "perm", ts: this.callTs.get(last) ?? null, text: title,
            perm: { title, command: this.openToolUses.get(last), tool: t.tool, toolUseId: last, state: "pending" },
          };
        }
      }
    }
    if (run.length) out.push(this.makeChips(run, this.runKey, this.callTs.get(run[0].id) ?? null));
    if (perm) out.push(perm);
    return out;
  }

  flush() {
    if (!this.run.length) return;
    const run = this.run;
    this.run = [];
    const key = this.runKey;
    this.runsByKey.set(key, run);
    this.done.push({ id: `tools-${key}`, kind: "tools", _key: key, ts: this.callTs.get(run[0].id) ?? null });
  }

  closeCall(id) {
    this.openToolUses.delete(id);
    this.openDetails.delete(id);
    this.openOrder = this.openOrder.filter((x) => x !== id);
  }

  openCall(id, name, lbl, openCmd, call) {
    this.run.push({ tool: name, label: lbl, id });
    this.callTs.set(id, this.lineTs);
    if (openCmd != null) {
      this.openToolUses.set(id, openCmd);
      this.openOrder.push(id);
    }
    this.callById.set(id, call);
  }

  setQuestionStateAt(at, st) {
    const it = this.done[at];
    if (it && it.kind === "question" && it.question) setQuestionState(it.question, st);
  }

  newCall(id, name) {
    return { id, tool_name: name, name, summary: "", detail: "", output: null, is_error: false, images: [], ts: this.lineTs, cwd: this.lineCwd };
  }

  // ── entry point ──
  feed(line, offset = null) {
    const o = parseJsonLine(line);
    if (!o) return;
    this.lineTs = parseTimestamp(o.timestamp);
    this.lineOffset = offset;
    this.lineCwd = str(o.cwd) ?? null;
    if (this.lineCwd && !this.cwds.includes(this.lineCwd)) this.cwds.push(this.lineCwd);
    if (isObj(o.payload)) {
      this.feedCodex(o, o.payload, offset);
      return;
    }
    if (isAgy(o)) {
      this.feedAgy(o);
      return;
    }
    if (!("uuid" in o) && typeof o.type === "string" && PI_TYPES.has(o.type)) {
      this.feedPi(o, line, offset);
      return;
    }
    const ty = str(o.type);
    this.continuedIn = ty === "continued-in" ? (str(o.continuedInSessionId) ?? null) : null;
    if (o.isSidechain === true) return;
    if (ty === "attachment") { this.feedQueued(o); return; }
    if (ty === "queue-operation") return;
    if (ty !== "user" && ty !== "assistant") return;
    this.feedClaudeLine(o, ty, offset);
  }

  feedClaudeLine(o, ty, offset) {
    const msg = o.message;
    if (!isObj(msg)) return;
    const isUser = ty === "user";
    const offsetForId = offset ?? this.seq++;
    const uuid = str(o.uuid) ?? `cl${offsetForId}`;
    const meta = o.isMeta === true;
    const compactFlag = o.isCompactSummary === true;
    let blocks;
    if (typeof msg.content === "string") blocks = [{ type: "text", text: msg.content }];
    else if (Array.isArray(msg.content)) blocks = msg.content.filter(isObj);
    else blocks = [];
    const pics = isUser && !meta && !compactFlag ? imageRefs(foundMessage(msg), offset) : [];
    const firstNew = this.done.length;
    const messageId = str(msg.id) ?? null;

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const bid = `${uuid}-${i}`;
      const kind = str(b.type);
      if (kind === "thinking" || kind === "redacted_thinking") {
        const words = trimText(str(b.thinking) ?? "");
        if (!isUser && words) this.thought = { bid, messageId, words };
        continue;
      }
      if (this.thought) {
        const th = this.thought;
        this.thought = null;
        if (kind === "tool_use" && !isUser && th.messageId === messageId) {
          this.flush();
          this.done.push({ id: th.bid, kind: "assistant", text: th.words, ts: this.lineTs, cwd: this.lineCwd });
        }
      }
      if (kind === "text") {
        const t = trimText(str(b.text) ?? "");
        if (!t) continue;
        if (isUser) {
          if (compactFlag || hasPrefix(t, "This session is being continued")) {
            this.flush();
            this.done.push({ id: bid, kind: "status", text: "Context compacted", ts: this.lineTs });
            continue;
          }
          if (meta) continue;
          const shown = userVisible(t);
          if (shown == null) continue;
          this.flush();
          this.done.push({ id: bid, kind: "user", text: shown, ts: this.lineTs, images: [] });
        } else {
          this.flush();
          this.done.push({ id: bid, kind: "assistant", text: t, ts: this.lineTs, cwd: this.lineCwd });
        }
      } else if (kind === "tool_use") {
        if (isUser) continue;
        const name = str(b.name) ?? "tool";
        const input = isObj(b.input) ? b.input : {};
        const id = str(b.id) ?? bid;
        if (name === "AskUserQuestion") {
          const q = claudeQuestion(id, input);
          if (q) {
            this.flush();
            this.questionAt.set(id, this.done.length);
            this.done.push({ id: `q-${id}`, kind: "question", question: q, ts: this.lineTs });
            continue;
          }
        }
        if (!this.run.length) this.runKey = bid;
        this.run.push({ tool: name, label: label(name), id });
        this.callTs.set(id, this.lineTs);
        this.openToolUses.set(id, commandText(name, input));
        if (name === "Bash" && str(input.description)) this.openDetails.set(id, str(input.description));
        this.openOrder.push(id);
        const call = this.newCall(id, name);
        call.summary = summaryText(name, input);
        call.detail = capDetail(JSON.stringify(input));
        this.callById.set(id, call);
      } else if (kind === "tool_result") {
        const id = str(b.tool_use_id);
        if (!id) continue;
        if (this.questionAt.has(id)) {
          const at = this.questionAt.get(id);
          const it = this.done[at];
          if (it && it.kind === "question") {
            const st = claudeQuestionState(it.question, b.is_error === true, o.toolUseResult, resultText(b.content));
            setQuestionState(it.question, st);
            this.questionAt.delete(id);
            continue;
          }
        }
        const c = this.callById.get(id);
        if (c) {
          c.output = resultTextCut(b.content);
          c.is_error = b.is_error === true;
          c.images = pics.filter((p) => p.call === id);
        } else {
          this.late++;
        }
        this.closeCall(id);
      }
    }
    const own = pics.filter((p) => p.call == null);
    if (!own.length) return;
    let at = -1;
    for (let j = firstNew; j < this.done.length; j++) if (this.done[j].kind === "user") { at = j; break; }
    if (at >= 0) {
      this.done[at].images = own;
    } else {
      this.flush();
      this.done.push({ id: `${uuid}-img`, kind: "user", text: "", ts: this.lineTs, images: own });
    }
  }

  feedQueued(o) {
    const a = o.attachment;
    if (!isObj(a) || a.type !== "queued_command" || a.commandMode !== "prompt") return;
    if (a.origin != null && (!isObj(a.origin) || a.origin.kind !== "human")) return;
    let t;
    if (typeof a.prompt === "string") t = a.prompt;
    else if (Array.isArray(a.prompt)) t = a.prompt.filter((b) => isObj(b) && b.type === "text").map((b) => str(b.text) ?? "").join("\n");
    else return;
    const trimmed = trimText(t);
    if (!trimmed) return;
    const shown = userVisible(trimmed);
    if (shown == null) return;
    this.flush();
    const uuid = str(o.uuid) ?? `cl${this.seq++}`;
    this.done.push({ id: `${uuid}-0`, kind: "user", text: shown, ts: this.lineTs, images: [] });
  }

  // ── Codex ──
  feedCodex(o, payload, offset) {
    if (str(o.type) !== "response_item") return;
    this.codexSeq += 1;
    const bid = offset != null ? `cx@${offset}` : `cx${this.codexSeq}`;
    const ptype = str(payload.type);
    if (ptype === "message") {
      const role = str(payload.role);
      if (role !== "user" && role !== "assistant") return;
      const parts = Array.isArray(payload.content) ? payload.content.filter(isObj).map((c) => str(c.text) ?? "").filter((s) => s.length > 0) : [];
      const joined = parts.join("\n");
      const t = trimText(joined);
      const picRefs = role === "user" ? imageRefs(foundCodex(payload), offset) : [];
      if (!t && !picRefs.length) return;
      if (role === "user") {
        let shown = "";
        if (t) {
          if (hasPrefix(t, "# AGENTS.md")) return;
          const u = userVisible(t);
          if (u == null) return;
          shown = u;
        }
        this.flush();
        this.answerAsyncQuestions();
        this.done.push({ id: bid, kind: "user", text: shown, ts: this.lineTs, images: picRefs });
      } else {
        this.flush();
        this.done.push({ id: bid, kind: "assistant", text: t, ts: this.lineTs, cwd: this.lineCwd });
      }
      return;
    }
    if (ptype === "custom_tool_call" || ptype === "function_call" || ptype === "local_shell_call") {
      const name = str(payload.name) ?? (ptype === "local_shell_call" ? "shell" : "tool");
      const id = str(payload.call_id) ?? bid;
      if (name === "request_user_input" || name === "request_user_input_async") {
        const q = codexQuestion(name, id, str(payload.arguments) ?? "");
        if (q) {
          this.flush();
          this.questionAt.set(id, this.done.length);
          this.done.push({ id: `q-${id}`, kind: "question", question: q, ts: this.lineTs });
          return;
        }
      }
      if (!this.run.length) this.runKey = bid;
      const raw = str(payload.arguments) ?? str(payload.input) ?? "";
      const cmd = codexCommand(payload);
      const call = this.newCall(id, name);
      call.summary = cmd;
      call.detail = capDetail(raw);
      this.openCall(id, name, codexLabel(name), cmd, call);
      return;
    }
    if (ptype === "custom_tool_call_output" || ptype === "function_call_output" || ptype === "local_shell_call_output") {
      const id = str(payload.call_id);
      if (!id) return;
      if (this.questionAt.has(id)) {
        const at = this.questionAt.get(id);
        const it = this.done[at];
        if (it && it.kind === "question") {
          const st = codexQuestionState(it.question, resultText(payload.output));
          if (st) setQuestionState(it.question, st);
          if (st == null || it.question.state !== "pending" || it.question.delivery === "picker") this.questionAt.delete(id);
          return;
        }
      }
      const c = this.callById.get(id);
      if (c) {
        c.output = resultTextCut(payload.output);
        c.images = imageRefs(foundCodex(payload), offset);
      } else {
        this.late++;
      }
      this.closeCall(id);
    }
  }

  answerAsyncQuestions() {
    for (const [id, at] of [...this.questionAt.entries()]) {
      const it = this.done[at];
      if (!it || it.kind !== "question" || it.question.delivery !== "message") continue;
      setQuestionState(it.question, { state: "answered", answers: null });
      this.questionAt.delete(id);
    }
  }

  // ── pi ──
  feedPi(o, line, offset) {
    const pi = this.pi;
    if (o.type === "session") return;
    const id = str(o.id);
    if (id == null || id === "") return;
    const parent = str(o.parentId);
    let leaf;
    if (!("activeLeafId" in o)) leaf = id;
    else if (o.activeLeafId === null) leaf = null;
    else leaf = str(o.activeLeafId) ?? null;
    if (!pi.replaying && leaf !== id) {
      pi.parent.set(id, parent ?? "");
      if (piRenders(o)) { pi.lines.set(id, line); pi.offsets.set(id, offset); }
      if (leaf == null) this.clearPi();
      else if (pi.last !== leaf && pi.parent.has(leaf)) this.rebuildPi(leaf);
      return;
    }
    if (!pi.replaying && parent !== undefined && pi.last !== parent && pi.parent.has(parent)) this.rebuildPi(parent);
    pi.parent.set(id, parent ?? "");
    pi.last = id;
    if (!pi.replaying && piRenders(o)) { pi.lines.set(id, line); pi.offsets.set(id, offset); }
    this.renderPi(o, id);
  }

  resetConversationKeepPi() {
    const pi = this.pi;
    this.done = [];
    this.run = [];
    this.runKey = "";
    this.openToolUses = new Map();
    this.openDetails = new Map();
    this.openOrder = [];
    this.callTs = new Map();
    this.callById = new Map();
    this.runsByKey = new Map();
    this.questionAt = new Map();
    this.thought = null;
    this.agy = { slot: new Map(), slotOf: new Map(), early: new Map(), injected: new Set(), callStep: new Map() };
    this.codexSeq = 0;
    this.late = 0;
    this.pi = pi;
    pi.replaying = false;
  }

  clearPi() {
    const pi = this.pi;
    this.resetConversationKeepPi();
    this.pi = pi;
    pi.last = null;
  }

  rebuildPi(leaf) {
    const pi = this.pi;
    const chain = [];
    let cur = leaf;
    const guard = pi.parent.size + 2;
    while (cur && chain.length <= guard) {
      if (!pi.parent.has(cur)) break;
      const up = pi.parent.get(cur);
      chain.push(cur);
      cur = up;
      if (!cur) break;
    }
    // Save tree fields, reset conversation, replay root -> leaf.
    const savedParent = pi.parent;
    const savedLines = pi.lines;
    const savedOffsets = pi.offsets;
    this.resetConversationKeepPi();
    this.pi = { parent: savedParent, lines: savedLines, offsets: savedOffsets, last: null, replaying: true };
    for (let i = chain.length - 1; i >= 0; i--) {
      const entryId = chain[i];
      const line = savedLines.get(entryId);
      if (line == null) continue;
      const off = savedOffsets.get(entryId) ?? null;
      this.pi.replaying = true;
      this.feed(line, off);
    }
    this.pi.replaying = false;
    this.pi.last = leaf;
  }

  renderPi(o, id) {
    if (o.type === "compaction") {
      this.flush();
      this.done.push({ id, kind: "status", text: "Context compacted", ts: this.lineTs });
      return;
    }
    if (o.type === "custom_message") {
      if (o.display !== true) return;
      const all = resultText(o.content);
      const t = trimText(all);
      if (t.startsWith("<system-notice>")) return;
      const first = t.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
      if (!first) return;
      this.flush();
      this.done.push({ id, kind: "status", text: first.slice(0, 160), ts: this.lineTs });
      return;
    }
    if (o.type === "message" && isObj(o.message)) this.renderPiMessage(o.message, id);
  }

  renderPiMessage(m, id) {
    let blocks;
    if (Array.isArray(m.content)) blocks = m.content.filter(isObj);
    else if (typeof m.content === "string") blocks = [{ type: "text", text: m.content }];
    else blocks = [];
    const role = str(m.role);
    if (role === "user") {
      blocks.forEach((b, i) => {
        if (str(b.type) !== "text") return;
        const t = trimText(str(b.text) ?? "");
        if (!t) return;
        this.flush();
        this.done.push({ id: `${id}-${i}`, kind: "user", text: t, ts: this.lineTs, images: [] });
      });
      return;
    }
    if (role === "assistant") {
      blocks.forEach((b, i) => {
        const type = str(b.type);
        if (type === "text") {
          const t = trimText(str(b.text) ?? "");
          if (!t) return;
          this.flush();
          this.done.push({ id: `${id}-${i}`, kind: "assistant", text: t, ts: this.lineTs, cwd: this.lineCwd });
        } else if (type === "toolCall") {
          const name = piTool(str(b.name) ?? "tool");
          const input = isObj(b.arguments) ? b.arguments : {};
          const key = `${id}-${i}`;
          const callId = str(b.id) ?? key;
          if (!this.run.length) this.runKey = key;
          const call = this.newCall(callId, name);
          call.summary = summaryText(name, input);
          call.detail = capDetail(JSON.stringify(input));
          this.openCall(callId, name, label(name), commandText(name, input), call);
        }
      });
      const stop = str(m.stopReason);
      if (stop === "error") {
        const msg = (str(m.errorMessage) ?? "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
        this.flush();
        this.done.push({ id: `${id}-err`, kind: "status", text: msg ? `Error: ${msg.slice(0, 160)}` : "Error", ts: this.lineTs });
      } else if (stop === "aborted") {
        this.flush();
        this.done.push({ id: `${id}-err`, kind: "status", text: "Interrupted", ts: this.lineTs });
      }
      return;
    }
    if (role === "toolResult") {
      const call = str(m.toolCallId);
      if (!call) return;
      const c = this.callById.get(call);
      if (c) {
        c.output = resultTextCut(m.content);
        c.is_error = m.isError === true;
        c.images = imageRefs(foundMessage(m), this.lineOffset);
      }
      this.closeCall(call);
      return;
    }
    if (role === "bashExecution") {
      const cmd = str(m.command) ?? "";
      const input = { command: cmd };
      if (!this.run.length) this.runKey = id;
      const call = this.newCall(id, "Bash");
      call.summary = cmd;
      call.detail = capDetail(JSON.stringify(input));
      this.openCall(id, "Bash", label("Bash"), cmd, call);
      const c = this.callById.get(id);
      if (c) {
        c.output = cutText(str(m.output) ?? "", MAX_OUTPUT_RAW);
        c.is_error = (Number(m.exitCode) || 0) !== 0;
      }
      this.closeCall(id);
    }
  }

  // ── AGY ──
  feedAgy(o) {
    const agy = this.agy;
    const step = typeof o.step_index === "number" ? o.step_index : 0;
    const bid = `ag${step}`;
    const content = str(o.content) ?? "";
    this.lineTs = parseTimestamp(o.created_at) ?? this.lineTs;
    const ty = str(o.type);
    if (ty !== "GENERIC") this.closeOpenAgyCalls(ty === "USER_INPUT" ? null : step);
    if (ty !== "GENERIC" && ty !== "USER_INPUT" && ty !== "PLANNER_RESPONSE") this.injectAgyStep(step);
    if (ty === "USER_INPUT") {
      const t = agyRequest(content);
      if ((t ?? "").length === 0) return;
      this.flush();
      this.done.push({ id: bid, kind: "user", text: t, ts: this.lineTs, images: [] });
      return;
    }
    if (ty === "PLANNER_RESPONSE") {
      const t = trimText(content);
      if (t) {
        this.flush();
        this.done.push({ id: bid, kind: "assistant", text: t, ts: this.lineTs });
      }
      let at = step;
      const calls = Array.isArray(o.tool_calls) ? o.tool_calls.filter(isObj) : [];
      for (let i = 0; i < calls.length; i++) {
        const c = calls[i];
        at += 1;
        while (agy.injected.has(at)) at += 1;
        const args = isObj(c.args) ? c.args : {};
        const id = `${bid}-${i}`;
        if (str(c.name) === "ask_question") {
          const q = agyQuestion(id, args);
          if (q) {
            this.flush();
            this.questionAt.set(id, this.done.length);
            this.done.push({ id: `q-${id}`, kind: "question", question: q, ts: this.lineTs });
            this.openAgySlot(id, at, step);
            continue;
          }
        }
        const name = agyTool(str(c.name) ?? "tool");
        if (!this.run.length) this.runKey = id;
        const sum = agySummary(args, name);
        const call = this.newCall(id, name);
        call.summary = sum;
        call.detail = capDetail(JSON.stringify(args));
        this.openCall(id, name, label(name), null, call);
        this.openToolUses.set(id, sum);
        this.openAgySlot(id, at, step);
      }
      return;
    }
    if (ty === "GENERIC") {
      const r = { text: agyResult(content), err: str(o.status) === "ERROR", media: agyMedia(o) };
      const id = agy.slot.get(step);
      if (id == null) {
        agy.early.set(step, r);
        return;
      }
      agy.slot.delete(step);
      this.fillAgy(id, r);
      return;
    }
    if (ty === "CHECKPOINT") {
      this.flush();
      this.done.push({ id: bid, kind: "status", text: "Context compacted", ts: this.lineTs });
    }
  }

  openAgySlot(id, at, from) {
    const agy = this.agy;
    if (agy.early.has(at)) {
      const r = agy.early.get(at);
      agy.early.delete(at);
      this.fillAgy(id, r);
      return;
    }
    agy.slot.set(at, id);
    agy.slotOf.set(id, at);
    agy.callStep.set(id, from);
    this.openOrder.push(id);
  }

  injectAgyStep(s) {
    const agy = this.agy;
    agy.injected.add(s);
    const moving = [];
    for (const [id, at] of agy.slotOf.entries()) {
      const cs = agy.callStep.get(id);
      if (at >= s && (cs == null ? s : cs) < s) moving.push([id, at]);
    }
    moving.sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
    for (const [id, at] of moving) {
      if (agy.slot.get(at) === id) agy.slot.delete(at);
      let next = at + 1;
      while (agy.injected.has(next)) next += 1;
      if (agy.early.has(next)) {
        const r = agy.early.get(next);
        agy.early.delete(next);
        this.fillAgy(id, r);
        continue;
      }
      agy.slot.set(next, id);
      agy.slotOf.set(id, next);
    }
  }

  fillAgy(id, r) {
    const agy = this.agy;
    agy.slotOf.delete(id);
    agy.callStep.delete(id);
    this.openOrder = this.openOrder.filter((x) => x !== id);
    if (this.questionAt.has(id)) {
      const at = this.questionAt.get(id);
      const it = this.done[at];
      if (it && it.kind === "question") setQuestionState(it.question, agyQuestionState(it.question, r.text));
      this.questionAt.delete(id);
      return;
    }
    this.openToolUses.delete(id);
    const c = this.callById.get(id);
    if (c) {
      c.output = cutText(r.text, MAX_OUTPUT_RAW);
      c.is_error = r.err;
      c.images = r.media;
    }
  }

  closeOpenAgyCalls(before) {
    const agy = this.agy;
    for (const id of [...this.openOrder]) {
      const at = agy.slotOf.get(id);
      if (at == null) continue;
      if (before != null && !(at < before)) continue;
      agy.slotOf.delete(id);
      agy.callStep.delete(id);
      if (this.questionAt.has(id)) {
        const qi = this.questionAt.get(id);
        const it = this.done[qi];
        if (it && it.kind === "question") setQuestionState(it.question, { state: "declined", answers: null });
      } else {
        const c = this.callById.get(id);
        if (c) {
          c.output = "Not run";
          c.is_error = true;
        }
        this.openToolUses.delete(id);
      }
    }
    this.openOrder = this.openOrder.filter((x) => agy.slotOf.has(x));
  }
}

function codexCommand(payload) {
  let parsed = null;
  if (typeof payload.arguments === "string") {
    try { parsed = JSON.parse(payload.arguments); } catch {}
  }
  if (isObj(parsed)) {
    for (const k of ["cmd", "command"]) {
      if (typeof parsed[k] === "string" && parsed[k]) return parsed[k];
      if (Array.isArray(parsed[k]) && parsed[k].length && parsed[k].every((x) => typeof x === "string")) return parsed[k].join(" ");
    }
  }
  if (typeof payload.input === "string" && payload.input) {
    const first = payload.input.split(/\r?\n/)[0] ?? "";
    return first.slice(0, 200);
  }
  return str(payload.name) ?? "tool";
}

// Parse a list of lines (with optional byte offsets) into final ConversationItems.
export function parseConversation(lines, offsets = null) {
  const p = new ConversationParser();
  for (let i = 0; i < lines.length; i++) p.feed(lines[i], offsets ? offsets[i] : null);
  return { parser: p, cwds: p.cwds, items: p.buildItems() };
}

// ── rows: items -> FeedRows with pictures, links, separators, footers ───────────────────────────────────────────────────
function feedPic(r) {
  const out = { format: r.format, width: r.width, height: r.height, index: r.index, digest: String(r.digest).padStart(16, "0") };
  if (r.offset != null) out.offset = r.offset;
  if (r.file != null) out.file = r.file;
  return out;
}

function picsOf(item, pictures) {
  if (!pictures) return null;
  let refs;
  if (item.kind === "user") refs = item.images || [];
  else if (item.kind === "tools") {
    refs = [];
    for (const chip of item.chips || []) for (const call of chip.calls || []) refs.push(...(call.images || []));
  } else refs = [];
  const valid = refs.filter((r) => r && (r.offset != null || r.file != null));
  return valid.length ? valid.map(feedPic) : null;
}

export function mergedItems(items) {
  const out = [];
  let run = [];
  const flushRun = () => {
    if (!run.length) return;
    if (run.length === 1) out.push(run[0]);
    else {
      const chips = [];
      for (const r of run) chips.push(...(r.chips || []));
      out.push({ id: run[0].id, kind: "tools", ts: run[0].ts, chips });
    }
    run = [];
  };
  for (const it of items) {
    if (it.kind === "tools") run.push(it);
    else {
      flushRun();
      out.push(it);
    }
  }
  flushRun();
  return out;
}

function rowForItem(it, pictures) {
  const row = { type: "row", k: it.kind === "perm" || it.kind === "question" ? it.kind : it.kind, id: it.id };
  if (row.k === "user") {
    const u = rowUserText(it.text);
    row.text = u.text;
    if (u.from != null) row.from = u.from;
    if (it.ts != null) row.ts = it.ts;
    if (it.images && it.images.length) row.images = it.images.length;
    const pics = picsOf(it, pictures);
    if (pics) row.pics = pics;
  } else if (row.k === "assistant") {
    const text = cutText(it.text, TEXT_CAP);
    row.text = text;
    if (it.ts != null) row.ts = it.ts;
    const links = detectTargets(text, { relative: false });
    if (links.length) row.links = links.map((l) => ({ start: l.start, end: l.end, res: l.kind }));
    const pics = picsOf(it, pictures);
    if (pics) row.pics = pics;
  } else if (row.k === "tools") {
    if (it.ts != null) row.ts = it.ts;
    row.chips = (it.chips || []).map((c) => ({
      symbol: c.symbol,
      text: c.text,
      calls: (c.calls || []).map((x) => {
        const call = {
          name: x.tool_name ?? x.name,
          summary: cutText(x.summary ?? "", 300),
          done: x.output != null,
          error: Boolean(x.is_error),
        };
        if (x.output != null) call.output = cutText(x.output, OUTPUT_CAP);
        return call;
      }),
    }));
    const pics = picsOf(it, pictures);
    if (pics) row.pics = pics;
  } else if (row.k === "perm") {
    row.text = it.text ?? it.perm?.title ?? "";
    if (it.ts != null) row.ts = it.ts;
    if (it.perm) row.perm = {
      title: it.perm.title,
      command: cutText(it.perm.command ?? "", TEXT_CAP),
      tool: it.perm.tool,
      toolUseId: it.perm.toolUseId,
      state: it.perm.state || "pending",
    };
  } else if (row.k === "question") {
    if (it.ts != null) row.ts = it.ts;
    if (it.question) row.question = serializeQuestion(it.question);
  } else if (row.k === "status") {
    row.text = it.text ?? "";
    if (it.ts != null) row.ts = it.ts;
  }
  return row;
}

function localDate(ms) {
  const d = new Date(ms);
  return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), hh: String(d.getHours()).padStart(2, "0"), mm: String(d.getMinutes()).padStart(2, "0"), dayStart: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() };
}
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function clockOf(ms) {
  const l = localDate(ms);
  return `${l.hh}:${l.mm}`;
}
function sepText(ms, nowMs) {
  const a = localDate(ms);
  const n = localDate(nowMs);
  if (a.dayStart === n.dayStart) return clockOf(ms);
  if (a.dayStart === n.dayStart - 86400000) return `Yesterday ${clockOf(ms)}`;
  const d = new Date(ms);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${clockOf(ms)}`;
}
function durationText(sec) {
  const n = Math.round(sec);
  if (n >= 3600) return `${Math.floor(n / 3600)}h ${Math.floor((n % 3600) / 60)}m`;
  if (n >= 60) return `${Math.floor(n / 60)}m ${n % 60}s`;
  return `${n}s`;
}

// Build rows (FeedRow objects) with sep/footer rows like the app does.
export function buildRows(items, { pictures = false, now = Date.now() } = {}) {
  const out = [];
  let prevTime = null;
  let prevRow = null;
  let turnStart = null;
  let turnTools = 0;
  let turnHasReply = false;
  let turnEnd = null;
  const closeTurn = () => {
    if (!(turnHasReply && turnEnd != null && prevRow)) return;
    const parts = [clockOf(turnEnd)];
    if (turnStart != null) {
      const d = (turnEnd - turnStart) / 1000;
      if (d >= 1) parts.push(`Worked ${durationText(d)}`);
    }
    if (turnTools > 0) parts.push(`${turnTools} tool${turnTools === 1 ? "" : "s"}`);
    out.push({ type: "row", k: "footer", id: `f-${prevRow.id}`, text: parts.join(" · ") });
  };
  for (const it of mergedItems(items)) {
    if (it.kind === "user") {
      closeTurn();
      turnStart = it.ts != null ? it.ts : null;
      turnTools = 0;
      turnHasReply = false;
      turnEnd = null;
    }
    if (it.ts != null) {
      if (prevTime != null) {
        const a = localDate(it.ts), p = localDate(prevTime);
        if ((it.ts - prevTime) >= 900000 || a.dayStart !== p.dayStart) {
          out.push({ type: "row", k: "sep", id: `s-${it.id}`, text: sepText(it.ts, now) });
        }
      }
      prevTime = it.ts;
      turnEnd = it.ts;
    }
    if (it.kind === "assistant") turnHasReply = true;
    if (it.kind === "tools") {
      turnTools += (it.chips || []).reduce((n, c) => n + Math.max(1, (c.calls || []).length), 0);
    }
    out.push(rowForItem(it, pictures));
    prevRow = it;
  }
  closeTurn();
  return out;
}

// ── range reading (byte offsets, whole lines only) ───────────────────────────────────────────────────────────────────────
function readSpan(path, from, to) {
  const len = Math.max(0, to - from);
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, from + got);
      if (n <= 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

function linesFromBuffer(data, start) {
  const lines = [];
  const offsets = [];
  let from = 0;
  let at = start;
  for (let i = 0; i <= data.length; i++) {
    if (i === data.length || data[i] === 0x0a) {
      if (i === data.length && i === from) break;
      const part = data.subarray(from, i);
      if (part.length > 0) {
        lines.push(part.toString("utf8"));
        offsets.push(at);
      }
      at += (i - from) + (i < data.length ? 1 : 0);
      from = i + 1;
    }
  }
  return { lines, offsets };
}

function fileSize(path) {
  const st = statSync(path);
  return st.size;
}

export function fileIdentity(path) {
  const st = statSync(path);
  return { size: st.size, mtimeMs: st.mtimeMs || 0, birthtimeMs: st.birthtimeMs || 0 };
}

// Read from `from` (or the last `bytes` when from == null); drop partial first line when from is null.
export function readRange(path, from, bytes = BYTES) {
  const size = fileSize(path);
  let start = from == null ? Math.max(0, size - bytes) : Math.min(from, size);
  let data = readSpan(path, start, size);
  if (from == null && start > 0) {
    const nl = data.indexOf(0x0a);
    if (nl < 0) return { lines: [], offsets: [], start: size, size };
    start += nl + 1;
    data = data.subarray(nl + 1);
  }
  // last line still being written (no newline) is left out
  const lastNl = data.lastIndexOf(0x0a);
  const body = lastNl >= 0 ? data.subarray(0, lastNl + 1) : Buffer.alloc(0);
  const r = linesFromBuffer(body, start);
  return { lines: r.lines, offsets: r.offsets, start, size };
}

function readLast(path, parse) {
  let range = readRange(path, null, BYTES);
  let parsed = parse(range);
  let items = parsed.items;
  if (items.length || range.start === 0) return { range, ...parsed };
  let start = range.start;
  while (range.start > 0 && range.size - range.start < SEARCH_MAX) {
    const more = readBefore(path, range.start, Math.min(BYTES, SEARCH_MAX - (range.size - range.start)));
    if (more.start >= range.start) break;
    range = { lines: more.lines.concat(range.lines), offsets: more.offsets.concat(range.offsets), start: more.start, size: range.size };
    parsed = parse(range);
    items = parsed.items;
    if (items.some((it) => it.kind === "user" || it.kind === "assistant")) break;
  }
  return { range, ...parsed };
}

function lineStartOf(path, at) {
  const STEP = 64 * 1024;
  let end = at;
  while (end > 0) {
    const from = Math.max(0, end - STEP);
    const data = readSpan(path, from, end);
    const nl = data.lastIndexOf(0x0a);
    if (nl >= 0) return from + nl + 1;
    end = from;
  }
  return 0;
}

export function readBefore(path, before, bytes = BYTES) {
  const size = fileSize(path);
  const end = Math.min(before, size);
  let start = Math.max(0, end - bytes);
  let data = readSpan(path, start, end);
  if (start > 0) {
    const searchEnd = Math.max(0, data.length - 1);
    const nl = data.subarray(0, searchEnd).indexOf(0x0a);
    if (nl < 0) {
      const from = lineStartOf(path, start);
      if (end - from > MAX_LINE) return { lines: [], offsets: [], start: from, size };
      start = from;
      data = readSpan(path, start, end);
    } else {
      start += nl + 1;
      data = data.subarray(nl + 1);
    }
  }
  const r = linesFromBuffer(data, start);
  return { lines: r.lines, offsets: r.offsets, start, size };
}

export function readAfter(path, from, bytes = BYTES, until = null) {
  const size = fileSize(path);
  const stop = until != null ? Math.min(until, size) : size;
  let start = Math.min(from, stop);
  const end = Math.min(start + Math.max(1, bytes), stop);
  let data = readSpan(path, start, end);
  let wholeTo;
  if (until != null && until <= size && end === stop) wholeTo = data.length;
  else {
    const nl = data.lastIndexOf(0x0a);
    wholeTo = nl >= 0 ? nl + 1 : null;
  }
  const empty = (next) => ({ range: { lines: [], offsets: [], start, size }, next });
  if (wholeTo == null || wholeTo === 0) {
    if (end >= stop) return empty(start);
    // one line longer than bytes: scan to its end
    let at = end;
    while (at < stop) {
      const chunk = readSpan(path, at, Math.min(at + 64 * 1024, stop));
      if (!chunk.length) return empty(start);
      const nl = chunk.indexOf(0x0a);
      if (nl >= 0) {
        const next = at + nl + 1;
        if (next - start > MAX_LINE) return empty(next);
        const all = readSpan(path, start, next);
        const body = all.subarray(0, all.length - 1);
        const r = linesFromBuffer(body, start);
        return { range: { lines: r.lines, offsets: r.offsets, start, size }, next };
      }
      at += chunk.length;
    }
    if (until != null && until <= size) {
      const all = readSpan(path, start, stop);
      const r = linesFromBuffer(all, start);
      return { range: { lines: r.lines, offsets: r.offsets, start, size }, next: stop };
    }
    return empty(start);
  }
  const body = data.subarray(0, wholeTo);
  const r = linesFromBuffer(body, start);
  return { range: { lines: r.lines, offsets: r.offsets, start, size }, next: start + wholeTo };
}

export function modelOfLines(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"model') && !l.includes('"modelId') && !l.includes('"model_id')) continue;
    const o = parseJsonLine(l);
    if (!o) continue;
    const cands = [o.message?.model, o.payload?.model, o.model, o.modelId, o.model_id, o.payload?.model_id, o.message?.modelId];
    for (const m of cands) {
      if (typeof m === "string" && m && !m.startsWith("<")) return m;
    }
  }
  return null;
}

function modelFromRange(range) {
  return modelOfLines(range.lines);
}

// ── cursor + feed ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function cursorVersion(agent) {
  return agent === "codex" ? "2" : "3";
}

function rowHashes(rows) {
  return rows.map((r) => fnv1a(JSON.stringify(r)));
}

export function makeCursor(agent, state) {
  const v = cursorVersion(agent);
  const pathHash = fnv1a(state.path);
  const rowsHash = fnv1a(state.hashes.join(","));
  const m = Math.round(state.mtimeMs ?? 0).toString(36);
  const b = Math.round(state.birthtimeMs ?? 0).toString(36);
  return `${v}.${pathHash}.${state.start}.${state.size}.${m}.${b}.${state.hashes.length}.${rowsHash}`;
}

function parseCursor(agent, c) {
  if (typeof c !== "string") return null;
  const p = c.split(".");
  if (p.length !== 8 || p[0] !== cursorVersion(agent)) return null;
  const start = Number(p[2]), size = Number(p[3]), count = Number(p[6]);
  if (![start, size, count].every((n) => Number.isInteger(n) && n >= 0)) return null;
  return { pathHash: p[1], start, size, mtime: p[4], birth: p[5], count, rowsHash: p[7] };
}

function stateFromRange(agent, path, range, rows, id) {
  const hashes = rowHashes(rows);
  const state = {
    path,
    start: range.start,
    size: range.size,
    mtimeMs: id.mtimeMs,
    birthtimeMs: id.birthtimeMs,
    hashes,
  };
  state.cursor = makeCursor(agent, state);
  return state;
}

// Normal feed. Emits lines into `emit`; returns { state } to keep in cache.feeds.
export function feedRun({ path, agent, cursor, previous, pictures, emit, now = Date.now() }) {
  if (!path) {
    emit({ type: "log", agent, path: null });
    emit({ type: "splice", at: 0, count: 0 });
    return { state: null };
  }
  const id = fileIdentity(path);
  const size = id.size;
  const c = parseCursor(agent, cursor);
  let prev = previous && typeof previous === "object" && typeof previous.path === "string" && Array.isArray(previous.hashes) ? previous : null;
  if (prev && c) {
    const prevCursor = makeCursor(agent, prev);
    // The cursor must match the previous state (whatever cursor version it was issued with).
    const matchPath = c.pathHash === fnv1a(prev.path);
    const matchHash = c.rowsHash === fnv1a(prev.hashes.join(","));
    if (!matchPath || !matchHash || c.start !== prev.start || c.size !== prev.size || c.count !== prev.hashes.length) prev = null;
    else if (c.mtime !== Math.round(prev.mtimeMs ?? 0).toString(36) || c.birth !== Math.round(prev.birthtimeMs ?? 0).toString(36)) prev = null;
    // silence unused
    void prevCursor;
  } else if (c && !prev) {
    prev = null;
  }
  if (prev) {
    const sameIdentity = c && c.mtime === Math.round(id.mtimeMs).toString(36) && c.birth === Math.round(id.birthtimeMs).toString(36);
    if (prev.path === path && prev.size === size && sameIdentity) {
      emit({ type: "log", agent, path, start: prev.start, size, cursor: makeCursor(agent, prev) });
      emit({ type: "unchanged" });
      return { state: prev };
    }
  }
  // Reuse the previous range start only if the file grew and the cursor matched prev.
  const cursorValid = Boolean(prev && c);
  const keep = cursorValid && prev.path === path && size >= prev.size && size - prev.start <= MAX_SPAN && prev.birthtimeMs === id.birthtimeMs && (size > prev.size)
    ? prev.start : null;
  const parsedRange = (range) => parseConversation(range.lines, range.offsets);
  let range, items;
  if (keep != null) {
    range = readRange(path, keep, BYTES);
    items = parsedRange(range).items;
  } else {
    const res = readLast(path, (r) => parseConversation(r.lines, r.offsets));
    range = res.range;
    items = res.items;
  }
  const rows = buildRows(items, { pictures, now });
  const state = stateFromRange(agent, path, range, rows, id);
  let at = 0;
  if (keep != null && prev && Array.isArray(prev.hashes)) {
    const n = Math.min(prev.hashes.length, state.hashes.length);
    while (at < n && prev.hashes[at] === state.hashes[at]) at += 1;
    // requirement: splice.at <= prevRowCount
    at = Math.min(at, prev.hashes.length);
  }
  const log = { type: "log", agent, path, start: range.start, size: range.size, cursor: state.cursor };
  const model = modelFromRange(range);
  if (model) log.model = model;
  emit(log);
  emit({ type: "splice", at, count: rows.length });
  for (let i = at; i < rows.length; i++) emit(rows[i]);
  return { state };
}

export function feedOlder({ path, before, pictures, emit, now = Date.now() }) {
  let range = readBefore(path, before, BYTES);
  let items = parseConversation(range.lines, range.offsets).items;
  let rows = buildRows(items, { pictures, now });
  while (rows.length === 0 && range.start > 0 && before - range.start < SEARCH_MAX) {
    const more = readBefore(path, range.start, BYTES);
    if (more.start >= range.start) break;
    range = { lines: more.lines.concat(range.lines), offsets: more.offsets.concat(range.offsets), start: more.start, size: range.size };
    items = parseConversation(range.lines, range.offsets).items;
    rows = buildRows(items, { pictures, now });
  }
  emit({ type: "older", path, start: range.start, count: rows.length });
  for (const r of rows) emit(r);
}

export function feedNewer({ path, after, until, pictures, emit, now = Date.now() }) {
  let res = readAfter(path, after, BYTES, until);
  let range = res.range;
  let end = res.next;
  let items = parseConversation(range.lines, range.offsets).items;
  let rows = buildRows(items, { pictures, now });
  const stop = Math.min(until != null ? until : range.size, range.size);
  while (rows.length === 0 && end < stop && end - after < SEARCH_MAX) {
    const more = readAfter(path, end, BYTES, until);
    if (more.next <= end) break;
    range = { lines: range.lines.concat(more.range.lines), offsets: range.offsets.concat(more.range.offsets), start: range.start, size: range.size };
    end = more.next;
    items = parseConversation(range.lines, range.offsets).items;
    rows = buildRows(items, { pictures, now });
  }
  emit({ type: "newer", path, start: range.start, end, more: end < stop, count: rows.length });
  for (const r of rows) emit(r);
}

// ── search ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function findTextMatches(text, q) {
  const orig = String(text ?? "");
  const query = String(q ?? "");
  if (!query) return [];
  let folded = "";
  const map = [];
  let u = 0;
  for (const ch of orig) {
    const e = u + ch.length;
    const low = ch.toLowerCase();
    for (let k = 0; k < low.length; k++) map.push([u, e]);
    folded += low;
    u = e;
  }
  const qf = [...query].map((c) => c.toLowerCase()).join("");
  if (!qf) return [];
  const out = [];
  let from = 0;
  while (from <= folded.length - qf.length) {
    const i = folded.indexOf(qf, from);
    if (i < 0) break;
    const sIdx = i;
    const eIdx = i + qf.length - 1;
    if (sIdx < map.length && eIdx < map.length) {
      const span = [map[sIdx][0], map[eIdx][1]];
      if (!out.length || span[0] >= out[out.length - 1][1]) out.push(span);
    }
    from = i + Math.max(1, qf.length);
  }
  return out;
}

function itemTextForSearch(it) {
  if (it.kind === "user") return { k: "user", text: rowUserText(it.text).text };
  if (it.kind === "assistant") return { k: "assistant", text: cutText(it.text, TEXT_CAP) };
  return null;
}

export function searchRun({ path, agent, q, before = null, bytes = SEARCH_BYTES, limit = SEARCH_LIMIT, emit }) {
  const whole = !(agent === "claude" || agent === "codex");
  const size = fileSize(path);
  const end = before != null ? Math.min(before, size) : size;
  let range;
  if (whole) {
    range = readRange(path, 0, Math.max(size, 1));
    if (range.start !== 0) range = { lines: readWholeLines(path).lines, offsets: readWholeLines(path).offsets, start: 0, size };
  } else {
    range = readBefore(path, end, Math.max(1, bytes));
  }
  const done = { before: whole ? 0 : range.start, size, hits: 0, capped: false };
  if (!whole && range.start >= end) {
    done.before = 0;
    return done;
  }
  const parser = new ConversationParser();
  const lineById = new Map();
  const uptoById = new Map();
  for (let i = 0; i < range.lines.length; i++) {
    const at = range.offsets[i];
    const next = i + 1 < range.offsets.length ? range.offsets[i + 1] : at + Buffer.byteLength(range.lines[i], "utf8") + 1;
    const beforeDone = parser.done.slice();
    parser.feed(range.lines[i], at);
    const afterDone = parser.done;
    // Record ids from items this line created or changed (done items only).
    for (let j = 0; j < afterDone.length; j++) {
      const it = afterDone[j];
      const old = beforeDone[j];
      if (!old || old.id !== it.id || old.kind !== it.kind || old.text !== it.text) {
        lineById.set(it.id, at);
        uptoById.set(it.id, next);
      }
    }
  }
  const items = parser.done.filter((it) => it.kind === "user" || it.kind === "assistant");
  const lastEnd = whole
    ? (range.offsets.length ? range.offsets[range.offsets.length - 1] + Buffer.byteLength(range.lines[range.lines.length - 1], "utf8") + 1 : 0)
    : end;
  for (let idx = items.length - 1; idx >= 0; idx--) {
    const it = items[idx];
    const tx = itemTextForSearch(it);
    if (!tx) continue;
    const at = findTextMatches(tx.text, q);
    if (!at.length) continue;
    done.hits += 1;
    let line = lineById.get(it.id) ?? range.start;
    let upto = uptoById.get(it.id) ?? lastEnd;
    if (agent === "pi") {
      const off = parser.piOffset(it.id);
      if (off != null && off >= range.start && off < upto) line = off;
    }
    const hit = { type: "hit", row: it.id, k: tx.k, line, upto, at };
    if (it.ts != null) hit.ts = it.ts;
    emit(hit);
    if (done.hits >= limit) { done.capped = true; break; }
  }
  return done;
}

function readWholeLines(path) {
  const buf = readFileSync(path);
  // Whole lines only: leave out a last line with no newline.
  const lastNl = buf.lastIndexOf(0x0a);
  const body = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : Buffer.alloc(0);
  return linesFromBuffer(body, 0);
}

// ── links / targets (assistant row links + resources) ────────────────────────────────────────────────────────────────────
const CJK_PUNCT = "。，、；：！？「」『』（）《》【】…—“”‘’";
const DOC_EXT = ["md", "html", "htm", "pdf", "png", "svg"];

function isDocExt(ext) {
  return DOC_EXT.includes(ext.toLowerCase());
}

function hostOf(url) {
  const idx = url.indexOf("://");
  if (idx < 0) return null;
  const rest = url.slice(idx + 3);
  let end = rest.length;
  for (const ch of ["/", "?", "#"]) { const k = rest.indexOf(ch); if (k >= 0 && k < end) end = k; }
  const auth = rest.slice(0, end);
  let h = auth.includes("@") ? auth.slice(auth.lastIndexOf("@") + 1) : auth;
  if (h.startsWith("[")) { const k = h.indexOf("]"); h = k >= 0 ? h.slice(0, k + 1) : h; }
  else { const k = h.indexOf(":"); if (k >= 0) h = h.slice(0, k); }
  return h ? h.toLowerCase() : null;
}

function isLocalHost(h) {
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "0.0.0.0" || h === "[::1]") return true;
  const parts = h.split(".");
  if (parts.length !== 4 || parts.some((x) => !/^\d$/.test(x))) return false;
  const p = parts.map(Number);
  return p[0] === 127 || p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 169 && p[1] === 254);
}

export function urlKind(url) {
  const host = hostOf(url);
  if (!host) return "link";
  if (isLocalHost(host)) return "local";
  const idx = url.indexOf("://");
  const rest = idx >= 0 ? url.slice(idx + 3) : url;
  let pathPart = rest;
  const slash = rest.indexOf("/");
  if (slash >= 0) pathPart = rest.slice(slash);
  else pathPart = "";
  const cut = pathPart.search(/[?#]/);
  if (cut >= 0) pathPart = pathPart.slice(0, cut);
  const seg = pathPart.split("/").filter(Boolean);
  const num = (s) => typeof s === "string" && /^\d+$/.test(s);
  const h = host.replace(/^www\./, "");
  if (h === "claude.ai") {
    const s = seg[0] === "code" ? seg.slice(1) : seg;
    if (s[0] === "artifact" && s.length >= 2) return "artifact";
  }
  if (h === "github.com" && seg.length >= 4) {
    if (seg[2] === "pull" && num(seg[3])) return "pr";
    if (seg[2] === "issues" && num(seg[3])) return "issue";
    if (seg[2] === "actions" && seg[3] === "runs" && num(seg[4])) return "ci";
  }
  return "link";
}

function trimUrlEnd(s) {
  let out = s;
  while (out.length) {
    const c = out[out.length - 1];
    let drop = false;
    if (". , ; : ! ? ' \" * ~".split(" ").includes(c)) drop = true;
    else if (c === ")") drop = (out.match(/\(/g) || []).length < (out.match(/\)/g) || []).length;
    else if (c === "]") drop = (out.match(/\[/g) || []).length < (out.match(/\]/g) || []).length;
    if (!drop) break;
    out = out.slice(0, -1);
  }
  return out;
}

function percentDecodeFileUrl(tok) {
  if (tok.slice(0, 7).toLowerCase() !== "file://") return null;
  let rest = tok.slice(7);
  if (rest.slice(0, 9).toLowerCase() === "localhost") rest = rest.slice(9);
  const q = rest.search(/[?#]/);
  if (q >= 0) rest = rest.slice(0, q);
  if (!rest.startsWith("/")) return null;
  // decode %HH only; invalid percent fails
  let out = "";
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "%") {
      const hex = rest.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 2;
    } else out += ch;
  }
  const bytes = Buffer.from(out, "latin1");
  const decoded = bytes.toString("utf8");
  if (decoded.includes("\uFFFD")) return null;
  if (!decoded.startsWith("/") || decoded.startsWith("//") || decoded.includes("\n") || decoded.includes("\r") || decoded.includes("\0")) return null;
  if (decoded.split("/").includes("..")) return null;
  if (/^\/[A-Za-z]:[\\/]/.test(decoded)) return decoded.slice(1);
  return decoded;
}

function docEndIndex(tok) {
  // last position where a doc extension ends the token
  let best = null;
  for (let i = 0; i < tok.length; i++) {
    if (tok[i] !== ".") continue;
    for (const ext of DOC_EXT) {
      if (tok.slice(i + 1, i + 1 + ext.length).toLowerCase() !== ext) continue;
      const e = i + 1 + ext.length;
      const next = e < tok.length ? tok[e] : "";
      let ends;
      if (!next) ends = true;
      else if (/[A-Za-z0-9_/-]/.test(next)) ends = false;
      else if (next === ".") ends = !(e + 1 < tok.length && /[A-Za-z0-9]/.test(tok[e + 1]));
      else ends = true;
      if (ends && i > 0) best = e;
    }
  }
  return best;
}

function isRelDoc(tok) {
  const slash = tok.indexOf("/");
  if (slash <= 0) return false;
  const first = tok.slice(0, slash);
  const firstOk = first === ".." || first.startsWith(".") || (!first.includes(".") && first.length > 0) || first === ".";
  if (!firstOk) return false;
  if (tok.startsWith("~") || tok.includes("//") || /[*?<>{}$[\]|:]/.test(tok) || /\s/.test(tok)) return false;
  return docEndIndex(tok) === tok.length;
}

function wholeTarget(tok) {
  if (!tok || /\s/.test(tok)) return null;
  const low = tok.slice(0, 8).toLowerCase();
  if (low.startsWith("http://") || low.startsWith("https://")) {
    const host = hostOf(tok);
    if (!host) return null;
    return { kind: urlKind(tok), target: tok };
  }
  const tl = tok.toLowerCase();
  if (tl.startsWith("localhost:") || tl.startsWith("127.0.0.1:")) {
    const rest = tl.startsWith("localhost:") ? tl.slice(10) : tl.slice(10);
    if (/^\d/.test(rest)) {
      const u = `http://${tok}`;
      return { kind: urlKind(u), target: u };
    }
  }
  if (tl.startsWith("claude.ai/") || tl.startsWith("github.com/")) {
    const u = `https://${tok}`;
    const k = urlKind(u);
    if (k === "artifact" || k === "pr" || k === "issue" || k === "ci") return { kind: k, target: u };
  }
  const isWinPath = /^[A-Za-z]:[\\/]/.test(tok);
  if ((tok.startsWith("/") && !tok.startsWith("//") || tok.startsWith("~/") || isWinPath) && docEndIndex(tok) === tok.length) {
    return { kind: "doc", target: tok };
  }
  const fp = percentDecodeFileUrl(tok);
  if (fp && docEndIndex(fp) === fp.length) return { kind: "doc", target: fp };
  return null;
}

function wholeRel(tok, relative) {
  const w = wholeTarget(tok);
  if (w) return w;
  if (relative && isRelDoc(tok)) return { kind: "doc", target: tok };
  return null;
}

function markRange(taken, s, e, val) {
  for (let i = Math.max(0, s); i < Math.min(taken.length, e); i++) taken[i] = val;
}

function startsHere(text, i) {
  if (i === 0) return true;
  const c = text[i - 1];
  return !(/[A-Za-z0-9/._~:@%+=#$&\\-]/.test(c));
}

function isPathChar(c) {
  return !(/\s/.test(c) || /[\x00-\x1f\x7f]/.test(c) || "`<>\"'|()[]{}*,;".includes(c) || CJK_PUNCT.includes(c));
}

// Find targets in markdown-ish reply text. Offsets are UTF-16 indices (JS string indices).
export function detectTargets(text, { relative = false } = {}) {
  const src = String(text ?? "");
  const taken = new Uint8Array(src.length); // 0 = searchable, 1 = taken
  const hits = [];
  // 1. Markdown links and images: [label](dest), ![alt](url)
  const linkRe = /(!?)\[([^\]]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
  let m;
  while ((m = linkRe.exec(src))) {
    const start = m.index;
    const end = linkRe.lastIndex;
    if (m[1] === "!") { markRange(taken, start, end, true); continue; }
    let dest = m[3];
    let destStart = start + m[0].indexOf("(") + 1;
    // find actual dest offset inside match
    const innerStart = start + m[1].length + 1 + m[2].length + 2; // after [label](
    let p = innerStart;
    while (p < end && /\s/.test(src[p])) p++;
    if (dest.startsWith("<")) { destStart = p + 1; dest = dest.slice(1, -1); }
    else destStart = p;
    const destOffset = src.indexOf(m[3].startsWith("<") ? m[3] : m[3], start);
    const ds = destOffset >= 0 ? destOffset : destStart;
    const w = wholeRel(dest, relative);
    if (w) hits.push({ start: ds, end: ds + dest.length, kind: w.kind, target: w.target });
    markRange(taken, start, end, true);
  }
  // 2. Autolinks <https://...> and HTML tags
  for (let i = 0; i < src.length; i++) {
    if (taken[i] || src[i] !== "<") continue;
    const close = src.indexOf(">", i + 1);
    if (close < 0) continue;
    const inner = src.slice(i + 1, close);
    const innerLow = inner.slice(0, 8).toLowerCase();
    if (innerLow.startsWith("http://") || innerLow.startsWith("https://")) {
      const w = wholeTarget(inner);
      if (w) hits.push({ start: i + 1, end: close, kind: w.kind, target: w.target });
      markRange(taken, i, close + 1, true);
      i = close;
      continue;
    }
    // HTML tag: skip rest of the paragraph (upstream html flag)
    if (/^[A-Za-z/!]/.test(inner)) {
      markRange(taken, i, close + 1, true);
      let j = close + 1;
      while (j < src.length && !(src[j] === "\n" && (j + 1 >= src.length || src[j + 1] === "\n"))) { taken[j] = 1; j++; }
      i = j - 1;
    }
  }
  // 3. Inline code spans
  for (let i = 0; i < src.length; i++) {
    if (taken[i] || src[i] !== "`") continue;
    let n = 0;
    while (src[i + n] === "`") n++;
    let j = i + n;
    let found = -1;
    while (j < src.length) {
      if (src[j] === "`") {
        let k = 0;
        while (src[j + k] === "`") k++;
        if (k === n) { found = j; break; }
        j += k;
      } else j++;
    }
    if (found < 0) { markRange(taken, i, i + n, true); i += n - 1; continue; }
    const innerStart = i + n;
    const inner = src.slice(innerStart, found);
    const lead = inner.length - inner.trimStart().length;
    const tok = inner.trim();
    if (tok) {
      const w = wholeRel(tok, relative);
      if (w && inner.trim() === tok) hits.push({ start: innerStart + lead, end: innerStart + lead + tok.length, kind: w.kind, target: w.target });
    }
    markRange(taken, i, found + n, true);
    i = found + n - 1;
  }
  // 4. Fenced code blocks and indented code blocks, reference definitions
  const lines = src.split("\n");
  let lineStart = 0;
  let inFence = null;
  let prevBlank = true;
  for (const line of lines) {
    const lineEnd = lineStart + line.length;
    if (inFence) {
      markRange(taken, lineStart, lineEnd, true);
      const trim = line.trim();
      if (trim.startsWith(inFence.marker) && trim.replace(new RegExp("^" + inFence.marker.replace(/`/g, "\\`") + "+"), "").trim() === "") inFence = null;
    } else {
      const fm = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fm) {
        inFence = { marker: fm[1] };
        markRange(taken, lineStart, lineEnd, true);
      } else if (prevBlank && /^(?: {4}|\t)/.test(line) && line.trim()) {
        markRange(taken, lineStart, lineEnd, true);
      } else if (/^\s{0,3}\[[^\]]+\]:/.test(line)) {
        markRange(taken, lineStart, lineEnd, true);
      }
    }
    prevBlank = line.trim() === "";
    lineStart = lineEnd + 1;
  }
  // 5. Bare URLs in remaining plain text
  const urlRe = /(?:https?:\/\/|localhost:\d|127\.0\.0\.1:\d|claude\.ai\/|github\.com\/)[^\s<>"'`]+/gi;
  while ((m = urlRe.exec(src))) {
    const s = m.index;
    if (taken[s] || !startsHere(src, s)) continue;
    let tok = trimUrlEnd(m[0]);
    if (!tok) continue;
    let e = s + tok.length;
    if (taken.slice(s, e).some((x) => x)) continue;
    const w = wholeTarget(tok);
    if (!w) continue;
    hits.push({ start: s, end: e, kind: w.kind, target: w.target });
    markRange(taken, s, e, true);
  }
  // 6. Bare absolute paths and file: URLs
  for (let i = 0; i < src.length; i++) {
    if (taken[i]) continue;
    const two = src.slice(i, i + 2);
    const begins = (src[i] === "/" && src[i + 1] !== "/" && !/\s/.test(src[i + 1] || "")) || two === "~/" || /^[A-Za-z]:[\\/]/.test(src.slice(i, i + 3));
    const beginsFile = src.slice(i, i + 7).toLowerCase() === "file://";
    if (!begins && !beginsFile) continue;
    if (!startsHere(src, i)) continue;
    let j = i;
    while (j < src.length && isPathChar(src[j])) j++;
    if (beginsFile) {
      // file:// paths may contain percent escapes, consumed by isPathChar too (includes % + letters)
      const cand = src.slice(i, j);
      const fp = percentDecodeFileUrl(cand);
      if (fp) {
        const e = i + cand.length;
        if (docEndIndex(fp) === fp.length) {
          hits.push({ start: i, end: e, kind: "doc", target: fp });
          markRange(taken, i, e, true);
          i = e - 1;
          continue;
        }
      }
    }
    const tok = src.slice(i, j);
    const eDoc = docEndIndex(tok);
    const isAbs = tok.startsWith("/") || tok.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(tok);
    if (isAbs && eDoc != null) {
      const end = i + eDoc;
      if (taken.slice(i, end).some((x) => x)) { i = j - 1; continue; }
      const t = tok.slice(0, eDoc);
      if (t.startsWith("/") && !t.startsWith("//") || t.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(t)) {
        hits.push({ start: i, end, kind: "doc", target: t });
        markRange(taken, i, end, true);
        i = end - 1;
        continue;
      }
    }
    i = Math.max(i, j - 1);
  }
  // 7. Relative doc paths
  if (relative) {
    for (let i = 0; i < src.length; i++) {
      if (taken[i] || !/[A-Za-z0-9._]/.test(src[i]) || !startsHere(src, i)) continue;
      let j = i;
      while (j < src.length && isPathChar(src[j])) j++;
      const tok = src.slice(i, j);
      const e = docEndIndex(tok);
      if (e != null) {
        const t = tok.slice(0, e);
        if (isRelDoc(t) && !taken.slice(i, i + e).some((x) => x)) {
          hits.push({ start: i, end: i + e, kind: "doc", target: t });
          markRange(taken, i, i + e, true);
          i = i + e - 1;
          continue;
        }
      }
      i = Math.max(i, j - 1);
    }
  }
  hits.sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  let lastEnd = -1;
  for (const h of hits) {
    if (h.end <= h.start || h.start < lastEnd) continue;
    out.push(h);
    lastEnd = h.end;
  }
  return out;
}

export function detectLinks(text) {
  return detectTargets(String(text ?? ""), { relative: false });
}

// ── fenced commands in a reply (resources: kind cmd) ─────────────────────────────────────────────────────────────────────
const CMD_LANGS = new Set(["", "sh", "bash", "zsh", "shell", "console"]);

function oneLine(s) {
  return String(s ?? "").split(/\r?\n/).map((l) => l.trim().replace(/\\$/, "").trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");
}

function extractCommands(text) {
  const src = String(text ?? "");
  const out = [];
  const lines = src.split("\n");
  let offset = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fm = /^(`{3,}|~{3,})(.*)$/.exec(line.trim());
    if (fm) {
      const fence = fm[1][0];
      const info = fm[2].trim();
      const lang = (info.split(/\s+/)[0] || "").toLowerCase();
      const blockStartOffset = offset;
      const bodyLines = [];
      let j = i + 1;
      let lineOffset = offset + Buffer.byteLength(line, "utf8") + 1;
      const bodyStartOffset = lineOffset;
      let closed = false;
      while (j < lines.length) {
        const l2 = lines[j];
        if (l2.trim().startsWith(fence.repeat(3)) && l2.trim().replace(new RegExp("^" + (fence === "`" ? "\\`" : "~") + "+"), "").trim() === "") { closed = true; break; }
        bodyLines.push(l2);
        lineOffset += Buffer.byteLength(l2, "utf8") + 1;
        j++;
      }
      if (closed && CMD_LANGS.has(lang)) {
        let all = bodyLines.join("\n").trim();
        if (all.startsWith("$ ")) all = all.slice(2).trimStart();
        const ls = all.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
        let ok = false;
        let cmd = "";
        if (all && !all.startsWith("#") && [...all].length <= 400 && ls.length > 0) {
          if (ls.length === 1) { ok = true; cmd = all.trim(); }
          else if (ls.slice(0, -1).every((l) => l.endsWith("\\"))) { ok = true; cmd = all.trim(); }
        }
        if (ok) {
          // title: last line of the paragraph/heading right before the block
          let title = "";
          let k = i - 1;
          while (k >= 0 && !lines[k].trim()) k--;
          if (k >= 0) {
            let t = lines[k].trim();
            if (/^#{1,6}\s+/.test(t)) t = t.replace(/^#{1,6}\s+/, "");
            t = t.replace(/[:：]+$/, "").trim();
            title = t.slice(0, 80);
          }
          if (!title) title = oneLine(cmd).slice(0, 60);
          out.push({ start: blockStartOffset, kind: "cmd", target: cmd.trim(), title, detail: oneLine(cmd) });
        }
      }
      // advance offset past the block
      for (let k = i; k <= Math.min(j, lines.length - 1); k++) offset += Buffer.byteLength(lines[k], "utf8") + 1;
      i = j + 1;
      continue;
    }
    offset += Buffer.byteLength(line, "utf8") + 1;
    i++;
  }
  return out;
}

// ── resources normalization + list ────────────────────────────────────────────────────────────────────────────────────────
function hostPort(scheme, auth) {
  const hasPort = auth.includes(":") && !auth.slice(auth.lastIndexOf(":")).includes("]");
  return hasPort ? auth : `${auth}:${scheme === "https" ? 443 : 80}`;
}

function urlParts(url) {
  let scheme = "http", rest = url;
  const idx = url.indexOf("://");
  if (idx >= 0) { scheme = url.slice(0, idx).toLowerCase(); rest = url.slice(idx + 3); }
  const hash = rest.indexOf("#");
  if (hash >= 0) rest = rest.slice(0, hash);
  let slash = rest.length;
  for (const ch of ["/", "?"]) { const k = rest.indexOf(ch); if (k >= 0 && k < slash) slash = k; }
  const authRaw = rest.slice(0, slash);
  const auth = (authRaw.includes("@") ? authRaw.slice(authRaw.lastIndexOf("@") + 1) : authRaw).toLowerCase();
  const tail = rest.slice(slash);
  const q = tail.indexOf("?");
  const path = q >= 0 ? tail.slice(0, q) : tail;
  const query = q >= 0 ? tail.slice(q) : "";
  return { scheme, auth, path, query };
}

function homeJoin(home, rest) {
  const h = String(home ?? "").replace(/[\\/]+$/, "");
  return `${h}/${rest}`;
}

function tildePath(p, home) {
  if (!home) return p;
  const h = String(home).replace(/[\\/]+$/, "");
  if (p === h) return "~";
  if (p.startsWith(h + "/") || p.startsWith(h + "\\")) return "~/" + p.slice(h.length + 1);
  return p;
}

export function normalResource(kind, target, home) {
  if (kind === "doc") {
    const p = target.startsWith("~/") && home ? homeJoin(home, target.slice(2)) : target;
    return { kind: "doc", key: `doc:${p}`, target: p };
  }
  if (kind === "local") {
    const { scheme, auth } = urlParts(target);
    return { kind: "local", key: `local:${hostPort(scheme, auth)}`, target };
  }
  if (kind === "cmd") {
    return { kind: "cmd", key: `cmd:${target.trim()}`, target: target.trim() };
  }
  if (kind === "pr" || kind === "issue" || kind === "ci") {
    const { path } = urlParts(target);
    const seg = path.split("/").filter(Boolean);
    if (seg.length < (kind === "ci" ? 5 : 4)) return normalResource("link", target, home);
    const page = kind === "ci" ? `actions/runs/${seg[4]}` : `${seg[2]}/${seg[3]}`;
    const u = `https://github.com/${seg[0]}/${seg[1]}/${page}`;
    return { kind, key: u, target: u };
  }
  const { scheme, auth, path, query } = urlParts(target);
  const key = `${scheme}://${auth}${path}${query}`.replace(/\/+$/, "");
  return { kind, key, target };
}

function fileTitle(path) {
  let ext = extname(path).slice(1).toLowerCase();
  if (ext !== "md" && ext !== "html" && ext !== "htm") return null;
  let head;
  try {
    const fd = openSync(path, "r");
    try { const buf = Buffer.alloc(4096); const n = readSync(fd, buf, 0, 4096, 0); head = buf.subarray(0, n).toString("utf8"); } finally { closeSync(fd); }
  } catch { return null; }
  if (ext === "md") {
    const line = head.split(/\r?\n/).find((l) => l.startsWith("# "));
    if (line) { const t = line.slice(2).trim(); if (t) return t; }
  } else {
    const low = head.toLowerCase();
    const s0 = low.indexOf("<title");
    if (s0 >= 0) {
      const gt = low.indexOf(">", s0);
      const e = low.indexOf("</title", gt + 1);
      if (gt >= 0 && e > gt) {
        const t = head.slice(gt + 1, e).trim().replace(/\s+/g, " ");
        if (t) return t;
      }
    }
  }
  return null;
}

function openableDoc(target) {
  try {
    const real = realpathSync(target);
    const st = statSync(real);
    if (!st.isFile()) return null;
    const ext = extname(real).slice(1).toLowerCase();
    if (!DOC_EXTS.has(ext)) return null;
    return real;
  } catch {
    return null;
  }
}

function describeResource(r, home) {
  if (r.kind === "doc") {
    const real = openableDoc(r.target);
    const name = basename(r.target) || r.target;
    r.title = (real && fileTitle(real)) || name;
    const dir = dirname(r.target);
    r.detail = dir && dir !== "." ? tildePath(dir, home) : "";
    r.exists = Boolean(real);
  } else if (r.kind === "pr" || r.kind === "issue" || r.kind === "ci") {
    const seg = r.target.replace(/^https:\/\/github\.com\//, "").split("/");
    r.detail = `${seg[0]}/${seg[1]}`;
    const n = seg[seg.length - 1] ?? "";
    r.title = r.kind === "ci" ? `CI run ${n}` : `${r.detail}#${n}`;
  } else if (r.kind === "cmd") {
    r.detail = oneLine(r.target);
  } else if (r.kind === "local") {
    const { scheme, auth } = urlParts(r.target);
    r.title = auth.includes(":") ? auth : hostPort(scheme, auth);
    r.detail = auth.includes(":") ? auth.slice(0, auth.lastIndexOf(":")) : auth;
  } else {
    const { auth, path } = urlParts(r.target);
    if (!r.title) r.title = r.kind === "artifact" ? "Artifact" : `${auth}${path.replace(/\/+$/, "")}`;
    r.detail = auth;
  }
  return r;
}

function realDocPath(p) {
  try {
    const dir = dirname(p);
    const name = basename(p);
    const rdir = realpathSync(dir);
    const full = nodeJoin(rdir, name);
    // Use real file when not a symlink? Keep folder real path + name (matches upstream real_doc behavior).
    return full;
  } catch {
    return p;
  }
}

// Build the resource list from final items (assistant texts only). `agentCwd` resolves relative docs.
function absDocLike(p) {
  return typeof p === "string" && p.length > 0 && (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("~/"));
}
function cdDirsOf(cmd, base) {
  const out = [];
  const s = String(cmd ?? "");
  // Only real cd commands (at the start or after a command separator), not text inside echo/strings.
  const re = /(?:^|[;&|]\s*)cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  let m;
  while ((m = re.exec(s))) {
    let d = m[1] ?? m[2] ?? m[3] ?? "";
    if (!d || d === "-" || d.startsWith("-")) continue;
    if (!(d.startsWith("/") || /^[A-Za-z]:[\\/]/.test(d) || d.startsWith("~/"))) {
      if (base) d = nodeJoin(String(base), d); else continue;
    }
    out.push(d);
  }
  return out;
}

export function collectResources(items, { home = null, cwd = null, kind = null, cwds = null } = {}) {
  const held = new Map(); // key -> Held
  const cwdBases = [];
  const fileBases = [];
  const seenBase = new Set();
  const pushBase = (b) => {
    if (typeof b !== "string" || !b) return;
    const key = normKeyPath(b);
    if (seenBase.has(key)) return;
    seenBase.add(key);
    cwdBases.push(b);
  };
  const normKeyPath = (p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (cwd) pushBase(String(cwd));
  if (Array.isArray(cwds)) for (const b of cwds) pushBase(String(b));
  let seq = 0;
  const add = (kindRaw, targetRaw, opts = {}) => {
    let kind = kindRaw;
    let target = targetRaw;
    let key;
    let rel = null;
    if (kind === "doc" && isRelDoc(target)) {
      rel = target.replace(/^\.\//, "");
      key = `rel:${rel}`;
      target = rel;
    } else {
      const n = normalResource(kind, target, home);
      kind = n.kind;
      key = n.key;
      target = n.target;
    }
    seq += 1;
    const ts = opts.ts ?? null;
    let h = held.get(key);
    if (!h) {
      h = { key, kind, target, row: opts.row, first_ts: ts, last_ts: ts, mentions: 1, seq, titles: [], rel };
      held.set(key, h);
    } else {
      h.mentions += 1;
      if (ts != null) { h.last_ts = ts; if (h.first_ts == null) h.first_ts = ts; }
      h.row = opts.row;
      h.target = target;
      h.seq = seq;
    }
    if (opts.title) h.titles = [{ given: opts.title }];
  };
  for (const it of mergedItems(items)) {
    if (it.kind === "tools") {
      for (const chip of it.chips || []) {
        for (const call of chip.calls || []) {
          const toolName = String(call.tool_name ?? call.name ?? "");
          let input = null;
          if (typeof call.detail === "string" && call.detail.startsWith("{")) {
            try { const v = JSON.parse(call.detail); if (v && typeof v === "object" && !Array.isArray(v)) input = v; } catch {}
          }
          if (typeof call.cwd === "string" && call.cwd) pushBase(call.cwd);
          if (input) {
            for (const k of ["file_path", "path", "notebook_path", "Path", "AbsolutePath", "TargetFile"]) {
              const v = input[k];
              if (absDocLike(v)) fileBases.push(v);
            }
            for (const k of ["command", "cmd", "Cmd", "CommandLine", "command_line"]) {
              const v = input[k];
              if (typeof v === "string") {
                for (const d of cdDirsOf(v, call.cwd ?? cwd)) pushBase(d);
              }
            }
          }
          if (/artifact/i.test(toolName) && input && String(input.action ?? "") === "publish" && !call.is_error) {
            const outText = String(call.output ?? "");
            const m = /https:\/\/claude\.ai(?:\/code)?\/artifact\/[A-Za-z0-9_-]+/.exec(outText);
            if (m) {
              let title = typeof input.title === "string" && input.title ? input.title : null;
              if (!title && typeof input.file_path === "string" && input.file_path) {
                try { if (statSync(input.file_path).isFile()) title = fileTitle(input.file_path) || null; } catch {}
              }
              add("artifact", m[0], { row: it.id, ts: it.ts ?? call.ts ?? null, title });
            }
          }
        }
      }
      continue;
    }
    if (it.kind !== "assistant") continue;
    if (typeof it.cwd === "string" && it.cwd) pushBase(it.cwd);
    const text = String(it.text ?? "");
    const found = [];
    for (const f of detectTargets(text, { relative: true })) found.push({ start: f.start, kind: f.kind, target: f.target, title: null });
    for (const c of extractCommands(text)) found.push({ start: c.start, kind: "cmd", target: c.target, title: c.title });
    found.sort((a, b) => a.start - b.start);
    for (const f of found) add(f.kind, f.target, { row: it.id, ts: it.ts ?? null, title: f.title });
  }
  // resolve relative docs against cwd (or collected cwds) where possible; unresolved relative docs are not listed
  const merged = [];
  const byKey = new Map();
  for (const h of held.values()) {
    let h2 = h;
    if (h.rel != null) {
      const rel = h.rel;
      const relNorm = String(rel).replace(/\\/g, "/").replace(/^\.\//, "");
      const relLow = relNorm.toLowerCase();
      const cands = new Set();
      for (const b of cwdBases) {
        const p = nodeJoin(String(b), rel);
        try { if (statSync(p).isFile()) cands.add(realDocPath(p)); } catch {}
      }
      for (const f of fileBases) {
        const fn = String(f).replace(/\\/g, "/").replace(/^\.\//, "");
        const fl = fn.toLowerCase();
        if (fl === relLow || fl.endsWith("/" + relLow)) {
          try { if (statSync(f).isFile()) cands.add(realDocPath(f)); } catch {}
        }
      }
      if (cands.size !== 1) continue;
      const resolved = [...cands][0];
      const key = `doc:${resolved}`;
      h2 = { ...h, key, kind: "doc", target: resolved, rel: null };
    } else if (h.key.startsWith("doc:")) {
      const rp = realDocPath(h.target);
      if (rp !== h.target) h2 = { ...h, key: `doc:${rp}`, target: rp };
    }
    const existing = byKey.get(h2.key);
    if (existing) {
      existing.mentions += h2.mentions;
      if (h2.first_ts != null) existing.first_ts = existing.first_ts == null ? h2.first_ts : Math.min(existing.first_ts, h2.first_ts);
      if (h2.seq > existing.seq) {
        existing.seq = h2.seq; existing.row = h2.row; existing.target = h2.target; existing.last_ts = h2.last_ts ?? existing.last_ts;
        existing.titles = h2.titles;
      }
    } else {
      byKey.set(h2.key, { ...h2 });
      merged.push(byKey.get(h2.key));
    }
  }
  merged.sort((a, b) => {
    const at = a.last_ts ?? -Infinity, bt = b.last_ts ?? -Infinity;
    if (bt !== at) return bt - at;
    return b.seq - a.seq;
  });
  return merged.map((h) => {
    const r = {
      type: "res",
      id: fnv1a(h.key),
      kind: h.kind,
      target: h.target,
      title: "",
      detail: "",
      row: h.row,
      first_ts: h.first_ts,
      last_ts: h.last_ts,
      mentions: h.mentions,
    };
    if (h.titles.length) r.title = h.titles[h.titles.length - 1].given;
    return describeResource(r, home);
  });
}

// Parse a whole log (or a byte range) into resources. `from` is a line start offset to read from.
export function resourcesForFile(path, { home = null, cwd = null, kind = null, from = 0, sizeLimit = null } = {}) {
  const st = statSync(path);
  const size = sizeLimit != null ? Math.min(sizeLimit, st.size) : st.size;
  if (from > size) return { resources: [], size };
  const data = from === 0 ? readFileSync(path) : readSpan(path, from, st.size);
  const buf = from === 0 && size < data.length ? data.subarray(0, size) : data;
  // Whole lines only up to `size`
  let end = buf.length;
  if (from === 0 && size < st.size) {
    const nl = buf.lastIndexOf(0x0a);
    end = nl >= 0 ? nl + 1 : 0;
  } else if (size === st.size) {
    const nl = buf.lastIndexOf(0x0a);
    end = nl >= 0 ? nl + 1 : 0;
  }
  const body = buf.subarray(0, end);
  const r = linesFromBuffer(body, from);
  const parsed = parseConversation(r.lines, r.offsets);
  const resources = collectResources(parsed.items, { home, cwd, kind, cwds: parsed.cwds });
  return { resources, size, lines: r.lines, offsets: r.offsets };
}

export { extractCommands, oneLine, parseJsonLine, isObj };
