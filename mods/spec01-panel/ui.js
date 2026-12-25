import * as kit from "gpui-kit";
import { PathBuilder } from "gpui-kit";
import * as base from "gpui-base";
import { shared, setShared, theme, window, agents, settings } from "herdr";
import { shareDesk } from "./core/gate.js";
import * as design from "./core/design.js";
import { resolve, dress } from "./core/custom.js";
import { setLang, pickLang } from "./core/i18n.js";
import { LOCALE } from "./core/place.js";
import { INK, skin as paint, wear, softFill } from "./kit/tokens.js";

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
wear(PLAIN.mono);

const bright = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(String(hex).slice(i, i + 2), 16)); return 0.299 * r + 0.587 * g + 0.114 * b >= 128; };
export function skin() {
  const cfg = custom(), base = theme(), light = bright(base.background), set = light ? cfg.colors.light : cfg.colors.dark;
  const p = light ? cfg.palette.light : cfg.palette.dark ?? (light ? LIGHT : DARK);
  const ink = { ...base, ...p, chrome: set.panel ?? p.chrome,
    accent_foreground: bright(p.accent) ? DARK.on_accent : LIGHT.on_accent, solid: p.foreground, solid_foreground: p.background };
  wear(cfg.mono);
  return paint(ink, { unverified: p.unverified, live: p.done, alert: p.blocked });
}

export const look = () => ({ background: INK.surface, chrome: INK.chrome, raised: softFill(), hover: INK.hover, selected: INK.well, border: INK.hair, float: INK.surface, foreground: INK.foreground, muted: INK.muted, dim: INK.dim,
  accent: INK.accent, on_accent: INK.accentForeground, blocked: INK.alert ?? INK.blocked, on_blocked: design.onColor(INK.alert ?? INK.blocked), done: INK.live ?? INK.working, unverified: INK.unverified });
export const inner = (outer, inset) => { const k = custom().style.radius, r = design.innerRadius(outer, inset, k); return k === 1 ? r : `${r}px`; };
export const host = design.canvasOf({ div: kit.div, path: PathBuilder, win: globalThis.window, zoom: () => Number(settings?.()?.zoom) || 1 });
