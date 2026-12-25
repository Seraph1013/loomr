import { window, checking } from "herdr";
import { shared, setShared, terminals } from "./snap.js";
import { bare } from "./core/herd.js";
import { LOOMR } from "./core/place.js";
import { KEY_GUARDED, KEY_GATES, shareDesk } from "./core/gate.js";

export { KEY_GUARDED };
export const onWindows = () => window()?.platform === "windows";

export const keepDesk = (desk) => shareDesk(desk, shared, setShared, Date.now());
export const isMarked = (address) => Boolean(shared(KEY_GUARDED)?.ids?.includes(bare(address)));
export function gateAt(address) {
  const id = bare(address), g = id ? shared(KEY_GATES)?.[id] : null;
  if (!g) return null;
  const t = (terminals?.() ?? []).find((x) => bare(x.address) === id);
  return checking() || !t || (t.state ?? "live") === "live" ? g : null;
}

export const KEY_STARTS = "loomr.lead.starts";
export const starts = () => { const l = shared(KEY_STARTS); return Array.isArray(l) ? l : []; };
const NAMED_MS = 20_000;
export const startAt = (address) => { const id = bare(address); return id ? starts().find((s) => s.address === id) ?? starts().find((s) => !s.address && !s.failed && Date.now() - s.at < NAMED_MS && !s.known?.includes(id)) ?? null : null; };
export const loomrBin = (home) => LOOMR ?? `${home}/.local/bin/loomr${onWindows() ? ".exe" : ""}`;
export const loomrName = (home) => (onWindows() ? loomrBin(home) : "loomr");
