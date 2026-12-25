import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./stub/herdr.mjs";
import { byId, lastList } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { ChatView } from "../../mods/loomr/chat.js";
import { KEY_WIN_H, KEY_WIN_W } from "../../mods/loomr/state.js";
import { KEY_INPUT_H } from "../../mods/loomr/resources.js";
import { agent, space } from "./fixtures.mjs";
import { colWidths, rowHeight, wrapLines, rhythm } from "../../mods/loomr/estimate.js";
import { markdownView } from "../../mods/loomr/mdblocks.js";

const T = { raised: "#r", border: "#b", foreground: "#f", muted: "#m", dim: "#d" };
const sizesOf = (el, out = []) => { if (el?.tag === "md") out.push(el._a.text_size ?? null); (el?.kids ?? []).forEach((k) => sizesOf(k, out)); return out; };
const mdIds = (el, out = []) => { if (el?.tag === "md") out.push(el._a.id); (el?.kids ?? []).forEach((k) => mdIds(k, out)); return out; };
const real = (el, id) => { if (!el || typeof el !== "object") return null; if (String(el._a?.id ?? "").startsWith(`real-${id}@`)) return el; for (const k of el.kids ?? []) { const f = real(k, id); if (f) return f; } return null; };
beforeEach(() => { reset(); fake.settings = { zoom: 1 }; });

test("prose is sized whenever the window is zoomed, so it grows with the rest", () => {
  const text = "one\n\n```\ncode\n```\n\nlast";
  assert.deepEqual(sizesOf(markdownView("r", text, T, 600, 1, null, null, 1.5)).filter(Boolean), [16, 16]);
  assert.deepEqual(sizesOf(markdownView("r", "plain", T, 600, 1, null, null, 1.5)), [16]);
  assert.deepEqual(sizesOf(markdownView("r", "plain", T, 600, 1)), [null], "as before at 100%");
});

test("Herdr reports sizes in window pixels: the chat lays out in its own, at any zoom", async () => {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  const root = () => byId(v.render(cx), "root");
  root()._h.on_size_change({ width: 900, height: 768 }, cx);
  assert.deepEqual([v.width, v.colWidth(), fake.shared[KEY_WIN_W], fake.shared[KEY_WIN_H]], [900, 760, 900, 768]);
  fake.settings = { zoom: 1.5 };
  root();
  assert.equal(v.width, 600, "a zoom alone, with no new size, is enough");
  await cx.settle();
  assert.deepEqual([fake.shared[KEY_WIN_W], fake.shared[KEY_WIN_H]], [600, 512]);
  root()._h.on_size_change({ width: 750, height: 768 }, cx);
  assert.deepEqual([v.width, v.colWidth()], [500, 452]);
  fake.settings = { zoom: 1 }; root();
  assert.equal(v.width, 750);
});

test("text drawn at one width or zoom does not keep its lines at another", async () => {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  const row = { id: "u1", k: "user", text: "hello" }, reply = { id: "a1", k: "assistant", text: "hello" };
  const id = (w, r) => { v.width = w; return mdIds(v.body(r, T))[0]; };
  assert.notEqual(id(200, row), id(900, row), "a new text view, which measures itself again");
  assert.equal(id(900, row), id(900, row));
  assert.notEqual(id(200, reply), id(900, reply));
  assert.equal(id(900, reply), id(1200, reply), "the same column is the same view, which keeps its selection");
  const at100 = id(900, reply); fake.settings = { zoom: 1.5 };
  assert.notEqual(id(900, reply), at100);
});

test("the input's height is kept in the pixels others lay out in", async () => {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  fake.agents = [{ address: "t1", agent: "claude", status: "idle", pane: "p1" }]; fake.settings = { zoom: 2 };
  v.address = "t1"; v.follows = () => {}; v.feeds.set("t1", { rows: [], loaded: true, path: "/l", address: "t1" });
  byId(v.render(cx), "composer-size")._h.on_size_change({ width: 800, height: 300 });
  assert.equal(fake.shared[KEY_INPUT_H], 150);
});

const said = (id, text, k = "assistant") => ({ id, k, text });
async function chatWith(rows, platform = "windows") {
  fake.window = { ...fake.window, platform };
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  v.follows = () => {}; v.address = "t1"; v.width = 700;
  v.feeds.set("t1", { rows, loaded: true, path: "/l", address: "t1" });
  return { cx, v, draw: () => v.render(cx), sizes: () => { v.render(cx); return v.drawn.items.map((it) => it.h); } };
}

test("a row Herdr draws taller than guessed gets that height, so its end is not cut off", async () => {
  const rows = [said("a1", "first"), said("a2", "```\nx\n```\n\nthe last words"), said("a3", "tail")];
  const { cx, v, draw, sizes } = await chatWith(rows), before = sizes();
  fake.settings = { zoom: 2 }; const guess = sizes()[1];
  const box = real(draw(), "a2");
  assert.ok(box, "the rows in view are measured outside the list");
  box._h.on_size_change({ width: 700, height: (guess + 40) * 2 }, cx);
  assert.equal(sizes()[1], guess + 40, "in the list's own pixels");
  real(draw(), "a3")._h.on_size_change({ width: 700, height: 2 }, cx);
  assert.equal(sizes()[2], before[2], "never less than the guess: a row is short while its text is still being read");
  v.width = 500;
  assert.notEqual(sizes()[1], guess + 40, "another width is another drawing");
});

test("rows in view are measured once, then left alone: at rest nothing hidden is drawn and nothing asks for another draw", async () => {
  const rows = Array.from({ length: 60 }, (_v, i) => said("r" + i, "line " + i));
  const { cx, v, draw } = await chatWith(rows), clock = Date.now; let now = clock();
  Date.now = () => now;
  try {
    const ids = (el = draw()) => rows.filter((r) => real(el, r.id)).map((r) => r.id);
    v.range = [10, 14];
    const el = draw();
    assert.deepEqual(ids(el), ["r10", "r11", "r12", "r13"]);
    for (const id of ["r10", "r11", "r12"]) real(el, id)._h.on_size_change({ width: 700, height: 42 }, cx);
    now += 500;
    assert.deepEqual(ids(), ["r13"], "measured and quiet: done; r13 has no size yet");
    v.range = [20, 22]; draw(); now += 5000; draw();
    v.range = [12, 14];
    const back = draw();
    assert.deepEqual(ids(back), ["r13"], "left before it was measured: measured when it is seen again");
    real(back, "r13")._h.on_size_change({ width: 700, height: 42 }, cx); now += 500; draw();
    const list = () => lastList._args.render;
    list()({ start: 0, end: 1 }); list()({ start: 12, end: 14 });
    assert.equal(v.wantReal, false, "the list's trial of its first row is not a row in view");
    list()({ start: 30, end: 33 });
    assert.equal(v.wantReal, true);
    v.wheelAt = now; assert.deepEqual(ids(), [], "nothing extra is drawn while it scrolls");
    now += 200; assert.deepEqual(ids(), ["r30", "r31", "r32"]);
  } finally { Date.now = clock; }
  const mac = await chatWith([said("m1", "x")], "macos");
  assert.equal(real(mac.draw(), "m1"), null);
});

test("a table in a narrow column keeps its last column inside, and code wraps at words as drawn", () => {
  const rows = [["用例", "预期", "实际", "说明"], ["第 0 件", "0.00", "0.00", "单件不受影响，三件时出错"]], sum = (w) => colWidths(w, rows, 4).reduce((a, b) => a + b, 0);
  const line = "npm run build && npm test -- --watch=false --reporter=verbose --coverage";
  try {
    rhythm.whole = false; const wide = colWidths(600, rows, 4);
    assert.ok(sum(200) > 200);
    rhythm.whole = true;
    assert.ok(sum(200) <= 200);
    assert.deepEqual(colWidths(600, rows, 4), wide, "a wide one is as before");
    assert.equal(wrapLines("aaaaaa bbbbbb cccccc", 13 * 0.6 * 10, 13), 3, "no word is split over two lines");
    assert.ok(wrapLines(line, 200, 13) >= Math.ceil(line.length * 13 * 0.6 / 200));
    assert.equal(wrapLines("a".repeat(30), 13 * 0.6 * 10.5, 13), 3, "a word longer than the line is");
  } finally { rhythm.whole = false; }
});

test("a height measured at one width is there again when the window comes back to it", async () => {
  const { cx, v, draw, sizes } = await chatWith([said("a1", "one"), said("a2", "two\n\nthree")]), clock = Date.now; let now = clock();
  Date.now = () => now;
  try {
    v.width = 900; const guess = sizes()[1]; v.range = [0, 2];
    real(draw(), "a2")._h.on_size_change({ width: 700, height: guess + 80 }, cx); now += 600; draw();
    const h = sizes()[1]; assert.ok(h >= guess + 80);
    v.width = 500; v.range = [0, 1]; assert.notEqual(sizes()[1], h);
    v.width = 900; assert.equal(sizes()[1], h, "not guessed again");
  } finally { Date.now = clock; }
});

test("a zoom step that also folds the panel: the late answer to the old size does not put the old width back", async () => {
  reset(); fake.spaces = [space("sp1")]; fake.agents = [agent("t1", "idle")];
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  v.sized({ width: 600, height: 700 });
  v.raw = { ...v.raw, zoom: 0.5 }; v.draw(cx);
  v.sized({ width: 1100, height: 700 });
  await cx.settle();
  assert.equal(v.width, 1100);
});

test("on Windows a row is counted as tall as it is drawn: a question, an answer with code, and one with a table", () => {
  rhythm.whole = true;
  try {
    const answer = "\u7b2c 12 \u6761\u56de\u7b54\u3002\n\n```js\na\nb\n```\n\n\u9a8c\u8bc1\u529e\u6cd5\u3002";
    assert.equal(rowHeight({ k: "user", text: "\u4e3a\u4ec0\u4e48\uff1f" }, 700), 60);
    assert.equal(rowHeight({ k: "assistant", text: answer }, 700), 152);
    assert.equal(rowHeight({ k: "assistant", text: answer + "\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |" }, 700), 280);
  } finally { rhythm.whole = false; }
});
