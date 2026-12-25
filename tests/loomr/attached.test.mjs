import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { withFiles } from "../../core/herd.js";
import { picsOf, saidText, splitAttached } from "../../mods/loomr/pictures.js";
import { rowHeight } from "../../mods/loomr/estimate.js";
import { picture } from "../../mods/loomr/sidecar.js";

beforeEach(reset);
const A = "E:\\My Pics\\\u56fe \u4e00.png", B = "/Users/me/it's here.jpg";

test("pictures the reply box put behind a message are found again, and only they", () => {
  assert.deepEqual(splitAttached(withFiles("look here", [A, B])), { text: "look here", files: [A, B] });
  assert.deepEqual(splitAttached(withFiles("", [A])), { text: "", files: [A] });
  for (const text of ["no picture", "see 'notes.md'", "logo.png", "'E:\\a.png' is wrong", "x 'E:\\a.exe'", "\\\\server\\share\\a.png", "it's a.png", "https://x.test/a.png"]) assert.equal(splitAttached(text), null, text);
});

test("only the person's own message shows them; a worker's note and an answer keep their words", () => {
  const text = withFiles("look", [A]), row = { k: "user", text };
  assert.deepEqual([saidText(row), picsOf(row).map((p) => p.file)], ["look", [A]]);
  assert.equal(row.text, text, "what was sent is left as it is: copying and the receipts read it");
  for (const other of [{ k: "user", from: "t2", text }, { k: "assistant", text }]) assert.deepEqual([saidText(other), picsOf(other)], [text, undefined]);
  assert.equal(rowHeight(row, 700), rowHeight({ k: "user", text: "look" }, 700) + 4 + 120);
});

test("the picture is copied into the app's own folder, never through a shell; one that is gone is said to be", async () => {
  const was = fake.window; fake.window = { platform: "windows" }; let code = 1;
  fake.exec = () => ({ code, stdout: "", stderr: "" });
  const pic = picsOf({ k: "user", text: withFiles("x", [A]) })[0], r = await picture("log", pic, { w: 1, h: 1 });
  assert.equal(r.ok, true); assert.match(r.path, /flockbook\/pictures\/own-[0-9a-f]{16}\/\u56fe \u4e00\.png$/);
  assert.deepEqual([log.exec[0][0], log.exec[0][1][0], log.exec[0][1][2]], ["robocopy", "E:\\My Pics\\.", "\u56fe \u4e00.png"]);
  code = 0; assert.equal(await picture("log", pic, null), null, "nothing was copied"); fake.window = was;
});
