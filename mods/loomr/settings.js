import * as D from "./core/design.js";
import { ICON_SIZE, RADIUS, SPACE, TYPE } from "./core/design.js";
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
    const close = D.button(div().id("settings-close").tooltip(tr("Close")), t, { kind: "ghost", icon: true, fn: () => { settingsClosed(this.overlay); if (this.overlay) closeOverlay(this.overlay); } }).child(svg(icon("close")).size(ICON_SIZE));
    return v_flex().id("settings-screen").size_full()
      .child(h_flex().id("settings-head").w_full().flex_none().pl(SPACE.s6).pr(SPACE.s4).pt(SPACE.s6).pb(SPACE.s2).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(TYPE.page.size).line_height(TYPE.page.line).font_semibold().text_color(t.foreground).child(tr("Loomr Settings")))
        .child(close))
      .child(div().flex_1().min_h(0).w_full().child(this.content(t, cx)))
      .child(div().id("settings-foot").w_full().flex_none().px(SPACE.s6).pt(SPACE.s2).pb(SPACE.s4).truncate().text_size(TYPE.meta.size).line_height(TYPE.meta.line).text_color(this.custom.note ? t.foreground : t.dim)
        .child(this.custom.note ?? tr("Saved by itself. Changes apply at once.")));
  }

  content(t, _cx) {
    const bad = configBad();
    const seg = (key, choices, pick, current = setting(key), off = bad) => D.segments(h_flex(), t).children(choices.map(([value, label, slug]) =>
      D.segment(div().id(`set-${key}-${slug}`).role("button"), t, current === value, { off, round: inner(RADIUS.m, SPACE.s1), fn: (cx) => pick(value, cx) }).child(tr(label))));
    const heading = (text) => div().pt(SPACE.s6).pb(SPACE.s1).text_size(TYPE.meta.size).text_color(t.dim).child(text);
    const about = (title, line) => v_flex().flex_1().min_w(0).gap(SPACE.s1)
      .child(div().text_size(TYPE.ui.size).font_medium().text_color(t.foreground).child(tr(title)))
      .children(String(line ?? "").split("\n").map((l, i) => div().when(i > 0, (el) => el.pt(SPACE.s1)).text_size(TYPE.meta.size).text_color(t.muted).child(l)));
    const row = (s) => h_flex().id(`set-${s.key}`).w_full().py(SPACE.s3).gap(SPACE.s6).items_center()
      .child(about(s.title, tr(s.about, ...(s.keys ?? []).map(hint))))
      .child(seg(s.key, s.choices, (v, cx) => this.choose(s.key, v, cx)));
    const body = v_flex().w_full().gap(0);
    if (bad) body.child(div().id("set-bad").mt(SPACE.s3).p(SPACE.s3).rounded(RADIUS.l).bg(t.raised)
      .text_size(TYPE.ui.size).text_color(t.foreground)
      .child(tr("config.json could not be read (it is not valid JSON), so the defaults apply. Fix the file or remove it to change these here.")));
    for (const [h, keys] of SECTIONS.flatMap((s) => s.parts)) {
      body.child(heading(tr(h)));
      for (const k of keys) body.child(row(SETTINGS.find((x) => x.key === k)));
    }
    body.child(this.custom.view(t));
    return v_flex().id("settings-root").size_full().overflow_y_scrollbar().px(SPACE.s6).pb(SPACE.s2).child(body);
  }
}
