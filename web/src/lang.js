import { pickLang, setLang } from "../../core/i18n.js";

const KEY = "loomr.lang";
const kept = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const langChoice = () => kept() ?? "auto";
export function chooseLang(v) {
  try { if (v === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch {}
  location.reload();
}
const now = pickLang(kept(), typeof navigator === "undefined" ? "en" : navigator.language);
setLang(now);
if (typeof document !== "undefined") document.documentElement.lang = now === "zh" ? "zh-CN" : "en";
