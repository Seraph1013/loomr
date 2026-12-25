import { PIC_H, PIC_W, PIC_FOLDED_H, PIC_GAP, PIC_MAX, MORE_W, MORE_MIN_H } from "./metrics.js";
import { HOLD_MS } from "./core/hold.js";
import { relativeIn } from "./core/path.js";

export const drawable = (pics) => (Array.isArray(pics) ? pics : []).filter((p) => p && p.width > 0 && p.height > 0);
const TAIL = /(?:^|\s)(?:'((?:[^'\n]|'\\'')+)'|([^\s']+))\s*$/, PICTURE = /\.(?:png|jpe?g|gif|webp|bmp)$/i, WHOLE = /^(?:[a-z]:[\\/]|\/(?!\/)|~\/)[^"<>|?*\0-\x1f]*$/i;
const ATTACHED_SIDE = 1024, ATTACHED_MOST = 20;
const digestOf = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return h.toString(16).padStart(16, "0"); };
export function splitAttached(text) {
  let rest = String(text ?? ""); const files = [];
  for (let m; files.length < ATTACHED_MOST && (m = TAIL.exec(rest)); rest = rest.slice(0, m.index)) {
    const file = (m[1] ?? m[2]).replace(/'\\''/g, "'");
    if (!PICTURE.test(file) || !WHOLE.test(file)) break;
    files.unshift(file);
  }
  return files.length ? { text: rest.trimEnd(), files } : null;
}
const split = new WeakMap();
function attached(row) {
  if (row?.k !== "user" || row.from != null || !row.text) return null;
  let s = split.get(row);
  if (s?.of !== row.text) {
    const a = splitAttached(row.text);
    split.set(row, s = { of: row.text, a: a && { text: a.text, pics: a.files.map((file) => ({ format: "png", width: ATTACHED_SIDE, height: ATTACHED_SIDE, digest: digestOf(file), index: 0, file, attached: true })) } });
  }
  return s.a;
}
export const picsOf = (row) => { const a = attached(row); return a ? [...(row.pics ?? []), ...a.pics] : row?.pics; };
export const saidText = (row) => attached(row)?.text ?? row.text;
export const showsPictures = (row) => drawable(picsOf(row)).length > 0;

export function fitSize(p, maxW, maxH) {
  const w = Number(p?.width), h = Number(p?.height);
  if (!(w > 0 && h > 0) || !(maxW > 0 && maxH > 0)) return null;
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

export function stripLayout(pics, width, folded = false) {
  const all = drawable(pics), shown = all.slice(0, PIC_MAX), n = all.length - shown.length;
  const maxH = folded ? PIC_FOLDED_H : PIC_H, maxW = Math.max(1, Math.min(PIC_W, Math.floor(width)));
  const boxes = shown.map((p) => fitSize(p, maxW, maxH));
  const tallest = Math.max(0, ...boxes.map((b) => b.h));
  if (n > 0) boxes.push({ w: Math.min(MORE_W, maxW), h: Math.max(MORE_MIN_H, tallest), more: n });
  const tiles = [];
  let more = null, x = 0, y = 0, lineH = 0, w = 0;
  for (const [i, b] of boxes.entries()) {
    if (x > 0 && x + b.w > width) { y += lineH + PIC_GAP; x = 0; lineH = 0; }
    const t = { x, y, w: b.w, h: b.h };
    if (b.more) more = { n: b.more, ...t }; else tiles.push({ i, ...t });
    x += b.w + PIC_GAP; lineH = Math.max(lineH, b.h); w = Math.max(w, x - PIC_GAP);
  }
  return { w, h: boxes.length ? y + lineH : 0, tiles, more, maxH };
}

export function stripHit(layout, x, y) {
  const inside = (t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h;
  const t = layout.tiles.find(inside);
  if (t) return { i: t.i };
  return layout.more && inside(layout.more) ? { more: true } : null;
}

export function imageSource(path, home) {
  return relativeIn(path, home);
}

export const BUSY = 2, STALE_MS = 2000, MAX_KEPT = 600;
export const pictureKey = (log, pic, box) => `${log}|${pic.digest}|${pic.offset ?? pic.file}#${pic.index ?? 0}|${box.w}x${box.h}`;

export class PictureLoader {
  constructor(ask, home = () => null, clock = () => Date.now()) {
    this.ask = ask; this.home = home; this.clock = clock;
    this.state = new Map();
  }

  want(log, pic, box) {
    const key = pictureKey(log, pic, box);
    let s = this.state.get(key);
    if (!s) {
      if (this.state.size >= MAX_KEPT) for (const [k, x] of this.state) if (x.state !== "busy") this.state.delete(k);
      s = { state: "wait", src: null, log, pic, box };
      this.state.set(key, s);
    }
    s.at = this.clock();
    return s.state === "ok" ? { src: s.src } : s.state === "fail" ? { failed: true } : {};
  }

  forget(log = null) {
    for (const [k, s] of this.state) if (s.state === "wait" || (log !== null && s.log !== log)) this.state.delete(k);
  }

  tick(done) {
    const now = this.clock();
    const waiting = [...this.state.entries()].filter(([, s]) => s.state === "wait");
    for (const [k, s] of waiting) if (now - s.at > STALE_MS) this.state.delete(k);
    const next = waiting.filter(([, s]) => now - s.at <= STALE_MS).sort((a, b) => b[1].at - a[1].at);
    const started = [];
    const working = () => [...this.state.values()].filter((s) => s.state === "busy" && now - s.asked < HOLD_MS).length;
    for (const s of this.state.values()) if (s.state === "busy" && now - s.asked >= HOLD_MS) s.state = "fail";
    while (working() < BUSY && next.length) {
      const [, s] = next.shift();
      s.state = "busy"; s.asked = now;
      started.push((async () => {
        let line = null;
        try { line = await this.ask(s.log, s.pic, s.box); } catch { line = null; }
        const src = line?.ok === true ? imageSource(line.path, this.home?.()) : null;
        s.state = src ? "ok" : "fail"; s.src = src;
        done?.();
        this.tick(done);
      })());
    }
    return Promise.all(started);
  }
}
