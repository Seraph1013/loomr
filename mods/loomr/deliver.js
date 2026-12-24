import { exec, home, checking, window, watchFolder } from "herdr";
import { stateDir } from "./core/view.js";
import { loomrBin, onWindows } from "./desk.js";

export const AGAIN_MS = 20_000, SOON_MS = 1000, SETTLE_MS = 250, LOOK_ANYWAY_MS = 300_000;
export async function keepDelivering(cx) {
  if (checking()) return;
  if (!window()?.platform) { cx.timer.after(SOON_MS, (cx) => cx.spawn(keepDelivering)); return; }
  if (!onWindows()) return;
  const change = watchFolder(stateDir(home()));
  let said = "", gone = false;
  try { said = String((await exec(loomrBin(home()), ["deliver", "--watch"], { timeout: 600_000 }))?.stdout ?? ""); } catch { }
  const next = (ms) => { if (gone) return; gone = true; cx.timer.after(ms, (cx) => cx.spawn(keepDelivering)); };
  if (!said.startsWith("idle")) { change.cancel?.(); next(said.startsWith("done") ? SOON_MS : AGAIN_MS); return; }
  cx.timer.after(LOOK_ANYWAY_MS, () => { if (!gone) change.cancel?.(); });
  let paths = null;
  try { paths = await change; } catch { }
  next(paths?.length ? SETTLE_MS : AGAIN_MS);
}
