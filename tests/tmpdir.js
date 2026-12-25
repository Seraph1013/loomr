import { afterAll, mock } from "bun:test";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reap } from "./strays.js";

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

const tree = WIN ? (await import("../cli/win32.js?reap")).holdTree() : null;
if (WIN) { const path = join(import.meta.dir, "../cli/caller.js"), real = { ...(await import(path)) }; mock.module(path, () => ({ ...real, typedByPerson: async (o = {}) => (o.line ? real.typedByPerson(o) : false), agentCaller: (o = {}) => (o.line ? real.agentCaller(o) : null), notPerson: async (o = {}) => (o.line ? real.notPerson(o) : null) })); }
const dir = mkdtempSync(join(base, `loomr-test-${process.pid}-`));
process.env.TMPDIR = dir;
afterAll(() => { process.env.TMPDIR = base; tree?.kill(); clear([dir], true); });
