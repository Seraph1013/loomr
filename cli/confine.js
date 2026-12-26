import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { atomicReplace } from "./modfeed/win.js";
import { basename, dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { clip } from "../core/view.js";
import { winboxUsable } from "./winbox.js";
import { CD_EVAL, CD_EXEC } from "../core/contract.js";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec", SERVE_PORT = 4200, DRAFT_BYTES = 256 * 1024;
export const OUTBOX_KINDS = ["progress", "evidence", "blocked", "reply"], ENGINES = ["claude", "agy", "pi", "codex"];
const DRAFT_FIELDS = ["body", "evidence", "options", "blocked_kind", "blocked_head", "dead_ends"];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, META_KEYS = ["thread", "attempt", "author", "repo"], META_BYTES = 4096;
const BRANCH = /^(?!\/|.*\/\/|.*\/$|.*\.\.|.*\.lock$|.*@\{)[A-Za-z0-9._\/-]+$/;
const isText = (v) => typeof v === "string" && v.length > 0;
export const HOST_SECRET_ENV = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GITLAB_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN", "LOOMR_DECISION_API_KEY", "JEV_API_KEY", "JEV_OMNI_API_KEY",
  "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "GOOGLE_APPLICATION_CREDENTIALS", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY",
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY"];
const ENGINE_ENV = { claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"], codex: ["OPENAI_API_KEY", "CODEX_API_KEY"], agy: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  pi: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY"] };
export const scrubbedEnv = (engine) => HOST_SECRET_ENV.filter((k) => !(ENGINE_ENV[engine] ?? []).includes(k));

export const SAFE_GIT = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
export function isPrivateClone(dir) {
  try { return lstatSync(join(dir, ".git")).isDirectory(); } catch { return false; }
}

const onPath = (name, env, exists) => (env.PATH ?? "").split(":").filter(Boolean).map((d) => join(d, name)).find(exists) ?? null;
let seatbeltApplies = null;
const seatbeltUsable = () => (seatbeltApplies ??= Bun.spawnSync([SANDBOX_EXEC, "-p", "(version 1)(allow default)", "/usr/bin/true"]).exitCode === 0);
export function detectSandbox(env = process.env, { platform = process.platform, exists = existsSync, usable = platform === "win32" ? winboxUsable : seatbeltUsable } = {}) {
  if (platform === "darwin") return exists(SANDBOX_EXEC) && usable() ? "sandbox-exec" : null;
  if (platform === "linux") return onPath("bwrap", env, exists) ? "bwrap" : null;
  return platform === "win32" && usable() ? "winbox" : null;
}

export function realPath(p) {
  const abs = resolve(p);
  try { return realpathSync(abs); } catch {}
  const up = dirname(abs);
  return up === abs ? abs : join(realPath(up), basename(abs));
}
const regexQuote = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
export const claudeSlug = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, "-");

export function engineState(engine, { home, workspace, uid }) {
  if (engine == null) return [];
  const c = home + "/.claude", a = home + "/.gemini/antigravity-cli", p = home + "/.pi/agent", x = home + "/.codex", slug = claudeSlug(workspace);
  const sub = (base, names) => names.map((n) => ["subpath", base + "/" + n]);
  const STATE = {
    claude: () => [["subpath", c + "/projects/" + slug], ...sub(c, ["session-env", "sessions", "file-history", "shell-snapshots", "tasks"]), ["literal", c + "/history.jsonl"],
      ["literal", home + "/.claude.json"], ["literal", home + "/.claude.json.lock"], ["prefix", home + "/.claude.json.tmp."], ["subpath", home + "/.local/state/claude/locks"],
      ["subpath", home + "/Library/Caches/claude-cli-nodejs/" + slug], ["subpath", "/private/tmp/claude-" + uid + "/" + slug], ["subpath", "/private/tmp/cc-socks"],
      ["regex", "", "/private/tmp/claude-[0-9a-f]+-cwd$"]],
    agy: () => [...sub(a, ["log", "crashes", "cache", "conversations", "brain", "presence", "daemon", "implicit", "annotations", "scratch"]),
      ...["conversation_summaries.db", "history.jsonl", "jetski_state.pbtxt", "jetbox_summaries_proto.pb", "last_check.timestamp", "cli.log", "installation_id"].map((n) => ["prefix", a + "/" + n])],
    pi: () => [["subpath", p + "/sessions"], ...sub(p, ["settings.json.lock", "trust.json.lock", "auth.json.lock", "models-store.json.lock", "install/update.lock"])],
    codex: () => [["regex", x, "/[a-z0-9_]+\\.sqlite(-wal|-shm|-journal)?$"], ...["installation_id", "models_cache.json", "memories.lock"].map((n) => ["literal", x + "/" + n]),
      ...sub(x, ["sessions", "archived_sessions", "log", "tmp", ".tmp", "shell_snapshots", "thread-writer-locks", "mcp-oauth-locks", "cache"])],
  };
  if (!STATE[engine]) throw new Error("unknown engine " + JSON.stringify(engine) + ": one of " + ENGINES.join(", ") + ", or null");
  return STATE[engine]();
}

export function darwinProfile({ workspace, tmp, outbox = null, engine = null, denyPorts = [SERVE_PORT], home, uid = 0, darwinTemp = null, darwinCache = null, mode = "clone", gitDir = null, commonDir = null, branch = null }) {
  const params = {}, at = (key, value) => { if (!isText(value) || !value.startsWith("/")) throw new Error(key + " must be an absolute path, got " + JSON.stringify(value)); params[key] = value; return '(param "' + key + '")'; };
  const ports = denyPorts.map((n) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : (() => { throw new Error("denyPorts takes ports 1-65535, got " + JSON.stringify(n)); })()));
  if (mode !== "clone" && mode !== "worktree") throw new Error('mode is "clone" or "worktree"');
  if (!isText(home)) throw new Error("home is required");
  const allow = [], deny = [], unlink = [], objects = [];
  const WS = at("WS", workspace), TMP = at("TMP", tmp);
  allow.push("(subpath " + WS + ")", "(subpath " + TMP + ")"); unlink.push("(literal " + WS + ")");
  if (outbox) { const OB = at("OUTBOX", outbox); allow.push("(subpath " + OB + ")"); unlink.push("(literal " + OB + ")"); }
  if (darwinTemp) allow.push("(subpath " + at("DARWIN_T", darwinTemp) + ")");
  if (darwinCache) allow.push("(subpath " + at("DARWIN_C", darwinCache) + ")");
  allow.push('(literal "/dev/null")', '(literal "/dev/ptmx")', '(regex #"^/dev/tty")');
  if (mode === "worktree") {
    if (!isText(branch) || !BRANCH.test(branch)) throw new Error("worktree mode needs a plain branch name, got " + JSON.stringify(branch));
    const GD = at("GITDIR", gitDir);
    at("COMMON", commonDir);
    const cat = (k, rel) => '(string-append (param "' + k + '") "' + rel + '")';
    at("COMMON_RE", regexQuote(commonDir));
    const parts = branch.split("/"), ns = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
    allow.push("(subpath " + GD + ")", "(subpath " + cat("COMMON", "/objects") + ")", "(literal " + cat("COMMON", "/packed-refs.lock") + ")",
      ...["refs/heads/", "logs/refs/heads/"].flatMap((r) => [branch, branch + ".lock", ...ns].map((n) => "(literal " + cat("COMMON", "/" + r + n) + ")")));
    deny.push("(literal " + cat("WS", "/.git") + ")", ...["commondir", "gitdir", "config.worktree"].map((n) => "(literal " + cat("GITDIR", "/" + n) + ")"), "(subpath " + cat("COMMON", "/objects/info") + ")");
    unlink.push("(literal " + GD + ")", "(literal " + cat("COMMON", "/objects") + ")", '(regex (string-append "^" (param "COMMON_RE") "/objects/[0-9a-f][0-9a-f]$"))');
    objects.push('(regex (string-append "^" (param "COMMON_RE") "/objects/[0-9a-f][0-9a-f]/[0-9a-f]+$"))', '(regex (string-append "^" (param "COMMON_RE") "/objects/pack/pack-[0-9a-f]+\\\\."))');
  }
  engineState(engine, { home, workspace, uid }).forEach(([match, path, tail], i) => {
    const key = "S" + i;
    if (match === "regex") { if (path) at(key, regexQuote(path)); allow.push('(regex (string-append "^" ' + (path ? '(param "' + key + '")' : '""') + ' "' + tail.replace(/\\/g, "\\\\") + '"))'); return; }
    allow.push("(" + match + " " + at(key, path) + ")");
    if (match === "subpath") unlink.push("(literal (param \"" + key + "\"))");
  });
  const secrets = [["SSH", "subpath", "/.ssh"], ["AWS", "subpath", "/.aws"], ["GH", "subpath", "/.config/gh"], ["LOOMR", "subpath", "/.config/loomr"], ["NETRC", "literal", "/.netrc"]].map(([k, m, rel]) => "(" + m + " " + at(k, home + rel) + ")");
  const profile = ["(version 1)", "(allow default)", "(deny file-write*)", "(allow file-write*\n  " + allow.join("\n  ") + ")",
    ...(deny.length ? ["(deny file-write*\n  " + deny.join("\n  ") + ")"] : []),
    "(deny file-write-unlink\n  " + unlink.join("\n  ") + ")",
    ...(objects.length ? ["(deny file-write-data file-write-unlink file-write-mode\n  " + objects.join("\n  ") + ")"] : []),
    "(deny file-read*\n  " + secrets.join("\n  ") + ")",
    ...(ports.length ? ["(deny network-outbound\n  " + ports.map((n) => '(remote ip "localhost:' + n + '")').join("\n  ") + ")"] : []),
    "(deny network-outbound (remote unix-socket))",
    '(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")) (remote unix-socket (subpath ' + TMP + ")))",
    '(allow process-exec (literal "/bin/ps") (with no-sandbox))'].join("\n") + "\n";
  return { profile, params };
}

export function bwrapArgv({ bwrap, argv, workspace, tmp, outbox = null, engine = null, denyPorts = [SERVE_PORT], home, mode = "clone", exists = existsSync }) {
  if (engine != null) throw new Error("bwrap cannot confine an engine: its state set needs rules bubblewrap lacks; run engines under sandbox-exec");
  if (mode !== "clone") throw new Error("bwrap confines a private clone only");
  const bind = [workspace, tmp, ...(outbox ? [outbox] : [])].flatMap((p) => ["--bind", p, p]);
  const mask = [home + "/.ssh", home + "/.aws", home + "/.config/gh", home + "/.config/loomr", home + "/.local/state/herdr-core", home + "/.config/herdr-app"].filter(exists).flatMap((p) => ["--tmpfs", p]);
  const netrc = exists(home + "/.netrc") ? ["--ro-bind", "/dev/null", home + "/.netrc"] : [];
  return [bwrap, "--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", ...bind, ...mask, ...netrc, ...(denyPorts.length ? ["--unshare-net"] : []),
    ...scrubbedEnv(engine).flatMap((k) => ["--unsetenv", k]), "--setenv", "TMPDIR", tmp, ...(outbox ? ["--setenv", "LOOMR_OUTBOX", outbox] : []), "--", ...argv];
}

export const selfArgv = () => [process.execPath, ...(/^(\/\$bunfs\/|[A-Z]:[\\/]~BUN[\\/])/i.test(Bun.main) ? [] : [join(import.meta.dir, "main.js")])];
function plainArgv(argv) {
  const sets = {}, unsets = [];
  let i = 0, cwd = null;
  if (argv[0] === "env") for (i = 1; i < argv.length; i++) {
    if (argv[i] === "-u") unsets.push(argv[++i]);
    else if (/^[A-Za-z_]\w*=/.test(argv[i])) sets[argv[i].slice(0, argv[i].indexOf("="))] = argv[i].slice(argv[i].indexOf("=") + 1);
    else break;
  }
  let rest = argv.slice(i);
  if (rest[0] === "sh" && rest[1] === "-c") {
    if (rest[2] === CD_EXEC || rest[2] === CD_EVAL) cwd = resolve(rest[3]);
    rest = rest[2] === CD_EXEC ? rest.slice(4) : ["cmd.exe", "/d", "/s", "/c", rest[2] === CD_EVAL ? rest[4] : rest[2]];
  }
  return { rest, opts: [...unsets.flatMap((k) => ["--unset", k]), ...Object.entries(sets).flatMap(([k, v]) => ["--set", k + "=" + v])], cwd };
}
export function unconfinedArgv(argv, cwd, platform = process.platform) {
  if (platform !== "win32") return argv;
  const p = plainArgv(argv);
  return [...selfArgv(), "confine", "--off", "--cwd", p.cwd ?? cwd, ...p.opts, "--", ...p.rest];
}
export function workerDir(feedFile, slug, name) { const dir = join(dirname(resolve(feedFile)), "workers", slug, name); mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; }

const getconf = (name) => { const r = Bun.spawnSync(["getconf", name]); return r.exitCode === 0 ? String(r.stdout).trim() || null : null; };
function gitDirOf(workspace) {
  const text = readFileSync(join(workspace, ".git"), "utf8"), m = /^gitdir: (.+)$/m.exec(text);
  if (!m) throw new Error(workspace + "/.git names no gitdir: worktree mode needs a linked worktree");
  return realPath(resolve(workspace, m[1].trim()));
}
export function confineArgv({ argv, workspace, tmp, outbox = null, engine = null, denyPorts = [SERVE_PORT], env = process.env, mode = "clone", commonDir = null, branch = null, sandbox = detectSandbox(env), stateHome = null, darwinTemp, darwinCache, uid = process.getuid?.() ?? 0 }) {
  if (!Array.isArray(argv) || !argv.length || !argv.every(isText)) throw new Error("argv must be a non-empty string[]");
  if (!sandbox) throw new Error("no OS sandbox here: need " + SANDBOX_EXEC + " (macOS), bwrap on PATH (Linux) or the write sandbox of loomr confine (Windows)");
  if (!isText(workspace) || !isText(tmp)) throw new Error("workspace and tmp are required");
  if (sandbox === "winbox") {
    if (mode !== "clone") throw new Error("the Windows sandbox confines a private clone only");
    const p = plainArgv(argv), at = realPath(workspace);
    return { argv: [...selfArgv(), "confine", "--ws", at, "--tmp", realPath(tmp), ...(outbox ? ["--outbox", realPath(outbox)] : []), ...(stateHome ? ["--home", stateHome] : []), ...(engine ? ["--engine", engine] : []), "--cwd", p.cwd ?? at, ...p.opts, "--", ...p.rest], profile: null, params: {} };
  }
  const home = realPath(env.HOME ?? "/"), ws = realPath(workspace), tp = realPath(tmp), ob = outbox ? realPath(outbox) : null;
  const vars = ["TMPDIR=" + tp + "/", ...(ob ? ["LOOMR_OUTBOX=" + ob] : [])];
  if (sandbox === "bwrap") return { argv: bwrapArgv({ bwrap: onPath("bwrap", env, existsSync), argv, workspace: ws, tmp: tp, outbox: ob, engine, denyPorts, home, mode }), profile: null, params: {} };
  if (sandbox !== "sandbox-exec") throw new Error("unknown sandbox " + JSON.stringify(sandbox));
  const dt = darwinTemp === undefined ? getconf("DARWIN_USER_TEMP_DIR") : darwinTemp, dc = darwinCache === undefined ? getconf("DARWIN_USER_CACHE_DIR") : darwinCache;
  const wt = mode === "worktree" ? { gitDir: gitDirOf(ws), commonDir: realPath(commonDir ?? (() => { throw new Error("worktree mode needs commonDir"); })()), branch } : {};
  const { profile, params } = darwinProfile({ workspace: ws, tmp: tp, outbox: ob, engine, denyPorts, home, uid, darwinTemp: dt && realPath(dt), darwinCache: dc && realPath(dc), mode, ...wt });
  return { argv: [SANDBOX_EXEC, ...Object.entries(params).flatMap(([k, v]) => ["-D", k + "=" + v]), "-p", profile, "/usr/bin/env", ...scrubbedEnv(engine).flatMap((k) => ["-u", k]), ...vars, ...argv], profile, params };
}

export const outboxRoot = (feedFile) => join(dirname(resolve(feedFile)), "outbox");
const META_EXTRA = ["clone", "origin", "branch", "base"];
const metaPath = (root, attemptId) => join(root, attemptId + ".meta.json");

function checkMeta(meta) {
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) throw new Error("outbox meta must be an object");
  for (const k of META_KEYS) if (!isText(meta[k])) throw new Error("outbox meta needs " + k);
  if (meta.role !== undefined && meta.role !== "worker") throw new Error("an outbox belongs to a worker, not " + JSON.stringify(meta.role));
  return { thread: meta.thread, attempt: meta.attempt, author: meta.author, repo: meta.repo, role: "worker", ...Object.fromEntries(META_EXTRA.filter((k) => isText(meta[k])).map((k) => [k, meta[k]])) };
}

export function prepareOutbox(root, attemptId, meta) {
  if (!NAME.test(attemptId ?? "") || attemptId.endsWith(".meta.json")) throw new Error("bad outbox attempt id: " + JSON.stringify(attemptId));
  const trusted = checkMeta(meta), dir = join(root, attemptId), path = metaPath(root, attemptId), tmp = join(root, "." + attemptId + "." + process.pid + ".meta.tmp");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(tmp, JSON.stringify(trusted) + "\n", { mode: 0o600 });
  try { atomicReplace(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error(dir + " is not a directory");
  return dir;
}

export function readOutboxMeta(outboxDir) {
  const path = metaPath(dirname(outboxDir), basename(outboxDir));
  try { const st = lstatSync(path); if (!st.isFile() || st.size > META_BYTES) return null; return checkMeta(JSON.parse(readFileSync(path, "utf8"))); } catch { return null; }
}

export function writeOutboxDraft(outboxDir, draft) {
  const text = JSON.stringify(draft), bytes = Buffer.byteLength(text);
  if (bytes > DRAFT_BYTES) throw new Error("outbox draft is " + bytes + " bytes, over the " + DRAFT_BYTES + " cap");
  const name = Math.floor((performance.timeOrigin + performance.now()) * 1000).toString(36).padStart(12, "0") + "-" + [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const tmp = join(outboxDir, name + ".tmp"), path = join(outboxDir, name + ".json");
  writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
  try { atomicReplace(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  return path;
}

function readDraft(path) {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return { why: "symlink" };
  if (!st.isFile()) return { why: "not a regular file" };
  if (st.nlink !== 1) return { why: "hard link" };
  if (st.size > DRAFT_BYTES) return { why: "over " + DRAFT_BYTES + " bytes" };
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const f = fstatSync(fd);
    if (!f.isFile() || f.ino !== st.ino || f.size > DRAFT_BYTES) return { why: "changed while read" };
    const buf = Buffer.alloc(f.size), n = f.size ? readSync(fd, buf, 0, f.size, 0) : 0;
    return { text: buf.subarray(0, n).toString("utf8") };
  } finally { closeSync(fd); }
}

function eventOf(text, meta, key) {
  let d;
  try { d = JSON.parse(text); } catch { return { why: "not JSON" }; }
  if (d === null || typeof d !== "object" || Array.isArray(d)) return { why: "not an object" };
  if (!OUTBOX_KINDS.includes(d.kind)) return { why: "kind " + JSON.stringify(d.kind) + " is not one of " + OUTBOX_KINDS.join("|") };
  const own = Object.fromEntries(DRAFT_FIELDS.filter((k) => d[k] != null).map((k) => [k, d[k]]));
  return { fields: { ...own, kind: d.kind, role: "worker", thread: meta.thread, repo: meta.repo, author: meta.author, attempt: meta.attempt, blocked_kind: own.blocked_kind ?? null,
    idempotency_key: "outbox:" + meta.thread + ":" + meta.attempt + ":" + (isText(d.idempotency_key) ? d.idempotency_key : key) } };
}

const noteOf = (meta, key, body) => ({ kind: "progress", role: "system", author: "loomr", thread: meta.thread, repo: meta.repo, attempt: meta.attempt, body, idempotency_key: [key, meta.thread, meta.attempt].join(":") });

export async function drainOutbox(root, { check, append }) {
  const out = { drained: [], refused: [], failed: [] }, why = (e) => String(e?.code ?? e?.message ?? e);
  const unlock = (p) => { if (!lstatSync(p).isDirectory()) return; chmodSync(p, 0o700); for (const f of readdirSync(p)) unlock(join(p, f)); };
  const remove = (file) => {
    try { rmSync(file, { recursive: true, force: true }); } catch {
      try { unlock(file); rmSync(file, { recursive: true, force: true }); } catch (e) { out.failed.push({ file, why: "cannot remove (" + why(e) + ")" }); }
    }
  };
  const read = (file, name, meta) => {
    const got = readDraft(file);
    if (got.why) return got;
    const ev = eventOf(got.text, meta, name);
    if (ev.fields) try { check(ev.fields); } catch (e) { return { why: String(e?.message ?? e), keep: got.text }; }
    return ev.why ? { why: ev.why, keep: got.text } : { fields: ev.fields, text: got.text };
  };
  let names;
  try { names = readdirSync(root).sort(); } catch (e) { if (e.code === "ENOENT") return out; throw e; }
  for (const name of names) {
    if (!NAME.test(name) || name.endsWith(".meta.json")) continue;
    const dir = join(root, name);
    let meta, files;
    try {
      if (!lstatSync(dir).isDirectory() || !(meta = readOutboxMeta(dir))) continue;
      files = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
    } catch (e) { out.refused.push({ file: dir, why: "cannot read (" + why(e) + ")" }); continue; }
    for (const f of files) {
      const file = join(dir, f), shown = ["outbox", name, f].join("/");
      try {
        let got = read(file, f, meta);
        if (got.fields) {
          try { out.drained.push({ file, event: await append(got.fields, meta) }); remove(file); continue; }
          catch (e) { if (e?.exit !== 2) throw e; got = { why: e.message, keep: got.text }; }
        }
        const kept = got.keep !== undefined, digest = createHash("sha256").update(got.why + "\0" + (got.keep ?? "")).digest("hex").slice(0, 16);
        await append(noteOf(meta, "outbox_refused:" + f + ":" + digest, "not delivered: loomr refused an outbox draft of " + meta.author + ": " + clip(got.why, 240) + ". " + (kept ? "Kept as " + shown + ".refused" : "Deleted " + shown)), meta);
        out.refused.push({ file, why: got.why });
        if (kept) renameSync(file, file + ".refused"); else remove(file);
      } catch (e) {
        if (e?.code === "ENOENT" && !existsSync(file)) continue;
        const said = clip([e?.code, e?.message ?? e].filter(Boolean).join(": "), 240);
        out.failed.push({ file, why: said });
        if (/^SQLITE_BUSY/.test(e?.code)) return out;
        try { await append(noteOf(meta, "outbox_held:" + f, "not delivered yet: an outbox draft of " + meta.author + " is kept at " + shown + " and tried again: " + said), meta); } catch {}
      }
    }
  }
  return out;
}
