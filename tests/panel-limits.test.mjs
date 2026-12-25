import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stageMod } from "./stage-mod.mjs";
import { fake, reset } from "./loomr/stub/herdr.mjs";
import { byId, textOf } from "./loomr/stub/ui.mjs";
import { fakeCx } from "./loomr/fake-cx.mjs";

const WORDS = "say \"hi\" `x`\n\n  keep  two spaces\n\u6279\u51c6", now = () => Date.now(), soon = () => new Date(Date.now() + 2 * 864e5).toISOString().replace(/\.\d+Z$/, "+00:00");
async function rig({ limits = [], threads = [], events = [], words = {}, folder = "C:/work/app" } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "panel-limits-"));
  stageMod(fileURLToPath(new URL("../", import.meta.url)), "spec01-panel", dir);
  const { default: Panel } = await import(join(dir, "main.js"));
  reset(); fake.shared["loomr.locale"] = "en"; fake.spaces = [{ id: "s1", name: "app", folder, active: true, tabs: [] }];
  const sent = [], state = { limits, answer: { code: 0, stdout: "in force t1\n", stderr: "" } };
  fake.exec = (_c, args) => {
    if (args[0] === "view") return { code: 0, stderr: "", stdout: JSON.stringify({ threads, events: Object.fromEntries(events), ...(state.limits.length ? { limits: state.limits } : {}) }) };
    if (args[0] === "words") return { code: 0, stderr: "", stdout: JSON.stringify(words[args[1]] ?? []) };
    if (args[0] === "limit") { sent.push(args); return state.answer; }
    return { code: 0, stdout: "[]", stderr: "" };
  };
  const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Panel(); panel.init({}, cx); await cx.settle();
  panel.dirty = true; panel.loading = 0; panel.tick(cx); await cx.settle(); panel.tab = "stream";
  const draw = () => panel.render(), at = (id) => byId(draw(), id), click = async (id, e = { click_count: 1 }) => { const el = at(id); assert.ok(el?._h?.on_click, "no button " + id); el._h.on_click(e, cx); await cx.settle(); };
  return { panel, cx, sent, state, draw, at, click, done: () => rm(dir, { recursive: true, force: true }) };
}
const later = async (ms, run) => { const real = Date.now; Date.now = () => real() + ms; try { return await run(); } finally { Date.now = real; } };
const limit = (id, extra = {}) => ({ id, repo: "app", root: "c:/work/app/.git", text: "leave billing alone", until: null, ...extra });
const thread = (id, extra = {}) => ({ thread: id, status: "OPEN", repo: "app", title: id, updated: new Date().toISOString(), events: 2, terminal: null, needs: [], needs_open: [], ...extra });

test("limits take no room when there are none; those of this repo are listed with their end, another repo's are not, and one that ran out is gone at once", async () => {
  const none = await rig({ threads: [thread("A")] });
  try { assert.equal(none.at("limits"), null); } finally { await none.done(); }
  const r = await rig({ threads: [thread("A")], limits: [limit("L1", { until: soon() }), limit("L2", { text: "no deploys" }), limit("L3", { repo: "other", root: "c:/x/other/.git", text: "secret" })] });
  try {
    const text = textOf(r.at("limits"));
    assert.match(text, /leave billing alone.*Until \d{4}-\d\d-\d\d \d\d:\d\d.*no deploys/s); assert.doesNotMatch(text, /secret/);
    await later(3 * 864e5, () => assert.doesNotMatch(textOf(r.at("limits")), /leave billing/));
    r.panel.pickScope(null, r.cx);
    assert.match(textOf(r.at("limits")), /secret/);
  } finally { await r.done(); }
});

test("dropping asks once more in the row; a double click does not run through, and only the last press sends", async () => {
  const r = await rig({ threads: [thread("A")], limits: [limit("L1"), limit("L2", { text: "two" })] });
  try {
    await r.click("limit-drop-L1");
    assert.deepEqual([r.sent, r.at("limit-drop-L1")], [[], null]);
    await r.click("limit-yes", { click_count: 2 }); await r.click("limit-yes");
    await later(700, () => r.click("limit-yes", { click_count: 2 }));
    assert.deepEqual(r.sent, []);
    await r.click("limit-no"); assert.ok(r.at("limit-drop-L1"));
    await r.click("limit-drop-L1"); await later(700, () => r.click("limit-yes"));
    assert.deepEqual(r.sent, [["limit", "drop", "L1"]]);
  } finally { await r.done(); }
});

test("adding: opened from the project list, written, shown whole with its folder and end, then confirmed; a refusal is shown and the text kept", async () => {
  const r = await rig({ threads: [thread("A")] });
  try {
    r.draw(); r.panel.toggleScope(r.cx); await r.click("limit-new");
    assert.equal(r.at("limit-next")._h.on_click, undefined, "nothing written yet");
    r.panel.limiter.input.set_value("x".repeat(201)); assert.match(textOf(r.at("limits")), /200/);
    r.panel.limiter.input.set_value("  --keep   the\told API "); await r.click("limit-until-3d"); await r.click("limit-next");
    assert.match(textOf(r.at("limits")), /--keep the old API.*C:\/work\/app/s);
    await r.click("limit-yes"); assert.deepEqual(r.sent, []);
    r.state.answer = { code: 1, stdout: "", stderr: "feed: refused because\nmore" };
    await later(700, () => r.click("limit-yes"));
    assert.deepEqual(r.sent, [["limit", "add", "--dir", "C:/work/app", "--repo", "app", "--until", "3d", "--", "--keep the old API"]]);
    assert.match(textOf(r.at("limits")), /refused because/);
    r.state.answer = { code: 0, stdout: "in force t1\n", stderr: "" };
    await later(1500, () => r.click("limit-yes"));
    assert.deepEqual([r.sent.length, r.panel.limiter.form], [2, null]);
  } finally { await r.done(); }
});

test("nothing but a press in the panel reaches loomr limit: no command, shared value or prop starts one", async () => {
  const r = await rig({ threads: [thread("A")], limits: [limit("L1")] });
  try {
    fake.props = { limit: "x", limitForm: { step: "sure" } }; fake.shared["loomr.limit"] = "x"; fake.shared["loomr.composer.quote"] = { text: "limit add x", at: now() };
    for (let i = 0; i < 3; i++) { r.panel.dirty = true; r.panel.loading = 0; r.panel.tick(r.cx); r.draw(); await r.cx.settle(); }
    assert.deepEqual(r.sent, []);
  } finally { await r.done(); }
});

test("a thread's detail shows the person's words exactly; one that went out without any says so", async () => {
  const at = new Date().toISOString(), e = (id, kind, extra = {}) => ({ id, ts: at, role: "orchestrator", kind, terminal: null, body: "b", evidence: null, assignee: kind === "dispatch" ? { worker: "w" } : null, ...extra });
  const threads = ["SAID", "NONE", "OWN"].map((id) => thread(id)), sha = "a".repeat(64);
  const events = [["SAID", [e("1", "intent", { words: { sha256: sha, bytes: 9 } }), e("2", "dispatch")]], ["NONE", [e("3", "intent"), e("4", "dispatch")]], ["OWN", [e("5", "intent", { words: { none: true } }), e("6", "dispatch")]]];
  const r = await rig({ threads, events, words: { SAID: [{ text: WORDS, sha, event: "1", ts: at }] } });
  try {
    for (const t of threads) { r.panel.unfolded.add(t.thread); r.panel.toggleExpand(t.thread, r.cx); }
    await r.cx.settle();
    const lines = byId(r.draw(), "said-SAID-0").kids.map((k) => textOf(k));
    assert.equal(lines.join("\n"), WORDS);
    assert.match(textOf(r.at("said-SAID")), /exactly/);
    assert.match(textOf(r.at("said-NONE")), /None of your words/); assert.match(textOf(r.at("said-OWN")), /own idea/);
  } finally { await r.done(); }
});
