import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeActionCache } from "../cli/cache.js";
import { setConfig } from "../cli/config.js";
import { prepareOutbox } from "../cli/confine.js";
import { install, installPi } from "../cli/guard.js";
import { outlinePath, writeOutline } from "../cli/outline.js";
import { botCommand } from "../cli/bot.js";

const win = test.skipIf(process.platform !== "win32");
const temp = () => mkdtempSync(join(tmpdir(), "replace-"));
async function held(path, ms, act) {
  const p = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "$f=[IO.File]::Open($env:HELD,'Open','Read','Read'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Milliseconds " + ms + "; $f.Close()"], { env: { ...process.env, HELD: path }, stdout: "pipe", stderr: "ignore" });
  await p.stdout.getReader().read();
  const at = performance.now();
  try { return { out: await act(), ms: performance.now() - at }; }
  catch (error) { return { error, ms: performance.now() - at }; }
  finally { p.kill(); await p.exited; }
}
const WRITERS = {
  config() { const path = join(temp(), "config.json"); writeFileSync(path, '{"worker":{"agent":"claude","model":"opus"}}\n'); return { path, write: () => setConfig({ LOOMR_CONFIG: path }, "worker.model", "sonnet"), has: "sonnet" }; },
  outline() { const file = join(temp(), "loomr.db"), path = outlinePath(file, "app"); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "- old\n"); return { path, write: () => writeOutline(file, "app", [{ id: "n1", text: "fresh", depth: 0 }]), has: "fresh" }; },
  cache() { const dir = temp(), key = "a".repeat(64); writeActionCache(dir, "smoke", key, { ok: true, summary: "old" }); return { path: join(dir, readdirSync(dir)[0]), write: () => writeActionCache(dir, "smoke", key, { ok: true, summary: "fresh" }), has: "fresh" }; },
  "guard hooks"() { const path = join(temp(), "settings.json"); writeFileSync(path, '{"theme":"dark"}\n'); return { path, write: () => install(path, "/h/.local/bin/loomr"), has: "guard brief" }; },
  "Pi extension"() { const path = join(temp(), "loomr-guard.ts"); installPi(path, "/old/loomr"); return { path, write: () => installPi(path, "/fresh/loomr"), has: "/fresh/loomr" }; },
  "outbox meta"() { const root = join(temp(), "outbox"), meta = { thread: "T", attempt: "launch", author: "w", repo: "app" }; prepareOutbox(root, "t-launch", meta); return { path: join(root, "t-launch.meta.json"), write: () => prepareOutbox(root, "t-launch", { ...meta, author: "fresh" }), has: "fresh" }; },
};

for (const [name, make] of Object.entries(WRITERS)) {
  win("a file another program is reading is replaced once it lets go: " + name, async () => {
    const { path, write, has } = make(), r = await held(path, 350, write);
    expect([r.error?.message, readFileSync(path, "utf8").includes(has)]).toEqual([undefined, true]);
  });
  win("a file held for good is left whole, with an error within about a second and nothing beside it: " + name, async () => {
    const { path, write } = make(), before = readFileSync(path, "utf8"), beside = readdirSync(dirname(path)).sort(), r = await held(path, 8000, write);
    expect(r.error?.message).toMatch(/EPERM|EACCES|EBUSY/);
    expect(r.ms).toBeGreaterThan(500);
    expect(r.ms).toBeLessThan(1600);
    expect([readFileSync(path, "utf8"), readdirSync(dirname(path)).sort()]).toEqual([before, beside]);
  });
}

win("a bot's webhook file is replaced once it is free", async () => {
  const home = temp(), env = { HOME: home, LOOMR_CONFIG: join(home, "config.json"), FEED_FILE: join(home, "loomr.db") }, set = (url) => botCommand({ args: ["webhook", "set", "b1"], url, secret: "s3cret-of-the-test", env, now: Date.now() });
  await botCommand({ args: ["add", "b1"], repos: "app", env, now: Date.now() });
  await set("https://old.example/hook");
  const find = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f))).find((f) => /b1[^\\/]*\.json$/.test(f)), path = find(home), r = await held(path, 350, () => set("https://fresh.example/hook"));
  expect([r.error?.message, readFileSync(path, "utf8").includes("fresh.example")]).toEqual([undefined, true]);
});
