import { expect, test } from "bun:test";
import screens from "./fixtures/ask-screens.json";
import { askOnScreen, cutShort, giveAnswers, isAskScreen, readAsk, shownIndex } from "../cli/modfeed/ask.js";
import { codexCut, codexIndex, giveCodexAnswers, readCodexAsk } from "../cli/modfeed/ask-codex.js";
import { parseConversation, RECOMMENDED_SUFFIXES } from "../cli/modfeed/parsers.js";
import { ASKED, sayAsked } from "../core/asked.js";
import { setLang, tr } from "../core/i18n.js";

const strip = (raw) => { const s = RECOMMENDED_SUFFIXES.find((x) => raw.endsWith(x)); return { label: s ? raw.slice(0, -s.length).trim() : raw, recommended: Boolean(s) }; };
const asked = (qs) => qs.map((q) => ({ text: q.question, header: q.header, multi: Boolean(q.multiSelect), options: q.options.map((o) => ({ ...strip(o.label), detail: o.description })) }));
const KIND = { claude: (s, qs) => shownIndex(readAsk(s), qs), codex: (s, qs) => codexIndex(readCodexAsk(s), qs) };
const swap = (qs, f) => { const c = structuredClone(qs); f(c); return c; };

for (const s of screens.filter((x) => !x.cut && !x.permission)) {
  const qs = asked(s.questions), find = (list) => KIND[s.agent](s.screen, list);
  test(`${s.agent} ${s.name}: the real screen is the question in the log, and nothing else is`, () => {
    expect(find(qs)).toBe(0);
    expect(find(swap(qs, (c) => c[0].options.reverse()))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].text = c[0].text.replace(/.$/u, "!"); }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].text += "x"; }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].options[1].label += "s"; }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].options[1].label = c[0].options[1].label.slice(0, -1); }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].options[1].detail += "x"; }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].options.push({ label: "Extra", detail: "", recommended: false }); }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].options.pop(); c[0].options.pop(); }))).toBe(-1);
    expect(find(swap(qs, (c) => { c[0].multi = !c[0].multi; }))).toBe(-1);
  });
}

test("a window too short for the whole question is refused, and says so", () => {
  const c = screens.find((x) => x.agent === "claude" && x.cut), x = screens.find((y) => y.agent === "codex" && y.cut);
  expect(KIND.claude(c.screen, asked(c.questions))).toBe(-1);
  expect(Boolean(readAsk(c.screen)?.cut) || cutShort(c.screen)).toBe(true);
  expect(KIND.codex(x.screen, asked(x.questions))).toBe(-1);
  expect(codexCut(readCodexAsk(x.screen), asked(x.questions))).toBe(true);
});

const one = screens.find((x) => x.name === "2.1.357 one"), tricky = screens.find((x) => x.name === "2.1.357 tricky");
test("the added choices may be called anything, only at the end and at most two", () => {
  const as = (label) => one.screen.replace("Type something else", label);
  for (const label of ["Type something", "Something new entirely", "\u81ea\u5df1\u5199"]) expect(KIND.claude(as(label), asked(one.questions))).toBe(0);
  const foot = one.screen.indexOf("\n\n", one.screen.indexOf("4. ")), more = (...l) => one.screen.slice(0, foot) + l.map((x, i) => `\n    ${5 + i}. ${x}`).join("") + one.screen.slice(foot);
  expect(KIND.claude(more("Chat about this"), asked(one.questions))).toBe(0);
  expect(KIND.claude(more("Chat about this", "One more"), asked(one.questions))).toBe(-1);
});
test("real options named like the added ones are kept as options", () => {
  const q = askOnScreen(tricky.screen);
  expect(q.options.map((o) => o.label)).toEqual(["Other", "Type something", "Chat about this"]);
  expect(isAskScreen(tricky.screen)).toBe(true);
  expect(isAskScreen("Bash command\n  rm -rf build\nDo you want to proceed?\n\u276f 1. Yes\n  2. No")).toBe(false);
});

const NEW = { foot: "enter to select \u00b7 esc to cancel", own: "Type something else" }, OLD = { foot: "Enter to select \u00b7 \u2191/\u2193 to navigate \u00b7 Esc to cancel", own: "Type something." };
function claudeUi(questions, { words = NEW, onKey = () => {}, own = {} } = {}) {
  const st = { at: 0, cur: 1, picks: questions.map(() => new Set()), own: questions.map((_q, i) => own[i] ?? ""), sent: null, keys: [] };
  const go = (k) => { st.at = k; st.cur = 1; if (k === questions.length && questions.length === 1 && !questions[0].multiSelect) done(); };
  const done = () => { st.sent = questions.map((q, i) => ({ picks: [...st.picks[i]].sort().map((n) => q.options[n - 1].label), own: st.own[i] })); };
  const screen = () => {
    if (st.sent) return "\u276f \n  ? for shortcuts";
    const rule = "\u2500".repeat(60), row = (n, s) => `  ${st.cur === n ? "\u276f" : " "} ${s}`;
    if (st.at === questions.length) return [rule, "  Ask  Submit", "", "  Review", ...questions.flatMap((q, i) => [`  ${q.question}`, `  \u2192 ${[...st.picks[i]].map((n) => q.options[n - 1].label).concat(st.own[i] || []).join(", ")}`]), "", "  Ready to submit your answers?", "  \u276f 1. Submit answers", "    2. Cancel", "", "  " + words.foot].join("\n");
    const q = questions[st.at], n = q.options.length, box = (i) => (q.multiSelect ? `[${st.picks[st.at].has(i) || (i === n + 1 && st.own[st.at]) ? "\u2714" : " "}] ` : "");
    return [rule, `  Ask \u00b7 ${q.header}`, "", "  " + q.question, ...q.options.flatMap((o, i) => [row(i + 1, `${i + 1}. ${box(i + 1)}${o.label}`), "       " + o.description]), row(n + 1, `${n + 1}. ${box(n + 1)}${st.own[st.at] || words.own}`), ...(q.multiSelect ? [`  ${st.cur === n + 2 ? "\u276f" : " "}   Submit`] : []), "", "  " + (st.cur === n + 1 ? "enter to submit \u00b7 esc to cancel" : words.foot)].join("\n");
  };
  const key = (k) => {
    st.keys.push(k); onKey(st, k);
    if (st.sent) return;
    if (st.at === questions.length) { if (k === "1") done(); return; }
    const q = questions[st.at], n = q.options.length, last = n + (q.multiSelect ? 2 : 1);
    if (k === "down") st.cur = Math.min(last, st.cur + 1);
    else if (k === "up") st.cur = Math.max(1, st.cur - 1);
    else if (k === "ctrl+u" && st.cur === n + 1) st.own[st.at] = "";
    else if (k === "tab") st.cur = last;
    else if (k === "enter" && q.multiSelect && st.cur === last) go(st.at + 1);
    else if (/^\d$/.test(k) && st.cur !== n + 1) {
      if (q.multiSelect) { const s = st.picks[st.at]; if (s.has(+k)) s.delete(+k); else s.add(+k); }
      else if (+k <= n) { st.picks[st.at] = new Set([+k]); go(st.at + 1); } else if (st.own[st.at]) go(st.at + 1); else st.cur = +k;
    } else if (st.cur === n + 1) st.own[st.at] += k;
  };
  return { st, read: async () => ({ ok: true, text: screen() }), press: async (ks) => { ks.forEach(key); return true; }, say: async (t) => { st.own[st.at] = t; if (!questions[st.at].multiSelect) go(st.at + 1); return true; } };
}
const fast = { sleep: () => new Promise((r) => setTimeout(r, 0)), stepMs: 250 };
const Q = (name) => screens.find((x) => x.name === "2.1.357 " + name).questions;
const say = async (qs, answers, opts) => { const ui = claudeUi(qs, opts), r = await giveAnswers({ questions: asked(qs), answers, ...ui, ...fast }); return { r, st: ui.st }; };

for (const [name, words] of [["2.1.357 words", NEW], ["old words", OLD], ["words nobody has seen yet", { foot: "press return", own: "Write it yourself" }]]) test(`giving an answer with ${name}`, async () => {
  const each = async (qs, answers, want) => { const { r, st } = await say(qs, answers, { words }); expect(r).toEqual({ result: "sent" }); expect(st.sent).toEqual(want); };
  await each(Q("one"), [{ picks: [2] }], [{ picks: ["Green"], own: "" }]);
  await each(Q("one"), [{ picks: [], other: "Teal" }], [{ picks: [], own: "Teal" }]);
  await each(Q("multi"), [{ picks: [0, 2] }], [{ picks: ["Login", "Export"], own: "" }]);
  await each(Q("three"), [{ picks: [1] }, { picks: [1, 2] }, { picks: [1] }], [{ picks: ["Blue"], own: "" }, { picks: ["\u641c\u7d22", "\u5bfc\u51fa"], own: "" }, { picks: ["Large"], own: "" }]);
});
test("a multi-select takes choices and an own answer together", async () => {
  const { r, st } = await say(Q("multi"), [{ picks: [1], other: "Import" }]);
  expect(r.result).toBe("sent");
  expect(st.sent).toEqual([{ picks: ["Search"], own: "Import" }]);
});
test("an own answer is never typed on a line that is not the own-answer line", async () => {
  const qs = Q("one"), longer = swap(qs, (c) => c[0].options.push({ label: "Black", description: "" })), ui = claudeUi(longer);
  const r = await giveAnswers({ questions: asked(qs), answers: [{ picks: [], other: "Teal" }], ...ui, ...fast });
  expect(r.result).toBe("unconfirmed");
  expect(ui.st.sent).toBe(null);
  expect(ui.st.own).toEqual([""]);
});
test("text left in the own-answer line does not go along with another choice", async () => {
  const { r, st } = await say(Q("one"), [{ picks: [1] }], { own: { 0: "old words" } });
  expect(r.result).toBe("sent");
  expect(st.sent).toEqual([{ picks: ["Blue"], own: "" }]);
});
test("another question on the screen gets no key; one that arrives midway stops the rest", async () => {
  const ui = claudeUi(Q("plain")), r = await giveAnswers({ questions: asked(Q("one")), answers: [{ picks: [1] }], ...ui, ...fast });
  expect(r).toEqual({ result: "changed", message: ASKED.changed });
  expect(ui.st.keys).toEqual([]);
  const turned = await say(Q("three"), [{ picks: [1] }, { picks: [0] }, { picks: [0] }], { onKey: (st) => { if (st.keys.length === 1) st.at = 2; } });
  expect(turned.r).toEqual({ result: "unconfirmed", message: ASKED.partly });
  expect(turned.st.keys).toEqual(["2"]);
});

function codexUi(questions, { at = 0, note = null } = {}) {
  const st = { at, cur: 1, note, notes: {}, picks: {}, sent: null, keys: [] };
  const next = () => { st.picks[st.at] = st.cur; st.notes[st.at] = st.note || undefined; st.note = null; st.cur = 1; if (++st.at === questions.length) st.sent = questions.map((q, i) => ({ pick: q.options[st.picks[i] - 1]?.label ?? null, note: st.notes[i] })); };
  const screen = () => {
    if (st.sent) return "\u203a Ask Codex to do anything";
    const q = questions[st.at], rows = [...q.options.map((o) => [o.label, o.description]), ["None of the above", "Optionally, add details in notes (tab)"]];
    return [`  Question ${st.at + 1}/${questions.length} (1 unanswered)`, "  " + q.question, "", ...rows.map(([l, d], i) => `  ${st.cur === i + 1 ? "\u203a" : " "} ${i + 1}. ${l.padEnd(24)}${d}`), "", ...(st.note === null ? [] : ["  \u203a " + (st.note || "Add notes"), ""]), "  whatever the keys are called"].join("\n");
  };
  const key = (k) => {
    st.keys.push(k);
    if (st.sent) return;
    const n = questions[st.at].options.length + 1;
    if (k === "left" || k === "right") { st.at = Math.max(0, Math.min(questions.length - 1, st.at + (k === "left" ? -1 : 1))); st.note = null; st.cur = 1; }
    else if (k === "esc") { if (st.note === null) throw new Error("esc would stop the agent"); st.note = null; }
    else if (st.note !== null) st.note += k;
    else if (k === "down") st.cur = Math.min(n, st.cur + 1);
    else if (k === "tab") st.note = "";
    else if (/^\d$/.test(k)) { st.cur = +k; next(); }
  };
  return { st, read: async () => ({ ok: true, text: screen() }), press: async (ks) => { ks.forEach(key); return true; }, say: async (t) => { st.note += t; next(); return true; } };
}
const cq = screens.find((x) => x.name === "0.180 notes").questions;
test("codex: each question gets its own answer, from wherever the terminal stands", async () => {
  const give = async (qs, answers, opts) => { const ui = codexUi(qs, opts), r = await giveCodexAnswers({ questions: asked(qs), answers, ...ui, ...fast }); return { r, st: ui.st }; };
  let g = await give(cq, [{ picks: [2] }, { picks: [1] }]);
  expect(g.r).toEqual({ result: "sent" });
  expect(g.st.sent.map((x) => x.pick)).toEqual(["\u7eff", "L"]);
  g = await give(cq, [{ picks: [], other: "mine" }, { picks: [0] }], { at: 1, note: "left over" });
  expect(g.r).toEqual({ result: "sent" });
  expect(g.st.sent).toEqual([{ pick: null, note: "mine" }, { pick: "S", note: undefined }]);
  g = await give(cq, [{ picks: [1], other: "and why" }, { picks: [1] }]);
  expect(g.st.sent).toEqual([{ pick: "\u84dd", note: "and why" }, { pick: "L", note: undefined }]);
  g = await give(cq.slice(0, 1), [{ picks: [1] }]);
  expect(g.st.sent[0].pick).toBe("\u84dd");
  const other = codexUi(cq), r = await giveCodexAnswers({ questions: asked(swap(cq, (c) => c[0].options.reverse())), answers: [{ picks: [0] }, { picks: [0] }], ...other, ...fast });
  expect(r).toEqual({ result: "changed", message: ASKED.changed });
  expect(other.st.keys).toEqual([]);
});

test("the recommended mark is read in simplified Chinese too", () => {
  for (const mark of ["\uff08\u63a8\u8350\uff09", "(\u63a8\u8350)", "\uff08\u5efa\u8bae\uff09", "(\u5efa\u8bae)", "\uff08\u63a8\u85a6\uff09", "\uff08\u5efa\u8b70\uff09"]) {
    const line = { type: "assistant", uuid: "u1", timestamp: "2026-12-24T00:00:00Z", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "AskUserQuestion", input: { questions: [{ question: "q?", header: "h", multiSelect: false, options: [{ label: "A" + mark, description: "d" }, { label: "B", description: "e" }] }] } }] } };
    const items = parseConversation([JSON.stringify(line)]).items, found = JSON.stringify(items);
    expect(found).toContain('"label":"A","detail":"d","recommended":true');
  }
});

test("every reason an answer did not go out is said in Chinese, with the way around it", () => {
  setLang("zh");
  try {
    for (const m of [...Object.values(ASKED), 'Option "a, b" contains a comma that the terminal\'s question screen cannot show.', "Your own answer to question 2 contains a comma that the terminal's question screen cannot show."]) {
      const said = sayAsked(m, tr);
      expect(said).toMatch(/[\u4e00-\u9fff]/);
      if (m !== ASKED.busy) expect(said).toContain("\u7ec8\u7aef");
    }
    expect(sayAsked('Option "a, b" contains a comma that the terminal\'s question screen cannot show.', tr)).toContain("\u300ca, b\u300d");
    expect(sayAsked("something else", tr)).toBe("something else");
  } finally { setLang("en"); }
});
