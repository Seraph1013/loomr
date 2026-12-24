import { chains, hands, spelled, squash, Stop } from "./ask.js";
import { ASKED } from "../../core/asked.js";

const COUNT = /^\D{1,24}(\d+)\/(\d+)(?!\d)/, NOTE = /^[\s\u00a0]*\u203a/, GAP = /[\s\u00a0]{2,}/g, EXTRA_MOST = 1, MOVES = 24;
const blank = (l) => squash(l) === "";

function halves(line) {
  const out = [[squash(line), ""]];
  if (/^[\s\u00a0]{8,}/.test(line)) out.push(["", squash(line)]);
  const said = line.trimStart(), pad = line.length - said.length;
  for (const m of line.matchAll(GAP)) if (m.index >= pad) out.push([squash(line.slice(0, m.index)), squash(line.slice(m.index))]);
  return out;
}
function fills(lines, label, detail) {
  const go = (i, a, b) => {
    if (i === lines.length) return a === label.length && b === detail.length;
    return halves(lines[i]).some(([l, r]) => label.startsWith(l, a) && detail.startsWith(r, b) && go(i + 1, a + l.length, b + r.length));
  };
  return go(0, 0, 0);
}
const blockIs = (lines, o) => spelled(o).some((label) => fills(lines, label, squash(o.detail)));

export function readCodexAsk(screen) {
  const all = String(screen ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
  while (all.length && blank(all.at(-1))) all.pop();
  for (const chain of chains(all, "\u203a", 1)) {
    const tail = all.slice(chain.at(-1).i + 1), stop = tail.findIndex(blank), rest = stop < 0 ? [] : tail.slice(stop);
    const parts = [];
    for (const l of rest) if (blank(l)) parts.push([]); else parts.at(-1).push(l);
    const told = parts.filter((p) => p.length), note = told.length && NOTE.test(told[0][0]) ? told.shift() : null;
    if (told.length !== 1) continue;
    const heads = [];
    for (let i = chain[0].i - 1; i >= 0; i--) {
      const m = COUNT.exec(all[i].trim());
      if (m) heads.push({ at: Number(m[1]), of: Number(m[2]), text: squash(all.slice(i + 1, chain[0].i).join("")) });
    }
    if (!heads.length) continue;
    const cursor = chain.findIndex((h) => h.cursor);
    return { heads, note, cursor: cursor < 0 ? null : cursor + 1, blocks: chain.map((h, k) => [h.rest, ...all.slice(h.i + 1, chain[k + 1]?.i ?? h.i + 1 + (stop < 0 ? tail.length : stop))].filter((l) => !blank(l))) };
  }
  return null;
}

const headed = (ask, q, i, n) => squash(q.text) !== "" && ask.heads.some((h) => h.at === i + 1 && h.of === n && h.text === squash(q.text));
export function codexIndex(ask, questions) {
  if (!ask) return -1;
  return questions.findIndex((q, i) => {
    const n = q.options.length, extra = ask.blocks.length - n;
    return n > 0 && !q.multi && extra >= 0 && extra <= EXTRA_MOST && headed(ask, q, i, questions.length) && q.options.every((o, k) => blockIs(ask.blocks[k], o));
  });
}
export const codexCut = (ask, questions) => Boolean(ask) && questions.some((q, i) => headed(ask, q, i, questions.length) && ask.blocks.length < q.options.length && q.options.slice(0, ask.blocks.length).every((o, k) => blockIs(ask.blocks[k], o)));

export async function giveCodexAnswers({ questions, answers, read, press, say, ...times }) {
  const h = hands({ read, press, say, parse: readCodexAsk, ...times }), index = (a) => codexIndex(a, questions), last = questions.length - 1;
  try {
    let ask = await h.look();
    if (!ask || index(ask) < 0) return { result: "changed", message: codexCut(ask, questions) ? ASKED.cut : ASKED.changed };
    for (let k = 0; k <= last; k++) {
      const n = questions[k].options.length, own = String(answers[k].other ?? "").trim(), here = (a) => index(a) === k;
      for (let i = 0; index(ask) !== k || ask.note; i++) {
        const was = index(ask);
        if (was < 0 || i > MOVES) throw new Stop();
        if (ask.note) { await h.push("esc"); ask = await h.until((a) => index(a) === was && !a.note); continue; }
        await h.push(was < k ? "right" : "left");
        ask = await h.until((a) => index(a) >= 0 && index(a) !== was);
      }
      if (own) {
        const row = (answers[k].picks[0] ?? n) + 1;
        if (ask.blocks.length < row) return { result: h.pressed() ? "unconfirmed" : "failed", message: ASKED.noOwn };
        for (let i = 0; ask.cursor !== row; i++) {
          if (i > MOVES || ask.cursor === null) throw new Stop();
          const was = ask.cursor;
          await h.push(was < row ? "down" : "up");
          ask = await h.until((a) => here(a) && a.cursor !== was);
        }
        await h.push("tab");
        await h.until((a) => here(a) && a.note && a.cursor === row);
        h.type(own);
      } else await h.push(String(answers[k].picks[0] + 1));
      let gone = 0;
      ask = await h.until((a) => {
        gone = a === null ? gone + 1 : 0;
        return k < last ? index(a) === k + 1 : gone > 5;
      });
    }
    return { result: "sent" };
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return h.pressed() ? { result: "unconfirmed", message: ASKED.partly } : { result: "changed", message: ASKED.changed };
  }
}
