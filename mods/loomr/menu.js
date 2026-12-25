import { MENU, menuItem, menuRule } from "./core/design.js";
import { div, v_flex, h_flex } from "./ui.js";
import { props, run, openOverlay, closeOverlay } from "herdr";
import { agents, spaces, shared, setShared } from "./snap.js";
import { theme } from "./paper.js";
import { press, menuItems, openNewLead } from "./buttons.js";
import { inner, setItem, tall } from "./custom.js";
import { pickScreen, showScreen, shownScreen, screensSplit, showAgent, openTab, showSettings, keysAt, keysBack, KEY_MENU, KEY_REMOVE, KEY_SETTINGS, machineOf } from "./state.js";
import { openTerminal } from "./terminal.js";
import { setting } from "./config.js";
import { openPicture } from "./sidecar.js";
import { notify } from "herdr";

import { tr } from "./core/i18n.js";

export function openMenu(items, at = "pointer") {
  const list = items.filter(Boolean);
  if (!list.length) return null;
  const seps = list.filter((i) => i.sep).length;
  const id = openOverlay({ mod: "loomr", props: { view: "menu", items: list, from: keysAt() }, kind: "popup", at, frame: "none",
    width: MENU.width, height: MENU.pad * 2 + list.length * tall(MENU.row) + seps * MENU.rule });
  setShared(KEY_MENU, id);
  return id;
}

export function act(item) {
  if (item.cmd) return run(item.cmd, item.args ?? {});
  const a = item.args ?? {};
  switch (item.act) {
    case "press": return press(a.name);
    case "new-lead": return openNewLead(spaces().find((s) => s.id === a.id) ?? null);
    case "terminal": return openTerminal(agents().find((x) => x.address === a.address) ?? null);
    case "panes": return pickScreen("tab");
    case "chat": return pickScreen("chat");
    case "open-agent": return showAgent(a.address);
    case "open-tab": return openTab(a.space, { id: a.tab });
    case "remove-helper": setShared(KEY_REMOVE, a.machine); return showScreen("chat");
    case "settings": return showSettings();
    case "set-custom": return setItem(a.path, a.value ?? undefined);
    case "copy": return null;
    case "rename-lead": setShared(KEY_LEAD_RENAME, { id: a.id, at: Date.now() }); return null;
    case "open-picture": setShared(KEY_OPEN_PIC, { log: a.log, pic: a.pic, at: Date.now() }); return null;
    case "quote": setShared(KEY_CHAT_QUOTE, { address: a.address, anchor: a.anchor, ts: a.ts ?? null, selected: Boolean(a.selected), at: Date.now() }); return null;
  }
  return null;
}

export const KEY_OPEN_PIC = "flockbook.picture.open";
export function takeOpenPicture(seen, open = openPicture) {
  const o = shared(KEY_OPEN_PIC);
  if (!o?.at || o.at === seen) return null;
  setShared(KEY_OPEN_PIC, null);
  if (Date.now() - o.at < 10000) {
    Promise.resolve(open(o.log, o.pic)).then((r) => { if (r?.why) notify({ title: tr("Could not open the picture"), body: r.why, level: "info", timeout: 4000 }); });
  }
  return o.at;
}

export const KEY_CHAT_QUOTE = "loomr.chat.quote";
export function takeChatQuote() {
  const q = shared(KEY_CHAT_QUOTE);
  if (!q?.at) return null;
  setShared(KEY_CHAT_QUOTE, null);
  return Date.now() - q.at < 10000 && q.address && q.anchor ? q : null;
}

export const KEY_LEAD_RENAME = "loomr.lead.rename";
export const renameItem = (id) => ({ label: tr("Rename Lead…"), act: "rename-lead", args: { id } });
export function takeLeadRename() {
  const q = shared(KEY_LEAD_RENAME);
  if (!q?.at) return null;
  setShared(KEY_LEAD_RENAME, null);
  return Date.now() - q.at < 10000 && q.id ? q.id : null;
}

export function tabItems(tab, { lead = null, agent = null, spaceId = null, list = [] } = {}) {
  const i = list.findIndex((x) => x.id === tab.id);
  const machine = machineOf(agent?.address);
  const shown = tab.active && !spaceId;
  return menuItems("标签菜单", [
    ["打开", spaceId && !tab.active ? { label: tr("Open"), act: "open-tab", args: { space: spaceId, tab: tab.id } } : null],
    ["重命名", lead ? renameItem(lead) : { label: tr("Rename…"), cmd: "tab.rename", args: { id: tab.id } }],
    ["左移", i > 0 ? { label: tr("Move left"), cmd: "tab.move", args: { id: tab.id, index: list[i - 1].index } } : null],
    ["右移", i >= 0 && i < list.length - 1 ? { label: tr("Move right"), cmd: "tab.move", args: { id: tab.id, index: list[i + 1].index } } : null],
    ["打开终端", agent ? { label: tr("Open terminal"), act: "terminal", args: { address: agent.address }, sep: true } : null],
    ["对话或窗格", shown && agent && !screensSplit() ? (shownScreen() === "tab" ? { label: tr("Show chat"), act: "chat" } : { label: tr("Show panes"), act: "panes" }) : null],
    ["向右分屏", shown ? { label: tr("Split right"), cmd: "pane.split", args: { direction: "right" } } : null],
    ["向下分屏", shown ? { label: tr("Split down"), cmd: "pane.split", args: { direction: "down" } } : null],
    ["远程助手", machine ? (setting("remote_helper") !== "never"
      ? { label: tr("Remove helper from {0}…", machine), act: "remove-helper", args: { machine }, sep: true }
      : { label: tr("Remove helper: choose Ask in Flockbook settings first…"), act: "settings", sep: true }) : null],
    ["收起标签", { label: tr("Put away"), cmd: "tab.settle", args: { id: tab.id }, sep: true }],
    ["关闭标签", { label: tr("Close tab"), cmd: "tab.close", args: { id: tab.id }, danger: true }],
  ]);
}

const BACK_MAX = 5;
export function spaceItems(space) {
  const away = (space.tabs ?? []).filter((x) => x.settled).slice(0, BACK_MAX);
  return [...menuItems("工作区菜单", [
    ["在此新建标签", { label: tr("New tab here"), cmd: "tab.new", args: { space: space.id } }],
    ["在此新建 Lead", space.machine ? null : { label: tr("New Lead here…"), act: "new-lead", args: { id: space.id } }],
    ["重命名", { label: tr("Rename workspace…"), cmd: "space.rename", args: { id: space.id } }],
    ["关闭工作区", { label: tr("Close workspace…"), cmd: "space.close", args: { id: space.id }, danger: true, sep: true }],
  ]), ...away.map((x, i) => ({ label: tr("Bring back tab {0}", x.name), cmd: "tab.unsettle", args: { id: x.id }, sep: i === 0 }))];
}

export class MenuView {
  constructor(_cx) { this.from = props()?.from ?? null; this.went = false; }

  close(_cx) { setShared(KEY_MENU, null); if (!this.went && !shared(KEY_SETTINGS)) keysBack(this.from); }

  render(_cx) {
    const t = theme();
    const p = props() ?? {};
    const rows = [];
    for (const [i, item] of (p.items ?? []).entries()) {
      if (item.sep) rows.push(menuRule(div(), t));
      rows.push(menuItem(h_flex().id(`menu-${i}`), t, { round: inner(MENU.round, MENU.pad), fn: (cx) => { this.went = item.act !== "copy"; closeOverlay(p.overlay); if (item.act === "copy") cx?.write_to_clipboard?.(item.args?.text ?? ""); else act(item); } })
        .child(div().truncate().child(item.label)));
    }
    return v_flex().size_full().p(MENU.pad).bg(t.float).rounded(MENU.round).border(1).border_color(t.border).children(rows);
  }
}
