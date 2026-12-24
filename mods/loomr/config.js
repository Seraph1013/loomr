import { custom, setItem } from "./custom.js";
import { appHome, readTextFile, writeTextFile, notify } from "herdr";
import { shared, setShared } from "./snap.js";
import { tr } from "./core/i18n.js";

export const KEY_CONFIG = "flockbook.config";
export const DEFAULTS = { orchestrator_mode: true, text_size: "default", status_row: "show", remote_helper: "ask", language: "auto" };
export const CHOICES = { orchestrator_mode: [true, false], text_size: ["small", "default", "large"], status_row: ["show", "hide"], remote_helper: ["ask", "never"], language: ["auto", "zh", "en"] };
const TEXT_PX = { small: 14, default: 16, large: 18 };
const TEXT_NAME = { small: "Small", default: "Default", large: "Large" };
export const textScale = () => (custom().chat ?? TEXT_PX[setting("text_size")]) / 16;

export async function stepTextSize(c) {
  if (custom().chat) return setItem(["外观", "对话字号"], c === "text-default" ? 16 : Math.max(12, Math.min(24, custom().chat + (c === "text-larger" ? 1 : -1))));
  const order = CHOICES.text_size, i = order.indexOf(setting("text_size"));
  const to = c === "text-default" ? "default" : order[Math.max(0, Math.min(order.length - 1, i + (c === "text-larger" ? 1 : -1)))];
  if (to === order[i]) return false;
  const ok = await setSetting("text_size", to);
  if (ok) notify({ title: tr("Chat text: {0}", tr(TEXT_NAME[to])), level: "info", timeout: 1500 });
  return ok;
}
export const configPath = () => `${appHome()}/flockbook/config.json`;

export function parseConfig(text) {
  if (text == null) return { file: {}, bad: false, text: null };
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return { file: v, bad: false, text };
  } catch { }
  return { file: {}, bad: true, text };
}

export function setting(key) {
  const v = shared(KEY_CONFIG)?.file?.[key];
  return CHOICES[key]?.includes(v) ? v : DEFAULTS[key];
}
export const configBad = () => shared(KEY_CONFIG)?.bad === true;

export async function loadConfig() {
  let text = null;
  try { text = await readTextFile(configPath()); } catch { text = null; }
  const c = parseConfig(text);
  const was = shared(KEY_CONFIG);
  if (!was || was.text !== c.text) setShared(KEY_CONFIG, c);
  return c;
}

export async function setSetting(key, value) {
  for (let i = 0; i < 2; i++) {
    const c = await loadConfig();
    if (c.bad) return false;
    const file = { ...c.file, [key]: value };
    const text = JSON.stringify(file, null, 2) + "\n";
    try { await writeTextFile(configPath(), text, c.text); }
    catch { continue; }
    setShared(KEY_CONFIG, { file, bad: false, text });
    return true;
  }
  return false;
}
