// Which agent CLI and model the lead and the workers run. Highest first: flags, environment, the config file, then the
// first agent CLI on PATH. Only lead, post|dispatch --launch and config read the file, so a broken one stops nothing else.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Exit } from "./feed.js";
import { homeDir, whichBin } from "./platform.js";

export const ROLES = {
  lead: { order: ["agy", "claude", "codex", "pi"], agentEnv: ["LOOMR_LEAD_AGENT", "LOOMR_ORCH_AGENT"], modelEnv: ["LOOMR_LEAD_MODEL"] },
  worker: { order: ["claude", "codex", "agy", "pi"], agentEnv: ["LOOMR_WORKER_AGENT"], modelEnv: ["LOOMR_WORKER_MODEL"] },
};
const AGENTS = ROLES.lead.order, KEY = /^(lead|worker)\.(agent|model)$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (m) => { throw new Exit(2, m); };

export const configPath = (env) => env.LOOMR_CONFIG || join(homeDir(env), ".config", "loomr", "config.json");

// {} when there is no file. null and "" count as unset; anything else that cannot be used is an error naming the file.
export function readConfig(path) {
  let text, data;
  try { text = readFileSync(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return {}; bad(`cannot read config ${path}: ${e.message}`); }
  try { data = JSON.parse(text); } catch (e) { bad(`config ${path} is not valid JSON: ${e.message}`); }
  if (!isObj(data)) bad(`config ${path} must be a JSON object`);
  for (const role of Object.keys(ROLES)) {
    const r = data[role] ?? {};
    if (!isObj(r)) bad(`config ${path}: ${role} must be an object like {"agent": "claude", "model": "opus"}`);
    if (r.agent && !AGENTS.includes(r.agent)) bad(`config ${path}: ${role}.agent must be ${AGENTS.join("|")}`);
    if (r.model && typeof r.model !== "string") bad(`config ${path}: ${role}.model must be a string`);
  }
  return data;
}

// An env without PATH has no CLI on it; whichBin looks on PATH (with PATHEXT on Windows).
export const onPath = (env, names = AGENTS) => names.filter((a) => whichBin(a, env));

// {agent, agentFrom, model, modelFrom}. A model set beside an agent goes with that agent only: --agent codex does not
// take the "opus" the config holds for claude. An explicit --model "" is the agent's own default.
export function resolveAgent(role, { flags = {}, env, config = null }) {
  const { order, agentEnv, modelEnv } = ROLES[role], path = configPath(env);
  const file = config ?? (flags.agent !== undefined && flags.model !== undefined ? {} : readConfig(path));
  const named = (keys) => keys.find((k) => env[k]), a = named(agentEnv), m = named(modelEnv);
  const layers = [
    { agent: flags.agent, model: flags.model, agentFrom: "--agent", modelFrom: "--model" },
    { agent: env[a], model: env[m], agentFrom: a, modelFrom: m },
    { agent: file[role]?.agent || undefined, model: file[role]?.model || undefined, agentFrom: path, modelFrom: path },
  ];
  const found = onPath(env, order)[0];
  const top = layers.find((l) => l.agent !== undefined) ?? { agent: found ?? order[0], agentFrom: found ? "PATH" : "default, no agent CLI on PATH" };
  const model = layers.find((l) => l.model !== undefined && (l.agent === undefined || l.agent === top.agent));
  return { agent: top.agent, agentFrom: top.agentFrom, model: model?.model || null, modelFrom: model?.model ? model.modelFrom : null };
}

// Model names that plainly belong to one vendor. Pi runs any provider, so it is never checked; an unknown name passes.
const VENDORS = {
  claude: { re: /^(claude[-_]|(opus|sonnet|haiku)\b)/i, pick: "a Claude model" },
  agy: { re: /^gemini[-_]/i, pick: "a Gemini model" },
  codex: { re: /^(gpt-|o1|o3|o4|codex)/i, pick: "an OpenAI model" },
};
export function modelMismatch(agent, model) {
  if (!model || !VENDORS[agent]) return null;
  const owner = Object.keys(VENDORS).find((a) => VENDORS[a].re.test(model));
  return owner && owner !== agent ? `model "${model}" belongs to ${owner}, not ${agent} — pass --agent ${owner} or pick ${VENDORS[agent].pick}` : null;
}
export function checkModel({ agent, model, modelFrom }) {
  const no = modelMismatch(agent, model);
  if (no) bad(no + (modelFrom && modelFrom !== "--model" ? ` (model set by ${modelFrom})` : ""));
}

export function configView(env) {
  const path = configPath(env), config = readConfig(path);
  const roles = Object.keys(ROLES).map((role) => { const r = resolveAgent(role, { env, config }); return [role, { ...r, problem: AGENTS.includes(r.agent) ? modelMismatch(r.agent, r.model) : `unknown agent "${r.agent}": pick ${AGENTS.join("|")}` }]; });
  return { ...Object.fromEntries(roles), path, installed: onPath(env) };
}
export function formatConfig(view) {
  const line = (role, r) => `${role.padEnd(7)}${r.agent} (${r.agentFrom}) · model ${r.model ? `${r.model} (${r.modelFrom})` : role === "worker" && r.agent === "claude" ? "unset: claude workers need --model or worker.model" : `${r.agent}'s own default`}\n` + (r.problem ? `  ! ${r.problem}\n` : "");
  return Object.keys(ROLES).map((role) => line(role, view[role])).join("") + `file   ${view.path}\nPATH   ${view.installed.join(", ") || "no agent CLI found"}\n`;
}

// Writes one key and keeps the rest of the file; "" clears it. A new agent drops the model that was set for the old one.
export function setConfig(env, key, value) {
  const [, role, field] = KEY.exec(key) ?? bad("config set takes lead.agent, lead.model, worker.agent or worker.model, not " + key);
  if (field === "agent" && value && !AGENTS.includes(value)) bad(`${key} must be ${AGENTS.join("|")}`);
  const path = configPath(env), data = readConfig(path), old = data[role] ?? {}, next = { ...old, [field]: value };
  if (!value) delete next[field];
  const dropped = field === "agent" && old.agent !== next.agent && old.model && (old.agent || modelMismatch(value, old.model)) ? old.model : null;
  if (dropped) delete next.model;
  const no = modelMismatch(next.agent, next.model);
  if (no) bad(`${no.split(" — ")[0]} — run loomr config set ${role}.agent first`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...data, [role]: next }, null, 2) + "\n");
  return `${value ? `set ${key} ${value}` : "cleared " + key} in ${path}\n` + (dropped ? `dropped ${role}.model ${dropped}: it was set for ${old.agent ?? "another agent"}\n` : "");
}
