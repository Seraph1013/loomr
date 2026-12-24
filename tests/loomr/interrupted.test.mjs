import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fake, log, reset } from "./stub/herdr.mjs";
import { calls } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { ChatView } from "../../mods/loomr/chat.js";
import { PictureLoader } from "../../mods/loomr/pictures.js";
import * as snap from "../../mods/loomr/snap.js";
import * as sidecar from "../../mods/loomr/sidecar.js";
import { KEY_CONFIG } from "../../mods/loomr/config.js";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command }), end = { type: "end", ok: true };
const row = (id) => ({ type: "row", id, k: "assistant", text: id, ts: 1 });
const never = () => new Promise(() => {});
const PAST = 46_000, realNow = Date.now;
let clock = 0, stuck = "";
const answer = (args) => {
  if (args[0] === stuck) return never();
  if (args[0] === "version") return jl(header("version"), { type: "version", commands: ["picture", "commands", "status"] }, end);
  if (args[0] === "feed") return jl(header("feed"), { type: "log", agent: "claude", path: "/logs/s.jsonl", start: 50, size: 100, cursor: "c1", model: "m" }, { type: "splice", at: 0, count: 2 }, row("u1"), row("a1"), end);
  return jl(header(args[0]), end);
};
const asked = (name) => log.exec.filter(([, a]) => a[0] === name).length;
beforeEach(() => {
  reset(); calls.length = 0; sidecar.forgetCommands(); stuck = "";
  fake.spaces = [space()]; fake.agents = [agent("t1", "working")]; fake.exec = (_cmd, args) => answer(args);
  fake.shared[KEY_CONFIG] = { file: { orchestrator_mode: false }, bad: false, text: null };
  clock = realNow(); Date.now = () => clock;
});
afterEach(() => { Date.now = realNow; });

test("a drawing the host cut short, which runs no finally, leaves nothing to the next: it asks the host again, and still only once", () => {
  let asks = 0, seen = null;
  const spaces = [space()];
  Object.defineProperty(fake, "spaces", { configurable: true, get: () => { asks++; return spaces; }, set() {} });
  try {
    snap.oneLook(() => {
      snap.spaces(); snap.spaces(); snap.shared("k");
      assert.equal(asks, 1);
      fake.shared.k = "new";
      seen = snap.oneLook(() => { snap.spaces(); snap.spaces(); return snap.shared("k"); });
    });
  } finally { Object.defineProperty(fake, "spaces", { configurable: true, writable: true, enumerable: true, value: spaces }); }
  assert.deepEqual([seen, asks], ["new", 2]);
});

test("what a cut-short drawing kept is not answered to a click or a timer either", () => {
  let late = null;
  snap.oneLook(() => {
    assert.equal(snap.shared("k"), undefined);
    fake.shared.k = "new";
    assert.equal(snap.shared("k"), undefined);
    clock += 150;
    late = snap.shared("k");
  });
  assert.equal(late, "new");
});

test("an older page, a newer page, the command list and the status that never end are asked for again, not given up for good", async () => {
  const cx = fakeCx(), v = new ChatView(cx);
  v.sync?.(cx); v.render(cx); await v.poll(cx); await cx.settle();
  const c = v.composer, twice = async (name, go) => {
    stuck = name; const n = asked(name);
    go(); await cx.settle(); go(); await cx.settle();
    assert.equal(asked(name) - n, 1, name + ": one at a time");
    clock += PAST; go(); await cx.settle();
    assert.equal(asked(name) - n, 2, name + ": asked again");
  };
  c.address = v.address; c.agent = fake.agents[0];
  await twice("commands", () => { c.loadCommands(cx); });
  await twice("status", () => { clock += 11_000; c.pollStatus(cx); clock -= 11_000; });
  const f = v.feed();
  assert.ok(f.rows.length, "the conversation is there");
  stuck = "feed";
  const n = asked("feed");
  v.loadOlder(cx); await cx.settle(); v.loadOlder(cx); await cx.settle();
  assert.equal(asked("feed") - n, 1);
  clock += PAST; v.loadOlder(cx); await cx.settle();
  assert.equal(asked("feed") - n, 2);
});

test("the question of which commands the helper has is asked again when its answer never came", async () => {
  stuck = "version";
  sidecar.hasCommand("picture"); sidecar.hasCommand("picture");
  assert.equal(asked("version"), 1);
  clock += PAST; stuck = "";
  assert.equal(await Promise.race([sidecar.hasCommand("picture"), new Promise((r) => setTimeout(() => r("stuck"), 50))]), true);
});

test("two pictures whose loading was cut short do not stop every later picture", () => {
  const got = [], loader = new PictureLoader((_log, pic) => { got.push(pic.digest); return never(); }, () => null, () => clock);
  for (const d of ["a", "b", "c"]) loader.want("l", { digest: d }, { w: 1, h: 1 });
  loader.tick();
  assert.equal(got.length, 2);
  clock += PAST; for (const d of ["c"]) loader.want("l", { digest: d }, { w: 1, h: 1 });
  loader.tick();
  assert.equal(got.length, 3);
});

test("no flag of the desktop is a bare true that only a finally puts back", () => {
  for (const dir of ["loomr", "spec01-panel"]) for (const f of readdirSync(new URL("../../mods/" + dir + "/", import.meta.url)).filter((f) => f.endsWith(".js"))) {
    const src = readFileSync(new URL("../../mods/" + dir + "/" + f, import.meta.url), "utf8");
    for (const [, body] of src.matchAll(/finally \{([^}]*)\}/g)) assert.doesNotMatch(body, /\b(?:this|e)\.\w+ = false;/, dir + "/" + f);
  }
});
