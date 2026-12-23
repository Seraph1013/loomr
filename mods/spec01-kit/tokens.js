import { div as rawDiv } from "gpui-kit";
import { layout, props } from "herdr";
import { SKINS, inkOf } from "./skins.js";

export const INK = { ...SKINS.spec01 };
let div = rawDiv;
export let MONO = "JetBrains Mono";
export const wear = (make, mono) => { div = make; MONO = mono; };
export const skin = (ink, own = {}) => Object.assign(INK, { live: null, alert: null }, inkOf(layout(), props()?.skin, ink), Object.fromEntries(Object.entries(own).filter(([, v]) => v)));
export const txt = (t, sz = 11.5, c = INK.dim) => div().flex_none().text_size(sz).text_color(c).child(t);
export const flexCenter = () => div().flex_none().flex().items_center().justify_center();
export const softFill = () => (INK.surfaceSubtle === INK.chrome ? INK.surface : INK.surfaceSubtle);
export const alpha = (color, aa) => (/^#[0-9a-f]{6}$/i.test(color) ? color + aa : color);
export const shape = (el, r) => (INK.pill ? el.rounded_full() : el.rounded(INK.radius ?? r));
const lift = (el) => el["shadow_" + INK.lift]();

export const hwLed = (status, on = true, size = 7) => {
  const color = on ? (INK[status] ?? status) : INK.ledOff;
  const dot = div().size(size).flex_none().rounded_full().bg(color);
  return INK.pill && color.length === 7 ? div().size(size + 4).flex_none().flex().items_center().justify_center().rounded_full().bg(color + "2e").child(dot) : dot;
};
export const hwSilk = (text, color = INK.dim) => div().flex_none().text_size(10).font_family(MONO).text_color(color).child(text);
export const hwKey = (content, { lit = false } = {}) =>
  lift(shape(div().flex_none().h(INK.clean ? 26 : 24).px(10).flex().items_center().gap(6), 5).bg(lit ? INK.keyLit : INK.keyFace).border(1).border_color(INK.edge))
    .text_size(INK.clean ? 11.5 : 11).when(!INK.clean, (el) => el.font_family(MONO)).when(INK.clean && lit, (el) => el.font_medium())
    .text_color(lit ? INK.foreground : INK.muted).hover((s) => s.text_color(INK.foreground).when(INK.clean, (h) => h.bg(INK.hover))).child(content);
export const hwNav = (label, on, led = INK.accent) =>
  div().flex_none().h(24).flex().items_center().gap(INK.clean ? 6 : 7).text_size(12).text_color(on ? INK.foreground : INK.muted).when(on, (el) => el.font_medium())
    .when(INK.card, (el) => shape(el.h(INK.clean ? 28 : 26).px(INK.clean ? 11 : 12), 6).border(1).border_color("#00000000")
      .when(on, (lit) => lift(lit.bg(INK.keyLit).border_color(INK.edge))).when(!on, (dim) => dim.hover((s) => s.bg(INK.hover))))
    .hover((s) => s.text_color(INK.foreground)).when(!INK.clean || on, (el) => el.child(hwLed(on ? led : "ledOff", true, 5))).child(label);
export const hwSegments = () => shape(div().flex().flex_none().items_center().gap(2).p(2), 6).bg(INK.well).when(INK.pill, (el) => el.border(1).border_color(INK.hair));
export const hwSegment = (label, on, led = INK.accent, { badge = false } = {}) =>
  shape(div().flex_none().h(INK.clean ? 24 : 22).px(10).flex().items_center().gap(6), 4).text_size(12)
    .when(on, (el) => lift(el.bg(INK.keyLit).border(1).border_color(INK.edge)).text_color(INK.foreground).font_medium())
    .when(!on, (el) => el.text_color(INK.muted).hover((s) => s.text_color(INK.foreground)))
    .child(hwLed(on || badge ? led : "ledOff", true, 5)).child(label);
export const hwReadout = (content) => shape(div().flex_none().px(8).py(3), 4).bg(INK.well).text_size(10.5).font_family(MONO).text_color(INK.muted).child(content);
export const hwGroove = (input) => shape(input.w_full(), 5).bg(INK.groove).border(1).border_color(INK.grooveEdge).text_color(INK.foreground).text_size(12);
export const hwRule = () => div().w_full().h(1).flex_none().bg(INK.hair);
