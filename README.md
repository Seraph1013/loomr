<p align="right"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><img src="assets/loomr-logo.svg" width="160" alt="Loomr"></p>
<h2 align="center">High-speed rails for coding agents—machined so tight that four models can fly at full throttle without ever jumping the track.</h2>
<p align="center">A bullet train hits 320 km/h not by being cautious, but because every millimeter of rail, every switch, and every signal block is engineered in advance. Loomr lays that track in plain JavaScript: each agent flies down its own sandboxed lane, real test gates clear the next block, live probes verify every arrival, and your phone rings only when you pick the destination.</p>

<p align="center"><img src="assets/readme-hero.png" width="960" alt="Loomr workbench: workspaces and live workers left, Lead chat with a pending decision center, threads right"></p>

<p align="center">Loomr turns <strong>Lauren Tan (<code>@poteto</code>)</strong>'s <strong><code>pstack</code></strong> discipline — <em>encode lessons in structure, not prose; go deep before going parallel</em> — into 11,202 lines of plain JavaScript on your machine. No server cluster, no Docker stack, no supervisor LLM guessing whether the line ahead is clear. Every worker stays locked to its own OS-sandboxed worktree lane, while one embedded SQLite WAL file (<code>loomr.db</code>) interlocks every task with its commit SHA, test exit code, and human ruling.</p>

<p align="center">Built on <a href="https://herdr.dev">Herdr</a> (<a href="https://github.com/herdrdev/herdr-core"><code>hc</code></a>) · Desktop mod forked from <a href="https://github.com/minchenlee/flockbook">Flockbook</a> (MIT) · Inline Mermaid via <a href="https://github.com/obsidianmd/pele">Pele</a></p>

<p align="center"><a href="#walkthrough"><b>Walkthrough</b></a> · <a href="#quickstart"><b>Quickstart</b></a> · <a href="#how-it-works"><b>How it works</b></a> · <a href="#by-the-numbers"><b>Numbers</b></a> · <a href="#commands"><b>Commands</b></a> · <a href="#uninstall"><b>Uninstall</b></a></p>

<a id="walkthrough"></a>
## Watch a task move

**1. You talk to one Lead; every worker runs on its own sandboxed lane.** Open desktop Herdr or the mobile web cockpit and tell your repo's Lead what to build. Guard hooks block the Lead from editing source files or swallowing whole files at once (reads cap at 80 lines). Instead, the Lead opens a **thread**—a tracked task with an explicit `OWNS:` file list—and launches a coding agent inside a write-confined clone (`sandbox-exec` on macOS, `bwrap` on Linux). The worker cannot touch your main checkout or write directly to the ledger; its replies drop into a local outbox that the host drains into `loomr.db`.

<p align="center"><img src="assets/readme-mobile.png" width="320" alt="Loomr on a phone: a decision card with two options, one recommended, above the message box"></p>

**2. Irreversible choices land in your pocket.** Routine status chatter stays folded. When a change hits a critical file, an `L2` gate, or conflicting requirements, Loomr parks one card in **Inbox** with the exact options and commit SHA. One tap records your ruling and wakes the fleet. On mobile, a two-zone **Radial Ring** fans workspaces around your thumb and keeps Focus mode (hiding background chatter) and theme controls a flick away; desktop places Focus in the Chat header. Markdown replies render Mermaid diagrams inline as native-themed SVGs via [`obsidianmd/pele`](https://github.com/obsidianmd/pele).

<p align="center"><img src="assets/readme-ledger.png" width="900" alt="Verified thread event chain: intent, dispatched, progress, and evidence with command, exit 0 and commit SHA"></p>

**3. Proof beats prose, and live probes watch the landing.** A worker finishes with `loomr submit`, which commits, runs your repo's check script, and undoes the commit if anything fails. `loomr verify --thread <T> -- <command>` runs the acceptance command itself in a clean checkout holding that commit SHA and records the exit code and tree it saw in `loomr.db` (refusing unmeasured self-reports); for autonomous branches, [`cli/kernel.js`](cli/kernel.js) (202 LOC) checks `OWNS`, test integrity, and `main`'s own suite before anything merges. Changes that touch sensitive paths or merge multiple dependencies wait in **OBSERVING** until live probes confirm the running system holds.

<a id="quickstart"></a>
## Quickstart (3 minutes)

**Option A — Let your agent install it.** Paste into Claude Code, Codex, Antigravity (`agy`), or Pi:

```text
Install Loomr on this machine, step by step. If a step fails or prints "refuse:", stop and show me the output.
1. Check `hc --version` and `bun --version`. If missing: install hc via `curl -fsSL https://releases.herdr.dev/core/install.sh | sh`, bun from https://bun.sh, and remind me to grab the Herdr desktop app from https://herdr.dev if I want the desktop layout.
2. Clone https://github.com/victorGPT/loomr.git into ~/loomr (or `git pull --ff-only` if already cloned) and run `./install.sh` there.
3. Ensure ~/.local/bin is on PATH, run `loomr config`, and tell me the Lead/worker agent and model. If the worker model is unset, ask me which model I want and run `loomr config set worker.model <model>`.
4. Do not start the Lead yourself. Give me the exact command to run in a Herdr terminal: `cd <my repo> && loomr lead` (with --agent only if I want a non-default CLI).
```

**Option B — Wire it up by hand.** Requires macOS/Linux, [Herdr](https://herdr.dev) + [`hc`](https://github.com/herdrdev/herdr-core), [Bun](https://bun.sh), and any of `claude`, `codex`, `agy`, `pi`:

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh                                # 1. herdr-core (Herdr: herdr.dev, Bun: bun.sh)
cd ~ && git clone https://github.com/victorGPT/loomr.git && cd loomr && ./install.sh      # 2. CLI, Herdr mod, skills & guard hooks (~/.local/bin on PATH)
cd ~/your-repo && loomr init && loomr lead                                                # 3. lock .loomr/contract.json & boot Lead in Herdr
```

Switch Herdr to the `loomr` layout on desktop, or run `loomr serve` (`http://127.0.0.1:4200` or `--host <tailnet IP>`) for mobile and web.

| Tab | What happens there |
| --- | --- |
| **Chat** | Direct 1:1 line to your repo Lead; routine chatter and delta digests stay collapsed |
| **Inbox** | Strictly decisions and `L2` gates waiting on your tap |
| **Threads** | Every task in the ledger, searched via SQLite FTS5, with one-click quoting into Chat |
| **Outline** | Per-workspace scratchpad (`outlines/<repo>.md`) that feeds queued items to an idle Lead |

<details>
<summary><b>What <code>install.sh</code> touches</b></summary>

- Compiles `bin/loomr` and symlinks `~/.local/bin/loomr` (`loom`, `feed`).
- Links `layouts/loomr.json`, `mods/loomr`, and `mods/spec01-panel` into `~/.config/herdr-app`, plus the SHA256-verified `flockbook-modfeed` binary if missing.
- Installs `loomr guard` hooks/extensions for detected CLIs (`claude`, `agy`, `codex`, `pi`) and links the `loomr` and `lead` skills. Idempotent; `./uninstall.sh` reverses every link.

</details>

<details>
<summary><b>Configure agents, worker profiles &amp; autonomous tiers (<code>~/.config/loomr/config.json</code>)</b></summary>

### Configure your agents & models

Without config, Loomr picks the first CLI on `PATH`. Edit the file directly, run `loomr config set|apply`, or use **Settings → Edit with Lead**:

```json
{ "lead": { "agent": "claude", "model": "opus" }, "worker": { "agent": "claude", "model": "opus" } }
```
```json
{ "lead": { "agent": "codex" }, "worker": { "agent": "codex" } }
```
```json
{ "lead": { "agent": "agy" }, "worker": { "agent": "agy" } }
```
```json
{ "lead": { "agent": "agy" }, "worker": { "agent": "claude", "model": "opus" },
  "workers": [{ "name": "docs", "agent": "claude", "model": "sonnet", "when": "docs and small fixes" }, { "name": "deep", "agent": "codex" }],
  "auto": { "wip": 2, "l0": ["claude:opus"], "l1": ["claude:opus", "agy"] } }
```

Precedence: CLI flags → `LOOMR_*` env → `config.json` → `PATH`. `claude` workers require `model`; cross-vendor mismatches fail before launch (`pi` routes all vendors); `decision.provider` enables Gate 5's optional one-way brake. Run `loomr config --schema` to inspect every rule.

</details>

<a id="how-it-works"></a>
## How it works

### From `pstack` principles to executable code

Loomr turns Lauren Tan (`@poteto`)'s `pstack` rules into code that refuses shortcuts before they land:

| `pstack` principle | Executable code in Loomr |
| --- | --- |
| **Encode lessons in structure, not prose** *(Inverted Trust Pyramid)* | [`cli/guard.js`](cli/guard.js) blocks Lead file edits with `PreToolUse` / `Stop` hooks; [`tests/layers.test.js`](tests/layers.test.js), [`tests/acyclic.test.js`](tests/acyclic.test.js), and [`tests/purity.test.js`](tests/purity.test.js) police boundaries; the 2-strike Auto-Ratchet turns repeat pitfalls into regression tests. |
| **Prove it works — evidence over prose** *(Show Me Your Work)* | [`cli/kernel.js`](cli/kernel.js) (202 LOC) binds exact command, exit 0, and `HEAD` SHA against `main`; live `OBSERVING` probes ([`scripts/observe.sh`](scripts/observe.sh)) test the running service before unlocking downstream work. |
| **Guard the context window & cut prose** *(`/no-prose`)* | SQLite progressive disclosure (`brief --after <seq>`, 30-row `ls`, `show` signal folding + `OWNS:`, contentless FTS5 `snippet()`), an 80-line Lead read cap, and cache-warm prompt prefixes. |
| **Go deep before going parallel** *(100x invariants & property testing)* | `sandbox-exec` and `bwrap` confine workers to private clones; fail-closed `OWNS:` blocks stray edits; lock-free `orthogonalBatch` merges disjoint branches in parallel; 2,000-seed simulation ([`tests/dst.test.js`](tests/dst.test.js): 122,534 steps, 0 violations) hammers the loop. |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg" />
    <img src="assets/architecture-light.svg" width="960" alt="Loomr pure-code deterministic control plane architecture" />
  </picture>
</p>

| Layer | What it does |
| --- | --- |
| **1. One SQLite WAL ledger (`loomr.db`)** | `events`, `blobs`, materialized `threads` / `verifies` / `seats`, `kv`, `notify_queue`, `locks`, and `events_fts` commit atomically inside one `bun:sqlite` WAL file — zero JSONL, zero `flock`, zero Docker or Redis. `HEAD`-bound proofs, a 1-shot idle watchdog, and ≤ 400-byte delta digests (`[since last turn: ...]`) keep Lead prompt prefixes cache-warm without noise interrupts. |
| **2. Progressive disclosure in SQL** | **L0:** `loomr ls` pushes filters and a 30-row cap into SQL (`--limit 0` or `--json` for all), while `loomr brief --after <seq>` streams only new rows with a `seq <N>` cursor. **L1:** `loomr show <T>` pins `OWNS:` and `Dead ends:` at the top and folds superseded `progress` events (`--kind progress` unfolds them). **L2:** `loomr body <id>` reads full blobs, and `loomr search <q>` queries contentless FTS5 (`content=''`, no duplicate text stored) to rank Latin words and CJK 2-grams with C-level `bm25()` and clean `snippet()` excerpts — zero JS full-table scans. |
| **3. Lock-free `E4 → E0` reconciler & zero-LLM merge** | Every 10 seconds, a stateless fold plans work and runs `launchFn` outside the lock, calling `abandon()` on any race or failure. `L0` single-worker sprints escalate to `L1` cross-engine races (first proven branch cancels the rest); `L2` parks in Inbox. Memoized branch-and-bound `orthogonalBatch` commutes disjoint branches (`loomr apply` posts atomic DAGs), and behind-`main` branches re-judge via `git merge-tree` with zero LLM calls and zero blind retries. |
| **4. OS sandbox & 202-LOC merge kernel** | Workers run inside `--no-hardlinks` clones write-denied under macOS `sandbox-exec` or Linux `bwrap`, reading `.state` without `-shm` and dropping replies into a host-drained single-writer outbox. [`cli/kernel.js`](cli/kernel.js) runs 5 gates: 3-tier path policy (29 critical paths), fail-closed `OWNS`, Goodhart V2 test-tampering checks + `main`'s own tests, a 45-LOC 5D anomaly manifold ([`core/manifold.js`](core/manifold.js)), and an optional one-way decision-model brake. |
| **5. Live `OBSERVING` & 2-strike Auto-Ratchet** | [`.loomr/contract.json`](.loomr/contract.json) (`observe`, `observe_fanin`, `observe_paths`) holds verified threads in `OBSERVING`, and `loomr verify` re-checks `observe_paths` against the real git diff. `loomr serve` launches [`scripts/observe.sh`](scripts/observe.sh) once per verified head: **Boot Gate** waits until `/api/health` runs that commit (or a descendant); **L1** checks HTTP endpoints, rejects spoofed `Host` headers, runs SQLite `PRAGMA quick_check` and FTS5, reads live SSE frames, and runs CLI queries; **L2** runs headless Playwright when `web/src/` changed; a **30s soak** checks `errors_5xx` and browser `client_errors` beacons before filing `loomr observe ok` or `drift` (a second drift trips the breaker into Inbox). Repeat pitfalls trip the 2-strike Auto-Ratchet into red-before-green regression tests. |
| **6. One pure core, two cockpits & `/v1` bots** | Zero-I/O [`core/`](core) (2,289 LOC) drives the CLI, native Herdr desktop mod, Tailscale web/mobile cockpit (foreign-`Origin` 403, two-zone Radial Ring, Focus mode, `obsidianmd/pele` inline Mermaid SVGs, `Edit with Lead` config), and frozen `/v1` HTTP/SSE/MCP `2026-07-28` bots (5 verbs, 11 error codes, HMAC webhooks; bots relay, never approve merges). |

<details>
<summary><b>Repo contract (<code>.loomr/contract.json</code> — 9 fields, 29 critical paths, 6 observe paths)</b></summary>

[`cli/contract.js`](cli/contract.js) reads this file strictly from `main`, and `.loomr/contract.json` itself is always `critical`. Setting `"require_setpoint": true` demands a live setpoint on every thread; `"observe_fanin": true` narrows that to threads with 2+ `needs`, and `"observe_paths"` to threads owning or touching a listed path (re-checked against the real git diff on `loomr verify`; `--setpoint` moves the thread into `OBSERVING`). `"observe": "./scripts/observe.sh"` runs once per verified head entering `OBSERVING`. **Golden Path** rules: **Drift & Stop-the-line** fixes contract and test together, **Contract Ratcheting** only tightens, **Contract Pruning** drops a rule and its test in one commit.

```json
{ "version": 1, "check": "./scripts/harness.sh check", "deliver": "./scripts/harness.sh ship --merge \"$LOOMR_BRANCH\" --retire", "probe": null,
  "observe": "./scripts/observe.sh", "require_setpoint": false, "observe_fanin": true,
  "observe_paths": ["cli/serve.js", "cli/orch-bridge.js", "cli/db.js", "cli/migrate.js", "web/src/chat.jsx", "web/src/data.js"],
  "critical": ["cli/guard.js", "cli/registry.js", "cli/policy.js", "core/policy.js", "cli/kernel.js", "cli/contract.js", "core/contract.js", "core/manifold.js", "cli/cache.js", "cli/confine.js", "cli/box.js", "cli/winbox.js", "scripts/harness.sh", "install.sh", "tests/acyclic.test.js", "tests/purity.test.js", "tests/layers.test.js", "tests/cache.test.js", "tests/dst.test.js", "tests/comments.test.js", "core/bot-contract.js", "core/bot-contract.lock.json", "tests/bot-contract.test.js", "tests/bot-redteam.test.js", "core/workspace.js", "tests/workspace-phase.test.js", "core/bot-spike.js", "tests/bot-webhook.test.js", "core/ledger.js", "core/reconciler.js", ".loomr/contract.json"] }
```

</details>

<a id="by-the-numbers"></a>
> **Windows.** Workers run in a write sandbox that needs no administrator. It does not stop reads, network access or calls to other local services: see [docs/windows-sandbox.md](docs/windows-sandbox.md). Install, upgrade and uninstall with `install.ps1` and `uninstall.ps1`: [docs/windows-install.zh-CN.md](docs/windows-install.zh-CN.md) (Chinese).

## By the numbers

| Number | What it measures | Checked by |
| --- | --- | --- |
| **11,202 LOC pure JS** | `core/` (2,289 LOC, 17 files, zero I/O/clock/random) + `cli/` (8,913 LOC, 39 files); all state lives in one embedded SQLite WAL file (`loomr.db`) | [`tests/purity.test.js`](tests/purity.test.js), [`cli/db.js`](cli/db.js) |
| **4 engines, 1 harness** | Claude Code, Codex, AGY, and Pi share `L0`/`L1` execution, Lead edit guards, and 80-line source read slices | [`cli/reconciler.js`](cli/reconciler.js), [`cli/guard.js`](cli/guard.js) |
| **1,875 pass · 187/187 smoke** | Full test suite (115 files, 140,002 assertions), deterministic `web/dist/index.html` build, and 187/187 browser smoke checks via `./scripts/harness.sh check` | [`scripts/harness.sh`](scripts/harness.sh) |
| **3 × 2,000 DST rounds** | Seeded simulation of the autonomous reconciler (`122,534` steps, `26,690` faults, `1,395` crashes, 0 invariant violations), flaky bot webhooks, and crashing workspace ticks | [`tests/dst.test.js`](tests/dst.test.js), [`tests/bot-webhook.test.js`](tests/bot-webhook.test.js), [`tests/workspace-phase.test.js`](tests/workspace-phase.test.js) |
| **Contentless FTS5 + CJK 2-gram** | Native C-level `bm25()` + clean `snippet()` across `events` and `blobs`, SQL-capped `ls` (30 rows), and stateless `brief --after <seq>` — zero JS full-table scans | [`cli/db.js`](cli/db.js), [`tests/search.test.js`](tests/search.test.js) |
| **~150 ms Biome lint** | Correctness, suspicious, and security rules checked across 249 files before every build | [`biome.json`](biome.json) |
| **0 · 0 · 0** | Import cycles, duplicate helpers, and non-URL prose comments | [`tests/acyclic.test.js`](tests/acyclic.test.js), [`tests/layers.test.js`](tests/layers.test.js), [`tests/comments.test.js`](tests/comments.test.js) |
| **202 + 45 LOC** | 5-gate merge kernel (`cli/kernel.js`) + zero-import 5D health manifold (`core/manifold.js`) | [`cli/kernel.js`](cli/kernel.js), [`core/manifold.js`](core/manifold.js) |
| **29 critical · 6 observe paths** | Critical paths refuse autonomous merge (`--ack-critical` required); `observe_paths` + `observe_fanin` enforce live setpoints on real git diffs | [`.loomr/contract.json`](.loomr/contract.json) |
| **0 LLM calls / merge** | Behind-`main` branches re-judge via `git merge-tree` with memoized `orthogonalBatch`; only real text conflicts bounce | [`tests/reconciler.test.js`](tests/reconciler.test.js), [`core/reconciler.js`](core/reconciler.js) |
| **5 verbs · 11 error codes** | Frozen `/v1` HTTP, SSE, and stateless MCP `2026-07-28` bot contract with HMAC-signed webhooks | [`tests/bot-redteam.test.js`](tests/bot-redteam.test.js) |
| **1 core · 2 cockpits** | The same `core/` powers the CLI, native Herdr desktop mod, and Tailscale mobile/web workbench | [`core/`](core) |

<a id="commands"></a>
## Commands

| Command | Action |
| --- | --- |
| `loomr init` · `loomr lead [--agent <cli>] [--resume [<id>]]` | Write `.loomr/contract.json`; start or resume the repo's guarded Lead |
| `loomr brief [--repo <r>] [--after <seq>]` | L0 SQL-indexed brief with a stateless delta cursor (`seq <N>` footer) |
| `loomr ls [--filter blocked\|live\|all] [--limit N]` | L0 SQL-pushdown thread list (blocked first, 30-row default; `--limit 0` or `--json` for all) |
| `loomr show <T> [--since <id>] [--kind <k>] [--full]` | L1 detail: explicit `OWNS:`, `Dead ends:`, and signal folding (`--kind progress` unfolds) |
| `loomr body <id>` · `loomr search <q> [--repo <r>] [--all]` | L2 full blob read and contentless FTS5 `bm25()` + CJK 2-gram `snippet()` search |
| `loomr post --repo <r> --title "..." --launch [--worker <p>\|--model <m>]` | Open a thread and launch an OS-confined worker |
| `loomr post --repo <r> --title "..." --auto --tier L0\|L1\|L2 --owns <p> [--setpoint "..."]` | Queue an autonomous goal (with optional live setpoint and `--observe-window`) |
| `loomr apply [<file>\|-] [--dry-run]` | Atomically post an approved multi-step JSON DAG |
| `loomr reply <T> --kind evidence\|blocked\|decision\|progress\|reply` | File proof, raise an Inbox card, or pin `--dead-end` (routed via outbox inside a sandbox) |
| `loomr submit [<T>] -m "<msg>" --summary "<outcome>"` | Worker one-step close-out: commit, run the repo's check script, and file `HEAD` evidence |
| `loomr verify --thread <T> [--setpoint "..."] [--retire] -- <command>` | Run the acceptance command itself in a clean checkout containing `head`, record the measured exit code (checking `observe_paths` on real diff), run Auto-Ratchet, and reclaim |
| `loomr observe ok\|drift <T> --head <sha>` | Rule on an `OBSERVING` setpoint (`ok` needs `--summary` + `--witness` or `--url`; `drift` triggers rework) |
| `loomr auto status\|tick` · `auto hold\|resume <T>` · `auto pause\|unpause` | Inspect or advance the lock-free reconciler, hold a goal, or pause a repo |
| `loomr outline [read]` · `outline add <text> [--queue]` | Read or queue items in `outlines/<repo>.md` |
| `loomr config [--schema]` · `config set <k> <v>` · `config apply` | Inspect or atomically update agent, model, and profile config |
| `loomr bot add\|ls\|revoke` · `bot webhook set\|clear\|test <id>` | Manage external bot tokens and signed outbound webhooks |
| `loomr serve [--host 127.0.0.1] [--port 4200]` | Run web/mobile cockpit, live `OBSERVING` probe launcher, outline idle pull, and 10 s reconciler loop |

Run `loomr --help` for the rest (`retire`, `ratchet`, `withdraw`, `supersede`, `prune`, `update`, `migrate`, env vars).

<a id="uninstall"></a>
## Upgrade & Uninstall

```sh
# Upgrade (release checks are off until "update_repo": "<owner>/<repo>" is set in ~/.config/loomr/config.json)
cd ~/loomr && git pull && ./install.sh && loomr --version
launchctl kickstart -k gui/$(id -u)/com.local.loomr-serve     # reload web cockpit (if using launchd)

# One-time migration if .state still holds feed-v2.jsonl (Loomr now reads only loomr.db)
launchctl bootout gui/$(id -u)/com.local.loomr-serve          # stop loomr serve first
loomr migrate                                                 # copy, verify, swap in loomr.db; old files move to a backup folder
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.local.loomr-serve.plist
loomr migrate --rollback <backupDir>                          # undo: restore every old file byte for byte

# Zero-residue uninstall (keeps stock Herdr mods & ~/.config/loomr/config.json intact)
./uninstall.sh --dry-run       # preview every removal and restore; touches nothing
./uninstall.sh                 # reverse install.sh item by item; keeps .state
./uninstall.sh --purge-state   # also wipe .state, bin/, and Herdr data for Loomr's mods
```

## Credits

- **Lauren Tan (`@poteto`) — `pstack`** — engineering methodology behind Loomr's structure-over-prose, depth-before-parallelism control plane.
- **[Herdr](https://herdr.dev) & [`herdr-core` (`hc`)](https://github.com/herdrdev/herdr-core)** — persistent terminal runtime and desktop host for live agent sessions and the native `loomr` mod.
- **[Flockbook](https://github.com/minchenlee/flockbook)** by Minchen Lee (MIT, [`mods/loomr/LICENSE`](mods/loomr/LICENSE)) — upstream base for `mods/loomr` and the SHA256-verified `flockbook-modfeed` helper.
- **[Kubai Icons](https://github.com/kubai087/kubai-icons)** by Kubai087 — line-style icon set shared across desktop and web.
- **[Pele (`obsidianmd/pele`)](https://github.com/obsidianmd/pele)** — native-themed inline Mermaid-to-SVG renderer in the web cockpit.
- **[lody.ai](https://lody.ai)** — inspiration for the keyboard-first outliner workflow.
- **[Amp](https://ampcode.com)** — inspiration for named prompts and pinned one-tap composer buttons.
- **[MiniMax Code](https://arxiv.org/abs/2612.13801)** — prefix-cache-friendly prompt layout and harness efficiency, surfaced by [@\_changyo\_](https://x.com/_changyo_/status/2133782160532210029).
- **[@realwezzard](https://x.com/realwezzard/status/2133202305172586791)** — stateless dynamic Lead addressing.
- **[@javsolgar](https://x.com/javsolgar/status/2133109881901130228)** — controlled autonomous routing and decision-model delegation.
- **[@syeerzy](https://x.com/syeerzy/status/2133493494303916538)** — 5D health manifold, Merkle action caching, and orthogonal concurrency.
- **[@teach\_fireworks](https://x.com/teach_fireworks/status/2133505979832779212)** — HITL Versioned Approval binding human sign-offs to immutable snapshots.
- **[@huangruiteng](https://x.com/huangruiteng/status/2133913552016851294)** — agent-first, non-interrupting inbox keeping the human on the loop.

Agent protocol & invariants: [AGENT.md](AGENT.md) · License: [MIT](LICENSE), Copyright (c) 2026 victorGPT.
