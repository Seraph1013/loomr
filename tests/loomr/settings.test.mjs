// Flockbook settings (<appHome>/flockbook/config.json) and the settings dialog (one column, Quiet Lead chat first).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { setting, loadConfig, setSetting, configBad, textScale, DEFAULTS, KEY_CONFIG } from "../../mods/loomr/config.js";
import { SettingsView, SETTINGS, SECTIONS } from "../../mods/loomr/settings.js";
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
  reset(); file = null;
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
  assert.deepEqual(DEFAULTS, { orchestrator_mode: true, text_size: "default", status_row: "show", remote_helper: "ask" });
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

test("Quiet Lead chat is the first row under CHAT, on by default, and toggles in config.json", async () => {
  file = JSON.stringify({ mine: 1 });
  await loadConfig();
  assert.equal(SECTIONS[0].parts[0][1][0], "orchestrator_mode");
  const v = new SettingsView(fakeCx());
  let el = v.render(fakeCx());
  assert.match(textOf(byId(el, "set-orchestrator_mode")), /^Quiet Lead chat A Lead's chat folds/);
  assert.equal(opt(el, "orchestrator_mode", "on")._a.bg, "#selected");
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
  assert.equal(opt(el, "text_size", "default")._a.bg, "#selected");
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
  assert.equal(opt(el, "status_row", "show")._a.bg, "#selected");
  press(opt(el, "status_row", "hide"));
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(JSON.parse(file), { mine: 1, status_row: "hide" });
  assert.equal(setting("status_row"), "hide");
  assert.ok(log.shared.some(([k]) => k === KEY_CONFIG), "shared, so the other copies redraw");
  el = v.render(fakeCx());
  assert.equal(opt(el, "status_row", "hide")._a.bg, "#selected");
  file = JSON.stringify({ mine: 2 });
  assert.equal(await setSetting("remote_helper", "never"), true);
  assert.deepEqual(JSON.parse(file), { mine: 2, remote_helper: "never" });
});

test("settings layout: one column (title and round close, sections, footer note), pill choices; keyboard-reachable top to bottom", async () => {
  await loadConfig();
  const v = new SettingsView(fakeCx());
  const el = v.render(fakeCx());
  assert.equal(byId(el, "set-nav"), null, "no side column for one page");
  assert.deepEqual([el.tag, el.kids.length], ["v", 3]);
  const head = byId(el, "settings-head");
  assert.equal(textOf(head), "Loomr Settings");
  const x = byId(head, "settings-close")._a;
  assert.deepEqual([x.size, x.rounded], [28, 14], "a round close button");
  assert.equal(textOf(byId(el, "settings-foot")), `Saved in ${CONFIG}. Changes apply at once.`);
  for (const n of nodes(el).filter((n) => /^set-(orchestrator_mode|text_size|status_row|remote_helper)-/.test(n._a?.id ?? ""))) assert.deepEqual([n._a.h, n._a.rounded], [26, 13], n._a.id);
  assert.equal(nodes(el).filter((n) => n._a?.rounded === 15 && n._a.p === 2).length, 4, "each choice group is a pill around its pills");
  const pane = byId(el, "settings-root");
  assert.ok(byId(pane, "set-orchestrator_mode") && byId(pane, "set-text_size") && byId(pane, "set-status_row") && byId(pane, "set-remote_helper"));
  for (const h of ["CHAT", "OTHER MACHINES"]) assert.ok(nodes(pane).some((n) => n.kids?.[0] === h), `heading ${h}`);
  const stops = [];
  for (const [k, a, b] of [["orchestrator_mode", "on", "off"], ["status_row", "show", "hide"], ["remote_helper", "ask", "never"]]) {
    for (const x of [a, b]) {
      const o = opt(el, k, x);
      assert.ok(o, `${k} ${x}`);
      assert.equal(typeof o._a.tab_index, "number");
      assert.ok(o._h.on_key_down);
      stops.push(o._a.tab_index);
    }
  }
  assert.deepEqual([...stops].sort((x, y) => x - y), stops, "Tab goes top to bottom");
});

const settingsDialogs = () => log.overlays.filter((o) => o.props?.view === "settings");
function assertDialog(o) {
  assert.equal(o.mod, "loomr");
  assert.equal(o.kind, "dialog");
  assert.equal(o.frame, undefined);
  assert.ok(!o.modal);
}

test("the sidebar has a Loomr row above Settings; it and the key command open the settings dialog", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  const ids = el.kids.map((k) => k?._a?.id);
  const at = ids.indexOf("side-loomr");
  assert.ok(at > 0 && at < ids.indexOf("side-settings"), ids.join(","));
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

test("status row: Show by default, Hide leaves out the chips above the reply box", async () => {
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
  assert.match(about.status_row, /^The model, effort and context above/);
  assert.match(about.remote_helper, /installs the chat helper there/);
  assert.doesNotMatch(about.remote_helper, /Flockbook/);
  assert.match(about.remote_helper, /To remove a helper that is already there, choose Ask first\./);
});
