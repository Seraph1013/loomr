<p align="right"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>

<h3 align="center">An AI agent orchestration system built on Herdr-Core — one Lead, parallel workers, and an auditable ledger of every decision and proof.</h3>

<div align="center">

Built on [Herdr](https://herdr.dev) ([herdr-core / hc](https://github.com/herdrdev/herdr-core)) · Desktop mod forked from [Flockbook](https://github.com/minchenlee/flockbook) (MIT)

</div>

<p align="center">
  <a href="#three-minute-quickstart"><b>Quickstart</b></a> ·
  <a href="#methodology-how-loomr-orchestrates-agents"><b>Methodology</b></a> ·
  <a href="#everyday-commands"><b>Commands</b></a> ·
  <a href="#clean-zero-residue-uninstall"><b>Uninstall</b></a>
</p>

<p align="center"><img src="assets/readme-hero.png" width="960" alt="The Loomr workbench: workspaces and live workers on the left, the Lead chat with a pending decision in the middle, threads on the right"></p>

<p align="center"><sub>The real Loomr web UI, filled with demo data.</sub></p>

## See Loomr in action

### 1. One Lead, parallel workers

Tell one Lead what you want. It splits the work into threads and runs Claude Code, AGY, Codex or Pi on them, each in its own git worktree, so parallel workers never edit the same checkout.

The left rail shows every workspace, its Lead and its workers as they run. A red `!` marks the one that is waiting for you; everything else can be left alone.

### 2. A Lead chat without the noise

Orchestrate over raw `hc` (`herdr-core`) and everything lands in the Lead's window: worker updates, `<hc from="...">` notifications, tool calls. Your own conversation gets buried.

**Quiet Lead chat** folds each run of that background traffic into one small chip, such as `2 notes · 4 quiet tool calls`. Click it when you want the details. What stays on screen is your 1:1 conversation with the Lead and the approval cards that need you. It is on by default, in both the Herdr desktop mod and the web workbench.

### 3. One-click decisions, from desk or phone

A worker that needs a ruling does not stall in a hidden terminal. Its question becomes a card in both Chat and Inbox, with the options spelled out and the recommended one marked. One tap sends your answer to the worker and records it on the thread. It works the same in Herdr on your desktop and in the web page on your phone.

<p align="center"><img src="assets/readme-mobile.png" width="320" alt="Loomr on a phone: a decision card with two options, one recommended, above the message box"></p>

### 4. Proof before "Done"

There is no "Done" button. A worker hands in evidence: the command, its exit code and the commit it ran on. The thread becomes `VERIFIED` only when a passing check is recorded for that same commit. Open any thread to read the whole chain, from intent to proof.

<p align="center"><img src="assets/readme-ledger.png" width="900" alt="A verified thread opened to its event chain: intent, dispatched, progress, and evidence with command, exit 0 and commit"></p>

## Three-minute Quickstart

### Option A: Let your AI agent install it

Paste this into Claude Code, Codex, AGY or Pi:

```text
Install Loomr on this machine, step by step. If a step fails or prints "refuse:", stop and show me the output.

1. Check that `hc --version` and `bun --version` both work.
   - No hc: on macOS/Linux run `curl -fsSL https://releases.herdr.dev/core/install.sh | sh`; on Windows,
     install herdr-core (hc) for Windows as described at https://github.com/herdrdev/herdr-core
   - No bun: install it from https://bun.sh
   - Remind me to get the Herdr desktop app from https://herdr.dev if I want the desktop layout.
2. Clone https://github.com/victorGPT/loomr.git into ~/loomr. If that is already a Loomr checkout,
   run `git pull --ff-only` in it instead. Then run ./install.sh there (on Windows PowerShell, run .\install.ps1).
3. Make sure ~/.local/bin is on my PATH, then run `loomr config`. Tell me which agent and model
   the Lead and the workers will use. If it says the worker model is unset, ask me which model
   I want and save it with `loomr config set worker.model <model>`.
4. Do not start the Lead yourself. Give me the exact command to run in a Herdr terminal:
   `cd <my repo> && loomr lead`, with --agent only if I want a different agent from the default.
```

When it is done, run the command it gives you, then open your screen as in step 4 of [Option B](#option-b-install-by-hand).

### Option B: Install by hand

**Install Herdr and `herdr-core` (`hc`) first, then Loomr and its Herdr mod.** Loomr does not bundle either one: `hc` keeps the agent terminals live and persistent, and the Herdr desktop app hosts the `loomr` mod.

You also need macOS, Linux, or Windows 10/11 x64 (native, no WSL), and at least one agent CLI: Claude Code (`claude`), AGY (`agy`), Codex (`codex`) or Pi (`pi`). Any of them can lead or work.

**1. Install Herdr & `hc` first**

- **Herdr desktop app:** get it from [herdr.dev](https://herdr.dev).
- **`herdr-core` (`hc`):** run the macOS/Linux installer below (on Windows, install the Windows `herdr-core` build from its [release page](https://github.com/herdrdev/herdr-core)), then check that `hc --version` answers.
- **[Bun](https://bun.sh):** required, builds the `loomr` binary.

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

**2. Install Loomr (CLI + Herdr mod)**

macOS or Linux:

```sh
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh
```

Windows 10/11 x64 (Windows PowerShell 5.1 or PowerShell 7+, no WSL, Git Bash or Administrator shell needed):

```powershell
cd $HOME
git clone https://github.com/victorGPT/loomr.git loomr
cd loomr
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` builds `bin\loomr.exe` with Bun and puts `loomr.exe`, `loom.exe` and `feed.exe` in `%USERPROFILE%\.local\bin`, writing `%USERPROFILE%\.config\herdr-app\loomr\paths.json` so the Herdr desktop app finds the CLI even before a new terminal picks up `PATH`. Add that folder to your User `PATH` with `.\install.ps1 -AddToPath`, or follow the note it prints (it only reads `PATH` unless `-AddToPath` is given; `-NoPathEdit` silences it entirely). Layouts and themes are copied into `%USERPROFILE%\.config\herdr-app`, not linked, so **after a `git pull` run `.\install.ps1` again** to refresh the copies, the `mods\loomr` junction and the chat helper. The chat helper is a native `flockbook-modfeed.exe`: `install.ps1` compiles `cli\modfeed.js` with Bun, or downloads it SHA-256-verified when `FLOCKBOOK_RELEASE_URL` is set; pass `-SkipModfeed` (or set `LOOMR_SKIP_MODFEED=1`) offline. `-HerdrAppHome <dir>`, `-BinDir <dir>` and `-ModSrc <dir>` override the default locations.

This one clone holds both the CLI and the `loomr` mod. Keep it at `~/loomr` (`$HOME\loomr` on Windows): the ledger lives there, in `.state/feed-v2.jsonl`. Make sure `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows) is on your `PATH`.

**3. Start a Lead in your repo**, inside a Herdr terminal

```sh
cd ~/your-repo
loomr lead          # uses an agent CLI you have installed; or pick one: --agent claude|agy|codex|pi
```

The same commands run in Windows PowerShell once `%USERPROFILE%\.local\bin` is on your `PATH`.

**4. Open your screen**

- **Desktop:** switch Herdr to the `loomr` layout (on Windows, re-run `.\install.ps1` after a `git pull` so the copied `loomr.json` layout and themes are up to date).
- **Phone, tablet or another computer:** run `loomr serve` and open `http://127.0.0.1:4200`. To reach it from other devices over Tailscale, use `loomr serve --host <tailnet IP>`, or keep `127.0.0.1` behind `tailscale serve`. There is no login: your tailnet is the access boundary.

Then tell the Lead what you want to ship.

| Tab | What it holds |
| --- | --- |
| **Chat** | your direct line to the Lead; send text and screenshots |
| **Inbox** | only the decisions waiting on you; snooze one for `1d` or `3d` and it comes back |
| **Threads** | every piece of work, searchable; `Quote` drops one into the Chat composer |

<details>
<summary><b>What <code>install.sh</code> changes on your machine</b></summary>

- Builds `bin/loomr` and links it to `~/.local/bin/loomr`, plus the aliases `loom` and `feed`.
- Links Loomr's layouts, themes and mods into `~/.config/herdr-app`. The native `loomr` Herdr mod ships in this repo at `mods/loomr`, so there is nothing else to clone; `LOOMR_MOD_SRC=<dir> ./install.sh` links another copy instead.
- Installs the `flockbook-modfeed` chat helper (SHA256-verified, from the [Flockbook release](https://github.com/minchenlee/flockbook/releases/latest)) into `~/.config/herdr-app/flockbook/bin` if it is missing. Only that binary: no Flockbook mod, layout or theme. Offline, run `LOOMR_SKIP_MODFEED=1 ./install.sh`; Chat cannot read agent sessions until you run `./install.sh` again without it.
- Adds the `loomr guard` hooks to `~/.claude/settings.json`.
- Links the `loomr` and `lead` skills into `~/.claude/skills` and `~/.agents/skills` when those folders exist.

It is safe to re-run, and [uninstall](#clean-zero-residue-uninstall) undoes it item by item.

</details>

<details>
<summary><b>What <code>install.ps1</code> changes on Windows</b></summary>

- Builds `bin\loomr.exe` and installs `loomr.exe`, `loom.exe` and `feed.exe` in `%USERPROFILE%\.local\bin`, recording them in `.loomr-bin-manifest.json`; it refuses to overwrite a binary it did not install.
- Compiles `flockbook-modfeed.exe` with Bun into `%USERPROFILE%\.config\herdr-app\flockbook\bin` (or downloads the Windows release asset named by `FLOCKBOOK_RELEASE_URL`, SHA-256 verified) and marks it with `.loomr-installed`. Only that binary: no Flockbook mod, layout or theme.
- Links `mods\loomr` and every `mods\spec01-*` as directory junctions (no Administrator shell needed; `spec01-kit\*.js` is copied into each mod's `kit\` folder) and runs `mods\loomr-flockbook\patch.js` when Flockbook is installed.
- Copies `layouts\*.json` and `themes\*.json` into `%USERPROFILE%\.config\herdr-app` (layouts/themes are copies on Windows, so re-run `.\install.ps1` after `git pull`), records them in `.loomr-manifest.json`, and adds `layout:loomr` to `keys.json` if it is missing.
- Writes `%USERPROFILE%\.config\herdr-app\loomr\paths.json` so the Herdr GUI finds `loomr.exe` before a new terminal refreshes `PATH`.
- Adds the `loomr guard` hooks to `~/.claude/settings.json` and junctions the `loomr` and `lead` skills into `~/.claude/skills` and `~/.agents/skills` when those folders exist.

It is safe to re-run, and [uninstall](#clean-zero-residue-uninstall) undoes it item by item.

</details>

### Configure your agents & models

With no configuration, Loomr uses an agent CLI it finds on your `PATH`: the Lead takes the first of `agy`, `claude`, `codex`, `pi`; workers take the first of `claude`, `codex`, `agy`, `pi`. To choose for yourself, paste one of these into `~/.config/loomr/config.json` (create it if it is missing):

**Claude Code only**

```json
{
  "lead":   { "agent": "claude", "model": "opus" },
  "worker": { "agent": "claude", "model": "opus" }
}
```

**Codex only**

```json
{
  "lead":   { "agent": "codex" },
  "worker": { "agent": "codex" }
}
```

**AGY only**

```json
{
  "lead":   { "agent": "agy" },
  "worker": { "agent": "agy" }
}
```

**Mixed: AGY leads, Claude Code works (or put `codex` there)**

```json
{
  "lead":   { "agent": "agy" },
  "worker": { "agent": "claude", "model": "opus" }
}
```

`model` is optional, and without it the CLI uses its own default. The exception is a `claude` worker, which needs a model here or as `--model`.

```sh
loomr config                          # what the Lead and workers will run, and where each value comes from
loomr config set worker.agent codex   # change one value without opening the file
```

- **Order, highest first:** `--agent` / `--model`, then `LOOMR_LEAD_AGENT`, `LOOMR_LEAD_MODEL`, `LOOMR_WORKER_AGENT`, `LOOMR_WORKER_MODEL`, then the config file (`LOOMR_CONFIG` points to another one), then `PATH`.
- **A model stays with its agent.** With the Claude Code setup above, `loomr lead --agent codex` runs Codex on its own default model, not on `opus`.
- **Cross-vendor mix-ups are blocked.** `--agent agy --model claude-opus-5-5-high` stops with an error that names the right agent, before any thread or worker is created. Pi runs models from many vendors, so it is not checked.

## Methodology: how Loomr orchestrates agents

Running one coding agent is easy. Running five means five terminals to watch, questions you find an hour late, and "all tests pass" with nothing behind it. Loomr runs the work in two loops: in the outer loop you steer the Lead by chat; in the inner loop the Lead hands threads to workers and checks what comes back.

```
  You ──── Chat ────▶ Lead ── loomr post --launch ──▶ Worker (own worktree)
   ▲                       ▲                                        │
   │ Inbox                 │ evidence                               │ loomr reply
   │ (blocked on you)      │                                        ▼
   └───────────────────────┴──────────── Thread ◀── progress · evidence · blocked
                                          (append-only ledger)
                                               │
                                     loomr verify ──▶ VERIFIED
```

Six principles shape both loops. The CLI, its guard hooks and the harness enforce what code can check; two short skills, [`skills/lead`](skills/lead/SKILL.md) and [`skills/loomr`](skills/loomr/SKILL.md), set the rules for the rest.

1. **Mission Command, not micromanagement.** The Lead hands off the starting state, machine-checkable acceptance and disjoint `OWNS` / `MUST NOT TOUCH` boundaries; the worker owns the "how" in an isolated git worktree. `loomr guard` stops the Lead from editing business code itself.
2. **Management by Exception.** Reversible decisions belong to the worker. Only irreversible actions (production deploys, secrets, external commitments) and product or taste calls reach you, as `blocked` cards you settle in one click.
3. **One generalist Lead, pluggable skills.** Splitting a frontier model into PM, frontend and backend role-play agents only fractures its context. Each repo gets one all-purpose Lead (`loomr lead` refuses a second), and domain rules plug in as skills and repo harnesses.
4. **Chat is the walkie-talkie, the Thread is the ledger.** Raw chat stays in the session as a cold archive, so rejected ideas never pollute downstream agents. Facts (`intent`, `decision`, `evidence`, `verify`) go into an append-only ledger that agents read by Progressive Disclosure, only as deep as they need: L0 `brief` → L1 `show --since` → L2 `body`.
5. **`HEAD`-bound attestation.** A thread's status is derived from its facts, never set by hand: `VERIFIED` takes a passing `loomr verify` on the very commit the evidence names. A 2-round circuit breaker ends retry loops: after two failed rounds the Lead must fix the criteria or boundaries, or raise `blocked`.
6. **Golden Path & Contract Ratcheting.** Acceptance and release are executable contracts, versioned with the code they accept. On contract drift, Drift & Stop-the-line: fix the contract and its test together, never bypass it. Every pitfall ratchets into a test-locked rule, which leaves only by Contract Pruning.

In this repo the Golden Path is `scripts/harness.sh`, and any repo can adopt the same contract:

| Contract | Rule |
| --- | --- |
| `check` | read-only acceptance in any checkout or worktree; this is what a worker hands in as evidence |
| `ship` | close-out from the main checkout: `check`, install, restart, live probe; `--merge <branch>`, `--retire` and `--push` are opt-in |
| `GREEN` / `RED` | `GREEN` names the commit it holds for; `RED` stops at the first breach and names the stage and the log |

## Everyday commands

The Lead and its workers run most of these for you. They are plain CLI commands, so you can run them too.

| Command | What it does |
| --- | --- |
| `loomr lead` | start the repo's Lead here (`--agent agy\|claude\|codex\|pi`, `--model <m>`, `--name <label>`) |
| `loomr ls` | list threads, blocked first; `--all` adds retired ones |
| `loomr show <T>` | a thread's status and event chain; `--since <cursor>` for only what is new |
| `loomr post --repo <r> --title "..." --launch --model <m>` | post a thread and start a worker in its own worktree |
| `loomr reply <T> --kind evidence\|blocked` | hand in evidence (`--cmd "..." --exit 0 --head <sha>`) or ask for a decision (`--blocked-kind needs_input\|awaiting_approval --option A --option B`) |
| `loomr verify --repo <r> --head <sha> --cmd "..." --exit 0 --retire` | record a check of that commit; a pass makes matching threads `VERIFIED`, and `--retire` reclaims their terminals and worktrees |
| `loomr withdraw <T>` | drop a thread for good (a new fact, not a deletion) |
| `loomr serve` | the web and mobile page on `127.0.0.1:4200` (`--host`, `--port`) |

A full round trip by hand:

```sh
loomr post --repo your-repo --title "Fix login redirect" --body "Done when bun test passes" --launch --model opus
loomr ls
loomr show <T>
loomr verify --repo your-repo --head <sha> --cmd "bun test" --exit 0 --retire
```

Good to know about `loomr lead`:

- A repo has one Lead. While one is live, a second `loomr lead` refuses and names it; `--force` starts another, for a handoff.
- Without `--agent` it follows [your configuration](#configure-your-agents--models), else `agy` when that is installed. With `claude`, `Edit`, `Write` and `NotebookEdit` are denied as well.
- Rename a live Lead with `loomr lead rename <terminal> --name <label>`, or double-click it in the web rail or the Herdr sidebar.
- The older `loomr orch` and `LOOMR_ORCH_AGENT` still work as aliases.

`loomr --help` prints every command and flag.

## Clean, zero-residue uninstall

```sh
./uninstall.sh --dry-run       # print every item it would remove or restore; change nothing
./uninstall.sh                 # undo install.sh, item by item; keeps .state (your threads and history)
./uninstall.sh --purge-state   # also delete .state, bin/ and Herdr's data for Loomr's mods
```

On Windows 10/11 x64 (PowerShell):

```powershell
.\uninstall.ps1 -DryRun       # print every item it would remove; change nothing
.\uninstall.ps1               # undo install.ps1, item by item; keeps .state
.\uninstall.ps1 -PurgeState   # also delete .state, bin\ and Herdr's data for Loomr's mods
```

It removes only what Loomr added: symlinks that point into a Loomr checkout (or the linked `loomr` mod), the `loomr-flockbook` copy that carries Loomr's own mark, the `loomr guard` hooks, its two `keys.json` entries, and the `com.local.loomr-serve` launchd service if present. It removes the `flockbook-modfeed` chat helper only if Loomr installed it and Flockbook itself has not been installed since. **It never touches stock Herdr mods (Flockbook's own `mods/flockbook` included) or any of your other files.** Anything it does not recognise is printed as `keep` and left alone. Your `~/.config/loomr/config.json`, if you made one, also stays.

On Windows, `uninstall.ps1` never recurses through a junction: a Loomr junction is unlinked with `[System.IO.Directory]::Delete(path, false)`, so the checkout it points at is untouched, and a junction that does not point into a Loomr checkout (or the `loomr` mod) is printed as `keep`. Copied layouts and themes are removed only when they are listed in `.loomr-manifest.json` with the recorded SHA-256; a file you modified is kept. `flockbook-modfeed.exe` is removed only with its `.loomr-installed` mark, and the binary is kept if Flockbook itself installed it (`flockbook\install.json`). The `loomr`/`loom`/`feed` aliases in `%USERPROFILE%\.local\bin` are removed only when listed in `.loomr-bin-manifest.json`; other files there, stock `mods\flockbook`, your layouts/themes/`keys.json` and `~/.config/loomr/config.json` stay.

## Built on & Credits

- **[Herdr](https://herdr.dev) & [`herdr-core` (`hc`)](https://github.com/herdrdev/herdr-core)**: the persistent terminal runtime and desktop host that runs Loomr's live agent sessions and its native `loomr` mod.
- **[Flockbook](https://github.com/minchenlee/flockbook)** by Minchen Lee (MIT, see [`mods/loomr/LICENSE`](mods/loomr/LICENSE)): the upstream project Loomr's native Herdr mod (`mods/loomr`) is forked from. `mods/loomr-flockbook` is a patch that builds a Loomr variant of the Flockbook you have installed. Chat also reads agent sessions through Flockbook's `flockbook-modfeed` helper, which `install.sh` downloads from Flockbook's release when it is missing (on Windows, `install.ps1` builds the native `flockbook-modfeed.exe` with Bun, or downloads and SHA-256-verifies the Windows release asset named by `FLOCKBOOK_RELEASE_URL`).
- **Loomr** adds the append-only thread ledger (`feed-v2.jsonl`), the Lead/Worker orchestration protocol and CLI, the single-Lead guard, the mobile and web workbench, and the `scripts/harness.sh` Golden Path contract.

---

Agent protocol, event fields and status rules: [AGENT.md](AGENT.md).
License: [MIT](LICENSE), Copyright (c) 2026 victorGPT.
