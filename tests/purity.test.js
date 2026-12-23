import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative as nativeRelative } from "node:path";

const relative = (from, to) => nativeRelative(from, to).replaceAll("\\", "/");
const ROOT = join(import.meta.dir, "..");
const js = new Bun.Transpiler({ loader: "js" });
const read = (f) => readFileSync(join(ROOT, f), "utf8");

const CORE = readdirSync(join(ROOT, "core"), { recursive: true }).filter((f) => /\.m?js$/.test(f)).map((f) => "core/" + f).sort();

const imports = (src) => js.scanImports(src).map((i) => i.path);
const outside = (file, spec) => !/^\.\.?\//.test(spec) || !relative(ROOT, join(ROOT, dirname(file), spec)).startsWith("core/");
const BANNED = new RegExp([
  "(?<![\\w$.])(?:Bun|process|globalThis|self|window|document|navigator|location|localStorage|sessionStorage|indexedDB|require|module|WebSocket|XMLHttpRequest|EventSource|Worker|eval|Function|fetch|crypto|performance|setTimeout|setInterval|setImmediate|clearTimeout|clearInterval|queueMicrotask|requestAnimationFrame|requestIdleCallback)(?![\\w$])",
  "(?<![\\w$.])import\\s*\\(",
  "(?<![\\w$.])Date\\s*\\.\\s*now(?![\\w$])", "(?<![\\w$.])Math\\s*\\.\\s*random(?![\\w$])",
  "(?<![\\w$.])new\\s+Date\\s*\\(\\s*\\)", "(?<![\\w$.]|new\\s)Date\\s*\\(",
].join("|"), "g");
const code = (src) => js.transformSync(src).replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\$]|\$(?!\{))*(?:\$\{|`)|\}(?:\\.|[^`\\$]|\$(?!\{))*(?:\$\{|`)/g, (s) => s[0] + s.slice(-2).replace(/^[^$]/, "").padStart(s.at(-1) === "{" ? 2 : 1, ""));
const isKey = (text, at, len) => /[{,]\s*$/.test(text.slice(0, at)) && /^\s*:/.test(text.slice(at + len));
const impurities = (file, src) => {
  const text = code(src);
  return [...imports(src).filter((p) => outside(file, p)).map((p) => "import " + p), ...[...text.matchAll(BANNED)].filter((m) => !isKey(text, m.index, m[0].length)).map((m) => m[0].replace(/\s+/g, " "))];
};

function closure(entry, load = read) {
  const done = new Set(), path = [], out = [];
  const visit = (at) => {
    if (path.includes(at)) throw new Error("import cycle: " + [...path.slice(path.indexOf(at)), at].join(" -> "));
    if (done.has(at)) return;
    path.push(at); out.push(at);
    for (const p of imports(load(at))) if (!outside(at, p)) visit(relative(ROOT, join(ROOT, dirname(at), p)));
    path.pop(); done.add(at);
  };
  visit(entry);
  return out;
}

test("core/ holds the kernel: every pure module the shells share", () => {
  for (const f of ["core/view.js", "core/herd.js", "core/agylog.js", "core/outline.js", "core/slash.js", "core/manifold.js", "core/contract.js", "core/policy.js", "core/ratchet.js", "core/bot-contract.js", "core/bot-spike.js", "core/version.js", "core/ledger.js", "core/reconciler.js"]) expect(CORE).toContain(f);
});

for (const entry of CORE) test("pure, with all it imports: " + entry, () => {
  const files = closure(entry);
  expect(files.map((f) => [f, impurities(f, read(f))]).filter(([, found]) => found.length)).toEqual([]);
});

test("core/manifold.js imports nothing: the kernel's health gate is arithmetic alone", () => {
  expect(imports(read("core/manifold.js"))).toEqual([]);
});

test("the scan sees every way in, and is not fooled by comments or look-alike names", () => {
  const at = "core/x.js";
  for (const [src, found] of [
    ['import fs from "node:fs";', ["import node:fs"]], ['import { spawn } from "node:child_process";', ["import node:child_process"]], ['import "node:net";', ["import node:net"]],
    ['import { readFileSync } from "fs";', ["import fs"]], ['export { readFileSync } from "node:fs";', ["import node:fs"]], ['import { signal } from "solid-js";', ["import solid-js"]],
    ['import { run } from "../cli/feed.js";', ["import ../cli/feed.js"]], ['import { a } from "../mods/loomr/leads.js";', ["import ../mods/loomr/leads.js"]], ['import { b } from "../web/src/rail.js";', ["import ../web/src/rail.js"]],
    ['const fs = await import("node:fs");', ["import node:fs", "import("]], ['const n = "./a.js"; export const m = () => import(n);', ["import("]], ['const fs = require("node:fs");', ["import node:fs", "require"]],
    ['export const p = Bun.spawn(["ls"]);', ["Bun"]], ['export const { spawn } = Bun;', ["Bun"]], ['export const r = () => fetch("/x");', ["fetch"]], ['export const r = () => globalThis.fetch("/x");', ["globalThis"]],
    ["export const e = process.env.HOME;", ["process"]], ["export const t = Date.now();", ["Date.now"]], ["export const t = () => new Date().toISOString();", ["new Date()"]], ["export const t = Date();", ["Date("]],
    ["export const r = Math.random() < 0.5;", ["Math.random"]], ["export const t = performance.now();", ["performance"]], ['export const u = crypto.randomUUID();', ["crypto"]],
    ["export const later = (f) => setTimeout(f, 1);", ["setTimeout"]], ["export const w = window.innerWidth;", ["window"]], ['export const k = localStorage.getItem("k");', ["localStorage"]], ["export const h = location.href;", ["location"]],
    ["export const s = (x) => `${x} at ${Date.now()}`;", ["Date.now"]], ["export const o = { process };", ["process"]], ["export const o = (a, b) => (a ? process : b);", ["process"]],
  ]) expect([src, impurities(at, src)]).toEqual([src, found]);
  for (const src of [
    '// fetch("x"), Bun.spawn, Date.now(), import "node:fs"\nexport const a = 1;', 'import { b } from "./b.js";\nexport const prefetch = (x) => x.fetch + x.fetchAll + x.process + b;',
    "export const processed = 1, evaluate = 2, Dated = 3, nowish = 4;", "export const at = (ms) => new Date(ms).toISOString(), parse = (s) => Date.parse(s);", 'import { c } from "./sub/c.js";\nexport const d = c;',
    "export const age = (ts, now) => now - ts, pick = (xs, rand) => xs[Math.floor(rand() * xs.length)];",
    'export const sh = (d) => ["sh", "-c", \'cd "$0" || eval "$1"\', d], tpl = (x) => `fetch ${x} with Bun, then process`;', "export const entry = (owner) => ({ kind: \"agy\", process: owner });",
  ]) expect([src, impurities(at, src)]).toEqual([src, []]);
});

test("closure() walks every import once and throws on a cycle, naming it", () => {
  const fake = { "core/a.js": 'import { b } from "./b.js";\nimport { c } from "./c.js";', "core/b.js": 'import { c } from "./c.js";', "core/c.js": "export const c = 1;", "core/d.js": 'import "./e.js";', "core/e.js": 'export * from "./d.js";', "core/s.js": 'import "./s.js";' };
  expect(closure("core/a.js", (f) => fake[f])).toEqual(["core/a.js", "core/b.js", "core/c.js"]);
  expect(() => closure("core/d.js", (f) => fake[f])).toThrow("import cycle: core/d.js -> core/e.js -> core/d.js");
  expect(() => closure("core/s.js", (f) => fake[f])).toThrow("import cycle: core/s.js -> core/s.js");
  expect(closure("core/o.js", () => 'import { f } from "../cli/feed.js";\nimport fs from "node:fs";')).toEqual(["core/o.js"]);
});
