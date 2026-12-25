import { SPACE } from "./core/design.js";
import { View, div } from "gpui-kit";
import { props } from "herdr";
import { theme } from "./paper.js";
import { SideView } from "./side.js";
import { ChatView } from "./chat.js";
import { TermBar } from "./termbar.js";
import { MenuView } from "./menu.js";
import { SettingsView } from "./settings.js";
import { ResourcesView } from "./resources.js";
import { ViewerView } from "./viewer.js";
import { WinBar } from "./winbar.js";
import { NewLead } from "./newlead.js";
import { useLang, findLocale, LOOK_MS } from "./lang.js";
import { keepDelivering } from "./deliver.js";
import { langNow, relabel } from "./core/i18n.js";

const VIEWS = { side: SideView, chat: ChatView, termbar: TermBar, menu: MenuView, settings: SettingsView, resources: ResourcesView, viewer: ViewerView, winbar: WinBar, newlead: NewLead };

export default class Loomr extends View {
  init(_props, cx) {
    const name = props()?.view;
    useLang();
    const Impl = VIEWS[name];
    this.name = name;
    this.view = Impl ? new Impl(cx) : null;
    if (name === "chat") cx?.spawn?.(keepDelivering);
    if (name === "side") cx?.timer?.every?.(LOOK_MS, (cx) => cx.spawn(findLocale));
  }

  async close(cx) { await this.view?.close?.(cx); }

  render(cx) {
    useLang();
    if (this.lang !== langNow()) { this.lang = langNow(); cx?.timer?.after?.(0, (cx) => { if (relabel()) cx.notify(); }); }
    if (this.name === "side" || this.name === "chat") cx?.spawn?.(findLocale);
    if (this.view) return this.view.render(cx);
    const t = theme();
    return div().size_full().p(SPACE.s3).text_color(t.muted)
      .child(`loomr: unknown view "${this.name}". Use one of ${Object.keys(VIEWS).join(", ")}.`);
  }
}
