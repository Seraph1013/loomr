import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as O from "../mods/spec01-panel/outline.js";
import * as C from "../core/outline.js";
import { serve } from "../cli/serve.js";
import { SKINS } from "../mods/spec01-kit/skins.js";
import { fake, log, reset } from "./loomr/stub/herdr.mjs";
import { byId, textOf } from "./loomr/stub/ui.mjs";
import { fakeCx } from "./loomr/fake-cx.mjs";
import { stageMod } from "./stage-mod.mjs";

let modDir, OutlineTab, A, OUTLINE_KEYS, Spec01Panel, INK;
beforeAll(async () => {
  const root = new URL("../", import.meta.url).pathname;
  modDir = await mkdtemp(join(tmpdir(), "spec01-outline-"));
  stageMod(root, "spec01-panel", modDir);
  ({ OutlineTab, OUTLINE_ACTIONS: A, OUTLINE_KEYS } = await import(join(modDir, "outline-tab.js")));
  ({ default: Spec01Panel } = await import(join(modDir, "main.js")));
  ({ INK } = await import(join(modDir, "kit/tokens.js")));
});
afterAll(() => rm(modDir, { recursive: true, force: true }));

const node = (id, depth, text = id, more = {}) => ({ id, text, depth, collapsed: false, queued: null, promoted: null, ...more });
const sentMark = { repo: "loomr", terminal: "t1", sentAt: "2026-12-16T00:00:00.000Z", mode: "now" };
const queuedMark = { repo: "loomr", queuedAt: "2026-12-16T00:00:00.000Z", includeAncestors: true };
const shape = (nodes) => nodes.map((n) => n.id + ":" + n.depth).join(" ");
const tree = () => [node("a", 0), node("b", 1), node("c", 2), node("d", 1), node("e", 0)];
const snap = (thread, status, extra = {}) => ({ thread, status, repo: "loomr", title: thread, updated: "2026-12-16T00:00:00Z", events: 1, terminal: null, needs: [], needs_open: [], verified: String(status).startsWith("VERIFIED"), ...extra });

test("indent takes the subtree under the sibling above; outdent brings it out after the parent's subtree", () => {
  expect(shape(C.indent(tree(), "d").nodes)).toBe("a:0 b:1 c:2 d:2 e:0");
  expect(shape(C.indent(tree(), "e").nodes)).toBe("a:0 b:1 c:2 d:1 e:1");
  expect(C.indent(tree(), "a")).toBeNull();
  expect(C.indent(tree(), "b")).toBeNull();
  const folded = tree().map((n) => (n.id === "a" ? { ...n, collapsed: true } : n));
  expect(C.indent(folded, "e").nodes[0].collapsed).toBe(false);
  expect(shape(C.outdent(tree(), "b").nodes)).toBe("a:0 d:1 b:0 c:1 e:0");
  expect(C.outdent(tree(), "a")).toBeNull();
  expect(C.outdent(tree(), "b", { floor: C.floorOf(tree(), "a") })).toBeNull();
  expect(shape(C.outdent(tree(), "c", { floor: C.floorOf(tree(), "a") }).nodes)).toBe("a:0 b:1 c:1 d:1 e:0");
});

test("a promoted node is read-only: no text edit, no indent or outdent; it still folds and deletes", () => {
  const nodes = tree().map((n) => (n.id === "b" || n.id === "c" ? { ...n, promoted: sentMark } : n));
  expect(O.editable(nodes[1])).toBe(false);
  expect(O.editable(nodes[3])).toBe(true);
  expect(O.setText(nodes, "b", "forged")).toBeNull();
  expect(C.indent(nodes, "b")).toBeNull();
  expect(C.outdent(nodes, "b")).toBeNull();
  expect(C.outdent(nodes, "c")).toBeNull();
  expect(C.setCollapsed(nodes, "b", true).nodes[1].collapsed).toBe(true);
  expect(shape(O.remove(nodes, "b").nodes)).toBe("a:0 d:1 e:0");
  expect(O.setText(nodes, "d", "two\nlines ").nodes[3].text).toBe("two lines ");
  expect(O.setText(nodes, "d", "d")).toBeNull();
});

test("remove takes the subtree and lifts a deeper node so depth steps up by at most one", () => {
  expect(shape(O.remove(tree(), "a").nodes)).toBe("e:0");
  expect(shape(O.remove([node("a", 0), node("b", 1), node("c", 2)], "b").nodes)).toBe("a:0");
  expect(shape(O.remove([node("x", 0), node("y", 0), node("z", 1)], "x").nodes)).toBe("y:0 z:1");
  expect(O.remove(tree(), "nope")).toBeNull();
});

test("hoist: visible rows are the root's subtree from depth 0, breadcrumbs walk back up, a gone root drops the hoist", () => {
  const nodes = tree();
  expect(C.visibleRows(nodes, "a").map((r) => r.node.id + ":" + r.depth)).toEqual(["b:0", "c:1", "d:0"]);
  expect(C.visibleRows(nodes, "b").map((r) => r.node.id)).toEqual(["c"]);
  expect(O.breadcrumbs(nodes, "c")).toEqual([{ id: null, label: "Outline" }, { id: "a", label: "a" }, { id: "b", label: "b" }, { id: "c", label: "c" }]);
  expect(O.breadcrumbs(nodes, null)).toEqual([]);
  expect(O.breadcrumbs([node("x", 0, "")], "x").at(-1).label).toBe("Untitled");
  expect(O.breadcrumbs([node("x", 0, "y".repeat(60))], "x").at(-1).label.length).toBe(28);
  expect(O.liveRoot(nodes, "b")).toBe("b");
  expect(O.liveRoot(nodes, "gone")).toBeNull();
  const folded = nodes.map((n) => (n.id === "b" ? { ...n, collapsed: true } : n));
  expect(C.visibleRows(folded).map((r) => r.node.id)).toEqual(["a", "b", "d", "e"]);
});

test("a click on the empty end: a blank root line, or the hoisted node's last child (which opens), never a stack of blanks", () => {
  const top = O.appendNode(tree(), null, "n");
  expect([shape(top.nodes), top.focus]).toEqual(["a:0 b:1 c:2 d:1 e:0 n:0", { id: "n", caret: 0 }]);
  const again = O.appendNode(top.nodes, null, "m");
  expect([again.same, again.nodes, again.focus]).toEqual([true, top.nodes, { id: "n", caret: 0 }]);
  const folded = tree().map((n) => (n.id === "b" ? { ...n, collapsed: true } : n));
  const under = O.appendNode(folded, "b", "n").nodes;
  expect(shape(under)).toBe("a:0 b:1 c:2 n:2 d:1 e:0");
  expect(under[1].collapsed).toBe(false);
  expect(O.appendNode([], null, "n").nodes).toEqual([node("n", 0, "")]);
  expect(C.NODE_ID_RE.test(C.newId(Math.random, Date.now()))).toBe(true);
});

test("a line below a sent node: after its subtree at its depth, the sent node untouched, a blank one already there reused", () => {
  const nodes = [node("a", 0), node("s", 1, "sent", { promoted: sentMark }), node("k", 2, "sent kid", { promoted: sentMark }), node("t", 1, "sent too", { promoted: sentMark })];
  const r = O.insertAfter(nodes, "s", "n");
  expect([shape(r.nodes), r.focus, r.same]).toEqual(["a:0 s:1 k:2 n:1 t:1", { id: "n", caret: 0 }, undefined]);
  expect(r.nodes.filter((x) => x.id !== "n")).toEqual(nodes);
  const again = O.insertAfter(r.nodes, "s", "m");
  expect([again.same, again.nodes, again.focus]).toEqual([true, r.nodes, { id: "n", caret: 0 }]);
  expect(shape(O.insertAfter(r.nodes, "k", "m").nodes)).toBe("a:0 s:1 k:2 m:2 n:1 t:1");
  expect(shape(O.insertAfter([node("s", 0, "sent", { promoted: sentMark })], "s", "n", { floor: 1 }).nodes)).toBe("s:0 n:1");
  expect(O.split(r.nodes, "s", 0, "m")).toEqual(again);
  expect(O.insertAfter(nodes, "gone", "n")).toBeNull();
});

test("Enter (split): mid-line, end of line, end of a line with open children, an empty nested line, the very start", () => {
  const nodes = [node("a", 0, "hello world"), node("b", 1, "kid"), node("c", 0, "solo")];
  const mid = O.split(nodes, "c", 2, "n");
  expect([shape(mid.nodes), mid.nodes.map((n) => n.text), mid.focus]).toEqual(["a:0 b:1 c:0 n:0", ["hello world", "kid", "so", "lo"], { id: "n", caret: 0 }]);
  expect(shape(O.split(nodes, "b", 3, "n").nodes)).toBe("a:0 b:1 n:1 c:0");
  const kid = O.split(nodes, "a", 11, "n");
  expect([shape(kid.nodes), kid.nodes[1].text]).toEqual(["a:0 n:1 b:1 c:0", ""]);
  const folded = nodes.map((n) => (n.id === "a" ? { ...n, collapsed: true } : n));
  expect(shape(O.split(folded, "a", 11, "n").nodes)).toBe("a:0 b:1 n:0 c:0");
  const out = O.split([node("a", 0), node("e", 1, "")], "e", 0, "n");
  expect([shape(out.nodes), out.focus]).toEqual(["a:0 e:0", { id: "e", caret: null }]);
  expect(shape(O.split([node("a", 0), node("e", 1, "")], "e", 0, "n", { floor: 1 }).nodes)).toBe("a:0 e:1 n:1");
  const above = O.split(nodes, "c", 0, "n");
  expect([shape(above.nodes), above.focus]).toEqual(["a:0 b:1 n:0 c:0", { id: "c", caret: 0 }]);
});

test("move, the neighbor walk (sent lines skipped) and dropping an empty line", () => {
  expect(shape(C.move(tree(), "d", -1).nodes)).toBe("a:0 d:1 b:1 c:2 e:0");
  expect(shape(C.move(tree(), "a", 1).nodes)).toBe("e:0 a:0 b:1 c:2 d:1");
  expect(C.move(tree(), "a", -1)).toBeNull();
  const nodes = [node("a", 0), node("s", 0, "sent", { promoted: sentMark }), node("b", 0), node("e", 0, "")];
  expect([O.neighbor(nodes, null, "b", -1), O.neighbor(nodes, null, "a", 1), O.neighbor(nodes, null, "a", -1)]).toEqual(["a", "b", null]);
  expect(O.dropEmpty(nodes, "e")).toEqual({ nodes: nodes.slice(0, 3), focus: { id: "b", caret: "end" } });
  expect(O.dropEmpty([node("e", 0, ""), node("a", 0)], "e").focus).toEqual({ id: "a", caret: 0 });
  expect(O.dropEmpty([node("e", 0, "")], "e")).toEqual({ nodes: [], focus: null });
  expect(O.dropEmpty(nodes, "b")).toBeNull();
  expect(O.dropEmpty([node("e", 0, ""), node("k", 1)], "e")).toBeNull();
});

test("undo / redo: a burst of typing is one step, the caret comes back with the outline, the server's marks stay", () => {
  let h = C.createHistory();
  const v0 = [node("a", 0, "")], v1 = [node("a", 0, "h")], v2 = [node("a", 0, "hi")];
  h = C.record(h, { nodes: v0, focus: { id: "a", caret: 0 } }, { key: "text:a", at: 1000 });
  h = C.record(h, { nodes: v1, focus: { id: "a", caret: 1 } }, { key: "text:a", at: 1500 });
  expect(h.past.length).toBe(1);
  const back = C.undo(h, { nodes: v2.map((n) => ({ ...n, queued: queuedMark })), focus: { id: "a", caret: 2 } });
  expect([back.nodes[0].text, back.nodes[0].queued, back.focus]).toEqual(["", queuedMark, { id: "a", caret: 0 }]);
  const fwd = C.redo(back.history, { nodes: back.nodes, focus: back.focus });
  expect([fwd.nodes[0].text, fwd.focus]).toEqual(["hi", { id: "a", caret: 2 }]);
  expect(C.undo(C.createHistory(), { nodes: v0 })).toBeNull();
});

test("#tmx references: each once, in order, with a live chip from the panel's threads", () => {
  expect(C.threadRefs("see #tmxabc12 and #tmxdef34, again #tmxabc12; not a#tmxzzz99 nor ##tmxyyy11")).toEqual(["tmxabc12", "tmxdef34"]);
  expect(C.threadRefs("no refs")).toEqual([]);
  const threads = [snap("tmxlive1", "LIVE:t1", { terminal_status: "working" }), snap("tmxblk1", "BLOCKED:needs_input"), snap("tmxunv1", "OPEN"), snap("tmxver1", "VERIFIED:abc")];
  expect(O.refChip("K", [snap("K", "LIVE:t2", { terminal_status: "blocked" })])).toMatchObject({ tone: "blocked", label: "Blocked" });
  expect(O.refChips("#tmxlive1 #tmxblk1 #tmxunv1 #tmxver1 #tmxgone1", threads).map((c) => [c.thread, c.tone, c.label])).toEqual([
    ["tmxlive1", "working", "Live"], ["tmxblk1", "blocked", "Blocked"], ["tmxunv1", "unverified", "Unverified"], ["tmxver1", "done", "Verified"], ["tmxgone1", "missing", "Not found"],
  ]);
});

test("queued count: unpromoted queued nodes only", () => {
  expect(O.queuedCount([node("a", 0, "a", { queued: queuedMark }), node("b", 0, "b", { queued: queuedMark, promoted: sentMark }), node("c", 0)])).toBe(1);
  expect(O.queuedCount(null)).toBe(0);
});

test("the server's marks win on a read; local text and structure stay; a save sends no marks", () => {
  const local = [node("a", 0, "mine"), node("b", 0, "draft")];
  const server = [node("a", 0, "theirs", { queued: queuedMark }), node("b", 0, "sent text", { promoted: sentMark, collapsed: true })];
  const out = C.adoptMarks(local, server);
  expect(out.map((n) => [n.text, n.queued?.repo ?? null, n.promoted?.repo ?? null, n.collapsed])).toEqual([["mine", "loomr", null, false], ["sent text", null, "loomr", true]]);
  expect(C.adoptMarks(out, server)).toBe(out);
  expect(C.toSave(out)).toEqual([{ id: "a", text: "mine", depth: 0, collapsed: false }, { id: "b", text: "sent text", depth: 0, collapsed: true }]);
  expect(O.contextCount(tree(), "a")).toBe("1 node + 3 sub-items");
  expect(O.contextCount(tree(), "c")).toBe("1 node");
  expect(O.outlineRepo({ scope: "s", workspace: "w", repos: ["r"] })).toBe("s");
  expect(O.outlineRepo({ scope: null, workspace: "w", repos: ["r"] })).toBe("w");
  expect(O.outlineRepo({ repos: ["r"] })).toBe("r");
  expect(O.outlineRepo({ scope: "", workspace: null, repos: [] })).toBeNull();
  expect(O.outlineRepo({ folder: "E:\\repos\\long-chat\\", home: "C:/Users/me", repos: ["preview-shop"] })).toBe("long-chat");
  expect(O.outlineRepo({ folder: "C:\\Users\\me", home: "C:/Users/me", repos: ["preview-shop"] })).toBeNull();
  expect(O.outlineRepo({ folder: "/w/\u7b14\u8bb0", home: "/me", repos: ["preview-shop"] })).toBeNull();
  expect(C.promoteError("no live lead for repo x", "x")).toBe("No live Lead for x");
});

test("state dir changes: the outlines dir and anything in it (a repo's file, its temp file, the lock), the snooze map, the feed", () => {
  const d = "/h/loomr/.state/";
  expect(O.outlinesDir("/h")).toBe("/h/loomr/.state/outlines");
  expect(O.stateChange([d + "outlines"])).toEqual({ outline: true, snooze: false, feed: false });
  expect(O.stateChange([d + "outlines/alpha.md"])).toEqual({ outline: true, snooze: false, feed: false });
  expect(O.stateChange([d + "outlines/alpha.md.123.abc.tmp", d + "outlines/.lock"])).toEqual({ outline: true, snooze: false, feed: false });
  expect(O.stateChange([d + "snooze.json", d + "loomr.db"])).toEqual({ outline: false, snooze: true, feed: true });
  expect(O.stateChange([d + "outline.md"])).toEqual({ outline: false, snooze: false, feed: true });
});

function fakeServe({ up = true, promote = null } = {}) {
  const state = {
    outlines: { loomr: [node("a", 0, "first"), node("b", 1, "child")] }, reads: [], saves: [], savedTo: [], promotes: [], up,
    get nodes() { return this.outlines.loomr ?? []; }, set nodes(v) { this.outlines.loomr = v; },
  };
  const reply = (status, body) => ({ code: 0, stdout: JSON.stringify(body) + "\n" + status, stderr: "" });
  const repoOk = (r) => typeof r === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(r);
  fake.exec = (cmd, args) => {
    if (cmd !== "curl") {
      if (args[0] !== "outline") return { code: 0, stdout: "[]", stderr: "" };
      const repo = args[args.indexOf("--repo") + 1];
      return { code: 0, stdout: JSON.stringify({ repo, nodes: state.outlines[repo] ?? [], rev: "cli" }), stderr: "" };
    }
    if (!state.up) return { code: 7, stdout: "", stderr: "curl: (7) Failed to connect" };
    const url = new URL(args.at(-1)), body = args.includes("--data-binary") ? JSON.parse(args[args.indexOf("--data-binary") + 1]) : null;
    const repo = body ? body.repo : url.searchParams.get("repo");
    if (!repoOk(repo)) return reply(400, { ok: false, error: "repo must match" });
    const nodes = state.outlines[repo] ?? [];
    if (url.pathname === "/api/outline") { state.reads.push(repo); return reply(200, { ok: true, repo, nodes, rev: "r" }); }
    if (url.pathname === "/api/outline/save") {
      state.saves.push(body.nodes); state.savedTo.push(repo);
      const held = new Map(nodes.map((n) => [n.id, n]));
      state.outlines[repo] = body.nodes.map((n) => { const h = held.get(n.id); return h?.promoted ? { ...n, text: h.text, queued: null, promoted: h.promoted } : { ...n, queued: h?.queued ?? null, promoted: null }; });
      return reply(200, { ok: true, repo, nodes: state.outlines[repo], rev: "r" + state.saves.length });
    }
    if (url.pathname === "/api/outline/promote") {
      state.promotes.push(body);
      if (promote) return promote(body, state, reply);
      const to = body.targetRepo ?? repo, i = nodes.findIndex((n) => n.id === body.nodeId), end = C.subtreeEnd(nodes, i);
      if (body.mode === "now") state.outlines[repo] = nodes.map((n, k) => (k < i || k >= end ? n : { ...n, queued: null, promoted: { ...sentMark, repo: to }, collapsed: k === i ? true : n.collapsed }));
      else if (body.mode === "unpromote") state.outlines[repo] = nodes.map((n) => (n.id === body.nodeId ? { ...n, promoted: null, queued: null } : n));
      else state.outlines[repo] = nodes.map((n) => (n.id === body.nodeId ? { ...n, queued: body.mode === "queue" ? { ...queuedMark, repo: to } : null } : n));
      return reply(200, { ok: true, repo, nodes: state.outlines[repo], rev: "p", node: state.outlines[repo][i], ...(body.mode === "now" ? { delivered: { repo: to, terminal: "t1", via: "lead" } } : {}) });
    }
    return reply(404, { ok: false, error: "not found" });
  };
  return state;
}
const host = (threads = []) => ({ threads, repo: null, toasts: [], opened: [], bin: () => "/h/.local/bin/loomr", workspaceRepo: () => "loomr",
  toast(ok, text) { this.toasts.push([ok, text]); }, toneColor: (t) => "#" + t, openThread(id) { this.opened.push(id); }, empty: (t) => t });
function caretField(f) {
  let r = { start: 0, end: 0 };
  const set = f.set_value;
  return Object.assign(f, {
    set_value: (x) => { set(x); r = { start: x.length, end: x.length }; },
    selected_range: () => ({ ...r }), set_selected_range: (x) => { r = { ...x }; },
    focused: false, focus() { f.focused = true; }, blur() { f.focused = false; },
  });
}
async function openTab(h = host()) {
  const cx = { ...fakeCx(), stop_propagation() {} }, tab = new OutlineTab(h, cx);
  caretField(tab.editInput);
  await cx.settle();
  const editor = () => byId(tab.body(), "oedit-" + tab.editing);
  return {
    tab, cx, h, editor,
    click: async (id) => { const el = byId(tab.body(), id); expect(el).not.toBeNull(); el._h.on_click({}, cx); await cx.settle(); },
    type: async (text, caret = text.length) => { tab.editInput.set_value(text); tab.editInput.set_selected_range({ start: caret, end: caret }); tab.editInput._h.change({}, cx); await cx.settle(); },
    press: async (action) => { if (action === "enter") tab.editInput._h.submit({}, cx); else editor()._h["on_action:" + action]({}, cx); await cx.settle(); },
    pause: async () => { for (const t of cx.timers.splice(0)) t.f(cx); await cx.settle(); },
  };
}

test("the tab reads through loomr serve after the constructor's turn, never in it", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const cx = fakeCx(), tab = new OutlineTab(host(), cx);
  expect(log.exec.length).toBe(0);
  expect(tab.nodes).toBeNull();
  await cx.settle();
  expect(log.exec[0][0]).toBe("curl");
  expect(log.exec[0][1].at(-1)).toBe(O.OUTLINE_BASE + "/api/outline?repo=loomr");
  expect(tab.repo).toBe("loomr");
  expect(tab.nodes.map((n) => n.text)).toEqual(state.nodes.map((n) => n.text));
  expect(tab.readOnly()).toBe(false);
});

test("a save whose answer never comes holds the next one back for a while, not for good", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe(), { cx, tab } = await openTab(), sh = tab.sheet, real = Date.now;
  sh.inflight = new Promise(() => {}); sh.sentAt = real(); sh.dirty = true;
  tab.save(cx); await cx.settle();
  expect([state.saves.length, sh.dirty]).toEqual([0, true]);
  Date.now = () => real() + 46_000;
  try { tab.refresh(cx); await cx.settle(); await cx.settle(); } finally { Date.now = real; }
  expect([state.saves.length, sh.dirty, sh.pending()]).toEqual([1, false, false]);
});

test("with serve down the tab reads through the CLI and turns read-only: no capture, no row controls", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  fakeServe({ up: false });
  const { tab } = await openTab();
  expect(log.exec.map((c) => c[0])).toEqual(["curl", "/h/.local/bin/loomr"]);
  expect(log.exec[1][1]).toEqual(["outline", "read", "--repo", "loomr", "--json"]);
  expect(tab.readOnly()).toBe(true);
  tab.hover = "a";
  const body = tab.body();
  expect(textOf(byId(body, "outline-status"))).toContain("Read-only");
  expect(byId(body, "oin-a")).toBeNull();
  expect(byId(body, "otext-a")._h.on_click).toBeUndefined();
});

test("no capture bar: a click puts the caret in a line, typing lands at once and saves after a pause, Esc keeps it", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const { tab, cx, click, type, press, pause } = await openTab();
  expect([tab.addInput, typeof tab.captureBar, textOf(tab.body())]).toEqual([undefined, "undefined", expect.not.stringContaining("Add an idea")]);
  await click("otext-a");
  expect([tab.editing, tab.editInput.value(), tab.editInput.selected_range(), tab.editInput.focused]).toEqual(["a", "first", { start: 5, end: 5 }, true]);
  expect(byId(tab.body(), "oedit-a")).not.toBeNull();
  await type("first, renamed");
  expect(tab.find("a").text).toBe("first, renamed");
  expect(state.saves.length).toBe(0);
  await pause();
  expect(state.saves.at(-1).map((n) => n.text)).toEqual(["first, renamed", "child"]);
  expect(state.savedTo.at(-1)).toBe("loomr");
  for (const n of state.saves.at(-1)) expect(Object.keys(n).sort()).toEqual(["collapsed", "depth", "id", "text"]);
  await type("first, kept");
  await press(A.escape);
  expect([tab.editing, tab.editInput.focused, state.nodes[0].text]).toEqual([null, false, "first, kept"]);
  await click("otext-b");
  await type("");
  tab.editAt = 0; tab.editInput._h.blur({}, cx); await cx.settle();
  expect([tab.editing, state.nodes[1].text]).toEqual([null, ""]);
  await click("otext-b");
  await type("kid");
  await press(A.escape);
  await click("outline-tail");
  const id = tab.editing;
  await type("third");
  await press(A.escape);
  expect(state.nodes.map((n) => n.text)).toEqual(["first, kept", "kid", "third"]);
  tab.hover = id;
  await click("oin-" + id);
  expect(shape(state.nodes)).toBe("a:0 b:1 " + id + ":1");
  tab.hover = "a";
  await click("odel-a");
  expect(state.nodes).toEqual([]);
});

test("Enter splits at the caret and the caret goes to the new line; Enter on an empty last child steps it out, focus kept", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const { tab, click, type, press, editor } = await openTab();
  await click("otext-b");
  await type("child two", 5);
  await press("enter");
  const two = tab.editing;
  expect(two).not.toBe("b");
  expect([shape(tab.nodes), tab.nodes.map((n) => n.text)]).toEqual(["a:0 b:1 " + two + ":1", ["first", "child", " two"]]);
  expect([tab.editInput.value(), tab.editInput.selected_range(), tab.editInput.focused]).toEqual([" two", { start: 0, end: 0 }, true]);
  expect(state.nodes.map((n) => n.text)).toEqual(["first", "child", " two"]);
  await type(" two", 4);
  await press("enter");
  const blankId = tab.editing;
  expect([shape(tab.nodes), tab.editInput.value(), editor()._a.key_context]).toEqual(["a:0 b:1 " + two + ":1 " + blankId + ":1", "", "Spec01OutlineEmpty"]);
  await press("enter");
  expect([tab.editing, shape(tab.nodes), tab.editInput.focused]).toEqual([blankId, "a:0 b:1 " + two + ":1 " + blankId + ":0", true]);
  await click("otext-a");
  tab.editInput.set_selected_range({ start: 1, end: 4 });
  await press("enter");
  expect([tab.nodes[0].text, tab.nodes[1].text, tab.nodes[1].depth, tab.editing]).toEqual(["f", "t", 1, tab.nodes[1].id]);
});

test("Tab and Shift+Tab nest the line being written, keep its text and caret, and never pass the floor", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const { tab, click, type, press } = await openTab();
  await click("outline-tail");
  const id = tab.editing;
  await type("third", 2);
  await press(A.indent);
  expect([shape(tab.nodes), tab.editing, tab.find(id).text, tab.editInput.selected_range(), tab.editInput.focused]).toEqual(["a:0 b:1 " + id + ":1", id, "third", { start: 2, end: 2 }, true]);
  expect(shape(state.nodes)).toBe("a:0 b:1 " + id + ":1");
  expect(state.nodes[2].text).toBe("third");
  await press(A.indent);
  expect(shape(tab.nodes)).toBe("a:0 b:1 " + id + ":2");
  await press(A.indent);
  expect(shape(tab.nodes)).toBe("a:0 b:1 " + id + ":2");
  tab.editInput.set_selected_range({ start: 1, end: 4 });
  await press(A.outdent);
  expect([shape(tab.nodes), tab.editInput.selected_range()]).toEqual(["a:0 b:1 " + id + ":1", { start: 1, end: 4 }]);
  await press(A.outdent); await press(A.outdent);
  expect(shape(tab.nodes)).toBe("a:0 b:1 " + id + ":0");
  await press(A.escape);
  await click("obullet-a");
  await click("otext-b");
  await press(A.outdent);
  expect(shape(tab.nodes)).toBe("a:0 b:1 " + id + ":0");
});

test("Backspace is bound only on a blank line: there it takes the line away and the caret goes to the end of the line above", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  expect(OUTLINE_KEYS.filter((k) => k.keystroke === "backspace")).toEqual([{ keystroke: "backspace", action: A.drop, context: "Spec01OutlineEmpty > Input" }]);
  for (const [keystroke, action] of [["tab", A.indent], ["shift-tab", A.outdent], ["up", A.up], ["down", A.down], ["alt-up", A.moveUp], ["alt-down", A.moveDown], ["secondary-z", A.undo], ["secondary-shift-z", A.redo], ["escape", A.escape]])
    for (const ctx of ["Spec01OutlineEdit", "Spec01OutlineEmpty"]) expect(OUTLINE_KEYS).toContainEqual({ keystroke, action, context: ctx + " > Input" });
  const { tab, click, type, press, editor } = await openTab();
  await click("outline-tail");
  const id = tab.editing;
  expect(editor()._a.key_context).toBe("Spec01OutlineEmpty");
  await type("x");
  expect(editor()._a.key_context).toBe("Spec01OutlineEdit");
  await type("");
  expect(editor()._a.key_context).toBe("Spec01OutlineEmpty");
  await press(A.drop);
  expect([tab.find(id), tab.editing, tab.editInput.value(), tab.editInput.selected_range(), tab.editInput.focused]).toEqual([null, "b", "child", { start: 5, end: 5 }, true]);
  expect(state.nodes.map((n) => n.id)).toEqual(["a", "b"]);
  await press(A.drop);
  expect([tab.find("b").text, tab.editInput.value(), tab.editInput.selected_range()]).toEqual(["chil", "chil", { start: 4, end: 4 }]);
  await click("otext-a");
  await type("");
  await press(A.drop);
  expect([tab.editing, shape(tab.nodes)]).toEqual(["a", "a:0 b:1"]);
  reset(); fakeServe().nodes = [node("e", 0, ""), node("f", 0, "next")];
  const first = await openTab();
  await first.click("otext-e");
  await first.press(A.drop);
  expect([first.tab.editing, first.tab.editInput.selected_range(), shape(first.tab.nodes)]).toEqual(["f", { start: 0, end: 0 }, "f:0"]);
});

test("Up and Down walk the lines that can be written (sent ones skipped), text kept, caret at the same offset where it fits", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.nodes = [node("a", 0, "first"), node("s", 0, "sent", { promoted: sentMark }), node("b", 0, "second line"), node("c", 0, "x")];
  const { tab, click, type, press } = await openTab();
  await click("otext-b");
  await type("second line!", 3);
  await press(A.up);
  expect([tab.editing, tab.editInput.value(), tab.editInput.selected_range(), tab.find("b").text]).toEqual(["a", "first", { start: 3, end: 3 }, "second line!"]);
  await press(A.down);
  expect([tab.editing, tab.editInput.selected_range()]).toEqual(["b", { start: 3, end: 3 }]);
  await press(A.down);
  expect([tab.editing, tab.editInput.selected_range()]).toEqual(["c", { start: 1, end: 1 }]);
  await press(A.down);
  expect(tab.editing).toBe("c");
  await press(A.up); await press(A.up); await press(A.up);
  expect(tab.editing).toBe("a");
  await click("otext-c");
  await press(A.moveUp);
  expect([shape(tab.nodes), tab.editing]).toEqual(["a:0 s:0 c:0 b:0", "c"]);
  await press(A.moveDown);
  expect(shape(state.nodes)).toBe("a:0 s:0 b:0 c:0");
});

test("Cmd+Z / Cmd+Shift+Z: a burst of typing is one step, the caret comes back with the outline, and each step saves", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const { tab, click, type, press } = await openTab();
  await click("otext-a");
  await type("firs"); await type("fir");
  await press("enter");
  const fresh = tab.editing;
  expect(tab.nodes.map((n) => n.text)).toEqual(["fir", "", "child"]);
  await press(A.undo);
  expect([tab.nodes.map((n) => n.text), tab.editing, tab.editInput.value(), tab.editInput.selected_range()]).toEqual([["fir", "child"], "a", "fir", { start: 3, end: 3 }]);
  expect(state.nodes.map((n) => n.text)).toEqual(["fir", "child"]);
  await press(A.undo);
  expect([tab.nodes.map((n) => n.text), tab.editing, tab.editInput.value()]).toEqual([["first", "child"], "a", "first"]);
  await press(A.undo);
  expect(tab.nodes.map((n) => n.text)).toEqual(["first", "child"]);
  await press(A.redo); await press(A.redo);
  expect([tab.nodes.map((n) => n.text), tab.editing]).toEqual([["fir", "", "child"], fresh]);
  expect(state.nodes.map((n) => n.text)).toEqual(["fir", "", "child"]);
  await type("new");
  await press(A.redo);
  expect(tab.nodes.map((n) => n.text)).toEqual(["fir", "new", "child"]);
});

test("an empty outline is one placeholder line: a click makes it a real line with the caret in it; read-only says so instead", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.nodes = [];
  const { tab, click, type, pause, editor } = await openTab();
  const body = tab.body();
  expect(textOf(byId(body, "outline-new"))).toBe("Write a note…");
  expect(textOf(body)).not.toContain("No ideas yet");
  await click("outline-new");
  const id = tab.editing;
  expect([tab.nodes.length, tab.editInput.focused, editor()._a.key_context, byId(tab.body(), "outline-new")]).toEqual([1, true, "Spec01OutlineEmpty", null]);
  await type("hello");
  await pause();
  expect(state.nodes.map((n) => [n.id, n.text, n.depth])).toEqual([[id, "hello", 0]]);
  await type("");
  await click("outline-tail");
  expect([tab.nodes.length, tab.editing]).toEqual([1, id]);
  reset(); fakeServe({ up: false }).nodes = [];
  const ro = await openTab();
  const roBody = ro.tab.body();
  expect([byId(roBody, "outline-new"), textOf(byId(roBody, "outline-list"))]).toEqual([null, "No ideas yet"]);
  expect(byId(roBody, "outline-tail")._h.on_click).toBeUndefined();
});

test("a list ending on a sent or written line keeps a placeholder below it: a click there, or on the empty end, adds one blank line", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.nodes = [node("s", 0, "sent", { promoted: sentMark }), node("t", 0, "sent too", { promoted: sentMark })];
  const { tab, click, press } = await openTab();
  expect(textOf(byId(tab.body(), "outline-new"))).toBe("Write a note…");
  await click("outline-new");
  const id = tab.editing;
  expect([shape(tab.nodes), tab.editInput.focused, byId(tab.body(), "outline-new")]).toEqual(["s:0 t:0 " + id + ":0", true, null]);
  expect(shape(state.nodes)).toBe("s:0 t:0 " + id + ":0");
  await press(A.escape);
  await click("outline-tail");
  expect([tab.nodes.length, tab.editing]).toEqual([3, id]);
  reset(); fakeServe().nodes = [node("a", 0, "parent"), node("e", 1, "")];
  const nested = await openTab();
  expect(byId(nested.tab.body(), "outline-new")).toBeNull();
  await nested.click("outline-tail");
  expect([nested.tab.nodes.length, nested.tab.editing]).toEqual([2, "e"]);
  reset(); fakeServe();
  const written = await openTab();
  expect(byId(written.tab.body(), "outline-new")).not.toBeNull();
});

test("a click on a sent line's text, or its + button, writes on a new line right below it", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const sent = node("s", 0, "sent", { promoted: sentMark }), later = node("t", 0, "sent too", { promoted: sentMark });
  state.nodes = [sent, later];
  const { tab, click, type, press } = await openTab();
  await click("otext-s");
  const id = tab.editing;
  expect([shape(tab.nodes), tab.editInput.value(), tab.editInput.focused]).toEqual(["s:0 " + id + ":0 t:0", "", true]);
  await press(A.escape);
  tab.hover = "s";
  await click("oadd-s");
  expect([tab.nodes.length, tab.editing]).toEqual([3, id]);
  await type("between");
  await press(A.escape);
  expect(state.nodes.map((n) => n.text)).toEqual(["sent", "between", "sent too"]);
  tab.hover = "t";
  await click("oadd-t");
  expect(shape(state.nodes)).toBe("s:0 " + id + ":0 t:0 " + tab.editing + ":0");
  expect([tab.find("s"), tab.find("t")]).toEqual([sent, later]);
  reset(); fakeServe({ up: false }).nodes = [sent];
  const ro = await openTab();
  ro.tab.hover = "s";
  const body = ro.tab.body();
  expect([byId(body, "oadd-s"), byId(body, "otext-s")._h.on_click]).toEqual([null, undefined]);
});

test("Send now strikes the item only from the server's answer; a failed send leaves no strikethrough and says why", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  let fail = true;
  const state = fakeServe({ promote: (body, st, reply) => (fail ? reply(409, { ok: false, error: "no live lead for repo loomr" }) : null) });
  const { tab, h, click } = await openTab(host([snap("tmxx1", "OPEN", { repo: "loomr" }), snap("tmxx2", "OPEN", { repo: "web" })]));
  tab.hover = "b";
  await click("osendkey-b");
  expect(tab.send).toEqual({ id: "b", repo: "loomr", withParents: true, busy: null, error: null });
  const drawer = byId(tab.body(), "osend-b");
  expect(textOf(drawer)).toContain("Include parent context");
  expect(textOf(drawer)).toContain("1 node");
  await click("osend-repo-web");
  await click("osend-parents");
  expect([tab.send.repo, tab.send.withParents]).toEqual(["web", false]);
  await click("osend-now");
  expect(state.promotes.at(-1)).toEqual({ repo: "loomr", nodeId: "b", targetRepo: "web", includeAncestors: false, mode: "now" });
  expect(tab.find("b").promoted).toBeNull();
  expect(tab.send.error).toBe("No live Lead for web");
  expect(h.toasts.at(-1)).toEqual([false, "No live Lead for web"]);
  fail = false;
  state.promotes.length = 0;
  const ok = fakeServe();
  ok.nodes = state.nodes;
  await click("osend-now");
  expect(ok.promotes.at(-1).mode).toBe("now");
  expect(tab.find("b").promoted.repo).toBe("web");
  expect(tab.send).toBeNull();
  const body = tab.body(), text = byId(body, "otext-b");
  expect("line_through" in text._a).toBe(true);
  expect([textOf(byId(body, "osent-b")), Boolean(byId(body, "ounsent-b"))]).toEqual(["Sent · web ×", true]);
  tab.hover = "b";
  const hot = tab.body();
  expect([byId(hot, "oin-b"), byId(hot, "oout-b"), byId(hot, "osendkey-b")]).toEqual([null, null, null]);
  expect(byId(hot, "odel-b")).not.toBeNull();
});

test("Queue for idle shows a Queued pill with a one-click cancel, and the count follows", async () => {
  reset(); Object.assign(INK, SKINS.spec01);
  const state = fakeServe();
  const { tab, click } = await openTab();
  tab.hover = "a";
  await click("osendkey-a");
  expect(tab.send.withParents).toBe(false);
  expect(textOf(byId(tab.body(), "osend-a"))).not.toContain("Include parent context");
  await click("osend-queue");
  expect(state.promotes.at(-1)).toMatchObject({ repo: "loomr", nodeId: "a", targetRepo: "loomr", mode: "queue" });
  expect(tab.queued()).toBe(1);
  expect(textOf(byId(tab.body(), "oqueued-a"))).toContain("Queued · loomr");
  await click("ocancel-a");
  expect(state.promotes.at(-1)).toMatchObject({ repo: "loomr", nodeId: "a", targetRepo: "loomr", mode: "cancel_queue" });
  expect(tab.queued()).toBe(0);
});

test("a Sent pill has a one-click × that unmarks that line alone: it is writable again, its sent children stay struck; read-only offers none", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.nodes = [node("a", 0, "parent", { promoted: sentMark }), node("b", 1, "kid", { promoted: sentMark }), node("c", 0, "plain")];
  const { tab, cx, h, click, type, pause } = await openTab();
  expect([byId(tab.body(), "ounsent-c"), textOf(byId(tab.body(), "osent-a"))]).toEqual([null, "Sent · loomr ×"]);
  await click("ounsent-a");
  expect(state.promotes.at(-1)).toMatchObject({ repo: "loomr", nodeId: "a", targetRepo: "loomr", mode: "unpromote" });
  expect([tab.find("a").promoted, tab.find("b").promoted]).toEqual([null, sentMark]);
  expect(h.toasts.at(-1)).toEqual([true, "Unmarked · parent"]);
  const body = tab.body();
  expect([byId(body, "osent-a"), byId(body, "ounsent-a"), "line_through" in byId(body, "otext-a")._a]).toEqual([null, null, false]);
  expect(byId(body, "ounsent-b")).not.toBeNull();
  tab.hover = "a";
  expect(byId(tab.body(), "osendkey-a")).not.toBeNull();
  await click("otext-a");
  expect(tab.editing).toBe("a");
  await type("parent, again");
  await pause();
  expect(state.nodes.map((n) => [n.id, n.text, Boolean(n.promoted)])).toEqual([["a", "parent, again", false], ["b", "kid", true], ["c", "plain", false]]);
  const calls = state.promotes.length;
  tab.promote("a", "unpromote", cx);
  await cx.settle();
  expect(state.promotes.length).toBe(calls);
  reset(); fakeServe({ up: false }).nodes = [node("s", 0, "sent", { promoted: sentMark })];
  const ro = await openTab();
  expect([textOf(byId(ro.tab.body(), "osent-s")), byId(ro.tab.body(), "ounsent-s")]).toEqual(["Sent · loomr", null]);
});

test("hoist: a bullet focuses its subtree, the breadcrumb jumps back, a click on the empty end writes under the root", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  const { tab, click, type, press } = await openTab();
  await click("obullet-a");
  expect(tab.root).toBe("a");
  expect(byId(tab.body(), "orow-a")).toBeNull();
  expect(textOf(byId(tab.body(), "outline-crumbs"))).toBe("Outline › first");
  await click("outline-tail");
  await type("under a");
  await press(A.escape);
  expect(shape(state.nodes).split(" ").slice(0, 2)).toEqual(["a:0", "b:1"]);
  expect(state.nodes.at(-1)).toMatchObject({ text: "under a", depth: 1 });
  await click("crumb-top");
  expect(tab.root).toBeNull();
});

test("one outline per workspace: a switch keeps the line being written in the outline it left, reads the new one, and Send defaults to it", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.outlines.beta = [node("x", 0, "beta's own")];
  const h = host([snap("tmxx1", "OPEN", { repo: "loomr" }), snap("tmxx2", "OPEN", { repo: "beta" })]);
  const { tab, cx, click } = await openTab(h);
  expect([tab.repo, tab.nodes.map((n) => n.text)]).toEqual(["loomr", ["first", "child"]]);
  expect(textOf(byId(tab.body(), "outline-repo"))).toBe("Outline · loomr");
  expect(tab.follow(cx)).toBe(false);
  await click("otext-a");
  tab.editInput.set_value("first, finished in time");
  tab.hover = "b";
  h.repo = "beta";
  expect(tab.follow(cx)).toBe(true);
  await cx.settle();
  expect([tab.repo, tab.editing, tab.hover, tab.send]).toEqual(["beta", null, null, null]);
  expect(state.outlines.loomr[0].text).toBe("first, finished in time");
  expect(state.savedTo).toEqual(["loomr"]);
  expect(state.reads.at(-1)).toBe("beta");
  expect(tab.nodes.map((n) => n.text)).toEqual(["beta's own"]);
  expect(textOf(byId(tab.body(), "outline-repo"))).toBe("Outline · beta");
  expect(byId(tab.body(), "otext-a")).toBeNull();
  await click("outline-tail");
  tab.editInput.set_value("beta idea"); tab.editInput._h.change({}, cx);
  await click("obullet-x"); await click("crumb-top");
  expect([state.savedTo.at(-1), state.outlines.beta.map((n) => n.text), state.outlines.loomr.map((n) => n.text)]).toEqual(["beta", ["beta's own", "beta idea"], ["first, finished in time", "child"]]);
  tab.hover = "x";
  await click("osendkey-x");
  expect(tab.send.repo).toBe("beta");
  expect(tab.repos()).toEqual(["beta", "loomr"]);
  await click("osend-queue");
  expect(state.promotes.at(-1)).toMatchObject({ repo: "beta", nodeId: "x", targetRepo: "beta", mode: "queue" });
  const reads = state.reads.length;
  h.repo = null;
  expect(tab.follow(cx)).toBe(true);
  expect(tab.nodes.map((n) => n.text)).toEqual(["first, finished in time", "child"]);
  await cx.settle();
  expect(state.reads.length).toBe(reads + 1);
  expect(tab.queued()).toBe(0);
  h.workspaceRepo = () => null; h.threads = [];
  expect(tab.follow(cx)).toBe(true);
  await cx.settle();
  expect([tab.repo, tab.nodes]).toEqual([null, null]);
  const body = tab.body();
  expect(byId(body, "outline-repo")).toBeNull();
  expect(textOf(body)).toContain("No workspace yet");
});

test("a save still on its way when the tab switches lands in the outline it came from", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe(), serveExec = fake.exec;
  state.outlines.beta = [node("x", 0, "beta's own")];
  let letGo = null;
  fake.exec = (cmd, args) => (cmd === "curl" && args.at(-1).endsWith("/api/outline/save") && !letGo ? new Promise((r) => (letGo = () => r(serveExec(cmd, args)))) : serveExec(cmd, args));
  const h = host();
  const { tab, cx, click, type } = await openTab(h);
  await click("outline-tail");
  await type("late");
  h.workspaceRepo = () => "beta";
  tab.follow(cx);
  await new Promise((r) => setTimeout(r, 0));
  letGo();
  await cx.settle();
  expect(state.outlines.loomr.map((n) => n.text)).toEqual(["first", "child", "late"]);
  expect([tab.repo, tab.nodes.map((n) => n.text)]).toEqual(["beta", ["beta's own"]]);
  h.workspaceRepo = () => "loomr";
  tab.follow(cx);
  expect(tab.nodes.map((n) => n.text)).toEqual(["first", "child", "late"]);
  expect(tab.pending()).toBe(false);
});

test("a #tmx chip shows the thread's live state and opens it", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.nodes = [node("a", 0, "follow #tmxlive1 and #tmxgone9")];
  const { tab, h, click } = await openTab(host([snap("tmxlive1", "LIVE:t1", { terminal_status: "working" })]));
  const chip = byId(tab.body(), "oref-tmxlive1");
  expect(textOf(chip)).toBe("tmxlive1 Live");
  expect(byId(tab.body(), "oref-tmxgone9")._h.on_click).toBeUndefined();
  await click("oref-tmxlive1");
  expect(h.opened).toEqual(["tmxlive1"]);
});

test("the header reads Inbox | Threads | Outline on every skin, Outline with the queued count, and the Outline tab draws", async () => {
  for (const name of Object.keys(SKINS)) {
    reset();
    fake.props = { skin: name };
    const state = fakeServe();
    state.nodes = [node("a", 0, "queued one", { queued: queuedMark }), node("b", 0)];
    const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Spec01Panel();
    panel.init({}, cx);
    panel.repo = "loomr";
    await cx.settle();
    const view = panel.render();
    expect([byId(view, "ptab-pending"), byId(view, "ptab-stream"), byId(view, "ptab-outline")].every(Boolean)).toBe(true);
    expect(textOf(byId(view, "ptab-outline"))).toMatch(/Outline.*1/);
    byId(view, "ptab-outline")._h.on_click({}, cx);
    expect(panel.tab).toBe("outline");
    expect(byId(panel.render(), "outline-pane")).not.toBeNull();
  }
});

test("the panel's Outline follows its scope: a picked project switches at once, a scope set elsewhere on the next tick", async () => {
  reset(); Object.assign(INK, SKINS["linear-light"]);
  const state = fakeServe();
  state.outlines.beta = [node("x", 0, "beta's own")];
  const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Spec01Panel();
  panel.init({}, cx);
  panel.repo = "loomr"; panel.tab = "outline";
  await cx.settle();
  expect([panel.outliner.repo, state.reads.at(-1)]).toEqual(["loomr", "loomr"]);
  expect(textOf(byId(panel.render(), "outline-repo"))).toBe("Outline · loomr");
  panel.pickScope("beta", cx);
  expect(panel.outliner.repo).toBe("beta");
  await cx.settle();
  expect(state.reads.at(-1)).toBe("beta");
  const view = panel.render();
  expect(textOf(byId(view, "outline-repo"))).toBe("Outline · beta");
  expect(textOf(byId(view, "outline-list"))).toContain("beta's own");
  expect(textOf(byId(view, "outline-list"))).not.toContain("first");
  panel.repo = "loomr";
  panel.tick(cx);
  await cx.settle();
  expect([panel.outliner.repo, panel.outliner.nodes.map((n) => n.text)]).toEqual(["loomr", ["first", "child"]]);
});

test("a #tmx chip click opens Threads with the thread unfolded, or the Inbox for a blocked one", async () => {
  reset();
  fakeServe();
  const cx = { ...fakeCx(), stop_propagation() {} }, panel = new Spec01Panel();
  panel.init({}, cx);
  await cx.settle();
  panel.threads = [snap("tmxv1", "VERIFIED:abc", { repo: "other" }), snap("tmxb1", "BLOCKED:needs_input")];
  panel.repo = "loomr"; panel.tab = "outline";
  panel.openThread("tmxv1", cx);
  expect([panel.tab, panel.repo, panel.openSections.has("verified"), panel.unfolded.has("tmxv1"), panel.expanded.has("tmxv1")]).toEqual(["stream", null, true, true, true]);
  panel.tab = "outline";
  panel.openThread("tmxb1", cx);
  expect(panel.tab).toBe("pending");
});

const realExec = async (cmd, args = []) => {
  const p = Bun.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
};
test("against a real loomr serve, per repo: read, save (marks kept), queue, cancel, a refused send and a sent one; beta's outline never sees alpha's", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec01-outline-serve-")), file = join(dir, "loomr.db");
  const sentTo = [], chat = { watch() {}, send: null };
  const hcExec = async () => ({ code: 0, stdout: "[]", stderr: "" });
  const s = serve({ port: 0, env: { FEED_FILE: file, FEED_AUTHOR: "t", LOOM_NO_NOTIFY: "1" }, exec: hcExec, chat, nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0 });
  const base = "http://127.0.0.1:" + s.port, opt = { base };
  try {
    expect(await O.readOutlineVia(realExec, "/nonexistent/loomr", "alpha", opt)).toEqual({ ok: true, nodes: [], rev: "0", via: "serve" });
    expect(await O.readOutlineVia(realExec, "/nonexistent/loomr", "../etc", opt)).toMatchObject({ ok: false });
    expect(await O.saveOutlineVia(realExec, "a/b", [node("p", 0, "x")], opt)).toMatchObject({ ok: false, down: false });
    const saved = await O.saveOutlineVia(realExec, "alpha", [node("p", 0, "parent"), node("k", 1, "kid #tmxabc12")], opt);
    expect(saved.ok).toBe(true);
    expect(saved.nodes.map((n) => [n.id, n.depth, n.text])).toEqual([["p", 0, "parent"], ["k", 1, "kid #tmxabc12"]]);
    const beta = await O.saveOutlineVia(realExec, "beta", [node("x", 0, "beta's own")], opt);
    expect(beta.nodes.map((n) => n.text)).toEqual(["beta's own"]);
    expect(existsSync(join(dir, "outlines", "alpha.md")) && existsSync(join(dir, "outlines", "beta.md"))).toBe(true);
    expect((await O.readOutlineVia(realExec, "/nonexistent/loomr", "alpha", opt)).nodes.map((n) => n.text)).toEqual(["parent", "kid #tmxabc12"]);
    const q = await O.promoteVia(realExec, { repo: "alpha", nodeId: "k", mode: "queue" }, opt);
    expect([q.ok, q.nodes[1].queued?.repo]).toEqual([true, "alpha"]);
    expect(await O.promoteVia(realExec, { repo: "beta", nodeId: "k", mode: "queue" }, opt)).toMatchObject({ ok: false, down: false });
    const again = await O.saveOutlineVia(realExec, "alpha", [node("p", 0, "parent"), node("k", 1, "kid, renamed")], opt);
    expect([again.nodes[1].text, again.nodes[1].queued?.repo]).toEqual(["kid, renamed", "alpha"]);
    const c = await O.promoteVia(realExec, { repo: "alpha", nodeId: "k", mode: "cancel_queue" }, opt);
    expect(c.nodes[1].queued).toBeNull();
    const refused = await O.promoteVia(realExec, { repo: "alpha", nodeId: "k", mode: "now" }, opt);
    expect(refused).toMatchObject({ ok: false, down: false });
    expect(C.promoteError(refused.error, "alpha")).toBe("No live Lead for alpha");
    expect((await O.readOutlineVia(realExec, "/nonexistent/loomr", "alpha", opt)).nodes[1].promoted).toBeNull();
    chat.send = async (repo, text) => { sentTo.push([repo, text]); };
    const sent = await O.promoteVia(realExec, { repo: "alpha", nodeId: "k", targetRepo: "beta", includeAncestors: true, mode: "now" }, opt);
    expect(sent.ok).toBe(true);
    expect(sent.nodes[1].promoted).toMatchObject({ repo: "beta", mode: "now" });
    expect(sentTo.map(([r]) => r)).toEqual(["beta"]);
    expect(sentTo[0][1]).toContain("Under: parent");
    expect((await O.readOutlineVia(realExec, "/nonexistent/loomr", "beta", opt)).nodes.map((n) => [n.text, n.promoted])).toEqual([["beta's own", null]]);
    const forged = await O.saveOutlineVia(realExec, "alpha", [node("p", 0, "parent"), node("k", 1, "forged")], opt);
    expect([forged.nodes[1].text, Boolean(forged.nodes[1].promoted)]).toEqual(["kid, renamed", true]);
    const un = await O.promoteVia(realExec, { repo: "alpha", nodeId: "k", mode: "unpromote" }, opt);
    expect([un.ok, un.nodes[1].promoted, sentTo.length]).toEqual([true, null, 1]);
    expect((await O.promoteVia(realExec, { repo: "alpha", nodeId: "k", mode: "unpromote" }, opt)).ok).toBe(true);
    const rewritten = await O.saveOutlineVia(realExec, "alpha", [node("p", 0, "parent"), node("k", 1, "kid, unmarked")], opt);
    expect([rewritten.nodes[1].text, rewritten.nodes[1].promoted]).toEqual(["kid, unmarked", null]);
  } finally {
    s.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
  const down = await O.readOutlineVia(realExec, "/nonexistent/loomr", "alpha", { base: "http://127.0.0.1:9" });
  expect(down.ok).toBe(false);
});

const herdrApp = Bun.which("herdr-app");
test.skipIf(!herdrApp)("herdr-app check materializes the Outline tab across the clean/dark/light/spec01 skins", async () => {
  const root = new URL("../", import.meta.url).pathname;
  const dir = await mkdtemp(join(tmpdir(), "spec01-outline-check-"));
  try {
    const harnessDir = join(dir, "harness"), panelDir = join(harnessDir, "panel");
    stageMod(root, "spec01-panel", panelDir);
    writeFileSync(join(harnessDir, "main.js"), `
import { View } from "gpui-kit";
import { v_flex } from "gpui-base";
import Spec01Panel from "./panel/main.js";
import { OUTLINE_KEYS } from "./panel/outline-tab.js";
import { INK } from "./panel/kit/tokens.js";
import { SKINS, inkOf } from "./panel/kit/skins.js";
import { skin } from "./skin.js";
const flock = { theme: { light: "flockbook-light", dark: "flockbook" } };
const fbLight = { background: "#ffffff", canvas: "#fafafa", chrome: "#ffffff", raised: "#f4f4f4", hover: "#efefef", selected: "#e9e9e9", border: "#d6d6d6", foreground: "#111111", muted: "#6b6b6b", dim: "#a3a3a3", accent: "#111111", working: "#6b6b6b", done: "#111111", blocked: "#111111" };
const fbDark = { background: "#202020", canvas: "#202020", chrome: "#1c1c1c", raised: "#262626", hover: "#2e2e2e", selected: "#383838", border: "#363636", foreground: "#ededed", muted: "#9a9a9a", dim: "#707070", accent: "#ededed", working: "#9a9a9a", done: "#ededed", blocked: "#ededed" };
const now = new Date().toISOString();
const sent = { repo: "loomr", terminal: "t1", sentAt: now, mode: "now" }, queued = { repo: "loomr", queuedAt: now, includeAncestors: true };
const n = (id, depth, text, more = {}) => ({ id, text, depth, collapsed: false, queued: null, promoted: null, ...more });
const nodes = [
  n("a", 0, "Ship the desktop Outline tab with a long line that wraps across the narrow right panel to check line height"),
  n("b", 1, "Track #tmxlive1 and #tmxblk1 and #tmxgone9"),
  n("c", 2, "Queued for the idle pull", { queued }),
  n("d", 1, "Already handed to the Lead", { promoted: sent, collapsed: false }),
  n("e", 2, "A sent child", { promoted: sent }),
  n("f", 0, "Folded parent", { collapsed: true }),
  n("g", 1, "hidden child"),
  n("h", 0, ""),
];
const th = (thread, status, extra = {}) => ({ thread, status, repo: "loomr", title: thread, updated: now, events: 1, terminal: null, needs: [], needs_open: [], children: [], parent_thread: null, verified: false, retired: null, artifacts: [], ...extra });
const threads = [th("tmxlive1", "LIVE:t1", { terminal: "t1", terminal_status: "working" }), th("tmxblk1", "BLOCKED:needs_input", { blocked_kind: "needs_input" }), th("tmxv1", "VERIFIED:abc", { verified: true })];
export default class Harness extends View {
  init(props, cx) {
    this.panel = new Spec01Panel();
    this.panel.init(props, cx);
    Object.assign(this.panel, { loaded: true, threads, repo: "loomr", tab: "outline" });
    this.panel.outliner.follow(cx);
    Object.assign(this.panel.outliner, { nodes, via: "serve", hover: "b", send: { id: "b", repo: "loomr", withParents: true, busy: null, error: "No live Lead for loomr" } });
    // The keymap takes every outline chord (bind_keys validates the whole list or installs none of it).
    const bound = cx.bind_keys(OUTLINE_KEYS);
    if (bound !== OUTLINE_KEYS.length) throw new Error("outline keys bound: " + bound + " of " + OUTLINE_KEYS.length);
    this.panel.outliner.editInput.set_value("Ship the desktop Outline tab");
  }
  render() {
    const out = v_flex(), o = this.panel.outliner;
    for (const s of [inkOf(flock, "linear-light", fbLight), inkOf(flock, "linear-light", fbDark), SKINS["linear-light"], SKINS["linear-dark"], SKINS.spec01].slice(skin, skin + 1)) {
      Object.assign(INK, s);
      // A line being written (its field and key context) beside the Send drawer, then hoisted, read-only, unsaved, empty.
      o.root = null; o.saveError = null; o.via = "serve"; o.editing = "a";
      out.child(this.panel.body(Date.now(), threads));
      o.editing = null; o.root = "a"; o.hover = "d";
      out.child(this.panel.body(Date.now(), threads));
      o.root = null; o.via = "cli"; o.hover = "c";
      out.child(this.panel.body(Date.now(), threads));
      o.via = "serve"; o.saveError = "Not saved · loomr serve is not reachable"; o.hover = "b";
      const send = o.send;
      o.nodes = []; o.send = null;
      out.child(this.panel.body(Date.now(), threads));
      o.nodes = nodes; o.send = send;
    }
    return out;
  }
}
`);
    for (let skin = 0; skin < 5; skin++) {
      writeFileSync(join(harnessDir, "skin.js"), "export const skin = " + skin + ";\n");
      const full = Bun.spawnSync([herdrApp, "check", harnessDir], { stdout: "pipe", stderr: "pipe" });
      expect(["skin " + skin, full.exitCode, full.stdout.toString() + full.stderr.toString()]).toEqual(["skin " + skin, 0, expect.any(String)]);
    }
    const direct = Bun.spawnSync([herdrApp, "check", panelDir], { stdout: "pipe", stderr: "pipe" });
    expect([direct.exitCode, direct.stdout.toString() + direct.stderr.toString()]).toEqual([0, expect.any(String)]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
