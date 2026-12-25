import * as D from "./core/design.js";
import { CONTROL, ICON_SIZE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { InputState, Input } from "gpui-base";
import { shared, fonts } from "herdr";
import { div, h_flex, v_flex } from "./ui.js";
import { PLACES, ACCENTS } from "./core/custom.js";
import { custom, customErrors, inner, usingNow, errorLine, KEY_CUSTOM, setItem, useExample } from "./custom.js";
import { textScale } from "./config.js";
import { openMenu } from "./menu.js";
import { spec } from "./buttons.js";
import { icon } from "./state.js";
import { tr, nameOf } from "./core/i18n.js";

const SPARE = { "侧栏上方": ["新标签"], "侧栏下方": ["Herdr 设置"] };
const FONTS = ["Geist", "Microsoft YaHei UI", "Segoe UI", "DengXian", "PingFang SC", "Helvetica Neue"];
const EXAMPLES = [["upstream", "上游原样"], ["compact", "紧凑"], ["green-panel", "灰绿右栏"]];
const PLACED = ["侧栏顶部", "侧栏上方", "工作区标题", "侧栏下方", "输入框", "右栏页签", "右栏卡片", "消息悬停", "消息菜单"];
const rawAt = (path) => path.reduce((v, k) => v?.[k], shared(KEY_CUSTOM)?.good ?? {});

export class CustomPart {
  constructor(_cx) {
    this.sure = null; this.note = null;
    this.hex = InputState.new({ placeholder: ACCENTS[1][1] });
    this.hex.on("submit", (_e, cx) => this.typed(cx));
  }

  set(path, value, cx) {
    cx.spawn(async (cx) => {
      const ok = await setItem(path, value);
      this.note = ok ? null : customErrors().length ? tr("The file still has errors. Fix them before using the buttons here.") : tr("Nothing was written to the file. Try again.");
      cx.notify();
    });
  }
  typed(cx) {
    const v = this.hex.value().trim();
    if (!/^#[0-9a-f]{6}$/i.test(v)) { this.note = tr("\"{0}\" is not a color. Write # and 6 digits or letters a-f, like {1}.", v, ACCENTS[1][1]); cx.notify(); return; }
    this.set(["外观", "强调色"], v, cx);
  }
  twice(key, run, cx) {
    if (this.sure !== key) { this.sure = key; cx.notify(); return; }
    this.sure = null;
    cx.spawn(async (cx) => { this.note = (await run()) ? tr("Changed. Your old file is saved as custom.backup-date.json.") : tr("Not changed; the file is as it was."); cx.notify(); });
  }

  errors(t) {
    const errors = customErrors();
    return errors.length ? [v_flex().id("cus-errors").w_full().mt(SPACE.s2).px(SPACE.s4).py(SPACE.s3).gap(SPACE.s1).rounded(RADIUS.l).bg(t.raised)
      .child(D.words(div().font_semibold(), t).text_color(t.foreground).child(tr("The custom file has {0} errors; using {1}.", errors.length, usingNow())))
      .children(errors.slice(0, 8).map((e, i) => D.words(div().id(`cus-error-${i}`).w_full(), t).text_color(t.foreground).child(`${i + 1}. ${errorLine(e)}`)))] : [];
  }
  off() { return customErrors().length > 0; }
  button(t, id, label, fn, opts = {}) { return D.button(div().id(id), t, { off: this.off(), fn, ...opts }).child(label); }
  segments(t, key, list, now, fn) { return D.segments(h_flex(), t).children(list.map(([value, label]) => D.segment(div().id(`cus-${key}-${value}`).role("button"), t, now === value, { off: this.off(), round: inner(RADIUS.m, SPACE.s1), fn: (cx) => fn(value, cx) }).child(label))); }
  stepper(t, key, path, now, by, min, max) {
    const to = (v) => (cx) => this.set(path, Math.max(min, Math.min(max, v)), cx), side = (id, label, fn) => D.segment(div().id(`cus-${key}-${id}`).role("button"), t, false, { off: this.off(), round: inner(RADIUS.m, SPACE.s1), fn }).child(label);
    return h_flex().gap(SPACE.s1).items_center().when(rawAt(path) !== undefined, (el) => el.child(this.button(t, `cus-${key}-default`, nameOf("默认"), (cx) => this.set(path, undefined, cx), { kind: "ghost" })))
      .child(D.segments(h_flex(), t).child(side("less", "\u2212", to(now - by))).child(D.segment(div().id(`cus-${key}-now`).min_w(56).justify_center(), t, true).child(String(now))).child(side("more", "+", to(now + by))));
  }

  look(t) {
    const cfg = custom(), accent = rawAt(["外观", "强调色"]) ?? null, have = (() => { try { return fonts() ?? []; } catch { return []; } })(), sizes = ["外观", "间距"], corner = ["外观", "圆角"];
    const swatch = ([name, hex]) => D.button(div().id(`cus-accent-${name}`).role("button").accessibility_label(nameOf(name)).tooltip(nameOf(name)), t, { kind: "ghost", icon: true, off: this.off(), fn: (cx) => this.set(["外观", "强调色"], hex ?? undefined, cx) })
      .when(accent === hex, (el) => el.border_color(t.foreground)).child(div().size(ICON_SIZE).rounded_full().bg(hex ?? t.foreground));
    const named = FONTS.filter((f) => f === "Geist" || have.includes(f)), font = cfg.uiFont ?? "Geist";
    const pickFont = () => openMenu(named.map((f) => ({ label: f === "Geist" ? tr("Geist (default)") : f, act: "set-custom", args: { path: ["外观", "界面字体"], value: f === "Geist" ? null : f } })), this.fontAt ?? "pointer");
    const under = (e) => { const b = e?.bounds; if (b && e.position) this.fontAt = { x: b.x, y: b.y + b.height + SPACE.s1 }; };
    const chat = rawAt(["外观", "对话字号"]) ?? Math.round(16 * textScale());
    return [
      settingLine(t, "cus-accent", tr("Accent color"), tr("The send button, the current row and selection marks"), v_flex().items_end().gap(SPACE.s1).child(h_flex().gap(SPACE.s1).children(ACCENTS.map(swatch)))
        .child(h_flex().gap(SPACE.s1).child(D.field(h_flex().id("cus-accent-typed").w(112).flex_none(), t).child(D.typing(Input.new(this.hex), t))).child(this.button(t, "cus-accent-use", tr("Use this"), (cx) => this.typed(cx))))),
      settingLine(t, "cus-font", tr("Interface font"), tr("Only fonts on this computer; write any other in the file"), D.press(D.field(h_flex().id("cus-font-open").role("button").w(200).on_mouse_move(under), t), t, pickFont, { lined: true }).child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(font)).child(svg(icon("chevron-down")).size(ICON_SIZE))),
      settingLine(t, "cus-size", tr("Interface size"), tr("Sidebar, panel and menus"), this.stepper(t, "size", ["外观", "界面字号"], cfg.style.font * TYPE.ui.size, 1, 10, 20)),
      settingLine(t, "cus-chat", tr("Chat text size"), tr("Messages, code and tables"), this.stepper(t, "chat", ["外观", "对话字号"], chat, 1, 12, 24)),
      settingLine(t, "cus-gap", tr("Spacing"), tr("Every step is a multiple of 4"), this.segments(t, "gap", ["紧凑", "标准", "宽松"].map((x) => [x, nameOf(x)]), rawAt(sizes) ?? "标准", (v, cx) => this.set(sizes, v === "标准" ? undefined : v, cx))),
      settingLine(t, "cus-round", tr("Corners"), tr("Changes the outermost shape; the inner ones follow"), this.segments(t, "round", ["直角", "小", "标准", "大"].map((x) => [x, nameOf(x)]), rawAt(corner) ?? "标准", (v, cx) => this.set(corner, v === "标准" ? undefined : v, cx))),
      settingLine(t, "cus-examples", tr("Ready-made looks"), tr("Replaces the whole file; yours is backed up first"), h_flex().gap(SPACE.s1).children(EXAMPLES.map(([id, name]) => this.button(t, `cus-ex-${id}`, this.sure === id ? tr("Click again to switch to {0}", nameOf(name)) : nameOf(name), (cx) => this.twice(id, () => useExample(id), cx), { kind: this.sure === id ? "dan" : "sec", off: false })))),
    ];
  }

  layout(t) {
    const cfg = custom(), where = !cfg.panel.shown ? "隐藏" : cfg.below ? "下边" : cfg.order.indexOf("右栏") > cfg.order.indexOf("对话") ? "右" : "左", set = (path, plain) => (v, cx) => this.set(path, v === plain ? undefined : v, cx);
    const screen = rawAt(["布局", "对话和终端"]) ?? "切换", tab = rawAt(["布局", "右栏", "默认页签"]) ?? "收件箱";
    const move = (to, cx) => cx.spawn(async (cx) => {
      if (to === "隐藏") await setItem(["布局", "右栏", "显示"], false);
      else {
        await setItem(["布局", "右栏", "显示"], undefined);
        await setItem(["布局", "右栏", "位置"], to === "下边" ? "下边" : undefined);
        if (to !== "下边") await setItem(["布局", "顺序"], to === "左" ? ["侧栏", "右栏", "对话"] : undefined);
      }
      cx.notify();
    });
    return [
      settingLine(t, "cus-side", tr("Sidebar width"), tr("You can also drag its edge"), this.stepper(t, "side", ["布局", "侧栏", "宽"], cfg.side.width ?? 250, 20, 180, 480)),
      settingLine(t, "cus-panel", tr("Panel width"), tr("In a narrow window the panel folds away; open it with Panel above the chat"), this.stepper(t, "panel", ["布局", "右栏", "宽"], cfg.panel.width ?? 380, 20, 260, 800)),
      settingLine(t, "cus-where", tr("Panel place"), tr("When hidden, the Panel button shows how many things wait for you"), this.segments(t, "where", ["右", "左", "下边", "隐藏"].map((x) => [x, nameOf(x)]), where, move)),
      settingLine(t, "cus-tab", tr("The panel opens on"), tr("The tab it shows first"), this.segments(t, "tab", ["收件箱", "线程", "大纲"].map((x) => [x, nameOf(x)]), tab, set(["布局", "右栏", "默认页签"], "收件箱"))),
      settingLine(t, "cus-screen", tr("Chat and terminals"), tr("One at a time, side by side, or one above the other"), this.segments(t, "screen", ["切换", "左右", "上下"].map((x) => [x, nameOf(x)]), screen, set(["布局", "对话和终端"], "切换"))),
      settingLine(t, "cus-line", tr("Lines between areas"), tr("0 is none; the areas are told apart by their ground"), this.stepper(t, "line", ["外观", "分隔线"], cfg.rule ?? 0, 1, 0, 6)),
    ];
  }

  buttons(t) {
    const cfg = custom(), chip = (place, n, shown, all) => {
      const on = shown.includes(n), must = PLACES[place].must?.includes(n), label = spec(n).label ?? nameOf(n), id = `cus-b-${place}-${n}`;
      return D.button(div().id(id).when(must, (el) => el.tooltip(tr("Always shown"))), t, { small: true, kind: on ? "sec" : "ghost", off: must || this.off(), fn: (cx) => this.set(["按钮", place], on ? shown.filter((x) => x !== n) : all.filter((x) => x === n || shown.includes(x)), cx) })
        .when(!on, (el) => el.border(1).border_color(t.border)).child(svg(icon(must ? "lock" : on ? "check" : "plus")).size(ICON_SIZE)).child(label);
    };
    return [
      D.small(h_flex().id("cus-locked").pt(SPACE.s1).pb(SPACE.s2).gap(SPACE.s2).items_center(), t).child(svg(icon("lock")).size(ICON_SIZE)).child(div().flex_1().min_w(0).whitespace_normal().child(tr("Always shown. Order, names, icons and your own buttons are set in the file."))),
      ...PLACED.map((place) => {
        const shown = cfg.buttons[place], all = [...new Set([...PLACES[place].list, ...(SPARE[place] ?? []), ...shown])];
        return h_flex().id(`cus-at-${place}`).w_full().min_h(CONTROL.m + SPACE.s2).py(SPACE.s1).gap(SPACE.s4).items_center().border_b(1).border_color(t.border)
          .child(D.words(div().w(88).flex_none(), t).child(nameOf(place))).child(h_flex().flex_1().min_w(0).gap(SPACE.s1).flex_wrap().children(all.map((n) => chip(place, n, shown, all))));
      }),
    ];
  }
}

const WORDS_W = 176;
export function settingLine(t, id, title, about, body) {
  return h_flex().id(id).w_full().min_h(CONTROL.m + SPACE.s8).py(SPACE.s3).gap(SPACE.s6).gap_y(SPACE.s2).flex_wrap().items_center().border_b(1).border_color(t.border)
    .child(v_flex().flex_1().min_w(WORDS_W).child(div().text_size(TYPE.ui.size).line_height(TYPE.ui.line).font_medium().text_color(t.foreground).child(title))
      .children(String(about ?? "").split("\n").filter(Boolean).map((l) => D.small(div().whitespace_normal(), t).child(l))))
    .child(div().flex_none().child(body));
}
