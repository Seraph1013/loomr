import * as D from "./core/design.js";
import { CARD, RADIUS, SPACE, TYPE } from "./core/design.js";
import { div, v_flex, h_flex, host } from "./ui.js";
import { custom, inner } from "./custom.js";
import { shared, setShared } from "herdr";
import { KEY_REMOVE } from "./state.js";
import * as sidecar from "./sidecar.js";
import { tr } from "./core/i18n.js";

const REMOTE = new Set(["remote_helper_missing", "remote_helper_outdated", "remote_helper_unsupported", "remote_failed", "bad_terminal"]);
export const isRemoteProblem = (err) => REMOTE.has(err?.code);
export const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

export class HelperUI {
  constructor() {
    this.state = new Map();
    this.removing = null;
    this.asked = null;
  }

  changed() {
    const m = shared(KEY_REMOVE) ?? null;
    if (m === this.asked) return false;
    this.asked = m;
    if (m) this.removing = null;
    return true;
  }

  button(t, id, label, kind, action) { return D.button(div().id(id), t, { kind: { primary: "pri", danger: "dan" }[kind] ?? "sec", round: inner(CARD.round, CARD.inset), fn: action }).child(label); }

  box(t, id) { return D.plate(D.card(v_flex().id(id), t), host, id, { k: custom().style.radius, fill: t.background, line: t.border }).max_w(620); }

  problem(t, err, at, refresh) {
    const machine = err.install?.machine ?? at ?? tr("that machine");
    const small = (text) => div().max_w(560).text_size(TYPE.meta.size).text_color(t.dim).child(text || "");
    const wrap = (...kids) => v_flex().size_full().items_center().justify_center().gap(SPACE.s2).px(SPACE.s8).children(kids.filter(Boolean));
    const say = (text) => div().text_size(TYPE.ui.size).text_color(t.foreground).child(text);
    switch (err.code) {
      case "remote_helper_unsupported": return wrap(say(tr("The Flockbook helper cannot run on {0} yet (Linux and macOS only).", machine)), small(err.message));
      case "remote_failed": return wrap(say(tr("The other machine did not answer. Trying again.")), small(err.message));
      case "bad_terminal": return wrap(say(tr("This is not a terminal address Flockbook can read.")), small(err.message));
    }
    const other = err.code === "remote_helper_outdated" ? err.remote?.sidecar : null;
    const why = other ? tr("The helper on {0} is another version ({1}).", machine, other) : tr("{0} has no Flockbook helper yet, so the chat cannot read its agents.", machine);
    if (!err.install) return wrap(say(why), say(tr("This Flockbook has no helper for that machine. Install the Flockbook release that includes it.")), small(err.message));
    const i = err.install, s = this.state.get(i.machine);
    if (s?.step === "cancelled") return wrap(say(why), small(tr("Not installed. The chat for this machine stays off.")),
      this.button(t, "helper-again", tr("Install…"), "plain", (cx) => { this.state.delete(i.machine); cx.notify(); }));
    const row = (k, v) => h_flex().px(SPACE.s2).gap(SPACE.s2).items_start().text_size(TYPE.meta.size)
      .child(div().w(76).flex_none().text_color(t.muted).child(k))
      .child(div().flex_1().min_w(0).text_color(t.foreground).child(v));
    const card = this.box(t, "helper-card")
      .child(D.title(div().px(SPACE.s2).pt(SPACE.s2), t).child(tr("Install the Flockbook helper on {0}?", i.machine)))
      .child(D.words(div().px(SPACE.s2), t).child(other ? tr("{0} This puts the version of this Flockbook beside it.", why) : why))
      .when(i.source === "dev", (el) => el.child(div().id("helper-dev").px(SPACE.s2).py(SPACE.s1).rounded(RADIUS.s).bg(t.selected).text_color(t.foreground)
        .text_size(TYPE.meta.size).font_semibold().child(tr("Development source (FLOCKBOOK_REMOTE_HELPERS), not a release file"))))
      .child(row(tr("Machine"), i.machine))
      .child(row(tr("Path"), i.path))
      .child(row(tr("Size"), mb(i.bytes)))
      .child(row(tr("Platform"), i.target))
      .child(row("SHA-256", i.sha256));
    if (s?.step === "busy") card.child(D.words(div().px(SPACE.s2), t).child(tr("Installing on {0}…", i.machine)));
    else {
      if (s?.step === "failed") card.child(div().id("helper-note").px(SPACE.s2).text_size(TYPE.ui.size).text_color(t.foreground).child(tr("Nothing was installed. {0}", s.message)));
      card.child(h_flex().gap(SPACE.s2).justify_end()
        .child(this.button(t, "helper-cancel", tr("Cancel"), "plain", (cx) => { this.state.set(i.machine, { step: "cancelled" }); cx.notify(); }))
        .child(this.button(t, "helper-install", tr("Install"), "primary", (cx) => this.install(cx, i, refresh))));
    }
    return wrap(card);
  }

  install(cx, i, refresh) {
    this.state.set(i.machine, { step: "busy" }); cx.notify();
    return cx.spawn(async (cx) => {
      const r = await sidecar.installHelper(i.machine, i.sha256);
      const done = r.lines.find((l) => l.type === "installed");
      if (r.error || !done) this.state.set(i.machine, { step: "failed", message: r.error?.message ?? tr("The helper did not say it was installed.") });
      else { this.state.delete(i.machine); await refresh(cx); }
      cx.notify();
    });
  }

  removeCard(t, refresh) {
    const m = this.asked;
    const r = this.removing;
    if (!m && !r) return null;
    const card = this.box(t, "helper-remove-card");
    if (r?.step === "done") return card.child(div().px(SPACE.s2).text_size(TYPE.ui.size).text_color(t.foreground).child(tr("Removed the Flockbook helper from {0}.", r.machine)))
      .child(h_flex().justify_end().child(this.button(t, "helper-ok", tr("OK"), "plain", (cx) => { this.removing = null; cx.notify(); })));
    const machine = m ?? r.machine;
    card.child(D.title(div().px(SPACE.s2).pt(SPACE.s2), t).child(tr("Remove the Flockbook helper from {0}?", machine)))
      .child(D.words(div().px(SPACE.s2), t).child(tr("This deletes ~/.local/share/flockbook/helper on {0}. The chat for its agents stops until you install it again.", machine)));
    if (r?.step === "busy") return card.child(D.words(div().px(SPACE.s2), t).child(tr("Removing from {0}…", machine)));
    if (r?.step === "failed") card.child(D.words(div().px(SPACE.s2), t).text_color(t.foreground).child(r.message));
    return card.child(h_flex().gap(SPACE.s2).justify_end()
      .child(this.button(t, "helper-keep", tr("Keep"), "plain", (cx) => { this.removing = null; setShared(KEY_REMOVE, null); this.asked = null; cx.notify(); }))
      .child(this.button(t, "helper-remove", tr("Remove"), "danger", (cx) => this.remove(cx, machine, refresh))));
  }

  remove(cx, machine, refresh) {
    this.removing = { machine, step: "busy" }; cx.notify();
    return cx.spawn(async (cx) => {
      const r = await sidecar.removeHelper(machine);
      setShared(KEY_REMOVE, null); this.asked = null;
      this.removing = r.error ? { machine, step: "failed", message: r.error.message } : { machine, step: "done" };
      await refresh(cx);
      cx.notify();
    });
  }
}
