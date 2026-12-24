import { tr } from "../../core/i18n.js";
import { For, Show, createRenderEffect, createSignal, omit, untrack } from "solid-js";
import { compile, parse, postprocess, preprocess } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { render as renderPele } from "pele";
import { ChevronDown, ChevronUp, CornerDownLeft, SquareTerminal } from "./icons.jsx";
import { LED_COLOR, choiceSays, lru } from "../../core/view.js";
import { cn } from "./ui.jsx";
import { composing } from "./orch.js";
import { addCopyButtons } from "./copy.jsx";

const TERM_RE = /^[a-zA-Z0-9_-]{1,32}$/;

const MD_CACHE = lru({ entries: 64, bytes: 256 * 1024, weigh: (src, html) => 2 * (src.length + html.length) });
const toHtml = (src) => {
  const options = {
    extensions: [gfm(), /^(?: {4}|\t)[ \t]*•/m.test(src) ? { disable: { null: ["codeIndented"] } } : {}],
    htmlExtensions: [gfmHtml(), { exit: {
      softBreak() { this.tag("<br />"); this.raw("\n"); },
      data(token) {
        const at = token.start.offset, before = src.slice(src.lastIndexOf("\n", at - 1) + 1, at);
        const indent = src[at] === "•" && /^[ \t>]*$/.test(before) ? before.replace(/^.*> ?/, "").replace(/\t/g, "    ").length : 0;
        this.raw("\u2002".repeat(indent) + this.encode(this.sliceSerialize(token)));
      },
    } }],
  };
  const events = postprocess(parse(options).document().write(preprocess()(src, undefined, true)));
  let text = 0, code = 0;
  events.forEach(([kind, token], i) => {
    const step = kind === "enter" ? 1 : -1;
    if (token.type === "paragraph" || token.type === "setextHeadingText") text += step;
    else if (token.type === "codeText") code += step;
    else if (step > 0 && token.type === "lineEnding" && text && !code && !events[i - 1][1].type.startsWith("hardBreak")) token.type = "softBreak";
  });
  return compile(options)(events);
};
export const renderMarkdown = (text) => {
  const src = String(text ?? "");
  let html = MD_CACHE.get(src);
  if (html == null) {
    html = toHtml(src).replace(/<a href=/g, '<a target="_blank" rel="noopener noreferrer" href=');
    MD_CACHE.set(src, html);
  }
  return html;
};
const MERMAID_LANG_RE = /^language-mermaid$/i;
const MERMAID_CACHE = lru({ entries: 64, bytes: 512 * 1024, weigh: (src, svg) => 2 * (src.length + svg.length) });
const MERMAID_SHAPES = "path, rect, circle, ellipse, polygon, polyline, line, text, use, image";
let mermaidSeq = 0;

function renderMermaidSvg(src) {
  const trimmed = src.trim();
  if (!trimmed) return null;
  let template = MERMAID_CACHE.get(trimmed);
  if (template === undefined) {
    try {
      const res = renderPele(trimmed, { idPrefix: "__pele__", fontSize: 14, linkRel: "noopener noreferrer" });
      template = typeof res?.svg === "string" && res.width > 0 && res.height > 0 && res.svg.trim().startsWith("<svg") ? res.svg : "";
    } catch {
      template = "";
    }
    MERMAID_CACHE.set(trimmed, template);
  }
  if (!template) return null;
  try {
    const svgText = template.replaceAll("__pele__", "pele-" + ++mermaidSeq);
    const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
    if (doc.querySelector("parsererror")) return null;
    const svg = doc.documentElement;
    if (!svg || svg.tagName.toLowerCase() !== "svg" || !svg.querySelector(MERMAID_SHAPES)) return null;
    return document.importNode(svg, true);
  } catch {
    return null;
  }
}

function enhanceMermaid(root) {
  for (const box of root.querySelectorAll(".code-box")) {
    const pre = box.querySelector(":scope > pre");
    const code = pre?.querySelector(":scope > code");
    if (!code || ![...code.classList].some((c) => MERMAID_LANG_RE.test(c))) continue;
    const svg = renderMermaidSvg((code.textContent ?? "").replace(/\n$/, ""));
    if (!svg) continue;

    box.classList.add("mermaid-box");
    box.dataset.mermaidBox = "diagram";

    const bar = document.createElement("div");
    bar.className = "mermaid-bar";
    const lang = document.createElement("span");
    lang.className = "mermaid-lang";
    lang.textContent = "mermaid";
    const acts = document.createElement("div");
    acts.className = "mermaid-acts";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "mermaid-toggle";
    toggle.dataset.mermaidToggle = "";
    toggle.setAttribute("aria-pressed", "false");
    toggle.title = tr("Show Mermaid source");
    toggle.textContent = tr("Code");

    acts.append(toggle);
    const copyBtn = box.querySelector(":scope > .copy-btn");
    if (copyBtn) acts.append(copyBtn);
    bar.append(lang, acts);

    const diagram = document.createElement("div");
    diagram.className = "mermaid-diagram";
    diagram.dataset.mermaidDiagram = "";
    diagram.append(svg);

    pre.hidden = true;
    box.insertBefore(bar, pre);
    box.insertBefore(diagram, pre);

    toggle.addEventListener("click", () => {
      const showCode = !diagram.hidden;
      diagram.hidden = showCode;
      pre.hidden = !showCode;
      box.dataset.mermaidBox = showCode ? "code" : "diagram";
      toggle.textContent = showCode ? tr("Diagram") : tr("Code");
      toggle.setAttribute("aria-pressed", showCode ? "true" : "false");
      toggle.title = showCode ? tr("Show rendered diagram") : tr("Show Mermaid source");
    });
  }
}

export function Markdown(props) {
  const el = <div class={cn("md", props.class)} />;
  createRenderEffect(() => renderMarkdown(props.text), (html) => { el.innerHTML = html; addCopyButtons(el); enhanceMermaid(el); });
  return el;
}
export const Mono = (props) => {
  const rest = omit(props, "class");
  return <span class={cn("font-mono text-[11px] tabular-nums text-dim", props.class)} {...rest} />;
};
export const Bang = (props) => (
  <Show when={props.n > 0}>
    <span data-alert={props.n} role="img" aria-label={props.n + " blocked"} title={props.title ?? (props.n > 1 ? props.n + tr(" need you") : tr("Needs you"))} class="bang">{props.n > 1 ? "! " + props.n : "!"}</span>
  </Show>
);

const TERM_CLS = "term-link";
export const TermBadge = (props) => (
  <Show when={TERM_RE.test(props.id ?? "")} fallback={<span class={TERM_CLS}>{props.prefix ?? ""}{props.id}</span>}>
    <button type="button" title={tr("Peek terminal")} onClick={() => props.onPeek(props.id)} class={cn(TERM_CLS, props.class)}>
      <SquareTerminal />{props.prefix ?? ""}{props.id}
    </button>
  </Show>
);

export function createPick(ask, choices, send) {
  const [picked, setPicked] = createSignal(null);
  const label = () => { const p = picked(); return p && p.ask === ask() && choices().some((c) => c.label === p.label) ? p.label : null; };
  return {
    label,
    pick: (l) => setPicked({ ask: ask(), label: l }),
    confirm: () => { const l = label(); if (l == null) return; setPicked(null); send(l); },
  };
}

const moveRadio = (e) => {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  const all = [...e.currentTarget.querySelectorAll('[role="radio"]')], i = all.indexOf(document.activeElement);
  if (!step || i < 0) return;
  e.preventDefault();
  const next = all[(i + step + all.length) % all.length];
  next.focus(); next.click();
};

export function DecisionOptions(props) {
  const tabStop = () => props.choices.find((c) => c.label === props.pick.label())?.label ?? props.choices[0].label;
  return (
    <Show when={props.choices?.length}>
      <div data-decision-options role="radiogroup" aria-label={tr("Options")} onKeyDown={moveRadio} class={cn("opts", props.class)}>
        <For each={props.choices} keyed={(c) => c.label}>{(c) => (
          <button type="button" role="radio" aria-checked={props.pick.label() === c().label ? "true" : "false"} tabindex={tabStop() === c().label ? 0 : -1}
            data-decision-option data-recommended={c().recommended ? "true" : undefined} disabled={props.disabled} onClick={() => props.pick.pick(c().label)} class="opt">
            <span class="radio" aria-hidden="true" />
            <span class="opt-text"><span class="opt-lbl">{choiceSays(c().label)}</span><Show when={c().recommended}><span class="opt-tag">{tr("Recommended")}</span></Show></span>
          </button>
        )}</For>
      </div>
    </Show>
  );
}
export const ConfirmPick = (props) => (
  <button type="button" data-decision-confirm class="confirm" disabled={props.disabled || props.pick.label() == null} onClick={() => props.pick.confirm()}>{tr("Confirm")}</button>
);

export const ExpandToggle = (props) => (
  <button type="button" onClick={() => props.onToggle()} class="more-link w-fit gap-1 max-lg:min-h-9">
    <Show when={props.open} fallback={<>{props.label ?? tr("Show more")}{props.bytes ? " · " + props.bytes + "B" : ""}<ChevronDown class="size-3.5 shrink-0" /></>}>{tr("Show less")}<ChevronUp class="size-3.5 shrink-0" /></Show>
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

export function ReplyBox(props) {
  const [text, setText] = createSignal(untrack(() => props.act.drafts[props.thread] ?? ""));
  const change = (v) => { setText(v); props.act.drafts[props.thread] = v; };
  const submit = async (ev) => {
    ev.preventDefault();
    const t = text();
    if (!t.trim()) return;
    setText("");
    const ok = await (props.onSend ? props.onSend(t) : props.act.send(props.thread, t));
    if (ok) { if (props.act.drafts[props.thread] === t) delete props.act.drafts[props.thread]; }
    else setText(t);
  };
  const enter = (ev) => { if (ev.key === "Enter" && composing(ev)) ev.preventDefault(); };
  return (
    <form class={cn("reply", props.class)} onSubmit={submit}>
      <input name="text" value={text()} onInput={(ev) => change(ev.currentTarget.value)} onKeyDown={enter} placeholder={props.placeholder ?? tr("Custom reply · Enter to send")} enterkeyhint="send" aria-label={tr("Reply to ") + props.thread} autofocus={props.autofocus} />
      <button type="submit" disabled={props.act.sending(props.thread) || !text().trim()}><CornerDownLeft class="size-3.5" />{tr("Send")}</button>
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

export const Dot = (props) => <span data-led={props.led} class={cn("dot", LED_COLOR[props.led], props.class)} />;
