// Fake "herdr" module. Tests set the live data in `fake` and read what the mod asked for in `log`.
const defaultWindow = () => ({ platform: "macos", titlebar: "none", buttons: false, maximized: false, fullscreen: false, active: true, visible: true });
export const fake = { places: {}, props: {}, spaces: [], agents: [], panes: [], terminals: [], focused: null, shared: {}, home: "/home/test", appHome: "/home/test/.config/herdr-app", exec: null,
  layout: null, window: defaultWindow(), settings: { zoom: 1 }, fonts: ["Microsoft YaHei", "Noto Sans SC", "PingFang SC", "Segoe UI", "Maple Mono NF CN", "JetBrains Mono", "Cascadia Mono", "Consolas", "Menlo"], readText: null, writeText: null, pickFiles: null };
export const log = { run: [], exec: [], notify: [], shared: [], overlays: [], shown: [], order: [], writes: [], pickFiles: [] };
export function reset() {
  for (const k of Object.keys(fake)) delete fake[k];
  Object.assign(fake, { places: {}, props: {}, spaces: [], agents: [], panes: [], terminals: [], focused: null, shared: {},
    home: "/home/test", appHome: "/home/test/.config/herdr-app", exec: null, layout: null, readText: null, writeText: null, settings: { zoom: 1 }, fonts: ["Microsoft YaHei", "Noto Sans SC", "PingFang SC", "Segoe UI", "Maple Mono NF CN", "JetBrains Mono", "Cascadia Mono", "Consolas", "Menlo"], window: defaultWindow(), pickFiles: null });
  for (const k of Object.keys(log)) log[k] = [];
  globalThis.__loomrForgetBin?.();
  globalThis.__loomrFlockbookForgetBin?.();
  globalThis.__loomrForgetSidecar?.();
  globalThis.__loomrForgetResources?.();
}
export const theme = () => new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `#${k}` : undefined) });
export const spaces = () => fake.spaces;
export const agents = () => fake.agents;
export const panes = () => fake.panes;
export const terminals = () => fake.terminals;
export const checking = () => false;
export const focused = () => fake.focused;
export const home = () => fake.home;
export const appHome = () => fake.appHome;
export const props = () => fake.props ?? {};
export const shared = (k) => fake.shared[k];
export const setShared = (k, v) => { fake.shared[k] = v; log.shared.push([k, v]); return null; };
export const run = (name, args) => { log.run.push([name, args]); return null; };
export const notify = (n) => { log.notify.push(n); return null; };
export const setAgentOrder = (list) => { log.order = list; return null; };
export const layout = () => fake.layout;
export const window = () => fake.window;
export const settings = () => fake.settings;
export const fonts = () => fake.fonts ?? [];
export const nextCommand = () => new Promise(() => {});
export const watchFolder = () => new Promise(() => {});
export const exec = async (cmd, args = [], opts) => {
  log.exec.push([cmd, args, opts]);
  return fake.exec ? fake.exec(cmd, args, opts) : { code: 127, stdout: "", stderr: "no exec in tests" };
};
export const hc = (args) => exec("hc", args);
export const readTextFile = async (p) => (fake.readText ? fake.readText(p) : null);
// Records each write; fake.writeText may reject it (a stale snapshot) or keep it for readText.
export const writeTextFile = async (p, text, expected) => { log.writes.push([p, text, expected]); return fake.writeText ? fake.writeText(p, text, expected) : null; };
export const pickFolder = async () => null;
export const pickFiles = async (opts) => { log.pickFiles.push(opts); return fake.pickFiles ? fake.pickFiles(opts) : null; };
export const playSound = () => null;
// A window with a `key` opens where that key's window was (Herdr remembers it, and a same-key open replaces the open
// one in its place): log.shown has where each one really is.
export const openOverlay = (spec) => {
  log.overlays.push(spec);
  const at = spec.key && fake.places[spec.key] ? fake.places[spec.key] : spec.at;
  if (spec.key) fake.places[spec.key] = at;
  log.shown.push({ at, width: spec.width, height: spec.height });
  return "o1";
};
export const closeOverlay = (id) => { (log.closed ??= []).push(id); return null; };
