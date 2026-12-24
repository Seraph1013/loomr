import { feedSeq, look, readEvents, readThreads, relTime } from "./ledger.js";
import { withStatus } from "../core/ledger.js";
import { liveTerminals, noticeOutboxPosts, tickObserveLaunch, tickObserveTimeouts } from "./commands.js";
import { readBots } from "./config.js";
import { webhookTick, WEBHOOK_TICK_MS } from "./bot.js";
import { makeRuntime, spawnExec } from "./runtime.js";
import { flushNotifyQueue, tickWorkerWatchdog } from "./notify-queue.js";
import { guardedTerminals } from "./registry.js";
import { bare, hcTerminals, mapTerminals, terminalRepos } from "./terminals.js";
import { checkoutOf, runReconcileTick, drainOutboxes } from "./reconciler.js";
import { flushOutlineQueue, OUTLINE_FLUSH_MS } from "./outline.js";
import { checkUpdate, upgradeCommand } from "./update.js";
import { kvGet, kvPut } from "./store.js";
import { updateNotice, UPGRADE_COMMAND } from "../core/version.js";

export const NUDGE_EVERY_MS = 600_000, DAY_MS = 24 * 3600 * 1000;
const WIN = process.platform === "win32";
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "shell"]);
export const nudgeText = (thread, age) => `<loomr> IDLE: ${thread} (${age}) has no live worker: re-dispatch, raise blocked, or withdraw`;

export function idleThreads(snapshots, { now = Date.now(), minIdleMs = DAY_MS } = {}) {
  const byId = new Map(snapshots.map((t) => [t.thread, t])), out = [];
  for (const t of snapshots) {
    if (t.parent_thread || t.retired || !/^(OPEN|STALE)$/.test(t.status)) continue;
    let last = t.updated ?? "", busy = false;
    const seen = new Set([t.thread]), stack = [...t.children];
    while (stack.length && !busy) {
      const c = byId.get(stack.pop());
      if (!c || c.retired || seen.has(c.thread)) continue;
      seen.add(c.thread);
      busy = /^(LIVE|BLOCKED)/.test(c.status);
      if ((c.updated ?? "") > last) last = c.updated;
      stack.push(...c.children);
    }
    if (!busy && now - Date.parse(last) > minIdleMs) out.push({ thread: t.thread, repo: t.repo, last });
  }
  return out;
}

export async function nudgeIdle({ file, env = process.env, exec = spawnExec, chat = null, now = Date.now(), minIdleMs = DAY_MS, nudgedMap = new Map() } = {}) {
  try {
    const snaps = readThreads(file);
    withStatus(snaps, await liveTerminals(snaps, env, exec));
    const due = idleThreads(snaps, { now, minIdleMs }).filter((t) => !(now - (nudgedMap.get(t.thread) ?? -Infinity) < DAY_MS));
    if (!due.length) return 0;
    let agents = null;
    const hcAgents = async () => {
      if (agents) return agents;
      const guarded = new Set([...guardedTerminals(file)].map(bare));
      const list = await hcTerminals(exec);
      agents = mapTerminals(list, terminalRepos({ file, threads: snaps, terminals: list }))
        .filter((t) => !t.parent && !t.thread && t.agent && !SHELLS.has(String(t.agent).toLowerCase()))
        .sort((a, b) => Number(guarded.has(bare(b.address))) - Number(guarded.has(bare(a.address))));
      return agents;
    };
    const hc = makeRuntime("hc", { env, exec });
    const deliver = async (repo, text) => {
      try { if (chat?.running?.(repo)) { await chat.ipc(repo, text); return true; } } catch {}
      for (const t of (await hcAgents()).filter((a) => a.repo === repo)) if ((await hc.send(t.address, text)).ok) return true;
      return false;
    };
    let sent = 0;
    for (const t of due) if (await deliver(t.repo, nudgeText(t.thread, relTime(t.last, now)))) { nudgedMap.set(t.thread, now); sent++; }
    return sent;
  } catch { return 0; }
}

export const NOTIFY_FLUSH_MS = 2000, AUTO_TICK_MS = 10_000, UPDATE_REFRESH_MS = 3600_000;
export async function postOutboxes({ file, env, exec, state }) {
  state.seen ??= (WIN ? kvGet(file, "deliver", "seen") : null) ?? feedSeq(file);
  await drainOutboxes(file);
  const { seq, fresh } = look(file, (feed) => ({ seq: feed.seq(), fresh: feed.since(state.seen) }));
  const from = state.seen, said = async () => noticeOutboxPosts({ file, env, exec, posted: fresh.filter((e) => e.role === "worker" && String(e.idempotency_key ?? "").startsWith("outbox:")) });
  state.seen = seq;
  if (!WIN) return said();
  const out = await said();
  if (seq !== from || kvGet(file, "deliver", "seen") === null) kvPut(file, "deliver", "seen", seq);
  return out;
}

export function startLoops({ file, env = process.env, exec, chat, nudgeEveryMs = NUDGE_EVERY_MS, nudge = nudgeIdle, notifyFlushMs = NOTIFY_FLUSH_MS, flush = flushNotifyQueue, watchdog = tickWorkerWatchdog, outbox = postOutboxes, outlineFlushMs = OUTLINE_FLUSH_MS, outlineFlush = flushOutlineQueue, autoTickMs = AUTO_TICK_MS, autoTick = runReconcileTick, observeMs = AUTO_TICK_MS, observeTick = tickObserveTimeouts, observeLaunch = tickObserveLaunch, liveHead = null, webhookMs = WEBHOOK_TICK_MS, webhook = webhookTick, updateMs = UPDATE_REFRESH_MS, updateCheck = checkUpdate }) {
  const watch = () => { let events; try { events = readEvents(file); } catch { return; } chat.watch(events); }, nudgedMap = new Map();
  watch();
  const timers = [setInterval(watch, 3000)];
  if (nudgeEveryMs > 0) timers.push(setInterval(() => Promise.resolve().then(() => nudge({ file, env, exec, chat, now: Date.now(), nudgedMap })).catch(() => {}), nudgeEveryMs));
  const every = (ms, job) => {
    let busy = false;
    timers.push(setInterval(() => {
      if (busy) return;
      busy = true;
      Promise.resolve().then(job).catch(() => {}).finally(() => { busy = false; });
    }, ms));
  };
  const outboxState = {};
  if (notifyFlushMs > 0) every(notifyFlushMs, async () => {
    if (WIN && flush === flushNotifyQueue) return (await import("./deliver.js")).deliverOnce({ file, env, exec, state: outboxState });
    try { await watchdog({ file, env, exec, now: Date.now() }); } catch {}
    try { await outbox({ file, env, exec, state: outboxState }); } catch {}
    await flush({ file, env, exec, now: Date.now() });
  });
  if (outlineFlushMs > 0) every(outlineFlushMs, () => outlineFlush({ file, env, exec, now: Date.now() }));
  let autoError = null;
  if (autoTickMs > 0) every(autoTickMs, async () => {
    try { await autoTick({ file, env, exec }); autoError = null; }
    catch (e) { const why = String(e?.message ?? e); if (why !== autoError) console.error("loomr auto: " + why); autoError = why; }
  });
  if (observeMs > 0) {
    every(observeMs, () => observeTick({ file, now: Date.now() }));
    every(observeMs, () => observeLaunch({ file, repos: (repo) => checkoutOf({ file, repo, env, exec }), env, exec, liveHead, now: Date.now() }));
  }
  const webhookMemo = {}, webhookErrors = new Map();
  if (webhookMs > 0) every(webhookMs, async () => {
    const r = await webhook({ file, bots: () => readBots(env), env, now: Date.now(), memo: webhookMemo });
    for (const x of r.results) {
      if (x.error && webhookErrors.get(x.id) !== x.error) console.error("loomr webhook " + x.id + ": " + x.error);
      if (x.error) webhookErrors.set(x.id, x.error); else if (x.status) webhookErrors.delete(x.id);
    }
  });
  let update = null;
  const refreshUpdate = async () => { const r = await updateCheck({ file, env, now: Date.now() }); const n = r && updateNotice(r);
    update = n ? { ...n, ...(upgradeCommand === UPGRADE_COMMAND ? {} : { run: upgradeCommand }) } : null; };
  if (updateMs > 0) { every(updateMs, refreshUpdate); refreshUpdate().catch(() => {}); }
  for (const t of timers) t.unref?.();
  return { update: () => update, stop: () => { for (const t of timers) clearInterval(t); } };
}
