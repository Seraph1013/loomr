# The Windows write sandbox

On Windows `loomr dispatch --launch` and the autonomous loop start each worker through `loomr confine`. It needs no administrator, registry change or system setting. It is a **write** sandbox, not full isolation: read "What it does not stop" before you trust a worker with anything.

## How it works

- **Token.** The worker runs at Low integrity on a write-restricted token that carries one capability SID, derived from its clone's path. A write succeeds only where the target both has a Low label and names that SID.
- **Directories.** Loomr sets that ACL on the directories it made for this worker and nowhere else: its private clone, `workers/<slug>/` beside the ledger, and its outbox. It refuses a main checkout, the home folder, a drive root, the temp folder itself, the ledger folder, the Herdr config folder, any `loomr-user` folder, and any path that goes through a link.
- **Job.** The worker's processes sit in a job that ends with it, allows no breakaway and has no clipboard or foreign window access.
- **Self-test.** Before every start a confined probe must fail to change a file outside and must succeed inside. If not, nothing starts.
- **Environment.** `ORCA_*`, `HC_*`, `HERDR_*`, the Claude Code session variables and the host's tokens are removed.

## Starting without it

There is no silent fallback. Only `--no-sandbox` or `LOOMR_NO_SANDBOX=1` starts an unconfined worker, and only a person may use them: `loomr` walks up its own process chain and refuses when it finds a `loomr lead` session, a worker, a terminal a Lead opened, or a chain whose starter is gone. The guard refuses the same command before it runs. What this cannot see: a command typed into a person's own shell with `hc send`, and one handed to another program that starts it later (Task Scheduler, or `hc run --no-parent` with a script). Its terminal opens with a red `NOT CONFINED` line, `loomr ls` shows `UNCONFINED`, and its `dispatch` event carries `assignee.unconfined`.

## Who speaks for a human

`--role human` and every route of `loomr serve` look at the calling process on Windows. A sandboxed one is refused, one started with `--no-sandbox` is refused, and so is a local caller that cannot be identified or that comes through the local proxy. A request from another device on the tailnet is not affected.

An unconfined worker runs with your own rights. It is recognized by a job object it was started in, and it can leave that job by having WMI, Explorer or the task scheduler start a process for it. It can also write the ledger file directly. Treat the ledger of a repo with unconfined workers as unproven.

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
