import { exec, home, checking, window, watchFolder, readTextFile } from "herdr";
import { stateDir } from "./core/view.js";
import { loomrBin, onWindows } from "./desk.js";

export const WAKE = "deliver.wake", AGAIN_MS = 20_000, SOON_MS = 1000, SETTLE_MS = 250, REARM_MS = 3000, BLIND_MS = 60_000, LOOK_ANYWAY_MS = 300_000;
export const wait = (cx, ms) => new Promise((done) => cx.timer.after(ms, () => done()));
const slashed = (p) => String(p).replaceAll("\\", "/");
export const isDraft = (p) => /\/outbox\/[^/]+\/[^/]+\.json$/.test(slashed(p));
const read = async (p) => { try { return { text: await readTextFile(p) }; } catch { return { text: undefined }; } };

export async function keepDelivering(cx) {
  if (checking()) return;
  if (!window()?.platform) { cx.timer.after(SOON_MS, (cx) => cx.spawn(keepDelivering)); return; }
  if (!onWindows()) return;
  const dir = stateDir(home()), drafts = new Set();
  let blindAt = 0, blind = false, rang = false, ring = () => {};
  const listen = async (cx) => {
    for (let lost = false, at = 0; ;) {
      let paths = null;
      try { paths = await watchFolder(dir); } catch { }
      const all = (paths ?? []).map(slashed);
      if (!all.length) {
        lost = true; ring();
        if (Date.now() - at < REARM_MS) await wait(cx, REARM_MS);
        at = Date.now();
        continue;
      }
      for (const p of all) if (isDraft(p)) drafts.add(p);
      if (lost || all.some((p) => p.toLowerCase() === slashed(dir).toLowerCase())) blind = true;
      lost = false;
      if (all.some((p) => p.endsWith("/" + WAKE))) rang = true;
      if (blind || rang || drafts.size) ring();
    }
  };
  cx.spawn(listen);
  for (;;) {
    drafts.clear(); blind = rang = false;
    let said = "";
    try { said = String((await exec(loomrBin(home()), ["deliver", "--watch"], { timeout: 600_000 }))?.stdout ?? ""); } catch { }
    if (said.startsWith("done")) { await wait(cx, SOON_MS); continue; }
    const idle = /^idle ?(\S*)/.exec(said);
    let over = false;
    const end = wait(cx, idle ? LOOK_ANYWAY_MS : AGAIN_MS).then(() => { over = true; });
    while (!over) {
      const bell = new Promise((r) => { ring = r; });
      for (const p of [...drafts]) if ((await read(p)).text === null) drafts.delete(p);
      if (idle && ((await read(dir + "/" + WAKE)).text ?? "").trim() !== idle[1]) break;
      const calm = blind ? blindAt + BLIND_MS - Date.now() : null;
      if (blind && calm <= 0) blindAt = Date.now();
      if (drafts.size || (blind && calm <= 0)) break;
      if (!idle && rang) break;
      await Promise.race(blind ? [bell, end, wait(cx, calm)] : [bell, end]);
    }
    await wait(cx, idle ? SETTLE_MS : REARM_MS);
  }
}
