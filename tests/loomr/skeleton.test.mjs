import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import LoomrFlockbook from "../../mods/loomr/main.js";
import { textOf } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { fake } from "./stub/herdr.mjs";

// The layout install.sh links: the loomr mod's sidebar and chat, plus the spec01-panel thread panel on the right.
const layout = JSON.parse(readFileSync(new URL("../../layouts/loomr.json", import.meta.url)));
function blocks(n, out = []) { if (n.type === "block") out.push(n); (n.children || []).forEach((c) => blocks(c, out)); return out; }

test("every layout block shows the loomr mod with a known view, the spec01-panel, or the shown tab", () => {
  const mods = blocks(layout).filter((b) => b.content.mod);
  const views = mods.filter((b) => b.content.mod === "loomr").map((b) => b.content.props.view);
  assert.deepEqual(views.sort(), ["chat", "side"], "no top bar, needs, or overview; settings is a dialog");
  assert.deepEqual(mods.filter((b) => b.content.mod !== "loomr").map((b) => b.content.mod), ["spec01-panel"]);
  assert.deepEqual(blocks(layout).filter((b) => !b.content.mod).map((b) => [b.id, b.content.tab]), [["tab-panes", "active"]]);
});

test("sidebar, chat and panel blocks move the window: frameless controls reachable whichever pane is visible (#16, Q3)", () => {
  const drag = []; const walk = (n) => { if (n.window_drag) drag.push(n.id); (n.children || []).forEach(walk); };
  walk(layout);
  assert.deepEqual(drag, ["side", "chat", "panel"]);
  const work = layout.children.find((c) => c.id === "work");
  assert.deepEqual(work.children.map((c) => c.id), ["screen"], "no top bar above the screen stack");
});

test("each view renders, and an unknown view says so", () => {
  for (const view of ["side", "chat", "settings", "resources"]) {
    fake.props = { view }; const m = new LoomrFlockbook(); m.init(undefined, fakeCx());
    assert.ok(m.render(fakeCx()), view);
  }
  for (const gone of ["top", "needs", "overview", "nope"]) {
    fake.props = { view: gone }; const m = new LoomrFlockbook(); m.init(undefined, fakeCx());
    assert.match(textOf(m.render(fakeCx())), new RegExp(`unknown view "${gone}"`));
  }
});

test("chat notes the whole window's height and width (for floating sidebar and Resources)", async () => {
  const { reset, fake: f } = await import("./stub/herdr.mjs");
  const { BAR_H } = await import("../../mods/loomr/top.js");
  const { KEY_WIN_H, KEY_WIN_W } = await import("../../mods/loomr/state.js");
  assert.equal(BAR_H, 0);
  reset(); f.props = { view: "chat" }; const m = new LoomrFlockbook(); const cx = fakeCx(); m.init(undefined, cx);
  const root = m.render(cx);
  const find = (el) => { if (!el || typeof el !== "object") return null; if (el._h?.on_size_change) return el;
    for (const k of el.kids || []) { const r = find(k); if (r) return r; } return null; };
  const el = find(root);
  assert.ok(el, "chat listens for its size");
  el._h.on_size_change({ width: 900, height: 764 }, cx);
  assert.equal(f.shared[KEY_WIN_H], 764);
  assert.equal(f.shared[KEY_WIN_W], 900);
});
