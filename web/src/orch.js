// Pure helpers for the Chat tab's live-Herdr-lead mode (/api/orch/*): no framework, no DOM, so bun test imports them.
// The human word is Lead; `orch` stays in code, endpoints and stored keys, where it predates the name.
import { postByline, ROLE_NAME } from "../../mods/spec01-panel/panel.js";

export const ORCH_POLL_MS = 2000, ORCH_LIST_MS = 15000, ORCH_FEED_LIMIT = 80, PENDING_TTL_MS = 120_000;
const SHORT = { "claude-code": "claude", antigravity: "agy" };
export const orchAgent = (a) => SHORT[a] ?? (a || "?");
export const orchLabel = (o) => o.terminal + " · " + orchAgent(o.agent);
// What a human reads for each live agent of leadsOf (capsules, placeholder): a real lead is "Lead <custom name>", or
// "Lead · <engine>" while nobody named it; a plain session its explicit name, else "Session · <engine>"; "#1"/"#2" only when a
// label repeats. The raw terminal address stays in tooltips only.
export const orchKind = (o) => (o?.orch ? "Lead" : "Session");
// { terminal: "#n" } for the entries whose label repeats, shared by the capsules and the rail. Numbered by terminal id, not by
// list order: the list moves whoever is working to the front, and a number must stay with its agent.
export const repeatTags = (list, label) => {
  const same = new Map(), out = {};
  for (const o of list) { const l = label(o); same.set(l, [...(same.get(l) ?? []), o.terminal]); }
  for (const ids of same.values()) if (ids.length > 1) ids.sort().forEach((id, i) => { out[id] = "#" + (i + 1); });
  return out;
};
export const orchNames = (list = []) => {
  const own = (o) => o.custom_name || (o.name !== o.terminal && o.name);
  const base = (o) => (o.orch && o.custom_name ? orchKind(o) + " " + o.custom_name : !o.orch && own(o) ? own(o) : orchKind(o) + " · " + orchAgent(o.agent));
  const tags = repeatTags(list, (o) => (o.orch ? "Lead " + (o.custom_name || orchAgent(o.agent)) : base(o))); // as they read once bareName has run
  return Object.fromEntries(list.map((o) => [o.terminal, base(o) + (tags[o.terminal] ? " " + tags[o.terminal] : "")]));
};
// The kind every capsule shares (the header says it once, the capsules drop it), or null when Leads and sessions mix.
export const sharedKind = (list = []) => (new Set(list.map(orchKind)).size === 1 ? orchKind(list[0]) : null);
// A name without the kind the header already says.
export const bareName = (name, kind) => name.replace(kind === "Lead" ? /^Lead (· )?/ : kind ? /^Session · / : "", "");
// A thread event's author, as panel.js names it but with the lead called Lead.
export const roleName = (role) => (role === "orchestrator" ? "Lead" : ROLE_NAME[role] ?? role);
export const byline = (e) => (e.role === "orchestrator" ? postByline(e).replace(/^Orch\b/, "Lead") : postByline(e));
export const orchKey = (repo) => "loomr.orch." + repo;

// The list arrives Lead-first (leadsOf); keep the one in use (or the remembered one) while it stays live, else take the first.
export const pickOrch = (list, ...want) => want.find((w) => w && list.some((o) => o.terminal === w)) ?? list[0]?.terminal ?? null;

// The Chat tab's mode: wait for the first /api/orch/list answer, then a live Herdr lead wins over the local /api/chat/* one.
export const chatMode = (orch) => (!orch.repo ? "local" : !orch.loaded ? "loading" : orch.list.length ? "herdr" : "local");

const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
// A folded run of <loomr>/<hc> notes and tool calls: one quiet chip, its breakdown on click.
export const quietText = (q) => [q.notes && plural(q.notes, "note"), (q.tools || !q.notes) && plural(q.tools || 0, "quiet tool call")].filter(Boolean).join(" · ");
export const quietDetail = (q) => [
  q.tools ? plural(q.tools, "tool call") + " (read, edit, shell…) done without a reply" : null,
  q.notes ? plural(q.notes, "collaboration note") + " from <loomr> / <hc> (worker evidence, idle nudges)" : null,
  plural(q.count ?? 0, "folded row"),
].filter(Boolean);

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const userIds = (rows, text) => rows.filter((r) => r.k === "user" && norm(r.text) === text).map((r) => r.id);

// An optimistic send: remembered with the ids of identical user rows already in the feed, so only a new one settles it.
// With pictures (`files`: the uploads, {path, url}) the echo's text is the agent's (paths, "[Image #1]"), so any new user row settles it.
const allUserIds = (rows) => rows.filter((r) => r.k === "user").map((r) => r.id);
export const pendingOf = (rows, text, now = Date.now(), files = []) => ({ id: "local-" + now + "-" + Math.random().toString(36).slice(2, 7), text: norm(text), at: now,
  ...(files.length ? { files: files.map((f) => ({ path: f.path, url: f.url })), before: allUserIds(rows) } : { before: userIds(rows, norm(text)) }) });
export const settled = (p, rows, now = Date.now()) => now - p.at > PENDING_TTL_MS || (p.files?.length ? allUserIds(rows) : userIds(rows, p.text)).some((id) => !p.before.includes(id));
// A failed send stays (its bubble carries Retry) until it is retried or dropped; the rest leave once the feed echoes them.
export const prunePending = (pending, rows, now = Date.now()) => pending.filter((p) => p.failed || !settled(p, rows, now));
// Feed rows, then the sends the lead has not echoed yet as soft user bubbles.
export const withPending = (rows, pending) => [...rows, ...pending.map((p) => ({ id: p.id, k: "user", text: p.text, pending: true, ...(p.failed ? { failed: true, error: p.error ?? "" } : {}), ...(p.files?.length ? { pics: p.files.map((f) => ({ url: f.url, view: f.url, file: f.path, paste: true })) } : {}) }))];

// ── Pictures ── (same limits as the server's /api/orch/upload)
export const UPLOAD_MAX = 10 * 1024 * 1024, ATTACH_MAX = 10, PICS_SHOWN = 6;
export const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"];
// Why a file cannot be attached, or null.
export const attachError = (f) => (!IMAGE_MIME.includes(f?.type) ? "Only PNG, JPEG, WebP or GIF" : !(f.size > 0) ? "Empty file" : f.size > UPLOAD_MAX ? "Over 10 MB" : null);
// The pictures a row can draw: the ones the server gave a /api/orch/pic url (allowlisted).
export const picsOf = (row) => (Array.isArray(row?.pics) ? row.pics : []).filter((p) => p && typeof p.url === "string" && p.url.startsWith("/api/orch/pic?"));
// How many pictures the row has (modfeed's `images` count or its pics), for the "N images" label when none can be drawn.
export const imageCount = (row) => Math.max(Number(row?.images) || 0, Array.isArray(row?.pics) ? row.pics.length : 0);
export const imagesLabel = (n) => (n === 1 ? "1 image" : n + " images");
// A user row's text without the uploaded pictures' paths it names (they show as thumbnails instead).
const quoted = (p) => (/^[A-Za-z0-9_\/.,:@%+=~-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\''") + "'");
export const withoutPaths = (text, paths) => paths.reduce((t, p) => t.split(quoted(p)).join(" ").split(p).join(" "), String(text ?? "")).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();

// A failed or timed-out poll never replaces a conversation already on screen: with rows shown it is only a quiet "Retrying"
// status (the next poll retries by itself); with nothing shown yet the note says why the pane is empty.
export const orchStale = (orch, shown) => Boolean(orch.error && shown > 0);
export const orchNote = (orch, shown) => orch.note || (orch.error && !(shown > 0) ? "Herdr feed unavailable · " + orch.error : "");
