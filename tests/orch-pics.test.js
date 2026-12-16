// Web Chat pictures: upload into the Herdr paste folder, send with files (Herdr composer withFiles), and /api/orch/pic
// serving only uploaded pictures or pictures a feed named (allowlist), never an arbitrary file.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, realpathSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { saveUpload, sendToOrch, pasteFile, pasteDir, picturesDir, sniffImage, withFiles, quoted, foldOrch, parseModfeed, attachPics, PicRegistry, pastePaths, UPLOAD_MAX, SEND_FILES_MAX } from "../cli/orch-bridge.js";
import { serve } from "../cli/serve.js";
import { IS_WIN } from "../cli/platform.js";

const MODFEED = "/fake/flockbook-modfeed";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const GIF = new TextEncoder().encode("GIF89a\x01\x00\x01\x00");
const WEBP = new Uint8Array([...new TextEncoder().encode("RIFF"), 4, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);
const TERMS = [{ address: "t10", agent: "claude-code", cwd: "/w/alpha", where: "alpha / 1", state: "live", status: "idle", turn: 9 }];
const home = (name = "herdr") => { const h = join(realpathSync(mkdtempSync(join(tmpdir(), "orch-pics-"))), name); mkdirSync(h, { recursive: true }); return h; };
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";

function fakeExec({ rows = [], log = "/logs/session.jsonl", picture = true, pictureAnswer = null } = {}) {
  const box = { calls: [], sends: [], pictures: [] };
  box.exec = async (cmd) => {
    box.calls.push(cmd);
    const isHc = /(^|[\\/])hc(?:\.exe)?$/i.test(cmd[0]);
    if (isHc && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: TERMS }), stderr: "" };
    if (isHc && cmd[1] === "send") { box.sends.push(cmd.slice(2)); return { code: 0, stdout: "", stderr: "" }; }
    if (cmd[0] === MODFEED && cmd[1] === "version") return { code: 0, stdout: jsonl([{ type: "header" }, { type: "version", commands: ["feed", ...(picture ? ["picture"] : [])] }, { type: "end", ok: true }]), stderr: "" };
    if (cmd[0] === MODFEED && cmd[1] === "feed") return { code: 0, stdout: jsonl([{ type: "header" }, { type: "log", path: log }, ...rows.map((r) => ({ type: "row", ...r })), { type: "end", ok: true }]), stderr: "" };
    if (cmd[0] === MODFEED && cmd[1] === "picture") {
      box.pictures.push(cmd);
      const dir = cmd[cmd.indexOf("--dir") + 1], pic = JSON.parse(cmd[cmd.indexOf("--pic") + 1]);
      if (pictureAnswer) return { code: 0, stdout: jsonl([{ type: "header" }, pictureAnswer(dir, pic), { type: "end", ok: true }]), stderr: "" };
      const p = join(dir, pic.digest + (cmd.includes("--view") ? "-view" : "-thumb") + ".png");
      writeFileSync(p, PNG);
      return { code: 0, stdout: jsonl([{ type: "header" }, { type: "picture", ok: true, path: p, width: 1, height: 1 }, { type: "end", ok: true }]), stderr: "" };
    }
    return { code: 127, stdout: "", stderr: "unexpected " + cmd.join(" ") };
  };
  return box;
}

test("sniffImage / quoted / withFiles: magic bytes; paths named exactly as the Herdr composer does", () => {
  expect([PNG, JPG, GIF, WEBP, new TextEncoder().encode("root:x:0:0")].map(sniffImage)).toEqual(["png", "jpg", "gif", "webp", null]);
  expect(withFiles("看图", [])).toBe("看图");
  expect(withFiles("看图", ["/h/paste/web-1.png", "/h/my shots/a'b.png"])).toBe("看图 /h/paste/web-1.png '/h/my shots/a'\\''b.png'");
  expect(withFiles("", ["/h/paste/web-1.png"])).toBe("/h/paste/web-1.png");
  expect(quoted("/a/$(id).png")).toBe("'/a/$(id).png'");
  // parity with the Herdr mod's composer.js, when that checkout is here
  const herdr = join(homedir(), "loomr-flockbook/herdr-app/mods/loomr/composer.js");
  if (existsSync(herdr)) {
    const src = readFileSync(herdr, "utf8");
    expect(src).toContain("return text ? `${text} ${paths}` : paths;");
    expect(src).toContain(String.raw`return /^[A-Za-z0-9_\/.,:@%+=~-]+$/.test(path) ? path : "'" + path.replace(/'/g, "'\\''") + "'";`);
  }
});

test("saveUpload: png/jpeg/webp/gif by type AND bytes, <= 10 MB, into <herdr>/flockbook/paste/web-<ts>-<rand>.<ext> (700/600)", () => {
  const h = home(), env = { HERDR_HOME: h }, now = new Date(2026, 11, 10, 9, 5, 7).getTime();
  const ok = saveUpload({ bytes: PNG, type: "image/png", env, now, rand: () => "A1B2C3" });
  expect(ok).toMatchObject({ ok: true, name: "web-20261210-090507-A1B2C3.png", path: join(h, "flockbook", "paste", "web-20261210-090507-A1B2C3.png") });
  expect(ok.url).toBe("/api/orch/pic?path=" + encodeURIComponent(ok.path));
  expect(readFileSync(ok.path)).toEqual(Buffer.from(PNG));
  if (!IS_WIN) {
    expect(statSync(ok.path).mode & 0o777).toBe(0o600);
    expect(statSync(pasteDir(env)).mode & 0o777).toBe(0o700);
  }
  for (const [bytes, type, ext] of [[JPG, "image/jpeg", "jpg"], [GIF, "image/gif", "gif"], [WEBP, "image/webp; charset=x", "webp"]]) {
    expect(saveUpload({ bytes, type, env }).name).toEndWith("." + ext);
  }
  // wrong type, lying bytes, empty, too big
  expect(saveUpload({ bytes: PNG, type: "image/svg+xml", env })).toMatchObject({ ok: false, code: 415 });
  expect(saveUpload({ bytes: PNG, type: "text/html", env })).toMatchObject({ ok: false, code: 415 });
  expect(saveUpload({ bytes: new TextEncoder().encode("<svg onload=alert(1)>"), type: "image/png", env })).toMatchObject({ ok: false, code: 415 });
  expect(saveUpload({ bytes: JPG, type: "image/png", env })).toMatchObject({ ok: false, code: 415 });
  expect(saveUpload({ bytes: new Uint8Array(0), type: "image/png", env })).toMatchObject({ ok: false, code: 400 });
  const big = new Uint8Array(UPLOAD_MAX + 1); big.set(PNG);
  expect(saveUpload({ bytes: big, type: "image/png", env })).toMatchObject({ ok: false, code: 413 });
  const edge = new Uint8Array(UPLOAD_MAX); edge.set(PNG);
  expect(saveUpload({ bytes: edge, type: "image/png", env }).ok).toBe(true);
  // our own web-* pastes older than a day go; Herdr's paste-* and anything else stay
  const old = join(pasteDir(env), "web-20200101-000000-OLD000.png"), herdrPaste = join(pasteDir(env), "paste-20200101-000000-AAAAAA.png");
  writeFileSync(old, PNG); writeFileSync(herdrPaste, PNG);
  const past = (Date.now() - 3 * 86400_000) / 1000;
  utimesSync(old, past, past); utimesSync(herdrPaste, past, past);
  saveUpload({ bytes: PNG, type: "image/png", env });
  expect(existsSync(old)).toBe(false);
  expect(existsSync(herdrPaste)).toBe(true);
});

test("pasteFile: only a regular image file directly in the paste folder (no traversal, no links out, no other files)", () => {
  const h = home(), env = { HERDR_HOME: h }, ok = saveUpload({ bytes: PNG, type: "image/png", env });
  expect(pasteFile(ok.path, env)).toBe(ok.path);
  const dir = pasteDir(env);
  writeFileSync(join(h, "secret.png"), PNG);
  writeFileSync(join(dir, "notes.txt"), "x");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "a.png"), PNG);
  const bad = ["/etc/passwd", dir + "/../secret.png", dir + "/notes.txt", dir + "/sub/a.png", dir + "/missing.png",
    "flockbook/paste/" + ok.name, "", null, 42, ok.path + "\0.png", dir, dir + "/"];
  try {
    symlinkSync(join(h, "secret.png"), join(dir, "link.png"));
    bad.push(dir + "/link.png");
  } catch {} // Windows without Developer Mode cannot create file symlinks
  for (const p of bad) expect(pasteFile(p, env)).toBeNull();
});

test("sendToOrch with files: text + files and files-only go out as withFiles(text, files); files must be uploaded pictures", async () => {
  const h = home("her dr"), env = { HERDR_HOME: h }, box = fakeExec();
  const a = saveUpload({ bytes: PNG, type: "image/png", env }), b = saveUpload({ bytes: JPG, type: "image/jpeg", env });
  expect(await sendToOrch({ terminal: "t10", text: " 看这两张 ", files: [a.path, b.path], env, exec: box.exec })).toEqual({ ok: true, terminal: "t10" });
  expect(await sendToOrch({ terminal: "t10", text: "", files: [a.path], env, exec: box.exec })).toEqual({ ok: true, terminal: "t10" });
  expect(await sendToOrch({ terminal: "t10", files: [a.path, a.path], env, exec: box.exec })).toEqual({ ok: true, terminal: "t10" });
  expect(box.sends).toEqual([["t10", "看这两张 " + quoted(a.path) + " " + quoted(b.path)], ["t10", quoted(a.path)], ["t10", quoted(a.path)]]);
  expect(box.sends[1][1]).toStartWith(IS_WIN ? '"' : "'"); // the folder has a space: quoted like the Herdr composer
  const n = box.sends.length;
  writeFileSync(join(h, "x.png"), PNG);
  for (const files of [["/etc/passwd"], [pasteDir(env) + "/../x.png"], [a.path, "/etc/hosts"], "a.png", { 0: a.path }, Array(SEND_FILES_MAX + 1).fill(a.path), [null]]) {
    expect(await sendToOrch({ terminal: "t10", text: "hi", files, env, exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  }
  expect(await sendToOrch({ terminal: "t10", text: "  ", files: [], env, exec: box.exec })).toMatchObject({ ok: false, code: 400 });
  expect(box.sends.length).toBe(n);
});

test("foldOrch keeps folded rows' pictures on the quiet chip; parseModfeed gives the log path; attachPics allowlists them", () => {
  const p1 = { format: "png", width: 30, height: 20, offset: 100, index: 0, digest: "00ff00ff00ff00ff" }, p2 = { file: "/logs/media/a.png", width: 4, height: 4, digest: "aaaaaaaaaaaaaaaa" };
  const { rows, log } = parseModfeed(jsonl([{ type: "log", path: "/logs/s.jsonl" }, { type: "row", id: "u", k: "user", text: "看", pics: [p1], images: 1 },
    { type: "row", id: "t", k: "tools", chips: [{ calls: [{}] }], pics: [p2] }, { type: "row", id: "n", k: "user", text: "<hc> done", images: 2 }, { type: "row", id: "a", k: "assistant", text: "" , images: 1 }]));
  expect(log).toBe("/logs/s.jsonl");
  const shown = foldOrch(rows);
  expect(shown.map((r) => r.k)).toEqual(["user", "quiet", "assistant"]);
  expect(shown[1]).toMatchObject({ pics: [p2], images: 3, tools: 1, notes: 1 });
  const reg = new PicRegistry(), out = attachPics(shown, { log, registry: reg, env: { HERDR_HOME: "/nowhere" } });
  const u = out[0].pics[0];
  expect(u.url).toMatch(/^\/api\/orch\/pic\?t=[0-9a-f]{32}$/);
  expect(u.view).toBe(u.url + "&size=view");
  expect(reg.get(u.url.split("t=")[1])).toEqual({ log, pic: p1 });
  expect(out[1].pics[0].url).toMatch(/t=[0-9a-f]{32}$/);
  expect(shown[0].pics[0].url).toBeUndefined(); // rows are copied
  // no log: no url (the page shows the count); a bad token reads as unknown
  expect(attachPics(shown, { log: null, registry: reg, env: {} })[0].pics[0].url).toBeUndefined();
  expect(reg.get("../../etc/passwd")).toBeNull();
  expect(reg.get("0".repeat(32))).toBeNull();
});

test("pastePaths / attachPics: a user row that names uploaded pictures gets them as pics (only real files in the paste folder)", () => {
  const h = home(), env = { HERDR_HOME: h }, a = saveUpload({ bytes: PNG, type: "image/png", env });
  const text = "看 " + a.path + " 和 " + pasteDir(env) + "/missing.png 和 " + pasteDir(env) + "/../../etc/passwd " + a.path;
  expect(pastePaths(text, env)).toEqual([a.path]);
  const [r] = attachPics([{ id: "u", k: "user", text }], { log: "/l", registry: new PicRegistry(), env });
  expect(r.pics).toEqual([{ file: a.path, paste: true, url: a.url, view: a.url }]);
  expect(attachPics([{ id: "x", k: "assistant", text }], { registry: new PicRegistry(), env })[0].pics).toBeUndefined();
});

const servers = [];
afterAll(() => { for (const s of servers) s.stop(true); });
const quietChat = { watch: () => {}, close: async () => {} };
const start = (env, exec) => { const s = serve({ port: 0, env, exec, chat: quietChat, nudgeEveryMs: 0, notifyFlushMs: 0 }); servers.push(s); return "http://127.0.0.1:" + s.port; };

test("serve: POST /api/orch/upload validates type, bytes, size and origin; send with files; GET /api/orch/pic allowlist", async () => {
  const h = home(), feedFile = join(h, "feed-v2.jsonl");
  const p1 = { format: "png", width: 30, height: 20, offset: 100, index: 0, digest: "00ff00ff00ff00ff" };
  const box = fakeExec({ rows: [{ id: "u1", k: "user", text: "截图", pics: [p1], images: 1 }, { id: "a1", k: "assistant", text: "看到了" }, { id: "u2", k: "user", text: "只有数", images: 2 }] });
  const env = { FEED_FILE: feedFile, FLOCKBOOK_MODFEED: MODFEED, HERDR_HOME: h, HOME: h };
  const base = start(env, box.exec);
  const up = (body, headers = { "content-type": "image/png" }) => fetch(base + "/api/orch/upload", { method: "POST", headers, body });

  expect((await fetch(base + "/api/orch/upload")).status).toBe(405);
  expect((await up(PNG, { "content-type": "image/svg+xml" })).status).toBe(415);
  expect((await up(PNG, { "content-type": "application/json" })).status).toBe(415);
  expect((await up(new TextEncoder().encode("#!/bin/sh\nrm -rf ~"))).status).toBe(415);
  expect((await up(new Uint8Array(0))).status).toBe(400);
  const big = new Uint8Array(UPLOAD_MAX + 10); big.set(PNG);
  expect((await up(big)).status).toBe(413);
  expect((await up(PNG, { "content-type": "image/png", origin: "https://evil.example" })).status).toBe(403);
  const r = await up(PNG, { "content-type": "image/png", "x-filename": encodeURIComponent("截图 1.png") });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j).toMatchObject({ ok: true });
  expect(j.path.startsWith(join(pasteDir(env), "web-"))).toBe(true);
  expect(j.name).toMatch(/^web-\d{8}-\d{6}-[0-9A-F]{6}\.png$/);
  expect(readdirSync(pasteDir(env))).toEqual([j.name]);

  // the uploaded picture is served; nothing else is
  const pic = await fetch(base + j.url);
  expect(pic.status).toBe(200);
  expect(pic.headers.get("content-type")).toBe("image/png");
  expect(pic.headers.get("cache-control")).toBe("private, max-age=300");
  expect(new Uint8Array(await pic.arrayBuffer())).toEqual(PNG);
  writeFileSync(join(h, "outside.png"), PNG);
  for (const q of ["path=/etc/passwd", "path=" + encodeURIComponent(pasteDir(env) + "/../outside.png"), "path=" + encodeURIComponent(feedFile), "path=..%2F..%2Fetc%2Fpasswd",
    "t=" + "0".repeat(32), "t=../../etc/passwd", "t=" + encodeURIComponent("/etc/passwd")]) {
    const x = await fetch(base + "/api/orch/pic?" + q);
    expect([q, x.status]).toEqual([q, 403]);
  }
  expect((await fetch(base + "/api/orch/pic")).status).toBe(400);

  // send: text + files, then files only
  const send = (body) => fetch(base + "/api/orch/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await send({ terminal: "t10", text: "看图", files: [j.path] })).status).toBe(200);
  expect((await send({ terminal: "t10", text: "", files: [j.path] })).status).toBe(200);
  expect((await send({ terminal: "t10", text: "", files: ["/etc/passwd"] })).status).toBe(400);
  expect((await send({ terminal: "t10", text: "" })).status).toBe(400);
  expect(box.sends).toEqual([["t10", "看图 " + j.path], ["t10", j.path]]);

  // the feed asks modfeed for pictures (the helper has `picture`), and each one gets an allowlisted url
  const f = await (await fetch(base + "/api/orch/feed?terminal=t10")).json();
  expect(box.calls.find((c) => c[0] === MODFEED && c[1] === "feed")).toEqual([MODFEED, "feed", "--terminal", "t10", "--pictures", "--home", h]);
  expect(f.log).toBeUndefined();
  const u1 = f.rows.find((x) => x.id === "u1"), u2 = f.rows.find((x) => x.id === "u2");
  const { url: u1url, view: u1view, ...u1pic } = u1.pics[0];
  expect(u1pic).toEqual(p1);
  expect(u1url).toMatch(/^\/api\/orch\/pic\?t=[0-9a-f]{32}$/);
  expect(u2).toMatchObject({ images: 2 });
  expect(u2.pics).toBeUndefined();
  const thumb = await fetch(base + u1.pics[0].url);
  expect(thumb.status).toBe(200);
  expect(thumb.headers.get("content-type")).toBe("image/png");
  expect(thumb.headers.get("cache-control")).toBe("private, max-age=300");
  const [pc] = box.pictures;
  expect(pc.slice(0, 7)).toEqual([MODFEED, "picture", "--log", "/logs/session.jsonl", "--pic", JSON.stringify(p1), "--dir"]);
  expect(pc).toContain("--box");
  await fetch(base + u1.pics[0].url); // a made thumbnail is served again without asking the helper
  expect(box.pictures.length).toBe(1);
  expect((await fetch(base + u1.pics[0].view)).status).toBe(200);
  expect(box.pictures.at(-1)).toContain("--view");
});

test("serve: /api/orch/pic refuses a helper answer outside the pictures folder; a helper without `picture` gets no --pictures", async () => {
  const h = home(), p1 = { format: "png", width: 3, height: 3, offset: 1, index: 0, digest: "0123456789abcdef" };
  const box = fakeExec({ rows: [{ id: "u1", k: "user", text: "x", pics: [p1] }], pictureAnswer: () => ({ type: "picture", ok: true, path: "/etc/passwd", width: 1, height: 1 }) });
  const base = start({ FEED_FILE: join(h, "feed.jsonl"), FLOCKBOOK_MODFEED: MODFEED, HERDR_HOME: h }, box.exec);
  const f = await (await fetch(base + "/api/orch/feed?terminal=t10")).json();
  const res = await fetch(base + f.rows[0].pics[0].url);
  expect(res.status).toBe(502);
  expect(await res.text()).not.toContain("root:");
  const gone = fakeExec({ rows: [{ id: "u1", k: "user", text: "x", pics: [p1] }], pictureAnswer: () => ({ type: "picture", ok: false, why: "The picture is no longer in the log." }) });
  const base2 = start({ FEED_FILE: join(h, "feed2.jsonl"), FLOCKBOOK_MODFEED: MODFEED, HERDR_HOME: h }, gone.exec);
  const f2 = await (await fetch(base2 + "/api/orch/feed?terminal=t10")).json();
  const r2 = await fetch(base2 + f2.rows[0].pics[0].url);
  expect(r2.status).toBe(404);
  expect((await r2.json()).error).toBe("The picture is no longer in the log.");
  const old = fakeExec({ rows: [{ id: "u1", k: "user", text: "x", images: 1 }], picture: false });
  const base3 = start({ FEED_FILE: join(h, "feed3.jsonl"), FLOCKBOOK_MODFEED: MODFEED, HERDR_HOME: h }, old.exec);
  await fetch(base3 + "/api/orch/feed?terminal=t10");
  expect(old.calls.find((c) => c[1] === "feed")).toEqual([MODFEED, "feed", "--terminal", "t10", "--home", h]);
});

test("web/src/orch.js pictures: attach limits, drawable pics only via /api/orch/pic, '1 image' / 'N images', paths left out, pending with files", async () => {
  const o = await import("../web/src/orch.js");
  expect(o.attachError({ type: "image/png", size: 10 })).toBeNull();
  expect(o.attachError({ type: "image/svg+xml", size: 10 })).toBe("Only PNG, JPEG, WebP or GIF");
  expect(o.attachError({ type: "image/heic", size: 10 })).toBe("Only PNG, JPEG, WebP or GIF");
  expect(o.attachError({ type: "image/jpeg", size: 0 })).toBe("Empty file");
  expect(o.attachError({ type: "image/jpeg", size: o.UPLOAD_MAX + 1 })).toBe("Over 10 MB");
  expect(o.UPLOAD_MAX).toBe(UPLOAD_MAX);
  const row = { k: "user", images: 3, pics: [{ url: "/api/orch/pic?t=" + "a".repeat(32) }, { url: "file:///etc/passwd" }, { digest: "x" }, null] };
  expect(o.picsOf(row).length).toBe(1);
  expect(o.imageCount(row)).toBe(4);
  expect(o.imageCount({ images: 1 })).toBe(1);
  expect([1, 2].map(o.imagesLabel)).toEqual(["1 image", "2 images"]);
  expect(o.withoutPaths("看 /h/paste/web-1.png\n和 '/h s/paste/a.png' 这两张", ["/h/paste/web-1.png", "/h s/paste/a.png"])).toBe("看\n和 这两张");
  expect(o.withoutPaths("/h/paste/web-1.png", ["/h/paste/web-1.png"])).toBe("");
  // a send with pictures settles on any new user row (the agent's echo names them its own way); without, only an identical one
  const rows = [{ id: "u1", k: "user", text: "继续" }];
  const p = o.pendingOf(rows, "", 1000, [{ path: "/h/paste/web-1.png", url: "/api/orch/pic?path=x" }]);
  expect(o.withPending(rows, [p]).at(-1)).toMatchObject({ k: "user", pending: true, text: "", pics: [{ url: "/api/orch/pic?path=x", file: "/h/paste/web-1.png", paste: true }] });
  expect(o.settled(p, rows, 2000)).toBe(false);
  expect(o.settled(p, [...rows, { id: "u2", k: "user", text: "[Image #1]" }], 2000)).toBe(true);
  const q = o.pendingOf(rows, "hi", 1000);
  expect(q.files).toBeUndefined();
  expect(o.settled(q, [...rows, { id: "u2", k: "user", text: "[Image #1]" }], 2000)).toBe(false);
});
