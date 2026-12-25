import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Exit } from "./ledger.js";
import { hookCommand, HOOK_MATCHER, loomrExe, setRole } from "./guard.js";
import { isOrchestrator, nameTerminal, terminalMarkers } from "./registry.js";
import { effortArgs } from "./config.js";
import { homeOf } from "./db.js";
import { programOf } from "./box.js";

export const DENIED = "Edit,Write,NotebookEdit";
export const AGY_SETTINGS = JSON.stringify({ permissions: { deny: ["write_file(*)"] } });
export const ORCH_ROLE = (repo, guarded = true) => `You are the Loomr lead, ${guarded ? "guard on" : "guard OFF: nothing stops an edit here but you"}. You do not edit repo code: split work into threads, dispatch workers with loomr, accept on evidence. Delegate research or probing past 3 commands to a read-only subagent or a worker to keep this context clean. The lead skill is the protocol. For user-facing, data, or live-system changes where green tests do not prove live correctness, pass --setpoint "<what must hold live>" (and optional --observe-window) on loomr post; after verify, the thread waits in OBSERVING until closed via loomr observe ok|drift <T> --head <sha>. The L0 brief below is a map, not a task: wait for the user, then answer in their language. The user may set temporary limits on this repo; the newest list you were given binds you, and loomr limit prints it. This session is the Loomr lead for repo ${repo}.`;
const continued = (resume, byId = "--resume") => (resume === true ? ["--continue"] : resume ? [byId, resume] : []);
const WIN = process.platform === "win32";
export const LEAD_FLAG = "LOOMR_LEAD_GUARD", HELD_S = 86_400;
export const briefHookFlag = (home) => "hooks.SessionStart=[{hooks=[{type=\"command\",command=" + JSON.stringify(hookCommand(loomrExe(home), "guard brief")) + ",timeout=10}]}]";
export const leadSettings = (home) => JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup|resume", hooks: [{ type: "command", command: "cmd.exe", args: ["/d", "/s", "/c", hookCommand(loomrExe(home), "guard brief")], timeout: 10 }] }], PreToolUse: [{ matcher: HOOK_MATCHER, hooks: [{ type: "command", command: "cmd.exe", args: ["/d", "/s", "/c", hookCommand(loomrExe(home), "guard") + " || exit 2"], timeout: HELD_S }] }] } });
export function droidSettings({ file, home, model, effort, guard }) {
  const hook = { type: "command", command: 'cmd.exe /d /s /c "' + hookCommand(loomrExe(home), "guard --agent droid") + ' || exit 2"', timeout: HELD_S };
  const value = { ...(guard ? { hooks: { hooksDisabled: false, PreToolUse: [{ matcher: "", hooks: [hook] }] } } : {}), ...(model || effort ? { sessionDefaultSettings: { ...(model ? { model } : {}), ...(effort ? { reasoningEffort: effort } : {}) } } : {}) };
  return { path: join(dirname(file), "lead-settings", (guard?.session ?? "pid-" + process.pid).replace(/[^\w.-]/g, "_") + ".json"), text: JSON.stringify(value, null, 2) + "\n" };
}
export const residualRisk = (agent) => (agent === "codex" || agent === "agy" ? "note: the guard was checked just now and works. If loomr.exe is removed, hangs or crashes while this lead runs, " + agent + " lets its edits through and says nothing; loomr cannot close that here.\n" : "");
export const ORCH_AGENTS = {
  claude: ({ model, effort, prompt, session, resume, held }) => ["claude", "--disallowedTools", DENIED, ...(model ? ["--model", model] : []), ...effortArgs("claude", effort), ...(session ? ["--session-id", session] : []), ...continued(resume), ...(held ? ["--settings", held] : []), "--append-system-prompt", prompt],
  agy: ({ model, effort, prompt, resume }) => ["agy", "--settings", AGY_SETTINGS, ...(model ? ["--model", model] : []), ...effortArgs("agy", effort), ...(resume ? continued(resume) : ["-i", prompt])],
  codex: ({ model, effort, prompt, role, resume, briefing }) => ["codex", ...(resume ? ["resume", resume === true ? "--last" : resume] : []), "--no-daemon", "-c", "developer_instructions=" + JSON.stringify(role), ...(model ? ["-m", model] : []), ...effortArgs("codex", effort), ...(briefing ? ["-c", briefing] : []), ...(resume ? [] : [prompt])],
  pi: ({ model, effort, prompt, session, resume }) => ["pi", "--exclude-tools", "edit,write", ...(model ? ["--model", model] : []), ...effortArgs("pi", effort), ...(session ? ["--session-id", session] : []), ...continued(resume, "--session"), "--append-system-prompt", prompt],
  droid: ({ prompt, resume, droid }) => ["droid", ...(droid ? ["--settings", droid.path] : []), ...(resume === true ? ["--resume", "--last"] : resume ? ["--resume", resume] : []), "--append-system-prompt", prompt],
};

export function guardKey(agent, env, uuid = () => crypto.randomUUID(), resume = null) {
  const terminal = env.HC_TERMINAL_ID || env.REX_BLOCK || null, id = typeof resume === "string" ? resume : null;
  if (terminal) return { session: terminal, terminal, own: false, ...(id ? { resumed: id } : {}) };
  if (resume) return id ? { session: id, terminal: null, own: false } : null;
  return agent === "claude" || agent === "pi" ? { session: uuid(), terminal: null, own: true } : null;
}

export function codexInstructions(env) {
  try { const own = Bun.TOML.parse(readFileSync((env.CODEX_HOME || homeOf(env) + "/.codex") + "/config.toml", "utf8")).developer_instructions; return typeof own === "string" ? own.trim() : ""; } catch { return ""; }
}

export function orchPlan({ agent = "agy", model = null, effort = null, repo, cwd, brief, guard = null, name = null, instructions = "", resume = null, guarded = true, held = null, droid = null, limits = "", briefing = null }) {
  const own = ORCH_ROLE(repo, guarded), role = limits && resume ? own + "\n\n" + limits : own, prompt = resume ? role : [role, limits, brief.trim()].filter(Boolean).join("\n\n");
  const [cmd, ...args] = ORCH_AGENTS[agent]({ model, effort, prompt, role: (instructions ? instructions + "\n\n" : "") + role, session: guard?.own ? guard.session : null, resume, held: guard ? held : null, droid, briefing });
  return { agent, cwd, repo, cmd, args, briefChars: resume ? 0 : brief.length, guard: guard && { session: guard.session, terminal: guard.terminal, ...(guard.resumed ? { resumed: guard.resumed } : {}) }, ...(resume ? { resume } : {}), ...(name ? { name } : {}), ...(droid ? { droid } : {}) };
}

export function otherOrchs(file, { repo, env }) {
  const bare = (t) => t.replace(/^hc:/, ""), out = new Map();
  const self = new Set([env.FEED_TERMINAL, env.HC_TERMINAL_ID, env.REX_BLOCK].filter(Boolean).map(bare));
  for (const m of terminalMarkers(file)) {
    const terminal = bare(m.terminal), agent = m.agent ?? out.get(terminal)?.agent ?? null;
    if (!self.has(terminal) && (m.repo ?? basename(m.cwd ?? "")) === repo) out.set(terminal, { terminal, agent });
  }
  return [...out.values()];
}
export const refusal = (repo, live) => `${repo} already has a live lead: ${live.map((o) => o.terminal + (o.agent ? ` (${o.agent})` : "")).join(", ")}; reuse it, or pass --force to start another`;

const ignore = () => {};
const spawnTty = (argv, { cwd, env }) => Bun.spawn(WIN ? programOf(argv, env) : argv, { cwd, env, stdio: ["inherit", "inherit", "inherit"] }).exited;

function execTty([cmd, ...args], { cwd, env }) {
  process.chdir(cwd);
  const path = Bun.which(cmd, { PATH: env.PATH });
  if (!path) throw new Error("not found on PATH");
  for (const s of ["SIGPIPE", "SIGXFSZ"]) process.on(s, ignore);
  process.execve(path, [cmd, ...args], { ...env });
}
const startTty = process.platform !== "win32" && typeof process.execve === "function" ? execTty : spawnTty;

export async function startOrch(plan, { file, env, now = Date.now(), spawn = startTty, check = null }) {
  const g = plan.guard, made = [];
  for (const key of g ? new Set([g.session, g.resumed ?? g.session]) : []) {
    const fresh = !isOrchestrator(file, key);
    if (setRole(file, key, true, { ts: new Date(now).toISOString(), terminal: g.terminal, cwd: plan.cwd, agent: plan.agent, repo: plan.repo, ...(fresh ? { pid: process.pid } : {}), ...(plan.name ? { name: plan.name } : {}) }) && fresh) made.push(key);
  }
  const undo = () => {
    if (made.length) nameTerminal(file, g.terminal ?? g.session, "");
    for (const key of made) setRole(file, key, false);
    if (plan.droid) rmSync(plan.droid.path, { force: true });
  };
  process.on("SIGINT", ignore);
  try {
    if (plan.droid) { mkdirSync(dirname(plan.droid.path), { recursive: true }); writeFileSync(plan.droid.path, plan.droid.text); }
    const why = check && (await check({ agent: plan.agent, guard: g, cwd: plan.cwd, env }));
    if (why) throw new Exit(1, "lead refused, nothing started: its guard would not stop an edit. " + why[0].toUpperCase() + why.slice(1) + ". To start without a guard, pass --unguarded");
  } catch (e) { process.off("SIGINT", ignore); undo(); throw e; }
  if (WIN && check) process.stderr.write(residualRisk(plan.agent));
  try { return await spawn([plan.cmd, ...plan.args], { cwd: plan.cwd, env: WIN && g ? { ...env, [LEAD_FLAG]: "1" } : env }); }
  catch (e) { throw new Exit(127, `cannot start ${plan.cmd}: ${e.message}`); }
  finally {
    process.off("SIGINT", ignore);
    undo();
  }
}
