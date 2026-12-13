// Lead is the one name for what was ORCH / orchestrator: `loomr lead` and LOOMR_LEAD_AGENT lead, `loomr orch` and
// LOOMR_ORCH_AGENT stay quiet aliases, and the feed, the markers and old logs keep the value they always had.
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, parseEvents } from "../cli/feed.js";
import { customNames, guardedTerminals, isOrchestrator, setRole } from "../cli/guard.js";

const ROOT = join(import.meta.dir, ".."), tmp = () => mkdtempSync(join(tmpdir(), "lead-"));
const TERMS = [
  { address: "t10", agent: "antigravity", cwd: "/w/alpha", state: "live", status: "idle" },
  { address: "t11", agent: "claude-code", cwd: "/w/alpha", state: "live", status: "idle" },
];
function desk(env = {}) {
  const dir = tmp(), file = join(dir, "feed-v2.jsonl");
  const exec = async (cmd) => (cmd[1] === "ls" ? { code: 0, stdout: JSON.stringify({ terminals: TERMS }), stderr: "" } : { code: 0, stdout: "", stderr: "" });
  const loomr = (...args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: "me", FEED_LIVE: "", HOME: dir, LOOM_NO_NOTIFY: "1", ...env }, exec });
  return { dir, file, loomr };
}

test("loomr lead and its old name loomr orch print the same plan", async () => {
  const { dir, loomr } = desk(), plan = async (...args) => JSON.parse((await loomr(...args, "--dir", dir, "--repo", "alpha", "--print-cmd")).out);
  const lead = await plan("lead");
  expect(lead).toMatchObject({ agent: "agy", repo: "alpha" });
  expect(await plan("orch")).toEqual(lead);
  expect(JSON.stringify(lead)).not.toMatch(/\borch(estrator)?\b/i);
});

test("LOOMR_LEAD_AGENT picks the agent, LOOMR_ORCH_AGENT only while it is unset or empty, --agent over both", async () => {
  const agent = async (env, ...args) => { const { dir, loomr } = desk(env); return JSON.parse((await loomr("lead", "--dir", dir, "--print-cmd", ...args)).out).agent; };
  expect(await agent({ LOOMR_ORCH_AGENT: "claude" })).toBe("claude");
  expect(await agent({ LOOMR_LEAD_AGENT: "pi", LOOMR_ORCH_AGENT: "claude" })).toBe("pi");
  expect(await agent({ LOOMR_LEAD_AGENT: "", LOOMR_ORCH_AGENT: "claude" })).toBe("claude");
  expect(await agent({ LOOMR_LEAD_AGENT: "pi" }, "--agent", "agy")).toBe("agy");
});

test("--help speaks of the lead only", async () => {
  const { out } = await run(["--help"], { env: {} });
  for (const s of ["loomr lead [--dir", "loomr lead rename <terminal> --name <label>", "LOOMR_LEAD_AGENT", "--role worker|lead|human"]) expect(out).toContain(s);
  expect(out).not.toMatch(/orchestrator|LOOMR_ORCH|loomr orch/i);
});

test("--role lead and --role orchestrator store the same event; show reads lead", async () => {
  const { file, loomr } = desk();
  await loomr("post", "--repo", "alpha", "--title", "One", "--thread", "L1", "--role", "lead");
  await loomr("reply", "L1", "--kind", "decision", "--role", "lead", "new word");
  await loomr("reply", "L1", "--kind", "decision", "--role", "orchestrator", "old word");
  expect(readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l).role)).toEqual(["orchestrator", "orchestrator", "orchestrator"]);
  const { out } = await loomr("show", "L1", "--full");
  expect(out.match(/\[lead\/(intent|decision)\]/g)).toEqual(["[lead/intent]", "[lead/decision]", "[lead/decision]"]);
  expect(out).not.toContain("orchestrator");
});

test("a log with either role word reads the same, no line dropped", async () => {
  const { file, loomr } = desk();
  await loomr("post", "--repo", "alpha", "--title", "Old", "--thread", "L1");
  await loomr("reply", "L1", "--kind", "decision", "--role", "orchestrator", "kept");
  const old = readFileSync(file, "utf8"), lead = old.replaceAll('"role":"orchestrator"', '"role":"lead"');
  expect(lead).not.toBe(old);
  expect(parseEvents(lead)).toEqual(parseEvents(old));
  writeFileSync(file, lead);
  expect((await loomr("show", "L1")).out).toContain("[lead/decision]");
});

test("loomr lead rename names a live Lead on its marker, clears it with an empty name, and never arms a guard", async () => {
  const { dir, file, loomr } = desk();
  setRole(file, "t10", true, { terminal: "t10", agent: "agy", repo: "alpha" });
  expect((await loomr("lead", "rename", "t10", "--name", " Atlas  desk ")).out).toBe("named t10 Atlas desk\n");
  expect(JSON.parse((await loomr("lead", "rename", "t11", "--name", "Nova", "--json")).out)).toMatchObject({ ok: true, terminal: "t11", name: "Nova" });
  expect(Object.fromEntries(customNames(file))).toEqual({ t10: "Atlas desk", t11: "Nova" });
  expect([[...guardedTerminals(file)], isOrchestrator(file, "t11")]).toEqual([["t10"], false]);
  expect((await loomr("lead", "rename", "t11", "--name", "")).out).toBe("named t11 (default)\n");
  expect(Object.fromEntries(customNames(file))).toEqual({ t10: "Atlas desk" });
  expect(existsSync(join(dir, "orchestrators"))).toBe(true); // the folder running sessions were guarded from
  await expect(loomr("lead", "rename", "t77", "--name", "x")).rejects.toMatchObject({ exit: 1, message: "no live lead in hc: t77" });
  for (const bad of [["t10"], ["--name", "x"], ["t10", "t11", "--name", "x"], ["t10", "--name", "x".repeat(33)], ["../t10", "--name", "x"]])
    await expect(loomr("lead", "rename", ...bad)).rejects.toMatchObject({ exit: 2 });
});

test("the skill is skills/lead, and it uses the new words only", () => {
  expect(existsSync(join(ROOT, "skills/orchestrator"))).toBe(false);
  const skill = readFileSync(join(ROOT, "skills/lead/SKILL.md"), "utf8");
  expect(skill).toMatch(/^---\nname: lead\n/);
  for (const n of ["lead", "loomr"]) expect(readFileSync(join(ROOT, "skills", n, "SKILL.md"), "utf8")).not.toMatch(/orchestrator|loomr orch\b/i);
});
