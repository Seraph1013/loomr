# The Windows write sandbox

On Windows `loomr dispatch --launch` and the autonomous loop start each worker through `loomr confine`. It needs no administrator, registry change or system setting. It is a **write** sandbox, not full isolation: read "What it does not stop" before you trust a worker with anything.

## How it works

- **Token.** The worker runs at Low integrity on a write-restricted token that carries one capability SID, derived from its clone's path. A write succeeds only where the target both has a Low label and names that SID.
- **Directories.** Loomr sets that ACL on the directories it made for this worker and nowhere else: its private clone, `workers/<slug>/` beside the ledger, and its outbox. It refuses a main checkout, the home folder, a drive root, the temp folder itself, the ledger folder, the Herdr config folder, any `loomr-user` folder, and any path that goes through a link.
- **Job.** The worker's processes sit in a job that ends with it, allows no breakaway and has no clipboard or foreign window access.
- **Self-test.** Before every start a confined probe must fail to change a file outside and must succeed inside. If not, nothing starts.
- **Environment.** `ORCA_*`, `HC_*`, `HERDR_*`, the Claude Code session variables and the host's tokens are removed.

## Starting without it

There is no silent fallback. Only `--no-sandbox` or `LOOMR_NO_SANDBOX=1` starts an unconfined worker, and only a person may use them: `loomr` walks up its own process chain and refuses when it finds a `loomr lead` session, a worker, a terminal a Lead opened, or a chain whose starter is gone. The guard refuses the same command before it runs. What this cannot see: a command typed into a person's own shell with `hc send`, and one handed to another program that starts it later (Task Scheduler, or `hc exec` and `hc run` with a script, see below). Its terminal opens with a red `NOT CONFINED` line, `loomr ls` shows `UNCONFINED`, and its `dispatch` event carries `assignee.unconfined`.

`--launch` waits until the launcher reports that the program really runs, and only then writes the `dispatch` event. When it did not start, `loomr` says why, closes the terminal and writes nothing, so the thread can be dispatched again. When the terminal is still up after 60 seconds with no report, the worker counts as launched and the output says it is not confirmed: a slow start is no failure.

## Who speaks for a human

`--role human` and every route of `loomr serve` look at the calling process on Windows. A sandboxed one is refused, one started with `--no-sandbox` is refused, and so is a local caller that cannot be identified or that comes through the local proxy. A request from another device on the tailnet is not affected.

An **approval** is held to more, because it lets a change be merged. An answer that would approve (`--approve`, `approve: true`, or a whole approval word such as `yes` or `批准`) under a question that waits for approval is written only when a person sent it. `loomr`, and `loomr serve` for whoever connected to it, walk up the process chain and refuse an agent's session (`loomr lead`, or any claude, codex, agy, droid or pi), a worker, a terminal a Lead opened, and a chain whose starter is gone. Nothing is written then and the question stays open. The guard refuses the same command before it runs. A card in the desktop, a click in the browser, a phone on the tailnet and a terminal of your own all work. So do a window whose Explorer has restarted since, and a terminal of an `hc` server whose starter is long gone: a chain that ends at Herdr or `hc` counts as yours, because nothing in it tells the two apart. Other answers with `--role human` are not held to this. If an agent started your browser, Herdr or terminal and is still running above it, open that program yourself.

This does not stop an agent of yours that sets out to get around it. It can:

- write the ledger file directly;
- have another program start the command, so that it leaves the agent's process chain: the task scheduler, WMI, Explorer, or the `hc` server. `hc exec` and `hc run --no-parent` do it for any agent. A plain `hc run` does it for an agent that is no Lead and that no Lead started; under a Lead it is refused, because its terminal hangs below the Lead's. The guard refuses these when a Lead writes them out (`hc exec loomr reply ...`, `hc run -- loomr limit ...`). It does not read scripts, so `hc run -- pwsh -File a.ps1` passes the guard, and with `hc exec` or `--no-parent` it passes altogether;
- have the Herdr window start the command: `herdr-app do space.new`, `tab.new`, `pane.split` and `terminal.open` take a program as `--argv`, and the first two a first message as `--task`. The guard reads both and holds them to the rules of a written `hc exec`; in a script it does not see them. What is started leaves a new space, tab or pane behind. No `herdr-app do` command presses a button of a mod; `terminal.send_key` presses one key in a terminal, as `hc keys` does;
- open a Herdr window, or start an `hc` server of its own, and let the script that did it end: what is clicked or run in there then counts as yours. This holds for a Lead and for any agent Loomr did not start. A new `hc` server counts at once, even while its starter runs. An unconfined worker is still refused by its mark, and a confined one cannot reach Herdr or `hc` at all;
- type into a terminal of yours with `hc send`, paste into it with `herdr-app do terminal.paste`, or drive your browser or the Herdr window. Any program that runs as you can post clicks to a window you opened yourself, without moving the pointer or bringing it to the front, and an approval clicked that way cannot be told from yours. A confined worker cannot;
- call `loomr serve` through `tailscale serve` or another program that passes connections on, or with a windowed program of its own;
- change Loomr itself, or a mod that Herdr runs.

A Lead does not carry the mark that an unconfined worker has. It would refuse the window and the server a Lead opened, but not `hc exec` and not a click in your own window, which take less effort. And it would refuse you: whatever a Lead opens or restarts for you would carry the mark, so your own approvals in it would fail.

Two things a Lead may do on purpose: run `loomr serve`, and change the default engine with `loomr config set worker.agent`. Neither approves anything or lifts the sandbox. An engine that cannot run confined is refused at dispatch.

An unconfined worker runs with your own rights. It is recognized by a mark in its token: one group that every logon has (`LOCAL`, else `This Organization`) is turned to deny-only. Every process it starts inherits the mark, detached or not, whatever its environment, and Windows has no call that turns such a group back. The mark has no name, so nothing can take it first, and any number of these workers run at once. A worker that cannot be marked does not start. It can leave the mark behind by having a program that does not carry it start a process: WMI, Explorer, the task scheduler, or the `hc` server through `hc exec` and `hc run`. It can also write the ledger file directly. Treat the ledger of a repo with unconfined workers as unproven.

## Engines

A worker folder runs one worker at a time. A second start is refused with "this worker is already running", and the claim ends with the process, however it ends. The claim is a name any process of your session can take, so a hostile worker could keep another worker from starting; it cannot make one start unprotected.

| Engine | Confined on Windows |
| --- | --- |
| agy | Yes, interactive. Each worker has its own home and keeps its own conversations |
| claude | With `CLAUDE_CODE_OAUTH_TOKEN` in your user environment: its own config folder, trust already set. Without it: one `-p` turn on your own login, read only, no session kept, permission prompts skipped, none of your MCP servers |
| codex, pi | Refused by name: each must write its own state folder, where its login lives |

Git Bash (MSYS2) cannot start at Low integrity. A worker has PowerShell and cmd, and the `check` in `.loomr/contract.json` runs under `cmd.exe`. `git fetch`, `pull` and `push` cannot reach a local remote either, so Loomr hands `main` to the worker as a bundle file and fetches its commits when it posts evidence. Windows' own TLS (Schannel) refuses the token, so `Invoke-WebRequest` fails; git is pinned to OpenSSL.

## What it does not stop

- **Reading.** A worker can read every file you can, `~/.ssh` and browser data included, and can list the Windows Credential Manager. It has network access, so it can also send what it reads.
- **Other local services.** Any port on `127.0.0.1` accepts a connection from a worker. Only `loomr serve` checks who is calling. A service with no authentication of its own is open to workers.
- **Low-integrity folders.** Folders that already carry a Low label, such as those under `AppData\LocalLow`, stay writable.
- **Volumes without ACLs.** Nothing on a FAT or exFAT drive can be protected. Loomr refuses to put a worker there, but a worker can still write to such a drive.
- **Other sandboxed programs.** Any other unrestricted Low-integrity process of yours can write a worker's clone.
