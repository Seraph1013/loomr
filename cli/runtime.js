import { firstLine } from "../mods/spec01-panel/panel.js";
import { IS_WIN, whichBin, resolveWinSpawn } from "./platform.js";

export const REX_APP = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";

export const RUNTIMES = {
  hc: {
    bin: (env) => (IS_WIN ? whichBin("hc", env) || "hc" : "hc"),
    ls: ["ls", "--json"],
    live: (l) => (l.terminals ?? []).filter((t) => t.state === "live").flatMap((t) => [t.address, t.name].filter(Boolean).map((id) => [id, t.status ?? null])),
    send: (id, text) => [["send", id, text]],
    close: (id) => [["kill", id], ["rm", id]],
    launch: ({ cwd, argv, label, agent, name, parent }) => ["run", "--bg", "--json", ...(parent ? ["--parent", parent, "--outlive-parent"] : ["--no-parent"]), "--no-notify", ...(name ? ["--name", name] : []), "--cwd", cwd, "--label", "thread=" + label, ...(agent ? ["--label", "agent=" + agent] : []), "--", ...argv],
    launched: (o) => o.address,
  },
  rex: {
    bin: (env) => env.REX_BIN || Bun.which("rex") || REX_APP,
    ls: ["block", "ls", "--json"],
    live: (l) => (l.blocks ?? []).map((b) => [b.block_id, null]),
    send: (id, text) => [["send", "-b", id, text], ["send-key", "-b", id, "enter"]],
    close: (id) => [["block", "close", id]],
    launch: ({ cwd, argv, label }) => ["run", "--json", "--focus=false", "--cwd", cwd, "--label", label, "--", ...argv],
    launched: (o) => o.block_ids?.[0],
  },
};

export function runtimeOf(terminal, choice = "auto") {
  if (choice !== "auto" && !RUNTIMES[choice]) throw new Error("runtime must be auto|" + Object.keys(RUNTIMES).join("|"));
  return choice === "auto" ? (terminal.startsWith("block:") ? "rex" : "hc") : choice;
}

export async function spawnExec(cmd) {
  const proc = Bun.spawn(IS_WIN ? resolveWinSpawn(cmd) : cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}

export function makeRuntime(name, { env = process.env, exec = spawnExec } = {}) {
  const spec = RUNTIMES[name];
  const call = (args) => exec([spec.bin(env), ...args]).catch((err) => ({ code: 127, stdout: "", stderr: String(err.message ?? err) }));
  const errNote = (r) => firstLine(r.stderr || r.stdout) || name + " exited " + r.code;
  const runSteps = async (steps) => {
    for (const args of steps) {
      const r = await call(args);
      if (r.code !== 0) return { ok: false, note: errNote(r) };
    }
    return { ok: true, note: null };
  };
  const runtime = {
    name,
    // Live terminal id → runtime status (hc: working|idle|done|…; rex: null).
    async liveStatus() {
      const r = await call(spec.ls);
      if (r.code !== 0) return new Map();
      try { return new Map(spec.live(JSON.parse(r.stdout))); } catch { return new Map(); }
    },
    async liveTerminals() { return [...(await runtime.liveStatus()).keys()]; },
    async isLive(id) { return (await runtime.liveTerminals()).includes(id); },
    send: (id, text) => runSteps(spec.send(id, text)),
    close: (id) => runSteps(spec.close(id)),
    async launch(job) {
      const r = await call(spec.launch(job));
      let id = null;
      try { id = spec.launched(JSON.parse(r.stdout)) ?? null; } catch {}
      return r.code !== 0 || !id ? { ok: false, id: null, note: errNote(r) } : { ok: true, id, note: null };
    },
  };
  return runtime;
}
