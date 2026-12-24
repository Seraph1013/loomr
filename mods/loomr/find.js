import { tr } from "./core/i18n.js";

export const LIMIT = 500;

export function newFind(q, gen = 0) {
  const query = String(q ?? "").trim();
  return { q: query, gen, hits: [], matches: [], cur: 0, path: null, before: null, size: 0,
    more: query !== "", capped: false, error: null, started: false };
}

export function searchFrom(s) {
  if (!s.q || !s.more || s.error) return null;
  return s.started ? { before: s.before, path: s.path } : { before: null, path: null };
}

export function applySearch(s, answer, from) {
  const want = searchFrom(s);
  if (!want || !from || want.before !== from.before || want.path !== from.path) return 0;
  if (answer.error) { s.error = answer.error; s.more = false; return 0; }
  const end = answer.end ?? {};
  if (s.started && end.path !== s.path) { s.more = false; return 0; }
  const hits = answer.lines.filter((l) => l.type === "hit" && Array.isArray(l.at) && l.at.length);
  let n = 0;
  all: for (const h of hits) {
    s.hits.push(h);
    for (let i = h.at.length - 1; i >= 0; i--) {
      if (s.matches.length >= LIMIT) { s.capped = true; break all; }
      s.matches.push({ row: h.row, k: h.k, start: h.at[i][0], end: h.at[i][1], hit: h }); n++;
    }
  }
  s.started = true;
  s.path = end.path ?? null;
  s.before = Number.isInteger(end.before) ? end.before : 0;
  s.size = Number.isInteger(end.size) ? end.size : s.size;
  if (end.capped) s.capped = true;
  s.more = Boolean(end.more) && !s.capped && s.before > 0 && s.path !== null;
  return n;
}

export function progress(s) {
  if (!s.more) return 1;
  if (!s.started || !s.size) return 0;
  return Math.max(0, Math.min(1, 1 - s.before / s.size));
}

export function label(s) {
  if (!s.q) return { count: "", searching: "" };
  const searching = s.more ? tr("Searching… {0}%", Math.floor(progress(s) * 100)) : "";
  if (!s.matches.length) return { count: s.more ? "" : s.error ? tr("Search failed") : tr("No results"), searching };
  const total = `${s.matches.length}${s.capped ? "+" : ""}`;
  const n = s.more || s.capped ? s.cur + 1 : s.matches.length - s.cur;
  return { count: `${n} / ${total}`, searching };
}

export const current = (s) => s.matches[s.cur] ?? null;

export function step(s, dir) {
  const n = s.matches.length;
  if (!n) return null;
  let i = s.cur + (dir < 0 ? -1 : 1);
  if (i >= n) i = s.more ? n - 1 : 0;
  if (i < 0) i = s.more ? 0 : n - 1;
  s.cur = i;
  return current(s);
}

export function marksFor(s, rowId) {
  if (!s?.matches.length) return null;
  const c = current(s);
  const out = [];
  for (const m of s.matches) if (m.row === rowId) out.push({ start: m.start, end: m.end, current: m === c });
  return out.length ? out : null;
}
