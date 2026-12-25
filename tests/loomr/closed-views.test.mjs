import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fake, reset } from "./stub/herdr.mjs";
import { InputState } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { live, forget, relabel, setLang, tr } from "../../core/i18n.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { KEY_FIND_ON } from "../../mods/loomr/resources.js";
import { KEY_STARTS } from "../../mods/loomr/desk.js";
import { watchStarts } from "../../mods/loomr/starts.js";
import { stageMod } from "../stage-mod.mjs";

const dir = mkdtempSync(join(tmpdir(), "closed-views-"));
after(() => rmSync(dir, { recursive: true, force: true }));
stageMod(fileURLToPath(new URL("../..", import.meta.url)), "spec01-panel", join(dir, "spec01-panel"));
const load = (f) => import(pathToFileURL(join(dir, "spec01-panel", f)).href);
const { default: Panel } = await load("main.js"), own = await load("core/i18n.js");

beforeEach(() => { reset(); setLang("en"); own.setLang("en"); });
const box = (text) => () => InputState.new({ placeholder: tr(text) });
const inputs = (p) => [p.search, p.outliner.editInput];
const open = (cx) => { const p = new Panel(); p.init({}, cx); return p; };

test("one box that is gone does not keep the others from the new language", () => {
  const dead = {}, alive = {};
  live(dead, "input", box("Find in chat")); live(alive, "input", box("Find in chat"));
  alive.input.set_value("typed"); dead.input.release();
  setLang("zh");
  assert.equal(relabel(), true);
  assert.deepEqual([alive.input.placeholder, alive.input.value()], [tr("Find in chat"), "typed"]);
  assert.notEqual(alive.input.placeholder, "Find in chat");
  setLang("en"); relabel();
  assert.equal(alive.input.placeholder, "Find in chat");
  forget(alive);
  setLang("zh");
  assert.equal(relabel(), false, "nobody is left to relabel");
});

test("the panel opens after an earlier one closed and the language changed, and leaves nothing behind", async () => {
  const cx = fakeCx(), first = open(cx);
  await first.close?.(cx); for (const i of inputs(first)) i.release();
  fake.shared["loomr.locale"] = "zh-CN";
  const next = open(cx); next.render(cx);
  assert.equal(next.search.placeholder, own.tr("Search threads…"));
  assert.notEqual(next.search.placeholder, "Search threads…");
  await next.close(cx);
  own.setLang("en");
  assert.equal(own.relabel(), false, "a closed panel is not in the list any more");
});

test("words typed in the outline just before its panel closes are saved", async () => {
  const cx = fakeCx(), p = open(cx), saved = [];
  const sh = p.outliner.sheet; sh.repo = "r"; sh.nodes = []; sh.dirty = true;
  p.outliner.flush = async (s) => { saved.push(s); s.dirty = false; return { ok: true }; };
  await p.close(cx);
  assert.deepEqual(saved.map((s) => s.repo), ["r"]);
});

test("a chat that closes takes its find bar with it", async () => {
  const cx = fakeCx(), v = new ChatView(cx); await cx.settle();
  v.findBar.open(cx);
  assert.equal(fake.shared[KEY_FIND_ON], true);
  v.close(cx);
  assert.equal(fake.shared[KEY_FIND_ON], false, "other views no longer leave room for it");
  setLang("zh");
  assert.equal(relabel(), false);
});

test("a Lead whose check died with its view is checked again", async () => {
  const real = Date.now; let now = real(), asked = 0;
  Date.now = () => now;
  try {
    fake.shared[KEY_STARTS] = [{ id: "s1", at: now - 60_000, agent: "claude", folder: "/r", known: [], address: "t1", up: true, failed: null }];
    const died = { spawn() { asked++; }, notify() {} };
    watchStarts(died); watchStarts(died);
    assert.equal(asked, 1, "one check at a time");
    now += 30_000; watchStarts(died);
    assert.equal(asked, 2);
  } finally { Date.now = real; }
});

test("the red of a failed label reads on every ground a card can have, in light and dark", async () => {
  const { LIGHT, DARK } = await import("../../core/design.js");
  const lum = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0.05);
  const ratio = (x, y) => Math.max(lum(x), lum(y)) / Math.min(lum(x), lum(y));
  for (const p of [LIGHT, DARK]) for (const ground of ["background", "chrome"]) for (const ink of ["blocked", "done", "unverified"]) assert.ok(ratio(p[ink], p[ground]) >= 4.5, `${ink} on ${ground}: ${ratio(p[ink], p[ground])}`);
});
