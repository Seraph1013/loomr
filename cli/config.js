import { isFullPath } from "../core/path.js";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { atomicReplace } from "./modfeed/win.js";
import { dirname } from "node:path";
import { Exit } from "./ledger.js";
import { API_FORMATS, HTTP_URL, PROVIDERS, PROVIDER_NAMES, decisionSettings } from "./decide.js";
import { isObj } from "../core/view.js";
import { BOT_ID_RE, REPO_RE as BOT_REPO_RE } from "../core/bot-contract.js";
import { AUTO_DEFAULTS } from "../core/reconciler.js";
import { homeOf } from "./db.js";
import { BOXED_WORKERS, VENDORS, modelOwner } from "../core/models.js";

export const ROLES = {
  lead: { order: ["agy", "claude", "codex", "pi", ...(process.platform === "win32" ? ["droid"] : [])], agentEnv: ["LOOMR_LEAD_AGENT", "LOOMR_ORCH_AGENT"], modelEnv: ["LOOMR_LEAD_MODEL"] },
  worker: { order: ["claude", "codex", "agy", "pi"], agentEnv: ["LOOMR_WORKER_AGENT"], modelEnv: ["LOOMR_WORKER_MODEL"] },
};
const LEADS = ROLES.lead.order, WORKERS = LEADS.filter((a) => ROLES.worker.order.includes(a)), agentsOf = (role) => (role === "worker" ? WORKERS : LEADS);
export const LEAD_ONLY = "droid runs as a Lead only: Loomr cannot confine it as a worker";
const oneOfAgents = (list, a) => list.join("|") + (a === "droid" && !list.includes(a) ? " (" + LEAD_ONLY + ")" : "");
const FIELDS_OF = { lead: ["agent", "model", "effort"], worker: ["agent", "model", "effort"], decision: ["provider", "light_model", "heavy_model"] };
export const CONFIG_KEYS = Object.entries(FIELDS_OF).flatMap(([role, fields]) => fields.map((f) => role + "." + f));
const blank = (v) => v === null || v === undefined || (typeof v === "string" && !v.trim());
const bad = (m) => { throw new Exit(2, m); };

export const EFFORT_LEVELS = {
  claude: ["low", "medium", "high", "max"],
  agy: ["none", "low", "medium", "high", "xhigh", "max"],
  pi: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh"],
  ...(process.platform === "win32" ? { droid: ["low", "medium", "high", "xhigh", "max"] } : {}),
};
const EFFORT_FLAG = {
  claude: (e) => ["--effort", e],
  agy: (e) => ["--effort", e],
  pi: (e) => ["--thinking", e],
  codex: (e) => ["-c", "model_reasoning_effort=" + e],
};
export const effortArgs = (agent, effort) => (effort && EFFORT_FLAG[agent] ? EFFORT_FLAG[agent](effort) : []);
export function effortProblem(agent, effort) {
  if (effort === null || effort === undefined || effort === "") return null;
  if (typeof effort !== "string") return "effort must be a string";
  if (!agent) return "effort needs an agent: each agent has its own levels";
  const levels = EFFORT_LEVELS[agent];
  return !levels || levels.includes(effort) ? null : `effort "${effort}" is not a level of ${agent}: pick ${levels.join("|")}`;
}

export const configPath = (env) => env.LOOMR_CONFIG || (homeOf(env) ?? "") + "/.config/loomr/config.json";

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
export function updateRepo(env) {
  try { return readConfig(configPath(env)).update_repo ?? null; } catch { return null; }
}
export function readConfig(path) {
  let text, data;
  try { text = readFileSync(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return {}; bad(`cannot read config ${path}: ${e.message}`); }
  try { data = JSON.parse(text); } catch (e) { bad(`config ${path} is not valid JSON: ${e.message}`); }
  if (!isObj(data)) bad(`config ${path} must be a JSON object`);
  for (const role of Object.keys(ROLES)) {
    const r = data[role] ?? {};
    if (!isObj(r)) bad(`config ${path}: ${role} must be an object like {"agent": "claude", "model": "opus"}`);
    if (r.agent && !agentsOf(role).includes(r.agent)) bad(`config ${path}: ${role}.agent must be ${oneOfAgents(agentsOf(role), r.agent)}`);
    if (r.model && typeof r.model !== "string") bad(`config ${path}: ${role}.model must be a string`);
    const effort = effortProblem(r.agent || null, r.effort || null);
    if (effort) bad(`config ${path}: ${role}.${effort}`);
  }
  workerProfiles(data, (m) => bad(`config ${path}: ${m}`));
  botPrincipals(data, (m) => bad(`config ${path}: ${m}`));
  if (data.update_repo != null && !REPO_NAME.test(data.update_repo)) bad(`config ${path}: update_repo must be "<owner>/<repo>", the GitHub repo whose releases loomr checks`);
  if (data.workspace_root != null) workspaceRootOf(data, {}, (m) => bad(`config ${path}: ${m}`));
  return data;
}

export const BOT_FIELDS = ["id", "token_sha256", "repos", "allow_new_repos"], TOKEN_SHA256 = /^[0-9a-f]{64}$/;
export function botPrincipals(data, no = bad) {
  const list = data?.bots ?? [];
  if (!Array.isArray(list)) no('bots must be an array like [{"id": "grok", "token_sha256": "<64 hex>", "repos": ["app"]}]');
  const ids = new Set(), hashes = new Set(), idRe = new RegExp(BOT_ID_RE), repoRe = new RegExp(BOT_REPO_RE);
  return list.map((b, i) => {
    const at = `bots[${i}]`;
    if (!isObj(b)) no(`${at} must be an object like {"id", "token_sha256", "repos"}`);
    const extra = Object.keys(b).filter((k) => !BOT_FIELDS.includes(k));
    if (extra.length) no(`${at} takes ${BOT_FIELDS.join(", ")}, not ${extra.join(", ")}` + (extra.some((k) => /token/i.test(k)) ? ": the file keeps the token's sha256 only" : ""));
    if (typeof b.id !== "string" || !idRe.test(b.id)) no(`${at}.id must match ${BOT_ID_RE}`);
    if (ids.has(b.id)) no(`${at}.id ${b.id} is taken by another bot`);
    if (typeof b.token_sha256 !== "string" || !TOKEN_SHA256.test(b.token_sha256)) no(`${at}.token_sha256 must be the token's sha256, 64 lowercase hex`);
    if (hashes.has(b.token_sha256)) no(`${at}.token_sha256 is another bot's token`);
    if (!Array.isArray(b.repos) || !b.repos.length || !b.repos.every((r) => typeof r === "string" && repoRe.test(r))) no(`${at}.repos must be a non-empty list of repo names matching ${BOT_REPO_RE}`);
    if (b.allow_new_repos !== undefined && typeof b.allow_new_repos !== "boolean") no(`${at}.allow_new_repos must be true or false`);
    ids.add(b.id); hashes.add(b.token_sha256);
    return { id: b.id, token_sha256: b.token_sha256, repos: [...new Set(b.repos)], ...(b.allow_new_repos ? { allow_new_repos: true } : {}) };
  });
}
export const readBots = (env) => botPrincipals(readConfig(configPath(env)));
export function addBotRepo(env, id, repo) {
  const bots = readBots(env), bot = bots.find((b) => b.id === id);
  if (!bot || bot.repos.includes(repo)) return { bot: Boolean(bot), added: false };
  saveWebConfig(env, { bots: bots.map((b) => (b.id === id ? { ...b, repos: [...b.repos, repo] } : b)) });
  return { bot: true, added: true };
}

export const WORKSPACE_ROOT_DEFAULT = "~/Developer";
export function workspaceRootOf(data, env, no = bad) {
  const raw = data?.workspace_root ?? WORKSPACE_ROOT_DEFAULT;
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) no("workspace_root must be a non-empty path, like " + JSON.stringify(WORKSPACE_ROOT_DEFAULT));
  const win = process.platform === "win32", p = raw.trim().replace(win ? /[\\/]+$/ : /\/+$/, "") || "/";
  if (!((win ? isFullPath(p) : p.startsWith("/")) || p === "~" || p.startsWith("~/"))) no("workspace_root must be absolute or start with ~/, got " + JSON.stringify(raw));
  if (p.split(win ? /[\\/]/ : "/").includes("..")) no("workspace_root must not hold .., got " + JSON.stringify(raw));
  if (p === "/" || p === "~" || (win && /^[a-z]:$/i.test(p))) no("workspace_root must be a folder below / or ~, got " + JSON.stringify(raw));
  return p.startsWith("~") ? (homeOf(env) ?? "") + p.slice(1) : p;
}
export const readWorkspaceRoot = (env) => workspaceRootOf(readConfig(configPath(env)), env, (m) => bad(`config ${configPath(env)}: ${m}`));

export function decisionOf(env) {
  try { return decisionSettings(env, readConfig(configPath(env)), configPath(env)); }
  catch (e) { return { ...decisionSettings({}, {}), reason: "config unreadable: " + e.message }; }
}

export const WORKER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const WHEN_MAX = 160;
export const PROFILE_FIELDS = ["name", "agent", "model", "effort", "when"];
const PROFILE_SAMPLE = { name: "docs", agent: "claude", model: "sonnet", when: "docs and small fixes" }, PROFILE_EXAMPLE = JSON.stringify(PROFILE_SAMPLE);
export function workerProfiles(data, no = bad) {
  const list = data?.workers ?? [], seen = new Set();
  if (!Array.isArray(list)) no("workers must be an array like [" + PROFILE_EXAMPLE + "]");
  return list.map((w, i) => {
    if (!isObj(w)) no(`workers[${i}] must be an object like ${PROFILE_EXAMPLE}`);
    const name = typeof w.name === "string" ? w.name.trim() : w.name;
    if (typeof name !== "string" || !WORKER_NAME.test(name)) no(`workers[${i}].name must be 1-32 letters, digits, ".", "_" or "-", starting with a letter or digit, got ${JSON.stringify(w.name ?? null)}`);
    if (seen.has(name.toLowerCase())) no(`workers.${name}: the name is taken twice (names ignore case)`);
    seen.add(name.toLowerCase());
    const at = "workers." + name, text = (k) => { if (blank(w[k])) return null; if (typeof w[k] !== "string") no(`${at}.${k} must be a string`); return w[k].trim(); };
    if (!WORKERS.includes(w.agent)) no(`${at}.agent must be ${oneOfAgents(WORKERS, w.agent)}, got ${JSON.stringify(w.agent ?? null)}`);
    const model = text("model"), effort = text("effort"), when = text("when");
    const mismatch = modelMismatch(w.agent, model);
    if (mismatch) no(`${at}: ${mismatch.split(" — ")[0]}`);
    if (w.agent === "claude" && !model) no(`${at}.model: claude needs a model, e.g. "opus"`);
    const effortBad = effortProblem(w.agent, effort);
    if (effortBad) no(`${at}.${effortBad}`);
    if (when && when.length > WHEN_MAX) no(`${at}.when must be at most ${WHEN_MAX} characters, got ${when.length}`);
    return { name, agent: w.agent, model, effort, when };
  });
}
export function resolveWorkerProfile(name, { env, config = null }) {
  const path = configPath(env), list = workerProfiles(config ?? readConfig(path), (m) => bad(`config ${path}: ${m}`));
  const want = String(name ?? "").trim().toLowerCase(), hit = list.find((w) => w.name.toLowerCase() === want);
  if (!hit) bad(`unknown worker profile "${name}": ${list.length ? "config " + path + " has " + list.map((w) => w.name).join(", ") : "config " + path + " has none; add one under workers, or in Settings"}`);
  return hit;
}

export const onPath = (env, names = LEADS) => names.filter((a) => Bun.which(a, { PATH: env.PATH ?? "" }));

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
  const fileEffort = file[role]?.agent === top.agent ? file[role]?.effort || null : null, effort = flags.effort !== undefined ? flags.effort || null : fileEffort;
  return { agent: top.agent, agentFrom: top.agentFrom, model: model?.model || null, modelFrom: model?.model ? model.modelFrom : null, effort, effortFrom: effort ? (flags.effort !== undefined ? "--effort" : path) : null };
}

export function modelMismatch(agent, model) {
  const owner = modelOwner(agent, model);
  return owner ? `model "${model}" belongs to ${owner}, not ${agent} — pass --agent ${owner} or pick ${VENDORS[agent].pick}` : null;
}
export function checkModel({ agent, model, modelFrom }) {
  const no = modelMismatch(agent, model);
  if (no) bad(no + (modelFrom && modelFrom !== "--model" ? ` (model set by ${modelFrom})` : ""));
}

export function parseEntry(x) {
  if (isObj(x)) return { agent: x.agent, model: x.model, effort: x.effort };
  if (typeof x !== "string") return {};
  const at = x.indexOf(":");
  if (at < 0) return { agent: x, model: null, effort: null };
  const agent = x.slice(0, at), rest = x.slice(at + 1), cut = rest.lastIndexOf(":"), tail = cut < 0 ? null : rest.slice(cut + 1);
  if (tail !== null && (cut === 0 || EFFORT_LEVELS[agent]?.includes(tail))) return { agent, model: rest.slice(0, cut) || null, effort: tail || null };
  return { agent, model: rest || null, effort: null };
}
export const entryName = ({ agent, model, effort }) => agent + (model || effort ? ":" + (model ?? "") : "") + (effort ? ":" + effort : "");
export function autoSettings(data, path = "file", no = (m) => bad(`config ${path}: ${m}`)) {
  const auto = data?.auto ?? {};
  if (!isObj(auto)) no('auto must be an object like {"wip": 2, "l0": ["claude:opus"], "l1": ["claude:opus", "agy"]}');
  const wip = auto.wip ?? AUTO_DEFAULTS.wip;
  if (!Number.isInteger(wip) || wip < 1) no("auto.wip must be a positive integer");
  const portfolio = (key) => {
    const list = auto[key] ?? AUTO_DEFAULTS[key];
    if (!Array.isArray(list) || !list.length) no(`auto.${key} must be a non-empty array like ["claude:opus", "agy"]`);
    return list.map((x) => {
      const { agent, model, effort } = parseEntry(x);
      if (!WORKERS.includes(agent)) no(`auto.${key}: the agent must be ${oneOfAgents(WORKERS, agent)}, got ${JSON.stringify(x)}`);
      if (model && typeof model !== "string") no(`auto.${key}: the model must be a string, got ${JSON.stringify(x)}`);
      if (agent === "claude" && !model) no(`auto.${key}: claude needs a model, e.g. "claude:opus"`);
      const mismatch = modelMismatch(agent, model);
      if (mismatch) no(`auto.${key}: ${mismatch.split(" — ")[0]}`);
      const effortBad = effortProblem(agent, effort);
      if (effortBad) no(`auto.${key}: ${effortBad}, got ${JSON.stringify(x)}`);
      return { agent, model: model || null, effort: effort || null };
    });
  };
  return { wip, l0: portfolio("l0"), l1: portfolio("l1") };
}
export const readAutoSettings = (env) => autoSettings(readConfig(configPath(env)), configPath(env));
function autoView(config, path) {
  if (config.auto == null) return null;
  try { return { ...autoSettings(config, path), problem: null }; } catch (e) { return { problem: e.message }; }
}

export function configView(env) {
  const path = configPath(env), config = readConfig(path);
  const roles = Object.keys(ROLES).map((role) => { const r = resolveAgent(role, { env, config }); return [role, { ...r, problem: agentsOf(role).includes(r.agent) ? modelMismatch(r.agent, r.model) : `unknown agent "${r.agent}": pick ${oneOfAgents(agentsOf(role), r.agent)}` }]; });
  const view = Object.fromEntries(roles);
  return { ...view, workers: workerProfiles(config), decision: decisionView(env, config, path, view.worker.agent), auto: autoView(config, path), path, installed: onPath(env) };
}
function decisionView(env, config, path, workerAgent) {
  const { active, provider, from, keyEnv, light_model, heavy_model, reason } = decisionSettings(env, config, path);
  const problems = [...(provider && provider !== "off" && !active ? [reason] : []),
    ...(active && !(light_model && heavy_model) ? ["--launch routing needs both decision.light_model and decision.heavy_model"] : []),
    ...[light_model, heavy_model].map((m) => modelMismatch(workerAgent, m)).filter(Boolean).map((p) => "routing skips it: " + p)];
  return { provider, from, active, keyEnv, light_model, heavy_model, routes: active && Boolean(light_model && heavy_model), problems };
}
export function formatConfig(view) {
  const line = (role, r) => `${role.padEnd(7)}${r.agent} (${r.agentFrom}) · model ${r.model ? `${r.model} (${r.modelFrom})` : role === "worker" && r.agent === "claude" ? "unset: claude workers need --model or worker.model" : `${r.agent}'s own default`}${r.effort ? ` · effort ${r.effort}` : ""}\n` + (r.problem ? `  ! ${r.problem}\n` : "");
  const d = view.decision, tiers = `light ${d.light_model ?? "unset"} · heavy ${d.heavy_model ?? "unset"}`;
  const decision = !d.provider && !d.light_model && !d.heavy_model ? ""
    : `decision ${d.provider ? `${d.provider} (${d.from})` : "unset"} · ${d.active ? "on" : "off, the agent decides itself"} · ${tiers}${d.routes ? " · --launch without --model routes by task" : ""}\n` + d.problems.map((p) => `  ! ${p}\n`).join("");
  const a = view.auto, auto = !a ? "" : a.problem ? `auto   off\n  ! ${a.problem}\n` : `auto   wip ${a.wip} · L0 ${a.l0.map(entryName).join(", ")} · L1 ${a.l1.map(entryName).join(", ")}\n`;
  const profiles = view.workers.map((w) => `profile ${w.name} · ${entryName(w)}${w.when ? " · " + w.when : ""}\n`).join("");
  return Object.keys(ROLES).map((role) => line(role, view[role])).join("") + profiles + decision + auto + `file   ${view.path}\nPATH   ${view.installed.join(", ") || "no agent CLI found"}\n`;
}

export function setConfig(env, key, value) {
  if (!CONFIG_KEYS.includes(key)) bad("config set takes " + CONFIG_KEYS.join(", ") + ", not " + key);
  const [role, field] = key.split(".");
  if (field === "agent" && value && !agentsOf(role).includes(value)) bad(`${key} must be ${oneOfAgents(agentsOf(role), value)}`);
  if (field === "provider" && value && !PROVIDER_NAMES.includes(value)) bad(`${key} must be ${PROVIDER_NAMES.join("|")}, or "" to turn the decision model off`);
  const path = configPath(env), data = readConfig(path), old = isObj(data[role]) ? data[role] : {}, next = { ...old, [field]: value };
  if (!value) delete next[field];
  const dropped = field === "agent" && old.agent !== next.agent && old.model && (old.agent || modelMismatch(value, old.model)) ? old.model : null;
  if (dropped) delete next.model;
  const droppedEffort = field === "agent" && next.effort && effortProblem(next.agent, next.effort) ? next.effort : null;
  if (droppedEffort) delete next.effort;
  const no = modelMismatch(next.agent, next.model);
  if (no) bad(`${no.split(" — ")[0]} — run loomr config set ${role}.agent first`);
  const effortBad = field === "effort" && effortProblem(next.agent, next.effort);
  if (effortBad) bad(`${key}: ${effortBad}` + (next.agent ? "" : ` — run loomr config set ${role}.agent first`));
  writeConfig(path, { ...data, [role]: next });
  return `${value ? `set ${key} ${value}` : "cleared " + key} in ${path}\n` + (dropped ? `dropped ${role}.model ${dropped}: it was set for ${old.agent ?? "another agent"}\n` : "")
    + (droppedEffort ? `dropped ${role}.effort ${droppedEffort}: ${next.agent} takes ${EFFORT_LEVELS[next.agent]?.join("|") ?? "no effort"}\n` : "");
}

function writeConfig(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n"); atomicReplace(tmp, path); }
  catch (e) { rmSync(tmp, { force: true }); throw new Exit(1, `cannot write config ${path}: ${e.message}`); }
}

const DECISION_FIELDS = ["provider", "model", "base_url", "api_format", "api_key_env", "light_model", "heavy_model"];
export const DECISION_PROVIDERS = PROVIDER_NAMES.map((name) => {
  const p = PROVIDERS[name];
  return { name, about: p.about, keyEnv: p.keyEnv, keyOptional: Boolean(p.keyOptional), baseEnv: p.baseEnv, defaultBase: p.defaultBase ?? null, defaultModel: p.defaultModel ?? null, format: p.format ?? null, ownKey: Boolean(p.ownKey) };
});
function decisionWebView(env, data, path) {
  const d = isObj(data.decision) ? data.decision : {}, s = decisionSettings(env, data, path);
  const own = (k) => (typeof d[k] === "string" && d[k].trim() ? d[k].trim() : null);
  return {
    ...Object.fromEntries(DECISION_FIELDS.map((k) => [k, own(k)])),
    status: { active: s.active, provider: s.provider, from: s.from, keyEnv: s.keyEnv, keySet: s.keySet, model: s.model, base_url: s.base_url, api_format: s.api_format, reason: s.reason },
  };
}
export function readWebConfig(env) {
  const path = configPath(env), data = readConfig(path);
  const role = (r) => ({ agent: data[r]?.agent || null, model: data[r]?.model || null, effort: data[r]?.effort || null });
  let auto, autoProblem = null;
  try { auto = autoSettings(data, path); } catch (e) { auto = autoSettings({}, path); autoProblem = e.message; }
  return { path, agents: LEADS, ...(process.platform === "win32" ? { boxed: BOXED_WORKERS, workerNow: resolveAgent("worker", { env, config: data }).agent } : {}), installed: onPath(env), efforts: EFFORT_LEVELS, lead: role("lead"), worker: role("worker"), workers: workerProfiles(data), auto, autoProblem, defaults: AUTO_DEFAULTS,
    decision: decisionWebView(env, data, path), decisionProviders: DECISION_PROVIDERS, apiFormats: API_FORMATS };
}

const ROLE_KEYS = ["lead", "worker"], WEB_KEYS = [...ROLE_KEYS, "workers", "auto", "decision", "bots"];
export const ROLE_FIELDS = ["agent", "model", "effort"], AUTO_FIELDS = ["wip", "l0", "l1"], ENTRY_FIELDS = ROLE_FIELDS;
const onlyKeys = (o, keys, at) => { const extra = Object.keys(o).filter((k) => !keys.includes(k)); if (extra.length) bad(`${at} takes ${keys.join(", ")}, not ${extra.join(", ")}`); };
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function decisionInput(d, old) {
  if (!isObj(d)) bad('decision must be an object like {"provider": "gemini-decision-2"}');
  const extra = Object.keys(d).filter((k) => !DECISION_FIELDS.includes(k));
  if (extra.length) bad(`decision takes ${DECISION_FIELDS.join(", ")}, not ${extra.join(", ")}` + (extra.includes("api_key") ? ": put the key in an environment variable and name it in decision.api_key_env" : ""));
  const v = {};
  for (const k of DECISION_FIELDS) {
    if (blank(d[k])) { v[k] = null; continue; }
    if (typeof d[k] !== "string") bad(`decision.${k} must be a string`);
    v[k] = d[k].trim();
  }
  const p = PROVIDERS[v.provider];
  if (v.provider && v.provider !== "off" && !p) bad(`decision.provider must be off|${PROVIDER_NAMES.join("|")}, got ${JSON.stringify(v.provider)}`);
  if (v.api_format && !API_FORMATS.includes(v.api_format)) bad(`decision.api_format must be ${API_FORMATS.join("|")}, got ${JSON.stringify(v.api_format)}`);
  if (p?.format && v.api_format && v.api_format !== p.format) bad(`decision.api_format: ${v.provider} speaks ${p.format} only`);
  if (v.base_url) v.base_url = v.base_url.replace(/\/+$/, "");
  if (v.base_url && !HTTP_URL.test(v.base_url)) bad(`decision.base_url must be an http(s) URL, got ${JSON.stringify(v.base_url)}`);
  if (v.api_key_env && !ENV_NAME.test(v.api_key_env)) bad(`decision.api_key_env must be an environment variable name like MY_DECISION_KEY, got ${JSON.stringify(v.api_key_env)}`);
  if (p && !p.ownKey && v.api_key_env) bad(`decision.api_key_env is for custom; ${v.provider} reads ${p.keyEnv}`);
  if (p && !p.ownKey && !blank(old.api_key)) bad(`decision.api_key in the config file is for custom; ${v.provider} reads ${p.keyEnv}: remove decision.api_key from the file first`);
  const next = { ...old };
  for (const k of DECISION_FIELDS) if (v[k]) next[k] = v[k]; else delete next[k];
  return next;
}
export function saveWebConfig(env, input) {
  if (!isObj(input)) bad('settings must be an object like {"lead": {...}, "worker": {...}, "workers": [...], "auto": {...}, "decision": {...}}');
  const extra = Object.keys(input).filter((k) => !WEB_KEYS.includes(k));
  if (extra.length) bad(`settings take ${WEB_KEYS.join(", ")}, not ${extra.join(", ")}`);
  const path = configPath(env), data = readConfig(path), next = { ...data };
  for (const role of ROLE_KEYS.filter((r) => r in input)) {
    const r = input[role];
    if (!isObj(r)) bad(`${role} must be an object like {"agent": "claude", "model": "opus", "effort": "high"}`);
    onlyKeys(r, ROLE_FIELDS, role);
    const agent = blank(r.agent) ? null : r.agent, model = blank(r.model) ? null : r.model, effort = blank(r.effort) ? null : r.effort;
    if (agent !== null && !agentsOf(role).includes(agent)) bad(`${role}.agent must be ${oneOfAgents(agentsOf(role), agent)}, got ${JSON.stringify(agent)}`);
    if (model !== null && typeof model !== "string") bad(`${role}.model must be a string`);
    const mismatch = modelMismatch(agent, model?.trim());
    if (mismatch) bad(`${role}: ${mismatch.split(" — ")[0]}`);
    if (role === "worker" && agent === "claude" && !model) bad('worker: claude workers need a model, e.g. "opus"');
    const effortBad = effortProblem(agent, typeof effort === "string" ? effort.trim() : effort);
    if (effortBad) bad(`${role}.${effortBad}`);
    const { agent: _a, model: _m, effort: _e, ...rest } = isObj(data[role]) ? data[role] : {};
    const held = { ...rest, ...(agent ? { agent } : {}), ...(model ? { model: model.trim() } : {}), ...(effort ? { effort: effort.trim() } : {}) };
    if (Object.keys(held).length) next[role] = held; else delete next[role];
  }
  if ("workers" in input) {
    if (Array.isArray(input.workers)) input.workers.forEach((w, i) => { if (isObj(w)) onlyKeys(w, PROFILE_FIELDS, `workers[${i}]`); });
    const workers = workerProfiles({ workers: input.workers ?? [] }).map((w) => Object.fromEntries(Object.entries(w).filter(([, x]) => x !== null)));
    if (workers.length) next.workers = workers; else delete next.workers;
  }
  if ("auto" in input) {
    if (isObj(input.auto)) {
      onlyKeys(input.auto, AUTO_FIELDS, "auto");
      for (const k of ["l0", "l1"]) if (Array.isArray(input.auto[k])) input.auto[k].forEach((e, i) => { if (isObj(e)) onlyKeys(e, ENTRY_FIELDS, `auto.${k}[${i}]`); });
    }
    const auto = autoSettings({ auto: input.auto ?? {} }, path, bad);
    next.auto = { ...(isObj(data.auto) ? data.auto : {}), wip: auto.wip, l0: auto.l0.map((e) => entryName({ ...e, model: e.model?.trim() })), l1: auto.l1.map((e) => entryName({ ...e, model: e.model?.trim() })) };
  }
  if ("decision" in input) {
    const decision = decisionInput(input.decision, isObj(data.decision) ? data.decision : {});
    if (Object.keys(decision).length) next.decision = decision; else delete next.decision;
  }
  if ("bots" in input) {
    const bots = botPrincipals({ bots: input.bots ?? [] });
    if (bots.length) next.bots = bots; else delete next.bots;
  }
  writeConfig(path, next);
  return readWebConfig(env);
}

export const DISCOVER_TIMEOUT_MS = 8000;
export const CLAUDE_MODELS = ["opus", "sonnet", "haiku"];
export const CODEX_FALLBACK = ["gpt-5.4", "o3", "o4-mini"];
const MODEL_ID = /^[A-Za-z0-9][\w.:/@[\]-]*$/;
export function parseModelList(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean), out = [];
  const cols = (l) => l.split(/\t+|\s{2,}/).map((c) => c.trim());
  const head = lines.findIndex((l) => cols(l).some((c) => /^model( id)?$/i.test(c)));
  if (head >= 0) {
    const h = cols(lines[head]).map((c) => c.toLowerCase()), mi = h.findIndex((c) => /^model( id)?$/.test(c)), pi = h.indexOf("provider");
    for (const l of lines.slice(head + 1)) {
      const c = cols(l), id = c[mi] ? (pi >= 0 && c[pi] && !c[mi].includes("/") ? c[pi] + "/" : "") + c[mi] : "";
      if (MODEL_ID.test(id)) out.push(id);
    }
  } else for (const l of lines) { const id = l.split(/\s+/)[0]; if (MODEL_ID.test(id) && /[\d._/:-]/.test(id)) out.push(id); }
  return [...new Set(out)];
}
function codexModels(env, read) {
  const file = (env.CODEX_HOME || (homeOf(env) ?? "") + "/.codex") + "/models_cache.json";
  try {
    const list = JSON.parse(read(file))?.models;
    const ids = (Array.isArray(list) ? list : []).filter((m) => isObj(m) && m.visibility !== "hide")
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)).map((m) => m.slug ?? m.id).filter((s) => typeof s === "string" && MODEL_ID.test(s));
    if (ids.length) return { models: [...new Set(ids)], source: file };
    return { models: CODEX_FALLBACK, source: "fallback: " + file + " lists no model" };
  } catch (e) { return { models: CODEX_FALLBACK, source: "fallback: " + (e.code === "ENOENT" ? "no " + file : file + " is unreadable") }; }
}
async function runCli(argv, { env, timeoutMs }) {
  const bin = Bun.which(argv[0], { PATH: env.PATH ?? "" });
  if (!bin) return { code: 127, stdout: "", stderr: argv[0] + " not found" };
  const proc = Bun.spawn([bin, ...argv.slice(1)], { env: { ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: timeoutMs, killSignal: "SIGKILL" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}
const factoryFile = (env, name) => (homeOf(env) ?? "") + "/.factory/" + name;
export function droidModels(help, env, read = (f) => readFileSync(f, "utf8")) {
  const json = (name) => { try { return JSON.parse(read(factoryFile(env, name)).replace(/^\ufeff/, "")); } catch { return {}; } };
  const own = json("settings.json").customModels, policy = json("org-managed-settings.cache.json").managedSettings?.modelPolicy ?? {}, blocked = new Set(policy.blockedModelIds ?? []);
  const listed = [...(String(help).split(/^Available Models:\s*$/m)[1] ?? "").matchAll(/^ {2}(\S+) {2,}\S/gm)].map((m) => m[1]);
  const custom = policy.allowCustomModels === false || !Array.isArray(own) ? [] : own.map((m) => m?.id).filter((id) => typeof id === "string" && id);
  return [...new Set([...custom, ...listed])].filter((id) => !blocked.has(id));
}
export async function droidModelProblem(model, { env, exec = runCli } = {}) {
  if (!model) return null;
  let r = null;
  try { r = await exec(["droid", "exec", "--help"], { env, timeoutMs: 15_000 }); } catch {}
  const models = r?.code === 0 ? droidModels(r.stdout, env) : [];
  if (!models.length) return "droid did not list its models, so nothing can tell whether it would run \"" + model + "\"";
  return models.includes(model) ? null : "droid does not list the model \"" + model + "\", and would run another one without saying so";
}

export async function discoverModels({ env = process.env, exec = runCli, timeoutMs = DISCOVER_TIMEOUT_MS, read = (f) => readFileSync(f, "utf8"), now = () => new Date() } = {}) {
  const installed = new Set(onPath(env));
  const listed = async (agent, argv, parse = parseModelList) => {
    const cmd = argv.join(" ");
    if (!installed.has(agent)) return { models: [], source: agent + " is not on PATH" };
    let timer;
    const late = new Promise((done) => { timer = setTimeout(() => done({ code: null, stdout: "", stderr: "" }), timeoutMs); });
    try {
      const r = await Promise.race([Promise.resolve().then(() => exec(argv, { env, timeoutMs })), late]);
      if (r.code === null) return { models: [], source: cmd + " timed out after " + timeoutMs + "ms" };
      if (r.code !== 0) return { models: [], source: cmd + " exited " + r.code };
      const models = parse(r.stdout);
      return { models, source: models.length ? cmd : cmd + " listed no model" };
    } catch (e) { return { models: [], source: cmd + " failed: " + String(e?.message ?? e).slice(0, 120) }; }
    finally { clearTimeout(timer); }
  };
  const droidOn = LEADS.includes("droid");
  const [agy, pi, droid] = await Promise.all([listed("agy", ["agy", "models"]), listed("pi", ["pi", "--list-models"]), droidOn ? listed("droid", ["droid", "exec", "--help"], (out) => droidModels(out, env, read)) : null]);
  const codex = codexModels(env, read), claude = { models: CLAUDE_MODELS, source: "claude aliases" };
  return { ok: true, models: { claude: claude.models, agy: agy.models, codex: codex.models, pi: pi.models, ...(droid ? { droid: droid.models } : {}) },
    sources: { claude: claude.source, agy: agy.source, codex: codex.source, pi: pi.source, ...(droid ? { droid: droid.source } : {}) }, efforts: EFFORT_LEVELS, fetchedAt: now().toISOString() };
}

const sample = (agent) => ({ agent, model: agent === "claude" ? CLAUDE_MODELS[0] : null, effort: null });
export function configSchema({ env, models = null } = {}) {
  const path = configPath(env), worker = ROLES.worker.order[0], lead = ROLES.lead.order[0];
  const vendors = Object.entries(VENDORS).map(([a, v]) => a + " takes " + v.pick).join(", ");
  const entryForms = '"agent", "agent:model", "agent:model:effort", "agent::effort", or {"agent", "model", "effort"}';
  const role = (name) => ({
    shape: { agent: agentsOf(name), model: "string", effort: "one of the agent's efforts" },
    rules: [
      "each field null or left out is unset: " + (name === "lead" ? "the first agent CLI on PATH in the order " + ROLES.lead.order.join(", ") : "the first agent CLI on PATH in the order " + ROLES.worker.order.join(", ")) + ", the agent's own model and effort",
      "a flag (--agent, --model, --effort) or " + [...ROLES[name].agentEnv, ...ROLES[name].modelEnv].join(", ") + " still wins over the file",
      "model must not belong to another vendor: " + vendors + "; pi takes any",
      ...(name === "worker" ? ["claude needs a model"] : []),
      "effort needs an agent and must be one of its levels (efforts)",
    ],
    example: name === "lead" ? { ...sample(lead), effort: EFFORT_LEVELS[lead].includes("high") ? "high" : null } : sample(worker),
  });
  const providers = DECISION_PROVIDERS.map((p) => ({ name: p.name, about: p.about, keyEnv: p.keyEnv, keyOptional: p.keyOptional, defaultBase: p.defaultBase, defaultModel: p.defaultModel, format: p.format, ownKey: p.ownKey }));
  const own = providers.filter((p) => p.ownKey).map((p) => p.name);
  const sections = {
    lead: role("lead"),
    worker: role("worker"),
    workers: {
      shape: [Object.fromEntries(PROFILE_FIELDS.map((k) => [k, k === "agent" ? WORKERS : k === "name" ? WORKER_NAME.source : k === "when" ? "string, at most " + WHEN_MAX + " characters" : k === "effort" ? "one of the agent's efforts" : "string"]))],
      rules: ["the whole roster: send every profile to keep, [] removes them all", "name: unique whatever its case; a launch picks one with --worker <name>", "agent required; model and effort follow the worker's rules (claude needs a model)"],
      example: [PROFILE_SAMPLE],
    },
    auto: {
      shape: { wip: "integer >= 1", l0: "entries", l1: "entries" },
      rules: ["wip: how many goals of one repo run at once", "l0, l1: what a goal of that tier launches, one attempt per entry, a non-empty list", "an entry: " + entryForms, "each entry follows the worker's rules (claude needs a model)", "a field left out keeps its default: " + JSON.stringify({ wip: AUTO_DEFAULTS.wip, l0: AUTO_DEFAULTS.l0.map(entryName), l1: AUTO_DEFAULTS.l1.map(entryName) })],
      example: { wip: AUTO_DEFAULTS.wip, l0: AUTO_DEFAULTS.l0.map(entryName), l1: AUTO_DEFAULTS.l1.map(entryName) },
    },
    decision: {
      shape: { ...Object.fromEntries(DECISION_FIELDS.map((k) => [k, "string"])), provider: ["off", ...PROVIDER_NAMES], api_format: API_FORMATS },
      rules: ["optional cheap classifier; off unless provider names one and its key is set in the environment", "apply never takes an API key: " + own.join(", ") + " names its variable in api_key_env, every other provider reads its own (providers[].keyEnv)",
        "base_url: an http(s) URL; api_format only where the provider has no fixed format", "light_model, heavy_model: worker models; with both set, a --launch without --model asks it which to take"],
      example: { provider: PROVIDER_NAMES[0], light_model: CLAUDE_MODELS[1], heavy_model: CLAUDE_MODELS[0] },
    },
    bots: {
      shape: [{ id: BOT_ID_RE, token_sha256: TOKEN_SHA256.source, repos: [BOT_REPO_RE], allow_new_repos: "boolean, false when left out" }],
      rules: ["the external chat bots that may call loomr serve's /v1 contract with Authorization: Bearer <token>; the whole roster, [] removes them all",
        "token_sha256: the sha256 of the bearer token, never the token itself; loomr bot add <id> --repos <r1,r2> makes one, saves its sha256 and prints the token once",
        "repos: what the bot may read and act in; a bot relays approvals for the human to confirm in the Inbox, and proposes goals with no tier",
        "id: unique; its events are written as bot:<id>",
        "allow_new_repos: true lets it propose a repo outside its repos as a new workspace: nothing is made before the human confirms it in the Inbox, and then the repo joins its repos, made as <workspace_root>/<slug> (the file's workspace_root, an absolute or ~/ path; unset, " + WORKSPACE_ROOT_DEFAULT + ")"],
      example: [{ id: "grok", token_sha256: "0".repeat(64), repos: ["app"] }],
    },  };
  let current = null, status = null, problem = null;
  try {
    const w = readWebConfig(env);
    current = { lead: w.lead, worker: w.worker, workers: w.workers.map((p) => Object.fromEntries(Object.entries(p).filter(([, x]) => x !== null))),
      auto: { wip: w.auto.wip, l0: w.auto.l0.map(entryName), l1: w.auto.l1.map(entryName) }, decision: Object.fromEntries(DECISION_FIELDS.map((k) => [k, w.decision[k]])), bots: readBots(env) };
    status = { decision: w.decision.status, autoProblem: w.autoProblem };
  } catch (e) { problem = e.message; }
  return {
    path, apply: "loomr config apply < patch.json, or --file <path>",
    applyRules: ["a JSON object with any of " + WEB_KEYS.join(", ") + "; each section sent replaces that section whole, one left out stays as it is",
      "every key is checked first: one refusal exits 2 naming it, and the file stays byte for byte as it was", "keys the file holds that no section shows (decision.api_key, newer ones) are kept"],
    agents: LEADS, installed: onPath(env), efforts: EFFORT_LEVELS, providers, apiFormats: API_FORMATS, sections,
    example: { lead: sections.lead.example, worker: sections.worker.example }, current, status, problem, models: models?.models ?? null,
  };
}
const compact = (v) => JSON.stringify(v);
export const SCHEMA_MODEL_CAP = 20;
function modelLine(agent, models) {
  if (models.length <= SCHEMA_MODEL_CAP) return agent + " " + (models.join(", ") || "none listed");
  const more = "+" + (models.length - SCHEMA_MODEL_CAP) + " more" + (agent === "pi" ? "; run pi --list-models <search>" : "");
  return agent + " " + models.slice(0, SCHEMA_MODEL_CAP).join(", ") + ", ... (" + more + ")";
}
export function formatSchema(s) {
  const W = 10, list = (k, lines) => lines.map((l, i) => (i ? "" : k).padEnd(W) + l + "\n").join("");
  return list("file", [s.path]) + list("apply", [s.apply, ...s.applyRules])
    + list("agents", [s.agents.join(", ") + " · on PATH: " + (s.installed.join(", ") || "none")])
    + list("efforts", Object.entries(s.efforts).map(([a, l]) => a + " " + l.join("|")))
    + (s.models ? list("models", Object.entries(s.models).map(([a, l]) => modelLine(a, l))) : "")
    + Object.entries(s.sections).map(([k, sec]) => list(k, [compact(sec.shape), ...sec.rules.map((r) => "- " + r), "e.g. " + compact(sec.example)])).join("")
    + list("providers", s.providers.map((p) => p.name + " · key " + p.keyEnv + (p.keyOptional ? " (optional)" : "") + (p.defaultModel ? " · model " + p.defaultModel : "") + (p.format ? " · format " + p.format : "")))
    + list("example", [compact(s.example)])
    + list("current", [s.current ? compact(s.current) : "unreadable: " + s.problem])
    + (s.status ? list("status", ["decision " + (s.status.decision.active ? "active · " + s.status.decision.model : "off · " + s.status.decision.reason), ...(s.status.autoProblem ? ["auto cannot run, the defaults stand in: " + s.status.autoProblem] : [])]) : "");
}
export function applyConfig(env, text) {
  const src = String(text ?? "").trim();
  if (!src) bad("config apply needs a JSON object on stdin or --file, e.g. " + compact(configSchema({ env: {} }).example));
  let patch;
  try { patch = JSON.parse(src); } catch (e) { bad("config apply: not valid JSON: " + e.message); }
  if (!isObj(patch) || !Object.keys(patch).length) bad("config apply needs a non-empty JSON object with any of " + WEB_KEYS.join(", "));
  return { applied: Object.keys(patch), config: saveWebConfig(env, patch) };
}
