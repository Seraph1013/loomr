import { exec, checking, home } from "herdr";
import { shared, setShared, terminals, agents, spaces } from "./snap.js";
import { tabAgents } from "./state.js";
import { setting } from "./config.js";
import { KEY_GUARDED, loomrName, onWindows } from "./desk.js";
import { pureFor, orchestrators, readMarkers, repeatTags, bare, agentTitle, tabTitle, engineOf } from "./core/herd.js";
import { tr } from "./core/i18n.js";

const GUARD_SH = 'd="${FEED_FILE:+$(dirname "$FEED_FILE")}"; awk \'FNR == 1 { f = FILENAME; sub(/.*\\//, "", f) } { print f "\\t" $0 }\' "${d:-$HOME/loomr/.state}"/orchestrators/* 2>/dev/null; true';

const NO_MARKS = { at: 0, ids: [], names: {}, cwds: {} };
let reading = 0;
function readGuard(g) {
  const turn = ++reading;
  setShared(KEY_GUARDED, { ...g, at: Date.now(), ids: g?.ids ?? [], names: g?.names ?? {}, cwds: g?.cwds ?? {} });
  if (onWindows()) return Promise.resolve();
  return exec("sh", ["-c", GUARD_SH], { timeout: 3000 }).then((r) => {
    if (turn !== reading) return;
    const { ids, names, cwds } = readMarkers(r.stdout);
    setShared(KEY_GUARDED, { at: Date.now(), ids: [...ids], names, cwds });
  }, () => {});
}
function guarded() {
  const g = shared(KEY_GUARDED);
  if (!checking() && !onWindows() && (!g?.names || Date.now() - g.at > 30_000)) readGuard(g);
  return g ?? NO_MARKS;
}

const notNamed = (why) => { const most = /name must be at most (\d+) characters/.exec(why)?.[1]; return most ? tr("A Lead's name has at most {0} characters", most) : why; };
export async function renameLead(id, name) {
  let r;
  try { r = await exec(loomrName(home()), ["lead", "rename", id, "--name", name, "--json"], { timeout: 8000 }); }
  catch (e) { return String(e?.message ?? e); }
  if (r?.code !== 0) return notNamed(String(r?.stderr || r?.stdout || tr("loomr did not answer")).trim().split("\n")[0]);
  const g = shared(KEY_GUARDED) ?? NO_MARKS, { [id]: _old, ...names } = g.names ?? {};
  await readGuard({ ...g, names: name ? { ...names, [id]: name } : names });
  return null;
}

let memo = { a: null, t: null, g: null, byAddr: new Map(), agentBy: new Map(), orch: new Set(), names: {}, cwds: {} };
export function frame() {
  const a = agents() ?? [], t = terminals?.() ?? [], g = guarded();
  if (memo.a !== a || memo.t !== t || memo.g !== g) {
    const byAddr = new Map(t.map((k) => [bare(k.address), k]));
    memo = { a, t, g, byAddr, agentBy: new Map(a.map((x) => [bare(x.address), x])), orch: orchestrators(a, t, new Set(g.ids)), names: g.names ?? {}, cwds: g.cwds ?? {} };
  }
  return memo;
}
export const termOf = (address) => frame().byAddr.get(bare(address)) ?? null;
export const isOrch = (a) => Boolean(a) && frame().orch.has(bare(a.address));
export const parentOf = (a) => { const p = termOf(a?.address)?.parent; return p ? bare(p) : null; };
export const pureOn = (address) => address != null && pureFor(frame().orch.has(bare(address)), setting("orchestrator_mode"));
export const leadName = (a) => (isOrch(a) ? frame().names[bare(a.address)] ?? null : null);
const titleOpts = (a) => ({ orchestrator: isOrch(a), cwd: a ? frame().cwds[bare(a.address)] ?? null : null });
export const agentBase = (a) => leadName(a) ?? agentTitle(a, termOf(a.address), titleOpts(a));
export const leadOf = (tab, l = tabAgents(tab.id)) =>
  l.find(isOrch) ?? l.find((a) => !l.some((b) => bare(b.address) === parentOf(a))) ?? l[0] ?? null;
export const tabBase = (tab, a = leadOf(tab)) => leadName(a) ?? tabTitle(tab, a, termOf(a?.address), titleOpts(a));
let tagMemo = { f: null, s: null, tags: {} };
function leadTags() {
  const f = frame(), s = spaces();
  if (tagMemo.f === f && tagMemo.s === s) return tagMemo.tags;
  const leads = [...f.orch].map((id) => {
    const a = f.agentBy.get(id), tab = tabOf(a), label = tab && leadOf(tab) === a ? tabBase(tab, a) : agentBase(a);
    return { id, space: a.space, label: leadName(a) ? [label] : [label, engineOf(a, termOf(a.address))] };
  });
  tagMemo = { f, s, tags: repeatTags(leads) };
  return tagMemo.tags;
}
export function leadById(id) { const a = frame().agentBy.get(bare(id)); return isOrch(a) ? { name: leadName(a) ?? "", engine: engineOf(a, termOf(a.address)) } : null; }
export const leadTag = (a) => (isOrch(a) ? leadTags()[bare(a.address)] ?? null : null);
const tagged = (label, a) => { const tag = leadTag(a); return tag ? `${label} ${tag}` : label; };
export const agentLabel = (a) => tagged(agentBase(a), a);
export const tabLabelOf = (tab) => tagged(tabBase(tab), leadOf(tab));
export const tabOf = (a) => spaces().flatMap((s) => s.tabs ?? []).find((x) => x.id === a.tab) ?? null;
