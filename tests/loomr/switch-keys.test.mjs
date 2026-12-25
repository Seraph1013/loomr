import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./stub/herdr.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { ChatView } from "../../mods/loomr/chat.js";
import { showAgent, KEY_ASKED } from "../../mods/loomr/state.js";

beforeEach(() => { reset(); fake.spaces = [space("sp1")]; fake.agents = [agent("t1", "idle"), agent("t2", "idle")]; });
async function view() {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  let n = 0; v.composer.input.focus = () => { n++; };
  const later = () => cx.timers.splice(0).filter((x) => x.once).forEach((x) => x.f(cx));
  return { cx, v, later, count: () => n };
}

test("a switch the person made gives the keys to the reply box, once", async () => {
  const { cx, v, later, count } = await view();
  showAgent("t2"); v.follows(cx); later(); assert.equal(count(), 1);
  v.follows(cx); later(); assert.equal(count(), 1);
});

test("the keys stay where they are: a switch nobody asked for, an old one, a card that waits, find open", async () => {
  const { cx, v, later, count } = await view();
  v.follows(cx); later();
  fake.shared[KEY_ASKED] = Date.now() - 60_000; v.follows(cx); later();
  showAgent("t1"); v.cards.byAgent.set("t1", { card: { kind: "approval", request: "r" } }); v.address = "t1"; v.follows(cx); later();
  v.cards.byAgent.clear(); v.findBar.on = true; fake.shared[KEY_ASKED] = Date.now(); v.follows(cx); later();
  assert.equal(count(), 0);
});
