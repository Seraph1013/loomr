import { lstatSync, rmSync } from "node:fs";
import { basename } from "node:path";

const [, , how, pid, dir] = process.argv;
if (how === "start") Bun.spawn([process.execPath, import.meta.path, "wait", pid, dir], { detached: true, stdio: ["ignore", "ignore", "inherit"] }).unref();
else if (basename(dir).startsWith(`loomr-test-${pid}-`)) {
  const alive = () => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === "EPERM"; } };
  while (alive()) await Bun.sleep(200);
  for (let i = 0; lstatSync(dir, { throwIfNoEntry: false })?.isDirectory(); i++) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (e) {
      if (i === 150) { console.error(`tests/rmlater.js: cannot remove ${dir} (${e.code} on ${e.path ?? dir})`); break; }
      await Bun.sleep(200);
    }
  }
}
