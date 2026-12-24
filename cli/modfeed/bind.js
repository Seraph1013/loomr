import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileHolders, fileLocked, processInfo, processTable } from "../win32.js";
import { normPath } from "./win.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EPOCH_MS = 11644473600000, PI_START_MS = 15000, CLOCK_MS = 1000, LOG_TAIL = 16 * 1024 * 1024, LOCK_AGAIN_MS = 60, OTHERS_MS = 10000, HEAD = 64 * 1024;

const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
const born = (path) => { try { return statSync(path).birthtimeMs; } catch { return 0; } };
const written = (path) => { try { return statSync(path).mtimeMs; } catch { return 0; } };
const json = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };
const startMs = (start) => Number(start / 10000n) - EPOCH_MS;

function readPart(path, from, length) {
  const fd = openSync(path, "r");
  try {
    const part = Buffer.alloc(length);
    return part.subarray(0, readSync(fd, part, 0, length, from));
  } finally { closeSync(fd); }
}

export function headRecords(path, count = 12) {
  const out = [];
  try {
    for (const line of readPart(path, 0, HEAD).toString("utf8").split("\n").slice(0, count)) { try { out.push(JSON.parse(line)); } catch {} }
  } catch {}
  return out.filter((o) => o && typeof o === "object");
}

export function argOf(argv, ...flags) {
  for (let i = 0; i < argv.length; i++) for (const flag of flags) {
    if (argv[i] === flag) return argv[i + 1] ?? null;
    if (flag.startsWith("--") && argv[i].startsWith(flag + "=")) return argv[i].slice(flag.length + 1);
  }
  return null;
}

export function processLevels(root, table) {
  if (!table.has(root)) return [];
  const children = new Map();
  for (const [pid, p] of table) (children.get(p.parent) ?? children.set(p.parent, []).get(p.parent)).push(pid);
  const levels = [], seen = new Set([root]);
  for (let level = [root]; level.length;) {
    levels.push(level);
    level = level.flatMap((up) => (children.get(up) ?? []).filter((pid) => !seen.has(pid) && table.get(pid).start >= table.get(up).start && seen.add(pid)));
  }
  return levels;
}

const bound = (path, by) => ({ state: "bound", path, by });
const pending = { state: "pending", path: null };
const unsure = (why) => ({ state: "unsure", path: null, why });

function nearest(levels, found, by) {
  for (const level of levels) {
    const paths = new Set(level.flatMap((pid) => found.get(pid) ?? []));
    if (paths.size === 1) return bound([...paths][0], by);
    if (paths.size > 1) return unsure("This terminal's agent has " + paths.size + " conversations open.");
  }
  return null;
}
const add = (map, key, value) => (map.get(key) ?? map.set(key, []).get(key)).push(value);

function claude({ dirs, levels, table }) {
  for (const level of levels) for (const pid of level) for (const dir of dirs.claude) {
    const own = json(join(dir, "sessions", pid + ".json"));
    if (own?.pid !== pid || !/^[\w.-]+$/.test(own.sessionId ?? "") || String(own.procStart ?? "") !== String(table.get(pid).start)) continue;
    const projects = join(dir, "projects"), file = own.sessionId + ".jsonl";
    const first = join(projects, String(own.cwd ?? "").replace(/[^A-Za-z0-9]/g, "-"), file);
    const path = isFile(first) ? first : names(projects).map((d) => join(projects, d, file)).find(isFile);
    return path ? bound(path, "claude session of process " + pid) : pending;
  }
  return null;
}

function codexRollout(home, id) {
  const base = join(home, "sessions"), made = new Date(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16)), tail = "-" + id + ".jsonl";
  const day = (n) => { const d = new Date(made.getTime() + n * 864e5); return join(base, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")); };
  for (const dir of [0, -1, 1].map(day)) {
    const name = names(dir).find((f) => f.endsWith(tail));
    if (name) return join(dir, name);
  }
  return null;
}
const codexHelper = (path) => { const source = headRecords(path, 1)[0]?.payload?.source; return Boolean(source && typeof source === "object" && source.subagent); };

function ownersOf(file, { mine, table, cache }, all) {
  const others = cache.others ??= {}, was = others[file], now = Date.now();
  if (!all && was && !mine.has(was.pid) && now - was.at < OTHERS_MS && String(table.get(was.pid)?.start) === was.start) return [];
  const pids = fileHolders(file), own = pids.filter((pid) => mine.has(pid));
  delete others[file];
  if (!own.length && pids.length === 1 && table.has(pids[0])) others[file] = { pid: pids[0], start: String(table.get(pids[0]).start), at: now };
  return own;
}

async function twice(look, last) {
  const seen = look(false), first = last?.path && seen?.path !== last.path ? look(true) : seen;
  if (!first?.path || first.path === last?.path) return first;
  await Bun.sleep(LOCK_AGAIN_MS);
  const again = look(true);
  return again?.path === first.path ? first : again?.path ? unsure("The agent is changing conversations.") : again;
}

function codex({ dirs, levels, table, cache, last }) {
  const by = { mine: new Set(levels.flat()), table, cache };
  return twice((all) => {
    const own = new Map();
    for (const dir of dirs.codex) for (const name of names(join(dir, "thread-writer-locks"))) {
      const id = name.slice(0, -5), file = join(dir, "thread-writer-locks", name);
      if (!name.endsWith(".lock") || !UUID.test(id) || !fileLocked(file)) continue;
      const pids = ownersOf(file, by, all), path = pids.length ? codexRollout(dir, id) : null;
      if (path && codexHelper(path)) continue;
      for (const pid of pids) add(own, pid, { path, at: Math.max(born(file), path ? written(path) : 0) });
    }
    const level = levels.find((pids) => pids.some((pid) => own.has(pid)));
    if (!level) return null;
    const [now] = level.flatMap((pid) => own.get(pid) ?? []).sort((a, b) => b.at - a.at);
    return now.path ? bound(now.path, "codex thread lock") : pending;
  }, last);
}

const agyLog = (dir, id) => join(dir, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
const agyPerson = (path) => { const first = headRecords(path, 1)[0]; return !first || first.source === undefined || first.source === "USER_EXPLICIT"; };

async function agy({ dirs, levels, table, argv, cache, last }) {
  const by = { mine: new Set(levels.flat()), table, cache };
  let empty = false, seen = [];
  const held = await twice((all) => {
    const found = new Map();
    seen = []; empty = false;
    for (const dir of dirs.agy) for (const name of names(join(dir, "presence"))) {
      const id = name.slice(0, -5), file = join(dir, "presence", name);
      if (!name.endsWith(".lock") || !UUID.test(id) || !fileLocked(file)) continue;
      const path = agyLog(dir, id), pids = ownersOf(file, by, all);
      seen.push(id.toLowerCase());
      if (pids.length && !isFile(path)) empty = true;
      else if (pids.length && agyPerson(path)) for (const pid of pids) add(found, pid, path);
    }
    return nearest(levels, found, "agy presence lock");
  }, last);
  if (held) return held;
  if (empty) return pending;
  if (last?.by === "agy presence lock") return unsure("Agy has left the conversation it had open.");
  const named = argOf(argv, "--conversation", "--resume", "-r")?.toLowerCase();
  const path = named && UUID.test(named) && seen.includes(named) ? dirs.agy.map((dir) => agyLog(dir, named)).find(isFile) : null;
  return path ? bound(path, "agy --conversation, open in another window too") : null;
}

function droid({ dirs, levels, table, argv, cache }) {
  const found = new Map(), pids = new Map(levels.flat().map((pid) => [String(pid), pid]));
  let empty = false;
  for (const dir of dirs.droid) {
    const log = join(dir, "logs", "droid-log-single.log");
    let size = 0;
    try { size = statSync(log).size; } catch { continue; }
    const was = cache.droid?.log === log && cache.droid.size <= size ? cache.droid : null, from = Math.max(was?.size ?? 0, size - LOG_TAIL);
    const seen = was ? { ...was.seen } : {};
    const part = readPart(log, from, size - from), end = part.lastIndexOf(10) + 1;
    for (let at = part.indexOf('"process.pid":'); at >= 0 && at < end;) {
      const start = part.lastIndexOf(10, at) + 1, stop = part.indexOf(10, at);
      const pid = /^\d+/.exec(part.toString("latin1", at + 14, at + 26))?.[0];
      if (pids.has(pid)) {
        const line = part.toString("utf8", start, stop), id = /"tags":\{[^{}]*"sessionId":"([0-9a-f-]{36})"/.exec(line)?.[1], when = Date.parse(line.slice(1, 25));
        if (id && /"droidMode":"terminal-ui"/.test(line) && when >= startMs(table.get(pids.get(pid)).start) - CLOCK_MS) seen[pid] = { id, when };
      }
      at = part.indexOf('"process.pid":', stop < 0 ? end : stop);
    }
    cache.droid = { log, size: from + end, seen };
    for (const [pid, { id, when }] of Object.entries(seen)) {
      if (!pids.has(pid) || when < startMs(table.get(pids.get(pid)).start) - CLOCK_MS) continue;
      const base = join(dir, "sessions"), path = names(base).map((d) => join(base, d, id + ".jsonl")).find(isFile);
      if (path) add(found, pids.get(pid), path); else empty = true;
    }
  }
  const logged = nearest(levels, found, "droid log of its process") ?? (empty ? pending : null), named = argOf(argv, "--resume", "-r");
  if (logged || !UUID.test(named ?? "")) return logged;
  const path = dirs.droid.flatMap((dir) => names(join(dir, "sessions")).map((d) => join(dir, "sessions", d, named + ".jsonl"))).find(isFile);
  return path ? bound(path, "droid --resume") : null;
}

const piStamp = (name) => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z_(.+)\.jsonl$/.exec(name); return m ? { at: Date.parse(m[1] + "T" + m[2] + ":" + m[3] + ":" + m[4] + "." + m[5] + "Z"), id: m[6] } : null; };
const textOf = (content) => (typeof content === "string" ? content : (Array.isArray(content) ? content : []).filter((b) => b?.type === "text").map((b) => b.text).join("\n"));
const squeeze = (text) => String(text ?? "").replace(/\s+/g, "");
const isPi = (pid) => /pi-coding-agent/i.test(processInfo(pid)?.command ?? "");

function piTexts(path) {
  const size = statSync(path).size, parts = [headRecords(path, 40)], out = [];
  if (size > HEAD) for (const line of readPart(path, size - 512 * 1024 > 0 ? size - 512 * 1024 : 0, Math.min(size, 512 * 1024)).toString("utf8").split("\n")) { try { parts.push([JSON.parse(line)]); } catch {} }
  for (const o of parts.flat()) if (o?.type === "message" && o.message?.role === "user") out.push(squeeze(textOf(o.message.content).split("\n")[0]).slice(0, 60));
  return out.filter(Boolean);
}

async function pi({ dirs, levels, table, argv, cwd, last, screen }) {
  for (const level of levels) for (const pid of level) for (const dir of dirs.pi) {
    const own = json(join(dir, "loomr-sessions", pid + ".json"));
    if (own?.pid !== pid || typeof own.file !== "string" || !(own.at >= startMs(table.get(pid).start) - CLOCK_MS)) continue;
    return isFile(own.file) ? bound(own.file, "pi extension of process " + pid) : pending;
  }
  const agent = levels.flat().find(isPi);
  if (!agent) return null;
  const began = startMs(table.get(agent).start), wanted = normPath(cwd), sessions = [];
  const folders = dirs.pi.flatMap((dir) => { const own = argOf(argv, "--session-dir"); return own ? [own] : names(join(dir, "sessions")).filter((d) => normPath(cwd).replace(/[^A-Za-z0-9]/g, "-") === d.slice(2, -2).toLowerCase().replace(/[^A-Za-z0-9]/g, "-")).map((d) => join(dir, "sessions", d)); });
  for (const folder of folders) for (const name of names(folder)) { const s = piStamp(name); if (s) sessions.push({ ...s, path: join(folder, name) }); }
  const cwdOf = (path) => { const at = headRecords(path, 1)[0]?.cwd; return typeof at === "string" && normPath(at) === wanted; };
  const named = argOf(argv, "--session", "--session-id");
  const start = named ? (isFile(named) ? named : sessions.find((s) => s.id === named)?.path ?? null) : null;
  const first = last ?? (start ? bound(start, "pi --session") : null);
  const newer = sessions.filter((s) => s.at >= began && s.path !== first?.path && cwdOf(s.path));
  if (first && !newer.length) return first;
  const shown = squeeze(await screen()), onScreen = (s) => piTexts(s.path).some((text) => shown.includes(text));
  const mine = newer.filter(onScreen);
  if (first) return mine.length ? unsure("Pi may have moved to another session.") : first;
  if (argv.some((a) => ["--continue", "-c", "--resume", "-r", "--session", "--fork"].includes(a.split("=")[0]))) return unsure("Pi continued an earlier session and did not say which.");
  if (!newer.length) return pending;
  const [only] = mine, owner = (s) => [...table].filter(([pid, p]) => pid !== agent && /^(?:node|pi|bun)\.exe$/i.test(p.name) && !levels.flat().includes(pid) && s.at >= startMs(p.start) && s.at - startMs(p.start) <= PI_START_MS && isPi(pid));
  if (mine.length === 1 && only.at - began <= PI_START_MS && !owner(only).length) return bound(only.path, "pi start time and screen");
  return mine.length || newer.some((s) => s.at - began <= PI_START_MS) ? unsure("More than one Pi session here could be this terminal's.") : pending;
}

const ENGINES = { claude, codex, agy, droid, pi };

export function stateDirs(home, env, extra = []) {
  const each = (name, own) => [...new Set([...extra.map((d) => join(d, name)), ...(own ? [own] : []), join(home, name)])].filter((d) => existsSync(d));
  return { claude: each(".claude", env.CLAUDE_CONFIG_DIR), codex: each(".codex", env.CODEX_HOME), agy: each(join(".gemini", "antigravity-cli")), pi: each(join(".pi", "agent"), env.PI_CODING_AGENT_DIR), droid: each(".factory", env.FACTORY_HOME) };
}

export async function bindSession({ kind, info, argv, cwd, dirs, last = null, cache = {}, screen = async () => "", table = processTable() }) {
  const levels = processLevels(info.pid, table);
  if (!levels.length) return unsure("The terminal's process is gone.");
  const found = await ENGINES[kind]({ info, argv, cwd, dirs, levels, table, last: last?.path && isFile(last.path) ? bound(last.path, last.by) : null, cache, screen });
  return found ?? (info.turn > 0 ? unsure("Its " + basename(kind) + " has run, but nothing on this machine says which conversation is its own.") : pending);
}
