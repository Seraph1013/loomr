// Sidebar scheme C: cross-directory child workers under their parent Lead, the one outline fold chevron at the left of every row with workers, and their quiet count at its right.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { linkedKids, treeRows, descendantCounts, foldTree, foldIcon, sideLayout, squadRows, sessionTitle, shortAddr, lineSlot, SIDE_LINE, SIDE_GROUP_GAP, SIDE_PL, SIDE_FOLD, SIDE_MARK_PL, SIDE_KID_PL } from "../../mods/loomr/pure.js";
import { sideRows, KEY_FOLDED, toggleFold } from "../../mods/loomr/loomr.js";
import { SideView } from "../../mods/loomr/side.js";
import { KEY_AGENT } from "../../mods/loomr/state.js";

const AGY = { key: "antigravity", name: "Antigravity" }, CC = { key: "claude", name: "Claude Code" };
const tb = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: "idle", panes: 1, settled: false, ...extra });
const render = () => new SideView(fakeCx()).render(fakeCx());
const slots = (el, id) => (byId(el, `${id}-tree`)?.kids ?? []).filter((k) => /-line-\d+$/.test(k._a.id ?? ""))
  .map((k) => {
    const has = (re) => (k.kids ?? []).some((c) => re.test(c._a?.id ?? ""));
    const rail = has(/-rail-\d+$/), bend = has(/-bend-\d+$/);
    return bend ? (rail ? "├" : "╰") : rail ? "│" : "";
  });
const treeBits = (row) => {
  const out = [];
  const walk = (e) => {
    if (!e || typeof e !== "object") return;
    if (e !== row && (/-(line|rail|elbow|branch|tree)/.test(e._a?.id ?? "") || e._a?.border_l != null || e._a?.border_b != null)) out.push(e._a?.id ?? e.tag);
    (e.kids ?? []).forEach(walk);
  };
  walk(row);
  return out;
};
const rowIds = (el) => byId(el, "side-tabs").kids.map((k) => k._a.id);
// A fold button's icon, and what its row says at its right end.
const chev = (el, id) => byId(el, `${id}-fold`)?.kids[0]._a.path.match(/([^/]+)\.svg$/)[1] ?? null;
const count = (el, id) => { const last = byId(el, id).kids.at(-1); return last._a.id === `${id}-count` ? textOf(last) : null; };

beforeEach(() => reset());

test("linkedKids: live descendants at any depth, parent before child, nothing listed twice, unrelated and exited left out", () => {
  const terms = [
    { address: "g1", parent: "w1", state: "live" },          // grandchild listed before its parent: still found
    { address: "w1", parent: "hc:orch", state: "live" },
    { address: "w2", parent: "orch" },                        // no state: live
    { address: "dead", parent: "orch", state: "exited" },
    { address: "dg", parent: "dead", state: "live" },         // under an exited parent: unreachable
    { address: "x", parent: "other", state: "live" },         // another tree
    { address: "same", parent: "orch", state: "live" },       // already listed
    { address: "orch", state: "live" },
    { address: "c1", parent: "c2", state: "live" }, { address: "c2", parent: "c1", state: "live" },  // a cycle off the tree
  ];
  const out = linkedKids(["orch", "same"], terms);
  assert.deepEqual(out.map((k) => [k.key, k.parent]), [["w1", "orch"], ["w2", "orch"], ["g1", "w1"]]);
  assert.equal(out[0].term, terms[1]);
  assert.deepEqual(linkedKids([], terms), []);
  assert.deepEqual(linkedKids(["orch"], undefined), []);
  // Fed to treeRows, they hang under their parents at the right depth.
  const rows = treeRows([{ key: "orch", orch: true }, { key: "solo" }, ...out]);
  assert.deepEqual(rows.map((r) => `${r.key}:${r.depth}`), ["orch:0", "w1:1", "g1:2", "w2:1", "solo:0"]);
});

// nawaban (active): Lead t-orch and a same-space worker. loomr-xxx (a sibling worktree's space): worker t-x1 of t-orch,
// and its grandchild t-x2 in a third space; t-sh, a terminal with no agent under t-x1. roubao: its own Lead and
// worker, unrelated. A settled tab of nawaban hides t-old though its parent is t-orch.
function world() {
  fake.spaces = [
    space("naw", { name: "nawaban", tabs: [tb("naw/1", 1, { active: true }), tb("naw/2", 2), tb("naw/3", 3, { settled: true })] }),
    space("lx", { name: "loomr-xxx", active: false, tabs: [tb("lx/1", 1, { status: "working" })] }),
    space("lf", { name: "loomr-flockbook-yyy", active: false, tabs: [tb("lf/1", 1, { status: "done" })] }),
    space("rb", { name: "roubao", active: false, tabs: [tb("rb/1", 1), tb("rb/2", 2)] }),
  ];
  fake.agents = [
    agent("hc:t-orch", "idle", { space: "naw", tab: "naw/1", program: AGY }),
    agent("hc:t-w", "working", { space: "naw", tab: "naw/2", program: CC }),
    agent("hc:t-old", "done", { space: "naw", tab: "naw/3", program: CC }),
    agent("hc:t-x1", "working", { space: "lx", space_name: "loomr-xxx", tab: "lx/1", program: CC }),
    agent("hc:t-x2", "done", { space: "lf", space_name: "loomr-flockbook-yyy", tab: "lf/1", program: CC }),
    agent("hc:t-rb", "idle", { space: "rb", tab: "rb/1", program: CC }),
    agent("hc:t-rbw", "working", { space: "rb", tab: "rb/2", program: CC }),
  ];
  fake.terminals = [
    { address: "t-orch", agent: "antigravity", state: "live" },
    { address: "t-w", agent: "claude-code", name: "same-space", parent: "t-orch", state: "live" },
    { address: "t-old", agent: "claude-code", name: "settled", parent: "t-orch", state: "live" },
    { address: "t-x1", agent: "claude-code", name: "loomr-xxx-worker", cwd: "/Users/v/loomr-xxx", parent: "t-orch", state: "live", status: "working" },
    { address: "t-x2", agent: "claude-code", cwd: "/Users/v/loomr-flockbook-yyy", parent: "hc:t-x1", state: "live", status: "done" },
    { address: "t-sh", name: "build-watch", parent: "t-x1", state: "live", status: null },
    { address: "t-rb", agent: "claude-code", state: "live" },
    { address: "t-rbw", agent: "claude-code", name: "roubao-site", parent: "t-rb", state: "live" },
  ];
}

test("sideRows: workers in sibling-worktree spaces hang under their Lead, multi-level, no duplicates, other trees out", () => {
  world();
  const rows = sideRows();
  assert.deepEqual(rows.map((r) => [r.key, r.depth, Boolean(r.ext)]), [
    ["t-orch", 0, false], ["t-w", 1, false], ["t-x1", 1, true], ["t-x2", 2, true], ["t-sh", 2, true],
  ]);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length, "each node once");
  assert.ok(!rows.some((r) => ["t-rb", "t-rbw", "t-old"].includes(r.key)), "roubao's tree and the settled tab stay out");
  assert.equal(rows[2].tab.id, "lx/1", "an ext agent carries its own tab");
  assert.equal(rows[4].agent, null, "a terminal with no agent still shows");

  const el = render();
  const ids = ["side-tab-naw/1", "side-tab-naw/2", "side-agent-t-x1", "side-agent-t-x2", "side-agent-t-sh"];
  assert.deepEqual(rowIds(el), ids);
  assert.deepEqual(ids.map((id) => byId(el, id)._a.pl), [SIDE_MARK_PL, SIDE_KID_PL, SIDE_KID_PL, SIDE_KID_PL, SIDE_KID_PL]);
  assert.deepEqual(ids.map((id) => byId(el, id)._a.h), [30, 26, 26, 26, 26]);
  // One-line rows are full pills: the radius is half the height, and the text keeps 12 px to the cap.
  const pill = (n) => [n._a.rounded * 2 === n._a.h, (n._a.pl ?? n._a.px) >= 8, (n._a.pr ?? n._a.px) >= 12];
  const side = new SideView(fakeCx()).render(fakeCx());
  for (const id of ["side-new", "side-loomr", "side-settings", ...fake.spaces.map((s) => `space-${s.id}`)]) assert.deepEqual(pill(byId(side, id)), [true, true, true], id);
  for (const id of ids) assert.deepEqual(pill(byId(el, id)), [true, true, true], id);
  // Names, never raw addresses: the HC name, else the worktree folder.
  assert.match(textOf(byId(el, "side-agent-t-x1")), /loomr-xxx-worker/);
  assert.match(textOf(byId(el, "side-agent-t-x2")), /loomr-flockbook-yyy/);
  assert.match(textOf(byId(el, "side-agent-t-sh")), /build-watch/);
  for (const id of ids.slice(2)) assert.doesNotMatch(textOf(byId(el, id)), /\bt-(x1|x2|sh)\b/);
  // Status marks: the agent's own status (spinner while working, check when done), a ring for a plain terminal.
  const mark = (id) => byId(el, `${id}-tree`).kids.at(-1).kids[0];
  assert.equal(mark("side-agent-t-x1").tag, "svg"); assert.match(mark("side-agent-t-x1")._a.path, /spinner/);
  assert.match(mark("side-agent-t-x2")._a.path, /check/);
  assert.equal(mark("side-agent-t-sh").tag, "div");
  assert.equal(byId(el, "side-agent-t-x1")._a.bg, undefined, "an ext row is never the selected one");
  // Stock tree lines: t-x1 is naw/1's last child, so its kids' first slot is empty ("").
  assert.deepEqual(ids.map((id) => slots(el, id)), [[], ["├"], ["╰"], ["", "├"], ["", "╰"]]);
  for (const id of ["side-tab-naw/1"]) assert.deepEqual(treeBits(byId(el, id)), [], "a parent row draws no line");
  assert.deepEqual(treeBits(byId(el, "side-agent-t-x1")).filter((b) => /-(line|rail|bend)-/.test(b)), ["side-agent-t-x1-line-0", "side-agent-t-x1-bend-0"], "a parent kid: only its own ╰, no stub down");
});

test("clicks on cross-directory rows: an agent opens in its own space and tab; a plain terminal opens its terminal window", () => {
  world();
  const el = render();
  byId(el, "side-agent-t-x2")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["space.select", { id: "lf" }], ["tab.select", { id: "lf/1" }], ["agent.focus", { terminal: "hc:t-x2" }],
    ["layout.select", { stack: "screen", child: "chat" }]]);
  assert.equal(fake.shared[KEY_AGENT], "hc:t-x2");
  log.run = [];
  byId(el, "side-agent-t-sh")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, []);
  const o = log.overlays.at(-1);
  assert.equal(o.key, "flockbook-terminal");
  assert.equal(o.layout.children[1].content.terminal, "t-sh");
  assert.equal(o.layout.children[0].content.props.name, "build-watch");
  // Right-click: open that terminal only.
  byId(render(), "side-agent-t-x1")._h.on_mouse_down_right({}, { stop_propagation() {} });
  assert.deepEqual(log.overlays.at(-1).props.items, [{ label: "Open terminal", act: "terminal", args: { address: "hc:t-x1" } }]);
});

test("descendantCounts, foldTree and foldIcon: totals per row, collapse hides the whole subtree, empty rows never fold", () => {
  const rows = treeRows([{ key: "o", orch: true }, { key: "a", parent: "o" }, { key: "b", parent: "o" }, { key: "b1", parent: "b" },
    { key: "b2", parent: "b" }, { key: "c", parent: "o" }, { key: "s" }, { key: "s1", parent: "s" }]);
  assert.deepEqual(rows.map((r) => r.key), ["o", "a", "b", "b1", "b2", "c", "s", "s1"]);
  assert.deepEqual(descendantCounts(rows), [5, 0, 2, 0, 0, 0, 1, 0]);
  const open = foldTree(rows);
  assert.deepEqual(open.map((r) => [r.key, r.count, r.collapsed]), [["o", 5, false], ["a", 0, false], ["b", 2, false], ["b1", 0, false],
    ["b2", 0, false], ["c", 0, false], ["s", 1, false], ["s1", 0, false]], "default: everything expanded");
  const keys = (s) => foldTree(rows, new Set(s)).map((r) => r.key);
  assert.deepEqual(keys(["b"]), ["o", "a", "b", "c", "s", "s1"]);
  assert.deepEqual(keys(["o"]), ["o", "s", "s1"]);
  assert.deepEqual(keys(["o", "b"]), ["o", "s", "s1"], "a fold inside a folded subtree changes nothing");
  assert.deepEqual(keys(["a", "c", "s1"]), keys([]), "a row with nothing under it never folds");
  const shut = foldTree(rows, new Set(["o"]));
  assert.deepEqual([shut[0].count, shut[0].collapsed], [5, true], "the count stays the whole subtree's");
  assert.deepEqual([foldIcon(true), foldIcon(false)], ["chevron-down", "chevron-right"]);
  // Tree lines on the shown rows: a collapsed parent's kids and squad gap go; a parent row never draws a line.
  const L = sideLayout(foldTree(rows, new Set(["o"])));
  assert.deepEqual(L.map((r) => r.lines), [[], [], ["└"]]);
  assert.deepEqual(L.map((r) => r.gap), [0, 0, 0]);
  const Lb = sideLayout(foldTree(rows, new Set(["b"])));
  assert.deepEqual(Lb.map((r) => r.lines), [[], ["├"], ["├"], ["└"], [], ["└"]], "folded b: a plain ├, nothing hangs under it");
  assert.deepEqual(Lb.map((r) => r.gap), [0, 0, 0, SIDE_GROUP_GAP, 0, 0]);
  const Lo = sideLayout(open);
  assert.deepEqual(Lo.map((r) => r.lines), [[], ["├"], ["├"], ["│", "├"], ["│", "└"], ["└"], [], ["└"]]);
});

test("sidebar fold toggle: an outline chevron at the left of rows with workers, their count alone at the right; a click collapses without switching tabs, another expands", () => {
  world();
  let el = render();
  for (const [id, n] of [["side-tab-naw/1", "4"], ["side-agent-t-x1", "2"]]) {
    assert.deepEqual([chev(el, id), count(el, id)], ["chevron-down", n], id);
    const row = byId(el, id), slot = row.kids.find((k) => byId(k, `${id}-fold`));
    assert.deepEqual(["absolute" in slot._a, slot._a.left, slot._a.top], [true, SIDE_PL, (row._a.h - SIDE_FOLD) / 2], "in the fold column, at any depth");
    assert.ok(SIDE_PL + SIDE_FOLD <= row._a.pl, "left of everything else in the row");
  }
  // The very button a workspace row has: same icon, size and colour.
  const look = (id) => { const { id: _i, tooltip: _t, ...a } = byId(el, id)._a; return [a, byId(el, id).kids[0]._a.size, chev(el, id.replace(/-fold$/, ""))]; };
  assert.deepEqual(look("side-tab-naw/1-fold"), look("space-naw-fold"));
  assert.doesNotMatch(textOf(el), /[▸▾▴]/, "no solid triangle anywhere in the sidebar");
  assert.equal(byId(el, "side-tab-naw/2-fold"), null, "a row with nothing under it has no toggle");
  assert.equal(byId(el, "side-agent-t-sh-fold"), null);
  // Collapse the ext worker's subtree.
  let stopped = 0;
  const cx = fakeCx(); cx.stop_propagation = () => { stopped++; };
  byId(el, "side-agent-t-x1-fold")._h.on_click({}, cx);
  assert.equal(stopped, 1, "the row under the toggle does not get the click");
  assert.deepEqual(log.run, [], "no tab switch");
  assert.ok(cx.notified > 0);
  assert.deepEqual(fake.shared[KEY_FOLDED], ["t-x1"]);
  el = render();
  assert.deepEqual(rowIds(el), ["side-tab-naw/1", "side-tab-naw/2", "side-agent-t-x1"]);
  assert.deepEqual([chev(el, "side-agent-t-x1"), count(el, "side-agent-t-x1")], ["chevron-right", "2"]);
  assert.deepEqual([chev(el, "side-tab-naw/1"), count(el, "side-tab-naw/1")], ["chevron-down", "4"]);
  // The toggle's mouse-down stops there too (the row's own press does not fire).
  assert.ok(byId(el, "side-agent-t-x1-fold")._h.on_mouse_down);
  // Collapse the Lead: only its row is left; its kids' lines are gone.
  byId(el, "side-tab-naw/1-fold")._h.on_click({}, cx);
  el = render();
  assert.deepEqual(rowIds(el), ["side-tab-naw/1"]);
  assert.deepEqual([chev(el, "side-tab-naw/1"), count(el, "side-tab-naw/1")], ["chevron-right", "4"]);
  assert.equal(byId(el, "side-tab-naw/2-line-0"), null);
  assert.deepEqual(treeBits(byId(el, "side-tab-naw/1")), []);
  // Expand both again: the tree is back with its lines.
  toggleFold("t-orch"); toggleFold("t-x1");
  el = render();
  assert.deepEqual(rowIds(el).length, 5);
  assert.ok(byId(el, "side-tab-naw/2-line-0"));
  assert.deepEqual(fake.shared[KEY_FOLDED], []);
});

test("squadRows: each Lead with what hangs under it; other top rows and theirs go", () => {
  const rows = treeRows([{ key: "s1" }, { key: "o", orch: true }, { key: "w", parent: "o" }, { key: "s2" }, { key: "s2k", parent: "s2" }, { key: "o2", orch: true }]);
  assert.deepEqual(rows.map((r) => r.key), ["o", "w", "o2", "s1", "s2", "s2k"], "Leads first, then the plain sessions");
  assert.deepEqual(squadRows(rows).map((r) => r.key), ["o", "w", "o2"]);
  assert.deepEqual(squadRows([]), []);
});

test("sessionTitle: a set name stays; else engine · short address, never a tab number or generic app name", () => {
  const AG = (address, extra = {}) => ({ address, app: null, program: { key: "antigravity", name: "Antigravity" }, tab_name: "2", pane_name: null, ...extra });
  assert.equal(sessionTitle({ name: "2", named: false }, AG("hc:t2qm"), { agent: "antigravity" }), "agy · t2qm");
  assert.equal(sessionTitle({ name: "Antigravity", named: true }, AG("hc:t2qn"), { agent: "antigravity" }), "agy · t2qn");
  assert.equal(sessionTitle({ name: "6", named: false }, AG("hc:t1z1", { app: "claude-code", program: { key: "claude", name: "Claude Code" } }), null), "claude · t1z1");
  assert.equal(sessionTitle({ name: "4", named: false }, AG("hc:t2qk", { program: { key: "zsh", name: "zsh" } }), null), "zsh · t2qk");
  assert.equal(sessionTitle({ name: "review", named: true }, AG("hc:t2qm"), null), "review", "a name the person set stays");
  assert.equal(sessionTitle({ name: "1", named: false }, AG("hc:t2qm"), { agent: "antigravity", name: "docs-pass" }), "docs-pass");
  assert.equal(sessionTitle({ name: "4", index: 4, named: false }, null, null), "shell · tab 4");
  assert.deepEqual([shortAddr("hc:t2qm"), shortAddr("t2qm"), shortAddr(null)], ["t2qm", "t2qm", ""]);
});

test("lineSlot: ├ and │ rails run the whole row and on across the row gap; ├ / └ bend to the mark's middle; nothing for ''", () => {
  const h = 26, gap = SIDE_LINE.bridge;
  assert.equal(gap, 1, "the gap between sidebar rows");
  for (const l of ["├", "│"]) assert.deepEqual(lineSlot(l, h).rail, { top: -gap, bottom: 0 }, l);
  for (const l of ["├", "└"]) assert.deepEqual(lineSlot(l, h).bend, { top: -gap, h: h / 2 + gap }, l);
  assert.equal(lineSlot("└", h).rail, null, "the last child ends in its ╰, no line runs on");
  assert.equal(lineSlot("│", h).bend, null);
  assert.deepEqual(lineSlot("", h), { rail: null, bend: null });
  // Consecutive ├ rows: each rail spans its row from the gap above, so the line is unbroken from row to row.
  const rows = sideLayout([0, 1, 1, 1].map((depth) => ({ depth })));
  let y = rows[0].h, bottom = y;
  for (const r of rows.slice(1)) {
    y += gap;
    const s = lineSlot(r.lines[0], r.h);
    assert.ok(y + (s.rail ?? s.bend).top <= bottom, "starts at or above where the line above ended");
    bottom = s.rail ? y + r.h : y + s.bend.top + s.bend.h;
    y += r.h;
  }
});

test("sidebar with a Lead squad and a lone tab: the squad, then the session right under the workspace, no Sessions header between", () => {
  world();
  fake.spaces[0].tabs.push(tb("naw/9", 9));
  fake.agents.push(agent("hc:t-solo", "idle", { space: "naw", tab: "naw/9", program: CC, app: "claude-code" }));
  fake.terminals.push({ address: "t-solo", agent: "claude-code", state: "live" });
  fake.shared[KEY_FOLDED] = ["sessions:naw"];   // left by a version that had the header: it hides nothing now
  let el = render();
  assert.deepEqual(rowIds(el), ["side-tab-naw/1", "side-tab-naw/2", "side-agent-t-x1", "side-agent-t-x2", "side-agent-t-sh", "side-tab-naw/9"]);
  assert.doesNotMatch(textOf(el), /Sessions/);
  assert.equal(textOf(byId(el, "side-tab-naw/9")), "claude · t-solo");
  // No workers: no chevron, no count, and its mark in line with the Lead's.
  assert.equal(byId(el, "side-tab-naw/9-fold"), null);
  assert.equal(byId(el, "side-tab-naw/9-count"), null);
  assert.equal(byId(el, "side-tab-naw/9")._a.pl, byId(el, "side-tab-naw/1")._a.pl);
  assert.equal(byId(el, "side-agent-t-sh")._a.mb, SIDE_GROUP_GAP, "a gap closes the squad");
  byId(el, "side-tab-naw/1-fold")._h.on_click({}, fakeCx());
  el = render();
  assert.deepEqual(rowIds(el), ["side-tab-naw/1", "side-tab-naw/9"], "a folded Lead hides its own workers alone");
});
