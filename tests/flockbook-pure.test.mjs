import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visibleRows, foldLabel, shownIndexOf, pureFor, FOLD, orchestrators, guardedTerminals, realName, engineOf, agentTitle, tabTitle,
  orchestratorFirst, mergeQuoteText } from "../mods/loomr-flockbook/pure.js";
import { patchFiles, STEPS, withKeys } from "../mods/loomr-flockbook/patch.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const me = (id, text) => ({ id, k: "user", text });
const note = (id, from = "t2 docs-worker") => ({ id, k: "user", from, text: "<hc from> 协作 " + id });
const tools = (id, calls = 1) => ({ id, k: "tools", chips: [{ text: "Bash", calls: Array.from({ length: calls }, (_, i) => ({ name: "Bash", done: true, i })) }] });
const tool = (id) => ({ id, k: "tool", text: "Read" });
const say = (id, text = "汇报 " + id) => ({ id, k: "assistant", text });
const freeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === "object") freeze(v); return Object.freeze(o); };
const ids = (rows) => rows.map((r) => r.id);
const real = (rows) => rows.filter((r) => r.k !== "fold");

test("orchestrator: <hc> notes and tool calls fold into one row; every owner message and assistant report stays", () => {
  const rows = freeze([me("q1"), note("n1"), tools("t1", 3), note("n2"), tool("t2"), tools("t3", 1), say("a1"), me("q2"), say("a2")]);
  const out = visibleRows(rows, { pure: true });
  assert.deepEqual(ids(out), ["q1", FOLD + "n1", "a1", "q2", "a2"]);
  const f = out[1];
  assert.deepEqual([f.k, f.count, f.notes, f.tools, ids(f.items)], ["fold", 5, 2, 5, ["n1", "t1", "n2", "t2", "t3"]]);
  assert.equal(foldLabel(f), "2 quiet worker notes · 5 tool calls ▾");
  assert.equal(foldLabel(f, true), "2 quiet worker notes · 5 tool calls ▴");
  assert.equal(foldLabel({ notes: 0, tools: 4 }), "4 quiet tool calls ▾");
});

test("interleaved: owner asks, an <hc> lands mid-answer, the answer still shows, in order", () => {
  const rows = freeze([me("q1"), say("a1-start"), note("n1"), tools("t1"), say("a1-end"), note("n2"), me("q2"), tools("t2"), note("n3"), say("a2")]);
  const out = visibleRows(rows, { pure: true });
  assert.deepEqual(ids(real(out)), ["q1", "a1-start", "a1-end", "q2", "a2"]);
  assert.deepEqual(ids(out), ["q1", "a1-start", FOLD + "n1", "a1-end", FOLD + "n2", "q2", FOLD + "t2", "a2"]);
});

test("only blank assistant placeholders go; their neighbours' noise is one fold", () => {
  const rows = freeze([me("q"), tools("t1"), say("blank", "  \n "), note("n1"), say("a")]);
  assert.deepEqual(ids(visibleRows(rows, { pure: true })), ["q", FOLD + "t1", "a"]);
  assert.equal(visibleRows(rows, { pure: true })[1].count, 2);
});

// The machine as hc ls --json had it (2026-12-09): nawaban has three top-level agy terminals, t237 started the two workers.
const TERMS = [
  { address: "t237", agent: "antigravity", cwd: "/Users/victor/nawaban", state: "live" },
  { address: "t22r", agent: "antigravity", cwd: "/Users/victor/nawaban", name: "nawaban-100x-agy", state: "live" },
  { address: "t2df", agent: "antigravity", cwd: "/Users/victor/nawaban", state: "live" },
  { address: "t2kq", agent: "claude-code", cwd: "/Users/victor/loomr-loomr-flockbook-orch-id", name: "loomr-flockbook-orch-id", parent: "t237", state: "live" },
  { address: "t1fh", agent: "claude-code", cwd: "/Users/victor/商务中心/roubao", state: "live" },
  { address: "t21y", agent: "claude-code", cwd: "/Users/victor/商务中心/roubao-roubao-site-v2", name: "roubao-site-v2", parent: "t1fh", state: "live" },
  { address: "t3aa", agent: "claude-code", cwd: "/Users/victor/solo", state: "live" },
];
const AGY = { key: "antigravity", name: "Antigravity" }, CC = { key: "claude", name: "Claude Code" };
const agent = (address, space, program, tab_name = "1", extra = {}) => ({ address, space, space_name: space, program, app: null, tab: space + "/" + tab_name, tab_name, pane_name: null, ...extra });
const AGENTS = [agent("hc:t237", "nawaban", AGY, "5"), agent("hc:t22r", "nawaban", AGY, "3"), agent("hc:t2df", "nawaban", AGY, "4"),
  agent("hc:t2kq", "nawaban", CC, "5"), agent("hc:t1fh", "roubao", CC, "1"), agent("hc:t21y", "roubao", CC, "roubao-site-v2"), agent("hc:t3aa", "solo", CC, "1")];
const term = (a) => TERMS.find((k) => "hc:" + k.address === a.address);

test("orchestrator: top level and (started a live worker, loomr guard on, or its space's only top-level agent)", () => {
  assert.deepEqual([...orchestrators(AGENTS, TERMS)].sort(), ["t1fh", "t237", "t3aa"]);
  // A guard marker makes a top-level agent one; never a worker. A finished worker does not count.
  assert.ok(orchestrators(AGENTS, TERMS, new Set(["t22r"])).has("t22r"));
  assert.ok(!orchestrators(AGENTS, TERMS, new Set(["t2kq"])).has("t2kq"));
  const dead = TERMS.map((k) => (k.parent === "t1fh" ? { ...k, state: "exited" } : k));
  assert.ok(!orchestrators([...AGENTS, agent("hc:t9", "roubao", CC)], dead).has("t1fh"));
  assert.deepEqual(guardedTerminals('{"ts":"x","terminal":"t1fh","cwd":"/r"}\n{"terminal":"hc:t22r"}\nnot json\n{}\n'), new Set(["t1fh", "t22r"]));
});

test("Lead mode: on by default for an orchestrator, off in settings turns it off, a worker never folds", () => {
  const orch = orchestrators(AGENTS, TERMS);
  assert.equal(pureFor(orch.has("t237")), true);
  assert.equal(pureFor(orch.has("t237"), true), true);
  assert.equal(pureFor(orch.has("t237"), false), false);
  assert.equal(pureFor(orch.has("t2kq"), true), false);
  // A worker's window is mostly <hc> notes: not pure, so not empty. Same array back, nothing copied.
  const rows = freeze([note("n1"), tools("t1"), say("w1")]);
  assert.equal(visibleRows(rows, { pure: pureFor(orch.has("t2kq")) }), rows);
});

test("names: the terminal's own name beats the program's; an unnamed Lead is LEAD · agy, never Antigravity", () => {
  const orch = orchestrators(AGENTS, TERMS);
  const title = (a) => agentTitle(a, term(a), { orchestrator: orch.has(a.address.slice(3)) });
  assert.deepEqual(AGENTS.map(title), ["LEAD", "nawaban-100x-agy", "Antigravity", "loomr-flockbook-orch-id", "LEAD", "roubao-site-v2", "LEAD"]);
  // A folder that says more than the space's name is the name; a pane name someone set beats it.
  assert.equal(agentTitle(agent("hc:x", "nawaban", CC), { cwd: "/w/nawaban-hotfix" }, { orchestrator: true }), "nawaban-hotfix");
  assert.equal(agentTitle(agent("hc:x", "nawaban", CC, "1", { pane_name: "审稿" }), { cwd: "/w/nawaban-hotfix" }), "审稿");
  assert.deepEqual(["5", "tb3", "Antigravity", "Claude Code", "claude", "agy", " ", null].map((s) => realName(s)), Array(8).fill(null));
  assert.equal(realName("nawaban", ["nawaban"]), null);
  assert.equal(realName("roubao-site-v2"), "roubao-site-v2");
  assert.deepEqual([engineOf(null, TERMS[0]), engineOf(null, TERMS[3]), engineOf({ app: "codex" }, null)], ["agy", "claude", "codex"]);
  // A tab someone named keeps its name; a numbered one takes its agent's; an empty one its number.
  const t5 = { id: "nawaban/5", name: "5", named: false }, mine = { id: "x", name: "发版", named: true };
  assert.equal(tabTitle(t5, AGENTS[0], TERMS[0], { orchestrator: true }), "LEAD");
  assert.equal(tabTitle(mine, AGENTS[0], TERMS[0], { orchestrator: true }), "发版");
  assert.equal(tabTitle({ id: "y", name: "Antigravity", named: true }, AGENTS[1], TERMS[1]), "nawaban-100x-agy");
  assert.equal(tabTitle({ id: "z", name: "7", named: false }, null, null), "7");
});

test("sidebar order: the orchestrator's tabs first, the rest in herdr's order", () => {
  const tabs = ["1", "2", "3", "4", "5"].map((id) => ({ id }));
  assert.deepEqual(orchestratorFirst(tabs, (t) => t.id === "5").map((t) => t.id), ["5", "1", "2", "3", "4"]);
  assert.deepEqual(orchestratorFirst(tabs, () => false).map((t) => t.id), ["1", "2", "3", "4", "5"]);
});

test("loomr.js: no 纯 1v1 switch on screen; the sidebar draws the LEAD badge, the engine, workers set in", () => {
  const src = readFileSync(join(root, "mods/loomr-flockbook/loomr.js"), "utf8");
  for (const gone of ["纯 1v1", "全部", "loomr-pure", "pureToggle", "togglePure", "KEY_PURE"]) assert.ok(!src.includes(gone), gone);
  assert.match(src, /orchestratorFirst\(spaceTabs\(\)/);
  assert.match(src, /child\("LEAD"\)/);
  assert.match(src, /engineOf\(a, termOf\(a\.address\)\)/);
  assert.match(src, /\.pl\(isWorker\(a\) \? 22 : 10\)/);
  assert.match(src, /setting\("orchestrator_mode"\)/);
});

test("one fold opens in place; pure off gives the rows back; the feed's rows are never touched", () => {
  const rows = freeze([me("q1"), note("n1"), tools("t1"), say("a1"), note("n2"), say("a2")]);
  const before = JSON.stringify(rows);
  const closed = visibleRows(rows, { pure: true });
  const open = visibleRows(rows, { pure: true, expandedFolds: new Set([FOLD + "n1"]) });
  assert.deepEqual(ids(open), ["q1", FOLD + "n1", "n1", "t1", "a1", FOLD + "n2", "a2"]);
  assert.equal(open[2], rows[1]);   // the rows themselves, not copies: heights cached per row still hit
  assert.equal(shownIndexOf(closed, "t1"), 1);
  assert.equal(shownIndexOf(open, "t1"), 3);
  assert.equal(shownIndexOf(closed, "nope"), -1);
  assert.equal(visibleRows(rows, { pure: false }), rows);
  assert.equal(JSON.stringify(rows), before);
});

// Property: for any rows, pure keeps every non-noise, non-blank row in order; the folds hold exactly the noise, in
// order; all folds open gives every non-blank row back in order; pure off is the identity.
test("property: random feeds (2000 runs)", () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  const kinds = [(i) => me("u" + i), (i) => note("n" + i), (i) => tools("t" + i, 1 + rnd(4)), (i) => tool("x" + i), (i) => say("a" + i),
    (i) => say("b" + i, ""), (i) => ({ id: "s" + i, k: "sep", text: "—" }), (i) => ({ id: "p" + i, k: "perm", perm: { state: "pending" } })];
  for (let run = 0; run < 2000; run++) {
    const rows = freeze(Array.from({ length: rnd(30) }, (_, i) => kinds[rnd(kinds.length)](i)));
    const noise = (r) => (r.k === "user" && r.from != null) || r.k === "tools" || r.k === "tool";
    const blank = (r) => r.k === "assistant" && !r.text.trim();
    const out = visibleRows(rows, { pure: true });
    assert.deepEqual(ids(real(out)), ids(rows.filter((r) => !noise(r) && !blank(r))));
    assert.deepEqual(out.filter((r) => r.k === "fold").flatMap((f) => ids(f.items)), ids(rows.filter(noise)));
    for (let i = 1; i < out.length; i++) assert.ok(!(out[i].k === "fold" && out[i - 1].k === "fold"), "two folds touch");
    const all = new Set(out.filter((r) => r.k === "fold").map((r) => r.id));
    assert.deepEqual(ids(real(visibleRows(rows, { pure: true, expandedFolds: all }))), ids(rows.filter((r) => !blank(r))));
    assert.equal(visibleRows(rows, { pure: false }), rows);
  }
});

test("layouts/loomr.json: left/middle on the standalone loomr mod · no top bar · spec01-panel on the right", () => {
  const layout = JSON.parse(readFileSync(join(root, "layouts/loomr.json"), "utf8"));
  const nodes = (n) => [n, ...(n.children ?? []).flatMap(nodes)];
  const byId = Object.fromEntries(nodes(layout).map((n) => [n.id, n]));
  assert.deepEqual(layout.children.map((n) => n.id), ["sidebar", "work", "panel"]);
  assert.deepEqual(layout.theme, { light: "flockbook-light", dark: "flockbook" });
  for (const [id, view] of [["side", "side"], ["chat", "chat"]]) assert.deepEqual(byId[id].content, { mod: "loomr", props: { view } });
  // mods/loomr has no needs or overview view: a block naming one would only render "unknown view".
  assert.equal(byId.needs, undefined);
  assert.equal(byId.overview, undefined);
  assert.equal(byId.top, undefined);
  assert.ok(nodes(layout).every((n) => n.content?.props?.view !== "top"), "a top view is left");
  assert.ok(nodes(layout).every((n) => !/flockbook/.test(n.content?.mod ?? "")), "names a flockbook mod");
  assert.deepEqual(byId.panel.content, { mod: "spec01-panel", props: { skin: "linear-light" } });
});

test("layouts/loomr-flockbook.json: sidebar (tabs, tools, window drag) · chat stack with no top bar · spec01-panel, Flockbook's themes", () => {
  const layout = JSON.parse(readFileSync(join(root, "layouts/loomr-flockbook.json"), "utf8"));
  const nodes = (n) => [n, ...(n.children ?? []).flatMap(nodes)];
  const byId = Object.fromEntries(nodes(layout).map((n) => [n.id, n]));
  assert.deepEqual(layout.children.map((n) => n.id), ["sidebar", "work", "panel"]);
  assert.deepEqual(layout.theme, { light: "flockbook-light", dark: "flockbook" });
  assert.deepEqual([byId.sidebar.size, byId.sidebar.hidden, byId.side.content], [{ px: 250 }, false, { mod: "loomr-flockbook", props: { view: "side" } }]);
  assert.equal(byId.side.window_drag, true);
  // No 56 px top bar: the screen stack is the whole middle column.
  assert.equal(byId.top, undefined);
  assert.deepEqual(byId.work.children.map((n) => n.id), ["screen"]);
  assert.equal(byId.screen.size, undefined);
  assert.ok(nodes(layout).every((n) => n.content?.props?.view !== "top"), "a top view is left");
  assert.deepEqual([byId.screen.type, byId.screen.active, byId.screen.children.map((n) => n.id)], ["stack", "chat", ["chat", "needs", "overview", "tab"]]);
  for (const v of ["chat", "needs", "overview"]) assert.deepEqual(byId[v].content, { mod: "loomr-flockbook", props: { view: v } });
  assert.equal(byId["tab-panes"].content.tab, "active");
  assert.deepEqual([byId.panel.size, byId.panel.min, byId.panel.max, byId.panel.hidden, byId.panel.content],
    [{ px: 380 }, 300, 560, false, { mod: "spec01-panel", props: { skin: "linear-light" } }]);
  assert.ok(nodes(layout).every((n) => n.content?.mod !== "flockbook"), "names the original mod");
});

// The installed Flockbook, when this machine has one: every edit still fits it.
const home = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app");
const fb = join(home, "mods/flockbook");
const have = existsSync(join(fb, "main.js"));
const readMod = (dir) => Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(join(dir, f), "utf8")]));

test("patch.js fits the installed Flockbook and leaves no block on the original mod", { skip: !have && "no Flockbook installed" }, () => {
  const out = patchFiles(readMod(fb));
  for (const [f, s] of Object.entries(out)) assert.doesNotMatch(s, /\bmod\s*(:|===)\s*"flockbook"/, f);
  assert.match(out["state.js"], /KEY_SIDEBAR = "loomr-flockbook\.sidebar"/);
  assert.match(out["state.js"], /const MOD = "mods\/loomr-flockbook"/);
  assert.match(out["chat.js"], /case "fold": return this\.fold\(row, t\)/);
  assert.match(out["estimate.js"], /case "fold": return CHIP_ROW;/);
  assert.match(out["config.js"], /"flockbook\.config"/);   // data stays shared with Flockbook
  // Lead mode: a setting, on by default, first under Chat; no on-screen switch anywhere in the build.
  assert.match(out["config.js"], /orchestrator_mode: true \};/);
  assert.match(out["config.js"], /orchestrator_mode: \[true, false\] \};/);
  assert.match(out["settings.js"], /\{ key: "orchestrator_mode", title: "Lead mode"/);
  assert.match(out["settings.js"], /\["CHAT", \["orchestrator_mode", "text_size", "status_row"\]\]/);
  for (const [f, s] of Object.entries(out)) assert.ok(!s.includes("纯 1v1"), f);
  // Real names everywhere Flockbook names a tab or an agent.
  assert.match(out["state.js"], /export function tabLabel\(tab\) \{\n  return tabLabelOf\(tab\);\n\}/);
  assert.match(out["state.js"], /return agentLabel\(a\);/);
  assert.match(out["state.js"], /import \{ tabLabelOf, agentLabel \} from "\.\/loomr\.js";/);
  // The top bar's work, moved: no bar height, the sidebar's tabs and tools, the badge polled from the sidebar.
  assert.match(out["top.js"], /export const BAR_H = 0;/);
  assert.match(out["top.js"], /if \(view !== "side"\) return;/);
  assert.match(out["top.js"], /setAgentOrder\(order\)/);
  assert.match(out["state.js"], /setShared\("loomr-flockbook\.window\.width", w\)/);
  assert.match(out["side.js"], /startTop\(cx, this\.top, "side"\)/);
  assert.match(out["side.js"], /sideTabs\(t, this\.floating\)/);
  assert.match(out["side.js"], /\.child\(sideTools\(t\)\)/);
  assert.doesNotMatch(out["side.js"], /BAR_H/);
  for (const f of ["chat.js", "needs.js", "overview.js"]) assert.match(out[f], /when\(sideHidden\(\), \(el\) => el\.child\(sideButton\(t\)\)\)/, f);
  // 减法: the Since you left card, the Needs you / Overview rows and the sidebar update line are gone.
  assert.match(out["chat.js"], /\.when\(false, \(el\) =>/);
  assert.doesNotMatch(out["side.js"], /side-needs|side-overview/);
  assert.match(out["side.js"], /const update = null;/);
  // An update that moves one anchor: nothing is patched, the error names it.
  const moved = readMod(fb);
  moved["chat.js"] = moved["chat.js"].replace(STEPS[1][1], "/* moved */");
  assert.throws(() => patchFiles(moved), /chat\.js: 0 ×/);
});

test("loomr.composer.quote: patch.js anchors composer.js, loomr.js listens to shared quote and calls setText + focus, mergeQuoteText dedupes", { skip: !have && "no Flockbook installed" }, () => {
  // Pure mergeQuoteText behavior.
  assert.equal(mergeQuoteText("", "关于「官网上线」(@t21)："), "关于「官网上线」(@t21)：");
  assert.equal(mergeQuoteText("   ", "关于「A」(@t1)："), "关于「A」(@t1)：");
  assert.equal(mergeQuoteText("帮我看下", "关于「A」(@t1)："), "帮我看下\n关于「A」(@t1)：");
  assert.equal(mergeQuoteText("帮我看下\n", "关于「A」(@t1)："), "帮我看下\n关于「A」(@t1)：");
  assert.equal(mergeQuoteText("关于「A」(@t1)：", "关于「A」(@t1)："), "关于「A」(@t1)：");
  assert.equal(mergeQuoteText("已有内容", ""), "已有内容");

  // Patch anchor verification against the real installed Flockbook composer.js.
  const out = patchFiles(readMod(fb));
  assert.match(out["composer.js"], /watchComposerQuote\(this, _cx\);/);
  assert.match(out["composer.js"], /import \{ watchComposerQuote, skillList \} from "\.\/loomr\.js";/);

  // Moving the composer.js anchor fails cleanly naming composer.js.
  const composerStep = STEPS.find(([f]) => f === "composer.js");
  assert.ok(composerStep, "STEPS includes a composer.js patch");
  const movedComposer = readMod(fb);
  movedComposer["composer.js"] = movedComposer["composer.js"].replace(composerStep[1], "/* moved composer */");
  assert.throws(() => patchFiles(movedComposer), /composer\.js: 0 ×/);

  // loomr.js listens to shared("loomr.composer.quote"), tracks quoteAt, calls setText + focus.
  const loomrSrc = readFileSync(join(root, "mods/loomr-flockbook/loomr.js"), "utf8");
  assert.match(loomrSrc, /export const KEY_QUOTE = "loomr\.composer\.quote";/);
  assert.match(loomrSrc, /shared\(KEY_QUOTE\)/);
  assert.match(loomrSrc, /q\.at === composer\.quoteAt/);
  assert.match(loomrSrc, /composer\.setText\(next\)/);
  assert.match(loomrSrc, /composer\.input\.focus\?\.\(\)/);
});

test("keys: Flockbook's layout keys, sent to this copy, added once and never over the person's own", () => {
  const keys = { global: { a: "x" }, "layout:flockbook": { "cmd-f": "flockbook.find", "cmd-t": "tab.new", "cmd-r": { command: "layout.resize", args: {} } } };
  const next = withKeys(keys);
  assert.deepEqual(next["layout:loomr-flockbook"], { "cmd-f": "loomr-flockbook.find", "cmd-t": "tab.new", "cmd-r": { command: "layout.resize", args: {} } });
  assert.deepEqual(next["layout:flockbook"], keys["layout:flockbook"]);
  assert.equal(withKeys(next), null);
  assert.equal(withKeys({ ...keys, "layout:loomr-flockbook": { "cmd-f": "mine" } }), null);
  assert.equal(withKeys({ global: {} }), null);
});

const tree = (dir) => {
  const h = createHash("sha256");
  const walk = (d) => { for (const f of readdirSync(d).sort()) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : h.update(f + "\0").update(readFileSync(p)); } };
  walk(dir);
  return h.digest("hex");
};

const herdrApp = Bun.which("herdr-app");
test("herdr-app check loads the built loomr-flockbook", { skip: (!have && "no Flockbook installed") || (!herdrApp && "no herdr-app"), timeout: 60_000 }, async () => {
  const { build } = await import("../mods/loomr-flockbook/patch.js");
  const tmp = mkdtempSync(join(tmpdir(), "loomr-flockbook-check-"));
  try {
    const dst = join(tmp, "loomr-flockbook"), before = tree(fb);
    build(fb, dst);
    assert.equal(tree(fb), before, "the installed Flockbook changed");
    const p = Bun.spawnSync([herdrApp, "check", dst], { stdout: "pipe", stderr: "pipe" });
    assert.equal(p.exitCode, 0, p.stdout.toString() + p.stderr.toString());
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("install.sh twice in a throwaway HOME: same build, Flockbook's own files untouched", { skip: !have && "no Flockbook installed", timeout: 180_000 }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "loomr-flockbook-install-"));
  try {
    const src = join(tmp, "src"), app = join(tmp, "app");
    for (const d of ["cli", "mods", "layouts", "themes", "skills", "web/dist", "install.sh"]) cpSync(join(root, d), join(src, d), { recursive: true, filter: (p) => !p.includes("/kit/") });
    mkdirSync(join(app, "mods"), { recursive: true });
    cpSync(fb, join(app, "mods/flockbook"), { recursive: true, dereference: true });
    writeFileSync(join(app, "keys.json"), JSON.stringify({ global: { "cmd-t": "tab.new" }, "layout:flockbook": { "cmd-b": "flockbook.sidebar", "cmd-w": "tab.close" } }));
    const env = { ...process.env, HOME: join(tmp, "home"), HERDR_APP_HOME: app, LOOMR_SKIP_MODFEED: "1" }; // no network
    mkdirSync(env.HOME);
    const fbBefore = tree(join(app, "mods/flockbook"));
    const run = () => { const p = Bun.spawnSync(["sh", join(src, "install.sh")], { env, stdout: "pipe", stderr: "pipe" }); return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() }; };
    const one = run();
    assert.equal(one.code, 0, one.out);
    const built = tree(join(app, "mods/loomr-flockbook"));
    const keys = readFileSync(join(app, "keys.json"), "utf8");
    assert.deepEqual(JSON.parse(keys)["layout:loomr-flockbook"], { "cmd-b": "loomr-flockbook.sidebar", "cmd-w": "tab.close" });
    const two = run();
    assert.equal(two.code, 0, two.out);
    assert.equal(tree(join(app, "mods/loomr-flockbook")), built);
    assert.equal(readFileSync(join(app, "keys.json"), "utf8"), keys);
    assert.match(two.out, /ok {5}.*layouts\/loomr-flockbook\.json/);
    assert.equal(readlinkSync(join(app, "layouts/loomr-flockbook.json")), join(src, "layouts/loomr-flockbook.json"));
    assert.equal(tree(join(app, "mods/flockbook")), fbBefore);
    assert.ok(existsSync(join(app, "mods/loomr-flockbook/pure.js")));
    // A folder at the target that loomr did not build is never replaced.
    rmSync(join(app, "mods/loomr-flockbook"), { recursive: true });
    mkdirSync(join(app, "mods/loomr-flockbook"));
    const three = run();
    assert.notEqual(three.code, 0);
    assert.match(three.out, /refuse: .*loomr-flockbook exists and was not built by loomr/);
    // No Flockbook: install still passes, and links no loomr-flockbook layout.
    rmSync(join(app, "mods"), { recursive: true }); rmSync(join(app, "layouts"), { recursive: true });
    const four = run();
    assert.equal(four.code, 0, four.out);
    assert.match(four.out, /skip {3}loomr-flockbook: no Flockbook/);
    assert.ok(!existsSync(join(app, "layouts/loomr-flockbook.json")));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
