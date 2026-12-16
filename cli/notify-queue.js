// Interrupt-free delivery: a notice (evidence, a human's answer, a worker's blocked) for a lead that is mid-turn
// (hc status "working") waits in a queue beside the feed log; serve flushes it once that terminal goes idle (or the
// oldest item waited maxWaitMs), merged into one line per terminal. A terminal that is gone drops its queue, and so does
// a notice that is moot by flush time (see `moot`): it would only wake the lead.
import { appendFileSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeRuntime } from "./runtime.js";
import { atomicReplace } from "./platform.js";

export const queuePath = (file) => join(dirname(file), "notify-queue.jsonl");
export const pidPath = (file) => join(dirname(file), "serve.pid");

const readLines = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "").split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const appendItems = (p, items) => items.length && appendFileSync(p, items.map((i) => JSON.stringify(i) + "\n").join(""));

export function serveAlive(file) {
  try { const pid = Number.parseInt(readFileSync(pidPath(file), "utf8"), 10); if (!(pid > 0)) return false; process.kill(pid, 0); return true; }
  catch (e) { return e?.code === "EPERM"; }
}
export const writeServePid = (file) => writeFileSync(pidPath(file), String(process.pid));
export function clearServePid(file) {
  try { if (readFileSync(pidPath(file), "utf8").trim() === String(process.pid)) unlinkSync(pidPath(file)); } catch {}
}

// One O_APPEND write of one line: concurrent writers never interleave.
// kind: evidence | reply | blocked; text: what the notice says after the thread id.
export const enqueueNotification = (file, { to, runtime, thread, kind = "evidence", summary, text = `evidence ready (${summary})`, msg, ts = new Date().toISOString() }) =>
  appendItems(queuePath(file), [{ to, runtime, thread, kind, summary, text, msg, ts }]);

// Receipts of raw sends that reached their terminal (`send --raw`, then `reply --role human`, are two commands, run by
// serve or by the panel): only a receipt lets the lead's copy say the worker already has the answer. Text is
// kept as a hash; the file starts over at 64 KB, and a lost receipt only makes the copy say "not sent".
const RECEIPT_MS = 60_000;
const receiptPath = (file) => join(dirname(file), "raw-sent.jsonl");
const textHash = (text) => String(Bun.hash(text));
export function recordRawSend(file, to, text, now = Date.now()) {
  try {
    const p = receiptPath(file), line = JSON.stringify({ to, text: textHash(text), ts: now }) + "\n";
    if ((statSync(p, { throwIfNoEntry: false })?.size ?? 0) > 64 * 1024) writeFileSync(p, line); else appendFileSync(p, line);
  } catch {}
}
export function wasRawSent(file, to, text, now = Date.now()) {
  try { const h = textHash(text); return readLines(receiptPath(file)).some((r) => r.to === to && r.text === h && Math.abs(now - r.ts) <= RECEIPT_MS); } catch { return false; }
}

export function formatMergedNotification(items) {
  if (items.some((i) => (i.kind ?? "evidence") !== "evidence")) return formatMixed(items);
  const by = new Map();
  for (const i of items) by.set(i.thread, { summary: i.summary, n: (by.get(i.thread)?.n ?? 0) + 1 });
  const part = ([t, { summary, n }]) => `${t} (${summary})${n > 1 ? " ×" + n : ""}`;
  const all = [...by];
  if (all.length === 1) { const [t, { summary, n }] = all[0]; return `<loomr> ${t} evidence ready (${summary})${n > 1 ? " ×" + n : ""} · loomr show ${t}`; }
  return `<loomr> ${all.length} threads evidence ready: ${all.map(part).join(" · ")} · loomr show <T>`;
}

// Evidence and blocked keep the latest text per thread; every distinct human answer is listed, none hides another.
function formatMixed(items) {
  const by = new Map();
  for (const i of items) {
    const kind = i.kind ?? "evidence", text = i.text ?? `evidence ready (${i.summary})`, k = [i.thread, kind, kind === "reply" ? text : ""].join("\0");
    by.set(k, { thread: i.thread, text, n: (by.get(k)?.n ?? 0) + 1 });
  }
  const parts = [...by.values()], threads = new Set(parts.map((p) => p.thread));
  const lines = parts.map(({ thread, text, n }) => `${thread} ${text}${n > 1 ? " ×" + n : ""}`);
  return `<loomr> ${parts.length > 1 ? parts.length + " notices: " : ""}${lines.join(" | ")} · loomr show ${threads.size === 1 ? parts[0].thread : "<T>"}`;
}

// Thread snapshots by id. feed.js imports this module, so feed.js is loaded lazily here (no import cycle at module
// load). Fails open: with a missing or unreadable log no notice is moot.
export async function feedThreads(file) {
  try {
    if (!existsSync(file)) return new Map();
    const { readEvents, foldThreads } = await import("./feed.js");
    return new Map(foldThreads(await readEvents(file)).map((t) => [t.thread, t]));
  } catch { return new Map(); }
}

// Nothing left to act on: the thread is retired, its evidence is verified, or its question is already answered.
// A human's answer on a verified thread still stands.
const moot = (t, kind = "evidence") => Boolean(t && (t.retired || (kind === "evidence" && t.verified) || (kind === "blocked" && !t.blocked_kind)));

export async function flushNotifyQueue({ file, env = process.env, exec, now = Date.now(), maxWaitMs = 5 * 60 * 1000 } = {}) {
  const q = queuePath(file), claim = q + "." + process.pid + ".flushing";
  if (!existsSync(q)) return { sent: 0, dropped: 0, pending: 0 };
  try { atomicReplace(q, claim); } catch { return { sent: 0, dropped: 0, pending: 0 }; } // claim the batch; new appends start a fresh file
  const items = readLines(claim), groups = new Map(), lives = new Map(), keep = [];
  let sent = 0, dropped = 0;
  const threads = items.length ? await feedThreads(file) : new Map();
  for (const i of items) {
    if (moot(threads.get(i.thread), i.kind)) { dropped++; continue; }
    const k = i.runtime + "\0" + i.to;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  for (const group of groups.values()) {
    const { to, runtime } = group[0];
    try {
      const rt = makeRuntime(runtime, { env, exec });
      if (!lives.has(runtime)) lives.set(runtime, await rt.liveStatus());
      const live = lives.get(runtime);
      if (!live.has(to)) { dropped += group.length; continue; }
      const oldest = Math.min(...group.map((i) => Date.parse(i.ts) || now));
      if (live.get(to) === "working" && now - oldest < maxWaitMs) { keep.push(...group); continue; }
      if ((await rt.send(to, formatMergedNotification(group))).ok) sent += group.length; else keep.push(...group);
    } catch { keep.push(...group); }
  }
  // An append that opened the old path just before the rename landed in the claim file after we read it: keep it too.
  const late = readLines(claim).slice(items.length);
  try { unlinkSync(claim); } catch {}
  appendItems(q, [...keep, ...late]);
  return { sent, dropped, pending: keep.length + late.length };
}
