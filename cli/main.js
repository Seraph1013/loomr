import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { run as route, parseArgv, USAGE } from "./feed.js";
import { usage } from "./ledger.js";
import { DEFAULT_FILE, Exit } from "./ledger.js";
import { spawnExec } from "./runtime.js";
import { runConfined } from "./box.js";
import { selfConfined } from "./winbox.js";
import { VERSION } from "./update.js";

export async function run(argv, deps = {}) {
  const [command, ...rest] = argv;
  if (command === "confine") return { code: runConfined(rest, { env: deps.env }), out: "" };
  if (command === "setup") {
    if (selfConfined()) throw new Exit(1, "setup is refused in a sandbox");
    const { setup } = await import("./setup.js");
    return setup(rest, { env: deps.env, version: VERSION });
  }
  if (command === "serve" && selfConfined()) throw new Exit(1, "serve is refused in a sandbox");
  if (command !== "serve") return route(argv, deps);
  const env = deps.env ?? process.env, exec = deps.exec ?? spawnExec, file = env.FEED_FILE || DEFAULT_FILE;
  const { values: v } = parseArgv(rest);
  if (v.help) return { code: 0, out: USAGE + "\n" };
  const port = v.port === undefined ? 4200 : /^\d+$/.test(v.port) && Number(v.port) < 65536 ? Number(v.port) : usage("--port must be 0-65535");
  const { serve } = await import("./serve.js"), server = serve({ host: v.host ?? "127.0.0.1", port, env, exec });
  return { code: 0, out: `loomr serve on ${server.url} · ${file}\n` };
}

export async function main(argv, deps) {
  try { const { code, out } = await run(argv, deps); if (out) await Bun.write(Bun.stdout, out); return code; }
  catch (err) { await Bun.write(Bun.stderr, `feed: ${err.message}\n${err.usage ? "usage: feed --help\n" : ""}`); return err instanceof Exit ? err.exit : 2; }
}
if (import.meta.main) {
  const a = process.argv.slice(2);
  if (a[0] === "guard" && ((a.length === 1 && !process.env.HC_TERMINAL_ID) || (a.length === 2 && (a[1] === "stop" || a[1] === "brief"))) && !existsSync(dirname(process.env.FEED_FILE || DEFAULT_FILE) + "/orchestrators")) process.exit(0);
  main(a).then((code) => { process.exitCode = code; });
}
