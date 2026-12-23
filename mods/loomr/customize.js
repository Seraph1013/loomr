import { InputState, Input } from "gpui-base";
import { shared, fonts } from "herdr";
import { div, h_flex, v_flex } from "./ui.js";
import { PLACES } from "./core/custom.js";
import { custom, customErrors, errorLine, KEY_CUSTOM, setItem, restoreDefaults, useExample, openUserFile, userFile } from "./custom.js";
import { spec } from "./buttons.js";

const ACCENTS = [["默认", null], ["墨绿", "#2f6f5e"], ["蓝", "#2f6fdb"], ["紫", "#7a5af0"], ["橙", "#c2571a"], ["红", "#c8324a"]];
const FONTS = ["Geist", "Microsoft YaHei UI", "Segoe UI", "DengXian", "PingFang SC", "Helvetica Neue"];
const EXAMPLES = [["upstream", "上游原样"], ["compact", "紧凑"], ["green-panel", "灰绿右栏"]];
const SHORT = { "侧栏顶部": "侧栏顶部", "侧栏上方": "侧栏上方", "工作区标题": "工作区标题", "侧栏下方": "侧栏下方", "输入框": "输入框", "右栏页签": "右栏页签", "右栏卡片": "右栏卡片", "消息悬停": "消息悬停", "消息菜单": "消息菜单" };
const rawAt = (path) => path.reduce((v, k) => v?.[k], shared(KEY_CUSTOM)?.good ?? {});

export class CustomPart {
  constructor(_cx) {
    this.sure = null; this.note = null;
    this.hex = InputState.new({ placeholder: "#2f6f5e" });
    this.hex.on("submit", (_e, cx) => this.typed(cx));
  }

  set(path, value, cx) {
    cx.spawn(async (cx) => {
      const ok = await setItem(path, value);
      this.note = ok ? null : customErrors().length ? "文件里还有错，先改好再用这里的按钮。" : "没有写进文件，请再试一次。";
      cx.notify();
    });
  }
  typed(cx) {
    const v = this.hex.value().trim();
    if (!/^#[0-9a-f]{6}$/i.test(v)) { this.note = `「${v}」不是颜色。写 # 加 6 位数字或 a-f 字母，比如 #2f6f5e。`; cx.notify(); return; }
    this.set(["外观", "强调色"], v, cx);
  }
  twice(key, run, cx) {
    if (this.sure !== key) { this.sure = key; cx.notify(); return; }
    this.sure = null;
    cx.spawn(async (cx) => { this.note = (await run()) ? "已换好。你原来的文件另存成了 custom.backup-日期.json。" : "没有换成，文件没动。"; cx.notify(); });
  }

  view(t) {
    const cfg = custom(), errors = customErrors(), off = errors.length > 0;
    const pill = (id, label, on, fn) => div().id(id).h(26).px(11).flex().items_center().rounded(13).text_size(12.5).flex_none()
      .bg(on ? t.selected : t.raised).text_color(on ? t.foreground : off ? t.dim : t.muted).when(on, (el) => el.font_semibold())
      .when(!off, (el) => el.hover((s) => s.bg(t.hover)).on_click((_e, cx) => fn(cx))).child(label);
    const row = (id, title, about, body) => v_flex().id(id).w_full().py(11).gap(8)
      .child(h_flex().w_full().gap(10).items_center().child(div().flex_none().text_size(13.5).text_color(t.foreground).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(about)))
      .child(h_flex().w_full().gap(6).flex_wrap().items_center().children(body));
    const step = (key, title, about, path, now, by, min, max, unit = "") => row(`cus-${key}`, title, about, [
      pill(`cus-${key}-less`, "−", false, (cx) => this.set(path, Math.max(min, now - by), cx)),
      div().id(`cus-${key}-now`).min_w(54).flex_none().flex().justify_center().text_size(12.5).text_color(t.foreground).child(`${now}${unit}`),
      pill(`cus-${key}-more`, "+", false, (cx) => this.set(path, Math.min(max, now + by), cx)),
      pill(`cus-${key}-default`, "默认", rawAt(path) === undefined, (cx) => this.set(path, undefined, cx)),
    ]);
    const have = (() => { try { return fonts() ?? []; } catch { return []; } })();
    const accent = rawAt(["外观", "强调色"]) ?? null;
    const where = !cfg.panel.shown ? "隐藏" : cfg.below ? "下边" : cfg.order.indexOf("右栏") > cfg.order.indexOf("对话") ? "右" : "左";
    const move = (to, cx) => cx.spawn(async (cx) => {
      if (to === "隐藏") await setItem(["布局", "右栏", "显示"], false);
      else {
        await setItem(["布局", "右栏", "显示"], undefined);
        await setItem(["布局", "右栏", "位置"], to === "下边" ? "下边" : undefined);
        if (to !== "下边") await setItem(["布局", "顺序"], to === "左" ? ["右栏", "对话", "侧栏"] : undefined);
      }
      cx.notify();
    });
    const toggles = Object.keys(SHORT).map((place) => {
      const p = PLACES[place], shown = cfg.buttons[place], all = [...new Set([...p.list, ...shown])];
      return h_flex().id(`cus-at-${place}`).w_full().gap(6).flex_wrap().items_center()
        .child(div().w(84).flex_none().text_size(12).text_color(t.muted).child(SHORT[place]))
        .children(all.map((n) => {
          const on = shown.includes(n), must = p.must?.includes(n);
          return pill(`cus-b-${place}-${n}`, `${on ? "✓ " : ""}${spec(n).label ?? n}`, on, (cx) => {
            if (must) { this.note = `「${n}」不能隐藏。`; cx.notify(); return; }
            const next = on ? shown.filter((x) => x !== n) : all.filter((x) => x === n || shown.includes(x));
            this.set(["按钮", place], next, cx);
          });
        }));
    });
    return v_flex().w_full()
      .child(div().pt(18).pb(2).text_size(11.5).text_color(t.muted).child("定制"))
      .when(off, (el) => el.child(v_flex().id("cus-errors").w_full().my(8).p(12).gap(6).rounded(10).bg(t.raised).border(1).border_color(t.blocked).text_size(12.5).text_color(t.foreground)
        .child(div().font_semibold().child(`定制文件有 ${errors.length} 处错，正在用上一份有效的设置`))
        .children(errors.slice(0, 8).map((e, i) => div().id(`cus-error-${i}`).w_full().whitespace_normal().child(`${i + 1}. ${errorLine(e)}`)))))
      .when(Boolean(this.note), (el) => el.child(div().id("cus-note").w_full().py(6).whitespace_normal().text_size(12.5).text_color(t.foreground).child(this.note)))
      .child(row("cus-accent", "强调色", "发送按钮、Lead 标记、选中标记的颜色，明暗一起改", [
        ...ACCENTS.map(([name, hex]) => pill(`cus-accent-${name}`, h_flex().gap(6).items_center().when(Boolean(hex), (el) => el.child(div().size(10).rounded(5).bg(hex ?? t.accent))).child(name), accent === hex, (cx) => this.set(["外观", "强调色"], hex ?? undefined, cx))),
        div().id("cus-accent-typed").w(110).flex_none().rounded(13).px(10).bg(t.raised).child(Input.new(this.hex).h(26).bg("#00000000").border_0().text_size(12.5).text_color(t.foreground)),
        pill("cus-accent-use", "用这个", false, (cx) => this.typed(cx)),
      ]))
      .child(row("cus-font", "界面字体", "只列本机装了的；别的字体在文件里写", FONTS.filter((f) => f === "Geist" || have.includes(f))
        .map((f) => pill(`cus-font-${f}`, f === "Geist" ? "Geist（默认）" : f, (cfg.uiFont ?? "Geist") === f, (cx) => this.set(["外观", "界面字体"], f === "Geist" ? undefined : f, cx)))))
      .child(step("size", "界面字号", "侧栏、右栏和菜单的字；对话的字用上面的 Text size", ["外观", "界面字号"], rawAt(["外观", "界面字号"]) ?? 13, 1, 10, 20))
      .child(step("side", "侧栏宽", "也可以直接拖边线", ["布局", "侧栏", "宽"], cfg.side.width ?? 250, 20, 180, 480))
      .child(step("panel", "右栏宽", "窗口太窄时右栏自动收起，点对话顶部的「右栏」打开", ["布局", "右栏", "宽"], cfg.panel.width ?? 380, 20, 260, 800))
      .child(row("cus-where", "右栏位置", "隐藏后，等你决定的事会在「右栏」按钮上显示数字", ["右", "左", "下边", "隐藏"].map((x) => pill(`cus-where-${x}`, x, where === x, (cx) => move(x, cx)))))
      .child(v_flex().id("cus-buttons").w_full().py(11).gap(8)
        .child(div().text_size(13.5).text_color(t.foreground).child("按钮"))
        .child(div().text_size(12).text_color(t.muted).child("点一下显示或隐藏。排序、改名、换图标、加自己的按钮，在文件里写。"))
        .children(toggles))
      .child(row("cus-examples", "现成的样子", "会换掉整个文件，先备份你原来的", EXAMPLES.map(([id, name]) => pill(`cus-ex-${id}`, this.sure === id ? `再点一次换成「${name}」` : name, this.sure === id, (cx) => this.twice(id, () => useExample(id), cx)))))
      .child(row("cus-file", "定制文件", userFile(), [
        div().id("cus-open").h(26).px(11).flex().items_center().rounded(13).bg(t.raised).text_size(12.5).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => cx.spawn(() => openUserFile())).child("打开文件"),
        div().id("cus-reset").h(26).px(11).flex().items_center().rounded(13).bg(t.raised).text_size(12.5).text_color(this.sure === "reset" ? t.blocked : t.foreground).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.twice("reset", restoreDefaults, cx)).child(this.sure === "reset" ? "再点一次恢复默认" : "恢复默认"),
      ]));
  }
}
