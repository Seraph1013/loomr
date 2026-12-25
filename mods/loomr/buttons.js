import { RADIUS, SPACE, TYPE } from "./core/design.js";
import { svg } from "gpui-kit";
import { run, openOverlay, notify, window } from "herdr";
import { setShared, shared, spaces } from "./snap.js";
import { div, h_flex } from "./ui.js";
import { ACTIONS, PLACES, buttonOf, needsPerson } from "./core/custom.js";
import { custom, freshConfig, customErrors, usingNow, errorShort } from "./custom.js";
import { pickScreen, showScreen, showSettings } from "./state.js";
import { command, hooks, alertMark } from "./top.js";
import { togglePanel } from "./fit.js";
import { tr, nameOf } from "./core/i18n.js";

export const KEY_FILL = "loomr.composer.fill";
export function openNewLead(space = spaces().find((s) => s.active) ?? null) {
  return openOverlay({ mod: "loomr", props: { view: "newlead", space: space?.id ?? null, folder: space?.folder || null, machine: space?.machine ?? null }, kind: "dialog", modal: true, width: 560, height: 0.86 });
}
export const openNewTab = (at = "pointer") => openOverlay({ mod: "new-menu", kind: "popup", at, width: 250, height: 512 });

export const listed = (place, name) => custom().buttons[place].includes(name);
export const spec = (name) => buttonOf(custom(), name);
export const labelOf = (name, fallback) => spec(name).label ?? fallback;
export const iconOf = (name, fallback) => spec(name).icon ?? fallback;
export const iconPath = (name) => (/\.svg$/.test(name ?? "") ? `loomr-user/icons/${name}` : `mods/loomr/icons/${name || "tool"}.svg`);
export const extras = (place) => custom().buttons[place].filter((n) => !PLACES[place].own?.includes(n));
export const inOrder = (place, items) => custom().buttons[place].map((n) => items[n]).filter(Boolean);

function act(a) {
  if (a.run) return run(...a.run);
  if (a.overlay) return openOverlay({ ...a.overlay, props: { ...a.overlay.props, space: spaces().find((s) => s.active)?.id ?? null } });
  if (a.loomr === "new-tab") return openNewTab();
  if (a.loomr === "new-lead") return openNewLead();
  if (a.loomr === "panel") return togglePanel();
  if (a.loomr === "chat") return pickScreen("chat");
  if (a.loomr === "panes") return pickScreen("tab");
  return command(a.loomr);
}

export const terminalArgv = (line, platform) => (platform === "windows"
  ? ["powershell.exe", "-NoLogo", "-NoExit", "-Command", line]
  : ["/bin/sh", "-c", `${line}\nexec "\${SHELL:-/bin/sh}"`]);

export async function press(name, at = null) {
  const b = spec(name);
  if (b.act) return b.act.loomr === "new-tab" && at ? openNewTab(at) : act(b.act);
  if (b.fill) { showScreen("chat"); return setShared(KEY_FILL, { text: b.fill, at: Date.now() }); }
  if (!b.command) return null;
  const now = await freshConfig(), line = now?.mine[name]?.["运行命令"] ?? null;
  if (!line || line !== b.command || needsPerson(line)) {
    return notify({ title: tr("Not run: \"{0}\"", name), body: tr("The custom file changed just now or has an error. Fix and save it, then click again."), level: "warning", timeout: 5000 });
  }
  const folder = spaces().find((s) => s.active)?.folder;
  return run("terminal.open", { argv: terminalArgv(line, window()?.platform), place: "tab", ...(folder ? { folder } : {}) });
}
hooks.press = press;

const stop = (_e, cx) => cx.stop_propagation();
export function round(t, name, { id = `my-${name}`, tip = null, onClick = null, size = 28, child = null } = {}) {
  const b = spec(name);
  return div().id(id).tooltip(b.label ?? b.tip ?? tip ?? nameOf(name)).size(size).flex_none().flex().items_center().justify_center().rounded(size / 2)
    .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
    .on_click((e, cx) => (onClick ? onClick(e, cx) : cx.spawn(() => press(name)))).child(child ?? svg(iconPath(b.icon)).size(15));
}
export const menuItem = (name) => ({ label: labelOf(name, nameOf(name)), act: "press", args: { name } });
export function menuItems(place, own) {
  const names = custom().buttons[place], flat = own.filter(([, item]) => Boolean(item));
  const out = names.flatMap((n) => {
    const mine = flat.filter(([k]) => k === n);
    if (mine.length) return mine.map(([, item]) => ({ ...item, label: spec(n).label ?? item.label }));
    return PLACES[place].list.includes(n) ? [] : [menuItem(n)];
  });
  return out;
}

export function panelButton(t, waiting) {
  return h_flex().id("panel-open").h(28).px(10).gap(6).items_center().rounded(14).text_size(12.5).text_color(t.muted)
    .tooltip(waiting ? tr("{0} things in the panel wait for your decision", waiting) : tr("Open the panel")).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => togglePanel())
    .child(labelOf("右栏", tr("Panel"))).when(waiting > 0, (el) => el.child(alertMark("panel", waiting, t, tr("{0} things wait for your decision", waiting))));
}

export function errorNote(t, id) {
  const errors = customErrors();
  if (!errors.length) return null;
  return h_flex().id(id).w_full().px(SPACE.s3).py(SPACE.s2).gap(SPACE.s2).items_start().rounded(10).bg(t.raised).border(1).border_color(t.border)
    .text_size(TYPE.meta.size).text_color(t.foreground).on_mouse_down("left", stop).on_click(() => showSettings())
    .child(div().size(7).mt(5).flex_none().rounded(RADIUS.s).bg(t.blocked))
    .child(div().flex_1().min_w(0).whitespace_normal().child(tr("The custom file has {0} errors; using {1}.", errors.length, usingNow()) + " " + errorShort(errors[0])));
}
