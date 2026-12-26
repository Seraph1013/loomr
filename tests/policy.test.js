import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluatePolicy, diffOf } from "../cli/policy.js";
import { classifyFiles, criticalFiles, parsePolicyArgs, formatPolicy, ESCALATE_QUESTION } from "../core/policy.js";
import { CRITICAL, coversPath, matchesCritical } from "../core/contract.js";

const answer = (value, confidence = 0.9) => ({ ok: true, fallback: false, provider: "mock", answers: { blast: { type: "choice", value, confidence } } });
const spy = (impl) => { const calls = []; const fn = async (req) => { calls.push(req); return impl(req); }; fn.calls = calls; return fn; };

test("classifyFiles: docs only is docs; an empty list is standard, never docs", () => {
  expect(classifyFiles(["README.md", "README.zh-CN.md", "docs/a/b.md", "docs/x.png", "preview.png"])).toBe("docs");
  expect(classifyFiles([])).toBe("standard");
});

test("classifyFiles: the guard, the harness and the installer are critical, alone or among docs and code", () => {
  for (const f of ["cli/guard.js", "scripts/harness.sh", "install.sh", "cli/policy.js"]) {
    expect([f, classifyFiles([f])]).toEqual([f, "critical"]);
    expect([f, classifyFiles(["README.md", "cli/feed.js", f])]).toEqual([f, "critical"]);
  }
});

test("classifyFiles: the action cache, the contract reader, the pure halves in core/ and the contract are critical", () => {
  for (const f of ["cli/cache.js", "cli/contract.js", "core/contract.js", "core/policy.js", "tests/layers.test.js", ".loomr/contract.json"]) {
    expect([f, classifyFiles([f])]).toEqual([f, "critical"]);
    expect([f, classifyFiles(["README.md", "cli/feed.js", f])]).toEqual([f, "critical"]);
  }
});

test("classifyFiles: docs mixed with code is standard; near misses are not docs or critical", () => {
  expect(classifyFiles(["README.md", "cli/feed.js"])).toBe("standard");
  for (const f of ["cli/feed.js", "cli/launch.js", "skills/loomr/SKILL.md", "web/README.md", "mods/x/preview.png", "scripts/harness.sh.bak", "tests/guard.test.js", "docsx/a.md", "README.mdx"])
    expect([f, classifyFiles([f])]).toEqual([f, "standard"]);
});

test("matchesCritical: exact paths, dir/**, *, **, a/**/b.js, ?, ./ normalized, and no prefix collision", () => {
  const cases = [
    ["cli/guard.js", "cli/guard.js", true], ["cli/guard.js", "cli/guard.js.bak", false], ["cli/guard.js", "./cli/guard.js", true],
    ["migrations/**", "migrations/001.sql", true], ["migrations/**", "migrations/a/b.sql", true], ["migrations/**", "migrations-doc/a.md", false],
    ["auth/*.ts", "auth/login.ts", true], ["auth/*.ts", "auth/sub/login.ts", false], ["auth/*.ts", "auth/login.tsx", false],
    ["**/secret.json", "secret.json", true], ["**/secret.json", "x/y/secret.json", true], ["**/secret.json", "x/notsecret.json", false],
    ["a/**/b.js", "a/b.js", true], ["a/**/b.js", "a/x/y/b.js", true], ["a/**/b.js", "ab/b.js", false], ["a/**/b.js", "a/b.jsx", false],
    ["db/schema?.sql", "db/schema1.sql", true], ["db/schema?.sql", "db/schema12.sql", false], ["db/schema?.sql", "db/schema/.sql", false],
    ["./scripts/", "scripts/harness.sh", true], ["scripts/", "scripts-old/a.sh", false],
    ["infra", "infra/a/b.tf", true], ["infra", "infrared/a", false], ["infra", "infra", true],
  ];
  for (const [p, f, want] of cases) expect([p, f, matchesCritical(f, [p])]).toEqual([p, f, want]);
  expect([coversPath("infra", "infra/a"), coversPath("*", "a/b/c"), coversPath("", "a")]).toEqual([false, true, false]);
  expect(criticalFiles(["cli/guard.js", "cli/feed.js", "./install.sh"])).toEqual(["cli/guard.js", "./install.sh"]);
  expect(criticalFiles(["migrations/1.sql", "migrations-doc/a.md"], ["migrations/**"])).toEqual(["migrations/1.sql"]);
  expect(CRITICAL.every((p) => matchesCritical(p))).toBe(true);
});

test("evaluatePolicy: standard escalated by the model becomes critical, marked as the decision's doing", async () => {
  const d = spy(() => answer("escalate_critical", 0.8));
  const p = await evaluatePolicy({ files: ["cli/feed.js"], diffStat: " cli/feed.js | 3 ++-", decideFn: d });
  expect(p).toMatchObject({ tier: "critical", escalatedBy: "decision", files: ["cli/feed.js"], decision: { ok: true, choice: "escalate_critical", confidence: 0.8 } });
  expect(p.reasons.join()).toContain("decision model");
  expect(d.calls).toHaveLength(1);
  expect(d.calls[0].questions).toEqual({ blast: ESCALATE_QUESTION });
  expect(d.calls[0].input).toContain("cli/feed.js | 3 ++-");
});

test("evaluatePolicy: standard with a normal answer stays standard", async () => {
  const p = await evaluatePolicy({ files: ["cli/feed.js"], decideFn: spy(() => answer("normal")) });
  expect(p).toMatchObject({ tier: "standard", escalatedBy: null, decision: { ok: true, choice: "normal" } });
});

test("evaluatePolicy: static critical never asks the model, so a normal answer cannot downgrade it", async () => {
  const d = spy(() => answer("normal"));
  const p = await evaluatePolicy({ files: ["cli/guard.js", "cli/feed.js"], decideFn: d });
  expect(p).toMatchObject({ tier: "critical", escalatedBy: null, decision: null, reasons: ["cli/guard.js is in the critical set"] });
  expect(d.calls).toHaveLength(0);
});

test("evaluatePolicy: docs and an empty diff never ask the model", async () => {
  const d = spy(() => answer("escalate_critical"));
  expect(await evaluatePolicy({ files: ["README.md", "docs/a.md"], decideFn: d })).toMatchObject({ tier: "docs", decision: null });
  expect(await evaluatePolicy({ files: [], decideFn: d })).toMatchObject({ tier: "standard", decision: null, reasons: ["empty diff: no path to call docs"] });
  expect(d.calls).toHaveLength(0);
});

test("evaluatePolicy: every model failure fails open to standard", async () => {
  const cases = {
    fallback: () => ({ ok: false, fallback: true, reason: "timed out after 2000ms" }),
    throws: () => { throw new Error("boom"); },
    rejects: () => Promise.reject(new Error("network down")),
    malformed: () => ({ ok: true, answers: { blast: { value: "maybe" } } }),
    empty: () => undefined,
    hangs: () => new Promise(() => {}),
  };
  for (const [name, impl] of Object.entries(cases)) {
    const p = await evaluatePolicy({ files: ["cli/feed.js"], decideFn: impl, timeoutMs: 30 });
    expect([name, p.tier, p.escalatedBy, p.decision.ok]).toEqual([name, "standard", null, false]);
  }
  const hung = await evaluatePolicy({ files: ["cli/feed.js"], decideFn: () => new Promise(() => {}), timeoutMs: 30 });
  expect(hung.decision.reason).toContain("timed out after 30ms");
});

test("evaluatePolicy: with no decision model configured, standard stays standard and no request is made", async () => {
  const home = mkdtempSync(join(tmpdir(), "policy-home-"));
  try {
    const p = await evaluatePolicy({ files: ["cli/feed.js"], env: { HOME: home } });
    expect(p).toMatchObject({ tier: "standard", escalatedBy: null, decision: { ok: false } });
    expect(p.decision.reason).toContain("no decision model");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("CLI args and output", () => {
  expect(parsePolicyArgs(["--base", "main", "--head", "feat", "--json"])).toEqual({ base: "main", head: "feat", json: true, help: false });
  expect(parsePolicyArgs(["--base", "main"]).error).toContain("--base <ref> and --head <ref>");
  expect(parsePolicyArgs(["--base", "--head", "x"]).error).toBe("--base needs a value");
  expect(parsePolicyArgs(["--tier"]).error).toBe("unknown argument: --tier");
  expect(formatPolicy({ tier: "critical", files: ["install.sh"], reasons: ["install.sh is in the critical set"], escalatedBy: null, decision: null }))
    .toBe("tier critical\nescalatedBy -\nreason install.sh is in the critical set\nfile install.sh\n");
});

test("diffOf: what head changed since it forked from base, a rename naming both paths; bun cli/policy.js --json prints the verdict", () => {
  const dir = mkdtempSync(join(tmpdir(), "policy-git-")), env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e" };
  const git = (...a) => { const r = Bun.spawnSync(["git", "-C", dir, ...a], { env }); if (r.exitCode) throw new Error(String(r.stderr)); return r.stdout.toString().trim(); };
  const put = (p, t) => { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), t); };
  try {
    git("init", "-q", "-b", "main"); put("cli/guard.js", "guard\n".repeat(20)); put("README.md", "x\n"); git("add", "."); git("commit", "-qm", "one");
    git("checkout", "-qb", "feat"); git("mv", "cli/guard.js", "cli/gate.js"); git("commit", "-qm", "move");
    git("checkout", "-q", "main"); put("docs/later.md", "y\n"); git("add", "."); git("commit", "-qm", "main moves on");
    const d = diffOf("main", "feat", dir);
    expect(d.files.sort()).toEqual(["cli/gate.js", "cli/guard.js"]);
    expect(classifyFiles(d.files)).toBe("critical");
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "../cli/policy.js"), "--base", "main", "--head", "feat", "--json"], { cwd: dir, env: { ...env, HOME: dir, LOOMR_DECISION_PROVIDER: "" } });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString())).toMatchObject({ tier: "critical", escalatedBy: null, reasons: ["cli/guard.js is in the critical set"] });
    const bad = Bun.spawnSync([process.execPath, join(import.meta.dir, "../cli/policy.js"), "--base", "nope", "--head", "feat"], { cwd: dir, env });
    expect(bad.exitCode).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
