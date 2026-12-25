import { hc, home, notify, run, setShared, spaces, terminals, agents } from "herdr";
import { bare } from "./core/herd.js";
import { sameFolder } from "./core/gate.js";
import { tr } from "./core/i18n.js";
import { KEY_STARTS, isMarked, loomrBin, starts } from "./desk.js";
import { asked, showScreen } from "./state.js";

const FIND_MS = 20_000, CHECK_MS = 15_000, MARK_MS = 25_000, GONE_MS = 2500, KEEP_MS = 12 * 3600_000, SAID_LINES = 14;
const put = (list) => setShared(KEY_STARTS, list);
const change = (id, more) => put(starts().map((s) => (s.id === id ? { ...s, ...more } : s)));
export const dropStart = (id) => put(starts().filter((s) => s.id !== id));

export function startLead({ folder, agent, model = "", name = "", space = null }) {
  const argv = [loomrBin(home()), "lead", "--agent", agent, "--model", model, ...(name ? ["--name", name] : []), "--dir", folder, "--force"];
  const known = (terminals() ?? []).map((t) => bare(t.address)), at = Date.now();
  const here = spaces().find((s) => s.id === space && sameFolder(s.folder, folder)) ?? spaces().find((s) => !s.machine && sameFolder(s.folder, folder));
  put([...starts().filter((s) => at - s.at < KEEP_MS), { id: String(at), at, agent, model, name, folder, space: here?.id ?? null, known, address: null, up: false, failed: null }]);
  asked();
  if (here) { run("space.select", { id: here.id }); run("tab.new", { space: here.id, folder, argv }); }
  else run("space.new", { folder, name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, argv });
  showScreen("chat");
}

const slashed = (v) => String(v).replaceAll("\\", "/").toLowerCase();
const ofLead = (t, folder) => { const line = slashed((t.argv ?? []).join(" ")); return /loomr(?:\.exe)?['"]*,?\s+['"]*lead\b/.test(line) && line.includes(slashed(folder)); };
const lastWords = (text) => String(text ?? "").split("\n").map((l) => l.trimEnd()).filter((l) => /[\p{L}\p{N}]/u.test(l) && !/^PS .*>\s*$/.test(l)).slice(-SAID_LINES).join("\n");

async function fail(s, code) {
  let said = "";
  try { said = lastWords(JSON.parse((await hc(["read", s.address, "--json"])).stdout).text); } catch { }
  change(s.id, { failed: { code: code ?? null, said }, asked: true });
  if (!s.up) notify({ title: tr("The Lead did not start"), body: said.split("\n").at(-1) || s.agent, level: "error", timeout: 8000 });
}

const busy = new Map(), checked = (id) => Date.now() - (busy.get(id) ?? 0) < CHECK_MS;
export function watchStarts(cx) {
  for (const s of starts()) {
    if (s.failed) { if (!(terminals() ?? []).some((t) => bare(t.address) === s.address)) dropStart(s.id); continue; }
    const now = Date.now(), all = terminals() ?? [];
    if (!s.address) {
      const t = all.find((t) => !s.known.includes(bare(t.address)) && ofLead(t, s.folder));
      if (t) change(s.id, { address: bare(t.address) });
      else if (now - s.at > FIND_MS) dropStart(s.id);
      continue;
    }
    const t = all.find((t) => bare(t.address) === s.address);
    if (t && (t.state ?? "live") === "live") {
      if (!s.up && agents().some((a) => bare(a.address) === s.address)) change(s.id, { up: true });
      const marked = isMarked(s.address);
      if (marked) { if (!s.seen || s.gone) change(s.id, { seen: true, gone: null }); continue; }
      if (s.seen && !s.gone) { change(s.id, { gone: now }); continue; }
      if (checked(s.id) || (s.seen ? now - s.gone < GONE_MS : now - s.at < MARK_MS)) continue;
      busy.set(s.id, Date.now());
      cx.spawn(async (cx) => { await fail(s, null); busy.delete(s.id); cx.notify(); });
      continue;
    }
    if (checked(s.id)) continue;
    busy.set(s.id, Date.now());
    cx.spawn(async (cx) => {
      let code = t?.exit_code ?? null;
      if (!t || code === null) try { code = JSON.parse((await hc(["get", s.address, "--json"])).stdout).exit_code ?? null; } catch { }
      if (code === 0 && s.up) dropStart(s.id); else await fail(s, code);
      busy.delete(s.id); cx.notify();
    });
  }
}
