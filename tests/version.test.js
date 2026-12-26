import { test, expect, afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSemver, isNewerVersion, normalVersion, updateNotice, UPGRADE_COMMAND } from "../core/version.js";
import { VERSION, releasesApi, releasesPage, UPDATE_KEY, UPDATE_TTL_MS, cachedUpdate, checkUpdate, versionText } from "../cli/update.js";
import { kvGet, kvPut } from "../cli/store.js";
import { run } from "../cli/feed.js";
import { serve, handler } from "../cli/serve.js";
import { change } from "./store-fixture.js";

const ROOT = join(import.meta.dir, "..");
const dirs = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tempFeed = () => { const d = mkdtempSync(join(tmpdir(), "loomr-version-")); dirs.push(d); return join(d, "loomr.db"); };
const WIN = process.platform === "win32", RUN = WIN ? "git pull; .\\install.ps1" : "git pull && ./install.sh", REPO = "victorGPT/loomr", RELEASES_API = releasesApi(REPO), RELEASES_PAGE = releasesPage(REPO), CONFIG = join(mkdtempSync(join(tmpdir(), "loomr-version-")), "config.json"), ON = { LOOMR_CONFIG: CONFIG };
writeFileSync(CONFIG, JSON.stringify({ update_repo: REPO }));
dirs.push(join(CONFIG, ".."));
const cacheOf = (file) => kvGet(file, "meta", UPDATE_KEY), cache = (file, value) => kvPut(file, "meta", UPDATE_KEY, { repo: REPO, ...value });
const NOW = Date.parse("2026-12-21T12:00:00Z");
const RELEASE = { tag_name: "v0.2.0", html_url: "https://github.com/victorGPT/loomr/releases/tag/v0.2.0" };
function fakeFetch(answer = () => Response.json(RELEASE)) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return answer(url, init); };
  return Object.assign(fn, { calls });
}

test("package.json holds the one version, 0.3.0, and cli/update.js reads it from there", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  expect(pkg.version).toBe("0.3.0");
  expect(VERSION).toBe(pkg.version);
  expect(readFileSync(join(ROOT, "cli/update.js"), "utf8")).toContain('import pkg from "../package.json" with { type: "json" };');
});

test("parseSemver reads x.y.z and vx.y.z, and refuses anything else", () => {
  expect(parseSemver("0.1.0")).toEqual({ major: 0, minor: 1, patch: 0 });
  expect(parseSemver("v0.2.3")).toEqual({ major: 0, minor: 2, patch: 3 });
  expect(parseSemver(" v10.20.30 ")).toEqual({ major: 10, minor: 20, patch: 30 });
  for (const bad of ["", "0.1", "0.1.0.0", "v0.1.0-beta.1", "01.2.3", "1.2.x", "latest", "V1.2.3", "v 1.2.3", null, undefined, 123, {}]) expect([bad, parseSemver(bad)]).toEqual([bad, null]);
  expect(normalVersion("v0.2.0")).toBe("0.2.0");
  expect(normalVersion("nightly")).toBeNull();
});

test("isNewerVersion compares major, minor and patch as numbers, and only a strictly newer one wins", () => {
  expect(isNewerVersion("0.10.0", "0.2.0")).toBe(true);
  expect(isNewerVersion("0.2.0", "0.10.0")).toBe(false);
  expect(isNewerVersion("v0.1.1", "0.1.0")).toBe(true);
  expect(isNewerVersion("1.0.0", "0.99.99")).toBe(true);
  expect(isNewerVersion("0.1.0", "v0.1.0")).toBe(false);
  expect(isNewerVersion("0.0.9", "0.1.0")).toBe(false);
  for (const bad of ["v0.2.0-rc.1", "", null, "main"]) {
    expect(isNewerVersion(bad, "0.1.0")).toBe(false);
    expect(isNewerVersion("9.9.9", bad)).toBe(false);
  }
});

test("updateNotice names current, latest and url only for a newer release", () => {
  const url = RELEASE.html_url;
  expect(updateNotice({ current: "0.1.0", latest: "0.2.0", url })).toEqual({ current: "0.1.0", latest: "0.2.0", url });
  expect(updateNotice({ current: "0.2.0", latest: "0.2.0", url })).toBeNull();
  expect(updateNotice({ current: "0.3.0", latest: "0.2.0", url })).toBeNull();
  expect(updateNotice({ current: "0.1.0", latest: "garbage", url })).toBeNull();
  expect(updateNotice()).toBeNull();
  expect(UPGRADE_COMMAND).toBe("git pull && ./install.sh");
});

test("checkUpdate asks the GitHub releases API once, then answers from the store for 24 hours", async () => {
  const file = tempFeed(), fetchFn = fakeFetch(), env = ON;
  const first = await checkUpdate({ file, env, now: NOW, fetchFn });
  expect(first).toEqual({ current: VERSION, latest: "0.2.0", url: RELEASE.html_url, checked_at: NOW });
  expect(fetchFn.calls.length).toBe(1);
  const { url, init } = fetchFn.calls[0];
  expect(url).toBe(RELEASES_API);
  expect(RELEASES_API).toBe("https://api.github.com/repos/victorGPT/loomr/releases/latest");
  expect(init.headers.accept).toBe("application/vnd.github+json");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(cacheOf(file)).toEqual({ latest: "0.2.0", url: RELEASE.html_url, checked_at: NOW, repo: REPO });
  expect(await checkUpdate({ file, env, now: NOW + UPDATE_TTL_MS - 1, fetchFn })).toEqual(first);
  expect(fetchFn.calls.length).toBe(1);
  const later = await checkUpdate({ file, env, now: NOW + UPDATE_TTL_MS, fetchFn });
  expect([fetchFn.calls.length, later.checked_at]).toEqual([2, NOW + UPDATE_TTL_MS]);
  await checkUpdate({ file, env, now: NOW + UPDATE_TTL_MS + 5, fetchFn, force: true });
  expect(fetchFn.calls.length).toBe(3);
  expect(await checkUpdate({ file, env, now: NOW - 10, fetchFn })).toMatchObject({ checked_at: NOW - 10 });
  expect(fetchFn.calls.length).toBe(4);
});

test("checkUpdate degrades in silence: offline, a timeout, a rate limit or a bad tag return the cache, else null, and never throw", async () => {
  const file = tempFeed(), env = ON;
  const failures = [
    fakeFetch(() => { throw new TypeError("fetch failed: ENOTFOUND api.github.com"); }),
    fakeFetch(() => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))),
    fakeFetch(() => new Response('{"message":"API rate limit exceeded"}', { status: 403 })),
    fakeFetch(() => new Response("not json", { status: 200 })),
    fakeFetch(() => Response.json({ tag_name: "nightly", html_url: RELEASE.html_url })),
    fakeFetch(() => Response.json({ tag_name: "v0.3.0-rc.1" })),
  ];
  for (const fetchFn of failures) expect(await checkUpdate({ file, env, now: NOW, fetchFn })).toBeNull();
  expect([cacheOf(file), existsSync(file)]).toEqual([null, false]);
  await checkUpdate({ file, env, now: NOW, fetchFn: fakeFetch() });
  for (const fetchFn of failures) {
    expect(await checkUpdate({ file, env, now: NOW + 2 * UPDATE_TTL_MS, fetchFn })).toEqual({ current: VERSION, latest: "0.2.0", url: RELEASE.html_url, checked_at: NOW });
    expect(fetchFn.calls.length).toBe(2);
  }
  const hang = (_url, init) => new Promise((_ok, no) => init.signal.addEventListener("abort", () => no(init.signal.reason)));
  const started = Date.now(), hung = await checkUpdate({ file: tempFeed(), env, now: NOW, fetchFn: hang });
  expect(hung).toBeNull();
  expect(Date.now() - started).toBeLessThan(5000);
});

test("checkUpdate keeps only a github.com release link and a well-formed cache", async () => {
  const file = tempFeed();
  const r = await checkUpdate({ file, env: ON, now: NOW, fetchFn: fakeFetch(() => Response.json({ tag_name: "0.4.0", html_url: "javascript:alert(1)" })) });
  expect(r).toMatchObject({ latest: "0.4.0", url: RELEASES_PAGE });
  cache(file, { latest: "zzz", checked_at: NOW });
  expect(cachedUpdate({ file, env: ON })).toBeNull();
  change(file, "UPDATE kv SET value = '{'");
  expect(cachedUpdate({ file, env: ON })).toBeNull();
});

test("LOOMR_NO_UPDATE_CHECK=1 turns the check off: no request, no cache read, null", async () => {
  const file = tempFeed(), fetchFn = fakeFetch(), env = { ...ON, LOOMR_NO_UPDATE_CHECK: "1" };
  await checkUpdate({ file, env: ON, now: NOW, fetchFn });
  expect(await checkUpdate({ file, env, now: NOW + 2 * UPDATE_TTL_MS, fetchFn, force: true })).toBeNull();
  expect(cachedUpdate({ file, env })).toBeNull();
  expect(fetchFn.calls.length).toBe(1);
});

test("the check is off until update_repo names a repo: no request, no cached notice; then it asks that repo alone, and never shows another repo's release", async () => {
  const file = tempFeed(), none = join(CONFIG, "..", "none.json"), other = join(CONFIG, "..", "other.json"), fetchFn = fakeFetch(() => Response.json({ tag_name: "v9.0.0", html_url: "https://github.com/victorGPT/loomr/releases/tag/v9.0.0" }));
  await checkUpdate({ file, env: ON, now: NOW, fetchFn });
  for (const text of [null, "{}"]) {
    if (text) writeFileSync(none, text);
    const env = { LOOMR_CONFIG: none, FEED_FILE: file };
    expect([await checkUpdate({ file, env, now: NOW, fetchFn, force: true }), cachedUpdate({ file, env })]).toEqual([null, null]);
    const said = await run(["update"], { env, fetch: fetchFn, now: NOW });
    expect([said.code, said.out.includes("the update check is off. To turn it on, set \"update_repo\"")]).toEqual([0, true]);
  }
  expect(fetchFn.calls.length).toBe(1);
  writeFileSync(other, JSON.stringify({ update_repo: "me/fork" }));
  const env = { LOOMR_CONFIG: other };
  expect(cachedUpdate({ file, env })).toBeNull();
  expect(await checkUpdate({ file, env, now: NOW, fetchFn })).toMatchObject({ latest: "9.0.0", url: "https://github.com/me/fork/releases/latest" });
  expect(fetchFn.calls[1].url).toBe("https://api.github.com/repos/me/fork/releases/latest");
  writeFileSync(other, JSON.stringify({ update_repo: "https://github.com/me/fork" }));
  await expect(run(["config"], { env: { ...env, FEED_FILE: file } })).rejects.toThrow("update_repo must be");
});

test("under bun test, with no fetch handed in, checkUpdate never goes online", async () => {
  expect(process.env.NODE_ENV).toBe("test");
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async (...a) => { seen.push(String(a[0])); throw new Error("no network in tests"); };
  try { expect(await checkUpdate({ file: tempFeed(), env: ON, now: NOW, force: true })).toBeNull(); }
  finally { globalThis.fetch = real; }
  expect(seen).toEqual([]);
});

test("loomr --version and -v print the version, plus a gentle line when the cache holds a newer release; neither goes online", async () => {
  const file = tempFeed(), env = { ...ON, FEED_FILE: file }, fetch = fakeFetch();
  const next = { tag_name: "v9.0.0", html_url: "https://github.com/victorGPT/loomr/releases/tag/v9.0.0" };
  for (const flag of ["--version", "-v"]) expect(await run([flag], { env, fetch })).toEqual({ code: 0, out: "loomr " + VERSION + "\n" });
  await checkUpdate({ file, env, now: NOW, fetchFn: fakeFetch(() => Response.json(next)) });
  const out = "loomr " + VERSION + "\nupdate available: 9.0.0 \u00b7 run: " + RUN + "\n";
  for (const flag of ["--version", "-v"]) expect(await run([flag], { env, fetch })).toEqual({ code: 0, out });
  expect(await run(["--version"], { env: { ...env, LOOMR_NO_UPDATE_CHECK: "1" }, fetch })).toEqual({ code: 0, out: "loomr " + VERSION + "\n" });
  cache(file, { latest: VERSION, url: RELEASE.html_url, checked_at: NOW });
  expect((await run(["-v"], { env, fetch })).out).toBe("loomr " + VERSION + "\n");
  expect(fetch.calls.length).toBe(0);
  expect(versionText(null, "1.2.3")).toBe("loomr 1.2.3\n");
});

test("loomr update checks GitHub now, past the cache, and says what to run", async () => {
  const file = tempFeed(), env = { ...ON, FEED_FILE: file };
  const next = { tag_name: "v9.0.0", html_url: "https://github.com/victorGPT/loomr/releases/tag/v9.0.0" };
  const newer = await run(["update"], { env, fetch: fakeFetch(() => Response.json(next)), now: NOW });
  expect(newer).toEqual({ code: 0, out: "loomr " + VERSION + " \u00b7 latest 9.0.0\nupdate available: 9.0.0 \u00b7 run: " + RUN + ", then restart loomr serve\nrelease: " + next.html_url + "\n" });
  const same = fakeFetch(() => Response.json({ tag_name: "v" + VERSION, html_url: RELEASE.html_url }));
  expect(await run(["update"], { env, fetch: same, now: NOW + 1 })).toEqual({ code: 0, out: "loomr " + VERSION + " \u00b7 latest " + VERSION + " \u00b7 up to date\n" });
  expect(same.calls.length).toBe(1);
  const down = fakeFetch(() => { throw new TypeError("offline"); });
  const stale = await run(["update", "--json"], { env, fetch: down, now: NOW + 2 });
  expect([stale.code, JSON.parse(stale.out)]).toEqual([0, { current: VERSION, enabled: true, latest: VERSION, url: RELEASE.html_url, checked_at: NOW + 1, fresh: false, update: null }]);
  expect((await run(["update"], { env: { ...ON, FEED_FILE: tempFeed() }, fetch: down, now: NOW })).code).toBe(1);
  expect(await run(["update"], { env: { ...env, LOOMR_NO_UPDATE_CHECK: "1" }, fetch: down, now: NOW })).toEqual({ code: 0, out: "loomr " + VERSION + " \u00b7 the update check is off (LOOMR_NO_UPDATE_CHECK=1)\n" });
  await expect(run(["update", "now"], { env, fetch: down, now: NOW })).rejects.toThrow("update takes no positional arguments");
  expect((await run(["--help"], { env: ON })).out).toContain("loomr --version|-v | update [--json]");
});

const quiet = { nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, workspaceMs: 0, webhookMs: 0, chat: { watch() {}, async close() {} }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }) };
const stateOf = async (server, etag) => { const r = await fetch("http://127.0.0.1:" + server.port + "/api/state", { headers: etag ? { "if-none-match": etag } : {} }); return { status: r.status, etag: r.headers.get("etag"), body: r.status === 200 ? await r.json() : null }; };

test("loomr serve refreshes the check in the background and /api/state carries update: the notice, or null", async () => {
  const file = tempFeed(), env = { ...ON, FEED_FILE: file }, asked = [];
  let answer = { current: "0.1.0", latest: "0.2.0", url: RELEASE.html_url, checked_at: NOW };
  const server = serve({ port: 0, env, ...quiet, updateMs: 30, updateCheck: async (o) => { asked.push(o); return answer; } });
  try {
    let s = await stateOf(server);
    for (let i = 0; i < 100 && !s.body.update; i++) { await Bun.sleep(10); s = await stateOf(server); }
    expect(s.body.update).toEqual({ current: "0.1.0", latest: "0.2.0", url: RELEASE.html_url, ...(WIN ? { run: RUN } : {}) });
    expect(asked[0]).toMatchObject({ file, env });
    expect((await stateOf(server, s.etag)).status).toBe(304);
    answer = { ...answer, latest: "0.1.0" };
    let t = await stateOf(server, s.etag);
    for (let i = 0; i < 100 && t.status === 304; i++) { await Bun.sleep(10); t = await stateOf(server, s.etag); }
    expect([t.status, t.body.update]).toEqual([200, null]);
    answer = null;
    await Bun.sleep(80);
    expect((await stateOf(server)).body.update).toBeNull();
  } finally { server.stop(true); }
});

test("a serve under bun test with the default check stays offline and serves update: null", async () => {
  const real = globalThis.fetch, out = [];
  globalThis.fetch = (url, init) => { if (String(url).includes("api.github.com")) out.push(String(url)); return real(url, init); };
  const server = serve({ port: 0, env: { ...ON, FEED_FILE: tempFeed() }, ...quiet });
  try {
    await Bun.sleep(30);
    const s = await stateOf(server);
    expect([s.status, s.body.update]).toEqual([200, null]);
  } finally { server.stop(true); globalThis.fetch = real; }
  expect(out).toEqual([]);
});

test("handler serves the update it is handed, and the etag moves with it", async () => {
  let notice = null;
  const h = handler({ env: { ...ON, FEED_FILE: tempFeed() }, exec: quiet.exec, chat: quiet.chat, update: () => notice });
  try {
    const get = (etag) => h(new Request("http://127.0.0.1/api/state", { headers: { host: "127.0.0.1", ...(etag ? { "if-none-match": etag } : {}) } }));
    const a = await get();
    expect((await a.json()).update).toBeNull();
    notice = { current: "0.1.0", latest: "0.10.0", url: RELEASE.html_url };
    const b = await get(a.headers.get("etag"));
    expect(b.status).toBe(200);
    expect((await b.json()).update).toEqual(notice);
  } finally { h.close(); }
});
