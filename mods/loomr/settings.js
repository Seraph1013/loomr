// The "settings" dialog (sidebar row "Loomr" or ⌘⇧,): General settings saved in <appHome>/flockbook/config.json.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay } from "herdr";
import { theme } from "./paper.js";
import { setting, setSetting, loadConfig, configBad, configPath } from "./config.js";
import { icon, settingsClosed } from "./state.js";

export const SETTINGS = [
  { key: "orchestrator_mode", title: "Lead mode", choices: [[true, "On", "on"], [false, "Off", "off"]],
    about: "A Lead's chat folds background work (worker notes and tool calls) into one chip; click it to expand in place. A worker's chat always shows in full." },
  { key: "text_size", title: "Text size", choices: [["small", "Small", "small"], ["default", "Default", "default"], ["large", "Large", "large"]],
    about: "The size of the messages, code and tables in the chat. ⌥⌘- and ⌥⌘= step it, ⌥⌘0 resets it; Herdr's zoom (⌘- and ⌘=) scales the whole window." },
  { key: "status_row", title: "Status row", choices: [["show", "Show", "show"], ["hide", "Hide", "hide"]],
    about: "The model, context, cost, folder and branch above the reply box." },
  { key: "remote_helper", title: "Helper on other machines", choices: [["ask", "Ask", "ask"], ["never", "Never", "never"]],
    about: "For a tab on another machine, the chat asks before it installs the Flockbook helper there. Never: it does not ask, and nothing runs there. To remove a helper that is already there, choose Ask first." },
];

export const SECTIONS = [
  { id: "general", label: "General", icon: "sliders", parts: [["CHAT", ["orchestrator_mode", "text_size", "status_row"]], ["OTHER MACHINES", ["remote_helper"]]] },
];

const picks = (e) => e?.key === "enter" || e?.key === "space" || e?.key === " ";

export class SettingsView {
  constructor(cx) {
    this.section = "general";
    this.overlay = props()?.overlay ?? null;
    cx?.spawn?.(async (cx) => { await loadConfig(); cx.notify(); });
  }

  close(_cx) { settingsClosed(this.overlay); }

  choose(key, value, cx) {
    cx.spawn(async (cx) => { await setSetting(key, value); cx.notify(); });
  }

  render(cx) {
    const t = theme();
    const close = div().id("settings-close").size(28).flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => { settingsClosed(this.overlay); if (this.overlay) closeOverlay(this.overlay); })
      .child(svg(icon("close")).size(14));
    return h_flex().id("settings-screen").size_full().items_start()
      .child(this.nav(t))
      .child(v_flex().flex_1().min_w(0).h_full()
        .child(h_flex().w_full().flex_none().px(16).pt(12).justify_end().child(close))
        .child(div().flex_1().min_h(0).w_full().child(this.content(t, cx))));
  }

  nav(t) {
    const go = (id, cx) => { this.section = id; cx?.notify?.(); };
    return v_flex().id("set-nav").w(196).h_full().flex_none().px(12).pt(18).pb(14).gap(2)
      .child(div().px(10).pb(14).text_size(18).font_semibold().text_color(t.foreground).child("Loomr"))
      .children(SECTIONS.map((s, i) => {
        const on = this.section === s.id;
        return h_flex().id(`set-nav-${s.id}`).h(34).px(10).gap(10).items_center().rounded(8).text_size(13.5)
          .tab_index(i + 1).text_color(on ? t.foreground : t.muted)
          .when(on, (el) => el.bg(t.selected))
          .when(!on, (el) => el.hover((x) => x.bg(t.hover)))
          .focus((x) => x.border(1).border_color(t.accent))
          .on_click((_e, cx) => go(s.id, cx))
          .on_key_down((e, cx) => { if (picks(e)) { cx.stop_propagation?.(); go(s.id, cx); } })
          .child(svg(icon(s.icon)).size(15).flex_none())
          .child(div().truncate().child(s.label));
      }))
      .child(div().flex_1())
      .child(div().px(10).text_size(11).text_color(t.dim).child(`Saved in ${configPath()}. Changes apply at once.`));
  }

  content(t, _cx) {
    const bad = configBad();
    let stop = SECTIONS.length;
    const seg = (key, choices, pick, current = setting(key), off = bad) => h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.raised)
      .children(choices.map(([value, label, slug]) => {
        const on = current === value;
        return div().id(`set-${key}-${slug}`).h(26).px(12).flex().items_center().rounded(6).text_size(12.5)
          .tab_index(++stop).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : off ? t.dim : t.muted)
          .when(on, (el) => el.font_semibold())
          .when(!off, (el) => el.hover((x) => x.bg(on ? t.selected : t.hover)))
          .focus((x) => x.border(1).border_color(t.accent))
          .on_click((_e, cx) => { if (!off) pick(value, cx); })
          .on_key_down((e, cx) => { if (picks(e) && !off) { cx.stop_propagation?.(); pick(value, cx); } })
          .child(label);
      }));
    const heading = (text) => div().pt(18).pb(2).text_size(11.5).text_color(t.muted).child(text);
    const about = (title, line) => v_flex().flex_1().min_w(0).gap(3)
      .child(div().text_size(13.5).text_color(t.foreground).child(title))
      .children(String(line ?? "").split("\n").map((l, i) => div().when(i > 0, (el) => el.pt(3)).text_size(12).text_color(t.muted).child(l)));
    const row = (s) => h_flex().id(`set-${s.key}`).w_full().py(14).gap(24).items_center()
      .child(about(s.title, s.about))
      .child(seg(s.key, s.choices, (v, cx) => this.choose(s.key, v, cx)));
    const sec = SECTIONS.find((x) => x.id === this.section) ?? SECTIONS[0];
    const body = v_flex().w_full().gap(0);
    if (bad) body.child(div().id("set-bad").mt(12).p(10).rounded(8).bg(t.raised)
      .text_size(12.5).text_color(t.foreground)
      .child("config.json could not be read (it is not valid JSON), so the defaults apply. Fix the file or remove it to change these here."));
    for (const [h, keys] of sec.parts ?? []) {
      body.child(heading(h));
      for (const k of keys) body.child(row(SETTINGS.find((x) => x.key === k)));
    }
    return v_flex().id("settings-root").size_full().overflow_y_scrollbar().px(32).pb(24).child(body);
  }
}
