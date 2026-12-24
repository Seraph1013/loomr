import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { calls, lastList, textOf } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { ChatView, MOST_ROWS } from "../../mods/loomr/chat.js";
import { forgetCommands } from "../../mods/loomr/sidecar.js";
import { KEY_AGENT } from "../../mods/loomr/state.js";
import { KEY_CONFIG } from "../../mods/loomr/config.js";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command }), end = { type: "end", ok: true };
const talk = (who, n) => Array.from({ length: n }, (_v, i) => ({ type: "row", id: who + i, k: i % 2 ? "assistant" : "user", text: `${who} ${i} ` + "words ".repeat(i % 40), ts: i }));
let size = { t1: 4, t2: 4 }, sent = [];
const fresh = async () => {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle(); v.width = 900;
  const show = () => { const el = v.render(cx); const l = lastList; if (l && v.drawn.items.length) { const n = l._args.sizes.length; l._args.render({ start: Math.max(0, n - 3), end: n }); } return el; };
  const later = async () => { await cx.settle(); for (let i = 0; i < 400 && cx.timers.some((t) => t.once); i++) { const due = cx.timers.filter((t) => t.once); cx.timers = cx.timers.filter((t) => !t.once); for (const t of due) t.f(cx); await cx.settle(); } };
  return { cx, v, show, later };
};
const pick = (a) => { fake.shared[KEY_AGENT] = a; };
const type = (v, text) => v.composer.input.set_value(text);
const enter = async (v, cx) => { v.composer.input._h.submit({}, cx); await cx.settle(); };

beforeEach(() => {
  reset(); calls.length = 0; forgetCommands(); sent = []; size = { t1: 4, t2: 4 };
  fake.spaces = [space()]; fake.agents = [agent("t1", "idle"), agent("t2", "idle")];
  fake.shared[KEY_CONFIG] = { file: { orchestrator_mode: false }, bad: false, text: null }; pick("t1");
  fake.exec = (_c, args) => {
    const who = args[args.indexOf("--terminal") + 1];
    if (args[0] === "send") { sent.push([who, args[args.indexOf("--text") + 1]]); return jl(header("send"), { type: "done", result: "sent" }, end); }
    if (args[0] === "feed") return jl(header("feed"), { type: "log", agent: "claude", path: "/l/" + who, start: 0, size: 10, cursor: "c-" + who }, { type: "splice", at: 0, count: size[who] }, ...talk(who, size[who]), end);
    return jl(header(args[0]), end);
  };
});

test("a message goes only to the Lead on screen: before the picture has changed it is not sent, is kept, and moves with the person", async () => {
  const { cx, v, show } = await fresh(); show();
  type(v, "for one"); await enter(v, cx);
  assert.deepEqual(sent, [["t1", "for one"]]);
  pick("t2"); type(v, "for two"); await enter(v, cx);
  assert.equal(sent.length, 1, "the screen still shows t1");
  assert.equal(v.composer.input.value(), "for two");
  assert.match(log.notify.at(-1).body, /has not changed to this conversation/);
  await v.poll(cx); show(); await cx.settle();
  assert.deepEqual([v.composer.address, v.composer.input.value()], ["t2", "for two"]);
  await enter(v, cx);
  assert.deepEqual(sent, [["t1", "for one"], ["t2", "for two"]]);
  pick("t1"); show();
  assert.equal(v.composer.input.value(), "", "nothing of it is left with t1");
});

test("a drawing cut short anywhere sends nothing to anybody, ten times over", async () => {
  const cuts = [(v) => { v.draw = () => { throw new Error("interrupted"); }; }, (v) => { const draw = ChatView.prototype.draw; v.draw = (cx) => { draw.call(v, cx); throw new Error("interrupted"); }; }];
  for (let i = 0; i < 10; i++) {
    const { cx, v, show } = await fresh(), [from, to] = i % 2 ? ["t2", "t1"] : ["t1", "t2"]; sent = [];
    pick(from); show(); await v.poll(cx); show(); await cx.settle();
    pick(to);
    if (i % 3 < 2) { cuts[i % 3](v); assert.throws(() => v.render(cx), /interrupted/); }
    else { v.follows(cx); await v.poll(cx); v.render(cx); v.item = () => { throw new Error("interrupted"); }; const n = lastList._args.sizes.length; assert.throws(() => lastList._args.render({ start: 0, end: n }), /interrupted/); }
    type(v, "careful " + i); await enter(v, cx);
    v.composer.receipts.set(from, [{ id: 99, text: "old", files: [], state: "failed", note: "x" }]);
    v.composer.retryReceipt(from, 99, cx); await cx.settle();
    assert.deepEqual([i, sent], [i, []]);
    delete v.draw; delete v.item;
    const n = cx.notified; v.revive(cx);
    if (i % 3 !== 9) assert.ok(cx.notified > n, "asks for another drawing by itself");
    show(); assert.equal(v.composer.input.value(), "careful " + i);
    await enter(v, cx); assert.deepEqual(sent, [[to, "careful " + i]]);
  }
});

test("a card is answered only while its own conversation is on screen", async () => {
  const { cx, v, show } = await fresh(); show(); let asked = 0;
  v.cards.entry("t1").card = { kind: "approval", request: "r" };
  pick("t2"); await v.cards.act(cx, "t1", async () => { asked++; return { lines: [] }; });
  assert.equal(asked, 0);
  pick("t1"); await v.cards.act(cx, "t1", async () => { asked++; return { lines: [{ type: "done", result: "sent" }] }; });
  assert.equal(asked, 1);
});

test("drawing a chat of 6000 messages reads the window's settings no more often than one of 6, known heights or not", async () => {
  let reads = 0; const settings = fake.settings, cost = {};
  Object.defineProperty(fake, "settings", { configurable: true, get: () => { reads++; return settings; }, set() {} });
  try {
    for (const n of [6, 6000]) {
      size.t1 = n; const { cx, v, show, later } = await fresh(); await v.poll(cx); show(); await later(); show();
      assert.equal(lastList._args.sizes.length, n); assert.equal(v.rough, 0);
      reads = 0; v.render(cx); cost[n] = reads;
      v.width = 700; reads = 0; v.render(cx); cost[n + " resized"] = reads;
      await later(); show(); assert.equal(v.rough, 0);
      assert.deepEqual(lastList._args.sizes.slice(-5), v.shownRows().slice(-5).map((r) => v.height(r)));
    }
  } finally { Object.defineProperty(fake, "settings", { configurable: true, writable: true, enumerable: true, value: settings }); }
  assert.ok(cost[6000] <= cost[6] + 5, JSON.stringify(cost)); assert.ok(cost["6000 resized"] <= cost["6 resized"] + 40, JSON.stringify(cost));
}, 60000);

test("a long chat not made ready yet says so and is made ready outside the drawing", async () => {
  size.t1 = 900; const { cx, v } = await fresh(); await v.poll(cx); v.bases = new WeakMap(); v.owed = false;
  assert.match(textOf(v.render(cx)), /Loading/);
  await cx.settle(); v.render(cx);
  assert.equal(lastList._args.sizes.length, 900);
});

test("heights found out while the person reads further up change nothing until all are known, then the place is held", async () => {
  size.t1 = 900; const { cx, v, show } = await fresh(); await v.poll(cx);
  const rows = v.shownRows(); v.heights = new WeakMap(); v.bases = new WeakMap(); v.owed = false;
  v.baseFor(rows, v.env(), 0); show(); v.follow = false;
  const first = lastList._args.sizes, step = () => { const due = cx.timers.filter((t) => t.once && t.ms < 10); cx.timers = cx.timers.filter((t) => !due.includes(t)); for (const t of due) t.f(cx); };
  const clock = Date.now; let held = 0; v.holdRow = () => { held++; }; v.topRow = () => ({ id: "t15", part: 0 });
  try { let t = clock(); Date.now = () => (t += 5); for (let i = 0; i < 2000 && v.bases.get(v.feed()).left; i++) { step(); if (v.bases.get(v.feed()).left) assert.deepEqual(v.laid(v.bases.get(v.feed())).sizes, first); } } finally { Date.now = clock; }
  assert.equal(held, 1); v.render(cx);
  assert.deepEqual(lastList._args.sizes, rows.map((r) => v.height(r)));
});

test("files picked after a switch wait with the Lead they were picked for", async () => {
  const { cx, v, show } = await fresh(); show();
  let done; const was = fake.exec; fake.window = { ...fake.window, platform: "macos" };
  fake.exec = (c, args) => (c === "osascript" ? new Promise((r) => { done = r; }) : was(c, args));
  const p = v.composer.attach(cx); await Promise.resolve(); pick("t2"); show();
  done({ code: 0, stdout: "/a.txt\n", stderr: "" }); await p;
  assert.deepEqual(v.composer.files, []);
  pick("t1"); show(); assert.deepEqual(v.composer.files, ["/a.txt"]);
});

test("more messages than Herdr's list takes: those near the person are given, the rest is empty space of the same height, wherever they go", async () => {
  const N = MOST_ROWS + 3000; size.t1 = N; const { cx, v, show, later } = await fresh(); await v.poll(cx); show(); await later(); show();
  const all = v.bases.get(v.feed()).all, sum = (a) => a.reduce((x, y) => x + y, 0), sizes = () => lastList._args.sizes, last = () => calls.filter((c) => c[0] === "scroll_to_item").at(-1);
  const rows = v.shownRows(), top = (i) => v.bases.get(v.feed()).tops[i], check = () => { v.render(cx); assert.ok(sizes().length <= MOST_ROWS + 3); assert.equal(sum(sizes()), all); };
  check(); assert.equal(v.drawn.items.at(-1).row, rows.at(-1)); assert.equal(v.drawn.items[last()[1]].row, rows.at(-1), "the newest is where the list is sent");
  for (const i of [0, 5, 4000, N - 1, 2999, 8999, 9000, N - 9001]) {
    v.jumpTo(rows[i].id, cx); check();
    const at = last()[1]; assert.equal(v.drawn.items[at].row, rows[i], "row " + i); assert.equal(v.drawn.tops[at], top(i)); assert.equal(v.rowAt(at), i);
  }
  v.jumpTo(rows[N - 1].id, cx); check(); v.follow = false;
  for (const goal of [6000, 200, 0, N - 1]) {
    v.scroll = { ...v.scroll, offset: () => ({ x: 0, y: top(goal) + 1 }) };
    const items = v.drawn.items; let j = items.findLastIndex((_it, k) => v.drawn.tops[k] <= top(goal) + 1);
    lastList._args.render({ start: Math.max(0, j - 1), end: Math.min(items.length, j + 2) }); v.around(cx); check();
    j = v.drawn.items.findIndex((it) => it.row === rows[goal]); assert.ok(j >= 0, "row " + goal + " is there"); assert.equal(v.drawn.tops[j], top(goal), "and has not moved");
  }
  v.split = { id: rows[N - 2].id, cut: 10 }; check(); v.jumpTo(rows[N - 1].id, cx); check(); assert.equal(v.drawn.items[last()[1]].row, rows[N - 1]);
  v.split = { id: rows[3].id, cut: 10 }; check(); v.jumpTo(rows[100].id, cx); check(); assert.equal(v.drawn.items[last()[1]].row, rows[100]);
}, 60000);
