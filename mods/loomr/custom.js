import { appHome, readTextFile, writeTextFile, watchFolder, shared, setShared, run, themes, fonts, exec, window, notify, checking } from "herdr";
import { LIGHT, DARK, BLANK, MINE, MINE_THEMES, readCustom, resolve, writeItem, layoutFor, themeFor, dress, scaled } from "./core/custom.js";

export const KEY_CUSTOM = "loomr.custom";
export const userDir = () => `${appHome()}/loomr-user`;
export const userFile = () => `${userDir()}/custom.json`;
const POLL_MS = 2500;
const PLAIN = resolve(null);

let memo = { rev: null, cfg: PLAIN };
export function custom() {
  const s = shared(KEY_CUSTOM);
  const rev = s?.rev ?? null;
  if (memo.rev !== rev) memo = { rev, cfg: s?.good ? resolve(s.good) : PLAIN };
  return memo.cfg;
}
export const usingNow = () => (shared(KEY_CUSTOM)?.good ? "上一份有效的设置" : "默认设置");
export const customErrors = () => shared(KEY_CUSTOM)?.errors ?? [];
export const dressed = (el, names) => dress(el, memo.cfg.style, names);
export const tall = (n) => scaled("h", n, custom().style);

const fontNames = () => { try { return [...new Set([...(fonts() ?? []), "Geist", "Geist Mono", "JetBrains Mono"])]; } catch { return null; } };
const read = async (path) => { try { return await readTextFile(path); } catch { return null; } };
async function put(path, text) {
  const old = await read(path);
  if (old === text) return false;
  await writeTextFile(path, text, old);
  return true;
}

export async function loadCustom() {
  const source = await read(userFile()), was = shared(KEY_CUSTOM);
  if (!was || was.source !== source) {
    const r = source === null ? { value: null, errors: [] } : readCustom(source, { fonts: fontNames() });
    const good = r.errors.length ? was?.good ?? null : r.value;
    setShared(KEY_CUSTOM, { source, good, errors: r.errors, rev: `${Date.now()}-${source?.length ?? 0}` });
    if (r.errors.length) notify({ title: `定制文件有错，先用${usingNow()}`, body: errorShort(r.errors[0]), level: "warning", timeout: 6000 });
  }
  await placeLayout(custom());
}
export const errorLine = (e) => `${e.where}：${e.got}。${e.allow}`;
export const errorShort = (e) => errorLine(e.allow.length > 60 ? { ...e, allow: `${e.allow.slice(0, 40).replace(/、[^、]*$/, "")}……完整清单在 Loomr 设置里` } : e);

export async function placeLayout(cfg) {
  const shown = shared("layout");
  if (shown !== "loomr" && shown !== MINE) return;
  if (!cfg.ownLayout) { if (shown === MINE) run("layout.switch", { name: "loomr" }); return; }
  let base = null;
  try { base = JSON.parse(await read(`${appHome()}/layouts/loomr.json`)); } catch { }
  const tree = base && layoutFor(base, cfg);
  if (!tree) return;
  const all = themes(), from = (name) => all.find((x) => x.name === name)?.colors;
  for (const [mode, flock, fallback] of [["light", "flockbook-light", LIGHT], ["dark", "flockbook", DARK]]) {
    const colors = from(typeof base.theme === "object" ? base.theme[mode] : null) ?? from(flock) ?? {};
    await put(`${appHome()}/themes/${MINE_THEMES[mode]}.json`, JSON.stringify(themeFor(colors, cfg.colors[mode], fallback), null, 2) + "\n");
  }
  await put(`${appHome()}/layouts/${MINE}.json`, JSON.stringify(tree, null, 2) + "\n");
  if (shown === "loomr") run("layout.switch", { name: MINE });
}

const quietly = (fn) => async (cx) => { try { await fn(); } catch { } cx?.notify?.(); };
export function startCustom(cx) {
  if (checking()) return;
  cx?.spawn?.(quietly(loadCustom));
  cx?.timer?.every?.(POLL_MS, (cx) => cx.spawn(quietly(loadCustom)));
  cx?.spawn?.(async (cx) => {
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
