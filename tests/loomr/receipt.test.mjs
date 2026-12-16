// Honest delivery receipts: Enter always sends at once (no queue in the mod, also while the agent works); the sent
// message shows at once as a bubble at the bottom of its agent's chat with how the send went, and goes when its real
// row comes in the feed. A send that did not go stays, with Retry and × (Clear and resend when the agent's own box is full). Receipts are per agent.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./stub/herdr.mjs";
import { textOf, byId, lastList } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { ChatView } from "../../mods/loomr/chat.js";
import { Composer, RECEIPT_ROWS } from "../../mods/loomr/composer.js";
import { reconcileReceipts, sameMessage, filesLabel, receiptPreview, userRowIds, RECEIPT_STATE } from "../../mods/loomr/pure.js";
import * as pure from "../../mods/loomr/pure.js";
import * as composerMod from "../../mods/loomr/composer.js";
import { KEY_AGENT } from "../../mods/loomr/state.js";
import { KEY_CONFIG } from "../../mods/loomr/config.js";
import { existsSync } from "node:fs";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command });
const end = { type: "end", ok: true };
const user = (id, text, ts = Date.now()) => ({ type: "row", id, k: "user", text, ts });
const asst = (id, text) => ({ type: "row", id, k: "assistant", text, ts: Date.now() });
const T = new Proxy({}, { get: (_t, k) => `#${k}` });

let sent, gate, rows;
beforeEach(() => {
  reset(); sent = []; gate = null;
  fake.spaces = [space()];
  fake.agents = [agent("t1", "working"), agent("t2", "idle")];
  fake.shared[KEY_CONFIG] = { file: { orchestrator_mode: false }, bad: false, text: null };
  fake.shared[KEY_AGENT] = "t1";
  rows = { t1: [user("u1", "hi", 1), asst("a1", "hello")], t2: [user("v1", "other chat", 1)] };
  fake.exec = (cmd, args) => {
    const terminal = args[args.indexOf("--terminal") + 1];
    if (args[0] === "feed") {
      const r = rows[terminal] ?? [];
      return jl(header("feed"), { type: "log", agent: "claude", path: `/logs/${terminal}.jsonl`, start: 0, size: 10, cursor: "c" },
        { type: "splice", at: 0, count: r.length }, ...r, end);
    }
    if (args[0] !== "send") return jl(header(args[0]), end);
    sent.push([terminal, args[args.indexOf("--text") + 1]]);
    const reply = () => jl(header("send"), { type: "done", result: fake.sendResult ?? "sent", message: fake.sendMessage ?? null }, end);
    return gate ? gate.then(reply) : reply();
  };
});

async function chat() {
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle();
  v.render(cx);
  const c = v.composer;
  const enter = async (text, e = {}) => { c.input.set_value(text); c.input._h.submit(e, cx); await cx.settle(); };
  const receipts = () => byId(v.render(cx), "receipts");
  const poll = async () => { await v.refresh(cx); await cx.settle(); };
  return { cx, v, c, enter, receipts, poll };
}
const hold = () => { let open; gate = new Promise((r) => { open = r; }); return () => { gate = null; open(); }; };

test("(a) Enter while the agent is working sends at once: nothing is held in a queue", async () => {
  const { c, enter } = await chat();
  assert.equal(fake.agents[0].status, "working");
  await enter("first\n");
  await enter("second\n", { secondary: true });   // ⌘Enter is no fork: the same send
  await enter("third\n");
  assert.deepEqual(sent, [["t1", "first"], ["t1", "second"], ["t1", "third"]]);
  assert.equal(c.input.value(), "");
  // The queue is gone from the mod: no state, no strip, no hint, no tick.
  for (const k of ["queues", "flow", "flushing", "tickQueue", "queueStep", "enqueue", "sendQueued"]) assert.equal(c[k], undefined, k);
  for (const k of ["QUEUE_TICK_MS", "QUEUE_ROWS", "EDIT_FULL"]) assert.equal(composerMod[k], undefined, k);
  for (const k of ["isWorking", "queueStep", "queueLabel", "queuePreview", "QUEUE_SETTLE_MS"]) assert.equal(pure[k], undefined, k);
  const el = c.render(fake.agents[0], T);
  assert.equal(byId(el, "queue"), null); assert.equal(byId(el, "queue-hint"), null);
  assert.equal(existsSync(new URL("./queue.test.mjs", import.meta.url)), false);
});

test("(a) sends to one agent go out one after another, each at once in the order typed", async () => {
  const { c, cx } = await chat();
  const open = hold();
  c.input.set_value("one"); c.input._h.submit({}, cx);
  c.input.set_value("two"); c.input._h.submit({}, cx);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sent, [["t1", "one"]], "the second waits for the first send's answer, not for the agent");
  assert.deepEqual(c.receiptsOf("t1").map((r) => [r.text, r.state]), [["one", "sending"], ["two", "sending"]]);
  open(); await cx.settle(); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sent, [["t1", "one"], ["t1", "two"]]);
  assert.deepEqual(c.receiptsOf("t1").map((r) => r.state), ["sent", "sent"]);
});

test("(b) Enter shows the message at once at the bottom of the chat, with Sending…, and the chat goes to its end", async () => {
  const { v, c, cx, receipts } = await chat();
  v.follow = false;   // reading older messages
  const open = hold();
  c.addFiles(["/tmp/shot.png", "/tmp/notes.txt"], cx);
  c.input.set_value("Fix the login page"); c.input._h.submit({}, cx);
  await new Promise((r) => setTimeout(r, 5));
  let el = receipts();
  assert.ok(el, "a bubble before the send answered");
  const [r] = c.receiptsOf("t1");
  assert.match(textOf(byId(el, `receipt-${r.id}`)), /^Fix the login page 1 张图片 · 1 个文件 发送中…$/);
  assert.equal(v.follow, true, "back to the newest message");
  // Under the list, after it: in the chat's body, not in the composer.
  const root = v.render(cx);
  assert.ok(byId(root, "receipts-col")); assert.equal(byId(byId(root, "composer"), "receipts"), null);
  open(); await cx.settle(); await new Promise((r) => setTimeout(r, 5));
  assert.match(textOf(byId(receipts(), `receipt-state-${r.id}`)), /^已发送$/);
  // An unconfirmed send says it waits for the agent.
  fake.sendResult = "unconfirmed";
  c.input.set_value("Also the logout"); c.input._h.submit({}, cx); await cx.settle();
  const r2 = c.receiptsOf("t1")[1];
  assert.equal(textOf(byId(receipts(), `receipt-state-${r2.id}`)), RECEIPT_STATE.waiting);
  assert.equal(RECEIPT_STATE.waiting, "等待 agent 响应…");
  fake.sendResult = undefined;
});

test("(b) receipts are not list rows: the list's heights do not change; only the newest few show", async () => {
  const { c, cx, v, enter, receipts } = await chat();
  v.render(cx); const before = lastList._args.sizes.slice();
  await enter("one\n");
  v.render(cx);
  assert.deepEqual(lastList._args.sizes, before, "no guessed height for a receipt");
  for (let i = 0; i < 4; i++) await enter(`m${i}\n`);
  assert.equal(c.receiptsOf("t1").length, 5);
  const el = receipts();
  assert.equal(el.kids.filter((k) => /^receipt-\d+$/.test(k?._a?.id ?? "")).length, RECEIPT_ROWS);
  assert.equal(textOf(byId(el, "receipts-more")), "+2 条更早记录");
});

test("(c) the matching real user row takes the bubble away: never two of the same message", async () => {
  const { c, enter, receipts, poll, v, cx } = await chat();
  await enter("Fix the login page\n");
  assert.ok(receipts());
  await poll();
  assert.ok(receipts(), "no new row yet: the bubble stays");
  rows.t1 = [...rows.t1, user("u2", "Fix the login page")];
  await poll();
  assert.equal(receipts(), null, "the real row came: the bubble went");
  assert.deepEqual(c.receiptsOf("t1"), []);
  const shown = v.shownRows().filter((r) => r.text === "Fix the login page");
  assert.equal(shown.length, 1, "the message shows once");
  // The agent may write it another way (file names): a newer user row ends the oldest waiting receipt.
  await enter("Look at this\n");
  rows.t1 = [...rows.t1, user("u3", "Look at this [Image #1]")];
  await poll();
  assert.equal(receipts(), null);
  await enter("Third\n");
  rows.t1 = [...rows.t1, user("u4", "something typed in the terminal")];
  await poll();
  assert.equal(receipts(), null, "a newer user turn after the send ends a sent receipt");
  // An old row with the same text (there before the send) does not.
  await enter("hi\n");
  await poll();
  assert.ok(receipts(), "u1 \"hi\" was there before the send");
  void cx;
});

test("(d) unsubmitted or a failed send keeps the bubble with the reason and a way on; a resend goes again, × dismisses it", async () => {
  const { c, enter, receipts, poll, cx } = await chat();
  fake.sendResult = "unsubmitted"; fake.sendMessage = null;
  await enter("stuck in the box\n");
  const [r] = c.receiptsOf("t1");
  assert.equal(r.state, "unsubmitted");
  assert.match(textOf(byId(receipts(), `receipt-state-${r.id}`)), /^文字已在 Agent 的输入框中，但没有发送。请在终端里按 Enter。 清空并重发 打开终端 ×$/);
  // A newer user row of another text does not hide it: only its own text does.
  rows.t1 = [...rows.t1, user("u9", "unrelated")];
  await poll();
  assert.equal(c.receiptsOf("t1").length, 1);
  // Clear and resend: the same text again; the bubble says what it does, then Sent.
  fake.sendResult = undefined;
  const open = hold();
  byId(receipts(), `receipt-clear-${r.id}`)._h.on_click({}, cx);
  await new Promise((res) => setTimeout(res, 5));
  assert.match(textOf(byId(receipts(), `receipt-state-${r.id}`)), /正在清空输入框，随后发送…/);
  open(); await cx.settle(); await new Promise((res) => setTimeout(res, 5));
  assert.deepEqual(sent.map((s) => s[1]), ["stuck in the box", "stuck in the box"]);
  assert.equal(r.state, "sent");
  for (const b of ["retry", "clear", "terminal"]) assert.equal(byId(receipts(), `receipt-${b}-${r.id}`), null, "nothing to press once it went");
  // A failed send: the reason, Retry and ×; × takes it away and sends nothing.
  fake.sendResult = "failed"; fake.sendMessage = "The agent's terminal is gone.";
  await enter("lost\n");
  const f = c.receiptsOf("t1").at(-1);
  assert.equal(f.state, "failed");
  assert.match(textOf(byId(receipts(), `receipt-state-${f.id}`)), /Agent 的终端已关闭。 重试 ×$/);
  const n = sent.length;
  byId(receipts(), `receipt-drop-${f.id}`)._h.on_click({}, cx);
  assert.equal(c.receiptsOf("t1").includes(f), false);
  assert.equal(sent.length, n);
  // A send error from the helper itself (it did not answer): the same.
  fake.exec = ((prev) => (cmd, args) => args[0] === "send" ? { code: 1, stdout: "", stderr: "boom" } : prev(cmd, args))(fake.exec);
  await enter("broken\n");
  const e = c.receiptsOf("t1").at(-1);
  assert.equal(e.state, "failed"); assert.match(e.note, /没有响应/);
  assert.ok(byId(receipts(), `receipt-retry-${e.id}`)); assert.ok(byId(receipts(), `receipt-drop-${e.id}`));
  fake.sendResult = undefined; fake.sendMessage = undefined;
});

test("(e) receipts belong to their agent: another agent's chat never shows them", async () => {
  const { c, v, cx, enter, receipts } = await chat();
  const open = hold();
  c.input.set_value("for t1"); c.input._h.submit({}, cx);
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(receipts());
  fake.shared[KEY_AGENT] = "t2";
  v.tick(cx); await cx.settle();
  assert.equal(v.address, "t2");
  assert.equal(receipts(), null, "t2's chat shows none of t1's");
  open(); await cx.settle(); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sent, [["t1", "for t1"]], "it still went to t1");
  await enter("for t2\n");
  assert.deepEqual(c.receiptsOf("t2").map((r) => r.text), ["for t2"]);
  assert.deepEqual(c.receiptsOf("t1").map((r) => r.text), ["for t1"]);
  // t2's row comes; t1's receipt is not touched by it.
  rows.t2 = [...rows.t2, user("v2", "for t1")];
  await v.refresh(cx); await cx.settle(); v.render(cx);
  assert.deepEqual(c.receiptsOf("t1").map((r) => r.text), ["for t1"], "a row in t2's feed is not t1's");
  fake.shared[KEY_AGENT] = "t1";
  v.tick(cx); await cx.settle();
  assert.match(textOf(receipts()), /for t1/); assert.doesNotMatch(textOf(receipts()), /for t2/);
  // Drafts stay per agent too.
  c.input.set_value("half typed");
  c.box(fake.agents[1]); assert.equal(c.input.value(), "");
  c.box(fake.agents[0]); assert.equal(c.input.value(), "half typed");
});

test("pure: reconcileReceipts, sameMessage, filesLabel, receiptPreview", () => {
  const at = 1_000_000;
  const p = (id, text, state = "sent", seen = new Set(), files = []) => ({ id, text, files, sent: text, at, seen, state, note: null });
  const rs = [p(1, "one"), p(2, "two"), p(3, "three", "failed")];
  assert.equal(reconcileReceipts(rs, []), rs, "nothing came: the same array");
  // By text first (out of order), then by a newer user turn; failed only by its own text.
  let left = reconcileReceipts(rs, [{ id: "x", k: "user", text: "two", ts: at }, { id: "y", k: "user", text: "zzz", ts: at }]);
  assert.deepEqual(left.map((r) => r.id), [3]);
  left = reconcileReceipts(rs, [{ id: "x", k: "user", text: "three", ts: at }]);
  assert.deepEqual(left.map((r) => r.id), [1, 2]);
  // Not: a note from another agent, a row seen before the send, a row much older than the send, an assistant row.
  const seen = p(4, "hi", "sent", new Set(["old"]));
  for (const row of [{ id: "n", k: "user", from: "t2 w", text: "hi", ts: at }, { id: "old", k: "user", text: "hi", ts: at },
    { id: "o2", k: "user", text: "hi", ts: at - 120000 }, { id: "a", k: "assistant", text: "hi", ts: at }]) {
    assert.equal(reconcileReceipts([seen], [row]).length, 1, row.id);
  }
  assert.equal(reconcileReceipts([seen], [{ id: "n2", k: "user", text: "hi" }]).length, 0, "a row without ts: by seen only");
  assert.deepEqual([...userRowIds([{ id: "u", k: "user" }, { id: "n", k: "user", from: "x" }, { id: "a", k: "assistant" }])], ["u"]);
  // Text: spaces do not count; the typed text inside the row (files named another way); a cut row by its start.
  assert.ok(sameMessage({ text: "fix  the\nbug", sent: "fix  the\nbug" }, { text: "fix the bug" }));
  assert.ok(sameMessage({ text: "look", sent: "look /tmp/a.png" }, { text: "look [Image #1]" }));
  const long = "x".repeat(300);
  assert.ok(sameMessage({ text: long, sent: long }, { text: "x".repeat(250) + "…" }));
  assert.ok(!sameMessage({ text: "a", sent: "a" }, { text: "" }));
  assert.equal(filesLabel(["/a.png", "/b.JPG", "/c.txt"]), "2 张图片 · 1 个文件");
  assert.equal(filesLabel(["/a.png"]), "1 张图片");
  assert.equal(filesLabel([]), "");
  assert.equal(receiptPreview("a\nb\nc", 2), "a\nb…");
  assert.equal(receiptPreview("y".repeat(500), 6, 10), "y".repeat(10) + "…");
  assert.equal(receiptPreview("short\n\n"), "short");
});

test("a \"/\" command that went needs no bubble: it makes no chat message", async () => {
  const { c, enter, receipts } = await chat();
  await enter("/clear\n");
  assert.deepEqual(sent.at(-1), ["t1", "/clear"]);
  assert.deepEqual(c.receiptsOf("t1"), []); assert.equal(receipts(), null);
  void Composer;
});
