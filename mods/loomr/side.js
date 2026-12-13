// The "side" view: sidebar header (collapse, terminal, Resources), New tab, Workspaces with the vertical Tabs of every open one (in Lead mode, the live Leads' squads), and Settings.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, run, closeOverlay, props, shared, setShared } from "herdr";
import { theme } from "./paper.js";
import { KEY_SIDE_W } from "./resources.js";
import { openMenu, spaceItems } from "./menu.js";
import { showSettings, icon, showSpace, toggleSidebar, peekClosed, PEEK_W, PEEK_GAP, SPRING } from "./state.js";
import { statusMark, alertMark, lightsRoom, startTop } from "./top.js";
import { dragger, dropPlace } from "./drag.js";
import { sideTabs, sideRows, sideTools, SIDE_HEAD_H, openNewTab, orchMode, toggleOrchMode, orchSpaces, isSpaceOpen, setSpaceOpen, blockedKeys } from "./loomr.js";
import { buriedNeeds } from "./pure.js";
import { LeadNames } from "./leadname.js";

const drag = dragger("y");

// Status marks for a space's tabs: all of them up to 5, else the first 3 and "+N".
export function tabMarks(tabs) {
  const live = tabs.filter((t) => t.status);
  if (live.length <= 5) return { shown: live, more: 0 };
  return { shown: live.slice(0, 3), more: live.length - 3 };
}

export class SideView {
  constructor(cx) {
    this.peek = props()?.peek === true ? props().overlay ?? null : null;
    this.floating = props()?.peek === true;
    this.slid = !this.floating;
    if (!this.floating) { this.top = {}; startTop(cx, this.top, "side"); }
    this.names = new LeadNames(cx);
    if (!this.slid) cx?.timer?.after?.(16, (cx2) => { this.slid = true; cx2?.notify?.(); });
  }

  leave() {
    if (!this.floating) return;
    const id = props()?.overlay ?? this.peek;
    if (id) { closeOverlay(id); peekClosed(id); }
  }

  close(_cx) { const id = props()?.overlay ?? this.peek; if (this.floating && id) peekClosed(id); }

  render(_cx) {
    const t = theme();
    const stop = (_e, cx) => cx.stop_propagation();
    const row = (id, iconName, label, action, extra = null, on = false) => h_flex().id(id).h(30).px(12).gap(9).items_center().rounded(15)
      .text_size(13).text_color(t.foreground).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_mouse_down("left", stop).on_click(action)
      .child(h_flex().w(22).flex_none().justify_center().child(svg(icon(iconName)).size(15).text_color(t.muted)))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(extra), (el) => el.child(extra));

    // Lead mode: only the workspaces with a live Lead, and in them its squads; else every workspace. Each folds on its own.
    const squads = orchMode() ? orchSpaces() : null;
    const list = squads ? spaces().filter((s) => squads.has(s.id)) : spaces();
    // What waits for the human, by workspace, whatever is folded or filtered; and how much of it Lead mode leaves off screen.
    const rows = new Map(spaces().map((s) => [s.id, sideRows(s)])), needs = new Map([...rows].map(([id, r]) => [id, blockedKeys(r)]));
    const buried = squads ? alertMark("lead-mode", buriedNeeds(needs, squads.keys()), t, "Blocked in a hidden workspace") : null;
    const flip = (_e, cx) => { drag.cancel(cx); toggleOrchMode(); cx?.notify?.(); };
    const dragging = drag.shown;
    const lineOn = dragging && dropPlace(list, dragging) >= 0 ? dragging.target : null;
    const space = (s) => {
      const { shown, more } = tabMarks(squads ? squads.get(s.id).filter((r) => r.lead).map((r) => r.tab) : s.tabs ?? []);
      const line = lineOn?.id === s.id ? lineOn : null, open = isSpaceOpen(s), alert = alertMark(`space-${s.id}`, needs.get(s.id).size, t);
      const fold = div().id(`space-${s.id}-fold`).size(18).flex_none().flex().items_center().justify_center().rounded(9).text_color(t.dim)
        .tooltip(open ? "Fold workspace" : "Unfold workspace").hover((x) => x.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx?.stop_propagation?.(); setSpaceOpen(s, !open); cx?.notify?.(); })
        .child(svg(icon(open ? "chevron-down" : "chevron-right")).size(12));
      return h_flex().id(`space-${s.id}`).relative().h(34).pl(8).pr(12).gap(5).items_center().rounded(17)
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
        .child(div().id(`space-name-${s.id}`).flex_1().min_w(0).truncate().text_size(13.5)
          .font_weight(s.active ? 600 : 500).text_color(s.active ? t.foreground : t.muted).child(s.name))
        .child(h_flex().gap(4).items_center().flex_none()
          .children(shown.map((tab) => statusMark(tab.status, t) ?? div().size(6).rounded(3).bg(t.dim)))
          .when(more > 0, (el) => el.child(div().text_size(11).text_color(t.muted).child(`+${more}`)))
          .when(Boolean(alert), (el) => el.child(alert)));
    };

    const inset = this.floating ? PEEK_GAP + 1 : 0;
    const indent = lightsRoom() - 8 - inset;
    const header = h_flex().h(SIDE_HEAD_H - inset * 2).flex_none().pl(Math.max(0, indent)).when(indent < 0, (el) => el.ml(indent)).items_center()
      .child(div().id("side-toggle").size(28).flex_none().flex().items_center().justify_center().rounded(14)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(() => toggleSidebar()).child(svg(icon("sidebar")).size(16)))
      .child(div().flex_1()).child(sideTools(t));
    const root = v_flex().id("side-root").size_full().px(8).pb(8).gap(2).bg(t.chrome)
      .on_hover((h) => { if (!h) this.leave(); });
    if (!this.floating) root.on_size_change((size) => { const w = Math.round(size?.width ?? 0); if (w > 0 && shared(KEY_SIDE_W) !== w) setShared(KEY_SIDE_W, w); });
    if (this.floating) root.on_mouse_down("left", stop).rounded(14).border(1).border_color(t.border).shadow_lg()
      .relative().left(this.slid ? 0 : -PEEK_W).when(this.slid, (el) => el.spring("left", SPRING));
    return root
      .child(header)
      .child(row("side-new", "plus", "New tab", openNewTab))
      .child(h_flex().mt(14).mb(2).px(12).items_center()
        .child(div().flex_1().text_size(11.5).font_semibold().text_color(t.muted).child("Workspaces"))
        .child(div().id("side-orch-mode").h(20).px(7).mr(4).flex_none().flex().gap(5).items_center().rounded(10).text_size(10.5).font_weight(600)
          .bg(squads ? t.selected : t.chrome).text_color(squads ? t.foreground : t.dim)
          .tooltip(squads ? "Show all workspaces" : "Only Leads and their workers")
          .hover((s) => s.bg(squads ? t.selected : t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click(flip).child("Lead").when(Boolean(buried), (el) => el.child(buried)))
        .child(div().id("space-new").size(20).rounded(10).flex().items_center().justify_center().text_color(t.muted)
          .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(() => run("space.new"))
          .child(svg(icon("plus")).size(12))))
      .child(v_flex().id("spaces").flex_1().min_h(0).gap(1).overflow_y_scrollbar()
        .when(Boolean(dragging), (el) => el.cursor_grabbing())
        .on_hover((inside, cx) => { if (!inside) drag.cancel(cx); })
        .on_mouse_down_out((_e, cx) => drag.cancel(cx))
        .on_mouse_up("left", (_e, cx) => {
          const d = drag.release(cx);
          const to = d ? dropPlace(list, d) : -1;
          if (to >= 0) run("space.move", { id: d.id, index: list[to].index });
        })
        .children(list.flatMap((s) => (isSpaceOpen(s) ? [space(s), sideTabs(t, this.floating, s, (squads ?? rows).get(s.id), this.names)] : [space(s)])))
        .when(Boolean(squads) && !list.length, (el) => el.child(v_flex().id("side-no-orch").px(12).pt(6).gap(4).items_start()
          .child(div().text_size(12.5).text_color(t.muted).child("No live Lead"))
          .child(div().id("side-show-all").h(24).px(10).ml(-10).flex().items_center().rounded(12).text_size(12.5).text_color(t.foreground)
            .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(flip).child("Show all workspaces")))))
      .child(row("side-loomr", "loomr", "Loomr", () => showSettings()))
      .child(row("side-settings", "gear", "Settings", () => run("app.settings")));
  }
}
