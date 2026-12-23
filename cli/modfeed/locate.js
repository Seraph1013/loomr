import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { atomicReplace, homeDir, isShellAgent, withFileLock } from "./win.js";
import { hcGet, hcReadScreen } from "./hc.js";
import { MfError } from "./error.js";
import { isDroidArgv, mapDroidName } from "./droid.js";
import { bindSession, stateDirs } from "./bind.js";

export const SIDECAR_NAME = "0.16.0-loomr-win";
export const REMOTE_OFF = "Flockbook does not run its helper on other machines. To change it: Flockbook settings, Helper on other machines: Ask.";

export function configDir(homeOpt) {
  if (homeOpt && String(homeOpt).trim()) return join(String(homeOpt), "flockbook");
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
  if (mapDroidName(base)) return "droid";
  return null;
}

export function kindFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  const tokens = argv.map(String);
  for (let i = 0; i < Math.min(tokens.length, 8); i++) {
    const t = tokens[i].trim();
    if (!t) continue;
    if (i < 2 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) continue;
    if (t.startsWith("-")) continue;
    const low = t.toLowerCase().replace(/\\/g, "/");
    if (low.includes("/@anthropic-ai/claude-code") || low.includes("/claude-code/") || low.includes("/claude/cli.")) return "claude";
    if (low.includes("/@openai/codex") || low.includes("/codex-cli/") || low.includes("/@openai/codex-cli")) return "codex";
    if (low.includes("/@mariozechner/pi-coding-agent") || low.includes("/pi-coding-agent/") || low.includes("/@mariozechner/pi/")) return "pi";
    if (low.includes("/antigravity-cli/") || low.includes("/antigravity/")) return "agy";
    if (isDroidArgv(low)) return "droid";
    const base = low.split("/").pop();
    const m = mapAgentName(base);
    if (m) return m;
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
  if (info?.status && typeof info.status === "object") {
    const k = mapAgentName(info.status.app);
    if (k) return k;
  }
  if (info?.labels && typeof info.labels === "object") {
    const k = mapAgentName(info.labels.agent);
    if (k) return k;
  }
  for (const inner of innerArgvs(info)) {
    const k = kindFromArgv(inner);
    if (k) return k;
  }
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

async function saveEntry(cachePath, cache, terminal, entry) {
  if (!cachePath) { cache.entries[terminal] = entry; return; }
  await withFileLock(cachePath, async () => {
    const fresh = readCache(cachePath);
    fresh.entries[terminal] = entry;
    writeCache(fresh, cachePath);
    mergeCacheInto(cache, fresh);
  });
}

export async function saveFeeds(cachePath, cache, terminal, state) {
  if (!cachePath) {
    if (cache && cache.feeds) {
      if (state) cache.feeds[terminal] = state;
      else delete cache.feeds[terminal];
    }
    return cache;
  }
  await withFileLock(cachePath, async () => {
    const fresh = readCache(cachePath);
    if (state) fresh.feeds[terminal] = state;
    else delete fresh.feeds[terminal];
    writeCache(fresh, cachePath);
    mergeCacheInto(cache, fresh);
  });
  return cache;
}

function agentArgs(info) {
  const inner = innerArgvs(info);
  return (inner.length ? inner : [info?.foreground?.argv, info?.argv].filter(Array.isArray)).flat().map(String);
}

export async function locate(terminal, { cache: cachePath = null, env = process.env, stateDirs: extra = [] } = {}) {
  const info = await hcGet(terminal, env);
  const kind = detectAgentKind(info);
  if (!kind) throw new MfError("not-agent", `terminal ${terminal} runs no agent`);
  const fg = info.foreground && typeof info.foreground === "object" ? info.foreground : {};
  const cwd = String(info.cwd ?? fg.cwd ?? "");
  const pids = [...new Set([fg.pid, info.pid].filter(Number.isInteger))];
  const processId = `${pids[0] ?? 0}@${info.created_ms ?? ""}`;
  const cache = readCache(cachePath), was = cache.entries[terminal] ?? null;
  const own = was?.by && was.kind === kind && was.process === processId ? was : null;
  const facts = { droid: own?.droid, others: { ...own?.others } }, others = JSON.stringify(facts.others);
  const label = typeof info.labels?.state_dir === "string" ? [info.labels.state_dir] : [];
  const found = await bindSession({
    kind, info, argv: agentArgs(info), cwd, last: own, cache: facts,
    dirs: stateDirs(homeDir(env), env, [...extra, ...label]),
    screen: async () => (await hcReadScreen(terminal, env)).text,
  });
  const entry = { kind, cwd, pids, process: processId, path: found.path, by: found.by ?? found.state, checked: Date.now() / 1000, ...(facts.droid ? { droid: facts.droid } : {}), others: facts.others };
  const same = was && ["kind", "process", "path", "by"].every((k) => was[k] === entry[k]) && was.droid?.size === entry.droid?.size && others === JSON.stringify(facts.others);
  if (!same) await saveEntry(cachePath, cache, terminal, entry);
  return { info, kind, cwd, pids, process: processId, path: found.path, state: found.state, by: found.by ?? null, why: found.why ?? null, was, cache };
}

export async function placed(terminal, opts) {
  const found = await locate(terminal, opts);
  if (found.state === "unsure") throw new MfError("locate", unsureText(terminal, found));
  return found;
}

export const unsureText = (terminal, found) => `What you send goes to terminal ${terminal}${found.info.name ? ` (${found.info.name})` : ""}, ${found.kind}. ${found.why} Nothing is shown, so you do not read another agent's messages here.`;
