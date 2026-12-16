// The flockbook-modfeed chat helper in install.sh / uninstall.sh, offline: the release is a file:// folder, and a curl shim
// on PATH records every request, so "no network" is what the log says. bun is a stub: the build is not under test here.
import { test as bunTest, expect } from "bun:test";
const test = process.platform === "win32" ? bunTest.skip : bunTest;
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeRelease, HELPER, TARGETS } from "./modfeed-fixture.js";

const REPO = join(import.meta.dir, "..");
const write = (p, text, mode = 0o644) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); chmodSync(p, mode); };

function box({ release = {}, uname } = {}) {
  const root = mkdtempSync(join(tmpdir(), "loomr-modfeed-"));
  const src = join(root, "src"), home = join(root, "home"), herdr = join(root, "herdr"), shim = join(root, "shim"), log = join(root, "curl.log");
  for (const p of ["install.sh", "uninstall.sh"]) cpSync(join(REPO, p), join(src, p));
  mkdirSync(join(src, "bin"), { recursive: true });
  mkdirSync(home);
  // bun build --outfile <f> leaves a runnable loomr; every other bun call is a no-op.
  write(join(shim, "bun"), '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --outfile ] && { printf "#!/bin/sh\\n" > "$2"; chmod +x "$2"; }; shift; done\nexit 0\n', 0o755);
  write(join(shim, "curl"), '#!/bin/sh\necho "$*" >> "' + log + '"\nexec "' + Bun.which("curl") + '" "$@"\n', 0o755);
  if (uname) write(join(shim, "uname"), '#!/bin/sh\n[ "$1" = -s ] && echo "' + uname[0] + '" || echo "' + uname[1] + '"\n', 0o755);
  const env = { HOME: home, HERDR_APP_HOME: herdr, PATH: shim + ":" + process.env.PATH, LOOMR_LAUNCHCTL: "true", FLOCKBOOK_RELEASE_URL: fakeRelease(join(root, "release"), release) };
  const sh = (script, args = [], extra = {}) => { const r = Bun.spawnSync(["sh", join(src, script), ...args], { env: { ...env, ...extra }, cwd: root }); return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }; };
  const bin = join(herdr, "flockbook/bin"), helper = join(bin, "flockbook-modfeed"), mark = join(bin, ".loomr-installed");
  return { root, src, home, herdr, bin, helper, mark, sh, requests: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}
const nothingInstalled = (b) => expect([existsSync(b.herdr), readdirSync(b.home), readdirSync(join(b.src, "bin"))]).toEqual([false, [], []]);

test("a fresh machine downloads the helper, checks its SHA256 and installs it executable with the mark; a re-run asks for nothing", () => {
  const b = box(), r = b.sh("install.sh");
  expect([r.code, r.out]).toEqual([0, expect.stringContaining("added  " + b.helper)]);
  expect(readFileSync(b.helper, "utf8")).toBe(HELPER);
  expect(statSync(b.helper).mode & 0o777).toBe(0o755);
  expect(readdirSync(b.bin).sort()).toEqual([".loomr-installed", "flockbook-modfeed"]);
  expect(readdirSync(join(b.herdr, "flockbook"))).toEqual(["bin"]);
  expect(existsSync(join(b.herdr, "mods/flockbook"))).toBe(false);
  const asked = b.requests();
  expect(asked).toHaveLength(2);
  for (const l of asked) expect(l).toContain("file://");
  const again = b.sh("install.sh");
  expect([again.code, again.out]).toEqual([0, expect.stringContaining("ok     " + b.helper)]);
  expect(b.requests()).toEqual(asked);
});

test("a wrong, missing or undownloadable checksum or binary fails loudly and installs nothing at all", () => {
  for (const [release, extra, says] of [
    [{ sha: "0".repeat(64) }, {}, "checksum mismatch"],
    [{ targets: [] }, {}, "cannot download"],
    [{}, { FLOCKBOOK_RELEASE_URL: "file:///nonexistent" }, "cannot download file:///nonexistent/SHA256SUMS"],
  ]) {
    const b = box({ release }), r = b.sh("install.sh", [], extra);
    expect([says, r.code]).toEqual([says, 1]);
    for (const s of [says, "LOOMR_SKIP_MODFEED=1 ./install.sh"]) expect(r.out).toContain(s);
    nothingInstalled(b);
  }
  const b = box();
  writeFileSync(join(b.root, "release/SHA256SUMS"), "0".repeat(64) + "  something-else\n");
  const r = b.sh("install.sh");
  expect([r.code, r.out]).toEqual([1, expect.stringContaining("SHA256SUMS does not list flockbook-modfeed-")]);
  nothingInstalled(b);
});

test("each platform gets its own build, an unsupported one a clear refusal", () => {
  const [mac, x64, arm] = TARGETS;
  for (const [uname, target] of [[["Darwin", "arm64"], mac], [["Darwin", "x86_64"], mac], [["Linux", "x86_64"], x64], [["Linux", "amd64"], x64], [["Linux", "aarch64"], arm], [["Linux", "arm64"], arm]]) {
    const b = box({ uname });
    expect([uname, b.sh("install.sh").code]).toEqual([uname, 0]);
    expect(b.requests()[1]).toContain("/flockbook-modfeed-" + target + " ");
  }
  const b = box({ uname: ["FreeBSD", "amd64"] }), r = b.sh("install.sh");
  expect([r.code, r.out]).toEqual([1, expect.stringContaining("no flockbook-modfeed build for FreeBSD amd64")]);
  expect(b.requests()).toEqual([]);
  nothingInstalled(b);
});

test("LOOMR_SKIP_MODFEED=1 installs the rest without the helper and without any request", () => {
  const b = box(), r = b.sh("install.sh", [], { LOOMR_SKIP_MODFEED: "1" });
  expect([r.code, r.out]).toEqual([0, expect.stringContaining("skip   flockbook-modfeed")]);
  expect([existsSync(join(b.herdr, "flockbook")), existsSync(join(b.src, "bin/loomr")), b.requests()]).toEqual([false, true, []]);
});

test("a helper that was already there is used as it is, and uninstall keeps it", () => {
  const b = box();
  write(b.helper, "stock\n", 0o755);
  const r = b.sh("install.sh");
  expect([r.code, r.out]).toEqual([0, expect.stringContaining("ok     " + b.helper)]);
  expect([existsSync(b.mark), b.requests()]).toEqual([false, []]);
  for (const args of [["--dry-run"], [], ["--purge-state"]]) {
    const u = b.sh("uninstall.sh", args);
    expect([u.code, u.out]).toEqual([0, expect.stringContaining("keep   " + b.helper)]);
    expect(readFileSync(b.helper, "utf8")).toBe("stock\n");
  }
});

test("a file at the helper's path that is not executable is refused, never overwritten", () => {
  const b = box();
  write(b.helper, "mine\n");
  const r = b.sh("install.sh");
  expect([r.code, r.out]).toEqual([1, expect.stringContaining("is not an executable file")]);
  expect([readFileSync(b.helper, "utf8"), existsSync(b.mark), b.requests()]).toEqual(["mine\n", false, []]);
});

test("uninstall removes the helper loomr installed, its mark and the empty folders; --dry-run only says so", () => {
  const b = box();
  expect(b.sh("install.sh").code).toBe(0);
  const dry = b.sh("uninstall.sh", ["--dry-run"]);
  for (const p of [b.helper, b.mark]) expect([dry.out.includes("would  remove " + p), existsSync(p)]).toEqual([true, true]);
  const u = b.sh("uninstall.sh");
  expect(u.code).toBe(0);
  for (const p of [b.helper, b.mark]) expect(u.out).toContain("remove " + p);
  expect(existsSync(join(b.herdr, "flockbook"))).toBe(false);
  expect(b.sh("uninstall.sh").out).not.toContain("flockbook-modfeed");
});

test("uninstall keeps the user's other files beside the helper, and the helper itself once Flockbook is installed", () => {
  const b = box();
  expect(b.sh("install.sh").code).toBe(0);
  write(join(b.herdr, "flockbook/config.json"), "{}\n");
  expect(b.sh("uninstall.sh").code).toBe(0);
  expect(readdirSync(join(b.herdr, "flockbook"))).toEqual(["config.json"]);
  expect(b.sh("install.sh").code).toBe(0);
  write(join(b.herdr, "flockbook/install.json"), "{}\n"); // what Flockbook's own installer leaves
  const u = b.sh("uninstall.sh");
  expect([u.code, u.out]).toEqual([0, expect.stringContaining("keep   " + b.helper)]);
  expect([existsSync(b.helper), existsSync(b.mark)]).toEqual([true, false]);
});
