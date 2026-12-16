import { test } from "node:test";
import assert from "node:assert/strict";
import { spaceRows, liveTree, treeRows, oscStatus, oscCounts, oscReadout, focusCommand, orderRoots, trackStatus, spaceMenu, processMenu } from "../mods/spec01-rail/rail.js";

test("spaces list keeps order, marks the shown one and rolls up its status", () => {
  const rows = spaceRows([
    { id: "s1", name: "nawaban", active: true, status: "blocked", machine: null, tabs: [{}, {}] },
    { id: "s2", name: "api", active: false, status: null, machine: "vps", tabs: [] },
  ]);
  assert.deepEqual(rows, [
    { id: "s1", name: "nawaban", active: true, status: "blocked", tabs: 2, where: null },
    { id: "s2", name: "api", active: false, status: "idle", tabs: 0, where: "vps" },
  ]);
});

test("a live terminal no agent reaches is never hidden: exited parent, no parent, or a parent cycle", () => {
  const roots = liveTree({
    agents: [agent("t1", "working")],
    terminals: [term("t1"), term("c", "t1"), term("o1", "gone"), term("n1", ""), term("x", "y"), term("y", "x"), term("dead", "t1", "exited")],
  });
  const shown = treeRows(roots).map((r) => r.node.address);
  assert.deepEqual([...new Set(shown)].sort(), ["c", "n1", "o1", "t1", "x", "y"]);
  assert.ok(!shown.includes("dead"));
});

const agent = (address, status, pane = "p-" + address) => ({ address, status, pane, title: address + " title", program: { name: "claude" } });
const term = (address, parent, state = "live", extra = {}) => ({ address, parent, state, name: "", template: "", ...extra });

test("live tree nests live children under their parent agent by k.parent === addr", () => {
  const roots = liveTree({
    agents: [agent("t1", "working"), agent("t2", "idle"), agent("t5", "blocked")],
    terminals: [
      term("t1"), term("t2"),
      term("t3", "t1", "live", { name: "helper", status: "working" }),
      term("t4", "t3", "live", { status: "error" }),
      term("t9", "t1", "exited"),
      term("t5", "t2"),
      term("t6", "t2", "live", { status: "done" }),
    ],
  });
  const shape = (n) => [n.address, n.status, n.children.map(shape)];
  assert.deepEqual(roots.map(shape), [
    ["t1", "working", [["t3", "working", [["t4", "blocked", []]]]]],
    ["t2", "idle", [["t5", "blocked", []], ["t6", "done", []]]],
  ]);
  assert.equal(roots[0].children[0].name, "helper");
  assert.equal(roots[0].pane, "p-t1");
  assert.equal(roots[0].children[0].pane, null);
  assert.equal(roots[0].rollup, "blocked");
});

test("a blocked descendant forces its ancestors open even when folded", () => {
  const roots = liveTree({
    agents: [agent("t1", "working"), agent("t7", "idle")],
    terminals: [term("t2", "t1", "live", { status: "working" }), term("t3", "t2", "live", { status: "blocked" }), term("t8", "t7", "live", { status: "working" })],
  });
  const rows = treeRows(roots, new Set(["t1", "t2", "t7"]));
  assert.deepEqual(rows.map((r) => [r.node.address, r.open, r.lines]), [
    ["t1", true, []], ["t2", true, ["└"]], ["t3", false, ["", "└"]], ["t7", false, []],
  ]);
  assert.deepEqual([roots[0].forced, roots[0].children[0].forced, roots[1].forced], [true, true, false]);
  assert.deepEqual(treeRows(roots).map((r) => r.node.address), ["t1", "t2", "t3", "t7", "t8"]);
});

test("tree lines draw ├ └ │ and a parent cycle cannot loop", () => {
  const roots = liveTree({
    agents: [agent("t1", "idle")],
    terminals: [term("a", "t1"), term("a1", "a"), term("b", "t1"), term("x", "y"), term("y", "x")],
  });
  assert.deepEqual(treeRows(roots).map((r) => [r.node.address, r.lines]), [
    ["t1", []], ["a", ["├"]], ["a1", ["│", "└"]], ["b", ["└"]],
    ["x", []], ["y", ["└"]], ["x", ["", "└"]],
  ]);
  assert.doesNotThrow(() => liveTree({ agents: [agent("x", "idle")], terminals: [term("x", "y"), term("y", "x")] }));
});

test("clicking a process focuses its pane, else shows the agent, else peeks the plain terminal", () => {
  const roots = liveTree({
    agents: [agent("t1", "working"), { address: "t2", status: "working", pane: null }],
    terminals: [term("t2", "t1", "live"), term("t3", "t1", "live", { status: "working" })],
  });
  const byAddr = Object.fromEntries(treeRows(roots).map((r) => [r.node.address, focusCommand(r.node)]));
  assert.deepEqual(byAddr, {
    t1: ["pane.focus", { pane: "p-t1" }],
    t2: ["agent.focus", { terminal: "t2" }],
    t3: ["terminal.peek", { terminal: "t3" }],
  });
});

test("OSC 7501 keeps four states on parents and workers and the LCD sums them", () => {
  assert.deepEqual(["blocked", "working", "done", "idle", "error", "unknown", undefined, "weird"].map(oscStatus),
    ["blocked", "working", "done", "idle", "blocked", "idle", "idle", "idle"]);
  const roots = liveTree({
    agents: [agent("t1", "blocked"), agent("t2", "working"), agent("t3", "done"), agent("t4", "unknown")],
    terminals: [
      term("c1", "t2", "live", { status: "done" }), term("c2", "t2", "live", { status: "error" }),
      term("c3", "t3", "live", { status: "working" }), term("c4", "t3", "live"), term("c5", "t1", "live", { status: "working" }),
    ],
  });
  const shape = (n) => [n.address, n.status, n.children.map(shape)];
  assert.deepEqual(roots.map(shape), [
    ["t1", "blocked", [["c5", "working", []]]],
    ["t2", "working", [["c1", "done", []], ["c2", "blocked", []]]],
    ["t3", "done", [["c3", "working", []], ["c4", "idle", []]]],
    ["t4", "idle", []],
  ]);
  assert.deepEqual(roots.map((r) => [r.rollup, r.needs]), [["blocked", true], ["blocked", true], ["done", false], ["idle", false]]);
  assert.deepEqual(treeRows(roots, new Set(["t2", "t3"])).map((r) => r.node.address), ["t1", "c5", "t2", "c1", "c2", "t3", "t4"]);
  const counts = oscCounts(roots);
  assert.deepEqual(counts, { blocked: 2, working: 3, done: 2, idle: 2 });
  assert.equal(oscReadout(counts), "2 ! · 3 ● · 2 ✓ · 2 ○");
  assert.equal(oscReadout(oscCounts([])), "0 ! · 0 ● · 0 ✓ · 0 ○");
});

test("blocked sub-states (e.g. 'blocked (auth)'), report.status and attention flags normalize to blocked", () => {
  assert.deepEqual(
    ["blocked (auth)", "blocked:permission", "BLOCKED", "error (timeout)", "needs_input", "awaiting_approval", "attention"].map((s) => oscStatus(s)),
    ["blocked", "blocked", "blocked", "blocked", "blocked", "blocked", "blocked"],
  );
  assert.equal(oscStatus(undefined, { attention: true }), "blocked");
  assert.equal(oscStatus({ report: { status: "blocked (auth)" } }), "blocked");
  const roots = liveTree({
    agents: [agent("t1", "working")],
    terminals: [
      term("c1", "t1", "live", { status: "blocked (auth)" }),
      term("c2", "t1", "live", { report: { status: "blocked (permission)" } }),
      term("c3", "t1", "live", { attention: true }),
    ],
  });
  assert.deepEqual(roots[0].children.map((c) => c.status), ["blocked", "blocked", "blocked"]);
  assert.equal(roots[0].forced, true);
  assert.equal(roots[0].rollup, "blocked");
});


test("pinned agents lead in their own group, in both sort modes", () => {
  const roots = liveTree({
    agents: [agent("a", "idle"), agent("b", "blocked"), { ...agent("c", "working"), pinned: true }],
    terminals: [],
  });
  const byPriority = orderRoots(roots, { sort: "priority" });
  assert.deepEqual(byPriority.map((g) => [g.id, g.roots.map((r) => r.address)]), [
    ["pinned", ["c"]], ["status-blocked", ["b"]], ["status-idle", ["a"]],
  ]);
  const bySpace = orderRoots(roots, { sort: "space" });
  assert.deepEqual(bySpace.map((g) => [g.id, g.roots.map((r) => r.address)]), [
    ["pinned", ["c"]], ["space-无工作区", ["a", "b"]],
  ]);
});

test("priority sort groups Needs you, Done, Working, Idle and breaks ties by newest change", () => {
  const roots = liveTree({
    agents: [agent("w1", "working"), agent("d1", "done"), agent("i1", "idle"), agent("b1", "blocked"), agent("w2", "working")],
    terminals: [],
  });
  const changed = { w1: { s: "working", at: 100 }, w2: { s: "working", at: 300 }, b1: { s: "blocked", at: 1 } };
  const groups = orderRoots(roots, { sort: "priority", changed });
  assert.deepEqual(groups.map((g) => [g.id, g.label, g.roots.map((r) => r.address)]), [
    ["status-blocked", "待你处理", ["b1"]],
    ["status-done", "已完成", ["d1"]],
    ["status-working", "进行中", ["w2", "w1"]],
    ["status-idle", "空闲", ["i1"]],
  ]);
});

test("by-space sort groups agents under their space in first-seen order and keeps agent order inside", () => {
  const withSpace = (address, status, space_name) => ({ ...agent(address, status), space_name });
  const roots = liveTree({
    agents: [withSpace("x1", "idle", "api"), withSpace("x2", "blocked", "nawaban"), withSpace("x3", "working", "api")],
    terminals: [],
  });
  const groups = orderRoots(roots, { sort: "space", changed: {} });
  assert.deepEqual(groups.map((g) => [g.id, g.roots.map((r) => r.address)]), [
    ["space-api", ["x1", "x3"]], ["space-nawaban", ["x2"]],
  ]);
});

test("a blocked descendant puts its top-level agent in Needs you", () => {
  const roots = liveTree({
    agents: [agent("p", "idle"), agent("q", "working")],
    terminals: [term("k", "p", "live", { status: "blocked" })],
  });
  const groups = orderRoots(roots, { sort: "priority" });
  assert.deepEqual(groups.map((g) => [g.id, g.roots.map((r) => r.address)]), [
    ["status-blocked", ["p"]], ["status-working", ["q"]],
  ]);
});

test("trackStatus records the time a status last changed and keeps it while it stays", () => {
  const roots = (status) => [{ address: "t1", status }];
  let changed = trackStatus({}, roots("working"), 10);
  assert.deepEqual(changed, { t1: { s: "working", at: 10 } });
  changed = trackStatus(changed, roots("working"), 20);
  assert.deepEqual(changed, { t1: { s: "working", at: 10 } });
  changed = trackStatus(changed, roots("done"), 30);
  assert.deepEqual(changed, { t1: { s: "done", at: 30 } });
});

test("space menu builds rename, new tab, new space and close commands for that space", () => {
  assert.deepEqual(spaceMenu("s1").map((i) => [i.label, i.run]), [
    ["重命名", ["space.rename", { id: "s1" }]],
    ["新建标签页", ["tab.new", { space: "s1" }]],
    ["新建工作区", ["space.new", {}]],
    ["关闭", ["space.close", { id: "s1" }]],
  ]);
  assert.equal(spaceMenu("s1")[3].separated, true);
});

test("process menu pins only top-level agents, offers rename only with a pane, and folds only with children", () => {
  const root = { address: "t1", pane: "p-t1", agent: true, children: [{}], forced: false };
  const labels = (items) => items.map((i) => i.label);
  assert.deepEqual(labels(processMenu(root, { root: true, pinned: false, open: true })),
    ["聚焦", "置顶", "重命名", "折叠", "中断", "关闭"]);
  assert.deepEqual(processMenu(root, { root: true, pinned: true, open: false })[1],
    { label: "取消置顶", run: ["terminal.pin", { terminal: "t1", pinned: false }] });
  const sub = { address: "t3", pane: null, agent: false, children: [], forced: false };
  assert.deepEqual(processMenu(sub, { root: false }).map((i) => i.label), ["聚焦", "中断", "关闭"]);
  assert.deepEqual(processMenu(sub, { root: false })[2].run, ["terminal.kill", { terminal: "t3" }]);
  const forced = { ...root, forced: true };
  assert.ok(!labels(processMenu(forced, { root: true })).includes("折叠"));
  assert.deepEqual(processMenu(root, { root: false, open: false }).find((i) => "fold" in i), { label: "展开", fold: "t1" });
});
