// A Flockbook release on disk for install.sh (FLOCKBOOK_RELEASE_URL=file://...): a fake helper per target and its SHA256SUMS.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TARGETS = ["universal-apple-darwin", "x86_64-unknown-linux-musl", "aarch64-unknown-linux-musl"];
export const HELPER = "#!/bin/sh\necho fake-modfeed\n";

export function fakeRelease(dir, { sha = createHash("sha256").update(HELPER).digest("hex"), targets = TARGETS } = {}) {
  mkdirSync(dir, { recursive: true });
  for (const t of targets) writeFileSync(join(dir, "flockbook-modfeed-" + t), HELPER);
  writeFileSync(join(dir, "SHA256SUMS"), targets.map((t) => sha + "  flockbook-modfeed-" + t + "\n").join(""));
  return "file://" + dir;
}
