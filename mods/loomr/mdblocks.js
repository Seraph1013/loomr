import { CONTROL, NUDGE, RADIUS, SPACE, TYPE } from "./core/design.js";
import { TextView } from "gpui-base";
import { fixed } from "./ui.js";
import { custom } from "./custom.js";
import { CODE_FS, CODE_LINE, colWidths, markdownHeight, HUGE_TEXT, lineHeight } from "./estimate.js";
import { CELL_PAD_X, CELL_PAD_Y, CODE_MARGIN, CODE_PAD_X, CODE_PAD_Y } from "./metrics.js";
import { splitBlocks, tableCells } from "./blocks.js";
import { MARK, MARK_CURRENT } from "./paper.js";

export { splitBlocks, tableCells };

const WEB = new Set(["artifact", "pr", "issue", "ci", "link", "local"]);

export function linkHref(link, target) {
  if (!WEB.has(link?.res)) return null;
  const s = String(target ?? "");
  if (/^https?:\/\/[^\s/?#]/i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[a-z]+:[^0-9]/i.test(s)) return null;
  return (link.res === "local" ? "http://" : "https://") + s;
}

export function linkedMarkdown(text, links, offset = 0, src = null) {
  const s = String(text ?? "");
  const plain = (a, b) => { if (src) for (let i = a; i < b; i++) src.push(offset + i); };
  const added = (n) => { if (src) for (let i = 0; i < n; i++) src.push(-1); };
  if (!Array.isArray(links) || !links.length) { plain(0, s.length); return s; }
  const ls = links.filter((l) => Number.isInteger(l?.block) && l.block === offset)
    .map((l) => ({ ...l, start: l.start - offset, end: l.end - offset }))
    .filter((l) => Number.isInteger(l.start) && Number.isInteger(l.end) && l.start >= 0 && l.end <= s.length && l.start < l.end)
    .sort((a, b) => a.start - b.start);
  let out = "", at = 0;
  for (const l of ls) {
    if (l.start < at) continue;
    const seen = s.slice(l.start, l.end), href = linkHref(l, seen);
    if (!href) continue;
    const raw = href.replace(/[\\&]/g, (c) => "\\" + c);
    const dest = /[()\s<>]/.test(href) ? `<${raw}>` : raw;
    plain(at, l.start); added(1);
    if (src) for (let i = 0; i < seen.length; i++) { if (/[\\[\]*_~`<>]/.test(seen[i])) src.push(-1); src.push(offset + l.start + i); }
    added(2 + dest.length + 1);
    out += s.slice(at, l.start) + "[" + seen.replace(/[\\[\]*_~`<>]/g, (c) => "\\" + c) + "](" + dest + ")";
    at = l.end;
  }
  plain(at, s.length);
  return out + s.slice(at);
}

export function codeCopyText(b) {
  return b.text.split("\n").map((l) => l.replace(/\r$/, "")).join("\n");
}

const NBSP = "\u00a0";
const PUNCT = /[!-/:-@[-`{-~]/;
export function codeMarkdown(text, src = null, base = 0) {
  const out = [];
  let pos = 0;
  String(text ?? "").split("\n").forEach((raw, n) => {
    if (n) { out.push("\\\n"); src?.push(-1, base + pos - 1); }
    const l = raw.replace(/\r$/, "");
    let lead = true;
    for (let i = 0; i < l.length; i++) {
      const c = l[i], at = base + pos + i;
      if (c === " " || c === "\t") {
        const sp = lead ? NBSP : " ";
        for (let j = c === "\t" ? 4 : 1; j > 0; j--) { out.push(sp); src?.push(at); }
        continue;
      }
      lead = false;
      if (PUNCT.test(c)) { out.push("\\"); src?.push(-1); }
      out.push(c); src?.push(at);
    }
    if (!l.length) { out.push(NBSP); src?.push(-1); }
    pos += raw.length + 1;
  });
  return out.join("");
}

export function lineBreaks(md, src = null) {
  const was = src?.splice(0);
  const keep = (a, b) => { if (was) for (let i = a; i < b; i++) src.push(was[i]); };
  const lines = md.split("\n");
  let pos = 0;
  return lines.map((raw, n) => {
    const indent = /^[ \t]*(?=•)/.exec(raw)?.[0] ?? "";
    let lead = "";
    for (let i = 0; i < indent.length; i++) {
      const w = indent[i] === "\t" ? 4 : 1;
      lead += "\u2002".repeat(w);
      if (was) for (let j = 0; j < w; j++) src.push(was[pos + i]);
    }
    const end = raw.length - (raw.endsWith("\r") ? 1 : 0);
    const body = raw.slice(indent.length, end);
    const soft = /[^ \t\r]/.test(body) && /[^ \t\r]/.test(lines[n + 1] ?? "") && !/(?:^|[^\\])(?:\\\\)*\\$/.test(body);
    keep(pos + indent.length, pos + end);
    if (was && soft) src.push(-1, -1);
    keep(pos + end, Math.min(md.length, pos + raw.length + 1));
    pos += raw.length + 1;
    return lead + body + (soft ? "  " : "") + raw.slice(end);
  }).join("\n");
}

const { div, h_flex, v_flex } = fixed;
const KEPT = 256;
const once = (make) => {
  const kept = new Map();
  return (text) => {
    let v = kept.get(text);
    if (v !== undefined) { kept.delete(text); kept.set(text, v); return v; }
    v = make(text); kept.set(text, v);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value);
    return v;
  };
};
const blocksOf = once(splitBlocks), brokenLines = once((s) => lineBreaks(s)), codeText = once((s) => codeMarkdown(s)), widthsOf = new WeakMap();
const tableWidths = (b, width, n, k) => {
  const id = `${width}|${k}`, was = widthsOf.get(b);
  if (was?.id === id) return was.ws;
  const ws = colWidths(width, [b.head, ...b.rows], n, k);
  widthsOf.set(b, { id, ws });
  return ws;
};
export { MARK, MARK_CURRENT } from "./paper.js";

export function markRanges(src, marks) {
  const out = [];
  for (const m of marks ?? []) {
    let a = -1, b = -1;
    for (let j = 0; j < src.length; j++) if (src[j] >= m.start && src[j] < m.end) { if (a < 0) a = j; b = j + 1; }
    if (a >= 0) out.push({ start: a, end: b, current: Boolean(m.current) });
  }
  return out;
}

function marked(view, src, marks) {
  if (!marks?.length || !src || typeof view?.highlight_range !== "function") return view;
  const rs = markRanges(src, marks).sort((x, y) => Number(x.current) - Number(y.current));
  for (const r of rs) view = view.highlight_range(r.start, r.end, r.current ? MARK_CURRENT : MARK);
  return view;
}

export function codeBoxes(text, width, k = 1, zoom = 1) {
  const s = String(text ?? "");
  return s.length > HUGE_TEXT || (!s.includes("```") && !s.includes("~~~")) ? [] : measuredBoxes(s, width, k, zoom);
}

function measuredBoxes(s, width, k, zoom) {
  const spans = [];
  markdownHeight(s, width, spans, k, zoom);
  return spans.map((b) => ({ top: b.top, bottom: b.bottom, text: b.lines.join("\n") }));
}

export const underlay = (key) => TextView.markdown(`under-${key}`, "\u00a0").selectable(true).absolute().top(0).bottom(0).left(0).right(0);
export function realCodeBoxes(text, heights) {
  const blocks = splitBlocks(String(text ?? "")), out = [];
  if (heights?.length < blocks.length || blocks.some((_b, i) => !(heights?.[i] > 0))) return null;
  let top = 0;
  blocks.forEach((b, i) => { if (b.k === "code") out.push({ top: top + CODE_MARGIN, bottom: top + heights[i] - CODE_MARGIN, text: codeCopyText(b) }); top += heights[i]; });
  return out;
}

export function codeBlockAt(text, width, y, k = 1, zoom = 1) {
  return measuredBoxes(String(text ?? ""), width, k, zoom).find((b) => y >= b.top && y <= b.bottom)?.text ?? null;
}

export const COPY_W = 72, COPY_H = CONTROL.s, COPY_INSET = SPACE.s1;

export function copyPlace(box, off, view = Infinity) {
  const y = Math.min(Math.max(box.top - off, 0) + COPY_INSET, box.bottom - off - COPY_H - COPY_INSET);
  return y < 0 || y + COPY_H > view ? null : { x: box.right - COPY_W - COPY_INSET, y };
}

function codeBox(key, b, t, k, marks, zoom) {
  const src = marks && b.start != null ? [] : null;
  const md = src ? codeMarkdown(b.text, src, b.start ?? 0) : codeText(b.text);
  return v_flex().w_full().my(CODE_MARGIN).px(CODE_PAD_X).py(CODE_PAD_Y).rounded(RADIUS.l).bg(t.raised)
    .font_family(custom().mono).text_size(TYPE.code.size * k).line_height(`${lineHeight(CODE_FS * k, zoom, CODE_LINE)}px`).text_color(t.foreground)
    .child(marked(TextView.markdown(key, md).selectable(true), src, marks));
}

function table(id, b, t, width, k, whole = "", marks = null, zoom = 1) {
  const n = Math.max(b.head.length, ...b.rows.map((r) => r.length));
  const ws = tableWidths(b, width, n, k);
  const srcs = marks && b.at ? b.at.map((s) => {
    const e = whole.indexOf("\n", s), out = [];
    tableCells(whole.slice(s, e < 0 ? whole.length : e), out);
    return out.map((cs) => cs.map((x) => s + x));
  }) : null;
  const cellSrc = (r, c) => srcs?.[r === "h" ? 0 : r + 1]?.[c] ?? null;
  const cell = (key, text, c, head, r) => div().w(ws[c]).flex_none().overflow_hidden().px(CELL_PAD_X).py(CELL_PAD_Y)
    .when(b.align[c] === "right", (el) => el.text_right()).when(b.align[c] === "center", (el) => el.text_center())
    .when(head, (el) => el.font_semibold())
    .child(marked(TextView.markdown(key, text ?? "").selectable(true), cellSrc(r, c), marks));
  const row = (cells, r, head) => h_flex().w_full().items_start()
    .when(head, (el) => el.bg(t.raised).rounded_t(RADIUS.l - NUDGE.hair))
    .when(!head, (el) => el.border_t(1).border_color(t.border))
    .children(Array.from({ length: n }, (_v, c) => cell(`${id}-c${r}-${c}`, cells[c], c, head, r)));
  return v_flex().w_full().my(CODE_MARGIN).rounded(RADIUS.l).border(1).border_color(t.border).text_size(TYPE.code.size * k).line_height(`${lineHeight(CODE_FS * k, zoom, CODE_LINE)}px`).overflow_hidden()
    .child(row(b.head, "h", true))
    .children(b.rows.map((r, i) => row(r, i, false)));
}

export function markdownView(id, text, t, width, k = 1, links = null, marks = null, zoom = 1, sized = null) {
  const whole = String(text ?? "");
  const blocks = blocksOf(whole);
  const prose = (key, b) => {
    const src = marks ? [] : null;
    const linked = linkedMarkdown(b.text, links, b.start ?? 0, src), md = src ? lineBreaks(linked, src) : brokenLines(linked);
    const view = marked(TextView.markdown(key, md).selectable(true), src, marks);
    view.line_height(`${lineHeight(TYPE.chat.size * k, zoom)}px`);
    return k === 1 && zoom === 1 ? view : view.text_size(TYPE.chat.size * k);
  };
  if (blocks.length === 1 && blocks[0].k === "md") return prose(`md-${id}-0`, blocks[0]);
  const drawn = blocks.map((b, i) =>
    b.k === "code" ? codeBox(`md-${id}-k${i}`, b, t, k, marks, zoom)
      : b.k === "table" ? table(`md-${id}-t${i}`, b, t, width, k, whole, marks, zoom)
        : prose(`md-${id}-${i}`, b));
  return v_flex().w_full().children(sized ? drawn.map((el, i) => v_flex().id(`md-${id}-size${i}`).w_full().flex_none().on_size_change((s) => sized(i, s.height)).child(el)) : drawn);
}
