import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Exit, LEAD_ROLE, appendEvents, externalize, look, makeEvent, newEventId, parseDuration, usage } from "./ledger.js";
import { bare, markerOf, readMarker, terminalMarkers, validSession } from "./registry.js";
import { pathKey } from "../core/path.js";
import { NOT_YOUR_LIMIT, askToAdd, askToDrop, foldLimits, leadLimits, limitLine, limitProblem, limitText, limitsAt, over, roomProblem, sayUntil } from "../core/limits.js";

const WIN = process.platform === "win32", HOPS = 64;
const native = (p) => (WIN ? p.replace(/^\/([a-z])(?=\/|$)/i, "$1:/") : p);
const real = (p) => { try { return realpathSync.native(p); } catch { return null; } };
const text = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
function commonOf(dir) {
  for (let d = dir, n = 0; n < HOPS; n++, d = dirname(d)) {
    const at = join(d, ".git"), st = statSync(at, { throwIfNoEntry: false });
    if (st?.isDirectory()) return at;
    const to = st?.isFile() ? /^gitdir:\s*(.+?)\s*$/m.exec(text(at) ?? "")?.[1] : null;
    if (to) { const own = resolve(d, native(to)), up = text(join(own, "commondir"))?.trim(); return up ? resolve(own, native(up)) : own; }
    if (dirname(d) === d) return null;
  }
  return null;
}
const homeOf = (common) => (basename(common) === ".git" ? dirname(common) : common);
const originOf = (common) => { const c = text(join(common, "config")) ?? ""; return /^\s*clone\s*=\s*true\s*$/m.test(/^\[loomr\]([^[]*)/m.exec(c)?.[1] ?? "") ? /^\s*url\s*=\s*"?(.+?)"?\s*$/m.exec(c)?.[1]?.replace(/\\\\/g, "\\") ?? null : null; };
export function repoAt(dir) {
  const at = typeof dir === "string" && dir ? real(resolve(native(dir))) : null, found = at && commonOf(at), common = found && real(found);
  if (!common) return null;
  const from = originOf(common), main = from && real(resolve(native(from)));
  if (main && main !== at) { const up = repoAt(main); if (up) return up; }
  const home = homeOf(common);
  return { root: pathKey(common), dir: home, name: basename(home).replace(/\.git$/, "") };
}

export function deskLimits(feed, threads, now) {
  const all = foldLimits(feed.limitEvents()), limits = all.filter((l) => l.state === "in_force" && !over(l, now)).map(({ id, repo, root, text, until }) => ({ id, repo, root, dir: homeOf(real(root) ?? root), text, until }));
  const asks = all.length ? threads.map((t) => [t.thread, t.blocked_event_id && feed.event(t.blocked_event_id)?.limit]).filter(([, l]) => l).map(([id, l]) => [id, { op: l.op, ...(l.of ? { of: l.of } : {}) }]) : [];
  return { ...(limits.length ? { limits } : {}), ...(asks.length ? { limit_asks: Object.fromEntries(asks) } : {}) };
}

const none = { root: null, active: [], asked: [], ended: [] };
export function limitsFor(file, dir, now = Date.now()) {
  const repo = repoAt(dir);
  return repo ? { ...look(file, (feed) => limitsAt(feed.limitEvents(), repo.root, now)), dir: repo.dir } : none;
}
export function leadScope({ file, env, cwd, session = null }) {
  const ids = [session, env.HC_TERMINAL_ID, env.FEED_TERMINAL].filter(Boolean).map(bare);
  const own = [session, env.HC_TERMINAL_ID].filter(validSession).map((k) => readMarker(markerOf(file, k))).concat(terminalMarkers(file).filter((m) => ids.includes(bare(m.terminal)))), mine = own.find((m) => m?.cwd && m.guard !== false);
  return { dir: [mine?.cwd, cwd].find((d) => repoAt(d)) ?? cwd, repo: mine?.repo ?? null };
}
export const limitsText = (file, dir, now) => leadLimits(limitsFor(file, dir, now)).join("\n");

const pad = (n, w = 2) => String(n).padStart(w, "0");
function localIso(ms) {
  const d = new Date(ms), off = -d.getTimezoneOffset(), a = Math.abs(off);
  return pad(d.getFullYear(), 4) + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + (off < 0 ? "-" : "+") + pad(Math.floor(a / 60)) + ":" + pad(a % 60);
}
const UNTIL = "--until takes a time still to come: 3h, 2d, 2026-12-31 (to the end of that day here), 2026-12-31T18:00 (this computer's time zone) or 2026-12-31T18:00+08:00";
export function untilOf(raw, now) {
  if (raw === undefined || raw === null) return null;
  const s = raw.trim(), span = parseDuration(s), m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?(Z|[+-]\d\d:\d\d)?)?$/.exec(s);
  if (!span && !m) usage(UNTIL);
  if (span) return localIso(now + span);
  const [, y, mo, d, h, mi, sec = "00", zone] = m, days = new Date(Date.UTC(Number(y), Number(mo), 0)).getUTCDate();
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > days || Number(h ?? 0) > 23 || Number(mi ?? 0) > 59 || Number(sec) > 59) usage(UNTIL);
  const at = zone ? Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec}${zone}`) : new Date(Number(y), Number(mo) - 1, Number(d), h === undefined ? 23 : Number(h), h === undefined ? 59 : Number(mi), h === undefined ? 59 : Number(sec)).getTime();
  if (!(at > now)) usage(UNTIL + ". " + s + " is over");
  return zone ? `${y}-${mo}-${d}T${h}:${mi}:${sec}${zone}` : localIso(at);
}

function newThread(feed, now) { for (let at = now; ; at++) { const id = "t" + newEventId(at).slice(1, 11); if (!feed.thread(id)) return id; } }
const heldIn = (feed, root, now) => { const at = limitsAt(feed.limitEvents(), root, now); return { ...at, held: [...at.active, ...at.asked] }; };
const inForce = (feed, id, now) => { const l = foldLimits(feed.limitEvents()).find((x) => x.id === id) ?? usage("no such limit: " + id + ". loomr limit lists them"); return l.state === "in_force" && !over(l, now) ? l : usage("limit " + id + " is not in force: " + (l.state === "in_force" ? "it ran out " + sayUntil(l.until) : l.state === "asked" ? "it still waits for the user" : l.state)); };
function fits(feed, repo, said, now) {
  const { held } = heldIn(feed, repo.root, now), twin = held.find((l) => l.text === said), no = limitProblem(said) ?? (twin ? "this limit is already there as " + twin.id : roomProblem(held, said));
  if (no) usage(no);
}
const event = (feed, who, now, fields) => makeEvent({ author: who.author, terminal: who.terminal, ...externalize(feed, { body: null, ...fields }) }, now);

export function proposeLimit({ file, caller, repo, name, raw = null, until = null, drop = null, now }) {
  const said = limitText(raw);
  let thread;
  appendEvents(file, (feed) => {
    thread = newThread(feed, now);
    let limit, card;
    if (drop) {
      const l = inForce(feed, drop, now);
      if (l.root !== repo.root) usage("limit " + drop + " belongs to another repo");
      if (feed.threads().some((t) => t.blocked_event_id && feed.event(t.blocked_event_id)?.limit?.of === drop)) usage("the user is already asked to drop " + drop);
      limit = { op: "drop", of: drop, root: repo.root, text: l.text }; card = askToDrop(l, repo.dir);
    } else { fits(feed, repo, said, now); limit = { op: "add", root: repo.root, text: said, ...(until ? { until } : {}) }; card = askToAdd({ text: said, until }, repo.dir); }
    return [event(feed, caller, now, { kind: "intent", role: LEAD_ROLE, thread, repo: name, title: card.title }),
      event(feed, caller, now, { kind: "blocked", blocked_kind: "awaiting_approval", role: LEAD_ROLE, thread, repo: name, body: card.body, options: [card.yes, card.no].map((label) => ({ label, recommended: false })), limit })];
  });
  return thread;
}

export async function onlyPerson(person) { const why = await person(); if (why) throw Object.assign(new Exit(1, NOT_YOUR_LIMIT + "\n(refused: only a person sets or drops a limit, and " + why + ")"), { notPerson: true }); }
const DONE = "loomr: the limit is settled, so its question is closed; the limit itself lives on in loomr limit";
export const closeAsk = (thread, repo) => ({ kind: "withdraw", role: "system", thread, repo, body: DONE });
export function addLimit({ file, caller, repo, name, raw, until, now }) {
  const said = limitText(raw);
  let thread;
  appendEvents(file, (feed) => {
    thread = newThread(feed, now);
    fits(feed, repo, said, now);
    return [event(feed, caller, now, { kind: "intent", role: "human", thread, repo: name, title: askToAdd({ text: said, until }, repo.dir).title }),
      event(feed, caller, now, { kind: "decision", role: "human", thread, repo: name, body: said, limit: { op: "add", root: repo.root, text: said, ...(until ? { until } : {}) } }), event(feed, caller, now, closeAsk(thread, name))];
  });
  return thread;
}
export function dropLimit({ file, caller, id, now }) {
  let l;
  appendEvents(file, (feed) => { l = inForce(feed, id, now); return [event(feed, caller, now, { kind: "decision", role: "human", thread: l.id, repo: l.repo, body: "limit dropped: " + l.text, limit: { op: "drop", of: l.id, root: l.root, text: l.text } })]; });
  return l;
}

export const settledLimit = (limit, approved, answer, now) => (!approved ? "the user did not confirm the limit" + (limit.op === "drop" ? " change, it stays in force" : "") + " (" + answer + ")"
  : limit.op === "drop" ? "limit " + limit.of + " is dropped by the user (" + limit.text + "). Tell the running workers it held back"
  : limit.until && Date.parse(limit.until) <= now ? "the user confirmed the limit after it had run out, so it is not in force"
  : "limit in force, confirmed by the user (" + limit.text + "). New workers get it from loomr; tell the ones already running");
export function formatLimits({ active, asked, ended, dir }) {
  if (!dir) return "no git repo here, so no limits: cd into one or pass --dir <path>\n";
  return ["limits of " + dir + ": " + active.length + " in force", ...active.map((l) => "  " + limitLine(l).slice(2)),
    ...(asked.length ? ["waiting for the user in the Inbox, NOT in force: " + asked.length, ...asked.map((l) => "  " + limitLine(l).slice(2))] : []),
    ...(ended.length ? ["over: " + ended.length, ...ended.slice(-5).map((l) => "  [" + l.id + "] " + l.text + " \u00b7 " + (l.state === "dropped" ? "dropped by the user" : "ran out " + sayUntil(l.until)))] : [])].join("\n") + "\n";
}
