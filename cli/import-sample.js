import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { makeEvent, readEvents, reduceThreads, DEFAULT_FILE } from "./feed.js";

export const SAMPLE_SIZE = 25;
const FENCE = /^```json#([a-z]+)-([a-z-]+)@\d+\n([\s\S]*?)\n```/;
const TERMINAL = /^t[0-9a-z]+$/, AGENT = /(^|[:+])(cc|agy|cx)-[0-9a-z]/, MIRROR = /^(github:|board:client$)/;
// Prefixes the board writes in Chinese, \u-escaped. SYSTEM_PREFIXES: stalled. TEXT_KINDS: report blocked, stuck, done, acceptance, root cause, progress, next step, dispatch brief, stalled.
const SYSTEM_PREFIXES = ["retire:", "\u505c\u6ede\uff1a", "closed by "];
const TEXT_KINDS = [["\u56de\u62a5\uff1a\u963b\u585e", "blocked"], ["\u5361\u70b9\uff1a", "blocked"], ["\u5df2\u5b8c\u6210\uff1a", "evidence"], ["\u9a8c\u6536", "evidence"], ["\u6839\u56e0", "evidence"], ["\u8fdb\u5c55\uff1a", "progress"], ["\u4e0b\u4e00\u6b65\uff1a", "progress"], ["\u6d3e\u53d1 brief\uff1a", "progress"], ["retire:", "progress"], ["\u505c\u6ede\uff1a", "progress"]];
const ts = (v) => new Date(typeof v === "number" ? v : Date.parse(v)).toISOString();
const repoOfRef = (ref, fb) => /^(?:file:\/\/)?\/.*\/([^/@]+)@([0-9a-f]{7,40})$/.exec(ref)?.[1] ?? /github\.com\/[^/]+\/([^/]+)\//.exec(ref)?.[1] ?? fb;

function convertReply(reply, ctx) {
  const m = FENCE.exec(reply.text ?? ""), fence = m ? { kind: m[2], payload: JSON.parse(m[3]) } : null;
  const profile = reply.by?.profile || null;
  const base = { id: "b" + reply.id, ts: ts(reply.createdAt), thread: ctx.key, repo: ctx.repo, author: profile || reply.by?.principal || "unknown" };
  const agentRole = (profile && ctx.dispatchers.has(profile)) || (reply.text ?? "").startsWith("\u7f16\u6392\u8005" /* orchestrator */) ? "orchestrator" : ctx.dispatched || ctx.claimants.size ? "worker" : "orchestrator";
  const roleTerminal = (role) => (role === "orchestrator" ? ctx.orchestratorTerminal : role === "worker" ? ctx.terminal : null);
  if (fence) {
    const p = fence.payload;
    if (fence.kind === "dispatch") {
      const terminal = TERMINAL.test(p.terminal ?? "") ? p.terminal : null, orchestratorTerminal = TERMINAL.test(p.orchestrator ?? "") ? p.orchestrator : null;
      if (profile) ctx.dispatchers.add(profile);
      Object.assign(ctx, { dispatched: true, terminal, orchestratorTerminal });
      return { ...base, role: "orchestrator", kind: "dispatch", terminal: orchestratorTerminal, assignee: { worker: p.worker, terminal }, body: p.accept ?? null };
    }
    if (fence.kind === "decision") {
      const role = p.by === "user" ? "human" : agentRole;
      return { ...base, role, kind: "decision", terminal: roleTerminal(role), body: [p.question, "→ " + p.verdict, ...(p.rejected ?? []).map((r) => "✗ " + r)].filter(Boolean).join("\n") };
    }
    if (fence.kind === "ask") return { ...base, role: agentRole, kind: "blocked", blocked_kind: "awaiting_approval", terminal: roleTerminal(agentRole), body: [p.decision, ...(p.options ?? []).map((o, i) => `${i + 1}. ${o.choice} (${o.tradeoff}, ${o.door})`), p.recommendation && "Recommended: " + p.recommendation].filter(Boolean).join("\n") };
    if (fence.kind === "link") return { ...base, repo: repoOfRef(p.ref, ctx.repo), role: agentRole, kind: "evidence", terminal: roleTerminal(agentRole), body: null, evidence: { cmd: null, exit: null, head: p.kind === "commit" ? /([0-9a-f]{7,40})$/.exec(p.ref)?.[1] ?? null : null, summary: p.kind + " " + p.ref } };
    if (fence.kind === "resolve" || fence.kind === "web-answer") return { ...base, role: "human", kind: "reply", body: p.words ?? JSON.stringify(p) };
    return { ...base, role: agentRole, kind: "reply", terminal: roleTerminal(agentRole), body: JSON.stringify(p) };
  }
  const text = reply.text ?? "", role = SYSTEM_PREFIXES.some((p) => text.startsWith(p)) || MIRROR.test(reply.by?.actor ?? "") ? "system" : agentRole;
  const kind = TEXT_KINDS.find(([prefix]) => text.startsWith(prefix))?.[1] ?? "reply";
  return { ...base, role, kind, terminal: roleTerminal(role), blocked_kind: kind === "blocked" ? "needs_input" : null, body: text };
}

function convertTaskEvent(row, ctx) {
  const p = row.payload, who = p.by?.profile || p.by?.actor || "unknown";
  const role = ctx.dispatchers.has(who) ? "orchestrator" : MIRROR.test(who) ? "system" : AGENT.test(who) ? "worker" : "human";
  const base = { id: "a" + row.idx, ts: ts(row.created_at), thread: ctx.key, repo: ctx.repo, author: who, role, terminal: role === "worker" ? ctx.terminal : null };
  if (row.event_type === "task.claimed") { ctx.claimants.add(who); return null; }
  if (row.event_type === "task.blocked") return { ...base, kind: "blocked", blocked_kind: p.kind, body: p.reason ?? null };
  if (row.event_type === "task.unblocked") return { ...base, kind: "reply", body: "unblocked" };
  if (row.event_type === "task.completed") return { ...base, kind: "decision", body: ["Completed", p.result].filter(Boolean).join(": ") };
  if (row.event_type === "task.canceled") return { ...base, kind: "decision", body: ["Canceled", p.reason].filter(Boolean).join(": ") };
  return null;
}

export function convertBoard({ tickets, replies, taskEvents, keysById, verify }) {
  const events = [];
  for (const ticket of tickets) {
    const ctx = { key: ticket.labels?.key ?? "T" + ticket.id, repo: ticket.channel, dispatchers: new Set(), claimants: new Set(), dispatched: false, terminal: null, orchestratorTerminal: null };
    const own = [{
      id: "b" + ticket.id, ts: ts(ticket.createdAt), thread: ctx.key, repo: ctx.repo,
      role: ticket.task?.owner === "board:client" ? "system" : "orchestrator", kind: "intent",
      author: ticket.by?.profile || ticket.by?.principal || "unknown",
      title: (ticket.text ?? "").split("\n")[0].replace(/^#+\s*/, "").trim(),
      body: ticket.text.split("\n").slice(1).join("\n").trim() || null,
      parent_thread: ticket.labels?.parent ?? null,
      needs: (ticket.task?.needs ?? []).map((id) => keysById.get(id) ?? "T" + id),
    }];
    const timeline = [
      ...replies.filter((r) => r.re === ticket.id).map((r) => ({ at: Date.parse(r.createdAt), order: r.id, reply: r })),
      ...taskEvents.filter((e) => e.payload.id === ticket.id).map((e) => ({ at: e.created_at, order: e.idx, task: e })),
    ].sort((a, b) => a.at - b.at || a.order - b.order);
    for (const item of timeline) {
      const ev = item.reply ? convertReply(item.reply, ctx) : convertTaskEvent(item.task, ctx);
      if (!ev) continue;
      const last = own.at(-1);
      if (ev.kind === "blocked" && last.kind === "blocked" && last.blocked_kind === ev.blocked_kind) {
        if (last.id.startsWith("a") && ev.id.startsWith("b")) own[own.length - 1] = ev;
        continue;
      }
      own.push(ev);
    }
    events.push(...own);
  }
  if (verify) events.push(verify);
  return events.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0)).map((e) => makeEvent(e));
}

export function readBoard(path, size = SAMPLE_SIZE) {
  const db = new Database(path, { readonly: true });
  const sql = (q) => db.query(q).all();
  const tickets = sql("select data from board_messages where re is null and deleted = 0 and json_extract(data, '$.task') is not null order by id desc limit " + size).map((r) => JSON.parse(r.data));
  const ids = tickets.map((t) => t.id).join(",");
  const replies = sql(`select data from board_messages where deleted = 0 and re in (${ids}) order by id`).map((r) => JSON.parse(r.data));
  const taskEvents = sql(`select idx, event_type, created_at, payload from a2_events where event_type in ('task.claimed','task.blocked','task.unblocked','task.completed','task.canceled') and json_extract(payload, '$.id') in (${ids}) order by idx`).map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
  const needed = [...new Set(tickets.flatMap((t) => t.task?.needs ?? []))];
  const keysById = new Map(needed.length ? sql(`select json_extract(data, '$.id') as id, json_extract(data, '$.labels.key') as key from board_messages where json_extract(data, '$.id') in (${needed.join(",")})`).map((r) => [r.id, r.key ?? "T" + r.id]) : []);
  return { tickets, replies, taskEvents, keysById };
}

export function verifyFromState(path) {
  const [repo, r] = Object.entries(JSON.parse(readFileSync(path, "utf8"))).sort((a, b) => b[1].at - a[1].at)[0];
  return { id: "v" + r.at.toString(36), ts: ts(r.at), thread: null, repo, role: "system", kind: "verify", author: "spec01-rail", terminal: null, body: r.tail ?? null, evidence: { cmd: r.summary, exit: r.code, head: r.head, summary: r.ok ? "PASS" : "FAIL" } };
}

if (import.meta.main) {
  const out = process.env.FEED_FILE || DEFAULT_FILE;
  const events = convertBoard({ ...readBoard(homedir() + "/.nawaban/board/local.db"), verify: verifyFromState(import.meta.dir + "/../.state/verify.json") });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out + ".tmp", events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  renameSync(out + ".tmp", out);
  const threads = reduceThreads(await readEvents(out));
  process.stdout.write(`wrote ${events.length} events, ${threads.length} threads → ${out}\n`);
}
