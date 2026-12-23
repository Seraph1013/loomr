import { parseJsonc, setIn } from "./jsonc.js";

export const LIGHT = Object.freeze({
  background: "#ffffff", canvas: "#ffffff", chrome: "#ffffff", raised: "#f5f5f5", hover: "#f0f0f0", selected: "#ebebeb", border: "#e6e6e6",
  foreground: "#1a1a1a", muted: "#646464", dim: "#8a8a8a", accent: "#1a1a1a", working: "#646464", done: "#16865a", blocked: "#d6334a",
});
export const DARK = Object.freeze({
  background: "#202020", canvas: "#202020", chrome: "#1c1c1c", raised: "#272727", hover: "#2c2c2c", selected: "#363636", border: "#323232",
  foreground: "#ececec", muted: "#a2a2a2", dim: "#757575", accent: "#ececec", working: "#a2a2a2", done: "#3fb37f", blocked: "#ec5e70",
});
export const CODE_FONT = "JetBrains Mono";
export const ACCENTS = [["默认", null], ["墨绿", "#2f6f5e"], ["蓝", "#2f6fdb"], ["紫", "#7a5af0"], ["橙", "#c2571a"], ["红", "#c8324a"]];
export const UI_SIZE = 13, CHAT_SIZE = 16;

export const COLORS = Object.freeze({
  "背景": "background", "侧栏底色": "chrome", "右栏底色": "panel", "浮起底色": "raised", "悬停底色": "hover", "选中底色": "selected", "边线": "border",
  "文字": "foreground", "次要文字": "muted", "更淡文字": "dim", "强调色": "accent", "进行中": "working", "完成": "done", "需要处理": "blocked", "未验证": "unverified",
});
const SPACING = { "紧凑": 0.8, "标准": 1, "宽松": 1.2 }, RADIUS = { "直角": 0, "小": 0.5, "标准": 1, "大": 1.3 };
const COLUMNS = ["侧栏", "对话", "右栏"], TABS = { "收件箱": "pending", "线程": "stream", "大纲": "outline" }, SCREENS = { "切换": "stack", "左右": "row", "上下": "column" };
export const ICONS = Object.freeze(["arrow-down", "bell", "branch", "check", "chevron-down", "chevron-left", "chevron-right", "close", "copy", "doc", "eye-off", "file-text",
  "folder", "gear", "globe", "grid", "image", "link", "loomr", "message", "phone", "plus", "quote", "refresh", "search", "send", "sidebar", "spinner", "split", "terminal", "tool"]);

export const ACTIONS = Object.freeze({
  "新标签": { icon: "plus", loomr: "new-tab" },
  "新工作区": { icon: "folder", run: ["space.new"] },
  "新工作树": { icon: "branch", overlay: { mod: "worktree", props: { action: "new" }, kind: "dialog" } },
  "终端": { icon: "terminal", loomr: "terminal" },
  "资源": { icon: "link", loomr: "resources" },
  "查找": { icon: "search", loomr: "find" },
  "收起侧栏": { icon: "sidebar", loomr: "sidebar" },
  "右栏": { icon: "sidebar", loomr: "panel" },
  "Loomr 设置": { icon: "loomr", loomr: "settings" },
  "Herdr 设置": { icon: "gear", run: ["app.settings"] },
  "命令面板": { icon: "grid", run: ["app.palette"] },
  "快捷键": { icon: "tool", run: ["app.help"] },
  "显示对话": { icon: "message", loomr: "chat" },
  "显示窗格": { icon: "split", loomr: "panes" },
  "向右分屏": { icon: "split", run: ["pane.split", { direction: "right" }] },
  "向下分屏": { icon: "split", run: ["pane.split", { direction: "down" }] },
  "上一个标签": { icon: "chevron-left", run: ["tab.prev"] },
  "下一个标签": { icon: "chevron-right", run: ["tab.next"] },
  "上一个工作区": { icon: "chevron-left", run: ["space.prev"] },
  "下一个工作区": { icon: "chevron-right", run: ["space.next"] },
  "切换布局": { icon: "grid", run: ["layout.switch"] },
  "放大": { icon: "plus", run: ["app.zoom_in"] },
  "缩小": { icon: "arrow-down", run: ["app.zoom_out"] },
  "原始大小": { icon: "refresh", run: ["app.zoom_reset"] },
  "对话字变大": { icon: "plus", loomr: "text-larger" },
  "对话字变小": { icon: "arrow-down", loomr: "text-smaller" },
  "最小化": { icon: "chevron-down", run: ["window.minimize"] },
  "最大化": { icon: "grid", run: ["window.maximize"] },
  "关闭窗口": { icon: "close", run: ["window.close"] },
});

export const PLACES = Object.freeze({
  "侧栏顶部": { list: ["收起侧栏", "终端", "资源"], must: ["收起侧栏"] },
  "侧栏上方": { list: ["新标签"] },
  "工作区标题": { list: ["只看 Lead", "新工作区"], own: ["只看 Lead"] },
  "侧栏下方": { list: ["Loomr 设置", "Herdr 设置"], must: ["Loomr 设置"] },
  "对话顶部": { list: ["右栏"], must: ["右栏"] },
  "输入框": { list: ["附件", "分支", "发送"], own: ["附件", "分支", "发送"], must: ["发送"] },
  "右栏页签": { list: ["收件箱", "线程", "大纲"], own: ["收件箱", "线程", "大纲"], must: ["收件箱"] },
  "右栏卡片": { list: ["引用", "稍后 1 天", "稍后 3 天", "撤回"], own: ["引用", "稍后 1 天", "稍后 3 天", "撤回"], closed: true },
  "消息悬停": { list: ["引用", "复制代码"], own: ["引用", "复制代码"] },
  "消息菜单": { list: ["打开图片", "复制代码", "复制消息", "引用"], own: ["打开图片", "复制代码", "复制消息", "引用"] },
  "标签菜单": { list: ["打开", "重命名", "左移", "右移", "打开终端", "对话或窗格", "向右分屏", "向下分屏", "远程助手", "收起标签", "关闭标签"],
    own: ["打开", "重命名", "左移", "右移", "打开终端", "对话或窗格", "远程助手", "收起标签", "关闭标签"] },
  "工作区菜单": { list: ["在此新建标签", "重命名", "关闭工作区"], own: ["在此新建标签", "重命名", "关闭工作区"] },
});
const OWN = [...new Set(Object.values(PLACES).flatMap((p) => p.own ?? []))];

const ASKS_A_PERSON = [
  /\b(?:loomr|loom|feed)(?:\.exe)?["']?\s+(?!(?:ls|show|body|search|brief|view|skills|lead|config\s+--json|outline\s+read|--version|-v|--help|help)\b)/i,
  /--role[\s=]+["']?human/i, /--ack-critical/i, /\bharness\.sh\b/i, /\bcli[\\/]main\.js\b/i,
  /\bgit\b[^|;&\n]*\s(?:merge|push|rebase|cherry-pick)\b/i, /\bgh\b[^|;&\n]*\s(?:pr\s+(?:merge|review)|api)\b/i,
  /\bhc(?:\.exe)?["']?\s+(?:send|keys|paste)\b/i, /\bherdr-app(?:\.exe)?["']?\s+do\b/i,
];
export const needsPerson = (command) => ASKS_A_PERSON.some((re) => re.test(String(command ?? "")));

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const say = (v) => { const s = typeof v === "string" ? `「${v}」` : JSON.stringify(v); return s.length > 60 ? s.slice(0, 57) + "…" : s; };
const near = (key, names) => {
  const score = (n) => [...n].filter((c) => key.includes(c)).length / Math.max(n.length, key.length);
  const best = [...names].sort((a, b) => score(b) - score(a))[0];
  return best !== undefined && score(best) >= 0.5 ? `，是不是想写「${best}」` : "";
};

const flag = { ok: (v) => typeof v === "boolean", allow: "true（显示）或 false（隐藏）" };
const range = (min, max, unit = "") => ({ ok: (v) => typeof v === "number" && v >= min && v <= max, allow: `${min} 到 ${max} 之间的数字${unit}，不加引号` });
const oneOf = (names) => ({ ok: (v) => typeof v === "string" && names.includes(v), allow: names.map((n) => `"${n}"`).join("、") });
const levels = (table, min, max) => ({ ok: (v) => (typeof v === "string" ? Object.hasOwn(table, v) : typeof v === "number" && v >= min && v <= max), allow: `${Object.keys(table).map((n) => `"${n}"`).join("、")}，或 ${min} 到 ${max} 之间的数字` });
const color = { ok: (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v), allow: "\"#\" 加 6 位数字或 a-f 字母，比如 \"#2f6f5e\"" };
const text = (max) => ({ ok: (v) => typeof v === "string" && v.trim() !== "" && v.length <= max && !/[\r\n]/.test(v), allow: `1 到 ${max} 个字的一行文字` });
const block = { ok: (v) => typeof v === "string" && v.trim() !== "" && v.length <= 4000, allow: "1 到 4000 个字的文字，换行写成 \\n" };
const icon = { ok: (v) => typeof v === "string" && (ICONS.includes(v) || /^[\w\u4e00-\u9fff-]+\.svg$/.test(v)), allow: `${ICONS.join("、")}，或你放在 loomr-user/icons/ 里的 .svg 文件名` };
const fontOf = (fonts) => ({ ok: (v) => typeof v === "string" && v.trim() !== "" && (!fonts?.length || fonts.includes(v)), allow: "本机装了的字体名，要和系统里显示的完全一致，比如 \"Microsoft YaHei UI\"" });

const shape = (fonts) => {
  const colors = Object.fromEntries(Object.keys(COLORS).map((k) => [k, color])), font = fontOf(fonts);
  return {
    "外观": { "强调色": color, "界面字体": font, "等宽字体": font, "界面字号": range(10, 20), "对话字号": range(12, 24), "终端字号": range(9, 24),
      "行距": range(0.9, 1.5), "间距": levels(SPACING, 0.7, 1.4), "圆角": levels(RADIUS, 0, 1.5), "分隔线": range(0, 6), "浅色": colors, "深色": colors },
    "布局": { "顺序": "order", "对话和终端": oneOf(Object.keys(SCREENS)), "侧栏": { "显示": flag, "宽": range(180, 480) },
      "右栏": { "显示": flag, "宽": range(260, 800), "高": range(160, 700), "位置": oneOf(["按顺序", "下边"]), "默认页签": oneOf(Object.keys(TABS)) } },
    "按钮": Object.fromEntries(Object.keys(PLACES).map((k) => [k, "buttons"])),
    "改按钮": "rename",
    "我的按钮": "mine",
  };
};

export function check(value, { fonts = null } = {}) {
  const errors = [], bad = (where, got, allow) => { errors.push({ where: where.join(" → ") || "整个文件", got, allow }); };
  if (!isObject(value)) { bad([], "最外层不是 { }", "最外层是一对 { }，里面写要改的项"); return errors; }
  const mine = isObject(value["我的按钮"]) ? Object.keys(value["我的按钮"]) : [];
  const buttonNames = (place) => [...PLACES[place].list, ...(PLACES[place].closed ? [] : [...Object.keys(ACTIONS), ...mine])];
  const special = {
    order(v, at) {
      if (!Array.isArray(v) || v.length !== 3 || COLUMNS.some((c) => !v.includes(c))) bad(at, say(v), "三个都要写，从左到右排，比如 [\"侧栏\", \"对话\", \"右栏\"]");
    },
    buttons(v, at) {
      const place = at.at(-1), names = buttonNames(place);
      if (!Array.isArray(v)) return bad(at, say(v), "一个用 [ ] 括起来的按钮名单");
      v.forEach((b, i) => {
        if (!names.includes(b)) bad(at, `不认识 ${say(b)}${near(String(b), names)}`, `可以写：${names.join("、")}`);
        else if (v.indexOf(b) !== i) bad(at, `「${b}」写了两遍`, "每个按钮只写一次");
      });
      for (const m of PLACES[place].must ?? []) if (!v.includes(m)) bad(at, `少了「${m}」`, `「${m}」不能隐藏，请写回名单里`);
    },
    rename(v, at) {
      if (!isObject(v)) return bad(at, say(v), "一对 { }，里面是「按钮名: { 名称, 图标 }」");
      const names = [...new Set([...Object.keys(ACTIONS), ...OWN])];
      for (const [k, o] of Object.entries(v)) {
        if (!names.includes(k)) bad([...at, k], `没有叫「${k}」的按钮${near(k, names)}`, `可以写：${names.join("、")}`);
        else walk({ "名称": text(24), "图标": icon }, o, [...at, k]);
      }
    },
    mine(v, at) {
      if (!isObject(v)) return bad(at, say(v), "一对 { }，里面是「按钮名: { 图标, 动作 }」");
      const does = ["动作", "填入文字", "运行命令"];
      for (const [k, o] of Object.entries(v)) {
        const here = [...at, k];
        if (!k.trim() || k.length > 24) bad(here, "名字太长或是空的", "1 到 24 个字");
        if (Object.hasOwn(ACTIONS, k) || OWN.includes(k)) bad(here, `「${k}」和自带按钮重名`, "换一个名字；只想改自带按钮的话写在「改按钮」里");
        if (!isObject(o)) { bad(here, say(o), "一对 { }，里面写图标和要做的事"); continue; }
        walk({ "图标": icon, "说明": text(80), "动作": oneOf(Object.keys(ACTIONS)), "填入文字": block, "运行命令": text(1000) }, o, here);
        const n = does.filter((d) => d in o);
        if (n.length !== 1) bad(here, n.length ? `同时写了「${n.join("」和「")}」` : "没有写要做什么", "「动作」「填入文字」「运行命令」三个里只写一个");
        if (typeof o["运行命令"] === "string" && needsPerson(o["运行命令"])) bad([...here, "运行命令"], say(o["运行命令"]), "批准、合入、推送、代人回复这类要你当面决定的命令不能做成按钮，请在终端里自己敲");
      }
    },
  };
  function walk(spec, v, at) {
    if (typeof spec === "string") return special[spec](v, at);
    if (typeof spec.ok === "function") { if (!spec.ok(v)) bad(at, say(v), `可以写：${spec.allow}`); return; }
    if (!isObject(v)) return bad(at, say(v), `一对 { }，里面可以写：${Object.keys(spec).join("、")}`);
    for (const [k, x] of Object.entries(v)) {
      if (Object.hasOwn(spec, k)) walk(spec[k], x, [...at, k]);
      else bad([...at, k], `不认识「${k}」${near(k, Object.keys(spec))}`, `可以写：${Object.keys(spec).join("、")}`);
    }
  }
  walk(shape(fonts), value, []);
  return errors;
}

export function readCustom(source, options) {
  let value;
  try { value = parseJsonc(source).value; }
  catch (e) { return { value: null, errors: [{ where: e.line ? `第 ${e.line} 行第 ${e.column} 个字` : "整个文件", got: e.message, allow: "改好这一处再保存" }] }; }
  const errors = check(value, options);
  return errors.length ? { value: null, errors } : { value: JSON.parse(JSON.stringify(value)), errors };
}

const byKey = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [COLORS[k], v.toLowerCase()]));
const level = (table, v) => (v === undefined ? 1 : typeof v === "string" ? table[v] : v);

export function resolve(raw) {
  const v = raw ?? {}, look = v["外观"] ?? {}, lay = v["布局"] ?? {}, side = lay["侧栏"] ?? {}, panel = lay["右栏"] ?? {};
  const accent = look["强调色"] ? { accent: look["强调色"].toLowerCase() } : {};
  const colors = { light: { ...accent, ...byKey(look["浅色"]) }, dark: { ...accent, ...byKey(look["深色"]) } };
  return {
    colors,
    palette: { light: Object.keys(colors.light).length ? paletteOf(LIGHT, colors.light) : LIGHT, dark: Object.keys(colors.dark).length ? paletteOf(DARK, colors.dark) : DARK },
    style: { font: (look["界面字号"] ?? UI_SIZE) / UI_SIZE, gap: level(SPACING, look["间距"]), radius: level(RADIUS, look["圆角"]), line: look["行距"] ?? 1 },
    mono: look["等宽字体"] ?? CODE_FONT, uiFont: look["界面字体"] ?? null, monoSet: look["等宽字体"] ?? null, chat: look["对话字号"] ?? null, terminal: look["终端字号"] ?? null, rule: look["分隔线"] ?? null,
    order: lay["顺序"] ?? COLUMNS, below: panel["位置"] === "下边", screen: SCREENS[lay["对话和终端"]] ?? "stack",
    side: { shown: side["显示"] !== false, width: side["宽"] ?? null }, panel: { shown: panel["显示"] !== false, width: panel["宽"] ?? null, height: panel["高"] ?? 300 },
    tab: TABS[panel["默认页签"]] ?? "pending",
    buttons: Object.fromEntries(Object.entries(PLACES).map(([k, p]) => [k, v["按钮"]?.[k] ?? p.list])),
    rename: v["改按钮"] ?? {}, mine: v["我的按钮"] ?? {},
    ownLayout: Object.keys(look).length > 0 || Object.keys(lay).length > 0,
  };
}
const paletteOf = (base, set) => Object.freeze({ ...base, ...(set.background ? { canvas: set.background } : {}), ...set });

export function buttonOf(cfg, name) {
  const change = cfg.rename[name] ?? {}, own = cfg.mine[name], act = own?.["动作"] ? ACTIONS[own["动作"]] : own ? null : ACTIONS[name];
  return { name, label: change["名称"] ?? null, icon: change["图标"] ?? own?.["图标"] ?? act?.icon ?? null, tip: own?.["说明"] ?? null,
    own: Boolean(own), act, fill: own?.["填入文字"] ?? null, command: own?.["运行命令"] ?? null };
}

const LENGTHS = ["text_size", "line_height", "rounded", "rounded_t", "rounded_b", "rounded_l", "rounded_r", "rounded_tl", "rounded_tr", "rounded_bl", "rounded_br",
  "gap", "py", "pt", "pb", "my", "mt", "mb", "h", "min_h"];
const px = (v) => (typeof v === "string" && /^\d+(?:\.\d+)?px$/.test(v) ? parseFloat(v) : null);
export function scaled(name, v, s) {
  const n = typeof v === "number" ? v : px(v);
  if (n === null) return v;
  if (name === "text_size") return n * s.font;
  if (name === "line_height") return `${Math.round(n * s.font * s.line * 2) / 2}px`;
  if (name.startsWith("rounded")) return n <= 6 ? v : n * s.radius;
  if (name === "h" || name === "min_h") return n < 20 || n > 48 ? v : Math.round(n * Math.max(s.gap, s.font * 0.92));
  return n * s.gap;
}
const plain = (s) => !s || (s.font === 1 && s.gap === 1 && s.radius === 1 && s.line === 1);
export function dress(el, s, names = LENGTHS) {
  if (plain(s)) return el;
  for (const name of names) {
    const set = el[name];
    if (typeof set === "function") el[name] = function (v) { return set.call(this, scaled(name, v, s)); };
  }
  return el;
}
export const ROUNDS = LENGTHS.filter((n) => n.startsWith("rounded"));

const copy = (v) => JSON.parse(JSON.stringify(v));
export const MINE = "loomr-mine", MINE_THEMES = { light: "loomr-mine-light", dark: "loomr-mine-dark" };
export function layoutFor(base, cfg) {
  const root = copy(base), node = (id) => root.children?.find((c) => c.id === id);
  const side = node("sidebar"), work = node("work"), panel = node("panel");
  if (root.type !== "row" || !side || !work || !panel) return null;
  root.title = "loomr（我的）";
  if (Object.keys(cfg.colors.light).length || Object.keys(cfg.colors.dark).length) root.theme = { ...MINE_THEMES };
  if (cfg.uiFont) root.ui_font = cfg.uiFont;
  if (cfg.monoSet) root.font = cfg.monoSet;
  if (cfg.terminal) root.font_size = cfg.terminal;
  if (cfg.rule !== null) root.divider = { width: cfg.rule, color: "border", hover: "accent" };
  const size = (n, v) => { if (v !== null) { n.size = { px: v }; n.min = Math.min(n.min ?? v, v); n.max = Math.max(n.max ?? v, v); } };
  size(side, cfg.side.width); side.hidden = !cfg.side.shown;
  size(panel, cfg.panel.width); panel.hidden = !cfg.panel.shown;
  const screen = work.children?.find((c) => c.id === "screen");
  if (screen && cfg.screen !== "stack") { screen.type = cfg.screen; delete screen.active; screen.divider = { width: Math.max(1, cfg.rule ?? 1), color: "border" }; }
  const parts = { "侧栏": side, "对话": work, "右栏": panel };
  root.children = cfg.order.map((k) => parts[k]);
  if (cfg.below) {
    root.children = root.children.filter((c) => c !== panel);
    Object.assign(panel, { size: { px: cfg.panel.height }, min: Math.min(140, cfg.panel.height), max: Math.max(700, cfg.panel.height) });
    root.children[root.children.indexOf(work)] = { id: "middle", type: "column", ...(root.divider ? { divider: root.divider } : {}), children: [work, panel] };
  }
  return root;
}

const THEME_KEYS = ["canvas", "chrome", "raised", "hover", "selected", "border", "muted", "dim", "accent", "working", "done", "blocked"];
export function themeFor(from, set, fallback) {
  const c = { ...fallback, ...from }, out = { ...set, ...(set.background ? { canvas: set.background } : {}) };
  const hex = (v, d) => (typeof v === "string" && /^#[0-9a-f]{6}/i.test(v) ? v.slice(0, 7) : d);
  const at = (k) => out[k] ?? hex(c[k], fallback[k]);
  return { background: at("background"), foreground: at("foreground"), selection: hex(c.selection, fallback.selected), cursor: at("foreground"),
    ansi: Array.from({ length: 16 }, (_, i) => hex(c["ansi" + i], i === 0 || i === 8 ? fallback.dim : fallback.foreground)),
    colors: Object.fromEntries(THEME_KEYS.map((k) => [k, at(k)])) };
}

export const BLANK = `{
  // Loomr 定制文件。只写想改的项，没写的都用默认。保存后自动生效。
  // 双斜杠后面是给自己看的备注。每一项的说明见 docs/customize.zh-CN.md
}
`;
export function writeItem(source, path, value) { return setIn(source?.trim() ? source : BLANK, path, value); }
