const LIMIT_KILL_ON_CLOSE = 0x2000, EXTENDED_LIMITS = 9, PROCESS_IDS = 3, QUERY = 0x1000, TERMINATE = 0x1, SYNC = 0x100000;
let libs = null, job = null;

function api() {
  if (libs) return libs;
  const { dlopen, ptr } = require("bun:ffi");
  const k = dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
    GetCurrentProcess: { args: [], returns: "u64" },
    GetExitCodeProcess: { args: ["u64", "ptr"], returns: "i32" },
    TerminateProcess: { args: ["u64", "u32"], returns: "i32" },
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: "u64" },
    AssignProcessToJobObject: { args: ["u64", "u64"], returns: "i32" },
    SetInformationJobObject: { args: ["u64", "i32", "ptr", "u32"], returns: "i32" },
    QueryInformationJobObject: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
    GetShortPathNameW: { args: ["ptr", "ptr", "u32"], returns: "u32" },
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "u64"], returns: "u64" },
    ReadFile: { args: ["u64", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    LockFileEx: { args: ["u64", "u32", "u32", "u32", "u32", "ptr"], returns: "i32" },
    GetLastError: { args: [], returns: "u32" },
  }).symbols;
  const n = dlopen("ntdll.dll", {
    NtQueryInformationProcess: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
    NtQueryInformationFile: { args: ["u64", "ptr", "ptr", "u32", "i32"], returns: "i32" },
    NtQuerySystemInformation: { args: ["i32", "ptr", "u32", "ptr"], returns: "i32" },
  }).symbols;
  return (libs = { k, n, ptr });
}
const opened = (pid, access, use) => {
  const { k } = api(), h = k.OpenProcess(access, 0, pid);
  if (!h) return null;
  try { return use(h); } finally { k.CloseHandle(h); }
};

export function shortPath(path) {
  const { k, ptr } = api(), from = Buffer.from(path.replaceAll("/", "\\") + "\0", "utf16le"), to = Buffer.alloc(2048), n = k.GetShortPathNameW(ptr(from), ptr(to), 1024);
  return n > 0 && n < 1024 ? to.toString("utf16le", 0, n * 2) : null;
}

export function exitReader(pid) {
  const { k, ptr } = api(), h = k.OpenProcess(QUERY | SYNC, 0, pid);
  if (!h) return null;
  return () => {
    const code = new Uint32Array(1), ok = k.GetExitCodeProcess(h, ptr(code));
    k.CloseHandle(h);
    return ok ? code[0] : null;
  };
}

function limit(flags) {
  const { k, ptr } = api(), info = Buffer.alloc(144);
  info.writeUInt32LE(flags, 16);
  return k.SetInformationJobObject(job, EXTENDED_LIMITS, ptr(info), info.length);
}
function members() {
  const { k, ptr } = api(), list = Buffer.alloc(8 + 8 * 4096);
  if (!k.QueryInformationJobObject(job, PROCESS_IDS, ptr(list), list.length, null)) return [];
  return Array.from({ length: list.readUInt32LE(4) }, (_, i) => Number(list.readBigUInt64LE(8 + 8 * i)));
}
export function holdTree() {
  const { k } = api();
  if (!job) {
    const made = k.CreateJobObjectW(null, null);
    if (!made || !k.AssignProcessToJobObject(made, k.GetCurrentProcess())) { if (made) k.CloseHandle(made); return null; }
    job = made;
  }
  if (!limit(LIMIT_KILL_ON_CLOSE)) return null;
  const before = new Set([...members(), process.pid]);
  const kill = () => {
    for (let i = 0; i < 100; i++) {
      const left = members().filter((pid) => !before.has(pid));
      if (!left.length) return;
      for (const pid of left) opened(pid, TERMINATE, (h) => k.TerminateProcess(h, 1));
      Bun.sleepSync(10);
    }
  };
  return { kill, release: () => limit(0) };
}

export function processInfo(pid) {
  const { n, ptr } = api();
  return opened(pid, QUERY, (h) => {
    const basic = Buffer.alloc(48), line = Buffer.alloc(66000);
    if (n.NtQueryInformationProcess(h, 0, ptr(basic), basic.length, null) !== 0) return null;
    const said = n.NtQueryInformationProcess(h, 60, ptr(line), line.length, null) === 0 ? line.toString("utf16le", 16, 16 + line.readUInt16LE(0)) : "";
    return { parent: Number(basic.readBigUInt64LE(40)), command: said };
  });
}

const NO_HANDLE = 0xffffffffffffffffn, SHARE_ALL = 7, OPEN_EXISTING = 3, OPEN_ALWAYS = 4, READ_ATTRIBUTES = 0x80, GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000;
const LOCK_VIOLATION = 33, FILE_PROCESS_IDS = 47, ALL_PROCESSES = 5, TOO_SHORT = -1073741820;

function openFile(path, access, how, use) {
  const { k, ptr } = api(), h = k.CreateFileW(ptr(Buffer.from(path.replaceAll("/", "\\") + "\0", "utf16le")), access, SHARE_ALL, null, how, 0, 0n);
  if (h === NO_HANDLE) return null;
  let kept = false;
  try { return use(h, () => { kept = true; }); } finally { if (!kept) k.CloseHandle(h); }
}

export const fileLocked = (path) => openFile(path, GENERIC_READ, OPEN_EXISTING, (h) => {
  const { k, ptr } = api();
  return !k.ReadFile(h, ptr(Buffer.alloc(8)), 1, ptr(Buffer.alloc(4)), null) && k.GetLastError() === LOCK_VIOLATION;
}) ?? false;

export const fileHolders = (path) => openFile(path, READ_ATTRIBUTES, OPEN_EXISTING, (h) => {
  const { n, ptr } = api(), io = Buffer.alloc(16), list = Buffer.alloc(8 + 8 * 512);
  if (n.NtQueryInformationFile(h, ptr(io), ptr(list), list.length, FILE_PROCESS_IDS) !== 0) return [];
  return Array.from({ length: list.readUInt32LE(0) }, (_, i) => Number(list.readBigUInt64LE(8 + 8 * i))).filter((pid) => pid !== process.pid);
}) ?? [];

export function processTable() {
  const { n, ptr } = api();
  for (let size = 1 << 20; size <= 1 << 25; size *= 2) {
    const all = Buffer.alloc(size), said = n.NtQuerySystemInformation(ALL_PROCESSES, ptr(all), size, null);
    if (said === TOO_SHORT) continue;
    if (said !== 0) break;
    const table = new Map(), base = BigInt(ptr(all));
    for (let at = 0; ;) {
      const length = all.readUInt16LE(at + 56), name = length ? Number(all.readBigUInt64LE(at + 64) - base) : 0;
      table.set(Number(all.readBigUInt64LE(at + 80)), { parent: Number(all.readBigUInt64LE(at + 88)), start: all.readBigInt64LE(at + 32), name: name > 0 ? all.toString("utf16le", name, name + length) : "" });
      const next = all.readUInt32LE(at);
      if (!next) return table;
      at += next;
    }
  }
  return new Map();
}

export function lockFile(path, waitMs) {
  return openFile(path, GENERIC_READ + GENERIC_WRITE, OPEN_ALWAYS, (h, keep) => {
    const { k, ptr } = api();
    for (const until = Date.now() + waitMs; !k.LockFileEx(h, 3, 0, 1, 0, ptr(Buffer.alloc(32))); Bun.sleepSync(10)) if (Date.now() >= until) return null;
    keep();
    return () => k.CloseHandle(h);
  });
}

export function shellOpen(path) {
  const { dlopen, ptr } = require("bun:ffi"), wide = (s) => ptr(Buffer.from(s + "\0", "utf16le"));
  const { ShellExecuteW } = dlopen("shell32.dll", { ShellExecuteW: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "i32"], returns: "u64" } }).symbols;
  const said = Number(ShellExecuteW(null, wide("open"), wide(path), null, null, 1));
  if (said <= 32) throw new Error("ShellExecuteW failed with code " + said);
}
