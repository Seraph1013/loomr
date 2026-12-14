// loomr lead: start an interactive lead (agy by default, or claude, codex or pi) in a repo, warm with its L0 brief, guard on.
import { basename } from "node:path";
import { isOrchestrator, nameTerminal, setRole, terminalMarkers } from "./guard.js";

export const DENIED = "Edit,Write,NotebookEdit";
export const ORCH_ROLE = (repo) => `You are the Loomr lead for repo ${repo}, guard on. You do not edit repo code: split work into threads, dispatch workers with loomr, accept on evidence. Delegate research or probing past 3 commands to a read-only subagent or a worker to keep this context clean. The lead skill is the protocol. The L0 brief below is a map, not a task: wait for the user, then answer in their language.`;
export const ORCH_AGENTS = {
  claude: ({ model, prompt, session }) => ["claude", "--disallowedTools", DENIED, ...(model ? ["--model", model] : []), ...(session ? ["--session-id", session] : []), "--append-system-prompt", prompt],
  agy: ({ model, prompt }) => ["agy", ...(model ? ["--model", model] : []), "-i", prompt],
  codex: ({ model, prompt }) => ["codex", ...(model ? ["-m", model] : []), prompt],
  pi: ({ model, prompt }) => ["pi", ...(model ? ["--model", model] : []), prompt],
};

// Guard key: the terminal the lead runs in (hc or rex, which Herdr pins by the marker's terminal);
// outside a terminal claude gets a fresh --session-id to key the marker; agy there has no hook to arm.
export function guardKey(agent, env, uuid = () => crypto.randomUUID()) {
  const terminal = env.HC_TERMINAL_ID || env.REX_BLOCK || null;
  if (terminal) return { session: terminal, terminal, own: false };
  return agent === "claude" ? { session: uuid(), terminal: null, own: true } : null;
}

export function orchPlan({ agent = "agy", model = null, repo, cwd, brief, guard = null, name = null }) {
  const prompt = ORCH_ROLE(repo) + "\n\n" + brief.trim();
  const [cmd, ...args] = ORCH_AGENTS[agent]({ model, prompt, session: guard?.own ? guard.session : null });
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

const spawnTty = (argv, { cwd, env }) => Bun.spawn(argv, { cwd, env, stdio: ["inherit", "inherit", "inherit"] }).exited;

// Arms the guard, runs the agent on this tty, and on exit drops only a marker it created itself, its name included.
export async function startOrch(plan, { file, env, now = Date.now(), spawn = spawnTty }) {
  const g = plan.guard, made = g && !isOrchestrator(file, g.session);
  if (g) setRole(file, g.session, true, { ts: new Date(now).toISOString(), terminal: g.terminal, cwd: plan.cwd, agent: plan.agent, repo: plan.repo, ...(plan.name ? { name: plan.name } : {}) });
  const ignore = () => {};
  process.on("SIGINT", ignore);
  try { return await spawn([plan.cmd, ...plan.args], { cwd: plan.cwd, env }); }
  finally {
    process.off("SIGINT", ignore);
    if (made) { nameTerminal(file, g.terminal ?? g.session, ""); setRole(file, g.session, false); }
  }
}
