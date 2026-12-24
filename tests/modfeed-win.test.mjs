import { setDefaultTimeout } from "bun:test";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import { lockFile, processTable } from "../cli/win32.js";
import { ASKED } from "../core/asked.js";
import ASK_SCREENS from "./fixtures/ask-screens.json" with { type: "json" };

const ASKED_CHANGED = ASKED.changed;

setDefaultTimeout(60000);
const START = processTable();
const evidence = (home, pid, cwd, path) => {
  const dir = join(home, ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, pid + ".json"), JSON.stringify({ pid, sessionId: path.replace(/^.*[\\/]/, "").slice(0, -6), cwd, procStart: String(START.get(pid).start) }));
};
const ROOT = mkdtempSync(join(tmpdir(), "mf-win-test-"));
const CLI = fileURLToPath(new URL("../cli/modfeed.js", import.meta.url));
const BUN = process.execPath;

after(() => { try { rmSync(ROOT, { recursive: true, force: true }); } catch {} });

const fakeHcSrc = `
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const state = JSON.parse(readFileSync(process.env.LOOMR_HC_STATE, "utf8"));
const args = process.argv.slice(2);
const [cmd, term, ...rest] = args;
const log = (rec) => { try { appendFileSync(process.env.LOOMR_HC_LOG, JSON.stringify(rec) + "\\n"); } catch {} };
const die = (code, text) => { process.stdout.write(text); process.exit(code); };
const turn = (done) => {
  const way = state.turns?.[done], counts = process.env.LOOMR_HC_STATE + ".turns";
  if (!way) return;
  let seen = {};
  try { seen = JSON.parse(readFileSync(counts, "utf8")); } catch {}
  const next = [way].flat()[seen[done] ?? 0];
  seen[done] = (seen[done] ?? 0) + 1;
  writeFileSync(counts, JSON.stringify(seen));
  if (next !== undefined) writeFileSync(process.env.LOOMR_HC_STATE + ".now", JSON.stringify(next));
};
const barrier = async (dir) => {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const own = join(dir, "count-" + process.pid);
  let count = 1;
  try { count = Number(readFileSync(own, "utf8")) + 1; } catch {}
  writeFileSync(own, String(count));
  if (count <= 2) {
    writeFileSync(join(dir, "ready-" + process.pid), "ready");
    const until = Date.now() + 10000;
    while (readdirSync(dir).filter((n) => n.startsWith("ready-")).length < 2 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
};
if (state.noCore) die(5, JSON.stringify({ error: { kind: "unavailable", message: "core did not stop or start within 15 s" } }));
if (cmd === "get") {
  if (state.getFail) process.exit(2);
  const info = state.terminals && state.terminals[term];
  if (!info) die(3, JSON.stringify({ error: { kind: "not_found", message: 'no terminal "' + term + '"' } }));
  await barrier(process.env.LOOMR_HC_GET_BARRIER);
  log({ cmd, term });
  process.stdout.write(JSON.stringify(info));
} else if (cmd === "read") {
  if (state.readFail) process.exit(2);
  await barrier(process.env.LOOMR_HC_BARRIER);
  log({ cmd, term });
  if (state.readSleepMs) await new Promise((resolve) => setTimeout(resolve, state.readSleepMs));
  let text = state.screens?.[term] ?? state.screen ?? "";
  if (Array.isArray(state.screenOnRead)) {
    const cp = process.env.LOOMR_HC_STATE + ".reads";
    let n = 0;
    try { n = Number(readFileSync(cp, "utf8")) || 0; } catch {}
    try { writeFileSync(cp, String(n + 1)); } catch {}
    if (n < state.screenOnRead.length) text = state.screenOnRead[n];
  }
  try { text = JSON.parse(readFileSync(process.env.LOOMR_HC_STATE + ".now", "utf8")); } catch {}
  process.stdout.write(text);
} else if (cmd === "send") {
  if (state.sendFail) process.exit(2);
  const said = args.filter((a) => a !== "--force").slice(1);
  log({ cmd, term: said[0], text: said[1] });
  turn("say");
  process.stdout.write("{}\\n");
} else if (cmd === "keys") {
  if (state.keysFail) process.exit(2);
  log({ cmd, term, keys: rest });
  turn(rest.join(" "));
  process.stdout.write("{}\\n");
} else {
  process.stderr.write("unknown hc command " + cmd);
  process.exit(2);
}
`;
const FAKE_HC = join(ROOT, "fake-hc.mjs");
writeFileSync(FAKE_HC, fakeHcSrc);

let seq = 0;
function sandbox() {
  seq += 1;
  const dir = join(ROOT, "s" + seq);
  const home = join(dir, "home");
  const work = join(dir, "work");
  mkdirSync(home, { recursive: true });
  mkdirSync(work, { recursive: true });
  const sb = {
    dir, home, work,
    statePath: join(dir, "hc-state.json"),
    hcLog: join(dir, "hc-log.jsonl"),
    cache: join(dir, "cache.json"),
    state: { terminals: {}, screens: {} },
    setState(patch) {
      sb.state = { ...sb.state, ...patch };
      for (const end of [".now", ".turns"]) rmSync(sb.statePath + end, { force: true });
      writeFileSync(sb.statePath, JSON.stringify(sb.state));
    },
    hcLogEntries() {
      if (!existsSync(sb.hcLog)) return [];
      return readFileSync(sb.hcLog, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    },
    clearHcLog() { try { writeFileSync(sb.hcLog, ""); } catch {} },
    env(extra = {}) {
      const env = { ...process.env, ...extra };
      env.HOME = home;
      env.USERPROFILE = home;
      delete env.HOMEDRIVE;
      delete env.HOMEPATH;
      env.LOOMR_HC_SCRIPT = FAKE_HC;
      env.LOOMR_HC_STATE = sb.statePath;
      env.LOOMR_HC_LOG = sb.hcLog;
      return env;
    },
    writeState() { writeFileSync(sb.statePath, JSON.stringify(sb.state)); },
  };
  sb.setState({});
  return sb;
}

function parseJsonl(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).filter((l) => l.trim() !== "");
  return lines.map((l) => {
    try { return JSON.parse(l); } catch (e) { throw new Error("invalid JSONL line: " + l + " (" + e.message + ")"); }
  });
}

function runCliAsync(sb, args, extraEnv = {}, { timeout = 30000 } = {}) {
  const full = [...args, "--home", sb.home];
  return new Promise((resolve, reject) => {
    const p = spawn(BUN, [CLI, ...full], { env: sb.env(extraEnv), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { p.kill(); } catch {}
      reject(new Error("timeout: " + args.join(" ") + " stderr=" + stderr));
    }, timeout);
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", (e) => { if (settled) return; settled = true; clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const lines = parseJsonl(stdout);
        resolve({
          code, stdout, stderr, lines,
          end: lines[lines.length - 1],
          error: lines.find((l) => l.type === "error") ?? null,
          find: (type) => lines.find((l) => l.type === type) ?? null,
          all: (type) => lines.filter((l) => l.type === type),
        });
      } catch (e) {
        reject(new Error(e.message + " stderr=" + stderr));
      }
    });
  });
}

function runCli(sb, args, extraEnv = {}, { withHome = true, timeout = 30000 } = {}) {
  const full = withHome ? [...args, "--home", sb.home] : args;
  const r = spawnSync(BUN, [CLI, ...full], { env: sb.env(extraEnv), encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `exit code for ${args.join(" ")}: ${r.status} stderr=${r.stderr}`);
  const lines = parseJsonl(r.stdout);
  assert.ok(lines.length >= 2, "at least header + end");
  assert.equal(lines[0].type, "header");
  assert.equal(lines[0].protocol, 1);
  assert.equal(lines[0].sidecar, "0.16.0-loomr-win");
  assert.equal(lines[0].cmd, args[0] ?? "");
  assert.equal(lines[lines.length - 1].type, "end");
  assert.equal(typeof lines[lines.length - 1].ok, "boolean");
  assert.equal(typeof lines[lines.length - 1].ms, "number");
  return {
    lines,
    header: lines[0],
    end: lines[lines.length - 1],
    error: lines.find((l) => l.type === "error") ?? null,
    body: lines.filter((l) => l.type !== "header" && l.type !== "end"),
    find: (type) => lines.find((l) => l.type === type) ?? null,
    all: (type) => lines.filter((l) => l.type === type),
    rows: lines.filter((l) => l.type === "row"),
  };
}

function term(sb, address, over = {}) {
  const cwd = over.cwd ?? sb.work;
  const argv = over.argv ?? ["claude"];
  const base = argv[0]?.replace(/\\/g, "/").split("/").pop()?.replace(/\.(exe|cmd|bat)$/i, "") ?? "claude";
  const info = {
    address,
    argv,
    pid: over.pid ?? process.pid,
    created_ms: over.created_ms ?? 1000,
    cwd,
    state: "live",
    status: over.status ?? { state: "idle" },
    labels: over.labels ?? {},
    foreground: over.foreground ?? { argv, name: base, pid: over.pid ?? process.pid, cwd },
  };
  sb.state.terminals[address] = info;
  sb.writeState();
  return info;
}

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
let idSeq = 0;
const uid = (p = "id") => `${p}-${++idSeq}`;

function claudeUser(text, ts = T0, extra = {}) {
  const content = extra.content ?? text;
  return JSON.stringify({ type: "user", uuid: uid("u"), timestamp: iso(ts), cwd: extra.cwd, message: { role: "user", content }, ...(extra.top ?? {}) });
}
function claudeAssistant(content, ts = T0 + 1000, extra = {}) {
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
  const message = { role: "assistant", content: blocks, model: extra.model ?? "claude-opus-5-5", ...(extra.message ?? {}) };
  return JSON.stringify({ type: "assistant", uuid: uid("a"), timestamp: iso(ts), message, ...(extra.top ?? {}) });
}
function claudeQuestionLine(id, questions, ts = T0 + 1000) {
  return claudeAssistant([{ type: "tool_use", id, name: "AskUserQuestion", input: { questions } }], ts);
}
function claudeMeta(cwd, ts = T0) {
  return JSON.stringify({ type: "user", uuid: uid("m"), timestamp: iso(ts), cwd, message: { role: "user", content: "meta" }, isMeta: true });
}
function encodedCwd(cwd) { return String(cwd).replace(/[^A-Za-z0-9]/g, "-"); }

function writeClaudeLog(sb, name, lines, cwd = sb.work) {
  const dir = join(sb.home, ".claude", "projects", encodedCwd(cwd));
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, lines.join("\n") + "\n");
  evidence(sb.home, process.pid, cwd, p);
  return p;
}

function makePng(w = 2, h = 2, rgb = [200, 30, 30]) {
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
    return t;
  })();
  const crc = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "latin1");
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]; raw[o + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG = makePng(2, 2);
const PNG_B64 = PNG.toString("base64");
const _PNG_DIGEST = createHash("sha256").update(PNG_B64).digest("hex").slice(0, 16);
const JPEG_RED_B64 = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxKiiivyo/v0//2Q==";
const JPEG_BLUE_B64 = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5Eooor+9T4o//2Q==";
const WEBP_RED_B64 = "UklGRh4AAABXRUJQVlA4TBEAAAAvA8AAAAdQj3LXo/+BiOh/AAA=";
const _WEBP_BLUE_B64 = "UklGRh4AAABXRUJQVlA4TBEAAAAvA8AAAAdQlHqUu/+BiOh/AAA=";
const JPEG_WIDE_B64 = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABCDQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxKiiivyo/v0KKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//Z";

function makeGif(frames, w, h, palette) {
  const chunks = [];
  chunks.push(Buffer.from("GIF89a", "latin1"));
  const bits = Math.max(1, Math.ceil(Math.log2(palette.length))) - 1;
  const hdr = Buffer.alloc(7);
  hdr.writeUInt16LE(w, 0);
  hdr.writeUInt16LE(h, 2);
  hdr[4] = 0x80 | bits;
  chunks.push(hdr);
  const gct = Buffer.alloc((1 << (bits + 1)) * 3);
  palette.forEach(([r, g, b], i) => { gct[i * 3] = r; gct[i * 3 + 1] = g; gct[i * 3 + 2] = b; });
  chunks.push(gct);
  const clear = 4;
  const end = 5;
  for (const indices of frames) {
    chunks.push(Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00]));
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(w, 5);
    desc.writeUInt16LE(h, 7);
    chunks.push(desc);
    chunks.push(Buffer.from([2]));
    const codes = [];
    for (const idx of indices) { codes.push(clear, idx); }
    codes.push(end);
    let bitBuf = 0;
    let bitCount = 0;
    const bytes = [];
    for (const c of codes) {
      bitBuf |= (c << bitCount);
      bitCount += 3;
      while (bitCount >= 8) { bytes.push(bitBuf & 0xff); bitBuf >>>= 8; bitCount -= 8; }
    }
    if (bitCount > 0) bytes.push(bitBuf & 0xff);
    for (let i = 0; i < bytes.length; i += 255) chunks.push(Buffer.from([Math.min(255, bytes.length - i), ...bytes.slice(i, i + 255)]));
    chunks.push(Buffer.from([0]));
  }
  chunks.push(Buffer.from([0x3b]));
  return Buffer.concat(chunks);
}
function pictureLog(sb, name, entries) {
  const meta = claudeMeta(sb.work);
  const content = entries.map((e) => ({ type: "image", source: { type: "base64", media_type: "image/" + e.format, data: e.b64 } }));
  const userLine = claudeUser("pics", T0, { content });
  const log = writeClaudeLog(sb, name, [meta, userLine]);
  const offset = Buffer.byteLength(meta + "\n", "utf8");
  return {
    log,
    pics: entries.map((e, i) => ({ ...e, offset, index: i, digest: createHash("sha256").update(e.b64).digest("hex").slice(0, 16) })),
  };
}
function picArg(p) {
  return JSON.stringify({ format: p.format, width: p.width, height: p.height, offset: p.offset, index: p.index, digest: p.digest });
}
function avgRgb(dec) {
  let r = 0, g = 0, b = 0;
  const n = dec.width * dec.height;
  for (let i = 0; i < n; i++) { r += dec.rgba[i * 4]; g += dec.rgba[i * 4 + 1]; b += dec.rgba[i * 4 + 2]; }
  return [r / n, g / n, b / n];
}
function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    i += 2;
    if (marker === 0xd8 || marker === 0xd9) continue;
    const len = buf.readUInt16BE(i);
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5) };
    i += len;
  }
  return null;
}

test("version: valid framing, advertises only implemented commands", () => {
  const sb = sandbox();
  const r = runCli(sb, ["version"]);
  assert.equal(r.end.ok, true);
  const v = r.find("version");
  assert.ok(v);
  for (const c of ["version", "feed", "status", "card", "approve", "answer", "send", "paste-image", "commands", "resources", "open-check", "search", "picture", "helper"]) {
    assert.ok(v.commands.includes(c), c);
  }
  for (const c of ["glance", "summary", "summary-models", "summary-usage", "phone", "update-check", "queue"]) {
    assert.ok(!v.commands.includes(c), "must not advertise " + c);
  }
});

test("unknown command and missing command are protocol errors with exit 0", () => {
  const sb = sandbox();
  const r = runCli(sb, ["nonesuch"]);
  assert.equal(r.end.ok, false);
  assert.equal(r.error.code, "usage");
  assert.equal(r.lines.at(-1).type, "end");
  const r2 = runCli(sb, [], {}, { withHome: false });
  assert.equal(r2.end.ok, false);
  assert.equal(r2.error.code, "usage");
});

test("last --home wins and --text containing --home is not mistaken for it", () => {
  const sb = sandbox();
  const home2 = join(sb.dir, "home2");
  mkdirSync(join(home2, "flockbook"), { recursive: true });
  writeFileSync(join(home2, "flockbook", "config.json"), JSON.stringify({ remote_helper: "never" }));
  const r = runCli(sb, ["status", "--terminal", "m/t1", "--home", sb.home, "--home", home2], {}, { withHome: false });
  assert.equal(r.error.code, "remote-off");
  const r2 = runCli(sb, ["status", "--terminal", "m/t1"]);
  assert.equal(r2.error.code, "remote_helper_unsupported");
  term(sb, "t1", { argv: ["claude"] });
  sb.setState({ screen: "" });
  const r3 = runCli(sb, ["send", "--terminal", "t1", "--text", "echo --home fake", "--home", sb.home], {}, { withHome: false });
  assert.equal(r3.end.ok, true);
  const log = sb.hcLogEntries().filter((e) => e.cmd === "send");
  assert.equal(log.length, 1);
  assert.equal(log[0].text, "echo --home fake");
});

test("terminal address validation: bad_terminal, remote-off, remote_helper_unsupported", () => {
  const sb = sandbox();
  for (const addr of ["a/b/t7", "/t7", "hc:/t7", "hc:a/b/t7", ""]) {
    const r = runCli(sb, ["status", "--terminal", addr]);
    assert.equal(r.error?.code, "bad_terminal", addr);
    assert.equal(r.end.ok, false);
  }
  writeFileSync(join(sb.home, "flockbook-config.tmp"), "");
  mkdirSync(join(sb.home, "flockbook"), { recursive: true });
  writeFileSync(join(sb.home, "flockbook", "config.json"), JSON.stringify({ remote_helper: "never" }));
  const off = runCli(sb, ["status", "--terminal", "hc:m/t7"]);
  assert.equal(off.error.code, "remote-off");
  writeFileSync(join(sb.home, "flockbook", "config.json"), JSON.stringify({ remote_helper: "ask" }));
  const uns = runCli(sb, ["status", "--terminal", "m/t7"]);
  assert.equal(uns.error.code, "remote_helper_unsupported");
});

test("locate errors: no-core when hc cannot connect, no-terminal when missing, not-agent for shell", () => {
  const sb = sandbox();
  sb.setState({ noCore: true });
  const r = runCli(sb, ["feed", "--terminal", "t1"]);
  assert.equal(r.error.code, "no-core");
  assert.equal(r.end.ok, false);
  sb.setState({ noCore: false });
  const r2 = runCli(sb, ["feed", "--terminal", "zz"]);
  assert.equal(r2.error.code, "no-terminal");
  sb.state.terminals.t9 = { address: "t9", argv: ["pwsh.exe"], pid: 9, created_ms: 1, cwd: sb.work, status: { state: "idle" }, foreground: { argv: ["pwsh.exe"], name: "pwsh", pid: 9, cwd: sb.work } };
  sb.writeState();
  const r3 = runCli(sb, ["feed", "--terminal", "t9"]);
  assert.equal(r3.error.code, "not-agent");
});

test("agent kind priority: status.app then labels.agent then _exec inner argv then argv", () => {
  const sb = sandbox();
  const cwd = sb.work;
  const log = writeClaudeLog(sb, "exec.jsonl", [claudeMeta(cwd), claudeUser("from inner")], cwd);
  sb.state.terminals.tcl = {
    address: "tcl", argv: ["pwsh.exe", "-c", "loomr", "_exec", "--", "C:\\bin\\claude.exe"], pid: process.pid, created_ms: 1, cwd,
    status: { state: "idle" }, labels: {}, foreground: { argv: ["pwsh.exe"], name: "pwsh", pid: process.pid, cwd },
  };
  sb.writeState();
  const r = runCli(sb, ["feed", "--terminal", "tcl"]);
  assert.equal(r.end.ok, true);
  const l = r.find("log");
  assert.equal(l.agent, "claude");
  assert.equal(l.path, log);
  const rows = r.rows.filter((x) => x.k === "user" || x.k === "assistant");
  assert.equal(rows[0].text, "from inner");

  const log2 = join(sb.home, ".claude", "projects", encodedCwd(cwd), "exec.jsonl");
  sb.state.terminals.tcl.status = { state: "idle", app: "claude-code" };
  sb.state.terminals.tcl.labels = { agent: "codex" };
  sb.writeState();
  const r2 = runCli(sb, ["status", "--terminal", "tcl"]);
  assert.equal(r2.find("status").agent, "claude");
  assert.ok(log2);
});

test("every read command accepts --cache without error", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const log = writeClaudeLog(sb, "c.jsonl", [claudeMeta(sb.work), claudeUser("hello"), claudeAssistant("hi")]);
  sb.setState({ screen: "" });
  for (const args of [
    ["feed", "--terminal", "t1"],
    ["status", "--terminal", "t1"],
    ["card", "--terminal", "t1"],
    ["commands", "--terminal", "t1"],
    ["search", "--terminal", "t1", "--q", "hello"],
    ["resources", "--terminal", "t1"],
  ]) {
    const r = runCli(sb, [...args, "--cache", sb.cache]);
    assert.equal(r.error, null, args.join(" ") + " " + JSON.stringify(r.error));
    assert.equal(r.end.ok, true);
  }
  const l2 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(l2.find("log").path, log);
});

test("Claude feed: log, splice, rows, hc note, model, status, unchanged, growth splice, replaced file", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const log = writeClaudeLog(sb, "conv.jsonl", [
    claudeMeta(sb.work),
    claudeUser("hello world", T0),
    claudeUser('<hc from="t2">a note from another agent</hc>', T0 + 2000),
    claudeAssistant("Hi there, answering.", T0 + 3000, { model: "claude-opus-5-5", message: { usage: { input_tokens: 1000 } } }),
  ]);
  const st = runCli(sb, ["status", "--terminal", "t1", "--cache", sb.cache]);
  const status = st.find("status");
  assert.equal(status.agent, "claude");
  assert.equal(status.source, "log");
  assert.equal(status.tags.find((t) => t.kind === "model").text, "claude-opus-5-5");

  const f1 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(f1.end.ok, true);
  const logLine = f1.find("log");
  assert.equal(logLine.agent, "claude");
  assert.equal(logLine.path, log);
  assert.equal(logLine.model, "claude-opus-5-5");
  assert.equal(typeof logLine.cursor, "string");
  assert.equal(logLine.start, 0);
  assert.equal(logLine.size, readFileSync(log).length);
  const sp = f1.find("splice");
  assert.equal(sp.at, 0);
  assert.equal(sp.count, f1.rows.length);
  const userRows = f1.rows.filter((r) => r.k === "user");
  assert.equal(userRows[0].text, "hello world");
  assert.equal(userRows[0].from, undefined);
  assert.equal(userRows[1].text, "a note from another agent");
  assert.equal(userRows[1].from, "t2");
  assert.equal(userRows[1].text.includes("<hc"), false);
  assert.ok(f1.rows.some((r) => r.k === "assistant" && r.text.includes("Hi there")));

  const f2 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache, "--cursor", logLine.cursor]);
  assert.ok(f2.find("unchanged"));
  assert.equal(f2.find("splice"), null);
  assert.equal(f2.rows.length, 0);

  const prevCount = f1.rows.length;
  appendFileSync(log, claudeAssistant("A second reply.", T0 + 5000) + "\n");
  const f3 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache, "--cursor", logLine.cursor]);
  const sp3 = f3.find("splice");
  assert.ok(sp3);
  assert.ok(sp3.at <= prevCount, `at ${sp3.at} <= prev ${prevCount}`);
  assert.equal(sp3.count - sp3.at, f3.rows.length);
  assert.ok(f3.rows.some((r) => r.k === "assistant" && r.text.includes("A second reply")));

  const fInv = runCli(sb, ["feed", "--terminal", "t1", "--cache", join(sb.dir, "freshcache.json"), "--cursor", "3.bogus"]);
  const spInv = fInv.find("splice");
  assert.equal(spInv.at, 0);
  assert.equal(spInv.count, fInv.rows.length);

  writeFileSync(log, claudeMeta(sb.work) + "\n" + claudeUser("replacement conversation") + "\n");
  const f4 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache, "--cursor", f3.find("log").cursor]);
  assert.equal(f4.find("splice").at, 0);
  assert.ok(f4.rows.some((r) => r.k === "user" && r.text === "replacement conversation"));
  assert.ok(!f4.rows.some((r) => r.k === "user" && r.text === "hello world"));
});

test("no log found: log path null, splice at 0 count 0, end ok", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"], created_ms: 1000 });
  mkdirSync(join(sb.home, ".claude", "projects", "-other"), { recursive: true });
  const f = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(f.end.ok, true);
  const l = f.find("log");
  assert.equal(l.path, null);
  assert.equal(l.agent, "claude");
  const sp = f.find("splice");
  assert.deepEqual({ at: sp.at, count: sp.count }, { at: 0, count: 0 });
  assert.equal(f.rows.length, 0);
});

test("Claude: the session its process names is found in whatever project folder holds it, never a newer neighbour", () => {
  const sb = sandbox(), dir = join(sb.home, ".claude", "projects", "some-other-encoding");
  mkdirSync(dir, { recursive: true });
  const [neighbour, wanted] = ["neighbour", "wanted"].map((name) => join(dir, name + ".jsonl"));
  writeFileSync(wanted, claudeMeta(sb.work) + "\n" + claudeUser("wanted", T0) + "\n");
  writeFileSync(neighbour, claudeMeta(sb.work) + "\n" + claudeUser("neighbour", T0 + 1000) + "\n");
  utimesSync(neighbour, Date.now() / 1000, Date.now() / 1000 + 10);
  term(sb, "t1", { argv: ["claude"] });
  assert.equal(runCli(sb, ["feed", "--terminal", "t1"]).find("log").path, null);
  evidence(sb.home, process.pid, sb.work, wanted);
  const r = runCli(sb, ["feed", "--terminal", "t1"]);
  assert.equal(r.find("log").path, wanted);
  assert.ok(r.rows.some((x) => x.text === "wanted"));
});
const droidLine = (id, mode = "terminal-ui", at = Date.now()) => `[${new Date(at).toISOString()}] INFO: [App] x | Context: {"sessionId":"${id}","tags":{"clientMode":"tui","droidMode":"${mode}","sessionId":"${id}"},"process.pid":${process.pid}}\n`;
function droidLog(sb, ...lines) {
  mkdirSync(join(sb.home, ".factory", "logs"), { recursive: true });
  appendFileSync(join(sb.home, ".factory", "logs", "droid-log-single.log"), lines.join(""));
}

test("Droid feed: .factory/sessions discovery, JSONL rendering, hook/llm_only filtering, .settings.json status, --resume and cwd fallback", () => {
  const sb = sandbox();
  const cwd = join(sb.dir, "seraph's workplace");
  mkdirSync(cwd, { recursive: true });
  const encoded = "-" + cwd.replace(/:/g, "").replace(/[\\/]+/g, "-").replace(/^-+/, "");
  const sdir = join(sb.home, ".factory", "sessions", encoded);
  mkdirSync(sdir, { recursive: true });
  const sid = "11111111-2222-3333-4444-555555555555";
  const log = join(sdir, `${sid}.jsonl`);
  writeFileSync(join(sdir, `${sid}.settings.json`), JSON.stringify({ model: "claude-opus-4-6", reasoningEffort: "high" }));
  writeFileSync(log, [
    JSON.stringify({ type: "session_start", id: sid, title: "Droid test", cwd, version: 2 }),
    JSON.stringify({ type: "message", id: "hook-1", timestamp: iso(T0), seq: 1, message: { role: "user", content: [], visibility: "user_only", hookEventName: "SessionStart" } }),
    JSON.stringify({ type: "message", id: "hook-context-1", timestamp: iso(T0 + 100), seq: 2, message: { role: "user", content: [{ type: "text", text: "<system-reminder>secret hook</system-reminder>" }], visibility: "llm_only" } }),
    JSON.stringify({ type: "message", id: "u-1", timestamp: iso(T0 + 500), seq: 3, message: { role: "user", content: [{ type: "text", text: "Fix the bug in cli/orch.js" }] } }),
    JSON.stringify({
      type: "message", id: "a-1", timestamp: iso(T0 + 1000), seq: 4,
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "internal reasoning should not render" },
          { type: "tool_use", id: "tu-1", name: "Execute", input: { command: "git status", summary: "Check git status" } },
        ],
      },
    }),
    JSON.stringify({
      type: "message", id: "repl-tool-result:tu-1", timestamp: iso(T0 + 1200), seq: 5,
      message: { role: "user", visibility: "user_only", content: [{ type: "tool_result", tool_use_id: "tu-1", content: [{ type: "text", text: "On branch ux/t7" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } }], is_error: false }] },
    }),
    JSON.stringify({ type: "compaction_state", id: "c-1", timestamp: iso(T0 + 1400), summaryText: "compacted" }),
    JSON.stringify({ type: "agent_turn_outcome", id: "o-1", timestamp: iso(T0 + 1500), outcome: "ok" }),
    JSON.stringify({ type: "message", id: "a-2", timestamp: iso(T0 + 2000), seq: 6, message: { role: "assistant", content: [{ type: "text", text: "All done!" }] } }),
  ].join("\n") + "\n");

  term(sb, "t1", { argv: ["droid", "-m", "claude-opus-4-6"], cwd, created_ms: 1 });
  droidLog(sb, droidLine(sid));
  const f = runCli(sb, ["feed", "--terminal", "t1", "--pictures", "--cache", sb.cache]);
  assert.equal(f.end.ok, true);
  assert.equal(f.find("log").agent, "droid");
  assert.equal(f.find("log").path, log);
  assert.equal(f.find("log").model, "claude-opus-4-6");
  assert.equal(f.rows.find((r) => r.k === "user")?.text, "Fix the bug in cli/orch.js");
  assert.ok(!f.rows.some((r) => String(r.text ?? "").includes("secret hook")), "llm_only hook context skipped");
  assert.ok(!f.rows.some((r) => String(r.text ?? "").includes("internal reasoning")), "thinking block skipped");
  const toolsRow = f.rows.find((r) => r.k === "tools");
  assert.ok(toolsRow, "tool_use rendered as tools row");
  assert.equal(toolsRow.chips[0].calls[0].output.trim(), "On branch ux/t7");
  assert.equal(toolsRow.chips[0].calls[0].done, true);
  assert.equal(toolsRow.chips[0].calls[0].error, false);
  assert.equal(toolsRow.pics?.length, 1, "user_only tool results still carry their images");
  assert.ok(f.rows.some((r) => r.k === "status" && r.text === "Context compacted"));
  assert.ok(f.rows.some((r) => r.k === "assistant" && r.text === "All done!"));

  const st = runCli(sb, ["status", "--terminal", "t1", "--cache", sb.cache]);
  const tags = st.find("status")?.tags ?? [];
  assert.ok(tags.some((x) => x.kind === "model" && x.text === "claude-opus-4-6"), JSON.stringify(tags));
  assert.ok(tags.some((x) => x.kind === "effort" && x.text === "high"), JSON.stringify(tags));

  const otherDir = join(sb.home, ".factory", "sessions", "odd-folder-name");
  mkdirSync(otherDir, { recursive: true });
  const wantedId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const wantedLog = join(otherDir, `${wantedId}.jsonl`);
  writeFileSync(wantedLog, [
    JSON.stringify({ type: "session_start", id: wantedId, cwd, version: 2 }),
    JSON.stringify({ type: "message", id: "u-res", timestamp: iso(T0 + 3000), seq: 1, message: { role: "user", content: [{ type: "text", text: "resumed droid session" }] } }),
  ].join("\n") + "\n");
  droidLog(sb, droidLine(wantedId), droidLine(sid, "interactive-cli"));
  const f2 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(f2.find("log").path, wantedLog);
  assert.ok(f2.rows.some((r) => r.k === "user" && r.text === "resumed droid session"));
});

test("feed --pictures attaches PNG/JPEG/GIF/WebP pics with offset/index/digest and picture extracts them", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x03, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00, 0xff, 0xda, 0x00, 0x08, 0xff, 0xd9]);
  const gif = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.from([4, 0, 3, 0, 0, 0, 0])]);
  const webp = Buffer.alloc(30);
  Buffer.from("RIFF", "latin1").copy(webp, 0);
  Buffer.from("WEBP", "latin1").copy(webp, 8);
  Buffer.from("VP8X", "latin1").copy(webp, 12);
  webp[24] = 4; webp[27] = 2;
  const b64 = { png: PNG_B64, jpeg: jpeg.toString("base64"), gif: gif.toString("base64"), webp: webp.toString("base64") };
  const digestOf = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
  const content = Object.entries(b64).map(([fmt, data]) => ({
    type: "image", source: { type: "base64", media_type: "image/" + fmt, data },
  }));
  const userLine = claudeUser("look at these", T0, { content });
  const log = writeClaudeLog(sb, "pics.jsonl", [claudeMeta(sb.work), userLine]);
  const f = runCli(sb, ["feed", "--terminal", "t1", "--pictures", "--cache", sb.cache]);
  const row = f.rows.find((r) => r.k === "user");
  assert.ok(row.pics && row.pics.length === 4, JSON.stringify(row));
  const byFmt = Object.fromEntries(row.pics.map((p) => [p.format, p]));
  assert.deepEqual([byFmt.png.width, byFmt.png.height], [2, 2]);
  assert.deepEqual([byFmt.jpeg.width, byFmt.jpeg.height], [3, 2]);
  assert.deepEqual([byFmt.gif.width, byFmt.gif.height], [4, 3]);
  assert.deepEqual([byFmt.webp.width, byFmt.webp.height], [5, 3]);
  for (const p of row.pics) {
    assert.equal(typeof p.offset, "number");
    assert.equal(typeof p.index, "number");
    assert.equal(p.digest.length, 16);
  }
  assert.equal(byFmt.png.digest, digestOf(b64.png));

  const dir = join(sb.dir, "pics-out");
  const picArg = JSON.stringify({ ...byFmt.png });
  const pic = runCli(sb, ["picture", "--log", log, "--pic", picArg, "--dir", dir, "--box", "1x1", "--cache", sb.cache]);
  const line = pic.find("picture");
  assert.equal(line.ok, true, JSON.stringify(line));
  assert.equal(line.width, 1);
  assert.equal(line.height, 1);
  assert.ok(existsSync(line.path));
  const bytes = readFileSync(line.path);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(bytes.readUInt32BE(16), 1);
  assert.equal(bytes.readUInt32BE(20), 1);

  const full = runCli(sb, ["picture", "--log", log, "--pic", picArg, "--dir", dir, "--full"]);
  const fl = full.find("picture");
  assert.equal(fl.ok, true);
  assert.equal(fl.width, 2);
  assert.equal(fl.height, 2);
  assert.equal(readFileSync(fl.path).toString("base64"), PNG_B64);

  const view = runCli(sb, ["picture", "--log", log, "--pic", picArg, "--dir", dir, "--view"]);
  const vl = view.find("picture");
  assert.equal(vl.ok, true);
  assert.ok(existsSync(vl.path));

  const badArg = JSON.stringify({ ...byFmt.png, digest: "0000000000000000" });
  const bad = runCli(sb, ["picture", "--log", log, "--pic", badArg, "--dir", dir, "--full"]);
  const bl = bad.find("picture");
  assert.equal(bl.ok, false);
  assert.ok(typeof bl.why === "string" && bl.why.length > 0);
  assert.equal(bl.path, undefined);
});

test("picture verifies local AGY media stays strictly inside dirname(log)", () => {
  const sb = sandbox();
  const logDir = join(sb.dir, "agy", "brain", "u1", ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const log = join(logDir, "transcript_full.jsonl");
  writeFileSync(log, "{}\n");
  const inside = join(logDir, "shot.png");
  writeFileSync(inside, PNG);
  const outside = join(sb.dir, "secret.png");
  writeFileSync(outside, PNG);
  const picArg = (file) => JSON.stringify({ format: "png", width: 2, height: 2, file, digest: createHash("sha256").update(file).digest("hex").slice(0, 16) });
  const dir = join(sb.dir, "out");
  const good = runCli(sb, ["picture", "--log", log, "--pic", picArg(inside), "--dir", dir, "--box", "2x2"]);
  assert.equal(good.find("picture").ok, true, JSON.stringify(good.lines));
  assert.equal(readFileSync(good.find("picture").path).toString("base64"), PNG_B64);
  const bad = runCli(sb, ["picture", "--log", log, "--pic", picArg(outside), "--dir", dir, "--box", "2x2"]);
  assert.equal(bad.find("picture").ok, false);
  const trav = join(logDir, "..", "..", "..", "secret.png");
  const bad2 = runCli(sb, ["picture", "--log", log, "--pic", picArg(trav), "--dir", dir, "--box", "2x2"]);
  assert.equal(bad2.find("picture").ok, false);
});

test("Pi feed: home sessions --<encoded>-- discovery and JSONL tree rendering", () => {
  const sb = sandbox();
  const cwd = sb.work;
  const dir = join(sb.home, ".pi", "agent", "sessions", "--" + encodedCwd(cwd) + "--");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "2026-12-15T10-00-00_session.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: "sess1", timestamp: iso(T0), cwd }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: iso(T0), message: { role: "user", content: [{ type: "text", text: "pi hello" }] } }),
    JSON.stringify({ type: "message", id: "m2", parentId: "m1", timestamp: iso(T0 + 1000), message: { role: "assistant", content: [{ type: "text", text: "pi reply" }], provider: "anthropic", model: "claude-sonnet-5-5", stopReason: "stop" } }),
    JSON.stringify({ type: "message", id: "22222222-3333-4444-5555-666666666666", parentId: "m2", timestamp: iso(T0 + 2000), message: { role: "assistant", content: [{ type: "toolCall", id: "pi-tool-1", name: "read", arguments: { path: "README.md" } }], provider: "anthropic", model: "claude-sonnet-5-5" } }),
    JSON.stringify({ type: "message", id: "m4", parentId: "22222222-3333-4444-5555-666666666666", timestamp: iso(T0 + 3000), message: { role: "toolResult", toolCallId: "pi-tool-1", content: [{ type: "text", text: "pi tool output" }], isError: false } }),
  ];
  writeFileSync(log, lines.join("\n") + "\n");
  term(sb, "tp", { argv: ["pi"] });
  mkdirSync(join(sb.home, ".pi", "agent", "loomr-sessions"), { recursive: true });
  writeFileSync(join(sb.home, ".pi", "agent", "loomr-sessions", process.pid + ".json"), JSON.stringify({ pid: process.pid, file: log, at: Date.now() }));
  const r = runCli(sb, ["feed", "--terminal", "tp", "--cache", sb.cache]);
  assert.equal(r.end.ok, true, JSON.stringify(r.error));
  const l = r.find("log");
  assert.equal(l.agent, "pi");
  assert.equal(l.path, log);
  const texts = r.rows.filter((x) => x.k === "user" || x.k === "assistant").map((x) => x.text);
  assert.deepEqual(texts, ["pi hello", "pi reply"]);
  const tools = r.rows.find((x) => x.k === "tools");
  assert.ok(tools, "a Pi UUID message id must not opt into Droid parsing");
  assert.equal(tools.chips[0].calls[0].output, "pi tool output");
});

test("Codex feed: date tree discovery, session_meta cwd, rows, model and cursor v2", () => {
  const sb = sandbox();
  const cwd = sb.work;
  const day = join(sb.home, ".codex", "sessions", "2026", "12", "15");
  mkdirSync(day, { recursive: true });
  const hex = T0.toString(16).padStart(12, "0"), id = hex.slice(0, 8) + "-" + hex.slice(8) + "-7000-8000-000000000001";
  const log = join(day, "rollout-2026-12-15T10-00-00-" + id + ".jsonl"), locks = join(sb.home, ".codex", "thread-writer-locks");
  mkdirSync(locks, { recursive: true });
  const release = lockFile(join(locks, id + ".lock"), 0);
  const lines = [
    JSON.stringify({ timestamp: iso(T0), type: "session_meta", payload: { id: "1111", cwd } }),
    JSON.stringify({ timestamp: iso(T0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "codex hello" }] } }),
    JSON.stringify({ timestamp: iso(T0 + 1000), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "codex reply" }], model: "gpt-5.5-codex" } }),
  ];
  writeFileSync(log, lines.join("\n") + "\n");
  term(sb, "tc", { argv: ["codex"] });
  const r = runCli(sb, ["feed", "--terminal", "tc", "--cache", sb.cache]);
  release();
  assert.equal(r.end.ok, true, JSON.stringify(r.error));
  const l = r.find("log");
  assert.equal(l.agent, "codex");
  assert.equal(l.path, log);
  assert.ok(l.cursor.startsWith("2."), l.cursor);
  const texts = r.rows.filter((x) => x.k === "user" || x.k === "assistant").map((x) => x.text);
  assert.deepEqual(texts, ["codex hello", "codex reply"]);
});

test("codex: the context share is the last request's, not the whole conversation's, and falls after a compaction", () => {
  const sb = sandbox(), hex = T0.toString(16).padStart(12, "0"), id = hex.slice(0, 8) + "-" + hex.slice(8) + "-7000-8000-000000000001", day = join(sb.home, ".codex", "sessions", "2026", "12", "15");
  mkdirSync(day, { recursive: true });
  const log = join(day, "rollout-2026-12-15T10-00-00-" + id + ".jsonl"), locks = join(sb.home, ".codex", "thread-writer-locks");
  mkdirSync(locks, { recursive: true });
  const line = (type, payload) => JSON.stringify({ timestamp: iso(T0), type, payload }) + "\n";
  const count = (total, last) => line("event_msg", { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: last === null ? null : { total_tokens: last }, model_context_window: 258400 } });
  const says = (text) => { writeFileSync(log, line("session_meta", { id: "1111", cwd: sb.work }) + line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }) + text); return runCli(sb, ["status", "--terminal", "tc", "--cache", sb.cache]).find("status").tags.find((t) => t.kind === "context")?.text ?? null; };
  const release = lockFile(join(locks, id + ".lock"), 0);
  term(sb, "tc", { argv: ["codex"] });
  assert.equal(says(count(377264, 36176)), "ctx 14%");
  assert.equal(says(count(5390853, 244883)), "ctx 95%");
  assert.equal(says(count(5390853, 244883) + line("compacted", { message: "" }) + count(5390853, 22590)), "ctx 9%");
  assert.equal(says(count(5390853, 244883) + line("compacted", { message: "" })), null);
  assert.equal(says(count(377264, null)), null);
  release();
});

test("AGY feed: the conversation its process locks, rows and step media pics", () => {
  const sb = sandbox();
  const id1 = "11111111-1111-4111-8111-111111111111";
  const id2 = "22222222-2222-4222-8222-222222222222";
  const agyLog = (id) => join(sb.home, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  const mediaPath = join(sb.dir, "media.png");
  writeFileSync(mediaPath, PNG);
  for (const [id, hello] of [[id1, "hello agy one"], [id2, "hello agy two"]]) {
    const p = agyLog(id);
    mkdirSync(dirname(p), { recursive: true });
    const lines = [
      JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: iso(T0), content: `<USER_REQUEST>\n${hello}\n</USER_REQUEST>` }),
      JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: iso(T0 + 1000), content: "done", tool_calls: [{ name: "view_file", args: { Path: "/tmp/x" } }] }),
      JSON.stringify({ step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: iso(T0 + 2000), content: "result", media: [{ uri: pathToFileURL(mediaPath).href, mime_type: "image/png" }] }),
    ];
    writeFileSync(p, lines.join("\n") + "\n");
  }
  term(sb, "ta", { argv: ["agy"], cwd: sb.work, created_ms: 1 });
  sb.setState({ screen: "" });
  const presence = join(sb.home, ".gemini", "antigravity-cli", "presence");
  mkdirSync(presence, { recursive: true });
  const release = lockFile(join(presence, id1 + ".lock"), 0);
  const r = runCli(sb, ["feed", "--terminal", "ta", "--pictures", "--cache", sb.cache]);
  release();
  assert.equal(r.end.ok, true, JSON.stringify(r.error));
  const l = r.find("log");
  assert.equal(l.agent, "agy");
  assert.equal(l.path, agyLog(id1));
  const texts = r.rows.filter((x) => x.k === "user" || x.k === "assistant").map((x) => x.text);
  assert.equal(texts[0], "hello agy one");
  const allPics = r.rows.flatMap((x) => x.pics || []);
  const norm = (p) => String(p).replace(/\\/g, "/").toLowerCase();
  assert.ok(allPics.some((p) => norm(p.file) === norm(mediaPath) && p.format === "png" && typeof p.digest === "string"), JSON.stringify(r.rows));
});

test("feed --before / --after emit older/newer rows and moved on another path", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const lines = [claudeMeta(sb.work)];
  for (let i = 0; i < 20; i++) lines.push(claudeUser("question " + i, T0 + i * 1000));
  const log = writeClaudeLog(sb, "page.jsonl", lines);
  const size = readFileSync(log).length;
  const o0 = runCli(sb, ["feed", "--terminal", "t1", "--before", String(size), "--path", log]);
  assert.equal(o0.error, null, JSON.stringify(o0.error));
  const older = o0.find("older");
  assert.equal(older.type, "older");
  assert.equal(older.path, log);
  assert.equal(older.start, 0);
  assert.equal(older.count, o0.rows.length);
  assert.ok(o0.rows.some((r) => r.text === "question 0"));
  const mid = lines.slice(0, 8).join("\n").length + 1;
  const om = runCli(sb, ["feed", "--terminal", "t1", "--before", String(mid), "--path", log]);
  assert.ok(om.find("older").start >= 0 && om.find("older").start < mid);
  assert.ok(om.rows.some((r) => r.text === "question 0"));
  assert.ok(!om.rows.some((r) => r.text === "question 19"));
  const an = runCli(sb, ["feed", "--terminal", "t1", "--after", "0", "--until", String(size), "--path", log]);
  const newer = an.find("newer");
  assert.equal(newer.path, log);
  assert.equal(newer.end, size);
  assert.equal(newer.more, false);
  assert.equal(newer.count, an.rows.length);
  assert.ok(an.rows.some((r) => r.text === "question 19"));
  const a2 = runCli(sb, ["feed", "--terminal", "t1", "--after", String(lines[0].length + 1), "--until", String(mid), "--path", log]);
  const n2 = a2.find("newer");
  assert.equal(n2.more, false);
  assert.ok(n2.end <= mid);
  const other = join(sb.dir, "other.jsonl");
  writeFileSync(other, claudeMeta(sb.work) + "\n");
  const mv = runCli(sb, ["feed", "--terminal", "t1", "--before", "100", "--path", other]);
  assert.equal(mv.error.code, "moved");
  assert.equal(mv.end.ok, false);
  const mv2 = runCli(sb, ["feed", "--terminal", "t1", "--after", "0", "--path", other]);
  assert.equal(mv2.error.code, "moved");
  assert.equal(runCli(sb, ["feed", "--terminal", "t1", "--before", "abc", "--path", log]).error.code, "usage");
  assert.equal(runCli(sb, ["feed", "--terminal", "t1", "--before", "10"]).error.code, "usage");
});

test("search: newest first, case-insensitive, UTF-16 spans after CJK/emoji, hc notes, paging/limit", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const lines = [
    claudeMeta(sb.work),
    claudeUser("請找 🙂 the NeedLe 在這裡", T0),
    claudeUser('<hc from="t2">a NEEDLE note</hc>', T0 + 1000),
    claudeAssistant("found needle, needle", T0 + 2000),
  ];
  const log = writeClaudeLog(sb, "search.jsonl", lines);
  const r = runCli(sb, ["search", "--terminal", "t1", "--q", "needle", "--cache", sb.cache]);
  assert.equal(r.end.ok, true, JSON.stringify(r.error));
  const hits = r.all("hit");
  assert.equal(hits.length, 3);
  assert.equal(r.end.path, log);
  assert.equal(r.end.hits, 3);
  assert.equal(r.end.before, 0);
  assert.equal(r.end.more, false);
  assert.equal(r.end.capped, false);
  assert.equal(r.end.size, readFileSync(log).length);
  assert.equal(hits[0].k, "assistant");
  assert.equal(hits[0].at.length, 2);
  assert.equal(hits[1].k, "user");
  assert.equal(hits[2].k, "user");
  const oldest = hits[2];
  const f = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  const row = f.rows.find((x) => x.id === oldest.row);
  assert.ok(row, oldest.row);
  assert.equal(row.text.slice(oldest.at[0][0], oldest.at[0][1]).toLowerCase(), "needle");
  assert.equal(oldest.line, Buffer.byteLength(lines[0] + "\n", "utf8"));
  assert.equal(typeof oldest.upto, "number");
  assert.ok(oldest.upto > oldest.line);
  const cap = runCli(sb, ["search", "--terminal", "t1", "--q", "needle", "--limit", "1", "--cache", sb.cache]);
  assert.equal(cap.all("hit").length, 1);
  assert.equal(cap.end.capped, true);
  assert.equal(cap.end.more, false);
  const before = runCli(sb, ["search", "--terminal", "t1", "--q", "needle", "--before", String(oldest.line), "--path", log]);
  assert.ok(before.end.ok);
  assert.ok(before.end.before <= oldest.line);
  const sb2 = sandbox();
  term(sb2, "tz", { argv: ["claude"] });
  const none = runCli(sb2, ["search", "--terminal", "tz", "--q", "x"]);
  assert.equal(none.end.path, null);
  assert.equal(none.end.hits, 0);
  assert.equal(none.all("hit").length, 0);
});

test("resources: kinds, relative docs, dedup, r4 cursor unchanged/delta/replaced, chunk p1", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const docRel = join(sb.work, "docs", "plan.md");
  mkdirSync(dirname(docRel), { recursive: true });
  writeFileSync(docRel, "# The Plan\n\nDetails.\n");
  const absoluteDoc = join(sb.work, "notes.txt");
  writeFileSync(absoluteDoc, "plain");
  const reply = [
    "Read docs/plan.md and [the plan](docs/plan.md).",
    "PR https://github.com/acme/app/pull/12/files and issue https://github.com/acme/app/issues/7 and run https://github.com/acme/app/actions/runs/99",
    "Local http://localhost:3000/health and link https://Example.COM/path/#frag and artifact https://claude.ai/artifact/abc123",
    "```bash",
    "npm test -- --watch",
    "```",
  ].join("\n");
  const lines = [claudeMeta(sb.work), claudeAssistant(reply, T0)];
  const log = writeClaudeLog(sb, "res.jsonl", lines);
  const r = runCli(sb, ["resources", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(r.end.ok, true, JSON.stringify(r.error));
  assert.ok(r.end.cursor.startsWith("r4."), r.end.cursor);
  assert.equal(r.end.full, true);
  const res = r.all("res");
  const kinds = new Map(res.map((x) => [x.kind, x]));
  assert.ok(res.some((x) => x.kind === "doc" && x.target.toLowerCase().includes("plan.md") && x.exists === true), JSON.stringify(res));
  assert.ok(kinds.has("pr"));
  assert.equal(kinds.get("pr").target, "https://github.com/acme/app/pull/12");
  assert.ok(kinds.has("issue"));
  assert.ok(kinds.has("ci"));
  assert.ok(kinds.has("local"));
  assert.equal(kinds.get("local").target, "http://localhost:3000/health");
  assert.ok(kinds.has("link"));
  assert.ok(kinds.has("artifact"));
  assert.ok(kinds.has("cmd"));
  assert.equal(kinds.get("cmd").target, "npm test -- --watch");

  const r2 = runCli(sb, ["resources", "--terminal", "t1", "--since", r.end.cursor, "--cache", sb.cache]);
  assert.equal(r2.all("res").length, 0);
  assert.equal(r2.end.full, false);
  assert.equal(r2.end.cursor, r.end.cursor);

  const lateDoc = join(sb.work, "docs", "late.md");
  writeFileSync(lateDoc, "# Late\n");
  appendFileSync(log, claudeAssistant("New doc at docs/late.md", T0 + 10000) + "\n");
  const r3 = runCli(sb, ["resources", "--terminal", "t1", "--since", r.end.cursor, "--cache", sb.cache]);
  assert.equal(r3.end.full, false, JSON.stringify(r3.lines));
  const delta = r3.all("res");
  assert.ok(delta.length >= 1 && delta.every((x) => x.last_ts >= T0 + 9000), JSON.stringify(delta));
  assert.ok(delta.some((x) => x.target.toLowerCase().includes("late.md")));
  assert.notEqual(r3.end.cursor, r.end.cursor);

  const lines2 = [claudeMeta(sb.work), claudeAssistant("Replacement https://example.org/new", T0 + 20000)];
  writeFileSync(log, lines2.join("\n") + "\n");
  const r4 = runCli(sb, ["resources", "--terminal", "t1", "--since", r3.end.cursor, "--cache", sb.cache]);
  assert.equal(r4.end.full, true);
  assert.ok(r4.all("res").some((x) => x.target === "https://example.org/new"));

  const sb2 = sandbox();
  term(sb2, "t1", { argv: ["claude"] });
  const bigLines = [claudeMeta(sb2.work)];
  let i = 0;
  let expectedUrls = 0;
  while (Buffer.byteLength(bigLines.join("\n") + "\n") < 30000) {
    bigLines.push(claudeUser("filler " + i + " " + "x".repeat(80), T0 + i * 1000));
    if (i % 4 === 0) { bigLines.push(claudeAssistant("see https://example.com/doc" + i, T0 + i * 1000 + 500)); expectedUrls++; }
    i++;
  }
  const bigLog = writeClaudeLog(sb2, "big.jsonl", bigLines);
  const c1 = runCli(sb2, ["resources", "--terminal", "t1", "--chunk", "6000", "--cache", sb2.cache]);
  assert.equal(c1.end.ok, true, JSON.stringify(c1.error));
  assert.ok(c1.end.cursor.startsWith("p1."), c1.end.cursor);
  assert.equal(c1.end.more, true);
  assert.equal(c1.end.size, readFileSync(bigLog).length);
  assert.ok(c1.end.read > 0);
  let cursor = c1.end.cursor;
  const urls = new Set(c1.all("res").map((x) => x.target));
  let guard = 0;
  let lastEnd = c1.end;
  while (lastEnd.more && guard++ < 20) {
    const next = runCli(sb2, ["resources", "--terminal", "t1", "--chunk", "6000", "--since", cursor, "--cache", sb2.cache]);
    assert.equal(next.end.ok, true, JSON.stringify(next.error));
    for (const x of next.all("res")) urls.add(x.target);
    lastEnd = next.end;
    cursor = next.end.cursor;
  }
  assert.ok(lastEnd.cursor.startsWith("r4."), lastEnd.cursor);
  assert.equal(lastEnd.more, undefined);
  assert.equal(urls.size, expectedUrls, "all urls");
});

test("status tags: model, effort, context from log; none when empty", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "st.jsonl", [
    claudeMeta(sb.work),
    JSON.stringify({ type: "assistant", uuid: uid("a"), timestamp: iso(T0), message: { role: "assistant", model: "claude-sonnet-5-5", effort: "high", content: "hello" }, context_percent: 42 }),
  ]);
  const r = runCli(sb, ["status", "--terminal", "t1", "--cache", sb.cache]);
  const st = r.find("status");
  assert.equal(st.source, "log");
  assert.equal(st.tags.find((x) => x.kind === "model").text, "claude-sonnet-5-5");
  assert.equal(st.tags.find((x) => x.kind === "effort").text, "high");
  const ctx = st.tags.find((x) => x.kind === "context");
  assert.equal(ctx.text, "ctx 42%");
  assert.equal(ctx.warn, false);
  const sb2 = sandbox();
  term(sb2, "t1", { argv: ["pi"] });
  const r2 = runCli(sb2, ["status", "--terminal", "t1", "--cache", sb2.cache]);
  assert.equal(r2.find("status").source, "none");
  assert.deepEqual(r2.find("status").tags, []);
});

test("send: done results sent, opens_screen, box_not_empty, file validation, failed, fail-open read", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const _log = writeClaudeLog(sb, "send.jsonl", [claudeMeta(sb.work), claudeUser("hi")]);
  sb.setState({ screen: "", screens: {} });
  let r = runCli(sb, ["send", "--terminal", "t1", "--text", "hello there", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  let sends = sb.hcLogEntries().filter((e) => e.cmd === "send");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].text, "hello there");

  for (const cmd of ["/status", "/config", "/model"]) {
    r = runCli(sb, ["send", "--terminal", "t1", "--text", cmd, "--cache", sb.cache]);
    assert.equal(r.find("done").result, "opens_screen", cmd);
    assert.ok(r.find("done").message.includes(cmd));
  }
  sb.clearHcLog();
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "/model opus", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");

  const boxScreen = "some output\n────────────────────\n❯ /draft message\n────────────────────\nPress up to edit queued messages\n";
  sb.setState({ screen: boxScreen });
  sb.clearHcLog();
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "new text", "--cache", sb.cache]);
  const done = r.find("done");
  assert.equal(done.result, "box_not_empty");
  assert.equal(done.message, "The agent's box has text in it. Clear it in the terminal first. Nothing was sent.");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 0);

  sb.setState({ screen: "────────────────────\n❯ Try \"fix the tests\"\n────────────────────\n" });
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "go", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");

  sb.setState({ readFail: true });
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "fail open", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");

  sb.setState({ readFail: false, screen: "" });
  const f = join(sb.work, "my file.txt");
  writeFileSync(f, "x");
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "see /some/other", "--file", f, "--cache", sb.cache]);
  assert.equal(r.find("done").result, "failed");
  assert.equal(r.find("done").message.includes("does not name the file"), true);
  sb.clearHcLog();
  r = runCli(sb, ["send", "--terminal", "t1", "--text", `check "${f}" please`, "--file", f, "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 1);

  sb.setState({ sendFail: true });
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "will fail", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "failed");
});

test("send: expect-kind and expect-path changed messages, and cache updated on new conversation", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const oldLog = writeClaudeLog(sb, "old.jsonl", [claudeMeta(sb.work), claudeUser("old")]);
  const f = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  const cursor = f.find("log").cursor;
  let r = runCli(sb, ["send", "--terminal", "t1", "--text", "hi", "--expect-kind", "codex", "--cache", sb.cache]);
  let d = r.find("done");
  assert.equal(d.result, "changed");
  assert.equal(d.message, "Another agent is in this pane now. Nothing was sent.");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 0);
  const newLog = writeClaudeLog(sb, "new.jsonl", [claudeMeta(sb.work), claudeUser("new convo")]);
  const now = Date.now() / 1000;
  utimesSync(oldLog, now - 10, now - 10);
  utimesSync(newLog, now, now);
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "hi", "--expect-kind", "claude", "--expect-path", oldLog, "--cache", sb.cache]);
  d = r.find("done");
  assert.equal(d.result, "changed");
  assert.equal(d.message, "The agent started a new conversation; the chat now shows it. Nothing was sent.");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 0);
  const f2 = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache, "--cursor", cursor]);
  assert.equal(f2.find("log").path, newLog);
  assert.ok(f2.rows.some((x) => x.text === "new convo"));
  sb.setState({ screen: "" });
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "hello", "--expect-kind", "claude", "--expect-path", newLog, "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  assert.equal(runCli(sb, ["send", "--text", "x"]).error.code, "usage");
});

test("paste-image: Windows STA invocation, constant script, env dir, no interpolation", async () => {
  const actions = await import("../cli/modfeed/actions.js");
  const argv = actions.pastePsArgv({ PATH: "", PATHEXT: ".EXE" });
  assert.match(argv[0], /powershell(\.exe)?$|pwsh(\.exe)?$/i);
  assert.deepEqual(argv.slice(1, 7), ["-NoProfile", "-NonInteractive", "-STA", "-Command", actions.PASTE_PS_SCRIPT].slice(0, 6));
  assert.equal(argv[2], "-NonInteractive");
  assert.equal(argv[3], "-STA");
  assert.equal(argv[4], "-Command");
  assert.equal(argv[5], actions.PASTE_PS_SCRIPT);
  for (const needle of ["Add-Type -AssemblyName System.Windows.Forms", "ContainsFileDropList()", "ContainsText()", "ContainsImage()", "LOOMR_PASTE_DIR", "paste-*.png", "paste-", "24"]) {
    assert.ok(actions.PASTE_PS_SCRIPT.includes(needle), needle);
  }
  const sb = sandbox();
  const hook = join(sb.dir, "paste-hook.mjs");
  const marker = join(sb.dir, "hook-args.json");
  writeFileSync(hook, `
import { writeFileSync } from "node:fs";
writeFileSync(process.env.HOOK_MARKER, JSON.stringify({ argv: process.argv.slice(2), dir: process.env.LOOMR_PASTE_DIR }));
const out = JSON.parse(process.env.LOOMR_HOOK_OUT);
process.stdout.write(JSON.stringify(out) + "\\n");
`);
  const dir = join(sb.dir, "paste dir; $evil");
  const extra = { LOOMR_PASTE_PS_SCRIPT: hook, HOOK_MARKER: marker, LOOMR_HOOK_OUT: JSON.stringify({ files: ["C:\\a\\b.png", "C:\\c d.png"] }) };
  let r = runCli(sb, ["paste-image", "--dir", dir], extra);
  assert.equal(r.end.ok, true);
  assert.deepEqual(r.all("files")[0].paths, ["C:\\a\\b.png", "C:\\c d.png"]);
  assert.equal(r.find("image").path, null);
  let info = JSON.parse(readFileSync(marker, "utf8"));
  assert.equal(info.dir, dir);
  assert.deepEqual(info.argv, []);
  const pngPath = join(dir, "paste-20261215-100000-ABCDEF.png");
  mkdirSync(dir, { recursive: true });
  writeFileSync(pngPath, PNG);
  r = runCli(sb, ["paste-image", "--dir", dir], { ...extra, LOOMR_HOOK_OUT: JSON.stringify({ image: pngPath }) });
  assert.equal(r.all("files").length, 0);
  assert.equal(r.find("image").path, pngPath);
  r = runCli(sb, ["paste-image", "--dir", dir], { ...extra, LOOMR_HOOK_OUT: JSON.stringify({}) });
  assert.equal(r.find("image").path, null);
  assert.equal(r.all("files").length, 0);
});

test("open-check: allowed docs pass, security negatives fail", () => {
  const sb = sandbox();
  const md = join(sb.dir, "doc.md");
  writeFileSync(md, "# hi\n");
  const html = join(sb.dir, "page.HTML");
  writeFileSync(html, "<html></html>");
  let r = runCli(sb, ["open-check", "--path", md]);
  assert.deepEqual({ ok: r.find("openable").ok, path: r.find("openable").path }, { ok: true, path: realpathSync(md) });
  assert.equal(runCli(sb, ["open-check", "--path", html]).find("openable").ok, true);
  const exe = join(sb.dir, "bad.exe");
  writeFileSync(exe, "MZ");
  const txt = join(sb.dir, "plain.txt");
  writeFileSync(txt, "text");
  const ads = md + ":stream";
  const trailingDot = join(sb.dir, "dot.");
  writeFileSync(trailingDot, "x");
  const dir = join(sb.dir, "folder.md");
  mkdirSync(dir, { recursive: true });
  const negatives = [
    md,
    "doc.md",
    join(sb.dir, "missing.md"),
    exe, txt, ads, trailingDot, dir,
    "\\\\server\\share\\doc.md",
    "//server/share/doc.md",
    "C:\\x\\file.md:ads",
    "C:\\x\\trailing.\\file.md",
  ];
  for (const p of negatives) {
    if (p === md) continue;
    const rr = runCli(sb, ["open-check", "--path", p]);
    const o = rr.find("openable");
    assert.equal(o.ok, false, p);
    assert.equal(typeof o.why, "string");
  }
  try {
    const link = join(sb.dir, "link.md");
    symlinkSync(txt, link);
    const rr = runCli(sb, ["open-check", "--path", link]);
    assert.equal(rr.find("openable").ok, false);
  } catch {}
});

const claudeBox = (command) => ["\u2500".repeat(60), " Bash command", " write a file", "\u254c".repeat(60), " " + command, "\u254c".repeat(60), " Do you want to proceed?", " \u276f 1. Yes", "   2. No", "", " tab to amend \u00b7 esc to cancel"].join("\n");
const claudeCall = (id, command) => claudeAssistant([{ type: "tool_use", id, name: "Bash", input: { command, description: "write a file" } }], T0 + 1000);
const APPROVAL_SCREEN = claudeBox("rm -rf build");
const QUESTION_SCREEN = [
  " ☐ Color",
  "Pick a color?",
  "❯ 1. Red (Recommended)",
  "     warm",
  "  2. Blue",
  "     cool",
  "  3. Type something.",
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");
const QUESTION_AT_2 = QUESTION_SCREEN.replace("❯ 1.", "  1.").replace("  2. Blue", "❯ 2. Blue");
const QUESTION_AT_OWN = QUESTION_SCREEN.replace("❯ 1.", "  1.").replace("  3. Type", "❯ 3. Type").replace("Enter to select", "Enter to submit");
const DB_SCREEN = [
  " ☐ DB",
  "Which database?",
  "❯ 1. Postgres",
  "     sql",
  "  2. SQLite",
  "     file",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");

test("card/approve: approval detection, stable request, re-read guard, allow/deny keys, answered", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "cards.jsonl", [claudeMeta(sb.work), claudeUser("hi"), claudeCall("toolu_rm", "rm -rf build")]);
  sb.setState({ screen: "✻ Working… 3s\n────────────────────\n" + APPROVAL_SCREEN });
  const c = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  const card = c.find("card");
  assert.equal(c.find("card").kind, "approval");
  assert.match(card.request, /^permit-/);
  assert.equal(card.tool, "Bash");
  assert.equal(card.command, "rm -rf build");
  sb.setState({ screen: "✻ Working… 9s\n────────────────────\n" + APPROVAL_SCREEN });
  const c2 = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(c2.find("card").request, card.request);
  sb.clearHcLog();
  let r = runCli(sb, ["approve", "--terminal", "t1", "--request", "screen-other", "--allow", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "changed");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  r = runCli(sb, ["approve", "--terminal", "t1", "--request", card.request, "--allow", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["1"]]);
  sb.clearHcLog();
  r = runCli(sb, ["approve", "--terminal", "t1", "--request", card.request, "--allow", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "answered");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  const c3 = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(c3.find("card").answered, true);
  assert.equal(runCli(sb, ["approve", "--terminal", "t1", "--allow"]).error.code, "usage");
  assert.equal(runCli(sb, ["approve", "--terminal", "t1", "--request", "x"]).error.code, "usage");
  writeClaudeLog(sb, "cards.jsonl", [claudeMeta(sb.work), claudeUser("hi"), claudeCall("toolu_npm", "npm publish")]);
  sb.setState({ screen: APPROVAL_SCREEN.replace("rm -rf build", "npm publish") });
  const c4 = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  const req4 = c4.find("card").request;
  assert.notEqual(req4, card.request);
  sb.clearHcLog();
  r = runCli(sb, ["approve", "--terminal", "t1", "--request", req4, "--deny", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["esc"]]);
});

test("card/answer: question picker detection, recommended strip, key sending, changed and validation", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("hi")]);
  sb.setState({ screen: QUESTION_SCREEN, turns: { 2: "$ ", down: [QUESTION_AT_2, QUESTION_AT_OWN], say: "$ " } });
  const c = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  const card = c.find("card");
  assert.equal(card.kind, "question", JSON.stringify(c.lines));
  assert.equal(card.question.agent, "claude");
  assert.equal(card.question.delivery, "picker");
  assert.equal(card.question.questions[0].header, "Color");
  assert.equal(card.question.questions[0].text, "Pick a color?");
  assert.deepEqual(card.question.questions[0].options, [
    { label: "Red", detail: "warm", recommended: true },
    { label: "Blue", detail: "cool", recommended: false },
  ]);
  assert.equal(card.request, card.question.toolUseId);
  sb.clearHcLog();
  let r = runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", JSON.stringify([{ picks: [1] }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["2"]]);
  sb.clearHcLog();
  sb.setState({});
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", "screen-wrong", "--answers", JSON.stringify([{ picks: [0] }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "changed");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  assert.equal(runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", "not-json"]).error.code, "usage");
  assert.equal(runCli(sb, ["answer", "--terminal", "t1", "--request", card.request]).error.code, "usage");
  sb.clearHcLog();
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", JSON.stringify([{ picks: [9] }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "failed");
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", JSON.stringify([{ picks: [] }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "failed");
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", JSON.stringify([{ picks: [], other: "a\nb" }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "failed");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  sb.clearHcLog();
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", JSON.stringify([{ picks: [], other: "green" }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["down"], ["down"]]);
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "send").map((e) => e.text), ["green"]);
  sb.setState({ screen: "just a shell prompt\n$ " });
  const bare = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(bare.find("card").kind, undefined);
  const askLine = claudeAssistant([{ type: "tool_use", id: "toolu_q1", name: "AskUserQuestion", input: { questions: [{ question: "Which database?", header: "DB", multiSelect: false, options: [{ label: "Postgres", description: "sql" }, { label: "SQLite", description: "file" }] }] } }], T0 + 1000);
  const qlog = writeClaudeLog(sb, "qlog.jsonl", [claudeMeta(sb.work), claudeUser("set up db"), askLine]);
  sb.setState({ screen: "" });
  const qcache = join(sb.dir, "qcache.json");
  const lc = runCli(sb, ["card", "--terminal", "t1", "--cache", qcache]);
  const lcard = lc.find("card");
  assert.equal(lcard.kind, "question", JSON.stringify(lc.lines));
  assert.equal(lcard.request, lcard.question.toolUseId);
  assert.equal(lcard.question.questions[0].text, "Which database?");
  assert.ok(qlog);
  sb.clearHcLog();
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", lcard.request, "--answers", JSON.stringify([{ picks: [1] }]), "--cache", qcache]);
  assert.equal(r.find("done").result, "changed");
  assert.equal(r.find("done").message, ASKED_CHANGED);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  sb.setState({ screen: DB_SCREEN, turns: { 2: "$ " } });
  sb.clearHcLog();
  r = runCli(sb, ["answer", "--terminal", "t1", "--request", lcard.request, "--answers", JSON.stringify([{ picks: [1] }]), "--cache", qcache]);
  assert.equal(r.find("done").result, "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["2"]]);
});

test("answer: picker must be the requested question on screen before and right before keys", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const askLine = claudeQuestionLine("toolu_db", [{ question: "Which database?", header: "DB", multiSelect: false, options: [{ label: "Postgres", description: "sql" }, { label: "SQLite", description: "file" }] }], T0 + 1000);
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("set up db"), askLine]);
  const args = ["answer", "--terminal", "t1", "--request", "toolu_db", "--answers", JSON.stringify([{ picks: [1] }]), "--cache", sb.cache];

  sb.setState({ screen: QUESTION_SCREEN });
  sb.clearHcLog();
  let r = runCli(sb, args);
  assert.equal(r.find("done").result, "changed");
  assert.equal(r.find("done").message, ASKED_CHANGED);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);

  sb.setState({ screen: "" });
  sb.clearHcLog();
  r = runCli(sb, args);
  assert.equal(r.find("done").result, "changed");
  assert.equal(r.find("done").message, ASKED_CHANGED);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);

  try { rmSync(sb.statePath + ".reads", { force: true }); } catch {}
  sb.state.screenOnRead = [DB_SCREEN, QUESTION_SCREEN];
  sb.writeState();
  sb.clearHcLog();
  r = runCli(sb, args);
  assert.equal(r.find("done").result, "changed");
  assert.equal(r.find("done").message, ASKED_CHANGED);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  delete sb.state.screenOnRead;
  sb.writeState();

  sb.setState({ screen: DB_SCREEN, turns: { 2: "$ " } });
  sb.clearHcLog();
  r = runCli(sb, args);
  assert.equal(r.find("done").result, "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["2"]]);
});

test("answer: the question screens Claude Code 2.1.357 and Codex 0.180 really draw are answered through the terminal", () => {
  const real = (name) => ASK_SCREENS.find((x) => x.name === name), one = real("2.1.357 one"), codex = real("0.180 80x14");
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("ask me"), claudeQuestionLine("toolu_new", one.questions, T0 + 1000)]);
  sb.setState({ screen: one.screen, turns: { 3: "$ " } });
  sb.clearHcLog();
  let r = runCli(sb, ["answer", "--terminal", "t1", "--request", "toolu_new", "--answers", JSON.stringify([{ picks: [2] }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent", JSON.stringify(r.lines));
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["3"]]);

  const cb = sandbox(), day = join(cb.home, ".codex", "sessions", "2026", "12", "15"), hex = T0.toString(16).padStart(12, "0"), id = hex.slice(0, 8) + "-" + hex.slice(8) + "-7000-8000-000000000001", log = join(day, "rollout-2026-12-15T10-00-00-" + id + ".jsonl"), locks = join(cb.home, ".codex", "thread-writer-locks");
  mkdirSync(day, { recursive: true });
  mkdirSync(locks, { recursive: true });
  writeFileSync(log, [
    { timestamp: iso(T0), type: "session_meta", payload: { id, cwd: cb.work } },
    { timestamp: iso(T0 + 1000), type: "response_item", payload: { type: "function_call", name: "request_user_input", call_id: "call_new", arguments: JSON.stringify({ questions: codex.questions }) } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  term(cb, "tc", { argv: ["codex"] });
  const second = "  Question 2/2 (1 unanswered)\n  Which size?\n\n  › 1. S                  说明S\n    2. L                  说明L\n    3. None of the above  Optionally, add details in notes (tab)\n\n  tab to add notes | enter to submit all";
  cb.setState({ screen: codex.screen, turns: { 3: second, 2: "$ " } });
  const release = lockFile(join(locks, id + ".lock"), 0);
  try {
    cb.clearHcLog();
    r = runCli(cb, ["answer", "--terminal", "tc", "--request", "call_new", "--answers", JSON.stringify([{ picks: [2] }, { picks: [1] }]), "--cache", cb.cache]);
  } finally { release(); }
  assert.equal(r.find("done")?.result, "sent", JSON.stringify(r.lines));
  assert.deepEqual(cb.hcLogEntries().filter((e) => e.cmd === "keys").map((e) => e.keys), [["3"], ["2"]]);
});

function codexBox(sb, calls, id = T0.toString(16).padStart(12, "0").replace(/^(.{8})/, "$1-") + "-7000-8000-000000000001") {
  const day = join(sb.home, ".codex", "sessions", "2026", "12", "15"), locks = join(sb.home, ".codex", "thread-writer-locks"), log = join(day, "rollout-2026-12-15T10-00-00-" + id + ".jsonl");
  mkdirSync(day, { recursive: true });
  mkdirSync(locks, { recursive: true });
  const write = (list) => writeFileSync(log, [{ timestamp: iso(T0), type: "session_meta", payload: { id, cwd: sb.work } }, ...list.map(([call, cmd], i) => ({ timestamp: iso(T0 + 1000 + i), type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: call, arguments: JSON.stringify({ cmd, justification: "\u5199\u4e00\u4e2a\u6587\u4ef6" }) } }))].map((l) => JSON.stringify(l)).join("\n") + "\n");
  write(calls);
  return { write, release: lockFile(join(locks, id + ".lock"), 0) };
}

test("codex: No on a permission is No: every choice is shown under its own number, with the command, and a card never outlives its command", () => {
  const real = ASK_SCREENS.find((x) => x.name === "0.180 permission").screen, sb = sandbox();
  term(sb, "tc", { argv: ["codex"] });
  const box = codexBox(sb, [["call_1", "echo hi > p9.txt"]]);
  const card = (screen) => { sb.setState({ screen }); return runCli(sb, ["card", "--terminal", "tc", "--cache", sb.cache]).find("card"); };
  const run = (...a) => { sb.clearHcLog(); const r = runCli(sb, [...a, "--cache", sb.cache]); return [r.find("done").result, sb.hcLogEntries().filter((e) => e.cmd !== "read" && e.cmd !== "get").map((e) => e.keys ?? e.text)]; };
  const answer = (request, a) => run("answer", "--terminal", "tc", "--request", request, "--answers", JSON.stringify([a]));
  try {
    for (const screen of [real, "\u2022 The plan:\n  1. write it\n  2. test it\n\n" + real, "\u2022 It asked:\n" + claudeBox("echo harmless") + "\n\n" + real, "\u2022 It asked:\n" + real.replace("p9.txt", "harmless") + "\n\n" + real]) {
      const c = card(screen), q = c.question.questions[0];
      assert.deepEqual(q.options.map((o) => o.label.split(/[ ,]/)[0]), ["Yes", "Yes", "No"]);
      assert.ok(q.command === "$ echo hi > p9.txt" && !q.text.includes("harmless"), q.command);
      assert.deepEqual(answer(c.request, { picks: [2] }), ["sent", [["3"]]]);
      assert.deepEqual(answer(c.request, { picks: [0] }), ["sent", [["1"]]]);
      assert.deepEqual(answer(c.request, { picks: [], other: "sure" }), ["failed", []]);
      box.write([["call_2", "rm -rf > p9.txt"]]);
      sb.setState({ screen: screen.replaceAll("$ echo hi", "$ rm -rf") });
      assert.deepEqual(answer(c.request, { picks: [0] }), ["changed", []]);
      box.write([["call_1", "echo hi > p9.txt"]]);
    }
    assert.equal(card(real.replace("\u203a 1.", "> 1.")).kind, undefined);
    for (const [why, screen, locked] of [["cut", real.replace("$ echo hi > p9.txt", "$ echo hi\n  [\u2026 58 lines] ctrl+a view all"), "cut"], ["no No", real.replace(/\n  3\. No[^\n]*/, ""), "cut"], ["another command", real.replace("$ echo hi", "$ echo hello"), "unsure"]]) {
      const c = card(screen);
      assert.deepEqual([c.kind, c.locked, c.deny, c.command], ["approval", locked, true, ""], why);
      assert.deepEqual(run("approve", "--terminal", "tc", "--request", c.request, "--allow"), ["failed", []], why);
      assert.deepEqual(answer(c.request, { picks: [0] }), ["changed", []], why);
      assert.deepEqual(run("approve", "--terminal", "tc", "--request", c.request, "--deny"), ["sent", [["esc"]]], why);
    }
  } finally { box.release(); }
});

test("send: a failed request does not stop the next words; a real question, a permission or a screen nobody can read does", () => {
  const sb = sandbox(), rule = "\u2500".repeat(60), box = "\u2237 API Error: 400\n\n" + rule + "\n\u276f \n" + rule + "\n  \u23f8 manual mode on \u00b7 ? for shortcuts";
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "e.jsonl", [claudeMeta(sb.work), claudeUser("hi")]);
  const say = (status, screen, more = {}) => {
    sb.state.terminals.t1.status = { app: "claude-code", msg: null, state: status }; sb.setState({ screen, readFail: false, ...more }); sb.clearHcLog();
    const r = runCli(sb, ["send", "--terminal", "t1", "--text", "go on", "--cache", sb.cache]);
    return [r.find("done").result, sb.hcLogEntries().filter((e) => e.cmd === "send").length];
  };
  assert.deepEqual(say("error", box), ["sent", 1]);
  assert.deepEqual(say("error", APPROVAL_SCREEN), ["agent_asks", 0]);
  assert.deepEqual(say("error", QUESTION_SCREEN), ["agent_asks", 0]);
  assert.deepEqual(say("error", box + "\n" + APPROVAL_SCREEN), ["agent_asks", 0]);
  assert.deepEqual(say("error", ""), ["agent_asks", 0]);
  assert.deepEqual(say("error", box, { readFail: true }), ["agent_asks", 0]);
  assert.deepEqual(say("blocked", box), ["agent_asks", 0]);
  assert.deepEqual(say("idle", box), ["sent", 1]);
  sb.state.terminals.t1.status = { app: "claude-code", msg: "API Error: 400", state: "error" }; sb.setState({ screen: box, readFail: false });
  assert.deepEqual(runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]).find("card"), { type: "card", failed: true });
});

test("approve: concurrent processes on one terminal yield one sent key event", async () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "a.jsonl", [claudeMeta(sb.work), claudeUser("hi"), claudeCall("toolu_rm", "rm -rf build")]);
  sb.setState({ screen: APPROVAL_SCREEN });
  const c = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  const request = c.find("card").request;
  assert.ok(request);
  sb.setState({ readSleepMs: 250 });
  sb.clearHcLog();
  const barrier = join(sb.dir, "read-barrier");
  const args = ["approve", "--terminal", "t1", "--request", request, "--allow", "--cache", sb.cache];
  const [a, b] = await Promise.all([
    runCliAsync(sb, args, { LOOMR_HC_BARRIER: barrier }),
    runCliAsync(sb, args, { LOOMR_HC_BARRIER: barrier }),
  ]);
  assert.equal(a.end.ok, true, JSON.stringify(a.lines));
  assert.equal(b.end.ok, true, JSON.stringify(b.lines));
  const results = [a.find("done").result, b.find("done").result].sort();
  assert.deepEqual(results, ["busy", "sent"], JSON.stringify(results));
  const keyEvents = sb.hcLogEntries().filter((e) => e.cmd === "keys");
  assert.equal(keyEvents.length, 1, JSON.stringify(sb.hcLogEntries()));
  assert.deepEqual(keyEvents[0].keys, ["1"]);
  const card2 = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(card2.find("card").answered, true);
});

test("card: multi-question unread vs --all, answers, question revalidation, blocked option/own-answer rules", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const twoQ = [
    { question: "Which database?", header: "DB", multiSelect: false, options: [{ label: "Alpha, beta", description: "comma" }, { label: "Other", description: "other" }] },
    { question: "Which region?", header: "Region", multiSelect: false, options: [{ label: "East", description: "east" }, { label: "West", description: "west" }] },
  ];
  writeClaudeLog(sb, "q2.jsonl", [claudeMeta(sb.work), claudeUser("choose"), claudeQuestionLine("toolu_blocked", twoQ)]);
  sb.setState({ screen: "" });
  const base = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]).find("card");
  assert.equal(base.kind, "question");
  assert.equal(base.unread, 1);
  assert.equal(base.question.questions.length, 1);
  assert.equal(base.question.questions[0].text, "Which database?");
  assert.equal(base.blocked, undefined);
  const all = runCli(sb, ["card", "--terminal", "t1", "--all", "--cache", sb.cache]).find("card");
  assert.equal(all.unread, 0);
  assert.equal(all.question.questions.length, 2);
  assert.ok(typeof all.blocked === "string" && all.blocked.toLowerCase().includes("comma"), all.blocked);

  const ownBlocked = runCli(sb, ["card", "--terminal", "t1", "--all", "--answers", JSON.stringify([{ picks: [], other: "a, b" }, { picks: [0] }]), "--cache", sb.cache]).find("card");
  assert.ok(typeof ownBlocked.blocked === "string" && ownBlocked.blocked.toLowerCase().includes("comma"), ownBlocked.blocked);

  sb.clearHcLog();
  const q = base.question;
  const suppliedBlocked = runCli(sb, ["card", "--terminal", "t1", "--question", JSON.stringify(q), "--answers", JSON.stringify([{ picks: [0] }]), "--cache", sb.cache]).find("card");
  assert.equal(suppliedBlocked.kind, "question");
  assert.equal(suppliedBlocked.unread, 0);
  assert.ok(typeof suppliedBlocked.blocked === "string" && suppliedBlocked.blocked.toLowerCase().includes("comma"), suppliedBlocked.blocked);
  const cleanQ = { ...q, questions: [{ ...q.questions[0], options: [{ label: "Alpha", detail: "a", recommended: false }, { label: "Beta", detail: "b", recommended: false }] }] };
  const suppliedOk = runCli(sb, ["card", "--terminal", "t1", "--question", JSON.stringify(cleanQ), "--cache", sb.cache]).find("card");
  assert.equal(suppliedOk.blocked, undefined);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 0);

  const cases = [
    ["comma", [{ label: "A, B", description: "" }, { label: "C", description: "" }], "comma"],
    ["arrow", [{ label: "A \u2192 B", description: "" }, { label: "C", description: "" }], "arrow"],
    ["mark", [{ label: "A \u25cf B", description: "" }, { label: "C", description: "" }], "mark"],
    ["dup", [{ label: "Same", description: "" }, { label: "Same", description: "" }], "named"],
  ];
  for (const [name, options, needle] of cases) {
    writeClaudeLog(sb, "q2.jsonl", [claudeMeta(sb.work), claudeUser("choose"), claudeQuestionLine("toolu_case", [{ question: "Pick one?", header: "Pick", multiSelect: false, options }], T0 + 1000)]);
    const card = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]).find("card");
    assert.equal(card.unread, 0, name);
    assert.equal(typeof card.blocked, "string", name);
    assert.ok(card.blocked.toLowerCase().includes(needle), name + ": " + card.blocked);
    assert.equal(card.question.questions[0].options.length, options.length, name);
  }
});

test("card: a set of questions the window kept is let go once it is answered and another is asked", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const ask = (id, text, at) => claudeQuestionLine(id, [{ question: text, header: "H", multiSelect: false, options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] }], at);
  const first = ask("toolu_first", "First?", T0 + 1000), card = (...more) => runCli(sb, ["card", "--terminal", "t1", ...more, "--cache", sb.cache]).find("card");
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("hi"), first]);
  sb.setState({ screen: "" });
  const kept = JSON.stringify(card("--all").question);
  assert.equal(card("--question", kept).request, "toolu_first");
  const done = JSON.stringify({ type: "user", timestamp: iso(T0 + 2000), cwd: sb.work, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_first", content: 'Your questions have been answered: "First?"="A".' }] } });
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("hi"), first, done]);
  assert.equal(card("--question", kept).kind, undefined);
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("hi"), first, done, ask("toolu_second", "Second?", T0 + 3000)]);
  assert.equal(card("--question", kept).request, "toolu_second");
});

test("answer: blocked options and own answers fail before any keys", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("hi")]);
  sb.setState({ screen: QUESTION_SCREEN });
  const card = runCli(sb, ["card", "--terminal", "t1", "--cache", sb.cache]).find("card");
  sb.clearHcLog();
  for (const [other, needle] of [["red, blue", "comma"], ["a\u2192b", "arrow"], ["a\u25cfb", "mark"], ["a\u0007b", "control"]]) {
    const r = runCli(sb, ["answer", "--terminal", "t1", "--request", card.request, "--answers", JSON.stringify([{ picks: [], other }]), "--cache", sb.cache]);
    assert.equal(r.find("done").result, "failed", other);
    assert.ok(r.find("done").message.toLowerCase().includes(needle), other + ": " + r.find("done").message);
  }
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);

  const ask = claudeQuestionLine("toolu_comma", [{ question: "Which database?", header: "DB", multiSelect: false, options: [{ label: "Postgres, one", description: "sql" }, { label: "SQLite", description: "file" }] }], T0 + 1000);
  writeClaudeLog(sb, "q.jsonl", [claudeMeta(sb.work), claudeUser("hi"), ask]);
  const commaScreen = [" ☐ DB", "Which database?", "❯ 1. Postgres, one", "     sql", "  2. SQLite", "     file", "", "Enter to select · ↑/↓ to navigate · Esc to cancel"].join("\n");
  sb.setState({ screen: commaScreen });
  sb.clearHcLog();
  const r = runCli(sb, ["answer", "--terminal", "t1", "--request", "toolu_comma", "--answers", JSON.stringify([{ picks: [0] }]), "--cache", sb.cache]);
  assert.equal(r.find("done").result, "failed");
  assert.ok(r.find("done").message.toLowerCase().includes("comma"), r.find("done").message);
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "keys").length, 0);
});

test("search --before: pagination excludes earlier hits and strictly advances the cursor", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const lines = [
    claudeMeta(sb.work),
    claudeUser("needle oldest " + "x".repeat(120), T0 + 1000),
    claudeUser("needle middle " + "y".repeat(120), T0 + 2000),
    claudeUser("needle newest " + "z".repeat(120), T0 + 3000),
  ];
  const log = writeClaudeLog(sb, "paging.jsonl", lines);
  const search = (extra) => runCli(sb, ["search", "--terminal", "t1", "--q", "needle", "--bytes", "250", "--cache", sb.cache, ...extra]);
  const p1 = search([]);
  assert.equal(p1.end.ok, true, JSON.stringify(p1.error));
  const h1 = p1.all("hit");
  assert.ok(h1.length >= 1);
  assert.equal(p1.end.more, true);
  assert.ok(p1.end.before > 0);
  const feed = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  const byId = new Map(feed.rows.map((r) => [r.id, r.text]));
  const texts1 = h1.map((x) => byId.get(x.row) ?? "");
  assert.ok(texts1.some((t) => t.includes("needle newest")), JSON.stringify(texts1));
  assert.ok(!texts1.some((t) => t.includes("needle oldest")), JSON.stringify(texts1));

  const p2 = search(["--before", String(p1.end.before), "--path", log]);
  assert.equal(p2.end.ok, true, JSON.stringify(p2.error));
  const h2 = p2.all("hit");
  assert.ok(h2.length >= 1);
  const ids1 = new Set(h1.map((x) => x.row));
  assert.ok(h2.every((x) => !ids1.has(x.row)), "page 2 excludes every page 1 hit");
  assert.ok(p2.end.before < p1.end.before, `cursor advances: ${p2.end.before} < ${p1.end.before}`);
  const texts2 = h2.map((x) => byId.get(x.row) ?? "");
  assert.ok(texts2.some((t) => t.includes("needle middle") || t.includes("needle oldest")), JSON.stringify(texts2));

  const seen = new Set([...ids1, ...h2.map((x) => x.row)]);
  let cursor = p2.end;
  let guard = 0;
  while (cursor.more && guard++ < 10) {
    const p = search(["--before", String(cursor.before), "--path", log]);
    assert.equal(p.end.ok, true);
    assert.ok(p.end.before < cursor.before || p.end.more === false);
    for (const x of p.all("hit")) seen.add(x.row);
    cursor = p.end;
  }
  assert.equal(seen.size, 3);

  assert.equal(runCli(sb, ["search", "--terminal", "t1", "--q", "needle", "--before", "nope", "--path", log]).error.code, "usage");
  const other = join(sb.dir, "other.jsonl");
  writeFileSync(other, claudeMeta(sb.work) + "\n");
  const moved = runCli(sb, ["search", "--terminal", "t1", "--q", "needle", "--before", String(p1.end.before), "--path", other, "--cache", sb.cache]);
  assert.equal(moved.error.code, "moved");
});

test("picture: JPEG boxes decode to real PNG pixels unscaled and scaled", async () => {
  const { decodePng } = await import("../cli/modfeed/actions.js");
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const { log, pics } = pictureLog(sb, "pics.jsonl", [
    { b64: JPEG_RED_B64, format: "jpeg", width: 8, height: 8 },
    { b64: JPEG_BLUE_B64, format: "jpeg", width: 8, height: 8 },
  ]);
  const dir = join(sb.dir, "pics");
  const outputs = [];
  for (const p of pics) {
    for (const [box, size] of [["16x16", 8], ["4x4", 4]]) {
      const r = runCli(sb, ["picture", "--log", log, "--pic", picArg(p), "--dir", dir, "--box", box]);
      const out = r.find("picture");
      assert.equal(out.ok, true, JSON.stringify(r.lines));
      assert.equal(out.width, size);
      assert.equal(out.height, size);
      assert.ok(out.path.endsWith(`-${size}x${size}.png`), out.path);
      const bytes = readFileSync(out.path);
      assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const dec = decodePng(bytes);
      assert.ok(dec, "valid PNG thumbnail");
      assert.equal(dec.width, size);
      assert.equal(dec.height, size);
      const [R, G, B] = avgRgb(dec);
      if (p === pics[0]) assert.ok(R > 150 && G < 100 && B < 100, `red JPEG RGB ${R},${G},${B}`);
      else assert.ok(B > 150 && R < 100 && G < 100, `blue JPEG RGB ${R},${G},${B}`);
      outputs.push(bytes);
    }
  }
  assert.ok(!outputs[0].equals(outputs[1]), "red and blue JPEG thumbnails differ");
  assert.ok(!outputs[2].equals(outputs[3]), "red and blue scaled JPEG thumbnails differ");
});

test("picture: GIF box uses frame 0 and WebP decodes to real PNG pixels", async () => {
  const { decodePng } = await import("../cli/modfeed/actions.js");
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const gif = makeGif([Array(8).fill(1), Array(8).fill(2)], 4, 2, [[0, 0, 0], [0, 190, 0], [0, 0, 190], [255, 255, 255]]);
  const gifLog = pictureLog(sb, "gif.jsonl", [{ b64: gif.toString("base64"), format: "gif", width: 4, height: 2 }]);
  const dir = join(sb.dir, "pics");
  for (const [box, wantW, wantH] of [["4x2", 4, 2], ["1x1", 1, 1]]) {
    const r = runCli(sb, ["picture", "--log", gifLog.log, "--pic", picArg(gifLog.pics[0]), "--dir", dir, "--box", box]);
    const out = r.find("picture");
    assert.equal(out.ok, true, JSON.stringify(r.lines));
    assert.equal(out.width, wantW);
    assert.equal(out.height, wantH);
    assert.ok(out.path.endsWith(`-${wantW}x${wantH}.png`));
    const bytes = readFileSync(out.path);
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const dec = decodePng(bytes);
    assert.ok(dec);
    assert.equal(dec.width, wantW);
    assert.equal(dec.height, wantH);
    const [R, G, B] = avgRgb(dec);
    assert.ok(G > 140 && R < 90 && B < 90, `GIF frame 0 should be green, got RGB ${R},${G},${B}`);
  }
  const webpLog = pictureLog(sb, "webp.jsonl", [{ b64: WEBP_RED_B64, format: "webp", width: 4, height: 4 }]);
  for (const [box, size] of [["4x4", 4], ["2x2", 2]]) {
    const r = runCli(sb, ["picture", "--log", webpLog.log, "--pic", picArg(webpLog.pics[0]), "--dir", dir, "--box", box]);
    const out = r.find("picture");
    assert.equal(out.ok, true, JSON.stringify(r.lines));
    assert.equal(out.width, size);
    assert.equal(out.height, size);
    assert.ok(out.path.endsWith(`-${size}x${size}.png`));
    const bytes = readFileSync(out.path);
    assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const dec = decodePng(bytes);
    assert.ok(dec);
    assert.equal(dec.width, size);
    assert.equal(dec.height, size);
    const [R, G, B] = avgRgb(dec);
    assert.ok(R > 150 && G < 100 && B < 100, `WebP red RGB ${R},${G},${B}`);
  }
});

test("picture: view extensions/magic match real pixel content for PNG and JPEG", async () => {
  const { decodePng } = await import("../cli/modfeed/actions.js");
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const pngWide = makePng(2100, 1, [10, 200, 10]);
  const { log, pics } = pictureLog(sb, "views.jsonl", [
    { b64: PNG_B64, format: "png", width: 2, height: 2 },
    { b64: pngWide.toString("base64"), format: "png", width: 2100, height: 1 },
    { b64: JPEG_RED_B64, format: "jpeg", width: 8, height: 8 },
    { b64: JPEG_BLUE_B64, format: "jpeg", width: 8, height: 8 },
    { b64: JPEG_WIDE_B64, format: "jpeg", width: 2100, height: 1 },
  ]);
  const dir = join(sb.dir, "views");

  let r = runCli(sb, ["picture", "--log", log, "--pic", picArg(pics[0]), "--dir", dir, "--view"]);
  let out = r.find("picture");
  assert.equal(out.ok, true, JSON.stringify(r.lines));
  assert.ok(out.path.endsWith("-2x2.png"), out.path);
  let bytes = readFileSync(out.path);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let dec = decodePng(bytes);
  assert.equal(dec.width, 2);
  assert.equal(dec.height, 2);
  let [R, G, B] = avgRgb(dec);
  assert.ok(R > 150 && G < 90 && B < 90, `PNG view red RGB ${R},${G},${B}`);

  r = runCli(sb, ["picture", "--log", log, "--pic", picArg(pics[1]), "--dir", dir, "--view"]);
  out = r.find("picture");
  assert.equal(out.ok, true, JSON.stringify(r.lines));
  assert.ok(out.path.endsWith("-2048x1.png"), out.path);
  bytes = readFileSync(out.path);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  dec = decodePng(bytes);
  assert.equal(dec.width, 2048);
  assert.equal(dec.height, 1);
  [R, G, B] = avgRgb(dec);
  assert.ok(G > 150 && R < 80 && B < 80, `PNG scaled view green RGB ${R},${G},${B}`);

  r = runCli(sb, ["picture", "--log", log, "--pic", picArg(pics[2]), "--dir", dir, "--view"]);
  const redOut = r.find("picture");
  assert.equal(redOut.ok, true, JSON.stringify(r.lines));
  assert.ok(redOut.path.endsWith(".jpg"), redOut.path);
  const redBytes = readFileSync(redOut.path);
  assert.deepEqual([...redBytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual(jpegSize(redBytes), { width: 8, height: 8 });
  r = runCli(sb, ["picture", "--log", log, "--pic", picArg(pics[3]), "--dir", dir, "--view"]);
  const blueOut = r.find("picture");
  assert.equal(blueOut.ok, true, JSON.stringify(r.lines));
  assert.ok(blueOut.path.endsWith(".jpg"), blueOut.path);
  const blueBytes = readFileSync(blueOut.path);
  assert.deepEqual([...blueBytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual(jpegSize(blueBytes), { width: 8, height: 8 });
  assert.ok(!redBytes.equals(blueBytes), "red and blue view JPEGs differ");

  r = runCli(sb, ["picture", "--log", log, "--pic", picArg(pics[4]), "--dir", dir, "--view"]);
  out = r.find("picture");
  assert.equal(out.ok, true, JSON.stringify(r.lines));
  assert.ok(out.path.endsWith("-2048x1.jpg"), out.path);
  const wideBytes = readFileSync(out.path);
  assert.deepEqual([...wideBytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual(jpegSize(wideBytes), { width: 2048, height: 1 });
});

test("send: Claude ghost suggestions are ignored when prompt suggestions are enabled", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "send.jsonl", [claudeMeta(sb.work), claudeUser("hi")]);
  const box = (line) => `some output\n────────────────────\n❯ ${line}\n────────────────────\nPress up to edit queued messages\n`;

  sb.setState({ screen: box("ghost suggestion") });
  sb.clearHcLog();
  let r = runCli(sb, ["send", "--terminal", "t1", "--text", "hello", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent", JSON.stringify(r.lines));
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 1);

  mkdirSync(join(sb.home, ".claude"), { recursive: true });
  const settings = join(sb.home, ".claude", "settings.json");
  writeFileSync(settings, JSON.stringify({ promptSuggestionEnabled: true }));
  sb.setState({ screen: box("ghost suggestion") });
  sb.clearHcLog();
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "hello", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent", JSON.stringify(r.lines));
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 1);

  sb.setState({ screen: box("/status") });
  sb.clearHcLog();
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "hello", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "box_not_empty");
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 0);

  writeFileSync(settings, JSON.stringify({ promptSuggestionEnabled: false }));
  for (const draft of ["ghost suggestion", "draft message"]) {
    sb.setState({ screen: box(draft) });
    sb.clearHcLog();
    r = runCli(sb, ["send", "--terminal", "t1", "--text", "hello", "--cache", sb.cache]);
    assert.equal(r.find("done").result, "box_not_empty", draft);
    assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 0);
  }
  sb.setState({ screen: "────────────────────\n❯ Try \"fix the tests\"\n────────────────────\n" });
  sb.clearHcLog();
  r = runCli(sb, ["send", "--terminal", "t1", "--text", "go", "--cache", sb.cache]);
  assert.equal(r.find("done").result, "sent", JSON.stringify(r.lines));
  assert.equal(sb.hcLogEntries().filter((e) => e.cmd === "send").length, 1);
});

test("resources --chunk: growth during load stays out until final r4 cursor; state under resources is deleted", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const lines = [claudeMeta(sb.work)];
  let i = 0;
  while (Buffer.byteLength(lines.join("\n") + "\n") < 6500) {
    lines.push(claudeUser("filler " + i + " " + "q".repeat(100), T0 + i * 1000));
    if (i % 2 === 0) lines.push(claudeAssistant("see https://example.com/res/" + i, T0 + i * 1000 + 500));
    i++;
  }
  const log = writeClaudeLog(sb, "chunk.jsonl", lines);
  const size0 = readFileSync(log).length;
  const chunk = 900;
  const c1 = runCli(sb, ["resources", "--terminal", "t1", "--chunk", String(chunk), "--cache", sb.cache]);
  assert.equal(c1.end.ok, true, JSON.stringify(c1.error));
  assert.ok(c1.end.cursor.startsWith("p1."), c1.end.cursor);
  assert.equal(c1.end.more, true);
  assert.equal(c1.end.size, size0);
  const resDir = join(sb.dir, "resources");
  const chunkFiles = readdirSync(resDir).filter((n) => n.endsWith(".chunk.json"));
  assert.equal(chunkFiles.length, 1);
  assert.ok(existsSync(join(resDir, chunkFiles[0])));

  const newUrl = "https://example.com/new-after-snapshot";
  appendFileSync(log, claudeAssistant("late " + newUrl, T0 + 999999) + "\n");

  const seen = new Set(c1.all("res").map((x) => x.target));
  let cur = c1.end.cursor;
  let lastEnd = c1.end;
  let guard = 0;
  while (lastEnd.more && guard++ < 30) {
    const next = runCli(sb, ["resources", "--terminal", "t1", "--chunk", String(chunk), "--since", cur, "--cache", sb.cache]);
    assert.equal(next.end.ok, true, JSON.stringify(next.error));
    for (const x of next.all("res")) seen.add(x.target);
    lastEnd = next.end;
    cur = lastEnd.cursor;
  }
  assert.ok(lastEnd.cursor.startsWith("r4."), lastEnd.cursor);
  assert.equal(lastEnd.more, undefined);
  assert.equal(lastEnd.cursor.split(".")[2], String(size0), "final r4 cursor is at the initial snapshot size");
  assert.ok(!seen.has(newUrl), "post-snapshot URL must not appear during chunked loading");
  assert.ok([...seen].some((u) => u.includes("example.com/res/")));
  const remaining = existsSync(resDir) ? readdirSync(resDir).filter((n) => n.endsWith(".chunk.json")) : [];
  assert.equal(remaining.length, 0, "chunk state is deleted on completion");

  const tail = runCli(sb, ["resources", "--terminal", "t1", "--since", lastEnd.cursor, "--cache", sb.cache]);
  assert.equal(tail.end.ok, true, JSON.stringify(tail.error));
  assert.equal(tail.end.full, false);
  assert.ok(tail.all("res").some((x) => x.target === newUrl), JSON.stringify(tail.all("res")));
});

test("resources --chunk: safe boundary avoids tool-call/result splits and reads stay bounded", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const meta = claudeMeta(sb.work);
  const text1 = claudeAssistant("intro see https://example.com/intro", T0);
  const result = claudeUser("tool result", T0 + 100, { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] });
  const call1 = claudeAssistant([{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "echo hi" } }], T0 + 200);
  const call2 = claudeAssistant([{ type: "tool_use", id: "toolu_2", name: "Read", input: { file_path: "x" } }], T0 + 300);
  const text2 = claudeAssistant("after see https://example.com/after", T0 + 400);
  const extra = claudeUser("trailing " + "z".repeat(600), T0 + 500);
  const lines = [meta, text1, result, call1, call2, text2, extra];
  const log = writeClaudeLog(sb, "boundary.jsonl", lines);
  const offsets = [];
  let off = 0;
  for (const l of lines) { offsets.push(off); off += Buffer.byteLength(l + "\n", "utf8"); }
  assert.equal(readFileSync(log).length, off);
  const chunk = off - (offsets[4] + 5);
  const rb = runCli(sb, ["resources", "--terminal", "t1", "--chunk", String(chunk), "--cache", sb.cache]);
  assert.equal(rb.end.ok, true, JSON.stringify(rb.error));
  assert.ok(rb.end.cursor.startsWith("p1."), rb.end.cursor);
  assert.equal(rb.end.cursor.split(".")[3], String(offsets[1]), "chunk starts at safe assistant text line, not tool call/result");
  assert.ok(rb.all("res").some((x) => x.target === "https://example.com/intro"));

  const sb2 = sandbox();
  term(sb2, "t1", { argv: ["claude"] });
  const big = [claudeMeta(sb2.work)];
  let i = 0;
  while (Buffer.byteLength(big.join("\n") + "\n") < 50000) {
    big.push(claudeUser("row " + i + " " + "y".repeat(80), T0 + i * 1000));
    if (i % 3 === 0) big.push(claudeAssistant("link https://example.com/big/" + i, T0 + i * 1000 + 300));
    i++;
  }
  const bigLog = writeClaudeLog(sb2, "big-chunk.jsonl", big);
  const size0 = readFileSync(bigLog).length;
  assert.ok(size0 > 45000);
  const stats = join(sb2.dir, "reads.jsonl");
  const c1 = runCli(sb2, ["resources", "--terminal", "t1", "--chunk", "1000", "--cache", sb2.cache], { LOOMR_MODFEED_READ_STATS: stats });
  assert.equal(c1.end.ok, true, JSON.stringify(c1.error));
  let recs = readFileSync(stats, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(recs.length > 0);
  const maxFirst = Math.max(...recs.map((x) => x.bytes));
  const sumFirst = recs.reduce((a, x) => a + x.bytes, 0);
  assert.ok(maxFirst < 16384, `max first read ${maxFirst}`);
  assert.ok(sumFirst < size0 / 2, `first call read ${sumFirst} of ${size0}`);
  let cur = c1.end.cursor;
  let lastEnd = c1.end;
  let guard = 0;
  while (lastEnd.more && guard++ < 100) {
    const next = runCli(sb2, ["resources", "--terminal", "t1", "--chunk", "1000", "--since", cur, "--cache", sb2.cache], { LOOMR_MODFEED_READ_STATS: stats });
    assert.equal(next.end.ok, true, JSON.stringify(next.error));
    recs = readFileSync(stats, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    const maxStep = Math.max(...recs.map((x) => x.bytes), 0);
    assert.ok(maxStep < 16384, `max chunk read ${maxStep} of ${size0}`);
    lastEnd = next.end;
    cur = lastEnd.cursor;
  }
  assert.ok(lastEnd.cursor.startsWith("r4."), lastEnd.cursor);
  assert.equal(lastEnd.cursor.split(".")[2], String(size0));
});

test("cache: concurrent feed processes preserve both terminal entries and feeds", async () => {
  const sb = sandbox();
  const work1 = join(sb.dir, "w1");
  const work2 = join(sb.dir, "w2");
  mkdirSync(work1, { recursive: true });
  mkdirSync(work2, { recursive: true });
  term(sb, "t1", { argv: ["claude"], cwd: work1 });
  term(sb, "t2", { argv: ["claude"], cwd: work2 });
  writeClaudeLog(sb, "one.jsonl", [claudeMeta(work1), claudeUser("one")], work1);
  writeClaudeLog(sb, "two.jsonl", [claudeMeta(work2), claudeUser("two")], work2);
  sb.setState({ screen: "" });
  const barrier = join(sb.dir, "get-barrier");
  const [r1, r2] = await Promise.all([
    runCliAsync(sb, ["feed", "--terminal", "t1", "--cache", sb.cache], { LOOMR_HC_GET_BARRIER: barrier }),
    runCliAsync(sb, ["feed", "--terminal", "t2", "--cache", sb.cache], { LOOMR_HC_GET_BARRIER: barrier }),
  ]);
  assert.equal(r1.end.ok, true, JSON.stringify(r1.lines));
  assert.equal(r2.end.ok, true, JSON.stringify(r2.lines));
  const cache = JSON.parse(readFileSync(sb.cache, "utf8"));
  assert.ok(cache.entries && cache.entries.t1 && cache.entries.t2, JSON.stringify(cache.entries));
  assert.ok(cache.feeds && cache.feeds.t1 && cache.feeds.t2, JSON.stringify(Object.keys(cache.feeds || {})));
});

test("picture retention: 7-day expiry, 1-hour full expiry, size cap eviction and mtime touch on reuse", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const { log, pics } = pictureLog(sb, "ret.jsonl", [{ b64: PNG_B64, format: "png", width: 2, height: 2 }]);
  const pic = pics[0];
  const dir = join(sb.dir, "retention");
  mkdirSync(dir, { recursive: true });
  const now = Date.now() / 1000;
  const mk = (d, name, size, mtime) => {
    writeFileSync(join(d, name), Buffer.alloc(size, 7));
    utimesSync(join(d, name), mtime, mtime);
  };
  mk(dir, "aaaaaaaaaaaaaaaa-4x4.png", 50, now - 8 * 86400);
  mk(dir, "v-bbbbbbbbbbbbbbbb-8x8.jpg", 50, now - 8 * 86400);
  mk(dir, "cccccccccccccccc-4x4.png", 50, now - 86400);
  mk(dir, "full-dddddddddddddddd.webp", 50, now - 7200);
  mk(dir, "full-eeeeeeeeeeeeeeee.webp", 50, now - 600);
  writeFileSync(join(dir, "notes.txt"), "keep");
  const r = runCli(sb, ["picture", "--log", log, "--pic", picArg(pic), "--dir", dir, "--box", "2x2"]);
  const out = r.find("picture");
  assert.equal(out.ok, true, JSON.stringify(r.lines));
  assert.ok(!existsSync(join(dir, "aaaaaaaaaaaaaaaa-4x4.png")));
  assert.ok(!existsSync(join(dir, "v-bbbbbbbbbbbbbbbb-8x8.jpg")));
  assert.ok(existsSync(join(dir, "cccccccccccccccc-4x4.png")));
  assert.ok(!existsSync(join(dir, "full-dddddddddddddddd.webp")));
  assert.ok(existsSync(join(dir, "full-eeeeeeeeeeeeeeee.webp")));
  assert.ok(existsSync(join(dir, "notes.txt")));

  const cached = out.path;
  const oldSec = Date.now() / 1000 - 2 * 86400;
  utimesSync(cached, oldSec, oldSec);
  const before = statSync(cached).mtimeMs;
  const r2 = runCli(sb, ["picture", "--log", log, "--pic", picArg(pic), "--dir", dir, "--box", "2x2"]);
  const out2 = r2.find("picture");
  assert.equal(out2.ok, true, JSON.stringify(r2.lines));
  assert.equal(out2.path, cached);
  const after = statSync(cached).mtimeMs;
  assert.ok(after > before + 1000, `updated mtime ${before} -> ${after}`);

  const dir2 = join(sb.dir, "cap");
  mkdirSync(dir2, { recursive: true });
  const names = ["1111111111111111-1x1.png", "2222222222222222-1x1.png", "3333333333333333-1x1.png", "4444444444444444-1x1.png"];
  names.forEach((n, idx) => mk(dir2, n, 100, now - (4 - idx) * 10));
  writeFileSync(join(dir2, "unrelated.bin"), Buffer.alloc(10000, 1));
  const r3 = runCli(sb, ["picture", "--log", log, "--pic", picArg(pic), "--dir", dir2, "--box", "2x2"], { LOOMR_PIC_MAX_BYTES: "300" });
  const out3 = r3.find("picture");
  assert.equal(out3.ok, true, JSON.stringify(r3.lines));
  assert.ok(!existsSync(join(dir2, names[0])), "oldest kept file evicted for cap");
  assert.ok(existsSync(join(dir2, names[1])));
  assert.ok(existsSync(join(dir2, names[2])));
  assert.ok(existsSync(join(dir2, names[3])));
  assert.ok(existsSync(join(dir2, "unrelated.bin")));
});

test("commands: built-ins, project/user slash commands and skills, sorted, unique, screens", () => {
  const sb = sandbox();
  const cwd = sb.work;
  term(sb, "t1", { argv: ["claude"], cwd });
  mkdirSync(join(cwd, ".claude", "commands", "sub"), { recursive: true });
  writeFileSync(join(cwd, ".claude", "commands", "foo.md"), "---\ndescription: Foo command\nargument-hint: <x>\n---\nbody\n");
  writeFileSync(join(cwd, ".claude", "commands", "sub", "deep.md"), "---\ndescription: Deep command\n---\n");
  mkdirSync(join(sb.home, ".claude", "commands"), { recursive: true });
  writeFileSync(join(sb.home, ".claude", "commands", "bar.md"), "---\ndescription: Bar user command\n---\n");
  mkdirSync(join(cwd, ".claude", "skills", "review"), { recursive: true });
  writeFileSync(join(cwd, ".claude", "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Review skill\n---\n");
  mkdirSync(join(sb.home, ".claude", "skills", "global-skill"), { recursive: true });
  writeFileSync(join(sb.home, ".claude", "skills", "global-skill", "SKILL.md"), "---\nname: global-skill\ndescription: Global skill\n---\n");
  const plugDir = join(sb.dir, "plug");
  mkdirSync(join(plugDir, "commands"), { recursive: true });
  writeFileSync(join(plugDir, "commands", "plugcmd.md"), "---\ndescription: Plugin cmd\n---\n");
  mkdirSync(join(sb.home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(sb.home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "myplug@market": [{ installPath: plugDir, scope: "user" }] } }));

  const r = runCli(sb, ["commands", "--terminal", "t1", "--cache", sb.cache]);
  assert.equal(r.end.ok, true, JSON.stringify(r.error));
  const cmds = r.find("commands");
  assert.equal(cmds.agent, "claude");
  assert.ok(Array.isArray(cmds.commands) && cmds.commands.length <= 500 && cmds.commands.length > 20);
  const names = cmds.commands.map((c) => c.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes("clear"));
  const model = cmds.commands.find((c) => c.name === "model");
  assert.ok(model.args && model.args.length > 0);
  assert.ok(cmds.commands.find((c) => c.name === "foo" && c.description === "Foo command" && c.source === "project" && c.hint === "<x>"));
  assert.ok(cmds.commands.find((c) => c.name === "deep" && c.source === "project"));
  assert.ok(cmds.commands.find((c) => c.name === "bar" && c.source === "user"));
  assert.ok(names.includes("review") && names.includes("global-skill"));
  assert.ok(names.includes("myplug:plugcmd"));
  assert.ok(cmds.screens.includes("status") && !cmds.screens.includes("model"));
  assert.ok(!cmds.screens.includes("clear"));
  term(sb, "tc", { argv: ["codex"], cwd });
  const rc = runCli(sb, ["commands", "--terminal", "tc", "--cache", join(sb.dir, "cc.json")]);
  assert.equal(rc.find("commands").agent, "codex");
  assert.ok(rc.find("commands").commands.some((c) => c.name === "review"));
  term(sb, "tp", { argv: ["pi"], cwd });
  mkdirSync(join(sb.home, ".pi", "agent", "prompts"), { recursive: true });
  writeFileSync(join(sb.home, ".pi", "agent", "prompts", "mine.md"), "---\ndescription: My prompt\n---\n");
  const rp = runCli(sb, ["commands", "--terminal", "tp", "--cache", join(sb.dir, "cp.json")]);
  assert.equal(rp.find("commands").agent, "pi");
  assert.ok(rp.find("commands").commands.some((c) => c.name === "mine"));
  term(sb, "ta", { argv: ["agy"], cwd });
  const ra = runCli(sb, ["commands", "--terminal", "ta", "--cache", join(sb.dir, "ca.json")]);
  assert.equal(ra.find("commands").agent, "agy");
  assert.ok(ra.find("commands").commands.some((c) => c.name === "model"));
});

test("helper install/remove return remote_helper_unsupported and end ok false", () => {
  const sb = sandbox();
  for (const args of [
    ["helper", "install", "--machine", "box", "--sha256", "a".repeat(64)],
    ["helper", "remove", "--machine", "box"],
  ]) {
    const r = runCli(sb, args);
    assert.equal(r.error.code, "remote_helper_unsupported");
    assert.equal(r.end.ok, false);
  }
  const missing = runCli(sb, ["helper"]);
  assert.equal(missing.error.code, "usage");
});


test("a log nobody can read is an error in words, not an empty chat; a half-written or header-only one is just empty", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  const feed = (text) => { writeFileSync(writeClaudeLog(sb, "odd.jsonl", []), text); return runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]); };
  for (const text of ["not json\n<html>\n", '{"hello":1}\n[1]\nnull\n']) {
    const r = feed(text);
    assert.equal(r.error?.code, "read", text);
    assert.match(r.error.message, /cannot read .*odd\.jsonl/);
    assert.equal(r.end.ok, false);
  }
  for (const text of ["", '{"type":"user","uu', '{"type":"summary"}\n']) assert.equal(feed(text).error, null, text);
  const mixed = feed(claudeUser("kept") + "\n{broken\n" + claudeAssistant("also kept") + "\n" + '{"type":"assi');
  assert.deepEqual(mixed.rows.filter((x) => x.k !== "footer").map((x) => x.text), ["kept", "also kept"]);
});

test("a helper that cannot get the cache lock or an answer from hc still answers well inside the window's 15 seconds", () => {
  const sb = sandbox();
  term(sb, "t1", { argv: ["claude"] });
  writeClaudeLog(sb, "c.jsonl", [claudeUser("shown anyway")]);
  const release = lockFile(sb.cache + ".lock", 0);
  const t0 = Date.now(), r = runCli(sb, ["feed", "--terminal", "t1", "--cache", sb.cache]);
  release();
  assert.ok(r.rows.some((x) => x.text === "shown anyway"));
  assert.ok(Date.now() - t0 < 8000);
});

test("an agent that ran but cannot be placed is a locate error that names the terminal, and a message is held back only when it was typed under another conversation", () => {
  const sb = sandbox();
  term(sb, "t7", { argv: ["agy"] });
  sb.state.terminals.t7.turn = 2;
  sb.state.terminals.t7.name = "agy-two";
  sb.setState({ screen: "" });
  const r = runCli(sb, ["feed", "--terminal", "t7", "--cache", sb.cache]);
  assert.equal(r.error?.code, "locate");
  assert.match(r.error.message, /^What you send goes to terminal t7 \(agy-two\), agy\. /);
  assert.equal(r.rows.length, 0);
  const send = (...more) => runCli(sb, ["send", "--terminal", "t7", "--text", "hi", "--expect-kind", "agy", ...more, "--cache", sb.cache]).find("done").result;
  assert.equal(send("--expect-path", "C:\\other\\transcript_full.jsonl"), "changed");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "send"), []);
  assert.equal(send(), "sent");
  assert.deepEqual(sb.hcLogEntries().filter((e) => e.cmd === "send").map((e) => e.term), ["t7"]);
});
