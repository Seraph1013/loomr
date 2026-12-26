import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export function pathWithIdleHc(path = process.env.PATH ?? "") {
  const dir = mkdtempSync(join(tmpdir(), "hc-stub-")), windows = process.platform === "win32";
  const bin = join(dir, windows ? "hc.cmd" : "hc");
  writeFileSync(bin, windows ? '@echo {"terminals":[]}\r\n' : "#!/bin/sh\necho '{\"terminals\":[]}'\n");
  if (!windows) chmodSync(bin, 0o755);
  return dir + delimiter + path;
}

export function withIdleHc(env) {
  const rest = Object.entries(env).filter(([k]) => k.toUpperCase() !== "PATH"), own = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH");
  return { ...Object.fromEntries(rest), PATH: pathWithIdleHc(own?.[1] ?? "") };
}
