import { plugin } from "bun";
import { existsSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";

const { HOME_AT, ROOT } = process.env, say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const herdr = {
  checking: () => false, window: () => ({ platform: "windows" }), home: () => HOME_AT, appHome: () => HOME_AT + "/app", shared: () => undefined, setShared: () => null,
  terminals: () => [], agents: () => [], spaces: () => [], panes: () => [], focused: () => null, layout: () => null, themes: () => [], fonts: () => [], settings: () => ({ zoom: 1 }), props: () => ({}), run: () => null, notify: () => null,
  readTextFile: async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null),
  exec: async (_cmd, args) => {
    const p = Bun.spawn([process.execPath, join(ROOT, "cli/main.js"), ...args], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    say({ started: p.pid });
    const stdout = await new Response(p.stdout).text(); await p.exited;
    say({ ended: p.pid, said: stdout.trim() });
    return { code: p.exitCode, stdout, stderr: "" };
  },
};
const pending = []; let waiter = null;
watch(HOME_AT + "/loomr/.state", { recursive: true }, (_e, name) => { pending.push(join(HOME_AT, "loomr/.state", String(name))); setTimeout(() => { if (waiter && pending.length) { const w = waiter; waiter = null; w(pending.splice(0)); } }, 20); });
herdr.watchFolder = () => (pending.length ? Promise.resolve(pending.splice(0)) : new Promise((r) => { waiter = r; }));
plugin({ name: "herdr", setup(b) {
  b.module("herdr", () => ({ exports: herdr, loader: "object" }));
  b.onResolve({ filter: /^\.\/core\/[^/]+\.js$/ }, (a) => ({ path: join(ROOT, "core", a.path.slice(7)) }));
} });
const cx = { spawn: (f) => f(cx), notify() {}, timer: { after: (ms, f) => { setTimeout(() => f(cx), ms); }, every: () => {} } };
const { keepDelivering } = await import(join(ROOT, "mods/loomr/deliver.js"));
cx.spawn(keepDelivering);
setInterval(() => {}, 1000);
