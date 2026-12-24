import { tr } from "../../core/i18n.js";
import { For, Show, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { ArrowUp, X } from "./icons.jsx";
import { Input, Modal, ScrollArea, cn } from "./ui.jsx";
import { composing } from "./orch.js";
import { PROMPT_ID_RE, PROMPT_LABEL_MAX, PROMPT_TEXT_MAX, promptSlug } from "../../core/slash.js";

export const PromptsIcon = (p) => (
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class={cn("icon", p.class)}>
    <path d="M13.5 3L5 13.5L11.5 13.5L10.5 21L19 10.5L12.5 10.5Z" />
  </svg>
);

export function PinnedPrompts(props) {
  const pinned = createMemo(() => props.prompts.filter((p) => p.pin));
  return (
    <Show when={pinned().length}>
      <div data-pinned-prompts role="group" aria-label={tr("Pinned prompts")} class="no-scrollbar mx-auto mb-1.5 flex w-full max-w-[760px] min-w-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain">
        <For each={pinned()} keyed={(p) => p.id}>{(p) => (
          <button type="button" data-pinned-prompt={p().id} disabled={props.disabled} title={(p().autoSend ? tr("Send now · ") : tr("Insert · ")) + p().text.slice(0, 300)}
            onMouseDown={(e) => e.preventDefault()} onClick={(e) => { if (e.detail < 2) props.onPick(p()); }}
            class="inline-flex min-h-8 max-w-64 shrink-0 cursor-pointer items-center gap-1 rounded-full bg-sheet px-3 text-[12.5px] font-[560] text-ink-2 shadow-[inset_0_0_0_1px_var(--hair-2)] transition-colors outline-none hover:bg-fill hover:text-ink focus-visible:bg-fill focus-visible:text-ink disabled:pointer-events-none disabled:opacity-45 max-lg:min-h-9 max-lg:text-[13px]">
            <span class="min-w-0 truncate">{p().label}</span>
            <Show when={p().autoSend}><ArrowUp class="size-3 shrink-0 text-ink-4" /></Show>
          </button>
        )}</For>
      </div>
    </Show>
  );
}

const Alert = (props) => (
  <Show when={props.text}><p data-prompts-error role="alert" class="flex min-w-0 items-start gap-1.5 text-[12.5px] leading-snug text-ink"><span class="dot red mt-1.5" /><span class="min-w-0 break-words [overflow-wrap:anywhere]">{props.text}</span></p></Show>
);
const Field = (props) => (
  <label class="flex min-w-0 flex-col gap-1.5"><span class="flex items-baseline justify-between gap-3 text-[12.5px] font-[560] text-ink-2">{props.label}<span class="text-[12px] font-normal tabular-nums text-ink-3">{props.hint}</span></span>{props.children}</label>
);
const Toggle = (props) => (
  <button type="button" role="switch" data-prompt-toggle={props.name} aria-checked={props.on ? "true" : "false"} onClick={() => props.onChange(!props.on)}
    class="flex min-h-9 w-full cursor-pointer items-center justify-between gap-3 rounded-lg text-left text-[13px] text-ink-2 outline-none transition-colors hover:text-ink focus-visible:text-ink focus-visible:underline max-lg:min-h-10">
    {props.label}
    <span class={cn("relative h-4 w-7 shrink-0 rounded-full transition-colors", props.on ? "bg-ink" : "bg-[var(--off)]")}><span class={cn("absolute top-0.5 size-3 rounded-full bg-sheet transition-all", props.on ? "left-3.5" : "left-0.5")} /></span>
  </button>
);

function PromptForm(props) {
  const from = untrack(() => props.prompt), start = { id: from?.id ?? null, label: from?.label ?? "", text: from?.text ?? "", pin: from?.pin ?? true, autoSend: from?.autoSend ?? false };
  const [draft, setDraft] = createSignal(start), [busy, setBusy] = createSignal(false), [error, setError] = createSignal("");
  const set = (p) => { setDraft((d) => ({ ...d, ...p })); setError(""); props.onDirty(true); };
  const slug = () => draft().id ?? (draft().label.trim() ? promptSlug(draft().label, props.store.list.map((p) => p.id)) : "");
  const size = () => draft().text.length;
  const badSlug = () => draft().id !== null && !PROMPT_ID_RE.test(draft().id);
  const ready = () => !busy() && Boolean(draft().label.trim() && draft().text.trim()) && size() <= PROMPT_TEXT_MAX && !badSlug();
  let first;
  onSettled(() => first.focus({ preventScroll: true }));
  const submit = async () => {
    if (!ready()) return;
    const { id, ...rest } = draft(), next = id === null ? rest : { id, ...rest };
    setBusy(true); setError("");
    try {
      await props.store.change((list) => (from && list.some((p) => p.id === from.id) ? list.map((p) => (p.id === from.id ? next : p)) : [...list, next]));
      props.onDone();
    } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form data-prompt-form class="flex min-h-0 flex-col" onSubmit={(e) => { e.preventDefault(); submit(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); if (!composing(e)) submit(); } }}>
      <ScrollArea class="flex flex-col gap-4 px-5 pb-4">
        <Field label={tr("Label")}><Input ref={(el) => (first = el)} name="label" value={draft().label} maxlength={PROMPT_LABEL_MAX} autocomplete="off" placeholder={tr("Could be simpler?")} onInput={(e) => set({ label: e.currentTarget.value })} /></Field>
        <Field label={tr("Slug")} hint={badSlug() ? tr("Lowercase letters, digits, - and _, up to 48") : tr("Type / and the slug in the Chat")}>
          <Input name="slug" value={slug()} maxlength={48} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="could-be-simpler" aria-invalid={badSlug() ? "true" : undefined} class="font-mono"
            onInput={(e) => set({ id: e.currentTarget.value.toLowerCase().replace(/\s+/g, "-") || null })} />
        </Field>
        <Field label={tr("Prompt")} hint={size() > PROMPT_TEXT_MAX * 0.9 ? size() + " / " + PROMPT_TEXT_MAX : ""}>
          <textarea name="text" rows={6} value={draft().text} placeholder={tr("The full text to send")} onInput={(e) => set({ text: e.currentTarget.value })}
            class="block max-h-[40dvh] min-h-32 w-full min-w-0 resize-y rounded-xl bg-muted px-3 py-2 text-[13px] leading-[1.6] text-ink transition-[background-color,box-shadow] outline-none placeholder:text-dim hover:bg-hover focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-foreground/[0.06]" />
        </Field>
        <div class="flex min-w-0 flex-col">
          <Toggle name="pin" label={tr("Pin as Chat button")} on={draft().pin} onChange={(pin) => set({ pin })} />
          <Toggle name="autoSend" label={tr("Send immediately on tap")} on={draft().autoSend} onChange={(autoSend) => set({ autoSend })} />
        </div>
      </ScrollArea>
      <div class="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 pt-2 pb-5">
        <div class="mr-auto min-w-0 flex-1"><Alert text={error() || props.warning} /></div>
        <button type="button" class="btn-soft h-8! px-3.5! max-lg:h-10!" onClick={() => props.onCancel()}>{tr("Cancel")}</button>
        <button type="submit" data-prompt-save class="confirm ml-0!" disabled={!ready()}>{busy() ? tr("Saving…") : tr("Save")}</button>
      </div>
    </form>
  );
}

function PromptRow(props) {
  const p = () => props.prompt, [sure, setSure] = createSignal(false);
  return (
    <div data-prompt={p().id} class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-2.5 py-2 transition-colors hover:bg-subtle">
      <div class="min-w-0 flex-[1_1_13rem]">
        <div class="flex min-w-0 items-baseline gap-2"><span class="min-w-0 truncate text-[13.5px] font-[600] text-ink">{p().label}</span><span class="min-w-0 shrink-[2] truncate font-mono text-[12px] text-ink-3">{p().id}</span></div>
        <div class="truncate text-[12.5px] text-ink-3">{p().text.slice(0, 200)}</div>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-0.5">
        <button type="button" data-prompt-pin aria-pressed={p().pin ? "true" : "false"} disabled={props.busy} title={p().pin ? tr("Unpin from the Chat") : tr("Pin as a Chat button")} onClick={() => props.onPin(!p().pin)}
          class={cn("mr-1 inline-flex h-6.5 cursor-pointer items-center rounded-full px-2.5 text-[12px] font-[560] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none max-lg:h-9 max-lg:px-3",
            p().pin ? "bg-fill-2 text-ink" : "text-ink-3 shadow-[inset_0_0_0_1px_var(--hair-2)] hover:text-ink")}>{p().pin ? tr("Pinned") : tr("Pin")}</button>
        <button type="button" data-prompt-edit class="ghost" disabled={props.busy} onClick={() => props.onEdit()}>{tr("Edit")}</button>
        <button type="button" data-prompt-delete class={cn("ghost", sure() && "bg-fill! font-[600] text-ink!")} disabled={props.busy} onBlur={() => setSure(false)} onClick={() => (sure() ? props.onDelete() : setSure(true))}>{sure() ? tr("Delete?") : tr("Delete")}</button>
      </div>
    </div>
  );
}

function Manager(props) {
  const store = props.store;
  const [editing, setEditing] = createSignal(null), [dirty, setDirty] = createSignal(false), [warned, setWarned] = createSignal(false);
  const [busy, setBusy] = createSignal(false), [error, setError] = createSignal("");
  let box;
  const refocus = () => setTimeout(() => box?.querySelector("[data-prompt-new]")?.focus({ preventScroll: true }));
  const edit = (prompt) => { setDirty(false); setWarned(false); setError(""); setEditing({ prompt }); };
  const back = () => { setEditing(null); refocus(); };
  const leave = () => { if (!editing()) props.onClose(); else if (dirty() && !warned()) setWarned(true); else back(); };
  const change = async (fn) => {
    setBusy(true); setError("");
    try { await store.change(fn); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <Modal open onClose={leave} label={tr("Prompts")} overlay="bg-black/30"
      class="top-1/2 left-1/2 flex max-h-[min(680px,88dvh)] w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-card shadow-[var(--shadow-pop)] animate-in fade-in-0 zoom-in-95 max-lg:top-[max(0.75rem,env(safe-area-inset-top))] max-lg:translate-y-0">
      <div ref={(el) => (box = el)} data-prompts-manager class="flex min-h-0 flex-col">
        <div class="flex h-15 shrink-0 items-center gap-2 pr-3 pl-5">
          <h2 class="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">{editing() ? (editing().prompt ? tr("Edit Prompt") : tr("New Prompt")) : tr("Prompts")}</h2>
          <Show when={!editing()}>
            <button type="button" data-prompt-new class="btn-soft h-8! px-3! max-lg:h-10!" disabled={!store.loaded} onClick={() => edit(null)}>{tr("+ New Prompt")}</button>
          </Show>
          <button type="button" aria-label={tr("Close")} title={tr("Close")} onClick={leave} class="icon-btn max-lg:size-10"><X /></button>
        </div>
        <Show when={editing()} keyed fallback={
          <>
            <ScrollArea class="flex flex-col gap-0.5 px-2.5 pb-4">
              <For each={store.list} keyed={(p) => p.id}>{(p) => (
                <PromptRow prompt={p()} busy={busy()} onEdit={() => edit(p())}
                  onPin={(pin) => { const { id } = p(); change((list) => list.map((x) => (x.id === id ? { ...x, pin } : x))); }}
                  onDelete={() => { const { id } = p(); change((list) => list.filter((x) => x.id !== id)).then(refocus); }} />
              )}</For>
              <Show when={store.loaded && !store.list.length}>
                <p data-prompts-empty class="px-2.5 pt-4 pb-8 text-center text-[13px] leading-relaxed text-ink-3">{tr("No prompts yet. Save one you type often: pin it over the Chat composer, or call it with / and its slug.")}</p>
              </Show>
            </ScrollArea>
            <Show when={error() || store.error}><div class="shrink-0 px-5 pb-4"><Alert text={error() || store.error} /></div></Show>
          </>
        }>{(e) => <PromptForm store={store} prompt={e.prompt} warning={warned() ? tr("Unsaved changes. Once more discards them.") : ""} onDirty={(on) => { setDirty(on); setWarned(false); }} onCancel={leave} onDone={back} />}</Show>
      </div>
    </Modal>
  );
}
export const PromptsManager = (props) => <Show when={props.open}><Manager store={props.store} onClose={props.onClose} /></Show>;
