import { expect, test } from "bun:test";
import { choiceText, commandPages, paramLines, plainly, roomFor } from "../core/command.js";
import { fill, setLang, tr } from "../core/i18n.js";

const en = (text, ...args) => fill(text, args), room = { cols: 60, rows: 10 };
test("nothing of a command is lost between its parts, and no part is taller than the room", () => {
  for (const text of ["echo ok", Array.from({ length: 25 }, (_v, i) => "line " + i).join("\n"), "x".repeat(5000), "\u4f60\u597d".repeat(400), "a\n\nb"]) {
    const pages = commandPages(text, room, en);
    expect(pages.join("\n").replace(/\n/g, "")).toBe(text.replace(/\n/g, ""));
    for (const p of pages) { expect(p.split("\n").length).toBeLessThanOrEqual(10); for (const l of p.split("\n")) expect([...l].reduce((n, c) => n + (c > "\u2e80" ? 2 : 1), 0)).toBeLessThanOrEqual(60); }
  }
});
test("long blanks are said in words and what comes after them is shown at once", () => {
  expect(plainly("echo ok" + " ".repeat(900) + "; rm x", en)).toEqual(["echo ok[900 spaces]; rm x"]);
  expect(plainly("echo ok" + "\u3000".repeat(50) + "\t; rm x", en)).toEqual(["echo ok[51 spaces]; rm x"]);
  expect(plainly("a" + "\n".repeat(80) + "rm x", en)).toEqual(["a", "[79 empty lines]", "rm x"]);
  expect(plainly(" ".repeat(300) + "rm x", en)).toEqual(["[300 spaces]rm x"]);
  expect(plainly("if a:\n        b = 1\n\n    c  # d", en)).toEqual(["if a:", "        b = 1", "", "    c  # d"]);
  expect(plainly("a\tb", en)).toEqual(["a\u21e5   b"]);
});
test("a small window gives small parts, never none", () => {
  expect(roomFor({ w: 320, h: 300 }, 400)).toEqual({ cols: 29, rows: 4 });
  expect(roomFor({ w: 1600, h: 2000 }, 400).rows).toBe(24);
});
test("every setting is said, a known one in the person's language, an unknown one by its name", () => {
  setLang("zh");
  try {
    expect(paramLines([["replace_all", "true"], ["run_in_background", "true"], ["dangerouslyDisableSandbox", "true"], ["sandbox_permissions", "require_escalated"], ["workdir", "C:/x"], ["frob", "7"]], tr)).toEqual(["\u5168\u90e8\u66ff\u6362\uff1a\u6587\u4ef6\u91cc\u6240\u6709\u76f8\u540c\u7684\u5730\u65b9\u90fd\u4f1a\u6539", "\u5728\u540e\u53f0\u8fd0\u884c", "\u4e0d\u53d7\u6c99\u7bb1\u9650\u5236", "\u6c99\u7bb1\uff1a\u4e0d\u53d7\u6c99\u7bb1\u9650\u5236", "\u5de5\u4f5c\u76ee\u5f55\uff1aC:/x", "\u53e6\u6709\u53c2\u6570 frob\uff1a7"]);
  } finally { setLang("en"); }
});
test("a choice that repeats a long command is cut in the middle; other choices are not", () => {
  const cmd = "x".repeat(900), long = "Yes, and don't ask again for commands that start with `" + cmd + "` (p)";
  expect(choiceText(long, "$ " + cmd).length).toBeLessThan(125);
  expect(choiceText(long, "$ " + cmd).endsWith("` (p)")).toBe(true);
  expect(choiceText(long)).toBe(long);
  expect(choiceText(long, "$ y" + cmd)).toBe(long);
});
