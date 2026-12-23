import { theme as herdrTheme } from "herdr";
import { LIGHT, DARK } from "./core/custom.js";
import { custom } from "./custom.js";

export { LIGHT, DARK };
export const MARK = "#8080804d", MARK_CURRENT = "#808080a6";

export function isLight(color) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(String(color ?? ""));
  if (!m) return null;
  const [r, g, b] = m.slice(1, 4).map((x) => parseInt(x, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b >= 128;
}
export function paper(base) {
  const light = isLight(base?.background), { palette } = custom();
  return light === null ? base : light ? palette.light : palette.dark;
}
export const theme = () => paper(herdrTheme());
