import * as kit from "gpui-kit";
import * as base from "gpui-base";
import { shared, setShared, theme, window, agents } from "herdr";
import { shareDesk } from "./core/gate.js";
import { resolve, dress, LIGHT, DARK } from "./core/custom.js";
import { setLang, pickLang } from "./core/i18n.js";
import { skin as paint, wear } from "./kit/tokens.js";

export const winHost = () => window()?.platform === "windows";
export const passOn = (desk) => shareDesk(desk, shared, setShared, Date.now());
export const agentStates = () => (agents() ?? []).map((a) => a.address + a.status).join();
const PLAIN = resolve(null);
let memo = { rev: null, cfg: PLAIN };
export function custom() {
  setLang(pickLang(shared("flockbook.config")?.file?.language, shared("loomr.locale")));
  const s = shared("loomr.custom"), rev = s?.rev ?? null;
  if (memo.rev !== rev) memo = { rev, cfg: s?.good ? resolve(s.good) : PLAIN };
  return memo.cfg;
}
const dressed = (el) => dress(el, memo.cfg.style);
export const div = () => dressed(kit.div());
export const h_flex = () => dressed(base.h_flex());
export const v_flex = () => dressed(base.v_flex());

const bright = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(String(hex).slice(i, i + 2), 16)); return 0.299 * r + 0.587 * g + 0.114 * b >= 128; };
export function skin() {
  const cfg = custom(), base = theme(), light = bright(base.background), set = light ? cfg.colors.light : cfg.colors.dark;
  const p = light ? cfg.palette.light : cfg.palette.dark ?? (light ? LIGHT : DARK);
  const ink = { ...base, ...p, chrome: set.panel ?? p.chrome, blocked: set.blocked ?? p.foreground, done: set.done ?? p.foreground,
    accent_foreground: bright(p.accent) ? "#111111" : "#ffffff", solid: p.foreground, solid_foreground: p.background };
  wear(div, cfg.mono);
  return paint(ink, { unverified: set.unverified ?? (light ? "#9a5200" : null), live: set.working ?? (light ? "#0f7a50" : null), alert: set.blocked ?? (light ? "#c2352f" : null) });
}
