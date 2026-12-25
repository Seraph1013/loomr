import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectTargets } from "../cli/modfeed/parsers.js";
import { validateOpenCheckPath } from "../cli/modfeed/win.js";

const docs = (text, there = []) => { const known = new Set(there); return detectTargets(text, { relative: true, exists: (p) => known.has(p) }).filter((h) => h.kind === "doc").map((h) => { expect(text.slice(h.start, h.end)).toBe(h.target); return h.target; }); };
const A = "E:\\My Docs\\plan one.md", B = "D:\\资料 库\\说明 二.pdf";

test("a path in quotes is read whole, spaces and Chinese included, there or not; in backticks it may be a command, so a space in its last part asks for the file", () => {
  for (const [a, b] of [['"', '"'], ["'", "'"], ["`", "`"], ["“", "”"], ["「", "」"]]) for (const p of [A, B, "E:/My Docs/a.md", "C:\\无空格\\说明.md"]) expect(docs(`写在 ${a}${p}${b} 里了`)).toEqual(a === "`" && / [^\\/]*$/.test(p) ? [] : [p]);
  for (const p of [A, B]) expect(docs(`在 \`${p}\``, [A, B])).toEqual([p]);
  expect(docs(`see "/Users/me/My Docs/a.md".`)).toEqual(["/Users/me/My Docs/a.md"]);
});

test("a path with spaces and no quotes counts only when that file is there", () => {
  expect(docs(`写好了：${A}`, [A])).toEqual([A]);
  expect(docs(`写好了：${B}。`, [B])).toEqual([B]);
  expect(docs(`写好了：${A}`)).toEqual([]);
});

test("words right behind a path are not part of it", () => {
  expect(docs(`${A} 已经更新，请看`, [A])).toEqual([A]);
  expect(docs(`${A}已经更新`, [A])).toEqual([A]);
  expect(docs("E:\\资料\\说明.md 这份要改")).toEqual(["E:\\资料\\说明.md"]);
  expect(docs(`"${A}"已经更新`)).toEqual([A]);
});

test("two paths in one sentence are two, in every mix", () => {
  expect(docs(`${A} 和 ${B} 都改了`, [A, B])).toEqual([A, B]);
  expect(docs(`"${A}" and "${B}"`)).toEqual([A, B]);
  expect(docs(`C:\\a.md 和 ${B}`, [B])).toEqual(["C:\\a.md", B]);
  expect(docs(`${A} 和 C:\\a.md`, [])).toEqual(["C:\\a.md"]);
});

test("an ordinary sentence is never a path", () => {
  for (const text of ["看 E:\\work 里的 notes.md", "打开 C:\\Windows 然后读 readme.md 就行", 'he said "read the plan.md first"', "it's in the notes.md, isn't it's", '"和/或 说明.md"', "比例 3:/4 的 a b.md", "“先看 说明.md 再说”", "`C:\\bin\\cat notes.md`", "`/usr/bin/cat my docs/a.md b.md`", "`C:\\Program Files\\x\\run.exe C\\b.md`"]) expect([text, docs(text)]).toEqual([text, []]);
});

test("the file system is asked a few times at most, and never for a share", () => {
  let n = 0; detectTargets("E:\\a b " + "c.md d ".repeat(100), { exists: () => { n++; return false; } });
  expect(n).toBeLessThanOrEqual(6);
  const asked = []; detectTargets("\\\\server\\My Share\\a.md //server/My Share/a.md", { exists: (p) => { asked.push(p); return true; } });
  expect(asked).toEqual([]);
});

test("reading a longer path opens nothing more: a kind that is not a document, and a name that hides one, are still refused", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "doc paths ")), "a b"); mkdirSync(dir);
  for (const n of ["x y.md", "run me.exe", "x.md.bat"]) writeFileSync(join(dir, n), "x");
  expect(validateOpenCheckPath(join(dir, "x y.md")).ok).toBe(true);
  for (const n of ["run me.exe", "x.md.bat", "not there.md"]) { expect(validateOpenCheckPath(join(dir, n)).ok).toBe(false); if (n !== "not there.md") expect(docs(`"${join(dir, n)}"`)).toEqual([]); }
});
