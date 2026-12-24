import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deliverOnce, watchDeliveries, windowOf } from "../cli/deliver.js";
import { seatName, unsentAnswers } from "../cli/notify-queue.js";
import { markerOf, writeMarker } from "../cli/registry.js";
import { prepareOutbox, outboxRoot, writeOutboxDraft } from "../cli/confine.js";
import { deliverReply, unsentOf, unsentWhy, waitingIn } from "../core/view.js";
import { claimName, nameTaken } from "../cli/winbox.js";
import { run } from "../cli/feed.js";
import { queued } from "./store-fixture.js";

const win = test.skipIf(process.platform !== "win32"), root = mkdtempSync(join(tmpdir(), "deliver-"));
let n = 0;
async function rig({ leads = { t1: "idle" }, workers = {} } = {}) {
  const file = join(root, "d" + ++n, "loomr.db"), at = { ...leads, ...workers }, sent = [], fail = {};
  for (const id of Object.keys(leads)) writeMarker(markerOf(file, "s-" + id), { terminal: id, repo: "app", cwd: root, agent: "claude", guard: true, ts: new Date().toISOString() });
  const exec = async (c) => {
    if (c[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: Object.entries(at).map(([address, status]) => ({ address, state: "live", status })) }), stderr: "" };
    if (c[1] === "send") { if (fail[c[2]]) return { code: 1, stdout: "", stderr: JSON.stringify({ error: { kind: fail[c[2]] } }) }; sent.push([c[2], c[3]]); }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const as = (terminal, author) => (...args) => run(args, { env: { FEED_FILE: file, FEED_AUTHOR: author, ...(terminal ? { FEED_TERMINAL: terminal } : {}) }, exec, stdin: () => "" });
  const state = {}, tick = (now = Date.now()) => deliverOnce({ file, env: { FEED_FILE: file }, exec, state, now, seat: () => true });
  return { file, at, sent, fail, exec, lead: as("t1", "lead"), other: as("t2", "lead2"), human: as(null, "me"), tick, state };
}
const ask = async (r, by = r.lead) => { await by("post", "--repo", "app", "--title", "price", "--thread", "T", "--role", "lead"); await by("reply", "T", "--kind", "blocked", "--blocked-kind", "needs_input", "--role", "lead", "with tax?"); };
const answer = (r, text = "with tax") => deliverReply(async (args) => { const x = await r.human(...args); return { code: x.code, stdout: x.out }; }, { thread: "T", terminal: null }, text);

win("an answer goes to the Lead that opened the thread, though a newer Lead runs in the same repo", async () => {
  const r = await rig({ leads: { t1: "idle", t2: "idle" } });
  await ask(r);
  expect(await answer(r)).toEqual({ ok: true, target: "T", workerLive: false });
  expect(r.sent).toEqual([["t1", expect.stringContaining("human answered (with tax)")]]);
});

win("a busy Lead gets the answer when it stops, once, with no serve running", async () => {
  const r = await rig({ leads: { t1: "working" } });
  await ask(r);
  expect(await answer(r)).toMatchObject({ ok: true, waiting: "working" });
  await r.tick(); await r.tick();
  expect([r.sent, unsentAnswers(r.file).map((u) => [u.thread, u.to, u.why])]).toEqual([[], [["T", "t1", "working"]]]);
  r.at.t1 = "idle";
  await r.tick(); await r.tick();
  expect([r.sent.length, unsentAnswers(r.file)]).toEqual([1, []]);
});

win("an answer nobody can take yet is kept and says why; the next Lead gets it, told whose it was", async () => {
  const r = await rig({ leads: { t1: "idle" } });
  await ask(r); delete r.at.t1;
  expect(await answer(r)).toMatchObject({ ok: true, waiting: "no-lead" });
  await r.tick();
  expect(unsentAnswers(r.file)[0]).toMatchObject({ thread: "T", why: "no-lead" });
  r.at.t2 = "idle"; writeMarker(markerOf(r.file, "s-t2"), { terminal: "t2", repo: "app", cwd: root, agent: "claude", guard: true, ts: new Date().toISOString() });
  await r.tick();
  expect(r.sent).toEqual([["t2", expect.stringContaining("its own Lead t1 is gone")]]);
  const gate = await rig(); await ask(gate); gate.fail.t1 = "blocked";
  expect(await answer(gate)).toMatchObject({ waiting: "blocked" });
  await gate.tick(); expect(queued(gate.file).length).toBe(1);
  delete gate.fail.t1; await gate.tick(); expect(gate.sent.length).toBe(1);
});

win("the window says an answer has not arrived, and counts it unless the Lead is only busy", () => {
  const threads = [{ thread: "T", title: "price", repo: "app", status: "OPEN" }], desk = (why, gates = {}) => ({ unsent: [{ thread: "T", to: "t1", why, repo: "app" }], gates, leads: {} });
  expect(waitingIn(threads, desk("no-lead")).length).toBe(1);
  expect(waitingIn(threads, desk("working")).length).toBe(0);
  expect(unsentOf(threads, desk("failed", { t1: { kind: "trust" } }))[0].why).toBe("blocked");
  expect(new Set(["no-lead", "blocked", "working", "not_started", "failed"].map(unsentWhy)).size).toBe(5);
});

win("evidence a confined worker left in its outbox is posted and told to its Lead without serve, once", async () => {
  const r = await rig({ workers: { w1: "working" } });
  await r.lead("post", "--repo", "app", "--title", "x", "--thread", "T", "--role", "lead");
  await r.lead("dispatch", "T", "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go");
  await r.tick(); r.sent.length = 0;
  const box = prepareOutbox(outboxRoot(r.file), "t-launch", { thread: "T", attempt: "launch", author: "w", repo: "app" });
  writeOutboxDraft(box, { kind: "evidence", body: "done", evidence: { cmd: "bun test", exit: 0, head: "abc1234", summary: "green" } });
  await r.tick(); await r.tick();
  expect(r.sent.filter(([, m]) => m.includes("evidence ready"))).toEqual([["t1", expect.stringContaining("T evidence ready (green)")]]);
});

win("a worker that exits with no evidence is told to its Lead once; one that delivered is not", async () => {
  const r = await rig({ workers: { w1: "working" } });
  await r.lead("post", "--repo", "app", "--title", "x", "--thread", "T", "--role", "lead");
  await r.lead("dispatch", "T", "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go");
  let now = Date.now(); const later = () => r.tick((now += 6000));
  await later(); delete r.at.w1;
  await later(); expect(r.sent).toEqual([]);
  await later(); await later(); await later();
  expect(r.sent).toEqual([["t1", expect.stringContaining("worker w1 exited without evidence")]]);
});

win("another live Lead does not take a thread that has one, unless told to", async () => {
  const r = await rig({ leads: { t1: "idle", t2: "idle" }, workers: { w1: "idle" } });
  await ask(r);
  const take = (...more) => r.other("dispatch", "T", "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go", ...more).then((x) => x.code, (e) => e.message);
  expect(await take()).toContain("belongs to Lead t1");
  expect(await r.other("reply", "T", "--kind", "decision", "--role", "lead", "no tax").then(() => "", (e) => e.message)).toContain("belongs to Lead t1");
  expect(await take("--force")).toBe(0);
  const gone = await rig({ leads: { t1: "idle", t2: "idle" }, workers: { w1: "idle" } });
  await ask(gone); delete gone.at.t1;
  expect((await gone.other("dispatch", "T", "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go")).code).toBe(0);
});

win("one process at a time delivers, whoever asks; the watcher ends with its window", async () => {
  const r = await rig(), name = seatName(r.file);
  expect(nameTaken(name)).toBe(false);
  const holder = Bun.spawn([process.execPath, "-e", `const { claimName } = await import(${JSON.stringify(join(import.meta.dir, "../cli/winbox.js"))}); console.log(claimName(${JSON.stringify(name)})); setInterval(() => {}, 1000);`], { stdout: "pipe" });
  await holder.stdout.getReader().read();
  expect([nameTaken(name), await deliverOnce({ file: r.file, env: {}, exec: r.exec, state: {} })]).toEqual([true, false]);
  holder.kill(); await holder.exited;
  expect(claimName(name)).toBe(true);
  const window = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"]);
  let ticks = 0;
  const done = watchDeliveries({ file: r.file, env: {}, exec: r.exec, owner: window.pid, sleep: () => Bun.sleep(20), once: async ({ state }) => { ticks++; state.mine = true; } });
  await Bun.sleep(300); expect(ticks).toBe(1);
  window.kill(); expect(await done).toBe("done");
  expect(windowOf([{ pid: 1, name: "loomr.exe" }, { pid: 2, name: "cmd.exe" }, { pid: 3, name: "herdr-app.exe" }])).toBe(3);
});

win("an answer waiting for a busy Lead still reaches it when the Lead, not knowing, writes to the thread first", async () => {
  for (const write of [["reply", "T", "--kind", "progress", "--role", "lead", "looking around"], ["reply", "T", "--kind", "decision", "--role", "lead", "without tax then"], ["withdraw", "T", "not needed"]]) {
    const r = await rig({ leads: { t1: "working" } });
    await ask(r);
    expect(await answer(r)).toMatchObject({ waiting: "working" });
    await Bun.sleep(5); await r.lead(...write);
    await r.tick(); r.at.t1 = "idle"; await r.tick(); await r.tick();
    expect([write[2] ?? write[0], r.sent.filter(([, m]) => m.includes("human answered (with tax)")).length]).toEqual([write[2] ?? write[0], 1]);
  }
});

win("an answer is not dropped for its age while its thread is open", async () => {
  const r = await rig({ leads: { t1: "idle" } });
  await ask(r); delete r.at.t1;
  expect(await answer(r)).toMatchObject({ waiting: "no-lead" });
  await r.tick(Date.now() + 72 * 3600_000);
  expect(unsentAnswers(r.file).length).toBe(1);
});

win("with nothing to hand over the watcher goes home; a queued answer or a running worker keeps it", async () => {
  const quiet = await rig(), watch = (r, more = {}) => watchDeliveries({ file: r.file, env: {}, exec: r.exec, owner: process.pid, sleep: () => Bun.sleep(5), lingerMs: 60, seat: () => true, ...more });
  await ask(quiet); quiet.sent.length = 0;
  expect(await watch(quiet)).toStartWith("idle ");
  const busy = await rig({ leads: { t1: "working" } }); await ask(busy); await answer(busy);
  expect(await watch(busy, { stayMs: 400 })).toBe("done");
  const works = await rig({ workers: { w1: "working" } });
  await works.lead("post", "--repo", "app", "--title", "x", "--thread", "T", "--role", "lead");
  await works.lead("dispatch", "T", "--worker", "w", "--terminal", "w1", "--runtime", "hc", "--accept", "go");
  expect(await watch(works, { stayMs: 400 })).toBe("done");
});
