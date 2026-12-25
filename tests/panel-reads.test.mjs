import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stageMod } from "./stage-mod.mjs";
import { fake, log, reset } from "./loomr/stub/herdr.mjs";
import { byId, textOf } from "./loomr/stub/ui.mjs";
import { fakeCx } from "./loomr/fake-cx.mjs";
import { ACTION, SUMMARY_CHARS, bodyOf, cardStatus, deliverableGroups, eventLines, eventBodyText, troubleOf } from "../core/view.js";
import { DEFAULT_ACCEPT } from "../cli/launch.js";
import { KINDS } from "../cli/ledger.js";
import { askToAdd } from "../core/limits.js";
import { setLang } from "../core/i18n.js";

const NOW = Date.parse("2026-12-25T12:00:00Z"), ts = (m) => new Date(NOW - m * 60_000).toISOString();
const snap = (thread, status, extra = {}) => ({ thread, status, repo: "app", title: thread + " title", updated: ts(1), events: 1, terminal: null, needs: [], needs_open: [], verified: status.startsWith("VERIFIED"), ...extra });
const ev = (id, role, kind, extra = {}) => ({ id, ts: ts(5), role, kind, terminal: null, body: id + " body", evidence: null, assignee: null, ...extra });
async function rig() {
  const dir = await mkdtemp(join(tmpdir(), "panel-reads-"));
  stageMod(fileURLToPath(new URL("../", import.meta.url)), "spec01-panel", dir);
  const { default: Panel } = await import(join(dir, "main.js")), { setLang: lang } = await import(join(dir, "core/i18n.js"));
  reset(); fake.shared["loomr.locale"] = "en";
  const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Panel(); panel.init({}, cx); await cx.settle();
  return { panel, cx, lang, dir, done: () => rm(dir, { recursive: true, force: true }) };
}
const lines = (el) => { const out = []; const walk = (e) => { if (!e || typeof e !== "object") return; if (/^line-/.test(e._a?.id ?? "")) out.push(textOf(e)); (e.kids ?? []).forEach(walk); }; walk(el); return out; };

test("a body of several lines keeps them; one of a single line is cut as before", () => {
  const card = askToAdd({ text: "\u5148\u522b\u52a8 billing", until: null }, "C:/app").body, b = bodyOf(card);
  assert.deepEqual(b.text.split("\n").slice(0, 3), ["\u7ea6\u675f\uff1a\u5148\u522b\u52a8 billing", "\u5230\u671f\uff1a\u6ca1\u6709\u5230\u671f\u65f6\u95f4\uff0c\u76f4\u5230\u4f60\u64a4\u9500", "\u4ed3\u5e93\uff1aC:/app"]);
  assert.equal(b.clipped, false);
  assert.deepEqual(bodyOf("a\r\n\r\n\r\n\r\n  b   c\n- d").text, "a\n\nb c\nd");
  const long = Array.from({ length: 40 }, (_, i) => "line " + i).join("\n"), cut = bodyOf(long);
  assert.deepEqual([cut.clipped, cut.full, cut.text.split("\n").length < 40, cut.text.startsWith("line 0\nline 1")], [true, long, true, true]);
  assert.ok(bodyOf("\u5b57".repeat(3000) + "\nend").text.length < 1000);
  assert.ok([...bodyOf("x".repeat(500)).text].length <= SUMMARY_CHARS);
});

test("the card draws each line on its own row, closed and open", async () => {
  const r = await rig();
  try {
    const t = snap("T", "BLOCKED:needs_input", { blocked_kind: "needs_input", blocked_at: "1", blocked_reason: Array.from({ length: 30 }, (_, i) => "row " + i).join("\n") });
    r.panel.threads = [t]; r.panel.syncInputs();
    const shut = lines(r.panel.pendingCard(t, NOW));
    assert.ok(shut.length > 2 && shut.length < 30 && shut[1] === "row 1", shut.join("|"));
    byId(r.panel.pendingCard(t, NOW), "more-T")._h.on_click({}, r.cx);
    assert.equal(lines(r.panel.pendingCard(t, NOW)).length, 30);
  } finally { await r.done(); }
});

test("a branch the automatic check refused is a failure at a glance, until its worker hands in again", () => {
  const t = snap("G", "STALE", { terminal: "t9", evidence_head: "abc1234" });
  const bounce = ev("b", "system", "attempt_bounce", { gate: "check", ts: ts(3), body: "check gate: bad.txt should not be committed", evidence: { cmd: "loomr kernel", exit: 1, head: "abc1234", summary: "check gate refused wt/g" } });
  const list = [ev("i", "orchestrator", "intent", { ts: ts(9) }), ev("w", "worker", "evidence", { ts: ts(4), evidence: { cmd: "x", exit: 0, head: "abc1234", summary: "done" } }), bounce];
  assert.deepEqual(troubleOf(t, list), { kind: "failed", exit: 1, gate: "check" });
  const g = deliverableGroups([t], new Map([["G", { events: list }]]), { now: NOW });
  assert.deepEqual([g.failed.length, cardStatus(g.failed[0], "failed", NOW).label], [1, "Failed"]);
  assert.equal(troubleOf(t, [...list, ev("w2", "worker", "evidence", { ts: ts(1), evidence: { cmd: "x", exit: 0, head: "def5678", summary: "again" } })]), null);
  assert.deepEqual(troubleOf(t, [ev("f", "system", "attempt_fail", { body: "claude did not start: no login" })]), { kind: "failed", exit: null, gate: null });
  assert.equal(eventBodyText(bounce), "Check failed: bad.txt should not be committed");
});

test("every kind of event has a name of its own, in Chinese too, and the default note is no English line", () => {
  assert.deepEqual(KINDS.filter((k) => !ACTION[k]), []);
  setLang("zh");
  try {
    assert.equal(eventBodyText(ev("d", "orchestrator", "dispatch", { body: DEFAULT_ACCEPT, assignee: { worker: "claude-x" } })), "\u2192 claude-x \u00b7 \u9010\u6761\u5bf9\u7167\u9a8c\u6536\u6807\u51c6\u63d0\u4ea4\u8bc1\u636e\u3002");
    assert.match(eventBodyText(ev("b", "system", "attempt_bounce", { gate: "owns", body: "owns gate: touches x" })), /^\u6539\u4e86\u8303\u56f4\u5916\u7684\u6587\u4ef6\uff1atouches x$/);
  } finally { setLang("en"); }
});

test("a proposed limit has a label of its own, and its last step says what the approval does", async () => {
  const r = await rig();
  try {
    const options = [{ label: "\u6279\u51c6" }, { label: "\u4e0d\u52a0" }], card = (id) => snap(id, "BLOCKED:awaiting_approval", { blocked_kind: "awaiting_approval", blocked_at: "1", blocked_event_id: "e" + id, blocked_options: options });
    const all = [card("ADD"), card("DROP"), card("PLAIN")];
    r.panel.threads = all; r.panel.limitAsks = { ADD: { op: "add" }, DROP: { op: "drop" } }; r.panel.syncInputs();
    const draw = (t) => r.panel.pendingCard(t, NOW), last = (t) => { byId(draw(t), `approve-${t.thread}-ask`)._h.on_click({}, r.cx); return textOf(byId(draw(t), "approve-" + t.thread)); };
    assert.deepEqual(all.map((t) => Boolean(byId(draw(t), "limit-tag-" + t.thread))), [true, true, false]);
    assert.match(last(all[0]), /takes effect/); assert.match(last(all[1]), /ends/); assert.doesNotMatch(last(all[2]), /limit/i);
  } finally { await r.done(); }
});

test("what a check said about a refused branch keeps its lines when opened", () => {
  assert.equal(eventLines({ kind: "attempt_bounce", role: "system", gate: "check", body: "check gate: 2 bad:\n  1. one\n  2. two" }).split("\n").length, 3);
});
