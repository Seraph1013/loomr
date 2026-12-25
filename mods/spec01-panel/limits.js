import * as D from "./core/design.js";
import { CARD, RADIUS, SPACE } from "./core/design.js";
import { InputState, Input } from "gpui-base";
import { div, v_flex, h_flex, look, inner } from "./ui.js";
import { spaces } from "herdr";
import { firstLine, scopeRepo } from "./core/view.js";
import { LIMITS_MOST, LIMIT_CHARS, limitProblem, limitText, over, sayUntil } from "./core/limits.js";
import { tr, live } from "./core/i18n.js";

const SETTLE_MS = 600, SHOWN = 3, SPANS = [[null, "No end"], ["1d", "1 day"], ["3d", "3 days"], ["7d", "7 days"]];
const stopOnly = (_e, cx) => cx.stop_propagation();
const tail = (dir) => String(dir ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop().toLowerCase();

export class LimitsBlock {
  constructor(panel) {
    this.panel = panel; this.form = null;
    live(this, "input", () => InputState.new({ placeholder: tr("For example: leave the billing code alone") }), (i) => { i.on("change", (_e, cx) => { if (this.form) this.form.note = null; cx.notify(); }); i.on("submit", (_e, cx) => this.next(cx)); });
  }

  here(now) { const { limits, repo } = this.panel; return limits.filter((l) => !over(l, now) && (!repo || l.repo === repo)); }
  open() { return this.form && this.form.repo === this.panel.repo ? this.form : null; }
  folder() {
    const { repo, limits, desk } = this.panel, all = spaces(), near = [...all.filter((s) => s.active), ...all].filter((s) => s.folder);
    if (!repo) return null;
    return near.find((s) => tail(s.folder) === repo.toLowerCase())?.folder ?? Object.values(desk?.leads ?? {}).find((l) => l.repo === repo && l.cwd)?.cwd
      ?? limits.find((l) => l.repo === repo)?.root.replace(/\/\.git$/, "") ?? near.find((s) => scopeRepo(s, [repo]) || tail(s.folder).startsWith(repo.toLowerCase() + "-"))?.folder ?? null;
  }

  start(cx) {
    const dir = this.folder();
    if (!dir) return;
    this.input.set_value(""); this.form = { step: "write", repo: this.panel.repo, dir, until: null, note: null };
    this.panel.tab = "stream"; this.panel.scopeOpen = false; this.panel.search.set_value(""); cx.notify();
  }
  close(cx) { this.form = null; cx.notify(); }
  problem() {
    const text = limitText(this.input.value());
    if (!text) return null;
    if (text.length > LIMIT_CHARS) return tr("At most {0} characters. This is {1}.", LIMIT_CHARS, text.length);
    if (limitProblem(text)) return tr("It holds invisible characters. Type it again.");
    const held = this.panel.limits.filter((l) => l.repo === this.panel.repo && !over(l, Date.now()));
    if (held.some((l) => l.text === text)) return tr("This limit is already in force.");
    return held.length >= LIMITS_MOST ? tr("This repo already has {0} limits, the most there can be. Drop one first.", held.length) : null;
  }
  ready() { const text = limitText(this.input.value()); return Boolean(text) && text !== "-" && !this.problem(); }
  next(cx) {
    const f = this.open();
    if (f?.step !== "write" || !this.ready()) return;
    Object.assign(f, { step: "add", text: limitText(this.input.value()), since: Date.now(), note: null }); cx.notify();
  }
  ask(l, cx) { this.form = { step: "drop", repo: this.panel.repo, id: l.id, text: l.text, since: Date.now(), note: null }; cx.notify(); }
  back(cx) { if (this.form?.busy) return; if (this.form?.step === "add") Object.assign(this.form, { step: "write", note: null }); else this.form = null; cx.notify(); }

  confirm(e, cx) {
    const f = this.open();
    if (!f || (f.step !== "add" && f.step !== "drop") || f.busy || e?.click_count > 1 || Date.now() - f.since < SETTLE_MS) return;
    f.busy = true; f.note = null; cx.notify();
    const args = f.step === "drop" ? ["limit", "drop", f.id] : ["limit", "add", "--dir", f.dir, "--repo", f.repo, ...(f.until ? ["--until", f.until] : []), "--", f.text];
    cx.spawn(async (cx) => {
      const r = await this.panel.feed(args).catch((err) => ({ code: 1, stderr: String(err?.message ?? err) }));
      f.busy = false; f.since = Date.now();
      if (r.code !== 0) f.note = tr("Not changed: {0}", firstLine(String(r.stderr || r.stdout || tr("exit {0}", r.code)).replace(/^feed: /, "")));
      else {
        if (this.form === f) this.form = null;
        this.panel.toast(true, f.step === "drop" ? tr("Limit dropped") : tr("Limit in force"));
        if (f.step === "drop") this.panel.limits = this.panel.limits.filter((l) => l.id !== f.id);
        this.panel.dirty = true;
      }
      cx.notify();
    });
  }

  entry() {
    const p = this.panel;
    return p.repo ? p.quiet("limit-new", tr("Add a temporary limit"), (cx) => this.start(cx), { off: !this.folder() }).when(!this.folder(), (el) => el.tooltip(tr("Open this project's folder in the sidebar first"))) : null;
  }
  said(text) { return text ? D.words(div().id("limit-note").w_full().px(SPACE.s1), look()).text_color(look().blocked).child(text) : null; }
  box(id) { const c = look(); return v_flex().id(id).w_full().p(SPACE.s2).gap(SPACE.s2).rounded(RADIUS.m).bg(c.raised).on_click(stopOnly); }
  sure(f) {
    const c = look(), p = this.panel, sub = { round: inner(CARD.inset + RADIUS.s, CARD.inset) }, add = f.step === "add", line = (text, ink) => D.words(div().w_full().px(SPACE.s1), c).text_color(ink).child(text), note = this.said(f.note);
    const box = this.box("limit-sure").child(line(add ? tr("Once confirmed, this limit takes effect right away: for the Lead and for every new worker.") : tr("Once confirmed, this limit ends right away: the Lead and new workers no longer get it."), c.foreground));
    if (add) box.child(line(f.text, c.foreground).font_semibold()).child(line(f.until ? tr("Ends after {0}", tr(SPANS.find(([k]) => k === f.until)[1])) : tr("No end: it holds until you drop it"), c.muted)).child(line(tr("Folder: {0}", f.dir), c.muted));
    return box.when(Boolean(note), (el) => el.child(note)).child(h_flex().w_full().gap(SPACE.s2)
      .child(p.wide("limit-yes", f.busy ? tr("Saving…") : add ? tr("Confirm limit") : tr("Confirm drop"), (cx, e) => this.confirm(e, cx), { kind: "dan", off: f.busy, ...sub }))
      .child(p.wide("limit-no", tr("Go back"), (cx) => this.back(cx), { off: f.busy, ...sub })));
  }
  write(f) {
    const c = look(), p = this.panel, note = this.said(this.problem()), ready = this.ready();
    return this.box("limit-write")
      .child(D.field(h_flex().w_full(), c, { bad: Boolean(note) }).on_mouse_down("left", stopOnly).child(D.typing(Input.new(this.input), c)))
      .when(Boolean(note), (el) => el.child(note))
      .child(D.segments(h_flex().id("limit-until").role("radio_group").self_start(), c).children(SPANS.map(([k, label]) => D.segment(div().id("limit-until-" + (k ?? "none")).role("radio_button").aria_selected(f.until === k), c, f.until === k, { fn: (cx) => { f.until = k; cx.notify(); } }).child(tr(label)))))
      .child(h_flex().w_full().gap(SPACE.s2).child(p.wide("limit-next", tr("Next step"), (cx) => this.next(cx), { kind: "pri", off: !ready })).child(p.wide("limit-cancel", tr("Cancel"), (cx) => this.close(cx))));
  }
  row(l) {
    const c = look(), p = this.panel, about = [l.until ? tr("Until {0}", sayUntil(l.until) ?? l.until) : tr("No end"), p.repo === null ? l.repo : null].filter(Boolean).join(" · ");
    return h_flex().id("limit-" + l.id).w_full().px(SPACE.s2).py(SPACE.s1).gap(SPACE.s2).items_start()
      .child(v_flex().flex_1().min_w(0).child(D.words(div().w_full(), c).text_color(c.foreground).child(l.text)).child(D.small(div().w_full().whitespace_normal(), c).child(about)))
      .child(p.quiet("limit-drop-" + l.id, tr("Drop"), (cx) => this.ask(l, cx)));
  }

  render(now) {
    const list = this.here(now), f = this.open(), p = this.panel;
    if (!list.length && !f) return null;
    const all = p.openSections.has("limits"), shown = all ? list : list.slice(0, SHOWN), hidden = f?.step === "drop" ? list.filter((l) => l.id === f.id && !shown.includes(l)) : [];
    return v_flex().id("limits").w_full()
      .child(h_flex().w_full().items_end().child(p.groupHead("limits", tr("Temporary limits"), list.length)).child(div().flex_1()).when(!f && Boolean(this.folder()), (el) => el.child(p.quiet("limit-more", tr("Add"), (cx) => this.start(cx)).mr(SPACE.s2))))
      .when(f?.step === "write", (el) => el.child(this.write(f))).when(f?.step === "add", (el) => el.child(this.sure(f)))
      .children([...shown, ...hidden].map((l) => (f?.step === "drop" && f.id === l.id ? v_flex().w_full().child(D.words(div().w_full().px(SPACE.s2).py(SPACE.s1), look()).text_color(look().foreground).child(l.text)).child(this.sure(f)) : this.row(l))))
      .when(list.length > SHOWN, (el) => el.child(h_flex().w_full().child(p.quiet("limit-fold", all ? tr("Show less") : tr("Show {0} more", list.length - SHOWN), (cx) => p.toggleSection("limits", cx)))));
  }
}
