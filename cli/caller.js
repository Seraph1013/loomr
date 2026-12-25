import { hcTerminals } from "./terminals.js";
import { bare, terminalMarkers } from "./registry.js";
import { isConsoleApp, processInfo, processTable } from "./win32.js";
import { selfTrust, trustOf } from "./winbox.js";
import { DEFAULT_FILE } from "./ledger.js";
import { spawnExec } from "./runtime.js";
import { NOT_YOURS, NOT_YOUR_APPROVAL } from "../core/zh.js";

const LOOMR = /^(?:loomr|loom|feed)\.exe$/i, SOURCE = /[\\/]cli[\\/](?:main|feed)\.js"?\s+(?:lead|orch|confine)\b/, SEAT = /^(?:"[^"]*"|\S+)\s+(?:lead|orch|confine|unconfined)\b/, HOPS = 64;
const PASSING = /^(?:pwsh|powershell|cmd|bash|sh|dash|zsh|env|node|bun|deno|python[\d.]*|pythonw|py|perl|ruby|git|wscript|cscript|mshta|rundll32|loomr|loom|feed|claude|codex|agy|droid|pi)\.exe$/i;

export function ancestry(pid = process.pid, table = processTable()) {
  const out = [];
  for (let at = pid, young = null; out.length < HOPS; ) {
    const p = table.get(at);
    if (!p || (young !== null && p.start > young)) break;
    out.push({ pid: at, name: p.name });
    young = p.start; at = p.parent;
  }
  return out;
}

const seatIn = (line, said) => line.find((p, i) => { if (!i || !PASSING.test(p.name)) return false; const text = said(p.pid).trim(); return LOOMR.test(p.name) ? SEAT.test(text) : SOURCE.test(text); });

export async function agentCaller({ env = process.env, file = env.FEED_FILE || DEFAULT_FILE, exec, line = ancestry(), unsure = true, said = (pid) => processInfo(pid)?.command ?? "", trust = selfTrust } = {}) {
  if (process.platform !== "win32") return null;
  const own = trust();
  if (!own.ok) return own.why;
  const seat = seatIn(line, said);
  if (seat) return "it runs inside the agent session of process " + seat.pid;
  const top = line.at(-1);
  if (unsure && (!top || PASSING.test(top.name))) return "the process that started it is gone, so nobody can say who asked";
  const id = bare(env.HC_TERMINAL_ID || env.FEED_TERMINAL || "");
  if (!id) return null;
  const marked = new Set(terminalMarkers(file).filter((m) => m.guard !== false).map((m) => bare(m.terminal)));
  const list = marked.size ? await hcTerminals(exec).catch(() => []) : [], byId = new Map(list.map((t) => [bare(t.address), t]));
  for (let at = byId.get(id), n = 0; at && n < HOPS; at = byId.get(bare(at.parent ?? "")), n++) if (n > 0 && marked.has(bare(at.address))) return "Lead " + bare(at.address) + " opened its terminal";
  return null;
}

const AGENT = /^(?:claude|codex|agy|droid|pi|gemini)\.exe$/i, RUNNER = /^(?:node|bun|deno)\.exe$/i, HOST = /^hc\.exe$/i;
const AGENT_JS = /[\\/](?:pi-coding-agent|claude-code|gemini-cli|codex)[\\/][^"]*\.[cm]?js\b/i;
export async function notPerson({ pid = process.pid, env = process.env, file = env.FEED_FILE || DEFAULT_FILE, exec, line = ancestry(pid), said = (id) => processInfo(id)?.command ?? "", trust = () => (pid === process.pid ? selfTrust() : trustOf(pid)), console: inConsole = isConsoleApp } = {}) {
  if (process.platform !== "win32") return null;
  const own = trust();
  if (!own.ok) return own.why;
  const agent = seatIn(line, said) ?? line.find((p) => (AGENT.test(p.name) ? inConsole(p.pid) : RUNNER.test(p.name) && AGENT_JS.test(said(p.pid))));
  if (agent) return "it comes from the agent session of process " + agent.pid;
  const top = line.at(-1);
  if (!top || PASSING.test(top.name) || (!HOST.test(top.name) && inConsole(top.pid))) return "the process that started it is gone, so nobody can say who asked";
  const marked = new Set(terminalMarkers(file).filter((m) => m.guard !== false).map((m) => bare(m.terminal)));
  if (!marked.size || !line.some((p) => HOST.test(p.name))) return null;
  const list = await hcTerminals(exec).catch(() => []), byId = new Map(list.map((t) => [bare(t.address), t])), pids = new Set(line.map((p) => p.pid));
  if (!list.length) return "hc does not say whose terminal it runs in";
  for (const t of list) {
    let lead = null;
    for (let at = byId.get(bare(t.parent ?? "")), n = 0; at && !lead && n < HOPS; at = byId.get(bare(at.parent ?? "")), n++) if (marked.has(bare(at.address))) lead = bare(at.address);
    if (!lead) continue;
    const root = t.pid ?? (await (exec ?? spawnExec)(["hc", "get", bare(t.address), "--json"]).then((r) => JSON.parse(r.stdout).pid, () => null).catch(() => null));
    if (pids.has(root)) return "Lead " + lead + " opened its terminal";
  }
  return null;
}

export const typedByPerson = async (o = {}) => process.platform === "win32" && (await notPerson(o).catch(() => "unknown")) === null;

export const notYourApproval = (why) => NOT_YOUR_APPROVAL + "\n(refused: only a person approves, and " + why + ")";
export const notYours = (why, line) => NOT_YOURS(line) + "\n(refused: only a person turns write protection off, and " + why + ")";
