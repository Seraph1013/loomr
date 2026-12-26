import { test, expect } from "bun:test";
import { linkSync, copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendEvent, makeEvent, readEvents } from "../cli/ledger.js";
import { enqueueNotification, waitsForLead } from "../cli/notify-queue.js";
import { outboxRoot, prepareOutbox, writeOutboxDraft } from "../cli/confine.js";
import { closeDb } from "../cli/db.js";
import { withIdleHc } from "./hc-stub.js";

const win = test.skipIf(process.platform !== "win32"), ROOT = join(import.meta.dir, "..");
const until = async (ok, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await Bun.sleep(40); } return false; };
function open() {
  const root = mkdtempSync(join(tmpdir(), "idle-")), home = join(root, "home").replaceAll("\\", "/"), file = join(home, "loomr/.state/loomr.db"), app = join(root, "herdr-app.exe");
  mkdirSync(join(home, "loomr/.state"), { recursive: true });
  try { linkSync(process.execPath, app); } catch { copyFileSync(process.execPath, app); }
  appendEvent(file, null, () => makeEvent({ kind: "intent", role: "orchestrator", thread: "T", repo: "r", author: "a", title: "t" }));
  closeDb(file);
  const { TMPDIR: _t, ...rest } = process.env, env = { ...withIdleHc(rest), HOME: home, USERPROFILE: home, HOME_AT: home, ROOT, FEED_FILE: file, LOOM_NO_NOTIFY: "" };
  const p = Bun.spawn([app, join(import.meta.dir, "deliver-window.js")], { env, stdin: "ignore", stdout: "pipe", stderr: "inherit" }), log = [];
  (async () => { let rest = ""; for await (const b of p.stdout) { rest += new TextDecoder().decode(b); const l = rest.split("\n"); rest = l.pop(); for (const x of l) log.push({ ...JSON.parse(x), at: Date.now() }); } })();
  const starts = () => log.filter((x) => x.started).length, running = () => starts() > log.filter((x) => x.ended).length;
  const cli = (...a) => Bun.spawn([process.execPath, join(ROOT, "cli/main.js"), ...a], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited;
  return { root, file, p, log, starts, running, cli, close: () => { closeDb(file); p.kill(); return p.exited; } };
}
const draft = (r, n) => { const box = prepareOutbox(outboxRoot(r.file), "t-launch", { thread: "T", attempt: "launch", author: "w", repo: "r" }); writeOutboxDraft(box, { kind: "progress", body: "note " + n, evidence: null }); };
const posted = (r, n) => { const k = readEvents(r.file).filter((e) => e.body === "note " + n).length; closeDb(r.file); return k; };

win("an idle window runs the deliverer once: neither its own opening of the ledger nor somebody's read of it calls it back", async () => {
  const r = open();
  try {
    expect(await until(() => r.log.some((x) => x.ended), 40_000)).toBe(true);
    expect(r.log.find((x) => x.ended).said).toMatch(/^idle [0-9a-f-]{36}$/);
    await r.cli("ls"); await Bun.sleep(2500); await r.cli("view", "--json"); await Bun.sleep(5000);
    expect(r.starts()).toBe(1);
    const held = Bun.spawn([process.execPath, "-e", `const { openDb } = await import(${JSON.stringify(join(ROOT, "cli/db.js"))}); openDb(${JSON.stringify(r.file)}); console.log("open"); setInterval(() => {}, 1000);`], { stdout: "pipe" });
    await held.stdout.getReader().read(); await r.cli("ls"); await Bun.sleep(3000); held.kill(); await held.exited; await r.cli("ls"); await Bun.sleep(3000);
    expect(r.starts()).toBe(1);
  } finally { await r.close(); }
}, 90_000);

win("what is written while the deliverer ends, right after, or later is handed over within seconds, once, also by one who holds the ledger open", async () => {
  const r = open(), took = [];
  try {
    for (const [n, gap] of [[1, 0], [2, 60], [3, 1200]]) {
      expect(await until(() => r.log.some((x) => x.started) && !r.running(), 40_000)).toBe(true);
      await Bun.sleep(gap);
      const t0 = Date.now(); draft(r, n);
      expect(await until(() => posted(r, n) === 1, 8000)).toBe(true); took.push(Date.now() - t0);
      expect(await until(() => r.running(), 8000)).toBe(true);
      await until(() => !r.running(), 40_000); await Bun.sleep(gap);
      enqueueNotification(r.file, { to: "gone", runtime: "hc", thread: "T", repo: "none", summary: "s" + n, msg: "m" });
      expect(await until(() => { const w = waitsForLead(r.file); closeDb(r.file); return w.only; }, 8000)).toBe(true);
      if (n < 3) closeDb(r.file);
    }
    await until(() => !r.running(), 40_000); await Bun.sleep(1500);
    const n = r.starts(); await Bun.sleep(4000);
    expect([n <= 8, r.starts(), [1, 2, 3].map((k) => posted(r, k)), took.every((ms) => ms < 5000)]).toEqual([true, n, [1, 1, 1], true]);
  } finally { if (process.env.SHOW) console.log(JSON.stringify(r.log), took); await r.close(); }
}, 240_000);
