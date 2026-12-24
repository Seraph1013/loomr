import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { keepDelivering, AGAIN_MS, LOOK_ANYWAY_MS, SETTLE_MS, SOON_MS } from "../../mods/loomr/deliver.js";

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

test("an idle deliverer is gone until the ledger's folder changes, also when it changed while the last one was ending", async () => {
  const cx = fakeCx(), was = fake.window; let wake;
  try {
    fake.window = { platform: "windows" }; fake.exec = () => ({ code: 0, stdout: "idle\n", stderr: "" });
    fake.watch = () => new Promise((r) => { wake = r; });
    const run = keepDelivering(cx); await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(cx.timers.map((t) => t.ms), [LOOK_ANYWAY_MS], "nothing runs, one late look is set");
    wake(["E:/home/loomr/.state/loomr.db-wal"]); await run;
    assert.equal(cx.timers.at(-1).ms, SETTLE_MS);
  } finally { fake.window = was; fake.watch = null; }
});
