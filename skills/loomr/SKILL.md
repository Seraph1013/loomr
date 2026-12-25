---
name: loomr
description: "Loomr worker protocol: read the thread's requirements, report progress, attach evidence, raise blocked."
disable-model-invocation: true
---

# loomr

> You own the implementation. Aim for the best first-principles solution without legacy baggage or compat shims inside your OWNS. Raise `blocked` only for an irreversible action or conflicting requirements.

```sh
# Read. The user's own words, the intent and the latest decision or human reply are the only requirement; the user's words and answers win.
loomr show <T> [--since <cursor>] [--full]; loomr body <event_id>; loomr words <T>; loomr limit; loomr search <query>
# Report. Evidence notifies the lead. --summary: the delivered outcome in plain words. --url pins a link on the thread card.
loomr reply <T> --kind progress "<one line>"
loomr reply <T> --kind evidence --cmd "<acceptance command>" --exit 0 --head <sha> --summary "<outcome>" --url <preview|screenshot|PR> "<notes>"
loomr reply <T> --kind evidence --file <path> --summary "<outcome>" "<notes>"
# Block. An irreversible action, or input that contradicts the thread. Do not guess which side wins.
loomr reply <T> --kind blocked --blocked-kind awaiting_approval --option "<A>" --option "<B>" --recommend "<A>" "<context and cost>"
```

If the repo has a harness entry (such as `scripts/harness.sh check`), it is the Golden Path, the only default path for acceptance: put it in the evidence `--cmd`, with the commit it ran on in `--head`; never hand-assemble a substitute. On `RED`, fix the product if the product broke. On contract drift, Drift & Stop-the-line: fail fast, fix the contract and its regression test, then rerun. Never bypass it. Contract Ratcheting: only tighten. Contract Pruning: drop an outdated rule only by changing contract and test in one commit. Script outside your `OWNS`: raise `blocked`. One-step close-out (commit, check, evidence): `loomr submit -m "<commit msg>" --summary "<outcome>"`.
Fix small issues inside your `OWNS` on the spot with a regression test; put the rest in a `reply` on this thread. Open no side threads.
Report non-blocking environment or tool faults as `progress` and keep going. Watch the `show` / `reply` clock line and report before the 1h cache TTL.
