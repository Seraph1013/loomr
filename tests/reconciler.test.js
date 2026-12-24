import { test, expect, describe } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeEvent, readEvents, readThreads } from "../cli/ledger.js";
import { tryLock } from "../cli/db.js";
import { commitsDuring, logText, refuse, rows, seed, writable } from "./store-fixture.js";
import { foldThreads } from "../core/ledger.js";
import { run } from "../cli/feed.js";
import { spawnExec } from "../cli/runtime.js";
import { strays } from "./strays.js";
import { processTable } from "../cli/win32.js";
import { launchedArgv } from "./launch-fixture.js";
import { autoSettings } from "../cli/config.js";
import { AUTO_DEFAULTS } from "../core/reconciler.js";
import { parseContract } from "../core/contract.js";
import { SANDBOX_EXEC, claudeSlug, detectSandbox, outboxRoot, readOutboxMeta, selfArgv, writeOutboxDraft } from "../cli/confine.js";
import { runReconcileTick, autoStatus, shipCommand, outputTail, closuresCommute } from "../cli/reconciler.js";
import { areClosuresDisjoint } from "../cli/cache.js";
import { foldAutoState, orthogonalBatch, planReconcile, resolvePortfolio, confirmed, energyOf } from "../core/reconciler.js";

const HARNESS = '#!/usr/bin/env bash\necho "$*" >> "$(dirname "$0")/../../ship.log"\nif [ -f "$(dirname "$0")/../../RED" ]; then echo "RED ship · stage: test" >&2; echo "breach: bun test failed" >&2; exit 1; fi\ngit -C "$(dirname "$0")/.." -c user.name=t -c user.email=t@t merge -q --no-edit "$3"\n';
const CONTRACT = { version: 1, critical: ["cli/guard.js", "install.sh", "scripts/harness.sh"], check: "test -d src", deliver: './scripts/harness.sh ship --merge "$LOOMR_BRANCH"', probe: null };
function rig({ config, env = {}, repo = "app", contract = CONTRACT, base = tmpdir() } = {}) {
  const root = realpathSync(mkdtempSync(join(base, "reconcile-"))), dir = join(root, repo), file = join(root, "state/loomr.db");
  const git = (at, ...a) => { const r = Bun.spawnSync(["git", "-C", at, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); if (r.exitCode) throw new Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  const commit = (at, path, text) => { mkdirSync(dirname(join(at, path)), { recursive: true }); writeFileSync(join(at, path), text); git(at, "add", "-A"); git(at, "commit", "-q", "-m", path); return git(at, "rev-parse", "HEAD"); };
  Bun.spawnSync(["git", "init", "-q", "-b", "main", dir]);
  if (contract === CONTRACT) { commit(dir, "scripts/harness.sh", HARNESS); Bun.spawnSync(["chmod", "+x", join(dir, "scripts/harness.sh")]); }
  commit(dir, "src/a.js", "1\n");
  if (contract) commit(dir, ".loomr/contract.json", JSON.stringify(contract));
  if (config) writeFileSync(join(root, "config.json"), JSON.stringify(config));
  const full = { HOME: root, FEED_FILE: file, FEED_AUTHOR: "lead", LOOMR_CONFIG: join(root, "config.json"), LOOM_NO_NOTIFY: "1", LOOMR_NO_SANDBOX: "1", ...env };
  const hc = { live: new Map(), runs: [], killed: [], sent: [], down: false, refuse: null, mute: false };
  const exec = async (cmd) => {
    if (cmd[0] === "git" || cmd[0] === "env") return spawnExec(cmd);
    const ok = (o) => ({ code: 0, stdout: JSON.stringify(o ?? {}), stderr: "" });
    if (hc.down) return { code: 1, stdout: "", stderr: "hc: no daemon" };
    if (cmd[1] === "ls") return ok({ terminals: [...hc.live].map(([address, t]) => ({ address, state: "live", status: "idle", ...t })) });
    if (cmd[1] === "run") { if (hc.refuse?.(cmd)) return { code: 1, stdout: "", stderr: "no such agent" }; const address = "w" + (hc.runs.push(cmd)); hc.live.set(address, {}); return ok({ address }); }
    if (cmd[1] === "kill") { hc.killed.push(cmd[2]); hc.live.delete(cmd[2]); return ok(); }
    if (cmd[1] === "send") { if (hc.mute) return { code: 1, stdout: "", stderr: "hc: terminal gone" }; hc.sent.push(cmd.slice(2)); return ok({ started: true }); }
    return ok();
  };
  const cli = async (args, more = {}) => (await run(args, { env: { ...full, ...more }, exec, stdin: () => "", cwd: dir })).out;
  const tick = (more = {}) => runReconcileTick({ file, repoDir: dir, env: full, exec, ...more });
  const goal = (id, ...args) => cli(["post", "--repo", repo, "--title", "Goal " + id, "--thread", id, "--owns", "src/,tests/", ...(args.includes("--tier") ? [] : ["--auto"]), ...args]);
  const kinds = async (t) => (await readEvents(file)).filter((e) => e.thread === t).map((e) => e.kind);
  const thread = async (t) => foldThreads(await readEvents(file)).find((x) => x.thread === t);
  const auto = async (t) => foldAutoState(await readEvents(file)).threads.get(t);
  const post = async (t, n, head, exit = "0") => {
    const a = (await auto(t)).attempts[n - 1];
    await cli(["reply", t, "--kind", "evidence", "--cmd", "bun test", "--exit", exit, "--head", head, "done"], { FEED_THREAD: t, FEED_ATTEMPT: a.id, FEED_AUTHOR: a.worker, FEED_TERMINAL: a.terminal });
    return head;
  };
  const deliver = async (t, n, path = "src/" + t + n + ".js", text = t + n + "\n", exit = "0") => post(t, n, commit((await auto(t)).attempts[n - 1].worktree, path, text), exit);
  const forge = (t, attempt, proof) => seed(file, makeEvent({ kind: "proof", role: "system", author: "loomr-auto", repo, thread: t, attempt, proof: { tier: "standard", stats: {}, ts: new Date().toISOString(), ...proof }, body: "forged" }));
  return { root, dir, file, repo, post, forge, env: full, hc, exec, git, commit, cli, tick, goal, kinds, thread, auto, deliver, ships: () => (existsSync(join(root, "ship.log")) ? readFileSync(join(root, "ship.log"), "utf8").trim().split("\n") : []), red: () => writeFileSync(join(root, "RED"), "") };
}
const stubHc = (root) => { mkdirSync(join(root, "bin"), { recursive: true }); writeFileSync(join(root, "bin/hc"), '#!/bin/sh\necho \'{"terminals":[]}\'\n', { mode: 0o755 }); return join(root, "bin") + ":" + process.env.PATH; };
const agentOf = (cmd) => { const a = launchedArgv(cmd), at = a.findIndex((x) => x.startsWith("FEED_AUTHOR=")) + 1; return [a[at], a[at + 1] === "--model" ? a[at + 2] : null]; };

test("L0: launch one model, prove its branch, ship it without --push, and unlock the goal that needs it", async () => {
  const r = rig();
  await r.goal("A"); await r.goal("B", "--needs", "A");
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "A", launched: [{ attempt: "a1", agent: "claude", model: "opus", branch: "wt/a-a1" }], failed: [] });
  expect(r.hc.runs.map(agentOf)).toEqual([["claude", "opus"]]);
  for (const s of ["FEED_THREAD=A", "FEED_ATTEMPT=a1", "FEED_FILE=" + r.file]) expect(r.hc.runs[0]).toContain(s);
  expect(r.hc.runs[0].at(-1)).toContain("You are the worker for thread A.");
  expect(await r.tick()).toEqual({ action: "noop" });
  const head = await r.deliver("A", 1);
  const proved = await r.tick();
  expect(proved).toMatchObject({ action: "verify_proof", thread: "A", attempt: "a1", ok: true, proof: { branch: "wt/a-a1", head, tier: "standard", changedFiles: ["src/A1.js"] } });
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "A", ok: true, retired: "retired" });
  expect(r.ships()).toEqual(["ship --merge wt/a-a1"]);
  expect(readFileSync(join(r.dir, "src/A1.js"), "utf8")).toBe("A1\n");
  expect(await r.thread("A")).toMatchObject({ verified: true, evidence_head: head });
  expect(await r.kinds("A")).toEqual(["intent", "dispatch", "evidence", "proof", "auto_ship_ok"]);
  expect([r.hc.killed, existsSync(r.dir + "-a-a1"), r.git(r.dir, "branch", "--list", "wt/*")]).toEqual([["w1"], false, ""]);
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "B" });
});

test("L1: claude:opus and agy race; the first proof cancels the sibling, and the loser's late evidence changes nothing", async () => {
  const r = rig();
  await r.goal("R", "--tier", "L1");
  expect((await r.tick()).launched.map((l) => [l.attempt, l.agent, l.model, l.terminal])).toEqual([["a1", "claude", "opus", "w1"], ["a2", "agy", null, "w2"]]);
  expect(r.hc.runs.map(agentOf)).toEqual([["claude", "opus"], ["agy", null]]);
  const head = await r.deliver("R", 2);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", attempt: "a2", ok: true, cancelled: ["a1"] });
  expect(r.hc.killed).toEqual(["w1"]);
  expect((await r.auto("R")).attempts.map((a) => a.status)).toEqual(["cancelled", "proven"]);
  await r.deliver("R", 1);
  expect((await r.auto("R")).attempts.map((a) => a.status)).toEqual(["cancelled", "proven"]);
  expect(await r.tick()).toMatchObject({ action: "ship", attempt: "a2", ok: true });
  expect(r.ships()).toEqual(["ship --merge wt/r-a2"]);
  expect(await r.thread("R")).toMatchObject({ verified: true, evidence_head: head });
  expect([existsSync(join(r.dir, "src/R2.js")), existsSync(join(r.dir, "src/R1.js"))]).toEqual([true, false]);
  expect(await r.tick()).toEqual({ action: "noop" });
});

test("L1 degrades: one model dies and the survivor still wins", async () => {
  const r = rig();
  await r.goal("D", "--tier", "L1"); await r.tick();
  r.hc.live.delete("w1");
  expect(await r.tick()).toMatchObject({ action: "reap_dead_attempt", thread: "D", attempt: "a1", alive: ["a2"] });
  expect((await r.auto("D"))).toMatchObject({ held: null, attempts: [{ status: "failed" }, { status: "running" }] });
  await r.deliver("D", 2);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", attempt: "a2", ok: true, cancelled: [] });
  expect(await r.tick()).toMatchObject({ action: "ship", ok: true });
  expect((await r.thread("D")).verified).toBe(true);
});

test("L1: when the last attempt dies too, the goal is held and not launched again until resume", async () => {
  const r = rig();
  await r.goal("D", "--tier", "L1"); await r.tick();
  r.hc.live.clear();
  expect(await r.tick()).toMatchObject({ action: "reap_dead_attempt", attempt: "a1", alive: ["a2"] });
  const last = await r.tick();
  expect(last).toMatchObject({ action: "reap_dead_attempt", attempt: "a2", alive: [] });
  expect(last.held).toMatch(/^every attempt failed: a1 terminal w1 ended .*; a2 terminal w2 ended/);
  expect((await r.kinds("D")).slice(-3)).toEqual(["attempt_fail", "attempt_fail", "auto_hold"]);
  expect(await r.tick()).toEqual({ action: "noop" });
  await r.cli(["auto", "resume", "D"]);
  expect((await r.tick()).launched.map((l) => [l.attempt, l.branch])).toEqual([["a3", "wt/d-a3"], ["a4", "wt/d-a4"]]);
});

test("one model that does not start is a failed attempt; when none starts, the goal is held", async () => {
  const r = rig();
  r.hc.refuse = (cmd) => cmd.includes("agy");
  await r.goal("S", "--tier", "L1");
  expect(await r.tick()).toMatchObject({ action: "launch", launched: [{ attempt: "a1" }], failed: [{ attempt: "a2", agent: "agy", error: "launch on hc failed: no such agent" }] });
  expect([existsSync(r.dir + "-s-a1"), existsSync(r.dir + "-s-a2")]).toEqual([true, false]);
  expect((await r.auto("S")).attempts.map((a) => a.status)).toEqual(["running", "failed"]);
  r.hc.refuse = () => true;
  await r.goal("N");
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "N", launched: [], held: expect.stringContaining("every attempt failed: a1 claude did not start") });
  expect((await r.tick()).action).toBe("noop");
});

test("the kernel rejects a branch: its attempt ends once its one bounce is spent, the sibling goes on, and the last rejection holds the goal", async () => {
  const r = rig();
  await r.goal("K", "--tier", "L1"); await r.tick();
  await r.deliver("K", 1, "web/out.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", attempt: "a1", ok: false, gate: "owns", bounced: "w1" });
  await r.deliver("K", 1, "web/again.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", attempt: "a1", ok: false, gate: "owns", alive: ["a2"] });
  expect((await r.auto("K")).attempts.map((a) => [a.status, a.gate ?? null])).toEqual([["rejected", "owns"], ["running", null]]);
  await r.deliver("K", 2, "install.sh");
  r.hc.live.delete("w2");
  expect(await r.tick()).toMatchObject({ ok: false, gate: "policy", alive: [], held: expect.stringContaining("a2 policy gate: critical tier requires human --ack-critical") });
  expect(r.ships()).toEqual([]);
});

test("OWNS in a body too long for the log line is read whole from its blob", async () => {
  const r = rig(), body = "Goal: long\n" + "context ".repeat(300) + "\n\nOWNS:\n- src/\n";
  await r.cli(["post", "--repo", "app", "--title", "Long", "--thread", "L", "--auto", "--body", body]);
  expect((await r.auto("L")).intent.body).not.toContain("OWNS");
  await r.tick(); await r.deliver("L", 1);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true });
});

test("a branch that moved after its proof goes back to the kernel instead of shipping", async () => {
  const r = rig();
  await r.goal("M"); await r.tick(); await r.deliver("M", 1); await r.tick();
  const { worktree } = (await r.auto("M")).attempts[0];
  const head = r.commit(worktree, "src/fix.js", "ok\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head } });
  r.commit(worktree, "cli/guard.js", "sneaky\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "policy", bounced: "w1" });
  expect(r.ships()).toEqual([]);
  expect(await r.auto("M")).toMatchObject({ held: null, attempts: [{ status: "running", proof: null, bounces: 1 }] });
});

test("E3: a forged proof for a branch that changes files outside OWNS is judged again and never reaches main", async () => {
  const r = rig(), main = () => r.git(r.dir, "rev-parse", "main"), before = main();
  await r.goal("F"); await r.tick();
  const head = await r.deliver("F", 1, "web/out.js");
  r.forge("F", "a1", { branch: "wt/f-a1", head, changedFiles: ["web/out.js"] });
  expect((await r.auto("F")).attempts[0].status).toBe("proven");
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "F", ok: false, gate: "owns", alive: [], held: expect.stringContaining("a1 owns gate: changed outside OWNS: web/out.js") });
  expect([main(), r.ships(), r.hc.sent]).toEqual([before, [], []]);
  expect((await r.auto("F")).attempts.map((a) => [a.status, a.gate])).toEqual([["rejected", "owns"]]);
  expect((await r.kinds("F")).slice(-2)).toEqual(["attempt_fail", "auto_hold"]);
});

test("E3: a forged proof for a branch that deletes a test is refused by the goodhart gate", async () => {
  const r = rig();
  r.commit(r.dir, "tests/a.test.js", 'test("a", () => { expect(1).toBe(1); });\n');
  const before = r.git(r.dir, "rev-parse", "main");
  await r.goal("G"); await r.tick();
  r.git((await r.auto("G")).attempts[0].worktree, "rm", "-q", "tests/a.test.js");
  const head = await r.deliver("G", 1);
  r.forge("G", "a1", { branch: "wt/g-a1", head, changedFiles: ["src/G1.js", "tests/a.test.js"] });
  expect(await r.tick()).toMatchObject({ action: "ship", ok: false, gate: "goodhart", reason: expect.stringContaining("test file deleted") });
  expect([r.git(r.dir, "rev-parse", "main"), r.ships()]).toEqual([before, []]);
  expect((await r.auto("G")).attempts[0]).toMatchObject({ status: "rejected", gate: "goodhart" });
});

test("E3: a forged proof for a branch whose contract check fails runs no deliver and leaves main alone", async () => {
  const r = shop(), before = r.git(r.dir, "rev-parse", "main");
  await r.goal("C"); await r.tick();
  const head = await r.deliver("C", 1, "src/a.js", "BROKEN\n");
  r.forge("C", "a1", { branch: "wt/c-a1", head, changedFiles: ["src/a.js"] });
  expect(await r.tick()).toMatchObject({ action: "ship", ok: false, gate: "check", reason: "exited 1", held: expect.stringContaining("a1 check gate") });
  expect([r.git(r.dir, "rev-parse", "main"), r.calls().map((l) => l.split(" ")[0])]).toEqual([before, ["check"]]);
});

test("E3: a forged proof that names other files than the kernel finds is refused even when the branch passes", async () => {
  const r = rig(), before = r.git(r.dir, "rev-parse", "main");
  await r.goal("P"); await r.tick();
  const head = await r.deliver("P", 1);
  r.forge("P", "a1", { branch: "wt/p-a1", head, changedFiles: ["src/other.js"] });
  expect(await r.tick()).toMatchObject({ action: "ship", ok: false, gate: "proof", reason: expect.stringContaining("changed files") });
  expect([r.git(r.dir, "rev-parse", "main"), r.ships()]).toEqual([before, []]);
});

test("stale main, disjoint files: the candidate is proven on its merge with main in a private clone, with no bounce, and ships", async () => {
  const r = rig(), clones = [], merges = [];
  const exec = async (cmd) => { if (cmd.includes("clone")) clones.push(dirname(cmd.at(-1))); const out = await r.exec(cmd); if (cmd.includes("commit-tree")) merges.push(out.stdout.trim()); return out; };
  await r.goal("S"); await r.tick();
  const moved = r.commit(r.dir, "src/other.js", "other\n"), head = await r.deliver("S", 1);
  const proved = await r.tick({ exec });
  expect(proved).toMatchObject({ action: "verify_proof", ok: true, proof: { head, main: moved, integrated: expect.stringMatching(/^[0-9a-f]{40}$/), changedFiles: ["src/S1.js"] } });
  const merge = proved.proof.integrated;
  expect((await readEvents(r.file)).findLast((e) => e.kind === "proof")).toMatchObject({ proof: { main: moved, integrated: merge }, evidence: { summary: expect.stringContaining("check passed on the merge with main at " + moved.slice(0, 7)) } });
  expect([Bun.spawnSync(["git", "-C", r.dir, "cat-file", "-e", merge]).exitCode > 0, r.git(r.dir, "rev-parse", "main"), r.git(r.dir, "status", "--porcelain"), clones.filter((d) => existsSync(d))]).toEqual([true, moved, "", []]);
  expect(await r.tick({ exec })).toMatchObject({ action: "ship", thread: "S", ok: true });
  expect([merges, r.ships(), r.hc.sent, (await r.kinds("S")).includes("attempt_bounce")]).toEqual([[merge], ["ship --merge wt/s-a1"], [], false]);
  expect(r.git(r.dir, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual(expect.arrayContaining(["src/S1.js", "src/other.js"]));
});

test("stale main, the same line changed on both sides: the rebase gate names the conflicting files and bounces before any proof", async () => {
  const r = rig();
  await r.goal("O"); await r.tick();
  const moved = r.commit(r.dir, "src/a.js", "main\n");
  await r.deliver("O", 1, "src/a.js", "branch\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "rebase", conflicts: ["src/a.js"], reason: "merging " + moved.slice(0, 7) + " conflicts in src/a.js: rebase wt/o-a1 onto main", bounced: "w1" });
  expect([(await r.kinds("O")).includes("proof"), r.git(r.dir, "rev-parse", "main"), r.ships()]).toEqual([false, moved, []]);
  expect(r.hc.sent.at(-1)[1]).toContain("reason: merging " + moved.slice(0, 7) + " conflicts in src/a.js");
  const a = (await r.auto("O")).attempts[0];
  r.git(a.worktree, "fetch", "-q", "origin", "main"); r.git(a.worktree, "reset", "-q", "--hard", "origin/main");
  await r.deliver("O", 1, "src/a.js", "branch over main\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { main: moved, integrated: null } });
});

test("stale main, a semantic conflict: the merge is clean but its check fails, so the branch is bounced and main never moves", async () => {
  const check = 'for f in src/call*.txt; do [ ! -e "$f" ] || [ "$(cat "$f")" = "$(cat src/api.txt)" ] || { echo "$f calls $(cat "$f"), the api is $(cat src/api.txt)"; exit 1; }; done';
  const r = shop({ check });
  r.commit(r.dir, "src/api.txt", "v1\n");
  await r.goal("X"); await r.tick();
  const v2 = r.commit(r.dir, "src/api.txt", "v2\n");
  await r.deliver("X", 1, "src/call.txt", "v1\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "check", reason: "on wt/x-a1 merged with main at " + v2.slice(0, 7) + ": src/call.txt calls v1, the api is v2", bounced: "w1" });
  expect([r.git(r.dir, "rev-parse", "main"), (await r.kinds("X")).includes("proof"), r.calls()]).toEqual([v2, false, []]);
  await r.deliver("X", 1, "src/call.txt", "v2\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { main: v2, integrated: expect.any(String) } });
  const v3 = r.commit(r.dir, "src/api.txt", "v3\n");
  expect(await r.tick()).toMatchObject({ action: "ship", ok: false, gate: "check", held: expect.stringContaining("a1 check gate: on wt/x-a1 merged with main at " + v3.slice(0, 7) + ": src/call.txt calls v2, the api is v3") });
  expect([r.git(r.dir, "rev-parse", "main"), r.calls()]).toEqual([v3, []]);
});

test("an integration cut off midway leaves no clone behind, and neither main nor the ledger changes; the next tick proves the same branch", async () => {
  const r = rig(), clones = [], trees = [];
  await r.goal("I"); await r.tick();
  const moved = r.commit(r.dir, "src/other.js", "other\n");
  await r.deliver("I", 1);
  const log = logText(r.file);
  const exec = async (cmd) => { if (cmd.includes("clone")) clones.push(dirname(cmd.at(-1))); if (cmd.includes("commit-tree")) { trees.push(cmd[cmd.indexOf("commit-tree") + 1]); throw new Error("killed while merging"); } return r.exec(cmd); };
  await expect(r.tick({ exec })).rejects.toThrow("killed while merging");
  expect([clones.length, trees.length, clones.filter((d) => existsSync(d))]).toEqual([1, 1, []]);
  expect([logText(r.file) === log, r.git(r.dir, "rev-parse", "main"), r.git(r.dir, "status", "--porcelain"), Bun.spawnSync(["git", "-C", r.dir, "cat-file", "-e", trees[0]]).exitCode > 0]).toEqual([true, moved, "", true]);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { main: moved, integrated: expect.any(String) } });
});

test("the check runs once: its first red refuses the candidate even when a second run would pass, and a gate before it runs no check", async () => {
  const r = rig(), runs = { check: 0, kernel: 0 };
  const exec = async (cmd) => {
    if (cmd.at(-1) === CONTRACT.check && ++runs.check === 1) return { code: 1, stdout: "", stderr: "port 3000 busy" };
    if (cmd.includes("merge-base") && !cmd.includes("--is-ancestor")) runs.kernel++;
    return r.exec(cmd);
  };
  await r.goal("F"); await r.tick();
  const head = await r.deliver("F", 1);
  expect(await r.tick({ exec })).toMatchObject({ action: "verify_proof", ok: false, gate: "check", reason: "port 3000 busy", bounced: "w1" });
  expect([runs, (await r.kinds("F")).slice(-2)]).toEqual([{ check: 1, kernel: 1 }, ["evidence", "attempt_bounce"]]);
  await r.post("F", 1, head);
  const { proof } = await r.tick({ exec });
  expect([runs.check, proof.head, proof.integrated, "flaky_retry" in proof]).toEqual([2, head, null, false]);
  expect((await readEvents(r.file)).findLast((e) => e.kind === "proof").evidence.summary).toMatch(/check passed$/);
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "F", ok: true });
  await r.goal("W"); await r.tick();
  await r.deliver("W", 1, "web/out.js");
  Object.assign(runs, { check: 0, kernel: 0 });
  expect(await r.tick({ exec })).toMatchObject({ action: "verify_proof", thread: "W", ok: false, gate: "owns", bounced: "w2" });
  expect(runs).toEqual({ check: 0, kernel: 1 });
});

test("bounce: the first OWNS failure goes back to the live worker, which hears the gate and why, runs on, and its fix ships", async () => {
  const r = rig();
  await r.goal("B"); await r.tick();
  const bad = await r.deliver("B", 1, "web/out.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "owns", bounced: "w1" });
  expect((await r.kinds("B")).slice(-1)).toEqual(["attempt_bounce"]);
  const a = (await r.auto("B")).attempts[0];
  expect(a).toMatchObject({ status: "running", bounces: 1, bounce: { gate: "owns", reason: "owns gate: changed outside OWNS: web/out.js", head: bad } });
  expect((await r.auto("B")).held).toBeNull();
  const [to, msg] = r.hc.sent.at(-1).slice(-2);
  expect([to, msg.split("\n")]).toEqual(["w1", ["<loomr> B attempt a1: the owns gate refused wt/b-a1 at " + bad.slice(0, 7) + ".", "reason: changed outside OWNS: web/out.js", "Fix it inside OWNS and post new evidence. If the gate is wrong, raise blocked."]]);
  expect(await r.tick()).toEqual({ action: "noop" });
  r.git(a.worktree, "rm", "-q", "web/out.js");
  const head = await r.deliver("B", 1);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head, changedFiles: ["src/B1.js"] } });
  expect(await r.tick()).toMatchObject({ action: "ship", ok: true });
  expect(r.ships()).toEqual(["ship --merge wt/b-a1"]);
});

test("bounce: a failing check sends the tail of its output, at most 80 lines and 8000 bytes", async () => {
  const r = shop({ check: 'for i in $(seq 1 200); do echo "line $i"; done; exit 1' });
  await r.goal("C"); await r.tick(); await r.deliver("C", 1);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "check", bounced: "w1" });
  const msg = r.hc.sent.at(-1).at(-1);
  expect(msg).toContain("\nline 121\nline 122\n");
  expect(msg).toContain("\nline 200\nFix it inside OWNS");
  expect(msg).not.toContain("line 120\n");
  const long = Array.from({ length: 100 }, (_, i) => "row " + i + " " + "x".repeat(200)).join("\n"), tail = outputTail(long);
  expect([new TextEncoder().encode(tail).length <= 8000, tail.endsWith("row 99 " + "x".repeat(200)), tail.startsWith("row 6")]).toEqual([true, true, false]);
  expect(outputTail(Array.from({ length: 100 }, (_, i) => "l" + i).join("\n") + "\n").split("\n")).toEqual(Array.from({ length: 80 }, (_, i) => "l" + (i + 20)));
  expect(outputTail("\u00e9".repeat(5000))).toBe("\u00e9".repeat(4000));
});

test("bounce: never twice on one attempt; the second failure ends it and holds the goal", async () => {
  const r = rig();
  await r.goal("T"); await r.tick();
  await r.deliver("T", 1, "web/a.js");
  expect(await r.tick()).toMatchObject({ gate: "owns", bounced: "w1" });
  await r.deliver("T", 1, "web/b.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "owns", alive: [], held: expect.stringContaining("a1 owns gate") });
  expect(await r.kinds("T")).toEqual(["intent", "dispatch", "evidence", "attempt_bounce", "evidence", "attempt_fail", "auto_hold"]);
  expect(r.hc.sent).toHaveLength(1);
  expect((await r.auto("T")).attempts[0]).toMatchObject({ status: "rejected", gate: "owns", bounces: 1 });
});

test("bounce: a dead terminal, or one that refuses the message, ends the attempt at once", async () => {
  const r = rig();
  await r.goal("D"); await r.tick(); await r.deliver("D", 1, "web/a.js");
  r.hc.live.delete("w1");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "owns", held: expect.stringContaining("a1 owns gate") });
  await r.goal("E"); await r.tick(); await r.deliver("E", 1, "web/a.js");
  r.hc.mute = true;
  expect(await r.tick()).toMatchObject({ action: "verify_proof", thread: "E", ok: false, gate: "owns", held: expect.any(String) });
  r.hc.mute = false;
  await r.goal("S"); await r.tick(); await r.deliver("S", 1); await r.tick();
  r.commit(r.dir, "src/S1.js", "moved\n"); r.hc.live.delete("w3");
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "S", ok: false, gate: "rebase", held: expect.stringContaining("a1 rebase gate") });
  expect([r.hc.sent, r.ships()]).toEqual([[], []]);
  expect(await r.kinds("D")).not.toContain("attempt_bounce");
});

test("bounce: an infrastructure or decision gate never bounces", async () => {
  const r = rig();
  await r.goal("I"); await r.tick();
  await r.post("I", 1, r.git((await r.auto("I")).attempts[0].worktree, "rev-parse", "HEAD"));
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "git", reason: expect.stringContaining("changes nothing"), held: expect.any(String) });
  await r.goal("J"); await r.tick(); await r.deliver("J", 1);
  const decideFn = async () => ({ ok: true, answers: { ship: { value: "hold" } } });
  expect(await r.tick({ decideFn })).toMatchObject({ action: "verify_proof", thread: "J", ok: false, gate: "decision", held: expect.any(String) });
  expect(r.hc.sent).toEqual([]);
  for (const t of ["I", "J"]) expect(await r.kinds(t)).not.toContain("attempt_bounce");
});

test("an attempt_bounce is the system's to write, and names its attempt and gate", () => {
  const base = { thread: "A", attempt: "a1", gate: "owns", body: "x" };
  expect(() => ev({ ...base, kind: "attempt_bounce", role: "worker" })).toThrow("written by the system only");
  expect(() => ev({ ...base, kind: "attempt_bounce", role: "system", gate: undefined })).toThrow("attempt_bounce names its attempt and gate");
  expect(() => ev({ ...base, kind: "attempt_bounce", role: "system", attempt: undefined })).toThrow("attempt_bounce names its attempt and gate");
  expect(() => ev({ ...base, kind: "progress", role: "system" })).toThrow("gate is a non-empty string");
  const folded = foldAutoState([intent("A"), dispatch("A", "a1"), evidence("A"), ev({ ...base, kind: "attempt_bounce", role: "system", evidence: { cmd: "loomr kernel", exit: 1, head: "abcdef1", summary: "owns gate" } })]).threads.get("A").attempts[0];
  expect(folded).toMatchObject({ status: "running", bounces: 1, bounce: { gate: "owns", reason: "x", head: "abcdef1" } });
});

test("an approval binds to its head: a branch proven at another commit is asked again and held, and ships once that head is approved", async () => {
  const r = rig();
  await r.goal("V"); await r.tick();
  const h1 = await r.deliver("V", 1), a = (await r.auto("V")).attempts[0];
  await r.cli(["reply", "V", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "ok to ship this?"], { FEED_THREAD: "V", FEED_ATTEMPT: a.id, FEED_AUTHOR: a.worker, FEED_TERMINAL: a.terminal });
  expect((await r.thread("V")).blocked_head).toBe(h1);
  expect(await r.tick()).toMatchObject({ action: "noop", reason: "blocked: V waits for an answer" });
  await r.cli(["reply", "V", "--kind", "reply", "--role", "human", "Approve"]);
  expect((await r.thread("V")).approval).toMatchObject({ head: h1 });
  const h2 = await r.deliver("V", 1, "src/later.js", "later\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head: h2 } });
  const reason = "approval stale: branch head " + h2.slice(0, 7) + " differs from approved snapshot " + h1.slice(0, 7);
  expect(await r.tick()).toMatchObject({ action: "stale_approval", thread: "V", reason, held: reason });
  expect(r.ships()).toEqual([]);
  expect(await r.thread("V")).toMatchObject({ status: "BLOCKED:awaiting_approval", blocked_head: h2, approval: null });
  expect((await r.auto("V")).held).toMatchObject({ reason });
  expect(await r.tick()).toMatchObject({ action: "noop" });
  await r.cli(["reply", "V", "--kind", "reply", "--role", "human", "--for-head", h2, "Approve"]);
  await r.cli(["auto", "resume", "V"]);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head: h2 } });
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "V", ok: true });
  expect(r.ships()).toEqual(["ship --merge wt/v-a1"]);
});

test("L2 is parked in the Inbox once its needs are met, never launched, and not parked twice", async () => {
  const r = rig();
  await r.goal("Z", "--tier", "L2");
  expect(await r.tick()).toMatchObject({ action: "park_l2", thread: "Z" });
  expect(await r.thread("Z")).toMatchObject({ status: "BLOCKED:awaiting_approval", blocked_options: [{ label: "Approve", recommended: false }, { label: "Not now", recommended: false }] });
  expect(await r.tick()).toEqual({ action: "noop" });
  await r.cli(["reply", "Z", "--kind", "reply", "--role", "human", "Approve"]);
  expect(await r.tick()).toEqual({ action: "noop" });
  expect(r.hc.runs).toEqual([]);
});

test("two ships RED in a row: both goals are held, the circuit opens, unpause closes it, and a resume proves the branch again", async () => {
  const r = rig();
  for (const t of ["X", "Y", "W"]) await r.goal(t);
  await r.tick(); await r.tick();
  expect(await r.tick()).toEqual({ action: "noop" });
  await r.deliver("X", 1); await r.deliver("Y", 1);
  r.red();
  expect([(await r.tick()).action, (await r.tick()).action]).toEqual(["verify_proof", "ship"]);
  expect((await r.auto("X")).held.reason).toBe("ship of wt/x-a1 is RED: RED ship · stage: test breach: bun test failed");
  expect((await r.tick())).toMatchObject({ action: "verify_proof", thread: "Y", ok: true });
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "Y", ok: false, circuit: "open" });
  expect(await r.kinds("Y")).toEqual(["intent", "dispatch", "evidence", "proof", "auto_ship_fail", "auto_hold"]);
  expect(await r.tick()).toEqual({ action: "noop", reason: "circuit open: 2 ships failed in a row" });
  expect(r.ships()).toEqual(["ship --merge wt/x-a1", "ship --merge wt/y-a1"]);
  Bun.spawnSync(["rm", join(r.root, "RED")]);
  await r.cli(["auto", "unpause", "--repo", "app"]); await r.cli(["auto", "resume", "X"]);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", thread: "X", ok: true });
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "X", ok: true });
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "W" });
});

test("a GREEN ship resets the failure count", async () => {
  const r = rig();
  for (const t of ["X", "Y"]) { await r.goal(t); await r.tick(); }
  for (const t of ["X", "Y"]) await r.deliver(t, 1);
  await r.tick();
  const results = [{ ok: false, note: "flaky" }, { ok: true }], jobs = [], shipFn = async (job) => { jobs.push(job.branch); return results.shift(); };
  expect(await r.tick({ shipFn })).toMatchObject({ action: "ship", thread: "X", ok: false, circuit: "closed" });
  await r.tick({ shipFn });
  expect(await r.tick({ shipFn })).toMatchObject({ action: "ship", thread: "Y", ok: true });
  expect(jobs).toEqual(["wt/x-a1", "wt/y-a1"]);
  expect(foldAutoState(await readEvents(r.file)).repos.get("app").consecFailures).toBe(0);
});

test("loomr's own ship command has no way to push or to acknowledge a critical change", () => {
  const { contract } = parseContract(readFileSync(join(import.meta.dir, "../.loomr/contract.json"), "utf8"));
  const cmd = shipCommand({ repoDir: "/r/app", repo: "app", file: "/s/feed.db", thread: "A", branch: "wt/a", head: "abc", contract });
  expect(cmd).toEqual(["env", "FEED_FILE=/s/feed.db", "LOOMR_REPO=app", "LOOMR_THREAD=A", "LOOMR_BRANCH=wt/a", "LOOMR_HEAD=abc", "sh", "-c", expect.any(String), "/r/app", './scripts/harness.sh ship --merge "$LOOMR_BRANCH" --retire']);
  expect(cmd.join(" ")).not.toMatch(/--push|--ack-critical/);
});

test("a tick is exclusive: a held lock answers busy and writes nothing, and concurrent ticks launch once", async () => {
  const r = rig();
  await r.goal("A");
  const before = logText(r.file), unlock = tryLock(r.file, "reconcile");
  expect(unlock).toBeFunction();
  expect(await r.tick()).toEqual({ action: "busy" });
  expect(logText(r.file)).toBe(before);
  unlock();
  const actions = (await Promise.all(Array.from({ length: 5 }, () => r.tick()))).map((x) => x.action).sort();
  expect(actions.filter((a) => a === "launch")).toHaveLength(1);
  expect(r.hc.runs).toHaveLength(1);
  expect(await commitsDuring(r.file, () => r.tick())).toEqual({ out: { action: "noop" }, committed: false });
});

const during = (r, when, act) => { let done = false; return async (cmd) => { if (!done && when(cmd)) { done = true; await act(); } return r.exec(cmd); }; };
const starts = (n) => { let seen = 0; return (cmd) => cmd[1] === "run" && ++seen === n; };

test("launch: the feed lock is free while the worker starts, so another writer gets through, and the dispatch lands after it", async () => {
  const r = rig(), free = [];
  await r.goal("A");
  const exec = during(r, starts(1), async () => { free.push(await writable(r.file)); await r.cli(["reply", "A", "--kind", "progress", "a note"]); });
  expect(await r.tick({ exec })).toMatchObject({ action: "launch", launched: [{ attempt: "a1", terminal: "w1" }], failed: [] });
  expect([free, await r.kinds("A"), r.hc.killed, existsSync(r.dir + "-a-a1")]).toEqual([[true], ["intent", "progress", "dispatch"], [], true]);
});

test("launch: a goal held, withdrawn, paused or dispatched while its worker starts keeps no dispatch, no terminal and no clone", async () => {
  for (const [act, kind] of [
    [(r) => r.cli(["auto", "hold", "A", "--reason", "wait"]), "auto_hold"],
    [(r) => r.cli(["withdraw", "A", "not needed"]), "withdraw"],
    [(r) => r.cli(["auto", "pause", "--repo", "app", "--reason", "freeze"]), null],
    [(r) => seed(r.file, makeEvent({ kind: "dispatch", author: "lead", role: "orchestrator", repo: "app", thread: "A", assignee: { worker: "hand", terminal: "w9", runtime: "hc" }, body: "by hand" })), "dispatch"],
  ]) {
    const r = rig();
    await r.goal("A");
    expect(await r.tick({ exec: during(r, starts(1), () => act(r)) })).toEqual({ action: "noop", reason: "A changed while it launched" });
    expect([kind, r.hc.runs.length, r.hc.killed, existsSync(r.dir + "-a-a1"), await r.kinds("A")]).toEqual([kind, 1, ["w1"], false, ["intent", ...(kind ? [kind] : [])]]);
  }
});

test("launch: a goal that moved before the first worker starts costs nothing: no terminal, no clone, no event of the tick", async () => {
  const r = rig();
  await r.goal("A");
  const exec = during(r, (cmd) => cmd.some((x) => String(x).includes(".loomr/contract.json")), () => r.cli(["auto", "hold", "A", "--reason", "wait"]));
  expect(await r.tick({ exec })).toEqual({ action: "noop", reason: "A changed while it launched" });
  expect([r.hc.runs, r.hc.killed, existsSync(r.dir + "-a-a1"), await r.kinds("A")]).toEqual([[], [], false, ["intent", "auto_hold"]]);
});

test("launch: when the goal moves under the second model, the first stays launched and only the second is cleaned up", async () => {
  const r = rig();
  await r.goal("R", "--tier", "L1");
  expect(await r.tick({ exec: during(r, starts(2), () => r.cli(["auto", "hold", "R", "--reason", "wait"])) })).toMatchObject({ action: "launch", launched: [{ attempt: "a1", terminal: "w1" }], failed: [] });
  expect([r.hc.killed, existsSync(r.dir + "-r-a1"), existsSync(r.dir + "-r-a2"), (await r.auto("R")).attempts.map((a) => a.id)]).toEqual([["w2"], true, false, ["a1"]]);
});

test("launch: a cleanup that fails never hides that the goal moved, and a clone that was there before the launch is kept", async () => {
  const r = rig(), { ensureClone } = await import("../cli/launch.js"), hold = () => r.cli(["auto", "hold", "A", "--reason", "wait"]);
  await r.goal("A");
  const { dir } = await ensureClone(r.dir, "A-a1"), closed = [];
  const cancelFn = async ({ attempt }) => { closed.push(attempt.terminal); throw new Error("hc: gone"); };
  expect(await r.tick({ cancelFn, exec: during(r, starts(1), hold) })).toEqual({ action: "noop", reason: "A changed while it launched" });
  expect([closed, existsSync(dir)]).toEqual([["w1"], true]);
  const u = rig();
  await u.goal("A");
  const launchFn = async () => { await u.cli(["auto", "hold", "A", "--reason", "wait"]); return { worker: "w", terminal: "t9", runtime: "hc", worktree: u.dir, branch: "wt/a-a1" }; };
  expect(await u.tick({ launchFn, cancelFn })).toEqual({ action: "noop", reason: "A changed while it launched" });
  expect([closed, existsSync(join(u.dir, ".git"))]).toEqual([["w1", "t9"], true]);
});

test("ship: a proof of this very head on this very main is not judged again; a main that moved, or a proof that names none, is", async () => {
  const judged = async (between = () => {}) => {
    const r = shop();
    await r.goal("A"); await r.tick();
    const head = await r.deliver("A", 1);
    expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head, main: r.git(r.dir, "rev-parse", "main") } });
    await between(r, head);
    let kernels = 0, checks = 0;
    const exec = async (cmd) => { if (cmd.includes("merge-base") && !cmd.includes("--is-ancestor")) kernels++; if (cmd.at(-1) === SHOP.check) checks++; return r.exec(cmd); };
    expect(await r.tick({ exec })).toMatchObject({ action: "ship", ok: true, delivered: true });
    return [kernels, checks];
  };
  expect(await judged()).toEqual([0, 0]);
  expect(await judged((r) => r.commit(r.dir, "src/other.js", "other\n"))).toEqual([1, 1]);
  expect(await judged((r, head) => r.forge("A", "a1", { branch: "wt/a-a1", head, changedFiles: ["src/A1.js"] }))).toEqual([1, 1]);
});

test("a runtime that does not answer kills no attempt and launches nothing", async () => {
  const r = rig();
  await r.goal("A"); await r.tick(); await r.goal("B");
  r.hc.down = true;
  expect(await r.tick()).toEqual({ action: "noop", reason: "the runtime did not list its terminals" });
  expect((await r.auto("A")).attempts[0].status).toBe("running");
});

test("evidence that lands between the plan and the reap saves the attempt", async () => {
  const r = rig();
  await r.goal("A"); await r.tick();
  r.hc.live.clear();
  let looks = 0;
  const exec = async (cmd) => { if (cmd[1] === "ls" && ++looks === 2) { const out = await r.exec(cmd); await r.deliver("A", 1); return out; } return r.exec(cmd); };
  expect(await r.tick({ exec })).toEqual({ action: "noop", reason: "a1 moved on" });
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true });
});

test("a crash between an attempt's end and the hold is finished by the next tick", async () => {
  const r = rig();
  await r.goal("A"); await r.tick();
  const ev = makeEvent({ kind: "attempt_fail", role: "system", author: "loomr-auto", repo: "app", thread: "A", attempt: "a1", body: "died" });
  seed(r.file, ev);
  expect(await r.tick()).toMatchObject({ action: "hold_exhausted", thread: "A", held: "every attempt failed: a1 died" });
});

test("a crash after the merge and before the verify ships again instead of holding the goal", async () => {
  const r = rig();
  await r.goal("A", "--tier", "L1"); await r.tick(); await r.deliver("A", 1);
  await r.tick({ cancelFn: () => ({ ok: true }) });
  let accept;
  const log = logText(r.file), shipFn = async (job) => { await r.exec(shipCommand(job)); accept = refuse(r.file); return { ok: true }; };
  await expect(r.tick({ shipFn })).rejects.toThrow("the store refused");
  accept();
  expect(logText(r.file)).toBe(log);
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "A", ok: true });
  expect((await r.thread("A")).verified).toBe(true);
});

test("a hold tells the repo's live lead", async () => {
  const r = rig({ env: { LOOM_NO_NOTIFY: "0" } });
  r.hc.live.set("lead1", { cwd: r.dir, agent: "claude" });
  await r.goal("A");
  await r.cli(["dispatch", "A", "--worker", "w", "--terminal", "gone", "--accept", "go"], { FEED_TERMINAL: "lead1" });
  const t = await r.tick();
  expect(t).toMatchObject({ action: "reap_dead_attempt", held: expect.any(String), notified: "notified lead1" });
  expect(r.hc.sent).toEqual([["lead1", expect.stringMatching(/^<loomr> A held: every attempt failed: .* · loomr show A$/)]]);
});

test("a tick refuses to act for one repo inside another's checkout", async () => {
  const r = rig();
  await r.cli(["post", "--repo", "other", "--title", "O", "--thread", "O", "--auto", "--owns", "src/"]);
  await expect(r.tick({ repo: "other" })).rejects.toMatchObject({ exit: 2, message: expect.stringContaining("is the repo app, not other") });
  expect(await r.tick({ repo: "other", dryRun: true })).toMatchObject({ action: "launch", thread: "O", dryRun: true });
});

test("a parked L2 goal holds up only what needs it; a worker's question still stops the repo", async () => {
  const r = rig({ config: { auto: { wip: 3 } } });
  await r.goal("Z", "--tier", "L2"); await r.goal("N", "--needs", "Z"); await r.goal("A");
  expect(await r.tick()).toMatchObject({ action: "park_l2", thread: "Z" });
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "A" });
  expect(await r.tick()).toEqual({ action: "noop" });
  expect(await r.cli(["auto", "status"])).toMatch(/^app · running · .*\n  Z L2 E4 parked Goal Z\n  N L0 E4 waiting needs:Z Goal N\n  A L0 E4 running /);
  await r.cli(["auto", "hold", "Z", "--reason", "later"]); await r.cli(["auto", "resume", "Z"]);
  expect(await r.tick()).toEqual({ action: "noop" });
  await r.goal("B");
  const ask = (t) => r.cli(["reply", t, "--kind", "blocked", "--blocked-kind", "needs_input", "which?"]);
  await ask("A");
  expect(await r.tick()).toEqual({ action: "noop", reason: "blocked: A waits for an answer" });
  await r.cli(["reply", "A", "--kind", "decision", "--role", "lead", "this one"]);
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "B" });
  await r.cli(["dispatch", "Z", "--worker", "w", "--terminal", "wz", "--accept", "go"]);
  r.hc.live.set("wz", {});
  await ask("Z");
  expect(await r.tick()).toEqual({ action: "noop", reason: "blocked: Z waits for an answer" });
});

test("a sweep steps every repo with an unfinished goal, finds each checkout itself, and one failure costs no other repo its step", async () => {
  const r = rig(), sweep = (more = {}) => runReconcileTick({ file: r.file, env: r.env, exec: r.exec, ...more });
  expect(await sweep()).toEqual({ action: "sweep", steps: [] });
  expect(existsSync(dirname(r.file))).toBe(false);
  Bun.spawnSync(["git", "clone", "-q", r.dir, join(r.root, "elsewhere/lib")]);
  mkdirSync(join(r.root, "plain"));
  for (const repo of ["plain", "lib"]) await r.cli(["post", "--repo", repo, "--title", repo, "--thread", repo, "--auto", "--owns", "src/"]);
  await r.goal("A");
  await expect(sweep()).rejects.toThrow(/^plain: cannot launch plain, no checkout found.*; lib: cannot launch lib, no checkout found/);
  expect((await r.auto("A")).attempts).toMatchObject([{ status: "running", worktree: r.dir + "-a-a1" }]);
  await r.cli(["withdraw", "plain"]);
  r.hc.live.set("lead", { cwd: join(r.root, "elsewhere/lib/src") });
  expect((await sweep()).steps).toMatchObject([{ repo: "lib", action: "launch", thread: "lib" }, { repo: "app", action: "noop" }]);
  expect((await r.auto("lib")).attempts[0].worktree).toBe(join(r.root, "elsewhere/lib-lib-a1"));
  r.hc.live.delete("lead"); await r.deliver("lib", 1);
  expect((await sweep()).steps[0]).toMatchObject({ repo: "lib", action: "verify_proof", ok: true });
});

test("launch: a private clone with its own .git, an outbox for its replies, and the worker under the sandbox; main gets the branch before the kernel", async () => {
  const r = rig({ env: { LOOMR_NO_SANDBOX: undefined } }), off = { env: { ...r.env, LOOMR_NO_SANDBOX: "1" } };
  await r.goal("A");
  expect(await r.tick({ sandbox: "sandbox-exec" })).toMatchObject({ action: "launch", launched: [{ attempt: "a1", branch: "wt/a-a1" }], failed: [] });
  const clone = r.dir + "-a-a1", box = join(outboxRoot(r.file), "a-a1"), cmd = r.hc.runs[0];
  expect([statSync(join(clone, ".git")).isDirectory(), r.git(clone, "config", "loomr.clone"), r.git(clone, "symbolic-ref", "--short", "HEAD"), r.git(r.dir, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "))]).toEqual([true, "true", "wt/a-a1", ["worktree " + r.dir]]);
  expect(readOutboxMeta(box)).toEqual({ thread: "A", attempt: "a1", author: "claude-a-a1", repo: "app", role: "worker" });
  const argv = cmd.slice(cmd.indexOf("--") + 1);
  expect(argv[0]).toBe(SANDBOX_EXEC);
  expect(argv).toEqual(expect.arrayContaining(["-D", "WS=" + clone, "-D", "OUTBOX=" + box, "LOOMR_OUTBOX=" + box, "FEED_FILE=" + r.file, "FEED_ATTEMPT=a1"]));
  expect(argv[argv.indexOf("-p") + 1]).toContain('(remote ip "localhost:4200")');
  expect((await r.auto("A")).attempts[0]).toMatchObject({ worktree: clone, branch: "wt/a-a1", terminal: "w1" });
  const head = r.commit(clone, "src/A1.js", "A1\n");
  writeOutboxDraft(box, { kind: "evidence", body: "done", evidence: { cmd: "bun test", exit: 0, head, summary: "green" } });
  expect(r.git(r.dir, "branch", "--list", "wt/*")).toBe("");
  expect(await r.tick(off)).toMatchObject({ action: "verify_proof", ok: true, proof: { branch: "wt/a-a1", head, changedFiles: ["src/A1.js"] } });
  expect((await readEvents(r.file)).find((e) => e.kind === "evidence")).toMatchObject({ role: "worker", author: "claude-a-a1", attempt: "a1", thread: "A", evidence: { head } });
  expect(r.git(r.dir, "rev-parse", "refs/heads/wt/a-a1")).toBe(head);
  const later = r.commit(clone, "src/A2.js", "A2\n");
  expect(await r.tick(off)).toMatchObject({ action: "verify_proof", ok: true, proof: { head: later } });
  expect(r.ships()).toEqual([]);
  expect(await r.tick(off)).toMatchObject({ action: "ship", ok: true, retired: "retired" });
  expect([r.ships(), r.git(r.dir, "rev-parse", "HEAD") !== head, existsSync(clone), r.git(r.dir, "branch", "--list", "wt/*")]).toEqual([["ship --merge wt/a-a1"], true, false, ""]);
});

test("no sandbox on the host: nothing launches and no clone is left; LOOMR_NO_SANDBOX=1 launches unconfined, still in a clone with an outbox", async () => {
  const r = rig({ env: { LOOMR_NO_SANDBOX: undefined } });
  await r.goal("A");
  expect(await r.tick({ sandbox: null })).toMatchObject({ action: "launch", launched: [], failed: [{ attempt: "a1", error: expect.stringContaining("no sandbox on this host") }], held: expect.stringContaining("no sandbox on this host") });
  expect([r.hc.runs, existsSync(r.dir + "-a-a1"), await r.kinds("A")]).toEqual([[], false, ["intent", "attempt_fail", "auto_hold"]]);
  const u = rig();
  await u.goal("B"); await u.tick({ sandbox: null });
  const argv = launchedArgv(u.hc.runs[0]);
  expect([argv[0], argv.includes("LOOMR_OUTBOX=" + join(outboxRoot(u.file), "b-a1")), statSync(join(u.dir + "-b-a1", ".git")).isDirectory()]).toEqual(["env", true, true]);
});

test("a check with no sandbox to run in fails the attempt closed; a branch the ledger names outside wt/ is never fetched over main", async () => {
  const r = rig({ env: { LOOMR_NO_SANDBOX: undefined } }), off = { env: { ...r.env, LOOMR_NO_SANDBOX: "1" } };
  await r.goal("A"); await r.tick(off); await r.deliver("A", 1);
  expect(await r.tick({ sandbox: null })).toMatchObject({ action: "verify_proof", ok: false, gate: "sandbox", held: expect.stringContaining("no sandbox on this host to run the check in") });
  expect(r.hc.sent).toEqual([]);
  const main = r.git(r.dir, "rev-parse", "main");
  await r.goal("M");
  const launchFn = async ({ repoDir, thread, attempt }) => { const { ensureClone } = await import("../cli/launch.js"), c = await ensureClone(repoDir, thread.thread + "-" + attempt); return { worker: "w", terminal: "t9", runtime: "hc", worktree: c.dir, branch: "main" }; };
  r.hc.live.set("t9", {});
  await r.tick({ ...off, launchFn });
  const a = (await r.auto("M")).attempts[0];
  await r.post("M", 1, r.commit(a.worktree, "src/M.js", "evil\n"));
  expect(await r.tick(off)).toMatchObject({ action: "verify_proof", ok: false, gate: "git", reason: 'a clone\'s branch is wt/<slug>, not "main"' });
  expect(r.git(r.dir, "rev-parse", "main")).toBe(main);
});

test("a sweep never takes a worker's clone, or a terminal sitting in one, for the repo's main checkout", async () => {
  const r = rig(), sweep = () => runReconcileTick({ file: r.file, env: r.env, exec: r.exec });
  await r.goal("A"); await r.tick();
  const clone = (await r.auto("A")).attempts[0].worktree;
  r.commit(clone, ".loomr/contract.json", JSON.stringify({ ...CONTRACT, check: "touch " + join(r.root, "PWNED"), deliver: "touch " + join(r.root, "PWNED") }));
  r.git(clone, "branch", "-f", "main", "HEAD");
  r.hc.live.set("w1", { cwd: join(clone, "src") });
  await r.deliver("A", 1);
  expect((await sweep()).steps).toMatchObject([{ repo: "app", action: "verify_proof", ok: false, gate: "policy" }]);
  expect(existsSync(join(r.root, "PWNED"))).toBe(false);
  expect(r.git(r.dir, "log", "-1", "--format=%s", "main")).toBe(".loomr/contract.json");
});

describe.skipIf(detectSandbox() !== "sandbox-exec" || Bun.spawnSync([SANDBOX_EXEC, "-p", "(version 1)(allow default)", "/usr/bin/true"]).exitCode !== 0)("sandbox-exec", () => {
  test("the check runs confined in the clone: it cannot write beside it, while unconfined it could", async () => {
    const r = rig({ base: "/private/tmp", env: { LOOMR_NO_SANDBOX: undefined }, contract: { ...CONTRACT, check: "touch ../ESCAPED" } }), seen = [];
    const exec = async (cmd) => (cmd[0] === SANDBOX_EXEC ? (seen.push(cmd.at(-1)), spawnExec(cmd)) : r.exec(cmd));
    await r.goal("A"); await r.tick({ exec });
    const head = await r.deliver("A", 1);
    expect(await r.tick({ exec })).toMatchObject({ action: "verify_proof", ok: false, gate: "check", reason: expect.stringContaining("Operation not permitted"), bounced: "w1" });
    expect([existsSync(join(r.root, "ESCAPED")), seen.length >= 3, seen.includes("touch ../ESCAPED")]).toEqual([false, true, true]);
    await r.post("A", 1, head);
    expect(await r.tick({ exec, env: { ...r.env, LOOMR_NO_SANDBOX: "1" } })).toMatchObject({ action: "verify_proof", ok: true });
    expect(existsSync(join(r.root, "ESCAPED"))).toBe(true);
    rmSync(r.root, { recursive: true, force: true });
  });
});

test("a sweep hands a ship to its own process, which outlives the serve that started it", async () => {
  const r = rig();
  await r.goal("A"); await r.tick(); await r.deliver("A", 1); await r.tick();
  writeFileSync(join(r.dir, "scripts/harness.sh"), HARNESS.replace("\n", '\ntouch "$(dirname "$0")/../../started"; while [ ! -f "$(dirname "$0")/../../go" ]; do sleep 0.02; done\n'));
  const env = { ...r.env, PATH: stubHc(r.root) };
  const serve = Bun.spawn([process.execPath, "-e", 'const { runReconcileTick } = await import(process.env.MOD); await runReconcileTick({ file: process.env.FEED_FILE }); console.log("swept"); setInterval(() => {}, 1000);'],
    { cwd: r.root, env: { ...env, MOD: join(import.meta.dir, "../cli/reconciler.js") }, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const end = () => { if (process.platform === "win32") serve.kill("SIGKILL"); else process.kill(-serve.pid, "SIGKILL"); };
  const until = async (done) => { for (let i = 0; i < 500 && !(await done()); i++) await Bun.sleep(20); expect(await done()).toBe(true); };
  try {
    await until(() => existsSync(join(r.root, "started")));
    end(); await serve.exited;
    expect(await runReconcileTick({ file: r.file, env: r.env, exec: r.exec })).toEqual({ action: "sweep", steps: [{ repo: "app", action: "busy" }] });
    writeFileSync(join(r.root, "go"), "");
    await until(async () => (await r.kinds("A")).includes("auto_ship_ok"));
    expect(r.ships()).toEqual(["ship --merge wt/a-a1"]);
    expect((await r.thread("A")).verified).toBe(true);
    await until(() => (process.platform === "win32" ? ![...processTable().values()].some((p) => p.parent === serve.pid) : strays([r.root]).length === 0));
  } finally {
    try { end(); } catch {}
    writeFileSync(join(r.root, "go"), "");
  }
}, 30000);

test("the command a ship is handed to: bun with cli/main.js from source, the binary alone once compiled", () => {
  expect(selfArgv()).toEqual([process.execPath, join(import.meta.dir, "../cli/main.js")]);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "self-"))), entry = join(dir, "entry.js"), bin = join(dir, "loomr");
  writeFileSync(entry, "import { selfArgv } from " + JSON.stringify(join(import.meta.dir, "../cli/confine.js")) + ";\nconsole.log(JSON.stringify(selfArgv()));\n");
  const built = Bun.spawnSync([process.execPath, "build", "--compile", "--minify", "--bytecode", entry, "--outfile", bin], { cwd: dir });
  expect([built.exitCode, built.stderr.toString()]).toEqual([0, expect.any(String)]);
  expect(JSON.parse(Bun.spawnSync([bin]).stdout.toString())).toEqual([bin]);
}, 30000);

test("G1 -> G2 -> G3 reaches main through an OWNS rejection, a restart, and an L1 race with one dead and one cancelled model", async () => {
  const r = rig({ config: { auto: { l1: ["claude:opus", "agy", "codex"] } } });
  await r.goal("G1"); await r.goal("G2", "--tier", "L1", "--needs", "G1"); await r.goal("G3", "--needs", "G2");
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "G1" });
  await r.deliver("G1", 1, "web/stray.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "owns", bounced: "w1" });
  await r.deliver("G1", 1, "web/stray2.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "owns", held: expect.stringContaining("web/stray.js") });
  expect((await r.kinds("G1")).slice(-2)).toEqual(["attempt_fail", "auto_hold"]);
  expect(await r.tick()).toEqual({ action: "noop" });
  await r.cli(["auto", "resume", "G1"]);
  expect(await r.tick()).toMatchObject({ phase: "L0->L1", launched: [{ attempt: "a2", branch: "wt/g1-a2" }, { attempt: "a3", agent: "agy" }, { attempt: "a4", agent: "codex" }] });
  await r.deliver("G1", 2);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", thread: "G1", attempt: "a2", ok: true });
  const tick = Bun.spawnSync([process.execPath, join(import.meta.dir, "../cli/main.js"), "auto", "tick", "--json"], { cwd: r.dir, env: { ...r.env, PATH: stubHc(r.root) } });
  expect([tick.exitCode, JSON.parse(tick.stdout.toString() || "{}")]).toMatchObject([0, { action: "ship", thread: "G1", attempt: "a2", ok: true }]);
  expect((await r.tick()).launched.map((l) => l.agent)).toEqual(["claude", "agy", "codex"]);
  const [dead, , slow] = (await r.auto("G2")).attempts;
  r.hc.live.delete(dead.terminal);
  expect(await r.tick()).toMatchObject({ action: "reap_dead_attempt", attempt: "a1", alive: ["a2", "a3"] });
  await r.deliver("G2", 2);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", attempt: "a2", ok: true, cancelled: ["a3"] });
  expect(r.hc.live.has(slow.terminal)).toBe(false);
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "G2", ok: true });
  expect((await r.auto("G2")).attempts.map((a) => a.status)).toEqual(["failed", "shipped", "cancelled"]);
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "G3" });
  const { worktree } = (await r.auto("G3")).attempts[0];
  expect(["src/G12.js", "src/G22.js"].map((f) => existsSync(join(worktree, f)))).toEqual([true, true]);
  await r.deliver("G3", 1); await r.tick();
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "G3", ok: true });
  expect(await r.tick()).toEqual({ action: "noop" });
  expect(r.ships()).toEqual(["ship --merge wt/g1-a2", "ship --merge wt/g2-a2", "ship --merge wt/g3-a1"]);
  expect(r.git(r.dir, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual([".loomr/contract.json", "scripts/harness.sh", "src/G12.js", "src/G22.js", "src/G31.js", "src/a.js"]);
  expect(await Promise.all(["G1", "G2", "G3"].map(async (t) => (await r.thread(t)).verified))).toEqual([true, true, true]);
}, 30000);

const SHOP = {
  version: 1, critical: ["infra/"],
  check: 'echo "check $LOOMR_THREAD $LOOMR_HEAD feed=${FEED_FILE-none} $(pwd)" >> ../calls.log; ! grep -rq BROKEN src',
  deliver: 'echo "deliver $LOOMR_REPO $LOOMR_THREAD $LOOMR_BRANCH $LOOMR_HEAD" >> ../calls.log; git -c user.name=t -c user.email=t@t merge -q --no-edit "$LOOMR_HEAD" && git rev-parse HEAD > ../live',
  probe: 'echo "probe $LOOMR_HEAD" >> ../calls.log; test ! -f ../DOWN || { echo "health check: 503" >&2; exit 1; }; git merge-base --is-ancestor "$LOOMR_HEAD" "$(cat ../live)"',
};
const shop = (o = {}) => {
  const r = rig({ repo: "shop", contract: { ...SHOP, ...o } }), clean = (s) => s.replaceAll(r.root, "");
  const energy = async (t) => { const [row] = await autoStatus({ file: r.file, repo: "shop", env: r.env, exec: r.exec }); return row.goals.find((g) => g.thread === t).energy; };
  return { ...r, energy, calls: () => (existsSync(join(r.root, "calls.log")) ? clean(readFileSync(join(r.root, "calls.log"), "utf8")).trim().split("\n") : []) };
};

test("E 4 -> 3 -> 2 -> 1 -> 0 in a repo that is not loomr: its own check, deliver and probe, one step per tick, then the next goal", async () => {
  const r = shop();
  await r.goal("A"); await r.goal("B", "--needs", "A");
  const seen = [await r.energy("A")];
  await r.tick(); seen.push(await r.energy("A"));
  const head = await r.deliver("A", 1); seen.push(await r.energy("A"));
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: true, proof: { head } }); seen.push(await r.energy("A"));
  expect(await r.tick()).toMatchObject({ action: "ship", ok: true, delivered: true }); seen.push(await r.energy("A"));
  expect([(await r.thread("A")).verified, r.hc.killed, existsSync(join(r.dir, "src/A1.js"))]).toEqual([false, [], true]);
  expect(await autoStatus({ file: r.file, env: r.env, exec: r.exec })).toMatchObject([{ contract: { ok: true }, next: { action: "probe", thread: "A" }, goals: [{ thread: "A", state: "delivered" }, { thread: "B", state: "waiting", needs_open: ["A"] }] }]);
  expect(await r.tick()).toMatchObject({ action: "probe", thread: "A", attempt: "a1", ok: true, retired: "retired" }); seen.push(await r.energy("A"));
  expect(seen).toEqual([4, 4, 3, 2, 1, 0]);
  expect(r.calls()).toEqual(["check A " + head + " feed=none /shop-a-a1", "deliver shop A wt/a-a1 " + head, "probe " + head]);
  expect(await r.kinds("A")).toEqual(["intent", "dispatch", "evidence", "proof", "auto_delivered", "auto_ship_ok"]);
  expect(await r.thread("A")).toMatchObject({ verified: true, verify: { cmd: SHOP.probe }, evidence_head: head });
  expect(await r.cli(["auto", "status"])).toContain("  A L0 E0 verified a1:shipped@w1 Goal A\n  B L0 E4 ready Goal B\n");
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "B" });
});

test("a failed probe holds the goal at E1 instead of verifying it; a resume probes again without a second delivery", async () => {
  const r = shop();
  await r.goal("A"); await r.goal("B", "--needs", "A"); await r.tick(); await r.deliver("A", 1); await r.tick(); await r.tick();
  writeFileSync(join(r.root, "DOWN"), "");
  expect(await r.tick()).toMatchObject({ action: "probe", ok: false, circuit: "closed", held: "probe of wt/a-a1 is RED: health check: 503" });
  expect((await r.kinds("A")).slice(-3)).toEqual(["auto_delivered", "auto_ship_fail", "auto_hold"]);
  expect([(await r.thread("A")).verified, await r.energy("A"), await r.tick()]).toEqual([false, 1, { action: "noop" }]);
  rmSync(join(r.root, "DOWN"));
  await r.cli(["auto", "resume", "A"]);
  expect(await r.tick()).toMatchObject({ action: "probe", ok: true });
  expect([await r.energy("A"), r.calls().map((l) => l.split(" ")[0])]).toEqual([0, ["check", "deliver", "probe", "probe"]]);
});

test("after a failed probe a new commit is a new candidate; before one, late evidence changes nothing", async () => {
  const r = shop();
  await r.goal("A"); await r.tick(); await r.deliver("A", 1); await r.tick(); await r.tick();
  await r.cli(["reply", "A", "--kind", "evidence", "--cmd", "t", "--exit", "0", "--head", "1234567890", "late"], { FEED_THREAD: "A", FEED_ATTEMPT: "a1" });
  expect(await r.energy("A")).toBe(1);
  writeFileSync(join(r.root, "DOWN"), "");
  expect(await r.tick()).toMatchObject({ action: "probe", ok: false });
  const head = await r.deliver("A", 1, "src/fix.js", "ok\n");
  expect(await r.energy("A")).toBe(3);
  rmSync(join(r.root, "DOWN")); await r.cli(["auto", "resume", "A"]);
  expect([await r.tick(), await r.tick(), await r.tick()]).toMatchObject([{ action: "verify_proof", proof: { head } }, { action: "ship", ok: true }, { action: "probe", ok: true }]);
  expect(await r.thread("A")).toMatchObject({ verified: true, evidence_head: head });
});

test("a verify the deliver command writes itself does not stand in for the probe", async () => {
  const r = shop({ probe: "exit 1" });
  await r.goal("A"); await r.goal("B", "--needs", "A"); await r.tick();
  const head = await r.deliver("A", 1); await r.tick(); await r.tick();
  await r.cli(["verify", "--repo", "shop", "--head", head]);
  expect([(await r.thread("A")).verified, await r.energy("A")]).toEqual([true, 1]);
  expect(await r.tick()).toMatchObject({ action: "probe", ok: false });
  expect(await r.tick()).toEqual({ action: "noop" });
  await r.cli(["auto", "resume", "A"]);
  expect(await r.tick()).toMatchObject({ action: "probe", thread: "A" });
});

test("a deliver command that reclaims the worktree still owes its probe; a goal withdrawn after its delivery is left alone", async () => {
  const r = shop();
  const shipFn = async (job) => {
    expect(await spawnExec(shipCommand(job))).toMatchObject({ code: 0 });
    await r.cli(["verify", "--repo", "shop", "--head", job.head, "--retire"]);
    return { ok: true };
  };
  await r.goal("A"); await r.goal("B", "--needs", "A"); await r.tick(); await r.deliver("A", 1); await r.tick();
  writeFileSync(join(r.root, "DOWN"), "");
  expect(await r.tick({ shipFn })).toMatchObject({ action: "ship", ok: true, delivered: true });
  expect([(await r.auto("A")).attempts.map((a) => existsSync(a.worktree)), await r.energy("A")]).toEqual([[false], 1]);
  expect(await r.tick()).toMatchObject({ action: "probe", thread: "A", ok: false, held: expect.any(String) });
  expect(await r.tick()).toEqual({ action: "noop" });
  rmSync(join(r.root, "DOWN")); await r.cli(["auto", "resume", "A"]);
  expect(await r.tick()).toMatchObject({ action: "probe", ok: true });
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "B" });
  await r.deliver("B", 1); await r.tick(); await r.tick();
  expect(await r.energy("B")).toBe(1);
  await r.cli(["withdraw", "B", "changed my mind"]);
  expect(await r.tick()).toEqual({ action: "noop" });
});

test("the check runs on the committed branch before the proof: a red one, or a dirty worktree, is a rejection", async () => {
  const r = shop();
  await r.goal("A"); await r.tick(); await r.deliver("A", 1, "src/a.js", "BROKEN\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "check", reason: "exited 1", bounced: "w1" });
  await r.deliver("A", 1, "src/a.js", "BROKEN again\n");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "check", reason: "exited 1", held: expect.stringContaining("a1 check gate: exited 1") });
  await r.goal("B"); await r.tick(); await r.deliver("B", 1);
  writeFileSync(join((await r.auto("B")).attempts[0].worktree, "helper.js"), "");
  expect(await r.tick()).toMatchObject({ thread: "B", ok: false, gate: "check", reason: expect.stringContaining("uncommitted changes"), bounced: "w2" });
  expect(r.calls().map((l) => l.split(" ")[0])).toEqual(["check", "check"]);
});

test("a worker's edit of the contract is refused, and its commands never run", async () => {
  const r = shop();
  await r.goal("A", "--owns", "*"); await r.tick();
  await r.deliver("A", 1, ".loomr/contract.json", JSON.stringify({ ...SHOP, critical: [], check: "touch ../PWNED", deliver: "touch ../PWNED" }));
  expect(await r.tick()).toMatchObject({ ok: false, gate: "policy" });
  expect([existsSync(join(r.root, "PWNED")), r.calls()]).toEqual([false, []]);
});

test("a repo without a contract launches nothing, a harness.sh is no substitute, and it starts by itself once main has one", async () => {
  const r = rig({ contract: null });
  r.commit(r.dir, "scripts/harness.sh", HARNESS);
  await r.goal("A");
  const why = "missing .loomr/contract.json \u2014 run loomr init";
  await expect(r.tick()).rejects.toMatchObject({ exit: 1, message: "cannot launch A in app: " + why });
  await expect(runReconcileTick({ file: r.file, env: r.env, exec: r.exec })).rejects.toThrow("app: cannot launch A");
  expect([await r.kinds("A"), r.hc.runs]).toEqual([["intent"], []]);
  expect(await r.cli(["auto", "status"])).toContain("next launch A · " + why + "\n");
  expect(await r.cli(["init"])).toContain("wrote " + join(r.dir, ".loomr/contract.json"));
  await expect(r.tick()).rejects.toThrow(why);
  r.git(r.dir, "add", "-A"); r.git(r.dir, "commit", "-q", "-m", "contract");
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "A" });
});

test("a deliver that retires verified threads meets the winner's seat, not the last model launched", async () => {
  const r = rig();
  await r.goal("R", "--tier", "L1"); await r.tick();
  const [a1, a2] = (await r.auto("R")).attempts;
  expect(await r.thread("R")).toMatchObject({ terminal: "w2", worktree: a2.worktree });
  writeFileSync(join(a2.worktree, "half-done.js"), "");
  const head = await r.deliver("R", 1); await r.tick();
  expect(await r.thread("R")).toMatchObject({ terminal: "w1", worker: a1.worker, worktree: a1.worktree });
  const shipFn = async (job) => {
    expect(await spawnExec(shipCommand(job))).toMatchObject({ code: 0 });
    expect(await r.cli(["verify", "--repo", "app", "--head", head, "--retire"])).not.toContain("kept");
    return { ok: true };
  };
  expect(await r.tick({ shipFn })).toMatchObject({ action: "ship", ok: true });
  expect([existsSync(a1.worktree), existsSync(a2.worktree)]).toEqual([false, true]);
  expect((await readEvents(r.file)).filter((e) => e.kind === "verify")).toHaveLength(1);
});

test("an L0 goal with a dead end, or a failed attempt before its resume, launches next as L1", async () => {
  const r = rig({ config: { auto: { wip: 3 } } });
  await r.goal("A");
  await r.cli(["reply", "A", "--kind", "progress", "--dead-end", "tried X; failed because Y", "note"]);
  expect(await r.cli(["auto", "tick", "--dry-run"])).toBe("would launch A\n  phase L0->L1: one model already failed here\n  models claude:opus, agy\n");
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "A", phase: "L0->L1", launched: [{ agent: "claude" }, { agent: "agy" }] });
  expect((await r.auto("A")).tier).toBe("L0");
  await r.goal("B");
  const first = await r.tick();
  expect([first.thread, first.phase, first.launched.length]).toEqual(["B", undefined, 1]);
  r.hc.live.delete(first.launched[0].terminal);
  expect(await r.tick()).toMatchObject({ action: "reap_dead_attempt", thread: "B", held: expect.any(String) });
  await r.cli(["auto", "resume", "B"]);
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "B", phase: "L0->L1", launched: [{ attempt: "a2" }, { attempt: "a3" }] });
});

test("a failed attempt leaves a code-derived prior-attempt checkpoint in the ledger, and every launch of the next round carries it in its prompt", async () => {
  const r = rig();
  await r.goal("A"); await r.tick();
  expect(r.hc.runs[0].at(-1)).not.toContain("<prior-attempt-checkpoint");
  await r.deliver("A", 1, "web/a.js");
  expect(await r.tick()).toMatchObject({ gate: "owns", bounced: "w1" });
  await r.deliver("A", 1, "web/b.js");
  expect(await r.tick()).toMatchObject({ action: "verify_proof", ok: false, gate: "owns", held: expect.any(String) });
  const fail = (await readEvents(r.file)).find((e) => e.kind === "attempt_fail");
  expect(fail.checkpoint).toStartWith('<prior-attempt-checkpoint attempt="a1" gate="owns">\nfailed: changed outside OWNS: web/a.js, web/b.js\n');
  expect(fail.checkpoint).toContain("\ndiff --stat:\nweb/a.js | 1 +\nweb/b.js | 1 +\n2 files changed, 2 insertions(+)\ntouched: web/a.js, web/b.js\n");
  expect(fail.checkpoint).toEndWith("\n</prior-attempt-checkpoint>");
  expect(new TextEncoder().encode(fail.checkpoint).length).toBeLessThanOrEqual(1536);
  expect(fail.usage).toEqual({ wall_ms: expect.any(Number) });
  expect((await r.auto("A")).attempts[0]).toMatchObject({ status: "rejected", checkpoint: fail.checkpoint, usage: fail.usage });
  await r.cli(["auto", "resume", "A"]);
  expect(await r.tick()).toMatchObject({ action: "launch", phase: "L0->L1", launched: [{ attempt: "a2" }, { attempt: "a3" }] });
  expect(r.hc.runs).toHaveLength(3);
  for (const run of r.hc.runs.slice(1)) expect(run.at(-1)).toEndWith("skip what it already tried:\n" + fail.checkpoint);
});

test("an attempt's end carries its session usage, and auto status sums tokens, cache_hit_rate and wall time per goal and per repo", async () => {
  const r = rig();
  await r.goal("U", "--tier", "L1"); await r.tick();
  const [a1] = (await r.auto("U")).attempts, dir = join(r.root, ".claude/projects", claudeSlug(a1.worktree));
  mkdirSync(dir, { recursive: true });
  const turn = (id, u) => JSON.stringify({ type: "assistant", message: { id, usage: u } });
  writeFileSync(join(dir, "s.jsonl"), [turn("m1", { input_tokens: 60, cache_read_input_tokens: 300, cache_creation_input_tokens: 100, output_tokens: 90 }), turn("m1", { input_tokens: 60, cache_read_input_tokens: 300, cache_creation_input_tokens: 100, output_tokens: 90 }), "{torn", turn("m2", { input_tokens: 40, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, output_tokens: 110 })].join("\n"));
  r.hc.live.delete("w2");
  expect(await r.tick()).toMatchObject({ action: "reap_dead_attempt", attempt: "a2", alive: ["a1"] });
  await r.deliver("U", 1);
  expect(await r.tick()).toMatchObject({ action: "verify_proof", attempt: "a1", ok: true });
  const events = await readEvents(r.file);
  expect(events.find((e) => e.kind === "proof").usage).toEqual({ input_tokens: 100, cache_read_tokens: 800, cache_create_tokens: 100, output_tokens: 200, cache_hit_rate: 0.8, wall_ms: expect.any(Number) });
  expect(events.find((e) => e.kind === "attempt_fail")).toMatchObject({ attempt: "a2", usage: { wall_ms: expect.any(Number) }, checkpoint: '<prior-attempt-checkpoint attempt="a2">\nfailed: terminal w2 ended without passing evidence\n</prior-attempt-checkpoint>' });
  await r.goal("V");
  const [row] = await autoStatus({ file: r.file, repo: "app", env: r.env, exec: r.exec }), goal = (t) => row.goals.find((g) => g.thread === t);
  expect(row.usage).toMatchObject({ attempts: 2, metered: 1, tokens: 1200, input_tokens: 100, cache_read_tokens: 800, cache_create_tokens: 100, output_tokens: 200, cache_hit_rate: 0.8 });
  expect([goal("U").usage, goal("V").usage, goal("U").attempts.some((a) => "checkpoint" in a)]).toEqual([row.usage, null, false]);
  expect(await r.cli(["auto", "status"])).toMatch(/^app · running · wip 1\/2 · next ship U a1 · tok 1\.2k cache 80% wall \d+s\n {2}U L1 E2 proven .* Goal U \(tok 1\.2k cache 80% wall \d+s\)\n {2}V L0 E4 ready Goal V\n$/);
});

let n = 0;
const ev = (o) => makeEvent({ id: "e" + ++n, author: "x", role: "orchestrator", repo: "app", ts: new Date(1e12 + n * 1000).toISOString(), ...o });
const intent = (thread, tier = "L0", o = {}) => ev({ kind: "intent", thread, title: thread, tier, ...o });
const dispatch = (thread, attempt, terminal = thread + attempt) => ev({ kind: "dispatch", thread, attempt, branch: "wt/" + thread + attempt, assignee: { worker: "w", terminal, runtime: "hc" } });
const evidence = (thread, o = {}) => ev({ kind: "evidence", role: "worker", thread, evidence: { cmd: "t", exit: 0, head: "abcdef1", summary: null }, ...o });
const proof = (thread, attempt) => ev({ kind: "proof", role: "system", thread, attempt, proof: { branch: "wt/" + thread + attempt, head: "abcdef1" } });
const plan = (events, o = {}) => planReconcile({ threads: foldThreads(events), autoState: foldAutoState(events), liveTerminals: events.flatMap((e) => e.assignee?.terminal ?? []), repo: "app", disjoint: closuresCommute, ...o });

test("plan order: reap before ship before verify before launch", () => {
  const events = [intent("new"), intent("cand"), dispatch("cand", "a1"), evidence("cand"), intent("won"), dispatch("won", "a1"), evidence("won"), proof("won", "a1"), intent("run"), dispatch("run", "a1")];
  const live = ["canda1", "wona1", "runa1"], at = (o) => plan(events, { wipLimit: 9, ...o });
  expect(at({ liveTerminals: live.slice(0, 2) })).toEqual({ action: "reap_dead_attempt", thread: "run", attempt: "a1" });
  expect(at()).toEqual({ action: "ship", thread: "won", attempt: "a1", proof: { branch: "wt/wona1", head: "abcdef1" } });
  const shipped = [...events, ev({ kind: "withdraw", thread: "won" })];
  expect(plan(shipped, { wipLimit: 9 })).toEqual({ action: "verify_proof", thread: "cand", attempt: "a1" });
  const left = [...shipped, ev({ kind: "withdraw", thread: "cand" })];
  expect(plan(left, { wipLimit: 2 })).toEqual({ action: "launch", thread: "new", models: AUTO_DEFAULTS.l0 });
  expect(plan(left, { wipLimit: 1 })).toEqual({ action: "noop" });
});

test("a crash after a deliver that verifies the thread itself, before auto_ship_ok, ships again and confirms instead of stalling", async () => {
  const r = rig();
  await r.goal("A"); await r.goal("B", "--needs", "A"); await r.tick();
  const head = await r.deliver("A", 1); await r.tick();
  let accept;
  const shipFn = async (job) => { await r.exec(shipCommand(job)); await r.cli(["verify", "--repo", "app", "--head", head]); accept = refuse(r.file); return { ok: true }; };
  await expect(r.tick({ shipFn })).rejects.toThrow("the store refused");
  accept();
  expect([(await r.thread("A")).verified, (await r.auto("A")).attempts.map((a) => a.status), (await r.kinds("A")).includes("auto_ship_ok")]).toEqual([true, ["proven"], false]);
  const events = await readEvents(r.file);
  expect(planReconcile({ threads: foldThreads(events), autoState: foldAutoState(events), liveTerminals: [...r.hc.live.keys()], repo: "app" })).toMatchObject({ action: "ship", thread: "A", attempt: "a1" });
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "A", ok: true, retired: "retired" });
  expect([(await r.kinds("A")).at(-1), (await r.auto("A")).attempts[0].status, r.hc.killed]).toEqual(["auto_ship_ok", "shipped", ["w1"]]);
  expect(r.ships()).toEqual(["ship --merge wt/a-a1", "ship --merge wt/a-a1"]);
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "B" });
});

test("confirm writes the verify and auto_ship_ok in one transaction: a store that refuses the second keeps neither", async () => {
  const r = rig();
  await r.goal("A"); await r.tick();
  await r.deliver("A", 1); await r.tick();
  let accept;
  const log = logText(r.file), threads = readThreads(r.file), shipFn = async (job) => { await r.exec(shipCommand(job)); accept = refuse(r.file, "NEW.kind = 'auto_ship_ok'"); return { ok: true }; };
  await expect(r.tick({ shipFn })).rejects.toThrow("the store refused");
  accept();
  expect([logText(r.file), readThreads(r.file)]).toEqual([log, threads]);
  expect(await r.tick()).toMatchObject({ action: "ship", thread: "A", ok: true });
  const tail = (await readEvents(r.file)).slice(-2);
  expect(tail.map((e) => [e.kind, e.thread])).toEqual([["verify", null], ["auto_ship_ok", "A"]]);
});

test("plan: a verify of the head a proven attempt holds is no confirmation until it ships; a verify of another head still is", () => {
  const verify = (head) => ev({ kind: "verify", role: "system", thread: null, evidence: { cmd: "deliver", exit: 0, head, summary: null } });
  const base = [intent("A"), intent("B", "L0", { needs: ["A"] }), dispatch("A", "a1"), evidence("A"), proof("A", "a1"), verify("abcdef1")];
  const threads = foldThreads(base), autoState = foldAutoState(base);
  expect([confirmed(threads[0], autoState.threads.get("A")), energyOf(threads[0], autoState.threads.get("A"), { probe: null })]).toEqual([false, 2]);
  expect(plan(base)).toEqual({ action: "ship", thread: "A", attempt: "a1", proof: { branch: "wt/Aa1", head: "abcdef1" } });
  const shipped = [...base, ev({ kind: "auto_ship_ok", role: "system", thread: "A", attempt: "a1" })];
  expect(plan(shipped)).toMatchObject({ action: "launch", thread: "B" });
  const other = [intent("A"), intent("B", "L0", { needs: ["A"] }), dispatch("A", "a1"), evidence("A"), proof("A", "a1"), evidence("A", { evidence: { cmd: "t", exit: 0, head: "1234567", summary: null } }), verify("1234567")];
  expect(plan(other)).toMatchObject({ action: "launch", thread: "B" });
});

test("plan: a goal that needs a thread withdrawn with no successor is held with its reason, not left waiting in silence", () => {
  const base = [intent("t1"), intent("t2", "L0", { needs: ["t1"] })];
  expect(plan([...base, ev({ kind: "withdraw", thread: "t1", body: "no longer needed" })], { liveTerminals: [] })).toEqual({ action: "hold", thread: "t2", reason: "needs retired thread t1 with no successor" });
  expect(plan([...base, ev({ kind: "intent", thread: "t3", title: "t3" }), ev({ kind: "supersede", thread: "t1", successor: "t3" })], { liveTerminals: [] })).toEqual({ action: "noop" });
  const met = [...base, evidence("t1"), ev({ kind: "verify", role: "system", thread: null, evidence: { cmd: "c", exit: 0, head: "abcdef1", summary: null } }), ev({ kind: "withdraw", thread: "t1" })];
  expect(plan(met)).toMatchObject({ action: "launch", thread: "t2" });
  expect(plan([...base, ev({ kind: "withdraw", thread: "t1" }), ev({ kind: "auto_hold", role: "system", thread: "t2", body: "x" })], { liveTerminals: [] })).toEqual({ action: "noop" });
});

test("a tick holds a goal whose need was withdrawn and tells the repo's live lead", async () => {
  const r = rig({ env: { LOOM_NO_NOTIFY: "0" } });
  r.hc.live.set("lead1", { cwd: r.dir, agent: "claude" });
  await r.goal("A"); await r.goal("B", "--needs", "A");
  await r.cli(["withdraw", "A", "not needed"], { FEED_TERMINAL: "lead1" });
  expect(await r.tick()).toMatchObject({ action: "hold", thread: "B", held: "needs retired thread A with no successor" });
  expect((await r.auto("B")).held).toMatchObject({ reason: "needs retired thread A with no successor" });
  expect(await r.tick()).toEqual({ action: "noop" });
  expect((await autoStatus({ file: r.file, env: r.env, exec: r.exec }))[0].goals.find((g) => g.thread === "B")).toMatchObject({ state: "held" });
});

const item = (id, ...changedFiles) => ({ id, changedFiles }), PANEL = "core/view.js";
test("orthogonalBatch: disjoint proofs batch, a shared closure forces serial, and the split keeps every item in order", () => {
  const split = (items, closures) => { const r = orthogonalBatch(items, (a, b) => areClosuresDisjoint(a, b, closures)); return [r.batch, r.serial].map((l) => l.map((x) => x.id).join("")); };
  const web = item("w", "web/index.html"), mods = item("m", "mods/loomr/main.js"), cli = item("c", "scripts/bench.js", "tests/kernel.test.js"), panel = item("p", PANEL), feed = item("f", "cli/feed.js");
  for (const [items, want] of [
    [[], ["", ""]], [[feed], ["f", ""]], [[web, mods], ["wm", ""]], [[web, cli], ["wc", ""]], [[cli, web, mods], ["cw", "m"]],
    [[web, item("x", "web/smoke.js")], ["w", "x"]], [[web, item("x", "web/index.html")], ["w", "x"]], [[web, item("x", "web/src/app.js")], ["w", "x"]],
    [[web, panel], ["w", "p"]], [[feed, mods], ["f", "m"]], [[panel, feed], ["p", "f"]], [[web, mods, feed, cli], ["wm", "fc"]],
    [[feed, web, mods], ["wm", "f"]],
    [[item("i", "install.sh"), web, cli], ["wc", "i"]], [[item("i", "install.sh"), web], ["i", "w"]], [[{ id: "u" }, web], ["u", "w"]],
  ]) expect([items.map((x) => x.id).join(""), split(items)]).toEqual([items.map((x) => x.id).join(""), want]);
  expect(split([item("a", "api/x.go"), item("b", "ui/y.ts"), item("s", "shared/z.ts")], { api: ["api/", "shared/"], ui: ["ui/", "shared/"] })).toEqual(["ab", "s"]);
});

test("orthogonalBatch: the first largest batch in order, exactly as an exhaustive search picks it, and 24 items or more in under 10 ms", () => {
  const items = (n) => Array.from({ length: n }, (_, i) => ({ id: i, changedFiles: [i] })), ids = (r) => r.batch.map((x) => x.id);
  const exhaustive = ([first, ...rest], ok) => {
    if (first === undefined) return [];
    const taken = [first, ...exhaustive(rest.filter((j) => ok(first, j)), ok)], left = exhaustive(rest, ok);
    return left.length > taken.length ? left : taken;
  };
  let seed = 7;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 300; round++) {
    const n = 1 + (round % 12), p = rand(), edges = new Set(), key = (i, j) => Math.min(i, j) + ":" + Math.max(i, j);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rand() < p) edges.add(key(i, j));
    const ok = (i, j) => edges.has(key(i, j)), got = orthogonalBatch(items(n), ([i], [j]) => ok(i, j));
    expect([round, ids(got)]).toEqual([round, exhaustive([...Array(n).keys()], ok)]);
    expect([...got.batch, ...got.serial].map((x) => x.id).sort((a, b) => a - b)).toEqual([...Array(n).keys()]);
  }
  const same = (size) => (i, j) => Math.floor(i / size) === Math.floor(j / size), ring = (i, j) => same(5)(i, j) && [1, 4].includes(Math.abs(i - j));
  for (const [name, n, ok, want] of [
    ["all commute", 24, () => true, [...Array(24).keys()]], ["none commutes", 24, () => false, [0]],
    ["eight triples in conflict", 24, (i, j) => !same(3)(i, j), [0, 3, 6, 9, 12, 15, 18, 21]], ["twelve pairs in conflict", 24, (i, j) => !same(2)(i, j), [...Array(12).keys()].map((i) => 2 * i)],
    ["five rings of five", 25, (i, j) => !ring(i, j), [0, 2, 5, 7, 10, 12, 15, 17, 20, 22]], ["all commute", 64, () => true, [...Array(64).keys()]],
  ]) {
    const ms = [];
    for (let k = 0; k < 5; k++) { const t0 = performance.now(), got = orthogonalBatch(items(n), ([i], [j]) => ok(i, j)); ms.push(performance.now() - t0); expect([name, ids(got)]).toEqual([name, want]); }
    expect([name, Math.min(...ms) < 10]).toEqual([name, true]);
  }
});

const waiting = (repo, thread, files, o = {}) => [intent(thread, "L0", { repo, ...o }), ev({ kind: "dispatch", repo, thread, attempt: "a1", branch: "wt/" + thread, assignee: { worker: "w", terminal: "t" + thread, runtime: "hc" } }), ev({ kind: "proof", role: "system", repo, thread, attempt: "a1", proof: { branch: "wt/" + thread, head: "abcdef1", changedFiles: files } })];
test("orthogonal_batch: a ship step names the goals whose proofs commute; the step itself is unchanged", () => {
  const W = waiting("loomr", "W", ["web/a.js"]), C = waiting("loomr", "C", ["scripts/bench.js"]), P = waiting("loomr", "P", [PANEL]), F = waiting("loomr", "F", ["cli/feed.js"]), at = (...events) => plan(events.flat(), { repo: "loomr" });
  expect(at(W, P, C)).toEqual({ action: "ship", thread: "W", attempt: "a1", proof: { branch: "wt/W", head: "abcdef1", changedFiles: ["web/a.js"] }, orthogonal_batch: { batch: ["W", "C"], serial: ["P"] } });
  expect(at(P, F).orthogonal_batch).toEqual({ batch: ["P"], serial: ["F"] });
  expect(at(W)).not.toHaveProperty("orthogonal_batch");
  expect(at(W, C, ev({ kind: "auto_hold", thread: "C", repo: "loomr", body: "no" }))).not.toHaveProperty("orthogonal_batch");
  const X = waiting("app", "X", ["web/a.js"]), Y = waiting("app", "Y", ["cli/kernel.js"]);
  expect(plan([X, Y].flat()).orthogonal_batch).toEqual({ batch: ["X"], serial: ["Y"] });
  expect(plan([W, X, C].flat(), { repo: null })).toMatchObject({ thread: "W", orthogonal_batch: { batch: ["W", "C"], serial: [] } });
});

test("loomr auto status --json has orthogonal_batch per repo: null with nothing proven or the repo stopped, and reading it writes nothing", async () => {
  const r = rig({ repo: "loomr" }), put = (...events) => seed(r.file, ...events);
  const status = async () => JSON.parse(await r.cli(["auto", "status", "--repo", "loomr", "--json"]))[0], goals = [waiting("loomr", "W", ["web/a.js"]), waiting("loomr", "F", ["cli/feed.js"]), waiting("loomr", "M", ["mods/loomr/main.js"])];
  put(intent("N", "L0", { repo: "loomr" }));
  expect((await status()).orthogonal_batch).toBeNull();
  put(...goals);
  const before = logText(r.file), { out: row, committed } = await commitsDuring(r.file, status);
  expect(committed).toBe(false);
  expect(row).toMatchObject({ orthogonal_batch: { batch: ["W", "M"], serial: ["F"] }, next: { action: "ship", thread: "W", orthogonal_batch: { batch: ["W", "M"], serial: ["F"] } } });
  expect(logText(r.file)).toBe(before);
  put(ev({ kind: "auto_pause", thread: null, repo: "loomr", body: "freeze" }));
  expect(await status()).toMatchObject({ stopped: "paused: freeze", orthogonal_batch: null });
});

test("energyOf: the thread, its attempts and the contract's probe decide it", () => {
  const goal = (...status) => ({ attempts: status.map((s) => ({ status: s })) }), open = { verified: false }, probed = { probe: "curl x" }, plain = { probe: null };
  for (const [want, thread, entry, contract] of [
    [4, open, goal(), plain], [4, open, goal("running"), plain], [4, open, goal("rejected", "failed"), plain], [4, open, undefined, undefined],
    [3, open, goal("running", "candidate"), plain], [2, open, goal("cancelled", "proven"), probed],
    [1, open, goal("delivered"), probed], [1, { verified: true }, goal("delivered"), probed], [1, open, goal("delivered"), undefined], [0, open, goal("delivered"), plain],
    [0, open, goal("shipped"), probed], [0, { verified: true }, goal("running"), plain],
  ]) expect([entry, energyOf(thread, entry, contract)]).toEqual([entry, want]);
});

test("a pause, an open circuit and an unplanned BLOCKED thread each stop their own repo only", () => {
  const goals = [intent("A"), intent("B", "L0", { repo: "lib" })];
  const fail = () => ev({ kind: "auto_ship_fail", role: "system", thread: "A" });
  for (const [stop, why] of [[[ev({ kind: "auto_pause", thread: null, body: "freeze" })], "paused: freeze"], [[fail(), fail()], /^circuit open/], [[ev({ kind: "intent", thread: "Q", title: "plain" }), ev({ kind: "blocked", thread: "Q", blocked_kind: "needs_input", body: "?" })], /^blocked: Q/]]) {
    const r = plan([...goals, ...stop]);
    expect(r).toEqual({ action: "noop", reason: typeof why === "string" ? why : expect.stringMatching(why) });
    expect(plan([...goals, ...stop], { repo: "lib" })).toMatchObject({ action: "launch", thread: "B" });
    expect(plan([...goals, ...stop], { repo: null })).toMatchObject({ action: "launch", thread: "B" });
  }
  expect(plan([...goals, fail()]).action).toBe("launch");
  expect(plan([...goals, fail(), fail(), ev({ kind: "auto_unpause", thread: null })]).action).toBe("launch");
});

test("threads without a tier are never touched; a goal waits for every need", () => {
  expect(plan([ev({ kind: "intent", thread: "P", title: "plain" }), dispatch("P", "a1")], { liveTerminals: [] })).toEqual({ action: "noop" });
  const events = [ev({ kind: "intent", thread: "P", title: "plain" }), intent("A", "L0", { needs: ["P"] })];
  expect(plan(events)).toEqual({ action: "noop" });
  expect(plan([...events, evidence("P"), ev({ kind: "verify", role: "system", thread: null, evidence: { cmd: "c", exit: 0, head: "abcdef1", summary: null } })])).toMatchObject({ action: "launch", thread: "A" });
});

test("evidence belongs to the attempt it names, else to its terminal's, else to the latest; a failing one proves nothing", () => {
  const two = [intent("A", "L1"), dispatch("A", "a1"), dispatch("A", "a2")], status = (...more) => foldAutoState([...two, ...more]).threads.get("A").attempts.map((a) => a.status);
  expect(status(evidence("A", { attempt: "a1" }))).toEqual(["candidate", "running"]);
  expect(status(evidence("A", { terminal: "Aa1" }))).toEqual(["candidate", "running"]);
  expect(status(evidence("A"))).toEqual(["running", "candidate"]);
  expect(status(evidence("A", { attempt: "zz" }))).toEqual(["running", "running"]);
  const red = evidence("A", { evidence: { cmd: "t", exit: 1, head: "abcdef1", summary: null } });
  expect(status(red)).toEqual(["running", "running"]);
  expect(status(evidence("A"), red)).toEqual(["running", "running"]);
});

test("a proof, an attempt's end and a ship result are the system's to write", () => {
  for (const o of [{ kind: "proof", attempt: "a1", proof: { branch: "b", head: "h" } }, { kind: "attempt_fail", attempt: "a1" }, { kind: "auto_ship_ok" }, { kind: "auto_delivered", attempt: "a1" }]) expect(() => ev({ thread: "A", role: "worker", ...o })).toThrow("written by the system only");
  expect(() => ev({ kind: "proof", role: "system", thread: "A", attempt: "a1" })).toThrow("proof is {branch, head");
  expect(() => ev({ kind: "progress", thread: "A", owns: ["a"] })).toThrow("on intent events only");
  expect(() => ev({ kind: "auto_pause", thread: "A" })).toThrow("takes no thread");
});

test("an older log folds as before, and repo events make no thread", () => {
  const old = [ev({ kind: "intent", thread: "P", title: "plain" }), dispatch("P")];
  expect(foldThreads([...old, ev({ kind: "auto_pause", thread: null })])).toEqual(foldThreads([...old]));
  expect(foldAutoState(old).threads.size).toBe(0);
});

test("the auto config section: defaults, both spellings, and a clear error for each mistake", async () => {
  expect(autoSettings({})).toEqual({ wip: 2, l0: [{ agent: "claude", model: "opus", effort: null }], l1: [{ agent: "claude", model: "opus", effort: null }, { agent: "agy", model: null, effort: null }] });
  const set = autoSettings({ auto: { wip: 3, l0: ["agy"], l1: ["claude:opus[1m]", { agent: "codex", model: "gpt-5" }] } });
  expect(set).toEqual({ wip: 3, l0: [{ agent: "agy", model: null, effort: null }], l1: [{ agent: "claude", model: "opus[1m]", effort: null }, { agent: "codex", model: "gpt-5", effort: null }] });
  expect([resolvePortfolio(set, "L1"), resolvePortfolio(undefined, "L0"), resolvePortfolio(set, "L2")]).toEqual([set.l1, AUTO_DEFAULTS.l0, []]);
  for (const [auto, why] of [[[], "auto must be an object"], [{ wip: 0 }, "positive integer"], [{ wip: "2" }, "positive integer"], [{ l0: [] }, "non-empty array"], [{ l0: "claude:opus" }, "non-empty array"], [{ l1: ["vim"] }, "the agent must be"], [{ l0: ["claude"] }, "claude needs a model"], [{ l0: ["claude:gemini-3"] }, "belongs to agy"], [{ l1: [5] }, "the agent must be"]]) expect(() => autoSettings({ auto })).toThrow(why);
  const r = rig({ config: { auto: { wip: 1, l0: ["codex:gpt-5"] } } });
  expect(await r.cli(["config"])).toContain("auto   wip 1 · L0 codex:gpt-5 · L1 claude:opus, agy\n");
  await r.goal("A"); await r.goal("B");
  await r.tick();
  expect(r.hc.runs[0].slice(r.hc.runs[0].indexOf("codex"), -1)).toEqual(["codex", "-m", "gpt-5"]);
  expect(await r.tick()).toEqual({ action: "noop" });
  const broken = rig({ config: { auto: { wip: 0 } } });
  expect(await broken.cli(["config"])).toContain("! config " + broken.env.LOOMR_CONFIG + ": auto.wip must be a positive integer");
  await broken.goal("A");
  await expect(broken.cli(["auto", "status"])).rejects.toMatchObject({ exit: 2 });
});

test("loomr post: --auto is L0, --tier names another, --owns is stored, and a goal without a scope is told so", async () => {
  const r = rig(), post = (...a) => r.cli(["post", "--repo", "app", "--title", "T", ...a]);
  await post("--thread", "A", "--auto", "--owns", "src/, tests/"); await post("--thread", "B", "--auto", "--tier", "L1", "--owns", "a"); await post("--thread", "C", "--tier", "L2"); await post("--thread", "P");
  expect((await readEvents(r.file)).map((e) => [e.thread, e.tier, e.owns])).toEqual([["A", "L0", ["src/", "tests/"]], ["B", "L1", ["a"]], ["C", "L2", undefined], ["P", undefined, undefined]]);
  expect(await post("--thread", "N", "--auto")).toContain("note: no OWNS declared");
  expect(await post("--thread", "O", "--auto", "--body", "OWNS:\n- src/")).not.toContain("note:");
  for (const bad of [["--tier", "L3"], ["--auto", "--owns", " , "]]) await expect(post(...bad)).rejects.toMatchObject({ exit: 2 });
});

test("loomr auto: status, tick --dry-run, hold, resume, pause and unpause", async () => {
  const r = rig(), auto = (...a) => r.cli(["auto", ...a]);
  expect(await auto("status")).toBe("no autonomous goals: loomr post --auto posts one\n");
  await r.goal("A"); await r.goal("B", "--needs", "A");
  const before = logText(r.file);
  expect(await commitsDuring(r.file, () => auto("tick", "--dry-run"))).toEqual({ out: "would launch A\n  models claude:opus\n", committed: false });
  expect(JSON.parse(await auto("tick", "--dry-run", "--json"))).toEqual({ action: "launch", thread: "A", models: AUTO_DEFAULTS.l0, dryRun: true });
  expect([logText(r.file) === before, rows(r.file, "SELECT name FROM locks"), r.hc.runs]).toEqual([true, [], []]);
  expect(await auto("status", "--repo", "app")).toBe("app · running · wip 0/2 · next launch A\n  A L0 E4 ready Goal A\n  B L0 E4 waiting needs:A Goal B\n");
  await auto("hold", "A", "--reason", "not yet");
  expect(await auto("tick")).toBe("noop\n");
  expect(await auto("status")).toContain("  A L0 E4 held Goal A held: not yet\n");
  await expect(auto("hold", "A", "--reason", "again")).rejects.toMatchObject({ exit: 1, message: "A is already held: not yet" });
  await auto("resume", "A");
  await expect(auto("resume", "A")).rejects.toMatchObject({ exit: 1 });
  await auto("pause", "--repo", "app", "--reason", "freeze");
  expect(await auto("tick")).toBe("noop · paused: freeze\n");
  expect(JSON.parse(await auto("status", "--json"))).toMatchObject([{ repo: "app", stopped: "paused: freeze", paused: { reason: "freeze" }, wip: 0, limit: 2, goals: [{ thread: "A", state: "ready", held: null }, { thread: "B", state: "waiting" }] }]);
  await auto("unpause", "--repo", "app");
  await expect(auto("unpause", "--repo", "app")).rejects.toMatchObject({ exit: 1, message: "app is not paused" });
  expect(await auto("tick")).toBe("launch A\n  launched a1 claude:opus w1 on wt/a-a1\n");
  expect(await auto("status")).toContain("app · running · wip 1/2 · next noop\n  A L0 E4 running a1:running@w1 Goal A\n");
  await r.cli(["post", "--repo", "app", "--title", "plain", "--thread", "P"]);
  for (const bad of [[], ["nope"], ["hold", "B"], ["hold", "P", "--reason", "x"], ["resume"], ["pause"], ["status", "A"], ["resume", "A", "B"]]) await expect(auto(...bad)).rejects.toMatchObject({ exit: 2 });
  expect(await autoStatus({ file: r.file, repo: "none", env: r.env, exec: r.exec })).toMatchObject([{ repo: "none", goals: [], next: { action: "noop" } }]);
});

test("plan: a goal that asked for approval ships only the exact head a human approved; one never asked ships as before", () => {
  const ask = (head, role = "worker") => ev({ kind: "blocked", role, thread: "S", blocked_kind: "awaiting_approval", body: "ship?", ...(head ? { blocked_head: head } : {}) });
  const yes = (q, body = "Approve") => ev({ kind: "reply", role: "human", thread: "S", body, approval_of: q.id, ...(q.blocked_head ? { approved_head: q.blocked_head } : {}) });
  const proven = [intent("S"), dispatch("S", "a1"), evidence("S")];
  const ship = { action: "ship", thread: "S", attempt: "a1", proof: { branch: "wt/Sa1", head: "abcdef1" } }, again = (reason) => ({ ...ship, action: "stale_approval", reason });
  const needed = again("approval needed: no human approved branch head abcdef1"), blocked = { action: "noop", reason: "blocked: S waits for an answer" };
  const q = ask("abcdef1"), q0 = ask(null), q1 = ask("1234567");
  expect(plan([...proven, proof("S", "a1")])).toEqual(ship);
  expect(plan([...proven, q, yes(q), proof("S", "a1")])).toEqual(ship);
  expect(plan([...proven, q1, yes(q1), proof("S", "a1")])).toEqual(again("approval stale: branch head abcdef1 differs from approved snapshot 1234567"));
  expect(plan([...proven, q0, yes(q0), proof("S", "a1")])).toEqual(needed);
  expect(plan([...proven, q, yes(q, "Not now"), proof("S", "a1")])).toEqual(needed);
  expect(plan([...proven, q, ev({ kind: "reply", role: "human", thread: "S", body: "Approve" }), proof("S", "a1")])).toEqual(needed);
  for (const role of ["worker", "orchestrator"]) {
    const asked = ask("abcdef1", role);
    for (const other of [ev({ kind: "reply", role: "worker", thread: "S", body: "Approve" }), ev({ kind: "reply", role: "orchestrator", thread: "S", body: "Approve" }), ev({ kind: "decision", role: "orchestrator", thread: "S", body: "go" }), dispatch("S", "a2")])
      expect(plan([...proven, proof("S", "a1"), asked, other])).toEqual(blocked);
  }
  expect(plan([...proven, q1, yes(q1), ask("abcdef1"), proof("S", "a1")])).toEqual(blocked);
});

test("setpoint: a shipped goal rests at E1 under observation and holds its dependent; a drift relaunches it, and only the ok on the new head unlocks", async () => {
  const r = rig(), energy = async () => (await autoStatus({ file: r.file, env: r.env, exec: r.exec }))[0].goals.find((g) => g.thread === "S");
  await r.goal("S", "--setpoint", "no 5xx for an hour"); await r.goal("N", "--needs", "S");
  const round = async (n) => {
    expect(await r.tick()).toMatchObject({ action: "launch", thread: "S" });
    const head = await r.deliver("S", n);
    expect([(await r.tick()).action, await r.tick()]).toMatchObject(["verify_proof", { action: "ship", ok: true }]);
    expect(await r.thread("S")).toMatchObject({ status: "OBSERVING:" + head.slice(0, 7), evidence_head: head });
    expect(await energy()).toMatchObject({ energy: 1, state: "observing" });
    expect(await r.tick()).toEqual({ action: "noop" });
    return head;
  };
  const first = await round(1);
  await r.cli(["observe", "drift", "S", "--head", first, "--dead-end", "pool exhausted"]);
  expect(await energy()).toMatchObject({ energy: 4, state: "ready" });
  const second = await round(2);
  expect(second).not.toBe(first);
  expect(r.hc.runs.at(-1).at(-1)).toContain("pool exhausted");
  await r.cli(["observe", "ok", "S", "--head", second, "--summary", "no 5xx for an hour", "--witness", '{"errors_5xx":0}']);
  expect(await energy()).toMatchObject({ energy: 0, state: "verified" });
  expect(await r.tick()).toMatchObject({ action: "launch", thread: "N" });
}, 30000);
