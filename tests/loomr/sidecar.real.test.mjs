// The mod's sidecar calls against a real sidecar binary: set FLOCKBOOK_MODFEED to its path (CI does, for the Rust
// one in xplat/flockbook-modfeed). Without it these tests are skipped. herdr-core is a fake on a Unix socket (no app, no network).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fake, reset } from "./stub/herdr.mjs";
import { call, feed, card, approve, glance, search, older, newer, resources, send, status, commands, cachePath, PROTOCOL } from "../../mods/loomr/sidecar.js";
import { emptyFeed, applyFeed, openWindow, newerFrom, applyNewer } from "../../mods/loomr/feedstate.js";
import { newFind, searchFrom, applySearch } from "../../mods/loomr/find.js";
import { agyLogPath } from "../../mods/loomr/agylog.js";
import { readOrchFeed } from "../../cli/orch-bridge.js";

const bin = process.env.FLOCKBOOK_MODFEED;
const skip = !bin || process.platform === "win32" ? "set FLOCKBOOK_MODFEED to a sidecar binary (Unix)" : false;

const screen = "Bash command\n  rm -rf build\nDo you want to proceed?\n❯ 1. Yes\n  2. No";
const terminals = [{ address: "t1", argv: ["claude"], pid: 4242, created_ms: 1, cwd: "/tmp/proj", state: "live",
  status: { state: "blocked", kind: "permission" }, foreground: null }];
let dir, sock, server, keys = [], sent = [], env = {};

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "fb-sidecar-"));
  sock = join(dir, "hc.sock");
  server = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const req = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        const ok = (result) => c.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        if (req.method === "terminal.list") ok({ terminals });
        else if (req.method === "terminal.read") ok({ text: screen });
        else if (req.method === "terminal.send") { sent.push(req.params); ok({}); }
        else if (req.method === "terminal.keys") { keys.push(req.params.keys); ok({}); }
        else c.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "no" } }) + "\n");
      }
    });
  });
  await new Promise((r) => server.listen(sock, r));
});
const appHome = fake.appHome;
after(() => { fake.appHome = appHome; if (server) server.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

// herdr's exec, run for real: the mod's own path is swapped for the binary under test.
// The cache file goes into the temp folder, not the stub's app home.
function useBinary(extraEnv = {}) {
  reset();
  fake.appHome = dir;
  fake.exec = (_cmd, args) => new Promise((resolve) => {
    execFile(bin, args, { maxBuffer: 64 << 20, env: { PATH: process.env.PATH, HOME: dir, HC_SOCKET: sock, ...extraEnv } }, (err, stdout, stderr) =>
      resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }));
  });
}

test("real sidecar: version speaks this mod's protocol", { skip }, async () => {
  useBinary();
  const a = await call("version");
  assert.equal(a.error, null);
  assert.equal(a.header.protocol, PROTOCOL);
  assert.equal(a.end.ok, true);
  for (const c of ["feed", "status", "card", "approve", "answer", "send"]) assert.ok(a.lines[0].commands.includes(c), c);
});

test("real sidecar: a known failure is an error line, then end", { skip }, async () => {
  useBinary({ HC_SOCKET: join(dir, "missing.sock") });
  const a = await feed("t1");
  assert.equal(a.error?.code, "no-core");
  assert.equal(a.end?.ok, false);
});

test("real sidecar: card reads, approve sends only for that request", { skip }, async () => {
  useBinary();
  const c = await card("t1");
  assert.equal(c.error, null);
  const cardLine = c.lines.find((l) => l.type === "card");
  assert.equal(cardLine.kind, "approval");
  assert.equal(cardLine.command, "rm -rf build");
  assert.match(cardLine.request, /^screen-/);
  assert.deepEqual(keys, []);
  const wrong = await approve("t1", "screen-other", true);
  assert.equal(wrong.lines.find((l) => l.type === "done").result, "changed");
  assert.deepEqual(keys, []);
  const ok = await approve("t1", cardLine.request, true);
  assert.equal(ok.lines.find((l) => l.type === "done").result, "sent");
  assert.deepEqual(keys, [["1"]]);
});

// Chat search end to end: the helper's own answers through the mod's parser, find state and jump window.
test("real sidecar: search finds every match, a jump window opens at an old one and joins the tail", { skip }, async () => {
  useBinary();
  await glance();
  const log = join(dir, "s.jsonl");
  const at = "2026-11-03T01:40:00.000Z";
  const say = (id, text) => JSON.stringify({ type: "assistant", uuid: id, timestamp: at, message: { role: "assistant", content: [{ type: "text", text }] } });
  const ask = (id, text) => JSON.stringify({ type: "user", uuid: id, timestamp: at, message: { role: "user", content: text } });
  const filler = "lorem ipsum ".repeat(170);
  const lines = [ask("u0", "請找 🙂 the NeedLe 在這裡"), ask("u1", '<hc from="t2 worker">a NEEDLE note</hc>'), say("a0", "found needle, needle")];
  for (let i = 0; i < 1400; i++) lines.push(say(`f${i}`, `${i} ${filler}`));
  lines.push(say("a9", "the last Needle"));
  writeFileSync(log, lines.join("\n") + "\n");
  const c = JSON.parse(readFileSync(cachePath(), "utf8"));
  c.entries.t1.path = log;
  writeFileSync(cachePath(), JSON.stringify(c));

  const f = emptyFeed("t1");
  const tail = await feed("t1");
  applyFeed(f, tail);
  assert.equal(f.path, log, JSON.stringify(tail.error ?? tail.lines[0]));
  assert.ok(f.start > 0 && !f.rows.some((r) => r.id.startsWith("u0")), "the first messages are not in the tail");
  const s = newFind("needle");
  for (let from; (from = searchFrom(s));) applySearch(s, await search("t1", s.q, from.before, from.path), from);
  assert.equal(s.error, null);
  assert.equal(s.matches.length, 5);
  assert.match(s.matches[0].row, /^a9/);
  const oldest = s.matches.at(-1);
  assert.match(oldest.row, /^u0/);
  const page = await older("t1", oldest.hit.upto, f.path);
  assert.ok(openWindow(f, page, oldest.hit.upto), JSON.stringify([page.error, page.lines.slice(0, 3), oldest.hit]));
  const check = (m) => {
    const r = f.rows.find((x) => x.id === m.row);
    assert.ok(r, m.row);
    assert.equal(r.text.slice(m.start, m.end).toLowerCase(), "needle", `${m.row} ${m.start}`);
  };
  check(oldest);   // after CJK and an emoji: UTF-16 offsets
  assert.ok(f.win);
  for (let n = 0; f.win && n < 10; n++) {
    const from = newerFrom(f);
    applyNewer(f, await newer("t1", from.after, from.until, f.path), from.after);
  }
  s.matches.forEach(check);
  assert.equal(f.win, null, "the window joined the tail");
  assert.equal(new Set(f.rows.map((r) => r.id)).size, f.rows.length, "each row once");
  assert.ok(f.rows.some((r) => r.id.startsWith("u0")) && f.rows.some((r) => r.id.startsWith("a9")));
});

// An AGY process with its subagents' folders open: the helper alone answers path:null; with the patched cache it reads the log.
// Working, it has its database open; idle, only its presence lock, which also beats the conversation it was started with.
for (const [name, file, flag] of [["working", "conversations/1.db", null], ["idle", "presence/1.lock", null], ["switched in place", "presence/1.lock", 2]])
test(`real sidecar: an AGY log it cannot place is read once the cache names it, in the mod and on the web: ${name}`, { skip }, async () => {
  useBinary();
  const id = (n) => `${String(n).repeat(8)}-1111-4111-8111-${String(n).repeat(12)}`, agy = join(dir, ".gemini/antigravity-cli"), open = [];
  const held = join(agy, file.replace("1", id(1))), argv = flag ? ["agy", "--conversation=" + id(flag)] : ["agy"];
  rmSync(agy, { recursive: true, force: true });
  rmSync(cachePath(), { force: true });
  const hold = (path) => open.push(openSync(path, "r"));
  for (const n of [1, 2, 3]) {
    const log = agyLogPath(dir, id(n));
    mkdirSync(join(log, ".."), { recursive: true });
    writeFileSync(log, JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-14T13:00:00Z", content: `<USER_REQUEST>\nhello ${n}\n</USER_REQUEST>` }) + "\n");
    hold(join(agy, "brain", id(n)));
  }
  mkdirSync(join(held, ".."));
  writeFileSync(held, "");
  hold(held);
  const child = spawn("/bin/sleep", ["60"], { stdio: ["ignore", "ignore", "ignore", ...open] });
  open.forEach((fd) => closeSync(fd));
  const t2 = { address: "t2", argv, pid: child.pid, created_ms: 7, cwd: dir, state: "live", status: { state: "idle" }, foreground: { argv, name: "agy", pid: child.pid, cwd: dir } };
  terminals.push(t2);
  const was = fake.home, helper = fake.exec, run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr })));
  const exec = async (cmd, args) => (cmd === "hc" ? { code: 0, stdout: JSON.stringify(args[0] === "ls" ? { terminals } : t2), stderr: "" } : cmd === "ls" || cmd === "lsof" ? run(cmd, args) : helper(cmd, args));
  try {
    const alone = await call("feed", ["--terminal", "t2", "--cache", join(dir, "alone.json")]);
    assert.equal(alone.lines.find((l) => l.type === "log").path, null);
    assert.equal(alone.lines.filter((l) => l.type === "row").length, 0);

    fake.home = dir; fake.exec = exec;
    fake.readText = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
    fake.writeText = (p, text) => { writeFileSync(p, text); return null; };
    const a = await feed("t2");
    assert.equal(a.lines.find((l) => l.type === "log").path, agyLogPath(dir, id(1)));
    assert.deepEqual(a.lines.filter((l) => l.type === "row").map((r) => r.text), ["hello 1"]);

    // The helper looks again 30 s after its last look, whatever it is asked, and loses the log. Every read finds it again.
    const log1 = agyLogPath(dir, id(1)), entry = () => JSON.parse(readFileSync(cachePath(), "utf8")).entries.t2;
    const age = () => { const c = JSON.parse(readFileSync(cachePath(), "utf8")); c.entries.t2.checked -= 31; writeFileSync(cachePath(), JSON.stringify(c)); };
    for (const ask of [() => status("t2"), () => card("t2"), () => commands("t2"), () => glance()]) {
      await feed("t2"); age(); await ask();
      assert.ok(!entry().path, "the helper's own look lost the log");
      assert.equal((await feed("t2")).lines.find((l) => l.type === "log").path, log1);
    }
    for (const [ask, good] of [
      [() => older("t2", 10, log1), (a) => a.lines[0]?.type === "older"],
      [() => newer("t2", 0, null, log1), (a) => a.lines[0]?.type === "newer"],
      [() => search("t2", "hello"), (a) => a.end.path === log1 && a.end.hits === 1],
      [() => resources("t2"), (a) => a.end.cursor !== null],
    ]) { await feed("t2"); age(); const r = await ask(); assert.ok(!r.error && good(r), JSON.stringify(r)); }
    // `send` looks every time.
    sent = [];
    const result = async (n) => (await send("t2", "hi", [], { agent: "agy", path: agyLogPath(dir, id(n)) })).lines.find((l) => l.type === "done")?.result;
    assert.equal(await result(1), "sent");
    assert.equal(sent.length, 1);
    assert.equal(await result(3), "changed");
    assert.equal(sent.length, 1);

    rmSync(cachePath());
    const web = await readOrchFeed({ terminal: "t2", env: { HOME: dir, HERDR_HOME: dir, FLOCKBOOK_MODFEED: bin }, exec: ([cmd, ...args]) => exec(cmd, args) });
    assert.deepEqual([web.ok, web.log, web.rows.map((r) => r.text)], [true, agyLogPath(dir, id(1)), ["hello 1"]]);
  } finally { fake.home = was; child.kill(); terminals.pop(); }
});
