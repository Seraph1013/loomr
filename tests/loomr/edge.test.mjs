import { test } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { peekAtEdge, endPeek, peekClosed, toggleSidebar, sidebarShown, noteWindowHeight, KEY_SIDEBAR } from "../../mods/loomr/state.js";

test("the pointer at the left edge floats the sidebar over the content; leaving closes it", () => {
  reset(); fake.shared[KEY_SIDEBAR] = false;
  peekAtEdge({ position: { x: 40, y: 100 } });
  assert.equal(log.overlays.length, 0, "not at the edge");
  peekAtEdge({ position: { x: 2, y: 100 } });
  const o = log.overlays.at(-1);
  assert.equal(o.kind, "window", "a popup ignores the height"); assert.equal(o.frame, "none");
  assert.deepEqual(o.props, { view: "side", peek: true });
  assert.equal(sidebarShown(), false, "the layout's sidebar stays hidden: the content does not move");
  assert.equal(log.run.length, 0);
  peekAtEdge({ position: { x: 1, y: 100 } });
  assert.equal(log.overlays.length, 1, "one panel at a time");
  endPeek();
  assert.deepEqual(log.closed, ["o1"]);
  peekAtEdge({ position: { x: 0, y: 5 } });
  assert.equal(log.overlays.length, 2, "opens again after it closed");
});

test("a panel closed by Esc or a click beside it can open again", () => {
  reset(); fake.shared[KEY_SIDEBAR] = false;
  peekAtEdge({ position: { x: 0, y: 5 } });
  peekClosed("o1");
  peekAtEdge({ position: { x: 0, y: 5 } });
  assert.equal(log.overlays.length, 2);
});

test("with the sidebar kept open there is no panel; the button closes a panel", () => {
  reset(); fake.shared[KEY_SIDEBAR] = true;
  peekAtEdge({ position: { x: 0, y: 5 } });
  assert.equal(log.overlays.length, 0);
  fake.shared[KEY_SIDEBAR] = false;
  peekAtEdge({ position: { x: 0, y: 5 } });
  toggleSidebar();
  assert.deepEqual(log.closed, ["o1"]);
  assert.equal(sidebarShown(), true);
});

test("the panel's side view closes itself when the pointer leaves it", async () => {
  reset(); fake.shared[KEY_SIDEBAR] = false;
  fake.props = { view: "side", peek: true, overlay: "o9" };
  const { SideView } = await import("../../mods/loomr/side.js");
  const v = new SideView(fakeCx());
  const el = v.render(fakeCx());
  assert.ok(el._h.on_hover, "watches the pointer");
  el._h.on_hover(false);
  assert.deepEqual(log.closed, ["o9"]);
  fake.props = undefined;
});

test("the panel is as tall as the window, less a gap above and below", () => {
  reset(); fake.shared[KEY_SIDEBAR] = false;
  noteWindowHeight({ width: 900, height: 820 });
  peekAtEdge({ position: { x: 0, y: 5 } });
  assert.equal(log.overlays.at(-1).height, 820 - 16);
});

test("the panel slides in: first drawn left of its spot, then moved to it with a spring", async () => {
  reset(); fake.shared[KEY_SIDEBAR] = false;
  fake.props = { view: "side", peek: true, overlay: "o9" };
  const { SideView } = await import("../../mods/loomr/side.js");
  const cx = fakeCx(); const v = new SideView(cx);
  const first = v.render(cx);
  assert.ok(first._a.left < 0, "starts out of view");
  cx.timers.filter((x) => x.once).forEach((x) => x.f(cx));
  const next = v.render(cx);
  assert.equal(next._a.left, 0);
  assert.ok(next._a.spring);
  fake.props = undefined;
});

test("the sidebar button is on the same spot in the panel as in the docked sidebar", async () => {
  const { SideView } = await import("../../mods/loomr/side.js");
  const { byId } = await import("./stub/ui.mjs");
  const { lightsRoom } = await import("../../mods/loomr/top.js");
  const { SIDE_HEAD_H } = await import("../../mods/loomr/loomr.js");
  const spot = (peek) => {
    reset(); fake.shared[KEY_SIDEBAR] = !peek;
    fake.props = peek ? { view: "side", peek: true, overlay: "o9" } : { view: "side" };
    const el = new SideView(fakeCx()).render(fakeCx());
    const header = el.kids.find((k) => byId(k, "side-toggle"));
    const at = peek ? 8 + 1 : 0;
    return { x: at + 8 + (header._a.ml ?? 0) + header._a.pl + 14, y: at + header._a.h / 2 };
  };
  const docked = spot(false), floating = spot(true);
  fake.props = undefined;
  assert.deepEqual(floating, docked);
  assert.deepEqual(docked, { x: lightsRoom() + 14, y: SIDE_HEAD_H / 2 }, "aligned with the floating sidebar button");
});

test("a right-click in the panel opens the menu at the press, not at Herdr's last pointer", async () => {
  const { SideView } = await import("../../mods/loomr/side.js");
  const { byId } = await import("./stub/ui.mjs");
  reset(); fake.shared[KEY_SIDEBAR] = false;
  fake.spaces = [{ id: "s1", name: "one", tabs: [] }];
  fake.props = { view: "side", peek: true, overlay: "o9" };
  const el = new SideView(fakeCx()).render(fakeCx());
  const row = byId(el, "space-s1");
  assert.ok(row, "the space row is drawn");
  row._h.on_mouse_down_right({ position: { x: 60, y: 150 } }, { ...fakeCx(), stop_propagation() {} });
  assert.deepEqual(log.overlays.at(-1).at, { x: 60, y: 150 });
  fake.props = undefined;
});

test("in a window with no room for it the sidebar button slides the sidebar out over the chat, and closes it again", () => {
  reset();
  fake.layout = { id: "root", type: "row", children: [{ id: "sidebar", type: "column", hidden: true, size: { px: 250 }, children: [{ content: { mod: "loomr", props: { view: "side" } } }] }, { id: "chat", type: "block", content: { mod: "loomr", props: { view: "chat" } } }, { id: "panel", type: "block", hidden: true, size: { px: 380 } }] };
  fake.shared["loomr.window.width"] = 480;
  toggleSidebar(); assert.equal(log.overlays.length, 1); assert.deepEqual(log.run, []);
  toggleSidebar(); assert.deepEqual([log.closed, log.overlays.length, log.run], [["o1"], 1, []]);
  fake.shared["loomr.window.width"] = 900; toggleSidebar(); assert.deepEqual(log.run, [["layout.show", { id: "sidebar" }]]);
});
