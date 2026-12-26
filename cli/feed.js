import { samePath } from "../core/path.js";
import { statSync, existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { makeRuntime, NoAnswer, noAnswer, runtimeOf, spawnExec } from "./runtime.js";
import { armWatchdog, serveAlive } from "./notify-queue.js";
import { isOrchestrator } from "./registry.js";
import { quoted } from "../core/herd.js";
import { clip, oneLine, isLive, viewedThreads } from "../core/view.js";
import { formatRatchet, ratchetNotice, REWORK_LIMIT, RETHINK_MIN } from "../core/ratchet.js";
import { fail, usage, setpointProblem, observeWindowProblem, KINDS, LEAD_ROLE, shownRole, AUTO_TIERS, DEFAULT_FILE, Exit, newEventId, look, readFeed, readThread, readThreads, sha256, preview, fullBody, bodyOrPreview, parseDuration, pruneCandidates, sortThreads, FILTERS, selectThreads, relTime, fmtElapsed } from "./ledger.js";
import { withLock } from "./db.js";
import { RETIRE_KINDS, shortHead, sameHead, expansions, threadStatus } from "../core/ledger.js";
import { BREAKER, confirmed } from "../core/reconciler.js";
import { CONTRACT_PATH, matchesCritical, setpointTrigger } from "../core/contract.js";
import { decisionOf } from "./config.js";
import { foreignLead, callerOf, appendAs, liveTerminals, liveThreads, showStatus, unknownNote, executeBrief, executeReply, headOf, pickRole, reworkGate, announceUnlocked, executeObserve, executeVerify, tellLead, VERIFY_FAILS, VERIFY_LIMIT_MS } from "./commands.js";
import { homeOf } from "./db.js";
import { fitWords, takeWords, wordsField, wordsFor, wordsLine } from "./words.js";
import { addLimit, deskLimits, dropLimit, formatLimits, leadScope, limitsFor, limitsText, onlyPerson, proposeLimit, repoAt, settledLimit, untilOf } from "./limits.js";
import { wordsBlock, wordsOf } from "../core/words.js";
import { selfConfined } from "./winbox.js";

export const SHOW_TAIL = 3, LS_DEFAULT_LIMIT = 30;
const writtenLine = (event, duplicate) => `${duplicate ? "dup " : "ok "}${event.id} ${event.thread ?? event.repo}\n`;
export function workerClockLine(t, now = Date.now(), prevUpdated = t?.updated) {
  if (!t?.dispatched_at) return null;
  const elapsed = now - Date.parse(t.dispatched_at), idle = prevUpdated ? now - Date.parse(prevUpdated) : 0;
  if (!Number.isFinite(elapsed) || !Number.isFinite(idle)) return null;
  return `clock ${new Date(now).toISOString()} · elapsed ${fmtElapsed(elapsed)} · idle ${fmtElapsed(idle)}${idle >= 45 * 60e3 ? " · cache-ttl near 1h: report progress or close out" : ""}`;
}

const verifyTag = ({ thread, verify: v }) => (v && (!v.thread || v.thread === thread) ? `v:${shortHead(v.head)}${v.exit === 0 ? "✓" : "✗"}` : null);
const needsTag = (t) => t.needs.length && "needs:" + t.needs.map((k) => k + (k in t.needs_retired ? "⊘" + (t.needs_retired[k] ? "→" + t.needs_retired[k] : "") : t.needs_open.includes(k) ? "✗" : "✓")).join(",");
export const formatLsLine = (t, now = Date.now()) => [
  t.thread, t.status, t.unconfined && (isLive(t) || t.status.startsWith("UNKNOWN")) && "UNCONFINED", t.repo, t.parent_thread && "^" + t.parent_thread, needsTag(t),
  t.terminal && FILTERS.open(t) && !t.status.endsWith(":" + t.terminal) && "@" + t.terminal,
  verifyTag(t), relTime(t.updated, now), clip(t.title ?? "(no intent)", 40), t.blocked_kind && "⟂ " + clip(t.blocked_reason, 36),
].filter(Boolean).join(" ");
export function formatLs(shown, now = Date.now(), hidden = 0, clipped = 0, dark = null) {
  const c = (p) => shown.filter((t) => t.status.startsWith(p)).length;
  return [
    `${shown.length} threads · blocked ${c("BLOCKED")} · live ${c("LIVE")} · open ${shown.filter(FILTERS.open).length}${dark ? " · " + dark : ""}${hidden ? ` · ${hidden} retired hidden, --all shows them` : ""}`,
    ...shown.map((t) => formatLsLine(t, now)),
    ...(clipped ? [`⋯ ${clipped} more threads hidden · loomr ls --limit 0`] : []),
  ].join("\n") + "\n";
}

function formatSearchHit(t, now = Date.now()) {
  const head = formatLsLine(t, now);
  const detail = [t.event_id, t.snippet && clip(oneLine(t.snippet), 160)].filter(Boolean).join(" · ");
  return detail ? head + "\n  " + detail : head;
}

function threadView(feed, id, since, kind = null) {
  const thread = feed.thread(id) ?? usage("unknown thread: " + id), own = feed.timeline(id), at = since ? own.findIndex((e) => e.id === since) : -1;
  if (since && at < 0) usage(`event ${since} is not in thread ${id}`);
  const sliced = own.slice(at + 1);
  const words = wordsOf(own).length;
  return { thread, events: kind ? sliced.filter((e) => e.kind === kind) : sliced, cursor: own.at(-1).id, ...(words ? { words } : {}) };
}
const KEEP_KINDS = new Set(["intent", "dispatch", "decision", "evidence", "blocked", "verify", "observe_ok", "observe_drift"]);
export function formatShow({ thread: t, events, cursor, words = 0 }, { since = null, now = Date.now(), full = false, kind = null, workerThread = null, dark = null } = {}) {
  const lines = [
    [t.thread, t.status, t.repo, t.parent_thread && "^" + t.parent_thread, needsTag(t), t.children.length && "children:" + t.children.join(","), verifyTag(t), relTime(t.updated, now)].filter(Boolean).join(" "),
    "# " + (t.title ?? "(no intent)"),
  ];
  if (dark) lines.push(dark);
  if (t.owns?.length) lines.push("OWNS: " + t.owns.join(", "));
  if (words) lines.push("User's own words: loomr words " + t.thread + " (they win over the Lead's text)");
  if (t.setpoint) lines.push("Setpoint: " + oneLine(t.setpoint) + (t.observe_window_s ? " · window " + t.observe_window_s + "s" : "") + (t.observed_ok_head ? " · ok @" + shortHead(t.observed_ok_head) : "") + (t.observe_drift_heads.length ? " · drift @" + t.observe_drift_heads.join(", @") : ""));
  if (t.dead_ends.length) lines.push("Dead ends:", ...t.dead_ends.map((d) => "- " + (full ? oneLine(d.text) : clip(d.text, 200)) + " (" + d.author + " " + d.id + ")"));
  const collapse = !full && !kind, tailStart = Math.max(0, events.length - SHOW_TAIL);
  let cut = 0, hiddenBytes = 0, hiddenProgress = 0, hiddenSlot = -1, shownCount = 0;
  events.forEach((e, i) => {
    if (collapse && e.kind === "progress" && i < tailStart) {
      if (hiddenSlot < 0) { hiddenSlot = lines.length; lines.push(""); }
      hiddenProgress++;
      return;
    }
    shownCount++;
    lines.push([e.id, relTime(e.ts, now), `[${shownRole(e.role)}/${e.kind}]`, e.author + (e.terminal ? "@" + e.terminal : ""), e.blocked_kind, e.blocked_head && "@" + shortHead(e.blocked_head), e.approval_of && "approves " + e.approval_of + (e.approved_head ? "@" + shortHead(e.approved_head) : ""), e.assignee && "→ " + e.assignee.worker + (e.assignee.terminal ? "@" + e.assignee.terminal : ""), e.successor && "→ " + e.successor, e.kind === "reparent" && "→ ^" + (e.parent_thread ?? "none")].filter(Boolean).join(" "));
    if (e.body) {
      const kept = KEEP_KINDS.has(e.kind) || i >= tailStart;
      const total = !full && e.body_ref ? e.body_ref.bytes : Buffer.byteLength(e.body);
      const text = full ? e.body : kept ? preview(e.body, 12, 1200) : clip(e.body, 100);
      const hidden = text === e.body && (full || !e.body_ref) ? 0 : Math.max(0, total - Buffer.byteLength(text));
      const more = hidden ? `⋯ +${hidden}B · feed body ${e.id}` : null;
      lines.push(kept ? text.split("\n").map((l) => "  " + l).join("\n") + (more ? "\n  " + more : "") : "  " + text + (more ? " " + more : ""));
      if (hidden) { cut++; hiddenBytes += hidden; }
    }
    if (e.head) lines.push("  ⊙ " + ["@" + shortHead(e.head), e.summary, e.dead_end && "dead end: " + clip(e.dead_end, full ? 2000 : 200), e.witness && JSON.stringify(e.witness), e.url && "🔗 " + e.url].filter(Boolean).join(" · "));
    if (e.options) lines.push("  options: " + e.options.map((o) => o.label + (o.recommended ? " (recommended)" : "")).join(" | "));
    if (e.evidence) { const ev = e.evidence; lines.push("  ⊢ " + [ev.cmd && "$ " + ev.cmd, ev.exit !== null && "exit " + ev.exit, ev.head && "@" + shortHead(ev.head), ev.basis && (ev.basis === "contract" ? "contract check" : "self-chosen command"), ev.summary, ev.url && "🔗 " + ev.url].filter(Boolean).join(" · ")); }
  });
  if (hiddenProgress > 0) lines[hiddenSlot] = `⋯ ${hiddenProgress} progress events hidden · loomr show ${t.thread} --kind progress`;
  if (!events.length) lines.push(kind ? `(no ${kind} events${since ? ` after ${since}` : ""})` : `(no events after ${since})`);
  if (cut) lines.push(`⋯ ${cut} of ${shownCount} bodies cut, ${hiddenBytes}B hidden · all: feed show ${t.thread} --full · one: feed body <id>`);
  const clock = workerThread === t.thread && workerClockLine(t, now);
  if (clock) lines.push(clock);
  return [...lines, "cursor " + cursor].join("\n") + "\n";
}

export const USAGE = [
  "loomr skills [--cwd <dir>] [--json]",
  "loomr ls [--repo <r>] [--filter current|open|ready|stale|blocked|live|all] [--ready|--stale|--all] [--limit N] [--json]",
  "loomr show <thread> [--since <id>] [--kind <k>] [--full] [--json] | body <event_id> | search <query> [--repo <r>] [--limit N] [--all] [--json]",
  "loomr brief [--repo <r>] [--after <seq>] [--json]",
  "loomr words <thread> [--json]   the user's own words on a thread, exactly as they were given",
  "loomr limit [ls] [--dir <d>] [--json] | limit propose <text>|- [--until <time>] | limit propose --drop <id> | limit add <text>|- [--until <time>] | limit drop <id>   temporary limits the user sets on a repo (every spelling and worktree of it is one repo). Those in force go into the Lead's brief after compact, clear and restart, and into every worker's first prompt. A lead only proposes: the proposal is an approval card in the Inbox, and it is not in force until the user approves it there; --drop asks to take one back. add and drop are for the user, in a terminal of their own. --until: 3h, 2d, 2026-12-31, 2026-12-31T18:00 or with a zone. At most 200 characters each, 10 limits and 1200 characters a repo. Lasting rules belong in CLAUDE.md or AGENTS.md",
  "loomr view [--repo <r>] [--filter ...|--ready|--stale|--all] [--threads <a,b>] [--desk] [--json]   one read for a whole panel: {threads, events}. threads is what ls prints for the same flags; events maps each thread the panel streams (the newest non-retired ones) and each one --threads names to the events show prints for it",
  "loomr lead [--dir <path>] [--agent agy|claude|codex|pi] [--model <m>] [--repo <r>] [--print-cmd] [--force] [--name <label>] [--effort <e>] [--unguarded] [--resume [<session-id>]]   start the repo's lead here (on Windows --agent droid too; agent and model: see loomr config; --name: what the web and Herdr call it, at most 32 characters): L0 brief warm-start, guard on; claude, agy and pi also deny file edits, codex by its hook; refused while the repo has another live lead, unless --force. --resume: continue the agent's most recent session, or that one, with no new brief or prompt",
  "loomr lead models [--json]   the engines on PATH and the models each one lists on this computer; a source that starts with fallback: means the engine told us nothing",
  "loomr lead --check [--dir <path>] [--agent <a>] [--model <m>] [--json]   say whether a lead would start, and start nothing: engine on PATH, model of another vendor, folder, guard, another live lead",
  "loomr lead rename <terminal> --name <label>   name a live lead, --name \"\" for its default again",
  "loomr bot add <id> --repos <r1,r2> [--host <url>] [--json] | bot ls [--json] | bot revoke <id> [--json] | bot webhook set <id> --url <https url> (--secret <s> | --secret-stdin) [--auth hmac-sha256|bearer|stripe] [--window <seconds>] | bot webhook clear|test <id> [--json]   the external chat bots that may call loomr serve's /v1 contract. add issues a bearer token, shown once (the config file keeps its sha256 only), with the remote MCP config to paste into the client (--host: the base URL it reaches serve at, default http://127.0.0.1:4200). webhook set: serve POSTs to the bot's URL (https, or http to localhost) when something new waits on its human, after a merge window (--window, default 10s), signed with the secret (--auth: hmac-sha256 X-Hub-Signature-256 by default, bearer, or stripe-style X-Loomr-Signature); the URL and secret go to a 0600 file of their own, and only the host is ever shown. test sends one signed loomr.test event. revoke and clear drop the webhook",
  "loomr config [--json] | config --schema [--json] | config apply [--file <path>] [--json] | config set lead.agent|lead.model|lead.effort|worker.agent|worker.model|worker.effort|decision.provider|decision.light_model|decision.heavy_model <value>   show which agent and model the lead and the workers get and where each comes from, or save one (\"\" clears it). Order: --agent/--model, env, config file, first agent CLI on PATH (lead: agy, claude, codex, pi; worker: claude, codex, agy, pi); another vendor's model is refused, except on pi. Optional decision model (off by default, needs its API key): with both tiers set, post|dispatch --launch without --model asks it light or heavy and takes that tier's model; any failure keeps the usual model. --schema: every section, field and rule the file takes, with live models, an example and the current values, written from the checks themselves. apply: a JSON object on stdin (or --file) with any of lead, worker, workers, auto, decision, each section whole; all of it holds or nothing is written (exit 2 names the refusal)",
  "loomr post --repo <r> --title <t> [--thread <id>] [--parent <t>] [--needs <a,b>] [--body <t>|-] [--words <text>|- | --words-file <path> | --no-words] [--auto] [--tier L0|L1|L2] [--owns <p1,p2,...>] [--setpoint <1..500 chars> [--observe-window <60..86400>]] [--launch --model <m> ...]   --words: what the user said, copied exactly and never summed up; loomr stores it and puts it letter for letter, apart from your own text, in the first prompt of every worker of the thread (at most 20000 characters a thread; more words on a later dispatch join the first). --words-file is the safe way for quotes, backticks, line breaks and long text. --no-words marks a task that is your own idea; with neither, loomr reminds you. --setpoint states what must hold in the running system: a passing verify then leaves the thread OBSERVING, not VERIFIED, and its dependents waiting, until loomr observe rules on that head; it is mandatory when .loomr/contract.json on main sets require_setpoint: true, or observe_fanin: true and the thread needs 2 or more others, or observe_paths and it owns one of them (read from --repo-dir, else from here when here is a checkout of --repo); --observe-window <seconds> has serve block the thread for a human when no ruling came in that time after the verify. --launch takes the flags of dispatch --launch: --worker <profile> takes a named profile's agent, model and effort from the config file's workers, each overridden by its own flag. --auto hands the goal to loomr auto: tier L0 (one worker) unless --tier says L1 (several models race, the first proven branch wins) or L2 (never launched, waits for your approval). --owns (or an \"OWNS:\" bullet list in the body) names the only paths its branch may change: dir/, an exact path, or a glob with *",
  "loomr apply [<file>|-] [--repo <r>] [--dry-run] [--json] [--repo-dir <d>]   post an approved multi-step plan as autonomous goals, all of them or none. The plan is JSON, from a file or stdin: {\"repo\": \"app\", \"steps\": [{\"id\": \"a\", \"title\": \"...\", \"body\": \"...\", \"tier\": \"L0\", \"owns\": [\"src/a.js\"], \"needs\": [], \"setpoint\": \"...\"}, ...], \"words\": \"<the user's own words, exact>\"}. words may also stand on a step, and is false when the plan is your own idea; id is local to the plan; needs names other ids of the plan or existing threads; tier is L0 unless set, and L0 and L1 must declare owns; setpoint is optional, unless the repo's contract demands one (require_setpoint, observe_fanin, observe_paths, read as for post). An unknown key or reference, a duplicate id or a cycle refuses the whole plan. --repo wins over the plan's repo; --dry-run checks the plan and prints its order, and writes nothing",
  "loomr deliver --watch   (Windows; the Herdr window runs it) hands answers, evidence and worker exits to their Lead while the window is open: no port, no automatic dispatch, verify or ship",
  "loomr auto status [--repo <r>] [--json] | auto tick [--repo <r>] [--repo-dir <d>] [--dry-run] [--json] | auto hold <t> --reason <s> | auto resume <t> | auto pause --repo <r> [--reason <s>] | auto unpause --repo <r>   autonomous delivery of the goals posted with --auto. tick takes one step, then exits: fail an attempt whose terminal died, probe a delivered branch, deliver a proven one, prove a finished one (critical paths, OWNS, weakened tests, then the check), or launch the next ready goal. The critical paths and the check, deliver and probe commands come from .loomr/contract.json on the repo's main (loomr init writes one); without it nothing launches. status shows each goal's energy: E4 open, E3 candidate, E2 proven, E1 delivered, E0 verified. A failed goal is held until resume; an L0 goal with a dead end or a failed attempt launches next as L1; a BLOCKED thread, a pause or 2 failed ships in a row stop the whole repo, and unpause also closes that circuit. Config file section: {\"auto\": {\"wip\": 2, \"l0\": [\"claude:opus\"], \"l1\": [\"claude:opus\", \"agy\"]}}",
  "loomr init [--dir <path>] [--force] [--json]   write .loomr/contract.json for the git repo at --dir (default: here) from the stack found there: critical (paths only a human may merge), check (run before the proof in the branch's worktree, or on its merge with main in a private clone when the branch is behind main; a red check runs once more), deliver (run in the main checkout, must be safe to run twice), probe (optional, run after deliver; the goal is verified only when it exits 0), and by hand require_setpoint (optional, default false; true makes post and apply refuse a thread without a setpoint), observe_fanin (optional, default false; true makes them refuse one that needs 2 or more others without a setpoint), observe_paths (optional paths, matched like critical; they refuse a thread that owns one without a setpoint, and verify refuses a commit that touches one) and observe (optional; serve starts it once per verified head of a thread that enters OBSERVING, in the main checkout, to rule with loomr observe). deliver and probe get LOOMR_BRANCH, LOOMR_HEAD, LOOMR_THREAD and LOOMR_REPO; observe gets LOOMR_THREAD, LOOMR_HEAD, LOOMR_SETPOINT, LOOMR_REPO and, with a window, LOOMR_OBSERVE_WINDOW_S. Review it and commit it to main, the only place it is read from; an existing one is kept unless --force",
  "loomr dispatch <t> (--worker <w> --terminal <id> --accept <t>|- | --launch [--worker <profile>] [--agent claude|agy|codex|pi] [--model <m>] [--effort <e>] [--repo-dir <d>] [--cmd <c>] [--sandbox|--no-sandbox]) [--words <text>|- | --words-file <path> | --no-words] [--runtime auto|hc|rex] [--force] [--rethink <reason>]   without --launch --worker names the worker; with it a profile from the config file's workers (loomr config lists them). --launch confines the worker to its worktree with sandbox-exec when macOS has it (its own branch only, no host secrets, replies through an outbox that serve posts within 2s); --no-sandbox or LOOMR_NO_SANDBOX=1 runs it unconfined, --sandbox refuses to launch without it. --rethink: see reply",
  "loomr reply <t> --kind progress|evidence|decision|blocked|reply [--role worker|lead|human [--approve]] [--blocked-kind needs_input|awaiting_approval [--head <sha>]] [--option <a> ... [--recommend <a>]] [--for-event <id>] [--for-head <sha>] [--cmd <c> --exit <n> --head <h> | --file <p>] [--summary <s>] [--url <u>] [--dead-end <tried X; failed because Y> ...] [--rethink <reason>] [--to-bot] <text>|-   A lead's or a human's reply or decision reaches the thread's live worker as one notice naming the event (read it with loomr body <id>); a human's answer to a card the Lead filed, or one that no live worker takes, goes to the repo's Lead. --to-bot (a lead's --kind reply only) addresses the repo's external bots instead: serve's webhook pushes it to them, and no worker hears of it nor counts it as rework. Without --role, the thread's dispatcher or a guarded Lead of its repo writes as lead, and --kind defaults to reply. --dead-end records a failed path (not with --kind reply): show lists them all, --launch hands the worker the last 5. A blocked's --head pins the commit it asks about (awaiting_approval: the evidence head by default); a human reply approves that one question and head, and --for-event / --for-head refuse it (exit 2) once the thread asks something else. Rework breaker: after " + REWORK_LIMIT + " rounds of worker evidence answered by lead rework with no human ruling or passing verify, a lead's reply, decision, dispatch or send on the thread exits 2 and writes nothing; file a blocked card, retire the thread, or pass --rethink \"<root cause and new approach, >=" + RETHINK_MIN + " chars>\" (recorded on the event) to reset it",
  "loomr submit [<thread>] -m|--message <commit-msg> --summary <outcome> [--pre <fast-cmd>] [--cmd <check-cmd>] [--url <u>] [--body <notes>|-] [--json]   a worker's close-out in one step: --pre, git add -A and commit, the check (default: scripts/harness.sh check, else the contract's check), then the evidence reply naming HEAD. A red check undoes that commit (changes stay staged), writes nothing and exits with its code. <thread> defaults to FEED_THREAD; -m may be left out on a clean worktree",
  "loomr verify (--thread <t> | --repo <r> --head <h>) [--retire] [--setpoint <1..500 chars>] [--summary <s>] [--json] [--repo-dir <d>] (-- <argv> | --file <p>)   runs <argv> here and records the exit it saw, the only proof of a commit there is. When main holds .loomr/contract.json, only its check proves: leave out -- <argv> and loomr runs it; any other command is noted for reference, verifies nothing and exits 1. Without a contract the command is yours to choose, and loomr show says so. <argv> is the acceptance command as separate words, no shell (a shell line: -- sh -c '<line>'); it gets no FEED_*, HC_* or LOOMR_OUTBOX, and its whole process group is killed after " + VERIFY_LIMIT_MS / 1000 + "s (exit 124). The head is a commit sha, never a name such as HEAD. Stand in a clean checkout whose HEAD contains it: anywhere else it exits 2, runs nothing and writes nothing. Exit 0: the threads at that head are VERIFIED, or OBSERVING with a setpoint. Any other exit: recorded with the end of the output, not verified, and loomr exits 1. HEAD moved while it ran: exit 1, nothing written. After " + VERIFY_FAILS + " failures on a head it exits 2 until the worker posts evidence again. --thread takes the repo and the head from the thread's evidence and binds to that thread alone; without it, every thread of the repo at that head is verified (exit 2 if the thread has no evidence head, or if a --repo or --head also given disagrees). --file <p> checks a file's sha256 instead: --head is the expected digest. When the repo's contract sets observe_paths, it first reads the files the head really touches from git (the whole branch when it is ahead of main; checkout: --repo-dir, here, else the one loomr finds for the repo): if one matches and a thread it names has no setpoint, or git cannot tell, it exits 2 before anything runs. --setpoint gives those threads one, so they go to OBSERVING. A passing verify also runs the ratchet on the threads it verifies and prints one line for each that struck (--json: ratchet[]); --retire then removes their worktrees and terminals",
  "loomr observe ok|drift <t> --head <sha> [--summary <1..500 chars>] [--dead-end <text>] [--witness <json object, 2KB at most>] [--url <u>] [--role lead|human] [--json]   rule on the setpoint of a verified thread at the head it runs; any other head exits 2 and writes nothing. ok: the thread is VERIFIED and unlocks its dependents; it needs --summary and proof, a non-empty --witness or a --url, else it exits 2 and writes nothing. drift: needs neither; that head never counts as verified again, --dead-end (else the summary) is pinned as a dead end, and the repo's Lead is told to rework it; drift on a second head blocks the thread (observe_breaker) for a ruling. The same ruling on the same head counts once. --witness holds aggregates such as {\"p95_ms\": 180}: arrays are refused, so no raw rows reach the ledger",
  "loomr ratchet <t> [--files <a,b>] [--repo-dir <d>] [--json]   2-strike detector: the rework breaker ever tripped on the thread, a dead end, or 2+ lead rejections; or, on a fix thread only, one of its changed files (--files, else its evidence head's diff in --repo-dir) fixed 3+ times in 14 days (git log of --repo-dir, and fix threads); prints the verdict and, when it strikes, a worker brief to lock the pitfall into a red-before-green test",
  "loomr withdraw|supersede|reparent <t> [--by <t>|--parent <t>|none] [<reason>|-] | retire [<t>|--all] [--dry-run] [--force] | prune [--repo <r>] [--older-than 48h] [--dry-run]",
  "loomr decide --input <text>|- (--q <question> [--choice <a,b,...>|--score <low,...,high>] ... | --questions-json <json>|-) [--json]   ask the optional decision model closed questions; with none configured, or on any failure, it prints a fallback (exit 0, --json: {ok: false, fallback: true, reason}) and you decide yourself",
  "loomr outline [read] [--repo <r>] [--json] | outline add <text>|- [--repo <r>] [--queue] [--json]   one outline per workspace, <feed dir>/outlines/<repo>.md (--repo defaults to the current git repo, a worktree's own repo, else the cwd's name); add appends a draft line, --queue marks it for the idle pull: serve hands it to the repo's lead once the repo has no BLOCKED thread, no working worker and an idle lead. Only that delivery strikes a line through (sent)",
  "loomr --version|-v | update [--json]   --version prints the version (package.json), and a second line when the last check found a newer release; it never goes online. update asks GitHub for the latest release now and caches it for 24h, which loomr serve also refreshes in the background and shows on the web page. Upgrade: git pull && ./install.sh, then restart loomr serve. LOOMR_NO_UPDATE_CHECK=1 turns every check off",
  "loomr migrate [--from <dir|jsonl>] [--to <db>] [--allow-skip-bad] [--json] | migrate --rollback <backupDir> [--json]   move a feed-v2.jsonl store (blobs/ and the JSON files beside it) into one SQLite loomr.db, once, with loomr serve stopped. It builds and checks a staging copy, swaps it in, then moves every old file into <dir>/backup-pre-sqlite-<time> with a MANIFEST.json; any failure leaves the old store as it was. Defaults: --from is the directory of FEED_FILE, --to is loomr.db in it. An unreadable feed line, a damaged blob or a damaged JSON file refuses the migration and is named; --allow-skip-bad drops them, and the manifest lists each. --rollback puts every old file back byte for byte and keeps the database beside them as loomr.db.rolled-back-<time>, with whatever was written since",
  "loomr send <terminal> [--runtime auto|hc|rex] [--raw] [--rethink <reason>] <text>|- | serve [--host 127.0.0.1] [--port 4200] | guard [on|off|status|install|uninstall [--dry-run]|check [--agent agy|codex|pi]|stop [--agent agy]|brief]",
  "env: FEED_FILE, FEED_AUTHOR, FEED_TERMINAL, FEED_LIVE, LOOMR_OUTBOX (a confined worker's outbox dir: reply writes a draft there, posted within 2s by serve or by the next auto tick), LOOMR_NO_SANDBOX=1 (run --launch workers unconfined; on Windows only this or --no-sandbox does, and the ledger marks them), REX_BIN, LOOM_NO_NOTIFY=1, LOOMR_LEAD_AGENT, LOOMR_LEAD_MODEL, LOOMR_WORKER_AGENT, LOOMR_WORKER_MODEL, LOOMR_CONFIG (config file, ~/.config/loomr/config.json), LOOMR_DECISION_PROVIDER (gemini-decision-2|off), GEMINI_API_KEY, GEMINI_BASE_URL",
].join("\n");

const FLAGS = new Set(["approve", "json", "force", "help", "full", "all", "launch", "dry-run", "retire", "ready", "stale", "raw", "print-cmd", "queue", "auto", "schema", "secret-stdin", "to-bot", "desk", "watch", "check", "sandbox", "no-sandbox", "allow-skip-bad", "unguarded", "no-words"]);
const VALUES = new Set(["repo", "filter", "since", "after", "title", "thread", "parent", "needs", "role", "idempotency-key", "body", "worker", "terminal", "accept", "runtime", "kind", "blocked-kind", "cmd", "exit", "head", "summary", "file", "by", "repo-dir", "agent", "model", "limit", "option", "recommend", "dead-end", "session", "settings", "host", "port", "url", "message", "pre", "older-than", "cwd", "dir", "name", "files", "threads", "tier", "owns", "reason", "for-event", "for-head", "effort", "rethink", "repos", "secret", "auth", "window", "setpoint", "observe-window", "witness", "from", "to", "rollback", "words", "words-file", "until", "drop"]);
export function parseArgv(args, short = {}) {
  const values = {}, positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = short[args[i]] ?? args[i];
    if (arg === "--") { positionals.push(...args.slice(i + 1)); break; }
    if (arg === "-h") { values.help = true; continue; }
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const eq = arg.indexOf("="), name = arg.slice(2, eq < 0 ? undefined : eq);
    if (FLAGS.has(name) && eq < 0) values[name] = true;
    else if (name === "resume") {
      const val = eq >= 0 ? arg.slice(eq + 1) : args[i + 1]?.startsWith("-") === false ? args[++i] : true;
      if (val === "") usage("--resume= needs a session id");
      values[name] = val;
    } else if (VALUES.has(name)) {
      if (eq < 0 && i + 1 >= args.length) usage("--" + name + " needs a value");
      const val = eq < 0 ? args[++i] : arg.slice(eq + 1);
      if (name === "option" || name === "dead-end") (values[name] ??= []).push(val); else values[name] = val;
    } else usage("unknown option: " + arg);
  }
  return { values, positionals };
}

const HOST_ONLY = new Set(["post", "apply", "dispatch", "verify", "observe", "withdraw", "supersede", "reparent", "prune", "retire", "auto", "send", "migrate", "init", "bot", "lead", "orch", "update", "deliver"]);
const textArg = async (v, stdin) => (v === "-" ? await stdin() : v ?? null);
const parseExit = (v) => (v === undefined ? null : /^-?\d+$/.test(v) ? Number(v) : usage("--exit must be an integer"));
const pickRuntime = (t, c) => { try { return runtimeOf(t, c ?? "auto"); } catch (e) { usage(e.message); } };

async function evidenceFrom(v) {
  if (v.url !== undefined && v.kind !== "evidence") usage("--url goes with reply --kind evidence only");
  const url = v.url === undefined ? {} : { url: v.url.trim() || usage("--url needs a non-empty url or path") };
  if (v.file !== undefined) {
    if (v.cmd !== undefined || v.exit !== undefined) usage("--file sets cmd and exit itself");
    const digest = sha256(await Bun.file(v.file).bytes().catch(() => usage("cannot read --file " + v.file))), head = v.head ?? digest;
    return { cmd: "sha256 " + v.file, exit: head === digest ? 0 : 1, head, summary: head === digest ? v.summary ?? null : "sha256 mismatch: file is " + digest, ...url };
  }
  return ["cmd", "exit", "head", "summary", "url"].some((k) => v[k] !== undefined)
    ? { cmd: v.cmd ?? null, exit: parseExit(v.exit), head: v.head ?? null, summary: v.summary ?? null, ...url } : null;
}
async function touchedFiles(dir, head, exec) {
  const git = async (...args) => { const r = await exec(["git", "-C", dir, ...args]); if (r.code !== 0) throw new Error("git " + args[0] + ": " + (oneLine(r.stderr || r.stdout) || "exited " + r.code)); return String(r.stdout); };
  const commit = (await git("rev-parse", "--verify", "--end-of-options", head + "^{commit}")).trim();
  const [, ...parents] = (await git("rev-list", "--parents", "-n", "1", commit)).trim().split(" "), base = (await git("merge-base", "refs/heads/main", commit)).trim();
  const range = base !== commit ? [base, commit] : parents.length > 1 ? [parents[0], commit] : ["--no-commit-id", "--root", commit];
  return (await git("diff-tree", "-r", "--name-only", "--no-renames", "-z", ...range)).split("\0").filter(Boolean);
}
let guardMod;
async function runGuard(rest, { env, stdin, now, exec }) {
  const file = env.FEED_FILE || DEFAULT_FILE, home = homeOf(env) ?? "";
  const envelope = env.HC_TERMINAL_ID && (!rest.length || rest[1] === "pi");
  if ((((!rest.length || rest[0] === "--agent") && !envelope) || (rest.length === 1 && (rest[0] === "stop" || rest[0] === "brief"))) && !existsSync(dirname(file) + "/orchestrators")) return { code: 0, out: "" };
  guardMod ??= await import("./guard.js");
  const parsed = rest.length ? parseArgv(rest) : { values: {}, positionals: [] };
  if (parsed.values.help) return { code: 0, out: USAGE + "\n" };
  const sub = parsed.positionals[0], v = parsed.values;
  if (!sub || sub === "check") {
    const no = guardMod.preToolUse(await stdin(), file, home, env, v.agent);
    if (no && !no.agy) throw new Exit(2, no.reason);
    return { code: 0, out: no ? JSON.stringify({ decision: "deny", reason: no.reason }) + "\n" : "" };
  }
  const input = sub === "stop" || sub === "brief" ? await stdin() : null, reading = (fn) => Promise.resolve().then(fn).catch((e) => { throw new Exit(1, "guard " + sub + ": " + e.message); });
  if (sub === "stop") {
    const no = await reading(() => guardMod.stopVerdict(input, file, env, now, v.agent));
    if (no && !no.agy) throw new Exit(2, no.reason);
    return { code: 0, out: no ? JSON.stringify({ decision: "continue", reason: no.reason }) + "\n" : "" };
  }
  if (sub === "brief") {
    const out = await reading(() => guardMod.briefHook(input, file, env, async ({ cwd, session_id: session }, fresh) => { const { dir } = leadScope({ file, env, cwd, session }); return fresh ? limitsText(file, dir, now) : (await executeBrief({ file, cwd, dir, env, exec, now })).text; }));
    return { code: 0, out: out ? out + "\n" : "" };
  }
  if (sub === "install" || sub === "uninstall") {
    const settings = v.settings ?? (await import("node:path")).join(home, ".claude/settings.json"), abs = home + "/.local/bin/loomr", bin = process.platform === "win32" ? guardMod.loomrExe(home) : guardMod.homeBin(abs, home), dry = Boolean(v["dry-run"]), bad = [];
    let out = "";
    const did = (fresh, what, path) => (fresh ? (dry ? "would  install " : "installed ") : "ok     ") + what + " loomr guard in " + path + "\n";
    for (const { agent, path } of [{ agent: "claude", path: settings }, ...(v.settings ? [] : guardMod.agentHookFiles(home, env))]) {
      try {
        if (agent === "pi") {
          if (sub === "install") out += did(guardMod.installPi(path, guardMod.homeBin(bin, home), { dryRun: dry }), "Pi extension", path);
          else out += guardMod.uninstallPi(path, { dryRun: dry }) ? (dry ? "would  remove " : "remove ") + path + "\n" : "ok     no loomr guard extension at " + path + "\n";
        } else if (sub === "uninstall") {
          const removed = guardMod.uninstall(path, { dryRun: dry, ...(agent === "claude" ? {} : { key: guardMod.AGENT_HOOKS[agent].key, drop: true }) });
          out += removed.map((r) => (dry ? "would  unhook " : "unhook ") + r + " in " + path + "\n").join("") || "ok     no loomr guard hook in " + path + "\n";
        } else if (agent === "claude") out += did(guardMod.install(path, bin, { dryRun: dry }), "PreToolUse+Stop+SessionStart", path);
        else {
          const fresh = guardMod.installAgent(path, bin, agent, { dryRun: dry });
          out += did(fresh, guardMod.AGENT_HOOKS[agent].stop ? "PreToolUse+Stop" : "PreToolUse", path);
          if (fresh && !dry && agent === "codex") out += "note   Codex runs a new hook only after you trust it: start codex once and accept the review, or open /hooks\n";
        }
      } catch (e) { bad.push("refuse: " + path + (agent === "pi" ? " is not loomr's" : " is not valid JSON") + ", left untouched (" + e.message + ")"); }
    }
    if (bad.length) throw new Exit(1, out + bad.join("\n"));
    return { code: 0, out };
  }
  if (!["on", "off", "status"].includes(sub)) usage("guard takes on|off|status|install|uninstall|check|stop|brief, or hook input on stdin");
  const session = v.session ?? env.CLAUDE_CODE_SESSION_ID ?? env.HC_TERMINAL_ID ?? env.REX_BLOCK;
  if (!session) usage(`guard ${sub} needs --session <id> (or run it inside Claude Code, hc or rex)`);
  const terminal = env.FEED_TERMINAL || env.HC_TERMINAL_ID || env.REX_BLOCK || null;
  if (sub !== "status" && !guardMod.setRole(file, session, sub === "on", { ts: new Date(now).toISOString(), terminal, cwd: env.PWD ?? null })) usage("bad session id: " + session);
  return { code: 0, out: (isOrchestrator(file, session) ? "lead " : "not lead ") + session + "\n" };
}

async function runDecide(rest, { env, stdin, fetch }) {
  const { parseDecideArgs, checkQuestions, decide, formatDecision } = await import("./decide.js"), a = parseDecideArgs(rest);
  if (a.help) return { code: 0, out: USAGE + "\n" };
  if (a.error) usage(a.error);
  const input = a.input === "-" ? await stdin() : a.input;
  let questions = a.questions;
  if (!questions) {
    const raw = a.questionsJson === "-" ? await stdin() : a.questionsJson;
    try { questions = JSON.parse(raw); } catch (e) { usage("--questions-json is not valid JSON: " + e.message); }
  }
  const problem = checkQuestions(questions);
  if (problem) usage("--questions-json: " + problem);
  if (!input?.trim()) usage("decide needs a non-empty --input");
  const r = await decide({ input, questions }, { env, settings: await decisionOf(env), fetch });
  return { code: 0, out: a.json ? JSON.stringify(r) + "\n" : formatDecision(r, questions) };
}

async function readStdin() {
  const hold = setInterval(() => {}, 1000);
  try { return await Bun.stdin.text(); } finally { clearInterval(hold); }
}

export async function run(argv, deps = {}) {
  const env = deps.env ?? process.env, stdin = deps.stdin ?? readStdin, now = deps.now ?? Date.now(), exec = deps.exec ?? spawnExec;
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") return { code: 0, out: USAGE + "\n" };
  if (command === "--version" || command === "-v") { const { cachedUpdate, versionText } = await import("./update.js"); return { code: 0, out: versionText(cachedUpdate({ file: env.FEED_FILE || DEFAULT_FILE, env })) }; }
  if (selfConfined()) {
    if (HOST_ONLY.has(command)) throw new Exit(1, command + " is refused in a sandbox: a confined worker reports through loomr reply and loomr submit only");
    if (command === "limit" && rest[0] && !rest[0].startsWith("-") && rest[0] !== "ls") throw new Exit(1, "limit " + rest[0] + " is refused in a sandbox: a worker reads the limits, and raises blocked when one is in its way");
    if ((command === "reply" || command === "submit") && !env.LOOMR_OUTBOX) throw new Exit(1, command + " is refused in a sandbox without LOOMR_OUTBOX: a confined worker never writes the ledger itself");
  }
  if (command === "guard") return runGuard(rest, { env, stdin, now, exec });
  if (command === "decide") return runDecide(rest, { env, stdin, fetch: fetchFn });
  const cut = command === "verify" ? rest.indexOf("--") : -1, checkArgv = cut < 0 ? null : rest.slice(cut + 1);
  const { values: v, positionals } = parseArgv(cut < 0 ? rest : rest.slice(0, cut), command === "submit" ? { "-m": "--message" } : {});
  if (v.help) return { code: 0, out: USAGE + "\n" };
  if (command === "update") {
    if (positionals.length) usage("update takes no positional arguments");
    const { updateCommand } = await import("./update.js"), r = await updateCommand({ file: env.FEED_FILE || DEFAULT_FILE, env, now, fetchFn: deps.fetch });
    return { code: r.code, out: v.json ? JSON.stringify(r.data) + "\n" : r.text };
  }
  if (command === "skills") {
    const { scanSkills } = await import("./skills.js"), skills = scanSkills({ cwd: v.cwd ?? null, home: homeOf(env) });
    return { code: 0, out: v.json ? JSON.stringify({ ok: true, skills }) + "\n" : skills.map((k) => k.name + "\t" + k.description).join("\n") + "\n" };
  }
  if (command === "bot") {
    const { botCommand } = await import("./bot.js");
    const r = await botCommand({ args: positionals, repos: v.repos, host: v.host, url: v.url, secret: v.secret, secretStdin: v["secret-stdin"], auth: v.auth, windowSec: v.window, env, stdin, post: fetchFn, now });
    return { code: r.code ?? 0, out: v.json ? JSON.stringify(r.data) + "\n" : r.text };
  }
  if (command === "config") {
    const { configView, formatConfig, setConfig, configSchema, formatSchema, discoverModels, applyConfig } = await import("./config.js"), [sub, name, value, ...extra] = positionals;
    if (v.schema) {
      if (sub) usage("config --schema takes no subcommand");
      const schema = configSchema({ env, models: await discoverModels({ env }) });
      return { code: 0, out: v.json ? JSON.stringify(schema) + "\n" : formatSchema(schema) };
    }
    if (sub === "apply") {
      if (name !== undefined) usage("config apply reads a JSON object from stdin, or --file <path>");
      const text = v.file !== undefined ? await Bun.file(v.file).text().catch((e) => fail("config apply: cannot read " + v.file + ": " + e.message)) : await stdin();
      const { applied, config } = applyConfig(env, text);
      return { code: 0, out: v.json ? JSON.stringify({ ok: true, applied, ...config }) + "\n" : `applied ${applied.join(", ")} to ${config.path}\n` + formatConfig(configView(env)) };
    }
    if (!sub) { const view = configView(env); return { code: 0, out: v.json ? JSON.stringify(view) + "\n" : formatConfig(view) }; }
    if (sub !== "set" || name === undefined || value === undefined || extra.length) usage("config takes nothing, --schema, apply, or set lead.agent|lead.model|lead.effort|worker.agent|worker.model|worker.effort|decision.provider|decision.light_model|decision.heavy_model <value>");
    return { code: 0, out: setConfig(env, name, value.trim()) };
  }
  if (command === "init") {
    if (positionals.length) usage("init takes no positional arguments: --dir <path> names the repo");
    const [{ initContract }, { gitRoot }] = await Promise.all([import("./contract.js"), import("./launch.js")]), dir = v.dir ?? deps.cwd ?? process.cwd();
    const r = initContract(await gitRoot(dir) ?? usage("not inside a git repo: " + dir), { force: Boolean(v.force) });
    if (!r.ok) throw new Exit(1, r.error);
    const { path, contract: c, unchecked } = r;
    return { code: 0, out: v.json ? JSON.stringify({ path, contract: c, unchecked }) + "\n" : ["wrote " + path, "  critical " + c.critical.join(", "), "  check    " + c.check, "  deliver  " + c.deliver, "  probe    " + (c.probe ?? "(none)"),
      ...(unchecked ? ["! no check command found: set one, until then every branch is refused"] : []), "next: review it, then commit it to main, the only place loomr reads it from"].join("\n") + "\n" };
  }
  const emit = (val, text) => ({ code: 0, out: v.json ? JSON.stringify(val) + "\n" : text });
  if (command === "migrate") {
    if (positionals.length) usage("migrate takes no positional arguments: --from, --to and --rollback name the paths");
    if (v.rollback !== undefined && (v.from !== undefined || v.to !== undefined || v["allow-skip-bad"])) usage("--rollback takes its paths from the backup's MANIFEST.json: drop --from, --to and --allow-skip-bad");
    const { migrate, rollback, formatMigration, formatRollback } = await import("./migrate.js");
    if (v.rollback !== undefined) { const r = rollback({ backup: v.rollback, now }); return emit(r, formatRollback(r)); }
    const r = migrate({ from: v.from, to: v.to, feed: env.FEED_FILE || DEFAULT_FILE, allowSkipBad: Boolean(v["allow-skip-bad"]), now });
    return emit(r, formatMigration(r));
  }
  const file = env.FEED_FILE || DEFAULT_FILE, caller = callerOf(env), { author, terminal } = caller, key = v["idempotency-key"] ?? null;
  const live = async () => (await liveThreads({ file, env, exec })).threads;
  const threadIn = (feed, id) => { if (!id) usage(command + " needs <thread>"); return feed.thread(id) ?? usage("unknown thread: " + id); };
  const openIn = (feed, id) => {
    const t = threadIn(feed, id);
    if (t.retired) throw new Exit(1, `retired: ${t.thread} is ${threadStatus(t, new Set())} since ${t.retired.event}; post a new thread instead`);
    return t;
  };
  const written = (event, duplicate, changes = []) => ({ code: 0, out: writtenLine(event, duplicate), event, duplicate, changes });
  const write = (build, k = key) => { const { event, duplicate, changes } = appendAs({ file, caller, key: k, now }, build); return written(event, duplicate, changes); };
  let mine;
  const authorRole = async () => (mine ??= v.role === undefined && rethink === null && !env.FEED_THREAD && process.platform === "win32" && await (deps.byPerson ?? (await import("./caller.js")).typedByPerson)({ file, env, exec })) ? "human" : LEAD_ROLE;
  const claim = (id, k, act) => withLock(file, "claim:" + (id || usage(command + " needs <thread>")), async () => {
    const { prior, t } = look(file, (feed) => { const prior = k === null ? null : feed.keyed(k); return { prior, t: prior ? null : openIn(feed, id) }; });
    if (prior) return written(prior, true);
    if (t.terminal && !v.force) {
      const { ok, live, why } = await makeRuntime(t.runtime, { env, exec }).status();
      if (!ok) throw new Exit(1, `busy: ${t.runtime} terminal ${t.terminal} (worker ${t.worker}) may still hold ${t.thread}: ${noAnswer(t.runtime, why)}; --force takes it over`);
      if (live.has(t.terminal)) throw new Exit(1, `busy: ${t.thread} is held by live ${t.runtime} terminal ${t.terminal} (worker ${t.worker}); --force takes it over`);
    }
    const foreign = v.force ? null : await foreignLead(file, { caller: terminal, t, env, exec });
    if (foreign) throw new Exit(1, foreign);
    const allowed = (feed) => {
      if (openIn(feed, id).terminal !== t.terminal) throw new Exit(1, `busy: ${id} was dispatched to another terminal meanwhile`);
      reworkGate(feed.trail(id), id, rethink);
    };
    look(file, allowed);
    const role = await authorRole();
    return act(t, (fields, words = null) => write((feed) => { allowed(feed); return { kind: "dispatch", role, thread: t.thread, repo: t.repo, rethink, words: wordsField(feed, words), ...fields }; }, k));
  });
  const launchAgent = async (task) => {
    if (v.terminal) usage("--launch starts its own terminal; drop --terminal");
    const [{ AGENTS }, { LEAD_ONLY, resolveAgent, resolveWorkerProfile, checkModel, modelMismatch, effortProblem }] = await Promise.all([import("./launch.js"), import("./config.js")]);
    const fromProfile = (p) => {
      const same = v.agent === undefined || v.agent === p.agent, from = "worker profile " + p.name;
      const model = v.model !== undefined ? { model: v.model || null, modelFrom: "--model" } : same ? { model: p.model, modelFrom: p.model ? from : null } : { model: null, modelFrom: null };
      const effort = v.effort !== undefined ? { effort: v.effort || null, effortFrom: "--effort" } : same ? { effort: p.effort, effortFrom: p.effort ? from : null } : { effort: null, effortFrom: null };
      return { agent: v.agent ?? p.agent, agentFrom: v.agent !== undefined ? "--agent" : from, ...model, ...effort, profile: p.name };
    };
    if (v.cmd && (v.worker !== undefined || v.effort !== undefined)) usage("--cmd runs no agent: drop --worker and --effort");
    let picked = v.cmd ? { agent: v.agent ?? "claude", agentFrom: "--agent", model: null } : v.worker !== undefined ? fromProfile(resolveWorkerProfile(v.worker, { env })) : resolveAgent("worker", { flags: v, env });
    if (picked.agent === "droid") usage(LEAD_ONLY + ". Pick claude or agy for this worker");
    if (!AGENTS[picked.agent]) usage("--agent must be " + Object.keys(AGENTS).join("|") + (picked.agentFrom === "--agent" ? "" : ` (${picked.agentFrom} is "${picked.agent}")`));
    const effortBad = effortProblem(picked.agent, picked.effort);
    if (effortBad) usage((picked.effortFrom === "--effort" ? "--" : "") + effortBad);
    if (!v.cmd && v.model === undefined && !(picked.profile && picked.model)) {
      const settings = await decisionOf(env);
      if (settings.active && settings.light_model && settings.heavy_model) {
        const { routeModel } = await import("./decide.js"), about = await task().catch(() => null), routed = about && await routeModel(about, { env, settings, fetch: fetchFn });
        if (routed && !modelMismatch(picked.agent, routed.model)) picked = { ...picked, model: routed.model, modelFrom: "decision." + routed.tier + "_model", routed };
      }
    }
    if (!v.cmd && picked.agent === "claude" && !picked.model) usage("--launch with claude needs --model <m> (e.g. opus|sonnet), or a default: loomr config set worker.model opus");
    checkModel(picked);
    return picked;
  };
  const threadTask = (id, accept) => async () => {
    const { t, intent } = look(file, (feed) => ({ t: feed.thread(id), intent: feed.timeline(id).findLast((e) => e.kind === "intent") }));
    return { title: t?.title ?? id, body: [intent ? fullBody(file, intent) : null, accept].filter(Boolean).join("\n\n") };
  };
  const routedLine = ({ routed }) => (routed ? `model ${routed.model}: ${routed.provider} routed it ${routed.tier} (confidence ${routed.confidence.toFixed(2)})\n` : "");
  const profileLine = ({ profile, agent, model, effort }) => (profile ? `worker profile ${profile}: ${[agent, model, effort].filter(Boolean).join(" · ")}\n` : "");
  const launchSandbox = async () => {
    if (v.sandbox && v["no-sandbox"]) usage("--sandbox and --no-sandbox contradict each other");
    if (v["no-sandbox"] || (!v.sandbox && env.LOOMR_NO_SANDBOX === "1")) {
      const { agentCaller, notYours } = await import("./caller.js"), why = await (deps.agentCaller ?? agentCaller)({ file, env, exec });
      if (why) throw new Exit(1, notYours(why, "loomr " + [...argv, ...(v["no-sandbox"] ? [] : ["--no-sandbox"])].map(quoted).join(" ")));
      return null;
    }
    const { SANDBOX_EXEC, detectSandbox } = await import("./confine.js"), found = detectSandbox(env);
    if (found === "sandbox-exec" || found === "winbox") return found;
    if (process.platform === "win32") throw new Exit(1, "nothing was started: the Windows write sandbox failed its self-test here, and a worker runs confined or not at all. Only the person at this computer may start it with no write protection: --no-sandbox (or LOOMR_NO_SANDBOX=1), in a terminal of their own");
    return v.sandbox ? usage("--sandbox confines a worktree with " + SANDBOX_EXEC + " (macOS), and this host has " + (found ?? "no usable OS sandbox")) : null;
  };
  const confineLaunch = async ({ sandbox, inner, tree, thread, slug, worker, agent, repo }) => {
    const [{ SERVE_PORT, confineArgv, outboxRoot, prepareOutbox }, { mkdtempSync }, { tmpdir }, { join }] = await Promise.all([import("./confine.js"), import("node:fs"), import("node:os"), import("node:path")]);
    const common = await spawnExec(["git", "-C", tree.worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (common.code !== 0) throw new Error("cannot find the git common dir of " + tree.worktree + ": " + oneLine(common.stderr || common.stdout));
    const outbox = prepareOutbox(outboxRoot(file), slug + "-launch", { thread, attempt: "launch", author: worker, repo });
    return confineArgv({ argv: inner, workspace: tree.worktree, tmp: mkdtempSync(join(tmpdir(), "loomr-" + slug + "-")), outbox, engine: v.cmd ? null : agent, denyPorts: [SERVE_PORT], env,
      mode: "worktree", commonDir: common.stdout.trim(), branch: tree.branch, sandbox }).argv;
  };
  const boxLaunch = async ({ inner, tree, thread, slug, worker, agent, repo, origin, host }) => {
    const [{ confineArgv, outboxRoot, prepareOutbox, workerDir }, { checkBox }, { resolve }] = await Promise.all([import("./confine.js"), import("./box.js"), import("node:path")]);
    const engine = v.cmd ? null : agent, home = workerDir(file, slug + "-launch", "home"), outbox = prepareOutbox(outboxRoot(file), slug + "-launch", { thread, attempt: "launch", author: worker, repo, ...host.meta, clone: tree.worktree, origin }), tmp = workerDir(file, slug + "-launch", "tmp");
    checkBox({ dirs: [tree.worktree, tmp, outbox], engine, env: { ...env, FEED_FILE: resolve(file) } });
    return confineArgv({ argv: inner, workspace: tree.worktree, tmp, outbox, engine, env, mode: "clone", sandbox: "winbox", stateHome: home }).argv;
  };
  const launchThread = async (threadId, acceptText, picked, k = key, words = null) => {
    const { agent, model, effort = null } = picked, sandbox = await launchSandbox(), boxed = sandbox === "winbox", bare = !sandbox && process.platform === "win32";
    const [{ boxNote, engineRefusal, stateDirOf }, { isPrivateClone, unconfinedArgv, workerDir }, { hostSide }] = await Promise.all([import("./box.js"), import("./confine.js"), import("./reconciler.js")]);
    if (boxed && !v.cmd && engineRefusal(agent)) throw new Exit(1, "nothing was started: " + engineRefusal(agent));
    const [{ AGENTS, DEFAULT_ACCEPT, slugOf, nameOf, firstPrompt, relatedThreads, recallDeadEnds, gitRoot, ensureWorktree, dropWorktree, ensureClone, dropClone }, { resolve }] = await Promise.all([import("./launch.js"), import("node:path")]);
    const runtime = (v.runtime ?? "auto") === "auto" ? (Bun.which("hc") ? "hc" : "rex") : pickRuntime("", v.runtime);
    const repo = await gitRoot(v["repo-dir"] ?? process.cwd()) ?? usage("--repo-dir is not inside a git repo: " + (v["repo-dir"] ?? process.cwd()));
    const body = acceptText || DEFAULT_ACCEPT, rt = makeRuntime(runtime, { env, exec });
    const said = wordsFor(file, threadId, words), limits = limitsFor(file, repo, now);
    let started = null;
    const done = await claim(threadId, k, async (t, commit) => {
      const slug = slugOf(t.thread), worker = `${agent}-${slug}`, cloned = boxed || (bare && isPrivateClone(repo + "-" + slug));
      const tree = await (cloned ? ensureClone(repo, t.thread).then(({ dir, branch, created }) => ({ worktree: dir, branch, created })) : ensureWorktree(repo, t.thread)).catch((e) => { throw new Exit(1, e.message); });
      let seat = null;
      try {
        const promptRelated = v.cmd ? [] : look(file, (feed) => [
          ...relatedThreads(t, feed.repoThreads(t.repo), 3, now, { includeDeadEnds: false }),
          ...recallDeadEnds(t, feed.repoDeadEndCandidates(t.repo), now),
        ]);
        const host = boxed ? await hostSide({ file, slug: slug + "-launch", repoDir: repo, clone: { created: tree.created, branch: tree.branch } }) : null;
        const inner = ["env", "FEED_FILE=" + resolve(file), "FEED_THREAD=" + t.thread, "FEED_AUTHOR=" + worker, ...(v.cmd ? ["sh", "-c", v.cmd] : AGENTS[agent](model, [firstPrompt(t.thread, body, promptRelated, t.dead_ends, null, t.owns, { limits, words: said.all }), ...(host ? [boxNote({ branch: tree.branch, bundle: host.bundle })] : [])].join("\n"), tree.worktree, effort))];
        const argv = sandbox ? await (boxed ? boxLaunch({ inner, tree, thread: t.thread, slug, worker, agent, repo: t.repo, origin: repo, host }) : confineLaunch({ sandbox, inner, tree, thread: t.thread, slug, worker, agent, repo: t.repo })).catch((e) => { throw new Exit(1, "cannot confine " + t.thread + ": " + e.message); }) : unconfinedArgv(inner, tree.worktree);
        seat = await rt.launch({ cwd: tree.worktree, argv, label: t.thread, name: nameOf(t.thread), parent: env.HC_TERMINAL_ID || null, stateDir: boxed && !v.cmd ? stateDirOf(agent, { env, home: workerDir(file, slug + "-launch", "home"), cwd: tree.worktree }) : null });
        if (!seat.ok) throw new Exit(1, `launch on ${runtime} failed: ${seat.note}`);
        const dispatched = commit({ assignee: { worker, terminal: seat.id, runtime, worktree: tree.worktree, ...(bare ? { unconfined: true } : {}) }, body }, words);
        if (!dispatched.duplicate) started = { id: seat.id, worktree: tree.worktree, unsure: seat.unsure ?? null };
        return dispatched;
      } finally {
        if (!started) { if (seat?.ok) await rt.close(seat.id); if (!cloned) await dropWorktree(repo, tree); else if (tree.created) dropClone(tree.worktree); }
      }
    });
    if (started && runtime === "hc" && env.LOOM_NO_NOTIFY !== "1")
      armWatchdog(file, { thread: done.event.thread, repo: done.event.repo, terminal: started.id, eventId: done.event.id, headAtSend: await headOf(exec, started.worktree), turnAtSend: 0, sentAt: now });
    return started ? { code: 0, out: done.out + (v.cmd ? "" : wordsLine(said) + (limits.active.length ? "limits: " + limits.active.length + " of the user go to the worker (" + limits.active.map((l) => l.id).join(", ") + ")\n" : "")) + profileLine(picked) + routedLine(picked) + `launched ${runtime} ${started.id} in ${started.worktree}${sandbox ? " · confined by " + sandbox + ", replies post through its outbox" + (serveAlive(file) ? "" : " (serve is not running: they wait there until loomr serve or loomr auto tick drains them)") : bare ? " · NOT CONFINED: this worker can change any file you can" : ""}\n${started.unsure ? "not confirmed: " + started.unsure + "\n" : ""}` } : done;
  };
  const reclaim = async (targets, opts = {}) => {
    const { retireOne, retireLine } = await import("./retire.js"), results = [];
    const silent = new Map();
    for (const t of targets) results.push(await retireOne(t, { exec, env, ...opts, silent, record: (x, body) => write(() => ({ kind: "progress", role: "system", thread: x.thread, repo: x.repo, body }), null) }));
    return { results, retireLine, text: results.filter((r) => r.action !== "skip" && r.action !== "nothing").map(retireLine).join("\n") };
  };
  const reclaimRetired = async (ids) => {
    const snapshots = readThreads(file), held = snapshots.filter((t) => !t.retired), lines = new Set();
    for (const id of ids) {
      const t = snapshots.find((x) => x.thread === id);
      const target = { ...t, terminal: t.terminal === terminal || held.some((x) => x.terminal === t.terminal) ? null : t.terminal,
        worktree: held.some((x) => samePath(x.worktree, t.worktree)) ? null : t.worktree };
      try {
        const first = await reclaim([target]);
        if (first.text) lines.add(first.text);
        if (first.results[0].action !== "kept" || !target.worktree) continue;
        const window = await reclaim([{ ...target, worktree: null }]);
        if (window.text) lines.add(window.text);
      } catch (err) { lines.add(`kept ${id} · ${oneLine(err.message)}`); }
    }
    return [...lines].join("\n");
  };
  const ratchetsOf = async (named, snapshots, events) => {
    if (!named.length) return [];
    try {
      const [{ inspectRatchet }, { cwdRepo }] = await Promise.all([import("./ratchet.js"), import("./outline.js")]);
      const cwd = deps.cwd ?? process.cwd(), dir = (await cwdRepo(cwd, exec)) === v.repo ? cwd : null;
      const all = await Promise.all(named.map(async (t) => ({ thread: t.thread, ...(await inspectRatchet({ thread: t, snapshots, events, dir, exec, now })) })));
      return all.filter((r) => r.trigger).map((r) => ({ ...r, notice: ratchetNotice(r.thread, r) }));
    } catch { return []; }
  };
  const contractOf = async (repo) => {
    const [{ loadContract }, { cwdRepo }] = await Promise.all([import("./contract.js"), import("./outline.js")]);
    const cwd = deps.cwd ?? process.cwd(), dir = v["repo-dir"] ?? ((await cwdRepo(cwd, exec)) === repo ? cwd : null);
    const read = dir === null ? null : await loadContract(dir, { exec });
    return read?.contract ?? null;
  };
  const observedFiles = async (repo, head) => {
    const [{ loadContract }, { cwdRepo }] = await Promise.all([import("./contract.js"), import("./outline.js")]);
    const cwd = deps.cwd ?? process.cwd(), given = v["repo-dir"];
    if (given !== undefined && (await cwdRepo(given, exec)) !== repo) usage("--repo-dir is not a checkout of " + repo + ": " + given);
    const dir = given ?? ((await cwdRepo(cwd, exec)) === repo ? cwd : await (await import("./reconciler.js")).checkoutOf({ file, repo, env, exec }));
    if (!dir) return [];
    const read = await loadContract(dir, { exec });
    if (!read.ok) {
      const there = !read.missing && (await Promise.resolve().then(() => exec(["git", "-C", dir, "cat-file", "-e", "refs/heads/main:" + CONTRACT_PATH])).catch(() => null))?.code === 0;
      return there ? usage("verify refused, observe_paths cannot be read: " + read.error) : [];
    }
    const paths = read.contract.observe_paths;
    if (!paths.length) return [];
    const files = await touchedFiles(dir, head, exec).catch((e) => usage("verify refused: " + repo + " sets observe_paths, and the files " + shortHead(head) + " touches cannot be read in " + dir + " (" + e.message + ")"));
    return files.filter((f) => matchesCritical(f, paths));
  };
  const pickedWords = () => takeWords(v, { stdin, env, ...(deps.parent ? { parent: deps.parent } : {}) });
  for (const k of ["words", "words-file", "no-words"]) if (v[k] !== undefined && command !== "post" && command !== "dispatch") usage("--" + k + " goes with post and dispatch");
  const signed = (ev, done) => { if (v.file !== undefined && ev.exit) throw new Exit(1, `${ev.summary}, not ${ev.head} (${v.file}); recorded ${done.out.trim()}`); return done; };
  if (v.rethink !== undefined && command !== "reply" && command !== "dispatch" && command !== "send") usage("--rethink goes with a lead's reply, decision, dispatch or send");
  if (v["to-bot"] && command !== "reply") usage("--to-bot goes with a lead's reply only");
  const rethink = v.rethink === undefined ? null : v.rethink.replace(/\s/g, "").length >= RETHINK_MIN ? v.rethink.trim() : usage(`--rethink needs the root cause and the new approach: at least ${RETHINK_MIN} non-space characters`);

  if (command === "search") {
    const query = positionals.join(" ").trim() || usage("search needs <query>");
    const limit = v.limit === undefined ? 5 : /^[1-9]\d*$/.test(v.limit) ? Number(v.limit) : usage("--limit must be a positive integer");
    const { hits, total } = look(file, (feed) => feed.search(query, { repo: v.repo ?? null, all: Boolean(v.all), limit }));
    const snaps = hits.map((h) => h.thread);
    const seen = await liveTerminals(snaps, env, exec), note = unknownNote(seen.unknown);
    showStatus(snaps, seen);
    const ranked = hits.map((h) => ({ ...h.thread, score: h.score, event_id: h.event_id, snippet: h.snippet }));
    return emit(ranked, ranked.length ? [...ranked.map((t) => formatSearchHit(t, now)), ...(note ? [note] : [])].join("\n") + "\n" : `no hits for "${query}" in ${total} threads (--all includes retired)\n`);
  }
  const lsFilter = () => (v.all ? "all" : v.ready ? "ready" : v.stale ? "stale" : v.filter ?? "current");
  if (command === "ls") {
    const filter = lsFilter(), repo = v.repo ?? null;
    if (!FILTERS[filter]) usage("filter must be one of " + Object.keys(FILTERS).join("|"));
    const limit = v.limit === undefined ? (v.json ? 0 : LS_DEFAULT_LIMIT) : /^\d+$/.test(v.limit) ? Number(v.limit) : usage("--limit must be a non-negative integer");
    const candidates = look(file, (feed) => feed.lsLiveCandidates(repo));
    const seen = await liveTerminals(candidates, env, exec);
    const maybe = filter === "live" || filter === "stale" ? candidates.filter((t) => seen.unknown.has(t.runtime)).map((t) => t.terminal) : [];
    const { rows: shown, total, retiredHidden } = look(file, (feed) => feed.ls({ filter, repo, liveIds: [...new Set([...seen.live.keys(), ...maybe])], limit }));
    showStatus(shown, seen);
    const clipped = Math.max(0, total - shown.length);
    return emit(shown, formatLs(shown, now, retiredHidden, clipped, unknownNote(seen.unknown)));
  }
  if (command === "deliver") {
    if (process.platform !== "win32" || !v.watch) usage("deliver --watch runs under the Herdr window on Windows; loomr serve does the same elsewhere");
    const { watchDeliveries } = await import("./deliver.js");
    return { code: 0, out: (await watchDeliveries({ file, env, exec })) + "\n" };
  }
  if (command === "view") {
    if (positionals.length) usage("view takes no positional arguments: --threads <a,b> names threads");
    const { seq, threads: snapshots, unknown } = await liveThreads({ file, env, exec }), note = unknownNote(unknown), threads = selectThreads(snapshots, { filter: lsFilter(), repo: v.repo ?? null });
    const named = (v.threads ?? "").split(",").map((t) => t.trim()).filter(Boolean), own = look(file, (feed) => new Map(viewedThreads(threads, named).map((t) => [t.thread, feed.timeline(t.thread, 0, seq)])));
    const desk = v.desk ? await (await import("./desk.js")).deskView({ file, env, exec, threads: snapshots }) : {};
    return emit({ threads, events: Object.fromEntries(own), ...(note ? { unknown: note } : {}), ...look(file, (feed) => deskLimits(feed, snapshots, now)), ...desk }, formatLs(threads, now, 0, 0, note) + `events of ${own.size} threads: --json prints them\n`);
  }
  if (command === "show") {
    const id = positionals[0] || usage("show needs <thread>");
    const kind = v.kind ?? null;
    if (kind !== null && !KINDS.includes(kind)) usage("--kind must be one of " + KINDS.join("|"));
    const view = look(file, (feed) => threadView(feed, id, v.since ?? null, kind));
    const seen = await liveTerminals([view.thread], env, exec);
    showStatus([view.thread], seen);
    if (v.full) view.events = view.events.map((e) => (e.body_ref ? { ...e, body: fullBody(file, e) } : e));
    return emit(view, formatShow(view, { since: v.since ?? null, now, full: Boolean(v.full), kind, workerThread: env.FEED_THREAD ?? null, dark: unknownNote(seen.unknown) }));
  }
  if (command === "brief") {
    const after = v.after === undefined ? null : /^\d+$/.test(v.after) ? Number(v.after) : usage("--after must be a non-negative integer");
    const briefDir = () => { const s = leadScope({ file, env, cwd: deps.cwd ?? process.cwd() }); return v.repo === undefined || v.repo === (s.repo ?? repoAt(s.dir)?.name) ? s.dir : null; };
    const { view, text } = await executeBrief({ file, repo: v.repo ?? null, dir: briefDir(), after, env, exec, now });
    return emit(view, text);
  }
  if (command === "lead" || command === "orch") {
    if (positionals[0] === "rename") {
      if (!positionals[1] || positionals.length > 2 || v.name === undefined) usage("lead rename needs <terminal> and --name <label>");
      const { renameOrch } = await import("./orch-bridge.js"), r = await renameOrch({ terminal: positionals[1], name: v.name, file, env, exec });
      if (!r.ok) throw new Exit(r.code === 400 ? 2 : 1, r.error);
      return emit(r, `named ${r.terminal} ${r.name ?? "(default)"}\n`);
    }
    if (positionals[0] === "models") {
      const { discoverModels, onPath } = await import("./config.js"), found = await discoverModels({ env });
      return emit({ ...found, installed: onPath(env) }, Object.entries(found.models).map(([a, m]) => a + " (" + found.sources[a] + "): " + (m.join(", ") || "none") + "\n").join(""));
    }
    if (v.check) {
      const [{ leadCheck }, { resolve }] = await Promise.all([import("./lead-check.js"), import("node:path")]);
      const isLive = async (list) => { const up = await liveTerminals(list.map((o) => ({ terminal: o.terminal, runtime: runtimeOf(o.terminal) })), env, exec); if (up.unknown.size) throw new NoAnswer(unknownNote(up.unknown)); return up.live.keys(); };
      const r = await leadCheck({ flags: v, cwd: resolve(v.dir ?? process.cwd()), env, file, isLive, guardCheck: process.platform === "win32" && !v.unguarded ? (await import("./guard-check.js")).leadGuardProblem : null });
      return emit(r, (r.ok ? "ready" : "not ready") + r.problems.map((p) => "\n  " + JSON.stringify(p)).join("") + "\n");
    }
    const [{ ORCH_AGENTS, briefHookFlag, droidSettings, orchPlan, codexInstructions, guardKey, leadSettings, startOrch, otherOrchs, refusal }, { cleanName }, { resolve, basename }, { droidModelProblem, resolveAgent, checkModel, effortProblem }] = await Promise.all([import("./orch.js"), import("./registry.js"), import("node:path"), import("./config.js")]);
    const picked = resolveAgent("lead", { flags: v, env }), { agent, model, effort } = picked, cwd = resolve(v.dir ?? process.cwd());
    const effortBad = effortProblem(agent, effort);
    if (effortBad) usage((picked.effortFrom === "--effort" ? "--" : "") + effortBad);
    if (!ORCH_AGENTS[agent]) usage("--agent for lead must be " + Object.keys(ORCH_AGENTS).join("|") + (picked.agentFrom === "--agent" ? "" : ` (${picked.agentFrom} is "${agent}")`));
    checkModel(picked);
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) usage("--dir is not a directory: " + cwd);
    let name = null;
    if (v.name !== undefined) try { name = cleanName(v.name) || null; } catch (e) { usage("--name: " + e.message); }
    const repo = v.repo ?? basename(cwd), { text: brief } = await executeBrief({ file, repo, env, exec, now });
    const guard = v.unguarded ? null : guardKey(agent, env, undefined, v.resume), droid = agent === "droid" ? droidSettings({ file, home: homeOf(env), model, effort, guard }) : null;
    const hooked = process.platform === "win32" && Boolean(guard) && ["claude", "codex", "pi"].includes(agent), limits = hooked ? "" : limitsText(file, cwd, now);
    const plan = orchPlan({ limits, briefing: hooked && agent === "codex" ? briefHookFlag(homeOf(env)) : null, agent, model, effort, repo, cwd, brief, guard, droid, guarded: !v.unguarded, held: process.platform === "win32" && agent === "claude" && !v.unguarded ? leadSettings(homeOf(env)) : null, resume: v.resume, name, instructions: agent === "codex" ? codexInstructions(env) : "" });
    if (v["print-cmd"]) return { code: 0, out: JSON.stringify(plan) + "\n" };
    const unlisted = droid && !deps.spawnTty ? await droidModelProblem(model, { env }) : null;
    if (unlisted) throw new Exit(1, "lead refused, nothing started: " + unlisted + ". See loomr lead models");
    const others = v.force ? [] : otherOrchs(file, { repo, env });
    if (others.length) {
      const up = await liveTerminals(others.map((o) => ({ terminal: o.terminal, runtime: runtimeOf(o.terminal) })), env, exec), live = others.filter((o) => up.live.has(o.terminal));
      if (live.length) throw new Exit(1, refusal(repo, live));
      if (up.unknown.size) throw new Exit(1, `${repo} may already have a live lead (${others.map((o) => o.terminal).join(", ")}), ${unknownNote(up.unknown)}; pass --force to start another`);
    }
    return { code: (await startOrch(plan, { file, env, now, spawn: deps.spawnTty, check: deps.guardCheck ?? (process.platform === "win32" && !deps.spawnTty && !v.unguarded ? (await import("./guard-check.js")).leadGuardProblem : null) })) ?? 0, out: "" };
  }
  if (command === "words") {
    const id = positionals[0] || usage("words needs <thread>"), list = readThread(file, id) ? wordsFor(file, id).all : usage("unknown thread: " + id);
    if (v.json) return { code: 0, out: JSON.stringify(list) + "\n" };
    return { code: 0, out: list.length > 1 ? wordsBlock(list).slice(1).join("\n") + "\n" : list[0]?.text ?? "(no words of the user on " + id + ")\n" };
  }
  if (command === "limit") {
    const [sub = "ls", raw, ...extra] = positionals, given = v.dir ?? null, scope = given === null ? leadScope({ file, env, cwd: deps.cwd ?? process.cwd() }) : { dir: given, repo: null };
    if (!["ls", "propose", "add", "drop"].includes(sub) || extra.length) usage("limit takes ls, propose, add or drop, and one text (quote it)");
    if (sub === "ls") { const found = limitsFor(file, scope.dir, now); return emit(found, formatLimits(found)); }
    if (env.FEED_THREAD) throw new Exit(1, "limit " + sub + " is not for a worker: raise blocked on " + env.FEED_THREAD + " when a limit is in the way");
    const person = deps.person ?? (async () => (await import("./caller.js")).notPerson({ file, env, exec }));
    if (sub === "drop") {
      if (!raw) usage("limit drop needs the id of a limit");
      await onlyPerson(person);
      const l = dropLimit({ file, caller: { author, terminal }, id: raw, now }), said = await tellLead({ file, env, exec, thread: l.id, sender: terminal, summary: l.text, text: settledLimit({ op: "drop", of: l.id, text: l.text }, true, "", now) });
      return { code: 0, out: "dropped " + l.id + ": " + l.text + "\n" + (said ? said + "\n" : "") + "running workers were not told: they still hold it from their first prompt\n" };
    }
    const repo = repoAt(scope.dir) ?? usage("limit " + sub + ": " + scope.dir + " is not inside a git repo; pass --dir <path>"), until = untilOf(v.until, now);
    if ((sub === "propose" && v.drop !== undefined) ? raw !== undefined || until : !raw) usage(v.drop !== undefined ? "limit propose --drop <id> takes no text and no --until" : "limit " + sub + " needs a text");
    const job = { file, caller: { author, terminal }, repo, name: v.repo ?? scope.repo ?? repo.name, raw: await textArg(raw, stdin), until, now };
    if (sub === "add") { await onlyPerson(person); const id = addLimit(job), said = await tellLead({ file, env, exec, thread: id, sender: terminal, summary: job.raw, text: settledLimit({ op: "add", text: job.raw }, true, "", now) }); return { code: 0, out: "in force " + id + " for " + repo.dir + "\n" + (said ? said + "\n" : "") + "new workers and the Lead's next brief carry it; workers that already run were not told\n" }; }
    const id = proposeLimit({ ...job, drop: v.drop ?? null });
    return { code: 0, out: "asked " + id + ": it waits in the user's Inbox and changes nothing until they approve it there\n" };
  }
  if (command === "body") {
    const id = positionals[0] || usage("body needs <event_id>");
    return { code: 0, out: fullBody(file, look(file, (feed) => feed.event(id)) ?? usage("unknown event: " + id)) ?? "" };
  }
  if (command === "post") {
    if (positionals.length) usage(`post takes no positional arguments — pass --thread <id> (got: ${positionals.join(" ")})`);
    if (!v.repo || !v.title) usage("post needs --repo and --title");
    const list = (s) => [...new Set((s ?? "").split(",").map((t) => t.trim()).filter(Boolean))];
    const needs = list(v.needs), owns = v.owns === undefined ? null : list(v.owns), body = await textArg(v.body, stdin), { parseOwns } = await import("./kernel.js"), scope = parseOwns({ owns, body });
    const trigger = v.setpoint === undefined ? setpointTrigger(await contractOf(v.repo), { needs, owns: scope }) : null;
    if (trigger) usage("post has no --setpoint: " + trigger + " (the .loomr/contract.json of " + v.repo + "). Pass --setpoint \"<what must hold live>\"");
    const picked = v.launch ? await launchAgent(async () => ({ title: v.title, body: [body, v.accept && v.accept !== "-" ? v.accept : null].filter(Boolean).join("\n\n") })) : null;
    const tier = v.tier ?? (v.auto ? "L0" : null);
    if (tier !== null && !AUTO_TIERS.includes(tier)) usage("--tier must be " + AUTO_TIERS.join("|"));
    if (owns && !owns.length) usage("--owns needs at least one path");
    const setpoint = v.setpoint?.trim() ?? null, observeWindow = v["observe-window"] === undefined ? null : /^\d+$/.test(v["observe-window"]) ? Number(v["observe-window"]) : NaN;
    if (setpoint !== null && setpointProblem(setpoint)) usage("--" + setpointProblem(setpoint));
    if (observeWindow !== null && setpoint === null) usage("--observe-window goes with --setpoint");
    if (observeWindow !== null && observeWindowProblem(observeWindow)) usage("--observe-window: " + observeWindowProblem(observeWindow));
    const thread = v.thread ?? "t" + newEventId(now).slice(1, 11), words = await pickedWords();
    if (words?.text) fitWords([words.text]);
    const by = await authorRole(), posted = write((feed) => {
      for (const ref of [v.parent, ...needs].filter(Boolean)) if (!feed.thread(ref)) usage("unknown thread: " + ref);
      if (feed.thread(thread)) usage("thread exists: " + thread);
      return { kind: "intent", role: pickRole("post", v.role, by), thread, repo: v.repo, title: v.title, parent_thread: v.parent ?? null, needs, body, tier, owns, setpoint, observe_window_s: observeWindow, words: wordsField(feed, words) };
    });
    if (tier && !v.launch) posted.out += wordsLine(wordsFor(file, posted.event.thread));
    if (tier && tier !== "L2" && !scope) posted.out += "note: no OWNS declared, so the kernel will refuse every change; supersede it with one that has --owns\n";
    if (!v.launch) return posted;
    const launched = await launchThread(posted.event.thread, v.accept && v.accept !== "-" ? v.accept : null, picked, key ? key + ":dispatch" : null);
    return { code: 0, out: posted.out + launched.out };
  }
  if (command === "apply") {
    if (positionals.length > 1) usage("apply takes one plan file, or - for stdin");
    const src = positionals[0] ?? "-", text = src === "-" ? await stdin() : await Bun.file(src).text().catch(() => usage("cannot read the plan " + src));
    const { applyPlan, formatApply } = await import("./apply.js"), r = await applyPlan({ text, repo: v.repo ?? null, file, author, terminal, now, dryRun: Boolean(v["dry-run"]), contractOf }), { note: _note, ...plain } = r;
    return emit(plain, formatApply(r));
  }
  if (command === "dispatch") {
    if (v.launch) { const accept = await textArg(v.accept, stdin), words = await pickedWords(), picked = await launchAgent(threadTask(positionals[0], accept)); return launchThread(positionals[0], accept, picked, key, words); }
    if (!v.worker || !v.terminal || !v.accept) usage("dispatch needs --worker, --terminal and --accept");
    const runtime = pickRuntime(v.terminal, v.runtime), body = await textArg(v.accept, stdin), words = await pickedWords(), said = positionals[0] && readThread(file, positionals[0]) ? wordsFor(file, positionals[0], words) : null;
    const done = await claim(positionals[0], key, (_, commit) => commit({ assignee: { worker: v.worker, terminal: v.terminal, runtime }, body }, words));
    return said && !done.duplicate ? { ...done, out: done.out + (said.missing ? wordsLine(said) : said.all.length ? "note: loomr sends nothing to a worker you started yourself. Hand it the output of loomr words " + done.event.thread + " as it is\n" : "") } : done;
  }
  if (command === "reply") {
    const blocking = v.kind === "blocked", evidence = await evidenceFrom(blocking ? { ...v, head: undefined } : v), body = await textArg(positionals[1], stdin);
    const r = await executeReply({ file, caller, thread: positionals[0], kind: v.kind, role: v.role, body, blockedKind: v["blocked-kind"] ?? null, blockedHead: blocking ? v.head ?? null : null,
      options: v.option ?? null, recommend: v.recommend ?? null, deadEnds: v["dead-end"] ?? null, evidence, forEvent: v["for-event"] ?? null, forHead: v["for-head"] ?? null,
      idempotencyKey: key, rethink, toBot: v["to-bot"] === true, takeOver: v.force === true, approve: v.approve === true, person: deps.person ?? null, env, exec, now });
    if (r.outbox) return signed(evidence, { code: 0, out: "outbox " + basename(r.outbox, ".json") + " " + r.thread + "\n" });
    const done = signed(evidence, { code: 0, out: writtenLine(r.event, r.duplicate) });
    const clock = !r.duplicate && r.thread && caller.thread === r.thread.thread ? workerClockLine(r.thread, now, r.prevUpdated) : null;
    return { ...done, out: done.out + [...r.notes, ...(clock ? [clock] : [])].map((l) => l + "\n").join(""), event: r.event, duplicate: r.duplicate, delivered: r.delivered };
  }
  if (command === "observe") {
    if (positionals.length > 2) usage("observe takes ok|drift and one <thread>");
    const r = await executeObserve({ file, caller, verdict: positionals[0], thread: positionals[1], head: v.head, summary: v.summary ?? null, deadEnds: v["dead-end"] ?? null, witness: v.witness ?? null, url: v.url ?? null, role: v.role ?? null, idempotencyKey: key, env, exec, now });
    return emit({ id: r.event.id, duplicate: r.duplicate, thread: r.thread.thread, head: r.event.head, status: r.thread.status, unlocked: r.unlocked }, writtenLine(r.event, r.duplicate) + r.notes.map((l) => l + "\n").join(""));
  }
  if (command === "submit") {
    if (positionals.length > 1) usage("submit takes at most one <thread>");
    const { executeSubmit } = await import("./submit.js"), body = await textArg(v.body, stdin);
    const r = await executeSubmit({ file, caller, thread: positionals[0] ?? null, message: v.message ?? null, summary: v.summary ?? null, pre: v.pre ?? null, cmd: v.cmd ?? null, url: v.url ?? null, body,
      cwd: deps.cwd ?? process.cwd(), env, exec, now: deps.now });
    const { notes, ...done } = r;
    return emit({ ok: true, ...done }, ["GREEN " + r.thread + " @" + r.head.slice(0, 7), r.committed ? "committed" : "HEAD as is", "evidence " + r.event, ...notes].join(" · ") + "\n");
  }
  if (command === "verify") {
    if (v.cmd !== undefined || v.exit !== undefined) {
      const line = v.cmd?.trim() ?? "", words = line.split(/[ \t]+/).every((w) => w && quoted(w) === w) ? line : line && "sh -c " + quoted(line);
      const target = v.thread !== undefined ? "--thread " + v.thread : "--repo " + (v.repo ?? "<r>") + " --head " + (v.head ?? "<h>");
      usage("verify runs the command itself and records the exit it saw: drop --cmd and --exit, stand where the commit is checked out and run loomr verify " + target + " -- " + (words || "<argv>"));
    }
    if (positionals.length) usage("verify takes the thread as --thread and the command after --, not " + positionals.join(" "));
    if (v.url !== undefined) usage("--url goes with reply --kind evidence only");
    if (v.thread !== undefined) {
      const t = readThread(file, v.thread) ?? usage("unknown thread: " + v.thread);
      if (!t.evidence_head) usage("thread " + t.thread + " has no evidence head to verify");
      if (v.repo !== undefined && v.repo !== t.repo) usage("--repo " + v.repo + " conflicts with thread " + t.thread + " in repo " + t.repo);
      if (v.head !== undefined && !sameHead(t.evidence_head, v.head)) usage("--head " + v.head + " conflicts with thread " + t.thread + " evidence head " + t.evidence_head);
      v.repo = t.repo; v.head = t.evidence_head;
    }
    if (!v.repo || !v.head || (v.file !== undefined && checkArgv)) usage("verify needs --thread or --repo with --head, and either the command to run after -- or --file");
    if (v.file === undefined) {
      const heads = readThreads(file).filter((t) => t.repo === v.repo).map((t) => t.evidence_head), full = expansions(v.head, heads);
      if (full.length > 1) usage("--head " + v.head + " is ambiguous in " + v.repo + ": it abbreviates " + full.join(", ") + "; give the full sha");
      if (full.length === 1) v.head = full[0];
    }
    const setpoint = v.setpoint?.trim() ?? null, bound = v.thread ?? null;
    if (setpoint !== null && setpointProblem(setpoint)) usage("--" + setpointProblem(setpoint));
    const admit = async () => {
      const observed = await observedFiles(v.repo, v.head);
      return (feed, so) => {
        const bare = observed.length && setpoint === null ? feed.threads().filter((t) => t.setpoint === null && (bound === null ? t.repo === v.repo && sameHead(t.evidence_head, v.head) : t.thread === bound)) : [];
        if (bare.length) usage("verify refused, " + so + ": " + shortHead(v.head) + " touches observe_paths and " + bare.map((t) => t.thread).join(", ") + " has no setpoint: " + observed.join(", ") + ". Revert the touch if it was unintended, or run this verify again with --setpoint \"<what must hold live>\"");
      };
    };
    let proof;
    const planned = async () => {
      const [{ verifyPlan }, { checkoutOf }] = await Promise.all([import("./contract.js"), import("./reconciler.js")]);
      const dir = (await checkoutOf({ file, repo: v.repo, env, exec }).catch(() => null)) ?? deps.cwd ?? process.cwd();
      return verifyPlan({ dir, argv: checkArgv ?? [], exec, vars: { LOOMR_REPO: v.repo, LOOMR_HEAD: v.head, ...(bound ? { LOOMR_THREAD: bound } : {}) } });
    };
    if (v.file === undefined) proof = await executeVerify({ plan: await planned(), file, caller, key, thread: bound, repo: v.repo, head: v.head, argv: checkArgv ?? [], summary: v.summary ?? null, setpoint, admit, cwd: deps.cwd ?? process.cwd(), env, exec, limitMs: deps.limitMs, now: deps.now });
    else {
      const evidence = await evidenceFrom(v);
      if (v.retire && evidence.exit !== 0) usage("--retire needs a passing verify");
      proof = signed(evidence, write(() => ({ kind: "verify", role: "system", thread: bound, repo: v.repo, evidence, setpoint, body: null })));
    }
    if (proof.reference) {
      const { cmd, exit, check, threads, tail } = proof.reference, again = "loomr verify " + (bound ? "--thread " + bound : "--repo " + v.repo + " --head " + v.head), told = "with no command after it runs the check for you: " + check;
      if (v.json) return { code: 1, out: JSON.stringify({ reference: true, repo: v.repo, head: v.head, exit, cmd, check, run: again, threads: [], noted: threads, log: proof.log }) + "\n" };
      return { code: 1, out: [`REFERENCE ${bound ?? v.repo} @${shortHead(v.head)} · exit ${exit} · not verified: ${v.repo} has a contract check, and this was not it`, tail, proof.log && "log: " + proof.log, "next: " + again + "   " + told].filter(Boolean).join("\n") + "\n" };
    }
    const { event, duplicate } = proof, { exit, head, tree = null } = event.evidence, log = proof.log ?? null;
    const { events, threads: snapshots } = exit === 0 ? readFeed(file) : { events: [], threads: [] };
    const named = snapshots.filter((t) => t.verified && t.verify?.id === event.id), struck = await ratchetsOf(named, snapshots, events);
    const { unlocked, lines: unlockLines } = await announceUnlocked({ file, env, exec, sender: terminal, changes: proof.changes });
    for (const t of named) if (t.observing) unlockLines.push(`observing ${t.thread} @${shortHead(t.evidence_head)}: loomr observe ok|drift ${t.thread} --head ${shortHead(t.evidence_head)}`);
    let retired = "";
    if (v.retire) { const { retirable } = await import("./retire.js"); retired = (await reclaim(named.filter(retirable))).text; }
    const code = exit === 0 ? 0 : 1;
    if (v.json) return { code, out: JSON.stringify({ id: event.id, duplicate, repo: v.repo, head, tree, exit, threads: named.map((t) => t.thread), ratchet: struck.map(({ notice, ...r }) => r), unlocked: unlocked.map((t) => t.thread), retired: retired || null, log }) + "\n" };
    if (exit !== 0) {
      const failed = look(file, (feed) => feed.failedVerifies(v.repo, v.head)).length, said = bodyOrPreview(file, event);
      return { code, out: [`RED ${bound ?? v.repo} @${shortHead(head)} · exit ${exit} · not verified, recorded ${event.id}${duplicate ? " before" : ""}`, event.evidence.summary, said, log && "log: " + log,
        "next: hand it back with loomr reply" + (failed < VERIFY_FAILS ? ", or run it again if the code is not at fault (failure " + failed + " of " + VERIFY_FAILS + " on this head)" : ": " + failed + " failures on this head, so nothing verifies it until its worker posts evidence again")].filter(Boolean).join("\n") + "\n" };
    }
    return { code, out: writtenLine(event, duplicate) + struck.map((r) => r.notice + "\n").join("") + unlockLines.map((l) => l + "\n").join("") + (retired ? retired + "\n" : "") };
  }
  if (command === "ratchet") {
    if (!positionals[0] || positionals.length > 1) usage("ratchet needs one <thread>");
    const { events, threads: snapshots } = readFeed(file), t = snapshots.find((x) => x.thread === positionals[0]) ?? usage("unknown thread: " + positionals[0]);
    let dir = null;
    if (v["repo-dir"] !== undefined) { const { gitRoot } = await import("./launch.js"); dir = (await gitRoot(v["repo-dir"])) ?? usage("--repo-dir is not inside a git repo: " + v["repo-dir"]); }
    const files = v.files === undefined ? null : v.files.split(",").map((s) => s.trim()).filter(Boolean);
    const { inspectRatchet } = await import("./ratchet.js"), r = await inspectRatchet({ thread: t, snapshots, events, dir, files, exec, now });
    return emit({ thread: t.thread, ...r }, formatRatchet(t.thread, r));
  }
  if (RETIRE_KINDS.includes(command) || command === "reparent") {
    if (command === "reparent" && !v.parent) usage("reparent needs --parent <thread>|none");
    if (command !== "reparent" && (command === "supersede") !== Boolean(v.by)) usage(command === "supersede" ? "supersede needs --by <thread>" : "--by goes with supersede only");
    const role = pickRole(command, v.role, LEAD_ROLE), body = await textArg(positionals[1], stdin);
    const done = write((feed) => {
      if (command !== "reparent") {
        const t = threadIn(feed, positionals[0]);
        if (v.by && threadIn(feed, v.by).thread === t.thread) usage("a thread cannot supersede itself");
        return { kind: command, role, thread: t.thread, repo: t.repo, successor: v.by ?? null, body };
      }
      const byId = new Map(feed.threads().map((x) => [x.thread, x]));
      const open = (id) => { if (!id) usage("reparent needs <thread>"); const x = byId.get(id) ?? usage("unknown thread: " + id); if (x.retired) usage(`retired: ${id} is ${threadStatus(x, new Set())}`); return x; };
      const t = open(positionals[0]), parent = v.parent === "none" ? null : open(v.parent).thread;
      for (let p = parent, n = 0; p && n <= byId.size; p = byId.get(p)?.parent_thread, n++) if (p === t.thread) usage(p === parent ? "a thread cannot be its own parent" : `cycle: ${parent} is under ${t.thread}`);
      return { kind: "reparent", role, thread: t.thread, repo: t.repo, parent_thread: parent, body };
    });
    if (command === "reparent") return done;
    const retired = await reclaimRetired([done.event.thread]);
    return emit({ id: done.event.id, duplicate: done.duplicate, thread: done.event.thread, retired: retired || null }, done.out + (retired ? retired + "\n" : ""));
  }
  if (command === "prune") {
    const dur = v["older-than"] ?? "48h", olderThan = parseDuration(dur) ?? usage("--older-than must be <N>m|<N>h|<N>d, e.g. 48h");
    const { threads: snapshots, unknown } = await liveThreads({ file, env, exec }), stale = pruneCandidates(snapshots, { repo: v.repo ?? null, olderThan, now });
    const note = unknown.size ? unknownNote(unknown) + ": their threads are kept\n" : "";
    if (!stale.length) return { code: 0, out: `nothing to prune: no OPEN/STALE thread idle > ${dur}\n${note}` };
    const rows = stale.map((t) => formatLsLine(t, now)).join("\n") + "\n" + note;
    if (v["dry-run"]) return { code: 0, out: `would prune ${stale.length} threads idle > ${dur} (dry run, nothing written)\n${rows}` };
    let out = `pruned ${stale.length} threads idle > ${dur}\n${rows}`;
    for (const t of stale) out += write(() => ({ kind: "withdraw", role: LEAD_ROLE, thread: t.thread, repo: t.repo, body: `pruned: stale thread > ${dur}` }), "prune:" + t.thread).out;
    const retired = await reclaimRetired(stale.map((t) => t.thread));
    return { code: 0, out: out + (retired ? retired + "\n" : "") };
  }
  if (command === "retire") {
    const all = v.all !== undefined;
    if (all === Boolean(positionals[0])) usage(all ? "retire takes <thread> or --all, not both" : "retire needs <thread> or --all");
    const snapshots = await live(), named = all ? null : snapshots.find((t) => t.thread === positionals[0]) ?? usage("unknown thread: " + positionals[0]);
    const { results, retireLine, text } = await reclaim(named ? [named] : snapshots, { dry: Boolean(v["dry-run"]), force: Boolean(v.force) });
    return named ? { code: ["skip", "kept", "partial"].includes(results[0].action) ? 1 : 0, out: retireLine(results[0]) + "\n" } : { code: 0, out: text ? text + "\n" : "no finished threads to retire\n" };
  }
  if (command === "outline") {
    const outline = await import("./outline.js"), [sub = "read", ...extra] = positionals;
    const check = (r) => { if (!r.ok) throw new Exit(r.code === 400 ? 2 : 1, r.error); return r; };
    const cwd = deps.cwd ?? process.cwd();
    const repo = v.repo ?? (await outline.cwdRepo(cwd, exec)) ?? usage("outline needs --repo: " + cwd + " names no repo");
    const mark = (n) => [n.queued && "queued " + n.queued.repo, n.promoted && "sent to " + n.promoted.repo + (n.promoted.terminal ? " " + n.promoted.terminal : " chat") + " (" + n.promoted.mode + ")", n.collapsed && "folded"].filter(Boolean);
    const line = (n) => "  ".repeat(n.depth) + "- " + (n.promoted ? "~~" + n.text + "~~" : n.text) + (mark(n).length ? "   [" + mark(n).join(", ") + "]" : "");
    if (sub === "read") {
      if (extra.length) usage("outline read takes no positional arguments");
      if (v.queue) usage("outline read takes no --queue");
      const r = check(outline.outlineView(file, repo));
      return emit({ repo: r.repo, nodes: r.nodes, rev: r.rev }, r.nodes.length ? r.nodes.map(line).join("\n") + "\n" : "(the " + r.repo + " outline is empty)\n");
    }
    if (sub === "add") {
      if (extra.length > 1) usage("outline add takes one text (quote it), or - for stdin");
      const text = (await textArg(extra[0], stdin))?.trim() || usage("outline add needs a text (or -)");
      const r = check(await outline.addOutline({ file, repo, text, queue: Boolean(v.queue), now }));
      return emit({ repo: r.repo, node: r.node, rev: r.rev }, `ok ${r.node.id} ${r.repo}${r.node.queued ? " queued" : ""}\n`);
    }
    usage("outline takes read|add");
  }
  if (command === "auto") {
    const [sub, id, ...extra] = positionals, onThread = sub === "hold" || sub === "resume", auto = await import("./reconciler.js");
    if (!["status", "tick", "hold", "resume", "pause", "unpause"].includes(sub)) usage("auto takes status|tick|hold|resume|pause|unpause");
    if (extra.length || (id !== undefined && !onThread)) usage("auto " + sub + (onThread ? " takes one <thread>" : " takes no positional arguments"));
    if (sub === "status") { const rows = await auto.autoStatus({ file, repo: v.repo ?? null, env, exec }); return emit(rows, auto.formatAutoStatus(rows)); }
    if (sub === "tick") {
      const r = await auto.runReconcileTick({ file, repo: v.repo ?? null, repoDir: v["repo-dir"] ?? deps.cwd ?? process.cwd(), dryRun: Boolean(v["dry-run"]), env, exec });
      return emit(r, auto.formatTick(r));
    }
    const reason = v.reason?.trim() || null, role = LEAD_ROLE;
    if (onThread) {
      if (sub === "hold" && !reason) usage("auto hold needs --reason");
      return write((feed) => {
        const t = threadIn(feed, id), goal = auto.autoOf(feed).threads.get(t.thread) ?? usage(t.thread + " is not an autonomous goal: it was posted without --auto or --tier");
        if (t.retired || confirmed(t, goal)) throw new Exit(1, t.thread + " is finished: " + t.status);
        if (Boolean(goal.held) === (sub === "hold")) throw new Exit(1, t.thread + (goal.held ? " is already held: " + oneLine(goal.held.reason) : " is not held"));
        return { kind: "auto_" + sub, role, thread: t.thread, repo: t.repo, body: reason };
      });
    }
    if (!v.repo) usage("auto " + sub + " needs --repo");
    return write((feed) => {
      const r = auto.autoOf(feed).repos.get(v.repo);
      if (sub === "pause" ? r?.paused : !r?.paused && !(r?.consecFailures >= BREAKER)) throw new Exit(1, v.repo + (sub === "pause" ? " is already paused" : " is not paused"));
      return { kind: "auto_" + sub, role, thread: null, repo: v.repo, body: reason };
    });
  }
  if (command === "send") {
    const target = positionals[0] || usage("send needs <terminal>"), text = (await textArg(positionals[1], stdin)) || usage("send needs a text (or -)");
    guardMod ??= await import("./guard.js");
    if (!v.raw && !guardMod.ENVELOPE.test(text)) throw new Exit(2, "refused: agent-to-agent message must start with <hc> or <loomr> (pass --raw for raw input)");
    const role = pickRole("reply", v.role, LEAD_ROLE), bound = v.raw ? null : sortThreads(readThreads(file).filter((t) => !t.retired && t.terminal === target))[0] ?? null;
    if (rethink && !(bound && role === LEAD_ROLE)) usage("--rethink goes with a lead's send that a thread logs (not --raw, and the terminal holds a thread)");
    if (bound && role === LEAD_ROLE) reworkGate(look(file, (feed) => feed.trail(bound.thread)), bound.thread, rethink);
    const name = pickRuntime(target, v.runtime), sent = await makeRuntime(name, { env, exec }).send(target, text);
    if (!sent.ok) throw new Exit(1, `send to ${name} ${target} failed: ${sent.note}`);
    const logged = bound ? `logged ${write(() => ({ kind: "reply", role, thread: bound.thread, repo: bound.repo, body: text, rethink }), null).event.id} ${bound.thread}\n` : "";
    return { code: 0, out: `sent ${name} ${target}\n${logged}` };
  }
  usage("unknown command: " + command);
}
