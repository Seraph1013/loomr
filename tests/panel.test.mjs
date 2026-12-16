import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadFeed, pendingOf, streamOf, streamCards, splitActiveCards, ACTIVE_WINDOW_MS, taskStatus, eventBodyText, evidenceUrl, isNoiseEvent, latestEventOf, historySlice, HISTORY_PAGE, HISTORY_STEP,
  deliverableGroups, GROUP_ROWS, RECENT_WINDOW_MS, STALLED_WINDOW_MS, SNOOZE_1D_MS, SNOOZE_3D_MS, QUOTE_SHARED_KEY,
  snoozeFile, parseSnooze, pruneSnooze, setSnoozeEntry, nextSnoozeExpiry, snoozeLeft, quoteTextFor, sliceGroup,
  plain, calmText, summaryOf, fullPostText, SUMMARY_CHARS, postsOf, handleOf, postByline, evidenceLine, foldHint, matches, replySteps, deliverReply, focusCommand, statusLed,
  ROLE_NAME, ROLE_TAG, scopeRepo, shownRepo, inScope, offScopeBlocked, choicesOf,
  okrTab, descendantsOf, markOf, okrSummary, looseLine, okrState, okrEmpty,
  pinArtifacts, pinsOf, hrefOf, openTarget, pinText,
  threadRepos, defaultScope, scopeChips, RECEIPT_MS, receiptOf, liveReceipt, blockedTag,
  cardStatus, isCompactGroup, compactRow, COMPACT_GROUPS, terminalBlocked, rowTerminal, pastWorker, verifiedMark,
} from "../mods/spec01-panel/panel.js";
import { SKINS, inkOf, nativeTheme } from "../mods/spec01-kit/skins.js";
import { fake, log, reset } from "./loomr/stub/herdr.mjs";
import { byId, textOf } from "./loomr/stub/ui.mjs";
import { fakeCx } from "./loomr/fake-cx.mjs";
import { agent, space } from "./loomr/fixtures.mjs";

const snap = (thread, status, extra = {}) => ({ thread, status, repo: "r", title: thread + " title", updated: "2026-12-07T00:00:00Z", events: 1, terminal: null, needs: [], needs_open: [], ...extra });
const ev = (id, role, kind, extra = {}) => ({ id, ts: "2026-12-07T00:00:00Z", role, kind, terminal: null, body: id + " body", evidence: null, assignee: null, ...extra });

test("待决 holds exactly the BLOCKED threads, 动态 lists newest first", () => {
  const threads = [snap("a", "OPEN"), snap("b", "BLOCKED:needs_input", { updated: "2026-12-07T02:00:00Z" }), snap("c", "BLOCKED:awaiting_approval"), snap("d", "LIVE:t1", { updated: "2026-12-07T01:00:00Z" })];
  assert.deepEqual(pendingOf(threads).map((t) => t.thread), ["b", "c"]);
  assert.deepEqual(streamOf(threads).map((t) => t.thread), ["b", "d", "a", "c"]);
  assert.deepEqual(["BLOCKED:x", "LIVE:t1", "VERIFIED:abc", "STALE", "OPEN"].map(statusLed), ["blocked", "working", "done", "idle", "idle"]);
});

test("card text drops markdown syntax: headings, emphasis, code ticks, quotes, list marks, links", () => {
  const body = "## What to build\n先将 **`/Users/v/herdr`** 克隆到 __独立__ 目录\n\n### 验收\n- 跑 `bun test`\n> 引用 [文档](http://x)\n```sh\nls\n```";
  assert.equal(plain(body), "先将 /Users/v/herdr 克隆到 独立 目录 跑 bun test 引用 文档 ls");
  assert.equal(plain(null), "");
});

test("动态 is one timeline of posts across threads, newest first, each reply quoting its intent", () => {
  const at = (m) => `2026-12-07T00:0${m}:00Z`;
  const a = snap("A", "LIVE:t2", { title: "**做** A" });
  const b = snap("B", "OPEN", { title: "做 B" });
  const events = new Map([
    ["A", { events: [
      ev("a1", "orchestrator", "intent", { ts: at(0), title: "做 A", body: "## What to build\n细节" }),
      ev("a2", "orchestrator", "dispatch", { ts: at(1), terminal: "t1", body: "照票验收", assignee: { worker: "w", terminal: "t2" } }),
      ev("a3", "system", "progress", { ts: at(2), body: "retire: 收了 t2" }),
      ev("a4", "worker", "evidence", { ts: at(3), terminal: "t2", body: "", evidence: { cmd: "bun test", exit: 0, head: "abcdef123", summary: "**9 pass**" } }),
      ev("a5", "worker", "decision", { ts: at(4), terminal: "t2", body: "完成" }),
      ev("a6", "worker", "decision", { ts: at(5), terminal: "t2", body: "**完成**" }),
      ev("a7", "worker", "progress", { ts: at(6), body: "" }),
    ] }],
    ["B", { events: [ev("b1", "human", "reply", { ts: "2026-12-07T00:03:30Z", author: "local:user:victor", body: "选 B" })] }],
  ]);
  const posts = postsOf([a, b], events);
  assert.deepEqual(posts.map((p) => p.event.id), ["a5", "b1", "a4", "a2", "a1"]);
  assert.deepEqual(posts.map((p) => p.text), ["完成", "选 B", "", "→ w · 照票验收", "做 A · 细节"]);
  assert.deepEqual(posts.map((p) => p.quote?.title ?? null), ["做 A", "做 B", "做 A", "做 A", null]);
  assert.equal(posts[1].quote.thread, "B");
  assert.deepEqual(posts.map((p) => handleOf(p.event)), ["t2", "victor", "t2", "t1", "?"]);
  assert.equal(evidenceLine(posts[2].event.evidence), "⊢ $ bun test · exit 0 · @abcdef1 · 9 pass");
  assert.deepEqual(postsOf([a, b], events, 2).map((p) => p.event.id), ["a5", "b1"]);
  assert.deepEqual(postsOf([snap("C", "OPEN")], events), []);
});

test("foldHint points at the full body of a long event", () => {
  assert.equal(foldHint(ev("l", "worker", "evidence", { body_ref: { sha256: "s", bytes: 4096 } })), "⋯ +4096B · feed body l");
  assert.equal(foldHint(ev("s", "worker", "reply")), null);
});

test("search matches every word across title, body, terminal and evidence", () => {
  const t = snap("SPEC-1", "OPEN", { title: "Feed engine", terminal: "t23q" });
  const events = [ev("e", "worker", "evidence", { evidence: { cmd: "bun test", exit: 0, head: "abc1234", summary: "42 pass" } })];
  assert.equal(matches(t, events, ""), true);
  assert.equal(matches(t, events, "feed T23Q"), true);
  assert.equal(matches(t, events, "42 pass"), true);
  assert.equal(matches(t, events, "feed nope"), false);
});

test("a reply goes to the blocked terminal first, then lands in the feed as a human reply", async () => {
  const calls = [];
  const feed = async (args) => { calls.push(args); return { code: 0, stdout: "", stderr: "" }; };
  assert.deepEqual(await deliverReply(feed, snap("b", "BLOCKED:needs_input", { terminal: "t9" }), "  选 A  "), { ok: true, target: "t9" });
  assert.deepEqual(calls, [["send", "--raw", "t9", "选 A"], ["reply", "b", "--kind", "reply", "--role", "human", "选 A"]]);
  assert.deepEqual(replySteps(snap("x", "BLOCKED:needs_input"), "ok"), [["reply", "x", "--kind", "reply", "--role", "human", "ok"]]);
  assert.deepEqual(replySteps(snap("l", "LIVE:t3", { terminal: "t3" }), "ok").map((s) => s[0]), ["send", "reply"]);
  assert.deepEqual(replySteps(snap("s", "STALE", { terminal: "t3" }), "ok").map((s) => s[0]), ["reply"]);
  assert.equal(await deliverReply(feed, snap("b", "OPEN"), "   "), null);
});

test("a failed send writes no reply and says which step failed", async () => {
  const calls = [];
  const feed = async (args) => { calls.push(args[0]); return { code: 1, stdout: "", stderr: "feed: send to hc t9 failed: no such terminal\n" }; };
  assert.deepEqual(await deliverReply(feed, snap("b", "BLOCKED:needs_input", { terminal: "t9" }), "go"),
    { ok: false, step: "send", target: "t9", note: "feed: send to hc t9 failed: no such terminal" });
  assert.deepEqual(calls, ["send"]);
});

test("loadFeed re-reads a thread only when its update stamp changed", async () => {
  const calls = [];
  let threads = [snap("a", "OPEN"), snap("b", "OPEN")];
  const feed = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "ls") return { code: 0, stdout: JSON.stringify(threads), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ thread: {}, events: [ev(args[1] + calls.length, "worker", "progress")], cursor: "x" }), stderr: "" };
  };
  const first = await loadFeed(feed);
  threads = [snap("a", "OPEN"), snap("b", "OPEN", { events: 2 })];
  calls.length = 0;
  const second = await loadFeed(feed, first.events);
  assert.deepEqual(calls, ["ls --json", "show b --json"]);
  assert.equal(second.events.get("a"), first.events.get("a"));
  await assert.rejects(loadFeed(async () => ({ code: 2, stdout: "", stderr: "feed: boom\n" })), /feed: boom/);
});

test("badge click focuses the pane showing the terminal, else the agent, else peeks", () => {
  const ctx = { agents: [{ address: "t2" }], panes: [{ terminal: "t1" }] };
  assert.deepEqual(["t1", "t2", "t3"].map((t) => focusCommand(t, ctx)), [
    ["pane.focus", { terminal: "t1" }], ["agent.focus", { terminal: "t2" }], ["terminal.peek", { terminal: "t3" }],
  ]);
});

test("against the real feed CLI, the panel's reply unblocks a thread with no terminal", { skip: process.platform === "win32" && "real feed CLI is POSIX-only in this branch" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-"));
  const env = { ...process.env, FEED_FILE: join(dir, "feed.jsonl"), FEED_LIVE: "", FEED_AUTHOR: "test" };
  const cli = fileURLToPath(new URL("../cli/feed.js", import.meta.url));
  const feed = async (args) => {
    const proc = Bun.spawn([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  };
  try {
    assert.equal((await feed(["post", "--repo", "r", "--title", "T", "--thread", "T1"])).code, 0);
    assert.equal((await feed(["reply", "T1", "--kind", "blocked", "--blocked-kind", "needs_input", "A or B?"])).code, 0);
    const { threads, events } = await loadFeed(feed);
    const [blocked] = pendingOf(threads);
    assert.deepEqual([blocked.thread, blocked.blocked_reason], ["T1", "A or B?"]);
    assert.equal(events.get("T1").events.length, 2);
    assert.deepEqual(await deliverReply(feed, blocked, "B"), { ok: true, target: "T1" });
    const after = await loadFeed(feed);
    assert.deepEqual(pendingOf(after.threads), []);
    assert.deepEqual(after.events.get("T1").events.map((e) => [e.role, e.kind, e.body]).at(-1), ["human", "reply", "B"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("project scope maps the active space to its repo: name, folder basename, or the only <space>-… repo", () => {
  const repos = ["nawaban", "nawaban-rex", "roubao", "herdr-spec01"];
  assert.equal(scopeRepo({ name: "roubao", folder: "/x/y" }, repos), "roubao");
  assert.equal(scopeRepo({ name: "~", folder: "/Users/victor/herdr-spec01" }, repos), "herdr-spec01");
  assert.equal(scopeRepo({ name: "Nawaban", folder: "" }, repos), "nawaban");
  assert.equal(scopeRepo({ name: "nawaban", folder: "" }, ["nawaban-rex"]), "nawaban-rex");
  assert.equal(scopeRepo({ name: "nawaban", folder: "" }, ["nawaban-rex", "nawaban-api"]), null);
  assert.equal(scopeRepo({ name: "~", folder: "/Users/victor" }, repos), null);
  assert.equal(scopeRepo({ name: "api", folder: "/a/api" }, repos), null);
  assert.equal(scopeRepo(undefined, repos), null);
  assert.equal(shownRepo("project", { name: "roubao", folder: "" }, repos), "roubao");
  assert.equal(shownRepo("project", { name: "~", folder: "" }, repos), null);
  assert.equal(shownRepo("all", { name: "roubao", folder: "" }, repos), null);
});

test("switching the active space re-scopes 待决 and 动态; 全部 shows every repo and counts blocked threads elsewhere", () => {
  const threads = [
    snap("n1", "BLOCKED:needs_input", { repo: "nawaban" }),
    snap("r1", "BLOCKED:awaiting_approval", { repo: "roubao" }),
    snap("r2", "LIVE:t5", { repo: "roubao", updated: "2026-12-07T03:00:00Z" }),
  ];
  const repos = [...new Set(threads.map((t) => t.repo))];
  const nawaban = shownRepo("project", { name: "nawaban", folder: "" }, repos);
  const roubao = shownRepo("project", { name: "roubao", folder: "" }, repos);
  assert.deepEqual(pendingOf(inScope(threads, nawaban)).map((t) => t.thread), ["n1"]);
  assert.deepEqual(pendingOf(inScope(threads, roubao)).map((t) => t.thread), ["r1"]);
  assert.deepEqual(streamOf(inScope(threads, roubao)).map((t) => t.thread), ["r2", "r1"]);
  assert.equal(offScopeBlocked(threads, roubao), 1);
  assert.equal(offScopeBlocked(threads, nawaban), 1);
  assert.equal(offScopeBlocked(threads, null), 0);
  assert.deepEqual(pendingOf(inScope(threads, null)).map((t) => t.thread), ["n1", "r1"]);
  assert.equal(inScope(threads, null).length, 3);
});

test("a blocked card's options are its answers, the recommended one marked; a click delivers the label like a typed reply", async () => {
  const options = [{ label: "A", recommended: false }, { label: "B", recommended: true }];
  const card = snap("b", "BLOCKED:needs_input", { terminal: "t9", blocked_options: options });
  assert.deepEqual(choicesOf(card), options);
  assert.deepEqual(choicesOf(snap("l", "BLOCKED:needs_input")), []);
  assert.deepEqual(choicesOf({ ...card, blocked_options: null }), []);
  const calls = [];
  const feed = async (args) => { calls.push(args); return { code: 0, stdout: "", stderr: "" }; };
  const recommended = choicesOf(card).find((c) => c.recommended);
  assert.deepEqual(await deliverReply(feed, card, recommended.label), { ok: true, target: "t9" });
  assert.deepEqual(calls, [["send", "--raw", "t9", "B"], ["reply", "b", "--kind", "reply", "--role", "human", "B"]]);
});

test("against the real feed CLI, a recommended option answers a blocked thread and clears it from 待决", { skip: process.platform === "win32" && "real feed CLI is POSIX-only in this branch" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-opt-"));
  const env = { ...process.env, FEED_FILE: join(dir, "feed.jsonl"), FEED_LIVE: "", FEED_AUTHOR: "test" };
  const cli = fileURLToPath(new URL("../cli/feed.js", import.meta.url));
  const feed = async (args) => {
    const proc = Bun.spawn([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  };
  try {
    assert.equal((await feed(["post", "--repo", "r", "--title", "Pick", "--thread", "P1"])).code, 0);
    const asked = await feed(["reply", "P1", "--kind", "blocked", "--blocked-kind", "needs_input", "--option", "方案甲", "--option", "方案乙", "--recommend", "方案乙", "选哪个？"]);
    assert.equal(asked.code, 0, asked.stderr);
    const { threads } = await loadFeed(feed);
    const [card] = pendingOf(threads);
    assert.deepEqual(choicesOf(card), [{ label: "方案甲", recommended: false }, { label: "方案乙", recommended: true }]);
    assert.deepEqual(await deliverReply(feed, card, choicesOf(card).find((c) => c.recommended).label), { ok: true, target: card.thread });
    assert.deepEqual(pendingOf((await loadFeed(feed)).threads), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Two Os in one repo plus a loose thread: O1 has a blocked grandchild, O2 is stalled, O3 is active, O4 is done.
const forest = () => {
  const at = (h) => `2026-12-07T0${h}:00:00Z`;
  const o = (id, children, extra = {}) => snap(id, "OPEN", { goal: true, parent_thread: null, children, verified: false, retired: null, ...extra });
  const k = (id, parent, status, extra = {}) => snap(id, status, { goal: false, parent_thread: parent, children: [], verified: status.startsWith("VERIFIED"), retired: null, ...extra });
  return [
    o("O1", ["a", "b"], { title: "官网上线（含年龄确认）", updated: at(1) }),
    k("a", "O1", "LIVE:t1", { children: ["a1"], terminal: "t1" }),
    k("a1", "a", "BLOCKED:needs_input"),
    k("b", "O1", "VERIFIED:abc"),
    o("O2", ["c", "x"], { title: "播放细节全面优化", updated: at(2) }),
    k("c", "O2", "OPEN", { updated: at(2) }),
    k("x", "O2", "WITHDRAWN", { retired: { event: "e", ts: at(2), successor: null } }),
    o("O3", ["d"], { title: "邀请分享与红包裂变上线", updated: at(3) }),
    k("d", "O3", "LIVE:t2", { updated: at(3) }),
    o("O4", ["e"], { title: "done", updated: at(4) }),
    k("e", "O4", "VERIFIED:def", { updated: at(4) }),
    o("O5", [], { title: "stale older", updated: at(0) }),
    o("OR", [], { title: "retired O", status: "WITHDRAWN", retired: { event: "r", ts: at(1), successor: null } }),
    snap("loose", "LIVE:t3", { children: [], parent_thread: null }),
  ];
};

test("OKR tab: each active O's KR progress, LIVE and BLOCKED subtree, ordered blocked > stalled (oldest first) > active > done", () => {
  const view = okrTab(forest());
  assert.deepEqual(view.okrs.map((o) => o.thread), ["O1", "O5", "O2", "O3", "O4"]);
  const by = Object.fromEntries(view.okrs.map((o) => [o.thread, [o.verified, o.total, o.live, o.blocked, o.stalled, o.done, okrState(o)]]));
  assert.deepEqual(by, {
    O1: [1, 2, 1, 1, false, false, "Active"],
    O5: [0, 0, 0, 0, true, false, "Stalled"],
    O2: [0, 1, 0, 0, true, false, "Stalled"],
    O3: [0, 1, 1, 0, false, false, "Active"],
    O4: [1, 1, 0, 0, false, true, "All KRs ✓ · wrap up"],
  });
  assert.equal(view.okrs[1].last, "2026-12-07T00:00:00Z");
  assert.equal(view.okrs[2].last, "2026-12-07T02:00:00Z");
});

test("OKR tab: each O card lists its non-retired subtree depth-first with status mark, title and terminal", () => {
  const view = okrTab(forest());
  const rows = (id) => view.okrs.find((o) => o.thread === id).children.map((c) => [c.thread, c.mark, c.depth, c.terminal]);
  assert.deepEqual(rows("O1"), [["a", "●", 1, "t1"], ["a1", "⟂", 2, null], ["b", "✓", 1, null]]);
  assert.deepEqual(rows("O2"), [["c", "○", 1, null]]);
  assert.deepEqual(rows("O5"), []);
  assert.equal(view.okrs[0].children[0].title, "a title");
  assert.deepEqual(["VERIFIED:x", "LIVE:t", "BLOCKED:needs_input", "OPEN", "STALE"].map(markOf), ["✓", "●", "⟂", "○", "○"]);
  assert.deepEqual(descendantsOf([snap("p", "OPEN", { children: ["q"] }), snap("q", "OPEN", { children: ["p", "gone"] })], "p").map((s) => [s.t.thread, s.depth]), [["q", 1]]);
});

test("OKR tab: 主力算力 counts LIVE on any O's subtree, 散票 counts LIVE / ready / stale outside every active O", () => {
  const threads = [...forest(),
    snap("r1", "OPEN", { children: [], parent_thread: null }),
    snap("r2", "OPEN", { children: [], parent_thread: null, needs_open: ["x"] }),
    snap("s1", "STALE", { children: [], parent_thread: null }),
    snap("w", "WITHDRAWN", { children: [], parent_thread: null, retired: { event: "w", ts: "t", successor: null } })];
  const view = okrTab(threads);
  assert.deepEqual([view.liveOnO, view.liveTotal, view.loose], [2, 3, { live: 1, ready: 1, stale: 1 }]);
  assert.equal(okrSummary(view), "On O 2/3 live · Loose 1 live / 1 ready");
  assert.equal(looseLine(view), "Loose: 1 live · 1 ready · 1 stale");
});

test("OKR tab: no active O in scope leaves an empty state that points at All and post --okr, never a missing tab", () => {
  const view = okrTab(inScope(forest().map((t) => ({ ...t, repo: t.thread === "loose" ? "solo" : "r" })), "solo"));
  assert.deepEqual(view, { okrs: [], liveOnO: 0, liveTotal: 1, loose: { live: 1, ready: 0, stale: 0 } });
  assert.deepEqual(okrTab([]), { okrs: [], liveOnO: 0, liveTotal: 0, loose: { live: 0, ready: 0, stale: 0 } });
  assert.match(okrEmpty("project"), /No active O in this project.*switch to All.*loomr post --okr/);
  assert.match(okrEmpty("all"), /^No active O · .*loomr post --okr/);
  assert.equal(okrTab(forest().filter((t) => t.thread !== "OR")).okrs.length, 5);
});

test("pins: explicit beats inferred, newest first, one per url, at most 2; okrTab skips retired threads' pins", () => {
  const pin = (url, ts, explicit, thread = "k") => ({ url, label: url + " label", thread, ts, explicit });
  const list = [pin("http://a", "2026-12-07T03:00:00Z", false), pin("http://b", "2026-12-07T01:00:00Z", true), pin("http://c", "2026-12-07T02:00:00Z", true), pin("http://c", "2026-12-07T00:00:00Z", true, "old")];
  assert.deepEqual(pinArtifacts(list).map((a) => a.url), ["http://c", "http://b"]);
  assert.equal(pinArtifacts(list)[0].thread, "k");
  assert.deepEqual(pinArtifacts(list, 5).map((a) => a.url), ["http://c", "http://b", "http://a"]);
  assert.deepEqual(pinArtifacts([]), []);
  const threads = [
    snap("O", "OPEN", { goal: true, parent_thread: null, children: ["K", "R"], artifacts: [] }),
    snap("K", "OPEN", { parent_thread: "O", children: [], artifacts: [pin("~/x.html", "2026-12-07T01:00:00Z", true, "K")] }),
    snap("R", "WITHDRAWN", { parent_thread: "O", children: [], retired: { event: "e", ts: "x", successor: null }, artifacts: [pin("http://gone", "2026-12-07T09:00:00Z", true, "R")] }),
    snap("P", "OPEN", { goal: true, parent_thread: null, children: [] }),
  ];
  assert.deepEqual(pinsOf(threads).map((a) => a.url), ["~/x.html"]);
  const view = okrTab(threads);
  assert.deepEqual(Object.fromEntries(view.okrs.map((o) => [o.thread, o.artifacts.map((a) => a.url)])), { O: ["~/x.html"], P: [] });
  assert.equal(pinText({ url: "http://x", label: "官网 B 版首页原型" }), "官网 B 版首页原型 · http://x");
  assert.equal(pinText({ url: "http://x", label: "" }), "http://x");
});

test("hrefOf lets only http(s) through; openTarget opens http(s), absolute and ~/ paths and nothing else", () => {
  for (const ok of ["http://100.110.54.23:8765/", "HTTPS://example.com/a?b=1#c"]) assert.equal(hrefOf(ok), ok);
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<script>", "vbscript:x", "//evil.example", "~/a.html", "/tmp/a.html", "http://a b", "", null, undefined]) assert.equal(hrefOf(bad), null, String(bad));
  assert.equal(openTarget("https://x.example/", "/Users/v"), "https://x.example/");
  assert.equal(openTarget("~/商务中心/play-ui/index.html", "/Users/v"), "/Users/v/商务中心/play-ui/index.html");
  assert.equal(openTarget("/tmp/a.html", "/Users/v"), "/tmp/a.html");
  for (const bad of ["javascript:alert(1)", "relative/a.html", "-a", "~user/x", ""]) assert.equal(openTarget(bad, "/Users/v"), null, bad);
});

test("smart scope: a space opens on its project whatever state its threads are in, else All (null)", () => {
  const threads = [
    snap("R1", "LIVE:t1", { repo: "roubao" }), snap("R2", "BLOCKED:needs_input", { repo: "roubao" }),
    snap("L1", "OPEN", { repo: "loomr" }), snap("L2", "BLOCKED:awaiting_approval", { repo: "loomr" }),
    snap("N1", "VERIFIED:abc", { repo: "nawaban" }), snap("N2", "OPEN", { repo: "nawaban", retired: { event: "e", ts: "t", successor: null } }),
  ];
  assert.deepEqual(threadRepos(threads), ["loomr", "nawaban", "roubao"]);
  assert.equal(defaultScope({ name: "roubao", folder: "/x/roubao" }, threads), "roubao");
  assert.equal(defaultScope({ name: "nawaban", folder: "/Users/v/nawaban" }, threads), "nawaban", "only verified and retired threads: still its own project");
  assert.equal(defaultScope({ name: "~", folder: "/Users/v" }, threads), null);
  assert.equal(defaultScope(undefined, threads), null);
  assert.equal(defaultScope({ name: "roubao" }, []), null, "nothing loaded → 全部");
  assert.equal(defaultScope({ name: "nawaban" }, [snap("X", "OPEN", { repo: "nawaban-rex" })]), "nawaban-rex");
  // The chip row: All with every blocked thread, then each project by name with its own; a picked one that left the feed stays listed.
  assert.deepEqual(scopeChips(threads), [
    { repo: null, label: "All", blocked: 2 }, { repo: "loomr", label: "loomr", blocked: 1 }, { repo: "nawaban", label: "nawaban", blocked: 0 }, { repo: "roubao", label: "roubao", blocked: 1 }]);
  assert.deepEqual(scopeChips(threads, "nawaban").map((c) => c.label), ["All", "loomr", "nawaban", "roubao"], "listed once, in its place");
  assert.deepEqual(scopeChips(threads, "gone").map((c) => c.label), ["All", "gone", "loomr", "nawaban", "roubao"]);
  assert.deepEqual(scopeChips([]), [{ repo: null, label: "All", blocked: 0 }]);
});

test("a status line is a 3 s toast: shown before it expires, gone after, never stuck", () => {
  assert.equal(RECEIPT_MS, 3000);
  const r = receiptOf(true, "Sent → ROUBAO-EMBED-GPU", 1000);
  assert.deepEqual(r, { ok: true, text: "Sent → ROUBAO-EMBED-GPU", until: 4000 });
  assert.equal(liveReceipt(r, 1000), r);
  assert.equal(liveReceipt(r, 3999), r);
  assert.equal(liveReceipt(r, 4000), null);
  assert.equal(liveReceipt(r, 60_000), null);
  assert.equal(liveReceipt(null, 0), null);
  assert.ok(receiptOf(false, "x").until - Date.now() <= RECEIPT_MS);
});

test("panel copy is plain English: sentence case, no shouting tags, no Chinese UI strings left", () => {
  assert.deepEqual([blockedTag("awaiting_approval"), blockedTag("needs_input"), blockedTag(null)], ["Approval", "Needs input", "Needs input"]);
  const main = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const pure = readFileSync(new URL("../mods/spec01-panel/panel.js", import.meta.url), "utf8");
  for (const s of ["NO POSTS MATCH", "NO PENDING DECISIONS", "THR ·", "SENT →", "LOADING FEED", "toUpperCase"]) assert.ok(!main.includes(s), s);
  for (const [f, src] of [["main.js", main], ["panel.js", pure]]) assert.doesNotMatch(src, /[\u4e00-\u9fff]/, f + " has no Chinese copy");
});

test("on Flockbook's themes the clean skin takes the theme's own colors; our own layouts keep their fixed skins", () => {
  const flock = { theme: { light: "flockbook-light", dark: "flockbook" } };
  const light = { background: "#ffffff", canvas: "#fafafa", chrome: "#ffffff", raised: "#f4f4f4", hover: "#efefef", selected: "#e9e9e9",
    border: "#d6d6d6", foreground: "#111111", muted: "#6b6b6b", dim: "#a3a3a3", accent: "#111111", working: "#6b6b6b", done: "#111111", blocked: "#111111" };
  const dark = { ...light, background: "#202020", chrome: "#1c1c1c", foreground: "#ededed", accent: "#ededed", border: "#363636" };
  assert.equal(nativeTheme(flock), true);
  for (const tree of [{ theme: "spec01" }, { theme: "glass" }, { theme: { light: "linear-light", dark: "linear-dark" } }, null, {}]) assert.equal(nativeTheme(tree), false);
  const L = inkOf(flock, "linear-light", light);
  assert.deepEqual(Object.keys(L).sort(), Object.keys(SKINS.spec01).sort(), "same token names as every skin");
  assert.deepEqual([L.surface, L.chrome, L.hair, L.hover, L.well, L.foreground, L.muted, L.accent, L.blocked, L.clean],
    ["#ffffff", "#ffffff", "#d6d6d6", "#efefef", "#e9e9e9", "#111111", "#6b6b6b", "#111111", "#111111", true]);
  assert.equal(L.accentForeground, "#ffffff", "no accent_foreground → paper on ink");
  const D = inkOf(flock, "linear-light", dark);
  assert.deepEqual([D.surface, D.foreground, D.hair, D.accentForeground, D.radius], ["#202020", "#ededed", "#363636", "#202020", 6]);
  // Our layouts: exactly the fixed skins, whatever theme() says.
  assert.equal(inkOf({ theme: { light: "linear-light", dark: "linear-dark" } }, "linear-light", light), SKINS["linear-light"]);
  assert.equal(inkOf({ theme: "spec01" }, "spec01", dark), SKINS.spec01);
  assert.equal(inkOf({ theme: "glass" }, undefined, light), SKINS.glass);
  assert.equal(inkOf(flock, "linear-light", null), SKINS["linear-light"]);
});

test("Spec01Panel: fields assigned on this never shadow a class method (this.tab vs tab() regression)", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const methods = new Set([...src.matchAll(/^  (?:async |static )?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)].map((m) => m[1]));
  const init = src.match(/^  init\s*\([^)]*\)\s*\{([\s\S]*?)^  \}/m)?.[1] ?? "";
  const fields = [...init.matchAll(/this\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map((m) => m[1]);
  assert.ok(fields.length > 0 && methods.has("init"), "parser found init fields and methods");
  assert.deepEqual(fields.filter((x) => methods.has(x)), []);
});

test("the scope button is a menu button: every click opens or closes the drawer, and only a chip changes the scope", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const toggle = new Function("cx", /^  toggleScope\(cx\) \{(.*)\}$/m.exec(src)[1]);
  for (const repo of [null, "roubao"]) {
    const view = { repo, scopeOpen: false }; let drawn = 0;
    const cx = { notify() { drawn++; } };
    toggle.call(view, cx); assert.deepEqual([view.repo, view.scopeOpen, drawn], [repo, true, 1]);
    toggle.call(view, cx); assert.deepEqual([view.repo, view.scopeOpen, drawn], [repo, false, 2]);
  }
  const control = src.match(/^  scopeControl\(\) \{([\s\S]*?)^  \}/m)[1];
  assert.equal(control.match(/on_click/g).length, 1, "one button, arrow included");
  assert.match(control, /id\("scope-toggle"\).*[\s\S]*on_click\(\(_e, cx\) => this\.toggleScope\(cx\)\)/);
  assert.doesNotMatch(src, /nextScope|lastRepo|switchScope/);
});

test("the Lead is called Lead: bylines, names and tags, with no ORCH left in either panel MOD", () => {
  assert.equal(postByline(ev("1", "worker", "progress", { terminal: "t2ky" })), "t2ky");
  assert.equal(postByline(ev("2", "orchestrator", "reply", { terminal: "t1fh" })), "Lead t1fh");
  assert.equal(postByline(ev("3", "orchestrator", "intent")), "Lead");
  assert.equal(postByline(ev("4", "human", "reply", { author: "local:user:victor" })), "You");
  assert.equal(postByline(ev("5", "system", "progress")), "System");
  assert.deepEqual([ROLE_NAME.orchestrator, ROLE_TAG.orchestrator], ["Lead", "LEAD"]);
  for (const dir of ["spec01-panel", "loomr-flockbook"]) for (const f of readdirSync(new URL(`../mods/${dir}/`, import.meta.url)).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(new URL(`../mods/${dir}/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /["'`> ]ORCH\b|["'`]Orch\b|\bOrch mode\b/, `${dir}/${f}`);
  }
});

test("minimal clean panel regressions: no half-line body clip, no avatar/quote box, self-sizing choices, open+copy artifacts", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const block = (name) => src.match(new RegExp(`^  ${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)^  \\}`, "m"))?.[1] ?? "";
  // Stream body never clips mid-line with max_h + overflow_hidden.
  assert.doesNotMatch(src, /\.max_h\([^)]*\)\.overflow_hidden\(\)/);
  // Clean stream removes avatar circles and nested quote cards, renders one card per task.
  const cleanTaskCard = block("cleanTaskCard");
  assert.ok(cleanTaskCard.length > 0, "cleanTaskCard method exists");
  assert.ok(!cleanTaskCard.includes("this.avatar("), "cleanTaskCard has no avatar");
  assert.ok(!cleanTaskCard.includes("this.quote("), "cleanTaskCard has no nested quote box");
  // Clean tabs have no parentheses or heavy dot indicators.
  const cleanTab = block("cleanTab");
  assert.ok(cleanTab.length > 0, "cleanTab method exists");
  assert.ok(!cleanTab.includes("rounded_full()"), "cleanTab has no alert dot");
  assert.doesNotMatch(src, /cleanTab\("pending",\s*`待决 \(/);
  // Blocked choices are self-sizing (no fixed h(30) + truncate).
  const choices = block("choices");
  assert.ok(choices.includes("min_h(") && choices.includes("whitespace_normal()"));
  assert.ok(!choices.includes(".h(clean ? 30") && !choices.includes(".truncate()"));
  // OKR pins support both open and clipboard copy.
  const okrCard = block("okrCard");
  assert.ok(okrCard.includes("this.openArtifact(") && okrCard.includes("this.copyArtifact("));
  assert.ok(src.includes("write_to_clipboard"));
});

test("Flockbook-native calmText, summaryOf and fullPostText: quiet summaries with zero path noise and clean boundaries", () => {
  assert.equal(SUMMARY_CHARS, 130);
  // Deep local paths collapse to basename; URLs, short 2-segment refs, ratios, dates and CJK slashes stay untouched.
  const sample = "设计稿 ?skin=plum：播放页二改（#2771 已合）、标签统一成一种小标签 kit.tag（16 处，#2778 合并中）、全 App 墨紫夜底 + 玫红 #ff3d8e 主色 + 错误色改 #FF7A45（对比度全过 4.5:1）。截图：/private/tmp/claude-501/s/040143925104/scratchpad/shots/{tags-combo,tag-pages,skin-6pages}.png。定了以后 apps/web 跟进，跟上后设计稿默认切新外观。";
  assert.ok(!calmText(sample).includes("/private/tmp/claude-501"));
  assert.ok(calmText(sample).includes("{tags-combo,tag-pages,skin-6pages}.png"));
  assert.ok(calmText(sample).includes("apps/web"));
  assert.equal(calmText("按 deploy/docs/official-site.md 发布到 https://roubao.ai/v2/preview/index.html，选 A/B/C，墨紫夜/玫红，2/3，10/12/2026，看 ~/商务中心/play-ui/v2/index.html。"),
    "按 official-site.md 发布到 https://roubao.ai/v2/preview/index.html，选 A/B/C，墨紫夜/玫红，2/3，10/12/2026，看 index.html。");
  assert.equal(calmText("见 /Users/victor/repo/mods/main.js."), "见 main.js.");
  assert.equal(calmText("目录 /Users/victor/repo/docs/"), "目录 docs/");
  assert.equal(calmText("file:///Users/victor/a/b/c.png"), "file:///Users/victor/a/b/c.png");
  assert.equal(calmText(null), "");

  // Long body breaks cleanly at sentence punctuation within budget without mid-word cut or dangling ellipsis after period.
  const sum = summaryOf(sample);
  assert.equal(sum.clipped, true);
  assert.ok([...sum.text].length <= SUMMARY_CHARS, `summary length ${[...sum.text].length}`);
  assert.ok(sum.text.endsWith("（对比度全过 4.5:1）。"), sum.text);
  assert.equal(sum.full, plain(sample));

  // Short clean text is not marked clipped (no unnecessary 展开 toggle).
  const short = summaryOf("请确认今天是否上线 roubao.ai 官网。");
  assert.deepEqual(short, { text: "请确认今天是否上线 roubao.ai 官网。", full: "请确认今天是否上线 roubao.ai 官网。", clipped: false });

  // Short text whose deep path was simplified marks clipped so the user can expand the original path on demand.
  const withPath = summaryOf("看 /private/tmp/claude-501/s/out/shot.png");
  assert.equal(withPath.text, "看 shot.png");
  assert.equal(withPath.full, "看 /private/tmp/claude-501/s/out/shot.png");
  assert.equal(withPath.clipped, true);

  // Full post text preserves content beyond POST_CHARS (240) when expanded.
  const longBody = "这是一段很长的进展说明。".repeat(30);
  const full = fullPostText(ev("e", "worker", "progress", { body: longBody }));
  assert.equal(full.length, longBody.length);
  assert.ok(summaryOf(full).clipped && [...summaryOf(full).text].length <= SUMMARY_CHARS);
});

test("Flockbook-native geometry regressions: 56px borderless bar, capsule tabs, borderless rounded choices/inputs, INK.chrome symmetry", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const block = (name) => src.match(new RegExp(`^  ${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)^  \\}`, "m"))?.[1] ?? "";
  // 1. 56px top bar aligned with side.js, zero bottom hairline on clean head, capsule tabs without 2px underline.
  assert.match(src, /const BAR_H = 56;/);
  const render = block("render");
  const cleanHead = render.match(/const head = clean\s*\?([\s\S]*?):\s*h_flex/)?.[1] ?? "";
  assert.ok(cleanHead.includes(".h(BAR_H)") && cleanHead.includes(".bg(INK.chrome)"), "clean head uses 56px + INK.chrome");
  assert.ok(!cleanHead.includes(".border_b("), "clean head has no bottom border");
  const cleanTab = block("cleanTab");
  assert.ok(cleanTab.includes(".rounded(14)") && cleanTab.includes(".bg(INK.well)") && cleanTab.includes(".bg(INK.hover)"));
  assert.ok(!cleanTab.includes(".border_b("), "cleanTab has no 2px bottom underline");
  // 2. Warm Flockbook geometry: rounded(12) borderless choices, rounded(14) reply box; the one-line search box is a full pill.
  const choices = block("choices");
  const cleanChoices = choices.slice(choices.indexOf("const fill = softFill()"));
  assert.ok(cleanChoices.includes(".rounded(12)") && cleanChoices.includes("INK.well") && cleanChoices.includes("INK.hover"));
  assert.ok(!cleanChoices.includes("border_color(rec ?"), "clean choices drop solid dark borders");
  const replyBox = block("cleanReplyBox");
  assert.ok(replyBox.includes(".rounded(14)") && replyBox.includes(".bg(softFill())"));
  const body = block("body");
  assert.ok(body.includes(".h(34).pl(14).pr(7).gap(8).items_center().rounded(17).bg(softFill())"), "clean search box is a 34px pill on softFill");
  assert.ok(body.includes('.id("search-clear").size(20).rounded(10)'), "its round × keeps 7px to the cap on every side");
  // 3. Calm summary + in-place expand/collapse on pending & stream.
  const bodyText = block("cleanBodyText");
  assert.ok(bodyText.includes("summaryOf(") && bodyText.includes('"Show more"') && bodyText.includes('"Show less"'));
  assert.ok(block("pendingCard").includes("this.cleanBodyText("));
  assert.ok(block("cleanTaskCard").includes("this.cleanBodyText("));
  // 4. Right panel background uses INK.chrome for left-right symmetry in light (#ffffff) and dark (#1c1c1c).
  assert.ok(render.includes(".bg(INK.chrome)"), "root uses INK.chrome");
  assert.ok(block("okrBody").includes(".bg(INK.chrome)"), "okrBody uses INK.chrome");
  assert.ok(body.includes(".bg(INK.chrome)"), "pending/stream body uses INK.chrome");
  assert.ok(block("scopeDrawer").includes(".bg(INK.chrome)"), "scopeDrawer uses INK.chrome");
});

test("a decision is two steps on every skin: nothing picked at first, a pick sends nothing, Confirm sends the last pick", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-pick-"));
  try {
    const root = fileURLToPath(new URL("../", import.meta.url));
    cpSync(join(root, "mods/spec01-panel"), dir, { recursive: true, filter: (p) => !p.includes("/kit") });
    cpSync(join(root, "mods/spec01-kit"), join(dir, "kit"), { recursive: true });
    const { default: Panel } = await import(join(dir, "main.js"));
    const { INK } = await import(join(dir, "kit/tokens.js"));
    for (const name of Object.keys(SKINS)) {
      reset();
      const sent = [];
      fake.exec = (_c, args) => { if (args[0] === "reply") sent.push(args.at(-1)); return { code: 0, stdout: args[0] === "ls" ? "[]" : "", stderr: "" }; };
      Object.assign(INK, SKINS[name]);
      const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Panel();
      panel.init({}, cx);
      await cx.settle();
      const t = snap("T", "BLOCKED:awaiting_approval", { blocked_kind: "awaiting_approval", blocked_at: "1", blocked_options: [{ label: "A", recommended: false }, { label: "B", recommended: true }] });
      panel.threads = [t]; panel.syncInputs();
      const at = (id) => byId(panel.pendingCard(t, Date.now()), id), click = (id) => at(id)._h.on_click({}, cx);
      const state = () => [at("opt-T-0")._a.aria_selected, at("opt-T-1")._a.aria_selected, Boolean(at("confirm-T")._h.on_click)];
      assert.equal(at("choices-T")._a.role, "radio_group");
      assert.equal(at("opt-T-1")._a.role, "radio_button");
      assert.match(textOf(at("opt-T-1")), /B.*Recommended/);
      assert.equal(textOf(at("confirm-T")), "Confirm");
      assert.deepEqual(state(), [false, false, false], name + ": the recommended option is not picked for the reader");
      const muted = at("confirm-T")._a.bg;
      click("opt-T-1");
      assert.deepEqual(state(), [false, true, true]);
      assert.notEqual(at("confirm-T")._a.bg, muted, name + ": Confirm looks different once it is open");
      assert.notEqual(at("confirm-T")._a.bg, at("confirm-T")._a.text_color);
      click("opt-T-1");
      assert.deepEqual(state(), [false, true, true], "a second click keeps the pick");
      click("opt-T-0");
      assert.deepEqual(state(), [true, false, true], "another option takes the pick");
      await cx.settle();
      assert.deepEqual(sent, [], name + ": a pick alone sends nothing");
      click("confirm-T");
      assert.deepEqual(state(), [false, false, false], "Confirm clears the pick");
      await cx.settle();
      assert.deepEqual(sent, ["A"]);
      // The same labels asked again are another question; a thread that left the Inbox keeps no pick.
      panel.threads = [t];
      click("opt-T-1");
      t.blocked_at = "2";
      assert.deepEqual(state(), [false, false, false], "a new question starts unpicked");
      click("opt-T-1");
      panel.threads = []; panel.syncInputs();
      assert.equal(panel.picks.size, 0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const herdrApp = Bun.which("herdr-app");
test("herdr-app check materializes spec01-panel across clean/dark/light/spec01 skins and pending, okr, stream tabs", { skip: !herdrApp && "no herdr-app", timeout: 60_000 }, async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-check-"));
  try {
    const panelDir = join(dir, "spec01-panel");
    cpSync(join(root, "mods/spec01-panel"), panelDir, { recursive: true, filter: (p) => !p.includes("/kit") });
    mkdirSync(join(panelDir, "kit"), { recursive: true });
    cpSync(join(root, "mods/spec01-kit"), join(panelDir, "kit"), { recursive: true });
    const direct = Bun.spawnSync([herdrApp, "check", panelDir], { stdout: "pipe", stderr: "pipe" });
    assert.equal(direct.exitCode, 0, direct.stdout.toString() + direct.stderr.toString());

    const harnessDir = join(dir, "harness");
    cpSync(panelDir, join(harnessDir, "panel"), { recursive: true });
    writeFileSync(join(harnessDir, "main.js"), `
import { View } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import Spec01Panel from "./panel/main.js";
import { INK } from "./panel/kit/tokens.js";
import { SKINS, inkOf } from "./panel/kit/skins.js";
const flock = { theme: { light: "flockbook-light", dark: "flockbook" } };
const fbLight = { background: "#ffffff", canvas: "#fafafa", chrome: "#ffffff", raised: "#f4f4f4", hover: "#efefef", selected: "#e9e9e9", border: "#d6d6d6", foreground: "#111111", muted: "#6b6b6b", dim: "#a3a3a3", accent: "#111111", working: "#6b6b6b", done: "#111111", blocked: "#111111" };
const fbDark = { background: "#202020", canvas: "#202020", chrome: "#1c1c1c", raised: "#262626", hover: "#2e2e2e", selected: "#383838", border: "#363636", foreground: "#ededed", muted: "#9a9a9a", dim: "#707070", accent: "#ededed", working: "#9a9a9a", done: "#ededed", blocked: "#ededed" };
const nowMs = Date.now(), now = new Date(nowMs).toISOString();
const ago = (h) => new Date(nowMs - h * 3600e3).toISOString();
const longReason = "设计稿 ?skin=plum：播放页二改（#2771 已合）、标签统一成一种小标签 kit.tag（16 处，#2778 合并中）、全 App 墨紫夜底 + 玫红 #ff3d8e 主色 + 错误色改 #FF7A45（对比度全过 4.5:1）。截图：/private/tmp/claude-501/s/040143925104/scratchpad/shots/{tags-combo,tag-pages,skin-6pages}.png。定了以后 apps/web 跟进，跟上后设计稿默认切新外观。";
const threads = [
  { thread: "P1", status: "BLOCKED:awaiting_approval", repo: "roubao", title: "待决长标题测试", updated: now, events: 2, terminal: "t2j7", worker: "w", blocked_kind: "awaiting_approval", blocked_reason: longReason, blocked_options: [{ label: "选项一长文案自动换行验证", recommended: true }, { label: "选项二", recommended: false }], needs: [], needs_open: [], children: [], goal: false, parent_thread: "O1", verified: false, retired: null, artifacts: [] },
  { thread: "P2", status: "BLOCKED:needs_input", repo: "roubao", title: "第二张待决卡验证分隔线与展开态", updated: now, events: 2, terminal: "t2jq", worker: "w2", blocked_kind: "needs_input", blocked_reason: longReason, blocked_options: [{ label: "确认", recommended: true }], needs: [], needs_open: [], children: [], goal: false, parent_thread: "O1", verified: false, retired: null, artifacts: [] },
  { thread: "P3", status: "BLOCKED:needs_input", repo: "roubao", title: "已延后项验证", updated: now, events: 1, terminal: "t2jz", worker: "w3", blocked_kind: "needs_input", blocked_reason: "明天再看", blocked_options: [], needs: [], needs_open: [], children: [], goal: false, parent_thread: null, verified: false, retired: null, artifacts: [] },
  { thread: "O1", status: "OPEN", repo: "roubao", title: "官网上线", updated: now, events: 2, terminal: null, needs: [], needs_open: [], children: ["K2"], goal: true, parent_thread: null, verified: false, retired: null, artifacts: [{ url: "https://roubao.ai/preview", label: "原型", thread: "O1", ts: now, explicit: true }] },
  { thread: "O2", status: "OPEN", repo: "roubao", title: "播放页优化", updated: ago(36), events: 2, terminal: null, needs: [], needs_open: [], children: [], goal: true, parent_thread: null, verified: false, retired: null, artifacts: [] },
  { thread: "K2", status: "LIVE:t2ky", repo: "roubao", title: "向量优化", updated: now, events: 3, terminal: "t2ky", needs: [], needs_open: [], children: [], goal: false, parent_thread: "O1", verified: false, retired: null, artifacts: [] },
  { thread: "K3", status: "LIVE:t2kz", repo: "roubao", title: "卡在终端权限确认框的 worker", updated: now, events: 1, terminal: "t2kz", terminal_status: "blocked", needs: [], needs_open: [], children: [], goal: false, parent_thread: "O1", verified: false, retired: null, artifacts: [] },
  { thread: "LONG", status: "VERIFIED:abcdef1", repo: "roubao", title: "130 条历史分批展开验证", updated: now, events: 130, terminal: "t21y", needs: [], needs_open: [], children: [], goal: false, parent_thread: null, verified: true, retired: null, artifacts: [] },
  { thread: "OLDV", status: "VERIFIED:1122334", repo: "roubao", title: "三天前更早成果验证", updated: ago(72), events: 1, terminal: null, needs: [], needs_open: [], children: [], goal: false, parent_thread: null, verified: true, retired: null, artifacts: [] },
];
const longEvents = Array.from({ length: 130 }, (_, i) => ({
  id: "le" + i, ts: now, role: i === 0 ? "orchestrator" : "worker", kind: i === 0 ? "intent" : i === 129 ? "evidence" : "progress", terminal: "t21y",
  body: i === 2 ? "历史关键词 Safari 黑屏修复" : "阶段进展 " + i,
  evidence: i === 129 ? { cmd: "bun test", exit: 0, head: "abcdef12", summary: "188 pass", url: "https://roubao.ai/preview/star" } : null,
}));
const events = new Map([
  ["K2", { stamp: "s", events: [
    { id: "e1", ts: now, role: "worker", kind: "progress", terminal: "t2ky", body: longReason },
    { id: "e2", ts: now, role: "worker", kind: "evidence", terminal: "t2ky", body: "证据", evidence: { cmd: "bun test", exit: 0, head: "abcdef12", summary: "183 pass", url: "https://roubao.ai/check" } },
    { id: "e3", ts: now, role: "orchestrator", kind: "reply", terminal: "t1fh", body: "继续" },
  ] }],
  ["O2", { stamp: "o2", events: [
    { id: "o2a", ts: ago(40), role: "orchestrator", kind: "intent", title: "播放页优化", body: "优化首屏播放体验" },
    { id: "o2b", ts: ago(36), role: "worker", kind: "progress", terminal: "t9", body: "等设计稿终版" },
  ] }],
  ["LONG", { stamp: "l", events: longEvents }],
]);
export default class Harness extends View {
  init(props, cx) {
    this.panel = new Spec01Panel();
    this.panel.init(props, cx);
    this.panel.loaded = true;
    this.panel.threads = threads;
    this.panel.events = events;
    this.panel.repo = "roubao";
    this.panel.snoozed = { P3: nowMs + 86400e3 };
    this.panel.openSections.add("stalled");
    this.panel.openSections.add("snoozed");
    this.panel.openSections.add("archived");
    this.panel.confirmWithdraw = "O2";
    this.panel.expanded.add("K2");
    this.panel.expanded.add("LONG");
    this.panel.unfolded.add("LONG");
    this.panel.unfolded.add("O2");
    this.panel.fullBodies.add("p:P2");
    this.panel.fullBodies.add("s:K2:e3");
    this.panel.reply = "K2";
    this.panel.syncInputs();
    this.panel.picks.set("P1", { at: undefined, label: threads[0].blocked_options[0].label });
  }
  render() {
    const out = v_flex();
    const chips = [{ repo: null, label: "All", blocked: 2 }, { repo: "roubao", label: "roubao", blocked: 2 }, { repo: "loomr", label: "loomr", blocked: 0 }];
    const view = {
      okrs: [
        { thread: "O1", title: "官网上线", verified: 0, total: 1, live: 1, blocked: 0, stalled: false, done: false, last: now, artifacts: threads[3].artifacts, children: [{ thread: "K2", title: "向量优化", status: "LIVE:t2ky", mark: "●", terminal: "t2ky", depth: 1 }] },
        { thread: "O2", title: "播放页优化", verified: 0, total: 0, live: 0, blocked: 0, stalled: true, done: false, last: now, artifacts: [], children: [] },
      ],
      liveOnO: 1, liveTotal: 1, loose: { live: 0, ready: 0, stale: 0 },
    };
    for (const s of [inkOf(flock, "linear-light", fbLight), inkOf(flock, "linear-light", fbDark), SKINS["linear-light"], SKINS["linear-dark"], SKINS.spec01]) {
      Object.assign(INK, s);
      if (INK.clean) out.child(h_flex().h(56).bg(INK.chrome).child(this.panel.cleanTab("pending", "待决", 2, true)).child(this.panel.cleanTab("stream", "交付物")).child(this.panel.scopeControl("roubao", chips))).child(this.panel.scopeDrawer(chips));
      for (const tab of ["pending", "okr", "stream"]) { this.panel.tab = tab; out.child(this.panel.body(nowMs, threads, view)); }
      this.panel.tab = "stream"; this.panel.search.set_value("Safari 黑屏"); out.child(this.panel.body(nowMs, threads, view)); this.panel.search.set_value("");
    }
    return out;
  }
}
`);
    const full = Bun.spawnSync([herdrApp, "check", harnessDir], { stdout: "pipe", stderr: "pipe" });
    assert.equal(full.exitCode, 0, full.stdout.toString() + full.stderr.toString());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("动态 perf: 1500 events cached + paged at 25; init() fields never shadow class methods", () => {
  const threads = Array.from({ length: 100 }, (_, i) => snap("t" + i, "OPEN", { events: 15 }));
  const events = new Map(threads.map((t) => [t.thread, { events: Array.from({ length: 15 }, (_, j) => ev(t.thread + "e" + j, "worker", "progress")) }]));
  const cards = streamCards(threads, events);
  assert.equal(cards.length, 100);
  assert.equal(cards.slice(0, 25).length, 25);
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const init = src.slice(src.indexOf("  init("), src.indexOf("\n  }\n", src.indexOf("  init(")));
  const fields = [...init.matchAll(/this\.(\w+) =/g)].map((m) => m[1]);
  const methods = [...src.matchAll(/^  (\w+)\(.*\) \{$/gm)].map((m) => m[1]);
  assert.deepEqual(fields.filter((x) => methods.includes(x)), []);
  assert.ok(fields.includes("dataRev") && fields.includes("streamCache") && fields.includes("streamLimit") && fields.includes("historyLimits"));
});

test("动态 one-task-one-card: active threads newest-first, no retired, latest non-noise event, works for Map and Object", () => {
  const at = (m) => `2026-12-07T00:${String(m).padStart(2, "0")}:00Z`;
  const noisy = snap("T-NOISY", "LIVE:t21y", { title: "前十明星候选页", updated: at(5), events: 126, terminal: "t21y" });
  const fresh = snap("T-FRESH", "BLOCKED:awaiting_approval", { title: "最新待决任务", updated: at(10), events: 2, terminal: "t22a", blocked_reason: "请拍板" });
  const done = snap("T-DONE", "VERIFIED:abc1234", { title: "已完成任务", updated: at(3), events: 1 });
  const retired = snap("T-GONE", "WITHDRAWN", { title: "已撤回", updated: at(59), retired: { event: "w", ts: at(59), successor: null } });
  const noisyEvents = [
    ev("n0", "orchestrator", "intent", { ts: at(0), title: "前十明星候选页", body: "需求说明" }),
    ...Array.from({ length: 122 }, (_, i) => ev("np" + i, "worker", "progress", { ts: at(1), terminal: "t21y", body: "中间步骤 " + i })),
    ev("n-ev", "worker", "evidence", { ts: at(4), terminal: "t21y", body: "前十明星候选页做完了", evidence: { cmd: "bun test", exit: 0, head: "abcdef12", summary: "全绿", url: "https://roubao.ai/stars" } }),
    ev("n-sys", "system", "progress", { ts: at(5), body: "retire: 收了 t21y" }),
    ev("n-empty", "worker", "progress", { ts: at(5), body: "   " }),
  ];
  const mapEvents = new Map([
    ["T-NOISY", { events: noisyEvents }],
    ["T-FRESH", { events: [ev("f0", "orchestrator", "intent", { ts: at(8), title: "最新待决任务", body: "" }), ev("f1", "worker", "blocked", { ts: at(10), terminal: "t22a", body: "请拍板" })] }],
    ["T-DONE", { events: [ev("d0", "orchestrator", "intent", { ts: at(3), title: "已完成任务", body: "" })] }],
  ]);
  const objEvents = Object.fromEntries([...mapEvents.entries()].map(([k, v]) => [k, v.events]));

  const fromMap = streamCards([noisy, fresh, done, retired], mapEvents);
  const fromObj = streamCards([noisy, fresh, done, retired], objEvents);
  assert.deepEqual(fromMap.map((c) => c.thread.thread), ["T-FRESH", "T-NOISY", "T-DONE"]);
  assert.deepEqual(fromObj.map((c) => c.thread.thread), ["T-FRESH", "T-NOISY", "T-DONE"]);
  // 126-event thread occupies strictly 1 card and never floods fresher tasks; latest non-noise skips system & empty events.
  assert.equal(fromMap[1].event.id, "n-ev");
  assert.equal(fromMap[1].count, 126);
  assert.equal(fromMap[1].matchedHistory, false);
  // Intent with empty body does not repeat title and stays non-noise.
  assert.equal(fromMap[2].event.id, "d0");
  assert.equal(eventBodyText(fromMap[2].event), "");
  assert.equal(isNoiseEvent(noisyEvents.at(-1)), true);
  assert.equal(isNoiseEvent(noisyEvents.at(-2)), true);
  assert.equal(latestEventOf(noisyEvents).id, "n-ev");
  // Status light labels & evidence URL extraction.
  assert.deepEqual(["LIVE:t1", "BLOCKED:needs_input", "VERIFIED:abc", "STALE", "OPEN"].map((s) => taskStatus(s).label), ["Live", "Blocked", "Verified", "Stalled", "Queued"]);
  assert.equal(evidenceUrl({ url: "https://a.example/1", summary: "see https://b.example" }), "https://a.example/1");
  assert.equal(evidenceUrl({ summary: "预览 https://b.example/x." }), "https://b.example/x");
  assert.equal(evidenceUrl({ cmd: "curl https://c.example/ok", summary: "ok" }), "https://c.example/ok");
  assert.equal(evidenceUrl({ cmd: "bun test", summary: "ok" }), null);
});

test("动态 search across full history surfaces the matching historical event on the task card", () => {
  const at = (m) => `2026-12-07T00:${String(m).padStart(2, "0")}:00Z`;
  const t1 = snap("T1", "LIVE:t21y", { title: "明星候选页优化", updated: at(20), events: 4, terminal: "t21y" });
  const t2 = snap("T2", "OPEN", { title: "首页视觉升级", updated: at(10), events: 2 });
  const events = {
    T1: [
      ev("e1", "orchestrator", "intent", { ts: at(1), title: "明星候选页优化", body: "初始目标" }),
      ev("e2", "worker", "progress", { ts: at(5), terminal: "t21y", body: "修复 Safari 封面黑屏问题" }),
      ev("e3", "worker", "evidence", { ts: at(15), terminal: "t21y", body: "回归通过", evidence: { cmd: "bun run smoke", exit: 0, head: "1234567", summary: "199 pass", url: "https://roubao.ai/preview/v2" } }),
      ev("e4", "worker", "progress", { ts: at(20), terminal: "t21y", body: "收尾打磨中" }),
    ],
    T2: [
      ev("e5", "orchestrator", "intent", { ts: at(2), title: "首页视觉升级", body: "字体调整" }),
      ev("e6", "worker", "progress", { ts: at(10), body: "调完留白" }),
    ],
  };

  // Hit inside an older historical progress event → card switches to e2 and flags matchedHistory.
  const hitOld = streamCards([t1, t2], events, "Safari 黑屏");
  assert.deepEqual(hitOld.map((c) => [c.thread.thread, c.event.id, c.matchedHistory]), [["T1", "e2", true]]);

  // Multi-word query combining thread title + older historical event → surfaces e2.
  const hitCombo = streamCards([t1, t2], events, "明星 Safari");
  assert.deepEqual(hitCombo.map((c) => [c.thread.thread, c.event.id, c.matchedHistory]), [["T1", "e2", true]]);

  // Hit inside older evidence summary/url → surfaces e3.
  const hitEv = streamCards([t1, t2], events, "preview/v2");
  assert.deepEqual(hitEv.map((c) => [c.thread.thread, c.event.id, c.matchedHistory]), [["T1", "e3", true]]);

  // Query matching thread title alone → keeps latest progress (e4), matchedHistory = false.
  const hitTitle = streamCards([t1, t2], events, "明星候选页");
  assert.deepEqual(hitTitle.map((c) => [c.thread.thread, c.event.id, c.matchedHistory]), [["T1", "e4", false]]);

  // Multi-word query split across two different events → still matches T1 and picks newest matching event.
  const hitSplit = streamCards([t1, t2], events, "Safari 199");
  assert.deepEqual(hitSplit.map((c) => [c.thread.thread, c.event.id, c.matchedHistory]), [["T1", "e3", true]]);

  // Non-matching query → empty.
  assert.deepEqual(streamCards([t1, t2], events, "根本不存在的词"), []);
});

test("historySlice batches expanded timeline to newest 10 first with 更早 pagination, and loadFeed keeps expanded threads beyond STREAM_LIMIT", async () => {
  const list = Array.from({ length: 126 }, (_, i) => ev("e" + i, "worker", "progress"));
  assert.equal(HISTORY_PAGE, 10);
  const first = historySlice(list);
  assert.equal(first.items.length, 10);
  assert.equal(first.items[0].id, "e125");
  assert.equal(first.items[9].id, "e116");
  assert.equal(first.rest, 116);
  assert.equal(first.total, 126);

  const next = historySlice(list, HISTORY_PAGE + HISTORY_STEP);
  assert.equal(next.items.length, 10 + HISTORY_STEP);
  assert.equal(next.rest, 126 - (10 + HISTORY_STEP));

  const all = historySlice(list, 200);
  assert.equal(all.items.length, 126);
  assert.equal(all.rest, 0);
  assert.deepEqual(historySlice([]), { items: [], rest: 0, total: 0 });

  // loadFeed with extra fetches an expanded thread even when it ranks past STREAM_LIMIT (40).
  const many = Array.from({ length: 45 }, (_, i) => snap("T" + i, "OPEN", { updated: `2026-12-07T00:${String(i).padStart(2, "0")}:00Z` }));
  const feed = async (args) => args[0] === "ls"
    ? { code: 0, stdout: JSON.stringify(many), stderr: "" }
    : { code: 0, stdout: JSON.stringify({ thread: {}, events: [ev(args[1] + "-e", "worker", "progress")], cursor: "x" }), stderr: "" };
  const loaded = await loadFeed(feed, new Map(), ["T0"]);
  assert.equal(loaded.events.has("T0"), true, "oldest thread T0 loaded because it is expanded");
  assert.equal(loaded.events.size, 41);
});

test("splitActiveCards: LIVE/BLOCKED/24h 内进 active，其余沉睡，顺序保留", () => {
  const now = Date.parse("2026-12-09T12:00:00Z"), h = (n) => new Date(now - n * 3600e3).toISOString();
  const c = (thread, status, updated, latestTs) => ({ thread: { thread, status, updated }, latestTs });
  const cards = [c("live", "LIVE:x", h(999)), c("blk", "BLOCKED", h(999)), c("fresh", "DONE", h(999), h(2)), c("edge", "DONE", h(24)), c("old", "DONE", h(25)), c("none", "DONE", ""), c("upd", "DONE", h(1))];
  const { active, dormant } = splitActiveCards(cards, now);
  assert.deepEqual(active.map((x) => x.thread.thread), ["live", "blk", "fresh", "edge", "upd"]);
  assert.deepEqual(dormant.map((x) => x.thread.thread), ["old", "none"]);
  assert.equal(ACTIVE_WINDOW_MS, 86400000);
});

test("deliverableGroups: ORCA nothingRuns 分组纪律、48h 最近成果、24h 停滞、跨组秒搜与 5 行截断", () => {
  const now = Date.parse("2026-12-09T12:00:00Z"), h = (n) => new Date(now - n * 3600e3).toISOString();
  const threads = [
    snap("BLK-1", "BLOCKED:awaiting_approval", { title: "上线确认", updated: h(1), terminal: "t1", blocked_reason: "请拍板" }),
    snap("BLK-SNZ", "BLOCKED:needs_input", { title: "延后项", updated: h(2), terminal: "t2", blocked_reason: "改天定" }),
    snap("LIVE-1", "LIVE:t3", { title: "官网重构", updated: h(1), terminal: "t3" }),
    snap("LIVE-2", "LIVE:t4", { title: "搜索提速", updated: h(3), terminal: "t4" }),
    snap("VER-RECENT", "VERIFIED:abc1234", { title: "昨晚刚验收", updated: h(10), verified: true, verify: { exit: 0, ts: h(10) } }),
    snap("VER-BY-VERIFY-TS", "VERIFIED:def5678", { title: "旧代码今晨刚过验", updated: h(72), verified: true, verify: { exit: 0, ts: h(6) } }),
    snap("LINK-RECENT", "OPEN", { title: "刚贴预览链接", updated: h(5), artifacts: [{ url: "https://roubao.ai/preview", label: "预览页", thread: "LINK-RECENT", ts: h(5), explicit: true }] }),
    snap("STALLED-1", "OPEN", { title: "停滞 30h 的任务", updated: h(30) }),
    snap("STALLED-OLD-LINK", "STALE", { title: "外链超过 48h 的停滞任务", updated: h(60), artifacts: [{ url: "https://old.example", label: "旧链", thread: "STALLED-OLD-LINK", ts: h(60), explicit: true }] }),
    snap("ARCH-1", "VERIFIED:9999999", { title: "三天前已验证", updated: h(72), verified: true, verify: { exit: 0, ts: h(72) } }),
    snap("QUEUED-1", "OPEN", { title: "刚新建未派单", updated: h(2) }),
    snap("RET-1", "WITHDRAWN", { title: "已作废", updated: h(0), retired: { event: "w", ts: h(0), successor: null } }),
  ];
  const events = new Map([
    ["LIVE-1", { events: [
      ev("l1", "orchestrator", "intent", { ts: h(4), title: "官网重构", body: "重做官网" }),
      ev("l2", "worker", "evidence", { ts: h(2), terminal: "t3", body: "预演页", evidence: { cmd: "bun build", exit: 0, head: "1234567", summary: "预览就绪", url: "https://roubao.ai/live-preview" } }),
      ev("l3", "worker", "progress", { ts: h(1), terminal: "t3", body: "调移动端间距" }),
    ] }],
    ["STALLED-1", { events: [
      ev("s1", "orchestrator", "intent", { ts: h(40), title: "停滞 30h 的任务", body: "重构支付对账脚本" }),
      ev("s2", "worker", "progress", { ts: h(30), terminal: "t9", body: "卡在历史账单 Safari 导出格式" }),
    ] }],
    ["ARCH-1", { events: [
      ev("a1", "orchestrator", "intent", { ts: h(80), title: "三天前已验证", body: "老需求说明" }),
      ev("a2", "worker", "progress", { ts: h(75), body: "排查完特殊关键词 独一无二锚点" }),
      ev("a3", "worker", "evidence", { ts: h(72), body: "全绿", evidence: { cmd: "bun test", exit: 0, head: "9999999", summary: "通过" } }),
    ] }],
  ]);

  const g = deliverableGroups(threads, events, { now, snoozed: { "BLK-SNZ": now + SNOOZE_1D_MS } });
  assert.equal(GROUP_ROWS, 5);
  assert.equal(RECENT_WINDOW_MS, 48 * 3600 * 1000);
  assert.equal(STALLED_WINDOW_MS, 24 * 3600 * 1000);
  assert.deepEqual(g.needsYou.map((c) => c.thread.thread), ["BLK-1"]);
  assert.deepEqual(g.snoozed.map((c) => c.thread.thread), ["BLK-SNZ"]);
  // Strict nothingRuns: only LIVE threads enter inProgress, ordered newest-first, carrying associated links.
  assert.deepEqual(g.inProgress.map((c) => c.thread.thread), ["LIVE-1", "LIVE-2"]);
  assert.equal(g.inProgress[0].artifacts[0].url, "https://roubao.ai/live-preview");
  // Recent 48h: recently verified (including via verify.ts) or recently posted artifact link, newest first.
  assert.deepEqual(g.recent.map((c) => c.thread.thread), ["LINK-RECENT", "VER-BY-VERIFY-TS", "VER-RECENT"]);
  // Stalled >24h: no live worker, not verified, not blocked, carries concise goal + latest progress recap.
  assert.deepEqual(g.stalled.map((c) => c.thread.thread), ["STALLED-1", "STALLED-OLD-LINK"]);
  assert.equal(g.stalled[0].goalText, "重构支付对账脚本");
  assert.match(g.stalled[0].progressText, /Safari 导出格式/);
  // Archived >48h verified; fresh OPEN <=24h stays in queued (never pollutes inProgress or stalled); retired excluded.
  assert.deepEqual(g.archived.map((c) => c.thread.thread), ["ARCH-1"]);
  assert.deepEqual(g.queued.map((c) => c.thread.thread), ["QUEUED-1"]);
  assert.equal(g.total, 11);

  // Cross-group instant search hits folded archived/stalled/snoozed groups and surfaces matching historical event.
  const hitArch = deliverableGroups(threads, events, { now, snoozed: { "BLK-SNZ": now + SNOOZE_1D_MS }, query: "独一无二锚点" });
  assert.equal(hitArch.total, 1);
  assert.equal(hitArch.archived[0].thread.thread, "ARCH-1");
  assert.equal(hitArch.archived[0].event.id, "a2");
  assert.equal(hitArch.archived[0].matchedHistory, true);

  const hitUrl = deliverableGroups(threads, events, { now, query: "roubao.ai/preview" });
  assert.deepEqual(hitUrl.recent.map((c) => c.thread.thread), ["LINK-RECENT"]);

  // Group row cap = 5 + sliceGroup pagination.
  const ten = Array.from({ length: 10 }, (_, i) => i);
  assert.deepEqual(sliceGroup(ten), { shown: [0, 1, 2, 3, 4], rest: 5 });
  assert.deepEqual(sliceGroup(ten, 8), { shown: [0, 1, 2, 3, 4, 5, 6, 7], rest: 2 });
  assert.deepEqual(sliceGroup(ten, true), { shown: ten, rest: 0 });
});

test("Snooze 持久化辅助、到期自动回弹进 needsYou、非 BLOCKED 忽略延后与引用文案", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const blk1 = snap("B1", "BLOCKED:awaiting_approval", { title: "决定 A", terminal: "t21" });
  const blk2 = snap("B2", "BLOCKED:needs_input", { title: "决定 B", terminal: "t22" });
  const live = snap("L1", "LIVE:t9", { title: "恢复运行的任务", terminal: "t9" });

  // Snooze B1 for 1d, B2 for 3d; sorted by soonest expiry in snoozed.
  let map = setSnoozeEntry({}, "B2", now + SNOOZE_3D_MS);
  map = setSnoozeEntry(map, "B1", now + SNOOZE_1D_MS);
  map = setSnoozeEntry(map, "L1", now + SNOOZE_1D_MS);
  assert.equal(nextSnoozeExpiry(map, now), now + SNOOZE_1D_MS);

  const before = deliverableGroups([blk1, blk2, live], new Map(), { now: now + SNOOZE_1D_MS - 1, snoozed: map });
  assert.deepEqual(before.needsYou.map((c) => c.thread.thread), []);
  assert.deepEqual(before.snoozed.map((c) => c.thread.thread), ["B1", "B2"]);
  // Non-blocked thread ignores stale snooze entry and stays in inProgress.
  assert.deepEqual(before.inProgress.map((c) => c.thread.thread), ["L1"]);

  // Exact expiry timestamp: B1 rebounds automatically into needsYou while B2 stays snoozed.
  const atExpiry = deliverableGroups([blk1, blk2, live], new Map(), { now: now + SNOOZE_1D_MS, snoozed: map });
  assert.deepEqual(atExpiry.needsYou.map((c) => c.thread.thread), ["B1"]);
  assert.deepEqual(atExpiry.snoozed.map((c) => c.thread.thread), ["B2"]);
  assert.deepEqual(pruneSnooze(map, now + SNOOZE_1D_MS), { B2: now + SNOOZE_3D_MS });

  // Manual unsnooze removes B2 immediately.
  const unsnoozed = setSnoozeEntry(map, "B2", 0);
  assert.equal(unsnoozed.B2, undefined);

  // Corrupt JSON degrades safely to empty map.
  assert.deepEqual(parseSnooze("not-json"), {});
  assert.deepEqual(parseSnooze('{"A": 123, "B": -5, "C": "bad"}'), { A: 123 });
  assert.equal(snoozeFile("/Users/v"), "/Users/v/loomr/.state/snooze.json");
  assert.equal(snoozeLeft(now + 30_000, now), "due now");
  assert.equal(snoozeLeft(now + 25 * 60_000, now), "in 25m");
  assert.equal(snoozeLeft(now + 5 * 3600_000, now), "in 5h");
  assert.equal(snoozeLeft(now + SNOOZE_1D_MS, now), "in 1d");
  assert.equal(snoozeLeft(now + 54 * 3600_000, now), "in 2d 6h");

  // Quote text format for orchestrator composer.
  assert.equal(QUOTE_SHARED_KEY, "loomr.composer.quote");
  assert.equal(quoteTextFor(blk1), 'Re: "决定 A" (@t21): ');
  assert.equal(quoteTextFor(snap("NO-TERM", "OPEN", { title: "无终端任务" })), 'Re: "无终端任务" (NO-TERM): ');
});

test("property: deliverableGroups preserves partition & ORCA nothingRuns invariant across 500 random boards", () => {
  let seed = 42;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  const now = Date.parse("2026-12-09T12:00:00Z");
  const statuses = ["LIVE:t1", "BLOCKED:needs_input", "BLOCKED:awaiting_approval", "VERIFIED:abc1234", "STALE", "OPEN", "WITHDRAWN"];
  for (let run = 0; run < 500; run++) {
    const n = rnd(20), threads = [], snoozed = {};
    for (let i = 0; i < n; i++) {
      const st = statuses[rnd(statuses.length)];
      const hrs = rnd(100);
      const ts = new Date(now - hrs * 3600e3).toISOString();
      const hasUrl = rnd(3) === 0;
      const t = snap("T" + i, st, {
        updated: ts,
        retired: st === "WITHDRAWN" ? { event: "w", ts, successor: null } : null,
        verified: st.startsWith("VERIFIED"),
        artifacts: hasUrl ? [{ url: `https://ex.io/${i}`, label: "p", thread: "T" + i, ts, explicit: true }] : [],
      });
      threads.push(t);
      if (rnd(3) === 0) snoozed[t.thread] = now + (rnd(2) === 0 ? 3600e3 : -3600e3);
    }
    const g = deliverableGroups(threads, new Map(), { now, snoozed });
    const buckets = [g.needsYou, g.inProgress, g.recent, g.stalled, g.snoozed, g.archived, g.queued];
    const allIds = buckets.flatMap((b) => b.map((c) => c.thread.thread));
    const nonRetired = threads.filter((t) => !t.retired).map((t) => t.thread);
    assert.equal(allIds.length, new Set(allIds).size, "no duplicate cards across groups");
    assert.deepEqual([...allIds].sort(), [...nonRetired].sort(), "exact partition of non-retired threads");
    assert.equal(g.total, nonRetired.length);
    for (const c of g.inProgress) assert.ok(c.thread.status.startsWith("LIVE"), "nothingRuns: only LIVE in inProgress");
    for (const c of g.needsYou) assert.ok(c.thread.status.startsWith("BLOCKED") && !(snoozed[c.thread.thread] > now));
    for (const c of g.snoozed) assert.ok(c.thread.status.startsWith("BLOCKED") && c.snoozedUntil > now);
    for (const c of g.archived) assert.ok(c.thread.status.startsWith("VERIFIED"));
    for (const c of g.stalled) assert.ok(!c.thread.status.startsWith("LIVE") && !c.thread.status.startsWith("BLOCKED") && !c.thread.status.startsWith("VERIFIED"));
  }
});

test("Spec01Panel UI 回归：顶栏精简为 Inbox + Threads 两 Tab，支持 Snooze 1d/3d/Unsnooze、一键 Quote 与停滞 Withdraw", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const render = src.match(/^  render\s*\([^)]*\)\s*\{([\s\S]*?)^  \}/m)?.[1] ?? "";
  const cleanHead = render.match(/const head = clean\s*\?([\s\S]*?):\s*h_flex/)?.[1] ?? "";
  assert.ok(cleanHead.includes('cleanTab("pending", "Inbox"'), "clean head has Inbox tab");
  assert.ok(cleanHead.includes('cleanTab("stream", "Threads")'), "clean head has Threads tab");
  assert.ok(!cleanHead.includes('cleanTab("okr"'), "clean head trims OKR tab to 2 core tabs");
  assert.ok(src.includes("Search threads…"));
  assert.ok(src.includes('"1d"') && src.includes('"3d"') && src.includes('"Unsnooze"'));
  for (const g of ['["inProgress", "Active"]', '["recent", "Recent"]', '["stalled", "Stalled"]', '["snoozed", "Snoozed"]', '["archived", "Older"]']) assert.ok(src.includes(g), g);
  assert.ok(src.includes('"Quote"') && src.includes('"Reply · Enter to send"') && src.includes('"Recommended"') && src.includes('"Send"'));
  assert.ok(src.includes('"No pending decisions"') && src.includes('"No threads yet"'));
  assert.ok(src.includes('"Withdraw"') && src.includes('"withdraw"') && !src.includes('"Resume"'));
  // Threads cards: one Quote (Unsnooze when snoozed, Withdraw when stalled), no Reply, and pins open on click with no Copy.
  const blk = (name) => src.match(new RegExp(`^  ${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)^  \\}`, "m"))?.[1] ?? "";
  for (const card of ["cleanTaskCard", "taskCard"]) {
    const b = blk(card);
    assert.ok(b.length > 0 && b.includes('"Quote"'), card + " has Quote");
    assert.ok(!b.includes('"Reply"') && !b.includes("toggleReply") && !b.includes("ReplyBox") && !b.includes('"Send'), card + " has no Reply");
    assert.equal(b.split('"Quote"').length - 1, 1, card + " has exactly one Quote");
  }
  assert.ok(!blk("linkPill").includes("copyArtifact") && blk("linkPill").includes("openArtifact"), "pins open, no Copy");
  assert.ok(src.includes("setShared(QUOTE_SHARED_KEY"));
});

test("deliverableGroups: an idle/done terminal with handed-in evidence is Recent (48h), not Active; working or no runtime status stays Active", () => {
  const now = Date.parse("2026-12-09T12:00:00Z"), h = (n) => new Date(now - n * 3600e3).toISOString();
  const threads = [
    snap("IDLE-DONE", "LIVE:t1", { terminal: "t1", updated: h(9), delivered_at: h(9), terminal_status: "idle" }),
    snap("DONE-ST", "LIVE:t2", { terminal: "t2", updated: h(3), delivered_at: h(3), terminal_status: "done" }),
    snap("WORKING", "LIVE:t3", { terminal: "t3", updated: h(9), delivered_at: h(9), terminal_status: "working" }),
    snap("NO-META", "LIVE:t4", { terminal: "t4", updated: h(9), delivered_at: h(9) }),
    snap("IDLE-NO-EVIDENCE", "LIVE:t5", { terminal: "t5", updated: h(1), delivered_at: null, terminal_status: "idle" }),
    snap("IDLE-OLD", "LIVE:t6", { terminal: "t6", updated: h(72), delivered_at: h(72), terminal_status: "idle" }),
  ];
  const g = deliverableGroups(threads, new Map(), { now });
  assert.deepEqual(g.inProgress.map((c) => c.thread.thread), ["IDLE-NO-EVIDENCE", "WORKING", "NO-META"]);
  assert.deepEqual(g.recent.map((c) => c.thread.thread), ["DONE-ST", "IDLE-DONE"]);
  assert.deepEqual(g.stalled.map((c) => c.thread.thread), ["IDLE-OLD"]);
});


test("Threads compact rows: every group but Active folds to one line (title, status dot, time); Inbox hits in search stay full", () => {
  const now = Date.parse("2026-12-09T12:00:00Z"), h = (n) => new Date(now - n * 3600e3).toISOString();
  assert.deepEqual([...COMPACT_GROUPS].sort(), ["archived", "queued", "recent", "snoozed", "stalled"]);
  for (const g of ["inProgress", "needsYou", null, undefined]) assert.equal(isCompactGroup(g), false, String(g));
  for (const g of COMPACT_GROUPS) assert.equal(isCompactGroup(g), true, g);
  const done = { thread: snap("D", "LIVE:t1", { title: "Ship the page", updated: h(3), terminal: "t1", terminal_status: "idle", delivered_at: h(3) }) };
  assert.deepEqual(compactRow(done, "recent", now), { title: "Ship the page", label: "Done", tone: "done", time: "3h", mark: null });
  const parked = { thread: snap("S", "BLOCKED:needs_input", { title: null, updated: h(1) }), snoozedUntil: now + 26 * 3600e3 };
  assert.deepEqual(compactRow(parked, "snoozed", now), { title: "S", label: "in 1d 2h", tone: "idle", time: "in 1d 2h", mark: null });
  assert.deepEqual(compactRow({ thread: snap("O", "STALE", { updated: h(30) }) }, "stalled", now), { title: "O title", label: "Stalled", tone: "idle", time: "1d", mark: null });
  assert.equal(compactRow({ thread: snap("V", "VERIFIED:abc", { updated: h(80) }) }, "archived", now).label, "Verified");
});

test("terminal_status blocked: a live worker stuck on a terminal prompt badges as a loud Blocked, never a calm Live", () => {
  assert.deepEqual(taskStatus("LIVE:t1", "blocked"), { label: "Blocked", tone: "blocked", terminal: true });
  for (const s of [null, "working", "idle", "done"]) assert.deepEqual(taskStatus("LIVE:t1", s), { label: "Live", tone: "working" }, String(s));
  assert.deepEqual(taskStatus("BLOCKED:needs_input", "blocked"), { label: "Blocked", tone: "blocked" }, "a thread-level ask stays the Inbox kind");
  const stuck = snap("K", "LIVE:t9", { terminal: "t9", terminal_status: "blocked" });
  assert.equal(terminalBlocked(stuck), true);
  assert.equal(terminalBlocked({ ...stuck, status: "STALE" }), false);
  assert.equal(terminalBlocked({ ...stuck, terminal_status: "working" }), false);
  assert.deepEqual(cardStatus({ thread: stuck }, "inProgress"), { label: "Blocked", tone: "blocked", terminal: true });
  // A stuck terminal is not idle/done, so it stays in Active where the alert badge shows.
  const g = deliverableGroups([{ ...stuck, delivered_at: "2026-12-07T00:00:00Z" }], new Map(), { now: Date.parse("2026-12-07T01:00:00Z") });
  assert.deepEqual(g.inProgress.map((c) => c.thread.thread), ["K"]);
});

test("Spec01Panel source: non-Active cards render foldedRow until unfolded, a click toggles in place; statusBadge flags a blocked terminal", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const blk = (name) => src.match(new RegExp(`^  ${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)^  \\}`, "m"))?.[1] ?? "";
  for (const card of ["cleanTaskCard", "taskCard"]) {
    const b = blk(card);
    assert.match(b, /if \(compact && !this\.unfolded\.has\(t\.thread\)\) return this\.foldedRow\(/, card + " folds non-Active groups");
    assert.ok(b.includes("compact ? this.toggleUnfold(t.thread, cx) : this.toggleExpand(t.thread, cx)"), card + " folds back on a second click");
    assert.ok(b.includes("cardStatus(c, grp, now)"), card + " uses the shared badge");
  }
  const row = blk("foldedRow");
  assert.ok(row.includes(".truncate()") && row.includes("compactRow(c, group, now)") && row.includes("this.toggleUnfold("), "one truncated line, click unfolds");
  for (const s of ['"Quote"', "evidenceBar", "artifactLinks", "cleanBodyText", '"Unsnooze"', '"Withdraw"']) assert.ok(!row.includes(s), "row has no " + s);
  assert.ok(blk("toggleUnfold").includes("this.unfolded.delete(") && blk("toggleUnfold").includes("this.unfolded.add("));
  const badge = blk("statusBadge");
  assert.ok(badge.includes("taskStatus(t.status, t.terminal_status)") && badge.includes("TERM_ALERT") && badge.includes("Terminal blocked"));
  assert.match(src, /const TERM_ALERT = "#[0-9a-f]{6}";/);
});

test("statusBadge: Live is a green dot pill on monochrome clean skins, in the web's green; blocked and idle keep their own ink", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-badge-"));
  try {
    cpSync(join(root, "mods/spec01-panel"), dir, { recursive: true, filter: (p) => !p.includes("/kit") });
    cpSync(join(root, "mods/spec01-kit"), join(dir, "kit"), { recursive: true });
    const { default: Panel } = await import(join(dir, "main.js"));
    const { INK } = await import(join(dir, "kit/tokens.js"));
    const badge = (status, extra) => Panel.prototype.statusBadge.call(Panel.prototype, snap("B", status, extra));
    const css = readFileSync(join(root, "web/src/index.css"), "utf8");
    const [light, dark] = [...css.matchAll(/--green: (#[0-9a-f]{6});/g)].map((m) => m[1]);
    const mono = (foreground, muted, base) => ({ ...SKINS[base], foreground, blocked: foreground, working: muted, muted });
    const skins = [
      ["mono light", mono("#111111", "#6b6b6b", "linear-light"), light], ["mono dark", mono("#ededed", "#9a9a9a", "linear-dark"), dark],
      ["linear-light", SKINS["linear-light"], light], ["linear-dark", SKINS["linear-dark"], dark],
    ];
    for (const [name, ink, green] of skins) {
      Object.assign(INK, ink);
      const live = badge("LIVE:t1"), [led, label] = live.kids;
      assert.deepEqual([live._a.h, live._a.px, live._a.gap, live._a.rounded, live._a.bg], [20, 7, 5, 10, green + "16"], name + " pill");
      assert.deepEqual([led._a.size, "rounded_full" in led._a, led._a.bg], [6, true, green], name + " dot");
      assert.deepEqual([label._a.text_color, "font_medium" in label._a, label.kids[0]], [green, true, "Live"], name + " text");
      assert.notEqual(label._a.text_color, INK.muted, name + " is not grey");
      const idle = badge("STALE"), blocked = badge("BLOCKED:needs_input");
      assert.deepEqual([idle._a.text_color, idle.kids], [INK.dim, ["Stalled"]], name + " idle stays calm, no dot");
      assert.deepEqual([blocked._a.text_color, blocked.kids], [INK.blocked, ["Blocked"]], name + " blocked");
      assert.equal(badge("LIVE:t1", { terminal: "t1", terminal_status: "blocked" }).kids[0]._a.bg, "#e5484d", name + " stuck terminal stays red");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("verified/retired rows drop their dead @terminal link (row meta and Quote); live, blocked and open rows keep theirs", () => {
  const worker = ev("w1", "worker", "evidence", { terminal: "t2db" });
  const verified = snap("V", "VERIFIED:abc1234", { title: "交付页", terminal: "t2db" });
  assert.equal(rowTerminal(verified, worker), null);
  assert.equal(rowTerminal(snap("V2", "VERIFIED:children"), worker), null, "a worker event's terminal is dead too");
  for (const s of ["WITHDRAWN", "SUPERSEDED:N"]) assert.equal(rowTerminal(snap("R", s, { terminal: "t2db" })), null, s);
  assert.equal(rowTerminal(snap("R", "WITHDRAWN", { terminal: "t2db", terminal_status: "idle" })), "t2db", "a runtime status proves it is still live");
  for (const s of ["LIVE:t2db", "BLOCKED:needs_input", "OPEN", "STALE"]) assert.equal(rowTerminal(snap("L", s, { terminal: "t2db" })), "t2db", s);
  assert.equal(rowTerminal(snap("L", "OPEN"), worker), "t2db");
  assert.equal(rowTerminal(snap("L", "OPEN"), ev("o", "orchestrator", "decision", { terminal: "t1" })), null);
  assert.equal(quoteTextFor(verified), 'Re: "交付页" (V): ');
  assert.ok(!quoteTextFor(verified).includes("@"));
  assert.equal(quoteTextFor(snap("L", "LIVE:t2db", { title: "进行中", terminal: "t2db" })), 'Re: "进行中" (@t2db): ');
  assert.deepEqual(["VERIFIED:abc", "VERIFIED:children", "LIVE:t1", "WITHDRAWN", "OPEN"].map((s) => verifiedMark(snap("x", s))), ["✓", "✓", null, null, null]);
  const now = Date.parse("2026-12-09T12:00:00Z");
  assert.equal(compactRow({ thread: { ...verified, updated: new Date(now - 3600e3).toISOString() } }, "recent", now).mark, "✓");
  // Both panel cards route the footer tag through rowTerminal and name the past worker when it is gone.
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  assert.equal(src.split("terminal = rowTerminal(t, e), past = terminal ? null : pastWorker(t, e, events)").length - 1, 2);
  assert.ok(!src.includes("verifiedMark"), "no card draws its own ✓");
  assert.ok(!/terminal = t\.terminal \|\| \(e\?\.role === "worker"/.test(src), "no card reads the raw terminal");
  const web = readFileSync(new URL("../web/src/work.jsx", import.meta.url), "utf8");
  assert.ok(web.includes("term = rowTerminal(t, e)") && web.includes("pastWorker(t, e, props.events)") && !web.includes("} verified<"));
});

test("pastWorker: the dead terminal, else the worker's name, never the Lead's or the human's terminal", () => {
  const verified = (extra) => snap("V", "VERIFIED:abc1234", extra), mine = ev("w1", "worker", "evidence", { terminal: "t2db", author: "worker:t2db" });
  const lead = ev("o1", "orchestrator", "decision", { terminal: "t1", author: "lead" });
  assert.equal(pastWorker(verified({ terminal: "t9", worker: "claude-v" }), mine), "@t9");
  assert.equal(pastWorker(verified(), mine), "@t2db");
  assert.equal(pastWorker(verified(), lead, [mine, lead]), "@t2db", "the latest event is the Lead's: look back for the worker's");
  assert.equal(pastWorker(verified({ worker: "claude-v" }), lead, [lead]), "claude-v");
  assert.equal(pastWorker(verified(), ev("w2", "worker", "progress", { author: "agent:codex-v" })), "codex-v");
  assert.equal(pastWorker(verified(), lead, [lead]), null);
  assert.equal(pastWorker(verified()), null);
});

test("an unfolded verified card on every skin: the footer names the past worker in plain text, no ✓, and ▴ folds it back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-fold-"));
  try {
    const root = fileURLToPath(new URL("../", import.meta.url));
    cpSync(join(root, "mods/spec01-panel"), dir, { recursive: true, filter: (p) => !p.includes("/kit") });
    cpSync(join(root, "mods/spec01-kit"), join(dir, "kit"), { recursive: true });
    const { default: Panel } = await import(join(dir, "main.js"));
    const { INK } = await import(join(dir, "kit/tokens.js"));
    for (const name of Object.keys(SKINS)) {
      reset();
      fake.exec = () => ({ code: 0, stdout: "[]", stderr: "" });
      Object.assign(INK, SKINS[name]);
      let stopped = 0;
      const cx = { ...fakeCx(), stop_propagation() { stopped++; } }, panel = new Panel();
      panel.init({}, cx);
      await cx.settle();
      const now = Date.parse("2026-12-07T01:00:00Z");
      const card = (status, group, extra) => panel.taskCard({ thread: snap("V", status, { terminal: "t2db", ...extra }), event: null, count: 0 }, now, false, group);
      assert.match(textOf(card("VERIFIED:abc1234", "recent")), /✓/, name + ": the one-line row keeps its ✓");
      assert.equal(byId(card("VERIFIED:abc1234", "recent"), "collapse-V"), null);
      panel.toggleUnfold("V", cx);
      const open = card("VERIFIED:abc1234", "recent"), past = byId(open, "past-V"), up = byId(open, "collapse-V");
      assert.equal(textOf(past), "@t2db", name);
      assert.equal(past._h.on_click, undefined, name + ": nothing to click on a dead terminal");
      assert.equal(byId(open, "at-V"), null);
      assert.doesNotMatch(textOf(open), /✓/, name);
      assert.equal(textOf(open).match(/Verified/g).length, 1, name + ": Verified is said once");
      assert.deepEqual([textOf(up), up._a.tooltip, up._a.accessibility_label], ["▴", "Collapse", "Collapse"], name);
      up._h.on_click({}, cx);
      assert.equal(stopped, 1, name + ": the card under it must not toggle it open again");
      assert.ok(byId(card("VERIFIED:abc1234", "recent"), "row-V"), name + ": back to one line");
      const live = card("LIVE:t2db", "inProgress");
      assert.ok(byId(live, "at-V")._h.on_click, name + ": a live terminal stays clickable");
      assert.deepEqual([byId(live, "past-V"), byId(live, "collapse-V")], [null, null], name + ": Active has nothing to collapse to");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Threads: only Active opens by default; Recent folds to one header row like Snoozed/Older (panel and web)", () => {
  const src = readFileSync(new URL("../mods/spec01-panel/main.js", import.meta.url), "utf8");
  const body = src.match(/^  body\s*\([^)]*\)\s*\{([\s\S]*?)^  \}/m)?.[1] ?? "";
  const folded = body.match(/const foldedOrder = (\[[^\n]*\]);/)?.[1];
  assert.ok(folded, "foldedOrder found");
  assert.deepEqual(JSON.parse(folded).map(([k]) => k), ["recent", "stalled", "snoozed", "archived", "queued"]);
  assert.ok(!/const top = /.test(body), "no open top list besides Active");
  assert.ok(body.includes('this.deliverableSection("inProgress", "Active", groups.inProgress, now, { folded: false'));
  const web = readFileSync(new URL("../web/src/work.jsx", import.meta.url), "utf8");
  const FOLDED = web.match(/^const FOLDED = (\[[^\n]*\]);/m)?.[1];
  assert.deepEqual(JSON.parse(FOLDED).map(([k]) => k), ["recent", "stalled", "snoozed", "archived", "queued"]);
  assert.ok(!web.includes('{section("recent", "Recent")}'), "web no longer opens Recent at the top");
});


async function loadPanelModule() {
  const dir = await mkdtemp(join(tmpdir(), "spec01-panel-win-"));
  const root = fileURLToPath(new URL("../", import.meta.url));
  cpSync(join(root, "mods/spec01-panel"), dir, { recursive: true, filter: (p) => !p.includes("\\kit") && !p.includes("/kit") });
  cpSync(join(root, "mods/spec01-kit"), join(dir, "kit"), { recursive: true });
  const mod = await import(join(dir, "main.js"));
  return { dir, ...mod };
}

test("Windows frameless window controls: panel header when visible, chat header strip when panel hidden", async () => {
  const { dir, default: Panel } = await loadPanelModule();
  try {
    reset();
    const layoutWith = (hidden) => ({ id: "root", type: "row", children: [
      { id: "sidebar", type: "column", hidden: false, children: [{ id: "side", type: "block", window_drag: true, content: { mod: "loomr", props: { view: "side" } } }] },
      { id: "work", type: "column", children: [{ id: "screen", type: "stack", active: "chat", children: [{ id: "chat", type: "block", window_drag: true, content: { mod: "loomr", props: { view: "chat" } } }] }] },
      { id: "panel", type: "block", window_drag: true, hidden, content: { mod: "spec01-panel", props: {} } },
    ] });
    const win = { platform: "windows", titlebar: "none", buttons: true, maximized: false, fullscreen: false, active: true, visible: true };
    fake.window = win; fake.layout = layoutWith(false); fake.props = { skin: "linear-light" };
    fake.exec = (_c, args) => (args[0] === "ls" ? { code: 0, stdout: "[]", stderr: "" } : { code: 0, stdout: "", stderr: "" });
    const cx = fakeCx();
    const panel = new Panel(); panel.init({}, cx); await cx.settle();
    const pEl = panel.render();
    assert.ok(byId(pEl, "window-controls"), "panel visible: controls live in the panel header");
    log.run.length = 0;
    let stops = 0; const clickCx = { ...cx, stop_propagation() { stops++; } };
    byId(pEl, "win-min")._h.on_click({}, clickCx);
    byId(pEl, "win-max")._h.on_click({}, clickCx);
    byId(pEl, "win-close")._h.on_click({}, clickCx);
    byId(pEl, "win-min")._h.on_mouse_down({}, clickCx);
    assert.deepEqual(log.run.map(([c]) => c), ["window.minimize", "window.maximize", "window.close"]);
    assert.equal(stops, 4, "controls stop propagation so dragging never fights the buttons");
    assert.equal(byId(pEl, "win-max")._a.tooltip, "Maximize");
    win.maximized = true;
    assert.equal(byId(panel.render(), "win-max")._a.tooltip, "Restore");

    // Chat draws no controls while the panel header holds them.
    fake.spaces = [space()]; fake.agents = [agent("t1", "idle")];
    const feedAns = (cmd) => ({ code: 0, stdout: [
      { type: "header", protocol: 1, command: cmd },
      ...(cmd === "feed" ? [{ type: "log", agent: "claude", path: "/logs/a.jsonl", start: 0, size: 1, cursor: "c1", model: null }, { type: "splice", at: 0, count: 0 }] : []),
      { type: "end", ok: true },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
    fake.exec = (_c, args) => feedAns(args[0]);
    const { ChatView } = await import("../mods/loomr/chat.js");
    const chatCx = fakeCx(); const v = new ChatView(chatCx); await chatCx.settle();
    assert.equal(byId(v.render(chatCx), "window-controls"), null, "panel visible: chat has no duplicate controls");

    // Panel hidden: the chat's top-right header strip carries them; panel itself draws none.
    fake.layout = layoutWith(true);
    const hiddenTree = v.render(chatCx);
    assert.ok(byId(hiddenTree, "chat-head") && byId(hiddenTree, "window-controls"), "panel hidden: chat header strip has controls");
    assert.equal(byId(panel.render(), "window-controls"), null);
    log.run.length = 0;
    byId(hiddenTree, "win-max")._h.on_click({}, clickCx);
    assert.deepEqual(log.run.map(([c]) => c), ["window.maximize"]);
    // Without native buttons (macOS traffic lights) no controls are drawn.
    win.buttons = false;
    assert.equal(byId(v.render(chatCx), "window-controls"), null);
    assert.equal(byId(panel.render(), "window-controls"), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Spec01Panel main on Windows resolves paths.json for feed/open/snooze and uses open_url for links", async () => {
  const { dir, default: Panel } = await loadPanelModule();
  try {
    reset();
    fake.window = { platform: "windows", titlebar: "none", buttons: false, maximized: false, fullscreen: false, active: true, visible: true };
    fake.appHome = "C:\\Users\\me\\AppData\\Roaming\\herdr-app"; fake.home = "C:\\Users\\me";
    const paths = "C:\\Users\\me\\AppData\\Roaming\\herdr-app\\loomr\\paths.json";
    fake.readText = (p) => (p === paths ? JSON.stringify({ loomr: "C:\\bin\\loomr.exe", state: "C:\\state\\loomr" }) : null);
    const execs = [];
    fake.exec = (cmd, args) => { execs.push([cmd, args]); return args[0] === "ls" ? { code: 0, stdout: "[]", stderr: "" } : { code: 0, stdout: "", stderr: "" }; };
    fake.props = { skin: "spec01" };
    const cx = fakeCx(); const panel = new Panel(); panel.init({}, cx); await cx.settle();
    assert.ok(execs.some(([cmd, args]) => cmd === "C:\\bin\\loomr.exe" && args[0] === "ls"), JSON.stringify(execs));
    execs.length = 0;
    const urls = []; cx.open_url = (u) => urls.push(u);
    panel.openArtifact("https://example.com/a", cx);
    assert.deepEqual(urls, ["https://example.com/a"]);
    assert.equal(execs.length, 0);
    panel.openArtifact("C:\\Users\\me\\docs\\a.html", cx); await cx.settle();
    assert.deepEqual(execs, [["C:\\bin\\loomr.exe", ["open", "--kind", "doc", "--path", "C:\\Users\\me\\docs\\a.html"]]]);
    panel.openArtifact("~/docs/b.md", cx); await cx.settle();
    assert.ok(execs.some(([cmd, args]) => cmd === "C:\\bin\\loomr.exe" && args.includes("C:\\Users\\me\\docs\\b.md")), JSON.stringify(execs));
    log.writes.length = 0;
    panel.saveSnooze({ T1: Date.now() + 60000 }, cx); await cx.settle();
    assert.ok(log.writes.some(([p]) => p === "C:\\state\\loomr\\snooze.json"), JSON.stringify(log.writes));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
