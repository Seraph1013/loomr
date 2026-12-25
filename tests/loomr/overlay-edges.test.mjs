import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fake, log, reset } from "./stub/herdr.mjs";
import { byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { setLang } from "../../core/i18n.js";
import { openMenu, MenuView } from "../../mods/loomr/menu.js";
import { showSettings } from "../../mods/loomr/state.js";
import { openTerminal } from "../../mods/loomr/terminal.js";
import { SettingsView } from "../../mods/loomr/settings.js";

beforeEach(() => { reset(); setLang("en"); fake.spaces = [space("sp1")]; fake.agents = [agent("t1", "idle")]; });

test("an overlay as large as what it shows has no shadow: Herdr cuts it at the edge, and grey squares are left beside the round corners", () => {
  openMenu([{ label: "One", act: "copy" }]); showSettings(); openTerminal(fake.agents[0]);
  assert.equal(log.overlays.length, 3);
  assert.ok(log.overlays.every((o) => o.frame === "none"));
  const { layout } = log.overlays[2];
  assert.deepEqual([layout.shadow, layout.radius > 0, layout.border.width], [undefined, true, 1]);
  fake.props = log.overlays[0].props;
  const menu = new MenuView(fakeCx()).render(fakeCx());
  fake.props = log.overlays[1].props;
  const settings = byId(new SettingsView(fakeCx()).render(fakeCx()), "settings-screen");
  for (const el of [menu, settings]) assert.deepEqual([el._a.rounded > 0, el._a.border, Boolean(el._a.bg), Boolean(el._a.border_color), el._a.shadow_lg], [true, 1, true, true, undefined]);
  for (const dir of ["loomr", "spec01-panel"]) for (const f of readdirSync(new URL(`../../mods/${dir}/`, import.meta.url)).filter((f) => f.endsWith(".js"))) {
    const src = readFileSync(new URL(`../../mods/${dir}/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /shadow: "/, `${dir}/${f}`);
    for (const line of src.split("\n")) if (/size_full\(\)|if \(this\.floating\)|\.when\(floating/.test(line)) assert.doesNotMatch(line, /shadow_/, `${dir}/${f}: ${line.trim().slice(0, 80)}`);
  }
});

test("Escape closes a menu and Settings: Herdr does that for an overlay of one mod, and sends the key to the terminals of a layout", () => {
  openMenu([{ label: "One", act: "copy" }]); showSettings();
  for (const o of log.overlays) assert.deepEqual([o.mod, o.layout], ["loomr", undefined]);
  const panel = readFileSync(new URL("../../mods/spec01-panel/outline-tab.js", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /layout: \{/);
});

test("the terminal's own ground is square, so it stays clear of the window's round corners", () => {
  openTerminal(fake.agents[0]);
  const { layout } = log.overlays.at(-1), inset = layout.children[1].padding;
  assert.ok(inset >= layout.radius * (1 - Math.SQRT1_2), String(inset));
});

test("the font list opens under its field: over a dialog Herdr's pointer place is the one before the dialog", () => {
  fake.props = { page: "look" };
  const v = new SettingsView(fakeCx()), field = () => byId(v.render(fakeCx()), "cus-font-open");
  field()._h.on_mouse_move({ position: { x: 510, y: 210 }, bounds: { x: 500, y: 200, width: 200, height: 32 } }, fakeCx());
  field()._h.on_click({}, { ...fakeCx(), stop_propagation() {} });
  assert.deepEqual(log.overlays.at(-1).at, { x: 500, y: 236 });
});
