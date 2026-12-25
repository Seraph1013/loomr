import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset, overlayProps } from "./stub/herdr.mjs";
import { setLang } from "../../core/i18n.js";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { setting, loadConfig, setSetting, configBad, textScale, DEFAULTS, KEY_CONFIG } from "../../mods/loomr/config.js";
import { SettingsView, SETTINGS, PAGES } from "../../mods/loomr/settings.js";
import { SideView } from "../../mods/loomr/side.js";
import { Composer } from "../../mods/loomr/composer.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { command } from "../../mods/loomr/top.js";
import { KEY_SCREEN, shownScreen } from "../../mods/loomr/state.js";
import { tabItems, act } from "../../mods/loomr/menu.js";
import * as sidecar from "../../mods/loomr/sidecar.js";

const HOME = "/home/test/.config/herdr-app";
const CONFIG = `${HOME}/flockbook/config.json`;
const jl = (...lines) => ({ code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" });
const header = (cmd) => ({ type: "header", protocol: 1, sidecar: "0.1.0", cmd });
const end = (ok = true) => ({ type: "end", ok });
const t = new Proxy({}, { get: (_t, k) => `#${k}` });

let file;
beforeEach(() => {
  reset(); setLang("en"); file = null;
  fake.readText = (p) => (p === CONFIG ? file : null);
  fake.writeText = (p, text, expected) => {
    if (p !== CONFIG) return null;
    if (expected !== file) throw new Error("stale");
    file = text; return null;
  };
  fake.exec = (_c, args) => jl(header(args[0]), end());
  fake.spaces = [space("sp1")];
  fake.agents = [agent("t1", "idle")];
});

const opt = (el, key, value) => byId(el, `set-${key}-${value}`);
const press = (el) => el._h.on_click({}, fakeCx());
const nodes = (el) => { const all = []; (function walk(n) { if (!n || typeof n !== "object") return; all.push(n); (n.kids ?? []).forEach(walk); })(el); return all; };

test("no config.json: every setting is its default, and nothing is written", async () => {
  await loadConfig();
  assert.deepEqual(DEFAULTS, { orchestrator_mode: true, text_size: "default", status_row: "show", remote_helper: "ask", language: "auto" });
  for (const [k, v] of Object.entries(DEFAULTS)) assert.equal(setting(k), v, k);
  assert.equal(configBad(), false);
  assert.equal(log.writes.length, 0, "opening Flockbook never creates the file");
});

test("a partial file, or a value that is not one of the choices, is the default for that key", async () => {
  file = JSON.stringify({ status_row: "hide", remote_helper: "always", orchestrator_mode: "no" });
  await loadConfig();
  assert.equal(setting("status_row"), "hide");
  assert.equal(setting("remote_helper"), "ask");
  assert.equal(setting("orchestrator_mode"), true);
});

test("a config.json that is not JSON: defaults, a warning, and the file is left alone", async () => {
  file = "{ orchestrator_mode: false";
  const v = new SettingsView(fakeCx());
  await loadConfig();
  assert.equal(configBad(), true);
  assert.equal(setting("orchestrator_mode"), true);
  const el = v.render(fakeCx());
  assert.match(textOf(byId(el, "set-bad")), /could not be read/);
  assert.equal(await setSetting("orchestrator_mode", false), false);
  assert.equal(file, "{ orchestrator_mode: false", "a file the person broke is theirs to fix");
});

test("Quiet Lead chat is on by default, and toggles in config.json", async () => {
  file = JSON.stringify({ mine: 1 });
  await loadConfig();
  const v = new SettingsView(fakeCx());
  let el = v.render(fakeCx());
  assert.match(textOf(byId(el, "set-orchestrator_mode")), /^Quiet Lead chat A Lead's chat folds/);
  assert.equal(opt(el, "orchestrator_mode", "on")._a.bg, "#float");
  press(opt(el, "orchestrator_mode", "off"));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(JSON.parse(file), { mine: 1, orchestrator_mode: false });
  assert.equal(setting("orchestrator_mode"), false);
});

test("text size: three choices under Chat; Large writes the file and scales the chat to 18 px", async () => {
  file = JSON.stringify({ mine: 1 });
  await loadConfig();
  assert.equal(textScale(), 1, "the default is 16 px");
  const v = new SettingsView(fakeCx());
  let el = v.render(fakeCx());
  for (const x of ["small", "default", "large"]) assert.ok(opt(el, "text_size", x), x);
  assert.equal(opt(el, "text_size", "default")._a.bg, "#float");
  press(opt(el, "text_size", "large"));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(JSON.parse(file), { mine: 1, text_size: "large" });
  assert.equal(textScale(), 18 / 16);
  file = JSON.stringify({ text_size: "huge" });
  await loadConfig();
  assert.equal(textScale(), 1, "a value that is not a choice is the default");
});

test("text size keys: ⌥⌘- and ⌥⌘= step through Small, Default, Large without wrapping; ⌥⌘0 resets", async () => {
  file = JSON.stringify({ mine: 1 });
  await loadConfig();
  assert.equal(await command("text-larger"), true);
  assert.equal(setting("text_size"), "large");
  assert.equal(await command("text-larger"), false, "Large is the end");
  assert.equal(await command("text-default"), true);
  assert.equal(await command("text-smaller"), true);
  assert.equal(setting("text_size"), "small");
  assert.equal(await command("text-smaller"), false, "Small is the end");
  assert.deepEqual(JSON.parse(file), { mine: 1, text_size: "small" });
});

test("a change keeps the other keys and every view sees it at once", async () => {
  file = JSON.stringify({ mine: 1 });
  await loadConfig();
  const v = new SettingsView(fakeCx());
  let el = v.render(fakeCx());
  assert.equal(opt(el, "status_row", "show")._a.bg, "#float");
  press(opt(el, "status_row", "hide"));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(JSON.parse(file), { mine: 1, status_row: "hide" });
  assert.equal(setting("status_row"), "hide");
  assert.ok(log.shared.some(([k]) => k === KEY_CONFIG), "shared, so the other copies redraw");
  el = v.render(fakeCx());
  assert.equal(opt(el, "status_row", "hide")._a.bg, "#float");
  file = JSON.stringify({ mine: 2 });
  assert.equal(await setSetting("remote_helper", "never"), true);
  assert.deepEqual(JSON.parse(file), { mine: 2, remote_helper: "never" });
});

test("settings layout: four pages at the left, the shown one marked; choices are buttons in one track, reached by Tab in order", async () => {
  await loadConfig();
  const v = new SettingsView(fakeCx());
  let el = v.render(fakeCx());
  assert.deepEqual(PAGES.map(([id]) => id), ["general", "look", "layout", "buttons"]);
  for (const [id] of PAGES) assert.equal(byId(el, `set-nav-${id}`)._a.aria_selected, id === "general", id);
  assert.match(textOf(byId(el, "settings-head")), /^General/);
  assert.equal(textOf(byId(el, "settings-foot")), "Saved by itself. Changes apply at once.");
  const opts = nodes(el).filter((n) => /^set-(language|orchestrator_mode|text_size|status_row|remote_helper)-/.test(n._a?.id ?? "") && n._h?.on_click);
  assert.equal(opts.length, 12);
  for (const n of opts) assert.equal(n._a.tab_index, 0, n._a.id);
  assert.deepEqual(opts.map((n) => n._a.id.split("-")[1]), ["language", "language", "language", "orchestrator_mode", "orchestrator_mode", "text_size", "text_size", "text_size", "status_row", "status_row", "remote_helper", "remote_helper"]);
  for (const [id, , title] of PAGES.slice(1)) {
    press(byId(el, `set-nav-${id}`)); el = v.render(fakeCx());
    assert.match(textOf(byId(el, "settings-head")), new RegExp("^" + title));
    assert.ok(byId(el, "cus-open") && byId(el, "cus-reset"), id);
  }
});

test("a narrow window: the pages at the left are icons with their name in the hint", () => {
  const v = new SettingsView(fakeCx()); v.width = 600;
  const nav = byId(v.render(fakeCx()), "set-nav-look");
  assert.equal(textOf(nav), ""); assert.equal(nav._a.tooltip, "Look");
});

const settingsDialogs = () => log.overlays.filter((o) => overlayProps(o).view === "settings");
function assertDialog(o) {
  assert.equal(o.mod, "loomr");
  assert.equal(o.kind, "dialog");
  assert.equal(o.frame, "none");
  assert.ok(!o.modal);
}

test("the sidebar has a Settings row at the bottom; it and the key command open the settings dialog", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  const ids = el.kids.map((k) => k?._a?.id);
  const at = ids.indexOf("side-loomr");
  assert.ok(at > 0 && at === ids.length - 1, ids.join(","));
  press(byId(el, "side-loomr"));
  assert.equal(settingsDialogs().length, 1);
  assertDialog(settingsDialogs()[0]);
  command("settings");
  assert.equal(settingsDialogs().length, 2);
  assert.deepEqual(log.closed, ["o1"]);
});

test("the settings dialog: close button and reopen", () => {
  press(byId(new SideView(fakeCx()).render(fakeCx()), "side-loomr"));
  fake.props = { view: "settings", overlay: "o1" };
  const v = new SettingsView(fakeCx());
  const el = v.render(fakeCx());
  press(byId(el, "settings-close"));
  assert.deepEqual(log.closed, ["o1"]);
  v.close(fakeCx());
  command("settings");
  assert.equal(settingsDialogs().length, 2);
});

test("older saved screens (settings, needs, overview) fall back to chat", () => {
  for (const s of ["settings", "needs", "overview"]) {
    fake.shared[KEY_SCREEN] = s;
    assert.equal(shownScreen(), "chat", s);
  }
  fake.shared[KEY_SCREEN] = "tab";
  assert.equal(shownScreen(), "tab");
});

test("status row: Show by default, Hide leaves them out of the reply box", async () => {
  const status = { type: "status", tags: [{ kind: "model", text: "Opus 5.5" }] };
  const c = new Composer(fakeCx());
  c.status.set("t1", status);
  await loadConfig();
  assert.ok(byId(c.render(fake.agents[0], t), "tags"));
  await setSetting("status_row", "hide");
  assert.equal(byId(c.render(fake.agents[0], t), "tags"), null);
  assert.ok(byId(c.render(fake.agents[0], t), "box"), "the reply box stays");
});

test("every sidecar call names this app's home, so the helper reads the same config.json", async () => {
  await sidecar.feed("t1");
  await sidecar.installHelper("box", "00");
  await sidecar.send("t1", "--home");
  for (const [, a] of log.exec) {
    const i = a.lastIndexOf("--home");
    assert.ok(i > 0 && a[i + 1] === HOME, a.join(" "));
  }
  const send = log.exec[2][1];
  assert.equal(send.lastIndexOf("--home"), send.length - 2);
});

test("helper on other machines, Never: the chat says it is off in one plain line, no install card", async () => {
  fake.spaces = [space("sp1", { machine: "box" })];
  fake.agents = [agent("box/t7", "idle")];
  const OFF = "Flockbook does not run its helper on other machines. To change it: Flockbook settings, Helper on other machines: Ask.";
  fake.exec = (_c, args) => jl(header(args[0]), { type: "error", code: "remote-off", message: OFF }, end(false));
  const cx = fakeCx(); const v = new ChatView(cx); await cx.settle(); v.width = 900;
  const text = textOf(v.render(cx));
  assert.match(text, /Flockbook does not run its helper on other machines/);
  assert.doesNotMatch(text, /Install/);
});

test("helper on other machines, Never: the tab menu has no Remove helper", async () => {
  fake.spaces = [space("sp1", { machine: "box", tabs: [{ id: "a", active: true }] })];
  fake.agents = [agent("box/t7", "idle", { tab: "a" })];
  const tab = fake.spaces[0].tabs[0];
  await loadConfig();
  assert.ok(tabItems(tab, { agent: fake.agents[0], list: [tab] }).some((i) => i?.act === "remove-helper"));
  await setSetting("remote_helper", "never");
  const items = tabItems(tab, { agent: fake.agents[0], list: [tab] });
  assert.ok(!items.some((i) => i?.act === "remove-helper"));
  const hint = items.find((i) => i?.act === "settings");
  assert.match(hint.label, /choose Ask in Flockbook settings first/);
  act(hint);
  assertDialog(log.overlays.at(-1));
});

test("the words: Status row names model, effort and context; Never says how to remove a helper", () => {
  const about = Object.fromEntries(SETTINGS.map((s) => [s.key, s.about]));
  assert.match(about.status_row, /^The model, effort and context at the bottom/);
  assert.match(about.remote_helper, /installs the chat helper there/);
  assert.doesNotMatch(about.remote_helper, /Flockbook/);
  assert.match(about.remote_helper, /To remove a helper that is already there, choose Ask first\./);
});

test("a setting's words keep a readable width: with no room beside them its buttons go below", () => {
  const line = byId(new SettingsView(fakeCx()).render(fakeCx()), "set-language");
  assert.ok("flex_wrap" in line._a); assert.ok(line.kids[0]._a.min_w >= 160);
  fake.props = { page: "buttons" };
  const locked = byId(new SettingsView(fakeCx()).render(fakeCx()), "cus-locked");
  assert.deepEqual([locked.kids[1]._a.min_w, locked.kids[1]._a.whitespace_normal === undefined && !("whitespace_normal" in locked.kids[1]._a)], [0, false]);
});
