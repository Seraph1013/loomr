import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { ACTIONS, PLACES } from "../core/custom.js";

const ROOT = join(import.meta.dir, "..");
const CJK = /[\u4e00-\u9fff]/;
const SWITCH = "\u7b80\u4f53\u4e2d\u6587";
const SKILLS = ["lead", "loomr"];
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const filesIn = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1).replaceAll("\\", "/")).filter((p) => !p.includes("node_modules/"));
const CUSTOM = /^mods\/spec01-panel\/ui\.js|^mods\/loomr\/(?:buttons\.js|custom\.js|customize\.js|examples\/|core\/)/, ITEMS = new Set([...Object.keys(ACTIONS), ...Object.entries(PLACES).flatMap(([k, p]) => [k, ...p.list]), "\u4fa7\u680f", "\u5bf9\u8bdd", "\u5916\u89c2", "\u5bf9\u8bdd\u5b57\u53f7"]);
const upstream = (p, text) => (p.startsWith("mods/") ? text.replace(/"([^"\n]*)"/g, (all, s) => (ITEMS.has(s) ? "" : all)) : text);
const hits = (p, text, re) => text.split("\n").flatMap((l, i) => (re.test(l) ? [p + ":" + (i + 1) + ": " + l.trim().slice(0, 80)] : []));

test("public surface: no CJK in skills, cli, mods, web sources, AGENT.md or README.md (its one language switch and the customizing files aside)", () => {
  const dirs = ["skills", "cli", "mods", "web/src"].map((d) => [d, filesIn(d)]);
  for (const [d, files] of dirs) expect([d, files.length > 0]).toEqual([d, true]);
  const readme = read("README.md");
  expect(readme.split(SWITCH).length - 1).toBeLessThanOrEqual(1);
  const found = [...dirs.flatMap(([, files]) => files), "web/index.html", "AGENT.md"].filter((p) => !CUSTOM.test(p)).flatMap((p) => hits(p, upstream(p, read(p)), CJK));
  expect([...found, ...hits("README.md", readme.replace(SWITCH, ""), CJK)]).toEqual([]);
  for (const p of ["web/index.html", "web/dist/index.html"]) expect(read(p)).toMatch(/<html lang="en"/);
});

test("public surface: skills name no private tool", () => {
  expect(filesIn("skills").flatMap((p) => hits(p, read(p), /nmem|harness-friction/i))).toEqual([]);
});

test("public surface: loomr skills --json lists both skills with whole English descriptions", async () => {
  const home = mkdtempSync(join(tmpdir(), "sk-"));
  mkdirSync(join(home, ".claude/skills"), { recursive: true });
  for (const n of SKILLS) symlinkSync(join(ROOT, "skills", n), join(home, ".claude/skills", n));
  const out = JSON.parse((await run(["skills", "--json"], { env: { HOME: home } })).out);
  expect(out.ok).toBe(true);
  expect(out.skills.map((s) => s.name)).toEqual(SKILLS);
  for (const s of out.skills) {
    expect(s.description).toMatch(/^[\x20-\x7e]{20,}$/);
    expect(read("skills/" + s.name + "/SKILL.md")).toContain(JSON.stringify(s.description));
  }
});

test("public surface: every command in both SKILL.md uses a subcommand and flags that loomr --help lists for it", async () => {
  const help = (await run(["--help"], { env: {} })).out.split("\n");
  const flagsOf = (sub) => {
    const own = help.filter((l) => l.startsWith("loomr ") && l.split(/\s\|\s|^loomr /).some((part) => part.split(" ")[0].split("|").includes(sub))).join(" ");
    return own && new Set((own + (own.includes("--launch --model <m> ...") ? help.find((l) => l.startsWith("loomr dispatch ")) : "")).match(/--[a-z-]+/g) ?? []);
  };
  let checked = 0;
  for (const n of SKILLS) {
    const sh = read("skills/" + n + "/SKILL.md").match(/```sh\n([\s\S]*?)```/)[1];
    for (const [, sub, rest] of sh.matchAll(/^(?!#).*$/gm).flatMap(([l]) => [...l.matchAll(/\bloomr ([a-z]+)([^;&]*)/g)])) {
      const flags = flagsOf(sub);
      expect([sub, Boolean(flags)]).toEqual([sub, true]);
      for (const f of rest.match(/--[a-z-]+/g) ?? []) expect([sub, f, flags.has(f)]).toEqual([sub, f, true]);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(15);
});
