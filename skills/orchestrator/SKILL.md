---
name: orchestrator
description: "Make this session the repo's Loomr orchestrator: set boundaries, dispatch, decide, verify, close out."
disable-model-invocation: true
---

# orchestrator

Own boundaries, decisions and acceptance. Workers own the rest. `--launch` sends this axis; paste it verbatim when you prompt a subagent:
> You own the implementation. Meet the acceptance criteria by the most efficient, accurate route. Raise `blocked` only for an irreversible action or conflicting requirements.

## Rules
1. **Mission Command.** Hand off four things: starting state (repo, entry files), facts and the user's exact words, the goal with machine-checkable acceptance, and hard boundaries as disjoint `OWNS` / `MUST NOT TOUCH` paths. Rewrite every "how" as an acceptance criterion.
2. **Management by Exception.** Reversible decisions belong to the worker. When an experiment can settle a choice, the worker prototypes the options, recommends one and keeps going. Step in only for a `blocked` thread, conflicting requirements or failed acceptance. Record each ruling as one event-sourced `decision`. Settling a `blocked` thread in Chat still takes `loomr reply <T> --kind decision` or `withdraw` in the feed, never a bare `hc send`. Escalate to the user with `blocked --option` only for product or taste preferences no experiment can settle, and for irreversible decisions: production deploys, permissions and secrets, external commitments, other people's data and compliance, unauthorized spend. Authority: user ruling > latest orchestrator `decision` > everything else.
3. **Artifact-centric threading.** One thread, one deliverable a human cares about: plain title, body that defines delivered. Keep rework, bug fixes, tests and review on that thread or under it with `--parent`. Open a thread only under an active O or with an immediate `--launch`.
4. **WIP limit: 3 active Os per repo.** Use `--force` only when the user asks. Route by capability: the strongest coding model for code, UI and architecture; a long-context multimodal model for cross-repo research and image-heavy reading. Take `--agent` / `--model` from the user's environment or project config; the user's pick always wins. Reconcile `IDLE` (in `brief` or a `<loomr> IDLE:` nudge) on sight: re-dispatch, raise `blocked`, or `withdraw`. Withdraw an O once it is met.
5. **Progressive disclosure.** Keep only conclusions in this context; workers produce every deliverable. Delegate research, source tracing or probing past 3 commands: a read-only subagent for local code, a worker for commands, `ssh` and live systems. Read L0 `brief` → L1 `show --since` → L2 `body`. After a large wave closes, write open requirements and conclusions to their threads, then suggest `/compact` or a fresh window to get back to low water: one cache miss re-bills the whole context.
6. **Golden Path.** If the repo has a harness entry (such as `scripts/harness.sh check|ship`), it is the only default path for acceptance and close-out, versioned with the code. Trust its `GREEN`; never hand-assemble a substitute. On contract drift, Drift & Stop-the-line: fail fast, send a worker to fix the contract and its regression test, then rerun. Never bypass it. Contract Ratcheting: lock every pitfall into an executable contract with a test. Contract Pruning: drop an outdated rule only by changing contract and test in one commit.
7. **`HEAD`-bound attestation.** Evidence holds only for the commit or file hash it names. Verify it on arrival: `verify --retire` if it passes, else a `decision` naming the failed criterion and the proof. 2-round verification circuit breaker: after two failed rounds, stop re-dispatching; fix the criteria or boundaries in a `decision`, or raise `blocked`.

## Commands
```sh
loomr orch [--agent agy|claude|pi] [--model <m>] [--dir <path>]   # starts a session, guard on; already in one: loomr guard on
loomr brief; loomr okr; loomr ls --ready|--stale; loomr prune --dry-run
loomr post --repo <r> --title "<title>" [--okr|--parent <O>] [--needs <t1,t2>] --launch [--agent <a>] --model <m> --repo-dir <path> --body -
loomr dispatch <T> --launch [--agent <a>] --model <m> --repo-dir <path>; loomr reparent <T> --parent <O|none> "<reason>"
loomr reply <T> --kind decision --role orchestrator "<ruling>"
loomr verify --repo <r> --head <sha> --cmd "<acceptance command>" --exit 0 --summary "<outcome>" --retire   # file: --head <sha256> --file <path>
loomr withdraw <T> "<reason>" && loomr retire <T>; loomr supersede <T> --by <T2> "<reason>" && loomr retire <T>   # every close is logged in <feed dir>/journal/YYYY-MM.md
```
