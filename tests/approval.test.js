import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { makeEngine } from "../cli/bot.js";
import { handler } from "../cli/serve.js";
import { run } from "../cli/feed.js";
import { appendEvent, makeEvent, readEvents } from "../cli/ledger.js";
import { choicesOf, replyArgs } from "../core/view.js";
import { foldThreads } from "../core/ledger.js";
import { sandbox, GROK, CARD, TOKEN } from "./bot-fixture.js";

const NOT_AN_APPROVAL = ["不行", "拒绝", "先别", "先别合", "为什么要删？", "不同意", "不可以", "不批准", "等一下", "再想想", "可以吗？", "可以？", "同意，但是先补测试", "可以，不过别推", "批准之前先跑一遍测试", "我不确定", "取消", "停", "否", "没看懂", "能换个方案吗", "暂不处理",
  "no", "nope", "Not now", "wait, why?", "I don't think so", "yes?", "ok?", "yes but run the tests first", "ok, hold on", "approve it only after the tests", "not approved", "why delete it?", "maybe later", "hmm", "don't", "never", "looks risky", "can we discuss?", "A", "👍", "..."];
const AN_APPROVAL = ["批准", "批准。", "我批准", "同意", "我同意", "可以", "可以！", " 可以 ", "approve", "Approve", "APPROVED.", "I approve", "yes", "Yes!", "ok", "OK.", "\"Approve\""];
const state = async (s, id) => foldThreads(await readEvents(s.file)).find((t) => t.thread === id);
const answer = async (s, id, ...words) => { const r = await run(["reply", id, "--kind", "reply", "--role", "human", ...words], { env: { FEED_FILE: s.file, FEED_AUTHOR: "victor", LOOM_NO_NOTIFY: "1" }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), stdin: () => "" }); return { code: r.code, said: r.out + r.err, last: (await readEvents(s.file)).findLast((e) => e.thread === id) }; };
const page = (s) => {
  const h = handler({ env: { FEED_FILE: s.file, LOOMR_CONFIG: s.config, HOME: s.dir, PATH: "" }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), chat: { watch: () => {}, close: async () => {} } });
  return async (path, body, headers = {}) => { const r = await h(new Request("http://127.0.0.1:4200" + path, { method: "POST", body: JSON.stringify(body), headers: { host: "127.0.0.1:4200", "content-type": "application/json", ...headers } })); return [r.status, await r.json()]; };
};

test("a refusal, a question or a doubt, in Chinese or English, is delivered as a reply and approves nothing", async () => {
  const wrong = [];
  for (const words of NOT_AN_APPROVAL) {
    const s = sandbox(), before = await state(s, CARD.A);
    expect(before.blocked_kind).toBe("awaiting_approval");
    const r = await answer(s, CARD.A, words);
    expect([r.code, r.last.role, r.last.body]).toEqual([0, "human", words]);
    const t = await state(s, CARD.A);
    if (r.last.approval_of !== undefined || r.last.approved_head !== undefined || r.last.approve !== undefined || t.approval) wrong.push(words);
    expect(t.approval_asked).toBe(true);
  }
  expect(wrong).toEqual([]);
}, 60000);

test("only a whole answer that is an approval word, or one that carries the mark, approves", async () => {
  for (const words of AN_APPROVAL) {
    const s = sandbox(), before = await state(s, CARD.A), r = await answer(s, CARD.A, words);
    expect([words, r.last.approval_of, r.last.approved_head]).toEqual([words, before.blocked_event_id, before.blocked_head]);
    expect((await state(s, CARD.A)).approval).toMatchObject({ head: before.blocked_head, reply_id: r.last.id });
  }
  const s = sandbox(), before = await state(s, CARD.A), r = await answer(s, CARD.A, "--approve", "合吧，注意看一眼日志");
  expect([r.last.approve, r.last.approval_of, r.last.approved_head]).toEqual([true, before.blocked_event_id, before.blocked_head]);
  expect((await state(s, CARD.A)).approval).toMatchObject({ head: before.blocked_head });
}, 60000);

test("the mark goes on a human's reply to an open approval question, and nowhere else", async () => {
  const s = sandbox();
  await answer(s, CARD.A, "不行");
  const count = (await readEvents(s.file)).length;
  await expect(answer(s, CARD.A, "--approve", "批准")).rejects.toThrow(/waits for an approval/);
  await expect(run(["reply", CARD.B, "--kind", "reply", "--role", "worker", "--approve", "ok"], { env: { FEED_FILE: s.file, FEED_AUTHOR: "w" }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), stdin: () => "" })).rejects.toThrow(/--approve goes with/);
  expect((await readEvents(s.file)).length).toBe(count);
});

test("an old ledger's approval whose words are not an approval no longer counts; its events stay as they were", async () => {
  for (const [words, counts] of [["不行", false], ["为什么要删？", false], ["I don't think so", false], ["Approve (relayed by bot:grok)", false], ["Approve", true], ["批准", true]]) {
    const s = sandbox(), q = await state(s, CARD.A);
    await appendEvent(s.file, null, () => makeEvent({ thread: CARD.A, repo: q.repo, author: "victor", role: "human", kind: "reply", body: words, approval_of: q.blocked_event_id, approved_head: q.blocked_head }));
    const t = await state(s, CARD.A);
    expect([words, Boolean(t.approval), t.approval_asked]).toEqual([words, counts, true]);
    expect((await readEvents(s.file)).at(-1)).toMatchObject({ body: words, approval_of: q.blocked_event_id, approved_head: q.blocked_head });
  }
});

test("a bot, a worker or a lead cannot carry the mark", async () => {
  const s = sandbox(), q = await state(s, CARD.A), base = { thread: CARD.A, repo: q.repo, kind: "reply", body: "yes" }, pins = { approval_of: q.blocked_event_id, approved_head: q.blocked_head };
  for (const who of [{ role: "bot", author: "bot:grok", terminal: null }, { role: "worker", author: "claude", terminal: "t3ka" }, { role: "orchestrator", author: "victor", terminal: "t2zq" }])
    for (const mark of [{ approve: true }, { approve: true, ...pins }]) expect(() => makeEvent({ ...base, ...who, ...mark })).toThrow();
  expect(() => makeEvent({ ...base, role: "human", author: "victor", approve: true })).toThrow(/next to approval_of/);
  for (const v of ["true", 1, false]) expect(() => makeEvent({ ...base, role: "human", author: "victor", ...pins, approve: v })).toThrow(/approve is true/);
  const call = makeEngine({ file: s.file, principal: GROK, env: { LOOM_NO_NOTIFY: "1" } }), rev = (await call("card", { card_id: CARD.A })).card.ask.rev;
  expect((await call("answer", { card_id: CARD.A, rev, decision: "approve", idempotency_key: "tg:f", approve: true })).error_code).toBe("INVALID_ARGS");
  const web = page(s), signed = { authorization: "Bearer " + TOKEN };
  const [status] = await web("/v1/answer", { card_id: CARD.A, rev, decision: "approve", idempotency_key: "tg:g", approve: true }, signed);
  expect(status).toBeGreaterThanOrEqual(400);
  expect(await state(s, CARD.A)).toMatchObject({ blocked_kind: "awaiting_approval", approval: null });
});

test("POST /api/reply: the button's mark approves whatever language the page speaks; words alone do not", async () => {
  for (const [body, approved] of [[{ text: "批准（由 bot:grok 转达）", approve: true }, true], [{ text: "Approve (relayed by bot:grok)", approve: true }, true], [{ text: "拒绝（由 bot:grok 转达）" }, false], [{ text: "已拒绝：bot:grok 转达的 approve 没有确认" }, false], [{ text: "以后再说" }, false], [{ text: "批准" }, true]]) {
    const s = sandbox(), q = await state(s, CARD.A), [status] = await page(s)("/api/reply", { thread: CARD.A, expected_event_id: q.blocked_event_id, expected_head: q.blocked_head, ...body });
    const t = await state(s, CARD.A);
    expect([body.text, status, t.blocked_kind, t.approval?.head ?? null]).toEqual([body.text, 200, null, approved ? q.blocked_head : null]);
  }
  const s = sandbox(), web = page(s), count = (await readEvents(s.file)).length;
  for (const body of [{ text: "x", approve: "true" }, { text: "x", approve: false }, { dismiss: true, approve: true }]) expect((await web("/api/reply", { thread: CARD.A, ...body }))[0]).toBe(400);
  expect((await readEvents(s.file)).length).toBe(count);
});

test("choices: the system's Approve means yes, its Not now and a lead's own labels do not, and no question but an approval does", () => {
  const card = (kind, ...labels) => ({ blocked_kind: kind, blocked_options: labels.map((label, i) => ({ label, recommended: i === 0 })) });
  const yes = (t) => choicesOf(t).filter((c) => c.approves).map((c) => c.label);
  expect(yes(card("awaiting_approval", "Approve", "Not now"))).toEqual(["Approve"]);
  expect(yes(card("awaiting_approval", "批准", "以后再说"))).toEqual(["批准"]);
  expect(yes(card("awaiting_approval", "Ship it to staging", "先灰度", "Cancel"))).toEqual([]);
  expect(yes(card("needs_input", "Approve", "yes"))).toEqual([]);
  expect(replyArgs({ thread: "t" }, "Approve", true)).toEqual(["reply", "t", "--kind", "reply", "--role", "human", "--approve", "Approve"]);
  expect(replyArgs({ thread: "t" }, "Not now")).toEqual(["reply", "t", "--kind", "reply", "--role", "human", "Not now"]);
});

test("both surfaces take a button's meaning from the choice, never from the words it shows", () => {
  const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const work = read("web/src/work.jsx"), panel = read("mods/spec01-panel/main.js");
  expect(work).toContain('r().decision === "approve"));');
  expect(work).toContain("choices().some((c) => c.label === label && c.approves)");
  expect(work).toMatch(/const decline = \(\) => props\.act\.answer\(props\.t, [^\n]*tr\(" is not confirmed"\)\);/);
  expect(panel).toContain("if (choice.approves) this.answer(t.thread, choice.label, cx, null, true);");
  expect(panel.match(/this\.answer\([^;\n]*true\)/g)).toHaveLength(1);
  expect(panel).toContain("const yes = choices.find((o) => o.approves)");
});
