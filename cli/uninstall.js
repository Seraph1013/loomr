// Herdr JSON side of uninstall.sh: the two keys.json entries install.sh / patch.js add, the active layout in shared.json
// when it names a layout uninstall.sh removed, and (purge only) the loomr / loomr-flockbook / spec01 mod state in shared.json.
// Pure core + a tiny CLI: bun cli/uninstall.js herdr <herdr-home> --gone <layout,…> [--purge-state] [--dry-run]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicReplace } from "./platform.js";

export const ADDED_KEYS = ["loomr", "loomr-flockbook"]; // keys.json "layout:<name>" entries install.sh copies from layout:flockbook
export const STATE_PREFIXES = ["loomr.", "loomr-flockbook.", "spec01."];

// keys: parsed keys.json, shared: parsed shared.json (either may be null). Returns the next objects (null: unchanged) and what changed.
export function cleanHerdr({ keys, shared }, { gone = [], purge = false, fallback = null } = {}) {
  const notes = [], goneSet = new Set(gone);
  let nextKeys = null, nextShared = null;
  if (keys && typeof keys === "object") {
    const drop = ADDED_KEYS.filter((n) => goneSet.has(n) && Object.hasOwn(keys, "layout:" + n));
    if (drop.length) {
      nextKeys = Object.fromEntries(Object.entries(keys).filter(([k]) => !drop.some((n) => k === "layout:" + n)));
      notes.push(...drop.map((n) => "keys.json: layout:" + n));
    }
  }
  if (shared && typeof shared === "object") {
    let s = shared;
    if (typeof s.layout === "string" && goneSet.has(s.layout)) {
      const was = s.layout;
      s = { ...s };
      if (fallback) s.layout = fallback; else delete s.layout;
      notes.push("shared.json: layout " + was + " → " + (fallback ?? "(Herdr default)"));
    }
    if (purge) {
      const stale = Object.keys(s).filter((k) => STATE_PREFIXES.some((p) => k.startsWith(p)));
      if (stale.length) { s = Object.fromEntries(Object.entries(s).filter(([k]) => !stale.includes(k))); notes.push("shared.json: " + stale.length + " mod state keys (" + STATE_PREFIXES.map((p) => p + "*").join(" ") + ")"); }
    }
    if (s !== shared) nextShared = s;
  }
  return { keys: nextKeys, shared: nextShared, notes };
}

const readJson = (path) => {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { console.error("skip   " + path + ": not valid JSON, left untouched"); return null; }
};
const writeJson = (path, value, compact) => {
  const tmp = path + ".loomr.tmp";
  writeFileSync(tmp, compact ? JSON.stringify(value) : JSON.stringify(value, null, 2) + "\n");
  atomicReplace(tmp, path);
};

if (import.meta.main) {
  const [cmd, home, ...rest] = process.argv.slice(2);
  if (cmd !== "herdr" || !home) { console.error("usage: bun cli/uninstall.js herdr <herdr-home> --gone <a,b> [--purge-state] [--dry-run]"); process.exit(2); }
  const at = rest.indexOf("--gone"), gone = at >= 0 ? (rest[at + 1] ?? "").split(",").filter(Boolean) : [];
  const dry = rest.includes("--dry-run"), purge = rest.includes("--purge-state");
  const keysPath = join(home, "keys.json"), sharedPath = join(home, "shared.json");
  const sharedText = existsSync(sharedPath) ? readFileSync(sharedPath, "utf8") : "";
  const fallback = existsSync(join(home, "layouts/flockbook.json")) && !gone.includes("flockbook") ? "flockbook" : null;
  const r = cleanHerdr({ keys: readJson(keysPath), shared: readJson(sharedPath) }, { gone, purge, fallback });
  for (const n of r.notes) console.log((dry ? "would  drop " : "drop   ") + n);
  if (!dry && r.keys) writeJson(keysPath, r.keys, false);
  if (!dry && r.shared) writeJson(sharedPath, r.shared, !sharedText.trimStart().startsWith("{\n"));
}
