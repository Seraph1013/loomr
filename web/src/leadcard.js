import { tr } from "../../core/i18n.js";
import { AGENT_CHANGED } from "../../core/herd.js";
import { sayAsked } from "../../core/asked.js";

export const isCardRow = (r) => r?.k === "question" || r?.k === "perm";
export const rowState = (r) => (r?.k === "question" ? r.question?.state : r?.k === "perm" ? r.perm?.state : null) ?? null;
export const rowRequest = (r) => (r?.k === "question" ? r.question?.toolUseId : r?.k === "perm" ? r.perm?.toolUseId : null) ?? null;
export const isPending = (r) => isCardRow(r) && rowState(r) === "pending";

export function cardWanted(rows, status) {
  if (status === "blocked") return true;
  return isPending((rows ?? []).filter(isCardRow).at(-1));
}

export function cardRowId(rows, card) {
  if (!card?.kind) return null;
  const pend = (rows ?? []).filter(isPending), kind = card.kind === "approval" ? "perm" : "question";
  return (pend.find((r) => rowRequest(r) === card.request) ?? pend.filter((r) => r.k === kind).at(-1))?.id ?? null;
}

const otherOf = (others, i) => String(others?.[i] ?? "").trim();
const itemOf = (q, picks, others, i, otherWins) => {
  const other = otherOf(others, i), p = otherWins && !q?.multi && other ? [] : [...(picks?.[i] ?? [])].sort((a, b) => a - b);
  return other ? { picks: p, other } : { picks: p };
};
export function answersFor(question, picks, others) {
  const qs = question?.questions ?? [], otherWins = question?.agent === "claude", out = [];
  for (let i = 0; i < qs.length; i++) {
    const item = itemOf(qs[i], picks, others, i, otherWins);
    if (!item.picks.length && !item.other) return null;
    out.push(item);
  }
  return out.length ? out : null;
}
export function draftFor(question, picks, others) {
  const qs = question?.questions ?? [], otherWins = question?.agent === "claude";
  if (!qs.some((_q, i) => (picks?.[i]?.length ?? 0) > 0 || otherOf(others, i))) return null;
  return qs.map((q, i) => itemOf(q, picks, others, i, otherWins));
}
export const answeredAt = (picks, others, i) => Boolean(picks?.[i]?.length || otherOf(others, i));
export function pickIn(question, picks, qi, oi) {
  const q = question?.questions?.[qi];
  if (!q || oi < 0 || oi >= (q.options ?? []).length) return picks;
  const now = new Set(q.multi ? picks?.[qi] ?? [] : []);
  if (q.multi && now.has(oi)) now.delete(oi); else now.add(oi);
  return { ...picks, [qi]: [...now].sort((a, b) => a - b) };
}

export function doneNote(out) {
  if (!out || out.sent) return "";
  const raw = typeof out.message === "string" ? out.message : "", m = sayAsked(raw, tr);
  if (out.result === "changed" && /another agent/i.test(raw)) return /some keys may already be in/i.test(raw) ? raw : AGENT_CHANGED;
  if (out.result === "changed") return m || tr("It changed on screen. Here is what it shows now.");
  if (out.result === "blocked") return m || tr("The terminal could not take this answer. Answer in the terminal.");
  return m || tr("The keys did not go out") + (out.result ? " (" + out.result + ")" : "") + ".";
}

export function questionSummary(row) {
  const q = row?.question ?? {}, answers = Array.isArray(q.answers) ? q.answers : [];
  return (q.questions ?? []).map((x, i) => ({ text: String(x?.text || x?.header || tr("Question ") + (i + 1)), answer: String(answers[i] ?? "").trim() }));
}
export function permLine(row) {
  const p = row?.perm ?? {}, title = String(row?.text || p.title || p.tool || tr("a tool")).trim(), cmd = String(p.command ?? "").trim();
  return { title, command: cmd && cmd !== title && cmd !== p.tool ? cmd : "" };
}
