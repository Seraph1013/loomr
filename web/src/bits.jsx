import { For, Show, createSignal, omit, untrack } from "solid-js";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { ChevronDown, ChevronUp, CornerDownLeft, SquareTerminal } from "./icons.jsx";
import { cn } from "./ui.jsx";

const TERM_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const displayLen = (s) => [...String(s ?? "")].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2ff ? 2 : 1), 0);

// Markdown → HTML with micromark + GFM: safe by default (raw HTML is escaped, javascript:/data: links are dropped),
// every link opens in a new tab. Cached per text, so a re-poll that keeps a message never re-parses it.
const MD_CACHE = new Map();
export const renderMarkdown = (text) => {
  const src = String(text ?? "");
  let html = MD_CACHE.get(src);
  if (html == null) {
    html = micromark(src, { extensions: [gfm()], htmlExtensions: [gfmHtml()] }).replace(/<a href=/g, '<a target="_blank" rel="noopener noreferrer" href=');
    if (MD_CACHE.size > 400) MD_CACHE.delete(MD_CACHE.keys().next().value);
    MD_CACHE.set(src, html);
  }
  return html;
};
export const Markdown = (props) => <div class={cn("md", props.class)} innerHTML={renderMarkdown(props.text)} />;
export const Mono = (props) => {
  const rest = omit(props, "class");
  return <span class={cn("font-mono text-[11px] tabular-nums text-dim", props.class)} {...rest} />;
};
// The one loud mark: something waits for the human. "!" for one, "! N" for more, nothing for none.
export const Bang = (props) => (
  <Show when={props.n > 0}>
    <span data-alert={props.n} role="img" aria-label={props.n + " blocked"} title={props.title ?? (props.n > 1 ? props.n + " need you" : "Needs you")} class="bang">{props.n > 1 ? "! " + props.n : "!"}</span>
  </Show>
);

// Herdr's dim @terminal text: no frame, a soft fill only on hover.
const TERM_CLS = "term-link";
export const TermBadge = (props) => (
  <Show when={TERM_RE.test(props.id ?? "")} fallback={<span class={TERM_CLS}>{props.prefix ?? ""}{props.id}</span>}>
    <button type="button" title="Peek terminal" onClick={() => props.onPeek(props.id)} class={cn(TERM_CLS, props.class)}>
      <SquareTerminal />{props.prefix ?? ""}{props.id}
    </button>
  </Show>
);

// A decision is two steps: pick an option, then Confirm sends it. Nothing is picked for the reader, the recommended one included.
// The pick belongs to one question (ask): a new question on the same thread, or an option that is gone, starts unpicked.
export function createPick(ask, choices, send) {
  const [picked, setPicked] = createSignal(null);
  const label = () => { const p = picked(); return p && p.ask === ask() && choices().some((c) => c.label === p.label) ? p.label : null; };
  return {
    label,
    pick: (l) => setPicked({ ask: ask(), label: l }),
    confirm: () => { const l = label(); if (l == null) return; setPicked(null); send(l); },
  };
}

// ARIA radio group: one Tab stop, the arrows move the pick (it sends nothing).
const moveRadio = (e) => {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  const all = [...e.currentTarget.querySelectorAll('[role="radio"]')], i = all.indexOf(document.activeElement);
  if (!step || i < 0) return;
  e.preventDefault();
  const next = all[(i + step + all.length) % all.length];
  next.focus(); next.click();
};

// A radio per option, the label always whole: "Recommended" sits at the line end when the label is short and wraps under it when long.
export function DecisionOptions(props) {
  const tabStop = () => props.choices.find((c) => c.label === props.pick.label())?.label ?? props.choices[0].label;
  return (
    <Show when={props.choices?.length}>
      <div data-decision-options role="radiogroup" aria-label="Options" onKeyDown={moveRadio} class={cn("opts", props.class)}>
        <For each={props.choices} keyed={(c) => c.label}>{(c) => (
          <button type="button" role="radio" aria-checked={props.pick.label() === c().label ? "true" : "false"} tabindex={tabStop() === c().label ? 0 : -1}
            data-decision-option data-recommended={c().recommended ? "true" : undefined} disabled={props.disabled} onClick={() => props.pick.pick(c().label)} class="opt">
            <span class="radio" aria-hidden="true" />
            <span class="opt-text"><span class="opt-lbl">{c().label}</span><Show when={c().recommended}><span class="opt-tag">Recommended</span></Show></span>
          </button>
        )}</For>
      </div>
    </Show>
  );
}
export const ConfirmPick = (props) => (
  <button type="button" data-decision-confirm class="confirm" disabled={props.disabled || props.pick.label() == null} onClick={() => props.pick.confirm()}>Confirm</button>
);

// Show more / Show less for a folded body (one shape everywhere).
export const ExpandToggle = (props) => (
  <button type="button" onClick={() => props.onToggle()} class="more-link w-fit gap-1 max-lg:min-h-9">
    <Show when={props.open} fallback={<>{props.label ?? "Show more"}{props.bytes ? " · " + props.bytes + "B" : ""}<ChevronDown class="size-3.5 shrink-0" /></>}>Show less<ChevronUp class="size-3.5 shrink-0" /></Show>
  </button>
);

export function Body(props) {
  const full = () => props.act.bodies[props.e.id];
  const folded = () => Boolean(props.e.body_ref) || /…$/.test(props.shown ?? "");
  const text = () => full() ?? props.shown;
  return (
    <div class="flex min-w-0 flex-col items-start gap-1">
      <Show when={text()}>
        <Show when={props.markdown !== false || full() != null} fallback={<p class="min-w-0 break-words whitespace-pre-wrap">{text()}</p>}>
          <Markdown text={text()} class={cn("w-full", props.mdClass)} />
        </Show>
      </Show>
      <Show when={folded() || full() != null}>
        <ExpandToggle open={full() != null} bytes={props.e.body_ref?.bytes} onToggle={() => props.act.expand(props.e.id)} />
      </Show>
    </div>
  );
}

// A reply capsule whose draft survives a re-render (act.drafts keeps it per thread). Optimistic: the text clears on
// submit and comes back only if the send fails.
export function ReplyBox(props) {
  const [text, setText] = createSignal(untrack(() => props.act.drafts[props.thread] ?? ""));
  const change = (v) => { setText(v); props.act.drafts[props.thread] = v; };
  // The draft in act.drafts stays until the send succeeds, so a card that leaves optimistically and comes back
  // (a failed answer) still holds what was typed.
  const submit = async (ev) => {
    ev.preventDefault();
    const t = text();
    if (!t.trim()) return;
    setText("");
    const ok = await (props.onSend ? props.onSend(t) : props.act.send(props.thread, t));
    if (ok) { if (props.act.drafts[props.thread] === t) delete props.act.drafts[props.thread]; }
    else setText(t);
  };
  return (
    <form class={cn("reply", props.class)} onSubmit={submit}>
      <input name="text" value={text()} onInput={(ev) => change(ev.currentTarget.value)} placeholder={props.placeholder ?? "Custom reply · Enter to send"} enterkeyhint="send" aria-label={"Reply to " + props.thread} autofocus={props.autofocus} />
      <button type="submit" disabled={props.act.busy || !text().trim()}><CornerDownLeft class="size-3.5" />Send</button>
    </form>
  );
}

export const Empty = (props) => (
  <div class="flex min-w-0 flex-col items-center gap-2 px-5 py-14 text-center">
    <Show when={props.icon}>{(Icon) => <div class="mb-1 flex size-10 items-center justify-center rounded-full bg-fill">{Icon()({ class: "size-4 text-ink-3" })}</div>}</Show>
    <div class="text-[13.5px] font-[560] text-ink">{props.title}</div>
    <Show when={props.hint}><p class="max-w-xs text-[12.5px] leading-relaxed text-ink-3">{props.hint}</p></Show>
  </div>
);

const STATUS = { blocked: "red", working: "green", ok: "green", busy: "green", done: "", idle: "hollow" };
export const Dot = (props) => <span data-led={props.led} class={cn("dot", STATUS[props.led] ?? "", props.class)} />;
