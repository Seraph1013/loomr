import * as D from "./core/design.js";
import { RADIUS, SPACE } from "./core/design.js";
import { InputState, Input } from "gpui-base";
import { div, v_flex, h_flex, look } from "./ui.js";
import { spaces } from "herdr";
import { firstLine, defaultScope } from "./core/view.js";
import { pathKey } from "./core/path.js";
import { held } from "./core/hold.js";
import { LIMITS_MOST, LIMIT_CHARS, limitProblem, limitText, over, sayUntil } from "./core/limits.js";
import { tr, live } from "./core/i18n.js";

const SETTLE_MS = 600, KEYS_MS = 60, LOOK_AGAIN_MS = 30_000, SHOWN = 3, SPANS = [[null, "No end"], ["1d", "1 day"], ["3d", "3 days"], ["7d", "7 days"]];
const stopOnly = (_e, cx) => cx.stop_propagation();
const nameOf = (dir) => String(dir ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const tail = (dir) => nameOf(dir).toLowerCase();
const folderOf = (l) => l.dir ?? l.root.replace(/\/\.git$/, "");

export class LimitsBlock {
  constructor(panel) {
    this.panel = panel; this.form = null; this.places = new Map(); this.looking = new Map();
    live(this, "input", () => InputState.new({ placeholder: tr("For example: leave the billing code alone") }), (i) => { i.on("change", (_e, cx) => { if (this.form) this.form.note = null; cx.notify(); }); i.on("submit", (_e, cx) => this.next(cx)); });
  }

  look(cx) {
    const { desk, threads } = this.panel, now = Date.now(), dirs = [...spaces().filter((s) => s.folder && !s.machine).map((s) => s.folder), ...Object.values(desk?.leads ?? {}).map((l) => l.cwd)].filter(Boolean);
    if (!this.panel.loaded || !threads) return;
    for (const dir of dirs) {
      const key = pathKey(dir), had = this.places.get(key);
      if (held(this.looking.get(key), now) || (had && (had.root || now - had.at < LOOK_AGAIN_MS))) continue;
      this.looking.set(key, now);
      cx.spawn(async (cx) => {
        let found = null;
        try { const r = await this.panel.feed(["limit", "--dir", dir, "--json"]); if (r.code === 0) found = JSON.parse(r.stdout); } catch {}
        this.looking.delete(key); this.places.set(key, { root: found?.root ?? null, dir: found?.dir ?? dir, at: Date.now() }); cx.notify();
      });
    }
  }
  target() {
    const { repo, threads, limits, desk } = this.panel, all = spaces().filter((s) => s.folder && !s.machine), open = all.find((s) => s.active), at = (dir) => this.places.get(pathKey(dir));
    const fits = (s) => [s.folder, at(s.folder)?.dir].some((d) => tail(d) === repo.toLowerCase()) || defaultScope(s, threads) === repo;
    if (open && (!repo || fits(open))) { const p = at(open.folder); return p?.root ? p : null; }
    if (!repo) return null;
    const seen = [...all.filter(fits).map((s) => at(s.folder)), ...Object.values(desk?.leads ?? {}).filter((l) => l.repo === repo && l.cwd).map((l) => at(l.cwd))];
    if (seen.includes(undefined)) return null;
    const roots = new Map([...seen, ...limits.filter((l) => l.repo === repo)].filter((p) => p.root).map((p) => [p.root, { root: p.root, dir: folderOf(p) }]));
    return roots.size === 1 ? [...roots.values()][0] : null;
  }
  here(now) { const { limits, repo } = this.panel, to = repo ? this.target() : null; return limits.filter((l) => !over(l, now) && (!repo || (to ? l.root === to.root : l.repo === repo))); }
  place() { return this.panel.repo + "|" + (spaces().find((s) => s.active)?.id ?? ""); }
  open() { return this.form && this.form.place === this.place() ? this.form : null; }
  sync() {
    const f = this.form;
    if (!f || f.busy || f.place === this.place()) return;
    this.form = null;
    if (f.step !== "drop" && limitText(this.input.value())) this.panel.toast(false, tr("You went to another project, so the limit you were writing for {0} was not added.", f.repo));
  }
  keys(cx) { cx.timer?.after?.(KEYS_MS, () => { if (this.open()?.step === "write") this.input.focus(); }); }

  start(cx) {
    const to = this.target();
    if (!to) return;
    this.panel.search.set_value(""); this.input.set_value(""); this.form = { step: "write", place: this.place(), repo: this.panel.repo ?? nameOf(to.dir), dir: to.dir, root: to.root, until: null, note: null };
    this.panel.tab = "stream"; this.panel.scopeOpen = false; this.keys(cx); cx.notify();
  }
  close(cx) { this.form = null; cx.notify(); }
  problem() {
    const text = limitText(this.input.value());
    if (!text) return null;
    if (text.length > LIMIT_CHARS) return tr("At most {0} characters. This is {1}.", LIMIT_CHARS, text.length);
    if (limitProblem(text)) return tr("It holds invisible characters. Type it again.");
    const held = this.panel.limits.filter((l) => l.root === this.form?.root && !over(l, Date.now()));
    if (held.some((l) => l.text === text)) return tr("This limit is already in force.");
    return held.length >= LIMITS_MOST ? tr("This repo already has {0} limits, the most there can be. Drop one first.", held.length) : null;
  }
  ready() { const text = limitText(this.input.value()); return Boolean(text) && text !== "-" && !this.problem(); }
  next(cx) {
    const f = this.open();
    if (f?.step !== "write" || !this.ready()) return;
    Object.assign(f, { step: "add", text: limitText(this.input.value()), since: Date.now(), note: null }); cx.notify();
  }
  ask(l, cx) { this.form = { step: "drop", place: this.place(), repo: l.repo, dir: folderOf(l), id: l.id, text: l.text, since: Date.now(), note: null }; cx.notify(); }
  back(cx) { if (this.form?.busy) return; if (this.form?.step === "add") { Object.assign(this.form, { step: "write", note: null }); this.keys(cx); } else this.form = null; cx.notify(); }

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
    const p = this.panel, to = this.target();
    return p.repo || to ? p.quiet("limit-new", "", (cx) => this.start(cx), { off: !to }).child(p.icon("plus")).child(p.repo ? tr("Add a temporary limit") : tr("Add a temporary limit to {0}", nameOf(to.dir))).when(!to, (el) => el.tooltip(tr("Open this project's workspace in the sidebar first"))) : null;
  }
  said(text) { return text ? D.words(div().id("limit-note").w_full().px(SPACE.s1), look()).text_color(look().blocked).child(text) : null; }
  box(id) { const c = look(); return v_flex().id(id).w_full().p(SPACE.s2).gap(SPACE.s2).rounded(RADIUS.m).bg(c.raised).on_click(stopOnly); }
  sure(f) {
    const c = look(), p = this.panel, add = f.step === "add", line = (text, ink) => D.words(div().w_full().px(SPACE.s1), c).text_color(ink).child(text), note = this.said(f.note);
    const box = this.box("limit-sure").child(line(add ? tr("Once confirmed, this limit takes effect right away: for the Lead and for every new worker.") : tr("Once confirmed, this limit ends right away: the Lead and new workers no longer get it."), c.foreground));
    if (add) box.child(line(f.text, c.foreground).font_semibold()).child(line(f.until ? tr("Ends after {0}", tr(SPANS.find(([k]) => k === f.until)[1])) : tr("No end: it holds until you drop it"), c.muted));
    box.child(line(tr("Folder: {0}", f.dir), c.muted));
    return box.when(Boolean(note), (el) => el.child(note)).child(h_flex().w_full().gap(SPACE.s2)
      .child(p.wide("limit-yes", f.busy ? tr("Saving…") : add ? tr("Confirm limit") : tr("Confirm drop"), (cx, e) => this.confirm(e, cx), { kind: "dan", off: f.busy }))
      .child(p.wide("limit-no", tr("Go back"), (cx) => this.back(cx), { off: f.busy })));
  }
  write(f) {
    const c = look(), p = this.panel, note = this.said(this.problem()), ready = this.ready();
    return this.box("limit-write")
      .child(D.small(div().w_full().whitespace_normal().px(SPACE.s1), c).child(tr("Folder: {0}", f.dir)))
      .child(D.field(h_flex().w_full(), c, { bad: Boolean(note) }).on_mouse_down("left", stopOnly).child(D.typing(Input.new(this.input), c)))
      .when(Boolean(note), (el) => el.child(note))
      .child(D.segments(h_flex().id("limit-until").role("radio_group").self_start(), c).children(SPANS.map(([k, label]) => D.segment(div().id("limit-until-" + (k ?? "none")).role("radio_button").aria_selected(f.until === k), c, f.until === k, { fn: (cx) => { f.until = k; cx.notify(); } }).child(tr(label)))))
      .child(h_flex().w_full().gap(SPACE.s2).child(p.wide("limit-next", tr("Next step"), (cx) => this.next(cx), { kind: "pri", off: !ready })).child(p.wide("limit-cancel", tr("Cancel"), (cx) => this.close(cx))));
  }
  row(l, named) {
    const c = look(), p = this.panel, about = [l.until ? tr("Until {0}", sayUntil(l.until) ?? l.until) : tr("No end"), named ? folderOf(l) : null].filter(Boolean).join(" · ");
    return h_flex().id("limit-" + l.id).w_full().px(SPACE.s2).py(SPACE.s1).gap(SPACE.s2).items_start()
      .child(v_flex().flex_1().min_w(0).child(D.words(div().w_full(), c).text_color(c.foreground).child(l.text)).child(D.small(div().w_full().whitespace_normal(), c).child(about)))
      .child(p.quiet("limit-drop-" + l.id, tr("Drop"), (cx) => this.ask(l, cx)));
  }

  render(now) {
    const list = this.here(now), f = this.open(), p = this.panel, to = this.target(), named = !p.repo || !to;
    if (!list.length && !f) return null;
    const all = p.openSections.has("limits"), shown = all ? list : list.slice(0, SHOWN), hidden = f?.step === "drop" ? list.filter((l) => l.id === f.id && !shown.includes(l)) : [];
    return v_flex().id("limits").w_full()
      .child(h_flex().w_full().items_end().child(p.groupHead("limits", tr("Temporary limits"), list.length)).child(div().flex_1()).when(!f && Boolean(to), (el) => el.child(p.quiet("limit-more", tr("Add"), (cx) => this.start(cx)).mr(SPACE.s2))))
      .when(f?.step === "write", (el) => el.child(this.write(f))).when(f?.step === "add", (el) => el.child(this.sure(f)))
      .children([...shown, ...hidden].map((l) => (f?.step === "drop" && f.id === l.id ? v_flex().w_full().child(D.words(div().w_full().px(SPACE.s2).py(SPACE.s1), look()).text_color(look().foreground).child(l.text)).child(this.sure(f)) : this.row(l, named))))
      .when(list.length > SHOWN, (el) => el.child(h_flex().w_full().child(p.quiet("limit-fold", all ? tr("Show less") : tr("Show {0} more", list.length - SHOWN), (cx) => p.toggleSection("limits", cx)))));
  }
}
