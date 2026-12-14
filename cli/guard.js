import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync, renameSync, readdirSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

export const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit|Bash";
export const BRIEF_MATCHER = "compact|clear";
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

export function verdict(input, home) {
  const tool = input.tool_name, ti = input.tool_input ?? {}, cwd = input.cwd || "/";
  const abs = (p) => resolve(cwd, p.startsWith("~/") ? home + p.slice(1) : p);
  const hits = (tool === "Edit" || tool === "Write" || tool === "MultiEdit") && ti.file_path ? [ti.file_path]
    : tool === "NotebookEdit" && ti.notebook_path ? [ti.notebook_path]
    : tool === "Bash" && typeof ti.command === "string" ? bashTargets(ti.command) : [];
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

// The exact inverse of install: drops only the hooks whose command ends in "loomr guard", "loomr guard stop" or
// "loomr guard brief", then the entries and events that held nothing else (and hooks itself if it ends up empty).
// Every other hook, matcher, key and order is kept. No file, or no loomr hook: nothing written. Bad JSON throws, untouched.
const OURS = /\bloomr guard( stop| brief)?$/;
export function uninstall(settingsPath, { dryRun = false } = {}) {
  let text;
  try { text = readFileSync(settingsPath, "utf8"); } catch (err) { if (err.code === "ENOENT") return []; throw err; }
  const settings = JSON.parse(text), hooks = settings?.hooks, removed = [];
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return [];
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue;
    const kept = [];
    let changed = false;
    for (const e of list) {
      const hs = Array.isArray(e?.hooks) ? e.hooks : null, mine = hs?.filter((h) => OURS.test(String(h?.command ?? "").trim())) ?? [];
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
  if (!Object.keys(hooks).length) delete settings.hooks;
  writeFileSync(settingsPath + ".loomr.tmp", JSON.stringify(settings, null, 2) + "\n");
  renameSync(settingsPath + ".loomr.tmp", settingsPath);
  return removed;
}

export function install(settingsPath, bin) {
  let text = "{}";
  try { text = readFileSync(settingsPath, "utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; }
  const settings = JSON.parse(text);
  settings.hooks ??= {};
  for (const [event, sub, extra, timeout] of [["PreToolUse", "guard", { matcher: HOOK_MATCHER }, 5], ["Stop", "guard stop", {}, 5], ["SessionStart", "guard brief", { matcher: BRIEF_MATCHER }, 10]]) {
    const ours = new RegExp("\\bloomr " + sub + "$");
    const kept = (settings.hooks[event] ?? []).map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h) => !ours.test(h.command ?? "")) })).filter((e) => e.hooks.length);
    kept.push({ ...extra, hooks: [{ type: "command", command: bin + " " + sub, timeout }] });
    settings.hooks[event] = kept;
  }
  const next = JSON.stringify(settings, null, 2) + "\n";
  if (next === text) return false;
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath + ".loomr.tmp", next);
  renameSync(settingsPath + ".loomr.tmp", settingsPath);
  return true;
}
