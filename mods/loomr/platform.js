// Platform and path helpers for the QuickJS mod sandbox: pure string logic, no node:path/fs.
import { appHome, readTextFile, window } from "herdr";

// "\\?\\C:\\x" -> "C:\\x" (also keeps POSIX paths untouched).
export const stripExtended = (p) => String(p ?? "").replace(/^\\\\\?\\/, "");

// Prefer Herdr's window platform; when no window exists (herdr-app check, unit tests), fall back to the path.
export function isWindows(p) {
  const w = typeof window === "function" ? window() : null;
  if (w) return w.platform === "windows";
  const s = String(p ?? "");
  return /^[A-Za-z]:/.test(s) || s.includes("\\");
}

export const isAbsPath = (p) => {
  const s = String(p ?? "");
  return s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s);
};

// Joins path segments with the platform's separator, trimming duplicate boundary slashes.
export function joinPath(base, ...parts) {
  const win = isWindows(base), sep = win ? "\\" : "/";
  const raw = String(base ?? "");
  let out = raw.replace(/[\\/]+$/, "");
  if (!out && /^[\\/]/.test(raw)) out = sep;
  if (win) out = out.replace(/\//g, "\\"); else out = out.replace(/\\/g, "/");
  for (const part of parts) {
    const p = String(part ?? "").replace(/[\\/]+/g, sep).replace(/^[\\/]+|[\\/]+$/g, "");
    if (!p) continue;
    out = out === sep ? `${sep}${p}` : out ? `${out}${sep}${p}` : p;
  }
  return out;
}

let cache = { home: null, bin: null };
export const forgetLoomrBin = () => { cache = { home: null, bin: null }; };
// The loomr CLI: <appHome>/loomr/paths.json names it after install (a GUI started before PATH changed
// cannot find "loomr" by name); else "loomr" on PATH. Read once per app home.
export async function loomrBin() {
  const home = appHome();
  if (cache.home === home && cache.bin !== null) return cache.bin;
  let bin = "loomr";
  try {
    const raw = await readTextFile(joinPath(home, "loomr", "paths.json"));
    if (raw) {
      const j = JSON.parse(raw);
      if (typeof j?.loomr === "string" && j.loomr) bin = j.loomr;
    }
  } catch { /* fall back to PATH */ }
  cache = { home, bin };
  return bin;
}
// Test reset hook (stub herdr reset()).
if (typeof globalThis !== "undefined") globalThis.__loomrForgetBin = forgetLoomrBin;
