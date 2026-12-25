import * as D from "./core/design.js";
import { DIALOG, ICON_SIZE, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { Input, InputState } from "gpui-base";
import { exec, home, pickFolder, props, closeOverlay, run, shared, setShared } from "herdr";
import { div, h_flex, host, v_flex } from "./ui.js";
import { custom, inner } from "./custom.js";
import { NEW_LEAD_W } from "./buttons.js";
import { WorkerEngine, CLAUDE_MODEL } from "./engine.js";
import { theme } from "./paper.js";
import { icon } from "./state.js";
import { startLead } from "./starts.js";
import { loomrBin, onWindows } from "./desk.js";
import { sameFolder } from "./core/gate.js";
import { modelOwner, listedHere, narrow, BOXED_WORKERS, ENGINE_NAMES as NAMES } from "./core/models.js";
import { tr } from "./core/i18n.js";
import { held } from "./core/hold.js";

const KEY_MODELS = "loomr.models", ENGINES = ["claude", "codex", "agy", "pi"], engines = () => (onWindows() ? [...ENGINES, "droid"] : ENGINES);
const MOST = 14, FRESH_MS = 10 * 60_000;
const said = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };

export class NewLead {
  constructor(cx) {
    const p = props() ?? {};
    this.overlay = p.overlay ?? null; this.space = p.space ?? null;
    this.folder = p.folder && !sameFolder(p.folder, home()) ? p.folder : null;
    this.agent = null; this.found = shared(KEY_MODELS) ?? null; this.config = null;
    this.why = []; this.busy = null; this.failed = null; this.more = false; this.listed = false; this.engine = new WorkerEngine();
    this.model = InputState.new({ placeholder: tr("Type a model name") });
    this.model.on("change", (_e, cx) => { this.why = []; cx.notify(); });
    this.name = InputState.new({ placeholder: tr("What the sidebar calls it") });
    if (this.found) this.choose();
    cx?.spawn?.((cx) => this.load(cx));
  }

  async load(cx) {
    const bin = loomrBin(home());
    const ask = async (args, timeout) => { try { return said(await exec(bin, args, { timeout })); } catch { return null; } };
    this.config = await ask(["config", "--json"], 8000);
    if (!this.config) { this.failed = tr("loomr was not found at {0}. Run Loomr's installer again.", bin); cx.notify(); return; }
    if (!this.found) this.found = { installed: this.config.installed ?? [], models: null, sources: {} };
    this.choose(); cx.notify();
    if (this.found.models && Date.now() - (this.found.at ?? 0) < FRESH_MS) return;
    const fresh = await ask(["lead", "models", "--json"], 20_000);
    if (fresh) { this.found = { installed: fresh.installed, models: fresh.models, sources: fresh.sources, at: Date.now() }; setShared(KEY_MODELS, this.found); }
    else if (!this.found.models) this.found = { ...this.found, models: {} };
    cx.notify();
  }

  installed(a) { return this.found?.installed?.includes(a) ?? false; }
  choose() {
    if (this.picked && this.installed(this.agent)) return;
    const wanted = this.config?.lead?.agent;
    this.agent = this.installed(wanted) ? wanted : engines().find((a) => this.installed(a)) ?? null;
    if (this.agent && this.agent === wanted && this.config.lead.model && !this.model.value()) this.model.set_value(this.config.lead.model);
  }
  pickAgent(a, cx) {
    if (a === this.agent || !this.installed(a)) return;
    this.agent = a; this.picked = true; this.why = [];
    this.model.set_value(a === this.config?.lead?.agent ? this.config.lead.model ?? "" : "");
    cx.notify();
  }
  list() { const m = this.found?.models?.[this.agent]; return m && listedHere(this.found.sources?.[this.agent]) ? m : m ? [] : null; }

  warnings() {
    const out = [], a = this.agent, model = this.model.value().trim(), list = this.list();
    if (!a) return out;
    const owner = modelOwner(a, model);
    if (owner) out.push({ bad: true, text: tr("\"{0}\" is a {1} model; {2} cannot use it. Pick another model, or switch the engine to {1}.", model, NAMES[owner], NAMES[a]) });
    else if (model && list?.length && !list.includes(model) && a !== "claude") out.push({ bad: a === "droid", text: tr("\"{0}\" is not in {1}'s list. It may refuse to start or use another model.", model, NAMES[a]) });
    if (onWindows()) {
      const w = this.config?.worker?.agent;
      if (w && !BOXED_WORKERS.includes(w)) out.push({ worker: true, text: tr("Workers now run on {0}, which cannot run isolated on Windows: dispatching will be refused.", NAMES[w] ?? w) });
      else if (!BOXED_WORKERS.includes(a)) out.push({ text: tr("As a Lead, {0} works here. As a worker it cannot run isolated on Windows, so Loomr refuses to dispatch to it.", NAMES[a]) });
    }
    return out;
  }

  sayProblem(p) {
    if (p.code === "engine") return tr("{0} is not installed, or is not on PATH.", NAMES[p.agent] ?? p.agent);
    if (p.code === "folder") return tr("The folder does not exist: {0}", p.folder);
    if (p.code === "guard") return /not been told to trust/.test(p.why) ? tr("{0} has not trusted Loomr's guard hook yet, so nothing would stop this Lead from editing code. Open it once and accept the hook, then start again.", NAMES[this.agent])
      : /guard install/.test(p.why) ? tr("Loomr's guard hook is not set up for {0}. Run loomr guard install in a terminal, then start again.", NAMES[this.agent]) : tr("This Lead's guard is not working, so it was not started: {0}", p.why);
    if (p.code === "model") return tr("\"{0}\" is a {1} model; {2} cannot use it. Pick another model, or switch the engine to {1}.", p.model, NAMES[p.owner], NAMES[p.agent]);
    if (p.code === "unlisted") return tr("Droid does not list the model \"{0}\". It would quietly run another one, so the Lead was not started. Pick a model from the list.", p.model);
    if (p.code === "live") return tr("This repo already has a live Lead ({0}). This starts another one beside it.", p.terminals.join(", "));
    return p.code;
  }

  openEngine() {
    run("terminal.open", { argv: [this.agent], folder: this.folder, place: "tab" });
    if (this.overlay) closeOverlay(this.overlay);
  }

  async browse(cx) {
    let f = null;
    try { f = await pickFolder({ prompt: tr("Choose") }); } catch { }
    if (f) { this.folder = f; this.why = []; }
    cx.notify();
  }

  async start(cx) {
    if (held(this.busy, Date.now())) return;
    if (!this.folder) { this.why = [{ code: "no-folder" }]; cx.notify(); return; }
    if (!this.agent || this.warnings().some((w) => w.bad)) return;
    const model = this.model.value().trim(), name = this.name.value().trim(), asked = this.why.some((p) => p.code === "live");
    this.busy = Date.now(); cx.notify();
    let r = null;
    try { r = said(await exec(loomrBin(home()), ["lead", "--check", "--json", "--agent", this.agent, "--model", model, "--dir", this.folder], { timeout: 30_000 })); } catch { }
    this.busy = null;
    this.why = r?.problems ?? [];
    if (!r) this.failed = tr("loomr did not answer");
    if (!r?.ok || (this.why.length && !asked)) { cx.notify(); return; }
    startLead({ folder: this.folder, agent: this.agent, model, name, space: this.space });
    if (this.overlay) closeOverlay(this.overlay);
  }

  render(_cx) {
    const t = theme(), a = this.agent, close = () => { if (this.overlay) closeOverlay(this.overlay); };
    const pill = (id, label, on, fn, off = false) => D.button(div().id(id), t, { kind: on ? "sec" : "ghost", off, fn }).when(on, (el) => el.font_semibold()).child(label);
    const part = (label, ...kids) => v_flex().w_full().gap(SPACE.s2).child(div().text_size(TYPE.ui.size).line_height(TYPE.ui.line).font_medium().text_color(t.foreground).child(label)).children(kids.filter(Boolean));
    const small = (text) => D.small(div().w_full().whitespace_normal(), t).child(text), chevron = (open) => svg(icon(open ? "chevron-up" : "chevron-down")).size(ICON_SIZE).flex_none();
    const note = (id, text, bad, body = null) => D.notice(h_flex().id(id), t).items_center().child(D.dot(div(), bad ? t.blocked : t.dim)).child(div().flex_1().min_w(0).whitespace_normal().child(text)).when(Boolean(body), (el) => el.child(body));
    const list = this.list(), typed = this.model.value().trim(), named = this.name.value().trim(), { shown, rest } = narrow(list ?? [], this.listed === "all" ? "" : typed, MOST), source = this.found?.sources?.[a];
    const take = (m) => (cx) => { this.model.set_value(m); this.why = []; this.listed = false; cx.notify(); };
    const engines_ = part(tr("Engine"), this.found ? h_flex().w_full().gap(SPACE.s1).flex_wrap().children(engines().map((e) => pill(`lead-engine-${e}`, this.installed(e) ? NAMES[e] : `${NAMES[e]} · ${tr("Not installed")}`, a === e, (cx) => this.pickAgent(e, cx), !this.installed(e)))) : small(tr("Finding the engines on this computer…")),
      this.found && !a ? small(tr("No engine was found on this computer. Install Claude Code, Codex, Antigravity, Pi or Droid first.")) : null);
    const models = part(tr("Model"), D.field(h_flex().id("lead-model").w_full(), t).pr(SPACE.s1 - NUDGE.hair).child(D.typing(Input.new(this.model), t))
      .child(D.button(div().id("lead-model-list").tooltip(tr("Show the models")), t, { kind: "ghost", small: true, icon: true, off: !list?.length, fn: (cx) => { this.listed = this.listed ? false : "all"; cx.notify(); } }).child(chevron(this.listed))),
      this.listed && list?.length ? v_flex().id("lead-models").w_full().max_h(5 * D.MENU.row).overflow_y_scrollbar().p(D.MENU.pad).rounded(RADIUS.l).border(1).border_color(t.border).children([["", tr("The engine's own default")], ...shown.map((m) => [m, m])].map(([m, label]) =>
        D.menuItem(h_flex().id(`lead-model-${m || "default"}`).flex_none(), t, { round: inner(RADIUS.l, D.MENU.pad), fn: take(m) }).child(div().flex_1().min_w(0).truncate().child(label)).when(typed === m, (el) => el.child(svg(icon("check")).size(ICON_SIZE))))) : null,
      small(!a ? "" : list === null ? tr("Reading {0}'s models…", NAMES[a]) : !list.length ? tr("{0} does not list its models here. Type a name, or leave it empty for its default.", NAMES[a])
        : [tr("Empty: the engine's own default"), tr("From {0}", source), this.listed && rest ? tr("{0} other models. Type to narrow the list.", rest) : null].filter(Boolean).join(" · ")));
    const said = this.warnings().filter((w) => w.bad || this.more), busy = held(this.busy, Date.now()), again = this.why.length > 0 && this.why.every((p) => p.code === "live"), off = busy || !a || said.some((w) => w.bad);
    const notes = [...(this.failed ? [note("lead-failed", this.failed, true)] : []),
      ...said.map((w, i) => note(`lead-warn-${i}`, this.engine.why && w.worker ? this.engine.why : w.text, w.bad, w.worker ? D.button(div().id("lead-worker-claude").tooltip(tr("Claude uses your Claude quota.")), t, { off: this.engine.running(), fn: (cx) => cx.spawn(async (cx) => { await this.engine.toClaude(cx); await this.load(cx); }) }).child(tr("Use Claude ({0})", CLAUDE_MODEL)) : null)),
      ...this.why.map((p, i) => note(`lead-why-${i}`, p.code === "no-folder" ? tr("Choose the project folder first.") : this.sayProblem(p), p.code !== "live")),
      ...(this.why.some((p) => p.code === "guard" && /not been told to trust/.test(p.why)) ? [h_flex().child(pill("lead-open-engine", tr("Open {0}", NAMES[a]), true, () => this.openEngine()))] : [])];
    const brief = [typed || tr("its own default model"), named || tr("named after the folder")].join(" · ");
    const summary = h_flex().id("lead-brief").w_full().pl(SPACE.s4).pr(SPACE.s2).py(SPACE.s2).gap(SPACE.s2).items_center().rounded(RADIUS.l).bg(t.raised)
      .child(h_flex().flex_1().min_w(0).gap(SPACE.s1).text_size(TYPE.ui.size).line_height(TYPE.ui.line).child(div().flex_none().font_medium().text_color(t.foreground).child(a ? NAMES[a] : this.found ? tr("No engine") : tr("Looking…"))).child(div().min_w(0).truncate().text_color(t.muted).child(`· ${brief}`)))
      .child(D.button(h_flex().id("lead-more"), t, { kind: "ghost", fn: (cx) => { this.more = true; cx.notify(); } }).child(tr("Change")).child(chevron(false)));
    const box = D.plate(v_flex().id("new-lead").w(NEW_LEAD_W).max_h_full().min_h(0), host, "new-lead", { round: DIALOG.round, k: custom().style.radius, fill: t.float, line: t.border }).shadow_lg()
      .child(h_flex().w_full().flex_none().pl(DIALOG.pad).pr(SPACE.s4).pt(DIALOG.pad).pb(SPACE.s2).items_center()
        .child(div().flex_1().min_w(0).text_size(TYPE.page.size).line_height(TYPE.page.line).font_semibold().text_color(t.foreground).child(tr("New Lead")))
        .child(D.button(div().id("new-lead-close").tooltip(tr("Close")), t, { kind: "ghost", icon: true, fn: close }).child(svg(icon("close")).size(ICON_SIZE))))
      .child(v_flex().id("new-lead-body").min_h(0).w_full().overflow_y_scrollbar().px(DIALOG.pad).py(SPACE.s2).gap(SPACE.s4)
        .child(part(tr("Project folder"), h_flex().w_full().gap(SPACE.s2).items_center()
          .child(D.field(h_flex().id("lead-folder").flex_1().min_w(0), t).tooltip(this.folder ?? "").child(svg(icon("folder")).size(ICON_SIZE).flex_none()).child(div().flex_1().min_w(0).truncate().text_color(this.folder ? t.foreground : t.dim).child(this.folder ?? tr("No folder chosen yet"))))
          .child(pill("lead-browse", tr("Choose…"), true, (cx) => cx.spawn((cx) => this.browse(cx))))))
        .children(this.more ? [engines_, models, part(tr("Name (optional)"), D.field(h_flex().id("lead-name").w_full(), t).child(D.typing(Input.new(this.name), t)))] : [summary])
        .children(notes))
      .child(h_flex().w_full().flex_none().px(DIALOG.pad).pt(SPACE.s2).pb(DIALOG.pad).gap(SPACE.s2).justify_end()
        .child(pill("new-lead-cancel", tr("Cancel"), false, close))
        .child(D.button(div().id("new-lead-start"), t, { kind: "pri", off, fn: (cx) => cx.spawn((cx) => this.start(cx)) }).child(busy ? tr("Checking…") : again ? tr("Start anyway") : tr("Start"))));
    return v_flex().id("new-lead-place").size_full().p(DIALOG.pad).items_center().justify_center().child(box);
  }
}
