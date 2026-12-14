<p align="right"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>

<h3 align="center">An AI agent orchestration system built on Herdr-Core — one Lead, parallel workers, and an auditable ledger of every decision and proof.</h3>

<div align="center">

Built on [Herdr](https://herdr.dev) ([herdr-core / hc](https://github.com/herdrdev/herdr-core)) · Desktop mod forked from [Flockbook](https://github.com/minchenlee/flockbook) (MIT)

</div>

<p align="center">
  <a href="#three-minute-quickstart"><b>Quickstart</b></a> ·
  <a href="#why-loomr-and-how-it-works"><b>How it works</b></a> ·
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

**Install Herdr and `herdr-core` (`hc`) first, then Loomr and its Herdr mod.** Loomr does not bundle either one: `hc` keeps the agent terminals live and persistent, and the Herdr desktop app hosts the `loomr` mod.

You also need macOS or Linux, and at least one agent CLI: Claude Code (`claude`), AGY (`agy`), Codex (`codex`) or Pi (`pi`). Any of them can lead or work.

**1. Install Herdr & `hc` first**

- **Herdr desktop app:** get it from [herdr.dev](https://herdr.dev).
- **`herdr-core` (`hc`):** run the installer below, then check that `hc --version` answers.
- **[Bun](https://bun.sh):** required, builds the `loomr` binary.

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

**2. Install Loomr (CLI + Herdr mod)**

```sh
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh
```

This one clone holds both the CLI and the `loomr` mod. Keep it at `~/loomr`: the ledger lives there, in `.state/feed-v2.jsonl`. Make sure `~/.local/bin` is on your `PATH`.

**3. Start a Lead in your repo**, inside a Herdr terminal

```sh
cd ~/your-repo
loomr lead --agent claude          # or agy (the default), codex or pi
```

**4. Open your screen**

- **Desktop:** switch Herdr to the `loomr` layout.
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

## Why Loomr, and how it works

Running one coding agent is easy. Running five means five terminals to watch, questions you find an hour late, and "all tests pass" with nothing behind it. Loomr gives that work one person to talk to and one record to trust.

It runs two loops. In the outer loop you steer the Lead by chat. In the inner loop the Lead hands threads to workers and checks what comes back.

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

**Chat is the walkie-talkie, the Thread is the ledger.** Chat is for steering and can be forgotten. A thread is an append-only chain of facts (intent, dispatch, progress, evidence, blocked, decision) that is never edited. Its status is derived from those facts, so nobody can set it by hand. Work that is dropped or replaced ends as `WITHDRAWN` or `SUPERSEDED`, and stays on the record.

**One all-purpose Lead, pluggable skills.** There is no cast of agent roles to configure. The Lead's working rules are a skill ([`skills/lead`](skills/lead/SKILL.md)), and workers follow another ([`skills/loomr`](skills/loomr/SKILL.md)). To specialise either, add skills to the agent you already use. `loomr guard` keeps the Lead splitting and dispatching work instead of editing business code itself.

**Golden Path: acceptance is a script, not an opinion.** In this repo, `scripts/harness.sh` is the one default way to accept and close out work, versioned with the code it accepts. Any repo can adopt the same contract:

| Contract | Rule |
| --- | --- |
| `check` | read-only acceptance in any checkout or worktree; this is what a worker hands in as evidence |
| `ship` | close-out from the main checkout: `check`, install, restart, live probe; merge, retire and push are opt-in |
| `GREEN` / `RED` | `GREEN` names the commit it holds for; `RED` stops at the first breach and names the stage and the log |
| Drift & Stop-the-line | when the repo outgrows the contract, stop, fix the contract and its test, then rerun; never bypass it |
| Contract Ratcheting | every pitfall becomes a rule locked by a test; an outdated rule leaves only by Contract Pruning, contract and test in one commit |

```sh
scripts/harness.sh check
scripts/harness.sh ship --merge <branch> --retire [--push]
```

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
- The default agent is `agy`; set `LOOMR_LEAD_AGENT` to change it. With `claude`, `Edit`, `Write` and `NotebookEdit` are denied as well.
- Rename a live Lead with `loomr lead rename <terminal> --name <label>`, or double-click it in the web rail or the Herdr sidebar.
- The older `loomr orch` and `LOOMR_ORCH_AGENT` still work as aliases.

`loomr --help` prints every command and flag.

## Clean, zero-residue uninstall

```sh
./uninstall.sh --dry-run       # print every item it would remove or restore; change nothing
./uninstall.sh                 # undo install.sh, item by item; keeps .state (your threads and history)
./uninstall.sh --purge-state   # also delete .state, bin/ and Herdr's data for Loomr's mods
```

It removes only what Loomr added: symlinks that point into a Loomr checkout (or the linked `loomr` mod), the `loomr-flockbook` copy that carries Loomr's own mark, the `loomr guard` hooks, its two `keys.json` entries, and the `com.local.loomr-serve` launchd service if present. It removes the `flockbook-modfeed` chat helper only if Loomr installed it and Flockbook itself has not been installed since. **It never touches stock Herdr mods (Flockbook's own `mods/flockbook` included) or any of your other files.** Anything it does not recognise is printed as `keep` and left alone.

## Built on & Credits

- **[Herdr](https://herdr.dev) & [`herdr-core` (`hc`)](https://github.com/herdrdev/herdr-core)**: the persistent terminal runtime and desktop host that runs Loomr's live agent sessions and its native `loomr` mod.
- **[Flockbook](https://github.com/minchenlee/flockbook)** by Minchen Lee (MIT, see [`mods/loomr/LICENSE`](mods/loomr/LICENSE)): the upstream project Loomr's native Herdr mod (`mods/loomr`) is forked from. `mods/loomr-flockbook` is a patch that builds a Loomr variant of the Flockbook you have installed. Chat also reads agent sessions through Flockbook's `flockbook-modfeed` helper, which `install.sh` downloads from Flockbook's release when it is missing.
- **Loomr** adds the append-only thread ledger (`feed-v2.jsonl`), the Lead/Worker orchestration protocol and CLI, the single-Lead guard, the mobile and web workbench, and the `scripts/harness.sh` Golden Path contract.

---

Agent protocol, event fields and status rules: [AGENT.md](AGENT.md).
License: [MIT](LICENSE), Copyright (c) 2026 victorGPT.
