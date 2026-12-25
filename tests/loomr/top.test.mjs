import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fake, log, reset, overlayProps } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { SideView } from "../../mods/loomr/side.js";
import { command, syncScreen, BAR_H } from "../../mods/loomr/top.js";
import * as T from "../../mods/loomr/top.js";
import { showSpace } from "../../mods/loomr/state.js";
import { act as menuAct } from "../../mods/loomr/menu.js";
import { KEY_AGENT, loadSidebar, sidebarShown, currentAgent } from "../../mods/loomr/state.js";
import { MOTION } from "../../core/design.js";
import { TermBar } from "../../mods/loomr/termbar.js";

const tab = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: null, panes: 1, zoomed: false, settled: false, settled_at: null, changed_at: null, working_since: null, ...extra });

beforeEach(() => {
  reset();
  fake.spaces = [space("sp1", { tabs: [tab("tb-t1", 1, { active: true, status: "working", name: "api", named: true }), tab("tb-t2", 2, { status: "done" }),
    tab("tb-t3", 3, { status: "blocked" }), tab("tb-sh", 4), tab("tb-gone", 5, { settled: true })] })];
  fake.agents = [agent("t1", "working", { tab_name: "api" }), agent("t2", "done"), agent("t3", "blocked", { codex: true, app: "codex", program: { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: true, agent: true } }),
    agent("t9", "idle", { space: "sp2" })];
  fake.layout = { id: "root", traffic_lights: [18, 22], children: [{ id: "sidebar", hidden: false }, { id: "screen", active: "chat" }] };
});

test("BAR_H is 0 and sidebar lists one vertical row per tab of the shown space", () => {
  assert.equal(BAR_H, 0);
  const el = new SideView(fakeCx()).render(fakeCx());
  assert.ok(byId(el, "side-tab-tb-t1") && byId(el, "side-tab-tb-t2") && byId(el, "side-tab-tb-t3") && byId(el, "side-tab-tb-sh"));
  assert.equal(byId(el, "side-tab-tb-gone"), null, "a settled tab is omitted");
  assert.match(textOf(byId(el, "side-tab-tb-t1")), /api/);
  assert.equal(textOf(byId(el, "side-tab-tb-t2")), "claude · t2");
  assert.equal(textOf(byId(el, "side-tab-tb-t3")), "codex · t3 1", "it waits for the human");
  assert.equal(textOf(byId(el, "side-tab-tb-sh")), "shell · tab 4");
});

test("no Lead here: every tab sits right under its workspace, no Sessions header", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  assert.deepEqual(byId(el, "side-tabs").kids.map((k) => k._a.id), ["side-tab-tb-t1", "side-tab-tb-t2", "side-tab-tb-t3", "side-tab-tb-sh"]);
  assert.equal(byId(el, "side-tab-new"), null, "no inner Tabs + header: the top New tab row stays");
  assert.ok(byId(el, "side-new"));
  assert.doesNotMatch(textOf(el), /\bTabs\b|Sessions/);
});

test("status marks in sidebar tabs: spinner while working, check when done, dot when blocked, ring when idle", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  const mark = (id) => byId(el, id).kids[0].kids[0];
  assert.ok(mark("side-tab-tb-t1").tag === "svg" && mark("side-tab-tb-t1")._a.path.endsWith("spinner.svg") && mark("side-tab-tb-t1")._a.spin === 900);
  assert.ok(mark("side-tab-tb-t2").tag === "svg" && mark("side-tab-tb-t2")._a.path.endsWith("check.svg"));
  assert.ok(mark("side-tab-tb-t3").tag === "div" && mark("side-tab-tb-t3")._a.bg === "#blocked");
  assert.ok(mark("side-tab-tb-sh").tag === "div" && mark("side-tab-tb-sh")._a.border_color === "#dim");
});

test("a click on a sidebar tab selects it: chat for an agent tab, terminals for a shell tab", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  byId(el, "side-tab-tb-t2")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-t2" }], ["layout.select", { stack: "screen", child: "chat" }]]);
  log.run = [];
  byId(el, "side-tab-tb-sh")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-sh" }], ["layout.select", { stack: "screen", child: "tab" }]]);
});

test("syncScreen syncs agent order and follows the shown tab when it changes", () => {
  const owner = {};
  syncScreen(owner);
  assert.deepEqual(log.order, ["t1", "t2", "t3"]);
  assert.deepEqual(log.run, [["layout.select", { stack: "screen", child: "chat" }]]);
  log.run = [];
  syncScreen(owner);
  assert.deepEqual(log.run, []);
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  syncScreen(owner);
  assert.deepEqual(log.run, [["layout.select", { stack: "screen", child: "tab" }]]);
  fake.agents.push(agent("t5", "idle", { tab: "tb-sh" }));
  syncScreen(owner);
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "chat" }]);
});

test("on Windows a change of tab is answered once for all who watch it: what the person picks after it is never undone by another's later look", () => {
  const was = fake.window; fake.window = { ...was, platform: "windows" }; T.forgetScreen?.();
  const shell = (on) => fake.spaces[0].tabs.forEach((x) => { x.active = on ? x.id === "tb-sh" : x.id === "tb-t1"; });
  const screen = () => { const l = log.run.filter(([c]) => c === "layout.select").map(([, a]) => a.child); log.run = []; return l; };
  try {
    const side = {}, chat = {}, bar = {};
    shell(true); for (const o of [side, chat, bar]) syncScreen(o);
    assert.equal(screen().at(-1), "tab");
    shell(false); syncScreen(side);
    assert.deepEqual(screen(), ["chat"]);
    menuAct({ act: "panes" });
    assert.deepEqual(screen(), ["tab"]);
    for (const o of [chat, bar, side, bar]) syncScreen(o);
    assert.deepEqual(screen(), [], "the title bar's late look leaves the panes there");
    shell(true); syncScreen(bar); assert.deepEqual(screen(), ["tab"]);
    shell(false); menuAct({ act: "panes" }); screen();
    for (const o of [bar, side, chat]) syncScreen(o);
    assert.deepEqual(screen(), [], "picked before anybody looked");
    const again = {}; syncScreen(again);
    assert.deepEqual(screen(), ["tab"], "a view that comes back shows what was picked");
    shell(true); syncScreen(bar); shell(false); syncScreen(bar);
    assert.deepEqual(screen(), ["tab", "chat"], "the next visit starts with the chat again");
    fake.agents = fake.agents.filter((a) => a.tab !== "tb-t1"); syncScreen(bar);
    assert.deepEqual(screen(), ["tab"]);
    fake.agents.push(agent("t1", "idle", { tab: "tb-t1" })); syncScreen(bar);
    assert.deepEqual(screen(), ["chat"], "a Lead that starts brings the chat, with nobody but the title bar there");
  } finally { fake.window = was; T.forgetScreen?.(); }
});

test("a click on a workspace's name shows its terminal when it has no agent", () => {
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  showSpace(fake.spaces[0].id);
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "tab" }]);
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-t1"; });
  showSpace(fake.spaces[0].id);
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "chat" }]);
});

test("key commands: move tab, open terminal, toggle sidebar", () => {
  command("move-right");
  assert.deepEqual(log.run.at(-1), ["tab.move", { id: "tb-t1", index: 2 }]);
  log.run = [];
  command("move-left");
  assert.deepEqual(log.run, [], "the first tab cannot move left");
  command("terminal");
  assert.deepEqual(log.overlays.at(-1).layout.children[1].content, { terminal: "t1" });
});

test("sidebar defaults to visible and reads saved loomr layout state", async () => {
  await loadSidebar();
  assert.equal(sidebarShown(), true);
  reset();
  fake.readText = (p) => (p.endsWith("/layouts/.state/loomr.json") ? JSON.stringify({ nodes: { sidebar: { hidden: true } } }) : null);
  await loadSidebar();
  assert.equal(sidebarShown(), false);
  fake.readText = null;
});

test("no tabs: folded until opened, then a plain note, and the top New tab row stays", () => {
  fake.agents = []; fake.spaces[0].tabs = [];
  let el = new SideView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "side-tabs"), null);
  byId(el, "space-sp1-fold")._h.on_click({}, fakeCx());
  el = new SideView(fakeCx()).render(fakeCx());
  assert.match(textOf(el), /No tabs in this space/);
  assert.ok(byId(el, "side-new"));
});

test("no inline × on sidebar rows, shown or hovered; closing a tab stays in its right-click menu", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  for (const id of ["tb-t1", "tb-t2", "tb-t3", "tb-sh"]) {
    assert.equal(byId(el, `side-close-${id}`), null);
    assert.equal(byId(el, `side-tab-${id}`)._h.on_hover, undefined, "no hover state to re-render for");
    assert.doesNotMatch(textOf(byId(el, `side-tab-${id}`)), /×/);
  }
  byId(el, "side-tab-tb-t1")._h.on_mouse_down_right({}, { stop_propagation() {} });
  assert.ok(overlayProps(log.overlays.at(-1)).items.some((i) => i.label === "Close tab" && i.cmd === "tab.close" && i.args.id === "tb-t1"));
  assert.deepEqual(log.run, [], "the right-click alone closes nothing");
});

test("the chat shows an agent of the shown tab, none for a shell tab", () => {
  fake.shared[KEY_AGENT] = "t2";
  assert.equal(currentAgent().address, "t1", "a pick in another tab is ignored");
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  assert.equal(currentAgent(), null);
});

test("Terminal opens the agent's own terminal in a window with a Close bar", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  byId(el, "terminal")._h.on_click({}, fakeCx());
  const o = log.overlays.at(-1);
  assert.equal(o.kind, "window"); assert.equal(o.key, "flockbook-terminal");
  assert.deepEqual(o.layout.children[1].content, { terminal: "t1" });
  assert.deepEqual(o.layout.children[0].content.props, { view: "termbar", terminal: "t1", name: "api" });
  fake.props = { view: "termbar", name: "api", overlay: "o9" };
  const bar = new TermBar(fakeCx()).render(fakeCx());
  assert.match(textOf(bar), /api.*Terminal/);
  assert.equal(o.frame, "none"); assert.equal(o.layout.radius, 16);
  assert.ok(byId(bar, "term-close"));
});

test("ctrl-` / Terminal toggles: a second press closes the window; Close forgets it", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  byId(el, "terminal")._h.on_click({}, fakeCx());
  assert.equal(log.overlays.length, 1); assert.equal(fake.shared["flockbook.terminal"], "o1");
  byId(el, "terminal")._h.on_click({}, fakeCx());
  assert.equal(log.overlays.length, 1); assert.deepEqual(log.closed, ["o1"]);
  assert.equal(fake.shared["flockbook.terminal"], null);
  byId(el, "terminal")._h.on_click({}, fakeCx());
  fake.props = { view: "termbar", name: "api", overlay: "o1" };
  byId(new TermBar(fakeCx()).render(fakeCx()), "term-close")._h.on_click({}, fakeCx());
  assert.equal(fake.shared["flockbook.terminal"], null);
});

test("a tab with no agent: Terminal and ctrl-` open its focused terminal, else its first", () => {
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  const zsh = { key: "zsh", name: "zsh", icon: "icons/zsh.svg", tint: true, agent: false, shell: true };
  const pane = (p, terminal, focused) => ({ pane: p, terminal, tab: "tb-sh", title: "", cwd: "/w/app", branch: "main", status: null, app: null, program: zsh, focused, zoomed: false, movable: true });
  fake.panes = [{ pane: "p-m", terminal: null, mod: "loomr", tab: "tb-sh", title: "Loomr", focused: false },
    pane("p-s1", "s1", false), pane("p-s2", "s2", true), { ...pane("p-x", "t1", true), tab: "tb-t1" }];
  const el = new SideView(fakeCx()).render(fakeCx());
  assert.ok(byId(el, "terminal"));
  byId(el, "terminal")._h.on_click({}, fakeCx());
  assert.deepEqual(log.overlays.at(-1).layout.children[1].content, { terminal: "s2" });
  fake.shared["flockbook.terminal"] = null;
  command("terminal");
  assert.deepEqual(log.overlays.at(-1).layout.children[1].content, { terminal: "s2" });
  fake.shared["flockbook.terminal"] = null;
  fake.panes[2].focused = false;
  command("terminal");
  assert.deepEqual(log.overlays.at(-1).layout.children[1].content, { terminal: "s1" });
});

test("the spinner: one turn per 900 ms, a short arc over a faint ring", () => {
  assert.ok(MOTION.spin >= 900 && MOTION.spin <= 1000, String(MOTION.spin));
  const svg = readFileSync(new URL("../../mods/loomr/icons/spinner.svg", import.meta.url), "utf8");
  const ring = /<circle[^>]*r="([\d.]+)"[^>]*stroke-opacity="([\d.]+)"/.exec(svg);
  assert.ok(ring && Number(ring[2]) <= 0.4, "a faint full ring");
  const arc = /<path d="M([\d.]+) ([\d.]+)a([\d.]+) ([\d.]+) 0 0 1 ([\d.-]+) ([\d.-]+)"/.exec(svg);
  assert.ok(arc, svg);
  assert.equal(arc[3], ring[1]);
});
