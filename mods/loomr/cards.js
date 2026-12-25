import * as D from "./core/design.js";
import { CARD, CLEAR, NUDGE, SPACE, TYPE } from "./core/design.js";
import { Textarea, TextareaState } from "gpui-base";
import { div, v_flex, h_flex, host } from "./ui.js";
import { custom, inner } from "./custom.js";
import { shared, setShared } from "herdr";
import { revealTerminal } from "./terminal.js";
import * as sidecar from "./sidecar.js";
import { elsewhere, sayElsewhere } from "./state.js";
import { AGENT_CHANGED, LAST_FAILED } from "./core/herd.js";
import { tr, trn } from "./core/i18n.js";
import { sayAsked } from "./core/asked.js";
import { CARD_TAKES, CHOICE_H, CHOICE_TAKES, LINE_H, PAGER_H, PARAM_ROWS, ROWS_WANTED, choiceText, commandPages, paramLines, roomFor, rowsOf } from "./core/command.js";
import { held } from "./core/hold.js";

export const CARD_MS = 1500;
const KEY_FULL = "flockbook.card.full";

export function wanted(agent, rows) {
  if (!agent) return false;
  if (agent.status === "blocked") return true;
  const last = (rows || []).filter((r) => r.k === "perm" || r.k === "question").at(-1);
  return Boolean(last && (last.perm?.state === "pending" || last.question?.state === "pending"));
}

const answerItem = (q, picks, others, i, otherWins) => {
  const other = (others.get(i) ?? "").trim();
  const p = otherWins && !q?.multi && other ? [] : [...(picks.get(i) ?? [])].sort((a, b) => a - b);
  return other ? { picks: p, other } : { picks: p };
};

export function answersFor(question, picks, others) {
  const qs = question?.questions ?? [];
  const otherWins = question?.agent === "claude";
  const out = [];
  for (let i = 0; i < qs.length; i++) {
    const item = answerItem(qs[i], picks, others, i, otherWins);
    if (!item.picks.length && !item.other) return null;
    out.push(item);
  }
  return out.length ? out : null;
}

export function draftFor(question, picks, others) {
  const qs = question?.questions ?? [];
  const otherWins = question?.agent === "claude";
  if (!qs.some((_q, i) => (picks.get(i)?.size ?? 0) > 0 || (others.get(i) ?? "").trim())) return null;
  return qs.map((q, i) => answerItem(q, picks, others, i, otherWins));
}

export const MAX_QUESTIONS = 4;

const answered = (en, qi) => Boolean(en.picks.get(qi)?.size || (en.others.get(qi) ?? "").trim());

export function digit(e) {
  const m = e?.modifiers ?? {};
  if (m.platform || m.cmd || m.control || m.alt) return null;
  return /^[1-9]$/.test(e?.key ?? "") ? Number(e.key) : null;
}

export class Cards {
  constructor(cx) {
    this.focus = cx?.focus_handle?.() ?? null;
    this.canFocus = () => true;
    this.byAgent = new Map();
    this.room = { w: 800, h: 700 };
    this.address = null;
    this.others = Array.from({ length: MAX_QUESTIONS }, (_v, qi) => {
      const input = TextareaState.new({ placeholder: tr("Or type your own answer"), rows: 1 });
      input.on("change", (_e, cx) => {
        const e = this.byAgent.get(this.address); if (!e) return;
        const was = Boolean((e.others.get(qi) ?? "").trim());
        e.others.set(qi, input.value());
        if (e.card?.kind === "question") e.at = 0;
        if (was !== Boolean(input.value().trim())) cx.notify();
      });
      return input;
    });
  }

  entry(address) {
    let e = this.byAgent.get(address);
    if (!e) { e = { card: null, at: 0, busy: false, sending: false, note: null, picks: new Map(), others: new Map() }; this.byAgent.set(address, e); }
    return e;
  }

  card(address) { return this.byAgent.get(address)?.card ?? null; }

  key(address) {
    const c = this.card(address);
    return c ? `${c.kind}:${c.command ?? c.title ?? c.questions?.[0]?.question ?? ""}` : "";
  }

  async poll(cx, address, want, force = false) {
    if (!address) return;
    const e = this.entry(address);
    if (!want) { if (e.card || e.note || e.failed) { e.card = null; e.note = null; e.failed = false; cx.notify(); } return; }
    if (held(e.busy, Date.now()) || held(e.sending, Date.now()) || (!force && Date.now() - e.at < CARD_MS)) return;
    const mine = e.busy = e.at = Date.now();
    try {
      const full = shared(KEY_FULL);
      const fromFull = full?.address === address && full.card?.kind === "question" && !full.card.unread && (!e.card || e.card.request === full.card.request) ? full.card : null;
      const kept = e.card?.kind === "question" && !e.card.unread && (fromFull || e.card.request?.startsWith("screen-")) ? e.card : fromFull;
      const qSrc = kept ?? (e.card?.kind === "question" ? e.card : null);
      const r = await sidecar.card(address, false, qSrc ? draftFor(qSrc.question, e.picks, e.others) : null, kept?.question ?? null);
      const line = r.error ? null : r.lines.find((l) => l.type === "card");
      let card = line && line.kind ? line : null;
      const failed = line ? line.failed === true : e.failed === true;
      if (failed !== (e.failed === true)) { e.failed = failed; cx.notify(); }
      if (card && kept && card.request === kept.request && card.unread > 0) card = kept;
      if (card && !card.unread && full?.address === address && full.card?.request === card.request) setShared(KEY_FULL, { address, card });
      const fresh = card && card.request !== e.card?.request;
      if (JSON.stringify(card) !== JSON.stringify(e.card)) {
        if (card?.request !== e.card?.request) { e.picks = new Map(); e.others = new Map(); e.note = null; e.step = 0; if (this.address === address) this.others.forEach((i) => i.set_value("")); }
        e.card = card; cx.notify();
      }
      if (fresh && address === this.shown && this.focus && this.canFocus()) this.focus.focus();
      if (!e.read) { e.read = true; cx.notify(); }
    } finally { if (e.busy === mine) e.busy = 0; }
  }

  async loadAll(cx, address) {
    const e = this.entry(address);
    if (held(e.sending, Date.now()) || !e.card?.unread) return;
    const mine = e.sending = Date.now(); e.note = null; cx.notify();
    try {
      const r = await sidecar.card(address, true);
      const line = r.error ? null : r.lines.find((l) => l.type === "card");
      if (line?.kind === "question" && line.request === e.card.request && !line.unread) { e.card = line; setShared(KEY_FULL, { address, card: line }); }
      else e.note = r.error?.message || tr("Could not read the other questions. Answer them in the agent's terminal.");
    } finally { if (e.sending === mine) e.sending = 0; cx.notify(); }
  }

  key_down(e, cx, address) {
    const en = this.byAgent.get(address), c = en?.card;
    if (!c || held(en.sending, Date.now())) return false;
    const n = digit(e);
    if (c.kind === "approval") {
      if (c.answered) return false;
      if (c.locked && (n === 1 || c.deny !== true)) return false;
      if (n === 1 && !this.reading(en).all) return false;
      if (n === 1 || n === 2) { cx.spawn((cx) => this.approve(cx, address, n === 1)); return true; }
      return false;
    }
    const qs = c.question?.questions ?? [];
    if (e?.key === "enter") {
      if (c.unread > 0) return false;
      const step = en.step ?? 0;
      if (step < qs.length - 1) {
        if (!answered(en, step)) return false;
        en.step = step + 1; cx.notify(); return true;
      }
      if (!c.blocked && answersFor(c.question, en.picks, en.others)) { cx.spawn((cx) => this.answer(cx, address)); return true; }
      return false;
    }
    if (n === null) return false;
    const qi = Math.min(en.step ?? 0, qs.length - 1);
    if (n - 1 === (qs[qi]?.options ?? []).length && this.others[qi]) { this.others[qi].focus?.(); return true; }
    if (!this.pick(en, qs, qi, n - 1)) return false;
    cx.notify();
    return true;
  }

  pick(en, qs, qi, oi) {
    const q = qs[qi];
    if (!q || oi >= (q.options ?? []).length) return false;
    const s = new Set(q.multi ? en.picks.get(qi) ?? [] : []);
    if (s.has(oi)) s.delete(oi); else s.add(oi);
    en.picks.set(qi, s);
    if (en.card?.kind === "question") en.at = 0;
    if (!q.multi && s.size && qi < qs.length - 1) en.step = qi + 1;
    return true;
  }

  async act(cx, address, run) {
    const e = this.entry(address);
    if (held(e.sending, Date.now()) || !e.card) return;
    if (elsewhere(address, this.onScreen)) return sayElsewhere();
    const mine = e.sending = Date.now(); e.note = null; cx.notify();
    const was = e.card.request;
    let note = null, changedNoMsg = false, changed = false;
    try {
      const r = await run(e.card);
      const done = r.lines.find((l) => l.type === "done");
      if (r.error) note = r.error.message;
      else if (done?.result === "sent") e.card = null;
      else if (sidecar.agentChanged(done)) note = sidecar.keysMayBeIn(done) ? done.message : tr(AGENT_CHANGED);
      else if (done?.result === "changed") { changed = true; changedNoMsg = !done?.message; note = sayAsked(done?.message, tr) || tr("It changed on screen. Here is what it shows now."); }
      else note = sayAsked(done?.message, tr) || tr("The keys did not go out.");
    } finally { if (e.sending === mine) e.sending = 0; }
    await this.poll(cx, address, true, true);
    if (changedNoMsg && !e.card) note = tr("The screen changed. Answer in the terminal.");
    else if (changed && e.card && e.card.request !== was) note = tr("It changed on screen. Here is what it shows now.");
    e.note = note;
    cx.notify();
  }

  approve(cx, address, allow) { if (allow && !this.reading(this.entry(address)).all) return; return this.act(cx, address, (c) => sidecar.approve(address, c.request, allow)); }

  answer(cx, address) {
    const e = this.entry(address);
    const answers = answersFor(e.card?.question, e.picks, e.others);
    if (!answers || !this.mayAnswer(e)) return;
    return this.act(cx, address, (c) => sidecar.answer(address, c.request, answers));
  }

  reading(e) {
    const c = e?.card, q = c?.kind === "question" ? c.question?.questions?.[0] : null, text = q ? q.command : c?.locked ? "" : c?.command;
    if (!text) return { pages: [], page: 0, all: true };
    const said = paramLines(q ? q.params : c.params, tr), cols = roomFor(this.room, 0).cols, tall = rowsOf(said, cols);
    const taken = q ? CHOICE_TAKES + q.options.reduce((n, o) => n + CHOICE_H + LINE_H * rowsOf([choiceText(o.label, text)], Math.floor(cols * 1.1)), 0) : CARD_TAKES;
    const whole = commandPages(text, { cols, rows: 1 }, tr).length * LINE_H + tall * LINE_H <= this.room.h - taken + PAGER_H, within = tall > PARAM_ROWS || (tall > 0 && !whole && roomFor(this.room, taken + tall * LINE_H).rows < ROWS_WANTED);
    const room = roomFor(this.room, taken + (within ? 0 : tall * LINE_H)), shape = `${c.request} ${room.cols}x${room.rows}`;
    if (e.shape !== shape) { if (!e.shape?.startsWith(c.request + " ")) e.saw = false; e.shape = shape; e.page = 0; }
    const pages = commandPages(within ? (commandPages(text, { cols: room.cols, rows: 1 }, tr).length < room.rows ? [text, "\u2500".repeat(12), ...said] : [...said, "\u2500".repeat(12), text]).join("\n") : text, room, tr);
    if (e.page >= pages.length - 1) e.saw = true;
    return { pages, page: Math.min(e.page, pages.length - 1), all: e.saw, within };
  }

  mayAnswer(e) {
    const q = e?.card?.question?.questions?.[0];
    return !q?.command || this.reading(e).all || [...(e.picks.get(0) ?? [])][0] === q.options.length - 1;
  }

  view(address, t, id = "card") {
    const e = this.byAgent.get(address);
    const c = e?.card;
    if (!c && !e?.note) return e?.failed ? div().id(`${id}-failed`).px(SPACE.s1).text_size(TYPE.ui.size).text_color(t.muted).child(tr(LAST_FAILED)) : null;
    const button = (bid, label, primary, action, off = false, opts = {}) => D.button(div().id(`${id}-${bid}`), t, { kind: primary ? "pri" : "sec", off, round: inner(CARD.round, CARD.inset), fn: (cx) => { this.focus?.focus(); cx.spawn((cx) => action(cx)); }, ...opts }).child(label);
    const box = D.plate(D.card(v_flex().id(id), t), host, id, { k: custom().style.radius, fill: t.background, line: t.border }).max_w(800), nested = inner(CARD.round, CARD.inset);
    if (this.focus) box.track_focus(this.focus)
      .on_mouse_down("left", () => this.focus.focus())
      .on_key_down((ev, cx) => { if (this.key_down(ev, cx, address)) cx.stop_propagation(); });
    const hint = (n) => D.tag(div(), t, t.muted, t.border).min_w(18).justify_center().child(String(n));
    const head = (text) => h_flex().px(SPACE.s2).pt(SPACE.s2).gap(SPACE.s2).items_center().child(D.dot(div(), t.blocked)).child(D.title(div().flex_1().min_w(0), t).child(text));
    const toTerminal = async () => revealTerminal(address);
    const say = (text, ink = t.muted) => D.words(div().px(SPACE.s2), t).text_color(ink).child(text);
    const tail = () => e.note ? say(e.note, t.foreground).id(`${id}-note`) : null;

    if (!c) {
      return box
        .child(head(tr("The agent waits in the terminal")))
        .child(tail())
        .child(h_flex().child(button("terminal", tr("Answer in terminal"), true, toTerminal)));
    }

    const read = this.reading(e), params = read.within ? [] : paramLines(c.kind === "approval" ? c.params : c.question?.questions?.[0]?.params, tr);
    const command = () => {
      const more = read.pages.length > 1, turn = (by) => async (cx) => { e.page = read.page + by; this.reading(e); cx.notify(); };
      return v_flex().gap(SPACE.s2)
        .child(div().id(`${id}-command`).px(SPACE.s3).py(SPACE.s2).rounded(nested).bg(t.raised).text_size(TYPE.code.size).line_height(TYPE.code.line).font_family(custom().mono).text_color(t.foreground).child(read.pages[read.page]))
        .when(more, (el) => el.child(h_flex().id(`${id}-pages`).pl(SPACE.s2).gap(SPACE.s2).items_center()
          .child(D.small(div().flex_1().min_w(0), t, t.muted).child(tr("Part {0} of {1}", read.page + 1, read.pages.length) + (read.all ? "" : " \u00b7 " + tr("Read to the end before you allow it"))))
          .when(read.page > 0, (row) => row.child(button("part-back", tr("Previous part"), false, turn(-1), false, { small: true })))
          .when(read.page < read.pages.length - 1, (row) => row.child(button("part-next", tr("Next part"), !read.all, turn(1), false, { small: true })))));
    };
    const settings = () => v_flex().id(`${id}-params`).px(SPACE.s2).children(params.map((l) => D.words(div(), t).text_color(t.foreground).child(l)));
    if (c.kind === "approval" && c.locked) {
      const said = tail();
      return box.child(head(tr("The agent waits in the terminal")))
        .child(say(tr(c.title), t.foreground).id(`${id}-locked`))
        .when(params.length > 0, (el) => el.child(settings()))
        .child(h_flex().gap(SPACE.s2).items_center()
          .child(button("terminal", tr("Answer in terminal"), true, toTerminal))
          .when(c.deny === true, (el) => el.child(button("deny", tr("2  Deny"), false, (cx) => this.approve(cx, address, false), held(e.sending, Date.now()) || c.answered === true)))
          .when(c.answered === true, (el) => el.child(D.small(div(), t, t.muted).child(tr("Answer sent. Waiting for the agent.")))))
        .when(Boolean(said), (el) => el.child(said));
    }

    if (c.kind === "approval") {
      box.child(head(tr(c.title) || (c.tool ? tr("{0} wants to run", c.tool) : tr("Approval needed"))));
      if (c.command) box.child(command());
      if (params.length) box.child(settings());
      const off = held(e.sending, Date.now()) || c.answered === true;
      box.child(h_flex().gap(SPACE.s2).items_center()
        .child(button("allow", held(e.sending, Date.now()) ? tr("Sending…") : tr("1  Allow once"), read.all, (cx) => this.approve(cx, address, true), off || !read.all, { tab: false }))
        .child(button("deny", tr("2  Deny"), false, (cx) => this.approve(cx, address, false), off))
        .when(c.answered === true, (el) => el.child(D.small(div(), t, t.muted).child(tr("Answer sent. Waiting for the agent.")))));
      const n = tail(); if (n) box.child(n);
      return box;
    }

    const q = c.question ?? { questions: [] };
    const count = q.questions.length, step = Math.min(e.step ?? 0, Math.max(0, count - 1));
    box.child(h_flex().gap(SPACE.s2).items_center()
      .child(head(count > 1 ? tr("The agent asks · question {0} of {1}", step + 1, count) : q.questions[0]?.command ? tr(q.questions[0].text) : tr("The agent asks")))
      .when(count > 1, (el) => el.child(div().flex_1()).child(h_flex().gap(SPACE.s1).pr(SPACE.s2).children(q.questions.map((_x, i) =>
        D.dot(div().id(`${id}-dot-${i}`), i === step ? t.foreground : answered(e, i) ? t.dim : t.border)
          .on_click((_ev, cx) => { e.step = i; cx.notify(); }))))));
    q.questions.forEach((qq, qi) => {
      if (qi !== step) return;
      const picks = e.picks.get(qi) ?? new Set();
      const claude = q.agent === "claude";
      const own = Boolean((e.others.get(qi) ?? "").trim());
      const sec = v_flex().gap(SPACE.s1);
      if (qq.header) sec.child(D.small(div().px(SPACE.s2), t).child(qq.header));
      if (!qq.command) sec.child(say(qq.text || "", t.foreground).pb(SPACE.s1));
      if (qq.command) sec.child(v_flex().gap(SPACE.s2).pb(SPACE.s2).child(command()).when(params.length > 0, (el) => el.child(settings())));
      (qq.options ?? []).forEach((o, oi) => {
        const on = picks.has(oi) && (Boolean(qq.multi) || !claude || !own);
        sec.child(D.option(h_flex().id(`${id}-q${qi}-o${oi}`), t, on, { round: nested, fn: (cx) => { this.focus?.focus(); this.pick(e, q.questions, qi, oi); cx.notify(); } })
          .child(D.radio(div(), t, on, !qq.multi))
          .child(v_flex().flex_1().min_w(0)
            .child(h_flex().w_full().min_w(0).gap(SPACE.s2).child(D.words(div().min_w(0), t).text_color(t.foreground).child(choiceText(o.label, qq.command)))
              .when(Boolean(o.recommended), (el) => el.child(D.small(div().flex_none().py(NUDGE.edge), t).child(tr("Recommended")))))
            .when(Boolean(o.detail), (el) => el.child(D.small(div().whitespace_normal(), t).child(o.detail))))
          .when(oi < 9, (el) => el.child(hint(oi + 1))));
      });
      const input = this.others[qi];
      if (this.address !== address) { this.others.forEach((b, k) => b.set_value(e.others.get(k) ?? "")); this.address = address; }
      const keep = (_ev, cx) => cx.stop_propagation();
      if (input && qq.own !== false) sec.child(h_flex().id(`${id}-q${qi}-other`).px(SPACE.s3 - NUDGE.hair).py(SPACE.s2 - NUDGE.hair).gap(SPACE.s2).items_start().rounded(nested)
        .bg(own ? t.selected : t.raised).border(1).border_color(own ? t.foreground : CLEAR)
        .on_mouse_down("left", keep).on_key_down(keep)
        .child(D.radio(div(), t, own, !qq.multi))
        .child(div().flex_1().min_w(0).child(Textarea.new(input).w_full().text_size(TYPE.ui.size)))
        .when((qq.options ?? []).length < 9, (el) => el.child(hint((qq.options ?? []).length + 1))));
      box.child(sec);
    });
    if (c.blocked && !(c.unread > 0)) box.child(h_flex().id(`${id}-blocked`).gap(SPACE.s2).items_center()
      .child(say(sayAsked(c.blocked, tr), t.foreground).flex_1().min_w(0))
      .child(button("terminal", tr("Answer in terminal"), false, toTerminal)));
    if (c.unread > 0) {
      const total = q.questions.length + c.unread;
      box.child(h_flex().gap(SPACE.s2).items_center()
        .child(button("all", held(e.sending, Date.now()) ? tr("Reading…") : tr("Show all {0} questions", total), true, (cx) => this.loadAll(cx, address), held(e.sending, Date.now())))
        .child(D.words(div().flex_1().min_w(0), t)
          .child(trn(c.unread, "{0} more question follows. Answer them all here, then send.", "{0} more questions follow. Answer them all here, then send."))));
    } else {
      const ready = !c.blocked && this.mayAnswer(e) && Boolean(answersFor(q, e.picks, e.others));
      const last = step >= count - 1;
      box.child(h_flex().gap(SPACE.s2).items_center()
        .child(D.small(div().px(SPACE.s2), t).child(count ? tr(last ? "1-9 picks · Enter sends" : "1-9 picks · Enter goes on") : ""))
        .child(div().flex_1())
        .when(step > 0, (el) => el.child(button("back", tr("Back"), false, async (cx) => { e.step = step - 1; cx.notify(); })))
        .child(last
          ? button("answer", held(e.sending, Date.now()) ? tr("Sending…") : tr("Send answer"), true, (cx) => this.answer(cx, address), !ready || held(e.sending, Date.now()))
          : button("next", tr("Next"), true, async (cx) => { e.step = step + 1; cx.notify(); }, !answered(e, step))));
    }
    const n = tail(); if (n) box.child(n);
    return box;
  }
}
