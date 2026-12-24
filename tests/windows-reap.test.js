import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pid) => { for (let i = 0; i < 250 && alive(pid); i++) await Bun.sleep(20); return !alive(pid); };
const OUTER = `Bun.spawn([process.execPath, "-e", 'const p = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: ["ignore", "ignore", "ignore"] }); p.unref(); require("fs").writeFileSync(process.env.PIDS, process.pid + " " + p.pid); setInterval(() => {}, 1000);'], { detached: true, stdio: ["ignore", "ignore", "ignore"] })`;

for (const how of ["passes", "fails", "is killed"]) test.skipIf(process.platform !== "win32")("no process a test started is left when its run " + how, async () => {
  const dir = mkdtempSync(join(tmpdir(), "reap-")), pids = join(dir, "pids");
  writeFileSync(join(dir, "left.test.js"), `import { test, expect } from "bun:test"; import { existsSync } from "node:fs";
test("leaves two behind", async () => { ${OUTER}; while (!existsSync(process.env.PIDS)) await Bun.sleep(10); await Bun.sleep(50); ${how === "fails" ? "expect(1).toBe(2);" : how === "is killed" ? 'process.kill(process.pid, "SIGKILL");' : ""} }, 20000);\n`);
  const run = Bun.spawn([process.execPath, "test", "--preload", join(import.meta.dir, "tmpdir.js"), "./left.test.js"], { cwd: dir, env: { ...process.env, PIDS: pids }, stdio: ["ignore", "ignore", "ignore"] });
  await run.exited;
  expect(existsSync(pids)).toBe(true);
  const left = readFileSync(pids, "utf8").split(" ").map(Number);
  try { for (const pid of left) expect([pid, await gone(pid)]).toEqual([pid, true]); } finally { for (const pid of left) try { process.kill(pid); } catch {} }
}, 40000);
