// A Lead's name and number in the Herdr sidebar, as the web rail has them: the marker's name, else the one in Herdr, else LEAD and
// its engine; "#1" / "#2" when two of one workspace read the same; a rename in the row, saved through `loomr lead rename`.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { readMarkers, repeatTags } from "../../mods/loomr/pure.js";
import { agentLabel, isOrch } from "../../mods/loomr/loomr.js";
import { SideView } from "../../mods/loomr/side.js";
import { act, takeLeadRename, tabItems } from "../../mods/loomr/menu.js";

const AGY = { app: "antigravity", program: { key: "antigravity", name: "Antigravity", agent: true } };
const tb = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: "idle", panes: 1, settled: false, ...extra });
const term = (address, extra = {}) => ({ address, parent: null, agent: "antigravity", cwd: "/w/app", state: "live", ...extra });
const marks = (ids, names = {}) => { fake.shared["loomr.guarded"] = { at: Date.now(), ids, names }; };
const GUARD = /orchestrators/;
// One workspace with three agy agents on their own tabs; t1 and t2 are guarded.
beforeEach(() => {
  reset();
  fake.spaces = [space("app", { name: "app", tabs: [tb("a1", 1, { active: true }), tb("a2", 2), tb("a3", 3)] })];
  fake.agents = ["1", "2", "3"].map((n) => agent("hc:t" + n, "idle", { space: "app", tab: "a" + n, ...AGY }));
  fake.terminals = [term("t1"), term("t2"), term("t3")];
  marks(["t1", "t2"]);
});
const view = () => { const cx = fakeCx(), v = new SideView(cx); return { v, cx, el: () => v.render(cx) }; };
const rowText = (el, n) => textOf(byId(el, "side-tab-a" + n));
const click = (el, id, e = {}) => byId(el, id)._h.on_click(e, { ...fakeCx(), stop_propagation() {} });
const tick = () => new Promise((r) => setTimeout(r, 5));
// The CLI and the markers on disk: a rename answers `cli`, a marker read gives `disk`.
const answers = (cli, disk = "") => { fake.exec = (cmd, args) => (cmd === "loomr" ? (args[0] === "guard" ? { code: 2, stdout: "", stderr: "" } : cli) : { code: 0, stdout: disk, stderr: "" }); };
const renames = () => log.exec.filter(([cmd, args]) => cmd === "loomr" && args[0] === "lead").map(([, args]) => args);

test("readMarkers: a guarded terminal, its name, and a name-only marker that never guards", () => {
  const { ids, names } = readMarkers([
    's-1\t{"terminal":"t1","name":"Atlas"}', 's-2\t{"terminal":"hc:t2"}', 't3\t{"guard":false,"name":"Nova"}',
    's-4\t{"guard":false,"terminal":"t4","name":"Odd"}', "s-5\tnot json", "s-6\tnull", '{"terminal":"t7"}', "",
  ].join("\n"));
  assert.deepEqual([[...ids], names], [["t1", "t2", "t7"], { t1: "Atlas", t3: "Nova", t4: "Odd" }]);
});

test("repeatTags: numbered by terminal id inside one workspace, a lone one not at all", () => {
  assert.deepEqual(repeatTags([{ id: "t9", space: "a", label: "x" }, { id: "t2", space: "a", label: "x" }, { id: "t5", space: "b", label: "x" }, { id: "t6", space: "a", label: "y" }]), { t2: "#1", t9: "#2" });
});

test("two nameless Leads on one engine read LEAD agy #1 / #2; a name on one, or another engine, takes the numbers away", () => {
  const { el } = view();
  assert.deepEqual([rowText(el(), 1), rowText(el(), 2)], ["LEAD agy #1", "LEAD agy #2"]);
  assert.doesNotMatch(rowText(el(), 3), /LEAD|#/, "a plain session");
  marks(["t1", "t2"], { t1: "Atlas" });
  assert.deepEqual([rowText(el(), 1), rowText(el(), 2)], ["Atlas LEAD agy", "LEAD agy"]);
  marks(["t1", "t2"]);
  fake.terminals = [term("t1"), term("t2", { agent: "claude-code" }), term("t3")];
  fake.agents = fake.agents.map((a) => (a.address === "hc:t2" ? agent("hc:t2", "idle", { space: "app", tab: "a2" }) : a));
  assert.deepEqual([rowText(el(), 1), rowText(el(), 2)], ["LEAD agy", "LEAD claude"]);
});

test("one name on two Leads is numbered whatever the engine; the name Herdr has for the terminal counts too", () => {
  marks(["t1", "t2"], { t1: "Atlas", t2: "Atlas" });
  const { el } = view();
  assert.deepEqual([rowText(el(), 1), rowText(el(), 2)], ["Atlas LEAD agy #1", "Atlas LEAD agy #2"]);
  assert.equal(agentLabel(fake.agents[1]), "Atlas #2");
  marks(["t1", "t2"]);
  fake.terminals = [term("t1", { name: "release-desk" }), term("t2"), term("t3")];
  assert.deepEqual([rowText(el(), 1), rowText(el(), 2)], ["release-desk LEAD agy", "LEAD agy"]);
});

test("a name alone makes no Lead: no badge, no guard, no rename", () => {
  marks(["t1", "t2"], { t3: "Nova" });
  assert.equal(isOrch(fake.agents[2]), false);
  const { v, el } = view();
  assert.doesNotMatch(rowText(el(), 3), /Nova|LEAD/);
  click(el(), "side-tab-a3", { click_count: 2 });
  assert.equal(v.names.id, null);
});

test("the markers are read with their file names, and shared names come from them", async () => {
  fake.shared = {};
  answers({ code: 0, stdout: "", stderr: "" }, 's-1\t{"terminal":"t1"}\nt2\t{"guard":false,"name":"Nova"}\n');
  const { el } = view(); el(); await tick();
  assert.match(log.exec.find(([cmd]) => cmd === "sh")[1][1], GUARD);
  const { ids, names } = fake.shared["loomr.guarded"];
  assert.deepEqual([ids, names], [["t1"], { t2: "Nova" }]);
});

test("double click writes the name in the row: Enter saves it through loomr lead rename, and the row reads it at once", async () => {
  answers({ code: 0, stdout: '{"ok":true}', stderr: "" }, 's-1\t{"terminal":"t1","name":"Atlas desk"}\ns-2\t{"terminal":"t2"}\n');
  const { v, cx, el } = view();
  click(el(), "side-tab-a1", { click_count: 1 });
  assert.equal(byId(el(), "side-lead-name"), null, "one click only opens the tab");
  click(el(), "side-tab-a1", { click_count: 2 });
  assert.match(textOf(byId(el(), "side-tab-a1")), /^LEAD Default \(agy\)$/, "empty: what it goes back to");
  v.names.input.set_value("  Atlas \n desk ");
  v.names.input._h.submit({}, cx); await tick();
  assert.deepEqual(renames(), [["lead", "rename", "t1", "--name", "Atlas desk", "--json"]]);
  assert.equal(byId(el(), "side-lead-name"), null);
  assert.equal(rowText(el(), 1), "Atlas desk LEAD agy");
  assert.deepEqual(log.notify, []);
});

test("Esc and an unchanged name save nothing; an empty one clears it; leaving the field saves", async () => {
  marks(["t1", "t2"], { t1: "Atlas" });
  answers({ code: 0, stdout: '{"ok":true}', stderr: "" }, 's-1\t{"terminal":"t1"}\ns-2\t{"terminal":"t2"}\n');
  const { v, cx, el } = view(), open = () => { click(el(), "side-tab-a1", { click_count: 2 }); assert.equal(v.names.input.value(), "Atlas"); };
  open(); v.names.input.set_value("Other");
  byId(el(), "side-lead-name")._h["on_action:loomr_lead_name_close"]({}, cx); await tick();
  open(); v.names.input._h.submit({}, cx); await tick();
  assert.deepEqual(renames(), []);
  open(); v.names.input.set_value("");
  v.names.input._h.blur({}, cx); await tick();
  assert.deepEqual(renames(), [], "the click that opened it may blur it once");
  v.names.at = 0; v.names.input._h.blur({}, cx); await tick();
  assert.deepEqual(renames(), [["lead", "rename", "t1", "--name", "", "--json"]]);
  assert.equal(rowText(el(), 1), "LEAD agy #1");
});

test("a refused save says why and keeps the text to try again", async () => {
  answers({ code: 1, stdout: "", stderr: "no live lead in hc: t1\n" });
  const { v, cx, el } = view();
  click(el(), "side-tab-a1", { click_count: 2 }); v.names.input.set_value("Atlas");
  v.names.input._h.submit({}, cx); await tick();
  assert.equal(log.notify[0].body, "no live lead in hc: t1");
  assert.deepEqual([v.names.id, v.names.input.value(), v.names.was], ["t1", "Atlas", ""]);
});

test("the row's menu offers Rename Lead…, and the sidebar takes the ask once", () => {
  const items = tabItems(fake.spaces[0].tabs[0], { lead: "t1", list: fake.spaces[0].tabs });
  const item = items.find((i) => i?.label === "Rename Lead…");
  assert.deepEqual(item, { label: "Rename Lead…", act: "rename-lead", args: { id: "t1" } });
  assert.ok(!items.some((i) => i?.cmd === "tab.rename"), "a tab name the Lead's row would not show");
  assert.ok(tabItems(fake.spaces[0].tabs[2], {}).some((i) => i?.cmd === "tab.rename"));
  act(item);
  const { v, cx } = view();
  v.names.ask(cx);
  assert.equal(v.names.id, "t1");
  assert.equal(takeLeadRename(), null);
});
