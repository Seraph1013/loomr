import { test, expect } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { decide, decisionSettings, routeModel, classifyTier, parseDecideArgs, checkQuestions, chatRequest, PROVIDERS, ROUTE_QUESTION, TIER_QUESTION } from "../cli/decide.js";
import { OPEN } from "./launch-fixture.js";

const ON = { LOOMR_DECISION_PROVIDER: "gemini-decision-2", GEMINI_API_KEY: "k-test" };
const QS = {
  broken: { type: "noul", instructions: "Did the build break?" },
  tier: { type: "choice", instructions: "Which tier?", criteria: { light: "small", heavy: "big" } },
  risk: { type: "score", instructions: "How risky?", criteria: ["low", "mid", "high"] },
};
const ANSWERS = {
  broken: { type: "noul", noul: 0.9, confidence: 0.9 },
  tier: { type: "choice", choice: "heavy", probabilities: { light: 0.2, heavy: 0.8 }, confidence: 0.8 },
  risk: { type: "score", score: 1.25, probabilities: { 0: 0.1, 1: 0.55, 2: 0.35 }, legend: { 0: "low", 1: "mid", 2: "high" }, confidence: 0.55 },
};
function mockFetch(reply = () => ({ status: 200, body: { answers: ANSWERS, usage: { total_tokens: 9 } } })) {
  const calls = [];
  const fetch = async (url, init) => {
    const call = { url, method: init.method, headers: init.headers, body: JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    const r = await reply(call);
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status });
  };
  return { fetch, calls };
}
const hang = ({ honor }) => (call) => new Promise((_, reject) => { if (honor) call.signal.addEventListener("abort", () => reject(call.signal.reason)); });

test("gemini-decision-2: one POST with x-goog-api-key and the noul/choice/score questions as given; answers come back normalized", async () => {
  const m = mockFetch();
  const r = await decide({ input: "diff text", questions: QS }, { env: ON, fetch: m.fetch });
  expect(m.calls.length).toBe(1);
  const [c] = m.calls;
  expect([c.url, c.method, c.headers["x-goog-api-key"], c.headers["Content-Type"]]).toEqual(["https://generativelanguage.googleapis.com/v1beta/decisions", "POST", "k-test", "application/json"]);
  expect(c.body).toEqual({ model: "gemini-decision-2", input: "diff text", questions: QS });
  expect(c.signal).toBeInstanceOf(AbortSignal);
  expect(r).toEqual({ ok: true, fallback: false, provider: "gemini-decision-2", model: "gemini-decision-2", answers: {
    broken: { type: "noul", value: true, confidence: 0.9, probabilities: { yes: 0.9, no: expect.closeTo(0.1, 6) } },
    tier: { type: "choice", value: "heavy", confidence: 0.8, probabilities: { light: 0.2, heavy: 0.8 } },
    risk: { type: "score", value: 1.25, confidence: 0.55, probabilities: { 0: 0.1, 1: 0.55, 2: 0.35 } },
  } });
});

test("GEMINI_BASE_URL moves the endpoint, trailing slash or not", async () => {
  const m = mockFetch();
  await decide({ input: "x", questions: QS }, { env: { ...ON, GEMINI_BASE_URL: "http://127.0.0.1:9/" }, fetch: m.fetch });
  expect(m.calls[0].url).toBe("http://127.0.0.1:9/v1beta/decisions");
});

test("off by default: no provider, an unknown one, \"off\" or a missing key means no request and a fallback naming why", async () => {
  const m = mockFetch();
  const cases = [
    [{}, {}, "no decision model: set decision.provider or LOOMR_DECISION_PROVIDER"],
    [{ GEMINI_API_KEY: "k" }, {}, "no decision model: set decision.provider or LOOMR_DECISION_PROVIDER"],
    [{ LOOMR_DECISION_PROVIDER: "gemini-decision-2" }, {}, "GEMINI_API_KEY is not set"],
    [{ GEMINI_API_KEY: "  " }, { decision: { provider: "gemini-decision-2" } }, "GEMINI_API_KEY is not set"],
    [{ ...ON, LOOMR_DECISION_PROVIDER: "off" }, { decision: { provider: "gemini-decision-2" } }, "no decision model: set decision.provider or LOOMR_DECISION_PROVIDER"],
    [{ GEMINI_API_KEY: "k" }, { decision: { provider: "oracle-9" } }, 'unknown decision provider "oracle-9": pick gemini-decision-2|jev|jev-omni|custom'],
    [{ GEMINI_API_KEY: "k" }, { decision: "garbage" }, "no decision model: set decision.provider or LOOMR_DECISION_PROVIDER"],
  ];
  for (const [env, file, reason] of cases) {
    const settings = decisionSettings(env, file);
    expect(await decide({ input: "x", questions: QS }, { env, settings, fetch: m.fetch })).toEqual({ ok: false, fallback: true, reason });
    expect(await routeModel({ title: "t" }, { env, settings: { ...settings, light_model: "a", heavy_model: "b" }, fetch: m.fetch })).toBeNull();
  }
  expect(m.calls.length).toBe(0);
  expect(decisionSettings(ON, { decision: { provider: "x", light_model: "sonnet", heavy_model: "opus" } }, "/f.json")).toEqual({ active: true, provider: "gemini-decision-2", from: "LOOMR_DECISION_PROVIDER", keyEnv: "GEMINI_API_KEY", keySet: true, model: "gemini-decision-2", base_url: "https://generativelanguage.googleapis.com", api_format: "decisions", light_model: "sonnet", heavy_model: "opus", reason: null });
  expect(JSON.stringify(decisionSettings(ON, {}))).not.toContain("k-test");
});

test("fail-open: timeout, a fetch that ignores its abort, a network error, HTTP 500, bad JSON and malformed answers all fall back and never throw", async () => {
  const reasons = [];
  const go = async (reply, timeoutMs = 2000, routes = false) => {
    const m = mockFetch(reply), t0 = Date.now();
    const r = await decide({ input: "x", questions: QS }, { env: ON, fetch: m.fetch, timeoutMs });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.ok).toBe(false);
    expect(r.fallback).toBe(true);
    reasons.push(r.reason);
    expect(await routeModel({ title: "t" }, { env: ON, settings: { ...decisionSettings(ON), light_model: "a", heavy_model: "b" }, fetch: m.fetch, timeoutMs })).toEqual(routes ? expect.objectContaining({ tier: "heavy" }) : null);
  };
  await go(hang({ honor: true }), 30);
  await go(hang({ honor: false }), 30);
  await go(() => { throw new TypeError("connect ECONNREFUSED"); });
  await go(() => ({ status: 500, body: "internal\n  error" }));
  await go(() => ({ status: 429, body: { error: { code: 429 } } }));
  await go(() => ({ status: 200, body: "<html>not json" }));
  await go(() => ({ status: 200, body: { nope: 1 } }));
  await go(() => ({ status: 200, body: { answers: { ...ANSWERS, tier: { ...ANSWERS.tier, choice: "medium" } } } }));
  await go(() => ({ status: 200, body: { answers: { ...ANSWERS, broken: { type: "noul", confidence: 2 } } } }), 2000, true);
  await go(() => ({ status: 200, body: { answers: { broken: ANSWERS.broken } } }));
  expect(reasons).toEqual([
    "timed out after 30ms", "timed out after 30ms", "network error: connect ECONNREFUSED", "HTTP 500: internal error", 'HTTP 429: {"error":{"code":429}}',
    "response is not JSON", "malformed response: no answers object", "malformed response: tier chose an option that was not offered",
    "malformed response: broken has no confidence in 0..1", "malformed response: tier is missing or not a choice",
  ]);
  const m = mockFetch();
  expect((await decide({ input: "x", questions: { "bad id": QS.broken } }, { env: ON, fetch: m.fetch })).reason).toContain("must be 1-64");
  expect((await decide({ input: " ", questions: QS }, { env: ON, fetch: m.fetch })).reason).toBe("input must be a non-empty string");
  expect(m.calls.length).toBe(0);
});

test("routeModel asks one light|heavy choice about the title and body, and maps the answer to that tier's model", async () => {
  const settings = { ...decisionSettings(ON), light_model: "sonnet", heavy_model: "opus" };
  for (const tier of ["light", "heavy"]) {
    const m = mockFetch(() => ({ status: 200, body: { answers: { tier: { type: "choice", choice: tier, probabilities: {}, confidence: 0.75 } } } }));
    expect(await routeModel({ title: "Fix typo", body: "in README" }, { env: ON, settings, fetch: m.fetch })).toEqual({ tier, model: tier === "light" ? "sonnet" : "opus", provider: "gemini-decision-2", confidence: 0.75 });
    expect(m.calls[0].body.questions).toEqual({ tier: ROUTE_QUESTION });
    expect(m.calls[0].body.input).toBe("Title: Fix typo\n\nBody:\nin README");
  }
  const m = mockFetch();
  expect(await routeModel({ title: "t" }, { env: ON, settings: { ...settings, heavy_model: null }, fetch: m.fetch })).toBeNull();
  expect(m.calls.length).toBe(0);
});

test("questions: the three types and their criteria are checked before any request", () => {
  expect(checkQuestions(QS)).toBeNull();
  expect(checkQuestions({})).toContain("1 to 1000");
  expect(checkQuestions({ a: { type: "bool", instructions: "x" } })).toBe("a: type must be noul|choice|score");
  expect(checkQuestions({ a: { type: "choice", instructions: "x", criteria: { one: "" } } })).toContain("2 or more options");
  expect(checkQuestions({ a: { type: "score", instructions: "x", criteria: ["only"] } })).toContain("2 or more levels");
  expect(checkQuestions({ a: { type: "noul", instructions: "" } })).toBe("a: instructions must be a non-empty string");
  expect(Object.keys(PROVIDERS)).toEqual(["gemini-decision-2", "jev", "jev-omni", "custom"]);
});

test("decide argv: --choice and --score shape the --q before them; mistakes are named", () => {
  expect(parseDecideArgs(["--input", "ctx", "--q", "Docs only?", "--q", "Tier?", "--choice", "light, heavy", "--q", "Risk?", "--score=low,mid,high", "--json"])).toEqual({
    input: "ctx", questionsJson: null, json: true, help: false,
    questions: { q1: { type: "noul", instructions: "Docs only?" }, q2: { type: "choice", instructions: "Tier?", criteria: { light: "", heavy: "" } }, q3: { type: "score", instructions: "Risk?", criteria: ["low", "mid", "high"] } },
  });
  const err = (...a) => parseDecideArgs(a).error;
  expect(err("--q", "x")).toBe("decide needs --input <text>, or --input - for stdin");
  expect(err("--input", "x")).toBe("decide needs a --q <question> or --questions-json <json>");
  expect(err("--input", "x", "--choice", "a,b")).toBe("--choice follows the --q it shapes, once");
  expect(err("--input", "x", "--q", "y", "--choice", "a,b", "--score", "c,d")).toBe("--score follows the --q it shapes, once");
  expect(err("--input", "x", "--q", "y", "--choice", "a,a")).toBe("--choice values must differ");
  expect(err("--input", "-", "--questions-json", "-")).toBe("only one of --input and --questions-json can read stdin");
  expect(err("--input", "x", "--q", "y", "--questions-json", "{}")).toBe("pass --q or --questions-json, not both");
  expect(err("--input", "x", "--model", "y")).toBe("unknown option for decide: --model");
  expect(err("stray")).toBe("decide takes no positional arguments (got: stray)");
  expect(err("--input")).toBe("--input needs a value");
});

const on = (env, decision) => decisionSettings(env, decision ? { decision } : {}, "/cfg.json");
const ask = async (env, decision, reply) => {
  const m = mockFetch(reply), settings = on(env, decision);
  return { settings, r: await decide({ input: "diff text", questions: QS }, { env, settings, fetch: m.fetch, timeoutMs: 200 }), calls: m.calls };
};
const SECRET = "sk-do-not-print-7";

test("gemini-decision-2: decision.base_url and decision.model move it; GEMINI_BASE_URL beats the file", async () => {
  const file = { provider: "gemini-decision-2", base_url: "https://proxy.example/g/", model: "gemini-decision-2-pro" };
  const a = await ask({ GEMINI_API_KEY: "k" }, file);
  expect([a.calls[0].url, a.calls[0].body.model, a.calls[0].headers["x-goog-api-key"], a.r.model]).toEqual(["https://proxy.example/g/v1beta/decisions", "gemini-decision-2-pro", "k", "gemini-decision-2-pro"]);
  const b = await ask({ GEMINI_API_KEY: "k", GEMINI_BASE_URL: "http://127.0.0.1:9" }, file);
  expect(b.calls[0].url).toBe("http://127.0.0.1:9/v1beta/decisions");
  expect(on({ GEMINI_API_KEY: "k" }, { provider: "gemini-decision-2", api_format: "openai-chat" }).reason).toBe("gemini-decision-2 speaks decisions only: drop decision.api_format");
});

test("jev: POST {base}/v1/systemone with a Bearer key; JEV_BASE_URL and decision.model override; no key, no request", async () => {
  const a = await ask({ LOOMR_DECISION_PROVIDER: "jev", JEV_API_KEY: "jk" });
  expect(a.settings).toMatchObject({ active: true, keyEnv: "JEV_API_KEY", keySet: true, model: "jev-latest", base_url: "https://api.typesafe.ai", api_format: "systemone" });
  expect([a.calls[0].url, a.calls[0].headers.Authorization, a.calls[0].headers["x-goog-api-key"]]).toEqual(["https://api.typesafe.ai/v1/systemone", "Bearer jk", undefined]);
  expect(a.calls[0].body).toEqual({ model: "jev-latest", input: "diff text", questions: QS });
  expect(a.r).toMatchObject({ ok: true, provider: "jev", model: "jev-latest", answers: { tier: { value: "heavy" } } });
  const b = await ask({ JEV_API_KEY: "jk", JEV_BASE_URL: "https://eu.typesafe.ai/" }, { provider: "jev", model: "jev-2", base_url: "https://ignored.example" });
  expect([b.calls[0].url, b.calls[0].body.model, b.r.model]).toEqual(["https://eu.typesafe.ai/v1/systemone", "jev-2", "jev-2"]);
  const c = await ask({}, { provider: "jev" });
  expect([c.r, c.calls.length]).toEqual([{ ok: false, fallback: true, reason: "JEV_API_KEY is not set" }, 0]);
});

test("jev-omni: self-hosted needs a base URL, not a key; the URL picks the path and the format", async () => {
  expect(on({ LOOMR_DECISION_PROVIDER: "jev-omni" })).toMatchObject({ active: false, reason: "jev-omni needs a base URL: set decision.base_url or JEV_OMNI_BASE_URL" });
  const a = await ask({ LOOMR_DECISION_PROVIDER: "jev-omni", JEV_OMNI_BASE_URL: "http://192.168.1.20:8080" });
  expect(a.settings).toMatchObject({ active: true, keyEnv: "JEV_OMNI_API_KEY", keySet: false, model: "jev-omni", api_format: "decisions" });
  expect([a.calls[0].url, a.calls[0].headers.Authorization, a.calls[0].body]).toEqual(["http://192.168.1.20:8080/v1/decisions", undefined, { model: "jev-omni", input: "diff text", questions: QS }]);
  expect(a.r).toMatchObject({ ok: true, provider: "jev-omni", model: "jev-omni" });
  const keyed = await ask({ JEV_OMNI_API_KEY: "ok" }, { provider: "jev-omni", base_url: "http://localhost:8000/v1" });
  expect([keyed.calls[0].url, keyed.calls[0].headers.Authorization]).toEqual(["http://localhost:8000/v1/decisions", "Bearer ok"]);
  const exact = await ask({}, { provider: "jev-omni", base_url: "http://localhost:8000/api/systemone", model: "jev-omni-8b" });
  expect([exact.calls[0].url, exact.settings.api_format, exact.calls[0].body.model]).toEqual(["http://localhost:8000/api/systemone", "systemone", "jev-omni-8b"]);
  const chat = await ask({}, { provider: "jev-omni", base_url: "http://localhost:8000/v1/chat/completions" }, () => ({ status: 200, body: { choices: [{ message: { content: JSON.stringify({ answers: ANSWERS }) } }] } }));
  expect([chat.settings.api_format, chat.calls[0].url, chat.calls[0].body.model, chat.r.ok]).toEqual(["openai-chat", "http://localhost:8000/v1/chat/completions", "jev-omni", true]);
});

test("custom: decisions and systemone post {model, input, questions}; decision.api_key_env names the key, or none at all", async () => {
  for (const [format, url] of [["decisions", "https://dm.internal/v1/decisions"], ["systemone", "https://dm.internal/v1/systemone"]]) {
    const r = await ask({ CORP_KEY: "ck" }, { provider: "custom", base_url: "https://dm.internal", model: "m1", api_format: format, api_key_env: "CORP_KEY" });
    expect(r.settings).toMatchObject({ active: true, keyEnv: "CORP_KEY", keySet: true, api_format: format, model: "m1" });
    expect([r.calls[0].url, r.calls[0].headers.Authorization, r.calls[0].body]).toEqual([url, "Bearer ck", { model: "m1", input: "diff text", questions: QS }]);
    expect(r.r).toMatchObject({ ok: true, provider: "custom", model: "m1", answers: { broken: { value: true } } });
  }
  const defaults = await ask({ LOOMR_DECISION_PROVIDER: "custom", LOOMR_DECISION_BASE_URL: "http://10.0.0.5:7000/" }, { model: "m2" });
  expect([defaults.settings.keyEnv, defaults.settings.api_format, defaults.calls[0].url, defaults.calls[0].headers.Authorization]).toEqual(["LOOMR_DECISION_API_KEY", "decisions", "http://10.0.0.5:7000/v1/decisions", undefined]);
  const envKey = await ask({ LOOMR_DECISION_API_KEY: "lk" }, { provider: "custom", base_url: "http://h", model: "m" });
  expect(envKey.calls[0].headers.Authorization).toBe("Bearer lk");
});

test("custom openai-chat: one chat completion asking for the {answers} JSON, parsed from the message and held to the same strict check", async () => {
  const reply = (content) => () => ({ status: 200, body: { id: "c1", choices: [{ index: 0, message: { role: "assistant", content } }] } });
  const file = { provider: "custom", base_url: "https://llm.example/v1", model: "qwen-x", api_format: "openai-chat" };
  const a = await ask({ LOOMR_DECISION_API_KEY: "ok" }, file, reply(JSON.stringify({ answers: ANSWERS })));
  const [c] = a.calls;
  expect([c.url, c.headers.Authorization]).toEqual(["https://llm.example/v1/chat/completions", "Bearer ok"]);
  expect(c.body).toEqual(chatRequest("qwen-x", "diff text", QS));
  expect([c.body.temperature, c.body.response_format, c.body.messages.map((m) => m.role)]).toEqual([0, { type: "json_object" }, ["system", "user"]]);
  expect(JSON.parse(c.body.messages[1].content)).toEqual({ input: "diff text", questions: QS });
  for (const shape of ['"answers"', '"noul"', '"choice"', '"score"', '"probabilities"', '"confidence"']) expect(c.body.messages[0].content).toContain(shape);
  expect(a.r).toMatchObject({ ok: true, provider: "custom", model: "qwen-x", answers: { broken: { value: true }, tier: { value: "heavy" }, risk: { value: 1.25 } } });
  expect((await ask({}, file, reply("```json\n" + JSON.stringify({ answers: ANSWERS }) + "\n```"))).r.ok).toBe(true);
  const reasons = [];
  for (const r of [reply("I think yes"), reply(JSON.stringify({ answers: { ...ANSWERS, tier: { ...ANSWERS.tier, choice: "medium" } } })), reply(JSON.stringify({ answers: { ...ANSWERS, risk: { ...ANSWERS.risk, score: 7 } } })), reply(JSON.stringify({ verdict: "yes" })), () => ({ status: 200, body: { choices: [] } }), () => ({ status: 401, body: { error: "bad key" } })]) {
    const { r: out } = await ask({}, file, r);
    expect([out.ok, out.fallback]).toEqual([false, true]);
    reasons.push(out.reason);
  }
  expect(reasons).toEqual([
    "malformed response: message content is not JSON", "malformed response: tier chose an option that was not offered", "malformed response: risk has no score in range",
    "malformed response: no answers object", "malformed response: no choices[0].message.content", 'HTTP 401: {"error":"bad key"}',
  ]);
});

test("custom and jev-omni: a missing or bad base URL, model or api_format turns it off with the reason, before any request", async () => {
  const cases = [
    [{}, { provider: "custom", model: "m" }, "custom needs a base URL: set decision.base_url or LOOMR_DECISION_BASE_URL"],
    [{}, { provider: "custom", base_url: "http://h" }, "custom needs decision.model"],
    [{}, { provider: "custom", base_url: "ftp://h", model: "m" }, 'decision.base_url must be an http(s) URL, not "ftp://h"'],
    [{ LOOMR_DECISION_BASE_URL: "localhost:9" }, { provider: "custom", model: "m" }, 'LOOMR_DECISION_BASE_URL must be an http(s) URL, not "localhost:9"'],
    [{}, { provider: "custom", base_url: "http://h", model: "m", api_format: "grpc" }, "decision.api_format must be decisions|systemone|openai-chat"],
    [{}, { provider: "custom", base_url: "http://h/v1/chat/completions", model: "m", api_format: "decisions" }, "decision.api_format is decisions but the base URL ends in /chat/completions"],
    [{ GEMINI_API_KEY: "k" }, { provider: "gemini-decision-2", api_key_env: "X" }, "decision.api_key and decision.api_key_env are for custom; gemini-decision-2 reads GEMINI_API_KEY"],
  ];
  for (const [env, file, reason] of cases) {
    const r = await ask(env, file);
    expect([r.settings.active, r.r, r.calls.length]).toEqual([false, { ok: false, fallback: true, reason }, 0]);
  }
  expect(on({ LOOMR_DECISION_PROVIDER: "jev-omni" }, { provider: "custom", base_url: "http://h", model: "m" }).reason).toBe("jev-omni needs a base URL: set decision.base_url or JEV_OMNI_BASE_URL");
  expect(on({ LOOMR_DECISION_PROVIDER: "custom" }, { base_url: "http://h", model: "m" })).toMatchObject({ active: true, base_url: "http://h", from: "LOOMR_DECISION_PROVIDER" });
});

test("no secret leaves env: settings report keySet, never the key, for every provider; a key in the file is still sent", async () => {
  const envs = [
    [{ GEMINI_API_KEY: SECRET }, { provider: "gemini-decision-2" }],
    [{ JEV_API_KEY: SECRET }, { provider: "jev" }],
    [{ JEV_OMNI_API_KEY: SECRET, JEV_OMNI_BASE_URL: "http://h" }, { provider: "jev-omni" }],
    [{ LOOMR_DECISION_API_KEY: SECRET }, { provider: "custom", base_url: "http://h", model: "m" }],
    [{}, { provider: "custom", base_url: "http://h", model: "m", api_key: SECRET }],
  ];
  for (const [env, file] of envs) {
    const s = on(env, file);
    expect([s.active, s.keySet, JSON.stringify(s).includes(SECRET), Object.values(s).includes(SECRET)]).toEqual([true, true, false, false]);
  }
  const inline = await ask({}, { provider: "custom", base_url: "http://h", model: "m", api_key: SECRET });
  expect(inline.calls[0].headers.Authorization).toBe("Bearer " + SECRET);
  expect((await ask({ LOOMR_DECISION_API_KEY: "env-k" }, { provider: "custom", base_url: "http://h", model: "m", api_key: SECRET })).calls[0].headers.Authorization).toBe("Bearer env-k");
});

test("fail-open is the same for every provider: HTTP errors, bad JSON, a timeout and a dropped connection fall back", async () => {
  const setups = [
    [{ GEMINI_API_KEY: "k" }, { provider: "gemini-decision-2" }],
    [{ JEV_API_KEY: "k" }, { provider: "jev" }],
    [{}, { provider: "jev-omni", base_url: "http://localhost:1" }],
    [{}, { provider: "custom", base_url: "http://localhost:1", model: "m", api_format: "systemone" }],
    [{}, { provider: "custom", base_url: "http://localhost:1", model: "m", api_format: "openai-chat" }],
  ];
  for (const [env, file] of setups) {
    const reasons = [];
    for (const reply of [() => ({ status: 502, body: "bad gateway" }), () => ({ status: 200, body: "<html>" }), hang({ honor: true }), hang({ honor: false }), () => { throw new TypeError("socket hang up"); }]) {
      const t0 = Date.now(), { r } = await ask(env, file, reply);
      expect(Date.now() - t0).toBeLessThan(1000);
      expect([r.ok, r.fallback]).toEqual([false, true]);
      reasons.push(r.reason);
    }
    expect([file.provider, reasons]).toEqual([file.provider, ["HTTP 502: bad gateway", "response is not JSON", "timed out after 200ms", "timed out after 200ms", "network error: socket hang up"]]);
  }
});

test("classifyTier asks one L0|L1|L2 choice about the title, OWNS and body, and returns the tier; null when off or on any failure", async () => {
  expect(Object.keys(TIER_QUESTION.criteria)).toEqual(["L0", "L1", "L2"]);
  expect(checkQuestions({ tier: TIER_QUESTION })).toBeNull();
  const settings = on({ JEV_API_KEY: "k" }, { provider: "jev" });
  for (const tier of ["L0", "L1", "L2"]) {
    const m = mockFetch(() => ({ status: 200, body: { answers: { tier: { type: "choice", choice: tier, probabilities: {}, confidence: 0.7 } } } }));
    expect(await classifyTier({ title: "Deploy to prod", body: "ship it", owns: ["cli/a.js", "tests/a.test.js"] }, { env: { JEV_API_KEY: "k" }, settings, fetch: m.fetch })).toEqual({ tier, confidence: 0.7, provider: "jev", model: "jev-latest" });
    expect(m.calls[0].body.questions).toEqual({ tier: TIER_QUESTION });
    expect(m.calls[0].body.input).toBe("Title: Deploy to prod\n\nOwns: cli/a.js, tests/a.test.js\n\nBody:\nship it");
  }
  const m = mockFetch(() => ({ status: 200, body: { answers: { tier: { type: "choice", choice: "L3", confidence: 0.9 } } } }));
  expect(await classifyTier({ title: "t", owns: "docs/" }, { env: { JEV_API_KEY: "k" }, settings, fetch: m.fetch })).toBeNull();
  expect(m.calls[0].body.input).toBe("Title: t\n\nOwns: docs/");
  expect(await classifyTier({ title: "t" }, { env: { JEV_API_KEY: "k" }, settings, fetch: mockFetch(() => ({ status: 500, body: "" })).fetch })).toBeNull();
  expect(await classifyTier({ title: "t" }, { env: { JEV_API_KEY: "k" }, settings, fetch: mockFetch(hang({ honor: false })).fetch, timeoutMs: 30 })).toBeNull();
  const idle = mockFetch();
  expect(await classifyTier({ title: "t" }, { env: {}, fetch: idle.fetch })).toBeNull();
  expect(await classifyTier({ title: "t" }, { env: {}, settings: on({}, { provider: "jev" }), fetch: idle.fetch })).toBeNull();
  expect(idle.calls.length).toBe(0);
});

const loomr = async (args, { env = {}, fetch = mockFetch().fetch, input = "" } = {}) => {
  try { return await run(args, { env, fetch, stdin: () => input, exec: async () => ({ code: 0, stdout: "{}", stderr: "" }) }); }
  catch (e) { return { code: e.exit ?? 2, out: "", err: e.message }; }
};

test("loomr decide with no decision model: a clear fallback, exit 0, and no request", async () => {
  const m = mockFetch();
  const json = await loomr(["decide", "--input", "ctx", "--q", "Docs only?", "--json"], { fetch: m.fetch });
  expect(json).toEqual({ code: 0, out: JSON.stringify({ ok: false, fallback: true, reason: "no decision model: set decision.provider or LOOMR_DECISION_PROVIDER" }) + "\n" });
  const plain = await loomr(["decide", "--input", "ctx", "--q", "Docs only?"], { env: { LOOMR_DECISION_PROVIDER: "gemini-decision-2" }, fetch: m.fetch });
  expect(plain).toEqual({ code: 0, out: "fallback: GEMINI_API_KEY is not set · no decision model answered, decide yourself\n" });
  const home = mkdtempSync(join(tmpdir(), "dcfg-"));
  writeFileSync(join(home, "c.json"), "{not json");
  const broken = await loomr(["decide", "--input", "ctx", "--q", "x", "--json"], { env: { ...ON, LOOMR_CONFIG: join(home, "c.json") }, fetch: m.fetch });
  expect([broken.code, JSON.parse(broken.out).reason]).toEqual([0, expect.stringContaining("config unreadable: config")]);
  expect(m.calls.length).toBe(0);
});

test("loomr decide with a decision model: --q/--choice/--score or --questions-json, from --input or stdin, text or --json", async () => {
  const m = mockFetch();
  const r = await loomr(["decide", "--input", "-", "--q", "Did the build break?", "--q", "Which tier?", "--choice", "light,heavy", "--q", "How risky?", "--score", "low,mid,high"], {
    env: ON, input: "the log", fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      expect(body.input).toBe("the log");
      return new Response(JSON.stringify({ answers: { q1: ANSWERS.broken, q2: ANSWERS.tier, q3: ANSWERS.risk } }));
    },
  });
  expect(r).toEqual({ code: 0, out: "q1\tyes\tconfidence 0.90\tDid the build break?\nq2\theavy\tconfidence 0.80\tWhich tier?\nq3\t1.25 of 0-2\tconfidence 0.55\tHow risky?\nby gemini-decision-2\n" });
  const j = await loomr(["decide", "--input", "diff text", "--questions-json", "-", "--json"], { env: ON, input: JSON.stringify(QS), fetch: m.fetch });
  expect(JSON.parse(j.out)).toMatchObject({ ok: true, fallback: false, provider: "gemini-decision-2", answers: { tier: { value: "heavy" } } });
  expect(m.calls[0].body.questions).toEqual(QS);
  const down = await loomr(["decide", "--input", "x", "--q", "y", "--json"], { env: ON, fetch: mockFetch(() => ({ status: 503, body: "" })).fetch });
  expect([down.code, JSON.parse(down.out)]).toEqual([0, { ok: false, fallback: true, reason: "HTTP 503" }]);
});

test("loomr decide: caller mistakes are usage errors (exit 2), checked before any request; --help prints the usage", async () => {
  const m = mockFetch();
  for (const [args, err] of [
    [["decide", "--q", "x"], "decide needs --input <text>, or --input - for stdin"],
    [["decide", "--input", "x", "--questions-json", "{oops"], "--questions-json is not valid JSON"],
    [["decide", "--input", "x", "--questions-json", '{"a":{"type":"bool","instructions":"y"}}'], "--questions-json: a: type must be noul|choice|score"],
    [["decide", "--input", "   ", "--q", "y"], "decide needs a non-empty --input"],
  ]) {
    const r = await loomr(args, { env: ON, fetch: m.fetch });
    expect([r.code, r.err]).toEqual([2, expect.stringContaining(err)]);
  }
  expect(m.calls.length).toBe(0);
  expect((await loomr(["decide", "--help"])).out).toContain("loomr decide --input <text>|- (--q <question> [--choice <a,b,...>|--score <low,...,high>] ... | --questions-json <json>|-) [--json]");
});

function rig({ config, env = {}, reply } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "decide-"))), bin = join(home, "bin"), repo = join(home, "app"), feed = join(home, "feed.db");
  const path = join(home, ".config/loomr/config.json"), runs = [];
  mkdirSync(bin);
  for (const c of ["claude", "codex"]) { writeFileSync(join(bin, c), "#!/bin/sh\n"); chmodSync(join(bin, c), 0o755); }
  if (config !== undefined) { mkdirSync(join(home, ".config/loomr"), { recursive: true }); writeFileSync(path, JSON.stringify(config)); }
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const full = { HOME: home, PATH: bin, FEED_FILE: feed, FEED_AUTHOR: "me", FEED_LIVE: "", ...OPEN, ...env };
  const exec = async (cmd) => { if (cmd[1] === "run") runs.push(cmd); return { code: 0, stdout: cmd[1] === "run" ? '{"address":"tl' + runs.length + '"}' : '{"terminals":[]}', stderr: "" }; };
  const m = mockFetch(reply);
  const loomr = (...args) => run(args, { env: full, exec, fetch: m.fetch, stdin: () => "" });
  const modelOf = () => { const a = runs.at(-1), i = a.indexOf("--model"); return i < 0 ? null : a[i + 1]; };
  const worker = async (...args) => { const r = await loomr("post", "--repo", "app", "--title", "Rework the scheduler", "--body", "cross-module", "--launch", "--runtime", "hc", "--repo-dir", repo, ...args); return { out: r.out, model: modelOf() }; };
  return { home, path, repo, env: full, runs, calls: m.calls, loomr, worker, modelOf, saved: () => JSON.parse(readFileSync(path, "utf8")) };
}
const tierReply = (tier) => () => ({ status: 200, body: { answers: { tier: { type: "choice", choice: tier, probabilities: { light: 0.1, heavy: 0.9 }, confidence: 0.9 } } } });
const TIERS = { worker: { agent: "claude", model: "sonnet" }, decision: { provider: "gemini-decision-2", light_model: "haiku", heavy_model: "opus" } };

test("--launch without --model routes by the decision model: the thread's title and body in, that tier's model out", async () => {
  const r = rig({ config: TIERS, env: { GEMINI_API_KEY: "k" }, reply: tierReply("heavy") });
  const got = await r.worker();
  expect(got.model).toBe("opus");
  expect(got.out).toContain("model opus: gemini-decision-2 routed it heavy (confidence 0.90)\nlaunched hc tl1 in ");
  expect(r.calls.length).toBe(1);
  expect(r.calls[0].body.input).toBe("Title: Rework the scheduler\n\nBody:\ncross-module");
  const light = rig({ config: TIERS, env: { GEMINI_API_KEY: "k" }, reply: tierReply("light") });
  await light.loomr("post", "--repo", "app", "--title", "Fix a typo", "--thread", "TYPO", "--body", "README only");
  await light.loomr("dispatch", "TYPO", "--launch", "--runtime", "hc", "--repo-dir", light.repo, "--accept", "spell check passes");
  expect([light.modelOf(), light.calls[0].body.input]).toEqual(["haiku", "Title: Fix a typo\n\nBody:\nREADME only\n\nspell check passes"]);
  const bare = rig({ config: { decision: TIERS.decision }, env: { GEMINI_API_KEY: "k" }, reply: tierReply("light") });
  expect((await bare.worker()).model).toBe("haiku");
});

test("--launch: an explicit --model, the decision model off, or one tier unset means no request and the usual model", async () => {
  const explicit = rig({ config: TIERS, env: { GEMINI_API_KEY: "k" }, reply: tierReply("heavy") });
  expect((await explicit.worker("--model", "sonnet")).model).toBe("sonnet");
  expect((await explicit.worker("--model", "", "--agent", "codex")).model).toBeNull();
  await explicit.loomr("post", "--repo", "app", "--title", "Cmd", "--launch", "--runtime", "hc", "--repo-dir", explicit.repo, "--cmd", "true");
  expect(explicit.calls.length).toBe(0);
  for (const [config, env] of [[TIERS, {}], [{ ...TIERS, decision: { ...TIERS.decision, provider: undefined } }, { GEMINI_API_KEY: "k" }], [{ ...TIERS, decision: { ...TIERS.decision, heavy_model: undefined } }, { GEMINI_API_KEY: "k" }], [TIERS, { GEMINI_API_KEY: "k", LOOMR_DECISION_PROVIDER: "off" }]]) {
    const r = rig({ config, env, reply: tierReply("heavy") });
    const got = await r.worker();
    expect([got.model, r.calls.length, got.out.includes("routed")]).toEqual(["sonnet", 0, false]);
  }
});

test("--launch: when the decision model fails, times out or picks another vendor's model, the launch goes on with worker.model", async () => {
  for (const reply of [() => ({ status: 500, body: "boom" }), () => ({ status: 200, body: "nope" }), () => { throw new Error("offline"); }]) {
    const r = rig({ config: TIERS, env: { GEMINI_API_KEY: "k" }, reply });
    const got = await r.worker();
    expect([got.model, r.calls.length, got.out.includes("routed"), got.out.includes("launched hc tl1")]).toEqual(["sonnet", 1, false, true]);
  }
  const vendor = rig({ config: { ...TIERS, decision: { ...TIERS.decision, heavy_model: "gpt-5" } }, env: { GEMINI_API_KEY: "k" }, reply: tierReply("heavy") });
  expect((await vendor.worker()).model).toBe("sonnet");
  const none = rig({ config: { decision: TIERS.decision }, env: { GEMINI_API_KEY: "k" }, reply: () => ({ status: 500, body: "" }) });
  await expect(none.worker()).rejects.toThrow("--launch with claude needs --model");
  expect(none.runs.length).toBe(0);
});

test("config: decision.* keys are set and cleared like the others; loomr config shows them only once set, never the key", async () => {
  const r = rig({ env: { GEMINI_API_KEY: "k-secret-42" } });
  const before = (await r.loomr("config")).out;
  expect(before).not.toContain("decision");
  expect(JSON.parse((await r.loomr("config", "--json")).out).decision).toEqual({ provider: null, from: null, active: false, keyEnv: null, light_model: null, heavy_model: null, routes: false, problems: [] });
  await expect(r.loomr("config", "set", "decision.provider", "oracle-9")).rejects.toThrow('decision.provider must be gemini-decision-2|jev|jev-omni|custom, or "" to turn the decision model off');
  await expect(r.loomr("config", "set", "decision.model", "x")).rejects.toThrow("config set takes lead.agent, lead.model, lead.effort, worker.agent, worker.model, worker.effort, decision.provider, decision.light_model, decision.heavy_model, not decision.model");
  await r.loomr("config", "set", "decision.provider", "gemini-decision-2");
  expect((await r.loomr("config")).out).toContain(" · on · light unset · heavy unset\n  ! --launch routing needs both decision.light_model and decision.heavy_model\n");
  await r.loomr("config", "set", "decision.light_model", "haiku");
  await r.loomr("config", "set", "decision.heavy_model", "gpt-5");
  expect(r.saved()).toEqual({ decision: { provider: "gemini-decision-2", light_model: "haiku", heavy_model: "gpt-5" } });
  const shown = (await r.loomr("config")).out;
  expect(shown).toContain("decision gemini-decision-2 (" + r.path + ") · on · light haiku · heavy gpt-5 · --launch without --model routes by task\n");
  expect(shown).toContain('  ! routing skips it: model "gpt-5" belongs to codex, not claude');
  expect(shown + (await r.loomr("config", "--json")).out).not.toContain("k-secret-42");
  const keyless = rig({ config: TIERS });
  expect((await keyless.loomr("config")).out).toContain("· off, the agent decides itself · light haiku · heavy opus\n  ! GEMINI_API_KEY is not set\n");
  await r.loomr("config", "set", "decision.provider", "");
  expect(r.saved().decision).toEqual({ light_model: "haiku", heavy_model: "gpt-5" });
  expect(r.calls.length).toBe(0);
});
