import { test, expect } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { press, button, CLEAR, LIGHT, DARK, SHADOW, GRID, SPACE, RADIUS, CONTROL, ICON_SIZE, TYPE, FONT, MOTION, onGrid, innerRadius } from "../core/design.js";
import { resolve, scaled, dress } from "../core/custom.js";

const ROOT = join(import.meta.dir, ".."), LIST = join(import.meta.dir, "design-exceptions.json"), MODS = ["mods/loomr", "mods/spec01-panel", "mods/spec01-kit"], CEILING = 167;
const files = MODS.flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith(".js")).map((f) => `${d}/${f}`));

const CORNERS = ["", "_t", "_b", "_l", "_r", "_tl", "_tr", "_bl", "_br"].map((s) => "rounded" + s);
const HELD = new Set(["gap", "gap_x", "gap_y", "p", "px", "py", "pt", "pb", "pl", "pr", "m", "mx", "my", "mt", "mb", "ml", "mr", ...CORNERS, "text_size", "line_height", "h", "min_h", "size", "transition", "spring", "spin"]);
const NUMBER = /(?<![\w.$])-?\d+(?:\.\d+)?(?![\w.])/g, HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6})\b/gi;

function argAt(src, from) {
  let depth = 1, i = from, quote = null;
  for (; i < src.length && depth; i++) {
    const c = src[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
    else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
  }
  return src.slice(from, i - 1);
}
function second(text) {
  const args = text.replace(/"[^"]*"/g, '""');
  let depth = 0, at = -1;
  for (let i = 0; i < args.length && at < 0; i++) { if ("([{".includes(args[i])) depth++; else if (")]}".includes(args[i])) depth--; else if (args[i] === "," && !depth) at = i; }
  return at < 0 ? "" : args.slice(at + 1).trim();
}
const constantsOf = (src) => [...src.matchAll(/(?:\bconst |, )([A-Z][A-Z0-9_]*) = (-?\d+(?:\.\d+)?)(?=[,;\n])/g)].filter((m) => Number(m[2]) !== 0).map((m) => [m[1], m[2]]);
function literals(src, constants) {
  const out = [...src.matchAll(HEX)].map((m) => m[0].toLowerCase());
  for (const m of src.matchAll(/\.([a-z_]+)\(/g)) {
    if (!HELD.has(m[1])) continue;
    const arg = argAt(src, m.index + m[0].length).trim();
    const own = [...arg.replace(/"(\d+(?:\.\d+)?)px"/g, "$1").matchAll(NUMBER)].some((n) => Number(n[0]) !== 0);
    const named = [...arg.matchAll(/(?<![\w.$])[A-Z][A-Z0-9_]*\b/g)].filter((n) => constants.has(n[0])).map((n) => `${n[0]}=${constants.get(n[0])}`);
    if (own || named.length) out.push(`${m[1]}(${arg})${named.length ? " " + named.join(" ") : ""}`);
  }
  for (const m of src.matchAll(/(?<![\w.$])(txt|shape|dot)\((?!t, |el, r\)|sz = )/g)) {
    const args = argAt(src, m.index + m[0].length), size = m[1] === "dot" ? args : second(args), n = /^\d+(?:\.\d+)?/.exec(size);
    if (n) out.push(`${m[1]}(…, ${n[0]})`);
  }
  return out;
}
const tally = (list) => { const n = {}; for (const x of [...list].sort()) n[x] = (n[x] ?? 0) + 1; return n; };
function scan(names, read) {
  const src = new Map(names.map((f) => [f, read(f)])), constants = new Map([...src.values()].flatMap(constantsOf));
  return Object.fromEntries(names.map((f) => [f, tally(literals(src.get(f), constants))]).filter(([, n]) => Object.keys(n).length));
}
const sum = (o) => Object.values(o).flatMap(Object.values).reduce((a, b) => a + b, 0);
function drift(now, listed) {
  const out = [];
  for (const f of new Set([...Object.keys(now), ...Object.keys(listed)])) for (const k of new Set([...Object.keys(now[f] ?? {}), ...Object.keys(listed[f] ?? {})])) {
    const a = now[f]?.[k] ?? 0, b = listed[f]?.[k] ?? 0;
    if (a > b) out.push(`${f}: ${k} is written ${a} times, ${b} listed: take the value from core/design.js`);
    if (a < b) out.push(`${f}: ${k} is written ${a} times, ${b} listed: shorten tests/design-exceptions.json`);
  }
  return out;
}

test("a mod writes no colour, space, corner, type size, control height or motion of its own; what is left from before is listed, and the list only gets shorter", () => {
  const now = scan(files, (f) => readFileSync(join(ROOT, f), "utf8"));
  const { why, ...listed } = JSON.parse(readFileSync(LIST, "utf8"));
  if (process.env.DESIGN_EXCEPTIONS_WRITE) return writeFileSync(LIST, JSON.stringify({ why, ...now }, null, 1) + "\n");
  expect(Object.keys(listed).filter((f) => !(why[f] ?? why["*"]))).toEqual([]);
  expect(drift(now, listed)).toEqual([]);
  expect(sum(listed)).toBeLessThanOrEqual(CEILING);
});

const TOKENS = ["CLEAR", "LIGHT", "DARK", "SPACE", "RADIUS", "CONTROL", "ICON_SIZE", "TYPE", "MOTION"];
test("a mod that uses a token takes it from core/design.js: a missing import would only show as a view that cannot draw", () => {
  for (const f of files.filter((x) => !x.includes("spec01-kit"))) {
    const src = readFileSync(join(ROOT, f), "utf8"), from = [...src.matchAll(/(?:import|const) \{([^}]*)\} (?:from "\.\/core\/design\.js"|= design);/g)].flatMap((m) => m[1].split(",").map((n) => n.trim()));
    const used = TOKENS.filter((n) => new RegExp(`(?<![\\w.$"])${n}\\b(?!")`).test(src));
    expect([f, used.filter((n) => !from.includes(n))]).toEqual([f, []]);
  }
});

test("the scan sees a literal in a call, in a branch, behind a named constant, and as a colour; a token, a zero and a place on the page pass", () => {
  const src = 'const PAD = 6, N = 3;\ndiv().gap(8).px(on ? 10 : SPACE.s2).h(tall(28)).p(PAD).bg("#FFFFFF").line_height("19px").spring("left", { response: 320 });\ndiv().gap(SPACE.s2).pt(0).w(340).left(12).size(ICON_SIZE).text_size(TYPE.ui.size * k).rounded_full().max_w(800).mr(-SPACE.s1);\ntxt("a, b", 11, x); txt(c(1, 2), TYPE.ui.size); shape(div().p(0), 5)';
  expect(scan(["a.js"], () => src)).toEqual({ "a.js": { "#ffffff": 1, "gap(8)": 1, "h(tall(28))": 1, 'line_height("19px")': 1, "p(PAD) PAD=6": 1, "px(on ? 10 : SPACE.s2)": 1, 'spring("left", { response: 320 })': 1, "shape(…, 5)": 1, "txt(…, 11)": 1 } });
  expect(drift({ a: { "gap(8)": 2 } }, { a: { "gap(8)": 1, "p(6)": 1 } })).toEqual(["a: gap(8) is written 2 times, 1 listed: take the value from core/design.js", "a: p(6) is written 0 times, 1 listed: shorten tests/design-exceptions.json"]);
});

test("the values are the agreed design's", () => {
  expect(LIGHT).toEqual({ background: "#ffffff", canvas: "#ffffff", chrome: "#fafafa", raised: "#f5f5f5", hover: "#f0f0f0", selected: "#ebebeb", border: "#e6e6e6", float: "#ffffff", foreground: "#1a1a1a", muted: "#525252", dim: "#6b6b6b",
    accent: "#1a1a1a", on_accent: "#ffffff", working: "#525252", done: "#137a51", blocked: "#cc2e44", on_blocked: "#ffffff", unverified: "#a06000", scrim: "#00000052" });
  expect(DARK).toEqual({ background: "#202020", canvas: "#202020", chrome: "#1a1a1a", raised: "#282828", hover: "#2e2e2e", selected: "#383838", border: "#363636", float: "#2a2a2a", foreground: "#ececec", muted: "#b8b8b8", dim: "#9a9a9a",
    accent: "#ececec", on_accent: "#1a1a1a", working: "#b8b8b8", done: "#3fb37f", blocked: "#ec5e70", on_blocked: "#1a1a1a", unverified: "#d99a3a", scrim: "#0000008f" });
  expect([Object.values(SPACE), Object.values(RADIUS), Object.values(CONTROL), ICON_SIZE, CLEAR]).toEqual([[4, 8, 12, 16, 24, 32], [4, 8, 12, 16], [24, 32], 16, "#00000000"]);
  expect(TYPE).toEqual({ meta: { size: 12, line: "16px" }, ui: { size: 13, line: "20px" }, title: { size: 14, line: "20px" }, chat: { size: 16, line: "28px" }, page: { size: 20, line: "28px" }, code: { size: 13, line: "20px" } });
  expect(MOTION).toEqual({ enter: { duration: 180, easing: "ease-out" }, leave: { duration: 120, easing: "ease-in" }, fold: { duration: 200, easing: "ease-in-out" }, spring: { response: 320, damping: 0.82 }, rise: 4, spin: 900 });
  expect([FONT.ui, FONT.mono, SHADOW.light.blur, SHADOW.dark.y]).toEqual(["Geist", "JetBrains Mono", 24, 8]);
  for (const n of [...Object.values(SPACE), ...Object.values(RADIUS), ...Object.values(CONTROL), ICON_SIZE, ...Object.values(TYPE).map((t) => parseInt(t.line, 10))]) expect(n % GRID).toBe(0);
});

test("words read on every ground, light and dark", () => {
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0.05);
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return Math.max(x, y) / Math.min(x, y); };
  for (const p of [LIGHT, DARK]) {
    for (const ink of ["foreground", "muted", "dim"]) for (const on of ["background", "chrome", "raised"]) expect([ink, on, contrast(p[ink], p[on]) >= 4.5]).toEqual([ink, on, true]);
    for (const mark of ["done", "blocked", "unverified"]) expect([mark, contrast(p[mark], p.chrome) >= 4.5]).toEqual([mark, true]);
    expect(contrast(p.on_accent, p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.on_blocked, p.blocked)).toBeGreaterThanOrEqual(4.5);
  }
});

const styleOf = (look) => resolve({ "外观": look }).style;
test("a person's spacing lands on whole steps of 4; without it nothing moves", () => {
  for (const name of ["紧凑", "宽松", 0.7, 0.93, 1.4]) for (const at of ["gap", "py", "mt", "mb"]) for (let n = GRID; n <= 40; n++) {
    const got = scaled(at, n, styleOf({ "间距": name }));
    expect([name, n, got % GRID, got >= GRID]).toEqual([name, n, 0, true]);
  }
  expect([8, 12, 16, 24].map((n) => scaled("gap", n, styleOf({ "间距": "紧凑" })))).toEqual([8, 8, 12, 20]);
  expect([8, 12, 16, 24].map((n) => scaled("gap", n, styleOf({ "间距": "宽松" })))).toEqual([8, 16, 20, 28]);
  expect([0, 2, -4, -12].map((n) => scaled("mt", n, styleOf({ "间距": "宽松" })))).toEqual([0, 2, -4, -16]);
  for (const n of [5, 6, 10, 14]) expect(scaled("gap", n, styleOf({ "界面字号": 15, "行距": 1.2 }))).toBe(n);
  expect([scaled("h", CONTROL.m, styleOf({ "间距": "紧凑" })), scaled("h", CONTROL.m, styleOf({ "间距": "宽松" })), scaled("h", 200, styleOf({ "间距": "宽松" }))]).toEqual([28, 40, 200]);
  expect(onGrid(7, 1)).toBe(7);
});

test("a person's corners change the outermost shape; an inner one is the outer less its inset, at least 4, or the control's own 8", () => {
  expect([innerRadius(16, 8), innerRadius(12, 4), innerRadius(8, 4), innerRadius(8, 6), innerRadius(16, 24), innerRadius(16, 16)]).toEqual([8, 8, 4, 4, 8, 8]);
  expect([innerRadius(16, 8, 1.5), innerRadius(16, 8, 0.5), innerRadius(16, 4, 0.5), innerRadius(16, 24, 1.3), innerRadius(16, 8, 0)]).toEqual([16, 8, 4, 8, 0]);
  const big = styleOf({ "圆角": "大" });
  expect([scaled("rounded", 16, big), scaled("rounded", "8px", big), scaled("rounded", RADIUS.s, big)]).toEqual([16 * 1.3, "8px", RADIUS.s]);
  expect(scaled("rounded", 16, styleOf({ "圆角": "直角" }))).toBe(0);
  const made = []; const el = { rounded(v) { made.push(v); return this; } };
  dress(el, big).rounded(`${innerRadius(16, 8, big.radius)}px`);
  expect(made).toEqual([`${16 * 1.3 - 8}px`]);
});

test("every old key of the custom file still counts, and wins over the design's value", () => {
  const c = resolve({ "外观": { "强调色": "#2F6F5E", "界面字体": "Segoe UI", "等宽字体": "Consolas", "界面字号": 15, "对话字号": 18, "终端字号": 14, "行距": 1.2, "间距": "宽松", "圆角": "小", "分隔线": 2,
    "浅色": { "背景": "#fdf6e3", "侧栏底色": "#eeeeee", "右栏底色": "#dddddd", "未验证": "#aa5500", "需要处理": "#aa0000" }, "深色": { "完成": "#00ff00", "进行中": "#0000ff" } } });
  expect([c.palette.light.accent, c.palette.dark.accent, c.palette.light.background, c.palette.light.canvas, c.palette.light.chrome, c.colors.light.panel, c.palette.light.unverified, c.palette.light.blocked, c.palette.dark.done, c.palette.dark.working])
    .toEqual(["#2f6f5e", "#2f6f5e", "#fdf6e3", "#fdf6e3", "#eeeeee", "#dddddd", "#aa5500", "#aa0000", "#00ff00", "#0000ff"]);
  expect([c.palette.light.muted, c.palette.dark.raised]).toEqual([LIGHT.muted, DARK.raised]);
  expect([c.uiFont, c.mono, c.chat, c.terminal, c.rule, c.style]).toEqual(["Segoe UI", "Consolas", 18, 14, 2, { font: 15 / 13, gap: 1.2, radius: 0.5, line: 1.2 }]);
});

const probe = () => { const got = {}, el = new Proxy({}, { get: (_t, k) => (...a) => { got[k] = a.length > 1 ? a : a[0]; return el; } }); return { el, got }; };
test("a component is pressed by pointer or keyboard through one click: Herdr sends that click itself when Enter or Space is let go", () => {
  const t = { ...LIGHT }, { el, got } = probe(); let pressed = 0, stopped = 0;
  const cx = { stop_propagation: () => { stopped++; } };
  button(el, t, { fn: () => { pressed++; } });
  expect([got.tab_index, typeof got.focus, got.h, got.rounded]).toEqual([0, "function", 32, 8]);
  for (const key of ["enter", "space"]) got.on_key_down({ key }, cx);
  expect([pressed, stopped]).toEqual([0, 2]);
  got.on_key_down({ key: "tab" }, cx); expect(stopped).toBe(2);
  got.on_mouse_down[1]({}, cx); expect([pressed, stopped]).toEqual([0, 3]);
  got.on_click({}, cx); expect([pressed, stopped]).toEqual([1, 4]);
});
test("a button that is off, or that must not take the keyboard, is no tab stop", () => {
  for (const opts of [{ off: true, fn: () => {} }, { fn: null }]) { const { el, got } = probe(); button(el, LIGHT, opts); expect([got.tab_index, got.on_click]).toEqual([undefined, undefined]); }
  const { el, got } = probe(); press(el, LIGHT, () => {}, { tab: false }); expect([got.tab_index, typeof got.on_click]).toEqual([undefined, "function"]);
});
