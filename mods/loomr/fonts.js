// User-adjustable fonts (settings: ui_font, mono_font). Saved in flockbook/config.json; every view reads the
// same shared config, so a change applies at once. A font name the machine does not have falls back to the
// next available family: first the chosen kind's list, then Chinese-capable UI fonts for mono text.
import { fonts as herdrFonts } from "herdr";
import { setting } from "./config.js";

export const UI_FONT_PRESETS = ["Microsoft YaHei", "Noto Sans SC", "PingFang SC", "Segoe UI", "Maple Mono NF CN"];
export const MONO_FONT_PRESETS = ["Maple Mono NF CN", "JetBrains Mono", "Cascadia Mono", "Consolas", "Menlo"];
export const UI_FONT_FALLBACKS = ["Microsoft YaHei", "Microsoft YaHei UI", "Noto Sans SC", "PingFang SC", "Maple Mono NF CN", "Segoe UI"];
export const MONO_FONT_FALLBACKS = ["Maple Mono NF CN", "Sarasa Mono SC", "Noto Sans Mono CJK SC", "JetBrains Mono", "Cascadia Mono", "Consolas", "Menlo", ...UI_FONT_FALLBACKS];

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

export function resolveUiFont(requested = setting("ui_font")) { return pick(requested, UI_FONT_FALLBACKS); }
export function resolveMonoFont(requested = setting("mono_font")) { return pick(requested, MONO_FONT_FALLBACKS); }
export const uiFont = () => resolveUiFont();
export const monoFont = () => resolveMonoFont();
// A truthful note for the settings dialog: which family actually draws the text.
export function fontInUse(key) {
  const want = setting(key), got = key === "mono_font" ? resolveMonoFont() : resolveUiFont();
  return want.toLowerCase() === got.toLowerCase() ? null : got;
}
