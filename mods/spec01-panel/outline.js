import { tr, trn } from "./core/i18n.js";
import { stateDir, firstLine, taskStatus } from "./core/view.js";
import { addChild, ancestors, blank, hasChildren, indexOf, nextSibling, outdent, put, shift, subtreeEnd, threadRefs, toSave, visibleRows } from "./core/outline.js";

export const OUTLINE_BASE = "http://127.0.0.1:4200";
export const OUTLINE_READ_MS = 8000, OUTLINE_REFRESH_MS = 15_000, OUTLINE_RETRY_MS = 3000;
export const SAVE_ARG_MAX = 256 * 1024;
export const outlinesDir = (h) => stateDir(h) + "/outlines";

export function stateChange(paths) {
  const out = { outline: false, snooze: false, feed: false };
  for (const p of paths ?? []) {
    const s = String(p).replaceAll("\\", "/"), name = s.split("/").pop();
    if (/(^|\/)outlines(\/|$)/.test(s)) out.outline = true;
    else if (name === "snooze.json") out.snooze = true;
    else if (!name.endsWith("-shm")) out.feed = true;
  }
  return out;
}
export const isSent = (n) => Boolean(n?.promoted);
export const editable = (n) => Boolean(n) && !n.promoted;
export const liveRoot = (nodes, rootId) => (rootId !== null && indexOf(nodes ?? [], rootId) >= 0 ? rootId : null);
export function breadcrumbs(nodes, rootId, { max = 28 } = {}) {
  const i = rootId === null ? -1 : indexOf(nodes, rootId);
  if (i < 0) return [];
  const label = (n) => { const t = firstLine(n.text) || tr("(untitled)"); return t.length > max ? t.slice(0, max - 1) + "…" : t; };
  return [{ id: null, label: tr("Outline") }, ...[...ancestors(nodes, i), i].map((k) => ({ id: nodes[k].id, label: label(nodes[k]) }))];
}

export function setText(nodes, id, text) {
  const i = indexOf(nodes, id), t = String(text ?? "").replace(/[\r\n]+/g, " ");
  if (i < 0 || nodes[i].promoted || nodes[i].text === t) return null;
  return { nodes: put(nodes, i, { text: t }), focus: null };
}

export function split(nodes, id, caret, freshId, { floor = 0 } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0) return null;
  const n = nodes[i];
  if (n.promoted) return insertAfter(nodes, id, freshId, { floor });
  const at = Math.max(0, Math.min(caret ?? n.text.length, n.text.length));
  if (!n.text && n.depth > floor && nextSibling(nodes, i) < 0 && !hasChildren(nodes, i)) return outdent(nodes, id, { floor });
  if (at === 0 && n.text) {
    const out = [...nodes];
    out.splice(i, 0, blank(freshId, n.depth));
    return { nodes: out, focus: { id, caret: 0 } };
  }
  const head = n.text.slice(0, at), tail = n.text.slice(at), kids = hasChildren(nodes, i) && !n.collapsed;
  const out = put(nodes, i, { text: head });
  out.splice(kids ? i + 1 : subtreeEnd(nodes, i), 0, blank(freshId, kids ? n.depth + 1 : n.depth, { text: tail }));
  return { nodes: out, focus: { id: freshId, caret: 0 } };
}
export function neighbor(nodes, rootId, id, dir) {
  const rows = visibleRows(nodes, rootId).filter((r) => editable(r.node) || r.node.id === id);
  const pos = rows.findIndex((r) => r.node.id === id);
  return pos < 0 ? null : rows[pos + dir]?.node.id ?? null;
}

export function dropEmpty(nodes, id, { rootId = null } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0 || nodes[i].promoted || nodes[i].text || hasChildren(nodes, i)) return null;
  const up = neighbor(nodes, rootId, id, -1), down = up ? null : neighbor(nodes, rootId, id, 1);
  return { nodes: [...nodes.slice(0, i), ...nodes.slice(i + 1)], focus: up ? { id: up, caret: "end" } : down ? { id: down, caret: 0 } : null };
}
export function insertAfter(nodes, id, freshId, { floor = 0 } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0) return null;
  const depth = Math.max(floor, nodes[i].depth), end = subtreeEnd(nodes, i), next = nodes[end];
  if (next && next.depth === depth && editable(next) && next.text === "") return { nodes, focus: { id: next.id, caret: 0 }, same: true };
  const out = [...nodes];
  out.splice(end, 0, blank(freshId, depth));
  return { nodes: out, focus: { id: freshId, caret: 0 } };
}

export function blankEnd(rows) {
  const last = rows.at(-1);
  return last && editable(last.node) && !last.node.text && !last.kids ? last : null;
}
export function appendNode(nodes, rootId, freshId) {
  const end = blankEnd(visibleRows(nodes, rootId));
  if (end) return { nodes, focus: { id: end.node.id, caret: 0 }, same: true };
  if (rootId !== null) return addChild(nodes, rootId, freshId, { last: true });
  return { nodes: [...nodes, blank(freshId, 0)], focus: { id: freshId, caret: 0 } };
}
export function remove(nodes, id, { rootId = null } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0) return null;
  const rows = visibleRows(nodes, rootId), pos = rows.findIndex((r) => r.node.id === id);
  const near = pos < 0 ? null : rows[pos - 1] ?? rows[pos + 1] ?? null;
  const out = [...nodes.slice(0, i), ...nodes.slice(subtreeEnd(nodes, i))];
  const at = i < out.length && i > 0 ? Math.min(out[i].depth, out[i - 1].depth + 1) : 0;
  if (i < out.length && out[i].depth > at) { const e = subtreeEnd(out, i); out.splice(i, e - i, ...shift(out.slice(i, e), at - out[i].depth)); }
  return { nodes: out, focus: near ? { id: near.node.id, caret: "end" } : null };
}
export const queuedCount = (nodes) => (nodes ?? []).filter((n) => n.queued && !n.promoted).length;
export function refChip(id, threads) {
  const t = (threads ?? []).find((x) => x.thread === id);
  const { tone, label } = t ? taskStatus(t) : { tone: "missing", label: tr("Not found") };
  return { thread: id, tone, label, repo: t?.repo ?? null };
}
export const refChips = (text, threads) => threadRefs(text).map((id) => refChip(id, threads));

export function contextCount(nodes, id) {
  const i = indexOf(nodes, id);
  if (i < 0) return "";
  const sub = nodes.slice(i + 1, subtreeEnd(nodes, i)).filter((n) => n.text.trim()).length;
  return tr("1 node") + (sub ? " + " + trn(sub, "{0} sub-item", "{0} sub-items") : "");
}

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function outlineRepo({ scope = null, workspace = null, folder = null, home = null, repos = [] } = {}) {
  if (scope || workspace || !folder) return scope || workspace || repos[0] || null;
  const at = (p) => String(p ?? "").replace(/[\\/]+/g, "/").replace(/\/$/, ""), name = at(folder).split("/").pop();
  return at(folder) !== at(home) && REPO_NAME.test(name) ? name : null;
}
export const fromServer = (nodes) => (nodes ?? []).map((n) => ({ ...blank(n.id, n.depth), ...n, collapsed: Boolean(n.collapsed), queued: n.queued ?? null, promoted: n.promoted ?? null }));
export function curlArgs(path, body = null, { base = OUTLINE_BASE, seconds = Math.floor(OUTLINE_READ_MS / 1000) - 1 } = {}) {
  return ["-sS", "--max-time", String(seconds), "-w", "\n%{http_code}",
    ...(body === null ? [] : ["-H", "content-type: application/json", "--data-binary", JSON.stringify(body)]), base + path];
}
export function readCurl(r) {
  if (!r || r.code !== 0) {
    const down = r?.code === 7 || r?.code === 28 || r?.code == null;
    return { ok: false, down, error: down ? "loomr serve is not reachable" : firstLine(r.stderr || r.stdout) || "curl exit " + r.code };
  }
  const out = String(r.stdout ?? ""), cut = out.lastIndexOf("\n"), status = Number(out.slice(cut + 1)), text = cut < 0 ? "" : out.slice(0, cut);
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (status >= 200 && status < 300 && json?.ok !== false && json) return { ok: true, json };
  return { ok: false, down: false, error: json?.error ?? "HTTP " + (status || "?") };
}
const runCurl = async (exec, path, body, base = OUTLINE_BASE) => {
  try { return readCurl(await exec("curl", curlArgs(path, body, { base }), { timeout: OUTLINE_READ_MS })); }
  catch (e) { return { ok: false, down: true, error: firstLine(e?.message ?? e) || "curl failed" }; }
};

export async function readOutlineVia(exec, bin, repo, { base } = {}) {
  const r = await runCurl(exec, "/api/outline?repo=" + encodeURIComponent(repo), null, base);
  if (r.ok) return { ok: true, nodes: fromServer(r.json.nodes), rev: r.json.rev ?? null, via: "serve" };
  if (!r.down) return { ok: false, error: r.error };
  try {
    const c = await exec(bin, ["outline", "read", "--repo", repo, "--json"], { timeout: OUTLINE_READ_MS });
    if (c?.code !== 0) return { ok: false, error: firstLine(c?.stderr || c?.stdout) || "loomr outline exit " + c?.code };
    const j = JSON.parse(c.stdout);
    return { ok: true, nodes: fromServer(j.nodes), rev: j.rev ?? null, via: "cli" };
  } catch (e) { return { ok: false, error: firstLine(e?.message ?? e) || "loomr outline failed" }; }
}

export async function saveOutlineVia(exec, repo, nodes, { base } = {}) {
  const body = { repo, nodes: toSave(nodes) };
  if (JSON.stringify(body).length > SAVE_ARG_MAX) return { ok: false, error: "outline too large to save from the panel; edit it on the web page" };
  const r = await runCurl(exec, "/api/outline/save", body, base);
  return r.ok ? { ok: true, nodes: fromServer(r.json.nodes), rev: r.json.rev ?? null } : r;
}

export async function promoteVia(exec, { repo, nodeId, targetRepo = null, includeAncestors = true, mode = "now" }, { base } = {}) {
  const r = await runCurl(exec, "/api/outline/promote", { repo, nodeId, targetRepo, includeAncestors, mode }, base);
  return r.ok ? { ok: true, nodes: fromServer(r.json.nodes), node: r.json.node ?? null, delivered: r.json.delivered ?? null, alreadyPromoted: Boolean(r.json.alreadyPromoted) } : r;
}
