import { readdirSync, statSync } from "node:fs";
import { chains, squash } from "./ask.js";
import { readRange } from "./parsers.js";
import { PERMIT } from "../../core/asked.js";

const TAIL_BYTES = 4 * 1024 * 1024, SIDE_LOGS = 8, SIDE_MS = 24 * 3600 * 1000, COMMAND_MOST = 20_000, AFTER_MOST = 8;
const RULE = /^\u2500{10,}\s*$/, DASH = /^\u254c{10,}\s*$/, MORE = /^\s*[\u2191\u2193]\s*\d+\s+more\b|\[\u2026\s*\d+\s+lines?\]/i, GUTTER = /^\s*\u2502 ?/;
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufffb]|[\u180b-\u180f]|[\ufe00-\ufe0e]|\u034f|\udb40[\udc00-\udc7f]/;
const PLAIN = /^[\t\n\x20-\x7e\u00a1-\u00ac\u00ae-\u017f\u0391-\u03a9\u03b1-\u03c9\u0410-\u044f\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u2190-\u2193\u2500-\u257f\u3000-\u3029\u3030-\u3096\u309b-\u30ff\u4e00-\u9fff\uac00-\ud7a3\uff01-\uff5e]*$/;
const ASKS = /wouldyouliketo|doyouwantto/, HEADS = /bashcommand|powershellcommand|(?:create|overwrite|edit|read)file|fetch/, LINES = /[\u2500-\u257f]{3}/;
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
  const open = new Map(), drop = (gone) => { for (const [id, c] of open) if (gone(c)) open.delete(id); };
  let turn = null;
  for (const line of lines) {
    if (!/"assistant"|tool_use|tool_result|_call|turn_aborted|task_started|task_complete/.test(line)) continue;
    const o = parsed(line);
    if (!o) continue;
    if (kind === "claude") {
      const side = o.isSidechain === true ? String(o.agentId ?? "side") : "", reply = o.type === "assistant" && o.message?.model !== "<synthetic>" ? o.message?.id ?? null : null;
      if (reply) drop((c) => c.side === side && c.reply !== null && c.reply !== reply);
      for (const c of Array.isArray(o.message?.content) ? o.message.content : []) {
        if (c?.type === "tool_use" && c.id) open.set(c.id, { id: c.id, tool: String(c.name ?? ""), input: c.input ?? {}, side, reply });
        else if (c?.type === "tool_result") open.delete(c.tool_use_id);
      }
    } else if (o.type === "event_msg") {
      const kindOf = o.payload?.type, id = o.payload?.turn_id ?? null;
      if (kindOf === "task_started") { drop((c) => id === null || c.turn !== id); turn = id; }
      else if (kindOf === "turn_aborted" || kindOf === "task_complete") drop((c) => id === null || c.turn === null || c.turn === id);
    } else if (o.type === "response_item") {
      const p = o.payload ?? {}, id = p.call_id;
      if (!id) continue;
      if (/_output$/.test(p.type)) open.delete(id);
      else if (p.type === "function_call") open.set(id, { id, tool: String(p.name ?? ""), input: parsed(p.arguments) ?? {}, turn });
      else if (p.type === "custom_tool_call") open.set(id, { id, tool: String(p.name ?? ""), input: { patch: String(p.input ?? "") }, turn });
    }
  }
  return [...open.values()];
}
const UNREAD = { id: "unread", tool: "", input: {}, unread: true };
export function callsIn(kind, { lines, start }) {
  const calls = openCalls(kind, lines);
  if (!start || !calls.length) return calls;
  const first = lines.findIndex((l) => l.includes(calls[0].id)), turn = kind === "claude" ? parsed(lines[first])?.message?.id : null;
  const before = lines.slice(0, Math.max(0, first)).some((l) => { const o = parsed(l); return kind === "claude" ? Boolean(turn && o?.type === "assistant" && o.message?.id && o.message.id !== turn) : o?.type === "turn_context" || (o?.type === "event_msg" && o.payload?.type === "task_started") || (o?.type === "response_item" && (/_output$/.test(o.payload?.type) || o.payload?.role === "user")); });
  return before ? calls : [...calls, UNREAD];
}
function callsFor(kind, path) {
  if (!path) return [];
  return [path, ...(kind === "claude" ? sideLogs(path) : [])].flatMap((p) => { try { return callsIn(kind, readRange(p, null, TAIL_BYTES)); } catch { return [UNREAD]; } });
}
const textsOf = (v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...textsOf(x)]) : []);
const letters = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
function mayPose(call) {
  const said = textsOf(call.input).join("\n").replace(/\r\n/g, "\n");
  if (call.unread || !PLAIN.test(said.normalize("NFC"))) return true;
  return [said, said.normalize("NFKD")].map(letters).some((t) => ASKS.test(t) || (LINES.test(said) && HEADS.test(t)));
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
const SHOWN = { claude: ["command", "description", "file_path", "content", "old_string", "new_string", "edits", "url", "prompt"], codex: ["cmd", "command", "patch", "justification", "yield_time_ms", "max_output_tokens"] };
const OFF = ["run_in_background", "dangerouslyDisableSandbox", "replace_all", "allow_large", "tty"], PARAM_MOST = 300, PARAMS_MOST = 12;
const paramsOf = (kind, input) => Object.entries(input).filter(([k, v]) => !SHOWN[kind].includes(k) && v !== null && v !== undefined && !(v === false && OFF.includes(k)) && !(k === "sandbox_permissions" && v === "use_default"))
  .map(([k, v]) => [k, typeof v === "string" && !/[\n\r\t]| {3}/.test(v) ? v : JSON.stringify(v)]);
const unsaid = (params) => params.length > PARAMS_MOST || params.some(([k, v]) => k.length > 60 || v.length > PARAM_MOST || HIDDEN.test(k + v));
const PARTIAL = /doesn.?tshowall|notshown|notshowing|truncated|hidden|omitted|placesnot/i;
const marked = (sign, text) => String(text ?? "").split("\n").map((l) => sign + " " + l).join("\n"), edit = (e, one) => (one !== true && e?.replace_all === true ? "[replace_all]\n" : "") + marked("-", e?.old_string) + "\n" + marked("+", e?.new_string);
const SHELL = (c) => ({ says: c.command, block: [c.command] }), FILE = (path, says) => ({ says: path + "\n\n" + says, path });
const lineSpan = (c) => (c.pages !== undefined ? " \u00b7 pages " + c.pages : c.offset !== undefined && c.limit !== undefined ? ` \u00b7 lines ${c.offset}-${c.offset + c.limit - 1}` : c.offset !== undefined ? " \u00b7 from line " + c.offset : c.limit !== undefined ? " \u00b7 lines 1-" + c.limit : "");
const linkOf = (url) => { try { return new URL(url); } catch { return null; } };
const siteOf = (url) => { const u = linkOf(url); return u && !new RegExp("^" + u.protocol + "//" + u.host.replace(/[.[\]]/g, "\\$&") + "(?:[/?#]|$)", "i").test(url) ? u.host : null; };
const CLAUDE = {
  Bash: SHELL, PowerShell: SHELL,
  Read: (c) => ({ says: c.file_path, block: ["Read(" + c.file_path + ")", "Read(" + c.file_path + lineSpan(c) + ")"] }),
  WebFetch: (c) => ({ says: c.url + "\n\n" + (c.prompt ?? ""), block: [c.url, linkOf(c.url)?.href ?? c.url].map((u) => "url: " + u + "prompt: " + (c.prompt ?? "")) }),
  Write: (c) => FILE(c.file_path, c.content ?? ""), Edit: (c) => FILE(c.file_path, edit(c, true)),
  MultiEdit: (c) => FILE(c.file_path, (Array.isArray(c.edits) ? c.edits : []).map((e) => edit(e)).join("\n\n")),
};
function showsEdit(block, call) {
  const rows = [], olds = new Set(), news = new Set(), put = (set, t) => String(t ?? "").split("\n").forEach((l) => { if (!blank(l)) set.add(squash(l)); });
  for (const l of block) {
    const m = /^\s*\d+ ([+-]?)(.*)$/.exec(l);
    if (m) rows.push({ sign: m[1], text: m[2] });
    else if (!blank(l) && !/^\s*\\ No newline at end of file\s*$/.test(l)) { if (!rows.length) return false; rows.at(-1).text += l; }
  }
  for (const e of call.tool === "Write" ? [{ new_string: call.input.content }] : Array.isArray(call.input.edits) ? call.input.edits : [call.input]) { put(olds, e?.old_string); put(news, e?.new_string); }
  const said = rows.map((x) => ({ sign: x.sign, text: squash(x.text) })).filter((x) => x.text), has = (t, not) => said.some((x) => x.text === t && x.sign !== not);
  if (!said.every((x) => (x.sign === "+" ? news.has(x.text) : x.sign === "-" ? call.tool === "Write" || olds.has(x.text) : call.tool !== "Write" || news.has(x.text)))) return false;
  return said.length > 0 && [...news].every((t) => has(t, "-")) && [...olds].every((t) => has(t, "+"));
}
function claudeShows(all, d, call) {
  const want = CLAUDE[call.tool]?.(call.input);
  if (!want || typeof (want.path ?? call.input.command ?? call.input.file_path ?? call.input.url) !== "string") return null;
  const close = d.above.findLastIndex((l) => DASH.test(l));
  for (let open = close - 1; open >= 0; open--) {
    if (!DASH.test(all[open])) continue;
    const rule = all.slice(0, open).findLastIndex((l) => RULE.test(l)), head = all.slice(rule + 1, open).filter((l) => !blank(l)), block = all.slice(open + 1, close);
    if (rule < 0 || !head.length) continue;
    const about = squash(body(head.slice(1)).join(""));
    if (want.path === undefined && typeof call.input.command === "string" && about !== squash(call.input.description) && !(blank(call.input.description) && (about === "Runshellcommand" || (call.tool === "PowerShell" && about === "RunPowerShellcommand")))) continue;
    const plain = squash(block.join("")), bare = squash(block.map((l) => l.replace(GUTTER, "")).join("")), kept = squash(body(block).join(""));
    if (want.path !== undefined ? samePath(head.slice(1).join(""), want.path) : want.block.some((b) => [plain, bare, kept].includes(squash(b)))) return { says: want.says, title: flat(head[0]), ...(want.path === undefined ? {} : { edits: showsEdit(block, call) }) };
  }
  return null;
}
function claudePermit(all, calls) {
  const d = dialog(all, "\u276f");
  if (!d || d.labels.length < 2 || d.labels[0] !== "Yes" || !/^No\b/.test(d.labels.at(-1))) return null;
  const close = d.above.findLastIndex((l) => DASH.test(l) || RULE.test(l)), asks = squash(d.above.slice(close + 1).join(""));
  if (!/Doyouwant.*\?$/.test(asks)) return null;
  const cut = d.cut || !d.above.some((l) => RULE.test(l));
  const told = squash(d.above.slice(close + 1).join("")) + squash(all.slice(-2).join("")), places = /changes:(\d+)places?/i.exec(told)?.[1];
  if (!cut && PARTIAL.test(told.replace(/Doyouwant[^]*?\?(?=[^?]*$)/, ""))) return { labels: d.labels, seen: d.seen, cut: true, fits: [], params: places ? [["places", places]] : [] };
  return { labels: d.labels, seen: d.seen, cut, fits: cut ? [] : calls.map((c) => ({ call: c, ...claudeShows(all, d, c) })).filter((x) => x.says !== undefined) };
}

const RUN = "Would you like to run the following command?", EDITS = "Would you like to make the following edits?";
const patchOf = (call) => { const t = call.input.patch ?? call.input.cmd ?? call.input.command; return typeof t === "string" && /\*\*\* Begin Patch/.test(t) ? t : null; };
const patched = (t) => [...t.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1].trim());
function codexShows(above, call) {
  const why = call.input.justification, cmd = call.input.cmd ?? call.input.command;
  if (typeof cmd === "string") {
    const ends = "$" + squash(cmd), reasons = typeof why === "string" && squash(why) ? ["Reason:" + squash(why), ""] : [""];
    for (let i = above.length - 1; i >= 0; i--) {
      if (!/^\s*Would you\b/.test(above[i])) continue;
      const region = squash(above.slice(i).join(""));
      if (region.startsWith(squash(RUN)) && reasons.some((r) => region.endsWith(r + ends) && /^(?:Environment:[\w.-]{1,40})?$/.test(region.slice(squash(RUN).length, -(r + ends).length)))) return { asks: RUN, says: cmd, shown: "$ " + cmd, why: flat(why) };
    }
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
  const told = p.fits.length > 1 && p.fits.every((x) => x.edits !== undefined) && p.fits.some((x) => x.edits) ? p.fits.filter((x) => x.edits) : p.fits;
  for (const x of told) { const site = x.call.tool === "WebFetch" ? siteOf(x.call.input.url) : null; x.params = [...(site ? [["site", site]] : []), ...paramsOf(kind, x.call.input)]; }
  const fit = told.at(-1), key = (x) => JSON.stringify([x.says, [...x.params].sort()]), same = told.every((x) => key(x) === key(fit)), says = fit?.says.replace(/\r\n/g, "\n") ?? "";
  const locked = p.cut ? "cut" : !fit || !same || (calls.length > 1 && calls.some(mayPose)) || HIDDEN.test(says) || HIDDEN.test(fit.why ?? "") || unsaid(fit.params) ? "unsure" : says.length > COMMAND_MOST ? "cut" : null;
  const id = "permit-" + fnv(JSON.stringify([kind, p.labels, locked, locked ? [p.seen, calls.map((c) => c.id)] : [fit.call.id, says, fit.params]]));
  if (locked) return { id, kind, locked, deny: true, title: PERMIT[locked], tool: "", command: "", ...(p.params?.length ? { params: p.params } : {}) };
  if (kind === "claude") return { id, kind, locked, deny: true, title: fit.title, tool: fit.call.tool, command: says, params: fit.params };
  const params = [...fit.params, ...(fit.why ? [["justification", fit.why.length > PARAM_MOST ? fit.why.slice(0, PARAM_MOST) + "\u2026" : fit.why]] : [])];
  return { id, kind, locked, deny: true, title: fit.asks, tool: fit.call.tool, command: says, params, question: { toolUseId: id, agent: "codex", delivery: "picker", state: "pending", questions: [{ id: fit.asks, header: "", text: fit.asks, command: fit.shown.replace(/\r\n/g, "\n"), params, multi: false, own: false, options: p.labels.map((label) => ({ label, detail: "", recommended: false })) }] } };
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
