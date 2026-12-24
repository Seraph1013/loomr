import { tr } from "../../core/i18n.js";
import { For, Show, createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { Check, FolderGit2, Layers, Menu, Moon, PanelLeftOpen, RotateCw, Search, Settings, Sun, X } from "./icons.jsx";
import { clip, isPending, quoteTextFor } from "../../core/view.js";
import { Drawer, ScrollArea, Select, Skeleton, TabsList, TabsTrigger, cn } from "./ui.jsx";
import { Chat } from "./chat.jsx";
import { Deliverables, Pending, TerminalSheet, livePending } from "./work.jsx";
import { Brand, REPO_RE, Sidebar, WorkerView } from "./herd.jsx";
import { api, write, copyText, questionPin, createChat, createFeed, createMedia, createOrch, createOrchs, createOutline, createSnooze, createTheme, createThreadEvents, createThreadRows } from "./data.js";
import { OUTLINE_KEYS, Outline } from "./outline.jsx";
import { leadsOf, readSide, writeSide } from "./rail.js";
import { createTree, without } from "./tree.js";
import { threadRefs } from "../../core/outline.js";
import { createScroller } from "./scroll.js";
import { SettingsSheet } from "./settings.jsx";
import { RadialSwitcher } from "./radial.jsx";
import { PhoneDock } from "./dock.jsx";
import { awayAlert, radialShown, repoTone } from "./radial-model.js";
import { chatMode, withPending } from "./orch.js";

const TABS = ["chat", "pending", "deliverables"];
const DESK_TABS = ["pending", "deliverables", "outline"];
const TAB_LABEL = { chat: tr("Chat"), pending: tr("Inbox"), deliverables: tr("Threads"), outline: tr("Outline") };
const ALL = "__all__";
const ANSWER_HOLD_MS = 60_000;
const BODIES_KEPT = 32;

const ScopeSelect = (props) => (
  <Select label={tr("Project scope")} value={props.feed.repo() || ALL} onChange={(v) => props.onPick(v === ALL ? "" : v)} mono={Boolean(props.feed.repo()) && props.label(props.feed.repo()) === props.feed.repo()}
    options={[{ value: ALL, label: tr("All") }, ...(props.feed.data()?.repos ?? []).map((r) => ({ value: r.repo, label: props.label(r.repo), hint: r.blocked > 0 ? r.blocked : undefined }))]}
    icon={<Show when={props.feed.repo()} fallback={<Layers class="size-3.5 shrink-0 text-ink-3" />}><FolderGit2 class="size-3.5 shrink-0 text-ink-3" /></Show>}
    class={cn("h-8 rounded-[10px] bg-transparent px-2.5 text-[12.5px] font-[560] text-ink-2 hover:bg-soft hover:text-ink", props.class)} />
);

const toggled = (s, k) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; };

export default function App() {
  const theme = createTheme(), feed = createFeed(), chat = createChat(), snz = createSnooze();
  const orch = createOrch(() => chat.repo, () => feed.all()?.terminals ?? (feed.error() ? [] : null));
  const wide = createMedia("(min-width: 1024px)"), tri = createMedia("(min-width: 1080px)");
  const [side, setSideState] = createSignal(readSide(localStorage));
  const setSide = (on) => { writeSide(localStorage, on); setSideState(on); };
  const sideOpen = () => wide() && (side() ?? tri());
  const [focus, setFocus] = createSignal(null);
  const orchs = createOrchs(), tree = createTree({ feed, chat, orch, orchs, focus, setFocus, valid: (r) => REPO_RE.test(r) });
  const [tab, setTabState] = createSignal([...TABS, "outline"].find((t) => location.hash === "#" + t || localStorage.getItem("loomr.tab") === t) ?? "pending");
  const setTab = (t) => { localStorage.setItem("loomr.tab", t); setTabState(t); };
  const [q, setQ] = createSignal(""), [peek, setPeek] = createSignal(null), [bodies, setBodies] = createSignal({});
  const [open, setOpen] = createSignal(new Set()), [sending, setSending] = createSignal(new Set()), [toast, setToast] = createSignal(null);
  const [groups, setGroups] = createSignal(new Set()), [quote, setQuote] = createSignal(null), [unfolded, setUnfolded] = createSignal(new Set());
  const [answered, setAnswered] = createSignal(new Map()), [drawer, setDrawer] = createSignal(false), [radial, setRadial] = createSignal(false);
  const [dismissErr, setDismissErr] = createSignal({});
  const [refreshing, setRefreshing] = createSignal(false), [settings, setSettings] = createSignal(false);
  const [chatFocus, setChatFocus] = createSignal(false);
  let search;
  const drafts = {};
  let started = false;
  const d = () => feed.data();

  const outline = createOutline(() => feed.repo() || chat.repo || feed.all()?.repos?.[0]?.repo || "");
  const [expanded, setExpandedState] = createSignal(localStorage.getItem("loomr.outline.expand") === "1");
  const setExpanded = (on) => { localStorage.setItem("loomr.outline.expand", on ? "1" : "0"); setExpandedState(on); };
  const [phoneOutline, setPhoneOutline] = createSignal(false), [autofocus, setAutofocus] = createSignal(false);
  let outlineHandle = null;
  const closeOutline = () => { outline.save(); setPhoneOutline(false); };
  const expandOutline = (on) => {
    setAutofocus(true);
    if (on) { if (tab() === "outline") setTab("pending"); setExpanded(true); }
    else { setExpanded(false); setTab("outline"); }
  };
  const jumpOutline = () => {
    setAutofocus(true);
    if (!wide()) { setPhoneOutline(true); return; }
    if (!expanded() && tab() !== "outline") return setTab("outline");
    outlineHandle?.focus();
  };
  let read = null;
  createEffect(() => [feed.rows(), feed.lane(), feed.now()], ([rows]) => {
    if (!rows || (rows === read && !untrack(outline.queued))) return;
    read = rows;
    outline.refresh();
  });
  const refRows = createThreadRows(feed, () => {
    const here = new Set((feed.all()?.threads ?? []).map((t) => t.thread));
    return feed.all() ? threadRefs((outline.tree() ?? []).map((n) => n.text).join("\n")).filter((id) => !here.has(id)) : [];
  });
  const refThreads = createMemo(() => [...(feed.all()?.threads ?? []), ...refRows()]);

  createEffect(d, (data) => {
    const remembered = untrack(() => chat.repo || feed.repo());
    if (started || !(remembered || data)) return;
    started = true;
    const fixed = remembered, fallback = () => data?.chat_repo || data?.repos[0]?.repo;
    if (fixed) return void chat.open(fixed);
    api("/api/orch/list").then((j) => leadsOf(j.orchestrators ?? [], data?.terminals ?? []).map((o) => o.repo).find((r) => REPO_RE.test(r ?? "")), () => null)
      .then((r) => { const pick = r || fallback(); if (pick) chat.open(pick); else started = false; });
  });
  onSettled(() => {
    const key = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.code === "KeyD" || e.key === "d" || e.key === "D")) {
        if (document.querySelector('[aria-modal="true"]')) return;
        e.preventDefault();
        return jumpOutline();
      }
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = document.activeElement;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      setTab("deliverables");
      requestAnimationFrame(() => search?.focus());
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  createEffect(toast, (t) => { if (!t) return; const id = setTimeout(() => setToast(null), 4000); return () => clearTimeout(id); });
  createEffect(() => [feed.all(), answered()], ([data, held]) => {
    if (!data || !held.size) return;
    const still = new Set(livePending(data.threads ?? [], {}, Date.now()).map((t) => t.thread)), now = Date.now();
    const next = new Map([...held].filter(([th, at]) => still.has(th) && now - at < ANSWER_HOLD_MS));
    if (next.size !== held.size) setAnswered(next);
  });

  const notify = (ok, text) => setToast({ ok, text, at: Date.now() });
  const hold = (to, on) => setSending((s) => { const n = new Set(s); if (on) n.add(to); else n.delete(to); return n; });
  const held = (to) => { if (!sending().has(to)) return false; notify(false, tr("Still sending the last message → ") + to); return true; };
  const failed = (to, err) => tr("Failed ") + (err.step || "http") + " → " + to + " · " + err.message;
  const unlogged = (err) => tr("Delivered → ") + err.sent + tr(" · not logged: ") + err.message;
  async function deliver(to, post, body, done) {
    body.text = String(body.text ?? "").trim();
    if (!body.text || held(to)) return false;
    hold(to, true); notify(true, tr("Sending → ") + to);
    try { notify(true, done(await post(body))); delete drafts[to]; return true; }
    catch (err) {
      if (err.sent) { notify(false, unlogged(err)); delete drafts[to]; return true; }
      notify(false, failed(to, err)); return false;
    }
    finally { hold(to, false); feed.reload(); }
  }
  const replied = (thread) => (j) => tr("Delivered → ") + (j.sent || thread) + tr(" · logged as your reply");
  const history = createThreadEvents((id) => setOpen((s) => without(s, id)));
  const act = {
    get now() { return feed.now(); },
    history,
    get bodies() { return bodies(); }, drafts, sending: (to) => sending().has(to), get open() { return open(); },
    peek: (id) => (wide() ? setFocus(id) : setPeek(id)), term: setPeek,
    get wide() { return wide(); },
    past: (thread, id) => { if (wide()) setFocus({ id, thread }); },
    toggle: (id) => setOpen((s) => toggled(s, id)),
    get snoozed() { return snz.map(); }, get groups() { return groups(); }, get unfolded() { return unfolded(); }, get answered() { return answered(); }, get dismissErr() { return dismissErr(); },
    unfold: (id) => {
      const folding = unfolded().has(id);
      setUnfolded((s) => toggled(s, id));
      if (folding) setOpen((o) => without(o, id));
    },
    toggleGroup: (k) => setGroups((s) => toggled(s, k)),
    showSnoozed: () => { setGroups((s) => new Set(s).add("snoozed")); setQ(""); setTab("deliverables"); },
    snooze: (t, ms, label) => { snz.snooze(t.thread, ms); notify(true, tr("Snoozed ") + label + " → " + clip(t.title ?? t.thread, 24)); },
    unsnooze: (t) => { snz.unsnooze(t.thread); notify(true, tr("Back in Inbox → ") + clip(t.title ?? t.thread, 24)); },
    cite: (t) => {
      if (!chat.repo) { notify(false, tr("Pick a project in Chat first, then quote")); return false; }
      setFocus(null); if (!wide()) setTab("chat");
      setQuote({ text: quoteTextFor(t), at: Date.now() });
      return true;
    },
    async expand(id) {
      if (id in bodies()) return setBodies(({ [id]: _, ...rest }) => rest);
      try { const j = await api("/api/body?id=" + encodeURIComponent(id)); setBodies((b) => Object.fromEntries([...Object.entries(b), [id, j.body]].slice(-BODIES_KEPT))); }
      catch (err) { notify(false, tr("Expand failed ") + id + " · " + err.message); }
    },
    send: (thread, text) => deliver(thread, (b) => write("/api/reply", b), { thread, text }, replied(thread)),
    async answer(t, text, approve = false) {
      const thread = t.thread;
      text = String(text ?? "").trim();
      if (!text || held(thread)) return false;
      hold(thread, true);
      setAnswered((m) => new Map(m).set(thread, Date.now()));
      try { notify(true, replied(thread)(await write("/api/reply", { thread, text, ...(approve ? { approve: true } : {}), ...questionPin(t) }))); return true; }
      catch (err) {
        if (err.sent) { notify(false, unlogged(err)); return true; }
        setAnswered((m) => { const n = new Map(m); n.delete(thread); return n; });
        notify(false, err.stale ? tr("Not sent → ") + thread + tr(" · the question changed, here is the new one (") + err.message + ")" : failed(thread, err));
        return false;
      } finally { hold(thread, false); feed.reload(); }
    },
    async dismiss(t) {
      const thread = t.thread;
      if (held(thread)) return false;
      hold(thread, true);
      setDismissErr(({ [thread]: _, ...rest }) => rest);
      setAnswered((m) => new Map(m).set(thread, Date.now()));
      try { await write("/api/reply", { thread, dismiss: true, ...questionPin(t) }); notify(true, tr("Dismissed → ") + clip(t.title ?? thread, 24)); return true; }
      catch (err) {
        setAnswered((m) => { const n = new Map(m); n.delete(thread); return n; });
        setDismissErr((m) => ({ ...m, [thread]: tr("Dismiss failed · ") + (err.stale ? tr("the question changed, here is the new one") : err.message) }));
        return false;
      } finally { hold(thread, false); feed.reload(); }
    },
    async workspace(t, verdict) {
      const thread = t.thread, w = t.workspace;
      if (!w?.rev || held(thread)) return false;
      hold(thread, true);
      setAnswered((m) => new Map(m).set(thread, Date.now()));
      try { await write("/api/reply", { thread, workspace: verdict, rev: w.rev }); notify(true, (verdict === "confirm" ? tr("Confirmed → ") : tr("Declined → ")) + clip(w.slug, 24)); return true; }
      catch (err) {
        setAnswered((m) => { const n = new Map(m); n.delete(thread); return n; });
        notify(false, err.stale ? tr("Not sent → ") + thread + tr(" · the question changed (") + err.message + ")" : failed(thread, err));
        return false;
      } finally { hold(thread, false); feed.reload(); }
    },
    toInbox: (t) => {
      setFocus(null); setTab("pending");
      setTimeout(() => {
        const el = document.querySelector('[data-pending-card="' + CSS.escape(t.thread) + '"]');
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        el?.focus?.({ preventScroll: true });
      }, 80);
    },
    sendTerm: (id, text) => deliver(id, (b) => api("/api/terminal/send", b), { id, text }, () => tr("Delivered → ") + id),
    copy: (text) => copyText(text).then(() => notify(true, tr("Copied ") + text), (err) => notify(false, tr("Copy failed · ") + err.message)),
  };

  const threads = () => d()?.threads ?? [];
  const pending = createMemo(() => livePending(threads(), snz.map(), Date.now(), answered()).length);
  const away = () => (d()?.repos ?? []).filter((r) => r.repo !== feed.repo()).reduce((n, r) => n + r.blocked, 0);
  const rail = () => (tab() === "chat" || (tab() === "outline" && expanded()) ? "pending" : tab());
  const wtab = () => (tab() === "outline" || (wide() && tab() === "chat") ? "pending" : tab());
  const railOutline = () => wide() && rail() === "outline";
  const board = createScroller(() => wtab() + ":" + (feed.repo() || ""));
  const Trigger = (p) => (
    <TabsTrigger value={p.t} active={(p.desk ? rail() : wtab()) === p.t} onSelect={(t) => (t !== "outline" ? setTab(t) : expanded() ? expandOutline(false) : (setAutofocus(true), setTab(t)))} class={p.class}>
      <span class="whitespace-nowrap">{TAB_LABEL[p.t]}</span>
      <Show when={p.t === "pending" && pending()}><span class="seg-n inline-flex items-center gap-1"><span class="dot red" />{pending()}</span></Show>
      <Show when={p.t === "outline" && outline.queued()}><span class="dot hollow" aria-label={outline.queued() + " queued"} /></Show>
    </TabsTrigger>
  );
  const expandBtn = () => (
    <Show when={wide() && !sideOpen()}>
      <button type="button" class="icon-btn -ml-1 mr-1" onClick={() => setSide(true)} aria-label={tr("Expand sidebar")} aria-expanded="false" title={tr("Expand sidebar")}><PanelLeftOpen /></button>
    </Show>
  );
  const cols = () => (sideOpen() ? 3 : 2);
  const grid = () => (sideOpen() ? "grid-cols-[clamp(224px,17.5vw,252px)_minmax(0,1fr)_clamp(360px,30vw,428px)]" : "grid-cols-[minmax(0,1fr)_clamp(360px,36vw,420px)]");
  const chatThreads = createMemo(() => (feed.all()?.threads ?? []).filter((t) => t.repo === chat.repo));
  const chatView = () => <Chat chat={chat} orch={orch} threads={chatThreads()} act={act} repos={d()?.repos ?? []} label={tree.label} quote={quote()} onQuoted={() => setQuote(null)} lead={expandBtn()} phone={!wide()} picker={wide() && !sideOpen()} focus={chatFocus()} onToggleFocus={() => setChatFocus((f) => !f)} onShowAll={() => setChatFocus(false)} />;
  const center = () => <Show when={focus()} keyed fallback={chatView()}>{(f) => <WorkerView id={f.id ?? f} thread={f.thread} data={feed.all()} onBack={() => setFocus(null)} act={act} lead={expandBtn()} />}</Show>;
  const here = () => { const r = (tab() === "chat" && !focus() && chat.repo) || feed.repo(); return r ? tree.label(r) : tr("All"); };
  const themeBtn = () => (
    <button type="button" class="icon-btn max-lg:size-10" onClick={() => theme.toggle()} aria-label={theme.dark() ? tr("Light mode") : tr("Dark mode")} title={theme.dark() ? tr("Light mode") : tr("Dark mode")}>
      <Show when={theme.dark()} fallback={<Moon />}><Sun /></Show>
    </button>
  );
  const settingsBtn = () => (
    <button type="button" data-settings-open class="icon-btn max-lg:size-10" onClick={() => setSettings(true)} aria-label={tr("Settings")} title={tr("Settings")}><Settings /></button>
  );
  const sidebar = (extra) => <Sidebar data={feed.all()} scoped={d()} error={feed.error()} repo={feed.repo()} chat={chat} orch={orch} tree={tree} workspaces={orchs.workspaces()} onNotice={notify} onSettings={() => setSettings(true)} {...extra} />;
  const openThread = (t) => {
    if (!wide()) {
      closeOutline();
      if (isPending(t)) return act.toInbox(t);
      setFocus(null); setTab("deliverables"); setQ(t.thread);
      return;
    }
    if (expanded()) expandOutline(false);
    if (feed.repo() && feed.repo() !== t.repo) tree.scope(t.repo);
    const live = t.terminal && (feed.all()?.terminals ?? []).some((x) => x.address === t.terminal);
    setFocus(live ? t.terminal : { id: t.terminal || t.thread, thread: t.thread });
  };
  const openLead = (repo, terminal) => {
    if (!wide()) closeOutline();
    else if (expanded()) expandOutline(false);
    setFocus(null);
    tree.pickOrch(repo, terminal || null);
    if (!wide()) setTab("chat");
  };
  const askLead = async () => {
    setSettings(false); setFocus(null);
    if (!wide()) { closeOutline(); setTab("chat"); } else if (expanded()) setExpanded(false);
    const repo = chat.repo || feed.repo() || null;
    let j;
    try { j = await api("/api/config/handoff", { repo, terminal: (repo && repo === chat.repo && orch.terminal) || null }); }
    catch (err) { j = { delivered: null, path: null, reason: err.message }; }
    const d = j.delivered;
    if (d) {
      if (d.repo) tree.pickOrch(d.repo, d.terminal);
      if (!wide()) setTab("chat");
      return notify(true, tr("Sent to the Lead ") + (d.terminal ? "\u2192 " + d.terminal : "\u00b7 " + d.repo + " Chat"));
    }
    notify(false, tr("No Lead took it · ") + j.reason + tr(" · the request is in the composer"));
    const text = "Configure loomr with me: run loomr config --schema, show me my current setup and options, then apply what I ask with loomr config apply." + (j.path ? " Config file: " + j.path : "");
    requestAnimationFrame(() => setQuote({ text, at: Date.now() }));
  };
  const blockedBy = createMemo(() => new Map((feed.all()?.repos ?? []).map((r) => [r.repo, r.blocked])));
  const threadsById = createMemo(() => new Map((feed.all()?.threads ?? []).map((t) => [t.thread, t])));
  const hereRepo = () => feed.repo() || chat.repo || "";
  const chatHerdr = createMemo(() => chatMode(orch) === "herdr");
  const chatHiddenCount = createMemo(() => (chatFocus() && chatHerdr() ? withPending(orch.rows, orch.pending).filter((r) => r.bg).length : 0));
  const radialItems = createMemo(() => (tree.repos().length >= 2
    ? tree.repos().map((r) => ({ repo: r, label: tree.label(r), tone: repoTone(blockedBy().get(r) ?? 0, tree.spaces().get(r), threadsById()), current: r === hereRepo() }))
    : []));
  const radialOn = () => radialShown({ phone: !wide(), repos: tree.repos(), editing: phoneOutline() });
  const radialFocusShown = () => tab() === "chat" && !focus() && chatHerdr();
  createEffect(() => drawer() || settings() || !radialOn(), (shut) => { if (shut) setRadial(false); });
  const pickRadial = (r) => { setRadial(false); if (r !== feed.repo()) tree.scope(r); };
  const outlineRepos = () => (feed.all()?.repos ?? []).map((r) => ({ value: r.repo, label: tree.label(r.repo) }));
  const outlineView = (mode, lead) => (
    <Outline store={outline} threads={refThreads()} repos={outlineRepos()} label={tree.label} mode={mode} onExpand={expandOutline} onClose={closeOutline}
      onOpenThread={openThread} onOpenLead={openLead} lead={lead} autofocus={autofocus()} handle={(h) => (outlineHandle = h)} />
  );

  const Board = () => (
    <>
      <Show when={wtab() === "deliverables"}>
        <div class="shrink-0 px-3 pb-1">
          <div class="relative min-w-0">
            <Search class="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-ink-3" />
            <input ref={(el) => (search = el)} type="search" value={q()} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Escape" && q()) { e.preventDefault(); setQ(""); } }}
              placeholder={tr("Search threads…")} enterkeyhint="search" autocomplete="off" aria-label={tr("Search threads")}
              class="h-9 w-full min-w-0 rounded-full bg-fill pr-9 pl-9 text-[13px] text-ink outline-none transition-[background-color,box-shadow] placeholder:text-ink-3 focus:bg-[var(--focus)] focus:shadow-[var(--shadow-focus)] [&::-webkit-search-cancel-button]:appearance-none max-lg:h-10 max-lg:text-[14px]" />
            <Show when={q()} fallback={<kbd class="kbd pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 max-lg:hidden">/</kbd>}>
              <button type="button" onClick={() => setQ("")} aria-label={tr("Clear search")} class="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-3 hover:bg-fill hover:text-ink"><X class="size-3" /></button>
            </Show>
          </div>
        </div>
      </Show>
      <ScrollArea ref={(el) => board.viewport(el)} class="fade-top min-h-0 flex-1">
        <div ref={(el) => board.content(el)} role="tabpanel" data-panel={wtab()} class="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-3.5 px-3 pt-2.5 pb-[max(1.75rem,env(safe-area-inset-bottom))] max-lg:pb-7">
          <Show when={feed.error()}><div class="flex min-w-0 items-center gap-2 rounded-xl bg-sheet px-3.5 py-2.5 text-[12.5px] text-ink-2 shadow-[var(--shadow-card)]"><span class="dot red" /><span class="min-w-0 break-words">{tr("Feed read failed ·")}{" "}{feed.error()}</span></div></Show>
          <Show when={d()} fallback={<For each={[0, 1, 2]}>{() => <div class="card gap-3"><div class="flex gap-2"><Skeleton class="h-4 w-16" /><Skeleton class="h-4 w-24" /></div><Skeleton class="h-4 w-3/4" /><Skeleton class="h-10 w-full" /></div>}</For>}>
            <Show when={wtab() === "pending"} fallback={<Deliverables feed={feed} threads={threads()} verified={d().verified_total} repo={feed.repo()} q={q()} act={act} />}>
              <Pending threads={threads()} act={act} away={away()} />
            </Show>
          </Show>
        </div>
      </ScrollArea>
    </>
  );

  return (
    <div data-shell class="fixed inset-x-0 top-0 flex h-dvh w-full max-w-full min-w-0 flex-col overflow-hidden overflow-x-hidden bg-canvas pt-[env(safe-area-inset-top)]">
      <Show when={feed.staleBuild()}>
        <div class="shrink-0 px-2 pt-2">
          <button type="button" data-refresh-build aria-busy={refreshing() ? "true" : "false"} disabled={refreshing()} onClick={() => { setRefreshing(true); feed.hardReload(); }}
            class="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] bg-ink px-4 text-[14px] font-[620] whitespace-nowrap text-sheet outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-default disabled:opacity-70 lg:h-9 lg:text-[13px]">
            <RotateCw class={cn("size-4 shrink-0", refreshing() && "animate-spin")} />
            <span aria-live="polite">{refreshing() ? tr("Refreshing…") : tr("New version · Refresh")}</span>
          </button>
        </div>
      </Show>
      <Show when={wide()} fallback={
        <>
        <Show when={phoneOutline()}><div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden overflow-x-hidden rounded-[16px] bg-sheet">{outlineView("phone")}</div></Show>
        <div class={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden overflow-x-hidden", phoneOutline() && "hidden")}>
          <div data-topbar class="grid h-13 min-w-0 shrink-0 grid-cols-[2.5rem_minmax(0,1fr)_2.5rem] items-center gap-1 px-1.5">
            <button type="button" aria-label={tr("Open workspaces")} title={tr("Workspaces")} onClick={() => setDrawer(true)} class="icon-btn relative size-10 rounded-[12px] text-ink-2">
              <Menu class="size-[18px]" /><Show when={(d()?.repos ?? []).some((r) => r.blocked > 0)}><span class="dot red absolute top-2 right-2" /></Show>
            </button>
            <Brand class="h-10 justify-center gap-2 px-0">
              <span data-here class="min-w-0 truncate text-[12.5px] font-[520] text-ink-3" title={here()}>{here()}</span>
            </Brand>
            <div class="flex justify-end">{settingsBtn()}</div>
          </div>
          <Show when={tab() === "chat"} fallback={<Board />}>
            <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden rounded-[16px] bg-sheet shadow-[var(--shadow)]">{center()}</div>
          </Show>
        </div>
        <PhoneDock tabs={TABS} labels={TAB_LABEL} tab={wtab()} pending={pending()} outline={phoneOutline()} queued={outline.queued()} keys={OUTLINE_KEYS}
          onSelect={(t) => { if (phoneOutline()) closeOutline(); setTab(t); }} onOutline={() => (phoneOutline() ? closeOutline() : jumpOutline())} />
        </>
      }>
        <div data-cols={cols()} data-outline-mode={expanded() ? "center" : railOutline() ? "rail" : undefined} class={cn("grid min-h-0 flex-1 overflow-hidden py-2 pr-2", grid(), !sideOpen() && "pl-2")}>
          <Show when={sideOpen()}>{sidebar({ class: "pt-2 pr-2.5 pl-3", onCollapse: () => setSide(false) })}</Show>
          <main class="sheet flex min-h-0 min-w-0 flex-col overflow-hidden overflow-x-hidden">
            <Show when={expanded()}>{outlineView("center", expandBtn())}</Show>
            <div class={cn("flex min-h-0 min-w-0 flex-1 flex-col", expanded() && "hidden")}>{center()}</div>
          </main>
          <div class="flex min-h-0 min-w-0 flex-col overflow-hidden pl-1">
            <div class="flex h-13 min-w-0 shrink-0 items-center gap-2 px-3">
              <TabsList class="shrink-0">{DESK_TABS.map((t) => <Trigger t={t} desk />)}</TabsList>
              <Show when={!sideOpen() && !railOutline()}><ScopeSelect feed={feed} label={tree.label} onPick={tree.scope} class="max-w-40 min-w-0" /></Show>
              <div class="ml-auto flex shrink-0 items-center"><Show when={!sideOpen()}>{settingsBtn()}</Show>{themeBtn()}</div>
            </div>
            <Show when={railOutline()} fallback={<Board />}>{outlineView("rail")}</Show>
          </div>
        </div>
      </Show>

      <Show when={radialOn()}>
        <RadialSwitcher items={radialItems()} alert={awayAlert(tree.repos(), hereRepo(), blockedBy())} open={radial()} onOpen={setRadial} onPick={pickRadial}
          showFocus={radialFocusShown()} focus={chatFocus()} hiddenCount={chatHiddenCount()} onToggleFocus={() => setChatFocus((f) => !f)}
          dark={theme.dark()} onToggleTheme={() => theme.toggle()} />
      </Show>
      <Drawer open={!wide() && drawer()} onClose={() => setDrawer(false)} title={tr("Workspaces")}>
        {sidebar({ class: "min-h-0 flex-1 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]", onPicked: () => { setDrawer(false); setTab("chat"); }, onSettings: () => { setDrawer(false); setSettings(true); } })}
      </Drawer>
      <TerminalSheet id={peek()} onClose={() => setPeek(null)} />
      <SettingsSheet open={settings()} onClose={() => setSettings(false)} onSaved={() => notify(true, tr("Settings saved"))} onLead={askLead} theme={wide() ? null : themeBtn} />
      <For each={toast() ? [toast()] : []}>{(t) => (
        <div role="status" aria-live="polite" class="fixed bottom-[calc(8.75rem+env(safe-area-inset-bottom))] left-1/2 z-50 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full bg-sheet px-4 py-2 text-[13px] text-ink shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)] animate-in fade-in-0 slide-in-from-bottom-2 lg:top-16 lg:bottom-auto lg:px-3.5 lg:py-1.5 lg:text-[12.5px] lg:slide-in-from-top-1">
          <Show when={t.ok} fallback={<span class="dot red" />}><Check class="size-3.5 shrink-0 text-ink-3" /></Show>
          <span class="min-w-0 truncate">{t.text}</span>
        </div>
      )}</For>
    </div>
  );

}
