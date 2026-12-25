import { AUTO_TIERS, Exit, LEAD_ROLE, appendEvents, externalize, look, makeEvent, newEventId, setpointProblem } from "./ledger.js";
import { setpointTrigger } from "../core/contract.js";
import { oneLine } from "../core/view.js";
import { parseOwns } from "./kernel.js";
import { fitWords, wordsField } from "./words.js";
import { WORDS_MISSING } from "../core/words.js";

const PLAN_KEYS = new Set(["repo", "steps", "words"]), STEP_KEYS = new Set(["id", "title", "body", "tier", "owns", "needs", "setpoint", "words"]);
const refuse = (why) => { throw new Exit(2, "plan refused: " + why); };
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isText = (x) => typeof x === "string" && x.trim() !== "";
const isTexts = (x) => Array.isArray(x) && x.every(isText);
const onlyKeys = (o, keys, what) => { for (const k of Object.keys(o)) if (!keys.has(k)) refuse(what + " has an unknown key: " + k); };

function parseWords(words, what) {
  if (words === undefined) return null;
  if (words === false) return { none: true };
  if (!isText(words) || !words.isWellFormed() || words.includes("\0")) refuse(what + ": words is the user's own text, or false when there is none");
  fitWords([words]);
  return { text: words };
}
function parseStep(step, at) {
  if (!isObject(step)) refuse("step " + at + " is not an object");
  if (!isText(step.id)) refuse("step " + at + " needs a non-empty id");
  const { id, title, body = null, tier = "L0", owns = [], needs = [], setpoint = null } = step, what = "step " + id;
  onlyKeys(step, STEP_KEYS, what);
  if (!isText(title)) refuse(what + " needs a non-empty title");
  if (body !== null && typeof body !== "string") refuse(what + ": body must be a string");
  if (!AUTO_TIERS.includes(tier)) refuse(what + ": tier must be " + AUTO_TIERS.join("|"));
  if (!isTexts(owns)) refuse(what + ": owns must be an array of paths");
  if (!isTexts(needs)) refuse(what + ": needs must be an array of step ids or threads");
  if (setpoint !== null && setpointProblem(setpoint)) refuse(what + ": " + setpointProblem(setpoint));
  const paths = parseOwns({ owns });
  if (tier !== "L2" && !paths.length) refuse(what + " is " + tier + " and must declare owns, or the kernel would refuse every change");
  return { id, title, body, tier, owns: paths, needs: [...new Set(needs)], setpoint: setpoint?.trim() ?? null, words: parseWords(step.words, what) };
}

function inOrder(steps) {
  const left = new Map(steps.map((s) => [s.id, s])), out = [], waits = (s) => s.needs.find((id) => left.has(id));
  while (left.size) {
    const next = [...left.values()].find((s) => waits(s) === undefined);
    if (!next) {
      const path = [];
      let id = left.keys().next().value;
      for (; !path.includes(id); id = waits(left.get(id))) path.push(id);
      refuse("needs form a cycle: " + [...path.slice(path.indexOf(id)), id].join(" -> "));
    }
    left.delete(next.id); out.push(next);
  }
  return out;
}

export function parsePlan(text, repoFlag = null) {
  let plan;
  try { plan = JSON.parse(text); } catch (e) { refuse("not valid JSON: " + e.message); }
  if (!isObject(plan)) refuse("it must be an object with repo and steps");
  onlyKeys(plan, PLAN_KEYS, "the plan");
  const repo = repoFlag ?? plan.repo;
  if (!isText(repo)) refuse("it names no repo: set repo, or pass --repo");
  if (!Array.isArray(plan.steps) || !plan.steps.length) refuse("steps must be a non-empty array");
  const all = parseWords(plan.words, "the plan"), steps = plan.steps.map((s, i) => parseStep(s, i + 1)).map((s) => ({ ...s, words: s.words ?? all })), seen = new Set();
  for (const { id } of steps) { if (seen.has(id)) refuse("duplicate step id: " + id); seen.add(id); }
  return { repo, steps: inOrder(steps) };
}

function bind(steps, feed, idFor) {
  const known = (id) => feed.thread(id) !== null, taken = new Set(), threads = new Map();
  for (const s of steps) { const id = idFor(s, (x) => taken.has(x) || known(x)); taken.add(id); threads.set(s.id, id); }
  const refer = (s, ref) => {
    if (threads.has(ref) && known(ref)) refuse("step " + s.id + " needs " + ref + ", which is both a step and an existing thread: rename the step");
    return threads.get(ref) ?? (known(ref) ? ref : refuse("step " + s.id + " needs " + ref + ", which is neither a step of the plan nor an existing thread"));
  };
  return steps.map((s) => ({ alias: s.id, thread: threads.get(s.id), tier: s.tier, needs: s.needs.map((ref) => refer(s, ref)), owns: s.owns }));
}
const freshId = (now) => (_, taken) => { for (let at = now; ; at++) { const id = "t" + newEventId(at).slice(1, 11); if (!taken(id)) return id; } };

export async function applyPlan({ text, repo: repoFlag = null, file, author, terminal = null, now = Date.now(), dryRun = false, contractOf = async () => null }) {
  const { repo, steps } = parsePlan(text, repoFlag), bare = steps.filter((s) => s.setpoint === null);
  const contract = bare.length ? await contractOf(repo) : null, held = bare.map((s) => [s.id, setpointTrigger(contract, s)]).filter(([, why]) => why);
  if (held.length) refuse(held.map(([id, why]) => "no setpoint on step " + id + ": " + why).join("; ") + " (the .loomr/contract.json of " + repo + "). Give each its setpoint: what must hold live");
  if (dryRun) return { ok: true, repo, dryRun: true, planned: look(file, (feed) => bind(steps, feed, (s) => "<" + s.id + ">")) };
  let created;
  appendEvents(file, (feed) => {
    created = bind(steps, feed, freshId(now));
    return steps.map(({ title, body, tier, owns, setpoint, words }, i) => makeEvent({
      author, terminal, kind: "intent", role: LEAD_ROLE, thread: created[i].thread, repo, title, needs: created[i].needs, tier, owns: owns.length ? owns : null, setpoint, words: wordsField(feed, words), ...externalize(feed, { body }),
    }, now));
  });
  return { ok: true, repo, created, ...(steps.some((s) => !s.words) ? { note: WORDS_MISSING.replace("--words-file <path>, or --words - on stdin", "\"words\" on the plan or a step").replace("pass --no-words", "set \"words\": false") } : {}) };
}

export function formatApply({ repo, dryRun, planned, created, note = null }) {
  const rows = planned ?? created, count = rows.length + (rows.length === 1 ? " step" : " steps");
  return [
    dryRun ? "would apply " + count + " to " + repo + " (dry run, nothing written)" : "applied " + count + " to " + repo,
    ...rows.map((r, i) => "  " + [i + 1 + ".", oneLine(r.alias), ...(dryRun ? [] : [r.thread]), r.tier, r.needs.length && "needs:" + r.needs.join(","), r.owns.length && "owns:" + r.owns.join(",")].filter(Boolean).join(" ")),
    ...(note ? [note] : []),
  ].join("\n") + "\n";
}
