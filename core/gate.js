const TAIL = 45;
const RULES = [
  ["hooks", /hooks? (?:need|needs|require)s? (?:your )?(?:review|trust|approval)|review (?:the |these )?hooks|trust (?:these |all |the )?hooks/i],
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

export const GATE_SHORT = { trust: "Waiting for trust", login: "Waiting for sign-in", setup: "Waiting for setup", hooks: "Waiting for trust", permission: "Waiting for permission" };
export const GATE_TITLE = { trust: "{0} is waiting for you to trust this folder", login: "{0} is waiting for you to sign in", setup: "{0} is still in its first-run setup", hooks: "{0} is asking about its hooks", permission: "{0} is asking for permission" };
export const GATE_SAY = {
  trust: "It will not start until you answer. Open the terminal and choose there: trusting lets it read and run what is in this folder.",
  login: "Open the terminal and follow the sign-in steps there. Loomr does not see your password.",
  setup: "Open the terminal and finish the setup there.",
  hooks: "Open the terminal and answer there. Without the hooks, nothing stops this Lead from editing code.",
  permission: "Open the terminal and answer there.",
};

const AGENT_NAMES = { claude: "claude", "claude-code": "claude", codex: "codex", agy: "agy", antigravity: "agy", pi: "pi" };
export const agentIn = (words) => { for (const w of words) { const hit = AGENT_NAMES[String(w ?? "").replaceAll("\\", "/").split("/").pop().replace(/\.(?:exe|cmd|ps1|js)$/i, "").toLowerCase()]; if (hit) return hit; } return null; };

export function worthReading(t, wanted) {
  if (t.state !== "live") return false;
  const status = t.status ?? null;
  if (status === "blocked") return true;
  if (!wanted.has(t.address) && !(t.name && wanted.has(t.name))) return false;
  return status === null || (status === "working" && !(t.turn > 0));
}
