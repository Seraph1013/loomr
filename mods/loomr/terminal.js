import { SPACE } from "./core/design.js";
import { agents, shared, setShared, openOverlay, closeOverlay } from "herdr";
import { theme } from "./paper.js";
import { KEY_TERM, keysBack } from "./state.js";
import { agentLabel } from "./leads.js";

export function agentName(a) { return a ? agentLabel(a) : ""; }

export function openTerminal(a) {
  const open = shared(KEY_TERM);
  if (open) { setShared(KEY_TERM, null); closeOverlay(open); keysBack(); return; }
  if (!a) return;
  const id = openOverlay({
    kind: "window", key: "flockbook-terminal", width: 0.7, height: 0.7, frame: "none",
    layout: { type: "column", background: "background", radius: 16, border: { width: 1, color: theme().border }, children: [
      { type: "block", size: { px: 42 }, content: { mod: "loomr", props: { view: "termbar", terminal: a.address, name: agentName(a) } } },
      { type: "block", padding: SPACE.s2, content: { terminal: a.address } },
    ] },
  });
  setShared(KEY_TERM, id);
}
export function revealTerminal(address) {
  if (shared(KEY_TERM)) openTerminal(null);
  openTerminal(agents().find((a) => a.address === address) ?? { address });
}
