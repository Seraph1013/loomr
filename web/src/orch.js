import { tr } from "../../core/i18n.js";
import { postByline, ROLE_NAME } from "../../core/view.js";
import { quoted } from "../../core/herd.js";

export const ORCH_POLL_MS = 2000, ORCH_LIST_MS = 15000, ORCH_FEED_LIMIT = 80, PENDING_TTL_MS = 120_000;
const SHORT = { "claude-code": "claude", antigravity: "agy" };
export const orchAgent = (a) => SHORT[a] ?? (a || "?");
export const orchLabel = (o) => o.terminal + " · " + orchAgent(o.agent);
export const orchKind = (o) => (o?.orch ? tr("Lead") : tr("Session"));
export const repeatTags = (list, label) => {
  const same = new Map(), out = {};
  for (const o of list) { const l = label(o); same.set(l, [...(same.get(l) ?? []), o.terminal]); }
  for (const ids of same.values()) if (ids.length > 1) ids.sort().forEach((id, i) => { out[id] = "#" + (i + 1); });
  return out;
};
export const orchNames = (list = []) => {
  const own = (o) => o.custom_name || (o.name !== o.terminal && o.name);
  const base = (o) => (o.orch && o.custom_name ? orchKind(o) + " " + o.custom_name : !o.orch && own(o) ? own(o) : orchKind(o) + " · " + orchAgent(o.agent));
  const tags = repeatTags(list, (o) => (o.orch ? tr("Lead ") + (o.custom_name || orchAgent(o.agent)) : base(o)));
  return Object.fromEntries(list.map((o) => [o.terminal, base(o) + (tags[o.terminal] ? " " + tags[o.terminal] : "")]));
};
export const sharedKind = (list = []) => (new Set(list.map(orchKind)).size === 1 ? orchKind(list[0]) : null);
export const bareName = (name, kind) => name.replace(kind === "Lead" ? /^Lead (· )?/ : kind ? /^Session · / : "", "");
export const roleName = (role) => ROLE_NAME[role] ?? role;
export { postByline as byline };
export const orchKey = (repo) => "loomr.orch." + repo;

export const pickOrch = (list, ...want) => want.find((w) => w && list.some((o) => o.terminal === w)) ?? list[0]?.terminal ?? null;

export const chatMode = (orch) => (!orch.repo ? "local" : !orch.loaded ? "loading" : orch.list.length ? "herdr" : "local");

const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
export const quietText = (q) => [q.notes && plural(q.notes, tr("note")), (q.tools || !q.notes) && plural(q.tools || 0, tr("quiet tool call"))].filter(Boolean).join(" · ");
export const quietDetail = (q) => [
  q.tools ? plural(q.tools, "tool call") + tr(" (read, edit, shell…) done without a reply") : null,
  q.notes ? plural(q.notes, tr("collaboration note")) + tr(" from <loomr> / <hc> (worker evidence, idle nudges)") : null,
  plural(q.count ?? 0, tr("folded row")),
].filter(Boolean);

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const keepLines = (s) => String(s ?? "").replace(/\r\n?/g, "\n").trim();
const normLines = (s) => keepLines(s).split("\n").map(norm).filter(Boolean).join("\n");
const lineBounded = (s) => "\n" + s + "\n";

export const splitDeltaDigest = (text) => {
  const s = String(text ?? ""), m = /^\[since last turn: ([^\n]*)\]\n/.exec(s);
  return m ? { digestLine: m[0].slice(0, -1), items: m[1].split(" · "), body: s.slice(m[0].length) } : { digestLine: null, items: [], body: s };
};
const userIds = (rows, text) => {
  const flat = norm(text), lines = normLines(text), needle = lines ? lineBounded(lines) : "";
  return rows.filter((r) => {
    if (r.k !== "user") return false;
    const body = splitDeltaDigest(r.text).body;
    return norm(body) === flat || (Boolean(needle) && lineBounded(normLines(body)).includes(needle));
  }).map((r) => r.id);
};

const allUserIds = (rows) => rows.filter((r) => r.k === "user").map((r) => r.id);
export const pendingOf = (rows, text, now = Date.now(), files = []) => {
  const kept = keepLines(text);
  return { id: "local-" + now + "-" + Math.random().toString(36).slice(2, 7), text: kept, at: now,
    ...(files.length ? { files: files.map((f) => ({ path: f.path, url: f.url })), before: allUserIds(rows) } : { before: userIds(rows, kept) }) };
};
export const settled = (p, rows) => (p.files?.length ? allUserIds(rows) : userIds(rows, p.text)).some((id) => !p.before.includes(id));
export const NO_ECHO = tr("No echo in the agent's chat after ") + PENDING_TTL_MS / 60_000 + tr(" min. Look at its terminal before you retry");
export const prunePending = (pending, rows, now = Date.now()) => {
  let changed = false;
  const out = [];
  for (const p of pending) {
    if ((!p.failed || p.unconfirmed) && settled(p, rows)) { changed = true; continue; }
    if (!p.failed && now - p.at > PENDING_TTL_MS) { changed = true; out.push({ ...p, failed: true, unconfirmed: true, error: NO_ECHO }); continue; }
    out.push(p);
  }
  return changed ? out : pending;
};
export const withPending = (rows, pending) => [...rows, ...pending.map((p) => ({ id: p.id, k: "user", text: p.text, pending: true, ...(p.synced?.length ? { synced: p.synced } : {}), ...(p.failed ? { failed: true, error: p.error ?? "", ...(p.unconfirmed ? { unconfirmed: true } : {}) } : {}), ...(p.files?.length ? { pics: p.files.map((f) => ({ url: f.url, view: f.url, file: f.path, paste: true })) } : {}) }))];

export const composing = (e) => Boolean(e?.isComposing || e?.keyCode === 229);

export const UPLOAD_MAX = 10 * 1024 * 1024, ATTACH_MAX = 10, PICS_SHOWN = 6;
export const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const attachError = (f) => (!IMAGE_MIME.includes(f?.type) ? tr("Only PNG, JPEG, WebP or GIF") : !(f.size > 0) ? tr("Empty file") : f.size > UPLOAD_MAX ? tr("Over 10 MB") : null);
export const picsOf = (row) => (Array.isArray(row?.pics) ? row.pics : []).filter((p) => p && typeof p.url === "string" && p.url.startsWith("/api/orch/pic?"));
export const imageCount = (row) => Math.max(Number(row?.images) || 0, Array.isArray(row?.pics) ? row.pics.length : 0);
export const imagesLabel = (n) => (n === 1 ? tr("1 image") : n + " images");
export const withoutPaths = (text, paths) => paths.reduce((t, p) => t.split(quoted(p)).join(" ").split(p).join(" "), String(text ?? "")).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();

export const orchStale = (orch, shown) => Boolean(orch.error && shown > 0);
export const orchNote = (orch, shown) => orch.note || (orch.error && !(shown > 0) ? tr("Herdr feed unavailable · ") + orch.error : "");
