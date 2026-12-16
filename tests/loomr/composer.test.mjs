import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { Composer, tagsFor, quoted, withFiles, slashQuery, slashToken, matchCommands, screenNote, argItems, matchArgs } from "../../mods/loomr/composer.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { forgetCommands } from "../../mods/loomr/sidecar.js";

const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (command) => ({ type: "header", protocol: 1, sidecar: "0.1.0", command });
const end = { type: "end", ok: true };
const statusLine = { type: "status", agent: "claude", source: "statusline", tags: [
  { kind: "model", text: "Opus 5.5", warn: false }, { kind: "effort", text: "high", warn: false },
  { kind: "context", text: "ctx 84%", percent: 84, warn: true }, { kind: "cost", text: "$0.42 est.", warn: false }] };

const THEME = new Proxy({}, { get: (_t, k) => `#${k}` });
// The newest receipt of t1 and what its line under the bubble says.
const lastReceipt = (c) => c.receiptsOf("t1").at(-1);
const receiptLine = (c) => { const r = lastReceipt(c); return r ? textOf(byId(c.receiptsView("t1", THEME, 800), `receipt-state-${r.id}`)) : ""; };

let sent;
beforeEach(() => {
  reset(); sent = [];
  fake.spaces = [space()];
  fake.agents = [agent("t1", "idle", { tab_name: "api" }), agent("t2", "idle")];
  fake.panes = [{ terminal: "t1", cwd: "/home/test/w/app", branch: "feat/login", status: "idle" }];
  fake.exec = (cmd, args) => {
    if (args[0] === "status") return jl(header("status"), statusLine, end);
    if (args[0] === "send") { sent.push(args); return jl(header("send"), { type: "done", result: fake.sendResult ?? "sent", message: fake.sendMessage ?? null }, end); }
    return jl(header(args[0]), end);
  };
});

test("files are named in the text, quoted when needed", () => {
  assert.equal(quoted("/tmp/a.png"), "/tmp/a.png");
  assert.equal(quoted("/tmp/my shot.png"), "'/tmp/my shot.png'");
  assert.equal(quoted("/tmp/it's.png"), "'/tmp/it'\\''s.png'");
  assert.equal(withFiles("", ["/tmp/a b"]), "'/tmp/a b'");
  assert.equal(withFiles("look", []), "look");
});

test("tags: the sidecar's model, effort and context, nothing else", () => {
  const tags = tagsFor(fake.agents[0], statusLine);
  assert.deepEqual(tags, [{ kind: "model", text: "Opus 5.5", warn: false }, { kind: "effort", text: "high", warn: false }, { kind: "context", text: "ctx 84%", warn: true }]);
  const more = { tags: [...statusLine.tags, { kind: "own", text: "Opus 5.5 · high" }, { kind: "cwd", text: "app" }, { kind: "branch", text: "main" }, { kind: "agent", text: "api" }, { kind: "model", text: "high" }, { kind: "model", text: "" }] };
  assert.deepEqual(tagsFor(fake.agents[0], more), tags, "no folder, branch, agent or cost, and a text shows once");
  assert.deepEqual(tagsFor(fake.agents[1], null), []);
  assert.deepEqual(tagsFor(null, statusLine), []);
});

test("no tags: no empty row; the branch by the send button is read from the pane, with or without them", async () => {
  const cx = fakeCx(), c = new Composer(cx);
  const draw = (a) => c.render(a, THEME);
  c.box(fake.agents[0]); c.box(fake.agents[1]);
  assert.equal(byId(draw(fake.agents[0]), "tags"), null, "before the sidecar has answered");
  assert.equal(textOf(byId(draw(fake.agents[0]), "branch")), "feat/login");
  await c.pollStatus(cx);
  assert.equal(byId(draw(fake.agents[0]), "tags").kids.length, 3);
  assert.equal(textOf(byId(draw(fake.agents[0]), "branch")), "feat/login");
  assert.equal(byId(draw(fake.agents[1]), "branch"), null, "a pane with no branch names none");
});

test("status is read for the shown agent and drawn as tags", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[0]);
  await c.pollStatus(cx);
  const el = c.render(fake.agents[0], new Proxy({}, { get: (_t, k) => `#${k}` }));
  assert.match(textOf(byId(el, "tags")), /^Opus 5\.5 high ctx 84%$/);
  assert.deepEqual(log.exec[0][1].slice(0, 3), ["status", "--terminal", "t1"]);
});

test("Enter sends the text and files through the sidecar, then empties the box", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  b.input.set_value("Fix it\n"); c.addFiles(["/tmp/a.png", "/tmp/a.png", "/tmp/b.txt"], cx);
  b.input._h.submit({}, cx); await cx.settle();
  assert.deepEqual(sent[0], ["send", "--terminal", "t1", "--text", "Fix it /tmp/a.png /tmp/b.txt", "--file", "/tmp/a.png", "--file", "/tmp/b.txt", "--cache", "/home/test/.config/herdr-app/flockbook/cache.json", "--home", "/home/test/.config/herdr-app"]);
  assert.equal(b.input.value(), ""); assert.deepEqual(b.files, []);
});

test("a blank box sends nothing; a failed send keeps its receipt with the reason, Retry and ×; the box stays empty", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  b.input.set_value("  \n"); await c.submit(cx);
  assert.equal(sent.length, 0); assert.deepEqual(c.receiptsOf("t1"), []);
  const failed = async (text, result, message, reason, acts = /Retry ×$/) => {
    fake.sendResult = result; fake.sendMessage = message;
    b.input.set_value(text); await c.submit(cx);
    assert.equal(b.input.value(), "", `${result}: the text is in the receipt, not back in the box`);
    const r = lastReceipt(c);
    assert.deepEqual([r.text, r.state], [text, "failed"]);
    assert.match(receiptLine(c), reason);
    assert.match(receiptLine(c), acts);
    assert.equal(byId(c.render(fake.agents[0], THEME), "send-note"), null, "the reason is on the receipt");
  };
  await failed("hello", "failed", "The agent's terminal is gone.", /terminal is gone/);
  // Another agent in the pane: not sent either.
  await failed("again", "changed", "another agent is in this pane now; nothing was sent", /Another agent is in this pane now/);
  // An agent Flockbook cannot tell apart: the sidecar's reason as it is.
  await failed("third", "no-identity", "Flockbook cannot tell this agent from another program in this terminal, so it sends nothing. Use the terminal.", /cannot tell this agent/);
  // Text already in the agent's own box: no Retry, which could only fail again (box-recover.test.mjs).
  await failed("/status", "box_not_empty", "The agent's box has text in it. Clear it in the terminal first. Nothing was sent.", /already has text in it/, /Clear and resend Open terminal ×$/);
  assert.equal(c.receiptsOf("t1").length, 4, "no failed message vanishes");
  fake.sendResult = undefined; fake.sendMessage = undefined;
});

test("multiline send: one sidecar send, the mod never presses Enter; sent / unconfirmed / unsubmitted keep the box empty", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  const msg = "line one\nline two\nline three";
  // Anything but the one send: an Enter or keys from the mod would go to the agent as a second submit.
  const extra = () => log.exec.filter(([, args]) => args[0] !== "send" && args[0] !== "status" && args[0] !== "version" && args[0] !== "commands");
  const keysCalls = () => log.exec.filter(([cmd, args]) => cmd === "hc" || args.includes("keys") || args.includes("enter"));
  for (const [result, message, shown] of [
    ["sent", null, "Sent"],
    ["unconfirmed", "no answer in time; the text may still arrive", "Waiting for agent…"],
    ["unsubmitted", "The text is in the agent's box but did not go. Press Enter in the terminal.", "Press Enter in the terminal"],
  ]) {
    sent.length = 0; log.exec.length = 0;
    fake.sendResult = result; fake.sendMessage = message;
    b.input.set_value(msg + "\n"); b.input._h.submit({}, cx); await cx.settle();
    assert.equal(sent.length, 1, `${result}: exactly one send`);
    assert.equal(sent[0][4], msg, `${result}: the lines go as one text, newlines kept`);
    assert.deepEqual(keysCalls(), [], `${result}: no Enter or keys from the mod`);
    assert.deepEqual(extra(), [], `${result}: nothing else after the send`);
    assert.equal(b.input.value(), "", `${result}: the text went out; the box stays empty (a retry would type it twice)`);
    assert.ok(receiptLine(c).includes(shown), `${result}: receipt ${receiptLine(c)}`);
    assert.equal(byId(c.render(fake.agents[0], THEME), "send-note"), null);
    // Waiting longer brings no late Enter either.
    await cx.settle(); assert.equal(sent.length, 1); assert.deepEqual(keysCalls(), []);
  }
  // unsubmitted is a warning, unconfirmed is not.
  fake.sendResult = "unsubmitted"; fake.sendMessage = null;
  b.input.set_value("x\ny\n"); b.input._h.submit({}, cx); await cx.settle();
  assert.equal(lastReceipt(c).state, "unsubmitted");
  assert.match(receiptLine(c), /Press Enter in the terminal.*Clear and resend Open terminal ×$/, "the default text when the helper gave none");
  fake.sendResult = undefined; fake.sendMessage = undefined;
});

test("each agent keeps its own draft", () => {
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[0]).input.set_value("for api");
  c.box(fake.agents[1]).input.set_value("for t2");
  assert.equal(c.box(fake.agents[0]).input.value(), "for api");
});

test("the chat keeps its input's height in shared(), for the Resources window's bottom", async () => {
  fake.exec = (cmd, args) => args[0] === "feed"
    ? jl(header("feed"), { type: "log", agent: "claude", path: "/l.jsonl", start: 0, size: 1, cursor: "c" }, { type: "splice", at: 0, count: 1 }, { type: "row", id: "u1", k: "user", text: "hi" }, end)
    : jl(header(args[0]), end);
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle();
  const find = (el) => (el?.kids ?? []).some((k) => k?._a?.id === "composer") ? el : (el?.kids ?? []).map(find).find(Boolean);
  const wrap = find(v.render(cx));
  assert.ok(wrap?._h.on_size_change, "the input's box is measured");
  wrap._h.on_size_change({ width: 800, height: 151.6 });
  assert.equal(fake.shared["loomr.input.height"], 152);
});

test("the chat shows the composer, and a drop on it attaches files", async () => {
  fake.exec = (cmd, args) => args[0] === "feed"
    ? jl(header("feed"), { type: "log", agent: "claude", path: "/l.jsonl", start: 0, size: 1, cursor: "c" }, { type: "splice", at: 0, count: 1 }, { type: "row", id: "u1", k: "user", text: "hi" }, end)
    : jl(header(args[0]), end);
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle();
  let el = v.render(cx);
  assert.ok(byId(el, "composer"));
  el._h.on_drop({ paths: ["/tmp/shot.png"] }, cx);
  el = v.render(cx);
  assert.match(textOf(byId(el, "file-0")), /shot\.png/);
});

test("the + file dialog uses Herdr's native picker on every platform; drop still attaches on Linux", async () => {
  fake.exec = (cmd, args) => args[0] === "feed"
    ? jl(header("feed"), { type: "log", agent: "claude", path: "/l.jsonl", start: 0, size: 1, cursor: "c" }, { type: "splice", at: 0, count: 1 }, { type: "row", id: "u1", k: "user", text: "hi" }, end)
    : jl(header(args[0]), end);
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle();
  assert.ok(byId(v.render(cx), "attach"));
  const was = fake.window.platform;
  fake.window.platform = "linux";
  try {
    let el = v.render(cx);
    assert.ok(byId(el, "attach"));
    el._h.on_drop({ paths: ["/tmp/shot.png"] }, cx);
    assert.match(textOf(byId(v.render(cx), "file-0")), /shot\.png/);
  } finally { fake.window.platform = was; }
});

// ⌘V in the box: the box's own paste runs before any key handler, so the mod binds the chord under its own
// key context and asks the sidecar first: files, else plain text (the box types it), else an image.
const PASTE_DIR = "/home/test/.config/herdr-app/flockbook/paste";
function pasteRig(answer) {
  const asked = [];
  fake.exec = (cmd, args) => {
    if (args[0] === "paste-image") { asked.push(args); return answer ? jl(header("paste-image"), ...answer, end) : { code: 1, stdout: "", stderr: "boom" }; }
    return jl(header(args[0]), end);
  };
  const cx = fakeCx(); const v = new ChatView(cx);
  const typed = [];
  v.composer.input.replace = (x) => typed.push(x);
  const press = async (clip) => {
    cx.read_from_clipboard = () => clip;
    const el = byId(v.render(cx), "composer");
    el._h.on_action(null, cx); await cx.settle();
    // An element stub answers every property, `then` too, so it goes back wrapped (or `await` never ends).
    return { el: byId(v.render(cx), "composer") };
  };
  return { asked, cx, v, typed, press };
}
const chips = (el) => [0, 1, 2].map((i) => byId(el, `file-${i}`)).filter(Boolean).map((c) => textOf(c).replace(/\s*×$/, ""));

test("paste: the mod binds ⌘V (Ctrl+V on Linux) for its own box only, once", async () => {
  const cx = fakeCx(); const bound = [];
  cx.bind_keys = (b) => { bound.push(...b); return b.length; };
  const v = new ChatView(cx); await cx.settle(); new ChatView(cx);
  assert.deepEqual(bound.filter((b) => b.action === "flockbook_paste"), [{ keystroke: "secondary-v", action: "flockbook_paste", context: "FlockbookComposer > Input" }]);
  // The "/" list's keys, once, under the context its wrapper has only while the list shows.
  assert.deepEqual(bound.filter((x) => x.action.startsWith("flockbook_slash")).map((x) => [x.keystroke, x.context]),
    [["up", "FlockbookSlash > Input"], ["down", "FlockbookSlash > Input"], ["tab", "FlockbookSlash > Input"], ["escape", "FlockbookSlash > Input"]]);
  const el = byId(v.render(cx), "composer");
  assert.equal(el._a.key_context, "FlockbookComposer");
  assert.equal(typeof el._h.on_action, "function");
});

test("paste: a screenshot (image, no text) is attached, nothing typed", async () => {
  const r = pasteRig([{ type: "image", path: `${PASTE_DIR}/paste-1.png` }]);
  const { el } = await r.press(undefined);
  assert.deepEqual(r.asked[0].slice(0, 3), ["paste-image", "--dir", PASTE_DIR]);
  assert.deepEqual(chips(el), ["paste-1.png"]);
  assert.deepEqual(r.typed, []);
});

test("paste: Finder files are attached, not their names typed", async () => {
  const r = pasteRig([{ type: "files", paths: ["/home/you/Shot 1.png", "/home/you/notes.txt"] }, { type: "image", path: null }]);
  const { el } = await r.press("Shot 1.png\rnotes.txt");
  assert.deepEqual(chips(el), ["Shot 1.png", "notes.txt"]);
  assert.deepEqual(r.typed, []);
});

test("paste: a browser's Copy Image (image and HTML, no plain text) is attached", async () => {
  const r = pasteRig([{ type: "image", path: `${PASTE_DIR}/paste-2.png` }]);
  const { el } = await r.press(undefined);
  assert.equal(chips(el).length, 1);
  assert.deepEqual(r.typed, []);
});

test("paste: plain text (alone, or with a picture of spreadsheet cells) is typed at the cursor; a missing sidecar still pastes text", async () => {
  const r = pasteRig([{ type: "image", path: null }]);
  let { el } = await r.press("hello");
  assert.deepEqual(r.typed, ["hello"]);
  assert.equal(chips(el).length, 0);
  const broken = pasteRig(null);
  ({ el } = await broken.press("still text"));
  assert.deepEqual(broken.typed, ["still text"]);
  assert.ok(!byId(el, "send-note"), "no error for a text paste");
});

test("paste: nothing to paste and a broken sidecar says why", async () => {
  const r = pasteRig(null);
  const { el } = await r.press(undefined);
  assert.match(textOf(byId(el, "send-note")), /sidecar/);
  assert.deepEqual(r.typed, []);
});

test("paste: when the box's own paste finds no text (no binding), the image is still attached", async () => {
  const r = pasteRig([{ type: "image", path: `${PASTE_DIR}/paste-3.png` }]);
  r.v.render(r.cx);
  r.v.composer.input._h.paste_other({}, r.cx); await r.cx.settle();
  assert.equal(chips(byId(r.v.render(r.cx), "composer")).length, 1);
});

test("Shift+Enter leaves the new line to the box and sends nothing; Enter sends", async () => {
  // The box puts the new line in itself (at the cursor, over a selection) and then reports a submit with
  // shift. The handler must not add a second one.
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  b.input.set_value("first line");
  b.input._h.submit({ shift: true }, cx); await cx.settle();
  assert.equal(sent.length, 0, "Shift+Enter does not send");
  assert.equal(b.input.value(), "first line", "the handler adds no text");
  b.input.set_value("first line\nsecond line");
  b.input._h.submit({}, cx); await cx.settle();
  assert.equal(sent.length, 1, "Enter sends");
  assert.equal(sent[0][sent[0].indexOf("--text") + 1], "first line\nsecond line");
});

// Enter in the box puts a new line at the cursor (over a selection) before it reports the submit. In the
// middle of the text that line went out, and came back on a failed send. `type` is what the box does: set the
// value, then report the change (or not: the order is the box's).
function enterRig() {
  const cx = fakeCx(); const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  const type = (v, report = true) => { b.input.set_value(v); if (report) b.input._h.change({}, cx); };
  const text = () => sent[sent.length - 1][sent[sent.length - 1].indexOf("--text") + 1];
  return { cx, b, type, text };
}

test("Enter in the middle of the text sends it without the new line Enter put there", async () => {
  for (const reported of [true, false]) {
    const { cx, b, type, text } = enterRig();
    type("ab"); type("abcd");
    type("ab\ncd", reported);
    b.input._h.submit({}, cx); await cx.settle();
    assert.equal(text(), "abcd", `change reported: ${reported}`);
  }
});

test("Enter over a selection sends the text as it was", async () => {
  const { cx, b, type, text } = enterRig();
  type("abXcd"); type("ab\ncd");
  b.input._h.submit({}, cx); await cx.settle();
  assert.equal(text(), "abXcd");
});

test("a failed send's receipt keeps the text without Enter's new line, and Retry sends that", async () => {
  fake.sendResult = "failed"; fake.sendMessage = "Not sent.";
  const { cx, b, type, text } = enterRig();
  type("abcd"); type("ab\ncd");
  b.input._h.submit({}, cx); await cx.settle();
  assert.equal(b.input.value(), "");
  assert.equal(text(), "abcd");
  fake.sendResult = undefined;
  const c = b, r = c.receiptsOf("t1")[0];
  assert.equal(r.text, "abcd");
  await c.retryReceipt("t1", r.id, cx);
  assert.deepEqual([sent.length, text(), r.state], [2, "abcd", "sent"]);
});

test("Shift+Enter's new lines stay; Enter at the end adds none", async () => {
  const { cx, b, type, text } = enterRig();
  type("ab"); type("ab\n"); b.input._h.submit({ shift: true }, cx);
  type("ab\ncd"); type("ab\ncd\n");
  b.input._h.submit({}, cx); await cx.settle();
  assert.equal(text(), "ab\ncd");
  // A typed new line in the middle, then Enter at the end.
  type("x"); type("x\n\ny"); type("x\n\ny\n", false);
  b.input._h.submit({}, cx); await cx.settle();
  assert.equal(text(), "x\n\ny");
});

test("send names the agent and the log the chat showed, so the sidecar can refuse another one", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  c.seen = (address) => address === "t1" ? { agent: "claude", path: "/logs/a.jsonl" } : null;
  const b = c.box(fake.agents[0]);
  b.input.set_value("Go on"); b.input._h.submit({}, cx); await cx.settle();
  assert.deepEqual(sent[0], ["send", "--terminal", "t1", "--text", "Go on", "--expect-kind", "claude", "--expect-path", "/logs/a.jsonl", "--cache", "/home/test/.config/herdr-app/flockbook/cache.json", "--home", "/home/test/.config/herdr-app"]);
});

test("after /clear the send says the agent started a new conversation, and the chat reads the new log at once", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  const moved = [];
  c.onNewConversation = (address) => moved.push(address);
  const b = c.box(fake.agents[0]);
  fake.sendResult = "changed"; fake.sendMessage = "the agent started a new conversation; the chat now shows it; nothing was sent";
  b.input.set_value("again"); await c.submit(cx);
  assert.equal(lastReceipt(c).state, "failed", "nothing was sent: the receipt says so");
  const note = receiptLine(c);
  assert.match(note, /The agent started a new conversation; the chat now shows it/);
  assert.doesNotMatch(note, /Another agent/);
  assert.deepEqual(moved, ["t1"]);
  // Another agent: the old note, and the chat is not told of a new conversation.
  fake.sendMessage = "another agent is in this pane now; nothing was sent";
  b.input.set_value("third"); await c.submit(cx);
  assert.deepEqual(moved, ["t1"]);
});

test("the chat polls its feed again when the composer reports a new conversation", async () => {
  let feeds = 0;
  fake.exec = (cmd, args) => { if (args[0] === "feed") feeds++; return jl(header(args[0]), end); };
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle();
  const before = feeds;
  v.composer.onNewConversation?.("t1", cx); await cx.settle();
  assert.ok(feeds > before, `feed asked again (${before} → ${feeds})`);
});

test("the chat gives the composer what its feed showed", async () => {
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle();
  v.feeds.set("t9", { agent: "codex", path: "/l/x.jsonl" });
  assert.deepEqual(v.composer.seen("t9"), { agent: "codex", path: "/l/x.jsonl" });
});

// "/" commands (Claude Code only): the list above the box while the text is "/" and a name, no space.
const CMDS = [
  { name: "clear", description: "Start a new conversation", source: "builtin" },
  { name: "compact", description: "Summarise the conversation", source: "builtin" },
  { name: "context", description: "Show how full the context is", source: "builtin" },
  { name: "deploy", description: "Deploy the app", source: "project" },
];
const T = new Proxy({}, { get: (_t, k) => `#${k}` });
function slashRig({ hasCommands = true, list = CMDS, screens = [] } = {}) {
  const asked = [];
  forgetCommands();
  fake.exec = (cmd, args) => {
    if (args[0] === "version") return jl(header("version"), { type: "version", commands: ["version", "send", ...(hasCommands ? ["commands"] : [])] }, end);
    if (args[0] === "commands") { asked.push(args); return jl(header("commands"), { type: "commands", agent: "claude", commands: list, screens }, end); }
    if (args[0] === "send") { sent.push(args); return jl(header("send"), { type: "done", result: "sent" }, end); }
    return jl(header(args[0]), end);
  };
  const cx = fakeCx(); const bound = [];
  cx.bind_keys = (b) => { bound.push(...b); return b.length; };
  const c = new Composer(cx);
  const b = c.box(fake.agents[0]);
  const type = async (v) => { b.input.set_value(v); b.input._h.change({}, cx); await cx.settle(); };
  const view = () => c.render(fake.agents[0], T);
  const rows = () => { const l = byId(view(), "slash"); return l ? l.kids.map((k) => textOf(k)) : null; };
  const act = async (name) => { byId(view(), "slash-keys")._h[`on_action:${name}`](null, cx); await cx.settle(); };
  return { cx, c, b, type, view, rows, act, asked, bound };
}

test("slashQuery: the /part right before the cursor, at the start or after whitespace; matchCommands: by prefix, at most 8", () => {
  assert.equal(slashQuery("/"), "");
  assert.equal(slashQuery("/de"), "de");
  assert.equal(slashQuery("/kit:he"), "kit:he");
  for (const t of ["", "de", "/de ", "/deploy now", "/a\nb", "a/de", "see a/b/c"]) assert.equal(slashQuery(t, t.length), null, JSON.stringify(t));
  // With text after it, and no cursor given: the word the text starts with.
  for (const t of ["/i", "/i rest of message", " /i\nrest", "/i\nrest"]) assert.equal(slashQuery(t), "i", JSON.stringify(t));
  for (const t of ["", "hi /i", "hi"]) assert.equal(slashQuery(t), null, JSON.stringify(t));
  assert.deepEqual(slashToken(" /i\nrest", 3), { start: 1, end: 3, query: "i" });
  assert.deepEqual(slashToken("fix it /co now", 10), { start: 7, end: 10, query: "co" });
  assert.deepEqual(slashToken("/ifix this", 2), { start: 0, end: 2, query: "i" }, "no space before the user's own text");
  for (const at of [-1, 0, 4, 99]) assert.equal(slashToken("/i rest", at), null, String(at));
  assert.deepEqual(matchCommands(CMDS, "c").map((x) => x.name), ["clear", "compact", "context"]);
  assert.deepEqual(matchCommands(CMDS, "CO").map((x) => x.name), ["compact", "context"]);
  assert.deepEqual(matchCommands(CMDS, "zz"), []);
  const many = Array.from({ length: 20 }, (_v, i) => ({ name: `cmd${i}` }));
  assert.equal(matchCommands(many, "").length, 20, "all matches: the list scrolls");
});

test("typing / in a Claude Code chat shows its commands above the box, filtered as you type", async () => {
  const r = slashRig();
  assert.equal(r.rows(), null, "nothing before a /");
  await r.type("/");
  assert.equal(r.rows().length, 4);
  assert.match(r.rows()[3], /deploy.*Deploy the app/);
  await r.type("/co");
  assert.deepEqual(r.rows().map((x) => x.split(/\s/)[0]), ["/compact", "/context"]);
  await r.type("/co now");
  assert.equal(r.rows(), null, "a space closes it");
  assert.deepEqual(r.asked.map((a) => a.slice(0, 3)), [["commands", "--terminal", "t1"]], "the list is asked once");
  // The keys go to the list only while it shows: its key context is on then, and off without it.
  assert.equal(byId(r.view(), "slash-keys")._a.key_context, undefined);
  await r.type("/d");
  assert.equal(byId(r.view(), "slash-keys")._a.key_context, "FlockbookSlash");
});

test("up and down choose (stopping at the ends), Tab completes the full name and a space; Esc closes until the text changes", async () => {
  const r = slashRig();
  await r.type("/c");
  await r.act("flockbook_slash_up");
  await r.act("flockbook_slash_down");
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/compact ", "up on the first row stays there; down: the second");
  assert.equal(r.rows(), null);
  assert.equal(sent.length, 0, "completing sends nothing");
  await r.type("/c");
  for (let i = 0; i < 5; i++) await r.act("flockbook_slash_down");
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/context ", "down on the last row stays there (no wrap)");
  await r.type("/c");
  await r.act("flockbook_slash_close");
  assert.equal(r.rows(), null, "Esc closes it");
  await r.type("/cl");
  assert.equal(r.rows().length, 1, "typing opens it again");
});

test("Enter completes a part of a name; on a full name it sends that name", async () => {
  const r = slashRig();
  await r.type("/dep");
  r.b.input.set_value("/dep\n"); r.b.input._h.submit({}, r.cx); await r.cx.settle();
  assert.equal(sent.length, 0, "a part of a name is not sent (Claude Code's own menu would run its first match)");
  assert.equal(r.b.input.value(), "/deploy ");
  await r.type("/clear");
  r.b.input._h.submit({}, r.cx); await r.cx.settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][sent[0].indexOf("--text") + 1], "/clear");
});

// "|" in a text: the cursor.
const put = async (r, marked) => {
  const at = marked.indexOf("|"), v = marked.replace("|", "");
  r.b.input.set_value(v); r.b.input.set_selected_range({ start: at, end: at });
  r.b.input._h.change({}, r.cx); await r.cx.settle();
};
const state = (r) => { const v = r.b.input.value(), { end } = r.b.input.selected_range(); return `${v.slice(0, end)}|${v.slice(end)}`; };

test("a /part typed into a written message lists the commands; completing replaces it alone and keeps every other word", async () => {
  for (const [before, after] of [
    ["/dep| existing text", "/deploy | existing text".replace("| ", "|")],
    ["/dep|existing text", "/deploy |existing text"],
    [" /dep| existing text", " /deploy |existing text"],
    [" /dep|\nrest", " /deploy|\nrest"],
    ["first line\n/dep|\n\nlast line", "first line\n/deploy|\n\nlast line"],
    ["please run /dep|", "please run /deploy |"],
    ["/dep|修复这个问题", "/deploy |修复这个问题"],
  ]) {
    const r = slashRig();
    await put(r, before);
    assert.deepEqual(shown(r), ["/deploy"], before);
    await r.act("flockbook_slash_complete");
    assert.equal(state(r), after, before);
    assert.equal(r.rows(), null, "completed: the list is gone, also with the cursor still at the name's end");
    assert.equal(sent.length, 0);
  }
  // A click on a row does the same.
  const r = slashRig();
  await put(r, "/co| existing text");
  byId(r.view(), "slash-1")._h.on_click({}, r.cx);
  assert.equal(state(r), "/context |existing text");
});

test("the list follows the cursor: none once prose follows a command; Esc closes it and Enter then sends; Enter completes in place", async () => {
  const r = slashRig();
  for (const t of ["/deploy now|", "/deploy |existing text", "/dep existing| text", "a/dep|", "|/dep text"]) { await put(r, t); assert.equal(r.rows(), null, t); }
  // Enter: its new line lands at the cursor, and the box reports it before the submit.
  const enter = async () => {
    const v = r.b.input.value(), { start, end } = r.b.input.selected_range();
    r.b.input.set_value(`${v.slice(0, start)}\n${v.slice(end)}`); r.b.input.set_selected_range({ start: start + 1, end: start + 1 });
    r.b.input._h.change({}, r.cx); r.b.input._h.submit({}, r.cx); await r.cx.settle();
  };
  await put(r, "/co| existing text");
  await r.act("flockbook_slash_down");
  await enter();
  assert.equal(state(r), "/context |existing text", "Enter takes the picked one");
  assert.equal(sent.length, 0);
  await put(r, "look at /co| please");
  assert.ok(r.rows());
  await r.act("flockbook_slash_close");
  assert.equal(r.rows(), null, "Esc");
  await enter();
  assert.equal(sent.at(-1)[sent.at(-1).indexOf("--text") + 1], "look at /co please", "closed, Enter sends the text as written");
  await put(r, "/comp|act");
  assert.deepEqual(shown(r), ["/compact"], "inside a whole name: that name");
  await enter();
  assert.equal(sent.at(-1)[sent.at(-1).indexOf("--text") + 1], "/compact");
});

test("a Herdr that does not tell the cursor: the end of the text", async () => {
  const r = slashRig();
  r.b.input.selected_range = undefined; r.b.input.set_selected_range = undefined;
  await r.type("/dep");
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/deploy ");
  await r.type("/dep now");
  assert.equal(r.rows(), null);
});

test("a list for any agent the helper lists commands for; none when its list is empty or the helper has no commands", async () => {
  const r = slashRig({ hasCommands: false });
  await r.type("/");
  assert.equal(r.rows(), null);
  assert.equal(r.asked.length, 0, "a helper without commands is not asked");
  const s = slashRig();
  fake.agents[0] = agent("t1", "idle", { tab_name: "api", app: "codex", program: { key: "codex", name: "Codex" } });
  s.c.box(fake.agents[0]);
  await s.type("/");
  assert.equal(byId(s.c.render(fake.agents[0], T), "slash").kids.length, 4, "a Codex chat shows what the helper lists");
  assert.equal(s.asked.length, 1);
  const e = slashRig({ list: [] });
  await e.type("/");
  assert.equal(e.rows(), null, "an empty list (an agent the helper has no commands for) shows nothing");
  await e.type("/c");
  assert.equal(e.asked.length, 1, "and is not asked again at once");
});

// More matches than rows: a window of 8 follows the pick; the wheel moves it.
const MANY = Array.from({ length: 20 }, (_v, i) => ({ name: `cmd${String(i).padStart(2, "0")}`, description: `Command ${i}`, source: "user" }));
const shown = (r) => r.rows().filter((x) => x.startsWith("/")).map((x) => x.split(/\s/)[0]);

test("20 matches: 8 rows show; down past the last row moves the window; the count says there are more", async () => {
  const r = slashRig({ list: MANY });
  await r.type("/cmd");
  assert.deepEqual(shown(r), MANY.slice(0, 8).map((c) => `/${c.name}`));
  assert.match(textOf(byId(r.view(), "slash-more")), /1–8 of 20/);
  for (let i = 0; i < 10; i++) await r.act("flockbook_slash_down");
  assert.deepEqual(shown(r), MANY.slice(3, 11).map((c) => `/${c.name}`), "pick 10 is the window's last row: rows 3 to 10");
  assert.match(textOf(byId(r.view(), "slash-more")), /4–11 of 20/);
  for (let i = 0; i < 20; i++) await r.act("flockbook_slash_down");
  assert.deepEqual(shown(r).at(-1), "/cmd19", "down stops at the last match");
  for (let i = 0; i < 19; i++) await r.act("flockbook_slash_up");
  assert.deepEqual(shown(r), MANY.slice(0, 8).map((c) => `/${c.name}`), "up to the first: the window follows back");
  for (let i = 0; i < 12; i++) await r.act("flockbook_slash_down");
  await r.type("/cmd1");
  assert.deepEqual(shown(r), MANY.slice(10, 18).map((c) => `/${c.name}`), "a new filter starts at its first match");
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/cmd10 ");
});

test("the wheel moves the window a row per 30 px; the pick stays on a shown row", async () => {
  const r = slashRig({ list: MANY });
  await r.type("/cmd");
  const wheel = async (dy) => { byId(r.view(), "slash")._h.on_scroll_wheel({ delta: { x: 0, y: dy }, touch_phase: "moved" }, r.cx); await r.cx.settle(); };
  await wheel(-90);
  assert.deepEqual(shown(r), MANY.slice(3, 11).map((c) => `/${c.name}`), "down 90 px: three rows");
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/cmd03 ", "the pick moved into the window");
  await r.type("/cmd");
  await wheel(-15); await wheel(-15);
  assert.equal(shown(r)[0], "/cmd01", "small trackpad steps add up");
  await wheel(+1000);
  assert.equal(shown(r)[0], "/cmd00", "up stops at the top");
  await wheel(-10000);
  assert.equal(shown(r).at(-1), "/cmd19", "down stops at the bottom");
});

const BUILT = [
  { name: "clear", description: "Start a new conversation", source: "builtin" },
  { name: "effort", description: "Set effort level", source: "builtin", hint: "low|medium|high|xhigh|max", args: ["low", "medium", "high", "xhigh", "max"], screen: true },
  { name: "model", description: "Set the AI model", source: "builtin", hint: "<model>", args: ["opus", "sonnet", "haiku", "fable", "default"], screen: true },
];

test("a built-in shows its argument hint, and \"needs a value\" when sent bare it opens a screen in the terminal", async () => {
  const r = slashRig({ list: BUILT });
  await r.type("/");
  const rows = r.rows();
  assert.match(rows[2], /\/model\s*<model>.*Set the AI model.*needs a value/);
  assert.doesNotMatch(rows[0], /needs a value/);
});

test("screenNote: a screen command alone, with or without a value it takes; anything else is null", () => {
  const screens = ["status", "config"];
  assert.equal(screenNote(BUILT, screens, "/model"), "/model opens a menu in the terminal. Add a value, like /model opus.");
  assert.equal(screenNote(BUILT, screens, "  /status\n"), "/status opens a screen in the terminal. Use it there.");
  const hintOnly = [{ name: "resume", hint: "[session]", screen: true }];
  assert.equal(screenNote(hintOnly, [], "/resume"), "/resume opens a menu in the terminal. Add a value, like /resume [session].");
  for (const t of ["/model sonnet", "/status now", "/clear", "/mode", "model", "hi /model", "/", ""]) assert.equal(screenNote(BUILT, screens, t), null, JSON.stringify(t));
  assert.equal(screenNote(undefined, undefined, "/model"), null, "no list yet: the helper's send checks");
});

test("Enter on a bare screen command sends nothing, keeps the text and says why; with a value it goes out", async () => {
  const r = slashRig({ list: [...BUILT, { name: "statusline", description: "Set up the status line", source: "user" }], screens: ["status"] });
  const before = sent.length;
  const enter = async (v) => { await r.type(v); r.b.input.set_value(`${v}\n`); r.b.input._h.submit({}, r.cx); await r.cx.settle(); };
  await enter("/model");
  assert.equal(sent.length, before, "nothing sent");
  assert.equal(r.b.input.value(), "/model", "the text stays for a value");
  assert.match(textOf(byId(r.view(), "send-note")), /\/model opens a menu in the terminal\. Add a value, like \/model opus\./);
  await enter("/status");
  assert.equal(sent.length, before, "a left-out screen is not completed to another name, and not sent");
  assert.equal(r.b.input.value(), "/status");
  assert.match(textOf(byId(r.view(), "send-note")), /\/status opens a screen in the terminal\. Use it there\./);
  await enter("/model sonnet");
  assert.equal(sent.at(-1)[sent.at(-1).indexOf("--text") + 1], "/model sonnet");
  await enter("/clear");
  assert.equal(sent.at(-1)[sent.at(-1).indexOf("--text") + 1], "/clear");
});

test("after \"/model \" the list offers the model names; Tab or Enter completes one, Enter on a whole one sends it", async () => {
  const r = slashRig({ list: BUILT });
  await r.type("/mo");
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/model ");
  await r.type("/model ");
  assert.deepEqual(shown(r).length, 0, "values are not commands");
  assert.deepEqual(r.rows().map((x) => x.split(/\s/)[0]), ["opus", "sonnet", "haiku", "fable", "default"]);
  await r.type("/model s");
  assert.deepEqual(r.rows().map((x) => x.split(/\s/)[0]), ["opus", "sonnet"], "any part of a value");
  await r.type("/model so");
  assert.deepEqual(r.rows().map((x) => x.split(/\s/)[0]), ["sonnet"]);
  await r.act("flockbook_slash_complete");
  assert.equal(r.b.input.value(), "/model sonnet");
  r.b.input._h.submit({}, r.cx); await r.cx.settle();
  assert.equal(sent.at(-1)[sent.at(-1).indexOf("--text") + 1], "/model sonnet");
  await r.type("/effort x");
  r.b.input.set_value("/effort x\n"); r.b.input._h.submit({}, r.cx); await r.cx.settle();
  assert.equal(r.b.input.value(), "/effort xhigh", "Enter on a part of a value completes it");
  await r.type("/clear x");
  assert.equal(r.rows(), null, "a command without values: no list after its space");
});

// The helper's /model lists: { value, label } values (plain strings still work).
const LABELED = [
  { name: "model", description: "Set the AI model", source: "builtin", hint: "<model>", screen: true,
    args: [{ value: "claude-opus-5-5", label: "Opus 5.5" }, { value: "claude-sonnet-5-5", label: "Sonnet 5.5" }, { value: "sonnet", label: "The latest Sonnet" }] },
];

test("argItems and matchArgs: labeled or plain values, found by a part of the value or the label", () => {
  assert.deepEqual(argItems(["low", { value: "x", label: "X one" }, { value: "" }, null].filter((v) => v !== null)),
    [{ name: "low" }, { name: "x", description: "X one" }]);
  const items = argItems(LABELED[0].args);
  assert.deepEqual(matchArgs(items, "SONNET").map((x) => x.name), ["claude-sonnet-5-5", "sonnet"]);
  assert.deepEqual(matchArgs(items, "5.5").map((x) => x.name), ["claude-opus-5-5", "claude-sonnet-5-5"], "by the label");
  assert.deepEqual(matchArgs(items, "").length, 3);
});

test("/model lists full ids with their labels; a part completes; the note's example is the first value", async () => {
  const r = slashRig({ list: LABELED });
  await r.type("/model ");
  const rows = r.rows();
  assert.match(rows[0], /^claude-opus-5-5\s*Opus 5\.5/);
  await r.type("/model opus 5");
  assert.equal(r.rows(), null, "a space ends the value");
  await r.type("/model op");
  assert.deepEqual(r.rows().map((x) => x.split(/\s/)[0]), ["claude-opus-5-5"]);
  r.b.input.set_value("/model op\n"); r.b.input._h.submit({}, r.cx); await r.cx.settle();
  assert.equal(r.b.input.value(), "/model claude-opus-5-5", "Enter on a part completes it");
  r.b.input._h.submit({}, r.cx); await r.cx.settle();
  assert.equal(sent.at(-1)[sent.at(-1).indexOf("--text") + 1], "/model claude-opus-5-5");
  assert.equal(screenNote(LABELED, [], "/model"), "/model opens a menu in the terminal. Add a value, like /model claude-opus-5-5.");
});


test("the status tags row scrolls sideways with no scrollbar", async () => {
  const cx = fakeCx(); const c = new Composer(cx);
  c.box(fake.agents[0]);
  await c.pollStatus(cx);
  const row = byId(c.render(fake.agents[0], new Proxy({}, { get: (_t, k) => `#${k}` })), "tags");
  assert.ok("overflow_x_scroll" in row._a && !("overflow_x_scrollbar" in row._a));
});
