import { test, expect, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvents } from "../cli/ledger.js";
import { run } from "../cli/main.js";
import { serve } from "../cli/serve.js";
import { setRole } from "../cli/guard.js";
import { spawnExec } from "../cli/runtime.js";
import { PAUSE_REASON } from "../cli/workspace.js";
import { closedWorkspaces, sideRepos } from "../web/src/rail.js";

const servers = [];
afterAll(() => { for (const s of servers) s.stop(true); });
const OK = { code: 0, stdout: "", stderr: "" };

function fakeHc(terminals) {
  const box = { terminals, calls: [], next: 50 };
  box.exec = async (cmd) => {
    if (cmd[0] === "git") return spawnExec(cmd);
    box.calls.push(cmd);
    if (cmd[0] !== "hc") return { code: 127, stdout: "", stderr: "no " + cmd[0] };
    if (cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: box.terminals }), stderr: "" };
    if (cmd[1] === "run") return { code: 0, stdout: JSON.stringify({ address: "t" + box.next++ }), stderr: "" };
    if (cmd[1] === "kill") { const t = box.terminals.find((x) => x.address === cmd[2]); if (t) t.state = "exited"; }
    return OK;
  };
  box.of = (verb) => box.calls.filter((c) => c[1] === verb);
  return box;
}

async function setup() {
  const home = mkdtempSync(join(tmpdir(), "ws-web-")), file = join(home, "state", "loomr.db"), root = join(home, "ws");
  const alpha = join(home, "alpha"), beta = join(home, "beta"), config = join(home, "config.json");
  mkdirSync(join(home, "state"), { recursive: true });
  for (const d of [alpha, beta]) { mkdirSync(d); await spawnExec(["git", "init", "--quiet", "--", d]); }
  writeFileSync(config, JSON.stringify({ workspace_root: root }) + "\n");
  const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", HOME: home, LOOMR_CONFIG: config, LOOM_NO_NOTIFY: "1" };
  const hc = fakeHc([
    { address: "t1", agent: "claude", cwd: alpha, state: "live", status: "idle" },
    { address: "t9", agent: "claude", parent: "t1", cwd: alpha + "-w", state: "live", status: "working" },
    { address: "t8", agent: "zsh", parent: "t1", cwd: alpha, state: "live" },
    { address: "t7", agent: "claude", parent: "t1", cwd: alpha + "-x", state: "live", status: "idle" },
  ]);
  const feed = async (args) => { const r = await run(args, { env, exec: hc.exec, stdin: () => "" }); if (r.code !== 0) throw new Error(args.join(" ") + ": " + (r.err || r.out)); };
  await feed(["post", "--repo", "alpha", "--title", "Goal", "--thread", "A1", "--tier", "L0", "--owns", "src"]);
  await feed(["post", "--repo", "alpha", "--title", "Worker task", "--thread", "W1"]);
  await feed(["dispatch", "W1", "--worker", "w1", "--terminal", "t9", "--accept", "go"]);
  await feed(["post", "--repo", "beta", "--title", "Beta task", "--thread", "B1"]);
  await feed(["post", "--repo", "gamma", "--title", "No checkout", "--thread", "G1"]);
  setRole(file, "S-alpha", true, { terminal: "t1", agent: "claude", repo: "alpha", cwd: alpha });
  const server = serve({ port: 0, env, exec: hc.exec, chat: { watch() {}, close: async () => {} }, nudgeEveryMs: 0, notifyFlushMs: 0, outlineFlushMs: 0, autoTickMs: 0, webhookMs: 0 });
  servers.push(server);
  const base = "http://127.0.0.1:" + server.port;
  const post = async (path, body, headers = {}) => { const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const list = async () => (await (await fetch(base + "/api/orch/list")).json()).workspaces;
  return { home, file, root, alpha, beta, hc, post, list, base };
}
const leadArgs = (cmd) => cmd.slice(cmd.indexOf("lead", cmd.indexOf("--") + 1));

test("GET /api/orch/list lists the local workspaces: the live one with its Lead and live workers, a closed one found by its checkout, none without a folder", async () => {
  const { list, alpha, beta } = await setup();
  expect(await list()).toEqual([
    { repo: "alpha", dir: alpha, active: true, leads: ["t1"], workers: 2 },
    { repo: "beta", dir: beta, active: false, leads: [], workers: 0 },
  ]);
});

test("POST /api/workspace/open reopens a closed workspace by repo: hc runs loomr lead --dir --repo in its checkout, and --resume when asked", async () => {
  const { post, hc, beta, list } = await setup();
  const r = await post("/api/workspace/open", { repo: "beta", resume: true });
  expect(r).toEqual({ status: 200, body: { ok: true, repo: "beta", dir: beta, terminal: "t50", created: false, resumed: true } });
  const [cmd] = hc.of("run");
  expect(cmd.slice(cmd.indexOf("--cwd"), cmd.indexOf("--cwd") + 2)).toEqual(["--cwd", beta]);
  expect(cmd).toContain("lead-beta");
  expect(leadArgs(cmd)).toEqual(["lead", "--dir", beta, "--repo", "beta", "--resume"]);
  expect((await post("/api/workspace/open", { repo: "beta" })).body.terminal).toBe("t51");
  expect(leadArgs(hc.of("run")[1])).toEqual(["lead", "--dir", beta, "--repo", "beta"]);
  expect((await list()).find((w) => w.repo === "beta").dir).toBe(beta);
});

test("POST /api/workspace/open opens a local folder, named by its git root, and refuses a missing folder or a relative path", async () => {
  const { post, hc, home } = await setup();
  const dir = join(home, "delta");
  mkdirSync(join(dir, "sub"), { recursive: true });
  await spawnExec(["git", "init", "--quiet", "--", dir]);
  const r = await post("/api/workspace/open", { dir });
  expect(r.body).toMatchObject({ ok: true, repo: "delta", dir });
  symlinkSync(dir, join(home, "delta-link"));
  expect((await post("/api/workspace/open", { dir: join(home, "delta-link"), repo: "delta-two" })).body).toMatchObject({ ok: true, repo: "delta-two" });
  expect((await post("/api/workspace/open", { dir: join(home, "nope") })).status).toBe(404);
  expect((await post("/api/workspace/open", { dir: "delta" })).status).toBe(400);
  expect((await post("/api/workspace/open", { repo: "gamma" })).status).toBe(404);
  expect((await post("/api/workspace/open", { repo: "../x" })).status).toBe(400);
  expect((await post("/api/workspace/open", {})).status).toBe(400);
  expect((await post("/api/workspace/open", { repo: "beta", resume: "yes" })).status).toBe(400);
  expect(hc.of("run").length).toBe(2);
});

test("POST /api/workspace/open answers 409 while the workspace has a live Lead, unless force", async () => {
  const { post, hc, alpha } = await setup();
  const r = await post("/api/workspace/open", { repo: "alpha" });
  expect(r).toMatchObject({ status: 409, body: { ok: false, leads: ["t1"] } });
  expect(hc.of("run")).toEqual([]);
  const forced = await post("/api/workspace/open", { repo: "alpha", force: true });
  expect(forced.body).toMatchObject({ ok: true, repo: "alpha", dir: alpha });
  expect(leadArgs(hc.of("run")[0])).toEqual(["lead", "--dir", alpha, "--repo", "alpha", "--force"]);
});

test("POST /api/workspace/open {create, slug} makes <workspace_root>/<slug> with git and a loomr contract, then starts its Lead", async () => {
  const { post, hc, root, list } = await setup();
  const r = await post("/api/workspace/open", { create: true, slug: "fresh-app" });
  const dir = join(root, "fresh-app");
  expect(r).toEqual({ status: 200, body: { ok: true, repo: "fresh-app", dir, terminal: "t50", created: true, resumed: false } });
  expect(existsSync(join(dir, ".git"))).toBe(true);
  expect(existsSync(join(dir, ".loomr", "contract.json"))).toBe(true);
  expect(leadArgs(hc.of("run")[0])).toEqual(["lead", "--dir", dir, "--repo", "fresh-app"]);
  expect((await list()).find((w) => w.repo === "fresh-app")).toMatchObject({ dir, active: false });
  expect((await post("/api/workspace/open", { create: true, slug: "fresh-app" })).status).toBe(409);
  expect((await post("/api/workspace/open", { create: true, slug: "beta" })).status).toBe(409);
});

test("POST /api/workspace/open refuses a bad slug or a path escape and touches nothing outside workspace_root", async () => {
  const { post, hc, root, home } = await setup();
  for (const slug of ["../evil", "a/b", "Bad", "", "-x", "x".repeat(33), "/abs", ".."]) {
    const r = await post("/api/workspace/open", { create: true, slug });
    expect([slug, r.status]).toEqual([slug, 400]);
  }
  expect((await post("/api/workspace/open", { create: true, slug: "ok", dir: home })).status).toBe(400);
  expect(existsSync(join(home, "evil"))).toBe(false);
  mkdirSync(root, { recursive: true });
  symlinkSync(home, join(root, "linky"));
  expect((await post("/api/workspace/open", { create: true, slug: "linky" })).status).toBe(409);
  mkdirSync(join(root, "full"));
  writeFileSync(join(root, "full", "keep.txt"), "mine");
  expect((await post("/api/workspace/open", { create: true, slug: "full" })).status).toBe(409);
  expect(readdirSync(join(root, "full"))).toEqual(["keep.txt"]);
  expect(hc.of("run")).toEqual([]);
});

test("POST /api/workspace/close {stopWorkers: false} closes the Lead only: hc kills t1, live workers keep running, and the open auto goal is paused", async () => {
  const { post, hc, file, list } = await setup();
  const r = await post("/api/workspace/close", { repo: "alpha" });
  expect(r).toEqual({ status: 200, body: { ok: true, repo: "alpha", stoppedLeads: ["t1"], stoppedWorkers: [], keptWorkers: ["t7", "t9"], autoPaused: true } });
  expect(hc.of("kill")).toEqual([["hc", "kill", "t1"]]);
  const paused = (await readEvents(file)).filter((e) => e.kind === "auto_pause");
  expect(paused).toMatchObject([{ repo: "alpha", role: "human", thread: null, body: PAUSE_REASON }]);
  expect(await list()).toContainEqual({ repo: "alpha", dir: expect.any(String), active: false, leads: [], workers: 0 });
  expect((await post("/api/workspace/close", { repo: "alpha" })).status).toBe(409);
});

test("POST /api/workspace/close {stopWorkers: true} stops the Lead and every live worker; a paused repo or pauseAuto: false writes no pause", async () => {
  const { post, hc, file } = await setup();
  await run(["auto", "pause", "--repo", "alpha"], { env: { FEED_FILE: file, FEED_AUTHOR: "orch" }, exec: hc.exec, stdin: () => "" });
  const r = await post("/api/workspace/close", { repo: "alpha", stopWorkers: true });
  expect(r.body).toEqual({ ok: true, repo: "alpha", stoppedLeads: ["t1"], stoppedWorkers: ["t7", "t9"], keptWorkers: [], autoPaused: false });
  expect(hc.of("kill").map((c) => c[2])).toEqual(["t1", "t7", "t9"]);
  expect(hc.of("kill").map((c) => c[2])).not.toContain("t8");
  expect((await readEvents(file)).filter((e) => e.kind === "auto_pause").length).toBe(1);
});

test("POST /api/workspace/close {pauseAuto: false} leaves the auto goals running", async () => {
  const { post, file } = await setup();
  const r = await post("/api/workspace/close", { repo: "alpha", pauseAuto: false });
  expect(r.body).toMatchObject({ ok: true, stoppedLeads: ["t1"], autoPaused: false });
  expect((await readEvents(file)).some((e) => e.kind === "auto_pause")).toBe(false);
  expect((await post("/api/workspace/close", { repo: "alpha", stopWorkers: "all" })).status).toBe(400);
  expect((await post("/api/workspace/close", { repo: "../alpha" })).status).toBe(400);
});

test("the workspace writes refuse a foreign Origin (403), a non-JSON body (415) and GET (405), and change nothing", async () => {
  const { post, hc, base, file } = await setup();
  const before = (await readEvents(file)).length;
  for (const path of ["/api/workspace/open", "/api/workspace/close"]) {
    expect((await post(path, { repo: "alpha", create: false }, { origin: "http://evil.example" })).status).toBe(403);
    expect((await fetch(base + path, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })).status).toBe(415);
    expect((await fetch(base + path)).status).toBe(405);
  }
  expect(hc.of("run").length + hc.of("kill").length).toBe(0);
  expect((await readEvents(file)).length).toBe(before);
});

test("the sidebar lists only open workspaces: live Leads, live agents and the scoped repo, never a ledger-only or closed one", () => {
  const spaces = new Map([["beta", {}], ["alpha", {}]]);
  expect(sideRepos(spaces)).toEqual(["alpha", "beta"]);
  expect(sideRepos(spaces, "alpha")).toEqual(["alpha", "beta"]);
  expect(sideRepos(spaces, "gamma")).toEqual(["alpha", "beta", "gamma"]);
  expect(sideRepos(new Map(), "")).toEqual([]);
});

test("Open workspace / Recent lists the closed workspaces with a checkout, never an open one or one with no folder", () => {
  const list = [
    { repo: "alpha", dir: "/a", active: true, leads: ["t1"], workers: 2 },
    { repo: "beta", dir: "/b", active: false, leads: [], workers: 0 },
    { repo: "gamma", dir: null, active: false, leads: [], workers: 0 },
  ];
  expect(closedWorkspaces(list).map((w) => w.repo)).toEqual(["beta"]);
  expect(closedWorkspaces()).toEqual([]);
});

test("the web sidebar has no Dormant section or Sleep wording; + opens Recent, Folder and New; Close always asks first", async () => {
  const herd = await Bun.file(new URL("../web/src/herd.jsx", import.meta.url)).text();
  expect(herd).not.toMatch(/dormant|sleep|wake|asleep/i);
  for (const tab of ['value="recent"', 'value="folder"', 'value="new"']) expect(herd).toContain(tab);
  for (const hook of ["data-recent-open", "data-recent-resume", "data-close-space", "data-close-confirm", "data-close-lead", "data-close-all", "data-close-cancel"]) expect(herd).toContain(hook);
  expect(herd).toContain('{tr("Close Lead only (keep")}{" "}{workers(n())})');
  expect(herd).toContain('{tr("Close & stop")}{" "}{workers(n())}');
  const calls = [...herd.matchAll(/\bclose\((\w+)/g)].map((m) => m[1]);
  expect(calls).toEqual(["asking"]);
  expect(herd).toContain("onClick={() => setAsking(known().get(p.r))}");
});
