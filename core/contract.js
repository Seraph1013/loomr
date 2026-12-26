export const CONTRACT_PATH = ".loomr/contract.json";

export const DOCS = [/^[^/]+\.md$/, /^docs\//, /^preview\.png$/];
export const CRITICAL = ["cli/guard.js", "cli/registry.js", "cli/policy.js", "core/policy.js", "cli/contract.js", "core/contract.js", "cli/cache.js", "cli/confine.js", "cli/box.js", "cli/winbox.js", "scripts/harness.sh", "install.sh", "tests/acyclic.test.js", "tests/purity.test.js", "tests/layers.test.js", "tests/cache.test.js", "tests/comments.test.js", "core/bot-contract.js", "core/bot-contract.lock.json", "tests/bot-contract.test.js", "tests/bot-redteam.test.js", "core/workspace.js", "tests/workspace-phase.test.js", "core/bot-spike.js", "tests/bot-webhook.test.js", "core/ledger.js", CONTRACT_PATH];

const unDot = (p) => String(p).trim().replace(/^(\.\/)+/, "");
const WILD = /[*?]/;
const globCache = new Map();
function globRe(g) {
  let re = globCache.get(g);
  if (!re) {
    const body = g.split(/(\*\*\/|\*\*|\*|\?)/).map((s) => (s === "**/" ? "(?:.*/)?" : s === "**" ? ".*" : s === "*" ? "[^/]*" : s === "?" ? "[^/]" : s.replace(/[.+^$\x7b}()|[\]\\]/g, "\\$&"))).join("");
    globCache.set(g, (re = new RegExp("^" + body + "$", "s")));
  }
  return re;
}
export function coversPath(pattern, filePath) {
  const p = unDot(pattern), f = unDot(filePath);
  if (!p) return false;
  if (p === "*" || p === f) return true;
  if (!WILD.test(p)) return p.endsWith("/") && f.startsWith(p);
  return globRe(p.endsWith("/") ? p + "**" : p).test(f);
}
export const matchesCritical = (filePath, patterns = CRITICAL) =>
  patterns.some((p) => coversPath(p, filePath) || (!WILD.test(p) && !unDot(p).endsWith("/") && unDot(p) !== "" && unDot(filePath).startsWith(unDot(p) + "/")));
export function parseOwns(thread) {
  if (Array.isArray(thread?.owns)) return thread.owns.map(unDot).filter(Boolean);
  const lines = String(thread?.body ?? "").split(/\r?\n/), at = lines.findIndex((l) => /^[\s#*_]*owns[*_]*\s*(\([^)]*\))?\s*:[\s*_]*$/i.test(l));
  if (at < 0) return null;
  const out = [];
  for (const l of lines.slice(at + 1)) {
    const item = /^\s*[-*\u2022]\s+(.*)$/.exec(l)?.[1];
    if (item !== undefined) out.push(...item.split(/,\s*/).map((s) => unDot(/^`([^`]+)`/.exec(s.trim())?.[1] ?? s.trim().split(/\s/)[0])));
    else if (l.trim() || out.length) break;
  }
  const paths = out.filter(Boolean);
  return paths.length ? paths : null;
}
const KEYS = ["version", "critical", "check", "deliver", "probe", "observe", "require_setpoint", "observe_fanin", "observe_paths"];
const isText = (v) => typeof v === "string" && v.trim().length > 0;

function repoPaths(key, list) {
  if (!Array.isArray(list) || !list.every(isText)) return { error: key + " must be an array of paths" };
  const paths = list.map(unDot), lost = paths.find((p) => !p || p.startsWith("/") || p.split("/").includes(".."));
  return lost === undefined ? { paths: [...new Set(paths)] } : { error: key + " entries are relative to the repo root: " + JSON.stringify(lost) };
}

export function setpointTrigger(contract, { needs = [], owns = null } = {}) {
  if (contract?.require_setpoint === true) return "require_setpoint: true covers every thread";
  if (contract?.observe_fanin === true && needs.length >= 2) return "observe_fanin: true covers a thread that needs " + needs.length + " others (" + needs.join(", ") + ")";
  const hit = contract?.observe_paths?.length && Array.isArray(owns) ? owns.find((p) => matchesCritical(p, contract.observe_paths)) : undefined;
  return hit === undefined ? null : "observe_paths covers " + hit + ", which it owns";
}

export function parseContract(value) {
  const no = (why) => ({ ok: false, missing: false, error: CONTRACT_PATH + " is invalid: " + why });
  let c = value;
  if (typeof value === "string") try { c = JSON.parse(value); } catch (e) { return no("not JSON (" + e.message + ")"); }
  if (c === null || typeof c !== "object" || Array.isArray(c)) return no("it must be an object");
  const extra = Object.keys(c).filter((k) => !KEYS.includes(k));
  if (extra.length) return no("unknown key " + extra.join(", "));
  if (c.version !== 1) return no("version must be 1");
  const critical = repoPaths("critical", c.critical), observed = repoPaths("observe_paths", c.observe_paths === undefined ? [] : c.observe_paths);
  for (const { error } of [critical, observed]) if (error) return no(error);
  for (const k of ["check", "deliver"]) if (!isText(c[k])) return no(k + " must be a shell command");
  for (const k of ["probe", "observe"]) if (c[k] != null && typeof c[k] !== "string") return no(k + " must be a shell command or null");
  for (const k of ["require_setpoint", "observe_fanin"]) if (c[k] !== undefined && typeof c[k] !== "boolean") return no(k + " must be true or false");
  return { ok: true, contract: { version: 1, critical: [...new Set([...critical.paths, CONTRACT_PATH])], check: c.check, deliver: c.deliver, probe: isText(c.probe) ? c.probe : null, observe: isText(c.observe) ? c.observe : null, require_setpoint: Boolean(c.require_setpoint), observe_fanin: Boolean(c.observe_fanin), observe_paths: observed.paths } };
}

export const CD_EVAL = 'cd "$0" || exit 1; eval "$1"', CD_EXEC = 'cd "$0" || exit 1; exec "$@"';
