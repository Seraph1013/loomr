import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./stub/herdr.mjs";
import { textOf, lastList } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { codeBoxes, copyPlace, COPY_W, COPY_H, COPY_INSET } from "../../mods/loomr/mdblocks.js";
import { markdownHeight, textBox, HUGE_TEXT } from "../../mods/loomr/estimate.js";
import { ChatView, COPIED_MS } from "../../mods/loomr/chat.js";
import { KEY_CONFIG } from "../../mods/loomr/config.js";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command });
const end = { type: "end", ok: true };
const THEME = new Proxy({}, { get: (_t, k) => `#${k}` });
const TWO = "Run this:\n\n```sh\nmake test\n  make lint\n```\nThen this:\n\n~~~\nsecond\r\n\tline\n~~~\nDone.";
const LONG = "```\n" + Array.from({ length: 60 }, (_v, i) => `line ${i}`).join("\n") + "\n```";

beforeEach(() => {
  reset();
  fake.spaces = [space()];
  fake.agents = [agent("t1", "idle", { tab_name: "api" })];
  fake.panes = [];
  fake.shared[KEY_CONFIG] = { file: { orchestrator_mode: false }, bad: false, text: null };
  fake.exec = (_cmd, args) => jl(header(args[0]), end);
});

test("codeBoxes: every box in order, its code as written, inside the text, not overlapping", () => {
  const [a, b, ...more] = codeBoxes(TWO, 700);
  assert.equal(more.length, 0);
  assert.equal(a.text, "make test\n  make lint");
  assert.equal(b.text, "second\n\tline");
  assert.ok(a.top > 0 && a.bottom > a.top && b.top > a.bottom && b.bottom < markdownHeight(TWO, 700));
  assert.deepEqual(codeBoxes("no code here", 700), []);
  assert.deepEqual(codeBoxes("```\nx\n```\n" + "y".repeat(HUGE_TEXT), 700), [], "a sampled text has no places");
});

test("textBox: where a row's markdown is drawn", () => {
  assert.deepEqual(textBox({ k: "assistant" }, 700), { x: 0, y: 8, w: 700 });
  const user = textBox({ k: "user" }, 700);
  assert.equal(user.x + user.w, 700 - 16, "right-aligned in the bubble");
  assert.equal(textBox({ k: "user", from: "t2 w" }, 700, false), null, "a closed note draws no markdown");
  assert.deepEqual(textBox({ k: "user", from: "t2 w" }, 700, true), { x: 12, y: 36, w: 688 });
  assert.equal(textBox({ k: "tools" }, 700), null);
});

test("copyPlace: the box's top right corner, held at the list's top while the box goes on; none off screen", () => {
  const box = { left: 0, right: 700, top: 100, bottom: 500 }, x = 700 - COPY_W - COPY_INSET;
  assert.deepEqual(copyPlace(box, 0, 600), { x, y: 100 + COPY_INSET });
  assert.deepEqual(copyPlace(box, 300, 600), { x, y: COPY_INSET }, "scrolled into the box");
  assert.deepEqual(copyPlace(box, 500 - COPY_H - COPY_INSET, 600), { x, y: 0 }, "leaves with the box's end");
  assert.equal(copyPlace(box, 490, 600), null, "scrolled past");
  assert.equal(copyPlace(box, 0, 100), null, "below the list");
});

async function rig(rows) {
  const cx = fakeCx(), v = new ChatView(cx);
  v.width = 800; v.follow = false;
  const f = v.feed();
  f.loaded = true; f.path = "/log"; f.rows = rows;
  let off = 0, view = 600;
  v.scroll.offset = () => ({ x: 0, y: off });
  v.scroll.viewport_size = () => ({ width: 800, height: view });
  const copied = [];
  cx.write_to_clipboard = (s) => copied.push(s);
  const draw = () => v.list(THEME, f);
  draw();
  const pad = v.columnPad();
  const find = (el) => el.kids.find((k) => String(k?._a?.id ?? "").startsWith("copy-code-")) ?? null;
  const tops = () => { let t = 0; return lastList._args.sizes.map((h) => (t += h) - h); };
  const over = (i, n, extra = {}) => {
    const b = v.codeBoxesOf(rows[i])[n], y = tops()[i] + (b.top + b.bottom) / 2 - off;
    draw()._h.on_mouse_move({ position: { x: 0, y: 0 }, local_position: { x: pad + b.left + 20, y }, ...extra }, cx);
    return find(draw());
  };
  const moveTo = (x, y) => { draw()._h.on_mouse_move({ position: { x: 0, y: 0 }, local_position: { x, y } }, cx); return find(draw()); };
  return { v, cx, draw, find, over, moveTo, tops, pad, copied, scroll: (y) => { off = y; }, size: (h) => { view = h; } };
}
const ROWS = [{ id: "a0", k: "assistant", text: "Hello." }, { id: "a1", k: "assistant", text: TWO }, { id: "u1", k: "user", text: "```\nmine\n```" }];

test("hover: the button sits on the box under the pointer and copies exactly that code", async () => {
  const h = await rig(ROWS), tops = h.tops();
  for (const [i, n, code] of [[1, 0, "make test\n  make lint"], [1, 1, "second\n\tline"], [2, 0, "mine"]]) {
    const b = h.over(i, n), box = h.v.codeBoxesOf(ROWS[i])[n];
    assert.equal(b._a.id, `copy-code-${ROWS[i].id}-${n}`);
    assert.equal(b._a.top, tops[i] + box.top + COPY_INSET);
    assert.equal(b._a.left, h.pad + box.right - COPY_W - COPY_INSET);
    assert.match(textOf(b), /Copy$/);
    b._h.on_click({}, h.cx);
    assert.equal(h.copied.at(-1), code);
  }
  assert.equal(h.moveTo(h.pad + 20, tops[0] + 10), null, "prose");
  h.over(1, 0);
  assert.equal(h.moveTo(h.pad - 4, tops[1] + h.v.codeBoxesOf(ROWS[1])[0].top + 5), null, "left of the column");
});

test("hover: a press on the button starts no selection; wheel, drag, leaving and a scroll from code hide it", async () => {
  const h = await rig(ROWS), on = () => h.find(h.draw());
  let stopped = 0;
  h.over(1, 0)._h.on_mouse_down({}, { stop_propagation: () => { stopped++; } });
  assert.equal(stopped, 1);
  h.draw()._h.on_scroll_wheel({ delta: { x: 0, y: -10 } }, h.cx); assert.equal(on(), null);
  assert.equal(h.over(1, 0, { pressed_button: "left" }), null);
  h.over(1, 0); h.draw()._h.on_hover(false, h.cx); assert.equal(on(), null);
  h.over(1, 0); h.scroll(7); assert.equal(on(), null);
  await h.v.tick(h.cx); assert.equal(h.v.code, null);
});

test("hover: a tall box scrolled past its top, also in a split row, keeps the button on screen", async () => {
  const rows = [{ id: "a1", k: "assistant", text: LONG }];
  const h = await rig(rows);
  h.scroll(400);
  let b = h.moveTo(h.pad + 20, 300);
  assert.equal(b._a.top, COPY_INSET);
  h.v.split = { id: "a1", cut: 500 };
  h.scroll(700);
  b = h.moveTo(h.pad + 20, 50);
  assert.equal(b._a.id, "copy-code-a1-0", "the second part is the same box");
  assert.equal(b._a.top, COPY_INSET);
});

test("copy feedback: Copied for COPIED_MS, a newer copy keeps its own time, then Copy again", async () => {
  const h = await rig(ROWS), label = () => textOf(h.find(h.draw()));
  h.over(1, 0)._h.on_click({}, h.cx);
  assert.match(label(), /Copied$/);
  const first = h.cx.timers.at(-1);
  assert.equal(first.ms, COPIED_MS);
  assert.match(textOf(h.over(1, 1)), /Copy$/, "only the copied box says so");
  h.find(h.draw())._h.on_click({}, h.cx);
  first.f(h.cx);
  assert.match(label(), /Copied$/, "the first timer does not end the second copy");
  h.cx.timers.at(-1).f(h.cx);
  assert.match(label(), /Copy$/);
});
