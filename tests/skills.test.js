import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { frontmatter } from "../cli/skills.js";
import { IS_WIN } from "../cli/platform.js";
import { mergeSkills, fuzzyCommands } from "../mods/loomr-flockbook/pure.js";

const skill = (root, dir, fm) => { mkdirSync(join(root, dir), { recursive: true }); writeFileSync(join(root, dir, "SKILL.md"), fm); };
const skills = async (home, cwd) => JSON.parse((await run(["skills", "--json", ...(cwd ? ["--cwd", cwd] : [])], { env: { HOME: home } })).out);

test("loomr skills --json: every dir, frontmatter forms, project-first dedupe, symlinks, sorted", async () => {
  const home = mkdtempSync(join(tmpdir(), "sk-")), cwd = mkdtempSync(join(tmpdir(), "skp-")), ext = mkdtempSync(join(tmpdir(), "ske-"));
  skill(join(home, ".agents/skills"), "ego-browser", '---\nname: ego-browser\ndescription: "Open  sites\n---\n');
  skill(join(home, ".agents/skills"), "ego-browser", '---\nname: ego-browser\ndescription: "Drive a browser"\n---\n# x');
  skill(join(home, ".claude/skills"), "tdd", "---\nname: tdd\ndescription: >\n  test first\n  then code\n---\n");
  skill(join(home, ".gemini/config/skills"), "nameless", "---\ndescription: " + "长".repeat(300) + "\n---\n");
  skill(join(home, ".gemini/antigravity-cli/skills"), "ag", "---\nname: ag\n---\n");
  skill(join(home, ".gemini/antigravity-cli/builtin/skills"), "bi", "---\nname: bi\n---\n");
  skill(join(home, ".claude/skills"), "no-md-dir/inner", "");   // dir without SKILL.md at its level
  skill(ext, "linked", "---\nname: linked\ndescription: via symlink\n---\n");
  if (IS_WIN) symlinkSync(join(ext, "linked"), join(home, ".agents/skills/linked"), "junction");
  else symlinkSync(join(ext, "linked"), join(home, ".agents/skills/linked"));
  skill(join(cwd, ".claude/skills"), "tdd", "---\nname: tdd\ndescription: project wins\n---\n");
  skill(join(cwd, ".agents/skills"), "local", "---\nname: local\n---\n");
  const out = await skills(home, cwd);
  expect(out.ok).toBe(true);
  expect(out.skills.map((k) => k.name)).toEqual(["ag", "bi", "ego-browser", "linked", "local", "nameless", "tdd"]);
  const by = Object.fromEntries(out.skills.map((k) => [k.name, k]));
  expect(by.tdd.description).toBe("project wins");
  expect(by["ego-browser"].description).toBe("Drive a browser");
  expect(by.linked.description).toBe("via symlink");
  expect(by.nameless.description.length).toBeLessThanOrEqual(120);
  expect(out.skills.every((k) => k.source === "skill")).toBe(true);
  expect((await skills(home)).skills.find((k) => k.name === "tdd").description).toBe("test first then code");
  expect(frontmatter("no frontmatter")).toEqual({});
});

test("loomr skills: missing dirs are ignored", async () => {
  expect((await skills(mkdtempSync(join(tmpdir(), "sk-")))).skills).toEqual([]);
});

test("mergeSkills keeps helper entries on name clash; fuzzyCommands puts prefix first then substring", () => {
  const list = [{ name: "review", args: ["a"] }, { name: "model" }];
  const merged = mergeSkills(list, [{ name: "review", source: "skill" }, { name: "code-review" }, { name: "adversarial-code-review" }, { name: "ego-browser" }]);
  expect(merged.map((c) => c.name)).toEqual(["review", "model", "code-review", "adversarial-code-review", "ego-browser"]);
  expect(merged[0].args).toEqual(["a"]);
  expect(fuzzyCommands(merged, "review").map((c) => c.name)).toEqual(["review", "code-review", "adversarial-code-review"]);
  expect(fuzzyCommands(merged, "EGO").map((c) => c.name)).toEqual(["ego-browser"]);
  expect(fuzzyCommands(merged, "").length).toBe(5);
});
