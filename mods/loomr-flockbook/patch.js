// Builds mods/loomr-flockbook from the installed Flockbook without modifying the original.
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Atomic replace: Windows antivirus/indexers can hold a freshly written file briefly (EPERM/EBUSY).
function renameRetry(from, to) {
  let err;
  for (let i = 0; i < 50; i++) {
    try { renameSync(from, to); return; } catch (e) {
      err = e;
      if (!["EPERM", "EBUSY", "EACCES", "ENOTEMPTY", "EEXIST"].includes(e?.code)) throw e;
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); } catch {}
    }
  }
  throw err;
}

export const NAME = "loomr-flockbook";
const MARK = ".loomr-flockbook";
const CHAT_METHODS = "\n  shownRows(f = this.feed()) {\n    if (!f) return [];\n    const pure = pureOn(f.address), folds = [...this.open].filter(isFoldId).join(\"\\n\"), m = this.shown;\n    if (m && m.rows === f.rows && m.pure === pure && m.open === this.open && m.folds === folds) return m.out;\n    const out = visibleRows(f.rows, { pure, expandedFolds: this.open });\n    this.shown = { rows: f.rows, pure, open: this.open, folds, out, address: f.address };\n    if (m && m.address === f.address && m.pure !== pure) { this.split = null; this.follow = true; this.toNewest(); }\n    return out;\n  }\n  shownIndex(id, expand = true) {\n    const rows = this.shownRows(), i = shownIndexOf(rows, id);\n    if (i < 0 || rows[i].id === id || !expand) return i;\n    this.open.add(rows[i].id);\n    return this.shownRows().findIndex((r) => r.id === id);\n  }\n  fold(row, t) { return v_flex().w_full().py(CHIP_PAD_Y).child(h_flex().child(chip(t).child(foldLabel(row, this.open.has(row.id))))); }\n\n";
const ORCH_SETTING = '  { key: "orchestrator_mode", title: "Lead mode", choices: [[true, "On", "on"], [false, "Off", "off"]], about: "A Lead\'s chat folds background work (worker notes and tool calls) into one chip; click it to expand in place. A worker\'s chat always shows in full." },\n';

export const STEPS = [
  ["chat.js", "  feed() { return this.address ? this.feeds.get(this.address) : null; }\n", CHAT_METHODS + "  feed() { return this.address ? this.feeds.get(this.address) : null; }\n"],
  ["chat.js", "const i = f?.rows.findIndex((r) => r.id === id) ?? -1;", "const i = f ? this.shownIndex(id) : -1;"],
  ["chat.js", "this.feed()?.rows ?? []", "this.shownRows()", true],
  ["chat.js", "const row = this.feed()?.rows[i];", "const row = this.shownRows()[i];"],
  ["chat.js", "if (f.rows.some((r) => r.id === p.row)) {", "if (this.shownIndex(p.row) >= 0) {"],
  ["chat.js", "this.scroll.scroll_to_item(this.itemAt(added), \"top\")", "this.scroll.scroll_to_item(this.itemAt(Math.max(0, this.shownIndex(f.rows[added]?.id, false))), \"top\")"],
  ["chat.js", "this.feed()?.rows[this.rowAt(", "this.shownRows()[this.rowAt("],
  ["chat.js", "const n = this.feed()?.rows.length ?? 0;", "const n = this.shownRows().length;"],
  ["chat.js", "const items = this.items(f.rows)", "const items = this.items(this.shownRows(f))"],
  ["chat.js", "      case \"tools\": return this.tools(row, t);", "      case \"fold\": return this.fold(row, t);\n      case \"tools\": return this.tools(row, t);"],
  ["chat.js", "const row = this.feed()?.rows.find((r) => r.id === key);", "const row = this.shownRows().find((r) => r.id === key);"],
  ["chat.js", "this.feed().rows.indexOf(row)", "this.shownRows().indexOf(row)"],
  ["chat.js", "if (row.k === \"tools\" || (row.k === \"user\" && row.from != null)) {", "if (row.k === \"fold\" || row.k === \"tools\" || (row.k === \"user\" && row.from != null)) {"],
  ["estimate.js", "    case \"sep\": return SEP_H;", "    case \"fold\": return CHIP_ROW;\n    case \"sep\": return SEP_H;"],
  ["findbar.js", "f.rows.findIndex((r) => r.id === o.row)", "chat.shownIndex(o.row)"],
  ["findbar.js", "const i = f.rows.findIndex((r) => r.id === m.row);", "const i = chat.shownIndex(m.row);"],
  ["findbar.js", "const r = f.rows[i];", "const r = chat.shownRows(f)[i];"],
  ["top.js", "export const BAR_H = 56;", "export const BAR_H = 0;"],
  ["top.js", "function resourcesButton(", "export function resourcesButton("],
  ["top.js", "  if (view !== \"top\") return;\n  const badge = (cx) => { if (viewOnScreen(\"top\") !== false", "  if (view !== \"side\") return;\n  const badge = (cx) => { if (viewOnScreen(\"side\") !== false"],
  ["top.js", "export function syncScreen(owner) {\n", "export function syncScreen(owner) {\n  const order = spaceAgents().map((a) => a.address);\n  if (order.join(\"\\n\") !== owner.order) { owner.order = order.join(\"\\n\"); setAgentOrder(order); }\n"],
  ["state.js", "  if (h > 0 && shared(KEY_WIN_H) !== h) setShared(KEY_WIN_H, h);\n", "  if (h > 0 && shared(KEY_WIN_H) !== h) setShared(KEY_WIN_H, h);\n  const w = Math.round(size?.width ?? 0);\n  if (w > 0 && shared(\"flockbook.window.width\") !== w) setShared(\"flockbook.window.width\", w);\n"],
  ["side.js", "import { statusMark, lightsRoom, BAR_H } from \"./top.js\";", "import { statusMark, lightsRoom, startTop } from \"./top.js\";"],
  ["side.js", "    this.slid = !this.floating;\n", "    this.slid = !this.floating;\n    if (!this.floating) { this.top = {}; startTop(cx, this.top, \"side\"); }\n"],
  ["side.js", "h(BAR_H - inset * 2)", "h(SIDE_HEAD_H - inset * 2)"],
  ["side.js", ".on_click(() => toggleSidebar()).child(svg(icon(\"sidebar\")).size(16)));", ".on_click(() => toggleSidebar()).child(svg(icon(\"sidebar\")).size(16)))\n      .child(div().flex_1()).child(sideTools(t));"],
  ["side.js", ".children(list.map(space)))", ".children(list.flatMap((s) => (s.active ? [space(s), sideTabs(t, this.floating)] : [space(s)]))))"],
  ["chat.js", "      .when(Boolean(this.findBar.floating()), (el) => el.child(this.findBar.view(t, stop)))\n", "      .when(Boolean(this.findBar.floating()), (el) => el.child(this.findBar.view(t, stop)))\n      .when(sideHidden(), (el) => el.child(sideButton(t)))\n"],
  ["needs.js", ".child(div().size_full().child(this.content(t)));", ".child(div().size_full().child(this.content(t))).when(sideHidden(), (el) => el.child(sideButton(t)));"],
  ["overview.js", ".overflow_y_scrollbar().child(body));", ".overflow_y_scrollbar().child(body)).when(sideHidden(), (el) => el.child(sideButton(t)));"],
  ["state.js", "  let hidden = true;\n", "  let hidden = false;\n"],
  ["state.js", "  if (tab.named) return tab.name;\n  const a = tabAgents(tab.id)[0];\n  return a ? agentName(a) : tab.name;\n", "  return tabLabelOf(tab);\n"],
  ["state.js", "  if (a.tab_name && !/^\\d+$/.test(a.tab_name) && !/^tb\\d+$/.test(a.tab_name)) return a.tab_name;\n  return a.program?.name ?? a.app ?? \"Agent\";\n", "  return agentLabel(a);\n"],
  ["config.js", "summary_by: \"own\", summary_model: \"\" };", "summary_by: \"own\", summary_model: \"\", orchestrator_mode: true };"],
  ["config.js", "summary_by: [\"own\", \"claude\", \"codex\", \"pi\"] };", "summary_by: [\"own\", \"claude\", \"codex\", \"pi\"], orchestrator_mode: [true, false] };"],
  ["settings.js", "  { key: \"text_size\", title: \"Text size\",", ORCH_SETTING + "  { key: \"text_size\", title: \"Text size\","],
  ["settings.js", "[\"CHAT\", [\"text_size\", \"status_row\"]]", "[\"CHAT\", [\"orchestrator_mode\", \"text_size\", \"status_row\"]]"],
  // Removed: no Since you left card, no Needs you / Overview rows (spec01-panel owns them), no update line in the sidebar.
  ["chat.js", ".when(Boolean(f?.rows.length) && this.away?.address === this.address, (el) =>", ".when(false, (el) =>"],
  ["side.js", "      .child(row(\"side-needs\", \"bell\", \"Needs you\", () => showNeeds(), badge, screen === \"needs\"))\n      .child(row(\"side-overview\", \"grid\", \"Overview\", () => showOverview(), null, screen === \"overview\"))\n", ""],
  ["side.js", "const update = updateLine(t, this);", "const update = null;"],
  ["composer.js", "  return (list ?? []).filter((c) => String(c.name).toLowerCase().startsWith(q));", "  return fuzzyCommands(list, q);"],
  ["composer.js", "      const list = r.error ? had?.list ?? [] : (line?.commands ?? []);", "      const list = mergeSkills(r.error ? had?.list ?? [] : (line?.commands ?? []), await skillList(paneOf(a)?.cwd));"],
  ["composer.js", "    this.statusBusy = false;\n  }", "    this.statusBusy = false;\n    watchComposerQuote(this, _cx);\n  }"],
];

const IMPORTS = {
  "chat.js": 'import { visibleRows, isFoldId, foldLabel, shownIndexOf } from "./pure.js";\nimport { pureOn, sideHidden, sideButton } from "./loomr.js";\n',
  "side.js": 'import { sideTabs, sideTools, SIDE_HEAD_H } from "./loomr.js";\n',
  "state.js": 'import { tabLabelOf, agentLabel } from "./loomr.js";\n',
  "needs.js": 'import { sideHidden, sideButton } from "./loomr.js";\n',
  "overview.js": 'import { sideHidden, sideButton } from "./loomr.js";\n',
  "composer.js": 'import { watchComposerQuote, skillList } from "./loomr.js";\nimport { fuzzyCommands, mergeSkills } from "./pure.js";\n',
};
const RENAMES = [
  [/"flockbook"/g, `"${NAME}"`], [/mods\/flockbook\//g, `mods/${NAME}/`], [/"mods\/flockbook"/g, `"mods/${NAME}"`],
  [/\.state\/flockbook\.json/g, `.state/${NAME}.json`], [/"flockbook\.(sidebar|screen|agent|find|command|window|input)((?:\.[a-z]+)*)"/g, `"${NAME}.$1$2"`],
];

export function patchFiles(files) {
  const out = { ...files }, bad = [];
  for (const [f, text, next, all] of STEPS) {
    const n = out[f]?.split(text).length - 1 || 0;
    if (all ? n < 1 : n !== 1) { bad.push(`${f}: ${n} × ${JSON.stringify(text.trim().slice(0, 70))}`); continue; }
    out[f] = out[f].split(text).join(next);
  }
  for (const f of Object.keys(out)) if (f.endsWith(".js")) for (const [re, to] of RENAMES) out[f] = out[f].replace(re, to);
  for (const [f, line] of Object.entries(IMPORTS)) if (out[f] != null) out[f] += "\n" + line;
  for (const f of Object.keys(out)) if (/\bmod\s*(:|===)\s*"flockbook"/.test(out[f] ?? "")) bad.push(`${f}: still names mod "flockbook"`);
  if (bad.length) throw new Error("Flockbook changed; edits that no longer fit:\n  " + bad.join("\n  "));
  return out;
}

export function build(base, dst, here = dirname(fileURLToPath(import.meta.url))) {
  if (existsSync(dst) && !existsSync(join(dst, MARK))) throw Object.assign(new Error(`refuse: ${dst} exists and was not built by loomr`), { refuse: true });
  const files = Object.fromEntries(readdirSync(base).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(join(base, f), "utf8")]));
  const patched = patchFiles(files), tmp = `${dst}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  cpSync(base, tmp, { recursive: true, dereference: true });
  for (const [f, text] of Object.entries(patched)) writeFileSync(join(tmp, f), text);
  for (const f of ["pure.js", "loomr.js"]) cpSync(join(here, f), join(tmp, f));
  writeFileSync(join(tmp, "mod.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(base, "mod.json"), "utf8")), title: "Loomr Flockbook" }) + "\n");
  writeFileSync(join(tmp, MARK), "built from " + base + "\n");
  rmSync(dst, { recursive: true, force: true }); renameRetry(tmp, dst);
}

export function withKeys(keys) {
  const from = keys?.["layout:flockbook"];
  if (!from || keys[`layout:${NAME}`]) return null;
  return { ...keys, [`layout:${NAME}`]: Object.fromEntries(Object.entries(from).map(([k, v]) => [k, typeof v === "string" ? v.replace(/^flockbook\./, `${NAME}.`) : v])) };
}

if (import.meta.main) {
  const home = process.argv[2], dst = join(home, "mods", NAME), path = join(home, "keys.json");
  try { build(join(home, "mods/flockbook"), dst); console.log(`built  ${dst}`); }
  catch (e) { console.error(e.message); if (e.refuse) process.exit(1); console.error(`skip   ${dst}: kept the last good build`); }
  try {
    const next = withKeys(JSON.parse(readFileSync(path, "utf8")));
    if (next) { writeFileSync(path + ".tmp", JSON.stringify(next, null, 2) + "\n"); renameRetry(path + ".tmp", path); console.log(`keys   ${path}: added layout:${NAME}`); }
  } catch {}
}
