import { test } from "node:test";
import assert from "node:assert/strict";
import { keyKeeper, chordsOf, AGAIN_MS, BEAT_MS, LOOK_MS, CALM_MS } from "../../core/keys.js";
import { fakeCx } from "./fake-cx.mjs";

function rig(file = { text: "a" }) {
  let t = 1000, changed = null;
  const bound = [], cx = { ...fakeCx(), bind_keys: (l) => { bound.push(l); return l.length; } };
  const k = keyKeeper({ look: async () => file.text, now: () => t, watch: () => new Promise((r) => { changed = r; }) });
  const run = async (ms) => { for (const end = t + ms; t < end;) { t += BEAT_MS; await k.tick(cx); } };
  return { k, cx, bound, run, file, touch: async (paths) => { changed(paths); await new Promise((r) => setTimeout(r, 0)); } };
}
const ESC = [{ keystroke: "escape", action: "x", context: "C > Input" }];

test("keys are bound at once and again after the start, when Herdr puts its own on top", async () => {
  const r = rig();
  r.k.bind(r.cx, ESC);
  assert.equal(r.bound.length, 1);
  await r.run(AGAIN_MS.at(-1) + 1000);
  assert.ok(r.bound.length > 1);
  const settled = r.bound.length;
  await r.run(60_000);
  assert.equal(r.bound.length, settled, "nothing is bound over and over while the file stays the same");
});

test("a changed keys.json, and one written again with the same text, both bring the keys back", async () => {
  const r = rig();
  r.k.bind(r.cx, ESC); r.k.watch(r.cx);
  await r.run(30_000);
  let n = r.bound.length;
  r.file.text = "b";
  await r.run(CALM_MS + 1000);
  assert.ok(r.bound.length > n, "seen by its text, though the folder said nothing");
  await r.run(30_000);
  n = r.bound.length;
  await r.touch(["E:\\home\\app\\keys.json"]);
  await r.run(1000);
  assert.ok(r.bound.length > n, "seen by the write");
  await r.run(30_000);
  n = r.bound.length;
  await r.touch(["E:/home/app/shared.json"]);
  await r.run(5000);
  assert.equal(r.bound.length, n, "another file is not a reason");
});

test("a list that depends on the platform is asked for each time it is bound", async () => {
  const r = rig();
  let windows = false;
  r.k.bind(r.cx, () => (windows ? ESC : []));
  assert.equal(r.bound.length, 0);
  windows = true;
  await r.run(1000);
  assert.deepEqual(r.bound[0], ESC);
});

test("chordsOf: the chords of a command in the shown layout and everywhere", () => {
  const text = JSON.stringify({ global: { f8: "loomr.sidebar" }, "layout:a": { "ctrl-b": "loomr.sidebar", "ctrl-f": "loomr.find" }, "layout:b": { "ctrl-x": "loomr.sidebar" } });
  assert.deepEqual(chordsOf(text, "a", "loomr.sidebar"), ["f8", "ctrl-b"]);
  assert.deepEqual(chordsOf("{", "a", "loomr.sidebar"), []);
});
