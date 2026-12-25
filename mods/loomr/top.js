import { svg } from "gpui-kit";
import { div } from "./ui.js";
import { layout, window, settings, run, setAgentOrder, nextCommand, appHome, readTextFile, exec, checking } from "herdr";
import { shared, setShared } from "./snap.js";
import { currentAgent, spaceAgents, spaceTabs, activeTab, currentTerminal, screenFor, screenKey, takePick, shownScreen, icon, toggleSidebar, loadSidebar, showScreen, showSettings, keysBack, KEY_FIND, viewOnScreen, windowUp } from "./state.js";
import { openTerminal } from "./terminal.js";
import { loadConfig, stepTextSize } from "./config.js";
import { startCustom } from "./custom.js";
import { toggleResources, pollResources, KEY_ON } from "./resources.js";
import { hasCommand } from "./sidecar.js";
import { watchStarts } from "./starts.js";
import { onWindows } from "./desk.js";
import { terminalTakes, watchKeys } from "./keys.js";
import * as D from "./core/design.js";
import { ICON_SIZE, MOTION, NUDGE, SPACE } from "./core/design.js";
import { tr } from "./core/i18n.js";

export const BAR_H = 0;
const SYNC_MS = 300;
const KEY_CMD = "loomr.command";

export function statusMark(status, t) {
  if (status === "working") return svg(icon("spinner")).size(ICON_SIZE).flex_none().text_color(t.working).spin(MOTION.spin);
  if (status === "done") return svg(icon("check")).size(ICON_SIZE).flex_none().text_color(t.done);
  if (status === "failed") return svg(icon("close")).size(ICON_SIZE).flex_none().text_color(t.blocked);
  if (status === "blocked") return D.dot(div().m(SPACE.s1), t.blocked);
  return div().size(SPACE.s3).m(NUDGE.edge).flex_none().rounded_full().border(1.5).border_color(t.dim);
}

export function alertMark(id, n, t, tip = n > 1 ? tr("{0} need you", n) : tr("Needs you")) {
  if (!n) return null;
  return D.badge(div().id(`alert-${id}`), t).tooltip(tip).child(String(n));
}

export function lightsRoom() {
  const root = layout(), w = window();
  return w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
    ? (root.traffic_lights[0] + 60) / (settings().zoom ?? 1) : 12;
}

export const hooks = { press: null };
export function command(c) {
  if (c.startsWith("press:")) return hooks.press?.(c.slice(6));
  const tabs = spaceTabs(), tab = activeTab(), i = tabs.findIndex((x) => x.id === tab?.id);
  if (c === "terminal") return openTerminal(currentTerminal());
  if (c === "sidebar") return toggleSidebar();
  if (c === "settings") return showSettings();
  if (c === "resources") {
    if (shared(KEY_ON) === true) return toggleResources();
    return hasCommand("resources").then((on) => { if (on) { setShared(KEY_ON, true); toggleResources(); } });
  }
  if (c === "find" || c === "find-next" || c === "find-prev") return setShared(KEY_FIND, { c, at: Date.now() });
  if (c === "text-smaller" || c === "text-larger" || c === "text-default") return stepTextSize(c);
  if ((c === "move-left" || c === "move-right") && i >= 0) {
    const to = i + (c === "move-left" ? -1 : 1);
    if (to >= 0 && to < tabs.length) run("tab.move", { id: tab.id, index: tabs[to].index });
  }
}

export async function addOwnKeys() {
  if (checking()) return;
  let paths = null;
  try { paths = JSON.parse(await readTextFile(`${appHome()}/loomr/paths.json`)); } catch { return; }
  if (paths?.keys === "pending" && typeof paths.loomr === "string") await exec(paths.loomr, ["setup", "keys"]);
}

export function hearCommands(cx) {
  watchKeys(cx);
  cx?.spawn?.(async (cx) => {
    for (;;) {
      const c = await nextCommand();
      const last = shared(KEY_CMD), at = Date.now();
      if (last && last.c === c && at - last.at < 150) continue;
      setShared(KEY_CMD, { c, at });
      if (!(await terminalTakes(c))) command(c);
      cx.notify();
    }
  });
  cx?.spawn?.(async (cx) => { await loadSidebar(); cx.notify(); });
}

const together = { seen: undefined };
export const forgetScreen = () => { together.seen = undefined; takePick(); };
const forgetOwner = (owner) => { owner.seen = undefined; owner.met = false; };

export function followScreen(cx, owner) {
  forgetOwner(owner);
  cx?.timer?.every?.(SYNC_MS * 9, () => { if (onWindows()) syncScreen(owner); });
}

export function startTop(cx, owner, view) {
  forgetOwner(owner);
  startCustom(cx);
  cx?.timer?.every(onWindows() ? SYNC_MS * 3 : SYNC_MS, (cx) => { owner.cut?.(cx); syncScreen(owner); if (view === "chat") watchStarts(cx); });
  hearCommands(cx);
  const refreshConfig = async (cx) => { await loadConfig(); cx.notify(); };
  cx?.spawn?.(refreshConfig);
  cx?.timer?.every(60_000, (cx) => cx.spawn(refreshConfig));
  if (view !== "side") return;
  cx?.spawn?.(async () => { try { await addOwnKeys(); } catch { } });
  const badge = (cx) => { if (viewOnScreen("side") !== false && windowUp()) cx?.spawn?.((cx) => pollResources(cx)); };
  badge(cx);
  let beat = null, asked = 0;
  cx?.timer?.every(SYNC_MS * 10, (cx) => {
    const a = currentAgent(), now = a ? `${a.address}:${a.status}:${a.since}` : "";
    if (onWindows() && now === beat && a?.status !== "working" && Date.now() - asked < 30_000) return;
    beat = now; asked = Date.now(); badge(cx);
  });
}

export function syncScreen(owner) {
  const order = spaceAgents().map((a) => a.address);
  if (order.join("\n") !== owner.order) { owner.order = order.join("\n"); setAgentOrder(order); }
  const tab = activeTab();
  const now = screenKey(tab), book = onWindows() ? together : owner, met = owner.met;
  owner.met = true;
  if (now === book.seen) { if (book === together && !met && tab) showScreen(shownScreen()); return; }
  const moved = Boolean(book.seen && tab) && !book.seen.startsWith(`${tab.id}:`), hidden = shownScreen() !== "chat";
  book.seen = now;
  const chosen = takePick() === now && book === together;
  if (tab && !chosen) showScreen(screenFor(tab));
  if (moved && hidden && shownScreen() === "chat") keysBack();
}
