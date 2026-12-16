import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, spaces, run, props, openOverlay, closeOverlay, setShared, shared } from "herdr";
import { INK, skin, hwLed, hwReadout, hwRule } from "./kit/tokens.js";
import { uiFont, monoFont } from "./kit/fonts.js";
import { spaceRows, liveTree, treeRows, oscCounts, oscReadout, focusCommand, orderRoots, trackStatus, spaceMenu, processMenu, STATE_LABEL } from "./rail.js";

const keep = (k, fb) => { const v = shared(k); if (v !== undefined && v !== null) return v; try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} setShared(k, v); };
const toggleIn = (k, id) => { const s = new Set(keep(k, [])); s.has(id) ? s.delete(id) : s.add(id); save(k, [...s]); };
const hold = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
const label = (t) => div().text_size(10).font_family(uiFont()).text_color(INK.clean ? "#787e8a" : INK.dim).when(INK.clean, (el) => el.font_medium()).child(t);
const center = (sz) => div().size(sz).flex_none().flex().items_center().justify_center();
const slot = () => h_flex().w(18).h(16).flex_none().items_center().justify_center();

const MARK = {
  blocked: () => slot().rounded(4).bg(INK.blocked).shadow_xs().text_color("#ffffff").text_size(10.5).font_bold().font_family(monoFont()).child("!"),
  working: () => slot().child(center(13).rounded_full().bg(INK.working + (INK.clean ? "24" : "38")).child(div().size(INK.clean ? 7 : 8).rounded_full().bg(INK.working))),
  done: () => slot().child(center(14).rounded_full().bg(INK.doneBg).when(INK.clean, (el) => el.border(1).border_color(INK.edge)).text_color(INK.doneFg).text_size(9).font_bold().font_family(monoFont()).child("✓")),
  idle: () => slot().child(div().size(INK.clean ? 7 : 8).rounded_full().border(1).border_color(INK.idle)),
};

export default class Spec01Rail extends View {
  init() { this.changed = {}; }
  openMenu(menu, items) { openOverlay({ mod: "spec01-rail", kind: "popup", width: 200, height: items.length * 28 + items.filter((i) => i.separated).length * 9 + 12, props: { menu, items } }); }
  act(item) { closeOverlay(props().overlay); "fold" in item ? toggleIn("rail.folded", item.fold) : run(...item.run); }

  spaceDot(st) {
    if (!INK.clean) return hwLed(st);
    if (st === "working" || st === "blocked") return center(12).rounded_full().bg(INK[st] + "22").child(div().size(6).rounded_full().bg(INK[st]));
    return center(12).child(st === "done" ? div().size(6).rounded_full().bg("#9aa0ab") : div().size(6).rounded_full().border(1).border_color(INK.idle));
  }

  spaces() {
    const rows = spaceRows(spaces()), clean = INK.clean;
    return v_flex().flex_none().gap(6)
      .child(h_flex().px(8).items_center().child(label("工作区")).child(div().flex_1()).child(center(16).id("rail-new-space").ml(6).rounded(4).text_color(INK.dim).cursor_pointer().hover((s) => s.text_color(INK.foreground)).tooltip("新建工作区").on_click(() => run("space.new", {})).child("+")).child(label(String(rows.length))))
      .child(v_flex().gap(2).children(rows.map((row) => hold(h_flex().id("space-" + row.id)).h(clean ? 30 : 28).px(8).gap(8).rounded(clean ? 6 : 5).flex_none().items_center().cursor_pointer()
        .when(clean, (el) => el.border(1).border_color("#00000000"))
        .when(row.active, (el) => clean ? el.bg(INK.keyLit).border_color(INK.edge).shadow_2xs().font_medium() : el.bg(INK.well).font_medium())
        .when(!row.active, (el) => el.hover((s) => s.bg(INK.hover)))
        .on_click(() => run("space.select", { id: row.id })).on_mouse_down("right", () => this.openMenu("space", spaceMenu(row.id)))
        .child(this.spaceDot(row.status))
        .child(div().flex_1().min_w(0).truncate().text_size(clean ? 12.5 : 13).text_color(row.active ? INK.foreground : INK.muted).child(row.name))
        .when(Boolean(row.where), (el) => el.child(div().flex_none().text_size(10).font_family(monoFont()).text_color(INK.muted).child("@" + row.where)))
        .child(div().flex_none().text_size(10).font_family(monoFont()).when(clean && row.active, (el) => el.px(5).py(1).rounded(4).bg(INK.well).text_color(INK.foreground)).when(!clean || !row.active, (el) => el.text_color(row.active ? INK.foreground : INK.dim)).child(String(row.tabs))))));
  }

  processes() {
    const clean = INK.clean, roots = liveTree({ agents: agents(), terminals: terminals() });
    this.changed = trackStatus(this.changed, roots, Date.now());
    const folded = new Set(keep("rail.folded", [])), idleOpen = keep("rail.idleOpen", false) === true;
    const sort = keep("rail.sort", "priority") === "space" ? "space" : "priority";
    const groups = orderRoots(roots, { sort, changed: this.changed }), counts = oscCounts(roots);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const osc = !clean ? h_flex().px(4).child(hwReadout(div().id("osc-readout").child(oscReadout(counts)))) : h_flex().id("osc-readout").w_full().h(26).px(2).items_center().rounded(6).bg(INK.surface).border(1).border_color(INK.hair).shadow_2xs().children([
      ["blocked", div().text_size(10.5).font_family(monoFont()).font_bold().text_color(counts.blocked ? INK.blocked : INK.dim).child("!")],
      ["working", div().size(6).rounded_full().bg(counts.working ? INK.working : INK.ledOff)],
      ["done", div().text_size(10.5).font_family(monoFont()).font_bold().text_color(counts.done ? INK.muted : INK.dim).child("✓")],
      ["idle", div().size(6).rounded_full().border(1).border_color(INK.idle)],
    ].map(([k, m], i) => h_flex().flex_1().h_full().items_center().justify_center().gap(5).when(i > 0, (el) => el.border_l(1).border_color(INK.hair)).child(m).child(div().text_size(10.5).font_family(monoFont()).text_color(k === "blocked" && counts.blocked > 0 ? INK.blocked : counts[k] > 0 ? INK.foreground : INK.dim).when(counts[k] > 0, (el) => el.font_medium()).child(String(counts[k])))));
    const rows = groups.flatMap((g) => {
      const open = g.state === "idle" ? idleOpen : !folded.has(g.id);
      const head = hold(h_flex().id(`group-${g.id}`)).h(20).px(8).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(INK.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); g.state === "idle" ? save("rail.idleOpen", !keep("rail.idleOpen", false)) : toggleIn("rail.folded", g.id); cx.notify(); })
        .child(div().text_size(10.5).font_family(uiFont()).text_color(g.state === "blocked" ? INK.blocked : INK.dim).when(g.state === "blocked", (el) => el.font_medium()).child(g.label.toUpperCase()))
        .child(div().flex_1()).child(label(String(g.roots.length))).child(div().w(10).text_size(10).text_color(INK.dim).child(open ? "▾" : "▸"));
      return [head, ...(open ? treeRows(g.roots, folded).map(({ node, lines, open: o }) => {
        const shown = o ? node.status : node.rollup ?? node.status;
        return hold(h_flex().id(`hc-${node.address}`)).h(clean ? 27 : 26).px(6).rounded(clean ? 6 : 5).flex_none().items_center()
          .when(shown === "blocked", (el) => el.bg(INK.blocked + (clean ? "14" : "1f"))).hover((s) => s.bg(INK.hover)).cursor_pointer().tooltip(`${node.address} · ${STATE_LABEL[node.status] ?? node.status}`)
          .on_click(() => run(...focusCommand(node))).on_mouse_down("right", () => this.openMenu("process", processMenu(node, { root: !lines.length, pinned: Boolean(node.pinned), open: o })))
          .children(lines.map((l) => div().self_start().mt(clean ? -5 : -4).w(9).h(clean ? 18 : 16).mr(3).flex_none().when(Boolean(l), (el) => el.border_l(1).border_color(clean ? "#d8dce3" : INK.edge)).when(l === "└" || l === "├", (el) => el.border_b(1).rounded_bl(4))))
          .child(div().id(`fold-${node.address}`).w(12).flex_none().text_size(10).text_color(INK.dim).when(node.children.length > 0 && !node.forced, (el) => el.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); toggleIn("rail.folded", node.address); cx.notify(); })).child(node.children.length ? (o ? "▾" : "▸") : ""))
          .child(div().mr(6).child(MARK[shown]()))
          .child(div().flex_1().min_w(0).truncate().text_size(clean ? 12.5 : 13).text_color(shown === "blocked" ? INK.blocked : node.status === "idle" ? INK.muted : INK.foreground).when(shown === "blocked" || (clean && !lines.length && node.status === "working"), (el) => el.font_medium()).child(node.name))
          .child(div().flex_none().ml(6).text_size(10).font_family(monoFont()).text_color(INK.dim).child(node.address));
      }) : [])];
    });
    return v_flex().flex_1().min_h(0).gap(6)
      .child(h_flex().px(8).items_center().child(label("进程")).child(div().flex_1())
        .child(hold(h_flex().id("rail-sort")).h(18).px(6).rounded(4).items_center().cursor_pointer().hover((s) => s.bg(INK.hover)).tooltip(sort === "space" ? "排序：按工作区（点击切换为按优先级）" : "排序：按优先级（点击切换为按工作区）").on_click((_e, cx) => { save("rail.sort", sort === "space" ? "priority" : "space"); cx.notify(); }).child(label(sort === "space" ? "按工作区" : "按优先级")))
        .child(label(`${total} 个活跃`)))
      .child(osc).child(v_flex().id("hc-tree").flex_1().min_h(0).overflow_y_scrollbar().mt(2).children(total ? rows : [div().px(8).text_size(11).font_family(uiFont()).text_color(INK.dim).child("没有活跃的 Agent")]));
  }

  render() {
    skin();
    if (props()?.menu) return v_flex().id("rail-menu").size_full().p(5).gap(1).font_family(uiFont()).bg(INK.surface).border(1).border_color(INK.edge).rounded(8).text_size(12.5).text_color(INK.foreground).children((props().items ?? []).flatMap((item, i) => {
      const row = h_flex().id(`rail-menu-${i}`).h(28).px(8).rounded(6).flex_none().items_center().cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(() => this.act(item)).child(div().flex_1().min_w(0).truncate().child(item.label));
      return item.separated ? [div().mx(6).my(4).h(1).bg(INK.hair), row] : [row];
    }));
    return v_flex().size_full().gap(INK.clean ? 12 : 14).px(10).pb(12).bg(INK.chrome).font_family(uiFont()).text_color(INK.foreground).child(div().h(INK.clean ? 36 : 34).flex_none()).child(this.spaces()).child(hwRule()).child(this.processes());
  }
}
