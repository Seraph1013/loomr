import { exec, home, checking, window } from "herdr";
import { loomrBin, onWindows } from "./desk.js";

export const AGAIN_MS = 20_000, SOON_MS = 1000;
export async function keepDelivering(cx) {
  if (checking()) return;
  if (!window()?.platform) { cx.timer.after(SOON_MS, (cx) => cx.spawn(keepDelivering)); return; }
  if (!onWindows()) return;
  let said = "";
  try { said = String((await exec(loomrBin(home()), ["deliver", "--watch"], { timeout: 600_000 }))?.stdout ?? ""); } catch { }
  cx.timer.after(said.startsWith("done") ? SOON_MS : AGAIN_MS, (cx) => cx.spawn(keepDelivering));
}
