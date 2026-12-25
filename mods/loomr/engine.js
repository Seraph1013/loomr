import { appHome, exec, home, readTextFile, writeTextFile } from "herdr";
import { loomrBin } from "./desk.js";
import { shared, setShared } from "./snap.js";
import { ENGINE_NAMES as NAMES } from "./core/models.js";
import { held } from "./core/hold.js";
import { tr } from "./core/i18n.js";

export const KEY_BEFORE = "loomr.worker.before", CLAUDE_MODEL = "opus";
const FIELDS = ["agent", "model", "effort"];
const pick = (w) => Object.fromEntries(FIELDS.map((k) => [k, w?.[k] ?? null]));
const said = (w) => [NAMES[w?.agent] ?? w?.agent, w?.model].filter(Boolean).join(" · ");
const firstSaid = (r) => String(r.stderr || r.stdout || "").trim().split("\n")[0];

export class WorkerEngine {
  constructor() { this.now = null; this.bad = null; this.why = null; this.busy = null; }

  running() { return held(this.busy, Date.now()); }
  async look(cx) {
    try {
      const r = await exec(loomrBin(home()), ["config", "--json"], { timeout: 8000 });
      this.now = r.code === 0 ? JSON.parse(r.stdout).worker ?? null : null; this.bad = r.code === 0 ? null : firstSaid(r);
    } catch (e) { this.now = null; this.bad = String(e?.message ?? e); }
    cx.notify();
  }
  async apply(worker, cx) {
    const path = `${appHome()}/flockbook/worker-engine.json`, old = await readTextFile(path).catch(() => null);
    await writeTextFile(path, JSON.stringify({ worker }) + "\n", old);
    const r = await exec(loomrBin(home()), ["config", "apply", "--file", path], { timeout: 8000 });
    this.why = r.code === 0 ? null : tr("Nothing was changed. {0}", firstSaid(r));
    await this.look(cx);
    return r.code === 0;
  }
  async change(run, cx) {
    if (this.running()) return;
    this.busy = Date.now(); cx.notify();
    try { await run(); } catch (e) { this.why = tr("Nothing was changed. {0}", String(e?.message ?? e)); }
    finally { this.busy = null; cx.notify(); }
  }
  toClaude(cx) {
    return this.change(async () => {
      await this.look(cx);
      const before = pick(this.saved());
      if (await this.apply({ agent: "claude", model: CLAUDE_MODEL, effort: null }, cx)) setShared(KEY_BEFORE, before);
    }, cx);
  }
  back(cx) { const to = this.before(); return to ? this.change(async () => { if (await this.apply(to, cx)) setShared(KEY_BEFORE, null); }, cx) : null; }

  saved() { const w = this.now, own = (v, from) => (from && !/^(?:PATH|default|LOOMR_|--)/.test(from) ? v : null); return w && { agent: own(w.agent, w.agentFrom), model: own(w.model, w.modelFrom), effort: own(w.effort, w.effortFrom) }; }
  before() { return shared(KEY_BEFORE) ?? null; }
  isClaude() { return this.now?.agent === "claude" && !this.now.problem && Boolean(this.now.model); }
  current() { return this.now ? said(this.now) : this.bad ? tr("The settings could not be read. {0}", this.bad) : tr("Looking…"); }
  beforeSaid() { return said(this.before()) || tr("automatic"); }
}
