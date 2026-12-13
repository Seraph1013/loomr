// The left rail's state (folds, the one grey row), kept outside <Sidebar> so a closed drawer or a folded column forgets nothing.
import { createEffect, createMemo, createSignal } from "solid-js";
import { chatMode, orchKey } from "./orch.js";
import { currentRow, foldKey, isShell, orchOnly, pickSpace, placeOf, readOrchMode, spaceOpen, spacesOf, writeOrchMode } from "./rail.js";

export const LOCAL = "local:";
const without = (s, k) => { if (!s.has(k)) return s; const n = new Set(s); n.delete(k); return n; };
const withKey = (s, k) => (s.has(k) ? s : new Set(s).add(k));

export function createTree({ feed, chat, orch, orchs, focus, setFocus, valid }) {
  const [shut, setShut] = createSignal(new Set());
  const [shells, setShells] = createSignal(false), [orchPicked, setOrchPicked] = createSignal(false);
  // A live workspace starts open, an empty one folded; what the reader folds or opens is kept. Lead mode keeps its own choices, so
  // turning it off finds the full directory as it was.
  const [orchMode, setOrchMode] = createSignal(readOrchMode(localStorage));
  const full = createSignal(new Map()), narrow = createSignal(new Map()), folds = () => (orchMode() ? narrow : full);
  const terms = () => feed.all()?.terminals ?? [];
  // The Chat's own list is the fresher one for its project.
  const leads = createMemo(() => (orch.repo && orch.loaded ? [...(orchs() ?? []).filter((o) => o.repo !== orch.repo), ...orch.list] : orchs() ?? []));
  const talks = createMemo(() => new Set(leads().map((o) => o.terminal)));
  const all = createMemo(() => spacesOf(shells() && !orchMode() ? terms() : terms().filter((t) => !isShell(t)), leads()));
  const spaces = createMemo(() => (orchMode() ? orchOnly(all()) : all()));
  const ready = () => Boolean(feed.all() && orchs());
  const repos = createMemo(() => [...new Set(orchMode() ? spaces().keys() : [...(feed.all()?.repos ?? []).map((r) => r.repo), ...terms().map((t) => t.repo), ...leads().map((o) => o.repo)].filter(Boolean))].sort());
  const orchRow = () => (!chat.repo ? null : chatMode(orch) === "herdr" ? orch.terminal : LOCAL + chat.repo);
  const current = createMemo(() => currentRow({ focus: focus(), repo: feed.repo(), orchPicked: orchPicked(), orchRow: orchRow() }));
  const isOpen = (r) => spaceOpen(folds()[0](), r, all().get(r));
  const fold = ([, set], r, open) => set((picks) => pickSpace(picks, r, open, all().get(r)));
  // The way to what is on screen is open in both modes.
  const expand = (r) => { fold(full, r, true); fold(narrow, r, true); };

  // The Chat's workspace opens by itself (the first page too, whatever the scope); so does the path to a focused agent.
  createEffect(() => chat.repo, (r) => { if (r) expand(r); });
  createEffect(focus, (id) => {
    const at = id && placeOf(all(), id);
    if (!at) return;
    expand(at.repo);
    if (at.group) setShut((s) => without(s, at.group));
  });

  const scope = (r) => { feed.setRepo(r); setOrchPicked(false); setFocus(null); if (valid(r)) chat.pick(r); };
  // Opens the Chat on one of its live agents (`id` null: the local session).
  const pickOrch = (r, id) => {
    if (feed.repo() && feed.repo() !== r) feed.setRepo(r);
    setOrchPicked(true);
    setFocus(null);
    if (r === chat.repo) return id && orch.select(id);
    if (id) localStorage.setItem(orchKey(r), id);
    if (valid(r)) chat.pick(r);
  };
  return {
    spaces, directory: all, repos, current, orchRow, shells, terms,
    toggleShells: () => setShells((s) => !s),
    orchMode, noOrch: () => orchMode() && ready() && !spaces().size,
    // A scope whose workspace leaves the rail falls back to All Workspaces, so the Inbox never stays narrowed to a hidden one.
    toggleOrchMode: () => {
      const on = !orchMode();
      writeOrchMode(localStorage, on);
      setOrchMode(on);
      if (on && ready() && feed.repo() && !orchOnly(all()).has(feed.repo())) feed.setRepo("");
    },
    isOpen, isShut: (k) => shut().has(k),
    toggleFold: (k) => setShut((s) => (s.has(k) ? without(s, k) : withKey(s, k))),
    // Opening a workspace also scopes the right column and the Chat to it; folding one changes nothing else.
    toggleSpace: (r) => { const open = !isOpen(r); fold(folds(), r, open); if (open && feed.repo() !== r) scope(r); },
    scope: (r) => { if (r) expand(r); scope(r); },
    // A plain top-level session talks in the Chat like a Lead does; any other agent opens its WorkerView. An agent of another
    // workspace takes a narrowed scope (and the Chat) along; All Workspaces stays All.
    pickAgent: (r, id) => {
      if (talks().has(id)) return pickOrch(r, id);
      if (feed.repo() && feed.repo() !== r) scope(r);
      setFocus(id);
    },
    pickOrch,
  };
}
