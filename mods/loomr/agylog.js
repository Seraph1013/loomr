// The log of an AGY agent the Flockbook helper could not place: its `feed` answers { agent: "agy", path: null } when the
// process holds several conversations open (its subagents' too). The conversation is named by the process itself
// (`--conversation`) or by its open database; the helper then reads that log once its cache says so.
// Shared by sidecar.js (Herdr) and cli/orch-bridge.js (web), which bring `exec` and the cache file. No imports.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ONLY_UUID = new RegExp(`^${UUID}$`, "i");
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

// Finds the log and writes it into the helper's cache. True: run `feed` again (once), it reads that log now. False, never
// a throw: nothing found, or the cache could not be written. A terminal on another machine (`m/t7`) has its log there.
// `exec(argv)` resolves { stdout }; `read()` the cache's text or null; `write(text, was)` replaces it in one step.
export async function recoverAgyLog({ terminal, home, exec, read, write }) {
  try {
    if (terminal.includes("/")) return false;
    const out = async (argv) => { try { return String((await exec(argv))?.stdout ?? ""); } catch { return ""; } };
    // The logs there are, newest first: `ls` leaves out a missing one.
    const logs = async (ids) => (ids.length ? (await out(["ls", "-1t", ...ids.map((id) => agyLogPath(home, id))])).split("\n").filter((l) => l.startsWith("/")) : []);
    const info = JSON.parse(await out(["hc", "get", terminal, "--json"])), pid = info.foreground?.pid ?? info.pid;
    if (!Number.isInteger(pid)) return false;
    const named = conversationOf(info.foreground?.argv) ?? conversationOf(info.argv);
    const path = (named && (await logs([named]))[0]) || (await logs(openConversations(await out(["lsof", "-nP", "-Fn", "-p", String(pid)]))))[0];
    if (!path) return false;
    // The helper writes this file too: when it did between our read and our write, once more from its text.
    for (let n = 0; n < 2; n++) {
      const was = await read();
      try { await write(patchCache(was, terminal, info, path), was); return true; } catch {}
    }
  } catch {}
  return false;
}
