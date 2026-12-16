import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";

const ROOT = join(import.meta.dir, "..");
const CJK = /[\u4e00-\u9fff]/;
const SWITCH = "\u7b80\u4f53\u4e2d\u6587"; // README.md's language-switch label, allowed once
const SKILLS = ["lead", "loomr"];
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const filesIn = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1)).filter((p) => !p.includes("node_modules/"));
const hits = (p, text, re) => text.split("\n").flatMap((l, i) => (re.test(l) ? [p + ":" + (i + 1) + ": " + l.trim().slice(0, 80)] : []));

test("public surface: skills, cli, AGENT.md and README.md stay English; the localized UI mods and web page are zh-CN", () => {
  const dirs = ["skills", "cli"].map((d) => [d, filesIn(d)]);
  for (const [d, files] of dirs) expect([d, files.length > 0]).toEqual([d, true]); // an empty scan proves nothing
  const readme = read("README.md");
  expect(readme.split(SWITCH).length - 1).toBeLessThanOrEqual(1);
  const found = [...dirs.flatMap(([, files]) => files), "AGENT.md"].flatMap((p) => hits(p, read(p), CJK));
  expect([...found, ...hits("README.md", readme.replace(SWITCH, ""), CJK)]).toEqual([]);
  // The Simplified Chinese UI copy lives in the mods and the web workbench (sources and built page).
  for (const p of ["mods/loomr/settings.js", "mods/spec01-panel/panel.js", "web/src/App.jsx"]) expect(read(p)).toMatch(CJK);
  for (const p of ["web/index.html", "web/dist/index.html"]) expect(read(p)).toMatch(/<html lang="zh-CN"/);
});

test("public surface: skills name no private tool", () => {
  expect(filesIn("skills").flatMap((p) => hits(p, read(p), /nmem|harness-friction/i))).toEqual([]);
});

test("public surface: loomr skills --json lists both skills with whole English descriptions", async () => {
  const home = mkdtempSync(join(tmpdir(), "sk-"));
  mkdirSync(join(home, ".claude/skills"), { recursive: true });
  for (const n of SKILLS) symlinkSync(join(ROOT, "skills", n), join(home, ".claude/skills", n), process.platform === "win32" ? "junction" : "dir");
  const out = JSON.parse((await run(["skills", "--json"], { env: { HOME: home } })).out);
  expect(out.ok).toBe(true);
  expect(out.skills.map((s) => s.name)).toEqual(SKILLS);
  for (const s of out.skills) {
    expect(s.description).toMatch(/^[\x20-\x7e]{20,}$/);
    expect(read("skills/" + s.name + "/SKILL.md")).toContain(JSON.stringify(s.description)); // not cut at the listing's length cap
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
    const sh = read("skills/" + n + "/SKILL.md").match(/```sh\r?\n([\s\S]*?)```/)[1];
    for (const [, sub, rest] of sh.matchAll(/^(?!#).*$/gm).flatMap(([l]) => [...l.matchAll(/\bloomr ([a-z]+)([^;&]*)/g)])) {
      const flags = flagsOf(sub);
      expect([sub, Boolean(flags)]).toEqual([sub, true]);
      for (const f of rest.match(/--[a-z-]+/g) ?? []) expect([sub, f, flags.has(f)]).toEqual([sub, f, true]);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(15);
});
