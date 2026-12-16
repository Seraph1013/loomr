// Exclusive cross-process file lock for the append-only feed log.
// POSIX: bun:ffi flock(fd, LOCK_EX) on the opened feed fd (byte-identical semantics to upstream).
// Windows: bun:ffi kernel32!CreateFileW + LockFileEx on a sidecar "<path>.lock" handle so:
//   1. Kernel auto-releases on process crash/exit (zero stale-lock / PID-reuse races), and
//   2. Concurrent readers of "<path>" are never blocked by Windows mandatory byte-range locks.
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { dlopen, FFIType, ptr as ffiPtrStatic } from "bun:ffi";

let libc;
async function lockPosixFd(fd) {
  if (!libc) {
    libc = dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
  }
  if (libc.symbols.flock(fd, 2) !== 0) throw new Error("flock failed on the feed log");
}

let kernel32;
let ffiPtr = ffiPtrStatic;
const INVALID_HANDLE_VALUE = -1n;
const GENERIC_READ_WRITE = 0xC0000000;
const FILE_SHARE_RW = 0x00000003;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const LOCKFILE_EXCLUSIVE_LOCK = 0x00000002;
const LOCKFILE_FAIL_IMMEDIATELY = 0x00000001;
const ERROR_SHARING_VIOLATION = 32;

function ensureKernel32Sync() {
  if (!kernel32) {
    ffiPtr = ffiPtrStatic;
    kernel32 = dlopen("kernel32.dll", {
      CreateFileW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr],
        returns: FFIType.ptr,
      },
      LockFileEx: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
      UnlockFileEx: {
        args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
      CloseHandle: {
        args: [FFIType.ptr],
        returns: FFIType.i32,
      },
      GetLastError: {
        args: [],
        returns: FFIType.u32,
      },
    });
  }
}

async function ensureKernel32() {
  ensureKernel32Sync();
}

async function acquireWinLock(lockPath) {
  await ensureKernel32();
  const wide = Buffer.from(lockPath + "\0", "utf16le");
  const handle = kernel32.symbols.CreateFileW(
    ffiPtr(wide),
    GENERIC_READ_WRITE,
    FILE_SHARE_RW,
    null,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    null,
  );
  if (!handle || BigInt(handle) === INVALID_HANDLE_VALUE || BigInt(handle) === 0xffffffffffffffffn) {
    throw new Error("CreateFileW failed on lock file: " + lockPath);
  }
  const overlapped = new Uint8Array(32); // x64 OVERLAPPED struct (32 zero bytes)
  const ok = kernel32.symbols.LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, ffiPtr(overlapped));
  if (ok === 0) {
    kernel32.symbols.CloseHandle(handle);
    throw new Error("LockFileEx failed on lock file: " + lockPath);
  }
  return () => {
    try { kernel32.symbols.UnlockFileEx(handle, 0, 1, 0, ffiPtr(overlapped)); } catch {}
    try { kernel32.symbols.CloseHandle(handle); } catch {}
  };
}

export async function withFileLock(path, fn) {
  mkdirSync(dirname(path), { recursive: true });
  if (process.platform !== "win32") {
    const fd = openSync(path, "a");
    try {
      await lockPosixFd(fd);
      return await fn(fd);
    } finally {
      closeSync(fd);
    }
  }
  const release = await acquireWinLock(path + ".lock");
  try {
    const fd = openSync(path, "a");
    try {
      return await fn(fd);
    } finally {
      closeSync(fd);
    }
  } finally {
    release();
  }
}

// Non-blocking exclusive interprocess lock on `targetPath`.
// Returns { acquired: false } immediately when another process holds the lock;
// otherwise runs fn() and returns { acquired: true, value } after releasing it.
export async function tryWithFileLock(targetPath, fn) {
  mkdirSync(dirname(targetPath), { recursive: true });
  if (process.platform !== "win32") {
    const fd = openSync(targetPath, "a");
    try {
      if (!libc) {
        const { dlopen, FFIType } = await import("bun:ffi");
        libc = dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
          flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
        });
      }
      // LOCK_EX (2) | LOCK_NB (4) = 6
      if (libc.symbols.flock(fd, 6) !== 0) return { acquired: false };
      try {
        return { acquired: true, value: await fn() };
      } finally {
        try { libc.symbols.flock(fd, 8); } catch {}
      }
    } finally {
      closeSync(fd);
    }
  }
  await ensureKernel32();
  const wide = Buffer.from(targetPath + "\0", "utf16le");
  const handle = kernel32.symbols.CreateFileW(
    ffiPtr(wide),
    GENERIC_READ_WRITE,
    FILE_SHARE_RW,
    null,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    null,
  );
  if (!handle || BigInt(handle) === INVALID_HANDLE_VALUE || BigInt(handle) === 0xffffffffffffffffn) {
    throw new Error("CreateFileW failed on lock file: " + targetPath);
  }
  const overlapped = new Uint8Array(32);
  // LOCKFILE_EXCLUSIVE_LOCK (0x2) | LOCKFILE_FAIL_IMMEDIATELY (0x1) = 0x3
  const ok = kernel32.symbols.LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, ffiPtr(overlapped));
  if (!ok) {
    try { kernel32.symbols.CloseHandle(handle); } catch {}
    return { acquired: false };
  }
  try {
    return { acquired: true, value: await fn() };
  } finally {
    try { kernel32.symbols.UnlockFileEx(handle, 0, 1, 0, ffiPtr(overlapped)); } catch {}
    try { kernel32.symbols.CloseHandle(handle); } catch {}
  }
}

// Synchronous Windows probe: returns true iff another live process currently holds a Win32 lock
// or exclusive handle on `targetPath`. Never creates or modifies `targetPath`.
export function isWinFileLocked(targetPath) {
  if (process.platform !== "win32") return false;
  try {
    ensureKernel32Sync();
    const wide = Buffer.from(targetPath + "\0", "utf16le");
    const handle = kernel32.symbols.CreateFileW(
      ffiPtr(wide),
      GENERIC_READ_WRITE,
      FILE_SHARE_RW,
      null,
      OPEN_EXISTING,
      FILE_ATTRIBUTE_NORMAL,
      null,
    );
    if (!handle || BigInt(handle) === INVALID_HANDLE_VALUE || BigInt(handle) === 0xffffffffffffffffn) {
      return kernel32.symbols.GetLastError() === ERROR_SHARING_VIOLATION;
    }
    const overlapped = new Uint8Array(32);
    const ok = kernel32.symbols.LockFileEx(handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, ffiPtr(overlapped));
    if (!ok) {
      try { kernel32.symbols.CloseHandle(handle); } catch {}
      return true;
    }
    try { kernel32.symbols.UnlockFileEx(handle, 0, 1, 0, ffiPtr(overlapped)); } catch {}
    try { kernel32.symbols.CloseHandle(handle); } catch {}
    return false;
  } catch {
    return false;
  }
}
