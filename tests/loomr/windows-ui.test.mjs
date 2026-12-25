import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fake, log, reset } from "./stub/herdr.mjs";
import { byId, textOf } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { ZH, EN_NAMES } from "../../core/zh.js";
import { tr, trn, setLang, pickLang, keyHint, sayRow, nameOf } from "../../core/i18n.js";
import { GATE_SHORT, GATE_TITLE, GATE_SAY, gateOf, worthReading, sameFolder, shareDesk } from "../../core/gate.js";
import { listedHere, modelOwner, narrow } from "../../core/models.js";
import { layoutFor, resolve, ACTIONS, PLACES, TITLE_BAR } from "../../core/custom.js";
import { BLOCKED_TAG, ACTION, ROLE_NAME, STATES, TERMINAL_STATES, deliverableGroups, compactRow, loadFeed, stuckOf } from "../../core/view.js";
import { localeIn } from "../../mods/loomr/lang.js";
import { SideView } from "../../mods/loomr/side.js";
import { NewLead } from "../../mods/loomr/newlead.js";
import { WinBar } from "../../mods/loomr/winbar.js";

const at = (p) => new URL(`../../${p}`, import.meta.url);
const read = (p) => readFileSync(at(p), "utf8");
const windows = { platform: "windows", titlebar: "none", buttons: true, maximized: false, fullscreen: false, active: true, visible: true };
const mac = { ...windows, platform: "macos", buttons: false };
beforeEach(() => { reset(); setLang("en"); fake.window = mac; });

const sources = ["mods/loomr", "mods/spec01-panel", "web/src"].flatMap((d) => readdirSync(at(d)).filter((f) => /\.jsx?$/.test(f)).map((f) => `${d}/${f}`)).concat(["core/view.js", "core/herd.js", "core/outline.js", "core/custom.js", "core/jsonc.js", "core/gate.js"]);

test("every text the interface asks for has its Chinese, with the same blanks", () => {
  const missing = [];
  for (const f of sources) for (const m of read(f).matchAll(/\btr\(("(?:[^"\\]|\\.)*")|\btrn\([^,()]+(?:\([^()]*\))?[^,()]*, ("(?:[^"\\]|\\.)*"), ("(?:[^"\\]|\\.)*")/g))
    for (const raw of m.slice(1).filter(Boolean)) { const key = JSON.parse(raw); if (/[A-Za-z]/.test(key) && !Object.hasOwn(ZH, key)) missing.push(`${f}: ${key}`); }
  for (const t of [GATE_SHORT, GATE_TITLE, GATE_SAY, BLOCKED_TAG, ACTION, ROLE_NAME].flatMap(Object.values).concat(Object.values(STATES).map((x) => x.label), Object.values(TERMINAL_STATES).map((x) => x.label))) if (!Object.hasOwn(ZH, t)) missing.push(t);
  assert.deepEqual(missing, []);
  const blanks = (s) => [...new Set(s.match(/\{\d\}/g) ?? [])].sort().join();
  assert.deepEqual(Object.entries(ZH).filter(([en, zh]) => blanks(en) !== blanks(zh) && !(blanks(zh) === "" && /image|file/.test(en))).map(([en]) => en), []);
});

test("a new English text in a view cannot slip in untranslated", () => {
  const raw = [];
  for (const f of sources.filter((f) => f.startsWith("mods/"))) for (const m of read(f).matchAll(/\.(?:child|tooltip|accessibility_label)\("([^"]*[A-Za-z]{2}[^"]*)"\)|(?:placeholder|title|body): "([^"]*[A-Za-z]{2}[^"]*)"/g)) raw.push(`${f}: ${m[1] ?? m[2]}`);
  const shown = new Set(["Quiet Lead chat", "Text size", "Status row", "Helper on other machines", "Language"]);
  assert.deepEqual(raw.filter((x) => !shown.has(x.split(": ")[1])), []);
});

test("the language follows the system unless the person picks one, and names of buttons follow it", () => {
  assert.deepEqual([pickLang("auto", "zh-CN"), pickLang(undefined, "zh"), pickLang("auto", "en-US"), pickLang("en", "zh-CN"), pickLang("zh", "en"), pickLang("auto", null)], ["zh", "zh", "en", "en", "zh", "en"]);
  assert.equal(localeIn("\r\nHKEY_CURRENT_USER\\Control Panel\\International\r\n    LocaleName    REG_SZ    zh-CN\r\n\r\n"), "zh-CN");
  assert.equal(localeIn('(\n    "zh-Hans-CN",\n    "en-US"\n)'), "zh-Hans-CN");
  for (const n of [...Object.keys(ACTIONS), ...Object.entries(PLACES).flatMap(([k, p]) => [k, ...p.list])]) assert.ok(EN_NAMES[n], n);
  setLang("zh");
  assert.deepEqual([tr("Inbox"), trn(2, "1 image", "{0} images"), nameOf("新建 Lead"), tr("not in the table")], ["收件箱", "2 张图片", "新建 Lead", "not in the table"]);
  assert.equal(sayRow("09:51 · Worked 1m 15s · 2 tools"), "09:51 · 用时 1 分 15 秒 · 2 次工具调用");
  assert.equal(sayRow("Wed 3 Dec 14:05"), "12 月 3 日 周三 14:05");
});

test("shortcuts are written as Ctrl, Alt and Shift off the Mac", () => {
  assert.deepEqual([keyHint("mod+b", "windows"), keyHint("alt+mod+-", "windows"), keyHint("mod+shift+r", "linux"), keyHint("mod+shift+r", "macos")], ["Ctrl+B", "Ctrl+Alt+-", "Ctrl+Shift+R", "⌘⇧R"]);
});

test("the screens the engines really show at a first start are told apart; talk about them is not one", () => {
  const screen = (n) => read(`tests/loomr/data/gates/${n}.txt`);
  assert.deepEqual(["claude-setup", "claude-login", "codex-trust", "agy-setup"].map((n) => gateOf(screen(n))), ["setup", "login", "trust", "setup"]);
  assert.equal(gateOf("Do you want to proceed?\n❯ 1. Yes\n  2. No"), "permission");
  assert.equal(gateOf("The README says: do you trust the files in this folder? I would.\nDone."), null);
  assert.equal(gateOf(""), null);
});

test("only a terminal that may be stuck is read", () => {
  const w = new Set(["t1"]), t = (o) => worthReading({ address: "t1", state: "live", turn: 0, ...o }, w);
  assert.deepEqual([t({ status: null }), t({ status: "blocked" }), t({ status: "working" }), t({ status: "working", turn: 3 }), t({ status: "idle" }), t({ state: "finished", status: null }), worthReading({ address: "t9", state: "live", status: null }, w)], [true, true, true, false, false, false, false]);
});

test("the title bar with the three window buttons is a layout row of its own, only where the system draws none", () => {
  const base = JSON.parse(read("layouts/loomr.json")), cfg = resolve(null);
  assert.equal(layoutFor(base, cfg).type, "row");
  const w = layoutFor(base, cfg, { bar: true });
  assert.deepEqual([w.type, w.children.map((c) => c.id), w.children[0].size.px, w.children[0].window_drag, w.children[1].children.map((c) => c.id)], ["column", ["titlebar", "columns"], TITLE_BAR, true, ["sidebar", "work", "panel"]]);
  assert.deepEqual([w.titlebar, w.theme], [base.titlebar, base.theme]);
  fake.window = windows;
  const bar = new WinBar().render();
  for (const [id, command] of [["win-min", "window.minimize"], ["win-max", "window.maximize"], ["win-close", "window.close"]]) { log.run = []; byId(bar, id)._h.on_click({}, fakeCx()); assert.equal(log.run[0][0], command); }
  fake.window = mac;
  assert.equal(byId(new WinBar().render(), "win-close"), null);
});

test("a model list comes from the engine or not at all; another vendor's model is named before the start", () => {
  assert.deepEqual(["claude aliases", "agy models", "C:/x/.codex/models_cache.json"].map(listedHere), [true, true, true]);
  assert.deepEqual(["fallback: no C:/x", "codex is not on PATH", "pi --list-models timed out after 8000ms", "agy models exited 1", "agy models failed: x", "agy models listed no model", undefined].map(listedHere), Array(7).fill(false));
  assert.deepEqual([modelOwner("agy", "gpt-6"), modelOwner("agy", "claude-opus-5-5"), modelOwner("codex", "opus"), modelOwner("pi", "opus"), modelOwner("claude", "")], ["codex", null, "claude", null, null]);
  assert.deepEqual(narrow(["a-one", "a-two", "b-one"], "one", 1), { shown: ["a-one"], rest: 1 });
  assert.deepEqual(narrow(["a", "b"], "a", 9).shown, ["a", "b"]);
});

const answer = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: "" });
async function dialog(props, exec) {
  fake.window = windows; fake.props = { overlay: "o1", ...props }; fake.exec = exec;
  const cx = fakeCx(), v = new NewLead(cx);
  await cx.settle();
  return { v, cx };
}
const config = { lead: { agent: "agy", model: "gpt-6" }, worker: { agent: "codex" }, installed: ["agy", "claude"] };
const models = { installed: ["agy", "claude"], models: { agy: ["gemini-4"], claude: ["opus"], codex: ["o3"], pi: [] }, sources: { agy: "agy models", claude: "claude aliases", codex: "fallback: none", pi: "pi is not on PATH" } };
const desk = (check = { ok: true, problems: [] }) => (_c, args) => answer(args[0] === "config" ? config : args.includes("--check") ? check : models);

test("the new Lead dialog never starts in the home folder, and says a mismatch before anything runs", async () => {
  const { v, cx } = await dialog({ folder: fake.home }, desk());
  assert.equal(v.folder, null);
  let el = v.render(cx);
  assert.match(textOf(el), /No folder chosen yet/);
  assert.match(textOf(byId(el, "lead-warn-0")), /"gpt-6" is a Codex model; Antigravity cannot use it/);
  assert.equal(byId(el, "lead-engine-codex"), null, "folded: the folder and one line of what it will start");
  assert.match(textOf(byId(el, "lead-brief")), /^Antigravity · gpt-6 · named after the folder/);
  byId(el, "lead-more")._h.on_click({}, cx); el = v.render(cx);
  assert.match(textOf(el), /Workers now run on Codex, which cannot run isolated/);
  assert.match(textOf(byId(el, "lead-engine-codex")), /Not installed/);
  assert.equal(byId(el, "new-lead-start")._h.on_click, undefined, "a model that cannot work cannot be started");
  v.model.set_value("gemini-4"); await v.start(cx);
  assert.match(textOf(v.render(cx)), /Choose the project folder first/);
  assert.deepEqual(log.run, []);
});

test("what the check finds stops the start and is said; a clean one opens the Lead's own tab with the same choice", async () => {
  const no = await dialog({ folder: "E:/work/shop", space: "s1" }, desk({ ok: false, problems: [{ code: "guard", why: "Codex has not been told to trust the loomr guard hook in x: start codex once" }] }));
  no.v.model.set_value("gemini-4"); await no.v.start(no.cx);
  assert.match(textOf(no.v.render(no.cx)), /has not trusted Loomr's guard hook yet/);
  assert.deepEqual(log.run, []);
  fake.spaces = [{ id: "s1", folder: "E:\\work\\shop", active: true, tabs: [] }];
  const yes = await dialog({ folder: "E:/work/shop", space: "s1" }, desk());
  yes.v.model.set_value("gemini-4"); await yes.v.start(yes.cx);
  const [name, args] = log.run.find(([n]) => n === "tab.new");
  assert.equal(name, "tab.new");
  assert.deepEqual(args.argv.slice(1), ["lead", "--agent", "agy", "--model", "gemini-4", "--dir", "E:/work/shop", "--force"]);
  assert.match(args.argv[0], /\.local\/bin\/loomr\.exe$/, "by its full path: a new terminal's PATH may name another loomr");
});

test("a live Lead in the same repo asks once more before a second one starts", async () => {
  const { v, cx } = await dialog({ folder: "E:/work/shop" }, desk({ ok: true, problems: [{ code: "live", terminals: ["t1"] }] }));
  v.model.set_value("gemini-4"); await v.start(cx);
  assert.deepEqual(log.run, []);
  assert.equal(textOf(byId(v.render(cx), "new-lead-start")), "Start anyway");
  await v.start(cx);
  assert.equal(log.run.filter(([n]) => /^(tab|space)\.new$/.test(n)).length, 1);
});

test("one drawing of the sidebar asks Herdr for each list once, however many Leads there are", async () => {
  const n = 12, host = await import("herdr");
  fake.window = windows;
  fake.agents = Array.from({ length: n }, (_v, i) => ({ address: `t${i}`, tab: `tb${i}`, space: `s${i}`, status: "idle", app: "pi", program: { name: "Pi", key: "pi" } }));
  fake.terminals = fake.agents.map((a) => ({ address: a.address, state: "live", agent: "pi", cwd: `E:/w/${a.address}` }));
  fake.panes = fake.agents.map((a) => ({ tab: a.tab, terminal: a.address }));
  fake.spaces = fake.agents.map((a, i) => ({ id: a.space, index: i + 1, name: a.space, active: i === 0, tabs: [{ id: a.tab, index: 1, name: "1", active: true, panes: 1, status: "idle" }] }));
  fake.shared["loomr.guarded"] = { at: Date.now(), ids: fake.agents.map((a) => a.address), names: {}, cwds: {}, agents: {} };
  const cx = fakeCx(), side = new SideView(cx), asked = {};
  for (const k of ["agents", "terminals", "panes", "spaces"]) { const list = fake[k]; Object.defineProperty(fake, k, { configurable: true, get() { asked[k] = (asked[k] ?? 0) + 1; return list; }, set(v) { Object.defineProperty(fake, k, { configurable: true, writable: true, enumerable: true, value: v }); } }); }
  const el = side.render(cx);
  assert.ok(host && byId(el, "side-tab-tb11"));
  for (const [k, times] of Object.entries(asked)) assert.ok(times <= 1, `${k} asked ${times} times`);
  for (const k of ["agents", "terminals", "panes", "spaces"]) fake[k] = [];
});

test("failed, gone, self-chosen and unconfined are each said, not folded into Unverified or Verified", () => {
  const now = Date.parse("2026-12-23T12:00:00Z"), ts = "2026-12-23T11:00:00Z", th = (thread, o) => ({ thread, title: thread, repo: "r", status: "OPEN", updated: ts, needs: [], needs_open: [], ...o });
  const ev = (kind, exit, more = {}) => ({ id: kind + exit, ts, kind, role: "worker", evidence: { cmd: "x", exit, head: "abc1234", ...more } });
  const threads = [th("fail", { status: "STALE", terminal: "t1", evidence_head: "abc1234" }), th("gone", { status: "STALE", terminal: "t2" }), th("own", { status: "VERIFIED:abc1234", verified: true }), th("agreed", { status: "VERIFIED:abc1234", verified: true }), th("bare", { status: "LIVE:t5", terminal: "t5" }), th("redo", { status: "LIVE:t6", terminal: "t6" })];
  const events = new Map([["fail", [ev("evidence", 1)]], ["own", [ev("verify", 0, { basis: "own" })]], ["agreed", [ev("verify", 0, { basis: "contract" })]], ["bare", [{ id: "d", ts, kind: "dispatch", role: "orchestrator", assignee: { worker: "w", terminal: "t5", unconfined: true } }]],
    ["redo", [ev("evidence", 1), { id: "d2", ts, kind: "dispatch", role: "orchestrator", assignee: { worker: "w" } }]]].map(([k, l]) => [k, { events: l }]));
  const g = deliverableGroups(threads, events, { now }), label = (k, id) => compactRow(g[k].find((c) => c.thread.thread === id), k, now).label;
  assert.deepEqual([g.failed.map((c) => c.thread.thread).sort(), label("failed", "fail"), label("failed", "gone")], [["fail", "gone"], "Failed", "Worker gone"]);
  assert.deepEqual([label("verified", "own"), label("verified", "agreed")], ["Verified · own check", "Verified"]);
  assert.deepEqual(g.unverified.map((c) => [c.thread.thread, c.unconfined]).sort(), [["bare", true], ["redo", false]], "sent back to work is not failed any more");
});

test("a terminal that waits at trust, sign-in or a prompt is in the Inbox, once", async () => {
  const t = (thread, o) => ({ thread, title: thread, repo: "r", status: "LIVE:" + o.terminal, ...o });
  const threads = [t("a", { terminal: "t1", terminal_status: "working" }), t("b", { terminal: "t2", terminal_status: "blocked" }), t("c", { terminal: "t3", status: "BLOCKED:needs_input" }), t("d", { terminal: "t4", terminal_status: "error" })];
  const seen = stuckOf(threads, { gates: { t1: { kind: "trust", agent: "codex" }, t3: { kind: "permission" }, t9: { kind: "login", agent: "claude" } }, leads: { t9: { repo: "shop", name: "店长" } } });
  assert.deepEqual(seen.map((x) => [x.terminal, x.kind, x.name]), [["t1", "trust", "a"], ["t9", "login", "店长"], ["t2", "permission", "b"], ["t4", "error", "d"]]);
  const calls = [];
  const got = await loadFeed(async (args) => { calls.push(args); return answer({ threads: [], events: {}, leads: { t9: { agent: "claude" } }, gates: {} }); }, undefined, undefined, { desk: true });
  assert.deepEqual([calls, Object.keys(got.leads)], [[["view", "--json", "--desk"]], ["t9"]]);
  const kept = {}; let writes = 0;
  const share = () => shareDesk({ leads: got.leads, gates: {}, threads }, (k) => kept[k], (k, v) => { kept[k] = v; writes++; }, 1);
  share(); const first = writes; share();
  assert.equal(writes, first, "nothing new is not written again");
  threads.push(t("f", { terminal: "t5", terminal_status: "done", evidence_head: "abcdef1", verify: { head: "abcdef1", exit: 3, ts: "2026" } }), t("g", { terminal: "t6", terminal_status: "done" }));
  share();
  assert.deepEqual([kept["loomr.work"].t5.failed, kept["loomr.work"].t6.failed], [true, undefined], "a finished worker whose check failed is not shown as done");
});

test("folders are the same whatever their slashes and case", () => {
  assert.deepEqual([sameFolder("E:\\A\\b\\", "e:/a/B"), sameFolder("", ""), sameFolder("/a", "/b")], [true, false, false]);
});
