import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync, renameSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, resolve, join } from "node:path";
import { dlopen, FFIType, ptr as ffiPtr } from "bun:ffi";
import { IS_WIN, normPath, msysToWinPath, atomicReplace } from "./platform.js";

export const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell";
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

export const markerOf = (feedFile, session) => join(dirname(feedFile), "orchestrators", session);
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
  return (existsSync(dir) ? readdirSync(dir) : []).map((key) => { const path = join(dir, key); return { key, path, m: readMarker(path, { sweep: true }) }; }).filter((x) => x.m);
}
// `loomr guard markers`: one `<filename>\t<compact-json>\n` line per live marker after sweeping dead PIDs.
export function formatMarkers(feedFile) {
  return markers(feedFile).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((x) => x.key + "\t" + JSON.stringify(x.m) + "\n").join("");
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
  const nHome = normPath(home), nClaude = normPath(join(home, ".claude"));
  for (let dir = dirname(path); ; ) {
    const nd = normPath(dir);
    if (nd === nHome || nd === nClaude) return false;
    if (existsSync(join(dir, ".git"))) return true;
    const next = dirname(dir);
    if (next === dir) return false;
    dir = next;
  }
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

// PowerShell command fragments split on statements/pipes, respecting quotes.
function psWords(seg) {
  const out = []; let w = null;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      if (w === null) w = "";
      for (; j < seg.length && seg[j] !== c; j++) {
        if (c === '"' && seg[j] === "`" && j + 1 < seg.length) w += seg[++j];
        else w += seg[j];
      }
      i = j;
    } else if (/\s/.test(c)) {
      if (w !== null) { out.push(w); w = null; }
    } else { if (w === null) w = ""; w += c; }
  }
  if (w !== null) out.push(w);
  return out;
}

function psRedirections(s) {
  const out = [];
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === "<") continue;
    if (c !== ">") continue;
    let j = i + 1;
    if (s[j] === ">") j++;
    if (s[j] === "&") { while (j < s.length && !/[\s;|]/.test(s[j])) j++; i = j - 1; continue; }
    while (j < s.length && /\s/.test(s[j])) j++;
    if (j >= s.length) { i = j; continue; }
    let tok = "";
    if (s[j] === "'" || s[j] === '"') {
      const q = s[j++];
      while (j < s.length && s[j] !== q) tok += s[j++];
      i = j;
    } else {
      while (j < s.length && !/[\s;|&<>()]/.test(s[j])) tok += s[j++];
      i = j - 1;
    }
    if (tok) out.push(tok);
  }
  return out;
}

// PowerShell writes: Set-Content, Add-Content, Out-File, New-Item, [IO.File]::WriteAllText and >/>> redirections.
export function powershellTargets(command) { return psTargets(String(command ?? ""), 0); }
function psTargets(command, depth) {
  const src = String(command ?? "").replace(HEREDOC, ""), out = [];
  for (const m of src.matchAll(/\[(?:System\.)?IO\.File\]::(?:WriteAllText|WriteAllBytes|AppendAllText|WriteAllLines)\s*\(\s*(?:'([^']*)'|"([^"]*)"|([^,)\s]+))/gi)) {
    const p = m[1] ?? m[2] ?? m[3];
    if (p) out.push(p);
  }
  for (const seg of src.split(/[;\n|]+|\|\||&&/)) {
    const words = psWords(seg);
    const at = words.findIndex((w) => /^(set-content|add-content|out-file|new-item)$/i.test(w));
    if (at < 0) continue;
    const cmd = words[at].toLowerCase(), args = words.slice(at + 1);
    let named = null, firstPos = null, nameVal = null;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (/^[-/](path|filepath|literalpath)(:|$)/i.test(a)) {
        const colon = a.indexOf(":");
        if (colon >= 0 && colon < a.length - 1) named = a.slice(colon + 1);
        else if (i + 1 < args.length) named = args[++i];
        continue;
      }
      if (/^[-/](name|itemtype|encoding|value|inputobject|filter|delimiter)(:|$)/i.test(a)) {
        const nv = /^[-/]name(:|$)/i.test(a), colon = a.indexOf(":");
        let val = null;
        if (colon >= 0 && colon < a.length - 1) val = a.slice(colon + 1);
        else if (i + 1 < args.length) val = args[++i];
        if (nv) nameVal = val;
        continue;
      }
      if (a.startsWith("-") || a.startsWith("/")) continue;
      if (firstPos === null) firstPos = a;
    }
    const target = named ?? firstPos;
    if (cmd === "new-item" && target && nameVal) out.push(target.replace(/[\\/]+$/, "") + "/" + nameVal);
    else if (target) out.push(target);
  }
  if (depth < 3) for (const m of src.matchAll(/\b(?:pwsh|powershell)(?:\.exe)?\b[^\n;|]*?\s-(?:command|c)\s+(?:"([^"]*)"|'([^']*)')/gi)) {
    const inner = m[1] ?? m[2];
    if (inner) out.push(...psTargets(inner, depth + 1));
  }
  out.push(...psRedirections(src));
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
    else if (c === "\\") {
      if (IS_WIN && i + 1 < s.length && !/[\s"'\\$`]/.test(s[i + 1])) add("\\"); // Windows paths keep backslashes (PowerShell has no backslash escape)
      else { add(s[i + 1] ?? ""); i++; }
    }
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
    if (at < 0 || words[at] === null || !/(^|[\\/])hc(\.exe)?$/i.test(words[at])) continue;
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
const shellTargets = (command) => [...bashTargets(command), ...powershellTargets(command), ...(command.includes("*** Begin Patch") && shellCommands(command).some((w) => w[0] === "apply_patch") ? patchTargets(command) : [])];

// Claude's tools, then AGY's (edit_file, write_file, run_command) and Codex's (apply_patch; its shell is also Bash).
function targets(tool, ti) {
  const str = (x) => (typeof x === "string" && x ? [x] : []);
  switch (tool) {
    case "Edit": case "Write": case "MultiEdit": return str(ti.file_path);
    case "NotebookEdit": return str(ti.notebook_path);
    case "edit_file": case "write_file": return str(ti.Path);
    case "apply_patch": return str(ti.command).flatMap(patchTargets);
    case "Bash": return str(ti.command).flatMap(shellTargets);
    case "PowerShell": return str(ti.command).flatMap(shellTargets);
    case "run_command": return str(ti.CommandLine).flatMap(shellTargets);
    default: return [];
  }
}

export function verdict(input, home) {
  const tool = input.tool_name, cwd = input.cwd || "/";
  const abs = (p) => resolve(cwd, msysToWinPath(p.startsWith("~/") ? home + p.slice(1) : p));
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
  if (!env.HC_TERMINAL_ID || !/\bhc(?:\.exe)?\b[\s\S]*\bsend\b/.test(text)) return null;
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  const cmd = input?.tool_name === "Bash" || input?.tool_name === "PowerShell" ? input.tool_input?.command : null;
  return typeof cmd === "string" && bareHcSend(cmd) ? ENVELOPE_REASON : null;
}

export const hook = (text, feedFile, home, env = {}) => { const e = envelopeVerdict(text, env); if (e) return e; const i = armed(text, feedFile, env); return i && verdict(i, home); };

export function codexOnWinLine(line) {
  const m = /(?:^|[\\/\s"'])codex(?:\.(?:exe|c?js|mjs))?["']?(?:\s+(.*))?$/i.exec(String(line ?? "").trim());
  if (!m) return null;
  const rest = m[1] ?? "", args = [];
  let w = null;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      if (w === null) w = "";
      while (j < rest.length && rest[j] !== c) w += rest[j++];
      i = j;
    } else if (/\s/.test(c)) { if (w !== null) { args.push(w); w = null; } }
    else { if (w === null) w = ""; w += c; }
  }
  if (w !== null) args.push(w);
  return args[0] === "app-server";
}
let winApis = null;
function getWinApis() {
  if (winApis) return winApis;
  try {
    const k32 = dlopen("kernel32.dll", {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
      CreateToolhelp32Snapshot: { args: [FFIType.u32, FFIType.u32], returns: FFIType.ptr },
      Process32FirstW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      Process32NextW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    });
    const ntdll = dlopen("ntdll.dll", {
      NtQueryInformationProcess: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    });
    return (winApis = { k32, ntdll });
  } catch { return null; }
}
function winProcessCmdline(api, pid) {
  const h = api.k32.symbols.OpenProcess(0x1000, 0, pid);
  if (!h || BigInt(h) === 0n) return null;
  try {
    const buf = new Uint8Array(65536), rl = new Uint32Array(1), base = BigInt(ffiPtr(buf));
    const st = api.ntdll.symbols.NtQueryInformationProcess(h, 60, Number(base), buf.length, ffiPtr(rl));
    if (st !== 0) return null;
    const dv = new DataView(buf.buffer), length = dv.getUint16(0, true), ptrVal = dv.getBigUint64(8, true), off = Number(ptrVal - base);
    if (off < 0 || off + length > buf.length) return null;
    return Buffer.from(buf.buffer, off, length).toString("utf16le");
  } finally { api.k32.symbols.CloseHandle(h); }
}
function winProcessMap(api) {
  const snap = api.k32.symbols.CreateToolhelp32Snapshot(2, 0);
  if (!snap || BigInt(snap) === -1n || BigInt(snap) === 0xffffffffffffffffn) return null;
  const buf = new Uint8Array(568), dv = new DataView(buf.buffer);
  dv.setUint32(0, 568, true);
  const map = new Map();
  try {
    let ok = api.k32.symbols.Process32FirstW(snap, ffiPtr(buf));
    while (ok) {
      const id = dv.getUint32(8, true), ppid = dv.getUint32(32, true);
      let end = 44;
      while (end + 1 < 564 && dv.getUint16(end, true) !== 0) end += 2;
      map.set(id, { ppid, name: Buffer.from(buf.buffer, 44, end - 44).toString("utf16le") });
      ok = api.k32.symbols.Process32NextW(snap, ffiPtr(buf));
    }
  } finally { api.k32.symbols.CloseHandle(snap); }
  return map;
}
// Fast native ancestor walk (Toolhelp snapshot + NtQueryInformationProcess); null falls back to CIM.
function inCodexServerWinNative(pid) {
  try {
    const api = getWinApis();
    if (!api) return null;
    const map = winProcessMap(api);
    if (!map) return null;
    let p = Number(pid);
    for (let i = 0; i < 16 && p > 1; i++) {
      const row = map.get(p);
      if (!row) return i === 0 ? null : false;
      if (p <= 4 || row.name === "System") return false;
      const cmdline = winProcessCmdline(api, p);
      if (cmdline === null) return null;
      const hit = codexOnWinLine(cmdline);
      if (hit !== null) return hit;
      if (row.ppid === p) break;
      p = row.ppid;
    }
    return false;
  } catch { return null; }
}
// Walk the Win32 process tree in one PowerShell CIM snapshot call with a hard 1.5s cap; fail open on timeout/error.
function inCodexServerWin(pid) {
  const script = "$ErrorActionPreference='SilentlyContinue'; $all=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine); $p=" + (Number(pid) || 0) + "; for($i=0; $i -lt 16 -and $p -gt 1; $i++){ $x=$all | Where-Object { $_.ProcessId -eq $p } | Select-Object -First 1; if(-not $x){ Write-Output 'UNKNOWN'; break }; Write-Output ($x.ParentProcessId.ToString() + [char]9 + [string]$x.CommandLine); $p=[int]$x.ParentProcessId }";
  let r;
  try {
    r = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "pipe", timeout: 1500 });
  } catch { return true; }
  if (!r || r.exitCode !== 0) return true;
  const text = r.stdout?.toString?.() ?? "";
  if (!text.trim()) return true;
  let walked = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "UNKNOWN") return true;
    walked = true;
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const ppid = Number(line.slice(0, tab)), cmdline = line.slice(tab + 1);
    const hit = codexOnWinLine(cmdline);
    if (hit !== null) return hit;
    if (!(ppid > 1)) break;
  }
  return !walked;
}

// Codex serves most sessions from one background `codex app-server`, whose env is that of the terminal it was first
// started in: a hook running under it says nothing about the session's own terminal. The nearest codex above us tells.
export function inCodexServer(pid = process.ppid) {
  if (IS_WIN) { const fast = inCodexServerWinNative(pid); return fast === null ? inCodexServerWin(pid) : fast; }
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
      if (name === terminal || JSON.parse(readFileSync(join(dir, name), "utf8"))?.terminal !== terminal) continue;
      renameSync(join(dir, name), markerOf(feedFile, input.session_id));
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
  writeFileSync(tmp, next, text === null || IS_WIN ? {} : { mode: statSync(real).mode & 0o777 });
  atomicReplace(tmp, real);
  return true;
}

// The exact inverse of install and installAgent: drops only the hooks whose command ends in "loomr guard", "loomr guard
// stop", "loomr guard brief" or "loomr guard --agent agy|codex", then the entries and events that held nothing else (and
// `key` itself if it ends up empty). Every other hook, matcher, key and order is kept. No file, or no loomr hook: nothing
// written. Bad JSON throws, untouched. `drop` removes a file left with nothing in it.
const OURS = /(?:^|[\s"'\\/])loomr(?:\.exe)?["']?\s+guard( stop| brief| --agent (agy|codex))?$/i;
const oursFor = (sub) => new RegExp("(?:^|[\\s\"'\\\\/])loomr(?:\\.exe)?[\"']?\\s+" + sub.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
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
    const ours = oursFor(sub);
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
  const codex = env.CODEX_HOME || join(home, ".codex"), gemini = join(home, ".gemini");
  return [
    ...([join(gemini, "config"), join(gemini, "antigravity-cli")].some((d) => existsSync(d)) ? [{ agent: "agy", path: join(gemini, "config", "hooks.json") }] : []),
    ...(existsSync(codex) ? [{ agent: "codex", path: join(codex, "hooks.json") }] : []),
  ];
}
