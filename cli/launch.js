import { existsSync, realpathSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { quoted } from "../core/herd.js";
import { spellings } from "./guard-win.js";
import { spawnExec } from "./runtime.js";
import { clip, firstLine, oneLine } from "../core/view.js";
import { coversPath } from "../core/contract.js";
import { effortArgs } from "./config.js";
import { workerLimits } from "../core/limits.js";
import { wordsBlock } from "../core/words.js";
import { SAFE_GIT, isPrivateClone } from "./confine.js";
import WORKER_SKILL from "../skills/loomr/SKILL.md" with { type: "text" };

export const AGENTS = {
  claude: (model, prompt, _cwd, effort) => ["claude", ...(model ? ["--model", model] : []), ...effortArgs("claude", effort), prompt],
  codex: (model, prompt, _cwd, effort) => ["codex", ...(model ? ["-m", model] : []), ...effortArgs("codex", effort), prompt],
  agy: (model, prompt, cwd, effort) => ["agy", ...(model ? ["--model", model] : []), ...effortArgs("agy", effort), "--settings", JSON.stringify({ trustedWorkspaces: [cwd] }), "--dangerously-skip-permissions", "-i", prompt],
  pi: (model, prompt, _cwd, effort) => ["pi", ...(model ? ["--model", model] : []), ...effortArgs("pi", effort), "--approve", prompt],
};
export const DEFAULT_ACCEPT = "Post evidence for each acceptance criterion in the thread.";
export const WORKER_PROTOCOL = WORKER_SKILL.replaceAll("\r\n", "\n").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
export const slugOf = (thread) => thread.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "thread";
export const nameOf = (thread) => slugOf(thread).slice(0, 32).replace(/-+$/, "");
export const RECALL = { days: 60, max: 3, chars: 300 };
const overlaps = (owns, t) => [...(t.owns ?? []), ...(t.changed_files ?? [])].some((p) => owns.some((o) => coversPath(o, p) || coversPath(p, o)));
const recallLine = (r) => "- [" + r.thread + "] " + r.text;
export function recallDeadEnds(target, threads, now = Date.now()) {
  const owns = target.owns ?? [];
  if (!owns.length) return [];
  const since = now - RECALL.days * 86400000, seen = new Set((target.dead_ends ?? []).map((d) => oneLine(d.text)));
  const picks = threads
    .filter((t) => t.repo === target.repo && t.thread !== target.thread && t.dead_ends?.length && overlaps(owns, t))
    .flatMap((t) => t.dead_ends.filter((d) => Date.parse(d.ts) >= since).map((d) => ({ rel: "dead_end", thread: t.thread, title: t.title ?? "", status: t.status ?? null, ts: d.ts, text: oneLine(d.text) })))
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  const out = [];
  let left = RECALL.chars;
  for (const p of picks) {
    if (out.length >= RECALL.max) break;
    if (seen.has(p.text)) continue;
    const room = left - recallLine({ ...p, text: "" }).length - 1;
    if (room < 16) break;
    const r = { rel: p.rel, thread: p.thread, title: p.title, status: p.status, text: clip(p.text, room) };
    seen.add(p.text); out.push(r); left -= recallLine(r).length + 1;
  }
  return out;
}
export function relatedThreads(target, threads, limit = 3, now = Date.now(), { includeDeadEnds = true } = {}) {
  const byId = new Map(threads.map((t) => [t.thread, t]));
  const ok = (t) => t && t.repo === target.repo && t.thread !== target.thread && !t.retired;
  const out = [], seen = new Set();
  const add = (rel, t) => { if (out.length < limit && ok(t) && !seen.has(t.thread)) { seen.add(t.thread); out.push({ rel, thread: t.thread, title: t.title ?? "", status: t.status ?? null }); } };
  if (target.parent_thread) add("parent", byId.get(target.parent_thread));
  for (const id of target.needs ?? []) add("needs", byId.get(id));
  if (target.parent_thread) threads
    .filter((t) => t.parent_thread === target.parent_thread && (t.verified || t.evidence_head))
    .sort((a, b) => String(b.updated ?? "").localeCompare(String(a.updated ?? "")))
    .forEach((t) => add("sibling", t));
  return includeDeadEnds ? [...out, ...recallDeadEnds(target, threads, now)] : out;
}
export const ownsLines = (owns) => (owns?.length ? ["OWNS: " + owns.join(", ")] : []);
export const relatedLines = (related) => {
  const doors = related.filter((r) => r.rel !== "dead_end");
  return doors.length ? ["Related threads (loomr show <ID> as needed):", ...doors.map((r) => "- [" + r.rel + "] " + r.thread + ": " + r.title)] : [];
};
export const deadEndLines = (deadEnds, recalled = []) => deadEnds.length || recalled.length ? ["Dead ends (do NOT retry these failed paths):", ...deadEnds.slice(-5).map((d) => "- " + clip(d.text, 500)), ...recalled.map(recallLine)] : [];
export const checkpointLines = (checkpoint) => checkpoint ? ["The last attempt at this thread failed. Its checkpoint, derived from its branch and the gate that ended it; skip what it already tried:", checkpoint] : [];
export const firstPrompt = (thread, accept, related = [], deadEnds = [], checkpoint = null, owns = null, { limits = null, words = [] } = {}) => [
  WORKER_PROTOCOL,
  "You are the worker for thread " + thread + "." + (accept && accept !== DEFAULT_ACCEPT ? " Note: " + accept : ""),
  "Run loomr show " + thread + " first. Non-blocking environment or tool fault: log it with harness-friction --tool <name> \"<symptom>\" and keep going.",
  ...ownsLines(owns),
  ...relatedLines(related),
  ...deadEndLines(deadEnds, related.filter((r) => r.rel === "dead_end")),
  ...checkpointLines(checkpoint),
  ...(limits ? workerLimits(limits) : []),
  ...wordsBlock(words),
].join("\n");

const git = (dir, args) => spawnExec(["git", "-C", dir, ...args]);

export async function gitRoot(dir) {
  const r = await git(dir, ["rev-parse", "--show-toplevel"]);
  return r.code === 0 ? realpathSync(r.stdout.trim()) : null;
}

const stuckTree = (repo, worktree, branch, elsewhere) => [
  "What to do, with nothing lost:",
  ...(elsewhere ? ["- " + branch + " is checked out in " + elsewhere + ". Commit what is there, then: git -C " + quoted(repo) + " worktree remove " + quoted(elsewhere)] : []),
  ...(!elsewhere && existsSync(worktree) ? ["- " + worktree + " exists and is not a worktree of this repo. Look at what it holds and move it away: " + (process.platform === "win32" ? "ren " : "mv ") + quoted(worktree) + " " + quoted(process.platform === "win32" ? basename(worktree) + ".old" : worktree + ".old")] : []),
  "- Then dispatch the same thread again: it takes up " + branch + ".",
].join("\n");
export async function ensureWorktree(repo, thread) {
  const slug = slugOf(thread), worktree = repo + "-" + slug, branch = "wt/" + slug;
  const win = process.platform === "win32", at = (p) => (win ? spellings(p) : [p]), mine = at(worktree);
  const listed = (await git(repo, ["worktree", "list", "--porcelain"])).stdout.split(/\r?\n\r?\n/).map((block) => ({ path: /^worktree (.*)$/m.exec(block)?.[1]?.trim(), branch: /^branch refs\/heads\/(.*)$/m.exec(block)?.[1]?.trim() ?? null }));
  const known = listed.find((w) => w.path && at(w.path).some((p) => mine.includes(p)));
  if (known && existsSync(worktree)) return { worktree, branch: known.branch ?? branch, created: false };
  const hasBranch = (await git(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/" + branch])).code === 0;
  const added = await git(repo, ["worktree", "add", ...(known ? ["-f"] : []), ...(hasBranch ? [worktree, branch] : ["-b", branch, worktree])]);
  if (added.code !== 0) throw new Error("git worktree add " + worktree + " failed: " + firstLine(added.stderr || added.stdout) + "\n" + stuckTree(repo, worktree, branch, listed.find((w) => w.branch === branch)?.path ?? null));
  return { worktree, branch, created: true, newBranch: !hasBranch };
}

export async function dropWorktree(repo, { worktree, branch, created, newBranch }) {
  if (!created) return;
  await git(repo, ["worktree", "remove", "--force", worktree]);
  if (newBranch) await git(repo, ["branch", "-D", branch]);
}

export async function ensureClone(repo, thread, { branch = "wt/" + slugOf(thread), base = "main" } = {}) {
  const dir = repo + "-" + slugOf(thread);
  if (existsSync(dir)) {
    if (!isPrivateClone(dir)) throw new Error(dir + " exists and is not a private clone");
    return { dir, branch, created: false };
  }
  const cloned = await spawnExec(["git", ...SAFE_GIT, "clone", "-q", "--no-hardlinks", "--no-tags", "-b", base, "--", repo, dir]);
  if (cloned.code !== 0) throw new Error("git clone " + repo + " failed: " + firstLine(cloned.stderr || cloned.stdout));
  for (const args of [["config", "loomr.clone", "true"], ["checkout", "-q", "-b", branch]]) {
    const r = await spawnExec(["git", ...SAFE_GIT, "-C", dir, ...args]);
    if (r.code !== 0) { dropClone(dir); throw new Error("git " + args.join(" ") + " in " + dir + " failed: " + firstLine(r.stderr || r.stdout)); }
  }
  return { dir, branch, created: true };
}

export function dropClone(dir) {
  if (!isPrivateClone(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}
