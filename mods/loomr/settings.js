import { RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { div, v_flex, h_flex } from "./ui.js";
import { props, closeOverlay } from "herdr";
import { theme } from "./paper.js";
import { setting, setSetting, loadConfig, configBad } from "./config.js";
import { icon, hint, settingsClosed } from "./state.js";
import { useLang } from "./lang.js";
import { inner, loadCustom } from "./custom.js";
import { CustomPart } from "./customize.js";
import { tr } from "./core/i18n.js";

export const SETTINGS = [
  { key: "language", title: "Language", choices: [["auto", "Follow the system", "auto"], ["zh", "\u4e2d\u6587", "zh"], ["en", "English", "en"]],
    about: "Language of Loomr's own text. Commands, paths and what you or an agent wrote stay as they are." },
  { key: "orchestrator_mode", title: "Quiet Lead chat", choices: [[true, "On", "on"], [false, "Off", "off"]],
    about: "A Lead's chat folds background work (worker notes and tool calls) into one chip; click it to expand in place. A worker's chat always shows in full." },
  { key: "text_size", title: "Text size", choices: [["small", "Small", "small"], ["default", "Default", "default"], ["large", "Large", "large"]],
    about: "The size of the messages, code and tables in the chat. {0} and {1} step it, {2} resets it; Herdr's zoom ({3} and {4}) scales the whole window.", keys: ["alt+mod+-", "alt+mod+=", "alt+mod+0", "mod+-", "mod+="] },
  { key: "status_row", title: "Status row", choices: [["show", "Show", "show"], ["hide", "Hide", "hide"]],
    about: "The model, effort and context above the reply box." },
  { key: "remote_helper", title: "Helper on other machines", choices: [["ask", "Ask", "ask"], ["never", "Never", "never"]],
    about: "For a tab on another machine, the chat asks before it installs the chat helper there. Never: it does not ask, and nothing runs there. To remove a helper that is already there, choose Ask first." },
];

export const SECTIONS = [
  { id: "general", parts: [["INTERFACE", ["language"]], ["CHAT", ["orchestrator_mode", "text_size", "status_row"]], ["OTHER MACHINES", ["remote_helper"]]] },
];

export const picks = (e) => e?.key === "enter" || e?.key === "space" || e?.key === " ";

export class SettingsView {
  constructor(cx) {
    this.overlay = props()?.overlay ?? null;
    this.custom = new CustomPart(cx);
    cx?.spawn?.(async (cx) => { await loadConfig(); cx.notify(); });
  }

  close(_cx) { settingsClosed(this.overlay); }

  choose(key, value, cx) {
    cx.spawn(async (cx) => { await setSetting(key, value); if (key === "language") { useLang(); await loadCustom(); } cx.notify(); });
  }

  render(cx) {
    const t = theme();
    const close = div().id("settings-close").size(28).flex_none().flex().items_center().justify_center().rounded(14)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => { settingsClosed(this.overlay); if (this.overlay) closeOverlay(this.overlay); })
      .child(svg(icon("close")).size(14));
    return v_flex().id("settings-screen").size_full()
      .child(h_flex().id("settings-head").w_full().flex_none().pl(SPACE.s6).pr(14).pt(14).pb(2).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(16).font_semibold().text_color(t.foreground).child(tr("Loomr Settings")))
        .child(close))
      .child(div().flex_1().min_h(0).w_full().child(this.content(t, cx)))
      .child(div().id("settings-foot").w_full().flex_none().px(SPACE.s6).pt(10).pb(SPACE.s4).truncate().text_size(this.custom.note ? 12.5 : 11).text_color(this.custom.note ? t.foreground : t.dim)
        .child(this.custom.note ?? tr("Saved by itself. Changes apply at once.")));
  }

  content(t, _cx) {
    const bad = configBad();
    let stop = 0;
    const seg = (key, choices, pick, current = setting(key), off = bad) => h_flex().flex_none().p(2).gap(2).rounded(15).bg(t.raised)
      .children(choices.map(([value, label, slug]) => {
        const on = current === value;
        return div().id(`set-${key}-${slug}`).h(26).px(SPACE.s3).flex().items_center().rounded(inner(15, 2)).text_size(12.5)
          .tab_index(++stop).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : off ? t.dim : t.muted)
          .when(on, (el) => el.font_semibold())
          .when(!off, (el) => el.hover((x) => x.bg(on ? t.selected : t.hover)))
          .focus((x) => x.border(1).border_color(t.accent))
          .on_click((_e, cx) => { if (!off) pick(value, cx); })
          .on_key_down((e, cx) => { if (picks(e) && !off) { cx.stop_propagation?.(); pick(value, cx); } })
          .child(tr(label));
      }));
    const heading = (text) => div().pt(18).pb(2).text_size(11.5).text_color(t.muted).child(text);
    const about = (title, line) => v_flex().flex_1().min_w(0).gap(3)
      .child(div().text_size(13.5).text_color(t.foreground).child(tr(title)))
      .children(String(line ?? "").split("\n").map((l, i) => div().when(i > 0, (el) => el.pt(3)).text_size(TYPE.meta.size).text_color(t.muted).child(l)));
    const row = (s) => h_flex().id(`set-${s.key}`).w_full().py(14).gap(SPACE.s6).items_center()
      .child(about(s.title, tr(s.about, ...(s.keys ?? []).map(hint))))
      .child(seg(s.key, s.choices, (v, cx) => this.choose(s.key, v, cx)));
    const body = v_flex().w_full().gap(0);
    if (bad) body.child(div().id("set-bad").mt(SPACE.s3).p(10).rounded(RADIUS.m).bg(t.raised)
      .text_size(12.5).text_color(t.foreground)
      .child(tr("config.json could not be read (it is not valid JSON), so the defaults apply. Fix the file or remove it to change these here.")));
    for (const [h, keys] of SECTIONS.flatMap((s) => s.parts)) {
      body.child(heading(tr(h)));
      for (const k of keys) body.child(row(SETTINGS.find((x) => x.key === k)));
    }
    body.child(this.custom.view(t));
    return v_flex().id("settings-root").size_full().overflow_y_scrollbar().px(SPACE.s6).pb(SPACE.s2).child(body);
  }
}
