import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { feed, older, newer, search, resources, send, newConversation, cachePath, sidecarPath } from "../../mods/loomr/sidecar.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { KEY_CONFIG } from "../../mods/loomr/config.js";
import { agyLogPath, findAgyLog, patchCache } from "../../core/agylog.js";

const ID = "94627d3e-d594-4a13-be70-158fa04ae090", LOG = agyLogPath("/home/test", ID);
const SUBS = ["1ab983c9-0000-4000-8000-000000000001", "ec19f707-0000-4000-8000-000000000002"], OLD = "0c37a574-0000-4000-8000-000000000003";
const G = "/home/test/.gemini/antigravity-cli";
const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const answer = (path, ...rows) => jl({ type: "header", protocol: 1 }, { type: "log", agent: "agy", path }, ...rows, { type: "end", ok: true });
const info = { address: "t1", pid: 42, created_ms: 9, cwd: "/w", foreground: { argv: ["agy", "--conversation=" + ID], pid: 42, cwd: "/w" } };
const feeds = () => log.exec.filter(([cmd]) => cmd === sidecarPath()).map(([, args]) => args);

function helper({ cache = '{"entries":{},"feeds":{}}', found = LOG, trusts = true, agent = "agy", argv = info.foreground.argv, lsof = [] } = {}) {
  fake.readText = (p) => (p === cachePath() ? cache : null);
  fake.writeText = (p, text, was) => { assert.equal(p, cachePath()); assert.equal(was, cache); cache = text; return null; };
  fake.exec = (cmd, args) => {
    if (cmd === "hc") return jl({ ...info, foreground: { ...info.foreground, argv } });
    if (cmd === "lsof") return { code: 0, stdout: ["p42", ...lsof.map((p) => "n" + p)].join("\n") + "\n", stderr: "" };
    if (cmd === "ls") { const there = [found].flat().filter((p) => args.includes(p)); return { code: 0, stdout: there.map((p) => p + "\n").join(""), stderr: "" }; }
    if (cmd !== sidecarPath()) return { code: 1, stdout: "", stderr: "" };
    const path = trusts ? JSON.parse(cache).entries.t1?.path : null;
    return path ? answer(path, { type: "row", id: "u1", k: "user", text: "hello" }) : agent === "agy" ? answer(null) : jl({ type: "header", protocol: 1 }, { type: "log", agent, path: null }, { type: "end", ok: true });
  };
}
beforeEach(() => reset());

test("feed on Windows: the helper's empty answer stands, with no hc or lsof lookup behind it and no path written to its cache", async () => {
  const was = fake.window.platform;
  fake.window.platform = "windows";
  try {
    helper();
    const a = await feed("t1", null);
    assert.equal(a.lines.find((l) => l.type === "log").path, null);
    assert.deepEqual(log.exec.map(([cmd]) => cmd), [sidecarPath()]);
    assert.equal(log.writes.length, 0);
  } finally { fake.window.platform = was; }
});

test("feed: path:null is resolved through the cache, with the same cursor and pictures, in one more call", async () => {
  helper();
  const a = await feed("t1", "3.x", true);
  assert.equal(a.lines.find((l) => l.type === "log").path, LOG);
  assert.deepEqual(a.lines.filter((l) => l.type === "row").map((r) => r.text), ["hello"]);
  assert.equal(feeds().length, 2);
  assert.deepEqual(feeds()[0], feeds()[1]);
  assert.ok(feeds()[1].includes("3.x") && feeds()[1].includes("--pictures"));
  assert.equal(log.writes.length, 1);
  assert.deepEqual(log.exec.find(([cmd]) => cmd === "hc")[1], ["get", "t1", "--json"]);
  await feed("t1", "3.x", true);
  assert.equal(feeds().length, 3);
  assert.equal(log.writes.length, 1);
});

test("feed: an idle AGY (three brain folders, no open database, no --conversation) is found by its presence lock", async () => {
  const lsof = [SUBS[0], ID, SUBS[1]].map((u) => `${G}/brain/${u}`).concat(`${G}/presence/${ID}.lock`);
  helper({ argv: ["agy"], lsof, found: [...SUBS.map((u) => agyLogPath("/home/test", u)), LOG] });
  const a = await feed("t1", null);
  assert.equal(a.lines.find((l) => l.type === "log").path, LOG);
  assert.deepEqual(a.lines.filter((l) => l.type === "row").map((r) => r.text), ["hello"]);
  assert.equal(feeds().length, 2);
  assert.equal(log.writes.length, 1);
});

test("feed: the presence lock wins over the --conversation the agent was started with", async () => {
  helper({ argv: ["agy", "--conversation=" + OLD], lsof: [`${G}/presence/${ID}.lock`], found: [agyLogPath("/home/test", OLD), LOG] });
  const a = await feed("t1", null);
  assert.equal(a.lines.find((l) => l.type === "log").path, LOG);
});

test("feed: unresolvable or not honored, the first answer stands and nothing loops", async () => {
  for (const [opts, n] of [[{ found: "/none" }, 1], [{ trusts: false }, 2]]) {
    reset(); helper(opts);
    const a = await feed("t1", null);
    assert.equal(a.error, null);
    assert.equal(a.lines.find((l) => l.type === "log").path, null);
    assert.equal(feeds().length, n);
  }
  reset(); helper(); fake.writeText = () => { throw new Error("stale"); };
  assert.equal((await feed("t1", null)).error, null);
  assert.equal(feeds().length, 1);
});

test("feed: another agent, or a terminal on another machine, is never looked up", async () => {
  helper({ agent: "codex" });
  await feed("t1", null);
  helper();
  await feed("box/t1", null);
  assert.equal(feeds().length, 2);
  assert.ok(!log.exec.some(([cmd]) => cmd === "hc"));
  assert.equal(log.writes.length, 0);
});

function rescanned(world = {}) {
  Object.assign(world, { lock: ID, pid: 42, sent: [], ...world });
  let cache = null;
  const wipe = () => { cache = JSON.stringify({ entries: { t1: { kind: world.kind ?? "agy", path: null, pids: [world.pid], process: world.pid + "@9" } }, feeds: {} }); };
  wipe(); world.wipe = wipe;
  fake.readText = (p) => (p === cachePath() ? cache : null);
  fake.writeText = (p, text, was) => { if (world.stale || was !== cache) throw new Error("stale"); cache = text; return null; };
  fake.exec = (cmd, args) => {
    if (cmd === "hc") return jl({ ...info, pid: world.pid, foreground: { argv: ["agy"], pid: world.pid, cwd: "/w" } });
    if (cmd === "lsof") return { code: 0, stdout: world.lock ? `n${G}/presence/${world.lock}.lock\n` : "", stderr: "" };
    if (cmd === "ls") return { code: 0, stdout: args.filter((a) => a.startsWith("/")).join("\n") + "\n", stderr: "" };
    if (cmd !== sidecarPath()) return { code: 1, stdout: "", stderr: "" };
    const path = JSON.parse(cache).entries.t1.path, at = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null), head = { type: "header", protocol: 1 }, ok = { type: "end", ok: true };
    if (args[0] === "send") {
      wipe();
      if (at("--expect-path") || (at("--expect-kind") ?? "agy") !== (world.kind ?? "agy")) return jl(head, { type: "done", result: "changed", message: "another agent or conversation is in this pane now; nothing was sent" }, ok);
      world.sent.push(at("--text"));
      return jl(head, { type: "done", result: "sent" }, ok);
    }
    if (args[0] === "search") return jl(head, { ...ok, path, hits: path ? 1 : 0 });
    if (args[0] === "resources") return jl(head, { ...ok, cursor: path ? "r1" : null });
    if (at("--path") && at("--path") !== path) return jl(head, { type: "error", code: "moved", message: "the agent now writes another log" }, { type: "end", ok: false });
    if (at("--path")) return jl(head, { type: args.includes("--after") ? "newer" : "older", path }, ok);
    return path ? answer(path, { type: "splice", at: 0, count: 1 }, { type: "row", id: "u1", k: "user", text: "hello" }) : answer(null, { type: "splice", at: 0, count: 0 });
  };
  return world;
}

test("a rescan that lost the log: older, newer, search and resources find it again", async () => {
  for (const [ask, good] of [
    [() => older("t1", 10, LOG), (a) => a.lines[0]?.type === "older"],
    [() => newer("t1", 0, null, LOG), (a) => a.lines[0]?.type === "newer"],
    [() => search("t1", "hello"), (a) => a.end.path === LOG],
    [() => resources("t1"), (a) => a.end.cursor === "r1"],
  ]) {
    reset(); rescanned();
    const a = await ask();
    assert.equal(a.error, null);
    assert.ok(good(a), JSON.stringify(a));
    assert.equal(feeds().length, 2);
  }
  reset(); rescanned({ lock: OLD });
  assert.equal((await older("t1", 10, LOG)).error.code, "moved");
  reset(); rescanned({ kind: "claude" });
  assert.equal((await resources("t1")).end.cursor, null);
  assert.ok(!log.exec.some(([cmd]) => cmd === "hc"));
});

test("send: the helper's own look loses the log; the text goes out once when the conversation is the one shown", async () => {
  const seen = { agent: "agy", path: LOG }, done = (a) => a.lines.find((l) => l.type === "done");
  let w = rescanned();
  assert.equal(done(await send("t1", "hi", [], seen)).result, "sent");
  assert.deepEqual(w.sent, ["hi"]);
  assert.ok(feeds()[1].includes("--expect-kind") && !feeds()[1].includes("--expect-path"));
  reset(); w = rescanned({ lock: OLD });
  assert.ok(newConversation(done(await send("t1", "hi", [], seen))));
  assert.deepEqual(w.sent, []);
  for (const world of [{ lock: null }, { kind: "claude" }]) {
    reset(); w = rescanned(world);
    assert.equal(done(await send("t1", "hi", [], seen)).result, "changed");
    assert.deepEqual(w.sent, []);
  }
});

test("hc:t1: hc get, the cache entry and the held log all go by the bare terminal", async () => {
  const exec = async ([cmd, ...args]) => { log.exec.push([cmd, args]); return cmd === "hc" ? jl(info) : cmd === "ls" ? { code: 0, stdout: LOG + "\n" } : { code: 0, stdout: "" }; };
  assert.equal((await findAgyLog({ terminal: "hc:t1", home: "/home/test", exec })).path, LOG);
  assert.deepEqual(log.exec.find(([cmd]) => cmd === "hc")[1], ["get", "t1", "--json"]);
  assert.equal(await findAgyLog({ terminal: "hc:box/t1", home: "/home/test", exec }), null);
  const was = JSON.stringify({ entries: { t1: { kind: "agy", path: null, pids: [42], process: "42@9" } }, feeds: {} });
  assert.deepEqual(Object.keys(JSON.parse(patchCache(was, "hc:t1", info, LOG, 0)).entries), ["t1"]);
  assert.equal(JSON.parse(patchCache(was, "hc:t1", info, LOG, 0)).entries.t1.path, LOG);

  reset(); helper();
  const a = await feed("hc:t1", null);
  assert.equal(a.lines.find((l) => l.type === "log").path, LOG);
  assert.deepEqual(log.exec.find(([cmd]) => cmd === "hc")[1], ["get", "t1", "--json"]);
  assert.equal(log.writes.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(fake.readText(cachePath())).entries), ["t1"]);
  await feed("hc:t1", null);
  assert.equal(feeds().length, 3);
  assert.equal(log.writes.length, 1);

  reset(); const w = rescanned();
  assert.equal((await feed("hc:t1", null)).lines.find((l) => l.type === "log").path, LOG);
  w.stale = true; w.wipe();
  const held = await feed("hc:t1", null);
  assert.equal(held.held, true);
  w.pid = 43; w.wipe();
  assert.equal((await feed("hc:t1", null)).held, undefined);
  reset(); rescanned();
  assert.equal((await older("hc:t1", 10, LOG)).lines[0]?.type, "older");
});

test("chat: a log lost for one poll does not blank the conversation; another process does", async () => {
  fake.spaces = [space()]; fake.agents = [agent("t1", "working")];
  fake.shared[KEY_CONFIG] = { file: { orchestrator_mode: false }, bad: false, text: null };
  const w = rescanned(), cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  await v.poll(cx);
  const f = v.feed();
  assert.deepEqual([f.path, f.rows.map((r) => r.text)], [LOG, ["hello"]]);
  w.stale = true; w.wipe();
  await v.poll(cx);
  assert.deepEqual([f.path, f.rows.map((r) => r.text)], [LOG, ["hello"]]);
  assert.doesNotMatch(textOf(v.render(cx)), /has not found this agent's log/);
  w.pid = 43; w.wipe();
  await v.poll(cx);
  assert.equal(f.path, null);
  assert.match(textOf(v.render(cx)), /has not found this agent's log/);
});
