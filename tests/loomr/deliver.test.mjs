import { after, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { keepDelivering, isDraft, AGAIN_MS, SOON_MS } from "../../mods/loomr/deliver.js";

beforeEach(() => reset());
let over = false;
after(() => { over = true; });
const quick = () => { const cx = { asked: [], spawn: (f) => f(cx), timer: { after: (ms, f) => { cx.asked.push(ms); setTimeout(() => { if (!over) f(cx); }, ms / 100); } } }; return cx; };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const DIR = "/home/test/loomr/.state";
async function live(said, body) {
  const was = fake.window, asked = () => log.exec.filter(([, a]) => a?.[0] === "deliver").length, before = asked(), files = { "deliver.wake": "one" }, wakes = [];
  let on = true;
  fake.window = { platform: "windows" }; fake.exec = () => (on ? { code: 0, stdout: said(), stderr: "" } : new Promise(() => {}));
  fake.readText = (p) => files[p.slice(DIR.length + 1)] ?? null; fake.watch = () => new Promise((r) => wakes.push(r));
  const touch = (...p) => wakes.splice(0).forEach((r) => r(p.map((x) => DIR + "/" + x))), cx = quick();
  keepDelivering(cx);
  try { await nap(30); await body({ runs: () => asked() - before, files, touch, cx }); } finally { on = false; fake.window = was; fake.watch = null; }
}

test("it waits to know its platform, and serve does it elsewhere", async () => {
  const cx = quick(), was = fake.window, before = log.exec.length; fake.window = null; cx.timer.after = (ms) => { cx.asked.push(ms); };
  await keepDelivering(cx); fake.window = { platform: "macos" }; await keepDelivering(cx); fake.window = was;
  assert.deepEqual([cx.asked, log.exec.length - before], [[SOON_MS], 0]);
});

test("an idle deliverer is called back by a new mark or a draft still lying there, by nothing else", async () => {
  let mark = "one";
  await live(() => "idle " + mark + "\n", async ({ runs, files, touch }) => {
    assert.equal(runs(), 1);
    touch("loomr.db-wal", "loomr.db-shm", "loomr.db", "snooze.json"); await nap(30);
    touch("deliver.wake"); await nap(30);
    touch("outbox/t-launch/gone.json", "outbox/t-launch.meta.json"); await nap(30);
    assert.equal(runs(), 1, "the ledger opened by somebody, the same mark, a draft already posted");
    files["deliver.wake"] = mark = "two"; touch("deliver.wake"); await nap(40);
    assert.equal(runs(), 2);
    files["outbox/t-launch/1.json"] = "{}"; touch("outbox/t-launch/1.json"); await nap(20); delete files["outbox/t-launch/1.json"]; await nap(40);
    assert.ok(runs() >= 3);
  });
});

test("a mark written while the deliverer was ending is seen though no change is reported after it", async () => {
  let n = 0;
  await live(() => "idle " + (n++ ? "one" : "zero") + "\n", async ({ runs }) => assert.equal(runs(), 2));
});

test("one that finds another at work asks again later", async () => {
  await live(() => "this window already has one\n", async ({ runs, cx }) => { assert.equal(runs(), 1); assert.ok(cx.asked.includes(AGAIN_MS)); });
  assert.deepEqual([isDraft("E:\\a\\.state\\outbox\\t\\1.json"), isDraft("E:/a/.state/outbox/t.meta.json"), isDraft("E:/a/.state/outbox/t/1.json.tmp")], [true, false, false]);
});
