import { appHome, readTextFile, watchFolder, window, focused, checking, run } from "herdr";
import { shared } from "./snap.js";
import { keyKeeper, chordsOf } from "./core/keys.js";
import { shownScreen } from "./state.js";
import { onWindows } from "./desk.js";

const read = async () => { try { return await readTextFile(`${appHome()}/keys.json`); } catch { return null; } };
const keeper = keyKeeper({ now: Date.now, place: () => shared("layout"), watch: () => watchFolder(appHome()), look: async () => { const t = await read(); return t === null ? null : `${shared("layout")}\n${t}`; } });
export const keepKeys = (cx, keys) => { if (!checking()) keeper.bind(cx, keys); };
export const watchKeys = (cx) => { if (!checking() && window()?.platform !== "linux") keeper.watch(cx); };

const TERMINAL_KEYS = { sidebar: "ctrl-b", find: "ctrl-f", "find-next": "ctrl-g" };
export function typingIn() {
  const f = focused();
  return f?.terminal && (shownScreen() === "tab" || f.pane === null) ? f.terminal : null;
}
export async function terminalTakes(command) {
  const keys = onWindows() ? TERMINAL_KEYS[command] : null, terminal = keys ? typingIn() : null;
  if (!terminal) return false;
  const chords = chordsOf(await read(), shared("layout"), `loomr.${command}`);
  if (!chords.includes(keys)) return false;
  run("terminal.send_key", { keys, terminal });
  return true;
}
