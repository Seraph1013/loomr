import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { setRole } from "../cli/guard.js";
import { leadCheck } from "../cli/lead-check.js";
import { isOrchestrator } from "../cli/registry.js";

const tmp = () => mkdtempSync(join(tmpdir(), "desk-"));
const TRUST = "Trust this folder? Codex can read, edit, and run files here.\n\u203a 1. Trust and continue\n  2. Back\n  enter continue";

test("loomr view --desk names the live leads and what stops a terminal, and reads only those that may be stuck", async () => {
  const dir = tmp(), file = join(dir, "loomr.db"), read = [];
  for (const [id, agent] of [["t1", "codex"], ["t2", "claude"], ["t3", "pi"]]) setRole(file, id, true, { terminal: id, cwd: "/w/shop", agent, repo: "shop", name: id === "t1" ? "Shop" : undefined });
  const exec = async (cmd) => {
    if (cmd[1] === "ls") return { code: 0, stderr: "", stdout: JSON.stringify({ terminals: [{ address: "t1", state: "live", status: null, turn: 0, agent: "pwsh" }, { address: "t2", state: "live", status: "idle", turn: 1, agent: "claude" }, { address: "t8", state: "live", status: null, agent: "pwsh" }] }) };
    if (cmd[1] === "read") { read.push(cmd[2]); return { code: 0, stderr: "", stdout: JSON.stringify({ text: TRUST }) }; }
    return { code: 1, stdout: "", stderr: "" };
  };
  const env = { FEED_FILE: file, HOME: dir }, plain = JSON.parse((await run(["view", "--json"], { env, exec })).out);
  expect(Object.keys(plain).sort()).toEqual(["events", "threads"]);
  const desk = JSON.parse((await run(["view", "--json", "--desk"], { env, exec })).out);
  expect(Object.keys(desk.leads).sort()).toEqual(["t1", "t2"]);
  expect(desk.leads.t1).toMatchObject({ agent: "codex", repo: "shop", name: "Shop" });
  expect(desk.gates).toEqual({ t1: { kind: "trust", agent: "codex" } });
  expect(read).toEqual(["t1"]);
});

test("lead --check names each thing that would stop a start, starts nothing and leaves no marker", async () => {
  const dir = tmp(), file = join(dir, "loomr.db"), cwd = join(dir, "shop");
  mkdirSync(cwd);
  const env = { HOME: dir, PATH: "", LOOMR_CONFIG: join(dir, "none.json") }, seen = [];
  const check = (flags, more = {}) => leadCheck({ flags, cwd, env, file, isLive: async (l) => l.map((o) => o.terminal), ...more });
  const no = await check({ agent: "claude", model: "gpt-6" });
  expect([no.ok, no.problems.map((p) => p.code)]).toEqual([false, ["engine", "model"]]);
  expect((await check({ agent: "claude", model: "" }, { cwd: join(dir, "gone") })).problems.map((p) => p.code)).toEqual(["folder", "engine"]);
  const bin = process.platform === "win32" ? "claude.exe" : "claude", path = join(dir, "bin");
  mkdirSync(path); await Bun.write(join(path, bin), "x"); if (process.platform !== "win32") (await import("node:fs")).chmodSync(join(path, bin), 0o755);
  const guarded = await check({ agent: "claude", model: "opus" }, { env: { ...env, PATH: path }, guardCheck: async ({ guard }) => { seen.push([guard.session, isOrchestrator(file, guard.session)]); return "no hook"; } });
  expect(guarded.problems).toEqual([{ code: "guard", why: "no hook" }]);
  expect(seen[0][1]).toBe(true);
  expect(isOrchestrator(file, seen[0][0])).toBe(false);
  setRole(file, "t5", true, { terminal: "t5", cwd, agent: "pi", repo: "shop" });
  const second = await check({ agent: "claude", model: "opus" }, { env: { ...env, PATH: path }, guardCheck: async () => null });
  expect([second.ok, second.problems]).toEqual([true, [{ code: "live", terminals: ["t5"] }]]);
});
