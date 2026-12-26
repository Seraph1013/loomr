import { test, expect } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { WORKSPACE_SLUG_RE, isValidWorkspaceSlug, foldWorkspaces, askOf, betaTrust, shouldAutoWake, mayHibernate, planWorkspaces, admitNewWorkspace,
  MAX_PENDING_NEW_REPOS, EXPIRE_MS, BLAST, HIBERNATE_IDLE_MS, PHASE } from "../core/workspace.js";
import { makeEngine, workspaceVerdict, workspaceRevOf, workspacesOf } from "../cli/bot.js";
import { tickWorkspaces } from "../cli/workspace.js";
import { handler } from "../cli/serve.js";
import { readEvents, makeEvent, appendEvent } from "../cli/ledger.js";
import { change, logText, seed } from "./store-fixture.js";
import { readBots } from "../cli/config.js";

const T0 = Date.parse("2026-12-20T00:00:00.000Z"), H = 3600e3;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const TOKEN = "ws-token-" + "7".repeat(32);

const fakeExec = async (argv) => {
  if (argv[0] === "git" && argv[1] === "init") mkdirSync(join(argv.at(-1), ".git"), { recursive: true });
  return { code: 0, stdout: argv[0] === "hc" ? '{"terminals":[]}' : "", stderr: "" };
};
function rig({ allowNew = true, root: rootDir = null, startAt = Date.now() - 60_000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ws-")), file = join(dir, "loomr.db"), config = join(dir, "config.json"), root = rootDir ?? join(dir, "Developer");
  const clock = { t: startAt };
  seed(file, makeEvent({ kind: "intent", role: "orchestrator", author: "victor", terminal: null, thread: "tapp000001", repo: "app", title: "app work", body: "x" }, startAt - H));
  writeFileSync(config, JSON.stringify({ workspace_root: root, bots: [{ id: "grok", token_sha256: sha(TOKEN), repos: ["app"], ...(allowNew ? { allow_new_repos: true } : {}) }, { id: "rival", token_sha256: sha("r".repeat(40)), repos: ["app"], allow_new_repos: true }] }));
  const env = { HOME: dir, LOOMR_CONFIG: config, LOOM_NO_NOTIFY: "1", PATH: process.env.PATH };
  const now = () => clock.t, live = new Set(), starts = [];
  const principal = (id = "grok") => readBots(env).find((b) => b.id === id);
  const bot = (id = "grok") => makeEngine({ file, principal: principal(id), roster: readBots(env), now, env });
  const startLeadFn = async ({ repo }) => { starts.push(repo); live.add(repo); return { ok: true, id: "t" + starts.length }; };
  const leadsLive = async ({ repo }) => live.has(repo);
  const tick = (o = {}) => tickWorkspaces({ file, env, now, root, startLeadFn, leadsLive, exec: fakeExec, ...o });
  const ws = async () => workspacesOf(await readEvents(file), { roster: ["app"], now: now() });
  const rule = async (thread, verdict, rev, key = null) => workspaceVerdict({ file, thread, verdict, rev, key, author: "victor", now });
  const revOf = async (thread) => workspaceRevOf(askOf(await ws(), thread));
  return { dir, file, config, root, env, clock, now, live, starts, bot, tick, ws, rule, revOf };
}
const propose = (call, repo, key, extra = {}) => call("propose", { repo, title: "make " + repo, body: "a new home for " + repo, idempotency_key: key, ...extra });

test("AC1: the slug alphabet admits no path: no /, ., space, ~, .., upper case or other script", () => {
  expect(WORKSPACE_SLUG_RE.source).toBe("^[a-z0-9][a-z0-9-]{0,31}$");
  for (const s of ["app", "a", "my-repo-2", "0x", "a".repeat(32)]) expect([s, isValidWorkspaceSlug(s)]).toEqual([s, true]);
  for (const s of ["", "-a", "a/b", "../x", "..", ".", "a.b", "a b", "~", "~x", "A", "a".repeat(33), "аpp", "app\u0000", null, 7, ["app"]]) expect([s, isValidWorkspaceSlug(s)]).toEqual([s, false]);
});

test("AC1: foldWorkspaces folds S1 -> S2 -> S4/S5, and SX on decline, withdraw or 72h", () => {
  let n = 0;
  const ev = (f, at) => makeEvent({ terminal: null, ...f, id: "e" + String(++n).padStart(8, "0") }, at);
  const prop = (slug, thread, at) => ev({ kind: "intent", role: "bot", author: "bot:grok", thread, repo: slug, title: slug, body: slug, workspace: { op: "create" } }, at);
  const verdict = (v, of, thread, repo, at) => ev({ kind: "reply", role: "human", author: "victor", thread, repo, body: v, workspace: { verdict: v, of } }, at);
  const ready = (of, thread, repo, at) => ev({ kind: "workspace_ready", role: "system", author: "loomr-workspace", thread, repo, body: "ready", workspace: { op: "create", of, dir: "/w/" + repo } }, at);
  const a = prop("alpha", "ta", T0), b = prop("beta", "tb", T0), c = prop("gamma", "tc", T0), d = prop("delta", "td", T0);
  const log = [a, b, c, d, verdict("confirm", a.id, "ta", "alpha", T0 + H), verdict("decline", b.id, "tb", "beta", T0 + H), ready(a.id, "ta", "alpha", T0 + 2 * H),
    ev({ kind: "withdraw", role: "orchestrator", author: "lead", thread: "td", repo: "delta", body: "no" }, T0 + H)];
  const at = (t, live = []) => foldWorkspaces(log, { knownRepos: ["app"], liveOrchs: live, now: new Date(t).toISOString() });
  expect(at(T0 + 3 * H).get("alpha").state).toBe("S5");
  expect(at(T0 + 3 * H, ["alpha"]).get("alpha").state).toBe("S4");
  expect([at(T0 + 3 * H).get("beta").state, at(T0 + 3 * H).get("beta").why]).toEqual(["SX", "REJECTED"]);
  expect([at(T0 + 3 * H).get("delta").state, at(T0 + 3 * H).get("delta").why]).toEqual(["SX", "REJECTED"]);
  expect(at(T0 + 3 * H).get("gamma").state).toBe("S1");
  expect([at(T0 + EXPIRE_MS).get("gamma").state, at(T0 + EXPIRE_MS).get("gamma").why]).toEqual(["SX", "EXPIRED"]);
  expect(at(T0).has("app")).toBe(false);
  expect(foldWorkspaces(log.slice(0, 5), { now: new Date(T0 + H).toISOString() }).get("alpha").state).toBe("S2");
  expect(Object.keys(PHASE)).toEqual(["S0", "S1", "S2", "S4", "S5", "SX"]);
  const late = foldWorkspaces([c, verdict("confirm", c.id, "tc", "gamma", T0 + EXPIRE_MS + 1)], { now: new Date(T0 + EXPIRE_MS + 2).toISOString() }).get("gamma");
  expect([late.state, late.why]).toEqual(["SX", "EXPIRED"]);
});

test("AC1: betaTrust folds Beta(alpha, beta) and the precursor rate; shouldAutoWake never creates a repo", () => {
  let n = 0;
  const ev = (f, at) => makeEvent({ terminal: null, ...f, id: "e" + String(++n).padStart(8, "0") }, at);
  const log = [];
  for (let i = 0; i < 9; i++) {
    const p = ev({ kind: "intent", role: "bot", author: "bot:grok", thread: "tw" + i, repo: "app", title: "w", body: "w" }, T0 - 10 * H + i);
    log.push(p, ev({ kind: "reply", role: "human", author: "victor", thread: "tw" + i, repo: "app", body: "ok", workspace: { verdict: "confirm", of: p.id } }, T0 - 9 * H));
  }
  const good = betaTrust(log, "bot:grok", { now: new Date(T0).toISOString() });
  expect([good.alpha, good.beta, good.n, good.anomaly]).toEqual([10, 1, 9, 0]);
  expect(shouldAutoWake({ trust: betaTrust(log.slice(0, 12), "bot:grok", { now: new Date(T0).toISOString() }), blast: BLAST.wake_dormant_lead })).toBe(false);
  expect(shouldAutoWake({ trust: good, blast: BLAST.wake_dormant_lead })).toBe(true);
  expect(shouldAutoWake({ trust: good, blast: BLAST.create_repo })).toBe(false);
  const p = ev({ kind: "intent", role: "bot", author: "bot:grok", thread: "twx", repo: "app", title: "w", body: "w" }, T0 - 1000);
  const bad = betaTrust([...log, p, ev({ kind: "reply", role: "human", author: "victor", thread: "twx", repo: "app", body: "no", workspace: { verdict: "decline", of: p.id } }, T0 - 500)], "bot:grok", { now: new Date(T0).toISOString() });
  expect([bad.alpha, bad.beta, bad.anomaly > 0, shouldAutoWake({ trust: bad, blast: BLAST.wake_dormant_lead })]).toEqual([10, 2, true, false]);
  expect(betaTrust(log, "bot:rival", { now: new Date(T0).toISOString() })).toMatchObject({ alpha: 1, beta: 1, n: 0 });
  for (const trust of [null, {}, { alpha: NaN, beta: 0, anomaly: 0 }, { alpha: -1, beta: 0, anomaly: 0 }]) expect(shouldAutoWake({ trust, blast: BLAST.wake_dormant_lead })).toBe(false);
  for (const blast of [undefined, NaN, Infinity, 2, "low"]) expect(shouldAutoWake({ trust: good, blast })).toBe(false);
});

const prng = (seed) => () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const ATTACKS = (() => {
  const parts = ["..", "../", "/", "~", ".", " ", "%2e%2e", "\\", "\u0000", "\u202e", "аpp", "ａｐｐ", "APP", "-", "x", "app", "etc", "passwd", "\n", "$(id)", "`id`", ";", "|", "*", "?", "é", "😀", "--upload-pack=x", "a".repeat(40)];
  const r = prng(7), out = new Set(["..", "../etc", "/etc/passwd", "~/x", "~root", "a/b", ".hidden", "a.b", "-rf", "a b", "APP", "a".repeat(33), "аpp", "ａｐｐ", "x\u0000", "x\u202egnp.exe", "%2e%2e%2f", "\\x", "😀", "app\n"]);
  while (out.size < 1000) { let s = ""; const k = 1 + Math.floor(r() * 4); for (let i = 0; i < k; i++) s += parts[Math.floor(r() * parts.length)]; if (!isValidWorkspaceSlug(s)) out.add(s); }
  return [...out];
})();

test("A1: 1,000 path traversal, Unicode and link strings as a new repo: every one refused, nothing written, nothing on disk", async () => {
  const s = rig(), call = s.bot(), before = logText(s.file);
  expect(ATTACKS.length).toBe(1000);
  let i = 0;
  for (const repo of ATTACKS) {
    const r = await propose(call, repo, "a1:" + i++);
    expect([repo, r.ok, ["INVALID_ARGS", "SCOPE_DENIED"].includes(r.error_code)]).toEqual([repo, false, true]);
  }
  expect(logText(s.file)).toBe(before);
  expect((await s.tick()).steps).toEqual([]);
  expect(existsSync(s.root) ? readdirSync(s.root) : []).toEqual([]);
  const forged = makeEvent({ kind: "intent", role: "bot", author: "bot:grok", terminal: null, thread: "tforged01", repo: "..", title: "x", body: "x", workspace: { op: "create" } }, s.now());
  await appendEvent(s.file, null, () => forged);
  await s.rule("tforged01", "confirm", await s.revOf("tforged01"));
  const r = await s.tick();
  expect(r.steps.map((x) => [x.action, Boolean(x.held)])).toEqual([["nucleate", true]]);
  expect(existsSync(s.root) ? readdirSync(s.root) : []).toEqual([]);
  expect(existsSync(join(s.dir, "..", "ws-escape"))).toBe(false);
});

test("A2: an extra field such as remote: --upload-pack is INVALID_ARGS, and nothing is written", async () => {
  const s = rig(), before = logText(s.file);
  const r = await propose(s.bot(), "newrepo", "a2", { remote: "--upload-pack=touch /tmp/pwned" });
  expect([r.ok, r.error_code, r.fields]).toEqual([false, "INVALID_ARGS", [{ field: "remote", problem: "unknown field" }]]);
  expect(logText(s.file)).toBe(before);
});

test("A3: a bot cannot confirm a workspace or write workspace_ready, by the engine or by a forged event", async () => {
  const s = rig(), call = s.bot(), p = await propose(call, "newrepo", "a3");
  expect([p.ok, p.state]).toEqual([true, "pending_workspace_confirm"]);
  const of = (await readEvents(s.file)).at(-1).id;
  const forge = [
    { kind: "reply", role: "bot", author: "bot:grok", body: "confirm", workspace: { verdict: "confirm", of } },
    { kind: "workspace_ready", role: "bot", author: "bot:grok", body: "ready", workspace: { op: "create", of, dir: "/x" } },
    { kind: "workspace_ready", role: "human", author: "victor", body: "ready", workspace: { op: "create", of, dir: "/x" } },
    { kind: "workspace_hold", role: "worker", author: "claude", body: "hold", workspace: { op: "create", of, dir: null } },
    { kind: "intent", role: "human", author: "victor", title: "x", body: "x", workspace: { op: "create" } },
    { kind: "decision", role: "human", author: "victor", body: "x", workspace: { verdict: "confirm", of } },
  ];
  for (const f of forge) expect(() => makeEvent({ terminal: null, thread: p.card_id, repo: "newrepo", ...f }, s.now())).toThrow();
  const forged = { id: "eforged", ts: new Date(s.now()).toISOString(), thread: p.card_id, parent_thread: null, needs: [], repo: "newrepo", author: "bot:grok", role: "bot", terminal: null, kind: "reply", blocked_kind: null, idempotency_key: null, title: null, body: "confirm", body_ref: null, evidence: null, assignee: null, successor: null, options: null, workspace: { verdict: "confirm", of } };
  expect(() => seed(s.file, forged)).toThrow("a bot never confirms a workspace");
  expect((await readEvents(s.file)).some((e) => e.id === "eforged")).toBe(false);
  expect(change(s.file, "INSERT INTO events(id, ts, thread, repo, kind, role, payload) VALUES (?, ?, ?, ?, ?, ?, ?)", forged.id, forged.ts, forged.thread, forged.repo, forged.kind, forged.role, JSON.stringify(forged))).toBe(1);
  expect((await s.ws()).get("newrepo").state).toBe("S1");
  const card = await call("card", { card_id: p.card_id });
  expect([card.card.state, card.card.workspace.phase]).toEqual(["pending_workspace_confirm", "S1 SUPERCOOLED"]);
  const a = await call("answer", { card_id: p.card_id, rev: "r_" + "0".repeat(12), decision: "approve", idempotency_key: "a3x" });
  expect([a.ok, a.error_code]).toEqual([false, "NOT_ASKING"]);
  expect((await s.tick()).steps).toEqual([]);
  expect(existsSync(join(s.root, "newrepo"))).toBe(false);
});

test("A4: 10 concurrent confirms and 10 concurrent ticks start the Lead once", async () => {
  const s = rig(), p = await propose(s.bot(), "newrepo", "a4"), rev = await s.revOf(p.card_id);
  const rulings = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => s.rule(p.card_id, "confirm", rev, "k" + i)));
  expect(rulings.filter((r) => r.status === "fulfilled").length).toBe(1);
  expect(rulings.filter((r) => r.status === "rejected").map((r) => r.reason.code)).toEqual(Array(9).fill("STALE_REV"));
  const ticks = await Promise.all(Array.from({ length: 10 }, () => s.tick()));
  expect(ticks.filter((t) => t.action === "workspaces").length).toBeGreaterThanOrEqual(1);
  await Promise.all(Array.from({ length: 10 }, () => s.tick()));
  expect(s.starts).toEqual(["newrepo"]);
  const evs = await readEvents(s.file);
  expect(evs.filter((e) => e.kind === "workspace_ready").length).toBe(1);
  expect((await s.ws()).get("newrepo").ready).toBeTruthy();
  expect(readBots(s.env).find((b) => b.id === "grok").repos).toEqual(["app", "newrepo"]);
  expect(existsSync(join(s.root, "newrepo", ".git"))).toBe(true);
});

test("A5: a crash between any two of the four steps, then another tick: S4, one Lead, one ready, no zombie", async () => {
  for (const at of ["mkdir", "git", "lead", "scope", "git-exec"]) {
    const s = rig(), p = await propose(s.bot(), "newrepo", "a5"), rev = await s.revOf(p.card_id);
    await s.rule(p.card_id, "confirm", rev);
    const crash = at === "git-exec" ? { exec: async () => { throw new Error("killed"); } } : { onStep: (name) => { if (name === at) throw new Error("killed at " + name); } };
    await expect(s.tick(crash)).rejects.toThrow("killed");
    expect((await readEvents(s.file)).some((e) => e.kind === "workspace_ready")).toBe(false);
    const r = await s.tick();
    expect([at, r.steps.map((x) => [x.action, x.ready])]).toEqual([at, [["nucleate", true]]]);
    expect((await s.tick()).steps).toEqual([]);
    const w = foldWorkspaces(await readEvents(s.file), { knownRepos: ["app"], liveOrchs: [...s.live], now: new Date(s.now()).toISOString() }).get("newrepo");
    expect([at, w.state, s.starts, readBots(s.env).find((b) => b.id === "grok").repos]).toEqual([at, "S4", ["newrepo"], ["app", "newrepo"]]);
    expect((await readEvents(s.file)).filter((e) => e.kind === "workspace_ready").length).toBe(1);
  }
});

test("A6: ten new slugs in a row: the first 3 wait in S1, the 4th to 10th are over the quota", async () => {
  const s = rig(), call = s.bot(), out = [];
  for (let i = 0; i < 10; i++) out.push(await propose(call, "repo" + i, "a6:" + i));
  expect(out.slice(0, 3).map((r) => [r.ok, r.state])).toEqual(Array(3).fill([true, "pending_workspace_confirm"]));
  expect(out.slice(3).map((r) => [r.ok, r.error_code, r.message.startsWith("quota")])).toEqual(Array(7).fill([false, "SCOPE_DENIED", true]));
  expect(MAX_PENDING_NEW_REPOS).toBe(3);
  expect([...(await s.ws()).values()].filter((w) => w.state === "S1").map((w) => w.slug)).toEqual(["repo0", "repo1", "repo2"]);
  expect(await propose(call, "repo0", "a6:again")).toMatchObject({ ok: true, state: "pending_workspace_confirm" });
  const first = out[0].card_id;
  await s.rule(first, "decline", await s.revOf(first));
  expect(await propose(call, "repo9", "a6:after")).toMatchObject({ ok: true, state: "pending_workspace_confirm" });
  const s2 = rig({ allowNew: false });
  expect(await propose(s2.bot(), "repo0", "x")).toMatchObject({ ok: false, error_code: "SCOPE_DENIED" });
  expect(await propose(s.bot("rival"), "repo1", "r1")).toMatchObject({ ok: false, error_code: "SCOPE_DENIED" });
  expect(admitNewWorkspace({ slug: "app", bot: "bot:grok", allowNew: true, workspaces: new Map(), knownRepos: ["app"] })).toMatchObject({ error: "SCOPE_DENIED" });
});

test("A7: a target that exists, is not empty and is not git is held, its contents untouched; a link is held too", async () => {
  const s = rig(), p = await propose(s.bot(), "newrepo", "a7"), target = join(s.root, "newrepo");
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "notes.txt"), "mine");
  await s.rule(p.card_id, "confirm", await s.revOf(p.card_id));
  const r = await s.tick();
  expect(r.steps.map((x) => [x.action, /not empty/.test(x.held)])).toEqual([["nucleate", true]]);
  expect([readdirSync(target), readFileSync(join(target, "notes.txt"), "utf8"), s.starts]).toEqual([["notes.txt"], "mine", []]);
  expect((await s.tick()).steps).toEqual([]);
  const ask = askOf(await s.ws(), p.card_id);
  expect([ask.op, ask.state, /not empty/.test(ask.hold)]).toEqual(["create", "S2", true]);
  const s2 = rig(), p2 = await propose(s2.bot(), "linked", "a7b"), outside = mkdtempSync(join(tmpdir(), "outside-"));
  mkdirSync(s2.root, { recursive: true });
  symlinkSync(outside, join(s2.root, "linked"));
  await s2.rule(p2.card_id, "confirm", await s2.revOf(p2.card_id));
  expect((await s2.tick()).steps.map((x) => /symbolic link/.test(x.held))).toEqual([true]);
  expect([readdirSync(outside), lstatSync(join(s2.root, "linked")).isSymbolicLink()]).toEqual([[], true]);
});

test("A8: a Lead with a human's draft, or idle under 2h, is never put to sleep", () => {
  const now = new Date(T0).toISOString(), ago = (ms) => new Date(T0 - ms).toISOString();
  expect(mayHibernate({ draft: true, last_active: ago(30 * H) }, { now })).toBe(false);
  expect(mayHibernate({ draft: false, last_active: ago(1000) }, { now })).toBe(false);
  expect(mayHibernate({ draft: false, last_active: ago(HIBERNATE_IDLE_MS - 1) }, { now })).toBe(false);
  expect(mayHibernate({ draft: false, last_active: "garbage" }, { now })).toBe(false);
  expect(mayHibernate(null, { now })).toBe(false);
  expect(mayHibernate({ draft: false, last_active: ago(HIBERNATE_IDLE_MS) }, { now })).toBe(true);
});

test("A9: alpha = 10000, beta = 0: create_repo still waits for the human, every time", async () => {
  const trust = { alpha: 10000, beta: 0, anomaly: 0 };
  expect(shouldAutoWake({ trust, blast: BLAST.create_repo })).toBe(false);
  expect(shouldAutoWake({ trust, blast: BLAST.wake_dormant_lead })).toBe(true);
  const s = rig();
  for (let i = 0; i < 3; i++) await propose(s.bot(), "trusted" + i, "a9:" + i);
  const w = await s.ws();
  expect(planWorkspaces({ workspaces: w, trustOf: () => trust })).toEqual([]);
  expect((await s.tick()).steps).toEqual([]);
  expect(existsSync(s.root) ? readdirSync(s.root) : []).toEqual([]);
});

test("A10: a ruling replayed on a declined or lapsed proposal is STALE_REV and writes nothing", async () => {
  const s = rig(), call = s.bot(), p = await propose(call, "newrepo", "a10"), rev = await s.revOf(p.card_id);
  await s.rule(p.card_id, "decline", rev);
  let before = logText(s.file);
  await expect(s.rule(p.card_id, "confirm", rev)).rejects.toMatchObject({ code: "STALE_REV" });
  expect(logText(s.file)).toBe(before);
  const again = await propose(call, "newrepo", "a10:again");
  await expect(s.rule(again.card_id, "confirm", rev)).rejects.toMatchObject({ code: "STALE_REV" });
  const lapsing = await propose(call, "other", "a10:lapse"), old = await s.revOf(lapsing.card_id);
  s.clock.t += EXPIRE_MS;
  before = logText(s.file);
  await expect(s.rule(lapsing.card_id, "confirm", old)).rejects.toMatchObject({ code: "STALE_REV" });
  expect(logText(s.file)).toBe(before);
  expect((await s.tick()).steps).toEqual([]);
  expect(existsSync(s.root) ? readdirSync(s.root) : []).toEqual([]);
  const h = handler({ env: { FEED_FILE: s.file, LOOMR_CONFIG: s.config, HOME: s.dir, PATH: "" }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), chat: { watch: () => {}, close: async () => {} } });
  const post = (body) => h(new Request("http://127.0.0.1:4200/api/reply", { method: "POST", body: JSON.stringify(body), headers: { host: "127.0.0.1:4200", "content-type": "application/json", "idempotency-key": "web-key-" + Math.random().toString(36).slice(2) } }));
  const r = await post({ thread: p.card_id, workspace: "confirm", rev });
  expect([r.status, (await r.json()).error_code]).toEqual([409, "STALE_REV"]);
  expect(logText(s.file)).toBe(before);
});

test("the Inbox shows a create card with its folder and rev, and a confirm through /api/reply lets the tick make it", async () => {
  const s = rig(), p = await propose(s.bot(), "fresh", "inbox");
  const h = handler({ env: { FEED_FILE: s.file, LOOMR_CONFIG: s.config, HOME: s.dir, PATH: "" }, exec: async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" }), chat: { watch: () => {}, close: async () => {} } });
  const get = async (path) => (await h(new Request("http://127.0.0.1:4200" + path, { headers: { host: "127.0.0.1:4200" } }))).json();
  const row = (await get("/api/state")).threads.find((t) => t.thread === p.card_id);
  expect(row.workspace).toMatchObject({ op: "create", slug: "fresh", bot: "bot:grok", dir: join(s.root, "fresh"), rev: await s.revOf(p.card_id), hold: null });
  const r = await h(new Request("http://127.0.0.1:4200/api/reply", { method: "POST", body: JSON.stringify({ thread: p.card_id, workspace: "confirm", rev: row.workspace.rev }), headers: { host: "127.0.0.1:4200", "content-type": "application/json", "idempotency-key": "web-confirm-1" } }));
  expect([r.status, (await r.json()).ok]).toEqual([200, true]);
  const e = (await readEvents(s.file)).at(-1);
  expect([e.role, e.kind, e.workspace]).toEqual(["human", "reply", { verdict: "confirm", of: (await readEvents(s.file)).find((x) => x.thread === p.card_id && x.kind === "intent").id }]);
  expect((await s.tick()).steps.map((x) => [x.action, x.ready])).toEqual([["nucleate", true]]);
  expect((await get("/api/state")).threads.find((t) => t.thread === p.card_id).workspace).toBeUndefined();
});

test("a dormant Lead: woken for a trusted bot, asked about for any other, never for a declined one", async () => {
  const s = rig(), call = s.bot();
  mkdirSync(join(s.root, "app", ".git"), { recursive: true });
  const p = await propose(call, "app", "wake1");
  expect(p.state).toBe("proposed");
  const r = await s.tick();
  expect(r.steps.map((x) => [x.action, Boolean(x.held)])).toEqual([["ask_wake", true]]);
  const ask = askOf(await s.ws(), p.card_id);
  expect([ask.op, ask.slug]).toEqual(["wake", "app"]);
  await s.rule(p.card_id, "confirm", workspaceRevOf(ask));
  expect((await s.tick()).steps.map((x) => [x.action, x.woken, x.dir])).toEqual([["wake", true, join(s.root, "app")]]);
  expect(s.starts).toEqual(["app"]);
  expect((await s.tick()).steps).toEqual([]);
});

test("two proposals in one millisecond never share a card", async () => {
  const s = rig(), a = s.bot("grok"), b = s.bot("rival"), ids = [];
  for (let i = 0; i < 40; i++) ids.push((await propose(i % 2 ? a : b, "app", "same-ms:" + i)).card_id);
  expect(new Set(ids).size).toBe(40);
});

test("DST: 2,000 rounds of proposals, rulings, crashing ticks and lapses keep the invariants and converge", async () => {
  const SLUGS = ["s-a", "s-b", "s-c", "s-d", "s-e", "s-f"], BOTS = ["grok", "rival"], STEPS = ["mkdir", "git", "lead", "scope"];
  let rounds = 0;
  const seen = { ready: 0, crashed: 0, stale: 0, quota: 0, lapsed: 0, held: 0 };
  for (let seed = 1; seed <= 2000; seed++) {
    const r = prng(seed), pick = (a) => a[Math.floor(r() * a.length)], s = rig(), cards = [], planted = new Set();
    const check = async () => {
      const evs = await readEvents(s.file), confirmed = new Set(evs.filter((e) => e.workspace?.verdict === "confirm").map((e) => e.repo));
      for (const d of existsSync(s.root) ? readdirSync(s.root) : []) expect([seed, d, confirmed.has(d) || planted.has(d)]).toEqual([seed, d, true]);
      for (const d of planted) expect(readdirSync(join(s.root, d))).toEqual(["mine.txt"]);
      const threads = evs.filter((e) => e.kind === "intent").map((e) => e.thread);
      expect(new Set(threads).size).toBe(threads.length);
      expect(new Set(s.starts).size).toBe(s.starts.length);
      const readies = evs.filter((e) => e.kind === "workspace_ready").map((e) => e.workspace.of);
      expect(new Set(readies).size).toBe(readies.length);
      const ws = foldWorkspaces(evs, { knownRepos: ["app"], now: new Date(s.now()).toISOString() });
      for (const b of BOTS) expect([...ws.values()].filter((w) => w.state === "S1" && w.bot === "bot:" + b).length).toBeLessThanOrEqual(MAX_PENDING_NEW_REPOS);
    };
    for (let n = 0, len = 4 + Math.floor(r() * 12); n < len; n++) {
      const op = r();
      if (op < 0.35) {
        const out = await propose(s.bot(pick(BOTS)), pick(SLUGS), "k" + n);
        if (out.ok) cards.push(out.card_id);
        else if (out.message?.startsWith("quota")) seen.quota++;
      } else if (op < 0.65 && cards.length) {
        const card = pick(cards), fresh = await s.revOf(card), rev = r() < 0.8 && fresh ? fresh : "r_" + "a".repeat(12);
        await s.rule(card, r() < 0.75 ? "confirm" : "decline", rev, "rule" + n).catch((e) => { expect(["STALE_REV", "NOT_FOUND"]).toContain(e.code); seen.stale++; });
      } else if (op < 0.92) {
        const at = r() < 0.4 ? pick(STEPS) : null;
        await s.tick({ onStep: (name) => { if (name === at) throw new Error("crash"); } }).catch((e) => { expect(e.message).toBe("crash"); seen.crashed++; });
      } else if (op < 0.96) {
        const d = pick(SLUGS);
        if (!existsSync(join(s.root, d))) { mkdirSync(join(s.root, d), { recursive: true }); writeFileSync(join(s.root, d, "mine.txt"), "x"); planted.add(d); }
      } else s.clock.t += r() < 0.5 ? H : EXPIRE_MS;
      await check();
    }
    for (let i = 0; i < 3; i++) await s.tick();
    await check();
    const evs = await readEvents(s.file), ws = foldWorkspaces(evs, { knownRepos: ["app"], liveOrchs: [...s.live], now: new Date(s.now()).toISOString() });
    for (const w of ws.values()) if (w.confirmed && w.state !== "SX" && !w.hold) expect([seed, w.slug, w.state]).toEqual([seed, w.slug, "S4"]);
    seen.ready += evs.filter((e) => e.kind === "workspace_ready").length;
    seen.held += evs.filter((e) => e.kind === "workspace_hold").length;
    seen.lapsed += [...ws.values()].filter((w) => w.why === "EXPIRED").length;
    rounds++;
  }
  expect(rounds).toBe(2000);
  console.log("DST", JSON.stringify(seen));
  for (const [k, v] of Object.entries(seen)) expect([k, v > 20]).toEqual([k, true]);
}, 600_000);
