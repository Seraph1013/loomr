import { chmodSync, copyFileSync, linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WIN = process.platform === "win32";
export const EXE = WIN ? ".exe" : "";
const LAUNCH = `const { readFileSync } = require("node:fs"), { argv, env } = JSON.parse(readFileSync(process.execPath + ".json", "utf8"));
const p = Bun.spawnSync([...argv, ...(env ? process.argv.slice(2) : [])], { env: env ?? process.env, stdio: ["inherit", "inherit", "inherit"], windowsHide: true });
process.exit(p.exitCode);`;
let built = null;
function launcher() {
  if (built) return built;
  const dir = mkdtempSync(join(tmpdir(), "fake-exe-"));
  writeFileSync(join(dir, "launch.js"), LAUNCH);
  const r = Bun.spawnSync([process.execPath, "build", "--compile", "--outfile", join(dir, "launch.exe"), join(dir, "launch.js")], { cwd: dir });
  if (r.exitCode) throw new Error("fake-exe: " + r.stderr);
  return (built = join(dir, "launch.exe"));
}
export function fakeExe(path, script, spec) {
  if (!WIN) { writeFileSync(path, script); chmodSync(path, 0o755); return path; }
  rmSync(path, { force: true });
  try { linkSync(launcher(), path); } catch { copyFileSync(launcher(), path); }
  writeFileSync(path + ".json", JSON.stringify(spec));
  return path;
}
