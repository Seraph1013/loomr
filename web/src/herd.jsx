import { isFullPath } from "../../core/path.js";
import { tr } from "../../core/i18n.js";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, flush, onSettled } from "solid-js";
import { ArrowLeft, ChevronRight, Layers, PanelLeftClose, Pencil, Plus, LoomrMark, LoomrWordmark, Settings, SquareTerminal, X } from "./icons.jsx";
import { plain, clip, isPending, taskStatus, terminalState, leadState, LED_COLOR, age, handleOf, withLive, askEventOf, blockedTag, eventBodyText } from "../../core/view.js";
import { isValidWorkspaceSlug } from "../../core/workspace.js";
import { Dialog, Input, ScrollArea, Skeleton, TabsList, TabsTrigger, cn } from "./ui.jsx";
import { Bang, Body, ConfirmPick, DecisionOptions, Dot, createPick } from "./bits.jsx";
import { Composer } from "./chat.jsx";
import { closeWorkspace, openWorkspace, relistOrchs, renameOrch, stampOf } from "./data.js";
import { chatMode, orchAgent, roleName } from "./orch.js";
import { agentOf, closedWorkspaces, countNeeds, foldKey, isShell, needKey, needsOf, rowLabel } from "./rail.js";
import { LOCAL } from "./tree.js";
import { Evidence, VerifiedMark } from "./work.jsx";
import { UpdateNotice } from "./update.jsx";

export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export { agentOf, isShell };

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
      {props.error ? tr("Feed error") : props.data ? tr("{0} threads \u00b7 synced", props.data.total) : tr("Syncing…")}
    </span>
  );
}

const Toggle = (props) => (
  <button type="button" aria-pressed={props.on ? "true" : "false"} aria-label={props["aria-label"]} title={props.title} onClick={() => props.onToggle()}
    class={cn("inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-1 py-0.5 text-[12px] text-ink-3 transition-colors hover:text-ink", props.class)}>
    <span class={cn("relative h-3 w-5 shrink-0 rounded-full transition-colors", props.on ? "bg-ink-2" : "bg-[var(--off)]")}>
      <span class={cn("absolute top-0.5 size-2 rounded-full bg-sheet transition-all", props.on ? "left-2.5" : "left-0.5")} />
    </span>
    {props.children}
  </button>
);

const NAME_MAX = 32;
function NameField(props) {
  let el, done = false;
  const end = (save, byKey) => { if (!done) { done = true; props.onEnd(save ? el.value : null, byKey); } };
  onSettled(() => {
    el.focus({ preventScroll: true }); el.select();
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
      <input ref={(x) => { el = x; x.value = props.text; }} type="text" data-rename maxlength={NAME_MAX} placeholder={props.hint} aria-label={tr("Lead name")} title={props.error || undefined}
        aria-invalid={props.error ? "true" : undefined} autocomplete="off" spellcheck={false} enterkeyhint="done"
        onBlur={() => { if (document.activeElement !== el) end(true, false); }}
        class="h-6 w-full min-w-0 border-0 bg-transparent p-0 text-[13px] font-[560] text-ink outline-none placeholder:font-normal placeholder:text-ink-3 max-lg:text-[16px]" />
      <span aria-hidden="true" class={cn("pointer-events-none absolute inset-x-0 bottom-0 h-px origin-left transition-transform duration-300 ease-out starting:scale-x-0 motion-reduce:transition-none", props.error ? "bg-[var(--red)]" : "bg-ink-4")} />
    </span>
  );
}

const OPEN_POLL_MS = 2_000, OPEN_WAIT_MS = 90_000;
const workers = (n) => n + (n === 1 ? " worker" : " workers");
const PEEK = "flex h-full w-0 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full text-ink-4 opacity-0 outline-none transition-[opacity,color] duration-150 hover:text-ink focus-visible:w-7 focus-visible:text-ink focus-visible:opacity-100 [@media(hover:none)]:w-9 [@media(hover:none)]:opacity-100";
const OPEN_HINT = {
  recent: tr("Workspaces on this computer with no live Lead. Open starts a fresh Lead; Resume continues the last session."),
  folder: tr("Starts a Lead in a folder on this computer. A git checkout keeps its repo name."),
  new: tr("Makes a new folder under the workspace root with git and a Loomr contract, then starts its Lead."),
};

function OpenWorkspace(props) {
  const [tab, setTab] = createSignal("recent"), [text, setText] = createSignal(""), [resume, setResume] = createSignal(false);
  const [error, setError] = createSignal(""), [busy, setBusy] = createSignal(null);
  createEffect(() => props.open, (open) => { if (open) { setTab(props.recent.length ? "recent" : "folder"); setText(""); setError(""); setResume(false); } });
  const value = () => text().trim(), fresh = () => tab() === "new";
  const bad = () => (!value() ? "" : fresh() ? (isValidWorkspaceSlug(value()) ? "" : tr("Use 1 to 32 lowercase letters, digits or dashes, starting with a letter or digit")) : isFullPath(value()) ? "" : tr("Give the absolute path, starting with /"));
  const pick = (t) => { setTab(t); setText(""); setError(""); };
  const go = async (key, body) => {
    if (busy()) return;
    setBusy(key); setError("");
    try { props.onDone(await openWorkspace(body)); }
    catch (err) { setError(err.message); }
    finally { setBusy(null); }
  };
  const submit = (e) => {
    e.preventDefault();
    if (!value() || bad()) return;
    go("form", fresh() ? { create: true, slug: value() } : { dir: value(), ...(resume() ? { resume: true } : {}) });
  };
  const windows = () => (props.recent.length ? props.recent.some((w) => /^[a-z]:[\\/]/i.test(w.dir ?? "")) : /Win/.test(navigator.platform || navigator.userAgent));
  return (
    <Dialog open={props.open} onClose={() => props.onClose()} title={tr("Open workspace")} description={OPEN_HINT[tab()]}>
      <div data-open-workspace={tab()} class="flex min-w-0 flex-col gap-3">
        <TabsList label={tr("Open from")} class="w-fit">
          <TabsTrigger value="recent" active={tab() === "recent"} onSelect={pick}>{tr("Recent")}</TabsTrigger>
          <TabsTrigger value="folder" active={tab() === "folder"} onSelect={pick}>{tr("Folder")}</TabsTrigger>
          <TabsTrigger value="new" active={fresh()} onSelect={pick}>{tr("New")}</TabsTrigger>
        </TabsList>
        <Show when={tab() !== "recent"} fallback={
          <Show when={props.recent.length} fallback={<p data-recent-empty class="text-[12.5px] leading-relaxed text-ink-3">{tr("Every workspace on this computer is open. Pick Folder or New to add one.")}</p>}>
            <ul data-recent class="-mx-2 flex max-h-72 min-w-0 flex-col gap-px overflow-y-auto">
              <For each={props.recent} keyed={(w) => w.repo}>{(w) => (
                <li data-recent-row={w().repo} class="flex min-w-0 items-center gap-1 rounded-lg py-1 pr-1 pl-2 transition-colors hover:bg-hover">
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-[13px] font-[560] text-ink">{props.label(w().repo)}</span>
                    <span class="truncate font-mono text-[11.5px] text-ink-3" title={w().dir}>{w().dir}</span>
                  </span>
                  <button type="button" data-recent-resume={w().repo} class="ghost h-7 max-lg:h-10" title={tr("Continue the last Lead session")} disabled={Boolean(busy())}
                    onClick={() => go(w().repo, { repo: w().repo, resume: true })}>{tr("Resume")}</button>
                  <button type="button" data-recent-open={w().repo} class="btn-soft h-7 max-lg:h-10" title={tr("Start a fresh Lead")} disabled={Boolean(busy())}
                    onClick={() => go(w().repo, { repo: w().repo })}>{busy() === w().repo ? tr("Starting…") : tr("Open")}</button>
                </li>
              )}</For>
            </ul>
          </Show>
        }>
          <form data-workspace-form={tab()} onSubmit={submit} class="flex min-w-0 flex-col gap-3">
            <Input data-workspace-input aria-label={fresh() ? tr("Workspace name") : tr("Folder path")} placeholder={fresh() ? "my-app" : windows() ? "C:\\code\\my-app" : "/Users/you/code/app"} value={text()}
              onInput={(e) => { setText(e.currentTarget.value); setError(""); }} autofocus spellcheck={false} autocomplete="off" class="font-mono" />
            <Show when={!fresh()}>
              <label class="flex w-fit cursor-pointer items-center gap-2 text-[13px] text-ink-2">
                <input type="checkbox" data-workspace-resume checked={resume()} onChange={(e) => setResume(e.currentTarget.checked)} class="size-3.5 cursor-pointer accent-current" />
                {tr("Resume the last Lead session")}
              </label>
            </Show>
            <Show when={bad()}><p data-workspace-error role="alert" class="text-[12.5px] leading-relaxed break-words text-ink-2">{bad()}</p></Show>
            <div class="flex justify-end gap-2">
              <button type="button" class="ghost h-8.5" onClick={() => props.onClose()}>{tr("Cancel")}</button>
              <button type="submit" data-workspace-submit class="btn-soft disabled:pointer-events-none disabled:opacity-50" disabled={!value() || Boolean(bad()) || Boolean(busy())}>{busy() === "form" ? tr("Starting…") : fresh() ? tr("Create") : tr("Open")}</button>
            </div>
          </form>
        </Show>
        <Show when={error()}><p data-workspace-error role="alert" class="text-[12.5px] leading-relaxed break-words text-ink-2">{error()}</p></Show>
      </div>
    </Dialog>
  );
}

const KEEPS = tr("Code on disk, threads and the Outline stay as they are.");
function CloseAsk(props) {
  const n = () => props.w?.workers ?? 0, repo = () => props.w?.repo ?? "";
  return (
    <Dialog open={Boolean(props.w)} onClose={() => props.onClose()} title={tr("Close ") + repo() + "?"}
      description={n() ? workers(n()) + " still running here. The Lead stops either way. " + KEEPS : "Stops its Lead terminal. " + KEEPS}>
      <Show when={n()} fallback={
        <div data-close-ask={repo()} class="flex justify-end gap-2">
          <button type="button" data-close-cancel class="ghost h-8.5" onClick={() => props.onClose()}>{tr("Cancel")}</button>
          <button type="button" data-close-confirm class="btn-soft" onClick={() => props.onPick(false)}>{tr("Close")}</button>
        </div>
      }>
        <div data-close-ask={repo()} class="flex min-w-0 flex-col gap-2">
          <button type="button" data-close-lead class="btn-soft justify-center" onClick={() => props.onPick(false)}>{tr("Close Lead only (keep")}{" "}{workers(n())})</button>
          <button type="button" data-close-all class="btn-soft justify-center" onClick={() => props.onPick(true)}>{tr("Close & stop")}{" "}{workers(n())}</button>
          <button type="button" data-close-cancel class="ghost h-8.5 justify-center" onClick={() => props.onClose()}>{tr("Cancel")}</button>
        </div>
      </Show>
    </Dialog>
  );
}

export function Sidebar(props) {
  const tree = props.tree;
  const known = createMemo(() => new Map((props.workspaces ?? []).map((w) => [w.repo, w])));
  const recent = createMemo(() => closedWorkspaces(props.workspaces ?? []));
  const [adding, setAdding] = createSignal(false), [asking, setAsking] = createSignal(null), [busy, setBusy] = createSignal(null), [opening, setOpening] = createSignal(null);
  const say = (ok, text) => props.onNotice?.(ok, text);
  const started = (j) => {
    setAdding(false);
    setOpening({ repo: j.repo, terminal: j.terminal, until: Date.now() + OPEN_WAIT_MS });
    say(true, (j.created ? tr("Created ") : j.resumed ? tr("Resuming ") : tr("Opening ")) + j.repo + " \u2192 " + j.terminal);
  };
  const close = async (repo, stopWorkers) => {
    setAsking(null);
    if (busy()) return;
    setBusy(repo);
    try {
      const j = await closeWorkspace({ repo, stopWorkers });
      if (props.repo === repo) tree.scope("");
      const crew = j.stoppedWorkers.length ? " \u00b7 stopped " + workers(j.stoppedWorkers.length) : j.keptWorkers.length ? " \u00b7 " + workers(j.keptWorkers.length) + tr(" still running") : "";
      say(true, tr("Closed ") + repo + crew + (j.autoPaused ? tr(" · auto paused") : ""));
    } catch (err) { say(false, tr("Not closed ") + repo + " \u00b7 " + err.message); }
    finally { setBusy(null); }
  };
  createEffect(opening, (w) => {
    if (!w) return;
    const id = setInterval(() => { if (Date.now() > w.until) setOpening(null); else relistOrchs(); }, OPEN_POLL_MS);
    return () => clearInterval(id);
  });
  createEffect(() => {
    const w = opening(), mine = w ? (tree.spaces().get(w.repo)?.orchs ?? []).filter((o) => !o.local) : [];
    const o = mine.find((x) => x.id === w?.terminal) ?? mine[0];
    return o ? w.repo + "\n" + o.id : "";
  }, (hit) => {
    if (!hit) return;
    const [repo, id] = hit.split("\n");
    setOpening(null);
    tree.pickOrch(repo, id);
    props.onPicked?.();
  });
  const byId = createMemo(() => new Map((props.data?.threads ?? []).map((t) => [t.thread, t])));
  const needs = createMemo(() => needsOf(tree.directory(), byId()));
  const buried = () => (tree.orchMode() ? countNeeds(needs(), tree.spaces().keys()) : 0);
  const orchIds = createMemo(() => new Set([...tree.spaces().values()].flatMap((s) => s.orchs.map((o) => o.id))));
  const hidden = () => tree.terms().filter(isShell).length;
  const termLed = (t) => terminalState(t, byId().get(t.thread)).tone;
  const chatLed = () => leadState({ mode: chatMode(props.orch), status: props.orch.status, waiting: props.chat.waiting, link: props.chat.link }).tone;
  const waiting = (rows) => new Set(rows.map((x) => needKey(x.t, byId())).filter(Boolean)).size;
  const on = (id) => tree.current() === id;
  const here = (id) => (on(id) ? "true" : undefined);

  const Row = (p) => {
    const r = () => rowLabel(p.x.t, { threads: byId(), orchs: orchIds() }), id = () => p.x.t.address;
    const bare = () => r().label === tr("Session");
    const left = () => (p.base ? "12px" : "var(--row-x)"), deep = () => Math.max(0, Math.min(p.x.depth, 3) - p.base) * 12 + "px";
    return (
      <button type="button" data-terminal={id()} data-depth={p.x.depth} data-role={r().role} title={r().tip} aria-current={here(id())}
        onClick={() => { tree.pickAgent(p.repo, id()); props.onPicked?.(); }}
        class={cn("srow h-7 text-[12.5px] max-lg:h-10", on(id()) && "on")} style={{ "padding-left": `calc(${left()} + ${deep()})` }}>
        <Dot led={termLed(p.x.t)} />
        <span data-row-label class={cn("min-w-0 truncate", !bare() && "flex-1")}>{r().label}</span>
        <span data-row-meta class={bare() ? "m min-w-0 flex-1 truncate" : "sr-only"}>{r().meta}</span>
        <Bang n={waiting([p.x])} />
      </button>
    );
  };
  const Rows = (p) => <For each={p.rows} keyed={(x) => x.t.address}>{(x) => <Row x={x()} repo={p.repo} base={p.base} />}</For>;
  const Inside = (p) => <Bang n={p.shut ? waiting(p.rows) : 0} title={tr("Blocked inside")} />;

  const Orch = (p) => {
    const id = () => p.o.id, active = () => tree.orchRow() === id(), key = () => foldKey.orch(id()), shut = () => tree.isShut(key());
    const led = () => (active() ? chatLed() : termLed(p.o.t));
    const engine = () => (p.o.local ? props.chat.agent : orchAgent(p.o.t.agent));
    const [edit, setEdit] = createSignal(null);
    const open = () => { tree.pickOrch(p.repo, p.o.local ? null : id()); props.onPicked?.(); };
    const main = () => cn("srow-main", !p.o.workers.length && "bare");
    let row;
    const rename = (text = p.o.name ?? "", error = "") => { if (!p.o.local) { setEdit({ text, error }); flush(); } };
    const save = async (text, byKey) => {
      setEdit(null); flush();
      if (byKey) row?.querySelector(".srow-main")?.focus({ preventScroll: true, focusVisible: false });
      const name = text?.replace(/\s+/g, " ").trim();
      if (text === null || name === (p.o.name ?? "")) return;
      try { await renameOrch(id(), name); } catch (err) { if (row?.isConnected && !edit()) rename(name, tr("Not saved · ") + err.message); }
    };
    return (
      <div class="flex min-w-0 flex-col gap-px">
        <div ref={(el) => (row = el)} data-orch-row={id()} class={cn("srow srow-split group/orch", on(id()) && "on")}>
          <Show when={p.o.workers.length}>
            <button type="button" class="srow-chev" data-fold={key()} aria-expanded={shut() ? "false" : "true"} title={shut() ? tr("Show workers") : tr("Hide workers")} onClick={() => tree.toggleFold(key())}
              aria-label={(shut() ? tr("Show ") : tr("Hide ")) + p.o.workers.length + " workers" + (shut() && waiting(p.o.workers) ? tr(", ") + waiting(p.o.workers) + tr(" blocked inside") : "")}>
              <ChevronRight class={cn("chev", !shut() && "open")} />
            </button>
          </Show>
          <Show when={!edit()} fallback={
            <div class={cn(main(), "cursor-text")}>
              <Dot led={led()} />
              <span data-row-label class={cn("tag", p.o.name && "font-medium text-ink-3")}>LEAD</span>
              <NameField text={edit()?.text ?? ""} error={edit()?.error} hint={tr("Default (") + engine() + ")"} onEnd={save} />
            </div>
          }>
            <button type="button" class={main()} aria-current={here(id())} title={p.o.local ? undefined : rowLabel(p.o.t, { orchs: orchIds(), name: p.o.name }).tip}
              onDblClick={() => rename()}
              data-orchestrator={active() ? "" : undefined} data-orch-terminal={active() && !p.o.local ? id() : undefined}
              data-terminal={active() ? undefined : id()} data-depth={active() ? undefined : "0"} data-role={active() ? undefined : "Lead"}
              onClick={open}>
              <Dot led={led()} />
              <span data-row-label class={cn("tag", p.o.name && "font-medium text-ink-3")}>LEAD</span>
              <Show when={p.o.name} fallback={<span data-row-meta class="m min-w-0 flex-1 truncate">{engine()}{p.o.tag ? " " + p.o.tag : ""}</span>}>
                <span data-row-name class="min-w-0 truncate font-[560] text-ink">{p.o.name}</span>
                <span data-row-meta class="m flex-1">{p.o.tag}</span>
              </Show>
              <Bang n={!p.o.local && led() === "blocked" ? 1 : 0} />
            </button>
            <Show when={!p.o.local}>
              <button type="button" data-rename-orch aria-label={tr("Rename Lead ") + (p.o.name ?? engine())} title={tr("Rename")} onClick={() => rename()}
                class={cn("flex h-full w-0 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full text-ink-4 opacity-0 outline-none transition-[opacity,color] duration-150 group-hover/orch:w-6 group-hover/orch:opacity-100 hover:text-ink focus-visible:w-6 focus-visible:text-ink focus-visible:opacity-100",
                  active() && "[@media(hover:none)]:w-9 [@media(hover:none)]:opacity-100")}>
                <Pencil class="size-3" />
              </button>
            </Show>
          </Show>
          <Show when={p.o.workers.length}>
            <span class="srow-count" data-count={key()} onClick={open}><Inside shut={shut()} rows={p.o.workers} /><span>{p.o.workers.length}</span></span>
          </Show>
        </div>
        <Show when={p.o.workers.length && !shut()}><div class="branch"><Rows rows={p.o.workers} repo={p.repo} base={1} /></div></Show>
      </div>
    );
  };

  const Folder = (p) => {
    const leads = () => (p.s.orchs.length || props.chat.repo !== p.r || chatMode(props.orch) !== "local" ? p.s.orchs : [{ id: LOCAL + p.r, local: true, workers: [] }]);
    const away = () => [...new Set(p.s.away.map((x) => x.repo))];
    return (
      <div data-folder={p.r} class="branch mb-1.5">
        <For each={leads()} keyed={(o) => o.id}>{(o) => <Orch o={o()} repo={p.r} />}</For>
        <Rows rows={p.s.sessions} repo={p.r} base={0} />
        <Show when={away().length}><p data-away class="pr-3 pl-[var(--row-x)] py-1.5 text-[12px] leading-relaxed text-ink-3">{p.s.away.length} {p.s.away.length === 1 ? "worker" : "workers"}{" "}{tr("under a Lead in")}{" "}{away().join(tr(", "))}</p></Show>
        <Show when={!leads().length && !p.s.sessions.length && !away().length}><p class="pr-3 pl-[var(--row-x)] py-1.5 text-[12px] leading-relaxed text-ink-3">{tr("No live agents")}</p></Show>
      </div>
    );
  };

  const EMPTY = { orchs: [], sessions: [], away: [] };
  const Space = (p) => {
    const s = () => tree.spaces().get(p.r) ?? EMPTY, open = () => tree.isOpen(p.r), scoped = () => props.repo === p.r;
    const rows = createMemo(() => [...s().orchs.flatMap((o) => [{ t: o.t }, ...o.workers]), ...s().sessions]);
    const running = () => rows().filter((x) => termLed(x.t) === "working").length;
    return (
      <>
        <div data-space-row={p.r} class={cn("srow srow-space group/space h-8 text-[13.5px] max-lg:h-11", scoped() && "scoped font-[640] text-ink")}>
          <button type="button" data-space-fold={p.r} class="srow-chev" aria-expanded={open() ? "true" : "false"} aria-label={(open() ? tr("Fold ") : tr("Unfold ")) + p.r} title={open() ? tr("Fold workspace") : tr("Unfold workspace")} onClick={() => tree.toggleSpace(p.r)}>
            <ChevronRight class={cn("chev", open() && "open")} />
          </button>
          <button type="button" data-space={p.r} data-scope={scoped() ? "true" : undefined} aria-current={scoped() ? "location" : undefined} class="srow-name" onClick={() => tree.scope(p.r)}>
            <span class="min-w-0 flex-1 truncate" title={tree.label(p.r) !== p.r ? tree.label(p.r) + " · " + p.r : undefined}>
              {tree.label(p.r)}<Show when={tree.label(p.r) !== p.r}><span data-space-repo class="ml-1.5 font-mono text-[11.5px] font-normal text-ink-3">{p.r}</span></Show>
            </span>
            <Running n={running()} />
            <Bang n={needs().get(p.r)?.size ?? 0} />
          </button>
          <Show when={known().get(p.r)?.active}>
            <button type="button" data-close-space={p.r} aria-label={tr("Close ") + p.r} aria-haspopup="dialog" title={tr("Close workspace")} disabled={busy() === p.r}
              onClick={() => setAsking(known().get(p.r))} class={cn(PEEK, "group-hover/space:w-7 group-hover/space:opacity-100 disabled:opacity-40")}>
              <X class="size-3.5" />
            </button>
          </Show>
        </div>
        <Show when={open()}><Folder r={p.r} s={s()} /></Show>
      </>
    );
  };
  const Running = (p) => <Show when={p.n > 0}><span class="m inline-flex items-center gap-1.5 font-normal tabular-nums" title={p.n + " running"}><span class={cn("dot", LED_COLOR.working)} />{p.n}</span></Show>;

  return (
    <aside aria-label={tr("Projects and live terminals")} class={cn("flex min-h-0 min-w-0 flex-col overflow-hidden", props.class)}>
      <Show when={props.brand !== false}>
        <Brand class="mb-1.5 max-lg:h-10">
          <Toggle on={tree.orchMode()} onToggle={tree.toggleOrchMode} aria-label={tr("Lead mode") + (buried() ? tr(", ") + buried() + tr(" blocked in hidden workspaces") : "")} title={buried() ? buried() + tr(" blocked in hidden workspaces · Show all") : tree.orchMode() ? tr("Show all workspaces") : tr("Only Leads and their workers")} class="ml-auto max-lg:h-10">{tr("Lead")}<Bang n={buried()} title={tr("Blocked in a hidden workspace")} /></Toggle>
          <Show when={props.onCollapse}><button type="button" class="icon-btn size-7" onClick={() => props.onCollapse()} aria-label={tr("Collapse sidebar")} aria-expanded="true" title={tr("Collapse sidebar")}><PanelLeftClose /></button></Show>
        </Brand>
      </Show>
      <ScrollArea class="min-h-0 flex-1">
        <div class="flex min-w-0 flex-col gap-px pb-3">
          <button type="button" data-space="*" data-scope={props.repo ? undefined : "true"} aria-current={here("*")} onClick={() => tree.scope("")}
            class={cn("srow h-8 text-[13.5px] max-lg:h-11", !props.repo && "font-[560] text-ink", on("*") && "on")}>
            <Layers class="size-3.5 shrink-0 text-ink-3" />
            <span class="min-w-0 flex-1 truncate">{tr("All Workspaces")}</span>
            <Running n={tree.terms().filter((t) => !isShell(t) && termLed(t) === "working").length} />
            <Bang n={countNeeds(needs())} />
          </button>
          <div class="side-h mt-3">
            <span class="min-w-0 flex-1 truncate">{tr("Workspaces")}</span>
            <Show when={!tree.orchMode()}><Toggle on={tree.shells()} onToggle={tree.toggleShells} class="max-lg:py-2">{tr("Show shell")}{hidden() ? " " + hidden() : ""}</Toggle></Show>
            <button type="button" data-workspace-add class="icon-btn size-6 max-lg:size-10" aria-label={tr("Open workspace")} aria-haspopup="dialog" title={tr("Open workspace")} onClick={() => setAdding(true)}><Plus class="size-3.5" /></button>
          </div>
          <For each={tree.repos()}>{(r) => <Space r={r} />}</For>
          <Show when={tree.noOrch()}>
            <div data-no-orch class="flex min-w-0 flex-col items-start px-3 py-1.5">
              <p class="text-[12px] leading-relaxed text-ink-3">{tr("No live Lead")}</p>
              <button type="button" class="ghost -ml-2" onClick={() => tree.toggleOrchMode()}>{tr("Show all workspaces")}</button>
            </div>
          </Show>
        </div>
      </ScrollArea>
      <OpenWorkspace open={adding()} recent={recent()} label={tree.label} onClose={() => setAdding(false)} onDone={started} />
      <CloseAsk w={asking()} onClose={() => setAsking(null)} onPick={(all) => close(asking().repo, all)} />
      <UpdateNotice update={props.data?.update} />
      <div class="flex h-10 shrink-0 items-center gap-2 px-2 max-lg:h-12">
        <SyncState data={props.scoped} error={props.error} />
        <Show when={props.onSettings}>
          <button type="button" data-settings-open class="icon-btn ml-auto max-lg:size-10" onClick={() => props.onSettings()} aria-label={tr("Settings")} title={tr("Settings")}><Settings /></button>
        </Show>
      </div>
    </aside>
  );
}

const STEP_LABEL = { evidence: tr("Evidence"), progress: tr("Progress") }, OBSERVED = { observe_ok: tr("Observed ok"), observe_drift: tr("Observed drift") };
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
          <Top e={e()} act={props.act} action={props.open ? tr("Waiting on you · ") + tr(blockedTag(e().blocked_kind)) : tr("Answered")} />
          <div class="tl-txt"><Body e={e()} shown={e().body ?? ""} act={props.act} mdClass="md-sm text-ink-2" /></div>
          <Show when={props.open && options().length}>
            <DecisionOptions choices={options()} disabled={props.act.busy} pick={pick} class="mt-1" />
            <div class="own-row"><ConfirmPick pick={pick} disabled={props.act.busy} /></div>
          </Show>
        </Match>
        <Match when={e().kind === "decision" || e().kind === "reply"}>
          <Top e={e()} act={props.act} action={e().kind === "reply" ? tr("Reply") : e().role === "orchestrator" ? tr("Lead decision") : tr("Decision")} />
          <div class="tl-txt"><Body e={e()} shown={e().body ?? ""} act={props.act} mdClass="md-sm text-ink-2" /></div>
        </Match>
        <Match when={OBSERVED[e().kind]}>
          <Top e={e()} act={props.act} action={props.open ? tr("Waiting on you · ") + tr(blockedTag(props.th.blocked_kind)) : OBSERVED[e().kind]} />
          <div class="tl-txt"><Body e={e()} shown={eventBodyText(e())} act={props.act} mdClass="md-sm text-ink-2" /></div>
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

const Waiting = () => <div data-reading class="flex flex-col gap-2.5"><For each={[60, 90, 75]}>{(w) => <Skeleton class="h-3.5" style={{ width: w + "%" }} />}</For></div>;

export function WorkerView(props) {
  let view;
  const threads = () => props.data?.threads ?? [];
  const offline = () => Boolean(props.thread);
  const live = createMemo(() => (offline() ? null : (props.data?.terminals ?? []).find((t) => t.address === props.id)));
  const term = createMemo(() => live() ?? { address: props.id });
  const named = () => (offline() ? props.thread : term().thread);
  const row = createMemo(() => threads().find((t) => t.thread === named()) ?? (offline() ? undefined : threads().find((t) => t.terminal === props.id)));
  const record = createMemo(() => { const id = row()?.thread ?? named(); return id ? props.act.history.get(id) : undefined; });
  const th = createMemo(() => row() ?? (record()?.thread ? withLive([record().thread], props.data?.live ?? {})[0] : undefined));
  const reading = () => Boolean(row()?.thread ?? named()) && !record();
  createEffect(() => { const id = row()?.thread ?? named(); return id ? JSON.stringify([id, row() ? stampOf(row()) : null, Boolean(record())]) : ""; }, (want) => { if (want) props.act.history.load(...JSON.parse(want)); });
  const events = createMemo(() => record()?.events ?? []);
  const intent = createMemo(() => events().find((e) => e.kind === "intent"));
  const open = createMemo(() => (th() && isPending(th()) ? askEventOf(th(), events()) : null));
  const st = createMemo(() => terminalState(live(), th())), goal = createMemo(() => (th() ? taskStatus(th()) : null));
  let seen = { id: null, n: 0 };
  createEffect(() => [props.id, events().length], ([id, n]) => {
    if (view && seen.id !== id) view.scrollTop = 0;
    else if (view && seen.n && n > seen.n) view.scrollTo({ top: view.scrollHeight, behavior: "smooth" });
    seen = { id, n };
  });
  const procRows = () => [["address", term().address], ["agent", agentOf(term().agent)], ["status", term().status], ["cwd", term().cwd], ["turn", term().turn], ["where", term().where]].filter(([, v]) => v != null && v !== "");
  const name = () => term().name || (offline() && th()?.thread) || props.id;

  return (
    <section aria-label={tr("Worker view")} data-worker={props.id} class="flex min-h-0 min-w-0 flex-1 flex-col">
      <div class="flex h-13 shrink-0 items-center gap-2 px-3 lg:px-4">
        {props.lead}
        <button type="button" onClick={() => props.onBack()} aria-label={tr("Back to Chat")} class="ghost -ml-1 h-8 text-[12.5px] max-lg:h-10"><ArrowLeft />{tr("Chat")}</button>
        <span aria-hidden="true" class="shrink-0 text-ink-4 max-sm:hidden">/</span>
        <div class="flex min-w-0 flex-1 items-center gap-2" title={term().cwd ? name() + " · " + term().cwd : name()}>
          <span class="shrink-0 font-mono text-[12px] text-ink-2">@{props.id}</span>
          <span class="min-w-0 truncate text-[13px] text-ink-3">{name()}</span>
          <Show when={term().agent}><span class="hidden shrink-0 text-[12px] text-ink-3 sm:inline">· {agentOf(term().agent)}</span></Show>
        </div>
        <span class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-[560] text-ink-2"><Dot led={st().tone} />{tr(st().label)}</span>
        <Show when={!offline()}><button type="button" onClick={() => props.act.term(props.id)} class="ghost h-8 max-lg:h-10"><SquareTerminal />{tr("Terminal")}</button></Show>
      </div>

      <ScrollArea ref={(el) => (view = el)} class="fade-y min-h-0 flex-1">
        <div class="mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-6 px-5 pt-4 pb-6 lg:px-8">
          <Show when={th()} fallback={
            <Show when={!reading()} fallback={<Waiting />}>
            <div data-process class="flex min-w-0 flex-col gap-4">
              <div class="flex min-w-0 flex-col gap-1.5">
                <div class="kick"><Dot led={st().tone} /><b>{live()?.state ?? "offline"}</b><span class="sep">·</span><span>{tr("Process")}</span></div>
                <h2 class="min-w-0 truncate text-[18px] leading-snug font-[640] tracking-[-0.01em] text-ink">{term().name || term().address}</h2>
              </div>
              <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 rounded-xl bg-fill px-4 py-3.5 text-[13px]">
                <For each={procRows()}>{([k, v]) => <><dt class="font-mono text-[12px] leading-5 text-ink-3">{k}</dt><dd class="min-w-0 truncate font-mono text-[12px] leading-5 text-ink" title={String(v)}>{String(v)}</dd></>}</For>
              </dl>
              <p class="text-[12.5px] leading-relaxed text-ink-3">{tr("Runs on its own in Herdr Core, not bound to a Loomr thread. The box below types straight into its terminal; open Terminal for the raw screen.")}</p>
              <Show when={!offline()}><button type="button" class="btn-soft w-fit" onClick={() => props.act.term(term().address)}><SquareTerminal />{tr("Terminal")}</button></Show>
            </div>
            </Show>
          }>
            <div data-goal class="flex min-w-0 flex-col gap-2">
              <div class="kick mb-0"><Show when={goal().mark} fallback={<span data-thread-state={goal().label} class={cn("dot", LED_COLOR[goal().tone])} />}><VerifiedMark mark={goal().mark} title={goal().label} status={goal().label} /></Show><b>{tr("Goal")}</b><span class="sep">·</span><span>{goal().label}</span></div>
              <h2 class="text-[18px] leading-snug font-[640] tracking-[-0.01em] text-ink break-words [overflow-wrap:anywhere]">{th().title ?? th().thread}</h2>
              <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
                <span class="font-mono text-ink-2">{th().thread}</span><span class="text-ink-4">·</span><span>#{th().repo}</span>
                <Show when={term().agent}><span class="text-ink-4">·</span><span>{agentOf(term().agent)}</span></Show>
                <span class="text-ink-4">·</span><span>updated {age(th().updated, props.act.now)}</span>
              </div>
              <Show when={intent()?.body}><div class="mt-1.5 min-w-0 text-ink-2"><Body e={intent()} shown={intent().body} act={props.act} mdClass="md-sm" /></div></Show>
            </div>
            <section class="flex min-w-0 flex-col gap-3">
              <div class="text-[12px] font-[560] text-ink-3">{tr("Timeline")}</div>
              <Show when={reading()}><Waiting /></Show>
              <Show when={record()?.error}><p class="text-[12.5px] break-words text-ink-3">{tr("Could not read the events ·")}{" "}{record().error}</p></Show>
              <ol aria-label={tr("Timeline")} class="tl">
                <For each={events().filter((e) => e !== intent())} keyed={(e) => e.id}>{(e) => <Step e={e()} th={th()} open={e() === open()} act={props.act} />}</For>
              </ol>
            </section>
          </Show>
        </div>
      </ScrollArea>

      <div class="shrink-0 px-3 pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:px-8 lg:pb-[18px]">
        <div class="mx-auto w-full max-w-[720px]">
          <Show when={!offline()} fallback={<p data-offline-note class="py-2 text-center text-[12.5px] text-ink-3">@{props.id}{" "}{tr("is no longer live · read-only record")}</p>}>
            <Composer label={tr("Message ") + name()} placeholder={th() ? tr("Reply to ") + th().thread + tr(" · sent to the terminal and logged") : tr("Send to terminal ") + props.id}
              onSend={(text) => (th() ? props.act.send(th().thread, text) : props.act.sendTerm(props.id, text))} />
          </Show>
        </div>
      </div>
    </section>
  );
}
