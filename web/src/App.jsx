import { For, Show, createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { Check, FolderGit2, Layers, Menu, Moon, PanelLeftOpen, Search, Sun, X } from "./icons.jsx";
import { clip, quoteTextFor } from "../../mods/spec01-panel/panel.js";
import { Drawer, ScrollArea, Select, Skeleton, TabsList, TabsTrigger, cn } from "./ui.jsx";
import { Chat } from "./chat.jsx";
import { Deliverables, Pending, TerminalSheet, livePending } from "./work.jsx";
import { REPO_RE, Sidebar, WorkerView } from "./herd.jsx";
import { api, copyText, createChat, createFeed, createMedia, createOrch, createOrchs, createSnooze, createTheme } from "./data.js";
import { leadsOf, readSide, writeSide } from "./rail.js";
import { createTree } from "./tree.js";
import { createScroller } from "./scroll.js";

// Same mental model as Herdr's right column: Inbox | Threads on a desk, Chat joins them as a third tab on a phone.
const TABS = ["chat", "pending", "deliverables"];
const TAB_LABEL = { chat: "Chat", pending: "Inbox", deliverables: "Threads" };
const ALL = "__all__";
// An answered card stays out of Inbox until the feed stops listing it as blocked (or this long has passed).
const ANSWER_HOLD_MS = 60_000;

const ScopeSelect = (props) => (
  <Select label="Project scope" value={props.feed.repo() || ALL} onChange={(v) => props.onPick(v === ALL ? "" : v)} mono={Boolean(props.feed.repo())}
    options={[{ value: ALL, label: "All" }, ...(props.feed.data()?.repos ?? []).map((r) => ({ value: r.repo, label: r.repo, hint: r.blocked > 0 ? r.blocked : undefined }))]}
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
  const tree = createTree({ feed, chat, orch, orchs: createOrchs(), focus, setFocus, valid: (r) => REPO_RE.test(r) });
  const [tab, setTabState] = createSignal(TABS.find((t) => location.hash === "#" + t || localStorage.getItem("loomr.tab") === t) ?? "pending");
  const setTab = (t) => { localStorage.setItem("loomr.tab", t); setTabState(t); };
  const [q, setQ] = createSignal(""), [peek, setPeek] = createSignal(null), [bodies, setBodies] = createSignal({});
  const [open, setOpen] = createSignal(new Set()), [busy, setBusy] = createSignal(false), [toast, setToast] = createSignal(null);
  const [groups, setGroups] = createSignal(new Set()), [quote, setQuote] = createSignal(null), [unfolded, setUnfolded] = createSignal(new Set());
  const [answered, setAnswered] = createSignal(new Map()), [drawer, setDrawer] = createSignal(false);
  let search;
  const drafts = {};
  let started = false;
  const d = () => feed.data();

  // First Chat project: the remembered one, else the scoped repo; under All, the first repo with a live Herdr agent, a real Lead first.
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
  // A fresh feed settles the optimistic answers: a thread it no longer lists as blocked leaves the hold. It reads the whole feed:
  // the Chat can answer for a project outside the Inbox scope.
  createEffect(() => [feed.all(), answered()], ([data, held]) => {
    if (!data || !held.size) return;
    const still = new Set(livePending(data.threads ?? [], {}, Date.now()).map((t) => t.thread)), now = Date.now();
    const next = new Map([...held].filter(([th, at]) => still.has(th) && now - at < ANSWER_HOLD_MS));
    if (next.size !== held.size) setAnswered(next);
  });

  const notify = (ok, text) => setToast({ ok, text, at: Date.now() });
  async function deliver(to, path, body, done) {
    body.text = String(body.text ?? "").trim();
    if (!body.text || busy()) return false;
    setBusy(true); notify(true, "Sending → " + to);
    try { notify(true, done(await api(path, body))); delete drafts[to]; return true; }
    catch (err) { notify(false, "Failed " + (err.step || "http") + " → " + to + " · " + err.message); return false; }
    finally { setBusy(false); feed.reload(); }
  }
  const replied = (thread) => (j) => "Delivered → " + (j.sent || thread) + " · logged as your reply";
  const act = {
    get now() { return Date.parse(d()?.now ?? "") || Date.now(); },
    get bodies() { return bodies(); }, drafts, get busy() { return busy(); }, get open() { return open(); },
    peek: (id) => (wide() ? setFocus(id) : setPeek(id)), term: setPeek,
    toggle: (id) => setOpen((s) => toggled(s, id)),
    get snoozed() { return snz.map(); }, get groups() { return groups(); }, get unfolded() { return unfolded(); }, get answered() { return answered(); },
    // A compact Threads row opens into its full card; folding it again also closes its history.
    unfold: (id) => {
      const folding = unfolded().has(id);
      setUnfolded((s) => toggled(s, id));
      if (folding) setOpen((o) => { const m = new Set(o); m.delete(id); return m; });
    },
    toggleGroup: (k) => setGroups((s) => toggled(s, k)),
    showSnoozed: () => { setGroups((s) => new Set(s).add("snoozed")); setQ(""); setTab("deliverables"); },
    snooze: (t, ms, label) => { snz.snooze(t.thread, ms); notify(true, "Snoozed " + label + " → " + clip(t.title ?? t.thread, 24)); },
    unsnooze: (t) => { snz.unsnooze(t.thread); notify(true, "Back in Inbox → " + clip(t.title ?? t.thread, 24)); },
    // True once the quote is in the composer; the button that was clicked says so, no toast.
    cite: (t) => {
      if (!chat.repo) { notify(false, "Pick a project in Chat first, then quote"); return false; }
      setFocus(null); if (!wide()) setTab("chat");
      setQuote({ text: quoteTextFor(t), at: Date.now() });
      return true;
    },
    async expand(id) {
      if (id in bodies()) return setBodies(({ [id]: _, ...rest }) => rest);
      try { const j = await api("/api/body?id=" + encodeURIComponent(id)); setBodies((b) => ({ ...b, [id]: j.body })); }
      catch (err) { notify(false, "Expand failed " + id + " · " + err.message); }
    },
    send: (thread, text) => deliver(thread, "/api/reply", { thread, text }, replied(thread)),
    // An Inbox answer (an option or a custom reply): the card leaves at once; a failed send brings it back with a toast.
    async answer(thread, text) {
      text = String(text ?? "").trim();
      if (!text) return false;
      setAnswered((m) => new Map(m).set(thread, Date.now()));
      try { notify(true, replied(thread)(await api("/api/reply", { thread, text }))); return true; }
      catch (err) {
        setAnswered((m) => { const n = new Map(m); n.delete(thread); return n; });
        notify(false, "Failed " + (err.step || "http") + " → " + thread + " · " + err.message);
        return false;
      } finally { feed.reload(); }
    },
    toInbox: (t) => {
      setFocus(null); setTab("pending");
      setTimeout(() => {
        const el = document.querySelector('[data-pending-card="' + CSS.escape(t.thread) + '"]');
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        el?.focus?.({ preventScroll: true });
      }, 80);
    },
    sendTerm: (id, text) => deliver(id, "/api/terminal/send", { id, text }, () => "Delivered → " + id),
    copy: (text) => copyText(text).then(() => notify(true, "Copied " + text), (err) => notify(false, "Copy failed · " + err.message)),
  };

  const threads = () => d()?.threads ?? [], events = () => d()?.events ?? {};
  const pending = createMemo(() => livePending(threads(), snz.map(), Date.now(), answered()).length);
  const away = () => (d()?.repos ?? []).filter((r) => r.repo !== feed.repo()).reduce((n, r) => n + r.blocked, 0);
  const wtab = () => (wide() && tab() === "chat" ? "pending" : tab());
  // Inbox and Threads each keep their own reading position per project (a tab switch, a trip to Chat and back).
  const board = createScroller(() => wtab() + ":" + (feed.repo() || ""));
  const Trigger = (p) => (
    <TabsTrigger value={p.t} active={(p.desk ? wtab() : tab()) === p.t} onSelect={setTab} class={p.class}>
      <span class="whitespace-nowrap">{TAB_LABEL[p.t]}</span>
      <Show when={p.t === "pending" && pending()}><span class="seg-n inline-flex items-center gap-1"><span class="dot red" />{pending()}</span></Show>
    </TabsTrigger>
  );
  const expandBtn = () => (
    <Show when={wide() && !sideOpen()}>
      <button type="button" class="icon-btn -ml-1 mr-1" onClick={() => setSide(true)} aria-label="Expand sidebar" aria-expanded="false" title="Expand sidebar"><PanelLeftOpen /></button>
    </Show>
  );
  const chatThreads = createMemo(() => (feed.all()?.threads ?? []).filter((t) => t.repo === chat.repo));
  const chatView = () => <Chat chat={chat} orch={orch} threads={chatThreads()} events={feed.all()?.events ?? {}} act={act} repos={d()?.repos ?? []} quote={quote()} onQuoted={() => setQuote(null)} lead={expandBtn()} phone={!wide()} picker={wide() && !sideOpen()} />;
  const center = () => <Show when={focus()} keyed fallback={chatView()}>{(id) => <WorkerView id={id} data={feed.all()} onBack={() => setFocus(null)} act={act} lead={expandBtn()} />}</Show>;
  // The phone's one project label: over the Chat the project it talks to (the scope may be All), elsewhere the scope.
  const here = () => (tab() === "chat" && !focus() && chat.repo) || feed.repo() || "All";
  const themeBtn = () => (
    <button type="button" class="icon-btn max-lg:size-10" onClick={() => theme.toggle()} aria-label={theme.dark() ? "Light mode" : "Dark mode"} title={theme.dark() ? "Light mode" : "Dark mode"}>
      <Show when={theme.dark()} fallback={<Moon />}><Sun /></Show>
    </button>
  );
  const sidebar = (extra) => <Sidebar data={feed.all()} scoped={d()} error={feed.error()} repo={feed.repo()} chat={chat} orch={orch} tree={tree} {...extra} />;

  const Board = () => (
    <>
      <Show when={wtab() === "deliverables"}>
        <div class="shrink-0 px-3 pb-1">
          <div class="relative min-w-0">
            <Search class="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-ink-3" />
            <input ref={(el) => (search = el)} type="search" value={q()} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Escape" && q()) { e.preventDefault(); setQ(""); } }}
              placeholder="Search threads…" enterkeyhint="search" autocomplete="off" aria-label="Search threads"
              class="h-9 w-full min-w-0 rounded-full bg-fill pr-9 pl-9 text-[13px] text-ink outline-none transition-[background-color,box-shadow] placeholder:text-ink-3 focus:bg-[var(--focus)] focus:shadow-[var(--shadow-focus)] [&::-webkit-search-cancel-button]:appearance-none max-lg:h-10 max-lg:text-[14px]" />
            <Show when={q()} fallback={<kbd class="kbd pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 max-lg:hidden">/</kbd>}>
              <button type="button" onClick={() => setQ("")} aria-label="Clear search" class="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-3 hover:bg-fill hover:text-ink"><X class="size-3" /></button>
            </Show>
          </div>
        </div>
      </Show>
      <ScrollArea ref={(el) => board.viewport(el)} class="fade-top min-h-0 flex-1">
        <div ref={(el) => board.content(el)} role="tabpanel" data-panel={wtab()} class="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-3.5 px-3 pt-2.5 pb-[max(1.75rem,env(safe-area-inset-bottom))]">
          <Show when={feed.error()}><div class="flex min-w-0 items-center gap-2 rounded-xl bg-sheet px-3.5 py-2.5 text-[12.5px] text-ink-2 shadow-[var(--shadow-card)]"><span class="dot red" /><span class="min-w-0 break-words">Feed read failed · {feed.error()}</span></div></Show>
          <Show when={d()} fallback={<For each={[0, 1, 2]}>{() => <div class="card gap-3"><div class="flex gap-2"><Skeleton class="h-4 w-16" /><Skeleton class="h-4 w-24" /></div><Skeleton class="h-4 w-3/4" /><Skeleton class="h-10 w-full" /></div>}</For>}>
            <Show when={wtab() === "pending"} fallback={<Deliverables threads={threads()} events={events()} repo={feed.repo()} q={q()} act={act} />}>
              <Pending threads={threads()} events={events()} act={act} away={away()} />
            </Show>
          </Show>
        </div>
      </ScrollArea>
    </>
  );

  return (
    <div class="flex h-dvh w-full max-w-full min-w-0 flex-col overflow-hidden overflow-x-hidden bg-canvas pt-[env(safe-area-inset-top)]">
      <Show when={wide()} fallback={
        <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden overflow-x-hidden">
          <div class="flex h-13 min-w-0 shrink-0 items-center gap-2 px-3">
            <button type="button" aria-label="Open workspaces" title="Workspaces" onClick={() => setDrawer(true)}
              class="flex h-10 min-w-0 flex-[1_1_auto] cursor-pointer items-center gap-2 rounded-[10px] px-1.5 text-left text-[14px] font-[620] text-ink transition-colors hover:bg-soft">
              <span class="relative flex shrink-0"><Menu class="size-[18px] text-ink-2" /><Show when={(d()?.repos ?? []).some((r) => r.blocked > 0)}><span class="dot red absolute -top-0.5 -right-1" /></Show></span>
              <span data-here class="min-w-0 truncate">{here()}</span>
            </button>
            <TabsList class="shrink-0">{TABS.map((t) => <Trigger t={t} />)}</TabsList>
            <div class="flex flex-[1_0_2.5rem] justify-end">{themeBtn()}</div>
          </div>
          <Show when={tab() === "chat"} fallback={<Board />}>
            <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden rounded-t-[16px] bg-sheet shadow-[var(--shadow)]">{center()}</div>
          </Show>
        </div>
      }>
        <div data-cols={sideOpen() ? 3 : 2} class={cn("grid min-h-0 flex-1 overflow-hidden py-2 pr-2", sideOpen() ? "grid-cols-[clamp(224px,17.5vw,252px)_minmax(0,1fr)_clamp(360px,30vw,428px)]" : "grid-cols-[minmax(0,1fr)_clamp(360px,36vw,420px)] pl-2")}>
          <Show when={sideOpen()}>{sidebar({ class: "pt-2 pr-2.5 pl-3", onCollapse: () => setSide(false) })}</Show>
          <main class="sheet flex min-h-0 min-w-0 flex-col overflow-hidden overflow-x-hidden">{center()}</main>
          <div class="flex min-h-0 min-w-0 flex-col overflow-hidden pl-1">
            <div class="flex h-13 min-w-0 shrink-0 items-center gap-2 px-3">
              <TabsList class="shrink-0">{TABS.slice(1).map((t) => <Trigger t={t} desk />)}</TabsList>
              <Show when={!sideOpen()}><ScopeSelect feed={feed} onPick={tree.scope} class="max-w-40 min-w-0" /></Show>
              <div class="ml-auto flex shrink-0 items-center">{themeBtn()}</div>
            </div>
            <Board />
          </div>
        </div>
      </Show>

      <Drawer open={!wide() && drawer()} onClose={() => setDrawer(false)} title="Workspaces">
        {sidebar({ class: "min-h-0 flex-1 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]", onPicked: () => { setDrawer(false); setTab("chat"); } })}
      </Drawer>
      <TerminalSheet id={peek()} onClose={() => setPeek(null)} />
      <For each={toast() ? [toast()] : []}>{(t) => (
        <div role="status" aria-live="polite" class="fixed bottom-24 left-1/2 z-50 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full bg-sheet px-4 py-2 text-[13px] text-ink shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)] animate-in fade-in-0 slide-in-from-bottom-2 lg:top-16 lg:bottom-auto lg:px-3.5 lg:py-1.5 lg:text-[12.5px] lg:slide-in-from-top-1">
          <Show when={t.ok} fallback={<span class="dot red" />}><Check class="size-3.5 shrink-0 text-ink-3" /></Show>
          <span class="min-w-0 truncate">{t.text}</span>
        </div>
      )}</For>
    </div>
  );

}
