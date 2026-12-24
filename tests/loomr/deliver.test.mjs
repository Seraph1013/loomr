import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { keepDelivering, AGAIN_MS, SOON_MS } from "../../mods/loomr/deliver.js";

beforeEach(() => reset());
test("the window keeps one deliverer running: it waits to know its platform, and starts another when one ends", async () => {
  const cx = fakeCx(), was = fake.window, asked = () => log.exec.filter(([, a]) => a?.[0] === "deliver").length, before = asked();
  try {
    fake.window = null; await keepDelivering(cx);
    assert.deepEqual([asked() - before, cx.timers.at(-1).ms], [0, SOON_MS], "not known yet: asked again soon");
    fake.window = { platform: "windows" };
    fake.exec = () => ({ code: 0, stdout: "done\n", stderr: "" }); await keepDelivering(cx);
    assert.deepEqual([asked() - before, cx.timers.at(-1).ms], [1, SOON_MS]);
    fake.exec = () => ({ code: 0, stdout: "this window already has one\n", stderr: "" }); await keepDelivering(cx);
    assert.equal(cx.timers.at(-1).ms, AGAIN_MS);
    fake.window = { platform: "macos" }; const n = cx.timers.length; await keepDelivering(cx);
    assert.deepEqual([asked() - before, cx.timers.length], [2, n], "serve does it elsewhere");
  } finally { fake.window = was; }
});
