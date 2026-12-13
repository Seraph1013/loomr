<p align="right"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>

# Loomr

An event-sourced control plane for running AI coding agents: you talk to one **Lead**, it hands tickets to workers, and every ticket lives as an auditable thread.

## 1. What is Loomr

Loomr runs two loops: in the outer loop you steer a single **Lead** by chat, and in the inner loop the Lead splits work into **threads** and launches **workers** (Claude Code, AGY, Pi, Codex) in their own git worktrees. A thread is an append-only chain of facts (intent, dispatch, progress, evidence, blocked, verify) that is never edited. There is no "Done" button: a thread is only ever `VERIFIED` (a passing `verify` matched its evidence commit), `WITHDRAWN` or `SUPERSEDED`. **Chat is the walkie-talkie, the Thread is the ledger.**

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

## 2. Prerequisites & install

| Need | Why |
| --- | --- |
| macOS or Linux | the installer is POSIX `sh` |
| [Bun](https://bun.sh) | required: `install.sh` compiles `cli/feed.js` into `bin/loomr` |
| Herdr + `hc` | the desktop app and its terminal CLI: live worker terminals, the `loomr` layout |
| Claude Code (`claude`), AGY (`agy`), Pi (`pi`) | optional: whichever agents you want as Lead or workers |

Clone into `~/loomr` (the ledger lives at `~/loomr/.state/feed-v2.jsonl`) and install:

```sh
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh
```

`install.sh` builds `bin/loomr`, links it to `~/.local/bin/loomr` (plus the aliases `loom` and `feed`; make sure `~/.local/bin` is on your `PATH`), links Loomr's layouts, themes and mods into `~/.config/herdr-app`, installs the `loomr guard` hooks into `~/.claude/settings.json`, and links the `loomr` and `lead` skills into `~/.claude/skills` / `~/.agents/skills` when those folders exist. It is safe to re-run.

**The Herdr desktop mod comes with it.** The native `loomr` mod that draws the `loomr` Herdr layout (sidebar, chat, Resources) lives in this repo at `mods/loomr`, so there is nothing else to clone: `install.sh` links it to `~/.config/herdr-app/mods/loomr` and links `layouts/loomr.json` beside it. `LOOMR_MOD_SRC=<dir> ./install.sh` points the link at another copy of the mod instead.

## 3. Three-minute quickstart

**Start a Lead in your repo:**

```sh
cd ~/your-repo
loomr lead                         # agy by default (or set LOOMR_LEAD_AGENT)
loomr lead --agent claude --model opus
```

`loomr lead` takes `--agent agy|claude|pi` and `--model <m>`, warm-starts the agent with the repo's L0 brief, and arms the guard for its session (inside a Herdr `hc` terminal; with `--agent claude` anywhere), so the Lead splits and dispatches work instead of editing business code. With `claude` it also denies `Edit`, `Write` and `NotebookEdit`. One repo has one Lead: while another is live there, `loomr lead` refuses and names it; `--force` starts a second one, for a handoff. `loomr lead rename <terminal> --name <label>` names a live one, as does a double click on it in the web rail or the Herdr sidebar. The old `loomr orch` and `LOOMR_ORCH_AGENT` still work as aliases.

**Pick your screen:**

- **Desktop:** switch Herdr to the `loomr` layout.
- **Phone / tablet / another computer:** run `loomr serve` and open `http://127.0.0.1:4200`. Over Tailscale, use `loomr serve --host <tailnet IP>`, or keep `127.0.0.1` behind `tailscale serve`. There is no login: your tailnet is the access boundary. The page's **Chat** talks straight to the Lead already running in Herdr; you can attach images (PNG, JPEG, WebP, GIF) and tap any picture to open it in a lightbox.

**How you work, three tabs:**

| Tab | What it holds |
| --- | --- |
| **Chat** | your 1v1 line to the Lead: steer it, send screenshots |
| **Inbox** | only the decisions blocked on you, with one-click answer buttons; `1d` / `3d` snooze hides one until it expires |
| **Threads** | Active threads as full cards; every other group folded to one-line titles that open on click; one `Quote` action drops a thread into the Chat composer |

## 4. Everyday commands

| Command | What it does |
| --- | --- |
| `loomr lead` | start the repo's Lead here (`--agent agy\|claude\|pi`, `--model <m>`; `--force` beside a live one) |
| `loomr ls` | list threads, blocked first; `--all` adds retired ones |
| `loomr show <T>` | a thread's status and event chain; `--since <cursor>` for only what is new |
| `loomr post --repo <r> --title "..." --launch` | post a thread and start a worker in its own worktree (`--launch` with the default `claude` worker needs `--model <m>`) |
| `loomr reply <T> --kind evidence\|blocked` | a worker hands in evidence (`--cmd "..." --exit 0 --head <sha>`) or asks you (`--blocked-kind needs_input\|awaiting_approval --option A --option B`) |
| `loomr verify --repo <r> --head <sha> --cmd "..." --exit 0 --retire` | record a verify of that commit; a pass marks matching threads `VERIFIED`, `--retire` then reclaims their worker terminal and worktree |
| `loomr withdraw <T>` | drop a thread for good (a fact, not a deletion) |
| `loomr serve` | the web / mobile page on `127.0.0.1:4200` (`--host`, `--port`) |

Example round trip:

```sh
loomr post --repo your-repo --title "Fix login redirect" --body "Done when bun test passes" --launch --model opus
loomr ls
loomr show <T>
loomr verify --repo your-repo --head <sha> --cmd "bun test" --exit 0 --retire
```

`loomr --help` prints every command and flag.

## 5. Clean, zero-residue uninstall

```sh
./uninstall.sh --dry-run       # print every item it would remove or restore; change nothing
./uninstall.sh                 # undo install.sh, item by item; keeps .state (your threads and history)
./uninstall.sh --purge-state   # also delete .state, bin/ and Herdr's data for Loomr's mods
```

It removes only what `install.sh` added: symlinks that point into a Loomr checkout (or the linked `loomr` mod), the `loomr-flockbook` copy that carries Loomr's own mark, the three `loomr guard` hooks, the two `keys.json` entries, and the `com.local.loomr-serve` launchd service if present. **It never touches stock Herdr mods (Flockbook's own `mods/flockbook` included) or any of your other files**: anything it does not recognise is printed as `keep` and left alone.

## 6. Golden Path: the harness

Acceptance and release scripts are executable contracts: they live in the repo and are versioned with the code they accept. `scripts/harness.sh` is the **Golden Path**, the one default way to accept and close out work here; never replace it with hand-assembled commands. Any repo can adopt the same contract:

| Contract | Rule |
| --- | --- |
| `check` | read-only acceptance, in any checkout or worktree; green only if the checkout did not change during the run |
| `ship` | close-out from the main checkout: `check` first, then install, restart and a live probe; merge, retire and push are opt-in flags. Safe to rerun |
| `GREEN` | exit 0, at most 1 KB on stdout: one line per stage, and the commit it holds for. Uncommitted paths are called out as no evidence |
| `RED` | stops at the first breach, at most 2 KB on stderr: stage, breach, key log lines, log path. Exit 1 is a broken contract, exit 2 a missing precondition or bad argument |
| Drift & Stop-the-line | when the repo or environment outgrows the contract, fail fast and stop: fix the contract and its regression test first, then rerun. Never bypass it |
| Contract Ratcheting | every pitfall and drift tightens into an executable contract locked by a test. An outdated rule goes only by Contract Pruning: contract and test changed in one commit |

```sh
scripts/harness.sh check                                    # what a worker hands in as evidence
scripts/harness.sh ship --merge <branch> --retire [--push]  # what the Lead closes out with
```

---

Agent protocol, event fields and status rules: [AGENT.md](AGENT.md).
License: [MIT](LICENSE), Copyright (c) 2026 victorGPT.
Credits: the `loomr` Herdr mod (`mods/loomr`) is built on [Flockbook](https://github.com/minchenlee/flockbook) by Minchen Lee (MIT, see [mods/loomr/LICENSE](mods/loomr/LICENSE)), and talks to agents through Flockbook's `flockbook-modfeed` helper.
