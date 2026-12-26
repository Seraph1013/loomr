import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ancestry } from "./caller.js";
import { outboxRoot } from "./confine.js";
import { WAKE, feedSeq, look, readThreads } from "./ledger.js";
import { enqueueNotification, flushNotifyQueue, readArms, seatName, registerPosts, tickWorkerWatchdog, waitsForLead } from "./notify-queue.js";
import { noticeOutboxPosts, outboxNotices } from "./commands.js";
import { drainOutboxes } from "./reconciler.js";
import { kvDrop, kvGet, kvPut } from "./store.js";
import { claimName } from "./winbox.js";

const bare = (t) => String(t ?? "").replace(/^hc:/, "");
const WIN = process.platform === "win32";
export async function postOutboxes({ file, env, exec, state }) {
  state.seen ??= (WIN ? kvGet(file, "deliver", "seen") : null) ?? feedSeq(file);
  if (WIN && kvGet(file, "deliver", "seen") === null) registerPosts(file, state.seen, state.seen, []);
  await drainOutboxes(file);
  const { seq, fresh } = look(file, (feed) => ({ seq: feed.seq(), fresh: feed.since(state.seen) }));
  const from = state.seen, posted = fresh.filter((e) => e.role === "worker" && String(e.idempotency_key ?? "").startsWith("outbox:"));
  if (WIN && seq !== from && !registerPosts(file, from, seq, env.LOOM_NO_NOTIFY === "1" ? [] : outboxNotices(file, posted))) { state.seen = null; return []; }
  state.seen = seq;
  return WIN ? [] : noticeOutboxPosts({ file, env, exec, posted });
}

export const LOOK_MS = 1000, WORK_MS = 3000, EXIT_MS = 5000, STAY_MS = 570_000, LINGER_MS = 15_000, ALONE_MS = 15_000;

const seatOf = (t) => bare(t.terminal) + "@" + t.dispatched_at;
const waitsForWorker = (t) => Boolean(t.terminal && t.dispatched_at && !t.retired && !t.verified && !t.blocked_kind && !t.delivered_at);
export async function tickWorkerExits({ file, exec, state = {} }) {
  const open = readThreads(file).filter(waitsForWorker), missed = (state.missed ??= new Map());
  if (!open.length) { missed.clear(); return []; }
  const r = await exec(["hc", "ls", "--json"]).catch(() => null);
  let list = null;
  try { list = r?.code === 0 ? JSON.parse(r.stdout).terminals : null; } catch {}
  if (!Array.isArray(list)) return [];
  const live = new Set(list.filter((t) => t.state === "live").flatMap((t) => [bare(t.address), t.name].filter(Boolean))), out = [], keys = new Set();
  for (const t of open) {
    const key = seatOf(t);
    if (live.has(bare(t.terminal)) || live.has(t.terminal)) continue;
    keys.add(key);
    if (!missed.has(key)) { missed.set(key, 1); continue; }
    if (kvGet(file, "worker_exit", t.thread) === key) continue;
    const proved = look(file, (feed) => feed.timeline(t.thread).some((e) => e.kind === "evidence" && e.role === "worker" && e.ts >= t.dispatched_at));
    if (!proved) {
      enqueueNotification(file, { to: t.dispatcher_terminal ?? null, runtime: "hc", thread: t.thread, repo: t.repo, kind: "hold", summary: "worker exited", text: "worker " + t.terminal + " exited without evidence" });
      out.push(t.thread);
    }
    kvPut(file, "worker_exit", t.thread, key);
    kvDrop(file, "watchdog", [bare(t.terminal)]);
  }
  for (const k of missed.keys()) if (!keys.has(k)) missed.delete(k);
  return out;
}

export async function deliverOnce({ file, env, exec, state, now = Date.now(), seat = claimName }) {
  if (!(state.mine ||= seat(seatName(file)))) return false;
  if (now - (state.exitsAt ?? 0) >= EXIT_MS) { state.exitsAt = now; try { await tickWorkerExits({ file, exec, state }); } catch {} }
  try { await tickWorkerWatchdog({ file, env, exec, now }); } catch {}
  try { await postOutboxes({ file, env, exec, state }); } catch {}
  const mark = wakeOf(file);
  if (waitsForLead(file).only && mark === state.mark && now - state.flushedAt < ALONE_MS) return true;
  state.mark = mark; state.flushedAt = now;
  await flushNotifyQueue({ file, env, exec, now });
  return true;
}

const wakeOf = (file) => { try { return readFileSync(join(dirname(file), WAKE), "utf8"); } catch { return ""; } };
function draftsOf(file) {
  try { return readdirSync(outboxRoot(file), { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => readdirSync(join(outboxRoot(file), d.name)).filter((n) => n.endsWith(".json")).map((n) => d.name + "/" + n)); } catch { return []; }
}
const stamp = (file) => [wakeOf(file), ...draftsOf(file)].join();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function watchDeliveries({ file, env, exec, stayMs = STAY_MS, lingerMs = LINGER_MS, owner = windowOf(), sleep = Bun.sleep, once = deliverOnce, seat = claimName }) {
  if (!owner) return "no window to work for";
  if (!seat("loomr-deliver-window-" + owner + "-" + seatName(file))) return "this window already has one";
  const state = {}, until = Date.now() + stayMs, waits = (t) => waitsForWorker(t) && kvGet(file, "worker_exit", t.thread) !== seatOf(t);
  let was = null, mark = "", at = 0, busy = false, last = Date.now();
  while (Date.now() < until && alive(owner)) {
    const now = Date.now(), seen = stamp(file);
    if (seen !== was || busy) last = now;
    if (now - last >= lingerMs) return "idle " + mark;
    if (seen !== was || (busy && now - at >= WORK_MS)) {
      at = now; was = seen; mark = wakeOf(file);
      try { await once({ file, env, exec, state, now, seat }); } catch {}
      try { const left = waitsForLead(file); busy = (left.any && !left.only) || readArms(file).length > 0 || draftsOf(file).length > 0 || readThreads(file).some(waits); } catch { busy = false; }
    }
    await sleep(LOOK_MS);
  }
  return "done";
}
export const windowOf = (line = ancestry()) => (line.find((p, i) => i > 0 && /^herdr-app(?:\.exe)?$/i.test(p.name)) ?? null)?.pid ?? null;
