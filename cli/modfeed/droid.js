import { existsSync, readFileSync } from "node:fs";

const DROID_META_TYPES = new Set(["session_start", "compaction_state", "todo_state", "agent_turn_outcome"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function str(v) {
  return typeof v === "string" ? v : undefined;
}

export function mapDroidName(base) {
  if (base === "droid" || base === "factory-droid" || base === "factory_droid" || base === "factory droid") return "droid";
  return null;
}

export function isDroidArgv(low) {
  return low.includes("/@factory-ai/") || low.includes("/factory-cli/") || low.includes("/.factory/bin/droid");
}

export function readDroidSessionMeta(jsonlPath) {
  if (!jsonlPath || typeof jsonlPath !== "string" || !/\.jsonl$/i.test(jsonlPath)) return null;
  const settingsPath = jsonlPath.replace(/\.jsonl$/i, ".settings.json");
  if (!existsSync(settingsPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (!isObj(raw)) return null;
    const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : null;
    const effort = typeof raw.reasoningEffort === "string" && raw.reasoningEffort.trim() ? raw.reasoningEffort.trim() : null;
    return { model, effort };
  } catch {
    return null;
  }
}

export function isDroidLine(o, droidMode = false) {
  if (!isObj(o)) return false;
  if ("uuid" in o) return false;
  if (typeof o.type !== "string") return false;
  if (DROID_META_TYPES.has(o.type)) return true;
  if (o.type !== "message" || !isObj(o.message)) return false;
  if (droidMode) return true;
  if (typeof o.seq === "number") return true;
  if (typeof o.message.visibility === "string" || typeof o.message.hookEventName === "string") return true;
  if (typeof o.id === "string" && /^(hook-context-|context-|repl-tool-call:|repl-tool-result:)/.test(o.id)) return true;
  if (Array.isArray(o.message.content) && o.message.content.some((b) => isObj(b) && (b.type === "tool_use" || b.type === "tool_result"))) return true;
  return false;
}

export function droidTool(name) {
  switch (name) {
    case "Execute": return "Bash";
    case "Create": return "Write";
    case "LS": return "Glob";
    case "FetchUrl": return "WebFetch";
    default: return name;
  }
}

function droidSummary(rawName, mappedName, input, summaryText) {
  if (rawName === "Execute") return str(input.command) || str(input.summary) || "Execute";
  if (rawName === "LS") return str(input.directory_path) || "LS";
  if (rawName === "FetchUrl") return str(input.url) || "FetchUrl";
  if (rawName === "Script") {
    const src = str(input.script) ?? "";
    const comment = src.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith("//") && !l.startsWith("// @"));
    return comment ? comment.replace(/^\/\/\s*/, "").slice(0, 120) : "Script";
  }
  return summaryText(mappedName, input);
}

function droidCommand(rawName, mappedName, input, commandText) {
  if (rawName === "Execute") return str(input.command) || str(input.summary) || "Execute";
  if (rawName === "LS") return str(input.directory_path) || "LS";
  if (rawName === "FetchUrl") return str(input.url) || "FetchUrl";
  if (rawName === "Script") return droidSummary(rawName, mappedName, input, commandText);
  return commandText(mappedName, input);
}

export function feedDroid(parser, o, offset, helpers) {
  const { trimText, userVisible, label, summaryText, commandText, resultTextCut, imageRefs, foundMessage, capDetail } = helpers;
  parser.droidMode = true;
  const ty = str(o.type);

  if (ty === "session_start") {
    const cw = str(o.cwd);
    if (cw) {
      parser.droidCwd = cw;
      if (!parser.cwds.includes(cw)) parser.cwds.push(cw);
    }
    return;
  }

  if (ty === "compaction_state") {
    parser.flush();
    const id = str(o.id) ?? `dr-compact-${offset ?? parser.seq++}`;
    parser.done.push({ id, kind: "status", text: "Context compacted", ts: parser.lineTs });
    return;
  }

  if (ty !== "message" || !isObj(o.message)) return;

  const msg = o.message;
  const role = str(msg.role);
  if (role !== "user" && role !== "assistant") return;

  const vis = str(msg.visibility) ?? "";
  if (msg.hookEventName || vis === "llm_only") return;

  let blocks;
  if (typeof msg.content === "string") blocks = [{ type: "text", text: msg.content }];
  else if (Array.isArray(msg.content)) blocks = msg.content.filter(isObj);
  else blocks = [];
  if (!blocks.length) return;

  const cwd = parser.lineCwd ?? parser.droidCwd ?? null;
  const idBase = str(o.id) ?? `dr${offset ?? parser.seq++}`;

  if (role === "user") {
    const pics = imageRefs(foundMessage(msg), offset);
    const firstNew = parser.done.length;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const kind = str(b.type);
      if (kind === "text") {
        if (vis === "user_only") continue;
        const t = trimText(str(b.text) ?? "");
        if (!t) continue;
        const shown = userVisible(t);
        if (shown == null) continue;
        parser.flush();
        parser.done.push({ id: `${idBase}-${i}`, kind: "user", text: shown, ts: parser.lineTs, images: [] });
      } else if (kind === "tool_result") {
        const tid = str(b.tool_use_id);
        if (!tid) continue;
        const c = parser.callById.get(tid);
        if (c) {
          c.output = resultTextCut(b.content);
          c.is_error = b.is_error === true;
          c.images = pics.filter((p) => p.call === tid);
        } else {
          parser.late++;
        }
        parser.closeCall(tid);
      }
    }
    const own = vis === "user_only" ? [] : pics.filter((p) => p.call == null);
    if (!own.length) return;
    let at = -1;
    for (let j = firstNew; j < parser.done.length; j++) if (parser.done[j].kind === "user") { at = j; break; }
    if (at >= 0) parser.done[at].images = own;
    else {
      parser.flush();
      parser.done.push({ id: `${idBase}-img`, kind: "user", text: "", ts: parser.lineTs, images: own });
    }
    return;
  }

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const kind = str(b.type);
    const bid = `${idBase}-${i}`;
    if (kind === "thinking" || kind === "redacted_thinking") continue;
    if (kind === "text") {
      if (vis === "user_only") continue;
      const t = trimText(str(b.text) ?? "");
      if (!t) continue;
      parser.flush();
      parser.done.push({ id: bid, kind: "assistant", text: t, ts: parser.lineTs, cwd });
    } else if (kind === "tool_use") {
      const rawName = str(b.name) ?? "tool";
      const name = droidTool(rawName);
      const input = isObj(b.input) ? b.input : {};
      const tid = str(b.id) ?? bid;
      if (!parser.run.length) parser.runKey = bid;
      const call = parser.newCall(tid, name);
      call.cwd = cwd;
      call.summary = droidSummary(rawName, name, input, summaryText);
      call.detail = capDetail(JSON.stringify(input));
      parser.openCall(tid, name, label(name), droidCommand(rawName, name, input, commandText), call);
    }
  }
}
