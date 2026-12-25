import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { firstLine } from "../core/view.js";
import { terminalRuntime } from "../core/ledger.js";

export const REX_APP = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";

export const RUNTIMES = {
  hc: {
    bin: () => "hc",
    ls: ["ls", "--json"],
    live: (l) => (l.terminals ?? []).filter((t) => t.state === "live").flatMap((t) => [t.address, t.name].filter(Boolean).map((id) => [id, t.status ?? null])),
    send: (id, text) => [["send", id, text]],
    codes: { 9: "blocked" },
    close: (id) => [["kill", id], ["rm", id]],
    launch: ({ cwd, argv, label, name, parent, stateDir = null }) => ["run", "--bg", "--json", ...(parent ? ["--parent", parent, "--outlive-parent"] : ["--no-parent"]), "--no-notify", ...(name ? ["--name", name] : []), "--cwd", cwd, "--label", "thread=" + label, ...(stateDir ? ["--label", "state_dir=" + stateDir] : []), "--", ...argv],
    launched: (o) => o.address,
  },
  rex: {
    bin: (env) => env.REX_BIN || Bun.which("rex") || REX_APP,
    ls: ["block", "ls", "--json"],
    live: (l) => (l.blocks ?? []).map((b) => [b.block_id, null]),
    send: (id, text) => [["send", "-b", id, text], ["send-key", "-b", id, "enter"]],
    codes: {},
    close: (id) => [["block", "close", id]],
    launch: ({ cwd, argv, label }) => ["run", "--json", "--focus=false", "--cwd", cwd, "--label", label, "--", ...argv],
    launched: (o) => o.block_ids?.[0],
  },
};

export function runtimeOf(terminal, choice = "auto") {
  if (choice !== "auto" && !RUNTIMES[choice]) throw new Error("runtime must be auto|" + Object.keys(RUNTIMES).join("|"));
  return choice === "auto" ? terminalRuntime(terminal) : choice;
}

export const SEND_NOTE = {
  blocked: (id) => id + " is waiting on a question or a permission prompt. Answer it first; nothing was sent.",
  box_not_empty: (id) => id + " already has text in its input box. Clear it in the terminal first; nothing was sent.",
  not_found: (id) => id + " is not a live terminal any more; nothing was sent.",
  not_started: (id) => "The text reached " + id + ", but the agent did not start on it: it may still sit in its input box. Look at the terminal before you send it again.",
};
const IDLE = new Set(["idle", "done"]);
const jsonOf = (s) => { try { const o = JSON.parse(String(s ?? "").trim()); return o && typeof o === "object" ? o : null; } catch { return null; } };

export function sendOutcome(id, r, { name = "hc", codes = {} } = {}) {
  const o = jsonOf(r.stdout) ?? jsonOf(r.stderr);
  if (r.code !== 0) {
    const kind = (typeof o?.error?.kind === "string" && o.error.kind) || codes[r.code] || null;
    const said = typeof o?.error?.message === "string" ? o.error.message : firstLine(r.stderr || r.stdout);
    return { ok: false, note: SEND_NOTE[kind]?.(id) ?? (said || name + " exited " + r.code), ...(kind ? { kind } : {}) };
  }
  if (o?.started === false && IDLE.has(o.status)) return { ok: false, note: SEND_NOTE.not_started(id), kind: "not_started" };
  return { ok: true, note: null };
}

function gitTools(name) {
  if (process.platform !== "win32" || (name !== "env" && name !== "sh") || Bun.which(name)) return null;
  for (let at = Bun.which("git"); at && dirname(at) !== at; at = dirname(at)) if (existsSync(join(at, "usr", "bin", name + ".exe"))) return join(at, "usr", "bin");
  return null;
}
export async function spawnExec(cmd) {
  const tools = gitTools(cmd[0]), [argv, more] = tools ? [[join(tools, cmd[0] + ".exe"), ...cmd.slice(1)], { env: { ...process.env, PATH: tools + delimiter + (process.env.PATH ?? "") } }] : [cmd, {}];
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", ...more });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}

const LINE_MOST = 32_000;
export const lineLength = (argv) => argv.reduce((n, a) => n + 3 + a.length + [...a.matchAll(/(\\*)(?:"|$)/g)].reduce((x, m) => x + m[1].length + (m[0].endsWith('"') ? 1 : 0), 0), 0);
export const lineProblem = (argv) => { const n = lineLength(argv); return n > LINE_MOST ? "the worker's command line would have " + n + " characters with its first prompt, and Windows takes about " + LINE_MOST + ". Shorten the note or the user's words, and put long material in a file the thread's body names" : null; };

export function makeRuntime(name, { env = process.env, exec = spawnExec } = {}) {
  const spec = RUNTIMES[name];
  const call = (args) => exec([spec.bin(env), ...args]).catch((err) => ({ code: 127, stdout: "", stderr: String(err.message ?? err) }));
  const errNote = (r) => firstLine(r.stderr || r.stdout) || name + " exited " + r.code;
  const runSteps = async (steps, outcome = (r) => (r.code !== 0 ? { ok: false, note: errNote(r) } : { ok: true, note: null })) => {
    for (const args of steps) {
      const out = outcome(await call(args));
      if (!out.ok) return out;
    }
    return { ok: true, note: null };
  };
  const runtime = {
    name,
    async liveStatus() {
      const r = await call(spec.ls);
      if (r.code !== 0) return new Map();
      try { return new Map(spec.live(JSON.parse(r.stdout))); } catch { return new Map(); }
    },
    async liveTerminals() { return [...(await runtime.liveStatus()).keys()]; },
    async isLive(id) { return (await runtime.liveTerminals()).includes(id); },
    send: (id, text) => runSteps(spec.send(id, text), (r) => sendOutcome(id, r, { name, codes: spec.codes })),
    close: (id) => runSteps(spec.close(id)),
    async launch(job) {
      const long = process.platform === "win32" ? lineProblem(spec.launch(job)) : null;
      if (long) return { ok: false, id: null, note: long };
      const r = await call(spec.launch(job));
      let id = null;
      try { id = spec.launched(JSON.parse(r.stdout)) ?? null; } catch {}
      return r.code !== 0 || !id ? { ok: false, id: null, note: errNote(r) } : { ok: true, id, note: null };
    },
  };
  return runtime;
}
