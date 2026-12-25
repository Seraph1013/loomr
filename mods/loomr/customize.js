import { CLEAR, SPACE, TYPE } from "./core/design.js";
import { InputState, Input } from "gpui-base";
import { shared, fonts } from "herdr";
import { div, h_flex, v_flex } from "./ui.js";
import { PLACES, ACCENTS } from "./core/custom.js";
import { custom, customErrors, usingNow, errorLine, KEY_CUSTOM, setItem, restoreDefaults, useExample, openUserFile, userFile } from "./custom.js";
import { spec } from "./buttons.js";
import { tr, nameOf } from "./core/i18n.js";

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

  view(t) {
    const cfg = custom(), errors = customErrors(), off = errors.length > 0;
    const pill = (id, label, on, fn) => div().id(id).h(26).px(11).flex().items_center().rounded(13).text_size(12.5).flex_none()
      .bg(on ? t.selected : t.raised).text_color(on ? t.foreground : off ? t.dim : t.muted).when(on, (el) => el.font_semibold())
      .when(!off, (el) => el.hover((s) => s.bg(t.hover)).on_click((_e, cx) => fn(cx))).child(label);
    const row = (id, title, about, body) => v_flex().id(id).w_full().py(11).gap(SPACE.s2)
      .child(h_flex().w_full().gap(10).items_center().child(div().flex_none().text_size(13.5).text_color(t.foreground).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(TYPE.meta.size).text_color(t.muted).child(about)))
      .child(h_flex().w_full().gap(6).flex_wrap().items_center().children(body));
    const step = (key, title, about, path, now, by, min, max, unit = "") => row(`cus-${key}`, title, about, [
      pill(`cus-${key}-less`, "−", false, (cx) => this.set(path, Math.max(min, now - by), cx)),
      div().id(`cus-${key}-now`).min_w(54).flex_none().flex().justify_center().text_size(12.5).text_color(t.foreground).child(`${now}${unit}`),
      pill(`cus-${key}-more`, "+", false, (cx) => this.set(path, Math.min(max, now + by), cx)),
      pill(`cus-${key}-default`, nameOf("默认"), rawAt(path) === undefined, (cx) => this.set(path, undefined, cx)),
    ]);
    const have = (() => { try { return fonts() ?? []; } catch { return []; } })();
    const accent = rawAt(["外观", "强调色"]) ?? null;
    const where = !cfg.panel.shown ? "隐藏" : cfg.below ? "下边" : cfg.order.indexOf("右栏") > cfg.order.indexOf("对话") ? "右" : "左";
    const move = (to, cx) => cx.spawn(async (cx) => {
      if (to === "隐藏") await setItem(["布局", "右栏", "显示"], false);
      else {
        await setItem(["布局", "右栏", "显示"], undefined);
        await setItem(["布局", "右栏", "位置"], to === "下边" ? "下边" : undefined);
        if (to !== "下边") await setItem(["布局", "顺序"], to === "左" ? ["侧栏", "右栏", "对话"] : undefined);
      }
      cx.notify();
    });
    const toggles = PLACED.map((place) => {
      const p = PLACES[place], shown = cfg.buttons[place], all = [...new Set([...p.list, ...shown])];
      return h_flex().id(`cus-at-${place}`).w_full().gap(6).flex_wrap().items_center()
        .child(div().w(84).flex_none().text_size(TYPE.meta.size).text_color(t.muted).child(nameOf(place)))
        .children(all.map((n) => {
          const on = shown.includes(n), must = p.must?.includes(n);
          return pill(`cus-b-${place}-${n}`, `${on ? "✓ " : ""}${spec(n).label ?? nameOf(n)}`, on, (cx) => {
            if (must) { this.note = tr("\"{0}\" cannot be hidden.", nameOf(n)); cx.notify(); return; }
            const next = on ? shown.filter((x) => x !== n) : all.filter((x) => x === n || shown.includes(x));
            this.set(["按钮", place], next, cx);
          });
        }));
    });
    return v_flex().w_full()
      .child(div().pt(18).pb(2).text_size(11.5).text_color(t.muted).child(tr("Customize")))
      .when(off, (el) => el.child(v_flex().id("cus-errors").w_full().my(SPACE.s2).p(SPACE.s3).gap(6).rounded(10).bg(t.raised).border(1).border_color(t.border).text_size(12.5).text_color(t.foreground)
        .child(div().font_semibold().child(tr("The custom file has {0} errors; using {1}.", errors.length, usingNow())))
        .children(errors.slice(0, 8).map((e, i) => div().id(`cus-error-${i}`).w_full().whitespace_normal().child(`${i + 1}. ${errorLine(e)}`)))))
      .child(row("cus-accent", tr("Accent color"), tr("The send button, Lead marks and selection marks, in light and dark"), [
        ...ACCENTS.map(([name, hex]) => pill(`cus-accent-${name}`, h_flex().gap(6).items_center().when(Boolean(hex), (el) => el.child(div().size(10).rounded_full().bg(hex ?? t.accent))).child(nameOf(name)), accent === hex, (cx) => this.set(["外观", "强调色"], hex ?? undefined, cx))),
        div().id("cus-accent-typed").w(110).flex_none().rounded(13).px(10).bg(t.raised).child(Input.new(this.hex).h(26).bg(CLEAR).border_0().text_size(12.5).text_color(t.foreground)),
        pill("cus-accent-use", tr("Use this"), false, (cx) => this.typed(cx)),
      ]))
      .child(row("cus-font", tr("Interface font"), tr("Only fonts on this computer; write any other in the file"), FONTS.filter((f) => f === "Geist" || have.includes(f))
        .map((f) => pill(`cus-font-${f}`, f === "Geist" ? tr("Geist (default)") : f, (cfg.uiFont ?? "Geist") === f, (cx) => this.set(["外观", "界面字体"], f === "Geist" ? undefined : f, cx)))))
      .child(step("size", tr("Interface size"), tr("Sidebar, panel and menus; the chat uses Text size above"), ["外观", "界面字号"], rawAt(["外观", "界面字号"]) ?? 13, 1, 10, 20))
      .child(step("side", tr("Sidebar width"), tr("You can also drag its edge"), ["布局", "侧栏", "宽"], cfg.side.width ?? 250, 20, 180, 480))
      .child(step("panel", tr("Panel width"), tr("In a narrow window the panel folds away; open it with Panel above the chat"), ["布局", "右栏", "宽"], cfg.panel.width ?? 380, 20, 260, 800))
      .child(row("cus-where", tr("Panel place"), tr("When hidden, the Panel button shows how many things wait for you"), ["右", "左", "下边", "隐藏"].map((x) => pill(`cus-where-${x}`, nameOf(x), where === x, (cx) => move(x, cx)))))
      .child(v_flex().id("cus-buttons").w_full().py(11).gap(SPACE.s2)
        .child(div().text_size(13.5).text_color(t.foreground).child(tr("Buttons")))
        .child(div().text_size(TYPE.meta.size).text_color(t.muted).child(tr("Click to show or hide. Order, names, icons and your own buttons are set in the file.")))
        .children(toggles))
      .child(row("cus-examples", tr("Ready-made looks"), tr("Replaces the whole file; yours is backed up first"), EXAMPLES.map(([id, name]) => pill(`cus-ex-${id}`, this.sure === id ? tr("Click again to switch to {0}", nameOf(name)) : nameOf(name), this.sure === id, (cx) => this.twice(id, () => useExample(id), cx)))))
      .child(row("cus-file", tr("Custom file"), userFile(), [
        div().id("cus-open").h(26).px(11).flex().items_center().rounded(13).bg(t.raised).text_size(12.5).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => cx.spawn(() => openUserFile())).child(tr("Open the file")),
        div().id("cus-reset").h(26).px(11).flex().items_center().rounded(13).bg(t.raised).text_size(12.5).text_color(t.foreground).when(this.sure === "reset", (el) => el.font_semibold()).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.twice("reset", restoreDefaults, cx)).child(this.sure === "reset" ? tr("Click again to restore") : tr("Restore defaults")),
      ]));
  }
}
