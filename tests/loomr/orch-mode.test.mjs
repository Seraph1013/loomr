// Lead mode: the sidebar's switch that keeps only the workspaces with a live Lead, and in them the Leads and their workers.
// The same rule as the web rail (web/src/rail.js orchOnly).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { KEY_ORCH_MODE, KEY_FOLDED, KEY_SPACES, KEY_LEAD_SPACES } from "../../mods/loomr/loomr.js";
import { shellLike, spaceOpen, pickSpace, buriedNeeds, descendantCounts } from "../../mods/loomr/pure.js";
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
const ROW = /^(space-(?!new$|name-|drop-)|side-tab-|side-agent-|side-sessions(-|$))/;
function rows(el = render()) {
  const out = [];
  const walk = (e) => { if (!e || typeof e !== "object") return; const id = e._a?.id;
    if (typeof id === "string" && ROW.test(id) && !/-(fold|tree|line|rail|bend)(-\d+)?$/.test(id)) out.push(id);
    (e.kids ?? []).forEach(walk); };
  walk(el);
  return out;
}
const FULL = ["space-naw", "side-tab-n1", "side-tab-n2", "side-agent-w2", "side-agent-sh1", "side-sessions", "side-tab-n3",
  "space-wt", "side-sessions-wt", "side-tab-w1", "space-red", "side-sessions-red", "side-tab-r1",
  "space-rb", "side-tab-b1", "side-tab-b2", "side-sessions-rb", "side-tab-b3", "space-sh", "side-sessions-sh", "side-tab-s1"];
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
  click("side-sessions"); click("space-rb-fold");
  const before = rows();
  assert.ok(!before.includes("side-tab-n3") && !before.includes("side-tab-b1"));
  click("side-orch-mode"); assert.deepEqual(rows(), NARROW);
  click("side-orch-mode");
  assert.equal(fake.shared[KEY_ORCH_MODE], false);
  assert.deepEqual(rows(), before);
  assert.deepEqual([fake.shared[KEY_SPACES], fake.shared[KEY_FOLDED]], [{ rb: false }, ["sessions:naw"]]);
});

test("a workspace with live tabs starts open, an empty one folded; each folds on its own, and the choice is kept", () => {
  fake.spaces.push(space("void", { index: 6, name: "void", active: false, tabs: [tb("v1", 1, { settled: true })] }));
  const of = (id, list = rows()) => { const i = list.indexOf(id), rest = list.slice(i + 1), n = rest.findIndex((r) => r.startsWith("space-")); return rest.slice(0, n < 0 ? undefined : n); };
  assert.deepEqual(of("space-rb"), ["side-tab-b1", "side-tab-b2", "side-sessions-rb", "side-tab-b3"], "not shown, yet open");
  assert.equal(byId(render(), "side-tabs-void"), null, "no live tab: folded");
  click("space-rb-fold"); click("space-naw-fold"); click("space-void-fold");
  assert.deepEqual(fake.shared[KEY_SPACES], { rb: false, naw: false, void: true });
  assert.deepEqual([of("space-rb"), of("space-naw")], [[], []], "the shown workspace folds too");
  assert.match(textOf(byId(render(), "side-tabs-void")), /No tabs in this space/);
  assert.deepEqual(log.run, [], "the arrow selects nothing");
  click("space-rb-fold"); click("space-void-fold");
  assert.deepEqual(fake.shared[KEY_SPACES], { naw: false }, "back at the default: nothing to remember");
  assert.deepEqual(rows().filter((r) => r.startsWith("side-tab-b")), ["side-tab-b1", "side-tab-b2", "side-tab-b3"]);
  // The name of a folded workspace goes to it and shows what is in it; that of an open one only goes there.
  click("space-naw");
  assert.deepEqual([fake.shared[KEY_SPACES], log.run[0]], [{}, ["space.select", { id: "naw" }]]);
  click("space-naw");
  assert.deepEqual(fake.shared[KEY_SPACES], {});
});

test("Lead mode folds its workspaces too, and neither mode's folds touch the other's", () => {
  click("space-red-fold"); click("side-orch-mode");
  assert.deepEqual(rows(), NARROW);
  click("space-naw-fold");
  assert.deepEqual(rows(), ["space-naw", "space-rb", "side-tab-b1", "side-tab-b2"]);
  assert.deepEqual([fake.shared[KEY_SPACES], fake.shared[KEY_LEAD_SPACES]], [{ red: false }, { naw: false }]);
  click("side-orch-mode");
  assert.ok(rows().includes("side-tab-n1") && !rows().includes("side-tab-r1"));
  click("side-orch-mode"); click("space-naw-fold");
  assert.deepEqual(rows(), NARROW);
});

const badge = (id, el = render()) => { const b = byId(el, `alert-${id}`); return b ? textOf(b) : null; };
const block = (...ids) => { fake.agents = fake.agents.map((a) => (ids.includes(a.address) ? { ...a, status: "blocked" } : a)); };

test("a blocked row ends in a red !, its workspace carries the count; working and idle rows stay quiet", () => {
  block("hc:w1", "hc:w2");
  const el = render();
  assert.deepEqual(["side-tab-n2", "side-agent-w2", "side-tab-r1"].map((id) => badge(id, el)), ["!", "!", "!"]);
  assert.deepEqual(["side-tab-n1", "side-tab-n3", "side-tab-b1", "side-agent-sh1"].map((id) => badge(id, el)), [null, null, null, null]);
  assert.deepEqual(["naw", "wt", "red", "rb", "sh"].map((id) => badge("space-" + id, el)), ["! 2", "!", "!", null, null]);
  const mark = byId(el, "alert-side-tab-n2");
  assert.deepEqual([mark._a.bg, mark._a.text_color], ["#blocked", "#background"]);
  // On the right: only the fold arrow comes after it.
  assert.equal(byId(el, "side-tab-n2").kids.at(-1), mark);
  click("space-naw-fold");
  assert.equal(badge("space-naw"), "! 2", "folded: the count stays");
  assert.equal(badge("side-tab-n2"), null);
});

test("a fold answers for the blocked rows it hides: a Lead for its workers, Sessions for its tabs", () => {
  block("hc:w1", "hc:w2", "hc:solo");
  assert.deepEqual([badge("side-tab-n1"), badge("sessions-naw")], [null, null], "open: each row says it itself");
  click("side-tab-n1-fold"); click("side-sessions");
  assert.deepEqual([badge("side-tab-n1"), badge("sessions-naw"), badge("space-naw")], ["! 2", "!", "! 3"]);
  block("hc:o1");
  assert.equal(badge("side-tab-n1"), "! 3", "the Lead itself and what it hides");
  click("side-sessions-rb");
  assert.ok(rows().includes("side-sessions-rb") && !rows().includes("side-tab-b3") && !rows().includes("side-tab-n3"), "each workspace folds its own Sessions");
  click("side-sessions");
  assert.ok(rows().includes("side-tab-n3") && !rows().includes("side-tab-b3"));
});

test("a tab's status that covers a blocked worker in it is not counted as the Lead's own", () => {
  fake.agents = fake.agents.map((a) => (a.address === "hc:w1" ? { ...a, status: "blocked", tab: "n1" } : a));
  fake.spaces[0].tabs = fake.spaces[0].tabs.filter((x) => x.id !== "n2").map((x) => (x.id === "n1" ? { ...x, status: "blocked" } : x));
  assert.equal(badge("space-naw"), "!");
  assert.equal(badge("side-tab-n1"), null);
});

test("the Lead switch shows ! while Lead mode hides a blocked workspace, and only then", () => {
  assert.equal(badge("lead-mode"), null, "off: nothing is hidden");
  click("side-orch-mode");
  assert.equal(badge("lead-mode"), "!", "red's question");
  assert.equal(textOf(byId(render(), "side-orch-mode")), "Lead !");
  block("hc:w2");
  assert.equal(badge("lead-mode"), "!", "w2's own space is hidden, but its row is on screen under its Lead");
  block("hc:w2", "hc:solo2");
  assert.equal(badge("space-rb"), "!", "a session Lead mode leaves out still counts on its workspace");
  fake.agents = fake.agents.filter((a) => a.address !== "hc:ask"); fake.spaces = fake.spaces.filter((s) => s.id !== "red");
  assert.equal(badge("lead-mode"), null);
});

test("the pure parts: space folds, hidden needs, counts under a row", () => {
  const live = { id: "a", tabs: [{ settled: false }] }, empty = { id: "b", tabs: [{ settled: true }] }, all = [live, empty];
  assert.deepEqual([spaceOpen(undefined, live), spaceOpen({}, empty), spaceOpen({ a: false }, live), spaceOpen({ b: true }, empty)], [true, false, false, true]);
  assert.deepEqual(pickSpace({ gone: true }, live, false, all), { a: false }, "a space that is gone is forgotten");
  assert.deepEqual(pickSpace({ a: false, b: true }, live, true, all), { b: true });
  const needs = new Map([["a", new Set(["x", "y"])], ["b", new Set(["y", "z"])], ["c", new Set(["z"])]]);
  assert.deepEqual([buriedNeeds(needs, ["a"]), buriedNeeds(needs, []), buriedNeeds(needs, ["a", "b", "c"])], [1, 3, 0]);
  assert.deepEqual(descendantCounts([{ depth: 0 }, { depth: 1, red: true }, { depth: 2, red: true }, { depth: 1 }], (r) => r.red), [2, 1, 0, 0]);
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
