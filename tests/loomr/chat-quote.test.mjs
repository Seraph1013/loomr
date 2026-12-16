import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId, lastList } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { extractAnchor, formatChatQuote, clipAnchor, hhmm, rowQuote } from "../../mods/loomr/pure.js";
import { Composer } from "../../mods/loomr/composer.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { MenuView, KEY_CHAT_QUOTE, takeChatQuote } from "../../mods/loomr/menu.js";
import { KEY_CONFIG } from "../../mods/loomr/config.js";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command });
const end = { type: "end", ok: true };
const THEME = new Proxy({}, { get: (_t, k) => `#${k}` });
// 2026-03-04 09:05 local: the time a row's [HH:MM] shows.
const TS = new Date(2026, 2, 4, 9, 5, 30).getTime();
const PARA = "## Rollout plan\n\nThe migration runs in three steps. First we copy the table, then we switch reads, and last we drop the old table after a week of watching the error rate.";

let sent;
beforeEach(() => {
  reset(); sent = [];
  fake.spaces = [space()];
  fake.agents = [agent("t1", "idle", { tab_name: "api" }), agent("t2", "idle")];
  fake.panes = [];
  fake.shared[KEY_CONFIG] = { file: { orchestrator_mode: false }, bad: false, text: null };
  fake.exec = (cmd, args) => {
    if (args[0] === "send") { sent.push(args); return jl(header("send"), { type: "done", result: "sent" }, end); }
    return jl(header(args[0]), end);
  };
});
const sentText = (args) => args[args.indexOf("--text") + 1];

// (a) the anchor and the quote line
test("extractAnchor: first meaningful line or sentence, markdown marks gone, at most max with …", () => {
  assert.equal(extractAnchor(PARA), "Rollout plan");
  assert.equal(extractAnchor("> **Note:** the build is red. Fix it first."), "Note: the build is red.");
  assert.equal(extractAnchor("\n\n- [the PR](https://x/pull/9) is merged"), "the PR is merged");
  assert.equal(extractAnchor("```sh\nmake test\n```"), "make test");
  assert.equal(extractAnchor("1. `loomr show` reads the thread"), "loomr show reads the thread");
  assert.equal(extractAnchor("| col a | col b |\n|---|---|"), "col a col b");
  assert.equal(extractAnchor("   \n---\n"), "");
  const long = extractAnchor("A very long opening line that never ends with any punctuation at all and keeps going");
  assert.ok(long.length <= 40 && long.endsWith("\u2026"), long);
  assert.equal(long, "A very long opening line that never…");
  assert.ok(extractAnchor("x".repeat(200)).length <= 40);
  assert.equal(extractAnchor(PARA.split("\n\n")[1], 40), "The migration runs in three steps.");
});

test("formatChatQuote: Re [HH:MM] \"anchor\" — text; a selection: Re: \"…\" up to 60; never the whole paragraph", () => {
  const q = rowQuote({ text: PARA, ts: TS });
  assert.deepEqual(q, { anchor: "Rollout plan", ts: TS, selected: false });
  assert.equal(hhmm(TS), "09:05");
  assert.equal(hhmm(Math.floor(TS / 1000)), "09:05", "seconds work too");
  assert.equal(hhmm(1), "", "no real time: none shown");
  assert.equal(formatChatQuote(q, "Why a week?"), 'Re [09:05] "Rollout plan" — Why a week?');
  assert.equal(formatChatQuote({ anchor: "Rollout plan" }, "ok"), 'Re "Rollout plan" — ok');
  const sel = "copy the table, then we switch reads, and last we drop the old table after a week";
  const out = formatChatQuote({ anchor: sel, ts: TS, selected: true }, "Why?");
  assert.equal(out, 'Re: "copy the table, then we switch reads, and last we drop the…" — Why?');
  assert.ok(/"(.*)"/.exec(out)[1].length <= 60);
  // Never the paragraph: a long message gives a pointer of at most 40 (or 60) characters.
  for (const text of [PARA, PARA.replace("## Rollout plan\n\n", ""), "word ".repeat(400)]) {
    const line = formatChatQuote(rowQuote({ text, ts: TS }), "x");
    const quoted = /"(.*)"/.exec(line)[1];
    assert.ok(quoted.length <= 40, quoted);
    assert.ok(!line.includes("drop the old table"), line);
  }
  // Files only: the pointer alone (the file paths follow it).
  assert.equal(formatChatQuote(q, ""), 'Re [09:05] "Rollout plan"');
  assert.equal(clipAnchor('say "hi"', 40), "say 'hi'", "a double quote cannot end the pointer early");
});

// (b) one quote per agent, on its composer
test("the quote chip is per agent: another agent's composer never shows it; × clears it", () => {
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[0]);
  c.setQuote("t1", rowQuote({ text: PARA, ts: TS }), cx);
  let el = c.render(fake.agents[0], THEME);
  assert.match(textOf(byId(el, "quote")), /引用.*"Rollout plan"/);
  el = c.render(fake.agents[1], THEME);
  assert.equal(byId(el, "quote"), null, "t2 has no quote");
  c.setQuote("t2", { anchor: "Other chat", ts: null }, cx);
  el = c.render(fake.agents[0], THEME);
  assert.match(textOf(byId(el, "quote")), /Rollout plan/);
  assert.doesNotMatch(textOf(byId(el, "quote")), /Other chat/);
  byId(el, "quote-x")._h.on_click({}, cx);
  assert.equal(byId(c.render(fake.agents[0], THEME), "quote"), null);
  assert.match(textOf(byId(c.render(fake.agents[1], THEME), "quote")), /Other chat/, "clearing t1 leaves t2's");
});

// (c) Enter sends the pointer and the text, and the chip goes
test("Enter with a quote sends Re [HH:MM] \"anchor\" — text and clears the chip; the next message goes bare", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  c.setQuote("t1", rowQuote({ text: PARA, ts: TS }), cx);
  b.input.set_value("Why a week?\n"); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent[0]), 'Re [09:05] "Rollout plan" — Why a week?');
  assert.equal(c.receiptsOf("t1").at(-1).text, 'Re [09:05] "Rollout plan" — Why a week?', "the receipt shows what went");
  assert.equal(c.quoteOf("t1"), null);
  assert.equal(byId(c.render(fake.agents[0], THEME), "quote"), null);
  b.input.set_value("And then?"); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent[1]), "And then?");
});

test("a blank Enter or a / command keeps the quote for the next message; a selection quote sends Re: \"…\"", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  c.setQuote("t1", { anchor: "we switch reads", ts: TS, selected: true }, cx);
  b.input.set_value("  "); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sent.length, 0); assert.ok(c.quoteOf("t1"));
  b.input.set_value("/compact"); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent[0]), "/compact"); assert.ok(c.quoteOf("t1"));
  b.input.set_value("When?"); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent[1]), 'Re: "we switch reads" — When?');
});

test("a quote set for t1 while t2 is shown waits on t1 and goes with t1's next message only", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[1]);
  c.setQuote("t1", { anchor: "Rollout plan", ts: null }, cx);
  const b2 = c.box(fake.agents[1]);
  b2.input.set_value("hi t2"); b2.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent[0]), "hi t2");
  const b1 = c.box(fake.agents[0]);
  b1.input.set_value("hi t1"); b1.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent[1]), 'Re "Rollout plan" — hi t1');
});

// The whole way: right-click a message, Quote, the chat puts it on the composer of that agent.
test("right-click Quote on a message: the popup only asks; the chat view puts the pointer on its composer once", async () => {
  const row = { type: "row", id: "a1", k: "assistant", text: PARA, ts: TS };
  fake.exec = (cmd, args) => {
    if (args[0] === "send") { sent.push(args); return jl(header("send"), { type: "done", result: "sent" }, end); }
    if (args[0] === "feed") return jl(header("feed"), { type: "log", agent: "claude", path: "/l/s.jsonl", start: 0, size: 10, cursor: "c1" },
      { type: "splice", at: 0, count: 1 }, row, end);
    return jl(header(args[0]), end);
  };
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle(); v.width = 900; v.render(cx);
  lastList._h.on_item_secondary_click("a1", { button: "right", position: { x: 0, y: 10 }, local_position: { x: 50, y: 10 } }, cx);
  const items = log.overlays.at(-1).props.items;
  const i = items.findIndex((x) => x.label === "引用");
  assert.ok(i >= 0, JSON.stringify(items.map((x) => x.label)));
  assert.deepEqual(items[i].args, { address: "t1", anchor: "Rollout plan", ts: TS, selected: false });
  assert.ok(!JSON.stringify(items[i].args).includes("migration"), "the menu carries the pointer, not the paragraph");
  fake.props = { view: "menu", items, overlay: "o1" };
  byId(new MenuView(fakeCx()).render(fakeCx()), `menu-${i}`)._h.on_click({}, fakeCx());
  assert.deepEqual(log.closed.at(-1), "o1");
  assert.equal(fake.shared[KEY_CHAT_QUOTE].anchor, "Rollout plan");
  v.lastPoll = Date.now(); await v.tick(cx); await cx.settle();
  assert.equal(fake.shared[KEY_CHAT_QUOTE], null, "taken once");
  assert.deepEqual(v.composer.quoteOf("t1"), { anchor: "Rollout plan", ts: TS, selected: false });
  const b = v.composer.box(fake.agents[0]);
  b.input.set_value("Why a week?"); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sentText(sent.at(-1)), 'Re [09:05] "Rollout plan" — Why a week?');
});

// Quote on hover: one button over the list (its rows can hold no handler), where the pointer's message ends.
async function hoverRig() {
  const rows = [{ type: "row", id: "u1", k: "user", text: "Ship it?", ts: TS }, { type: "row", id: "a1", k: "assistant", text: PARA, ts: TS },
    { type: "row", id: "tl1", k: "tools", chips: [{ text: "Bash", calls: [{ name: "Bash", done: true }] }], ts: TS },
    { type: "row", id: "n1", k: "user", from: "t2 docs-worker", text: "Notes updated.", ts: TS }, { type: "row", id: "e1", k: "assistant", text: "---", ts: TS }];
  fake.exec = (cmd, args) => (args[0] === "feed" ? jl(header("feed"), { type: "log", agent: "claude", path: "/l/s.jsonl", start: 0, size: 10, cursor: "c1" },
    { type: "splice", at: 0, count: rows.length }, ...rows, end) : jl(header(args[0]), end));
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle(); v.width = 900;
  let y0 = 0, seen = 5000;
  v.scroll.offset = () => ({ x: 0, y: y0 }); v.scroll.viewport_size = () => ({ width: 900, height: seen });
  const draw = () => byId(v.render(cx), "chat-rows");
  const tops = () => { const s = lastList._args.sizes; return s.map((_h, i) => s.slice(0, i).reduce((a, b) => a + b, 0)); };
  const move = (y, x = 300, extra = {}) => { draw()._h.on_mouse_move({ position: { x, y }, local_position: { x, y }, ...extra }, cx); return draw(); };
  const button = (el) => { const out = []; (function walk(n) { if (!n || typeof n !== "object") return; if (/^quote-/.test(n._a?.id ?? "") && n._a.absolute !== null && "absolute" in n._a) out.push(n); (n.kids ?? []).forEach(walk); })(el); return out; };
  draw();
  return { cx, v, draw, move, tops, button, scroll: (y) => { y0 = y; }, size: (h) => { seen = h; } };
}

test("hover Quote: hidden at rest, on the user's and the agent's messages only, under the message and off the row heights", async () => {
  const h = await hoverRig(), sizes = lastList._args.sizes.slice(), tops = h.tops();
  assert.deepEqual(h.button(h.draw()), [], "nothing at rest");
  for (const [i, id] of [[0, "u1"], [1, "a1"]]) {
    const [b, ...more] = h.button(h.move(tops[i] + 5));
    assert.equal(more.length, 0);
    assert.equal(b._a.id, `quote-${id}`);
    assert.deepEqual([b._a.size, b._a.rounded, b._a.top], [20, 10, tops[i] + sizes[i] - 12]);
    assert.equal(b._a.left + 20, h.v.columnPad() + h.v.colWidth(), "at the column's right edge");
    assert.match(b.kids[0]._a.path, /icons\/quote\.svg$/);
  }
  assert.deepEqual(lastList._args.sizes, sizes, "no row moves");
  for (const i of [2, 3, 4]) assert.deepEqual(h.button(h.move(tops[i] + 15)), [], `row ${i}: a tool chip, another agent's note, a message with no words`);
  assert.deepEqual(h.button(h.move(tops[4] + sizes[4] + 50)), [], "below the last row");
  // No handler inside the rows: Herdr throws on one.
  const rows = lastList._args.render({ start: 0, end: 5 });
  (function walk(n) { if (!n || typeof n !== "object") return; assert.deepEqual(Object.keys(n._h ?? {}), []); (n.kids ?? []).forEach(walk); })({ kids: rows });
});

test("hover Quote: a click puts that message on the composer; the press starts no selection; right-click Quote stays", async () => {
  const h = await hoverRig(), tops = h.tops(), sizes = lastList._args.sizes;
  let [b] = h.button(h.move(tops[1] + 5));
  // The pointer goes down to the button, whose lower part is over the next row: still a1's.
  const bx = b._a.left + 10, by = b._a.top + 18;
  assert.ok(by > tops[2]);
  [b] = h.button(h.move(by, bx));
  assert.equal(b._a.id, "quote-a1");
  let stopped = 0;
  b._h.on_mouse_down({}, { stop_propagation: () => { stopped++; } });
  assert.equal(stopped, 1);
  b._h.on_click({}, h.cx);
  assert.deepEqual(h.v.composer.quoteOf("t1"), { anchor: "Rollout plan", ts: TS, selected: false });
  h.v.rowMenu("u1", { local_position: { x: 50, y: 20 } });
  assert.ok(log.overlays.at(-1).props.items.some((i) => i.label === "引用"));
  assert.ok(sizes.length);
});

test("hover Quote: gone while scrolling, while text is selected and when the pointer leaves; a long message keeps it on screen", async () => {
  const h = await hoverRig(), tops = h.tops(), on = () => h.button(h.draw()).length;
  h.move(tops[1] + 5); assert.equal(on(), 1);
  h.draw()._h.on_scroll_wheel({ delta: { x: 0, y: -10 } }, h.cx); assert.equal(on(), 0, "the wheel");
  h.move(tops[1] + 5); assert.equal(on(), 1);
  h.move(tops[1] + 8, 300, { pressed_button: "left" }); assert.equal(on(), 0, "a drag over the text");
  h.move(tops[1] + 5); h.draw()._h.on_hover(false, h.cx); assert.equal(on(), 0, "the pointer left");
  h.move(tops[1] + 5); h.scroll(7); assert.equal(on(), 0, "moved from code: never drawn at the old place");
  await h.v.tick(h.cx); assert.equal(h.v.over, null);
  h.scroll(0); h.size(tops[1] + 60);
  assert.equal(h.button(h.move(tops[1] + 5))[0]._a.top, tops[1] + 60 - 22, "its end is below the screen");
  h.scroll(tops[1]);
  assert.equal(h.button(h.move(5))[0]._a.id, "quote-a1", "the scroll counts");
});

test("an old Quote ask (kept over a restart) is dropped", () => {
  fake.shared[KEY_CHAT_QUOTE] = { address: "t1", anchor: "x", at: Date.now() - 60000 };
  assert.equal(takeChatQuote(), null);
  assert.equal(fake.shared[KEY_CHAT_QUOTE], null);
});

// (d) Simplified Chinese copy, with the Re: pointer the agent reads kept
test("Quote copy is Simplified Chinese, like the rest of the mod", () => {
  for (const f of ["pure.js", "composer.js", "chat.js", "menu.js"]) {
    const src = readFileSync(new URL(`../../mods/loomr/${f}`, import.meta.url), "utf8");
    assert.match(src, /\p{Script=Han}/u, f);
  }
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[0]); c.setQuote("t1", { anchor: "Rollout plan", ts: TS }, cx);
  const chip = textOf(byId(c.render(fake.agents[0], THEME), "quote"));
  assert.match(chip, /^引用 "Rollout plan"/);
  // The message that goes to the agent still carries the Re pointer that the web quote test also expects.
  assert.equal(formatChatQuote({ anchor: "Rollout plan", ts: TS }, "ok"), 'Re [09:05] "Rollout plan" — ok');
});
