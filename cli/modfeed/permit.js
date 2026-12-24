import { readdirSync, statSync } from "node:fs";
import { chains, squash } from "./ask.js";
import { readRange } from "./parsers.js";
import { PERMIT } from "../../core/asked.js";

const TAIL_BYTES = 4 * 1024 * 1024, SIDE_LOGS = 8, SIDE_MS = 24 * 3600 * 1000, COMMAND_MOST = 20_000, AFTER_MOST = 8;
const RULE = /^\u2500{10,}\s*$/, DASH = /^\u254c{10,}\s*$/, MORE = /^\s*[\u2191\u2193]\s*\d+\s+more\b|\[\u2026\s*\d+\s+lines?\]/i, GUTTER = /^\s*\u2502 ?/;
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/;
const blank = (l) => squash(l) === "", flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim(), slashed = (p) => squash(p).replaceAll("\\", "/");
const linesOf = (screen) => { const all = String(screen ?? "").split("\n").map((l) => l.replace(/\r$/, "")); while (all.length && blank(all.at(-1))) all.pop(); return all; };

function fnv(s) {
  let a = 0x811c9dc5, b = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) { a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0; b = Math.imul(b ^ s.charCodeAt(i), 0x01000197) >>> 0; }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

function sideLogs(path) {
  const dir = path.replace(/\.jsonl$/, "") + "/subagents";
  try {
    return readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => ({ path: dir + "/" + n, at: statSync(dir + "/" + n).mtimeMs }))
      .filter((f) => Date.now() - f.at < SIDE_MS).sort((a, b) => b.at - a.at).slice(0, SIDE_LOGS).map((f) => f.path);
  } catch { return []; }
}
const parsed = (text) => { try { const v = JSON.parse(text); return v && typeof v === "object" ? v : null; } catch { return null; } };
export function openCalls(kind, lines) {
  const open = new Map();
  for (const line of lines) {
    if (!/tool_use|tool_result|_call/.test(line)) continue;
    const o = parsed(line);
    if (!o) continue;
    if (kind === "claude") {
      for (const c of Array.isArray(o.message?.content) ? o.message.content : []) {
        if (c?.type === "tool_use" && c.id) open.set(c.id, { id: c.id, tool: String(c.name ?? ""), input: c.input ?? {} });
        else if (c?.type === "tool_result") open.delete(c.tool_use_id);
      }
    } else if (o.type === "response_item") {
      const p = o.payload ?? {}, id = p.call_id;
      if (!id) continue;
      if (/_output$/.test(p.type)) open.delete(id);
      else if (p.type === "function_call") open.set(id, { id, tool: String(p.name ?? ""), input: parsed(p.arguments) ?? {} });
      else if (p.type === "custom_tool_call") open.set(id, { id, tool: String(p.name ?? ""), input: { patch: String(p.input ?? "") } });
    }
  }
  return [...open.values()];
}
function callsFor(kind, path) {
  if (!path) return [];
  return [path, ...(kind === "claude" ? sideLogs(path) : [])].flatMap((p) => { try { return openCalls(kind, readRange(p, null, TAIL_BYTES).lines); } catch { return []; } });
}

function dialog(all, arrow) {
  const chain = chains(all, arrow, 1).next().value;
  if (!chain || !chain.some((h) => h.cursor)) return null;
  const after = all.slice(chain.at(-1).i + 1).filter((l) => !blank(l));
  if (!after.length || after.length > AFTER_MOST || !/esctocancel/i.test(squash(after.at(-1)))) return null;
  const labels = chain.map((h, k) => { const rest = all.slice(h.i + 1, chain[k + 1]?.i ?? all.length), stop = rest.findIndex(blank); return flat([h.rest, ...(stop < 0 ? rest : rest.slice(0, stop)).filter((l) => !MORE.test(l) && !/esctocancel/i.test(squash(l)))].join(" ")); });
  const above = all.slice(0, chain[0].i), top = above.findLastIndex((l) => RULE.test(l) || /^\s*Would you like to\b/.test(l));
  return { labels, above, seen: all.slice(Math.max(0, top)), cut: all.slice(chain[0].i).some((l) => MORE.test(l)) };
}

const body = (lines) => lines.every((l) => blank(l) || GUTTER.test(l)) ? lines.map((l) => l.replace(GUTTER, "")) : lines;
const samePath = (shown, real) => { const s = slashed(shown), r = slashed(real); return s !== "" && (s === r || (!/^(?:[a-z]:)?\//i.test(s) && !s.startsWith("..") && r.endsWith("/" + s))); };
const marked = (sign, text) => String(text ?? "").split("\n").map((l) => sign + " " + l).join("\n"), edit = (e) => marked("-", e?.old_string) + "\n" + marked("+", e?.new_string);
const SHELL = (c) => ({ says: c.command, block: [c.command] }), FILE = (path, says) => ({ says: path + "\n\n" + says, path });
const CLAUDE = {
  Bash: SHELL, PowerShell: SHELL,
  Read: (c) => ({ says: c.file_path, block: ["Read(" + c.file_path + ")"] }),
  WebFetch: (c) => ({ says: c.url + "\n\n" + (c.prompt ?? ""), block: ["url: " + c.url + "prompt: " + (c.prompt ?? "")] }),
  Write: (c) => FILE(c.file_path, c.content ?? ""), Edit: (c) => FILE(c.file_path, edit(c)),
  MultiEdit: (c) => FILE(c.file_path, (Array.isArray(c.edits) ? c.edits : []).map(edit).join("\n\n")),
};
function claudeShows(all, d, call) {
  const want = CLAUDE[call.tool]?.(call.input);
  if (!want || typeof (want.path ?? call.input.command ?? call.input.file_path ?? call.input.url) !== "string") return null;
  const close = d.above.findLastIndex((l) => DASH.test(l));
  for (let open = close - 1; open >= 0; open--) {
    if (!DASH.test(all[open])) continue;
    const rule = all.slice(0, open).findLastIndex((l) => RULE.test(l)), head = all.slice(rule + 1, open).filter((l) => !blank(l)), block = all.slice(open + 1, close);
    if (rule < 0 || !head.length) continue;
    const plain = squash(block.join("")), bare = squash(block.map((l) => l.replace(GUTTER, "")).join("")), kept = squash(body(block).join(""));
    if (want.path !== undefined ? samePath(head.slice(1).join(""), want.path) : want.block.some((b) => [plain, bare, kept].includes(squash(b)))) return { says: want.says, title: flat(head[0]) };
  }
  return null;
}
function claudePermit(all, calls) {
  const d = dialog(all, "\u276f");
  if (!d || d.labels.length < 2 || d.labels[0] !== "Yes" || !/^No\b/.test(d.labels.at(-1))) return null;
  const close = d.above.findLastIndex((l) => DASH.test(l) || RULE.test(l)), asks = squash(d.above.slice(close + 1).join(""));
  if (!/Doyouwant.*\?$/.test(asks)) return null;
  const cut = d.cut || !d.above.some((l) => RULE.test(l));
  return { labels: d.labels, seen: d.seen, cut, fits: cut ? [] : calls.map((c) => ({ call: c, ...claudeShows(all, d, c) })).filter((x) => x.says !== undefined) };
}

const RUN = "Would you like to run the following command?", EDITS = "Would you like to make the following edits?";
const patchOf = (call) => { const t = call.input.patch ?? call.input.cmd ?? call.input.command; return typeof t === "string" && /\*\*\* Begin Patch/.test(t) ? t : null; };
const patched = (t) => [...t.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1].trim());
function codexShows(above, call) {
  const all = squash(above.join("")), why = call.input.justification, cmd = call.input.cmd ?? call.input.command;
  if (typeof cmd === "string" && all.endsWith("$" + squash(cmd))) {
    let lead = all.slice(0, -squash(cmd).length - 1);
    const reason = typeof why === "string" && squash(why) ? "Reason:" + squash(why) : "";
    if (reason && lead.endsWith(reason)) lead = lead.slice(0, -reason.length);
    if (/Wouldyouliketorunthefollowingcommand\?(?:Environment:[\w.-]{1,40})?$/.test(lead)) return { asks: RUN, says: cmd, shown: "$ " + cmd, why: flat(why) };
  }
  const patch = patchOf(call), files = patch ? patched(patch) : [];
  if (files.length === 1) {
    const at = above.findLastIndex((l) => squash(l) === squash(EDITS)), to = at < 0 ? null : /^(?:Description:.*?)?Destination:(.+)$/.exec(squash(above.slice(at + 1).join("")));
    if (to && samePath(files[0], to[1].replaceAll("\\", "/"))) return { asks: EDITS, says: patch, shown: patch, why: "" };
    if (to && slashed(to[1]).endsWith("/" + slashed(files[0]).replace(/^\.\//, ""))) return { asks: EDITS, says: patch, shown: patch, why: "" };
  }
  return null;
}
function codexPermit(all, calls) {
  const d = dialog(all, "\u203a");
  if (!d || !/^Yes, proceed\b/.test(d.labels[0])) return null;
  const cut = d.cut || d.above.slice(d.above.findLastIndex((l) => /^\s*Would you like to\b/.test(l)) + 1).some((l) => MORE.test(l)) || d.labels.length < 2 || !/^No\b/.test(d.labels.at(-1));
  return { labels: d.labels, seen: d.seen, cut, fits: calls.map((c) => ({ call: c, ...codexShows(d.above, c) })).filter((x) => x.says !== undefined && !cut) };
}

const PERMITS = { claude: claudePermit, codex: codexPermit };
function unknownAsk(kind, all) {
  const d = dialog(all, "\u276f\u203a");
  return d && d.labels.length > 1 && /^(?:Yes|Allow|Approve)\b/i.test(d.labels[0]) ? { id: "permit-" + fnv(JSON.stringify([kind, d.labels, d.seen])), kind, locked: "unsure", deny: false, title: PERMIT.unsure, tool: "", command: "" } : null;
}
export function permitOn(kind, screen, calls) {
  const all = linesOf(screen), p = PERMITS[kind]?.(all, calls);
  if (!p) return unknownAsk(kind, all);
  const fit = p.fits.at(-1), same = p.fits.every((x) => x.says === fit.says), says = fit?.says.replace(/\r\n/g, "\n") ?? "";
  const locked = p.cut ? "cut" : !fit || !same || HIDDEN.test(says) || HIDDEN.test(fit.why ?? "") ? "unsure" : says.length > COMMAND_MOST ? "cut" : null;
  const id = "permit-" + fnv(JSON.stringify([kind, p.labels, locked, locked ? [p.seen, calls.map((c) => c.id)] : [fit.call.id, says]]));
  if (locked) return { id, kind, locked, deny: true, title: PERMIT[locked], tool: "", command: "" };
  if (kind === "claude") return { id, kind, locked, deny: true, title: fit.title, tool: fit.call.tool, command: says };
  const text = fit.asks + "\n" + fit.shown.replace(/\r\n/g, "\n") + (fit.why ? "\nReason: " + fit.why : "");
  return { id, kind, locked, deny: true, title: fit.asks, tool: fit.call.tool, command: says, question: { toolUseId: id, agent: "codex", delivery: "picker", state: "pending", questions: [{ id: fit.asks, header: "", text, multi: false, own: false, options: p.labels.map((label) => ({ label, detail: "", recommended: false })) }] } };
}
const BELOW_BOX = 8;
const boxed = (all, mark) => {
  const low = all.findLastIndex((l) => RULE.test(l)), high = all.slice(0, Math.max(0, low)).findLastIndex((l) => RULE.test(l));
  return high >= 0 && low - high > 1 && all.slice(low + 1).filter((l) => !blank(l)).length <= BELOW_BOX && (!mark || all[high + 1].trimStart().startsWith(mark)) ? low : -1;
};
export function takesText(kind, screen) {
  const all = linesOf(screen), foot = squash(all.slice(-3).join("")), at = kind === "codex" ? all.findLastIndex((l) => /^\s*\u203a/.test(l)) : kind === "claude" || kind === "pi" ? boxed(all, kind === "claude" ? "\u276f" : "") : all.length;
  if (at < 0 || /esctocancel|escskip|escback|entertos(?:elect|ubmit)|entertoconfirm|enterconfirm|entercontinue/i.test(foot) || dialog(all, "\u276f\u203a")) return false;
  return kind !== "codex" || (!/^\s*\u203a\s*\d+\.\s/.test(all[at]) && all.slice(at + 1).filter((l) => !blank(l)).length <= BELOW_BOX);
}
export const permitNow = (found, screen) => permitOn(found.kind, screen, PERMITS[found.kind] ? callsFor(found.kind, found.path) : []);
