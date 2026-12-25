import { CONTROL, ICON_SIZE, MARKED, RADIUS, SPACE, TYPE } from "./core/design.js";
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, shared, setShared, openOverlay, closeOverlay, appHome } from "herdr";
import { theme } from "./paper.js";
import { icon, appZoom } from "./state.js";
import { drawable, fitSize, imageSource } from "./pictures.js";
import * as sidecar from "./sidecar.js";
import { tr } from "./core/i18n.js";
import { held } from "./core/hold.js";

export const KEY_VIEWER = "flockbook.viewer";
export const VIEW_SIDE = 2048;
export const SIDE = 64, TOP = 56, BOTTOM = 56;
const BTN = CONTROL.m;
export const layoutSize = (sz, zoom = 1) => ({ w: Math.round((sz?.width ?? 0) / zoom), h: Math.round((sz?.height ?? 0) / zoom) });

export const step = (i, n, d) => Math.max(0, Math.min(n - 1, i + d));
export const counterText = (i, n) => (n > 1 ? `${i + 1} / ${n}` : null);
export function keyAction(key) {
  const k = String(key ?? "").toLowerCase();
  return k === "left" || k === "arrowleft" ? "prev" : k === "right" || k === "arrowright" ? "next" : k === "escape" || k === "esc" ? "close" : null;
}

export function viewFit(pic, w, h) {
  const own = fitSize(pic, VIEW_SIDE, VIEW_SIDE);
  const room = { w: w - 2 * SIDE, h: h - TOP - BOTTOM };
  const s = own && fitSize({ width: own.w, height: own.h }, room.w, room.h);
  if (!s) return null;
  return { x: Math.round((w - s.w) / 2), y: Math.round(TOP + (room.h - s.h) / 2), w: s.w, h: s.h };
}

export class ViewerState {
  constructor(pics, i, ask, home = () => appHome()) {
    this.pics = drawable(pics);
    this.i = step(Number(i) || 0, this.pics.length, 0);
    this.ask = ask; this.home = home;
    this.files = new Map();
  }
  get n() { return this.pics.length; }
  get pic() { return this.pics[this.i] ?? null; }
  go(d) { const j = step(this.i, this.n, d); if (j === this.i) return false; this.i = j; return true; }
  atStart() { return this.i <= 0; }
  atEnd() { return this.i >= this.n - 1; }
  shown() {
    const f = this.files.get(this.i);
    return f?.state === "ok" ? { src: f.src } : f?.state === "fail" ? { failed: true, why: f.why } : {};
  }
  wanted() {
    for (const j of [this.i, this.i + 1, this.i - 1]) if (j >= 0 && j < this.n && !this.files.has(j)) return j;
    return null;
  }
  async load(done) {
    if (held(this.busy, Date.now())) return;
    let mine = 0;
    try {
      for (let j = this.wanted(); j != null; j = this.wanted()) { if (mine && this.busy !== mine) return; mine = this.busy = Date.now(); await this.one(j, done); }
    } finally { if (this.busy === mine) this.busy = 0; }
  }
  async one(j, done) {
    const f = { state: "busy", src: null, why: null };
    this.files.set(j, f);
    let line = null;
    try { line = await this.ask(this.pics[j]); } catch { line = null; }
    const src = line?.ok === true ? imageSource(line.path, this.home?.()) : null;
    Object.assign(f, src ? { state: "ok", src } : { state: "fail", why: line?.why ?? null });
    done?.();
  }
}

export function openViewer(log, pics, i) {
  if (!log || !drawable(pics).length) return null;
  const old = shared(KEY_VIEWER);
  const id = openOverlay({ mod: "loomr", props: { view: "viewer", log, pics: drawable(pics), i }, kind: "window", frame: "none",
    at: { x: 0, y: 0 }, width: 1, height: 1 });
  setShared(KEY_VIEWER, id);
  if (old && old !== id) closeOverlay(old);
  return id;
}

export class ViewerView {
  constructor(cx) {
    const p = props() ?? {};
    this.log = p.log ?? null;
    this.overlay = p.overlay ?? null;
    this.size = { w: 0, h: 0 };
    this.v = new ViewerState(p.pics, p.i, (pic) => sidecar.picture(this.log, pic, "view"));
    this.h = cx?.focus_handle?.() ?? null;
    this.load(cx);
    cx?.timer?.after?.(16, () => this.h?.focus?.());
  }

  load(cx) { cx?.spawn?.((cx) => this.v.load(() => cx?.notify?.())); }

  move(d, cx) { if (this.v.go(d)) { this.load(cx); cx?.notify?.(); } }

  closeSelf() {
    const id = this.overlay ?? shared(KEY_VIEWER);
    if (shared(KEY_VIEWER) === id) setShared(KEY_VIEWER, null);
    if (id) closeOverlay(id);
  }

  close(_cx) { if (this.overlay && shared(KEY_VIEWER) === this.overlay) setShared(KEY_VIEWER, null); }

  key(e, cx) {
    const a = keyAction(e?.key);
    if (!a) return false;
    if (a === "close") this.closeSelf(); else this.move(a === "next" ? 1 : -1, cx);
    return true;
  }

  render(cx) {
    const t = theme();
    const { w, h } = this.size;
    const keep = (_e, cx) => cx?.stop_propagation?.();
    const pic = this.v.pic, fit = pic && w > 0 ? viewFit(pic, w, h) : null, s = this.v.shown();
    const pill = (id, child) => div().id(id).h(CONTROL.m).px(SPACE.s3).flex().items_center().rounded(RADIUS.m).bg(t.chrome).border(1).border_color(t.border)
      .text_size(TYPE.ui.size).text_color(t.foreground).child(child);
    const btn = (id, name, tip, off, action) => div().id(id).size(BTN).flex().items_center().justify_center().rounded(RADIUS.m)
      .bg(t.chrome).border(1).border_color(t.border).text_color(off ? t.dim : t.foreground).tooltip(tip)
      .when(off, (el) => el.opacity(0.4))
      .when(!off, (el) => el.hover((x) => x.bg(t.hover)).on_click((_e, cx) => { cx?.stop_propagation?.(); action(cx); }))
      .on_mouse_down("left", keep).child(svg(icon(name)).size(ICON_SIZE));
    const kids = [div().absolute().inset_0().bg(MARKED.behind).opacity(0.82)];
    if (fit) {
      const box = div().id("viewer-pic").absolute().left(fit.x).top(fit.y).w(fit.w).h(fit.h).rounded(RADIUS.s).overflow_hidden()
        .on_mouse_down("left", keep).on_click((_e, cx) => cx?.stop_propagation?.());
      kids.push(s.src ? box.child(image(s.src).w(fit.w).h(fit.h))
        : box.bg(t.chrome).border(1).border_color(t.border).flex().items_center().justify_center().text_size(TYPE.ui.size).text_color(t.muted)
          .child(s.failed ? div().px(SPACE.s3).text_center().child(s.why ? tr("Picture not available. {0}", s.why) : tr("Picture not available")) : tr("Loading…")));
    }
    if (this.v.n > 1 && w > 0) {
      const mid = Math.round(h / 2 - BTN / 2);
      kids.push(div().absolute().left(Math.round((SIDE - BTN) / 2)).top(mid).child(btn("viewer-prev", "chevron-left", tr("Previous (←)"), this.v.atStart(), (cx) => this.move(-1, cx))));
      kids.push(div().absolute().left(w - SIDE + Math.round((SIDE - BTN) / 2)).top(mid).child(btn("viewer-next", "chevron-right", tr("Next (→)"), this.v.atEnd(), (cx) => this.move(1, cx))));
      kids.push(h_flex().absolute().left(0).w(w).top(h - BOTTOM + 14).justify_center()
        .child(pill("viewer-count", counterText(this.v.i, this.v.n))));
    }
    if (w > 0) kids.push(div().absolute().left(w - SIDE + Math.round((SIDE - BTN) / 2)).top(Math.round((TOP - BTN) / 2))
      .child(btn("viewer-close", "close", tr("Close (Esc)"), false, () => this.closeSelf())));
    const root = div().id("viewer").size_full().relative()
      .on_size_change((sz, cx) => { const n = layoutSize(sz, appZoom()); if (n.w !== this.size.w || n.h !== this.size.h) { this.size = n; cx?.notify?.(); } })
      .on_mouse_down("left", (_e, cx) => { cx?.stop_propagation?.(); this.h?.focus?.(); })
      .on_click((_e, cx) => { cx?.stop_propagation?.(); this.closeSelf(); })
      .on_key_down((e, cx) => { if (this.key(e, cx)) cx?.stop_propagation?.(); })
      .children(kids);
    if (this.h) root.track_focus(this.h);
    return root;
  }
}
