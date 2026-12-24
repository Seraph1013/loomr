import { basename } from "node:path";
import { agentIn, gateOf, worthReading } from "../core/gate.js";
import { unsentAnswers } from "./notify-queue.js";
import { bare, customNames, terminalMarkers } from "./registry.js";

const MOST = 8;
const jsonOut = (r) => { try { return r.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; } };

export async function deskView({ file, env, exec, threads }) {
  const names = customNames(file), leads = new Map();
  for (const m of terminalMarkers(file)) if (m.guard !== false) leads.set(bare(m.terminal), { agent: m.agent ?? null, cwd: m.cwd ?? null, repo: m.repo ?? basename(m.cwd ?? ""), name: names.get(bare(m.terminal)) ?? null });
  const call = (args) => exec(["hc", ...args]).catch(() => ({ code: 127, stdout: "" }));
  const live = (jsonOut(await call(["ls", "--json"]))?.terminals ?? []).filter((t) => t.state === "live"), here = new Set(live.map((t) => t.address));
  for (const id of leads.keys()) if (!here.has(id)) leads.delete(id);
  const wanted = new Set([...leads.keys(), ...threads.map((t) => t.terminal).filter(Boolean)]), gates = {};
  await Promise.all(live.filter((t) => worthReading(t, wanted)).slice(0, MOST).map(async (t) => {
    const screen = jsonOut(await call(["read", t.address, "--json"]))?.text, kind = gateOf(screen, { reported: t.status === "working" });
    if (kind) gates[t.address] = { kind, agent: leads.get(t.address)?.agent ?? agentIn([t.agent]) ?? null };
  }));
  return { leads: Object.fromEntries(leads), gates, unsent: unsentAnswers(file) };
}
