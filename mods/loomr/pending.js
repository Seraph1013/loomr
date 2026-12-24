import { exec, home } from "herdr";
import { feedBin, loadFeed, waitingIn } from "./core/view.js";
import { keepDesk, onWindows } from "./desk.js";

const EVERY_MS = 10_000;
let count = 0, at = 0;
export const pendingCount = () => count;
export async function pollPending(cx) {
  if (Date.now() - at < EVERY_MS) return;
  at = Date.now();
  try {
    const seen = await loadFeed((args) => exec(feedBin(home()), args), undefined, undefined, { desk: onWindows() });
    keepDesk(seen);
    const n = waitingIn(seen.threads, seen).length;
    if (n !== count) { count = n; cx?.notify?.(); }
  } catch { }
}
