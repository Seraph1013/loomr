import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { KEY_WORK, shareDesk } from "../../core/gate.js";
import { sideRows, orchSpaces, isSpaceOpen, setSpaceOpen } from "../../mods/loomr/loomr.js";
import { SideView } from "../../mods/loomr/side.js";

const tb = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: "idle", panes: 1, settled: false, ...extra });
const term = (address, cwd, extra = {}) => ({ address, cwd, state: "live", status: "working", agent: "claude", ...extra });
const work = (title, extra = {}) => ({ title, asks: false, updated: "2026-01-01", ...extra });
const keys = (id) => sideRows(fake.spaces.find((s) => s.id === id)).map((r) => `${r.key}:${r.depth}`);
beforeEach(() => {
  reset();
  fake.spaces = [space("app", { name: "app", folder: "C:\\work\\app", active: true, tabs: [tb("app/1", 1, { active: true })] }), space("api", { name: "api", folder: "C:\\work\\app-api", tabs: [] })];
  fake.panes = [{ tab: "app/1", terminal: "sh" }];
  fake.terminals = [term("sh", "C:\\work\\app", { agent: null, status: null })];
});

test("a running worker of a repo without a Lead is listed: under the shell that sent it, or in the space of its folder", () => {
  fake.terminals.push(term("w1", "c:/work/app-login", { parent: "sh" }), term("w2", "C:/work/app-api-fix"), term("w3", "C:/work/app"), term("g", "C:/x", { parent: "w3" }), term("idle", "C:/work/app"), term("dead", "C:/work/app", { state: "exited" }), term("far", "D:/else"));
  fake.shared[KEY_WORK] = Object.fromEntries(["w1", "w2", "w3", "dead", "far"].map((k) => [k, work("task " + k)]));
  assert.deepEqual(keys("app"), ["tab:app/1:0", "w1:1", "w3:0", "g:1"]);
  assert.deepEqual(keys("api"), ["w2:0"]);
  assert.match(textOf(new SideView(fakeCx()).render(fakeCx())), /task w1.*task w3.*task w2/s);
  assert.equal(orchSpaces().size, 0);
});

test("a space with only such a worker starts open and can be shut", () => {
  const api = fake.spaces[1];
  assert.equal(isSpaceOpen(api), false);
  fake.terminals = [...fake.terminals, term("w2", "C:/work/app-api-fix")]; fake.shared[KEY_WORK] = { w2: work("x") };
  assert.equal(isSpaceOpen(api), true);
  setSpaceOpen(api, false); assert.equal(isSpaceOpen(api), false);
  setSpaceOpen(api, true); assert.equal(isSpaceOpen(api), true);
});

test("a Lead keeps its own workers and its own look; nothing is listed twice", () => {
  fake.spaces[1].tabs = [tb("api/1", 1)];
  fake.agents = [agent("lead", "working", { space: "api", tab: "api/1" })]; fake.panes.push({ tab: "api/1", terminal: "lead" });
  fake.terminals.push(term("lead", "C:/work/app-api"), term("w1", "C:/work/app-login", { parent: "lead" }), term("w3", "C:/work/app-api-z"));
  fake.shared["loomr.guarded"] = { ids: ["lead"], names: {}, cwds: { lead: "C:/work/app-api" } };
  fake.shared[KEY_WORK] = { w1: work("one"), w3: work("three") };
  assert.deepEqual(keys("app"), ["tab:app/1:0"]);
  assert.deepEqual(keys("api").slice(0, 2), ["lead:0", "w1:1"]);
  assert.equal([...keys("app"), ...keys("api")].filter((k) => k.startsWith("w3")).length, 1);
});

test("the sidebar marks a worker that runs without a sandbox", () => {
  const shared = {};
  shareDesk({ leads: {}, gates: {}, threads: [{ thread: "A", title: "bare", terminal: "w1", status: "OPEN", updated: "2", unconfined: true }, { thread: "B", title: "boxed", terminal: "w2", status: "OPEN", updated: "2", unconfined: false }] }, (k) => shared[k], (k, v) => { shared[k] = v; }, 1);
  assert.deepEqual([shared[KEY_WORK].w1.unconfined, "unconfined" in shared[KEY_WORK].w2], [true, false]);
  fake.terminals.push(term("w1", "C:/work/app", { parent: "sh" }), term("w2", "C:/work/app", { parent: "sh" })); fake.shared[KEY_WORK] = shared[KEY_WORK];
  const el = new SideView(fakeCx()).render(fakeCx());
  assert.match(textOf(byId(el, "side-agent-w1")), /bare.*Not isolated/); assert.doesNotMatch(textOf(byId(el, "side-agent-w2")), /Not isolated/);
});

test("a worker whose branch the automatic check sent back is a failed one in the sidebar too, by what the right panel goes by", () => {
  const shared = {}, bounce = { id: "2", kind: "attempt_bounce", role: "system", gate: "check", ts: "2026-01-02", evidence: { exit: 1 } }, sent = { id: "1", kind: "dispatch", ts: "2026-01-01" };
  const share = (events) => shareDesk({ leads: {}, gates: {}, events, threads: [{ thread: "A", title: "bad", terminal: "w1", status: "OPEN", updated: "2", terminal_status: "done" }] }, (k) => shared[k], (k, v) => { shared[k] = v; }, 1);
  share(new Map([["A", { events: [sent, bounce] }]])); assert.equal(shared[KEY_WORK].w1.failed, true);
  fake.terminals.push(term("w1", "C:/work/app", { parent: "sh", status: "done" })); fake.shared[KEY_WORK] = shared[KEY_WORK];
  const marks = (el, out = []) => { if (el?._a?.path) out.push(el._a.path); (el?.kids ?? []).forEach((k) => marks(k, out)); return out; };
  const row = byId(new SideView(fakeCx()).render(fakeCx()), "side-agent-w1"); assert.ok(marks(row).some((p) => /close\.svg/.test(p))); assert.ok(!marks(row).some((p) => /check\.svg/.test(p)));
  share(new Map([["A", { events: [sent, bounce, { ...sent, id: "3", ts: "2026-01-03" }] }]])); assert.ok(!shared[KEY_WORK].w1.failed, "sent out again");
});
