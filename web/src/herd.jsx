import { For, Match, Show, Switch, createEffect, createMemo, createSignal, flush, onSettled } from "solid-js";
import { ArrowLeft, ChevronRight, Layers, PanelLeftClose, Pencil, LoomrMark, LoomrWordmark, SquareTerminal } from "./icons.jsx";
import { plain, clip, statusLed, age, handleOf } from "../../mods/spec01-panel/panel.js";
import { ScrollArea, cn } from "./ui.jsx";
import { Bang, Body, ConfirmPick, DecisionOptions, Dot, createPick } from "./bits.jsx";
import { Composer } from "./chat.jsx";
import { renameOrch } from "./data.js";
import { chatMode, orchAgent, roleName } from "./orch.js";
import { agentOf, countNeeds, foldKey, isShell, needKey, needsOf, rowLabel } from "./rail.js";
import { LOCAL } from "./tree.js";
import { Evidence } from "./work.jsx";

const ASK = { awaiting_approval: "Approval", needs_input: "Needs input" };
const LED_LABEL = { blocked: "Blocked", busy: "Running", ok: "Idle", idle: "Idle" };
export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export { agentOf, isShell };
export const termLed = (t, byId) => (byId.get(t.thread)?.status?.startsWith("BLOCKED") || t.status === "blocked" ? "blocked" : t.status === "working" ? "busy" : t.status === "done" ? "ok" : "idle");

export const Brand = (props) => (
  <div class={cn("flex h-9 min-w-0 shrink-0 items-center gap-[9px] px-2", props.class)}>
    <span role="img" aria-label="Loomr" class="flex shrink-0 items-center gap-2 text-[#111111] dark:text-white">
      <LoomrMark class="size-6" />
      <LoomrWordmark class="h-[15px] w-[53px]" />
    </span>
    {props.children}
  </div>
);

export function SyncState(props) {
  return (
    <span id="count" class="inline-flex min-w-0 items-center gap-2 whitespace-nowrap text-[12px] tabular-nums text-ink-3">
      <span class={cn("dot", props.error ? "red" : props.data ? "green" : "pulse")} />
      {props.error ? "Feed error" : props.data ? (props.data.threads?.length ?? 0) + " threads · synced" : "Syncing…"}
    </span>
  );
}

// A quiet switch with its word: ink when on, grey when off.
const Toggle = (props) => (
  <button type="button" aria-pressed={props.on ? "true" : "false"} aria-label={props["aria-label"]} title={props.title} onClick={() => props.onToggle()}
    class={cn("inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-1 py-0.5 text-[12px] text-ink-3 transition-colors hover:text-ink", props.class)}>
    <span class={cn("relative h-3 w-5 shrink-0 rounded-full transition-colors", props.on ? "bg-ink-2" : "bg-[var(--off)]")}>
      <span class={cn("absolute top-0.5 size-2 rounded-full bg-sheet transition-all", props.on ? "left-2.5" : "left-0.5")} />
    </span>
    {props.children}
  </button>
);

// A Lead's name, written in place on the paper: no box, only a hairline drawn under it. Enter or leaving it saves, Esc does not;
// onEnd(text | null, byKey). 16px on a phone, so iOS does not zoom the page in.
const NAME_MAX = 32; // as in cli/guard.js
function NameField(props) {
  let el, done = false;
  const end = (save, byKey) => { if (!done) { done = true; props.onEnd(save ? el.value : null, byKey); } };
  onSettled(() => {
    el.focus({ preventScroll: true }); el.select();
    // On window, ahead of the phone drawer's own Esc; an Enter that only closes an IME's candidates is not ours.
    const key = (e) => {
      if (e.target !== el || e.isComposing || e.keyCode === 229 || (e.key !== "Enter" && e.key !== "Escape")) return;
      e.preventDefault(); e.stopPropagation();
      end(e.key === "Enter", true);
    };
    window.addEventListener("keydown", key, true);
    return () => { done = true; window.removeEventListener("keydown", key, true); };
  });
  return (
    <span class="relative flex min-w-0 flex-1 items-center">
      <input ref={(x) => { el = x; x.value = props.text; }} type="text" data-rename maxlength={NAME_MAX} placeholder={props.hint} aria-label="Lead name" title={props.error || undefined}
        aria-invalid={props.error ? "true" : undefined} autocomplete="off" spellcheck={false} enterkeyhint="done"
        onBlur={() => { if (document.activeElement !== el) end(true, false); }}
        class="h-6 w-full min-w-0 border-0 bg-transparent p-0 text-[13px] font-[560] text-ink outline-none placeholder:font-normal placeholder:text-ink-3 max-lg:text-[16px]" />
      <span aria-hidden="true" class={cn("pointer-events-none absolute inset-x-0 bottom-0 h-px origin-left transition-transform duration-300 ease-out starting:scale-x-0 motion-reduce:transition-none", props.error ? "bg-[var(--red)]" : "bg-ink-4")} />
    </span>
  );
}

export function Sidebar(props) {
  const tree = props.tree;
  const byId = createMemo(() => new Map((props.data?.threads ?? []).map((t) => [t.thread, t])));
  // Read from the whole directory, so no fold and no Lead mode takes anything out of the count.
  const needs = createMemo(() => needsOf(tree.directory(), byId()));
  const buried = () => (tree.orchMode() ? countNeeds(needs(), tree.spaces().keys()) : 0);
  const orchIds = createMemo(() => new Set([...tree.spaces().values()].flatMap((s) => s.orchs.map((o) => o.id))));
  const hidden = () => tree.terms().filter(isShell).length;
  const herdr = () => chatMode(props.orch) === "herdr";
  const chatLed = () => (herdr() ? (props.orch.status === "working" ? "busy" : props.orch.status === "blocked" ? "blocked" : "ok")
    : props.chat.waiting ? "busy" : props.chat.link === "open" ? "ok" : props.chat.link === "error" ? "blocked" : "idle");
  const waiting = (rows) => new Set(rows.map((x) => needKey(x.t, byId())).filter(Boolean)).size;
  const on = (id) => tree.current() === id;
  const here = (id) => (on(id) ? "true" : undefined);

  const Row = (p) => {
    const r = () => rowLabel(p.x.t, { threads: byId(), orchs: orchIds() }), id = () => p.x.t.address;
    const bare = () => r().label === "Session"; // a nameless session shows its engine
    return (
      <button type="button" data-terminal={id()} data-depth={p.x.depth} data-role={r().role} title={r().tip} aria-current={here(id())}
        onClick={() => { tree.pickAgent(p.repo, id()); props.onPicked?.(); }}
        class={cn("srow h-7 text-[12.5px] max-lg:h-10", on(id()) && "on")} style={{ "padding-left": 12 + Math.max(0, Math.min(p.x.depth, 3) - p.base) * 12 + "px" }}>
        <Dot led={termLed(p.x.t, byId())} />
        <span data-row-label class={cn("min-w-0 truncate", !bare() && "flex-1")}>{r().label}</span>
        <span data-row-meta class={bare() ? "m min-w-0 flex-1 truncate" : "sr-only"}>{r().meta}</span>
        <Bang n={waiting([p.x])} />
      </button>
    );
  };
  const Rows = (p) => <For each={p.rows} keyed={(x) => x.t.address}>{(x) => <Row x={x()} repo={p.repo} base={p.base} />}</For>;
  // A fold's badge only shows while it hides the blocked rows themselves.
  const Inside = (p) => <Bang n={p.shut ? waiting(p.rows) : 0} title="Blocked inside" />;

  // The Lead row: its name opens the Chat, its count folds its workers. A double click, or the pencil that only a pointer, the
  // keyboard or (on a touch screen) the row in use brings out, turns the name into a NameField.
  const Orch = (p) => {
    const id = () => p.o.id, active = () => tree.orchRow() === id(), key = () => foldKey.orch(id()), shut = () => tree.isShut(key());
    const led = () => (active() ? chatLed() : termLed(p.o.t, byId()));
    const engine = () => (p.o.local ? props.chat.agent : orchAgent(p.o.t.agent));
    const [edit, setEdit] = createSignal(null); // { text, error } while the name is being written
    let row;
    const rename = (text = p.o.name ?? "", error = "") => { if (!p.o.local) { setEdit({ text, error }); flush(); } };
    const save = async (text, byKey) => {
      setEdit(null); flush();
      if (byKey) row?.querySelector(".srow-main")?.focus({ preventScroll: true, focusVisible: false });
      const name = text?.replace(/\s+/g, " ").trim();
      if (text === null || name === (p.o.name ?? "")) return;
      try { await renameOrch(id(), name); } catch (err) { if (row?.isConnected && !edit()) rename(name, "Not saved · " + err.message); }
    };
    return (
      <div class="flex min-w-0 flex-col gap-px">
        <div ref={(el) => (row = el)} data-orch-row={id()} class={cn("srow srow-split group/orch", on(id()) && "on")}>
          <Show when={!edit()} fallback={
            <div class="srow-main cursor-text">
              <Dot led={led()} />
              <span data-row-label class={cn("tag", p.o.name && "font-medium text-ink-3")}>LEAD</span>
              <NameField text={edit()?.text ?? ""} error={edit()?.error} hint={"Default (" + engine() + ")"} onEnd={save} />
            </div>
          }>
            <button type="button" class="srow-main" aria-current={here(id())} title={p.o.local ? undefined : rowLabel(p.o.t, { orchs: orchIds(), name: p.o.name }).tip}
              onDblClick={() => rename()}
              data-orchestrator={active() ? "" : undefined} data-orch-terminal={active() && !p.o.local ? id() : undefined}
              data-terminal={active() ? undefined : id()} data-depth={active() ? undefined : "0"} data-role={active() ? undefined : "Lead"}
              onClick={() => { tree.pickOrch(p.repo, p.o.local ? null : id()); props.onPicked?.(); }}>
              <Dot led={led()} />
              <span data-row-label class={cn("tag", p.o.name && "font-medium text-ink-3")}>LEAD</span>
              <Show when={p.o.name} fallback={<span data-row-meta class="m min-w-0 flex-1 truncate">{engine()}{p.o.tag ? " " + p.o.tag : ""}</span>}>
                <span data-row-name class="min-w-0 truncate font-[560] text-ink">{p.o.name}</span>
                <span data-row-meta class="m flex-1">{p.o.tag}</span>
              </Show>
              <Bang n={!p.o.local && led() === "blocked" ? 1 : 0} />
            </button>
            <Show when={!p.o.local}>
              <button type="button" data-rename-orch aria-label={"Rename Lead " + (p.o.name ?? engine())} title="Rename" onClick={() => rename()}
                class={cn("flex h-full w-0 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full text-ink-4 opacity-0 outline-none transition-[opacity,color] duration-150 group-hover/orch:w-6 group-hover/orch:opacity-100 hover:text-ink focus-visible:w-6 focus-visible:text-ink focus-visible:opacity-100",
                  active() && "[@media(hover:none)]:w-9 [@media(hover:none)]:opacity-100")}>
                <Pencil class="size-3" />
              </button>
            </Show>
          </Show>
          <Show when={p.o.workers.length}>
            <button type="button" class="srow-fold" data-fold={key()} aria-expanded={shut() ? "false" : "true"} onClick={() => tree.toggleFold(key())}
              aria-label={(shut() ? "Show " : "Hide ") + p.o.workers.length + " workers" + (shut() && waiting(p.o.workers) ? ", " + waiting(p.o.workers) + " blocked inside" : "")}>
              <Inside shut={shut()} rows={p.o.workers} /><span class="tabular-nums">{p.o.workers.length}</span><ChevronRight class={cn("chev", !shut() && "open")} />
            </button>
          </Show>
        </div>
        <Show when={p.o.workers.length && !shut()}><div class="branch"><Rows rows={p.o.workers} repo={p.repo} base={1} /></div></Show>
      </div>
    );
  };

  const Folder = (p) => {
    const leads = () => (p.s.orchs.length || props.chat.repo !== p.r || chatMode(props.orch) !== "local" ? p.s.orchs : [{ id: LOCAL + p.r, local: true, workers: [] }]);
    const key = () => foldKey.sessions(p.r), titled = () => leads().length > 0, shut = () => titled() && tree.isShut(key());
    const away = () => [...new Set(p.s.away.map((x) => x.repo))];
    return (
      <div data-folder={p.r} class="branch mb-1.5">
        <For each={leads()} keyed={(o) => o.id}>{(o) => <Orch o={o()} repo={p.r} />}</For>
        <Show when={p.s.sessions.length}>
          <Show when={titled()}>
            <button type="button" data-sessions data-fold={key()} aria-expanded={shut() ? "false" : "true"} onClick={() => tree.toggleFold(key())} class="srow h-7 text-[12px] text-ink-3 max-lg:h-10">
              <span class="min-w-0 flex-1 truncate">Sessions ({p.s.sessions.length})</span>
              <Inside shut={shut()} rows={p.s.sessions} /><ChevronRight class={cn("chev", !shut() && "open")} />
            </button>
          </Show>
          <Show when={!shut()}><Rows rows={p.s.sessions} repo={p.r} base={0} /></Show>
        </Show>
        <Show when={away().length}><p data-away class="px-3 py-1.5 text-[12px] leading-relaxed text-ink-3">{p.s.away.length} {p.s.away.length === 1 ? "worker" : "workers"} under a Lead in {away().join(", ")}</p></Show>
        <Show when={!leads().length && !p.s.sessions.length && !away().length}><p class="px-3 py-1.5 text-[12px] leading-relaxed text-ink-3">No live agents</p></Show>
      </div>
    );
  };

  const EMPTY = { orchs: [], sessions: [], away: [] };
  const Space = (p) => {
    const s = () => tree.spaces().get(p.r) ?? EMPTY, open = () => tree.isOpen(p.r), scoped = () => props.repo === p.r;
    const rows = createMemo(() => [...s().orchs.flatMap((o) => [{ t: o.t }, ...o.workers]), ...s().sessions]);
    const running = () => rows().filter((x) => x.t.status === "working").length;
    return (
      <>
        <div data-space-row={p.r} class={cn("srow srow-space h-8 text-[13.5px] max-lg:h-11", scoped() && "scoped font-[640] text-ink")}>
          <button type="button" data-space-fold={p.r} class="srow-chev" aria-expanded={open() ? "true" : "false"} aria-label={(open() ? "Fold " : "Unfold ") + p.r} title={open() ? "Fold workspace" : "Unfold workspace"} onClick={() => tree.toggleSpace(p.r)}>
            <ChevronRight class={cn("chev", open() && "open")} />
          </button>
          <button type="button" data-space={p.r} data-scope={scoped() ? "true" : undefined} aria-current={scoped() ? "location" : undefined} class="srow-name" onClick={() => tree.scope(p.r)}>
            <span class="min-w-0 flex-1 truncate">{p.r}</span>
            <Running n={running()} />
            <Bang n={needs().get(p.r)?.size ?? 0} />
          </button>
        </div>
        <Show when={open()}><Folder r={p.r} s={s()} /></Show>
      </>
    );
  };
  const Running = (p) => <Show when={p.n > 0}><span class="m inline-flex items-center gap-1.5 font-normal tabular-nums" title={p.n + " running"}><span class="dot green" />{p.n}</span></Show>;

  return (
    <aside aria-label="Projects and live terminals" class={cn("flex min-h-0 min-w-0 flex-col overflow-hidden", props.class)}>
      <Show when={props.brand !== false}>
        <Brand class="mb-1.5 max-lg:h-10">
          <Toggle on={tree.orchMode()} onToggle={tree.toggleOrchMode} aria-label={"Lead mode" + (buried() ? ", " + buried() + " blocked in hidden workspaces" : "")} title={buried() ? buried() + " blocked in hidden workspaces · Show all" : tree.orchMode() ? "Show all workspaces" : "Only Leads and their workers"} class="ml-auto max-lg:h-10">Lead<Bang n={buried()} title="Blocked in a hidden workspace" /></Toggle>
          <Show when={props.onCollapse}><button type="button" class="icon-btn size-7" onClick={() => props.onCollapse()} aria-label="Collapse sidebar" aria-expanded="true" title="Collapse sidebar"><PanelLeftClose /></button></Show>
        </Brand>
      </Show>
      <ScrollArea class="min-h-0 flex-1">
        <div class="flex min-w-0 flex-col gap-px pb-3">
          <button type="button" data-space="*" data-scope={props.repo ? undefined : "true"} aria-current={here("*")} onClick={() => tree.scope("")}
            class={cn("srow h-8 text-[13.5px] max-lg:h-11", !props.repo && "font-[560] text-ink", on("*") && "on")}>
            <Layers class="size-3.5 shrink-0 text-ink-3" />
            <span class="min-w-0 flex-1 truncate">All Workspaces</span>
            <Running n={tree.terms().filter((t) => !isShell(t) && t.status === "working").length} />
            <Bang n={countNeeds(needs())} />
          </button>
          <div class="side-h mt-3">
            <span class="min-w-0 flex-1 truncate">Workspaces</span>
            <Show when={!tree.orchMode()}><Toggle on={tree.shells()} onToggle={tree.toggleShells} class="max-lg:py-2">Show shell{hidden() ? " " + hidden() : ""}</Toggle></Show>
          </div>
          <For each={tree.repos()}>{(r) => <Space r={r} />}</For>
          <Show when={tree.noOrch()}>
            <div data-no-orch class="flex min-w-0 flex-col items-start px-3 py-1.5">
              <p class="text-[12px] leading-relaxed text-ink-3">No live Lead</p>
              <button type="button" class="ghost -ml-2" onClick={() => tree.toggleOrchMode()}>Show all workspaces</button>
            </div>
          </Show>
        </div>
      </ScrollArea>
      <div class="flex h-10 shrink-0 items-center px-2"><SyncState data={props.scoped} error={props.error} /></div>
    </aside>
  );
}

const STEP_LABEL = { evidence: "Evidence", progress: "Progress" };
const TL_DOT = { blocked: "red", evidence: "ink", decision: "ink", reply: "ink" };

const Top = (props) => (
  <div class="tl-top">
    <b class="min-w-0 truncate">{props.by ?? handleOf(props.e)}</b>
    <span class="text-ink-4">·</span>
    <span class="shrink-0 whitespace-nowrap">{props.action}</span>
    {props.children}
    <span class="ml-auto shrink-0 whitespace-nowrap tabular-nums">{age(props.e.ts, props.act.now)}</span>
  </div>
);

function Step(props) {
  const e = () => props.e;
  const role = () => roleName(e().role);
  const options = () => e().options ?? [];
  const pick = createPick(() => e().id, options, (label) => props.act.send(props.th.thread, label));
  return (
    <li data-kind={e().kind}>
      <span class={cn("tl-dot", e().kind === "blocked" && !props.open ? "" : TL_DOT[e().kind])} />
      <Switch fallback={
        <>
          <Top e={e()} act={props.act} by={e().kind.toUpperCase()} action={role()} />
          <div class="tl-txt line-clamp-2">{clip(plain([e().title, e().successor, e().body].filter(Boolean).join(" · ")), 160)}</div>
        </>
      }>
        <Match when={e().kind === "dispatch"}>
          <Top e={e()} act={props.act} action="Dispatched" />
          <div class="tl-txt">
            <span class="font-mono text-[12px] text-ink">→ {e().assignee?.worker ?? "?"}{e().assignee?.terminal ? " @" + e().assignee.terminal : ""}</span>
            <Show when={e().body}><span class="text-ink-3" title={plain(e().body)}> · accept {clip(plain(e().body), 120)}</span></Show>
          </div>
        </Match>
        <Match when={e().kind === "reply" && e().role === "human"}>
          <Top e={e()} act={props.act} by="You" action="Reply" />
          <div class="mt-1.5 w-fit max-w-[88%] min-w-0 rounded-[18px_18px_18px_6px] bg-bubble px-3.5 py-2 text-[13.5px] leading-relaxed break-words text-ink"><Body e={e()} shown={e().body ?? ""} act={props.act} mdClass="md-sm" /></div>
        </Match>
        <Match when={e().kind === "blocked"}>
          <Top e={e()} act={props.act} action={props.open ? "Waiting on you · " + (ASK[e().blocked_kind] ?? "Needs input") : "Answered"} />
          <div class="tl-txt"><Body e={e()} shown={e().body ?? ""} act={props.act} mdClass="md-sm text-ink-2" /></div>
          <Show when={props.open && options().length}>
            <DecisionOptions choices={options()} disabled={props.act.busy} pick={pick} class="mt-1" />
            <div class="own-row"><ConfirmPick pick={pick} disabled={props.act.busy} /></div>
          </Show>
        </Match>
        <Match when={e().kind === "decision" || e().kind === "reply"}>
          <Top e={e()} act={props.act} action={e().kind === "reply" ? "Reply" : e().role === "orchestrator" ? "Lead decision" : "Decision"} />
          <div class="tl-txt"><Body e={e()} shown={e().body ?? ""} act={props.act} mdClass="md-sm text-ink-2" /></div>
        </Match>
        <Match when={STEP_LABEL[e().kind]}>
          <Top e={e()} act={props.act} action={STEP_LABEL[e().kind]} />
          <Show when={e().kind !== "evidence" || e().body}><div class="tl-txt"><Body e={e()} shown={e().body ?? ""} act={props.act} mdClass="md-sm text-ink-2" /></div></Show>
          <Show when={e().kind === "evidence" && e().evidence}><div class="mt-2"><Evidence ev={e().evidence} act={props.act} /></div></Show>
        </Match>
      </Switch>
    </li>
  );
}

export function WorkerView(props) {
  let view;
  const threads = () => props.data?.threads ?? [];
  const term = createMemo(() => (props.data?.terminals ?? []).find((t) => t.address === props.id) ?? { address: props.id });
  const th = createMemo(() => threads().find((t) => t.thread === term().thread) ?? threads().find((t) => t.terminal === props.id));
  const events = createMemo(() => (th() ? props.data.events[th().thread] ?? [] : []));
  const intent = createMemo(() => events().find((e) => e.kind === "intent"));
  const open = createMemo(() => (th()?.status.startsWith("BLOCKED") ? events().findLast((e) => e.kind === "blocked") : null));
  const led = () => termLed({ ...term(), thread: th()?.thread }, new Map(threads().map((t) => [t.thread, t])));
  let seen = { id: null, n: 0 };
  // Another worker opens at its goal; a new event on this one glides down to it.
  createEffect(() => [props.id, events().length], ([id, n]) => {
    if (view && seen.id !== id) view.scrollTop = 0;
    else if (view && n > seen.n) view.scrollTo({ top: view.scrollHeight, behavior: "smooth" });
    seen = { id, n };
  });
  const procRows = () => [["address", term().address], ["agent", agentOf(term().agent)], ["status", term().status], ["cwd", term().cwd], ["turn", term().turn], ["where", term().where]].filter(([, v]) => v != null && v !== "");
  const name = () => term().name || props.id;

  return (
    <section aria-label="Worker view" data-worker={props.id} class="flex min-h-0 min-w-0 flex-1 flex-col">
      <div class="flex h-13 shrink-0 items-center gap-2 px-3 lg:px-4">
        {props.lead}
        <button type="button" onClick={() => props.onBack()} aria-label="Back to Chat" class="ghost -ml-1 h-8 text-[12.5px] max-lg:h-10"><ArrowLeft />Chat</button>
        <span aria-hidden="true" class="shrink-0 text-ink-4 max-sm:hidden">/</span>
        <div class="flex min-w-0 flex-1 items-center gap-2" title={term().cwd ? name() + " · " + term().cwd : name()}>
          <span class="shrink-0 font-mono text-[12px] text-ink-2">@{props.id}</span>
          <span class="min-w-0 truncate text-[13px] text-ink-3">{name()}</span>
          <Show when={term().agent}><span class="hidden shrink-0 text-[12px] text-ink-3 sm:inline">· {agentOf(term().agent)}</span></Show>
        </div>
        <span class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-[560] text-ink-2"><Dot led={led()} />{LED_LABEL[led()]}</span>
        <button type="button" onClick={() => props.act.term(props.id)} class="ghost h-8 max-lg:h-10"><SquareTerminal />Terminal</button>
      </div>

      <ScrollArea ref={(el) => (view = el)} class="fade-y min-h-0 flex-1">
        <div class="mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-6 px-5 pt-4 pb-6 lg:px-8">
          <Show when={th()} fallback={
            <div data-process class="flex min-w-0 flex-col gap-4">
              <div class="flex min-w-0 flex-col gap-1.5">
                <div class="kick"><Dot led={termLed(term(), new Map())} /><b>{term().state ?? "live"}</b><span class="sep">·</span><span>Process</span></div>
                <h2 class="min-w-0 truncate text-[18px] leading-snug font-[640] tracking-[-0.01em] text-ink">{term().name || term().address}</h2>
              </div>
              <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 rounded-xl bg-fill px-4 py-3.5 text-[13px]">
                <For each={procRows()}>{([k, v]) => <><dt class="font-mono text-[12px] leading-5 text-ink-3">{k}</dt><dd class="min-w-0 truncate font-mono text-[12px] leading-5 text-ink" title={String(v)}>{String(v)}</dd></>}</For>
              </dl>
              <p class="text-[12.5px] leading-relaxed text-ink-3">Runs on its own in Herdr Core, not bound to a Loomr thread. The box below types straight into its terminal; open Terminal for the raw screen.</p>
              <button type="button" class="btn-soft w-fit" onClick={() => props.act.term(term().address)}><SquareTerminal />Terminal</button>
            </div>
          }>
            <div data-goal class="flex min-w-0 flex-col gap-2">
              <div class="kick mb-0"><span class={cn("dot", statusLed(th().status) === "blocked" ? "red" : statusLed(th().status) === "working" ? "green" : "")} /><b>Goal</b><span class="sep">·</span><span class="font-mono">{th().status}</span></div>
              <h2 class="text-[18px] leading-snug font-[640] tracking-[-0.01em] text-ink break-words [overflow-wrap:anywhere]">{th().title ?? th().thread}</h2>
              <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
                <span class="font-mono text-ink-2">{th().thread}</span><span class="text-ink-4">·</span><span>#{th().repo}</span>
                <Show when={term().agent}><span class="text-ink-4">·</span><span>{agentOf(term().agent)}</span></Show>
                <span class="text-ink-4">·</span><span>updated {age(th().updated, props.act.now)}</span>
              </div>
              <Show when={intent()?.body}><div class="mt-1.5 min-w-0 text-ink-2"><Body e={intent()} shown={intent().body} act={props.act} mdClass="md-sm" /></div></Show>
            </div>
            <section class="flex min-w-0 flex-col gap-3">
              <div class="text-[12px] font-[560] text-ink-3">Timeline</div>
              <ol aria-label="Timeline" class="tl">
                <For each={events().filter((e) => e !== intent())} keyed={(e) => e.id}>{(e) => <Step e={e()} th={th()} open={e() === open()} act={props.act} />}</For>
              </ol>
            </section>
          </Show>
        </div>
      </ScrollArea>

      <div class="shrink-0 px-3 pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:px-8 lg:pb-[18px]">
        <div class="mx-auto w-full max-w-[720px]">
          <Composer label={"Message " + name()} placeholder={th() ? "Reply to " + th().thread + " · sent to the terminal and logged" : "Send to terminal " + props.id}
            onSend={(text) => (th() ? props.act.send(th().thread, text) : props.act.sendTerm(props.id, text))} />
        </div>
      </div>
    </section>
  );
}
