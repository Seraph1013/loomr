import { exec, hc, home, appHome, window, shared, setShared, readTextFile, writeTextFile } from "herdr";
import { agyLost, findAgyLog, recoverAgyLog } from "./core/agylog.js";
import { bare } from "./core/herd.js";
import { tr } from "./core/i18n.js";
import { held } from "./core/hold.js";
import { onWindows } from "./desk.js";

export const PROTOCOL = 1;
export const sidecarPath = () => `${appHome()}/flockbook/bin/flockbook-modfeed`;
export const cachePath = () => `${appHome()}/flockbook/cache.json`;

export function parseAnswer(stdout) {
  const out = { header: null, end: null, error: null, lines: [] };
  for (const raw of String(stdout || "").split("\n")) {
    if (!raw.trim()) continue;
    let o; try { o = JSON.parse(raw); } catch { continue; }
    if (o.type === "header") out.header = o;
    else if (o.type === "end") out.end = o;
    else if (o.type === "error") out.error = o;
    else out.lines.push(o);
  }
  return out;
}

const ANSWER_MS = 40_000;
export async function call(cmd, args = [], timeout = 20_000) {
  const argv = [cmd, ...args, "--home", appHome()];
  let r;
  try { r = await exec(sidecarPath(), argv, { timeout }); }
  catch (e) { return { header: null, end: null, lines: [], error: { code: "no-sidecar", message: tr("The Flockbook sidecar could not start ({0}).", e) } }; }
  const a = parseAnswer(r && r.stdout);
  if (!a.header || !a.end) {
    const why = (r && (r.stderr || "").trim()) || `exit ${r ? r.code : "?"}`;
    a.error = a.error || { code: r && r.code === 127 ? "no-sidecar" : "sidecar", message: tr("The Flockbook sidecar did not answer: {0}", why) };
    return a;
  }
  if (a.header.protocol !== PROTOCOL) {
    a.error = { code: "protocol", message: tr("The sidecar speaks protocol {0}; this mod needs {1}. Update both together.", a.header.protocol, PROTOCOL) };
  }
  return a;
}

const KEY_COMMANDS = "loomr.helper.commands";
let known = null, asking = null, askedAt = 0;
async function askCommands() {
  const r = await call("version");
  if (r.error) return;
  known = new Set(r.lines.find((l) => l.type === "version")?.commands ?? []);
  if (window()?.platform === "windows" && JSON.stringify(shared(KEY_COMMANDS) ?? null) !== JSON.stringify([...known])) setShared(KEY_COMMANDS, [...known]);
}
export async function hasCommand(name) {
  if (!known) {
    const kept = window()?.platform === "windows" ? shared(KEY_COMMANDS) : null;
    if (!asking || !held(askedAt, Date.now())) { askedAt = Date.now(); const mine = asking = askCommands().finally(() => { if (asking === mine) asking = null; }); }
    if (Array.isArray(kept) && kept.length) return kept.includes(name);
    await asking;
  }
  return Boolean(known?.has(name));
}
export const forgetCommands = () => { known = null; };

const local = (terminal) => ({ terminal, home: home(), exec: ([cmd, ...args]) => (cmd === "hc" ? hc(args) : exec(cmd, args, { timeout: 5000 })) });
const recover = async (terminal) => !onWindows() && recoverAgyLog({ ...local(terminal), read: () => readTextFile(cachePath()), write: (text, was) => writeTextFile(cachePath(), text, was), clock: Date.now });
async function entryOf(terminal) { try { return JSON.parse(await readTextFile(cachePath())).entries?.[bare(terminal)] ?? null; } catch { return null; } }
async function unplaced(terminal) { const e = await entryOf(terminal); return e?.kind === "agy" && !e.path; }
async function read(terminal, ask, lost) {
  const first = await ask();
  if (!lost(first) || !(await unplaced(terminal)) || !(await recover(terminal))) return first;
  const again = await ask();
  return again.error || lost(again) ? first : again;
}
const moved = (a) => a.error?.code === "moved";
const placed = new Map();

export async function feed(terminal, cursor, pictures = false) {
  const ask = () => call("feed", ["--terminal", terminal, "--cache", cachePath(), ...(cursor ? ["--cursor", cursor] : []), ...(pictures ? ["--pictures"] : [])]);
  const first = await ask();
  if (first.error) return first;
  let a = first;
  if (agyLost(first.lines) && (await recover(terminal))) { const again = await ask(); if (!again.error && !agyLost(again.lines)) a = again; }
  const id = bare(terminal), log = a.lines.find((l) => l.type === "log"), was = placed.get(id);
  if (agyLost(a.lines)) {
    if (!was?.process) return a;
    const now = await entryOf(terminal);
    return !now || now.process === was.process ? { ...a, held: true } : a;
  }
  if (log?.agent !== "agy") placed.delete(id);
  else if (log.path !== was?.path || !was.process) placed.set(id, { path: log.path, process: (await entryOf(terminal))?.process ?? null });
  return a;
}
export const older = (terminal, before, path, pictures = false) => read(terminal, () => call("feed", ["--terminal", terminal, "--before", String(before), "--path", path, "--cache", cachePath(), ...(pictures ? ["--pictures"] : [])]), moved);
export const newer = (terminal, after, until, path, pictures = false) => read(terminal, () => call("feed", ["--terminal", terminal, "--after", String(after),
  ...(until != null ? ["--until", String(until)] : []), "--path", path, "--cache", cachePath(), ...(pictures ? ["--pictures"] : [])]), moved);
export const search = (terminal, q, before = null, path = null) => read(terminal, () => call("search", ["--terminal", terminal, "--q", String(q),
  ...(before != null ? ["--before", String(before)] : []), ...(path ? ["--path", path] : []), "--cache", cachePath()]), (a) => !a.error && (a.end?.path ?? null) === null);
export const picturesDir = () => `${appHome()}/flockbook/pictures`;
async function copied(pic) {
  const cut = Math.max(pic.file.lastIndexOf("/"), pic.file.lastIndexOf("\\")), name = pic.file.slice(cut + 1), dir = pic.file.slice(0, cut + 1), to = `${picturesDir()}/own-${pic.digest}`;
  try {
    if (window()?.platform === "windows") {
      const r = await exec("robocopy", [`${dir.replace(/\//g, "\\")}.`, to.replace(/\//g, "\\"), name, "/is", "/r:0", `/max:${COPY_MOST}`, "/njh", "/njs", "/ndl", "/nfl", "/np"], { timeout: 20_000 });
      if (r.code !== 1 && r.code !== 3) return null;
    } else {
      await exec("mkdir", ["-p", to]);
      if ((await exec("cp", [pic.file.replace(/^~/, home()), `${to}/${name}`], { timeout: 20_000 })).code !== 0) return null;
    }
  } catch { return null; }
  return { type: "picture", ok: true, path: `${to}/${name}` };
}
export async function picture(log, pic, box = null) {
  if (pic?.attached) return copied(pic);
  const a = await call("picture", ["--log", log, "--pic", JSON.stringify(pic), "--dir", picturesDir(), ...(box === "view" ? ["--view"] : box ? ["--box", `${box.w}x${box.h}`] : ["--full"])]);
  return a.error ? null : a.lines.find((l) => l.type === "picture") ?? null;
}
const COPY_MOST = 50 * 1024 * 1024;
const PICTURE_FILE = /^[a-z]:[\\/][^"<>|?*\0-\x1f]*\.(?:png|jpe?g|gif|webp|bmp)$/i;
export async function openPictureOnWindows(path, run = exec) {
  if (!PICTURE_FILE.test(String(path ?? ""))) return { why: tr("The picture could not be opened.") };
  const file = path.replace(/\//g, "\\");
  let r = null;
  try { r = await run("rundll32.exe", ["url.dll,FileProtocolHandler", file]); } catch { r = null; }
  return r && r.code === 0 ? { path: file } : { why: tr("No app opened the picture.") };
}
export async function openPicture(log, pic, run = exec, platform = window()?.platform) {
  const l = await picture(log, pic, null);
  if (platform === "windows" && l?.ok === true) return openPictureOnWindows(l.path, run);
  if (l?.ok !== true || typeof l.path !== "string" || !l.path.startsWith("/")) return { why: l?.why || tr("The picture could not be opened.") };
  let r = null;
  try { r = await run(platform === "macos" ? "open" : "xdg-open", [l.path]); } catch { r = null; }
  if (!r || r.code !== 0) return { why: platform === "macos" ? tr("No app opened the picture.") : tr("No app opened the picture (xdg-open).") };
  return { path: l.path };
}
export const status = (terminal) => call("status", ["--terminal", terminal, "--cache", cachePath()]);
export const card = (terminal, all = false, answers = null, question = null) => call("card", ["--terminal", terminal, ...(all ? ["--all"] : []),
  ...(answers ? ["--answers", JSON.stringify(answers)] : []),
  ...(question ? ["--question", JSON.stringify(question)] : []),
  "--cache", cachePath()]);
export const approve = (terminal, request, allow) => call("approve", ["--terminal", terminal, "--request", request, allow ? "--allow" : "--deny", "--cache", cachePath()]);
export const answer = (terminal, request, answers) => call("answer", ["--terminal", terminal, "--request", request, "--answers", JSON.stringify(answers), "--cache", cachePath()], ANSWER_MS);
export const installHelper = (machine, sha256) => call("helper", ["install", "--machine", machine, "--sha256", sha256, "--cache", cachePath()]);
export const removeHelper = (machine) => call("helper", ["remove", "--machine", machine, "--cache", cachePath()]);
export const updateCheck = (dismiss = null) => call("update-check", dismiss ? ["--dismiss", dismiss] : []);
export const phone = (what) => call("phone", [what]);
export const commands = (terminal) => call("commands", ["--terminal", terminal, "--cache", cachePath()]);
export const pasteImage = () => call("paste-image", ["--dir", `${appHome()}/flockbook/paste`]);
export async function send(terminal, text, files = [], seen = null) {
  const post = (path) => call("send", ["--terminal", terminal, "--text", text,
    ...files.flatMap((f) => ["--file", f]),
    ...(seen?.agent ? ["--expect-kind", seen.agent] : []), ...(path ? ["--expect-path", path] : []),
    "--cache", cachePath()]);
  const a = await post(seen?.path);
  if (!seen?.path || a.error || a.lines.find((l) => l.type === "done")?.result !== "changed" || !(await unplaced(terminal))) return a;
  const found = await findAgyLog(local(terminal));
  if (!found) return a;
  if (found.path !== seen.path) return { ...a, lines: a.lines.map((l) => (l.type === "done" ? { ...l, message: tr(NEW_CONVERSATION) } : l)) };
  return post(null);
}

export const agentChanged = (done) => done?.result === "changed" && /another agent/i.test(done?.message ?? "");
export const keysMayBeIn = (done) => agentChanged(done) && /some keys may already be in/i.test(done?.message ?? "");
export const NEW_CONVERSATION = "The agent started a new conversation; the chat now shows it. Nothing was sent.";
export const newConversation = (done) => done?.result === "changed" && /new conversation/i.test(done?.message ?? "");
export const glance = () => call("glance", ["--cache", cachePath()]);
export const summaryModels = (by) => call("summary-models", ["--by", by]);
export const summaryUsage = (since) => call("summary-usage", ["--cache", cachePath(), ...since.flatMap((s) => ["--since", String(s)])]);
export const summary = (terminal) => call("summary", ["--terminal", terminal, "--cache", cachePath()]);
export const openCheck = (path) => call("open-check", ["--path", path]);
export const resources = (terminal, since = null, chunk = null) => read(terminal, () => call("resources", ["--terminal", terminal, "--cache", cachePath(), ...(since ? ["--since", since] : []), ...(chunk ? ["--chunk", String(chunk)] : [])]), (a) => !a.error && (a.end?.cursor ?? null) === null);
