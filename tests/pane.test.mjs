import { test } from "node:test";
import assert from "node:assert/strict";
import { PANE, ledOf, silkPath, headerModel, paneKeys } from "../mods/spec01-pane/model.js";

test("header silk-screens the terminal id, home-relative path and branch with a status LED", () => {
  const m = headerModel({ pane: "p1", terminal: "t23g", cwd: "/Users/v/herdr-spec01", branch: "main", status: "blocked", zoomed: true, focused: true }, "/Users/v");
  assert.deepEqual(m, { pane: "p1", id: "t23g", led: "#b83b24", path: "~/herdr-spec01", branch: "main", zoomed: true, focused: true });
  assert.equal(headerModel({ pane: "p2", terminal: null, mod: "files" }, "/h").id, "files");
  assert.equal(headerModel({ pane: "p3", terminal: null }, "/h").id, "p3");
  assert.equal(headerModel({ pane: "p3", terminal: "t1" }, "/h").branch, null);
});

test("silkPath shortens only the real home prefix", () => {
  assert.equal(silkPath("/Users/v", "/Users/v"), "~");
  assert.equal(silkPath("/Users/v/x", "/Users/v"), "~/x");
  assert.equal(silkPath("/Users/vv/x", "/Users/v"), "/Users/vv/x");
  assert.equal(silkPath(null, "/Users/v"), "");
});

test("LEDs stay readable on the #141412 bezel and unknown status is an unlit LED", () => {
  assert.equal(PANE.bg, "#141412");
  assert.equal(PANE.rule, "#262624");
  assert.equal(ledOf("done"), PANE.ink);
  assert.equal(ledOf("working"), "#22a06b");
  assert.equal(ledOf(null), PANE.off);
});

test("SPLIT, ZOOM and CLOSE target this pane and ZOOM lights while zoomed", () => {
  const keys = paneKeys({ pane: "p9", zoomed: true });
  assert.deepEqual(keys.map((k) => [k.label, k.command, k.args, k.lit]), [
    ["分屏", "pane.split", { direction: "right", pane: "p9" }, false],
    ["缩放", "pane.zoom", { pane: "p9" }, true],
    ["关闭", "pane.close", { pane: "p9" }, false],
  ]);
});
