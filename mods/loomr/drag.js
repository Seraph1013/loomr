export const DRAG_PX = 4;

export function dropPlace(items, d) {
  const from = items.findIndex((x) => x.id === d?.id), on = items.findIndex((x) => x.id === d?.target?.id);
  if (from < 0 || on < 0) return -1;
  const slot = on + (d.target.after ? 1 : 0);
  const to = slot > from ? slot - 1 : slot;
  return to === from ? -1 : to;
}

export function dragger(axis) {
  const size = axis === "x" ? "width" : "height";
  let d = null;
  return {
    get held() { return d?.id ?? null; },
    get shown() { return d?.moved ? d : null; },
    press(id, e) { d = { id, at: e?.position?.[axis] ?? 0, moved: false, target: null }; },
    over(id, e) {
      if (!d || (!d.moved && Math.abs((e?.position?.[axis] ?? 0) - d.at) < DRAG_PX)) return false;
      const after = (e?.local_position?.[axis] ?? 0) >= (e?.bounds?.[size] ?? 0) / 2;
      const was = d.moved ? d.target : null;
      d.moved = true;
      d.target = { id, after };
      return was?.id !== id || was?.after !== after;
    },
    cancel(cx) { const shown = d?.moved; d = null; if (shown) cx?.notify?.(); },
    release(cx) { const was = d; d = null; if (!was?.moved) return null; cx?.notify?.(); return was; },
  };
}
