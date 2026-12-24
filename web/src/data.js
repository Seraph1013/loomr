import { tr } from "../../core/i18n.js";
import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { isSettled, lru, nextSnoozeExpiry, withLive } from "../../core/view.js";
import { SNOOZE_KEY, snoozeStore } from "./snooze.js";
import { leadsOf } from "./rail.js";
import { ORCH_FEED_LIMIT, ORCH_LIST_MS, ORCH_POLL_MS, orchKey, pendingOf, pickOrch, prunePending, settled } from "./orch.js";
import { cardWanted, doneNote } from "./leadcard.js";
import { fromServer, queuedCount } from "./outline-model.js";
import { adoptMarks, blank, createHistory, newId, promoteError, record, redo, toSave, undo } from "../../core/outline.js";

const POLL_MS = 3000, SAFETY_MS = 30_000, CLOCK_MS = 60_000;

export async function api(path, body, { keepalive = false, headers = {} } = {}) {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), keepalive });
  const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
  if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error || "HTTP " + r.status), { step: j.step, kind: j.kind ?? null, sent: j.sent ?? null, stale: j.stale === true });
  return j;
}

export const writeKey = (fill = (a) => crypto.getRandomValues(a)) => Array.from(fill(new Uint8Array(26)), (b) => "0123456789abcdefghjkmnpqrstvwxyz"[b & 31]).join("");
export const WRITE_TRIES = 3, WRITE_BACKOFF_MS = 600;
export async function write(path, body, { key = writeKey(), tries = WRITE_TRIES, backoffMs = WRITE_BACKOFF_MS } = {}) {
  for (let n = 1; ; n++) {
    try { return await api(path, body, { headers: { "idempotency-key": key } }); }
    catch (err) {
      if (!(err instanceof TypeError) || n >= tries) throw err;
      await new Promise((r) => setTimeout(r, backoffMs * n));
    }
  }
}

export const questionPin = (t) => ({ ...(t.blocked_event_id ? { expected_event_id: t.blocked_event_id } : {}), ...(t.blocked_head ? { expected_head: t.blocked_head } : {}) });

export function uploadImage(file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/api/orch/upload");
    x.setRequestHeader("content-type", file.type);
    x.setRequestHeader("x-filename", encodeURIComponent(file.name || "image"));
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch {}
      if (x.status === 200 && j?.ok) resolve(j); else reject(new Error(j?.error || "HTTP " + x.status));
    };
    x.onerror = () => reject(new Error(tr("Upload failed")));
    x.onabort = () => reject(Object.assign(new Error(tr("Upload cancelled")), { aborted: true }));
    signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(file);
  });
}

const SKILLS_KEEP_MS = 60_000, skillLists = new Map();
export function loadSkills(repo) {
  let box = skillLists.get(repo);
  if (!box || Date.now() - box.at > SKILLS_KEEP_MS) {
    const list = api("/api/skills?repo=" + encodeURIComponent(repo)).then((j) => j.skills);
    skillLists.set(repo, (box = { at: Date.now(), list }));
    list.catch(() => skillLists.delete(repo));
  }
  return box.list;
}

const PROMPTS_POLL_MS = 30_000;
const [library, setLibrary] = createSignal({ list: null, error: "" });
let promptsTurn = 0, promptsQueue = Promise.resolve();
const landPrompts = (list) => { promptsTurn++; setLibrary((o) => ({ list: JSON.stringify(o.list) === JSON.stringify(list) ? o.list : list, error: "" })); };
const readPrompts = async () => {
  const my = ++promptsTurn;
  try { const { prompts } = await api("/api/prompts"); if (my === promptsTurn) landPrompts(prompts); }
  catch (err) { if (my === promptsTurn) setLibrary((o) => ({ ...o, error: err.message })); }
};
const changePrompts = (edit) => {
  const run = promptsQueue.then(async () => {
    const { prompts } = await api("/api/prompts");
    landPrompts((await api("/api/prompts/save", { prompts: edit(prompts) })).prompts);
  });
  promptsQueue = run.catch(() => {});
  return run;
};
export function createPrompts() {
  onSettled(() => { readPrompts(); return every(PROMPTS_POLL_MS, readPrompts); });
  return { get list() { return library().list ?? []; }, get loaded() { return library().list !== null; }, get error() { return library().error; }, change: changePrompts };
}

const every = (ms, run) => {
  const t = setInterval(() => { if (!document.hidden) run(false); }, ms), vis = () => { if (!document.hidden) run(true); };
  document.addEventListener("visibilitychange", vis);
  return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
};

export function createMedia(query) {
  const m = matchMedia(query), [on, setOn] = createSignal(m.matches);
  onSettled(() => {
    const cb = () => setOn(m.matches);
    m.addEventListener("change", cb);
    return () => m.removeEventListener("change", cb);
  });
  return on;
}

export function createTheme() {
  const [mode, setMode] = createSignal(localStorage.getItem("loomr.theme") || "light");
  const dark = createMemo(() => mode() === "dark");
  createEffect(dark, (d) => {
    document.documentElement.classList.toggle("dark", d);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", d ? "#161616" : "#ffffff");
  });
  return { dark, toggle: () => { const next = dark() ? "light" : "dark"; localStorage.setItem("loomr.theme", next); setMode(next); } };
}

export function createSnooze() {
  const store = snoozeStore(localStorage), [map, setMap] = createSignal(store.prune());
  createEffect(map, (m) => {
    const at = nextSnoozeExpiry(m, Date.now());
    if (at == null) return;
    const t = setTimeout(() => setMap(store.prune()), Math.min(Math.max(0, at - Date.now()) + 50, 2 ** 31 - 1));
    return () => clearTimeout(t);
  });
  onSettled(() => {
    const sync = (e) => { if (e.key === SNOOZE_KEY) setMap(store.read()); };
    addEventListener("storage", sync);
    return () => removeEventListener("storage", sync);
  });
  return { map, snooze: (thread, ms) => setMap(store.snooze(thread, ms)), unsnooze: (thread) => setMap(store.unsnooze(thread)) };
}

const RELOAD_WAIT_MS = 5000;
let reloading = null, pageBuild = null;
export const getBuildId = () => pageBuild;
const hardReload = () => (reloading ??= fetch("/", { cache: "reload", signal: AbortSignal.timeout(RELOAD_WAIT_MS) }).catch(() => {}).finally(() => location.reload()));

function createLane(path, land, onBuild) {
  const [error, setError] = createSignal(null);
  let etag = null, turn = 0, landed = 0;
  const load = async () => {
    const my = ++turn;
    const late = () => my < landed || !(landed = my);
    try {
      const r = await fetch(path, { headers: etag ? { "if-none-match": etag } : {} });
      onBuild(r.headers.get("x-loomr-build"));
      if (r.status === 304) { if (!late()) setError(null); return; }
      const body = await r.json();
      if (late()) return;
      if (!r.ok) throw new Error(body.error || "HTTP " + r.status);
      etag = r.headers.get("etag");
      land(body); setError(null);
    } catch (err) { if (!late()) setError(err.message); }
  };
  let want = null, pulling = false;
  const pushed = async (tag) => {
    want = { tag };
    if (pulling) return;
    pulling = true;
    while (want) {
      const { tag: now } = want;
      want = null;
      if (now && now === etag) setError(null); else await load();
    }
    pulling = false;
  };
  return { error, load, pushed };
}

export function createFeed() {
  const [repo, setRepoState] = createSignal(localStorage.getItem("loomr.repo") || "");
  const [rows, setRows] = createSignal(null), [lane, setLane] = createSignal(null), [now, setNow] = createSignal(Date.now());
  const setRepo = (r) => { localStorage.setItem("loomr.repo", r); setRepoState(r); };
  const sized = (d) => ({ ...d, total: d.threads.filter((t) => !isSettled(t)).length + d.verified_total });
  const all = createMemo(() => { const r = rows(), l = lane(); return r && l && sized({ ...r, ...l, threads: withLive(r.threads, l.live) }); });
  const data = createMemo(() => {
    const d = all(), r = repo();
    return d && r ? sized({ ...d, repo: r, threads: d.threads.filter((t) => t.repo === r), verified_total: d.repos.find((x) => x.repo === r)?.verified ?? 0 }) : d;
  });
  let skew = 0, asked = 0;
  const tick = () => setNow(Date.now() + skew);
  const [staleBuild, setStaleBuild] = createSignal(false);
  let bootBuild = null;
  const onBuild = (build) => {
    if (!build) return;
    pageBuild ??= build;
    if (build !== (bootBuild ??= build)) setStaleBuild(true);
  };
  const state = createLane("/api/state", (body) => { skew = (Date.parse(body.now) || Date.now()) - Date.now(); setRows(body); tick(); }, onBuild);
  const terms = createLane("/api/terminals", setLane, onBuild);
  const load = () => { asked = Date.now(); return Promise.all([state.load(), terms.load()]); };
  createEffect(all, (d) => {
    const scope = untrack(repo);
    if (d && scope && !d.repos.some((x) => x.repo === scope) && !d.terminals.some((t) => t.repo === scope)) setRepo("");
  });
  let es = null, live = false;
  const close = () => { es?.close(); es = null; live = false; };
  const connect = () => {
    if (document.hidden || typeof EventSource === "undefined" || (es && es.readyState !== EventSource.CLOSED)) return;
    close();
    const src = (es = new EventSource("/api/state/stream"));
    src.onmessage = (ev) => {
      if (es !== src) return;
      live = true;
      const { etag, termEtag, build } = JSON.parse(ev.data);
      onBuild(build);
      state.pushed(etag); terms.pushed(termEtag);
    };
    src.onerror = () => { if (es === src) live = false; };
  };
  onSettled(() => {
    let dead = false;
    const begin = () => load().then(() => { if (!dead) connect(); });
    const hide = () => { if (document.hidden) close(); };
    begin();
    document.addEventListener("visibilitychange", hide);
    const stop = every(POLL_MS, (shown) => {
      if (shown) return begin();
      connect();
      if (!live || Date.now() - asked >= SAFETY_MS) load();
    });
    const still = every(CLOCK_MS, tick);
    return () => { dead = true; stop(); still(); document.removeEventListener("visibilitychange", hide); close(); };
  });
  return { all, data, rows, lane, now, repo, setRepo, error: () => state.error() ?? terms.error(), reload: load, staleBuild, hardReload };
}

const HISTORY_THREADS = 16;
export const stampOf = (t) => t.updated + "|" + t.event_count;
export function createThreadEvents(onDrop) {
  const [box, setBox] = createSignal(new Map()), kept = lru({ entries: HISTORY_THREADS, onDrop }), asking = new Map();
  const put = (id, entry) => { kept.set(id, entry); setBox(new Map(kept.all())); };
  return {
    get: (id) => box().get(id),
    async load(id, stamp) {
      const have = kept.get(id);
      if ((have && !have.error && (!stamp || have.stamp === stamp)) || asking.get(id)?.stamp === (stamp ?? null)) return;
      const mine = { stamp: stamp ?? null };
      asking.set(id, mine);
      const newest = () => asking.get(id) === mine;
      try {
        const r = await fetch("/api/thread/" + encodeURIComponent(id), { headers: have?.etag ? { "if-none-match": have.etag } : {} });
        if (r.status === 304) { if (newest() && have.error) put(id, { ...have, error: null }); return; }
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
        if (newest()) put(id, { thread: j.thread, events: j.events, stamp: stampOf(j.thread), etag: r.headers.get("etag"), error: null });
      } catch (err) { if (newest()) put(id, { thread: null, events: [], ...have, error: err.message }); }
      finally { if (newest()) asking.delete(id); }
    },
  };
}

const PAGE_ROWS = 100, TYPING_MS = 120;
export function createThreadPages(feed, ask) {
  const [page, setPage] = createSignal(null), [error, setError] = createSignal(null), [busy, setBusy] = createSignal(false);
  const spec = createMemo(() => { const a = ask(); return a ? JSON.stringify(a) : ""; });
  const kindOf = ({ q, repo }) => (q ? "search:" : "list:") + repo;
  let turn = 0;
  createEffect(() => [spec(), feed.rows()], ([s, version]) => {
    const my = ++turn;
    if (!s) { setPage(null); setError(null); setBusy(false); return; }
    const { want, ...query } = JSON.parse(s), key = JSON.stringify(query), had = untrack(page), same = had?.key === key;
    const grows = same && had.version === version, need = same ? Math.max(want, had.rows.length) : want;
    if (grows && (had.rows.length >= want || had.rows.length >= had.total)) { setBusy(false); return; }
    const read = async () => {
      let rows = grows ? had.rows : [], total = 0, got;
      try {
        do {
          const params = new URLSearchParams({ offset: rows.length, limit: Math.min(PAGE_ROWS, need - rows.length) });
          for (const [k, v] of Object.entries(query)) if (v) params.set(k, v);
          const j = await api("/api/threads?" + params);
          if (my !== turn) return;
          rows = [...rows, ...j.threads]; total = j.total; got = j.threads.length;
        } while (got && rows.length < Math.min(need, total));
        setPage({ key, kind: kindOf(query), version, rows, total }); setError(null);
      } catch (err) { if (my === turn) setError(err.message); }
      finally { if (my === turn) setBusy(false); }
    };
    setBusy(true);
    const t = setTimeout(read, query.q && !same ? TYPING_MS : 0);
    return () => clearTimeout(t);
  });
  const found = createMemo(() => {
    const p = page(), s = spec(), l = feed.lane();
    return p && s && p.kind === kindOf(JSON.parse(s)) ? { rows: l ? withLive(p.rows, l.live) : p.rows, total: p.total } : null;
  });
  return { found, busy, error };
}

export function createThreadRows(feed, ids) {
  const [rows, setRows] = createSignal([]), list = createMemo(() => ids().join(","));
  let turn = 0;
  createEffect(() => [list(), feed.rows()], ([s]) => {
    const my = ++turn;
    if (!s) { setRows((o) => (o.length ? [] : o)); return; }
    const all = s.split(","), parts = [];
    for (let i = 0; i < all.length; i += PAGE_ROWS) parts.push(all.slice(i, i + PAGE_ROWS));
    Promise.all(parts.map((p) => api("/api/threads?ids=" + encodeURIComponent(p.join(",")))))
      .then((js) => { if (my === turn) setRows(js.flatMap((j) => j.threads)); }, () => {});
  });
  return createMemo(() => { const l = feed.lane(); return l ? withLive(rows(), l.live) : rows(); });
}

export function createChat() {
  const first = localStorage.getItem("loomr.chat.repo") || "";
  const [s, setS] = createSignal({ repo: first, agent: "claude", msgs: [], draft: "", waiting: false, note: "", link: "idle" });
  let es = null, cur = first;
  const patch = (p) => setS((o) => ({ ...o, ...(typeof p === "function" ? p(o) : p) }));
  const sync = async (repo) => {
    try {
      const j = await api("/api/chat/history?repo=" + encodeURIComponent(repo));
      if (repo !== cur) return;
      const last = j.messages.at(-1)?.ts ?? "";
      patch((o) => ({ msgs: [...j.messages, ...o.msgs.filter((m) => m.ts > last)], agent: j.agent, waiting: j.busy, draft: j.draft || "" }));
    } catch (err) { patch({ note: tr("Read failed · ") + err.message }); }
  };
  const open = (repo) => {
    es?.close(); cur = repo;
    setS((o) => ({ ...o, repo, msgs: [], draft: "", waiting: false, note: "", link: "connecting" }));
    if (!repo) return;
    const src = (es = new EventSource("/api/chat/stream?repo=" + encodeURIComponent(repo)));
    src.onopen = () => { patch({ link: "open" }); sync(repo); };
    src.onerror = () => { patch({ link: "error" }); if (src.readyState === EventSource.CLOSED) setTimeout(() => { if (es === src) open(repo); }, 3000); };
    src.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "delta") patch((o) => ({ draft: o.draft + m.text }));
      else if (m.type === "human") patch((o) => ({ msgs: [...o.msgs, m], waiting: true, note: "" }));
      else if (m.type === "assistant") patch((o) => ({ msgs: [...o.msgs, m], draft: "", waiting: false }));
      else if (m.type === "error") patch({ draft: "", waiting: false, note: tr("Lead error · ") + m.text });
      else if (m.type === "reset") patch({ msgs: [], draft: "", waiting: false, note: tr("New session started") });
    };
  };
  onSettled(() => () => es?.close());
  const post = async (action, body) => {
    try { return await api("/api/chat/" + action, { repo: cur, ...body }); }
    catch (err) { patch({ note: action + " failed · " + err.message }); return null; }
  };
  return {
    get repo() { return s().repo; }, get agent() { return s().agent; }, get msgs() { return s().msgs; }, get draft() { return s().draft; },
    get waiting() { return s().waiting; }, get note() { return s().note; }, get link() { return s().link; },
    open, pick: (r) => { localStorage.setItem("loomr.chat.repo", r); if (r !== cur) open(r); },
    send: (text) => post("send", { text }),
    reset: async (agent) => { const j = await post("reset", agent ? { agent } : {}); if (j) patch({ agent: j.agent }); },
  };
}

const [renames, setRenames] = createSignal({});
const named = (list) => list && list.map((o) => (renames()[o.terminal] ? { ...o, custom_name: renames()[o.terminal].name } : o));
const relist = new Set();
export async function renameOrch(terminal, name) {
  const mine = { name };
  setRenames((o) => ({ ...o, [terminal]: mine }));
  try {
    await api("/api/orch/rename", { terminal, name });
    await relistOrchs();
  } finally {
    setRenames((o) => { if (o[terminal] !== mine) return o; const { [terminal]: _, ...rest } = o; return rest; });
  }
}

export const relistOrchs = () => Promise.all([...relist].map((load) => load())).catch(() => {});
export async function openWorkspace(body) {
  const j = await api("/api/workspace/open", body);
  await relistOrchs();
  return j;
}
export async function closeWorkspace(body) {
  const j = await api("/api/workspace/close", body);
  await relistOrchs();
  return j;
}
export function createOrchs() {
  const [list, setList] = createSignal(null), [spaces, setSpaces] = createSignal([]);
  onSettled(() => {
    let turn = 0;
    const load = () => {
      const my = ++turn;
      return api("/api/orch/list").then((j) => {
        if (my !== turn) return;
        setList(Array.isArray(j.orchestrators) ? j.orchestrators : []);
        setSpaces(Array.isArray(j.workspaces) ? j.workspaces : []);
      }, () => {});
    };
    load();
    relist.add(load);
    const stop = every(ORCH_LIST_MS, load);
    return () => { relist.delete(load); stop(); };
  });
  return Object.assign(createMemo(() => named(list())), { workspaces: spaces });
}

const CARD_BLANK = { card: null, kept: null, draft: null, busy: false, read: false, note: "", error: "", sent: {} };
const ORCH_BLANK = { loaded: false, list: [], terminal: null, rows: [], status: null, error: null, fed: false, pending: [], note: "" };
export function createOrch(repo, terms) {
  const [s, setS] = createSignal({ ...ORCH_BLANK, repo: null });
  const cache = new Map(), etags = new Map();
  const snap = (o) => ({ loaded: o.loaded, list: o.list, terminal: o.terminal, rows: o.rows, status: o.status, fed: o.fed, pending: o.pending, note: o.note });
  const keep = (o) => { if (o.repo && o.loaded) cache.set(o.repo, snap(o)); return o; };
  const restore = (r) => {
    const hit = r ? cache.get(r) : null;
    if (!hit) return { ...ORCH_BLANK, repo: r };
    const want = localStorage.getItem(orchKey(r));
    if (want && want !== hit.terminal && hit.list.some((o) => o.terminal === want)) {
      return { ...ORCH_BLANK, repo: r, loaded: true, list: hit.list, terminal: want };
    }
    return { ...ORCH_BLANK, ...hit, repo: r, error: null };
  };
  const commit = (fn) => setS((o) => { const next = fn(o); return next === o ? o : keep(next); });
  const patch = (p) => commit((o) => ({ ...o, ...(typeof p === "function" ? p(o) : p) }));
  const view = createMemo(() => (s().repo === repo() ? s() : restore(repo())));
  const terminal = createMemo(() => view().terminal);
  const raw = createMemo(() => named(view().list)), list = createMemo(() => leadsOf(raw(), terms() ?? [])), known = createMemo(() => terms() !== null);
  let pullTurn = 0, pullLanded = 0;

  createEffect(() => [repo(), known()], ([r, ready]) => {
    setS(restore(r));
    if (!r || !ready) return;
    let dead = false, turn = 0;
    const load = async () => {
      const my = ++turn;
      try {
        const j = await api("/api/orch/list?repo=" + encodeURIComponent(r));
        if (dead || my !== turn) return;
        const list = Array.isArray(j.orchestrators) ? j.orchestrators : [], leads = leadsOf(list, untrack(terms) ?? []);
        commit((o) => {
          if (o.repo !== r) return o;
          const t = pickOrch(leads, o.terminal, localStorage.getItem(orchKey(r)));
          return t === o.terminal ? { ...o, loaded: true, list } : { ...o, ...ORCH_BLANK, repo: r, loaded: true, list, terminal: t };
        });
      } catch { if (!dead) setS((o) => (o.loaded || o.repo !== r ? o : { ...o, loaded: true })); }
    };
    load();
    relist.add(load);
    const stop = every(ORCH_LIST_MS, load);
    return () => { dead = true; relist.delete(load); stop(); };
  });

  const expire = (rows) => commit((o) => { const next = prunePending(o.pending, rows ?? o.rows, Date.now()); return next === o.pending ? o : { ...o, pending: next }; });
  const pull = async (t, force = false) => {
    if (!t || terminal() !== t || (!force && document.hidden)) return;
    const my = ++pullTurn, tag = force ? null : etags.get(t);
    try {
      const r = await fetch("/api/orch/feed?terminal=" + encodeURIComponent(t) + "&limit=" + ORCH_FEED_LIMIT, { headers: tag ? { "if-none-match": tag } : {} });
      if (terminal() !== t || my < pullLanded) return;
      pullLanded = my;
      if (r.status === 304) return expire();
      const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
      if (terminal() !== t || my < pullLanded) return;
      const nextTag = r.headers.get("etag");
      if (!j.ok) { etags.delete(t); return setS((o) => (o.terminal !== t ? o : { ...o, error: j.error || "HTTP " + r.status, fed: true })); }
      if (nextTag) etags.set(t, nextTag); else etags.delete(t);
      commit((o) => (o.terminal !== t ? o : { ...o, rows: j.rows ?? [], status: j.status ?? o.status, error: null, fed: true, pending: prunePending(o.pending, j.rows ?? []) }));
    } catch (err) {
      if (terminal() === t && my >= pullLanded) {
        pullLanded = my;
        setS((o) => (o.terminal !== t ? o : { ...o, error: err.message }));
        expire();
      }
    }
  };
  createEffect(terminal, (t) => {
    if (!t) return;
    pull(t, true);
    return every(ORCH_POLL_MS, (force) => pull(t, force));
  });

  const mark = (id, p) => patch((o) => ({ pending: o.pending.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
  const inflight = new Map();
  const post = async (p) => {
    try {
      const { synced } = await api("/api/orch/send", { terminal: p.terminal, text: p.raw, ...(p.files?.length ? { files: p.files.map((f) => f.path) } : {}) });
      if (terminal() === p.terminal) mark(p.id, { at: Date.now(), ...(synced?.length ? { synced } : {}) });
      etags.delete(p.terminal); pull(p.terminal, true); setTimeout(() => pull(p.terminal, true), 900);
    } catch (err) { if (terminal() === p.terminal) mark(p.id, { failed: true, error: err.message }); }
  };
  const fire = (p) => {
    const sent = post(p).finally(() => inflight.delete(p.id));
    inflight.set(p.id, sent);
    return sent;
  };
  const send = async (text, files = []) => {
    const t = terminal();
    if (!t) return false;
    const p = { ...pendingOf(s().rows, text, Date.now(), files), raw: text, terminal: t };
    patch((o) => ({ pending: [...o.pending, p], note: "" }));
    fire(p);
    return true;
  };
  const again = (p) => {
    const q = { ...p, failed: false, unconfirmed: false, error: null, at: Date.now() };
    mark(p.id, { failed: false, unconfirmed: false, error: null, at: q.at });
    return fire(q);
  };
  const retry = (id) => {
    const p = s().pending.find((x) => x.id === id);
    if (p?.failed) again(p);
  };
  const discard = (id) => patch((o) => ({ pending: o.pending.filter((x) => x.id !== id) }));
  const select = (t) => {
    if (!t || t === terminal() || !view().list.some((o) => o.terminal === t)) return;
    localStorage.setItem(orchKey(repo()), t);
    patch((o) => ({ ...ORCH_BLANK, repo: o.repo, loaded: true, list: o.list, terminal: t }));
  };
  const live = createMemo(() => list().find((o) => o.terminal === terminal()) ?? null);
  const status = () => view().status ?? live()?.status ?? null;
  const interrupt = async () => {
    const t = terminal();
    if (!t) return false;
    const waiting = s().pending.filter((p) => p.terminal === t && !p.failed);
    await api("/api/orch/interrupt", { terminal: t });
    await Promise.all(waiting.map((p) => inflight.get(p.id)));
    let rows = [];
    if (waiting.length) {
      try { rows = (await (await fetch("/api/orch/feed?terminal=" + encodeURIComponent(t) + "&limit=" + ORCH_FEED_LIMIT)).json()).rows ?? []; }
      catch { }
    }
    const lost = waiting.filter((p) => !settled(p, rows));
    for (const p of lost) await again(p);
    etags.delete(t); pull(t, true); setTimeout(() => pull(t, true), 900);
    relistOrchs();
    return lost.length > 0;
  };

  const [cs, setCs] = createSignal({ t: null, ...CARD_BLANK });
  const card = createMemo(() => (cs().t === terminal() ? cs() : { t: terminal(), ...CARD_BLANK }));
  const setCard = (t, p) => setCs((o) => { const base = o.t === t ? o : { t, ...CARD_BLANK }; return { ...base, ...(typeof p === "function" ? p(base) : p) }; });
  const wanted = createMemo(() => Boolean(terminal()) && cardWanted(view().rows, status()));
  let cardTurn = 0, reading = 0;
  const readCard = async (t, force = false) => {
    if (!t || (!force && (reading || document.hidden))) return;
    const c0 = untrack(card);
    if (c0.busy && !force) return;
    const my = ++cardTurn;
    reading++;
    try {
      const draft = c0.draft && c0.card && c0.draft.request === c0.card.request ? c0.draft.answers : null;
      const j = c0.kept || draft
        ? await api("/api/orch/card", { terminal: t, ...(c0.kept ? { question: c0.kept.question } : {}), ...(draft ? { answers: draft } : {}) })
        : await api("/api/orch/card?terminal=" + encodeURIComponent(t));
      if (my !== cardTurn || untrack(terminal) !== t) return;
      setCard(t, (o) => {
        let next = j.card ?? null;
        if (next && o.kept && next.request === o.kept.request && next.unread > 0) next = o.kept;
        const kept = next && next.kind === "question" && !next.unread && ((o.kept && o.kept.request === next.request) || String(next.request).startsWith("screen-")) ? next : null;
        const fresh = next?.request !== o.card?.request;
        return { card: next, kept, read: true, error: "", ...(fresh ? { draft: null, ...(next ? { note: "" } : {}) } : {}) };
      });
    } catch (err) { if (my === cardTurn && untrack(terminal) === t) setCard(t, { read: true, error: err.message }); }
    finally { reading--; }
  };
  createEffect(() => [terminal(), wanted()], ([t, want]) => {
    if (!t) return;
    if (!want) { setCard(t, (o) => (o.card || o.note || o.kept ? { card: null, kept: null, note: "", draft: null, read: false } : {})); return; }
    readCard(t, true);
    return every(ORCH_POLL_MS, (force) => readCard(t, force));
  });
  const act = async (run, label) => {
    const t = terminal(), c0 = untrack(card);
    if (!t || c0.busy || !c0.card) return null;
    ++cardTurn;
    setCard(t, { busy: true, note: "" });
    let out = null, note = "";
    try { out = await run(c0.card, t); note = doneNote(out); }
    catch (err) { note = (label ?? tr("The answer")) + tr(" did not go out · ") + err.message; }
    setCard(t, (o) => ({ busy: false, ...(out?.sent ? { card: null, kept: null, draft: null, sent: { ...o.sent, [c0.card.request]: Date.now() } } : {}) }));
    if (out) { etags.delete(t); pull(t, true); setTimeout(() => pull(t, true), 900); }
    await readCard(t, true);
    if (out?.result === "changed" && !out.message && !untrack(card).card) note = tr("The screen changed. Answer in the terminal.");
    else if (out?.result === "changed" && untrack(card).card && untrack(card).card.request !== c0.card.request) note = tr("It changed on screen. Here is what it shows now.");
    setCard(t, { note });
    return out;
  };
  const answerCard = (answers) => act((c, t) => api("/api/orch/answer", { terminal: t, request: c.request, answers }), tr("The answer"));
  const approveCard = (allow) => act((c, t) => api("/api/orch/approve", { terminal: t, request: c.request, allow }), allow ? tr("Allow") : tr("Deny"));
  const showAll = async () => {
    const t = terminal(), c0 = untrack(card);
    if (!t || c0.busy || !(c0.card?.unread > 0)) return;
    ++cardTurn;
    setCard(t, { busy: true, note: "" });
    let note = "";
    try {
      const j = await api("/api/orch/card", { terminal: t, all: true });
      if (j.card?.kind === "question" && j.card.request === c0.card.request && !j.card.unread) setCard(t, { card: j.card, kept: j.card });
      else note = tr("Could not read the other questions. Answer them in the agent's terminal.");
    } catch (err) { note = tr("Could not read the other questions · ") + err.message; }
    setCard(t, { busy: false, note });
  };
  const setDraft = (request, answers) => {
    const t = terminal(), c0 = untrack(card);
    if (!t || JSON.stringify(c0.draft ?? null) === JSON.stringify(answers ? { request, answers } : null)) return;
    setCard(t, { draft: answers ? { request, answers } : null });
  };
  return {
    get repo() { return repo(); }, get terminal() { return terminal(); }, get live() { return live(); },
    get loaded() { return view().loaded; }, get list() { return list(); }, get rows() { return view().rows; },
    get status() { return status(); }, get error() { return view().error; }, get fed() { return view().fed; },
    get pending() { return view().pending; }, get note() { return view().note; },
    get card() { return card().card; }, get cardNote() { return card().note; }, get cardBusy() { return card().busy; }, get cardRead() { return card().read; },
    get cardError() { return card().error; }, get cardSent() { return card().sent; }, get cardWanted() { return wanted(); },
    send, interrupt, retry, discard, select, reload: () => pull(terminal(), true), answerCard, approveCard, showAll, setDraft,
  };
}

const KEYS_SETTLE_MS = 250;

export function createTerminal(id) {
  const [s, setS] = createSignal({ text: "", error: null, loading: false });
  const [k, setK] = createSignal({ busy: false, error: null });
  let turn = 0, sending = null;
  const read = async () => {
    const t = untrack(id);
    if (!t) return;
    const my = ++turn;
    setS((o) => ({ ...o, loading: true }));
    try {
      const j = await api("/api/terminal?id=" + encodeURIComponent(t));
      if (my === turn && untrack(id) === t) setS({ text: j.text || tr("(empty screen)"), error: null, loading: false });
    } catch (err) { if (my === turn && untrack(id) === t) setS((o) => ({ ...o, error: err.message, loading: false })); }
  };
  const sendKeys = async (keys) => {
    const t = untrack(id);
    if (!t || sending === t) return;
    sending = t;
    setK({ busy: true, error: null });
    let error = null;
    try {
      await api("/api/orch/keys", { terminal: t, keys });
      await new Promise((r) => setTimeout(r, KEYS_SETTLE_MS));
      if (untrack(id) === t) await read();
    } catch (err) { error = err.message; }
    if (sending === t) sending = null;
    if (untrack(id) === t) setK({ busy: false, error });
  };
  createEffect(id, (t) => { setS({ text: "", error: null, loading: Boolean(t) }); setK({ busy: false, error: null }); sending = null; read(); });
  return { get text() { return s().text; }, get error() { return s().error; }, get loading() { return s().loading; }, get keysBusy() { return k().busy; }, get keysError() { return k().error; }, read, sendKeys };
}

export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
  const ok = document.execCommand("copy"); ta.remove();
  return ok ? Promise.resolve() : Promise.reject(new Error("execCommand copy refused"));
}

const OUTLINE_SAVE_MS = 350, OUTLINE_RETRY_MS = 3000;
function outlineStore(repo) {
  const live = { nodes: null };
  let hist = createHistory(), dirty = false, seq = 0, saves = 0, timer = null, inflight = null;
  const [tree, setTree] = createSignal(null), [state, setState] = createSignal("saved"), [error, setError] = createSignal(null), [hoist, setHoist] = createSignal(null);
  const commit = () => setTree(live.nodes);
  const busy = () => dirty || Boolean(inflight);
  const mark = () => seq + ":" + saves;
  const seed = (nodes, mine) => (nodes.length ? nodes : mine?.length && mine.every((n) => !n.text && !n.promoted) ? mine : [blank(newId(Math.random, Date.now()), 0)]);
  const adopt = (server) => { const merged = adoptMarks(live.nodes ?? [], fromServer(server)); if (merged !== live.nodes) { live.nodes = merged; commit(); } };

  let turn = 0, loading = null, again = false, readFailed = false;
  const load = async () => {
    const my = ++turn, before = busy() ? null : mark(), fresh = live.nodes === null;
    const j = await api("/api/outline?repo=" + encodeURIComponent(repo));
    if (my !== turn) return;
    const server = fromServer(j.nodes), mine = live.nodes;
    const quiet = !busy() && (fresh ? !mine : before === mark());
    live.nodes = seed(!mine || quiet ? server : adoptMarks(mine, server), mine);
    commit();
    if (readFailed) { readFailed = false; setError(null); }
  };
  const refresh = () => {
    if (loading) { again = true; return loading; }
    loading = load().catch((err) => { readFailed = true; setError(tr("Outline read failed · ") + err.message); }).finally(() => { loading = null; if (again) { again = false; refresh(); } });
    return loading;
  };

  const schedule = () => { dirty = true; clearTimeout(timer); timer = setTimeout(save, OUTLINE_SAVE_MS); setState("pending"); };
  const save = async ({ keepalive = false } = {}) => {
    clearTimeout(timer);
    while (inflight) await inflight;
    if (!dirty) return true;
    dirty = false; saves++; setState("saving");
    const p = (async () => {
      try { adopt((await api("/api/outline/save", { repo, nodes: toSave(live.nodes ?? []) }, { keepalive })).nodes); return true; }
      catch (err) { dirty = true; setError(tr("Not saved · ") + err.message); timer = setTimeout(save, OUTLINE_RETRY_MS); return false; }
    })();
    inflight = p;
    const ok = await p;
    inflight = null;
    if (!ok) setState("error");
    else if (!busy()) { setState("saved"); setError(null); }
    return ok;
  };
  const put = (nodes) => { live.nodes = seed(nodes, null); seq++; commit(); schedule(); };

  const apply = (r, { key = null, before = null } = {}) => {
    if (!r || live.nodes === null || r.nodes === live.nodes) return false;
    hist = record(hist, { nodes: live.nodes, focus: before }, { key, at: Date.now() });
    put(r.nodes);
    return true;
  };
  const step = (fn) => (focus) => {
    if (live.nodes === null) return null;
    const u = fn(hist, { nodes: live.nodes, focus });
    if (!u) return null;
    hist = u.history; put(u.nodes);
    return u.focus ?? { id: null };
  };

  const promote = async (id, { repo: to = repo, includeAncestors = true, mode = "now" } = {}) => {
    if (!(live.nodes ?? []).some((n) => n.id === id)) return { ok: false, error: tr("That item is gone") };
    try {
      dirty = true;
      if (!(await save())) throw new Error(error() || tr("Not saved"));
      const j = await api("/api/outline/promote", { repo, nodeId: id, targetRepo: to, includeAncestors, mode });
      adopt(j.nodes);
      return { ok: true, ...j };
    } catch (err) { return { ok: false, error: promoteError(err.message, to) }; }
  };

  return {
    repo, tree, state, error, hoist, setHoist, refresh, apply, save, promote,
    undo: step(undo), redo: step(redo),
    nodes: () => live.nodes ?? [],
    pending: busy,
  };
}

export function createOutline(repo) {
  const stores = new Map();
  const storeOf = (r) => { if (!stores.has(r)) stores.set(r, outlineStore(r)); return stores.get(r); };
  const [cur, setCur] = createSignal(null);
  createEffect(() => repo() || "", (r) => {
    const was = untrack(cur), next = r ? storeOf(r) : null;
    if (next === was) return;
    if (was?.pending()) was.save();
    setCur(next);
    next?.refresh();
  });
  onSettled(() => {
    const away = () => { for (const s of stores.values()) if (s.pending()) s.save({ keepalive: true }); };
    const hide = () => { if (document.hidden) away(); };
    document.addEventListener("visibilitychange", hide);
    addEventListener("pagehide", away);
    return () => { document.removeEventListener("visibilitychange", hide); removeEventListener("pagehide", away); };
  });
  const on = (fn, fallback) => (...a) => { const s = cur(); return s ? fn(s, ...a) : fallback; };
  return {
    repo: () => cur()?.repo ?? "",
    tree: () => cur()?.tree() ?? null,
    state: () => cur()?.state() ?? "saved",
    error: () => cur()?.error() ?? null,
    hoist: () => cur()?.hoist() ?? null,
    setHoist: on((s, id) => s.setHoist(id)),
    refresh: on((s) => s.refresh(), Promise.resolve()),
    apply: on((s, r, o) => s.apply(r, o), false),
    save: on((s, o) => s.save(o), Promise.resolve(true)),
    promote: on((s, id, o) => s.promote(id, o), Promise.resolve({ ok: false, error: tr("No workspace") })),
    undo: on((s, f) => s.undo(f), null),
    redo: on((s, f) => s.redo(f), null),
    nodes: () => cur()?.nodes() ?? [],
    queued: createMemo(() => queuedCount(cur()?.tree() ?? [])),
  };
}
