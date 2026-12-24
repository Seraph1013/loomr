import { sayRow, tr } from "../../core/i18n.js";
import { sayAsked } from "../../core/asked.js";
import { choiceText, commandPages, paramLines } from "../../core/command.js";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, CircleAlert, ImagePlus, MessagesSquare, Quote, RotateCw, SquarePen, X } from "./icons.jsx";
import { Button, Dialog, Modal, ScrollArea, Select, cn } from "./ui.jsx";
import { Markdown } from "./bits.jsx";
import { CopyButton } from "./copy.jsx";
import { ChatPending } from "./work.jsx";
import { LED_COLOR, leadState } from "../../core/view.js";
import { LAST_FAILED, mergeQuoteTextKeepTail } from "../../core/herd.js";
import { ATTACH_MAX, PICS_SHOWN, attachError, bareName, chatMode, composing, imageCount, imagesLabel, orchAgent, orchKind, orchNames, orchNote, orchStale, picsOf, quietDetail, quietText, sharedKind, splitDeltaDigest, withPending, withoutPaths } from "./orch.js";
import { createPrompts, loadSkills, uploadImage } from "./data.js";
import { appendPrompt, applySlashCompletion, expandPrompt, fuzzyMatchSkills, promptItem, slashToken } from "../../core/slash.js";
import { PinnedPrompts, PromptsIcon, PromptsManager } from "./prompts.jsx";
import { answeredAt, answersFor, cardRowId, draftFor, isCardRow, isPending, permLine, pickIn, questionSummary, rowRequest, rowState } from "./leadcard.js";
import { createScroller } from "./scroll.js";
import { formatQuotePayload, hhmm, messageQuote, selectionQuote } from "./quote.js";

const AGENTS = ["claude", "agy"];
const STOP_HOLD_MS = 8000;
const ORCH_STALE = ["pulse", tr("Retrying")];
const LINK_WORD = { open: tr("Connected"), connecting: tr("Connecting"), error: tr("Reconnecting"), idle: tr("Offline") };
const COMPOSER_MAX_PX = 132;

const QuoteBtn = (props) => (
  <button type="button" data-quote-row={props.id} aria-label={tr("Quote this message")} title={tr("Quote · Re this message in the composer")} onClick={() => props.onQuote()}
    class="absolute right-0 -bottom-5 z-10 flex size-5 cursor-pointer items-center justify-center rounded-full text-dim opacity-0 transition-opacity after:absolute after:-inset-2 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/msg:opacity-100 [@media(hover:none)]:opacity-50">
    <Quote class="size-3" />
  </button>
);

const Assistant = (props) => (
  <div class="group/msg msg-a relative flex min-w-0">
    <div data-quotable={props.onQuote ? "" : undefined} class="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{props.children}</div>
    <Show when={props.onQuote}><QuoteBtn id={props.qid} onQuote={props.onQuote} /></Show>
  </div>
);

function QuoteChip(props) {
  const time = () => (props.quote.selected ? "" : hhmm(props.quote.ts));
  return (
    <div data-quote-chip data-selected={props.quote.selected ? "true" : undefined} class="flex min-w-0 px-2.5 pt-2.5 animate-in fade-in-0 duration-150">
      <div class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-muted/80 pr-0.5 pl-2.5 text-[12px] leading-none">
        <span class="shrink-0 font-medium text-dim">{tr("Re")}</span>
        <Show when={time()}><span class="shrink-0 font-mono text-[11px] tabular-nums text-dim">{time()}</span></Show>
        <span data-quote-anchor title={props.quote.anchor} class="min-w-0 flex-1 truncate text-muted-foreground">{props.quote.anchor}</span>
        <button type="button" aria-label={tr("Clear quote")} title={tr("Clear quote · Esc")} onClick={() => props.onClear()}
          class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-dim transition-colors hover:bg-hover hover:text-foreground"><X class="size-3" /></button>
      </div>
    </div>
  );
}

function Attachments(props) {
  return (
    <Show when={props.items.length}>
      <div data-attachments class="no-scrollbar flex min-w-0 gap-2 overflow-x-auto px-3 pt-3">
        <For each={props.items} keyed={(a) => a.id}>{(a) => (
          <div data-attachment={a().state} title={a().error || a().file.name} class="relative size-14 shrink-0 overflow-hidden rounded-xl bg-muted">
            <Show when={a().src}><img src={a().src} alt={a().file.name} class={cn("size-full object-cover", a().state !== "ok" && "opacity-55")} /></Show>
            <Show when={a().state === "up"}><div class="absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-full bg-background/70"><div class="h-full rounded-full bg-foreground/70 transition-[width]" style={{ width: Math.round(a().pct * 100) + "%" }} /></div></Show>
            <Show when={a().state === "err"}><div class="absolute inset-0 flex items-center justify-center bg-sheet/55 text-ink"><CircleAlert class="size-4" /></div></Show>
            <button type="button" aria-label={tr("Remove ") + a().file.name} onClick={() => props.onRemove(a().id)}
              class="absolute top-1 right-1 flex size-5 cursor-pointer items-center justify-center rounded-full bg-foreground/65 text-background transition-colors hover:bg-foreground/85"><X class="size-3" /></button>
          </div>
        )}</For>
      </div>
    </Show>
  );
}

const pickImages = (list) => [...(list ?? [])].filter((f) => f && f.kind !== "string").map((f) => (typeof f.getAsFile === "function" ? f.getAsFile() : f)).filter((f) => f && /^image\//.test(f.type));

const SlashMenu = (props) => (
  <div ref={props.ref} id="slash-menu" role="listbox" aria-label={tr("Slash commands")} data-slash-menu onMouseDown={(e) => e.preventDefault()}
    class="absolute inset-x-0 bottom-full z-40 mb-2 max-h-60 overflow-y-auto overscroll-contain rounded-2xl bg-sheet p-1 shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)]">
    <For each={props.items}>{(item, i) => (
      <button type="button" role="option" tabindex="-1" id={"slash-" + i()} data-slash-item={item.name} aria-selected={i() === props.active ? "true" : "false"}
        onClick={() => props.onPick(item)} class={cn("flex min-h-11 w-full min-w-0 cursor-pointer flex-col justify-center rounded-xl px-2.5 py-1 text-left hover:bg-fill", i() === props.active && "bg-fill")}>
        <span class="flex max-w-full min-w-0 items-center gap-2">
          <span class="min-w-0 truncate font-mono text-[13px] font-[620] text-ink">/{item.name}</span>
          <Show when={item.source === "prompt"}><span data-slash-badge class="shrink-0 rounded-full px-1.5 text-[11px] leading-[16px] font-[560] text-ink-3 shadow-[inset_0_0_0_1px_var(--hair-2)]">{tr("Prompt")}</span></Show>
        </span>
        <Show when={item.description}><span class="max-w-full truncate text-[12px] text-ink-3">{item.label ? item.label + " · " : ""}{item.description.slice(0, 300)}</span></Show>
      </button>
    )}</For>
  </div>
);

function fitHeight(el, max) {
  const from = el.offsetHeight;
  el.style.transition = "none";
  el.style.height = "auto";
  const to = Math.min(el.scrollHeight, max);
  el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  if (!from || from === to) { el.style.height = to + "px"; return; }
  el.style.height = from + "px";
  void el.offsetHeight;
  el.style.transition = "";
  el.style.height = to + "px";
}

export const FocusRingIcon = (props) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class={cn("icon", props.class)}>
    <circle cx="12" cy="12" r="7" />
    <Show when={props.active}><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" /></Show>
  </svg>
);

export function Composer(props) {
  const label = () => props.label ?? tr("Ask Lead"), placeholder = () => props.placeholder ?? tr("Ask Lead…");
  const [text, setText] = createSignal(""), [atts, setAtts] = createSignal([]), [note, setNote] = createSignal("");
  const [stopping, setStopping] = createSignal(false), [stopNote, setStopNote] = createSignal("");
  let ta, pick, menu, caret = false;
  const [cursor, setCursor] = createSignal(0), [focused, setFocused] = createSignal(false), [dismissed, setDismissed] = createSignal(false);
  const [skills, setSkills] = createSignal({ repo: null, list: [] }), [active, setActive] = createSignal(0);
  const token = createMemo(() => (props.slashRepo && !props.disabled ? slashToken(text(), cursor()) : null));
  createEffect(() => (token() ? props.slashRepo : null), (repo) => { if (repo) loadSkills(repo).then((list) => setSkills({ repo, list }), () => setSkills((o) => (o.repo === repo ? o : { repo, list: [] }))); });
  const promptItems = createMemo(() => (props.prompts ?? []).map(promptItem));
  const matches = createMemo(() => {
    const t = token();
    return t && focused() && !dismissed() && skills().repo === props.slashRepo ? fuzzyMatchSkills([...promptItems(), ...skills().list], t.query) : [];
  });
  createEffect(() => token()?.query, () => { setActive(0); if (menu) menu.scrollTop = 0; });
  const current = () => Math.min(active(), matches().length - 1);
  const move = (by) => {
    const next = (current() + by + matches().length) % matches().length;
    setActive(next);
    menu?.children[next]?.scrollIntoView({ block: "nearest" });
  };
  const complete = (item) => {
    const t = slashToken(ta.value, ta.selectionStart);
    if (!t) return;
    const r = item.source === "prompt" ? expandPrompt(ta.value, t, item.description) : applySlashCompletion(ta.value, t, item.name);
    ta.value = r.text;
    ta.focus();
    ta.setSelectionRange(r.cursor, r.cursor);
    setText(r.text); setCursor(r.cursor); setDismissed(true);
  };
  const insert = (prompt) => {
    if (props.disabled) return;
    const next = appendPrompt(untrack(text), prompt);
    caret = true;
    setText(next); setCursor(next.length); setDismissed(true);
    ta?.focus();
  };
  const menuKey = (e) => {
    if (!matches().length || composing(e)) return false;
    if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(-1);
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) complete(matches()[current()]);
    else if (e.key === "Escape") { e.stopPropagation(); setDismissed(true); }
    else return false;
    e.preventDefault();
    return true;
  };
  const track = () => setCursor(ta.selectionStart);
  createEffect(text, () => {
    if (!ta) return;
    fitHeight(ta, COMPOSER_MAX_PX);
    if (caret) { caret = false; ta.setSelectionRange(ta.value.length, ta.value.length); }
  });
  createEffect(() => [props.quote, props.disabled], ([q, dis]) => {
    if (!q?.at || !q.text || dis) return;
    const cur = untrack(text), next = mergeQuoteTextKeepTail(cur, q.text);
    if (next !== cur) { caret = true; setText(next); }
    ta?.focus();
    if (next === cur) ta?.setSelectionRange(next.length, next.length);
    props.onQuoted?.();
  });
  onSettled(() => () => { for (const a of atts()) { a.ctl?.abort(); if (a.src) URL.revokeObjectURL(a.src); } });
  const upd = (id, p) => setAtts((l) => l.map((a) => (a.id === id ? { ...a, ...p } : a)));
  const addFiles = (files) => {
    if (!props.attach || props.disabled) return;
    const list = pickImages(files), room = ATTACH_MAX - atts().length;
    if (!list.length) return;
    setNote(list.length > room ? tr("Up to ") + ATTACH_MAX + tr(" images per message") : "");
    const added = list.slice(0, Math.max(0, room)).map((file) => {
      const id = "att-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), error = attachError(file);
      const a = { id, file, src: error ? null : URL.createObjectURL(file), state: error ? "err" : "up", pct: 0, error, ctl: error ? null : new AbortController() };
      if (!error) uploadImage(file, { signal: a.ctl.signal, onProgress: (pct) => upd(id, { pct }) })
        .then((r) => upd(id, { state: "ok", pct: 1, path: r.path, url: r.url, ctl: null }), (e) => { if (!e.aborted) upd(id, { state: "err", error: e.message, ctl: null }); });
      return a;
    });
    setAtts((l) => [...l, ...added]);
  };
  props.bind?.({ addFiles, insert, focus: () => ta?.focus() });
  const remove = (id) => setAtts((l) => l.filter((a) => { if (a.id !== id) return true; a.ctl?.abort(); if (a.src) URL.revokeObjectURL(a.src); return false; }));
  const ready = () => atts().filter((a) => a.state === "ok"), uploading = () => atts().some((a) => a.state === "up");
  const canSend = () => !props.disabled && !uploading() && Boolean(text().trim() || ready().length);
  const failedAtt = () => atts().find((a) => a.state === "err");
  const working = () => Boolean(props.working) && !props.disabled, drafted = () => Boolean(text().trim()) || atts().length > 0;
  let stopTimer = 0;
  createEffect(() => Boolean(props.working), (w) => { if (!w) { clearTimeout(stopTimer); setStopping(false); setStopNote(""); } });
  onSettled(() => () => clearTimeout(stopTimer));
  const stop = async () => {
    if (stopping() || !props.onStop) return;
    setStopping(true); setStopNote("");
    try {
      const resent = await props.onStop();
      clearTimeout(stopTimer);
      if (resent) setStopping(false);
      else stopTimer = setTimeout(() => setStopping(false), STOP_HOLD_MS);
    } catch (err) { setStopping(false); setStopNote(tr("Stop failed · ") + err.message); }
  };
  const submit = async () => {
    const t = text().trim();
    if (!canSend()) return;
    const kept = atts(), files = ready().map((a) => ({ path: a.path, url: a.url })), cited = props.anchor, out = cited ? formatQuotePayload(cited, t) : t;
    setText(""); setAtts([]); setNote(""); setStopNote(""); if (cited) props.onAnchor?.(null);
    props.onSent?.();
    const sent = props.attach ? props.onSend(out, files) : props.onSend(out);
    if (!(await sent)) { setText(t); setAtts(kept); if (cited) props.onAnchor?.(cited); return; }
    for (const a of kept) if (a.src) URL.revokeObjectURL(a.src);
  };
  return (
    <form class="relative mx-auto w-full max-w-[760px] min-w-0" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <Show when={matches().length}><SlashMenu ref={(el) => (menu = el)} items={matches()} active={current()} onPick={complete} /></Show>
      <div data-cbox class="min-w-0 rounded-2xl bg-fill transition-[background-color,box-shadow] duration-150 focus-within:bg-[var(--focus)] focus-within:shadow-[var(--shadow-focus)]">
        <Attachments items={atts()} onRemove={remove} />
        <Show when={props.anchor}>{(q) => <QuoteChip quote={q()} onClear={() => { props.onAnchor?.(null); ta?.focus(); }} />}</Show>
        <div class={cn("flex min-w-0 items-end gap-1 py-2 pr-2", props.attach || props.onPrompts ? "pl-1.5" : "pl-3")}>
          <Show when={props.attach}>
            <input ref={(el) => (pick = el)} type="file" accept="image/*" multiple hidden data-attach-input onChange={(e) => { addFiles(e.currentTarget.files); e.currentTarget.value = ""; }} />
            <button type="button" disabled={props.disabled} aria-label={tr("Attach images")} title={tr("Attach images · or paste / drop them")}
              onClick={() => pick?.click()} class="icon-btn size-8 rounded-full disabled:pointer-events-none disabled:opacity-40"><ImagePlus class="size-4" /></button>
          </Show>
          <Show when={props.onPrompts}>
            <button type="button" data-prompts-open aria-label={tr("Prompts")} title={tr("Prompts")} aria-haspopup="dialog" onClick={() => props.onPrompts()} class={cn("icon-btn size-8 rounded-full", props.attach && "-ml-1")}><PromptsIcon class="size-4" /></button>
          </Show>
          <textarea ref={(el) => (ta = el)} rows={1} value={text()} name="text" enterkeyhint="send" aria-label={label()} placeholder={placeholder()} disabled={props.disabled}
            data-composer title={tr("Enter to send · Shift+Enter for newline")}
            aria-controls={matches().length ? "slash-menu" : undefined} aria-activedescendant={matches().length ? "slash-" + current() : undefined}
            onInput={(e) => { setText(e.currentTarget.value); setDismissed(false); track(); }} onKeyUp={track} onClick={track} onSelect={track}
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            onPaste={(e) => { if (!props.attach) return; const imgs = pickImages(e.clipboardData?.files?.length ? e.clipboardData.files : e.clipboardData?.items); if (imgs.length) { e.preventDefault(); addFiles(imgs); } }}
            onKeyDown={(e) => { if (menuKey(e)) return; if (e.key === "Escape" && props.anchor && !text()) { e.preventDefault(); props.onAnchor?.(null); return; } if (e.key === "Enter" && !e.shiftKey && !composing(e)) { e.preventDefault(); submit(); } }}
            class="block max-h-[8.25rem] min-h-8 w-full min-w-0 flex-1 resize-none overflow-y-hidden bg-transparent px-1.5 py-[5px] text-[14px] leading-[22px] text-ink outline-none transition-[height] duration-150 ease-out placeholder:text-ink-3 disabled:cursor-not-allowed max-lg:text-[15px] motion-reduce:transition-none" />
          <Show when={working() && !drafted()} fallback={
            <button type="submit" disabled={!canSend()} aria-label={tr("Send")}
              class="flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-sheet text-ink shadow-[var(--shadow-chip)] transition-[background-color,color,box-shadow,opacity] hover:bg-fill-2 disabled:cursor-default disabled:bg-transparent disabled:text-ink-4 disabled:shadow-none max-lg:size-9"><ArrowUp class="size-4" /></button>
          }>
            <button type="button" data-stop aria-busy={stopping() ? "true" : "false"} disabled={stopping()} onClick={stop} title={tr("Stop the agent now")}
              class="inline-flex h-[30px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-ink pr-3 pl-2.5 text-[12px] font-[560] whitespace-nowrap text-sheet transition-opacity hover:opacity-88 disabled:cursor-default disabled:opacity-55 max-lg:h-9"><span aria-hidden="true" class="size-[7px] rounded-[1.5px] bg-current" />{stopping() ? tr("Stopping…") : tr("Stop")}</button>
          </Show>
        </div>
        <Show when={note() || stopNote() || failedAtt()}>
          <div role="alert" data-composer-note class="flex min-w-0 items-center gap-2 px-3.5 pb-2.5 text-[12px] text-ink-2"><span class="dot red" /><span class="min-w-0 truncate">{note() || stopNote() || failedAtt()?.error}</span></div>
        </Show>
      </div>
    </form>
  );
}

function Pics(props) {
  const shown = () => props.pics.slice(0, PICS_SHOWN), more = () => props.pics.length - shown().length;
  const h = () => (props.small ? "h-16 max-sm:h-14" : "h-36 max-sm:h-28");
  return (
    <div data-pics={props.pics.length} class={cn("flex max-w-full min-w-0 flex-wrap gap-1.5", props.align === "end" && "justify-end")}>
      <For each={shown()}>{(p, i) => (
        <button type="button" aria-label={tr("Open image ") + (i() + 1)} onClick={() => props.onOpen(props.pics, i())}
          class={cn("block max-w-full min-w-0 shrink cursor-zoom-in overflow-hidden rounded-xl bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring/40", h())}>
          <img src={p.url} alt="" loading="lazy" decoding="async" draggable={false} class="block h-full w-auto max-w-full object-cover"
            style={p.width > 0 && p.height > 0 ? { "aspect-ratio": p.width + " / " + p.height } : undefined} />
        </button>
      )}</For>
      <Show when={more() > 0}>
        <button type="button" aria-label={tr("Open ") + more() + tr(" more images")} onClick={() => props.onOpen(props.pics, PICS_SHOWN)}
          class={cn("flex aspect-square shrink-0 cursor-zoom-in items-center justify-center rounded-xl bg-muted text-[13px] text-muted-foreground hover:bg-hover", h())}>+{more()}</button>
      </Show>
    </div>
  );
}
function RowPics(props) {
  const pics = createMemo(() => picsOf(props.row)), n = () => imageCount(props.row);
  return (
    <Show when={pics().length} fallback={<Show when={n() > 0}><div data-images-label class={cn("text-xs text-dim", props.class)}>{imagesLabel(n())}</div></Show>}>
      <div class={props.class}><Pics pics={pics()} onOpen={props.onOpen} small={props.small} align={props.align} /></div>
    </Show>
  );
}

function Lightbox(props) {
  const [i, setI] = createSignal(props.box.i ?? 0);
  const n = () => props.box.pics.length, p = () => props.box.pics[i()];
  const go = (d) => setI((x) => Math.max(0, Math.min(n() - 1, x + d)));
  const NAV = "absolute top-1/2 flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/85 transition-colors hover:bg-white/20 disabled:pointer-events-none disabled:opacity-0 max-sm:hidden";
  return (
    <Modal open lightbox scrimClose label={n() > 1 ? tr("Image ") + (i() + 1) + " of " + n() : tr("Image")} onClose={() => props.onClose()} overlay="bg-black/85"
      onKey={(e) => { if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); } else if (e.key === "ArrowRight") { e.preventDefault(); go(1); } }}
      class="inset-0 flex items-center justify-center p-4 pt-14 pb-12 animate-in fade-in-0 duration-150">
      <Show when={p()}>
        <img src={p().view || p().url} alt="" class="max-h-full max-w-full rounded-lg object-contain shadow-[0_8px_40px_rgba(0,0,0,0.45)]" onClick={(e) => e.stopPropagation()} />
      </Show>
      <button type="button" aria-label={tr("Close")} onClick={() => props.onClose()} class="absolute top-3 right-3 flex size-9 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/85 transition-colors hover:bg-white/20 hover:text-white"><X class="size-4.5" /></button>
      <Show when={n() > 1}>
        <button type="button" aria-label={tr("Previous image")} disabled={i() === 0} onClick={() => go(-1)} class={cn(NAV, "left-3")}><ChevronLeft class="size-4.5" /></button>
        <button type="button" aria-label={tr("Next image")} disabled={i() === n() - 1} onClick={() => go(1)} class={cn(NAV, "right-3")}><ChevronRight class="size-4.5" /></button>
        <div class="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-3 font-mono text-xs tabular-nums text-white/70">
          <button type="button" aria-label={tr("Previous image")} disabled={i() === 0} onClick={() => go(-1)} class="cursor-pointer px-2 disabled:opacity-30 sm:hidden"><ChevronLeft class="size-4" /></button>
          {i() + 1} / {n()}
          <button type="button" aria-label={tr("Next image")} disabled={i() === n() - 1} onClick={() => go(1)} class="cursor-pointer px-2 disabled:opacity-30 sm:hidden"><ChevronRight class="size-4" /></button>
        </div>
      </Show>
    </Modal>
  );
}

function Quiet(props) {
  const [open, setOpen] = createSignal(false);
  return (
    <div data-quiet={props.q.id} class="-my-3 flex min-w-0 flex-col items-start gap-1">
      <button type="button" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}
        class="-ml-1.5 inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-[12px] text-ink-3 transition-colors hover:bg-soft hover:text-ink">
        <ChevronRight class={cn("size-3 shrink-0 text-ink-4 transition-transform", open() && "rotate-90")} /><span class="min-w-0 truncate">{quietText(props.q)}</span>
      </button>
      <Show when={open()}>
        <ul data-quiet-detail class="flex min-w-0 flex-col gap-0.5 pl-4 text-[12px] leading-relaxed text-ink-3">
          <For each={quietDetail(props.q)}>{(l) => <li class="min-w-0 break-words">{l}</li>}</For>
          <Show when={props.q.label}><li class="min-w-0 break-words">{props.q.label}</li></Show>
        </ul>
      </Show>
      <RowPics row={props.q} onOpen={props.onOpen} small class="max-w-full min-w-0" />
    </div>
  );
}

function Synced(props) {
  const [open, setOpen] = createSignal(false);
  const count = () => props.items.reduce((n, l) => n + Number(/^\+(\d+) more/.exec(l)?.[1] ?? 1), 0);
  return (
    <div data-synced class="flex max-w-[82%] min-w-0 flex-col items-end gap-0.5">
      <button type="button" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}
        class="inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg pl-1.5 text-[12px] text-ink-3 transition-colors hover:bg-soft hover:text-ink">
        <ChevronRight class={cn("size-3 shrink-0 text-ink-4 transition-transform", open() && "rotate-90")} /><span class="min-w-0 truncate">{tr("Synced")}{" "}{count()}{" "}{tr("background update")}{count() === 1 ? "" : "s"}</span>
      </button>
      <Show when={open()}>
        <ul data-synced-detail class="flex max-w-full min-w-0 flex-col items-end gap-0.5 text-[12px] leading-relaxed text-ink-3">
          <For each={props.items}>{(l) => <li class="max-w-full min-w-0 break-words [overflow-wrap:anywhere]">{l}</li>}</For>
        </ul>
      </Show>
    </div>
  );
}

function Human(props) {
  const turn = createMemo(() => splitDeltaDigest(props.text));
  const items = () => (turn().items.length ? turn().items : (props.synced ?? []).map((u) => [u.thread, u.kind, u.sha?.slice(0, 7)].filter(Boolean).join(" ")));
  const shown = createMemo(() => {
    const pics = props.row ? picsOf(props.row) : [], body = turn().body;
    return pics.some((p) => p.paste) ? withoutPaths(body, pics.filter((p) => p.paste).map((p) => p.file)) : body;
  });
  const quotable = () => Boolean(props.onQuote && !props.pending);
  return (
    <div data-row="user" data-pending={props.pending ? "true" : undefined} data-failed={props.failed ? "true" : undefined}
      class={cn("group/msg relative flex min-w-0 flex-col items-end gap-1.5 transition-opacity duration-300", props.pending && !props.failed && "opacity-70", props.pending && "animate-in fade-in-0 slide-in-from-bottom-1 duration-200")}>
      <Show when={props.row}><RowPics row={props.row} onOpen={props.onOpen} align="end" class="flex max-w-[82%] min-w-0 justify-end" /></Show>
      <Show when={items().length}><Synced items={items()} /></Show>
      <Show when={shown()}>
        <div data-quotable={quotable() ? "" : undefined} class={cn("max-w-[82%] min-w-0 rounded-[18px_18px_6px_18px] bg-bubble px-[15px] py-[9px] text-[14px] leading-[1.6] text-ink whitespace-pre-wrap break-words [overflow-wrap:anywhere]", props.failed && "shadow-[inset_0_0_0_1.25px_var(--hair-2)]")}>{shown()}</div>
      </Show>
      <Show when={props.failed}>
        <div data-send-failed role="alert" class="flex max-w-[82%] min-w-0 items-center gap-1.5 text-[12px] text-ink-2">
          <span class="dot red" /><span class="min-w-0 truncate" title={props.error}>{props.unconfirmed ? tr("Not confirmed") : tr("Not delivered")}{props.error ? " · " + props.error : ""}</span>
          <button type="button" data-retry onClick={() => props.onRetry?.()} class="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-soft px-2 font-[560] text-ink transition-colors hover:bg-soft-2 max-lg:h-8"><RotateCw class="size-3" />{tr("Retry")}</button>
          <button type="button" aria-label={tr("Discard message")} onClick={() => props.onDiscard?.()} class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dim transition-colors hover:bg-muted hover:text-foreground max-lg:size-8"><X class="size-3" /></button>
        </div>
      </Show>
      <Show when={quotable()}><QuoteBtn id={props.qid} onQuote={() => props.onQuote(shown())} /></Show>
    </div>
  );
}

const MULTI_BOX = "radio rounded-[4px]!";
function LeadCard(props) {
  const orch = props.orch, c = () => props.card ?? null, q = () => c()?.question ?? props.row?.question ?? { questions: [] };
  const request = createMemo(() => c()?.request ?? rowRequest(props.row) ?? "");
  const qs = () => q().questions ?? [], count = () => qs().length;
  const [picks, setPicks] = createSignal({}), [others, setOthers] = createSignal({}), [step, setStep] = createSignal(0);
  let shown = request();
  createEffect(request, (rq) => { if (rq === shown) return; shown = rq; setPicks({}); setOthers({}); setStep(0); });
  const at = () => Math.min(step(), Math.max(0, count() - 1));
  const live = () => c()?.kind === "question";
  const sent = () => Boolean(orch.cardSent[request()]) || c()?.answered === true;
  const off = () => !live() || orch.cardBusy || sent();
  const asks = () => { const x = c(), one = x?.kind === "question" ? x.question?.questions?.[0] : null; return one ? { text: one.command, params: one.params } : { text: x?.locked ? "" : x?.command, params: x?.params }; };
  const [part, setPart] = createSignal({ request: null, page: 0, saw: false });
  const read = () => { const pages = asks().text ? commandPages(asks().text, { cols: 64, rows: 16 }, tr) : [], p = part().request === c()?.request ? part() : { page: 0, saw: false }; return { pages, page: p.page, all: pages.length < 2 || p.saw }; };
  const turn = (by) => { const r = read(), page = r.page + by; setPart({ request: c()?.request, page, saw: r.all || page >= r.pages.length - 1 }); };
  const mayAnswer = () => { const one = c()?.question?.questions?.[0]; return !one?.command || read().all || picks()[0]?.[0] === one.options.length - 1; };
  const Command = () => (
    <>
      <Show when={read().pages.length}>
        <div class="code-box mt-2.5">
          <pre data-lead-command class="min-w-0 rounded-[10px] bg-fill py-2 pr-10 pl-3 font-mono text-[12px] leading-[1.6] whitespace-pre-wrap break-all text-ink">{read().pages[read().page]}</pre>
          <CopyButton what="command" text={() => asks().text} />
        </div>
        <Show when={read().pages.length > 1}>
          <div data-lead-parts class="mt-1.5 flex items-center gap-2 text-[12.5px] text-ink-3">
            <span class="min-w-0 flex-1">{tr("Part {0} of {1}", read().page + 1, read().pages.length) + (read().all ? "" : " \u00b7 " + tr("Read to the end before you allow it"))}</span>
            <Show when={read().page > 0}><button type="button" class="btn-soft h-8! px-3!" onClick={() => turn(-1)}>{tr("Previous part")}</button></Show>
            <Show when={read().page < read().pages.length - 1}><button type="button" data-lead-next class="btn-soft h-8! px-3!" onClick={() => turn(1)}>{tr("Next part")}</button></Show>
          </div>
        </Show>
      </Show>
      <Show when={asks().params?.length}><div data-lead-params class="mt-1.5 text-[12.5px] leading-[1.55] break-words text-ink-2"><For each={paramLines(asks().params, tr)}>{(l) => <div>{l}</div>}</For></div></Show>
    </>
  );
  const ready = () => live() && !c().blocked && !(c().unread > 0) && Boolean(answersFor(q(), picks(), others())) && mayAnswer();
  const last = () => at() >= count() - 1;
  createEffect(() => [live() ? request() : "", live() ? draftFor(q(), picks(), others()) : null], ([req, d]) => { if (req) orch.setDraft(req, d); });
  const pick = (qi, oi) => {
    if (off()) return;
    const next = pickIn(q(), picks(), qi, oi);
    setPicks(next);
    if (!qs()[qi]?.multi && next[qi]?.length && qi < count() - 1) setStep(qi + 1);
  };
  const submit = () => { const a = answersFor(q(), picks(), others()); if (a && ready() && !orch.cardBusy) orch.answerCard(a); };
  const enter = (e) => {
    if (e.key !== "Enter" || e.shiftKey || composing(e)) return;
    e.preventDefault();
    if (!last()) { if (answeredAt(picks(), others(), at())) setStep(at() + 1); } else submit();
  };
  const kick = (label, extra) => (
    <div class="kick"><span class="dot red" /><b>{label}</b><Show when={extra}><span class="sep">·</span><span class="min-w-0 truncate">{extra}</span></Show></div>
  );
  const note = () => orch.cardNote || (!c() && orch.cardRead && orch.cardError ? tr("Could not read the card · ") + orch.cardError : "");
  const Note = () => (
    <Show when={note()}>
      <div data-lead-note role="alert" class="mt-2 flex min-w-0 items-start gap-2 text-[12.5px] leading-[1.55] text-ink-2"><span class="dot red mt-[6px]" /><span class="min-w-0 break-words [overflow-wrap:anywhere]">{note()}</span></div>
    </Show>
  );
  return (
    <Switch>
      <Match when={c()?.kind === "approval"}>
        <article data-lead-card="approval" data-request={request()} class="card animate-in fade-in-0 duration-200">
          {kick(tr("Approval"), c().tool && c().title !== c().tool ? c().tool : null)}
          <h3 class="card-title">{c().locked ? tr(c().title) : c().title || (c().tool ? c().tool + tr(" wants to run") : tr("Approval needed"))}</h3>
          <Command />
          <div class="mt-3 mb-1 flex min-w-0 flex-wrap items-center gap-2">
            <Show when={sent()}><span data-lead-sent class="min-w-0 text-[12.5px] text-ink-3">{tr("Answer sent. Waiting for the agent.")}</span></Show>
            <div class="ml-auto flex shrink-0 items-center gap-2">
              <Show when={!c().locked || c().deny}><button type="button" data-lead-deny class="btn-soft h-8! px-3.5! disabled:pointer-events-none disabled:opacity-45" disabled={orch.cardBusy || sent()} onClick={() => orch.approveCard(false)}>{tr("Deny")}</button></Show>
              <Show when={!c().locked}><button type="button" data-lead-allow class="confirm ml-0!" disabled={orch.cardBusy || sent() || !read().all} onClick={() => read().all && orch.approveCard(true)}>{orch.cardBusy ? tr("Sending…") : tr("Allow once")}</button></Show>
            </div>
          </div>
          <Note />
        </article>
      </Match>
      <Match when={count() > 0 || Boolean(c())}>
        <article data-lead-card="question" data-request={request()} data-live={live() ? "true" : undefined} class="card animate-in fade-in-0 duration-200">
          {kick(tr("Needs input"), count() > 1 ? tr("Question ") + (at() + 1) + " of " + count() + (c()?.unread > 0 ? " · " + c().unread + " more" : "") : null)}
          <Show when={count() > 1}>
            <div class="absolute top-[18px] right-5 flex items-center gap-1.5">
              <For each={qs()}>{(_x, i) => (
                <button type="button" data-lead-dot={i()} aria-label={tr("Question ") + (i() + 1)} aria-current={i() === at() ? "step" : undefined} onClick={() => setStep(i())}
                  class={cn("size-[7px] cursor-pointer rounded-full transition-colors after:absolute after:-inset-1", i() === at() ? "bg-ink" : answeredAt(picks(), others(), i()) ? "bg-ink-3" : "bg-ink-4/60")} />
              )}</For>
            </div>
          </Show>
          <Show when={qs()[at()]} fallback={<h3 class="card-title">{c() ? tr("The agent waits in the terminal") : tr("The agent asks")}</h3>}>{(qq) => (
            <>
              <Show when={qq().header}><div class="mt-0.5 text-[12px] font-[560] text-ink-3">{qq().header}</div></Show>
              <h3 data-lead-question class="card-title">{qq().text || tr("(no question text)")}</h3>
              <Show when={live() && qq().command}><Command /></Show>
              <div data-lead-options role={qq().multi ? "group" : "radiogroup"} aria-label={tr("Options")} class="opts mt-2!">
                <For each={qq().options ?? []}>{(o, oi) => {
                  const on = () => (picks()[at()] ?? []).includes(oi()) && (Boolean(qq().multi) || q().agent !== "claude" || !String(others()[at()] ?? "").trim());
                  return (
                    <button type="button" role={qq().multi ? "checkbox" : "radio"} aria-checked={on() ? "true" : "false"} data-lead-option={at() + "-" + oi()} disabled={off()}
                      onClick={() => pick(at(), oi())} class="opt">
                      <span class={qq().multi ? MULTI_BOX : "radio"} aria-hidden="true" />
                      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span class="opt-text"><span class="opt-lbl">{choiceText(o.label, qq().command) || tr("Option ") + (oi() + 1)}</span><Show when={o.recommended}><span class="opt-tag">{tr("Recommended")}</span></Show></span>
                        <Show when={o.detail}><span class="text-[12px] leading-[1.5] text-ink-3">{o.detail}</span></Show>
                      </span>
                    </button>
                  );
                }}</For>
              </div>
              <Show when={live() && !sent() && qq().own !== false}>
                <div class="reply mt-1!">
                  <input data-lead-other value={others()[at()] ?? ""} placeholder={tr("Or type your own answer")} aria-label={tr("Your own answer")} enterkeyhint={last() ? "send" : "next"} disabled={off()}
                    onInput={(e) => setOthers((o) => ({ ...o, [at()]: e.currentTarget.value }))} onKeyDown={enter} />
                </div>
              </Show>
            </>
          )}</Show>
          <Show when={live() && c().blocked && !(c().unread > 0)}>
            <div data-lead-blocked class="mt-2 min-w-0 text-[12.5px] leading-[1.55] break-words text-ink-2">{sayAsked(c().blocked, tr)}</div>
          </Show>
          <div class="mt-2.5 mb-1 flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <Switch fallback={<span class="min-w-0 text-[12.5px] text-ink-3">{orch.cardRead || orch.cardError ? tr("Answer in the agent's terminal.") : tr("Reading the picker…")}</span>}>
              <Match when={sent()}><span data-lead-sent class="min-w-0 text-[12.5px] text-ink-3">{tr("Answer sent. Waiting for the agent.")}</span></Match>
              <Match when={live() && c().unread > 0}>
                <span class="min-w-0 text-[12.5px] text-ink-3">{c().unread}{" "}{tr("more question")}{c().unread === 1 ? " follows" : "s follow"}{tr(". Read them all, then answer here.")}</span>
                <button type="button" data-lead-all class="confirm" disabled={orch.cardBusy} onClick={() => orch.showAll()}>{orch.cardBusy ? tr("Reading…") : tr("Show all ") + (count() + c().unread)}</button>
              </Match>
              <Match when={live()}>
                <div class="ml-auto flex shrink-0 items-center gap-2">
                  <Show when={at() > 0}><button type="button" data-lead-back class="btn-soft h-8! px-3.5!" onClick={() => setStep(at() - 1)}>{tr("Back")}</button></Show>
                  <Show when={last()} fallback={<button type="button" data-lead-next class="confirm ml-0!" disabled={!answeredAt(picks(), others(), at())} onClick={() => setStep(at() + 1)}>{tr("Next")}</button>}>
                    <button type="button" data-lead-send class="confirm ml-0!" disabled={!ready() || orch.cardBusy} onClick={submit}>{orch.cardBusy ? tr("Sending…") : tr("Send answer")}</button>
                  </Show>
                </div>
              </Match>
            </Switch>
          </div>
          <Note />
        </article>
      </Match>
      <Match when={note()}>
        <article data-lead-card="note" class="card">{kick(tr("Needs input"))}<h3 class="card-title">{tr("The agent waits in the terminal")}</h3><Note /></article>
      </Match>
    </Switch>
  );
}

function CardRow(props) {
  const r = () => props.r, pending = () => isPending(r());
  const sent = () => Boolean(props.orch.cardSent[rowRequest(r())]);
  return (
    <Switch>
      <Match when={pending() && Boolean(props.card || (r().k === "question" && !sent()))}>
        <div data-row={r().k} data-state="pending" class="min-w-0"><LeadCard orch={props.orch} card={props.card} row={r()} /></div>
      </Match>
      <Match when={pending()}>
        <div data-row={r().k} data-state={sent() ? "sent" : "pending"} class="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-3">
          <span class={cn("dot", !sent() && [LED_COLOR.working, "pulse"])} /><span class="min-w-0 truncate">{sent() ? tr("Answer sent · waiting for the agent") : tr("Running · ") + permLine(r()).title}</span>
        </div>
      </Match>
      <Match when={r().k === "question"}>
        <div data-row="question" data-state={rowState(r()) ?? "settled"} class="flex min-w-0 items-start gap-2 text-[12.5px] leading-[1.55] text-ink-3">
          <Check class="mt-[3px] size-3.5 shrink-0 text-ink-4" />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <For each={questionSummary(r())}>{(x) => (
              <div data-answered class="min-w-0 break-words [overflow-wrap:anywhere]"><span>{x.text}</span> <span class="text-ink-4">→</span> <span class="font-[560] text-ink-2">{x.answer || "—"}</span></div>
            )}</For>
          </div>
        </div>
      </Match>
      <Match when={true}>
        <div data-row="perm" data-state={rowState(r()) ?? "settled"} class="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-3" title={permLine(r()).command || undefined}>
          <Check class="size-3.5 shrink-0 text-ink-4" /><span class="min-w-0 truncate">{permLine(r()).title}<Show when={permLine(r()).command}><span class="font-mono text-[11.5px] text-ink-4"> · {permLine(r()).command}</span></Show></span>
          <Show when={permLine(r()).command}><CopyButton what="command" text={() => permLine(r()).command} /></Show>
        </div>
      </Match>
    </Switch>
  );
}

function OrchRow(props) {
  const r = () => props.r;
  return (
    <Switch fallback={<Show when={r().text}><div data-row={r().k} class="text-[12px] text-ink-3 break-words">{r().text}</div></Show>}>
      <Match when={r().k === "user"}>
        <Human text={r().text} pending={r().pending} failed={r().failed} unconfirmed={r().unconfirmed} error={r().error} synced={r().synced} row={r()} onOpen={props.onOpen} qid={r().id}
          onQuote={(shown) => props.onQuote(messageQuote(shown, r().ts, imageCount(r())))} onRetry={() => props.onRetry(r().id)} onDiscard={() => props.onDiscard(r().id)} />
      </Match>
      <Match when={r().k === "assistant"}>
        <div data-row="assistant"><Assistant qid={r().id} onQuote={() => props.onQuote(messageQuote(r().text, r().ts, imageCount(r())))}><Markdown text={r().text} /><RowPics row={r()} onOpen={props.onOpen} class="mt-2.5 min-w-0" /></Assistant></div>
      </Match>
      <Match when={r().k === "quiet"}><Quiet q={r()} onOpen={props.onOpen} /></Match>
      <Match when={r().k === "footer"}><div data-row="footer" class="-mt-5 text-[12px] tabular-nums text-ink-3">{sayRow(r().text)}</div></Match>
      <Match when={r().k === "tools" || r().k === "tool" || r().k === "tool_group"}><RowPics row={r()} onOpen={props.onOpen} small class="min-w-0" /></Match>
      <Match when={isCardRow(r())}><CardRow r={r()} orch={props.orch} card={props.card} /></Match>
    </Switch>
  );
}

const Hello = (props) => (
  <div class="flex flex-col items-center gap-2.5 py-20 text-center">
    <div class="flex size-10 items-center justify-center rounded-full bg-fill"><MessagesSquare class="size-4.5 text-ink-3" /></div>
    <div class="text-[14px] font-[600] text-ink">{props.title}</div>
    <p class="max-w-xs text-[12.5px] leading-relaxed text-ink-3">{props.hint}</p>
  </div>
);

const PILL_W = 84, PILL_H = 28;
function pillFor(section, viewport) {
  const sel = document.getSelection(), text = sel?.toString() ?? "";
  if (!section || !viewport || !sel || sel.isCollapsed || !sel.rangeCount || !text.trim()) return null;
  const owner = (n) => (n?.nodeType === 1 ? n : n?.parentElement)?.closest?.("[data-quotable]");
  const msg = owner(sel.anchorNode);
  if (!msg || msg !== owner(sel.focusNode) || !section.contains(msg)) return null;
  const r = sel.getRangeAt(0).getBoundingClientRect(), box = section.getBoundingClientRect(), vp = viewport.getBoundingClientRect();
  if (r.bottom < vp.top || r.top > vp.bottom) return null;
  const left = Math.max(8, Math.min(r.left + r.width / 2 - box.left - PILL_W / 2, box.width - PILL_W - 8));
  const below = Math.min(r.bottom, vp.bottom - PILL_H - 8) - box.top + 8, above = r.top - box.top - PILL_H - 8;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  return { text, left, top: coarse || above < vp.top - box.top ? below : above };
}

export function Chat(props) {
  const chat = props.chat, orch = props.orch;
  const [ask, setAsk] = createSignal(null), [box, setBox] = createSignal(null), [drag, setDrag] = createSignal(false);
  const [anchor, setAnchor] = createSignal(null), [pill, setPill] = createSignal(null);
  const prompts = createPrompts(), [library, setLibrary] = createSignal(false);
  let section, viewEl, composer;
  const mode = createMemo(() => chatMode(orch)), herdr = () => mode() === "herdr";
  const off = () => !chat.repo || mode() === "loading", send = (...a) => (herdr() ? orch.send(...a) : chat.send(...a));
  const usePrompt = (p) => { if (!p.autoSend) return composer?.insert(p.text); scroller.toBottom(); send(p.text.trim()); };
  const orchName = createMemo(() => orchNames(orch.list));
  const kind = createMemo(() => (herdr() ? sharedKind(orch.list) : tr("Lead")));
  const plain = () => herdr() && Boolean(orch.live) && !orch.live.orch, title = () => orchName()[orch.terminal] ?? orchKind(orch.live);
  const scroller = createScroller(() => "chat:" + (chat.repo || "") + ":" + (herdr() ? orch.terminal : mode()), { bottom: true });
  const cite = (q) => { if (!q) return; setAnchor(q); setPill(null); composer?.focus(); };
  createEffect(() => [mode(), orch.terminal, chat.repo], () => { setAnchor(null); setPill(null); }, { defer: true });
  onSettled(() => {
    let raf = 0;
    const measure = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setPill(pillFor(section, viewEl))); };
    document.addEventListener("selectionchange", measure);
    viewEl?.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => { cancelAnimationFrame(raf); document.removeEventListener("selectionchange", measure); viewEl?.removeEventListener("scroll", measure); window.removeEventListener("resize", measure); };
  });
  const names = createMemo(() => [...new Set([...props.repos.map((r) => r.repo), chat.repo].filter(Boolean))]);
  const rows = createMemo(() => (herdr() ? withPending(orch.rows, orch.pending) : []));
  const visibleRows = createMemo(() => (props.focus ? rows().filter((r) => !r.bg) : rows()));
  const hiddenCount = createMemo(() => rows().length - visibleRows().length);
  const cardRow = createMemo(() => cardRowId(visibleRows(), orch.card));
  const cardHost = createMemo(() => cardRow() ?? (orch.card ? null : visibleRows().filter((r) => r.k === "question" && isPending(r)).at(-1)?.id ?? null));
  const stale = () => herdr() && orchStale(orch, rows().length);
  const link = createMemo(() => {
    if (stale()) return ORCH_STALE;
    const st = leadState({ mode: mode(), status: orch.status, waiting: chat.waiting, link: chat.link }), working = st.tone === "working";
    const at = mode() === "loading" ? "connecting" : chat.link, joining = !herdr() && !working && at === "connecting";
    return [cn(LED_COLOR[st.tone], (working || joining) && "pulse"), herdr() ? tr(st.label) : working ? tr("Thinking") : LINK_WORD[at] ?? LINK_WORD.idle];
  });
  const note = () => (herdr() ? orchNote(orch, rows().length) : mode() === "local" ? chat.note : "");
  const canAttach = () => herdr() && Boolean(chat.repo);
  const openPics = (pics, i) => setBox({ pics, i, at: Date.now() });
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes(tr("Files"));
  const onDragOver = (e) => { if (!canAttach() || !hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; if (!drag()) setDrag(true); };
  const onDragLeave = (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); };
  const onDrop = (e) => { if (!canAttach() || !hasFiles(e)) return; e.preventDefault(); setDrag(false); composer?.addFiles(e.dataTransfer.files); };
  const lost = createMemo(() => stale() || (mode() === "local" && chat.link === "error"));
  const bar = createMemo(() => !props.phone || lost() || (herdr() ? orch.list.length > 1 : mode() === "local" && Boolean(chat.repo)));
  const faceOf = (t) => bareName(orchName()[t] ?? "", kind());

  return (
    <section ref={(el) => (section = el)} aria-label={tr("Lead chat")} data-chat-mode={mode()} data-orch={herdr() ? orch.terminal : undefined}
      onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop} class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
      <Show when={drag()}><div data-dropzone class="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl bg-sheet/85 text-[13px] text-ink-2 shadow-[inset_0_0_0_1.25px_var(--hair-2)] backdrop-blur-[1px]"><ImagePlus class="mr-2 size-4" />{tr("Drop images to attach")}</div></Show>
      <Show when={bar()}>
        <div data-chat-bar class="flex h-13 min-w-0 shrink-0 items-center gap-1 overflow-x-hidden px-3 lg:px-4">
          {props.lead}
          <Show when={props.picker}>
            <Select label={tr("Project")} value={chat.repo} onChange={(v) => chat.pick(v)} placeholder={tr("Pick a project")} options={names().map((n) => ({ value: n, label: props.label?.(n) ?? n }))}
              class="h-8 max-w-[40%] min-w-0 shrink bg-transparent px-2 text-[13.5px] font-[560] text-ink hover:bg-soft" />
            <span aria-hidden="true" class="shrink-0 text-ink-4">/</span>
          </Show>
          <Show when={kind()}>{(k) => <span data-chat-kind class="shrink-0 px-1 text-[13px] font-[620] tracking-[0.03em] text-ink max-sm:hidden">{k()}</span>}</Show>
          <div class="ml-1 flex min-w-0 flex-1 items-center justify-end gap-2.5">
            <Switch>
              <Match when={herdr()}>
                <div data-orch-lane class={cn("no-scrollbar flex min-w-0 flex-1 overflow-x-auto overscroll-x-contain", !lost() && "max-sm:-mr-3 max-sm:pr-3")}>
                  <div role="radiogroup" aria-label={tr("Live agents")} class="seg mr-auto shrink-0 whitespace-nowrap">
                    <For each={orch.list} keyed={(o) => o.terminal}>{(o) => (
                      <button type="button" role="radio" aria-checked={orch.terminal === o().terminal ? "true" : "false"} data-orch-pick={o().terminal}
                        title={(o().custom_name ? o().custom_name + " · " + orchAgent(o().agent) + " · " + o().terminal : o().name || o().terminal) + (o().cwd ? " · " + o().cwd : "") + (o().guarded ? " · guarded" : "")}
                        aria-label={orchName()[o().terminal]} onClick={() => orch.select(o().terminal)} class="seg-btn">{faceOf(o().terminal)}</button>
                    )}</For>
                  </div>
                </div>
              </Match>
              <Match when={mode() === "local"}>
                <div role="radiogroup" aria-label={tr("Lead agent")} class="seg mr-auto shrink-0">
                  <For each={AGENTS}>{(a) => (
                    <button type="button" role="radio" aria-checked={chat.agent === a ? "true" : "false"} disabled={!chat.repo}
                      onClick={() => a !== chat.agent && setAsk({ title: tr("Switch to ") + a + "?", description: tr("Clears the current ") + chat.repo + tr(" chat and starts a new ") + a + tr(" session."), run: () => chat.reset(a) })}
                      class="seg-btn disabled:cursor-not-allowed">{a}</button>
                  )}</For>
                </div>
              </Match>
            </Switch>
            <span data-chat-status class={cn("shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-[560] text-ink-2 sm:inline-flex", lost() ? "inline-flex" : "hidden")}
              title={stale() ? "Herdr " + orch.terminal + " · retrying · " + orch.error : herdr() ? "Herdr " + orch.terminal + " · " + (orch.status ?? "live") : chat.link}>
              <span class={cn("dot", link()[0])} /><span>{link()[1]}</span>
            </span>
            <Show when={!props.phone && herdr() && props.onToggleFocus}>
              <button type="button" data-chat-focus-toggle aria-pressed={props.focus ? "true" : "false"}
                aria-label={props.focus ? tr("Focus on · show all") : tr("Focus: hide background updates")}
                title={props.focus ? tr("Focus on · show all") : tr("Focus: hide background updates")}
                onClick={() => props.onToggleFocus()}
                class={cn(
                  "hidden h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[560] whitespace-nowrap outline-none transition-[background-color,color,opacity] focus-visible:ring-2 focus-visible:ring-ring/40 lg:inline-flex",
                  props.focus ? "bg-ink text-sheet hover:opacity-88" : "bg-soft text-ink-2 hover:bg-soft-2 hover:text-ink"
                )}>
                <FocusRingIcon active={props.focus} class="size-3.5 shrink-0" />
                <span>{tr("Focus")}</span>
                <Show when={props.focus && hiddenCount() > 0}>
                  <span data-focus-hidden class="font-mono text-[11px] leading-none font-[600] tabular-nums">{hiddenCount()}</span>
                </Show>
              </button>
            </Show>
            <Show when={mode() === "local"}>
              <Button variant="ghost" size="xs" disabled={!chat.repo} class="h-7.5 shrink-0 rounded-lg px-2.5 whitespace-nowrap max-lg:h-9"
                onClick={() => setAsk({ title: tr("New session?"), description: tr("Clears the ") + chat.repo + tr(" chat and starts a new session."), run: () => chat.reset() })}>
                <SquarePen class="size-3.5" /><span class="max-sm:sr-only">{tr("New")}</span>
              </Button>
            </Show>
          </div>
        </div>
      </Show>

      <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <ScrollArea ref={(el) => { viewEl = el; scroller.viewport(el); }} class="fade-y min-h-0 min-w-0 flex-1">
          <div ref={(el) => scroller.content(el)} class="mx-auto flex w-full max-w-[760px] min-w-0 flex-col gap-7 overflow-x-hidden px-5 pt-4 pb-6 lg:px-8">
            <Switch fallback={
              <>
                <Show when={!chat.msgs.length && !chat.draft && !chat.waiting}>
                  <Hello title={chat.repo ? <>{tr("Lead ·")}{" "}<span class={(props.label?.(chat.repo) ?? chat.repo) === chat.repo ? "font-mono" : undefined}>{props.label?.(chat.repo) ?? chat.repo}</span></> : tr("Pick a project to start")} hint={tr("Just you and the Lead here. Worker evidence reaches it in the background.")} />
                </Show>
                <For each={chat.msgs}>{(m, i) => (
                  <Show when={m.role === "human"} fallback={<div data-row="assistant"><Assistant qid={"m" + i()} onQuote={() => cite(messageQuote(m.text, m.ts))}><Markdown text={m.text} /></Assistant></div>}>
                    <Human text={m.text} qid={"m" + i()} onQuote={(shown) => cite(messageQuote(shown, m.ts))} />
                  </Show>
                )}</For>
                <Show when={chat.draft} fallback={
                  <Show when={chat.waiting}>
                    <Assistant>
                      <div class="flex h-6 items-center gap-2 text-[13px] text-ink-3">
                        <span class="font-mono text-xs">{chat.agent}</span> thinking
                        <span class="inline-flex gap-1"><For each={[0, 1, 2]}>{(d) => <span class="size-1 animate-bounce rounded-full bg-ink-3" style={{ "animation-delay": d * 150 + "ms" }} />}</For></span>
                      </div>
                    </Assistant>
                  </Show>
                }><Assistant><Markdown text={chat.draft} class="md-stream" /></Assistant></Show>
              </>
            }>
              <Match when={herdr()}>
                <Show when={!rows().length && (orch.fed || orch.error)}>
                  <Hello title={<>{orchKind(orch.live)} <Show when={orch.live?.custom_name} fallback={<>· <span class="font-mono">{orchAgent(orch.live?.agent)}</span></>}>{(n) => n()}</Show></>} hint={(plain() ? tr("A session") : tr("The Lead")) + tr(" live in Herdr. Same conversation as on the desk; what you send goes straight to it.")} />
                </Show>
                <Show when={!rows().length && !orch.fed && !orch.error}><div class="flex h-24 items-center justify-center text-xs text-dim">{tr("Reading")}{" "}{orchKind(orch.live)}…</div></Show>
                <Show when={rows().length > 0 && visibleRows().length === 0}>
                  <div data-focus-empty class="flex items-center justify-center gap-2 py-12 text-[12.5px] whitespace-nowrap text-ink-3">
                    <span>{tr("Only background updates here")}</span>
                    <button type="button" data-focus-show-all onClick={() => props.onShowAll?.()}
                      class="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full bg-soft px-2.5 text-[12px] font-[560] text-ink transition-colors hover:bg-soft-2 max-lg:h-8">{tr("Show all")}</button>
                  </div>
                </Show>
                <For each={visibleRows()} keyed={(r) => r.id}>{(r) => <OrchRow r={r()} orch={orch} card={cardRow() === r().id ? orch.card : null} onOpen={openPics} onQuote={cite} onRetry={(id) => { scroller.toBottom(); orch.retry(id); }} onDiscard={(id) => orch.discard(id)} />}</For>
                <Show when={!cardHost() && (orch.card || orch.cardNote)}><div data-lead-standalone class="min-w-0"><LeadCard orch={orch} card={orch.card} /></div></Show>
                <Show when={!orch.card && orch.status === "error"}><div data-lead-failed class="min-w-0 text-[12.5px] text-ink-3">{tr(LAST_FAILED)}</div></Show>
              </Match>
              <Match when={mode() === "loading"}><div class="flex h-24 items-center justify-center text-xs text-dim">{tr("Looking for a live lead…")}</div></Match>
            </Switch>
            <Show when={note()}><div class="mx-auto max-w-full rounded-full bg-fill px-3 py-1 text-[12px] break-words text-ink-3">{note()}</div></Show>
            <Show when={chat.repo} keyed>{(_) => <ChatPending threads={props.threads} act={props.act} />}</Show>
          </div>
        </ScrollArea>
        <Show when={scroller.away()}>
          <button type="button" data-jump-bottom aria-label={tr("Jump to latest")} title={tr("Jump to latest")} onClick={() => scroller.toBottom(true)}
            class="absolute right-4 bottom-3 z-20 flex size-9 cursor-pointer items-center justify-center rounded-full bg-sheet text-ink shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)] transition-colors animate-in fade-in-0 zoom-in-90 duration-150 hover:bg-fill lg:right-8">
            <ArrowDown class="size-4" />
          </button>
        </Show>
      </div>

      <div data-composer-foot class={cn("shrink-0 px-3 pt-1.5 lg:px-8 lg:pb-[18px]", props.phone ? "pb-2" : "pb-[max(0.75rem,env(safe-area-inset-bottom))]")}>
        <PinnedPrompts prompts={prompts.list} disabled={off()} onPick={usePrompt} />
        <Composer bind={(h) => (composer = h)} slashRepo={chat.repo} prompts={prompts.list} onPrompts={() => setLibrary(true)} attach={canAttach()} disabled={off()} onSend={send}
          working={herdr() && leadState({ mode: mode(), status: orch.status }).tone === "working"} onStop={() => orch.interrupt()}
          onSent={() => scroller.toBottom()} quote={props.quote} onQuoted={props.onQuoted} anchor={anchor()} onAnchor={setAnchor}
          label={plain() ? tr("Message ") + title() : undefined} placeholder={!chat.repo ? tr("Pick a project first") : mode() === "loading" ? tr("Connecting to Lead…") : herdr() ? tr("Message ") + title() + "…" : tr("Ask Lead…")} />
      </div>

      <Show when={pill()}>{(p) => (
        <button type="button" data-quote-pill aria-label={tr("Quote selection")} title={tr("Quote the selected text")} style={{ left: p().left + "px", top: p().top + "px" }}
          onMouseDown={(e) => e.preventDefault()} onClick={() => { const q = selectionQuote(p().text); document.getSelection()?.removeAllRanges(); cite(q); }}
          class="absolute z-30 inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-sheet px-2.5 text-[12px] font-[560] text-ink shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)] transition-colors animate-in fade-in-0 zoom-in-95 hover:bg-fill">
          <Quote class="size-3.5 shrink-0" />{tr("Quote")}
        </button>
      )}</Show>

      <PromptsManager open={library()} store={prompts} onClose={() => setLibrary(false)} />

      <For each={box() ? [box()] : []}>{(b) => <Lightbox box={b} onClose={() => setBox(null)} />}</For>

      <Dialog open={Boolean(ask())} onClose={() => setAsk(null)} title={ask()?.title} description={ask()?.description}>
        <div class="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => setAsk(null)}>{tr("Cancel")}</Button>
          <Button size="sm" onClick={() => { ask()?.run(); setAsk(null); }}>{tr("Confirm")}</Button>
        </div>
      </Dialog>
    </section>
  );
}
