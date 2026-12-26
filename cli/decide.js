import { isObj } from "../core/view.js";

export const DEFAULT_TIMEOUT_MS = 2000;
export const QUESTION_TYPES = ["noul", "choice", "score"];
const ID = /^[A-Za-z0-9_-]{1,64}$/, MAX_QUESTIONS = 1000, MAX_INPUT = 16000;
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const isProb = (v) => typeof v === "number" && v >= 0 && v <= 1;
export const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

class Fallback extends Error {}
const off = (reason) => ({ ok: false, fallback: true, reason });

export function checkQuestions(questions) {
  if (!isObj(questions)) return "questions must be an object of {id: {type, instructions, criteria}}";
  const ids = Object.keys(questions);
  if (!ids.length || ids.length > MAX_QUESTIONS) return "questions needs 1 to " + MAX_QUESTIONS + " entries";
  for (const id of ids) {
    const q = questions[id];
    if (!ID.test(id)) return "question id " + JSON.stringify(id) + " must be 1-64 of A-Z a-z 0-9 _ -";
    if (!isObj(q) || !QUESTION_TYPES.includes(q.type)) return id + ": type must be " + QUESTION_TYPES.join("|");
    if (!text(q.instructions)) return id + ": instructions must be a non-empty string";
    if (q.type === "choice" && (!isObj(q.criteria) || Object.keys(q.criteria).length < 2 || !Object.values(q.criteria).every((d) => typeof d === "string"))) return id + ": a choice needs criteria {option: description} with 2 or more options";
    if (q.type === "score" && (!Array.isArray(q.criteria) || q.criteria.length < 2 || !q.criteria.every(text))) return id + ": a score needs criteria [lowest, ..., highest] with 2 or more levels";
    if (q.type === "noul" && q.criteria !== undefined && !isObj(q.criteria)) return id + ": a noul's criteria, if any, is {true_description, false_description}";
  }
  return null;
}

function normalize(raw, questions) {
  if (!isObj(raw) || !isObj(raw.answers)) throw new Fallback("malformed response: no answers object");
  const out = {};
  for (const [id, q] of Object.entries(questions)) {
    const a = raw.answers[id], bad = (why) => new Fallback("malformed response: " + id + " " + why);
    if (!isObj(a) || a.type !== q.type) throw bad("is missing or not a " + q.type);
    if (!isProb(a.confidence)) throw bad("has no confidence in 0..1");
    if (q.type === "noul") {
      if (!isProb(a.noul)) throw bad("has no noul probability");
      out[id] = { type: "noul", value: a.noul >= 0.5, confidence: a.confidence, probabilities: { yes: a.noul, no: 1 - a.noul } };
    } else if (q.type === "choice") {
      if (!Object.hasOwn(q.criteria, a.choice)) throw bad("chose an option that was not offered");
      out[id] = { type: "choice", value: a.choice, confidence: a.confidence, probabilities: isObj(a.probabilities) ? a.probabilities : null };
    } else {
      if (typeof a.score !== "number" || a.score < 0 || a.score > q.criteria.length - 1) throw bad("has no score in range");
      out[id] = { type: "score", value: a.score, confidence: a.confidence, probabilities: isObj(a.probabilities) ? a.probabilities : null };
    }
  }
  return out;
}

async function postJson(fetchFn, url, headers, body, signal) {
  let res;
  try { res = await fetchFn(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal }); }
  catch (e) { throw new Fallback(e?.name === "AbortError" || e?.name === "TimeoutError" ? "timed out" : "network error: " + clip(String(e?.message ?? e), 160)); }
  if (!res.ok) {
    const detail = await res.text().then((t) => clip(t.replace(/\s+/g, " ").trim(), 160), () => "");
    throw new Fallback("HTTP " + res.status + (detail ? ": " + detail : ""));
  }
  try { return await res.json(); } catch { throw new Fallback("response is not JSON"); }
}

export const API_FORMATS = ["decisions", "systemone", "openai-chat"];
const LEAF = { decisions: "decisions", systemone: "systemone", "openai-chat": "chat/completions" };
export const HTTP_URL = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i;
const formatOfUrl = (url) => API_FORMATS.find((f) => url.endsWith("/" + LEAF[f])) ?? null;
const endpointOf = (base, format) => (formatOfUrl(base) ? base : base + (/\/v\d+[a-z0-9]*$/i.test(base) ? "/" : "/v1/") + LEAF[format]);

export const PROVIDERS = {
  "gemini-decision-2": {
    about: "Google Gemini Decisions API: POST {base}/v1beta/decisions with x-goog-api-key",
    keyEnv: "GEMINI_API_KEY", baseEnv: "GEMINI_BASE_URL", defaultBase: "https://generativelanguage.googleapis.com", defaultModel: "gemini-decision-2",
    format: "decisions", path: "/v1beta/decisions", auth: (key) => ({ "x-goog-api-key": key }),
  },
  jev: {
    about: "TypeSafe Jev, hosted System One: POST {base}/v1/systemone with a Bearer key",
    keyEnv: "JEV_API_KEY", baseEnv: "JEV_BASE_URL", defaultBase: "https://api.typesafe.ai", defaultModel: "jev-latest",
    format: "systemone", path: "/v1/systemone",
  },
  "jev-omni": {
    about: "Jev-Omni, open weights on your own host: POST {base}/v1/decisions, or the base URL as given when it names an endpoint; the key is optional",
    keyEnv: "JEV_OMNI_API_KEY", keyOptional: true, baseEnv: "JEV_OMNI_BASE_URL", defaultBase: null, defaultModel: "jev-omni", format: null,
  },
  custom: {
    about: "Any endpoint: decision.base_url, decision.model and decision.api_format (decisions|systemone|openai-chat); the key is optional",
    keyEnv: "LOOMR_DECISION_API_KEY", keyOptional: true, baseEnv: "LOOMR_DECISION_BASE_URL", defaultBase: null, defaultModel: null, format: null, ownKey: true,
  },
};
export const PROVIDER_NAMES = Object.keys(PROVIDERS);

const INLINE_KEYS = new WeakMap();

export function decisionSettings(env = {}, file = {}, from = "config") {
  const d = isObj(file?.decision) ? file.decision : {}, byEnv = text(env.LOOMR_DECISION_PROVIDER), named = text(d.provider);
  const provider = byEnv ?? named, base = {
    provider, from: byEnv ? "LOOMR_DECISION_PROVIDER" : provider ? from : null, keyEnv: null, keySet: false,
    model: null, base_url: null, api_format: null, light_model: text(d.light_model), heavy_model: text(d.heavy_model),
  };
  const no = (reason) => ({ active: false, ...base, reason });
  if (!provider || provider === "off") return no("no decision model: set decision.provider or LOOMR_DECISION_PROVIDER");
  const p = PROVIDERS[provider];
  if (!p) return no("unknown decision provider \"" + provider + "\": pick " + PROVIDER_NAMES.join("|"));
  const own = !named || named === provider ? d : {};
  if (!p.ownKey && (text(own.api_key) || text(own.api_key_env))) return no("decision.api_key and decision.api_key_env are for custom; " + provider + " reads " + p.keyEnv);
  const keyEnv = (p.ownKey && text(own.api_key_env)) || p.keyEnv, inline = p.ownKey ? text(own.api_key) : null, envKey = text(env[keyEnv]);
  Object.assign(base, { keyEnv, keySet: Boolean(envKey ?? inline), model: text(own.model) ?? p.defaultModel });
  const byBaseEnv = text(env[p.baseEnv]), url = (byBaseEnv ?? text(own.base_url) ?? p.defaultBase)?.replace(/\/+$/, "") ?? null;
  if (!url) return no(provider + " needs a base URL: set decision.base_url or " + p.baseEnv);
  if (!HTTP_URL.test(url)) return no((byBaseEnv ? p.baseEnv : "decision.base_url") + " must be an http(s) URL, not " + JSON.stringify(clip(url, 80)));
  base.base_url = url;
  const asked = text(own.api_format), byUrl = p.format ? null : formatOfUrl(url);
  if (asked && !API_FORMATS.includes(asked)) return no("decision.api_format must be " + API_FORMATS.join("|"));
  if (p.format && asked && asked !== p.format) return no(provider + " speaks " + p.format + " only: drop decision.api_format");
  if (asked && byUrl && asked !== byUrl) return no("decision.api_format is " + asked + " but the base URL ends in /" + LEAF[byUrl]);
  base.api_format = p.format ?? asked ?? byUrl ?? "decisions";
  if (!base.model) return no(provider + " needs decision.model");
  if (!p.keyOptional && !base.keySet) return no(keyEnv + " is not set");
  const on = { active: true, ...base, reason: null };
  if (inline && !envKey) INLINE_KEYS.set(on, inline);
  return on;
}

const CHAT_SYSTEM = "You answer closed-set questions about an input. The user message is JSON: {input, questions}; each question is " +
  "{type, instructions, criteria}. Reply with one JSON object and nothing else: {\"answers\": {\"<question id>\": <answer>}}, one answer for " +
  "every question id. noul: {\"type\": \"noul\", \"noul\": <probability of yes, 0..1>, \"confidence\": <0..1>}. choice: {\"type\": \"choice\", " +
  "\"choice\": \"<one key of criteria, verbatim>\", \"probabilities\": {\"<key>\": <0..1>}, \"confidence\": <0..1>}. score: {\"type\": \"score\", " +
  "\"score\": <0 (the first level of criteria) to the last level's index>, \"probabilities\": {\"0\": <0..1>}, \"confidence\": <0..1>}.";
export const chatRequest = (model, input, questions) => ({
  model, temperature: 0, response_format: { type: "json_object" },
  messages: [{ role: "system", content: CHAT_SYSTEM }, { role: "user", content: JSON.stringify({ input, questions }) }],
});
function chatAnswers(res) {
  const content = res?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Fallback("malformed response: no choices[0].message.content");
  const json = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
  try { return JSON.parse(json); } catch { throw new Fallback("malformed response: message content is not JSON"); }
}

async function ask(s, { input, questions, key, fetch, signal }) {
  const p = PROVIDERS[s.provider], url = p.path ? s.base_url + p.path : endpointOf(s.base_url, s.api_format);
  const auth = !key ? {} : p.auth ? p.auth(key) : { Authorization: "Bearer " + key };
  if (s.api_format !== "openai-chat") return postJson(fetch, url, auth, { model: s.model, input, questions }, signal);
  return chatAnswers(await postJson(fetch, url, auth, chatRequest(s.model, input, questions), signal));
}

export async function decide({ input, questions }, { env = {}, settings = decisionSettings(env), fetch = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!settings.active) return off(settings.reason);
  const problem = checkQuestions(questions);
  if (problem) return off(problem);
  if (typeof input !== "string" || !input.trim()) return off("input must be a non-empty string");
  const key = text(env[settings.keyEnv]) ?? INLINE_KEYS.get(settings) ?? null;
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Fallback("timed out after " + timeoutMs + "ms")), timeoutMs); });
  try {
    const raw = await Promise.race([ask(settings, { input, questions, key, fetch, signal: AbortSignal.timeout(timeoutMs) }), late]);
    return { ok: true, fallback: false, provider: settings.provider, model: settings.model, answers: normalize(raw, questions) };
  } catch (e) {
    return off(e instanceof Fallback ? (e.message === "timed out" ? "timed out after " + timeoutMs + "ms" : e.message) : "provider failed: " + clip(String(e?.message ?? e), 160));
  } finally { clearTimeout(timer); }
}

export const WAITING_TIMEOUT_MS = 4000;
const WAITING_INPUT = 4000;
export const WAITING_QUESTION = {
  type: "noul",
  instructions: "The input is the last chat message a lead agent wrote as it ended its turn; the lead runs a software pipeline of worker agents. " +
    "Is the lead halting the workflow until a human approves, permits or decides something before it acts? Count soft, declarative wording in any " +
    "language (such as 'holding until you confirm' or 'standing by for your explicit go-ahead'), not only direct questions.",
  criteria: {
    true_description: "The lead stops and waits for a human's approval, permission or decision before it acts",
    false_description: "Anything else: an answer to a question, a progress or completion report, or waiting on live workers, CI or another process",
  },
};
export async function checkWaitingForHuman(said, { env = {}, settings = decisionSettings(env), timeoutMs = WAITING_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const input = typeof said === "string" ? said.trim().slice(-WAITING_INPUT) : "";
  if (!settings.active || !input) return null;
  const r = await decide({ input, questions: { waiting: WAITING_QUESTION } }, { env, settings, fetch: fetchImpl, timeoutMs });
  return r.ok ? { waiting: r.answers.waiting.value } : null;
}

const taskInput = ({ title, body, owns }) => {
  const paths = Array.isArray(owns) ? owns.filter(text).join(", ") : text(owns);
  return clip(["Title: " + (title ?? ""), paths ? "Owns: " + paths : "", body ? "Body:\n" + body : ""].filter(Boolean).join("\n\n"), MAX_INPUT);
};

export const ROUTE_QUESTION = {
  type: "choice",
  instructions: "Which worker model tier fits this software task? Light: a small, well-scoped change. Heavy: complex work that needs deep reasoning.",
  criteria: {
    light: "Docs, copy, config, a one-file fix, a rename or unit tests for existing code",
    heavy: "Architecture or design, cross-module or multi-file changes, debugging an unknown cause, concurrency, security, performance or data migrations",
  },
};
export async function routeModel({ title, body }, { env = {}, settings = decisionSettings(env), fetch, timeoutMs } = {}) {
  if (!settings.active || !settings.light_model || !settings.heavy_model) return null;
  const r = await decide({ input: taskInput({ title, body }), questions: { tier: ROUTE_QUESTION } }, { env, settings, fetch, timeoutMs });
  if (!r.ok) return null;
  const { value: tier, confidence } = r.answers.tier;
  return { tier, model: settings[tier + "_model"], provider: r.provider, confidence };
}

export function parseDecideArgs(args) {
  const res = { input: null, questions: null, questionsJson: null, json: false, help: false }, qs = [];
  const err = (error) => ({ error });
  for (let i = 0; i < args.length; i++) {
    const a = args[i], eq = a.indexOf("="), name = a.startsWith("--") ? a.slice(2, eq < 0 ? undefined : eq) : null;
    if (a === "-h" || a === "--help") { res.help = true; continue; }
    if (a === "--json") { res.json = true; continue; }
    if (!["input", "q", "choice", "score", "questions-json"].includes(name)) return err(name ? "unknown option for decide: " + a : "decide takes no positional arguments (got: " + a + ")");
    if (eq < 0 && i + 1 >= args.length) return err("--" + name + " needs a value");
    const val = eq < 0 ? args[++i] : a.slice(eq + 1);
    if (name === "input") res.input = val;
    else if (name === "questions-json") res.questionsJson = val;
    else if (name === "q") qs.push({ type: "noul", instructions: val });
    else {
      const last = qs.at(-1);
      if (!last || last.type !== "noul" || last.criteria) return err("--" + name + " follows the --q it shapes, once");
      const items = val.split(",").map((s) => s.trim()).filter(Boolean);
      if (new Set(items).size !== items.length) return err("--" + name + " values must differ");
      Object.assign(last, name === "choice" ? { type: "choice", criteria: Object.fromEntries(items.map((o) => [o, ""])) } : { type: "score", criteria: items });
    }
  }
  if (res.help) return res;
  if (res.input === null) return err("decide needs --input <text>, or --input - for stdin");
  if (qs.length && res.questionsJson !== null) return err("pass --q or --questions-json, not both");
  if (!qs.length && res.questionsJson === null) return err("decide needs a --q <question> or --questions-json <json>");
  if (res.input === "-" && res.questionsJson === "-") return err("only one of --input and --questions-json can read stdin");
  if (qs.length) res.questions = Object.fromEntries(qs.map((q, i) => ["q" + (i + 1), q]));
  return res;
}

const pct = (p) => (typeof p === "number" ? p.toFixed(2) : "?");
export function formatDecision(r, questions) {
  if (!r.ok) return "fallback: " + r.reason + " · no decision model answered, decide yourself\n";
  const line = (id, a) => {
    const shown = a.type === "noul" ? (a.value ? "yes" : "no") : a.type === "score" ? a.value.toFixed(2) + " of 0-" + (questions[id].criteria.length - 1) : a.value;
    return id + "\t" + shown + "\tconfidence " + pct(a.confidence) + "\t" + clip(questions[id].instructions.replace(/\s+/g, " "), 80);
  };
  return Object.entries(r.answers).map(([id, a]) => line(id, a)).join("\n") + "\n" + "by " + r.provider + "\n";
}
