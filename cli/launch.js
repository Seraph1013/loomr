import { realpathSync } from "node:fs";
import { spawnExec } from "./runtime.js";
import { normPath } from "./platform.js";
import { firstLine } from "../mods/spec01-panel/panel.js";

export const AGENTS = {
  claude: (model, prompt) => ["claude", ...(model ? ["--model", model] : []), prompt],
  codex: (model, prompt) => ["codex", ...(model ? ["-m", model] : []), prompt],
  agy: (model, prompt) => ["agy", ...(model ? ["--model", model] : []), "-i", prompt],
  pi: (model, prompt) => ["pi", ...(model ? ["--model", model] : []), prompt],
};
export const DEFAULT_ACCEPT = "Post evidence for each acceptance criterion in the thread.";
export const slugOf = (thread) => thread.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "thread";
export const nameOf = (thread) => slugOf(thread).slice(0, 32).replace(/-+$/, "");
// Same-repo door numbers for a new worker: parent, then needs, then verified-or-evidenced siblings (newest first). No bodies, no cross-repo, no retired threads.
export function relatedThreads(target, threads, limit = 3) {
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
  return out;
}
export const relatedLines = (related) => related.length ? ["Related threads (loomr show <ID> as needed):", ...related.map((r) => "- [" + r.rel + "] " + r.thread + ": " + r.title)] : [];
export const firstPrompt = (thread, accept, related = []) => [
  "You are the worker for thread " + thread + "." + (accept && accept !== DEFAULT_ACCEPT ? " Note: " + accept : ""),
  "You own the implementation. Meet the acceptance criteria by the most efficient, accurate route. Raise `blocked` only for an irreversible action or conflicting requirements.",
  "Run loomr show " + thread + " first: its intent and latest decision are the only requirements. Progress: loomr reply " + thread + " --kind progress. Evidence: loomr reply " + thread + " --kind evidence --cmd <command> --exit <code> --head <commit>. Decision needed: loomr reply " + thread + " --kind blocked --blocked-kind awaiting_approval --option <A> --option <B> --recommend <A>. Non-blocking environment or tool fault: log it with harness-friction --tool <name> \"<symptom>\" and keep going.",
  ...relatedLines(related),
].join("\n");

const git = (dir, args) => spawnExec(["git", "-C", dir, ...args]);

export async function gitRoot(dir) {
  const r = await git(dir, ["rev-parse", "--show-toplevel"]);
  return r.code === 0 ? realpathSync(r.stdout.trim()) : null;
}

export async function ensureWorktree(repo, thread) {
  const slug = slugOf(thread), worktree = repo + "-" + slug, branch = "wt/" + slug;
  const listed = (await git(repo, ["worktree", "list", "--porcelain"])).stdout.split(/\r?\n/).filter((l) => l.startsWith("worktree ")).map((l) => normPath(l.slice(9)));
  if (listed.includes(normPath(worktree))) return { worktree, branch, created: false };
  const hasBranch = (await git(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/" + branch])).code === 0;
  const added = await git(repo, ["worktree", "add", ...(hasBranch ? [worktree, branch] : ["-b", branch, worktree])]);
  if (added.code !== 0) throw new Error("git worktree add " + worktree + " failed: " + firstLine(added.stderr || added.stdout));
  return { worktree, branch, created: true, newBranch: !hasBranch };
}

export async function dropWorktree(repo, { worktree, branch, created, newBranch }) {
  if (!created) return;
  await git(repo, ["worktree", "remove", "--force", worktree]);
  if (newBranch) await git(repo, ["branch", "-D", branch]);
}
