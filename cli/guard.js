import { NOT_YOURS, NOT_YOUR_APPROVAL } from "../core/zh.js";
import { NOT_YOUR_LIMIT } from "../core/limits.js";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, writeFileSync, rmSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { atomicReplace } from "./modfeed/win.js";
import { basename, dirname, extname, join, resolve } from "node:path";
import { kvGet, kvPut } from "./store.js";
import { bare, isOrchestrator, markerOf, nameTerminal, readMarker, validSession, writeMarker } from "./registry.js";
import { readFeed, repoOfCwd, ringDeliverer } from "./ledger.js";
import { energyOf, foldAutoState, stopReason } from "../core/reconciler.js";
import { decisionOf } from "./config.js";
import { absolute, approvesForUser, herdrRuns, leadingWords, limitsForUser, spellings, under, windowsWrite } from "./guard-win.js";
import { processInfo, shortPath } from "./win32.js";

const WIN = process.platform === "win32";

export const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit|Bash|Read|Grep|Glob" + (WIN ? "|PowerShell|Monitor" : "");
export const BRIEF_MATCHER = "compact|clear";
export const AGENT_HOOKS = {
  agy: { key: "loomr-guard", matcher: "edit_file|write_file|run_command|ask_question|read_file", stop: true },
  codex: { key: "hooks", matcher: "apply_patch|Bash" },
};
export const STOP_WINDOW_MS = 600_000;
export const STOP_REASON = "You asked the human in chat, but nothing is in the Inbox. Make reversible decisions yourself and keep going. If the human must decide, run loomr reply <T> --kind blocked --blocked-kind awaiting_approval --role lead --option <A> --option <B> --recommend <A> \"<context>\" first, then stop.";
export const ASK_QUESTION_REASON = "A lead does not ask the human through ask_question: the web and mobile Inbox cannot reliably answer an AGY terminal picker (flockbook-modfeed rejects multi-question and wrapped prompts). Make reversible decisions yourself and keep going. If the human must decide, put it in the Loomr Inbox: loomr reply <T> --kind blocked --blocked-kind awaiting_approval --role lead --option \"<A>\" --option \"<B>\" --recommend \"<A>\" \"<context>\" (no thread fits: loomr post one first), then stop.";
export const PIPELINE_REASON = "Pipeline still has ready/active goals (E > 0) with no irreversible barrier. Management by Exception: do not ask whether to continue \u2014 push the pipeline forward or record a real blocked exception.";
export const LEAD_READ_SLICE_MAX = 80;
export const LEAD_READ_REASON = "A lead's context is for decisions, not source code. Delegate source investigation to a lightweight read-only subagent (e.g. flash/haiku) and have it return only the conclusion. To check one spot yourself, read a slice of at most " + LEAD_READ_SLICE_MAX + " lines (Read with limit, read_file with StartLine and EndLine). Docs, logs and manifests such as package.json stay open in full.";
const MANIFESTS = new Set(["package.json", "mod.json", "tsconfig.json", "jsconfig.json", "biome.json"]);
const CODE = new Set("js mjs cjs jsx ts mts cts tsx py rb go rs java kt kts swift c h cc cpp hpp m mm cs php sh bash zsh fish sql vue svelte css scss sass less html lua dart scala ex exs zig ipynb json jsonc yaml yml toml".split(" "));
const ASKS = /\u7b49\u4f60[:\uff1a]|\u7b49\u4f60(\u6765)?(\u62cd\u677f|\u5b9a|\u51b3\u5b9a|\u786e\u8ba4|\u9009|\u56de\u590d)|\u8bf7(\u4f60)?\u62cd\u677f|\u4f60(\u6765)?\u5b9a[\u5427\u3002\uff1f?\uff01!]|\u7531\u4f60(\u6765)?\u5b9a|\u9009\s*\S{1,20}?\s*\u8fd8\u662f|[AB12\u4e00\u4e8c]\s*\u8fd8\u662f\s*[AB12\u4e00\u4e8c]|\u4f60\u56de[\u300c"\u201c]|\u786e\u8ba4\u4e00\u4e0b|\u8981\u4e0d\u8981|\u662f\u5426\u9700\u8981\u4f60|\bwaiting (for|on) your\b|\byour call\b|\bshould I\b|\bdo you want me to\b|\bwhich (one|option) (do|would|should) you\b|\blet me know (which|whether|if)\b/i;
const GO_ON = "(?:(?:just|now|also|then|still)\\s+)?(?:continue|proceed|resume|move\\s+(?:on|forward|ahead)|go\\s+(?:on|ahead)|carry\\s+on|keep\\s+(?:going|pushing)|(?:start|begin|launch|dispatch|do|run|take)\\s+(?:on\\s+|with\\s+)?(?:the\\s+)?(?:next|step|phase|stage))\\b";
const CONTINUE = new RegExp([
  "\\b(?:should|shall|can|may|could)\\s+(?:I|we)\\s+" + GO_ON,
  "(?:\\blet me know (?:if|whether) )?(?:\\byou(?:'d| would)? )?\\b(?:want|like|need)\\s+(?:me|us)\\s+to\\s+" + GO_ON,
  "\\bready\\s+(?:for|to\\s+(?:start|begin|move\\s+(?:on\\s+)?to|proceed\\s+(?:to|with)))\\s+(?:the\\s+)?(?:next\\s+)?(?:step|phase|stage)\\b",
  /(?:\u8981\u4e0d\u8981|\u662f\u5426(?:\u9700\u8981|\u5e94\u8be5|\u8981)?|\u9700\u4e0d\u9700\u8981|\u80fd\u4e0d\u80fd|\u53ef\u4e0d\u53ef\u4ee5|\u53ef\u5426)(?:\u6211\u4eec?|\u73b0\u5728|\u76f4\u63a5|\u9a6c\u4e0a|\u518d)*(?:\u7ee7\u7eed|\u63a5\u7740|\u5f80\u4e0b|\u63a8\u8fdb|(?:\u5f00\u59cb|\u542f\u52a8|\u8fdb\u5165|\u6267\u884c|\u505a)(?:\u4e0b\u4e00|\u6b65\u9aa4|\u9636\u6bb5|\u7b2c))/.source,
  /\u63a5\u4e0b\u6765(?:\u6211\u4eec?)?(?:\u8981\u4e0d\u8981|\u662f\u5426|\u9700\u4e0d\u9700\u8981)/.source,
  /(?:\u7ee7\u7eed|\u63a5\u7740|\u5f80\u4e0b|\u63a8\u8fdb|(?:\u5f00\u59cb|\u542f\u52a8|\u8fdb\u5165|\u6267\u884c|\u505a)(?:\u4e0b\u4e00|\u6b65\u9aa4|\u9636\u6bb5|\u7b2c))[^\u3002\uff01\uff1f!?\uff0c,\uff1b;\n]{0,20}(?:\u5417|[\uff1f?])/.source,
].join("|"), "gi");

export const asksHuman = (text) => typeof text === "string" && ASKS.test(text);
export const asksToContinue = (text) => typeof text === "string" && text.search(CONTINUE) >= 0;

const spelled = (path) => (WIN && path ? spellings(path) : [path]);
const inside = (path, dir) => (WIN ? under(path, dir) : path.startsWith(dir === "/" ? dir : dir + "/"));
function repoRoot(from, home) {
  const own = [home, home + "/.claude"].flatMap(spelled);
  for (let dir = from; dir !== "/"; dir = dirname(dir)) {
    if (own.includes(dir)) return null;
    if (existsSync(dir + "/.git")) return dir;
    if (dirname(dir) === dir) break;
  }
  return null;
}
const inRepo = (path, home) => spelled(path).some((p) => repoRoot(p, home) !== null);
const codeIn = (path, home) => CODE.has(extname(path).slice(1).toLowerCase()) && repoRoot(dirname(path), home) !== null;
export const isRepoCode = (path, home) => spelled(path).some((p) => codeIn(p, home));
const isManifest = (path, home) => MANIFESTS.has(basename(path)) || inside(path, join(repoRoot(dirname(path), home), ".loomr"));
const isSource = (path, home) => spelled(path).some((p) => codeIn(p, home) && !isManifest(p, home));

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;

export function bashTargets(command) {
  const s = command
    .replace(HEREDOC, "")
    .replace(/(["'])(.*?)\1/g, (_, q, body) => (/[\s<>|;&]/.test(body) ? q + q : body));
  const out = [...s.matchAll(/(?:^|[^<>])(?:&|\d)?>>?\|?\s*([^\s;|&<>()]+)/g)].map((m) => m[1]);
  for (const seg of s.split(/[;|&\n]+/)) {
    const words = seg.trim().split(/\s+/);
    const at = programAt(words);
    const cmd = words[at] ?? "", args = words.slice(at + 1);
    if (cmd === "tee" || (/^(sed|gsed|perl|ruby)$/.test(cmd) && args.some((a) => /^-[a-zA-Z]*i/.test(a)))) out.push(...args.filter((a) => !a.startsWith("-")));
  }
  return out;
}

export const ENVELOPE = /^\s*<(hc|loomr)(\s|>)/i;
export const ENVELOPE_REASON = 'blocked: hc send between agents must start with <hc> or <loomr> (or pass --from). Retry with "<hc> ..."';

const tilde = (command) => command.replace(/\$(\{HOME\}|HOME\b)/g, "~");
export function shellCommands(command) {
  const s = tilde(command).replace(HEREDOC, "").replace(/\\\n/g, " "), cmds = [];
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

const LOOMR = /(^|\/)(loomr|loom|feed)$/;
function programAt(words, from = 0) {
  const at = words.findIndex((x, i) => i >= from && (x === null || !/^(sudo|env|command|exec|nohup|time|\w+=.*)$/.test(x)));
  const cut = LOOMR.test(words[at] ?? "") && words[at + 1] === "verify" ? words.indexOf("--", at) : -1;
  return cut < 0 ? at : programAt(words, cut + 1);
}

const WINDOWS_SHELL = /^(?:PowerShell|Monitor|Execute)$/;
const wordsOf = (command, dialect) => (WIN ? leadingWords(command, dialect) : shellCommands(command));
export function bareHcSend(command, dialect = "sh") {
  for (const words of wordsOf(command, dialect)) {
    const at = programAt(words);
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

export const LEAD_OBSERVE_OK_REASON = "A lead does not self-certify observe ok. Delegate live verification against the setpoint to a fresh-context read-only subagent, an external monitor or a human, and let the observer file the ruling. You may still run loomr observe drift yourself.";
const OBSERVE_VALUED = /^--(head|summary|dead-end|witness|url|role|idempotency-key)$/;

export function leadObserveOk(command, dialect = "sh") {
  return wordsOf(command, dialect).some((words) => {
    const at = programAt(words);
    if (at < 0 || !LOOMR.test(words[at] ?? "")) return false;
    const args = words.slice(at + 1), pos = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--help" || a === "-h") return false;
      if (a === null || !a.startsWith("-")) pos.push(a);
      else if (OBSERVE_VALUED.test(a)) i++;
    }
    return pos[0] === "observe" && pos[1] === "ok";
  });
}

export const BRAIN_WATCH_REASON = "agy watches ~/.gemini/antigravity-cli/brain/<id> recursively with kqueue; recursive copy or node_modules into brain/ opens 90k+ FDs and crashes the session with EMFILE. Copy only specific files, put bulk trees in /tmp, or use rsync --exclude=node_modules --exclude=.git.";
const BULK = /(^|\/)(node_modules|\.git)(\/|$)/;
const RECURSIVE = { cp: /^-[a-zA-Z]*[rRaL]|^--(recursive|archive)$/, rsync: /^-[a-zA-Z]*[ar]|^--(recursive|archive)$/ };
const VALUED = { rsync: /^(-[a-zA-Z]*[ef]|--(exclude|include|filter|exclude-from|include-from|rsh))$/, cp: /^-[a-zA-Z]*t$|^--target-directory$/ };
VALUED.mv = VALUED.ln = VALUED.cp;

export function brainBulkCopy(command, { cwd, home }) {
  const brain = resolve(home, ".gemini/antigravity-cli/brain"), within = (p) => (WIN ? under(p + "\\", brain) : (p + "/").startsWith(brain + "/"));
  const literal = tilde(command).replace(/(?<!\\)\$/g, "\\$");
  let dir = cwd || "/";
  const abs = (p) => resolve(dir, p.replace(/^~(?=\/|$)/, () => home));
  for (const words of shellCommands(literal)) {
    const at = programAt(words);
    const name = words[at]?.split("/").pop(), args = words.slice(at + 1).filter((a) => a !== null);
    if (name === "cd") { dir = abs(args.find((a) => !a.startsWith("-")) ?? "~"); continue; }
    if (!/^(cp|mv|ln|rsync|ditto)$/.test(name ?? "")) continue;
    const paths = [], excluded = [];
    let target = null, recursive = name === "ditto";
    for (let i = 0, rest = false; i < args.length; i++) {
      const a = args[i];
      if (rest || !a.startsWith("-") || a === "-") { paths.push(a); continue; }
      if (a === "--") { rest = true; continue; }
      recursive ||= Boolean(RECURSIVE[name]?.test(a));
      const eq = a.startsWith("--") ? a.indexOf("=") : -1, flag = eq < 0 ? a : a.slice(0, eq);
      const value = eq >= 0 ? a.slice(eq + 1) : VALUED[name]?.test(a) ? args[++i] ?? "" : null;
      if (flag === "--exclude") excluded.push(value);
      else if (name !== "rsync" && value !== null) target = value;
    }
    const dest = target ?? (paths.length > 1 ? paths.pop() : name === "ln" ? "." : null);
    if (dest === null || dest.startsWith("$") || !within(abs(dest))) continue;
    if (paths.some((p) => BULK.test(p))) return true;
    if (recursive && !(name === "rsync" && excluded.some((x) => /(^|[{,/])node_modules([},/]|$)/.test(x ?? "")))) return true;
  }
  return false;
}

function shellCall(input, agent = null) {
  const call = input?.toolCall, tool = call?.name ?? input?.tool_name, ti = call?.args ?? input?.tool_input;
  const command = tool === "run_command" ? ti?.CommandLine : tool === "Bash" || tool === "bash" || (WIN && WINDOWS_SHELL.test(tool)) ? ti?.command : null;
  const dialect = tool === "run_command" || tool === "PowerShell" || tool === "Execute" || agent === "codex" ? "ps" : "sh";
  return typeof command === "string" ? { command, cwd: ti.Cwd || input.cwd, dialect } : null;
}

const patchTargets = (patch) => [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm)].map((m) => m[1]);
const shellTargets = (command) => [...(WIN ? [] : bashTargets(command)), ...(command.includes("*** Begin Patch") && shellCommands(command).some((w) => w[programAt(w)] === "apply_patch") ? patchTargets(command) : [])];

function targets(tool, ti) {
  const str = (x) => (typeof x === "string" && x ? [x] : []);
  switch (tool) {
    case "Edit": case "Write": case "MultiEdit": case "Create": return str(ti.file_path);
    case "NotebookEdit": return str(ti.notebook_path);
    case "edit_file": case "write_file": return str(ti.Path);
    case "ApplyPatch": return str(ti.input ?? ti.patch).flatMap(patchTargets);
    case "apply_patch": return str(ti.command).flatMap(patchTargets);
    case "Bash": return str(ti.command).flatMap(shellTargets);
    case "run_command": return str(ti.CommandLine).flatMap(shellTargets);
    case "edit": case "write": return str(ti.path).map((p) => p.replace(/^@/, ""));
    case "bash": return str(ti.command).flatMap(shellTargets);
    default: return [];
  }
}

const isCount = (n) => Number.isInteger(n) && n > 0;
const isSlice = (n) => isCount(n) && n <= LEAD_READ_SLICE_MAX;

function readsRepo(tool, ti, { abs, cwd, home }) {
  const opens = (path, sliced) => typeof path === "string" && path !== "" && !sliced && isSource(abs(path), home);
  switch (tool) {
    case "Read": return opens(ti.file_path, isSlice(ti.limit));
    case "read_file": return opens(ti.Path, isCount(ti.StartLine) && isCount(ti.EndLine) && isSlice(ti.EndLine - ti.StartLine + 1));
    case "Grep": case "Glob": {
      if (typeof ti.path !== "string" || !ti.path) return true;
      const dir = abs(ti.path), within = tool === "Glob" && typeof ti.pattern === "string" ? resolve(dir, ti.pattern) : dir;
      return inRepo(dir, home) || inRepo(within, home) || spelled(cwd).some((c) => { const root = repoRoot(c, home); return root !== null && spelled(dir).some((d) => inside(root, d)); });
    }
    default: return false;
  }
}

const UNBOXED = /(?:^|[\s'"\\/;&|(])(?:loomr|loom|feed)(?:\.exe)?['"]?\s[^\n]*--no-sandbox\b|LOOMR_NO_SANDBOX(?:['"}]?\s*[=,]|\s+['"]?1)/i;
const DISPATCH = "Dispatch a worker: loomr post --repo <r> --title <t> --launch --model <m> --repo-dir <dir> --body -. To edit it yourself, run loomr guard off first.";
export function verdict(input, home, { observer = false, agent = null, env = {}, within = false } = {}) {
  const tool = input.tool_name, cwd = input.cwd || "/";
  const abs = (p) => (WIN ? absolute(p, cwd, home) : resolve(cwd, p === "~" || p.startsWith("~/") ? home + p.slice(1) : p));
  if (readsRepo(tool, input.tool_input ?? {}, { abs, cwd, home })) return LEAD_READ_REASON;
  const shell = shellCall(input, agent);
  if (!observer && shell && leadObserveOk(shell.command, shell.dialect)) return LEAD_OBSERVE_OK_REASON;
  if (WIN && shell && !within) for (const command of herdrRuns(shell.command, shell.dialect)) {
    const no = verdict({ tool_name: "PowerShell", tool_input: { command }, cwd: shell.cwd || cwd }, home, { observer, env, within: true });
    if (no) return no;
  }
  if (WIN && shell && UNBOXED.test(shell.command)) return NOT_YOURS("loomr dispatch <t> --launch --agent <engine> --no-sandbox --repo-dir <dir>");
  if (WIN && shell && approvesForUser(shell.command, shell.dialect)) return NOT_YOUR_APPROVAL;
  if (WIN && shell && limitsForUser(shell.command, shell.dialect)) return NOT_YOUR_LIMIT;
  const hits = targets(tool, input.tool_input ?? {});
  const path = hits.map(abs).find((p) => isRepoCode(p, home));
  const found = path ? { path } : WIN && shell ? windowsWrite(shell.command, { dialect: shell.dialect, cwd: shell.cwd || cwd, home, env, isCode: (p) => isRepoCode(p, home), inRepo: (p) => inRepo(p, home), inTree: (p, except) => spelled(p).some((s) => { const root = repoRoot(s, home); return root !== null && !except.test(s.slice(root.length)); }) }) : null;
  if (found?.opaque) return "A lead session does not edit repo code, and the guard cannot see which files this would change (" + found.opaque + "). Name each file outright if it is not repo code. " + DISPATCH;
  return found ? "A lead session does not edit repo code (" + tool + " → " + found.path + "). " + DISPATCH : null;
}

function armed(text, feedFile, env) {
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  if (!input || input.agent_id) return null;
  return (isOrchestrator(feedFile, input.session_id) || isOrchestrator(feedFile, env.HC_TERMINAL_ID) || isOrchestrator(feedFile, env.REX_BLOCK)) ? input : null;
}

export function envelopeVerdict(text, env = {}) {
  if (!env.HC_TERMINAL_ID || !/\bhc\b[\s\S]*\bsend\b/.test(text)) return null;
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  const shell = ["Bash", "bash", ...(WIN ? ["PowerShell", "Monitor", "Execute"] : [])].includes(input?.tool_name) ? shellCall(input) : null;
  return shell && bareHcSend(shell.command, shell.dialect) ? ENVELOPE_REASON : null;
}

export const hook = (text, feedFile, home, env = {}) => { const e = envelopeVerdict(text, env); if (e) return e; const i = armed(text, feedFile, env); return i && verdict(i, home, { env }); };

export function inCodexServer(pid = process.ppid) {
  for (let i = 0; WIN && i < 16 && pid > 4; i++) {
    const at = processInfo(pid), codex = at?.command.match(/^(?:"(?:[^"]*[\\/])?codex(?:\.exe)?"|(?:\S*[\\/])?codex(?:\.exe)?)(?:\s+(\S+)|\s*$)/i);
    if (codex) return codex[1] === "app-server";
    if (!at) return false;
    pid = at.parent;
  }
  for (let i = 0; !WIN && i < 16 && pid > 1; i++) {
    const row = Bun.spawnSync(["ps", "-ww", "-o", "ppid=,command=", "-p", String(pid)]).stdout.toString().match(/^\s*(\d+)\s+(.*)/);
    if (!row) return true;
    const codex = row[2].match(/^(?:.*?\/)?codex(?: (\S+)|$)/);
    if (codex) return codex[1] === "app-server";
    pid = Number(row[1]);
  }
  return false;
}

export function preToolUse(text, feedFile, home, env = {}, agent = null, shared = inCodexServer) {
  let input = null;
  try { input = JSON.parse(text); } catch {}
  const call = input?.toolCall, agy = Boolean(call) || agent === "agy";
  const shell = shellCall(input);
  if (shell && brainBulkCopy(shell.command, { cwd: shell.cwd, home })) return { reason: BRAIN_WATCH_REASON, agy };
  if (!agy && agent !== "codex") { const reason = hook(text, feedFile, home, env); return reason && { reason, agy }; }
  if (!input) return null;
  const on = (...keys) => keys.some((k) => isOrchestrator(feedFile, k));
  if (!on(input.session_id, input.conversationId, input.rootConversationId) && !(on(env.HC_TERMINAL_ID, env.REX_BLOCK) && (agy || !shared()))) return null;
  if (agy && call?.name === "ask_question") return { reason: ASK_QUESTION_REASON, agy };
  const subagent = input.conversationId && input.rootConversationId && input.conversationId !== input.rootConversationId;
  if (agy && subagent && call?.name === "read_file") return null;
  const reason = verdict(agy ? { tool_name: call?.name, tool_input: call?.args, cwd: input.cwd } : input, home, { observer: Boolean(agy && subagent), agent, env });
  return reason && { reason, agy };
}

async function leadOf({ ids, cwd }, feedFile, env, known) {
  const own = [...ids, env.HC_TERMINAL_ID, env.REX_BLOCK].filter(validSession).map((k) => readMarker(markerOf(feedFile, k))).filter((m) => m && m.guard !== false);
  const terminal = env.FEED_TERMINAL || env.HC_TERMINAL_ID || env.REX_BLOCK || own.find((m) => typeof m.terminal === "string" && m.terminal)?.terminal || null;
  const named = own.find((m) => typeof m.repo === "string" && m.repo);
  if (named) return { repo: named.repo, terminal };
  for (const dir of [...own.map((m) => m.cwd), cwd]) { const repo = typeof dir === "string" && repoOfCwd(dir, known); if (repo) return { repo, terminal }; }
  return { repo: typeof cwd === "string" && cwd ? (await import("./outline.js")).cwdRepo(cwd) : null, terminal };
}

async function pipelineOf(feedFile, repo) {
  const { events, threads } = readFeed(feedFile), state = foldAutoState(events), byId = new Map(threads.map((t) => [t.thread, t]));
  const energy = (id) => energyOf(byId.get(id), state.threads.get(id)), goals = [...state.threads.values()].filter((g) => g.repo === repo && !byId.get(g.thread).retired);
  if (!goals.length) return null;
  const moving = (g) => {
    const t = byId.get(g.thread), round = g.attempts.filter((a) => !a.retired);
    if (g.tier === "L2" || g.held || t.blocked_kind || !energy(g.thread)) return false;
    return round.length ? round.some((a) => !["failed", "rejected", "cancelled"].includes(a.status)) : !t.shell && t.needs.every((id) => !energy(id));
  };
  return !stopReason(repo, threads, state) && goals.some(moving) ? "moving" : "settled";
}
export const pseudoPromptVerdict = async (text, feedFile, repo) => (repo && asksToContinue(text) && (await pipelineOf(feedFile, repo)) === "moving" ? PIPELINE_REASON : null);

export const TRANSCRIPT_TAIL = 32 * 1024;
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.flatMap((b) => (typeof b === "string" ? [b] : b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("\n") : "");
export function lastAssistantText(path) {
  let fd, text;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size, start = Math.max(0, size - TRANSCRIPT_TAIL), buf = Buffer.alloc(size - start);
    text = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, start));
    if (start) text = text.slice(text.indexOf("\n") + 1);
  } catch { return ""; } finally { if (fd !== undefined) closeSync(fd); }
  for (const line of text.split("\n").reverse()) {
    let step;
    try { step = JSON.parse(line); } catch { continue; }
    const who = isObject(step) ? step.role ?? step.message?.role ?? step.type : null;
    if (who === "user" || who === "USER_INPUT") return "";
    if (who === "assistant" || who === "PLANNER_RESPONSE") return textOf(step.content ?? step.message?.content ?? step.text);
  }
  return "";
}

function stopping(text, feedFile, env, agent) {
  let input;
  try { input = JSON.parse(text); } catch { return null; }
  if (!isObject(input)) return null;
  if (agent === "agy" || ["conversationId", "rootConversationId", "continuationActive", "transcriptPath"].some((k) => k in input)) {
    if (input.continuationActive === true || (input.terminationReason && input.terminationReason !== "NO_TOOL_CALL")) return null;
    const ids = [input.conversationId, input.rootConversationId];
    if (![...ids, env.HC_TERMINAL_ID, env.REX_BLOCK].some((k) => isOrchestrator(feedFile, k))) return null;
    const said = typeof input.transcriptPath === "string" && input.transcriptPath ? lastAssistantText(resolve(input.cwd || "/", input.transcriptPath)) : "";
    return { ids, cwd: input.cwd, said, agy: true };
  }
  const lead = armed(text, feedFile, env);
  return lead && !lead.stop_hook_active ? { ids: [lead.session_id], cwd: lead.cwd, said: lead.last_assistant_message, agy: false } : null;
}

export const EVIDENCE_WINDOW_MS = 86_400_000;
export const evidenceReason = (threads) => "Worker evidence on " + threads.join(", ") + " is still unaddressed. Before you stop, verify it (in a checkout that holds the commit: loomr verify --thread <T> -- <acceptance command>), reply with the rework it needs, or put the decision in the Inbox: loomr reply <T> --kind blocked --blocked-kind awaiting_approval --role lead --option <A> --option <B> --recommend <A> \"<context>\".";
export const WAITING_REASON = "You are holding the work for a human, but nothing is in the Inbox. Make reversible decisions yourself and keep going. If the human must decide, run loomr reply <T> --kind blocked --blocked-kind awaiting_approval --role lead --option <A> --option <B> --recommend <A> \"<context>\" on the thread it concerns (none fits: loomr post a thread for it first), then stop.";
export const questionReason = (threads) => "Open worker questions on " + threads.join(", ") + ": a worker's question waits on you. Before you stop, settle each one: answer it with loomr reply <T> --kind decision --role lead \"<answer>\", drop it with loomr withdraw <T> \"<reason>\", or, if the human must decide, pass it on: loomr reply <T> --kind blocked --blocked-kind awaiting_approval --role lead --option <A> --option <B> --recommend <A> \"<context>\". A decision does not close a worker's awaiting_approval question: withdraw it or pass it on.";
const TRANSITIONS = new Set(["intent", "dispatch", "verify", "decision", "reply", "withdraw", "supersede", "reparent", "auto_hold", "auto_resume", "auto_pause", "auto_unpause"]);
const ANSWERS = new Set(["reply", "decision", "dispatch"]);

export function owedEvidence(events, threads, repo, now) {
  const mine = threads.filter((t) => t.repo === repo && !t.retired);
  const open = new Set(mine.filter((t) => !t.verified).map((t) => t.thread)), auto = new Set(), owed = new Map();
  for (const e of events) {
    if (!open.has(e.thread)) continue;
    if (e.kind === "intent" && e.tier) auto.add(e.thread);
    if (e.kind === "evidence" && e.role === "worker") owed.set(e.thread, e);
    else if (e.kind === "blocked" || (ANSWERS.has(e.kind) && e.role !== "worker")) owed.delete(e.thread);
  }
  return [...owed.values()].filter((e) => !auto.has(e.thread) && now - Date.parse(e.ts) <= EVIDENCE_WINDOW_MS).map((e) => e.thread);
}

const byWorker = (t) => Boolean(t.blocked_kind) && t.blocked_role === "worker";
const forHuman = (t) => Boolean(t.blocked_kind) && !byWorker(t);
export const owedAnswers = (threads, repo) => threads.filter((t) => t.repo === repo && !t.retired && byWorker(t)).map((t) => t.thread);

function transitioned(events, { repo, terminal }, now) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (now - Date.parse(e.ts) > STOP_WINDOW_MS) return false;
    if (e.repo !== repo || !TRANSITIONS.has(e.kind)) continue;
    if (terminal ? bare(e.terminal) === bare(terminal) : e.role === "orchestrator" || e.kind === "verify") return true;
  }
  return false;
}

const BREAKER = "breaker";
export const breakerAt = (feedFile, key) => kvGet(feedFile, BREAKER, key)?.cursor;
export function recordBreaker(feedFile, key, cursor) {
  try { kvPut(feedFile, BREAKER, key, { cursor, ts: new Date().toISOString() }); return true; } catch { return false; }
}

export async function stopGate(text, feedFile, env, now, agent = null, { settings, fetch, timeoutMs } = {}) {
  const s = stopping(text, feedFile, env, agent);
  if (!s) return null;
  const said = typeof s.said === "string" ? s.said : "", allow = (layer) => ({ allow: true, layer, reason: null, agy: s.agy }), block = (layer, reason) => ({ allow: false, layer, reason, agy: s.agy });
  const { events, threads } = readFeed(feedFile);
  const lead = await leadOf(s, feedFile, env, new Set(threads.map((t) => t.repo)));
  const owed = lead.repo ? owedEvidence(events, threads, lead.repo, now) : [];
  const asked = lead.repo ? owedAnswers(threads, lead.repo) : [];
  if (owed.length || asked.length) return block("L1_STRUCTURE", [owed.length && evidenceReason(owed), asked.length && questionReason(asked)].filter(Boolean).join("\n"));
  const fresh = new Set(events.filter((e) => e.kind === "blocked" && now - Date.parse(e.ts) <= STOP_WINDOW_MS).map((e) => e.thread));
  if (threads.some((t) => fresh.has(t.thread) && forHuman(t) && !t.retired)) return allow("INBOX_PRESENT");
  const goesOn = asksToContinue(said);
  if (goesOn || asksHuman(said)) {
    const repo = goesOn ? lead.repo : null, pseudo = await pseudoPromptVerdict(said, feedFile, repo);
    const rest = !pseudo && repo && (await pipelineOf(feedFile, repo)) === "settled" ? said.replace(CONTINUE, " ") : said;
    const reason = pseudo ?? (asksHuman(rest) ? STOP_REASON : null);
    if (reason) return block("KEYWORD", reason);
  }
  if (!lead.repo) return allow("NO_REPO");
  if (threads.some((t) => t.repo === lead.repo && !t.retired && forHuman(t))) return allow("INBOX_PRESENT");
  if (!said.trim() || !transitioned(events, lead, now)) return allow("PURE_CHAT");
  const key = lead.repo + "@" + bare(lead.terminal || s.ids.find(Boolean) || ""), cursor = events.at(-1)?.id ?? "";
  if (breakerAt(feedFile, key) === cursor) return allow("CIRCUIT_BREAKER");
  const { checkWaitingForHuman } = await import("./decide.js");
  const r = await checkWaitingForHuman(said, { env, settings: settings ?? (await decisionOf(env)), fetchImpl: fetch, timeoutMs });
  if (!r) return allow("FAIL_OPEN");
  if (!r.waiting) return allow("L2_CLEAR");
  return recordBreaker(feedFile, key, cursor) ? block("L2_SEMANTIC", WAITING_REASON) : allow("FAIL_OPEN");
}

export async function stopVerdict(text, feedFile, env, now, agent = null, opts = {}) {
  const v = await stopGate(text, feedFile, env, now, agent, opts);
  return v && !v.allow ? { reason: v.reason, agy: v.agy, layer: v.layer } : null;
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
      atomicReplace(dir + "/" + name, markerOf(feedFile, input.session_id));
      return input;
    } catch {}
  }
  return null;
}

export async function briefHook(text, feedFile, env, build) {
  const input = armed(text, feedFile, env) ?? inherit(text, feedFile, env);
  if (!input) return null;
  const fresh = input.source === "startup" || input.source === "resume", said = await build(input, fresh);
  if (!said) return null;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: (fresh ? "" : "loomr L0 brief (reloaded after compact/clear; drill down: L1 show --since, L2 body)\n") + said } });
}

export function setRole(feedFile, session, on, meta = {}) {
  if (!validSession(session)) return false;
  const path = markerOf(feedFile, session), old = readMarker(path);
  if (!on) {
    if (old?.guard === false) return true;
    rmSync(path, { force: true });
    if (old?.name && old.terminal) nameTerminal(feedFile, old.terminal, old.name);
    return true;
  }
  const name = meta.name || old?.name, pid = meta.pid ?? old?.pid;
  writeMarker(path, { ...meta, ...(pid ? { pid } : {}), ...(name ? { name } : {}) });
  if (!old || old.guard === false || old.terminal !== meta.terminal || old.pid !== pid) ringDeliverer(feedFile);
  if (meta.name && meta.terminal) nameTerminal(feedFile, meta.terminal, meta.name);
  return true;
}

function readHooks(path) {
  let text = null;
  try { text = readFileSync(path, "utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; }
  const json = text === null ? {} : JSON.parse(text);
  if (!isObject(json)) throw new Error("not a JSON object");
  return { text, json };
}
const isObject = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);
function replaceFile(path, text, next, dryRun) {
  if (next === text) return false;
  if (dryRun) return true;
  mkdirSync(dirname(path), { recursive: true });
  const real = text === null ? path : realpathSync(path), tmp = real + ".loomr.tmp";
  writeFileSync(tmp, next, text === null ? {} : { mode: statSync(real).mode & 0o777 });
  try { atomicReplace(tmp, real); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  return true;
}
const writeHooks = (path, { text, json }, dryRun = false) => replaceFile(path, text, JSON.stringify(json, null, 2) + (text === null || text.endsWith("\n") ? "\n" : ""), dryRun);

const OURS = /\bloomr(?:\.exe)?["']? guard( stop| brief| --agent (agy|codex)| stop --agent agy)?$/i;
const PACKED = /^powershell(?:\.exe)? .*-EncodedCommand ([A-Za-z0-9+/=]+)$/i;
const readable = (command) => { const c = String(command ?? "").trim(), m = PACKED.exec(c); return m ? Buffer.from(m[1], "base64").toString("utf16le").replace(/; exit \$LASTEXITCODE$/, "") : c; };
export const isOurs = (h) => OURS.test(readable(h?.command));
export function uninstall(settingsPath, { dryRun = false, key = "hooks", drop = false } = {}) {
  const doc = readHooks(settingsPath), hooks = doc.json[key], removed = [];
  if (!isObject(hooks)) return [];
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue;
    const kept = [];
    let changed = false;
    for (const e of list) {
      if (isOurs(e)) { changed = true; removed.push(event + ": " + e.command); continue; }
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
  if (key === "hooks" ? !Object.keys(hooks).length : !Object.values(hooks).some(Array.isArray)) delete doc.json[key];
  if (drop && !Object.keys(doc.json).length) rmSync(settingsPath, { force: true });
  else writeHooks(settingsPath, doc);
  return removed;
}

const slashed = (path) => (WIN ? path.replaceAll("\\", "/") : path);
export const homeBin = (bin, home) => (home && slashed(bin).startsWith(slashed(home) + "/") ? "$HOME" + slashed(bin).slice(home.length) : bin);
export const BIN_RECORD = ".loomr-bin-manifest.json";
export function loomrExe(home, self = process.execPath) {
  const dir = dirname(self);
  return /[\\/](?:loomr|loom|feed)\.exe$/i.test(self) && existsSync(join(dir, BIN_RECORD)) ? dir.replaceAll("\\", "/") + "/loomr.exe" : home.replaceAll("\\", "/") + "/.local/bin/loomr.exe";
}
const BARE = /^(?:[A-Za-z]:)?\/[\p{L}\p{N}_.~+/-]+$/u;
function plainPath(long) {
  const [root, ...parts] = long.split("/");
  return parts.reduce((at, part) => { const next = at + "/" + part; return /^[\p{L}\p{N}_.~+-]*$/u.test(part) ? next : shortPath(next)?.replaceAll("\\", "/") ?? next; }, root);
}
export function hookCommand(bin, args) {
  if (!WIN) return bin + " " + args;
  const long = bin.replaceAll("\\", "/"), path = plainPath(long);
  if (BARE.test(path)) return path + " " + args;
  const line = "& '" + long.replace(/['\u2018-\u201b]/g, "$&$&") + "' " + args + "; exit $LASTEXITCODE";
  return "powershell.exe -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand " + Buffer.from(line, "utf16le").toString("base64");
}

export function install(settingsPath, bin, { dryRun = false } = {}) {
  const doc = readHooks(settingsPath), settings = doc.json;
  settings.hooks ??= {};
  for (const [event, sub, extra, timeout] of [["PreToolUse", "guard", { matcher: HOOK_MATCHER }, 5], ["Stop", "guard stop", {}, 5], ["SessionStart", "guard brief", { matcher: BRIEF_MATCHER }, 10]]) {
    const ours = new RegExp("\\bloomr(?:\\.exe)?[\"']? " + sub + "$", "i");
    const kept = (settings.hooks[event] ?? []).map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h) => !ours.test(readable(h.command))) })).filter((e) => e.hooks.length);
    kept.push({ ...extra, hooks: [{ type: "command", command: hookCommand(bin, sub), timeout }] });
    settings.hooks[event] = kept;
  }
  return writeHooks(settingsPath, doc, dryRun);
}

export function installAgent(path, bin, agent, { dryRun = false } = {}) {
  const doc = readHooks(path), { key, matcher, stop } = AGENT_HOOKS[agent];
  const hooks = (doc.json[key] ??= {}), list = isObject(hooks) ? (hooks.PreToolUse ??= []) : null;
  if (!Array.isArray(list)) throw new Error("unexpected " + key);
  const handler = { type: "command", command: hookCommand(bin, "guard --agent " + agent), timeout: 5 };
  const mine = list.find((e) => Array.isArray(e?.hooks) && e.hooks.some(isOurs));
  if (!mine) list.push({ matcher, hooks: [handler] });
  else {
    if (mine.hooks.every(isOurs)) mine.matcher = matcher;
    mine.hooks = mine.hooks.map((h) => (isOurs(h) ? handler : h));
  }
  if (stop) {
    const stops = (hooks.Stop ??= []), at = Array.isArray(stops) ? stops.findIndex(isOurs) : -1;
    if (!Array.isArray(stops)) throw new Error("unexpected " + key + ".Stop");
    stops[at < 0 ? stops.length : at] = { type: "command", command: hookCommand(bin, "guard stop --agent " + agent), timeout: 5 };
  }
  return writeHooks(path, doc, dryRun);
}

const PI_MARK = "// loomr-guard: managed by Loomr.";
export const piExtension = (bin) => PI_MARK + String.raw` "loomr guard install" overwrites this file, "loomr guard uninstall" removes it.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const LOOMR = ${bin.startsWith("$HOME/") ? "(process.env.HOME || homedir()) + " + JSON.stringify(bin.slice(5)) : JSON.stringify(bin)};
const GUARDED = new Set(["edit", "write", "bash"]);

type Result = { code: number | null; stdout: string; stderr: string };

// Runs one loomr guard hook with its input on stdin. Only exit 2 refuses: a missing or slow loomr stops a Loomr lead and no other Pi session.
function guard(args: string[], input: object, timeout: number): Promise<Result> {
  return new Promise((done) => {
    const r: Result = { code: null, stdout: "", stderr: "" };
    const p = spawn(LOOMR, ["guard", ...args], { stdio: ["pipe", "pipe", "pipe"], timeout });
    p.stdout.setEncoding("utf8").on("data", (s: string) => { r.stdout += s; });
    p.stderr.setEncoding("utf8").on("data", (s: string) => { r.stderr += s; });
    p.stdin.on("error", () => {});
    p.on("error", () => done(r));
    p.on("close", (code) => done({ ...r, code }));
    p.stdin.end(JSON.stringify(input));
  });
}
const session = (ctx: ExtensionContext) => ({ session_id: ctx.sessionManager.getSessionId(), cwd: ctx.cwd });

// Windows cannot tell from outside which session file a Pi process writes, so the process says it itself. The chat helper reads this.
function saySession(pi: ExtensionAPI) {
  const dir = join((process.env.PI_CODING_AGENT_DIR || "~/.pi/agent").replace(/^~(?=[\\/]|$)/, () => homedir()), "loomr-sessions"), own = join(dir, process.pid + ".json");
  const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch (e) { return (e as { code?: string }).code === "ESRCH"; } };
  try { for (const name of readdirSync(dir)) if (/^\d+\.json$/.test(name) && gone(Number.parseInt(name, 10))) rmSync(join(dir, name), { force: true }); } catch {}
  pi.on("session_start", (_event, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    try {
      if (!file) return rmSync(own, { force: true });
      mkdirSync(dir, { recursive: true });
      writeFileSync(own, JSON.stringify({ pid: process.pid, file, at: Date.now() }));
    } catch {}
  });
  pi.on("session_shutdown", (event) => { if (event.reason === "quit") try { rmSync(own, { force: true }); } catch {} });
}

export default function (pi: ExtensionAPI) {
  if (process.platform === "win32") saySession(pi);
  let continued = false; // the Stop guard already sent this run on once
  let reload: "compact" | "clear" | "startup" | "resume" | null = null; // the context was lost, or a lead starts: the next run loads a new brief, or the user's limits
  let brief = "";

  pi.on("tool_call", async (event, ctx) => {
    if (!GUARDED.has(event.toolName)) return;
    const r = await guard(["--agent", "pi"], { ...session(ctx), tool_name: event.toolName, tool_input: event.input }, 5000);
    if (r.code === 2) return { block: true, reason: r.stderr.trim() };
    if (r.code !== 0 && process.env.LOOMR_LEAD_GUARD) return { block: true, reason: "This is a Loomr lead and its guard did not answer, so nothing runs. Repair " + LOOMR + ", then start the lead again." };
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (event.continue || event.outcome !== "completed") return;
    const last = event.context.contextMessages.filter((m) => m.role === "assistant").at(-1);
    const text = (last?.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    const r = await guard(["stop"], { ...session(ctx), stop_hook_active: continued, last_assistant_message: text }, 5000);
    continued = r.code === 2;
    if (!continued) return;
    return { entries: [...event.entries, { type: "custom_message", customType: "loomr-stop-guard", content: r.stderr.trim(), display: false }], continue: true };
  });

  pi.on("session_compact", () => { reload = "compact"; });
  pi.on("session_start", (event) => { if (event.reason === "new") reload = "clear"; else if (process.env.LOOMR_LEAD_GUARD && event.reason !== "fork") reload = event.reason === "resume" ? "resume" : "startup"; });

  // Pi builds the system prompt anew for each run, so the brief goes on every one until the next reload.
  pi.on("before_agent_start", async (event, ctx) => {
    continued = false;
    if (reload) {
      const r = await guard(["brief"], { ...session(ctx), source: reload }, 10000);
      reload = null;
      brief = r.code === 0 && r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";
    }
    if (brief) return { systemPrompt: event.systemPrompt + "\n\n" + brief };
  });
}
`;
const readPi = (path) => { try { return readFileSync(path, "utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; return null; } };
export function installPi(path, bin, { dryRun = false } = {}) {
  const text = readPi(path);
  if (text !== null && !text.startsWith(PI_MARK)) throw new Error("no loomr mark");
  return replaceFile(path, text, piExtension(bin), dryRun);
}
export function uninstallPi(path, { dryRun = false } = {}) {
  if (!readPi(path)?.startsWith(PI_MARK)) return false;
  if (!dryRun) rmSync(path);
  return true;
}

export function agentHookFiles(home, env = {}) {
  const codex = env.CODEX_HOME || join(home, ".codex"), gemini = join(home, ".gemini");
  const pi = (env.PI_CODING_AGENT_DIR || "~/.pi/agent").replace(/^~(?=\/|$)/, () => home);
  return [
    ...([gemini + "/config", gemini + "/antigravity-cli"].some((d) => existsSync(d)) ? [{ agent: "agy", path: join(gemini, "config/hooks.json") }] : []),
    ...(existsSync(codex) ? [{ agent: "codex", path: join(codex, "hooks.json") }] : []),
    ...(existsSync(pi) ? [{ agent: "pi", path: join(pi, "extensions/loomr-guard.ts") }] : []),
  ];
}
