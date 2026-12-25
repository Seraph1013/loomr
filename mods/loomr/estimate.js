import { SPACE, TYPE } from "./core/design.js";
import { splitBlocks, tableCells, isSpace, openFence, closesFence } from "./blocks.js";
import { ROW_PAD_Y, BUBBLE_PAD_X, BUBBLE_PAD_Y, bubbleTextWidth, BUBBLE_GAP, IMAGES_LINE_H, CHIP_ROW, CHIP_H, CHIP_PAD_Y, CHIP_GAP, OPEN_INDENT, CALL_H, CALLS_PAD,
  SEP_H, FOOTER_H, STATUS_H, CARD_ROW_H, OTHER_H, CODE_BOX, CODE_MARGIN, CODE_PAD_X, TABLE_BOX, CELL_PAD_X, CELL_PAD_Y } from "./metrics.js";
import { picsOf, saidText, showsPictures, stripLayout } from "./pictures.js";

export const READ_W = 760;
export const GUTTER = 24;

const isWide = (c) => c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
  (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6));

const per = (type) => parseInt(type.line, 10) / type.size;
export const FS = TYPE.chat.size, CODE_FS = TYPE.code.size, CHAT_LINE = per(TYPE.chat), CODE_LINE = per(TYPE.code);
const END_PAD = 6;
const HELV = [278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584];
const LATIN_SCALE = 1.06;
const latinPx = (w, fs) => w * LATIN_SCALE * fs / 1000;
const CODE_CH = 14 * 0.6, CODE_PAD = 8;
const NO_START_CHARS = "，。、；：？！）」』】〉》〕｝％…—～·";
const NO_END_CHARS = "（「『【〈《〔｛";
const TICK = String.fromCharCode(96);
const C_NARROW = 0, C_WORD = 1, C_SPACE = 2, C_WIDE = 3, C_TICK = 4, C_SLASH = 5, C_NO_END = 6, C_NO_START_WIDE = 7,
  C_NO_START = 8, C_HIGH = 9;
const WIDE = new Uint8Array(0x10000), CLS = new Uint8Array(0x10000);
for (const [a, b] of [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6]]) {
  WIDE.fill(1, a, b + 1); CLS.fill(C_WIDE, a, b + 1);
}
CLS.fill(C_HIGH, 0xd800, 0xdc00);
CLS.fill(C_WORD, 33, 127);
for (const c of [44, 59, 92, 124]) CLS[c] = C_NARROW;
CLS[96] = C_TICK; CLS[47] = C_SLASH;
for (const c of [9, 10, 11, 12, 13, 32, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]) CLS[c] = C_SPACE;
CLS.fill(C_SPACE, 0x2000, 0x200b);
for (const ch of NO_START_CHARS) { const c = ch.charCodeAt(0); CLS[c] = CLS[c] === C_WIDE ? C_NO_START_WIDE : C_NO_START; }
for (const ch of NO_END_CHARS) CLS[ch.charCodeAt(0)] = C_NO_END;

let firstBreak = -1, lastBreak = -1, breaks = 0;

let scanned = 0;
export const work = () => scanned;
export function resetWork() { scanned = 0; }

const U_OTHER = 0, U_SPACE = 1, U_NO_END = 2, U_NO_START = 3;

function proseScan(s, width, fs, k) {
  const L = s.length;
  scanned += L;
  let n = 1, w = 0, fb = -1, lb = -1, nb = 0;
  let gKind = -1, gW = 0, gAt = 0;
  for (let p = 0; p <= L;) {
    let kind = U_OTHER, uw = 0, end = p + 1;
    if (p < L) {
      const c = s.charCodeAt(p), cls = CLS[c];
      if (cls === C_TICK && (end = s.indexOf(TICK, p + 1)) > p + 1) { uw = (end - 1 - p) * CODE_CH * k + CODE_PAD; end++; }
      else if (cls === C_WORD || (cls === C_SLASH && p + 1 < L && CLS[s.charCodeAt(p + 1)] === C_WORD)) {
        let q = p + 1, em = HELV[c - 33];
        for (; q < L; q++) { const d = s.charCodeAt(q); if (d > 126 || CLS[d] !== C_WORD) break; em += HELV[d - 33]; }
        uw = latinPx(em, fs); end = q;
      } else if (cls === C_SPACE) {
        let q = p + 1;
        while (q < L && CLS[s.charCodeAt(q)] === C_SPACE) q++;
        kind = U_SPACE; uw = fs * 0.3 * (q - p); end = q;
      } else {
        end = p + 1;
        if (cls === C_HIGH && p + 1 < L && (s.charCodeAt(p + 1) & 0xfc00) === 0xdc00) end = p + 2;
        if (cls === C_NO_END) kind = U_NO_END;
        else if (cls === C_NO_START || cls === C_NO_START_WIDE) kind = U_NO_START;
        uw = WIDE[c] === 1 ? fs : latinPx(c <= 126 && c >= 33 ? HELV[c - 33] : 600, fs);
      }
      if (gKind === U_NO_END && kind !== U_SPACE) { gKind = kind; gW += uw; p = end; continue; }
      if (gKind >= 0 && kind === U_NO_START) { gW += fs; p = end; continue; }
    }
    if (gKind >= 0) {
      let skip = false;
      if (w > 0 && w + gW > width) {
        n++; w = 0;
        if (gKind === U_SPACE) skip = true;
        const at = skip ? p : gAt;
        if (fb < 0) fb = at; lb = at; nb++;
      }
      if (!skip) {
        while (gW > width) { n++; gW -= width; if (fb < 0) fb = gAt; lb = gAt; nb++; }
        w += gW;
      }
    }
    if (p >= L) break;
    gKind = kind; gW = uw; gAt = p; p = end;
  }
  firstBreak = fb; lastBreak = lb; breaks = nb;
  return n;
}

const SAMPLES = 8, SAMPLE_LEN = 1024;
export const LONG_TEXT = SAMPLES * SAMPLE_LEN;
const LONG_MARGIN = 1.06;

const TICKS = 4096;
function sampledLines(s, width, count) {
  const L = s.length;
  let lines = 0, chars = 0, ticks = 0, tick = s.indexOf(TICK), seen = 0;
  for (let i = 0; i < SAMPLES; i++) {
    let a = Math.floor((L - SAMPLE_LEN) * i / (SAMPLES - 1));
    while (tick >= 0 && tick < a && seen++ < TICKS) { ticks++; tick = s.indexOf(TICK, tick + 1); }
    if (ticks % 2 === 1 && tick >= 0 && tick - a < 64) a = tick + 1;
    else if (a > 0) {
      let b = a;
      while (b < a + 64 && b < L && !isSpace(s.charCodeAt(b))) b++;
      if (b < a + 64) a = b;
      else if ((s.charCodeAt(a) & 0xfc00) === 0xdc00) a++;
    }
    const piece = s.slice(a, a + SAMPLE_LEN), n = count(piece);
    if (breaks >= 2) { lines += breaks - 1; chars += lastBreak - firstBreak; }
    else { lines += n; chars += piece.length; }
  }
  return Math.max(1, Math.ceil(L * lines / Math.max(1, chars) * LONG_MARGIN) + 1);
}

export const countProseLines = (text, width, fs = FS, k = 1) => proseScan(String(text), Math.max(fs, width), fs, k);

export function proseLines(text, width, fs = FS, k = 1) {
  width = Math.max(fs, width);
  const s = String(text);
  if (s.length > LONG_TEXT) return sampledLines(s, width, (piece) => proseScan(piece, width, fs, k));
  return proseScan(s, width, fs, k);
}

const CELL_CODE_CH = 6.84, CELL_CODE_PAD = 5;
export function cellLines(text, width, fs = CODE_FS, k = 1) {
  const s = stripBold(String(text));
  scanned += s.length;
  if (fs !== cellFs) { cellFs = fs; for (let c = 33; c <= 126; c++) CELL_PX[c - 33] = latinPx(HELV[c - 33], fs); cellOther = latinPx(600, fs); }
  const codeW = CELL_CODE_CH * k, space = fs * 0.3;
  let n = 1, x = 0, candX = -1, code = false;
  let prevBreak = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let w, wide = false;
    if (c === 96) { code = !code; w = CELL_CODE_PAD; }
    else {
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i++;
      else wide = WIDE[c] === 1;
      w = code ? codeW : wide ? fs : c === 32 ? space : c >= 33 && c <= 126 ? CELL_PX[c - 33] : cellOther;
    }
    if (x > 0 && (prevBreak || wide)) candX = x;
    if (x > 0 && x + w > width) {
      n++;
      x = candX > 0 ? x - candX : 0;
      candX = -1;
    }
    x += w;
    prevBreak = c === 32 || c === 45 || wide;
  }
  return n;
}
const CELL_PX = new Float64Array(94);
let cellFs = -1, cellOther = 0;

const inWord = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c > 0x7f && WIDE[c] !== 1) || "-_.'$%@#^~,=:?&/".includes(String.fromCharCode(c));
function wordScan(text, width, fs) {
  let w = 0, n = 1, since = 0, can = false, was = 32, fb = -1, lb = -1, nb = 0;
  scanned += text.length;
  const narrow = fs * 0.6;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i), cw = WIDE[c] === 1 ? fs : narrow;
    if (w > 0 && c !== 32 && (was === 32 || !inWord(c))) { can = true; since = 0; }
    if (w + cw > width) { n++; w = can ? since : 0; can = false; if (fb < 0) fb = i; lb = i; nb++; }
    w += cw; since += cw; was = c;
  }
  firstBreak = fb; lastBreak = lb; breaks = nb;
  return n;
}
function wrapScan(text, width, fs) {
  if (rhythm.whole) return wordScan(text, width, fs);
  let w = 0, n = 1;
  scanned += text.length;
  let fb = -1, lb = -1, nb = 0;
  const narrow = fs * 0.58;
  for (let i = 0; i < text.length; i++) {
    const cw = WIDE[text.charCodeAt(i)] === 1 ? fs : narrow;
    if (w + cw > width) { n++; w = cw; if (fb < 0) fb = i; lb = i; nb++; } else w += cw;
  }
  firstBreak = fb; lastBreak = lb; breaks = nb;
  return n;
}

export function wrapLines(text, width, fs = 14) {
  if (text.length > LONG_TEXT && width > 0) return sampledLines(text, width, (piece) => wrapScan(piece, width, fs));
  return wrapScan(text, width, fs);
}

export const rhythm = { line: 1, whole: false };
export function lineHeight(size, zoom = 1, ratio = CHAT_LINE) {
  const v = size * zoom * ratio * rhythm.line;
  return Math.max(Math.round(v), Math.round(v * 2) / 2) / zoom;
}

const stripBold = (s) => s.indexOf("**") < 0 ? s : s.split("**").join("");

const HEIGHTS = new Map(), HEIGHTS_MAX = 4096, HEIGHTS_CHARS = 4e6;
let heightsChars = 0;
export function clearHeights() { HEIGHTS.clear(); heightsChars = 0; }
export const heightsSize = () => HEIGHTS.size;

export function markdownHeight(text, width, spans = null, k = 1, zoom = 1) {
  const s = String(text ?? "");
  if (spans) return countHeight(s, width, spans, k, zoom);
  let byText = HEIGHTS.get(s);
  if (byText) {
    for (let i = 0; i < byText.length; i += 4) {
      if (byText[i] === width && byText[i + 1] === k && byText[i + 2] === zoom) return byText[i + 3];
    }
  }
  const h = s.length > HUGE_TEXT ? sampledHeight(s, width, k, zoom) : countHeight(s, width, null, k, zoom);
  if (!byText) {
    byText = [];
    heightsChars += s.length;
    while (HEIGHTS.size && (HEIGHTS.size >= HEIGHTS_MAX || heightsChars > HEIGHTS_CHARS)) {
      const old = HEIGHTS.keys().next().value;
      heightsChars -= old.length; HEIGHTS.delete(old);
    }
  } else HEIGHTS.delete(s);
  if (byText.length >= 16) byText.splice(0, 4);
  byText.push(width, k, zoom, h);
  HEIGHTS.set(s, byText);
  return h;
}

export const HUGE_SLICES = 8, HUGE_SLICE = 2048, HUGE_TEXT = HUGE_SLICES * HUGE_SLICE;
function sampledHeight(s, width, k, zoom) {
  const L = s.length;
  let hs = 0, chars = 0, fence = null, at = 0, looked = 0;
  for (let i = 0; i < HUGE_SLICES; i++) {
    let a = Math.floor((L - HUGE_SLICE) * i / (HUGE_SLICES - 1));
    if (a > 0) { const nl = s.indexOf("\n", a - 1); a = nl < 0 || nl - a > HUGE_SLICE ? a : nl + 1; }
    let b = s.indexOf("\n", Math.min(L, a + HUGE_SLICE));
    if (b < 0 || b - a > 2 * HUGE_SLICE) b = Math.min(L, a + HUGE_SLICE);
    while (at < a && looked < TICKS) {
      const t = nextFence(s, at, a);
      if (t < 0) break;
      looked++;
      const e = s.indexOf("\n", t), line = s.slice(t, e < 0 ? L : e);
      if (!fence) fence = openFence(line);
      else if (closesFence(line, fence)) fence = null;
      at = e < 0 ? L : e + 1;
    }
    at = Math.max(at, a);
    const slice = s.slice(a, b);
    let h = countHeight(fence ? fence + "\n" + slice : slice, width, null, k, zoom);
    if (fence) h -= CODE_BOX;
    hs += h; chars += slice.length;
  }
  return Math.ceil(hs / Math.max(1, chars) * L * LONG_MARGIN);
}
function nextFence(s, from, to) {
  for (let p = from; p < to;) {
    const bt = s.indexOf("\x60\x60\x60", p), td = s.indexOf("~~~", p);
    const t = bt < 0 ? td : td < 0 ? bt : Math.min(bt, td);
    if (t < 0 || t >= to) return -1;
    const ls = s.lastIndexOf("\n", t) + 1;
    let q = ls;
    while (q < t && isSpace(s.charCodeAt(q))) q++;
    if (q === t) return ls;
    p = t + 3;
  }
  return -1;
}

export const countMarkdownHeight = (text, width, k = 1, zoom = 1) => countHeight(String(text ?? ""), width, null, k, zoom);

function countHeight(text, width, spans, k, zoom) {
  const CODE_LH = lineHeight(CODE_FS * k, zoom, CODE_LINE);
  const CELL_LH = lineHeight(CODE_FS * k, zoom, CODE_LINE);
  const fs = FS * k, lh = lineHeight(fs, zoom), up = Math.max(1, k);
  let h = 0, p = 0, prevBlank = true;
  let gap = 0;
  const box = () => { h -= gap; gap = 0; };
  let para = null, lastLevel = null;
  const close = () => {
    if (!para) return;
    p += proseLines(stripBold(para.text), para.width, para.fs, k) * para.lh + para.extra; para = null;
  };
  for (const b of splitBlocks(text)) {
    if (b.k === "code") {
      close(); lastLevel = null; box();
      if (spans) spans.push({ top: h + p + CODE_MARGIN, bottom: 0, lines: [] });
      h += CODE_BOX;
      for (const raw of b.lines) {
        if (spans) spans.at(-1).lines.push(raw.replace(/\r$/, ""));
        h += CODE_LH * Math.max(1, wrapLines(raw.indexOf("\t") < 0 ? raw : raw.replace(/\t/g, "    "), width - 2 * CODE_PAD_X, CODE_FS * k));
      }
      if (spans) spans.at(-1).bottom = h + p - CODE_MARGIN;
      prevBlank = true;
      continue;
    }
    if (b.k === "table") {
      close(); lastLevel = null;
      const rows = [b.head, ...b.rows];
      const n = Math.max(...rows.map((r) => r.length));
      const ws = colWidths(width, rows, n, k);
      if (rhythm.whole) { box(); h -= 1; }
      gap = 0; h += TABLE_BOX;
      for (const r of rows) h += 2 * CELL_PAD_Y + 1 + CELL_LH * Math.max(1, ...ws.map((w, c) => cellLines(r[c] ?? "", w - 2 * CELL_PAD_X, CODE_FS * k, k)));
      prevBlank = true;
      continue;
    }
    const mdLines = b.text.split("\n");
    scanned += mdLines.length;
    for (const raw of mdLines) {
      const line = raw.indexOf("\t") < 0 ? raw : raw.replace(/\t/g, "    ");
      if (!line.trim()) { close(); if (!prevBlank) { h += 10; gap = 10; } prevBlank = true; continue; }
      prevBlank = false; gap = 0;
      let at = 0;
      while (isSpace(line.charCodeAt(at))) at++;
      const c0 = line.charCodeAt(at);
      let m;
      if (at === 0 && c0 === 35 && (m = /^(#{1,6})\s/.exec(line))) { close(); lastLevel = null; const size = [30, 25, 22, 20, 17, 16][m[1].length - 1] * up; p += proseLines(line, width, size, k) * size * 1.62 + 12; continue; }
      if ((c0 === 45 || c0 === 42 || c0 === 43 || (c0 >= 48 && c0 <= 57)) && (m = /^(\s*)([-*+]|\d+\.)\s/.exec(line))) {
        const level = m[1].length ? Math.ceil(m[1].length / 4) : 0;
        if (para && !para.item) p += 10;
        else if (lastLevel !== null && level <= lastLevel) p += 4;
        lastLevel = level;
        close(); para = { text: line.slice(m[0].length), width: width - SPACE.s6 * up * (1 + level), fs, lh, extra: 0, item: true };
        continue;
      }
      if (at === 0 && c0 === 62) {
        close(); lastLevel = null; para = { text: line.replace(/^>\s?/, ""), width: width - 24 * up, fs, lh, extra: 0 };
        continue;
      }
      if ((c0 === 45 || c0 === 42 || c0 === 95 || c0 === 61) && /^\s*([-*_=])(\s*\1){2,}\s*$/.test(line)) { close(); lastLevel = null; p += lh; continue; }
      if (para) { const q = para; close(); para = { ...q, text: c0 === 0x2022 ? line.trimEnd() : line.trim(), extra: 0 }; continue; }
      lastLevel = null; para = { text: line, width, fs, lh, extra: 0 };
    }
  }
  close();
  return Math.ceil(h + p + (p > 0 && !rhythm.whole ? END_PAD : 0));
}

export { tableCells };

export function textWidth(text, fs = CODE_FS) {
  let s = String(text);
  if (s.indexOf("**") >= 0 || s.indexOf("__") >= 0 || s.indexOf("`") >= 0) s = s.replace(/\*\*|__|`/g, "");
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    w += isWide(c) ? fs : fs * 0.58;
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i++;
  }
  return Math.ceil(w);
}

const MIN_COL = 64, CELL_LEAST = 24 + 18;
export function colWidths(width, rows, n, k = 1) {
  const least = rhythm.whole ? Math.min(MIN_COL, Math.max(CELL_LEAST, Math.floor((width - 2) / n))) : MIN_COL;
  const inner = Math.max(n * least, width - 2);
  const want = Array.from({ length: n }, (_v, c) => Math.max(least, ...rows.map((r) => textWidth(r[c] ?? "", CODE_FS * k) + 2 * CELL_PAD_X + 4)));
  const total = want.reduce((a, b) => a + b, 0);
  let ws;
  if (total <= inner) ws = want.map((w) => w + (inner - total) * w / total);
  else {
    const fixed = new Set();
    for (;;) {
      const room = inner - [...fixed].reduce((a, c) => a + want[c], 0);
      const open = want.map((w, c) => c).filter((c) => !fixed.has(c));
      const wantOpen = open.reduce((a, c) => a + want[c], 0);
      const fits = open.filter((c) => want[c] <= room / open.length);
      if (!fits.length) {
        const low = rhythm.whole ? open.filter((c) => room * want[c] / wantOpen < least) : [];
        if (low.length && low.length < open.length) { for (const c of low) { want[c] = least; fixed.add(c); } continue; }
        ws = want.map((w, c) => fixed.has(c) ? w : Math.max(least, room * w / wantOpen));
        break;
      }
      fits.forEach((c) => fixed.add(c));
    }
  }
  const out = ws.map(Math.floor);
  out[n - 1] += Math.max(0, inner - out.reduce((a, b) => a + b, 0));
  return out;
}

export const columnWidth = (paneWidth) => Math.max(240, Math.min(READ_W, (paneWidth || 800) - GUTTER * 2));

const callCount = (row) => (row.chips || []).reduce((n, c) => n + (c.calls || []).length, 0);

export function pictureBox(row, width, open = false, k = 1, zoom = 1) {
  if (!showsPictures(row) || row.from != null) return null;
  if (row.k === "user") {
    const tw = bubbleTextWidth(width), layout = stripLayout(picsOf(row), tw);
    const y = ROW_PAD_Y + BUBBLE_PAD_Y + markdownHeight(saidText(row) || "", tw, null, k, zoom) + BUBBLE_GAP;
    return { x: width - BUBBLE_PAD_X - layout.w, y, layout };
  }
  if (row.k === "tools") {
    const layout = stripLayout(picsOf(row), width, !open);
    return { x: 0, y: CHIP_PAD_Y + CHIP_H + CHIP_GAP + (open ? callCount(row) * CALL_H + CHIP_GAP : 0), layout };
  }
  return null;
}

export function textBox(row, width, open = false) {
  if (row.k === "assistant") return { x: 0, y: ROW_PAD_Y, w: width };
  if (row.k !== "user") return null;
  if (row.from != null) return open ? { x: OPEN_INDENT, y: CHIP_PAD_Y + CHIP_H + CHIP_GAP, w: width - OPEN_INDENT } : null;
  const w = bubbleTextWidth(width);
  return { x: width - BUBBLE_PAD_X - w, y: ROW_PAD_Y + BUBBLE_PAD_Y, w };
}

export function rowHeight(row, width, open = false, k = 1, zoom = 1) {
  switch (row.k) {
    case "user":
      if (row.from != null) return CHIP_ROW + (open ? markdownHeight(row.text || "", width - OPEN_INDENT, null, k, zoom) + CHIP_GAP : 0);
      return markdownHeight(saidText(row) || "", bubbleTextWidth(width), null, k, zoom)
        + (showsPictures(row) ? BUBBLE_GAP + stripLayout(picsOf(row), bubbleTextWidth(width)).h : row.images ? BUBBLE_GAP + IMAGES_LINE_H : 0)
        + 2 * BUBBLE_PAD_Y + 2 * ROW_PAD_Y;
    case "assistant": return markdownHeight(row.text || "", width, null, k, zoom) + 2 * ROW_PAD_Y;
    case "tools": {
      const pics = showsPictures(row) ? CHIP_GAP + stripLayout(picsOf(row), width, !open).h : 0;
      return CHIP_ROW + (open ? callCount(row) * CALL_H + CALLS_PAD : 0) + pics;
    }
    case "fold": return CHIP_ROW;
    case "sep": return SEP_H;
    case "footer": return FOOTER_H;
    case "status": return STATUS_H;
    case "perm": case "question": return CARD_ROW_H;
    default: return OTHER_H;
  }
}

const ROUGH_LINES = 512;
export function roughHeight(row, width, open = false, k = 1, zoom = 1, before = null) {
  const text = row.text || "";
  if (!text || (row.k !== "user" && row.k !== "assistant") || (row.from != null && !open)) return rowHeight(row, width, open, k, zoom);
  if (before?.h > 0 && before.w > 0 && before.open === open) return Math.ceil(before.h * Math.max(1, before.w / width) * Math.max(1, k / (before.k || 1)));
  let breaks = 0, i = text.indexOf("\n");
  for (; i >= 0 && breaks < ROUGH_LINES; i = text.indexOf("\n", i + 1)) breaks++;
  if (i >= 0) breaks = Math.ceil(breaks * text.length / i);
  const lines = breaks + 1 + Math.ceil(text.length * FS * k / Math.max(FS, width - 2 * BUBBLE_PAD_X - OPEN_INDENT));
  return rowHeight({ ...row, text: "" }, width, open, k, zoom) + Math.ceil(lines * lineHeight(FS * k, zoom));
}

export function textY(row, width, at, k = 1, zoom = 1) {
  const text = row.text || "";
  const from = at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0;
  const pre = text.slice(0, from);
  const inLine = at > from && !text.slice(from, at).trimStart().startsWith("|");
  const lh = lineHeight(FS * k, zoom);
  const above = (w) => {
    const y = pre ? markdownHeight(pre, w, null, k, zoom) : 0;
    return inLine ? Math.max(y, markdownHeight(text.slice(0, at), w, null, k, zoom) - lh) : y;
  };
  switch (row.k) {
    case "user":
      if (row.from != null) return CHIP_ROW + CHIP_GAP + above(width - OPEN_INDENT);
      return ROW_PAD_Y + BUBBLE_PAD_Y + above(bubbleTextWidth(width));
    case "assistant": return ROW_PAD_Y + above(width);
    default: return 0;
  }
}

export function sizes(rows, width, open = new Set(), k = 1, zoom = 1) {
  return rows.map((r) => rowHeight(r, width, open.has(r.id), k, zoom));
}
