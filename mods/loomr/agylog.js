// The log of an AGY agent the Flockbook helper could not place: its `feed` answers { agent: "agy", path: null } when the
// process holds several conversations open (its subagents' too). The conversation is named by the presence lock the process
// holds, else by its open database, its command line (`--conversation`) or its open folders (findAgyLog); the helper then
// reads that log once its cache says so. It looks again by itself after 30 s, and on every `send`, and loses it again.
// Shared by sidecar.js (Herdr) and cli/orch-bridge.js (web), which bring `exec` and the cache file. No imports.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ONLY_UUID = new RegExp(`^${UUID}$`, "i");
const LOCK = new RegExp(`^n.*/\\.gemini/antigravity-cli/presence/(${UUID})\\.lock$`, "i");
const BRAIN = new RegExp(`^n.*/\\.gemini/antigravity-cli/brain/(${UUID})(/|$)`, "i");
const OPEN_DB = new RegExp(`^n.*/\\.gemini/antigravity-cli/conversations/(${UUID})\\.db(-wal|-shm)?$`, "i");

export const agyLogPath = (home, id) => `${home}/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`;

// Whether the lines of a `feed` answer say: an AGY agent, its log not found.
export const agyLost = (lines) => lines.some((l) => l?.type === "log" && l.agent === "agy" && l.path == null);

// The conversation a command line names (`--conversation=<uuid>` or `--conversation <uuid>`), else null.
export function conversationOf(argv) {
  const list = Array.isArray(argv) ? argv.map(String) : [];
  for (let i = 0; i < list.length; i++) {
    const id = list[i] === "--conversation" ? list[i + 1] : list[i].startsWith("--conversation=") ? list[i].slice("--conversation=".length) : null;
    if (id && ONLY_UUID.test(id)) return id.toLowerCase();
  }
  return null;
}

const idsOf = (lsof, re) => [...new Set(String(lsof ?? "").split("\n").map((line) => re.exec(line.trim())?.[1].toLowerCase()).filter(Boolean))];

// The conversations whose presence lock is open in `lsof -Fn` output, each once. AGY holds the lock of the conversation it
// shows, idle too (the database is closed then), and after `/new` the new one's, which the command line does not name.
export const presentConversations = (lsof) => idsOf(lsof, LOCK);
// The conversations whose `brain` folder is open, each once: subagents' too.
export const openBrains = (lsof) => idsOf(lsof, BRAIN);

// The conversations whose database is open in `lsof -Fn` output, each once. `brain/<uuid>` folders are not looked at:
// subagents leave theirs open. A -wal or -shm file counts only when no .db is listed.
export function openConversations(lsof) {
  const db = new Set(), side = new Set();
  for (const line of String(lsof ?? "").split("\n")) {
    const m = OPEN_DB.exec(line.trim());
    if (m) (m[2] ? side : db).add(m[1].toLowerCase());
  }
  return [...(db.size ? db : side)];
}

// The cache file's text with this terminal's log set. The helper trusts an entry only while `checked` (seconds) is recent
// and `process` ("<agent pid>@<terminal created_ms>") and `pids` are the terminal's, so an entry of another process is
// made anew from `hc get`; every other entry stays as it is.
export function patchCache(text, terminal, info, path, now = Date.now()) {
  let cache = null;
  try { cache = JSON.parse(text); } catch {}
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
  const fg = info.foreground ?? {}, pid = fg.pid ?? info.pid, process = `${pid}@${info.created_ms}`;
  const was = cache.entries?.[terminal];
  const entry = was?.kind === "agy" && was.process === process && Array.isArray(was.pids) ? was
    : { kind: "agy", cwd: fg.cwd ?? info.cwd, pids: [...new Set([pid, info.pid].filter(Number.isInteger))], process };
  return JSON.stringify({ ...cache, entries: { ...cache.entries, [terminal]: { ...entry, path, checked: now / 1000 } }, feeds: cache.feeds ?? {} });
}

// Where a program may be when PATH does not name it: an app started from Finder may have only /usr/bin:/bin.
const PLACES = { hc: (home) => [`${home}/.local/bin/hc`, "/opt/homebrew/bin/hc", "/usr/local/bin/hc"], lsof: () => ["/usr/sbin/lsof", "/usr/bin/lsof"] };

// The log of the conversation an AGY terminal shows, as { info, path } (`info`: its `hc get`), or null. Never a throw.
// The first of these that has a log: the presence lock, the open database, the command line, and last the open `brain`
// folders, of which only a person's conversation starts with a USER_EXPLICIT step (a subagent's starts with a SYSTEM one).
// Of several, the log written last. A terminal on another machine (`m/t7`) has its log there: null.
// `exec(argv)` resolves { code, stdout }.
const isWinPath = (p) => /^[A-Za-z]:/.test(String(p ?? "")) || String(p ?? "").includes("\\");
export async function findAgyLog({ terminal, home, exec }) {
  try {
    // Windows has no lsof/ls/head; the native sidecar handles AGY discovery itself.
    if (isWinPath(home) || terminal.includes("/")) return null;
    // `ok`: whether an answer is one; else the program is tried where it may also be.
    const out = async ([cmd, ...args], ok = () => true) => {
      for (const bin of [cmd, ...(PLACES[cmd]?.(home) ?? [])]) {
        try { const r = await exec([bin, ...args]), text = String(r?.stdout ?? ""); if (r?.code !== 127 && ok(text)) return text; } catch {}
      }
      return "";
    };
    const pidOf = (text) => { const i = JSON.parse(text); return i.foreground?.pid ?? i.pid; };
    // The logs there are, newest first: `ls` leaves out a missing one.
    const logs = async (ids) => (ids.length ? (await out(["ls", "-1t", ...ids.map((id) => agyLogPath(home, id))])).split("\n").filter((l) => l.startsWith("/")) : []);
    // Of these logs, a person's. /dev/null: `head` names the files only when there are several.
    const persons = async (paths) => {
      if (!paths.length) return [];
      const parts = (await out(["head", "-c", "400", ...paths, "/dev/null"])).split(/^==> (.*) <==$/m);
      return paths.filter((p) => /"source":\s*"([A-Z_]*)"/.exec(parts[parts.indexOf(p) + 1] ?? "")?.[1] === "USER_EXPLICIT");
    };
    const got = await out(["hc", "get", terminal, "--json"], (text) => Number.isInteger(pidOf(text)));
    if (!got) return null;
    const info = JSON.parse(got), lsof = await out(["lsof", "-nP", "-Fn", "-p", String(pidOf(got))]);
    const named = conversationOf(info.foreground?.argv) ?? conversationOf(info.argv);
    for (const ids of [presentConversations(lsof), openConversations(lsof), named ? [named] : []]) {
      const [path] = await logs(ids);
      if (path) return { info, path };
    }
    const [path] = await persons(await logs(openBrains(lsof)));
    return path ? { info, path } : null;
  } catch { return null; }
}

// Finds the log and writes it into the helper's cache. True: run the helper again (once), it reads that log now. False,
// never a throw: nothing found, or the cache could not be written.
// `read()` the cache's text or null; `write(text, was)` replaces it in one step.
export async function recoverAgyLog({ terminal, home, exec, read, write }) {
  const found = await findAgyLog({ terminal, home, exec });
  if (!found) return false;
  // The helper writes this file too: when it did between our read and our write, once more from its text.
  for (let n = 0; n < 2; n++) {
    try { const was = await read(); await write(patchCache(was, terminal, found.info, found.path), was); return true; } catch {}
  }
  return false;
}
