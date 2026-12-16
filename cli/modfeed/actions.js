// Protocol v1 actions for flockbook-modfeed on Windows (Protocol v1): status, send, paste-image, picture,
// open-check, card, approve, answer, commands, search, resources, helper.
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync, statSync,
  unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve as pathResolve, sep } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import {
  DOC_EXTS, IS_WIN, atomicReplace, homeDir, isShellAgent, normPath, quotedPath, resolveWinSpawn, validateOpenCheckPath, whichBin,
} from "../platform.js";
import { tryWithFileLock } from "../lock.js";
import { MfError, REMOTE_OFF, hcKeys, hcReadScreen, hcSend, hcGet, loadConfig, locate, locateForSend, parseTerminalArg, spawnHc } from "./locate.js";
import { spawnSync } from "node:child_process";
import {
  TEXT_CAP, cutText, decodeBase64, fingerprintBase64, fnv1a, foundInLine, headerFromBytes,
  parseConversation, parseJsonLine, resourcesForFile, searchRun, serializeQuestion,
} from "./parsers.js";
import { readRange } from "./parsers.js";

export const IMPLEMENTED_COMMANDS = [
  "version", "feed", "status", "card", "approve", "answer", "send", "paste-image", "helper",
  "commands", "resources", "open-check", "search", "picture",
];

export const BOX_NOT_EMPTY = "The agent's box has text in it. Clear it in the terminal first. Nothing was sent.";
export const AGENT_CHANGED = "Another agent is in this pane now. Nothing was sent.";
export const NEW_CONVERSATION = "The agent started a new conversation; the chat now shows it. Nothing was sent.";
export const CLIPPED_TITLE = "Command too long to show here. Read it in the terminal before you answer.";

// ── status ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function readTailLines(path, bytes = 512 * 1024) {
  try {
    const r = readRange(path, null, bytes);
    return r.lines;
  } catch {
    return [];
  }
}

function contextTag(o) {
  let cand = o.context ?? o.context_percent ?? o.contextPercent ?? o.contextUsage ?? o.context_usage ?? o.payload?.context ?? o.message?.context;
  if (cand == null && o.payload && typeof o.payload === "object") {
    if (o.payload.info && typeof o.payload.info === "object" && typeof o.payload.info.last_token_usage === "object" && typeof o.payload.info.model_context_window === "number") {
      const used = o.payload.info.total_token_usage?.total_tokens ?? o.payload.info.last_token_usage?.total_tokens;
      if (typeof used === "number" && o.payload.info.model_context_window > 0) {
        const p = Math.round((used / o.payload.info.model_context_window) * 100);
        return { kind: "context", text: `ctx ${p}%`, percent: p, warn: p >= 80 };
      }
    }
  }
  if (cand == null) return null;
  if (typeof cand === "number" && Number.isFinite(cand)) {
    const p = Math.round(cand);
    return { kind: "context", text: `ctx ${p}%`, percent: p, warn: p >= 80 };
  }
  if (typeof cand === "string" && cand.trim()) {
    const s = cand.trim();
    const m = /(\d+(?:\.\d+)?)\s*%/.exec(s);
    if (m) { const p = Math.round(Number(m[1])); return { kind: "context", text: s, percent: p, warn: p >= 80 }; }
    return { kind: "context", text: s, warn: false };
  }
  if (typeof cand === "object") {
    let p = cand.percent ?? cand.percentage ?? cand.pct;
    if (p == null && typeof cand.used === "number" && typeof cand.total === "number" && cand.total > 0) p = (cand.used / cand.total) * 100;
    if (p == null && typeof cand.used_tokens === "number" && typeof cand.max_tokens === "number" && cand.max_tokens > 0) p = (cand.used_tokens / cand.max_tokens) * 100;
    if (typeof p === "number" && Number.isFinite(p)) {
      const n = Math.round(p);
      return { kind: "context", text: `ctx ${n}%`, percent: n, warn: n >= 80 };
    }
    if (typeof cand.text === "string" && cand.text.trim()) return { kind: "context", text: cand.text.trim(), warn: Boolean(cand.warn) };
  }
  return null;
}

async function statusAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  let model = null, effort = null, context = null;
  if (found.path) {
    const lines = readTailLines(found.path, 512 * 1024);
    for (let i = lines.length - 1; i >= 0 && (!model || !effort || !context); i--) {
      const o = parseJsonLine(lines[i]);
      if (!o) continue;
      if (!model) {
        const cands = [o.message?.model, o.payload?.model, o.model, o.modelId, o.model_id, o.payload?.model_id, o.message?.modelId];
        for (const m of cands) if (typeof m === "string" && m && !m.startsWith("<")) { model = m; break; }
      }
      if (!effort) {
        const cands = [o.effort, o.reasoning_effort, o.reasoningEffort, o.effortLevel, o.effort_level, o.thinkingLevel, o.thinking_level, o.payload?.effort, o.payload?.reasoning_effort, o.message?.effort, o.message?.thinking_level];
        for (const e of cands) {
          if (typeof e === "string" && e.trim()) { effort = e.trim(); break; }
          if (typeof e === "number" && Number.isFinite(e)) { effort = String(e); break; }
        }
      }
      if (!context) context = contextTag(o);
    }
  }
  const tags = [];
  if (model) tags.push({ kind: "model", text: model, warn: false });
  if (effort) tags.push({ kind: "effort", text: effort, warn: false });
  if (context) tags.push(context);
  ctx.emit({ type: "status", agent: found.kind, source: tags.length ? "log" : "none", tags });
  return null;
}

// ── commands ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const PI_THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const CLAUDE_MODELS = [
  ["claude-fable-5-2", "Fable 5.2"], ["claude-opus-5-5", "Opus 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-5-5", "Haiku 5.5"], ["claude-fable-5-1", "Fable 5.1"], ["default", "The recommended model"],
  ["fable", "The latest Fable"], ["opus", "The latest Opus"], ["sonnet", "The latest Sonnet"], ["haiku", "The latest Haiku"],
];
const AGY_MODELS = [
  ["gemini-4-argon-low", "Gemini 4 Argon (Low)"], ["gemini-4-argon-medium", "Gemini 4 Argon (Medium)"], ["gemini-4-argon-high", "Gemini 4 Argon (High)"],
  ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"], ["gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)"], ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"], ["claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"], ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"],
  ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"], ["claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)"], ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"],
  ["gpt-120b-medium", "GPT-OSS 120B (Medium)"],
];
const b = (name, description, hint, args, screen) => ({ name, description, hint, args, screen });

const CLAUDE = [
  b("add-dir", "Add a working directory", "<path>", [], true),
  b("batch", "Plan a large change; background agents each open a PR", "<instruction>", [], false),
  b("branch", "Create a branch of the current conversation at this point", "[name]", [], true),
  b("btw", "Ask a side question without interrupting Claude", "[question]", [], true),
  b("cd", "Move this session to a new working directory", "<path>", [], true),
  b("clear", "Start a new session with empty context; previous session stays on disk (resumable with /resume)", "[name]", [], false),
  b("code-review", "Review the current diff or a PR for bugs and cleanups (also /review)", "", [], false),
  b("compact", "Free up context by summarizing the conversation so far", "[instructions]", [], false),
  b("config", "Open settings (also /settings)", "[key=value]", [], true),
  b("context", "Show what fills the context", "[all]", [], false),
  b("debug", "Turn on debug logging and investigate problems", "[issue description]", [], false),
  b("diff", "View uncommitted changes and per-turn diffs", "", [], true),
  b("doctor", "Health-check your setup and fix issues (also /checkup)", "[prompt-audit [<path>]]", [], false),
  b("effort", "Set the model's effort level", "low|medium|high|xhigh|max", EFFORTS, true),
  b("export", "Export this session to a file or clipboard", "[file]", [], true),
  b("fewer-permission-prompts", "Pre-approve safe read-only commands based on your usage", "", [], false),
  b("goal", "Set a goal Claude checks before stopping", "[<condition> | clear]", [], true),
  b("help", "Show help and available commands", "", [], true),
  b("hooks", "View hook configurations for tool events", "", [], true),
  b("init", "Initialize a new CLAUDE.md file with codebase documentation", "", [], false),
  b("mcp", "Manage MCP servers", "[reconnect|enable|disable [<server>|all]]", [], true),
  b("memory", "Edit CLAUDE.md files and memory settings", "", [], true),
  b("model", "Set the AI model for Claude Code", "<model>", [], true),
  b("permissions", "Manage allow and deny tool permission rules (also /allowed-tools)", "", [], true),
  b("plan", "Turn on plan mode or view the plan", "[open|<description>]", [], true),
  b("plugin", "Manage Claude Code plugins (also /plugins, /marketplace)", "", [], true),
  b("recap", "Generate a one-line session recap now", "", [], false),
  b("release-notes", "View release notes", "", [], true),
  b("reload-plugins", "Activate pending plugin changes in the current session", "[--force]", [], false),
  b("reload-skills", "Pick up skills added or changed on disk during this session", "", [], false),
  b("rename", "Rename the current conversation", "[name]", [], true),
  b("resume", "Resume a previous session (also /continue)", "[session]", [], true),
  b("rewind", "Restore earlier code, conversation, or both (also /checkpoint, /undo)", "", [], true),
  b("security-review", "Complete a security review of the pending changes on the current branch", "", [], false),
  b("simplify", "Clean up the changed code without changing behavior", "[<target>]", [], false),
  b("skills", "List available skills", "", [], true),
  b("status", "Show version, account, model, MCP servers, and setup warnings", "", [], true),
  b("tasks", "View and manage everything running in the background (also /bashes)", "", [], true),
  b("update-config", "Change settings: hooks, permissions, environment variables", "", [], false),
  b("usage", "Show session cost, plan usage, and activity stats (also /cost, /stats)", "", [], true),
  b("verify", "Try your change and report if it works", "", [], false),
];

const CODEX = [
  b("agents", "Open the agent command center", "", [], true),
  b("cd", "Change the current working directory", "<path>", [], false),
  b("clear", "Clear the terminal and start a new chat", "", [], false),
  b("compact", "Summarize conversation to prevent hitting the context limit", "", [], false),
  b("config", "Configure Codex preferences", "", [], true),
  b("copy", "Copy the last response or part of it", "", [], true),
  b("diff", "Show git diff (including untracked files)", "", [], false),
  b("export", "Export the conversation as markdown", "[file]", [], true),
  b("fork", "Fork the current chat", "", [], false),
  b("goal", "Set or view the goal for a long-running task", "[goal]", [], true),
  b("hooks", "View and manage lifecycle hooks", "", [], false),
  b("init", "Create an AGENTS.md file with instructions for Codex", "", [], false),
  b("mcp", "List MCP tools", "[verbose]", [], false),
  b("memories", "Configure memory use and generation", "", [], true),
  b("model", "Choose what model and reasoning effort to use", "", [], true),
  b("new", "Start a new chat during a conversation", "", [], false),
  b("permissions", "Choose what Codex is allowed to do", "", [], true),
  b("plan", "Switch to Plan mode", "", [], false),
  b("presets", "Run or save reusable prompts and slash commands", "", [], true),
  b("ps", "List background terminals", "", [], false),
  b("pwd", "Show the current working directory", "", [], false),
  b("recap", "Summarize the current conversation now", "", [], false),
  b("rename", "Rename the current thread", "<name>", [], true),
  b("resume", "Resume a saved chat", "", [], true),
  b("review", "Review my current changes and find issues", "[instructions]", [], true),
  b("side", "Start a side conversation (also /btw)", "[question]", [], true),
  b("skills", "Use skills to improve how Codex performs specific tasks", "", [], true),
  b("status", "Show current session configuration and token usage", "", [], false),
  b("stop", "Stop all background terminals (also /clean)", "", [], false),
  b("subagents", "Switch between this session's subagents", "", [], true),
  b("usage", "View account usage or use a usage limit reset", "", [], true),
  b("warnings", "View retained warnings and diagnostic details", "", [], true),
];

const PI = [
  b("changelog", "Show changelog entries", "", [], false),
  b("clone", "Duplicate the current session at the current position", "", [], false),
  b("compact", "Manually compact the session context", "[instructions]", [], false),
  b("copy", "Copy last agent message to clipboard", "", [], false),
  b("export", "Export session (HTML default, or specify path: .html/.jsonl)", "[path]", [], false),
  b("fork", "Create a new fork from a previous user message", "", [], true),
  b("hotkeys", "Show all keyboard shortcuts", "", [], false),
  b("import", "Import and resume a session from a JSONL file", "<path>", [], false),
  b("model", "Select model (opens selector UI)", "[provider/model]", [], true),
  b("name", "Set session display name", "[name]", [], false),
  b("new", "Start a new session", "", [], false),
  b("reload", "Reload keybindings, extensions, skills, prompts, themes, and context files", "", [], false),
  b("resume", "Resume a different session", "", [], true),
  b("scoped-models", "Enable/disable models for Ctrl+P cycling", "", [], true),
  b("session", "Show session info and stats", "", [], false),
  b("settings", "Open settings menu", "", [], true),
  b("thinking", "Set thinking level", "[level]", PI_THINKING, true),
  b("tree", "Navigate session tree (switch branches)", "", [], true),
  b("trust", "Save project trust decision for future sessions", "", [], true),
];

const AGY = [
  b("add-dir", "Add a directory to the workspace", "<path>", [], false),
  b("agents", "List available custom agents", "", [], false),
  b("artifact", "View and review artifacts", "", [], true),
  b("btw", "Ask a side question without interrupting the current task", "<question>", [], false),
  b("changelog", "Show release notes and changes", "", [], false),
  b("clear", "Clear conversation and start a new one (also /new)", "", [], false),
  b("codesearch", "Search code in the workspace (also /cs)", "<query>", [], false),
  b("compact", "Compact the conversation now", "", [], false),
  b("config", "Open settings panel (also /settings)", "", [], true),
  b("context", "Visualize current context usage", "", [], true),
  b("copy", "Copy the last planner response to the clipboard", "[n]", [], false),
  b("credits", "Show remaining G1 credits and purchase link", "", [], false),
  b("diff", "View uncommitted changes and per-turn diffs", "", [], true),
  b("effort", "Set the reasoning effort", "[level]", EFFORTS, true),
  b("fork", "Fork the current conversation", "[name]", [], false),
  b("goal", "Run until the specified goal is completely finished", "<goal>", [], false),
  b("help", "Show available commands and keybindings", "", [], true),
  b("hooks", "Manage hook configurations for tool events", "", [], true),
  b("keybindings", "Set custom keybindings", "", [], true),
  b("mcp", "Manage MCP servers", "", [], true),
  b("model", "Set a model, or run a single prompt on another model", "[model]", [], true),
  b("open", "Open a file or view opened/edited files", "<file_path>", [], true),
  b("permissions", "Manage tool permissions", "", [], true),
  b("plan", "Plan carefully before executing a task", "[task]", [], false),
  b("plugin", "Manage plugins", "", [], true),
  b("projects", "Create and edit projects", "", [], true),
  b("rename", "Rename the current conversation", "<name>", [], false),
  b("resume", "Browse and resume past conversations (also /switch)", "", [], true),
  b("rewind", "Rewind conversation to a previous message (also /undo)", "", [], true),
  b("skills", "List available skills", "", [], false),
  b("tasks", "View background tasks", "", [], true),
  b("usage", "View model quota usage (also /quota)", "", [], true),
];

const TABLES = { claude: CLAUDE, codex: CODEX, pi: PI, agy: AGY };

function clampDesc(s) {
  const t = String(s ?? "").trim();
  if (t.length <= 120) return t;
  return t.slice(0, 119).trimEnd() + "…";
}

function readJsonFile(p) {
  try {
    const st = statSync(p);
    if (st.size > 16 * 1024 * 1024) return null;
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function claudeLabel(id) {
  let wide = false;
  let base = id;
  if (base.endsWith("[1m]")) { base = base.slice(0, -4); wide = true; }
  if (!base.startsWith("claude-")) return "";
  const parts = base.slice(7).split("-");
  if (!parts.length) return "";
  const family = parts.shift();
  if (!family || !/^[A-Za-z]+$/.test(family)) return "";
  if (!parts.length || parts.some((v) => !/^\d{1,2}$/.test(v))) return "";
  let name = family[0].toUpperCase() + family.slice(1) + " " + parts.join(".");
  if (wide) name += " (1M context)";
  return name;
}

function piGlob(pattern, s) {
  const parts = String(pattern).split("*");
  if (parts.length === 1) return pattern === s;
  const first = parts[0], last = parts[parts.length - 1];
  if (!s.startsWith(first) || !s.endsWith(last) || s.length < first.length + last.length) return false;
  let rest = s.slice(first.length, s.length - last.length);
  for (const mid of parts.slice(1, -1)) {
    const i = rest.indexOf(mid);
    if (i < 0) return false;
    rest = rest.slice(i + mid.length);
  }
  return true;
}

function modelArgList(kind, home) {
  const out = [];
  const seen = new Set();
  const add = (value, label = "") => {
    if (out.length >= 400) return;
    const v = String(value ?? "").trim();
    if (!v || /\s/.test(v) || seen.has(v)) return;
    seen.add(v);
    out.push(label ? { value: v, label: String(label).trim() } : { value: v });
  };
  if (kind === "claude") {
    for (const [v, label] of CLAUDE_MODELS) add(v, label);
    const s = readJsonFile(join(home, ".claude", "settings.json"));
    if (s && typeof s === "object") {
      if (s.modelSettings && typeof s.modelSettings === "object") for (const id of Object.keys(s.modelSettings)) add(id, claudeLabel(id));
      if (Array.isArray(s.availableModels)) for (const id of s.availableModels) if (typeof id === "string") add(id, claudeLabel(id));
    }
    const extra = readJsonFile(join(home, ".claude.json"));
    if (extra && Array.isArray(extra.additionalModelOptionsCache)) {
      for (const o of extra.additionalModelOptionsCache) {
        if (!o || typeof o !== "object" || typeof o.value !== "string") continue;
        const d = typeof o.description === "string" ? o.description.split(" · ")[0] : "";
        add(o.value, d || claudeLabel(o.value));
      }
    }
  } else if (kind === "codex") {
    const c = readJsonFile(join(home, ".codex", "models_cache.json"));
    const arr = Array.isArray(c?.models) ? c.models.filter((m) => m && m.visibility === "list") : [];
    arr.sort((a, bb) => (Number.isFinite(a.priority) ? a.priority : 1e9) - (Number.isFinite(bb.priority) ? bb.priority : 1e9));
    for (const m of arr) if (typeof m.slug === "string") add(m.slug, typeof m.display_name === "string" ? m.display_name : "");
  } else if (kind === "pi") {
    const agent = join(home, ".pi", "agent");
    const custom = readJsonFile(join(agent, "models.json"));
    const store = readJsonFile(join(agent, "models-store.json")) || {};
    const auth = readJsonFile(join(agent, "auth.json"));
    const keyed = new Set(auth && typeof auth === "object" ? Object.keys(auth) : []);
    const provs = custom && typeof custom.providers === "object" ? custom.providers : {};
    for (const [n, p] of Object.entries(provs)) if (p && typeof p.apiKey === "string" && p.apiKey) keyed.add(n);
    const settings = readJsonFile(join(agent, "settings.json"));
    const enabled = Array.isArray(settings?.enabledModels) ? settings.enabledModels.filter((x) => typeof x === "string").map((p) => p.split(":")[0]) : [];
    for (const p of [...keyed].sort()) {
      const srcs = [store?.[p]?.models, provs?.[p]?.models];
      for (const src of srcs) {
        if (!Array.isArray(src)) continue;
        for (const m of src) {
          if (!m || typeof m.id !== "string") continue;
          const value = `${p}/${m.id}`;
          if (!enabled.length || enabled.some((e) => piGlob(e, value) || piGlob(e, m.id))) add(value, typeof m.name === "string" ? m.name : "");
        }
      }
    }
  } else if (kind === "agy") {
    for (const [v, label] of AGY_MODELS) add(v, label);
  }
  return out;
}

function resolveBuiltins(kind, home) {
  const table = TABLES[kind] || [];
  return table.map((bi) => {
    let args = bi.args.map((a) => ({ value: String(a), label: "" }));
    if (bi.name === "model") args = modelArgList(kind, home);
    const hint = !bi.hint && args.length ? "<model>" : bi.hint;
    const takesValue = hint.length > 0 || args.length > 0;
    return { b: bi, hint, args, takesValue };
  });
}

function screensOf(kind, home) {
  return resolveBuiltins(kind, home).filter((r) => r.b.screen && !r.takesValue).map((r) => r.b.name).sort();
}

function opensScreen(kind, text, home) {
  const m = /^\/(\S+)$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const r = resolveBuiltins(kind, home).find((x) => x.b.screen && x.b.name === m[1]);
  if (!r) return null;
  const example = r.args.length ? r.args[0].value : r.hint;
  if (r.takesValue) return `/${r.b.name} opens a menu in the terminal. Add a value, like /${r.b.name} ${example}.`;
  return `/${r.b.name} opens a screen in the terminal. Use it there.`;
}

function readMd(p) {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > 256 * 1024) return { front: [], body: "" };
  } catch { return { front: [], body: "" }; }
  const text = readFileSync(p, "utf8");
  const lines = text.split(/\r?\n/);
  if ((lines[0] ?? "").trim() === "---") {
    const front = [];
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---") return { front, body: lines.slice(i + 1).join("\n") };
      front.push(lines[i]);
    }
    return { front: [], body: text };
  }
  return { front: [], body: text };
}
function mdField(front, key) {
  for (const l of front) {
    const i = l.indexOf(":");
    if (i < 0) continue;
    if (l.slice(0, i).trim() !== key) continue;
    const v = l.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (v) return v;
  }
  return undefined;
}
function firstLine(body) {
  for (const l of body.split(/\r?\n/)) {
    const t = l.trim().replace(/^#+/, "").trim();
    if (t) return t;
  }
  return "";
}

function commandsIn(dir, depthMax) {
  const out = [];
  const walk = [[dir, 0]];
  while (walk.length) {
    const [d, depth] = walk.pop();
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }).map((e) => join(d, e.name)).sort(); } catch { continue; }
    for (const p of entries) {
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (depth < depthMax) walk.push([p, depth + 1]);
      } else if (extname(p).toLowerCase() === ".md") {
        const stem = basename(p).slice(0, -3);
        if (!stem) continue;
        const { front, body } = readMd(p);
        const desc = mdField(front, "description") ?? firstLine(body);
        out.push({ name: stem, desc, hint: mdField(front, "argument-hint") ?? "" });
      }
    }
  }
  return out;
}

function skillsIn(dir, depth) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }).map((e) => join(dir, e.name)).filter((p) => { try { return statSync(p).isDirectory(); } catch { return false; } }).sort(); } catch { return []; }
  const out = [];
  for (const d of entries) {
    const f = join(d, "SKILL.md");
    let isFile = false;
    try { isFile = statSync(f).isFile(); } catch {}
    if (!isFile) {
      if (depth > 0) out.push(...skillsIn(d, depth - 1));
      continue;
    }
    const { front, body } = readMd(f);
    if (mdField(front, "user-invocable") === "false") continue;
    const name = mdField(front, "name") ?? basename(d);
    out.push({ name, desc: mdField(front, "description") ?? firstLine(body) });
  }
  return out;
}

function upToRepo(cwd) {
  const out = [];
  let d = pathResolve(cwd || ".");
  for (let i = 0; i < 20; i++) {
    out.push(d);
    if (existsSync(join(d, ".git"))) return out;
    const parent = dirname(d);
    if (parent === d) break;
    d = parent;
  }
  return [pathResolve(cwd || ".")];
}

function claudePlugins(claudeDir, cwd) {
  const installed = readJsonFile(join(claudeDir, "plugins", "installed_plugins.json"));
  if (!installed || typeof installed.plugins !== "object" || !installed.plugins) return [];
  const off = new Set();
  for (const s of [join(claudeDir, "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")]) {
    const v = readJsonFile(s);
    if (v && v.enabledPlugins && typeof v.enabledPlugins === "object") {
      for (const [k, val] of Object.entries(v.enabledPlugins)) {
        if (val === false) off.add(k); else off.delete(k);
      }
    }
  }
  const out = [];
  for (const key of Object.keys(installed.plugins).sort()) {
    if (off.has(key)) continue;
    const name = key.split("@")[0];
    const entries = Array.isArray(installed.plugins[key]) ? installed.plugins[key] : [];
    const here = entries.find((e) => {
      if (!e || typeof e !== "object") return false;
      const scope = typeof e.scope === "string" ? e.scope : "user";
      return scope === "user" || (typeof e.projectPath === "string" && normPath(e.projectPath) === normPath(cwd));
    });
    if (here && typeof here.installPath === "string") out.push([name, here.installPath]);
  }
  return out;
}

function piSkillCommands(agentDir) {
  const v = readJsonFile(join(agentDir, "settings.json"));
  return v?.enableSkillCommands !== false;
}

export function buildCommands(kind, home, cwd) {
  const out = [];
  const seen = new Set();
  const add = (name, desc, source, hint = "", opts = {}) => {
    if (out.length >= 500 || !name || name.length > 100 || !/^[A-Za-z0-9\-_.:]+$/.test(name) || seen.has(name)) return null;
    seen.add(name);
    const c = { name, description: clampDesc(desc), source };
    if (hint) c.hint = clampDesc(hint);
    if (opts.args && opts.args.length) c.args = opts.args;
    if (opts.screen) c.screen = true;
    out.push(c);
    return c;
  };
  const builtins = () => {
    for (const r of resolveBuiltins(kind, home)) {
      if (r.b.screen && !r.takesValue) { seen.add(r.b.name); continue; }
      add(r.b.name, r.b.description, "builtin", r.hint, { args: r.args, screen: r.b.screen });
    }
  };
  const safeCwd = cwd || ".";
  if (kind === "claude") {
    builtins();
    for (const [dir, source] of [[join(safeCwd, ".claude", "commands"), "project"], [join(home, ".claude", "commands"), "user"]]) {
      for (const c of commandsIn(dir, 3)) add(c.name, c.desc, source, c.hint);
    }
    for (const dir of [join(safeCwd, ".claude", "skills"), join(home, ".claude", "skills")]) {
      for (const s of skillsIn(dir, 0)) add(s.name, s.desc, "skill");
    }
    for (const [plugin, p] of claudePlugins(join(home, ".claude"), safeCwd)) {
      for (const c of commandsIn(join(p, "commands"), 3)) add(`${plugin}:${c.name}`, c.desc, "plugin", c.hint);
      for (const s of skillsIn(join(p, "skills"), 0)) add(`${plugin}:${s.name}`, s.desc, "plugin");
    }
  } else if (kind === "codex") {
    builtins();
  } else if (kind === "pi") {
    builtins();
    const agent = join(home, ".pi", "agent");
    for (const c of commandsIn(join(agent, "prompts"), 0)) add(c.name, c.desc, "user", c.hint);
    if (piSkillCommands(agent)) {
      const dirs = [join(safeCwd, ".pi", "skills")];
      for (const d of upToRepo(safeCwd)) dirs.push(join(d, ".agents", "skills"));
      dirs.push(join(agent, "skills"), join(home, ".agents", "skills"));
      for (const d of dirs) for (const s of skillsIn(d, 3)) add(`skill:${s.name}`, s.desc, "skill");
    }
  } else if (kind === "agy") {
    builtins();
    for (const d of [join(home, ".gemini", "skills"), join(home, ".gemini", "antigravity", "skills")]) {
      for (const s of skillsIn(d, 0)) add(s.name, s.desc, "skill");
    }
  }
  out.sort((a, bb) => a.name.localeCompare(bb.name));
  return out;
}

async function commandsAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  const home = homeDir(ctx.env);
  const kind = found.kind;
  const list = TABLES[kind] ? buildCommands(kind, home, found.cwd) : [];
  const screens = TABLES[kind] ? screensOf(kind, home) : [];
  ctx.emit({ type: "commands", agent: kind, commands: list, screens });
  return null;
}

// ── screen: boxes, approval, questions ───────────────────────────────────────────────────────────────────────────────────
function linesOfScreen(s) {
  return String(s ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
}
function trimWs(s) {
  return String(s ?? "").replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, "");
}
function isRuleLine(l) {
  const t = trimWs(l);
  return t.length >= 10 && /^─+$/.test(t);
}
function isCountdownLine(l) {
  return l.startsWith("⚠") && /\b\d{1,2}:\d{2}\b/.test(l);
}

function screenBox(screen) {
  const raw = linesOfScreen(screen);
  let ask = -1;
  for (let i = raw.length - 1; i >= 0; i--) if (raw[i].includes("Do you want")) { ask = i; break; }
  if (ask < 0) return null;
  // question picker has footer markers and no approval options
  if (raw.some((l) => l.includes("Enter to select") && l.includes("navigate"))) return null;
  let rule = -1;
  for (let i = ask - 1; i >= 0; i--) if (trimWs(raw[i]).startsWith("─")) { rule = i; break; }
  const top = rule >= 0 ? rule + 1 : 0;
  let end = ask;
  while (end + 1 < raw.length && trimWs(raw[end + 1]) !== "" && !trimWs(raw[end + 1]).startsWith("Esc to cancel")) end++;
  const bx = [];
  for (let i = top; i <= end; i++) {
    let t = trimWs(raw[i]);
    if (t.startsWith("❯")) t = trimWs(t.slice(1));
    if (!t || t.startsWith("Tip:") || isCountdownLine(t)) continue;
    if (/^[✻✽✶✳✢·•]\s/.test(t) && !t.startsWith("• ")) continue;
    if (t.includes("Working…") || t.includes("Working...")) continue;
    bx.push(t);
  }
  if (!bx.length) return null;
  const header = bx[0];
  if (bx[bx.length - 1] === header) return null;
  let askAt = -1;
  for (let i = bx.length - 1; i >= 0; i--) if (bx[i].includes("Do you want")) { askAt = i; break; }
  if (askAt < 0) askAt = bx.length;
  const body = askAt >= 1 ? bx.slice(1, askAt) : [];
  let cmdLines;
  const ruleIdx = body.map((l, i) => (l.startsWith("╌") ? i : -1)).filter((i) => i >= 0);
  if (ruleIdx.length >= 2) cmdLines = body.slice(ruleIdx[0] + 1, ruleIdx[1]);
  else if (ruleIdx.length === 1) cmdLines = body.slice(ruleIdx[0] + 1).filter((l) => !l.startsWith("╌"));
  else cmdLines = body.filter((l) => !l.startsWith("╌"));
  const ungutter = (l) => (l.startsWith("│") ? trimWs(l.slice(1)) : l);
  if (rule < 0 && (header.startsWith("│") || body.filter((l) => l.startsWith("╌")).length === 1)) {
    return { header: "", tool: "", command: "", lines: bx, clipped: true, id: screenPromptId("", bx) };
  }
  const command = cmdLines.map(ungutter).join("\n");
  const tool = header.split(/\s+/).filter(Boolean)[0] ?? "";
  return { header, tool, command, lines: bx, clipped: false, id: screenPromptId(tool, bx) };
}

function screenPromptId(tool, lines) {
  return "screen-" + fnv1a(`tool:${tool}\n${lines.join("\n")}`);
}

function screenShowsPrompt(screen) {
  if (screen.includes("Chat about this") || screen.includes("Type something")) return false;
  const ls = linesOfScreen(screen).map((l) => l.replace(/^[│|┃ \t]+|[│|┃ \t]+$/g, ""));
  const yesRe = /^(?:❯\s*)?1\.\s+Yes\b/;
  for (let i = 0; i < ls.length; i++) {
    if (!ls[i].startsWith("Do you want")) continue;
    let end = -1;
    for (let j = i; j < Math.min(i + 3, ls.length); j++) if (ls[j].endsWith("?")) { end = j; break; }
    if (end < 0) continue;
    const next = ls.slice(end + 1).filter((x) => x !== "").slice(0, 3);
    if (next.some((x) => yesRe.test(x))) return true;
  }
  return false;
}

function detectScreenApproval(screen) {
  if (!screenShowsPrompt(screen)) return null;
  const b = screenBox(screen);
  if (!b) return null;
  return b;
}

function detectScreenQuestion(screen, agentKind = "claude") {
  const raw = linesOfScreen(screen);
  if (!raw.some((l) => /(?:Enter to select|Esc to cancel|Esc Skip)/i.test(l))) return null;
  const optIdx = [];
  let firstOpt = -1;
  for (let i = 0; i < raw.length; i++) {
    const m = /^\s*(?:❯\s*)?(\d+)\.\s+(.*)$/.exec(raw[i]);
    if (m) { optIdx.push({ i, n: Number(m[1]), rest: m[2], indent: raw[i].length - raw[i].trimStart().length }); if (firstOpt < 0) firstOpt = i; }
  }
  if (!optIdx.length) return null;
  let qText = "";
  let header = "";
  for (let i = firstOpt - 1; i >= 0; i--) {
    const t = trimWs(raw[i]);
    if (!t || t.startsWith("─")) continue;
    if (!qText && t.endsWith("?")) { qText = t; continue; }
    if (qText && !header) {
      const hm = /^[☐✔✓]\s*(.+)$/.exec(t);
      if (hm) header = trimWs(hm[1]);
      break;
    }
  }
  if (!qText) {
    for (let i = firstOpt - 1; i >= 0; i--) {
      const t = trimWs(raw[i]);
      if (t && !t.startsWith("─")) { qText = t.replace(/^[☐✔✓]\s*/, ""); break; }
    }
  }
  if (!qText) return null;
  if (!header) {
    for (let i = 0; i < firstOpt; i++) {
      const hm = /^[☐✔✓]\s*(.+)$/.exec(trimWs(raw[i]));
      if (hm) { header = trimWs(hm[1]); break; }
    }
  }
  if (!header) {
    for (const l of raw) {
      const tabs = l.split(/\s{2,}/).map((x) => x.replace(/^[←→✔☐✓\s]+/, "").replace(/[←→\s]+$/, "")).filter(Boolean);
      if (tabs.some((t) => /^[☐✔✓]/.test(t)) && tabs.length >= 2) {
        const cand = tabs.find((t) => /^[☐✔✓]/.test(t));
        if (cand) { header = trimWs(cand.replace(/^[☐✔✓]\s*/, "")); break; }
      }
    }
  }
  const options = [];
  for (let k = 0; k < optIdx.length; k++) {
    const cur = optIdx[k];
    let label = trimWs(cur.rest);
    if (/^(Type something\.?|Chat about this|Other)$/i.test(label)) continue;
    let recommended = false;
    for (const suf of ["(Recommended)", "\uff08Recommended\uff09", "\uff08\u5efa\u8b70\uff09", "(\u5efa\u8b70)", "\uff08\u63a8\u85a6\uff09", "(\u63a8\u85a6)"]) {
      if (label.endsWith(suf)) { label = trimWs(label.slice(0, -suf.length)); recommended = true; break; }
    }
    const details = [];
    const nextI = k + 1 < optIdx.length ? optIdx[k + 1].i : raw.length;
    for (let j = cur.i + 1; j < nextI; j++) {
      const line = raw[j];
      if (!line.trim()) continue;
      if (isRuleLine(line)) break;
      if (/^\s*(?:Enter to select|Esc to cancel|Tab\/Arrow)/i.test(line)) break;
      const ind = line.length - line.trimStart().length;
      if (ind > cur.indent) details.push(trimWs(line));
      else if (details.length) break;
    }
    options.push({ label, detail: details.join(" "), recommended });
  }
  if (!options.length) return null;
  const sig = `q:${header}\n${qText}\n${options.map((o) => `${o.label}|${o.detail}|${o.recommended}`).join("\n")}`;
  const id = "screen-" + fnv1a(sig);
  return {
    toolUseId: id, agent: agentKind, delivery: "picker", state: "pending",
    questions: [{ id: qText, header, text: qText, multi: false, options }],
  };
}

function readLogItems(found) {
  if (!found.path) return [];
  try {
    const r = readRange(found.path, null, 2 * 1024 * 1024);
    const res = parseConversation(r.lines, r.offsets);
    return res.items;
  } catch {
    return [];
  }
}

function pendingLogQuestion(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "question" && it.question && it.question.state === "pending") return it.question;
  }
  return null;
}

const CLAIM_TTL_MS = 60000;
const ANSWERED_LOCK_MESSAGE = "Another approval is in progress for this terminal. Try again.";

function terminalBaseDir(ctx) {
  if (ctx.cachePath) return dirname(ctx.cachePath);
  return join(tmpdir(), "loomr-modfeed");
}
function answeredDir(ctx) {
  return join(terminalBaseDir(ctx), "answered");
}
function terminalLockPath(ctx, terminal) {
  return join(answeredDir(ctx), fnv1a(terminal) + ".lock");
}
function claimPath(ctx, terminal, request) {
  return join(answeredDir(ctx), fnv1a(`${terminal}:${request}`) + ".json");
}
function writeClaimFile(p, data) {
  if (!p) return false;
  try {
    mkdirSync(dirname(p), { recursive: true });
    const tmp = p + "." + process.pid + "." + Math.random().toString(36).slice(2, 8) + ".tmp";
    writeFileSync(tmp, JSON.stringify(data), "utf8");
    atomicReplace(tmp, p);
    return true;
  } catch {
    return false;
  }
}
function writeClaim(p, extra) {
  if (!p) return false;
  return writeClaimFile(p, { at: Date.now(), ...extra });
}
function updateClaim(p, patch) {
  if (!p) return;
  let cur = {};
  try { cur = JSON.parse(readFileSync(p, "utf8")); } catch {}
  if (!cur || typeof cur !== "object" || Array.isArray(cur)) cur = {};
  writeClaimFile(p, { ...cur, ...patch, at: typeof cur.at === "number" ? cur.at : Date.now() });
}
function removeClaim(p) {
  if (!p) return;
  try { unlinkSync(p); } catch {}
}
function terminalClaimFiles(ctx, terminal) {
  const dir = answeredDir(ctx);
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.endsWith(".tmp")) continue;
    const p = join(dir, name);
    try {
      const claim = JSON.parse(readFileSync(p, "utf8"));
      if (claim && typeof claim === "object" && claim.terminal === terminal) out.push({ path: p, claim });
    } catch {}
  }
  return out;
}
function claimMatchesApproval(claim, approval) {
  if (!claim || !approval) return false;
  if (claim.request && claim.request === approval.id) return true;
  const hasIdentity = Boolean(claim.tool || claim.command);
  return hasIdentity && claim.tool === approval.tool && claim.command === approval.command;
}
// A successful screen read releases claims when no approval box or another command is shown.
// A failed read keeps them. An unconfirmed claim lasts while the agent stays blocked.
function pruneTerminalClaims(ctx, terminal, screenResult, approval) {
  if (!screenResult || !screenResult.ok) return;
  const now = Date.now();
  for (const { path, claim } of terminalClaimFiles(ctx, terminal)) {
    const matches = approval && claimMatchesApproval(claim, approval);
    if (claim.status === "unconfirmed") {
      if (!matches) removeClaim(path);
      continue;
    }
    const age = now - (Number.isFinite(claim.at) ? claim.at : 0);
    if (!matches || age >= CLAIM_TTL_MS) removeClaim(path);
  }
}
function findActiveClaim(ctx, terminal, approval, screenResult) {
  pruneTerminalClaims(ctx, terminal, screenResult, approval);
  const now = Date.now();
  for (const { claim } of terminalClaimFiles(ctx, terminal)) {
    if (!claimMatchesApproval(claim, approval)) continue;
    if (claim.status === "unconfirmed") {
      if (!screenResult || !screenResult.ok || approval) return claim;
      continue;
    }
    const age = now - (Number.isFinite(claim.at) ? claim.at : 0);
    if (age < CLAIM_TTL_MS) return claim;
  }
  return null;
}

const BLOCKED_COMMA_OPTION = "Option \"%s\" contains a comma that the terminal's question screen cannot show.";
const BLOCKED_MARK_OPTION = "Option \"%s\" contains a mark that the terminal's question screen cannot show.";
const BLOCKED_ARROW_OPTION = "Option \"%s\" contains an arrow that the terminal's question screen cannot show.";
const BLOCKED_DUP_OPTION = "Two options are both named \"%s\"; the terminal's question screen cannot tell them apart.";
const BLOCKED_OWN_COMMA = "Your own answer to question %d contains a comma that the terminal's question screen cannot show.";
const BLOCKED_OWN_MARK = "Your own answer to question %d contains a mark that the terminal's question screen cannot show.";
const BLOCKED_OWN_ARROW = "Your own answer to question %d contains an arrow that the terminal's question screen cannot show.";
const BLOCKED_OWN_NEWLINE = "Your own answer to question %d has a line break that the terminal's question screen cannot show.";
const BLOCKED_OWN_CONTROL = "Your own answer to question %d has a control character that the terminal's question screen cannot show.";
const fmtReason = (template, value) => template.replace("%s", String(value)).replace("%d", String(value));

function questionBlockedReason(q, answers = null) {
  if (!q || q.agent !== "claude" || (q.delivery || "picker") === "message") return null;
  const qs = Array.isArray(q.questions) ? q.questions : [];
  for (const question of qs) {
    const seen = new Set();
    for (const o of Array.isArray(question?.options) ? question.options : []) {
      const label = String(o?.label ?? "");
      if (label.includes(",")) return fmtReason(BLOCKED_COMMA_OPTION, label);
      if (label.includes("\u25cf")) return fmtReason(BLOCKED_MARK_OPTION, label);
      if (label.includes("\u2192")) return fmtReason(BLOCKED_ARROW_OPTION, label);
      const key = label.trim();
      if (seen.has(key)) return fmtReason(BLOCKED_DUP_OPTION, label);
      seen.add(key);
    }
  }
  if (Array.isArray(answers)) {
    for (let i = 0; i < answers.length; i++) {
      const other = answers[i]?.other;
      if (typeof other !== "string" || other.length === 0) continue;
      if (other.includes(",")) return fmtReason(BLOCKED_OWN_COMMA, i + 1);
      if (other.includes("\u25cf")) return fmtReason(BLOCKED_OWN_MARK, i + 1);
      if (other.includes("\u2192")) return fmtReason(BLOCKED_OWN_ARROW, i + 1);
      if (/[\r\n]/.test(other)) return fmtReason(BLOCKED_OWN_NEWLINE, i + 1);
      if (/[\u0000-\u001f\u007f]/.test(other)) return fmtReason(BLOCKED_OWN_CONTROL, i + 1);
    }
  }
  return null;
}

function normalizeQuestionObject(o, fallbackAgent) {
  if (!o || typeof o !== "object" || Array.isArray(o) || !Array.isArray(o.questions) || !o.questions.length) return null;
  return {
    toolUseId: typeof o.toolUseId === "string" ? o.toolUseId : "",
    agent: typeof o.agent === "string" ? o.agent : (fallbackAgent || "claude"),
    delivery: typeof o.delivery === "string" ? o.delivery : "picker",
    state: typeof o.state === "string" ? o.state : "pending",
    questions: o.questions.filter((x) => x && typeof x === "object").map((x) => ({
      id: String(x.id ?? x.text ?? ""),
      header: String(x.header ?? ""),
      text: String(x.text ?? ""),
      multi: Boolean(x.multi),
      options: Array.isArray(x.options) ? x.options.filter((opt) => opt && typeof opt === "object").map((opt) => ({
        label: String(opt.label ?? ""),
        detail: String(opt.detail ?? ""),
        recommended: Boolean(opt.recommended),
      })) : [],
    })),
  };
}

function matchingLogQuestionIndex(screenQ, logQ) {
  const sq = screenQ?.questions?.[0];
  if (!sq) return -1;
  const sqText = String(sq.text ?? "").trim();
  const sqLabels = (sq.options || []).map((o) => String(o.label ?? "").trim());
  const qs = Array.isArray(logQ?.questions) ? logQ.questions : [];
  for (let i = 0; i < qs.length; i++) {
    const q = qs[i];
    const text = String(q.text ?? "").trim();
    const labels = (q.options || []).map((o) => String(o.label ?? "").trim());
    if (sqText === text && sqLabels.length === labels.length && sqLabels.every((l, j) => l === labels[j])) return i;
  }
  return -1;
}
function screenPickerMatchesLogQuestion(screenQ, logQ) {
  return matchingLogQuestionIndex(screenQ, logQ) >= 0;
}

function buildQuestionCard(q, { all = false, answers = null, visibleIndex = 0 } = {}) {
  const qs = Array.isArray(q.questions) ? q.questions : [];
  let shown = qs;
  let unread = 0;
  if (!all && qs.length > 1) {
    const idx = Math.min(Math.max(0, visibleIndex), qs.length - 1);
    shown = [qs[idx]];
    unread = qs.length - 1;
  }
  const visibleQ = { ...q, questions: shown };
  const card = {
    type: "card",
    kind: "question",
    request: q.toolUseId,
    question: serializeQuestion(visibleQ),
    unread,
  };
  if (unread === 0) {
    const reason = questionBlockedReason(q, answers);
    if (reason) card.blocked = reason;
  }
  return card;
}

async function cardAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  const screen = hcReadScreen(terminal.terminal, ctx.env);
  const all = ctx.has("--all");
  const answersRaw = ctx.opt("--answers");
  let answers = null;
  if (answersRaw != null) {
    answers = parseAnswers(answersRaw);
    if (!answers) throw new MfError("usage", "card --answers is not valid answers JSON");
  }
  const questionRaw = ctx.opt("--question");
  let suppliedQ = null;
  if (questionRaw != null) {
    let parsed = null;
    try { parsed = JSON.parse(questionRaw); } catch {}
    suppliedQ = normalizeQuestionObject(parsed, found.kind);
    if (!suppliedQ) throw new MfError("usage", "card --question is not a question");
  }
  let approval = null;
  if (screen.ok) {
    approval = detectScreenApproval(screen.text);
    if (approval) {
      const claim = findActiveClaim(ctx, terminal.terminal, approval, screen);
      const card = {
        type: "card", kind: "approval", request: approval.id,
        title: approval.clipped ? CLIPPED_TITLE : approval.header,
        command: cutText(approval.command, TEXT_CAP),
        tool: approval.tool,
      };
      if (claim) card.answered = true;
      ctx.emit(card);
      return null;
    }
    pruneTerminalClaims(ctx, terminal.terminal, screen, null);
  }
  if (suppliedQ) {
    ctx.emit(buildQuestionCard(suppliedQ, { all: true, answers }));
    return null;
  }
  const items = readLogItems(found);
  const q = pendingLogQuestion(items);
  if (q) {
    let visibleIndex = 0;
    if (screen.ok && q.questions.length > 1) {
      const sq = detectScreenQuestion(screen.text, found.kind);
      if (sq) {
        const idx = matchingLogQuestionIndex(sq, q);
        if (idx >= 0) visibleIndex = idx;
      }
    }
    ctx.emit(buildQuestionCard(q, { all, answers, visibleIndex }));
    return null;
  }
  if (screen.ok) {
    const sq = detectScreenQuestion(screen.text, found.kind);
    if (sq) {
      ctx.emit(buildQuestionCard(sq, { all, answers }));
      return null;
    }
  }
  ctx.emit({ type: "card" });
  return null;
}

async function approveAction(ctx) {
  const terminalRaw = ctx.opt("--terminal");
  const request = ctx.opt("--request");
  const allow = ctx.has("--allow");
  const deny = ctx.has("--deny");
  if (!request || allow === deny) throw new MfError("usage", "approve needs --request <id> and one of --allow, --deny");
  const terminal = parseTerminalArg(terminalRaw, ctx.home);
  await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  const changed = () => ctx.emit({ type: "done", result: "changed", message: "the approval on screen is not the one shown" });
  const screen = hcReadScreen(terminal.terminal, ctx.env);
  if (!screen.ok) { changed(); return null; }
  const approval = detectScreenApproval(screen.text);
  if (!approval || approval.id !== request) {
    pruneTerminalClaims(ctx, terminal.terminal, screen, approval);
    changed();
    return null;
  }
  const lock = await tryWithFileLock(terminalLockPath(ctx, terminal.terminal), async () => {
    // 1. Existing durable claim: same screen id or same tool+command, active/unexpired.
    const active = findActiveClaim(ctx, terminal.terminal, approval, screen);
    if (active) {
      ctx.emit({ type: "done", result: "answered", message: "this approval was already answered; waiting for the agent to move on" });
      return null;
    }
    // 2. Re-read the screen right before keys, confirming the same prompt is still on screen.
    const again = hcReadScreen(terminal.terminal, ctx.env);
    const nowApproval = again.ok ? detectScreenApproval(again.text) : null;
    if (!again.ok || !nowApproval || nowApproval.id !== request) {
      if (again.ok) pruneTerminalClaims(ctx, terminal.terminal, again, nowApproval);
      changed();
      return null;
    }
    // 3. Write the durable claim atomically BEFORE sending the key.
    const claim = claimPath(ctx, terminal.terminal, request);
    const claimed = writeClaim(claim, {
      terminal: terminal.terminal, request: nowApproval.id, tool: nowApproval.tool, command: nowApproval.command, status: "pending",
    });
    if (!claimed) {
      ctx.emit({ type: "done", result: "failed", message: "the approval could not be recorded" });
      return null;
    }
    // 4. Send the key.
    const keys = allow ? ["1"] : ["esc"];
    const res = spawnHc(["keys", terminal.terminal, ...keys], ctx.env, { timeout: 25000 });
    if (res.code === 0) {
      updateClaim(claim, { status: "sent" });
      ctx.emit({ type: "done", result: "sent" });
    } else {
      const timedOut = Boolean(res.error && (res.error.code === "ETIMEDOUT" || /timed?\s*out|ETIMEDOUT/i.test(String(res.error.message ?? ""))));
      if (timedOut) {
        updateClaim(claim, { status: "unconfirmed" });
        ctx.emit({ type: "done", result: "unconfirmed", message: "herdr-core did not answer in time" });
      } else {
        removeClaim(claim);
        ctx.emit({ type: "done", result: "failed", message: "herdr-core did not take the keys" });
      }
    }
    return null;
  });
  if (!lock.acquired) {
    ctx.emit({ type: "done", result: "busy", message: ANSWERED_LOCK_MESSAGE });
    return null;
  }
  return null;
}

function parseAnswers(raw) {
  let v;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const o of v) {
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    let picks = [];
    if (o.picks != null) {
      if (!Array.isArray(o.picks)) return null;
      for (const x of o.picks) {
        if (typeof x !== "number" || !Number.isInteger(x)) return null;
        picks.push(x);
      }
    }
    let other;
    if (o.other != null) {
      if (typeof o.other !== "string") return null;
      other = o.other;
    }
    out.push({ picks, other });
  }
  return out;
}

async function answerAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const request = ctx.opt("--request");
  const answers = ctx.opt("--answers") != null ? parseAnswers(ctx.opt("--answers")) : null;
  if (!request || !answers) throw new MfError("usage", "answer needs --request <id> and --answers <json>");
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  const screen = hcReadScreen(terminal.terminal, ctx.env);
  const changed = () => ctx.emit({ type: "done", result: "changed", message: "the question on screen is not the one shown" });
  let q = null;
  let source = null; // "screen" | "log-message" | "log-picker"
  let logQ = null;
  let sq = null;
  if (screen.ok) {
    const approval = detectScreenApproval(screen.text);
    if (approval) { changed(); return null; }
    sq = detectScreenQuestion(screen.text, found.kind);
    if (sq && sq.toolUseId === request) { q = sq; source = "screen"; }
  }
  if (!q) {
    const items = readLogItems(found);
    const lq = pendingLogQuestion(items);
    if (lq && lq.toolUseId === request) {
      if (lq.delivery === "message") {
        q = lq;
        source = "log-message";
      } else {
        // Picker-delivery log question: screen must prove the requested question is the active picker.
        if (!screen.ok || !sq || !screenPickerMatchesLogQuestion(sq, lq)) { changed(); return null; }
        q = lq;
        source = "log-picker";
        logQ = lq;
      }
    }
  }
  if (!q) { changed(); return null; }
  if (q.state !== "pending") {
    ctx.emit({ type: "done", result: "failed", message: "the question is not pending" });
    return null;
  }
  if (answers.length !== q.questions.length) {
    ctx.emit({ type: "done", result: "failed", message: `${answers.length} answers for ${q.questions.length} questions` });
    return null;
  }
  for (let k = 0; k < answers.length; k++) {
    const a = answers[k];
    const question = q.questions[k];
    const n = question.options.length;
    for (const p of a.picks) {
      if (p < 0 || p >= n) { ctx.emit({ type: "done", result: "failed", message: `question ${k + 1}: option out of range` }); return null; }
    }
    const other = trimWs(a.other ?? "");
    if (!a.picks.length && !other) { ctx.emit({ type: "done", result: "failed", message: `question ${k + 1}: no answer` }); return null; }
    if (!question.multi && a.picks.length > 1) { ctx.emit({ type: "done", result: "failed", message: `question ${k + 1}: one choice only` }); return null; }
  }
  // Shared pre-key blocked validation for hooked Claude question sets and own answers.
  if (source !== "log-message") {
    const blocked = questionBlockedReason(q, answers);
    if (blocked) { ctx.emit({ type: "done", result: "failed", message: blocked }); return null; }
  }
  for (let k = 0; k < answers.length; k++) {
    if (/[\r\n]/.test(answers[k].other ?? "")) { ctx.emit({ type: "done", result: "failed", message: `question ${k + 1}: line break in the text` }); return null; }
  }
  // Message delivery: compose the answer text and send it.
  if (source === "log-message") {
    const parts = q.questions.map((question, k) => {
      const a = answers[k];
      const picks = a.picks.slice().sort((x, y) => x - y).map((p) => question.options[p]?.label ?? "").filter(Boolean);
      const other = trimWs(a.other ?? "");
      const all = picks.concat(other ? [other] : []);
      return q.questions.length === 1 ? all.join(", ") : `${question.text}: ${all.join(", ")}`;
    });
    const text = parts.join("\n");
    if (hcSend(terminal.terminal, text, ctx.env)) ctx.emit({ type: "done", result: "sent" });
    else ctx.emit({ type: "done", result: "failed", message: "herdr-core did not take the text" });
    return null;
  }
  // Picker keys: both the initial check and this second screen read must prove the active picker.
  const second = hcReadScreen(terminal.terminal, ctx.env);
  if (!second.ok) { changed(); return null; }
  const sq2 = detectScreenQuestion(second.text, found.kind);
  if (source === "screen") {
    if (!sq2 || sq2.toolUseId !== request) { changed(); return null; }
  } else {
    if (!sq2 || !logQ || !screenPickerMatchesLogQuestion(sq2, logQ)) { changed(); return null; }
  }
  const keys = [];
  const sends = [];
  const multiple = q.questions.length > 1 || q.questions[q.questions.length - 1]?.multi;
  for (let k = 0; k < q.questions.length; k++) {
    const question = q.questions[k];
    const a = answers[k];
    const n = question.options.length;
    const other = trimWs(a.other ?? "");
    if (!question.multi) {
      if (other) {
        keys.push(String(n + 1));
        sends.push(other);
      } else {
        keys.push(String(a.picks[0] + 1));
      }
    } else {
      const sorted = a.picks.slice().sort((x, y) => x - y);
      for (const p of sorted) keys.push(String(p + 1));
      if (other) {
        keys.push(String(n + 1));
        for (let d = 0; d < n; d++) keys.push("Down");
        sends.push(other);
        keys.push("Tab", "Enter");
      } else {
        keys.push("Tab");
      }
    }
  }
  if (multiple) keys.push("1");
  let ok = true;
  if (keys.length) ok = hcKeys(terminal.terminal, keys, ctx.env);
  if (ok && sends.length) ok = sends.every((text) => hcSend(terminal.terminal, text, ctx.env));
  if (ok) ctx.emit({ type: "done", result: "sent" });
  else ctx.emit({ type: "done", result: "failed", message: "herdr-core did not take the keys" });
  return null;
}

// ── send ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function rowsOfScreen(screen) {
  const lines = linesOfScreen(screen);
  const rules = [];
  for (let i = 0; i < lines.length; i++) if (isRuleLine(lines[i])) rules.push(i);
  if (rules.length < 2) return null;
  const a = rules[rules.length - 2], b = rules[rules.length - 1];
  return lines.slice(a + 1, b);
}
function trimBoxRows(rows, mark) {
  const out = rows.map((l0, i) => {
    const l = l0.replace(/\u00a0/g, " ");
    if (i === 0 && mark && l.startsWith(mark)) return l.slice(mark.length).replace(/^ /, "").trimEnd();
    return (l.startsWith("  ") ? l.slice(2) : l).trimEnd();
  });
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
function claudePromptSuggestionEnabled(home) {
  if (!home) return true;
  try {
    const p = join(home, ".claude", "settings.json");
    const st = statSync(p);
    if (!st.isFile() || st.size > 16 * 1024 * 1024) return true;
    const s = JSON.parse(readFileSync(p, "utf8"));
    if (s && typeof s === "object" && s.promptSuggestionEnabled === false) return false;
  } catch {}
  return true;
}
function claudeBoxHasText(rows, suggestionsEnabled) {
  const cleaned = rows.map((r) => trimWs(r)).filter((t) => {
    if (!t) return false;
    if (t.startsWith('Try "') && t.endsWith('"')) return false;
    if (t === "Press up to edit queued messages") return false;
    return true;
  });
  if (!cleaned.length) return false;
  if (suggestionsEnabled === false) return true;
  return cleaned.join("\n").startsWith("/");
}

function boxHasText(kind, screen, home) {
  const lines = linesOfScreen(screen);
  if (kind === "claude") {
    const suggestionsEnabled = claudePromptSuggestionEnabled(home);
    const inside = rowsOfScreen(screen);
    if (inside && inside.length) {
      const rows = trimBoxRows(inside, "❯");
      return claudeBoxHasText(rows, suggestionsEnabled);
    }
    // Fallback for simple screens: last "❯ " prompt line not an approval option.
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = lines[i].trim();
      if (t.startsWith("❯")) {
        const rest = t.slice(1).trim();
        if (!rest || /^\d+\./.test(rest)) continue;
        return claudeBoxHasText([rest], suggestionsEnabled);
      }
    }
    return false;
  }
  if (kind === "codex") {
    let idx = -1;
    for (let i = lines.length - 1; i >= 0; i--) if (trimWs(lines[i]).startsWith("›")) { idx = i; break; }
    if (idx < 0) return false;
    const rest = trimWs(lines[idx]).replace(/^›\s?/, "");
    if (!rest || rest === "Ask Codex to do anything") return false;
    return true;
  }
  if (kind === "pi") {
    const inside = rowsOfScreen(screen);
    if (!inside) return false;
    return inside.some((r) => trimWs(r) !== "");
  }
  if (kind === "agy") {
    const inside = rowsOfScreen(screen);
    if (inside) {
      let rows = trimBoxRows(inside, ">");
      if (rows.length === 1 && rows[0].endsWith("(shift+tab to cycle)")) rows = [];
      return rows.some((r) => trimWs(r) !== "");
    }
    for (let i = lines.length - 1; i >= 0; i--) if (trimWs(lines[i]).startsWith(">")) return trimWs(lines[i]).slice(1).trim().length > 0;
    return false;
  }
  return false;
}

async function sendAction(ctx) {
  const terminalRaw = ctx.opt("--terminal");
  const text = ctx.opt("--text");
  if (!terminalRaw) throw new MfError("usage", "send needs --terminal <addr>");
  if (!text) throw new MfError("usage", "send needs --text <s>");
  const terminal = parseTerminalArg(terminalRaw, ctx.home);
  const found = await locateForSend(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  const kind = found.kind;
  const path = found.path;
  const expectKind = ctx.opt("--expect-kind");
  const expectPath = ctx.opt("--expect-path");
  const done = (result, message) => {
    const o = { type: "done", result };
    if (message != null) o.message = message;
    ctx.emit(o);
    return null;
  };
  if (expectKind != null && expectKind !== kind) return done("changed", AGENT_CHANGED);
  if (expectPath != null && expectPath !== path) {
    const was = found.was;
    const sameAgent = was && was.kind === kind && was.path === expectPath && was.process === found.process
      && JSON.stringify([...(was.pids || [])].sort()) === JSON.stringify([...(found.pids || [])].sort());
    if (path != null && sameAgent) return done("changed", NEW_CONVERSATION);
    return done("changed", "Another agent or conversation is in this pane now. Nothing was sent.");
  }
  const files = ctx.allOpts("--file");
  for (const f of files) {
    if (!text.includes(f) && !text.includes(quotedPath(f))) {
      return done("failed", `The text does not name the file: ${f}`);
    }
  }
  if (!files.length) {
    const home = homeDir(ctx.env);
    const note = TABLES[kind] ? opensScreen(kind, text, home) : null;
    if (note) return done("opens_screen", note);
  }
  const screen = hcReadScreen(terminal.terminal, ctx.env);
  if (screen.ok) {
    const home = homeDir(ctx.env);
    if (boxHasText(kind, screen.text, home)) return done("box_not_empty", BOX_NOT_EMPTY);
  }
  const ok = hcSend(terminal.terminal, text, ctx.env);
  if (!ok) return done("failed", "herdr-core did not take the text");
  return done("sent");
}

// ── paste-image ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export const PASTE_PS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  "$d = [System.Windows.Forms.Clipboard]",
  "if ($d::ContainsFileDropList()) {",
  "  $paths = @($d::GetFileDropList())",
  "  Write-Output (@{ files = $paths } | ConvertTo-Json -Compress -Depth 4)",
  "} elseif ($d::ContainsText()) {",
  "  Write-Output '{}'",
  "} elseif ($d::ContainsImage()) {",
  "  $img = $d::GetImage()",
  "  if ($null -eq $img) { Write-Output '{}'; exit 0 }",
  "  $dir = $env:LOOMR_PASTE_DIR",
  "  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }",
  "  Get-ChildItem -LiteralPath $dir -Filter 'paste-*.png' -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddHours(-24) } | Remove-Item -Force -ErrorAction SilentlyContinue",
  "  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'",
  "  $hex = '{0:X6}' -f (Get-Random -Minimum 0 -Maximum 16777216)",
  "  $name = 'paste-' + $stamp + '-' + $hex + '.png'",
  "  $path = Join-Path $dir $name",
  "  $img.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)",
  "  Write-Output (@{ image = $path } | ConvertTo-Json -Compress -Depth 4)",
  "} else {",
  "  Write-Output '{}'",
  "}",
].join("\n");

export function pastePsArgv(env = process.env) {
  if (env && env.LOOMR_PASTE_PS_SCRIPT) return [process.execPath, String(env.LOOMR_PASTE_PS_SCRIPT)];
  const ps = (env && env.LOOMR_PASTE_PS) || whichBin("pwsh", env) || whichBin("powershell", env) || "powershell.exe";
  const base = [ps, "-NoProfile", "-NonInteractive", "-STA", "-Command", PASTE_PS_SCRIPT];
  return /\.(cmd|bat)$/i.test(ps) ? resolveWinSpawn(base, env) : base;
}

export function parsePasteOutput(stdout) {
  for (const line of String(stdout ?? "").split(/\r?\n/).reverse()) {
    const t = line.trim();
    if (!t) continue;
    try {
      const o = JSON.parse(t);
      if (o && typeof o === "object") {
        if (Array.isArray(o.files) && o.files.length) return { kind: "files", paths: o.files.filter((x) => typeof x === "string") };
        if (typeof o.image === "string" && o.image) return { kind: "image", path: o.image };
        return { kind: "nothing" };
      }
    } catch {}
  }
  return { kind: "nothing" };
}

export function runPasteImage({ dir, env = process.env, spawn = null } = {}) {
  const argv = pastePsArgv(env);
  const childEnv = { ...env, LOOMR_PASTE_DIR: String(dir) };
  let stdout = "";
  try {
    const r = spawn
      ? spawn(argv, childEnv)
      : spawnHcRaw(argv, childEnv);
    stdout = r.stdout ?? "";
  } catch {
    stdout = "";
  }
  return parsePasteOutput(stdout);
}

function spawnHcRaw(argv, env) {
  // A bare spawn helper (used for PowerShell, not hc).
  // spawnSync is loaded lazily to keep top-level imports small.
  const { spawnSync } = require("node:child_process");
  const r = spawnSync(argv[0], argv.slice(1), { env, encoding: "utf8", windowsHide: true, timeout: 15000 });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function pasteImageAction(ctx) {
  const dir = ctx.opt("--dir");
  if (!dir) throw new MfError("usage", "paste-image needs --dir <folder>");
  let res;
  try { res = runPasteImage({ dir, env: ctx.env }); } catch { res = { kind: "nothing" }; }
  if (res.kind === "files") {
    ctx.emit({ type: "files", paths: res.paths });
    ctx.emit({ type: "image", path: null });
  } else if (res.kind === "image") {
    ctx.emit({ type: "image", path: res.path });
  } else {
    ctx.emit({ type: "image", path: null });
  }
  return null;
}

// ── picture ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const MAX_BOX = 4096;
const VIEW_SIDE = 2048;
const MAX_PICTURE_SIDE = 12000;
const MAX_PIXELS = 50000000;

function parsePicArg(raw) {
  let p;
  try { p = JSON.parse(raw); } catch { return null; }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  if (!["png", "jpeg", "webp", "gif"].includes(p.format)) return null;
  if (typeof p.width !== "number" || typeof p.height !== "number" || !Number.isFinite(p.width) || !Number.isFinite(p.height) || p.width <= 0 || p.height <= 0) return null;
  if (typeof p.digest !== "string" || !/^[0-9a-fA-F]{1,16}$/.test(p.digest)) return null;
  const offset = typeof p.offset === "number" && Number.isInteger(p.offset) && p.offset >= 0 ? p.offset : null;
  const file = typeof p.file === "string" && p.file ? p.file : null;
  if (offset == null && file == null) return null;
  let index = 0;
  if (offset != null) {
    if (typeof p.index !== "number" || !Number.isInteger(p.index) || p.index < 0) return null;
    index = p.index;
  } else if (typeof p.index === "number" && Number.isInteger(p.index) && p.index >= 0) {
    index = p.index;
  }
  return {
    format: p.format, width: Math.round(p.width), height: Math.round(p.height),
    digest: p.digest.toLowerCase().padStart(16, "0"), index, offset, file,
  };
}

function readLogLineAt(path, offset) {
  const st = statSync(path);
  if (offset < 0 || offset >= st.size) return null;
  if (offset > 0) {
    const fd = openSync(path, "r");
    try {
      const prev = Buffer.alloc(1);
      readSync(fd, prev, 0, 1, offset - 1);
      if (prev[0] !== 0x0a) return null;
    } finally { closeSync(fd); }
  }
  const chunks = [];
  let at = offset;
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    while (at < st.size) {
      const want = Math.min(buf.length, st.size - at);
      const n = readSync(fd, buf, 0, want, at);
      if (n <= 0) break;
      const nl = buf.subarray(0, n).indexOf(0x0a);
      if (nl >= 0) { chunks.push(Buffer.from(buf.subarray(0, nl))); break; }
      chunks.push(Buffer.from(buf.subarray(0, n)));
      at += n;
      if (chunks.reduce((a2, c) => a2 + c.length, 0) > 128 * 1024 * 1024) return null;
    }
  } finally { closeSync(fd); }
  return Buffer.concat(chunks);
}

function loadPictureBytes(pic, logPath) {
  if (pic.file) {
    let logDir, real;
    try {
      logDir = realpathSync(dirname(logPath));
      real = realpathSync(pic.file);
    } catch {
      return { error: "The picture is no longer in the log." };
    }
    if (!(real === logDir || real.startsWith(logDir + sep))) {
      return { error: "The picture is no longer in the log." };
    }
    if (real === logDir) return { error: "The picture is no longer in the log." };
    let st;
    try { st = statSync(real); } catch { return { error: "The picture is no longer in the log." }; }
    if (!st.isFile() || st.size > 200 * 1024 * 1024) return { error: "The picture is too large to show." };
    let bytes;
    try { bytes = readFileSync(real); } catch { return { error: "The picture could not be read." }; }
    const h = headerFromBytes(bytes);
    if (!h || h.format !== pic.format || h.width !== pic.width || h.height !== pic.height) return { error: "The picture is no longer in the log." };
    return { bytes, format: pic.format, width: pic.width, height: pic.height };
  }
  let lineBuf;
  try { lineBuf = readLogLineAt(logPath, pic.offset); } catch { lineBuf = null; }
  if (!lineBuf) return { error: "The picture is no longer in the log." };
  const obj = parseJsonLine(lineBuf.toString("utf8"));
  if (!obj) return { error: "The picture could not be read." };
  const found = foundInLine(obj);
  const f = found[pic.index];
  if (!f) return { error: "The picture is no longer in the log." };
  if (fingerprintBase64(f.base64) !== pic.digest) return { error: "The picture is no longer in the log." };
  const bytes = decodeBase64(f.base64);
  if (!bytes) return { error: "The picture could not be read." };
  const h = headerFromBytes(bytes);
  if (!h || h.format !== pic.format || h.width !== pic.width || h.height !== pic.height) return { error: "The picture is no longer in the log." };
  return { bytes, format: pic.format, width: pic.width, height: pic.height };
}

function putFile(path, bytes) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.picture-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    writeFileSync(tmp, bytes);
    atomicReplace(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
}

// minimal PNG decode/encode (8-bit RGB/RGBA/gray/gray-alpha, non-interlaced) for thumbnails
let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "latin1");
  const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}
function encodePngRgba(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy ? rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
      : raw.set(rgba.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
function decodePng(buf) {
  if (!buf || buf.length < 33 || !buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return null;
  let at = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idats = [];
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.subarray(at + 4, at + 8).toString("latin1");
    const data = buf.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === "IDAT") idats.push(data);
    else if (type === "IEND") break;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0) return null;
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (!bpp) return null;
  let raw;
  try { raw = inflateSync(Buffer.concat(idats)); } catch { return null; }
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) return null;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      if (f === 1) row[x] = (row[x] + a) & 255;
      else if (f === 2) row[x] = (row[x] + b) & 255;
      else if (f === 3) row[x] = (row[x] + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        row[x] = (row[x] + pr) & 255;
      }
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (bpp === 4) { out[o] = row[x * 4]; out[o + 1] = row[x * 4 + 1]; out[o + 2] = row[x * 4 + 2]; out[o + 3] = row[x * 4 + 3]; }
      else if (bpp === 3) { out[o] = row[x * 3]; out[o + 1] = row[x * 3 + 1]; out[o + 2] = row[x * 3 + 2]; out[o + 3] = 255; }
      else if (bpp === 2) { out[o] = out[o + 1] = out[o + 2] = row[x * 2]; out[o + 3] = row[x * 2 + 1]; }
      else { out[o] = out[o + 1] = out[o + 2] = row[x]; out[o + 3] = 255; }
    }
    prev = row;
  }
  return { width, height, rgba: out };
}
function scaleRgba(srcW, srcH, rgba, tw, th) {
  if (srcW === tw && srcH === th) return rgba;
  const out = Buffer.alloc(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y * srcH) / th));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x * srcW) / tw));
      const so = (sy * srcW + sx) * 4, dofs = (y * tw + x) * 4;
      out[dofs] = rgba[so]; out[dofs + 1] = rgba[so + 1]; out[dofs + 2] = rgba[so + 2]; out[dofs + 3] = rgba[so + 3];
    }
  }
  return out;
}
function fitSize(w, h, bw, bh) {
  const s = Math.min(bw / Math.max(1, w), bh / Math.max(1, h), 1);
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}
const PICTURE_HOUR_MS = 3600 * 1000;
const PICTURE_DAY_MS = 7 * 24 * 3600 * 1000;
const PICTURE_MAX_BYTES = 200 * 1024 * 1024;

// Constant PowerShell script: paths and sizes arrive strictly through environment variables (no interpolation).
export const PICTURE_PS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$in = $env:LOOMR_IMG_IN",
  "$out = $env:LOOMR_IMG_OUT",
  "$w = [int]$env:LOOMR_IMG_W",
  "$h = [int]$env:LOOMR_IMG_H",
  "$fmt = $env:LOOMR_IMG_FMT",
  "$kind = $env:LOOMR_IMG_SRC",
  "if ($kind -eq 'webp') {",
  "  Add-Type -AssemblyName PresentationCore",
  "  $uri = New-Object System.Uri -ArgumentList $in",
  "  $dec = [System.Windows.Media.Imaging.BitmapDecoder]::Create($uri, [System.Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)",
  "  $frame = $dec.Frames[0]",
  "  $sx = [double]$w / [double]$frame.PixelWidth",
  "  $sy = [double]$h / [double]$frame.PixelHeight",
  "  $scale = New-Object System.Windows.Media.ScaleTransform -ArgumentList $sx, $sy",
  "  $tb = New-Object System.Windows.Media.Imaging.TransformedBitmap -ArgumentList $frame, $scale",
  "  if ($fmt -eq 'jpg') { $enc = New-Object System.Windows.Media.Imaging.JpegBitmapEncoder; $enc.QualityLevel = 90 } else { $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder }",
  "  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($tb))",
  "  $fs = [System.IO.File]::Open($out, [System.IO.FileMode]::Create)",
  "  try { $enc.Save($fs) } finally { $fs.Dispose() }",
  "} else {",
  "  Add-Type -AssemblyName System.Drawing",
  "  $src = [System.Drawing.Image]::FromFile($in)",
  "  try {",
  "    $bmp = New-Object System.Drawing.Bitmap -ArgumentList $w, $h",
  "    try {",
  "      $g = [System.Drawing.Graphics]::FromImage($bmp)",
  "      try {",
  "        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
  "        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality",
  "        $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality",
  "        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality",
  "        $g.DrawImage($src, 0, 0, $w, $h)",
  "      } finally { $g.Dispose() }",
  "      if ($fmt -eq 'jpg') { $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Jpeg) } else { $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png) }",
  "    } finally { $bmp.Dispose() }",
  "  } finally { $src.Dispose() }",
  "}",
].join("\n");

function picturePsArgv(env = process.env) {
  const ps = (env && env.LOOMR_PICTURE_PS) || whichBin("pwsh", env) || whichBin("powershell", env) || "powershell.exe";
  const base = [ps, "-NoProfile", "-NonInteractive", "-Command", PICTURE_PS_SCRIPT];
  return /\.(cmd|bat)$/i.test(ps) ? resolveWinSpawn(base, env) : base;
}
function pictureMagicOk(bytes, ext) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return false;
  if (ext === "png") return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === "jpg" || ext === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return false;
}
function transcodePicture(loaded, tw, th, outExt, dir, env = process.env) {
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inTmp = join(dir, `.picture-in-${tag}.tmp`);
  const outTmp = join(dir, `.picture-out-${tag}.tmp`);
  try {
    writeFileSync(inTmp, loaded.bytes);
    const childEnv = {
      ...env,
      LOOMR_IMG_IN: inTmp,
      LOOMR_IMG_OUT: outTmp,
      LOOMR_IMG_W: String(tw),
      LOOMR_IMG_H: String(th),
      LOOMR_IMG_FMT: outExt === "jpg" ? "jpg" : "png",
      LOOMR_IMG_SRC: loaded.format === "webp" ? "webp" : "other",
    };
    const argv = picturePsArgv(env);
    const r = spawnSync(argv[0], argv.slice(1), { env: childEnv, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    if (r.error || r.status !== 0 || !existsSync(outTmp)) return { error: "The picture could not be decoded." };
    const out = readFileSync(outTmp);
    if (!pictureMagicOk(out, outExt)) return { error: "The picture could not be decoded." };
    return { bytes: out };
  } catch {
    return { error: "The picture could not be decoded." };
  } finally {
    try { unlinkSync(inTmp); } catch {}
    try { unlinkSync(outTmp); } catch {}
  }
}
function touchFile(p) {
  try { const now = new Date(); utimesSync(p, now, now); } catch {}
}
function picturePrune(dir, env = process.env) {
  let maxBytes = PICTURE_MAX_BYTES;
  const rawCap = env && env.LOOMR_PIC_MAX_BYTES;
  if (rawCap != null && /^\d+$/.test(String(rawCap))) {
    const n = Number(rawCap);
    if (Number.isFinite(n) && n >= 0) maxBytes = n;
  }
  const now = Date.now();
  let names;
  try { names = readdirSync(dir); } catch { return; }
  const thumbs = [];
  for (const name of names) {
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (!st.isFile()) continue;
    if (name.startsWith("full-")) {
      if (now - st.mtimeMs > PICTURE_HOUR_MS) { try { unlinkSync(p); } catch {} }
      continue;
    }
    if (!/^(?:v-)?[0-9a-fA-F]{16}-\d+x\d+\.(?:png|jpg|jpeg)$/.test(name)) continue;
    if (now - st.mtimeMs > PICTURE_DAY_MS) { try { unlinkSync(p); } catch {}; continue; }
    thumbs.push({ path: p, size: st.size, mtimeMs: st.mtimeMs });
  }
  let total = thumbs.reduce((a, b) => a + b.size, 0);
  if (total <= maxBytes) return;
  thumbs.sort((a, b) => a.mtimeMs - b.mtimeMs || String(a.path).localeCompare(String(b.path)));
  for (const f of thumbs) {
    if (total <= maxBytes) break;
    try { unlinkSync(f.path); total -= f.size; } catch {}
  }
}

function pictureAction(ctx) {
  const log = ctx.opt("--log");
  const picRaw = ctx.opt("--pic");
  const dir = ctx.opt("--dir");
  if (!log || !picRaw || !dir) throw new MfError("usage", "picture needs --log <file>, --pic <json> and --dir <folder>");
  const pic = parsePicArg(picRaw);
  if (!pic) throw new MfError("usage", "picture: --pic is not a row picture");
  const full = ctx.has("--full");
  const view = ctx.has("--view");
  let bw = 0, bh = 0;
  if (!full && !view) {
    const box = ctx.opt("--box");
    const m = /^(\d+)x(\d+)$/i.exec(box ?? "");
    if (!m) throw new MfError("usage", "picture needs --box <w>x<h>, --view or --full");
    bw = Number(m[1]); bh = Number(m[2]);
  }
  if (pic.width > MAX_PICTURE_SIDE || pic.height > MAX_PICTURE_SIDE || pic.width * pic.height > MAX_PIXELS) {
    ctx.emit({ type: "picture", ok: false, why: "The picture is too large to show." });
    return null;
  }
  // ensure plain folder
  try {
    if (existsSync(dir)) {
      const st = statSync(dir);
      if (!st.isDirectory()) { ctx.emit({ type: "picture", ok: false, why: "The picture folder cannot be written." }); return null; }
    } else {
      mkdirSync(dir, { recursive: true });
    }
  } catch {
    ctx.emit({ type: "picture", ok: false, why: "The picture folder cannot be written." });
    return null;
  }
  picturePrune(dir, ctx.env);
  const emitError = (why) => {
    ctx.emit({ type: "picture", ok: false, why });
    return null;
  };
  const digest = pic.digest;
  const ext = { png: "png", jpeg: "jpg", webp: "webp", gif: "gif" }[pic.format];
  if (full) {
    const path = join(dir, `full-${digest}.${ext}`);
    if (!existsSync(path)) {
      const loaded = loadPictureBytes(pic, log);
      if (loaded.error) return emitError(loaded.error);
      try { putFile(path, loaded.bytes); } catch { return emitError("The picture cannot be saved."); }
    } else {
      touchFile(path);
    }
    // keep one full copy
    try {
      for (const name of readdirSync(dir)) {
        if (name.startsWith("full-") && join(dir, name) !== path) { try { unlinkSync(join(dir, name)); } catch {} }
      }
    } catch {}
    ctx.emit({ type: "picture", ok: true, path, width: pic.width, height: pic.height });
    return null;
  }
  if (view) {
    const [tw, th] = fitSize(pic.width, pic.height, VIEW_SIDE, VIEW_SIDE);
    let wantExt = pic.format === "jpeg" ? "jpg" : "png";
    if (pic.format === "png") {
      const pngPath = join(dir, `v-${digest}-${tw}x${th}.png`);
      const jpgPath = join(dir, `v-${digest}-${tw}x${th}.jpg`);
      if (existsSync(pngPath)) { touchFile(pngPath); ctx.emit({ type: "picture", ok: true, path: pngPath, width: tw, height: th }); return null; }
      if (existsSync(jpgPath)) { touchFile(jpgPath); ctx.emit({ type: "picture", ok: true, path: jpgPath, width: tw, height: th }); return null; }
    }
    let path = join(dir, `v-${digest}-${tw}x${th}.${wantExt}`);
    if (existsSync(path)) { touchFile(path); ctx.emit({ type: "picture", ok: true, path, width: tw, height: th }); return null; }
    const loaded = loadPictureBytes(pic, log);
    if (loaded.error) return emitError(loaded.error);
    if (pic.format === "png" && loaded.bytes.length > 6 * 1024 * 1024) {
      wantExt = "jpg";
      path = join(dir, `v-${digest}-${tw}x${th}.jpg`);
      if (existsSync(path)) { touchFile(path); ctx.emit({ type: "picture", ok: true, path, width: tw, height: th }); return null; }
    }
    let out = null;
    if (wantExt === "png" && pic.format === "png") {
      const dec = decodePng(loaded.bytes);
      if (dec) out = encodePngRgba(tw, th, scaleRgba(dec.width, dec.height, dec.rgba, tw, th));
    } else if (wantExt === "jpg" && pic.format === "jpeg" && tw === pic.width && th === pic.height) {
      out = loaded.bytes;
    }
    if (!out) {
      const tr = transcodePicture(loaded, tw, th, wantExt, dir, ctx.env);
      if (tr.error) return emitError(tr.error);
      out = tr.bytes;
    }
    try { putFile(path, out); } catch { return emitError("The picture cannot be saved."); }
    ctx.emit({ type: "picture", ok: true, path, width: tw, height: th });
    return null;
  }
  bw = Math.min(MAX_BOX, Math.max(1, bw));
  bh = Math.min(MAX_BOX, Math.max(1, bh));
  const [tw, th] = fitSize(pic.width, pic.height, bw, bh);
  const path = join(dir, `${digest}-${tw}x${th}.png`);
  if (existsSync(path)) {
    touchFile(path);
    ctx.emit({ type: "picture", ok: true, path, width: tw, height: th });
    return null;
  }
  const loaded = loadPictureBytes(pic, log);
  if (loaded.error) return emitError(loaded.error);
  let out = null;
  if (pic.format === "png") {
    const dec = decodePng(loaded.bytes);
    if (dec) out = encodePngRgba(tw, th, scaleRgba(dec.width, dec.height, dec.rgba, tw, th));
  }
  if (!out) {
    const tr = transcodePicture(loaded, tw, th, "png", dir, ctx.env);
    if (tr.error) return emitError(tr.error);
    out = tr.bytes;
  }
  try { putFile(path, out); } catch { return emitError("The picture cannot be saved."); }
  ctx.emit({ type: "picture", ok: true, path, width: tw, height: th });
  return null;
}

// ── open-check ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function openCheckAction(ctx) {
  const p = ctx.opt("--path");
  if (!p) throw new MfError("usage", "open-check needs --path <file>");
  const r = validateOpenCheckPath(p, DOC_EXTS);
  if (r.ok) ctx.emit({ type: "openable", ok: true, path: r.path });
  else ctx.emit({ type: "openable", ok: false, why: r.why });
  return null;
}

// ── search ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function searchAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const q = ctx.opt("--q");
  if (!q) throw new MfError("usage", "search needs --q <text>");
  let before = null;
  if (ctx.opt("--before") != null) {
    const raw = ctx.opt("--before");
    if (raw == null || !/^\d+$/.test(raw)) throw new MfError("usage", "search --before needs a number");
    before = Number(raw);
  }
  const bytesRaw = ctx.opt("--bytes");
  let bytes = 64 * 1024 * 1024;
  if (bytesRaw != null) {
    const n = Number(bytesRaw);
    if (Number.isFinite(n) && n > 0) bytes = n;
  }
  const limitRaw = ctx.opt("--limit");
  let limit = 500;
  if (limitRaw != null) {
    const n = Number(limitRaw);
    if (Number.isFinite(n)) limit = Math.max(1, n);
  }
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  if (!found.path) return { path: null, before: 0, size: 0, hits: 0, more: false, capped: false };
  if (before != null && ctx.opt("--path") !== found.path) throw new MfError("moved", "the agent now writes another log");
  let done;
  try {
    done = searchRun({ path: found.path, agent: found.kind, q, before, bytes, limit, emit: ctx.emit });
  } catch (e) {
    throw new MfError("read", `cannot read the log: ${e?.message ?? e}`);
  }
  return {
    path: found.path, before: done.before, size: done.size, hits: done.hits,
    more: done.before > 0 && !done.capped, capped: done.capped,
  };
}

// ── resources ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
let READ_STATS_PATH = null;
function initReadStats(ctx) {
  READ_STATS_PATH = ctx.env && ctx.env.LOOMR_MODFEED_READ_STATS ? String(ctx.env.LOOMR_MODFEED_READ_STATS) : null;
  if (READ_STATS_PATH) {
    try { writeFileSync(READ_STATS_PATH, ""); } catch { READ_STATS_PATH = null; }
  }
}
function noteRead(bytes) {
  if (!READ_STATS_PATH || !bytes) return;
  try { appendFileSync(READ_STATS_PATH, JSON.stringify({ bytes }) + "\n"); } catch {}
}
function readAt(fd, offset, len) {
  if (len <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, offset + got);
    if (n <= 0) break;
    got += n;
  }
  if (got > 0) noteRead(got);
  return buf.subarray(0, got);
}
function readHeadSample(path, n) {
  const st = statSync(path);
  const want = Math.max(0, Math.min(n, st.size));
  if (want <= 0) return Buffer.alloc(0);
  const fd = openSync(path, "r");
  try { return readAt(fd, 0, want); } finally { closeSync(fd); }
}
function markAt(path, n, st) {
  const st2 = st || statSync(path);
  const sample = readHeadSample(path, Math.min(Math.max(0, n), 4096));
  return fnv1a(`${st2.dev ?? 0}:${st2.ino ?? 0}:${Math.round(st2.birthtimeMs || 0)}:${n}:${fnv1a(sample.toString("utf8"))}`);
}
function r4Cursor(path, size, newest, mark, resHash) {
  return `r4.${fnv1a(path)}.${size}.${newest}.${mark}.${resHash}`;
}

const CHUNK_READ_STEP = 4096;
function lineStartAtOrBefore(fd, offset, fileSize) {
  let end = Math.min(Math.max(0, offset), fileSize);
  while (end > 0) {
    const start = Math.max(0, end - CHUNK_READ_STEP);
    const buf = readAt(fd, start, end - start);
    if (!buf.length) return Math.max(0, end);
    const nl = buf.lastIndexOf(0x0a);
    if (nl >= 0) return start + nl + 1;
    end = start;
  }
  return 0;
}
function lineStartBefore(fd, lineStart) {
  if (lineStart <= 1) return 0;
  let end = lineStart - 1;
  while (end > 0) {
    const start = Math.max(0, end - CHUNK_READ_STEP);
    const buf = readAt(fd, start, end - start);
    if (!buf.length) return 0;
    const nl = buf.lastIndexOf(0x0a);
    if (nl >= 0) return start + nl + 1;
    end = start;
  }
  return 0;
}
function readLineAt(fd, start, fileSize) {
  const chunks = [];
  let at = start;
  const MAX_LINE_SCAN = 64 * 1024 * 1024;
  while (at < fileSize) {
    const buf = readAt(fd, at, Math.min(CHUNK_READ_STEP, fileSize - at));
    if (!buf.length) break;
    const nl = buf.indexOf(0x0a);
    if (nl >= 0) { chunks.push(buf.subarray(0, nl)); break; }
    chunks.push(buf);
    at += buf.length;
    if (at - start > MAX_LINE_SCAN) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}
function boundaryLineClass(line) {
  let o;
  try { o = JSON.parse(line); } catch { return "other"; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return "other";
  if ((o.type === "user" || o.type === "assistant") && o.message && typeof o.message === "object") {
    const content = o.message.content;
    let first = null;
    let hasResult = false;
    if (typeof content === "string") first = { type: "text", text: content };
    else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "tool_result") hasResult = true;
        if (!first && block.type !== "thinking" && block.type !== "redacted_thinking") first = block;
      }
    }
    if (!first) return "other";
    if (first.type === "tool_result" || hasResult) return "result";
    if (first.type === "tool_use") return "call";
    if (first.type === "text") return "text";
    return "other";
  }
  if (o.type === "response_item" && o.payload && typeof o.payload === "object") {
    const p = o.payload;
    if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      const blocks = Array.isArray(p.content) ? p.content : [];
      const first = blocks.find((b) => b && typeof b === "object");
      if (first && (first.type === "input_text" || first.type === "output_text" || typeof first.text === "string")) return "text";
      return "other";
    }
    if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") return "call";
    if (p.type === "function_call_output" || p.type === "custom_tool_call_output" || p.type === "local_shell_call_output") return "result";
  }
  return "other";
}
function isSafeTextBoundary(fd, lineStart, fileSize) {
  const line = readLineAt(fd, lineStart, fileSize);
  if (boundaryLineClass(line) !== "text") return false;
  const prev = lineStartBefore(fd, lineStart);
  if (prev < lineStart) {
    const prevLine = readLineAt(fd, prev, fileSize);
    if (boundaryLineClass(prevLine) === "call") return false;
  }
  return true;
}
function alignChunkStart(path, targetFrom, sizeLimit = null) {
  const st = statSync(path);
  const fileSize = Math.min(sizeLimit != null ? sizeLimit : st.size, st.size);
  const target = Math.max(0, Math.min(targetFrom, fileSize));
  if (target <= 0) return 0;
  const fd = openSync(path, "r");
  try {
    let lineStart = lineStartAtOrBefore(fd, target, fileSize);
    let guard = 0;
    while (lineStart > 0 && guard++ < 200000) {
      if (isSafeTextBoundary(fd, lineStart, fileSize)) return lineStart;
      lineStart = lineStartBefore(fd, lineStart);
    }
    return 0;
  } finally { closeSync(fd); }
}

function resourcesDirPath(ctx) {
  return join(terminalBaseDir(ctx), "resources");
}
function chunkStatePath(ctx, terminal) {
  return join(resourcesDirPath(ctx), fnv1a(terminal) + ".chunk.json");
}
function readChunkState(ctx, terminal) {
  if (!ctx.cachePath) return null;
  try {
    const p = chunkStatePath(ctx, terminal);
    const st = statSync(p);
    if (!st.isFile() || st.size > 64 * 1024 * 1024) return null;
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}
function writeChunkState(ctx, terminal, state) {
  if (!ctx.cachePath) return false;
  const p = chunkStatePath(ctx, terminal);
  try {
    mkdirSync(dirname(p), { recursive: true });
    const tmp = p + "." + process.pid + "." + Math.random().toString(36).slice(2, 8) + ".tmp";
    writeFileSync(tmp, JSON.stringify(state), "utf8");
    atomicReplace(tmp, p);
    return true;
  } catch { return false; }
}
function deleteChunkState(ctx, terminal) {
  if (!ctx.cachePath) return;
  try { unlinkSync(chunkStatePath(ctx, terminal)); } catch {}
}
function mergeChunkResources(newer, older) {
  const map = new Map();
  const order = [];
  const add = (r, newerSide) => {
    if (!r || typeof r !== "object") return;
    const id = r.id != null ? String(r.id) : `${r.kind}:${r.target}`;
    const ex = map.get(id);
    if (!ex) {
      const copy = { ...r };
      map.set(id, copy);
      order.push(copy);
      return;
    }
    ex.mentions = (Number(ex.mentions) || 0) + (Number(r.mentions) || 0);
    if (r.first_ts != null) ex.first_ts = ex.first_ts == null ? r.first_ts : Math.min(ex.first_ts, r.first_ts);
    const oldLast = ex.last_ts;
    if (r.last_ts != null) ex.last_ts = oldLast == null ? r.last_ts : Math.max(oldLast, r.last_ts);
    const rIsNewer = (r.last_ts ?? -Infinity) > (oldLast ?? -Infinity)
      || ((r.last_ts ?? -Infinity) === (oldLast ?? -Infinity) && newerSide);
    if (rIsNewer) {
      ex.row = r.row;
      ex.target = r.target;
      if (r.title) ex.title = r.title;
      if (r.detail) ex.detail = r.detail;
    }
  };
  for (const r of Array.isArray(newer) ? newer : []) add(r, true);
  for (const r of Array.isArray(older) ? older : []) add(r, false);
  const idx = new Map(order.map((r, i) => [r, i]));
  return order.sort((a, b) => {
    const at = a.last_ts ?? -Infinity, bt = b.last_ts ?? -Infinity;
    if (bt !== at) return bt - at;
    return idx.get(a) - idx.get(b);
  });
}
const newestTsOf = (list) => (Array.isArray(list) ? list : []).reduce((mx, r) => (r.last_ts != null && r.last_ts > mx ? r.last_ts : mx), 0);

async function resourcesAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  if (!found.path) return { cursor: null, full: true };
  const path = found.path;
  let st;
  try { st = statSync(path); } catch (e) { throw new MfError("read", `cannot read the log: ${e?.message ?? e}`); }
  const realSize = st.size;
  const home = homeDir(ctx.env);
  const cwd = found.cwd || null;
  const kind = found.kind;
  const since = ctx.opt("--since");
  const chunkRaw = ctx.opt("--chunk");
  let chunk = null;
  if (chunkRaw != null) {
    const n = Number(chunkRaw);
    if (Number.isFinite(n) && n > 0) chunk = Math.floor(n);
  }
  const resHash = fnv1a("resources-v1");
  const pathHash = fnv1a(path);
  const emitResources = (list) => { for (const r of list) ctx.emit(r); };
  initReadStats(ctx);
  const canChunk = chunk != null && Boolean(ctx.cachePath) && (kind === "claude" || kind === "codex");

  // Continuing a chunked load (`p1.` cursor).
  if (typeof since === "string" && since.startsWith("p1.") && canChunk) {
    const p = since.split(".");
    // p1.<hash>.<size0>.<from>.<nextLen>.<mark>
    if (p.length === 6 && p[1] === pathHash && /^\d+$/.test(p[2]) && /^\d+$/.test(p[3]) && /^\d+$/.test(p[4])) {
      const size0 = Number(p[2]);
      const prevFrom = Number(p[3]);
      const nextLen = Number(p[4]);
      const cursorMark = p[5];
      if (size0 > 0 && size0 <= realSize) {
        const curMark = markAt(path, size0, st);
        const state = readChunkState(ctx, terminal.terminal);
        if (curMark === cursorMark && state && state.pathHash === pathHash && state.size0 === size0
          && state.mark === cursorMark && state.from === prevFrom && state.nextLen === nextLen
          && Array.isArray(state.resources)) {
          const target = Math.max(0, prevFrom - nextLen);
          const finalFrom = target <= 0 ? 0 : alignChunkStart(path, target, size0);
          if (finalFrom < prevFrom) {
            let part;
            try {
              part = resourcesForFile(path, { home, cwd, kind, from: finalFrom, sizeLimit: prevFrom });
            } catch (e) {
              throw new MfError("read", `cannot read the log: ${e?.message ?? e}`);
            }
            const cumulative = mergeChunkResources(state.resources, part.resources);
            if (finalFrom === 0) {
              deleteChunkState(ctx, terminal.terminal);
              emitResources(cumulative);
              const newest = newestTsOf(cumulative);
              return { cursor: r4Cursor(path, size0, newest, curMark, resHash), full: true };
            }
            const nextNext = Math.min(nextLen * 2, chunk * 8);
            const newState = { pathHash, size0, mark: curMark, from: finalFrom, nextLen: nextNext, resources: cumulative };
            if (writeChunkState(ctx, terminal.terminal, newState)) {
              emitResources(cumulative);
              const cursor = `p1.${pathHash}.${size0}.${finalFrom}.${nextNext}.${curMark}`;
              return { cursor, full: true, more: true, read: size0 - finalFrom, size: size0 };
            }
          }
          // Last part fallback: full list from start to size0, r4 cursor of the log as it was when the load began.
          let fullRes;
          try {
            fullRes = resourcesForFile(path, { home, cwd, kind, from: 0, sizeLimit: size0 });
          } catch (e) {
            throw new MfError("read", `cannot read the log: ${e?.message ?? e}`);
          }
          deleteChunkState(ctx, terminal.terminal);
          emitResources(fullRes.resources);
          const newest = newestTsOf(fullRes.resources);
          return { cursor: r4Cursor(path, size0, newest, curMark, resHash), full: true };
        }
      }
    }
    // Invalid p1 state: a fresh chunked load starts over from the newest part below.
  }

  // Fresh chunked load: only linear logs with --cache and a size over the chunk.
  let r4Since = since;
  if (canChunk && realSize > chunk && !(typeof since === "string" && since.startsWith("r4."))) {
    const size0 = realSize;
    const mark = markAt(path, size0, st);
    const target = Math.max(0, size0 - chunk);
    const finalFrom = target <= 0 ? 0 : alignChunkStart(path, target, size0);
    if (finalFrom > 0 && finalFrom < size0) {
      let part;
      try {
        part = resourcesForFile(path, { home, cwd, kind, from: finalFrom, sizeLimit: size0 });
      } catch (e) {
        throw new MfError("read", `cannot read the log: ${e?.message ?? e}`);
      }
      const nextLen = Math.min(chunk * 2, chunk * 8);
      const state = { pathHash, size0, mark, from: finalFrom, nextLen, resources: part.resources };
      if (writeChunkState(ctx, terminal.terminal, state)) {
        emitResources(part.resources);
        const cursor = `p1.${pathHash}.${size0}.${finalFrom}.${nextLen}.${mark}`;
        return { cursor, full: true, more: true, read: size0 - finalFrom, size: size0 };
      }
      // State cannot be kept: read the whole log instead.
    }
    r4Since = null;
  }

  let fullRes;
  try {
    fullRes = resourcesForFile(path, { home, cwd, kind });
  } catch (e) {
    throw new MfError("read", `cannot read the log: ${e?.message ?? e}`);
  }
  const all = fullRes.resources;
  const curMark = markAt(path, realSize, st);
  const newestAll = newestTsOf(all);
  const cursor = r4Cursor(path, realSize, newestAll, curMark, resHash);
  let full = true;
  let outRes = all;
  if (typeof r4Since === "string" && r4Since.startsWith("r4.")) {
    const p = r4Since.split(".");
    if (p.length === 6 && p[1] === pathHash && /^\d+$/.test(p[2]) && /^-?\d+$/.test(p[3]) && p[5] === resHash) {
      const n = Number(p[2]);
      if (n <= realSize) {
        const oldMark = markAt(path, n, st);
        if (oldMark === p[4]) {
          if (n === realSize) {
            return { cursor: r4Since, full: false };
          }
          const sinceTs = Number(p[3]);
          outRes = all.filter((r) => r.last_ts != null && r.last_ts > sinceTs);
          // If nothing was collected before with a timestamp, fall back to all to avoid losing resources.
          if (sinceTs > 0) full = false;
          else full = true;
        }
      }
    }
  }
  if (full) {
    emitResources(outRes);
    return { cursor, full: true };
  }
  emitResources(outRes);
  return { cursor, full: false };
}

// ── helper ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
function helperAction(ctx) {
  const what = ctx.opt("--sub") ?? null;
  const machine = ctx.opt("--machine");
  // args[0] is handled by modfeed parsing: ctx.positional holds subcommand words
  const sub = ctx.positional[0];
  if (!sub || !machine) throw new MfError("usage", "helper needs install or remove, and --machine <m>");
  void what;
  throw new MfError("remote_helper_unsupported", "Flockbook cannot install or remove its helper on another machine from this Windows build.");
}

// ── dispatch ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function runAction(cmd, ctx) {
  switch (cmd) {
    case "status": return statusAction(ctx);
    case "commands": return commandsAction(ctx);
    case "card": return cardAction(ctx);
    case "approve": return approveAction(ctx);
    case "answer": return answerAction(ctx);
    case "send": return sendAction(ctx);
    case "paste-image": return pasteImageAction(ctx);
    case "picture": return pictureAction(ctx);
    case "open-check": return openCheckAction(ctx);
    case "search": return searchAction(ctx);
    case "resources": return resourcesAction(ctx);
    case "helper": return helperAction(ctx);
    default: throw new MfError("usage", `unknown command: ${cmd}`);
  }
}

export { parseAnswers, detectScreenApproval, detectScreenQuestion, screenBox, boxHasText, parsePicArg, decodePng };
