import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { setLang } from "../../core/i18n.js";
import { WinBar } from "../../mods/loomr/winbar.js";
import { SideView } from "../../mods/loomr/side.js";
import { ChatView, ROW_STEP } from "../../mods/loomr/chat.js";
import { spaceItems } from "../../mods/loomr/menu.js";
import { terminalTakes } from "../../mods/loomr/keys.js";
import { realCodeBoxes } from "../../mods/loomr/mdblocks.js";
import { CODE_MARGIN } from "../../mods/loomr/metrics.js";
import { openPictureOnWindows } from "../../mods/loomr/sidecar.js";
import { KEY_SCREEN, KEY_SIDEBAR } from "../../mods/loomr/state.js";

const windows = { platform: "windows", titlebar: "none", buttons: true, maximized: false, fullscreen: false, active: true, visible: true };
const mac = { ...windows, platform: "macos", buttons: false };
beforeEach(() => { reset(); setLang("en"); fake.window = windows; fake.spaces = [space()]; fake.agents = [agent("t1", "idle", { tab_name: "api" })]; });
const cxs = () => ({ ...fakeCx(), stop_propagation() {} });

test("the title bar opens a hidden sidebar whatever is shown below it, and says the chord that works there", () => {
  fake.shared[KEY_SIDEBAR] = true;
  assert.equal(byId(new WinBar(cxs()).render(), "win-side"), null);
  fake.shared[KEY_SIDEBAR] = false; fake.shared[KEY_SCREEN] = "tab";
  const b = byId(new WinBar(cxs()).render(), "win-side");
  assert.match(String(b._a.tooltip), /Ctrl\+Shift\+B/);
  b._h.on_click({}, cxs());
  assert.deepEqual(log.run.at(-1), ["layout.show", { id: "sidebar" }]);
});

test("a terminal that has the keyboard gets Ctrl+B, Ctrl+F and Ctrl+G; the chat and a key of one's own do not lose theirs", async () => {
  const keys = (o) => { fake.readText = () => JSON.stringify({ "layout:loomr-mine": o }); };
  fake.shared.layout = "loomr-mine"; keys({ "ctrl-b": "loomr.sidebar", "ctrl-f": "loomr.find", "ctrl-g": "loomr.find-next" });
  fake.focused = { terminal: "t1", pane: "p1", shown: null };
  fake.shared[KEY_SCREEN] = "chat";
  assert.equal(await terminalTakes("sidebar"), false, "the chat is shown over the pane");
  fake.shared[KEY_SCREEN] = "tab";
  for (const [c, k] of [["sidebar", "ctrl-b"], ["find", "ctrl-f"], ["find-next", "ctrl-g"]]) { assert.equal(await terminalTakes(c), true); assert.deepEqual(log.run.at(-1), ["terminal.send_key", { keys: k, terminal: "t1" }]); }
  assert.equal(await terminalTakes("settings"), false);
  keys({ f8: "loomr.sidebar" });
  assert.equal(await terminalTakes("sidebar"), false, "another chord is the person's own");
  fake.shared[KEY_SCREEN] = "chat"; fake.focused = { terminal: "t1", pane: null, shown: null }; keys({ "ctrl-b": "loomr.sidebar" });
  assert.equal(await terminalTakes("sidebar"), true, "the agent's terminal in a window");
  fake.window = mac;
  assert.equal(await terminalTakes("sidebar"), false);
});

test("a measured height replaces the guess both ways, in steps no display scale cuts", async () => {
  const cx = fakeCx(), v = new ChatView(cx), row = { id: "a", k: "assistant", text: "## one\n\n## two\n\n## three\n\nend" };
  v.width = 800;
  const f = v.feed(); f.loaded = true; f.path = "/log"; f.rows = [row];
  const guess = v.height(row);
  assert.equal(guess % ROW_STEP, 0);
  const key = v.realKey(row); v.real.set(row, { key, at: 0 });
  v.measured(row, key, guess + 9, cx);
  assert.equal(v.height(row), guess + 12);
  v.measured(row, key, guess - 30, cx);
  assert.equal(v.height(row), guess + 12, "a shorter one waits until it has stood");
  for (const f of cx.next.splice(0)) f(cx);
  assert.equal(v.height(row), Math.ceil((guess - 30) / ROW_STEP) * ROW_STEP);
  v.measured(row, key, 20, cx);
  assert.ok(v.height(row) > 100, "text not laid out yet is no height");
});

test("code boxes from the drawn heights of the blocks", () => {
  const text = "a\n\n```js\none\n```\nb\n\n```\ntwo\n```";
  assert.equal(realCodeBoxes(text, [30, 60]), null);
  const [a, b] = realCodeBoxes(text, [30, 60, 40, 70]);
  assert.deepEqual([a.top, a.bottom, a.text], [30 + CODE_MARGIN, 90 - CODE_MARGIN, "one"]);
  assert.deepEqual([b.top, b.bottom, b.text], [130 + CODE_MARGIN, 200 - CODE_MARGIN, "two"]);
});

test("a picture opens by its own path and nothing else does", async () => {
  const ran = [], run = async (c, a) => { ran.push([c, a]); return { code: 0 }; };
  assert.deepEqual(await openPictureOnWindows("E:/图 片 & calc (1)/a & b.png", run), { path: "E:\\图 片 & calc (1)\\a & b.png" });
  assert.deepEqual(ran, [["rundll32.exe", ["url.dll,FileProtocolHandler", "E:\\图 片 & calc (1)\\a & b.png"]]]);
  for (const bad of ["C:/Windows/System32/calc.exe", "\\\\host\\share\\a.png", "https://x.test/a.png", "a.png", 'E:/a.png" & calc', "E:/a.png.lnk", "E:/a.svg", null]) assert.ok((await openPictureOnWindows(bad, run)).why, String(bad));
  assert.equal(ran.length, 1);
});

test("tabs drag among their own; a tab put away comes back from the workspace's menu", () => {
  const tab = (id, index, o = {}) => ({ id, index, name: String(index), named: false, active: index === 1, settled: false, panes: 1, status: null, ...o });
  fake.agents = []; fake.shared[KEY_SIDEBAR] = true;
  fake.spaces = [space("sp1", { index: 1, name: "app", tabs: [tab("a", 1), tab("b", 2), tab("c", 3, { settled: true })] })];
  const v = new SideView(cxs()), draw = () => v.render(cxs()), at = (dy) => ({ position: { x: 60, y: 100 + dy }, local_position: { x: 9, y: dy }, bounds: { height: 30 } });
  let el = draw();
  byId(el, "side-tab-a")._h.on_mouse_down(at(0), cxs());
  byId(el, "side-tab-b")._h.on_mouse_move(at(28), cxs());
  el = draw();
  assert.ok(byId(byId(el, "side-tab-b"), "tab-drop-line"));
  byId(el, "spaces")._h.on_mouse_up(at(28), cxs());
  assert.deepEqual(log.run.at(-1), ["tab.move", { id: "a", index: 2 }]);
  assert.equal(byId(draw(), "tab-drop-line"), null);
  const back = spaceItems(fake.spaces[0]).at(-1);
  assert.deepEqual([back.cmd, back.args], ["tab.unsettle", { id: "c" }]);
  assert.match(back.label, /3/);
});

test("a window reopened on the terminal with its sidebar folded goes back to the chat when a Lead starts there: only the title bar is there to see it", () => {
  const cx = fakeCx(), tab = { id: "b1", active: true }; fake.window = { ...fake.window, platform: "windows" };
  fake.spaces = [{ id: "s1", active: true, tabs: [tab] }]; fake.panes = [{ tab: "b1", terminal: "t1" }]; fake.agents = [];
  fake.shared["loomr.screen"] = "tab"; new WinBar(cx);
  const every = () => cx.timers.filter((t) => t.ms === 2700).forEach((t) => t.f(cx));
  every(); assert.equal(fake.shared["loomr.screen"], "tab");
  fake.agents = [{ address: "t1", agent: "pi", status: "idle", tab: "b1", space: "s1" }];
  every(); assert.equal(fake.shared["loomr.screen"], "chat");
});
