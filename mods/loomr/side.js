import { CONTROL, ICON_SIZE, MOTION, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { div, v_flex, h_flex } from "./ui.js";
import { run, closeOverlay, props } from "herdr";
import { oneLook, spaces, shared, setShared } from "./snap.js";
import { theme } from "./paper.js";
import { custom } from "./custom.js";
import { KEY_SIDE_W } from "./resources.js";
import { openMenu, spaceItems } from "./menu.js";
import { shownScreen, sideHint, icon, showSpace, toggleSidebar, peekClosed, PEEK_W, PEEK_GAP, layoutPx } from "./state.js";
import { round, press, spec, extras, iconPath, errorNote } from "./buttons.js";
import { statusMark, alertMark, lightsRoom, startTop } from "./top.js";
import { dragger, dropPlace } from "./drag.js";
import { cancelTabDrag, dropTab, sideTabs, sideRows, sideTools, SIDE_HEAD_H, orchMode, toggleOrchMode, orchSpaces, isSpaceOpen, setSpaceOpen, blockedKeys, spaceStatus, foldButton } from "./loomr.js";
import { buriedNeeds, SIDE_PL, SIDE_ICON } from "./core/herd.js";
import { LeadNames } from "./leadname.js";
import { tr, nameOf, langNow } from "./core/i18n.js";

const drag = dragger("y");
const own = (name, english) => (langNow() === "zh" ? name : english);

export const SWITCH_OFF = "#8080804d";
function leadSwitch(t, on, buried, flip, stop) {
  return h_flex().id("side-orch-mode").h(20).px(SPACE.s1).mr(SPACE.s1).flex_none().gap(6).items_center().rounded(6)
    .text_size(TYPE.meta.size).text_color(t.muted).hover((s) => s.text_color(t.foreground))
    .tooltip(on ? tr("Show all workspaces") : tr("Only Leads and their workers"))
    .on_mouse_down("left", stop).on_click(flip)
    .child(div().id("side-orch-mode-track").relative().w(20).h(12).flex_none().rounded(6).bg(on ? t.accent : SWITCH_OFF)
      .child(div().id("side-orch-mode-knob").absolute().top(2).left(on ? 10 : 2).size(8).rounded_full().bg(t.chrome).spring("left", MOTION.spring)))
    .child(spec("只看 Lead").label ?? tr("Lead"))
    .when(Boolean(buried), (el) => el.child(buried));
}

export class SideView {
  constructor(cx) {
    this.peek = props()?.peek === true ? props().overlay ?? null : null;
    this.floating = props()?.peek === true;
    this.slid = !this.floating;
    if (!this.floating) { this.top = {}; startTop(cx, this.top, "side"); this.top.cut = (cx) => { if (this.drawing) { this.drawing = false; cx?.notify?.(); } }; }
    this.names = new LeadNames(cx);
    if (!this.slid) cx?.timer?.after?.(16, (cx2) => { this.slid = true; cx2?.notify?.(); });
  }

  leave() {
    if (!this.floating) return;
    const id = props()?.overlay ?? this.peek;
    if (id) { closeOverlay(id); peekClosed(id); }
  }

  close(_cx) { const id = props()?.overlay ?? this.peek; if (this.floating && id) peekClosed(id); }

  render(cx) {
    this.drawing = true;
    try { const el = oneLook(() => this.draw(cx)); this.drawing = false; return el; }
    catch (e) { this.drawing = false; console.log(`[loomr] sidebar: ${e?.stack ?? e}`); return this.plain(cx); }
  }

  plain(cx) {
    const t = theme(), stop = (_e, cx) => cx.stop_propagation();
    if (!this.retrying) { this.retrying = true; cx?.timer?.after?.(1500, (cx) => { this.retrying = false; cx.notify(); }); }
    return v_flex().id("side-plain").size_full().px(SPACE.s3).py(SPACE.s4).gap(SPACE.s1).bg(t.chrome).text_size(TYPE.ui.size).text_color(t.foreground)
      .child(div().pb(SPACE.s2).text_size(TYPE.meta.size).text_color(t.muted).child(tr("The full list could not be drawn. Trying again.")))
      .children(spaces().map((s) => div().id(`plain-${s.id}`).h(30).px(10).flex().items_center().rounded(RADIUS.m).when(s.active, (el) => el.bg(t.selected)).hover((x) => x.bg(t.hover))
        .on_mouse_down("left", stop).on_click(() => showSpace(s.id)).child(div().truncate().child(s.name))));
  }

  draw(cx) {
    const t = theme();
    this.names.hear(cx);
    const stop = (_e, cx) => cx.stop_propagation();
    const row = (id, iconName, label, action, extra = null, on = false) => h_flex().id(id).h(30).px(SPACE.s3).gap(9).items_center().rounded(15)
      .text_size(TYPE.ui.size).text_color(t.foreground).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_mouse_down("left", (e, cx) => { this.pressed = e?.position ? { x: e.position.x, y: e.position.y } : null; stop(e, cx); }).on_click(action)
      .child(h_flex().w(22).flex_none().justify_center().child(svg(iconPath(iconName)).size(15).text_color(t.muted)))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(extra), (el) => el.child(extra));

    const rows2 = (place, ids) => extras(place).map((n) => row(ids[n]?.[0] ?? `side-${n}`, spec(n).icon, spec(n).label ?? ids[n]?.[1] ?? nameOf(n), (_e, cx) => { const at = this.floating ? this.pressed : null; cx.spawn(() => press(n, at)); this.leave(); }));
    const note = shownScreen() === "tab" ? errorNote(t, "side-custom-bad") : null;
    const squads = orchMode() ? orchSpaces() : null;
    const list = squads ? spaces().filter((s) => squads.has(s.id)) : spaces();
    const rows = new Map(spaces().map((s) => [s.id, sideRows(s)])), needs = new Map([...rows].map(([id, r]) => [id, blockedKeys(r)]));
    const buried = squads ? alertMark("lead-mode", buriedNeeds(needs, squads.keys()), t, tr("Blocked in a hidden workspace")) : null;
    const flip = (_e, cx) => { drag.cancel(cx); toggleOrchMode(); cx?.notify?.(); };
    const dragging = drag.shown;
    const lineOn = dragging && dropPlace(list, dragging) >= 0 ? dragging.target : null;
    const space = (s) => {
      const status = spaceStatus((squads ?? rows).get(s.id));
      const line = lineOn?.id === s.id ? lineOn : null, open = isSpaceOpen(s), alert = alertMark(`space-${s.id}`, needs.get(s.id).size, t);
      const fold = foldButton(t, `space-${s.id}-fold`, open, open ? tr("Fold workspace") : tr("Unfold workspace"), () => setSpaceOpen(s, !open));
      return h_flex().id(`space-${s.id}`).relative().h(34).pl(SIDE_PL).pr(SPACE.s3).gap(SPACE.s2).items_center().rounded(17)
        .bg(s.active ? t.selected : t.chrome).when(!dragging, (el) => el.hover((x) => x.bg(s.active ? t.selected : t.hover)))
        .when(dragging?.id === s.id, (el) => el.opacity(0.45))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); drag.press(s.id, e); })
        .on_mouse_move((e, cx) => { if (drag.over(s.id, e)) cx.notify?.(); })
        .on_click(() => { if (drag.shown) return; if (!open) setSpaceOpen(s, true); showSpace(s.id); })
        .on_mouse_down("right", (e, cx) => {
          cx.stop_propagation();
          const was = drag.shown;
          drag.cancel(cx);
          if (was) return;
          openMenu(spaceItems(s), this.floating && e?.position ? { x: e.position.x, y: e.position.y } : "pointer");
        })
        .when(Boolean(line), (el) => el.child(div().id("space-drop-line").absolute().left(4).right(4).h(2).rounded(1).bg(t.accent)
          .when(line.after, (l) => l.bottom(-1.5)).when(!line.after, (l) => l.top(-1.5))))
        .child(fold)
        .child(h_flex().id(`space-status-${s.id}`).w(SIDE_ICON).flex_none().justify_center().when(Boolean(status), (el) => el.child(statusMark(status, t))))
        .child(div().id(`space-name-${s.id}`).flex_1().min_w(0).truncate().text_size(13.5)
          .font_weight(s.active ? 600 : 500).text_color(s.active ? t.foreground : t.muted).child(s.name))
        .when(Boolean(alert), (el) => el.child(alert));
    };

    const inset = this.floating ? PEEK_GAP + 1 : 0;
    const indent = lightsRoom() - 8 - inset;
    const header = h_flex().h(SIDE_HEAD_H - inset * 2).flex_none().pl(Math.max(0, indent)).when(indent < 0, (el) => el.ml(indent)).items_center()
      .child(div().id("side-toggle").tooltip(spec("收起侧栏").label ?? tr("Hide sidebar ({0})", sideHint())).size(28).flex_none().flex().items_center().justify_center().rounded(14)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(() => toggleSidebar()).child(svg(iconPath(spec("收起侧栏").icon)).size(ICON_SIZE)))
      .child(div().flex_1()).child(sideTools(t));
    const root = v_flex().id("side-root").size_full().px(SPACE.s2).pb(SPACE.s2).gap(2).bg(t.chrome)
      .on_hover((h) => { if (!h) this.leave(); });
    if (!this.floating) root.on_size_change((size) => { const w = layoutPx(size?.width); if (w > 0 && shared(KEY_SIDE_W) !== w) setShared(KEY_SIDE_W, w); });
    if (this.floating) root.on_mouse_down("left", stop).rounded(14).border(1).border_color(t.border).shadow_lg()
      .relative().left(this.slid ? 0 : -PEEK_W).when(this.slid, (el) => el.spring("left", MOTION.spring));
    return root
      .child(header)
      .children(rows2("侧栏上方", { "新建 Lead": ["side-new-lead", tr("New Lead")], "新标签": ["side-new", tr("New tab")] }))
      .child(h_flex().mt(14).mb(2).px(SPACE.s3).items_center()
        .child(div().flex_1().text_size(11.5).font_semibold().text_color(t.muted).child(tr("Workspaces")))
        .children(custom().buttons["工作区标题"].map((n) => (n === "只看 Lead" ? leadSwitch(t, Boolean(squads), buried, flip, stop)
          : n === "新工作区" ? round(t, n, { id: "space-new", size: 20, child: svg(icon("plus")).size(12) }) : round(t, n, { size: 20 })))))
      .child(v_flex().id("spaces").flex_1().min_h(0).gap(1).overflow_y_scrollbar()
        .when(Boolean(dragging), (el) => el.cursor_grabbing())
        .on_hover((inside, cx) => { if (!inside) { drag.cancel(cx); cancelTabDrag(cx); } })
        .on_mouse_down_out((_e, cx) => { drag.cancel(cx); cancelTabDrag(cx); })
        .on_mouse_up("left", (_e, cx) => {
          dropTab(cx);
          const d = drag.release(cx);
          const to = d ? dropPlace(list, d) : -1;
          if (to >= 0) run("space.move", { id: d.id, index: list[to].index });
        })
        .children(list.flatMap((s) => (isSpaceOpen(s) ? [space(s), sideTabs(t, this.floating, s, (squads ?? rows).get(s.id), this.names)] : [space(s)])))
        .when(Boolean(squads) && !list.length, (el) => el.child(v_flex().id("side-no-orch").px(SPACE.s3).pt(6).gap(SPACE.s1).items_start()
          .child(div().text_size(12.5).text_color(t.muted).child(tr("No live Lead")))
          .child(div().id("side-show-all").h(CONTROL.s).px(10).ml(-10).flex().items_center().rounded(RADIUS.l).text_size(12.5).text_color(t.foreground)
            .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(flip).child(tr("Show all workspaces"))))))
      .when(Boolean(note), (el) => el.child(note))
      .children(rows2("侧栏下方", { "Loomr 设置": ["side-loomr", own("Loomr 设置", "Loomr")], "Herdr 设置": ["side-settings", own("Herdr 设置", "Settings")] }));
  }
}
