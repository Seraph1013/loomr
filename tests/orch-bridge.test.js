import { test, expect, afterAll, setSystemTime } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { setRole } from "../cli/guard.js";
import { isOrchestrator, guardedTerminals, markerOf } from "../cli/registry.js";
import { SEND_NOTE, makeRuntime, sendOutcome } from "../cli/runtime.js";
import { readOrchFeed, sendToOrch, interruptOrch, sendKeysOrch, ALLOWED_KEYS, sendCode, parseModfeed, foldOrch, isNote, isDecisionNote, modfeedBin, herdrHome, readOrchCard, answerOrch, approveOrch, cleanAnswers, parseHelper } from "../cli/orch-bridge.js";
import { listLiveOrchestrators } from "../cli/terminals.js";
import { serve, handler, ORCH_FEED_TTL_MS, ORCH_FEED_MAX_AGE_MS } from "../cli/serve.js";

const MODFEED = "/fake/flockbook-modfeed";
const TERMS = [
  { address: "t10", agent: "claude-code", cwd: "/w/alpha", where: "alpha / 1", state: "live", status: "idle", turn: 900 },
  { address: "t11", agent: "antigravity", cwd: "/w/alpha", where: "alpha / 2", state: "live", status: "working", turn: 5 },
  { address: "t12", agent: "claude-code", cwd: "/w/alpha-wt", where: "alpha / wt", name: "alpha-wt", parent: "t11", state: "live", status: "working", turn: 3 },
  { address: "t13", agent: "zsh", cwd: "/w/alpha", where: "alpha / 3", state: "live", turn: 0 },
  { address: "t14", agent: "pi", cwd: "/w/beta", where: "beta / 1", state: "live", status: "done", turn: 40 },
  { address: "t15", agent: "codex", cwd: "/w/beta", where: "beta / 2", state: "exited", turn: 2 },
  { address: "t16", agent: "claude-code", cwd: "/w/gamma", state: "live", status: "idle", turn: 1 },
  { address: "t17", agent: "claude-code", cwd: "/w/beta-w", where: "beta / 3", state: "live", status: "working", turn: 9 },
];
const ROWS = [
  { type: "header", cmd: "feed", protocol: 1 },
  { type: "log", agent: "claude" },
  { type: "splice", at: 0, count: 12 },
  { type: "row", id: "u1", k: "user", text: "帮我看下进度", ts: 1 },
  { type: "row", id: "a1", k: "assistant", text: "", ts: 2 },
  { type: "row", id: "tl1", k: "tools", ts: 3, chips: [{ text: "Read a file", calls: [{ name: "Read" }, { name: "Grep" }] }, { text: "Bash", calls: [] }] },
  { type: "row", id: "n1", k: "user", from: "t9 worker", text: "<loomr> X-1 evidence ready (bun test 9 pass)", ts: 4 },
  { type: "row", id: "n2", k: "user", text: "<hc> t9 finished", ts: 5 },
  { type: "row", id: "tg1", k: "tool_group", ts: 6, calls: [{ name: "Edit" }] },
  { type: "row", id: "a2", k: "assistant", text: "X-1 已验收。", ts: 7 },
  { type: "row", id: "f-a2", k: "footer", text: "16:28 · Worked 1m 22s · 4 tools" },
  { type: "row", id: "n3", k: "user", text: "<loomr> IDLE: Y-2 (2d)", ts: 8 },
  { type: "row", id: "u2", k: "user", text: "继续", ts: 9 },
  { type: "row", id: "a3", k: "assistant", text: "好的", ts: 10 },
  { type: "row", id: "f-a3", k: "footer", text: "16:30" },
  { type: "end", ok: true, ms: 3 },
];
const HC_STOPPED = { terminal: "t11", effect: "stopped", status: "idle" };
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";

function fakeExec({ terms = TERMS, modfeed = jsonl(ROWS), sendFails = false, send = null, modfeedThrows = false, interrupt = null, keys = null } = {}) {
  const box = { calls: [], sends: [], interrupts: [] };
  box.exec = async (cmd) => {
    box.calls.push(cmd);
    if (cmd[0] === "hc" && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: terms }), stderr: "" };
    if (cmd[0] === "hc" && cmd[1] === "keys") return keys ?? { code: 0, stdout: "{}", stderr: "" };
    if (cmd[0] === "hc" && cmd[1] === "interrupt") { box.interrupts.push(cmd.slice(2)); return interrupt ?? { code: 0, stdout: JSON.stringify(HC_STOPPED), stderr: "" }; }
    if (cmd[0] === "hc" && cmd[1] === "send") { box.sends.push(cmd.slice(2)); return send ?? (sendFails ? { code: 1, stdout: "", stderr: "hc: send failed" } : { code: 0, stdout: "", stderr: "" }); }
    if (cmd[0] === MODFEED) {
      if (modfeedThrows) throw new Error("ENOENT: no such file " + MODFEED);
      const t = cmd[cmd.indexOf("--terminal") + 1];
      if (t === "t10" || t === "t11") return { code: 0, stdout: modfeed, stderr: "" };
      return { code: 1, stdout: jsonl([{ type: "header" }, { type: "error", code: "no-terminal", message: "no terminal " + t + " in herdr-core" }, { type: "end", ok: false }]), stderr: "" };
    }
    return { code: 127, stdout: "", stderr: "unexpected " + cmd.join(" ") };
  };
  return box;
}

async function feedFile() {
  const file = join(mkdtempSync(join(tmpdir(), "orch-bridge-")), "loomr.db");
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t10", FEED_LIVE: "" };
  await run(["post", "--repo", "beta", "--title", "W", "--thread", "W1"], { env, exec: fakeExec().exec });
  await run(["dispatch", "W1", "--worker", "w", "--terminal", "t17", "--accept", "go"], { env, exec: fakeExec().exec });
  setRole(file, "S-guard", true, { terminal: "t10", agent: "claude", repo: "alpha" });
  return file;
}

test("listLiveOrchestrators: guarded first, then working; drops child workers, shells, dead and dispatched terminals; repo filter", async () => {
  const file = await feedFile(), { exec } = fakeExec();
  const all = await listLiveOrchestrators({ file, exec, env: {} });
  expect(all.map((o) => o.terminal)).toEqual(["t10", "t11", "t14", "t16"]);
  expect(all[0]).toEqual({ terminal: "t10", repo: "alpha", workspace: "alpha", cwd: "/w/alpha", agent: "claude-code", name: null, status: "idle", guarded: true, turn: 900 });
  expect(all.slice(1).every((o) => !o.guarded)).toBe(true);
  expect(all.find((o) => o.terminal === "t16").repo).toBe("gamma");
  expect((await listLiveOrchestrators({ file, exec, env: {}, repo: "alpha" })).map((o) => o.terminal)).toEqual(["t10", "t11"]);
  expect((await listLiveOrchestrators({ file, exec, env: {}, repo: "beta" })).map((o) => [o.terminal, o.agent])).toEqual([["t14", "pi"]]);
  const unguarded = join(mkdtempSync(join(tmpdir(), "orch-bridge-")), "loomr.db");
  expect((await listLiveOrchestrators({ file: unguarded, exec, env: {}, repo: "alpha" })).map((o) => o.terminal)).toEqual(["t11", "t10"]);
  await expect(listLiveOrchestrators({ file: unguarded, env: {}, exec: async () => { throw new Error("no hc"); } })).rejects.toThrow("hc did not answer: no hc");
});

test("parseModfeed + foldOrch: keeps user/assistant/footer, folds <loomr>/<hc> notes and tool chips into quiet chips", () => {
  const { rows, error } = parseModfeed(jsonl(ROWS));
  expect(error).toBeNull();
  expect(rows.map((r) => r.id)).toEqual(["u1", "a1", "tl1", "n1", "n2", "tg1", "a2", "f-a2", "n3", "u2", "a3", "f-a3"]);
  const shown = foldOrch(rows);
  expect(shown.map((r) => r.k + ":" + r.id)).toEqual(["user:u1", "quiet:quiet-tl1", "assistant:a2", "footer:f-a2", "quiet:quiet-n3", "user:u2", "assistant:a3", "footer:f-a3"]);
  expect(shown[1]).toMatchObject({ k: "quiet", count: 4, notes: 2, tools: 4, label: "Handled quietly: 2 worker notes · 4 tool calls" });
  expect(shown[4]).toMatchObject({ count: 1, notes: 1, tools: 0, label: "Handled quietly: 1 worker note" });
  expect(shown[3].text).toBe("16:28 · Worked 1m 22s · 4 tools");
  expect(parseModfeed(jsonl([{ type: "row", id: "a", k: "user", text: "x" }, { type: "row", id: "b", k: "user", text: "y" }, { type: "splice", at: 1 }, { type: "row", id: "c", k: "assistant", text: "z" }])).rows.map((r) => r.id)).toEqual(["a", "c"]);
  expect(parseModfeed(jsonl([{ type: "error", code: "no-terminal", message: "no terminal" }])).error).toBe("no terminal");
});

test("readOrchFeed: runs modfeed with --terminal/--home, returns newest limit rows + status; degrades without throwing", async () => {
  const box = fakeExec(), env = { HOME: "/dev/null", FLOCKBOOK_MODFEED: MODFEED };
  const r = await readOrchFeed({ terminal: "t11", limit: 3, env, exec: box.exec });
  expect(box.calls.find((c) => c[0] === MODFEED)).toEqual([MODFEED, "feed", "--terminal", "t11", "--home", "/dev/null/.config/herdr-app"]);
  expect(r).toMatchObject({ ok: true, terminal: "t11", status: "working", total: 8 });
  expect(r.rows.map((x) => x.id)).toEqual(["u2", "a3", "f-a3"]);
  expect(modfeedBin({ HOME: "/h" })).toBe("/h/.config/herdr-app/flockbook/bin/flockbook-modfeed");
  expect(herdrHome({ HOME: "/h", HERDR_HOME: "/x" })).toBe("/x");
  expect(await readOrchFeed({ terminal: "t99", env, exec: box.exec })).toMatchObject({ ok: false, error: "no terminal t99 in herdr-core", rows: [] });
  expect(await readOrchFeed({ terminal: "t10", env, exec: fakeExec({ modfeedThrows: true }).exec })).toMatchObject({ ok: false, rows: [] });
  const hung = await readOrchFeed({ terminal: "t10", env, timeoutMs: 30, exec: async (c) => (c[0] === "hc" ? { code: 0, stdout: "{}", stderr: "" } : new Promise(() => {})) });
  expect(hung).toMatchObject({ ok: false, rows: [] });
  expect(hung.error).toContain("timed out");
  const bad = await readOrchFeed({ terminal: "t1; rm -rf /", env, exec: box.exec });
  expect(bad).toMatchObject({ ok: false, rows: [] });
});

test("readOrchFeed: passes modfeed a persistent --cache file per terminal under HOME", async () => {
  const home = mkdtempSync(join(tmpdir(), "orch-home-")), box = fakeExec(), env = { HOME: home, FLOCKBOOK_MODFEED: MODFEED };
  for (const terminal of ["t10", "t11", "t10"]) await readOrchFeed({ terminal, env, exec: box.exec });
  const caches = box.calls.filter((c) => c[0] === MODFEED).map((c) => c[c.indexOf("--cache") + 1]);
  const dir = join(home, ".cache", "loomr", "modfeed");
  expect(caches).toEqual([join(dir, "t10.json"), join(dir, "t11.json"), join(dir, "t10.json")]);
  expect(statSync(dir).isDirectory()).toBe(true);
});

test("serve: /api/orch/feed is stat-gated — kept past the TTL while the log and hc stand, read again on a log write, an hc turn or status change, and past the max age", async () => {
  const file = await feedFile(), log = join(mkdtempSync(join(tmpdir(), "orch-log-")), "session.jsonl");
  const age = () => { const past = new Date(Date.now() - 60_000); utimesSync(log, past, past); };
  writeFileSync(log, "1\n");
  age();
  const terms = TERMS.map((t) => ({ ...t })), t10 = terms[0];
  const box = fakeExec({ terms, modfeed: jsonl([{ type: "log", agent: "claude", path: log }, ...ROWS.filter((r) => r.type === "row")]) });
  const h = handler({ env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec: box.exec, chat: quietChat });
  const get = () => h(new Request("http://127.0.0.1:4200/api/orch/feed?terminal=t10&limit=4", { headers: { host: "127.0.0.1:4200" } }));
  const runs = () => box.calls.filter((c) => c[0] === MODFEED && c[1] === "feed").length;
  let now = Date.now();
  const later = (ms) => setSystemTime(new Date((now += ms)));
  const step = async (ms, want) => { later(ms); expect((await get()).status).toBe(200); expect(runs()).toBe(want); };
  try {
    await step(0, 1);
    await step(ORCH_FEED_TTL_MS + 100, 1);
    await step(ORCH_FEED_TTL_MS + 100, 1);
    appendFileSync(log, "2\n");
    age();
    await step(0, 2);
    utimesSync(log, new Date(0), new Date(0));
    await step(0, 3);
    t10.turn++;
    await step(ORCH_FEED_TTL_MS + 100, 4);
    t10.status = "working";
    await step(ORCH_FEED_TTL_MS + 100, 5);
    await step(ORCH_FEED_TTL_MS + 100, 5);
    await step(ORCH_FEED_MAX_AGE_MS, 6);
    appendFileSync(log, "3\n");
    utimesSync(log, new Date(now + 60_000), new Date(now + 60_000));
    await step(0, 7);
    await step(0, 7);
    await step(ORCH_FEED_TTL_MS + 100, 8);
  } finally { setSystemTime(); }
});

test("sendToOrch: rejects bad ids and empty text, requires a live hc terminal, then hc send <t> <text>", async () => {
  const box = fakeExec();
  for (const terminal of ["t1; rm -rf ~", "$(id)", "a b", "", "../t1", null, "x".repeat(65)]) {
    expect(await sendToOrch({ terminal, text: "hi", exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  }
  expect(await sendToOrch({ terminal: "t10", text: "   ", exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  expect(await sendToOrch({ terminal: "t15", text: "hi", exec: box.exec })).toMatchObject({ ok: false, code: 404 });
  expect(await sendToOrch({ terminal: "t77", text: "hi", exec: box.exec })).toMatchObject({ ok: false, code: 404 });
  expect(box.sends).toEqual([]);
  expect(await sendToOrch({ terminal: "t10", text: " 你好 $(whoami) ", exec: box.exec })).toEqual({ ok: true, terminal: "t10" });
  expect(box.sends).toEqual([["t10", "你好 $(whoami)"]]);
  expect(await sendToOrch({ terminal: "t10", text: "x", exec: fakeExec({ sendFails: true }).exec })).toMatchObject({ ok: false, code: 502, error: "hc: send failed" });
});

const HC_BLOCKED = { code: 9, stdout: JSON.stringify({ error: { kind: "blocked", message: "t10 is blocked (question): answer it first or pass --force" } }), stderr: "" };
const HC_SENT = (started, status) => ({ code: 0, stdout: JSON.stringify({ started, status, turn: 4 }), stderr: "" });

test("runtime send reads hc's JSON: error.kind and started: false become a kind and a sentence, never raw JSON", async () => {
  expect(sendOutcome("t10", HC_BLOCKED, { codes: { 9: "blocked" } })).toEqual({ ok: false, kind: "blocked", note: SEND_NOTE.blocked("t10") });
  expect(sendOutcome("t10", { code: 9, stdout: "", stderr: "" }, { codes: { 9: "blocked" } })).toMatchObject({ ok: false, kind: "blocked" });
  const box = { code: 4, stdout: JSON.stringify({ error: { kind: "box_not_empty", message: "x" } }), stderr: "" };
  expect(sendOutcome("t10", box)).toEqual({ ok: false, kind: "box_not_empty", note: SEND_NOTE.box_not_empty("t10") });
  expect(sendOutcome("t10", { code: 3, stdout: JSON.stringify({ error: { kind: "not_found", message: 'no terminal "t10"' } }), stderr: "" })).toMatchObject({ kind: "not_found", note: SEND_NOTE.not_found("t10") });
  expect(sendOutcome("t10", { code: 5, stdout: JSON.stringify({ error: { kind: "odd", message: "something odd" } }), stderr: "" })).toEqual({ ok: false, kind: "odd", note: "something odd" });
  for (const status of ["idle", "done"]) expect(sendOutcome("t10", HC_SENT(false, status))).toEqual({ ok: false, kind: "not_started", note: SEND_NOTE.not_started("t10") });
  for (const [started, status] of [[false, "working"], [true, "working"], [null, null]]) expect(sendOutcome("t10", HC_SENT(started, status))).toEqual({ ok: true, note: null });
  expect(sendOutcome("t10", { code: 0, stdout: "", stderr: "" })).toEqual({ ok: true, note: null });
  for (const r of [HC_BLOCKED, HC_SENT(false, "idle")]) expect(JSON.stringify(sendOutcome("t10", r))).not.toContain("{\\\"");
  expect(await makeRuntime("hc", { env: {}, exec: async () => ({ code: 9, stdout: "", stderr: "blocked" }) }).send("t10", "hi")).toMatchObject({ ok: false, kind: "blocked" });
  expect(await makeRuntime("hc", { env: {}, exec: async () => HC_SENT(false, "idle") }).send("t10", "hi")).toMatchObject({ ok: false, kind: "not_started" });
  expect([sendCode("blocked"), sendCode("box_not_empty"), sendCode("not_started"), sendCode("not_found"), sendCode(undefined), sendCode("odd")]).toEqual([409, 409, 409, 404, 502, 502]);
});

test("sendToOrch: a blocked lead (hc exit 9) or an unstarted send comes back as its kind with a sentence, no JSON", async () => {
  const blocked = await sendToOrch({ terminal: "t10", text: "hi", exec: fakeExec({ send: HC_BLOCKED }).exec });
  expect(blocked).toEqual({ ok: false, code: 409, terminal: "t10", kind: "blocked", error: SEND_NOTE.blocked("t10") });
  expect(blocked.error).not.toContain("{");
  expect(await sendToOrch({ terminal: "t10", text: "hi", exec: fakeExec({ send: HC_SENT(false, "idle") }).exec })).toEqual({ ok: false, code: 409, terminal: "t10", kind: "not_started", error: SEND_NOTE.not_started("t10") });
  expect(await sendToOrch({ terminal: "t11", text: "hi", exec: fakeExec({ send: HC_SENT(false, "working") }).exec })).toEqual({ ok: true, terminal: "t11" });
});

const servers = [];
afterAll(() => { for (const s of servers) s.stop(true); });
const quietChat = { watch: () => {}, close: async () => {} };

test("serve: GET /api/orch/list, GET /api/orch/feed (TTL cache + ETag 304), POST /api/orch/send", async () => {
  const file = await feedFile(), box = fakeExec();
  const env = { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" };
  const server = serve({ port: 0, env, exec: box.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;

  const list = await (await fetch(base + "/api/orch/list")).json();
  expect(list.ok).toBe(true);
  expect(list.orchestrators.map((o) => [o.terminal, o.guarded])).toEqual([["t10", true], ["t11", false], ["t14", false], ["t16", false]]);
  expect((await (await fetch(base + "/api/orch/list?repo=beta")).json()).orchestrators.map((o) => o.terminal)).toEqual(["t14"]);

  const modfeedRuns = () => box.calls.filter((c) => c[0] === MODFEED && c[3] === "t10").length;
  const r1 = await fetch(base + "/api/orch/feed?terminal=t10&limit=4");
  expect(r1.status).toBe(200);
  const etag = r1.headers.get("etag");
  const f = await r1.json();
  expect(f).toMatchObject({ ok: true, terminal: "t10", status: "idle", total: 8 });
  expect(f.rows.map((r) => r.k)).toEqual(["quiet", "user", "assistant", "footer"]);
  const [r2, r3] = await Promise.all([fetch(base + "/api/orch/feed?terminal=t10&limit=4", { headers: { "if-none-match": etag } }), fetch(base + "/api/orch/feed?terminal=t10&limit=4")]);
  expect(r2.status).toBe(304);
  expect((await r3.json()).total).toBe(8);
  expect(modfeedRuns()).toBe(1);

  expect((await fetch(base + "/api/orch/feed?terminal=bad%20id")).status).toBe(400);
  const miss = await fetch(base + "/api/orch/feed?terminal=t99");
  expect(miss.status).toBe(200);
  expect(await miss.json()).toMatchObject({ ok: false, rows: [] });

  const send = (body, headers = { "content-type": "application/json" }) => fetch(base + "/api/orch/send", { method: "POST", headers, body: JSON.stringify(body) });
  expect((await send({ terminal: "t10", text: "hi" }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(base + "/api/orch/send")).status).toBe(405);
  expect((await send({ terminal: "t10;id", text: "hi" })).status).toBe(400);
  expect((await send({ terminal: "t77", text: "hi" })).status).toBe(404);
  expect(box.sends).toEqual([]);
  const ok = await send({ terminal: "t10", text: "手机上发的" });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ ok: true, terminal: "t10", synced: [] });
  expect(box.sends).toEqual([["t10", "手机上发的"]]);
  await fetch(base + "/api/orch/feed?terminal=t10&limit=4");
  expect(modfeedRuns()).toBe(2);
});

test("listLiveOrchestrators: custom_name is the marker's name, else the one a person gave the terminal in Herdr, and is absent otherwise", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "orch-bridge-")), "loomr.db"), term = (address, name, agent = "claude-code") => ({ address, name, agent, cwd: "/w/alpha", state: "live" });
  const { exec } = fakeExec({ terms: [term("t1", "Atlas"), term("t2", "t2"), term("hc:t3", "hc:t3"), term("t4", "Claude"), term("t5", "antigravity", "antigravity"), term("t6", "Desk"), term("t7", "42"), term("t8")] });
  setRole(file, "S", true, { terminal: "hc:t6", name: "Nova" });
  const list = await listLiveOrchestrators({ file, exec, env: {} });
  expect(Object.fromEntries(list.filter((o) => "custom_name" in o).map((o) => [o.terminal, o.custom_name]))).toEqual({ t1: "Atlas", t6: "Nova" });
  expect(list.find((o) => o.terminal === "t6").name).toBe("Desk");
});

test("serve: POST /api/orch/rename names, renames and clears a Lead on its marker; an unguarded one gets a name without a guard", async () => {
  const file = await feedFile(), box = fakeExec();
  const server = serve({ port: 0, env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec: box.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port, marker = (key) => JSON.parse(readFileSync(markerOf(file, key), "utf8"));
  const post = (body, headers = {}) => fetch(base + "/api/orch/rename", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const rename = async (terminal, name) => { const r = await post({ terminal, name }); return [r.status, await r.json()]; };
  const names = async () => Object.fromEntries((await (await fetch(base + "/api/orch/list")).json()).orchestrators.filter((o) => o.custom_name).map((o) => [o.terminal, o.custom_name]));

  expect(await rename("t10", "  Atlas \n  desk ")).toEqual([200, { ok: true, terminal: "t10", name: "Atlas desk" }]);
  expect(marker("S-guard")).toEqual({ terminal: "t10", agent: "claude", repo: "alpha", name: "Atlas desk" });
  expect(existsSync(markerOf(file, "t10"))).toBe(false);
  expect(await rename("t11", "北极星")).toEqual([200, { ok: true, terminal: "t11", name: "北极星" }]);
  expect(await names()).toEqual({ t10: "Atlas desk", t11: "北极星" });
  expect([isOrchestrator(file, "t11"), [...guardedTerminals(file)]]).toEqual([false, ["t10"]]);

  expect(await rename("t10", " ")).toEqual([200, { ok: true, terminal: "t10", name: null }]);
  expect(await rename("t11", "")).toEqual([200, { ok: true, terminal: "t11", name: null }]);
  expect(marker("S-guard")).toEqual({ terminal: "t10", agent: "claude", repo: "alpha" });
  expect(existsSync(markerOf(file, "t11"))).toBe(false);
  expect(await names()).toEqual({});

  expect((await rename("t10", "星".repeat(32)))[0]).toBe(200);
  for (const [terminal, name] of [["t10", "x".repeat(33)], ["t10", 7], ["t10", undefined], ["t10;id", "x"], ["../t10", "x"], [undefined, "x"]]) expect([terminal, name, (await rename(terminal, name))[0]]).toEqual([terminal, name, 400]);
  for (const dead of ["t77", "t13", "t12"]) expect((await rename(dead, "x"))[0]).toBe(404);
  expect((await post({ terminal: "t10", name: "x" }, { origin: "https://evil.example" })).status).toBe(403);
  expect((await post({ terminal: "t10", name: "x" }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(base + "/api/orch/rename")).status).toBe(405);
  expect(await names()).toEqual({ t10: "星".repeat(32) });
});

test("serve: modfeed is single-flight per process — overlapping polls (any limit) and polls after a timeout join the running modfeed", async () => {
  const file = await feedFile(), base = fakeExec();
  let spawns = 0, finish = null;
  const exec = (cmd) => {
    if (cmd[0] !== MODFEED || cmd[1] === "version") return base.exec(cmd);
    spawns++;
    return new Promise((res) => { finish = () => res({ code: 0, stdout: jsonl(ROWS), stderr: "" }); });
  };
  const h = handler({ env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec, chat: quietChat, modfeedTimeoutMs: 300 });
  const get = async (limit) => (await h(new Request("http://127.0.0.1:4200/api/orch/feed?terminal=t10&limit=" + limit, { headers: { host: "127.0.0.1:4200" } }))).json();
  const first = await Promise.all([get(4), get(4), get(80), get(4)]);
  expect(spawns).toBe(1);
  for (const r of first) expect(r).toMatchObject({ ok: false, rows: [], error: "flockbook-modfeed timed out after 300ms" });
  await Bun.sleep(ORCH_FEED_TTL_MS + 50);
  const late = get(4);
  await Bun.sleep(20);
  finish();
  expect(await late).toMatchObject({ ok: true, terminal: "t10", total: 8 });
  expect(spawns).toBe(1);
  await Bun.sleep(ORCH_FEED_TTL_MS + 50);
  const next = get(4);
  await Bun.sleep(20);
  finish();
  expect((await next).ok).toBe(true);
  expect(spawns).toBe(2);
});

const QCARD = { type: "card", kind: "question", request: "toolu_q", unread: 0, question: { toolUseId: "toolu_q", agent: "claude", state: "pending", delivery: "picker", questions: [
  { id: "a", header: "Color", text: "Pick a color?", multi: false, options: [{ label: "Red", recommended: true }, { label: "Blue" }] }] } };
const ACARD = { type: "card", kind: "approval", request: "toolu_1", title: "Bash command", command: "rm -rf build", tool: "Bash" };
function cardExec(opts = {}) {
  const box = fakeExec(opts), feed = box.exec;
  Object.assign(box, { card: QCARD, done: { type: "done", result: "sent" }, acts: [], cards: [] });
  box.exec = async (cmd) => {
    if (cmd[0] !== MODFEED || !["card", "answer", "approve"].includes(cmd[1])) return feed(cmd);
    box.calls.push(cmd);
    const head = { type: "header", cmd: cmd[1], protocol: 1 }, end = { type: "end", ok: true };
    if (box.helperError) return { code: 1, stdout: jsonl([head, { type: "error", code: "no-terminal", message: box.helperError }, { type: "end", ok: false }]), stderr: "" };
    if (box.silent) return { code: 2, stdout: "", stderr: "boom\nmore" };
    if (cmd[1] === "card") { box.cards.push(cmd); return { code: 0, stdout: jsonl([head, box.card ?? { type: "card" }, end]), stderr: "" }; }
    box.acts.push(cmd);
    return { code: 0, stdout: jsonl([head, box.done, end]), stderr: "" };
  };
  return box;
}

test("cleanAnswers: one { picks, other? } per question, picks sorted and unique; drafts may hold an empty one", () => {
  expect(cleanAnswers([{ picks: [2, 0, 2] }, { picks: [], other: "  XL " }])).toEqual([{ picks: [0, 2] }, { picks: [], other: "XL" }]);
  expect(cleanAnswers([{ picks: [] }, { picks: [1] }], { draft: true })).toEqual([{ picks: [] }, { picks: [1] }]);
  for (const bad of [null, [], {}, "x", [{ picks: [] }], [{ picks: [-1] }], [{ picks: [1.5] }], [{ picks: "0" }], [{ picks: [0], other: 7 }], [null], [[0]], [{ picks: [0], other: "x".repeat(4001) }], Array(17).fill({ picks: [0] })]) {
    expect(() => cleanAnswers(bad)).toThrow();
  }
});

test("parseHelper: header and end make an answer; an error line or a run without them is an error", () => {
  const ok = parseHelper({ code: 0, stdout: jsonl([{ type: "header" }, ACARD, { type: "end", ok: true }]) });
  expect([ok.error, ok.lines]).toEqual([null, [ACARD]]);
  expect(parseHelper({ code: 1, stdout: jsonl([{ type: "header" }, { type: "error", message: "nope" }, { type: "end" }]) }).error).toBe("nope");
  expect(parseHelper({ code: 2, stdout: "", stderr: "boom\nmore" }).error).toBe("flockbook-modfeed did not answer: boom");
  expect(parseHelper(null).error).toBe("flockbook-modfeed did not answer: exit ?");
});

test("readOrchCard / answerOrch / approveOrch: the helper's card, answer and approve for a live terminal; bad input 400, not live 404, helper failure 502", async () => {
  const box = cardExec(), env = { HOME: "/h", FLOCKBOOK_MODFEED: MODFEED }, home = "/h/.config/herdr-app";
  expect(await readOrchCard({ terminal: "t10", env, exec: box.exec })).toEqual({ ok: true, terminal: "t10", card: (({ type, ...c }) => c)(QCARD) });
  expect(box.cards.at(-1)).toEqual([MODFEED, "card", "--terminal", "t10", "--home", home]);
  await readOrchCard({ terminal: "t10", all: true, answers: [{ picks: [1] }], question: QCARD.question, env, exec: box.exec });
  expect(box.cards.at(-1)).toEqual([MODFEED, "card", "--terminal", "t10", "--all", "--answers", '[{"picks":[1]}]', "--question", JSON.stringify(QCARD.question), "--home", home]);
  box.card = null;
  expect(await readOrchCard({ terminal: "t10", env, exec: box.exec })).toEqual({ ok: true, terminal: "t10", card: null });

  expect(await answerOrch({ terminal: "t10", request: "toolu_q", answers: [{ picks: [0], other: " red-ish " }], env, exec: box.exec })).toEqual({ ok: true, terminal: "t10", sent: true, result: "sent", message: null });
  expect(box.acts.at(-1)).toEqual([MODFEED, "answer", "--terminal", "t10", "--request", "toolu_q", "--answers", '[{"picks":[0],"other":"red-ish"}]', "--home", home]);
  box.done = { type: "done", result: "changed", message: "Another agent is in this pane now. Nothing was sent." };
  expect(await approveOrch({ terminal: "t10", request: "toolu_1", allow: false, env, exec: box.exec })).toEqual({ ok: true, terminal: "t10", sent: false, result: "changed", message: "Another agent is in this pane now. Nothing was sent." });
  expect(box.acts.at(-1)).toEqual([MODFEED, "approve", "--terminal", "t10", "--request", "toolu_1", "--deny", "--home", home]);
  box.done = { type: "done", result: "blocked" };
  expect(await approveOrch({ terminal: "t10", request: "toolu_1", allow: true, env, exec: box.exec })).toMatchObject({ ok: true, sent: false, result: "blocked", message: null });
  expect(box.acts.at(-1)).toContain("--allow");

  const n = box.acts.length + box.cards.length;
  for (const r of [
    await readOrchCard({ terminal: "t1; id", env, exec: box.exec }), await readOrchCard({ terminal: "t10", all: "yes", env, exec: box.exec }),
    await readOrchCard({ terminal: "t10", answers: "x", env, exec: box.exec }), await readOrchCard({ terminal: "t10", question: [1], env, exec: box.exec }),
    await answerOrch({ terminal: "t10", request: "--all", answers: [{ picks: [0] }], env, exec: box.exec }), await answerOrch({ terminal: "t10", request: "toolu_q", answers: [{ picks: [] }], env, exec: box.exec }),
    await answerOrch({ terminal: "$(id)", request: "toolu_q", answers: [{ picks: [0] }], env, exec: box.exec }), await approveOrch({ terminal: "t10", request: "toolu_1", allow: "true", env, exec: box.exec }),
    await approveOrch({ terminal: "t10", request: "", allow: true, env, exec: box.exec }),
  ]) expect(r).toMatchObject({ ok: false, code: 400 });
  for (const r of [await readOrchCard({ terminal: "t77", env, exec: box.exec }), await answerOrch({ terminal: "t15", request: "toolu_q", answers: [{ picks: [0] }], env, exec: box.exec }), await approveOrch({ terminal: "t77", request: "toolu_1", allow: true, env, exec: box.exec })]) {
    expect(r).toMatchObject({ ok: false, code: 404 });
  }
  expect(box.acts.length + box.cards.length).toBe(n);
  box.helperError = "no terminal t10 in herdr-core";
  expect(await readOrchCard({ terminal: "t10", env, exec: box.exec })).toMatchObject({ ok: false, code: 502, error: "no terminal t10 in herdr-core" });
  box.helperError = null; box.silent = true;
  expect(await approveOrch({ terminal: "t10", request: "toolu_1", allow: true, env, exec: box.exec })).toMatchObject({ ok: false, code: 502, error: "flockbook-modfeed did not answer: boom" });
  box.silent = false; box.done = { type: "status" };
  expect(await approveOrch({ terminal: "t10", request: "toolu_1", allow: true, env, exec: box.exec })).toMatchObject({ ok: false, code: 502, error: "flockbook-modfeed did not say whether the keys went out" });
  const hung = await readOrchCard({ terminal: "t10", env, timeoutMs: 30, exec: async (c) => (c[0] === "hc" ? box.exec(c) : new Promise(() => {})) });
  expect(hung).toMatchObject({ ok: false, code: 502 });
  expect(hung.error).toContain("timed out");
});

test("serve: GET/POST /api/orch/card, POST /api/orch/answer and /api/orch/approve — the /api/orch/send guards, and a write drops the cached feed", async () => {
  const file = await feedFile(), box = cardExec();
  const server = serve({ port: 0, env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec: box.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const feedRuns = () => box.calls.filter((c) => c[0] === MODFEED && c[1] === "feed" && c[3] === "t10").length;
  const readFeed = () => fetch(base + "/api/orch/feed?terminal=t10&limit=4").then((r) => r.json());

  const g = await fetch(base + "/api/orch/card?terminal=t10");
  expect([g.status, g.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(await g.json()).toEqual({ ok: true, terminal: "t10", card: (({ type, ...c }) => c)(QCARD) });
  expect(box.cards.at(-1)).not.toContain("--all");

  await readFeed();
  expect(feedRuns()).toBe(1);
  expect((await post("/api/orch/card", { terminal: "t10", answers: [{ picks: [] }], question: QCARD.question })).status).toBe(200);
  await readFeed();
  expect(feedRuns()).toBe(1);
  expect(await (await post("/api/orch/card", { terminal: "t10", all: true })).json()).toMatchObject({ ok: true, card: { request: "toolu_q" } });
  expect(box.cards.at(-1)).toContain("--all");
  await readFeed();
  expect(feedRuns()).toBe(2);

  const a = await post("/api/orch/answer", { terminal: "t10", request: "toolu_q", answers: [{ picks: [1] }] });
  expect([a.status, await a.json()]).toEqual([200, { ok: true, terminal: "t10", sent: true, result: "sent", message: null }]);
  await readFeed();
  expect(feedRuns()).toBe(3);
  box.done = { type: "done", result: "changed", message: "It changed on screen." };
  const p = await post("/api/orch/approve", { terminal: "t10", request: "toolu_1", allow: true });
  expect([p.status, await p.json()]).toEqual([200, { ok: true, terminal: "t10", sent: false, result: "changed", message: "It changed on screen." }]);
  expect(box.acts.map((c) => c.slice(1, 7))).toEqual([["answer", "--terminal", "t10", "--request", "toolu_q", "--answers"], ["approve", "--terminal", "t10", "--request", "toolu_1", "--allow"]]);
  await readFeed();
  expect(feedRuns()).toBe(4);

  const acts = box.acts.length;
  for (const [path, body] of [["/api/orch/answer", { terminal: "t10", request: "toolu_q", answers: [] }], ["/api/orch/answer", { terminal: "t10;id", request: "toolu_q", answers: [{ picks: [0] }] }],
    ["/api/orch/answer", { terminal: "t10", answers: [{ picks: [0] }] }], ["/api/orch/approve", { terminal: "t10", request: "toolu_1" }], ["/api/orch/approve", { terminal: "t10", request: "-x", allow: true }],
    ["/api/orch/card", { terminal: "t10", all: 1 }], ["/api/orch/card", "[1]"], ["/api/orch/answer", "null"]]) {
    expect([path, body, (await post(path, body)).status]).toEqual([path, body, 400]);
  }
  expect((await fetch(base + "/api/orch/card?terminal=bad%20id")).status).toBe(400);
  expect((await fetch(base + "/api/orch/card")).status).toBe(400);
  expect((await fetch(base + "/api/orch/card?terminal=t77")).status).toBe(404);
  expect((await post("/api/orch/approve", { terminal: "t77", request: "toolu_1", allow: true })).status).toBe(404);
  for (const path of ["/api/orch/answer", "/api/orch/approve", "/api/orch/card"]) {
    const body = { terminal: "t10", request: "toolu_1", allow: true, answers: [{ picks: [0] }], all: true };
    expect((await post(path, body, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(path, body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await fetch(base + path, { method: "PUT" })).status).toBe(405);
  }
  for (const path of ["/api/orch/answer", "/api/orch/approve"]) expect((await fetch(base + path)).status).toBe(405);
  expect(box.acts.length).toBe(acts);
  expect((await post("/api/orch/approve", { terminal: "t10", request: "toolu_1", allow: false }, { origin: base })).status).toBe(200);
  box.helperError = "no terminal t10 in herdr-core";
  const f = await post("/api/orch/answer", { terminal: "t10", request: "toolu_q", answers: [{ picks: [0] }] });
  expect([f.status, await f.json()]).toEqual([502, { ok: false, terminal: "t10", error: "no terminal t10 in herdr-core" }]);
});

test("interruptOrch: hc interrupt --json --timeout <s> <t> on a live terminal; 400 bad input, 404 not live, 502 when hc fails", async () => {
  const box = fakeExec();
  expect(await interruptOrch({ terminal: "t11", exec: box.exec })).toEqual({ ok: true, terminal: "t11", result: HC_STOPPED });
  expect(await interruptOrch({ terminal: "hc:t11", timeout: 99, exec: box.exec })).toMatchObject({ ok: true, terminal: "t11" });
  expect(await interruptOrch({ terminal: "t11", timeout: 0, exec: box.exec })).toMatchObject({ ok: true });
  expect(await interruptOrch({ terminal: "t11", timeout: 4.4, exec: box.exec })).toMatchObject({ ok: true });
  expect(box.interrupts).toEqual([["--json", "--timeout", "10", "t11"], ["--json", "--timeout", "30", "t11"], ["--json", "--timeout", "1", "t11"], ["--json", "--timeout", "4", "t11"]]);

  const off = fakeExec();
  expect(await interruptOrch({ terminal: "t15", exec: off.exec })).toEqual({ ok: false, code: 404, terminal: "t15", error: "terminal not live in hc: t15" });
  expect(await interruptOrch({ terminal: "t77", exec: off.exec })).toMatchObject({ ok: false, code: 404 });
  expect(await interruptOrch({ terminal: "t1;rm", exec: off.exec })).toMatchObject({ ok: false, code: 400 });
  expect(await interruptOrch({ terminal: "t11", timeout: "5", exec: off.exec })).toMatchObject({ ok: false, code: 400, error: "timeout must be a number of seconds" });
  expect(off.interrupts).toEqual([]);

  const json = fakeExec({ interrupt: { code: 3, stdout: JSON.stringify({ error: { kind: "no_effect", message: "t11 did not stop within 10s" } }), stderr: "" } });
  expect(await interruptOrch({ terminal: "t11", exec: json.exec })).toEqual({ ok: false, code: 502, terminal: "t11", error: "t11 did not stop within 10s" });
  const plain = fakeExec({ interrupt: { code: 1, stdout: "", stderr: "herdr-core is not running\nmore" } });
  expect(await interruptOrch({ terminal: "t11", exec: plain.exec })).toEqual({ ok: false, code: 502, terminal: "t11", error: "herdr-core is not running" });
  const mute = fakeExec({ interrupt: { code: 2, stdout: "", stderr: "" } });
  expect(await interruptOrch({ terminal: "t11", exec: mute.exec })).toEqual({ ok: false, code: 502, terminal: "t11", error: "hc interrupt exited 2" });
  const thrown = async (cmd) => { if (cmd[1] === "interrupt") throw new Error("spawn hc ENOENT"); return fakeExec().exec(cmd); };
  expect(await interruptOrch({ terminal: "t11", exec: thrown })).toEqual({ ok: false, code: 502, terminal: "t11", error: "spawn hc ENOENT" });
});

test("serve: POST /api/orch/interrupt stops a live Lead and drops its cached feed; POST /api/orch/send interrupt: true stops first, and a failed stop sends nothing", async () => {
  const file = await feedFile(), box = fakeExec();
  const server = serve({ port: 0, env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec: box.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const modfeedRuns = () => box.calls.filter((c) => c[0] === MODFEED && c[3] === "t11").length;

  expect((await fetch(base + "/api/orch/interrupt")).status).toBe(405);
  expect((await post("/api/orch/interrupt", { terminal: "t11" }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post("/api/orch/interrupt", { terminal: "t11" }, { origin: "https://evil.example" })).status).toBe(403);
  expect((await post("/api/orch/interrupt", { terminal: "t11;id" })).status).toBe(400);
  const gone = await post("/api/orch/interrupt", { terminal: "t77" });
  expect(gone.status).toBe(404);
  expect(await gone.json()).toEqual({ ok: false, terminal: "t77", error: "terminal not live in hc: t77" });
  expect(box.interrupts).toEqual([]);

  await fetch(base + "/api/orch/feed?terminal=t11&limit=4");
  expect(modfeedRuns()).toBe(1);
  const ok = await post("/api/orch/interrupt", { terminal: "t11", timeout: 5 });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ ok: true, terminal: "t11", result: HC_STOPPED });
  expect(box.interrupts).toEqual([["--json", "--timeout", "5", "t11"]]);
  await fetch(base + "/api/orch/feed?terminal=t11&limit=4");
  expect(modfeedRuns()).toBe(2);

  box.calls.length = 0;
  const both = await post("/api/orch/send", { terminal: "t11", text: "stop, do this instead", interrupt: true });
  expect(both.status).toBe(200);
  expect(await both.json()).toEqual({ ok: true, terminal: "t11", synced: [] });
  const order = box.calls.filter((c) => c[0] === "hc" && (c[1] === "interrupt" || c[1] === "send")).map((c) => c[1]);
  expect(order).toEqual(["interrupt", "send"]);
  expect(box.sends).toEqual([["t11", "stop, do this instead"]]);
  expect((await post("/api/orch/send", { terminal: "t11", text: "plain", interrupt: "yes" })).status).toBe(200);
  expect((await post("/api/orch/send", { terminal: "t11", text: "  ", interrupt: true })).status).toBe(400);
  expect((await post("/api/orch/send", { terminal: "t77", text: "x", interrupt: true })).status).toBe(404);
  expect(box.interrupts.length).toBe(2);

  const failing = fakeExec({ interrupt: { code: 1, stdout: "", stderr: "t11 did not stop" } });
  const server2 = serve({ port: 0, env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec: failing.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server2);
  const base2 = "http://127.0.0.1:" + server2.port;
  const stop = await fetch(base2 + "/api/orch/interrupt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ terminal: "t11" }) });
  expect(stop.status).toBe(502);
  expect(await stop.json()).toEqual({ ok: false, terminal: "t11", error: "t11 did not stop" });
  const held = await fetch(base2 + "/api/orch/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ terminal: "t11", text: "never typed", interrupt: true }) });
  expect(held.status).toBe(502);
  expect(await held.json()).toEqual({ ok: false, terminal: "t11", error: "t11 did not stop" });
  expect(failing.interrupts.length).toBe(2);
  expect(failing.sends).toEqual([]);
});

test("isNote: a <loomr> notice with the Lead's Delta Digest as its first line is still a notice; a human text behind one is not", () => {
  const digest = "[since last turn: B1 shipped abc1234 \u00b7 B2 verified def5678]\n";
  expect(isNote({ k: "user", text: digest + "<loomr> T BLOCKED:needs_input (A or B?) · loomr show T" })).toBe(true);
  expect(isNote({ k: "user", text: digest + "<hc> t9 finished" })).toBe(true);
  expect(isNote({ k: "user", text: digest + "status?" })).toBe(false);
  expect(isNote({ k: "user", text: "[since last turn: B1 shipped abc1234] <loomr> not on its own line" })).toBe(false);
  expect(foldOrch([{ id: "n", k: "user", text: digest + "<loomr> T evidence ready (x) · loomr show T" }]).map((r) => [r.k, r.notes])).toEqual([["quiet", 1]]);
});

test("isNote + foldOrch: matches attributed and case-insensitive <hc>/<loomr> tags, rejects lookalikes and plain text", () => {
  const digest = "[since last turn: B1 shipped abc1234]\n";
  const nested = '<hc from="t3b2"><hc from="t3b2 roubao-lead">done</hc></hc>';
  for (const text of [
    '<hc from="t3b2">ping</hc>',
    nested,
    "<hc from=t2> x",
    '<HC from="t3b2">upper</HC>',
    '<LOOMR from="t3b2">upper</LOOMR>',
    digest + '<hc from="t3b2">ping</hc>',
    digest + nested,
    digest + "<hc from=t2> x",
  ]) {
    expect(isNote({ k: "user", text })).toBe(true);
  }
  for (const text of [
    "<hcx> nope",
    "<loomrx> nope",
    "plain human text",
    'check <hc from="t3b2"> later',
    '[since last turn: B1 shipped abc1234] <hc from="t3b2"> inline',
  ]) {
    expect(isNote({ k: "user", text })).toBe(false);
  }
  expect(foldOrch([{ id: "a", k: "user", text: '<hc from="t3b2">ping</hc>' }])).toMatchObject([
    { id: "quiet-a", k: "quiet", count: 1, notes: 1, tools: 0, label: "Handled quietly: 1 worker note" },
  ]);
  expect(foldOrch([{ id: "b", k: "user", text: nested }])).toMatchObject([
    { id: "quiet-b", k: "quiet", count: 1, notes: 1, tools: 0, label: "Handled quietly: 1 worker note" },
  ]);
});

test("isDecisionNote + foldOrch: tags background turns with bg: true and omits bg on human, question, decision and mixed runs", () => {
  const digest = "[since last turn: B1 shipped abc1234]\n";
  for (const text of [
    "<loomr> T1 BLOCKED:needs_input (A or B?)",
    "<loomr> T1 blocked waiting on approval",
    "<loomr> OUTLINE: added node",
    "<loomr> CONFIG: updated worker model",
    digest + "<loomr> T1 BLOCKED:awaiting_approval",
    digest + "<loomr> OUTLINE: queued 2 items",
    digest + "<loomr> CONFIG: check",
    "<LOOMR> outline: lowercase",
  ]) {
    expect(isDecisionNote({ k: "user", text })).toBe(true);
  }
  for (const text of [
    "<loomr> X-1 evidence ready (bun test 9 pass)",
    "<loomr> X-1 human answered",
    '<hc from="t3b2">done</hc>',
    "<hc> t9 finished",
    digest + "<loomr> X-1 evidence ready (ok)",
    "<loomr> X-1 unblocked",
    "plain human text mentioning BLOCKED",
  ]) {
    expect(isDecisionNote({ k: "user", text })).toBe(false);
  }

  const folded = foldOrch([
    { id: "t0", k: "tools", calls: [{ name: "Read" }] },
    { id: "u1", k: "user", text: "status?" },
    { id: "t1", k: "tools", calls: [{ name: "Grep" }] },
    { id: "a1", k: "assistant", text: "all good" },
    { id: "f1", k: "footer", text: "10:00" },
    { id: "n1", k: "user", text: "<loomr> X-1 evidence ready (ok)" },
    { id: "n2", k: "user", text: "<loomr> X-2 human answered" },
    { id: "n3", k: "user", text: '<hc from="t9">ping</hc>' },
    { id: "a2", k: "assistant", text: "noted" },
    { id: "f2", k: "footer", text: "10:01" },
    { id: "t2", k: "tools", calls: [{ name: "Bash" }] },
    { id: "a3", k: "assistant", text: "follow-up" },
    { id: "f3", k: "footer", text: "10:02" },
    { id: "q1", k: "question", question: { state: "pending", questions: [{ text: "Which?" }] } },
    { id: "t3", k: "tools", calls: [{ name: "Read" }] },
    { id: "a4", k: "assistant", text: "after question" },
    { id: "f4", k: "footer", text: "10:03" },
    { id: "n4", k: "user", text: "<loomr> X-3 evidence ready" },
    { id: "a5", k: "assistant", text: "bg before blocked" },
    { id: "n5", k: "user", text: "<loomr> X-4 BLOCKED:needs_input" },
    { id: "a6", k: "assistant", text: "need decision" },
    { id: "f6", k: "footer", text: "10:04" },
    { id: "n6", k: "user", text: "<loomr> X-5 evidence ready" },
    { id: "n7", k: "user", text: digest + "<loomr> X-6 BLOCKED:awaiting_approval" },
    { id: "a7", k: "assistant", text: "mixed run" },
    { id: "n8", k: "user", text: "<loomr> OUTLINE: promote item" },
    { id: "a8", k: "assistant", text: "outline note" },
    { id: "n9", k: "user", text: "<loomr> CONFIG: model changed" },
    { id: "a9", k: "assistant", text: "config note" },
    { id: "n10", k: "user", text: '<hc from="t8">done</hc>' },
    { id: "u2", k: "user", text: "back to human" },
    { id: "a10", k: "assistant", text: "hi" },
  ]);
  expect(folded.map((r) => [r.id, r.bg === true, "bg" in r])).toEqual([
    ["quiet-t0", false, false],
    ["u1", false, false],
    ["quiet-t1", false, false],
    ["a1", false, false],
    ["f1", false, false],
    ["quiet-n1", true, true],
    ["a2", true, true],
    ["f2", true, true],
    ["quiet-t2", true, true],
    ["a3", true, true],
    ["f3", true, true],
    ["q1", false, false],
    ["quiet-t3", false, false],
    ["a4", false, false],
    ["f4", false, false],
    ["quiet-n4", true, true],
    ["a5", true, true],
    ["quiet-n5", false, false],
    ["a6", false, false],
    ["f6", false, false],
    ["quiet-n6", false, false],
    ["a7", false, false],
    ["quiet-n8", false, false],
    ["a8", false, false],
    ["quiet-n9", false, false],
    ["a9", false, false],
    ["quiet-n10", true, true],
    ["u2", false, false],
    ["a10", false, false],
  ]);

  const rawRows = foldOrch([
    { id: "n1", k: "user", text: "<loomr> X-1 evidence ready" },
    { id: "p1", k: "perm", text: "Bash", perm: { state: "pending", toolUseId: "p1" } },
    { id: "a1", k: "assistant", text: "waiting on approval" },
  ]);
  expect(rawRows.map((r) => [r.id, r.bg === true, "bg" in r])).toEqual([
    ["quiet-n1", true, true],
    ["p1", false, false],
    ["a1", true, true],
  ]);
});

test("sendKeysOrch: whitelisted keys reach hc keys on a live terminal; 400 bad input, 404 not live, 502 hc error", async () => {
  expect([...ALLOWED_KEYS]).toEqual(["up", "down", "left", "right", "enter", "esc", "tab", "space", "backspace", "ctrl+c", "ctrl+d", "1", "2", "3", "4", "5", "y", "n"]);
  const box = fakeExec(), sent = () => box.calls.filter((c) => c[1] === "keys");
  expect(await sendKeysOrch({ terminal: "hc:t11", keys: ["down", "enter"], exec: box.exec })).toEqual({ ok: true, terminal: "t11", keys: ["down", "enter"] });
  expect(sent()).toEqual([["hc", "keys", "--json", "t11", "down", "enter"]]);
  for (const keys of [undefined, "enter", [], ["f5"], ["enter", "--help"], [1], Array(9).fill("up")]) expect(await sendKeysOrch({ terminal: "t11", keys, exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  expect(await sendKeysOrch({ terminal: "t11;id", keys: ["enter"], exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  for (const terminal of ["t15", "t77"]) expect(await sendKeysOrch({ terminal, keys: ["enter"], exec: box.exec })).toMatchObject({ ok: false, code: 404 });
  expect(sent().length).toBe(1);
  const failing = fakeExec({ keys: { code: 1, stdout: "", stderr: "hc: no such pane\nmore" } });
  expect(await sendKeysOrch({ terminal: "t11", keys: Array(8).fill("up"), exec: failing.exec })).toEqual({ ok: false, code: 502, terminal: "t11", error: "hc: no such pane" });
});

test("serve: POST /api/orch/keys sends the keys and drops the cached feed, behind the POST guards", async () => {
  const file = await feedFile(), box = fakeExec();
  const server = serve({ port: 0, env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec: box.exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const post = (body, headers = {}) => fetch(base + "/api/orch/keys", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const body = { terminal: "t11", keys: ["enter"] }, modfeedRuns = () => box.calls.filter((c) => c[0] === MODFEED && c[3] === "t11").length;

  expect((await fetch(base + "/api/orch/keys")).status).toBe(405);
  expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post(body, { origin: "https://evil.example" })).status).toBe(403);
  expect((await post({ terminal: "t11", keys: ["rm"] })).status).toBe(400);
  expect((await post({ terminal: "t77", keys: ["enter"] })).status).toBe(404);
  expect(box.calls.filter((c) => c[1] === "keys")).toEqual([]);

  await fetch(base + "/api/orch/feed?terminal=t11&limit=4");
  const ok = await post(body);
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ ok: true, ...body });
  await fetch(base + "/api/orch/feed?terminal=t11&limit=4");
  expect(modfeedRuns()).toBe(2);
});
