import { exec, home } from "herdr";
import { feedBin, loadFeed, pendingOf } from "./core/view.js";

const EVERY_MS = 10_000;
let count = 0, at = 0;
export const pendingCount = () => count;
export async function pollPending(cx) {
  if (Date.now() - at < EVERY_MS) return;
  at = Date.now();
  try {
    const { threads } = await loadFeed((args) => exec(feedBin(home()), args));
    const n = pendingOf(threads).length;
    if (n !== count) { count = n; cx?.notify?.(); }
  } catch { }
}
