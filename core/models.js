export const VENDORS = {
  claude: { re: /^(claude[-_]|(opus|sonnet|haiku)\b)/i, pick: "a Claude model" },
  agy: { re: /^gemini[-_]/i, also: /^claude[-_]/i, pick: "a Gemini or claude-* model" },
  codex: { re: /^(gpt-|o1|o3|o4|codex)/i, pick: "an OpenAI model" },
};
export function modelOwner(agent, model) {
  if (!model || !VENDORS[agent] || VENDORS[agent].also?.test(model)) return null;
  const owner = Object.keys(VENDORS).find((a) => VENDORS[a].re.test(model));
  return owner && owner !== agent ? owner : null;
}
export const listedHere = (source) => Boolean(source) && !/^fallback:| is not on PATH$| timed out | exited | failed: | listed no model$/.test(source);
export function narrow(models, typed, most) {
  const words = String(typed ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length && !models.includes(String(typed).trim()) ? models.filter((m) => words.every((w) => m.toLowerCase().includes(w))) : models;
  return { shown: hits.slice(0, most), rest: Math.max(0, hits.length - most) };
}
export const BOXED_WORKERS = ["claude", "agy"];
export const ENGINE_NAMES = { claude: "Claude Code", codex: "Codex", agy: "Antigravity", pi: "Pi", droid: "Droid" };
