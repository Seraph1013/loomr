import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, CircleAlert, ImagePlus, MessagesSquare, Quote, RotateCw, SquarePen, X } from "./icons.jsx";
import { Button, Dialog, Modal, ScrollArea, Select, cn } from "./ui.jsx";
import { Markdown } from "./bits.jsx";
import { ChatPending } from "./work.jsx";
import { mergeQuoteText } from "../../mods/loomr-flockbook/pure.js";
import { ATTACH_MAX, PICS_SHOWN, attachError, chatMode, imageCount, imagesLabel, orchAgent, orchKind, orchNames, orchNote, orchStale, picsOf, quietDetail, quietText, sharedKind, withPending, withoutPaths } from "./orch.js";
import { uploadImage } from "./data.js";
import { createScroller } from "./scroll.js";
import { formatQuotePayload, hhmm, messageQuote, selectionQuote } from "./quote.js";

const AGENTS = ["claude", "agy"];
const ORCH_LINK = { working: ["green pulse", "Working"], blocked: ["red", "Blocked"], done: ["green", "Live"], idle: ["green", "Live"] };
const ORCH_STALE = ["pulse", "Retrying"];
const LINK = { open: ["green", "Connected"], connecting: ["pulse", "Connecting"], error: ["red", "Reconnecting"], idle: ["hollow", "Offline"] };
// The composer grows with its text up to about five lines, then scrolls inside (keep in step with max-h on the textarea).
const COMPOSER_MAX_PX = 132;

// A message's Quote: one quiet icon in the gap under it, shown on hover (always on a touch screen), never moving the layout.
const QuoteBtn = (props) => (
  <button type="button" data-quote-row={props.id} aria-label="Quote this message" title="Quote · Re this message in the composer" onClick={() => props.onQuote()}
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

// The Quote above the textarea: a soft paper strip, muted "Re", the time of a whole-message quote, the anchor, × to drop it.
function QuoteChip(props) {
  const time = () => (props.quote.selected ? "" : hhmm(props.quote.ts));
  return (
    <div data-quote-chip data-selected={props.quote.selected ? "true" : undefined} class="flex min-w-0 px-2.5 pt-2.5 animate-in fade-in-0 duration-150">
      <div class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-muted/80 pr-0.5 pl-2.5 text-[12px] leading-none">
        <span class="shrink-0 font-medium text-dim">Re</span>
        <Show when={time()}><span class="shrink-0 font-mono text-[11px] tabular-nums text-dim">{time()}</span></Show>
        <span data-quote-anchor title={props.quote.anchor} class="min-w-0 flex-1 truncate text-muted-foreground">{props.quote.anchor}</span>
        <button type="button" aria-label="Clear quote" title="Clear quote · Esc" onClick={() => props.onClear()}
          class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-dim transition-colors hover:bg-hover hover:text-foreground"><X class="size-3" /></button>
      </div>
    </div>
  );
}

// Pending pictures above the text: a soft square each, × to drop it; while it uploads a thin bar fills, a failed one says why.
function Attachments(props) {
  return (
    <Show when={props.items.length}>
      <div data-attachments class="no-scrollbar flex min-w-0 gap-2 overflow-x-auto px-3 pt-3">
        <For each={props.items} keyed={(a) => a.id}>{(a) => (
          <div data-attachment={a().state} title={a().error || a().file.name} class="relative size-14 shrink-0 overflow-hidden rounded-xl bg-muted">
            <Show when={a().src}><img src={a().src} alt={a().file.name} class={cn("size-full object-cover", a().state !== "ok" && "opacity-55")} /></Show>
            <Show when={a().state === "up"}><div class="absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-full bg-background/70"><div class="h-full rounded-full bg-foreground/70 transition-[width]" style={{ width: Math.round(a().pct * 100) + "%" }} /></div></Show>
            <Show when={a().state === "err"}><div class="absolute inset-0 flex items-center justify-center bg-sheet/55 text-ink"><CircleAlert class="size-4" /></div></Show>
            <button type="button" aria-label={"Remove " + a().file.name} onClick={() => props.onRemove(a().id)}
              class="absolute top-1 right-1 flex size-5 cursor-pointer items-center justify-center rounded-full bg-foreground/65 text-background transition-colors hover:bg-foreground/85"><X class="size-3" /></button>
          </div>
        )}</For>
      </div>
    </Show>
  );
}

const pickImages = (list) => [...(list ?? [])].filter((f) => f && f.kind !== "string").map((f) => (typeof f.getAsFile === "function" ? f.getAsFile() : f)).filter((f) => f && /^image\//.test(f.type));

// Grow (or shrink) a textarea to its text, smoothly, up to max; past it the text scrolls inside.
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

// quote = {text, at}: merged into the draft once (never duplicated), then the caret lands at the end.
// attach: pictures may go with the text (the ImagePlus button, paste, a drop through bind().addFiles); onSend(text, files).
// anchor = {anchor, ts, selected}: the inline Quote chip; a send goes out as formatQuotePayload(anchor, text) and drops it
// (back on a failed send); × or Esc in an empty textarea drops it too (onAnchor(null)). onSent fires as a send leaves.
export function Composer(props) {
  const label = () => props.label ?? "Ask Orch", placeholder = () => props.placeholder ?? "Ask Orch…";
  const [text, setText] = createSignal(""), [atts, setAtts] = createSignal([]), [note, setNote] = createSignal("");
  let ta, pick, caret = false;
  createEffect(text, () => {
    if (!ta) return;
    fitHeight(ta, COMPOSER_MAX_PX);
    if (caret) { caret = false; ta.setSelectionRange(ta.value.length, ta.value.length); }
  });
  createEffect(() => [props.quote, props.disabled], ([q, dis]) => {
    if (!q?.at || !q.text || dis) return;
    const cur = untrack(text), next = mergeQuoteText(cur, q.text);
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
    setNote(list.length > room ? "Up to " + ATTACH_MAX + " images per message" : "");
    const added = list.slice(0, Math.max(0, room)).map((file) => {
      const id = "att-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), error = attachError(file);
      const a = { id, file, src: error ? null : URL.createObjectURL(file), state: error ? "err" : "up", pct: 0, error, ctl: error ? null : new AbortController() };
      if (!error) uploadImage(file, { signal: a.ctl.signal, onProgress: (pct) => upd(id, { pct }) })
        .then((r) => upd(id, { state: "ok", pct: 1, path: r.path, url: r.url, ctl: null }), (e) => { if (!e.aborted) upd(id, { state: "err", error: e.message, ctl: null }); });
      return a;
    });
    setAtts((l) => [...l, ...added]);
  };
  props.bind?.({ addFiles, focus: () => ta?.focus() });
  const remove = (id) => setAtts((l) => l.filter((a) => { if (a.id !== id) return true; a.ctl?.abort(); if (a.src) URL.revokeObjectURL(a.src); return false; }));
  const ready = () => atts().filter((a) => a.state === "ok"), uploading = () => atts().some((a) => a.state === "up");
  const canSend = () => !props.disabled && !uploading() && Boolean(text().trim() || ready().length);
  const failedAtt = () => atts().find((a) => a.state === "err");
  const submit = async () => {
    const t = text().trim();
    if (!canSend()) return;
    const kept = atts(), files = ready().map((a) => ({ path: a.path, url: a.url })), cited = props.anchor, out = cited ? formatQuotePayload(cited, t) : t;
    setText(""); setAtts([]); setNote(""); if (cited) props.onAnchor?.(null);
    props.onSent?.();
    if (!(await (props.attach ? props.onSend(out, files) : props.onSend(out)))) { setText(t); setAtts(kept); if (cited) props.onAnchor?.(cited); return; }
    for (const a of kept) if (a.src) URL.revokeObjectURL(a.src);
  };
  return (
    <form class="mx-auto w-full max-w-[760px] min-w-0" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div data-cbox class="min-w-0 rounded-2xl bg-fill transition-[background-color,box-shadow] duration-150 focus-within:bg-[var(--focus)] focus-within:shadow-[var(--shadow-focus)]">
        <Attachments items={atts()} onRemove={remove} />
        <Show when={props.anchor}>{(q) => <QuoteChip quote={q()} onClear={() => { props.onAnchor?.(null); ta?.focus(); }} />}</Show>
        <div class={cn("grid min-w-0 items-end gap-1 py-2 pr-2", props.attach ? "grid-cols-[32px_minmax(0,1fr)_auto] pl-1.5" : "grid-cols-[minmax(0,1fr)_auto] pl-3")}>
          <Show when={props.attach}>
            <input ref={(el) => (pick = el)} type="file" accept="image/*" multiple hidden data-attach-input onChange={(e) => { addFiles(e.currentTarget.files); e.currentTarget.value = ""; }} />
            <button type="button" disabled={props.disabled} aria-label="Attach images" title="Attach images · or paste / drop them"
              onClick={() => pick?.click()} class="icon-btn size-8 rounded-full disabled:pointer-events-none disabled:opacity-40"><ImagePlus class="size-4" /></button>
          </Show>
          <textarea ref={(el) => (ta = el)} rows={1} value={text()} name="text" enterkeyhint="send" aria-label={label()} placeholder={props.disabled ? "Pick a project first" : placeholder()} disabled={props.disabled}
            data-composer title="Enter to send · Shift+Enter for newline"
            onInput={(e) => setText(e.currentTarget.value)}
            onPaste={(e) => { if (!props.attach) return; const imgs = pickImages(e.clipboardData?.files?.length ? e.clipboardData.files : e.clipboardData?.items); if (imgs.length) { e.preventDefault(); addFiles(imgs); } }}
            onKeyDown={(e) => { if (e.key === "Escape" && props.anchor && !text()) { e.preventDefault(); props.onAnchor?.(null); return; } if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } }}
            class="block max-h-[8.25rem] min-h-8 w-full resize-none overflow-y-hidden bg-transparent px-1.5 py-[5px] text-[14px] leading-[22px] text-ink outline-none transition-[height] duration-150 ease-out placeholder:text-ink-3 disabled:cursor-not-allowed max-lg:text-[15px] motion-reduce:transition-none" />
          <button type="submit" disabled={!canSend()} aria-label="Send"
            class="flex size-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-sheet text-ink shadow-[var(--shadow-chip)] transition-[background-color,color,box-shadow,opacity] hover:bg-fill-2 disabled:cursor-default disabled:bg-transparent disabled:text-ink-4 disabled:shadow-none max-lg:size-9"><ArrowUp class="size-4" /></button>
        </div>
        <Show when={note() || failedAtt()}>
          <div role="alert" class="flex min-w-0 items-center gap-2 px-3.5 pb-2.5 text-[12px] text-ink-2"><span class="dot red" /><span class="min-w-0 truncate">{note() || failedAtt()?.error}</span></div>
        </Show>
      </div>
    </form>
  );
}

// A row's pictures: a soft rounded strip (wraps, never wider than its column); the "+N" tile opens the rest.
function Pics(props) {
  const shown = () => props.pics.slice(0, PICS_SHOWN), more = () => props.pics.length - shown().length;
  const h = () => (props.small ? "h-16 max-sm:h-14" : "h-36 max-sm:h-28");
  return (
    <div data-pics={props.pics.length} class={cn("flex max-w-full min-w-0 flex-wrap gap-1.5", props.align === "end" && "justify-end")}>
      <For each={shown()}>{(p, i) => (
        <button type="button" aria-label={"Open image " + (i() + 1)} onClick={() => props.onOpen(props.pics, i())}
          class={cn("block max-w-full min-w-0 shrink cursor-zoom-in overflow-hidden rounded-xl bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring/40", h())}>
          <img src={p.url} alt="" loading="lazy" decoding="async" draggable={false} class="block h-full w-auto max-w-full object-cover"
            style={p.width > 0 && p.height > 0 ? { "aspect-ratio": p.width + " / " + p.height } : undefined} />
        </button>
      )}</For>
      <Show when={more() > 0}>
        <button type="button" aria-label={"Open " + more() + " more images"} onClick={() => props.onOpen(props.pics, PICS_SHOWN)}
          class={cn("flex aspect-square shrink-0 cursor-zoom-in items-center justify-center rounded-xl bg-muted text-[13px] text-muted-foreground hover:bg-hover", h())}>+{more()}</button>
      </Show>
    </div>
  );
}
// The row's drawable pictures, else its "N images" count (a picture the helper cannot read back, a remote terminal).
function RowPics(props) {
  const pics = createMemo(() => picsOf(props.row)), n = () => imageCount(props.row);
  return (
    <Show when={pics().length} fallback={<Show when={n() > 0}><div data-images-label class={cn("text-xs text-dim", props.class)}>{imagesLabel(n())}</div></Show>}>
      <div class={props.class}><Pics pics={pics()} onOpen={props.onOpen} small={props.small} align={props.align} /></div>
    </Show>
  );
}

// The full-screen picture: object-contain on a dark scrim; × / Esc / a click beside it closes, ← → walk the row's pictures.
function Lightbox(props) {
  const [i, setI] = createSignal(props.box.i ?? 0);
  const n = () => props.box.pics.length, p = () => props.box.pics[i()];
  const go = (d) => setI((x) => Math.max(0, Math.min(n() - 1, x + d)));
  const NAV = "absolute top-1/2 flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/85 transition-colors hover:bg-white/20 disabled:pointer-events-none disabled:opacity-0 max-sm:hidden";
  return (
    <Modal open lightbox scrimClose label={n() > 1 ? "Image " + (i() + 1) + " of " + n() : "Image"} onClose={() => props.onClose()} overlay="bg-black/85"
      onKey={(e) => { if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); } else if (e.key === "ArrowRight") { e.preventDefault(); go(1); } }}
      class="inset-0 flex items-center justify-center p-4 pt-14 pb-12 animate-in fade-in-0 duration-150">
      <Show when={p()}>
        <img src={p().view || p().url} alt="" class="max-h-full max-w-full rounded-lg object-contain shadow-[0_8px_40px_rgba(0,0,0,0.45)]" onClick={(e) => e.stopPropagation()} />
      </Show>
      <button type="button" aria-label="Close" onClick={() => props.onClose()} class="absolute top-3 right-3 flex size-9 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/85 transition-colors hover:bg-white/20 hover:text-white"><X class="size-4.5" /></button>
      <Show when={n() > 1}>
        <button type="button" aria-label="Previous image" disabled={i() === 0} onClick={() => go(-1)} class={cn(NAV, "left-3")}><ChevronLeft class="size-4.5" /></button>
        <button type="button" aria-label="Next image" disabled={i() === n() - 1} onClick={() => go(1)} class={cn(NAV, "right-3")}><ChevronRight class="size-4.5" /></button>
        <div class="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-3 font-mono text-xs tabular-nums text-white/70">
          <button type="button" aria-label="Previous image" disabled={i() === 0} onClick={() => go(-1)} class="cursor-pointer px-2 disabled:opacity-30 sm:hidden"><ChevronLeft class="size-4" /></button>
          {i() + 1} / {n()}
          <button type="button" aria-label="Next image" disabled={i() === n() - 1} onClick={() => go(1)} class="cursor-pointer px-2 disabled:opacity-30 sm:hidden"><ChevronRight class="size-4" /></button>
        </div>
      </Show>
    </Modal>
  );
}

// Herdr's quiet chip: a run of <loomr>/<hc> notes and tool calls the orchestrator handled without a reply; click for the breakdown.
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

// The human's turn: its pictures right-aligned above the bubble (no bubble for a pictures-only send); the paths of
// uploaded pictures it names are left out of the text, they show as the pictures. A send still on its way shows at once,
// faded; one that failed stays, with Retry and ×.
function Human(props) {
  const shown = createMemo(() => {
    const pics = props.row ? picsOf(props.row) : [];
    return pics.some((p) => p.paste) ? withoutPaths(props.text, pics.filter((p) => p.paste).map((p) => p.file)) : props.text;
  });
  const quotable = () => Boolean(props.onQuote && !props.pending);
  return (
    <div data-row="user" data-pending={props.pending ? "true" : undefined} data-failed={props.failed ? "true" : undefined}
      class={cn("group/msg relative flex min-w-0 flex-col items-end gap-1.5 transition-opacity duration-300", props.pending && !props.failed && "opacity-70", props.pending && "animate-in fade-in-0 slide-in-from-bottom-1 duration-200")}>
      <Show when={props.row}><RowPics row={props.row} onOpen={props.onOpen} align="end" class="flex max-w-[82%] min-w-0 justify-end" /></Show>
      <Show when={shown()}>
        <div data-quotable={quotable() ? "" : undefined} class={cn("max-w-[82%] min-w-0 rounded-[18px_18px_6px_18px] bg-bubble px-[15px] py-[9px] text-[14px] leading-[1.6] text-ink whitespace-pre-wrap break-words [overflow-wrap:anywhere]", props.failed && "shadow-[inset_0_0_0_1.25px_var(--hair-2)]")}>{shown()}</div>
      </Show>
      <Show when={props.failed}>
        <div data-send-failed role="alert" class="flex max-w-[82%] min-w-0 items-center gap-1.5 text-[12px] text-ink-2">
          <span class="dot red" /><span class="min-w-0 truncate" title={props.error}>Not delivered{props.error ? " · " + props.error : ""}</span>
          <button type="button" data-retry onClick={() => props.onRetry?.()} class="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-soft px-2 font-[560] text-ink transition-colors hover:bg-soft-2 max-lg:h-8"><RotateCw class="size-3" />Retry</button>
          <button type="button" aria-label="Discard message" onClick={() => props.onDiscard?.()} class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dim transition-colors hover:bg-muted hover:text-foreground max-lg:size-8"><X class="size-3" /></button>
        </div>
      </Show>
      <Show when={quotable()}><QuoteBtn id={props.qid} onQuote={() => props.onQuote(shown())} /></Show>
    </div>
  );
}

// One modfeed row of the live orchestrator, folded like the Flockbook Orch mode.
function OrchRow(props) {
  const r = () => props.r;
  return (
    <Switch fallback={<Show when={r().text}><div data-row={r().k} class="text-[12px] text-ink-3 break-words">{r().text}</div></Show>}>
      <Match when={r().k === "user"}>
        <Human text={r().text} pending={r().pending} failed={r().failed} error={r().error} row={r()} onOpen={props.onOpen} qid={r().id}
          onQuote={(shown) => props.onQuote(messageQuote(shown, r().ts, imageCount(r())))} onRetry={() => props.onRetry(r().id)} onDiscard={() => props.onDiscard(r().id)} />
      </Match>
      <Match when={r().k === "assistant"}>
        <div data-row="assistant"><Assistant qid={r().id} onQuote={() => props.onQuote(messageQuote(r().text, r().ts, imageCount(r())))}><Markdown text={r().text} /><RowPics row={r()} onOpen={props.onOpen} class="mt-2.5 min-w-0" /></Assistant></div>
      </Match>
      <Match when={r().k === "quiet"}><Quiet q={r()} onOpen={props.onOpen} /></Match>
      <Match when={r().k === "footer"}><div data-row="footer" class="-mt-5 text-[12px] tabular-nums text-ink-3">{r().text}</div></Match>
      <Match when={r().k === "tools" || r().k === "tool" || r().k === "tool_group"}><RowPics row={r()} onOpen={props.onOpen} small class="min-w-0" /></Match>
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

// The selection Quote pill: a tiny paper button over (with a fine pointer) or under (touch, below the native callout) the
// highlighted phrase, kept inside the chat column; null when nothing inside one message is selected.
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
  let section, viewEl, composer;
  const mode = createMemo(() => chatMode(orch)), herdr = () => mode() === "herdr";
  const orchName = createMemo(() => orchNames(orch.list));
  // What the header says once (ORCH, or Session with only plain sessions); null when both are live and each capsule says its own.
  const kind = createMemo(() => (herdr() ? sharedKind(orch.list) : "ORCH"));
  const plain = () => herdr() && Boolean(orch.live) && !orch.live.orch, title = () => orchName()[orch.terminal] ?? orchKind(orch.live);
  // Each conversation (project × live orchestrator, or the local session) keeps its own reading position.
  const scroller = createScroller(() => "chat:" + (chat.repo || "") + ":" + (herdr() ? orch.terminal : mode()), { bottom: true });
  const cite = (q) => { if (!q) return; setAnchor(q); setPill(null); composer?.focus(); };
  // A quote points at one conversation: switching orchestrator, project or mode drops it.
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
  const stale = () => herdr() && orchStale(orch, rows().length);
  const link = createMemo(() => (stale() ? ORCH_STALE : herdr() ? ORCH_LINK[orch.status] ?? ORCH_LINK.idle : mode() === "loading" ? LINK.connecting : chat.waiting ? ["green pulse", "Thinking"] : LINK[chat.link] ?? LINK.idle));
  const note = () => (herdr() ? orchNote(orch, rows().length) : mode() === "local" ? chat.note : "");
  const canAttach = () => herdr() && Boolean(chat.repo);
  const openPics = (pics, i) => setBox({ pics, i, at: Date.now() });
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  // Desktop: pictures dropped anywhere on the chat go into the composer (live Herdr orchestrator only).
  const onDragOver = (e) => { if (!canAttach() || !hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; if (!drag()) setDrag(true); };
  const onDragLeave = (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); };
  const onDrop = (e) => { if (!canAttach() || !hasFiles(e)) return; e.preventDefault(); setDrag(false); composer?.addFiles(e.dataTransfer.files); };
  // The bar over the conversation. On a phone the first row already names the project (☰ opens the drawer), so this one only shows
  // when it has something to do: 2+ live agents to switch, the local session's claude | agy + New, or a lost link to report.
  const lost = createMemo(() => stale() || (mode() === "local" && chat.link === "error"));
  const bar = createMemo(() => !props.phone || lost() || (herdr() ? orch.list.length > 1 : mode() === "local" && Boolean(chat.repo)));
  const faceOf = (t) => { const n = orchName()[t] ?? "", k = kind(); return k && n.startsWith(k + " · ") ? n.slice(k.length + 3) : n; };

  return (
    <section ref={(el) => (section = el)} aria-label="Orch chat" data-chat-mode={mode()} data-orch={herdr() ? orch.terminal : undefined}
      onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop} class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
      <Show when={drag()}><div data-dropzone class="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl bg-sheet/85 text-[13px] text-ink-2 shadow-[inset_0_0_0_1.25px_var(--hair-2)] backdrop-blur-[1px]"><ImagePlus class="mr-2 size-4" />Drop images to attach</div></Show>
      <Show when={bar()}>
        <div data-chat-bar class="flex h-13 min-w-0 shrink-0 items-center gap-1 overflow-x-hidden px-3 lg:px-4">
          {props.lead}
          {/* The rail picks the project; only while it is folded does the bar carry a picker. */}
          <Show when={props.picker}>
            <Select label="Project" value={chat.repo} onChange={(v) => chat.pick(v)} placeholder="Pick a project" options={names().map((n) => ({ value: n, label: n }))}
              class="h-8 max-w-[40%] min-w-0 shrink bg-transparent px-2 text-[13.5px] font-[560] text-ink hover:bg-soft" />
            <span aria-hidden="true" class="shrink-0 text-ink-4">/</span>
          </Show>
          <Show when={kind()}>{(k) => <span data-chat-kind class="shrink-0 px-1 text-[13px] font-[620] tracking-[0.03em] text-ink max-sm:hidden">{k()}</span>}</Show>
          <div class="ml-1 flex min-w-0 flex-1 items-center justify-end gap-2.5">
            <Switch>
              <Match when={herdr()}>
                {/* Live top-level Herdr agents of this repo, real ORCHs first: one soft capsule each, the picked one raised. 3+ of them on a
                    phone scroll sideways inside this lane, up to the screen's edge unless the status sits there. */}
                <div data-orch-lane class={cn("no-scrollbar flex min-w-0 flex-1 overflow-x-auto overscroll-x-contain", !lost() && "max-sm:-mr-3 max-sm:pr-3")}>
                  <div role="radiogroup" aria-label="Live agents" class="seg mr-auto shrink-0 whitespace-nowrap">
                    <For each={orch.list} keyed={(o) => o.terminal}>{(o) => (
                      <button type="button" role="radio" aria-checked={orch.terminal === o().terminal ? "true" : "false"} data-orch-pick={o().terminal}
                        title={(o().custom_name ? o().custom_name + " · " + orchAgent(o().agent) + " · " + o().terminal : o().name || o().terminal) + (o().cwd ? " · " + o().cwd : "") + (o().guarded ? " · guarded" : "")}
                        aria-label={orchName()[o().terminal]} onClick={() => orch.select(o().terminal)} class="seg-btn">{faceOf(o().terminal)}</button>
                    )}</For>
                  </div>
                </div>
              </Match>
              <Match when={mode() === "local"}>
                <div role="radiogroup" aria-label="Orch agent" class="seg mr-auto shrink-0">
                  <For each={AGENTS}>{(a) => (
                    <button type="button" role="radio" aria-checked={chat.agent === a ? "true" : "false"} disabled={!chat.repo}
                      onClick={() => a !== chat.agent && setAsk({ title: "Switch to " + a + "?", description: "Clears the current " + chat.repo + " chat and starts a new " + a + " session.", run: () => chat.reset(a) })}
                      class="seg-btn disabled:cursor-not-allowed">{a}</button>
                  )}</For>
                </div>
              </Match>
            </Switch>
            <span data-chat-status class={cn("shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-[560] text-ink-2 sm:inline-flex", lost() ? "inline-flex" : "hidden")}
              title={stale() ? "Herdr " + orch.terminal + " · retrying · " + orch.error : herdr() ? "Herdr " + orch.terminal + " · " + (orch.status ?? "live") : chat.link}>
              <span class={cn("dot", link()[0])} /><span>{link()[1]}</span>
            </span>
            <Show when={mode() === "local"}>
              <Button variant="ghost" size="xs" disabled={!chat.repo} class="h-7.5 shrink-0 rounded-lg px-2.5 whitespace-nowrap max-lg:h-9"
                onClick={() => setAsk({ title: "New session?", description: "Clears the " + chat.repo + " chat and starts a new session.", run: () => chat.reset() })}>
                <SquarePen class="size-3.5" /><span class="max-sm:sr-only">New</span>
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
                  <Hello title={chat.repo ? <>ORCH · <span class="font-mono">{chat.repo}</span></> : "Pick a project to start"} hint="Just you and Orch here. Worker evidence reaches Orch in the background." />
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
                  <Hello title={<>{orchKind(orch.live)} · <Show when={orch.live?.custom_name} fallback={<span class="font-mono">{orchAgent(orch.live?.agent)}</span>}>{(n) => n()}</Show></>} hint={(plain() ? "A session" : "The orchestrator") + " live in Herdr. Same conversation as on the desk; what you send goes straight to it."} />
                </Show>
                <Show when={!rows().length && !orch.fed && !orch.error}><div class="flex h-24 items-center justify-center text-xs text-dim">Reading {orchKind(orch.live)}…</div></Show>
                <For each={rows()} keyed={(r) => r.id}>{(r) => <OrchRow r={r()} onOpen={openPics} onQuote={cite} onRetry={(id) => { scroller.toBottom(); orch.retry(id); }} onDiscard={(id) => orch.discard(id)} />}</For>
              </Match>
              <Match when={mode() === "loading"}><div class="flex h-24 items-center justify-center text-xs text-dim">Looking for a live orchestrator…</div></Match>
            </Switch>
            <Show when={note()}><div class="mx-auto max-w-full rounded-full bg-fill px-3 py-1 text-[12px] break-words text-ink-3">{note()}</div></Show>
            <Show when={chat.repo} keyed>{(_) => <ChatPending threads={props.threads} events={props.events} act={props.act} />}</Show>
          </div>
        </ScrollArea>
        {/* Reading back up: the feed never pulls you down; this takes you to the latest. */}
        <Show when={scroller.away()}>
          <button type="button" data-jump-bottom aria-label="Jump to latest" title="Jump to latest" onClick={() => scroller.toBottom(true)}
            class="absolute right-4 bottom-3 z-20 flex size-9 cursor-pointer items-center justify-center rounded-full bg-sheet text-ink shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)] transition-colors animate-in fade-in-0 zoom-in-90 duration-150 hover:bg-fill lg:right-8">
            <ArrowDown class="size-4" />
          </button>
        </Show>
      </div>

      <div class="shrink-0 px-3 pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:px-8 lg:pb-[18px]">
        <Composer bind={(h) => (composer = h)} attach={canAttach()} disabled={!chat.repo || mode() === "loading"} onSend={(...a) => (herdr() ? orch.send(...a) : chat.send(...a))}
          onSent={() => scroller.toBottom()} quote={props.quote} onQuoted={props.onQuoted} anchor={anchor()} onAnchor={setAnchor}
          label={plain() ? "Message " + title() : undefined} placeholder={herdr() ? "Message " + title() + "…" : "Ask Orch…"} />
      </div>

      <Show when={pill()}>{(p) => (
        <button type="button" data-quote-pill aria-label="Quote selection" title="Quote the selected text" style={{ left: p().left + "px", top: p().top + "px" }}
          onMouseDown={(e) => e.preventDefault()} onClick={() => { const q = selectionQuote(p().text); document.getSelection()?.removeAllRanges(); cite(q); }}
          class="absolute z-30 inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-sheet px-2.5 text-[12px] font-[560] text-ink shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)] transition-colors animate-in fade-in-0 zoom-in-95 hover:bg-fill">
          <Quote class="size-3.5 shrink-0" />Quote
        </button>
      )}</Show>

      <For each={box() ? [box()] : []}>{(b) => <Lightbox box={b} onClose={() => setBox(null)} />}</For>

      <Dialog open={Boolean(ask())} onClose={() => setAsk(null)} title={ask()?.title} description={ask()?.description}>
        <div class="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => setAsk(null)}>Cancel</Button>
          <Button size="sm" onClick={() => { ask()?.run(); setAsk(null); }}>Confirm</Button>
        </div>
      </Dialog>
    </section>
  );
}
