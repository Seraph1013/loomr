// Compact paper primitives (the former shadcn/ReUI set) on plain semantic HTML + ARIA: no UI runtime.
import { Show, omit, onSettled } from "solid-js";
import { Portal } from "@solidjs/web";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { cva } from "class-variance-authority";
import { ChevronDown, X } from "./icons.jsx";

export const cn = (...inputs) => twMerge(clsx(inputs));

export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium transition-[color,background-color,border-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-soft text-foreground hover:bg-soft-2",
        outline: "bg-fill text-foreground hover:bg-hover",
        ghost: "text-muted-foreground hover:bg-soft hover:text-foreground",
      },
      size: {
        sm: "h-8 px-2.5 text-[13px] max-lg:h-9",
        xs: "h-7 gap-1 rounded-md px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-7.5 [&_svg:not([class*='size-'])]:size-4 max-lg:size-9",
        "icon-xs": "size-6.5 [&_svg:not([class*='size-'])]:size-3.5 max-lg:size-8",
      },
    },
    defaultVariants: { variant: "default", size: "sm" },
  },
);
export const Button = (props) => {
  const rest = omit(props, "class", "variant", "size", "type");
  return <button type={props.type ?? "button"} class={cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)} {...rest} />;
};

// Borderless ink pills: no hue anywhere, the tone is a weight and a grey step ("outline" sits on a grey fill).
const NEUTRAL = { light: "bg-fill text-ink-2", outline: "bg-sheet text-ink-2" }, STRONG = { light: "bg-fill text-ink", outline: "bg-sheet text-ink" };
const TONES = { secondary: NEUTRAL, success: NEUTRAL, warning: STRONG, destructive: STRONG, info: NEUTRAL, violet: NEUTRAL };
export const Badge = (props) => {
  const rest = omit(props, "class", "variant", "appearance");
  return <span class={cn("inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] font-medium leading-none [&_svg]:size-3 [&_svg]:shrink-0", TONES[props.variant ?? "secondary"][props.appearance ?? "light"], props.class)} {...rest} />;
};
// A soft paper sheet: no frame, a #fafafa fill lifts it off the white page.
export const Card = (props) => {
  const rest = omit(props, "class");
  return <div class={cn("min-w-0 rounded-xl bg-subtle text-foreground", props.class)} {...rest} />;
};
export const Skeleton = (props) => <div class={cn("animate-pulse rounded-md bg-muted", props.class)} style={props.style} />;
export const Input = (props) => {
  const rest = omit(props, "class");
  return <input class={cn("h-8.5 w-full min-w-0 rounded-xl bg-muted px-3 text-[13px] transition-[color,background-color,box-shadow] outline-none placeholder:text-dim hover:bg-hover focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-foreground/[0.06] max-lg:h-10 max-lg:text-sm", props.class)} {...rest} />;
};

// A plain overflow container (thin paper scrollbar from the base layer); data-scroll-viewport marks it for the smoke geometry.
export const ScrollArea = (props) => (
  <div ref={props.ref} data-scroll-viewport class={cn("relative min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain outline-none", props.class)}>{props.children}</div>
);

// A paper trigger (icon, value, chevron) with a transparent native <select> laid over it: the platform picker on every
// device (the iOS wheel on a phone), full keyboard and screen-reader support, nothing to position or portal.
// options: [{value, label, hint?}]; value "" shows the placeholder.
export function Select(props) {
  const current = () => props.options.find((o) => o.value === props.value);
  return (
    <div class={cn("relative flex h-8.5 w-fit min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-xl bg-fill px-3 text-[13px] whitespace-nowrap transition-[color,background-color,box-shadow] hover:bg-hover has-[select:focus-visible]:ring-2 has-[select:focus-visible]:ring-foreground/[0.08] max-lg:h-10 max-lg:text-sm [&_svg]:size-3.5 [&_svg]:shrink-0", props.class)}>
      {props.icon}
      <span data-slot="select-value" class={cn("flex min-w-0 items-center gap-1.5 truncate", !current() && "text-muted-foreground")}>
        <span class={cn("min-w-0 truncate", props.mono && "font-mono")}>{current()?.label ?? props.placeholder ?? ""}</span>
        <Show when={current()?.hint}>{(h) => <span class="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-semibold tabular-nums text-ink"><span class="dot red" />{h()}</span>}</Show>
      </span>
      <ChevronDown class="opacity-55" />
      <select aria-label={props.label} disabled={props.disabled}
        onChange={(e) => props.onChange(e.currentTarget.value)}
        class="absolute inset-0 size-full cursor-pointer appearance-none rounded-[inherit] opacity-0 outline-none disabled:cursor-not-allowed">
        <Show when={!current() && props.placeholder}><option value="" disabled selected>{props.placeholder}</option></Show>
        {props.options.map((o) => <option value={o.value} selected={o.value === props.value}>{o.label + (o.hint ? " · " + o.hint + " 项待处理" : "")}</option>)}
      </select>
    </div>
  );
}

// Segmented capsules (Inbox | Threads, Chat | Inbox | Threads): the picked one a raised paper chip. ARIA tabs pattern:
// role=tablist/tab, aria-selected, roving tabindex, ← → Home End move between them.
const moveTab = (e) => {
  const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')], i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const j = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
  if (j < 0) return;
  e.preventDefault(); tabs[j].focus(); tabs[j].click();
};
export const TabsList = (props) => <div role="tablist" aria-orientation="horizontal" aria-label={props.label} onKeyDown={moveTab} class={cn("seg", props.class)}>{props.children}</div>;
export const TabsTrigger = (props) => (
  <button type="button" role="tab" aria-selected={props.active ? "true" : "false"} tabindex={props.active ? 0 : -1} data-state={props.active ? "active" : "inactive"} data-tab={props.value}
    onClick={() => props.onSelect(props.value)} class={cn("seg-btn", props.class)}>
    {props.children}
  </button>
);

// One modal layer: portalled to <body>, role=dialog + aria-modal, focus moves in (first control) and back out on close,
// Tab stays inside, Esc closes. onKey sees every other key while it is open (the lightbox's ← →).
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';
function Layer(props) {
  let box;
  onSettled(() => {
    const back = document.activeElement;
    (box.querySelector(FOCUSABLE) ?? box).focus({ preventScroll: true });
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); props.onClose(); return; }
      if (e.key === "Tab") {
        const f = [...box.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!f.length) { e.preventDefault(); return; }
        const first = f[0], last = f.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        return;
      }
      props.onKey?.(e);
    };
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("keydown", key, true); if (back?.isConnected) back.focus?.({ preventScroll: true }); };
  });
  return (
    <>
      <div aria-hidden="true" class={cn("fixed inset-0 z-50 animate-in fade-in-0", props.overlay)} onClick={() => props.onClose()} />
      <div ref={(el) => (box = el)} role="dialog" aria-modal="true" aria-label={props.label} tabindex={-1} data-lightbox={props.lightbox ? "" : undefined}
        onClick={(e) => { if (props.scrimClose && e.target === e.currentTarget) props.onClose(); }}
        class={cn("fixed z-50 outline-none", props.class)}>{props.children}</div>
    </>
  );
}
export const Modal = (props) => <Show when={props.open}><Portal><Layer {...props} /></Portal></Show>;

// The right-hand drawer on a desk, a bottom sheet on a phone.
export const Sheet = (props) => (
  <Modal open={props.open} onClose={props.onClose} label={props.title} overlay="bg-black/25 backdrop-blur-[1px]"
    class="flex flex-col gap-0 bg-card shadow-[var(--shadow-pop)] animate-in duration-200 ease-out max-lg:inset-x-0 max-lg:bottom-0 max-lg:h-[85dvh] max-lg:overflow-hidden max-lg:rounded-t-[18px] max-lg:slide-in-from-bottom lg:inset-y-2 lg:right-2 lg:w-[min(760px,90vw)] lg:rounded-[14px] lg:overflow-hidden lg:slide-in-from-right">
    {props.children}
  </Modal>
);
// A small centred confirm: title, description, the actions, × in the corner.
export const Dialog = (props) => (
  <Modal open={props.open} onClose={props.onClose} label={props.title} overlay="bg-black/30"
    class="top-1/2 left-1/2 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-card p-5 shadow-[var(--shadow-pop)] animate-in fade-in-0 zoom-in-95">
    <div class="flex flex-col gap-1 pr-6">
      <h2 class="text-[15px] font-semibold tracking-tight">{props.title}</h2>
      <p class="text-[13px] leading-relaxed text-muted-foreground">{props.description}</p>
    </div>
    {props.children}
    <button type="button" onClick={() => props.onClose()} class="absolute top-4 right-4 cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"><X class="size-4" /><span class="sr-only">关闭</span></button>
  </Modal>
);

// The phone's sidebar: a left drawer over a soft scrim.
export const Drawer = (props) => (
  <Modal open={props.open} onClose={props.onClose} label={props.title} overlay="bg-black/25"
    class="inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col bg-canvas shadow-[var(--shadow-pop)] animate-in slide-in-from-left duration-200 ease-out">
    {props.children}
  </Modal>
);
