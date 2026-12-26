import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, externalize, makeEvent } from "./ledger.js";
import { openDb } from "./db.js";
import { SAFE_GIT, drainOutbox, isPrivateClone, outboxRoot, readOutboxMeta } from "./confine.js";
import { bundleMain } from "./box.js";
import { spawnExec } from "./runtime.js";
import { askedHead } from "../core/ledger.js";
import { clip, oneLine } from "../core/view.js";

const AUTHOR = "loomr", MAIN = "refs/heads/main", CLONE_BRANCH = /^wt\/[a-z0-9]+(-[a-z0-9]+)*$/;

export async function hostSide({ file, slug, repoDir, clone }) {
  const root = outboxRoot(file), bundle = join(root, slug + ".main.bundle"), head = async (dir, ref) => { const r = await spawnExec(["git", ...SAFE_GIT, "-C", dir, "rev-parse", "--verify", "--quiet", ref + "^{commit}"]); return r.code === 0 ? r.stdout.trim() : null; };
  const base = (clone.created ? await head(repoDir, MAIN) : readOutboxMeta(join(root, slug))?.base) ?? null;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  await bundleMain(bundle, repoDir, spawnExec, base);
  return { bundle, meta: { origin: repoDir, branch: clone.branch, base } };
}

async function takeOver({ clone, origin, branch }) {
  if (!CLONE_BRANCH.test(branch ?? "") || !isPrivateClone(clone)) return "the clone " + clone + " has no branch to take over";
  const r = await spawnExec(["git", ...SAFE_GIT, "-C", origin, "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--", clone, "+refs/heads/" + branch + ":refs/heads/" + branch]);
  return r.code === 0 ? null : oneLine(r.stderr || r.stdout) || "git fetch exited " + r.code;
}

export async function drainOutboxes(file) {
  const root = outboxRoot(file);
  if (!existsSync(root)) return null;
  openDb(file);
  return drainOutbox(root, { check: makeEvent, append: async (fields, meta) => {
    const lost = fields.kind === "evidence" && meta?.clone && meta.origin ? await takeOver(meta) : null;
    if (lost) appendEvent(file, null, () => makeEvent({ kind: "progress", role: "system", author: AUTHOR, thread: meta.thread, repo: meta.repo, body: "loomr could not take the commits of " + meta.author + " over from " + meta.clone + ": " + clip(lost, 300) }));
    return appendEvent(file, fields.idempotency_key, (feed) => makeEvent(externalize(feed, { ...fields, blocked_head: fields.blocked_head ?? askedHead(fields.blocked_kind, feed.thread(fields.thread)) }))).event;
  } });
}
