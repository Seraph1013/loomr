import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownHeight, rowHeight } from "../../mods/loomr/estimate.js";
import { splitBlocks } from "../../mods/loomr/mdblocks.js";
import { TEXTS, KNOWN_MISMATCH, WIDTHS, ROWS } from "./rowgolden.texts.mjs";

const MARKDOWN = {
  short: [34, 34], latin: [118, 202], latinParas: [110, 194], softBreaks: [90, 90], cjk: [90, 146], cjkReply: [170, 254],
  inlineCode: [90, 174], nestedList: [190, 190], listAfterPara: [136, 136], heading: [168, 168], quote: [62, 62], rule: [110, 110],
  table: [129, 149], tableInText: [164, 164], code: [142, 142], codeLong: [80, 120], twoCodes: [174, 174], codeUnclosed: [114, 114],
  tildeFence: [134, 134], fenceInfo: [94, 94],
};

const ROW = {
  "user": [230, 342], "user short": [66, 66], "user images": [86, 86], "user only images": [52, 52], "user pictures": [190, 318], "user only pictures": [156, 156],
  "tools pictures": [92, 92], "tools pictures open": [244, 244], "note": [40, 40], "note open": [154, 238], "assistant": [158, 158], "assistant table": [145, 165],
  "tools": [40, 40], "tools open": [120, 120], "sep": [40, 40], "footer": [32, 32], "status": [32, 32], "perm": [44, 44],
  "question": [44, 44], "other": [32, 32],
};

test("golden: every text has its numbers, and every number its text", () => {
  assert.deepEqual(Object.keys(MARKDOWN).sort(), Object.keys(TEXTS).sort());
  assert.deepEqual(Object.keys(ROW).sort(), ROWS.map(([n]) => n).sort());
});

for (const [name, text] of Object.entries(TEXTS)) {
  test(`golden markdownHeight: ${name}`, () => {
    assert.deepEqual(WIDTHS.map((w) => markdownHeight(text, w)), MARKDOWN[name]);
  });
}

for (const [name, row, open] of ROWS) {
  test(`golden rowHeight: ${name}${open ? " (open)" : ""}`, () => {
    assert.deepEqual(WIDTHS.map((w) => rowHeight(row, w, open)), ROW[name]);
  });
}

function boxes(text) {
  const spans = [];
  markdownHeight(text, WIDTHS[0], spans);
  return {
    drawn: splitBlocks(text).filter((b) => b.k === "code").map((b) => b.text.split("\n").map((l) => l.replace(/\r$/, "")).join("\n")),
    estimated: spans.map((s) => s.lines.join("\n")),
  };
}

for (const name of Object.keys(TEXTS)) {
  const known = KNOWN_MISMATCH.has(name);
  test(`the estimate and the drawing see the same code boxes: ${name}`, known ? { todo: "known mismatch: one block parser fixes it" } : {}, () => {
    const { drawn, estimated } = boxes(TEXTS[name]);
    assert.deepEqual(estimated, drawn);
  });
}
