const KILL_ON_CLOSE = 0x2000, DIE_ON_EXCEPTION = 0x400, EXTENDED_LIMITS = 9, UI_LIMITS = 4, PROCESS_IDS = 3, QUERY = 0x1000, TERMINATE = 0x1, SYNC = 0x100000;
let libs = null, job = null;

function api() {
  if (libs) return libs;
  const { dlopen, ptr } = require("bun:ffi");
  const k = dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
    GetCurrentProcess: { args: [], returns: "u64" },
    GetLastError: { args: [], returns: "u32" },
    GetExitCodeProcess: { args: ["u64", "ptr"], returns: "i32" },
    TerminateProcess: { args: ["u64", "u32"], returns: "i32" },
    CreateJobObjectW: { args: ["ptr", "ptr"], returns: "u64" },
    AssignProcessToJobObject: { args: ["u64", "u64"], returns: "i32" },
    SetInformationJobObject: { args: ["u64", "i32", "ptr", "u32"], returns: "i32" },
    IsProcessInJob: { args: ["u64", "u64", "ptr"], returns: "i32" },
    TerminateJobObject: { args: ["u64", "u32"], returns: "i32" },
    QueryInformationJobObject: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
    K32EnumProcesses: { args: ["ptr", "u32", "ptr"], returns: "i32" },
    QueryFullProcessImageNameW: { args: ["u64", "u32", "ptr", "ptr"], returns: "i32" },
    GetShortPathNameW: { args: ["ptr", "ptr", "u32"], returns: "u32" },
  }).symbols;
  const n = dlopen("ntdll.dll", { NtQueryInformationProcess: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" } }).symbols;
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

export function makeJob({ name = null, flags = KILL_ON_CLOSE | DIE_ON_EXCEPTION, ui = 0 } = {}) {
  const { k, ptr } = api(), must = (ok, what) => { if (!ok) throw new Error(what + " failed: Windows error " + k.GetLastError()); return ok; };
  const handle = must(k.CreateJobObjectW(null, name === null ? null : ptr(Buffer.from(name + "\0", "utf16le"))), "CreateJobObject"), bars = Buffer.alloc(4);
  const limit = (bits) => { const info = Buffer.alloc(144); info.writeUInt32LE(bits, 16); return k.SetInformationJobObject(handle, EXTENDED_LIMITS, ptr(info), info.length) !== 0; };
  bars.writeUInt32LE(ui, 0);
  if (flags) must(limit(flags), "the job limits");
  if (ui) must(k.SetInformationJobObject(handle, UI_LIMITS, ptr(bars), 4), "the job UI limits");
  return {
    limit,
    add: (process) => must(k.AssignProcessToJobObject(handle, process), "AssignProcessToJobObject"),
    has: (process) => { const yes = Buffer.alloc(4); return Boolean(k.IsProcessInJob(process, handle, ptr(yes))) && yes.readInt32LE(0) !== 0; },
    pids: () => {
      const list = Buffer.alloc(8 + 8 * 4096);
      if (!k.QueryInformationJobObject(handle, PROCESS_IDS, ptr(list), list.length, null)) return [];
      return Array.from({ length: list.readUInt32LE(4) }, (_, i) => Number(list.readBigUInt64LE(8 + 8 * i)));
    },
    kill: (code = 1) => k.TerminateJobObject(handle, code),
    close: () => k.CloseHandle(handle),
  };
}
export function holdTree() {
  const { k } = api();
  if (!job) {
    let made = null;
    try { made = makeJob({ flags: 0 }); made.add(k.GetCurrentProcess()); } catch { made?.close(); return null; }
    job = made;
  }
  if (!job.limit(KILL_ON_CLOSE)) return null;
  const before = new Set([...job.pids(), process.pid]);
  const kill = () => {
    for (let i = 0; i < 100; i++) {
      const left = job.pids().filter((pid) => !before.has(pid));
      if (!left.length) return;
      for (const pid of left) opened(pid, TERMINATE, (h) => k.TerminateProcess(h, 1));
      Bun.sleepSync(10);
    }
  };
  return { kill, release: () => job.limit(0) };
}

export function runningImages() {
  const { k, ptr } = api(), list = Buffer.alloc(4 * 16384), used = Buffer.alloc(4), out = [];
  if (!k.K32EnumProcesses(ptr(list), list.length, ptr(used))) throw new Error("cannot list the running processes");
  for (let at = 0; at < used.readUInt32LE(0); at += 4) {
    const pid = list.readUInt32LE(at), path = pid && opened(pid, QUERY, (h) => {
      const text = Buffer.alloc(65536), size = Buffer.alloc(4);
      size.writeUInt32LE(32768, 0);
      return k.QueryFullProcessImageNameW(h, 0, ptr(text), ptr(size)) ? text.toString("utf16le", 0, size.readUInt32LE(0) * 2) : null;
    });
    if (path) out.push({ pid, path });
  }
  return out;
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
