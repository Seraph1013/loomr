import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { atomicReplace } from "./modfeed/win.js";
import { join } from "node:path";
import { spawnExec } from "./runtime.js";

export const DEFAULT_CLOSURES = {
  web: ["web/", "cli/", "core/", "skills/loomr/SKILL.md", "package.json", ".loomr/contract.json"],
  mods: ["mods/", "core/", "tests/loomr/", "tests/panel.test.mjs", "tests/panel-outline.test.mjs", "tests/stage-mod.mjs", "cli/", "web/dist/index.html", "skills/loomr/SKILL.md", "package.json", ".loomr/contract.json"],
  cli: ["cli/", "core/", "tests/", "scripts/", "mods/", "web/src/", "web/dist/index.html", "skills/loomr/SKILL.md", "package.json", ".loomr/contract.json"],
};

export const ACTION_CLOSURES = {
  ...DEFAULT_CLOSURES,
  "web-smoke": ["web/", "cli/", "core/", "mods/", "skills/loomr/SKILL.md", "tests/fake-agent.js", "scripts/harness.sh", "package.json", "bunfig.toml", ".loomr/contract.json"],
};

const MATCHERS = new Map();
function compile(pattern) {
  const p = pattern.replace(/^(\.\/)+/, ""), folder = p.endsWith("/") ? p : p + "/";
  const glob = p.includes("*") ? new Bun.Glob((p.endsWith("/") ? p + "**" : p).replace(/[[\]{}?!\\]/g, "\\$&")) : null;
  return (path) => p === "*" || p === path || path.startsWith(folder) || Boolean(glob?.match(path));
}
const matcherOf = (pattern) => { if (!MATCHERS.has(pattern)) MATCHERS.set(pattern, compile(pattern)); return MATCHERS.get(pattern); };
const inside = (patterns, path) => patterns.some((p) => matcherOf(p)(path));

export async function closureKey({ repoDir, ref = "HEAD", patterns, extra = [], exec = spawnExec }) {
  const r = await exec(["git", "-C", repoDir, "ls-tree", "-r", "--full-tree", "-z", "--end-of-options", ref]);
  if (r.code !== 0) throw new Error("cannot list " + ref + " in " + repoDir + ": " + String(r.stderr || r.stdout).trim().split("\n")[0]);
  const entries = String(r.stdout).split("\0").filter((e) => e && inside(patterns, e.slice(e.indexOf("\t") + 1)));
  if (!entries.length) throw new Error("the closure covers no file of " + ref + ": " + patterns.join(", "));
  return new Bun.CryptoHasher("sha256").update(JSON.stringify([entries, extra])).digest("hex");
}

function receiptPath(cacheDir, action, key) {
  for (const part of [action, key]) if (!/^\w[\w.-]*$/.test(String(part))) throw new Error("not a cache file name: " + JSON.stringify(part));
  return join(cacheDir, action + "-" + key + ".json");
}

export function readActionCache(cacheDir, action, key) {
  const path = receiptPath(cacheDir, action, key);
  try {
    const r = JSON.parse(readFileSync(path, "utf8"));
    return r?.ok === true && r.action === action && r.key === key ? r : null;
  } catch { return null; }
}

export function writeActionCache(cacheDir, action, key, receipt) {
  if (receipt?.ok !== true) throw new Error("only a passing " + action + " is cached");
  const path = receiptPath(cacheDir, action, key), tmp = path + "." + crypto.randomUUID() + ".tmp";
  const full = { ok: true, key, action, ts: receipt.ts ?? new Date().toISOString(), summary: receipt.summary ?? null };
  mkdirSync(cacheDir, { recursive: true });
  try { writeFileSync(tmp, JSON.stringify(full) + "\n"); atomicReplace(tmp, path); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
  return full;
}

export const touchedClosures = (changedFiles, closures = DEFAULT_CLOSURES) => Object.keys(closures).filter((name) => changedFiles.some((f) => inside(closures[name], f)));

export function areClosuresDisjoint(filesA, filesB, closures = DEFAULT_CLOSURES) {
  const reach = (files) => { const each = (files ?? []).map((f) => touchedClosures([f], closures)); return each.length && each.every((names) => names.length) ? new Set(each.flat()) : null; };
  const a = reach(filesA), b = a && reach(filesB);
  return Boolean(b) && a.isDisjointFrom(b);
}

const USAGE = `usage: bun cli/cache.js key <action> --repo-dir <d> [--extra <v>]...   print the action's key for HEAD of <d>
       bun cli/cache.js get <cacheDir> <action> <key>             print the receipt's summary; exit 1 on a miss
       bun cli/cache.js put <cacheDir> <action> <key> <summary>   file a pass
`;

export async function cacheCommand([cmd, ...args]) {
  const bad = (why) => ({ code: 2, out: "", err: why + "\n" + USAGE });
  try {
    if (cmd === "key") {
      const [action, ...flags] = args, extra = [];
      let repoDir = null;
      if (!Object.hasOwn(ACTION_CLOSURES, action ?? "")) return bad("unknown action: " + (action ?? "(none)"));
      for (let i = 0; i < flags.length; i += 2) {
        if (!["--repo-dir", "--extra"].includes(flags[i])) return bad("unknown argument: " + flags[i]);
        if (flags[i + 1] === undefined) return bad(flags[i] + " needs a value");
        if (flags[i] === "--extra") extra.push(flags[i + 1]); else repoDir = flags[i + 1];
      }
      if (!repoDir) return bad("key needs --repo-dir <d>");
      return { code: 0, out: (await closureKey({ repoDir, patterns: ACTION_CLOSURES[action], extra })) + "\n", err: "" };
    }
    if (cmd === "get" && args.length === 3) {
      const hit = readActionCache(...args);
      return hit ? { code: 0, out: (hit.summary ?? "") + "\n", err: "" } : { code: 1, out: "", err: "" };
    }
    if (cmd === "put" && args.length === 4) {
      writeActionCache(args[0], args[1], args[2], { ok: true, summary: args[3] });
      return { code: 0, out: "", err: "" };
    }
    return bad("unknown command: " + [cmd ?? "(none)", ...args].join(" "));
  } catch (e) { return { code: 2, out: "", err: (e?.message ?? e) + "\n" }; }
}

if (import.meta.main) cacheCommand(process.argv.slice(2)).then(({ code, out, err }) => { process.stdout.write(out); process.stderr.write(err); process.exitCode = code; });
