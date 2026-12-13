// Lead mode: the sidebar's switch that keeps only the workspaces with a live Lead, and in them the Leads and their workers.
// The same rule as the web rail (web/src/rail.js orchOnly).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { KEY_ORCH_MODE, KEY_FOLDED, KEY_SESSIONS } from "../../mods/loomr/loomr.js";
import { shellLike } from "../../mods/loomr/pure.js";
import { SideView } from "../../mods/loomr/side.js";
import { KEY_AGENT } from "../../mods/loomr/state.js";

const tb = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: "idle", panes: 1, settled: false, ...extra });
// naw (shown): Lead o1 with worker w1 in its space, worker w2 in the sibling worktree wt, a shell under it, and a lone
// session. wt: only that worker. red: a lone agent that asks something. rb (not shown): Lead o2 with a worker. sh: a shell.
beforeEach(() => {
  reset();
  fake.spaces = [
    space("naw", { index: 1, name: "nawaban", tabs: [tb("n1", 1, { active: true }), tb("n2", 2), tb("n3", 3)] }),
    space("wt", { index: 2, name: "nawaban-wt", active: false, tabs: [tb("w1", 1, { active: true })] }),
    space("red", { index: 3, name: "red", active: false, tabs: [tb("r1", 1, { active: true, status: "blocked" })] }),
    space("rb", { index: 4, name: "roubao", active: false, tabs: [tb("b1", 1, { active: true }), tb("b2", 2), tb("b3", 3)] }),
    space("sh", { index: 5, name: "scratch", active: false, tabs: [tb("s1", 1, { active: true, status: null })] }),
  ];
  fake.agents = [
    agent("hc:o1", "idle", { space: "naw", tab: "n1" }), agent("hc:w1", "working", { space: "naw", tab: "n2" }), agent("hc:solo", "idle", { space: "naw", tab: "n3" }),
    agent("hc:w2", "working", { space: "wt", tab: "w1" }), agent("hc:ask", "blocked", { space: "red", tab: "r1" }),
    agent("hc:o2", "idle", { space: "rb", tab: "b1" }), agent("hc:w3", "idle", { space: "rb", tab: "b2" }), agent("hc:solo2", "idle", { space: "rb", tab: "b3" }),
  ];
  const term = (address, parent = null, extra = {}) => ({ address, parent, agent: "claude-code", state: "live", ...extra });
  fake.terminals = [term("o1"), term("w1", "o1", { name: "fix-login" }), term("w2", "o1", { name: "docs-pass" }), term("sh1", "o1", { agent: "zsh", name: "tail-log" }),
    term("solo"), term("ask"), term("o2"), term("w3", "o2", { name: "catalog" }), term("solo2")];
});

const render = () => new SideView(fakeCx()).render(fakeCx());
const click = (id) => { const cx = { ...fakeCx(), stop_propagation() {} }; byId(render(), id)._h.on_click({}, cx); };
// Every workspace, tab, agent and section row on screen, top to bottom.
const ROW = /^(space-(?!new$|name-|drop-)|side-tab-|side-agent-|side-sessions$)/;
function rows(el = render()) {
  const out = [];
  const walk = (e) => { if (!e || typeof e !== "object") return; const id = e._a?.id;
    if (typeof id === "string" && ROW.test(id) && !/-(fold|tree|line|rail|bend)(-\d+)?$/.test(id)) out.push(id);
    (e.kids ?? []).forEach(walk); };
  walk(el);
  return out;
}
const FULL = ["space-naw", "side-tab-n1", "side-tab-n2", "side-agent-w2", "side-agent-sh1", "side-sessions", "side-tab-n3", "space-wt", "space-red", "space-rb", "space-sh"];
const NARROW = ["space-naw", "side-tab-n1", "side-tab-n2", "side-agent-w2", "space-rb", "side-tab-b1", "side-tab-b2"];

test("off by default: the switch is there, quiet, and every workspace shows", () => {
  const el = render();
  assert.equal(fake.shared[KEY_ORCH_MODE], undefined);
  assert.equal(textOf(byId(el, "side-orch-mode")), "Lead");
  assert.equal(byId(el, "side-orch-mode")._a.bg, "#chrome");
  assert.deepEqual(rows(el), FULL);
});

test("on: only workspaces with a live Lead, each with its Lead and workers; no sessions, shells or red-dot strangers", () => {
  click("side-orch-mode");
  const el = render();
  assert.equal(fake.shared[KEY_ORCH_MODE], true);
  assert.equal(byId(el, "side-orch-mode")._a.bg, "#selected");
  assert.deepEqual(rows(el), NARROW);
  assert.equal(byId(el, "side-no-orch"), null);
  assert.match(textOf(byId(el, "side-agent-w2")), /docs-pass/, "a worker in a sibling worktree stays under its Lead");
  assert.deepEqual(log.run, [], "a switch of what is drawn: nothing is selected or closed");
});

test("it is kept in shared(), which outlives a restart: a new view, docked or peeking, starts narrowed", () => {
  fake.shared[KEY_ORCH_MODE] = true;
  assert.deepEqual(rows(), NARROW);
  fake.props = { peek: true, overlay: "o9" };
  assert.deepEqual(rows(), NARROW);
});

test("off again: the whole directory is back, with the folds it had", () => {
  fake.shared[KEY_SESSIONS] = true; fake.shared[KEY_FOLDED] = [];
  const before = rows();
  click("side-orch-mode"); assert.deepEqual(rows(), NARROW);
  click("side-orch-mode");
  assert.equal(fake.shared[KEY_ORCH_MODE], false);
  assert.deepEqual(rows(), before);
  assert.deepEqual([fake.shared[KEY_SESSIONS], fake.shared[KEY_FOLDED]], [true, []]);
});

test("no live Lead: one quiet line and a way back to everything", () => {
  fake.terminals = fake.terminals.map((k) => ({ ...k, parent: null }));   // no one leads anyone
  assert.equal(byId(render(), "side-no-orch"), null, "never in the full directory");
  click("side-orch-mode");
  assert.deepEqual(rows(), []);
  assert.equal(textOf(byId(render(), "side-no-orch")), "No live Lead Show all workspaces");
  click("side-show-all");
  assert.equal(fake.shared[KEY_ORCH_MODE], false);
  assert.equal(rows().filter((r) => r.startsWith("space-")).length, 5);
});

test("a Lead whose workers all ended, or that ended itself, takes its workspace away", () => {
  fake.shared[KEY_ORCH_MODE] = true;
  fake.terminals = fake.terminals.map((k) => (k.address === "w3" ? { ...k, state: "exited" } : k));
  assert.ok(!rows().includes("space-rb"));
  fake.terminals = fake.terminals.map((k) => (k.address === "o1" ? { ...k, state: "exited" } : k));
  assert.deepEqual(rows(), []);
});

test("rows of a workspace that is not shown open in it: its space first, then the tab; none is drawn as the current one", () => {
  fake.shared[KEY_ORCH_MODE] = true;
  const el = render();
  assert.equal(byId(el, "side-tab-n1")._a.bg, "#selected");
  assert.equal(byId(el, "side-tab-b1")._a.bg, undefined, "active in its own space, but that space is not shown");
  log.run = [];
  click("side-tab-b2");
  assert.deepEqual(log.run.slice(0, 2), [["space.select", { id: "rb" }], ["tab.select", { id: "b2" }]]);
  assert.equal(fake.shared[KEY_AGENT], null);
  log.run = [];
  click("side-tab-n2");
  assert.deepEqual(log.run[0], ["tab.select", { id: "n2" }], "the shown space is not selected again");
});

test("dragging a workspace in Lead mode moves it to the real place of the row it lands on", () => {
  fake.shared[KEY_ORCH_MODE] = true;
  const ev = (y, dy) => ({ position: { x: 60, y }, local_position: { x: 50, y: dy }, bounds: { x: 8, y: y - dy, width: 244, height: 34 } });
  const cx = { ...fakeCx(), stop_propagation() {} };
  let el = render();
  byId(el, "space-naw")._h.on_mouse_down(ev(210, 10), cx);
  byId(el, "space-rb")._h.on_mouse_move(ev(330, 25), cx);
  el = render();
  byId(el, "spaces")._h.on_mouse_up(ev(330, 25), cx);
  assert.deepEqual(log.run, [["space.move", { id: "naw", index: 4 }]]);
});

test("shellLike: a shell or a plain program, never an agent", () => {
  assert.deepEqual([shellLike(null, { agent: "zsh" }), shellLike(null, null), shellLike({ program: { key: "fish" } }, null)], [true, true, true]);
  assert.deepEqual([shellLike(null, { agent: "codex" }), shellLike({ program: { key: "claude" } }, null)], [false, false]);
});
