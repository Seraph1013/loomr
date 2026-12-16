import { test, expect, afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { isOrchestrator, guardedTerminals, markerOf, setRole } from "../cli/guard.js";
import { listLiveOrchestrators, readOrchFeed, sendToOrch, parseModfeed, foldOrch, modfeedBin, herdrHome } from "../cli/orch-bridge.js";
import { serve, handler, ORCH_FEED_TTL_MS } from "../cli/serve.js";
import { IS_WIN } from "../cli/platform.js";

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
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";

// hc + modfeed mock; every call recorded. modfeed knows only t10 and t11.
function fakeExec({ terms = TERMS, modfeed = jsonl(ROWS), sendFails = false, modfeedThrows = false } = {}) {
  const box = { calls: [], sends: [] };
  box.exec = async (cmd) => {
    box.calls.push(cmd);
    const isHc = /(^|[\\/])hc(?:\.exe)?$/i.test(cmd[0]);
    if (isHc && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: terms }), stderr: "" };
    if (isHc && cmd[1] === "send") { box.sends.push(cmd.slice(2)); return sendFails ? { code: 1, stdout: "", stderr: "hc: send failed" } : { code: 0, stdout: "", stderr: "" }; }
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
  const file = join(mkdtempSync(join(tmpdir(), "orch-bridge-")), "feed-v2.jsonl");
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t10", FEED_LIVE: "" };
  // t17 is a dispatched worker launched without a parent: not a lead
  await run(["post", "--repo", "beta", "--title", "W", "--thread", "W1"], { env, exec: fakeExec().exec });
  await run(["dispatch", "W1", "--worker", "w", "--terminal", "t17", "--accept", "go"], { env, exec: fakeExec().exec });
  setRole(file, "S-guard", true, { terminal: "t10", agent: "claude", repo: "alpha" });
  return file;
}

test("listLiveOrchestrators: guarded first, then working; drops child workers, shells, dead and dispatched terminals; repo filter", async () => {
  const file = await feedFile(), { exec } = fakeExec();
  const all = await listLiveOrchestrators({ file, exec, env: {} });
  expect(all.map((o) => o.terminal)).toEqual(["t10", "t11", "t14", "t16"]);
  expect(all[0]).toEqual({ terminal: "t10", repo: "alpha", cwd: "/w/alpha", agent: "claude-code", name: null, status: "idle", guarded: true, turn: 900 });
  expect(all.slice(1).every((o) => !o.guarded)).toBe(true);
  expect(all.find((o) => o.terminal === "t16").repo).toBe("gamma"); // no "where": repo from cwd
  expect((await listLiveOrchestrators({ file, exec, env: {}, repo: "alpha" })).map((o) => o.terminal)).toEqual(["t10", "t11"]);
  expect((await listLiveOrchestrators({ file, exec, env: {}, repo: "beta" })).map((o) => [o.terminal, o.agent])).toEqual([["t14", "pi"]]);
  // without guard markers the working one leads; hc missing → []
  const unguarded = join(mkdtempSync(join(tmpdir(), "orch-bridge-")), "feed-v2.jsonl");
  expect((await listLiveOrchestrators({ file: unguarded, exec, env: {}, repo: "alpha" })).map((o) => o.terminal)).toEqual(["t11", "t10"]);
  expect(await listLiveOrchestrators({ file: unguarded, env: {}, exec: async () => { throw new Error("no hc"); } })).toEqual([]);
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
  // a later splice rewinds rows; an error line surfaces
  expect(parseModfeed(jsonl([{ type: "row", id: "a", k: "user", text: "x" }, { type: "row", id: "b", k: "user", text: "y" }, { type: "splice", at: 1 }, { type: "row", id: "c", k: "assistant", text: "z" }])).rows.map((r) => r.id)).toEqual(["a", "c"]);
  expect(parseModfeed(jsonl([{ type: "error", code: "no-terminal", message: "no terminal" }])).error).toBe("no terminal");
});

test("readOrchFeed: runs modfeed with --terminal/--home, returns newest limit rows + status; degrades without throwing", async () => {
  const box = fakeExec(), env = { HOME: "/h", FLOCKBOOK_MODFEED: MODFEED };
  const r = await readOrchFeed({ terminal: "t11", limit: 3, env, exec: box.exec });
  const herdr = join("/h", ".config", "herdr-app");
  expect(box.calls.find((c) => c[0] === MODFEED)).toEqual([MODFEED, "feed", "--terminal", "t11", "--home", herdr]);
  expect(r).toMatchObject({ ok: true, terminal: "t11", status: "working", total: 8 });
  expect(r.rows.map((x) => x.id)).toEqual(["u2", "a3", "f-a3"]);
  expect(modfeedBin({ HOME: "/h" })).toBe(join(herdr, "flockbook", "bin", IS_WIN ? "flockbook-modfeed.exe" : "flockbook-modfeed"));
  expect(herdrHome({ HOME: "/h", HERDR_HOME: "/x" })).toBe("/x");
  // unknown terminal, missing binary, hung binary, bad id: ok:false, rows:[]
  expect(await readOrchFeed({ terminal: "t99", env, exec: box.exec })).toMatchObject({ ok: false, error: "no terminal t99 in herdr-core", rows: [] });
  expect(await readOrchFeed({ terminal: "t10", env, exec: fakeExec({ modfeedThrows: true }).exec })).toMatchObject({ ok: false, rows: [] });
  const hung = await readOrchFeed({ terminal: "t10", env, timeoutMs: 30, exec: async (c) => (/(^|[\\/])hc(?:\.exe)?$/i.test(c[0]) ? { code: 0, stdout: "{}", stderr: "" } : new Promise(() => {})) });
  expect(hung).toMatchObject({ ok: false, rows: [] });
  expect(hung.error).toContain("timed out");
  const bad = await readOrchFeed({ terminal: "t1; rm -rf /", env, exec: box.exec });
  expect(bad).toMatchObject({ ok: false, rows: [] });
});

test("sendToOrch: rejects bad ids and empty text, requires a live hc terminal, then hc send <t> <text>", async () => {
  const box = fakeExec();
  for (const terminal of ["t1; rm -rf ~", "$(id)", "a b", "", "../t1", null, "x".repeat(65)]) {
    expect(await sendToOrch({ terminal, text: "hi", exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  }
  expect(await sendToOrch({ terminal: "t10", text: "   ", exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  expect(await sendToOrch({ terminal: "t15", text: "hi", exec: box.exec })).toMatchObject({ ok: false, code: 404 }); // exited
  expect(await sendToOrch({ terminal: "t77", text: "hi", exec: box.exec })).toMatchObject({ ok: false, code: 404 });
  expect(box.sends).toEqual([]);
  expect(await sendToOrch({ terminal: "t10", text: " 你好 $(whoami) ", exec: box.exec })).toEqual({ ok: true, terminal: "t10" });
  expect(box.sends).toEqual([["t10", "你好 $(whoami)"]]);
  expect(await sendToOrch({ terminal: "t10", text: "x", exec: fakeExec({ sendFails: true }).exec })).toMatchObject({ ok: false, code: 502, error: "hc: send failed" });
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
  expect(modfeedRuns()).toBe(1); // within the TTL the second and third polls reuse the first run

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
  expect(await ok.json()).toEqual({ ok: true, terminal: "t10" });
  expect(box.sends).toEqual([["t10", "手机上发的"]]);
  // a send drops the cached feed: the next poll re-reads modfeed
  await fetch(base + "/api/orch/feed?terminal=t10&limit=4");
  expect(modfeedRuns()).toBe(2);
});

test("listLiveOrchestrators: custom_name is the marker's name, else the one a person gave the terminal in Herdr, and is absent otherwise", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "orch-bridge-")), "feed-v2.jsonl"), term = (address, name, agent = "claude-code") => ({ address, name, agent, cwd: "/w/alpha", state: "live" });
  const { exec } = fakeExec({ terms: [term("t1", "Atlas"), term("t2", "t2"), term("hc:t3", "hc:t3"), term("t4", "Claude"), term("t5", "antigravity", "antigravity"), term("t6", "Desk"), term("t7", "42"), term("t8")] });
  setRole(file, "S", true, { terminal: "hc:t6", name: "Nova" });
  const list = await listLiveOrchestrators({ file, exec, env: {} });
  expect(Object.fromEntries(list.filter((o) => "custom_name" in o).map((o) => [o.terminal, o.custom_name]))).toEqual({ t1: "Atlas", t6: "Nova" });
  expect(list.find((o) => o.terminal === "t6").name).toBe("Desk"); // Herdr's own name is reported as it was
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
  expect(existsSync(markerOf(file, "t10"))).toBe(false); // one store: the marker it already had
  expect(await rename("t11", "北极星")).toEqual([200, { ok: true, terminal: "t11", name: "北极星" }]);
  expect(await names()).toEqual({ t10: "Atlas desk", t11: "北极星" });
  expect([isOrchestrator(file, "t11"), [...guardedTerminals(file)]]).toEqual([false, ["t10"]]); // a name never arms the guard

  expect(await rename("t10", " ")).toEqual([200, { ok: true, terminal: "t10", name: null }]);
  expect(await rename("t11", "")).toEqual([200, { ok: true, terminal: "t11", name: null }]);
  expect(marker("S-guard")).toEqual({ terminal: "t10", agent: "claude", repo: "alpha" });
  expect(existsSync(markerOf(file, "t11"))).toBe(false);
  expect(await names()).toEqual({});

  expect((await rename("t10", "星".repeat(32)))[0]).toBe(200);
  for (const [terminal, name] of [["t10", "x".repeat(33)], ["t10", 7], ["t10", undefined], ["t10;id", "x"], ["../t10", "x"], [undefined, "x"]]) expect([terminal, name, (await rename(terminal, name))[0]]).toEqual([terminal, name, 400]);
  for (const dead of ["t77", "t13", "t12"]) expect((await rename(dead, "x"))[0]).toBe(404); // unknown, a shell, a child worker
  expect((await post({ terminal: "t10", name: "x" }, { origin: "https://evil.example" })).status).toBe(403);
  expect((await post({ terminal: "t10", name: "x" }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(base + "/api/orch/rename")).status).toBe(405);
  expect(await names()).toEqual({ t10: "星".repeat(32) }); // a refused rename changes nothing
});

test("serve: modfeed is single-flight per process — overlapping polls (any limit) and polls after a timeout join the running modfeed", async () => {
  const file = await feedFile(), base = fakeExec();
  let spawns = 0, finish = null;
  const exec = (cmd) => {
    if (cmd[0] !== MODFEED || cmd[1] === "version") return base.exec(cmd); // version: a helper without `picture`
    spawns++;
    return new Promise((res) => { finish = () => res({ code: 0, stdout: jsonl(ROWS), stderr: "" }); });
  };
  const h = handler({ env: { FEED_FILE: file, FLOCKBOOK_MODFEED: MODFEED, HOME: "/h" }, exec, chat: quietChat, modfeedTimeoutMs: 300 });
  const get = async (limit) => (await h(new Request("http://127.0.0.1:4200/api/orch/feed?terminal=t10&limit=" + limit, { headers: { host: "127.0.0.1:4200" } }))).json();
  const first = await Promise.all([get(4), get(4), get(80), get(4)]);
  expect(spawns).toBe(1);
  for (const r of first) expect(r).toMatchObject({ ok: false, rows: [], error: "flockbook-modfeed timed out after 300ms" });
  await Bun.sleep(ORCH_FEED_TTL_MS + 50); // the failed view's TTL is over; the modfeed process is still running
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
  expect(spawns).toBe(2); // once it exited, the next poll starts a fresh one
});
