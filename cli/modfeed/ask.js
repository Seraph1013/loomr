import { RECOMMENDED_SUFFIXES } from "./parsers.js";
import { ASKED } from "../../core/asked.js";

const RULE = /^[\s\u00a0]*\u2500{10,}[\s\u00a0]*$/, GUTTER = /^[\s\u00a0]*\u2502 ?/, HEAD = /^([\s\u00a0]*(?:[\u276f\u203a][\s\u00a0]*)?)(\d+)\.[\s\u00a0]+(?:\[([^\]]?)\][\s\u00a0]+)?(.*)$/, MORE = /^[\s\u00a0]*[\u2191\u2193]\s*\d+\s+\D+$/;
const ENTRY = /^typesomething(?:else)?\.?$/i, CHAT = /^chataboutthis$/i, OTHER = /^other$/i, FOOT = /entertoselect|entertosubmit|entertoconfirm|spacetotoggle|esctocancel|escskip/i;
const EXTRA_MOST = 2, STEP_MS = 3000, TYPE_MS = 8000, LOOK_MS = 70, SETTLE_MS = 150, MOVES = 12;
export const squash = (s) => String(s ?? "").normalize("NFC").replace(/[\s\u00a0\u200b\ufffd]+/g, "");
const blank = (l) => squash(l) === "";

export function* chains(all, arrow, least) {
  const heads = all.map((l, i) => { const m = HEAD.exec(l); return m ? { i, col: m[1].length, n: Number(m[2]), box: m[3], rest: m[4], cursor: [...arrow].some((c) => m[1].includes(c)) } : null; }).filter(Boolean);
  for (let last = heads.length - 1; last >= 0; last--) {
    const chain = [heads[last]];
    for (let j = last - 1; j >= 0 && chain[0].n > 1; j--) if (heads[j].col === chain[0].col && heads[j].n === chain[0].n - 1) chain.unshift(heads[j]);
    if (chain[0].n === 1 && chain.length >= least) yield chain;
  }
}

export function readAsk(screen) {
  const all = String(screen ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
  while (all.length && blank(all.at(-1))) all.pop();
  for (const chain of chains(all, "\u276f", 2)) {
    const from = all.slice(0, chain[0].i).findLastIndex((l) => RULE.test(l)) + 1, above = all.slice(from, chain[0].i), after = all.slice(chain.at(-1).i + 1);
    const start = above.findIndex((l) => !blank(l)), gap = start < 0 ? -1 : above.findIndex((l, i) => i > start && blank(l)), bare = start < 0 || gap < 0 || above.slice(gap).every(blank);
    const title = start < 0 ? "" : above[start].trim(), body = start < 0 ? [] : above.slice(bare ? start + 1 : gap);
    const blocks = chain.map((h, k) => {
      const lines = [h.rest, ...all.slice(h.i + 1, chain[k + 1]?.i ?? all.length)].filter((l) => !RULE.test(l));
      const stop = k === chain.length - 1 ? lines.findIndex((l, i) => i > 0 && blank(l)) : -1;
      return (stop < 0 ? lines : lines.slice(0, stop)).filter((l) => !blank(l));
    });
    const at = chain.findIndex((h) => h.cursor);
    return {
      title, text: body.map((l) => l.replace(GUTTER, "")).filter((l) => !blank(l)), blocks,
      checks: chain.some((h) => h.box !== undefined) ? chain.map((h) => h.box !== undefined && !blank(h.box)) : null,
      cursor: at >= 0 ? at + 1 : after.some((l) => /^[\s\u00a0]*\u276f/.test(l)) ? "after" : null,
      foot: squash(all.slice(all.findLastIndex(blank) + 1).join("")), cut: all.slice(from).some((l) => MORE.test(l)), whole: squash(all.slice(from).join("\n")),
    };
  }
  return null;
}

export const cutShort = (screen) => { const l = String(screen ?? "").trimEnd().split("\n").slice(-60).map((x) => x.replace(/\r$/, "")); return l.some((x) => MORE.test(x)) && FOOT.test(squash(l.slice(-3).join(""))); };
export const spelled = (o) => { const label = String(o.label ?? ""), all = o.recommended ? RECOMMENDED_SUFFIXES.map((s) => label + s) : [label]; return all.map(squash); };
function blockIs(lines, o) {
  const detail = squash(o.detail), whole = squash(lines.join(""));
  if (o.exact !== undefined) return whole === o.exact;
  for (const label of spelled(o)) {
    if (whole !== label + detail) continue;
    if (!detail) return true;
    for (let k = 1, said = ""; k < lines.length; k++) { said += squash(lines[k - 1]); if (said === label) return true; }
  }
  return false;
}
function fits(ask, q) {
  let marks = 0;
  return q.options.every((o, i) => {
    if (blockIs(ask.blocks[i], o)) return true;
    const plain = ask.checks ? null : unticked(ask.blocks[i]);
    return Boolean(plain) && ++marks === 1 && blockIs(plain, o);
  });
}
const TICK = /[\s\u00a0]+\u2714[\s\u00a0]*$/;
const ticked = (lines) => lines.findIndex((l) => TICK.test(l));
const unticked = (lines) => { const at = ticked(lines); return at < 0 ? null : lines.map((l, i) => (i === at ? l.replace(TICK, "") : l)); };
export function showsQuestion(ask, q) {
  const n = q.options.length, extra = ask ? ask.blocks.length - n : -1;
  if (!ask || ask.cut || !n || extra < 0 || extra > EXTRA_MOST || Boolean(ask.checks) !== Boolean(q.multi)) return false;
  return squash(ask.text.join("")) === squash(q.text) && squash(q.text) !== "" && fits(ask, q);
}
export function shownIndex(ask, questions) {
  const hits = questions.map((q, i) => (showsQuestion(ask, q) ? i : -1)).filter((i) => i >= 0);
  return hits.length === 1 ? hits[0] : -1;
}

const joined = (lines) => lines.map((l) => l.trim()).reduce((a, b) => a + (/[\u2e80-\uffef]$/.test(a) && /^[\u2e80-\uffef]/.test(b) ? "" : " ") + b, "").trim();
export const isAskScreen = (screen) => { const a = readAsk(screen); return Boolean(a) && (/^(?:Ask\b|[\u2190\u2610\u2611\u2612\u2713\u2714])/.test(a.title) || a.blocks.slice(-2).some((b) => ENTRY.test(squash(b.join(""))) || CHAT.test(squash(b.join(""))))); };
export function askOnScreen(screen) {
  const ask = readAsk(screen);
  if (!ask || !ask.text.length || !FOOT.test(ask.foot)) return null;
  const said = ask.blocks.map((b) => squash(b.join(""))), m = said.length;
  const n = m - (CHAT.test(said[m - 1]) && ENTRY.test(said[m - 2]) ? 2 : ENTRY.test(said[m - 1]) || (OTHER.test(said[m - 1]) && ask.blocks.some((b) => b.length > 1)) ? 1 : 0);
  if (n < 1) return null;
  const options = ask.blocks.slice(0, n).map((b, i) => {
    const raw = b[0].trim(), suffix = RECOMMENDED_SUFFIXES.find((s) => raw.endsWith(s));
    return { label: suffix ? raw.slice(0, -suffix.length).trim() : raw, detail: joined(b.slice(1)), recommended: Boolean(suffix), exact: said[i] };
  });
  const header = (/^Ask\s*\u00b7\s*(.+)$/.exec(ask.title) ?? /[\u2610\u2714\u2713]\s*(.+?)(?:\s{2,}.*)?$/.exec(ask.title))?.[1]?.trim() ?? "";
  return { header, text: joined(ask.text), multi: Boolean(ask.checks), options };
}

export function listOnScreen(screen) {
  const all = String(screen ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
  while (all.length && blank(all.at(-1))) all.pop();
  const chain = chains(all, "\u276f\u203a", 2).next().value;
  if (!chain) return null;
  const tail = all.slice(chain.at(-1).i + 1), stop = tail.findIndex((l) => blank(l) || RULE.test(l) || FOOT.test(squash(l)));
  if (!FOOT.test(squash(tail.join(""))) || tail.filter((l) => !blank(l)).length > 12) return null;
  const rows = chain.map((h, k) => ({ label: h.rest.trim(), detail: joined(all.slice(h.i + 1, chain[k + 1]?.i ?? h.i + 1 + (stop < 0 ? tail.length : stop)).filter((l) => !blank(l))) }));
  const plain = (r) => [ENTRY, CHAT, OTHER].some((re) => re.test(squash(r.label)));
  let n = rows.length;
  while (n > 1 && plain(rows[n - 1])) n--;
  return { above: all.slice(0, chain[0].i), rows: rows.slice(0, n), own: n < rows.length && ENTRY.test(squash(rows[n].label)) };
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export class Stop extends Error {}

export function hands({ read, press, say, parse, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stepMs = STEP_MS }) {
  let pressed = false, wait = stepMs, refused = false;
  const look = async () => { const r = await read(); return r.ok ? parse(r.text) : undefined; };
  const until = async (ok) => {
    const end = Date.now() + wait;
    for (;;) {
      const ask = await look();
      if (ask !== undefined && ok(ask)) return ask;
      if (refused || Date.now() >= end) throw new Stop();
      await sleep(LOOK_MS);
    }
  };
  const push = async (...keys) => { if (!keys.length) return; pressed = true; refused = false; wait = stepMs; if (!(await press(keys))) throw new Stop(); };
  const type = (text) => { pressed = true; wait = Math.max(stepMs, stepMs === STEP_MS ? TYPE_MS : 0); refused = false; Promise.resolve(say(text)).then((ok) => { refused = !ok; }, () => { refused = true; }); };
  return { look, until, push, type, sleep, pressed: () => pressed };
}

export async function giveAnswers({ questions, answers, read, press, say, ...times }) {
  const { look, until, push, type, sleep, pressed } = hands({ read, press, say, parse: readAsk, ...times }), index = (ask) => shownIndex(ask, questions);
  const last = questions.length - 1, reviewed = (a) => Boolean(a) && index(a) < 0 && a.blocks.length === 2 && a.cursor === 1 && !a.checks;
  const past = async (k) => {
    let none = 0;
    return until((a) => {
      none = a === null ? none + 1 : 0;
      if (k < last) return index(a) >= 0 && index(a) !== k;
      return last > 0 || questions[k].multi ? reviewed(a) || none > 5 || (last === 0 && a && index(a) < 0) : index(a) !== k;
    });
  };
  let ask = null;
  const written = (n) => Boolean(ask.blocks[n]) && (ticked(ask.blocks[n]) >= 0 || !ENTRY.test(squash(ask.blocks[n][0] ?? "")));
  const clear = async (n, k, sure) => {
    const was = squash(ask.blocks[n].join(""));
    await push("ctrl+u");
    await sleep(SETTLE_MS);
    ask = await until((a) => index(a) === k && a.cursor === n + 1 && (!sure || squash(a.blocks[n].join("")) !== was));
  };
  try {
    ask = await look();
    if (!ask || index(ask) < 0) return { result: "changed", message: ask?.cut ? ASKED.cut : ASKED.changed };
    for (let k = 0; k <= last; k++) {
      const q = questions[k], n = q.options.length, picks = [...new Set(answers[k].picks)], own = String(answers[k].other ?? "").trim(), here = (a) => index(a) === k;
      for (let i = 0; index(ask) !== k; i++) {
        const was = index(ask);
        if (was < 0 || i >= questions.length) throw new Stop();
        await push(was < k ? "right" : "left");
        ask = await until((a) => index(a) >= 0 && index(a) !== was);
      }
      if (own && ask.blocks.length <= n) return { result: pressed() ? "unconfirmed" : "failed", message: ASKED.noOwn };
      const moveTo = async (ok, key) => {
        for (let i = 0; !ok(ask.cursor); i++) {
          if (i >= MOVES) throw new Stop();
          const was = ask.cursor;
          await push(key);
          ask = await until((a) => here(a) && a.cursor !== was);
        }
      };
      const onRow = (c) => typeof c === "number" && c <= n;
      const toOwn = async () => {
        if (!onRow(ask.cursor)) await moveTo(onRow, "up");
        const foot = ask.foot;
        await moveTo((c) => c === n + 1, "down");
        if (ask.foot === foot) throw new Stop();
      };
      if (!q.multi) {
        if (written(n) || ask.cursor === n + 1) { const sure = ticked(ask.blocks[n]) >= 0; await toOwn(); await clear(n, k, sure); }
        if (!own) {
          if (!onRow(ask.cursor)) await moveTo(onRow, "up");
          await push(String(picks[0] + 1));
        } else {
          if (ask.cursor !== n + 1) await toOwn();
          type(own);
        }
        ask = await past(k);
        continue;
      }
      if (!onRow(ask.cursor)) await moveTo(onRow, "up");
      const want = ask.checks.map((on, i) => (i < n ? picks.includes(i) : i === n && own ? on : false));
      const flip = ask.checks.flatMap((on, i) => (on !== want[i] ? [String(i + 1)] : []));
      await push(...flip);
      if (flip.length) ask = await until((a) => here(a) && a.checks && same(a.checks, want));
      if (own) {
        await toOwn();
        if (written(n)) await clear(n, k, false);
        type(own);
        want[n] = true;
        ask = await until((a) => here(a) && a.checks && same(a.checks, want) && a.blocks[n].some((_l, i) => squash(a.blocks[n].slice(0, i + 1).join("")) === squash(own)));
      }
      if (ask.cursor !== "after") { await push("tab"); ask = await until((a) => !here(a) || a.cursor === "after"); }
      if (here(ask)) await push("enter");
      ask = await past(k);
    }
    if (questions.length === 1 && !questions[0].multi) return { result: "sent" };
    if (!ask) return { result: "sent" };
    const said = questions.every((q, k) => [...answers[k].picks.map((p) => q.options[p].label), String(answers[k].other ?? "").trim()].every((s) => ask.whole.includes(squash(s))));
    if (!reviewed(ask) || !said) { if (last === 0 && !reviewed(ask)) return { result: "sent" }; throw new Stop(); }
    const whole = ask.whole;
    await push("1");
    await until((a) => a?.whole !== whole);
    return { result: "sent" };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return pressed() ? { result: "unconfirmed", message: ASKED.partly } : { result: "changed", message: ASKED.changed };
  }
}
