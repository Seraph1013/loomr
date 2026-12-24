import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../cli/migrate.js";
import { pidPath, runsServe, serveAlive, servePid } from "../cli/notify-queue.js";
import { makeEvent } from "../cli/ledger.js";

const win = test.skipIf(process.platform !== "win32"), root = mkdtempSync(join(tmpdir(), "servepid-")), MIN = 60_000;
let n = 0;
const place = (pid) => { const dir = join(root, "s" + ++n), file = join(dir, "feed-v2.jsonl"); mkdirSync(dir); if (pid) writeFileSync(pidPath(file), String(pid)); return file; };
const older = (file, ms) => { const at = new Date(Date.now() - ms); utimesSync(pidPath(file), at, at); };
const start = (exe, ...args) => Bun.spawn([exe, ...args], { stdio: ["ignore", "ignore", "ignore"] });

win("a serve.pid whose number now belongs to something else is a leftover: not running, and cleared", async () => {
  const other = start("ping.exe", "-n", "60", "127.0.0.1");
  try {
    for (const pid of [other.pid, 4, 2 ** 22 - 3]) {
      const file = place(pid);
      expect([pid, serveAlive(file), existsSync(pidPath(file))]).toEqual([pid, false, false]);
    }
    const file = place(other.pid);
    writeFileSync(file, JSON.stringify(makeEvent({ kind: "intent", role: "orchestrator", thread: "T", repo: "r", author: "a", title: "t" })) + "\n");
    expect(migrate({ feed: file }).counts.events).toBe(1);
  } finally { other.kill(); }
});

win("a bun that started after the number was written took it over; one that was there may be serve, so it counts", () => {
  const late = place(process.pid); older(late, 60 * 24 * 60 * MIN);
  expect([serveAlive(late), existsSync(pidPath(late))]).toEqual([false, false]);
  expect(servePid(place(process.pid))).toBe(process.pid);
});

win("loomr.exe is judged by what it runs; when that cannot be read, by when it started", () => {
  const at = Date.now(), is = (name, command, started) => runsServe({ name, command, started, wrote: at });
  expect(is("loomr.exe", '"C:\\my serve\\loomr.exe" serve --port 4200', at - 500)).toBe(true);
  expect(is("loomr.exe", "loomr serve", at + MIN)).toBe(true);
  expect(is("loomr.exe", '"C:\\my serve\\loomr.exe" deliver --watch', at - 500)).toBe(false);
  expect(is("loomr.exe", '"C:\\my serve\\loomr.exe" lead --name serve', at - 500)).toBe(false);
  expect([is("loomr.exe", "", at - 500), is("loomr.exe", "", at + MIN)]).toEqual([true, false]);
  expect(is("bun.exe", "bun cli/main.js serve", at + MIN)).toBe(true);
  expect([is("chrome.exe", "chrome.exe serve", at - 500), is("System", "", at - 500)]).toEqual([false, false]);
});

win("when serve does run, the refusal names its process and how to stop it", () => {
  const file = place(process.pid); writeFileSync(file, "");
  expect(() => migrate({ feed: file })).toThrow(new RegExp("process " + process.pid + ".*Ctrl\\+C.*taskkill /PID " + process.pid));
});
