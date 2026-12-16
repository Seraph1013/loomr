import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, home, appHome, layout, checking, agents, panes, run, window, watchFolder, nextCommand, spaces, setShared, readTextFile, writeTextFile } from "herdr";
import { INK, skin, MONO, alpha, hwKey, hwLed, hwReadout, hwSegment, hwSegments, hwGroove } from "./kit/tokens.js";
import {
  isWinPath, feedBin, stateDir, loadFeed, pendingOf, deliverableGroups, GROUP_ROWS, SNOOZE_1D_MS, SNOOZE_3D_MS, QUOTE_SHARED_KEY,
  parseSnooze, pruneSnooze, setSnoozeEntry, nextSnoozeExpiry, quoteTextFor, sliceGroup, firstLine,
  taskStatus, eventBodyText, evidenceUrl, historySlice, HISTORY_PAGE, HISTORY_STEP,
  plain, calmText, summaryOf, SUMMARY_CHARS, foldHint, ROLE_NAME, ACTION, postByline, evidenceLine, deliverReply, focusCommand, statusLed,
  blockedTag, age, clip, inScope, offScopeBlocked, choicesOf, defaultScope, scopeChips, receiptOf, liveReceipt, okrTab, okrSummary,
  looseLine, okrState, okrEmpty, openTarget, hrefOf, pinText, cardStatus, isCompactGroup, compactRow, rowTerminal, pastWorker,
} from "./panel.js";

const TICK_MS = 1000, REFRESH_MS = 5000, ROW_CHARS = 280, GROUP_STEP = 25;
const BAR_H = 56;
// A worker stuck on a terminal prompt must be loud on every skin, monochrome ones included: a fixed alert red.
const TERM_ALERT = "#e5484d";
// Live stays green on every clean skin, monochrome ones included: the web's --green (web/src/index.css), light and dark.
const LIVE_GREEN = "#16865a", LIVE_GREEN_DARK = "#3fb37f";
const liveGreen = () => (parseInt(INK.foreground.slice(3, 5), 16) > 127 ? LIVE_GREEN_DARK : LIVE_GREEN);
const subtleRule = () => alpha(INK.hair, "70");
const tinted = () => INK.blocked !== INK.foreground;
const softFill = () => (INK.surfaceSubtle === INK.chrome ? INK.surface : INK.surfaceSubtle);
const stop = (fn) => (_e, cx) => { cx.stop_propagation(); fn(cx); };
const stopOnly = (_e, cx) => cx?.stop_propagation?.();
const txt = (t, sz = 11.5, c = INK.dim) => div().flex_none().text_size(sz).text_color(c).child(t);
const dot = (sz = 11.5) => txt("·", sz);
const flexCenter = () => div().flex_none().flex().items_center().justify_center();
const divided = (items, render) => items.flatMap((x, i) => (i ? [div().mx(18).h(1).flex_none().bg(subtleRule()), render(x, false)] : [render(x, true)]));

// Window controls for frameless Windows/Linux windows (titlebar "none"): the rightmost visible header draws them.
export function windowControls(t, w = window()) {
  if (w?.buttons !== true) return null;
  const btn = (id, glyph, tip, cmd) => div().id(id).flex_none().size(28).flex().items_center().justify_center().rounded(7)
    .cursor_pointer().text_size(13).text_color(t.muted).tooltip(tip).accessibility_label(tip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stopOnly)
    .on_click((_e, cx) => { cx?.stop_propagation?.(); run(cmd); })
    .child(glyph);
  return h_flex().id("window-controls").flex_none().items_center().gap(2)
    .child(btn("win-min", "\u2013", "Minimize", "window.minimize"))
    .child(btn("win-max", w.maximized ? "\u2750" : "\u25a1", w.maximized ? "Restore" : "Maximize", "window.maximize"))
    .child(btn("win-close", "\u00d7", "Close", "window.close"));
}
// Whether the panel block is hidden in the live layout tree (frameless controls then belong to the chat header).
function panelHidden() {
  const root = layout();
  let found = null;
  const walk = (n) => {
    if (found || !n || typeof n !== "object") return;
    if (n.id === "panel" || (n.type === "block" && n.content?.mod === "spec01-panel")) { found = n; return; }
    for (const c of n.children ?? []) walk(c);
  };
  walk(root);
  return Boolean(found?.hidden);
}
const pathsFile = (h) => `${String(h ?? "").replace(/[\\/]+$/, "")}${isWinPath(h) ? "\\" : "/"}loomr${isWinPath(h) ? "\\" : "/"}paths.json`;
const stateFile = (state, homeDir) => `${String(state ?? "").replace(/[\\/]+$/, "")}${isWinPath(state) || isWinPath(homeDir) ? "\\" : "/"}snooze.json`;

export default class Spec01Panel extends View {
  init(_props, cx) {
    this.tab = "pending"; this.repo = null; this.scopeOpen = false; this.spaceKey = undefined;
    this.threads = []; this.events = new Map(); this.dataRev = 0; this.viewCache = null; this.streamCache = null; this.streamLimit = 25; this.streamKey = ""; this.showDormant = false;
    this.historyLimits = new Map(); this.loadingThreads = new Set();
    this.snoozed = {}; this.snoozeRaw = null; this.snoozeLoaded = false; this.snoozeRev = 0; this.nextWake = null;
    this.openSections = new Set(); this.groupLimits = new Map(); this.confirmWithdraw = null; this.withdrawing = new Set();
    this.loaded = false; this.loading = false; this.dirty = true; this.lastLoad = 0; this.error = null; this.receipt = null;
    this.expanded = new Set(); this.unfolded = new Set(); this.fullBodies = new Set(); this.reply = null; this.inputs = new Map(); this.picks = new Map();
    this.search = InputState.new({ placeholder: "Search threads…" });
    this.search.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    this.loadSnooze(cx);
    this.tick(cx);
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "pending" || cmd === "stream" || cmd === "okr") { this.tab = cmd; cx.notify(); }
        else if (cmd === "deliverables") { this.tab = "stream"; cx.notify(); }
      }
    });
    cx.spawn(async (cx) => {
      const { state } = await this.pathsFor();
      for (;;) {
        const ch = await watchFolder(state);
        if (!ch?.length) return;
        const onlySnooze = ch.every((p) => String(p).endsWith("snooze.json"));
        if (ch.some((p) => String(p).endsWith("snooze.json"))) this.loadSnooze(cx);
        if (!onlySnooze) { this.dirty = true; this.tick(cx); }
      }
    });
  }

  // Resolves the CLI and state folder: <appHome>/loomr/paths.json when installed there (stale GUI PATH / checkout
  // outside ~/loomr), else the defaults derived from the user's home.
  pathsFor() {
    const app = appHome(), h = home(), key = `${app}\u0000${h}`;
    if (this.pathsKey !== key || !this.pathsPromise) {
      this.pathsKey = key;
      this.pathsPromise = (async () => {
        let j = null;
        try {
          const raw = await readTextFile(pathsFile(app));
          if (raw) j = JSON.parse(raw);
        } catch {}
        return {
          bin: typeof j?.loomr === "string" && j.loomr ? j.loomr : feedBin(h),
          state: typeof j?.state === "string" && j.state ? j.state : stateDir(h),
        };
      })();
    }
    return this.pathsPromise;
  }

  async feed(args) { const { bin } = await this.pathsFor(); return exec(bin, args); }

  loadSnooze(cx) {
    cx.spawn(async (cx) => {
      let raw = null;
      try {
        const { state } = await this.pathsFor();
        raw = await readTextFile(stateFile(state, home()));
      } catch { raw = null; }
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
    if (toast) this.receipt = receiptOf(true, toast);
    cx.notify();
    if (checking()) return;
    const text = JSON.stringify(cleanMap) + "\n";
    cx.spawn(async (cx) => {
      const { state } = await this.pathsFor();
      const path = stateFile(state, home());
      try { await writeTextFile(path, text, this.snoozeRaw ?? null); this.snoozeRaw = text; }
      catch {
        try { const cur = await readTextFile(path); await writeTextFile(path, text, cur ?? null); this.snoozeRaw = text; }
        catch (err) { this.receipt = receiptOf(false, "Snooze save failed · " + firstLine(err?.message ?? err)); cx.notify(); }
      }
    });
  }

  snoozeThread(t, ms, label, cx) {
    const now = Date.now(), next = setSnoozeEntry(pruneSnooze(this.snoozed, now), t.thread, now + ms);
    this.saveSnooze(next, cx, `Snoozed ${label} → ${clip(t.title ?? t.thread, 24)}`);
  }

  unsnoozeThread(t, cx) {
    const now = Date.now(), next = setSnoozeEntry(pruneSnooze(this.snoozed, now), t.thread, 0);
    this.saveSnooze(next, cx, `Back in Inbox → ${clip(t.title ?? t.thread, 24)}`);
  }

  citeThread(t, cx) {
    setShared(QUOTE_SHARED_KEY, { text: quoteTextFor(t), thread: t.thread, at: Date.now() });
    this.receipt = receiptOf(true, "Quoted into composer → " + clip(t.title ?? t.thread, 24));
    cx.notify();
  }

  withdrawThread(t, cx) {
    if (this.withdrawing.has(t.thread)) return;
    if (this.confirmWithdraw !== t.thread) { this.confirmWithdraw = t.thread; cx.notify(); return; }
    this.confirmWithdraw = null;
    this.withdrawing.add(t.thread);
    this.receipt = receiptOf(true, "Withdrawing → " + clip(t.title ?? t.thread, 24));
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await this.feed(["withdraw", t.thread, "--role", "human", "withdrawn from the Threads panel"]);
        if (r.code !== 0) this.receipt = receiptOf(false, "Withdraw failed · " + (firstLine(r.stderr || r.stdout) || "exit " + r.code));
        else { this.receipt = receiptOf(true, "Withdrawn → " + clip(t.title ?? t.thread, 24)); this.dirty = true; }
      } catch (err) {
        this.receipt = receiptOf(false, "Withdraw failed · " + firstLine(err?.message ?? err));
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
    if (this.nextWake && now >= this.nextWake) {
      this.snoozed = pruneSnooze(this.snoozed, now);
      this.nextWake = nextSnoozeExpiry(this.snoozed, now);
      this.snoozeRev++;
      this.syncInputs();
      cx.notify();
    }
    if (this.receipt && !liveReceipt(this.receipt, now)) { this.receipt = null; cx.notify(); }
    if (now - this.lastLoad > REFRESH_MS) this.dirty = true;
    if (!this.dirty || this.loading || window()?.visible === false) return;
    this.dirty = false; this.loading = true;
    cx.spawn(async (cx) => {
      try { const { threads, events } = await loadFeed((a) => this.feed(a), this.events, [...this.expanded]); this.threads = threads; this.events = events; this.dataRev++; this.error = null; this.syncInputs(); }
      catch (err) { this.error = String(err?.message ?? err); }
      this.loaded = true; this.loading = false; this.lastLoad = Date.now(); cx.notify();
    });
  }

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
      const i = InputState.new({ placeholder: "Reply · Enter to send" });
      i.on("change", (_e, cx) => cx.notify()); i.on("submit", (_e, cx) => this.send(id, cx));
      this.inputs.set(id, i);
    }
    return this.inputs.get(id);
  }

  toggleSet(set, key, cx) { set.has(key) ? set.delete(key) : set.add(key); cx.notify(); }
  toggleExpand(threadId, cx) {
    if (this.expanded.has(threadId)) { this.expanded.delete(threadId); this.historyLimits.delete(threadId); cx.notify(); return; }
    this.expanded.add(threadId);
    if (!this.events.has(threadId) && !this.loadingThreads.has(threadId)) this.loadThread(threadId, cx);
    cx.notify();
  }
  // A compact row (any Threads group but Active) opens into its full card in place; a second click, or its ▴, folds it back.
  toggleUnfold(threadId, cx) {
    if (this.unfolded.has(threadId)) { this.unfolded.delete(threadId); this.expanded.delete(threadId); this.historyLimits.delete(threadId); }
    else this.unfolded.add(threadId);
    cx.notify();
  }
  historyLimitOf(threadId) { return this.historyLimits.get(threadId) ?? HISTORY_PAGE; }
  moreHistory(threadId, cx) { this.historyLimits.set(threadId, this.historyLimitOf(threadId) + HISTORY_STEP); cx.notify(); }
  loadThread(threadId, cx) {
    this.loadingThreads.add(threadId);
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
  pickScope(repo, cx) { this.repo = repo; this.scopeOpen = false; cx.notify(); }
  toggleScope(cx) { this.scopeOpen = !this.scopeOpen; cx.notify(); }
  send(id, cx) { const i = this.inputs.get(id); return this.answer(id, i?.value() ?? "", cx, i); }

  answer(id, text, cx, input = null) {
    const thread = this.threads.find((t) => t.thread === id);
    if (!thread || !text.trim()) return;
    input?.set_value(""); this.receipt = receiptOf(true, "Sending → " + (thread.terminal ?? thread.thread)); cx.notify();
    cx.spawn(async (cx) => {
      const r = await deliverReply((a) => this.feed(a), thread, text).catch((e) => ({ ok: false, step: "send", target: thread.terminal ?? thread.thread, note: String(e?.message ?? e) }));
      if (!r?.ok) input?.set_value(text); else if (this.reply === id) { this.reply = null; this.syncInputs(); }
      this.receipt = r?.ok ? receiptOf(true, "Sent → " + r.target) : receiptOf(false, `Send failed · ${r.step} → ${r.target} · ${r.note}`);
      this.dirty = true; cx.notify();
    });
  }

  openArtifact(url, cx) {
    const target = openTarget(url, home());
    this.receipt = target ? receiptOf(true, "Opened → " + target) : receiptOf(false, "Can't open · " + url); cx.notify();
    if (!target) return;
    const platform = window()?.platform ?? (isWinPath(target) ? "windows" : "macos");
    if (hrefOf(target)) {
      if (typeof cx?.open_url === "function") { cx.open_url(target); return; }
      if (platform === "windows") return;
      cx.spawn(async (cx) => { if ((await exec(platform === "macos" ? "open" : "xdg-open", [target]))?.code) { this.receipt = receiptOf(false, "Open failed · " + target); cx.notify(); } });
      return;
    }
    if (platform === "windows") {
      cx.spawn(async (cx) => {
        const { bin } = await this.pathsFor();
        let r = null;
        try { r = await exec(bin, ["open", "--kind", "doc", "--path", target]); } catch { r = null; }
        if (r?.code) { this.receipt = receiptOf(false, "Open failed · " + target); cx.notify(); }
      });
      return;
    }
    cx.spawn(async (cx) => {
      let r = null;
      try { r = await exec(platform === "macos" ? "open" : "xdg-open", [target]); } catch { r = null; }
      if (r?.code) { this.receipt = receiptOf(false, "Open failed · " + target); cx.notify(); }
    });
  }
  copyArtifact(url, cx) { cx?.write_to_clipboard?.(url); this.receipt = receiptOf(true, "Copied → " + clip(url, 48)); cx.notify(); }
  focus(terminal, cx) { run(...focusCommand(terminal, { agents: agents(), panes: panes() })); this.receipt = receiptOf(true, "Focused → " + terminal); cx.notify(); }
  meta(text, color = INK.dim) { return div().flex_none().text_size(10).font_family(MONO).text_color(color).child(text); }

  badge(id, terminal) {
    const click = stop((cx) => this.focus(terminal, cx));
    return INK.clean
      ? div().id(id).flex_none().max_w(130).truncate().px(6).py(2).mr(-4).rounded(7).cursor_pointer().text_color(INK.dim).text_size(11).font_family(MONO).child("@" + terminal).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click(click)
      : div().id(id).flex_none().h(16).px(5).flex().items_center().rounded(3).cursor_pointer().bg(INK.solid).text_color(INK.solidForeground).text_size(10.5).font_family(MONO).child(terminal).hover((s) => s.bg(INK.solidHover)).on_click(click);
  }

  cleanBodyText(id, key, raw, color = INK.muted, size = 12.5) {
    const open = this.fullBodies.has(key), s = summaryOf(raw, SUMMARY_CHARS), text = open ? s.full : s.text;
    if (!text) return null;
    return v_flex().gap(4).w_full()
      .child(div().w_full().whitespace_normal().text_size(size).line_height("21px").text_color(color).child(text))
      .when(s.clipped, (el) => el.child(div().id(id).self_start().px(6).py(2).ml(-6).rounded(7).cursor_pointer().text_size(11.5).text_color(INK.dim).hover((st) => st.bg(INK.hover).text_color(INK.foreground)).on_click(stop((cx) => this.toggleSet(this.fullBodies, key, cx))).child(open ? "Show less" : "Show more")));
  }

  tabKey(id, label, led) { return hwSegment(label, this.tab === id, led).id("ptab-" + id).cursor_pointer().on_click((_e, cx) => { this.tab = id; cx.notify(); }); }
  cleanTab(id, label, count = 0, alert = false) {
    const on = this.tab === id, cColor = alert && tinted() ? INK.blocked : on ? INK.muted : INK.dim;
    return h_flex().id("ptab-" + id).h(28).px(10).flex_none().gap(4).items_center().rounded(14).cursor_pointer().text_size(12.5).text_color(on ? INK.foreground : INK.muted)
      .when(on, (el) => el.bg(INK.well).font_semibold()).when(!on, (el) => el.hover((s) => s.bg(INK.hover).text_color(INK.foreground)))
      .on_click((_e, cx) => { this.tab = id; cx.notify(); }).child(label).when(count > 0, (el) => el.child(txt(String(count), 11.5, cColor).font_medium()));
  }

  // A decision is two steps: pick an option, then Confirm sends it. Nothing is picked for the reader, the recommended one included.
  // The pick belongs to one question (blocked_at): a new question on the same thread, or an option that is gone, starts unpicked.
  pickedOf(t) {
    const p = this.picks.get(t.thread);
    return p && p.at === t.blocked_at && choicesOf(t).some((c) => c.label === p.label) ? p.label : null;
  }
  pick(t, label, cx) { this.picks.set(t.thread, { at: t.blocked_at, label }); cx.notify(); }
  confirmPick(t, cx) {
    const label = this.pickedOf(t);
    if (label == null) return;
    this.picks.delete(t.thread);
    this.answer(t.thread, label, cx);
  }

  radio(on) {
    return flexCenter().size(14).mt(2).rounded_full().border(1).border_color(on ? INK.foreground : INK.dim)
      .when(on, (el) => el.child(div().size(8).flex_none().rounded_full().bg(INK.foreground)));
  }

  choices(t, list) {
    const picked = this.pickedOf(t), group = v_flex().id("choices-" + t.thread).role("radio_group").w_full();
    const option = (c, i, on) => h_flex().id(`opt-${t.thread}-${i}`).role("radio_button").aria_selected(on).accessibility_label(c.label + (c.recommended ? " · Recommended" : ""))
      .items_start().w_full().cursor_pointer().on_click((_e, cx) => this.pick(t, c.label, cx)).child(this.radio(on));
    if (!INK.clean) return group.gap(6).children(list.map((c, i) => {
      const on = c.label === picked;
      return option(c, i, on).gap(8).min_h(28).px(10).py(5).rounded(4).bg(on ? INK.hover : INK.well).border(1).border_color(on ? INK.foreground : INK.edge).hover((s) => s.bg(INK.hover))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).line_height("18px").font_medium().text_color(INK.foreground).child(c.label))
        .when(c.recommended, (el) => el.child(txt("Recommended", 10.5, INK.muted)));
    }));
    const fill = softFill(), needHair = INK.surfaceSubtle === INK.chrome;
    return group.gap(8).children(list.map((c, i) => {
      const on = c.label === picked;
      return option(c, i, on).gap(10).min_h(38).px(14).py(10).rounded(12)
        .bg(on ? INK.well : fill).when(needHair, (el) => el.border(1).border_color(subtleRule())).hover((s) => s.bg(INK.hover))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).line_height("19px").text_color(INK.foreground).child(c.label))
        .when(c.recommended, (el) => el.child(txt("Recommended", 11.5, INK.dim).line_height("19px")));
    }));
  }

  confirmKey(t) {
    const ready = this.pickedOf(t) != null, clean = INK.clean;
    return h_flex().w_full().justify_end().child(flexCenter().id("confirm-" + t.thread).role("button").accessibility_label("Confirm")
      .h(clean ? 30 : 26).px(clean ? 16 : 12).rounded(clean ? 15 : 4).text_size(12.5).font_medium()
      .when(ready, (el) => el.cursor_pointer().bg(clean ? INK.foreground : INK.solid).text_color(clean ? INK.chrome : INK.solidForeground).hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.confirmPick(t, cx)))
      .when(!ready, (el) => el.bg(clean ? softFill() : INK.well).text_color(INK.dim)).child("Confirm"));
  }

  cleanReplyBox(sendId, threadId, input) {
    const has = Boolean(input.value().trim());
    return h_flex().gap(8).items_center().w_full().min_h(38).pl(14).pr(5).py(4).rounded(14).bg(softFill()).on_click(stopOnly)
      .when(INK.surfaceSubtle === INK.chrome, (el) => el.border(1).border_color(subtleRule()))
      .child(Input.new(input).flex_1().h(28).bg("#00000000").border_0().text_color(INK.foreground).text_size(12.5))
      .child(div().id(sendId).flex_none().h(28).px(12).flex().items_center().rounded(10).text_size(12)
        .when(has, (el) => el.cursor_pointer().bg(INK.accent).text_color(INK.accentForeground).font_medium().hover((s) => s.opacity(0.88)))
        .when(!has, (el) => el.bg(INK.chrome).text_color(INK.dim)).on_click(stop((cx) => { if (has) this.send(threadId, cx); })).child("Send"));
  }

  pendingCard(t, now, first = false) {
    const clean = INK.clean, input = this.inputs.get(t.thread), choices = choicesOf(t);
    const reason = clean && t.blocked_reason ? this.cleanBodyText("more-" + t.thread, "p:" + t.thread, t.blocked_reason, INK.muted, 12.5) : null;
    const footer = clean
      ? h_flex().items_center().gap(4).w_full()
          .child(h_flex().flex_1().min_w(0).items_center().gap(2).ml(-7)
            .child(this.action("cite-p-" + t.thread, "Quote", (cx) => this.citeThread(t, cx), INK.dim, true)))
          .child(h_flex().flex_none().items_center().gap(2).mr(-7)
            .child(this.action("snz1-" + t.thread, "1d", (cx) => this.snoozeThread(t, SNOOZE_1D_MS, "1d", cx), INK.dim, true))
            .child(this.action("snz3-" + t.thread, "3d", (cx) => this.snoozeThread(t, SNOOZE_3D_MS, "3d", cx), INK.dim, true)))
      : h_flex().items_center().gap(10).w_full().pt(2)
          .child(this.action("cite-p-" + t.thread, "Quote", (cx) => this.citeThread(t, cx)))
          .child(div().flex_1())
          .child(this.action("snz1-" + t.thread, "1d", (cx) => this.snoozeThread(t, SNOOZE_1D_MS, "1d", cx)))
          .child(this.action("snz3-" + t.thread, "3d", (cx) => this.snoozeThread(t, SNOOZE_3D_MS, "3d", cx)));
    const base = clean
      ? v_flex().id("pending-" + t.thread).gap(12).w_full().px(18).pt(first ? 6 : 20).pb(20)
        .child(v_flex().gap(5).w_full()
          .child(div().w_full().whitespace_normal().text_size(14).line_height("21px").font_semibold().text_color(INK.foreground).child(t.title ?? "(untitled)"))
          .child(h_flex().items_center().gap(6).w_full().child(txt(blockedTag(t.blocked_kind), 11.5, tinted() ? INK.blocked : INK.muted).font_medium()).child(dot()).child(txt(age(t.updated, now))).when(this.repo === null, (el) => el.child(txt("· " + t.repo))).child(div().flex_1()).when(Boolean(t.terminal), (el) => el.child(this.badge("pb-" + t.thread, t.terminal)))))
        .when(Boolean(reason), (el) => el.child(reason))
      : v_flex().id("pending-" + t.thread).gap(8).w_full().px(14).py(12).border_b(1).border_color(INK.hair)
        .child(h_flex().items_center().gap(8).w_full().child(hwLed("blocked")).child(this.meta(t.thread, INK.muted)).child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(t.title ?? "(untitled)")).child(this.meta(age(t.updated, now))))
        .child(h_flex().items_center().gap(6).w_full().child(this.meta(blockedTag(t.blocked_kind), INK.blocked)).child(this.meta("#" + t.repo)).child(t.worker ? div().flex_1().min_w(0).truncate().text_size(10).font_family(MONO).text_color(INK.dim).child(t.worker) : div().flex_1()).when(Boolean(t.terminal), (el) => el.child(this.badge("pb-" + t.thread, t.terminal))))
        .child(div().w_full().whitespace_normal().text_size(13).line_height("20px").text_color(INK.foreground).child(t.blocked_reason ?? ""));
    return base.when(choices.length > 0, (el) => el.child(this.choices(t, choices)).child(this.confirmKey(t)))
      .when(Boolean(input), (el) => el.child(clean ? this.cleanReplyBox("send-" + t.thread, t.thread, input) : h_flex().gap(8).items_center().w_full().pt(2).child(hwGroove(Input.new(input).h(26).px(8)).flex_1()).child(hwKey("SEND ↵", { lit: true }).id("send-" + t.thread).cursor_pointer().on_click((_e, cx) => this.send(t.thread, cx)))))
      .child(footer);
  }

  linkPill(idPrefix, url, label = "") {
    const shown = label ? clip(label, 34) + " · " + url : url;
    if (!INK.clean) {
      return h_flex().id(idPrefix + "-url").items_center().gap(5).w_full().cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.openArtifact(url, cx)))
        .child(txt("↗", 10.5, INK.accent)).child(div().flex_1().min_w(0).truncate().text_size(10.5).font_family(MONO).text_color(INK.accent).child(shown));
    }
    return h_flex().id(idPrefix + "-pin").items_center().gap(6).w_full().min_h(28).pl(10).pr(5).py(4).rounded(9).bg(softFill())
      .child(h_flex().id(idPrefix + "-open").flex_1().min_w(0).items_center().gap(5).cursor_pointer().text_color(tinted() ? INK.accent : INK.foreground).hover((s) => s.opacity(0.75)).on_click(stop((cx) => this.openArtifact(url, cx))).child(txt("↗", 10.5)).child(div().flex_1().min_w(0).truncate().text_size(11.5).child(shown)));
  }

  artifactLinks(artifacts, idPrefix, skipUrl = null) {
    const list = (artifacts ?? []).filter((a) => a?.url && a.url !== skipUrl).slice(0, 2);
    if (!list.length) return null;
    return v_flex().gap(4).w_full().children(list.map((a, i) => this.linkPill(`${idPrefix}-${i}`, a.url, a.label)));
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
    const meta = [!ok && ev.exit != null ? "exit " + ev.exit : null, ev.head ? ev.head.slice(0, 7) : null].filter(Boolean).join(" · ");
    return v_flex().gap(4).w_full()
      .when(Boolean(mainText || meta), (el) => el.child(h_flex().w_full().px(10).py(6).gap(6).items_center().rounded(10).bg(fill)
        .child(txt(ok ? "✓" : "✗", 11.5, ok ? (tinted() ? INK.working : INK.muted) : INK.blocked).font_medium())
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(INK.muted).child(mainText || "Verified"))
        .when(Boolean(meta), (el) => el.child(div().flex_none().text_size(10.5).font_family(MONO).text_color(INK.dim).child(meta)))))
      .when(Boolean(url), (el) => el.child(this.linkPill(idPrefix, url)));
  }

  statusBadge(t, custom = null) {
    const { label, tone, terminal } = custom ?? taskStatus(t.status, t.terminal_status), fill = softFill();
    if (terminal) {
      const tip = "Terminal blocked: @" + (t.terminal ?? "?") + " waits on a prompt";
      if (!INK.clean) return div().id("tb-" + t.thread).flex_none().h(16).px(5).flex().items_center().rounded(3).bg(TERM_ALERT).text_color("#ffffff").text_size(10.5).font_bold().font_family(MONO).tooltip(tip).child(label);
      return h_flex().id("tb-" + t.thread).flex_none().h(20).px(7).gap(5).rounded(10).items_center().bg(alpha(TERM_ALERT, "24")).border(1).border_color(alpha(TERM_ALERT, "66")).tooltip(tip)
        .child(div().size(6).flex_none().rounded_full().bg(TERM_ALERT)).child(div().text_size(11).font_semibold().text_color(TERM_ALERT).child(label));
    }
    if (!INK.clean) return this.meta(label, tone === "blocked" ? INK.blocked : tone === "working" ? INK.working : INK.dim);
    if (tone === "working") {
      const green = liveGreen();
      return h_flex().flex_none().h(20).px(7).gap(5).rounded(10).items_center().bg(alpha(green, "16"))
        .child(div().size(6).flex_none().rounded_full().bg(green)).child(div().text_size(11).font_medium().text_color(green).child(label));
    }
    const blocked = tone === "blocked";
    const bg = blocked ? (tinted() ? alpha(INK.blocked, "18") : INK.well) : fill;
    const fg = blocked ? (tinted() ? INK.blocked : INK.foreground) : INK.dim;
    return div().flex_none().h(20).px(7).rounded(10).flex().items_center().bg(bg).text_size(11).text_color(fg).when(blocked, (el) => el.font_medium()).child(label);
  }

  timeline(t, events, now) {
    const clean = INK.clean;
    if (!events.length && this.loadingThreads.has(t.thread)) return div().mt(6).pl(12).text_size(11.5).text_color(INK.dim).on_click(stopOnly).child("Loading history…");
    const { items, rest } = historySlice(events, this.historyLimitOf(t.thread));
    const needs = t.needs.length ? "needs " + t.needs.map((n) => n + (t.needs_open.includes(n) ? "✗" : "✓")).join(",") : null, header = [t.status, needs].filter(Boolean).join(" · ");
    return v_flex().gap(clean ? 10 : 8).w_full().mt(clean ? 8 : 4).pl(12).border_l(1).border_color(clean ? subtleRule() : INK.hair).on_click(stopOnly).when(Boolean(header), (el) => el.child(this.meta(header)))
      .children(items.map((e) => {
        const tone = e.kind === "blocked" ? (tinted() ? INK.blocked : INK.foreground) : e.role === "human" && tinted() ? INK.working : INK.muted;
        const raw = eventBodyText(e), text = raw ? clip(clean ? calmText(raw) : raw, ROW_CHARS) : "", fold = foldHint(e);
        return v_flex().gap(clean ? 4 : 2).w_full()
          .child(clean ? h_flex().items_center().gap(5).w_full().child(txt(postByline(e), 11, INK.muted).font_medium()).child(dot(11)).child(txt(ACTION[e.kind] ?? e.kind, 11, e.kind === "blocked" ? tone : INK.dim)).child(dot(11)).child(txt(age(e.ts, now), 11))
            : h_flex().items_center().gap(6).w_full().child(txt(ROLE_NAME[e.role] ?? e.role, 11, tone).font_medium()).child(txt(ACTION[e.kind] ?? e.kind, 11, tone)).child(div().flex_1()).child(this.meta(age(e.ts, now))))
          .when(Boolean(text), (el) => el.child(div().w_full().whitespace_normal().text_size(12).line_height(clean ? "19px" : "18px").when(clean, (x) => x.text_color(INK.foreground)).child(text)))
          .when(Boolean(fold), (el) => el.child(this.meta(fold))).when(Boolean(e.evidence), (el) => el.child(this.evidenceBar(e.evidence, `tl-${t.thread}-${e.id}`)));
      }))
      .when(rest > 0, (el) => el.child(flexCenter().id("hist-more-" + t.thread).self_start().h(26).px(10).rounded(8).cursor_pointer().text_size(11.5).text_color(INK.dim).bg(clean ? softFill() : INK.well).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click(stop((cx) => this.moreHistory(t.thread, cx))).child(`Older (${rest} more)`)));
  }

  action(id, label, onClick, color = INK.dim, pill = false) {
    return div().id(id).flex_none().text_size(11.5).text_color(color).cursor_pointer()
      .when(pill, (el) => el.px(7).py(2).rounded(7).when(color === INK.foreground, (x) => x.font_medium()).hover((s) => s.bg(INK.hover).text_color(INK.foreground)))
      .when(!pill, (el) => el.hover((s) => s.text_color(INK.foreground))).on_click(stop(onClick)).child(label);
  }

  // The footer's label once the terminal is gone: who ran the thread, plain text, nothing to click.
  pastTag(t, past) { return div().id("past-" + t.thread).min_w(0).truncate().text_size(11.5).text_color(INK.dim).tooltip("Terminal no longer live").child(past); }
  // An unfolded compact card's way back to one line.
  collapseKey(t) {
    return flexCenter().id("collapse-" + t.thread).role("button").accessibility_label("Collapse").size(20).rounded(INK.clean ? 10 : 4).cursor_pointer().text_size(11).text_color(INK.dim)
      .hover((s) => s.bg(INK.hover).text_color(INK.foreground)).tooltip("Collapse").on_click(stop((cx) => this.toggleUnfold(t.thread, cx))).child("▴");
  }

  // One collapsed line for a non-Active Threads card: truncated title, a status dot (its label as tooltip) and a time; click opens the card.
  foldedRow(c, now, first = false, group = null) {
    const t = c.thread, r = compactRow(c, group, now), click = (_e, cx) => this.toggleUnfold(t.thread, cx);
    if (!INK.clean) return h_flex().id("row-" + t.thread).w_full().h(30).px(14).gap(8).items_center().border_b(1).border_color(INK.hair).cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(click)
      .child(r.mark ? div().id("rowmark-" + t.thread).flex_none().text_size(11).text_color(INK.dim).tooltip(r.label).child(r.mark) : hwLed(r.tone)).child(div().flex_1().min_w(0).truncate().text_size(12.5).child(r.title)).child(this.meta(r.time));
    return h_flex().id("row-" + t.thread).w_full().h(36).px(18).mt(first ? 2 : 0).gap(8).items_center().cursor_pointer().hover((s) => s.bg(alpha(INK.hover, "55"))).on_click(click)
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(INK.foreground).child(r.title))
      .child(h_flex().flex_none().items_center().gap(6)
        .child(r.mark
          ? div().id("rowmark-" + t.thread).flex_none().text_size(11.5).text_color(tinted() ? INK.working : INK.dim).tooltip(r.label).child(r.mark)
          : div().id("rowdot-" + t.thread).size(6).flex_none().rounded_full().bg(r.tone === "idle" ? INK.dim : INK[r.tone] ?? INK.dim).tooltip(r.label))
        .child(txt(r.time, 11.5, INK.dim)));
  }

  cleanTaskCard(c, now, first = false, group = null) {
    const { thread: t, event: e, count, matchedHistory } = c, events = this.events.get(t.thread)?.events ?? [];
    const grp = group ?? c.group ?? null, compact = isCompactGroup(grp);
    if (compact && !this.unfolded.has(t.thread)) return this.foldedRow(c, now, first, grp);
    const open = this.expanded.has(t.thread), terminal = rowTerminal(t, e), past = terminal ? null : pastWorker(t, e, events);
    const isStalled = grp === "stalled" && !c.matched;
    const isSnoozed = grp === "snoozed" && Boolean(c.snoozedUntil);
    const badgeOverride = cardStatus(c, grp, now);
    const prefix = e ? [postByline(e), ACTION[e.kind] ?? e.kind].filter(Boolean).join(" · ") : "";
    const rawBody = e ? eventBodyText(e) : (t.blocked_reason ? plain(t.blocked_reason) : "");
    const line = isStalled
      ? [`Goal: ${c.goalText || t.title || t.thread}`, c.progressText ? `Last: ${c.progressText}` : null].filter(Boolean).join(" · ")
      : (prefix ? (rawBody ? `${prefix} · ${rawBody}` : prefix) : rawBody);
    const bodyKey = e ? `s:${t.thread}:${e.id}` : `s:${t.thread}`;
    const bodyEl = line ? this.cleanBodyText("more-task-" + t.thread, bodyKey, line, INK.muted, 12.5) : null;
    const fold = e && this.fullBodies.has(bodyKey) ? foldHint(e) : null;
    const evUrl = e?.evidence ? evidenceUrl(e.evidence) : null;
    const extraLinks = this.artifactLinks(c.artifacts, "art-" + t.thread, evUrl);
    const confirming = this.confirmWithdraw === t.thread, busyWithdraw = this.withdrawing.has(t.thread);
    const rightActions = h_flex().flex_none().items_center().gap(2).mr(-7)
      .child(this.action("cite-" + t.thread, "Quote", (cx) => this.citeThread(t, cx), grp === "stalled" ? INK.foreground : INK.dim, true))
      .when(grp === "stalled", (el) => el
        .when(confirming, (x) => x
          .child(this.action("wd-ok-" + t.thread, "Confirm withdraw", (cx) => this.withdrawThread(t, cx), tinted() ? INK.blocked : INK.foreground, true))
          .child(this.action("wd-no-" + t.thread, "Cancel", (cx) => this.cancelWithdraw(cx), INK.dim, true)))
        .when(!confirming, (x) => x.child(this.action("wd-" + t.thread, busyWithdraw ? "Withdrawing…" : "Withdraw", (cx) => this.withdrawThread(t, cx), INK.dim, true))))
      .when(isSnoozed, (el) => el.child(this.action("unsnz-" + t.thread, "Unsnooze", (cx) => this.unsnoozeThread(t, cx), tinted() ? INK.accent : INK.foreground, true)));
    return v_flex().id("task-" + t.thread).w_full().px(18).pt(first ? 8 : 16).pb(16).gap(8).cursor_pointer()
      .hover((s) => s.bg(alpha(INK.hover, "55"))).on_click((_e, cx) => (compact ? this.toggleUnfold(t.thread, cx) : this.toggleExpand(t.thread, cx)))
      .child(h_flex().items_start().gap(8).w_full()
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(14).line_height("21px").font_semibold().text_color(INK.foreground).child(t.title ?? t.thread))
        .child(h_flex().flex_none().items_center().gap(6).mt(1).child(this.statusBadge(t, badgeOverride)).child(txt(age(t.updated, now), 11.5, INK.dim)).when(compact, (el) => el.child(this.collapseKey(t)))))
      .when(Boolean(matchedHistory && e), (el) => el.child(h_flex().items_center().gap(6).self_start().px(8).py(2).rounded(7).bg(tinted() ? alpha(INK.accent, "16") : INK.well)
        .child(txt("Matched history · " + age(e.ts, now), 10.5, tinted() ? INK.accent : INK.foreground).font_medium())))
      .when(Boolean(bodyEl), (el) => el.child(bodyEl)).when(Boolean(fold), (el) => el.child(this.meta(fold)))
      .when(Boolean(e?.evidence), (el) => el.child(this.evidenceBar(e.evidence, "task-" + t.thread)))
      .when(Boolean(extraLinks), (el) => el.child(extraLinks))
      .child(h_flex().items_center().gap(4).w_full().pt(1)
        .child(h_flex().flex_1().min_w(0).items_center().gap(2).when(Boolean(terminal || past || count > 0), (el) => el.ml(-7))
          .when(Boolean(terminal), (el) => el.child(this.action("at-" + t.thread, "@" + terminal, (cx) => this.focus(terminal, cx), INK.dim, true)))
          .when(Boolean(past), (el) => el.child(this.pastTag(t, past).px(7)))
          .when(count > 0, (el) => el.child(this.action("th-" + t.thread, open ? `Hide · ${count} events` : `${count} events`, (cx) => this.toggleExpand(t.thread, cx), open ? INK.foreground : INK.dim, true)))
          .when(this.repo === null, (el) => el.child(div().min_w(0).truncate().px(4).text_size(11).text_color(INK.dim).child(t.repo))))
        .child(rightActions))
      .when(open, (el) => el.child(this.timeline(t, events, now)));
  }

  taskCard(c, now, first = false, group = null) {
    if (INK.clean) return this.cleanTaskCard(c, now, first, group);
    const { thread: t, event: e, count, matchedHistory } = c, events = this.events.get(t.thread)?.events ?? [];
    const grp = group ?? c.group ?? null, compact = isCompactGroup(grp);
    if (compact && !this.unfolded.has(t.thread)) return this.foldedRow(c, now, first, grp);
    const open = this.expanded.has(t.thread), terminal = rowTerminal(t, e), past = terminal ? null : pastWorker(t, e, events);
    const isStalled = grp === "stalled" && !c.matched, isSnoozed = grp === "snoozed" && Boolean(c.snoozedUntil);
    const badgeOverride = cardStatus(c, grp, now);
    const prefix = e ? [matchedHistory ? "Match " + age(e.ts, now) : null, postByline(e), ACTION[e.kind] ?? e.kind].filter(Boolean).join(" · ") : "";
    const rawBody = e ? eventBodyText(e) : (t.blocked_reason ? plain(t.blocked_reason) : "");
    const line = clip(isStalled ? [`Goal: ${c.goalText || t.title || t.thread}`, c.progressText ? `Last: ${c.progressText}` : null].filter(Boolean).join(" · ") : (prefix ? (rawBody ? `${prefix} · ${rawBody}` : prefix) : rawBody), ROW_CHARS);
    const evUrl = e?.evidence ? evidenceUrl(e.evidence) : null;
    const extraLinks = this.artifactLinks(c.artifacts, "art-" + t.thread, evUrl);
    const confirming = this.confirmWithdraw === t.thread;
    return v_flex().id("task-" + t.thread).gap(6).w_full().px(14).pt(12).pb(10).border_b(1).border_color(INK.hair).cursor_pointer().hover((s) => s.bg(INK.hover)).on_click((_e, cx) => (compact ? this.toggleUnfold(t.thread, cx) : this.toggleExpand(t.thread, cx)))
      .child(h_flex().items_center().gap(8).w_full().child(hwLed(badgeOverride.terminal ? TERM_ALERT : statusLed(t.status))).child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(t.title ?? t.thread)).child(this.statusBadge(t, badgeOverride)).child(this.meta(age(t.updated, now))).when(compact, (el) => el.child(this.collapseKey(t))))
      .when(Boolean(line), (el) => el.child(div().w_full().whitespace_normal().text_size(12.5).line_height("19px").text_color(INK.muted).child(line)))
      .when(Boolean(e?.evidence), (el) => el.child(this.evidenceBar(e.evidence, "task-" + t.thread)))
      .when(Boolean(extraLinks), (el) => el.child(extraLinks))
      .child(h_flex().items_center().gap(10).w_full().pt(1)
        .when(Boolean(terminal), (el) => el.child(this.action("at-" + t.thread, "@" + terminal, (cx) => this.focus(terminal, cx))))
        .when(Boolean(past), (el) => el.child(this.pastTag(t, past)))
        .when(count > 0, (el) => el.child(this.action("th-" + t.thread, open ? `Hide · ${count} events` : `${count} events`, (cx) => this.toggleExpand(t.thread, cx), open ? INK.foreground : INK.dim)))
        .when(this.repo === null, (el) => el.child(this.meta("#" + t.repo)))
        .child(div().flex_1())
        .child(this.action("cite-" + t.thread, "Quote", (cx) => this.citeThread(t, cx), grp === "stalled" ? INK.foreground : INK.dim))
        .when(grp === "stalled", (el) => el.child(this.action("wd-" + t.thread, confirming ? "Confirm withdraw" : "Withdraw", (cx) => this.withdrawThread(t, cx), confirming ? INK.blocked : INK.dim)))
        .when(isSnoozed, (el) => el.child(this.action("unsnz-" + t.thread, "Unsnooze", (cx) => this.unsnoozeThread(t, cx), INK.foreground))))
      .when(open, (el) => el.child(this.timeline(t, events, now)));
  }

  empty(text) {
    const l = this.loaded ? text : "Loading…";
    return INK.clean ? div().w_full().pt(40).flex().justify_center().text_size(12.5).text_color(INK.dim).child(l) : div().pt(24).text_size(12).font_family(MONO).text_color(INK.dim).child(l);
  }

  // "<project> ▾": a menu button, and only that. It opens and closes the drawer; the drawer's chips pick the scope.
  scopeControl() {
    const now = Date.now(), open = this.scopeOpen, offBlocked = offScopeBlocked(this.threads.filter((t) => !(this.snoozed[t.thread] > now)), this.repo);
    return h_flex().id("scope-toggle").flex_none().h(28).px(8).mr(-4).gap(4).items_center().rounded(14).cursor_pointer().text_color(open ? INK.foreground : INK.muted)
      .hover((s) => s.bg(INK.hover).text_color(INK.foreground)).tooltip(open ? "Close project list" : "Pick a project").on_click((_e, cx) => this.toggleScope(cx))
      .child(div().max_w(92).truncate().text_size(12).child(this.repo ?? "All"))
      .when(offBlocked > 0, (el) => el.child(txt("+" + offBlocked, 10.5, tinted() ? INK.blocked : INK.dim).font_medium()))
      .child(txt(open ? "▴" : "▾", 10, open ? INK.foreground : INK.dim));
  }

  scopeDrawer(chips) {
    const clean = INK.clean, fill = softFill();
    return h_flex().id("scope-bar").flex_none().flex_wrap().items_center()
      .when(clean, (el) => el.px(18).pt(0).pb(10).gap(6).bg(INK.chrome)).when(!clean, (el) => el.px(12).py(8).gap(2))
      .children(chips.map((c) => {
        const on = this.repo === c.repo;
        return h_flex().id("scope-" + (c.repo ?? "all")).flex_none().h(24).px(clean ? 10 : 9).gap(5).items_center().rounded(clean ? 12 : 5).cursor_pointer()
          .bg(on ? INK.well : clean ? fill : "#00000000").when(!clean, (el) => el.border(1).border_color(on ? INK.edge : "#00000000"))
          .text_color(on ? INK.foreground : INK.muted).when(!on, (el) => el.hover((s) => s.bg(INK.hover).text_color(INK.foreground)))
          .on_click((_e, cx) => this.pickScope(c.repo, cx))
          .child(div().text_size(11.5).when(on, (el) => el.font_medium()).child(c.label))
          .when(c.blocked > 0, (el) => el.child(clean ? txt(String(c.blocked), 10.5, tinted() ? INK.blocked : INK.dim) : flexCenter().h(15).min_w(15).px(4).rounded_full().bg(INK.blocked).text_size(9.5).font_semibold().text_color("#ffffff").child(String(c.blocked))));
      }));
  }

  okrCard(o, now, first = false) {
    const clean = INK.clean, state = okrState(o), stateLabel = o.stalled ? state + " " + age(o.last, now) : state, fill = softFill();
    const krRow = (c) => h_flex().id(`okr-row-${o.thread}-${c.thread}`).items_center().gap(clean ? 8 : 6).w_full()
      .when(clean, (el) => el.min_h(28).pr(8).py(2).pl(8 + (c.depth - 1) * 12).rounded(7).hover((s) => s.bg(INK.hover)))
      .when(!clean, (el) => el.h(22).pl(c.depth * 12 - 12))
      .child(div().flex_none().w(12).text_size(11).font_family(MONO).text_color(c.mark === "⟂" ? INK.blocked : c.mark === "●" ? (clean && !tinted() ? INK.foreground : INK.working) : INK.dim).child(c.mark))
      .child(div().flex_1().min_w(0).truncate().text_size(clean ? 12.5 : 12).text_color(c.mark === "✓" ? (clean ? INK.dim : INK.muted) : INK.foreground).child(c.title ?? c.thread))
      .when(Boolean(c.terminal), (el) => el.child(this.badge(`okr-at-${o.thread}-${c.thread}`, c.terminal)));
    const okrDot = (t, c) => h_flex().flex_none().gap(4).items_center().child(div().size(6).flex_none().rounded_full().bg(c)).child(this.meta(t, c));
    return v_flex().id("okr-" + o.thread).gap(clean ? 10 : 6).w_full()
      .when(clean, (el) => el.px(18).pt(first ? 8 : 18).pb(18)).when(!clean, (el) => el.px(14).py(12).border_b(1).border_color(INK.hair))
      .child(clean
        ? v_flex().gap(4).w_full()
          .child(h_flex().items_start().gap(10).w_full().child(div().flex_1().min_w(0).whitespace_normal().text_size(14).line_height("21px").font_semibold().text_color(o.stalled ? INK.muted : INK.foreground).child(o.title ?? o.thread)).child(div().flex_none().h(22).px(8).rounded(11).flex().items_center().bg(fill).text_size(11.5).font_family(MONO).font_medium().text_color(o.done ? (tinted() ? INK.working : INK.foreground) : INK.muted).child(`${o.verified}/${o.total}`)))
          .child(h_flex().items_center().gap(6).w_full().child(txt(stateLabel, 11.5, o.stalled && tinted() ? INK.blocked : INK.dim)).when(o.live > 0, (el) => el.child(txt(`· Live ${o.live}`, 11.5, tinted() ? INK.working : INK.muted))).when(o.blocked > 0, (el) => el.child(txt(`· Blocked ${o.blocked}`, 11.5, tinted() ? INK.blocked : INK.foreground).font_medium())))
        : v_flex().gap(6).w_full()
          .child(h_flex().items_center().gap(8).w_full().child(txt("◎", 12, o.stalled ? INK.dim : INK.accent)).child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(o.stalled ? INK.muted : INK.foreground).child(o.title ?? o.thread)).child(this.meta(`${o.verified}/${o.total} KR✓`, o.done ? INK.working : INK.muted)))
          .child(h_flex().items_center().gap(10).w_full().child(this.meta(o.thread)).when(o.live > 0, (el) => el.child(okrDot("Live " + o.live, INK.working))).when(o.blocked > 0, (el) => el.child(okrDot("Blocked " + o.blocked, INK.blocked))).child(div().flex_1()).child(this.meta(stateLabel, o.stalled ? INK.blocked : INK.dim))))
      .children(o.artifacts.map((a, i) => clean
        ? h_flex().id(`okr-pin-${o.thread}-${i}`).items_center().gap(8).w_full().min_h(34).pl(12).pr(6).py(5).rounded(10).bg(fill)
          .child(h_flex().id(`okr-open-${o.thread}-${i}`).flex_1().min_w(0).items_center().gap(6).cursor_pointer().text_color(tinted() ? INK.accent : INK.foreground).hover((s) => s.opacity(0.75)).on_click(stop((cx) => this.openArtifact(a.url, cx))).child(txt("↗", 11)).child(div().flex_1().min_w(0).truncate().text_size(12).child(pinText(a))))
          .child(div().id(`okr-copy-${o.thread}-${i}`).flex_none().px(8).py(3).rounded(7).cursor_pointer().text_size(11).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click(stop((cx) => this.copyArtifact(a.url, cx))).child("Copy"))
        : h_flex().id(`okr-pin-${o.thread}-${i}`).items_center().gap(6).w_full().h(22).px(4).rounded(4).cursor_pointer().hover((s) => s.bg(INK.hover)).on_click(stop((cx) => this.openArtifact(a.url, cx))).child(div().flex_none().text_size(11).child("🔗")).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(INK.accent).child(pinText(a)))))
      .when(o.children.length === 0, (el) => el.child(clean ? txt("No KRs yet · loomr post --parent " + o.thread) : this.meta("No KRs yet · loomr post --parent " + o.thread)))
      .when(o.children.length > 0, (el) => clean ? el.child(v_flex().gap(2).w_full().pt(2).children(o.children.map(krRow))) : el.children(o.children.map(krRow)));
  }

  okrBody(view, now) {
    const clean = INK.clean, strip = (id, t) => h_flex().id(id).flex_none().w_full().px(14).py(7).items_center().bg(INK.well).border_color(INK.hair).child(this.meta(t, INK.muted));
    return v_flex().id("okr-list").flex_1().min_h(0).overflow_y_scrollbar().pb(clean ? 20 : 12).when(clean, (el) => el.bg(INK.chrome))
      .child(clean ? div().id("okr-summary").flex_none().w_full().px(18).pt(4).pb(12).text_size(11.5).text_color(INK.dim).child(okrSummary(view)) : strip("okr-summary", okrSummary(view)).border_b(1))
      .when(view.okrs.length === 0, (el) => el.child(div().px(clean ? 18 : 14).whitespace_normal().child(this.empty(okrEmpty(this.repo ? "project" : "all")))))
      .children(clean ? divided(view.okrs, (o, f) => this.okrCard(o, now, f)) : view.okrs.map((o) => this.okrCard(o, now)))
      .child(clean ? div().id("okr-loose").flex_none().w_full().px(18).pt(16).pb(6).text_size(11.5).text_color(INK.dim).child(looseLine(view)) : strip("okr-loose", looseLine(view)).mt(view.okrs.length ? 0 : 16).border_t(1).border_b(1));
  }

  deliverableSection(key, title, items, now, { folded = false, searching = false, first = false } = {}) {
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
        .when(rest > 0, (el) => el.child(flexCenter().id("more-" + key).mx(18).mt(6).mb(4).h(28).rounded(10).cursor_pointer().text_size(11.5).text_color(INK.dim).bg(clean ? softFill() : INK.well).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => this.moreGroup(limKey, cx)).child("Show more")));
    }
    const { shown, rest } = sliceGroup(items, this.groupLimitOf(limKey));
    const expandedMore = this.groupLimitOf(limKey) > GROUP_ROWS && items.length > GROUP_ROWS;
    return v_flex().id("grp-" + key).w_full()
      .child(h_flex().id("hdr-" + key).px(clean ? 18 : 14).pt(first ? 4 : 14).pb(4).items_center().gap(6)
        .child(txt(title, 11.5, INK.dim).font_medium())
        .child(txt(String(items.length), 11, INK.dim)))
      .children(clean ? divided(shown, (c, f) => this.taskCard(c, now, f, key)) : shown.map((c) => this.taskCard(c, now, false, key)))
      .when(rest > 0, (el) => el.child(flexCenter().id("more-" + key).mx(18).mt(6).mb(4).h(28).rounded(10).cursor_pointer().text_size(11.5).text_color(INK.dim).bg(clean ? softFill() : INK.well).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => this.moreGroup(limKey, cx)).child("Show more")))
      .when(rest === 0 && expandedMore, (el) => el.child(flexCenter().id("less-" + key).mx(18).mt(4).mb(4).h(26).rounded(10).cursor_pointer().text_size(11).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => this.resetGroup(limKey, cx)).child("Show less")));
  }

  groupsFor(threads, now, query = "") {
    const bucket = Math.floor(now / 60_000), key = `${this.dataRev}|${this.snoozeRev}|${this.repo}|${query}|${bucket}`;
    if (this.streamCache?.key !== key) this.streamCache = { key, groups: deliverableGroups(threads, this.events, { now, snoozed: this.snoozed, query }) };
    return this.streamCache.groups;
  }

  body(now, threads, view) {
    const clean = INK.clean;
    if (this.tab === "okr") return this.okrBody(view, now);
    if (this.tab === "pending") {
      const groups = this.groupsFor(threads, now, "");
      const pending = groups.needsYou.map((c) => c.thread);
      return v_flex().id("pending-list").flex_1().min_h(0).overflow_y_scrollbar().pb(20).when(clean, (el) => el.bg(INK.chrome))
        .when(pending.length === 0, (el) => el.child(v_flex().px(18).items_center().gap(10)
          .child(this.empty("No pending decisions"))
          .when(groups.snoozed.length > 0, (x) => x.child(div().id("goto-snoozed").px(10).py(4).rounded(8).cursor_pointer().text_size(11.5).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => { this.tab = "stream"; this.openSections.add("snoozed"); cx.notify(); }).child(`${groups.snoozed.length} snoozed · View`)))))
        .children(clean ? divided(pending, (t, f) => this.pendingCard(t, now, f)) : pending.map((t) => this.pendingCard(t, now)));
    }
    const query = this.search.value(), skey = `${this.repo}|${query}`;
    if (skey !== this.streamKey) { this.streamKey = skey; this.streamLimit = 25; this.showDormant = false; this.groupLimits.clear(); this.confirmWithdraw = null; }
    const groups = this.groupsFor(threads, now, query), searching = Boolean(query.trim());
    const sections = [];
    if (searching) {
      const order = [
        ["needsYou", "Inbox"],
        ["inProgress", "Active"],
        ["recent", "Recent"],
        ["stalled", "Stalled"],
        ["snoozed", "Snoozed"],
        ["archived", "Older"],
        ["queued", "Queued"],
      ];
      for (const [k, label] of order) {
        const el = this.deliverableSection(k, label, groups[k], now, { folded: false, searching: true, first: sections.length === 0 });
        if (el) sections.push(el);
      }
    } else {
      // Only Active opens by default; Recent (finished work) folds to one header row like the archive groups.
      const active = this.deliverableSection("inProgress", "Active", groups.inProgress, now, { folded: false, searching: false, first: true });
      if (active) sections.push(active);
      const foldedOrder = [["recent", "Recent"], ["stalled", "Stalled"], ["snoozed", "Snoozed"], ["archived", "Older"], ["queued", "Queued"]];
      const foldedEls = [];
      for (const [k, label] of foldedOrder) {
        const el = this.deliverableSection(k, label, groups[k], now, { folded: true, searching: false });
        if (el) foldedEls.push(el);
      }
      if (!sections.length && foldedEls.length) sections.push(div().px(18).pt(14).pb(6).text_size(11.5).text_color(INK.dim).child(groups.recent.length ? "Nothing active" : "Nothing active or done in the last 48h"));
      if (foldedEls.length) sections.push(v_flex().w_full().pt(sections.length ? 8 : 0).children(foldedEls));
    }
    return v_flex().flex_1().min_h(0).gap(clean ? 0 : 8).when(clean, (el) => el.bg(INK.chrome))
      .child(clean
        ? h_flex().flex_none().px(18).pt(2).pb(10).child(h_flex().flex_1().h(34).pl(14).pr(7).gap(8).items_center().rounded(17).bg(softFill())
            .when(INK.surfaceSubtle === INK.chrome, (el) => el.border(1).border_color(subtleRule())).child(txt("⌕", 13))
            .child(Input.new(this.search).flex_1().h(26).bg("#00000000").border_0().text_color(INK.foreground).text_size(12.5))
            .when(Boolean(query), (el) => el.child(flexCenter().id("search-clear").size(20).rounded(10).cursor_pointer().text_size(12).text_color(INK.dim).hover((s) => s.bg(INK.hover).text_color(INK.foreground)).on_click((_e, cx) => { this.search.set_value(""); cx.notify(); }).child("×"))))
        : div().flex_none().px(14).child(hwGroove(Input.new(this.search).h(30).px(10))))
      .child(v_flex().id("stream-list").flex_1().min_h(0).overflow_y_scrollbar().pb(20).when(!clean, (el) => el.border_t(1).border_color(INK.hair))
        .when(sections.length === 0, (el) => el.child(div().px(18).child(this.empty(searching ? "No matching threads" : "No threads yet"))))
        .children(sections));
  }

  render() {
    skin();
    const clean = INK.clean, now = Date.now(), space = spaces().find((s) => s.active), key = space ? space.id ?? space.name : "";
    if (this.loaded && !this.error && key !== this.spaceKey) { this.spaceKey = key; this.repo = defaultScope(space, this.threads); this.scopeOpen = false; }
    if (this.tab !== "stream") { this.streamLimit = 25; this.showDormant = false; this.confirmWithdraw = null; }
    const vkey = `${this.dataRev}|${this.snoozeRev}|${this.repo}|${key}`;
    if (this.viewCache?.key !== vkey) {
      const threads = inScope(this.threads, this.repo), view = okrTab(threads);
      const chips = scopeChips(this.threads, this.repo).map((c) => {
        if (!c.blocked) return c;
        const snz = this.threads.filter((t) => (!c.repo || t.repo === c.repo) && t.status.startsWith("BLOCKED") && this.snoozed[t.thread] > now).length;
        return snz ? { ...c, blocked: Math.max(0, c.blocked - snz) } : c;
      });
      const pending = pendingOf(threads).filter((t) => !(this.snoozed[t.thread] > now)).length;
      this.viewCache = { key: vkey, chips, threads, view, pending };
    }
    const { chips, threads, view, pending } = this.viewCache, notice = this.error ? { ok: false, text: "Feed read failed · " + this.error } : liveReceipt(this.receipt, now);
    const controls = panelHidden() ? null : windowControls(INK);
    const head = clean
      ? h_flex().flex_none().h(BAR_H).px(14).gap(4).items_center().bg(INK.chrome).child(this.cleanTab("pending", "Inbox", pending, pending > 0)).child(this.cleanTab("stream", "Threads")).child(div().flex_1()).child(this.scopeControl()).when(Boolean(controls), (el) => el.child(controls))
      : h_flex().flex_none().h(44).px(14).gap(6).items_center().bg(INK.chrome).border_b(1).border_color(INK.hair).child(hwSegments().child(this.tabKey("pending", `Inbox (${pending})`, INK.blocked)).child(this.tabKey("stream", "Threads", INK.working))).child(div().flex_1()).child(hwReadout(`${threads.length} threads${this.error ? " · read failed" : ""}`)).when(Boolean(controls), (el) => el.child(controls));
    return v_flex().size_full().min_h(0).gap(clean ? 0 : 10).bg(INK.chrome).text_color(INK.foreground)
      .child(head)
      .when(clean && this.scopeOpen, (el) => el.child(this.scopeDrawer(chips)))
      .when(Boolean(notice), (el) => el.child(h_flex().id("notice").flex_none().mx(clean ? 18 : 14).mb(clean ? 8 : 0).items_center().gap(7).px(clean ? 12 : 10).h(clean ? 30 : 26).rounded(clean ? 10 : 4).bg(clean ? softFill() : INK.well).child(div().size(5).flex_none().rounded_full().bg(notice.ok ? (clean && !tinted() ? INK.muted : INK.working) : INK.blocked)).child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(notice.ok ? INK.muted : INK.blocked).child(notice.text))))
      .when(!clean, (el) => el.child(this.scopeDrawer(chips)))
      .child(this.body(now, threads, view));
  }
}
