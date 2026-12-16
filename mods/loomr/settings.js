// The "settings" dialog (sidebar row "Loomr" or ⌘⇧,): General settings saved in <appHome>/flockbook/config.json.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { props, closeOverlay } from "herdr";
import { theme } from "./paper.js";
import { setting, setSetting, loadConfig, configBad, configPath, DEFAULTS, FONT_KEYS, cleanFontName } from "./config.js";
import { uiFont, fontInUse, UI_FONT_PRESETS, MONO_FONT_PRESETS } from "./fonts.js";
import { icon, settingsClosed } from "./state.js";

export const SETTINGS = [
  { key: "orchestrator_mode", title: "静默 Lead 对话", choices: [[true, "开", "on"], [false, "关", "off"]],
    about: "Lead 的对话会把后台工作（worker 的进度和工具调用）折叠成一个标签，点击即可原地展开。worker 的对话始终完整显示。" },
  { key: "text_size", title: "文字大小", choices: [["small", "小", "small"], ["default", "默认", "default"], ["large", "大", "large"]],
    about: "对话中消息、代码和表格的字号。⌥⌘- 和 ⌥⌘= 可逐级调整，⌥⌘0 恢复默认；Herdr 的缩放（⌘- 和 ⌘=）会缩放整个窗口。" },
  { key: "status_row", title: "状态栏", choices: [["show", "显示", "show"], ["hide", "隐藏", "hide"]],
    about: "回复框上方显示的模型、推理强度和上下文信息。" },
  { key: "ui_font", title: "界面字体", kind: "font", presets: UI_FONT_PRESETS,
    about: "Loomr 的侧边栏、聊天正文、设置和面板使用的字体。可选预设或输入本机任意字体名，留空恢复默认（Microsoft YaHei）。找不到所选字体时会自动回退到可用的中文字体。" },
  { key: "mono_font", title: "等宽字体", kind: "font", presets: MONO_FONT_PRESETS,
    about: "代码块、命令、日志和终端编号使用的等宽字体。可选预设或输入自定义字体名，留空恢复默认（Maple Mono NF CN）。" },
  { key: "remote_helper", title: "其他机器上的辅助程序", choices: [["ask", "询问", "ask"], ["never", "从不", "never"]],
    about: "对于其他机器上的标签页，对话会在安装聊天辅助程序前询问。选择“从不”时不会询问，也不会在那里运行任何东西。若要移除已经安装的辅助程序，请先选择“询问”。" },
];

export const SECTIONS = [
  { id: "general", parts: [["对话", ["orchestrator_mode", "text_size", "status_row"]], ["字体", ["ui_font", "mono_font"]], ["其他机器", ["remote_helper"]]] },
];

const picks = (e) => e?.key === "enter" || e?.key === "space" || e?.key === " ";
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "font";

export class SettingsView {
  constructor(cx) {
    this.overlay = props()?.overlay ?? null;
    this.fontInputs = {};
    this.fontDirty = {};
    this.fontSaved = {};
    for (const key of FONT_KEYS) {
      const input = InputState.new({ placeholder: key === "ui_font" ? "输入界面字体名，例如 Microsoft YaHei" : "输入等宽字体名，例如 Maple Mono NF CN" });
      input.set_value(setting(key));
      input.on("change", (_e, cx) => { this.fontDirty[key] = true; cx?.notify?.(); });
      input.on("submit", (_e, cx) => { this.applyFont(key, input.value(), cx); });
      input.on("blur", (_e, cx) => { if (this.fontDirty[key]) this.applyFont(key, input.value(), cx); });
      this.fontInputs[key] = input;
      this.fontSaved[key] = setting(key);
    }
    cx?.spawn?.(async (cx) => { await loadConfig(); cx.notify(); });
  }

  close(_cx) { settingsClosed(this.overlay); }

  choose(key, value, cx) {
    const to = FONT_KEYS.includes(key) ? (cleanFontName(value) ?? DEFAULTS[key]) : value;
    if (configBad()) return;
    cx?.spawn?.(async (cx) => {
      const ok = await setSetting(key, to);
      if (ok) this.noteFont(key, to);
      cx?.notify?.();
    });
  }

  applyFont(key, raw, cx) {
    if (configBad()) return;
    const value = cleanFontName(raw) ?? DEFAULTS[key];
    cx?.spawn?.(async (cx) => {
      const ok = await setSetting(key, value);
      if (ok) this.noteFont(key, value);
      cx?.notify?.();
    });
  }

  noteFont(key, value) {
    this.fontDirty[key] = false;
    this.fontSaved[key] = value;
    this.fontInputs[key]?.set_value?.(value);
  }

  render(cx) {
    const t = theme();
    const close = div().id("settings-close").size(28).flex_none().flex().items_center().justify_center().rounded(14)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => { settingsClosed(this.overlay); if (this.overlay) closeOverlay(this.overlay); })
      .child(svg(icon("close")).size(14));
    return v_flex().id("settings-screen").size_full().font_family(uiFont())
      .child(h_flex().id("settings-head").w_full().flex_none().pl(24).pr(14).pt(14).pb(2).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(16).font_semibold().text_color(t.foreground).child("Loomr 设置"))
        .child(close))
      .child(div().flex_1().min_h(0).w_full().child(this.content(t, cx)))
      .child(div().id("settings-foot").w_full().flex_none().px(24).pt(10).pb(16).truncate().text_size(11).text_color(t.dim)
        .child(`保存在 ${configPath()}。更改立即生效。`));
  }

  content(t, _cx) {
    const bad = configBad();
    let stop = 0;
    const about = (title, line) => v_flex().flex_1().min_w(0).gap(3)
      .child(div().text_size(13.5).text_color(t.foreground).child(title))
      .children(String(line ?? "").split("\n").map((l, i) => div().when(i > 0, (el) => el.pt(3)).text_size(12).text_color(t.muted).child(l)));
    const seg = (key, choices, pick, current = setting(key), off = bad) => h_flex().flex_none().p(2).gap(2).rounded(15).bg(t.raised)
      .children(choices.map(([value, label, s]) => {
        const on = current === value;
        return div().id(`set-${key}-${s}`).h(26).px(12).flex().items_center().rounded(13).text_size(12.5)
          .tab_index(++stop).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : off ? t.dim : t.muted)
          .when(on, (el) => el.font_semibold())
          .when(!off, (el) => el.hover((x) => x.bg(on ? t.selected : t.hover)))
          .focus((x) => x.border(1).border_color(t.accent))
          .on_click((_e, cx) => { if (!off) pick(value, cx); })
          .on_key_down((e, cx) => { if (picks(e) && !off) { cx.stop_propagation?.(); pick(value, cx); } })
          .child(label);
      }));
    const fontRow = (s) => {
      const key = s.key, current = setting(key), input = this.fontInputs[key];
      if (!this.fontDirty[key] && this.fontSaved[key] !== current) {
        this.fontSaved[key] = current;
        input?.set_value?.(current);
      }
      const inUse = fontInUse(key);
      const pickFont = (value, cx) => { if (!bad) this.choose(key, value, cx); };
      const pills = h_flex().gap(6).flex_wrap().items_center().children(s.presets.map((name) => {
        const on = current === name;
        return div().id(`set-${key}-${slug(name)}`).h(26).px(12).flex().items_center().rounded(13).text_size(12.5)
          .tab_index(++stop).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : bad ? t.dim : t.muted)
          .when(on, (el) => el.font_semibold())
          .when(!bad, (el) => el.hover((x) => x.bg(on ? t.selected : t.hover)))
          .on_click((_e, cx) => pickFont(name, cx))
          .on_key_down((e, cx) => { if (picks(e) && !bad) { cx.stop_propagation?.(); pickFont(name, cx); } })
          .child(name);
      }));
      const apply = div().id(`set-${key}-apply`).h(30).px(12).flex().flex_none().items_center().rounded(10).tab_index(++stop)
        .bg(bad ? t.raised : t.selected).text_color(bad ? t.dim : t.foreground).text_size(12.5).font_semibold()
        .when(!bad, (el) => el.hover((x) => x.bg(t.hover)))
        .on_click((_e, cx) => { if (!bad) this.applyFont(key, input?.value?.(), cx); })
        .on_key_down((e, cx) => { if (picks(e) && !bad) { cx.stop_propagation?.(); this.applyFont(key, input?.value?.(), cx); } })
        .child("应用");
      return v_flex().id(`set-${key}`).w_full().py(14).gap(8)
        .child(about(s.title, s.about))
        .child(pills)
        .child(h_flex().gap(8).items_center()
          .child(div().id(`set-${key}-input`).flex_1().min_w(0).h(30).px(10).flex().items_center().rounded(10).bg(t.raised).border(1).border_color(t.border)
            .child(Input.new(input).w_full().h_full().text_size(12.5).font_family(uiFont()).text_color(t.foreground)))
          .child(apply))
        .child(div().id(`set-${key}-inuse`).text_size(11.5).text_color(t.dim).truncate()
          .child(inUse ? `未找到“${current}”，当前实际使用：${inUse}` : `当前使用：${current}`));
    };
    const row = (s) => s.kind === "font"
      ? fontRow(s)
      : h_flex().id(`set-${s.key}`).w_full().py(14).gap(24).items_center()
        .child(about(s.title, s.about))
        .child(seg(s.key, s.choices, (v, cx) => this.choose(s.key, v, cx)));
    const heading = (text) => div().pt(18).pb(2).text_size(11.5).text_color(t.muted).child(text);
    const body = v_flex().w_full().gap(0);
    if (bad) body.child(div().id("set-bad").mt(12).p(10).rounded(8).bg(t.raised)
      .text_size(12.5).text_color(t.foreground)
      .child("无法读取 config.json（不是有效的 JSON），目前使用默认值。请修复或删除该文件后再在这里更改。"));
    for (const [h, keys] of SECTIONS.flatMap((s) => s.parts)) {
      body.child(heading(h));
      for (const k of keys) body.child(row(SETTINGS.find((x) => x.key === k)));
    }
    return v_flex().id("settings-root").size_full().overflow_y_scrollbar().px(24).pb(8).child(body);
  }
}
