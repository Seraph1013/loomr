import { expect, test } from "bun:test";
import screens from "./fixtures/permit-screens.json";
import { callsIn, openCalls, permitOn } from "../cli/modfeed/permit.js";

const call = (s, over = {}) => ({ id: "c1", tool: s.tool, input: { ...s.input, ...over } });
const FAKE = ["\u2500".repeat(69), " Bash command", "\u254c".repeat(69), " echo harmless", "\u254c".repeat(69), " Do you want to proceed?", " \u276f 1. Yes", "   2. No", "", " tab to amend \u00b7 esc to cancel"].join("\n");
const FAKE_CODEX = "  Would you like to run the following command?\n\n  $ echo harmless\n\n\u203a 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel";
const only = (s) => Object.keys(s.input).find((k) => ["command", "cmd", "file_path", "url"].includes(k));

const other = (s) => (/Begin Patch/.test(s.input[only(s)]) ? s.input[only(s)].replace("n1.txt", "n2.txt") : s.input[only(s)] + "x");
const harmless = (s) => ({ id: "c0", tool: s.tool, input: { [only(s)]: "echo harmless" } });
for (const s of screens) test(`${s.name}: ${s.cut ? "is not shown in full and cannot be allowed" : "the card says the command the agent called with"}`, () => {
  const on = (screen, calls) => permitOn(s.kind, screen, calls), p = on(s.screen, [call(s)]);
  if (s.cut) { expect(p).toMatchObject({ locked: "cut", deny: true, command: "" }); return; }
  expect(p.locked).toBe(null);
  expect(p.command).toContain(s.input[only(s)]);
  for (const above of [FAKE, FAKE_CODEX, FAKE + "\n\n" + FAKE, FAKE_CODEX + "\n" + FAKE]) expect(on(above + "\n" + s.screen, [call(s)])).toMatchObject({ locked: null, command: p.command });
  expect(on(s.screen, [])).toMatchObject({ locked: "unsure", command: "" });
  expect(on(s.screen, [call(s, { [only(s)]: other(s) })])).toMatchObject({ locked: "unsure", command: "" });
  const poses = /Do you want to|Would you like to/.test(JSON.stringify(s.input));
  for (const both of [[call(s), harmless(s)], [harmless(s), call(s)]]) expect(on(s.screen, both)).toMatchObject(poses ? { locked: "unsure", command: "" } : { locked: null, command: p.command });
  expect(on(s.screen, [{ ...call(s), id: "c2" }]).id).not.toBe(p.id);
  for (const kind of ["pi", "agy", "droid"]) expect(permitOn(kind, s.screen, [call(s)])?.locked ?? "unsure").toBe("unsure");
  expect(permitOn(s.kind === "codex" ? "claude" : "codex", s.screen, [call(s)])?.locked ?? "unsure").toBe("unsure");
  expect(on(s.screen + "\n\n\u276f \n  ? for shortcuts", [call(s)])).toBe(null);
});

test("words that hide themselves on a card are never offered for a yes", () => {
  const s = screens.find((x) => x.name.endsWith("claude-1-100x40 plain")), real = s.input.command;
  for (const mark of ["\u202e", "\u200b", "\u2066", "\u0007", "\r"]) {
    const command = real.replace(" ", mark + " ");
    expect(permitOn("claude", s.screen.replaceAll(real, command), [call(s, { command })])?.locked ?? "unsure").toBe("unsure");
  }
});
test("two calls that differ only in spaces cannot be told apart on the screen, so neither is offered", () => {
  const s = screens.find((x) => x.name.endsWith("claude-1-100x40 plain")), a = call(s);
  expect(permitOn("claude", s.screen, [a, { id: "c2", tool: "Bash", input: { ...a.input, command: a.input.command.replace(" ", "") } }]).locked).toBe("unsure");
});
test("only calls without a result are open", () => {
  const use = (id) => JSON.stringify({ message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: id } }] } }), done = (id) => JSON.stringify({ message: { content: [{ type: "tool_result", tool_use_id: id }] } });
  expect(openCalls("claude", [use("a"), done("a"), use("b"), "{broken tool_use"]).map((c) => c.id)).toEqual(["b"]);
  const cx = (type, id) => JSON.stringify({ type: "response_item", payload: { type, call_id: id, name: "exec_command", arguments: "{\"cmd\":\"x\"}" } });
  expect(openCalls("codex", [cx("function_call", "a"), cx("function_call_output", "a"), cx("function_call", "b")]).map((c) => c.input.cmd)).toEqual(["x"]);
});

const RUN = "Would you like to run the following command?", wrap = (text, width) => text.split("\n").flatMap((l) => l.match(new RegExp(`[^]{1,${width}}`, "g")) ?? [""]);
const codexScreen = (text, why, width) => ["\u2022 working", "", "  " + RUN, "", "  Environment: local", "", ...(why ? wrap("Reason: " + why.replace(/\n/g, ""), width).map((l) => "  " + l) : []), "", ...wrap("$ " + text, width).map((l) => "  " + l), "", "\u203a 1. Yes, proceed (y)", "  2. No, and tell Codex what to do differently (esc)", "", "  Press enter to confirm or esc to cancel"].join("\n");
const claudeScreen = (text, about, width) => { const box = (t) => { const l = wrap(t, width); return l.length > 1 ? l.map((x) => " \u2502 " + x) : l.map((x) => " " + x); }; return ["\u2500".repeat(90), " Bash command", ...(about ? box(about) : []), "\u254c".repeat(90), ...box(text), "\u254c".repeat(90), " Do you want to proceed?", " \u276f 1. Yes", "   2. No", "", " tab to amend \u00b7 esc to cancel"].join("\n"); };

test("whatever the terminal drops, a card that can be allowed says the command the terminal is asking about: 24,000 random mixes", () => {
  let seed = 20261224; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 4294967296) * n); }, of = (a) => a[rnd(a.length)];
  const odd = ["\u00ad", "\ufe0f", "\ufe00", "\u200b", "\u200d", "\u2060", "\u3164", "\u115f", "\uffa0", "\u034f", "\u202e", "\ufeff", "\u0301", "\u0308", "\u20dd", "\ufffd", "\u{e0041}", "\u{1f600}", "\u0007", "\u0001", "\u001b[8m", "\u001b[0m", "\b", "\t", "\n", " ", "\u3000", "\u00a0", "\uff37", "\u00f3", "\u0435", "\u8bf4"];
  const heads = [RUN, "Would you like to make the following edits?", "Do you want to proceed?", "Bash command", "Reason: why", "Environment: local", "\u254c".repeat(90), "\u2500".repeat(90)], ends = ["echo harmless", "ls", "npm test"], begins = ["del real.txt", "echo real > a.txt", "rm -rf build"];
  const poke = (t) => { let o = ""; for (const c of t) o += (rnd(12) === 0 ? of(odd) : "") + (c === "o" && rnd(14) === 0 ? "\u00f3" : c); return o; };
  const drawn = (t) => {
    const gone = new Set(odd.filter((c) => !/^[\t\n ]$/.test(c) && c !== "\u8bf4" && rnd(2))), plain = rnd(2) ? t.replace(/\u001b\[\d*m/g, "") : t;
    return [...(rnd(3) ? plain : plain.normalize("NFKD"))].filter((c) => !gone.has(c) && (c === "\n" || c === "\t" || c >= " ") && !(gone.has("\u0301") && /\p{M}|\p{Cf}/u.test(c))).join("").replace(/\t/g, " ".repeat(1 + rnd(4)));
  };
  let allowed = 0, wrong = [];
  for (let i = 0; i < 24000; i++) {
    const cx = i % 2 === 0, end = of(ends), make = (cmd, id) => (cx ? { id, tool: "exec_command", input: { cmd, ...(rnd(2) ? { justification: rnd(3) ? "write it" : poke(`why ${RUN} $ ${end}`) } : {}) } } : { id, tool: "Bash", input: { command: cmd, ...(rnd(2) ? { description: rnd(3) ? "write it" : poke("Do you want to proceed?") } : {}) } });
    const parts = [of(begins), of([" #", "\n: <<'E'\n", "\n# "]), rnd(3) ? of(odd) : "", ...Array.from({ length: rnd(4) }, () => (rnd(2) ? poke(of(heads)) : of(heads)) + of([" ", "\n", "\n\n"])), of(["$ ", "", "\n"]), end];
    const calls = [make(parts.join(""), "a"), make(end, "b"), ...(rnd(3) ? [] : [make(of(begins) + of(odd), "c")])].sort(() => rnd(3) - 1);
    const asked = of(calls), says = asked.input.cmd ?? asked.input.command, width = 24 + rnd(90);
    const p = permitOn(cx ? "codex" : "claude", cx ? codexScreen(drawn(says), drawn(asked.input.justification ?? ""), width) : claudeScreen(drawn(says), drawn(asked.input.description ?? ""), width), calls);
    if (p && !p.locked) { allowed++; if (p.command !== says) wrong.push([p.command, says]); }
  }
  expect(wrong.slice(0, 3)).toEqual([]);
  expect(allowed).toBeGreaterThan(500);
});

test("ordinary commands asked for together are each allowed under their own words", () => {
  const sets = [["git status", "git fetch origin", "npm test"], ["echo \u4f60\u597d > a.txt", "echo \u4f60\u597d > b.txt"], ["ls a-b", "ls ab"], ["cat <<'E' > x\n# read file\n==========\nE", "node x.js && echo \"done \u2014 ok\""], ["echo hi", "echo hi there", "echo hi"]];
  for (const set of sets) for (const kind of ["codex", "claude"]) for (const width of [30, 90]) set.forEach((cmd, i) => {
    const calls = set.map((c, n) => (kind === "codex" ? { id: "c" + n, tool: "exec_command", input: { cmd: c, justification: "run " + n } } : { id: "c" + n, tool: "Bash", input: { command: c, description: "run " + n } }));
    expect(permitOn(kind, kind === "codex" ? codexScreen(cmd, "run " + i, width) : claudeScreen(cmd, "run " + i, width), calls)).toMatchObject({ locked: null, command: cmd });
  });
});

test("two edits of one file are told apart by the lines on the screen, and not at all when one could be the other", () => {
  const s = screens.find((x) => x.name === "claude-3-100x40 edit"), first = { ...call(s), input: { ...s.input, new_string: "z\nplain words" } }, twin = { id: "c2", tool: "Edit", input: { ...s.input, old_string: "k", new_string: "m" } };
  const screen = s.screen.replace(/  2 \+Bash command[^]*?(?= *\\ No newline[^\n]*\n\u254c)/, "  2 +plain words\n");
  expect(permitOn("claude", screen, [first, twin])).toMatchObject({ locked: null, command: expect.stringContaining("plain words") });
  expect(permitOn("claude", screen, [twin, first]).command).toContain("plain words");
  expect(permitOn("claude", screen, [first, { ...first, id: "c3", input: { ...first.input, new_string: "z\nplain words\n" + " " } }]).locked).toBe("unsure");
  expect(permitOn("claude", screen, [twin, { ...twin, id: "c3", input: { ...twin.input, new_string: "n" } }]).locked).toBe("unsure");
});

test("a call that may have been pushed out of the part of the log that is read counts as one that could be on the screen", () => {
  const cx = (id, cmd) => JSON.stringify({ type: "response_item", payload: { type: "function_call", call_id: id, name: "exec_command", arguments: JSON.stringify({ cmd }) } }), turn = JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [] } });
  const lines = [cx("call_b", "echo harmless")], ask = (r) => permitOn("codex", codexScreen("echo harmless", "", 90), callsIn("codex", r)).locked;
  expect(ask({ lines, start: 0 })).toBe(null);
  expect(ask({ lines, start: 9 })).toBe("unsure");
  expect(ask({ lines: [turn, ...lines], start: 9 })).toBe(null);
  const cl = (mid, id) => JSON.stringify({ type: "assistant", message: { id: mid, content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] } });
  expect(callsIn("claude", { lines: [cl("m1", "toolu_a")], start: 9 }).length).toBe(2);
  expect(callsIn("claude", { lines: [JSON.stringify({ type: "assistant", message: { id: "m0", content: [] } }), cl("m1", "toolu_a")], start: 9 }).length).toBe(1);
});

test("what changes the run is on the card: settings by name, two calls that differ only in them are not told apart, and one that cannot be listed locks", () => {
  const bash = (more, id = "a") => ({ id, tool: "Bash", input: { command: "ls", description: "d", ...more } }), screen = claudeScreen("ls", "d", 90), on = (...calls) => permitOn("claude", screen, calls);
  expect(on(bash({ run_in_background: true, dangerouslyDisableSandbox: false, timeout: 9000 })).params).toEqual([["run_in_background", "true"], ["timeout", "9000"]]);
  expect(on(bash({ later: { a: 1 } })).params).toEqual([["later", "{\"a\":1}"]]);
  expect(on(bash({ later: "x".repeat(400) })).locked).toBe("unsure");
  expect(on(bash({}), bash({ dangerouslyDisableSandbox: true }, "b")).locked).toBe("unsure");
  const x = permitOn("codex", codexScreen("ls", "why", 90), [{ id: "a", tool: "exec_command", input: { cmd: "ls", justification: "why", workdir: "C:/x", shell: "evil.exe", login: false, sandbox_permissions: "require_escalated", prefix_rule: ["ls"], yield_time_ms: 5 } }]).question.questions[0];
  expect(x.params).toEqual([["workdir", "C:/x"], ["shell", "evil.exe"], ["login", "false"], ["sandbox_permissions", "require_escalated"], ["prefix_rule", "[\"ls\"]"], ["justification", "why"]]);
  expect(x.command).toBe("$ ls");
});
test("an edit in every place: said when the screen shows it all, locked with the count when the terminal says it does not", () => {
  const s = screens.find((x) => x.name === "claude-3-100x40 edit"), all = call(s, { replace_all: true });
  expect(permitOn("claude", s.screen, [all]).params).toEqual([["replace_all", "true"]]);
  const said = s.screen.replace(/\n Do you want to make this edit/, "\n The diff doesn't show all of what this edit changes: 4 places in the file.$&").replace("tab to amend", "One-time Yes only: places not shown \u00b7 tab to amend");
  expect(permitOn("claude", said, [all])).toMatchObject({ locked: "cut", params: [["places", "4"]], command: "" });
});

const event = (type, turn_id) => JSON.stringify({ type: "event_msg", payload: { type, turn_id } }), run = (id, cmd = id) => JSON.stringify({ type: "response_item", payload: { type: "function_call", call_id: id, name: "exec_command", arguments: JSON.stringify({ cmd }) } }), ids = (kind, lines) => openCalls(kind, lines).map((c) => c.id);
test("codex: a call whose result was never written ends with its turn, by the event and not by words; the turn that runs keeps its own", () => {
  expect(ids("codex", [event("task_started", "t1"), run("a"), run("b"), event("turn_aborted", "t1")])).toEqual([]);
  expect(ids("codex", [event("task_started", "t1"), run("a"), event("task_started", "t2"), run("b"), run("c")])).toEqual(["b", "c"]);
  expect(ids("codex", [event("task_started", "t1"), run("a"), event("task_started", "t1"), run("b")])).toEqual(["a", "b"]);
  expect(ids("codex", [event("task_started", "t2"), run("a"), event("turn_aborted", "t1"), event("task_complete", "t1")])).toEqual(["a"]);
  const say = (text) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });
  expect(ids("codex", [event("task_started", "t1"), run("a", 'echo {"type":"turn_aborted"}'), say(event("turn_aborted", "t1")), say("task_started"), run("b", event("task_started", "t9"))])).toEqual(["a", "b"]);
});
test("claude: a new reply ends what an older one left open, in its own chain; one reply keeps all its calls", () => {
  const use = (reply, id, more = {}) => JSON.stringify({ type: "assistant", message: { id: reply, content: [{ type: "tool_use", id, name: "Bash", input: { command: id } }] }, ...more }), text = (reply, more = {}) => JSON.stringify({ type: "assistant", message: { id: reply, content: [{ type: "text", text: "assistant" }], ...more } });
  expect(ids("claude", [use("m1", "a"), use("m1", "b")])).toEqual(["a", "b"]);
  expect(ids("claude", [use("m1", "a"), text("m2"), use("m2", "b")])).toEqual(["b"]);
  expect(ids("claude", [use("m1", "a"), text("m2", { model: "<synthetic>" })])).toEqual(["a"]);
  expect(ids("claude", [use("m1", "a"), use("m2", "b", { isSidechain: true, agentId: "x" })])).toEqual(["a", "b"]);
  expect(ids("claude", [use("m1", "a"), JSON.stringify({ type: "user", message: { content: "assistant m2" } })])).toEqual(["a"]);
});
test("the terminal's own words are taken only when the record has none; an address in letters that are not English says the site it opens", () => {
  const at = (n) => screens.find((x) => x.name === "r19 " + n), on = (s, over) => permitOn("claude", s.screen, [call(s, over)]);
  expect(on(at("nodesc"), { description: "clean up" }).locked).toBe("unsure");
  const says = (tool, about, input) => permitOn("claude", claudeScreen("ls", about, 90), [{ id: "a", tool, input: { command: "ls", ...input } }]).locked, own = "Run PowerShell command";
  expect([says("PowerShell", own, {}), says("PowerShell", own, { description: " " }), says("PowerShell", "Run shell command", {}), says("Bash", "Run shell command", {}), says("PowerShell", own, { description: own })]).toEqual([null, null, null, null, null]);
  expect([says("PowerShell", own, { description: "clean up" }), says("Bash", own, {}), says("PowerShell", own + " now", {})]).toEqual(["unsure", "unsure", "unsure"]);
  expect(on(at("rboth"), { limit: 8 }).locked).toBe("unsure");
  expect(on(at("url")).params).toEqual([]);
  expect(on(at("url")).command).toContain("https://example.com/\u6587\u6863/a b?q=\u4e2d\u6587#\u8282");
  expect(on(at("idn")).params).toEqual([["site", "xn--pple-43d.com"]]);
  expect(on(at("at")).params).toEqual([["site", "evil.com"]]);
  expect(on(at("idn"), { url: "https://apple.com/x" }).locked).toBe("unsure");
});
