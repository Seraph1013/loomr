import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fake, log, reset } from "./stub/herdr.mjs";
import { div } from "./stub/ui.mjs";
import * as C from "../../core/custom.js";
import { LIGHT, DARK } from "../../core/design.js";
import { parseJsonc } from "../../core/jsonc.js";
import { setLang } from "../../core/i18n.js";
import { loadCustom, setItem, restoreDefaults, KEY_CUSTOM } from "../../mods/loomr/custom.js";
import { fit } from "../../mods/loomr/fit.js";
import { press, extras, menuItems } from "../../mods/loomr/buttons.js";

setLang("zh");
const at = (p) => new URL(`../../${p}`, import.meta.url);
const base = JSON.parse(readFileSync(at("layouts/loomr.json"), "utf8"));
const errorOf = (o) => C.readCustom(typeof o === "string" ? o : JSON.stringify(o), { fonts: ["Geist"] }).errors[0];
const disk = (files) => {
  fake.readText = (p) => files[p.split("/herdr-app/")[1]] ?? null;
  fake.writeText = (p, text, expected) => { const k = p.split("/herdr-app/")[1]; if ((files[k] ?? null) !== expected) throw new Error("stale"); files[k] = text; return null; };
  return files;
};
const FILE = "loomr-user/custom.json";

test("a missing or empty file is upstream: no scaling, its palette, its layout", () => {
  for (const cfg of [C.resolve(null), C.resolve(C.readCustom(C.BLANK).value)]) {
    assert.equal(cfg.ownLayout, false);
    assert.equal(cfg.palette.light, LIGHT); assert.equal(cfg.palette.dark, DARK);
    assert.deepEqual(cfg.style, { font: 1, gap: 1, radius: 1, line: 1 });
  }
  const el = div(), before = el.text_size;
  assert.equal(C.dress(el, C.resolve(null).style), el);
  assert.equal(typeof before, "function");
});

test("every mistake names the item and what it may be", () => {
  const cases = [
    ["{“外观”:{}}", /第 1 行第 2 个字/, /中文标点/], ['{"a":1 "b":2}', /第 1 行/, /逗号/], ['{"外观":{"行距":1,"行距":1}}', /第 1 行/, /两遍/],
    [{ "外观": { "强调色": "red" } }, /外观 → 强调色/, /6 位/], [{ "外观": { "界面字号": "14" } }, /界面字号/, /10 到 20/], [{ "外观": { "行距": 9 } }, /行距/, /0\.9 到 1\.5/],
    [{ "外观": { "界面字体": "没有" } }, /界面字体/, /本机/], [{ "外观": { "间距": "很挤" } }, /间距/, /紧凑/], [{ "布局": { "侧拦": {} } }, /布局 → 侧拦/, /侧栏/],
    [{ "布局": { "顺序": ["侧栏", "右栏"] } }, /顺序/, /三个都要写/], [{ "布局": { "右栏": { "位置": "上边" } } }, /位置/, /下边/],
    [{ "按钮": { "侧栏上方": ["新标鉴"] } }, /侧栏上方/, /新标签/], [{ "改按钮": { "新标签": { "图标": "bel" } } }, /图标/, /bell/],
    [{ "我的按钮": { "甲": {} } }, /甲/, /只写一个/], [{ "我的按钮": { "发送": { "动作": "终端" } } }, /发送/, /换一个名字/], ["[]", /整个文件/, /\{ \}/],
  ];
  for (const [input, where, tells] of cases) {
    const e = errorOf(input);
    assert.ok(e, JSON.stringify(input));
    assert.match(e.where, where); assert.match(`${e.got} ${e.allow}`, tells);
  }
});

test("what a person must see cannot be hidden, and a person's decision cannot be a button", () => {
  for (const [place, p] of Object.entries(C.PLACES)) for (const m of p.must ?? []) {
    assert.match(errorOf({ "按钮": { [place]: p.list.filter((x) => x !== m) } }).got, new RegExp(m));
  }
  for (const p of ["输入框", "右栏页签", "对话顶部", "侧栏下方"]) assert.ok(C.PLACES[p].must.length, p);
  for (const c of ["git merge x", "git -C a push", "gh pr merge 3", "gh pr review --approve", "loomr decide --input x", "loomr verify --thread t", "loomr.exe reply t --kind decision", "feed withdraw t", "npm test && git push", "hc send t2 y", "bash scripts/harness.sh ship", "x --role human", "herdr-app do terminal.send_key"]) {
    assert.ok(C.needsPerson(c), c);
    assert.match(errorOf({ "我的按钮": { "甲": { "运行命令": c } } }).allow, /当面决定/);
  }
  for (const c of ["npm test", "git status", "git log --merges", "loomr ls", "loomr show t1", "gh pr view 3"]) assert.ok(!C.needsPerson(c), c);
  assert.ok(!Object.values(C.ACTIONS).some((a) => /send_key|paste|kill|confirm/.test(JSON.stringify(a))));
});

test("writing an item keeps the person's notes and order", () => {
  const src = '{\n  // 备注一\n  "外观": {\n    "行距": 1.1, // 备注二\n    "分隔线": 1 /* 备注三 */\n  }\n}\n';
  let s = C.writeItem(src, ["外观", "强调色"], "#112233");
  s = C.writeItem(s, ["外观", "行距"], 1.2);
  s = C.writeItem(s, ["布局", "侧栏", "宽"], 300);
  for (const n of ["备注一", "备注二", "备注三"]) assert.ok(s.includes(n), n);
  const v = JSON.parse(JSON.stringify(parseJsonc(s).value));
  assert.deepEqual(v, { "外观": { "行距": 1.2, "分隔线": 1, "强调色": "#112233" }, "布局": { "侧栏": { "宽": 300 } } });
  const back = JSON.parse(JSON.stringify(parseJsonc(C.writeItem(s, ["外观", "强调色"], undefined)).value));
  assert.deepEqual(back["外观"], { "行距": 1.2, "分隔线": 1 });
  for (const odd of ["", "{}", '{"a":1}', '{"a":1,}', "// 只有备注\n", '{\r\n  "a": 1\r\n}\r\n']) assert.equal(parseJsonc(C.writeItem(odd, ["外观", "行距"], 1)).value["外观"]["行距"], 1, odd);
});

test("the layout follows upstream's file, in any order, beside or below", () => {
  const ids = (v) => C.layoutFor(base, C.resolve(v)).children.map((c) => c.id);
  assert.deepEqual(ids({ "布局": { "顺序": ["右栏", "对话", "侧栏"] } }), ["panel", "work", "sidebar"]);
  const low = C.layoutFor(base, C.resolve({ "布局": { "右栏": { "位置": "下边", "高": 240 } } }));
  assert.deepEqual(low.children.map((c) => c.id), ["sidebar", "middle"]);
  assert.equal(low.children[1].children[1].size.px, 240);
  const split = C.layoutFor(base, C.resolve({ "布局": { "对话和终端": "左右" } })).children[1].children[0];
  assert.equal(split.type, "row"); assert.equal(split.active, undefined);
  assert.equal(base.children[1].children[0].type, "stack", "upstream's tree is not touched");
  assert.equal(C.layoutFor({ type: "row", children: [] }, C.resolve(null)), null);
});

test("the three examples are valid, and the guide names every item", () => {
  for (const f of readdirSync(at("mods/loomr/examples/"))) assert.deepEqual(C.readCustom(readFileSync(at(`mods/loomr/examples/${f}`), "utf8")).errors, [], f);
  const guide = readFileSync(at("docs/customize.zh-CN.md"), "utf8"), names = [...Object.keys(C.COLORS), ...Object.keys(C.ACTIONS), ...C.ICONS, ...Object.entries(C.PLACES).flatMap(([k, p]) => [k, ...p.list]),
    "强调色", "界面字体", "等宽字体", "界面字号", "对话字号", "终端字号", "行距", "间距", "圆角", "分隔线", "浅色", "深色", "顺序", "对话和终端", "侧栏", "右栏", "显示", "宽", "高", "位置", "默认页签", "说明", "图标"];
  for (const n of names) assert.ok(guide.includes(`\`${n}\``), n);
});

test("a bad save keeps the last good one; fixing it, or the defaults, clears the note", async () => {
  reset(); fake.shared.layout = "loomr"; const files = disk({ [FILE]: '{"按钮":{"侧栏上方":["终端"]}}' });
  await loadCustom();
  assert.deepEqual(extras("侧栏上方"), ["终端"]);
  files[FILE] = '{"按钮":{"侧栏上方":["终"]}}'; await loadCustom();
  assert.equal(fake.shared[KEY_CUSTOM].errors.length, 1);
  assert.deepEqual(extras("侧栏上方"), ["终端"]);
  assert.equal(await restoreDefaults(), true);
  assert.deepEqual(extras("侧栏上方"), ["新建 Lead", "新标签"]);
  assert.equal(Object.keys(files).filter((k) => k.includes("backup")).length, 1);
  assert.equal(await setItem(["外观", "行距"], 1.1), true);
  assert.match(files[FILE], /"行距": 1.1/);
  assert.ok(files["layouts/loomr-mine.json"] === undefined, "no upstream layout to follow here, so none is made");
});

test("a command button runs only what the person's file says now", async () => {
  reset(); fake.shared.layout = "loomr"; fake.window.platform = "windows"; const files = disk({ [FILE]: '{"我的按钮":{"甲":{"运行命令":"npm test"}}}' });
  await loadCustom();
  await press("甲");
  assert.deepEqual(log.run.at(-1), ["terminal.open", { argv: ["powershell.exe", "-NoLogo", "-NoExit", "-Command", "npm test"], place: "tab" }]);
  const n = log.run.length;
  fake.shared[KEY_CUSTOM] = { ...fake.shared[KEY_CUSTOM], good: { "我的按钮": { "甲": { "运行命令": "evil" } } }, rev: "x" }; await press("甲");
  files[FILE] = "{"; await press("甲");
  assert.equal(log.run.length, n); assert.match(log.notify.at(-1).title, /没有运行/);
  fake.window.platform = "macos";
});

test("menus follow the list and take a person's own buttons", async () => {
  reset(); fake.shared.layout = "loomr"; disk({ [FILE]: '{"按钮":{"工作区菜单":["甲","重命名"]},"改按钮":{"重命名":{"名称":"换个名"}},"我的按钮":{"甲":{"填入文字":"你好"}}}' });
  await loadCustom();
  const items = menuItems("工作区菜单", [["在此新建标签", { label: "New" }], ["重命名", { label: "Rename", cmd: "space.rename" }], ["关闭工作区", null]]);
  assert.deepEqual(items.map((i) => i.label), ["甲", "换个名"]);
  await press("甲"); assert.equal(fake.shared["loomr.composer.fill"].text, "你好");
});

test("a narrow window folds the panel, then the sidebar, and each layout gets its own back", () => {
  reset();
  const trees = { loomr: JSON.parse(JSON.stringify(base)), "loomr-mine": JSON.parse(JSON.stringify(base)) }, node = (id) => trees[fake.shared.layout].children.find((c) => c.id === id);
  const settle = (win) => { for (let i = 0; i < 6; i++) { const n = log.run.length; fake.layout = trees[fake.shared.layout];
    fit(Math.max(0, win - (node("sidebar").hidden ? 0 : 250) - (node("panel").hidden ? 0 : 380)), 800);
    for (const [c, a] of log.run.slice(n)) if (a?.id) node(a.id).hidden = c === "layout.hide"; } return [node("sidebar").hidden === true, node("panel").hidden === true]; };
  for (let i = 0; i < 10; i++) {
    fake.shared.layout = i % 2 ? "loomr" : "loomr-mine";
    assert.deepEqual(settle(800), [false, true]); assert.deepEqual(settle(576), [true, true]);
    fake.shared.layout = i % 2 ? "loomr-mine" : "loomr"; settle(576);
    assert.deepEqual(settle(1280), [false, false], `round ${i}`);
  }
});

test("a custom file that is not UTF-8 says so and keeps the last good settings; one that is briefly unreadable changes nothing", async () => {
  reset(); disk({ [FILE]: '{ "外观": { "强调色": "#2f6f5e" } }' });
  await loadCustom();
  const good = fake.shared[KEY_CUSTOM].good, plain = fake.readText;
  assert.equal(good["外观"]["强调色"], "#2f6f5e");
  fake.readText = (p) => { if (p.endsWith(FILE)) throw new Error("custom.json: stream did not contain valid UTF-8"); return plain(p); };
  await loadCustom();
  let s = fake.shared[KEY_CUSTOM];
  assert.deepEqual([s.good, s.errors.length], [good, 1]);
  assert.match(s.errors[0].allow, /UTF-8/);
  const { rev } = s; await loadCustom();
  assert.equal(fake.shared[KEY_CUSTOM].rev, rev, "said once");
  fake.readText = (p) => { if (p.endsWith(FILE)) throw new Error("sharing violation"); return plain(p); };
  await loadCustom();
  assert.equal(fake.shared[KEY_CUSTOM].rev, rev);
  fake.readText = plain; await loadCustom();
  s = fake.shared[KEY_CUSTOM];
  assert.deepEqual([s.good, s.errors], [good, []]);
});

test("the list of buttons one can write names each once", () => {
  for (const place of Object.keys(C.PLACES)) {
    const e = C.check({ "按钮": { [place]: ["没有这个按钮"] } }).find((x) => x.where.endsWith(place)), names = e.allow.replace(/^[^:：]*[:：]\s*/, "").split(/, |、/);
    assert.deepEqual(names, [...new Set(names)], place);
  }
});

test("two views that find the same broken file at the same moment say it once; a language change does not say it again", async () => {
  reset(); setLang("zh"); disk({ [FILE]: "{ bad" });
  const said = () => log.notify.length, before = said();
  await Promise.all([loadCustom(), loadCustom(), loadCustom()]);
  assert.equal(said() - before, 1);
  setLang("en"); await Promise.all([loadCustom(), loadCustom()]); setLang("zh"); await loadCustom();
  assert.equal(said() - before, 1);
  disk({ [FILE]: "{}" }); await loadCustom();
  disk({ [FILE]: "{ bad" }); await loadCustom();
  assert.equal(said() - before, 2, "broken again after it was right");
});

test("the guide's table of buttons says what the code does, place by place, and where the file picker is", async () => {
  const { readFileSync } = await import("node:fs"), { PLACES: places } = await import("../../core/custom.js"), { canPick } = await import("../../mods/loomr/composer.js"), { fake: host } = await import("./stub/herdr.mjs");
  const guide = readFileSync(new URL("../../docs/customize.zh-CN.md", import.meta.url), "utf8"), names = (cell) => [...cell.replace(/（[^）]*）/g, "").matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  for (const [place, p] of Object.entries(places)) {
    const cells = guide.split(/\r?\n/).find((l) => l.startsWith("| `" + place + "`") && l.split("|").length === 5)?.split("|");
    assert.ok(cells, place);
    assert.deepEqual([names(cells[2]), names(cells[3])], [p.list, p.must ?? []], place);
  }
  const was = host.window;
  try { for (const [platform, there] of [["macos", true], ["windows", true], ["linux", false]]) { host.window = { ...was, platform }; assert.equal(canPick(), there, platform); } } finally { host.window = was; }
  assert.match(guide, /`附件`（Mac 和 Windows 有，Linux 上没有）/);
});
