// Windows-native session log locator + hc helpers for flockbook-modfeed (Protocol v1).
// Zero lsof / ps / shell: hc get --json tells us the terminal, its agent and cwd, and the log is found
// on the filesystem for Claude Code, Pi, Codex and AGY. Cache is schema-compatible with agylog.js patchCache.
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, openSync, readSync, closeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { atomicReplace, homeDir, isShellAgent, normPath, resolveWinSpawn, whichBin } from "../platform.js";
import { isWinFileLocked, withFileLock } from "../lock.js";

export class MfError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "MfError";
    this.code = code;
    this.message = message || code;
  }
}

export const SIDECAR_NAME = "0.16.0-loomr-win";
export const REMOTE_OFF = "Flockbook does not run its helper on other machines. To change it: Flockbook settings, Helper on other machines: Ask.";
export const RECHECK_S = 30;

// ── config.json ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function configDir(homeOpt) {
  if (homeOpt && String(homeOpt).trim()) return join(String(homeOpt), "flockbook");
  // Without --home: the folder this executable is in when that is <home>/flockbook/bin/flockbook-modfeed(.exe).
  const exe = process.execPath;
  if (!exe) return null;
  const bin = dirname(exe);
  const fb = dirname(bin);
  if (basename(bin).toLowerCase() === "bin" && basename(fb).toLowerCase() === "flockbook") return fb;
  return null;
}

export function loadConfig(homeOpt) {
  const dir = configDir(homeOpt);
  if (!dir) return { remoteNever: false };
  try {
    const o = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
    if (!o || typeof o !== "object" || Array.isArray(o)) return { remoteNever: false };
    return { remoteNever: o.remote_helper === "never", raw: o };
  } catch {
    return { remoteNever: false };
  }
}

// ── terminal addresses ─────────────────────────────────────────────────────────────────────────────────────────────────
// Returns { terminal } for a local address; throws bad_terminal / remote-off / remote_helper_unsupported otherwise.
export function parseTerminalArg(raw, homeOpt) {
  let addr = String(raw ?? "");
  if (addr.startsWith("hc:")) addr = addr.slice(3);
  const parts = addr.split("/");
  if (parts.length === 1) {
    if (!parts[0]) throw new MfError("bad_terminal", `not a terminal address: ${raw}`);
    return { terminal: parts[0] };
  }
  if (parts.length === 2 && parts[0] && parts[1]) {
    if (loadConfig(homeOpt).remoteNever) throw new MfError("remote-off", REMOTE_OFF);
    throw new MfError("remote_helper_unsupported", "Flockbook cannot run its helper on another machine from this Windows build.");
  }
  throw new MfError("bad_terminal", `not a terminal address: ${raw}`);
}

// ── hc process calls ───────────────────────────────────────────────────────────────────────────────────────────────────
function decode(buf) {
  if (buf == null) return "";
  if (typeof buf === "string") return buf;
  try { return Buffer.from(buf).toString("utf8"); } catch { return String(buf); }
}

export function hcArgv(args, env = process.env) {
  // Test hook: LOOMR_HC_SCRIPT runs a JS fake with the current runtime (never set by users).
  if (env && env.LOOMR_HC_SCRIPT) return [process.execPath, String(env.LOOMR_HC_SCRIPT), ...args];
  const bin = (env && env.LOOMR_HC) || whichBin("hc", env) || "hc";
  return resolveWinSpawn([bin, ...args], env);
}

export function spawnHc(args, env = process.env, { timeout = 20000 } = {}) {
  const argv = hcArgv(args, env);
  try {
    const r = spawnSync(argv[0], argv.slice(1), { env, encoding: "utf8", windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 });
    return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error || null };
  } catch (e) {
    return { code: 127, stdout: "", stderr: String(e?.message ?? e), error: e };
  }
}

function hcError(info) {
  const out = String(info?.stdout ?? "");
  // hc prints JSON errors: {"error":{"kind":"not_found","message":"no terminal \"t9\""}}.
  for (const line of out.split(/\r?\n/).reverse()) {
    const t = line.trim();
    if (!t) continue;
    try {
      const o = JSON.parse(t);
      const e = o?.error;
      if (e && typeof e === "object") {
        const kind = String(e.kind ?? "").toLowerCase();
        const msg = String(e.message ?? "");
        if (kind === "not_found" || /no terminal|not found/i.test(msg)) return new MfError("no-terminal", msg || "no terminal in herdr-core");
        return new MfError("no-core", /unavailable|connect|refused/i.test(kind + " " + msg) ? "herdr-core is not running" : (msg || "herdr-core did not answer"));
      }
      break;
    } catch {}
  }
  const all = (out + "\n" + String(info?.stderr ?? "")).trim();
  if (/no terminal|not_found|no such terminal|unknown terminal/i.test(all)) {
    return new MfError("no-terminal", all.split(/\r?\n/)[0] || "no terminal in herdr-core");
  }
  if (/unavailable|connect|socket|not running|refused|ECONNREFUSED|ENOENT/i.test(all) || !all) {
    return new MfError("no-core", "herdr-core is not running");
  }
  return new MfError("no-terminal", all.split(/\r?\n/)[0] || "no terminal in herdr-core");
}

export function hcGet(terminal, env = process.env) {
  const r = spawnHc(["get", terminal, "--json"], env);
  if (r.error && r.error.code === "ENOENT") throw new MfError("no-core", "herdr-core is not running");
  const out = String(r.stdout ?? "").trim();
  if (r.code !== 0) throw hcError(r);
  let parsed;
  try {
    parsed = JSON.parse(out.split(/\r?\n/).filter(Boolean).pop() ?? "");
  } catch {
    throw new MfError("core", "herdr-core did not answer");
  }
  if (parsed?.error) throw hcError(r);
  const info = parsed && typeof parsed === "object" && parsed.terminal && typeof parsed.terminal === "object" ? parsed.terminal : parsed;
  if (!info || typeof info !== "object" || Array.isArray(info)) throw new MfError("no-terminal", `no terminal ${terminal} in herdr-core`);
  if (!info.address && !info.argv && !info.foreground && !info.pid) throw new MfError("no-terminal", `no terminal ${terminal} in herdr-core`);
  return info;
}

export function hcReadScreen(terminal, env = process.env) {
  const r = spawnHc(["read", terminal], env, { timeout: 10000 });
  if (r.code !== 0) return { ok: false, text: "" };
  return { ok: true, text: String(r.stdout ?? "") };
}

export function hcSend(terminal, text, env = process.env) {
  const r = spawnHc(["send", terminal, text], env, { timeout: 25000 });
  return r.code === 0;
}

export function hcKeys(terminal, keys, env = process.env) {
  const list = Array.isArray(keys) ? keys : [keys];
  const r = spawnHc(["keys", terminal, ...list.map(String)], env, { timeout: 25000 });
  return r.code === 0;
}

// ── agent kind detection (strict priority order, Opus B4) ──────────────────────────────────────────────────────────────
export function mapAgentName(raw) {
  if (raw == null) return null;
  let v = String(raw).trim().replace(/^["']|["']$/g, "").toLowerCase();
  if (!v) return null;
  if (v === "agent=claude" || v === "agent=claude-code") v = "claude";
  const base = v.replace(/\\/g, "/").split("/").pop().replace(/\.(exe|cmd|bat|ps1|com)$/i, "");
  if (base === "claude" || base === "claude-code" || base === "claude_code" || base === "claude code" || base === "anthropic-claude" || base.startsWith("claude-code")) return "claude";
  if (base === "codex" || base === "codex-cli" || base === "openai-codex") return "codex";
  if (base === "pi" || base === "pi-coding-agent") return "pi";
  if (base === "agy" || base === "antigravity" || base === "antigravity-cli" || base === "antigravity_cli") return "agy";
  return null;
}

export function kindFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  const tokens = argv.map(String);
  for (let i = 0; i < Math.min(tokens.length, 8); i++) {
    const t = tokens[i].trim();
    if (!t) continue;
    if (i < 2 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) continue; // env assignment
    if (t.startsWith("-")) continue;
    const low = t.toLowerCase().replace(/\\/g, "/");
    if (low.includes("/@anthropic-ai/claude-code") || low.includes("/claude-code/") || low.includes("/claude/cli.")) return "claude";
    if (low.includes("/@openai/codex") || low.includes("/codex-cli/") || low.includes("/@openai/codex-cli")) return "codex";
    if (low.includes("/@mariozechner/pi-coding-agent") || low.includes("/pi-coding-agent/") || low.includes("/@mariozechner/pi/")) return "pi";
    if (low.includes("/antigravity-cli/") || low.includes("/antigravity/")) return "agy";
    const base = low.split("/").pop();
    const m = mapAgentName(base);
    if (m) return m;
    // A shell wrapper (pwsh -Command ...) does not say which agent it runs.
    if (isShellAgent(base)) continue;
  }
  return null;
}

export function innerArgvs(info) {
  const out = [];
  for (const argv of [info?.argv, info?.foreground?.argv]) {
    if (!Array.isArray(argv)) continue;
    const idx = argv.findIndex((t) => {
      const s = String(t).toLowerCase().replace(/\\/g, "/");
      return s === "_exec" || s.endsWith("/_exec") || s.endsWith("loomr _exec");
    });
    if (idx < 0) continue;
    const dd = argv.findIndex((t, i) => i > idx && String(t) === "--");
    if (dd > idx) out.push(argv.slice(dd + 1));
  }
  return out;
}

export function detectAgentKind(info) {
  // 1. info.status.app
  if (info?.status && typeof info.status === "object") {
    const k = mapAgentName(info.status.app);
    if (k) return k;
  }
  // 2. info.labels.agent
  if (info?.labels && typeof info.labels === "object") {
    const k = mapAgentName(info.labels.agent);
    if (k) return k;
  }
  // 3. inner argv after `--` when launched via `loomr _exec`
  for (const inner of innerArgvs(info)) {
    const k = kindFromArgv(inner);
    if (k) return k;
  }
  // 4. info.argv / info.foreground.argv
  let k = kindFromArgv(info?.argv);
  if (k) return k;
  k = kindFromArgv(info?.foreground?.argv);
  if (k) return k;
  if (info?.foreground?.name) {
    k = mapAgentName(info.foreground.name);
    if (k) return k;
  }
  return null;
}

// ── cache.json ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function readCache(path) {
  let base = {};
  if (path) {
    try {
      const v = JSON.parse(readFileSync(path, "utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) base = v;
    } catch {}
  }
  if (!base.entries || typeof base.entries !== "object" || Array.isArray(base.entries)) base.entries = {};
  if (!base.feeds || typeof base.feeds !== "object" || Array.isArray(base.feeds)) base.feeds = {};
  return base;
}

export function writeCache(cache, path) {
  if (!path) return false;
  let tmp = null;
  try {
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true });
    tmp = join(dir, `.${basename(path)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`);
    writeFileSync(tmp, JSON.stringify(cache), "utf8");
    atomicReplace(tmp, path);
    return true;
  } catch {
    if (tmp) { try { unlinkSync(tmp); } catch {} }
    return false;
  }
}

function mergeCacheInto(target, fresh) {
  if (!target || typeof target !== "object" || !fresh || typeof fresh !== "object") return;
  target.entries = { ...fresh.entries };
  target.feeds = { ...fresh.feeds };
}

// The lock target is a sidecar path: withFileLock opens the target path in append mode on Windows,
// and an open handle on cache.json itself would block atomicReplace (rename) over it.
function cacheLockTarget(cachePath) {
  return cachePath + ".lock";
}

export async function saveEntry(cachePath, cache, terminal, entry) {
  if (!cachePath) {
    if (cache && cache.entries) cache.entries[terminal] = entry;
    return cache;
  }
  await withFileLock(cacheLockTarget(cachePath), async () => {
    const fresh = readCache(cachePath);
    fresh.entries[terminal] = entry;
    writeCache(fresh, cachePath);
    mergeCacheInto(cache, fresh);
  });
  return cache;
}

export async function saveFeeds(cachePath, cache, terminal, state) {
  if (!cachePath) {
    if (cache && cache.feeds) {
      if (state) cache.feeds[terminal] = state;
      else delete cache.feeds[terminal];
    }
    return cache;
  }
  await withFileLock(cacheLockTarget(cachePath), async () => {
    const fresh = readCache(cachePath);
    if (state) fresh.feeds[terminal] = state;
    else delete fresh.feeds[terminal];
    writeCache(fresh, cachePath);
    mergeCacheInto(cache, fresh);
  });
  return cache;
}

// ── filesystem log discovery (native Windows, zero lsof) ──────────────────────────────────────────────────────────────
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "target"]);

function safeReaddir(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function safeStat(p) {
  try { return statSync(p); } catch { return null; }
}

function listJsonl(dir) {
  const out = [];
  for (const ent of safeReaddir(dir)) {
    if (!ent.isFile() && !ent.isSymbolicLink()) continue;
    if (!/\.jsonl$/i.test(ent.name)) continue;
    const p = join(dir, ent.name);
    const st = safeStat(p);
    if (!st || !st.isFile()) continue;
    out.push({ path: p, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || 0, size: st.size });
  }
  return out;
}

// First `maxBytes` of a file, split into non-empty lines (without CR), try JSON parse.
function readHeadLines(file, maxBytes = 64 * 1024) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString("utf8").split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim());
  } catch {
    return [];
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
}

function firstJsonObjs(file, count = 12) {
  const out = [];
  for (const line of readHeadLines(file).slice(0, count)) {
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object" && !Array.isArray(o)) out.push(o);
    } catch {}
  }
  return out;
}

function newestByMtime(files) {
  return [...files].sort((a, b) => (b.mtimeMs - a.mtimeMs) || String(b.path).localeCompare(String(a.path)));
}

function pickNewest(files, createdMs) {
  if (!files.length) return null;
  const threshold = (Number.isFinite(createdMs) ? createdMs : 0) - 5000;
  const recent = files.filter((f) => f.mtimeMs >= threshold);
  return newestByMtime(recent.length ? recent : files)[0]?.path ?? null;
}

function encodedCwd(cwd) {
  return String(cwd || "").replace(/[^A-Za-z0-9]/g, "-");
}

function directoryMtime(dir) {
  const st = safeStat(dir);
  return st ? st.mtimeMs : 0;
}

function argvStrings(info) {
  return [
    ...(Array.isArray(info?.argv) ? info.argv : []),
    ...(Array.isArray(info?.foreground?.argv) ? info.foreground.argv : []),
    ...innerArgvs(info).flat(),
  ].map(String);
}

export function argvOption(argvList, name) {
  for (let i = 0; i < argvList.length; i++) {
    const t = argvList[i];
    if (t === name && i + 1 < argvList.length) return argvList[i + 1];
    if (t.startsWith(name + "=")) return t.slice(name.length + 1);
  }
  return null;
}

function claudeProjectsBase(env, home) {
  if (env && env.CLAUDE_CONFIG_DIR) return join(env.CLAUDE_CONFIG_DIR, "projects");
  return join(home, ".claude", "projects");
}

function discoverClaude(info, env, home, cwd) {
  const base = claudeProjectsBase(env, home);
  const normCwd = cwd ? normPath(cwd) : null;
  const dirs = safeReaddir(base).filter((e) => e.isDirectory()).map((e) => join(base, e.name));
  if (!dirs.length) return null;
  const enc = encodedCwd(cwd);
  const matched = new Set();
  if (enc) {
    for (const d of dirs) {
      const nm = basename(d);
      if (nm === enc || nm.toLowerCase() === enc.toLowerCase()) matched.add(d);
    }
  }
  // Fallback scan of recent project folders (newest first): first lines' cwd, normalized.
  const recent = [...dirs].sort((a, b) => directoryMtime(b) - directoryMtime(a)).slice(0, 40);
  if (normCwd) {
    for (const d of recent) {
      if (matched.has(d)) continue;
      const files = newestByMtime(listJsonl(d)).slice(0, 4);
      let hit = false;
      for (const f of files) {
        for (const o of firstJsonObjs(f.path, 10)) {
          if (typeof o.cwd === "string" && o.cwd && normPath(o.cwd) === normCwd) { hit = true; break; }
          if (typeof o.cwd === "string" && o.cwd && normPath(o.cwd).toLowerCase() === normCwd.toLowerCase()) { hit = true; break; }
        }
        if (hit) break;
      }
      if (hit) matched.add(d);
    }
  }
  // `--resume <id>` in argv: prefer <id>.jsonl.
  const args = argvStrings(info);
  const resume = argvOption(args, "--resume") || argvOption(args, "-r");
  if (resume && /^[A-Za-z0-9._-]+$/.test(resume)) {
    const want = `${resume}.jsonl`.toLowerCase();
    const dirsToSearch = [...matched, ...recent, ...dirs];
    for (const d of dirsToSearch) {
      const hit = listJsonl(d).find((f) => basename(f.path).toLowerCase() === want);
      if (hit) return hit.path;
    }
  }
  if (!matched.size) return null;
  const files = [];
  for (const d of matched) files.push(...listJsonl(d));
  return pickNewest(files, Number(info?.created_ms ?? 0));
}

function discoverPi(info, env, home, cwd) {
  const bases = [join(home, ".pi", "agent", "sessions")];
  if (env && env.PI_CODING_AGENT_DIR) {
    const p = join(env.PI_CODING_AGENT_DIR, "sessions");
    if (!bases.some((x) => normPath(x) === normPath(p))) bases.push(p);
  }
  const normCwd = cwd ? normPath(cwd) : null;
  const dirs = [];
  for (const base of bases) {
    for (const e of safeReaddir(base)) if (e.isDirectory()) dirs.push(join(base, e.name));
  }
  if (!dirs.length) return null;
  const enc = encodedCwd(cwd);
  const wanted = `--${enc}--`;
  const matched = new Set();
  if (enc) {
    for (const d of dirs) {
      const nm = basename(d);
      if (nm === wanted || nm.toLowerCase() === wanted.toLowerCase()) matched.add(d);
    }
  }
  const recent = [...dirs].sort((a, b) => directoryMtime(b) - directoryMtime(a)).slice(0, 40);
  if (normCwd) {
    for (const d of recent) {
      if (matched.has(d)) continue;
      if (!basename(d).startsWith("--")) continue;
      const files = newestByMtime(listJsonl(d)).slice(0, 3);
      let hit = false;
      for (const f of files) {
        const objs = firstJsonObjs(f.path, 3);
        const hdr = objs.find((o) => o.type === "session" || typeof o.cwd === "string") ?? objs[0];
        if (hdr && typeof hdr.cwd === "string" && hdr.cwd && (normPath(hdr.cwd) === normCwd || normPath(hdr.cwd).toLowerCase() === normCwd.toLowerCase())) { hit = true; break; }
      }
      if (hit) matched.add(d);
    }
  }
  if (!matched.size) return null;
  const files = [];
  for (const d of matched) files.push(...listJsonl(d));
  return pickNewest(files, Number(info?.created_ms ?? 0));
}

function codexDateDirs(base) {
  const out = [];
  const years = safeReaddir(base).filter((e) => e.isDirectory() && /^\d{4}$/.test(e.name)).map((e) => e.name).sort().reverse();
  for (const y of years) {
    const months = safeReaddir(join(base, y)).filter((e) => e.isDirectory() && /^\d{2}$/.test(e.name)).map((e) => e.name).sort().reverse();
    for (const m of months) {
      const days = safeReaddir(join(base, y, m)).filter((e) => e.isDirectory() && /^\d{2}$/.test(e.name)).map((e) => e.name).sort().reverse();
      for (const d of days) out.push(join(base, y, m, d));
    }
  }
  return out;
}

function discoverCodex(info, env, home, cwd) {
  const base = env && env.CODEX_HOME ? join(env.CODEX_HOME, "sessions") : join(home, ".codex", "sessions");
  const normCwd = cwd ? normPath(cwd) : null;
  const dateDirs = codexDateDirs(base).slice(0, 120);
  if (!dateDirs.length) return null;
  const args = argvStrings(info);
  // `codex resume <id>`: prefer a rollout file whose name ends with the id.
  let resumeId = null;
  const resumeIdx = args.findIndex((a) => a === "resume" || a === "--resume");
  if (resumeIdx >= 0 && resumeIdx + 1 < args.length && /^[A-Za-z0-9-]+$/.test(args[resumeIdx + 1])) resumeId = args[resumeIdx + 1];
  const matched = [];
  let scanned = 0;
  for (const dir of dateDirs) {
    const files = safeReaddir(dir).filter((e) => e.isFile() && /^rollout-.*\.jsonl$/i.test(e.name)).map((e) => join(dir, e.name));
    for (const p of newestByMtime(files.map((f) => ({ path: f, mtimeMs: safeStat(f)?.mtimeMs ?? 0 })))) {
      const f = { path: p.path, mtimeMs: p.mtimeMs, birthtimeMs: safeStat(p.path)?.birthtimeMs || 0 };
      if (resumeId && basename(f.path).toLowerCase().endsWith(`-${resumeId.toLowerCase()}.jsonl`)) return f.path;
      scanned++;
      if (scanned > 1500) break;
      const objs = firstJsonObjs(f.path, 6);
      const meta = objs.find((o) => o.type === "session_meta") ?? objs.find((o) => o.payload && typeof o.payload === "object");
      const cw = meta?.payload?.cwd ?? meta?.cwd;
      if (typeof cw === "string" && cw && normCwd && (normPath(cw) === normCwd || normPath(cw).toLowerCase() === normCwd.toLowerCase())) {
        matched.push(f);
      }
    }
    if (scanned > 1500) break;
  }
  return pickNewest(matched, Number(info?.created_ms ?? 0));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function agyLogPath(home, id) {
  return join(home, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
}

function isPersonAgyTranscript(path) {
  const lines = readHeadLines(path, 2048);
  if (!lines.length) return false;
  for (const l of lines.slice(0, 5)) {
    try {
      const o = JSON.parse(l);
      if (typeof o.source === "string") return o.source === "USER_EXPLICIT";
      if (typeof o.step_index === "number" && o.type === "USER_INPUT") return o.source === "USER_EXPLICIT" || o.source == null;
    } catch {}
  }
  return /"source"\s*:\s*"USER_EXPLICIT"/.test(lines[0] || "");
}

export function discoverAgy(info, env, home) {
  const agyBase = join(home, ".gemini", "antigravity-cli");
  const brain = join(agyBase, "brain");
  const presence = join(agyBase, "presence");
  const args = argvStrings(info);
  // 1. Explicit --conversation on this terminal's own argv unambiguously identifies it and prevents
  // cross-terminal hijacking when multiple AGY terminals run concurrently on Windows.
  const conv = argvOption(args, "--conversation");
  if (conv && UUID_RE.test(conv)) {
    const p = agyLogPath(home, conv.toLowerCase());
    if (existsSync(p) && safeStat(p)?.isFile()) return p;
  }
  // 2. Live presence locks (held open by an active AGY process): on Windows, AGY leaves 0-byte .lock
  // files behind after exit, so ignore unlocked stale .lock files and only accept actively locked ones.
  const locks = [];
  for (const ent of safeReaddir(presence)) {
    if (!ent.isFile()) continue;
    const m = /^(.+)\.lock$/i.exec(ent.name);
    if (!m || !UUID_RE.test(m[1])) continue;
    const lockPath = join(presence, ent.name);
    if (process.platform === "win32" && !isWinFileLocked(lockPath)) continue;
    const st = safeStat(lockPath);
    const id = m[1].toLowerCase();
    const log = agyLogPath(home, id);
    const lst = safeStat(log);
    if (st && lst && lst.isFile()) locks.push({ mtimeMs: Math.max(st.mtimeMs, lst.mtimeMs), log });
  }
  if (locks.length) {
    locks.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return locks[0].log;
  }
  // 3. Else: newest USER_EXPLICIT (person's) transcript whose mtime is >= created_ms - 5000.
  const threshold = Number(info?.created_ms ?? 0) - 5000;
  const cands = [];
  for (const ent of safeReaddir(brain)) {
    if (!ent.isDirectory() || !UUID_RE.test(ent.name)) continue;
    const log = agyLogPath(home, ent.name);
    const st = safeStat(log);
    if (!st || !st.isFile()) continue;
    if (st.mtimeMs < threshold) continue;
    cands.push({ log, mtimeMs: st.mtimeMs });
  }
  cands.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const c of cands) if (isPersonAgyTranscript(c.log)) return c.log;
  return null;
}

export function discoverLog(kind, info, env, home, cwd) {
  try {
    if (kind === "claude") return discoverClaude(info, env, home, cwd);
    if (kind === "pi") return discoverPi(info, env, home, cwd);
    if (kind === "codex") return discoverCodex(info, env, home, cwd);
    if (kind === "agy") return discoverAgy(info, env, home);
  } catch {}
  return null;
}

function samePidSet(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  const x = [...new Set(a.filter(Number.isInteger))].sort((m, n) => m - n);
  const y = [...new Set(b.filter(Number.isInteger))].sort((m, n) => m - n);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// Finds the terminal's agent kind and log. `recheck`: ignore a cached path (send / anything that must see a new log).
export async function locate(terminal, { cache: cachePath = null, env = process.env, home = null, recheck = false } = {}) {
  const info = hcGet(terminal, env);
  const kind = detectAgentKind(info);
  if (!kind) throw new MfError("not-agent", `terminal ${terminal} runs no agent`);
  const fg = info.foreground && typeof info.foreground === "object" ? info.foreground : {};
  const cwd = String(info.cwd ?? fg.cwd ?? "");
  const pid = Number.isInteger(fg.pid) ? fg.pid : info.pid;
  const pids = [...new Set([fg.pid, info.pid].filter(Number.isInteger))];
  const processId = `${pid ?? 0}@${info.created_ms ?? ""}`;
  const cache = readCache(cachePath);
  const prev = cache.entries[terminal] ?? null;
  const nowS = Date.now() / 1000;
  const envHome = homeDir(env);
  const cachedEntry = !recheck && prev && prev.kind === kind && prev.process === processId && samePidSet(prev.pids, pids)
    && typeof prev.checked === "number" && nowS - prev.checked < RECHECK_S
    ? prev : null;
  if (cachedEntry) {
    if (cachedEntry.path == null) {
      if (kind === "agy") return { info, kind, cwd, pids, process: processId, path: null, was: prev, cache, fresh: true };
    } else if (existsSync(cachedEntry.path)) {
      return { info, kind, cwd, pids, process: processId, path: cachedEntry.path, was: prev, cache, fresh: true };
    }
  }
  const path = discoverLog(kind, info, env, envHome, cwd);
  const entry = { kind, cwd, pids, process: processId, path, checked: nowS };
  const hadPrev = prev && (prev.kind !== kind || prev.process !== processId || prev.path !== path);
  if (!cachedEntry || hadPrev) {
    await saveEntry(cachePath, cache, terminal, entry);
  }
  return { info, kind, cwd, pids, process: processId, path, was: prev, cache, fresh: false };
}

// For send: always re-look the log up and write the cache so the next feed reads a new conversation.
export async function locateForSend(terminal, { cache: cachePath = null, env = process.env, home = null } = {}) {
  return locate(terminal, { cache: cachePath, env, home, recheck: true });
}
