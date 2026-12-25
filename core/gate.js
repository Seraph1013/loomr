import { troubleOf } from "./view.js";
const TAIL = 45;
const RULES = [
  ["hooks", /hooks? (?:needs?|must have) (?:your )?(?:review|trust|approval)|review (?:the |these )?hooks|trust (?:these |all |the )?hooks/i],
  ["trust", /do you trust|trust this folder|trust the (?:files|contents|authors)|trust and continue|is this a project you created or one you trust/i],
  ["login", /select login method|sign in with|log ?in with|paste (?:the )?code here|not (?:logged|signed) in|run \/login|please (?:log|sign) in|choose (?:how|a way) to (?:sign|log) in|waiting for (?:authentication|browser)/i],
  ["setup", /choose the text style|choose your color scheme|let's get started|select (?:a |your )?theme/i],
  ["permission", /do you want to (?:proceed|allow|run|make this edit)|allow (?:this )?(?:command|tool|action|once)\b|requires? (?:your )?(?:approval|permission)|would you like to run/i],
];
const ASKS = /(?:^|\n)\s*[│|]?\s*(?:❯|›|>)\s*\S|enter (?:to )?(?:confirm|continue)|press enter|↑\/↓|esc (?:to )?(?:back|cancel)|\by\/n\b/i;

export function gateOf(screen, { reported = false } = {}) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim()), text = lines.slice(-TAIL).join("\n");
  if (!ASKS.test(text)) return null;
  for (const [kind, re] of RULES) if ((!reported || kind !== "login") && re.test(text)) return kind;
  return null;
}

export const GATE_SHORT = { trust: "Waiting for trust", login: "Waiting for sign-in", setup: "Waiting for setup", hooks: "Waiting for trust", permission: "Waiting for permission", error: "Terminal error" };
export const GATE_TITLE = { trust: "{0} is waiting for you to trust this folder", login: "{0} is waiting for you to sign in", setup: "{0} is still in its first-run setup", hooks: "{0} is asking about its hooks", permission: "{0} is asking for permission", error: "{0} stopped on an error" };
export const GATE_SAY = {
  trust: "It will not start until you answer. Open the terminal and choose there: trusting lets it read and run what is in this folder.",
  login: "Open the terminal and follow the sign-in steps there. Loomr does not see your password.",
  setup: "Open the terminal and finish the setup there.",
  hooks: "Open the terminal and answer there. Without the hooks, nothing stops this Lead from editing code.",
  permission: "Open the terminal and answer there.",
  error: "Open the terminal to read what went wrong, then ask it to go on or have the Lead dispatch it again.",
};

const AGENT_NAMES = { claude: "claude", "claude-code": "claude", codex: "codex", agy: "agy", antigravity: "agy", pi: "pi", droid: "droid", "factory-droid": "droid" };
export const agentIn = (words) => { for (const w of words) { const hit = AGENT_NAMES[String(w ?? "").replaceAll("\\", "/").split("/").pop().replace(/\.(?:exe|cmd|ps1|js)$/i, "").toLowerCase()]; if (hit) return hit; } return null; };

export function worthReading(t, wanted) {
  if (t.state !== "live") return false;
  const status = t.status ?? null;
  if (status === "blocked") return true;
  if (!wanted.has(t.address) && !(t.name && wanted.has(t.name))) return false;
  return status === null || (status === "working" && !(t.turn > 0));
}

const folderKey = (p) => String(p ?? "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
export const sameFolder = (a, b) => Boolean(folderKey(a)) && folderKey(a) === folderKey(b);

export const KEY_GUARDED = "loomr.guarded", KEY_GATES = "loomr.gates";
export const KEY_WORK = "loomr.work";
export function shareDesk({ leads, gates, threads = [], events = null } = {}, get, set, now) {
  if (!leads) return;
  const work = {}, failed = (t) => troubleOf(t, events?.get(t.thread)?.events ?? (t.latest ? [t.latest] : []))?.kind === "failed";
  for (const t of threads) if (t.terminal && !t.retired && !(work[t.terminal]?.updated > t.updated)) work[t.terminal] = { title: t.title ?? t.thread, asks: String(t.status).startsWith("BLOCKED"), ...(failed(t) ? { failed: true } : {}), ...(t.unconfined ? { unconfined: true } : {}), updated: t.updated };
  if (JSON.stringify(get(KEY_WORK) ?? {}) !== JSON.stringify(work)) set(KEY_WORK, work);
  const ids = Object.keys(leads), pick = (k) => Object.fromEntries(ids.filter((id) => leads[id][k]).map((id) => [id, leads[id][k]]));
  const next = { ids, names: pick("name"), cwds: pick("cwd"), agents: pick("agent") }, was = get(KEY_GUARDED), key = (g) => JSON.stringify([g?.ids, g?.names, g?.cwds, g?.agents]);
  if (key(was) !== key(next)) set(KEY_GUARDED, { at: now, ...next });
  if (JSON.stringify(get(KEY_GATES) ?? {}) !== JSON.stringify(gates ?? {})) set(KEY_GATES, gates ?? {});
}
