import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { homeOf, LEGACY_FEED, STORE_FILE } from "./db.js";
import { AGENT_HOOKS, BIN_RECORD, agentHookFiles, homeBin, install as hookClaude, installAgent, installPi, isOurs, uninstall as unhook, uninstallPi } from "./guard.js";
import { migrate, rollback as unmigrate } from "./migrate.js";
import { processInfo, runningImages } from "./win32.js";
import { claimName } from "./winbox.js";
import { servePid } from "./notify-queue.js";
import { isObj } from "../core/view.js";

export const EXES = ["loomr.exe", "loom.exe", "feed.exe"], HELPER = "flockbook/bin/flockbook-modfeed.exe", HELPER_MARK = "flockbook/bin/.loomr-installed", SECTION = "layout:loomr", KEY_FILE = "keys.windows.json";
export const OLD_KEYS = {
  "ctrl-b": "loomr.sidebar", "ctrl-`": "loomr.terminal", "ctrl-shift-r": "loomr.resources", "ctrl-f": "loomr.find", "ctrl-g": "loomr.find-next", "ctrl-shift-g": "loomr.find-prev",
  "ctrl-alt--": "loomr.text-smaller", "ctrl-alt-=": "loomr.text-larger", "ctrl-alt-0": "loomr.text-default", "ctrl-alt-shift-left": "loomr.move-left", "ctrl-alt-shift-right": "loomr.move-right", "ctrl-shift-,": "loomr.settings",
};
const MADE = ["core", "kit", "gpui-kit.d.ts", "jsconfig.json"], DERIVED = ["layouts/loomr-mine.json", "themes/loomr-mine-light.json", "themes/loomr-mine-dark.json"], OLD_RECORD = ".loomr-manifest.json";
const MOD_STATE = ["loomr.", "loomr-flockbook.", "spec01."], MOD_DATA = ["loomr", "loomr-flockbook", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs", "spec01-feed"];
export class Refusal extends Error { constructor(key, ...args) { super(key + ": " + args.join(" | ")); this.key = key; this.args = args; } }
const refuse = (key, ...args) => { throw new Refusal(key, ...args); };

const low = (p) => resolve(p).toLowerCase(), same = (a, b) => low(a) === low(b);
const inside = (path, dir) => { const r = relative(resolve(dir), resolve(path)); return r !== "" && !r.startsWith("..") && !isAbsolute(r); };
const sha = (data) => createHash("sha256").update(data).digest("hex");
const text = (path) => { try { return readFileSync(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; } };
const json = (path) => { try { const v = JSON.parse(text(path)?.replace(/^\ufeff/, "") ?? "null"); return isObj(v) ? v : null; } catch { return null; } };
const names = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };
const bare = (target) => target.replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, "");
export function stateOf(path) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return { kind: "absent" };
  if (st.isSymbolicLink()) return { kind: "link", target: bare(readlinkSync(path)) };
  if (st.isDirectory()) return { kind: "dir" };
  return { kind: "file", sha: sha(readFileSync(path)) };
}
const like = (a, b) => a.kind === b.kind && (a.kind === "file" ? a.sha === b.sha : a.kind === "link" ? same(a.target, b.target) : true);
const flush = (path) => { const fd = openSync(path, "r+"); try { fsyncSync(fd); } finally { closeSync(fd); } };
function save(path, value) { const next = path + ".next"; writeFileSync(next, JSON.stringify(value, null, 2) + "\n"); flush(next); renameSync(next, path); }
function sealTree(dir) {
  const hash = createHash("sha256"), walk = (at, rel) => { for (const e of readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { if (!rel && MADE.includes(e.name)) continue; const p = join(at, e.name), r = rel + "/" + e.name; if (e.isDirectory()) walk(p, r); else if (e.isFile()) hash.update(r + "\0" + sha(readFileSync(p)) + "\n"); } };
  walk(dir, "");
  return hash.digest("hex");
}

export const storeOf = (home) => join(home, ".local", "share", "loomr");
const recordPath = (store) => join(store, "installed.json"), txnDir = (store, id) => join(store, "txn", id), journalOf = (store, id) => join(txnDir(store, id), "journal.json");
export const ledgerDir = (home) => join(home, "loomr", ".state");
const backupsIn = (dir) => names(dir).filter((n) => n.startsWith("backup-pre-sqlite-")), backupState = (dir, name) => json(join(dir, name, "MANIFEST.json"));

function discard(store, path) {
  try { rmSync(path, { recursive: true, force: true }); if (!existsSync(path)) return; } catch {}
  const trash = join(store, "trash");
  mkdirSync(trash, { recursive: true });
  renameSync(path, join(trash, basename(path) + "." + process.pid + "." + crypto.randomUUID().slice(0, 8)));
}
function drop(store, path) {
  const now = stateOf(path);
  if (now.kind === "absent") return;
  if (now.kind === "link") unlinkSync(path); else discard(store, path);
}
function put(store, path, want) {
  if (want.kind === "absent") return drop(store, path);
  mkdirSync(dirname(path), { recursive: true });
  if (want.kind === "link") { drop(store, path); symlinkSync(want.target, path, "junction"); return; }
  if (want.kind === "dir") { drop(store, path); cpSync(want.copy, path, { recursive: true }); return; }
  const next = path + ".loomr-new", st = lstatSync(path, { throwIfNoEntry: false }), sealed = Boolean(st?.isFile()) && (st.mode & 0o200) === 0;
  rmSync(next, { force: true });
  if (want.text !== undefined) { writeFileSync(next, want.text); flush(next); }
  else if (/\.exe$/i.test(path)) { try { linkSync(want.copy, next); } catch { copyFileSync(want.copy, next); } }
  else copyFileSync(want.copy, next);
  if (sealed) chmodSync(path, 0o666);
  if (stateOf(path).kind !== "absent") try { renameSync(next, path); } catch { drop(store, path); }
  if (existsSync(next)) renameSync(next, path);
  if (sealed) chmodSync(path, 0o444);
}

const fileOf = (path) => ({ kind: "file", sha: sha(readFileSync(path)), copy: path }), textFile = (t) => ({ kind: "file", sha: sha(t), text: t }), GONE = { kind: "absent" };
const plain = ({ kind, sha: s, target, copy, tree, old }) => ({ kind, ...(s ? { sha: s } : {}), ...(target ? { target } : {}), ...(copy ? { copy } : {}), ...(tree ? { tree } : {}), ...(old ? { old } : {}) });

function commit(store, { id, kind, items, extra = {}, ledger = null, onStep = () => {} }) {
  const dir = txnDir(store, id), kept = join(dir, "before");
  mkdirSync(kept, { recursive: true });
  const log = [];
  for (const [n, { path, want, note = null, json: config = false }] of items.entries()) {
    const now = stateOf(path);
    if (like(now, want)) continue;
    const before = { ...now }, copy = join(kept, String(n));
    if (now.kind === "file") { if (/\.exe$/i.test(path)) try { linkSync(path, copy); } catch { copyFileSync(path, copy); } else copyFileSync(path, copy); before.copy = copy; }
    if (now.kind === "dir") { cpSync(path, copy, { recursive: true }); before.copy = copy; }
    if (now.kind === "link" && !inside(now.target, join(store, "versions")) && existsSync(now.target)) { cpSync(now.target, copy, { recursive: true }); before.old = copy; before.tree = sealTree(now.target); }
    log.push({ path, want, note, before, config });
  }
  const journal = { version: 1, id, kind, status: "applying", at: new Date().toISOString(), ...extra, items: log.map(({ path, want, before, config }) => ({ path, before: plain(before), after: plain({ ...want, copy: undefined }), ...(config ? { config } : {}) })), ledger };
  save(journalOf(store, id), journal);
  let step = 0;
  try {
    onStep(step++);
    for (const { path, want } of log) { put(store, path, want); onStep(step++); }
    if (ledger) { journal.ledger = { ...ledger, ...moveLedger(ledger) }; onStep(step++); }
    save(journalOf(store, id), { ...journal, status: "done" });
  } catch (e) {
    let ended;
    try { ended = align(store, { ...journal, ledger }); } catch (again) { throw new Refusal("unfinished", again.message); }
    if (ended.finished) return { journal: ended.finished, done: log };
    const { left } = ended;
    throw left.length ? new Refusal("stuck", e.message, left.join(", ")) : e instanceof Refusal ? e : new Refusal("undone", e.message);
  }
  onStep(step);
  return { journal: { ...journal, status: "done" }, done: log };
}
function moveLedger(l) {
  if (l.op === "migrate") { const r = migrate({ feed: join(l.dir, STORE_FILE) }); return { backup: r.backup, counts: r.counts, skipped: r.skipped.length }; }
  const r = unmigrate({ backup: l.backup });
  return { aside: r.aside, written: r.written_since };
}
function restore(store, journal) {
  const left = [], theirs = [];
  for (const { path, before, after } of [...journal.items].reverse()) {
    rmSync(path + ".loomr-new", { force: true });
    const now = stateOf(path);
    if (like(now, before)) continue;
    if (now.kind !== "absent" && !like(now, after) && now.kind !== "dir") { theirs.push(path); continue; }
    try { put(store, path, before); } catch { left.push(path); }
  }
  if (!left.length) save(journalOf(store, journal.id), { ...journal, status: "restored", theirs });
  return { left, theirs };
}
function align(store, j) {
  const l = j.ledger, finish = (ledger) => { const finished = { ...j, status: "done", ledger: { ...l, ...ledger } }; save(journalOf(store, j.id), finished); return { finished }; };
  if (l?.op === "migrate") {
    const fresh = backupsIn(l.dir).find((n) => !l.had.includes(n)), at = fresh && backupState(l.dir, fresh);
    if (at?.status === "committed") return finish({ backup: join(l.dir, fresh), counts: at.counts, skipped: at.skipped?.length ?? 0 });
    if (at?.status === "moving") unmigrate({ backup: join(l.dir, fresh) });
  }
  if (l?.op === "rollback") {
    const state = () => backupState(dirname(l.backup), basename(l.backup)), at = state();
    if (at?.status === "rolled_back" || at?.aside) { if (at.status !== "rolled_back") unmigrate({ backup: l.backup }); const end = state(); return finish({ aside: end?.aside ?? null, written: end?.written_since ?? null }); }
  }
  return restore(store, j);
}
export function recover(store, dry = false) {
  const said = [];
  for (const id of names(join(store, "txn"))) {
    const j = json(journalOf(store, id));
    if (dry) { if (j?.status === "applying") refuse("cut-off", j.kind); continue; }
    if (!j) { rmSync(txnDir(store, id), { recursive: true, force: true }); continue; }
    if (j.status !== "applying") continue;
    const { finished, left, theirs } = align(store, j);
    if (finished) { said.push(["finished", j.kind]); continue; }
    if (left.length) refuse("stuck", "an earlier run was cut off", left.join(", "));
    said.push(["recovered", j.kind], ...theirs.map((p) => ["changed-kept", p]));
  }
  return said;
}

const indentOf = (t) => /\n([ \t]+)"/.exec(t)?.[1] ?? "  ";
const parsed = (t) => JSON.parse(t.replace(/^\ufeff/, ""));
export function addSection(t, section, value) {
  const doc = parsed(t), end = t.lastIndexOf("}"), pad = indentOf(t), eol = t.includes("\r\n") ? "\r\n" : "\n", head = t.slice(0, end).trimEnd();
  const body = JSON.stringify(value, null, pad).split("\n").join(eol + pad), piece = (Object.keys(doc).length ? "," : "") + eol + pad + JSON.stringify(section) + ": " + body + (head.length === end ? eol : "");
  return { text: head + piece + t.slice(head.length), piece };
}
export function dropSection(t, section, piece) {
  if (piece && t.split(piece).length === 2) { const cut = t.replace(piece, () => ""); try { if (!(section in parsed(cut))) return cut; } catch {} }
  const doc = parsed(t), eol = t.includes("\r\n") ? "\r\n" : "\n";
  delete doc[section];
  return (t.startsWith("\ufeff") ? "\ufeff" : "") + JSON.stringify(doc, null, indentOf(t)).split("\n").join(eol) + (/\n\s*$/.test(t) ? eol : "");
}
const keysOf = (versionDir) => json(join(versionDir, "layouts", KEY_FILE)) ?? { [SECTION]: OLD_KEYS };
const addedBy = (rec) => rec?.keys?.added ?? (rec?.legacy ? { [SECTION]: { value: OLD_KEYS } } : {});
const wrote = (doc, section, added) => Boolean(doc?.[section] && added[section] && isDeepStrictEqual(doc[section], added[section].value));
function withoutOurs(t, added) {
  const doc = parsed(t), mine = Object.keys(added).filter((section) => wrote(doc, section, added)).reverse();
  if (!mine.length) return null;
  if (mine.length === Object.keys(doc).length && !mine.some((section) => added[section].piece)) return "";
  return mine.reduce((now, section) => dropSection(now, section, added[section].piece), t);
}
function keysPlan(path, rec, sections) {
  const t = text(path);
  if (t === null) return { want: null, keys: { pending: true } };
  let doc;
  try { doc = parsed(t); } catch (e) { refuse("bad-json", path, e.message); }
  if (!isObj(doc)) refuse("bad-json", path, "not an object");
  const was = addedBy(rec), ours = (section) => wrote(doc, section, was) || isDeepStrictEqual(doc[section], sections[section]) || (section === SECTION && isDeepStrictEqual(doc[section], OLD_KEYS));
  if (Object.keys(doc).length && Object.keys(doc).every(ours)) return { want: GONE, keys: { pending: true }, note: "keys-repair" };
  const theirs = Object.keys(sections).filter((section) => section in doc && !ours(section)), added = {};
  let next = t;
  for (const [section, value] of Object.entries(sections)) {
    if (theirs.includes(section)) continue;
    if (isDeepStrictEqual(doc[section], value)) { added[section] = { value, piece: was[section]?.piece ?? null }; continue; }
    const r = addSection(section in doc ? dropSection(next, section, was[section]?.piece) : next, section, value);
    next = r.text; added[section] = { value, piece: r.piece };
  }
  for (const section of Object.keys(was)) if (!(section in sections) && wrote(doc, section, was)) next = dropSection(next, section, was[section].piece);
  return { want: next === t ? null : textFile(next), keys: { added, ...(theirs.length ? { theirs } : {}) }, note: "keys-added" };
}
function sharedPlan(path, gone, to) {
  const t = text(path), doc = t === null ? null : json(path);
  if (!doc || typeof doc.layout !== "string" || !gone.includes(doc.layout)) return null;
  const next = { ...doc };
  if (to) next.layout = to; else delete next.layout;
  return { want: textFile(/^\s*\{\s*\n/.test(t) ? JSON.stringify(next, null, indentOf(t)) + (t.endsWith("\n") ? "\n" : "") : JSON.stringify(next) + (t.endsWith("\n") ? "\n" : "")), was: doc.layout };
}

const hookFiles = (home, env) => [{ agent: "claude", path: join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json") }, ...agentHookFiles(home, env)].map((f) => ({ ...f, path: resolve(f.path) })).map((f) => ({ ...f, path: existsSync(f.path) ? realpathSync.native(f.path) : f.path }));
function reworked(scratch, path, change) {
  const t = text(path), dir = scratch ?? mkdtempSync(join(tmpdir(), "loomr-dry-")), at = join(dir, "hook-" + crypto.randomUUID().slice(0, 8) + (/\.\w+$/.exec(path)?.[0] ?? ""));
  mkdirSync(dir, { recursive: true });
  try { if (t !== null) writeFileSync(at, t); change(at); const next = text(at); return next === t ? null : next === null ? GONE : textFile(next); } finally { rmSync(scratch ? at : dir, { recursive: true, force: true }); }
}
const hookOn = (agent, bin, home) => (at) => (agent === "claude" ? hookClaude(at, bin) : agent === "pi" ? installPi(at, homeBin(bin, home)) : installAgent(at, bin, agent));
const hookOff = (agent) => (at) => (agent === "pi" ? uninstallPi(at) : unhook(at, agent === "claude" ? {} : { key: AGENT_HOOKS[agent].key, drop: true }));

const isMod = (dir, name) => { const m = json(join(dir, "mod.json")); return m?.name === name || m?.title === name || m?.title === "Loomr"; };
const isCheckout = (dir) => existsSync(join(dir, "cli", "feed.js")) && existsSync(join(dir, "skills"));
const ourSkill = (target, name, store) => inside(target, store) || !existsSync(target) || (basename(dirname(target)).toLowerCase() === "skills" && basename(target).toLowerCase() === name && isCheckout(dirname(dirname(target))));
const skillRoots = (home) => [join(home, ".claude", "skills"), join(home, ".agents", "skills")].filter((d) => existsSync(d));

export function legacyRecord({ home, herdr, bin }) {
  const m = json(join(herdr, OLD_RECORD)), b = json(join(bin, BIN_RECORD)), owned = {}, own = (path, state) => { owned[path] = state; };
  const pathsFile = join(herdr, "loomr", "paths.json"), p = json(pathsFile), half = !m && p && typeof p.loomr === "string" && typeof p.state === "string" && Object.keys(p).length === 2;
  const src = m?.src ?? (half ? dirname(p.state) : b?.target ? dirname(dirname(b.target)) : null);
  if (!m && !half && !b) return null;
  if (m) own(join(herdr, OLD_RECORD), stateOf(join(herdr, OLD_RECORD)));
  for (const [rel, s] of Object.entries(isObj(m?.files) ? m.files : {})) if (/^(layouts|themes)\/[^\\/]+\.json$/.test(rel)) own(join(herdr, ...rel.split("/")), { kind: "file", sha: String(s).toLowerCase() });
  if (p && (half || m)) own(pathsFile, stateOf(pathsFile));
  if (b) own(join(bin, BIN_RECORD), stateOf(join(bin, BIN_RECORD)));
  for (const n of EXES) {
    const now = stateOf(join(bin, n)), built = src ? stateOf(join(src, "bin", n)) : GONE;
    if (now.kind === "file" && like(now, built)) own(join(bin, n), now);
    else if (b?.files?.[n]) own(join(bin, n), { kind: "file", sha: String(b.files[n]).toLowerCase() });
  }
  for (const n of names(join(herdr, "mods"))) {
    const at = join(herdr, "mods", n), now = stateOf(at);
    if (now.kind === "link" && (n === "loomr" || n.startsWith("spec01-")) && (!existsSync(now.target) || isMod(now.target, n) || (src && inside(now.target, src)))) own(at, now);
    if (n === "loomr-flockbook" && now.kind === "dir" && existsSync(join(at, ".loomr-flockbook"))) own(at, now);
  }
  const mark = join(herdr, HELPER_MARK), helper = join(herdr, HELPER);
  if (existsSync(mark)) { own(mark, stateOf(mark)); if (!existsSync(join(herdr, "flockbook", "install.json"))) own(helper, stateOf(helper)); }
  for (const root of skillRoots(home)) for (const n of names(root)) { const at = join(root, n), now = stateOf(at); if (now.kind === "link" && ((src && inside(now.target, join(src, "skills"))) || (["lead", "loomr"].includes(n) && ourSkill(now.target, n, storeOf(home))))) own(at, now); }
  return { legacy: true, src, owned, herdr, bin, keys: null, configs: {}, dirs: ["loomr", "flockbook/bin", "flockbook"].map((r) => join(herdr, r)) };
}

export function busy({ bin, herdr, store, rec }) {
  const exes = new Set([...EXES.map((n) => low(join(bin, n))), ...(rec?.bin ? EXES.map((n) => low(join(rec.bin, n))) : []), ...(rec?.src ? EXES.map((n) => low(join(rec.src, "bin", n))) : []), low(join(herdr, HELPER)), low(join(rec?.herdr ?? herdr, HELPER))]);
  return runningImages().filter(({ pid, path }) => pid !== process.pid && (exes.has(low(path)) || inside(path, join(store, "versions")))).map(({ pid, path }) => {
    const said = processInfo(pid)?.command ?? "", word = / (serve|confine|lead|feed|follow|guard|setup)\b/.exec(said.replace(/^"[^"]*"|^\S+/, ""))?.[1];
    return { pid, path, what: /modfeed/i.test(path) ? "chat" : word === "confine" ? "worker" : word ?? "other" };
  });
}
async function idle(where, waitMs) {
  const until = Date.now() + waitMs;
  for (;;) { const list = busy(where); if (!list.length) return; if (Date.now() > until) refuse("running", ...list.map((p) => p.pid + "|" + p.what + "|" + p.path)); await Bun.sleep(250); }
}

const SOURCE = ["cli", "core", "web/dist", "mods", "layouts", "themes", "skills", "scripts", "package.json", "install.ps1", "uninstall.ps1"];
function sourceOf(src, to, bin) {
  const hash = createHash("sha256"), walk = (p, rel) => { const st = lstatSync(p, { throwIfNoEntry: false }); if (!st) return; if (st.isDirectory()) { for (const n of names(p)) if (!MADE.includes(n) || rel === "") walk(join(p, n), rel + "/" + n); } else if (st.isFile()) hash.update(rel + "\0" + sha(readFileSync(p)) + "\n"); };
  for (const s of SOURCE) walk(join(src, s), s);
  return hash.update("bin " + bin + "\0helper " + existsSync(join(to, "bin", "flockbook-modfeed.exe"))).digest("hex");
}
export function stage({ src, to, head = null, version, bin = null, locale = null }) {
  const copy = (from, at) => cpSync(from, at, { recursive: true, dereference: true, filter: (p) => !(MADE.includes(basename(p)) && dirname(dirname(p)).toLowerCase() === resolve(src, "mods").toLowerCase()) && basename(p) !== "node_modules" });
  for (const n of names(join(src, "mods"))) {
    const from = join(src, "mods", n);
    if (!existsSync(join(from, "main.js"))) continue;
    copy(from, join(to, "mods", n));
    mkdirSync(join(to, "mods", n, "core"), { recursive: true });
    for (const f of names(join(src, "core")).filter((f) => f.endsWith(".js"))) copyFileSync(join(src, "core", f), join(to, "mods", n, "core", f));
    if (bin) writeFileSync(join(to, "mods", n, "core", "place.js"), "export const LOOMR = " + JSON.stringify(join(bin, "loomr.exe").replaceAll("\\", "/")) + ", LOCALE = " + JSON.stringify(/^[a-z]{2,3}([-_][a-z0-9]+)*$/i.test(locale ?? "") ? locale : null) + ";\n");
    if (n === "spec01-panel") { mkdirSync(join(to, "mods", n, "kit"), { recursive: true }); for (const f of names(join(src, "mods", "spec01-kit")).filter((f) => f.endsWith(".js"))) copyFileSync(join(src, "mods", "spec01-kit", f), join(to, "mods", n, "kit", f)); }
  }
  for (const d of ["layouts", "themes", "skills"]) if (existsSync(join(src, d))) copy(join(src, d), join(to, d));
  mkdirSync(join(to, "scripts"), { recursive: true });
  for (const f of ["install.ps1", "uninstall.ps1", "scripts/setup-common.ps1"]) if (existsSync(join(src, f))) copyFileSync(join(src, f), join(to, f));
  if (!existsSync(join(to, "mods", "loomr", "main.js"))) refuse("no-mod", src);
  save(join(to, "version.json"), { id: basename(to), version, head, src: resolve(src), source: sourceOf(src, to, bin), at: new Date().toISOString() });
}

const layoutMods = (doc) => { const out = new Set(), walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (isObj(n)) { if (typeof n.mod === "string") out.add(n.mod); Object.values(n).forEach(walk); } }; walk(doc); return out; };
const freshId = (store, base) => { let id = base; for (let n = 2; existsSync(txnDir(store, id)); n++) id = base + "-" + n; return id; };
const stampId = () => new Date().toISOString().replace(/[-:]|\.\d+/g, "");
const freeName = (dir, stem) => { for (let n = 1; ; n++) { const p = join(dir, stem + (n > 1 ? "-" + n : "") + ".json"); if (!existsSync(p)) return p; } };
const sayer = () => { const lines = []; return { lines, say: (key, ...args) => lines.push({ key, args: args.map(String) }) }; };
function locked(store, dry) { if (!dry) mkdirSync(store, { recursive: true }); if (!claimName("loomr-setup-" + sha(low(store)).slice(0, 32))) refuse("twice"); }
const recordOf = (store) => { const r = json(recordPath(store)); if (!r && existsSync(recordPath(store))) refuse("bad-json", recordPath(store), "not readable"); return r; };

const madeOf = (dir) => json(join(dir, "version.json"))?.source ?? null, DEPTH = 3;
function chain(store, rec) {
  const out = { txns: [], versions: [] };
  for (let r = rec; r?.txn && out.txns.length < DEPTH && !out.txns.includes(r.txn); ) {
    const j = json(journalOf(store, r.txn));
    out.txns.push(r.txn);
    if (j?.from) out.versions.push(j.from);
    const was = j?.items.find((i) => same(i.path, recordPath(store)))?.before;
    r = was?.copy ? json(was.copy) : null;
  }
  return out;
}
export async function installLoomr({ home, herdr, bin, versionDir, src = null, env = process.env, dry = false, acceptNoReturn = false, waitMs = 5000, onStep }) {
  const store = storeOf(home), { lines, say } = sayer();
  locked(store, dry);
  for (const r of recover(store, dry)) say(...r);
  const rec = recordOf(store) ?? legacyRecord({ home, herdr, bin }), owned = rec?.owned ?? {}, items = new Map(), kept = rec?.current ? join(store, "versions", rec.current) : null;
  const again = Boolean(kept && madeOf(kept) && madeOf(kept) === madeOf(versionDir) && existsSync(join(kept, "bin", "loomr.exe")));
  if (again) versionDir = kept;
  const next = { version: 1, current: basename(versionDir), previous: again ? rec.previous : rec?.current ?? null, herdr, bin, at: new Date().toISOString(), src, owned: {}, configs: {}, keys: null, dirs: rec?.dirs ?? [] };
  const add = (path, want, note = null, more = {}) => items.set(low(path), { path, want, note, ...more }), ours = (path) => Object.entries(owned).find(([p]) => same(p, path))?.[1] ?? null;
  const take = (path, want, { clash, note = "put", adopt = true }) => {
    const now = stateOf(path), had = ours(path);
    if (like(now, want)) { if (had || adopt) next.owned[path] = plain({ ...want, copy: undefined }); return; }
    if (now.kind !== "absent" && !(had && like(had, now)) && clash(now, had) === false) return;
    next.owned[path] = plain({ ...want, copy: undefined });
    add(path, want, note);
  };
  const exe = join(versionDir, "bin", "loomr.exe"), taken = (path) => () => refuse("taken", path);
  if (!existsSync(exe)) refuse("no-build", exe);
  if (rec?.legacy && src && !acceptNoReturn && Object.entries(owned).some(([p, s]) => s.kind === "link" && dirname(p).toLowerCase() === low(join(herdr, "mods")) && inside(s.target, src))) refuse("same-folder", src);
  await idle({ bin, herdr, store, rec }, waitMs);

  for (const n of EXES) take(join(bin, n), fileOf(exe), { clash: taken(join(bin, n)) });
  take(join(bin, BIN_RECORD), textFile(JSON.stringify({ target: exe, files: Object.fromEntries(EXES.map((n) => [n, fileOf(exe).sha])) }, null, 2) + "\n"), { clash: () => true, note: null });
  const helper = join(versionDir, "bin", "flockbook-modfeed.exe"), at = join(herdr, HELPER), mark = join(herdr, HELPER_MARK), foreign = existsSync(at) && !ours(at);
  if (foreign) say("helper-foreign", at);
  else if (existsSync(helper)) { const h = fileOf(helper); take(at, h, { clash: () => true }); take(mark, textFile(h.sha + "  flockbook-modfeed-loomr-win.exe\n"), { clash: () => true, note: null }); }
  else { for (const p of [at, mark]) if (ours(p)) next.owned[p] = stateOf(p); say(existsSync(at) ? "helper-kept" : "helper-none", at); }
  for (const n of names(join(versionDir, "mods"))) { const p = join(herdr, "mods", n); take(p, { kind: "link", target: join(versionDir, "mods", n) }, { clash: (now) => (now.kind === "link" && (inside(now.target, store) || !existsSync(now.target) || isMod(now.target, n)) ? true : refuse("taken", p)) }); }
  const layout = join(herdr, "layouts", "loomr.json");
  take(layout, fileOf(join(versionDir, "layouts", "loomr.json")), { clash: (now) => {
    if (now.kind !== "file") refuse("taken", layout);
    const mine = freeName(join(herdr, "layouts"), "loomr-edited");
    add(mine, fileOf(layout), "layout-edited");
    return true;
  } });
  for (const n of names(join(versionDir, "themes")).filter((n) => n.endsWith(".json"))) { const p = join(herdr, "themes", n); take(p, fileOf(join(versionDir, "themes", n)), { adopt: false, clash: () => { say("theirs", p); return false; } }); }
  for (const root of skillRoots(home)) for (const n of names(join(versionDir, "skills"))) { const p = join(root, n); take(p, { kind: "link", target: join(versionDir, "skills", n) }, { clash: (now) => { if (now.kind === "link" && ourSkill(now.target, n, store)) return true; say("skill-theirs", p); return false; } }); }

  const keysFile = join(herdr, "keys.json"), keys = keysPlan(keysFile, rec, keysOf(versionDir));
  next.keys = keys.keys;
  if (keys.want) add(keysFile, keys.want, keys.note, { json: true });
  if (keys.keys.pending) say("keys-later"); else if (keys.keys.theirs) say("keys-theirs", keysFile, keys.keys.theirs.join(", "));
  take(join(herdr, "loomr", "paths.json"), textFile(JSON.stringify({ loomr: join(bin, "loomr.exe").replaceAll("\\", "/"), state: ledgerDir(home).replaceAll("\\", "/"), ...(keys.keys.pending ? { keys: "pending" } : {}) }, null, 2) + "\n"), { clash: (now) => { const p = json(join(herdr, "loomr", "paths.json")); return now.kind === "file" && p && typeof p.loomr === "string" ? true : refuse("taken", join(herdr, "loomr", "paths.json")); }, note: null });

  const goneLayouts = [], goneMods = [];
  for (const [path, was] of Object.entries(owned)) {
    if (Object.keys(next.owned).some((p) => same(p, path))) continue;
    const now = stateOf(path);
    if (now.kind === "absent") continue;
    if (!like(now, was)) { say("changed-kept", path); continue; }
    add(path, GONE, basename(path) === OLD_RECORD ? null : "removed");
    if (same(dirname(path), join(herdr, "layouts"))) goneLayouts.push(basename(path, ".json"));
    if (same(dirname(path), join(herdr, "mods"))) goneMods.push(basename(path));
  }
  for (const n of names(join(herdr, "layouts")).filter((n) => n.endsWith(".json") && !goneLayouts.includes(basename(n, ".json")) && n !== "loomr.json")) for (const m of layoutMods(json(join(herdr, "layouts", n)))) if (goneMods.includes(m)) say("layout-broken", join(herdr, "layouts", n), m);
  const shared = sharedPlan(join(herdr, "shared.json"), goneLayouts, "loomr");
  if (shared) { add(join(herdr, "shared.json"), shared.want, null, { json: true }); say("layout-moved", shared.was); }

  const state = ledgerDir(home), old = existsSync(join(state, LEGACY_FEED)), fresh = existsSync(join(state, STORE_FILE));
  if (old && fresh) refuse("two-ledgers", state);
  const halfway = backupsIn(state).find((n) => backupState(state, n)?.status === "moving");
  if (halfway) refuse("ledger-halfway", join(state, halfway));
  const serving = old ? servePid(join(state, LEGACY_FEED)) : null;
  if (serving) refuse("serve", state, serving);
  const ledger = old ? { op: "migrate", dir: state, had: backupsIn(state) } : null;
  let code = 0;
  for (let d = bin; !existsSync(d) && dirname(d) !== d; d = dirname(d)) if (!next.dirs.some((x) => same(x, d))) next.dirs.push(d);
  if (!dry) mkdirSync(bin, { recursive: true });
  const id = freshId(store, basename(versionDir)), scratch = dry ? null : join(store, "scratch"), origins = join(store, "origin");
  for (const { agent, path } of hookFiles(home, env)) {
    try {
      const want = reworked(scratch, path, hookOn(agent, join(bin, "loomr.exe").replaceAll("\\", "/"), home)), now = stateOf(path), was = Object.entries(rec?.configs ?? {}).find(([p]) => same(p, path))?.[1];
      const origin = was && like(now, { kind: "file", sha: was.wrote }) ? was.origin : want && reworked(scratch, path, hookOff(agent)) === null ? (now.kind === "absent" ? "absent" : join(origins, sha(low(path)).slice(0, 16))) : null;
      next.configs[path] = { agent, wrote: want?.sha ?? now.sha, origin };
      if (want) { if (origin && origin !== "absent" && origin !== was?.origin && !dry) { mkdirSync(origins, { recursive: true }); copyFileSync(path, origin); } add(path, want, "hook", { json: true }); }
    } catch (e) { code = 1; say("hook-bad", path, e.message); }
  }
  for (const [path, was] of Object.entries(rec?.configs ?? {})) if (!Object.keys(next.configs).some((p) => same(p, path))) next.configs[path] = was;
  for (const { path } of items.values()) for (let d = dirname(path); !existsSync(d) && dirname(d) !== d; d = dirname(d)) { if (!next.dirs.some((x) => same(x, d))) next.dirs.push(d); }
  const changes = [...items.values()].filter((i) => !like(stateOf(i.path), i.want));
  next.txn = again ? rec.txn : id;
  if (dry) { for (const i of changes) if (i.note) say("would-" + (i.want.kind === "absent" ? "remove" : "put"), i.path); if (ledger) say("would-migrate", state); return { code, lines, dry: true }; }
  if (again && !changes.length && !ledger) { say("same", next.current); return { code, lines }; }
  add(recordPath(store), textFile(JSON.stringify(next, null, 2) + "\n"));
  const { journal, done } = commit(store, { id, kind: again ? "repair" : "install", items: [...items.values()], extra: { first: !rec, legacy: Boolean(rec?.legacy), from: rec?.current ?? null, to: next.current, was: rec ? { herdr: rec.herdr, bin: rec.bin } : null, keysAdded: keys.keys.added ?? null }, ledger, onStep });
  for (const { path, want, note } of done) if (note) say(note === "put" ? (want.kind === "link" ? "linked" : "wrote") : note, path);
  if (journal.ledger) say("migrated", journal.ledger.counts.events, journal.ledger.counts.threads, journal.ledger.backup);
  const keep = chain(store, next);
  for (const n of names(join(store, "versions"))) if (n !== next.current && !keep.versions.includes(n)) try { discard(store, join(store, "versions", n)); } catch {}
  for (const n of names(join(store, "txn"))) if (n !== id && !keep.txns.includes(n)) try { rmSync(txnDir(store, n), { recursive: true, force: true }); } catch {}
  for (const d of ["trash", "scratch"]) try { rmSync(join(store, d), { recursive: true, force: true }); } catch {}
  say(again ? "repaired" : rec ? "upgraded" : "installed", next.current);
  if (rec && !again) say("way-back");
  if (Object.values(next.configs).some((c) => c.agent === "codex") && done.some((i) => i.note === "hook" && /codex/i.test(i.path))) say("codex-trust");
  return { code, lines };
}

function transplant(beforeText, agent) {
  const key = agent === "claude" || agent === "codex" ? "hooks" : AGENT_HOOKS[agent].key;
  return (at) => {
    hookOff(agent)(at);
    const old = JSON.parse(beforeText ?? "{}")?.[key], doc = JSON.parse(text(at) ?? "{}"), found = [];
    for (const [event, list] of Object.entries(isObj(old) ? old : {})) for (const e of Array.isArray(list) ? list : []) if (isOurs(e)) found.push([event, e]); else { const mine = (Array.isArray(e?.hooks) ? e.hooks : []).filter(isOurs); if (mine.length) found.push([event, { ...e, hooks: mine }]); }
    if (!found.length) return;
    doc[key] ??= {};
    for (const [event, e] of found) (doc[key][event] ??= []).push(e);
    writeFileSync(at, JSON.stringify(doc, null, 2) + "\n");
  };
}
export async function rollbackLoomr({ home, dry = false, waitMs = 5000, onStep }) {
  const store = storeOf(home), { lines, say } = sayer();
  locked(store, dry);
  for (const r of recover(store, dry)) say(...r);
  const rec = recordOf(store) ?? refuse("not-installed"), j = json(journalOf(store, rec.txn));
  if (!j || j.first || j.kind !== "install") refuse("no-way-back");
  if (j.from && !existsSync(join(store, "versions", j.from, "bin", "loomr.exe"))) refuse("no-way-back");
  await idle({ bin: rec.bin, herdr: rec.herdr, store, rec }, waitMs);
  const items = [], scratch = dry ? null : join(store, "scratch"), agentOf = (path) => Object.entries(rec.configs).find(([p]) => same(p, path))?.[1].agent;
  for (const { path, before, after, config } of j.items) {
    const now = stateOf(path), agent = agentOf(path);
    let want = before;
    if (before.kind === "link" && before.old && !(existsSync(before.target) && sealTree(before.target) === before.tree)) { want = { kind: "link", target: before.old }; say("old-copy", path, before.target); }
    if (config && !like(now, after) && !like(now, before)) {
      const t = before.copy ? text(before.copy) : null;
      if (agent) want = agent === "pi" ? before : reworked(scratch, path, transplant(t, agent)) ?? now;
      else if (basename(path) === "keys.json") {
        const cur = text(path), had = t === null ? {} : parsed(t), off = cur === null ? null : withoutOurs(cur, addedBy(rec));
        let back = off === null || off === "" ? cur : off;
        if (back !== null) for (const section of Object.keys(addedBy(rec))) if (had[section] && !(section in parsed(back))) back = addSection(back, section, had[section]).text;
        want = back === null || back === cur ? now : textFile(back);
      }
      else want = now;
      say("merged-back", path);
    }
    if (!like(now, want)) items.push({ path, want, note: want.kind === "absent" ? "removed" : "restored", json: Boolean(config) });
  }
  if (j.legacy) {
    for (const rel of DERIVED) { const p = join(rec.herdr, rel); if (existsSync(p) && !j.items.some((i) => same(i.path, p))) items.push({ path: p, want: GONE, note: "removed" }); }
    const s = sharedPlan(join(rec.herdr, "shared.json"), ["loomr-mine", "loomr-edited"], "loomr"), p = join(rec.herdr, "shared.json");
    if (s && !items.some((i) => same(i.path, p))) items.push({ path: p, want: s.want, json: true });
  }
  const keysFile = join(rec.herdr, "keys.json");
  if (rec.keys?.added && !j.keysAdded && existsSync(keysFile) && !j.items.some((i) => same(i.path, keysFile))) { const off = withoutOurs(text(keysFile), rec.keys.added); if (off) items.push({ path: keysFile, want: textFile(off), json: true }); }
  const ledger = j.ledger?.op === "migrate" && j.ledger.backup && backupState(dirname(j.ledger.backup), basename(j.ledger.backup))?.status === "committed" ? { op: "rollback", backup: j.ledger.backup } : null;
  if (dry) { for (const i of items) say(i.want.kind === "absent" ? "would-remove" : "would-put", i.path); if (ledger) say("would-unmigrate", ledger.backup); return { code: 0, lines, dry: true }; }
  const { journal, done } = commit(store, { id: freshId(store, stampId() + "-rollback"), kind: "rollback", items, ledger, onStep });
  for (const { path, note } of done) if (note && !inside(path, store)) say(note, path);
  if (journal.ledger) say("unmigrated", ledgerDir(home), journal.ledger.written ?? "?", journal.ledger.aside ?? "");
  say("rolled-back", j.from ?? "legacy");
  return { code: 0, lines };
}

export async function uninstallLoomr({ home, herdr, bin, env = process.env, dry = false, purge = false, waitMs = 5000, onStep }) {
  const store = storeOf(home), { lines, say } = sayer();
  locked(store, dry);
  for (const r of recover(store, dry)) say(...r);
  const rec = recordOf(store) ?? legacyRecord({ home, herdr, bin }), at = { herdr: rec?.herdr ?? herdr, bin: rec?.bin ?? bin };
  await idle({ ...at, store, rec }, waitMs);
  const cut = rec ? null : names(join(store, "txn")).map((id) => json(journalOf(store, id))).filter((x) => x?.kind === "uninstall" && x.status === "done").at(-1), dirs = rec?.dirs ?? cut?.dirs ?? [];
  if (!rec && !cut) say("nothing");
  const items = [], gone = [], scratch = dry ? null : join(store, "scratch"), push = (path, want, note = "removed", more = {}) => items.push({ path, want, note, ...more });
  for (const [path, was] of Object.entries(rec?.owned ?? {})) {
    const now = stateOf(path);
    if (now.kind === "absent") { if (same(dirname(path), join(at.herdr, "layouts"))) gone.push(basename(path, ".json")); continue; }
    if (!like(now, was)) { say("changed-kept", path); continue; }
    push(path, GONE);
    if (same(dirname(path), join(at.herdr, "layouts"))) gone.push(basename(path, ".json"));
  }
  if (rec) {
    for (const rel of DERIVED) if (existsSync(join(at.herdr, rel))) push(join(at.herdr, rel), GONE);
    const hooks = rec.legacy ? hookFiles(home, env).map((f) => [f.path, { agent: f.agent }]) : Object.entries(rec.configs);
    for (const [path, c] of hooks) {
      const now = stateOf(path);
      if (now.kind === "absent") continue;
      try {
        const want = c.origin && now.sha === c.wrote ? (c.origin === "absent" ? GONE : existsSync(c.origin) ? fileOf(c.origin) : null) : null, off = want ?? reworked(scratch, path, hookOff(c.agent));
        if (off) push(path, off, "unhooked", { json: true });
      } catch (e) { say("hook-bad", path, e.message); }
    }
    const keysFile = join(at.herdr, "keys.json"), doc = json(keysFile), added = addedBy(rec);
    if (existsSync(keysFile) && !doc) say("json-skipped", keysFile);
    if (doc) {
      const off = withoutOurs(text(keysFile), added), left = Object.keys(doc).filter((section) => /^layout:loomr(?:-mine)?$/.test(section) && !wrote(doc, section, added));
      if (off !== null) push(keysFile, off === "" ? GONE : textFile(off), "keys-dropped", { json: true });
      if (left.length) say("keys-theirs", keysFile, left.join(", "));
    }
    const shared = sharedPlan(join(at.herdr, "shared.json"), [...gone, "loomr", "loomr-mine"], existsSync(join(at.herdr, "layouts", "flockbook.json")) ? "flockbook" : null);
    if (shared) push(join(at.herdr, "shared.json"), shared.want, null, { json: true });
    if (existsSync(recordPath(store))) push(recordPath(store), GONE, null);
  }
  if (dry) { for (const i of items) if (i.note) say("would-remove", i.path); if (purge) say("would-purge", ledgerDir(home)); return { code: 0, lines, dry: true }; }
  if (items.length) { const { done } = commit(store, { id: freshId(store, stampId() + "-uninstall"), kind: "uninstall", items, extra: { dirs }, onStep }); for (const { path, note } of done) if (note) say(note, path); }
  const user = join(at.herdr, "loomr-user"), state = ledgerDir(home), config = join(home, ".config", "loomr");
  if (purge) {
    if (existsSync(state)) { rmSync(state, { recursive: true, force: true }); say("purged", state); }
    try { rmdirSync(dirname(state)); } catch {}
    for (const p of [...MOD_DATA.map((n) => join(at.herdr, "data", n)), join(home, ".cache", "loomr")]) if (existsSync(p)) { rmSync(p, { recursive: true, force: true }); say("purged", p); }
    const path = join(at.herdr, "shared.json"), t = text(path), doc = json(path), mine = doc ? Object.keys(doc).filter((k) => MOD_STATE.some((p) => k.startsWith(p))) : [];
    if (mine.length) { for (const k of mine) delete doc[k]; put(store, path, textFile(/^\s*\{\s*\n/.test(t) ? JSON.stringify(doc, null, 2) + "\n" : JSON.stringify(doc))); say("purged-keys", mine.length, path); }
  } else if (existsSync(state)) say("kept-ledger", state);
  if (existsSync(user)) say("kept-user", user);
  if (existsSync(config)) say("kept-config", config);
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) if (!inside(store, d) && !same(store, d)) try { rmdirSync(d); } catch {}
  if (rec || cut) say("uninstalled");
  return { code: 0, lines, store };
}

export function addKeys({ home, onStep }) {
  const store = storeOf(home), { lines, say } = sayer();
  locked(store);
  const rec = recordOf(store);
  if (!rec?.keys?.pending) return { code: 0, lines };
  const path = join(rec.herdr, "keys.json"), plan = keysPlan(path, rec, keysOf(join(store, "versions", rec.current))), pathsFile = join(rec.herdr, "loomr", "paths.json");
  if (plan.keys.pending) return { code: 0, lines };
  const paths = textFile(JSON.stringify({ ...json(pathsFile), keys: undefined }, null, 2) + "\n"), next = { ...rec, keys: plan.keys, owned: { ...rec.owned, [Object.keys(rec.owned).find((p) => same(p, pathsFile)) ?? pathsFile]: plain(paths) } };
  commit(store, { id: freshId(store, stampId() + "-keys"), kind: "keys", items: [...(plan.want ? [{ path, want: plan.want, json: true }] : []), { path: pathsFile, want: paths }, { path: recordPath(store), want: textFile(JSON.stringify(next, null, 2) + "\n") }], onStep });
  say(plan.keys.theirs ? "keys-theirs" : "keys-added", path, plan.keys.theirs?.join(", ") ?? "");
  return { code: 0, lines };
}

const FLAGS = { "--dry-run": "dry", "--purge-state": "purge", "--accept-no-return": "acceptNoReturn" }, VALUES = { "--home": "home", "--herdr": "herdr", "--bin": "bin", "--version-dir": "versionDir", "--src": "src", "--head": "head", "--locale": "locale", "--report": "report", "--wait-ms": "waitMs" };
export async function setup(args, { env = process.env, version } = {}) {
  const [what, ...rest] = args, o = {};
  for (let i = 0; i < rest.length; i++) { if (FLAGS[rest[i]]) o[FLAGS[rest[i]]] = true; else if (VALUES[rest[i]] && rest[i + 1] !== undefined) o[VALUES[rest[i]]] = rest[++i]; else refuse("usage", rest[i]); }
  if (process.platform !== "win32") refuse("windows-only");
  const home = resolve(o.home ?? homeOf(env)), opts = { ...o, env, home, herdr: resolve(o.herdr ?? join(home, ".config", "herdr-app")), bin: resolve(o.bin ?? join(home, ".local", "bin")), ...(o.waitMs ? { waitMs: Number(o.waitMs) } : {}) };
  let r;
  try {
    if (what === "stage") { stage({ src: resolve(o.src), to: resolve(o.versionDir), head: o.head || null, version, bin: opts.bin, locale: o.locale }); r = { code: 0, lines: [] }; }
    else if (what === "install") r = await installLoomr(opts);
    else if (what === "rollback") r = await rollbackLoomr(opts);
    else if (what === "uninstall") r = await uninstallLoomr(opts);
    else if (what === "keys") r = addKeys(opts);
    else refuse("usage", what ?? "");
  } catch (e) { r = { code: 1, lines: [{ key: "refuse:" + (e instanceof Refusal ? e.key : "error"), args: (e instanceof Refusal ? e.args : [e.message]).map(String) }] }; }
  if (o.report) writeFileSync(o.report, r.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { code: r.code, out: o.report ? "" : r.lines.map((l) => [l.key, ...l.args].join("\t")).join("\n") + (r.lines.length ? "\n" : "") };
}
