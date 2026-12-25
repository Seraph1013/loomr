import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stageMod } from "./stage-mod.mjs";
import { fake, log, reset } from "./loomr/stub/herdr.mjs";
import { byId, textOf } from "./loomr/stub/ui.mjs";
import { fakeCx } from "./loomr/fake-cx.mjs";

const WORDS = "say \"hi\" `x`\n\n  keep  two spaces\n\u6279\u51c6", now = () => Date.now(), soon = () => new Date(Date.now() + 2 * 864e5).toISOString().replace(/\.\d+Z$/, "+00:00");
async function rig({ limits = [], threads = [], events = [], words = {}, folder = "C:/work/app", spaces = null, roots = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "panel-limits-"));
  stageMod(fileURLToPath(new URL("../", import.meta.url)), "spec01-panel", dir);
  const { default: Panel } = await import(join(dir, "main.js"));
  reset(); fake.shared["loomr.locale"] = "en"; fake.spaces = spaces ?? [{ id: "s1", name: "app", folder, active: true, tabs: [] }];
  const rootOf = (d) => (d in roots ? roots[d] : d.toLowerCase() + "/.git");
  const sent = [], state = { limits, asked: [], answer: { code: 0, stdout: "in force t1\n", stderr: "" } };
  fake.exec = (_c, args) => {
    if (args[0] === "view") return { code: 0, stderr: "", stdout: JSON.stringify({ threads, events: Object.fromEntries(events), ...(state.limits.length ? { limits: state.limits } : {}) }) };
    if (args[0] === "words") return { code: 0, stderr: "", stdout: JSON.stringify(words[args[1]] ?? []) };
    if (args[0] === "limit" && args.includes("--json")) { const d = args[args.indexOf("--dir") + 1], root = rootOf(d); state.asked.push(d); return { code: 0, stderr: "", stdout: JSON.stringify({ root, active: [], asked: [], ended: [], ...(root ? { dir: d } : {}) }) }; }
    if (args[0] === "limit") { sent.push(args); return state.answer; }
    return { code: 0, stdout: "[]", stderr: "" };
  };
  const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Panel(); panel.init({}, cx); await cx.settle();
  panel.dirty = true; panel.loading = 0; panel.tick(cx); await cx.settle(); await cx.settle(); panel.tab = "stream";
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

const A = { id: "a", name: "shop", folder: "C:/one/shop", active: true, tabs: [] }, B = { id: "b", name: "B", folder: "C:/two/shop", active: false, tabs: [] };
const go = (id) => { fake.spaces = fake.spaces.map((s) => ({ ...s, active: s.id === id })); };
const inA = (id, extra = {}) => limit(id, { repo: "shop", root: "c:/one/shop/.git", dir: "C:/one/shop", ...extra });

test("two repos of one name: each shows only its own limits, counts and compares with its own, and adds to its own folder", async () => {
  const mine = Array.from({ length: 10 }, (_, i) => inA("A" + i, { text: "rule " + i }));
  const r = await rig({ threads: [thread("T", { repo: "shop" })], spaces: [A, B], limits: mine });
  try {
    r.panel.openSections.add("limits");
    assert.match(textOf(r.at("limits")), /rule 0.*rule 9/s); assert.doesNotMatch(textOf(r.at("limits")), /one\/shop/);
    go("b"); assert.equal(r.at("limits"), null);
    r.panel.toggleScope(r.cx); await r.click("limit-new"); r.panel.limiter.input.set_value("rule 0");
    assert.match(textOf(r.at("limits")), /C:\/two\/shop/);
    await r.click("limit-next"); await later(700, () => r.click("limit-yes"));
    assert.deepEqual(r.sent[0].slice(0, 6), ["limit", "add", "--dir", "C:/two/shop", "--repo", "shop"]);
    go("a"); r.draw(); r.panel.toggleScope(r.cx); await r.click("limit-new"); r.panel.limiter.input.set_value("other");
    assert.match(textOf(r.at("limits")), /already has 10/);
  } finally { await r.done(); }
});

test("a limit of another name in the same folder is this repo's; a worktree asks the ledger's own way for its root", async () => {
  const r = await rig({ threads: [thread("T", { repo: "shop" })], spaces: [{ ...A, folder: "C:/one/shop-fix" }], roots: { "C:/one/shop-fix": "c:/one/shop/.git" }, limits: [inA("L", { repo: "renamed", text: "here" })] });
  try { r.panel.pickScope("shop", r.cx); r.panel.tick(r.cx); await r.cx.settle(); assert.match(textOf(r.at("limits")), /here/); } finally { await r.done(); }
});

test("with every project shown, or when the name fits two folders and neither is open, each limit names its folder and nothing guesses where to add", async () => {
  const both = [inA("L1", { text: "one" }), limit("L2", { repo: "shop", root: "c:/two/shop/.git", dir: "C:/two/shop", text: "two" })];
  const r = await rig({ threads: [thread("T", { repo: "shop" }), thread("U", { repo: "misc" })], spaces: [{ ...A, active: false }, B, { id: "m", name: "misc", folder: "C:/misc", active: true, tabs: [] }], limits: both });
  try {
    r.draw(); r.panel.pickScope("shop", r.cx);
    assert.match(textOf(r.at("limits")), /one.*C:\/one\/shop.*two.*C:\/two\/shop/s);
    r.panel.toggleScope(r.cx); assert.equal(r.at("limit-new")._h.on_click, undefined);
    r.panel.pickScope(null, r.cx); assert.match(textOf(r.at("limits")), /one.*C:\/one\/shop.*two.*C:\/two\/shop/s);
    await r.click("limit-drop-L2"); assert.match(textOf(r.at("limit-sure")), /C:\/two\/shop/);
  } finally { await r.done(); }
});

test("a half-written limit does not stay behind when the workspace or the project changes, and the panel says so", async () => {
  const r = await rig({ threads: [thread("T", { repo: "shop" })], spaces: [A, B] });
  const write = async () => { r.draw(); r.panel.toggleScope(r.cx); await r.click("limit-new"); r.panel.limiter.input.set_value("half"); };
  try {
    await write(); go("b"); assert.equal(r.at("limits"), null); assert.match(textOf(r.draw()), /was not added/);
    go("a"); assert.equal(r.at("limits"), null);
    await write(); await r.click("limit-next"); go("b"); r.draw(); await later(700, () => { assert.equal(r.at("limit-yes"), null); }); assert.deepEqual(r.sent, []);
  } finally { await r.done(); }
});

test("a repo without any thread takes a limit from the panel too; a folder that is no repo does not", async () => {
  const r = await rig({ threads: [thread("T", { repo: "misc" })], spaces: [{ ...A, name: "docs", folder: "C:/w/docs" }] });
  try {
    r.draw(); assert.equal(r.panel.repo, null); r.panel.toggleScope(r.cx); assert.match(textOf(r.at("limit-new")), /docs/);
    await r.click("limit-new"); r.panel.limiter.input.set_value("x"); await r.click("limit-next"); await later(700, () => r.click("limit-yes"));
    assert.deepEqual(r.sent, [["limit", "add", "--dir", "C:/w/docs", "--repo", "docs", "--", "x"]]);
  } finally { await r.done(); }
  const n = await rig({ threads: [thread("T", { repo: "misc" })], spaces: [{ ...A, folder: "C:/plain" }], roots: { "C:/plain": null } });
  try { n.draw(); n.panel.toggleScope(n.cx); assert.equal(n.at("limit-new"), null); } finally { await n.done(); }
});

test("the form takes the keys when it opens and when the confirm step goes back", async () => {
  const r = await rig({ threads: [thread("A")] });
  let n = 0; r.panel.limiter.input.focus = () => { n++; };
  const run = () => r.cx.timers.splice(0).filter((x) => x.once).forEach((x) => x.f(r.cx));
  try {
    r.draw(); r.panel.toggleScope(r.cx); run(); n = 0; await r.click("limit-new"); run(); assert.equal(n, 1);
    r.panel.limiter.input.set_value("x"); await r.click("limit-next"); run(); assert.equal(n, 1); await r.click("limit-no"); run(); assert.equal(n, 2);
  } finally { await r.done(); }
});

test("words are said to be handed over only when a dispatch took them", async () => {
  const at = new Date().toISOString(), e = (id, kind, extra = {}) => ({ id, ts: at, role: "orchestrator", kind, terminal: null, body: "b", evidence: null, assignee: kind === "dispatch" ? { worker: "w" } : null, ...extra });
  const w = (c) => ({ words: { sha256: c.repeat(64), bytes: 1 } }), said = (c, event) => ({ text: "text " + c, sha: c.repeat(64), event, ts: at });
  const r = await rig({ threads: [thread("NEW"), thread("MIX")], events: [["NEW", [e("1", "intent", w("a"))]], ["MIX", [e("2", "intent", w("b")), e("3", "dispatch"), e("4", "intent", w("c"))]]], words: { NEW: [said("a", "1")], MIX: [said("b", "2"), said("c", "4")] } });
  try {
    for (const t of ["NEW", "MIX"]) { r.panel.unfolded.add(t); r.panel.toggleExpand(t, r.cx); }
    await r.cx.settle();
    assert.match(textOf(r.at("said-NEW")), /not handed to a worker yet.*text a/s); assert.doesNotMatch(textOf(r.at("said-NEW")), /exactly/);
    assert.match(textOf(r.at("said-MIX")), /exactly.*text b.*not handed to a worker yet.*text c/s);
  } finally { await r.done(); }
});

test("Escape closes the panel that slid out, not one that is docked, and never while a limit, a card's step or a reply is open", async () => {
  const r = await rig({ threads: [thread("A"), thread("Q", { status: "BLOCKED: x", blocked_kind: "awaiting_approval", blocked_at: "1", blocked_event_id: "q" })] });
  const esc = () => { r.draw()._h.on_key_down?.({ key: "escape" }, r.cx); }, asked = () => { fake.shared["loomr.panel.escape"] = (fake.shared["loomr.panel.escape"] ?? 0) + 1; r.panel.render(r.cx); r.cx.timers.splice(0).filter((x) => x.once).forEach((x) => x.f(r.cx)); while (r.cx.next.length) r.cx.next.shift()(r.cx); };
  const shut = () => log.closed?.length ?? 0;
  try {
    esc(); assert.equal(shut(), 0);
    fake.props = { floating: true, overlay: "o9" }; fake.shared["loomr.panel.peek"] = "o9"; r.draw();
    r.panel.toggleScope(r.cx); await r.click("limit-new"); esc(); asked(); assert.equal(shut(), 0);
    await r.click("limit-cancel"); r.panel.steps.set("Q", { at: "1", step: "approve", since: 0 }); esc(); assert.equal(shut(), 0); r.panel.steps.clear();
    r.panel.input("Q").set_value("half"); esc(); assert.equal(shut(), 0); r.panel.input("Q").set_value("");
    esc(); assert.deepEqual([log.closed, fake.shared["loomr.panel.peek"]], [["o9"], null]); assert.ok(fake.shared["loomr.switch.asked"] > 0);
    fake.shared["loomr.panel.peek"] = "o9"; asked(); assert.equal(shut(), 2); assert.deepEqual(r.sent, []);
  } finally { await r.done(); }
});
