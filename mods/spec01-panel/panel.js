export const STREAM_LIMIT = 40, POST_LIMIT = 120, POST_CHARS = 240, SUMMARY_CHARS = 130, RECEIPT_MS = 3000, HISTORY_PAGE = 10, HISTORY_STEP = 20;
export const ACTOR = { orchestrator: "O", worker: "W", human: "Y", system: "S" };
export const ROLE_NAME = { orchestrator: "Lead", worker: "worker", human: "你", system: "系统" };
export const ROLE_TAG = { orchestrator: "LEAD", worker: "WORKER", human: "YOU", system: "SYS" };
export const ACTION = { intent: "意图", dispatch: "已派发", progress: "进展", evidence: "证据", decision: "已决定", blocked: "已阻塞", reply: "已回复", verify: "已验证", reparent: "已移动" };

export const isWinPath = (h) => /^[A-Za-z]:/.test(String(h ?? "")) || String(h ?? "").includes("\\");
export const feedBin = (h) => (isWinPath(h) ? "loomr" : `${h}/loomr/bin/loomr`);
export const stateDir = (h) => {
  const s = String(h ?? "").replace(/[\\/]+$/, "");
  return isWinPath(h) ? `${s}\\loomr\\.state` : `${s}/loomr/.state`;
};
export const firstLine = (s) => String(s ?? "").trim().split("\n")[0];
export const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Code-point-safe cut: returns { done, cut } where done=true means s fits in max code points, else cut is byte index of max-1 code points.
function cpCut(s, max) {
  if (s.length <= max) return { done: true, cut: s.length };
  let i = 0, n = 0, cut = 0;
  while (i < s.length && n < max) {
    const step = s.codePointAt(i) > 0xffff ? 2 : 1;
    if (n < max - 1) cut = i + step;
    i += step; n++;
  }
  return { done: i >= s.length, cut: cut || i };
}

export function clip(text, max) {
  const s = oneLine(text), { done, cut } = cpCut(s, max);
  return done ? s : s.slice(0, cut) + "…";
}

export const isPending = (t) => t.status.startsWith("BLOCKED");
export const isLive = (t) => t.status.startsWith("LIVE");
// A LIVE terminal that already handed in evidence and sits idle/done is not working: only with real runtime status
// (terminal_status from hc); a bare id set leaves terminal_status null and the thread stays live.
export const isIdleDelivered = (t) => isLive(t) && Boolean(t.delivered_at) && /^(idle|done)$/.test(String(t.terminal_status ?? ""));
export const isReady = (t) => !t.retired && !t.goal && !t.shell && t.status === "OPEN" && t.needs_open.length === 0;
export const isStale = (t) => !t.retired && t.status === "STALE";
export const pendingOf = (threads) => threads.filter(isPending);
export const choicesOf = (t) => (t.blocked_options ?? []).map((o) => ({ label: String(o.label), recommended: o.recommended === true }));

const lowKey = (s) => String(s ?? "").trim().toLowerCase();
export function scopeRepo(space, repos = []) {
  const known = [...new Set(repos)];
  const folder = String(space?.folder ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const names = [space?.name, folder].map(lowKey).filter((n) => n && n !== "~");
  for (const n of names) { const hit = known.find((r) => lowKey(r) === n); if (hit) return hit; }
  for (const n of names) { const hits = known.filter((r) => lowKey(r).startsWith(n + "-")); if (hits.length === 1) return hits[0]; }
  return null;
}
export const shownRepo = (mode, space, repos) => (mode === "project" ? scopeRepo(space, repos) : null);
export const inScope = (threads, repo) => (repo ? threads.filter((t) => t.repo === repo) : threads);
export const offScopeBlocked = (threads, repo) => (repo ? threads.reduce((n, t) => n + (t.repo !== repo && isPending(t) ? 1 : 0), 0) : 0);
// Every project the feed holds, finished ones too: a workspace whose threads are all verified still has its own scope.
export const threadRepos = (threads) => [...new Set(threads.map((t) => t.repo).filter(Boolean))].sort();
export const defaultScope = (space, threads) => scopeRepo(space, threadRepos(threads));
export function scopeChips(threads, picked = null) {
  const blocked = new Map();
  let allBlocked = 0;
  for (const t of threads) if (isPending(t)) { allBlocked++; blocked.set(t.repo, (blocked.get(t.repo) ?? 0) + 1); }
  const repos = [...new Set([...threadRepos(threads), ...(picked ? [picked] : [])])].sort();
  return [{ repo: null, label: "全部", blocked: allBlocked }, ...repos.map((r) => ({ repo: r, label: r, blocked: blocked.get(r) ?? 0 }))];
}

export const receiptOf = (ok, text, now = Date.now()) => ({ ok, text, until: now + RECEIPT_MS });
export const liveReceipt = (r, now = Date.now()) => (r && now < r.until ? r : null);
export const markOf = (s) => (/^(WITHDRAWN|SUPERSEDED)/.test(s) ? "⊘" : s.startsWith("VERIFIED") ? "✓" : s.startsWith("LIVE") ? "●" : s.startsWith("BLOCKED") ? "⟂" : "○");
export const statusLed = (s) => (s.startsWith("BLOCKED") ? "blocked" : s.startsWith("LIVE") ? "working" : s.startsWith("VERIFIED") ? "done" : "idle");
// terminalStatus: hc's runtime status of the bound terminal. A live worker stuck on a terminal prompt (permission, trust)
// reads as a loud Blocked, never a calm Live: terminal marks it so the badge can say where to look.
export function taskStatus(s, terminalStatus = null) {
  const v = String(s ?? "");
  if (v.startsWith("BLOCKED")) return { label: "已阻塞", tone: "blocked" };
  if (v.startsWith("LIVE")) return terminalStatus === "blocked" ? { label: "已阻塞", tone: "blocked", terminal: true } : { label: "进行中", tone: "working" };
  if (v.startsWith("VERIFIED")) return { label: "已验证", tone: "done" };
  if (v === "STALE") return { label: "已停滞", tone: "idle" };
  if (/^(WITHDRAWN|SUPERSEDED)/.test(v)) return { label: "已退役", tone: "idle" };
  return { label: "排队中", tone: "idle" };
}
export const terminalBlocked = (t) => isLive(t) && t.terminal_status === "blocked";
// The badge a Threads card shows: snooze countdown while snoozed, Done for a delivered Recent, else the thread's own status.
export function cardStatus(c, group = null, now = Date.now()) {
  const t = c.thread, grp = group ?? c.group ?? null;
  if (grp === "snoozed" && c.snoozedUntil) return { label: snoozeLeft(c.snoozedUntil, now), tone: "idle" };
  if (grp === "recent" && !String(t.status).startsWith("VERIFIED")) return { label: "已完成", tone: "done" };
  return taskStatus(t.status, t.terminal_status);
}
// A verified or retired thread's terminal is spent: show @terminal only while it may still be live (a runtime status says so).
const SETTLED_RE = /^(VERIFIED|WITHDRAWN|SUPERSEDED)/;
export function rowTerminal(t, e = null) {
  const term = t?.terminal || (e?.role === "worker" ? e.terminal : null);
  return term && !(SETTLED_RE.test(String(t?.status ?? "")) && !t?.terminal_status) ? term : null;
}
// Who ran a thread whose terminal is gone, for a quiet label: "@terminal", else the worker's name, else null. Only a worker's own
// events count: any other event carries the Lead's or the human's terminal.
export function pastWorker(t, e = null, events = []) {
  const by = events.findLast((x) => x.role === "worker") ?? (e?.role === "worker" ? e : null), term = t?.terminal || by?.terminal;
  if (term) return "@" + term;
  const name = t?.worker || (by ? handleOf(by) : null);
  return name && name !== "?" ? name : null;
}
export const verifiedMark = (t) => (String(t?.status ?? "").startsWith("VERIFIED") ? "✓" : null);
// Only Active (and Inbox hits in search) show full cards; every other Threads group is one title row until clicked.
export const COMPACT_GROUPS = new Set(["recent", "stalled", "snoozed", "archived", "queued"]);
export const isCompactGroup = (g) => COMPACT_GROUPS.has(g);
// One collapsed row: the title, a status dot (label as its tooltip) and a time: the snooze countdown while snoozed, else age.
export function compactRow(c, group = null, now = Date.now()) {
  const t = c.thread, grp = group ?? c.group ?? null, st = cardStatus(c, grp, now);
  return { title: t.title ?? t.thread, label: st.label, tone: st.tone, time: grp === "snoozed" && c.snoozedUntil ? st.label : age(t.updated, now), mark: verifiedMark(t) };
}
export const blockedTag = (k) => (k === "awaiting_approval" ? "待审批" : "需要输入");

export function pinArtifacts(list, max = 2) {
  if (!list.length || max <= 0) return [];
  const seen = new Set(), out = [];
  for (const a of [...list].sort((a, b) => (b.explicit - a.explicit) || (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))) {
    if (seen.has(a.url)) continue;
    seen.add(a.url); out.push(a);
    if (out.length === max) break;
  }
  return out;
}
export function pinsOf(tree) {
  const all = [];
  for (const t of tree) if (!t.retired && t.artifacts?.length) all.push(...t.artifacts);
  return all.length ? pinArtifacts(all) : [];
}
export const hrefOf = (url) => (/^https?:\/\/[^\s]+$/i.test(String(url ?? "")) ? url : null);
export const openTarget = (url, home) => {
  const u = String(url ?? "");
  if (hrefOf(u)) return u;
  if (u.startsWith("/") || /^[A-Za-z]:[\\/]/.test(u)) return u;
  if (u.startsWith("~/") || u.startsWith("~\\")) {
    const win = isWinPath(home), base = String(home ?? "").replace(/[\\/]+$/, "");
    const rest = u.slice(2).replace(/^[\\/]+/, "").replace(/[\\/]/g, win ? "\\" : "/");
    return base + (win ? "\\" : "/") + rest;
  }
  return null;
};
export const pinText = (a) => (a.label ? clip(a.label, 40) + " · " : "") + a.url;

const walkSub = (byId, id) => {
  const seen = new Set([id]), out = [];
  const walk = (tid, depth) => {
    for (const c of byId.get(tid)?.children ?? []) {
      const node = !seen.has(c) && byId.get(c);
      if (!node) continue;
      seen.add(c); out.push({ t: node, depth }); walk(c, depth + 1);
    }
  };
  walk(id, 1);
  return out;
};
export const descendantsOf = (threads, id) => walkSub(new Map(threads.map((t) => [t.thread, t])), id);

export function buildOkr(snapshots, { repo = null, all = false } = {}) {
  const scope = repo ? snapshots.filter((t) => t.repo === repo) : snapshots;
  const goals = [];
  for (const t of scope) if (t.goal && !t.parent_thread) goals.push(t);
  let byId = null;
  if (goals.length) { byId = new Map(); for (const t of scope) byId.set(t.thread, t); }
  const onO = new Set(), okrs = [];
  let hidden = 0, activeO = 0;
  for (const o of goals) {
    if (o.retired && !all) { hidden++; continue; }
    if (!o.retired) activeO++;
    const sub = walkSub(byId, o.thread);
    const tree = [o];
    let total = 0, verified = 0, live = isLive(o) ? 1 : 0, blocked = isPending(o) ? 1 : 0, last = o.updated;
    if (!o.retired) onO.add(o.thread);
    for (const s of sub) {
      const t = s.t;
      tree.push(t);
      if (!o.retired) onO.add(t.thread);
      if (s.depth === 1 && !t.retired) { total++; if (t.verified) verified++; }
      if (isLive(t)) live++;
      if (isPending(t)) blocked++;
      if (t.updated > last) last = t.updated;
    }
    okrs.push({ o, sub, verified, total, live, blocked, last, stalled: !o.retired && !live && verified < Math.max(1, total), done: !o.retired && !live && total > 0 && verified === total, artifacts: pinsOf(tree) });
  }
  const rank = (x) => (x.o.retired ? 4 : x.blocked ? 0 : x.stalled ? 1 : x.live ? 2 : 3);
  okrs.sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? (a.last < b.last ? -1 : 1) : (a.last < b.last ? 1 : -1)));
  let liveTotal = 0, liveOnO = 0, looseLive = 0, looseReady = 0, looseStale = 0;
  for (const t of scope) {
    const l = isLive(t), inO = onO.size > 0 && onO.has(t.thread);
    if (l) { liveTotal++; if (inO) liveOnO++; }
    if (!inO) { if (l) looseLive++; if (isReady(t)) looseReady++; if (isStale(t)) looseStale++; }
  }
  return { okrs, hidden, activeO, liveTotal, liveOnO, loose: { live: looseLive, ready: looseReady, stale: looseStale } };
}

export function okrTab(threads) {
  const r = buildOkr(threads);
  return {
    okrs: r.okrs.map(({ o, sub, verified, total, live, blocked, stalled, done, last, artifacts }) => ({
      thread: o.thread, title: o.title, verified, total, live, blocked, stalled, done, last, artifacts,
      children: sub.filter((s) => !s.t.retired).map(({ t, depth }) => ({ thread: t.thread, title: t.title, status: t.status, mark: markOf(t.status), terminal: t.terminal ?? null, depth })),
    })),
    liveOnO: r.liveOnO, liveTotal: r.liveTotal, loose: r.loose,
  };
}
export const okrSummary = (v) => `O 上 ${v.liveOnO}/${v.liveTotal} 活跃 · 散项 ${v.loose.live} 活跃 / ${v.loose.ready} 就绪`;
export const looseLine = (v) => `散项：${v.loose.live} 活跃 · ${v.loose.ready} 就绪 · ${v.loose.stale} 停滞`;
export const okrState = (o) => (o.stalled ? "已停滞" : o.done ? "KR 全部 ✓ · 可收尾" : "进行中");
export const okrEmpty = (s) => (s === "project" ? "此项目没有进行中的 O · 切换到“全部”，或用 loomr post --okr 新建" : "没有进行中的 O · 用 loomr post --okr 新建");
export const streamOf = (threads) => threads.filter((t) => !t.retired).sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0)).slice(0, STREAM_LIMIT);

const parsed = (r) => { if (r.code !== 0) throw new Error(firstLine(r.stderr || r.stdout) || "feed exit " + r.code); return JSON.parse(r.stdout); };
export async function loadFeed(feed, cache = new Map(), extra = []) {
  const threads = parsed(await feed(["ls", "--json"]));
  const want = streamOf(threads);
  if (extra.length) {
    const seen = new Set(want.map((t) => t.thread)), need = new Set(extra);
    for (const t of threads) if (!t.retired && need.has(t.thread) && !seen.has(t.thread)) want.push(t);
  }
  const entries = await Promise.all(want.map(async (t) => {
    const stamp = t.updated + "|" + t.events, hit = cache.get(t.thread);
    return hit?.stamp === stamp ? [t.thread, hit] : [t.thread, { stamp, events: parsed(await feed(["show", t.thread, "--json"])).events }];
  }));
  return { threads, events: new Map(entries) };
}

const MD_HINT = /[`~#>\-*+[_]/;
const MARKDOWN = [[/^\s{0,3}(```|~~~).*$/gm, ""], [/^\s{0,3}#{1,6}\s.*$/gm, ""], [/^\s{0,3}>\s?/gm, ""], [/^\s*[-*+]\s+/gm, ""], [/!?\[([^\]]*)\]\([^)]*\)/g, "$1"], [/\*\*|__|~~|`/g, ""]];
const PLAIN_CACHE = new Map();
export function plain(text) {
  if (!text) return "";
  const raw = String(text), hit = PLAIN_CACHE.get(raw);
  if (hit !== undefined) return hit;
  const out = oneLine(MD_HINT.test(raw) ? MARKDOWN.reduce((s, [re, to]) => s.replace(re, to), raw) : raw);
  if (PLAIN_CACHE.size >= 4096) PLAIN_CACHE.clear();
  PLAIN_CACHE.set(raw, out);
  return out;
}

const PATH_NOISE = /([a-z][a-z0-9+.-]*:\/\/[^\s，。、；：！？）》】"']+)|((?:~\/|\/)[^\s/，。、；：！？（）()【】《》"']+(?:\/[^\s/，。、；：！？（）()【】《》"']+){2,}\/?)|([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){2,}\.[A-Za-z0-9]{1,8})/g;
const calmPlain = (base) => (!base || !base.includes("/") ? base : oneLine(base.replace(PATH_NOISE, (m, uri) => {
  if (uri) return uri;
  const tail = m.match(/[.,;:!?]+$/)?.[0] ?? "", core = tail ? m.slice(0, -tail.length) : m, name = core.replace(/\/+$/, "").split("/").pop();
  return (name ? name + (core.endsWith("/") ? "/" : "") : core) + tail;
})));
export const calmText = (text) => calmPlain(plain(text) || oneLine(text));

const SUMMARY_CACHE = new Map();
export function summaryOf(text, max = SUMMARY_CHARS) {
  const k = max + "\0" + (text ?? ""), hit = SUMMARY_CACHE.get(k);
  if (hit) return hit;
  const full = plain(text) || oneLine(text), calm = calmPlain(full), { done, cut } = cpCut(calm, max);
  let res;
  if (done) res = Object.freeze({ text: calm, full, clipped: calm !== full });
  else {
    const head = calm.slice(0, cut), floor = Math.floor(head.length * 0.7);
    let pos = -1;
    for (let i = head.length - 1; i >= floor; i--) if ("。！？；;".includes(head[i])) { pos = i + 1; break; }
    if (pos < 0) for (let i = head.length - 1; i >= floor; i--) if ("，、, ".includes(head[i])) { pos = i; break; }
    const out = (pos > 0 ? head.slice(0, pos) : head).replace(/[，、,;；：:\s]+$/, "") || head.trim();
    res = Object.freeze({ text: out + (/[。！？]$/.test(out) ? "" : "…"), full, clipped: true });
  }
  if (SUMMARY_CACHE.size >= 256) SUMMARY_CACHE.clear();
  SUMMARY_CACHE.set(k, res);
  return res;
}

export const fullPostText = (e) => (e.kind === "dispatch" ? ["→ " + (e.assignee?.worker ?? "?"), plain(e.body)] : e.kind === "intent" ? [plain(e.title), plain(e.body)] : [plain(e.body)]).filter(Boolean).join(" · ");
export const postText = (e) => clip(fullPostText(e), POST_CHARS);
export const handleOf = (e) => e.terminal || String(e.author ?? "?").split(":").at(-1);
export const postByline = (e) => (e.role === "human" ? "你" : e.role === "system" ? "系统" : e.role === "orchestrator" ? (handleOf(e) === "?" ? "Lead" : `Lead ${handleOf(e)}`) : handleOf(e));

const THREAD_POSTS_CACHE = new WeakMap();
export function postsOf(threads, events, limit = POST_LIMIT) {
  const posts = [];
  for (const t of threads) {
    const list = events.get(t.thread)?.events;
    if (!list?.length) continue;
    let cached = THREAD_POSTS_CACHE.get(list);
    if (!cached || cached.len !== list.length || cached.title !== t.title || cached.threadId !== t.thread) {
      const quote = { thread: t.thread, title: plain(t.title) || t.thread }, items = [];
      let last = null;
      for (const e of list) {
        if (e.role === "system" && e.kind === "progress") continue;
        const text = postText(e);
        if (!text && !e.evidence) continue;
        const said = text + "|" + (e.evidence?.summary ?? "");
        if (said === last) continue;
        last = said;
        items.push({ event: e, text, quote: e.kind === "intent" ? null : quote });
      }
      THREAD_POSTS_CACHE.set(list, (cached = { len: list.length, title: t.title, threadId: t.thread, items }));
    }
    for (const item of cached.items) posts.push({ event: item.event, thread: t, text: item.text, quote: item.quote });
  }
  return posts.sort((a, b) => (a.event.ts < b.event.ts ? 1 : a.event.ts > b.event.ts ? -1 : 0)).slice(0, limit);
}

export const evidenceLine = (ev) => "⊢ " + [ev.cmd && "$ " + ev.cmd, ev.exit != null && "exit " + ev.exit, ev.head && "@" + ev.head.slice(0, 7), ev.summary && plain(ev.summary)].filter(Boolean).join(" · ");
const EV_LINK = /https?:\/\/[^\s"'<>)\]}]+/i;
export function evidenceUrl(ev) {
  if (!ev) return null;
  if (ev.url) return ev.url;
  const hit = (ev.summary?.includes("http") && ev.summary.match(EV_LINK)) || (ev.cmd?.includes("http") && ev.cmd.match(EV_LINK));
  return hit ? hit[0].replace(/[.,;:!?]+$/, "") : null;
}
export const foldHint = (e) => (e.body_ref ? `⋯ +${e.body_ref.bytes}B · feed 正文 ${e.id}` : null);

export function eventsFor(events, threadId) {
  if (!events) return [];
  if (events instanceof Map) { const v = events.get(threadId); return Array.isArray(v) ? v : v?.events ?? []; }
  const v = events[threadId];
  return Array.isArray(v) ? v : v?.events ?? [];
}
export function eventBodyText(e) {
  if (!e) return "";
  if (e.kind === "dispatch") return ["→ " + (e.assignee?.worker ?? "?"), plain(e.body)].filter(Boolean).join(" · ");
  if (e.kind === "reparent") return plain(e.body) || (e.parent_thread ? "已移至 " + e.parent_thread + " 下" : "已脱离父线程");
  return plain(e.body);
}
export const isNoiseEvent = (e) => !e || (e.role === "system" && e.kind === "progress") || (!plain(e.body) && !e.evidence && e.kind !== "dispatch" && e.kind !== "intent" && e.kind !== "reparent");
export function latestEventOf(list) {
  if (!list?.length) return null;
  for (let i = list.length - 1; i >= 0; i--) if (!isNoiseEvent(list[i])) return list[i];
  return list[list.length - 1];
}
export function historySlice(events, limit = HISTORY_PAGE) {
  const total = events?.length ?? 0;
  if (!total) return { items: [], rest: 0, total: 0 };
  const n = Math.min(total, Math.max(1, limit));
  const items = [];
  for (let i = total - 1; i >= total - n; i--) items.push(events[i]);
  return { items, rest: total - n, total };
}

const EVENT_HAY_CACHE = new WeakMap();
function eventHay(e) {
  let h = EVENT_HAY_CACHE.get(e);
  if (h === undefined) {
    h = [e.title, e.body, e.author, e.terminal, e.assignee?.worker, e.evidence?.cmd, e.evidence?.summary, e.evidence?.url].filter(Boolean).join("\n").toLowerCase();
    EVENT_HAY_CACHE.set(e, h);
  }
  return h;
}
const threadHay = (t) => [t.thread, t.title, t.repo, t.terminal, t.worker, t.blocked_reason, ...(t.artifacts ?? []).flatMap((a) => [a.label, a.url])].filter(Boolean).join("\n").toLowerCase();

export function matches(t, events = [], query = "") {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const head = threadHay(t), miss = words.filter((w) => !head.includes(w));
  if (!miss.length) return true;
  const seen = new Set();
  for (const e of events) {
    const h = eventHay(e);
    for (const w of miss) if (!seen.has(w) && h.includes(w)) seen.add(w);
    if (seen.size === miss.length) return true;
  }
  return false;
}

export function streamCards(threads, events, query = "") {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const active = threads.filter((t) => !t.retired).sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
  const out = [];
  for (const t of active) {
    const list = eventsFor(events, t.thread), latest = latestEventOf(list), count = list.length || t.events || 0;
    if (!words.length) {
      out.push({ thread: t, event: latest, latest, count, matched: false, matchedHistory: false });
      continue;
    }
    const head = threadHay(t), miss = words.filter((w) => !head.includes(w));
    if (!miss.length) {
      out.push({ thread: t, event: latest, latest, count, matched: true, matchedHistory: false });
      continue;
    }
    const covered = new Set();
    let exactNonNoise = null, exactAny = null, partialNonNoise = null, partialNonNoiseN = 0, partialAny = null, partialAnyN = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i], h = eventHay(e);
      let hits = 0;
      for (const w of miss) if (h.includes(w)) { hits++; covered.add(w); }
      if (!hits) continue;
      const noise = isNoiseEvent(e);
      if (hits === miss.length) {
        if (!noise && !exactNonNoise) exactNonNoise = e;
        if (!exactAny) exactAny = e;
      } else {
        if (!noise && hits > partialNonNoiseN) { partialNonNoise = e; partialNonNoiseN = hits; }
        if (hits > partialAnyN) { partialAny = e; partialAnyN = hits; }
      }
      if (exactNonNoise && covered.size === miss.length) break;
    }
    if (covered.size < miss.length) continue;
    const hit = exactNonNoise ?? exactAny ?? partialNonNoise ?? partialAny ?? latest;
    out.push({ thread: t, event: hit, latest, count, matched: true, matchedHistory: Boolean(hit && latest && hit.id !== latest.id) });
  }
  return out;
}
export const ACTIVE_WINDOW_MS = 24 * 3600 * 1000;
export const GROUP_ROWS = 5, RECENT_WINDOW_MS = 48 * 3600 * 1000, STALLED_WINDOW_MS = 24 * 3600 * 1000;
export const SNOOZE_1D_MS = 24 * 3600 * 1000, SNOOZE_3D_MS = 3 * 24 * 3600 * 1000;
export const QUOTE_SHARED_KEY = "loomr.composer.quote";
export const snoozeFile = (h) => `${stateDir(h)}${isWinPath(h) ? "\\" : "/"}snooze.json`;
export const isVerified = (t) => String(t?.status ?? "").startsWith("VERIFIED");

export function parseSnooze(raw) {
  let obj = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return {};
    try { obj = JSON.parse(raw); } catch { return {}; }
  }
  if (!obj || typeof obj !== "object") return {};
  const entries = obj instanceof Map ? obj.entries() : Object.entries(obj);
  const out = {};
  for (const [k, v] of entries) {
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}
export function pruneSnooze(map, now = Date.now()) {
  const out = {};
  for (const [k, v] of Object.entries(parseSnooze(map))) if (v > now) out[k] = v;
  return out;
}
export function snoozeUntilOf(snoozed, threadId) {
  if (!snoozed || !threadId) return 0;
  const v = snoozed instanceof Map ? snoozed.get(threadId) : snoozed[threadId];
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
export function setSnoozeEntry(map, thread, untilMs) {
  const out = { ...parseSnooze(map) };
  if (Number.isFinite(untilMs) && untilMs > 0) out[thread] = untilMs;
  else delete out[thread];
  return out;
}
export function nextSnoozeExpiry(map, now = Date.now()) {
  let min = null;
  for (const v of Object.values(parseSnooze(map))) if (v > now && (min === null || v < min)) min = v;
  return min;
}
export function snoozeLeft(untilMs, now = Date.now()) {
  const rem = Math.max(0, Number(untilMs) - now);
  if (rem < 60_000) return "即将到期";
  const mins = Math.ceil(rem / 60_000);
  if (mins < 60) return `${mins} 分钟后`;
  const hrs = Math.floor(rem / 3600_000);
  if (hrs < 24) return `${hrs} 小时后`;
  const days = Math.floor(hrs / 24), remH = hrs % 24;
  return remH ? `${days} 天 ${remH} 小时后` : `${days} 天后`;
}
export function quoteTextFor(t) {
  const title = plain(t?.title) || t?.thread || "";
  const term = rowTerminal(t), ref = term ? `(@${term})` : t?.thread ? `(${t.thread})` : "";
  return `Re: "${title}"${ref ? " " + ref : ""}: `;
}
export function sliceGroup(items, limit = GROUP_ROWS) {
  if (limit === true) return { shown: items, rest: 0 };
  const cap = typeof limit === "number" ? Math.max(1, limit) : GROUP_ROWS;
  if (items.length <= cap) return { shown: items, rest: 0 };
  return { shown: items.slice(0, cap), rest: items.length - cap };
}

const parseMs = (ts) => { const n = Date.parse(ts || ""); return Number.isFinite(n) ? n : 0; };
function artifactsOf(t, list) {
  const all = [];
  if (Array.isArray(t.artifacts)) for (const a of t.artifacts) if (a?.url) all.push({ url: a.url, label: a.label ?? "", thread: a.thread ?? t.thread, ts: a.ts ?? t.updated ?? "", explicit: Boolean(a.explicit) });
  for (const e of list) {
    if (!e?.evidence) continue;
    const url = evidenceUrl(e.evidence);
    if (!url) continue;
    all.push({ url, label: clip(oneLine(e.evidence.summary).replace(url, "") || plain(e.body), 80), thread: t.thread, ts: e.ts ?? t.updated ?? "", explicit: Boolean(e.evidence.url) });
  }
  return all.length ? pinArtifacts(all, 3) : [];
}

export function deliverableGroups(threads, events, { now = Date.now(), snoozed = {}, query = "" } = {}) {
  const needsYou = [], inProgress = [], recent = [], stalled = [], snoozedList = [], archived = [], queued = [];
  const cards = streamCards(threads, events, query);
  for (const c of cards) {
    const t = c.thread, status = String(t.status ?? "");
    if (/^(WITHDRAWN|SUPERSEDED)/.test(status)) continue;
    const list = eventsFor(events, t.thread);
    const artifacts = artifactsOf(t, list);
    const intentEv = list.find((e) => e.kind === "intent") ?? null;
    const goalText = plain(intentEv?.body) || plain(t.title) || t.thread;
    const progressText = c.latest && c.latest.id !== intentEv?.id ? eventBodyText(c.latest) : "";
    const updMs = parseMs(t.updated), latestMs = parseMs(c.latest?.ts);
    const verifyMs = isVerified(t) && status !== "VERIFIED:children" && t.verify?.exit === 0 ? parseMs(t.verify.ts) : 0;
    const actMs = Math.max(updMs, latestMs, verifyMs);
    const artifactMs = artifacts.reduce((m, a) => Math.max(m, parseMs(a.ts) || updMs), 0);
    const snoozedUntil = snoozeUntilOf(snoozed, t.thread);
    const base = { ...c, artifacts, goalText, progressText, actMs, artifactMs, snoozedUntil: null, group: "" };

    if (isPending(t)) {
      if (snoozedUntil > now) { base.group = "snoozed"; base.snoozedUntil = snoozedUntil; snoozedList.push(base); }
      else { base.group = "needsYou"; needsYou.push(base); }
    } else if (isLive(t) && !isIdleDelivered(t)) {
      base.group = "inProgress"; inProgress.push(base);
    } else if (isIdleDelivered(t) && now - parseMs(t.delivered_at) <= RECENT_WINDOW_MS) {
      base.group = "recent"; recent.push(base);
    } else if (isVerified(t)) {
      if (actMs > 0 && now - actMs <= RECENT_WINDOW_MS) { base.group = "recent"; recent.push(base); }
      else { base.group = "archived"; archived.push(base); }
    } else if (artifacts.length > 0 && artifactMs > 0 && now - artifactMs <= RECENT_WINDOW_MS) {
      base.group = "recent"; recent.push(base);
    } else if (actMs === 0 || now - actMs > STALLED_WINDOW_MS) {
      base.group = "stalled"; stalled.push(base);
    } else {
      base.group = "queued"; queued.push(base);
    }
  }
  recent.sort((a, b) => Math.max(b.actMs, b.artifactMs) - Math.max(a.actMs, a.artifactMs) || (a.thread.updated < b.thread.updated ? 1 : a.thread.updated > b.thread.updated ? -1 : 0));
  snoozedList.sort((a, b) => a.snoozedUntil - b.snoozedUntil || (a.thread.updated < b.thread.updated ? 1 : a.thread.updated > b.thread.updated ? -1 : 0));
  const total = needsYou.length + inProgress.length + recent.length + stalled.length + snoozedList.length + archived.length + queued.length;
  return { needsYou, inProgress, recent, stalled, snoozed: snoozedList, archived, queued, total, query: String(query ?? "").trim() };
}

export function splitActiveCards(cards, now = Date.now(), windowMs = ACTIVE_WINDOW_MS) {
  const active = [], dormant = [];
  for (const c of cards) {
    const t = c.thread, s = String(t.status ?? "");
    (s.startsWith("LIVE") || s.startsWith("BLOCKED") || now - Date.parse(c.latestTs || c.latest?.ts || t.updated || "") <= windowMs ? active : dormant).push(c);
  }
  return { active, dormant };
}
export const replySteps = (t, text) => [...(t.terminal && /^(LIVE|BLOCKED)/.test(t.status) ? [["send", "--raw", t.terminal, text]] : []), ["reply", t.thread, "--kind", "reply", "--role", "human", text]];
// A failed feed CLI step as words for the panel: the CLI keeps its machine-facing stderr; the panel translates
// the static lines people can hit (a closed terminal, a refused send) and leaves other details as they came.
export function feedErrorText(text) {
  const s = String(text ?? "").trim();
  const m = /^feed: send to hc (\S+) failed: (.*)$/.exec(s);
  if (m) {
    const why = /^no such terminal\.?$/.test(m[2].trim()) ? "没有这个终端。" : m[2].trim();
    return `无法向终端 ${m[1]} 发送：${why}`;
  }
  return s;
}
export async function deliverReply(feed, thread, text) {
  const body = String(text ?? "").trim();
  if (!body) return null;
  for (const args of replySteps(thread, body)) {
    const r = await feed(args);
    if (r.code !== 0) return { ok: false, step: args[0], target: thread.terminal ?? thread.thread, note: feedErrorText(firstLine(r.stderr || r.stdout) || "exit " + r.code) };
  }
  return { ok: true, target: thread.terminal ?? thread.thread };
}
export const focusCommand = (terminal, { agents = [], panes = [] } = {}) =>
  panes.some((p) => p.terminal === terminal) ? ["pane.focus", { terminal }] : agents.some((a) => a.address === terminal) ? ["agent.focus", { terminal }] : ["terminal.peek", { terminal }];
export function age(ts, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  return s < 60 ? s + "秒" : s < 3600 ? Math.floor(s / 60) + "分" : s < 86400 ? Math.floor(s / 3600) + "小时" : Math.floor(s / 86400) + "天";
}
