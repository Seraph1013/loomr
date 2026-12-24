import pkg from "../package.json" with { type: "json" };
import { kvGet, kvPut } from "./store.js";
import { configPath, updateRepo } from "./config.js";
import { normalVersion, updateNotice, UPGRADE_COMMAND, WINDOWS_UPGRADE_COMMAND } from "../core/version.js";

export const VERSION = pkg.version;
export const releasesApi = (repo) => "https://api.github.com/repos/" + repo + "/releases/latest", releasesPage = (repo) => "https://github.com/" + repo + "/releases/latest";
export const UPDATE_TTL_MS = 24 * 3600_000, UPDATE_TIMEOUT_MS = 2500, UPDATE_KEY = "update-check";

const repoOf = (env) => (env.LOOMR_NO_UPDATE_CHECK === "1" ? null : updateRepo(env));
const releaseUrl = (u, repo) => (typeof u === "string" && u.startsWith("https://github.com/" + repo + "/") ? u : releasesPage(repo));
function cached(file, repo) {
  let c = null;
  try { c = kvGet(file, "meta", UPDATE_KEY); } catch {}
  const latest = normalVersion(c?.latest);
  return latest && Number.isFinite(c.checked_at) && c.repo === repo ? { latest, url: releaseUrl(c.url, repo), checked_at: c.checked_at } : null;
}
const record = (c, current) => (c ? { current, ...c } : null);

export function cachedUpdate({ file, env = process.env, current = VERSION } = {}) {
  const repo = repoOf(env);
  return repo ? record(cached(file, repo), current) : null;
}

export async function checkUpdate({ file, env = process.env, now = Date.now(), fetchFn, force = false, current = VERSION } = {}) {
  const repo = repoOf(env);
  if (!repo) return null;
  const c = cached(file, repo);
  if (!force && c && now >= c.checked_at && now - c.checked_at < UPDATE_TTL_MS) return record(c, current);
  const get = fetchFn ?? (process.env.NODE_ENV === "test" ? null : globalThis.fetch);
  if (!get) return record(c, current);
  let fresh;
  try {
    const res = await get(releasesApi(repo), { headers: { accept: "application/vnd.github+json", "user-agent": "loomr/" + current }, signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS) });
    if (!res?.ok) return record(c, current);
    const body = await res.json(), latest = normalVersion(body?.tag_name);
    if (!latest) return record(c, current);
    fresh = { latest, url: releaseUrl(body.html_url, repo), checked_at: now };
  } catch { return record(c, current); }
  try { kvPut(file, "meta", UPDATE_KEY, { ...fresh, repo }); } catch {}
  return record(fresh, current);
}

export const upgradeCommand = process.platform === "win32" ? WINDOWS_UPGRADE_COMMAND : UPGRADE_COMMAND;
const hint = (n) => "update available: " + n.latest + " · run: " + upgradeCommand;
export function versionText(r, current = VERSION) {
  const n = r && updateNotice(r);
  return "loomr " + current + "\n" + (n ? hint(n) + "\n" : "");
}

export async function updateCommand({ file, env, now, fetchFn, current = VERSION }) {
  const repo = repoOf(env);
  if (!repo) return { code: 0, data: { current, enabled: false, latest: null, url: null, checked_at: null, fresh: false, update: null }, text: "loomr " + current + " · the update check is off" + (env.LOOMR_NO_UPDATE_CHECK === "1" ? " (LOOMR_NO_UPDATE_CHECK=1)" : ". To turn it on, set \"update_repo\": \"<owner>/<repo>\" in " + configPath(env)) + "\n" };
  const r = await checkUpdate({ file, env, now, fetchFn, force: true, current });
  if (!r) return { code: 1, data: { current, enabled: true, latest: null, url: null, checked_at: null, fresh: false, update: null }, text: "loomr " + current + " · could not reach " + releasesApi(repo) + "; try again later\n" };
  const n = updateNotice(r), fresh = r.checked_at === now;
  const head = "loomr " + current + " · latest " + r.latest + (fresh ? "" : " (GitHub unreachable; from the check at " + new Date(r.checked_at).toISOString() + ")");
  const text = n ? head + "\n" + hint(n) + ", then restart loomr serve\nrelease: " + n.url + "\n" : head + " · up to date\n";
  return { code: 0, data: { current, enabled: true, latest: r.latest, url: r.url, checked_at: r.checked_at, fresh, update: n }, text };
}
