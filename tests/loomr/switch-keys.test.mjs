import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { ChatView } from "../../mods/loomr/chat.js";
import { screenFor, showAgent, showSettings, KEY_ASKED, KEY_SCREEN, KEY_SETTINGS, KEY_TERM } from "../../mods/loomr/state.js";
import { byId } from "./stub/ui.mjs";
import { openMenu, MenuView } from "../../mods/loomr/menu.js";
import { SettingsView } from "../../mods/loomr/settings.js";
import { openTerminal } from "../../mods/loomr/terminal.js";
import { forgetScreen, syncScreen } from "../../mods/loomr/top.js";
import { toggleResources } from "../../mods/loomr/resources.js";
import { startLead } from "../../mods/loomr/starts.js";

beforeEach(() => { reset(); fake.spaces = [space("sp1")]; fake.agents = [agent("t1", "idle"), agent("t2", "idle")]; });
async function view() {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  let n = 0; v.composer.input.focus = () => { n++; };
  const later = () => cx.timers.splice(0).filter((x) => x.once).forEach((x) => x.f(cx));
  return { cx, v, later, count: () => n };
}

test("a switch the person made gives the keys to the reply box, once", async () => {
  const { cx, v, later, count } = await view();
  showAgent("t2"); v.follows(cx); later(); assert.equal(count(), 1);
  v.follows(cx); later(); assert.equal(count(), 1);
});

test("the keys stay where they are: a switch nobody asked for, an old one, a card that waits, find open", async () => {
  const { cx, v, later, count } = await view();
  v.follows(cx); later();
  fake.shared[KEY_ASKED] = Date.now() - 60_000; v.follows(cx); later();
  showAgent("t1"); v.cards.byAgent.set("t1", { card: { kind: "approval", request: "r" } }); v.address = "t1"; v.follows(cx); later();
  v.cards.byAgent.clear(); v.findBar.on = true; fake.shared[KEY_ASKED] = Date.now(); v.follows(cx); later();
  assert.equal(count(), 0);
});

test("a switch by a shortcut, which only Herdr hears of, gives the keys to the reply box too", async () => {
  const { cx, v, later, count } = await view();
  v.follows(cx); later(); assert.equal(count(), 0);
  fake.spaces = [space("sp1", { active: false }), space("sp2")]; fake.agents = [agent("t3", "idle", { space: "sp2" })];
  v.follows(cx); later(); assert.equal(count(), 1);
  v.follows(cx); later(); assert.equal(count(), 1);
});

test("a shortcut never takes the keys from a terminal: one in a window, or panes beside the chat", async () => {
  const { cx, v, later, count } = await view();
  v.follows(cx); later();
  fake.shared[KEY_TERM] = "o1"; fake.focused = { terminal: "t9", pane: null }; v.follows(cx);
  fake.focused = { terminal: "t2", pane: "p2" };
  fake.spaces = [space("sp1", { active: false }), space("sp2")]; v.follows(cx); later();
  assert.deepEqual([count(), log.run], [0, []]);
  fake.shared[KEY_TERM] = null; fake.focused = null; fake.layout = { id: "screen", type: "row", children: [] };
  fake.spaces = [space("sp1"), space("sp2", { active: false })]; v.follows(cx); later();
  assert.equal(count(), 0);
});

test("Escape in the chat closes the terminal window over it; with the keys in that terminal it stays the program's", async () => {
  const { cx, v } = await view();
  const esc = () => { let stopped = false; v.render(cx)._h.on_key_down({ key: "escape" }, { ...cx, stop_propagation() { stopped = true; } }); return stopped; };
  assert.equal(esc(), false);
  openTerminal(fake.agents[0]);
  fake.focused = { terminal: "t1", pane: null }; assert.equal(esc(), false); assert.ok(fake.shared[KEY_TERM]);
  fake.focused = null; assert.equal(esc(), true); assert.equal(fake.shared[KEY_TERM], null); assert.deepEqual(log.closed, ["o1"]);
});

test("closing the resources window gives the keys back to the reply box", () => {
  toggleResources(); fake.shared[KEY_ASKED] = 0;
  toggleResources();
  assert.ok(fake.shared[KEY_ASKED] > 0);
});

test("a menu or Settings closed with Escape gives the keys back: to the reply box, or to the pane that had them; Herdr has no way to give them to a terminal in a window", () => {
  const shut = (View, spec) => { fake.props = { ...spec.props, overlay: "o1" }; const v = new View(fakeCx()); fake.shared[KEY_ASKED] = 0; log.run = []; v.close(fakeCx()); return [fake.shared[KEY_ASKED] > 0, log.run]; };
  const open = (f) => { f(); return log.overlays.at(-1); }, menu = () => openMenu([{ label: "Copy", act: "copy" }]);
  assert.deepEqual(shut(MenuView, open(menu)), [true, []]);
  fake.focused = { terminal: "t9", pane: null };
  assert.deepEqual(shut(MenuView, open(menu)), [false, []]);
  fake.focused = { terminal: "t9", pane: "p9" }; fake.shared[KEY_SCREEN] = "tab";
  assert.deepEqual(shut(MenuView, open(menu)), [false, [["pane.focus", { terminal: "t9" }]]]);
  assert.deepEqual(shut(SettingsView, open(showSettings)), [false, [["pane.focus", { terminal: "t9" }]]]);
  fake.focused = null; assert.deepEqual(shut(SettingsView, open(showSettings)), [true, []]);
  fake.shared[KEY_SETTINGS] = "o7"; assert.deepEqual(shut(MenuView, open(menu)), [false, []], "a list over Settings leaves the keys to Settings");
});

test("a menu row that goes somewhere keeps the keys it took", () => {
  fake.props = { view: "menu", items: [{ label: "Rename", act: "rename-lead", args: { id: "t1" } }], overlay: "o1" };
  const v = new MenuView(fakeCx()); byId(v.render(fakeCx()), "menu-0")._h.on_click({}, fakeCx());
  fake.shared[KEY_ASKED] = 0; v.close(fakeCx());
  assert.equal(fake.shared[KEY_ASKED], 0);
});

test("a shortcut out of a workspace that is only a terminal: the chat was off screen and saw nothing, so the title bar gives it the keys", () => {
  const tab = (id) => ({ id, index: 1, name: "1", active: true, panes: 1, settled: false }), owner = {};
  forgetScreen(); fake.agents = [agent("t1", "idle", { space: "sp1", tab: "a" })];
  fake.spaces = [space("sp1", { active: false }), space("sp2", { tabs: [tab("b")] })];
  syncScreen(owner); assert.equal(fake.shared[KEY_SCREEN], "tab"); assert.ok(!fake.shared[KEY_ASKED]);
  fake.agents.push(agent("t2", "idle", { space: "sp2", tab: "b" })); syncScreen(owner);
  assert.equal(fake.shared[KEY_SCREEN], "chat"); assert.ok(!fake.shared[KEY_ASKED], "an agent that starts in the terminal takes no keys");
  fake.agents.pop(); syncScreen(owner);
  fake.spaces = [space("sp1", { tabs: [tab("a")] }), space("sp2", { active: false })]; syncScreen(owner);
  assert.equal(fake.shared[KEY_SCREEN], "chat"); assert.ok(fake.shared[KEY_ASKED] > 0);
});

test("a Lead that is starting has its reply box and the keys at once; what is typed stays when the agent comes up, and nothing is sent before", async () => {
  const { cx, v, later, count } = await view(), tab = { id: "n1", index: 1, name: "1", active: true, panes: 1, settled: false };
  fake.agents = []; fake.spaces = [space("sp1", { tabs: [tab] })]; fake.panes = [{ tab: "n1", terminal: "t5" }]; fake.terminals = [{ address: "t5", state: "live" }];
  fake.shared["loomr.lead.starts"] = [{ id: "s", at: Date.now(), agent: "pi", folder: "/w/app", known: ["t1"], address: null, up: false, failed: null }];
  assert.equal(screenFor(tab), "chat", "before its terminal has a name");
  assert.ok(byId(v.render(cx), "composer")); later(); assert.ok(count() > 0);
  v.composer.input.set_value("early"); v.composer.typed = ["", "early"]; await v.composer.submit(cx);
  assert.equal(v.composer.input.value(), "early"); assert.match(log.notify.at(-1).body, /starting/);
  fake.agents = [agent("t5", "idle", { tab: "n1" })]; v.render(cx);
  assert.equal(v.composer.input.value(), "early"); assert.equal(v.composer.address, "t5");
  fake.agents = []; fake.shared["loomr.lead.starts"][0].failed = { code: 1, said: "" }; assert.equal(byId(v.render(cx), "composer"), null);
});

test("Escape in the chat asks the panel that slid out to close", async () => {
  const { cx, v } = await view(); fake.shared["loomr.panel.peek"] = "o3";
  v.render(cx)._h.on_key_down({ key: "escape" }, { ...cx, stop_propagation() {} });
  assert.ok(fake.shared["loomr.panel.escape"] > 0); assert.equal(log.closed?.length ?? 0, 0);
});

test("starting a Lead turns to the chat at once: the bare terminal it starts in would swallow what is typed", () => {
  fake.shared[KEY_SCREEN] = "tab"; startLead({ folder: "/w/app", agent: "pi" });
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "chat" }]); assert.ok(fake.shared[KEY_ASKED] > 0);
});
