import { basename, dirname } from "node:path";
import { statSync } from "node:fs";
import { readEvents, feedStamp, foldThreads, withStatus, sortThreads, okrView, liveCandidates, liveTerminals, fullBody, relTime, run, DEFAULT_FILE } from "./feed.js";
import { makeRuntime, spawnExec } from "./runtime.js";
import { flushNotifyQueue, writeServePid, clearServePid } from "./notify-queue.js";
import { chatHub, REPO_RE } from "./chat.js";
import { guardedTerminals } from "./guard.js";
import { listLiveOrchestrators, readOrchFeed, sendToOrch, renameOrch, modfeedBin, ORCH_TERMINAL_RE, FEED_LIMIT, PicRegistry, attachPics, helperCommands, readPicture, saveUpload, pasteFile, typeOfPath, IMAGE_TYPES, UPLOAD_MAX } from "./orch-bridge.js";
import { firstLine } from "../mods/spec01-panel/panel.js";
import PAGE from "../web/dist/index.html" with { type: "text" };

const HC_TTL_MS = 1500;
export const ORCH_FEED_TTL_MS = 1500;
const json = (v, status = 200, headers = {}) => Response.json(v, { status, headers });
const bad = (status, error) => json({ ok: false, error }, status);
const str = (o, k, trim = false) => (typeof o?.[k] === "string" ? (trim ? o[k].trim() : o[k]) : "");

async function queryHc(exec = spawnExec) {
  const r = await exec(["hc", "ls", "--json"]).catch(() => null), raw = r?.code === 0 ? r.stdout : "";
  try { const list = JSON.parse(raw).terminals; return Array.isArray(list) ? { list, sig: String(Bun.hash(raw)) } : { list: [], sig: "0" }; }
  catch { return { list: [], sig: "0" }; }
}

function mapTerminals(list, current) {
  const owner = new Map();
  for (const t of current) if (t.terminal && (!owner.has(t.terminal) || String(t.updated) >= String(owner.get(t.terminal).updated))) owner.set(t.terminal, t);
  const out = [];
  for (const t of list) {
    if (t?.state !== "live" || !t.address) continue;
    const th = owner.get(t.address);
    const repo = th?.repo || String(t.where ?? "").split(" / ")[0].trim() || (t.cwd ? basename(t.cwd) : null) || null;
    out.push({ address: t.address, name: t.name ?? null, agent: t.agent ?? null, state: t.state, status: t.status ?? null, parent: t.parent ?? null, cwd: t.cwd ?? null, where: t.where ?? null, turn: t.turn ?? null, repo, thread: th?.thread ?? null });
  }
  return out;
}
export const terminalsOf = async (current, exec = spawnExec) => mapTerminals((await queryHc(exec)).list, current);

export async function state(file, { repo = null, env = process.env, exec = spawnExec, now = Date.now(), hcData = null } = {}) {
  const [events, hc] = await Promise.all([readEvents(file), hcData ? Promise.resolve(hcData) : queryHc(exec)]);
  const snapshots = foldThreads(events);
  const live = env.FEED_LIVE !== undefined
    ? env.FEED_LIVE.split(",").map((t) => t.trim()).filter(Boolean)
    : new Map([...hc.list.filter((t) => t?.state === "live").flatMap((t) => [t.address, t.name].filter(Boolean).map((id) => [id, t.status ?? null])),
      ...(liveCandidates(snapshots).some((t) => t.runtime === "rex") ? await makeRuntime("rex", { env, exec }).liveStatus() : [])]);
  withStatus(snapshots, live);
  const current = [], inRepo = [], known = new Set(), stats = new Map();
  for (const t of snapshots) {
    known.add(t.repo);
    if (t.retired) continue;
    current.push(t); if (!repo || t.repo === repo) inRepo.push(t);
    const s = stats.get(t.repo) ?? stats.set(t.repo, { blocked: 0, goal: false, latest: "" }).get(t.repo);
    if (t.status.startsWith("BLOCKED")) s.blocked++;
    if (t.goal) s.goal = true;
    if ((t.updated ?? "") > s.latest) s.latest = t.updated ?? "";
  }
  const threads = sortThreads(inRepo), ids = new Set(threads.map((t) => t.thread)), byThread = {};
  for (const e of events) if (ids.has(e.thread)) (byThread[e.thread] ??= []).push(e);
  const repos = [...stats.keys()].sort().map((r) => ({ repo: r, blocked: stats.get(r).blocked }));
  let chat_repo = null, best = "";
  for (const { repo: r } of repos) { const s = stats.get(r), h = (s.goal ? "1" : "0") + s.latest; if (h > best) { best = h; chat_repo = r; } }
  const terminals = mapTerminals(hc.list, current);
  for (const t of terminals) known.add(t.repo);
  return { repo, threads, events: byThread, okr: okrView(snapshots, { repo, now }), repos, chat_repo, terminals, known };
}

// Idle nudge: a top-level unfinished thread whose whole subtree has nothing LIVE or BLOCKED and no event for minIdleMs
// gets one silent line to its repo's orchestrator (the chat session, else a top-level non-shell hc agent, guarded first),
// at most once per DAY_MS per thread. No orchestrator, no nudge; it never throws.
export const NUDGE_EVERY_MS = 600_000, DAY_MS = 24 * 3600 * 1000;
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
    const events = await readEvents(file), snaps = foldThreads(events);
    withStatus(snaps, await liveTerminals(snaps, env, exec));
    const due = idleThreads(snaps, { now, minIdleMs }).filter((t) => !(now - (nudgedMap.get(t.thread) ?? -Infinity) < DAY_MS));
    if (!due.length) return 0;
    let agents = null;
    const hcAgents = async () => {
      if (agents) return agents;
      const bare = (a) => String(a ?? "").replace(/^hc:/, ""), guarded = new Set([...guardedTerminals(file)].map(bare)), current = snaps.filter((t) => !t.retired);
      agents = mapTerminals((await queryHc(exec)).list, current)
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

export const hostOk = (host) => {
  const n = String(host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return Boolean(n) && (n === "localhost" || /^[\d.]+$/.test(n) || n.includes(":") || !n.includes(".") || n.endsWith(".ts.net"));
};
export const TERMINAL_RE = /^[a-zA-Z0-9_-]{1,32}$/;
export const defaultChat = (file, env, exec) => chatHub({ dir: dirname(file) + "/chat", env, brief: async (repo) => (await run(["brief", "--repo", repo], { env, exec })).out });

const crossOrigin = (req) => { const origin = req.headers.get("origin"); return Boolean(origin && origin !== "null" && new URL(origin).host !== req.headers.get("host")); };
async function jsonPost(req) {
  if (req.method !== "POST") return { error: bad(405, "POST only") };
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return { error: bad(415, "content-type must be application/json") };
  if (crossOrigin(req)) return { error: bad(403, "cross-origin request refused") };
  return { input: await req.json().catch(() => null) };
}
// The request body, or null once it passes `max` bytes (read no further).
async function readCapped(req, max) {
  if (!req.body) return new Uint8Array(0);
  const parts = [], reader = req.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
const PIC_HEADERS = { "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" };
const sse = (chat, repo) => {
  const enc = new TextEncoder(); let off = () => {};
  return new Response(new ReadableStream({
    start(c) { c.enqueue(enc.encode(": ok\n\n")); off = chat.subscribe(repo, (m) => { try { c.enqueue(enc.encode("data: " + JSON.stringify(m) + "\n\n")); } catch { off(); } }); },
    cancel() { off(); },
  }), { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
};

export function handler({ env = process.env, exec, chat, modfeedTimeoutMs } = {}) {
  const file = env.FEED_FILE || DEFAULT_FILE, runExec = exec ?? spawnExec, respCache = new Map();
  chat ??= defaultChat(file, env, exec);
  let hcBox = null, hcFlight = null;
  const getHc = () => (hcBox && Date.now() - hcBox.at < HC_TTL_MS ? Promise.resolve(hcBox.data) : (hcFlight ??= queryHc(runExec).then((data) => { hcBox = { at: Date.now(), data }; hcFlight = null; return data; })));
  // /api/orch/feed: one modfeed run per terminal+limit per ORCH_FEED_TTL_MS, concurrent polls share it; ETag over the body.
  // Single-flight goes down to the process too: a modfeed that outlived readOrchFeed's timeout keeps running, so the next
  // 2s poll joins that same process (any limit) instead of stacking another flockbook-modfeed beside it.
  const orchFeeds = new Map(), modfeedRuns = new Map();
  const feedExec = (cmd) => {
    if (cmd[0] !== modfeedBin(env)) return runExec(cmd);
    const key = cmd.join("\0");
    let run = modfeedRuns.get(key);
    if (!run) {
      run = Promise.resolve().then(() => runExec(cmd));
      run.finally(() => modfeedRuns.delete(key)).catch(() => {});
      modfeedRuns.set(key, run);
    }
    return run;
  };
  // Row pictures: the feed asks modfeed for `pics` once the helper says it has `picture` (asked once; a helper that did not
  // answer is asked again after a minute), and every picture a feed named goes on the allowlist /api/orch/pic serves.
  const pics = new PicRegistry(), picFiles = new Map();
  let caps = null;
  const helperHas = async (name) => {
    if (!caps || (!caps.ok && Date.now() - caps.at > 60_000)) {
      const box = { at: Date.now(), ok: false };
      box.p = helperCommands({ env, exec: runExec }).then((l) => { box.ok = l.length > 0; return new Set(l); });
      caps = box;
    }
    return (await caps.p).has(name);
  };
  const picture = (t, size, entry) => {
    const key = t + "|" + size, hit = picFiles.get(key);
    if (hit?.flight) return hit.flight;
    if (hit?.path && (() => { try { return statSync(hit.path).isFile(); } catch { return false; } })()) return Promise.resolve({ ok: true, path: hit.path });
    const flight = readPicture({ ...entry, size, env, exec: runExec }).then((r) => {
      if (r.ok) { if (picFiles.size >= 2000) picFiles.clear(); picFiles.set(key, { path: r.path }); } else picFiles.delete(key);
      return r;
    });
    picFiles.set(key, { flight });
    return flight;
  };
  const orchFeed = (terminal, limit) => {
    const key = terminal + "|" + limit, hit = orchFeeds.get(key);
    if (hit && (hit.flight || Date.now() - hit.at < ORCH_FEED_TTL_MS)) return hit.flight ?? Promise.resolve(hit);
    const flight = Promise.all([getHc(), helperHas("picture")]).then(([hc, pictures]) => readOrchFeed({ terminal, limit, env, exec: feedExec, terminals: hc.list, timeoutMs: modfeedTimeoutMs, pictures })).then(({ log, ...view }) => {
      if (view.ok) view.rows = attachPics(view.rows, { log, registry: pics, env });
      const text = JSON.stringify(view), box = { at: Date.now(), text, ok: view.ok, etag: '"' + Bun.hash(text).toString(36) + '"' };
      if (orchFeeds.size >= 64) orchFeeds.clear();
      orchFeeds.set(key, box);
      return box;
    }, (e) => { orchFeeds.delete(key); throw e; });
    orchFeeds.set(key, { flight });
    return flight;
  };

  return async (req) => {
    const url = new URL(req.url), path = url.pathname;
    if (!hostOk(req.headers.get("host"))) return bad(403, "host not allowed");
    try {
      if (req.method === "GET" && path === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (req.method === "GET" && path === "/api/state") {
        const repo = url.searchParams.get("repo") || null, hcData = await getHc(), nowMs = Date.now();
        const sig = `${feedStamp(file)}|${hcData.sig}|${env.FEED_LIVE ?? ""}|${Math.floor(nowMs / 60000)}`;
        let hit = respCache.get(repo ?? "");
        if (!hit || hit.sig !== sig || (hit.hasRex && nowMs - hit.at >= HC_TTL_MS)) {
          const { known, ...view } = await state(file, { repo, env, exec: runExec, now: nowMs, hcData });
          if (repo && !known.has(repo)) return bad(404, "unknown repo: " + repo);
          const text = JSON.stringify(view);
          hit = { sig, at: nowMs, hasRex: view.threads.some((t) => t.runtime === "rex"), etag: '"' + Bun.hash(text).toString(36) + '"', prefix: text.slice(0, -1) };
          if (respCache.size >= 32) respCache.clear();
          respCache.set(repo ?? "", hit);
        }
        if (req.headers.get("if-none-match") === hit.etag) return new Response(null, { status: 304, headers: { etag: hit.etag } });
        return new Response(`${hit.prefix},"now":${JSON.stringify(new Date().toISOString())}}`, { headers: { "content-type": "application/json", "cache-control": "no-store", etag: hit.etag } });
      }
      if (req.method === "GET" && path === "/api/body") {
        const id = url.searchParams.get("id");
        if (!id) return bad(400, "body needs ?id=<event_id>");
        const e = (await readEvents(file)).find((x) => x.id === id);
        return e ? json({ ok: true, id, body: (await fullBody(file, e)) ?? "" }) : bad(404, "unknown event: " + id);
      }
      if (req.method === "GET" && path === "/api/terminal") {
        const id = url.searchParams.get("id") ?? "";
        if (!TERMINAL_RE.test(id)) return bad(400, "terminal id must match " + TERMINAL_RE.source);
        const r = await runExec(["hc", "read", id]).catch((e) => ({ code: 127, stdout: "", stderr: String(e?.message ?? e) }));
        return r.code !== 0 ? bad(502, firstLine(r.stderr || r.stdout) || "hc read exited " + r.code) : json({ ok: true, id, text: r.stdout });
      }
      if (path === "/api/terminal/send") {
        const { input, error } = await jsonPost(req); if (error) return error;
        const id = str(input, "id"), text = str(input, "text", true);
        if (!TERMINAL_RE.test(id)) return bad(400, "terminal id must match " + TERMINAL_RE.source);
        if (!text) return bad(400, "send needs JSON {id, text} with a non-empty text");
        try { await run(["send", "--raw", id, "-"], { env, exec, stdin: () => text }); } catch (e) { return bad(502, String(e?.message ?? e)); }
        return json({ ok: true, id });
      }
      if (req.method === "GET" && path === "/api/orch/list") {
        const repo = url.searchParams.get("repo") || null, hc = await getHc();
        return json({ ok: true, repo, orchestrators: await listLiveOrchestrators({ file, env, exec: runExec, repo, terminals: hc.list }) }, 200, { "cache-control": "no-store" });
      }
      if (req.method === "GET" && path === "/api/orch/feed") {
        const terminal = url.searchParams.get("terminal") ?? "", limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10) || FEED_LIMIT;
        if (!ORCH_TERMINAL_RE.test(terminal)) return bad(400, "terminal must match " + ORCH_TERMINAL_RE.source);
        const box = await orchFeed(terminal, limit), headers = { "cache-control": "no-store", etag: box.etag };
        if (req.headers.get("if-none-match") === box.etag) return new Response(null, { status: 304, headers });
        return new Response(box.text, { status: 200, headers: { "content-type": "application/json", ...headers } });
      }
      if (path === "/api/orch/send") {
        const { input, error } = await jsonPost(req); if (error) return error;
        const r = await sendToOrch({ terminal: input?.terminal, text: input?.text, files: input?.files, env, exec: runExec, terminals: (await getHc()).list });
        if (!r.ok) return json({ ok: false, terminal: r.terminal, error: r.error }, r.code ?? 502);
        for (const k of orchFeeds.keys()) if (k.startsWith(r.terminal + "|")) orchFeeds.delete(k);
        return json({ ok: true, terminal: r.terminal });
      }
      if (path === "/api/orch/rename") {
        const { input, error } = await jsonPost(req); if (error) return error;
        const r = await renameOrch({ terminal: input?.terminal, name: input?.name, file, env, exec: runExec, terminals: (await getHc()).list });
        return r.ok ? json({ ok: true, terminal: r.terminal, name: r.name }) : json({ ok: false, terminal: r.terminal, error: r.error }, r.code);
      }
      // A picture for the Chat tab, raw body (content-type image/png|jpeg|webp|gif), at most UPLOAD_MAX: saved into the paste folder.
      if (path === "/api/orch/upload") {
        if (req.method !== "POST") return bad(405, "POST only");
        if (crossOrigin(req)) return bad(403, "cross-origin request refused");
        const type = req.headers.get("content-type") ?? "";
        if (!IMAGE_TYPES[type.split(";")[0].trim().toLowerCase()]) return bad(415, "content-type must be image/png, image/jpeg, image/webp or image/gif");
        if (Number(req.headers.get("content-length")) > UPLOAD_MAX) return bad(413, "picture over " + UPLOAD_MAX / 1048576 + " MB");
        const bytes = await readCapped(req, UPLOAD_MAX);
        if (!bytes) return bad(413, "picture over " + UPLOAD_MAX / 1048576 + " MB");
        const r = saveUpload({ bytes, type, env });
        return r.ok ? json(r) : bad(r.code, r.error);
      }
      // Picture bytes, never an arbitrary file: ?path= an uploaded picture in the paste folder, or ?t= a picture a feed named.
      if (req.method === "GET" && path === "/api/orch/pic") {
        const p = url.searchParams.get("path"), t = url.searchParams.get("t");
        let found = null;
        if (p !== null) {
          found = pasteFile(p, env);
          if (!found) return bad(403, "not an uploaded picture");
        } else if (t !== null) {
          const entry = pics.get(t);
          if (!entry) return bad(403, "unknown picture");
          const r = await picture(t, url.searchParams.get("size") === "view" ? "view" : "thumb", entry);
          if (!r.ok) return bad(r.code ?? 502, r.error);
          found = r.path;
        } else return bad(400, "pic needs ?path= or ?t=");
        return new Response(Bun.file(found), { headers: { "content-type": typeOfPath(found), ...PIC_HEADERS } });
      }
      if (path.startsWith("/api/chat/")) {
        const action = path.slice(10);
        if (req.method === "GET" && (action === "history" || action === "stream")) {
          const repo = url.searchParams.get("repo") ?? "";
          if (!REPO_RE.test(repo)) return bad(400, "repo must match " + REPO_RE.source);
          return action === "history" ? json({ ok: true, ...chat.history(repo) }) : sse(chat, repo);
        }
        if (!["send", "ipc", "reset"].includes(action)) return bad(404, "not found");
        const { input, error } = await jsonPost(req); if (error) return error;
        const repo = str(input, "repo"), text = str(input, "text", true);
        if (!REPO_RE.test(repo)) return bad(400, "chat needs JSON {repo} matching " + REPO_RE.source);
        if (action === "reset") {
          if (input.agent !== undefined && typeof input.agent !== "string") return bad(400, "agent must be a string");
          try { await chat.reset(repo, input.agent); } catch (e) { return bad(400, String(e?.message ?? e)); }
          return json({ ok: true, ...chat.history(repo) });
        }
        if (!text) return bad(400, action + " needs JSON {repo, text} with non-empty strings");
        try { await chat[action](repo, text); } catch (e) { return bad(502, String(e?.message ?? e)); }
        return json({ ok: true, repo });
      }
      if (path === "/api/reply") {
        const { input, error } = await jsonPost(req); if (error) return error;
        const thread = str(input, "thread"), text = str(input, "text", true);
        if (!thread || !text) return bad(400, "reply needs JSON {thread, text} with non-empty strings");
        const snapshots = foldThreads(await readEvents(file)), t = snapshots.find((x) => x.thread === thread && !x.retired);
        if (!t) return bad(404, "unknown or retired thread: " + thread);
        if (t.terminal && !t.blocked_kind) withStatus([t], await liveTerminals([t], env, runExec));
        const steps = [...(t.terminal && /^(LIVE|BLOCKED)/.test(t.status) ? [["send", "--raw", t.terminal, "-"]] : []), ["reply", t.thread, "--kind", "reply", "--role", "human", "-"]];
        // The writer is the human in the browser, not the terminal serve was started from: an orchestrator that runs serve still gets its copy.
        const human = { ...env, FEED_TERMINAL: "", HC_TERMINAL_ID: "", REX_BLOCK: "" };
        for (const args of steps) {
          try { await run(args, { env: human, exec, stdin: () => text }); }
          catch (e) { return json({ ok: false, step: args[0], error: String(e?.message ?? e) }, args[0] === "send" ? 502 : 500); }
        }
        return json({ ok: true, thread, sent: steps[0][0] === "send" ? t.terminal : null });
      }
      return bad(404, "not found");
    } catch (e) { return bad(500, String(e?.message ?? e)); }
  };
}

export const NOTIFY_FLUSH_MS = 2000;
export const serve = ({ host = "127.0.0.1", port = 4200, env = process.env, exec, chat, nudgeEveryMs = NUDGE_EVERY_MS, nudge = nudgeIdle, notifyFlushMs = NOTIFY_FLUSH_MS, flush = flushNotifyQueue } = {}) => {
  const file = env.FEED_FILE || DEFAULT_FILE;
  chat ??= defaultChat(file, env, exec);
  const watch = () => readEvents(file).then(chat.watch, () => {}), nudgedMap = new Map();
  watch();
  const timers = [setInterval(watch, 3000)];
  if (nudgeEveryMs > 0) timers.push(setInterval(() => Promise.resolve().then(() => nudge({ file, env, exec, chat, now: Date.now(), nudgedMap })).catch(() => {}), nudgeEveryMs));
  if (notifyFlushMs > 0) {
    let flushing = false;
    timers.push(setInterval(() => {
      if (flushing) return;
      flushing = true;
      Promise.resolve().then(() => flush({ file, env, exec, now: Date.now() })).catch(() => {}).finally(() => { flushing = false; });
    }, notifyFlushMs));
  }
  for (const t of timers) t.unref?.();
  const server = Bun.serve({ hostname: host, port, idleTimeout: 0, fetch: handler({ env, exec, chat }) }), stop = server.stop.bind(server);
  try { writeServePid(file); } catch {}
  server.stop = (...a) => { for (const t of timers) clearInterval(t); clearServePid(file); return stop(...a); };
  return server;
};
