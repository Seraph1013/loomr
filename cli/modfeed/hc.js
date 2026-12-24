import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { MfError } from "./error.js";
import { IS_WIN, resolveWinSpawn, whichBin } from "./win.js";

const PIPE_MS = 5000;

export function hcArgv(args, env = process.env) {
  if (env.LOOMR_HC_SCRIPT) return [process.execPath, String(env.LOOMR_HC_SCRIPT), ...args];
  return resolveWinSpawn([env.LOOMR_HC || whichBin("hc", env) || "hc", ...args], env);
}

export function spawnHc(args, env = process.env, { timeout = 20000 } = {}) {
  try {
    const argv = hcArgv(args, env);
    const r = spawnSync(argv[0], argv.slice(1), { env, encoding: "utf8", windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 });
    return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error || null };
  } catch (e) {
    return { code: 127, stdout: "", stderr: String(e?.message ?? e), error: e };
  }
}

function overPipe(method, params, env) {
  if (!IS_WIN || env.LOOMR_HC_SCRIPT || env.LOOMR_HC || !env.USERNAME) return Promise.resolve(null);
  return new Promise((done) => {
    const socket = createConnection(`\\\\.\\pipe\\herdr-core-${env.USERNAME}-${env.HC_SESSION || "default"}.sock`);
    let text = "", greeted = false;
    const end = (v) => { clearTimeout(timer); socket.destroy(); done(v); };
    const timer = setTimeout(() => end({ error: { data: { kind: "unavailable" }, message: "herdr-core did not answer in " + PIPE_MS / 1000 + " s" } }), PIPE_MS);
    socket.setEncoding("utf8");
    socket.on("error", () => end(null));
    socket.on("end", () => end(null));
    socket.on("data", (part) => {
      text += part;
      for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) {
        let said = null;
        try { said = JSON.parse(text.slice(0, at)); } catch { return end(null); }
        text = text.slice(at + 1);
        if (said.id === 1) greeted = said.result?.generation === 1;
        if (said.id === 1 && !greeted) return end(null);
        if (said.id === 2) return end(greeted ? said : null);
      }
    });
    const line = (id, m, p) => JSON.stringify({ jsonrpc: "2.0", id, method: m, params: p }) + "\n";
    socket.write(line(1, "hello", { generation: 1 }) + line(2, method, params));
  });
}

function refusal(kind, message) {
  if (kind === "not_found" || /no terminal|not found/i.test(message)) return new MfError("no-terminal", message || "no terminal in herdr-core");
  return new MfError("no-core", /connect|refused|not running/i.test(message) || (kind === "unavailable" && !/did not answer/.test(message)) ? "herdr-core is not running" : message || "herdr-core did not answer");
}

function hcError({ stdout, stderr }) {
  const last = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  try {
    const e = JSON.parse(last).error;
    if (e && typeof e === "object") return refusal(String(e.kind ?? "").toLowerCase(), String(e.message ?? ""));
  } catch {}
  const all = (stdout + "\n" + stderr).trim(), first = all.split(/\r?\n/)[0];
  if (/no terminal|not_found|no such terminal|unknown terminal/i.test(all)) return new MfError("no-terminal", first);
  if (!all || /unavailable|connect|socket|not running|refused|ENOENT/i.test(all)) return new MfError("no-core", "herdr-core is not running");
  return new MfError("no-terminal", first);
}

export async function hcGet(terminal, env = process.env) {
  const said = await overPipe("terminal.get", { terminal }, env);
  if (said?.error) throw refusal(String(said.error.data?.kind ?? ""), String(said.error.message ?? ""));
  let info = said?.result ?? null;
  if (!info) {
    const r = spawnHc(["get", terminal, "--json"], env, { timeout: 8000 });
    if (r.code !== 0) throw hcError(r);
    try { info = JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1)); } catch { throw new MfError("core", "herdr-core did not answer"); }
    if (info?.error) throw hcError(r);
  }
  if (info?.terminal && typeof info.terminal === "object") info = info.terminal;
  if (!info || typeof info !== "object" || !(info.address || info.argv || info.foreground || info.pid)) throw new MfError("no-terminal", `no terminal ${terminal} in herdr-core`);
  return info;
}

export const hcState = (info) => { const s = info?.status; return (s && typeof s === "object" ? s.state : s) ?? null; };
export async function hcReadScreen(terminal, env = process.env) {
  const said = await overPipe("terminal.read", { terminal }, env);
  if (typeof said?.result?.text === "string") return { ok: true, text: said.result.text };
  const r = spawnHc(["read", terminal], env, { timeout: 6000 });
  return r.code === 0 ? { ok: true, text: r.stdout } : { ok: false, text: "" };
}

export const hcSend = (terminal, text, env = process.env) => spawnHc(["send", terminal, text], env, { timeout: 25000 }).code === 0;
export async function hcAnswer(terminal, text, env = process.env) {
  const said = await overPipe("terminal.send", { terminal, text, force: true }, env);
  if (said) return !said.error || said.error.data?.kind === "unavailable";
  return spawnHc(["send", "--force", terminal, text], env, { timeout: 25000 }).code === 0;
}
export const hcKeys = (terminal, keys, env = process.env) => spawnHc(["keys", terminal, ...[keys].flat().map(String)], env, { timeout: 25000 }).code === 0;
