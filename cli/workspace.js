import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { DEFAULT_FILE, appendEvent, makeEvent, readEvents, readFeed, readThreads } from "./ledger.js";
import { tryLock } from "./db.js";
import { makeRuntime, spawnExec } from "./runtime.js";
import { terminalMarkers } from "./registry.js";
import { bare, findCheckout, gitRepoName, listLiveOrchestrators, SHELLS } from "./terminals.js";
import { addBotRepo, readBots, readWorkspaceRoot } from "./config.js";
import { initContract } from "./contract.js";
import { kvAll, kvPut } from "./store.js";
import { REPO_RE } from "./chat.js";
import { isDir } from "./skills.js";
import { selfArgv } from "./confine.js";
import { betaTrust, foldWorkspaces, isValidWorkspaceSlug, knownRepos, planWorkspaces, WORKSPACE_SLUG_RE } from "../core/workspace.js";
import { oneLine } from "../core/view.js";
import { homeOf } from "./db.js";

const DIRS = "workspace_dir";
const statOf = (p) => { try { return lstatSync(p); } catch { return null; } };
const folder = (p) => typeof p === "string" && isAbsolute(p) && !p.includes("\0") && isDir(p);
const leadName = (repo) => "lead-" + repo;
const flag = (v) => v === undefined || typeof v === "boolean";
const refuse = (code, error, more = {}) => ({ ok: false, code, error, ...more });

export const rememberDir = (file, repo, dir) => kvPut(file, DIRS, repo, { repo, dir, ts: new Date().toISOString() });

function liveIds(terminals) {
  const live = new Set();
  for (const t of terminals ?? []) if (t?.state === "live") for (const id of [t.address, t.name]) if (id) live.add(bare(id));
  return live;
}

export function workersOf({ repo, leads, threads, terminals }) {
  const live = liveIds(terminals), heads = new Set(leads.map(bare)), out = new Set();
  for (const t of threads) if (t.repo === repo && !t.retired && t.terminal && live.has(bare(t.terminal)) && !heads.has(bare(t.terminal))) out.add(bare(t.terminal));
  for (const t of terminals ?? []) {
    if (t?.state !== "live" || !t.address || !t.parent || !heads.has(bare(t.parent)) || heads.has(bare(t.address))) continue;
    if (t.agent && !SHELLS.has(String(t.agent).toLowerCase())) out.add(bare(t.address));
  }
  return [...out].sort();
}

function dirCandidates({ file, env, events, repo }) {
  const kept = kvAll(file, DIRS).filter((x) => x?.repo === repo).map((x) => x.dir);
  const marked = terminalMarkers(file).filter((m) => m.repo === repo && m.cwd).sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? ""))).map((m) => m.cwd);
  const ready = events.filter((e) => e.kind === "workspace_ready" && e.repo === repo && e.workspace?.dir).map((e) => e.workspace.dir).reverse();
  let root = null;
  try { root = readWorkspaceRoot(env); } catch {}
  const guess = [root && join(root, repo), join(homeOf(env) || homedir(), repo)].filter((d) => d && gitRepoName(d) === repo);
  return [...kept, ...marked, ...ready, ...guess];
}

export async function workspaceList({ file, env, exec, terminals, leads = null }) {
  const { events, threads } = readFeed(file);
  const orchs = (leads ?? (await listLiveOrchestrators({ file, env, exec, terminals }))).filter((o) => o.guarded && o.repo);
  let roster = [];
  try { roster = readBots(env).flatMap((b) => b.repos); } catch {}
  const kept = kvAll(file, DIRS).map((x) => x?.repo).filter(Boolean);
  const repos = new Set([...knownRepos(events, roster), ...kept, ...orchs.map((o) => o.repo)].filter((r) => REPO_RE.test(r)));
  const out = [];
  for (const repo of [...repos].sort()) {
    const mine = orchs.filter((o) => o.repo === repo), ids = mine.map((o) => o.terminal);
    const dir = mine.map((o) => o.cwd).find(folder) ?? dirCandidates({ file, env, events, repo }).find(folder) ?? null;
    if (!dir && !mine.length) continue;
    out.push({ repo, dir, active: mine.length > 0, leads: ids, workers: mine.length ? workersOf({ repo, leads: ids, threads, terminals }).length : 0 });
  }
  return out;
}

async function launchLead({ env, exec, repo, dir, resume, force }) {
  const argv = [...selfArgv(), "lead", "--dir", dir, "--repo", repo, ...(force ? ["--force"] : []), ...(resume ? ["--resume"] : [])];
  return makeRuntime("hc", { env, exec }).launch({ cwd: dir, argv, label: leadName(repo), name: leadName(repo) });
}

async function createDir({ env, exec, slug }) {
  let root;
  try { root = readWorkspaceRoot(env); } catch (e) { return refuse(500, String(e?.message ?? e)); }
  mkdirSync(root, { recursive: true });
  const realRoot = realpathSync(root), dir = join(root, slug), st = statOf(dir);
  if (st?.isSymbolicLink()) return refuse(409, dir + " is a symbolic link: nothing was changed");
  if (st && !st.isDirectory()) return refuse(409, dir + " exists and is not a folder: nothing was changed");
  if (st && readdirSync(dir).length) return refuse(409, dir + " exists and is not empty: open it as an existing folder instead");
  if (!st) mkdirSync(dir);
  if (realpathSync(dir) !== join(realRoot, slug)) return refuse(409, dir + " does not sit right under " + root + ": nothing more was done");
  const git = await exec(["git", "init", "--quiet", "--", dir]).catch((e) => ({ code: 127, stderr: String(e?.message ?? e) }));
  if (git.code !== 0 || !statOf(join(dir, ".git"))) return refuse(500, "git init " + dir + " failed: " + String(git.stderr || git.stdout || "exit " + git.code).trim());
  const init = initContract(dir);
  if (!init.ok) return refuse(500, "loomr init " + dir + " failed: " + init.error);
  return { ok: true, dir };
}

export async function openWorkspace({ file, env, exec, terminals, input }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return refuse(400, "open needs a JSON object body");
  const { create, slug, repo: named, dir: given, resume, force } = input;
  if (!flag(resume) || !flag(force) || !flag(create)) return refuse(400, "resume, force and create are booleans when set");
  if (create && (named !== undefined || given !== undefined)) return refuse(400, "a new workspace takes {create: true, slug}, with no repo or dir");
  if (create && !isValidWorkspaceSlug(slug)) return refuse(400, "slug must match " + WORKSPACE_SLUG_RE.source);
  if (!create && named === undefined && given === undefined) return refuse(400, "open needs {repo}, {dir} or {create: true, slug}");
  if (named !== undefined && (typeof named !== "string" || !REPO_RE.test(named))) return refuse(400, "repo must match " + REPO_RE.source);
  if (given !== undefined && (typeof given !== "string" || !isAbsolute(given) || given.includes("\0"))) return refuse(400, "dir must be an absolute path");
  const known = await workspaceList({ file, env, exec, terminals });
  let repo = create ? slug : named, dir = given === undefined ? null : resolve(given);
  if (create && known.some((w) => w.repo === repo)) return refuse(409, "a workspace named " + repo + " exists: open it instead");
  if (dir && !folder(dir)) return refuse(404, "not a folder: " + dir);
  if (dir && !repo) repo = gitRepoName(dir) ?? basename(dir);
  if (!REPO_RE.test(repo ?? "")) return refuse(400, "cannot name a workspace for " + dir + ": pass repo matching " + REPO_RE.source);
  const here = known.find((w) => w.repo === repo);
  if (here?.active && !force) return refuse(409, repo + " already has a live Lead: " + here.leads.join(", "), { leads: here.leads });
  if (!create && !dir) dir = here?.dir ?? null;
  if (!create && !dir) return refuse(404, "no checkout of " + repo + " is known: open it by its folder");
  if (create) {
    const made = await createDir({ env, exec, slug });
    if (!made.ok) return made;
    dir = made.dir;
  }
  const r = await launchLead({ env, exec, repo, dir, resume: resume === true, force: force === true });
  if (!r.ok) return refuse(502, "the Lead of " + repo + " did not start: " + r.note);
  rememberDir(file, repo, dir);
  return { ok: true, repo, dir, terminal: r.id, created: create === true, resumed: resume === true };
}

export async function closeWorkspace({ file, env, exec, terminals, input }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return refuse(400, "close needs a JSON object body");
  const { repo, stopWorkers } = input;
  if (typeof repo !== "string" || !REPO_RE.test(repo)) return refuse(400, "repo must match " + REPO_RE.source);
  if (!flag(stopWorkers)) return refuse(400, "stopWorkers is a boolean when set");
  const orchs = (await listLiveOrchestrators({ file, env, exec, terminals })).filter((o) => o.guarded && o.repo === repo);
  if (!orchs.length) return refuse(409, repo + " has no live Lead: it is closed already");
  const leads = orchs.map((o) => o.terminal), workers = workersOf({ repo, leads, threads: readThreads(file), terminals });
  const dir = orchs.map((o) => o.cwd).find(folder);
  if (dir) rememberDir(file, repo, dir);
  const hc = makeRuntime("hc", { env, exec }), stop = async (ids) => {
    const done = [], failed = [];
    for (const id of ids) { const r = await hc.close(id); if (r.ok) done.push(id); else failed.push(id + ": " + r.note); }
    return { done, failed };
  };
  const lead = await stop(leads), crew = stopWorkers === true ? await stop(workers) : { done: [], failed: [] };
  const out = { repo, stoppedLeads: lead.done, stoppedWorkers: crew.done, keptWorkers: stopWorkers === true ? [] : workers };
  const failed = [...lead.failed, ...crew.failed];
  return failed.length ? refuse(502, "hc could not stop " + failed.join("; "), out) : { ok: true, ...out };
}

const WS_AUTHOR = "loomr-workspace";
export async function liveLead({ file, repo, env, exec }) {
  const live = await makeRuntime("hc", { env, exec }).liveStatus(), alive = (t) => live.has(t) || live.has("hc:" + t) || live.has(t.replace(/^hc:/, ""));
  return live.has(leadName(repo)) || terminalMarkers(file).some((m) => m.terminal && (m.repo ?? basename(m.cwd ?? "")) === repo && alive(m.terminal));
}
export const startLead = ({ dir, repo, thread, env, exec }) => makeRuntime("hc", { env, exec }).launch({ cwd: dir, argv: [...selfArgv(), "lead"], label: thread, name: leadName(repo) });
const lstatOf = (p) => { try { return lstatSync(p); } catch (e) { if (e.code === "ENOENT") return null; throw e; } };

export async function tickWorkspaces({ file = DEFAULT_FILE, env = process.env, exec = spawnExec, dryRun = false, now = () => Date.now(), startLeadFn = startLead, leadsLive = liveLead, onStep = () => {}, root = null } = {}) {
  const events = readEvents(file), at = new Date(now()).toISOString();
  let roster = [];
  try { roster = readBots(env); } catch {}
  const known = knownRepos(events, roster.flatMap((b) => b.repos));
  const first = foldWorkspaces(events, { knownRepos: known, liveOrchs: [], now: at }), live = [];
  for (const w of first.values()) if ((w.state === "S2" || w.state === "S5") && (w.state === "S2" || w.wakes.some((r) => !r.done && !r.expired)) && (await leadsLive({ file, repo: w.slug, env, exec }))) live.push(w.slug);
  const workspaces = foldWorkspaces(events, { knownRepos: known, liveOrchs: live, now: at }), trust = new Map();
  const plan = planWorkspaces({ workspaces, trustOf: (bot) => trust.get(bot) ?? trust.set(bot, betaTrust(events, bot, { now: at })).get(bot) });
  if (dryRun || !plan.length) return { action: "workspaces", steps: plan, ...(dryRun ? { dryRun: true } : {}) };
  const unlock = tryLock(file, "workspace");
  if (!unlock) return { action: "busy" };
  try {
    const write = (step, kind, fields, key = null) => appendEvent(file, key, () => makeEvent({ author: WS_AUTHOR, role: "system", terminal: null, thread: step.thread, repo: step.slug, kind, idempotency_key: key, ...fields }, now()));
    const hold = async (step, op, reason, dir = null) => { await write(step, "workspace_hold", { body: reason, workspace: { op, of: step.proposal, dir } }); return { held: reason }; };
    const out = [];
    for (const step of plan) {
      if (step.action === "ask_wake") out.push({ ...step, ...(await hold(step, "wake", "The Lead of " + step.slug + " is dormant and " + step.bot + " proposed this; " + step.bot + "'s record does not let it wake the Lead alone. Confirm to wake it.")) });
      else if (step.action === "nucleate") out.push({ ...step, ...(await nucleate(step, { file, env, exec, root: root ?? readWorkspaceRoot(env), startLeadFn, leadsLive, onStep, hold, write })) });
      else if (step.action === "wake") out.push({ ...step, ...(await wake(step, { file, env, exec, root, startLeadFn, leadsLive, hold, write })) });
    }
    return { action: "workspaces", steps: out };
  } finally { unlock(); }
}

async function nucleate(step, { file, env, exec, root, startLeadFn, leadsLive, onStep, hold, write }) {
  const { slug } = step, dir = join(root, slug);
  if (!isValidWorkspaceSlug(slug)) return hold(step, "create", "refused: " + JSON.stringify(slug) + " is not a workspace slug");
  mkdirSync(root, { recursive: true });
  const realRoot = realpathSync(root), here = () => lstatOf(dir), git = join(dir, ".git");
  let st = here();
  if (st?.isSymbolicLink()) return hold(step, "create", dir + " is a symbolic link: nothing was changed", dir);
  if (st && !st.isDirectory()) return hold(step, "create", dir + " exists and is not a folder: nothing was changed", dir);
  if (realpathSync(dirname(dir)) !== realRoot) return hold(step, "create", dir + " does not sit right under " + root + ": nothing was changed", dir);
  if (st && !lstatOf(git) && readdirSync(dir).length) return hold(step, "create", dir + " exists, is not empty and is not a git repo: nothing was changed. Empty or move it, then confirm again", dir);
  if (lstatOf(git)?.isSymbolicLink()) return hold(step, "create", git + " is a symbolic link: nothing was changed", dir);
  if (!st) {
    try { mkdirSync(dir); } catch (e) { if (e.code !== "EEXIST") throw e; }
    st = here();
    if (!st?.isDirectory() || st.isSymbolicLink() || realpathSync(dir) !== join(realRoot, slug)) return hold(step, "create", dir + " changed under the tick: nothing more was done", dir);
  }
  await onStep("mkdir", step);
  if (!lstatOf(git)) {
    const r = await exec(["git", "init", "--quiet", "--", dir]);
    if (r.code !== 0 || !lstatOf(git)) return hold(step, "create", "git init " + dir + " failed: " + oneLine(r.stderr || r.stdout || "exit " + r.code), dir);
  }
  await onStep("git", step);
  if (!(await leadsLive({ file, repo: slug, env, exec }))) {
    const r = await startLeadFn({ file, dir, repo: slug, thread: step.thread, env, exec });
    if (!r?.ok) return hold(step, "create", "the Lead of " + slug + " did not start: " + (r?.note ?? "no answer"), dir);
  }
  await onStep("lead", step);
  const scoped = addBotRepo(env, step.bot.replace(/^bot:/, ""), slug);
  await onStep("scope", step);
  await write(step, "workspace_ready", { body: "Workspace " + slug + " is ready at " + dir + ": git, its Lead, and " + step.bot + (scoped.bot ? " may act in it" : " is no longer on the roster"), workspace: { op: "create", of: step.proposal, dir } }, "workspace_ready:" + step.proposal);
  return { dir, ready: true };
}

async function wake(step, { file, env, exec, root, startLeadFn, leadsLive, hold, write }) {
  const dir = step.dir || (await findCheckout({ file, repo: step.slug, env, exec, root }));
  if (!dir) return hold(step, "wake", "the Lead of " + step.slug + " cannot be woken: no checkout of it was found");
  if (!(await leadsLive({ file, repo: step.slug, env, exec }))) {
    const r = await startLeadFn({ file, dir, repo: step.slug, thread: step.thread, env, exec });
    if (!r?.ok) return hold(step, "wake", "the Lead of " + step.slug + " did not start: " + (r?.note ?? "no answer"), dir);
  }
  await write(step, "workspace_ready", { body: "Woke the Lead of " + step.slug + " for " + step.bot + "'s proposal", workspace: { op: "wake", of: step.proposal, dir } }, "workspace_ready:" + step.proposal);
  return { dir, woken: true };
}
