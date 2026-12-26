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
  for (const d of dirs) try { rmSync(d, { recursive: true, force: true }); } catch (e) { if (!WIN || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(e.code)) throw e; }
};
clear(readdirSync(base).flatMap((name) => {
  const pid = Number(/^loomr-test-(\d+)-/.exec(name)?.[1]), path = join(base, name);
  return pid && !alive(pid) && lstatSync(path, { throwIfNoEntry: false })?.uid === (process.getuid?.() ?? 0) ? [path] : [];
}));

const dir = mkdtempSync(join(base, `loomr-test-${process.pid}-`)), bin = join(dir, "bin"), { PATH, HOME } = process.env, { spawn, spawnSync, which } = Bun;
mkdirSync(bin);
const NONE = "tests/tmpdir.js: a test run has no terminals, inject exec to give it some";
for (const name of ["hc", "rex"]) {
  writeFileSync(join(bin, name), `#!/bin/sh\necho '${NONE}' >&2\nexit 1\n`, { mode: 0o755 });
  if (WIN) writeFileSync(join(bin, name + ".cmd"), `@echo off\r\necho ${NONE} 1>&2\r\nexit /b 1\r\n`);
}
Object.assign(process.env, { TMPDIR: dir, PATH: bin + delimiter + (PATH ?? ""), HOME: join(dir, "home") });
await import("../cli/db.js");
if (HOME === undefined) delete process.env.HOME; else process.env.HOME = HOME;
process.env.FEED_FILE = join(dir, "home", "loomr", ".state", "loomr.db");
const inherit = (run) => (cmd, opts) => (Array.isArray(cmd) ? run(cmd, { ...opts, env: opts?.env ?? process.env }) : run({ ...cmd, env: cmd.env ?? process.env }, opts));
Object.assign(Bun, { spawn: inherit(spawn), spawnSync: inherit(spawnSync), which: (name, opts) => which(name, { ...opts, PATH: opts?.PATH ?? process.env.PATH }) });

const tree = WIN ? (await import("../cli/win32.js?reap")).holdTree() : null;
if (WIN) { const path = join(import.meta.dir, "../cli/caller.js"), real = { ...(await import(path)) }; mock.module(path, () => ({ ...real, typedByPerson: async (o = {}) => (o.line ? real.typedByPerson(o) : false), agentCaller: (o = {}) => (o.line ? real.agentCaller(o) : null), notPerson: async (o = {}) => (o.line ? real.notPerson(o) : null) })); }
afterAll(() => { Object.assign(process.env, { TMPDIR: base, PATH }); tree?.kill(); clear([dir], true); });
