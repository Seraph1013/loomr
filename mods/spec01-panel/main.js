import { CLEAR, CONTROL, DARK, LIGHT, RADIUS, SPACE, TYPE } from "./core/design.js";
import { View, svg } from "gpui-kit";
import { InputState, Input } from "gpui-base";
import { div, v_flex, h_flex, skin, custom, passOn, winHost, agentStates, legible } from "./ui.js";
import { buttonOf } from "./core/custom.js";
import { exec, home, checking, agents, panes, run, window, watchFolder, nextCommand, spaces, shared, setShared, readTextFile, writeTextFile, props, closeOverlay } from "herdr";
import { INK, MONO, alpha, hwKey, hwLed, hwReadout, hwSegment, hwSegments, hwGroove, txt, flexCenter, softFill } from "./kit/tokens.js";
import {
  feedBin, stateDir, loadFeed, pendingOf, deliverableGroups, GROUP_ROWS, SNOOZE_1D_MS, SNOOZE_3D_MS, QUOTE_SHARED_KEY,
  snoozeFile, parseSnooze, pruneSnooze, setSnoozeEntry, nextSnoozeExpiry, quoteTextFor, sliceGroup, firstLine,
  taskStatus, eventBodyText, evidenceUrl, historySlice, HISTORY_PAGE, HISTORY_STEP,
  plain, calmText, summaryOf, SUMMARY_CHARS, foldHint, ROLE_NAME, ACTION, postByline, evidenceLine, deliverReply, focusCommand, terminalAlert,
  blockedTag, age, clip, inScope, offScopeBlocked, choicesOf, choiceSays, defaultScope, scopeChips, receiptOf, liveReceipt,
  openTarget, stuckOf, unsentOf, unsentWhy, cardStatus, isCompactGroup, compactRow, rowTerminal, pastWorker, freshCount,
} from "./core/view.js";
import { OutlineTab } from "./outline-tab.js";
import { stateChange, outlinesDir } from "./outline.js";
import { GATE_SHORT, GATE_TITLE, GATE_SAY } from "./core/gate.js";
import { tr, trn, live, forget, langNow, relabel } from "./core/i18n.js";
import { held } from "./core/hold.js";

const starts = () => shared("loomr.lead.starts");
const isPendingNow = (t) => String(t.status).startsWith("BLOCKED");
const receiptNow = (ok, text) => receiptOf(ok, text, Date.now());

const TICK_MS = 1000, REFRESH_MS = 5000, QUIET_MS = 10_000, OWN_TOUCH_MS = 700, ROW_CHARS = 280, GROUP_STEP = 25;
const BAR_H = 56;
const liveGreen = () => INK.live ?? (parseInt(INK.foreground.slice(3, 5), 16) > 127 ? DARK.done : LIGHT.done);
const subtleRule = () => alpha(INK.hair, "70");
const tinted = () => INK.blocked !== INK.foreground;
const stop = (fn) => (_e, cx) => { cx.stop_propagation(); fn(cx); };
const stopOnly = (_e, cx) => cx.stop_propagation();
const dot = (sz = 11.5) => txt("·", sz);
const divided = (items, render) => items.flatMap((x, i) => (i ? [div().mx(18).h(1).flex_none().bg(subtleRule()), render(x, false)] : [render(x, true)]));

export default class Spec01Panel extends View {
  init(_props, cx) {
    this.tab = custom().tab; this.repo = null; this.scopeOpen = false; this.spaceKey = undefined;
    this.threads = []; this.events = new Map(); this.dataRev = 0; this.viewCache = null; this.streamCache = null; this.streamLimit = 25; this.streamKey = ""; this.showDormant = false;
    this.historyLimits = new Map(); this.loadingThreads = new Map();
    this.snoozed = {}; this.snoozeRaw = null; this.snoozeLoaded = false; this.snoozeRev = 0; this.nextWake = null;
    this.openSections = new Set(); this.groupLimits = new Map(); this.confirmWithdraw = null; this.withdrawing = new Map();
    this.loaded = false; this.loading = 0; this.dirty = true; this.lastLoad = 0; this.error = null; this.receipt = null;
    this.expanded = new Set(); this.unfolded = new Set(); this.fullBodies = new Set(); this.reply = null; this.inputs = new Map(); this.picks = new Map(); this.sentPicks = new Map();
    live(this, "search", () => InputState.new({ placeholder: tr("Search threads…") }), (input) => input.on("change", (_e, cx) => cx.notify()));
    this.outliner = new OutlineTab(this, cx); this.outlinesWatched = false;
    if (checking()) return;
    this.loadSnooze(cx);
    this.tick(cx);
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "pending" || cmd === "stream" || cmd === "outline") { this.tab = cmd; cx.notify(); }
        else if (cmd === "deliverables") { this.tab = "stream"; cx.notify(); }
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const ch = await watchFolder(stateDir(home()));
        if (!ch?.length) return;
        const touched = stateChange(ch);
        if (touched.snooze) this.loadSnooze(cx);
        if (touched.outline) { this.outliner.refresh(cx); this.watchOutlines(cx); }
        if (touched.feed && !(winHost() && (held(this.loading, Date.now()) || Date.now() - this.lastLoad < OWN_TOUCH_MS))) { this.dirty = true; this.tick(cx); }
        else if (touched.feed) this.missed = true;
      }
    });
    this.watchOutlines(cx);
  }

  async close(_cx) { forget(this, this.outliner); await this.outliner.close(); }

  watchOutlines(cx) {
    if (this.outlinesWatched) return;
    this.outlinesWatched = true;
    cx.spawn(async (cx) => {
      for (;;) {
        let ch = null;
        try { ch = await watchFolder(outlinesDir(home())); } catch { ch = null; }
        if (!ch?.length) { this.outlinesWatched = false; return; }
        this.outliner.refresh(cx);
      }
    });
  }

  feed(args) { return exec(feedBin(home()), args); }
  bin() { return feedBin(home()); }
  toast(ok, text) { this.receipt = receiptNow(ok, text); }
  workspaceRepo() { return defaultScope(spaces().find((s) => s.active), this.threads); }
  toneColor(tone) { return tone === "working" ? liveGreen() : tone === "blocked" ? (INK.alert ?? DARK.blocked) : tone === "unverified" ? INK.unverified : INK.dim; }
  openThread(threadId, cx) {
    const t = this.threads.find((x) => x.thread === threadId);
    if (!t) return;
    if (this.repo && t.repo !== this.repo) { this.repo = null; this.scopeOpen = false; }
    this.search.set_value("");
    this.streamKey = this.repo + "|";
    const now = Date.now(), groups = deliverableGroups(inScope(this.threads, this.repo), this.events, { now, snoozed: this.snoozed, query: "" });
    const key = ["needsYou", "live", "failed", "unverified", "verified", "snoozed"].find((k) => groups[k].some((c) => c.thread.thread === threadId));
    if (key === "needsYou") { this.tab = "pending"; cx.notify(); return; }
    const at = groups[key]?.findIndex((c) => c.thread.thread === threadId) ?? -1;
    if (key === "failed") this.groupLimits.set(key, at + 1);
    else if (key === "unverified") { if (at >= freshCount(groups.unverified, now)) this.groupLimits.set(key, true); }
    else if (key === "verified" || key === "snoozed") { this.openSections.add(key); if (at >= this.groupLimitOf(key)) this.groupLimits.set(key, at + 1); }
    if (key !== "live") this.unfolded.add(threadId);
    if (!this.expanded.has(threadId)) this.toggleExpand(threadId, cx);
    this.tab = "stream";
    cx.notify();
  }

  loadSnooze(cx) {
    cx.spawn(async (cx) => {
      let raw = null;
      try { raw = await readTextFile(snoozeFile(home())); } catch { raw = null; }
      if (this.snoozeLoaded && raw === this.snoozeRaw) return;
      this.snoozeRaw = raw; this.snoozeLoaded = true;
      const now = Date.now(), pruned = pruneSnooze(parseSnooze(raw), now);
      this.snoozed = pruned;
      this.nextWake = nextSnoozeExpiry(pruned, now);
      this.snoozeRev++;
      this.syncInputs();
      cx.notify();
    });
  }

  saveSnooze(next, cx, toast) {
    const now = Date.now(), cleanMap = pruneSnooze(next, now);
    this.snoozed = cleanMap;
    this.nextWake = nextSnoozeExpiry(cleanMap, now);
    this.snoozeRev++;
    this.syncInputs();
    if (toast) this.receipt = receiptNow(true, toast);
    cx.notify();
    if (checking()) return;
    const path = snoozeFile(home()), text = JSON.stringify(cleanMap) + "\n";
    cx.spawn(async (cx) => {
      try { await writeTextFile(path, text, this.snoozeRaw ?? null); this.snoozeRaw = text; }
      catch {
        try { const cur = await readTextFile(path); await writeTextFile(path, text, cur ?? null); this.snoozeRaw = text; }
        catch (err) { this.receipt = receiptNow(false, tr("Snooze save failed · {0}", firstLine(err?.message ?? err))); cx.notify(); }
      }
    });
  }

  snoozeThread(t, ms, label, cx) {
    const now = Date.now(), next = setSnoozeEntry(pruneSnooze(this.snoozed, now), t.thread, now + ms);
    this.saveSnooze(next, cx, tr(label === "1d" ? "Snoozed 1 day → {0}" : "Snoozed 3 days → {0}", clip(t.title ?? t.thread, 24)));
  }

  unsnoozeThread(t, cx) {
    const now = Date.now(), next = setSnoozeEntry(pruneSnooze(this.snoozed, now), t.thread, 0);
    this.saveSnooze(next, cx, tr("Back in Inbox → {0}", clip(t.title ?? t.thread, 24)));
  }

  citeThread(t, cx) {
    setShared(QUOTE_SHARED_KEY, { text: quoteTextFor(t), thread: t.thread, at: Date.now() });
    this.receipt = receiptNow(true, tr("Quoted into composer → {0}", clip(t.title ?? t.thread, 24)));
    cx.notify();
  }

  withdrawThread(t, cx) {
    if (held(this.withdrawing.get(t.thread), Date.now())) return;
    if (this.confirmWithdraw !== t.thread) { this.confirmWithdraw = t.thread; cx.notify(); return; }
    this.confirmWithdraw = null;
    this.withdrawing.set(t.thread, Date.now());
    this.receipt = receiptNow(true, tr("Withdrawing → {0}", clip(t.title ?? t.thread, 24)));
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await this.feed(["withdraw", t.thread, "--role", "human", "withdrawn from the Threads panel"]);
        if (r.code !== 0) this.receipt = receiptNow(false, tr("Withdraw failed · {0}", firstLine(r.stderr || r.stdout) || tr("exit {0}", r.code)));
        else { this.receipt = receiptNow(true, tr("Withdrawn → {0}", clip(t.title ?? t.thread, 24))); this.dirty = true; }
      } catch (err) {
        this.receipt = receiptNow(false, tr("Withdraw failed · {0}", firstLine(err?.message ?? err)));
      } finally {
        this.withdrawing.delete(t.thread);
        cx.notify();
      }
    });
  }

  cancelWithdraw(cx) { this.confirmWithdraw = null; cx.notify(); }
  toggleSection(key, cx) { this.openSections.has(key) ? this.openSections.delete(key) : this.openSections.add(key); cx.notify(); }
  groupLimitOf(key) { return this.groupLimits.get(key) ?? GROUP_ROWS; }
  moreGroup(key, cx) { this.groupLimits.set(key, this.groupLimitOf(key) + GROUP_STEP); cx.notify(); }
  resetGroup(key, cx) { this.groupLimits.delete(key); cx.notify(); }

  tick(cx) {
    const now = Date.now();
    if (this.inputLang !== langNow()) { this.inputLang = langNow(); relabel(); for (const [k, i] of [...this.inputs]) if (!i.value()) { i.release(); this.inputs.delete(k); } this.syncInputs(); cx.notify(); }
    if (this.nextWake && now >= this.nextWake) {
      this.snoozed = pruneSnooze(this.snoozed, now);
      this.nextWake = nextSnoozeExpiry(this.snoozed, now);
      this.snoozeRev++;
      this.syncInputs();
      cx.notify();
    }
    if (this.receipt && !liveReceipt(this.receipt, now)) { this.receipt = null; cx.notify(); }
    if (this.outliner.follow(cx)) cx.notify();
    if (this.tab === "outline" && this.outliner.stale(now) && window()?.visible !== false) this.outliner.refresh(cx);
    const states = winHost() ? agentStates() : null, moved = states !== this.states;
    this.states = states;
    if (this.missed && !held(this.loading, now) && now - this.lastLoad >= OWN_TOUCH_MS) {
      this.missed = false; this.chasing = !this.chasing || this.moved;
      if (this.chasing) this.dirty = true;
    }
    if ((winHost() && moved) || now - this.lastLoad > (winHost() && !this.hurry(now) ? QUIET_MS : REFRESH_MS)) this.dirty = true;
    if (!this.dirty || held(this.loading, Date.now()) || window()?.visible === false) return;
    const mine = this.loading = Date.now();
    this.dirty = false;
    cx.spawn(async (cx) => {
      try { const { threads, events, ...desk } = await loadFeed((a) => this.feed(a), this.events, [...this.expanded], { desk: winHost() }); passOn({ ...desk, threads }); this.desk = desk; this.threads = threads; this.events = events; this.dataRev++; this.error = null; this.syncInputs(); const at = threads.map((t) => t.updated + t.events).join(); this.moved = at !== this.readTo; this.readTo = at; }
      catch (err) { this.error = String(err?.message ?? err); }
      this.loaded = true; if (this.loading === mine) this.loading = 0; this.lastLoad = Date.now(); cx.notify();
    });
  }

  hurry(now) { return Object.keys(this.desk?.gates ?? {}).length > 0 || (starts() ?? []).some((s) => !s.up && now - s.at < 90_000); }

  syncInputs() {
    const now = Date.now();
    const want = new Set(pendingOf(this.threads).filter((t) => !(this.snoozed[t.thread] > now)).map((t) => t.thread));
    for (const id of this.picks.keys()) if (!want.has(id)) this.picks.delete(id);
    if (this.reply) want.add(this.reply);
    for (const [id, input] of this.inputs) if (!want.has(id)) { input.release(); this.inputs.delete(id); }
    for (const id of want) this.input(id);
  }
  input(id) {
    if (!this.inputs.has(id)) {
      const i = InputState.new({ placeholder: tr("Reply · Enter to send") });
      i.on("change", (_e, cx) => cx.notify()); i.on("submit", (_e, cx) => this.send(id, cx));
      this.inputs.set(id, i);
    }
    return this.inputs.get(id);
  }

  toggleSet(set, key, cx) { set.has(key) ? set.delete(key) : set.add(key); cx.notify(); }
  toggleExpand(threadId, cx) {
    if (this.expanded.has(threadId)) { this.expanded.delete(threadId); this.historyLimits.delete(threadId); cx.notify(); return; }
    this.expanded.add(threadId);
    if (!this.events.has(threadId) && !held(this.loadingThreads.get(threadId), Date.now())) this.loadThread(threadId, cx);
    cx.notify();
  }
  toggleUnfold(threadId, cx) {
    if (this.unfolded.has(threadId)) { this.unfolded.delete(threadId); this.expanded.delete(threadId); this.historyLimits.delete(threadId); }
    else this.unfolded.add(threadId);
    cx.notify();
  }
  historyLimitOf(threadId) { return this.historyLimits.get(threadId) ?? HISTORY_PAGE; }
  moreHistory(threadId, cx) { this.historyLimits.set(threadId, this.historyLimitOf(threadId) + HISTORY_STEP); cx.notify(); }
  loadThread(threadId, cx) {
    this.loadingThreads.set(threadId, Date.now());
    cx.spawn(async (cx) => {
      try {
        const r = await this.feed(["show", threadId, "--json"]);
        if (r.code === 0) {
          const t = this.threads.find((x) => x.thread === threadId);
          this.events.set(threadId, { stamp: (t?.updated ?? "") + "|" + (t?.events ?? 0), events: JSON.parse(r.stdout).events });
          this.dataRev++;
        }
      } catch {}
      this.loadingThreads.delete(threadId); cx.notify();
    });
  }
  pickScope(repo, cx) { this.repo = repo; this.scopeOpen = false; this.outliner.follow(cx); cx.notify(); }
  toggleScope(cx) { this.scopeOpen = !this.scopeOpen; cx.notify(); }
  send(id, cx) { const i = this.inputs.get(id); return this.answer(id, i?.value() ?? "", cx, i); }

  answer(id, text, cx, input = null, approve = false) {
    const thread = this.threads.find((t) => t.thread === id);
    if (!thread || !text.trim()) return;
    input?.set_value(""); this.receipt = receiptNow(true, tr("Sending → {0}", thread.terminal ?? thread.thread)); cx.notify();
    cx.spawn(async (cx) => {
      const r = await deliverReply((a) => this.feed(a), thread, text, approve).catch((e) => ({ ok: false, step: "send", target: thread.terminal ?? thread.thread, note: String(e?.message ?? e) }));
      if (!r?.ok) { input?.set_value(text); this.sentPicks.delete(id); } else if (this.reply === id) { this.reply = null; this.syncInputs(); }
      this.receipt = r?.ok && r.waiting ? receiptNow(false, tr("Saved, not delivered yet · {0}", unsentWhy(r.waiting))) : r?.ok ? receiptNow(true, tr("Sent → {0}", r.target)) : receiptNow(false, tr("Send failed · {0} → {1} · {2}", r.step, r.target, r.note));
      this.dirty = true; cx.notify();
    });
  }

  openArtifact(url, cx) {
    const target = openTarget(url, home());
    this.receipt = target ? receiptNow(true, tr("Opened → {0}", target)) : receiptNow(false, tr("Can't open · {0}", url)); cx.notify();
    if (target) cx.spawn(async (cx) => { if ((await exec("open", [target]))?.code) { this.receipt = receiptNow(false, tr("Open failed · {0}", target)); cx.notify(); } });
  }
  focus(terminal, cx) { run(...focusCommand(terminal, { agents: agents(), panes: panes() })); this.receipt = receiptNow(true, tr("Focused → {0}", terminal)); cx.notify(); }
  meta(text, color = INK.dim) { return div().flex_none().text_size(10).font_family(MONO).text_color(color).child(text); }

  badge(id, terminal) {
    const click = stop((cx) => this.focus(terminal, cx));
    return INK.clean
      ? div().id(id).flex_none().max_w(130).truncate().px(6).py(2).mr(-SPACE.s1).rounded(7).cursor_pointer().text_color(INK.dim).text_size(11).font_family(MONO).child("@" + terminal).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click(click)
      : div().id(id).flex_none().h(16).px(5).flex().items_center().rounded(3).cursor_pointer().bg(INK.solid).text_color(INK.solidForeground).text_size(10.5).font_family(MONO).child(terminal).hover((s) => s.bg(INK.solidHover)).on_click(click);
  }

  cleanBodyText(id, key, raw, color = INK.muted, size = 12.5) {
    const open = this.fullBodies.has(key), s = summaryOf(raw, SUMMARY_CHARS), text = open ? s.full : s.text;
    if (!text) return null;
    return v_flex().gap(SPACE.s1).w_full()
      .child(div().w_full().whitespace_normal().text_size(size).line_height("21px").text_color(color).child(text))
      .when(s.clipped, (el) => el.child(div().id(id).self_start().px(6).py(2).ml(-6).rounded(7).cursor_pointer().text_size(11.5).text_color(INK.dim).hover((st) => st.bg(INK.hover).text_color(INK.foreground)).on_click(stop((cx) => this.toggleSet(this.fullBodies, key, cx))).child(open ? tr("Show less") : tr("Show more"))));
  }

  tabKey(id, label, led) { return hwSegment(label, this.tab === id, led).id("ptab-" + id).cursor_pointer().on_click((_e, cx) => { this.tab = id; cx.notify(); }); }
  button(name) { return buttonOf(custom(), name); }
  word(name, fallback) { return this.button(name).label ?? fallback; }
  on(name) { return custom().buttons["右栏卡片"].includes(name); }
  tabs(pending, queued) {
    const own = { "收件箱": () => this.cleanTab("pending", this.word("收件箱", tr("Inbox")), pending, pending > 0), "线程": () => this.cleanTab("stream", this.word("线程", tr("Threads"))),
      "大纲": () => this.cleanTab("outline", this.word("大纲", tr("Outline")), queued) };
    return custom().buttons["右栏页签"].map((n) => {
      if (own[n]) return own[n]();
      const b = this.button(n), path = /\.svg$/.test(b.icon ?? "") ? "loomr-user/icons/" + b.icon : "mods/loomr/icons/" + (b.icon ?? "tool") + ".svg";
      return div().id("ptab-my-" + n).size(28).flex_none().flex().items_center().justify_center().rounded(14).cursor_pointer().text_color(INK.muted).tooltip(b.label ?? b.tip ?? n)
        .hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click(() => run("loomr.press:" + n)).child(svg(path).size(15));
    });
  }
  closeKey() {
    return flexCenter().id("panel-close").size(28).rounded(14).cursor_pointer().text_size(TYPE.title.size).text_color(INK.muted).tooltip(tr("Close the panel")).hover((s) => s.bg(INK.hover).text_color(INK.foreground))
      .on_click(() => { setShared("loomr.panel.peek", null); closeOverlay(props().overlay); }).child("×");
  }
  cleanTab(id, label, count = 0, alert = false) {
    const on = this.tab === id, cColor = alert && tinted() ? INK.blocked : on ? INK.muted : INK.dim;
    return h_flex().id("ptab-" + id).h(28).px(10).flex_none().gap(SPACE.s1).items_center().rounded(14).cursor_pointer().text_size(12.5).text_color(on ? INK.foreground : INK.muted)
      .when(on, (el) => el.bg(INK.well).font_semibold()).when(!on, (el) => el.hover((s) => s.bg(INK.hover).text_color(INK.foreground)))
      .on_click((_e, cx) => { this.tab = id; cx.notify(); }).child(label).when(count > 0, (el) => el.child(txt(String(count), 11.5, cColor).font_medium()));
  }

  pickedOf(t) {
    const p = this.picks.get(t.thread);
    return p && p.at === t.blocked_at && choicesOf(t).some((c) => c.label === p.label) ? p.label : null;
  }
  sentPick(t) { const s = this.sentPicks.get(t.thread); return Boolean(s) && s.at === t.blocked_at; }
  pick(t, label, cx) { if (this.sentPick(t)) return; this.picks.set(t.thread, { at: t.blocked_at, label }); cx.notify(); }
  confirmPick(t, cx) {
    const label = this.pickedOf(t);
    if (label == null || this.sentPick(t)) return;
    this.sentPicks.set(t.thread, { at: t.blocked_at, label });
    this.answer(t.thread, label, cx, null, choicesOf(t).some((c) => c.label === label && c.approves));
  }

  radio(on) {
    return flexCenter().size(14).mt(2).rounded_full().border(1).border_color(on ? INK.foreground : INK.dim)
      .when(on, (el) => el.child(div().size(8).flex_none().rounded_full().bg(INK.foreground)));
  }

  choices(t, list) {
    const picked = this.pickedOf(t), group = v_flex().id("choices-" + t.thread).role("radio_group").w_full();
    const option = (c, i, on) => h_flex().id(`opt-${t.thread}-${i}`).role("radio_button").aria_selected(on).accessibility_label(choiceSays(c.label) + (c.recommended ? " · " + tr("Recommended") : ""))
      .items_start().w_full().cursor_pointer().on_click((_e, cx) => this.pick(t, c.label, cx)).child(this.radio(on));
    if (!INK.clean) return group.gap(6).children(list.map((c, i) => {
      const on = c.label === picked;
      return option(c, i, on).gap(SPACE.s2).min_h(28).px(10).py(5).rounded(RADIUS.s).bg(on ? INK.hover : INK.well).border(1).border_color(on ? INK.foreground : INK.edge).hover((s) => s.bg(INK.hover))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).line_height("18px").font_medium().text_color(INK.foreground).child(choiceSays(c.label)))
        .when(c.recommended, (el) => el.child(txt(tr("Recommended"), 10.5, INK.muted)));
    }));
    const fill = softFill(), needHair = INK.surfaceSubtle === INK.chrome;
    return group.gap(SPACE.s2).children(list.map((c, i) => {
      const on = c.label === picked;
      return option(c, i, on).gap(10).min_h(38).px(14).py(10).rounded(RADIUS.l)
        .bg(on ? INK.well : fill).when(needHair, (el) => el.border(1).border_color(subtleRule())).hover((s) => s.bg(INK.hover))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).line_height("19px").text_color(INK.foreground).child(choiceSays(c.label)))
        .when(c.recommended, (el) => el.child(txt(tr("Recommended"), 11.5, INK.dim).line_height("19px")));
    }));
  }

  confirmKey(t) {
    const sent = this.sentPick(t), ready = !sent && this.pickedOf(t) != null, clean = INK.clean;
    return h_flex().w_full().justify_end().child(flexCenter().id("confirm-" + t.thread).role("button").accessibility_label(tr("Confirm"))
      .h(clean ? 30 : 26).px(clean ? SPACE.s4 : SPACE.s3).rounded(clean ? 15 : RADIUS.s).text_size(12.5).font_medium()
      .when(ready, (el) => el.cursor_pointer().bg(clean ? INK.foreground : INK.solid).text_color(clean ? INK.chrome : INK.solidForeground).hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.confirmPick(t, cx)))
      .when(!ready, (el) => el.bg(clean ? softFill() : INK.well).text_color(INK.dim)).child(sent ? tr("Answer sent. Waiting for the agent.") : tr("Confirm")));
  }

  cleanReplyBox(sendId, threadId, input) {
    const has = Boolean(input.value().trim());
    return h_flex().gap(SPACE.s2).items_center().w_full().min_h(38).pl(14).pr(5).py(SPACE.s1).rounded(14).bg(softFill()).on_click(stopOnly)
      .when(INK.surfaceSubtle === INK.chrome, (el) => el.border(1).border_color(subtleRule()))
      .child(Input.new(input).flex_1().h(28).bg(CLEAR).border_0().text_color(INK.foreground).text_size(12.5))
      .child(div().id(sendId).flex_none().h(28).px(SPACE.s3).flex().items_center().rounded(10).text_size(TYPE.meta.size)
        .when(has, (el) => el.cursor_pointer().bg(INK.accent).text_color(INK.accentForeground).font_medium().hover((s) => s.opacity(0.88)))
        .when(!has, (el) => el.bg(INK.chrome).text_color(INK.dim)).on_click(stop((cx) => { if (has) this.send(threadId, cx); })).child(tr("Send")));
  }

  pendingCard(t, now, first = false) {
    const clean = INK.clean, input = this.inputs.get(t.thread), choices = choicesOf(t);
    const reason = clean && t.blocked_reason ? this.cleanBodyText("more-" + t.thread, "p:" + t.thread, t.blocked_reason, INK.muted, 12.5) : null;
    const footer = clean
      ? h_flex().items_center().gap(SPACE.s1).w_full()
          .child(h_flex().flex_1().min_w(0).items_center().gap(2).ml(-7)
            .when(this.on("引用"), (q) => q.child(this.action("cite-p-" + t.thread, this.word("引用", tr("Quote")), (cx) => this.citeThread(t, cx), INK.dim, true))))
          .child(h_flex().flex_none().items_center().gap(2).mr(-7)
            .when(this.on("稍后 1 天"), (q) => q.child(this.action("snz1-" + t.thread, this.word("稍后 1 天", tr("Snooze 1 day")), (cx) => this.snoozeThread(t, SNOOZE_1D_MS, "1d", cx), INK.dim, true).tooltip(tr("Leaves the Inbox and comes back in 1 day"))))
            .when(this.on("稍后 3 天"), (q) => q.child(this.action("snz3-" + t.thread, this.word("稍后 3 天", tr("Snooze 3 days")), (cx) => this.snoozeThread(t, SNOOZE_3D_MS, "3d", cx), INK.dim, true).tooltip(tr("Leaves the Inbox and comes back in 3 days")))))
      : h_flex().items_center().gap(10).w_full().pt(2)
          .when(this.on("引用"), (q) => q.child(this.action("cite-p-" + t.thread, this.word("引用", tr("Quote")), (cx) => this.citeThread(t, cx))))
          .child(div().flex_1())
          .when(this.on("稍后 1 天"), (q) => q.child(this.action("snz1-" + t.thread, this.word("稍后 1 天", tr("Snooze 1 day")), (cx) => this.snoozeThread(t, SNOOZE_1D_MS, "1d", cx))))
          .when(this.on("稍后 3 天"), (q) => q.child(this.action("snz3-" + t.thread, this.word("稍后 3 天", tr("Snooze 3 days")), (cx) => this.snoozeThread(t, SNOOZE_3D_MS, "3d", cx))));
    const base = clean
      ? v_flex().id("pending-" + t.thread).gap(SPACE.s3).w_full().px(18).pt(first ? 6 : 20).pb(20)
        .child(v_flex().gap(5).w_full()
          .child(div().w_full().whitespace_normal().text_size(TYPE.title.size).line_height("21px").font_semibold().text_color(INK.foreground).child(t.title ?? tr("(untitled)")))
          .child(h_flex().items_center().gap(6).w_full().child(txt(tr(blockedTag(t.blocked_kind)), 11.5, tinted() ? INK.blocked : INK.muted).font_medium()).child(dot()).child(txt(age(t.updated, now))).when(this.repo === null, (el) => el.child(txt("· " + t.repo))).child(div().flex_1()).when(Boolean(t.terminal), (el) => el.child(this.badge("pb-" + t.thread, t.terminal)))))
        .when(Boolean(reason), (el) => el.child(reason))
      : v_flex().id("pending-" + t.thread).gap(SPACE.s2).w_full().px(14).py(SPACE.s3).border_b(1).border_color(INK.hair)
        .child(h_flex().items_center().gap(SPACE.s2).w_full().child(hwLed("blocked")).child(this.meta(t.thread, INK.muted)).child(div().flex_1().min_w(0).truncate().text_size(TYPE.ui.size).font_semibold().child(t.title ?? tr("(untitled)"))).child(this.meta(age(t.updated, now))))
        .child(h_flex().items_center().gap(6).w_full().child(this.meta(tr(blockedTag(t.blocked_kind)), INK.blocked)).child(this.meta("#" + t.repo)).child(t.worker ? div().flex_1().min_w(0).truncate().text_size(10).font_family(MONO).text_color(INK.dim).child(t.worker) : div().flex_1()).when(Boolean(t.terminal), (el) => el.child(this.badge("pb-" + t.thread, t.terminal))))
        .child(div().w_full().whitespace_normal().text_size(TYPE.ui.size).line_height(TYPE.ui.line).text_color(INK.foreground).child(t.blocked_reason ?? ""));
    return base.when(choices.length > 0, (el) => el.child(this.choices(t, choices)).child(this.confirmKey(t)))
      .when(Boolean(input), (el) => el.child(clean ? this.cleanReplyBox("send-" + t.thread, t.thread, input) : h_flex().gap(SPACE.s2).items_center().w_full().pt(2).child(hwGroove(Input.new(input).h(26).px(SPACE.s2)).flex_1()).child(hwKey("SEND ↵", { lit: true }).id("send-" + t.thread).cursor_pointer().on_click((_e, cx) => this.send(t.thread, cx)))))
      .child(footer);
  }

  stuck(threads) { return stuckOf(threads, this.desk).filter((x) => !this.repo || x.repo === this.repo); }
  unsent(threads) { return unsentOf(threads, this.desk).filter((x) => !this.repo || x.repo === this.repo); }
  unsentCard(x, first) {
    const id = "unsent-" + x.thread;
    return v_flex().id(id).gap(6).w_full().px(18).pt(first ? 6 : SPACE.s4).pb(SPACE.s4).border_b(1).border_color(subtleRule())
      .child(div().w_full().whitespace_normal().text_size(TYPE.title.size).line_height("21px").font_semibold().text_color(INK.foreground).child(tr("Your answer is saved, but has not reached the Lead yet")))
      .child(div().w_full().truncate().text_size(11.5).text_color(INK.dim).child(x.title))
      .child(div().w_full().whitespace_normal().text_size(12.5).line_height("19px").text_color(INK.muted).child(unsentWhy(x.why)))
      .when(Boolean(x.to) && x.why !== "no-lead", (el) => el.child(h_flex().w_full().justify_end().child(flexCenter().id(id + "-open").h(28).px(SPACE.s3).rounded(14).cursor_pointer().text_size(TYPE.meta.size).bg(softFill()).text_color(INK.foreground).on_click((_e, cx) => this.focus(x.to, cx)).child(tr("Open terminal")))));
  }
  stuckCard(x, first) {
    const id = "stuck-" + x.terminal;
    return v_flex().id(id).gap(SPACE.s2).w_full().px(18).pt(first ? 6 : SPACE.s4).pb(SPACE.s4).border_b(1).border_color(subtleRule())
      .child(div().w_full().whitespace_normal().text_size(TYPE.title.size).line_height("21px").font_semibold().text_color(INK.foreground).child(tr(GATE_TITLE[x.kind], x.agent ?? "@" + x.terminal)))
      .child(h_flex().items_center().gap(6).w_full().child(txt(tr(GATE_SHORT[x.kind]), 11.5, tinted() ? INK.blocked : INK.muted).font_medium()).child(dot()).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(INK.dim).child(x.name ?? "@" + x.terminal)))
      .child(div().w_full().whitespace_normal().text_size(12.5).line_height("19px").text_color(INK.muted).child(tr(GATE_SAY[x.kind])))
      .child(h_flex().w_full().justify_end().child(flexCenter().id(id + "-open").h(30).px(14).rounded(15).cursor_pointer().text_size(12.5).font_medium().bg(INK.foreground).text_color(INK.chrome).hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.focus(x.terminal, cx)).child(tr("Open terminal"))));
  }

  linkPill(idPrefix, url, label = "") {
    const shown = label ? clip(label, 34) + " · " + url : url;
    if (!INK.clean) {
      return h_flex().id(idPrefix + "-url").items_center().gap(5).w_full().cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.openArtifact(url, cx)))
        .child(txt("↗", 10.5, INK.accent)).child(div().flex_1().min_w(0).truncate().text_size(10.5).font_family(MONO).text_color(INK.accent).child(shown));
    }
    return h_flex().id(idPrefix + "-pin").items_center().gap(6).w_full().min_h(28).pl(10).pr(5).py(SPACE.s1).rounded(9).bg(softFill())
      .child(h_flex().id(idPrefix + "-open").flex_1().min_w(0).items_center().gap(5).cursor_pointer().text_color(tinted() ? INK.accent : INK.foreground).hover((s) => s.opacity(0.75)).on_click(stop((cx) => this.openArtifact(url, cx))).child(txt("↗", 10.5)).child(div().flex_1().min_w(0).truncate().text_size(11.5).child(shown)));
  }

  artifactLinks(artifacts, idPrefix, skipUrl = null) {
    const list = (artifacts ?? []).filter((a) => a?.url && a.url !== skipUrl).slice(0, 2);
    if (!list.length) return null;
    return v_flex().gap(SPACE.s1).w_full().children(list.map((a, i) => this.linkPill(`${idPrefix}-${i}`, a.url, a.label)));
  }

  evidenceBar(ev, idPrefix = "ev") {
    const url = evidenceUrl(ev);
    if (!INK.clean) {
      return v_flex().gap(3).w_full()
        .child(div().w_full().truncate().text_size(10.5).font_family(MONO).text_color(INK.muted).child(evidenceLine(ev)))
        .when(Boolean(url), (el) => el.child(this.linkPill(idPrefix, url)));
    }
    const ok = ev.exit === 0 || ev.exit == null, fill = softFill();
    const mainText = [ev.summary ? calmText(ev.summary) : null, ev.cmd ? "$ " + calmText(ev.cmd) : null].filter(Boolean).join(" · ");
    const meta = [!ok && ev.exit != null ? tr("exit {0}", ev.exit) : null, ev.head ? ev.head.slice(0, 7) : null].filter(Boolean).join(" · ");
    return v_flex().gap(SPACE.s1).w_full()
      .when(Boolean(mainText || meta), (el) => el.child(h_flex().w_full().px(10).py(6).gap(6).items_center().rounded(10).bg(fill)
        .child(txt(ok ? "✓" : "✗", 11.5, ok ? (tinted() ? INK.working : INK.muted) : INK.blocked).font_medium())
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(INK.muted).child(mainText || tr("Verified")))
        .when(Boolean(meta), (el) => el.child(div().flex_none().text_size(10.5).font_family(MONO).text_color(INK.dim).child(meta)))))
      .when(Boolean(url), (el) => el.child(this.linkPill(idPrefix, url)));
  }

  statusBadge(t, custom = null) {
    const hot = INK.alert ?? DARK.blocked;
    const { tone, terminal, ...said } = custom ?? taskStatus(t), label = tr(said.label), fill = softFill();
    if (terminal || (tone === "blocked" && !isPendingNow(t))) {
      const tip = terminal ? terminalAlert(t) : label;
      if (!INK.clean) return div().id("tb-" + t.thread).flex_none().h(16).px(5).flex().items_center().rounded(3).bg(hot).text_color("#ffffff").text_size(10.5).font_bold().font_family(MONO).tooltip(tip).child(label);
      return h_flex().id("tb-" + t.thread).flex_none().h(20).px(7).gap(5).rounded(10).items_center().bg(alpha(hot, "24")).border(1).border_color(alpha(hot, "66")).tooltip(tip)
        .child(div().size(6).flex_none().rounded_full().bg(hot)).child(div().text_size(11).font_semibold().text_color(legible(hot, INK.surface, INK.foreground)).child(label));
    }
    if (!INK.clean) return this.meta(label, tone === "blocked" ? INK.blocked : tone === "working" ? INK.working : tone === "unverified" ? INK.unverified : INK.dim);
    if (tone === "working" || tone === "unverified") {
      const hue = tone === "working" ? liveGreen() : INK.unverified;
      return h_flex().flex_none().h(20).px(7).gap(5).rounded(10).items_center().bg(alpha(hue, "16"))
        .child(div().size(6).flex_none().rounded_full().bg(hue)).child(div().text_size(11).font_medium().text_color(hue).child(label));
    }
    const blocked = tone === "blocked";
    const bg = blocked ? (tinted() ? alpha(INK.blocked, "18") : INK.well) : fill;
    const fg = blocked ? (tinted() ? INK.blocked : INK.foreground) : INK.dim;
    return div().flex_none().h(20).px(7).rounded(10).flex().items_center().bg(bg).text_size(11).text_color(fg).when(blocked, (el) => el.font_medium()).child(label);
  }

  timeline(t, events, now) {
    const clean = INK.clean;
    if (!events.length && held(this.loadingThreads.get(t.thread), Date.now())) return div().mt(6).pl(SPACE.s3).text_size(11.5).text_color(INK.dim).on_click(stopOnly).child(tr("Loading history…"));
    const { items, rest } = historySlice(events, this.historyLimitOf(t.thread));
    const needs = t.needs.length ? tr("needs {0}", t.needs.map((n) => n + (t.needs_open.includes(n) ? "✗" : "✓")).join(",")) : null, header = [t.status, needs].filter(Boolean).join(" · ");
    return v_flex().gap(clean ? 10 : SPACE.s2).w_full().mt(clean ? SPACE.s2 : SPACE.s1).pl(SPACE.s3).border_l(1).border_color(clean ? subtleRule() : INK.hair).on_click(stopOnly).when(Boolean(header), (el) => el.child(this.meta(header)))
      .children(items.map((e) => {
        const tone = e.kind === "blocked" ? (tinted() ? INK.blocked : INK.foreground) : e.role === "human" && tinted() ? INK.working : INK.muted;
        const raw = eventBodyText(e), text = raw ? clip(clean ? calmText(raw) : raw, ROW_CHARS) : "", fold = foldHint(e);
        return v_flex().gap(clean ? SPACE.s1 : 2).w_full()
          .child(clean ? h_flex().items_center().gap(5).w_full().child(txt(postByline(e), 11, INK.muted).font_medium()).child(dot(11)).child(txt(tr(ACTION[e.kind] ?? e.kind), 11, e.kind === "blocked" ? tone : INK.dim)).child(dot(11)).child(txt(age(e.ts, now), 11))
            : h_flex().items_center().gap(6).w_full().child(txt(tr(ROLE_NAME[e.role] ?? e.role), 11, tone).font_medium()).child(txt(tr(ACTION[e.kind] ?? e.kind), 11, tone)).child(div().flex_1()).child(this.meta(age(e.ts, now))))
          .when(Boolean(text), (el) => el.child(div().w_full().whitespace_normal().text_size(TYPE.meta.size).line_height(clean ? "19px" : "18px").when(clean, (x) => x.text_color(INK.foreground)).child(text)))
          .when(Boolean(fold), (el) => el.child(this.meta(fold))).when(Boolean(e.evidence), (el) => el.child(this.evidenceBar(e.evidence, `tl-${t.thread}-${e.id}`)));
      }))
      .when(rest > 0, (el) => el.child(flexCenter().id("hist-more-" + t.thread).self_start().h(26).px(10).rounded(RADIUS.m).cursor_pointer().text_size(11.5).text_color(INK.dim).bg(clean ? softFill() : INK.well).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click(stop((cx) => this.moreHistory(t.thread, cx))).child(tr("Older ({0} more)", rest))));
  }

  action(id, label, onClick, color = INK.dim, pill = false) {
    return div().id(id).flex_none().text_size(11.5).text_color(color).cursor_pointer()
      .when(pill, (el) => el.px(7).py(2).rounded(7).when(color === INK.foreground, (x) => x.font_medium()).hover((s) => s.bg(INK.hover).text_color(INK.foreground)))
      .when(!pill, (el) => el.hover((s) => s.text_color(INK.foreground))).on_click(stop(onClick)).child(label);
  }

  pastTag(t, past) { return div().id("past-" + t.thread).min_w(0).truncate().text_size(11.5).text_color(INK.dim).tooltip(tr("Terminal no longer live")).child(past); }
  collapseKey(t) {
    return flexCenter().id("collapse-" + t.thread).role("button").accessibility_label(tr("Collapse")).size(20).rounded(INK.clean ? 10 : RADIUS.s).cursor_pointer().text_size(11).text_color(INK.dim)
      .hover((s) => s.bg(INK.hover).text_color(INK.foreground)).tooltip(tr("Collapse")).on_click(stop((cx) => this.toggleUnfold(t.thread, cx))).child("▴");
  }

  basisTip(c) { return c.basis === "own" ? "Verified by a command the worker or Lead picked, not by the check this repo agreed on." : c.basis === "contract" ? "Verified by the repo's agreed check." : null; }
  troubleLine(c) { return c.trouble?.kind === "failed" ? tr("Its command exited {0}.", c.trouble.exit) : c.trouble ? tr("The worker's terminal closed before it delivered. Ask the Lead to dispatch it again.") : null; }
  bareTag(t) {
    return div().id("bare-" + t.thread).flex_none().h(20).px(7).flex().items_center().rounded(10).border(1).border_color(INK.unverified).text_size(11).font_medium().text_color(INK.unverified)
      .tooltip(tr("This worker runs without a sandbox: it can write anywhere you can, and an approval in this repo's ledger may not be yours.")).child(tr("Not isolated"));
  }

  foldedRow(c, now, first = false, group = null) {
    const t = c.thread, r = compactRow(c, group, now), click = (_e, cx) => this.toggleUnfold(t.thread, cx);
    if (!INK.clean) return h_flex().id("row-" + t.thread).w_full().h(30).px(14).gap(SPACE.s2).items_center().border_b(1).border_color(INK.hair).cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(click)
      .child(r.mark ? div().id("rowmark-" + t.thread).flex_none().text_size(11).text_color(INK.dim).tooltip(tr(r.label)).child(r.mark) : hwLed(r.tone, r.tone !== "offline")).child(div().flex_1().min_w(0).truncate().text_size(12.5).child(r.title)).child(this.meta(r.time));
    return h_flex().id("row-" + t.thread).w_full().h(36).px(18).mt(first ? 2 : 0).gap(SPACE.s2).items_center().cursor_pointer().hover((s) => s.bg(alpha(INK.hover, "55"))).on_click(click)
      .child(div().flex_1().min_w(0).truncate().text_size(TYPE.ui.size).text_color(INK.foreground).child(r.title))
      .child(h_flex().flex_none().items_center().gap(6)
        .when(c.unconfined, (el) => el.child(this.bareTag(t)))
        .child(r.mark
          ? div().id("rowmark-" + t.thread).flex_none().text_size(11.5).text_color(r.own ? INK.unverified : INK.dim).tooltip(tr(this.basisTip(c) ?? r.label)).child(r.own ? "✓ " + tr("own check") : r.mark)
          : c.trouble ? this.statusBadge(t, cardStatus(c, group, now)) : div().id("rowdot-" + t.thread).size(6).flex_none().rounded_full().bg(INK[r.tone] ?? INK.dim).tooltip(tr(r.label)))
        .child(txt(r.time, 11.5, INK.dim)));
  }

  cleanTaskCard(c, now, first = false, group = null) {
    const { thread: t, event: e, count, matchedHistory } = c, events = this.events.get(t.thread)?.events ?? [];
    const grp = group ?? c.group ?? null, compact = isCompactGroup(grp);
    if (compact && !this.unfolded.has(t.thread)) return this.foldedRow(c, now, first, grp);
    const open = this.expanded.has(t.thread), terminal = rowTerminal(t, e), past = terminal ? null : pastWorker(t, e, events);
    const isSnoozed = grp === "snoozed" && Boolean(c.snoozedUntil), withdrawable = (grp === "unverified" || grp === "failed") && this.on("撤回");
    const badgeOverride = cardStatus(c, grp, now);
    const prefix = e ? [postByline(e), tr(ACTION[e.kind] ?? e.kind)].filter(Boolean).join(" · ") : "";
    const rawBody = e ? eventBodyText(e) : (t.blocked_reason ? plain(t.blocked_reason) : "");
    const line = prefix ? (rawBody ? `${prefix} · ${rawBody}` : prefix) : rawBody;
    const bodyKey = e ? `s:${t.thread}:${e.id}` : `s:${t.thread}`;
    const bodyEl = line ? this.cleanBodyText("more-task-" + t.thread, bodyKey, line, INK.muted, 12.5) : null;
    const fold = e && this.fullBodies.has(bodyKey) ? foldHint(e) : null;
    const evUrl = e?.evidence ? evidenceUrl(e.evidence) : null;
    const extraLinks = this.artifactLinks(c.artifacts, "art-" + t.thread, evUrl);
    const confirming = this.confirmWithdraw === t.thread, busyWithdraw = held(this.withdrawing.get(t.thread), Date.now());
    const rightActions = h_flex().flex_none().items_center().gap(2).mr(-7)
      .when(this.on("引用"), (q) => q.child(this.action("cite-" + t.thread, this.word("引用", tr("Quote")), (cx) => this.citeThread(t, cx), INK.dim, true)))
      .when(withdrawable, (el) => el
        .when(confirming, (x) => x
          .child(this.action("wd-ok-" + t.thread, tr("Confirm withdraw"), (cx) => this.withdrawThread(t, cx), tinted() ? INK.blocked : INK.foreground, true))
          .child(this.action("wd-no-" + t.thread, tr("Cancel"), (cx) => this.cancelWithdraw(cx), INK.dim, true)))
        .when(!confirming, (x) => x.child(this.action("wd-" + t.thread, busyWithdraw ? tr("Withdrawing…") : this.word("撤回", tr("Withdraw")), (cx) => this.withdrawThread(t, cx), INK.dim, true))))
      .when(isSnoozed, (el) => el.child(this.action("unsnz-" + t.thread, tr("Unsnooze"), (cx) => this.unsnoozeThread(t, cx), tinted() ? INK.accent : INK.foreground, true)));
    return v_flex().id("task-" + t.thread).w_full().px(18).pt(first ? SPACE.s2 : SPACE.s4).pb(SPACE.s4).gap(SPACE.s2).cursor_pointer()
      .hover((s) => s.bg(alpha(INK.hover, "55"))).on_click((_e, cx) => (compact ? this.toggleUnfold(t.thread, cx) : this.toggleExpand(t.thread, cx)))
      .child(h_flex().items_start().gap(SPACE.s2).w_full()
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(TYPE.title.size).line_height("21px").font_semibold().text_color(INK.foreground).child(t.title ?? t.thread))
        .child(h_flex().flex_none().items_center().gap(6).mt(1).when(c.unconfined, (el) => el.child(this.bareTag(t))).child(this.statusBadge(t, badgeOverride)).child(txt(age(t.updated, now), 11.5, INK.dim)).when(compact, (el) => el.child(this.collapseKey(t)))))
      .when(Boolean(matchedHistory && e), (el) => el.child(h_flex().items_center().gap(6).self_start().px(SPACE.s2).py(2).rounded(7).bg(tinted() ? alpha(INK.accent, "16") : INK.well)
        .child(txt(tr("Matched history · {0}", age(e.ts, now)), 10.5, tinted() ? INK.accent : INK.foreground).font_medium())))
      .when(Boolean(this.troubleLine(c)), (el) => el.child(div().w_full().whitespace_normal().text_size(12.5).line_height("19px").text_color(tinted() ? INK.blocked : INK.foreground).child(this.troubleLine(c))))
      .when(c.basis === "own", (el) => el.child(div().w_full().whitespace_normal().text_size(TYPE.meta.size).line_height("18px").text_color(INK.muted).child(tr(this.basisTip(c)))))
      .when(Boolean(bodyEl), (el) => el.child(bodyEl)).when(Boolean(fold), (el) => el.child(this.meta(fold)))
      .when(Boolean(e?.evidence), (el) => el.child(this.evidenceBar(e.evidence, "task-" + t.thread)))
      .when(Boolean(extraLinks), (el) => el.child(extraLinks))
      .child(h_flex().items_center().gap(SPACE.s1).w_full().pt(1)
        .child(h_flex().flex_1().min_w(0).items_center().gap(2).when(Boolean(terminal || past || count > 0), (el) => el.ml(-7))
          .when(Boolean(terminal), (el) => el.child(this.action("at-" + t.thread, "@" + terminal, (cx) => this.focus(terminal, cx), INK.dim, true)))
          .when(Boolean(past), (el) => el.child(this.pastTag(t, past).px(7)))
          .when(count > 0, (el) => el.child(this.action("th-" + t.thread, open ? tr("Hide · {0} events", count) : trn(count, "{0} event", "{0} events"), (cx) => this.toggleExpand(t.thread, cx), open ? INK.foreground : INK.dim, true)))
          .when(this.repo === null, (el) => el.child(div().min_w(0).truncate().px(SPACE.s1).text_size(11).text_color(INK.dim).child(t.repo))))
        .child(rightActions))
      .when(open, (el) => el.child(this.timeline(t, events, now)));
  }

  taskCard(c, now, first = false, group = null) {
    if (INK.clean) return this.cleanTaskCard(c, now, first, group);
    const { thread: t, event: e, count, matchedHistory } = c, events = this.events.get(t.thread)?.events ?? [];
    const grp = group ?? c.group ?? null, compact = isCompactGroup(grp);
    if (compact && !this.unfolded.has(t.thread)) return this.foldedRow(c, now, first, grp);
    const open = this.expanded.has(t.thread), terminal = rowTerminal(t, e), past = terminal ? null : pastWorker(t, e, events);
    const isSnoozed = grp === "snoozed" && Boolean(c.snoozedUntil), withdrawable = grp === "unverified" && this.on("撤回");
    const badgeOverride = cardStatus(c, grp, now);
    const prefix = e ? [matchedHistory ? tr("Match {0}", age(e.ts, now)) : null, postByline(e), tr(ACTION[e.kind] ?? e.kind)].filter(Boolean).join(" · ") : "";
    const rawBody = e ? eventBodyText(e) : (t.blocked_reason ? plain(t.blocked_reason) : "");
    const line = clip(prefix ? (rawBody ? `${prefix} · ${rawBody}` : prefix) : rawBody, ROW_CHARS);
    const evUrl = e?.evidence ? evidenceUrl(e.evidence) : null;
    const extraLinks = this.artifactLinks(c.artifacts, "art-" + t.thread, evUrl);
    const confirming = this.confirmWithdraw === t.thread;
    return v_flex().id("task-" + t.thread).gap(6).w_full().px(14).pt(SPACE.s3).pb(10).border_b(1).border_color(INK.hair).cursor_pointer().hover((s) => s.bg(INK.hover)).on_click((_e, cx) => (compact ? this.toggleUnfold(t.thread, cx) : this.toggleExpand(t.thread, cx)))
      .child(h_flex().items_center().gap(SPACE.s2).w_full().child(hwLed(badgeOverride.terminal ? (INK.alert ?? DARK.blocked) : badgeOverride.tone, badgeOverride.tone !== "offline")).child(div().flex_1().min_w(0).truncate().text_size(TYPE.ui.size).font_semibold().child(t.title ?? t.thread)).child(this.statusBadge(t, badgeOverride)).child(this.meta(age(t.updated, now))).when(compact, (el) => el.child(this.collapseKey(t))))
      .when(Boolean(line), (el) => el.child(div().w_full().whitespace_normal().text_size(12.5).line_height("19px").text_color(INK.muted).child(line)))
      .when(Boolean(e?.evidence), (el) => el.child(this.evidenceBar(e.evidence, "task-" + t.thread)))
      .when(Boolean(extraLinks), (el) => el.child(extraLinks))
      .child(h_flex().items_center().gap(10).w_full().pt(1)
        .when(Boolean(terminal), (el) => el.child(this.action("at-" + t.thread, "@" + terminal, (cx) => this.focus(terminal, cx))))
        .when(Boolean(past), (el) => el.child(this.pastTag(t, past)))
        .when(count > 0, (el) => el.child(this.action("th-" + t.thread, open ? tr("Hide · {0} events", count) : trn(count, "{0} event", "{0} events"), (cx) => this.toggleExpand(t.thread, cx), open ? INK.foreground : INK.dim)))
        .when(this.repo === null, (el) => el.child(this.meta("#" + t.repo)))
        .child(div().flex_1())
        .when(this.on("引用"), (q) => q.child(this.action("cite-" + t.thread, this.word("引用", tr("Quote")), (cx) => this.citeThread(t, cx))))
        .when(withdrawable, (el) => el.child(this.action("wd-" + t.thread, confirming ? tr("Confirm withdraw") : tr("Withdraw"), (cx) => this.withdrawThread(t, cx), confirming ? INK.blocked : INK.dim)))
        .when(isSnoozed, (el) => el.child(this.action("unsnz-" + t.thread, tr("Unsnooze"), (cx) => this.unsnoozeThread(t, cx), INK.foreground))))
      .when(open, (el) => el.child(this.timeline(t, events, now)));
  }

  empty(text) {
    const l = this.loaded ? text : tr("Loading…");
    return INK.clean ? div().w_full().pt(40).flex().justify_center().text_size(12.5).text_color(INK.dim).child(l) : div().pt(SPACE.s6).text_size(TYPE.meta.size).font_family(MONO).text_color(INK.dim).child(l);
  }

  scopeControl() {
    const now = Date.now(), open = this.scopeOpen, offBlocked = offScopeBlocked(this.threads.filter((t) => !(this.snoozed[t.thread] > now)), this.repo);
    return h_flex().id("scope-toggle").flex_none().h(28).px(SPACE.s2).mr(-SPACE.s1).gap(SPACE.s1).items_center().rounded(14).cursor_pointer().text_color(open ? INK.foreground : INK.muted)
      .hover((s) => s.bg(INK.hover).text_color(INK.foreground)).tooltip(open ? tr("Close project list") : tr("Pick a project")).on_click((_e, cx) => this.toggleScope(cx))
      .child(div().max_w(92).truncate().text_size(TYPE.meta.size).child(this.repo ?? tr("All")))
      .when(offBlocked > 0, (el) => el.child(txt("+" + offBlocked, 10.5, tinted() ? INK.blocked : INK.dim).font_medium()))
      .child(txt(open ? "▴" : "▾", 10, open ? INK.foreground : INK.dim));
  }

  scopeDrawer(chips) {
    const clean = INK.clean, fill = softFill();
    return h_flex().id("scope-bar").flex_none().flex_wrap().items_center()
      .when(clean, (el) => el.px(18).pt(0).pb(10).gap(6).bg(INK.chrome)).when(!clean, (el) => el.px(SPACE.s3).py(SPACE.s2).gap(2))
      .children(chips.map((c) => {
        const on = this.repo === c.repo;
        return h_flex().id("scope-" + (c.repo ?? "all")).flex_none().h(CONTROL.s).px(clean ? 10 : 9).gap(5).items_center().rounded(clean ? RADIUS.l : 5).cursor_pointer()
          .bg(on ? INK.well : clean ? fill : CLEAR).when(!clean, (el) => el.border(1).border_color(on ? INK.edge : CLEAR))
          .text_color(on ? INK.foreground : INK.muted).when(!on, (el) => el.hover((s) => s.bg(INK.hover).text_color(INK.foreground)))
          .on_click((_e, cx) => this.pickScope(c.repo, cx))
          .child(div().text_size(11.5).when(on, (el) => el.font_medium()).child(c.repo ? c.label : tr("All")))
          .when(c.blocked > 0, (el) => el.child(clean ? txt(String(c.blocked), 10.5, tinted() ? INK.blocked : INK.dim) : flexCenter().h(15).min_w(15).px(SPACE.s1).rounded_full().bg(INK.blocked).text_size(9.5).font_semibold().text_color("#ffffff").child(String(c.blocked))));
      }));
  }

  deliverableSection(key, title, items, now, { folded = false, searching = false, first = false, fresh = null } = {}) {
    if (!items.length) return null;
    const clean = INK.clean, limKey = (searching ? "q:" : "") + key;
    if (folded && !searching) {
      const open = this.openSections.has(key);
      const { shown, rest } = open ? sliceGroup(items, this.groupLimitOf(limKey)) : { shown: [], rest: 0 };
      const bar = h_flex().id("sec-" + key).mx(clean ? 14 : 10).mt(6).h(30).px(10).rounded(9).items_center().gap(6).cursor_pointer()
        .text_size(11.5).text_color(open ? INK.muted : INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground))
        .on_click((_e, cx) => this.toggleSection(key, cx))
        .child(div().flex_1().child(`${title} (${items.length})`))
        .child(txt(open ? "▴" : "▾", 11));
      if (!open) return bar;
      return v_flex().id("grp-" + key).w_full()
        .child(bar)
        .children(clean ? divided(shown, (c, f) => this.taskCard(c, now, f, key)) : shown.map((c) => this.taskCard(c, now, false, key)))
        .when(rest > 0, (el) => el.child(flexCenter().id("more-" + key).mx(18).mt(6).mb(SPACE.s1).h(28).rounded(10).cursor_pointer().text_size(11.5).text_color(INK.dim).bg(clean ? softFill() : INK.well).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => this.moreGroup(limKey, cx)).child(tr("Show more"))));
    }
    const aged = fresh != null && !searching, all = this.groupLimits.get(limKey) === true;
    const { shown, rest } = sliceGroup(items, aged ? (all || fresh) : this.groupLimitOf(limKey));
    const expandedMore = aged ? all && items.length > fresh : this.groupLimitOf(limKey) > GROUP_ROWS && items.length > GROUP_ROWS;
    const more = aged ? (cx) => { this.groupLimits.set(limKey, true); cx.notify(); } : (cx) => this.moreGroup(limKey, cx);
    return v_flex().id("grp-" + key).w_full()
      .child(h_flex().id("hdr-" + key).px(clean ? 18 : 14).pt(first ? SPACE.s1 : 14).pb(SPACE.s1).items_center().gap(6)
        .child(txt(title, 11.5, INK.dim).font_medium())
        .child(txt(String(items.length), 11, INK.dim)))
      .children(clean ? divided(shown, (c, f) => this.taskCard(c, now, f, key)) : shown.map((c) => this.taskCard(c, now, false, key)))
      .when(rest > 0, (el) => el.child(flexCenter().id("more-" + key).mx(18).mt(6).mb(SPACE.s1).h(28).rounded(10).cursor_pointer().text_size(11.5).text_color(INK.dim).bg(clean ? softFill() : INK.well).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => more(cx)).child(aged ? tr("+{0} older", rest) : tr("Show more"))))
      .when(rest === 0 && expandedMore, (el) => el.child(flexCenter().id("less-" + key).mx(18).mt(SPACE.s1).mb(SPACE.s1).h(26).rounded(10).cursor_pointer().text_size(11).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => this.resetGroup(limKey, cx)).child(tr("Show less"))));
  }

  groupsFor(threads, now, query = "") {
    const bucket = Math.floor(now / 60_000), key = `${this.dataRev}|${this.snoozeRev}|${this.repo}|${query}|${bucket}`;
    if (this.streamCache?.key !== key) this.streamCache = { key, groups: deliverableGroups(threads, this.events, { now, snoozed: this.snoozed, query }) };
    return this.streamCache.groups;
  }

  body(now, threads) {
    const clean = INK.clean;
    if (this.tab === "outline") return this.outliner.body();
    if (this.tab === "pending") {
      const groups = this.groupsFor(threads, now, "");
      const pending = groups.needsYou.map((c) => c.thread), stuck = this.stuck(threads), unsent = this.unsent(threads);
      return v_flex().id("pending-list").flex_1().min_h(0).overflow_y_scrollbar().pb(20).when(clean, (el) => el.bg(INK.chrome))
        .when(pending.length === 0 && !stuck.length && !unsent.length, (el) => el.child(v_flex().px(18).items_center().gap(10)
          .child(this.empty(tr("No pending decisions")))
          .when(groups.snoozed.length > 0, (x) => x.child(div().id("goto-snoozed").px(10).py(SPACE.s1).rounded(RADIUS.m).cursor_pointer().text_size(11.5).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => { this.tab = "stream"; this.openSections.add("snoozed"); cx.notify(); }).child(tr("{0} snoozed · View", groups.snoozed.length))))))
        .children(unsent.map((x, i) => this.unsentCard(x, i === 0)))
        .children(stuck.map((x, i) => this.stuckCard(x, i === 0 && !unsent.length)))
        .children(clean ? divided(pending, (t, f) => this.pendingCard(t, now, f && !stuck.length && !unsent.length)) : pending.map((t) => this.pendingCard(t, now)));
    }
    const query = this.search.value(), skey = `${this.repo}|${query}`;
    if (skey !== this.streamKey) { this.streamKey = skey; this.streamLimit = 25; this.showDormant = false; this.groupLimits.clear(); this.confirmWithdraw = null; }
    const groups = this.groupsFor(threads, now, query), searching = Boolean(query.trim());
    const sections = [];
    if (searching) {
      for (const [k, label] of [["needsYou", tr("Inbox")], ["live", tr("Live")], ["failed", tr("Failed or stopped")], ["unverified", tr("Unverified")], ["verified", tr("Verified")], ["snoozed", tr("Snoozed")]]) {
        const el = this.deliverableSection(k, label, groups[k], now, { folded: false, searching: true, first: sections.length === 0 });
        if (el) sections.push(el);
      }
    } else {
      const live = this.deliverableSection("live", tr("Live"), groups.live, now, { first: true });
      const unverified = this.deliverableSection("unverified", tr("Unverified"), groups.unverified, now, { first: !live && !groups.failed.length, fresh: freshCount(groups.unverified, now) });
      const failed = this.deliverableSection("failed", tr("Failed or stopped"), groups.failed, now, { first: !live });
      const foldedOrder = [["verified", tr("Verified")], ["snoozed", tr("Snoozed")]];
      const foldedEls = foldedOrder.map(([k, label]) => this.deliverableSection(k, label, groups[k], now, { folded: true })).filter(Boolean);
      if (live) sections.push(live);
      else if (failed || unverified || foldedEls.length) sections.push(div().px(18).pt(14).pb(6).text_size(11.5).text_color(INK.dim).child(tr("Nothing live")));
      if (failed) sections.push(failed);
      if (unverified) sections.push(unverified);
      if (foldedEls.length) sections.push(v_flex().w_full().pt(sections.length ? SPACE.s2 : 0).children(foldedEls));
    }
    return v_flex().flex_1().min_h(0).gap(clean ? 0 : SPACE.s2).when(clean, (el) => el.bg(INK.chrome))
      .child(clean
        ? h_flex().flex_none().px(18).pt(2).pb(10).child(h_flex().flex_1().h(34).pl(14).pr(7).gap(SPACE.s2).items_center().rounded(17).bg(softFill())
            .when(INK.surfaceSubtle === INK.chrome, (el) => el.border(1).border_color(subtleRule())).child(txt("⌕", 13))
            .child(Input.new(this.search).flex_1().h(26).bg(CLEAR).border_0().text_color(INK.foreground).text_size(12.5))
            .when(Boolean(query), (el) => el.child(flexCenter().id("search-clear").size(20).rounded(10).cursor_pointer().text_size(TYPE.meta.size).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => { this.search.set_value(""); cx.notify(); }).child("×"))))
        : div().flex_none().px(14).child(hwGroove(Input.new(this.search).h(30).px(10))))
      .child(v_flex().id("stream-list").flex_1().min_h(0).overflow_y_scrollbar().pb(20).when(!clean, (el) => el.border_t(1).border_color(INK.hair))
        .when(sections.length === 0, (el) => el.child(div().px(18).child(this.empty(searching ? tr("No matching threads") : tr("No threads yet")))))
        .children(sections));
  }

  render() {
    skin();
    if (custom().tab !== this.firstTab) { if (this.firstTab !== undefined) this.tab = custom().tab; this.firstTab = custom().tab; }
    const clean = INK.clean, now = Date.now(), space = spaces().find((s) => s.active), key = space ? space.id ?? space.name : "";
    if (this.loaded && !this.error && key !== this.spaceKey) { this.spaceKey = key; this.repo = defaultScope(space, this.threads); this.scopeOpen = false; }
    if (this.tab !== "stream") { this.streamLimit = 25; this.showDormant = false; this.confirmWithdraw = null; }
    const vkey = `${this.dataRev}|${this.snoozeRev}|${this.repo}|${key}`;
    if (this.viewCache?.key !== vkey) {
      const threads = inScope(this.threads, this.repo);
      const chips = scopeChips(this.threads, this.repo).map((c) => {
        if (!c.blocked) return c;
        const snz = this.threads.filter((t) => (!c.repo || t.repo === c.repo) && t.status.startsWith("BLOCKED") && this.snoozed[t.thread] > now).length;
        return snz ? { ...c, blocked: Math.max(0, c.blocked - snz) } : c;
      });
      const pending = pendingOf(threads).filter((t) => !(this.snoozed[t.thread] > now)).length + this.stuck(threads).length + this.unsent(threads).filter((x) => x.why !== "working").length;
      this.viewCache = { key: vkey, chips, threads, pending };
    }
    const { chips, threads, pending } = this.viewCache, notice = this.error ? { ok: false, text: tr("Feed read failed · {0}", this.error) } : liveReceipt(this.receipt, now);
    const queued = this.outliner.queued(), floating = props()?.floating === true;
    const head = clean
      ? h_flex().flex_none().h(BAR_H).px(14).gap(SPACE.s1).items_center().bg(INK.chrome).children(this.tabs(pending, queued)).child(div().flex_1()).child(this.scopeControl()).when(floating, (el) => el.child(this.closeKey()))
      : h_flex().flex_none().h(44).px(14).gap(6).items_center().bg(INK.chrome).border_b(1).border_color(INK.hair).child(hwSegments().child(this.tabKey("pending", `Inbox (${pending})`, INK.blocked)).child(this.tabKey("stream", tr("Threads"), INK.working)).child(this.tabKey("outline", queued ? `Outline (${queued})` : tr("Outline"), INK.accent))).child(div().flex_1()).child(hwReadout(`${threads.length} threads${this.error ? " · read failed" : ""}`));
    const passing = clean && Boolean(notice) && !this.error;
    const note = notice && h_flex().id("notice").when(passing, (n) => n.absolute().left(0).right(0).bottom(12).shadow_md()).flex_none().mx(clean ? 18 : 14).mb(clean ? SPACE.s2 : 0).items_center().gap(7).px(clean ? SPACE.s3 : 10).h(clean ? 30 : 26).rounded(clean ? 10 : RADIUS.s).bg(passing ? INK.chrome : clean ? softFill() : INK.well).when(passing, (n) => n.border(1).border_color(INK.hair)).child(div().size(5).flex_none().rounded_full().bg(notice.ok ? (clean && !tinted() ? INK.muted : INK.working) : INK.blocked)).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(notice.ok ? INK.muted : INK.blocked).child(notice.text));
    return v_flex().relative().size_full().min_h(0).gap(clean ? 0 : 10).bg(INK.chrome).text_color(INK.foreground)
      .when(floating, (el) => el.rounded(14).border(1).border_color(INK.hair).shadow_lg().overflow_hidden())
      .child(head)
      .when(clean && this.scopeOpen, (el) => el.child(this.scopeDrawer(chips)))
      .when(Boolean(notice) && !passing, (el) => el.child(note))
      .when(!clean, (el) => el.child(this.scopeDrawer(chips)))
      .child(this.body(now, threads))
      .when(passing, (el) => el.child(note));
  }
}
