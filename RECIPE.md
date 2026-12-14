# Loomr

Loomr is a three-column desk for running one Lead agent and its parallel workers. On the left, every workspace with its Lead, its workers as a tree, and a red `!` on whatever is waiting for you. In the middle, a clean chat with the agent you picked, where background traffic folds into small chips and an approval is one click. On the right, an Inbox of decisions waiting on you and a searchable list of every Thread. It is white paper, ink and greys, with two status colors: red for "needs you", green for "done".

![Loomr](preview.png)

## What you see

Left to right, split by 1px `border` lines. There is no title bar; the macOS window buttons sit at `[18, 22]`.

**Colors.** The sidebar and center use a fixed palette, light or dark by the brightness of the Herdr theme's background. They never take a tint from the theme.

| Token | Light | Dark | Used for |
| --- | --- | --- | --- |
| `background` / `canvas` | `#ffffff` | `#202020` | chat, windows |
| `chrome` | `#ffffff` | `#1c1c1c` | sidebar |
| `raised` | `#f5f5f5` | `#272727` | bubbles, chips, composer |
| `hover` | `#f0f0f0` | `#2c2c2c` | hovered row |
| `selected` | `#ebebeb` | `#363636` | active row, pressed pill |
| `border` | `#e6e6e6` | `#323232` | hairlines, tree lines |
| `foreground` / `accent` | `#1a1a1a` | `#ececec` | text, Send button |
| `muted` / `working` | `#646464` | `#a2a2a2` | secondary text, spinner |
| `dim` | `#8a8a8a` | `#757575` | hints, idle ring |
| `done` | `#16865a` | `#3fb37f` | check mark |
| `blocked` | `#d6334a` | `#ec5e70` | dot and `!` badge |

**Type.** The app font throughout: chat 16px on a 26px line, sidebar rows 13px, worker rows 12px, section headings 11.5px semibold, badges 10.5-11px. Code is Menlo 13px in the chat; terminal names and commit ids in the right panel are JetBrains Mono.

**Shape.** One-line controls are pills, rounded to half their height (28px chip, radius 14). Containers that hold several lines (your message bubble, the composer) have a 16px radius. Approval cards use 14px, and the buttons inside cards 8 to 14px.

### Left: sidebar, 250px (220-320)

1. A 56px header: the sidebar button, then at the right the terminal and Resources buttons, each 28px round. Resources carries a count of new items.
2. `New tab`, a 30px row.
3. `Workspaces` heading with a 20px-high `Lead` pill and a `+` for a new workspace.
4. The workspaces. Each is a 34px pill-shaped row: fold chevron, name (13.5px), one status mark per tab (all of them up to 5, else 3 and `+N`), and the red badge if something inside needs you.
5. Under an open workspace, Leads come first: 30px rows with a bold name, an outlined `LEAD` badge and the engine (`claude`, `agy`, `codex`, `pi`). A Lead with nothing to name it by is simply called `LEAD`, with no second badge; two that read the same get `#1`, `#2`. Workers hang below in 26px rows joined by 1.5px rounded tree lines, even when a worker's own tab is in another worktree's workspace.
6. Every other tab goes under `Sessions (N)`, a 28px header that folds.
7. At the bottom, `Loomr` (this mod's settings) and `Settings` (Herdr's own).

### Center: chat, or terminal panes

- A tab with one agent shows its **chat**: a reading column at most 760px wide with 24px gutters. Your messages are right-aligned `raised` bubbles, at most 78% of the column; the agent's replies are plain text with no bubble. Tool calls are 28px chips. Code blocks and tables are rounded 12px. Pictures show as thumbnails at most 120px high, 8 to a message.
- Below it, the **composer**, at most 800px wide: a row of 22px tags (model, effort, context), then the box with `Reply to the agent`, growing from 1 to 8 lines, with the branch name, a `+` to attach files and a 28px round Send button.
- A shell tab or a split tab shows its **terminal panes** instead: 8px padding, 6px gaps, 8px radius, 1px `border`, and a 1px `muted` line around the focused one.
- **Resources** opens over the center, at most 320px wide and 14px round: the docs, artifacts, PRs, commands and links the agent mentioned, in foldable groups.

### Right: Inbox and Threads, 380px (300-560)

- A 56px header with two 28px pill tabs, `Inbox` (with its count) and `Threads`, and at the right the project scope, such as `acme-api ▾`.
- **Inbox** holds only the decisions waiting on you. A card has the title (14px semibold), what kind of answer it wants, its age, the reason, the options as 38px-high buttons with one marked `Recommended`, a `Reply · Enter to send` box, then `Quote`, `1d` and `3d`.
- **Threads** has a 34px search pill, then `Active` opened as full cards, and `Recent`, `Stalled`, `Snoozed`, `Older` and `Queued` folded to one header line each. Opened groups list 36px one-line rows. Every group shows 5, then `Show more`.

## How it behaves

### Agent statuses

| Status | Sidebar mark | Elsewhere |
| --- | --- | --- |
| `working` | a 13px spinner, one turn every 900ms, grey | a running call in the chat is a chip with a spinner |
| `blocked` | a 9px red dot, plus the red `!` badge | an approval or question card rises in above the composer |
| `done` | a 13px green check | nothing extra |
| `idle` (or unknown) | a 12px empty ring in `dim` | nothing extra |

The red badge is 16px high with bold 11px text: `!` for one, `! N` for more. It shows at three levels, so a fold never hides a question:

1. **The agent's row**, counting workers folded under it.
2. **The workspace row**, open or folded, and the `Sessions` header while it is folded.
3. **The `Lead` pill**, when Lead mode hides a workspace with something blocked in it. Its tooltip is `Blocked in a hidden workspace`.

### Sidebar

- A workspace with tabs starts open; one with none starts folded. Your own choice is remembered.
- Click a workspace to open and show it. Drag it to reorder; a 2px line marks the drop. Right-click a row for its menu.
- The `Lead` pill shows only workspaces with a live Lead, and in them only Leads and their workers. Click again to get everything back. It is off at first and keeps its own folds. With no live Lead it says `No live Lead` and offers `Show all workspaces`.
- Rename a Lead by double-clicking its row or with `Rename Lead…` in its menu. Enter or clicking away saves, Esc cancels, an empty name brings the default back.
- `▾ N` on a Lead hides its workers; `▸ N` shows them.
- With the sidebar hidden, touching the window's left edge slides a 260px copy over the chat; it leaves with the pointer.

### Chat

- **Quiet Lead chat** (on by default, Leads only): each run of worker notes and tool calls folds into one chip such as `2 quiet worker notes · 4 tool calls ▾`. Click it to open the run in place.
- Hover a message and a 20px round Quote button appears near its lower right. Right-click a message for `Copy message`, `Quote`, and `Copy code` or `Open picture` where they apply. A quote is a short pointer above the composer, like `Re [14:05] "first words"`, not a copy of the message.
- An approval card has `1  Allow once` and `2  Deny`; click, or press `1` or `2`. A question card lists its options: `1`-`9` picks, Enter goes on and then sends, and you can type your own answer.
- In the composer, Enter sends and Shift+Enter makes a new line. A sent message shows at once with its state (`Sending…`, `Sent`, `Waiting for agent…`), until the real one arrives.
- Type `/` at the start or after a space, anywhere in the text: the list follows the word at the cursor. It shows 8 rows of 30px with the agent's commands and your local skills. Up and Down move, Tab or Enter completes, Esc closes.
- Scroll up and a 34px round down-arrow brings you back to the newest. Another agent's chat fades in over 180ms.
- Click a picture to open it over the window; Left and Right move, Esc closes.

### Inbox and Threads

- Click an option to answer. It goes to the worker's terminal and is recorded on the thread. A line under the header confirms it for 3 seconds.
- `1d` and `3d` snooze a decision; it comes back by itself, or with `Unsnooze` in Threads.
- `Quote` puts the thread into the composer, going to the workspace's Lead first if another agent is shown.
- The scope follows the workspace you are in, when a project has its name. Click the scope to open a drawer of 24px chips: `All` and every project, each with its blocked count. `+N` beside the scope counts decisions in other projects.
- `@terminal` goes to that worker. `N events` opens the thread's history. A stalled thread has `Withdraw`, which asks once more before it acts.

### Keys

With the `layout:loomr` section in `keys.json` (see Watch out):

| Keys | Does |
| --- | --- |
| `cmd-b` | show or hide the sidebar |
| `` ctrl-` `` | the agent's terminal in a window, 70% of the app's size |
| `cmd-shift-r` | Resources |
| `cmd-f`, `cmd-g`, `cmd-shift-g` | find in chat; next (older), previous (newer) |
| `cmd-alt-up`, `cmd-alt-down` | previous, next workspace |
| `cmd-ctrl-shift-left`, `cmd-ctrl-shift-right` | move the tab |
| `cmd-alt--`, `cmd-alt-=`, `cmd-alt-0` | chat text smaller, larger, default (14, 18, 16px) |
| `cmd-shift-,` | Loomr's settings |

## Built from

### Layout: `layouts/loomr.json`

```text
root       row, titlebar none, traffic_lights [18, 22], background canvas,
           theme { light: flockbook-light, dark: flockbook }
├ sidebar  column 250px (220-320), background chrome, divider 1 border
│ └ side   block, window_drag, mod loomr { view: "side" }
├ work     column, not resizable, divider 1 border
│ └ screen stack, active "chat"
│   ├ chat      block, mod loomr { view: "chat" }
│   └ tab       column
│     └ tab-panes  block, padding 8, tab "active",
│                  pane { gap 6, radius 8, border 1 border, focus 1 muted }
└ panel    block 380px (300-560), background chrome,
           mod spec01-panel { skin: "linear-light" }
```

### Mods

- **`mods/loomr`**, forked from [Flockbook](https://github.com/minchenlee/flockbook) (MIT, see `mods/loomr/LICENSE`). One mod, with its role in `props.view`: `side` and `chat` are in the layout; `resources`, `termbar` (the terminal window's bar), `menu`, `settings` and `viewer` (pictures) open as overlays. Colors are in `paper.js`, sizes in `metrics.js`, and the logic with no UI in `pure.js`.
- **`mods/spec01-panel`**, the right panel. `props.skin` picks a skin. It needs `tokens.js` and `skins.js` from `mods/spec01-kit` copied into its `kit/` folder; `install.sh` does that.
- **`new-menu`**, opened by `New tab` as a 250 x 512 popup. It comes from the Herdr home, not from this repo.

### Themes

The layout names `flockbook-light` and `flockbook`. The repo's own `themes/` (`linear-light`, `linear-dark`, `glass`, `spec01`) belong to its other layouts. The right panel takes its colors from the Herdr theme in use, unlike the other two columns.

### `herdr` functions and commands

- Data: `spaces`, `agents`, `terminals`, `panes`, `focused`, `layout`, `window`, `settings`, `theme`, `props`, `home`, `appHome`, `checking`.
- Actions: `run`, `exec`, `hc`, `openOverlay`, `closeOverlay`, `notify`, `nextCommand`, `setAgentOrder`, `watchFolder`, `readTextFile`, `writeTextFile`, and `shared` / `setShared` for state the views share.
- Commands: `layout.select`, `layout.show`, `layout.hide`, `space.new`, `space.select`, `space.move`, `space.rename`, `space.close`, `space.prev`, `space.next`, `tab.new`, `tab.select`, `tab.move`, `tab.rename`, `tab.settle`, `tab.close`, `agent.focus`, `pane.focus`, `pane.split`, `terminal.peek`, `app.settings`.

### Programs it runs

- **`loomr`**, the CLI in this repo. The panel calls `~/loomr/bin/loomr` with `ls --json`, `show <thread> --json`, `send --raw`, `reply --kind reply --role human` and `withdraw`. The sidebar and composer call `loomr lead rename` and `loomr skills --json`. `feed` is an alias of the same binary.
- **`hc`** ([herdr-core](https://github.com/herdrdev/herdr-core)), which keeps the terminals alive. The composer uses it to empty an agent's own input box when text is stuck there.
- **`flockbook-modfeed`**, Flockbook's helper: reads agent logs and the screen, sends messages, and answers approvals.
- **`osascript`**, the macOS file picker behind the composer's `+`.
- `open` (`xdg-open` on Linux, from Resources) for links and files, and `sh` with `awk` to read the Lead markers.

### Art

`mods/loomr/icons/*.svg` (31 icons) and `assets/loomr-logo.svg`. No fonts or pictures are bundled.

## Watch out

**Setup it assumes**

- Herdr and `herdr-core` (`hc`) come first, then [Bun](https://bun.sh), which builds the `loomr` binary. Loomr bundles none of them.
- Clone to `~/loomr` and run `./install.sh`. The path matters: the right panel has `~/loomr/bin/loomr` and `~/loomr/.state` hard-coded.
- `install.sh` downloads the `flockbook-modfeed` binary if it is missing and refuses it unless its SHA256 matches. `LOOMR_SKIP_MODFEED=1` skips the download, and then the chat cannot read any agent.
- The `flockbook` and `flockbook-light` themes and the `new-menu` mod are not in this repo, and `install.sh` does not add them. Without the themes, pick others in Herdr or name your own in the layout.
- `install.sh` adds `layout:loomr` keys only by copying an existing `layout:flockbook` or `layout:loomr-flockbook` section. Without Flockbook there is none, so add the keys yourself, as `loomr.<command>`: `terminal`, `sidebar`, `settings`, `resources`, `find`, `find-next`, `find-prev`, `text-smaller`, `text-larger`, `text-default`, `move-left`, `move-right`.
- The file picker is macOS only. On Linux the `+` is not drawn; drop or paste files instead.

**What a fresh build gets wrong**

- Rows of the chat's virtual list cannot hold click handlers. The hover Quote button is an overlay placed over the list from the row's computed position, and fold chips and pictures are found by hit-testing the click.
- The list needs row heights before layout. `estimate.js` guesses them from the text; a guess that is too low cuts the row, so it leans high.
- Slash completion reads the cursor with `TextareaState.selected_range()`. Looking only at the end of the text breaks it in the middle of a message.
- Lead markers come in two kinds, in `.state/orchestrators/`. A guarded one makes its terminal a Lead. `{ "guard": false, "name": ... }` only carries a custom name and must never make a Lead or arm the guard.
- Do not stop the left press on the chat's content: the text can then no longer be selected.
- An open overlay cannot be resized, so Resources opens a new window at the new size and then closes the old one.
- Stock `mods/flockbook` is never edited. Loomr is its own mod beside it, and shares only Flockbook's `config.json` and helper.

**Limits and dead ends**

- With the two Flockbook themes, `blocked` is the same color as the text, so the right panel is monochrome and its Inbox count is not red. The one exception is a worker stuck on a terminal prompt, always `#e5484d`. A theme with its own `blocked` color brings the red back.
- Keys copied from Flockbook include `loomr.needs` and `loomr.overview`. They do nothing here.
- The panel refreshes every 5 seconds and when the ledger changes; the chat asks every 2 seconds.
- A third panel view, `okr`, has no tab. Only a `spec01-panel.okr` key or `herdr-app do spec01-panel.okr` opens it.
- `preview.png` is Loomr's web page (`loomr serve`) with demo data. It has the same three columns, but details differ from the desktop layout: the logo, the `All Workspaces` row and the decision card inside the chat are web only. In the desktop layout, thread decisions are answered in the Inbox; the chat's cards are the agent's own approvals and questions.

## Done when

- `herdr-app check mods/loomr` prints `check passed`.
- `herdr-app check mods/spec01-panel` prints `check passed`. Run `./install.sh` first: without `kit/` it fails on `./kit/tokens.js`.
- `./scripts/harness.sh check` ends `GREEN` and names the commit.
- `herdr-app do layout.switch --name loomr` shows the sidebar, the chat and the Inbox side by side.
- A worker that stops on a permission prompt puts a red `!` on its row and its workspace. Folding the workspace keeps the second one. Both go once you answer and the worker runs on.
- The `Lead` pill hides every workspace without a live Lead, and a second click brings them back.
- Double-clicking a Lead, typing a name and pressing Enter renames it in the sidebar; an empty name brings the default back.
- Clicking an option in the Inbox sends it to the worker, and `loomr show <thread>` lists the reply.
- Typing `/` in the middle of a message opens the command list, and Tab completes that word only.
