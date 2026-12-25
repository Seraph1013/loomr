import * as kit from "gpui-kit";
import * as base from "gpui-base";
import { shared, setShared, theme, window, agents } from "herdr";
import { shareDesk } from "./core/gate.js";
import * as design from "./core/design.js";
import { resolve, dress } from "./core/custom.js";
import { setLang, pickLang } from "./core/i18n.js";
import { LOCALE } from "./core/place.js";
import { skin as paint, wear } from "./kit/tokens.js";

export const winHost = () => window()?.platform === "windows";
export const passOn = (desk) => shareDesk(desk, shared, setShared, Date.now());
export const agentStates = () => (agents() ?? []).map((a) => a.address + a.status).join();
const { LIGHT, DARK } = design;
const PLAIN = resolve(null);
let memo = { rev: null, cfg: PLAIN };
export function custom() {
  setLang(pickLang(shared("flockbook.config")?.file?.language, shared("loomr.locale") ?? LOCALE));
  const s = shared("loomr.custom"), rev = s?.rev ?? null;
  if (memo.rev !== rev) memo = { rev, cfg: s?.good ? resolve(s.good) : PLAIN };
  return memo.cfg;
}
const dressed = (el) => dress(el, memo.cfg.style);
export const div = () => dressed(kit.div());
export const h_flex = () => dressed(base.h_flex());
export const v_flex = () => dressed(base.v_flex());
wear(div, PLAIN.mono, design);

const bright = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(String(hex).slice(i, i + 2), 16)); return 0.299 * r + 0.587 * g + 0.114 * b >= 128; };
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), mix = (a, b, f) => a.map((x, i) => x + (b[i] - x) * f);
const light = (c) => c.reduce((s, x, i) => { const v = x / 255; return s + (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]; }, 0.05);
const ratio = (a, b) => { const x = light(a), y = light(b); return Math.max(x, y) / Math.min(x, y); };
export function legible(hot, bg, ink) {
  if (![hot, bg, ink].every((c) => /^#[0-9a-f]{6}$/i.test(c))) return hot;
  const from = rgb(hot), under = mix(rgb(bg), from, 0x24 / 255), hex = (c) => "#" + c.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
  for (let f = 0; f < 1; f += 0.05) { const c = mix(from, rgb(ink), f); if (ratio(c, under) >= 5.2) return f ? hex(c) : hot; }
  return ink;
}

export function skin() {
  const cfg = custom(), base = theme(), light = bright(base.background), set = light ? cfg.colors.light : cfg.colors.dark;
  const p = light ? cfg.palette.light : cfg.palette.dark ?? (light ? LIGHT : DARK);
  const ink = { ...base, ...p, chrome: set.panel ?? p.chrome, blocked: set.blocked ?? p.foreground, done: set.done ?? p.foreground,
    accent_foreground: bright(p.accent) ? DARK.on_accent : LIGHT.on_accent, solid: p.foreground, solid_foreground: p.background };
  wear(div, cfg.mono, design);
  return paint(ink, { unverified: p.unverified, live: set.working ?? (light ? LIGHT.done : null), alert: set.blocked ?? (light ? LIGHT.blocked : null) });
}
