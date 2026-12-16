#!/usr/bin/env node
// flockbook-modfeed for Windows — Mod ↔ Sidecar Protocol v1 (JSON Lines).
// Bundled by Bun into a standalone exe; runs under node/bun for tests.
import { MfError, SIDECAR_NAME, locate, parseTerminalArg, saveFeeds } from "./modfeed/locate.js";
import { feedNewer, feedOlder, feedRun } from "./modfeed/parsers.js";
import { IMPLEMENTED_COMMANDS, runAction } from "./modfeed/actions.js";

const BOOL_FLAGS = new Set(["pictures", "view", "full", "allow", "deny", "all"]);
const VALUE_FLAGS = new Set([
  "terminal", "cursor", "cache", "path", "before", "after", "until", "q", "bytes", "limit",
  "expect-kind", "expect-path", "text", "file", "dir", "log", "pic", "box", "request", "answers",
  "since", "chunk", "machine", "sha256", "home", "question", "dismiss", "cwd",
]);
const TERMINAL_COMMANDS = new Set(["feed", "status", "card", "approve", "answer", "send", "commands", "search", "resources"]);
const KNOWN_ERRORS = new Set([
  "usage", "no-core", "core", "no-terminal", "not-agent", "bad_terminal", "remote-off",
  "remote_helper_unsupported", "moved", "read", "remote_helper_missing", "remote_helper_outdated",
  "checksum", "remote_failed",
]);

function parseArgs(argv) {
  if (!argv.length) return { cmd: "", opts: new Map(), multi: new Map(), flags: new Set(), positional: [], home: null };
  const cmd = String(argv[0]);
  const opts = new Map();
  const multi = new Map();
  const flags = new Set();
  const positional = [];
  let home = null;
  let i = 1;
  while (i < argv.length) {
    const raw = String(argv[i]);
    if (raw.startsWith("--")) {
      const eq = raw.indexOf("=");
      let name = eq >= 0 ? raw.slice(2, eq) : raw.slice(2);
      const inline = eq >= 0 ? raw.slice(eq + 1) : undefined;
      let value;
      if (eq >= 0) value = inline;
      else if (BOOL_FLAGS.has(name)) value = true;
      else if (VALUE_FLAGS.has(name)) {
        if (i + 1 < argv.length) { value = String(argv[i + 1]); i += 1; }
        else value = null;
      } else {
        // Unknown option: treat as a flag (do not swallow a following positional).
        value = true;
      }
      if (BOOL_FLAGS.has(name)) {
        flags.add(name);
        if (value !== true && value != null) opts.set(name, value);
      } else if (name === "file" && value != null) {
        if (!multi.has("file")) multi.set("file", []);
        multi.get("file").push(value);
        opts.set("file", value);
      } else {
        opts.set(name, value == null ? null : String(value));
      }
      if (name === "home") home = value == null ? null : String(value);
      i += 1;
      continue;
    }
    positional.push(raw);
    i += 1;
  }
  return { cmd, opts, multi, flags, positional, home };
}

function makeContext(parsed) {
  const { opts, multi, flags, positional, home } = parsed;
  return {
    home,
    env: process.env,
    positional,
    cachePath: opts.get("cache") ?? null,
    opt: (name) => {
      const key = name.startsWith("--") ? name.slice(2) : name;
      const v = opts.get(key);
      return v == null ? null : v;
    },
    allOpts: (name) => {
      const key = name.startsWith("--") ? name.slice(2) : name;
      return multi.get(key) ? multi.get(key).slice() : [];
    },
    has: (name) => {
      const key = name.startsWith("--") ? name.slice(2) : name;
      return flags.has(key);
    },
  };
}

async function feedAction(ctx) {
  const terminal = parseTerminalArg(ctx.opt("--terminal"), ctx.home);
  const pathArg = ctx.opt("--path");
  const pictures = ctx.has("--pictures");
  const beforeRaw = ctx.opt("--before");
  const afterRaw = ctx.opt("--after");
  const untilRaw = ctx.opt("--until");
  const parseOffset = (raw, what) => {
    if (raw == null || !/^\d+$/.test(raw)) throw new MfError("usage", `${what} needs a byte offset`);
    return Number(raw);
  };
  if (beforeRaw != null) {
    const before = parseOffset(beforeRaw, "--before");
    if (!pathArg) throw new MfError("usage", "feed --before needs --path <log>");
    const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
    if (found.path !== pathArg) throw new MfError("moved", "the agent now writes another log");
    feedOlder({ path: pathArg, before, pictures, emit: ctx.emit });
    return null;
  }
  if (afterRaw != null) {
    const after = parseOffset(afterRaw, "--after");
    const until = untilRaw != null ? parseOffset(untilRaw, "--until") : null;
    if (!pathArg) throw new MfError("usage", "feed --after needs --path <log>");
    const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
    if (found.path !== pathArg) throw new MfError("moved", "the agent now writes another log");
    feedNewer({ path: pathArg, after, until, pictures, emit: ctx.emit });
    return null;
  }
  const found = await locate(terminal.terminal, { cache: ctx.cachePath, env: ctx.env, home: ctx.home });
  const previous = found.cache?.feeds?.[terminal.terminal] ?? null;
  const res = feedRun({
    path: found.path,
    agent: found.kind,
    cursor: ctx.opt("--cursor"),
    previous,
    pictures,
    emit: ctx.emit,
  });
  if (ctx.cachePath) await saveFeeds(ctx.cachePath, found.cache, terminal.terminal, res.state);
  return null;
}

function versionAction(ctx) {
  ctx.emit({ type: "version", commands: IMPLEMENTED_COMMANDS.slice(), release: null });
  return null;
}

async function dispatch(cmd, ctx) {
  switch (cmd) {
    case "version": return versionAction(ctx);
    case "feed": return feedAction(ctx);
    default: return runAction(cmd, ctx);
  }
}

async function main() {
  const started = Date.now();
  const parsed = parseArgs(process.argv.slice(2));
  const cmd = parsed.cmd;
  const ctx = makeContext(parsed);
  const ms = () => Math.max(0, Math.round(Date.now() - started));
  ctx.emit = (o) => {
    try { process.stdout.write(JSON.stringify(o) + "\n"); } catch {}
  };
  ctx.emit({ type: "header", protocol: 1, sidecar: SIDECAR_NAME, cmd });
  let extra = null;
  try {
    if (!cmd) throw new MfError("usage", "missing command");
    if (!IMPLEMENTED_COMMANDS.includes(cmd)) throw new MfError("usage", `unknown command: ${cmd}`);
    if (TERMINAL_COMMANDS.has(cmd)) {
      const t = ctx.opt("--terminal");
      if (t == null) throw new MfError("usage", `${cmd} needs --terminal <addr>`);
    }
    extra = await dispatch(cmd, ctx);
  } catch (e) {
    const isMf = e && e.name === "MfError";
    let code = isMf && KNOWN_ERRORS.has(e.code) ? e.code : "core";
    let message = String(e?.message ?? e ?? "unknown error");
    if (!isMf && e && e.code && ["ENOENT", "EACCES", "EPERM", "EISDIR"].includes(e.code)) {
      code = "read";
      message = e.message || "could not read the file";
    }
    ctx.emit({ type: "error", code, message });
    const end = { type: "end", ok: false, ms: ms() };
    if (extra && typeof extra === "object") Object.assign(end, extra);
    ctx.emit(end);
    process.exitCode = 0;
    return;
  }
  const end = { type: "end", ok: true, ms: ms() };
  if (extra && typeof extra === "object") Object.assign(end, extra);
  ctx.emit(end);
  process.exitCode = 0;
}

main().catch((e) => {
  try { process.stdout.write(JSON.stringify({ type: "error", code: "core", message: String(e?.message ?? e) }) + "\n"); } catch {}
});
