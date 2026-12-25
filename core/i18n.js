import { ZH, EN_NAMES } from "./zh.js";

let lang = "en";
export const LANGS = ["auto", "zh", "en"];
export const langNow = () => lang;
export function setLang(l) {
  const next = l === "zh" ? "zh" : "en", changed = next !== lang;
  lang = next;
  return changed;
}
export const pickLang = (choice, system) => (choice === "zh" || choice === "en" ? choice : /^zh\b/i.test(String(system ?? "").trim()) ? "zh" : "en");
export const fill = (text, args) => (args.length ? text.replace(/\{(\d)\}/g, (m, i) => (args[i] === undefined ? m : String(args[i]))) : text);
export const tr = (text, ...args) => fill(lang === "zh" && Object.hasOwn(ZH, text) ? ZH[text] : text, args);
export const trn = (n, one, many, ...args) => tr(n === 1 ? one : many, n, ...args);
export const nameOf = (name) => (lang === "zh" ? name : EN_NAMES[name] ?? name);

export function keyHint(chord, platform) {
  const mac = platform === "macos";
  const parts = chord.split("+");
  if (mac) return parts.map((p) => ({ mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" })[p] ?? p.toUpperCase()).join("");
  const order = ["mod", "ctrl", "alt", "shift"];
  return [...order.filter((k) => parts.includes(k)), ...parts.filter((p) => !order.includes(p))].map((p) => ({ mod: "Ctrl", ctrl: "Ctrl", alt: "Alt", shift: "Shift" })[p] ?? (p.length === 1 ? p.toUpperCase() : p)).join("+");
}

const lives = new Set();
export const forget = (...owners) => { for (const l of lives) if (owners.includes(l.owner)) lives.delete(l); };
export function live(owner, key, make, wire = () => {}) {
  owner[key] = make(); wire(owner[key]);
  lives.add({ owner, key, make, wire, at: lang });
}
export function relabel() {
  let n = 0;
  for (const l of lives) {
    if (l.at === lang) continue;
    l.at = lang;
    try {
      const old = l.owner[l.key], was = old.value(), next = l.owner[l.key] = l.make();
      n++; l.wire(next);
      if (was) next.set_value(was);
      old.release?.();
    } catch { lives.delete(l); }
  }
  return n > 0;
}

const DAYS = { Sun: "周日", Mon: "周一", Tue: "周二", Wed: "周三", Thu: "周四", Fri: "周五", Sat: "周六" };
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const span = (s) => s.replace(/(\d+)h/, "$1 小时").replace(/(\d+)m/, "$1 分").replace(/(\d+)s/, "$1 秒");
const ROW_PARTS = [
  [/^Worked (.+)$/, (m) => "用时 " + span(m[1])], [/^(\d+) tools?$/, (m) => m[1] + " 次工具调用"], [/^Yesterday (.+)$/, (m) => "昨天 " + m[1]],
  [/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (\d+) ([A-Z][a-z]{2}) (.+)$/, (m) => `${MONTHS.indexOf(m[3]) + 1} 月 ${m[2]} 日 ${DAYS[m[1]]} ${m[4]}`],
  [/^(?:Context|Conversation) compacted$/, () => "上下文已压缩"], [/^Interrupted$/, () => "已中断"],
];
const TOOL_ROWS = [
  [/^Ran (a|\d+) commands?$/, "执行了 {n} 条命令"], [/^Read (a|\d+) files?$/, "读取了 {n} 个文件"], [/^Edited (a|\d+) files?$/, "修改了 {n} 个文件"], [/^Edited files(?: (\d+) times)?$/, "修改文件 {n} 次"], [/^Wrote (a|\d+) files?$/, "写入了 {n} 个文件"],
  [/^Searched the code(?: (\d+) times)?$/, "搜索代码 {n} 次"], [/^Searched the web(?: (\d+) times)?$/, "查网页 {n} 次"], [/^Delegated (a|\d+) tasks?$/, "交出了 {n} 个子任务"], [/^Used (?:a connector|connectors (\d+) times)$/, "使用连接器 {n} 次"], [/^Updated the (?:to-do list|plan)$/, "更新了计划"], [/^Used (.+)$/, "使用了 {n}"],
];
const WANTS = { "run a command": "执行命令", "edit a file": "修改文件", "write a file": "写入文件", "read a file": "读取文件", "use the web": "访问网页" };
export function sayTool(text) {
  const s = String(text ?? "");
  if (lang !== "zh") return s;
  const wants = /^Wants to (.+)$/.exec(s)?.[1];
  if (wants) return "请求" + (WANTS[wants] ?? "使用 " + wants.replace(/^use /, ""));
  for (const [re, to] of TOOL_ROWS) { const m = re.exec(s); if (m) return to.replace("{n}", m[1] === "a" || m[1] === undefined ? "1" : m[1]); }
  return tr(s);
}
export function sayRow(text) {
  if (lang !== "zh") return text || "";
  return String(text ?? "").split(" · ").map((p) => { for (const [re, to] of ROW_PARTS) { const m = re.exec(p); if (m) return to(m); } return p; }).join(" · ");
}
