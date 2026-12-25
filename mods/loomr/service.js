import { exec, hc, home } from "herdr";
import { loomrBin } from "./desk.js";
import { wait } from "./deliver.js";
import { held } from "./core/hold.js";
import { tr } from "./core/i18n.js";

export const NAME = "loomr-serve", PORT = 4200, HOST = "127.0.0.1";
const TRY_MS = 300, TRIES = 34, STOP_TRIES = 20;
const parsed = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };

async function answers() {
  let r = null;
  try { r = await exec("curl", ["-s", "-m", "2", "--noproxy", "*", `http://${HOST}:${PORT}/api/health`], { timeout: 4000 }); } catch { return "unknown"; }
  if (r.code === 7) return "none";
  const h = parsed(r);
  return h?.ok === true && typeof h.version === "string" ? "loomr" : "other";
}
const mine = async () => (parsed(await hc(["ls", "--json"]))?.terminals ?? []).find((t) => t.name === NAME && (t.state ?? "live") === "live") ?? null;
async function lastWords(address) {
  try { return String(parsed(await hc(["read", address, "--json"]))?.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" "); } catch { return ""; }
}

export class Service {
  constructor() { this.state = "looking"; this.address = null; this.why = null; this.sure = false; this.busy = null; }

  running() { return held(this.busy, Date.now()); }
  can() { return ["off", "failed", "taken"].includes(this.state) || (this.state === "starting" && !this.running()); }
  async look(cx) {
    try {
      const [seen, t] = await Promise.all([answers(), mine()]);
      if (this.running()) return;
      this.address = t?.address ?? null;
      this.state = seen === "loomr" ? "on" : seen === "other" ? "taken" : "off";
    } catch { if (!this.running()) this.state = "off"; }
    cx.notify();
  }

  async start(cx) {
    if (this.running()) return;
    this.busy = Date.now(); this.why = null; this.sure = false; this.state = "starting"; cx.notify();
    try {
      const seen = await answers(), old = await mine();
      if (seen === "loomr") { this.address = old?.address ?? null; this.state = "on"; return; }
      if (seen !== "none") { this.state = "taken"; return; }
      if (old) await hc(["kill", old.address]);
      const r = await hc(["run", "--bg", "--no-parent", "--no-notify", "--name", NAME, "--cwd", home(), "--json", "--", loomrBin(home()), "serve", "--host", HOST, "--port", String(PORT)]);
      const address = r.code === 0 ? parsed(r)?.address ?? null : null;
      if (!address) { this.fail(String(r.stderr || r.stdout || "").trim().split("\n")[0]); return; }
      for (let i = 0; i < TRIES; i++) {
        await wait(cx, TRY_MS);
        const t = parsed(await hc(["get", address, "--json"]));
        if (t && t.state && t.state !== "live") { this.fail(await lastWords(address)); return; }
        if (await answers() === "loomr") { this.address = address; this.state = "on"; return; }
      }
      const said = await lastWords(address);
      await hc(["kill", address]);
      this.fail(said || tr("It did not answer within {0} seconds.", Math.round((TRIES * TRY_MS) / 1000)));
    } catch (e) { this.fail(String(e?.message ?? e)); }
    finally { this.busy = null; cx.notify(); }
  }
  fail(why) { this.state = "failed"; this.address = null; this.why = why || tr("It ended without saying why."); }

  async stop(cx) {
    if (this.running() || !this.address) return;
    if (!this.sure) { this.sure = true; cx.notify(); return; }
    this.busy = Date.now(); this.sure = false; this.state = "stopping"; cx.notify();
    try {
      await hc(["kill", this.address]);
      for (let i = 0; i < STOP_TRIES && await answers() !== "none"; i++) await wait(cx, TRY_MS);
      this.state = await answers() === "none" ? "off" : "on";
      if (this.state === "off") this.address = null; else this.why = tr("It still answers. Something else may have started it.");
    } catch (e) { this.why = String(e?.message ?? e); this.state = "on"; }
    finally { this.busy = null; cx.notify(); }
  }
  keep(cx) { this.sure = false; cx.notify(); }

  says() {
    const s = this.state;
    if (s === "on") return this.address ? tr("Started. Only this computer can reach it.") : tr("Already running, started somewhere else. Stop it where it was started.");
    return { looking: tr("Looking…"), starting: tr("Starting…"), stopping: tr("Stopping…"), off: tr("Not running."), taken: tr("Port {0} is used by another program, so it cannot start. Close that program first.", PORT), failed: tr("It did not start. {0}", this.why ?? "") }[s];
  }
}
