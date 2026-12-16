// The same user font settings as mods/loomr/fonts.js, read straight from flockbook/config.json's shared copy
// so the spec01 mods do not import the loomr mod across mod folders. Keep the defaults and fallbacks in sync.
import { fonts as herdrFonts, shared } from "herdr";

const KEY_CONFIG = "flockbook.config";
const DEFAULTS = { ui_font: "Microsoft YaHei", mono_font: "Maple Mono NF CN" };
export const UI_FONT_FALLBACKS = ["Microsoft YaHei", "Microsoft YaHei UI", "Noto Sans SC", "PingFang SC", "Maple Mono NF CN", "Segoe UI"];
export const MONO_FONT_FALLBACKS = ["Maple Mono NF CN", "Sarasa Mono SC", "Noto Sans Mono CJK SC", "JetBrains Mono", "Cascadia Mono", "Consolas", "Menlo", ...UI_FONT_FALLBACKS];

const clean = (v) => { if (typeof v !== "string") return null; const s = v.trim().replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").slice(0, 120).trim(); return s || null; };
function setting(key) {
  return clean(shared?.(KEY_CONFIG)?.file?.[key]) ?? DEFAULTS[key];
}

let catalog;
export function clearFontCache() { catalog = undefined; }
function machineFonts() {
  if (catalog !== undefined) return catalog;
  try {
    const list = typeof herdrFonts === "function" ? herdrFonts() : null;
    if (Array.isArray(list) && list.length) {
      const m = new Map();
      for (const name of list) {
        if (typeof name !== "string") continue;
        const n = name.trim();
        if (n && !m.has(n.toLowerCase())) m.set(n.toLowerCase(), n);
      }
      catalog = m;
    } else catalog = null;
  } catch { catalog = null; }
  return catalog;
}
function pick(requested, fallbacks) {
  const want = String(requested ?? "").trim();
  const m = machineFonts();
  if (!m) return want || fallbacks[0];
  const find = (name) => { const n = String(name ?? "").trim(); return n ? m.get(n.toLowerCase()) : null; };
  return find(want) || fallbacks.map(find).find(Boolean) || fallbacks[0];
}
export const resolveUiFont = (requested = setting("ui_font")) => pick(requested, UI_FONT_FALLBACKS);
export const resolveMonoFont = (requested = setting("mono_font")) => pick(requested, MONO_FONT_FALLBACKS);
export const uiFont = () => resolveUiFont();
export const monoFont = () => resolveMonoFont();
