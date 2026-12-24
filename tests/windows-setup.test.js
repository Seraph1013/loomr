import { test, expect, afterAll } from "bun:test";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { OLD_KEYS as KEYS, addKeys, addSection, dropSection, installLoomr, ledgerDir, rollbackLoomr, stage, stateOf, storeOf, uninstallLoomr } from "../cli/setup.js";
import { isOurs } from "../cli/guard.js";
import { makeEvent } from "../cli/ledger.js";

const win = test.skipIf(process.platform !== "win32"), SETUP = join(import.meta.dir, "../cli/setup.js"), made = [];
afterAll(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const sha = (t) => createHash("sha256").update(t).digest("hex"), j = (v, pad = 2) => JSON.stringify(v, null, pad) + "\n", read = (p) => readFileSync(p, "utf8");

function snapshot(root, skip = []) {
  const out = {}, walk = (dir, rel) => {
    for (const n of readdirSync(dir).sort()) {
      const at = join(dir, n), r = rel ? rel + "/" + n : n, st = lstatSync(at);
      if (skip.some((s) => r === s || r.startsWith(s + "/"))) continue;
      if (st.isSymbolicLink()) out[r] = "link " + basename(dirname(readlinkSync(at))) + "/" + basename(readlinkSync(at));
      else if (st.isDirectory()) { out[r] = "dir"; walk(at, r); }
      else out[r] = sha(readFileSync(at));
    }
  };
  walk(root, "");
  return out;
}
const STORE = [".local/share"];
function user({ keys = { global: { "ctrl-t": "mine" } }, name = "home" } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "setup-"))), home = join(root, name), herdr = join(home, ".config", "herdr-app"), bin = join(home, ".local", "bin");
  made.push(root);
  if (keys) put(join(herdr, "keys.json"), j(keys, 4));
  put(join(herdr, "shared.json"), '{"layout":"myown","x":1}');
  put(join(herdr, "layouts", "myown.json"), j({ content: { mod: "mymod" } }));
  put(join(herdr, "themes", "mine.json"), "{}");
  put(join(herdr, "loomr-user", "custom.json"), "// mine\n{}");
  put(join(home, ".claude", "settings.json"), j({ model: "m", hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }] } }, 3));
  put(join(home, ".codex", "hooks.json"), '{"hooks":{}}');
  mkdirSync(join(home, ".pi", "agent", "extensions"), { recursive: true });
  put(join(home, ".claude", "skills", "mine", "SKILL.md"), "mine");
  mkdirSync(bin, { recursive: true });
  return { root, home, herdr, bin, env: { HOME: home, USERPROFILE: home }, waitMs: 0 };
}
function build(u, id, { mods = ["loomr", "spec01-panel"], exe = "exe " + id } = {}) {
  const v = join(storeOf(u.home), "versions", id);
  put(join(v, "bin", "loomr.exe"), exe);
  for (const m of mods) { put(join(v, "mods", m, "main.js"), "// " + id); put(join(v, "mods", m, "mod.json"), j({ name: m })); }
  put(join(v, "layouts", "loomr.json"), j({ v: id }));
  put(join(v, "themes", "flockbook.json"), j({ t: id }));
  for (const s of ["lead", "loomr"]) put(join(v, "skills", s, "SKILL.md"), s + id);
  put(join(v, "version.json"), j({ id, source: id }));
  return v;
}
function legacy(u) {
  const src = join(u.root, "old-src"), files = {};
  for (const m of ["loomr", "spec01-rail"]) { put(join(src, "mods", m, "main.js"), "// old"); put(join(src, "mods", m, "mod.json"), j({ title: m })); mkdirSync(join(u.herdr, "mods"), { recursive: true }); symlinkSync(join(src, "mods", m), join(u.herdr, "mods", m), "junction"); }
  put(join(src, "cli", "feed.js"), ""); put(join(src, "bin", "loomr.exe"), "old exe");
  for (const s of ["lead", "loomr"]) { put(join(src, "skills", s, "SKILL.md"), "old"); symlinkSync(join(src, "skills", s), join(u.home, ".claude", "skills", s), "junction"); }
  for (const rel of ["layouts/loomr.json", "layouts/spec01.json", "themes/spec01.json"]) { put(join(u.herdr, rel), "old " + rel); files[rel] = sha("old " + rel); }
  for (const n of ["loomr.exe", "loom.exe", "feed.exe"]) put(join(u.bin, n), "old exe");
  put(join(u.bin, ".loomr-bin-manifest.json"), j({ target: join(src, "bin", "loomr.exe"), files: { "loomr.exe": sha("old exe"), "loom.exe": sha("old exe"), "feed.exe": sha("old exe") } }));
  put(join(u.herdr, "loomr", "paths.json"), j({ loomr: join(u.bin, "loomr.exe"), state: join(src, ".state") }));
  put(join(u.herdr, ".loomr-manifest.json"), j({ src, mods: ["loomr", "spec01-rail"], files }));
  put(join(u.herdr, "keys.json"), j({ global: { a: "b" }, "layout:loomr": KEYS }));
  const cmd = '"' + u.home.replaceAll("\\", "/") + '/.local/bin/loomr.exe" guard';
  put(join(u.home, ".claude", "settings.json"), j({ model: "m", hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }, { matcher: "Edit", hooks: [{ type: "command", command: cmd }] }] } }));
  put(join(ledgerDir(u.home), "feed-v2.jsonl"), [1, 2].map((n) => JSON.stringify(makeEvent({ kind: "intent", role: "orchestrator", thread: "T" + n, repo: "app", author: "lead", title: "old " + n, body: "do" }))).join("\n") + "\n");
  return src;
}
const said = (r, key) => r.lines.filter((l) => l.key === key), changed = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
const gone = (e) => ({ key: e.key, args: e.args });
const refusal = async (p) => { try { await p; } catch (e) { return gone(e); } return null; };

win("install, install again and uninstall: the user's files come back byte for byte, loomr-user is never touched", async () => {
  const u = user(), a = snapshot(u.home), v = build(u, "v1"), r = await installLoomr({ ...u, versionDir: v });
  expect([r.code, said(r, "installed").length]).toEqual([0, 1]);
  const b = snapshot(u.home, STORE);
  expect(JSON.parse(read(join(u.herdr, "keys.json")))).toEqual({ global: { "ctrl-t": "mine" }, "layout:loomr": KEYS });
  expect(JSON.parse(read(join(u.home, ".claude", "settings.json"))).hooks.PreToolUse.flatMap((e) => e.hooks).filter(isOurs).length).toBe(1);
  expect(said(await installLoomr({ ...u, versionDir: build(u, "v1-again", { exe: "other bytes" }) }), "installed")).toEqual([]);
  writeFileSync(join(storeOf(u.home), "versions", "v1-again", "version.json"), j({ source: "v1" }));
  const w = await installLoomr({ ...u, versionDir: v });
  expect(changed(b, snapshot(u.home, STORE)).filter((k) => !/exe$|bin-manifest|mods\/|skills\/|layouts\/loomr|flockbook/.test(k))).toEqual([]);
  expect(w.code).toBe(0);
  const x = await uninstallLoomr(u);
  expect([x.code, said(x, "kept-user").length]).toEqual([0, 1]);
  expect(changed(a, snapshot(u.home, STORE))).toEqual([]);
});

win("the same source again changes nothing and keeps the way back; a deleted file is put back", async () => {
  const u = user(), v = build(u, "v1");
  await installLoomr({ ...u, versionDir: v });
  await installLoomr({ ...u, versionDir: build(u, "v2") });
  const b = snapshot(u.home, STORE), twin = build(u, "v3");
  writeFileSync(join(twin, "version.json"), j({ source: "v2" }));
  expect(said(await installLoomr({ ...u, versionDir: twin }), "same").length).toBe(1);
  rmSync(join(u.herdr, "layouts", "loomr.json"));
  expect(said(await installLoomr({ ...u, versionDir: twin }), "repaired").length).toBe(1);
  expect(changed(b, snapshot(u.home, STORE))).toEqual([]);
  expect(said(await rollbackLoomr(u), "rolled-back")[0].args).toEqual(["v1"]);
  expect(read(join(u.bin, "loomr.exe"))).toBe("exe v1");
});

win("an old install is taken over: its mods, themes and layouts go, the ledger moves, and one rollback restores all of it", async () => {
  const u = user();
  legacy(u);
  const a = snapshot(u.home), r = await installLoomr({ ...u, versionDir: build(u, "v1"), src: join(u.root, "elsewhere") });
  expect([r.code, said(r, "migrated")[0].args.slice(0, 2)]).toEqual([0, ["2", "2"]]);
  for (const p of ["mods/spec01-rail", "layouts/spec01.json", "themes/spec01.json", ".loomr-manifest.json"]) expect([p, existsSync(join(u.herdr, p))]).toEqual([p, false]);
  expect(JSON.parse(read(join(u.home, ".claude", "settings.json"))).hooks.PreToolUse.flatMap((e) => e.hooks).filter(isOurs).length).toBe(1);
  const s = JSON.parse(read(join(u.home, ".claude", "settings.json"))); s.added = "since";
  writeFileSync(join(u.home, ".claude", "settings.json"), j(s));
  const back = await rollbackLoomr(u);
  expect(said(back, "merged-back").length).toBe(1);
  const now = JSON.parse(read(join(u.home, ".claude", "settings.json")));
  expect([now.added, now.hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command)).sort()]).toEqual(["since", ['"' + u.home.replaceAll("\\", "/") + '/.local/bin/loomr.exe" guard', "echo mine"].sort()]);
  expect(changed(a, snapshot(u.home, STORE)).filter((k) => !/backup-pre-sqlite|rolled-back/.test(k))).toEqual([".claude/settings.json"]);
});

win("an old mod that changed in its checkout is restored from the copy taken at the upgrade; the same checkout is refused", async () => {
  const u = user(), src = legacy(u);
  expect(await refusal(installLoomr({ ...u, versionDir: build(u, "v1"), src }))).toEqual({ key: "same-folder", args: [src] });
  await installLoomr({ ...u, versionDir: build(u, "v1"), src: join(u.root, "elsewhere") });
  rmSync(join(src, "mods"), { recursive: true });
  const r = await rollbackLoomr(u);
  expect(said(r, "old-copy").length).toBe(2);
  expect(read(join(u.herdr, "mods", "spec01-rail", "main.js"))).toBe("// old");
});

const child = (u, what, versionDir, step) => {
  const code = "const m = await import(" + JSON.stringify(SETUP) + "); const u = " + JSON.stringify({ ...u, versionDir, src: join(u.root, "elsewhere") }) + "; let n = 0; try { await m." + what + "({ ...u, onStep: () => { if (n++ === " + step + ") process.kill(process.pid, 'SIGKILL'); } }); process.exit(42); } catch (e) { console.error(e); process.exit(3); }";
  return Bun.spawn([process.execPath, "-e", code], { stdout: "ignore", stderr: "pipe", env: process.env });
};
const apart = async (u) => { const code = await child(u, "installLoomr", build(u, "v1"), 1e9).exited; if (code !== 42) throw new Error("the install before it failed"); };
async function cutEverywhere(prepare, what, check) {
  let next = 0, last = Infinity;
  const lane = async () => {
    for (let step = next++; step < last; step = next++) {
      const { u, a, v } = await prepare(), p = child(u, what, v, step), code = await p.exited;
      if (code === 42) { last = Math.min(last, step); return; }
      if (code === 3) throw new Error("step " + step + ": " + (await new Response(p.stderr).text()).replace(/^\d+ \|.*$/gm, "").trim().slice(0, 600));
      await check(u, a, v, step);
    }
  };
  await Promise.all(Array.from({ length: 4 }, lane));
  return last;
}
win("killed after any single step, an upgrade is undone or finished by the next run, and never needs a hand", async () => {
  const steps = await cutEverywhere(() => { const u = user(); legacy(u); return { u, a: snapshot(u.home), v: build(u, "v1") }; }, "installLoomr", async (u, a, v, step) => {
    const r = await installLoomr({ ...u, versionDir: v, src: join(u.root, "elsewhere") });
    expect([step, r.lines.some((l) => ["recovered", "finished", "same"].includes(l.key)), said(r, "upgraded").length + said(r, "same").length]).toEqual([step, true, 1]);
    expect([step, existsSync(join(u.herdr, "mods", "spec01-rail")), existsSync(join(ledgerDir(u.home), "loomr.db")), read(join(u.bin, "feed.exe"))]).toEqual([step, false, true, "exe v1"]);
    await rollbackLoomr(u);
    expect([step, changed(a, snapshot(u.home, STORE)).filter((k) => !/backup-pre-sqlite|rolled-back/.test(k))]).toEqual([step, []]);
  });
  expect(steps).toBeGreaterThan(20);
}, 240_000);

win("killed after any single step, an uninstall and a rollback are repeated to the end", async () => {
  const both = await Promise.all([
    cutEverywhere(async () => { const u = user(), a = snapshot(u.home); await apart(u); return { u, a, v: "" }; }, "uninstallLoomr", async (u, a, v, step) => {
      await uninstallLoomr(u);
      expect([step, changed(a, snapshot(u.home, STORE))]).toEqual([step, []]);
    }),
    cutEverywhere(async () => { const u = user(); legacy(u); const a = snapshot(u.home); await apart(u); return { u, a, v: "" }; }, "rollbackLoomr", async (u, a, v, step) => {
      const e = await refusal(rollbackLoomr(u));
      expect([step, e === null || e.key === "not-installed"]).toEqual([step, true]);
      expect([step, changed(a, snapshot(u.home, STORE)).filter((k) => !/backup-pre-sqlite|rolled-back/.test(k))]).toEqual([step, []]);
    }),
  ]);
  for (const n of both) expect(n).toBeGreaterThan(15);
}, 240_000);

win("a step that fails puts everything back and says so; the ledger is moved last", async () => {
  const u = user();
  legacy(u);
  writeFileSync(join(ledgerDir(u.home), "feed-v2.jsonl"), "not json\n");
  const a = snapshot(u.home), e = await refusal(installLoomr({ ...u, versionDir: build(u, "v1"), src: "Z:\\x" }));
  expect([e.key, e.args[0].includes("cannot be read")]).toEqual(["undone", true]);
  expect(changed(a, snapshot(u.home, STORE))).toEqual([]);
});

win("keys: Herdr's file is never made for it, a file that holds loomr's keys alone is given back to Herdr, the user's own section stays", async () => {
  const none = user({ keys: null }), r = await installLoomr({ ...none, versionDir: build(none, "v1") }), file = join(none.herdr, "keys.json"), theirs = '{\r\n\t"global": {"a": "b"}\r\n}';
  expect([existsSync(file), said(r, "keys-later").length, addKeys(none).lines]).toEqual([false, 1, []]);
  writeFileSync(file, theirs);
  addKeys(none);
  expect(JSON.parse(read(file))).toEqual({ global: { a: "b" }, "layout:loomr": KEYS });
  expect(JSON.parse(read(join(none.herdr, "loomr", "paths.json"))).keys).toBeUndefined();
  await uninstallLoomr(none);
  expect(read(file)).toBe(theirs);
  const hurt = user({ keys: { "layout:loomr": KEYS } });
  expect(said(await installLoomr({ ...hurt, versionDir: build(hurt, "v1") }), "keys-repair").length).toBe(1);
  expect(existsSync(join(hurt.herdr, "keys.json"))).toBe(false);
  const own = user({ keys: { global: {}, "layout:loomr": { "ctrl-j": "user.mine" } } }), before = read(join(own.herdr, "keys.json"));
  await installLoomr({ ...own, versionDir: build(own, "v1") });
  await uninstallLoomr(own);
  expect(read(join(own.herdr, "keys.json"))).toBe(before);
  for (const t of ["{}", '{"a":1}', '\ufeff{\n  "a": {}\n}\n', '{\r\n    "a": 1\r\n}\r\n']) { const { text, piece } = addSection(t, "layout:loomr", KEYS); expect([JSON.parse(text.replace("\ufeff", ""))["layout:loomr"], dropSection(text, "layout:loomr", piece)]).toEqual([KEYS, t]); }
});

win("keys: every section the version ships is added, an older one is brought up to date, the user's own section stays, and a rollback puts the old ones back", async () => {
  const next = { "layout:loomr": { ...KEYS, "ctrl-alt-up": "space.prev" }, "layout:loomr-mine": { ...KEYS, "ctrl-alt-up": "space.prev" } }, with2 = (u, id) => { const v = build(u, id); put(join(v, "layouts", "keys.windows.json"), j(next)); return v; };
  const u = user(), file = join(u.herdr, "keys.json"), before = read(file);
  await installLoomr({ ...u, versionDir: with2(u, "v1") });
  expect(JSON.parse(read(file))).toEqual({ global: { "ctrl-t": "mine" }, ...next });
  await uninstallLoomr(u);
  expect(read(file)).toBe(before);
  const o = user(), at = join(o.herdr, "keys.json");
  legacy(o);
  const old = read(at);
  await installLoomr({ ...o, versionDir: with2(o, "v1"), src: "Z:\\x" });
  expect(JSON.parse(read(at))).toEqual({ global: { a: "b" }, ...next });
  const changed = JSON.parse(read(at)); changed.global.extra = "since";
  writeFileSync(at, j(changed));
  await rollbackLoomr(o);
  expect(JSON.parse(read(at))).toEqual({ ...JSON.parse(old), global: { a: "b", extra: "since" } });
  const m = user({ keys: { global: {}, "layout:loomr-mine": { "ctrl-j": "user.mine" } } }), path = join(m.herdr, "keys.json"), own = read(path), r = await installLoomr({ ...m, versionDir: with2(m, "v1") });
  expect([said(r, "keys-theirs")[0].args[1], JSON.parse(read(path))["layout:loomr-mine"], JSON.parse(read(path))["layout:loomr"]]).toEqual(["layout:loomr-mine", { "ctrl-j": "user.mine" }, next["layout:loomr"]]);
  await uninstallLoomr(m);
  expect(read(path)).toBe(own);
});

win("what the user made or changed is kept: a theme of the same name, an edited layout, a skill link to elsewhere; a stranger's loomr.exe stops it", async () => {
  const u = user(), other = join(u.root, "their-skill");
  put(join(u.herdr, "themes", "flockbook.json"), "theirs"); put(join(other, "SKILL.md"), "x");
  symlinkSync(other, join(u.home, ".claude", "skills", "lead"), "junction");
  const r = await installLoomr({ ...u, versionDir: build(u, "v1") });
  expect([read(join(u.herdr, "themes", "flockbook.json")), said(r, "theirs").length, said(r, "skill-theirs").length]).toEqual(["theirs", 1, 1]);
  writeFileSync(join(u.herdr, "layouts", "loomr.json"), "edited");
  await installLoomr({ ...u, versionDir: build(u, "v2") });
  expect(read(join(u.herdr, "layouts", "loomr-edited.json"))).toBe("edited");
  await uninstallLoomr(u);
  expect([existsSync(join(u.home, ".claude", "skills", "lead", "SKILL.md")), read(join(u.herdr, "layouts", "loomr-edited.json"))]).toEqual([true, "edited"]);
  const s = user();
  put(join(s.bin, "loomr.exe"), "a stranger");
  const a = snapshot(s.home);
  expect(await refusal(installLoomr({ ...s, versionDir: build(s, "v1") }))).toEqual({ key: "taken", args: [join(s.bin, "loomr.exe")] });
  expect(changed(a, snapshot(s.home, STORE))).toEqual([]);
});

win("a hook file that is not JSON is left alone and the exit code says so; a move to other folders leaves nothing behind", async () => {
  const u = user();
  put(join(u.home, ".codex", "hooks.json"), "{ bad");
  const r = await installLoomr({ ...u, versionDir: build(u, "v1") });
  expect([r.code, said(r, "hook-bad").length, read(join(u.home, ".codex", "hooks.json"))]).toEqual([1, 1, "{ bad"]);
  const bin = join(u.root, "tools it's"), moved = { ...u, bin };
  await installLoomr({ ...moved, versionDir: build(u, "v2") });
  expect([existsSync(join(u.bin, "loomr.exe")), existsSync(join(bin, "loomr.exe"))]).toEqual([false, true]);
  const h = JSON.parse(read(join(u.home, ".claude", "settings.json"))).hooks.PreToolUse.flatMap((e) => e.hooks).filter(isOurs);
  expect([h.length, /tools|TOOLS/.test(h[0].command)]).toEqual([1, true]);
});

win("an old ledger is not moved under a running serve: its process is named; a number left by a dead one does not stop the upgrade", async () => {
  const u = user(); legacy(u);
  const at = join(ledgerDir(u.home), "serve.pid"), before = snapshot(u.home, STORE);
  put(at, String(process.pid));
  const r = await installLoomr({ ...u, versionDir: build(u, "v1") }).then(() => null, (e) => [e.key, e.args.map(String).at(-1)]);
  expect(r).toEqual(["serve", String(process.pid)]);
  rmSync(at); expect(changed(before, snapshot(u.home, STORE))).toEqual([]);
  put(at, "4");
  expect((await installLoomr({ ...u, versionDir: build(u, "v2") })).code).toBe(0);
  expect(existsSync(join(ledgerDir(u.home), "loomr.db"))).toBe(true);
});

win("stage copies what Herdr and the agents load, with the kernel in each mod and none of what Herdr writes there", () => {
  const u = user(), src = join(import.meta.dir, ".."), to = join(storeOf(u.home), "versions", "s1");
  put(join(to, "bin", "loomr.exe"), "x");
  stage({ src, to, head: "abc", version: "0", bin: "D:\\my tools" });
  for (const m of ["loomr", "spec01-panel"]) expect(read(join(to, "mods", m, "core", "place.js"))).toBe('export const LOOMR = "D:/my tools/loomr.exe", LOCALE = null;\n');
  for (const p of ["mods/loomr/main.js", "mods/loomr/core/view.js", "mods/spec01-panel/core/view.js", "mods/spec01-panel/kit/tokens.js", "layouts/loomr.json", "themes/flockbook.json", "themes/LICENSE-flockbook", "skills/lead/SKILL.md", "uninstall.ps1", "scripts/setup-common.ps1"]) expect([p, stateOf(join(to, p)).kind]).toEqual([p, "file"]);
  for (const p of ["mods/loomr/gpui-kit.d.ts", "mods/spec01-kit"]) expect([p, existsSync(join(to, p))]).toEqual([p, false]);
  for (const p of ["install.ps1", "uninstall.ps1", "scripts/setup-common.ps1"]) expect([p, readFileSync(join(src, p)).subarray(0, 3).toString("hex")]).toEqual([p, "efbbbf"]);
});

const midway = (when, act) => { let hit = false; return () => { if (!hit && when()) { hit = true; act(); } }; };
win("the ledger has moved and the last line of the install record fails: programs and ledger stay together, in both directions", async () => {
  for (const lasting of [false, true]) {
    const u = user(); legacy(u);
    const dir = ledgerDir(u.home), rec = join(storeOf(u.home), "installed.json"), now = () => [existsSync(join(dir, "loomr.db")), existsSync(join(dir, "feed-v2.jsonl")), existsSync(rec) ? JSON.parse(read(rec)).current : null];
    const block = () => { const t = readdirSync(join(storeOf(u.home), "txn")).map((id) => join(storeOf(u.home), "txn", id, "journal.json")).find((p) => JSON.parse(read(p)).status === "applying"); mkdirSync(t + ".next"); return () => rmSync(t + ".next", { recursive: true }); };
    let free = () => {};
    const cut = (when) => midway(when, () => { if (lasting) free = block(); else throw new Error("disk full"); });
    const up = await installLoomr({ ...u, versionDir: build(u, "v1"), onStep: cut(() => existsSync(join(dir, "loomr.db"))) }).then((r) => r.code, (e) => e.key);
    expect([lasting, up, now()]).toEqual([lasting, lasting ? "unfinished" : 0, [true, false, "v1"]]);
    free(); free = () => {};
    expect((await installLoomr({ ...u, versionDir: build(u, "v2") })).code).toBe(0);
    expect(now()).toEqual([true, false, "v2"]);
    expect((await rollbackLoomr(u)).code).toBe(0); expect(now()).toEqual([true, false, "v1"]);
    const down = await rollbackLoomr({ ...u, onStep: cut(() => existsSync(join(dir, "feed-v2.jsonl"))) }).then((r) => r.code, (e) => e.key);
    expect([lasting, down, existsSync(join(dir, "loomr.db")), existsSync(join(dir, "feed-v2.jsonl")), existsSync(join(storeOf(u.home), "installed.json"))]).toEqual([lasting, lasting ? "unfinished" : 0, false, true, false]);
    free(); await Bun.sleep(1100);
    expect((await installLoomr({ ...u, versionDir: build(u, "v3") })).code).toBe(0); expect(now()).toEqual([true, false, "v3"]);
  }
}, 60_000);
