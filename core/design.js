export const CLEAR = "#00000000";
export const LIGHT = Object.freeze({
  background: "#ffffff", canvas: "#ffffff", chrome: "#fafafa", raised: "#f5f5f5", hover: "#f0f0f0", selected: "#ebebeb", border: "#e6e6e6", float: "#ffffff",
  foreground: "#1a1a1a", muted: "#525252", dim: "#6b6b6b", accent: "#1a1a1a", on_accent: "#ffffff", working: "#525252",
  done: "#137a51", blocked: "#cc2e44", on_blocked: "#ffffff", unverified: "#a06000", scrim: "#00000052",
});
export const DARK = Object.freeze({
  background: "#202020", canvas: "#202020", chrome: "#1a1a1a", raised: "#282828", hover: "#2e2e2e", selected: "#383838", border: "#363636", float: "#2a2a2a",
  foreground: "#ececec", muted: "#b8b8b8", dim: "#9a9a9a", accent: "#ececec", on_accent: "#1a1a1a", working: "#b8b8b8",
  done: "#3fb37f", blocked: "#ec5e70", on_blocked: "#1a1a1a", unverified: "#d99a3a", scrim: "#0000008f",
});
export const SHADOW = Object.freeze({ light: Object.freeze({ ring: "#0000000f", drop: "#0000001a", y: 8, blur: 24 }), dark: Object.freeze({ ring: "#ffffff14", drop: "#00000066", y: 8, blur: 24 }) });

export const GRID = 4;
export const SPACE = Object.freeze({ s1: 4, s2: 8, s3: 12, s4: 16, s6: 24, s8: 32 });
export const RADIUS = Object.freeze({ s: 4, m: 8, l: 12, xl: 16 });
export const CONTROL = Object.freeze({ s: 24, m: 32 });
export const ICON_SIZE = 16, BAR = 48;
export const NUDGE = Object.freeze({ hair: 1, edge: 2, dot: 6 });
export const MARKED = Object.freeze({ found: "#8080804d", current: "#808080a6", behind: "#000000" });

const step = (size, line) => Object.freeze({ size, line: `${line}px` });
export const TYPE = Object.freeze({ meta: step(12, 16), ui: step(13, 20), title: step(14, 20), chat: step(16, 28), page: step(20, 28), code: step(13, 20) });
export const FONT = Object.freeze({ ui: "Geist", cjk: "Microsoft YaHei UI", mono: "JetBrains Mono" });

export const MOTION = Object.freeze({
  enter: Object.freeze({ duration: 180, easing: "ease-out" }), leave: Object.freeze({ duration: 120, easing: "ease-in" }), fold: Object.freeze({ duration: 200, easing: "ease-in-out" }),
  spring: Object.freeze({ response: 320, damping: 0.82 }), rise: 4, spin: 900,
});

export const onGrid = (n, k) => (k === 1 || !Number.isFinite(n) || Math.abs(n) < GRID ? n : Math.sign(n) * Math.max(GRID, Math.round((Math.abs(n) * k) / GRID) * GRID));
export const innerRadius = (outer, inset, k = 1) => {
  const r = outer * k;
  if (k === 0) return 0;
  return inset >= r ? RADIUS.m : Math.max(RADIUS.s, r - inset);
};

const still = (_e, cx) => cx?.stop_propagation?.();
export const press = (el, t, fn, { tab = true, ring = t.foreground, lined = false, solid = false } = {}) => {
  el.cursor_pointer().on_mouse_down("left", still).on_click((e, cx) => { still(e, cx); fn(cx, e); });
  return tab ? el.tab_index(0).on_key_down((e, cx) => { if (e?.key === "enter" || e?.key === "space") still(e, cx); }).focus((s) => (lined ? s.border(2).m(-1) : solid ? s.border(4).m(-2) : s).border_color(ring)) : el;
};

const FILL = {
  pri: (t) => [t.accent, t.on_accent], dan: (t) => [t.blocked, t.on_blocked], sec: (t) => [t.selected, t.foreground], ghost: (t) => [CLEAR, t.muted],
};
export function button(el, t, { kind = "sec", small = false, icon = false, off = false, fn = null, tab = true, round = small ? RADIUS.s : RADIUS.m } = {}) {
  const solid = kind === "pri" || kind === "dan", h = small ? CONTROL.s : CONTROL.m, [fill, ink] = off ? [t.raised, t.dim] : FILL[kind](t);
  el.flex_none().flex().items_center().justify_center().whitespace_nowrap().gap(small ? SPACE.s1 : SPACE.s2).rounded(round).border(2).border_color(CLEAR)
    .bg(fill).text_color(ink).text_size(small ? TYPE.meta.size : TYPE.ui.size).font_medium();
  if (icon) el.size(h); else el.h(h).px((small ? SPACE.s2 : SPACE.s3) - 2);
  if (off || !fn) return el;
  return press(el.hover((s) => (solid ? s.opacity(0.88) : s.bg(t.hover).text_color(t.foreground))).active((s) => (solid ? s.opacity(0.76) : s.bg(t.selected).text_color(t.foreground))), t, fn, { tab, solid, ring: solid ? t.dim : t.foreground });
}

export const segments = (el, t) => el.flex_none().h(CONTROL.m).p(SPACE.s1).gap(SPACE.s1).items_center().rounded(RADIUS.m).bg(t.raised);
export function segment(el, t, on, { off = false, fn = null, round = innerRadius(RADIUS.m, SPACE.s1) } = {}) {
  el.flex_none().h(CONTROL.s).px(SPACE.s3 - 1).flex().items_center().rounded(round).border(1).border_color(on ? t.border : CLEAR).bg(on ? t.float : CLEAR)
    .text_size(TYPE.ui.size).text_color(off ? t.dim : on ? t.foreground : t.muted);
  if (on) el.font_semibold();
  return off || !fn ? el : press(on ? el : el.hover((s) => s.text_color(t.foreground)), t, fn, { lined: true });
}
export const field = (el, t, { round = RADIUS.m, bad = false } = {}) => el.h(CONTROL.m).px(SPACE.s3 - 1).gap(SPACE.s2).items_center().rounded(round).bg(t.background).border(1).border_color(bad ? t.blocked : t.border)
  .text_size(TYPE.ui.size).text_color(t.dim);
export const typing = (input, t) => input.flex_1().h_full().bg(CLEAR).border_0().text_size(TYPE.ui.size).text_color(t.foreground);

export function row(el, t, { on = false, ink = t.muted, plain = false } = {}) {
  el.h(CONTROL.m).px(SPACE.s2).gap(SPACE.s2).items_center().rounded(RADIUS.m).text_size(TYPE.ui.size).text_color(on ? t.foreground : ink);
  if (on) el.bg(t.selected).font_semibold();
  return plain ? el : el.hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground));
}
export function tab(el, t, on, fn) {
  el.flex_none().h(CONTROL.m).px(SPACE.s3 - 2).gap(SPACE.s2).items_center().rounded(RADIUS.m).border(2).border_color(CLEAR).text_size(TYPE.ui.size).text_color(on ? t.foreground : t.muted);
  return press(on ? el.bg(t.selected).font_semibold() : el.hover((s) => s.bg(t.hover).text_color(t.foreground)), t, fn);
}

export const MENU = Object.freeze({ width: 220, pad: SPACE.s1, row: CONTROL.m, rule: 2 * SPACE.s1 + 1, round: RADIUS.l });
export const menuItem = (el, t, { round = innerRadius(MENU.round, MENU.pad), fn } = {}) => press(el.h(MENU.row).px(SPACE.s3 - 2).gap(SPACE.s2).items_center().rounded(round).border(2).border_color(CLEAR)
  .text_size(TYPE.ui.size).text_color(t.foreground).hover((s) => s.bg(t.selected)), t, fn);
export const menuRule = (el, t) => el.h(1).mx(SPACE.s3).my(SPACE.s1).bg(t.border);

export const CARD = Object.freeze({ round: RADIUS.xl, inset: SPACE.s2 });
export const card = (el, t) => el.w_full().p(CARD.inset).gap(SPACE.s3).text_size(TYPE.ui.size).line_height(TYPE.ui.line).text_color(t.foreground);
export const cardHead = (el) => el.w_full().px(SPACE.s2).pt(SPACE.s2).gap(SPACE.s1);
export const title = (el, t) => el.whitespace_normal().text_size(TYPE.title.size).line_height(TYPE.title.line).font_semibold().text_color(t.foreground);
export const words = (el, t) => el.whitespace_normal().text_size(TYPE.ui.size).line_height(TYPE.ui.line).text_color(t.muted);
export const small = (el, t, ink = t.dim) => el.text_size(TYPE.meta.size).line_height(TYPE.meta.line).text_color(ink);
export const option = (el, t, on, { round = innerRadius(CARD.round, CARD.inset), fn } = {}) => press(el.w_full().px(SPACE.s3 - 1).py(SPACE.s2 - 1).gap(SPACE.s2).items_start().rounded(round).bg(on ? t.selected : t.raised)
  .border(1).border_color(on ? t.foreground : CLEAR).hover((s) => s.bg(on ? t.selected : t.hover)), t, fn, { lined: true });
export const radio = (el, t, on, round = true) => { el.size(ICON_SIZE).mt(2).flex_none().border(on ? 5 : 1.5).border_color(on ? t.foreground : t.dim); return round ? el.rounded_full() : el.rounded(RADIUS.s); };

export const DIALOG = Object.freeze({ round: RADIUS.xl, pad: SPACE.s6 });
export const toast = (el, t) => el.rounded(RADIUS.l).bg(t.float).border(1).border_color(t.border).shadow_md().pl(SPACE.s4).pr(SPACE.s2).py(SPACE.s2).gap(SPACE.s3).items_center().text_size(TYPE.ui.size).line_height(TYPE.ui.line).text_color(t.foreground);
export const badge = (el, t) => el.flex_none().h(ICON_SIZE).min_w(ICON_SIZE).px(SPACE.s1).flex().items_center().justify_center().rounded_full().bg(t.blocked).text_color(t.on_blocked).text_size(TYPE.meta.size).line_height(TYPE.meta.line).font_semibold();
export const tag = (el, t, ink = t.muted, line = ink) => el.flex_none().h(ICON_SIZE + 2).px(SPACE.s1).flex().items_center().rounded(RADIUS.s).border(1).border_color(line).text_size(TYPE.meta.size).line_height(TYPE.meta.line).font_medium().text_color(ink);
export const notice = (el, t) => words(el.w_full().px(SPACE.s4 - 1).py(SPACE.s3 - 1).gap(SPACE.s3).items_start().rounded(RADIUS.l).bg(t.raised).border(1).border_color(CLEAR), t).text_color(t.foreground);
export const dot = (el, ink) => el.size(SPACE.s2).flex_none().rounded_full().bg(ink);
export const onColor = (hex) => (/^#[0-9a-f]{6}/i.test(hex) && [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).reduce((s, v, i) => s + v * [0.299, 0.587, 0.114][i], 0) >= 128 ? DARK.on_accent : LIGHT.on_accent);

export const canvasOf = ({ div, path, win, zoom }) => ({ sizes: new Map(), div, path, paint: win?.paint_path ? (shape, ink) => win.paint_path(shape, ink) : null, zoom });
const BEND = 0.6591, MOST_RINGS = 80, rings = new Map();
function ringPath(make, w, h, r, d) {
  const key = `${w}|${h}|${r}|${d}`;
  if (rings.has(key)) return rings.get(key);
  const x = w - d, y = h - d, q = r - d, c = q * (1 - BEND);
  const path = make.fill().move_to(d + q, d).line_to(x - q, d).cubic_bezier_to(x, d + q, x - c, d, x, d + c).line_to(x, y - q).cubic_bezier_to(x - q, y, x, y - c, x - c, y)
    .line_to(d + q, y).cubic_bezier_to(d, y - q, d + c, y, d, y - c).line_to(d, d + q).cubic_bezier_to(d + q, d, d, d + c, d + c, d).close().build();
  if (rings.size >= MOST_RINGS) rings.clear();
  rings.set(key, path);
  return path;
}
export function plate(el, host, id, { round = CARD.round, k = 1, fill, line = null }) {
  const size = host.sizes.get(id), r = round * k, drawn = host.paint && size && r > 0 && size.w > 2 * r && size.h > 2 * r;
  el.relative().rounded(round);
  if (!host.paint || r <= 0) return line ? el.bg(fill).border(1).border_color(line) : el.bg(fill);
  const back = host.div().absolute().top(0).left(0).size_full().on_size_change((s, cx) => {
    const z = host.zoom(), w = s.width / z, h = s.height / z, was = host.sizes.get(id);
    if (was?.w === w && was?.h === h) return;
    host.sizes.set(id, { w, h }); cx?.notify?.();
  });
  if (line) el.border(1).border_color(CLEAR);
  if (!drawn) return el.child(back.rounded(round).bg(fill));
  const layer = (d, ink) => host.paint(ringPath(host.path, size.w, size.h, r, d), ink).absolute().top(0).left(0).size_full();
  return el.child(line ? back.child(layer(0, line)).child(layer(1, fill)) : back.child(layer(0, fill)));
}
