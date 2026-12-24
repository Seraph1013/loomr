import * as host from "herdr";

const DRAW_MS = 100;
let cache = null, since = 0;
const fresh = () => (cache && Date.now() - since < DRAW_MS ? cache : null);
const once = (name) => () => {
  const kept = fresh();
  if (!kept) return host[name]?.() ?? [];
  if (!kept.has(name)) kept.set(name, host[name]?.() ?? []);
  return kept.get(name);
};
export const agents = once("agents"), terminals = once("terminals"), panes = once("panes"), spaces = once("spaces");
export function focused() {
  const kept = fresh();
  if (!kept) return host.focused();
  if (!kept.has("focused")) kept.set("focused", host.focused());
  return kept.get("focused");
}
export function shared(key) {
  const kept = fresh();
  if (!kept) return host.shared(key);
  const k = "=" + key;
  if (!kept.has(k)) kept.set(k, host.shared(key));
  return kept.get(k);
}
export function setShared(key, value) { cache?.delete("=" + key); return host.setShared(key, value); }
export function oneLook(fn) {
  cache = new Map(); since = Date.now();
  try { return fn(); } finally { cache = null; }
}
