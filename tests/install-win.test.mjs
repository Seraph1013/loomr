// Native Windows installer/uninstaller tests (install.ps1 / uninstall.ps1), offline, in throwaway directories.
// The checkout is copied to a temp source before every run, so builds, mod kit copies and .state stay out of this
// working tree; HOME, USERPROFILE, HERDR_APP_HOME and LOOMR_BIN_DIR all point inside the throwaway root.
// On non-Windows hosts the tests are skipped (macOS/Linux use install.sh / uninstall.sh).
import { test, expect, beforeAll, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = join(import.meta.dir, "..");
const ON_WIN = process.platform === "win32";
const wtest = ON_WIN ? test : test.skip;
const BUN_EXE = process.env.LOOMR_TEST_BUN || process.execPath;
const PS51 = process.env.LOOMR_TEST_PS ? (Bun.which(process.env.LOOMR_TEST_PS) || process.env.LOOMR_TEST_PS) : join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const j2 = (v) => JSON.stringify(v, null, 2) + "\n";
const write = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const norm = (p) => normalize(p).toLowerCase();
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const isJunction = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const readlink = (p) => readlinkSync(p);

// Tiny stand-in for the modfeed sidecar when cli/modfeed.js is not on this branch yet: `version` succeeds.
const STUB_MODFEED = 'if (process.argv[2] === "version") console.log(JSON.stringify({ type: "version", protocol: 1 }));\n';

const COPY_ITEMS = ["cli", "mods", "layouts", "themes", "skills", "web", "package.json", "install.ps1", "uninstall.ps1"];

function baseEnv(home, extra = {}) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: home.slice(0, 2),
    HOMEPATH: home.slice(2),
    TEMP: join(home, "AppData", "Local", "Temp"),
    TMP: join(home, "AppData", "Local", "Temp"),
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    ...extra,
  };
  delete env.LOOMR_SKIP_MODFEED;
  delete env.LOOMR_MOD_SRC;
  delete env.LOOMR_BIN_DIR;
  delete env.FLOCKBOOK_RELEASE_URL;
  delete env.HERDR_APP_HOME;
  if ("PATH" in extra || "Path" in extra) {
    for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
  }
  for (const [k, v] of Object.entries(extra)) env[k] = v;
  return env;
}

function runPS(script, args, { home, envExtra = {}, env = null, cwd = REPO } = {}) {
  const r = Bun.spawnSync([PS51, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args], {
    cwd,
    env: env ?? baseEnv(home, envExtra),
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const out = r.stdout.toString();
  const err = r.stderr.toString();
  return { code: r.exitCode, out, err, all: out + err };
}

function makeSandbox({ modfeedStub = true, flockbook = true, seed = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "loomr-win-install-"));
  const src = join(root, "src");
  const home = join(root, "home");
  const herdr = join(home, ".config", "herdr-app");
  const binDir = join(home, ".local", "bin");
  mkdirSync(src, { recursive: true });
  for (const item of COPY_ITEMS) cpSync(join(REPO, item), join(src, item), { recursive: true });
  if (!modfeedStub) {
    rmSync(join(src, "cli", "modfeed.js"), { force: true });
    rmSync(join(src, "cli", "modfeed"), { recursive: true, force: true });
  } else if (!existsSync(join(src, "cli", "modfeed.js"))) {
    write(join(src, "cli", "modfeed.js"), STUB_MODFEED);
  }
  mkdirSync(join(home, "AppData", "Local", "Temp"), { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".agents", "skills"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const s = { root, src, herdr, home, binDir, bun: BUN_EXE };
  if (seed) seedUser(s, { flockbook });
  return s;
}

function seedUser(s, { flockbook = true } = {}) {
  const userSettings = {
    env: { A: "1" },
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "user-pre" }] }],
      Stop: [{ hooks: [{ type: "command", command: "user-stop" }] }],
    },
  };
  write(join(s.home, ".claude", "settings.json"), j2(userSettings));
  write(join(s.home, ".claude", "skills", "mine", "SKILL.md"), "mine\n");
  if (flockbook) {
    write(join(s.herdr, "mods", "flockbook", "main.js"), "export default { name: 'flockbook' };\n");
    write(join(s.herdr, "mods", "flockbook", "mod.json"), j2({ name: "flockbook", title: "Flockbook" }));
  }
  write(join(s.herdr, "mods", "my-mod", "main.js"), "export default {};\n");
  write(join(s.herdr, "layouts", "my-layout.json"), j2({ mine: "layout" }));
  write(join(s.herdr, "themes", "mine.json"), j2({ mine: "theme" }));
  write(join(s.herdr, "keys.json"), j2({ global: { "cmd-k": "menu" }, "layout:flockbook": { "cmd-b": "flockbook.sidebar", x: 1 } }));
  write(join(s.herdr, "shared.json"), JSON.stringify({ layout: "flockbook", "flockbook.agent": null }));
  write(join(s.herdr, "data", "my-mod", "state.json"), "{}\n");
  write(join(s.binDir, "other.exe"), "not ours\n");
  write(join(s.home, ".config", "loomr", "config.json"), j2({ lead: { agent: "claude" } }));
  return s;
}

function install(s, extraArgs = [], envExtra = {}) {
  return runPS(join(s.src, "install.ps1"), [
    "-HerdrAppHome", s.herdr,
    "-BinDir", s.binDir,
    "-NoPathEdit",
    "-BunBin", s.bun,
    ...extraArgs,
  ], { home: s.home, envExtra, cwd: s.src });
}

function uninstall(s, extraArgs = [], envExtra = {}) {
  return runPS(join(s.src, "uninstall.ps1"), [
    "-HerdrAppHome", s.herdr,
    "-BinDir", s.binDir,
    "-BunBin", s.bun,
    ...extraArgs,
  ], { home: s.home, envExtra, cwd: s.src });
}

// File tree snapshot for "dry run changes nothing": junctions are recorded by target and never walked.
function snapshotTree(root) {
  const out = {};
  const walk = (rel) => {
    const abs = rel ? join(root, rel) : root;
    // Windows PowerShell and Bun write their own runtime caches under LOCALAPPDATA\Microsoft and .bun; not ours.
    const low = rel.toLowerCase();
    if (low.includes("\\appdata\\local\\microsoft") || low === "home\\.bun" || low.startsWith("home\\.bun\\")) return;
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) { out[rel] = "L:" + readlinkSync(abs); return; }
    if (st.isDirectory()) {
      out[rel] = "D";
      for (const n of readdirSync(abs).sort()) walk(rel ? join(rel, n) : n);
    } else {
      out[rel] = `F:${st.size}:${st.size < 2_000_000 ? sha(abs) : ""}`;
    }
  };
  for (const n of readdirSync(root).sort()) walk(n);
  return out;
}

// Files under a directory, content hashed, not following junctions (used to prove targets survive uninstall).
function contentMap(root) {
  const out = {};
  const walk = (rel) => {
    const abs = rel ? join(root, rel) : root;
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) { out[rel] = "L:" + readlinkSync(abs); return; }
    if (st.isDirectory()) { out[rel] = "D"; for (const n of readdirSync(abs).sort()) walk(rel ? join(rel, n) : n); }
    else out[rel] = sha(abs);
  };
  for (const n of readdirSync(root).sort()) walk(n);
  return out;
}

function psLinkTypes(paths) {
  const list = paths.map((p) => "'" + p.replace(/'/g, "''") + "'").join(",");
  const script = `@(${list}) | ForEach-Object { $i = Get-Item -LiteralPath $_ -Force -ErrorAction Stop; [string]$i.LinkType }`;
  const r = Bun.spawnSync([PS51, "-NoProfile", "-Command", script], { env: process.env, stdout: "pipe", stderr: "pipe" });
  return r.stdout.toString().split(/\r?\n/).filter(Boolean);
}

const isLoomrHook = (command) => /\bloomr(\.exe)?\s+guard(\s+(stop|brief|--agent\s+\w+))?$/.test(command);
const allHooks = (settings) => Object.values(settings.hooks ?? {}).flat().flatMap((entry) => entry.hooks ?? []);

// ------------------------------------------------------------------------------------------------------------------

let s, baselineBytes, targetsBeforeMods, targetsBeforeSkills;
let install1, install2, keysAfterInstall1, markerAfterInstall1, settingsAfterInstall1, manifestAfterInstall1;
let afterInstallSnapshot, dryRun;

const USER_FILES = (x) => ({
  flockbookMain: join(x.herdr, "mods", "flockbook", "main.js"),
  flockbookMod: join(x.herdr, "mods", "flockbook", "mod.json"),
  myMod: join(x.herdr, "mods", "my-mod", "main.js"),
  userLayout: join(x.herdr, "layouts", "my-layout.json"),
  userTheme: join(x.herdr, "themes", "mine.json"),
  userKeys: join(x.herdr, "keys.json"),
  userShared: join(x.herdr, "shared.json"),
  userSettings: join(x.home, ".claude", "settings.json"),
  userConfig: join(x.home, ".config", "loomr", "config.json"),
  userData: join(x.herdr, "data", "my-mod", "state.json"),
  userBin: join(x.binDir, "other.exe"),
  userSkill: join(x.home, ".claude", "skills", "mine", "SKILL.md"),
});

afterAll(() => {
  if (ON_WIN && s && existsSync(s.root)) rmSync(s.root, { recursive: true, force: true });
});

beforeAll(() => {
  if (!ON_WIN) return;
  s = makeSandbox();
  baselineBytes = Object.fromEntries(Object.entries(USER_FILES(s)).map(([k, p]) => [k, readFileSync(p)]));
  install1 = install(s);
  keysAfterInstall1 = readFileSync(join(s.herdr, "keys.json"), "utf8");
  markerAfterInstall1 = readFileSync(join(s.herdr, "flockbook", "bin", ".loomr-installed"), "utf8");
  settingsAfterInstall1 = readFileSync(join(s.home, ".claude", "settings.json"), "utf8");
  manifestAfterInstall1 = readFileSync(join(s.herdr, ".loomr-manifest.json"), "utf8");
  targetsBeforeMods = Object.fromEntries(["loomr", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs"].map((m) => [m, contentMap(join(s.src, "mods", m))]));
  targetsBeforeSkills = Object.fromEntries(["lead", "loomr"].map((m) => [m, contentMap(join(s.src, "skills", m))]));
  // Re-run is idempotent.
  install2 = install(s);
}, 180_000);

wtest("fresh install builds bin\\loomr.exe, aliases, flanked helper, junctions, layouts, paths.json, manifest, guard hooks and skills", () => {
  expect(install1.code).toBe(0);
  expect(install1.all).toContain("built  " + join(s.src, "bin", "loomr.exe"));
  expect(install1.all).toContain("added  " + join(s.herdr, "flockbook", "bin", "flockbook-modfeed.exe"));

  // bin\loomr.exe + aliases in bin\ and BinDir
  for (const dir of [join(s.src, "bin"), s.binDir]) {
    for (const name of ["loomr.exe", "loom.exe", "feed.exe"]) {
      const p = join(dir, name);
      expect([p, existsSync(p)]).toEqual([p, true]);
      expect([p, statSync(p).size]).toEqual([p, statSync(join(s.src, "bin", "loomr.exe")).size]);
    }
  }
  const binManifest = readJson(join(s.binDir, ".loomr-bin-manifest.json"));
  expect(Object.keys(binManifest.files).sort()).toEqual(["feed.exe", "loom.exe", "loomr.exe"]);
  expect(norm(binManifest.target)).toBe(norm(join(s.src, "bin", "loomr.exe")));
  expect(binManifest.files["loomr.exe"]).toBe(sha(join(s.src, "bin", "loomr.exe")));

  // flockbook-modfeed.exe + marker
  const helper = join(s.herdr, "flockbook", "bin", "flockbook-modfeed.exe");
  const mark = join(s.herdr, "flockbook", "bin", ".loomr-installed");
  expect(existsSync(helper)).toBe(true);
  expect(markerAfterInstall1).toContain(sha(helper) + "  ");
  expect(markerAfterInstall1.trim().endsWith(".exe")).toBe(true);
  expect(existsSync(mark)).toBe(true);

  // mods: junctions to the temp checkout, kit copied next to spec01-*
  const mods = ["loomr", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs"];
  for (const m of mods) {
    const p = join(s.herdr, "mods", m);
    expect([m, isJunction(p)]).toEqual([m, true]);
    expect([m, norm(readlink(p))]).toEqual([m, norm(join(s.src, "mods", m))]);
  }
  const types = psLinkTypes(mods.map((m) => join(s.herdr, "mods", m)));
  expect(types).toEqual(["Junction", "Junction", "Junction", "Junction", "Junction"]);
  for (const kitFile of ["skins.js", "tokens.js"]) {
    expect(readFileSync(join(s.src, "mods", "spec01-panel", "kit", kitFile))).toEqual(readFileSync(join(s.src, "mods", "spec01-kit", kitFile)));
    expect(existsSync(join(s.herdr, "mods", "spec01-panel", "kit", kitFile))).toBe(true);
  }

  // layouts and themes are copied; loomr-flockbook.json stays out because the mock Flockbook was not patched
  for (const kind of ["layouts", "themes"]) {
    for (const f of readdirSync(join(s.src, kind)).filter((n) => n.endsWith(".json"))) {
      if (f === "loomr-flockbook.json") continue;
      const dst = join(s.herdr, kind, f);
      expect([dst, existsSync(dst)]).toEqual([dst, true]);
      const expected = (kind === "layouts" && f === "loomr.json")
        ? Buffer.from(readFileSync(join(s.src, kind, f), "utf8").replace(/"theme"\s*:\s*\{\s*"light"\s*:\s*"flockbook-light"\s*,\s*"dark"\s*:\s*"flockbook"\s*\}/, '"theme": { "light": "paper", "dark": "graphite" }'))
        : readFileSync(join(s.src, kind, f));
      expect([dst, readFileSync(dst)]).toEqual([dst, expected]);
    }
  }
  expect(existsSync(join(s.herdr, "layouts", "loomr-flockbook.json"))).toBe(false);
  expect(existsSync(join(s.herdr, "layouts", "loomr.json"))).toBe(true);
  expect(existsSync(join(s.herdr, "layouts", "my-layout.json"))).toBe(true);
  expect(existsSync(join(s.herdr, "themes", "mine.json"))).toBe(true);

  // paths.json and .loomr-manifest.json
  const paths = readJson(join(s.herdr, "loomr", "paths.json"));
  expect(Object.keys(paths)).toEqual(["loomr", "state"]);
  expect(norm(paths.loomr)).toBe(norm(join(s.binDir, "loomr.exe")));
  expect(norm(paths.state)).toBe(norm(join(s.src, ".state")));
  const manifest = readJson(join(s.herdr, ".loomr-manifest.json"));
  expect(norm(manifest.src)).toBe(norm(s.src));
  expect([...manifest.mods].sort()).toEqual([...mods].sort());
  expect(manifest.files["layouts/loomr.json"]).toBe(sha(join(s.herdr, "layouts", "loomr.json")));
  expect(manifest.files["themes/glass.json"]).toBe(sha(join(s.herdr, "themes", "glass.json")));
  expect(norm(manifest.pathsJson)).toBe(norm(join(s.herdr, "loomr", "paths.json")));
  expect(existsSync(join(s.herdr, ".loomr-manifest.json"))).toBe(true);

  // guard hooks in isolated ~/.claude/settings.json, user hooks kept
  const settings = JSON.parse(settingsAfterInstall1);
  const hooks = allHooks(settings);
  const ours = hooks.filter((h) => isLoomrHook(h.command ?? ""));
  expect(ours.length).toBe(3);
  expect(settings.hooks).toBeDefined();
  expect(JSON.stringify(settings.hooks)).toContain("user-pre");
  expect(JSON.stringify(settings.hooks)).toContain("user-stop");

  // skills: junctions in both existing skill roots; user skill untouched
  for (const root of [join(s.home, ".claude", "skills"), join(s.home, ".agents", "skills")]) {
    for (const name of ["lead", "loomr"]) {
      const p = join(root, name);
      expect([p, isJunction(p)]).toEqual([p, true]);
      expect([p, norm(readlink(p))]).toEqual([p, norm(join(s.src, "skills", name))]);
    }
  }
  expect(existsSync(join(s.home, ".claude", "skills", "mine", "SKILL.md"))).toBe(true);
  expect(existsSync(join(s.home, ".agents", "skills", "mine"))).toBe(false);
  expect(psLinkTypes([join(s.home, ".claude", "skills", "loomr"), join(s.home, ".agents", "skills", "lead")])).toEqual(["Junction", "Junction"]);
}, 120_000);

wtest("re-running install.ps1 is idempotent (exit 0) and leaves the same files", () => {
  expect(install2.code).toBe(0);
  expect(install2.all).toMatch(/ok\s+.*flockbook-modfeed\.exe/);
  expect(readFileSync(join(s.herdr, "keys.json"), "utf8")).toBe(keysAfterInstall1);
  // Compiled binaries are not byte-reproducible, so builtBins hashes track the fresh build in each manifest.
  const m1 = JSON.parse(manifestAfterInstall1);
  const m2 = readJson(join(s.herdr, ".loomr-manifest.json"));
  expect(m2.builtBins).toEqual({
    "loomr.exe": sha(join(s.src, "bin", "loomr.exe")),
    "loom.exe": sha(join(s.src, "bin", "loom.exe")),
    "feed.exe": sha(join(s.src, "bin", "feed.exe")),
  });
  expect(m2.pathsJsonSha256).toBe(sha(join(s.herdr, "loomr", "paths.json")));
  const withoutBuiltBins = ({ builtBins, ...rest }) => rest;
  expect(withoutBuiltBins(m2)).toEqual(withoutBuiltBins(m1));
  expect(readFileSync(join(s.home, ".claude", "settings.json"), "utf8")).toBe(settingsAfterInstall1);
  expect(readFileSync(join(s.herdr, "flockbook", "bin", ".loomr-installed"), "utf8")).toBe(markerAfterInstall1);
  // junctions still point at the checkout; targets untouched
  expect(norm(readlink(join(s.herdr, "mods", "loomr")))).toBe(norm(join(s.src, "mods", "loomr")));
  expect(norm(readlink(join(s.home, ".claude", "skills", "loomr")))).toBe(norm(join(s.src, "skills", "loomr")));
}, 120_000);

wtest("uninstall.ps1 -DryRun changes nothing", () => {
  // State to be kept without -PurgeState, and to purge with it.
  write(join(s.src, ".state", "feed-v2.jsonl"), "{\"thread\":\"t1\"}\n");
  write(join(s.herdr, "data", "loomr", "state.json"), "{}\n");
  write(join(s.herdr, "data", "spec01-panel", "state.json"), "{}\n");
  afterInstallSnapshot = snapshotTree(s.root);
  dryRun = uninstall(s, ["-DryRun"]);
  expect(dryRun.code).toBe(0);
  expect(dryRun.out).toContain("dry run: nothing is changed");
  expect(dryRun.out).toContain("dry run done: nothing was changed");
  expect(dryRun.out).toContain("would  unlink " + join(s.herdr, "mods", "loomr"));
  expect(dryRun.out).toContain("would  remove " + join(s.herdr, "layouts", "loomr.json"));
  expect(dryRun.out).toContain("keep   " + join(s.herdr, "themes", "mine.json"));
  expect(snapshotTree(s.root)).toEqual(afterInstallSnapshot);
}, 120_000);

wtest("uninstall.ps1 removes junctions without touching the checkout or the user's files, and keeps .state without -PurgeState", () => {
  const r = uninstall(s);
  expect(r.code).toBe(0);
  expect(r.all).toContain("loomr uninstalled");

  // Loomr junctions are gone, and their targets in the checkout are 100% intact (Opus B3).
  for (const m of ["loomr", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs"]) {
    expect([m, existsSync(join(s.herdr, "mods", m))]).toEqual([m, false]);
    expect([m, contentMap(join(s.src, "mods", m))]).toEqual([m, targetsBeforeMods[m]]);
  }
  for (const root of [join(s.home, ".claude", "skills"), join(s.home, ".agents", "skills")]) {
    for (const name of ["lead", "loomr"]) {
      expect([root, name, existsSync(join(root, name))]).toEqual([root, name, false]);
      expect([name, contentMap(join(s.src, "skills", name))]).toEqual([name, targetsBeforeSkills[name]]);
    }
  }
  expect(existsSync(join(s.src, "mods", "loomr", "main.js"))).toBe(true);
  expect(existsSync(join(s.src, "skills", "loomr", "SKILL.md"))).toBe(true);

  // Alias binaries and helper/mark/paths/manifest are gone.
  for (const name of ["loomr.exe", "loom.exe", "feed.exe"]) expect(existsSync(join(s.binDir, name))).toBe(false);
  expect(existsSync(join(s.binDir, ".loomr-bin-manifest.json"))).toBe(false);
  expect(existsSync(join(s.herdr, "flockbook", "bin", "flockbook-modfeed.exe"))).toBe(false);
  expect(existsSync(join(s.herdr, "flockbook", "bin", ".loomr-installed"))).toBe(false);
  expect(existsSync(join(s.herdr, "loomr", "paths.json"))).toBe(false);
  expect(existsSync(join(s.herdr, ".loomr-manifest.json"))).toBe(false);

  // Copied layouts/themes removed, user's own layouts/themes/mods/data/keys/settings/config stay.
  for (const f of ["glass.json", "linear-light.json", "loomr.json", "spec01.json"]) expect(existsSync(join(s.herdr, "layouts", f))).toBe(false);
  for (const f of ["glass.json", "linear-dark.json", "linear-light.json", "spec01.json"]) expect(existsSync(join(s.herdr, "themes", f))).toBe(false);
  expect(r.all).toContain("keep   " + join(s.herdr, "themes", "mine.json"));
  for (const [k, p] of Object.entries(USER_FILES(s))) {
    expect([k, existsSync(p)]).toEqual([k, true]);
    if (["flockbookMain", "flockbookMod", "myMod", "userLayout", "userTheme", "userConfig", "userData", "userBin", "userSkill"].includes(k)) {
      expect([k, readFileSync(p).equals(baselineBytes[k])]).toEqual([k, true]);
    }
  }
  // keys.json / settings.json: loomr entries gone, everything else exactly as before.
  expect(readFileSync(join(s.herdr, "keys.json")).equals(baselineBytes.userKeys)).toBe(true);
  expect(readFileSync(join(s.home, ".claude", "settings.json")).equals(baselineBytes.userSettings)).toBe(true);
  expect(readFileSync(join(s.herdr, "shared.json")).equals(baselineBytes.userShared)).toBe(true);
  const settings = readJson(join(s.home, ".claude", "settings.json"));
  expect(allHooks(settings).filter((h) => isLoomrHook(h.command ?? ""))).toEqual([]);

  // Without -PurgeState the ledger and mod data stay and are mentioned as kept.
  expect(existsSync(join(s.src, ".state", "feed-v2.jsonl"))).toBe(true);
  expect(r.all).toContain("keep   " + join(s.src, ".state"));
  expect(existsSync(join(s.herdr, "data", "loomr", "state.json"))).toBe(true);
  expect(existsSync(join(s.herdr, "data", "spec01-panel", "state.json"))).toBe(true);
  expect(readFileSync(join(s.herdr, "data", "my-mod", "state.json")).equals(baselineBytes.userData)).toBe(true);
}, 120_000);

wtest("uninstall.ps1 -PurgeState removes .state, manifest-recorded bin binaries and Loomr's Herdr data only", () => {
  const c = makeSandbox();
  const userData = readFileSync(join(c.herdr, "data", "my-mod", "state.json"));
  const flockbookMain = readFileSync(join(c.herdr, "mods", "flockbook", "main.js"));
  const userTheme = readFileSync(join(c.herdr, "themes", "mine.json"));
  const ins = install(c, ["-SkipModfeed"]);
  expect(ins.code).toBe(0);
  write(join(c.src, ".state", "feed-v2.jsonl"), "{\"thread\":\"t1\"}\n");
  write(join(c.herdr, "data", "loomr", "state.json"), "{}\n");
  write(join(c.herdr, "data", "spec01-panel", "state.json"), "{}\n");
  const r = uninstall(c, ["-PurgeState"]);
  expect(r.code).toBe(0);
  expect(existsSync(join(c.src, ".state"))).toBe(false);
  expect(existsSync(join(c.src, "bin"))).toBe(false);
  expect(existsSync(join(c.herdr, "data", "loomr"))).toBe(false);
  expect(existsSync(join(c.herdr, "data", "spec01-panel"))).toBe(false);
  expect(readFileSync(join(c.herdr, "data", "my-mod", "state.json")).equals(userData)).toBe(true);
  expect(readFileSync(join(c.herdr, "mods", "flockbook", "main.js")).equals(flockbookMain)).toBe(true);
  expect(readFileSync(join(c.herdr, "themes", "mine.json")).equals(userTheme)).toBe(true);
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);

wtest("uninstall.ps1 keeps flockbook-modfeed.exe when Flockbook's install.json exists, and keeps a helper without the Loomr mark", () => {
  const hb = join(s.herdr, "flockbook", "bin");
  const helper = join(hb, "flockbook-modfeed.exe");
  const mark = join(hb, ".loomr-installed");
  write(helper, "Flockbook helper binary\n");
  write(mark, "abc  flockbook-modfeed-x86_64-pc-windows-msvc.exe\n");
  write(join(s.herdr, "flockbook", "install.json"), j2({ version: "1" }));
  const r = uninstall(s);
  expect(r.code).toBe(0);
  expect(existsSync(helper)).toBe(true);
  expect(readFileSync(helper, "utf8")).toBe("Flockbook helper binary\n");
  expect(existsSync(mark)).toBe(false);
  expect(existsSync(join(s.herdr, "flockbook", "install.json"))).toBe(true);
  expect(r.all).toContain("keep   " + helper + " (Flockbook is installed and uses it)");
  // No mark, no install.json: the helper is still kept and reported.
  rmSync(join(s.herdr, "flockbook", "install.json"));
  const r2 = uninstall(s);
  expect(r2.code).toBe(0);
  expect(existsSync(helper)).toBe(true);
  expect(r2.all).toContain("keep   " + helper + " (no .loomr-installed mark: not installed by loomr)");
}, 120_000);

wtest("install.ps1 refuses to overwrite a non-Loomr file in BinDir or layouts, and refuses a non-junction mods\\loomr", () => {
  {
    const c = makeSandbox({ flockbook: false });
    const userBin = join(c.binDir, "loomr.exe");
    write(userBin, "USER BINARY\n");
    const r = install(c, ["-SkipModfeed"]);
    expect(r.code).not.toBe(0);
    expect(r.all).toContain("refuse: " + userBin);
    expect(readFileSync(userBin, "utf8")).toBe("USER BINARY\n");
    expect(existsSync(join(c.binDir, "loom.exe"))).toBe(false);
    expect(existsSync(join(c.binDir, "feed.exe"))).toBe(false);
    expect(existsSync(join(c.binDir, ".loomr-bin-manifest.json"))).toBe(false);
    rmSync(c.root, { recursive: true, force: true });
  }
  {
    const c = makeSandbox({ flockbook: false });
    const userLayout = join(c.herdr, "layouts", "loomr.json");
    write(userLayout, "USER LAYOUT\n");
    const r = install(c, ["-SkipModfeed"]);
    expect(r.code).not.toBe(0);
    expect(r.all).toContain("exists and is not recorded in " + join(c.herdr, ".loomr-manifest.json"));
    expect(readFileSync(userLayout, "utf8")).toBe("USER LAYOUT\n");
    // Pre-flight refusal leaves zero partial side effects (no BinDir aliases, no paths.json, no mods, no layouts, no manifest).
    expect(existsSync(join(c.binDir, "loomr.exe"))).toBe(false);
    expect(existsSync(join(c.herdr, "loomr", "paths.json"))).toBe(false);
    expect(existsSync(join(c.herdr, "mods", "loomr"))).toBe(false);
    expect(existsSync(join(c.herdr, "layouts", "glass.json"))).toBe(false);
    expect(existsSync(join(c.herdr, ".loomr-manifest.json"))).toBe(false);
    rmSync(c.root, { recursive: true, force: true });
  }
  {
    const c = makeSandbox({ flockbook: false });
    const userMod = join(c.herdr, "mods", "loomr");
    write(join(userMod, "keep.txt"), "user mod\n");
    const r = install(c, ["-SkipModfeed"]);
    expect(r.code).not.toBe(0);
    expect(r.all).toContain("exists and is not a junction");
    expect(readFileSync(join(userMod, "keep.txt"), "utf8")).toBe("user mod\n");
    rmSync(c.root, { recursive: true, force: true });
  }
}, 120_000);

wtest("install.ps1 refuses when bun is missing, with the exact message, and installs nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "loomr-win-nobun-"));
  const src = join(root, "src"), home = join(root, "home"), herdr = join(home, ".config", "herdr-app");
  mkdirSync(src, { recursive: true });
  mkdirSync(home, { recursive: true });
  cpSync(join(REPO, "install.ps1"), join(src, "install.ps1"));
  const env = baseEnv(home, {
    PATH: [join(process.env.SystemRoot || "C:\\Windows", "System32"), process.env.SystemRoot || "C:\\Windows", join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")].join(";"),
  });
  const r = runPS(join(src, "install.ps1"), ["-HerdrAppHome", herdr, "-NoPathEdit"], { home, env });
  expect(r.code).toBe(1);
  expect(r.err).toContain("refuse: bun is required to build bin/loomr.exe (install from https://bun.sh)");
  expect(existsSync(herdr)).toBe(false);
  expect(existsSync(join(src, "bin"))).toBe(false);
  rmSync(root, { recursive: true, force: true });
}, 120_000);

wtest("install.ps1 refuses early when flockbook-modfeed has no source, and -SkipModfeed / LOOMR_SKIP_MODFEED=1 skip it cleanly", () => {
  // No cli/modfeed.js, no FLOCKBOOK_RELEASE_URL, no skip: refuse and leave nothing installed.
  {
    const c = makeSandbox({ modfeedStub: false, flockbook: false });
    const r = install(c);
    expect(r.code).toBe(1);
    expect(r.err).toContain("refuse: cannot install flockbook-modfeed");
    expect(r.err).toContain("Nothing was installed.");
    expect(existsSync(join(c.herdr, "flockbook"))).toBe(false);
    expect(existsSync(join(c.herdr, "mods", "loomr"))).toBe(false);
    expect(existsSync(join(c.herdr, "mods", "spec01-panel"))).toBe(false);
    expect(existsSync(join(c.herdr, "layouts", "loomr.json"))).toBe(false);
    expect(existsSync(join(c.herdr, ".loomr-manifest.json"))).toBe(false);
    expect(existsSync(join(c.src, "bin"))).toBe(false);
    rmSync(c.root, { recursive: true, force: true });
  }
  {
    const c = makeSandbox();
    const r1 = install(c, ["-SkipModfeed"]);
    expect(r1.code).toBe(0);
    expect(r1.all).toContain("skip   flockbook-modfeed: -SkipModfeed");
    expect(existsSync(join(c.herdr, "flockbook"))).toBe(false);
    // Everything else still installed.
    for (const name of ["loomr.exe", "loom.exe", "feed.exe"]) expect(existsSync(join(c.binDir, name))).toBe(true);
    expect(isJunction(join(c.herdr, "mods", "loomr"))).toBe(true);
    expect(existsSync(join(c.herdr, "layouts", "loomr.json"))).toBe(true);
    expect(existsSync(join(c.herdr, "loomr", "paths.json"))).toBe(true);
    // Same state, now driven by the environment variable.
    const r2 = install(c, [], { LOOMR_SKIP_MODFEED: "1" });
    expect(r2.code).toBe(0);
    expect(r2.all).toContain("skip   flockbook-modfeed: LOOMR_SKIP_MODFEED=1");
    rmSync(c.root, { recursive: true, force: true });
  }
}, 120_000);

wtest("flockbook-modfeed from FLOCKBOOK_RELEASE_URL: SHA256 verified, then kept without network on re-run; a bad checksum refuses", () => {
  const c = makeSandbox({ flockbook: false });
  const release = join(c.root, "release");
  const asset = "flockbook-modfeed-x86_64-pc-windows-msvc.exe";
  const payload = "fake flockbook-modfeed windows binary\n";
  write(join(release, asset), payload);
  const digest = createHash("sha256").update(payload).digest("hex");
  write(join(release, "SHA256SUMS"), `${digest}  ${asset}\n`);
  const url = pathToFileURL(release).href;
  const r = install(c, [], { FLOCKBOOK_RELEASE_URL: url });
  expect(r.code).toBe(0);
  const helper = join(c.herdr, "flockbook", "bin", "flockbook-modfeed.exe");
  expect(readFileSync(helper, "utf8")).toBe(payload);
  const mark = readFileSync(join(c.herdr, "flockbook", "bin", ".loomr-installed"), "utf8");
  expect(mark).toBe(`${digest}  ${asset}\n`);
  // Re-run with the release unreachable keeps the existing helper and still succeeds.
  rmSync(release, { recursive: true, force: true });
  const again = install(c, [], { FLOCKBOOK_RELEASE_URL: url });
  expect(again.code).toBe(0);
  expect(readFileSync(helper, "utf8")).toBe(payload);
  expect(again.all).toMatch(/ok\s+.*flockbook-modfeed\.exe/);
  rmSync(c.root, { recursive: true, force: true });

  // Wrong checksum: refuse loudly before touching the destination.
  const bad = makeSandbox({ flockbook: false });
  const badRelease = join(bad.root, "release");
  write(join(badRelease, asset), payload);
  write(join(badRelease, "SHA256SUMS"), `${"0".repeat(64)}  ${asset}\n`);
  const badRun = install(bad, [], { FLOCKBOOK_RELEASE_URL: pathToFileURL(badRelease).href });
  expect(badRun.code).toBe(1);
  expect(badRun.err).toContain("checksum mismatch");
  expect(badRun.err).toContain("Nothing was installed.");
  expect(existsSync(join(bad.herdr, "flockbook"))).toBe(false);
  expect(existsSync(join(bad.herdr, "mods", "loomr"))).toBe(false);
  expect(existsSync(join(bad.src, "bin"))).toBe(false);
  rmSync(bad.root, { recursive: true, force: true });
}, 120_000);

wtest("install.ps1 reports a broken user settings.json with exit 1 after finishing the rest of the install", () => {
  const c = makeSandbox({ flockbook: false });
  write(join(c.home, ".claude", "settings.json"), "{ not json\n");
  const r = install(c, ["-SkipModfeed"]);
  expect(r.code).toBe(1);
  expect(r.all).toContain("not valid JSON");
  expect(readFileSync(join(c.home, ".claude", "settings.json"), "utf8")).toBe("{ not json\n");
  // Everything after guard install (skills) and before it (mods, layouts, paths.json) still got installed.
  expect(isJunction(join(c.herdr, "mods", "loomr"))).toBe(true);
  expect(existsSync(join(c.herdr, "layouts", "loomr.json"))).toBe(true);
  expect(existsSync(join(c.herdr, "loomr", "paths.json"))).toBe(true);
  expect(isJunction(join(c.home, ".claude", "skills", "loomr"))).toBe(true);
  rmSync(c.root, { recursive: true, force: true });
}, 120_000);

wtest("install.ps1 refuses to overwrite a pre-existing unowned paths.json; uninstall.ps1 keeps it", () => {
  const c = makeSandbox({ flockbook: false });
  const pathsFile = join(c.herdr, "loomr", "paths.json");
  const original = '{"user-owned":true}\n';
  write(pathsFile, original);
  const r = install(c, ["-SkipModfeed"]);
  expect(r.code).not.toBe(0);
  expect(r.all).toContain("refuse: " + pathsFile);
  expect(r.all).toContain("exists and is not recorded in " + join(c.herdr, ".loomr-manifest.json"));
  expect(readFileSync(pathsFile, "utf8")).toBe(original);
  const u = uninstall(c);
  expect(u.code).toBe(0);
  expect(readFileSync(pathsFile, "utf8")).toBe(original);
  expect(u.all).toContain("keep   " + pathsFile);
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);

wtest("paths.json modified after install is kept by uninstall.ps1 and refused on re-install", () => {
  const c = makeSandbox({ flockbook: false });
  const ins = install(c, ["-SkipModfeed"]);
  expect(ins.code).toBe(0);
  const pathsFile = join(c.herdr, "loomr", "paths.json");
  expect(typeof readJson(pathsFile).loomr).toBe("string");
  const manifest = readJson(join(c.herdr, ".loomr-manifest.json"));
  expect(norm(manifest.pathsJson)).toBe(norm(pathsFile));
  expect(manifest.pathsJsonSha256).toBe(sha(pathsFile));
  const edited = JSON.stringify({ "user-edited": true }) + "\n";
  writeFileSync(pathsFile, edited);
  const again = install(c, ["-SkipModfeed"]);
  expect(again.code).not.toBe(0);
  expect(again.all).toContain("refuse: " + pathsFile);
  expect(again.all).toContain("modified since install.ps1 wrote it");
  expect(readFileSync(pathsFile, "utf8")).toBe(edited);
  const u = uninstall(c);
  expect(u.code).toBe(0);
  expect(readFileSync(pathsFile, "utf8")).toBe(edited);
  expect(u.all).toContain("keep   " + pathsFile);
  expect(u.all).toContain("modified since install");
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);

wtest("clean install records paths.json ownership and SHA-256; uninstall removes the unmodified file", () => {
  const c = makeSandbox({ flockbook: false });
  const ins = install(c, ["-SkipModfeed"]);
  expect(ins.code).toBe(0);
  const pathsFile = join(c.herdr, "loomr", "paths.json");
  const manifest = readJson(join(c.herdr, ".loomr-manifest.json"));
  expect(norm(manifest.pathsJson)).toBe(norm(pathsFile));
  expect(manifest.pathsJsonSha256).toBe(sha(pathsFile));
  const u = uninstall(c);
  expect(u.code).toBe(0);
  expect(existsSync(pathsFile)).toBe(false);
  expect(u.all).toContain("remove " + pathsFile);
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);

wtest("-PurgeState keeps an unrelated bin\\loomr-backup.exe and reports keep while removing Loomr's own bin\\loomr.exe", () => {
  const c = makeSandbox({ flockbook: false });
  const ins = install(c, ["-SkipModfeed"]);
  expect(ins.code).toBe(0);
  const srcBin = join(c.src, "bin");
  const backup = join(srcBin, "loomr-backup.exe");
  write(backup, "USER BACKUP BINARY\n");
  const r = uninstall(c, ["-PurgeState"]);
  expect(r.code).toBe(0);
  expect(existsSync(join(srcBin, "loomr.exe"))).toBe(false);
  expect(existsSync(join(srcBin, "loom.exe"))).toBe(false);
  expect(existsSync(join(srcBin, "feed.exe"))).toBe(false);
  expect(existsSync(join(srcBin, "loomr-backup.exe"))).toBe(true);
  expect(readFileSync(backup, "utf8")).toBe("USER BACKUP BINARY\n");
  expect(r.all).toContain("keep   " + backup);
  expect(existsSync(srcBin)).toBe(true);
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);

wtest("legacy manifest migration: -PurgeState removes only exact sha-matched loomr.exe and keeps unverified paths.json", () => {
  const c = makeSandbox({ flockbook: false });
  const ins = install(c, ["-SkipModfeed"]);
  expect(ins.code).toBe(0);
  const manifestPath = join(c.herdr, ".loomr-manifest.json");
  const legacy = readJson(manifestPath);
  delete legacy.builtBins;
  delete legacy.pathsJsonSha256;
  write(manifestPath, j2(legacy));
  const srcBin = join(c.src, "bin");
  const backup = join(srcBin, "loomr-backup.exe");
  write(backup, "KEEP BACKUP\n");
  const pathsFile = join(c.herdr, "loomr", "paths.json");
  const r = uninstall(c, ["-PurgeState"]);
  expect(r.code).toBe(0);
  // Older manifests have no builtBins: only the exact loomr.exe recorded by the bin manifest target/hash goes.
  expect(existsSync(join(srcBin, "loomr.exe"))).toBe(false);
  expect(existsSync(join(srcBin, "loom.exe"))).toBe(true);
  expect(existsSync(join(srcBin, "feed.exe"))).toBe(true);
  expect(existsSync(backup)).toBe(true);
  expect(readFileSync(backup, "utf8")).toBe("KEEP BACKUP\n");
  expect(r.all).toContain("keep   " + backup);
  // Legacy pathsJson is a path string with no sha256, so paths.json cannot be verified and is kept.
  expect(existsSync(pathsFile)).toBe(true);
  expect(r.all).toContain("keep   " + pathsFile);
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);

wtest("install.ps1 falls back loomr.json theme to Herdr built-ins without Flockbook themes and keeps flockbook themes when present", () => {
  // 1) Fresh install without Flockbook themes -> installed loomr.json uses paper/graphite and uninstalls cleanly
  const c1 = makeSandbox({ flockbook: false });
  const r1 = install(c1, ["-SkipModfeed"]);
  expect(r1.code).toBe(0);
  const lay1 = readJson(join(c1.herdr, "layouts", "loomr.json"));
  expect(lay1.theme).toEqual({ light: "paper", dark: "graphite" });
  const m1 = readJson(join(c1.herdr, ".loomr-manifest.json"));
  expect(m1.files["layouts/loomr.json"]).toBe(sha(join(c1.herdr, "layouts", "loomr.json")));
  expect(install(c1, ["-SkipModfeed"]).code).toBe(0);
  expect(uninstall(c1).code).toBe(0);
  expect(existsSync(join(c1.herdr, "layouts", "loomr.json"))).toBe(false);
  rmSync(c1.root, { recursive: true, force: true });

  // 2) Install with Flockbook themes present -> preserves flockbook-light / flockbook in installed loomr.json
  const c2 = makeSandbox({ flockbook: true });
  write(join(c2.herdr, "themes", "flockbook.json"), '{"name":"flockbook"}\n');
  write(join(c2.herdr, "themes", "flockbook-light.json"), '{"name":"flockbook-light"}\n');
  const r2 = install(c2, ["-SkipModfeed"]);
  expect(r2.code).toBe(0);
  const lay2 = readJson(join(c2.herdr, "layouts", "loomr.json"));
  expect(lay2.theme).toEqual({ light: "flockbook-light", dark: "flockbook" });
  rmSync(c2.root, { recursive: true, force: true });
}, 180_000);

wtest("pre-existing unowned non-core layouts/themes (glass.json) are kept across install & uninstall while core loomr.json conflicts still refuse", () => {
  // 1) Pre-existing unowned layouts/glass.json and themes/glass.json: kept untouched, omitted from manifest, install succeeds, uninstall preserves them.
  const c = makeSandbox({ flockbook: false });
  const userGlassLayout = join(c.herdr, "layouts", "glass.json");
  const userGlassTheme = join(c.herdr, "themes", "glass.json");
  const origLayout = '{"id":"user-glass-layout","custom":true}\n';
  const origTheme = '{"name":"user-glass-theme","custom":true}\n';
  write(userGlassLayout, origLayout);
  write(userGlassTheme, origTheme);

  const ins = install(c, ["-SkipModfeed"]);
  expect(ins.code).toBe(0);
  expect(ins.all).toContain("keep   " + userGlassLayout + " (existing file not owned by loomr)");
  expect(ins.all).toContain("keep   " + userGlassTheme + " (existing file not owned by loomr)");
  expect(readFileSync(userGlassLayout, "utf8")).toBe(origLayout);
  expect(readFileSync(userGlassTheme, "utf8")).toBe(origTheme);

  // Core loomr.json and other non-conflicting files were installed normally.
  const coreLayout = join(c.herdr, "layouts", "loomr.json");
  expect(existsSync(coreLayout)).toBe(true);
  expect(existsSync(join(c.herdr, "layouts", "spec01.json"))).toBe(true);
  expect(existsSync(join(c.herdr, "themes", "spec01.json"))).toBe(true);

  const manifest = readJson(join(c.herdr, ".loomr-manifest.json"));
  expect(manifest.files["layouts/glass.json"]).toBeUndefined();
  expect(manifest.files["themes/glass.json"]).toBeUndefined();
  expect(manifest.files["layouts/loomr.json"]).toBe(sha(coreLayout));
  expect(manifest.files["layouts/spec01.json"]).toBe(sha(join(c.herdr, "layouts", "spec01.json")));

  // Re-install remains idempotent and keeps both unowned glass.json files untouched.
  const ins2 = install(c, ["-SkipModfeed"]);
  expect(ins2.code).toBe(0);
  expect(readFileSync(userGlassLayout, "utf8")).toBe(origLayout);
  expect(readFileSync(userGlassTheme, "utf8")).toBe(origTheme);

  // Modified core layouts/loomr.json still refuses on re-install without overwriting user edits.
  const editedCore = readFileSync(coreLayout, "utf8") + "\n";
  write(coreLayout, editedCore);
  const insMod = install(c, ["-SkipModfeed"]);
  expect(insMod.code).not.toBe(0);
  expect(insMod.all).toContain("was modified since install.ps1 wrote it");
  expect(readFileSync(coreLayout, "utf8")).toBe(editedCore);

  // Restore core layout so uninstall removes owned files cleanly while preserving both user glass.json files.
  write(coreLayout, editedCore.slice(0, -1));
  const un = uninstall(c);
  expect(un.code).toBe(0);
  expect(existsSync(coreLayout)).toBe(false);
  expect(existsSync(join(c.herdr, "layouts", "spec01.json"))).toBe(false);
  expect(existsSync(userGlassLayout)).toBe(true);
  expect(existsSync(userGlassTheme)).toBe(true);
  expect(readFileSync(userGlassLayout, "utf8")).toBe(origLayout);
  expect(readFileSync(userGlassTheme, "utf8")).toBe(origTheme);
  rmSync(c.root, { recursive: true, force: true });
}, 180_000);