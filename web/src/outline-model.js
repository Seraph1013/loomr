import { tr } from "../../core/i18n.js";
import { addChild, blank, hasChildren, indexOf, nextSibling, outdent, put, shift, subtreeEnd, visibleRows } from "../../core/outline.js";

export const isSent = (nodes, id) => Boolean(nodes[indexOf(nodes, id)]?.promoted);
export function setText(nodes, id, text) {
  const i = indexOf(nodes, id);
  if (i < 0 || nodes[i].promoted || nodes[i].text === text) return null;
  return { nodes: put(nodes, i, { text }), focus: null };
}

export function split(nodes, id, caret, freshId, { floor = 0 } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0) return null;
  const n = nodes[i];
  if (n.promoted) {
    const out = [...nodes];
    out.splice(subtreeEnd(nodes, i), 0, blank(freshId, n.depth));
    return { nodes: out, focus: { id: freshId, caret: 0 } };
  }
  const at = Math.max(0, Math.min(caret ?? n.text.length, n.text.length));
  if (!n.text && n.depth > floor && nextSibling(nodes, i) < 0 && !hasChildren(nodes, i)) return outdent(nodes, id, { floor });
  if (at === 0 && n.text) {
    const out = [...nodes];
    out.splice(i, 0, blank(freshId, n.depth));
    return { nodes: out, focus: { id, caret: 0 } };
  }
  const head = n.text.slice(0, at), tail = n.text.slice(at), kids = hasChildren(nodes, i) && !n.collapsed;
  const out = put(nodes, i, { text: head });
  const where = kids ? i + 1 : subtreeEnd(nodes, i);
  out.splice(where, 0, blank(freshId, kids ? n.depth + 1 : n.depth, { text: tail }));
  return { nodes: out, focus: { id: freshId, caret: 0 } };
}
export function merge(nodes, id, { rootId = null } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0 || nodes[i].promoted) return null;
  const n = nodes[i];
  const rows = visibleRows(nodes, rootId), pos = rows.findIndex((r) => r.node.id === id);
  if (pos <= 0) return null;
  const prev = rows[pos - 1].node, p = indexOf(nodes, prev.id);
  if (prev.promoted) return !n.text && !hasChildren(nodes, i) ? { nodes: [...nodes.slice(0, i), ...nodes.slice(i + 1)], focus: { id: prev.id, caret: "end" } } : null;
  const end = subtreeEnd(nodes, i), kids = nodes.slice(i + 1, end);
  const out = put(nodes, p, { text: prev.text + n.text });
  out.splice(i, end - i);
  const above = out[i - 1].depth, lift = kids.length ? Math.max(0, kids[0].depth - (above + 1)) : 0;
  out.splice(i, 0, ...shift(kids, -lift));
  return { nodes: out, focus: { id: prev.id, caret: prev.text.length } };
}
export function appendNode(nodes, rootId, freshId) {
  const rows = visibleRows(nodes, rootId), lastRow = rows.at(-1);
  if (lastRow && lastRow.depth === 0 && !lastRow.node.text && !lastRow.kids && !lastRow.node.promoted) return { nodes, focus: { id: lastRow.node.id, caret: 0 }, same: true };
  if (rootId !== null) return addChild(nodes, rootId, freshId, { last: true });
  return { nodes: [...nodes, blank(freshId, 0)], focus: { id: freshId, caret: 0 } };
}
export function remove(nodes, id, { rootId = null } = {}) {
  const i = indexOf(nodes, id);
  if (i < 0) return null;
  const rows = visibleRows(nodes, rootId), pos = rows.findIndex((r) => r.node.id === id);
  const near = rows[pos - 1] ?? rows[pos + 1] ?? null;
  const out = [...nodes.slice(0, i), ...nodes.slice(subtreeEnd(nodes, i))];
  const at = i < out.length && i > 0 ? Math.min(out[i].depth, out[i - 1].depth + 1) : 0;
  if (i < out.length && out[i].depth > at) { const e = subtreeEnd(out, i); out.splice(i, e - i, ...shift(out.slice(i, e), at - out[i].depth)); }
  return { nodes: out, focus: near && near.node.id !== id ? { id: near.node.id, caret: "end" } : null };
}

const FENCE_RE = /^(\x60{3,}|~{3,})/;
export function parsePaste(text) {
  const items = [], stack = [];
  let fence = null;
  const level = (indent) => { while (stack.length && stack.at(-1) >= indent) stack.pop(); const d = stack.length; stack.push(indent); return d; };
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      fence.lines.push(line.slice(Math.min(fence.indent, /^[ \t]*/.exec(line)[0].length)));
      if (line.trim().startsWith(fence.mark) && line.trim().replace(/[\x60~]/g, "") === "" && fence.lines.length > 1) { items.push({ text: fence.lines.join("\n"), depth: fence.depth }); fence = null; }
      continue;
    }
    if (!line.trim()) continue;
    const lead = /^[ \t]*/.exec(line)[0], indent = lead.replace(/\t/g, "  ").length;
    let rest = line.slice(lead.length).trimEnd();
    const f = FENCE_RE.exec(rest);
    if (f) { fence = { mark: f[1], indent: lead.length, depth: level(indent), lines: [rest] }; continue; }
    const depth = level(indent);
    const bullet = /^(?:[-*+]|\d{1,3}[.)])\s+/.exec(rest);
    if (bullet) rest = rest.slice(bullet[0].length);
    items.push({ text: rest.trim(), depth });
  }
  if (fence) items.push({ text: fence.lines.join("\n"), depth: fence.depth });
  let prev = -1;
  return items.map((it) => { const depth = Math.min(it.depth, prev + 1); prev = depth; return { ...it, depth }; });
}
export const isMultiPaste = (items) => items.length > 1 || (items.length === 1 && items[0].text.includes("\n"));

export function insertPaste(nodes, id, from, to, items, makeId) {
  const i = indexOf(nodes, id);
  if (i < 0 || nodes[i].promoted || !items.length) return null;
  const n = nodes[i], head = n.text.slice(0, from), tail = n.text.slice(to);
  const [first, ...more] = items;
  const self = { ...n, text: head + first.text };
  if (!more.length) return { nodes: put(nodes, i, { text: self.text + tail }), focus: { id, caret: self.text.length } };
  const fresh = more.map((it) => blank(makeId(), n.depth + it.depth, { text: it.text }));
  const last = fresh.at(-1), caret = last.text.length;
  fresh[fresh.length - 1] = { ...last, text: last.text + tail };
  const end = subtreeEnd(nodes, i);
  return { nodes: [...nodes.slice(0, i), self, ...nodes.slice(i + 1, end), ...fresh, ...nodes.slice(end)], focus: { id: last.id, caret } };
}

export function contextCount(nodes, id) {
  const i = indexOf(nodes, id);
  if (i < 0) return { sub: 0, label: "" };
  const sub = nodes.slice(i + 1, subtreeEnd(nodes, i)).filter((n) => n.text.trim()).length;
  return { sub, label: tr("1 node") + (sub ? " + " + sub + " sub-item" + (sub === 1 ? "" : "s") : "") };
}
export const queuedCount = (nodes) => nodes.filter((n) => n.queued && !n.promoted).length;
const fill = (n) => ({ ...blank(n.id, n.depth), ...n, collapsed: Boolean(n.collapsed), queued: n.queued ?? null, promoted: n.promoted ?? null });
export const fromServer = (nodes) => (nodes ?? []).map(fill);
