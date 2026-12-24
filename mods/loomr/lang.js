import { exec, window, checking } from "herdr";
import { shared, setShared } from "./snap.js";
import { setLang, pickLang } from "./core/i18n.js";
import { LOCALE } from "./core/place.js";
import { setting } from "./config.js";

export const KEY_LOCALE = "loomr.locale";
export const useLang = () => setLang(pickLang(setting("language"), shared(KEY_LOCALE) ?? LOCALE));

const LOOKS = {
  windows: [["reg.exe", ["query", "HKCU\\Control Panel\\Desktop", "/v", "PreferredUILanguages"]], ["reg.exe", ["query", "HKCU\\Control Panel\\International", "/v", "LocaleName"]]],
  macos: [["defaults", ["read", "-g", "AppleLanguages"]]],
  linux: [["sh", ["-c", "echo ${LC_ALL:-${LC_MESSAGES:-$LANG}}"]]],
};
export const localeIn = (text) => /(?:^|[\s"(])([a-z]{2,3})(?:[-_][A-Za-z]{2,4})*(?=[\s".,;)]|$)/m.exec(String(text ?? "").replace(/^.*REG_\w+\s+/m, ""))?.[0].trim().replace(/^["(]+/, "") ?? null;
export const LOOK_MS = 2000;
let looked = false, asked = 0;
export async function findLocale() {
  const platform = window()?.platform;
  if (looked || !platform || checking() || Date.now() - asked < LOOK_MS - 500) return;
  asked = Date.now();
  for (const [cmd, args] of LOOKS[platform] ?? []) {
    let r = null;
    try { r = await exec(cmd, args, { timeout: 4000 }); } catch { }
    const found = r?.code === 0 ? localeIn(r.stdout) : null;
    if (found) { looked = true; if (shared(KEY_LOCALE) !== found) setShared(KEY_LOCALE, found); return; }
  }
  looked = true;
}
