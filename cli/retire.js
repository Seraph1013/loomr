import { agentCaller } from "./caller.js";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { makeRuntime, noAnswer } from "./runtime.js";
import { SAFE_GIT, confineArgv, detectSandbox, isPrivateClone } from "./confine.js";
import { firstLine } from "../core/view.js";
import { spellings, under } from "./guard-win.js";

export const retirable = (t) => (t.retired ? true : Boolean(t.verified) && !t.blocked_kind);
const real = (p) => (process.platform === "win32" ? spellings(p).at(-1) : existsSync(p) ? realpathSync(p) : p);
const gitErr = (r) => firstLine(r.stderr || r.stdout) || "git exited " + r.code;
const refuse = (note) => ({ ok: false, remove: false, note });
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export async function worktreeGuard(exec, worktree, force = false, env = process.env) {
  if (!existsSync(worktree)) return { ok: true, remove: false, note: null };
  if (isPrivateClone(worktree)) return cloneGuard(exec, worktree, force, env);
  const git = (dir, args) => exec(["git", "-C", dir, ...args]);
  const common = await git(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.code !== 0) return refuse("not a git worktree: " + worktree);
  const gitDir = common.stdout.trim();
  if (basename(gitDir) !== ".git") return refuse("unexpected git dir " + gitDir + ", not removing " + worktree);
  const main = dirname(gitDir), path = real(worktree);
  if (real(main) === path) return refuse("refusing to remove the main checkout " + main);
  const listed = (await git(main, ["worktree", "list", "--porcelain"])).stdout.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => real(l.slice(9)));
  if (!listed.includes(path)) return refuse("not listed by git worktree list of " + main);
  const branch = (await git(worktree, ["symbolic-ref", "-q", "HEAD"])).stdout.trim().replace(/^refs\/heads\//, "");
  const dirty = (await git(worktree, ["status", "--porcelain"])).stdout.trim();
  if (dirty && !force) return refuse("dirty: " + dirty.split("\n").length + " uncommitted path(s); --force removes them");
  const unmerged = await git(worktree, ["rev-list", "--count", "HEAD", "--not", ...(branch ? ["--exclude=" + branch] : []), "--branches", "--exclude=*/HEAD", "--remotes"]);
  if (unmerged.code !== 0) return refuse("cannot count unmerged commits: " + gitErr(unmerged));
  const n = Number(unmerged.stdout.trim());
  if (n > 0 && !force) return refuse(n + " commit(s) on " + (branch || "HEAD") + " not on any other branch or remote; merge, push, or --force");
  return { ok: true, remove: true, main, worktree, note: null };
}

async function cloneGit(exec, env, dir) {
  if (env.LOOMR_NO_SANDBOX === "1" && !(await agentCaller({ env, exec, unsure: false }))) return (args) => exec(["git", ...SAFE_GIT, "-C", dir, ...args]);
  const sandbox = detectSandbox(env);
  if (!sandbox) return null;
  return async (args) => {
    const tmp = mkdtempSync(join(tmpdir(), "loomr-retire-"));
    try { return await exec(confineArgv({ argv: ["git", ...SAFE_GIT, "-C", dir, ...args], workspace: dir, tmp, engine: null, env, mode: "clone", sandbox }).argv); }
    finally { rmSync(tmp, { recursive: true, force: true }); }
  };
}

async function cloneGuard(exec, dir, force, env) {
  const get = async (key) => { const r = await exec(["git", "config", "--file", join(dir, ".git", "config"), "--get", key]); return r.code === 0 ? String(r.stdout).trim() : null; };
  if ((await get("loomr.clone")) !== "true") return refuse("refusing to remove " + dir + ": a main checkout, not a loomr clone");
  const origin = await get("remote.origin.url"), main = origin && isAbsolute(origin) ? real(origin) : null, path = real(dir);
  const beside = main && path !== main && dirname(path) === dirname(main) && basename(path).startsWith(basename(main) + "-");
  let mainGit = false;
  try { mainGit = Boolean(main) && lstatSync(join(main, ".git")).isDirectory(); } catch {}
  if (!beside || !mainGit) return refuse("the clone " + dir + " names no main checkout beside it (origin " + JSON.stringify(origin) + ")");
  const git = await cloneGit(exec, env, dir);
  if (!git) return refuse("no sandbox here to inspect the clone " + dir + " in; LOOMR_NO_SANDBOX=1 inspects it unconfined");
  const head = await git(["rev-parse", "--verify", "HEAD"]), sha = String(head.stdout ?? "").trim();
  if (head.code !== 0 || !SHA.test(sha)) return refuse("cannot read HEAD of " + dir + ": " + gitErr(head));
  const branch = String((await git(["symbolic-ref", "-q", "--short", "HEAD"])).stdout ?? "").trim();
  const status = await git(["status", "--porcelain"]), dirty = String(status.stdout ?? "").trim();
  if (status.code !== 0) return refuse("git status failed in " + dir + ": " + gitErr(status));
  if (dirty && !force) return refuse("dirty: " + dirty.split("\n").length + " uncommitted path(s); --force removes them");
  const unmerged = await exec(["git", ...SAFE_GIT, "-C", main, "rev-list", "--count", sha, "--not", ...(branch ? ["--exclude=" + branch] : []), "--branches", "--exclude=*/HEAD", "--remotes"]);
  if (unmerged.code !== 0) return refuse("cannot count unmerged commits: " + gitErr(unmerged));
  const n = Number(unmerged.stdout.trim());
  if (n > 0 && !force) return refuse(n + " commit(s) on " + (branch || "HEAD") + " not on any branch or remote of " + main + "; merge, push, or --force");
  return { ok: true, remove: true, main, worktree: dir, clone: true, note: null };
}

export async function retireOne(t, { exec, env = process.env, dry = false, force = false, record = async () => {}, silent = new Map() }) {
  const base = { thread: t.thread, terminal: t.terminal ?? null, worktree: t.worktree ?? null };
  if (!retirable(t)) return { ...base, action: "skip", note: "not finished: " + t.status };
  const runtime = t.terminal && t.runtime ? makeRuntime(t.runtime, { env, exec }) : null;
  let live = false;
  if (runtime) {
    const seen = silent.has(t.runtime) ? { ok: false, why: silent.get(t.runtime) } : await runtime.status();
    if (!seen.ok) {
      silent.set(t.runtime, seen.why);
      return { ...base, action: "kept", note: noAnswer(t.runtime, seen.why) + "; " + t.terminal + " may still be live" };
    }
    live = seen.live.has(t.terminal);
  }
  const guard = t.worktree ? await worktreeGuard(exec, t.worktree, force, env) : { ok: true, remove: false, note: null };
  if (!guard.ok) return { ...base, action: "kept", note: guard.note };
  if (!live && !guard.remove) return { ...base, action: "nothing", note: null };
  if (dry) return { ...base, action: "would", note: [live && "close " + t.terminal, guard.remove && "remove " + t.worktree].filter(Boolean).join(" · ") };
  const done = [];
  if (live) {
    const closed = await runtime.close(t.terminal);
    if (!closed.ok) return { ...base, action: "kept", note: "close " + t.terminal + " failed: " + closed.note };
    done.push("closed " + t.terminal);
  }
  if (process.platform === "win32" && guard.remove) {
    const [here, gone] = [process.cwd(), t.worktree].map((p) => spellings(p).at(-1));
    if (under(here + "\\", gone)) process.chdir(dirname(real(t.worktree)));
  }
  let action = "retired", note = null;
  if (guard.remove && guard.clone) {
    try { rmSync(t.worktree, { recursive: true, force: true }); done.push("removed " + t.worktree); }
    catch (e) { action = "partial"; note = "clone remove failed: " + (e?.message ?? e); }
  } else if (guard.remove) {
    const removed = await exec(["git", "-C", guard.main, "worktree", "remove", ...(force ? ["--force"] : []), t.worktree]);
    if (removed.code !== 0) { action = "partial"; note = "worktree remove failed: " + gitErr(removed); }
    else done.push("removed " + t.worktree);
  }
  if (done.length) await record(t, "retired: " + done.join(" · "));
  return { ...base, action, note: note ?? done.join(" · ") };
}

const LABELS = { retired: "retired", would: "would retire", kept: "kept", partial: "partial", nothing: "nothing to reclaim", skip: "skipped" };
export const retireLine = (r) => LABELS[r.action] + " " + r.thread + (r.note ? " · " + r.note : "");
