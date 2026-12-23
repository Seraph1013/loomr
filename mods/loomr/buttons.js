import { svg } from "gpui-kit";
import { run, openOverlay, setShared, shared, notify, spaces, window } from "herdr";
import { div, h_flex } from "./ui.js";
import { ACTIONS, PLACES, buttonOf, needsPerson } from "./core/custom.js";
import { custom, freshConfig, customErrors, usingNow, errorShort } from "./custom.js";
import { showScreen, showSettings } from "./state.js";
import { command, hooks, alertMark } from "./top.js";
import { togglePanel } from "./fit.js";

export const KEY_FILL = "loomr.composer.fill";
export const openNewTab = () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 });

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
  if (a.loomr === "panel") return togglePanel();
  if (a.loomr === "chat") return showScreen("chat");
  if (a.loomr === "panes") return showScreen("tab");
  return command(a.loomr);
}

export const terminalArgv = (line, platform) => (platform === "windows"
  ? ["powershell.exe", "-NoLogo", "-NoExit", "-Command", line]
  : ["/bin/sh", "-c", `${line}\nexec "\${SHELL:-/bin/sh}"`]);

export async function press(name) {
  const b = spec(name);
  if (b.act) return act(b.act);
  if (b.fill) { showScreen("chat"); return setShared(KEY_FILL, { text: b.fill, at: Date.now() }); }
  if (!b.command) return null;
  const now = await freshConfig(), line = now?.mine[name]?.["运行命令"] ?? null;
  if (!line || line !== b.command || needsPerson(line)) {
    return notify({ title: `没有运行「${name}」`, body: "定制文件刚改过或有错，改好并保存后再点一次。", level: "warning", timeout: 5000 });
  }
  const folder = spaces().find((s) => s.active)?.folder;
  return run("terminal.open", { argv: terminalArgv(line, window()?.platform), place: "tab", ...(folder ? { folder } : {}) });
}
hooks.press = press;

const stop = (_e, cx) => cx.stop_propagation();
export function round(t, name, { id = `my-${name}`, tip = null, onClick = null, size = 28, child = null } = {}) {
  const b = spec(name);
  return div().id(id).tooltip(b.label ?? b.tip ?? tip ?? name).size(size).flex_none().flex().items_center().justify_center().rounded(size / 2)
    .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
    .on_click((e, cx) => (onClick ? onClick(e, cx) : cx.spawn(() => press(name)))).child(child ?? svg(iconPath(b.icon)).size(15));
}
export const menuItem = (name) => ({ label: labelOf(name, name), act: "press", args: { name } });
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
    .tooltip(waiting ? `右栏里有 ${waiting} 件事等你决定` : "打开右栏").hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => togglePanel())
    .child(labelOf("右栏", "右栏")).when(waiting > 0, (el) => el.child(alertMark("panel", waiting, t, `${waiting} 件事等你决定`)));
}

export function errorNote(t, id) {
  const errors = customErrors();
  if (!errors.length) return null;
  return h_flex().id(id).w_full().px(12).py(8).gap(8).items_start().rounded(10).bg(t.raised).border(1).border_color(t.border)
    .text_size(12).text_color(t.foreground).on_mouse_down("left", stop).on_click(() => showSettings())
    .child(div().size(7).mt(5).flex_none().rounded(4).bg(t.blocked))
    .child(div().flex_1().min_w(0).whitespace_normal().child(`定制文件有 ${errors.length} 处错，正在用${usingNow()}。${errorShort(errors[0])}`));
}
