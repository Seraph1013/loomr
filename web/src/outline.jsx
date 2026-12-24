import { tr } from "../../core/i18n.js";
import { For, Show, createEffect, createMemo, createSignal, flush, onSettled } from "solid-js";
import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Clock, CornerDownLeft, Dock, Expand, FolderGit2, IndentDecrease, IndentIncrease, ListTree, MoreHorizontal, RotateCcw, Send, Target, X } from "./icons.jsx";
import { LED_COLOR, clip, taskStatus } from "../../core/view.js";
import { Modal, ScrollArea, Select, Skeleton, cn } from "./ui.jsx";
import { appendNode, contextCount, insertPaste, isMultiPaste, isSent, merge, parsePaste, remove, setText, split } from "./outline-model.js";
import { addChild, ancestors, floorOf, indent, indexOf, move, newId, outdent, setCollapsed, threadRefs, visibleRows } from "../../core/outline.js";

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const OUTLINE_KEYS = MAC ? "\u2318\u21e7D" : "Ctrl\u21e7D";
const SAVE_LABEL = { pending: tr("Editing"), saving: tr("Saving…"), saved: tr("Saved"), error: tr("Not saved") };
const ime = (e) => e.isComposing || e.keyCode === 229;
const keep = (e) => e.preventDefault();
const softKeys = () => matchMedia("(pointer: coarse)").matches;
const lineBreaks = (t) => t.split("\n").length;

let twin = null;
function caretLines(el) {
  const cs = getComputedStyle(el), lh = parseFloat(cs.lineHeight) || 24;
  if (!el.value.includes("\n") && el.scrollHeight <= lh * 1.5 + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)) return { first: true, last: true };
  twin ??= Object.assign(document.createElement("div"), { ariaHidden: "true" });
  for (const k of ["fontFamily", "fontSize", "fontWeight", "letterSpacing", "lineHeight", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "boxSizing", "wordSpacing", "tabSize"]) twin.style[k] = cs[k];
  Object.assign(twin.style, { position: "fixed", top: "0", left: "-9999px", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "anywhere", width: el.clientWidth + "px" });
  twin.textContent = el.value.slice(0, el.selectionStart);
  const mark = twin.appendChild(document.createElement("span"));
  mark.textContent = "\u200b";
  document.body.appendChild(twin);
  const top = mark.offsetTop - parseFloat(cs.paddingTop), total = el.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  twin.remove();
  return { first: top < lh / 2, last: top + lh * 1.5 > total };
}

function ThreadChip(props) {
  const st = () => taskStatus(props.t);
  return (
    <button type="button" data-thread-chip={props.t.thread} data-status={st().label} title={(props.t.title ?? props.t.thread) + " \u00b7 " + st().label}
      onMouseDown={keep} onClick={() => props.onOpen(props.t)} class="otl-chip">
      <Show when={st().tone === "blocked"} fallback={<Show when={st().mark} fallback={<span class={cn("dot", LED_COLOR[st().tone])} />}><Check class="size-3 text-ink-3" /></Show>}>
        <span class="bang !h-3.5 !min-w-3.5 !px-1 !text-[10px]">!</span>
      </Show>
      <span>{st().label}</span>
    </button>
  );
}

function SentMark(props) {
  return (
    <span data-sent-mark class="inline-flex flex-none items-center gap-0.5">
      <button type="button" data-sent-pill title={tr("Sent to the Lead of ") + props.p.repo + tr(" · open its Chat")} onMouseDown={keep} onClick={() => props.ctx.openLead(props.p.repo, props.p.terminal)} class="otl-pill">
        <Check class="size-3" />{tr("Sent ·")}{" "}{props.p.repo}
      </button>
      <button type="button" data-unpromote aria-label={tr("Unmark sent")} title={tr("Unmark sent · write on it again")} onMouseDown={keep} onClick={() => props.ctx.unpromote(props.id)} class="otl-x"><X class="size-2.5" /></button>
    </span>
  );
}

function Row(props) {
  const ctx = props.ctx, n = () => props.row.node, id = () => props.row.node.id, sent = () => Boolean(props.row.node.promoted);
  let ta, menuEl, composing = false;
  const [menu, setMenu] = createSignal(false);
  createEffect(() => props.row.node.text, (t) => { if (ta && ta.value !== t && !composing) ta.value = t; });
  createEffect(menu, (open) => {
    if (!open) return;
    const away = (e) => { if (!menuEl?.contains(e.target)) setMenu(false); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  });
  const refs = createMemo(() => threadRefs(props.row.node.text).map((r) => ctx.thread(r)).filter(Boolean));
  const folded = () => props.row.kids && n().collapsed;
  const act = (fn) => () => { setMenu(false); fn(); };
  return (
    <div data-node={id()} data-depth={props.row.depth} data-promoted={sent() ? "" : undefined} data-folded={folded() ? "" : undefined} data-editing={ctx.editing(id()) ? "" : undefined}
      class="otl-row" style={{ "--d": props.row.depth }}>
      <Show when={props.row.depth > 0}><span aria-hidden="true" class="otl-guides" /></Show>
      <Show when={props.row.kids}>
        <button type="button" data-fold aria-expanded={n().collapsed ? "false" : "true"} aria-label={(n().collapsed ? tr("Expand ") : tr("Collapse ")) + clip(n().text || "item", 40)} tabindex={-1}
          onMouseDown={keep} onClick={() => ctx.fold(id(), !n().collapsed)} class="otl-chev"><ChevronRight class={cn("chev", !n().collapsed && "open")} /></button>
      </Show>
      <button type="button" data-bullet aria-label={tr("Focus ") + clip(n().text || "item", 40)} title={tr("Focus")} tabindex={-1} onClick={() => ctx.hoistTo(id())} class="otl-bullet"><span /></button>
      <div class="otl-body">
        <div class="otl-grow" data-value={n().text}>
          <textarea ref={(el) => { ta = el; el.value = n().text; }} rows={1} data-node-input={id()} aria-label={sent() ? tr("Sent item") : tr("Outline item")} spellcheck={!sent()} enterkeyhint="enter"
            readOnly={sent()} aria-readonly={sent() ? "true" : undefined} placeholder={props.hint ? tr("Write a thought, an idea to hand off…") : undefined}
            onBeforeInput={ctx.beforeInput} onInput={(e) => ctx.input(id(), e.currentTarget, e)} onKeyDown={(e) => ctx.key(e, id())} onPaste={(e) => ctx.paste(e, id())}
            onCompositionStart={() => (composing = true)} onCompositionEnd={(e) => { composing = false; ctx.input(id(), e.currentTarget, e); }}
            onFocus={() => ctx.focused(id())} onBlur={() => ctx.blurred(id())} />
        </div>
        <Show when={refs().length || n().queued || sent() || !ctx.phone}>
          <span class="otl-tail">
            <For each={refs()} keyed={(t) => t.thread}>{(t) => <ThreadChip t={t()} onOpen={ctx.openThread} />}</For>
            <Show when={n().promoted}>{(p) => <SentMark p={p()} id={id()} ctx={ctx} />}</Show>
            <Show when={n().queued && !sent()}>
              <span data-queued-pill class="otl-pill soft" title={tr("Goes to the Lead once the repo is idle")}>
                <Clock class="size-3" />{tr("Queued ·")}{" "}{n().queued.repo}
                <button type="button" data-cancel-queue aria-label={tr("Cancel queue")} title={tr("Cancel queue")} onMouseDown={keep} onClick={() => ctx.cancelQueue(id())} class="otl-x"><X class="size-2.5" /></button>
              </span>
            </Show>
            <Show when={!ctx.phone}>
              <span class="otl-acts">
                <Show when={!sent()}>
                  <button type="button" data-send-node aria-label={tr("Send to Lead")} title={tr("Send to Lead")} tabindex={-1} onMouseDown={keep} onClick={(e) => ctx.openSend(id(), e.currentTarget)} class="otl-act"><Send /></button>
                </Show>
                <span ref={(el) => (menuEl = el)} class="relative inline-flex">
                  <button type="button" data-node-menu aria-label={tr("More")} aria-haspopup="menu" aria-expanded={menu() ? "true" : "false"} tabindex={-1} onMouseDown={keep} onClick={() => setMenu((v) => !v)} class="otl-act"><MoreHorizontal /></button>
                  <Show when={menu()}>
                    <div role="menu" class="menu otl-menu">
                      <button type="button" role="menuitem" data-menu-focus onMouseDown={keep} onClick={act(() => ctx.hoistTo(id()))}>{tr("Focus")}<kbd>{MAC ? "\u2325\u2192" : "Alt\u2192"}</kbd></button>
                      <Show when={props.row.kids}><button type="button" role="menuitem" data-menu-fold onMouseDown={keep} onClick={act(() => ctx.fold(id(), !n().collapsed))}>{n().collapsed ? tr("Expand") : tr("Collapse")}</button></Show>
                      <Show when={!sent()}><button type="button" role="menuitem" data-menu-send onMouseDown={keep} onClick={(e) => { setMenu(false); ctx.openSend(id(), e.currentTarget); }}>{tr("Send to Lead…")}</button></Show>
                      <button type="button" role="menuitem" data-menu-delete onMouseDown={keep} onClick={act(() => ctx.remove(id()))}>{tr("Delete")}</button>
                    </div>
                  </Show>
                </span>
              </span>
            </Show>
          </span>
        </Show>
        <Show when={ctx.phone && !sent()}>
          <button type="button" data-send-node aria-label={tr("Send to Lead")} title={tr("Send to Lead")} onPointerDown={keep} onMouseDown={keep} onClick={(e) => ctx.openSend(id(), e.currentTarget)} class="otl-send"><Send /></button>
        </Show>
      </div>
    </div>
  );
}

const Rows = (props) => {
  const rows = createMemo(() => visibleRows(props.ctx.tree(), props.rootId ?? null));
  return <For each={rows()} keyed={(r) => r.node.id}>{(r) => <Row row={r()} ctx={props.ctx} hint={props.hint && rows().length === 1 && !r().node.text} />}</For>;
};

function SendPanel(props) {
  const node = () => props.nodes.find((n) => n.id === props.at.id), nested = () => (node()?.depth ?? 0) > 0;
  const [repo, setRepo] = createSignal(props.defaultRepo || props.repos[0]?.value || "");
  const [withParents, setWithParents] = createSignal(nested()), [busy, setBusy] = createSignal(null), [err, setErr] = createSignal("");
  const count = () => contextCount(props.nodes, props.at.id).label;
  const go = async (mode) => {
    if (!repo() || busy()) return;
    setBusy(mode); setErr("");
    const r = await props.onPromote({ repo: repo(), includeAncestors: withParents(), mode });
    setBusy(null);
    if (r.ok) props.onClose(); else setErr(r.error);
  };
  const place = () => {
    if (props.phone || !props.at.rect) return {};
    const r = props.at.rect, w = 336, h = 248, vw = innerWidth, vh = innerHeight;
    const top = r.bottom + 6 + h > vh - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6;
    return { top: top + "px", left: Math.max(8, Math.min(r.right - w, vw - w - 8)) + "px", width: w + "px" };
  };
  return (
    <Modal open onClose={props.onClose} label={tr("Send to Lead")} overlay={props.phone ? "bg-black/25" : "bg-transparent"}
      class={props.phone ? "inset-x-0 bottom-0 animate-in slide-in-from-bottom duration-200 ease-out" : "inset-0 pointer-events-none"}>
      <div data-send-panel style={place()} class={cn("pointer-events-auto flex flex-col gap-3.5 bg-sheet p-4 shadow-[var(--shadow-pop),0_0_0_1px_var(--hair)]",
        props.phone ? "rounded-t-[18px] px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]" : "absolute rounded-[14px] animate-in fade-in-0 zoom-in-95 duration-150")}>
        <div class="flex min-w-0 flex-col gap-1">
          <div class="kick mb-0"><Send class="size-3.5" /><b>{tr("Send to Lead")}</b></div>
          <p class="line-clamp-2 text-[13.5px] leading-snug font-[560] break-words text-ink [overflow-wrap:anywhere]">{node()?.text || tr("Untitled item")}</p>
        </div>
        <div class="flex min-w-0 items-center justify-between gap-3">
          <span class="text-[12.5px] text-ink-3">{tr("Workspace")}</span>
          <Show when={props.repos.length} fallback={<span class="text-[12.5px] text-ink-3">{tr("No workspace yet")}</span>}>
            <Select label={tr("Target workspace")} value={repo()} onChange={setRepo} options={props.repos} class="h-8 max-w-[200px] min-w-0 text-[12.5px]" />
          </Show>
        </div>
        <div class="flex min-w-0 items-center justify-between gap-3 text-[12.5px] text-ink-3">
          <span data-context-count class="tabular-nums">{count()}</span>
          <Show when={nested()}>
            <button type="button" role="switch" data-include-parents aria-checked={withParents() ? "true" : "false"} onClick={() => setWithParents((v) => !v)}
              class="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 transition-colors hover:text-ink">
              <span class={cn("relative h-3 w-5 shrink-0 rounded-full transition-colors", withParents() ? "bg-ink-2" : "bg-[var(--off)]")}><span class={cn("absolute top-0.5 size-2 rounded-full bg-sheet transition-all", withParents() ? "left-2.5" : "left-0.5")} /></span>
              {tr("Include parent context")}
            </button>
          </Show>
        </div>
        <Show when={err()}><p data-send-error role="alert" class="flex items-start gap-1.5 text-[12.5px] leading-snug text-ink"><span class="dot red mt-1.5" />{err()}</p></Show>
        <div class="flex items-center justify-end gap-2">
          <button type="button" data-queue class="btn-soft h-8 max-lg:h-10" disabled={!repo() || Boolean(busy())} onClick={() => go("queue")}><Clock />{busy() === "queue" ? tr("Queuing…") : tr("Queue for idle")}</button>
          <button type="button" data-send-now class="confirm !ml-0 h-8 max-lg:h-10" disabled={!repo() || Boolean(busy())} onClick={() => go("now")}>{busy() === "now" ? tr("Sending…") : tr("Send now")}</button>
        </div>
      </div>
    </Modal>
  );
}

export function Outline(props) {
  const s = props.store, phone = () => props.mode === "phone";
  let root;
  const [editing, setEditing] = createSignal(null), [sendAt, setSendAt] = createSignal(null);
  createEffect(() => s.repo(), () => { setSendAt(null); setEditing(null); });
  const sendRepos = () => (s.repo() && !props.repos.some((r) => r.value === s.repo()) ? [{ value: s.repo(), label: props.label(s.repo()) }, ...props.repos] : props.repos);
  const byId = createMemo(() => new Map((props.threads ?? []).map((t) => [t.thread, t])));
  const tree = () => s.tree() ?? [];
  const hoisted = createMemo(() => {
    const h = s.hoist(), nodes = tree();
    if (!h) return null;
    const i = indexOf(nodes, h);
    return i < 0 ? null : { node: nodes[i], path: ancestors(nodes, i).map((k) => nodes[k]) };
  });
  createEffect(() => Boolean(s.hoist()) && !hoisted() && s.tree() !== null, (gone) => { if (gone) s.setHoist(null); });
  const rootId = () => hoisted()?.node.id ?? null;
  const floor = () => floorOf(s.nodes(), rootId());

  const inputOf = (id) => root?.querySelector('[data-node-input="' + CSS.escape(id) + '"]');
  const focusNode = (id, caret = "end") => {
    flush();
    const el = id && inputOf(id);
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    const at = caret === "end" || caret == null ? el.value.length : Math.min(caret, el.value.length);
    el.setSelectionRange(at, at);
    el.closest("[data-node],[data-hoist-title]")?.scrollIntoView({ block: "nearest" });
  };
  const run = (r, el, key = null) => {
    const caret = el ? el.selectionStart : null, id = el?.dataset.nodeInput ?? null;
    if (!s.apply(r, { key, before: id ? { id, caret } : null })) return false;
    if (el && r.focus) focusNode(r.focus.id, r.focus.caret ?? caret);
    return true;
  };
  const walk = () => {
    const h = hoisted();
    return [...(h ? [h.node.id] : []), ...visibleRows(s.nodes(), h ? h.node.id : null).map((r) => r.node.id)];
  };
  const hop = (id, dir, caret) => {
    const list = walk(), next = list[list.indexOf(id) + dir];
    if (!next) return false;
    focusNode(next, dir < 0 ? "end" : Math.min(caret, inputOf(next)?.value.length ?? 0));
    return true;
  };
  const hoistTo = (id) => {
    s.setHoist(id);
    flush();
    root?.querySelector("[data-scroll-viewport]")?.scrollTo({ top: 0 });
    if (!phone()) focusNode(id, "end");
  };
  const unhoist = () => {
    const h = hoisted();
    s.setHoist(null);
    if (h && !phone()) focusNode(h.node.id, "end");
  };
  const hoistUp = (id) => {
    const nodes = s.nodes(), h = hoisted();
    if (h) { const k = indexOf(nodes, h.node.id), up = k < 0 ? undefined : ancestors(nodes, k).at(-1); if (up !== undefined) hoistTo(nodes[up].id); else unhoist(); return; }
    const i = indexOf(nodes, id), path = i < 0 ? [] : ancestors(nodes, i);
    if (path.length) hoistTo(nodes[path.at(-1)].id);
  };
  const undoIn = (redo, el) => {
    const f = (redo ? s.redo : s.undo)(el ? { id: el.dataset.nodeInput, caret: el.selectionStart } : null);
    if (f?.id) focusNode(f.id, f.caret ?? "end");
  };

  const enter = (el) => {
    const id = el.dataset.nodeInput, nodes = s.nodes();
    if (hoisted()?.node.id === id) { run(addChild(nodes, id, newId(Math.random, Date.now())), el); return; }
    const from = el.selectionStart, set = setText(nodes, id, el.value.slice(0, from) + el.value.slice(el.selectionEnd));
    run(split(set?.nodes ?? nodes, id, from, newId(Math.random, Date.now()), { floor: floor() }) ?? set, el);
  };

  const ctx = {
    get phone() { return phone(); },
    tree,
    thread: (id) => byId().get(id),
    editing: (id) => editing() === id,
    openThread: (t) => props.onOpenThread(t),
    openLead: (repo, terminal) => props.onOpenLead(repo, terminal),
    focused: (id) => setEditing(id),
    blurred: (id) => { s.save(); setTimeout(() => { if (editing() === id && !inputOf(id)?.matches(":focus")) setEditing(null); }, 0); },
    input(id, el, e) {
      const at = el.selectionStart, v = el.value;
      if (softKeys() && v[at - 1] === "\n" && !/Paste|Drop|history/.test(e.inputType ?? "") && lineBreaks(v) === lineBreaks(s.nodes()[indexOf(s.nodes(), id)]?.text ?? "") + 1) {
        if (e.isComposing) return;
        el.value = v.slice(0, at - 1) + v.slice(at);
        el.setSelectionRange(at - 1, at - 1);
        enter(el);
        return;
      }
      s.apply(setText(s.nodes(), id, v), { key: "text:" + id, before: { id, caret: at } });
    },
    beforeInput(e) {
      if (!softKeys() || e.inputType !== "insertLineBreak" || e.isComposing) return;
      e.preventDefault();
      enter(e.currentTarget);
    },
    fold: (id, v) => run(setCollapsed(s.nodes(), id, v), null),
    remove: (id) => run(remove(s.nodes(), id, { rootId: rootId() }), null),
    hoistTo,
    cancelQueue: (id) => s.promote(id, { mode: "cancel_queue" }),
    unpromote: async (id) => {
      const r = await s.promote(id, { mode: "unpromote" });
      if (r.ok && !phone()) focusNode(id, "end");
      return r;
    },
    openSend: (id, anchor) => {
      if (isSent(s.nodes(), id)) return;
      const el = anchor?.closest?.("[data-node]") ?? inputOf(id);
      setSendAt({ id, rect: el?.getBoundingClientRect() ?? null });
    },
    paste(e, id) {
      const items = parsePaste(e.clipboardData?.getData("text/plain") ?? "");
      if (!isMultiPaste(items)) return;
      e.preventDefault();
      const el = e.currentTarget;
      run(insertPaste(s.nodes(), id, el.selectionStart, el.selectionEnd, items, () => newId(Math.random, Date.now())), el);
    },
    key(e, id) {
      if (ime(e)) return;
      const el = e.currentTarget, mod = e.metaKey || e.ctrlKey, k = e.key, from = el.selectionStart, to = el.selectionEnd;
      const nodes = s.nodes(), stop = () => e.preventDefault();
      if (k === "Enter" && (!e.shiftKey || softKeys()) && !e.altKey && !mod) { stop(); enter(el); return; }
      if (k === "Tab" && !mod && !e.altKey) { stop(); run(e.shiftKey ? outdent(nodes, id, { floor: floor() }) : indent(nodes, id), el); return; }
      if (k === "Backspace" && !mod && !e.altKey && from === 0 && to === 0) {
        const r = merge(nodes, id, { rootId: rootId() });
        if (r) { stop(); run(r, el); }
        return;
      }
      if ((k === "ArrowUp" || k === "ArrowDown") && mod && e.shiftKey && !e.altKey) { stop(); run(move(nodes, id, k === "ArrowUp" ? -1 : 1), el); return; }
      if ((k === "ArrowUp" || k === "ArrowDown") && mod && !e.altKey) { stop(); run(setCollapsed(nodes, id, k === "ArrowUp"), el); return; }
      if (k === "ArrowRight" && e.altKey && !mod && !e.shiftKey) { stop(); hoistTo(id); return; }
      if (k === "ArrowLeft" && e.altKey && !mod && !e.shiftKey) { stop(); hoistUp(id); return; }
      if ((k === "ArrowUp" || k === "ArrowDown") && !mod && !e.altKey && !e.shiftKey && from === to) {
        const at = caretLines(el);
        if ((k === "ArrowUp" ? at.first : at.last) && hop(id, k === "ArrowUp" ? -1 : 1, from)) stop();
        return;
      }
      if (mod && !e.altKey && (k === "z" || k === "Z")) { stop(); undoIn(e.shiftKey, el); return; }
      if (e.ctrlKey && !e.metaKey && (k === "y" || k === "Y")) { stop(); undoIn(true, el); return; }
      if (k === "Escape") { stop(); el.blur(); }
    },
  };

  const titleKey = (e, id) => {
    if (ime(e)) return;
    const el = e.currentTarget, mod = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && (!e.shiftKey || softKeys()) && !e.altKey && !mod) { e.preventDefault(); enter(el); return; }
    if (e.key === "ArrowLeft" && e.altKey && !mod) { e.preventDefault(); hoistUp(id); return; }
    if (e.key === "ArrowDown" && !mod && !e.altKey && !e.shiftKey && caretLines(el).last && hop(id, 1, el.selectionStart)) { e.preventDefault(); return; }
    if (mod && !e.altKey && (e.key === "z" || e.key === "Z")) { e.preventDefault(); undoIn(e.shiftKey, el); return; }
    if (e.key === "Escape") { e.preventDefault(); el.blur(); }
  };
  const append = () => {
    const r = appendNode(s.nodes(), rootId(), newId(Math.random, Date.now()));
    if (r.same || s.apply(r)) focusNode(r.focus.id, 0);
  };

  const tool = (fn) => () => { const id = editing(); if (id) fn(id, inputOf(id)); };
  const TOOLS = [
    [tr("Outdent"), IndentDecrease, (id, el) => run(outdent(s.nodes(), id, { floor: floor() }), el)],
    [tr("Indent"), IndentIncrease, (id, el) => run(indent(s.nodes(), id), el)],
    [tr("New item"), CornerDownLeft, (id, el) => enter(el)],
    [tr("Move up"), ArrowUp, (id, el) => run(move(s.nodes(), id, -1), el)],
    [tr("Move down"), ArrowDown, (id, el) => run(move(s.nodes(), id, 1), el)],
    [tr("Send to Lead"), Send, (id) => ctx.openSend(id, inputOf(id))],
    [tr("Undo"), RotateCcw, (id, el) => undoIn(false, el)],
    [tr("Focus"), Target, (id) => hoistTo(id)],
  ];

  createEffect(() => phone() && Boolean(editing()), (on) => {
    if (!on) return;
    const track = () => requestAnimationFrame(() => { if (root.contains(document.activeElement)) document.activeElement.closest("[data-node],[data-hoist-title]")?.scrollIntoView({ block: "nearest" }); });
    window.addEventListener("resize", track);
    track();
    return () => window.removeEventListener("resize", track);
  });

  const focusEnd = () => {
    const h = hoisted(), last = visibleRows(s.nodes(), h ? h.node.id : null).at(-1);
    focusNode(last ? last.node.id : h?.node.id, "end");
  };
  onSettled(() => {
    s.refresh();
    props.handle?.({ focus: focusEnd });
    if (props.autofocus && !phone()) requestAnimationFrame(focusEnd);
  });
  let landed = false;
  createEffect(() => s.tree() !== null, (ready) => {
    if (!ready || landed) return;
    landed = true;
    if (props.autofocus && !phone() && !root?.contains(document.activeElement)) focusEnd();
  });

  const Crumb = (p) => <button type="button" data-crumb={p.k} onClick={p.onClick} class="min-w-0 shrink truncate rounded-md px-1 py-0.5 text-ink-3 transition-colors hover:bg-soft hover:text-ink">{p.children}</button>;
  const Sep = () => <span aria-hidden="true" class="shrink-0 text-ink-4">›</span>;
  const center = () => props.mode === "center";

  return (
    <section ref={(el) => (root = el)} aria-label={tr("Outline")} data-outline={props.mode} class="flex min-h-0 min-w-0 flex-1 flex-col">
      <div class={cn("flex min-w-0 shrink-0 items-center gap-1.5", props.mode === "rail" ? "h-10 px-3" : "h-13 px-3 lg:px-4")}>
        <Show when={phone()} fallback={props.lead}>
          <button type="button" data-outline-back onClick={() => props.onClose()} aria-label={tr("Back")} class="ghost -ml-1 h-10 text-[13px]"><ArrowLeft />{tr("Back")}</button>
        </Show>
        <nav aria-label={tr("Breadcrumbs")} data-crumbs class="flex min-w-0 flex-1 items-center gap-1 text-[13px]">
          <Show when={hoisted()} fallback={<h1 class="flex min-w-0 items-center gap-2 px-1 text-[14px] font-[640] tracking-[-0.01em] text-ink"><ListTree class="size-4 shrink-0 text-ink-3" />{tr("Outline")}</h1>}>
            {(h) => (
              <>
                <Crumb k="outline" onClick={unhoist}>{tr("Outline")}</Crumb>
                <For each={h().path} keyed={(n) => n.id}>{(n) => <><Sep /><Crumb k={n().id} onClick={() => hoistTo(n().id)}>{clip(n().text || tr("Untitled"), 24)}</Crumb></>}</For>
                <Sep /><span aria-current="page" data-crumb-here class="min-w-0 truncate px-1 font-[560] text-ink">{clip(h().node.text || tr("Untitled"), 40)}</span>
              </>
            )}
          </Show>
        </nav>
        <Show when={s.repo()}>
          <span data-outline-repo={s.repo()} title={tr("Workspace · ") + s.repo()} class="inline-flex h-6 max-w-[45%] min-w-0 shrink items-center gap-1 rounded-full bg-fill px-2 text-[12px] font-[560] text-ink-2">
            <FolderGit2 class="size-3.5 shrink-0 text-ink-3" /><span class="min-w-0 truncate">{props.label(s.repo())}</span>
          </span>
        </Show>
        <span data-save-state={s.state()} title={s.error() ?? undefined} class={cn("shrink-0 px-1 text-[12px] whitespace-nowrap", s.state() === "error" ? "text-ink" : "text-ink-3", phone() && s.state() !== "error" && "sr-only")}>
          <Show when={s.state() === "error"}><span class="dot red mr-1.5 align-middle" /></Show>{SAVE_LABEL[s.state()]}
        </span>
        <Show when={!phone()}>
          <button type="button" data-outline-expand class="icon-btn" aria-pressed={center() ? "true" : "false"} onClick={() => props.onExpand(!center())}
            aria-label={center() ? tr("Dock in right rail") : tr("Expand to center")} title={center() ? tr("Dock in right rail") : tr("Expand to center")}>
            <Show when={center()} fallback={<Expand />}><Dock /></Show>
          </button>
        </Show>
      </div>

      <ScrollArea class="fade-y min-h-0 flex-1">
        <div class={cn("otl mx-auto flex w-full max-w-[720px] min-w-0 flex-col pt-2 pb-10", center() ? "px-4 lg:px-8" : "px-3")}>
          <Show when={s.error() && s.tree() === null}><div class="mb-3 flex items-center gap-2 rounded-xl bg-fill px-3.5 py-2.5 text-[12.5px] text-ink-2"><span class="dot red" />{s.error()}</div></Show>
          <Show when={s.tree() !== null} fallback={
            <Show when={s.repo()} fallback={<p data-outline-empty class="py-6 text-center text-[13px] text-ink-3">{tr("No workspace yet · pick one to open its Outline")}</p>}>
              <div class="flex flex-col gap-3 py-4"><Skeleton class="h-4 w-3/4" /><Skeleton class="h-4 w-1/2" /><Skeleton class="h-4 w-2/3" /></div>
            </Show>
          }>
            <Show when={hoisted()} fallback={
              <section data-outline-root aria-label={tr("Outline items")}>
                <Rows ctx={ctx} hint />
                <div data-append aria-hidden="true" onClick={() => append()} class="otl-append" />
              </section>
            }>
              {(h) => (
                <section data-hoist={h().node.id} aria-label={tr("Focus: ") + (h().node.text || tr("Untitled"))}>
                  <div data-hoist-title data-promoted={h().node.promoted ? "" : undefined} class="otl-title">
                    <div class="otl-grow" data-value={h().node.text}>
                      <textarea ref={(el) => { el.value = h().node.text; createEffect(() => hoisted()?.node.text, (t) => { if (t !== undefined && el.value !== t) el.value = t; }); }}
                        rows={1} data-node-input={h().node.id} aria-label={tr("Focused item")} placeholder={tr("Untitled")} readOnly={Boolean(h().node.promoted)}
                        onBeforeInput={ctx.beforeInput} onInput={(e) => ctx.input(h().node.id, e.currentTarget, e)} onKeyDown={(e) => titleKey(e, h().node.id)}
                        onFocus={() => ctx.focused(h().node.id)} onBlur={() => ctx.blurred(h().node.id)} />
                    </div>
                    <Show when={h().node.promoted}>{(p) => <div class="mt-1 flex"><SentMark p={p()} id={h().node.id} ctx={ctx} /></div>}</Show>
                  </div>
                  <Rows rootId={h().node.id} ctx={ctx} />
                  <div data-append aria-hidden="true" onClick={() => append()} class="otl-append" />
                </section>
              )}
            </Show>
          </Show>
        </div>
      </ScrollArea>

      <Show when={phone() && editing()}>
        <div data-outline-toolbar role="toolbar" aria-label={tr("Outline tools")} class="no-scrollbar flex shrink-0 items-center overflow-x-auto bg-sheet pb-[env(safe-area-inset-bottom)] shadow-[0_-1px_0_var(--hair)]">
          <For each={TOOLS} keyed={(t) => t[0]}>{(t) => {
            const [label, Icon, fn] = t();
            return <button type="button" aria-label={label} title={label} data-tool={label} onPointerDown={keep} onMouseDown={keep} onClick={tool(fn)} class={cn("flex h-11 min-w-10 flex-1 cursor-pointer items-center justify-center rounded-lg", label === "Send to Lead" ? "bg-ink text-sheet active:opacity-80" : "text-ink-2 active:bg-soft")}><Icon class="size-[18px]" /></button>;
          }}</For>
        </div>
      </Show>

      <Show when={sendAt()} keyed>{(at) => (
        <SendPanel at={at} nodes={s.nodes()} phone={phone()} repos={sendRepos()} defaultRepo={s.repo()} onClose={() => setSendAt(null)}
          onPromote={(o) => s.promote(at.id, o)} />
      )}</Show>
    </section>
  );
}
