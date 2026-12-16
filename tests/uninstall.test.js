// uninstall.sh against a real install.sh run in a throwaway HOME (a copy of this checkout as the source, so --purge-state
// never reaches the real .state or bin): dry run changes nothing, uninstall removes every install artifact and the guard
// hooks while user hooks, Flockbook's own mods/flockbook and every other user file stay byte-identical, a second run is a
// no-op, and --purge-state brings HOME back to exactly the state before install.
import { test as bunTest, expect, beforeAll } from "bun:test";
const posixTest = process.platform === "win32" ? bunTest.skip : bunTest;
const test = bunTest;
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uninstall } from "../cli/guard.js";
import { cleanHerdr } from "../cli/uninstall.js";
import { fakeRelease } from "./modfeed-fixture.js";

const REPO = join(import.meta.dir, "..");
const j2 = (v) => JSON.stringify(v, null, 2) + "\n";
const write = (p, text) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); };

// Every entry under the given roots, symlinks not followed: path → D | L:target | F:content.
function snapshot(home, roots = [".claude", ".codex", ".gemini", ".agents", ".config", ".local", "Library/LaunchAgents"]) {
  const out = {};
  const walk = (rel) => {
    const abs = join(home, rel), st = lstatSync(abs);
    if (st.isSymbolicLink()) out[rel] = "L:" + readlinkSync(abs);
    else if (st.isDirectory()) { out[rel] = "D"; for (const n of readdirSync(abs).sort()) walk(join(rel, n)); }
    else out[rel] = "F:" + readFileSync(abs, "utf8");
  };
  for (const r of roots) if (existsSync(join(home, r))) walk(r);
  return out;
}

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "loomr-uninstall-"));
  const src = join(root, "src"), home = join(root, "home"), herdr = join(home, ".config/herdr-app"), mod = join(src, "mods/loomr");
  for (const p of ["cli", "mods", "layouts", "themes", "skills", "web/dist", "install.sh", "uninstall.sh", "package.json"]) cpSync(join(REPO, p), join(src, p), { recursive: true });
  mkdirSync(join(src, "bin"), { recursive: true });
  const log = join(root, "launchctl.log"), stub = join(root, "launchctl");
  write(stub, "#!/bin/sh\necho \"$*\" >> " + JSON.stringify(log) + "\n");
  Bun.spawnSync(["chmod", "+x", stub]);
  // No LOOMR_MOD_SRC and no ~/loomr-flockbook: install.sh must find the mod in its own checkout (mods/loomr).
  const env = { HOME: home, PATH: process.env.PATH, LOOMR_LAUNCHCTL: stub, FLOCKBOOK_RELEASE_URL: fakeRelease(join(root, "release")) };
  const sh = (script, ...args) => { const r = Bun.spawnSync(["sh", join(src, script), ...args], { env, cwd: root }); return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };
  return { root, src, home, herdr, mod, log, sh };
}

// The user's own world before loomr: hooks, a skill, Flockbook, another mod, layouts, keys, a PATH command, mod data.
function seedUser(b) {
  write(join(b.home, ".claude/settings.json"), j2({ env: { A: "1" }, hooks: {
    PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "user-pre" }] }],
    Stop: [{ hooks: [{ type: "command", command: "user-stop" }] }],
  } }));
  write(join(b.home, ".gemini/config/hooks.json"), j2({ "user-hook": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "user-agy" }] }] } }));
  write(join(b.home, ".codex/hooks.json"), j2({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "user-codex" }] }] } }));
  write(join(b.home, ".claude/skills/mine/SKILL.md"), "mine\n");
  symlinkSync("/elsewhere/skills/theirs", join(b.home, ".claude/skills/theirs"));
  mkdirSync(join(b.home, ".agents/skills"), { recursive: true });
  write(join(b.herdr, "mods/flockbook/main.js"), "export default { name: 'flockbook' };\n");
  write(join(b.herdr, "mods/flockbook/mod.json"), j2({ name: "flockbook", title: "Flockbook" }));
  write(join(b.herdr, "mods/my-mod/main.js"), "export default {};\n");
  write(join(b.herdr, "layouts/flockbook.json"), j2({ mine: true }));
  write(join(b.herdr, "themes/mine.json"), j2({ mine: true }));
  write(join(b.herdr, "keys.json"), j2({ global: { "cmd-k": "menu" }, "layout:flockbook": { "cmd-b": "flockbook.sidebar", x: 1 } }));
  write(join(b.herdr, "shared.json"), JSON.stringify({ layout: "flockbook", "flockbook.agent": null }));
  write(join(b.herdr, "data/my-mod/state.json"), "{}\n");
  write(join(b.home, ".local/bin/other"), "#!/bin/sh\n");
  write(join(b.home, "Library/LaunchAgents/com.example.mine.plist"), "<plist/>\n");
}

const LINKS = [".local/bin/loomr", ".local/bin/loom", ".local/bin/feed", ".claude/skills/loomr", ".claude/skills/lead", ".agents/skills/loomr", ".agents/skills/lead",
  ...["loomr", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs"].map((m) => ".config/herdr-app/mods/" + m),
  ...["loomr", "loomr-flockbook", "spec01", "glass", "linear-light"].map((l) => ".config/herdr-app/layouts/" + l + ".json"),
  ...["spec01", "glass", "linear-light", "linear-dark"].map((t) => ".config/herdr-app/themes/" + t + ".json")];
const hooksOf = (home) => JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8")).hooks;
const loomrHooks = (home) => Object.values(hooksOf(home) ?? {}).flat().flatMap((e) => e.hooks).filter((h) => /loomr guard/.test(h.command));

const AGENT_FILES = [[".gemini/config/hooks.json", "loomr guard --agent agy", "user-agy"], [".codex/hooks.json", "loomr guard --agent codex", "user-codex"]];

let b, baseline, installed, outs = {};
beforeAll(() => {
  if (process.platform === "win32") return;
  b = sandbox();
  seedUser(b);
  baseline = snapshot(b.home);
  outs.install1 = b.sh("install.sh");
  // What Herdr / loomr produce after install: the patched loomr-flockbook copy (marked), mod state, a launchd service, history.
  write(join(b.herdr, "mods/loomr-flockbook/.loomr-flockbook"), "built from " + b.herdr + "/mods/flockbook\n");
  write(join(b.herdr, "mods/loomr-flockbook/main.js"), "export default {};\n");
  outs.install2 = b.sh("install.sh");
  for (const d of ["loomr", "loomr-flockbook", "spec01-panel"]) write(join(b.herdr, "data", d, "state.json"), "{}\n");
  const shared = JSON.parse(readFileSync(join(b.herdr, "shared.json"), "utf8"));
  write(join(b.herdr, "shared.json"), JSON.stringify({ ...shared, layout: "loomr", "loomr.guarded": { ids: ["t1"] }, "spec01.feedTick": 1, "loomr-flockbook.screen": "chat" }));
  write(join(b.home, "Library/LaunchAgents/com.local.loomr-serve.plist"), "<plist><string>" + b.home + "/.local/bin/loomr</string></plist>\n");
  write(join(b.src, ".state/feed-v2.jsonl"), "{}\n");
  installed = snapshot(b.home);
}, 120_000);

posixTest("install.sh in the sandbox put every artifact in place (the fixture uninstall must undo)", () => {
  expect([outs.install1.code, outs.install2.code]).toEqual([0, 0]);
  for (const l of LINKS) expect([l, installed[l]?.startsWith("L:")]).toEqual([l, true]);
  expect(installed[".config/herdr-app/mods/loomr"]).toBe("L:" + b.mod);
  expect(b.mod).toBe(join(b.src, "mods/loomr"));
  expect(existsSync(join(b.home, "loomr-flockbook"))).toBe(false);
  expect(outs.install1.out).toContain("linked " + b.herdr + "/mods/loomr -> " + b.src + "/mods/loomr");
  expect(outs.install1.out).not.toContain("skip   loomr");
  expect(installed[".config/herdr-app/flockbook/bin/flockbook-modfeed"]).toStartWith("F:");
  expect(installed[".config/herdr-app/layouts/loomr.json"]).toBe("L:" + join(b.src, "layouts/loomr.json"));
  expect(loomrHooks(b.home).map((h) => h.command)).toEqual(["guard", "guard stop", "guard brief"].map((s) => b.home + "/.local/bin/loomr " + s));
  for (const [p, a, user] of AGENT_FILES) for (const s of [a, user]) expect([p, s, installed[p].split(s).length]).toEqual([p, s, 2]);
  expect(Object.keys(JSON.parse(readFileSync(join(b.herdr, "keys.json"), "utf8")))).toEqual(["global", "layout:flockbook", "layout:loomr-flockbook", "layout:loomr"]);
  expect(existsSync(join(b.src, "bin/loomr"))).toBe(true);
});

posixTest("the old orchestrator skill link: install prunes the one into this checkout, uninstall drops a leftover; a foreign one stays", () => {
  const s = sandbox(), old = [".claude", ".agents"].map((d) => join(s.home, d, "skills/orchestrator")), theirs = join(s.home, ".claude/skills/theirs");
  const link = () => { for (const p of old) { mkdirSync(join(p, ".."), { recursive: true }); symlinkSync(join(s.src, "skills/orchestrator"), p); } };
  const there = () => [...old, theirs].map((p) => lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ?? false);
  link();
  symlinkSync("/elsewhere/skills/orchestrator", theirs);
  const r = s.sh("install.sh");
  expect([r.code, there()]).toEqual([0, [false, false, true]]);
  for (const p of old) expect(r.out).toContain("pruned " + p);
  expect(readlinkSync(join(s.home, ".claude/skills/lead"))).toBe(join(s.src, "skills/lead"));
  link();
  expect([s.sh("uninstall.sh").code, there()]).toEqual([0, [false, false, true]]);
  expect(lstatSync(join(s.home, ".claude/skills/lead"), { throwIfNoEntry: false })).toBeUndefined();
}, 120_000);

posixTest("--dry-run lists every item and changes nothing", () => {
  const r = b.sh("uninstall.sh", "--dry-run");
  expect(r.code).toBe(0);
  expect(snapshot(b.home)).toEqual(installed);
  expect(existsSync(b.log)).toBe(false);
  for (const l of LINKS) expect([l, r.out.includes("would  unlink " + join(b.home, l))]).toEqual([l, true]);
  for (const s of ["would  remove " + b.herdr + "/mods/loomr-flockbook", "would  bootout gui/", "would  unhook PreToolUse: ", "would  unhook Stop: ", "would  unhook SessionStart: ", ...AGENT_FILES.map(([p, a]) => a + " in " + join(b.home, p)),
    "would  drop keys.json: layout:loomr", "would  drop keys.json: layout:loomr-flockbook", "would  drop shared.json: layout loomr → flockbook", "keep   " + b.src + "/.state", "dry run done: nothing was changed"]) expect(r.out).toContain(s);
  expect(r.out).not.toContain("mods/flockbook ");
  expect(r.out).not.toContain("mods/my-mod");
});

posixTest("uninstall removes every loomr artifact and guard hook; user hooks, mods/flockbook and user files stay byte-identical", () => {
  const r = b.sh("uninstall.sh");
  expect([r.code, r.out]).toEqual([0, expect.stringContaining("loomr uninstalled")]);
  const now = snapshot(b.home);
  for (const l of LINKS) expect([l, now[l]]).toEqual([l, undefined]);
  expect(now[".config/herdr-app/mods/loomr-flockbook"]).toBeUndefined();
  expect(now[".config/herdr-app/flockbook"]).toBeUndefined();
  expect(now["Library/LaunchAgents/com.local.loomr-serve.plist"]).toBeUndefined();
  expect(readFileSync(b.log, "utf8")).toMatch(/^bootout gui\/\d+\/com\.local\.loomr-serve\n$/);
  // settings.json, keys.json: back to the user's bytes; every other user entry untouched.
  for (const [p, v] of Object.entries(baseline)) if (!p.endsWith("shared.json")) expect([p, now[p]]).toEqual([p, v]);
  expect(loomrHooks(b.home)).toEqual([]);
  expect(hooksOf(b.home)).toEqual({ PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "user-pre" }] }], Stop: [{ hooks: [{ type: "command", command: "user-stop" }] }] });
  // the active layout fell back to Flockbook; state is kept without --purge-state
  const shared = JSON.parse(readFileSync(join(b.herdr, "shared.json"), "utf8"));
  expect(shared.layout).toBe("flockbook");
  expect(shared["loomr.guarded"]).toEqual({ ids: ["t1"] });
  expect(existsSync(join(b.herdr, "data/loomr/state.json"))).toBe(true);
  expect(existsSync(join(b.src, ".state/feed-v2.jsonl"))).toBe(true);
  expect(r.out).toContain("add --purge-state to delete it too");
});

posixTest("a second uninstall is a no-op that still exits 0", () => {
  const before = snapshot(b.home), r = b.sh("uninstall.sh");
  expect(r.code).toBe(0);
  expect(snapshot(b.home)).toEqual(before);
  expect(r.out).not.toMatch(/^(unlink|remove|unhook|drop)\s/m);
  expect(r.out).toContain("ok     no loomr guard hook in");
});

posixTest("--purge-state also drops .state, bin and loomr's Herdr mod state: HOME is exactly what it was before install", () => {
  const r = b.sh("uninstall.sh", "--purge-state");
  expect(r.code).toBe(0);
  expect(snapshot(b.home)).toEqual(baseline);
  expect(existsSync(join(b.src, ".state"))).toBe(false);
  expect(existsSync(join(b.src, "bin"))).toBe(false);
  expect(b.sh("uninstall.sh", "--purge-state").code).toBe(0);
  expect(snapshot(b.home)).toEqual(baseline);
});

posixTest("look-alikes that are not loomr's are kept: real dirs/files, foreign symlinks, an unmarked loomr-flockbook", () => {
  const s = sandbox(), h = s.herdr;
  write(join(h, "mods/spec01-pane/main.js"), "mine\n");
  write(join(h, "mods/loomr-flockbook/main.js"), "mine\n");
  write(join(h, "layouts/glass.json"), "{}\n");
  mkdirSync(join(h, "themes"), { recursive: true });
  symlinkSync("/elsewhere/themes/spec01.json", join(h, "themes/spec01.json"));
  mkdirSync(join(s.home, ".local/bin"), { recursive: true });
  symlinkSync("/usr/bin/true", join(s.home, ".local/bin/feed"));
  write(join(s.home, ".local/bin/loom"), "#!/bin/sh\n");
  mkdirSync(join(s.home, ".claude/skills"), { recursive: true });
  symlinkSync("/elsewhere/skills/loomr", join(s.home, ".claude/skills/loomr"));
  write(join(s.home, ".claude/settings.json"), "{ not json");
  const before = snapshot(s.home), r = s.sh("uninstall.sh");
  expect(snapshot(s.home)).toEqual(before);
  expect(r.code).toBe(1);
  expect(r.out).toContain("is not valid JSON, left untouched");
  write(join(s.home, ".claude/settings.json"), "{}\n");
  const r2 = s.sh("uninstall.sh");
  expect(r2.code).toBe(0);
  expect(snapshot(s.home)).toEqual({ ...before, ".claude/settings.json": "F:{}\n" });
  for (const p of ["mods/spec01-pane", "mods/loomr-flockbook", "layouts/glass.json", "themes/spec01.json"]) expect(r2.out).toContain("keep   " + join(h, p));
  expect(r2.out).toContain("keep   " + join(s.home, ".local/bin/feed"));
});

test("guard uninstall: drops only loomr guard hooks, empties cleanly, never creates or rewrites a file it did not change", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-un-")), path = join(dir, "settings.json");
  expect(uninstall(join(dir, "missing.json"))).toEqual([]);
  expect(existsSync(join(dir, "missing.json"))).toBe(false);
  const user = { type: "command", command: "/usr/bin/other loomr guard-ish" };
  writeFileSync(path, j2({ model: "x", hooks: {
    PreToolUse: [{ matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", hooks: [{ type: "command", command: "/h/.local/bin/loomr guard", timeout: 5 }, user] }],
    Stop: [{ hooks: [{ type: "command", command: "/h/.local/bin/loomr guard stop", timeout: 5 }] }],
    SessionStart: [{ matcher: "compact|clear", hooks: [{ type: "command", command: "loomr guard brief", timeout: 10 }] }],
    Notification: "odd",
  } }));
  expect(uninstall(path, { dryRun: true })).toHaveLength(3);
  expect(JSON.parse(readFileSync(path, "utf8")).hooks.Stop).toHaveLength(1);
  expect(uninstall(path)).toEqual(["PreToolUse: /h/.local/bin/loomr guard", "Stop: /h/.local/bin/loomr guard stop", "SessionStart: loomr guard brief"]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ model: "x", hooks: { PreToolUse: [{ matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", hooks: [user] }], Notification: "odd" } });
  const text = readFileSync(path, "utf8");
  expect(uninstall(path)).toEqual([]);
  expect(readFileSync(path, "utf8")).toBe(text);
  writeFileSync(path, j2({ hooks: { Stop: [{ hooks: [{ type: "command", command: "x/loomr guard stop" }] }] } }));
  uninstall(path);
  expect(readFileSync(path, "utf8")).toBe("{}\n");
});

test("cleanHerdr: drops only the keys install added for gone layouts, resets a gone active layout, purges mod state on request", () => {
  const keys = { global: {}, "layout:flockbook": { a: 1 }, "layout:loomr": { a: 1 }, "layout:loomr-flockbook": { a: 1 }, "layout:glass": { a: 1 } };
  const shared = { layout: "loomr", "loomr.guarded": 1, "spec01.x": 2, "loomr-flockbook.screen": "chat", "flockbook.agent": null, loomrish: 3 };
  const r = cleanHerdr({ keys, shared }, { gone: ["loomr", "loomr-flockbook", "glass"], fallback: "flockbook" });
  expect(Object.keys(r.keys)).toEqual(["global", "layout:flockbook", "layout:glass"]);
  expect(r.shared).toEqual({ ...shared, layout: "flockbook" });
  expect(cleanHerdr({ keys, shared }, { gone: ["loomr"], purge: true }).shared).toEqual({ "flockbook.agent": null, loomrish: 3 });
  expect(cleanHerdr({ keys, shared: { layout: "flockbook" } }, { gone: [] })).toEqual({ keys: null, shared: null, notes: [] });
});
