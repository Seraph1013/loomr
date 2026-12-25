import * as D from "./core/design.js";
import { BAR, CARD, CLEAR, CONTROL, DIALOG, ICON_SIZE, NUDGE, RADIUS, SPACE } from "./core/design.js";
import { View, svg } from "gpui-kit";
import { InputState, Input } from "gpui-base";
import { div, v_flex, h_flex, skin, look, host, inner, custom, passOn, winHost, agentStates } from "./ui.js";
import { buttonOf } from "./core/custom.js";
import { exec, home, checking, agents, panes, run, window, watchFolder, nextCommand, spaces, shared, setShared, readTextFile, writeTextFile, props, closeOverlay } from "herdr";
import { MONO } from "./kit/tokens.js";
import { feedBin, stateDir, loadFeed, pendingOf, deliverableGroups, GROUP_ROWS, SNOOZE_1D_MS, SNOOZE_3D_MS, QUOTE_SHARED_KEY, snoozeFile, parseSnooze, pruneSnooze, setSnoozeEntry, nextSnoozeExpiry, quoteTextFor, sliceGroup, firstLine, taskStatus, eventBodyText, evidenceUrl, historySlice, HISTORY_PAGE, HISTORY_STEP, plain, calmText, summaryOf, SUMMARY_CHARS, foldHint, bodyOf, eventLines, ACTION, JUDGED, postByline, deliverReply, terminalAlert, blockedTag, age, clip, inScope, offScopeBlocked, choicesOf, choiceSays, defaultScope, scopeChips, receiptOf, liveReceipt, openTarget, stuckOf, unsentOf, unsentWhy, cardStatus, isCompactGroup, compactRow, rowTerminal, pastWorker, freshCount, focusCommand } from "./core/view.js";
import { OutlineTab } from "./outline-tab.js";
import { stateChange, outlinesDir } from "./outline.js";
import { LimitsBlock } from "./limits.js";
import { SaidBlock } from "./said.js";
import { GATE_SHORT, GATE_TITLE, GATE_SAY } from "./core/gate.js";
import { tr, trn, live, forget, langNow, relabel } from "./core/i18n.js";
import { held } from "./core/hold.js";

const starts = () => shared("loomr.lead.starts");
const isPendingNow = (t) => String(t.status).startsWith("BLOCKED");
const receiptNow = (ok, text) => receiptOf(ok, text, Date.now());

const TICK_MS = 1000, REFRESH_MS = 5000, QUIET_MS = 10_000, OWN_TOUCH_MS = 700, ROW_CHARS = 280, GROUP_STEP = 25;
const THREAD_H = CONTROL.m + SPACE.s2, APPROVE_SETTLE_MS = 600;
const stopOnly = (_e, cx) => cx.stop_propagation();

export default class Spec01Panel extends View {
  init(_props, cx) {
    this.tab = custom().tab; this.repo = null; this.scopeOpen = false; this.spaceKey = undefined;
    this.threads = []; this.events = new Map(); this.dataRev = 0; this.viewCache = null; this.streamCache = null; this.streamLimit = 25; this.streamKey = ""; this.showDormant = false;
    this.historyLimits = new Map(); this.loadingThreads = new Map();
    this.snoozed = {}; this.snoozeRaw = null; this.snoozeLoaded = false; this.snoozeRev = 0; this.nextWake = null;
    this.openSections = new Set(); this.groupLimits = new Map(); this.confirmWithdraw = null; this.withdrawing = new Map();
    this.loaded = false; this.loading = 0; this.dirty = true; this.lastLoad = 0; this.error = null; this.receipt = null;
    this.limits = []; this.limitAsks = {};
    this.expanded = new Set(); this.unfolded = new Set(); this.fullBodies = new Set(); this.reply = null; this.inputs = new Map(); this.picks = new Map(); this.sentPicks = new Map(); this.steps = new Map(); this.refusals = new Map();
    live(this, "search", () => InputState.new({ placeholder: tr("Search threads…") }), (input) => input.on("change", (_e, cx) => cx.notify()));
    this.limiter = new LimitsBlock(this); this.said = new SaidBlock(this);
    this.outliner = new OutlineTab(this, cx); this.outlinesWatched = false;
    this.rootKeys = cx.focus_handle?.() ?? null;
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

  async close(_cx) { forget(this, this.outliner, this.limiter); await this.outliner.close(); }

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
  toneColor(tone) { const t = look(); return tone === "working" ? t.done : tone === "blocked" ? t.blocked : tone === "unverified" ? t.unverified : t.dim; }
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
    this.limiter.look(cx);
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
      try { const { threads, events, limits = [], limitAsks = {}, ...desk } = await loadFeed((a) => this.feed(a), this.events, [...this.expanded], { desk: winHost() }); passOn({ ...desk, threads, events }); this.desk = desk; this.limits = limits; this.limitAsks = limitAsks; this.threads = threads; this.events = events; this.dataRev++; this.error = null; this.syncInputs(); this.said.sync(cx); const at = threads.map((t) => t.updated + t.events).join(); this.moved = at !== this.readTo; this.readTo = at; }
      catch (err) { this.error = String(err?.message ?? err); }
      this.loaded = true; if (this.loading === mine) this.loading = 0; this.lastLoad = Date.now(); this.limiter.look(cx); cx.notify();
    });
  }

  hurry(now) { return Object.keys(this.desk?.gates ?? {}).length > 0 || (starts() ?? []).some((s) => !s.up && now - s.at < 90_000); }

  syncInputs() {
    const now = Date.now();
    const want = new Set(pendingOf(this.threads).filter((t) => !(this.snoozed[t.thread] > now)).map((t) => t.thread));
    for (const kept of [this.picks, this.steps, this.refusals]) for (const id of kept.keys()) if (!want.has(id)) kept.delete(id);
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
    this.said.sync(cx); cx.notify();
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
          this.dataRev++; this.said.sync(cx);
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
    input?.set_value(""); this.refusals.delete(id); this.receipt = receiptNow(true, tr("Sending → {0}", thread.terminal ?? thread.thread)); cx.notify();
    cx.spawn(async (cx) => {
      const r = await deliverReply((a) => this.feed(a), thread, text, approve).catch((e) => ({ ok: false, step: "send", target: thread.terminal ?? thread.thread, note: String(e?.message ?? e) }));
      if (!r?.ok) { input?.set_value(text); this.sentPicks.delete(id); this.steps.delete(id); this.refusals.set(id, { at: thread.blocked_at, note: tr("Not sent: {0}", String(r?.note ?? "").replace(/^feed: /, "")) }); } else if (this.reply === id) { this.reply = null; this.syncInputs(); }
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
  mono(text, color = look().dim) { return D.small(div().flex_none().font_family(MONO), look(), color).child(text); }
  icon(name) { return svg("mods/loomr/icons/" + name + ".svg").size(ICON_SIZE).flex_none(); }
  btn(id, label, fn, opts = {}) { return D.button(div().id(id).role("button"), look(), { ...opts, fn }).child(label); }
  quiet(id, label, fn, opts = {}) { return this.btn(id, label, fn, { kind: "ghost", small: true, ...opts }); }
  key(id, name, tip, fn, opts = {}) { return D.button(div().id(id).role("button").tooltip(tip).accessibility_label(tip), look(), { kind: "ghost", icon: true, ...opts, fn }).child(this.icon(name)); }

  badge(id, terminal) { return this.quiet(id, "@" + terminal, (cx) => this.focus(terminal, cx)).font_family(MONO); }

  lines(text, ink, key) {
    const all = text.split("\n"), one = (l) => D.words(div().w_full(), look()).text_color(ink).child(l);
    return all.length === 1 ? one(text) : v_flex().w_full().children(all.map((l, i) => (l ? one(l) : div().h(SPACE.s2)).id(`line-${key}-${i}`)));
  }
  bodyText(id, key, raw, ink = look().muted, whole = null) {
    const open = this.fullBodies.has(key), s = whole === null ? bodyOf(raw) : { ...summaryOf(raw, SUMMARY_CHARS), full: whole, clipped: true }, text = open ? s.full : s.text;
    if (!text) return null;
    return v_flex().gap(SPACE.s1).w_full().items_start()
      .child(this.lines(text, ink, key))
      .when(s.clipped, (el) => el.child(this.quiet(id, open ? tr("Show less") : tr("Show more"), (cx) => this.toggleSet(this.fullBodies, key, cx)).ml(-SPACE.s2)));
  }

  button(name) { return buttonOf(custom(), name); }
  word(name, fallback) { return this.button(name).label ?? fallback; }
  on(name) { return custom().buttons["右栏卡片"].includes(name); }
  tabs(pending, queued) {
    const own = { "收件箱": () => this.panelTab("pending", this.word("收件箱", tr("Inbox")), pending, true), "线程": () => this.panelTab("stream", this.word("线程", tr("Threads"))),
      "大纲": () => this.panelTab("outline", this.word("大纲", tr("Outline")), queued) };
    return custom().buttons["右栏页签"].map((n) => {
      if (own[n]) return own[n]();
      const b = this.button(n), path = /\.svg$/.test(b.icon ?? "") ? "loomr-user/icons/" + b.icon : "mods/loomr/icons/" + (b.icon ?? "tool") + ".svg";
      return D.button(div().id("ptab-my-" + n).role("button").tooltip(b.label ?? b.tip ?? n), look(), { kind: "ghost", icon: true, fn: () => run("loomr.press:" + n) }).child(svg(path).size(ICON_SIZE));
    });
  }
  slideBack() { setShared("loomr.panel.peek", null); closeOverlay(props().overlay); setShared("loomr.switch.asked", Date.now()); }
  midway() { return Boolean(this.limiter.open() || this.steps.size || this.confirmWithdraw || this.outliner.editing) || [...this.inputs.values()].some((i) => i.value()); }
  escape() { if (props()?.floating === true && !this.midway()) this.slideBack(); }
  closeKey() { return this.key("panel-close", "close", tr("Close the panel"), () => this.slideBack()); }
  panelTab(id, label, count = 0, alert = false) {
    const t = look();
    return D.tab(h_flex().id("ptab-" + id).role("tab").aria_selected(this.tab === id), t, this.tab === id, (cx) => { this.tab = id; cx.notify(); }).child(label)
      .when(count > 0, (el) => el.child(alert ? D.badge(div(), t).child(String(count)) : D.small(div(), t).child(String(count))));
  }

  pickedOf(t) {
    const p = this.picks.get(t.thread);
    return p && p.at === t.blocked_at && choicesOf(t).some((c) => c.label === p.label) ? p.label : null;
  }
  sentPick(t) { const s = this.sentPicks.get(t.thread); return Boolean(s) && s.at === t.blocked_at; }
  pick(t, label, cx) { if (this.sentPick(t)) return; this.picks.set(t.thread, { at: t.blocked_at, label }); this.stepBack(t, cx); }
  asking(t) { const s = this.steps.get(t.thread); return s && s.at === t.blocked_at ? s.step : null; }
  stepTo(t, step, cx) { this.steps.set(t.thread, { at: t.blocked_at, step, since: Date.now() }); cx.notify(); }
  stepBack(t, cx) { this.steps.delete(t.thread); cx.notify(); }
  approve(t, e, cx) {
    const s = this.steps.get(t.thread), choice = choicesOf(t).find((c) => c.approves && (s?.label === undefined || c.label === s.label));
    if (!choice || this.asking(t) !== "approve" || this.sentPick(t) || e?.click_count > 1 || Date.now() - s.since < APPROVE_SETTLE_MS) return;
    this.sendChoice(t, choice, cx);
  }
  sendChoice(t, choice, cx, reason = "") {
    if (this.sentPick(t)) return;
    this.sentPicks.set(t.thread, { at: t.blocked_at, label: choice.label });
    if (choice.approves) this.answer(t.thread, choice.label, cx, null, true);
    else this.answer(t.thread, reason ? `${choice.label}: ${reason}` : choice.label, cx);
  }
  confirmPick(t, cx) {
    const label = this.pickedOf(t), choice = label == null ? null : choicesOf(t).find((c) => c.label === label);
    if (!choice || this.sentPick(t)) return;
    if (choice.approves) { this.stepTo(t, "approve", cx); this.steps.get(t.thread).label = label; return; }
    this.sendChoice(t, choice, cx);
  }
  refuse(t, choice, cx) { const input = this.inputs.get(t.thread), why = input?.value().trim() ?? ""; input?.set_value(""); this.sendChoice(t, choice, cx, why); }

  choices(t, list) {
    const c = look(), picked = this.pickedOf(t), round = inner(CARD.round, CARD.inset);
    return v_flex().id("choices-" + t.thread).role("radio_group").w_full().gap(SPACE.s1).children(list.map((o, i) => {
      const on = o.label === picked;
      return D.option(h_flex().id(`opt-${t.thread}-${i}`).role("radio_button").aria_selected(on).accessibility_label(choiceSays(o.label) + (o.recommended ? " · " + tr("Recommended") : "")), c, on, { round, fn: (cx) => this.pick(t, o.label, cx) })
        .child(D.radio(div(), c, on)).child(D.words(div().flex_1().min_w(0), c).text_color(c.foreground).child(choiceSays(o.label)))
        .when(o.recommended, (el) => el.child(D.small(div().flex_none().py(NUDGE.edge), c).child(tr("Recommended"))));
    }));
  }

  wide(id, label, fn, opts = {}) { return this.btn(id, label, fn, { round: inner(CARD.round, CARD.inset), ...opts }).flex_1().min_w(0); }
  limitAsk(t) { return this.limitAsks?.[t.thread]?.op ?? null; }
  approvalSays(t) {
    const op = this.limitAsk(t);
    return op === "add" ? tr("Once approved, this limit takes effect right away: for the Lead and for every new worker.") : op === "drop" ? tr("Once approved, this limit ends right away: the Lead and new workers no longer get it.") : tr("Approving tells the Lead right away.");
  }
  confirmStep(t) {
    const c = look(), round = inner(CARD.round, CARD.inset), sub = { round: inner(CARD.inset + RADIUS.s, CARD.inset) };
    return v_flex().id("approve-" + t.thread).w_full().p(SPACE.s2).gap(SPACE.s2).rounded(round).bg(c.raised)
      .child(D.words(div().w_full().px(SPACE.s1).pt(SPACE.s1), c).text_color(c.foreground).child(this.approvalSays(t)))
      .child(h_flex().w_full().gap(SPACE.s2).child(this.wide("approve-yes-" + t.thread, tr("Confirm approval"), (cx, e) => this.approve(t, e, cx), { kind: "dan", ...sub }))
        .child(this.wide("approve-no-" + t.thread, tr("Go back"), (cx) => this.stepBack(t, cx), sub)));
  }
  decide(t, choices) {
    const yes = choices.find((o) => o.approves), rest = choices.filter((o) => o !== yes), step = this.asking(t), input = this.inputs.get(t.thread);
    const sent = this.sentPick(t), said = () => this.wide("confirm-" + t.thread, tr("Answer sent. Waiting for the agent."), null, { off: true }).flex_none().w_full();
    if (step === "approve" && !sent) return this.confirmStep(t);
    if (!yes || rest.length > 1) return v_flex().w_full().gap(SPACE.s3).child(this.choices(t, choices))
      .child(sent ? said() : this.wide("confirm-" + t.thread, tr("Confirm"), (cx) => this.confirmPick(t, cx), { kind: "pri", off: this.pickedOf(t) == null }).flex_none().w_full());
    if (sent) return said();
    if (step === "refuse" && input) return this.replyBox("refuse-" + t.thread, input, choiceSays(rest[0].label), (cx) => this.refuse(t, rest[0], cx), true);
    return h_flex().id("choices-" + t.thread).w_full().gap(SPACE.s2)
      .child(this.wide("approve-" + t.thread + "-ask", choiceSays(yes.label), (cx) => { this.stepTo(t, "approve", cx); this.steps.get(t.thread).label = yes.label; }, { kind: "pri" }))
      .children(rest.map((o) => this.wide("refuse-" + t.thread + "-ask", choiceSays(o.label), (cx) => this.stepTo(t, "refuse", cx))))
      .child(this.key("write-" + t.thread, "pencil", tr("Write a reply"), (cx) => (step === "write" ? this.stepBack(t, cx) : this.stepTo(t, "write", cx)), { kind: "sec" }));
  }

  replyBox(sendId, input, label, fn, empty = false) {
    const c = look(), has = empty || Boolean(input.value().trim());
    return D.field(h_flex().w_full(), c, { round: inner(CARD.round, CARD.inset) }).pr(SPACE.s1 - NUDGE.hair).on_mouse_down("left", stopOnly).on_click(stopOnly)
      .child(D.typing(Input.new(input), c)).child(this.btn(sendId, label, fn, { small: true, kind: has && !empty ? "pri" : "sec", off: !has }));
  }

  cardBox(id) { const c = look(); return D.plate(D.card(v_flex().id(id), c), host, id, { k: custom().style.radius, fill: c.background, line: c.border }); }
  cardTop(t, kind, more, title, body, mark = null) {
    return D.cardHead(v_flex()).child(h_flex().w_full().gap(SPACE.s2).items_center().child(D.dot(div(), t.blocked)).when(Boolean(mark), (el) => el.child(mark)).child(D.small(div().flex_1().min_w(0).truncate(), t).child([kind, ...more].filter(Boolean).join(" · "))))
      .child(D.title(div().w_full(), t).child(title)).when(Boolean(body), (el) => el.child(body));
  }

  pendingCard(t, now) {
    const c = look(), input = this.inputs.get(t.thread), choices = choicesOf(t), plainly = choices.length === 1 || (choices.length === 2 && choices.some((o) => o.approves));
    const reason = t.blocked_reason ? this.bodyText("more-" + t.thread, "p:" + t.thread, t.blocked_reason) : null, step = this.asking(t), refused = this.refusals.get(t.thread);
    const free = input && !this.sentPick(t) && step !== "approve" && step !== "refuse" && (step === "write" || !(plainly && choices.some((o) => o.approves)));
    return this.cardBox("pending-" + t.thread)
      .child(this.cardTop(c, tr(blockedTag(t.blocked_kind)), [age(t.updated, now), this.repo === null ? t.repo : null], t.title ?? tr("(untitled)"), reason, this.limitAsk(t) ? D.tag(div().id("limit-tag-" + t.thread), c).child(tr("Temporary limit")) : null))
      .when(choices.length > 0, (el) => el.child(this.decide(t, choices)))
      .when(Boolean(refused) && refused.at === t.blocked_at, (el) => el.child(D.words(div().id("refused-" + t.thread).w_full().px(SPACE.s2), c).text_color(c.blocked).child(refused?.note)))
      .when(Boolean(free), (el) => el.child(this.replyBox("send-" + t.thread, input, tr("Send"), (cx) => this.send(t.thread, cx))))
      .child(h_flex().items_center().gap(SPACE.s1).w_full()
        .when(this.on("引用"), (q) => q.child(this.quiet("cite-p-" + t.thread, this.word("引用", tr("Quote")), (cx) => this.citeThread(t, cx))))
        .when(this.on("稍后 1 天"), (q) => q.child(this.quiet("snz1-" + t.thread, this.word("稍后 1 天", tr("Snooze 1 day")), (cx) => this.snoozeThread(t, SNOOZE_1D_MS, "1d", cx)).tooltip(tr("Leaves the Inbox and comes back in 1 day"))))
        .when(this.on("稍后 3 天"), (q) => q.child(this.quiet("snz3-" + t.thread, this.word("稍后 3 天", tr("Snooze 3 days")), (cx) => this.snoozeThread(t, SNOOZE_3D_MS, "3d", cx)).tooltip(tr("Leaves the Inbox and comes back in 3 days"))))
        .child(div().flex_1()).when(Boolean(t.terminal), (el) => el.child(this.badge("pb-" + t.thread, t.terminal))));
  }

  stuck(threads) { return stuckOf(threads, this.desk).filter((x) => !this.repo || x.repo === this.repo); }
  unsent(threads) { return unsentOf(threads, this.desk).filter((x) => !this.repo || x.repo === this.repo); }
  unsentCard(x) {
    const id = "unsent-" + x.thread, c = look();
    return this.cardBox(id).child(this.cardTop(c, x.title, [], tr("Your answer is saved, but has not reached the Lead yet"), D.words(div().w_full(), c).child(unsentWhy(x.why))))
      .when(Boolean(x.to) && x.why !== "no-lead", (el) => el.child(h_flex().w_full().child(this.btn(id + "-open", tr("Open terminal"), (cx) => this.focus(x.to, cx), { round: inner(CARD.round, CARD.inset) }))));
  }
  stuckCard(x) {
    const id = "stuck-" + x.terminal, c = look();
    return this.cardBox(id).child(this.cardTop(c, tr(GATE_SHORT[x.kind]), [x.name ?? "@" + x.terminal], tr(GATE_TITLE[x.kind], x.agent ?? "@" + x.terminal), D.words(div().w_full(), c).child(tr(GATE_SAY[x.kind]))))
      .child(h_flex().w_full().child(this.btn(id + "-open", tr("Open terminal"), (cx) => this.focus(x.terminal, cx), { kind: "pri", round: inner(CARD.round, CARD.inset) })));
  }

  linkPill(id, url, label = "") {
    return this.btn(id + "-open", "", (cx) => this.openArtifact(url, cx), { small: true }).w_full().justify_start().child(this.icon("link")).child(div().flex_1().min_w(0).truncate().child(label ? clip(label, 34) + " · " + url : url));
  }
  artifactLinks(artifacts, idPrefix, skipUrl = null) {
    const list = (artifacts ?? []).filter((a) => a?.url && a.url !== skipUrl).slice(0, 2);
    return list.length ? v_flex().gap(SPACE.s1).w_full().children(list.map((a, i) => this.linkPill(`${idPrefix}-${i}`, a.url, a.label))) : null;
  }
  evidenceBar(ev, idPrefix = "ev") {
    const url = evidenceUrl(ev), t = look(), ok = ev.exit === 0 || ev.exit == null;
    const mainText = [ev.summary ? calmText(ev.summary) : null, ev.cmd ? "$ " + calmText(ev.cmd) : null].filter(Boolean).join(" · ");
    const meta = [!ok && ev.exit != null ? tr("exit {0}", ev.exit) : null, ev.head ? ev.head.slice(0, 7) : null].filter(Boolean).join(" · ");
    return v_flex().gap(SPACE.s1).w_full()
      .when(Boolean(mainText || meta), (el) => el.child(D.small(h_flex().w_full().px(SPACE.s2).py(SPACE.s1).gap(SPACE.s2).items_center().rounded(RADIUS.s).bg(t.raised), t, t.muted)
        .child(this.icon(ok ? "check" : "close").text_color(ok ? t.done : t.blocked)).child(div().flex_1().min_w(0).truncate().child(mainText || tr("Verified"))).when(Boolean(meta), (x) => x.child(this.mono(meta)))))
      .when(Boolean(url), (el) => el.child(this.linkPill(idPrefix, url)));
  }

  statusBadge(t, custom = null) {
    const c = look(), { tone, terminal, ...said } = custom ?? taskStatus(t), label = tr(said.label), hot = terminal || (tone === "blocked" && !isPendingNow(t));
    const ink = tone === "blocked" || terminal ? c.blocked : tone === "working" ? c.done : tone === "unverified" ? c.unverified : c.muted;
    return D.tag(div().id("tb-" + t.thread), c, ink, tone === "offline" ? c.border : ink).when(Boolean(hot), (el) => el.tooltip(terminal ? terminalAlert(t) : label)).child(label);
  }

  timeline(t, events, now) {
    const c = look();
    if (!events.length && held(this.loadingThreads.get(t.thread), Date.now())) return D.small(div().px(SPACE.s2), c).on_click(stopOnly).child(tr("Loading history…"));
    const { items, rest } = historySlice(events, this.historyLimitOf(t.thread));
    const needs = t.needs.length ? tr("needs {0}", t.needs.map((n) => n + (t.needs_open.includes(n) ? "✗" : "✓")).join(",")) : null, header = [t.status, needs].filter(Boolean).join(" · ");
    return v_flex().gap(SPACE.s3).w_full().pl(SPACE.s3).border_l(1).border_color(c.border).on_click(stopOnly).when(Boolean(header), (el) => el.child(this.mono(header)))
      .children(items.map((e) => {
        const raw = eventBodyText(e), text = raw ? clip(calmText(raw), ROW_CHARS) : "", fold = foldHint(e);
        return v_flex().gap(SPACE.s1).w_full()
          .child(D.small(div().w_full(), c, e.kind === "blocked" ? c.blocked : c.dim).child([postByline(e), tr(ACTION[e.kind] ?? e.kind), age(e.ts, now)].filter(Boolean).join(" · ")))
          .when(Boolean(text), (el) => el.child(D.words(div().w_full(), c).text_color(c.foreground).child(text)))
          .when(Boolean(fold), (el) => el.child(this.mono(fold))).when(Boolean(e.evidence && !e.gate), (el) => el.child(this.evidenceBar(e.evidence, `tl-${t.thread}-${e.id}`)));
      }))
      .when(rest > 0, (el) => el.child(this.btn("hist-more-" + t.thread, tr("Older ({0} more)", rest), (cx) => this.moreHistory(t.thread, cx), { small: true }).self_start()));
  }

  pastTag(t, past) { return D.small(div().id("past-" + t.thread).min_w(0).truncate().px(SPACE.s2), look()).tooltip(tr("Terminal no longer live")).child(past); }
  basisTip(c) { return c.basis === "own" ? "Verified by a command the worker or Lead picked, not by the check this repo agreed on." : c.basis === "contract" ? "Verified by the repo's agreed check." : null; }
  troubleLine(c) { return c.trouble?.kind === "failed" && (c.trouble.gate || c.trouble.exit == null) ? tr("The automatic check refused this branch. {0}.", tr(JUDGED[c.trouble.gate] ?? "The attempt failed")) : c.trouble?.kind === "failed" ? tr("Its command exited {0}.", c.trouble.exit) : c.trouble ? tr("The worker's terminal closed before it delivered. Ask the Lead to dispatch it again.") : null; }
  bareTag(t) {
    const c = look();
    return D.tag(div().id("bare-" + t.thread), c, c.unverified).tooltip(tr("This worker runs without a sandbox: it can write anywhere you can, and an approval in this repo's ledger may not be yours.")).child(tr("Not isolated"));
  }

  mark(c, r) {
    const t = look(), id = "rowmark-" + c.thread.thread, slot = h_flex().id(id).size(ICON_SIZE).flex_none().items_center().justify_center().tooltip(tr(this.basisTip(c) ?? r.label));
    if (c.trouble) return slot.child(this.icon("close").text_color(t.blocked));
    if (r.mark && !r.own) return slot.child(this.icon("check").text_color(t.done));
    return slot.child(D.dot(div(), r.own || r.tone === "unverified" ? t.unverified : r.tone === "blocked" ? t.blocked : r.tone === "working" ? t.done : t.dim));
  }
  foldedRow(c, now, group = null) {
    const t = c.thread, p = look(), r = compactRow(c, group, now);
    return D.press(D.row(h_flex().id("row-" + t.thread).role("button").w_full(), p, { ink: p.foreground }).h(THREAD_H).px(SPACE.s2 - NUDGE.edge).border(2).border_color(CLEAR), p, (cx) => this.toggleUnfold(t.thread, cx))
      .child(this.mark(c, r)).child(div().flex_1().min_w(0).truncate().child(r.title))
      .when(c.unconfined, (el) => el.child(this.bareTag(t)))
      .when(Boolean(r.own), (el) => el.child(D.tag(div(), p, p.unverified).child(tr("own check"))))
      .when(Boolean(c.trouble), (el) => el.child(this.statusBadge(t, cardStatus(c, group, now)))).child(D.small(div().flex_none(), p).child(r.time));
  }

  taskCard(c, now, group = null) {
    const { thread: t, event: e, count, matchedHistory } = c, p = look(), events = this.events.get(t.thread)?.events ?? [];
    const grp = group ?? c.group ?? null, compact = isCompactGroup(grp);
    if (compact && !this.unfolded.has(t.thread)) return this.foldedRow(c, now, grp);
    const open = this.expanded.has(t.thread), terminal = rowTerminal(t, e), past = terminal ? null : pastWorker(t, e, events);
    const isSnoozed = grp === "snoozed" && Boolean(c.snoozedUntil), withdrawable = (grp === "unverified" || grp === "failed") && this.on("撤回");
    const prefix = e ? [postByline(e), tr(ACTION[e.kind] ?? e.kind)].filter(Boolean).join(" · ") : "";
    const rawBody = e ? eventBodyText(e) : (t.blocked_reason ? plain(t.blocked_reason) : "");
    const line = prefix ? (rawBody ? `${prefix} · ${rawBody}` : prefix) : rawBody, bodyKey = e ? `s:${t.thread}:${e.id}` : `s:${t.thread}`;
    const whole = eventLines(e), bodyEl = line ? this.bodyText("more-task-" + t.thread, bodyKey, line, undefined, whole && [prefix, whole].filter(Boolean).join(" · ")) : null, fold = e && this.fullBodies.has(bodyKey) ? foldHint(e) : null;
    const extraLinks = this.artifactLinks(c.artifacts, "art-" + t.thread, e?.evidence ? evidenceUrl(e.evidence) : null);
    const said = open ? this.said.render(t, events) : null, confirming = this.confirmWithdraw === t.thread, busyWithdraw = held(this.withdrawing.get(t.thread), Date.now());
    const flip = (cx) => (compact ? this.toggleUnfold(t.thread, cx) : this.toggleExpand(t.thread, cx));
    return this.cardBox("task-" + t.thread)
      .child(D.cardHead(v_flex())
        .child(h_flex().items_center().gap(SPACE.s2).w_full().when(c.unconfined, (el) => el.child(this.bareTag(t))).child(this.statusBadge(t, cardStatus(c, grp, now)))
          .child(D.small(div().flex_1().min_w(0).truncate(), p).child([age(t.updated, now), this.repo === null ? t.repo : null].filter(Boolean).join(" · ")))
          .child(this.key((compact ? "collapse-" : "expand-") + t.thread, compact || open ? "chevron-up" : "chevron-down", compact ? tr("Collapse") : open ? tr("Hide · {0} events", count) : trn(count, "{0} event", "{0} events"), flip, { small: true })))
        .child(D.title(div().w_full(), p).child(t.title ?? t.thread))
        .when(Boolean(matchedHistory && e), (el) => el.child(D.small(div(), p, p.foreground).child(tr("Matched history · {0}", age(e?.ts, now)))))
        .when(Boolean(this.troubleLine(c)), (el) => el.child(D.words(div().w_full(), p).text_color(p.blocked).child(this.troubleLine(c))))
        .when(c.basis === "own", (el) => el.child(D.small(div().w_full().whitespace_normal(), p).child(tr(this.basisTip(c)))))
        .when(Boolean(bodyEl), (el) => el.child(bodyEl)).when(Boolean(fold), (el) => el.child(this.mono(fold))))
      .when(Boolean(e?.evidence && !e.gate), (el) => el.child(this.evidenceBar(e.evidence, "task-" + t.thread)))
      .when(Boolean(extraLinks), (el) => el.child(extraLinks))
      .when(open && Boolean(said), (el) => el.child(said)).when(open, (el) => el.child(this.timeline(t, events, now)))
      .child(h_flex().items_center().gap(SPACE.s1).w_full()
        .when(Boolean(terminal), (el) => el.child(this.badge("at-" + t.thread, terminal))).when(Boolean(past), (el) => el.child(this.pastTag(t, past)))
        .when(count > 0, (el) => el.child(this.quiet("th-" + t.thread, open ? tr("Hide · {0} events", count) : trn(count, "{0} event", "{0} events"), (cx) => this.toggleExpand(t.thread, cx))))
        .child(div().flex_1())
        .when(this.on("引用"), (q) => q.child(this.quiet("cite-" + t.thread, this.word("引用", tr("Quote")), (cx) => this.citeThread(t, cx))))
        .when(withdrawable && confirming, (el) => el.child(this.quiet("wd-ok-" + t.thread, tr("Confirm withdraw"), (cx) => this.withdrawThread(t, cx), { kind: "dan" })).child(this.quiet("wd-no-" + t.thread, tr("Cancel"), (cx) => this.cancelWithdraw(cx))))
        .when(withdrawable && !confirming, (el) => el.child(this.quiet("wd-" + t.thread, busyWithdraw ? tr("Withdrawing…") : this.word("撤回", tr("Withdraw")), (cx) => this.withdrawThread(t, cx), { off: busyWithdraw })))
        .when(isSnoozed, (el) => el.child(this.quiet("unsnz-" + t.thread, tr("Unsnooze"), (cx) => this.unsnoozeThread(t, cx)))));
  }

  empty(text) { return D.words(div().w_full().py(SPACE.s8).text_center(), look()).text_color(look().dim).child(this.loaded ? text : tr("Loading…")); }

  scopeControl() {
    const now = Date.now(), open = this.scopeOpen, offBlocked = offScopeBlocked(this.threads.filter((t) => !(this.snoozed[t.thread] > now)), this.repo), t = look();
    return this.btn("scope-toggle", div().max_w(92).truncate().child(this.repo ?? tr("All")), (cx) => this.toggleScope(cx), { kind: "ghost" }).font_weight(400).tooltip(open ? tr("Close project list") : tr("Pick a project"))
      .when(offBlocked > 0, (el) => el.child(D.small(div(), t, t.blocked).child("+" + offBlocked))).child(this.icon(open ? "chevron-up" : "chevron-down"));
  }
  scopeDrawer(chips) {
    const t = look(), entry = this.limiter.entry();
    return h_flex().id("scope-bar").flex_none().flex_wrap().items_center().px(SPACE.s2).pb(SPACE.s2).gap(SPACE.s1).children(chips.map((c) => {
      const on = this.repo === c.repo;
      return this.btn("scope-" + (c.repo ?? "all"), c.repo ? c.label : tr("All"), (cx) => this.pickScope(c.repo, cx), { small: true, kind: on ? "sec" : "ghost" })
        .when(c.blocked > 0, (el) => el.child(D.badge(div(), t).child(String(c.blocked))));
    })).when(Boolean(entry), (el) => el.child(entry));
  }

  groupHead(key, name, n) { return D.small(div().id("hdr-" + key).px(SPACE.s2).pt(SPACE.s3).pb(SPACE.s1).font_medium(), look()).child(`${name} ${n}`); }
  deliverableSection(key, name, items, now, { folded = false, searching = false, fresh = null } = {}) {
    if (!items.length) return null;
    const t = look(), limKey = (searching ? "q:" : "") + key, cards = (shown) => v_flex().w_full().gap(SPACE.s1).children(shown.map((c) => this.taskCard(c, now, key)));
    const act = (id, label, fn) => h_flex().w_full().px(SPACE.s2).pt(SPACE.s1).child(this.btn(id, label, fn, { small: true }));
    if (folded && !searching) {
      const open = this.openSections.has(key), { shown, rest } = open ? sliceGroup(items, this.groupLimitOf(limKey)) : { shown: [], rest: 0 };
      const bar = D.press(D.row(h_flex().id("sec-" + key).role("button").w_full(), t, { ink: t.dim }).px(SPACE.s2 - NUDGE.edge).border(2).border_color(CLEAR), t, (cx) => this.toggleSection(key, cx))
        .child(this.icon(open ? "chevron-down" : "chevron-right")).child(div().flex_1().child(open ? tr("Fold") : trn(items.length, "Show {0}", "Show {0}")));
      const head = this.groupHead(key, name, items.length);
      return open ? v_flex().id("grp-" + key).w_full().child(head).child(bar).child(cards(shown)).when(rest > 0, (el) => el.child(act("more-" + key, tr("Show more"), (cx) => this.moreGroup(limKey, cx)))) : v_flex().w_full().child(head).child(bar);
    }
    const aged = fresh != null && !searching, all = this.groupLimits.get(limKey) === true;
    const { shown, rest } = sliceGroup(items, aged ? (all || fresh) : this.groupLimitOf(limKey));
    const expandedMore = aged ? all && items.length > fresh : this.groupLimitOf(limKey) > GROUP_ROWS && items.length > GROUP_ROWS;
    const more = aged ? (cx) => { this.groupLimits.set(limKey, true); cx.notify(); } : (cx) => this.moreGroup(limKey, cx);
    return v_flex().id("grp-" + key).w_full()
      .child(this.groupHead(key, name, items.length)).child(cards(shown))
      .when(rest > 0, (el) => el.child(act("more-" + key, aged ? tr("+{0} older", rest) : tr("Show more"), more)))
      .when(rest === 0 && expandedMore, (el) => el.child(act("less-" + key, tr("Show less"), (cx) => this.resetGroup(limKey, cx))));
  }

  groupsFor(threads, now, query = "") {
    const bucket = Math.floor(now / 60_000), key = `${this.dataRev}|${this.snoozeRev}|${this.repo}|${query}|${bucket}`;
    if (this.streamCache?.key !== key) this.streamCache = { key, groups: deliverableGroups(threads, this.events, { now, snoozed: this.snoozed, query }) };
    return this.streamCache.groups;
  }

  body(now, threads) {
    if (this.tab === "outline") return this.outliner.body();
    const t = look(), list = (id) => v_flex().id(id).flex_1().min_h(0).overflow_y_scrollbar().px(SPACE.s2).pb(SPACE.s4);
    if (this.tab === "pending") {
      const groups = this.groupsFor(threads, now, "");
      const pending = groups.needsYou.map((c) => c.thread), stuck = this.stuck(threads), unsent = this.unsent(threads);
      return list("pending-list").gap(SPACE.s2)
        .when(pending.length === 0 && !stuck.length && !unsent.length, (el) => el.child(v_flex().items_center()
          .child(this.empty(tr("No pending decisions")))
          .when(groups.snoozed.length > 0, (x) => x.child(this.btn("goto-snoozed", tr("{0} snoozed · View", groups.snoozed.length), (cx) => { this.tab = "stream"; this.openSections.add("snoozed"); cx.notify(); }, { small: true })))))
        .children(unsent.map((x) => this.unsentCard(x))).children(stuck.map((x) => this.stuckCard(x))).children(pending.map((x) => this.pendingCard(x, now)));
    }
    const query = this.search.value(), skey = `${this.repo}|${query}`;
    if (skey !== this.streamKey) { this.streamKey = skey; this.streamLimit = 25; this.showDormant = false; this.groupLimits.clear(); this.confirmWithdraw = null; }
    const groups = this.groupsFor(threads, now, query), searching = Boolean(query.trim()), limits = searching ? null : this.limiter.render(now);
    const names = { needsYou: tr("Inbox"), live: tr("Live"), failed: tr("Failed or stopped"), unverified: tr("Unverified"), verified: tr("Verified"), snoozed: tr("Snoozed") }, sections = [];
    const add = (k, opts) => { const el = this.deliverableSection(k, names[k], groups[k], now, opts); if (el) sections.push(el); return Boolean(el); };
    if (searching) for (const k of Object.keys(names)) add(k, { searching: true });
    else {
      if (!add("live") && ["failed", "unverified", "verified", "snoozed"].some((k) => groups[k].length)) sections.push(D.small(div().px(SPACE.s2).pt(SPACE.s3), t).child(tr("Nothing live")));
      add("failed"); add("unverified", { fresh: freshCount(groups.unverified, now) }); add("verified", { folded: true }); add("snoozed", { folded: true });
    }
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(SPACE.s2).pb(SPACE.s1).child(D.field(h_flex().id("thread-search").flex_1(), t).pr(SPACE.s1 - NUDGE.hair).child(this.icon("search")).child(D.typing(Input.new(this.search), t))
        .when(Boolean(query), (el) => el.child(this.key("search-clear", "close", tr("Clear"), (cx) => { this.search.set_value(""); cx.notify(); }, { small: true })))))
      .child(list("stream-list").when(Boolean(limits), (el) => el.child(limits)).when(sections.length === 0, (el) => el.child(this.empty(searching ? tr("No matching threads") : tr("No threads yet")))).children(sections));
  }

  notice(notice) {
    const t = look();
    return D.toast(h_flex().id("notice"), t).absolute().left(SPACE.s2).right(SPACE.s2).bottom(SPACE.s2)
      .child(this.icon(notice.ok ? "check" : "close").text_color(notice.ok ? t.done : t.blocked)).child(div().flex_1().min_w(0).whitespace_normal().child(notice.text))
      .child(this.key("notice-close", "close", tr("Close"), (cx) => { this.receipt = null; cx.notify(); }, { small: true }));
  }

  hearEscape(cx) {
    const at = shared("loomr.panel.escape") ?? 0, was = this.escapedAt;
    this.escapedAt = at;
    if (was !== undefined && at !== was) cx?.timer?.after?.(0, () => this.escape());
  }

  render(cx) {
    skin(); this.hearEscape(cx);
    if (custom().tab !== this.firstTab) { if (this.firstTab !== undefined) this.tab = custom().tab; this.firstTab = custom().tab; }
    const t = look(), now = Date.now(), space = spaces().find((s) => s.active), key = space ? space.id ?? space.name : "";
    if (this.loaded && !this.error && key !== this.spaceKey) { this.spaceKey = key; this.repo = defaultScope(space, this.threads); this.scopeOpen = false; }
    this.limiter.sync();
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
    const { chips, threads, pending } = this.viewCache, notice = liveReceipt(this.receipt, now), floating = props()?.floating === true;
    return v_flex().relative().size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .when(floating, (el) => { if (this.rootKeys) el.track_focus(this.rootKeys); return el.on_key_down((e, cx) => { if (e?.key === "escape") { cx.stop_propagation?.(); this.escape(); } }); })
      .when(floating, (el) => el.rounded(DIALOG.round).border(1).border_color(t.border).overflow_hidden())
      .child(h_flex().flex_none().h(BAR).px(SPACE.s2).gap(SPACE.s1).items_center().children(this.tabs(pending, this.outliner.queued())).child(div().flex_1()).child(this.scopeControl()).when(floating, (el) => el.child(this.closeKey())))
      .when(this.scopeOpen, (el) => el.child(this.scopeDrawer(chips)))
      .when(Boolean(this.error), (el) => el.child(D.words(div().id("read-error").w_full().px(SPACE.s4).pb(SPACE.s2), t).text_color(t.blocked).child(tr("Feed read failed · {0}", this.error))))
      .child(this.body(now, threads))
      .when(Boolean(notice), (el) => el.child(this.notice(notice)));
  }
}
