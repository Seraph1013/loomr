import { tr } from "../../core/i18n.js";
import { Show } from "solid-js";
import { Inbox, Layers, ListTree, MessagesSquare } from "./icons.jsx";
import { TabsList } from "./ui.jsx";

const ICON = { chat: MessagesSquare, pending: Inbox, deliverables: Layers };

export function PhoneDock(props) {
  const at = () => Math.max(0, props.tabs.indexOf(props.tab));
  const name = (t) => props.labels[t] + (t === "pending" && props.pending ? tr(", ") + props.pending + " pending" : "");
  return (
    <nav data-dock aria-label={tr("Views")} class="pd" style={{ "--pd-i": at() }}>
      <TabsList class="pd-bar">
        <span aria-hidden="true" class="pd-pill" />
        {props.tabs.map((t) => {
          const Icon = ICON[t];
          const on = () => props.tab === t;
          return (
            <button type="button" role="tab" data-tab={t} aria-selected={on() ? "true" : "false"} tabindex={on() ? 0 : -1} aria-label={name(t)} title={props.labels[t]}
              onClick={() => props.onSelect(t)} class="pd-tab">
              <span class="pd-ico"><Icon /><Show when={t === "pending" && props.pending}><span data-dock-alert class="dot red pd-alert" /></Show></span>
              <span class="pd-lbl">{props.labels[t]}</span>
            </button>
          );
        })}
      </TabsList>
      <button type="button" data-outline-open aria-label={tr("Outline")} aria-pressed={props.outline ? "true" : "false"} title={props.keys ? tr("Outline · ") + props.keys : tr("Outline")}
        onClick={() => props.onOutline()} class="pd-key">
        <span class="pd-ico"><ListTree /><Show when={props.queued}><span class="dot hollow pd-alert" /></Show></span>
      </button>
    </nav>
  );
}
