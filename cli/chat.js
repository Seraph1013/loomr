import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homeOf } from "./db.js";

export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const ROLE = (repo) => `You are the Loomr lead. You do not edit repo code: split work into threads, dispatch workers with loomr, accept on evidence; the lead skill is the protocol. For user-facing, data, or live-system changes where green tests do not prove live correctness, pass --setpoint "<what must hold live>" (and optional --observe-window) on loomr post; after verify, the thread waits in OBSERVING until closed via loomr observe ok|drift <T> --head <sha>. The L0 brief in a <context> block is a map, not a task: answer the user's message first, in their language. This session is the Loomr lead for repo ${repo}.`;

export const AGENTS = {
  claude: {
    system: true,
    argv: (sid, sys) => ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "bypassPermissions", "--model", "opus", ...(sys ? ["--append-system-prompt", sys] : []), ...(sid ? ["--resume", sid] : [])],
    input: (text) => ({ type: "user", message: { role: "user", content: text } }),
    read: (o) => ({
      session: o.session_id ?? null,
      delta: o.type === "stream_event" && o.event?.type === "content_block_delta" && o.event.delta?.type === "text_delta" ? o.event.delta.text : null,
      next: o.type === "stream_event" && o.event?.type === "message_start",
      done: o.type === "result" ? { text: typeof o.result === "string" ? o.result : "", error: o.is_error ? o.result || o.subtype || "error" : null } : null,
    }),
  },
  agy: {
    argv: (sid) => ["agy", "--input-format", "stream-json", "--output-format", "stream-json", "--dangerously-skip-permissions", ...(sid ? ["--resume", sid] : []), "-p="],
    input: (text) => ({ event: "user", message: { content: text } }),
    read: (o) => ({
      session: o.conversation_id ?? o.step_update?.conversation_id ?? o.result?.conversation_id ?? null,
      delta: o.event === "step_update" && o.step_update?.step_type === "agent_response" ? o.step_update.text_delta ?? null : null,
      done: o.event === "result" ? { text: o.result?.response ?? "", error: o.result?.status === "SUCCESS" ? null : o.result?.error || o.result?.status || "error" } : null,
    }),
  },
};

export function spawnAgent(argv, { cwd, env }) {
  const p = Bun.spawn(argv, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  return { write: (s) => { p.stdin.write(s); p.stdin.flush(); }, stdout: p.stdout, stderr: p.stderr, exited: p.exited, kill: () => p.kill() };
}

async function* linesOf(stream) {
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += dec.decode(chunk, { stream: true });
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) yield buf.slice(0, i);
  }
  if (buf) yield buf;
}

export const defaultCwd = (env) => (repo) => (existsSync(homeOf(env) + "/" + repo) ? homeOf(env) + "/" + repo : homeOf(env));

export function chatHub({ dir, env = process.env, spawn = spawnAgent, brief = async () => "", cwdOf = defaultCwd(env) }) {
  const sessions = new Map(), live = new Map(), subs = new Map();
  let cursor = null;
  const metaPath = (r) => `${dir}/${r}.meta.json`, logPath = (r) => `${dir}/${r}.jsonl`;
  const check = (r) => { if (!REPO_RE.test(String(r ?? ""))) throw new Error("bad repo: " + r); };
  const readMeta = (r) => { try { return JSON.parse(readFileSync(metaPath(r), "utf8")); } catch { return {}; } };
  const writeMeta = (r, m) => { mkdirSync(dir, { recursive: true }); writeFileSync(metaPath(r), JSON.stringify(m) + "\n"); };
  const emit = (r, msg) => { for (const fn of subs.get(r) ?? []) fn(msg); };
  const record = (r, role, text) => {
    const m = { ts: new Date().toISOString(), role, text };
    mkdirSync(dir, { recursive: true });
    appendFileSync(logPath(r), JSON.stringify(m) + "\n");
    emit(r, { type: role, ...m });
  };
  const pump = (s) => {
    if (s.turn || !s.queue.length || s.dead) return;
    s.turn = { ...s.queue.shift(), text: "" };
    const input = s.warm ? `<context>\n${s.warm}\n</context>\n\n${s.turn.input}` : s.turn.input;
    s.warm = "";
    s.proc.write(JSON.stringify(AGENTS[s.agent].input(input)) + "\n");
  };
  const handle = (s, line) => {
    let o;
    try { o = JSON.parse(line); } catch { return; }
    const r = AGENTS[s.agent].read(o);
    if (r.session && r.session !== s.sid) { s.sid = r.session; writeMeta(s.repo, { agent: s.agent, session_id: s.sid }); }
    const delta = r.next && s.turn?.text ? "\n\n" : r.delta;
    if (delta && s.turn?.origin === "human") { s.turn.text += delta; emit(s.repo, { type: "delta", text: delta }); }
    if (r.done) {
      const t = s.turn;
      s.turn = null;
      if (t?.origin === "human") r.done.error ? emit(s.repo, { type: "error", text: String(r.done.error) }) : record(s.repo, "assistant", r.done.text || t.text);
      pump(s);
    }
  };
  async function start(repo) {
    const meta = readMeta(repo), agent = AGENTS[meta.agent] ? meta.agent : "claude";
    const s = { repo, agent, sid: meta.session_id ?? null, queue: [], turn: null, dead: false };
    const role = ROLE(repo), l0 = String((await brief(repo).catch(() => "")) ?? "").trim(), system = AGENTS[agent].system;
    s.warm = system ? l0 : [role, l0].filter(Boolean).join("\n\n");
    s.proc = spawn(AGENTS[agent].argv(s.sid, system ? role : null), { cwd: cwdOf(repo), env: { ...env } });
    live.set(repo, s);
    let err = "";
    const out = (async () => { for await (const l of linesOf(s.proc.stdout)) handle(s, l); })().catch(() => {});
    const errs = (async () => { for await (const l of linesOf(s.proc.stderr ?? [])) err = (err + l + "\n").slice(-500); })().catch(() => {});
    Promise.all([s.proc.exited, out, errs]).then(([code]) => {
      const killed = s.dead;
      s.dead = true;
      if (sessions.get(repo) === s.ready) sessions.delete(repo);
      if (live.get(repo) === s) live.delete(repo);
      if (!killed && (s.turn?.origin === "human" || s.queue.some((q) => q.origin === "human"))) emit(repo, { type: "error", text: agent + " exited " + code + (err.trim() ? " · " + err.trim() : "") });
    });
    return s;
  }
  const ensure = (repo) => {
    if (!sessions.has(repo)) {
      const ready = start(repo).then((s) => { s.ready = ready; return s; });
      ready.catch(() => sessions.delete(repo));
      sessions.set(repo, ready);
    }
    return sessions.get(repo);
  };
  const enqueue = async (repo, origin, input) => { const s = await ensure(repo); s.queue.push({ origin, input }); pump(s); };
  const killSession = async (p) => { const s = await p?.catch(() => null); if (s) { s.dead = true; s.proc.kill(); } };

  return {
    async send(repo, text) {
      check(repo); record(repo, "human", text);
      try { await enqueue(repo, "human", text); } catch (err) { emit(repo, { type: "error", text: String(err?.message ?? err) }); throw err; }
    },
    async ipc(repo, text) { check(repo); await enqueue(repo, "ipc", text); },
    running: (repo) => sessions.has(repo),
    history(repo) {
      check(repo);
      const meta = readMeta(repo);
      let messages = [];
      try { messages = readFileSync(logPath(repo), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch {}
      const s = live.get(repo);
      const busy = Boolean(s && !s.dead && (s.turn?.origin === "human" || s.queue.some((q) => q.origin === "human")));
      return { repo, agent: AGENTS[meta.agent] ? meta.agent : "claude", session_id: meta.session_id ?? null, running: sessions.has(repo), busy, draft: busy && s.turn?.origin === "human" ? s.turn.text : "", messages };
    },
    async reset(repo, agent) {
      check(repo);
      if (agent !== undefined && !AGENTS[agent]) throw new Error("agent must be " + Object.keys(AGENTS).join("|"));
      const old = sessions.get(repo);
      sessions.delete(repo);
      await killSession(old);
      rmSync(logPath(repo), { force: true });
      writeMeta(repo, { agent: agent ?? readMeta(repo).agent ?? "claude" });
      emit(repo, { type: "reset" });
    },
    subscribe(repo, fn) {
      if (!subs.has(repo)) subs.set(repo, new Set());
      subs.get(repo).add(fn);
      return () => subs.get(repo)?.delete(fn);
    },
    watch(events) {
      const fresh = cursor === null ? [] : events.slice(cursor);
      cursor = events.length;
      for (const e of fresh) {
        if (e.kind !== "evidence" || !sessions.has(e.repo)) continue;
        const ev = e.evidence ?? {};
        enqueue(e.repo, "ipc", `[loomr evidence] ${e.thread} · ${e.author ?? "?"}@${e.terminal ?? "?"} · ` + [ev.summary, ev.cmd && "$ " + ev.cmd, ev.exit != null && "exit " + ev.exit, ev.head && "@" + ev.head, ev.url].filter(Boolean).join(" · ") + (e.body ? "\n" + e.body : "")).catch(() => {});
      }
    },
    async close() {
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.all(all.map(killSession));
    },
  };
}
