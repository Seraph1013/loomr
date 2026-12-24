const DRIVE = /^[a-z]:[\\/]/i, SHARE = /^[\\/]{2}[^\\/]/;
export const isWinPath = (p) => DRIVE.test(String(p ?? "")) || SHARE.test(String(p ?? ""));
export const isFullPath = (p) => String(p ?? "").startsWith("/") || isWinPath(p);
export const pathKey = (p) => {
  const s = String(p ?? "");
  if (!isWinPath(s)) return s.length > 1 ? s.replace(/\/+$/, "") || "/" : s;
  return (SHARE.test(s) ? "/" : "") + s.replace(/[\\/]+/g, "/").replace(/(?!^)\/$/, "").toLowerCase();
};
export const samePath = (a, b) => Boolean(a) && Boolean(b) && pathKey(a) === pathKey(b);
export function relativeIn(path, dir) {
  const p = String(path ?? ""), d = String(dir ?? "");
  if (!p || !d || isWinPath(p) !== isWinPath(d)) return null;
  const win = isWinPath(p), tidy = (s) => (win ? s.replace(/[\\/]+/g, "/") : s).replace(/\/+$/, ""), base = tidy(d), whole = tidy(p);
  if (!base || !(win ? whole.toLowerCase().startsWith(base.toLowerCase() + "/") : p.startsWith(base + "/"))) return null;
  const rel = (win ? whole : p).slice(base.length + 1), parts = rel.split("/");
  return !rel || parts.some((s) => s === "" || s === "." || s === ".." || (win && (s.includes(":") || /[. ]$/.test(s)))) ? null : rel;
}
