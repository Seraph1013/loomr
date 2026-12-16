const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
export const OSC = ["blocked", "working", "done", "idle"];
export const SORTS = ["priority", "space"];
const GLYPH = { blocked: "!", working: "●", done: "✓", idle: "○" };
export const STATE_LABEL = { blocked: "待你处理", done: "已完成", working: "进行中", idle: "空闲" };
const STATE_ORDER = ["blocked", "done", "working", "idle"];

export function oscStatus(raw, extra = null) {
  if (extra?.blocked || extra?.attention) return "blocked";
  const norm = String(typeof raw === "string" ? raw : (raw?.status ?? raw?.report?.status ?? "")).trim().toLowerCase();
  if (!norm) return "idle";
  if (/^(error|blocked|needs_|awaiting_|attention)/.test(norm)) return "blocked";
  if (/^(working|running|busy)/.test(norm)) return "working";
  if (/^(done|finished|complete)/.test(norm)) return "done";
  return OSC.includes(norm) ? norm : "idle";
}
const top = (list) => list.reduce((a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a), null);

export const spaceRows = (spaces = []) => spaces.map((s) => ({ id: s.id, name: s.name, active: Boolean(s.active), status: s.status ?? "idle", tabs: s.tabs?.length ?? 0, where: s.machine ?? null }));

export function liveTree({ agents = [], terminals = [] }) {
  const listed = new Map(agents.map((a) => [a.address, a.status]));
  const families = Map.groupBy(terminals.filter((k) => k.parent && k.state === "live"), (k) => k.parent);
  const kName = (k) => k.name || k.template || k.program?.name || k.address;
  const kStatus = (k) => oscStatus(listed.get(k.address) ?? k.status ?? k.report?.status, k);
  const grow = (address, name, status, pane, seen) => {
    const next = new Set(seen); next.add(address);
    const children = seen.has(address) ? [] : (families.get(address) ?? []).map((k) => grow(k.address, kName(k), kStatus(k), null, next));
    const forced = children.some((c) => c.needs);
    return { address, name, status, pane, agent: listed.has(address), children, forced, needs: status === "blocked" || forced, rollup: top([status, ...children.map((c) => c.rollup)]) };
  };
  const trees = agents.map((a) => ({ ...grow(a.address, a.pane_name || a.title || a.program?.name || a.address, oscStatus(a.status ?? a.report?.status, a), a.pane, new Set()), pinned: Boolean(a.pinned), space_name: a.space_name ?? null }));
  const nested = new Set(), shown = new Set();
  const mark = (set) => { const f = (n) => { for (const c of n.children) { set.add(c.address); f(c); } }; return f; };
  trees.forEach(mark(nested));
  const roots = trees.filter((t) => !nested.has(t.address));
  const collect = (n) => { shown.add(n.address); n.children.forEach(collect); };
  roots.forEach(collect);
  for (const k of terminals) {
    if (k.state !== "live" || shown.has(k.address)) continue;
    const root = grow(k.address, kName(k), kStatus(k), null, new Set());
    collect(root);
    roots.push({ ...root, pinned: false, space_name: null });
  }
  return roots;
}

export function treeRows(roots, folded = new Set()) {
  const walk = (node, lines, lead) => {
    const open = node.children.length > 0 && (node.forced || !folded.has(node.address)), last = node.children.length - 1;
    return [{ node, lines, open }, ...(open ? node.children.flatMap((c, i) => walk(c, [...lead, i === last ? "└" : "├"], [...lead, i === last ? "" : "│"])) : [])];
  };
  return roots.flatMap((root) => walk(root, [], []));
}

export function oscCounts(roots) {
  const counts = Object.fromEntries(OSC.map((s) => [s, 0]));
  const walk = (n) => { counts[n.status]++; n.children.forEach(walk); };
  roots.forEach(walk);
  return counts;
}
export const oscReadout = (counts) => OSC.map((s) => `${counts[s]} ${GLYPH[s]}`).join(" · ");
export const focusCommand = (n) => (n.pane ? ["pane.focus", { pane: n.pane }] : n.agent ? ["agent.focus", { terminal: n.address }] : ["terminal.peek", { terminal: n.address }]);

export function trackStatus(changed, roots, now) {
  const next = { ...changed };
  for (const r of roots) if (next[r.address]?.s !== r.status) next[r.address] = { s: r.status, at: now };
  return next;
}

export function orderRoots(roots, { sort = "priority", changed = {} } = {}) {
  const priority = sort !== "space", at = (r) => changed[r.address]?.at ?? 0;
  const byPriority = (a, b) => (RANK[b.rollup] ?? 0) - (RANK[a.rollup] ?? 0) || at(b) - at(a) || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
  const pinned = roots.filter((r) => r.pinned), rest = roots.filter((r) => !r.pinned), groups = [];
  if (pinned.length) groups.push({ id: "pinned", label: "已置顶", roots: priority ? [...pinned].sort(byPriority) : pinned });
  if (!priority) {
    const bySpace = new Map();
    for (const r of rest) { const l = r.space_name || "无工作区"; (bySpace.get(l) ?? bySpace.set(l, []).get(l)).push(r); }
    for (const [label, list] of bySpace) groups.push({ id: `space-${label}`, label, roots: list });
    return groups;
  }
  const sorted = [...rest].sort(byPriority);
  for (const state of STATE_ORDER) {
    const list = sorted.filter((r) => r.rollup === state);
    if (list.length) groups.push({ id: `status-${state}`, label: STATE_LABEL[state], roots: list, state });
  }
  return groups;
}

export const spaceMenu = (id) => [
  { label: "重命名", run: ["space.rename", { id }] },
  { label: "新建标签页", run: ["tab.new", { space: id }] },
  { label: "新建工作区", run: ["space.new", {}] },
  { label: "关闭", run: ["space.close", { id }], separated: true },
];
export function processMenu(node, { root = false, pinned = false, open = true } = {}) {
  const items = [{ label: "聚焦", run: focusCommand(node) }];
  if (root) items.push({ label: pinned ? "取消置顶" : "置顶", run: ["terminal.pin", { terminal: node.address, pinned: !pinned }] });
  if (node.pane) items.push({ label: "重命名", run: ["pane.rename", { pane: node.pane }] });
  if (node.children.length > 0 && !node.forced) items.push({ label: open ? "折叠" : "展开", fold: node.address });
  items.push({ label: "中断", run: ["terminal.send_key", { keys: "ctrl-c", terminal: node.address }], separated: true }, { label: "关闭", run: ["terminal.kill", { terminal: node.address }] });
  return items;
}
