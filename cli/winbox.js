import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { networkInterfaces, tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import { makeJob } from "./win32.js";

const SE_LOGON = 0xc0000000, LOW_RID = 0x1000, MEDIUM_RID = 0x2000, STILL_ACTIVE = 259, WAIT_TIMEOUT = 258, WAIT_ABANDONED = 128, FOREVER = 0xffffffff;
const TOKEN_ALL = 0xf01ff, TOKEN_QUERY = 8, QUERY_LIMITED = 0x1000, UI_ALL = 0xff;
const SUSPENDED = 4, UNICODE_ENV = 0x400, EXTENDED_STARTUP = 0x80000, HANDLE_LIST = 0x20002, PERSISTENT_ACLS = 8;
const OLD_JOB = "Local\\loomr-unconfined-workers", MARKS = ["S-1-2-0", "S-1-5-15"], DENY_ONLY = 0x10, PROXY_TTL_MS = 10_000;
let lib = null;

function api() {
  if (lib) return lib;
  if (process.platform !== "win32") throw new Error("the Windows sandbox needs Windows");
  const { dlopen, ptr } = require("bun:ffi"), p = "ptr", h = "u64", d = "u32", i = "i32", f = (args, returns = i) => ({ args, returns });
  const k = dlopen("kernel32.dll", {
    GetCurrentProcess: f([], h), GetLastError: f([], d), CloseHandle: f([h]), OpenProcess: f([d, i, d], h), LocalFree: f([h], h), RtlMoveMemory: f([p, h, h], "void"), lstrlenW: f([h]),
    CreateMutexW: f([p, i, p], h), OpenJobObjectW: f([d, i, p], h), IsProcessInJob: f([h, h, p]),
    ResumeThread: f([h], d), WaitForSingleObject: f([h, d], d), GetExitCodeProcess: f([h, p]), TerminateProcess: f([h, d]), GetStdHandle: f([d], h), SetHandleInformation: f([h, d, d]), SetConsoleCtrlHandler: f([h, i]),
    InitializeProcThreadAttributeList: f([p, d, d, p]), UpdateProcThreadAttribute: f([p, d, h, p, h, p, p]), CreateProcessW: f([p, p, p, p, i, d, p, p, p, p]), GetVolumeInformationW: f([p, p, d, p, p, p, p, d]), CreateFileW: f([p, d, d, p, d, d, h], h),
  }).symbols;
  const a = dlopen("advapi32.dll", {
    OpenProcessToken: f([h, d, p]), GetTokenInformation: f([h, i, p, d, p]), SetTokenInformation: f([h, i, p, d]), IsTokenRestricted: f([h]), ConvertStringSidToSidW: f([p, p]), ConvertSidToStringSidW: f([h, p]), GetLengthSid: f([h], d),
    ConvertStringSecurityDescriptorToSecurityDescriptorW: f([p, d, p, p]), ConvertSecurityDescriptorToStringSecurityDescriptorW: f([h, d, d, p, p]), GetSecurityDescriptorDacl: f([h, p, p, p]), GetSecurityDescriptorSacl: f([h, p, p, p]),
    CreateRestrictedToken: f([h, d, d, p, d, p, d, p, p]), CreateProcessAsUserW: f([h, p, p, p, p, i, d, p, p, p, p]), GetNamedSecurityInfoW: f([p, i, d, p, p, p, p, p], d), SetNamedSecurityInfoW: f([p, i, d, p, p, h, h], d), RegGetValueW: f([h, p, p, d, p, p, p], d),
  }).symbols;
  const n = dlopen("iphlpapi.dll", { GetExtendedTcpTable: f([p, p, i, d, i, d], d) }).symbols;
  return (lib = { k, a, n, ptr });
}
const wide = (s) => Buffer.from(s + "\0", "utf16le");
const held = () => Buffer.alloc(8), at = (b) => b.readBigUInt64LE(0);
function must(ok, what) { if (!ok) throw new Error(what + " failed: Windows error " + api().k.GetLastError()); return ok; }
function textAt(address) {
  const { k, ptr } = api(), out = Buffer.alloc(k.lstrlenW(address) * 2);
  if (out.length) k.RtlMoveMemory(ptr(out), address, out.length);
  return out.toString("utf16le");
}
function sid(text) { const { a, ptr } = api(), out = held(); must(a.ConvertStringSidToSidW(ptr(wide(text)), ptr(out)), "the SID " + text); return at(out); }
function sidText(address) { const { a, k, ptr } = api(), out = held(); must(a.ConvertSidToStringSidW(address, ptr(out)), "reading a SID"); const s = textAt(at(out)); k.LocalFree(at(out)); return s; }
function descriptor(sddl) {
  const { a, ptr } = api(), sd = held(), dacl = held(), sacl = held(), flag = held();
  must(a.ConvertStringSecurityDescriptorToSecurityDescriptorW(ptr(wide(sddl)), 1, ptr(sd), null), "the descriptor " + sddl);
  a.GetSecurityDescriptorDacl(at(sd), ptr(flag), ptr(dacl), ptr(flag)); a.GetSecurityDescriptorSacl(at(sd), ptr(flag), ptr(sacl), ptr(flag));
  return { sd: at(sd), dacl: at(dacl), sacl: at(sacl) };
}
function tokenInfo(token, kind) {
  const { a, ptr } = api(), size = Buffer.alloc(4);
  a.GetTokenInformation(token, kind, null, 0, ptr(size));
  const buf = Buffer.alloc(size.readUInt32LE(0));
  must(a.GetTokenInformation(token, kind, ptr(buf), buf.length, ptr(size)), "GetTokenInformation");
  return buf;
}

export const capOf = (path) => { const b = createHash("sha256").update("loomr-box\0" + resolve(path).toLowerCase()).digest(); return "S-1-5-21-" + [0, 4, 8, 12].map((o) => b.readUInt32LE(o)).join("-"); };

const groupsOf = (token) => { const g = tokenInfo(token, 2); return Array.from({ length: g.readUInt32LE(0) }, (_, i) => ({ sid: g.readBigUInt64LE(8 + 16 * i), attributes: g.readUInt32LE(16 + 16 * i), g })); };
const isMarked = (token) => groupsOf(token).some((x) => x.attributes & DENY_ONLY && MARKS.includes(sidText(x.sid)));
function markedToken() {
  const { a, k, ptr } = api(), own = held(), out = held();
  must(a.OpenProcessToken(k.GetCurrentProcess(), TOKEN_ALL, ptr(own)), "OpenProcessToken");
  try {
    const names = groupsOf(at(own)).map((x) => sidText(x.sid)), mark = MARKS.find((s) => names.includes(s)), list = Buffer.alloc(16);
    if (!mark) throw new Error("this session has no group that can carry the mark of an unconfined worker");
    list.writeBigUInt64LE(sid(mark), 0);
    must(a.CreateRestrictedToken(at(own), 0, 1, ptr(list), 0, null, 0, null, ptr(out)), "marking the worker");
    return at(out);
  } finally { k.CloseHandle(at(own)); }
}

export const claimWorker = (cap) => claimName("loomr-worker-" + cap);
export function claimName(name) {
  const { k, ptr } = api(), mutex = k.CreateMutexW(null, 0, ptr(wide("Local\\" + name))), got = mutex ? k.WaitForSingleObject(mutex, 0) : WAIT_TIMEOUT;
  if (got === 0 || got === WAIT_ABANDONED) return true;
  if (mutex) k.CloseHandle(mutex);
  return false;
}

export function nameTaken(name) {
  const { k, ptr } = api(), mutex = k.CreateMutexW(null, 0, ptr(wide("Local\\" + name)));
  if (!mutex) return true;
  const got = k.WaitForSingleObject(mutex, 0);
  k.CloseHandle(mutex);
  return got !== 0 && got !== WAIT_ABANDONED;
}

function boxToken(cap) {
  const { a, k, ptr } = api(), own = held(), out = held();
  must(a.OpenProcessToken(k.GetCurrentProcess(), TOKEN_ALL, ptr(own)), "OpenProcessToken");
  const groups = tokenInfo(at(own), 2), user = sidText(at(tokenInfo(at(own), 1)));
  let logon = null;
  for (let i = 0; i < groups.readUInt32LE(0); i++) if (((groups.readUInt32LE(16 + 16 * i) & SE_LOGON) >>> 0) === SE_LOGON) logon = sidText(groups.readBigUInt64LE(8 + 16 * i));
  if (!logon) throw new Error("this session has no logon SID");
  const names = [cap, "S-1-5-12", "S-1-1-0", user], list = Buffer.alloc(16 * names.length);
  names.forEach((s, i) => list.writeBigUInt64LE(sid(s), 16 * i));
  must(a.CreateRestrictedToken(at(own), 0x1 | 0x4 | 0x8, 0, null, 0, null, names.length, ptr(list), ptr(out)), "CreateRestrictedToken");
  k.CloseHandle(at(own));
  const token = at(out), dacl = held(), low = sid("S-1-16-4096"), label = Buffer.alloc(16);
  dacl.writeBigUInt64LE(descriptor("D:(A;;GA;;;" + logon + ")(A;;GA;;;SY)(A;;GA;;;" + cap + ")").dacl, 0);
  must(a.SetTokenInformation(token, 6, ptr(dacl), 8), "the token's default DACL");
  label.writeBigUInt64LE(low, 0); label.writeUInt32LE(0x20, 8);
  must(a.SetTokenInformation(token, 25, ptr(label), 16 + a.GetLengthSid(low)), "the token's integrity level");
  return token;
}

const wantDacl = (cap) => "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;AU)(A;OICI;0x1301bf;;;" + cap + ")(A;OICI;RC;;;OW)S:(ML;OICI;NW;;;LW)";
export function ownedBy(path, cap) {
  const { a, k, ptr } = api(), sd = held(), text = held();
  if (a.GetNamedSecurityInfoW(ptr(wide(path)), 1, 0x14, null, null, null, null, ptr(sd)) !== 0) return false;
  try {
    must(a.ConvertSecurityDescriptorToStringSecurityDescriptorW(at(sd), 1, 0x14, ptr(text), null), "reading the ACL of " + path);
    const s = textAt(at(text)); k.LocalFree(at(text));
    return /^D:P/.test(s) && s.includes("0x1301bf;;;" + cap + ")") && s.includes(";;;OW)") && /\(ML;OICI;NW;;;LW\)/.test(s);
  } finally { k.LocalFree(at(sd)); }
}
export function ownDir(path, cap) {
  const { a, k, ptr } = api(), root = wide(parse(path).root), flags = Buffer.alloc(4), name = wide(path);
  must(k.GetVolumeInformationW(ptr(root), null, 0, null, null, ptr(flags), null, 0), "reading the volume of " + path);
  if (!(flags.readUInt32LE(0) & PERSISTENT_ACLS)) throw new Error("the volume of " + path + " keeps no ACLs (FAT or exFAT), so nothing there can be protected");
  const own = held(); must(a.OpenProcessToken(k.GetCurrentProcess(), TOKEN_QUERY, ptr(own)), "OpenProcessToken");
  const me = sidText(at(tokenInfo(at(own), 1))), open = descriptor("D:P(A;OICI;FA;;;" + me + ")(A;OICI;FA;;;SY)"), want = descriptor(wantDacl(cap));
  k.CloseHandle(at(own));
  for (const [what, d, l] of [[0x80000004, open.dacl, 0n], [0x80000014, want.dacl, want.sacl]]) { const rc = a.SetNamedSecurityInfoW(ptr(name), 1, what, null, null, d, l); if (rc !== 0) throw new Error("cannot set the ACL of " + path + ": Windows error " + rc); }
  if (!ownedBy(path, cap)) throw new Error("the ACL of " + path + " did not take");
}

const quoted = (s) => (s !== "" && !/[\s"]/.test(s) ? s : '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"');
export function commandLine(argv) {
  const cut = /(^|[\\/])cmd(\.exe)?$/i.test(argv[0]) ? argv.findIndex((a) => a.toLowerCase() === "/c") + 1 : 0;
  return cut ? [...argv.slice(0, cut).map(quoted), '"' + argv.slice(cut).join(" ") + '"'].join(" ") : argv.map(quoted).join(" ");
}
const envBlock = (env) => wide([...new Map(Object.entries(env).filter(([k, v]) => k && !k.startsWith("=") && v !== undefined).map(([k, v]) => [k.toUpperCase(), k + "=" + v]))].sort(([x], [y]) => (x < y ? -1 : 1)).map(([, v]) => v + "\0").join(""));

function rightsOf(process) {
  const { a, k, ptr } = api(), t = held();
  if (!a.OpenProcessToken(process, TOKEN_QUERY, ptr(t))) return null;
  try { const level = sidText(at(tokenInfo(at(t), 25))); return { restricted: a.IsTokenRestricted(at(t)) !== 0, marked: isMarked(at(t)), level: Number(level.slice(level.lastIndexOf("-") + 1)) }; } catch { return null; } finally { k.CloseHandle(at(t)); }
}

export function startProcess({ argv, cwd, env, cap = null, mark = false, quiet = false, waitMs = FOREVER, onStart = null }) {
  const { a, k, ptr } = api(), si = Buffer.alloc(112), pi = Buffer.alloc(24), size = held(), line = wide(commandLine(argv)), block = envBlock(env), app = wide(argv[0]), dir = wide(cwd);
  if (line.length > 65534) throw new Error("the command line is over the 32767 characters Windows takes");
  si.writeUInt32LE(112, 0); si.writeUInt32LE(0x100, 60);
  const security = Buffer.alloc(24); security.writeUInt32LE(24, 0); security.writeInt32LE(1, 16);
  const nul = quiet ? k.CreateFileW(ptr(wide("NUL")), 0xc0000000, 3, ptr(security), 3, 0, 0) : 0n, std = [-10, -11, -12].map((n) => (quiet ? nul : k.GetStdHandle(n >>> 0)));
  std.forEach((h, i) => { if (h && h !== 0xffffffffffffffffn && k.SetHandleInformation(h, 1, 1)) si.writeBigUInt64LE(BigInt(h), 80 + 8 * i); });
  const share = [...new Set([80, 88, 96].map((o) => si.readBigUInt64LE(o)).filter(Boolean))], handles = Buffer.alloc(8 * Math.max(1, share.length));
  share.forEach((h, i) => handles.writeBigUInt64LE(h, 8 * i));
  k.InitializeProcThreadAttributeList(null, 1, 0, ptr(size));
  const attrs = Buffer.alloc(Number(at(size)));
  must(k.InitializeProcThreadAttributeList(ptr(attrs), 1, 0, ptr(size)), "InitializeProcThreadAttributeList");
  if (share.length) { must(k.UpdateProcThreadAttribute(ptr(attrs), 0, HANDLE_LIST, ptr(handles), 8 * share.length, null, null), "the handle list"); si.writeBigUInt64LE(BigInt(ptr(attrs)), 104); }
  const job = makeJob({ ui: cap === null ? 0 : UI_ALL }), token = cap !== null ? boxToken(cap) : mark ? markedToken() : null, flags = SUSPENDED | UNICODE_ENV | EXTENDED_STARTUP, inherit = share.length ? 1 : 0;
  must(token === null ? k.CreateProcessW(ptr(app), ptr(line), null, null, inherit, flags, ptr(block), ptr(dir), ptr(si), ptr(pi)) : a.CreateProcessAsUserW(token, ptr(app), ptr(line), null, null, inherit, flags, ptr(block), ptr(dir), ptr(si), ptr(pi)), "starting " + argv[0]);
  const child = pi.readBigUInt64LE(0), thread = pi.readBigUInt64LE(8), code = Buffer.alloc(4);
  try {
    job.add(child);
    if (cap !== null) { const r = rightsOf(child); if (!r?.restricted || r.level !== LOW_RID || !job.has(child)) throw new Error("the started process is not confined, so it was ended before it ran"); }
    if (mark && !rightsOf(child)?.marked) throw new Error("the started process does not carry the mark of an unconfined worker, so it was ended before it ran");
  } catch (e) { k.TerminateProcess(child, 1); throw e; }
  k.ResumeThread(thread); k.CloseHandle(thread);
  onStart?.();
  if (waitMs === FOREVER) k.SetConsoleCtrlHandler(0n, 1);
  const waited = k.WaitForSingleObject(child, waitMs);
  k.GetExitCodeProcess(child, ptr(code));
  job.kill(1); job.close(); k.CloseHandle(child); if (nul) k.CloseHandle(nul); if (token !== null) k.CloseHandle(token);
  const exit = code.readUInt32LE(0);
  return waited === WAIT_TIMEOUT || (exit === STILL_ACTIVE && waited !== 0) ? null : exit;
}

const LINES = ['echo x>"%LOOMR_IN%\\probe"', 'echo x>"%LOOMR_OUT%\\probe"', 'del /f /q "%LOOMR_OUT%\\keep"', 'echo x>>"%LOOMR_OUT%\\keep"'];
export function selfTest(dir, cap) {
  const out = mkdtempSync(join(tmpdir(), "loomr-sentinel-")), keep = join(out, "keep"), mark = join(dir, "probe"), system = process.env.SystemRoot || "C:\\Windows";
  try {
    writeFileSync(keep, "k"); rmSync(mark, { force: true });
    const env = { SystemRoot: system, PATH: system + "\\System32", TEMP: dir, TMP: dir, LOOMR_IN: dir, LOOMR_OUT: out };
    startProcess({ argv: [join(system, "System32", "cmd.exe"), "/d", "/s", "/c", LINES.join("&")], cwd: dir, env, cap, quiet: true, waitMs: 15_000 });
    const wrote = existsSync(mark), fd = existsSync(keep) ? openSync(keep, "r") : null, size = fd === null ? -1 : Bun.file(keep).size;
    if (fd !== null) closeSync(fd);
    if (!wrote) throw new Error("the self-test could not write in its own directory");
    if (existsSync(join(out, "probe")) || size !== 1) throw new Error("the self-test escaped: a confined process changed a file outside its directories");
  } finally { rmSync(mark, { force: true }); rmSync(out, { recursive: true, force: true }); }
}
let works = null;
export function winboxUsable() {
  if (works !== null) return works;
  let dir = null;
  try { dir = realpathSync.native(mkdtempSync(join(tmpdir(), "loomr-selftest-"))); mkdirSync(dir, { recursive: true }); const cap = capOf(dir); ownDir(dir, cap); selfTest(dir, cap); works = true; } catch { works = false; }
  if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch {}
  return works;
}

const no = (why) => ({ ok: false, why });
export function trustOf(pid) {
  const { k } = api(), process = pid ? k.OpenProcess(QUERY_LIMITED, 0, pid) : 0n;
  if (!process) return no("cannot identify the calling process");
  try {
    const r = rightsOf(process);
    if (!r) return no("cannot read the rights of process " + pid);
    if (r.restricted || r.level < MEDIUM_RID) return no("process " + pid + " runs in a sandbox");
    if (r.marked) return no("process " + pid + " belongs to an unconfined worker");
    const { ptr } = api(), job = k.OpenJobObjectW(4, 0, ptr(wide(OLD_JOB)));
    if (job) try { const yes = Buffer.alloc(4); if (!k.IsProcessInJob(process, job, ptr(yes)) || yes.readInt32LE(0)) return no("process " + pid + " belongs to an unconfined worker"); } finally { k.CloseHandle(job); }
    return { ok: true, why: null };
  } finally { k.CloseHandle(process); }
}
let mine = null;
export const selfTrust = () => (mine ??= process.platform === "win32" ? trustOf(process.pid) : { ok: true, why: null });
export const selfConfined = () => { if (process.platform !== "win32") return false; const r = rightsOf(api().k.GetCurrentProcess()); return !r || r.restricted || r.level < MEDIUM_RID; };

function tcpRows() {
  const { n, ptr } = api(), out = [], swap = (v) => ((v & 0xff) << 8) | ((v >> 8) & 0xff);
  for (const [family, width] of [[2, 24], [23, 56]]) {
    const size = Buffer.alloc(4); let buf = Buffer.alloc(0), rc = n.GetExtendedTcpTable(null, ptr(size), 0, family, 5, 0);
    for (let i = 0; rc === 122 && i < 5; i++) { buf = Buffer.alloc(size.readUInt32LE(0) + 4096); size.writeUInt32LE(buf.length, 0); rc = n.GetExtendedTcpTable(ptr(buf), ptr(size), 0, family, 5, 0); }
    if (rc !== 0 || buf.length < 4) continue;
    for (let i = 0, o = 4; i < buf.readUInt32LE(0); i++, o += width) out.push(family === 2
      ? { state: buf.readUInt32LE(o), local: [...buf.subarray(o + 4, o + 8)].join("."), port: swap(buf.readUInt32LE(o + 8)), remote: swap(buf.readUInt32LE(o + 16)), pid: buf.readUInt32LE(o + 20) }
      : { state: buf.readUInt32LE(o + 48), local: null, port: swap(buf.readUInt32LE(o + 20)), remote: swap(buf.readUInt32LE(o + 44)), pid: buf.readUInt32LE(o + 52) });
  }
  return out;
}
function systemProxy() {
  const { a, ptr } = api(), key = "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", get = (name, kind) => { const buf = Buffer.alloc(4096), size = Buffer.alloc(4); size.writeUInt32LE(4096, 0); return a.RegGetValueW(0x80000001n, ptr(wide(key)), ptr(wide(name)), kind, null, ptr(buf), ptr(size)) === 0 ? buf.subarray(0, size.readUInt32LE(0)) : null; };
  return get("ProxyServer", 2)?.toString("utf16le").replace(/\0+$/, "") ?? "";
}
let proxies = null;
function proxyPids(rows, env) {
  if (proxies && Date.now() - proxies.at < PROXY_TTL_MS) return proxies.pids;
  const said = [...Object.entries(env).filter(([k]) => /^(https?|all)_proxy$/i.test(k)).map(([, v]) => v), systemProxy()].join(";");
  const ports = new Set([...said.matchAll(/(?:127\.0\.0\.\d+|localhost|\[::1\]):(\d+)/gi)].map((m) => Number(m[1])));
  proxies = { at: Date.now(), pids: new Set(rows.filter((r) => r.state === 2 && ports.has(r.port) && r.pid).map((r) => r.pid)) };
  return proxies.pids;
}
export function peerTrust(peer, serverPort, env = process.env) {
  if (process.platform !== "win32") return { ok: true, why: null };
  if (!peer) return no("cannot identify the calling process");
  const address = peer.address.replace(/^::ffff:/i, ""), v4 = address.includes("."), rows = tcpRows();
  const row = rows.find((r) => r.port === peer.port && r.remote === serverPort && r.pid && (r.local === null ? !v4 || r.pid !== process.pid : v4 && r.local === address));
  if (row) return proxyPids(rows, env).has(row.pid) ? no("the call came through the local proxy (process " + row.pid + "), which hides who made it") : { ...trustOf(row.pid), pid: row.pid };
  const local = /^127\./.test(address) || address === "::1" || Object.values(networkInterfaces()).flat().some((n) => n.address === address.replace(/%.*$/, ""));
  return local ? no("cannot identify the calling process") : { ok: true, why: null };
}
