# Agent rules for loomr

These are the rules the code does not show. For commands and flags, run `loomr --help`. For behavior, read the source in the code map below. The worker loop is in `skills/loomr/SKILL.md`, and the Lead rules are in `skills/lead/SKILL.md`.

## Data invariants

- The ledger is one SQLite database in WAL mode, `~/loomr/.state/loomr.db` by default. Its `events` table is an append-only log: one row is one event, in `seq` order. Never update, reorder or delete a row.
- Read and write the log only through `loomr` (aliases `loom` and `feed`). A write is one `BEGIN IMMEDIATE` transaction that checks the idempotency key, appends and brings the projections up to date. A hand edit with `sqlite3` skips all of that.
- `threads_raw`, `threads`, `verifies` and `seats` are projections of the log, never a second source. When the fold in `core/ledger.js` says something new, raise `FOLD_VERSION`: every database then rebuilds them from its log at the next write. `tests/db.test.js` fails a fold that changed under its old number.
- A body over 1 KB is stored in the `blobs` table under its SHA-256, and the event keeps a preview. Read the whole body with `loomr body <event_id>`.
- State that is not an event is a row too: `kv` (Lead cursors, watchdog arms, workspace folders, the Stop gate's breaker, webhook state, launched observers, prompts, the release check), `notify_queue` and `locks`. Only these stay files beside the database: `outbox/` (the one place a confined worker may write), `orchestrators/` (the Lead markers that the guard and the Herdr mod read), `outlines/<repo>.md`, `chat/`, `serve.pid` and, on Windows, `workers/` (each confined worker's own temp and home folder).
- A store from before SQLite (`feed-v2.jsonl`, `blobs/` and the JSON files beside it) is refused with exit 2, never read in place. `loomr migrate` moves it over once, with `loomr serve` stopped, and `loomr migrate --rollback <backupDir>` puts every old file back byte for byte.
- No event closes a thread. Status is derived from the events, the live terminals in `hc` or `rex`, and the repo's verify results.
- Retirement is an event: `withdraw` or `supersede`. It is final. Post a new thread instead of reviving an old one.
- `evidence.head` is a content address. It is the git commit for code and the SHA-256 of the file for anything else. A thread is verified only when a passing `verify` in its repo names that head. When `main` holds `.loomr/contract.json`, only its `check` makes a `verify`; another command leaves a system `progress` note. `evidence.basis` says `contract` or `own`. On Windows a check of plain `&&` steps runs without a shell, anything else in `sh`, and the receipt says so.
- Autonomous delivery is ledger facts too. On an `intent`: `tier` (L0, L1 or L2; only a thread that has one is ever touched) and `owns` (the paths its branch may change). A `proof` event binds the kernel's verdict to one branch head. `auto_hold` parks a goal until `auto_resume`. `cli/reconciler.js` keeps no state of its own: each tick folds the log with `core/reconciler.js` and takes the one step it plans.
- A setpoint makes verification provisional. An `intent` may carry `setpoint` (what must hold in the running system) and `observe_window_s`; its thread is then OBSERVING after a passing verify, and only an `observe_ok` naming the evidence head makes it VERIFIED, unlocks its dependents and brings its energy to 0. An `observe_drift` voids that head for good and pins a dead end; drift on a second head blocks the thread (`observe_breaker`). When the window runs out, `loomr serve` files a `blocked` event (`observe_timeout`): silence never passes. An observation of any other head is ignored.
- No empty-handed pass: `loomr observe ok` needs `--summary` plus `--witness` or `--url` (`drift` needs neither), and `require_setpoint: true` in `.loomr/contract.json` makes `loomr post` and `loomr apply` refuse a thread without a setpoint. `observe_fanin: true` does so only for a thread with 2 or more `needs`, and `observe_paths` only for one that owns a listed path. `loomr verify` also reads the files the head really touches from git: on an `observe_paths` hit, a thread without a setpoint is refused until the touch is reverted or `verify --setpoint` puts it under observation.
- An approval is versioned. A `blocked` event may pin `blocked_head` (an awaiting_approval one pins the evidence head by default), and the human reply that clears an awaiting_approval names it in `approval_of` and `approved_head`. A newer question voids the approval. An answer pinned with `--for-event` / `--for-head` (the web page always pins) is refused once the thread asks something else, and the reconciler does not ship a proof whose head differs from the approved one: it asks again and holds the goal.
- A reader ignores a key it does not know, so old logs keep working. Never give an old key a new meaning. For that reason the Lead's stored `role` stays `orchestrator`.
- `FEED_FILE` points every command at another database (`.db`, `.sqlite` or `.sqlite3`). Use a copy for trial writes, never the real one. Take the copy with `sqlite3 <db> ".backup <copy>"`: a plain `cp` silently misses every event still in the `-wal` file.
- The CLI, the web page and the Herdr mods share the pure kernel in `core/`. A change there changes all of them.

## Hard rules

- Code is the single source of truth. Agents emit only facts and artifacts; code alone derives and enforces state, transitions and gates.
- No legacy baggage and no compatibility shims. Build and refactor straight to the target state, with no fallback paths, deprecation wrappers or transitional shims. The append-only log invariants above still hold: old events are never rewritten and stay readable.
- The product code (`core/`, `cli/`, `web/src/`, `mods/`) has no import cycle, static or dynamic (`tests/acyclic.test.js`). When a module needs one above it, split the module; a lazy `import()` does not break a cycle.
- `core/` is the pure kernel (`tests/purity.test.js`): it imports only `core/`, and never touches the file system, processes, the network, the environment, timers, the DOM, the clock or chance. A caller passes `now` or `rand` in. Effects live in the shells: `cli/`, `web/src/`, `mods/`.
- The layers point down only (`tests/layers.test.js`): `cli/` and `web/src/` never import `mods/`; logic two shells share moves into `core/`, with no re-export shell left behind. A mod imports only its own folder, because Herdr loads nothing outside it: it reads the kernel as `./core/<f>.js`, the copy `install.sh` makes of `core/<f>.js` (gitignored, like `kit/`). A top-level helper is written once: no two product files define the same name with the same body.
- Storage goes through `cli/db.js`. A read runs in `readTx`, on a read-only connection, so `loomr show` works in a sandbox that denies writes. A write runs in `openDb` and `writeTx`, whose callback is synchronous: no `await`, subprocess or network call inside a transaction. A confined worker's `reply` (`LOOMR_OUTBOX`) opens no database: it writes a draft, and `serve` fills in and posts it. `tests/layers.test.js` refuses `bun:sqlite` in any other module but `cli/migrate.js` and `cli/import-sample.js`, and refuses the file locks, `Atomics.wait` and fold caches the database replaced in `cli/` and `core/`.
- A comment in the JavaScript of `core/`, `cli/`, `web/src/`, `mods/` and `tests/` must name a URL (`https://...`); any other comment is refused by `tests/comments.test.js`.
- `biome.json` is the static lint gate: `check` runs the pinned `./node_modules/.bin/biome lint` before the build and the suites, with only the correctness, suspicious and security rules. Fix what it finds; a rule that misfires on this code is turned off in `biome.json`, never silenced by an inline ignore comment.
- `./scripts/harness.sh check` is the only acceptance path, and `./scripts/harness.sh ship` is the only release path. Do not assemble a substitute.
- Commit before you run `check`, and do not edit files while it runs. A run that changes the checkout is RED.
- When the harness contract drifts, change `scripts/harness.sh` and `tests/harness.test.js` in one commit. Never bypass the harness.
- After a change under `web/`, run `cd web && bun run build` and commit `web/dist/index.html`. `cli/serve.js` embeds that file, and `check` fails a stale copy.
- During development, do not write to installed state: the real feed under `~/loomr/.state`, `~/.claude/settings.json`, `~/.local/bin`, the Herdr mod folder or the launchd service `com.local.loomr-serve`. Only `install.sh`, `uninstall.sh` and `harness.sh ship` touch them. Tests use temp dirs and `FEED_FILE`.
- One clone is the whole install. `install.sh` links the binary, the skills, the Herdr mods and the guard hooks. `uninstall.sh` removes only what points into a loomr checkout.
- `loomr serve` ticks the autonomous goals of the log it reads, and a tick can launch workers and merge into `main`. Before you serve a copy of the real database, run `loomr auto pause --repo <r>` on that copy for every repo `loomr auto status` lists.
- A ship that `serve` starts runs in its own session (`handoffShip`), because shipping Loomr restarts `serve`. Do not move it back into the `serve` process.
- `loomr serve` has no login. The tailnet is the access boundary. Keep the host check (an IP, `localhost`, a bare MagicDNS name or `*.ts.net`) and the 403 for a foreign `Origin` on every write.
- A guarded Lead does not edit code. The guard hook refuses the edit, so dispatch a worker.
- A guarded Claude or AGY Lead reads repo source only in slices of at most 80 lines, and a Claude Lead does not `Grep` or `Glob` a repo. Docs, manifests (`package.json`, `.loomr/`) and its subagents are not limited, so delegate the reading. The rule is stateless: it judges one call by its own arguments, keeps no counter and does not parse shell reads.
- A guarded Lead does not self-certify `loomr observe ok`: a fresh-context subagent, a monitor or a human rules on the setpoint, while the Lead may still run `loomr observe drift`.
- A message that one agent sends another with `hc send` starts with `<hc>` or `<loomr>`, or passes `--from`. The guard refuses a bare one.
- `skills/`, `cli/`, `mods/`, `web/src`, `web/index.html`, `AGENT.md` and `README.md` stay in English (`tests/public-surface.test.js`). Chinese goes in `README.zh-CN.md`.
- `mods/loomr` is built on [Flockbook](https://github.com/minchenlee/flockbook) under its MIT license (`mods/loomr/LICENSE`). Keep that credit.

## Code map

| Path | Holds |
| --- | --- |
| `cli/db.js` | The storage leaf: opens `loomr.db` (pragmas, schema, what it refuses), the read and write transactions, the projections and their rebuild, the named locks. Imports no other `cli/` module |
| `cli/ledger.js` | The event schema and checks, the append (idempotency keys, bodies into `blobs`) and the reads of events and threads. Imports only `cli/db.js` of `cli/` |
| `cli/migrate.js` | `loomr migrate`: the one-time move of a JSONL store into `loomr.db` (staging copy, checks, swap, a backup with a manifest), and `--rollback` |
| `cli/main.js` | The entry, and the one module that loads both the router and the server: `serve` starts `cli/serve.js`, every other command goes to `cli/feed.js`. Nothing imports it |
| `cli/commands.js` | The domain operations the CLI and the server share, with no argv: `executeReply`, `executeBrief`, `liveTerminals`. Imports neither adapter |
| `cli/feed.js` | CLI adapter: argv, routing and the `ls` and `show` views; `reply` and `brief` parse their flags and call `cli/commands.js`. Only `cli/main.js` imports it (`tests/layers.test.js`) |
| `cli/confine.js`, `cli/box.js`, `cli/winbox.js` | The OS sandbox and the outbox. `confine.js` builds the argv for `sandbox-exec`, `bwrap` or `loomr confine`; `box.js` is that Windows launcher: which directories may get an ACL, the engine's own home, the environment; `winbox.js` is its `bun:ffi` leaf: token, ACL, job, self-test, and who a process or a TCP peer is. What it does not stop: `docs/windows-sandbox.md` |
| `cli/runtime.js` | `hc` and `rex` adapter: live terminals and send |
| `cli/launch.js`, `cli/retire.js` | `dispatch --launch` (worktree, worker start, first prompt) and its inverse |
| `cli/guard.js`, `cli/registry.js` | Hooks for Claude, AGY and Codex: Lead edit guard and read slice, `hc send` envelope, stop and brief; the Lead marker registry they read |
| `cli/store.js` | The `kv` table, one namespace per use: a versioned value that only moves forward (Lead cursors), a claim (launched observers), a plain value |
| `cli/terminals.js` | The live terminals as `hc` lists them, the repo each one is filed under, and the live Leads among them |
| `cli/orch.js`, `cli/orch-bridge.js`, `cli/config.js` | `loomr lead`, the bridge to a live Lead, agent and model choice |
| `cli/serve.js`, `cli/serve-loop.js`, `cli/chat.js`, `cli/notify-queue.js` | `loomr serve` HTTP API and SSE (an HTTP adapter over `cli/commands.js`, never over `cli/feed.js`), its background loops behind `startLoops`, the web Chat process, queued Lead notices |
| `core/bot-contract.js`, `core/bot-contract.lock.json`, `cli/bot.js` | The external bot contract: one SPEC yields five verbs, eleven error codes and the MCP and OpenAPI exports, the lock pins its hash, and `cli/bot.js` serves it at `/v1` |
| `core/bot-spike.js`, `cli/bot.js` (webhook) | A bot's outbound webhook: `serve` pushes the diff of its attention set and the Lead's `--to-bot` messages, signed with a secret kept in a 0600 file |
| `core/` | The pure kernel: `ledger.js` (the thread fold and status rules), `reconciler.js` (the autonomous goal fold, energy and the one-step planner), `view.js` (thread, card and panel rules), `herd.js` (the Herdr sidebar and chat rules), `agylog.js`, `outline.js` (outline tree, history), `slash.js`, `search.js`, `manifold.js`, `contract.js`, `policy.js`, `ratchet.js`, `bot-contract.js`, `telemetry.js`, `checkpoint.js`. No I/O, no clock |
| `cli/contract.js`, `core/contract.js`, `.loomr/contract.json` | The per-repo contract is the SSOT for critical paths and the check, deliver, probe and observe commands (`loomr serve` starts `observe` once per verified head under observation), read from `main`; `loomr init` writes it. `core/contract.js` holds CRITICAL and the pure parse |
| `cli/apply.js` | `loomr apply`: an approved multi-step plan posted as autonomous goals, all or none |
| `cli/prompts.js` | The web page's named prompts, one library in the `kv` table |
| `cli/outline.js` | One outline per workspace, `outlines/<repo>.md`: read, add, queue |
| `cli/policy.js`, `core/policy.js`, `cli/decide.js` | Ship tier (docs, standard, critical) from the changed paths; the optional decision model |
| `cli/kernel.js` | Autonomous merge verdict, the minimal TCB: critical paths, OWNS, weakened tests, optional decision-model brake. Reads only git and the declared scope |
| `cli/cache.js` | Content-addressed receipts of passed actions and the closures they read: the harness skips a browser smoke that already passed, the reconciler batches changes that commute |
| `cli/reconciler.js` | `loomr auto` and the `serve` auto loop, the effects shell over `core/reconciler.js`: launch, judge, integrate, ship, one step per tick; a branch behind `main` is judged on its `git merge-tree` merge with `main` |
| `cli/telemetry.js`, `core/telemetry.js` | An attempt's token, cache and wall-clock usage, read fail-open from the Claude Code, Codex or Pi session log of its clone; stored as `usage` on its `proof` or `attempt_fail`, summed by `loomr auto status` |
| `core/checkpoint.js` | The `<prior-attempt-checkpoint>` (at most 1.5 KB) a failed attempt leaves on its `attempt_fail`: gate, reason, diff stat, touched files, dead ends, output tail; the next round's prompt carries it |
| `core/version.js`, `cli/update.js` | The version, sourced only from `package.json`: the pure semver compare, and the cached GitHub release check behind `loomr --version`, `loomr update` and the web badge |
| `cli/ratchet.js`, `core/ratchet.js` | 2-strike detector behind `ratchet` and `verify` (its rules pure in `core/`), and its red-before-green worker brief |
| `web/` | The served page. `bun run build` writes `web/dist/index.html`; `bun run smoke` drives it in a browser |
| `mods/loomr`, `mods/spec01-*` | Herdr mods; each holds the kernel as its own `./core/`, copied by `install.sh` |
| `install.sh`, `uninstall.sh`, `cli/uninstall.js` | Install and its item-by-item undo |
| `scripts/harness.sh`, `scripts/e2e.js`, `scripts/bench.js` | Check and ship, the end-to-end loop, the benchmark |
| `tests/` | `bun test`; `tests/loomr` covers the native mod |
