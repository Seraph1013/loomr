// Loomr for herdr-app: one native mod, layout picks props.view ("side", "chat", "termbar", "menu", "settings", "resources", "viewer").
import { View, div } from "gpui-kit";
import { props } from "herdr";
import { theme } from "./paper.js";
import { uiFont } from "./fonts.js";
import { SideView } from "./side.js";
import { ChatView } from "./chat.js";
import { TermBar } from "./termbar.js";
import { MenuView } from "./menu.js";
import { SettingsView } from "./settings.js";
import { ResourcesView } from "./resources.js";
import { ViewerView } from "./viewer.js";

const VIEWS = { side: SideView, chat: ChatView, termbar: TermBar, menu: MenuView, settings: SettingsView, resources: ResourcesView, viewer: ViewerView };

export default class Loomr extends View {
  // The block's props come from props(); init's first argument is not them.
  init(_props, cx) {
    const name = props()?.view;
    const Impl = VIEWS[name];
    this.name = name;
    this.view = Impl ? new Impl(cx) : null;
  }

  async close(cx) { await this.view?.close?.(cx); }

  render(cx) {
    if (this.view) return this.view.render(cx);
    const t = theme();
    return div().size_full().p(12).font_family(uiFont()).text_color(t.muted)
      .child(`loomr: 未知视图 "${this.name}"。请使用以下视图之一：${Object.keys(VIEWS).join(", ")}。`);
  }
}
