import { afterAll, mock } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { reap } from "./strays.js";

const WORKER = /^(FEED_|HC_|REX_|LOOM_)|^LOOMR_(OUTBOX|CONFIG|HC|HC_SCRIPT|THREAD|HEAD|SETPOINT|REPO|BRANCH|OBSERVE_WINDOW_S|LEAD_GUARD|NO_SANDBOX)$/i;
for (const k of Object.keys(process.env)) if (WORKER.test(k)) delete process.env[k];
const base = tmpdir(), WIN = process.platform === "win32";
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const clear = (dirs, since = false) => {
  const killed = dirs.length && !WIN ? reap(dirs, { since }) : [];
  if (killed.length) console.warn(`tests/tmpdir.js: killed ${killed.length} processes a test left in ${dirs.join(", ")}: ${killed.map((p) => `${p.pid} ${p.command} (cwd ${p.cwd})`).join("; ")}`);
  return dirs.flatMap((d) => {
    for (let i = 0; ; i++) try { rmSync(d, { recursive: true, force: true }); return []; } catch (e) {
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(e.code) || i === 3) return [`${d} (${e.code} on ${e.path ?? d})`];
      Bun.gc(true);
      Bun.sleepSync(100);
    }
  });
};
const stale = clear(readdirSync(base).flatMap((name) => {
  const pid = Number(/^loomr-test-(\d+)-/.exec(name)?.[1]), path = join(base, name), st = pid && !alive(pid) ? lstatSync(path, { throwIfNoEntry: false }) : null;
  return st?.isDirectory() && st.uid === (process.getuid?.() ?? 0) ? [path] : [];
}));
if (stale.length) console.warn(`tests/tmpdir.js: cannot remove what an earlier run left: ${stale.join("; ")}`);

const dir = mkdtempSync(join(base, `loomr-test-${process.pid}-`)), bin = join(dir, "bin"), { PATH, HOME, TMPDIR, TEMP, TMP } = process.env, { spawn, spawnSync, which } = Bun;
mkdirSync(bin);
if (WIN) spawnSync([process.execPath, join(import.meta.dir, "rmlater.js"), "start", String(process.pid), dir], { stdio: ["ignore", "ignore", "inherit"] });
const NONE = "tests/tmpdir.js: a test run has no terminals, inject exec to give it some";
for (const name of ["hc", "rex"]) {
  writeFileSync(join(bin, name), `#!/bin/sh\necho '${NONE}' >&2\nexit 1\n`, { mode: 0o755 });
  if (WIN) writeFileSync(join(bin, name + ".cmd"), `@echo off\r\necho ${NONE} 1>&2\r\nexit /b 1\r\n`);
}
Object.assign(process.env, { TMPDIR: dir, ...(WIN ? { TEMP: dir, TMP: dir } : {}), PATH: bin + delimiter + (PATH ?? ""), HOME: join(dir, "home") });
await import("../cli/db.js");
if (HOME === undefined) delete process.env.HOME; else process.env.HOME = HOME;
process.env.FEED_FILE = join(dir, "home", "loomr", ".state", "loomr.db");
const inherit = (run) => (cmd, opts) => (Array.isArray(cmd) ? run(cmd, { ...opts, env: opts?.env ?? process.env }) : run({ ...cmd, env: cmd.env ?? process.env }, opts));
Object.assign(Bun, { spawn: inherit(spawn), spawnSync: inherit(spawnSync), which: (name, opts) => which(name, { ...opts, PATH: opts?.PATH ?? process.env.PATH }) });

const tree = WIN ? (await import("../cli/win32.js?reap")).holdTree() : null;
if (WIN) { const path = join(import.meta.dir, "../cli/caller.js"), real = { ...(await import(path)) }; mock.module(path, () => ({ ...real, typedByPerson: async (o = {}) => (o.line ? real.typedByPerson(o) : false), agentCaller: (o = {}) => (o.line ? real.agentCaller(o) : null), notPerson: async (o = {}) => (o.line ? real.notPerson(o) : null) })); }
afterAll(() => {
  for (const [k, v] of Object.entries({ TMPDIR, TEMP, TMP, PATH })) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  tree?.kill();
  if (process.cwd().startsWith(dir)) process.chdir(base);
  const left = clear([dir], true);
  if (left.length && !WIN) throw new Error(`tests/tmpdir.js: cannot remove this run's temp dir: ${left.join("; ")}`);
}, 60_000);
