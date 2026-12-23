import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { claudeSlug } from "./confine.js";
import { parseSessionUsage, sessionUsage } from "../core/telemetry.js";
import { homeOf } from "./home.js";

const MAX_LOG_BYTES = 64 << 20, HEAD_BYTES = 256 << 10, DAY_MS = 864e5, MAX_DAYS = 31, SLACK_MS = 5000;
const jsonl = (dir) => { try { return readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n)); } catch { return []; } };
const mtimeOf = (f) => { try { return statSync(f).mtimeMs; } catch { return -1; } };
const textOf = (f) => { try { return statSync(f).size > MAX_LOG_BYTES ? "" : readFileSync(f, "utf8"); } catch { return ""; } };
const cwdsOf = (cwd) => { let real = cwd; try { real = realpathSync(cwd); } catch {} return [...new Set([cwd, real])]; };
const piSlug = (cwd) => "--" + cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--";
const pad = (n) => String(n).padStart(2, "0");
const localDay = (ms) => { const d = new Date(ms); return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("/"); };

function headOf(f) {
  let fd = null;
  try {
    fd = openSync(f, "r");
    const buf = Buffer.alloc(HEAD_BYTES), n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch { return ""; } finally { if (fd !== null) closeSync(fd); }
}
function codexCwd(f) {
  const m = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(headOf(f));
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}

const SOURCES = {
  claude: ({ env, cwds, sessionId }) => {
    const root = join(env.CLAUDE_CONFIG_DIR || join(homeOf(env) ?? "", ".claude"), "projects");
    return cwds.flatMap((c) => jsonl(join(root, claudeSlug(c)))).filter((f) => !sessionId || basename(f) === sessionId + ".jsonl");
  },
  pi: ({ env, cwds, sessionId }) => {
    const root = join(env.PI_CODING_AGENT_DIR || join(homeOf(env) ?? "", ".pi/agent"), "sessions");
    return cwds.flatMap((c) => jsonl(join(root, piSlug(c)))).filter((f) => !sessionId || basename(f).includes(sessionId));
  },
  codex: ({ env, cwds, sessionId, start, now }) => {
    const root = join(env.CODEX_HOME || join(homeOf(env) ?? "", ".codex"), "sessions"), from = Number.isFinite(start) ? Math.max(start - DAY_MS, now - MAX_DAYS * DAY_MS) : now - DAY_MS, days = new Set();
    for (let t = from; t <= now + DAY_MS; t += DAY_MS / 2) days.add(localDay(t));
    return [...days].flatMap((d) => jsonl(join(root, d))).filter((f) => (sessionId ? basename(f).includes(sessionId) : cwds.includes(codexCwd(f))));
  },
};

export function readSessionUsage({ engine, sessionId = null, cwd = null, env = process.env, startedAt = null, now = Date.now() } = {}) {
  try {
    const start = typeof startedAt === "number" ? startedAt : Date.parse(startedAt ?? ""), wall = Number.isFinite(start) ? Math.max(0, now - start) : null;
    const source = SOURCES[engine], found = [];
    try { if (source && typeof cwd === "string" && cwd) found.push(...source({ env, cwds: cwdsOf(cwd), sessionId, start, now })); } catch {}
    const fresh = [...new Set(found)].filter((f) => !Number.isFinite(start) || mtimeOf(f) >= start - SLACK_MS);
    return sessionUsage(fresh.map((f) => parseSessionUsage(engine, textOf(f))), wall);
  } catch { return null; }
}
