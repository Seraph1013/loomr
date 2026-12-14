// sidecar.feed with an AGY agent the helper could not place: the cache is patched, then the helper is asked once more.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { feed, cachePath, sidecarPath } from "../../mods/loomr/sidecar.js";
import { agyLogPath } from "../../mods/loomr/agylog.js";

const ID = "94627d3e-d594-4a13-be70-158fa04ae090", LOG = agyLogPath("/home/test", ID);
const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const answer = (path, ...rows) => jl({ type: "header", protocol: 1 }, { type: "log", agent: "agy", path }, ...rows, { type: "end", ok: true });
const info = { address: "t1", pid: 42, created_ms: 9, cwd: "/w", foreground: { argv: ["agy", "--conversation=" + ID], pid: 42, cwd: "/w" } };
const feeds = () => log.exec.filter(([cmd]) => cmd === sidecarPath()).map(([, args]) => args);

// The helper reads the log its cache names; `found`: the one log there is.
function helper({ cache = '{"entries":{},"feeds":{}}', found = LOG, trusts = true, agent = "agy" } = {}) {
  fake.readText = (p) => (p === cachePath() ? cache : null);
  fake.writeText = (p, text, was) => { assert.equal(p, cachePath()); assert.equal(was, cache); cache = text; return null; };
  fake.exec = (cmd, args) => {
    if (cmd === "hc") return jl(info);
    if (cmd === "ls") return { code: 0, stdout: args.includes(found) ? found + "\n" : "", stderr: "" };
    if (cmd !== sidecarPath()) return { code: 1, stdout: "", stderr: "" };
    const path = trusts ? JSON.parse(cache).entries.t1?.path : null;
    return path ? answer(path, { type: "row", id: "u1", k: "user", text: "hello" }) : agent === "agy" ? answer(null) : jl({ type: "header", protocol: 1 }, { type: "log", agent, path: null }, { type: "end", ok: true });
  };
}
beforeEach(() => reset());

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
  await feed("t1", "3.x", true);   // found now: one call, no second patch
  assert.equal(feeds().length, 3);
  assert.equal(log.writes.length, 1);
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
