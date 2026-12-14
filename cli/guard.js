import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync, renameSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

export const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit|Bash";
export const BRIEF_MATCHER = "compact|clear";
// The PreToolUse hook of the other leads' CLIs: the file's top-level key it lives under and the tools it matches.
// AGY groups hooks by name, so the key is the owner mark; Codex has Claude's shape, where the command is the mark.
export const AGENT_HOOKS = {
  agy: { key: "loomr-guard", matcher: "edit_file|write_file|run_command" },
  codex: { key: "hooks", matcher: "apply_patch|Bash" },
};
export const STOP_WINDOW_MS = 600_000;
export const STOP_REASON = "You asked the human in chat, but nothing is in the Inbox. Make reversible decisions yourself and keep going. If the human must decide, run loomr reply <T> --kind blocked --blocked-kind awaiting_approval --option <A> --option <B> --recommend <A> \"<context>\" first, then stop.";
const CODE = new Set("js mjs cjs jsx ts mts cts tsx py rb go rs java kt kts swift c h cc cpp hpp m mm cs php sh bash zsh fish sql vue svelte css scss sass less html lua dart scala ex exs zig ipynb json jsonc yaml yml toml".split(" "));
// Chinese asking phrases first (\u-escaped: waiting for you, please decide, you decide, pick A or B, reply with, confirm, shall I), then English ones.
const ASKS = /\u7b49\u4f60[:\uff1a]|\u7b49\u4f60(\u6765)?(\u62cd\u677f|\u5b9a|\u51b3\u5b9a|\u786e\u8ba4|\u9009|\u56de\u590d)|\u8bf7(\u4f60)?\u62cd\u677f|\u4f60(\u6765)?\u5b9a[\u5427\u3002\uff1f?\uff01!]|\u7531\u4f60(\u6765)?\u5b9a|\u9009\s*\S{1,20}?\s*\u8fd8\u662f|[AB12\u4e00\u4e8c]\s*\u8fd8\u662f\s*[AB12\u4e00\u4e8c]|\u4f60\u56de[\u300c"\u201c]|\u786e\u8ba4\u4e00\u4e0b|\u8981\u4e0d\u8981|\u662f\u5426\u9700\u8981\u4f60|\bwaiting (for|on) your\b|\byour call\b|\bshould I\b|\bdo you want me to\b|\bwhich (one|option) (do|would|should) you\b|\blet me know (which|whether|if)\b/i;

export const markerOf = (feedFile, session) => dirname(feedFile) + "/orchestrators/" + session;
const validSession = (s) => typeof s === "string" && /^[\w:-]{1,128}$/.test(s);
const bare = (t) => String(t ?? "").replace(/^hc:/, "");
// `loomr lead` becomes its agent, so nobody is left to remove its marker: the marker carries that process's `pid` and ends with it.
const ended = (m) => { if (!(Number.isInteger(m.pid) && m.pid > 0)) return false; try { process.kill(m.pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };
// A marker's fields; one that exists but does not parse is {} (it still arms the guard), a missing or an ended one is null.
function readMarker(path, { sweep = false } = {}) {
  let text, m;
  try { text = readFileSync(path, "utf8"); } catch { return null; }
  try { m = JSON.parse(text); } catch { return {}; }
  if (!m || typeof m !== "object" || Array.isArray(m)) return {};
  if (!ended(m)) return m;
  if (sweep) rmSync(path, { force: true });
  return null;
}
const writeMarker = (path, m) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(m) + "\n"); };
// Every marker in force; the files of ended ones go, as Herdr reads the folder itself and knows no pid.
function markers(feedFile) {
  const dir = dirname(markerOf(feedFile, "x"));
  return (existsSync(dir) ? readdirSync(dir) : []).map((key) => ({ key, path: dir + "/" + key, m: readMarker(dir + "/" + key, { sweep: true }) })).filter((x) => x.m);
}
// A marker file arms the guard, whatever it holds, except a name-only one: {guard: false, name}, the custom name of a
// lead nobody guards. It carries no `terminal` (its file name is the terminal), so no marker reader counts it as guarded.
export const isOrchestrator = (feedFile, session) => { const m = validSession(session) ? readMarker(markerOf(feedFile, session)) : null; return Boolean(m) && m.guard !== false; };
// Every readable marker that names its terminal; one without (claude outside a terminal) has no liveness to ask about.
export const terminalMarkers = (feedFile) => markers(feedFile).map((x) => x.m).filter((m) => typeof m.terminal === "string" && m.terminal);

// A custom name as it is stored: one line, trimmed, "" for none. Throws on anything but a string of at most NAME_MAX characters.
export const NAME_MAX = 32;
export function cleanName(value) {
  if (typeof value !== "string") throw new Error("name must be a string");
  const name = value.replace(/[\s\p{Cc}]+/gu, " ").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  if ([...name].length > NAME_MAX) throw new Error("name must be at most " + NAME_MAX + " characters");
  return /[^\s\p{C}]/u.test(name) ? name : "";
}
// Map(terminal → custom name), from the markers: there is no other store.
export const customNames = (feedFile) => new Map(markers(feedFile).filter((x) => typeof x.m.name === "string" && x.m.name).map((x) => [bare(x.m.terminal || x.key), x.m.name]));
// Names a terminal's lead on every marker it has, or on a name-only one when it has none; "" clears it again.
// False when the terminal has no marker and cannot key one.
export function nameTerminal(feedFile, terminal, name) {
  const id = bare(terminal), mine = markers(feedFile).filter((x) => bare(x.m.terminal || x.key) === id);
  for (const { path, m } of mine) {
    const { name: old, ...rest } = m;
    if (!name && m.guard === false) rmSync(path, { force: true });
    else if ((old ?? "") !== name) writeMarker(path, name ? { ...rest, name } : rest);
  }
  if (mine.length || !name) return true;
  if (!validSession(id)) return false;
  writeMarker(markerOf(feedFile, id), { guard: false, name });
  return true;
}
export const guardedTerminals = (feedFile) => new Set(terminalMarkers(feedFile).map((m) => m.terminal));
export const asksHuman = (text) => typeof text === "string" && ASKS.test(text);

export function isRepoCode(path, home) {
  if (!CODE.has(extname(path).slice(1).toLowerCase())) return false;
  for (let dir = dirname(path); dir !== "/"; dir = dirname(dir)) {
    if (dir === home || dir === home + "/.claude") return false;
    if (existsSync(dir + "/.git")) return true;
  }
  return false;
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;

export function bashTargets(command) {
  const s = command
    .replace(HEREDOC, "")
    .replace(/(["'])(.*?)\1/g, (_, q, body) => (/[\s<>|;&]/.test(body) ? q + q : body));
  const out = [...s.matchAll(/(?:^|[^<>])(?:&|\d)?>>?\|?\s*([^\s;|&<>()]+)/g)].map((m) => m[1]);
  for (const seg of s.split(/[;|&\n]+/)) {
    const words = seg.trim().split(/\s+/);
    const at = words.findIndex((w) => !/^(sudo|env|command|\w+=\S*)$/.test(w));
    const cmd = words[at] ?? "", args = words.slice(at + 1);
    if (cmd === "tee" || (/^(sed|gsed|perl|ruby)$/.test(cmd) && args.some((a) => /^-[a-zA-Z]*i/.test(a)))) out.push(...args.filter((a) => !a.startsWith("-")));
  }
  return out;
}

// Agent-to-agent envelope: Lead mode folds a message that starts with <hc> / <hc ...> / <loomr> into its quiet chip.
export const ENVELOPE = /^\s*<(hc|loomr)(\s|>)/i;
export const ENVELOPE_REASON = 'blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."';

// The simple commands in a Bash command line as arrays of words, quotes removed. Heredoc bodies and # comments are
// dropped, redirections and their targets skipped, and ; | & ( ) newline split commands, so quoted prose
// (git commit -m "hc send t1 x") stays one word. A word that starts with a $ or ` expansion is null: not inspectable.
export function shellCommands(command) {
  const s = command.replace(HEREDOC, "").replace(/\\\n/g, " "), cmds = [];
  let words = [], w = null, dyn = false, skip = false;
  const add = (t, expands = false) => { if ((w ?? "") === "" && expands) dyn = true; w = (w ?? "") + t; };
  const end = () => { if (w !== null && !skip) words.push(dyn ? null : w); if (w !== null) skip = false; w = null; dyn = false; };
  const split = () => { end(); skip = false; if (words.length) cmds.push(words); words = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") { const j = s.indexOf("'", i + 1), k = j < 0 ? s.length : j; add(s.slice(i + 1, k)); i = k; }
    else if (c === '"') {
      if (w === null) w = "";
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === "\\" && j + 1 < s.length && '"\\$`'.includes(s[j + 1])) add(s[++j]);
        else add(s[j], s[j] === "$" || s[j] === "`");
      }
      i = j;
    }
    else if (c === "\\") { add(s[i + 1] ?? ""); i++; }
    else if (c === "#" && w === null) { const j = s.indexOf("\n", i); i = (j < 0 ? s.length : j) - 1; }
    else if (c === "\n") split();
    else if (/\s/.test(c)) end();
    else if (c === "<" || c === ">" || (c === "&" && s[i + 1] === ">")) {
      if (w !== null && /^\d+$/.test(w) && !dyn) { w = null; } else end();
      while (/[<>&|]/.test(s[i + 1] ?? "")) i++;
      skip = true;
    }
    else if (";|&()".includes(c)) split();
    else add(c, c === "$" || c === "`");
  }
  split();
  return cmds;
}

// True when the command line runs `hc send <t> <text>` whose text is inline, inspectable and not in an envelope.
// Passes --help/-h, --from, a text on stdin (none or -), and a text that starts with an expansion.
export function bareHcSend(command) {
  for (const words of shellCommands(command)) {
    const at = words.findIndex((x) => x === null || !/^(sudo|env|command|exec|nohup|time|\w+=.*)$/.test(x));
    if (at < 0 || words[at] === null || !/(^|\/)hc$/.test(words[at])) continue;
    const args = words.slice(at + 1), sub = args.findIndex((x) => x === null || !x.startsWith("-"));
    if (sub < 0 || args[sub] !== "send") continue;
    const pos = [];
    let help = false, from = false;
    for (let i = sub + 1, rest = false; i < args.length; i++) {
      const a = args[i];
      if (rest || a === null || a === "-" || !a.startsWith("-")) { pos.push(a); continue; }
      if (a === "--") rest = true;
      else if (a === "--help" || a === "-h") help = true;
      else if (a === "--from" || a.startsWith("--from=")) from = true;
      else if (a === "--if" || a === "--timeout") i++;
    }
    if (help || from || pos.length < 2 || pos[1] === null || pos[1] === "-") continue;
    if (!ENVELOPE.test(pos.slice(1).join(" "))) return true;
  }
  return false;
}

// The files an apply_patch envelope touches; its content lines start with "+", "-" or " ", so they never match.
const patchTargets = (patch) => [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm)].map((m) => m[1]);
const shellTargets = (command) => [...bashTargets(command), ...(command.includes("*** Begin Patch") && shellCommands(command).some((w) => w[0] === "apply_patch") ? patchTargets(command) : [])];

// Claude's tools, then AGY's (edit_file, write_file, run_command) and Codex's (apply_patch; its shell is also Bash).
function targets(tool, ti) {
  const str = (x) => (typeof x === "string" && x ? [x] : []);
  switch (tool) {
    case "Edit": case "Write": case "MultiEdit": return str(ti.file_path);
    case "NotebookEdit": return str(ti.notebook_path);
    case "edit_file": case "write_file": return str(ti.Path);
    case "apply_patch": return str(ti.command).flatMap(patchTargets);
    case "Bash": return str(ti.command).flatMap(shellTargets);
    case "run_command": return str(ti.CommandLine).flatMap(shellTargets);
    default: return [];
  }
}

export function verdict(input, home) {
  const tool = input.tool_name, cwd = input.cwd || "/";
  const abs = (p) => resolve(cwd, p.startsWith("~/") ? home + p.slice(1) : p);
  const hits = targets(tool, input.tool_input ?? {});
  const path = hits.map(abs).find((p) => isRepoCode(p, home));
  return path ? "A lead session does not edit repo code (" + tool + " → " + path + "). Dispatch a worker: loomr post --repo <r> --title <t> --launch --model <m> --repo-dir <dir> --body -. To edit it yourself, run loomr guard off first." : null;
}

function armed(text, feedFile, env) {
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  if (!input || input.agent_id) return null;
  return (isOrchestrator(feedFile, input.session_id) || isOrchestrator(feedFile, env.HC_TERMINAL_ID) || isOrchestrator(feedFile, env.REX_BLOCK)) ? input : null;
}

// Inside an hc terminal (workers and leads alike, armed or not) a bare agent-to-agent `hc send` is refused first.
export function envelopeVerdict(text, env = {}) {
  if (!env.HC_TERMINAL_ID || !/\bhc\b[\s\S]*\bsend\b/.test(text)) return null;
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  const cmd = input?.tool_name === "Bash" ? input.tool_input?.command : null;
  return typeof cmd === "string" && bareHcSend(cmd) ? ENVELOPE_REASON : null;
}

export const hook = (text, feedFile, home, env = {}) => { const e = envelopeVerdict(text, env); if (e) return e; const i = armed(text, feedFile, env); return i && verdict(i, home); };

// Codex serves most sessions from one background `codex app-server`, whose env is that of the terminal it was first
// started in: a hook running under it says nothing about the session's own terminal. The nearest codex above us tells.
export function inCodexServer(pid = process.ppid) {
  for (let i = 0; i < 16 && pid > 1; i++) {
    const row = Bun.spawnSync(["ps", "-ww", "-o", "ppid=,command=", "-p", String(pid)]).stdout.toString().match(/^\s*(\d+)\s+(.*)/);
    if (!row) return true;   // unknown: an ordinary session is never refused on a guess
    const codex = row[2].match(/^(?:.*?\/)?codex(?: (\S+)|$)/);
    if (codex) return codex[1] === "app-server";
    pid = Number(row[1]);
  }
  return false;
}

// `loomr guard` as any CLI's PreToolUse hook: null lets the call through, else {reason, agy}. AGY names the call in
// `toolCall` and is refused by JSON on stdout (it ignores a non-zero exit); Claude and Codex by exit 2. For AGY and Codex
// only an armed lead is ever refused, its subagents included: the envelope gate stays with Claude.
export function preToolUse(text, feedFile, home, env = {}, agent = null, shared = inCodexServer) {
  let input = null;
  try { input = JSON.parse(text); } catch {}
  const call = input?.toolCall, agy = Boolean(call) || agent === "agy";
  if (!agy && agent !== "codex") { const reason = hook(text, feedFile, home, env); return reason && { reason, agy }; }
  if (!input) return null;
  const on = (...keys) => keys.some((k) => isOrchestrator(feedFile, k));
  if (!on(input.session_id, input.conversationId, input.rootConversationId) && !(on(env.HC_TERMINAL_ID, env.REX_BLOCK) && (agy || !shared()))) return null;
  const reason = verdict(agy ? { tool_name: call?.name, tool_input: call?.args, cwd: input.cwd } : input, home);
  return reason && { reason, agy };
}

export async function stopHook(text, feedFile, env, now, load) {
  const input = armed(text, feedFile, env);
  if (!input || input.stop_hook_active || !asksHuman(input.last_assistant_message)) return null;
  const { events, threads } = await load();
  const fresh = new Set(events.filter((e) => e.kind === "blocked" && now - Date.parse(e.ts) <= STOP_WINDOW_MS).map((e) => e.thread));
  return threads.some((t) => fresh.has(t.thread) && t.blocked_kind && !t.retired) ? null : STOP_REASON;
}

function inherit(text, feedFile, env) {
  const terminal = env.FEED_TERMINAL || env.HC_TERMINAL_ID || env.REX_BLOCK;
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  if (!terminal || input?.source !== "clear" || input.agent_id || !validSession(input.session_id)) return null;
  const dir = dirname(markerOf(feedFile, input.session_id));
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    try {
      if (name === terminal || JSON.parse(readFileSync(dir + "/" + name, "utf8"))?.terminal !== terminal) continue;
      renameSync(dir + "/" + name, markerOf(feedFile, input.session_id));
      return input;
    } catch {}
  }
  return null;
}

export async function briefHook(text, feedFile, env, build) {
  const input = armed(text, feedFile, env) ?? inherit(text, feedFile, env);
  if (!input) return null;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "loomr L0 brief (reloaded after compact/clear; drill down: L1 show --since, L2 body)\n" + (await build(input.cwd)) } });
}

export function setRole(feedFile, session, on, meta = {}) {
  if (!validSession(session)) return false;
  const path = markerOf(feedFile, session), old = readMarker(path);
  if (!on) {
    // `guard off` disarms; the name stays with the terminal. A name-only marker has no guard to drop.
    if (old?.guard === false) return true;
    rmSync(path, { force: true });
    if (old?.name && old.terminal) nameTerminal(feedFile, old.terminal, old.name);
    return true;
  }
  const name = meta.name || old?.name, pid = meta.pid ?? old?.pid;
  writeMarker(path, { ...meta, ...(pid ? { pid } : {}), ...(name ? { name } : {}) });
  if (meta.name && meta.terminal) nameTerminal(feedFile, meta.terminal, meta.name);
  return true;
}

// A hooks file as {text, json}; a missing one is {text: null, json: {}}. Anything but a JSON object throws.
function readHooks(path) {
  let text = null;
  try { text = readFileSync(path, "utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; }
  const json = text === null ? {} : JSON.parse(text);
  if (!isObject(json)) throw new Error("not a JSON object");
  return { text, json };
}
const isObject = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
// Writes through a symlink, keeps the file's mode and its missing final newline; false when nothing would change.
function writeHooks(path, { text, json }) {
  const next = JSON.stringify(json, null, 2) + (text === null || text.endsWith("\n") ? "\n" : "");
  if (next === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  const real = text === null ? path : realpathSync(path), tmp = real + ".loomr.tmp";
  writeFileSync(tmp, next, text === null ? {} : { mode: statSync(real).mode & 0o777 });
  renameSync(tmp, real);
  return true;
}

// The exact inverse of install and installAgent: drops only the hooks whose command ends in "loomr guard", "loomr guard
// stop", "loomr guard brief" or "loomr guard --agent agy|codex", then the entries and events that held nothing else (and
// `key` itself if it ends up empty). Every other hook, matcher, key and order is kept. No file, or no loomr hook: nothing
// written. Bad JSON throws, untouched. `drop` removes a file left with nothing in it.
const OURS = /\bloomr guard( stop| brief| --agent (agy|codex))?$/;
const isOurs = (h) => OURS.test(String(h?.command ?? "").trim());
export function uninstall(settingsPath, { dryRun = false, key = "hooks", drop = false } = {}) {
  const doc = readHooks(settingsPath), hooks = doc.json[key], removed = [];
  if (!isObject(hooks)) return [];
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue;
    const kept = [];
    let changed = false;
    for (const e of list) {
      const hs = Array.isArray(e?.hooks) ? e.hooks : null, mine = hs?.filter(isOurs) ?? [];
      if (!mine.length) { kept.push(e); continue; }
      changed = true;
      removed.push(...mine.map((h) => event + ": " + h.command));
      const rest = hs.filter((h) => !mine.includes(h));
      if (rest.length) kept.push({ ...e, hooks: rest });
    }
    if (!changed) continue;
    if (kept.length) hooks[event] = kept; else delete hooks[event];
  }
  if (!removed.length || dryRun) return removed;
  // Under loomr's own name a lone `enabled` flag is no hook either.
  if (key === "hooks" ? !Object.keys(hooks).length : !Object.values(hooks).some(Array.isArray)) delete doc.json[key];
  if (drop && !Object.keys(doc.json).length) rmSync(settingsPath, { force: true });
  else writeHooks(settingsPath, doc);
  return removed;
}

export function install(settingsPath, bin) {
  const doc = readHooks(settingsPath), settings = doc.json;
  settings.hooks ??= {};
  for (const [event, sub, extra, timeout] of [["PreToolUse", "guard", { matcher: HOOK_MATCHER }, 5], ["Stop", "guard stop", {}, 5], ["SessionStart", "guard brief", { matcher: BRIEF_MATCHER }, 10]]) {
    const ours = new RegExp("\\bloomr " + sub + "$");
    const kept = (settings.hooks[event] ?? []).map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h) => !ours.test(h.command ?? "")) })).filter((e) => e.hooks.length);
    kept.push({ ...extra, hooks: [{ type: "command", command: bin + " " + sub, timeout }] });
    settings.hooks[event] = kept;
  }
  return writeHooks(settingsPath, doc);
}

// The AGY or Codex PreToolUse hook. An older loomr entry is rewritten where it stands and a new one goes last: Codex
// keeps its trust in a hook by position, so moving an entry would switch off the user's own hooks.
export function installAgent(path, bin, agent) {
  const doc = readHooks(path), { key, matcher } = AGENT_HOOKS[agent];
  const hooks = (doc.json[key] ??= {}), list = isObject(hooks) ? (hooks.PreToolUse ??= []) : null;
  if (!Array.isArray(list)) throw new Error("unexpected " + key);
  const handler = { type: "command", command: `${bin} guard --agent ${agent}`, timeout: 5 };
  const mine = list.find((e) => Array.isArray(e?.hooks) && e.hooks.some(isOurs));
  if (!mine) list.push({ matcher, hooks: [handler] });
  else {
    if (mine.hooks.every(isOurs)) mine.matcher = matcher;
    mine.hooks = mine.hooks.map((h) => (isOurs(h) ? handler : h));
  }
  return writeHooks(path, doc);
}

// Where each CLI on this machine reads its user hooks; a CLI that has never run here has no entry.
export function agentHookFiles(home, env = {}) {
  const codex = env.CODEX_HOME || home + "/.codex", gemini = home + "/.gemini";
  return [
    ...([gemini + "/config", gemini + "/antigravity-cli"].some((d) => existsSync(d)) ? [{ agent: "agy", path: gemini + "/config/hooks.json" }] : []),
    ...(existsSync(codex) ? [{ agent: "codex", path: codex + "/hooks.json" }] : []),
  ];
}
