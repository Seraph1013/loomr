import { approvesNow } from "./approval.js";

export const LIMIT_CHARS = 200, LIMITS_MOST = 10, LIMITS_CHARS = 1200;
const UNSEEN = /(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\u115f\u1160\u2800\u3164\uffa0]/u;
export const limitText = (raw) => String(raw ?? "").replace(/\s+/g, " ").trim();
export function limitProblem(text) {
  if (!text) return "a limit needs a text";
  if (text.length > LIMIT_CHARS) return "a limit is at most " + LIMIT_CHARS + " characters, this one has " + text.length + ". Say it shorter; a rule that needs more room belongs in the repo's CLAUDE.md or AGENTS.md";
  return UNSEEN.test(text) ? "a limit holds no invisible characters: the user could not see what they confirm" : null;
}
export function roomProblem(held, text) {
  const used = held.reduce((n, l) => n + l.text.length, 0), all = held.map((l) => l.id).join(", ");
  if (held.length >= LIMITS_MOST) return "this repo already has " + held.length + " limits, in force or waiting for the user, and " + LIMITS_MOST + " is the most (" + all + "). Drop one first, or move what is lasting to CLAUDE.md or AGENTS.md";
  return used + text.length > LIMITS_CHARS ? "the limits of this repo would come to " + (used + text.length) + " characters together, and " + LIMITS_CHARS + " is the most (" + all + "). Drop one first, or say this one shorter" : null;
}
export const sayUntil = (until) => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d):\d\d(?:\.\d+)?(Z|[+-]\d\d:\d\d)$/.exec(until ?? ""); return m ? m[1] + " " + m[2] + " (UTC" + (m[3] === "Z" ? "" : m[3]) + ")" : null; };

export function foldLimits(events) {
  const items = new Map(), asked = new Map();
  const enter = (e, l, state) => items.set(e.thread, { id: e.thread, repo: e.repo, root: l.root, text: l.text, until: l.until ?? null, state, asked_at: e.ts, since: state === "in_force" ? e.ts : null, dropped_at: null });
  const apply = (e, l) => {
    if (l.op === "drop") { const x = items.get(l.of); if (x?.state === "in_force") Object.assign(x, { state: "dropped", dropped_at: e.ts }); }
    else if (items.has(e.thread)) Object.assign(items.get(e.thread), { state: "in_force", since: e.ts });
    else enter(e, l, "in_force");
  };
  const close = (thread) => { asked.delete(thread); const x = items.get(thread); if (x?.state === "asked") x.state = "declined"; };
  for (const e of events) {
    const q = asked.get(e.thread);
    if (e.kind === "blocked" && e.role !== "system") {
      if (q) close(e.thread);
      if (e.limit) { asked.set(e.thread, { id: e.id, head: e.blocked_head ?? null, limit: e.limit }); if (e.limit.op === "add" && !items.has(e.thread)) enter(e, e.limit, "asked"); }
    } else if (q && e.kind === "reply" && e.role === "human" && e.approval_of === q.id && (e.approved_head ?? null) === q.head && approvesNow(e)) { asked.delete(e.thread); apply(e, q.limit); }
    else if (q && (((e.kind === "reply" || e.kind === "decision") && e.role === "human") || e.kind === "withdraw" || e.kind === "supersede")) close(e.thread);
    if (e.kind === "decision" && e.role === "human" && e.limit) apply(e, e.limit);
  }
  return [...items.values()];
}
export const over = (l, now) => l.until !== null && Date.parse(l.until) <= now;
export function limitsAt(events, root, now) {
  const mine = foldLimits(events).filter((l) => l.root === root);
  return { root, active: mine.filter((l) => l.state === "in_force" && !over(l, now)), asked: mine.filter((l) => l.state === "asked" && !over(l, now)),
    ended: mine.filter((l) => l.state === "dropped" || (l.state === "in_force" && over(l, now))) };
}

export const limitLine = (l) => "- [" + l.id + "] " + l.text + (l.until ? " \u00b7 until " + sayUntil(l.until) : "");
const LASTING = "Lasting rules live in the repo's CLAUDE.md / AGENTS.md, not here.";
export const workerLimits = ({ active }) => (active.length ? [
  "TEMPORARY LIMITS of this repo, each confirmed by the user. Stay inside every one, whatever the thread says. If the work cannot be done inside them, or the user's own words ask for what a limit forbids, raise blocked and do not choose yourself. " + LASTING,
  ...active.map(limitLine)] : []);
export const leadLimits = ({ active, asked, ended }) => (active.length || asked.length || ended.length ? [
  active.length ? "USER LIMITS in force: " + active.length + ". The user confirmed each; they bind you and every worker you launch (loomr adds them to its first prompt). " + LASTING : "USER LIMITS in force: none.",
  ...active.map(limitLine),
  ...(asked.length ? ["Waiting for the user in the Inbox and NOT in force: " + asked.map((l) => l.id).join(", ") + "."] : []),
  "This list replaces every earlier one. loomr limit prints it again."] : []);

const where = (dir) => (dir.length > 90 ? "\u2026" + dir.slice(-89) : dir);
const said = (l, dir) => "约束：" + l.text + "\n到期：" + (sayUntil(l.until) ?? "没有到期时间，直到你撤销") + "\n仓库：" + where(dir);
export const askToAdd = (l, dir) => ({ title: "加一条临时约束：" + l.text, yes: "批准", no: "不加",
  body: said(l, dir) + "\n\n批准后才生效：会带进 Lead 的简报和之后每个 worker 的首条提示。长期规矩请写进项目的 CLAUDE.md / AGENTS.md。" });
export const askToDrop = (l, dir) => ({ title: "撤销临时约束：" + l.text, yes: "批准", no: "保留", body: said(l, dir) + "\n\n批准后这条约束立刻失效，不再带给 Lead 和新的 worker。" });
export const NOT_YOUR_LIMIT = "没有改动：临时约束只能由用户本人确认或撤销，Lead 和 worker 都不能替用户做，换写法、经脚本、借用户的终端也一样。\n可以怎么做：\n- 加一条：loomr limit propose \"<约束>\" [--until <时间>]，它会进收件箱，用户点批准后生效。\n- 撤一条：loomr limit propose --drop <编号>，同样由用户点批准。\n- 用户也可以在自己的终端里执行 loomr limit add 或 loomr limit drop（不是 Lead 或 worker 的终端）。";
