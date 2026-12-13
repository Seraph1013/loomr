// Scroll position memory and bottom-sticking for a scroll viewport, kept across remounts and key changes (tab switches,
// Lead capsules): a module Map holds {top, stick} per key. bottom=true (the chat): stick to the end while the reader is
// near it, never pull them back once they scroll up; away() says they are up there (the ↓ pill).
import { createEffect, createMemo, createSignal, onSettled } from "solid-js";

const SAVED = new Map();
const NEAR = 96, GIVE_UP_MS = 2500;

export function createScroller(key, { bottom = false } = {}) {
  let el = null, ro = null, cur = null, target = null, until = 0, stick = bottom, lastTop = 0, lastHeight = 0, handAt = 0;
  const [away, setAway] = createSignal(false);
  const gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
  const save = () => { if (el && cur != null && target == null) SAVED.set(cur, { top: el.scrollTop, stick }); };
  const mark = () => { if (bottom) setAway(gap() >= NEAR && !stick); };
  const onScroll = () => {
    if (!el) return;
    // Only the reader's own hand moving up lets go of the bottom: a scroll event that lands after the content grew again
    // (our own jump to the end) or shrank (another conversation swapped in) never does. How far up
    // they are is measured to the end they were at: what just landed (a message above the pending cards, the view shifting a
    // few px with it) is not their move.
    const top = el.scrollTop, height = el.scrollHeight;
    if (target == null) {
      if (bottom) { if (top < lastTop - 1 && Date.now() - handAt < 1500) stick = gap() - Math.max(0, height - lastHeight) < NEAR; else if (gap() < NEAR) stick = true; }
      save();
    }
    lastTop = top;
    lastHeight = height;
    mark();
  };
  // A position restored before its content has arrived: hold it until the content is tall enough (or a moment passes,
  // or the reader takes over), then land on it.
  let raf = 0;
  const settle = () => {
    if (!el) return;
    if (target != null) {
      if (el.scrollHeight - el.clientHeight >= target - 1 || Date.now() > until) { el.scrollTop = target; target = null; save(); }
      // Keep trying each frame while the content is still arriving.
      else if (!raf) raf = requestAnimationFrame(() => { raf = 0; settle(); });
    } else if (bottom && stick) el.scrollTop = el.scrollHeight;
    lastHeight = el.scrollHeight;
    mark();
  };
  const takeOver = () => { handAt = Date.now(); if (target != null) { target = null; save(); } };
  const restore = (k) => {
    cur = k;
    const s = SAVED.get(k);
    if (!el) return;
    if (!s) { stick = bottom; target = bottom ? null : 0; }
    else { stick = bottom && s.stick; target = stick ? null : s.top; }
    until = Date.now() + GIVE_UP_MS;
    settle();
  };
  const k = createMemo(key);
  createEffect(k, (next) => { if (next !== cur || !el) restore(next); });
  onSettled(() => () => { cancelAnimationFrame(raf); ro?.disconnect(); save(); });
  return {
    away,
    // The viewport (ref): its scroll, its size, the reader's own hand on it.
    viewport(node) {
      el = node;
      node.addEventListener("scroll", onScroll, { passive: true });
      for (const t of ["wheel", "touchstart", "touchmove", "pointerdown", "keydown"]) node.addEventListener(t, takeOver, { passive: true });
      ro ??= new ResizeObserver(() => settle());
      ro.observe(node);
      if (cur != null) restore(cur);
    },
    // The content inside it (ref): every growth (a new message, an image that loaded) re-settles.
    content(node) { ro ??= new ResizeObserver(() => settle()); ro.observe(node); },
    // Stick again and go to the end (the reader's own send, the ↓ pill).
    toBottom(smooth = false) {
      if (!el) return;
      stick = true; target = null; setAway(false);
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    },
  };
}
