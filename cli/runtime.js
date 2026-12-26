import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { clip, firstLine } from "../core/view.js";
import { terminalRuntime } from "../core/ledger.js";
import { jobAround } from "./win32.js";

export const REX_APP = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";

export const RUNTIMES = {
  hc: {
    bin: () => "hc",
    ls: ["ls", "--json"],
    rows: "terminals",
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
    rows: "blocks",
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
const ANSWER_MS = 15_000, SLOWER_MS = { run: 30_000, kill: 30_000, send: 75_000 };
export function answerLimit(argv) {
  const program = basename(String(argv[0])).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
  if (program !== "hc" && program !== "rex" && argv[0] !== process.env.REX_BIN) return null;
  const own = argv[1] === "interrupt" ? Number(argv[argv.indexOf("--timeout") + 1]) : 0;
  return (SLOWER_MS[argv[1]] ?? ANSWER_MS) + (own > 0 ? own * 1000 : 0);
}

export async function spawnExec(cmd, { limitMs = answerLimit(cmd) } = {}) {
  const tools = gitTools(cmd[0]), [argv, more] = tools ? [[join(tools, cmd[0] + ".exe"), ...cmd.slice(1)], { env: { ...process.env, PATH: tools + delimiter + (process.env.PATH ?? "") } }] : [cmd, {}];
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", ...more });
  const out = new Response(proc.stdout).text(), err = new Response(proc.stderr).text();
  const done = Promise.all([out, err, proc.exited]).then(([stdout, stderr, code]) => ({ code, stdout, stderr }));
  if (!limitMs) return done;
  const job = process.platform === "win32" ? jobAround(proc.pid) : null;
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      job?.kill();
      proc.kill("SIGKILL");
      proc.unref();
      done.catch(() => {});
      resolve({ code: 124, stdout: "", stderr: basename(cmd[0]) + " " + (cmd[1] ?? "") + " timed out after " + limitMs / 1000 + "s" });
    }, limitMs);
  });
  try { return await Promise.race([done, late]); }
  finally { clearTimeout(timer); job?.close(); }
}

export class NoAnswer extends Error {}
export const noAnswer = (name, why) => name + " did not answer: " + why;

const LINE_MOST = 32_000;
export const lineLength = (argv) => argv.reduce((n, a) => n + 3 + a.length + [...a.matchAll(/(\\*)(?:"|$)/g)].reduce((x, m) => x + m[1].length + (m[0].endsWith('"') ? 1 : 0), 0), 0);
export const lineProblem = (argv) => { const n = lineLength(argv); return n > LINE_MOST ? "the worker's command line would have " + n + " characters with its first prompt, and Windows takes about " + LINE_MOST + ". Shorten the note or the user's words, and put long material in a file the thread's body names" : null; };

const START_MS = 60_000, LOOK_MS = 400;
const reported = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };
export async function startReport({ id, ready, look, startMs = START_MS, lookMs = LOOK_MS }) {
  const until = Date.now() + startMs, said = () => { const r = reported(ready); return r && (r.ok ? { ok: true } : { ok: false, why: r.why }); };
  for (let next = 0, blind = 0; ;) {
    const r = said();
    if (r) return r;
    if (Date.now() >= next) {
      const t = await look(id);
      if (t.gone) return said() ?? { ok: false, why: t.gone };
      if (!t.known && ++blind >= 3) return { ok: true, unsure: "hc does not say whether the worker started" };
      next = Date.now() + (t.known ? lookMs : 0);
      if (Date.now() >= until) return { ok: true, unsure: "the worker's terminal is up, but after " + Math.round(startMs / 1000) + "s its program had not started yet. Look at the terminal; do not dispatch the thread again meanwhile" };
    }
    await Bun.sleep(20);
  }
}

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
    async query() {
      const r = await call(spec.ls), list = r.code === 0 ? jsonOf(r.stdout)?.[spec.rows] : null;
      if (Array.isArray(list) && list.every((x) => x && typeof x === "object")) return { ok: true, list, why: null };
      return { ok: false, list: [], why: clip(r.code === 0 ? spec.ls.join(" ") + " printed no list of " + spec.rows : errNote(r), 160) };
    },
    async status() {
      const { ok, list, why } = await runtime.query();
      return { ok, live: new Map(spec.live({ [spec.rows]: list })), why };
    },
    async liveStatus() {
      const { ok, live, why } = await runtime.status();
      if (!ok) throw new NoAnswer(noAnswer(name, why));
      return live;
    },
    async liveTerminals() { return [...(await runtime.liveStatus()).keys()]; },
    async isLive(id) { return (await runtime.liveTerminals()).includes(id); },
    send: (id, text) => runSteps(spec.send(id, text), (r) => sendOutcome(id, r, { name, codes: spec.codes })),
    close: (id) => runSteps(spec.close(id)),
    async launch(job) {
      const long = process.platform === "win32" ? lineProblem(spec.launch(job)) : null;
      if (long) return { ok: false, id: null, note: long };
      const at = process.platform === "win32" && name === "hc" ? job.argv.slice(0, 3).indexOf("confine") : -1, ready = at < 0 ? null : join(tmpdir(), "loomr-start-" + crypto.randomUUID() + ".json");
      const r = await call(spec.launch(ready ? { ...job, argv: [...job.argv.slice(0, at + 1), "--ready", ready, ...job.argv.slice(at + 1)] } : job));
      let id = null;
      try { id = spec.launched(JSON.parse(r.stdout)) ?? null; } catch {}
      if (r.code !== 0 || !id) return { ok: false, id: null, note: errNote(r) };
      if (!ready) return { ok: true, id, note: null };
      const look = async (t) => {
        const g = await call(["get", t, "--json"]), o = jsonOf(g.stdout) ?? jsonOf(g.stderr);
        if (o?.error?.kind === "not_found") return { known: true, gone: "its terminal " + t + " is gone" };
        if (g.code !== 0 || typeof o?.state !== "string") return { known: false };
        return { known: true, gone: o.state === "live" ? null : "its terminal ended" + (Number.isInteger(o.exit_code) ? " with exit " + o.exit_code : "") + " before the program started" };
      };
      const start = await startReport({ id, ready, look });
      rmSync(ready, { force: true });
      if (start.ok) return { ok: true, id, note: null, ...(start.unsure ? { unsure: start.unsure } : {}) };
      for (const args of spec.close(id)) await call(args);
      return { ok: false, id: null, note: "the worker did not start: " + start.why };
    },
  };
  return runtime;
}
