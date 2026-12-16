// loomr lead: start an interactive lead (agy by default, or claude, codex or pi) in a repo, warm with its L0 brief, guard on.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Exit } from "./feed.js";
import { IS_WIN, homeDir, resolveWinSpawn, whichBin } from "./platform.js";
import { isOrchestrator, nameTerminal, setRole, terminalMarkers } from "./guard.js";

export const DENIED = "Edit,Write,NotebookEdit";
// AGY: the one rule that stops both edit_file and write_file (edit_file(*) and bare names match nothing); it is added to
// the user's own permissions for this session only, and run_command stays as it was.
export const AGY_SETTINGS = JSON.stringify({ permissions: { deny: ["write_file(*)"] } });
export const ORCH_ROLE = (repo) => `You are the Loomr lead for repo ${repo}, guard on. You do not edit repo code: split work into threads, dispatch workers with loomr, accept on evidence. Delegate research or probing past 3 commands to a read-only subagent or a worker to keep this context clean. The lead skill is the protocol. The L0 brief below is a map, not a task: wait for the user, then answer in their language.`;
export const ORCH_AGENTS = {
  claude: ({ model, prompt, session }) => ["claude", "--disallowedTools", DENIED, ...(model ? ["--model", model] : []), ...(session ? ["--session-id", session] : []), "--append-system-prompt", prompt],
  agy: ({ model, prompt }) => ["agy", "--settings", AGY_SETTINGS, ...(model ? ["--model", model] : []), "-i", prompt],
  // Codex has no flag that takes apply_patch away, and -s read-only stops loomr, hc and git too: its PreToolUse hook blocks
  // the edits, and the role sits in developer_instructions, which compaction keeps. A JSON string is a TOML one.
  // --no-daemon: in the shared background server the hook could not tell this terminal from another.
  codex: ({ model, prompt, role }) => ["codex", "--no-daemon", "-c", "developer_instructions=" + JSON.stringify(role), ...(model ? ["-m", model] : []), prompt],
  pi: ({ model, prompt }) => ["pi", ...(model ? ["--model", model] : []), prompt],
};

// Guard key: the terminal the lead runs in (hc or rex, which Herdr pins by the marker's terminal);
// outside a terminal claude gets a fresh --session-id to key the marker; agy and codex take no id, so nothing arms their hook there.
export function guardKey(agent, env, uuid = () => crypto.randomUUID()) {
  const terminal = env.HC_TERMINAL_ID || env.REX_BLOCK || null;
  if (terminal) return { session: terminal, terminal, own: false };
  return agent === "claude" ? { session: uuid(), terminal: null, own: true } : null;
}

// The user's own developer_instructions: -c replaces the key, so the role is put after them.
export function codexInstructions(env) {
  try { const own = Bun.TOML.parse(readFileSync(join(env.CODEX_HOME || join(homeDir(env), ".codex"), "config.toml"), "utf8")).developer_instructions; return typeof own === "string" ? own.trim() : ""; } catch { return ""; }
}

export function orchPlan({ agent = "agy", model = null, repo, cwd, brief, guard = null, name = null, instructions = "" }) {
  const role = ORCH_ROLE(repo), prompt = role + "\n\n" + brief.trim();
  const [cmd, ...args] = ORCH_AGENTS[agent]({ model, prompt, role: (instructions ? instructions + "\n\n" : "") + role, session: guard?.own ? guard.session : null });
  return { agent, cwd, repo, cmd, args, briefChars: brief.length, guard: guard && { session: guard.session, terminal: guard.terminal }, ...(name ? { name } : {}) };
}

// One repo, one lead: the markers of the same repo in other terminals, one per terminal as {terminal, agent}, live or
// not (the caller asks the runtime). A `loomr guard on` marker records no repo: its cwd names it, as it does for `loomr lead`.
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
const spawnTty = (argv, { cwd, env }) => {
  if (!IS_WIN) return Bun.spawn(argv, { cwd, env, stdio: ["inherit", "inherit", "inherit"] }).exited;
  const resolved = resolveWinSpawn(argv, env);
  if (!whichBin(argv[0], env) || !whichBin(resolved[0], env)) return Promise.reject(new Error("not found on PATH"));
  return Bun.spawn(resolved, { cwd, env, stdio: ["inherit", "inherit", "inherit"] }).exited;
};

// Becomes the agent: same pid, no loomr process above it, so hc sees the agent itself in the foreground. Returns only by throwing.
function execTty([cmd, ...args], { cwd, env }) {
  process.chdir(cwd);
  const path = Bun.which(cmd, { PATH: env.PATH });
  if (!path) throw new Error("not found on PATH");
  // Bun ignores these two, and an ignored signal stays ignored across exec; a handled one goes back to its default.
  for (const s of ["SIGPIPE", "SIGXFSZ"]) process.on(s, ignore);
  process.execve(path, [cmd, ...args], { ...env });
}
const startTty = process.platform !== "win32" && typeof process.execve === "function" ? execTty : spawnTty;   // an older Bun has no execve

// Arms the guard and hands this tty to the agent. The marker it creates ends with this pid, which is the agent's after the exec;
// when the agent could not start, or ran as a child, the marker is dropped here, its name included.
export async function startOrch(plan, { file, env, now = Date.now(), spawn = startTty }) {
  const g = plan.guard, made = g && !isOrchestrator(file, g.session);
  if (g) setRole(file, g.session, true, { ts: new Date(now).toISOString(), terminal: g.terminal, cwd: plan.cwd, agent: plan.agent, repo: plan.repo, ...(made ? { pid: process.pid } : {}), ...(plan.name ? { name: plan.name } : {}) });
  process.on("SIGINT", ignore);
  try { return await spawn([plan.cmd, ...plan.args], { cwd: plan.cwd, env }); }
  catch (e) { throw new Exit(127, `cannot start ${plan.cmd}: ${e.message}`); }
  finally {
    process.off("SIGINT", ignore);
    if (made) { nameTerminal(file, g.terminal ?? g.session, ""); setRole(file, g.session, false); }
  }
}
