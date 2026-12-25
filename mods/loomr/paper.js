import { MARKED } from "./core/design.js";
import { theme as herdrTheme } from "herdr";
import { custom } from "./custom.js";

export const MARK = MARKED.found, MARK_CURRENT = MARKED.current;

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
