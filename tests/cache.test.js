import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { ACTION_CLOSURES, DEFAULT_CLOSURES, cacheCommand, closureKey, readActionCache, touchedClosures, writeActionCache } from "../cli/cache.js";

const kernel = (path) => path.replace(/^mods\/[^/]+\/core\/([^/]+\.js)$/, "core/$1");

const temp = () => mkdtempSync(join(tmpdir(), "cache-"));
function repo(files) {
  const dir = temp();
  const git = (...a) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  const commit = (edits) => { for (const [p, text] of Object.entries(edits)) { const at = join(dir, p); if (text === null) rmSync(at); else { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); } } git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", "c"); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  commit(files);
  return { dir, git, commit };
}
const FILES = { "web/src/app.js": "let a = 1;\n", "web/index.html": "<p>\n", "webby.js": "1\n", "cli/feed.js": "f\n", "cli/kernel.js": "k\n", "package.json": "{}\n", "docs/a.md": "a\n" };

test("closureKey: one tree has one key, in any commit, checkout or working tree", async () => {
  const r = repo(FILES), key = (o = {}) => closureKey({ repoDir: r.dir, patterns: DEFAULT_CLOSURES.web, extra: ["1.3.0"], ...o }), first = await key();
  expect(first).toMatch(/^[0-9a-f]{64}$/);
  expect(await key()).toBe(first);
  r.commit({});
  expect(await key()).toBe(first);
  expect(await closureKey({ repoDir: repo(FILES).dir, patterns: DEFAULT_CLOSURES.web, extra: ["1.3.0"] })).toBe(first);
  expect(await key({ repoDir: join(r.dir, "web") })).toBe(first);
  writeFileSync(join(r.dir, "web/index.html"), "<b>\n");
  expect(await key()).toBe(first);
});

test("closureKey: one byte, a new, gone, renamed or executable file inside the closure changes it; a change outside does not", async () => {
  const r = repo(FILES), base = r.git("rev-parse", "HEAD"), key = (ref = "HEAD") => closureKey({ repoDir: r.dir, ref, patterns: DEFAULT_CLOSURES.web }), seen = new Set([await key()]);
  for (const edits of [{ "web/src/app.js": "let a = 2;\n" }, { "cli/feed.js": "g\n" }, { "package.json": "{} \n" }, { "web/new \u00e9.js": "" }, { "web/index.html": null }, { "web/src/app.js": null, "web/src/main.js": "let a = 2;\n" }]) {
    r.commit(edits);
    const now = await key();
    expect([edits, seen.has(now)]).toEqual([edits, false]);
    seen.add(now);
  }
  chmodSync(join(r.dir, "web/src/main.js"), 0o755); r.commit({});
  const last = await key();
  expect(seen.has(last)).toBe(false);
  r.commit({ "scripts/a.sh": "s\n", "webby.js": "2\n", "docs/a.md": null });
  expect(await key()).toBe(last);
  expect(seen.has(await key(base))).toBe(true);
});

test("closureKey: extra inputs count, their order and their borders too", async () => {
  const r = repo(FILES), key = (...extra) => closureKey({ repoDir: r.dir, patterns: ["web/"], extra });
  const keys = await Promise.all([key(), key("1.3.0"), key("1.3.1"), key("a", "b"), key("b", "a"), key("ab"), key("")]);
  expect(new Set(keys).size).toBe(keys.length);
});

test("closureKey: no key for a ref git cannot list, or for a closure that covers no file", async () => {
  const r = repo(FILES);
  await expect(closureKey({ repoDir: r.dir, ref: "nope", patterns: ["web/"] })).rejects.toThrow("cannot list nope");
  await expect(closureKey({ repoDir: r.dir, ref: "--name-only", patterns: ["web/"] })).rejects.toThrow("cannot list --name-only");
  await expect(closureKey({ repoDir: temp(), patterns: ["web/"] })).rejects.toThrow("not a git repository");
  for (const patterns of [["wbe/"], []]) await expect(closureKey({ repoDir: r.dir, patterns })).rejects.toThrow("covers no file");
});

test("the cache hits on the same tree and misses after one byte inside the closure", async () => {
  const r = repo(FILES), at = join(temp(), "deep/cache"), key = () => closureKey({ repoDir: r.dir, patterns: DEFAULT_CLOSURES.web }), k = await key();
  expect(readActionCache(at, "web", k)).toBeNull();
  const receipt = writeActionCache(at, "web", k, { ok: true, ts: "2026-01-01T00:00:00.000Z", summary: "57/57 checks passed" });
  expect(receipt).toEqual({ ok: true, key: k, action: "web", ts: "2026-01-01T00:00:00.000Z", summary: "57/57 checks passed" });
  expect(readdirSync(at)).toEqual(["web-" + k + ".json"]);
  r.commit({ "docs/a.md": "b\n" });
  expect(readActionCache(at, "web", await key())).toEqual(receipt);
  expect(readActionCache(at, "cli", k)).toBeNull();
  r.commit({ "web/index.html": "<q>\n" });
  expect(readActionCache(at, "web", await key())).toBeNull();
});

test("a torn, foreign or failing receipt is a miss, and only a pass is filed", () => {
  const at = temp(), path = join(at, "web-abc.json"), good = { ok: true, key: "abc", action: "web", ts: "t", summary: null };
  for (const bad of ["", '{"ok":tr', "null", "[]", ...[{ ok: false }, { ok: "true" }, { key: "abd" }, { action: "cli" }].map((o) => JSON.stringify({ ...good, ...o }))]) {
    writeFileSync(path, bad);
    expect([bad, readActionCache(at, "web", "abc")]).toEqual([bad, null]);
  }
  expect(writeActionCache(at, "web", "abc", { ok: true })).toMatchObject({ ok: true, summary: null, ts: expect.stringMatching(/^\d{4}-/) });
  expect(readActionCache(at, "web", "abc")).toMatchObject({ ok: true });
  for (const r of [{ ok: false }, {}, null]) expect(() => writeActionCache(at, "web", "red", r)).toThrow("only a passing web is cached");
  expect(readdirSync(at)).toEqual(["web-abc.json"]);
});

test("an action or a key that is no plain file name never leaves the cache folder, and a failed write leaves no temp file", () => {
  const root = temp(), at = join(root, "cache");
  for (const [action, key] of [["../x", "k"], ["a/b", "k"], ["web", "../../k"], ["", "k"], ["web", ""], [".web", "k"]]) {
    expect(() => writeActionCache(at, action, key, { ok: true })).toThrow("not a cache file name");
    expect(() => readActionCache(at, action, key)).toThrow("not a cache file name");
  }
  expect(existsSync(at)).toBe(false);
  mkdirSync(join(at, "web-k.json"), { recursive: true });
  expect(() => writeActionCache(at, "web", "k", { ok: true })).toThrow();
  expect(readdirSync(at)).toEqual(["web-k.json"]);
});

test("touchedClosures: every closure that reads a file, in declared order", () => {
  for (const [files, names] of [
    [["web/index.html"], ["web"]], [["web/src/app.js"], ["web", "cli"]], [["mods/loomr/main.js"], ["mods", "cli"]], [["core/herd.js"], ["web", "mods", "cli"]], [["mods/loomr/core/herd.js"], ["mods", "cli"]],
    [["scripts/bench.js"], ["cli"]], [["tests/loomr/a.test.mjs"], ["mods", "cli"]], [["web/dist/index.html"], ["web", "mods", "cli"]], [["skills/loomr/SKILL.md"], ["web", "mods", "cli"]],
    [["cli/kernel.js"], ["web", "mods", "cli"]], [["cli/serve.js"], ["web", "mods", "cli"]], [["core/view.js"], ["web", "mods", "cli"]], [["cli/feed.js"], ["web", "mods", "cli"]], [["cli/ledger.js"], ["web", "mods", "cli"]], [["package.json"], ["web", "mods", "cli"]], [[".loomr/contract.json"], ["web", "mods", "cli"]],
    [["web/a.js", "scripts/bench.js"], ["web", "cli"]], [["README.md", "webby.js", "web.js"], []], [[], []],
  ]) expect([files, touchedClosures(files)]).toEqual([files, names]);
});

test("touchedClosures: a custom closure takes paths, folders with or without a slash, and globs", () => {
  const of = (pattern, ...files) => files.map((f) => touchedClosures([f], { x: [pattern] }).length);
  expect(of("src", "src/a.js", "src", "srcs/a.js")).toEqual([1, 1, 0]);
  expect(of("./src/", "src/a.js", "lib/src/a.js")).toEqual([1, 0]);
  expect(of("*", "a", "a/.b/c")).toEqual([1, 1]);
  expect(of("src/*.js", "src/a.js", "src/.a.js", "src/b/a.js")).toEqual([1, 1, 0]);
  expect(of("src/**/*.js", "src/a.js", "src/b/c/a.js", "src/a.ts")).toEqual([1, 1, 0]);
  expect(of("apps/*/", "apps/x/y/z.js", "apps/x")).toEqual([1, 0]);
  expect(of("app/[id]/*", "app/[id]/page.js", "app/i/page.js")).toEqual([1, 0]);
});

test("every declared closure is closed under import: what a file in it loads, statically or not, is in it too", () => {
  const ROOT = join(import.meta.dir, ".."), js = new Bun.Transpiler({ loader: "jsx" });
  const tracked = Bun.spawnSync(["git", "-C", ROOT, "ls-files", "-z"]).stdout.toString().split("\0").filter(Boolean), code = (f) => /\.(m?js|jsx)$/.test(f);
  const leaks = {};
  for (const [name, patterns] of Object.entries(DEFAULT_CLOSURES)) {
    const covered = (f) => touchedClosures([f], { [name]: patterns }).length > 0, seen = new Set();
    const walk = (path, from) => {
      if (seen.has(path)) return;
      seen.add(path);
      if (!covered(path)) (leaks[name] ??= []).push(path + " <- " + from);
      if (code(path) && existsSync(join(ROOT, path))) for (const i of js.scanImports(readFileSync(join(ROOT, path), "utf8"))) if (i.path.startsWith(".")) walk(kernel(relative(ROOT, join(ROOT, dirname(path), i.path.replace(/[?#].*$/, "")))), path);
    };
    for (const f of tracked.filter((f) => code(f) && covered(f))) walk(f, "declared");
  }
  expect(leaks).toEqual({});
  expect(touchedClosures(["core/herd.js"])).toEqual(["web", "mods", "cli"]);
  expect(kernel("mods/loomr/core/herd.js")).toBe("core/herd.js");
});

test("web-smoke covers every file the browser smoke loads, so no change to one can hit an old receipt", () => {
  const ROOT = join(import.meta.dir, ".."), js = new Bun.Transpiler({ loader: "jsx" }), seen = new Set();
  const walk = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    if (/\.(m?js|jsx)$/.test(path)) for (const i of js.scanImports(readFileSync(path, "utf8"))) if (i.path.startsWith(".")) walk(join(ROOT, kernel(relative(ROOT, join(dirname(path), i.path)))));
  };
  for (const entry of ["web/smoke.js", "web/src/main.jsx", "tests/fake-agent.js"]) walk(join(ROOT, entry));
  expect(readFileSync(join(ROOT, "web/smoke.js"), "utf8").match(/\.\.\/[\w./-]+\.js/g).filter((p) => !seen.has(join(ROOT, "web", p)))).toEqual([]);
  const files = [...seen].map((p) => relative(ROOT, p)), smoke = { smoke: ACTION_CLOSURES["web-smoke"] };
  for (const f of ["cli/runtime.js", "cli/guard.js", "core/herd.js"]) expect(files).toContain(f);
  expect(files.filter((f) => !touchedClosures([f], smoke).length)).toEqual([]);
  expect(DEFAULT_CLOSURES.web.filter((p) => !touchedClosures([p.endsWith("/") ? p + "x" : p], smoke).length)).toEqual([]);
});

test("CLI: key, get and put round trip; a miss is 1, an error is 2, and neither prints to stdout", async () => {
  const r = repo(FILES), at = join(temp(), "cache");
  const cli = (...args) => { const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "../cli/cache.js"), ...args]); return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }; };
  const made = cli("key", "web", "--repo-dir", r.dir, "--extra", "1.3.0", "--extra", "");
  expect(made).toEqual({ code: 0, out: (await closureKey({ repoDir: r.dir, patterns: DEFAULT_CLOSURES.web, extra: ["1.3.0", ""] })) + "\n", err: "" });
  const key = made.out.trim();
  expect(cli("get", at, "web", key)).toEqual({ code: 1, out: "", err: "" });
  expect(cli("put", at, "web", key, "57/57 checks passed")).toEqual({ code: 0, out: "", err: "" });
  expect(cli("get", at, "web", key)).toEqual({ code: 0, out: "57/57 checks passed\n", err: "" });
  expect((await cacheCommand(["key", "web-smoke", "--repo-dir", r.dir])).out).toMatch(/^[0-9a-f]{64}\n$/);
  for (const [args, why] of [
    [[], "unknown command: (none)"], [["drop", at], "unknown command: drop"], [["get", at, "web"], "unknown command: get"], [["put", at, "web", key], "unknown command: put"],
    [["key"], "unknown action: (none)"], [["key", "toString", "--repo-dir", r.dir], "unknown action: toString"], [["key", "web"], "--repo-dir"], [["key", "web", "--repo-dir"], "--repo-dir needs a value"],
    [["key", "web", "--ref", "x"], "unknown argument: --ref"], [["key", "web", "--repo-dir", temp()], "cannot list HEAD"], [["get", at, "../web", key], "not a cache file name"],
  ]) expect([args, await cacheCommand(args)]).toEqual([args, { code: 2, out: "", err: expect.stringContaining(why) }]);
});
