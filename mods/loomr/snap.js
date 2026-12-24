import * as host from "herdr";

let kept = null;
const once = (name) => () => {
  if (!kept) return host[name]?.() ?? [];
  if (!kept.has(name)) kept.set(name, host[name]?.() ?? []);
  return kept.get(name);
};
export const agents = once("agents"), terminals = once("terminals"), panes = once("panes"), spaces = once("spaces"), focused = () => (kept ? (kept.has("focused") ? kept.get("focused") : (kept.set("focused", host.focused()), kept.get("focused"))) : host.focused());
export function shared(key) {
  if (!kept) return host.shared(key);
  const k = "=" + key;
  if (!kept.has(k)) kept.set(k, host.shared(key));
  return kept.get(k);
}
export function setShared(key, value) { kept?.delete("=" + key); return host.setShared(key, value); }
export function oneLook(fn) {
  if (kept) return fn();
  kept = new Map();
  try { return fn(); } finally { kept = null; }
}
