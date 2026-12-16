// Native Windows support for the mods: path helpers, .exe sidecar, safe opening, pure JS normalization and panel helpers.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { agent } from "./fixtures.mjs";
import * as Plat from "../../mods/loomr/platform.js";
import * as S from "../../mods/loomr/sidecar.js";
import * as R from "../../mods/loomr/resources.js";
import * as Pic from "../../mods/loomr/pictures.js";
import { quoted, withFiles, base, chooseFiles, canPick } from "../../mods/loomr/composer.js";
import { isShellAgent, orchestrators, shellLike, agentTitle } from "../../mods/loomr/pure.js";
import { agentTitle as fbAgentTitle } from "../../mods/loomr-flockbook/pure.js";
import { findAgyLog } from "../../mods/loomr/agylog.js";
import { isWinPath, feedBin, stateDir, snoozeFile, scopeRepo, openTarget } from "../../mods/spec01-panel/panel.js";

const winWindow = () => ({ platform: "windows", titlebar: "none", buttons: true, maximized: false, fullscreen: false, active: true, visible: true });
const appHome = "C:\\Users\\me\\AppData\\Roaming\\herdr-app";
const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const hdr = (cmd) => ({ type: "header", protocol: 1, command: cmd });
const end = (ok = true) => ({ type: "end", ok, ms: 1 });

beforeEach(() => reset());

test("platform helpers: window platform first, path fallback without a window, separators and prefixes", () => {
  fake.window = winWindow();
  assert.equal(Plat.isWindows(), true);
  assert.equal(Plat.isWindows("/home/me"), true, "window().platform wins while a window exists");
  fake.window = null;
  for (const p of ["C:\\Users\\me", "C:/Users/me", "\\\\server\\share", "d:\\x"]) assert.equal(Plat.isWindows(p), true, p);
  for (const p of ["/home/me", "/Users/me", "", null]) assert.equal(Plat.isWindows(p), false, String(p));
  for (const p of ["/tmp/a", "C:\\tmp\\a", "C:/tmp/a"]) assert.equal(Plat.isAbsPath(p), true, p);
  for (const p of ["~/a", "relative/a", "relative\\a", "", null]) assert.equal(Plat.isAbsPath(p), false, String(p));
  assert.equal(Plat.stripExtended("\\\\?\\C:\\Users\\x\\a.png"), "C:\\Users\\x\\a.png");
  assert.equal(Plat.stripExtended("/tmp/a.png"), "/tmp/a.png");
  assert.equal(Plat.joinPath("/home/test", "flockbook", "bin"), "/home/test/flockbook/bin");
  assert.equal(Plat.joinPath("/home/test/", "/flockbook/", "/bin/"), "/home/test/flockbook/bin");
  reset(); fake.window = winWindow();
  assert.equal(Plat.joinPath("C:\\Users\\me\\", "loomr", "paths.json"), "C:\\Users\\me\\loomr\\paths.json");
  assert.equal(Plat.joinPath("C:\\Users\\me", "/loomr/", "paths.json"), "C:\\Users\\me\\loomr\\paths.json");
});

test("loomrBin reads <appHome>/loomr/paths.json once and falls back to loomr on PATH", async () => {
  fake.window = winWindow(); fake.appHome = appHome;
  let reads = 0; const asked = [];
  fake.readText = (p) => { reads++; asked.push(p); return JSON.stringify({ loomr: "C:\\Users\\me\\loomr\\loomr.exe", state: "C:\\Users\\me\\loomr\\.state" }); };
  assert.equal(await Plat.loomrBin(), "C:\\Users\\me\\loomr\\loomr.exe");
  assert.equal(await Plat.loomrBin(), "C:\\Users\\me\\loomr\\loomr.exe");
  assert.equal(reads, 1, "paths.json is cached after the first read");
  assert.deepEqual(asked, ["C:\\Users\\me\\AppData\\Roaming\\herdr-app\\loomr\\paths.json"]);
  reset(); fake.window = winWindow(); fake.appHome = appHome;
  fake.readText = () => { throw new Error("missing"); };
  assert.equal(await Plat.loomrBin(), "loomr");
});

test("Windows sidecar paths use the compiled .exe and backslash cache/pictures", () => {
  fake.window = winWindow(); fake.appHome = appHome;
  assert.equal(S.sidecarPath(), "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\bin\\flockbook-modfeed.exe");
  assert.ok(!S.sidecarPath().endsWith(".cmd"));
  assert.equal(S.cachePath(), "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\cache.json");
  assert.equal(S.picturesDir(), "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\pictures");
  reset();
  assert.equal(S.sidecarPath(), "/home/test/.config/herdr-app/flockbook/bin/flockbook-modfeed");
  assert.equal(S.cachePath(), "/home/test/.config/herdr-app/flockbook/cache.json");
});

test("openPicture on Windows opens through loomr open --kind picture, never a shell", async () => {
  fake.window = winWindow(); fake.appHome = appHome;
  const paths = "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\loomr\\paths.json";
  fake.readText = (p) => (p === paths ? JSON.stringify({ loomr: "C:\\bin\\loomr.exe" }) : null);
  const picPath = "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\pictures\\a.png";
  fake.exec = (cmd, args) => {
    assert.equal(cmd, S.sidecarPath());
    assert.equal(args[0], "picture");
    return jl(hdr("picture"), { type: "picture", ok: true, path: picPath, width: 10, height: 10 }, end());
  };
  const ran = [];
  const r = await S.openPicture("/logs/a.jsonl", { digest: "d", file: "a.jsonl", index: 0, offset: 0 }, (cmd, args) => { ran.push([cmd, args]); return { code: 0, stdout: "", stderr: "" }; }, "windows");
  assert.deepEqual(r, { path: picPath });
  assert.deepEqual(ran, [["C:\\bin\\loomr.exe", ["open", "--kind", "picture", "--path", picPath]]]);
  for (const [cmd, args] of ran) {
    assert.doesNotMatch(cmd, /^cmd(\.exe)?$/i);
    assert.ok(!args.includes("/c") && !args.includes("start"));
  }
});

test("imageSource normalizes Windows separators/prefixes, compares drives case-insensitively and rejects traversal", () => {
  const home = "C:\\Users\\me\\AppData\\Roaming\\herdr-app";
  assert.equal(Pic.imageSource("C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\pictures\\a.png", home), "flockbook/pictures/a.png");
  assert.equal(Pic.imageSource("\\\\?\\C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\pictures\\a.png", home), "flockbook/pictures/a.png");
  assert.equal(Pic.imageSource("c:\\users\\me\\appdata\\roaming\\herdr-app\\flockbook\\pictures\\a.png", home), "flockbook/pictures/a.png");
  assert.equal(Pic.imageSource("C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\..\\secret.png", home), null);
  assert.equal(Pic.imageSource("C:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\\\pictures\\a.png", home), null);
  assert.equal(Pic.imageSource("D:\\Users\\me\\AppData\\Roaming\\herdr-app\\flockbook\\a.png", home), null);
  assert.equal(Pic.imageSource("C:\\Users\\me\\AppData\\Roaming\\herdr-app2\\flockbook\\a.png", home), null);
  assert.equal(Pic.imageSource("/home/test/.config/herdr-app/flockbook/a.png", "/home/test/.config/herdr-app"), "flockbook/a.png");
  assert.equal(Pic.imageSource("/home/test/.config/herdr-app/../a.png", "/home/test/.config/herdr-app"), null);
});

test("resources on Windows: openPlan returns openLocal and openItem runs loomr open --kind doc", async () => {
  fake.window = winWindow(); fake.appHome = appHome;
  const target = "C:\\Users\\me\\docs\\plan.md", real = "C:\\Users\\me\\docs\\real plan.md";
  assert.deepEqual(R.openPlan({ kind: "doc", target, exists: true }, "t1"), { openLocal: target });
  assert.match(R.openPlan({ kind: "doc", target: "C:\\Users\\me\\docs\\run.sh", exists: true }, "t1").why, /does not open/);
  assert.match(R.openPlan({ kind: "doc", target: "C:\\Users\\me\\docs\\plan.md", exists: false }, "t1").why, /not found/);
  const asked = [];
  fake.exec = (cmd, args) => {
    assert.equal(cmd, S.sidecarPath());
    if (args[0] === "version") return jl(hdr("version"), { type: "version", commands: ["version", "open-check"] }, end());
    if (args[0] === "open-check") {
      const p = args[args.indexOf("--path") + 1]; asked.push(p);
      return jl(hdr("open-check"), { type: "openable", ok: true, path: real }, end());
    }
    return jl(hdr(args[0]), end());
  };
  const paths = "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\loomr\\paths.json";
  fake.readText = (p) => (p === paths ? JSON.stringify({ loomr: "C:\\bin\\loomr.exe" }) : null);
  const ran = [];
  const plan = await R.openItem({ kind: "doc", target, exists: true }, "t1", {}, (cmd, args) => { ran.push([cmd, args]); return { code: 0 }; });
  assert.deepEqual(asked, [target]);
  assert.deepEqual(plan, { cmd: "C:\\bin\\loomr.exe", args: ["open", "--kind", "doc", "--path", real] });
  assert.deepEqual(ran, [["C:\\bin\\loomr.exe", ["open", "--kind", "doc", "--path", real]]]);
  assert.ok(!ran.some(([cmd, args]) => /^cmd(\.exe)?$/i.test(cmd) || args.includes("/c") || args.includes("start")));
});

test("composer quoted/base: POSIX single quotes unchanged, Windows drive/backslash paths double-quoted safely", () => {
  assert.equal(quoted("/tmp/a.png"), "/tmp/a.png");
  assert.equal(quoted("/tmp/my shot.png"), "'/tmp/my shot.png'");
  assert.equal(quoted("/tmp/it's.png"), "'/tmp/it'\\''s.png'");
  assert.equal(quoted("C:\\Users\\me\\a.png"), "C:\\Users\\me\\a.png");
  assert.equal(quoted("C:\\Users\\me\\My Files\\a.png"), '"C:\\Users\\me\\My Files\\a.png"');
  assert.equal(quoted("E:\\seraph's workplace\\a.png"), '"E:\\seraph\'s workplace\\a.png"');
  assert.equal(quoted("C:\\Users\\me\\My \"Shot\".png"), '"C:\\Users\\me\\My \\"Shot\\".png"');
  assert.equal(withFiles("look", ["E:\\seraph's workplace\\a.png"]), 'look "E:\\seraph\'s workplace\\a.png"');
  assert.equal(base("C:\\Users\\me\\shot.png"), "shot.png");
  assert.equal(base("/tmp/shot.png"), "shot.png");
});

test("composer pick uses Herdr's native pickFiles on Windows", async () => {
  fake.window = winWindow();
  assert.equal(canPick(), true);
  fake.pickFiles = async (opts) => { assert.deepEqual(opts, { prompt: "Attach files", multiple: true }); return ["C:\\a b\\shot.png", null, ""]; };
  assert.deepEqual(await chooseFiles(), { files: ["C:\\a b\\shot.png"], error: null });
  assert.deepEqual(log.pickFiles, [{ prompt: "Attach files", multiple: true }]);
});

test("pure.js: Windows executable names normalize for shells and agents; cwd splits on backslashes", () => {
  for (const p of ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "C:\\Windows\\System32\\cmd.exe", "C:/Windows/System32/wsl.exe", "C:\\Windows\\System32\\conhost.exe", "wt.exe"]) {
    assert.equal(isShellAgent(p), true, p);
  }
  for (const p of ["C:\\Users\\me\\claude.exe", "claude-code", "C:\\tools\\pi.cmd", "", null]) assert.equal(isShellAgent(p), false, String(p));
  const agents = [agent("hc:t1", "working", { space: "s" }), agent("hc:t2", "working", { space: "s" })];
  const terms = [
    { address: "t1", parent: null, agent: "antigravity", state: "live" },
    { address: "t2", parent: "hc:t1", agent: "C:\\Windows\\System32\\cmd.exe", state: "live" },
  ];
  assert.deepEqual([...orchestrators(agents, terms, new Set())], [], "a shell under a Lead is not a live worker");
  terms[1].agent = "C:\\Users\\me\\claude.exe";
  assert.deepEqual([...orchestrators(agents, terms, new Set())], ["t1"]);
  assert.equal(shellLike(null, { agent: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" }), true);
  assert.equal(shellLike(null, { agent: "C:\\Users\\me\\claude.exe" }), false);
  assert.equal(agentTitle(null, { cwd: "C:\\Users\\me\\projects\\proj-a" }), "proj-a");
  assert.equal(fbAgentTitle(null, { cwd: "C:\\Users\\me\\projects\\proj-b" }), "proj-b");
});

test("agylog findAgyLog returns null immediately on Windows paths without calling exec", async () => {
  let asked = 0;
  const exec = async () => { asked++; return { code: 0, stdout: "" }; };
  assert.equal(await findAgyLog({ terminal: "t1", home: "C:\\Users\\me", exec }), null);
  assert.equal(await findAgyLog({ terminal: "t1", home: "C:/Users/me", exec }), null);
  assert.equal(await findAgyLog({ terminal: "t1", home: "\\\\server\\share", exec }), null);
  assert.equal(asked, 0);
});

test("sidecar on Windows never holds a lost AGY log or locally rewrites new-conversation", async () => {
  fake.window = winWindow(); fake.appHome = appHome;
  const cache = S.cachePath(), paths = "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\loomr\\paths.json";
  let cacheText = JSON.stringify({ entries: { t1: { kind: "agy", path: "C:\\old\\log.jsonl", process: "43@9" } }, feeds: {} });
  fake.readText = (p) => (p === paths ? null : p === cache ? cacheText : null);
  let feedStep = 0; const asked = [];
  fake.exec = (cmd, args) => {
    asked.push([cmd, args]);
    if (cmd !== S.sidecarPath()) return { code: 127, stdout: "", stderr: "" };
    if (args[0] === "feed") {
      feedStep++;
      if (feedStep === 1) return jl(hdr("feed"), { type: "log", agent: "agy", path: "C:\\old\\log.jsonl", cursor: "c1", start: 0, size: 10, model: null }, { type: "splice", at: 0, count: 0 }, end());
      return jl(hdr("feed"), { type: "log", agent: "agy", path: null, cursor: null, start: 0, size: 0, model: null }, { type: "splice", at: 0, count: 0 }, end());
    }
    if (args[0] === "send") {
      cacheText = JSON.stringify({ entries: { t1: { kind: "agy", path: null, process: "43@9" } }, feeds: {} });
      return jl(hdr("send"), { type: "done", result: "changed", message: S.AGENT_CHANGED }, end());
    }
    return jl(hdr(args[0]), end());
  };
  const first = await S.feed("t1");
  assert.equal(first.error, null);
  assert.ok(first.lines.some((l) => l.type === "log" && l.path === "C:\\old\\log.jsonl"));
  const second = await S.feed("t1");
  assert.equal(second.held, undefined, "no stale held flag on Windows");
  assert.ok(second.lines.some((l) => l.type === "log" && l.path === null));
  const sent = await S.send("t1", "hi", [], { agent: "agy", path: "C:\\old\\log.jsonl" });
  const done = sent.lines.find((l) => l.type === "done");
  assert.equal(done.result, "changed");
  assert.equal(done.message, S.AGENT_CHANGED);
  assert.ok(!asked.some(([c]) => c === "hc" || c === "lsof" || c === "ls"), "no POSIX lookup commands");
});

test("spec01-panel helpers: Windows feedBin/stateDir/scopeRepo/openTarget", () => {
  assert.equal(isWinPath("C:\\Users\\v"), true);
  assert.equal(isWinPath("C:/Users/v"), true);
  assert.equal(isWinPath("/Users/v"), false);
  assert.equal(feedBin("C:\\Users\\v"), "loomr");
  assert.equal(feedBin("/Users/v"), "/Users/v/loomr/bin/loomr");
  assert.equal(stateDir("C:\\Users\\v"), "C:\\Users\\v\\loomr\\.state");
  assert.equal(stateDir("C:\\Users\\v\\"), "C:\\Users\\v\\loomr\\.state");
  assert.equal(stateDir("/Users/v"), "/Users/v/loomr/.state");
  assert.equal(snoozeFile("C:\\Users\\v"), "C:\\Users\\v\\loomr\\.state\\snooze.json");
  assert.equal(snoozeFile("/Users/v"), "/Users/v/loomr/.state/snooze.json");
  assert.equal(scopeRepo({ name: "~", folder: "C:\\Users\\victor\\herdr-spec01\\" }, ["herdr-spec01"]), "herdr-spec01");
  assert.equal(scopeRepo({ name: "api", folder: "C:\\Users\\v\\api" }, ["api"]), "api");
  assert.equal(openTarget("C:\\Users\\v\\a.html", "C:\\Users\\v"), "C:\\Users\\v\\a.html");
  assert.equal(openTarget("C:/Users/v/a.html", "C:\\Users\\v"), "C:/Users/v/a.html");
  assert.equal(openTarget("~\\docs\\a.md", "C:\\Users\\v"), "C:\\Users\\v\\docs\\a.md");
  assert.equal(openTarget("~/docs/a.md", "C:\\Users\\v"), "C:\\Users\\v\\docs\\a.md");
  assert.equal(openTarget("~/a.html", "/Users/v/"), "/Users/v/a.html");
  assert.equal(openTarget("https://x.example/a", "C:\\Users\\v"), "https://x.example/a");
  for (const bad of ["javascript:alert(1)", "relative\\a.html", "relative/a.html", "~user/x", ""]) assert.equal(openTarget(bad, "C:\\Users\\v"), null, bad);
});
