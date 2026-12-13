import { test, expect } from "bun:test";
import { extractAnchor, formatQuotePayload, hhmm, messageQuote, selectionQuote, truncate } from "../web/src/quote.js";
import { orchNames, sharedKind } from "../web/src/orch.js";

const at = (h, m) => new Date(2026, 11, 11, h, m, 30).getTime();

test("extractAnchor strips leading Markdown (heading, quote, list, emphasis, code, links) and keeps the first meaningful line", () => {
  expect(extractAnchor("## O-WEB 进展\n\n- **WEB-UI** LIVE")).toBe("O-WEB 进展");
  expect(extractAnchor("> quoted *note* here")).toBe("quoted note here");
  expect(extractAnchor("- **WEB-UI** LIVE @t9")).toBe("WEB-UI LIVE @t9");
  expect(extractAnchor("* `loomr okr` runs")).toBe("loomr okr runs");
  expect(extractAnchor("1. see [the preview](https://example.com/x) now")).toBe("see the preview now");
  expect(extractAnchor("\n\n---\n```sh\nrm -rf /\n```\n### Done")).toBe("Done");
  expect(extractAnchor("- [x] ship it")).toBe("ship it");
  expect(extractAnchor("   lots   of\tspace  ")).toBe("lots of space");
  expect(extractAnchor("")).toBe("");
  expect(extractAnchor("---\n\n```\nonly code\n```")).toBe("");
});

test("extractAnchor takes the first sentence (CJK and English) and truncates cleanly to max with …", () => {
  expect(extractAnchor("是的，右侧差 1px，已记到 **WEB-UI**。剩下的明天做。")).toBe("是的，右侧差 1px，已记到 WEB-UI");
  expect(extractAnchor("Fixed it. Next I will look at the build.")).toBe("Fixed it");
  expect(extractAnchor("version 1.2.3 is out")).toBe("version 1.2.3 is out");
  const cjk = extractAnchor("这是一段非常非常长的中文段落，没有任何句号，一直写下去，写到超过四十个字符的上限为止，看看会不会被干净地截断");
  expect(Array.from(cjk).length).toBe(40);
  expect(cjk.endsWith("…")).toBe(true);
  const en = extractAnchor("The orchestrator dispatched every worker thread before the review started");
  expect(Array.from(en).length).toBeLessThanOrEqual(40);
  expect(en).toBe("The orchestrator dispatched every…");
  expect(extractAnchor("short", 40)).toBe("short");
  expect(Array.from(extractAnchor("a".repeat(100), 10)).length).toBe(10);
});

test("truncate counts code points, never splits a surrogate pair, and leaves short text alone", () => {
  expect(truncate("😀😀😀😀😀", 3)).toBe("😀😀…");
  expect(truncate("abc", 3)).toBe("abc");
  expect(truncate("  a  b  ", 10)).toBe("a b");
});

test("formatQuotePayload: a selection reads Re: \"<phrase>\" — text (≤60 chars, no time)", () => {
  expect(formatQuotePayload({ anchor: "右侧差 1px", selected: true, ts: at(16, 22) }, "这个修了吗")).toBe('Re: "右侧差 1px" — 这个修了吗');
  const long = formatQuotePayload({ anchor: "x".repeat(200), selected: true }, "ok");
  expect(long).toBe('Re: "' + "x".repeat(59) + '…" — ok');
});

test("formatQuotePayload: a whole message reads Re [HH:MM] \"<anchor>\" — text (≤40 chars), never the full text", () => {
  expect(formatQuotePayload({ anchor: "O-WEB 进展", ts: at(16, 22) }, "展开 WEB-DIST")).toBe('Re [16:22] "O-WEB 进展" — 展开 WEB-DIST');
  expect(formatQuotePayload({ anchor: "O-WEB 进展", ts: new Date(at(9, 5)).toISOString() }, "  hi  ")).toBe('Re [09:05] "O-WEB 进展" — hi');
  expect(formatQuotePayload({ anchor: "O-WEB 进展", ts: null }, "hi")).toBe('Re "O-WEB 进展" — hi');
  expect(formatQuotePayload({ anchor: "O-WEB 进展", ts: 5 }, "hi")).toBe('Re "O-WEB 进展" — hi');
  const p = formatQuotePayload({ anchor: "y".repeat(500), ts: null }, "ok");
  expect(p).toBe('Re "' + "y".repeat(39) + '…" — ok');
  expect(formatQuotePayload({ anchor: 'say "hi"', ts: null }, "ok")).toBe(`Re "say 'hi'" — ok`);
  expect(formatQuotePayload({ anchor: "pics", ts: null }, "")).toBe('Re "pics"');
});

test("hhmm reads epoch ms, epoch seconds and ISO strings; anything else is no time", () => {
  expect(hhmm(at(7, 3))).toBe("07:03");
  expect(hhmm(Math.floor(at(23, 59) / 1000))).toBe("23:59");
  expect(hhmm(new Date(at(12, 0)).toISOString())).toBe("12:00");
  for (const x of [null, undefined, "", 0, 5, "nope", NaN]) expect(hhmm(x)).toBe("");
});

test("messageQuote / selectionQuote build the composer chip's quote", () => {
  const long = "## 标题\n\n" + "很长的正文".repeat(100);
  expect(messageQuote(long, 123)).toEqual({ anchor: "标题", ts: 123, selected: false });
  expect(messageQuote("", 1, 2)).toEqual({ anchor: "2 images", ts: 1, selected: false });
  expect(messageQuote("", 1, 0)).toBe(null);
  expect(selectionQuote("  右侧差\n 1px ")).toEqual({ anchor: "右侧差 1px", ts: null, selected: true });
  expect(selectionQuote("   ")).toBe(null);
});

test("orchNames: Chat capsules read ORCH · <engine>, #1/#2 only when engines repeat, never the raw terminal id", () => {
  expect(orchNames([{ terminal: "t1", agent: "antigravity", orch: true }, { terminal: "t2", agent: "claude-code", orch: true }, { terminal: "t2qm", agent: "antigravity", orch: true }]))
    .toEqual({ t1: "ORCH · agy #1", t2: "ORCH · claude", t2qm: "ORCH · agy #2" });
  expect(orchNames([{ terminal: "t237", agent: "antigravity", orch: true }])).toEqual({ t237: "ORCH · agy" });
  expect(orchNames([{ terminal: "t5", agent: "", orch: true }])).toEqual({ t5: "ORCH · ?" });
  expect(orchNames()).toEqual({});
  const pair = [{ terminal: "t1", agent: "antigravity", orch: true }, { terminal: "t2qm", agent: "antigravity", orch: true }];
  expect(orchNames([...pair].reverse())).toEqual(orchNames(pair)); // the working one moves to the front, its number does not
});

test("orchNames: a plain session never reads ORCH: its explicit name, else Session · <engine>; the header names a kind only when all share it", () => {
  const mixed = [{ terminal: "t2rb", agent: "antigravity", orch: true }, { terminal: "t2qk", agent: "antigravity", name: "t2qk", orch: false }, { terminal: "t2vy", agent: "claude-code", name: "nightly-1211", orch: false }, { terminal: "t2x", agent: "antigravity" }];
  expect(orchNames(mixed)).toEqual({ t2rb: "ORCH · agy", t2qk: "Session · agy #1", t2vy: "nightly-1211", t2x: "Session · agy #2" });
  expect([sharedKind(mixed), sharedKind(mixed.slice(0, 1)), sharedKind(mixed.slice(1))]).toEqual([null, "ORCH", "Session"]);
});
