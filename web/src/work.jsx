import { tr } from "../../core/i18n.js";
import { For, Show, createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Inbox, Link2, ListTree, Pencil, Quote, RotateCcw, RotateCw, SquareTerminal, X } from "./icons.jsx";
import { LED_COLOR, terminalAlert, pendingOf, deliverableGroups, GROUP_ROWS, sliceGroup, SNOOZE_1D_MS, SNOOZE_3D_MS, cardStatus, isCompactGroup, compactRow, freshCount, rowTerminal, pastWorker, eventBodyText, eventSummary, evidenceUrl, historySlice, HISTORY_PAGE, HISTORY_STEP, isSettled, threadState, plain, ACTION, blockedTag, choicesOf, age, clip, hrefOf } from "../../core/view.js";
import { Button, buttonVariants, ScrollArea, Sheet, Skeleton, cn } from "./ui.jsx";
import { CopyButton } from "./copy.jsx";
import { Body, ConfirmPick, DecisionOptions, Empty, ExpandToggle, Markdown, Mono, ReplyBox, TermBadge, createPick } from "./bits.jsx";
import { createTerminal, createThreadPages, stampOf } from "./data.js";
import { byline } from "./orch.js";

const KIND_TONE = { blocked: "font-[560] text-ink", evidence: "font-[560] text-ink", decision: "font-[560] text-ink" };
const TL_DOT = { blocked: "red", decision: "ink", evidence: "ink" };
const GROUP_STEP = 25;
const SEARCH_ROWS = 50;
const OPTS_SHOWN = 4;

const QUOTED_MS = 1200;
function QuoteButton(props) {
  const [done, setDone] = createSignal(false);
  let timer;
  onSettled(() => () => clearTimeout(timer));
  const quote = () => {
    if (!props.act.cite(props.t)) return;
    clearTimeout(timer);
    setDone(true);
    timer = setTimeout(() => setDone(false), QUOTED_MS);
  };
  return (
    <button type="button" class="ghost" data-cite={props.t.thread} data-quoted={done() ? "true" : undefined} title={tr("Quote into the Lead composer")} onClick={quote}>
      <Show when={done()} fallback={<Quote />}><Check /></Show>
      <span class="inline-grid text-left">
        <span class={cn("[grid-area:1/1]", done() && "invisible")}>{tr("Quote")}</span>
        <span class={cn("[grid-area:1/1]", !done() && "invisible")}>{tr("Quoted")}</span>
      </span>
    </button>
  );
}
export const VerifiedMark = (props) => <span data-verified-mark data-task-status={props.status} title={props.title} class="w-1.5 shrink-0 text-center text-[11.5px] leading-none text-ink-3">{props.mark}</span>;
const Kick = (props) => (
  <div class={cn("kick", props.class)}>
    <Show when={props.mark} fallback={<span class={cn("dot", props.dot)} />}><VerifiedMark mark={props.mark} title={tr(props.label)} /></Show>
    <b data-task-status={props.status} data-terminal-blocked={props.blockedTerm} title={props.title}>{tr(props.label)}</b>
    <span class="sep">·</span><span class="shrink-0 tabular-nums">{props.age}</span>
    <Show when={props.repo}><span class="sep">·</span><span class="min-w-0 truncate">#{props.repo}</span></Show>
  </div>
);

function useOverflow() {
  const [over, setOver] = createSignal(false);
  let ro;
  const ref = (el) => {
    ro?.disconnect();
    if (!el || typeof ResizeObserver === "undefined") return;
    ro = new ResizeObserver(() => setOver(el.scrollHeight > el.clientHeight + 2));
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
  };
  return [over, ref];
}

const isSnoozed = (map, t, now) => (map[t.thread] ?? 0) > now;
const withWorkspaces = (threads) => { const blocked = pendingOf(threads), ids = new Set(blocked.map((t) => t.thread)); return [...blocked, ...threads.filter((t) => t.workspace && !ids.has(t.thread))]; };
export const livePending = (threads, snoozed, now, answered) => withWorkspaces(threads).filter((t) => !isSnoozed(snoozed, t, now) && !answered?.has(t.thread));

export function Pending(props) {
  const shown = createMemo(() => livePending(props.threads, props.act.snoozed, Date.now(), props.act.answered));
  const parked = () => withWorkspaces(props.threads).filter((t) => isSnoozed(props.act.snoozed, t, Date.now())).length;
  return (
    <Show when={shown().length} fallback={
      <div class="flex min-w-0 flex-col items-center gap-2.5">
        <Empty icon={Inbox} title={tr("No pending decisions")} hint={props.away ? props.away + tr(" pending in other projects · switch to All") : tr("Workers show up here when they need you.")} />
        <Show when={parked() > 0}><button type="button" data-goto-snoozed onClick={() => props.act.showSnoozed()} class="ghost">{parked()} snoozed · View</button></Show>
      </div>
    }>
      <div class="flex min-w-0 flex-col gap-3.5">
        <For each={shown()} keyed={(t) => t.thread}>{(t) => <AnyPending t={t()} act={props.act} />}</For>
      </div>
    </Show>
  );
}

export function ChatPending(props) {
  const shown = createMemo(() => livePending(props.threads, props.act.snoozed, Date.now(), props.act.answered));
  const ids = createMemo(() => shown().map((t) => t.thread).join(" "));
  const [at, setAt] = createSignal(0);
  let track, reading = null;
  const lefts = () => [...track.children].map((el) => el.offsetLeft - track.firstElementChild.offsetLeft);
  const read = () => {
    if (!track?.children.length) return;
    const x = track.scrollLeft, i = lefts().reduce((best, l, n, all) => (Math.abs(l - x) < Math.abs(all[best] - x) ? n : best), 0);
    reading = track.children[i].dataset.chatCard;
    setAt(i);
  };
  const go = (i) => track.scrollTo({ left: lefts()[i], behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const keep = () => {
    if (!track?.children.length) return;
    const i = [...track.children].findIndex((el) => el.dataset.chatCard === reading);
    if (i >= 0) track.scrollTo({ left: lefts()[i], behavior: "instant" });
    read();
  };
  createEffect(ids, (list) => { if (list) keep(); });
  let width = 0;
  const ro = new ResizeObserver(() => { const w = track?.clientWidth; if (w && w !== width) { width = w; keep(); } });
  const onScroll = () => { if (track.clientWidth === width) read(); };
  onSettled(() => () => ro.disconnect());
  return (
    <Show when={shown().length}>
      <section data-chat-pending={shown().length} aria-label={tr("Pending decisions")} class="-mx-5 flex min-w-0 flex-col lg:-mx-8">
        <div ref={(el) => { ro.disconnect(); track = el; if (el) ro.observe(el); }} data-chat-track onScroll={onScroll}
          class="no-scrollbar -mt-1 -mb-5 flex min-w-0 items-end snap-x snap-mandatory scroll-px-5 gap-3 overflow-x-auto overflow-y-hidden overscroll-x-contain px-5 pt-1 pb-7 lg:scroll-px-8 lg:px-8">
          <For each={shown()} keyed={(t) => t.thread}>{(t) => <AnyPending t={t()} act={props.act} chat />}</For>
        </div>
        <Show when={shown().length > 1}>
          <div class="relative flex items-center justify-center gap-1 text-[12px] text-ink-3">
            <button type="button" class="icon-btn max-lg:size-10" data-chat-prev aria-label={tr("Previous decision")} disabled={at() === 0} onClick={() => go(at() - 1)}><ChevronLeft /></button>
            <span data-chat-page class="min-w-9 text-center tabular-nums">{Math.min(at(), shown().length - 1) + 1} / {shown().length}</span>
            <button type="button" class="icon-btn max-lg:size-10" data-chat-next aria-label={tr("Next decision")} disabled={at() >= shown().length - 1} onClick={() => go(at() + 1)}><ChevronRight /></button>
          </div>
        </Show>
      </section>
    </Show>
  );
}

function SnoozeMenu(props) {
  const [open, setOpen] = createSignal(false);
  let box;
  onSettled(() => {
    const away = (e) => { if (open() && !box?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (open() && e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", esc, true); };
  });
  const pick = (ms, label) => { setOpen(false); props.act.snooze(props.t, ms, label); };
  return (
    <div ref={(el) => (box = el)} class="relative shrink-0">
      <button type="button" class="ghost" data-snooze-menu={props.t.thread} aria-haspopup="menu" aria-expanded={open() ? "true" : "false"} title={tr("Snooze: hidden from Inbox, back when it expires")} onClick={() => setOpen((v) => !v)}>
        {tr("Snooze")}<ChevronDown />
      </button>
      <Show when={open()}>
        <div role="menu" aria-label={tr("Snooze")} class={cn("menu animate-in fade-in-0 zoom-in-95 duration-100", !props.up && "top-[calc(100%+4px)] bottom-auto")}>
          <button type="button" role="menuitem" data-snooze="1d" onClick={() => pick(SNOOZE_1D_MS, "1d")}>{tr("For 1 day")}<kbd>1d</kbd></button>
          <button type="button" role="menuitem" data-snooze="3d" onClick={() => pick(SNOOZE_3D_MS, "3d")}>{tr("For 3 days")}<kbd>3d</kbd></button>
        </div>
      </Show>
    </div>
  );
}

const RELAY_SAYS = { approve: "approve", reject: "reject", dismiss: tr("dismiss as obsolete") };
function RelayTicket(props) {
  const r = () => props.t.relay, by = () => r().by ?? tr("a bot");
  const confirm = () => (r().decision === "dismiss" ? props.act.dismiss(props.t) : props.act.answer(props.t, (r().decision === "approve" ? tr("Approve") : tr("Reject")) + tr(" (relayed by ") + by() + ")", r().decision === "approve"));
  const decline = () => props.act.answer(props.t, tr("Declined: the ") + r().decision + tr(" relayed by ") + by() + tr(" is not confirmed"));
  return (
    <div data-relay={props.t.thread} role="note" class="flex min-w-0 flex-col gap-1.5 rounded-[10px] bg-fill px-2.5 py-2">
      <p class="min-w-0 text-[12.5px] text-ink break-words [overflow-wrap:anywhere]">
        <span class="font-[560]">{tr("Bot relay")}</span> · {by()}{" "}{tr("asks you to")}{" "}<span class="font-[560]">{RELAY_SAYS[r().decision] ?? r().decision}</span>{tr(". Nothing happens until you confirm.")}
      </p>
      <Show when={r().note}>{(note) => <p data-relay-note class="clamp-2 min-w-0 text-[12.5px] text-ink-2 break-words">{note()}</p>}</Show>
      <div class="flex items-center gap-1.5">
        <Button size="sm" data-relay-confirm={props.t.thread} disabled={props.act.busy || props.act.sending?.(props.t.thread)} onClick={confirm}><Check />{tr("Confirm")}</Button>
        <Button size="sm" variant="ghost" data-relay-decline={props.t.thread} disabled={props.act.busy || props.act.sending?.(props.t.thread)} onClick={decline}><X />{tr("Decline")}</Button>
      </div>
    </div>
  );
}

const WS_SAYS = { create: tr("create a new workspace"), wake: tr("wake the dormant Lead of") };
function WorkspaceCard(props) {
  const w = () => props.t.workspace, busy = () => props.act.busy || props.act.sending?.(props.t.thread);
  return (
    <article data-pending-card={props.chat ? undefined : props.t.thread} data-chat-card={props.chat ? props.t.thread : undefined} data-workspace-card={props.t.thread}
      class={cn("card animate-in fade-in-0 duration-200", props.chat && "w-full shrink-0 snap-start snap-always")}>
      <Kick dot={LED_COLOR.blocked} label={w().op === "create" ? tr("New workspace") : tr("Wake Lead")} age={age(props.t.updated, props.act.now)} repo={props.t.repo} />
      <h3 class="card-title clamp-2" title={props.t.title ?? ""}>{props.t.title ?? tr("(no intent)")}</h3>
      <div data-workspace={w().op} role="note" class="flex min-w-0 flex-col gap-1.5 rounded-[10px] bg-fill px-2.5 py-2">
        <p class="min-w-0 text-[12.5px] text-ink break-words [overflow-wrap:anywhere]">
          {w().bot ?? tr("A bot")}{" "}{tr("asks you to")}{" "}<span class="font-[560]">{WS_SAYS[w().op] ?? w().op}</span> <span class="font-[560]">{w().slug}</span>{tr(". Nothing happens until you confirm.")}
        </p>
        <Show when={w().op === "create"}>
          <p class="min-w-0 text-[12.5px] text-ink-2 break-words">{tr("Folder")}{" "}<Mono data-workspace-dir>{w().dir ?? "<workspace_root>/" + w().slug}</Mono>{tr(": made, then git init, its Lead started, and")}{" "}{w().bot ?? tr("the bot")}{" "}{tr("may act in it.")}</p>
        </Show>
        <Show when={w().hold}>{(why) => <p data-workspace-hold class="min-w-0 text-[12.5px] text-ink-2 break-words">{tr("Held:")}{" "}{why()}</p>}</Show>
        <Show when={w().expires_at && !w().hold}>{(at) => <p class="min-w-0 text-[12px] text-ink-3">{tr("Lapses unconfirmed in")}{" "}{Math.max(0, Math.ceil((Date.parse(at()) - props.act.now) / 3600e3))}h</p>}</Show>
        <div class="flex items-center gap-1.5">
          <Button size="sm" data-workspace-confirm={props.t.thread} disabled={busy()} onClick={() => props.act.workspace(props.t, "confirm")}><Check />{tr("Confirm")}</Button>
          <Button size="sm" variant="ghost" data-workspace-decline={props.t.thread} disabled={busy()} onClick={() => props.act.workspace(props.t, "decline")}><X />{tr("Decline")}</Button>
        </div>
      </div>
    </article>
  );
}
const AnyPending = (props) => (props.t.workspace && !props.t.blocked_kind ? <WorkspaceCard t={props.t} act={props.act} chat={props.chat} /> : <PendingCard t={props.t} act={props.act} chat={props.chat} />);

function PendingCard(props) {
  const ask = () => props.t.ask;
  const answer = (text) => props.act.answer(props.t, text), picked = (label) => props.act.answer(props.t, label, choices().some((c) => c.label === label && c.approves));
  const choices = () => choicesOf(props.t);
  const pick = createPick(() => props.t.blocked_at, choices, picked);
  const [allOpts, setAllOpts] = createSignal(false);
  const [own, setOwn] = createSignal(Boolean(props.act.drafts[props.t.thread]));
  const [more, setMore] = createSignal(false);
  const [over, measure] = useOverflow();
  const shownOpts = () => (allOpts() || choices().length <= OPTS_SHOWN ? choices() : choices().slice(0, OPTS_SHOWN - 1));
  const hidden = () => choices().length - shownOpts().length;
  const loaded = () => (ask() ? props.act.bodies[ask().id] != null : false);
  const bodyText = () => (ask() ? props.act.bodies[ask().id] ?? ask().body ?? "" : "");
  const canMore = () => over() || more() || Boolean(ask()?.body_ref);
  const toggleMore = () => {
    const a = ask();
    if (a?.body_ref && !loaded()) props.act.expand(a.id);
    else if (a?.body_ref && loaded() && more()) props.act.expand(a.id);
    setMore((v) => !v);
  };
  return (
    <article data-pending-card={props.chat ? undefined : props.t.thread} data-chat-card={props.chat ? props.t.thread : undefined}
      class={cn("card animate-in fade-in-0 duration-200", props.chat && "w-full shrink-0 snap-start snap-always")}>
      <Kick dot={LED_COLOR.blocked} label={blockedTag(props.t.blocked_kind)} age={age(props.t.updated, props.act.now)} repo={props.t.repo} />
      <h3 class="card-title clamp-2" title={props.t.title ?? ""}>{props.t.title ?? tr("(no intent)")}</h3>
      <Show when={props.t.relay && props.t.blocked_kind === "awaiting_approval"}><RelayTicket t={props.t} act={props.act} /></Show>
      <div data-pending-body class="card-body flex min-w-0 flex-col items-start">
        <Show when={more()} fallback={<p ref={measure} class="clamp-2 w-full min-w-0 break-words">{plain(bodyText())}</p>}>
          <Markdown text={bodyText()} class={cn("w-full", props.chat && "max-h-[40dvh] overflow-y-auto overscroll-contain")} />
        </Show>
        <Show when={canMore()}><button type="button" class="more-link" aria-expanded={more() ? "true" : "false"} onClick={toggleMore}>{more() ? tr("Show less") : tr("Show more")}</button></Show>
      </div>
      <DecisionOptions choices={shownOpts()} disabled={props.act.busy} pick={pick} />
      <div data-pending-reply class="flex min-w-0 flex-col">
        <Show when={!own() || choices().length}>
          <div class="own-row">
            <Show when={hidden() > 0}><button type="button" class="own" onClick={() => setAllOpts(true)}>+{hidden()}{" "}{tr("more options")}</button></Show>
            <Show when={!own()}><button type="button" class="own" data-reply-open={props.t.thread} onClick={() => setOwn("now")}><Pencil />{tr("Write your own…")}</button></Show>
            <Show when={choices().length}><ConfirmPick pick={pick} disabled={props.act.busy} /></Show>
          </div>
        </Show>
        <Show when={own()}>
          <ReplyBox thread={props.t.thread} act={props.act} onSend={answer} autofocus={!props.chat || own() === "now"} />
        </Show>
      </div>
      <Show when={props.act.dismissErr?.[props.t.thread]}>{(why) => <p data-dismiss-error role="alert" class="min-w-0 text-[12.5px] text-ink-2 break-words [overflow-wrap:anywhere]">{why()}</p>}</Show>
      <div data-pending-actions class="foot mt-1">
        <Show when={props.t.terminal}><TermBadge id={props.t.terminal} prefix="@" onPeek={props.act.peek} /></Show>
        <Show when={props.t.blocked_head}><span data-pending-head class="font-mono text-[11.5px] text-ink-3" title={tr("Your answer approves this commit only: ") + props.t.blocked_head}>{props.t.blocked_head.slice(0, 7)}</span></Show>
        <div class="ml-auto flex shrink-0 items-center gap-0.5">
          <QuoteButton t={props.t} act={props.act} />
          <SnoozeMenu t={props.t} act={props.act} up={props.chat} />
          <button type="button" class="ghost" data-dismiss={props.t.thread} disabled={props.act.sending(props.t.thread)} title={tr("Dismiss: close this obsolete card for good, approving nothing and waking nobody")} onClick={() => props.act.dismiss(props.t)}><X /><span class="max-[359px]:sr-only">{tr("Dismiss")}</span></button>
        </div>
      </div>
    </article>
  );
}

function Pin(props) {
  const href = () => hrefOf(props.a.url);
  return (
    <div data-pin class="flex w-full min-w-0 items-center gap-2 rounded-[10px] bg-fill py-1.5 pr-1.5 pl-2.5 transition-colors hover:bg-hover">
      <Link2 class="size-3.5 shrink-0 text-ink-3" />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden">
        <Show when={props.a.label}><span class="truncate text-xs font-[560] text-ink" title={props.a.label}>{props.a.label}</span></Show>
        <Show when={href()} fallback={<span title={props.a.url} class="truncate font-mono text-[11.5px] text-ink-3">{props.a.url}</span>}>
          <a href={href()} target="_blank" rel="noopener noreferrer" title={props.a.url} class="truncate font-mono text-[11.5px] text-ink-3 hover:text-ink hover:underline">{props.a.url}</a>
        </Show>
      </div>
      <Show when={props.tools !== false}>
        <div class="flex shrink-0 items-center gap-0.5">
          <Button variant="ghost" size="icon-xs" title={tr("Copy")} aria-label={tr("Copy link")} onClick={() => props.act.copy(props.a.url)}><Copy /></Button>
          <Show when={href()}><a href={href()} target="_blank" rel="noopener noreferrer" title={tr("Open")} aria-label={tr("Open link")} class={cn(buttonVariants({ variant: "ghost", size: "icon-xs" }))}><ArrowUpRight /></a></Show>
        </div>
      </Show>
    </div>
  );
}

export function Evidence(props) {
  const url = () => evidenceUrl(props.ev);
  return (
    <div data-evidence class="flex min-w-0 flex-col gap-1.5">
      <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11.5px] text-ink-3">
        <Show when={props.ev.cmd}>
          <span data-cmd class="flex min-w-0 flex-1 items-center gap-1.5">
            <span class="min-w-0 break-all"><span class="select-none text-ink-4">$ </span>{props.ev.cmd}</span>
            <Show when={!props.ev.cut}><CopyButton what="command" text={() => props.ev.cmd} /></Show>
          </span>
        </Show>
        <span class="ml-auto flex shrink-0 items-center gap-2.5">
          <Show when={props.ev.exit != null}><span class="inline-flex items-center gap-1.5 text-ink-2"><span class={cn("dot", props.ev.exit === 0 ? "green" : "red")} />exit {props.ev.exit}</span></Show>
          <Show when={props.ev.head}><span class="text-ink-3">{props.ev.head.slice(0, 7)}</span></Show>
        </span>
      </div>
      <Show when={props.ev.summary}><span class="min-w-0 text-[12.5px] leading-relaxed text-ink-2 break-words [overflow-wrap:anywhere]">{plain(props.ev.summary)}</span></Show>
      <Show when={url()}><Pin a={{ url: url() }} act={props.act} tools={props.tools} /></Show>
    </div>
  );
}

const SEARCH_ORDER = [["needsYou", tr("Inbox")], ["live", tr("Live")], ["failed", tr("Failed or stopped")], ["unverified", tr("Unverified")], ["verified", tr("Verified")], ["snoozed", tr("Snoozed")]];
const FOLDED = [["verified", tr("Verified")], ["snoozed", tr("Snoozed")]];

export function Deliverables(props) {
  const [limits, setLimits] = createSignal({});
  createEffect(() => [props.repo, props.q], () => { setLimits({}); }, { defer: true });
  const searching = () => Boolean(props.q?.trim());
  const held = createMemo(() => props.threads.filter(isSettled));
  const pages = createThreadPages(props.feed, () => {
    if (searching()) return { q: props.q.trim(), repo: props.repo, want: SEARCH_ROWS + (limits().verified ?? 0) };
    const want = limits().verified ?? GROUP_ROWS;
    return props.act.groups.has("verified") && Math.min(want, props.verified) > held().length ? { group: "verified", repo: props.repo, want } : null;
  });
  const groups = createMemo(() => {
    const found = pages.found(), by = { now: Date.now(), snoozed: props.act.snoozed };
    if (searching()) return found ? deliverableGroups(found.rows, {}, by) : deliverableGroups(props.threads, {}, { ...by, query: props.q });
    const here = new Set(props.threads.map((t) => t.thread));
    return deliverableGroups([...props.threads, ...(found?.rows ?? []).filter((t) => !here.has(t.thread))], {}, by);
  });
  const count = (key) => {
    const n = groups()[key].length, found = pages.found();
    if (key !== "verified") return n;
    return searching() ? n + (found ? found.total - found.rows.length : 0) : Math.max(n, props.verified - held().filter((t) => threadState(t) !== "verified").length);
  };
  const rest = () => groups().failed.length + groups().unverified.length + FOLDED.reduce((n, [k]) => n + count(k), 0);
  const section = (key, title, fold = false, fresh = null) => (
    <Group key={key} title={title} folded={fold} items={groups()[key]} count={count(key)} busy={pages.busy()} error={pages.error()} searching={searching()} fresh={searching() ? null : fresh} limit={limits()[key] ?? fresh ?? GROUP_ROWS}
      more={() => setLimits((m) => ({ ...m, [key]: fresh != null && !searching() ? true : (m[key] ?? GROUP_ROWS) + GROUP_STEP }))}
      less={() => setLimits((m) => { const n = { ...m }; delete n[key]; return n; })}
      repo={props.repo} act={props.act} />
  );
  return (
    <Show when={!searching()} fallback={
      <Show when={groups().total} fallback={
        <Show when={!pages.error()} fallback={<Empty icon={ListTree} title={tr("Search failed")} hint={pages.error()} />}>
          <Empty icon={ListTree} title={pages.busy() ? tr("Searching…") : tr("No matching threads")} hint={pages.busy() ? undefined : tr("Try another word, or clear the search.")} />
        </Show>
      }>
        <div class="flex min-w-0 flex-col gap-3">{SEARCH_ORDER.map(([k, title]) => section(k, title))}</div>
      </Show>
    }>
      <Show when={groups().live.length || rest()} fallback={<Empty icon={ListTree} title={tr("No threads yet")} />}>
        <div class="flex min-w-0 flex-col gap-3">
        {section("live", tr("Live"))}
        <Show when={!groups().live.length}><p class="py-3 text-center text-[12.5px] text-ink-3">{tr("Nothing live")}</p></Show>
        {section("failed", tr("Failed or stopped"))}
        {section("unverified", tr("Unverified"), false, freshCount(groups().unverified, props.act.now))}
        <div class="flex min-w-0 flex-col gap-px">{FOLDED.map(([k, title]) => section(k, title, true))}</div>
        </div>
      </Show>
    </Show>
  );
}

function Group(props) {
  const isOpen = () => props.searching || !props.folded || props.act.groups.has(props.key);
  const slice = createMemo(() => { const { shown } = isOpen() ? sliceGroup(props.items, props.limit) : { shown: [] }; return { shown, rest: isOpen() ? props.count - shown.length : 0 }; });
  const waits = () => props.busy && props.limit !== true && slice().shown.length < Math.min(props.limit, props.count);
  const aged = () => props.fresh != null;
  const expandedMore = () => (aged() ? props.limit === true && props.count > props.fresh : props.limit > GROUP_ROWS && props.count > GROUP_ROWS);
  const compactList = () => isCompactGroup(props.key);
  return (
    <Show when={props.count}>
      <section data-deliverable-group={props.key} class="flex min-w-0 flex-col">
        <Show when={props.folded && !props.searching} fallback={
          <div class="grp flat"><span>{props.title} <span class="n">({props.count})</span></span></div>
        }>
          <button type="button" class="grp" data-group-toggle={props.key} aria-expanded={isOpen() ? "true" : "false"} onClick={() => props.act.toggleGroup(props.key)}>
            <span>{props.title} <span class="n">({props.count})</span></span><ChevronRight />
          </button>
        </Show>
        <Show when={isOpen()}>
          <div data-stream-list={props.key} class={cn("flex min-w-0 flex-col", compactList() ? "gap-px" : "gap-3.5 pt-1")}>
            <For each={slice().shown} keyed={(c) => c.thread.thread}>{(c) => (
              <TaskCard c={c()} group={props.key} events={props.act.history.get(c().thread.thread)?.events ?? []} showRepo={!props.repo} act={props.act} />
            )}</For>
          </div>
          <Show when={props.key === "verified" && props.error}><p class="px-3 py-1.5 text-[12px] break-words text-ink-3">{tr("Could not read more ·")}{" "}{props.error}</p></Show>
          <Show when={slice().rest > 0}>
            <button type="button" data-group-more={props.key} disabled={waits()} onClick={() => props.more()} class="grp mt-1 justify-center pl-3">{aged() ? `+${slice().rest} older` : waits() ? tr("Loading…") : tr("Show more")}</button>
          </Show>
          <Show when={slice().rest === 0 && expandedMore()}>
            <button type="button" onClick={() => props.less()} class="grp mt-1 justify-center pl-3">{tr("Show less")}</button>
          </Show>
        </Show>
      </section>
    </Show>
  );
}

function CompactRow(props) {
  const r = () => compactRow(props.c, props.group, Date.now());
  return (
    <article data-stream-card={props.c.thread.thread} data-compact="row" class="min-w-0">
      <button type="button" data-compact-row={props.c.thread.thread} aria-expanded="false" onClick={() => props.act.unfold(props.c.thread.thread)} title={r().title} class="trow">
        <Show when={r().mark} fallback={<span data-task-status={r().label} data-tone={r().tone} title={tr(r().label)} class={cn("dot", LED_COLOR[r().tone])} />}>
          <VerifiedMark mark={r().mark} title={tr(r().label)} status={r().label} />
        </Show>
        <span data-row-title class="t">{r().title}</span>
        <Show when={props.c.unconfined}><span data-unconfined class="shrink-0 text-[11.5px] font-[560] text-ink" title={tr("This worker runs without a sandbox: it can write anywhere you can, and an approval in this repo's ledger may not be yours.")}>{tr("Not isolated")}</span></Show>
        <Show when={props.c.trouble}><span data-trouble={props.c.trouble.kind} class="shrink-0 text-[11.5px] font-[560] text-ink">{tr(r().label)}</span></Show>
        <Show when={r().own}><span data-own-check class="shrink-0 text-[11.5px] text-ink-3">{tr("own check")}</span></Show>
        <span data-row-time class="a">{r().time}</span>
      </button>
    </article>
  );
}

const Byline = (props) => (
  <>
    <span class="font-[560] text-ink">{byline(props.e)}</span>
    <span class={cn("text-ink-4", props.inline && "mx-1")}>·</span>
    <span class={cn("text-ink-3", KIND_TONE[props.e.kind])}>{tr(ACTION[props.e.kind] ?? props.e.kind)}</span>
  </>
);
const MatchTag = (props) => <span class={cn("inline-flex items-center rounded-md bg-soft-2 px-1.5 py-px text-[11px] font-[560] text-ink", props.class)}>{tr("Match ·")}{" "}{age(props.e.ts, props.act.now)}</span>;

function TaskCard(props) {
  const grp = () => props.group ?? props.c.group ?? null, compact = () => isCompactGroup(grp());
  return (
    <Show when={!compact() || props.act.unfolded.has(props.c.thread.thread)} fallback={<CompactRow c={props.c} group={grp()} act={props.act} />}>
      <FullCard c={props.c} grp={grp()} compact={compact()} events={props.events} showRepo={props.showRepo} act={props.act} />
    </Show>
  );
}

function FullCard(props) {
  const [histLimit, setHistLimit] = createSignal(HISTORY_PAGE);
  const t = () => props.c.thread, e = () => props.c.event;
  const open = () => props.act.open.has(t().thread);
  const tag = createMemo(() => { const t = props.c.thread, e = props.c.event, term = rowTerminal(t, e); return { term, past: term ? null : pastWorker(t, e, props.events) }; });
  const term = () => tag().term, past = () => tag().past;
  const parked = () => props.grp === "snoozed" && Boolean(props.c.snoozedUntil);
  const st = () => cardStatus(props.c, props.grp, Date.now());
  const dot = () => cn(LED_COLOR[st().tone], st().terminal && "pulse");
  const calm = () => st().tone === "working" && !st().terminal;
  const waits = () => !parked() && !st().terminal && st().tone === "blocked";
  const sum = () => eventSummary(e());
  const full = () => (e() ? props.act.bodies[e().id] : undefined);
  const canExpandBody = () => Boolean(e() && (e().body_ref || sum().clipped || full() != null));
  const hist = () => (open() && props.events.length ? historySlice(props.events, histLimit()) : null);
  createEffect(() => (open() ? JSON.stringify([t().thread, stampOf(t()), Boolean(props.act.history.get(t().thread))]) : ""), (want) => { if (want) props.act.history.load(...JSON.parse(want)); });
  const needs = () => (t().needs ? "needs " + t().needs.map((n) => n + (t().needs_open?.includes(n) ? "✗" : "✓")).join(",") : "");
  const toggleHistory = () => { if (open()) setHistLimit(HISTORY_PAGE); props.act.toggle(t().thread); };
  const extraArtifacts = () => { const ev = e()?.evidence ? evidenceUrl(e().evidence) : null; return (props.c.artifacts ?? []).filter((a) => a?.url && a.url !== ev).slice(0, 2); };
  const head = () => (
    <>
      <Kick class={props.compact && "pr-8"} dot={dot()} mark={st().mark} label={st().label} status={st().label} blockedTerm={st().terminal ? t().terminal ?? "" : undefined}
        title={st().terminal ? terminalAlert(t()) : undefined}
        age={age(t().updated, props.act.now)} repo={props.showRepo ? t().repo : null} />
      <Show when={props.compact} fallback={<h3 class={cn("card-title clamp-2", calm() && "font-medium")} title={t().title ?? t().thread}>{t().title ?? t().thread}</h3>}>
        <span class={cn("card-title clamp-2", calm() && "font-medium")}>{t().title ?? t().thread}</span>
      </Show>
    </>
  );

  return (
    <article data-stream-card={t().thread} data-compact={props.compact ? "open" : undefined} class={cn("card", calm() && "calm")}>
      <Show when={props.compact} fallback={head()}>
        <button type="button" data-compact-row={t().thread} aria-expanded="true" onClick={() => props.act.unfold(t().thread)} class="flex w-full min-w-0 cursor-pointer flex-col text-left">{head()}</button>
        <button type="button" data-collapse={t().thread} title={tr("Collapse")} aria-label={tr("Collapse")} onClick={() => props.act.unfold(t().thread)} class="icon-btn absolute top-[13px] right-3 max-lg:top-1 max-lg:right-1.5 max-lg:size-10"><ChevronUp /></button>
      </Show>

      <Show when={e()}>
        <div class="card-body flex min-w-0 flex-col items-start gap-1">
          <Show when={full() != null} fallback={
            <p data-stream-latest class="clamp-2 min-w-0 break-words [overflow-wrap:anywhere]">
              <Show when={props.c.matchedHistory}><MatchTag e={e()} act={props.act} class="mr-1.5 align-middle" /></Show>
              <Byline e={e()} inline />
              <Show when={sum().text}><span class="mx-1 text-ink-4">·</span><span>{sum().text}</span></Show>
            </p>
          }>
            <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
              <Show when={props.c.matchedHistory}><MatchTag e={e()} act={props.act} /></Show>
              <Byline e={e()} />
            </div>
            <Markdown text={full()} class="w-full" />
          </Show>
          <Show when={canExpandBody()}><ExpandToggle open={full() != null} bytes={e().body_ref?.bytes} onToggle={() => props.act.expand(e().id)} /></Show>
        </div>
      </Show>

      <Show when={e()?.evidence}><div class="mt-3 min-w-0"><Evidence ev={e().evidence} act={props.act} tools={false} /></div></Show>
      <Show when={extraArtifacts().length}><div class="mt-2 flex min-w-0 flex-col gap-1.5"><For each={extraArtifacts()}>{(a) => <Pin a={a} act={props.act} tools={false} />}</For></div></Show>

      <Show when={parked() || waits() || (st().terminal && term())}>
        <div class="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          <Show when={parked()}><button type="button" class="btn-soft" data-unsnooze={t().thread} title={tr("Back to Inbox now")} onClick={() => props.act.unsnooze(t())}><RotateCcw />{tr("Unsnooze")}</button></Show>
          <Show when={waits()}><button type="button" class="btn-soft" data-answer-inbox={t().thread} onClick={() => props.act.toInbox(t())}>{tr("Answer in Inbox")}<ChevronRight /></button></Show>
          <Show when={!parked() && st().terminal && term()}><button type="button" class="btn-soft" data-open-terminal={term()} onClick={() => props.act.peek(term())}>{tr("Open terminal")}<ChevronRight /></button></Show>
        </div>
      </Show>

      <div data-card-foot class="foot mt-2">
        <Show when={term()}><TermBadge id={term()} prefix="@" onPeek={props.act.peek} /></Show>
        <Show when={past()}>
          <Show when={props.act.wide && past().startsWith("@")} fallback={<span data-past-worker title={past() + tr(" · no longer live")} class="min-w-0 truncate font-mono text-[12px] text-ink-3">{past()}</span>}>
            <button type="button" data-past-worker title={past() + tr(" · no longer live")} onClick={() => props.act.past(t().thread, past().slice(1))}
              class="min-w-0 cursor-pointer truncate rounded font-mono text-[12px] text-ink-3 transition-colors hover:text-ink">{past()}</button>
          </Show>
        </Show>
        <div class="ml-auto flex shrink-0 items-center gap-0.5">
          <Show when={props.c.count > 0}>
            <button type="button" class="ghost" data-history-toggle={t().thread} aria-expanded={open() ? "true" : "false"} onClick={toggleHistory}>
              <ListTree /><span>{open() ? tr("Hide · ") + props.c.count + tr(" events") : props.c.count + tr(" events")}</span>
            </button>
          </Show>
          <QuoteButton t={t()} act={props.act} />
        </div>
      </div>

      <Show when={open() && !hist()}>
        <p data-history-wait class="pt-3 pb-1 text-[12px] break-words text-ink-3">{props.act.history.get(t().thread)?.error ? tr("Could not read the events · ") + props.act.history.get(t().thread).error : tr("Reading events…")}</p>
      </Show>
      <Show when={hist()}>{(h) => (
        <div data-history-panel={t().thread} class="mt-1 mb-2 flex min-w-0 flex-col gap-3 pt-3">
          <Mono class="truncate text-[11.5px] text-ink-3">{[t().status, needs()].filter(Boolean).join(" · ")}</Mono>
          <ul data-history-list={t().thread} class="tl">
            <For each={h().items} keyed={(ev) => ev.id}>{(ev) => (
              <li data-history-item={ev().id}>
                <span class={cn("tl-dot", TL_DOT[ev().kind])} />
                <div class="tl-top">
                  <b class="min-w-0 truncate">{byline(ev())}</b>
                  <span class="text-ink-4">·</span>
                  <span class="shrink-0 whitespace-nowrap">{tr(ACTION[ev().kind] ?? ev().kind)}</span>
                  <span class="ml-auto shrink-0 whitespace-nowrap tabular-nums">{age(ev().ts, props.act.now)}</span>
                </div>
                <Show when={eventBodyText(ev()) || ev().body_ref}><div class="tl-txt"><Body e={ev()} shown={clip(eventBodyText(ev()), 280)} act={props.act} mdClass="md-sm text-ink-2" /></div></Show>
                <Show when={ev().evidence}><div class="mt-1.5"><Evidence ev={ev().evidence} act={props.act} tools={false} /></div></Show>
              </li>
            )}</For>
          </ul>
          <Show when={h().rest > 0}>
            <button type="button" class="grp justify-center pl-3" data-history-more={t().thread} onClick={() => setHistLimit((n) => n + HISTORY_STEP)}>{tr("Older (")}{h().rest} more)</button>
          </Show>
        </div>
      )}</Show>
    </article>
  );
}

const KEYPAD = [["\u2191", "up"], ["\u2193", "down"], ["Enter", "enter"], ["1", "1"], ["2", "2"], ["Tab", "tab"], ["Esc", "esc"], ["Ctrl+C", "ctrl+c"]];

export function TerminalSheet(props) {
  const s = createTerminal(() => props.id);
  let pre;
  createEffect(() => s.text, () => { if (pre) pre.scrollTop = pre.scrollHeight; });
  return (
    <Sheet open={Boolean(props.id)} onClose={() => props.onClose()} title={tr("Terminal ") + props.id}>
      <div class="flex h-13 shrink-0 items-center gap-2 px-4">
        <SquareTerminal class="size-4 shrink-0 text-ink-3" /><span class="whitespace-nowrap text-[13.5px] font-[620]">{tr("Terminal")}</span>
        <span class="font-mono text-[12px] text-ink-2">@{props.id}</span>        <div class="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" class="ghost" onClick={() => s.read()} disabled={s.loading}><RotateCw class={cn(s.loading && "animate-spin")} />{tr("Refresh")}</button>
          <button type="button" class="icon-btn" aria-label={tr("Close")} onClick={() => props.onClose()}><X /></button>
        </div>
      </div>
      <ScrollArea ref={(el) => (pre = el)} class="mx-3 min-h-0 flex-1 rounded-xl bg-[var(--term-bg)]">
        <Show when={!(s.loading && !s.text)} fallback={<div class="flex flex-col gap-2 p-4"><For each={[80, 65, 90, 40, 70]}>{(w) => <Skeleton class="h-3 bg-fill-2" style={{ width: w + "%" }} />}</For></div>}>
          <Show when={!s.error} fallback={<div class="flex items-center gap-2 p-4 font-mono text-xs text-ink"><span class="dot red" />{tr("Read failed ·")}{" "}{s.error}</div>}>
            <pre class="p-4 font-mono text-[12px] leading-[1.7] whitespace-pre text-[var(--term-ink)]">{s.text}</pre>
          </Show>
        </Show>
      </ScrollArea>
      <div data-keypad class="flex shrink-0 flex-col gap-1.5 px-3 pt-2 pb-[max(env(safe-area-inset-bottom),12px)]">
        <Show when={s.keysError}>
          <p role="alert" class="px-1 text-[12px] text-ink-2">{tr("Key not sent ·")}{" "}{s.keysError}</p>
        </Show>
        <div role="group" aria-label={tr("Terminal keys")} class="flex flex-wrap gap-1.5">
          <For each={KEYPAD}>{([label, key]) => <Button variant="outline" class="h-10 min-w-11 px-3 font-mono max-lg:h-10 lg:h-9" disabled={s.keysBusy} onClick={() => s.sendKeys([key])}>{label}</Button>}</For>
        </div>
      </div>
    </Sheet>
  );
}
