import * as D from "./core/design.js";
import { BAR, CLEAR, CONTROL, ICON_SIZE, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { div, v_flex, h_flex } from "./ui.js";
import { props, closeOverlay, run } from "herdr";
import { theme } from "./paper.js";
import { setting, setSetting, loadConfig, configBad } from "./config.js";
import { icon, hint, layoutPx, settingsClosed, keysBack } from "./state.js";
import { useLang } from "./lang.js";
import { inner, loadCustom, openUserFile, restoreDefaults, userFile } from "./custom.js";
import { CustomPart, settingLine } from "./customize.js";
import { Service } from "./service.js";
import { WorkerEngine, CLAUDE_MODEL } from "./engine.js";
import { tr } from "./core/i18n.js";

export const SETTINGS = [
  { key: "language", title: "Language", choices: [["auto", "Follow the system", "auto"], ["zh", "\u4e2d\u6587", "zh"], ["en", "English", "en"]],
    about: "Language of Loomr's own text. Commands, paths and what you or an agent wrote stay as they are." },
  { key: "orchestrator_mode", title: "Quiet Lead chat", choices: [[true, "On", "on"], [false, "Off", "off"]],
    about: "A Lead's chat folds background work (worker notes and tool calls) into one chip; click it to expand in place. A worker's chat always shows in full." },
  { key: "text_size", title: "Text size", choices: [["small", "Small", "small"], ["default", "Default", "default"], ["large", "Large", "large"]],
    about: "The size of the messages, code and tables in the chat. {0} and {1} step it, {2} resets it; Herdr's zoom ({3} and {4}) scales the whole window.", keys: ["alt+mod+-", "alt+mod+=", "alt+mod+0", "mod+-", "mod+="] },
  { key: "status_row", title: "Status row", choices: [["show", "Show", "show"], ["hide", "Hide", "hide"]],
    about: "The model, effort and context at the bottom of the reply box." },
  { key: "remote_helper", title: "Helper on other machines", choices: [["ask", "Ask", "ask"], ["never", "Never", "never"]],
    about: "For a tab on another machine, the chat asks before it installs the chat helper there. Never: it does not ask, and nothing runs there. To remove a helper that is already there, choose Ask first." },
];

export const PAGES = [["general", "sliders", "General"], ["look", "palette", "Look"], ["layout", "layout", "Layout"], ["buttons", "more", "Buttons"]];
const NAV_W = 200, NAV_SLIM = BAR, SLIM_AT = 640;

export class SettingsView {
  constructor(cx) {
    this.overlay = props()?.overlay ?? null; this.from = props()?.from ?? null; this.left = false;
    this.page = PAGES.some(([id]) => id === props()?.page) ? props().page : "general";
    this.custom = new CustomPart(cx); this.service = new Service(); this.engine = new WorkerEngine();
    this.width = null;
    cx?.spawn?.(async (cx) => { await loadConfig(); cx.notify(); });
    cx?.spawn?.((cx) => this.service.look(cx)); cx?.spawn?.((cx) => this.engine.look(cx));
  }

  close(_cx) { settingsClosed(this.overlay); if (!this.left) keysBack(this.from); }
  shut() { settingsClosed(this.overlay); if (this.overlay) closeOverlay(this.overlay); }

  choose(key, value, cx) {
    cx.spawn(async (cx) => { await setSetting(key, value); if (key === "language") { useLang(); await loadCustom(); } cx.notify(); });
  }

  render(cx) {
    const t = theme(), slim = this.width !== null && this.width < SLIM_AT, note = this.custom.note, small = (id, label, fn, kind = "ghost") => D.button(div().id(id), t, { kind, small: true, fn }).child(label);
    const go = (id) => (cx) => { this.page = id; this.custom.note = null; this.custom.sure = null; cx.notify(); };
    const nav = PAGES.map(([id, name, label]) => D.press(D.row(h_flex().id(`set-nav-${id}`).role("tab").aria_selected(this.page === id).when(slim, (el) => el.tooltip(tr(label))), t, { on: this.page === id }).border(NUDGE.edge).border_color(CLEAR).px(SPACE.s2 - NUDGE.edge), t, go(id))
      .child(svg(icon(name)).size(ICON_SIZE).flex_none()).when(!slim, (el) => el.child(tr(label))));
    return h_flex().id("settings-screen").size_full().items_start().bg(t.background).rounded(D.DIALOG.round).border(1).border_color(t.border).on_size_change((s, cx) => { const w = layoutPx(s?.width); if (w > 0 && w !== this.width) { this.width = w; cx?.notify?.(); } })
      .child(v_flex().id("settings-nav").h_full().w(slim ? NAV_SLIM : NAV_W).flex_none().p(SPACE.s2).gap(SPACE.s1).bg(t.chrome).rounded_l(D.DIALOG.round - NUDGE.hair)
        .child(D.title(div().h(CONTROL.m + SPACE.s2).px(SPACE.s2).pt(SPACE.s3), t).child(slim ? "" : tr("Settings")))
        .children(nav).child(div().flex_1())
        .child(D.press(D.row(h_flex().id("set-nav-herdr").role("button").tooltip(tr("Herdr settings")), t).border(NUDGE.edge).border_color(CLEAR).px(SPACE.s2 - NUDGE.edge), t, () => { this.left = true; this.shut(); run("app.settings"); }).child(svg(icon("external")).size(ICON_SIZE).flex_none()).when(!slim, (el) => el.child(tr("Herdr settings")))))
      .child(v_flex().h_full().flex_1().min_w(0).pl(SPACE.s6).pr(SPACE.s4).py(SPACE.s4)
        .child(h_flex().id("settings-head").w_full().flex_none().items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(TYPE.page.size).line_height(TYPE.page.line).font_semibold().text_color(t.foreground).child(tr(PAGES.find(([id]) => id === this.page)[2])))
          .child(D.button(div().id("settings-close").tooltip(tr("Close")), t, { kind: "ghost", icon: true, fn: () => this.shut() }).child(svg(icon("close")).size(ICON_SIZE))))
        .child(v_flex().id("settings-root").flex_1().min_h(0).w_full().overflow_y_scrollbar().pr(SPACE.s2).children(this.custom.errors(t)).children(this.content(t, cx)))
        .child(h_flex().id("settings-foot").w_full().flex_none().pt(SPACE.s2).gap(SPACE.s2).items_center()
          .child(D.small(div().flex_1().min_w(0).truncate().tooltip(userFile()), t, note ? t.foreground : t.dim).child(note ?? (this.page === "general" ? tr("Saved by itself. Changes apply at once.") : tr("Applies at once. Kept in {0}", "loomr-user/custom.json"))))
          .when(this.page !== "general", (el) => el.child(small("cus-open", tr("Open the file"), (cx) => cx.spawn(() => openUserFile())))
            .child(small("cus-reset", this.custom.sure === "reset" ? tr("Click again to restore") : tr("Restore defaults"), (cx) => this.custom.twice("reset", restoreDefaults, cx), this.custom.sure === "reset" ? "dan" : "ghost")))));
  }

  content(t, _cx) {
    if (this.page !== "general") return this.custom[this.page](t);
    const bad = configBad(), kids = [];
    const seg = (key, choices, off = bad) => D.segments(h_flex(), t).children(choices.map(([value, label, slug]) =>
      D.segment(div().id(`set-${key}-${slug}`).role("button"), t, setting(key) === value, { off, round: inner(RADIUS.m, SPACE.s1), fn: (cx) => this.choose(key, value, cx) }).child(tr(label))));
    if (bad) kids.push(D.notice(div().id("set-bad").mt(SPACE.s2), t).child(tr("config.json could not be read (it is not valid JSON), so the defaults apply. Fix the file or remove it to change these here.")));
    for (const s of SETTINGS) kids.push(settingLine(t, `set-${s.key}`, tr(s.title), tr(s.about, ...(s.keys ?? []).map(hint)), seg(s.key, s.choices)));
    kids.push(this.serviceLine(t), this.engineLine(t));
    return kids;
  }

  serviceLine(t) {
    const s = this.service, act = (id, label, fn, kind = "sec", off = false) => D.button(div().id(id), t, { kind, off, fn: (cx) => cx.spawn((cx) => fn.call(s, cx)) }).child(label);
    const body = h_flex().gap(SPACE.s1).when(s.sure, (el) => el.child(act("service-stop-yes", tr("Stop it"), s.stop, "dan")).child(act("service-stop-no", tr("Cancel"), s.keep, "ghost")))
      .when(!s.sure && s.can(), (el) => el.child(act("service-start", tr("Start"), s.start, "pri", s.running()))).when(!s.sure && s.state === "on" && Boolean(s.address), (el) => el.child(act("service-stop", tr("Stop"), s.stop)));
    return settingLine(t, "set-service", tr("Background service"), [tr("The web page, editing the outline and automatic goals need it. While it runs it moves automatic goals on: it may start workers and merge code."), s.sure ? tr("Stopping ends the web page and automatic goals, and breaks off a check or a merge that is under way. Workers it started keep running.") : s.says()].join("\n"), body);
  }

  engineLine(t) {
    const e = this.engine, act = (id, label, fn, kind = "sec") => D.button(div().id(id), t, { kind, off: e.running(), fn: (cx) => cx.spawn((cx) => fn.call(e, cx)) }).child(label);
    return settingLine(t, "set-worker", tr("Workers run on"), [e.current(), e.now?.problem, tr("Claude uses your Claude quota."), e.why].filter(Boolean).join("\n"),
      h_flex().gap(SPACE.s1).when(Boolean(e.before()), (el) => el.child(act("worker-back", tr("Back to {0}", e.beforeSaid()), e.back, "ghost"))).when(Boolean(e.now) && !e.isClaude(), (el) => el.child(act("worker-claude", tr("Use Claude ({0})", CLAUDE_MODEL), e.toClaude))));
  }
}
