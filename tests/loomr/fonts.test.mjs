// User-adjustable fonts: settings rows (ui_font, mono_font), resolution against Herdr's installed font list,
// Chinese-capable fallbacks, custom input/empty reset, and the per-element font_family the mods apply.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import {
  UI_FONT_PRESETS, MONO_FONT_PRESETS, resolveUiFont, resolveMonoFont, uiFont, monoFont, fontInUse, clearFontCache,
} from "../../mods/loomr/fonts.js";
import { clearFontCache as kitClearFontCache, uiFont as kitUiFont, monoFont as kitMonoFont, resolveUiFont as kitResolveUiFont } from "../../mods/spec01-kit/fonts.js";
import { loadConfig, setSetting, setting, KEY_CONFIG } from "../../mods/loomr/config.js";
import { SettingsView } from "../../mods/loomr/settings.js";
import { SideView } from "../../mods/loomr/side.js";
import { Composer } from "../../mods/loomr/composer.js";
import { ChatView } from "../../mods/loomr/chat.js";
import { markdownView } from "../../mods/loomr/mdblocks.js";

const HOME = "/home/test/.config/herdr-app";
const CONFIG = `${HOME}/flockbook/config.json`;
const THEME = new Proxy({}, { get: (_t, k) => `#${k}` });
const setConfig = (file) => {
  fake.shared[KEY_CONFIG] = { file, bad: false, text: JSON.stringify(file) };
  clearFontCache();
  kitClearFontCache();
};
const fontFamilyIn = (el, want, out = []) => {
  if (!el || typeof el !== "object") return out;
  if (el._a?.font_family === want) out.push(el._a.id ?? el.tag);
  (el.kids ?? []).forEach((k) => fontFamilyIn(k, want, out));
  return out;
};

beforeEach(() => {
  reset();
  clearFontCache();
  kitClearFontCache();
});

test("presets cover Chinese-capable UI fonts and monospace choices, with sane defaults", () => {
  assert.ok(UI_FONT_PRESETS.includes("Microsoft YaHei"));
  assert.ok(UI_FONT_PRESETS.includes("Noto Sans SC"));
  assert.ok(UI_FONT_PRESETS.includes("PingFang SC"));
  assert.ok(MONO_FONT_PRESETS.includes("Maple Mono NF CN"));
  assert.ok(MONO_FONT_PRESETS.includes("Cascadia Mono"));
  assert.equal(uiFont(), "Microsoft YaHei");
  assert.equal(monoFont(), "Maple Mono NF CN");
  assert.equal(fontInUse("ui_font"), null);
  assert.equal(fontInUse("mono_font"), null);
});

test("resolution matches the installed font list case-insensitively, then falls back to available families", () => {
  fake.fonts = ["Noto Sans SC", "Maple Mono NF CN", "JetBrains Mono"];
  clearFontCache();
  assert.equal(resolveUiFont("noto sans sc"), "Noto Sans SC");
  assert.equal(resolveMonoFont("maple mono nf cn"), "Maple Mono NF CN");
  // A missing requested font falls back to the first installed family in its kind's list.
  assert.equal(resolveUiFont("Missing Font"), "Noto Sans SC");
  assert.equal(resolveMonoFont("Missing Mono"), "Maple Mono NF CN");
  // A custom installed name is used as written.
  fake.fonts = ["My Custom UI", "My Custom Mono", "Microsoft YaHei", "Maple Mono NF CN"];
  clearFontCache();
  assert.equal(resolveUiFont("My Custom UI"), "My Custom UI");
  assert.equal(resolveMonoFont("My Custom Mono"), "My Custom Mono");
  // No catalog: trust the requested name, else the kind's default.
  fake.fonts = [];
  clearFontCache();
  assert.equal(resolveUiFont("My Custom UI"), "My Custom UI");
  assert.equal(resolveUiFont("  "), "Microsoft YaHei");
  assert.equal(resolveMonoFont(""), "Maple Mono NF CN");
});

test("fallbacks prefer Chinese-capable families when the chosen font is missing", () => {
  setConfig({ ui_font: "Absent UI", mono_font: "Absent Mono" });
  fake.fonts = ["Cascadia Mono", "PingFang SC", "Noto Sans SC", "Consolas"];
  clearFontCache();
  assert.equal(uiFont(), "Noto Sans SC", "a Chinese UI family before Latin-only families");
  assert.equal(monoFont(), "Cascadia Mono", "an installed mono family first");
  assert.equal(fontInUse("ui_font"), "Noto Sans SC");
  assert.equal(fontInUse("mono_font"), "Cascadia Mono");
  // A font that matches case-insensitively is in use, not reported as missing.
  setConfig({ ui_font: "pingfang sc", mono_font: "cascadia mono" });
  clearFontCache();
  assert.equal(fontInUse("ui_font"), null);
  assert.equal(fontInUse("mono_font"), null);
});

test("spec01-kit reads the same shared config, so the panel, tabs, rail and pane use those fonts too", () => {
  setConfig({ ui_font: "Noto Sans SC", mono_font: "JetBrains Mono" });
  assert.equal(kitUiFont(), "Noto Sans SC");
  assert.equal(kitMonoFont(), "JetBrains Mono");
  assert.equal(kitResolveUiFont("Absent UI"), "Microsoft YaHei");
});

test("settings: font rows show presets, custom input and the family actually in use; a preset writes config.json", async () => {
  let file = null;
  fake.readText = (p) => (p === CONFIG ? file : null);
  fake.writeText = (p, text) => { if (p !== CONFIG) return null; file = text; return null; };
  await loadConfig();
  const cx = fakeCx(); const v = new SettingsView(cx); await cx.settle();
  let el = v.render(cx);
  const uiRow = byId(el, "set-ui_font"), monoRow = byId(el, "set-mono_font");
  assert.ok(uiRow && monoRow, "both font rows exist");
  assert.equal(textOf(byId(el, "set-ui_font-inuse")), "当前使用：Microsoft YaHei");
  assert.equal(textOf(byId(el, "set-mono_font-inuse")), "当前使用：Maple Mono NF CN");
  assert.equal(byId(el, "set-ui_font-microsoft-yahei")._a.bg, "#selected");
  assert.equal(byId(el, "set-mono_font-maple-mono-nf-cn")._a.bg, "#selected");
  assert.equal(byId(el, "set-ui_font-input").kids[0]._a.state.value(), "Microsoft YaHei");
  assert.equal(byId(el, "set-mono_font-input").kids[0]._a.state.value(), "Maple Mono NF CN");
  // A preset click saves the font and becomes the selected pill.
  byId(el, "set-ui_font-noto-sans-sc")._h.on_click({}, cx); await cx.settle();
  assert.equal(JSON.parse(file).ui_font, "Noto Sans SC");
  assert.equal(setting("ui_font"), "Noto Sans SC");
  el = v.render(cx);
  assert.equal(byId(el, "set-ui_font-noto-sans-sc")._a.bg, "#selected");
  assert.equal(textOf(byId(el, "set-ui_font-inuse")), "当前使用：Noto Sans SC");
  // Mono preset works the same way.
  byId(el, "set-mono_font-jetbrains-mono")._h.on_click({}, cx); await cx.settle();
  assert.equal(JSON.parse(file).mono_font, "JetBrains Mono");
  assert.equal(monoFont(), "JetBrains Mono");
});

test("settings: custom font text applies on Enter/blur; empty input restores the default; missing font says the fallback", async () => {
  let file = null;
  fake.readText = (p) => (p === CONFIG ? file : null);
  fake.writeText = (p, text) => { if (p !== CONFIG) return null; file = text; return null; };
  await loadConfig();
  const cx = fakeCx(); const v = new SettingsView(cx); await cx.settle();
  let el = v.render(cx);
  const state = byId(el, "set-ui_font-input").kids[0]._a.state;
  state.set_value("My Custom UI"); state._h.change({}, cx);
  state._h.submit({}, cx); await cx.settle();
  assert.equal(JSON.parse(file).ui_font, "My Custom UI");
  assert.equal(setting("ui_font"), "My Custom UI");
  // Not installed: the dialog tells the truth about the fallback.
  el = v.render(cx);
  assert.match(textOf(byId(el, "set-ui_font-inuse")), /^未找到“My Custom UI”，当前实际使用：Microsoft YaHei$/);
  assert.equal(uiFont(), "Microsoft YaHei");
  // Installed: no warning, and the custom font draws the UI.
  fake.fonts = [...fake.fonts, "My Custom UI"]; clearFontCache();
  el = v.render(cx);
  assert.equal(textOf(byId(el, "set-ui_font-inuse")), "当前使用：My Custom UI");
  assert.equal(uiFont(), "My Custom UI");
  // Empty (or whitespace) resets to the default and clears the warning.
  const state2 = byId(el, "set-ui_font-input").kids[0]._a.state;
  state2.set_value("   "); state2._h.change({}, cx);
  state2._h.submit({}, cx); await cx.settle();
  assert.equal(JSON.parse(file).ui_font, "Microsoft YaHei");
  assert.equal(setting("ui_font"), "Microsoft YaHei");
  el = v.render(cx);
  assert.equal(byId(el, "set-ui_font-input").kids[0]._a.state.value(), "Microsoft YaHei");
  assert.equal(textOf(byId(el, "set-ui_font-inuse")), "当前使用：Microsoft YaHei");
});

test("the chosen fonts are applied through font_family on rendered views and Markdown code blocks", async () => {
  setConfig({ ui_font: "Noto Sans SC", mono_font: "JetBrains Mono" });
  fake.readText = (p) => (p === CONFIG ? JSON.stringify({ ui_font: "Noto Sans SC", mono_font: "JetBrains Mono" }) : null);
  fake.fonts = ["Noto Sans SC", "JetBrains Mono", "Microsoft YaHei", "Maple Mono NF CN"];
  clearFontCache();
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t1", index: 1, name: "1", active: true, status: "idle", panes: 1, settled: false }] })];
  fake.agents = [agent("t1", "idle")];
  // Sidebar, settings and composer roots.
  const side = new SideView(fakeCx()).render(fakeCx());
  assert.deepEqual(fontFamilyIn(side, "Noto Sans SC").length > 0, true);
  assert.equal(side._a.font_family, "Noto Sans SC");
  const settings = new SettingsView(fakeCx()).render(fakeCx());
  assert.equal(settings._a.font_family, "Noto Sans SC");
  assert.equal(byId(settings, "set-ui_font-input").kids[0]._a.font_family, "Noto Sans SC");
  const cx = fakeCx(); const c = new Composer(cx); c.box(fake.agents[0]);
  assert.equal(c.render(fake.agents[0], THEME)._a.font_family, "Noto Sans SC");
  // Chat root and Markdown code box (mono font).
  fake.exec = (_cmd, args) => {
    if (args[0] !== "feed") return { code: 0, stdout: JSON.stringify({ type: "header", protocol: 1, sidecar: "0.1.0", command: args[0] }) + "\n" + JSON.stringify({ type: "end", ok: true }) + "\n", stderr: "" };
    const lines = [
      { type: "header", protocol: 1, sidecar: "0.1.0", command: "feed" },
      { type: "log", agent: "claude", path: "/l.jsonl", start: 0, size: 10, cursor: "c1" },
      { type: "splice", at: 0, count: 1 },
      { type: "row", id: "a1", k: "assistant", text: "```sh\nmake test\n```", ts: 1 },
      { type: "end", ok: true },
    ];
    return { code: 0, stdout: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", stderr: "" };
  };
  const ccx = fakeCx(); const chat = new ChatView(ccx); await ccx.settle(); chat.width = 900;
  assert.equal(chat.render(ccx)._a.font_family, "Noto Sans SC");
  const codeTree = markdownView("f", "```sh\nmake test\n```", THEME, 800);
  assert.ok(fontFamilyIn(codeTree, "JetBrains Mono").length > 0, "code blocks use the mono font");
  assert.ok(fontFamilyIn(markdownView("p", "plain text", THEME, 800), "Noto Sans SC").length > 0, "prose uses the UI font");
});
