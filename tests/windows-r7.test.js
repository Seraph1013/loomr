import { test, expect, afterAll } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installLoomr, rollbackLoomr, stage, storeOf, uninstallLoomr } from "../cli/setup.js";
import { herdrHome, modfeedBin } from "../cli/orch-bridge.js";

const win = test.skipIf(process.platform !== "win32"), made = [], ROOT = join(import.meta.dir, "..");
afterAll(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {} });
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const temp = () => { const d = realpathSync.native(mkdtempSync(join(tmpdir(), "r7-"))); made.push(d); return d; };
const tree = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : null);
function build(dir, id) {
  const v = join(dir, "versions", id);
  put(join(v, "bin", "loomr.exe"), "exe " + id);
  for (const m of ["loomr", "spec01-panel"]) { put(join(v, "mods", m, "main.js"), "// " + id); put(join(v, "mods", m, "mod.json"), JSON.stringify({ name: m })); }
  put(join(v, "layouts", "loomr.json"), "{}"); put(join(v, "skills", "loomr", "SKILL.md"), "s"); put(join(v, "version.json"), JSON.stringify({ id, source: id }));
  return v;
}
function person() {
  const root = temp(), home = join(root, "home"), settings = join(home, ".claude", "settings.json");
  put(settings, '{ "model": "m" }\n'); put(join(home, ".pi", "agent", "models.json"), "{}");
  return { root, home, settings, herdr: join(home, ".config", "herdr-app"), bin: join(home, ".local", "bin"), env: { HOME: home, USERPROFILE: home }, waitMs: 0 };
}

win("a dry run of install, going back and removing writes nothing in the home folder, and cleans up after itself", async () => {
  const u = person(), was = tree(u.home), mine = () => readdirSync(tmpdir()).filter((n) => n.startsWith("loomr-dry-")), before = mine();
  const r = await installLoomr({ ...u, versionDir: build(join(u.root, "elsewhere"), "v1"), dry: true });
  expect([r.code, r.lines.some((l) => l.key === "would-put" && l.args[0] === u.settings)]).toEqual([0, true]);
  expect(tree(u.home)).toEqual(was);
  await installLoomr({ ...u, versionDir: build(storeOf(u.home), "v1") });
  await installLoomr({ ...u, versionDir: build(storeOf(u.home), "v2") });
  const now = tree(u.home);
  expect((await rollbackLoomr({ ...u, dry: true })).code).toBe(0);
  expect((await uninstallLoomr({ ...u, dry: true })).code).toBe(0);
  expect(tree(u.home)).toEqual(now);
  expect(mine()).toEqual(before);
});

win("a settings file that was read-only is read-only again after installing and removing", async () => {
  const u = person(), sealed = () => (statSync(u.settings).mode & 0o200) === 0;
  chmodSync(u.settings, 0o444);
  await installLoomr({ ...u, versionDir: build(storeOf(u.home), "v1") });
  expect([sealed(), readFileSync(u.settings, "utf8").includes("loomr.exe")]).toEqual([true, true]);
  await uninstallLoomr(u);
  expect([sealed(), readFileSync(u.settings, "utf8")]).toEqual([true, '{ "model": "m" }\n']);
  chmodSync(u.settings, 0o666);
});

win("the web finds Herdr's folder where it is: its own variable first, then where Loomr was installed", () => {
  const home = temp(), env = { HOME: home, USERPROFILE: home }, usual = home + "/.config/herdr-app", tail = "/flockbook/bin/flockbook-modfeed.exe";
  expect([herdrHome(env), modfeedBin(env)]).toEqual([usual, usual + tail]);
  put(join(home, ".local", "share", "loomr", "installed.json"), JSON.stringify({ herdr: "D:\\My Apps\\herdr" }));
  expect([herdrHome(env), modfeedBin(env)]).toEqual(["D:/My Apps/herdr", "D:/My Apps/herdr" + tail]);
  const moved = { ...env, HERDR_APP_HOME: "E:\\else" };
  expect([herdrHome(moved), modfeedBin(moved)]).toEqual(["E:/else", "E:/else" + tail]);
  expect([herdrHome({ ...moved, HERDR_HOME: "/x" }), modfeedBin({ ...moved, FLOCKBOOK_MODFEED: "/m" })]).toEqual(["/x", "/m"]);
  put(join(home, ".local", "share", "loomr", "installed.json"), "{ bad");
  expect(herdrHome(env)).toBe(usual);
});

win("the mods learn this computer's language when they are installed, so the first window is not English", () => {
  const to = join(temp(), "v"), place = () => readFileSync(join(to, "mods", "spec01-panel", "core", "place.js"), "utf8");
  put(join(to, "bin", "loomr.exe"), "x");
  stage({ src: ROOT, to, version: "0", bin: "D:\\b", locale: "zh-CN" });
  expect(place()).toBe('export const LOOMR = "D:/b/loomr.exe", LOCALE = "zh-CN";\n');
  stage({ src: ROOT, to, version: "0", bin: "D:\\b", locale: '"; evil()' });
  expect(place()).toBe('export const LOOMR = "D:/b/loomr.exe", LOCALE = null;\n');
});
