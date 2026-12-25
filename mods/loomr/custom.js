import { appHome, readTextFile, writeTextFile, watchFolder, run, themes, fonts, exec, window, notify, checking } from "herdr";
import { shared, setShared } from "./snap.js";
import { tr, langNow } from "./core/i18n.js";
import { LIGHT, DARK, innerRadius } from "./core/design.js";
import { BLANK, MINE, MINE_THEMES, readCustom, resolve, writeItem, layoutFor, themeFor, dress, scaled } from "./core/custom.js";

export const KEY_CUSTOM = "loomr.custom";
export const userDir = () => `${appHome()}/loomr-user`;
export const userFile = () => `${userDir()}/custom.json`;
const POLL_MS = 2500, WATCHED_MS = 15_000, PLACE_MS = 60_000;
const PLAIN = resolve(null);

let memo = { rev: null, cfg: PLAIN };
export function custom() {
  const s = shared(KEY_CUSTOM);
  const rev = s?.rev ?? null;
  if (memo.rev !== rev) memo = { rev, cfg: s?.good ? resolve(s.good) : PLAIN };
  return memo.cfg;
}
export const usingNow = () => (shared(KEY_CUSTOM)?.good ? tr("the last good settings") : tr("the default settings"));
export const customErrors = () => shared(KEY_CUSTOM)?.errors ?? [];
export const dressed = (el, names) => dress(el, memo.cfg.style, names);
export const inner = (outer, inset) => (custom().style.radius === 1 ? innerRadius(outer, inset) : `${innerRadius(outer, inset, custom().style.radius)}px`);
export const tall = (n) => scaled("h", n, custom().style);

const fontNames = () => { try { return [...new Set([...(fonts() ?? []), "Geist", "Geist Mono", "JetBrains Mono"])]; } catch { return null; } };
const read = async (path) => { try { return await readTextFile(path); } catch { return null; } };
async function put(path, text) {
  const old = await read(path);
  if (old === text) return false;
  await writeTextFile(path, text, old);
  return true;
}

const NOT_UTF8 = "\0not utf-8";
async function readUser(was) {
  try { return await readTextFile(userFile()); }
  catch (e) { return /utf-?8/i.test(String(e?.message ?? e)) ? NOT_UTF8 : was?.source ?? null; }
}
const wrongEncoding = () => ({ value: null, errors: [{ where: tr("The whole file"), got: tr("it is not saved as UTF-8"), allow: tr("Save it again as UTF-8: in Notepad, Save as, then Encoding: UTF-8") }] });

let told = null;
export async function loadCustom() {
  const source = await readUser(shared(KEY_CUSTOM)), was = shared(KEY_CUSTOM);
  if (!was || was.source !== source || (was.errors?.length && was.lang !== langNow())) {
    const r = source === null ? { value: null, errors: [] } : source === NOT_UTF8 ? wrongEncoding() : readCustom(source, { fonts: fontNames() });
    const good = r.errors.length ? was?.good ?? null : r.value;
    setShared(KEY_CUSTOM, { source, good, errors: r.errors, lang: langNow(), rev: `${Date.now()}-${source?.length ?? 0}` });
    const again = told === source || (was?.source === source && was.errors?.length > 0);
    told = r.errors.length ? source : null;
    if (r.errors.length && !again) notify({ title: tr("Custom file has an error; using {0} for now", usingNow()), body: errorShort(r.errors[0]), level: "warning", timeout: 6000 });
  }
  await placeLayout(custom());
}
export const errorLine = (e) => tr("{0}: {1}. {2}", e.where, e.got, e.allow);
export const errorShort = (e) => errorLine(e.allow.length > 60 ? { ...e, allow: `${e.allow.slice(0, 40).replace(/[、,][^、,]*$/, "")}${tr("… the whole list is in Loomr settings")}` } : e);

let placed = { key: null, at: 0 };
export async function placeLayout(cfg) {
  const shown = shared("layout");
  if (shown !== "loomr" && shown !== MINE) return;
  const bar = window()?.buttons === true;
  if (!cfg.ownLayout && !bar) { if (shown === MINE) run("layout.switch", { name: "loomr" }); return; }
  const text = await read(`${appHome()}/layouts/loomr.json`), key = `${memo.rev}|${bar}|${shown}|${text?.length}|${themes().length}`;
  if (placed.key === key && Date.now() - placed.at < PLACE_MS) return;
  let base = null;
  try { base = JSON.parse(text); } catch { }
  const tree = base && layoutFor(base, cfg, { bar });
  if (!tree) return;
  const all = themes(), from = (name) => all.find((x) => x.name === name)?.colors;
  for (const [mode, flock, fallback] of [["light", "flockbook-light", LIGHT], ["dark", "flockbook", DARK]]) {
    const colors = from(typeof base.theme === "object" ? base.theme[mode] : null) ?? from(flock) ?? {};
    await put(`${appHome()}/themes/${MINE_THEMES[mode]}.json`, JSON.stringify(themeFor(colors, cfg.colors[mode], fallback), null, 2) + "\n");
  }
  await put(`${appHome()}/layouts/${MINE}.json`, JSON.stringify(tree, null, 2) + "\n");
  placed = { key, at: Date.now() };
  if (shown === "loomr") run("layout.switch", { name: MINE });
}

const quietly = (fn) => async (cx) => { try { await fn(); } catch { } cx?.notify?.(); };
export function startCustom(cx) {
  if (checking()) return;
  cx?.spawn?.(quietly(loadCustom));
  cx?.timer?.every?.(window()?.platform === "windows" ? WATCHED_MS : POLL_MS, (cx) => cx.spawn(quietly(loadCustom)));
  cx?.spawn?.(async (cx) => {
    if (window()?.platform === "windows") await ensureDir().catch(() => {});
    for (;;) {
      let ch = null;
      try { ch = await watchFolder(userDir()); } catch { return; }
      if (!ch?.length) return;
      await quietly(loadCustom)(cx);
    }
  });
}

async function ensureDir() {
  if (window()?.platform === "windows") await exec("cmd.exe", ["/d", "/c", "mkdir", userDir().replace(/\//g, "\\")]);
  else await exec("mkdir", ["-p", userDir()]);
}
async function save(make) {
  for (let i = 0; i < 3; i++) {
    const old = await read(userFile());
    let text;
    try { text = make(old); } catch { return false; }
    try { await writeTextFile(userFile(), text, old); }
    catch { if (old === null) await ensureDir().catch(() => {}); continue; }
    await loadCustom();
    return true;
  }
  return false;
}
export const setItem = (path, value) => save((old) => writeItem(old, path, value));
export async function replaceFile(text) {
  const old = await read(userFile());
  if (old?.trim() && old !== BLANK) {
    const d = new Date(), two = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    try { await writeTextFile(`${userDir()}/custom.backup-${stamp}.json`, old, null); } catch { return false; }
  }
  return save(() => text);
}
export const restoreDefaults = () => replaceFile(BLANK);
export async function useExample(name) {
  const text = await read(`${appHome()}/mods/loomr/examples/${name}.json`);
  return text ? replaceFile(text) : false;
}
export async function openUserFile() {
  if ((await read(userFile())) === null) await save(() => BLANK);
  if (window()?.platform === "windows") return exec("cmd.exe", ["/d", "/c", "start", "", "notepad.exe", userFile().replace(/\//g, "\\")]);
  return exec("open", ["-t", userFile()]);
}
export async function freshConfig() {
  const source = await read(userFile());
  const r = readCustom(source ?? "", { fonts: fontNames() });
  return r.errors.length ? null : resolve(r.value);
}
