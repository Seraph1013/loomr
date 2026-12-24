import { tr } from "../../core/i18n.js";
import { Show, createSignal } from "solid-js";
import { UPGRADE_COMMAND } from "../../core/version.js";
import { ArrowUp, ArrowUpRight, X } from "./icons.jsx";
import { CopyButton } from "./copy.jsx";
import { cn } from "./ui.jsx";

const DISMISSED = "loomr.update.dismissed";
const dismissed = () => { try { return localStorage.getItem(DISMISSED); } catch { return null; } };

export function UpdateNotice(props) {
  const [gone, setGone] = createSignal(dismissed()), [open, setOpen] = createSignal(false);
  const notice = () => (props.update?.latest && props.update.latest !== gone() ? props.update : null);
  const dismiss = (latest) => { try { localStorage.setItem(DISMISSED, latest); } catch {} setGone(latest); setOpen(false); };
  return (
    <Show when={notice()}>{(n) => (
      <div data-update={n().latest} class={cn("mx-2 mb-1 min-w-0 shrink-0 rounded-lg bg-fill", props.class)}>
        <div class="flex h-8 min-w-0 items-center gap-1 px-1 max-lg:h-11">
          <button type="button" data-update-toggle aria-expanded={open() ? "true" : "false"} title={"loomr " + n().current + " \u2192 " + n().latest} onClick={() => setOpen(!open())}
            class="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[12px] font-[560] text-ink-2 outline-none transition-colors hover:text-ink focus-visible:shadow-[0_0_0_2px_var(--hair-2)]">
            <ArrowUp class="size-3.5 shrink-0" /><span class="min-w-0 truncate">{tr("Update v")}{n().latest}</span>
          </button>
          <button type="button" data-update-dismiss class="icon-btn size-6 max-lg:size-10" aria-label={tr("Dismiss the v") + n().latest + " update"} title={tr("Dismiss")} onClick={() => dismiss(n().latest)}><X class="size-3" /></button>
        </div>
        <Show when={open()}>
          <div data-update-body class="flex min-w-0 flex-col gap-1.5 px-2.5 pb-2.5 text-[12px] leading-relaxed text-ink-3">
            <p>loomr {n().current} {"\u2192"} {n().latest}{tr(". Run this in your clone, then restart loomr serve:")}</p>
            <div data-cmd class="flex min-w-0 items-center gap-1 rounded-md bg-sheet py-1 pr-1 pl-2">
              <code data-update-cmd class="min-w-0 flex-1 break-words font-mono text-[11.5px] leading-snug text-ink">{n().run ?? UPGRADE_COMMAND}</code>
              <CopyButton what={tr("upgrade command")} text={() => n().run ?? UPGRADE_COMMAND} />
            </div>
            <a data-update-release href={n().url} target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 self-start font-medium text-ink-2 underline decoration-[var(--ink-4)] underline-offset-4 hover:text-ink">{tr("Release notes")}<ArrowUpRight class="size-3" /></a>
          </div>
        </Show>
      </div>
    )}</Show>
  );
}
