// Cross-platform OS/path/process/shell helpers for Windows native support while keeping POSIX untouched.
import { existsSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const IS_WIN = process.platform === "win32";
export const DOC_EXTS = new Set(["md", "html", "htm", "pdf", "png", "svg"]);
export const PIC_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
export const SHELL_NAMES = new Set(["zsh", "bash", "fish", "sh", "shell", "nu", "pwsh", "powershell", "cmd", "conhost", "tmux", "wsl", "wt"]);

export function homeDir(env = process.env) {
  return env?.HOME || env?.USERPROFILE || (env?.HOMEDRIVE && env?.HOMEPATH ? env.HOMEDRIVE + env.HOMEPATH : "") || homedir();
}

export function pathEnv(env = process.env) {
  if (!env) return "";
  if (typeof env.PATH === "string") return env.PATH;
  if (IS_WIN) {
    if (typeof env.Path === "string") return env.Path;
    for (const [k, v] of Object.entries(env)) if (k.toLowerCase() === "path" && typeof v === "string") return v;
  }
  return "";
}

export function stripExtendedPrefix(p) {
  const s = String(p ?? "");
  if (s.startsWith("\\\\?\\UNC\\")) return "\\\\" + s.slice(8);
  if (s.startsWith("\\\\?\\")) return s.slice(4);
  return s;
}

export const isWinAbs = (p) => /^[A-Za-z]:[\\/]/.test(String(p ?? ""));
export const isAbsPath = (p) => String(p ?? "").startsWith("/") || isWinAbs(p);

export function normPath(p, win = IS_WIN) {
  const clean = stripExtendedPrefix(p);
  const abs = resolve(clean);
  return win ? abs.replace(/\//g, "\\").toLowerCase() : abs;
}

// Convert Git Bash / MSYS2 / Cygwin drive paths (/e/repo/x.js or /cygdrive/c/Users/x) to Windows paths (E:\repo\x.js).
export function msysToWinPath(p, win = IS_WIN) {
  const s = String(p ?? "");
  if (!win) return s;
  const cyg = /^\/cygdrive\/([a-zA-Z])(\/.*)?$/.exec(s);
  if (cyg) return cyg[1].toUpperCase() + ":" + (cyg[2] || "/").replace(/\//g, "\\");
  const msys = /^\/([a-zA-Z])(\/.*)?$/.exec(s);
  if (msys) return msys[1].toUpperCase() + ":" + (msys[2] || "/").replace(/\//g, "\\");
  return s;
}

export function isShellAgent(agent) {
  if (!agent) return false;
  const base = String(agent).trim().split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.(exe|cmd|bat|ps1|com)$/i, "").toLowerCase();
  return SHELL_NAMES.has(stem);
}

const WIN_EXTS_DEFAULT = [".exe", ".com", ".cmd", ".bat", ".ps1"];
function winExts(env) {
  const raw = env?.PATHEXT ?? env?.Pathext ?? "";
  const fromEnv = raw ? raw.split(";").map((e) => e.trim().toLowerCase()).filter(Boolean) : [];
  const merged = [...WIN_EXTS_DEFAULT];
  for (const e of fromEnv) if (!merged.includes(e)) merged.push(e);
  return merged;
}

function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

export function whichBin(name, env = process.env, { win = IS_WIN } = {}) {
  if (!name) return null;
  const raw = String(name);
  if (!win) {
    const p = pathEnv(env);
    if (!p && !raw.includes("/")) return null;
    if (typeof Bun !== "undefined" && typeof Bun.which === "function") return Bun.which(raw, { PATH: p });
    if (raw.includes("/")) return isFile(raw) ? raw : null;
    for (const dir of p.split(":").filter(Boolean)) {
      const hit = join(dir, raw);
      if (isFile(hit)) return hit;
    }
    return null;
  }
  const exts = winExts(env);
  const hasExt = /\.[a-z0-9]+$/i.test(basename(raw));
  const tryAt = (base) => {
    if (hasExt) return isFile(base) ? base : null;
    for (const ext of exts) {
      const hit = base + ext;
      if (isFile(hit)) return hit;
    }
    return isFile(base) ? base : null;
  };
  if (raw.includes("\\") || raw.includes("/")) return tryAt(raw);
  const dirs = pathEnv(env).split(";").map((d) => d.trim().replace(/^"|"$/g, "")).filter(Boolean);
  for (const dir of dirs) {
    const hit = tryAt(join(dir, raw));
    if (hit) return hit;
  }
  if (raw.toLowerCase() === "hc" || raw.toLowerCase() === "hc.exe") {
    const local = env?.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs", "herdr-core", "hc.exe") : null;
    if (local && isFile(local)) return local;
    const userBin = join(homeDir(env), ".local", "bin", "hc.exe");
    if (isFile(userBin)) return userBin;
  }
  return null;
}

function shimNodeExe(dir, env) {
  const localNode = join(dir, "node.exe");
  if (isFile(localNode)) return localNode;
  return whichBin("node", env, { win: true }) || "node.exe";
}

// Turn a shim's referenced file into an argv prefix: a native exe runs directly, a JS script runs via node.
function shimTargetPrefix(file, dir, env, { allowExtensionless = true } = {}) {
  let st;
  try { st = statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const ext = extname(file).toLowerCase();
  if (ext === ".exe" || ext === ".com") return [file];
  if (ext === ".js" || ext === ".cjs" || ext === ".mjs") return [shimNodeExe(dir, env), file];
  if (!ext && allowExtensionless) {
    let head = "";
    try { head = readFileSync(file, "utf8").slice(0, 256); } catch { return null; }
    if (/^#![^\n]*\bnode\b/.test(head)) return [shimNodeExe(dir, env), file];
  }
  return null;
}

// Parse standard npm .cmd shims to an argv prefix so multiline args bypass any command shell completely.
export function parseNpmCmdShim(cmdPath, env = process.env) {
  let text;
  try { text = readFileSync(cmdPath, "utf8"); } catch { return null; }
  if (!/%\*/.test(text)) return null;
  const dir = dirname(cmdPath);
  for (const m of text.matchAll(/"[%]~?dp0%?[\\/]([^"]+)"/gi)) {
    const raw = m[1];
    if (["node", "node.exe"].includes(basename(raw).toLowerCase())) continue;
    const prefix = shimTargetPrefix(join(dir, raw.replace(/\//g, "\\")), dir, env);
    if (prefix) return prefix;
  }
  return null;
}

// Some npm shims ship a .ps1 sibling that still names the JS entry point; read it only to unwrap, never run it.
function parseNpmPs1Shim(cmdPath, env = process.env) {
  const ps1 = cmdPath.replace(/\.(cmd|bat)$/i, ".ps1");
  if (ps1 === cmdPath) return null;
  let text;
  try { text = readFileSync(ps1, "utf8"); } catch { return null; }
  if (!/\$basedir/i.test(text) || !/\$args/i.test(text) || !/\bnode\b/i.test(text)) return null;
  const dir = dirname(cmdPath);
  for (const m of text.matchAll(/["']\$basedir[\\/]([^"']+)["']/gi)) {
    const raw = m[1];
    if (raw.includes("$")) continue;
    const rel = raw.replace(/[\\/]+/g, "\\");
    if (["node", "node.exe"].includes(basename(rel).toLowerCase())) continue;
    if (!/\.(?:c?js|mjs)$/i.test(rel)) continue;
    const prefix = shimTargetPrefix(join(dir, rel), dir, env, { allowExtensionless: false });
    if (prefix) return prefix;
  }
  return null;
}

export function resolveWinSpawn(argv, env = process.env, { win = IS_WIN } = {}) {
  if (!win || !Array.isArray(argv) || !argv.length) return argv;
  const [cmd, ...args] = argv;
  const hit = whichBin(cmd, env, { win: true }) || cmd;
  if (/\.(cmd|bat)$/i.test(hit)) {
    const shim = parseNpmCmdShim(hit, env) || parseNpmPs1Shim(hit, env);
    if (shim) return [...shim, ...args];
    throw new Error(`Unsupported Windows batch entrypoint "${hit}": refusing to spawn through a command shell; use a native .exe or Node/npm shim.`);
  }
  if (/\.ps1$/i.test(hit)) {
    const ps = whichBin("pwsh", env, { win: true }) || whichBin("powershell", env, { win: true }) || "powershell.exe";
    return [ps, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", hit, ...args];
  }
  return [hit, ...args];
}

const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));
export function sleepSync(ms) {
  Atomics.wait(SLEEP_ARR, 0, 0, Math.max(1, ms));
}

export function atomicReplace(tmpPath, dstPath, { attempts = 8, delayMs = 30 } = {}) {
  for (let i = 0; ; i++) {
    try {
      renameSync(tmpPath, dstPath);
      return;
    } catch (err) {
      if (!IS_WIN || i >= attempts - 1 || !["EPERM", "EBUSY", "EACCES"].includes(err?.code)) throw err;
      sleepSync(delayMs * (i + 1));
    }
  }
}

export function selfLaunchArgv(feedJsUrl) {
  const exe = basename(process.execPath).toLowerCase();
  const isRuntime = exe === "bun" || exe === "bun.exe" || exe === "node" || exe === "node.exe";
  return isRuntime ? [process.execPath, fileURLToPath(feedJsUrl)] : [process.execPath];
}

// Shared quoted() contract with mods/loomr/composer.js and cli/orch-bridge.js.
export function quotedPath(path) {
  const s = String(path ?? "");
  const winStyle = s.includes("\\") || isWinAbs(s);
  if (winStyle) {
    return /^[A-Za-z0-9_\\\/.,:@%+=~-]+$/.test(s) ? s : '"' + s.replace(/"/g, '\\"') + '"';
  }
  return /^[A-Za-z0-9_\/.,:@%+=~-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'";
}

// Strict open-check path validation (Opus B2): rejects UNC, \\?\, \\.\, NTFS ADS, trailing dot/space, symlinks to disallowed exts.
export function validateOpenCheckPath(rawPath, allowedExts = DOC_EXTS, { underDir = null, win = IS_WIN } = {}) {
  const s = String(rawPath ?? "");
  if (!s || s.length > 4096 || s.includes("\0")) return { ok: false, why: "File not found." };
  if (win) {
    if (s.startsWith("\\\\") || s.startsWith("//")) return { ok: false, why: "Flockbook does not open this file." };
    if (!isWinAbs(s)) return { ok: false, why: "Not a full path." };
    if (s.slice(2).includes(":")) return { ok: false, why: "Flockbook does not open this file." };
    const segs = s.slice(2).split(/[\\/]+/).filter(Boolean);
    if (segs.some((seg) => /[. ]$/.test(seg))) return { ok: false, why: "Flockbook does not open this file." };
  } else if (!s.startsWith("/")) {
    return { ok: false, why: "Not a full path." };
  }
  let real;
  try { real = stripExtendedPrefix(realpathSync(s)); } catch { return { ok: false, why: "File not found." }; }
  if (win) {
    if (real.startsWith("\\\\") || !isWinAbs(real) || real.slice(2).includes(":")) return { ok: false, why: "Flockbook does not open this file." };
    const rSegs = real.slice(2).split(/[\\/]+/).filter(Boolean);
    if (rSegs.some((seg) => /[. ]$/.test(seg))) return { ok: false, why: "Flockbook does not open this file." };
  }
  let st;
  try { st = statSync(real); } catch { return { ok: false, why: "File not found." }; }
  if (!st.isFile()) return { ok: false, why: "Not a file." };
  const ext = extname(real).slice(1).toLowerCase();
  if (!ext || !allowedExts.has(ext)) return { ok: false, why: "Flockbook does not open this kind of file." };
  if (underDir) {
    let root;
    try { root = normPath(realpathSync(underDir), win); } catch { return { ok: false, why: "Flockbook does not open this file." }; }
    const sep = win ? "\\" : "/";
    const nr = normPath(real, win);
    if (!nr.startsWith(root.endsWith(sep) ? root : root + sep)) return { ok: false, why: "Flockbook does not open this file." };
  }
  return { ok: true, path: real };
}

let shell32;
// Opens a validated local file with zero shell invocation (Windows: shell32!ShellExecuteW).
export async function openSafeLocalFile(realPath) {
  if (IS_WIN) {
    if (!shell32) {
      const { dlopen, FFIType } = await import("bun:ffi");
      shell32 = dlopen("shell32.dll", {
        ShellExecuteW: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32],
          returns: FFIType.ptr,
        },
      });
    }
    const { ptr } = await import("bun:ffi");
    const verb = Buffer.from("open\0", "utf16le");
    const file = Buffer.from(realPath + "\0", "utf16le");
    const res = Number(shell32.symbols.ShellExecuteW(null, ptr(verb), ptr(file), null, null, 1));
    if (!(res > 32)) throw new Error(`ShellExecuteW failed with code ${res}`);
    return;
  }
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  const r = Bun.spawnSync([cmd, realPath], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd} exited ${r.exitCode}`);
}
