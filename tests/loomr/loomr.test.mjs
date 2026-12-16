// Native loomr integration & unit tests (runs under both `bun test` and `npm test`).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId, lastList } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import {
  FOLD, isFoldId, visibleRows, foldLabel, shownIndexOf, pureFor, orchestrators, guardedTerminals,
  realName, engineOf, agentTitle, tabTitle, treeRows, LEAD, mergeQuoteText, mergeSkills, fuzzyCommands,
  sideLayout, SIDE_ROW, SIDE_GROUP_GAP, SIDE_KID_PL, SIDE_KID_ICON, SIDE_LINE,
} from "../../mods/loomr/pure.js";
import { KEY_QUOTE, applyComposerQuote, sideRows } from "../../mods/loomr/loomr.js";
import { Composer, matchCommands } from "../../mods/loomr/composer.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { SideView } from "../../mods/loomr/side.js";
import { SettingsView, SECTIONS } from "../../mods/loomr/settings.js";
import { forgetCommands } from "../../mods/loomr/sidecar.js";
import { KEY_SIDEBAR, KEY_AGENT } from "../../mods/loomr/state.js";
import * as R from "../../mods/loomr/resources.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const modDir = join(repoRoot, "mods", "loomr");

const me = (id, text) => ({ id, k: "user", text });
const note = (id, from = "t2 docs-worker") => ({ id, k: "user", from, text: "<hc from> 协作 " + id });
const tools = (id, calls = 1) => ({ id, k: "tools", chips: [{ text: "Bash", calls: Array.from({ length: calls }, (_, i) => ({ name: "Bash", done: true, i })) }] });
const tool = (id) => ({ id, k: "tool", text: "Read" });
const say = (id, text = "汇报 " + id) => ({ id, k: "assistant", text });
const freeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === "object") freeze(v); return Object.freeze(o); };
const ids = (rows) => rows.map((r) => r.id);
const real = (rows) => rows.filter((r) => r.k !== "fold");

const TERMS = [
  { address: "t237", agent: "antigravity", cwd: "/Users/victor/nawaban", state: "live" },
  { address: "t22r", agent: "antigravity", cwd: "/Users/victor/nawaban", name: "nawaban-100x-agy", state: "live" },
  { address: "t2df", agent: "antigravity", cwd: "/Users/victor/nawaban", state: "live" },
  { address: "t2kq", agent: "claude-code", cwd: "/Users/victor/loomr-orch", name: "loomr-orch-worker", parent: "t237", state: "live" },
  { address: "t1fh", agent: "claude-code", cwd: "/Users/victor/roubao", state: "live" },
  { address: "t21y", agent: "claude-code", cwd: "/Users/victor/roubao-site-v2", name: "roubao-site-v2", parent: "t1fh", state: "live" },
  { address: "t3aa", agent: "claude-code", cwd: "/Users/victor/solo", state: "live" },
];
const AGY = { key: "antigravity", name: "Antigravity" }, CC = { key: "claude", name: "Claude Code" };
const mkAgent = (address, sp, program, tab_name = "1", extra = {}) => ({
  address, space: sp, space_name: sp, program, app: null, tab: `${sp}/${tab_name}`, tab_name, pane_name: null, ...extra,
});
const AGENTS = [
  mkAgent("hc:t237", "nawaban", AGY, "5"),
  mkAgent("hc:t22r", "nawaban", AGY, "3"),
  mkAgent("hc:t2df", "nawaban", AGY, "4"),
  mkAgent("hc:t2kq", "nawaban", CC, "5"),
  mkAgent("hc:t1fh", "roubao", CC, "1"),
  mkAgent("hc:t21y", "roubao", CC, "roubao-site-v2"),
  mkAgent("hc:t3aa", "solo", CC, "1"),
];
const termOf = (a) => TERMS.find((k) => "hc:" + k.address === a.address);

beforeEach(() => {
  reset(); forgetCommands(); R.forgetResources(); R.forgetCache();
});

test("pure.js: lead folds <hc> notes and tool calls; owner messages and assistant reports stay in order", () => {
  const rows = freeze([me("q1"), note("n1"), tools("t1", 3), note("n2"), tool("t2"), tools("t3", 1), say("a1"), me("q2"), say("a2")]);
  const out = visibleRows(rows, { pure: true });
  assert.deepEqual(ids(out), ["q1", FOLD + "n1", "a1", "q2", "a2"]);
  const f = out[1];
  assert.equal(isFoldId(f.id), true);
  assert.deepEqual([f.k, f.count, f.notes, f.tools, ids(f.items)], ["fold", 5, 2, 5, ["n1", "t1", "n2", "t2", "t3"]]);
  assert.equal(foldLabel(f), "2 条 worker 备注 · 5 次工具调用 ▾");
  assert.equal(foldLabel(f, true), "2 条 worker 备注 · 5 次工具调用 ▴");
  assert.equal(foldLabel({ notes: 0, tools: 15 }), "15 次后台工具调用 ▾");
  assert.equal(foldLabel({ notes: 0, tools: 1 }), "1 次后台工具调用 ▾");
  assert.equal(foldLabel({ notes: 1, tools: 0 }), "1 条 worker 备注 ▾");
});

test("pure.js: interleaved <hc> notes, blank assistant placeholders, and in-place fold expansion", () => {
  const rows = freeze([me("q1"), say("a1-start"), note("n1"), tools("t1"), say("blank", " \n "), note("n2"), say("a1-end")]);
  const before = JSON.stringify(rows);
  const closed = visibleRows(rows, { pure: true });
  assert.deepEqual(ids(closed), ["q1", "a1-start", FOLD + "n1", "a1-end"]);
  assert.equal(closed[2].count, 3);
  const open = visibleRows(rows, { pure: true, expandedFolds: new Set([FOLD + "n1"]) });
  assert.deepEqual(ids(open), ["q1", "a1-start", FOLD + "n1", "n1", "t1", "n2", "a1-end"]);
  assert.equal(open[3], rows[2], "keeps original row reference for WeakMap height cache");
  assert.equal(shownIndexOf(closed, "t1"), 2);
  assert.equal(shownIndexOf(open, "t1"), 4);
  assert.equal(shownIndexOf(closed, "missing"), -1);
  assert.equal(visibleRows(rows, { pure: false }), rows);
  assert.equal(JSON.stringify(rows), before);
});

test("pure.js property: 2000 random feeds preserve all projection invariants", () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  const kinds = [
    (i) => me("u" + i), (i) => note("n" + i), (i) => tools("t" + i, 1 + rnd(4)), (i) => tool("x" + i),
    (i) => say("a" + i), (i) => say("b" + i, ""), (i) => ({ id: "s" + i, k: "sep", text: "—" }),
    (i) => ({ id: "p" + i, k: "perm", perm: { state: "pending" } }),
  ];
  for (let run = 0; run < 2000; run++) {
    const rows = freeze(Array.from({ length: rnd(30) }, (_, i) => kinds[rnd(kinds.length)](i)));
    const noise = (r) => (r.k === "user" && r.from != null) || r.k === "tools" || r.k === "tool";
    const blank = (r) => r.k === "assistant" && !r.text.trim();
    const out = visibleRows(rows, { pure: true });
    assert.deepEqual(ids(real(out)), ids(rows.filter((r) => !noise(r) && !blank(r))));
    assert.deepEqual(out.filter((r) => r.k === "fold").flatMap((f) => ids(f.items)), ids(rows.filter(noise)));
    for (let i = 1; i < out.length; i++) assert.ok(!(out[i].k === "fold" && out[i - 1].k === "fold"));
    const all = new Set(out.filter((r) => r.k === "fold").map((r) => r.id));
    assert.deepEqual(ids(real(visibleRows(rows, { pure: true, expandedFolds: all }))), ids(rows.filter((r) => !blank(r))));
    assert.equal(visibleRows(rows, { pure: false }), rows);
  }
});

test("orchestrator detection, pureFor, naming and engine subtitle", () => {
  const orch = orchestrators(AGENTS, TERMS);
  assert.deepEqual([...orch].sort(), ["t1fh", "t237"], "t3aa, alone in its space with no worker, is a plain session");
  assert.ok(orchestrators(AGENTS, TERMS, new Set(["t3aa"])).has("t3aa"), "guarded: a Lead even with no worker");
  assert.ok(orchestrators(AGENTS, TERMS, new Set(["nawaban-100x-agy"])).has("t22r"), "guarded by its name, like /api/orch/list");
  const kid = (agent) => [...TERMS, { address: "k", agent, parent: "hc:t3aa", state: "live" }];
  assert.ok(orchestrators(AGENTS, kid("claude-code")).has("t3aa"), "a live worker makes a Lead");
  assert.ok(!orchestrators(AGENTS, kid("zsh")).has("t3aa") && !orchestrators(AGENTS, kid(null)).has("t3aa"), "a shell is no worker");
  assert.ok(orchestrators(AGENTS, TERMS, new Set(["t22r"])).has("t22r"));
  assert.ok(!orchestrators(AGENTS, TERMS, new Set(["t2kq"])).has("t2kq"), "a worker is never an orchestrator");
  const dead = TERMS.map((k) => (k.parent === "t1fh" ? { ...k, state: "exited" } : k));
  assert.ok(!orchestrators([...AGENTS, mkAgent("hc:t9", "roubao", CC)], dead).has("t1fh"));
  assert.deepEqual(guardedTerminals('{"terminal":"t1fh"}\n{"terminal":"hc:t22r"}\nbad\n{}\n'), new Set(["t1fh", "t22r"]));

  assert.equal(pureFor(orch.has("t237")), true);
  assert.equal(pureFor(orch.has("t237"), false), false);
  assert.equal(pureFor(orch.has("t2kq"), true), false, "worker never folds");

  const titles = AGENTS.map((a) => agentTitle(a, termOf(a), { orchestrator: orch.has(a.address.slice(3)) }));
  assert.equal(LEAD, "LEAD");
  assert.deepEqual(titles, ["LEAD", "nawaban-100x-agy", "Antigravity", "loomr-orch-worker", "LEAD", "roubao-site-v2", "Claude Code"]);
  assert.equal(agentTitle(mkAgent("hc:x", "nawaban", CC), { cwd: "/w/nawaban-hotfix" }, { orchestrator: true }), "nawaban-hotfix");
  assert.equal(agentTitle(mkAgent("hc:x", "nawaban", CC, "1", { pane_name: "审稿" }), { cwd: "/w/nawaban-hotfix" }), "审稿");
  assert.deepEqual(["5", "tb3", "Antigravity", "Claude Code", "claude", "agy", " ", null].map((s) => realName(s)), Array(8).fill(null));
  assert.deepEqual([engineOf(null, TERMS[0]), engineOf(null, TERMS[3]), engineOf({ app: "codex" }, null)], ["agy", "claude", "codex"]);
  assert.equal(tabTitle({ id: "nawaban/5", name: "5", named: false }, AGENTS[0], TERMS[0], { orchestrator: true }), "LEAD");
  assert.equal(tabTitle({ id: "y", name: "Antigravity", named: true }, AGENTS[1], TERMS[1]), "nawaban-100x-agy");
});

test("treeRows: parent → child depth-first, Lead subtrees first, same-tab home fallback, multi-level depth, cycles cut", () => {
  const flat = (rows) => rows.map((r) => `${r.key}:${r.depth}`);
  // Top-level order: lead subtrees first, the rest keep list order; kids right under their parent.
  assert.deepEqual(flat(treeRows([
    { key: "solo" }, { key: "w1", parent: "orch" }, { key: "orch", orch: true }, { key: "g1", parent: "w1" }, { key: "w2", parent: "orch" },
    { key: "solo-kid", parent: "solo" }, { key: "orch2", orch: true },
  ])), ["orch:0", "w1:1", "g1:2", "w2:1", "orch2:0", "solo:0", "solo-kid:1"]);
  // A same-tab agent with no listed parent hangs under its tab lead (home); a listed parent wins over home.
  assert.deepEqual(flat(treeRows([{ key: "a" }, { key: "b" }, { key: "x", parent: "gone", home: "a" }, { key: "y", parent: "b", home: "a" }])),
    ["a:0", "x:1", "b:0", "y:1"]);
  // A parent cycle never loops and never drops a row.
  assert.deepEqual(flat(treeRows([{ key: "p", parent: "q" }, { key: "q", parent: "p" }, { key: "r" }])), ["r:0", "p:0", "q:1"]);
  assert.deepEqual(treeRows([]), []);
});

// What a sidebar row draws of the tree: its line slots ("╰" a bend, "│" a straight line, "" an empty slot).
const slots = (el, id) => (byId(el, `${id}-tree`)?.kids ?? []).filter((k) => /-line-\d+$/.test(k._a.id ?? ""))
  .map((k) => {
    const has = (re) => (k.kids ?? []).some((c) => re.test(c._a?.id ?? ""));
    const rail = has(/-rail-\d+$/), bend = has(/-bend-\d+$/);
    return bend ? (rail ? "├" : "╰") : rail ? "│" : "";
  });
// Every tree-line element anywhere in a row: an id of a line, rail, elbow, branch or tree, or a left/bottom border.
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

test("sideLayout: row sizes, stock tree-line prefixes (├ └ │ and empty), top rows draw none, squad gap", () => {
  // Lead ├ a ├ b │ └ b1 └ c   then a lone top tab, then a top tab with one child (last rows: no gap after).
  const L = sideLayout([0, 1, 1, 2, 1, 0, 0, 1].map((depth) => ({ depth })));
  assert.deepEqual(L.map((r) => [r.h, r.font, r.pl]), [[30, 13, 26], [26, 12, 36], [26, 12, 36], [26, 12, 36], [26, 12, 36], [30, 13, 26], [30, 13, 26], [26, 12, 36]]);
  assert.deepEqual([SIDE_ROW.top.h, SIDE_ROW.kid.h], [30, 26]);
  assert.equal(SIDE_KID_PL, 36, "the first line slot sits on the axis of a top row's status mark (x 37)");
  assert.deepEqual(L.map((r) => r.lines), [[], ["├"], ["├"], ["│", "└"], ["└"], [], [], ["└"]]);
  // A level that has ended leaves an empty slot, as stock's tree() does.
  assert.deepEqual(sideLayout([0, 1, 2, 2, 0].map((depth) => ({ depth }))).map((r) => r.lines), [[], ["└"], ["", "├"], ["", "└"], []]);
  // Every kid row has one slot per depth; a top row (parent or not) has none.
  L.forEach((r, i) => assert.equal(r.lines.length, [0, 1, 1, 2, 1, 0, 0, 1][i]));
  // A slot: 9 wide, 4 px before the next, 1.5 px lines, ╰ radius 6; lines reach up across the 1 px gap between rows.
  assert.deepEqual(SIDE_LINE, { w: 9, mr: 4, stroke: 1.5, r: 6, bridge: 1 });
  assert.equal(SIDE_KID_ICON, 14);
  assert.deepEqual(L.map((r) => r.gap), [0, 0, 0, 0, SIDE_GROUP_GAP, 0, 0, 0]);
  assert.ok(SIDE_GROUP_GAP >= 6 && SIDE_GROUP_GAP <= 8);
  assert.deepEqual(sideLayout([]), []);
});

test("matchCommands & mergeSkills: prefix-first + case-insensitive substring fuzzy matching and full skill merge", async () => {
  const builtins = [{ name: "review", args: ["a"], source: "builtin" }, { name: "model", source: "builtin" }];
  const skills = [
    { name: "review", source: "skill" },
    { name: "code-review", description: "Code review skill", source: "skill" },
    { name: "adversarial-code-review", description: "Adversarial review", source: "skill" },
    { name: "ego-browser", description: "Browser automation", source: "skill" },
    ...Array.from({ length: 126 }, (_, i) => ({ name: `skill-${String(i).padStart(3, "0")}`, source: "skill" })),
  ];
  const merged = mergeSkills(builtins, skills);
  assert.equal(merged.length, 131);
  assert.deepEqual(merged[0].args, ["a"], "helper entry wins on name clash");
  assert.deepEqual(fuzzyCommands(merged, "review").map((c) => c.name), ["review", "code-review", "adversarial-code-review"]);
  assert.deepEqual(matchCommands(merged, "review").map((c) => c.name), ["review", "code-review", "adversarial-code-review"]);
  assert.deepEqual(matchCommands(merged, "EGO").map((c) => c.name), ["ego-browser"]);
  assert.deepEqual(matchCommands(merged, "099").map((c) => c.name), ["skill-099"]);

  // End-to-end Composer.loadCommands merges sidecar commands with `loomr skills --cwd <dir> --json`.
  const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
  const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command });
  const end = { type: "end", ok: true };
  fake.spaces = [space()];
  fake.agents = [agent("t1", "idle")];
  fake.panes = [{ terminal: "t1", cwd: "/w/proj", branch: "main" }];
  let skillCall = null;
  fake.exec = (cmd, args) => {
    if (cmd === "loomr" && args[0] === "skills") { skillCall = args; return { code: 0, stdout: JSON.stringify({ ok: true, skills }), stderr: "" }; }
    if (args[0] === "version") return jl(header("version"), { type: "version", commands: ["version", "commands"] }, end);
    if (args[0] === "commands") return jl(header("commands"), { type: "commands", agent: "claude", commands: builtins, screens: [] }, end);
    return jl(header(args[0]), end);
  };
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[0]);
  await c.loadCommands(cx);
  assert.deepEqual(skillCall, ["skills", "--cwd", "/w/proj", "--json"]);
  assert.equal(c.cmds.get("t1").list.length, 131);
  c.setText("/review");
  assert.deepEqual(c.slash().items.map((x) => x.name), ["review", "code-review", "adversarial-code-review"]);
});

test("right-panel quote bridge: mergeQuoteText and applyComposerQuote switch to lead, fill & focus", () => {
  assert.equal(mergeQuoteText("", "关于「A」(@t1)："), "关于「A」(@t1)：");
  assert.equal(mergeQuoteText("帮我看下", "关于「A」(@t1)："), "帮我看下\n关于「A」(@t1)：");
  assert.equal(mergeQuoteText("关于「A」(@t1)：", "关于「A」(@t1)："), "关于「A」(@t1)：");

  fake.spaces = [space("sp1", { tabs: [
    { id: "tb-orch", index: 1, name: "1", named: false, active: false, status: "idle", panes: 1, settled: false },
    { id: "tb-work", index: 2, name: "2", named: false, active: true, status: "working", panes: 1, settled: false },
  ] })];
  fake.agents = [
    agent("hc:t-orch", "idle", { space: "sp1", tab: "tb-orch", program: AGY }),
    agent("hc:t-work", "working", { space: "sp1", tab: "tb-work", program: CC }),
  ];
  fake.terminals = [
    { address: "t-orch", agent: "antigravity", state: "live" },
    { address: "t-work", agent: "claude-code", name: "worker-1", parent: "t-orch", state: "live" },
  ];
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[1]);
  let focused = false;
  c.input.focus = () => { focused = true; };
  const at = Date.now();
  fake.shared[KEY_QUOTE] = { text: "关于「解耦」(@t2qn)：", at };
  // First tick on worker switches to lead tab.
  assert.equal(applyComposerQuote(c, cx), false);
  assert.deepEqual(log.run[0], ["tab.select", { id: "tb-orch" }]);
  // Simulate tab switch complete; next tick fills quote and focuses.
  fake.spaces[0].tabs[0].active = true; fake.spaces[0].tabs[1].active = false;
  assert.equal(applyComposerQuote(c, cx), true);
  assert.equal(c.address, "hc:t-orch");
  assert.equal(c.input.value(), "关于「解耦」(@t2qn)：");
  assert.equal(focused, true);
  // Same timestamp is not applied twice.
  assert.equal(applyComposerQuote(c, cx), false);
});

test("native UI: lead chat folds & expands in place, worker never folds, sidebar pins lead + Resources, settings puts Quiet Lead chat first", async () => {
  fake.spaces = [space("sp1", { tabs: [
    { id: "tb-work", index: 1, name: "1", named: false, active: false, status: "working", panes: 1, settled: false },
    { id: "tb-orch", index: 2, name: "2", named: false, active: true, status: "idle", panes: 1, settled: false },
  ] })];
  fake.agents = [
    agent("hc:t-work", "working", { space: "sp1", tab: "tb-work", program: CC }),
    agent("hc:t-orch", "idle", { space: "sp1", tab: "tb-orch", program: AGY }),
  ];
  fake.terminals = [
    { address: "t-orch", agent: "antigravity", name: "主控", state: "live" },
    { address: "t-work", agent: "claude-code", name: "decouple-worker", parent: "t-orch", state: "live" },
  ];
  fake.shared[R.KEY_ON] = true;

  // Sidebar pins lead first, shows Lead badge + agy subtitle, indents worker with ↳, and keeps Resources button.
  const sideEl = new SideView(fakeCx()).render(fakeCx());
  const tabsBox = byId(sideEl, "side-tabs");
  const tabIds = tabsBox.kids.map((k) => k._a.id);
  assert.deepEqual(tabIds, ["side-tab-tb-orch", "side-tab-tb-work"]);
  assert.match(textOf(byId(sideEl, "side-tab-tb-orch")), /主控.*LEAD.*agy/);
  assert.match(textOf(byId(sideEl, "side-tab-tb-work")), /decouple-worker/);
  assert.equal(byId(sideEl, "side-tab-tb-orch")._a.pl, 26, "after the fold column");
  assert.equal(byId(sideEl, "side-tab-tb-work")._a.pl, SIDE_KID_PL);
  const tree = byId(sideEl, "side-tab-tb-work-tree");
  assert.equal(textOf(tree), "", "a line, not a ↳ glyph");
  assert.deepEqual(tree.kids.map((k) => k._a.id ?? k._a.w), ["side-tab-tb-work-line-0", SIDE_KID_ICON], "inline: the slot, then the mark");
  const slot = byId(sideEl, "side-tab-tb-work-line-0");
  assert.deepEqual([slot._a.w, slot._a.h, slot._a.mr, slot._a.border_l], [9, 26, 4, undefined], "a slot as tall as the row, in its flex flow, drawing nothing itself");
  const bend = byId(sideEl, "side-tab-tb-work-bend-0");
  assert.deepEqual([bend._a.border_l, bend._a.border_b, bend._a.rounded_bl, bend._a.border_color, bend._a.bg], [1.5, 1.5, 6, "#border", undefined],
    "the last child: one left + bottom border, rounded bottom-left (╰)");
  assert.deepEqual([bend._a.top, bend._a.h, bend._a.left, "absolute" in bend._a], [-1, 14, 0, true], "from across the 1 px row gap down to the mark's middle");
  assert.equal(byId(sideEl, "side-tab-tb-work-rail-0"), null, "the last child has no rail running on");
  assert.deepEqual(slots(sideEl, "side-tab-tb-work"), ["╰"]);
  assert.deepEqual(treeBits(byId(sideEl, "side-tab-tb-orch")), [], "the parent row draws no line: nothing pierces its pill");
  assert.equal(byId(sideEl, "side-orch-tb-orch")._a.rounded, 8, "the Lead badge is a pill");
  assert.ok(byId(sideEl, "resources"), "Resources button preserved in sidebar header");

  // Chat folds lead noise by default and expands in place on click; collapsed sidebar shows floating button.
  const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
  const header = { type: "header", protocol: 1, sidecar: "0.1.0", command: "feed" };
  const end = { type: "end", ok: true };
  fake.exec = (_c, args) => args[0] === "feed"
    ? jl(header, { type: "log", agent: "claude", path: "/l.jsonl", start: 0, size: 10, cursor: "c1" },
      { type: "splice", at: 0, count: 4 },
      { type: "row", id: "u1", k: "user", text: "开始", ts: 1 },
      { type: "row", id: "n1", k: "user", from: "t-work decouple-worker", text: "进度", ts: 2 },
      { type: "row", id: "tl1", k: "tools", chips: [{ text: "Bash", calls: [{ name: "Bash", done: true }] }], ts: 3 },
      { type: "row", id: "a1", k: "assistant", text: "已完成", ts: 4 }, end)
    : jl({ ...header, command: args[0] }, end);
  fake.shared[KEY_SIDEBAR] = false;
  const cx = fakeCx(); const chat = new ChatView(cx); await cx.settle(); chat.width = 900;
  const root = chat.render(cx);
  assert.ok(byId(root, "side-open"), "floating sidebar open button appears when sidebar is hidden");
  assert.deepEqual(chat.shownRows().map((r) => r.id), ["u1", FOLD + "n1", "a1"]);
  assert.match(textOf(lastList._args.render({ start: 1, end: 2 })[0]), /1 条 worker 备注 · 1 次工具调用 ▾/);
  chat.click(FOLD + "n1", cx);
  assert.deepEqual(chat.shownRows().map((r) => r.id), ["u1", FOLD + "n1", "n1", "tl1", "a1"]);

  // Settings shows its title and puts Quiet Lead chat first under CHAT.
  assert.equal(SECTIONS[0].parts[0][1][0], "orchestrator_mode");
  const setEl = new SettingsView(fakeCx()).render(fakeCx());
  assert.match(textOf(setEl), /^Loomr 设置 .*静默 Lead 对话/);
  assert.doesNotMatch(textOf(setEl), /Lead 模式/, "that name is the sidebar's filter");
});

test("sidebar tree: HC parent nesting incl. same-tab workers, ↳ indent per depth, Lead first, clicks focus the right tab/agent", () => {
  const tb = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: "idle", panes: 1, settled: false, ...extra });
  fake.spaces = [space("sp1", { tabs: [tb("tb-a", 1), tb("tb-orch", 2, { active: true, panes: 2 }), tb("tb-w2", 3), tb("tb-g", 4)] })];
  fake.agents = [
    agent("hc:t-solo", "idle", { tab: "tb-a", program: CC }),
    agent("hc:t-orch", "idle", { tab: "tb-orch", program: AGY }),
    agent("hc:t-kid", "working", { tab: "tb-orch", program: CC }),
    agent("hc:t-w2", "working", { tab: "tb-w2", program: CC }),
    agent("hc:t-g", "done", { tab: "tb-g", program: CC }),
  ];
  fake.terminals = [
    { address: "t-solo", agent: "claude-code", name: "solo", state: "live" },
    { address: "t-orch", agent: "antigravity", state: "live" },
    { address: "t-kid", agent: "claude-code", name: "same-tab-kid", parent: "hc:t-orch", state: "live" },
    { address: "t-w2", agent: "claude-code", name: "worker-2", parent: "t-orch", state: "live" },
    { address: "t-g", agent: "claude-code", name: "grandkid", parent: "t-w2", state: "live" },
  ];
  assert.deepEqual(sideRows().map((r) => [r.lead ? r.tab.id : r.agent.address, r.depth]),
    [["tb-orch", 0], ["hc:t-kid", 1], ["tb-w2", 1], ["tb-g", 2], ["tb-a", 0]]);

  const render = () => new SideView(fakeCx()).render(fakeCx());
  let el = render();
  const order = ["side-tab-tb-orch", "side-agent-t-kid", "side-tab-tb-w2", "side-tab-tb-g", "side-tab-tb-a"];
  assert.deepEqual(byId(el, "side-tabs").kids.map((k) => k._a.id), order, "Lead squad first, then the plain session, nothing between");
  assert.deepEqual(order.map((id) => byId(el, id)._a.pl), [26, 36, 36, 36, 26]);
  assert.deepEqual(order.map((id) => byId(el, id)._a.h), [30, 26, 26, 26, 30], "workers step down to 26px");
  assert.deepEqual(order.map((id) => byId(el, id)._a.text_size), [13, 12, 12, 12, 13]);
  assert.deepEqual(order.map((id) => slots(el, id)), [[], ["├"], ["╰"], ["", "╰"], []]);
  // ├: a rail down the whole row and across the gap into the next (no floating ╰ with a gap under it), plus its bend.
  const rail = byId(el, "side-agent-t-kid-rail-0");
  assert.deepEqual([rail._a.top, rail._a.bottom, rail._a.border_l, "absolute" in rail._a], [-1, 0, 1.5, true]);
  assert.deepEqual(treeBits(byId(el, "side-tab-tb-orch")), [], "the Lead parent row draws no line");
  assert.deepEqual(treeBits(byId(el, "side-tab-tb-a")), [], "a lone top row draws no line");
  assert.deepEqual(treeBits(byId(el, "side-tab-tb-w2")), ["side-tab-tb-w2-tree", "side-tab-tb-w2-line-0", "side-tab-tb-w2-bend-0"], "a parent kid: its own ╰ only, no stub down");
  assert.deepEqual(order.map((id) => byId(el, id)._a.mb ?? 0), [0, 0, 0, 7, 0], "a gap after the Lead squad, before the plain session");
  assert.equal(byId(el, "side-agent-t-kid")._a.text_color, "#dim", "an unselected worker is softer");
  assert.equal(byId(el, "side-tab-tb-a")._a.text_color, "#muted");
  assert.match(textOf(byId(el, "side-tab-tb-orch")), /^LEAD agy/, "a nameless Lead is titled LEAD");
  assert.match(textOf(byId(el, "side-agent-t-kid")), /same-tab-kid/);
  const nodes = (n) => [n, ...(n.kids ?? []).flatMap((k) => (k && typeof k === "object" ? nodes(k) : []))];
  assert.equal(nodes(el).some((n) => String(n._a?.id ?? "").startsWith("side-close-")), false, "no inline × on any row, shown tab included");
  assert.equal(byId(el, "side-tab-tb-orch")._a.bg, "#selected", "lead row is on while its own agent is shown");
  assert.equal(byId(el, "side-agent-t-kid")._a.bg, undefined);

  // A same-tab worker row focuses that agent's chat in place.
  byId(el, "side-agent-t-kid")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["agent.focus", { terminal: "hc:t-kid" }], ["layout.select", { stack: "screen", child: "chat" }]]);
  assert.equal(fake.shared[KEY_AGENT], "hc:t-kid");
  el = render();
  assert.equal(byId(el, "side-agent-t-kid")._a.bg, "#selected");
  assert.equal(byId(el, "side-tab-tb-orch")._a.bg, undefined);
  // Its lead row selects the tab and focuses the lead back.
  log.run = [];
  byId(el, "side-tab-tb-orch")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-orch" }], ["agent.focus", { terminal: "hc:t-orch" }], ["layout.select", { stack: "screen", child: "tab" }]]);
  // A tab row with no same-tab workers just selects its tab.
  log.run = [];
  byId(el, "side-tab-tb-g")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-g" }], ["layout.select", { stack: "screen", child: "chat" }]]);
  // From another tab, a same-tab worker row selects its tab first.
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-a"; });
  log.run = [];
  byId(render(), "side-agent-t-kid")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-orch" }], ["agent.focus", { terminal: "hc:t-kid" }], ["layout.select", { stack: "screen", child: "chat" }]]);
  // Its right-click menu only opens that agent's terminal (closing the tab would close its parent too).
  byId(render(), "side-agent-t-kid")._h.on_mouse_down_right({}, { stop_propagation() {} });
  assert.deepEqual(log.overlays.at(-1).props.items, [{ label: "打开终端", act: "terminal", args: { address: "hc:t-kid" } }]);
});

test("mods/loomr UI copy is Simplified Chinese: key files carry Chinese copy and old English UI strings are gone", () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const files = walk(modDir).filter((f) => f.endsWith(".js"));
  const code = (src) => src.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  const all = files.map((f) => [f, code(readFileSync(f, "utf8"))]);
  const text = all.map(([, src]) => src).join("\n");
  // Old English UI copy that used to live in the display code must be gone from mods/loomr.
  for (const old of ['"Loomr Settings"', '"Open terminal"', '"Copy message"', '"No resources yet"', '"Quiet Lead chat"', '"Rename Lead…"', '"Close tab"']) {
    assert.ok(!text.includes(old), `${old} still present in mods/loomr`);
  }
  for (const f of ["chat.js", "composer.js", "cards.js", "menu.js", "resources.js", "settings.js", "side.js", "viewer.js", "helpercard.js"]) {
    const src = all.find(([p]) => p.endsWith(f))?.[1] ?? "";
    assert.match(src, /\p{Script=Han}/u, f);
  }
});

test("red lines & packaging: MIT LICENSE intact, mod named loomr, dead modules gone, resources.js kept, zero legacy mod refs, herdr-app check passes", () => {
  // The mod builds on Flockbook (MIT, Minchen Lee): its LICENSE travels with the mod; the repo's own LICENSE stays.
  const license = readFileSync(join(modDir, "LICENSE"), "utf8");
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2026 Minchen Lee/);
  assert.ok(existsSync(join(repoRoot, "LICENSE")));

  const modJson = JSON.parse(readFileSync(join(modDir, "mod.json"), "utf8"));
  assert.equal(modJson.name, "loomr");
  assert.equal(modJson.title, "Loomr");

  for (const dead of ["needs.js", "overview.js", "since.js", "glance.js", "phone.js"]) {
    assert.ok(!existsSync(join(modDir, dead)), `${dead} should be deleted`);
  }
  for (const kept of ["resources.js", "pure.js", "loomr.js", "chat.js", "composer.js", "side.js", "top.js", "sidecar.js"]) {
    assert.ok(existsSync(join(modDir, kept)), `${kept} must exist`);
  }
  for (const f of readdirSync(modDir).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(join(modDir, f), "utf8");
    assert.doesNotMatch(src, /\bmod\s*(:|===)\s*"(flockbook|loomr-flockbook)"/, `${f} still references legacy mod name`);
    assert.doesNotMatch(src, /mods\/(flockbook|loomr-flockbook)\b/, `${f} still references legacy mods/ path`);
  }

  const check = spawnSync("herdr-app", ["check", modDir], { encoding: "utf8" });
  if (check.error?.code !== "ENOENT") {
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout + check.stderr, /check passed/);
  }
});
