import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { LIGHT, DARK } from "../../core/design.js";
import { MARK, MARK_CURRENT, isLight, paper } from "../../mods/loomr/paper.js";

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const grey = (hex) => new Set(rgb(hex)).size === 1;
const lum = (hex) => { const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const MARKS = ["done", "blocked", "unverified"];
const dir = new URL("../../mods/loomr/", import.meta.url);
const sources = readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(new URL(f, dir), "utf8")]);

test("both palettes: every colour a pure grey but the marks: a red, a green and an amber", () => {
  assert.deepEqual(Object.keys(LIGHT).sort(), Object.keys(DARK).sort());
  for (const p of [LIGHT, DARK]) {
    for (const [k, v] of Object.entries(p)) {
      assert.match(v, k === "scrim" ? /^#[0-9a-f]{8}$/ : /^#[0-9a-f]{6}$/, k);
      if (!MARKS.includes(k)) assert.ok(grey(v), `${k} ${v} has a hue`);
    }
    const [r, g, b] = rgb(p.blocked), [r2, g2, b2] = rgb(p.done);
    assert.ok(r > g && r > b, "blocked is red");
    assert.ok(g2 > r2 && g2 > b2, "done is green");
  }
});

test("light is white paper with a light press for depth; words read on it in both", () => {
  for (const k of ["background", "canvas", "float"]) assert.equal(LIGHT[k], "#ffffff", k);
  assert.ok(lum(LIGHT.chrome) < lum(LIGHT.background) && lum(LIGHT.chrome) > lum(LIGHT.raised), "the side columns are a shade under the paper");
  const steps = ["background", "raised", "hover", "selected"];
  for (let i = 1; i < steps.length; i++) {
    assert.ok(lum(LIGHT[steps[i]]) < lum(LIGHT[steps[i - 1]]), `light: ${steps[i]} is a step down`);
    assert.ok(lum(DARK[steps[i]]) > lum(DARK[steps[i - 1]]), `dark: ${steps[i]} is a step up`);
  }
  assert.ok(lum(LIGHT.selected) > 0.8, "the darkest fill is still a light one");
  for (const p of [LIGHT, DARK]) for (const bg of ["background", "raised", "selected"]) {
    assert.ok(contrast(p.foreground, p[bg]) >= 7, `ink on ${bg}`);
    assert.ok(contrast(p.muted, p[bg]) >= 4.5, `muted on ${bg}: ${contrast(p.muted, p[bg])}`);
  }
});

test("theme: light or dark by Herdr's background, whatever hue that theme has; an unreadable one passes through", () => {
  assert.equal(paper({ background: "#ffffff", accent: "#5e6ad2" }), LIGHT);
  assert.equal(paper({ background: "#fdf6e3ff", accent: "#268bd2" }), LIGHT);
  assert.equal(paper({ background: "#202020" }), DARK);
  assert.equal(paper({ background: "#1a1b26", accent: "#7aa2f7" }), DARK);
  assert.deepEqual([isLight("red"), isLight(undefined)], [null, null]);
  const odd = { background: "oklch(1 0 0)" };
  assert.equal(paper(odd), odd);
});

test("no view goes round the palette: theme() from paper.js, only its tokens, no hue written in a source", () => {
  for (const [f, src] of sources) {
    if (f !== "paper.js") {
      for (const [, names] of src.matchAll(/import\s*{([^}]*)}\s*from\s*"herdr"/g)) assert.doesNotMatch(names, /\btheme\b/, `${f} takes Herdr's theme`);
      for (const [hex] of src.matchAll(/#[0-9a-f]{6}(?:[0-9a-f]{2})?\b/gi)) assert.ok(grey(hex), `${f}: ${hex}`);
    }
    for (const [, call] of src.matchAll(/(?:bg|text_color|border_color)\(([^()]*)\)/g))
      for (const [, token] of call.matchAll(/\bt\.([a-z_]+)/g)) assert.ok(token in LIGHT, `${f}: t.${token} is not in the palette`);
  }
  assert.ok(grey(MARK) && grey(MARK_CURRENT), "the find marks are grey too");
});

test("red and green stay on small marks: never words, borders, or a large fill; the one badge is top.js alertMark", () => {
  let marks = 0, badges = 0;
  for (const [f, src] of sources) for (const line of src.split(/\r?\n/)) {
    badges += line.match(/\bD\.badge\(/g)?.length ?? 0;
    if (!/\bt\.(blocked|done)\b/.test(line)) continue;
    assert.doesNotMatch(line, /border_color\([^)]*t\.(blocked|done)/, `${f}: ${line.trim()}`);
    const fill = /\bbg\([^)]*t\.(blocked|done)/.test(line), small13 = /\.size\((?:[1-9]|1[0-3])\)[^;]*\.bg\([^)]*t\.(blocked|done)/.test(line);
    assert.ok(!fill || small13, `${f}: a fill larger than a mark: ${line.trim()}`);
    for (const part of line.split(/(?=\b(?:D\.)?dot\(|\bdiv\(\)(?!\S*, )|\bsvg\(|h_flex\(\)|v_flex\(\))/).filter((x) => /\bt\.(blocked|done)\b/.test(x))) {
      const dot = /^(?:D\.)?dot\(/.test(part), icon = /^svg\(/.test(part) && /\.size\(ICON_SIZE\)/.test(part), small = Number(/\.size\(([\d.]+)\)/.exec(part)?.[1]) <= 13 && !/text_color\([^)]*t\.(blocked|done)/.test(part);
      assert.ok(dot || icon || small, `${f}: a dot, an icon or a mark of at most 13 px: ${part.trim()}`);
      marks++;
    }
  }
  assert.ok(marks >= 5, "the marks were found");
  assert.equal(badges, 1, "one badge, used once");
});
test("no rule lines between areas: headers, the settings list and the terminal's bar are set apart by space", () => {
  const rule = { "settings.js": /border_[rb]\(1\)/, "resources.js": /border_[rb]\(1\)/, "termbar.js": /border/, "menu.js": /bg\(t\.border\)/ };
  for (const [f, re] of Object.entries(rule)) assert.doesNotMatch(sources.find(([n]) => n === f)[1], re, f);
});
