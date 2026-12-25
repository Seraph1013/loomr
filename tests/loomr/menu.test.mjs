import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset, overlayProps } from "./stub/herdr.mjs";
import { byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { tabItems, spaceItems, act, MenuView } from "../../mods/loomr/menu.js";
import { SideView } from "../../mods/loomr/side.js";
import { screenFor, KEY_MENU, KEY_SCREEN } from "../../mods/loomr/state.js";

const tab = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: null, panes: 1, settled: false, ...extra });

beforeEach(() => {
  reset();
  fake.agents = [agent("t1", "idle", { tab: "tb1" })];
  fake.spaces = [space("sp1", { tabs: [tab("tb1", 1, { active: true }), tab("tb2", 2)] })];
});

test("a tab's menu: rename, move, terminal, panes, splits, put away, close; ends of the row lose a move", () => {
  const list = fake.spaces[0].tabs;
  const labels = (items) => items.filter(Boolean).map((i) => i.label);
  assert.deepEqual(labels(tabItems(list[0], { agent: fake.agents[0], list })),
    ["Rename…", "Move right", "Open terminal", "Show panes", "Split right", "Split down", "Put away", "Close tab"]);
  assert.deepEqual(labels(tabItems(list[1], { list, spaceId: "sp1" })), ["Open", "Rename…", "Move left", "Put away", "Close tab"]);
  assert.deepEqual(labels(spaceItems(fake.spaces[0])), ["New tab here", "New Lead here…", "Rename workspace…", "Close workspace…"]);
});

test("right-click on a sidebar tab opens the menu at the pointer; a menu row runs its command and closes", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  let stopped = false;
  byId(el, "side-tab-tb2")._h.on_mouse_down_right?.({}, { stop_propagation: () => { stopped = true; } });
  const o = log.overlays.at(-1);
  assert.ok(stopped);
  assert.equal(o.kind, "popup"); assert.equal(o.at, "pointer"); assert.equal(overlayProps(o).view, "menu");
  const { items } = overlayProps(o);
  fake.props = { view: "menu", items, overlay: "o1" };
  const m = new MenuView(fakeCx()).render(fakeCx());
  const i = items.findIndex((x) => x.label === "Close tab");
  byId(m, `menu-${i}`)._h.on_click({}, fakeCx());
  assert.deepEqual(log.closed, ["o1"]);
  assert.deepEqual(log.run.at(-1), ["tab.close", { id: "tb2" }]);
});

test("a split tab shows its panes; one pane with an agent shows the chat", () => {
  assert.equal(screenFor(tab("tb1", 1)), "chat");
  assert.equal(screenFor(tab("tb1", 1, { panes: 2 })), "tab");
  act({ act: "panes" });
  assert.equal(fake.shared[KEY_SCREEN], "tab");
});

test("the sidebar that slides out goes back once its menu is shut and the pointer is off it", () => {
  fake.props = { view: "side", peek: true, overlay: "peek" };
  const cx = fakeCx(), v = new SideView(cx), at = (x, y) => v.render(cx)._h.on_window_mouse_move({ position: { x, y }, bounds: { x: 8, y: 40, width: 260, height: 700 } });
  const later = () => { v.render(cx); while (cx.next.length) cx.next.shift()(cx); return log.closed ?? []; };
  at(2, 300); assert.deepEqual(later(), [], "it slides out from the edge, where the pointer is not on it yet");
  at(100, 300); assert.deepEqual(later(), []);
  fake.shared[KEY_MENU] = "m1"; at(700, 300); assert.deepEqual(later(), [], "its menu is open: the pointer may be on that");
  at(100, 300); fake.shared[KEY_MENU] = null; assert.deepEqual(later(), [], "still over the sidebar");
  fake.shared[KEY_MENU] = "m1"; at(700, 300); fake.shared[KEY_MENU] = null; assert.deepEqual(later(), ["peek"]);
});
