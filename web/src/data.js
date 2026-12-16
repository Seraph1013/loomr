import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { nextSnoozeExpiry } from "../../mods/spec01-panel/panel.js";
import { SNOOZE_KEY, snoozeStore } from "./snooze.js";
import { leadsOf } from "./rail.js";
import { ORCH_FEED_LIMIT, ORCH_LIST_MS, ORCH_POLL_MS, orchKey, pendingOf, pickOrch, prunePending } from "./orch.js";
import { uiText } from "./errtext.js";

const POLL_MS = 3000;

export async function api(path, body) {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
  if (!r.ok || j.ok === false) throw Object.assign(new Error(uiText(j.error || "HTTP " + r.status)), { step: j.step });
  return j;
}

// One picture into the paste folder (POST /api/orch/upload, raw body). XHR for upload progress: onProgress(0..1).
// Resolves {path, name, url}; rejects with the server's error. `signal` aborts it.
export function uploadImage(file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/api/orch/upload");
    x.setRequestHeader("content-type", file.type);
    x.setRequestHeader("x-filename", encodeURIComponent(file.name || "image"));
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch {}
      if (x.status === 200 && j?.ok) resolve(j); else reject(new Error(uiText(j?.error || "HTTP " + x.status)));
    };
    x.onerror = () => reject(new Error("上传失败"));
    x.onabort = () => reject(Object.assign(new Error("已取消上传"), { aborted: true }));
    signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(file);
  });
}

// A polling loop that runs while the page is visible (and once at once on becoming visible); returns its stop.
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

// Light-first (Flockbook paper): the system scheme never forces dark; only the header toggle does.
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
  // The next expiry rebounds its card to Inbox by itself.
  createEffect(map, (m) => {
    const at = nextSnoozeExpiry(m);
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

// A lead's repo as /api/orch/list reads it: the first segment of where, whatever thread its terminal owns.
const repoOfWhere = (t) => String(t.where ?? "").split(" / ")[0].trim();
export function createFeed() {
  const [repo, setRepoState] = createSignal(localStorage.getItem("loomr.repo") || "");
  const [all, setAll] = createSignal(null), [error, setError] = createSignal(null);
  const setRepo = (r) => { localStorage.setItem("loomr.repo", r); setRepoState(r); };
  // The scope only narrows the threads: the rail and a WorkerView always read `all`.
  const data = createMemo(() => { const d = all(), r = repo(); return d && r ? { ...d, repo: r, threads: d.threads.filter((t) => t.repo === r) } : d; });
  let etag = null;
  const load = async (force = false) => {
    if (!force && document.hidden) return;
    try {
      const r = await fetch("/api/state", { headers: etag && !force ? { "if-none-match": etag } : {} });
      if (r.status === 304) return setError(null);
      const body = await r.json();
      if (!r.ok) throw new Error(uiText(body.error || "HTTP " + r.status));
      etag = r.headers.get("etag");
      const scope = untrack(repo);
      if (scope && !body.repos.some((x) => x.repo === scope) && !body.terminals.some((t) => t.repo === scope || repoOfWhere(t) === scope)) setRepo("");
      setAll(body); setError(null);
    } catch (err) { setError(uiText(err.message)); }
  };
  onSettled(() => { load(true); return every(POLL_MS, load); });
  return {
    all, data, error, repo, setRepo,
    reload: () => load(true),
  };
}

// The local /api/chat/* Lead session (the fallback when no Herdr lead is live): SSE stream + history.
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
    } catch (err) { patch({ note: "读取失败 · " + uiText(err.message) }); }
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
      else if (m.type === "error") patch({ draft: "", waiting: false, note: "Lead 出错 · " + uiText(m.text) });
      else if (m.type === "reset") patch({ msgs: [], draft: "", waiting: false, note: "已开始新会话" });
    };
  };
  onSettled(() => () => es?.close());
  const post = async (action, body) => {
    try { return await api("/api/chat/" + action, { repo: cur, ...body }); }
    catch (err) { patch({ note: (action === "send" ? "发送" : action === "reset" ? "重置" : action) + " 失败 · " + uiText(err.message) }); return null; }
  };
  return {
    get repo() { return s().repo; }, get agent() { return s().agent; }, get msgs() { return s().msgs; }, get draft() { return s().draft; },
    get waiting() { return s().waiting; }, get note() { return s().note; }, get link() { return s().link; },
    open, pick: (r) => { localStorage.setItem("loomr.chat.repo", r); if (r !== cur) open(r); },
    send: (text) => post("send", { text }),
    reset: async (agent) => { const j = await post("reset", agent ? { agent } : {}); if (j) patch({ agent: j.agent }); },
  };
}

// Custom names on their way to the server, {terminal: {name}}: laid over every list below at once, so the rail and the Chat
// rename together; each leaves once the lists are read again (the server's word) or the save fails.
const [renames, setRenames] = createSignal({});
const named = (list) => list && list.map((o) => (renames()[o.terminal] ? { ...o, custom_name: renames()[o.terminal].name } : o));
const relist = new Set();
// Names a live Lead, "" back to its default; rejects with the server's error, the old name shown again.
export async function renameOrch(terminal, name) {
  const mine = { name };
  setRenames((o) => ({ ...o, [terminal]: mine }));
  try {
    await api("/api/orch/rename", { terminal, name });
    await Promise.all([...relist].map((load) => load()));
  } finally {
    setRenames((o) => { if (o[terminal] !== mine) return o; const { [terminal]: _, ...rest } = o; return rest; });
  }
}

// Every live top-level Herdr agent, whatever its repo: the rail's directory needs them all, not only the Chat project's.
// null until the first answer, so "not known yet" never reads as "none".
export function createOrchs() {
  const [list, setList] = createSignal(null);
  onSettled(() => {
    let turn = 0; // only the newest read lands: one that began before a rename would bring the old name back
    const load = () => { const my = ++turn; return api("/api/orch/list").then((j) => { if (my === turn) setList(Array.isArray(j.orchestrators) ? j.orchestrators : []); }, () => {}); };
    load();
    relist.add(load);
    const stop = every(ORCH_LIST_MS, load);
    return () => { relist.delete(load); stop(); };
  });
  return createMemo(() => named(list()));
}

// The Chat tab's live Herdr agent for a repo: /api/orch/list picks it (a real Lead first; `terms`, every live terminal or null
// while unknown, tells which have workers), /api/orch/feed is polled
// every ORCH_POLL_MS with an ETag while the page is visible, /api/orch/send types into it. No live one: list stays [].
// A send is optimistic: its bubble shows at once, settles into the echoed feed row, and on a failed send stays with Retry.
const ORCH_BLANK = { loaded: false, list: [], terminal: null, rows: [], status: null, error: null, fed: false, pending: [], note: "" };
export function createOrch(repo, terms) {
  const [s, setS] = createSignal({ ...ORCH_BLANK, repo: null });
  const patch = (p) => setS((o) => ({ ...o, ...(typeof p === "function" ? p(o) : p) }));
  const view = createMemo(() => (s().repo === repo() ? s() : { ...ORCH_BLANK, repo: repo() }));
  const terminal = createMemo(() => view().terminal);
  const raw = createMemo(() => named(view().list)), list = createMemo(() => leadsOf(raw(), terms() ?? [])), known = createMemo(() => terms() !== null);
  let etag = null;

  createEffect(() => [repo(), known()], ([r, ready]) => {
    setS({ ...ORCH_BLANK, repo: r });
    if (!r || !ready) return;
    let dead = false, turn = 0;
    const load = async () => {
      const my = ++turn;
      try {
        const j = await api("/api/orch/list?repo=" + encodeURIComponent(r));
        if (dead || my !== turn) return;
        const list = Array.isArray(j.orchestrators) ? j.orchestrators : [], leads = leadsOf(list, untrack(terms) ?? []);
        setS((o) => {
          if (o.repo !== r) return o;
          const t = pickOrch(leads, o.terminal, localStorage.getItem(orchKey(r)));
          return t === o.terminal ? { ...o, loaded: true, list } : { ...o, ...ORCH_BLANK, repo: r, loaded: true, list, terminal: t };
        });
      } catch { if (!dead) patch((o) => (o.loaded || o.repo !== r ? {} : { loaded: true })); }
    };
    load();
    relist.add(load);
    const stop = every(ORCH_LIST_MS, load);
    return () => { dead = true; relist.delete(load); stop(); };
  });

  const pull = async (t, force = false) => {
    if (!t || (!force && document.hidden)) return;
    try {
      const r = await fetch("/api/orch/feed?terminal=" + encodeURIComponent(t) + "&limit=" + ORCH_FEED_LIMIT, { headers: etag && !force ? { "if-none-match": etag } : {} });
      if (terminal() !== t || r.status === 304) return;
      const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
      if (terminal() !== t) return;
      etag = r.headers.get("etag");
      if (!j.ok) return patch({ error: uiText(j.error || "HTTP " + r.status), fed: true });
      patch((o) => ({ rows: j.rows ?? [], status: j.status ?? o.status, error: null, fed: true, pending: prunePending(o.pending, j.rows ?? []) }));
    } catch (err) { if (terminal() === t) patch({ error: uiText(err.message) }); }
  };
  createEffect(terminal, (t) => {
    etag = null;
    if (!t) return;
    pull(t, true);
    return every(ORCH_POLL_MS, (force) => pull(t, force));
  });

  const mark = (id, p) => patch((o) => ({ pending: o.pending.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
  const fire = async (p) => {
    try {
      await api("/api/orch/send", { terminal: p.terminal, text: p.raw, ...(p.files?.length ? { files: p.files.map((f) => f.path) } : {}) });
      etag = null; pull(p.terminal, true); setTimeout(() => pull(p.terminal, true), 900);
    } catch (err) { if (terminal() === p.terminal) mark(p.id, { failed: true, error: uiText(err.message) }); }
  };
  // files: uploaded pictures ({path, url}); with them the text may be empty. Resolves true at once (optimistic).
  const send = async (text, files = []) => {
    const t = terminal();
    if (!t) return false;
    const p = { ...pendingOf(s().rows, text, Date.now(), files), raw: text, terminal: t };
    patch((o) => ({ pending: [...o.pending, p], note: "" }));
    fire(p);
    return true;
  };
  const retry = (id) => {
    const p = s().pending.find((x) => x.id === id);
    if (!p || !p.failed) return;
    const q = { ...p, failed: false, error: null, at: Date.now() };
    mark(id, { failed: false, error: null, at: q.at });
    fire(q);
  };
  const discard = (id) => patch((o) => ({ pending: o.pending.filter((x) => x.id !== id) }));
  const select = (t) => {
    if (!t || t === terminal() || !view().list.some((o) => o.terminal === t)) return;
    localStorage.setItem(orchKey(repo()), t);
    patch((o) => ({ ...ORCH_BLANK, repo: o.repo, loaded: true, list: o.list, terminal: t }));
  };
  const live = createMemo(() => list().find((o) => o.terminal === terminal()) ?? null);
  return {
    get repo() { return repo(); }, get terminal() { return terminal(); }, get live() { return live(); },
    get loaded() { return view().loaded; }, get list() { return list(); }, get rows() { return view().rows; },
    get status() { return view().status ?? live()?.status ?? null; }, get error() { return view().error; }, get fed() { return view().fed; },
    get pending() { return view().pending; }, get note() { return view().note; },
    send, retry, discard, select, reload: () => pull(terminal(), true),
  };
}

export function createTerminal(id) {
  const [s, setS] = createSignal({ text: "", error: null, loading: false });
  const read = async () => {
    const t = untrack(id);
    if (!t) return;
    setS((o) => ({ ...o, loading: true }));
    try {
      const j = await api("/api/terminal?id=" + encodeURIComponent(t));
      if (untrack(id) === t) setS({ text: j.text || "（屏幕为空）", error: null, loading: false });
    } catch (err) { if (untrack(id) === t) setS((o) => ({ ...o, error: uiText(err.message), loading: false })); }
  };
  createEffect(id, (t) => { setS({ text: "", error: null, loading: Boolean(t) }); read(); });
  return { get text() { return s().text; }, get error() { return s().error; }, get loading() { return s().loading; }, read };
}

export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
  const ok = document.execCommand("copy"); ta.remove();
  return ok ? Promise.resolve() : Promise.reject(new Error("浏览器拒绝了复制"));
}
