import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CLEAR } from "../../core/design.js";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { Cards, wanted, answersFor, draftFor } from "../../mods/loomr/cards.js";
import { KEY_AGENT } from "../../mods/loomr/state.js";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command });
const end = { type: "end", ok: true };
const T = new Proxy({}, { get: (_t, k) => `#${k}` });
const approval = { type: "card", kind: "approval", request: "toolu_1", title: "Bash command", command: "rm -rf build", tool: "Bash" };
const question = { type: "card", kind: "question", request: "toolu_q", unread: 0, question: { toolUseId: "toolu_q", state: "pending", delivery: "picker", questions: [
  { id: "a", header: "Color", text: "Pick a color?", multi: false, options: [{ label: "Red", detail: "warm", recommended: true }, { label: "Blue" }] },
  { id: "b", header: "Sizes", text: "Which sizes?", multi: true, options: [{ label: "S" }, { label: "M" }, { label: "L" }] }] } };

let cardNow, acts;
beforeEach(() => {
  reset(); acts = []; cardNow = approval;
  fake.spaces = [space()];
  fake.agents = [agent("t1", "blocked")];
  fake.exec = (_c, args) => {
    if (args[0] === "card") return jl(header("card"), cardNow ?? { type: "card" }, end);
    if (args[0] === "approve" || args[0] === "answer") { acts.push(args); const r = fake.result ?? "sent"; if (r === "sent") cardNow = null; return jl(header(args[0]), { type: "done", result: r, message: fake.message ?? null }, end); }
    return jl(header(args[0]), end);
  };
});

test("wanted: a blocked agent, or a log that ends with a pending call", () => {
  assert.equal(wanted(agent("t", "blocked"), []), true);
  assert.equal(wanted(agent("t", "working"), [{ k: "perm", perm: { state: "pending" } }]), true);
  assert.equal(wanted(agent("t", "working"), [{ k: "perm", perm: { state: "resolved" } }]), false);
  assert.equal(wanted(agent("t", "idle"), [{ k: "question", question: { state: "pending" } }, { k: "perm", perm: { state: "resolved" } }]), false);
  assert.equal(wanted(null, []), false);
});

test("answersFor: one per question, picks sorted, other text; null while one is empty", () => {
  const q = question.question;
  assert.equal(answersFor(q, new Map([[0, new Set([0])]]), new Map()), null);
  assert.deepEqual(answersFor(q, new Map([[0, new Set([0])], [1, new Set([2, 0])]]), new Map()), [{ picks: [0] }, { picks: [0, 2] }]);
  assert.deepEqual(answersFor(q, new Map([[0, new Set([1])]]), new Map([[1, " XL "]])), [{ picks: [1] }, { picks: [], other: "XL" }]);
});

test("approval card: Allow once sends approve --allow with the card's request, then the card goes", async () => {
  const cx = fakeCx(); const c = new Cards();
  await c.poll(cx, "t1", true);
  let el = c.view("t1", T);
  assert.match(textOf(el), /Bash command.*rm -rf build/);
  byId(el, "card-allow")._h.on_click({}, cx); await cx.settle();
  assert.deepEqual(acts[0].slice(0, 6), ["approve", "--terminal", "t1", "--request", "toolu_1", "--allow"]);
  assert.equal(c.view("t1", T), null);
});

test("Deny sends --deny; a changed card shows the new one with a note", async () => {
  const cx = fakeCx(); const c = new Cards();
  await c.poll(cx, "t1", true);
  fake.result = "changed"; const later = { ...approval, request: "toolu_2", command: "git push" };
  const exec0 = fake.exec; fake.exec = (cmd, args) => { const r = exec0(cmd, args); if (args[0] === "approve") cardNow = later; return r; };
  byId(c.view("t1", T), "card-deny")._h.on_click({}, cx); await cx.settle();
  assert.ok(acts[0].includes("--deny"));
  const el = c.view("t1", T);
  assert.match(textOf(el), /git push/);
  assert.match(textOf(byId(el, "card-note")), /changed on screen/);
});

test("question card: one question at a time; a one-choice pick goes on; Back; Send answer on the last", async () => {
  cardNow = question;
  const cx = fakeCx(); const c = new Cards();
  await c.poll(cx, "t1", true);
  let el = c.view("t1", T);
  assert.match(textOf(el), /question 1 of 2.*Pick a color\?.*Red.*Recommended/);
  assert.doesNotMatch(textOf(el), /Which sizes/);
  assert.equal(byId(el, "card-next")._h.on_click, undefined, "Next is off until the question has an answer");
  byId(el, "card-q0-o1")._h.on_click({}, cx);
  el = c.view("t1", T);
  assert.match(textOf(el), /question 2 of 2.*Which sizes\?/);
  byId(el, "card-back")._h.on_click({}, cx); await cx.settle();
  assert.match(textOf(c.view("t1", T)), /Pick a color/);
  byId(c.view("t1", T), "card-dot-1")._h.on_click({}, cx);
  el = c.view("t1", T);
  assert.equal(byId(el, "card-answer")._h.on_click, undefined, "Send is off until each question has an answer");
  byId(el, "card-q1-o0")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q1-o2")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-answer")._h.on_click({}, cx); await cx.settle();
  const i = acts[0].indexOf("--answers");
  assert.deepEqual(JSON.parse(acts[0][i + 1]), [{ picks: [1] }, { picks: [0, 2] }]);
  assert.ok(acts[0].includes("toolu_q"));
});

test("a question with unread ones: Show all reads every question (card --all), then Send answer shows", async () => {
  const first = { ...question, unread: 1, question: { ...question.question, questions: question.question.questions.slice(0, 1) } };
  cardNow = first;
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  let el = c.view("t1", T);
  assert.match(textOf(el), /Show all 2 questions.*1 more question follows/);
  assert.equal(byId(el, "card-answer"), null);
  fake.exec = ((prev) => (cmd, args) => args.includes("--all") ? (acts.push(args), jl(header("card"), question, end)) : prev(cmd, args))(fake.exec);
  byId(el, "card-all")._h.on_click({}, cx); await cx.settle();
  assert.ok(acts.some((a) => a.includes("--all")));
  await c.poll(cx, "t1", true, true);
  el = c.view("t1", T);
  assert.match(textOf(el), /question 1 of 2/);
  assert.ok(byId(el, "card-next"));
});

test("keys: 1-9 pick in the first open question, Enter sends; approval 1 allows, 2 denies", async () => {
  cardNow = question;
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  const key = (k, mods = {}) => c.key_down({ key: k, modifiers: mods }, cx, "t1");
  assert.equal(key("enter"), false, "nothing picked yet");
  assert.equal(key("2"), true, "picks Blue and goes on to question 2");
  assert.equal(key("1", { platform: true }), false, "cmd-1 is the tab key");
  assert.equal(key("7"), false, "no 7th option");
  key("1"); key("3");
  assert.equal(key("enter"), true); await cx.settle();
  const i = acts[0].indexOf("--answers");
  assert.deepEqual(JSON.parse(acts[0][i + 1]), [{ picks: [1] }, { picks: [0, 2] }]);
  cardNow = approval; await c.poll(cx, "t1", true, true);
  assert.equal(key("2"), true); await cx.settle();
  assert.ok(acts.at(-1).includes("--deny"));
});

test("not wanted: the card is dropped and card is not read", async () => {
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  const before = log.exec.length;
  await c.poll(cx, "t1", false);
  assert.equal(c.card("t1"), null);
  assert.equal(log.exec.length, before);
});

test("no view makes input state while it draws (herdr-app refuses it)", async () => {
  const { made } = await import("./stub/ui.mjs");
  const { ChatView } = await import("../../mods/loomr/chat.js");
  cardNow = { ...question };
  fake.exec = (_c, args) => args[0] === "card" ? jl(header("card"), cardNow, end)
    : args[0] === "feed" ? jl(header("feed"), { type: "log", agent: "claude", path: "/l", start: 0, size: 1, cursor: "c" }, { type: "splice", at: 0, count: 1 }, { type: "row", id: "u1", k: "user", text: "hi" }, end)
    : jl(header(args[0]), end);
  fake.agents = [agent("t1", "blocked"), agent("t2", "blocked")];
  const cx = fakeCx(); const chat = new ChatView(cx);
  await chat.tick(cx); await cx.settle();
  const before = made.textarea;
  chat.render(cx);
  fake.shared[KEY_AGENT] = "t2"; await chat.tick(cx); await cx.settle();
  chat.render(cx);
  assert.equal(made.textarea, before);
});

test("a question with unread ones never reads the others without a click", async () => {
  cardNow = { ...question, unread: 1, question: { ...question.question, questions: question.question.questions.slice(0, 1) } };
  let alls = 0;
  fake.exec = ((prev) => (cmd, args) => args.includes("--all") ? (alls++, jl(header("card"), question, end)) : prev(cmd, args))(fake.exec);
  const cx = fakeCx(); const c = new Cards();
  await c.poll(cx, "t1", true); await cx.settle();
  await c.poll(cx, "t1", true, true); await cx.settle();
  assert.equal(alls, 0, "no keys on a timer");
  assert.ok(byId(c.view("t1", T), "card-all"));
});

test("the card has one hairline; Next and Send sit at the right end, after the hint", async () => {
  cardNow = question;
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  const el = c.view("t1", T);
  assert.equal(el._a.border, 1);
  const row = (function find(n) { return n?.kids?.some?.((k) => k._a?.id === "card-next") ? n : (n?.kids ?? []).map(find).find(Boolean); })(el);
  const ids = row.kids.map((k) => k._a?.id ?? (textOf(k).includes("picks") ? "hint" : "gap"));
  assert.equal(ids.at(-1), "card-next");
  assert.ok(ids.indexOf("hint") < ids.indexOf("card-next"));
});

test("two views of one card: Show all in one, both show every question", async () => {
  cardNow = { ...question, unread: 1, question: { ...question.question, questions: question.question.questions.slice(0, 1) } };
  let alls = 0;
  fake.exec = ((prev) => (cmd, args) => args.includes("--all") ? (alls++, jl(header("card"), question, end)) : prev(cmd, args))(fake.exec);
  const cx = fakeCx(); const a = new Cards(), b = new Cards();
  await a.poll(cx, "t1", true); await b.poll(cx, "t1", true);
  byId(a.view("t1", T), "card-all")._h.on_click({}, cx); await cx.settle();
  await b.poll(cx, "t1", true, true); await cx.settle();
  assert.equal(alls, 1);
  assert.match(textOf(b.view("t1", T)), /question 1 of 2/);
});

test("own answer: a row like the options; clicks and keys in it stay in the text box", async () => {
  cardNow = question;
  const cx = fakeCx(); const c = new Cards(cx); await c.poll(cx, "t1", true);
  const row = byId(c.view("t1", T), "card-q0-other");
  assert.match(textOf(row), /3/, "numbered after the options");
  let stopped = 0; const ecx = { ...cx, stop_propagation() { stopped++; } };
  row._h.on_mouse_down?.({}, ecx);
  row._h.on_key_down({ key: "1", modifiers: {} }, ecx);
  assert.equal(stopped, 2, "the card neither takes the focus nor picks option 1");
  assert.equal(c.byAgent.get("t1").picks.size, 0);
});

test("the number after the options moves the keyboard into the own-answer box", async () => {
  cardNow = question;
  const cx = fakeCx(); const c = new Cards(cx); await c.poll(cx, "t1", true);
  let focused = 0; c.others[0].focus = () => { focused++; };
  assert.equal(c.key_down({ key: "3", modifiers: {} }, cx, "t1"), true);
  assert.equal(focused, 1);
});

test("another agent in the pane: the card says so, nothing sent", async () => {
  cardNow = approval;
  fake.result = "changed"; fake.message = "another agent is in this pane now; nothing was sent";
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-allow")._h.on_click({}, cx); await cx.settle();
  assert.match(textOf(byId(c.view("t1", T), "card-note")), /Another agent is in this pane now/);
});

test("another agent after some keys went in: the card keeps the message, not 'Nothing was sent'", async () => {
  cardNow = approval;
  fake.result = "changed"; fake.message = "Another agent is in this pane now. Some keys may already be in: check the terminal.";
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-allow")._h.on_click({}, cx); await cx.settle();
  const note = textOf(byId(c.view("t1", T), "card-note"));
  assert.match(note, /Some keys may already be in: check the terminal/);
  assert.doesNotMatch(note, /Nothing was sent/);
});

test("an approval already answered and still on screen: buttons off, 1 and 2 do nothing, it says so", async () => {
  const cx = fakeCx(); const c = new Cards();
  fake.result = "unconfirmed"; fake.message = "no answer in time; the key may still arrive";
  await c.poll(cx, "t1", true);
  const exec0 = fake.exec; fake.exec = (cmd, args) => { const r = exec0(cmd, args); if (args[0] === "approve") cardNow = { ...approval, answered: true }; return r; };
  byId(c.view("t1", T), "card-allow")._h.on_click({}, cx); await cx.settle();
  assert.equal(acts.length, 1);
  const el = c.view("t1", T);
  assert.match(textOf(el), /may still arrive/);
  assert.equal(byId(el, "card-allow")._h.on_click, undefined, "Allow is off");
  assert.equal(byId(el, "card-deny")._h.on_click, undefined, "Deny is off");
  assert.match(textOf(el), /Answer sent/);
  assert.equal(c.key_down({ key: "1", keystroke: { key: "1" } }, cx, "t1"), false);
  await cx.settle();
  assert.equal(acts.length, 1, "no second approve");
  fake.message = undefined; fake.result = undefined;
});

test("an agent Flockbook cannot tell apart: the card shows the sidecar's reason, not 'another agent'", async () => {
  const cx = fakeCx(); const c = new Cards();
  await c.poll(cx, "t1", true);
  fake.result = "no-identity"; fake.message = "Flockbook cannot tell this agent from another program in this terminal, so it sends nothing. Use the terminal.";
  byId(c.view("t1", T), "card-allow")._h.on_click({}, cx); await cx.settle();
  const note = textOf(byId(c.view("t1", T), "card-note"));
  assert.match(note, /cannot tell this agent/);
  assert.doesNotMatch(note, /Another agent/);
  fake.result = undefined; fake.message = undefined;
});

test("another press was being handled at the same moment: it says press again, and the buttons stay on", async () => {
  cardNow = approval;
  const cx = fakeCx(); const c = new Cards(); await c.poll(cx, "t1", true);
  const n = acts.length;
  fake.result = "busy"; fake.message = "Another press was being handled at the same moment, so this one sent nothing. Press again.";
  byId(c.view("t1", T), "card-allow")._h.on_click({}, cx); await cx.settle();
  const el = c.view("t1", T);
  assert.match(textOf(byId(el, "card-note")), /Press again/);
  assert.doesNotMatch(textOf(el), /Answer sent/, "not shown as answered");
  fake.result = undefined; fake.message = undefined;
  assert.notEqual(byId(el, "card-allow")._h.on_click, undefined, "Allow is still on");
  byId(el, "card-allow")._h.on_click({}, cx); await cx.settle();
  assert.equal(acts.length, n + 2, "the second press goes to the sidecar");
});

const LABELS = "The terminal's review screen could not show which options were picked (an option with a comma or a ● or → mark, or two options alike). Answer in the terminal.";
const OWN = "Your own answer has a comma, a ● or → mark, or is the same as an option, so the terminal's review screen could not show it. Change it, or answer in the terminal.";

test("a question the review cannot show: Send off from the start, the reason, and Answer in terminal", async () => {
  cardNow = { ...question, blocked: LABELS };
  const cx = fakeCx(); const c = new Cards(cx); await c.poll(cx, "t1", true);
  let el = c.view("t1", T);
  assert.match(textOf(byId(el, "card-blocked")), /review screen could not show/, "said on the first question already");
  byId(el, "card-q0-o1")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q1-o0")._h.on_click({}, cx);
  el = c.view("t1", T);
  assert.equal(byId(el, "card-answer")._h.on_click, undefined, "Send is off");
  assert.equal(c.key_down({ key: "enter", modifiers: {} }, cx, "t1"), false, "Enter sends nothing");
  await cx.settle();
  assert.equal(acts.length, 0, "nothing went to the sidecar");
  byId(el, "card-terminal")._h.on_click({}, cx); await cx.settle();
  assert.equal(log.overlays.length, 1, "the terminal opens");
  assert.match(JSON.stringify(log.overlays[0]), /"terminal":"t1"/);
});

test("an own answer the review cannot show: checked again as it changes, Send off until it is fine", async () => {
  cardNow = question;
  const cards = [];
  fake.exec = (_c, args) => {
    if (args[0] !== "card") return jl(header(args[0]), end);
    cards.push(args);
    const i = args.indexOf("--answers");
    const a = i < 0 ? [] : JSON.parse(args[i + 1]);
    return jl(header("card"), a.some((x) => (x.other ?? "").includes(",")) ? { ...question, blocked: OWN } : question, end);
  };
  const cx = fakeCx(); const c = new Cards(cx); await c.poll(cx, "t1", true);
  assert.ok(!cards[0].includes("--answers"), "nothing typed yet: the labels only");
  byId(c.view("t1", T), "card-q0-o1")._h.on_click({}, cx);
  c.view("t1", T);
  const type = async (text) => { c.others[1].set_value(text); c.others[1]._h.change({}, cx); await c.poll(cx, "t1", true); };
  await type("x, y");
  const last = () => JSON.parse(cards.at(-1)[cards.at(-1).indexOf("--answers") + 1]);
  assert.deepEqual(last(), [{ picks: [1] }, { picks: [], other: "x, y" }], "a change reads the card again at once, with the answers so far");
  let el = c.view("t1", T);
  assert.match(textOf(byId(el, "card-blocked")), /Change it, or answer in the terminal/);
  assert.equal(byId(el, "card-answer")._h.on_click, undefined, "Send is off");
  await type("olive");
  el = c.view("t1", T);
  assert.equal(byId(el, "card-blocked"), null, "fine now");
  assert.notEqual(byId(el, "card-answer")._h.on_click, undefined, "Send is on");
  assert.equal(c.others[1].value(), "olive", "the typed text stays");
});

test("draftFor includes picks; pick() resets throttle e.at so poll updates blocked right away", async () => {
  const q = question.question;
  assert.equal(draftFor(q, new Map(), new Map()), null, "empty picks and others -> null");
  assert.deepEqual(
    draftFor(q, new Map([[0, new Set([1])]]), new Map()),
    [{ picks: [1] }, { picks: [] }],
    "draftFor includes picks and { picks: [] } for unanswered questions",
  );

  cardNow = { ...question, blocked: LABELS };
  const calls = [];
  fake.exec = (_c, args) => {
    if (args[0] !== "card") return jl(header(args[0]), end);
    calls.push(args);
    const i = args.indexOf("--answers");
    const a = i < 0 ? [] : JSON.parse(args[i + 1]);
    return jl(header("card"), a[0]?.picks?.includes(0) ? question : { ...question, blocked: LABELS }, end);
  };
  const cx = fakeCx(); const c = new Cards(cx);
  await c.poll(cx, "t1", true);
  assert.ok(!calls[0].includes("--answers"));
  byId(c.view("t1", T), "card-q0-o0")._h.on_click({}, cx);
  assert.equal(c.entry("t1").at, 0, "pick() resets e.at = 0 on a question card");
  await c.poll(cx, "t1", true);
  assert.equal(calls.length, 2, "next poll reads card again with the new pick");
  const sentDraft = JSON.parse(calls[1][calls[1].indexOf("--answers") + 1]);
  assert.deepEqual(sentDraft, [{ picks: [0] }, { picks: [] }]);
  assert.equal(byId(c.view("t1", T), "card-blocked"), null, "picking option 0 clears blocked");
});

test("review-screen stop: when act fails and poll drops card to null, a read-only stop banner stays", async () => {
  cardNow = question;
  fake.exec = (_c, args) => {
    if (args[0] === "card") return jl(header("card"), cardNow ?? { type: "card" }, end);
    if (args[0] === "answer") {
      acts.push(args);
      cardNow = null;
      return jl(header("answer"), { type: "done", result: "changed", message: "Review screen did not match; finish in the terminal." }, end);
    }
    return jl(header(args[0]), end);
  };
  const cx = fakeCx(); const c = new Cards(cx);
  await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-q0-o0")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q1-o0")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-answer")._h.on_click({}, cx);
  await cx.settle();

  const el = c.view("t1", T);
  assert.notEqual(el, null, "stop banner remains visible when card became null with an error/stop note");
  assert.match(textOf(byId(el, "card-note")), /Review screen did not match/);
  assert.equal(byId(el, "card-q0-o0"), null, "option picking is hidden on stop banner");
  assert.equal(byId(el, "card-answer"), null, "Send answer is hidden on stop banner");
  assert.equal(c.key_down({ key: "1", modifiers: {} }, cx, "t1"), false, "digit keys disabled");
  assert.equal(c.key_down({ key: "enter", modifiers: {} }, cx, "t1"), false, "Enter disabled");

  await c.poll(cx, "t1", true, true);
  assert.notEqual(byId(c.view("t1", T), "card-note"), null);
  byId(c.view("t1", T), "card-terminal")._h.on_click({}, cx); await cx.settle();
  assert.equal(log.overlays.length, 1);

  await c.poll(cx, "t1", false);
  assert.equal(c.view("t1", T), null);
});

test("Show all screen- card re-checks blocked on kept full question set without --all keys", async () => {
  const yesNoQ = {
    toolUseId: "screen-yesno",
    agent: "claude",
    delivery: "picker",
    state: "pending",
    questions: [
      {
        id: "Q1?",
        header: "One",
        text: "Q1?",
        multi: false,
        options: [
          { label: "Yes", detail: "", recommended: false },
          { label: "Yes", detail: "", recommended: false },
          { label: "No", detail: "", recommended: false },
        ],
      },
      {
        id: "Q2?",
        header: "Two",
        text: "Q2?",
        multi: false,
        options: [
          { label: "A", detail: "", recommended: false },
          { label: "B", detail: "", recommended: false },
        ],
      },
    ],
  };
  const firstScreen = {
    type: "card",
    kind: "question",
    request: "screen-yesno",
    unread: 1,
    question: { ...yesNoQ, questions: yesNoQ.questions.slice(0, 1) },
  };
  const fullScreen = {
    type: "card",
    kind: "question",
    request: "screen-yesno",
    unread: 0,
    question: yesNoQ,
    blocked: LABELS,
  };
  let alls = 0;
  const pollArgs = [];
  fake.exec = (_c, args) => {
    if (args[0] !== "card") return jl(header(args[0]), end);
    if (args.includes("--all")) {
      alls += 1;
      return jl(header("card"), fullScreen, end);
    }
    pollArgs.push(args);
    const qi = args.indexOf("--question");
    if (qi >= 0) {
      const passedQ = JSON.parse(args[qi + 1]);
      const ai = args.indexOf("--answers");
      const a = ai >= 0 ? JSON.parse(args[ai + 1]) : [];
      const blocked = a[0]?.picks?.includes(2) ? undefined : LABELS;
      const { blocked: _drop, ...baseFull } = fullScreen;
      return jl(header("card"), { ...baseFull, question: passedQ, ...(blocked ? { blocked } : {}) }, end);
    }
    return jl(header("card"), firstScreen, end);
  };

  const cx = fakeCx(); const c = new Cards(cx);
  await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-all")._h.on_click({}, cx); await cx.settle();
  assert.equal(alls, 1);
  assert.notEqual(byId(c.view("t1", T), "card-blocked"), null, "initial colliding labels block Send");

  byId(c.view("t1", T), "card-q0-o2")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q1-o0")._h.on_click({}, cx);
  await c.poll(cx, "t1", true);
  assert.equal(alls, 1, "no extra --all key presses on poll");
  let el = c.view("t1", T);
  assert.equal(byId(el, "card-blocked"), null, "picking unique 'No' clears blocked on Show all card");
  assert.notEqual(byId(el, "card-answer")._h.on_click, undefined, "Send answer enables once blocked clears");

  byId(el, "card-back")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q0-o0")._h.on_click({}, cx);
  await c.poll(cx, "t1", true);
  assert.equal(alls, 1, "still no --all key presses");
  el = c.view("t1", T);
  assert.notEqual(byId(el, "card-blocked"), null, "picking colliding 'Yes' restores blocked");
  assert.equal(byId(el, "card-answer")._h.on_click, undefined, "Send answer disables again");
});

test("single-choice: picking an option then typing own answer sends picks: [] and other without Picks collision", async () => {
  const twoSingle = {
    toolUseId: "screen-single-other",
    agent: "claude",
    delivery: "picker",
    state: "pending",
    questions: [
      { id: "Q1?", header: "One", multi: false, options: [{ label: "Alpha", detail: "", recommended: false }, { label: "Beta", detail: "", recommended: false }] },
      { id: "Q2?", header: "Two", multi: true, options: [{ label: "X", detail: "", recommended: false }, { label: "Y", detail: "", recommended: false }] },
    ],
  };
  const picksMap = new Map([[0, new Set([0])], [1, new Set([1])]]);
  const othersMap = new Map([[0, "olive"], [1, "custom"]]);
  assert.deepEqual(
    draftFor(twoSingle, picksMap, othersMap),
    [{ picks: [], other: "olive" }, { picks: [1], other: "custom" }],
    "draftFor drops picked option on single-choice when other is non-empty, keeps multi-choice picks",
  );
  assert.deepEqual(
    answersFor(twoSingle, picksMap, othersMap),
    [{ picks: [], other: "olive" }, { picks: [1], other: "custom" }],
    "answersFor drops picked option on single-choice when other is non-empty, keeps multi-choice picks",
  );

  const singleCard = { type: "card", kind: "question", request: "screen-single-other", unread: 0, question: twoSingle };
  const drafts = [];
  const PICKS = "This selection looks the same as another choice on the review screen. Change a selection, or answer in the terminal.";
  fake.exec = (_c, args) => {
    if (args[0] === "answer") { acts.push(args); return jl(header("answer"), { type: "done", result: "sent" }, end); }
    if (args[0] !== "card") return jl(header(args[0]), end);
    const ai = args.indexOf("--answers");
    const a = ai >= 0 ? JSON.parse(args[ai + 1]) : [];
    drafts.push(a);
    const invalidSingle = twoSingle.questions.some((q, i) => !q.multi && (a[i]?.picks?.length ?? 0) + (a[i]?.other?.trim() ? 1 : 0) > 1);
    return jl(header("card"), invalidSingle ? { ...singleCard, blocked: PICKS } : singleCard, end);
  };

  const cx = fakeCx(); const c = new Cards(cx);
  await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-q0-o0")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-back")._h.on_click({}, cx);
  c.view("t1", T);
  c.others[0].set_value("olive"); c.others[0]._h.change({}, cx);
  await c.poll(cx, "t1", true);
  assert.deepEqual(drafts.at(-1), [{ picks: [], other: "olive" }, { picks: [] }]);
  assert.equal(byId(c.view("t1", T), "card-blocked"), null, "typing other on single-choice clears false Picks collision");

  byId(c.view("t1", T), "card-next")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q1-o0")._h.on_click({}, cx);
  const el = c.view("t1", T);
  assert.notEqual(byId(el, "card-answer")._h.on_click, undefined, "Send answer is enabled");
  byId(el, "card-answer")._h.on_click({}, cx);
  await cx.settle();
  assert.deepEqual(
    JSON.parse(acts.at(-1)[acts.at(-1).indexOf("--answers") + 1]),
    [{ picks: [], other: "olive" }, { picks: [0] }],
  );
});

test("single-choice UI: option renders unselected while own answer is non-empty, restores when cleared; multi keeps both", async () => {
  cardNow = { ...question, question: { ...question.question, agent: "claude" } };
  const cx = fakeCx(); const c = new Cards(cx);
  await c.poll(cx, "t1", true);

  byId(c.view("t1", T), "card-q0-o0")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-back")._h.on_click({}, cx);
  let el = c.view("t1", T);
  assert.equal(byId(el, "card-q0-o0")._a.bg, "#selected");

  c.others[0].set_value("olive"); c.others[0]._h.change({}, cx);
  el = c.view("t1", T);
  assert.equal(byId(el, "card-q0-o0")._a.bg, "#raised", "old single-choice pick renders unselected while other is active");
  assert.equal(byId(el, "card-q0-o0")._a.border_color, CLEAR);
  assert.equal(byId(el, "card-q0-other")._a.bg, "#selected");
  assert.ok(c.byAgent.get("t1").picks.get(0)?.has(0), "e.picks keeps the picked index");

  c.others[0].set_value(""); c.others[0]._h.change({}, cx);
  el = c.view("t1", T);
  assert.equal(byId(el, "card-q0-o0")._a.bg, "#selected", "clearing other restores single-choice pick highlight");
  assert.equal(byId(el, "card-q0-other")._a.bg, "#raised");

  byId(el, "card-next")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-q1-o0")._h.on_click({}, cx);
  c.view("t1", T);
  c.others[1].set_value("extra"); c.others[1]._h.change({}, cx);
  el = c.view("t1", T);
  assert.equal(byId(el, "card-q1-o0")._a.bg, "#selected", "multi-choice keeps option highlighted with other");
  assert.equal(byId(el, "card-q1-other")._a.bg, "#selected");
});

test("codex single-choice keeps picked option with notes in answers and UI", async () => {
  const codexQ = { ...question.question, agent: "codex" };
  const picksMap = new Map([[0, new Set([1])], [1, new Set([0])]]);
  const othersMap = new Map([[0, "use notes"]]);
  assert.deepEqual(
    draftFor(codexQ, picksMap, othersMap),
    [{ picks: [1], other: "use notes" }, { picks: [0] }],
    "codex draftFor keeps single-choice pick alongside notes",
  );
  assert.deepEqual(
    answersFor(codexQ, picksMap, othersMap),
    [{ picks: [1], other: "use notes" }, { picks: [0] }],
    "codex answersFor keeps single-choice pick alongside notes",
  );

  cardNow = { ...question, question: codexQ };
  const cx = fakeCx(); const c = new Cards(cx);
  await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-q0-o1")._h.on_click({}, cx);
  byId(c.view("t1", T), "card-back")._h.on_click({}, cx);
  c.view("t1", T);
  c.others[0].set_value("use notes"); c.others[0]._h.change({}, cx);
  const el = c.view("t1", T);
  assert.equal(byId(el, "card-q0-o1")._a.bg, "#selected", "codex keeps picked single-choice row highlighted with notes");
  assert.equal(byId(el, "card-q0-other")._a.bg, "#selected");
});

const locked = { type: "card", kind: "approval", request: "permit-1", title: "The command is not shown in full, so it cannot be allowed from here. Open the terminal, read all of it, and answer there.", command: "", tool: "", locked: "cut", deny: true };
const empties = (el) => (el?.kids ?? []).flatMap((c) => (c == null ? ["empty"] : typeof c === "object" ? empties(c) : []));
test("a permission that cannot be checked has no Allow, by click or by key; Deny and the terminal stay, and no empty child is drawn (Herdr drops the whole card)", async () => {
  cardNow = locked;
  const cx = fakeCx(), c = new Cards();
  await c.poll(cx, "t1", true);
  let el = c.view("t1", T);
  assert.match(textOf(el), /not shown in full/);
  assert.equal(byId(el, "card-allow"), null);
  assert.ok(byId(el, "card-terminal"));
  assert.deepEqual(empties(el), []);
  assert.equal(c.key_down({ key: "1" }, cx, "t1"), false);
  await cx.settle(); assert.deepEqual(acts, []);
  assert.equal(c.key_down({ key: "2" }, cx, "t1"), true);
  await cx.settle(); assert.ok(acts[0].includes("--deny"));
  cardNow = { ...locked, request: "permit-2", deny: false };
  await c.poll(cx, "t1", true, true);
  el = c.view("t1", T);
  assert.equal(byId(el, "card-deny"), null);
  assert.equal(c.key_down({ key: "2" }, cx, "t1"), false);
});

test("a long command is read to its last part before Allow works, by click or by key; Deny always works", async () => {
  cardNow = { ...approval, command: Array.from({ length: 60 }, (_v, i) => "line " + i).join("\n"), params: [["run_in_background", "true"]] };
  const cx = fakeCx(), c = new Cards(); c.room = { w: 900, h: 700 };
  await c.poll(cx, "t1", true);
  const el = () => c.view("t1", T), click = async (id) => { byId(el(), id)._h.on_click?.({}, cx); await cx.settle(); };
  assert.doesNotMatch(textOf(el()), /line 59/); assert.match(textOf(el()), /Runs in the background/);
  assert.equal(byId(el(), "card-allow")._h.on_click, undefined);
  assert.equal(c.key_down({ key: "1" }, cx, "t1"), false);
  await c.approve(cx, "t1", true); assert.deepEqual(acts, []);
  assert.ok(byId(el(), "card-deny")._h.on_click);
  for (let i = 0; i < 9 && byId(el(), "card-part-next"); i++) await click("card-part-next");
  assert.match(textOf(el()), /line 59/); assert.deepEqual(empties(el()), []);
  await click("card-allow"); assert.ok(acts[0].includes("--allow"));
});

test("many settings are read in the parts, so the card stays inside the window; a short command is their first line", async () => {
  cardNow = { ...approval, params: [["workdir", "C:/x"], ["shell", "a.exe"], ["login", "false"], ["frob", "7"]] };
  const cx = fakeCx(), c = new Cards();
  await c.poll(cx, "t1", true);
  assert.match(textOf(byId(c.view("t1", T), "card-command")), /^[^]{0,4}rm -rf build[^]*C:\/x[^]*a\.exe[^]*frob/);
  assert.equal(byId(c.view("t1", T), "card-params"), null);
});

test("in a low window a short command and its settings stay on one card; a long one is read in parts of three lines at least", async () => {
  const q = (command) => ({ ...question, request: "permit-" + command.length, question: { toolUseId: "p", agent: "codex", delivery: "picker", state: "pending", questions: [{ text: "Run?", multi: false, own: false, command, params: [["sandbox_permissions", "require_escalated"], ["justification", "why"]], options: [{ label: "Yes, proceed (y)" }, { label: "Yes, and don't ask again" }, { label: "No (esc)" }] }] } });
  const cx = fakeCx(), c = new Cards(); c.room = { w: 700, h: 553 };
  cardNow = q("$ echo hi"); await c.poll(cx, "t1", true);
  assert.equal(byId(c.view("t1", T), "card-pages"), null); assert.ok(byId(c.view("t1", T), "card-params"));
  cardNow = q("$ " + "x\n".repeat(20)); await c.poll(cx, "t1", true, true);
  assert.ok(byId(c.view("t1", T), "card-pages")); assert.equal(textOf(byId(c.view("t1", T), "card-command")).split("\n").length, 7);
});

test("a Codex permission: Yes waits for the last part, No does not", async () => {
  const q = { text: "Would you like to run the following command?", multi: false, own: false, command: "$ " + "x\n".repeat(80), params: [], options: [{ label: "Yes, proceed (y)" }, { label: "No (esc)" }] };
  cardNow = { ...question, question: { toolUseId: "permit-9", agent: "codex", delivery: "picker", state: "pending", questions: [q] } };
  const cx = fakeCx(), c = new Cards();
  await c.poll(cx, "t1", true);
  c.key_down({ key: "1" }, cx, "t1"); c.key_down({ key: "enter" }, cx, "t1"); await cx.settle();
  assert.deepEqual(acts, []);
  c.key_down({ key: "2" }, cx, "t1"); c.key_down({ key: "enter" }, cx, "t1"); await cx.settle();
  assert.equal(acts.length, 1);
});

test("an answer refused because another question came says so, not that the choices are kept", async () => {
  cardNow = { ...question, question: { ...question.question, questions: [question.question.questions[0]] } };
  const cx = fakeCx(), c = new Cards();
  await c.poll(cx, "t1", true);
  byId(c.view("t1", T), "card-q0-o0")._h.on_click({}, cx);
  fake.result = "changed"; fake.message = "Your choices are kept.";
  const exec0 = fake.exec; fake.exec = (cmd, args) => { const r = exec0(cmd, args); if (args[0] === "answer") cardNow = { ...cardNow, request: "toolu_next" }; return r; };
  byId(c.view("t1", T), "card-answer")._h.on_click({}, cx); await cx.settle();
  assert.match(textOf(byId(c.view("t1", T), "card-note")), /changed on screen/);
});

test("a request that failed is told as that, and goes with the next good state", async () => {
  cardNow = { type: "card", failed: true };
  const cx = fakeCx(), c = new Cards();
  await c.poll(cx, "t1", true);
  assert.match(textOf(c.view("t1", T)), /last request failed/);
  await c.poll(cx, "t1", false);
  assert.equal(c.view("t1", T), null);
});
