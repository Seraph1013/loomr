// The brand: one woven-knot mark and one round-cap wordmark on the web rail, the favicon, the Herdr mod's rail and the
// README. Zero hue everywhere, and the knot's gaps are cut out, never painted, so no background shows a box behind it.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(import.meta.dir, "..", p), "utf8");
const paths = (svg) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
const KNOT = paths(read("assets/loomr-mark.svg"));
const favicon = (html) => decodeURIComponent(html.match(/<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,([^"]+)">/)?.[1] ?? "");

test("the web rail's Brand draws the mark and the wordmark, named Loomr", () => {
  const herd = read("web/src/herd.jsx"), icons = read("web/src/icons.jsx");
  const brand = herd.slice(herd.indexOf("export const Brand"), herd.indexOf("export function SyncState"));
  expect(brand).toContain('role="img" aria-label="Loomr"');
  expect(brand).toContain("<LoomrMark ");
  expect(brand).toContain("<LoomrWordmark ");
  expect(KNOT).toHaveLength(2);
  for (const d of KNOT) expect(icons).toContain(d);
});

test("the page and its built file carry the mark as an inline SVG favicon", () => {
  for (const f of ["web/index.html", "web/dist/index.html"]) {
    const svg = favicon(read(f));
    expect(svg).toStartWith("<svg ");
    for (const d of KNOT) expect(svg).toContain(d);
  }
});

test("the Herdr rail's Loomr row uses icons/loomr.svg, drawn in currentColor alone", () => {
  const svg = read("mods/loomr/icons/loomr.svg");
  expect(paths(svg)).toHaveLength(1);
  expect(svg).toContain('fill="currentColor"');
  expect(read("mods/loomr/side.js")).toContain('row("side-loomr", "loomr", "Loomr"');
});

test("the README opens with the logo, and every asset is pure grey vector art", () => {
  expect(read("README.md").split("\n# Loomr\n")[0]).toContain('src="assets/loomr-logo.svg"');
  for (const d of KNOT) expect(read("assets/loomr-logo.svg")).toContain(d);
  for (const svg of [read("assets/loomr-mark.svg"), read("assets/loomr-logo.svg"), read("mods/loomr/icons/loomr.svg"), favicon(read("web/index.html"))]) {
    expect(svg).not.toMatch(/<(image|text|mask|filter)\b/);
    for (const [, hex] of svg.matchAll(/#([0-9a-f]{3,6})\b/gi)) expect(new Set(hex.length === 3 ? hex : hex.match(/../g)).size).toBe(1);
  }
});
