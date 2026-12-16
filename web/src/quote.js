// Pure helpers for Chat's inline Quote: a minimal anchor that points at a message (never the message pasted back).
// No framework, no DOM, so bun test imports them.
export const ANCHOR_MAX = 40, SELECTED_MAX = 60;
const WORD = /[A-Za-z0-9_]/;

// At most `max` characters (code points); longer text is cut to max-1 and ends with "…", backing off to a space when the cut
// would split an English word (never more than a third of the room).
export function truncate(text, max = ANCHOR_MAX) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim(), cs = Array.from(s);
  if (cs.length <= max) return s;
  let cut = Math.max(1, max - 1);
  if (WORD.test(cs[cut - 1]) && WORD.test(cs[cut] ?? "")) {
    const sp = cs.lastIndexOf(" ", cut - 1);
    if (sp > 0 && sp >= cut - Math.ceil(max / 3)) cut = sp;
  }
  return cs.slice(0, cut).join("").replace(/[\s,，、;；:：-]+$/, "") + "…";
}

// One line without its Markdown: heading, quote, list and task markers, emphasis, inline code, links and images.
const plain = (line) => line
  .replace(/^\s*(?:>\s*)+/, "")
  .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  .replace(/`+/g, "")
  .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
  .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?=$|[^\w*])/g, "$1$2")
  .replace(/^[#>*_\-\s]+/, "")
  .replace(/\s+/g, " ")
  .trim();

// The message's first meaningful line, cut at its first sentence end, at most `max` characters: just enough to say which one.
export function extractAnchor(text, max = ANCHOR_MAX) {
  let fence = false;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence || /^\s*([-*_])(\s*\1){2,}\s*$/.test(raw) || /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(raw)) continue;
    const line = plain(raw.replace(/^\s*\|/, "").replace(/\|\s*$/, ""));
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    const m = line.match(/^(.+?)(?:[。！？!?]|\.(?=\s|$))/u);
    return truncate(m && /[\p{L}\p{N}]/u.test(m[1]) ? m[1] : line, max);
  }
  return "";
}

// "HH:MM" in local time for an epoch (ms, or seconds when small) or an ISO string; "" when it is no real time.
export function hhmm(ts) {
  if (ts == null || ts === "") return "";
  const ms = typeof ts === "number" ? (ts < 1e11 ? ts * 1000 : ts) : Date.parse(ts);
  if (!Number.isFinite(ms) || ms < 946684800000) return "";
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

const inner = (s) => String(s ?? "").replace(/"/g, "'");
// What a quoted send says: a selection as Re: "<phrase>", a whole message as Re [HH:MM] "<anchor>", then " — <text>".
export function formatQuotePayload({ anchor, ts, selected } = {}, userText = "") {
  const t = String(userText ?? "").trim(), time = selected ? "" : hhmm(ts);
  const head = selected ? `Re: "${inner(truncate(anchor, SELECTED_MAX))}"` : `Re${time ? " [" + time + "]" : ""} "${inner(truncate(anchor, ANCHOR_MAX))}"`;
  return t ? head + " — " + t : head;
}

// A whole message as a quote (its text's anchor, else "N images"); null when there is nothing to point at.
export function messageQuote(text, ts, images = 0) {
  const anchor = extractAnchor(text) || (images > 0 ? (images === 1 ? "1 张图片" : images + " 张图片") : "");
  return anchor ? { anchor, ts: ts ?? null, selected: false } : null;
}
// A highlighted phrase as a quote (at most 60 characters); null for an empty selection.
export function selectionQuote(text) {
  const anchor = truncate(text, SELECTED_MAX);
  return anchor ? { anchor, ts: null, selected: true } : null;
}
