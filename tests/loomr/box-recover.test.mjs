// A message the agent's own box stopped (the helper's box_not_empty): the receipt says why and gets out of it in place.
// "Clear and resend" empties that box with Ctrl+K / Ctrl+U through hc and sends again; the helper's check before each
// send decides whether it is empty. There is never a bare Retry that can only fail again.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { Composer, BOX_HAS_TEXT, BOX_KEPT, BOX_ASKS } from "../../mods/loomr/composer.js";
import { KEY_TERM } from "../../mods/loomr/state.js";
import { boxFull } from "../../mods/loomr/pure.js";

const T = new Proxy({}, { get: (_t, k) => `#${k}` });
const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const ADDR = "hc:t1";

// The agent's terminal: `lines` of text in its box. A key batch takes away up to `perBatch` lines; a send goes only into
// an empty box. `acts`: what reached it, in order.
let box, acts;
beforeEach(() => {
  reset(); acts = [];
  box = { lines: 2, perBatch: 12, keysCode: 0, result: "sent" };
  fake.spaces = [space()];
  fake.agents = [agent(ADDR, "idle")];
  fake.exec = (cmd, args) => {
    if (cmd === "hc") {
      acts.push("keys");
      if (box.keysCode === 0) box.lines = Math.max(0, box.lines - box.perBatch);
      return { code: box.keysCode, stdout: "", stderr: "" };
    }
    if (args[0] !== "send") return jl({ type: "header", protocol: 1, command: args[0] }, { type: "end", ok: true });
    acts.push("send");
    const full = box.lines > 0;
    return jl({ type: "header", protocol: 1, command: "send" },
      { type: "done", result: full ? "box_not_empty" : box.result, message: full ? "The agent's box has text in it. Clear it in the terminal first. Nothing was sent." : null }, { type: "end", ok: true });
  };
});

async function failed(text = "ship it") {
  const cx = fakeCx(), c = new Composer(cx);
  c.box(fake.agents[0]); c.input.set_value(text); await c.submit(cx);
  const r = c.receiptsOf(ADDR).at(-1);
  const at = (what) => byId(c.receiptsView(ADDR, T, 800), `receipt-${what}-${r.id}`);
  const press = async (what) => { at(what)._h.on_click({}, cx); await cx.settle(); await new Promise((res) => setTimeout(res, 5)); };
  return { cx, c, r, at, press };
}
const hcCalls = () => log.exec.filter(([cmd]) => cmd === "hc").map(([, args]) => args);

test("the failed strip says what is wrong and what each button does; no Retry, and nothing is pressed by itself", async () => {
  const { r, at } = await failed();
  assert.deepEqual([r.state, r.code, boxFull(r)], ["failed", "box_not_empty", true]);
  assert.equal(textOf(at("state")), `${BOX_HAS_TEXT} 清空并重发 打开终端 ×`);
  assert.match(BOX_HAS_TEXT, /清除这些文字/, "the draft is lost: said before the press");
  assert.equal(at("retry"), null);
  assert.deepEqual(acts, ["send"], "no key goes out before the press");
});

test("Clear and resend: box checked, cleared with Ctrl+K and Ctrl+U only, sent once; the same text goes", async () => {
  const { r, press } = await failed("ship it");
  acts.length = 0;
  await press("clear");
  assert.deepEqual(acts, ["send", "keys", "send"], "the helper's own check comes before any key and after them");
  const [args] = hcCalls();
  assert.deepEqual(args.slice(0, 2), ["keys", "t1"], "hc takes the bare address");
  assert.deepEqual([...new Set(args.slice(2))], ["ctrl+k", "ctrl+u"], "never Enter, Esc or Ctrl+C");
  assert.deepEqual([r.state, r.code, r.note], ["sent", null, null]);
  assert.equal(box.lines, 0);
});

test("an agent on another machine: the keys name that machine, never this one's terminal of the same id", async () => {
  fake.agents = [agent("hc:studio/t1", "idle")];
  const cx = fakeCx(), c = new Composer(cx);
  c.box(fake.agents[0]); c.input.set_value("ship it"); await c.submit(cx);
  const [r] = c.receiptsOf("hc:studio/t1");
  await c.retryReceipt("hc:studio/t1", r.id, cx);
  assert.deepEqual(hcCalls().map((a) => a[1]), ["studio/t1"]);
  assert.equal(r.state, "sent");
});

test("the box was emptied by hand meanwhile: it just sends, no key goes out", async () => {
  const { r, press } = await failed();
  box.lines = 0; acts.length = 0;
  await press("clear");
  assert.deepEqual(acts, ["send"]);
  assert.equal(r.state, "sent");
});

test("a long draft takes several rounds", async () => {
  box.lines = 30;
  const { r, press } = await failed();
  acts.length = 0;
  await press("clear");
  assert.deepEqual(acts, ["send", "keys", "send", "keys", "send", "keys", "send"]);
  assert.equal(r.state, "sent");
});

test("a box that stays full ends after a few rounds with the way to the terminal; hc failing ends at once", async () => {
  box.perBatch = 0;
  const { r, at, press } = await failed();
  acts.length = 0;
  await press("clear");
  assert.deepEqual([r.state, r.note], ["failed", BOX_KEPT]);
  assert.equal(acts.filter((a) => a === "keys").length, 4);
  assert.equal(textOf(at("state")), `${BOX_KEPT} 清空并重发 打开终端 ×`);
  box.keysCode = 1; acts.length = 0;
  await press("clear");
  assert.deepEqual(acts, ["send", "keys"]);
  assert.equal(r.note, BOX_KEPT);
  // Cleared by hand after that: the same button sends.
  box.lines = 0;
  await press("clear");
  assert.equal(r.state, "sent");
});

test("an agent that asks something gets no keys: they would answer its dialog", async () => {
  const { r, press } = await failed();
  fake.agents = [agent(ADDR, "blocked")]; acts.length = 0;
  await press("clear");
  assert.deepEqual(acts, ["send"]);
  assert.deepEqual([r.state, r.note], ["failed", BOX_ASKS]);
});

test("Open terminal shows that agent's terminal, also when a terminal window is open already", async () => {
  const { press } = await failed();
  await press("terminal");
  const opened = () => log.overlays.filter((o) => o.key === "flockbook-terminal").map((o) => o.layout.children[1].content.terminal);
  assert.deepEqual(opened(), [ADDR]);
  assert.ok(fake.shared[KEY_TERM]);
  await press("terminal");
  assert.deepEqual(opened(), [ADDR, ADDR], "shown again, not closed");
  assert.deepEqual(acts, ["send"], "opening it types nothing");
});

test("a failure of another kind keeps its Retry, and that Retry presses no key", async () => {
  box.lines = 0; box.result = "failed";
  const { r, at, press } = await failed();
  assert.ok(at("retry")); assert.equal(at("clear"), null); assert.equal(at("terminal"), null);
  // The box is full by the time of the Retry: it says so, it does not clear what it was not asked to.
  box.lines = 1; acts.length = 0;
  await press("retry");
  assert.deepEqual(acts, ["send"]);
  assert.equal(r.note, BOX_HAS_TEXT);
  assert.ok(at("clear"));
});
