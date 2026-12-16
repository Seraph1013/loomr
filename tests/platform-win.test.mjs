import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  IS_WIN, DOC_EXTS, PIC_EXTS, homeDir, pathEnv, whichBin, parseNpmCmdShim, resolveWinSpawn, isShellAgent,
  msysToWinPath, normPath, validateOpenCheckPath, quotedPath,
} from "../cli/platform.js";
import { withFileLock } from "../cli/lock.js";
import { run } from "../cli/feed.js";
import { hook, bareHcSend, formatMarkers, setRole, markerOf, isRepoCode, HOOK_MATCHER, codexOnWinLine } from "../cli/guard.js";

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

test("homeDir and pathEnv pick the right environment keys", () => {
  expect(homeDir({ HOME: "/h" })).toBe("/h");
  expect(homeDir({ USERPROFILE: "C:\\Users\\a" })).toBe("C:\\Users\\a");
  expect(homeDir({ HOMEDRIVE: "D:", HOMEPATH: "\\Users\\b" })).toBe("D:\\Users\\b");
  expect(homeDir({})).toBeTruthy();
  expect(pathEnv({ PATH: "a;b" })).toBe("a;b");
  expect(pathEnv({})).toBe("");
  if (IS_WIN) {
    expect(pathEnv({ Path: "C:\\bin" })).toBe("C:\\bin");
    expect(pathEnv({ path: "C:\\lower" })).toBe("C:\\lower");
    expect(pathEnv({ Path: "C:\\bin", PATH: undefined })).toBe("C:\\bin");
  }
});

test("whichBin resolves executables, PATHEXT, explicit paths and the hc well-known path", () => {
  const dir = tmp("which-"), env = { PATH: dir, PATHEXT: ".EXE;.CMD" };
  if (IS_WIN) {
    writeFileSync(join(dir, "tool.exe"), "");
    writeFileSync(join(dir, "shim.cmd"), "");
    expect(whichBin("tool", env)).toBe(join(dir, "tool.exe"));
    expect(whichBin("tool.exe", env)).toBe(join(dir, "tool.exe"));
    expect(whichBin("shim", env)).toBe(join(dir, "shim.cmd"));
    expect(whichBin(join(dir, "tool.exe"), env)).toBe(join(dir, "tool.exe"));
    const local = tmp("local-");
    mkdirSync(join(local, "Programs", "herdr-core"), { recursive: true });
    writeFileSync(join(local, "Programs", "herdr-core", "hc.exe"), "");
    expect(whichBin("hc", { LOCALAPPDATA: local })).toBe(join(local, "Programs", "herdr-core", "hc.exe"));
    expect(whichBin("hc.exe", { LOCALAPPDATA: local })).toBe(join(local, "Programs", "herdr-core", "hc.exe"));
  } else {
    writeFileSync(join(dir, "tool"), "");
    chmodSync(join(dir, "tool"), 0o755);
    expect(whichBin("tool", env)).toBe(join(dir, "tool"));
    expect(whichBin("missing", env)).toBeNull();
  }
  expect(whichBin("", env)).toBeNull();
});

test("parseNpmCmdShim and resolveWinSpawn expand .cmd shims to node + script with multiline args intact", () => {
  const dir = tmp("shim-"), env = { PATH: dir, PATHEXT: ".EXE;.CMD" };
  if (IS_WIN) {
    mkdirSync(join(dir, "node_modules", "foo"), { recursive: true });
    writeFileSync(join(dir, "node.exe"), "");
    writeFileSync(join(dir, "node_modules", "foo", "cli.js"), "");
    writeFileSync(join(dir, "foo.cmd"), [
      "@ECHO off",
      "SETLOCAL",
      "SET \"_prog=node\"",
      "\"%_prog%\" \"%dp0%\\node_modules\\foo\\cli.js\" %*",
      "",
    ].join("\r\n"));
    // A real npm global shim layout (as generated for pi, codex, etc.) with node.exe present and absent.
    writeFileSync(join(dir, "pi.cmd"), [
      "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
      "IF EXIST \"%dp0%\\node.exe\" (", "  SET \"_prog=%dp0%\\node.exe\"", ") ELSE (", "  SET \"_prog=node\"", ")", "",
      "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\foo\\cli.js\" %*", "",
    ].join("\r\n"));
    // Extensionless node bin target with a shebang, as shipped by @factory/cli for droid.
    mkdirSync(join(dir, "node_modules", "@factory", "cli", "bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "@factory", "cli", "bin", "droid"), "#!/usr/bin/env node\nconsole.log(1);\n");
    writeFileSync(join(dir, "droid.cmd"), [
      "@ECHO off", "SETLOCAL", "SET \"_prog=node\"",
      "\"%_prog%\"  \"%dp0%\\node_modules\\@factory\\cli\\bin\\droid\" %*", "",
    ].join("\r\n"));
    const hostile = ["line one\nline two", "a&b|c>d", "%PATH%", "quote \"x\""];
    const args = ["foo", ...hostile, "--x"];
    expect(parseNpmCmdShim(join(dir, "foo.cmd"), env)).toEqual([join(dir, "node.exe"), join(dir, "node_modules", "foo", "cli.js")]);
    expect(resolveWinSpawn(args, env)).toEqual([join(dir, "node.exe"), join(dir, "node_modules", "foo", "cli.js"), ...hostile, "--x"]);
    const pi = resolveWinSpawn(["pi", ...hostile], env);
    expect(pi).toEqual([join(dir, "node.exe"), join(dir, "node_modules", "foo", "cli.js"), ...hostile]);
    expect(pi).not.toContain("cmd.exe");
    expect(resolveWinSpawn(["droid", "exec", "a&b"], env)).toEqual([join(dir, "node.exe"), join(dir, "node_modules", "@factory", "cli", "bin", "droid"), "exec", "a&b"]);
    // A .cmd whose own text is not a recognized shim can still unwrap a standard npm .ps1 sibling referencing JS.
    writeFileSync(join(dir, "psonly.cmd"), "@echo off\r\nrem opaque wrapper\r\n");
    writeFileSync(join(dir, "psonly.ps1"), [
      "#!/usr/bin/env pwsh", "$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent", "$exe=\"\"",
      "if (Test-Path \"$basedir/node$exe\") {", "  & \"$basedir/node$exe\"  \"$basedir/node_modules/foo/cli.js\" $args", "}",
      "",
    ].join("\r\n"));
    expect(resolveWinSpawn(["psonly", "x&y"], env)).toEqual([join(dir, "node.exe"), join(dir, "node_modules", "foo", "cli.js"), "x&y"]);
    // Any other .cmd/.bat is rejected with an actionable error and never falls back to a shell.
    writeFileSync(join(dir, "raw.bat"), "@echo off\r\n");
    writeFileSync(join(dir, "opaque.cmd"), "@echo off\r\necho opaque\r\n");
    for (const [name, arg] of [["raw", "a b"], ["opaque", "a&b\nnext"]]) {
      let err = null, result = null;
      try { result = resolveWinSpawn([name, arg], env); } catch (e) { err = e; }
      expect(result).toBeNull();
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain("Unsupported Windows batch entrypoint");
      expect(err.message).toContain(".exe or Node/npm shim");
      expect(err.message).not.toMatch(/cmd\.exe/i);
    }
  } else {
    expect(resolveWinSpawn(["foo", "a"], env)).toEqual(["foo", "a"]);
    expect(parseNpmCmdShim(join(dir, "missing.cmd"), env)).toBeNull();
  }
});

test("isShellAgent normalizes Windows executable names and paths", () => {
  for (const s of ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "C:\\Windows\\System32\\cmd.exe", "C:\\Program Files\\PowerShell\\7\\pwsh.exe", "bash", "zsh", "tmux", "C:\\bin\\nu.exe"]) {
    expect([s, isShellAgent(s)]).toEqual([s, true]);
  }
  for (const s of ["claude-code", "agy", "codex", "pi", "C:\\bin\\claude.exe", "", null, undefined]) {
    expect([s, isShellAgent(s)]).toEqual([s, false]);
  }
});

test("msysToWinPath converts Git Bash and Cygwin paths", () => {
  expect(msysToWinPath("/e/repo/x.js", true)).toBe("E:\\repo\\x.js");
  expect(msysToWinPath("/cygdrive/c/Users/me/a.js", true)).toBe("C:\\Users\\me\\a.js");
  expect(msysToWinPath("/not-drive/path", true)).toBe("/not-drive/path");
  expect(msysToWinPath("relative/x.js", true)).toBe("relative/x.js");
  if (IS_WIN) {
    expect(msysToWinPath("/e/repo/x.js")).toBe("E:\\repo\\x.js");
    expect(msysToWinPath("C:\\already\\win")).toBe("C:\\already\\win");
  }
});

test("validateOpenCheckPath rejects dangerous Windows paths and wrong extensions, accepts .md and contained pictures", () => {
  const winOpt = { win: true };
  for (const bad of ["\\\\server\\share\\a.md", "\\\\?\\C:\\x\\a.md", "\\\\.\\C:\\x\\a.md", "C:\\a.exe:x.md", "C:\\dir\\a.md.", "C:\\dir\\a.md "]) {
    expect([bad, validateOpenCheckPath(bad, DOC_EXTS, winOpt).ok]).toEqual([bad, false]);
  }
  const dir = tmp("open-");
  for (const f of ["a.md", "a.html", "a.lnk", "a.url", "a.exe"]) writeFileSync(join(dir, f), "x");
  const doc = validateOpenCheckPath(join(dir, "a.md"), DOC_EXTS);
  expect(doc.ok).toBe(true);
  expect(doc.path).toContain("a.md");
  for (const f of ["a.lnk", "a.url", "a.exe"]) expect([f, validateOpenCheckPath(join(dir, f), DOC_EXTS).ok]).toEqual([f, false]);
  const pics = join(dir, "pictures"), outside = join(dir, "outside");
  mkdirSync(pics, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(pics, "pic.png"), "x");
  writeFileSync(join(outside, "out.png"), "x");
  expect(validateOpenCheckPath(join(pics, "pic.png"), PIC_EXTS, { underDir: pics }).ok).toBe(true);
  expect(validateOpenCheckPath(join(outside, "out.png"), PIC_EXTS, { underDir: pics }).ok).toBe(false);
});

test("quotedPath keeps safe paths bare and quotes/escapes Windows and POSIX paths", () => {
  expect(quotedPath("/h/paste/web-1.png")).toBe("/h/paste/web-1.png");
  expect(quotedPath("/h/my shots/a'b.png")).toBe("'/h/my shots/a'\\''b.png'");
  expect(quotedPath("C:\\Users\\me\\a.png")).toBe("C:\\Users\\me\\a.png");
  expect(quotedPath("C:\\Users\\me\\her dr\\a.png")).toBe('"C:\\Users\\me\\her dr\\a.png"');
  expect(quotedPath('C:\\a"b\\c.png')).toBe('"C:\\a\\"b\\c.png"');
  expect(quotedPath("E:\\seraph's workplace\\a.png")).toBe('"E:\\seraph\'s workplace\\a.png"');
});

test("withFileLock: two processes appending 100 lines each produce 200 intact JSONL lines", async () => {
  const dir = tmp("lock-"), file = join(dir, "feed.jsonl"), worker = join(dir, "worker.mjs");
  const lockUrl = pathToFileURL(join(import.meta.dir, "../cli/lock.js")).href;
  writeFileSync(worker, [
    `import { withFileLock } from ${JSON.stringify(lockUrl)};`,
    `import { writeSync } from "node:fs";`,
    `const [file, tag] = process.argv.slice(2);`,
    `for (let i = 0; i < 100; i++) await withFileLock(file, (fd) => { writeSync(fd, JSON.stringify({ tag, i }) + "\\n"); });`,
  ].join("\n"));
  const spawn = (tag) => Bun.spawn([process.execPath, worker, file, tag], { stdout: "pipe", stderr: "pipe" });
  const procs = [spawn("a"), spawn("b")];
  const [codes, errs] = await Promise.all([
    Promise.all(procs.map((p) => p.exited)),
    Promise.all(procs.map((p) => new Response(p.stderr).text())),
  ]);
  expect([codes, errs]).toEqual([[0, 0], ["", ""]]);
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  expect(lines.length).toBe(200);
  const parsed = lines.map((l) => JSON.parse(l));
  expect(parsed.filter((x) => x.tag === "a")).toHaveLength(100);
  expect(parsed.filter((x) => x.tag === "b")).toHaveLength(100);
});

test("_exec sets child env vars and returns the child's exit code", async () => {
  const src = join(import.meta.dir, "../cli/feed.js");
  const p = Bun.spawn([process.execPath, src, "_exec", "--env", "LOOMR_TEST_VAR=hello world", "--", process.execPath, "-e", "console.log(process.env.LOOMR_TEST_VAR); process.exit(7)"], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect([out, err, code]).toEqual(["hello world\n", "", 7]);
});

function guardBox() {
  const home = mkdtempSync(join(tmpdir(), "guard-win-"));
  const repo = join(home, "proj");
  mkdirSync(join(repo, ".git"), { recursive: true });
  return { home, repo, feed: join(home, "state", "feed-v2.jsonl") };
}

const call = (b, tool, tool_input, extra = {}) => JSON.stringify({ session_id: "S1", cwd: b.repo, hook_event_name: "PreToolUse", tool_name: tool, tool_input, ...extra });

test("guard: PowerShell tool writes (Set-Content, Add-Content, Out-File, New-Item, [IO.File]::WriteAllText, > and >>) are blocked for an armed lead", async () => {
  const b = guardBox();
  await run(["guard", "on", "--session", "S1"], { env: { HOME: b.home, FEED_FILE: b.feed }, stdin: async () => "" });
  const commands = [
    "Set-Content -Path cli/a.js -Value x",
    "Add-Content -LiteralPath 'src/b.ts' 'x'",
    "Out-File -FilePath src/c.ts -InputObject x",
    "New-Item -ItemType File -Path src/d.js",
    '[IO.File]::WriteAllText("src/e.js", "x")',
    'echo x > cli/f.js',
    'echo x >> "cli/g.js"',
    'pwsh -NoProfile -Command "Set-Content -Path cli/h.js -Value x"',
  ];
  for (const command of commands) {
    expect([command, hook(call(b, "PowerShell", { command }), b.feed, b.home)]).toEqual([command, expect.stringContaining("loomr post")]);
    expect([command, hook(call(b, "Bash", { command }), b.feed, b.home)]).toEqual([command, expect.stringContaining("loomr post")]);
  }
  for (const command of ["Get-Content cli/a.js", 'loomr reply T --kind decision "Set-Content x.js"', "Write-Output 'Set-Content -Path x.js'"]) {
    expect([command, hook(call(b, "PowerShell", { command }), b.feed, b.home)]).toEqual([command, null]);
  }
});

test("guard: Git Bash /c/... paths, C:\\ root termination, hc.exe send envelope gate", async () => {
  const b = guardBox();
  await run(["guard", "on", "--session", "S1"], { env: { HOME: b.home, FEED_FILE: b.feed }, stdin: async () => "" });
  const started = performance.now();
  expect(isRepoCode(IS_WIN ? "C:\\x.js" : "/x.js", b.home)).toBe(false);
  expect(performance.now() - started).toBeLessThan(1000);
  if (IS_WIN) {
    const msysRepo = "/" + b.repo[0].toLowerCase() + b.repo.slice(2).replace(/\\/g, "/");
    expect(msysRepo).toStartWith("/" + b.repo[0].toLowerCase() + "/");
    expect(hook(call(b, "Edit", { file_path: msysRepo + "/cli/a.js" }), b.feed, b.home)).toContain("loomr post");
    expect(hook(call(b, "Edit", { file_path: "/e/repo/x.js" }), b.feed, b.home)).toBeNull();
  }
  expect(bareHcSend("hc.exe send t1 hello")).toBe(true);
  expect(bareHcSend("C:/Users/a/.local/bin/hc.exe send t1 hello")).toBe(true);
  expect(bareHcSend("C:\\Users\\a\\.local\\bin\\hc.exe send t1 hello")).toBe(true);
  expect(bareHcSend("hc.exe send t1 '<hc> hi'")).toBe(false);
  const blocked = hook(call(b, "Bash", { command: "hc.exe send t1 hello" }), b.feed, b.home, { HC_TERMINAL_ID: "t7" });
  expect(blocked).toContain("must start with <hc>");
});

test("guard install + uninstall roundtrip an isolated settings file byte for byte; Windows bin path uses forward slashes and quotes spaces", async () => {
  const home = mkdtempSync(join(tmpdir(), "guard install-"));
  const settings = join(home, ".claude", "settings.json");
  mkdirSync(join(home, ".claude"), { recursive: true });
  const original = JSON.stringify({ env: { A: "1" }, hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "other" }] }] } }, null, 2) + "\n";
  writeFileSync(settings, original);
  const env = { HOME: home, FEED_FILE: join(home, "feed.jsonl") };
  const ins = await run(["guard", "install", "--settings", settings], { env, stdin: async () => "" });
  expect(ins.code).toBe(0);
  const installed = JSON.parse(readFileSync(settings, "utf8"));
  expect(installed.hooks.PreToolUse.at(-1).matcher).toBe(HOOK_MATCHER);
  expect(HOOK_MATCHER).toBe("Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell");
  const cmd = installed.hooks.PreToolUse.at(-1).hooks[0].command;
  if (IS_WIN) {
    const expected = join(home, ".local", "bin", "loomr.exe").replace(/\\/g, "/");
    expect(cmd).toBe((expected.includes(" ") ? '"' + expected + '"' : expected) + " guard");
    expect(cmd).not.toContain("\\");
  } else {
    expect(cmd).toBe(join(home, ".local", "bin", "loomr") + " guard");
  }
  const un = await run(["guard", "uninstall", "--settings", settings], { env, stdin: async () => "" });
  expect(un.code).toBe(0);
  expect(readFileSync(settings, "utf8")).toBe(original);
});

test("guard markers prints <filename>\\t<compact-json> per live marker, sweeps dead PIDs, empty when dir missing", async () => {
  const b = guardBox();
  const env = { HOME: b.home, FEED_FILE: b.feed };
  const empty = await run(["guard", "markers"], { env, stdin: async () => "" });
  expect(empty).toEqual({ code: 0, out: "" });
  setRole(b.feed, "S1", true, { terminal: "t1", pid: process.pid });
  setRole(b.feed, "S2", true, { terminal: "t2" });
  setRole(b.feed, "DEAD", true, { terminal: "t9", pid: 2 ** 22 - 3 });
  const r = await run(["guard", "markers"], { env, stdin: async () => "" });
  expect(r.code).toBe(0);
  const lines = r.out.split("\n").filter(Boolean);
  expect(lines.sort()).toEqual([
    "S1\t" + JSON.stringify({ terminal: "t1", pid: process.pid }),
    "S2\t" + JSON.stringify({ terminal: "t2" }),
  ]);
  expect(existsSync(markerOf(b.feed, "DEAD"))).toBe(false);
  expect(formatMarkers(b.feed)).toBe(r.out);
});

test("codexOnWinLine recognizes native codex.exe, extended-path daemon, and npm codex.js app-server", () => {
  expect(codexOnWinLine('"\\\\?\\C:\\Users\\u\\.codex\\bin\\codex.exe" app-server --listen unix://')).toBe(true);
  expect(codexOnWinLine('C:\\nodejs\\node.exe "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js" app-server')).toBe(true);
  expect(codexOnWinLine('C:\\nodejs\\node.exe "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js" --version')).toBe(false);
  expect(codexOnWinLine('C:\\Windows\\System32\\cmd.exe /c echo hi')).toBe(null);
});
