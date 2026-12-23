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
