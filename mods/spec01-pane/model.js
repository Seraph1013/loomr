export const PANE = Object.freeze({ bg: "#141412", rule: "#262624", ink: "#f4f4f1", silk: "#8a8a84", key: "#1c1c1b", off: "#3a3a37" });
export const ledOf = (status, P = PANE) => ({ working: "#22a06b", blocked: "#b83b24", done: P.ink, idle: P.silk })[status] ?? P.off;
export const silkPath = (cwd, home) => (!cwd ? "" : cwd === home ? "~" : home && cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd);
export const headerModel = (p, home, P = PANE) => ({
  pane: p.pane, id: p.terminal ?? p.mod ?? p.pane, led: ledOf(p.status, P),
  path: silkPath(p.cwd, home), branch: p.branch ?? null, zoomed: Boolean(p.zoomed), focused: Boolean(p.focused),
});
export const paneKeys = (m) => [
  { label: "分屏", command: "pane.split", args: { direction: "right", pane: m.pane }, lit: false },
  { label: "缩放", command: "pane.zoom", args: { pane: m.pane }, lit: m.zoomed },
  { label: "关闭", command: "pane.close", args: { pane: m.pane }, lit: false },
];
