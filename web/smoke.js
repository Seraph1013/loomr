// Headless smoke & geometric regression suite of the built page against a seeded throwaway feed:
// renders the Inbox | Threads workbench (Chat | Inbox | Threads on a phone), streams a chat turn, peeks a terminal,
// answers blocked cards (including long-copy options), snoozes 1d/3d with auto-rebound, dismisses obsolete ones, quotes a thread into the Lead composer,
// filters Threads by search, quotes a message inline (hover Quote / selection pill → "Re" chip → a minimal Re [HH:MM] "anchor" — text send),
// asserts zero horizontal overflow / zero right-edge clipping / zero bounding-box overlap at 1440px, 1280px, 1080px, 1040px, 390px, 375px, 360px and 320px,
// the Chat bar: no project picker on a phone or beside an open rail, no bar at all over a phone's lone session,
// the phone's bottom dock (a narrow glass Chat | Inbox | Threads capsule and a round Outline key) under a top bar that centres the Loomr logo,
// card footers whole inside their cards, and paper-and-ink only (no blue anywhere; a tiny red / green / amber status dot is the one hue),
// sticks the chat to the bottom only while the reader is there (a ↓ pill otherwise; each capsule and tab keeps its scroll),
// grows the composer to ~5 lines then scrolls inside, shows a send at once (a failed one keeps an inline Retry),
// opens light-first (neutral paper canvas, white sheet) even under a dark system, toggles light/dark themes, and fails on any console error or page error. Screenshots land in argv[2] (default <tmpdir>/loomr-web-deliv-shots).
// Chat: alpha has one real Lead (t1 agy, guarded, with workers) and two plain sessions (t2 claude, t2qm agy), which are never
// labelled Lead; beta's lone agent (t4) is a plain session too. The Chat tab reads /api/orch/list, polls
// /api/orch/feed (ETag 304s) for the faked flockbook-modfeed rows, folds quiet chips, sends via /api/orch/send (hc send) and
// switches capsules; a second server whose hc lists no orchestrator proves the fallback to the local /api/chat/* session.
// Lead mode runs on its own server and feed copy, where beta (no Lead) holds a blocked thread and gamma has a thread but no agent, so no rail row.
// Chat pending cards run on a third server and feed copy (alpha: three blocked threads, beta: one): the Inbox's cards inside the
// chat flow, the chat's own project only, side by side in one swipeable lane, gone from Chat and Inbox at once when settled.
// Pictures: the faked modfeed has `picture` (feed --pictures rows carry pics, `picture` writes real PNGs), so row thumbnails
// load through the /api/orch/pic allowlist and open a lightbox; the composer uploads (picker, paste, drop) into a throwaway
// HERDR_HOME paste folder and sends image-only and text+image messages as Herdr's withFiles text.
// Prompts: the manager writes the one library (a row of the store), a pinned prompt is a button over the composer
// that inserts or sends, and "/" expands any of them.
// Settings: a read-only document of the config file (0 inputs, 0 selects): Lead, Worker, Worker profiles,
// the decision model, the CLIs on PATH and their live models (/api/models), the raw JSON. A change written to the file or
// through /api/config shows on Refresh or reopen. Edit with Lead posts /api/config/handoff: the sheet closes, the Chat
// opens, and the live Lead t1 gets the <loomr> CONFIG: request.
// Uses Playwright's cached chrome-headless-shell (never the user's Chrome, so no keychain prompt); CHROME_PATH overrides.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { appendEvents, makeEvent, readEvents } from "../cli/ledger.js";
import { run } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { chatHub, spawnAgent } from "../cli/chat.js";
import { setRole } from "../cli/guard.js";
import { readPrompts, writePrompts } from "../cli/prompts.js";
import { hhmm } from "./src/quote.js";
import { PENDING_TTL_MS } from "./src/orch.js";

const out = process.argv[2] ?? join(tmpdir(), "loomr-web-deliv-shots");
mkdirSync(out, { recursive: true });

// Every scene runs at once, in a process with a feed, servers and a browser of its own. LOOMR_SMOKE_SCENE=<name> runs one alone.
const SCENES = ["desk", "scroll", "worker", "lead", "rename", "inbox", "threads", "sizes", "lanes", "build", "phone", "phoneBar", "offline", "deckPhone", "deck", "deckConfirm", "deckDismiss", "cards", "sends", "outline", "outlinePhone", "copy", "slash", "prompts", "workspaces", "settings", "keys", "update", "radial", "dock", "mermaid"];
const only = process.env.LOOMR_SMOKE_SCENE;
const report = (checks) => {
  const failed = checks.filter(([, ok]) => !ok).length;
  console.log((failed ? failed + " of " + checks.length + " checks failed" : checks.length + "/" + checks.length + " checks passed") + " · screenshots in " + out);
  process.exit(failed ? 1 : 0);
};
if (!only) {
  const runs = await Promise.all(SCENES.map(async (scene) => {
    const p = Bun.spawn([process.execPath, import.meta.path, out], { env: { ...process.env, LOOMR_SMOKE_SCENE: scene }, stdout: "pipe", stderr: "inherit" });
    const [text, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    const checks = [...text.matchAll(/^(PASS|FAIL) (.*)$/gm)].map(([, verdict, name]) => [name, verdict === "PASS"]);
    // A scene that died says so: its own last line must count the checks it printed.
    if (!/^\d+( of |\/)\d+ checks /m.test(text) || (code !== 0) !== checks.some(([, ok]) => !ok)) checks.push(["scene " + scene + " ended early (exit " + code + ")", false]);
    return checks;
  }));
  const quiet = (name) => name.startsWith("0 console errors"), all = runs.flat(), loud = all.filter(([name, ok]) => quiet(name) && !ok);
  const checks = [...all.filter(([name]) => !quiet(name)), ...(loud.length ? loud : [["0 console errors and 0 page errors", true]])];
  for (const [name, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + name);
  report(checks);
}
const dir = mkdtempSync(join(tmpdir(), "loomr-web-feed-"));
// The exit hook also covers a setup that throws before the scene's try; the screenshots in `out` stay.
const dropDir = () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} };
process.on("exit", dropDir);
const file = join(dir, "loomr.db");
const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", FEED_LIVE: "t6,t7,t9" };
// The server reads liveness and runtime status from the hc fixture (no FEED_LIVE), so terminal_status reaches the page.
const MODFEED = "/fake/flockbook-modfeed";
const HERDR = join(dir, "herdr"), PASTE = join(HERDR, "flockbook", "paste");
// The servers' HOME holds three Skills for the composer's "/" completion.
const HOME = join(dir, "home");
for (const [name, description] of [["in-your-own-words", "Restate the request before acting on it"], ["diagnosing-bugs", "A loop for hard bugs"], ["reframe", "Look at the problem again from the start"]]) {
  mkdirSync(join(HOME, ".claude/skills", name), { recursive: true });
  writeFileSync(join(HOME, ".claude/skills", name, "SKILL.md"), "---\nname: " + name + "\ndescription: " + description + "\n---\n");
}
const { FEED_LIVE: _seedOnly, ...seedless } = env, serveEnv = { ...seedless, HOME, FLOCKBOOK_MODFEED: MODFEED, HERDR_HOME: HERDR, LOOMR_NO_UPDATE_CHECK: "1" };
// A real PNG (soft two-tone gradient) so the browser decodes every thumbnail; no image library needed.
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function makePng(w, h, [r1, g1, b1], [r2, g2, b2]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = (x / w + y / h) / 2, o = y * (w * 3 + 1) + 1 + x * 3;
    raw[o] = r1 + (r2 - r1) * t; raw[o + 1] = g1 + (g2 - g1) * t; raw[o + 2] = b1 + (b2 - b1) * t;
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const TONES = { a: [[238, 240, 255], [190, 198, 245]], b: [[255, 244, 230], [242, 200, 160]], c: [[232, 246, 238], [170, 215, 190]], d: [[245, 245, 245], [205, 205, 205]] };
const PIC = (digest, width, height, extra = {}) => ({ format: "png", width, height, offset: 1000 + width, index: 0, digest, ...extra });
const TERM = "$ bun test\nbun test v1.4.4\n\ntests/serve.test.js:\n✓ GET / serves the built web/dist page whole\n✓ POST /api/reply sends to the live terminal first\n\n 158 pass\n 0 fail\nRan 158 tests across 13 files. [5.31s]\n$ ";
const HC = { terminals: [
  { address: "t1", agent: "antigravity", cwd: "/Users/me/alpha", state: "live", status: "idle", turn: 40, where: "Software factory / 1" },
  { address: "t2", agent: "claude-code", cwd: "/Users/me/alpha", state: "live", status: "working", turn: 7, where: "Software factory / 6" },
  { address: "t2qm", agent: "antigravity", cwd: "/Users/me/alpha", state: "live", status: "idle", turn: 2, where: "Software factory / 7" },
  { address: "t9", name: "claude-web-ui", agent: "claude-code", parent: "t1", cwd: "/Users/me/alpha-web-ui", state: "live", status: "working", turn: 12, where: "Software factory / web-ui" },
  { address: "t8", name: "vite-dev", agent: "node", parent: "t9", cwd: "/Users/me/alpha-web-ui/web", state: "live", turn: 0, where: "Software factory / web-ui" },
  { address: "t6", name: "claude-web-perm", agent: "claude-code", parent: "t1", cwd: "/Users/me/alpha-web-perm", state: "live", status: "blocked", turn: 4, where: "Software factory / 5" },
  { address: "t7", name: "claude-web-dist", agent: "claude-code", parent: "t1", cwd: "/Users/me/alpha-web-dist", state: "live", status: "done", turn: 3, where: "Software factory / 2" },
  { address: "t5", agent: "zsh", cwd: "/Users/me/alpha", state: "live", turn: 0, where: "Software factory / 3" },
  { address: "t4", name: "beta-docs", agent: "claude-code", cwd: "/Users/me/beta", state: "live", status: "done", turn: 2, where: "beta / 1" },
  { address: "t3", agent: "claude-code", cwd: "/Users/me/alpha", state: "exited", where: "Software factory / 4" },
  { address: "t11", name: "release-notes", agent: "claude-code", parent: "t3", cwd: "/Users/me/alpha", state: "live", status: "idle", turn: 1, where: "Software factory / 8" }, // its parent is gone: an independent session
] };
// The live orchestrators' structured conversations, as flockbook-modfeed would stream them; hc send to one appends the turn
// and its answer, like the real orchestrator replying in Herdr. t4 (beta) is live but unknown to modfeed: an error row.
const O_WEB = "## O-WEB 进展\n\n- **WEB-UI** LIVE @t9：四格已接上，正在调暗色边框\n- **WEB-DIST** 待你拍板：产物是否入库（推荐提交 `web/dist/index.html`）\n- **WEB-API** ✓ 已验证\n- **WEB-PATH** 改在 `/Users/me/alpha-web-ui/web/src/components/OrchestratorCapsuleStrip.jsx`，见 https://example.com/loomr/very/long/path/that/never/breaks/anywhere\n\n```sh\nloomr brief --repo alpha\n```\n\n详见 [预览](https://example.com/loomr)。";
// modfeed rows carry epoch-ms ts: a0's and a1's give the whole-message Quote its [HH:MM].
const A0_TS = new Date(2026, 11, 11, 16, 21, 40).getTime(), A1_TS = new Date(2026, 11, 11, 16, 22, 5).getTime();
const ORCH_ROWS = {
  t1: [
    { id: "u0", k: "user", text: "看下这两张截图，暗色边框是不是不齐？", ts: 0, images: 2, pics: [PIC("aaaaaaaaaaaaaaaa", 1440, 900), PIC("bbbbbbbbbbbbbbbb", 390, 844)] },
    { id: "tl0", k: "tools", ts: 0, chips: [{ text: "Screenshot", calls: [{ name: "Bash" }] }], pics: [PIC("cccccccccccccccc", 1280, 800)] },
    { id: "a0", k: "assistant", text: "是的，右侧差 1px，已记到 **WEB-UI**。", ts: A0_TS },
    { id: "u00", k: "user", text: "远端那台机器上的图", ts: 0, images: 1 },
    { id: "u1", k: "user", text: "O-WEB 现在进展怎么样？", ts: 1 },
    { id: "tl1", k: "tools", ts: 2, chips: [{ text: "Read 2 files", calls: [{ name: "Read" }, { name: "Read" }] }, { text: "Bash", calls: [{ name: "Bash" }] }] },
    { id: "n1", k: "user", from: "t9 worker", text: "<loomr> WEB-UI evidence ready (bun run build exit 0)", ts: 3 },
    { id: "n2", k: "user", text: "<hc> t9 finished", ts: 4 },
    { id: "a1", k: "assistant", text: O_WEB, ts: A1_TS },
    { id: "f-a1", k: "footer", text: "16:22 · Worked 50s · 5 tools" },
  ],
  t2: [
    { id: "v1", k: "user", text: "t2 这边只盯 beta 的文档", ts: 1 },
    { id: "b1", k: "assistant", text: "好的，t2 的独立会话：只看 **BETA-DOCS**。", ts: 2 },
    { id: "f-b1", k: "footer", text: "15:02 · Worked 8s" },
  ],
};
const sends = [];
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
let feedDown = null; // set: every modfeed run fails with this message (a flaky or timed-out flockbook-modfeed)
const pictureRuns = [];
// flockbook-modfeed's `picture`: a real PNG of the pic's aspect in --dir, its path back (as the Rust helper answers).
const modfeedPicture = (cmd) => {
  pictureRuns.push(cmd);
  const dir = cmd[cmd.indexOf("--dir") + 1], pic = JSON.parse(cmd[cmd.indexOf("--pic") + 1]), view = cmd.includes("--view");
  const k = Math.min(1, (view ? 1600 : 640) / pic.width, (view ? 1600 : 640) / pic.height), w = Math.max(1, Math.round(pic.width * k)), h = Math.max(1, Math.round(pic.height * k));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, (view ? "v-" : "") + pic.digest + "-" + w + "x" + h + ".png");
  writeFileSync(path, makePng(w, h, ...TONES[pic.digest[0]] ?? TONES.d));
  return { code: 0, stdout: jsonl([{ type: "header", cmd: "picture", protocol: 1 }, { type: "picture", ok: true, path, width: w, height: h }, { type: "end", ok: true }]), stderr: "" };
};
const modfeedCmd = (cmd) => cmd[1] === "version"
  ? { code: 0, stdout: jsonl([{ type: "header", cmd: "version", protocol: 1 }, { type: "version", commands: ["version", "feed", "send", "picture"] }, { type: "end", ok: true }]), stderr: "" }
  : cmd[1] === "picture" ? modfeedPicture(cmd) : modfeed(cmd[cmd.indexOf("--terminal") + 1]);
const modfeed = (t) => feedDown ? { code: 1, stdout: jsonl([{ type: "error", code: "timeout", message: feedDown }]), stderr: "" }
  : ORCH_ROWS[t]
  ? { code: 0, stdout: jsonl([{ type: "header", cmd: "feed", protocol: 1 }, { type: "log", agent: "claude", path: "/fake/" + t + "/session.jsonl" }, ...ORCH_ROWS[t].map((r) => ({ type: "row", ...r })), { type: "end", ok: true }]), stderr: "" }
  : { code: 1, stdout: jsonl([{ type: "error", code: "no-terminal", message: "no terminal " + t + " in herdr-core" }]), stderr: "" };
const orchSend = (t, text) => {
  const rows = ORCH_ROWS[t], n = rows?.length;
  // loomr's own evidence/idle notes (the notify queue flushes them to an idle orchestrator) are handled quietly
  if (/^\s*<(loomr|hc)>/.test(text)) return rows?.push({ id: "n" + n, k: "user", text, ts: n }, { id: "t" + n, k: "tools", ts: n, calls: [{ name: "Bash" }] });
  sends.push([t, text]);
  if (rows) rows.push({ id: "u" + n, k: "user", text, ts: n }, { id: "t" + n, k: "tools", ts: n, calls: [{ name: "Read" }] }, { id: "a" + n, k: "assistant", text: "收到：" + text, ts: n + 1 }, { id: "f" + n, k: "footer", text: "16:30 · Worked 3s · 1 tool" });
};
// hc interrupt: each stop is logged (interrupts) and, like the real stop key, leaves the agent idle; hcOrder: interrupts and
// orchestrator sends in the order hc got them.
const interrupts = [], hcOrder = [];
const keySends = []; // every hc keys, as [terminal, ...keys]; the screen hc read answers then shows the last one
let failKeys = false; // the next hc keys fails once
let queueNextSend = false; // the next hc send to an orchestrator is only queued in the agent: no echo, and a stop drops it
let failNextSend = false, expectStatus = 0; // failNextSend: the next hc send to an orchestrator fails once (an offline Herdr), so the inline Retry shows
const hcExec = (hc) => async (cmd) => {
  if (cmd[0] === MODFEED) return modfeedCmd(cmd);
  if (failNextSend && cmd[0] === "hc" && cmd[1] === "send" && ORCH_ROWS[cmd[2]]) { failNextSend = false; return { code: 1, stdout: "", stderr: "herdr-core is not running" }; }
  if (cmd[0] === "hc" && cmd[1] === "interrupt") {
    const t = cmd.at(-1), term = hc.terminals.find((x) => x.address === t);
    interrupts.push(cmd.slice(2)); hcOrder.push("interrupt " + t);
    if (term) term.status = "idle";
    return { code: 0, stdout: JSON.stringify({ terminal: t, effect: "stopped", status: "idle" }), stderr: "" };
  }
  if (cmd[0] === "hc" && cmd[1] === "send" && cmd.length === 4 && ORCH_ROWS[cmd[2]]) { hcOrder.push("send " + cmd[2]); if (queueNextSend) queueNextSend = false; else orchSend(cmd[2], cmd[3]); }
  if (cmd[0] === "hc" && cmd[1] === "keys") {
    if (failKeys) { failKeys = false; return { code: 1, stdout: "", stderr: "hc: the pane refused the key" }; }
    keySends.push(cmd.slice(3));
  }
  const screen = keySends.length ? TERM + "pressed " + keySends.at(-1).slice(1).join(" ") : TERM;
  return cmd[1] === "read" ? { code: 0, stdout: screen, stderr: "" } : cmd[1] === "ls" ? { code: 0, stdout: JSON.stringify(hc), stderr: "" } : { code: 0, stdout: "", stderr: "" };
};
const exec = hcExec(HC);
// Same desk without any live top-level agent: Chat falls back to the local /api/chat/* orchestrator.
const execLocal = hcExec({ terminals: HC.terminals.filter((t) => t.parent || t.agent === "zsh") });
const feed = async (args, input = "", as = {}, runExec = exec, now = Date.now()) => {
  const r = await run(args, { env: { ...env, ...as }, exec: runExec, stdin: () => input, now });
  if (r.code !== 0) throw new Error("seed " + args.join(" ") + ": " + (r.err || r.out));
};
const worker = (t) => ({ FEED_AUTHOR: "worker:" + t, FEED_TERMINAL: t });
const copyLog = (from, to) => appendEvents(to, () => readEvents(from));
// The receipt a passing loomr verify leaves. The seeded heads are made up, so no checkout holds them for it to run in.
const receipt = (to, head) => appendEvents(to, () => [makeEvent({ kind: "verify", role: "system", repo: "alpha", author: env.FEED_AUTHOR, terminal: env.FEED_TERMINAL, evidence: { cmd: "bun test", exit: 0, head, tree: head, summary: null } })]);

await feed(["post", "--repo", "alpha", "--thread", "O-WEB", "--title", "把 Loomr Web 工作台做到产品级质感（信息架构瘦身、零溢出与暗亮色一致精致）", "--body", "React 19 + Vite + Tailwind v4 + shadcn/ReUI"]);
// Five deliverables a worker handed in five days ago: they wait behind Unverified's "+N older" row.
for (let i = 1; i <= 5; i++) {
  const then = Date.now() - 5 * 86400e3 + i * 60e3;
  await feed(["post", "--repo", "alpha", "--thread", "DELIV-" + i, "--title", "交付物分组回归样本 " + i], "", {}, exec, then);
  await feed(["reply", "DELIV-" + i, "--kind", "evidence", "--cmd", "bun run build", "--exit", "0", "--head", "d" + i + "0000000000", "--summary", "样本成果 " + i, "--url", "https://example.com/loomr/deliv-" + i, "-"], "样本 " + i, worker("t3"), exec, then + 1000);
}
await feed(["post", "--repo", "alpha", "--parent", "O-WEB", "--thread", "WEB-UI", "--title", "React + Vite 重做工作台：统一顶栏与三栏节奏、消除重复项目选择器", "--body", "-"], "用 **React 19 + Vite** 重做工作台：\n\n- 对话、待决、动态三格\n- 单文件产物内联进 `loomr serve`");
await feed(["dispatch", "WEB-UI", "--worker", "claude-web-ui", "--terminal", "t9", "--accept", "照完成标准贴证据"]);
await feed(["reply", "WEB-UI", "--kind", "progress", "-"], "对话、待决、动态三格已接上 **/api/state**，正在调暗色边框。", worker("t9"));
await feed(["reply", "WEB-UI", "--kind", "decision", "--role", "orchestrator", "-"], "暗色边框统一用 `border` token，不再手写 zinc 色值。");
await feed(["reply", "WEB-UI", "--kind", "evidence", "--cmd", "bun run build", "--exit", "0", "--head", "e29d7630c0ffee", "--summary", "桌面暗色截图与长标题验收阶段成果预览页", "--url", "https://example.com/loomr/desktop-dark.png", "-"], "产物 720KB 单文件", worker("t9"));
// A worker stuck on a terminal trust/permission prompt: hc says t6 is blocked, so Active badges it a loud Blocked.
await feed(["post", "--repo", "alpha", "--parent", "O-WEB", "--thread", "WEB-PERM", "--title", "终端权限确认框卡住的 worker（醒目 Blocked 徽章回归）"]);
await feed(["dispatch", "WEB-PERM", "--worker", "claude-web-perm", "--terminal", "t6", "--accept", "照完成标准贴证据"]);
await feed(["reply", "WEB-PERM", "--kind", "progress", "-"], "正在改 web/src/work.jsx，等终端里的权限确认。", worker("t6"));
await feed(["post", "--repo", "alpha", "--parent", "WEB-UI", "--thread", "WEB-MD", "--title", "对话气泡支持 Markdown、代码横向滚动与超长外链安全换行"]);
await feed(["post", "--repo", "alpha", "--parent", "O-WEB", "--thread", "WEB-DIST", "--title", "确认构建产物入库方式"]);
await feed(["dispatch", "WEB-DIST", "--worker", "claude-web-dist", "--terminal", "t7", "--accept", "给出方案"]);
await feed(["reply", "WEB-DIST", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "提交 web/dist/index.html", "--option", "install.sh 现场构建", "--recommend", "提交 web/dist/index.html", "-"],
  "构建产物要不要入库？\n\n- **提交产物**：`bun test` 与 `bin/loomr` 不依赖 node_modules\n- **现场构建**：仓库更干净，但 install.sh 需要联网装依赖", worker("t7"));
// Realistic long-copy blocked decision to lock down multi-line CJK + English option geometry and zero overlap.
const LONG_OPT_A = "A: 上同 VPC 常驻 GPU (AWS g6.xlarge 1xL4, 东京按需约 $847/月, 1年预留约 $500-590/月), CPU 兜底";
const LONG_OPT_B = "B: 先不上常驻 GPU，做零成本优化（线上 8188 调小 -c、预热高频标签组合、监控内测自由文本比例后再决定）";
await feed(["post", "--repo", "alpha", "--parent", "O-WEB", "--thread", "WEB-GPU", "--title", "向量模型要不要上常驻 GPU（含超长中文英文混排待决选项回归用例）"]);
await feed(["reply", "WEB-GPU", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", LONG_OPT_A, "--option", LONG_OPT_B, "--recommend", LONG_OPT_B, "-"],
  "影响面：冷轮的 21% 受益，整体冷轮 P50 只再降约 95ms、P95 约 113ms；现在整轮 P50 1.9s、P95 2.9s。每月 $500–850 换这点收益，现阶段不划算；内测后自由文本查询明显增多再上，迁移不用重算向量。");
await feed(["post", "--repo", "alpha", "--parent", "O-WEB", "--thread", "WEB-API", "--title", "HTTP API 契约回归"]);
await feed(["reply", "WEB-API", "--kind", "evidence", "--cmd", "bun test tests/serve.test.js", "--exit", "0", "--head", "abc1234def5678", "--summary", "12 pass", "ok"], "", worker("t3"));
receipt(file, "abc1234def5678");
await feed(["post", "--repo", "beta", "--thread", "BETA-DOCS", "--title", "整理 README 的安装段落", "--body", "-"], "x".repeat(1500) + "\n结尾");
// Multi-event task to verify one-card-per-task, batched history (10 + Older) and full-history search.
await feed(["post", "--repo", "alpha", "--thread", "WEB-HIST", "--title", "前十明星候选页与动态历史批加载回归", "--body", "初始任务目标"]);
await feed(["reply", "WEB-HIST", "--kind", "progress", "-"], "排查历史唯一锚点 Safari 封面黑屏问题", worker("t9"));
for (let i = 1; i <= 11; i++) await feed(["reply", "WEB-HIST", "--kind", "progress", "-"], `常规阶段进展 ${i}`, worker("t9"));
await feed(["reply", "WEB-HIST", "--kind", "evidence", "--cmd", "bun test tests/panel.test.mjs", "--exit", "0", "--head", "f00ba4123456", "--summary", "前十明星候选页做完了，动态批加载全绿", "--url", "https://example.com/loomr/stars-preview", "-"], "前十明星候选页做完了，已过回归", worker("t9"));

mkdirSync(join(dir, "chat"), { recursive: true });
const ts = (m) => new Date(Date.now() - m * 60000).toISOString();
writeFileSync(join(dir, "chat", "alpha.jsonl"), [
  { ts: ts(9), role: "human", text: "O-WEB 现在进展怎么样？" },
  { ts: ts(8), role: "assistant", text: "## O-WEB 进展\n\n- **WEB-UI** LIVE @t9：四格已接上，正在调暗色边框\n- **WEB-DIST** 待你拍板：产物是否入库（推荐提交 `web/dist/index.html`）\n- **WEB-API** ✓ 已验证\n\n```sh\nloomr brief --repo alpha\n```\n\n详见 [预览](https://example.com/loomr)。" },
].map((m) => JSON.stringify(m)).join("\n") + "\n");

const chat = chatHub({ dir: join(dir, "chat"), env: { ...process.env, FAKE_LOG: join(dir, "stdin.log") }, cwdOf: () => dir, brief: async () => "",
  spawn: (argv, opts) => spawnAgent(["bun", join(import.meta.dir, "../tests/fake-agent.js"), ...argv.slice(1)], opts) });
// t1 is the guarded orchestrator: it leads the capsules although t2 is the one working.
setRole(file, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
const server = serve({ port: 0, env: serveEnv, exec, chat });
const base = "http://127.0.0.1:" + server.port;
const serverLocal = serve({ port: 0, env: serveEnv, exec: execLocal, chat });
const baseLocal = "http://127.0.0.1:" + serverLocal.port;

// Lead mode's desk: a copy of the feed with beta blocked on the human, and an hc that swallows sends (the main one logs them).
mkdirSync(join(dir, "orch-mode"));
const fileOrch = join(dir, "orch-mode", "loomr.db"), HC_ORCH = { terminals: HC.terminals }, readOrch = hcExec(HC_ORCH);
const execOrch = async (cmd) => (cmd[0] === "hc" && cmd[1] === "send" ? { code: 0, stdout: "", stderr: "" } : readOrch(cmd));
copyLog(file, fileOrch);
await feed(["post", "--repo", "beta", "--thread", "BETA-ASK", "--title", "beta 没有 Lead 的待决"], "", { FEED_FILE: fileOrch }, execOrch);
await feed(["reply", "BETA-ASK", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "发", "--option", "不发", "--recommend", "发", "-"], "要不要发？", { FEED_FILE: fileOrch }, execOrch);
setRole(fileOrch, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
const serverOrch = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileOrch }, exec: execOrch, chat });
await feed(["post", "--repo", "gamma", "--thread", "GAMMA-IDEA", "--title", "gamma has no agent yet"], "later", { FEED_FILE: fileOrch }, execOrch);
const baseOrch = "http://127.0.0.1:" + serverOrch.port;

// The Chat's pending lane: a copy of the same feed with a third blocked thread in alpha and one in beta; its sends are kept apart.
mkdirSync(join(dir, "chat-pending"));
const fileDeck = join(dir, "chat-pending", "loomr.db"), deckEnv = { FEED_FILE: fileDeck }, readDeck = hcExec(HC), deckSends = [];
const execDeck = async (cmd) => { if (cmd[0] === "hc" && cmd[1] === "send") { deckSends.push([cmd[2], cmd[3]]); return { code: 0, stdout: "", stderr: "" }; } return readDeck(cmd); };
copyLog(fileOrch, fileDeck);
await feed(["post", "--repo", "alpha", "--thread", "WEB-NAME", "--title", "新入口叫什么名字"], "", deckEnv, execDeck);
await feed(["reply", "WEB-NAME", "--kind", "blocked", "--blocked-kind", "needs_input", "-"], "没有候选项，直接写一个名字就行。", deckEnv, execDeck);
setRole(fileDeck, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
const serverDeck = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileDeck }, exec: execDeck, chat });
const baseDeck = "http://127.0.0.1:" + serverDeck.port;

// The Lead's cards: t1 asks a two-question picker (one choice, then many) and, once answered, waits for an approval. The
// fake helper answers `card` from what waits now, and `answer` / `approve` move the log on the way the agent would. `cardSays`:
// the next outcomes the helper reports instead of "sent" (a picker that moved on screen), one per call.
mkdirSync(join(dir, "cards"));
const fileCards = join(dir, "cards", "loomr.db");
copyLog(file, fileCards);
setRole(fileCards, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
const CARD_Q = { toolUseId: "toolu_q", agent: "claude", delivery: "picker", state: "pending", questions: [
  { id: "a", header: "Build", text: "web/dist/index.html 要不要随源码一起提交？", multi: false, options: [{ label: "提交产物", detail: "部署时不再现场构建", recommended: true }, { label: "只提交源码" }] },
  { id: "b", header: "Checks", text: "合并前还要跑哪些检查？", multi: true, options: [{ label: "bun test" }, { label: "web smoke" }, { label: "harness check · 一条很长很长的选项文字用来确认三百二十像素的窄屏上也会整齐换行而不是溢出" }] }] };
const CARD_P = { toolUseId: "toolu_p", title: "Bash command", command: "rm -rf web/dist && bun run build --outDir web/dist --emptyOutDir", tool: "Bash", state: "pending" };
const cardsBase = () => [
  { id: "cu1", k: "user", text: "开始合并前的准备", ts: 1 },
  { id: "cq0", k: "question", ts: 2, question: { toolUseId: "toolu_q0", agent: "claude", state: "answered", answers: ["main"], questions: [{ id: "z", text: "合到哪个分支？", multi: false, options: [{ label: "main" }, { label: "dev" }] }] } },
  { id: "ca1", k: "assistant", text: "先确认两件事。", ts: 3 },
];
const cardLog = { rows: cardsBase(), card: null, answers: [], approves: [], says: [] };
const cardsReset = () => { cardLog.rows = [...cardsBase(), { id: "cq1", k: "question", ts: 4, question: { ...CARD_Q } }]; cardLog.card = { kind: "question", request: "toolu_q", unread: 0, question: CARD_Q }; cardLog.says = []; };
cardsReset();
const helperOut = (cmd, ...lines) => ({ code: 0, stdout: jsonl([{ type: "header", cmd, protocol: 1 }, ...lines, { type: "end", ok: true }]), stderr: "" });
const execCards = async (cmd) => {
  if (cmd[0] !== MODFEED || cmd[1] === "version" || cmd[1] === "picture" || cmd[cmd.indexOf("--terminal") + 1] !== "t1") return exec(cmd);
  const arg = (k) => cmd[cmd.indexOf(k) + 1];
  if (cmd[1] === "feed") return helperOut("feed", { type: "log", agent: "claude", path: "/fake/t1/cards.jsonl" }, ...cardLog.rows.map((r) => ({ type: "row", ...r })));
  if (cmd[1] === "card") return helperOut("card", cardLog.card ? { type: "card", ...cardLog.card } : { type: "card" });
  const said = cardLog.says.shift();
  if (said) return helperOut(cmd[1], { type: "done", ...said });
  if (cmd[1] === "answer") {
    const answers = JSON.parse(arg("--answers"));
    cardLog.answers.push([arg("--request"), answers]);
    const q = cardLog.rows.find((r) => r.question?.toolUseId === arg("--request"));
    if (q) q.question = { ...q.question, state: "answered", answers: answers.map((a, i) => [...a.picks.map((p) => CARD_Q.questions[i].options[p].label), ...(a.other ? [a.other] : [])].join(", ")) };
    cardLog.rows.push({ id: "cp1", k: "perm", ts: 5, text: CARD_P.title, perm: { ...CARD_P } });
    cardLog.card = { kind: "approval", request: "toolu_p", title: CARD_P.title, command: CARD_P.command, tool: "Bash" };
    return helperOut("answer", { type: "done", result: "sent" });
  }
  if (cmd[1] === "approve") {
    cardLog.approves.push([arg("--request"), cmd.includes("--allow") ? "allow" : "deny"]);
    const p = cardLog.rows.find((r) => r.perm?.toolUseId === arg("--request"));
    if (p) p.perm = { ...p.perm, state: "resolved" };
    cardLog.rows.push({ id: "ca2", k: "assistant", text: "产物已重建，准备合并。", ts: 6 });
    cardLog.card = null;
    return helperOut("approve", { type: "done", result: "sent" });
  }
  return exec(cmd);
};
const serverCards = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileCards }, exec: execCards, chat });
const baseCards = "http://127.0.0.1:" + serverCards.port;

const cache = join(homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
const shell = existsSync(cache) && readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().at(-1);
const executablePath = process.env.CHROME_PATH ?? (shell && readdirSync(join(cache, shell)).filter((d) => d.startsWith("chrome-headless-shell-")).map((d) => join(cache, shell, d, "chrome-headless-shell"))[0]);
// SMOKE_ENGINE=webkit runs the same suite in Playwright's WebKit (the iPhone's engine); Chromium is the default.
const onWebkit = process.env.SMOKE_ENGINE === "webkit";
if (!executablePath && !onWebkit) throw new Error("no chrome-headless-shell: bunx playwright install chromium-headless-shell, or set CHROME_PATH");

const browser = onWebkit ? await webkit.launch(process.env.WEBKIT_PATH ? { executablePath: process.env.WEBKIT_PATH } : {}) : await chromium.launch({ executablePath, args: ["--use-mock-keychain", "--password-store=basic"] });
const errors = [];
const checks = [];
const check = (name, ok) => { checks.push([name, ok]); console.log((ok ? "PASS " : "FAIL ") + name); };
// theme: "dark" stores the header toggle's choice before load; the page is light-first and never follows a dark system.
const feedStatus = [];
// before(page) runs ahead of the first load (a fake clock, say). restarts: the server goes away under the page on purpose, so a
// connection it cuts is no error; an answer with an error status still is.
const open = async ({ theme, url = base, before, restarts = false, ...opts }) => {
  const ctx = await browser.newContext({ deviceScaleFactor: 2, ...opts });
  if (theme) await ctx.addInitScript((m) => localStorage.setItem("loomr.theme", m), theme);
  const page = await ctx.newPage();
  if (before) await before(page);
  // The error statuses the smoke provokes on purpose, one at a time (expectStatus: a send while Herdr is down, then Retry, is a
  // 502) are the only expected errors.
  page.on("console", (m) => { if (restarts && /^Failed to load resource: (?!the server responded)/.test(m.text())) return; if (m.type() === "error" && !(expectStatus && m.text().includes("status of " + expectStatus))) errors.push("console: " + m.text()); else if (m.type() === "error") expectStatus = 0; });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("response", (r) => { if (r.url().includes("/api/orch/feed")) feedStatus.push(r.status()); });
  await page.goto(url);
  return page;
};
// Polls a textarea's value: the quote lands one render after the click.
const valueOf = async (loc, want) => {
  const end = Date.now() + 3000;
  let v = await loc.inputValue();
  while (v !== want && Date.now() < end) { await new Promise((r) => setTimeout(r, 50)); v = await loc.inputValue(); }
  if (v !== want) throw new Error("composer holds " + JSON.stringify(v) + ", want " + JSON.stringify(want));
};
// Screenshots wait for the 4s toast to leave, so it never covers the content being shown.
const settle = (p) => p.locator('[role="status"]').waitFor({ state: "detached", timeout: 6000 }).catch(() => {});
// The Threads a search leaves: the server answers it, so the cards are waited for.
const foundAre = async (p, ids) => {
  const now = () => p.locator("[data-stream-card]").evaluateAll((els) => els.map((e) => e.getAttribute("data-stream-card")).join(","));
  const end = Date.now() + 4000;
  while ((await now()) !== ids && Date.now() < end) await p.waitForTimeout(50);
  if ((await now()) !== ids) throw new Error("the search shows " + (await now()) + ", want " + ids);
};
const step = async (name, fn) => { try { await fn(); check(name, true); } catch (err) { check(name + " · " + err.message.split("\n").filter((l) => l.trim()).slice(0, 3).join(" | "), false); } };

// Geometric regression checks: zero horizontal overflow, zero right-edge clipping, single-line status chrome,
// and zero bounding-box overlap between pending body, multi-line option buttons, and reply input.
// 3+ live orchestrators on a 390px phone: the page never gets wider than the screen (scrollWidth <= 390, strictly), the
// capsules scroll sideways inside their own lane on one line, and the conversation's text keeps clear of the right edge.
async function assertPhoneCapsules(page, vw) {
  const m = await page.evaluate(() => {
    const doc = document.documentElement, body = document.body, pane = document.querySelector('section[aria-label="Lead chat"]');
    const group = pane.querySelector('[role="radiogroup"][aria-label="Live agents"]'), lane = group.closest("[data-orch-lane]") ?? group;
    const radios = [...group.querySelectorAll('[role="radio"]')].map((b) => { const r = b.getBoundingClientRect(); return { h: Math.round(r.height), lines: Math.round(r.height / parseFloat(getComputedStyle(b).lineHeight || "16")) }; });
    const lr = lane.getBoundingClientRect();
    const text = [...pane.querySelectorAll("[data-row] p, [data-row] li, [data-row] h2, [data-row] pre, [data-row='user'] > div")].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
    return { doc: doc.scrollWidth, body: body.scrollWidth, pane: pane.scrollWidth, n: radios.length, radios, lane: { right: lr.right, sw: lane.scrollWidth, cw: lane.clientWidth }, textRight: Math.max(...text.map((r) => r.right)) };
  });
  const bad = [];
  if (m.doc > vw || m.body > vw || m.pane > vw) bad.push("page wider than the phone: " + JSON.stringify({ doc: m.doc, body: m.body, pane: m.pane }));
  if (m.n < 3) bad.push("expected 3+ capsules, got " + m.n);
  if (m.radios.some((r) => r.h > 34)) bad.push("a capsule wrapped: " + JSON.stringify(m.radios));
  if (m.lane.right > vw) bad.push("capsule lane clipped past the right edge " + m.lane.right);
  if (!(m.textRight <= vw - 12)) bad.push("conversation text runs into the right edge: " + m.textRight);
  if (bad.length) throw new Error(bad.join("; "));
}

// The rail's brand: both vectors drawn, named Loomr, clear of the Lead switch, and zero-hue in the theme that is on.
async function assertBrand(page) {
  const m = await page.evaluate(() => {
    const el = document.querySelector('aside[aria-label="Projects and live terminals"] [role="img"][aria-label="Loomr"]');
    if (!el) return null;
    const box = (n) => { const r = n.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width, h: r.height }; };
    const mark = el.querySelector('svg[data-brand="mark"]'), word = el.querySelector('svg[data-brand="wordmark"]');
    return { dark: document.documentElement.classList.contains("dark"), mark: box(mark), word: box(word), next: box(el.nextElementSibling), last: box(el.parentElement.lastElementChild), rail: box(el.closest("aside")),
      back: getComputedStyle(mark.children[0]).fill, ink: getComputedStyle(mark.children[1]).fill, stroke: getComputedStyle(word).stroke, cap: getComputedStyle(word).strokeLinecap };
  });
  if (!m) throw new Error("no Loomr brand in the rail");
  const [ink, back] = m.dark ? ["rgb(255, 255, 255)", "rgb(82, 82, 82)"] : ["rgb(17, 17, 17)", "rgb(212, 212, 212)"];
  if (m.ink !== ink || m.stroke !== ink || m.back !== back || m.cap !== "round") throw new Error("brand colours: " + JSON.stringify(m));
  if (m.mark.w !== 24 || m.mark.h !== 24 || m.word.w < 40 || m.word.l < m.mark.r || m.word.r > m.next.l || m.last.r > m.rail.r) throw new Error("brand layout: " + JSON.stringify(m));
}

async function assertNoOverflow(page) {
  const bad = await page.evaluate(() => {
    const issues = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) issues.push(`document overflow ${doc.scrollWidth} > ${doc.clientWidth}`);
    const vw = window.innerWidth;
    for (const vp of document.querySelectorAll("[data-scroll-viewport]")) {
      const r = vp.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (vp.scrollWidth > vp.clientWidth + 1) issues.push(`scroll viewport overflow ${vp.scrollWidth} > ${vp.clientWidth}`);
    }
    for (const el of document.querySelectorAll("[data-pending-card], [data-chat-card], [data-pin], [data-stream-card], [data-pending-actions]")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      // A slide waiting beside the one in view lies past the edge on purpose: only the Chat lane's current card is measured.
      const lane = el.closest("[data-chat-track]")?.getBoundingClientRect(), slide = el.closest("[data-chat-card]")?.getBoundingClientRect();
      if (lane && (slide.left >= lane.right - 40 || slide.right <= lane.left + 40)) continue;
      if (el.scrollWidth > el.clientWidth + 1) issues.push(`${el.tagName} overflow ${el.scrollWidth} > ${el.clientWidth}`);
      if (r.right > vw + 1) issues.push(`${el.tagName} clipped past viewport right ${Math.round(r.right)} > ${vw}`);
      const vp = el.closest("[data-scroll-viewport]");
      if (vp) {
        const vr = vp.getBoundingClientRect();
        if (r.right > vr.right + 1) issues.push(`${el.tagName} clipped past column right ${Math.round(r.right)} > ${Math.round(vr.right)}`);
      }
    }
    for (const row of document.querySelectorAll("[data-pending-actions]")) {
      const btns = [...row.querySelectorAll("button")].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
      const rr = row.getBoundingClientRect();
      btns.forEach((a, i) => {
        if (a.height > 40) issues.push(`pending action ${i} wrapped (${Math.round(a.height)}px)`);
        if (a.right > rr.right + 1 || a.left < rr.left - 1) issues.push(`pending action ${i} clipped`);
        for (const b of btns.slice(i + 1)) if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) issues.push("pending actions overlap");
      });
    }
    for (const pin of document.querySelectorAll("[data-pin]")) {
      const pr = pin.getBoundingClientRect();
      if (pr.width <= 0) continue;
      for (const act of pin.querySelectorAll("button, a[aria-label]")) {
        const ar = act.getBoundingClientRect();
        if (ar.right > pr.right + 1) issues.push(`pin action clipped right ${Math.round(ar.right)} > ${Math.round(pr.right)}`);
        if (ar.width < 20) issues.push(`pin action too narrow ${Math.round(ar.width)}px`);
      }
    }
    return issues;
  });
  if (bad.length) throw new Error(bad.join("; "));
}

async function assertSingleLineChrome(page) {
  const bad = await page.evaluate(() => {
    const issues = [];
    for (const sel of ["#count", "[data-chat-status]"]) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 24) issues.push(`${sel} wrapped to ${Math.round(r.height)}px`);
    }
    for (const tab of document.querySelectorAll('[role="tab"]')) {
      const r = tab.getBoundingClientRect();
      if (r.width > 0 && tab.scrollWidth > tab.clientWidth + 1) issues.push(`tab overflow ${tab.textContent}`);
    }
    return issues;
  });
  if (bad.length) throw new Error(bad.join("; "));
}

async function assertLongDecisionGeometry(page, threadId, attr = "data-pending-card") {
  const card = page.locator(`[${attr}="${threadId}"]`);
  await card.waitFor();
  const bad = await card.evaluate((root) => {
    const issues = [];
    const body = root.querySelector("[data-pending-body]");
    const reply = root.querySelector("[data-pending-reply]");
    const opts = [...root.querySelectorAll("[data-decision-option]")];
    if (!body || !reply || opts.length < 2) return ["missing pending card geometry nodes"];
    const br = body.getBoundingClientRect();
    const rr = reply.getBoundingClientRect();
    const rects = opts.map((o) => o.getBoundingClientRect());
    const intersects = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    opts.forEach((o, i) => {
      const r = rects[i];
      if (r.top < br.bottom - 1) issues.push(`option ${i} overlaps body above (${Math.round(r.top)} < ${Math.round(br.bottom)})`);
      if (r.bottom > rr.top + 1) issues.push(`option ${i} overlaps reply below (${Math.round(r.bottom)} > ${Math.round(rr.top)})`);
      if (o.scrollHeight > o.clientHeight + 2) issues.push(`option ${i} text overflows height (${o.scrollHeight} > ${o.clientHeight})`);
      if (o.scrollWidth > o.clientWidth + 2) issues.push(`option ${i} text overflows width (${o.scrollWidth} > ${o.clientWidth})`);
      if (r.height < 40) issues.push(`long option ${i} looks cramped/clipped (${Math.round(r.height)}px)`);
      const badge = o.querySelector(".opt-tag");
      if (o.dataset.recommended === "true" && (!badge || badge.textContent.trim() !== "Recommended")) issues.push(`recommended option ${i} lost its Recommended label`);
      if (o.dataset.recommended === "true" && badge) {
        const lbl = o.querySelector(".opt-lbl").getBoundingClientRect(), b = badge.getBoundingClientRect(), room = o.querySelector(".opt-text").getBoundingClientRect().width;
        if (lbl.height < 24 && lbl.width + b.width + 12 <= room && b.top > lbl.top + 4) issues.push(`short recommended option ${i} pushed Recommended to its own line though it fits`);
      }
      if (o.dataset.recommended === "true" && badge && badge.getBoundingClientRect().height > 24) {
        issues.push(`recommended badge wrapped (${Math.round(badge.getBoundingClientRect().height)}px)`);
      }
    });
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        if (intersects(rects[i], rects[j])) issues.push(`option ${i} overlaps option ${j}`);
      }
    }
    const confirm = root.querySelector("[data-decision-confirm]"), own = root.querySelector("[data-reply-open]");
    if (!confirm) return [...issues, "no Confirm under the options"];
    const kr = confirm.getBoundingClientRect(), cr = root.getBoundingClientRect();
    if (kr.top < Math.max(...rects.map((r) => r.bottom)) - 1) issues.push("Confirm is not under the options");
    if (kr.left < cr.left || kr.right > cr.right + 1) issues.push("Confirm leaves its card");
    if (kr.height < (innerWidth < 1024 ? 40 : 30)) issues.push(`Confirm is a small target (${Math.round(kr.height)}px)`);
    if (parseFloat(getComputedStyle(confirm).borderRadius) < kr.height / 2) issues.push("Confirm is not a full pill");
    if (own && intersects(kr, own.getBoundingClientRect())) issues.push("Confirm overlaps Write your own");
    return issues;
  });
  if (bad.length) throw new Error(bad.join("; "));
}

// What a decision card says: its radios (label → picked), and whether Confirm is open.
const picksOf = (card) => card.evaluate((root) => {
  const all = [...root.querySelectorAll('[role="radiogroup"] [role="radio"]')], confirm = root.querySelector("[data-decision-confirm]");
  return { options: all.length, picked: all.filter((o) => o.getAttribute("aria-checked") === "true").map((o) => o.querySelector(".opt-lbl").textContent), confirm: !confirm.disabled, name: confirm.textContent };
});
const picksAre = async (card, picked, when) => {
  const s = await picksOf(card);
  if (s.options < 2 || s.name !== "Confirm" || s.picked.join("|") !== (picked ?? "") || s.confirm !== (picked != null)) throw new Error(when + ": " + JSON.stringify(s));
};
const pickThenConfirm = async (card, name) => {
  await card.getByRole("radio", { name }).click();
  await card.getByRole("button", { name: "Confirm", exact: true }).click();
};

// Ink only: every rendered colour is a grey step (paper, ink, hairlines); the hues allowed are a tiny red / green / amber status dot and the
// red "!" badge of what waits for the human (.bang: at most 16px tall and 34px wide).
// Each computed colour is normalised through a 1×1 canvas (so oklch / color-mix / rgba all compare the same way).
async function assertInkOnly(page, where = "") {
  const bad = await page.evaluate(() => {
    const cv = document.createElement("canvas"); cv.width = cv.height = 1;
    const cx = cv.getContext("2d", { willReadFrequently: true });
    const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data]; };
    const COLOR = /(rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b)/gi;
    const hueOf = ([r, g, b]) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return 0; const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
    const issues = new Set();
    const DOT = ".dot, .tl-dot";
    for (const el of document.querySelectorAll("body *")) {
      if (el.closest("img, picture, video, canvas, [data-pics] button, [data-attachment]")) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const props = [["color", cs.color], ["background", cs.backgroundColor], ["shadow", cs.boxShadow]];
      for (const side of ["Top", "Right", "Bottom", "Left"]) if (parseFloat(cs["border" + side + "Width"]) > 0) props.push(["border", cs["border" + side + "Color"]]);
      if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) props.push(["outline", cs.outlineColor]);
      if (cs.textDecorationLine !== "none") props.push(["decoration", cs.textDecorationColor]);
      if (el instanceof SVGElement) props.push(["fill", cs.fill], ["stroke", cs.stroke]);
      for (const [prop, value] of props) {
        for (const c of String(value ?? "").match(COLOR) ?? []) {
          const [r, g, b, a] = rgba(c), spread = Math.max(r, g, b) - Math.min(r, g, b);
          if (a < 26 || spread <= 24) continue;
          const hue = hueOf([r, g, b]), blue = hue >= 170 && hue <= 290;
          const dot = prop === "background" && el.matches(DOT) && !blue && el.getBoundingClientRect().width <= 10;
          const box = el.getBoundingClientRect(), bang = prop === "background" && el.matches(".bang[data-alert]") && (hue >= 340 || hue <= 10) && box.height <= 16 && box.width <= 34;
          if (dot || bang) continue;
          const name = el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".") : "");
          issues.add((blue ? "BLUE " : "hue ") + prop + " " + c + " on " + name);
        }
      }
    }
    return [...issues].slice(0, 12);
  });
  if (bad.length) throw new Error("colour beyond paper/ink" + (where ? " (" + where + ")" : "") + ": " + bad.join("; "));
}

// Card footers (@term, Quote, Snooze, N events) sit whole inside their card: no clipping past its edges, no overlap, one line each.
async function assertCardFoot(page) {
  const bad = await page.evaluate(() => {
    const issues = [];
    for (const foot of document.querySelectorAll("[data-pending-actions], [data-card-foot]")) {
      const card = foot.closest("[data-pending-card], [data-chat-card], [data-stream-card]");
      const fr = foot.getBoundingClientRect();
      if (!card || fr.width <= 0) continue;
      const cr = card.getBoundingClientRect();
      if (fr.left < cr.left - 1 || fr.right > cr.right + 1 || fr.bottom > cr.bottom + 1) issues.push("footer escapes its card " + (card.dataset.pendingCard || card.dataset.chatCard || card.dataset.streamCard));
      const kids = [...foot.querySelectorAll(":scope button, :scope a, :scope [data-past-worker]")].filter((k) => !k.closest('[role="menu"]')).map((k) => [k, k.getBoundingClientRect()]).filter(([, r]) => r.width > 0);
      kids.forEach(([k, r], i) => {
        if (r.left < cr.left - 1 || r.right > cr.right + 1) issues.push("footer control clipped: " + k.textContent.trim());
        if (r.height > 42) issues.push("footer control wrapped: " + k.textContent.trim() + " " + Math.round(r.height) + "px");
        if (k.scrollWidth > k.clientWidth + 1) issues.push("footer control text cut: " + k.textContent.trim());
        for (const [k2, b] of kids.slice(i + 1)) if (!k.contains(k2) && !k2.contains(k) && r.left < b.right - 1 && r.right > b.left + 1 && r.top < b.bottom - 1 && r.bottom > b.top + 1) issues.push("footer controls overlap: " + k.textContent.trim() + " / " + k2.textContent.trim());
      });
      for (const menu of foot.querySelectorAll('[role="menu"]')) {
        const mr = menu.getBoundingClientRect();
        if (mr.right > window.innerWidth + 1 || mr.left < -1) issues.push("snooze menu leaves the viewport");
        const lane = foot.closest("[data-chat-track]")?.getBoundingClientRect();
        if (lane && (mr.top < lane.top || mr.bottom > lane.bottom)) issues.push("snooze menu clipped by the Chat lane");
      }
    }
    return issues;
  });
  if (bad.length) throw new Error(bad.join("; "));
}

// Light is one white paper: the page, the rail, the chat, the board and its cards (or an open drawer) all resolve to #fff, and the
// order comes from whitespace, so no structural border or 1px outline is drawn around the rail's rows, the columns or the cards.
async function assertAllWhite(page, where) {
  const bad = await page.evaluate(() => {
    const issues = [], clear = (c) => /^(transparent|rgba\(.*, 0\))$/.test(c);
    const ground = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!clear(c)) return c; } return "none"; };
    const seen = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0);
    const rail = 'aside[aria-label="Projects and live terminals"]', cards = "[data-pending-card], [data-chat-card], [data-stream-card]:not(.calm)";
    const papers = ["body", "#root > div", "main", rail, '[aria-label="Lead chat"]', "[data-worker]", "[data-panel]", '[role="dialog"]', cards];
    for (const sel of papers) for (const el of seen(sel)) if (ground(el) !== "rgb(255, 255, 255)") issues.push(sel + " is " + ground(el));
    for (const el of seen([rail, rail + " *", "main", "[data-panel]", cards, "[data-history-panel]"].join(", "))) {
      const cs = getComputedStyle(el);
      if (["Top", "Right", "Bottom", "Left"].some((s) => parseFloat(cs["border" + s + "Width"]) > 0 && !clear(cs["border" + s + "Color"]))) issues.push("a line on " + el.tagName.toLowerCase() + "." + el.className);
    }
    for (const el of seen(cards)) if (/ 0px 0px 0px 1px/.test(getComputedStyle(el).boxShadow)) issues.push("an outlined card");
    return [...new Set(issues)].slice(0, 8);
  });
  if (bad.length) throw new Error("not one white paper (" + where + "): " + bad.join("; "));
}

const chroma = (c) => { const [r, g, b] = (String(c).match(/[\d.]+/g) ?? []).map(Number); return (Math.max(r, g, b) - Math.min(r, g, b)) / 255; };

// Selects a phrase inside the first rendered message paragraph containing it (scrolled to the middle), like a drag would.
const selectPhrase = (p, phrase) => p.evaluate((phrase) => {
  const walk = document.createTreeWalker(document.querySelector('section[aria-label="Lead chat"]'), NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const i = n.data.indexOf(phrase);
    if (i < 0 || !n.parentElement.closest("[data-quotable]")) continue;
    n.parentElement.scrollIntoView({ block: "center" });
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + phrase.length);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    return true;
  }
  throw new Error("phrase not in a quotable message: " + phrase);
}, phrase);
const chipText = async (chip) => (await chip.innerText()).replace(/\s+/g, " ").trim();
// Thumbnails decode (naturalWidth > 0) once loaded: the bytes came back through the allowlist as real PNGs.
const picsLoaded = async (loc) => {
  const end = Date.now() + 6000;
  for (;;) {
    const st = await loc.evaluateAll((els) => els.map((i) => ({ ok: i.complete && i.naturalWidth > 0, src: i.getAttribute("src") })));
    if (st.length && st.every((x) => x.ok)) return st;
    if (Date.now() > end) throw new Error("pictures not loaded: " + JSON.stringify(st));
    await new Promise((r) => setTimeout(r, 100));
  }
};
const pngFile = (name, w = 320, h = 200, tone = "a") => ({ name, mimeType: "image/png", buffer: makePng(w, h, ...TONES[tone]) });
// The chat viewport's scroll geometry: gap is the distance from the bottom edge.
const chatGeo = (p) => p.locator('section[aria-label="Lead chat"] [data-scroll-viewport]').evaluate((v) => ({ top: v.scrollTop, gap: v.scrollHeight - v.scrollTop - v.clientHeight, h: v.clientHeight }));
const RAIL = 'aside[aria-label="Projects and live terminals"]';
// Every rail row painted with a background (the pointer parked away): the one grey row, read from pixels, not classes.
const greys = async (p, park = true) => {
  if (park) await p.mouse.move(700, 5);
  await p.waitForTimeout(220); // the .14s background transition
  return p.locator(RAIL + " .srow").evaluateAll((els) => els.filter((e) => !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(getComputedStyle(e).backgroundColor))
    .map((e) => e.dataset.space ?? e.dataset.terminal ?? e.dataset.orchRow ?? e.textContent.trim()));
};
const greyIs = async (p, want, when, park) => {
  const got = await greys(p, park), cur = await p.locator(RAIL + ' [aria-current="true"]').count();
  if (JSON.stringify(got) !== JSON.stringify(want ? [want] : [])) throw new Error(when + ": grey rows " + JSON.stringify(got) + ", want " + want);
  if (cur !== got.length) throw new Error(when + ": " + cur + " aria-current rows for " + got.length + " grey");
};
const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": " + JSON.stringify(got) + ", want " + JSON.stringify(want)); };
// "Quoted" shows for 1.2 s only, which a busy machine can miss: the page itself notes what the button read when it turned.
const cite = async (b) => {
  await b.evaluate((e) => {
    e.smokeCited = null;
    new MutationObserver((_, o) => { if (e.dataset.quoted === "true") { e.smokeCited = [e.innerText.trim(), true]; o.disconnect(); } }).observe(e, { attributes: true, attributeFilter: ["data-quoted"] });
  });
  await b.click();
};
const quoteSays = async (b, want) => { // the label and its icon: "Quoted" as cite() caught it, "Quote" as it reads now
  const end = Date.now() + 3000, read = () => b.evaluate((e, past) => (past ? e.smokeCited : null) ?? [e.innerText.trim(), e.dataset.quoted === "true"], want === "Quoted");
  let got = await read();
  while (got[0] !== want && Date.now() < end) { await b.page().waitForTimeout(40); got = await read(); }
  if (got[0] !== want || got[1] !== (want === "Quoted")) throw new Error("Quote button reads " + JSON.stringify(got) + ", want " + want);
};
// The Inbox's cards inside the Chat flow. lane(): what the Chat shows; deckInbox(): its Inbox twin.
const lane = (p) => p.evaluate(() => {
  const t = document.querySelector("[data-chat-track]");
  if (!t) return { ids: "", page: null, height: 0 };
  const box = t.getBoundingClientRect(), cards = [...t.querySelectorAll("[data-chat-card]")].map((c) => [c, c.getBoundingClientRect()]);
  const view = cards.filter(([, r]) => r.left >= box.left && r.right <= box.right + 1);
  return {
    ids: cards.map(([c]) => c.dataset.chatCard).sort().join(" "), order: cards.map(([c]) => c.dataset.chatCard), current: view.map(([c]) => c.dataset.chatCard).join(" "),
    page: document.querySelector("[data-chat-page]")?.textContent ?? null, lines: new Set(cards.map(([, r]) => Math.round(r.bottom))).size,
    height: Math.round(t.closest("[data-chat-pending]").getBoundingClientRect().height), tallest: Math.round(Math.max(...cards.map(([, r]) => r.height))),
    snap: getComputedStyle(t).scrollSnapType, after: [...document.querySelectorAll('section[aria-label="Lead chat"] [data-row]')].every((r) => r.getBoundingClientRect().bottom <= box.top + 1),
  };
});
const laneIs = async (p, want, what) => {
  const end = Date.now() + 8000;
  let l;
  do { l = await lane(p); if (Object.entries(want).every(([k, v]) => l[k] === v)) return l; await p.waitForTimeout(50); } while (Date.now() < end);
  throw new Error(what + ": " + JSON.stringify(l) + ", want " + JSON.stringify(want));
};
const deckInbox = (p) => p.locator("[data-pending-card]").evaluateAll((els) => els.map((e) => e.dataset.pendingCard).sort().join(" "));
// A finger drags the card in view: dx < 0 brings the next one. Chromium gets a real touch gesture; WebKit has none to synthesize.
const swipe = async (p, dx) => {
  const b = await p.locator("[data-chat-track]").boundingBox();
  if (onWebkit) return p.locator("[data-chat-track]").evaluate((t, d) => t.scrollBy({ left: -Math.sign(d) * (t.firstElementChild.offsetWidth + 12), behavior: "smooth" }), dx);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height - 80), xDistance: dx, yDistance: 0, gestureSourceType: "touch", speed: 900 });
  await cdp.detach();
};
// The colour each rail row's LED wears, by terminal; and the Chat header's light with its word.
const LIGHT = ["red", "green", "amber", "hollow"];
const railLights = (rail) => rail.locator("[data-led]").evaluateAll((els, L) => Object.fromEntries(els.map((e) => [(e.closest("[data-orch-row]")?.dataset.orchRow ?? e.closest("[data-terminal]").dataset.terminal), L.filter((c) => e.classList.contains(c)).join("+")])), LIGHT);
const chatLight = (pane) => pane.locator("[data-chat-status]").evaluate((e, L) => L.filter((c) => e.querySelector(".dot").classList.contains(c)).join("+") + " " + e.textContent.trim(), LIGHT);
// The Lead mode desk: its page, rail and what they read.
const leadDesk = async () => {
  const om = await open({ url: baseOrch, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const omRail = om.locator(RAIL), omSwitch = omRail.getByRole("button", { name: "Lead mode" });
  const railRows = () => omRail.evaluate((el) => ({
    spaces: [...el.querySelectorAll("[data-space]")].map((b) => b.dataset.space + ":" + (b.closest(".srow").querySelector("[data-space-fold]")?.getAttribute("aria-expanded") ?? "-")).join(" "),
    rows: [...el.querySelectorAll("[data-orch-row], button[data-terminal]:not(.srow-main)")].map((b) => b.dataset.orchRow ?? b.dataset.terminal).join(" "),
    sessions: el.querySelectorAll("[data-sessions]").length, all: el.querySelector('[data-space="*"]').innerText.replace(/\s+/g, " ").trim(),
  }));
  const inbox = () => om.locator("[data-pending-card]").evaluateAll((els) => els.map((e) => e.dataset.pendingCard).sort().join(" "));
  const inboxTab = () => om.getByRole("tab", { name: /Inbox/ }).innerText().then((t) => t.replace(/\s+/g, " ").trim());
  const pressed = async (want) => { if ((await omSwitch.getAttribute("aria-pressed")) !== want) throw new Error("Lead mode aria-pressed is not " + want); };
  const modeKept = () => om.evaluate(() => localStorage.getItem("loomr.leadMode"));
  const until = async (read, want, what) => { const end = Date.now() + 3000; let got = await read(); while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) { await om.waitForTimeout(50); got = await read(); } same(got, want, what); };
  const railBadge = (sel) => omRail.locator(sel).first().evaluate((e) => { const b = e.matches("[data-alert]") ? e : e.querySelector("[data-alert]"); return b ? b.textContent : null; });
  const fullRowsOpen = (spaces) => spaces === "*:- alpha:true beta:true";
  return { om, omRail, omSwitch, railRows, inbox, inboxTab, pressed, modeKept, until, railBadge, fullRowsOpen };
};
// The conversation a desk send leaves behind, for the scenes that only read it.
const asked = () => orchSend("t1", "截图前最后确认一下？");

const scenes = {};

scenes.desk = async () => {
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  await step("desktop 1440px renders chat history and both pending cards (including long-copy options)", async () => {
    await page.locator('[data-pending-card="WEB-DIST"]').getByText("确认构建产物入库方式").waitFor(); // the rail row reads the same title now
    await page.locator('[data-pending-card="WEB-GPU"]').getByText("向量模型要不要上常驻 GPU").waitFor();
    await page.getByText("O-WEB 进展").waitFor();
  });
  await step("desktop 1440px shows 3 columns: spaces + hc process tree, the Lead chat, the workbench", async () => {
    await page.locator('[data-cols="3"]').waitFor();
    for (const s of ['[data-space="*"]', '[data-space="alpha"]', '[data-space="beta"]', "[data-orchestrator]", '[data-terminal="t9"]', '[data-terminal="t8"]', '[data-terminal="t7"]']) await page.locator(s).waitFor();
    if (await page.locator('[data-terminal="t5"]').count()) throw new Error("zsh shell shown by default");
    if (await page.locator('[data-terminal="t3"]').count()) throw new Error("exited terminal shown");
    await page.getByLabel("Ask Lead").waitFor();
    await page.getByRole("tab", { name: /Inbox/ }).waitFor();
  });
  await step("desktop: a renamed Herdr workspace (Software factory) labels repo alpha's row, keyed and talking by the repo, with no 4xx", async () => {
    const row = page.locator('[data-space="alpha"]');
    const label = (await row.locator("span").first().innerText()).replace(/\s+/g, " ").trim(), repo = (await row.locator("[data-space-repo]").innerText()).trim();
    if (!label.startsWith("Software factory") || repo !== "alpha") throw new Error("alpha's row reads: " + label + " / " + repo);
    if (await page.locator('[data-space="Software factory"], [data-space="Software-factory"]').count()) throw new Error("the workspace name became a repo of its own");
    const s = await page.evaluate(() => fetch("/api/terminals").then((r) => r.json()));
    const t1 = s.terminals.find((t) => t.address === "t1");
    if (t1?.repo !== "alpha" || t1.workspace !== "Software factory") throw new Error("t1 is " + JSON.stringify(t1));
    const codes = await page.evaluate(() => Promise.all(["/api/orch/list?repo=alpha", "/api/chat/history?repo=alpha"].map((u) => fetch(u).then((r) => r.status))));
    if (codes.some((c) => c !== 200)) throw new Error("statuses " + codes);
  });
  await step("desktop right column has exactly 3 tabs: Inbox | Threads | Outline", async () => {
    const tabs = await page.getByRole("tab").allInnerTexts();
    const names = tabs.map((t) => t.replace(/\d+/g, "").trim());
    if (names.join("|") !== "Inbox|Threads|Outline") throw new Error("tabs are " + names.join("|"));
  });
  await step("desktop 1440px geometry: zero overflow, single-line status, non-overlapping long options", async () => {
    await assertNoOverflow(page);
    await assertSingleLineChrome(page);
    await assertLongDecisionGeometry(page, "WEB-GPU");
    await assertCardFoot(page);
    await assertInkOnly(page, "1440 dark inbox");
  });
  const chatPane = page.locator('section[aria-label="Lead chat"]');
  await step("Chat connects to alpha's live Herdr agents: guarded t1 first, Lead · agy / Session · claude / Session · agy capsules (only t1 is a Lead; raw tXXX only in tooltips and the placeholder free of it), no claude|agy + New", async () => {
    await page.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    const radios = chatPane.getByRole("radiogroup", { name: "Live agents" }).getByRole("radio");
    const caps = await radios.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    if (caps.join("|") !== "Lead · agy|Session · claude|Session · agy") throw new Error("capsules are " + caps.join("|"));
    const engines = (await radios.allInnerTexts()).map((t) => t.trim());
    if (engines.join("|") !== "Lead · agy|Session · claude|Session · agy") throw new Error("capsule faces read " + engines.join("|") + " (a Lead and sessions: each says its own kind)");
    if (await chatPane.locator("[data-chat-kind]").count()) throw new Error("the header names one kind over a mixed list");
    if ((await chatPane.getByRole("radio", { name: "Lead · agy" }).getAttribute("aria-checked")) !== "true") throw new Error("t1 not picked");
    const tips = await chatPane.getByRole("radiogroup", { name: "Live agents" }).getByRole("radio").evaluateAll((els) => els.map((e) => e.dataset.orchPick + "=" + (e.getAttribute("title") ?? "")));
    for (const tip of tips) { const [t, title] = tip.split("="); if (!title.startsWith(t + " ")) throw new Error("capsule " + t + " lost its address tooltip: " + title); }
    const ph = await page.getByLabel("Ask Lead").getAttribute("placeholder");
    if (ph !== "Message Lead · agy…") throw new Error("placeholder reads " + JSON.stringify(ph));
    const head = await chatPane.locator(":scope > div").first().innerText();
    const raw = HC.terminals.map((t) => t.address).filter((a) => new RegExp("(^|[^A-Za-z0-9])" + a + "([^A-Za-z0-9]|$)").test(head + " " + ph));
    if (raw.length) throw new Error("raw terminal ids in the chat header / placeholder: " + raw.join(","));
    if (await chatPane.getByRole("radiogroup", { name: "Lead agent" }).count()) throw new Error("claude|agy switch still shown");
    if (await chatPane.getByRole("button", { name: "New" }).count()) throw new Error("New session button still shown");
    same(await chatLight(chatPane), "amber Idle", "the header of an idle Lead");
  });
  await step("rail LEDs are a strict traffic light: green only on a working terminal, amber on done / idle / no status, red on a blocked terminal or thread", async () => {
    const want = { t1: "amber", t9: "green", t8: "amber", t6: "red", t7: "red", t2: "green", t2qm: "amber", t11: "amber", t4: "amber" }; // t7 is done, its thread waits for the human
    const rail = page.locator('aside[aria-label="Projects and live terminals"]');
    same(await railLights(rail), want, "the rail's LEDs");
    const green = await rail.locator(".dot.green[data-led]").evaluateAll((els) => els.map((e) => e.closest("[data-terminal]").dataset.terminal).sort());
    same(green, HC.terminals.filter((t) => t.status === "working").map((t) => t.address).sort(), "the green LEDs");
  });
  await step("left rail is human-only: Lead (no 1v1) · agy, active t1 not repeated, its workers nest under it, sessions apart, no raw tXXX as visible text", async () => {
    const rail = page.locator('aside[aria-label="Projects and live terminals"]'), orchRow = rail.locator("[data-orchestrator]");
    const head = (await orchRow.innerText()).replace(/\s+/g, " ").trim();
    if (head !== "LEAD agy") throw new Error("Lead row reads " + JSON.stringify(head));
    if ((await orchRow.getAttribute("data-orch-terminal")) !== "t1" || !(await orchRow.getAttribute("title"))?.includes("t1")) throw new Error("Lead row lost its t1 tooltip");
    if (await rail.locator('[data-terminal="t1"]').count()) throw new Error("the active Lead t1 is rendered again as a tree row");
    const roles = await rail.locator("[data-terminal]").evaluateAll((els) => els.map((e) => [e.dataset.terminal, e.dataset.depth, e.dataset.role]));
    const want = [["t9", "1", "Worker"], ["t8", "2", "Session"], ["t6", "1", "Worker"], ["t7", "1", "Worker"], ["t2", "0", "Session"], ["t2qm", "0", "Session"], ["t11", "0", "Session"], ["t4", "0", "Session"]];
    if (JSON.stringify(roles) !== JSON.stringify(want)) throw new Error("rail rows " + JSON.stringify(roles));
    const row = (t) => rail.locator(`[data-terminal="${t}"]`);
    if ((await row("t9").locator("[data-row-label]").innerText()).trim() !== "React + Vite 重做工作台：统一顶栏与三栏节奏、消除重复项目选择器") throw new Error("t9 should read its thread title");
    if ((await row("t9").locator("[data-row-meta]").innerText()).trim() !== "Worker · claude · WEB-UI") throw new Error("t9 meta " + (await row("t9").locator("[data-row-meta]").innerText()));
    if ((await row("t8").locator("[data-row-label]").innerText()).trim() !== "vite-dev") throw new Error("t8 should keep its explicit name");
    if ((await row("t7").locator("[data-row-label]").innerText()).trim() !== "确认构建产物入库方式") throw new Error("t7 should read its thread title");
    for (const [t, eng] of [["t2", "claude"], ["t2qm", "agy"]]) if ((await row(t).innerText()).replace(/\s+/g, " ").trim() !== "Session " + eng) throw new Error(t + " should read Session " + eng + ", never Lead");
    if ((await rail.locator(".tag").allInnerTexts()).join("|") !== "LEAD") throw new Error("more than one Lead tag in the rail");
    const text = await rail.innerText();
    if (/1v1/.test(text)) throw new Error("1v1 still in the left rail");
    const raw = HC.terminals.map((t) => t.address).filter((a) => new RegExp("(^|[^A-Za-z0-9])" + a + "([^A-Za-z0-9]|$)").test(text));
    if (raw.length) throw new Error("raw terminal ids printed in the rail: " + raw.join(","));
    for (const [t] of roles) if (!(await row(t).getAttribute("title"))?.includes(t)) throw new Error(t + " lost its address tooltip");
    await assertBrand(page);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-left-rail.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
  });
  await step("Herdr rows render as one conversation: user bubble, Markdown answer, quiet chip that expands, footer timestamp", async () => {
    await chatPane.locator('[data-row="user"]').getByText("O-WEB 现在进展怎么样？").waitFor();
    await chatPane.locator('[data-row="assistant"] h2').getByText("O-WEB 进展").waitFor();
    const chip = chatPane.locator('[data-quiet="quiet-tl1"] button');
    if ((await chip.innerText()).trim() !== "2 notes · 3 quiet tool calls") throw new Error("quiet chip reads " + (await chip.innerText()));
    if (await chatPane.getByText("WEB-UI evidence ready").count()) throw new Error("a <loomr> note leaked out of the quiet chip");
    await chatPane.locator('[data-row="footer"]').getByText("16:22 · Worked 50s · 5 tools").waitFor();
    await chip.click();
    const detail = chatPane.locator('[data-quiet="quiet-tl1"] [data-quiet-detail]');
    await detail.getByText("3 tool calls (read, edit, shell…) done without a reply").waitFor();
    await detail.getByText("Handled quietly: 2 worker notes · 3 tool calls").waitFor();
    await assertNoOverflow(page);
    await assertSingleLineChrome(page);
  });
  await step("a reply's lines stay lines: every newline is one line break, a • line keeps its indent, code is untouched", async () => {
    const blocks = [
      "🔹 Top point:\n  • first sub point  \n  • second sub point", // the first sub point ends in a hard break: still one break
      "😇 how can i resume my last loomr\n👉 How can I resume my last Loomr session? (Missing noun)",
      "- a list item\n  • under the item\n😇 also under it", // a tight list item has no <p>
      "🔹 After a blank line:",
      "    • four spaces, not a code block",
      "```\n  • code\n  stays\n```",
    ];
    ORCH_ROWS.t1.push({ id: "lines", k: "assistant", text: blocks.join("\n\n"), ts: 5 });
    const md = chatPane.locator('[data-row="assistant"] .md').filter({ hasText: "🔹 Top point:" });
    await md.waitFor();
    const got = await md.locator(":scope > *").evaluateAll((els) => els.map((e) => e.innerText.trimEnd()));
    ORCH_ROWS.t1.pop();
    await md.waitFor({ state: "detached" });
    const sp = (n) => "\u2002".repeat(n), want = [
      "🔹 Top point:\n" + sp(2) + "• first sub point\n" + sp(2) + "• second sub point",
      "😇 how can i resume my last loomr\n👉 How can I resume my last Loomr session? (Missing noun)",
      "a list item\n" + sp(2) + "• under the item\n😇 also under it",
      "🔹 After a blank line:",
      sp(4) + "• four spaces, not a code block",
      "  • code\n  stays",
    ];
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error("the reply reads " + JSON.stringify(got));
  });
  await step("the feed is polled every 2s with an ETag: steady polls come back 304", async () => {
    const from = feedStatus.length;
    await page.waitForTimeout(4600);
    const seen = feedStatus.slice(from);
    if (seen.length < 2) throw new Error("only " + seen.length + " feed polls in 4.6s");
    if (!seen.includes(304)) throw new Error("no 304 among " + seen.join(","));
  });
  await step("send goes to the live orchestrator via /api/orch/send (hc send t1), shows at once and its answer lands in the feed", async () => {
    await page.getByLabel("Ask Lead").fill("截图前最后确认一下？");
    await page.keyboard.press("Enter");
    await chatPane.locator('[data-row="user"]').getByText("截图前最后确认一下？").waitFor();
    await chatPane.getByText("收到：截图前最后确认一下？").waitFor();
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", "截图前最后确认一下？"])) throw new Error("hc send got " + JSON.stringify(sends));
    if ((await chatPane.locator('[data-row="user"]').getByText("截图前最后确认一下？").count()) !== 1) throw new Error("optimistic bubble not replaced by the feed row");
    if (await chatPane.locator('[data-pending="true"]').count()) throw new Error("a pending bubble is left behind");
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-light-herdr-chat.png") });
  });
  await step("message Quote: hover reveals one quiet Quote per message, chip shows Re HH:MM + anchor, × / Esc clear it, a send carries only Re [HH:MM] \"anchor\" — text", async () => {
    const ta = page.getByLabel("Ask Lead"), chip = chatPane.locator("[data-quote-chip]"), btn = chatPane.locator('[data-quote-row="a0"]');
    await page.mouse.move(0, 0);
    if (Number(await btn.evaluate((el) => getComputedStyle(el).opacity)) !== 0) throw new Error("Quote visible without hover");
    const n = await chatPane.locator('[data-row="assistant"]:has([data-quote-row="a0"]) [data-quote-row]').count();
    if (n !== 1) throw new Error("the a0 message carries " + n + " Quote buttons, want 1");
    if (await chatPane.locator('[data-quiet] [data-quote-row], [data-row="footer"] [data-quote-row]').count()) throw new Error("quiet chips / footers carry a Quote");
    await chatPane.locator('[data-row="assistant"]:has([data-quote-row="a0"])').hover();
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('[data-quote-row="a0"]')).opacity) > 0.9);
    await btn.click();
    await chip.waitFor();
    const time = hhmm(A0_TS);
    if (!/^\d\d:\d\d$/.test(time)) throw new Error("fixture ts gave no time");
    if ((await chipText(chip)) !== "Re " + time + " 是的，右侧差 1px，已记到 WEB-UI") throw new Error("chip reads " + JSON.stringify(await chipText(chip)));
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Ask Lead", null, { timeout: 2000 }).catch(() => { throw new Error("composer not focused after Quote"); });
    if ((await ta.inputValue()) !== "") throw new Error("the quote leaked into the textarea");
    await chip.getByRole("button", { name: "Clear quote" }).click();
    await chip.waitFor({ state: "detached" });
    await btn.click();
    await chip.waitFor();
    await ta.press("Escape");
    await chip.waitFor({ state: "detached" });
    await btn.click();
    await chip.waitFor();
    await assertNoOverflow(page);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-chat-quote-chip.png") });
    await ta.fill("展开 WEB-DIST");
    await page.keyboard.press("Enter");
    const want = 'Re [' + time + '] "是的，右侧差 1px，已记到 WEB-UI" — 展开 WEB-DIST';
    await chatPane.getByText("收到：" + want).waitFor();
    const sent = sends.at(-1);
    if (JSON.stringify(sent) !== JSON.stringify(["t1", want])) throw new Error("hc send got " + JSON.stringify(sent));
    if (sent[1].length > 60 || /\*\*|。/.test(sent[1])) throw new Error("the send pasted the message back: " + sent[1]);
    if (await chip.count()) throw new Error("chip left after the send");
  });
  await step("selection Quote: a phrase highlighted inside one message floats a paper Quote pill; it sets Re: \"phrase\" and sends Re: \"phrase\" — text; a two-message selection shows no pill", async () => {
    const ta = page.getByLabel("Ask Lead"), chip = chatPane.locator("[data-quote-chip]"), pill = chatPane.locator("[data-quote-pill]");
    await page.evaluate(() => {
      const ms = [...document.querySelectorAll('section[aria-label="Lead chat"] [data-quotable]')], r = document.createRange();
      r.setStart(ms[0], 0); r.setEnd(ms[1], ms[1].childNodes.length);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    });
    await page.waitForTimeout(300);
    if (await pill.count()) throw new Error("a selection across two messages showed the pill");
    await selectPhrase(page, "右侧差 1px");
    await pill.waitFor();
    const [pb, sb, cb] = await Promise.all([pill.boundingBox(), chatPane.boundingBox(), page.evaluate(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: r.x, y: r.y, bottom: r.bottom }; })]);
    if (pb.x < sb.x || pb.x + pb.width > sb.x + sb.width) throw new Error("pill outside the chat pane " + JSON.stringify(pb));
    if (pb.y + pb.height > cb.y || cb.y - (pb.y + pb.height) > 24) throw new Error("pill not just above the selection " + JSON.stringify({ pb, cb }));
    await page.screenshot({ path: join(out, "desktop-chat-selection-pill.png") });
    await pill.click();
    await chip.waitFor();
    if ((await chip.getAttribute("data-selected")) !== "true" || (await chipText(chip)) !== "Re 右侧差 1px") throw new Error("chip reads " + JSON.stringify(await chipText(chip)));
    if (await pill.count()) throw new Error("pill left after quoting");
    if (await page.evaluate(() => getSelection().toString())) throw new Error("selection kept after quoting");
    await ta.fill("这个 1px 修了吗");
    await page.keyboard.press("Enter");
    const want = 'Re: "右侧差 1px" — 这个 1px 修了吗';
    await chatPane.getByText("收到：" + want).waitFor();
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", want])) throw new Error("hc send got " + JSON.stringify(sends.at(-1)));
    await assertNoOverflow(page);
  });
  await step("row pictures: user-row thumbnails via the /api/orch/pic allowlist, the quiet chip keeps its tool screenshot, '1 image' fallback", async () => {
    const user = chatPane.locator('[data-row="user"] [data-pics="2"] img');
    const st = await picsLoaded(user);
    if (!st.every((x) => /^\/api\/orch\/pic\?t=[0-9a-f]{32}$/.test(x.src))) throw new Error("thumbnail srcs " + JSON.stringify(st));
    await picsLoaded(chatPane.locator("[data-quiet] [data-pics] img"));
    if ((await chatPane.locator("[data-images-label]").allInnerTexts()).map((t) => t.trim()).join("|") !== "1 image") throw new Error("missing the '1 image' fallback");
    if (!pictureRuns.some((c) => c.includes("--box")) || pictureRuns.some((c) => c[3] !== "/fake/t1/session.jsonl")) throw new Error("picture runs " + JSON.stringify(pictureRuns.map((c) => c.slice(1, 4))));
    const denied = (await Promise.all(["/api/orch/pic?path=%2Fetc%2Fpasswd", "/api/orch/pic?t=" + "0".repeat(32)].map((u) => fetch(base + u)))).map((r) => r.status);
    if (denied.join() !== "403,403") throw new Error("pic allowlist answered " + denied);
    await assertNoOverflow(page);
  });
  await step("lightbox: a thumbnail opens it full-screen (object-contain, viewer size), ← → walk, Esc / × / backdrop close", async () => {
    const lb = page.locator("[data-lightbox]");
    await chatPane.getByRole("button", { name: "Open image 1" }).first().click();
    await lb.waitFor();
    const [v] = await picsLoaded(lb.locator("img"));
    if (!v.src.endsWith("&size=view")) throw new Error("lightbox src " + v.src);
    if ((await lb.locator("img").evaluate((i) => getComputedStyle(i).objectFit)) !== "contain") throw new Error("lightbox image is not object-contain");
    await lb.getByText("1 / 2").waitFor();
    await page.keyboard.press("ArrowRight");
    await lb.getByText("2 / 2").waitFor();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-lightbox.png") });
    await page.keyboard.press("Escape");
    await lb.waitFor({ state: "detached" });
    await chatPane.getByRole("button", { name: "Open image 1" }).first().click();
    await lb.getByRole("button", { name: "Close" }).click();
    await lb.waitFor({ state: "detached" });
    await chatPane.getByRole("button", { name: "Open image 2" }).first().click();
    await lb.waitFor();
    await page.mouse.click(720, 20); // the scrim above the picture
    await lb.waitFor({ state: "detached" });
  });
  await step("attach by picker: uploads into the paste folder with a progress strip, image-only send → hc send <paste path>, shows as a picture bubble", async () => {
    await chatPane.locator("[data-attach-input]").setInputFiles(pngFile("shot.png", 480, 300, "b"));
    await chatPane.locator('[data-attachment="ok"]').waitFor();
    const send = chatPane.getByRole("button", { name: "Send" });
    if (await send.isDisabled()) throw new Error("image-only send is disabled");
    await send.click();
    await chatPane.locator("[data-attachments]").waitFor({ state: "detached" });
    const sent = sends.at(-1);
    if (sent[0] !== "t1" || !new RegExp("^" + PASTE + "/web-\\d{8}-\\d{6}-[0-9A-F]{6}\\.png$").test(sent[1])) throw new Error("hc send got " + JSON.stringify(sent));
    if (!existsSync(sent[1])) throw new Error("upload not in the paste folder");
    const bubble = chatPane.locator('[data-row="user"]:not([data-pending]) [data-pics="1"] img').last();
    await bubble.waitFor();
    await picsLoaded(bubble);
    if (!(await bubble.getAttribute("src")).startsWith("/api/orch/pic?path=")) throw new Error("upload bubble src " + (await bubble.getAttribute("src")));
    if ((await chatPane.locator('[data-row="user"]').last().innerText()).includes(PASTE)) throw new Error("the paste path shows as text");
  });
  await step("paste + drop + ×: a pasted and a dropped image join the strip, × removes one, an SVG is refused with a reason, text + image sends as withFiles", async () => {
    const ta = page.getByLabel("Ask Lead");
    const b64 = (f) => f.buffer.toString("base64");
    const put = async (sel, type, f) => page.evaluate(([sel, type, b64, name]) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), dt = new DataTransfer();
      dt.items.add(new File([bin], name, { type: "image/png" }));
      const el = document.querySelector(sel);
      if (type === "paste") el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      else { el.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true })); el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); }
    }, [sel, type, b64(f), f.name]);
    await put('section[aria-label="Lead chat"] textarea', "paste", pngFile("pasted.png", 200, 200, "c"));
    await put('section[aria-label="Lead chat"] [data-row]', "drop", pngFile("dropped.png", 300, 160, "a"));
    await chatPane.locator('[data-attachment="ok"]').nth(1).waitFor();
    await chatPane.locator("[data-attach-input]").setInputFiles({ name: "x.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>") });
    await chatPane.locator('[data-attachment="err"]').waitFor();
    await chatPane.getByRole("alert").getByText("Only PNG, JPEG, WebP or GIF").waitFor();
    await chatPane.getByRole("button", { name: "Remove x.svg" }).click();
    await chatPane.getByRole("button", { name: "Remove dropped.png" }).click();
    if ((await chatPane.locator("[data-attachment]").count()) !== 1) throw new Error("× did not remove");
    await ta.fill("两张图里留这张");
    await page.keyboard.press("Enter");
    await chatPane.locator("[data-attachments]").waitFor({ state: "detached" });
    const sent = sends.at(-1);
    if (!new RegExp("^两张图里留这张 " + PASTE + "/web-\\S+\\.png$").test(sent[1])) throw new Error("hc send got " + JSON.stringify(sent));
    const row = chatPane.locator('[data-row="user"]:not([data-pending])', { hasText: "两张图里留这张" }).last();
    await row.waitFor();
    await picsLoaded(row.locator("img"));
    if ((await row.innerText()).trim() !== "两张图里留这张") throw new Error("bubble text " + JSON.stringify(await row.innerText()));
    await assertNoOverflow(page);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-chat-images.png") });
  });
  await step("a capsule switches to a plain session (Session · claude = t2), remembered per repo, and back", async () => {
    await chatPane.getByRole("radio", { name: "Session · claude" }).click();
    await page.locator('[data-chat-mode="herdr"][data-orch="t2"]').waitFor();
    await chatPane.getByText("t2 的独立会话").waitFor();
    if (await chatPane.getByText("O-WEB 现在进展怎么样？").count()) throw new Error("t1's rows still shown on t2");
    same(await chatLight(chatPane), "green Working", "the header of a working session");
    if ((await page.evaluate(() => localStorage.getItem("loomr.orch.alpha"))) !== "t2") throw new Error("pick not remembered");
    if ((await page.getByLabel("Message Session · claude").getAttribute("placeholder")) !== "Message Session · claude…") throw new Error("t2 placeholder");
    await chatPane.getByRole("radio", { name: "Lead · agy" }).click();
    await page.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await chatPane.getByText("收到：截图前最后确认一下？").waitFor();
  });
};

scenes.scroll = async () => {
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  const chatPane = page.locator('section[aria-label="Lead chat"]');
  await step("sticky bottom + jump pill: new rows follow only at the bottom; reading back up is never pulled down, a ↓ pill jumps to the latest; each capsule keeps its scroll", async () => {
    const vp = chatPane.locator("[data-scroll-viewport]");
    const n0 = ORCH_ROWS.t1.length;
    // Earlier steps scrolled messages into view (Quote, pictures): start from the latest.
    await page.waitForFunction(() => { const v = document.querySelector('section[aria-label="Lead chat"] [data-scroll-viewport]'); return document.querySelector("[data-jump-bottom]") || v.scrollHeight - v.scrollTop - v.clientHeight < 4; });
    if (await chatPane.locator("[data-jump-bottom]").count()) await chatPane.locator("[data-jump-bottom]").click();
    await page.waitForFunction(() => { const v = document.querySelector('section[aria-label="Lead chat"] [data-scroll-viewport]'); return v.scrollHeight - v.scrollTop - v.clientHeight < 4; });
    for (let i = 0; i < 14; i++) ORCH_ROWS.t1.push({ id: "fill" + i, k: "assistant", text: "滚动填充第 " + i + " 段：" + "这一段只为让对话足够长，好检验吸底与跳底。".repeat(4), ts: 100 + i });
    await chatPane.getByText("滚动填充第 13 段").waitFor();
    await page.waitForTimeout(300);
    let g = await chatGeo(page);
    if (g.gap > 4) throw new Error("new rows at the bottom did not follow: gap " + g.gap);
    if (await chatPane.locator("[data-jump-bottom]").count()) throw new Error("jump pill shown while at the bottom");
    await vp.hover();
    await page.mouse.wheel(0, -2400);
    await chatPane.locator("[data-jump-bottom]").waitFor();
    await page.waitForTimeout(200);
    const up = await chatGeo(page);
    if (up.gap < 400) throw new Error("wheel up did not leave the bottom: gap " + up.gap);
    ORCH_ROWS.t1.push({ id: "fill-late", k: "assistant", text: "上翻时到达的新消息：不应把人拽回底部", ts: 200 });
    await chatPane.getByText("上翻时到达的新消息").waitFor();
    await page.waitForTimeout(500);
    g = await chatGeo(page);
    if (Math.abs(g.top - up.top) > 2) throw new Error("a new row pulled the reader down: " + up.top + " → " + g.top);
    await chatPane.locator("[data-jump-bottom]").waitFor();
    const pill = await chatPane.locator("[data-jump-bottom]").boundingBox(), box = await vp.boundingBox();
    if (pill.x + pill.width > box.x + box.width || pill.y + pill.height > box.y + box.height || pill.x < box.x + box.width / 2) throw new Error("jump pill not at the viewport's bottom right");
    if ((await chatPane.locator("[data-jump-bottom]").getAttribute("aria-label")) !== "Jump to latest") throw new Error("jump pill unlabeled");
    await chatPane.locator("[data-jump-bottom]").click();
    await chatPane.locator("[data-jump-bottom]").waitFor({ state: "detached" });
    await page.waitForFunction(() => { const v = document.querySelector('section[aria-label="Lead chat"] [data-scroll-viewport]'); return v.scrollHeight - v.scrollTop - v.clientHeight < 4; });
    // Scroll memory: read t1 halfway up, visit t2 (its own position: the bottom), come back to the same place.
    await vp.hover();
    await page.mouse.wheel(0, -900);
    await chatPane.locator("[data-jump-bottom]").waitFor();
    await page.waitForTimeout(250);
    const kept = await chatGeo(page);
    await chatPane.locator('[data-orch-pick="t2"]').click();
    await chatPane.getByText("t2 的独立会话").waitFor();
    await page.waitForTimeout(300);
    if ((await chatGeo(page)).gap > 4) throw new Error("t2 did not open at its latest message");
    await chatPane.locator('[data-orch-pick="t1"]').click();
    await chatPane.getByText("上翻时到达的新消息").waitFor();
    await page.waitForFunction((top) => Math.abs(document.querySelector('section[aria-label="Lead chat"] [data-scroll-viewport]').scrollTop - top) <= 2, kept.top, { timeout: 5000 })
      .catch(async () => { throw new Error("t1 scroll not restored: " + kept.top + " → " + (await chatGeo(page)).top); });
    await chatPane.locator("[data-jump-bottom]").waitFor();
    await chatPane.locator("[data-jump-bottom]").click();
    await chatPane.locator("[data-jump-bottom]").waitFor({ state: "detached" });
    // The Inbox | Threads column keeps its own position per tab.
    const board = page.locator('[role="tabpanel"]').locator("xpath=..");
    await page.getByRole("tab", { name: /Threads/ }).click();
    await page.locator('[data-deliverable-group="live"]').waitFor();
    const room = await board.evaluate((v) => v.scrollHeight - v.clientHeight);
    if (room > 40) {
      await board.evaluate((v) => v.scrollTo({ top: 40 }));
      await page.waitForTimeout(150);
      await page.getByRole("tab", { name: /Inbox/ }).click();
      await page.locator("[data-pending-card]").first().waitFor();
      await page.getByRole("tab", { name: /Threads/ }).click();
      await page.waitForFunction(() => Math.abs(document.querySelector('[role="tabpanel"]').parentElement.scrollTop - 40) <= 2, null, { timeout: 5000 });
    }
    await page.getByRole("tab", { name: /Inbox/ }).click();
    ORCH_ROWS.t1.splice(n0);
    await chatPane.getByText("滚动填充第 0 段").waitFor({ state: "detached" });
  });
  await step("optimistic send: the bubble shows at once; a failed send stays with an inline Retry that delivers it", async () => {
    failNextSend = true; expectStatus = 502;
    const text = "这条第一次会发送失败";
    await page.getByLabel("Ask Lead").fill(text);
    await page.keyboard.press("Enter");
    const bubble = chatPane.locator('[data-row="user"][data-pending="true"]').filter({ hasText: text });
    await bubble.waitFor({ timeout: 1000 });
    await bubble.locator("[data-send-failed]").waitFor();
    await bubble.getByText("Not delivered").waitFor();
    if ((await page.getByLabel("Ask Lead").inputValue()) !== "") throw new Error("composer kept the text of an optimistic send");
    await bubble.locator("[data-retry]").click();
    await chatPane.getByText("收到：" + text).waitFor();
    await chatPane.locator("[data-send-failed]").waitFor({ state: "detached" });
    if (await chatPane.locator('[data-pending="true"]').count()) throw new Error("a pending bubble is left behind after Retry");
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", text])) throw new Error("Retry sent " + JSON.stringify(sends.at(-1)));
  });
  await step("auto-grow composer: grows smoothly with each line up to ~5 lines, then scrolls inside; a send resets it and lands at the bottom", async () => {
    const ta = page.getByLabel("Ask Lead");
    const geo = () => ta.evaluate((el) => ({ h: el.offsetHeight, sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY }));
    await ta.fill("");
    await page.waitForTimeout(250);
    const h0 = (await geo()).h;
    await ta.fill("第一行\n第二行\n第三行");
    await page.waitForTimeout(350);
    const h3 = (await geo()).h;
    if (h3 < h0 + 30) throw new Error("composer did not grow for 3 lines: " + h0 + " → " + h3);
    if ((await geo()).oy !== "hidden") throw new Error("3 lines should not scroll inside");
    await ta.fill(Array.from({ length: 12 }, (_, i) => "第 " + (i + 1) + " 行").join("\n"));
    await page.waitForTimeout(350);
    const big = await geo();
    if (big.h > 140 || big.h < h3 + 20) throw new Error("composer cap is ~5 lines (≤140px), got " + big.h);
    if (big.sh <= big.ch + 20 || big.oy !== "auto") throw new Error("past the cap the text should scroll inside: " + JSON.stringify(big));
    await assertNoOverflow(page);
    await page.keyboard.press("Enter");
    await chatPane.getByText("收到：第 1 行").waitFor();
    await page.waitForTimeout(350);

    const after = (await geo()).h;
    if (Math.abs(after - h0) > 2) throw new Error("composer did not reset after send: " + h0 + " → " + after);
    if ((await chatGeo(page)).gap > 96) throw new Error("own send did not land at the bottom");
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", Array.from({ length: 12 }, (_, i) => "第 " + (i + 1) + " 行").join("\n")])) throw new Error("multi-line send got " + JSON.stringify(sends.at(-1)));
  });
};

scenes.worker = async () => {
  asked();
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  await step("light-first: a dark system still opens Flockbook paper, the header toggle switches to dark", async () => {
    const isDark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (await isDark()) throw new Error("opened .dark under a dark system");
    const [bg, sheet] = await page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector("main")).backgroundColor]);
    if (bg !== "rgb(255, 255, 255)") throw new Error("paper canvas is " + bg);
    if (sheet !== "rgb(255, 255, 255)") throw new Error("the chat sheet is " + sheet);
    await assertAllWhite(page, "desktop chat + inbox");
    await page.getByLabel("Dark mode").click();
    if (!(await isDark())) throw new Error("no .dark after the toggle");
    const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    if (Math.max(...dark.match(/\d+/g).map(Number)) > 40) throw new Error("dark canvas is " + dark);
  });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300); // the theme's colour transitions
  await step("the rail's brand turns white on dark, its back layer dark grey", () => assertBrand(page));
  await page.screenshot({ path: join(out, "desktop-dark-chat.png") });

  const noTui = async (w) => {
    if (await w.locator("pre").count()) throw new Error("a terminal <pre> in the worker view");
    if (await w.getByText("158 pass").count() || await w.getByText(/hc read/).count()) throw new Error("hc read text in the worker view");
  };
  await step("left-column worker opens a pure GUI WorkerView: goal, typed timeline, composer, no hc read", async () => {
    await page.locator('[data-terminal="t9"]').click();
    const w = page.locator('section[data-worker="t9"]');
    await w.locator("[data-goal]").getByText("React + Vite 重做工作台").waitFor();
    await w.locator("[data-goal]").getByText("单文件产物内联进").waitFor();
    await w.locator('[data-kind="dispatch"]').getByText("claude-web-ui").waitFor();
    await w.locator('[data-kind="progress"]').getByText("正在调暗色边框").waitFor();
    await w.locator('[data-kind="decision"]').getByText("Lead decision").waitFor();
    await w.locator('[data-kind="evidence"]').getByText("桌面暗色截图").waitFor();
    await w.locator('[data-kind="evidence"]').getByRole("button", { name: "Copy link" }).waitFor();
    await w.getByLabel("Message claude-web-ui").waitFor();
    if (await page.getByLabel("Ask Lead").count()) throw new Error("chat still in the middle column");
    await page.waitForTimeout(500);
    await noTui(w);
    if (await page.getByRole("dialog").count()) throw new Error("terminal drawer open by default");
    await assertNoOverflow(page);
  });
  await step("the worker composer replies into the thread: delivered to t9 and shown as a human bubble", async () => {
    const w = page.locator('section[data-worker="t9"]');
    await w.getByLabel("Message claude-web-ui").fill("边框改完先截一张暗色图");
    await page.keyboard.press("Enter");
    await page.getByText(/Delivered → t9/).waitFor();
    await w.locator('[data-kind="reply"]').getByText("边框改完先截一张暗色图").waitFor();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, "desktop-dark-worker-gui.png") });
  });
  await step("Terminal opens the TerminalSheet drawer only on click, Escape closes it", async () => {
    const w = page.locator('section[data-worker="t9"]');
    await w.getByRole("button", { name: "Terminal", exact: true }).click();
    await page.getByRole("dialog").getByText("158 pass").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await noTui(w);
    await page.locator("[data-orchestrator]").click();
    await page.getByLabel("Ask Lead").waitFor();
    await page.getByText("收到：截图前最后确认一下？").waitFor();
  });
  await step("desktop terminal badge focuses the BLOCKED worker: an open question answered in two steps (pick, Confirm), no drawer", async () => {
    await page.getByTitle("Peek terminal").first().click();
    const w = page.locator('section[data-worker="t7"]');
    const ask = w.locator('[data-kind="blocked"]');
    await ask.getByText("构建产物要不要入库？").waitFor();
    const rec = ask.getByRole("radio", { name: /提交 web\/dist\/index.html/ });
    await rec.getByText("Recommended").waitFor();
    if (await rec.isDisabled()) throw new Error("open option disabled");
    await picksAre(ask, null, "a worker's open question");
    const posted = [];
    await page.route("**/api/reply", (route) => { posted.push(route.request().postDataJSON().text); return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":false,"step":"send","error":"held by the test"}' }); });
    await rec.click();
    await picksAre(ask, "提交 web/dist/index.html", "after a pick in the worker view");
    await page.waitForTimeout(300);
    if (posted.length) throw new Error("a pick alone sent " + posted.join("|"));
    await pickThenConfirm(ask, /install.sh 现场构建/);
    await page.getByText(/Failed send → /).waitFor();
    if (posted.join("|") !== "install.sh 现场构建") throw new Error("Confirm sent " + posted.join("|"));
    await picksAre(ask, null, "after Confirm in the worker view");
    await page.unroute("**/api/reply");
    if (await page.getByRole("dialog").count()) throw new Error("sheet opened on desktop");
    await noTui(w);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, "desktop-dark-worker-blocked.png") });
    await page.getByLabel("Back to Chat").click();
    await page.getByLabel("Ask Lead").waitFor();
  });
  await step("an unbound hc process shows a status card and its composer sends to the terminal", async () => {
    await page.locator('[data-terminal="t8"]').click();
    const w = page.locator('section[data-worker="t8"]');
    await w.locator("[data-process]").getByText("not bound to a Loomr thread").waitFor();
    await w.locator("[data-process]").getByText("/Users/me/alpha-web-ui/web").waitFor();
    await noTui(w);
    await w.getByLabel("Message vite-dev").fill("r");
    await page.keyboard.press("Enter");
    await page.getByText(/Delivered → t8/).waitFor();
    await page.getByLabel("Back to Chat").click();
    await page.getByLabel("Ask Lead").waitFor();
  });
  await step("Show shell reveals the zsh among the sessions; a workspace opens beside the others and scopes the Chat, All keeps the tree", async () => {
    await page.getByRole("button", { name: /Show shell/ }).click();
    await page.locator('[data-terminal="t5"]').waitFor();
    if ((await page.locator('[data-terminal="t5"]').innerText()).replace(/\s+/g, " ").trim() !== "Shell zsh") throw new Error("shell row should read Shell zsh");
    await page.locator('[data-space="beta"]').click(); // open already: one click on its name scopes to it
    const pane = page.locator('section[aria-label="Lead chat"]');
    await page.locator('[data-folder="beta"] [data-terminal="t4"][data-role="Session"][aria-current="true"]').waitFor();
    await page.locator('[data-chat-mode="herdr"][data-orch="t4"]').waitFor();
    if (await page.locator('[data-folder="beta"] [data-orch-row]').count()) throw new Error("beta's lone plain session is tagged Lead in the rail");
    if ((await pane.locator("[data-chat-kind]").innerText()).trim() !== "Session") throw new Error("beta's header should read Session");
    if ((await pane.getByRole("radio").allInnerTexts()).join("|").trim() !== "beta-docs") throw new Error("t4's capsule should read its name");
    if (/Lead/.test(await pane.innerText())) throw new Error("Lead printed over a plain session's chat");
    await page.locator('[data-terminal="t9"]').waitFor();
    await page.locator('[data-space-fold="beta"]').click();
    await page.locator('[data-folder="beta"]').waitFor({ state: "detached" });
    await page.locator('[data-terminal="t2"]').click();
    await page.locator('[data-chat-mode="herdr"][data-orch="t2"]').waitFor();
    await page.locator('[data-terminal="t1"]').click();
    await page.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await page.locator('[data-space="*"]').click();
    await page.locator('[data-terminal="t9"]').waitFor();
    await page.getByRole("button", { name: /Show shell/ }).click();
    await page.locator('[data-terminal="t5"]').waitFor({ state: "detached" });
    await page.getByText("O-WEB 进展").waitFor();
  });
  // The left rail as a Workspace directory, on its own fresh page (nothing remembered, scope All Workspaces).
  const tree = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const rail = tree.locator(RAIL), gone = (s) => rail.locator(s).waitFor({ state: "detached" });
  // How a workspace row reads: its name's weight and ink, and the tick of the active scope.
  const spaceLook = (r) => rail.locator(`[data-space="${r}"]`).evaluate((e) => { const cs = getComputedStyle(e.firstElementChild), tick = getComputedStyle(e.closest(".srow"), "::before"); return { scope: e.dataset.scope === "true", weight: Number(cs.fontWeight), ink: cs.color, tick: tick.content !== "none" && parseFloat(tick.width) > 0 }; });
  await step("rail: first page under All Workspaces has every live workspace open; nothing ever hangs below All", async () => {
    await rail.locator('[data-folder="alpha"] [data-orchestrator][data-orch-terminal="t1"]').waitFor();
    const at = () => rail.evaluate((el) => ({
      rows: [...el.querySelectorAll("[data-space]")].map((b) => b.dataset.space + ":" + (b.closest(".srow").querySelector("[data-space-fold]")?.getAttribute("aria-expanded") ?? "-")).join(" "),
      stray: [...el.querySelectorAll("[data-terminal], [data-orchestrator], [data-fold]")].filter((b) => !b.closest("[data-folder]")).length,
      below: el.querySelector('[data-space="*"]').nextElementSibling.textContent.trim(),
    }));
    let m = await at();
    if (m.rows !== "*:- alpha:true beta:true" || m.stray || !m.below.startsWith("Workspaces")) throw new Error("first page " + JSON.stringify(m));
    await greyIs(tree, "*", "first page");
    for (const r of ["alpha", "beta"]) { const k = await spaceLook(r); if (k.scope || k.weight > 450 || k.tick) throw new Error(r + " is open, not the scope, yet reads as it: " + JSON.stringify(k)); }
    await tree.screenshot({ path: join(out, "rail-all-light.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
    await rail.locator('[data-space="*"]').click();
    m = await at();
    if (m.stray || !m.below.startsWith("Workspaces")) throw new Error("All was unfolded by a click " + JSON.stringify(m));
  });
  await step("rail: a single grey row follows what is on screen (Lead, worker, session, a session in the Chat, All), never the open workspace; the scope follows the pick out of All", async () => {
    // The scope as stored and as the right column reads it: Threads counts every workspace's threads under All, fewer under alpha.
    const listed = () => tree.locator('[role="tabpanel"][data-panel="deliverables"] [data-deliverable-group] .grp .n').allInnerTexts().then((ns) => ns.reduce((n, t) => n + Number(t.replace(/\D/g, "")), 0));
    let every = 0;
    const scopeIs = async (want, when) => {
      const got = await tree.evaluate(() => localStorage.getItem("loomr.repo"));
      if ((got ?? "") !== want) throw new Error(when + ": scope is " + got + ", want " + want);
      const ok = (n) => (want ? n > 0 && n < every : n === every), end = Date.now() + 3000;
      let n = await listed();
      while (!ok(n) && Date.now() < end) { await tree.waitForTimeout(40); n = await listed(); }
      if (!ok(n)) throw new Error(when + ": the right column lists " + n + " threads, All lists " + every);
    };
    await tree.getByRole("tab", { name: /Threads/ }).click();
    await tree.locator('[data-deliverable-group]').first().waitFor();
    every = await listed();
    await scopeIs("", "first page");
    await rail.locator("[data-orchestrator]").click();
    await greyIs(tree, "t1", "Lead picked");
    await scopeIs("alpha", "a Lead picked under All Workspaces");
    await rail.locator('[data-space="*"]').click();
    await greyIs(tree, "*", "All after the Lead");
    await scopeIs("", "All after the Lead");
    await rail.locator('[data-terminal="t9"]').click();
    await tree.locator('section[data-worker="t9"]').waitFor();
    await greyIs(tree, "t9", "worker");
    await scopeIs("alpha", "a worker picked under All Workspaces");
    await rail.locator('[data-terminal="t11"]').click();
    await tree.locator('section[data-worker="t11"]').waitFor();
    await greyIs(tree, "t11", "session");
    await rail.locator('[data-terminal="t2"]').click();
    await tree.locator('[data-chat-mode="herdr"][data-orch="t2"]').waitFor();
    await greyIs(tree, "t2", "a plain session in the Chat");
    await scopeIs("alpha", "agents picked under All Workspaces");
    await rail.locator('[data-space="*"]').click();
    await greyIs(tree, "*", "All");
    await scopeIs("", "All picked");
    await tree.getByRole("tab", { name: /Inbox/ }).click();
    await rail.locator('[data-terminal="t1"]').click();
    await tree.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await greyIs(tree, "t1", "back on t1");
  });
  await step("rail: Leads and plain sessions sit right under their workspace, no Sessions header; a session's dot lines up with the Lead's", async () => {
    const m = await rail.evaluate((el) => {
      const folder = el.querySelector('[data-folder="alpha"]'), x = (s) => Math.round(folder.querySelector(s + " .dot").getBoundingClientRect().left);
      return { tops: [...folder.children].map((c) => c.querySelector("[data-orch-row]")?.dataset.orchRow ?? c.dataset.terminal ?? c.outerHTML.slice(0, 80)).join(" "),
        headers: el.querySelectorAll("[data-sessions]").length, says: /Sessions \(/.test(el.innerText), dots: [x('[data-orch-row="t1"]'), ...["t2", "t2qm", "t11"].map((t) => x(`[data-terminal="${t}"]`))] };
    });
    if (m.headers || m.says || m.tops.split(" ")[0] !== "t1" || m.tops.split(" ").sort().join(" ") !== "t1 t11 t2 t2qm" || new Set(m.dots).size !== 1) throw new Error(JSON.stringify(m));
  });
  await step("rail: one fold chevron, the same outline icon at the left of workspace and Lead rows, turned 90° while open; a Lead's count ends its row bare", async () => {
    const look = () => rail.evaluate((el) => [...el.querySelectorAll("[data-space-fold], [data-fold]")].map((b) => {
      const row = b.closest(".srow"), svg = b.querySelector("svg"), cs = getComputedStyle(svg), r = svg.getBoundingClientRect(), text = row.querySelector(".srow-name, .srow-main").getBoundingClientRect();
      return { id: b.dataset.spaceFold ?? b.dataset.fold, first: row.firstElementChild === b, left: r.right <= text.left, icon: svg.innerHTML, fill: cs.fill, size: cs.width, ink: cs.color, open: b.getAttribute("aria-expanded") === "true", turned: svg.classList.contains("open"), text: b.textContent };
    }));
    const all = await look(), kinds = new Set(all.map((k) => [k.icon, k.fill, k.size, k.ink].join("|")));
    if (all.map((k) => k.id).join(" ") !== "alpha orch:t1 beta" || kinds.size !== 1 || all.some((k) => !k.first || !k.left || k.fill !== "none" || k.open !== k.turned || k.text)) throw new Error(JSON.stringify(all));
    const end = await rail.locator('[data-count="orch:t1"]').evaluate((e) => ({ text: e.textContent, icons: e.querySelectorAll("svg").length, last: e.parentElement.lastElementChild === e, right: Math.round(e.closest(".srow").getBoundingClientRect().right - e.lastElementChild.getBoundingClientRect().right) }));
    if (JSON.stringify(end) !== JSON.stringify({ text: "4", icons: 0, last: true, right: 12 })) throw new Error("the count: " + JSON.stringify(end));
    if (/[▸▾▴▶▼]/.test(await rail.innerText())) throw new Error("a solid triangle in the rail");
  });
  await step("rail: Lead folds its 4 workers alone; folded over blocked ones the red ! badge shows beside its count", async () => {
    const fold = rail.locator('[data-fold="orch:t1"]'), count = rail.locator('[data-count="orch:t1"]'), alarm = count.locator("[data-alert]");
    if ((await count.innerText()).trim() !== "4") throw new Error("count reads " + (await count.innerText()));
    if (await alarm.count()) throw new Error("alarm shown while the blocked rows are visible");
    await fold.click();
    for (const t of ["t9", "t8", "t6", "t7"]) await gone(`[data-terminal="${t}"]`);
    await alarm.waitFor();
    const red = await alarm.evaluate((e) => getComputedStyle(e).backgroundColor), want = await tree.evaluate(() => { const d = document.body.appendChild(document.createElement("i")); d.style.color = "var(--red)"; const c = getComputedStyle(d).color; d.remove(); return c; });
    if (red !== want) throw new Error("alarm is " + red + ", want " + want);
    if ((await fold.getAttribute("aria-expanded")) !== "false") throw new Error("aria-expanded");
    await tree.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await rail.locator('[data-terminal="t2"]').waitFor();
    await rail.locator('[data-terminal="t11"]').waitFor();
    await greyIs(tree, "t1", "folded Lead");
    await assertInkOnly(tree, "rail folded");
    await assertNoOverflow(tree);
    await tree.screenshot({ path: join(out, "rail-folded-light.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
    await tree.locator('[data-pending-card="WEB-DIST"]').getByTitle("Peek terminal").click(); // focusing a hidden worker opens the way to it
    await rail.locator('[data-terminal="t7"]').waitFor();
    await greyIs(tree, "t7", "revealed worker");
    if (await alarm.count()) throw new Error("alarm stayed after unfolding");
  });
  await step("rail: a workspace's chevron only folds (scope and view stay); its name scopes in one click, unfolds a folded one, never folds; only the scope reads bold with a tick", async () => {
    const scopeIs = async (want, when) => { const got = await tree.evaluate(() => localStorage.getItem("loomr.repo")); if ((got ?? "") !== want) throw new Error(when + ": scope is " + got + ", want " + want); };
    const chevron = (r) => rail.locator(`[data-space-fold="${r}"]`), name = (r) => rail.locator(`[data-space="${r}"]`);
    const onlyScope = async (want, other) => {
      await tree.waitForTimeout(220);
      const on = await spaceLook(want), off = await spaceLook(other);
      if (!on.scope || on.weight < 600 || !on.tick) throw new Error(want + " is the scope but does not stand out: " + JSON.stringify(on));
      if (off.scope || off.weight > 450 || off.tick || off.ink === on.ink) throw new Error(other + " is open, not the scope, yet reads like it: " + JSON.stringify([off, on]));
    };
    await chevron("alpha").click();
    await gone('[data-folder="alpha"]');
    if ((await chevron("alpha").getAttribute("aria-expanded")) !== "false") throw new Error("a folded chevron should say aria-expanded=false");
    await tree.locator('section[data-worker="t7"]').waitFor();
    await scopeIs("alpha", "folding alpha");
    await greyIs(tree, null, "the viewed worker is folded away");
    await chevron("alpha").click();
    await rail.locator('[data-folder="alpha"]').waitFor();
    await tree.locator('section[data-worker="t7"]').waitFor();
    await scopeIs("alpha", "unfolding alpha");
    await rail.locator('[data-space="*"]').click();
    await scopeIs("", "All Workspaces");
    await chevron("alpha").click();
    await gone('[data-folder="alpha"]');
    await name("alpha").click();
    await rail.locator('[data-folder="alpha"]').waitFor();
    await scopeIs("alpha", "the name of a folded workspace");
    await greyIs(tree, "t1", "alpha scoped");
    await onlyScope("alpha", "beta");
    await tree.screenshot({ path: join(out, "rail-scope-light.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
    await name("alpha").click();
    await rail.locator('[data-folder="alpha"]').waitFor();
    await scopeIs("alpha", "a second click on the name");
    await chevron("beta").click();
    await gone('[data-folder="beta"]');
    await scopeIs("alpha", "folding beta");
    await chevron("beta").click();
    await rail.locator('[data-folder="beta"] [data-terminal="t4"]').waitFor();
    await scopeIs("alpha", "unfolding beta");
    await name("beta").click(); // open already: one click scopes
    await rail.locator('[data-folder="beta"] [data-terminal="t4"]').waitFor();
    await rail.locator('[data-folder="alpha"] [data-terminal="t9"]').waitFor();
    await scopeIs("beta", "the name of an open workspace");
    await greyIs(tree, "t4", "beta scoped beside alpha");
    await onlyScope("beta", "alpha");
    if (!(await rail.locator('[data-terminal="t9"] [data-row-label]').innerText()).startsWith("React + Vite")) throw new Error("alpha's titles were lost under beta's scope");
    await rail.locator('[data-terminal="t9"]').click();
    await tree.locator('section[data-worker="t9"] [data-goal]').waitFor();
    await greyIs(tree, "t9", "a worker of the other workspace");
    if ((await tree.evaluate(() => localStorage.getItem("loomr.repo"))) !== "alpha") throw new Error("the scope did not follow the worker");
  });
  await step("Chat bar, desktop: the project picker shows only while the rail is folded and still switches projects; capsules and status stay either way", async () => {
    const pane = tree.locator('section[aria-label="Lead chat"]'), bar = pane.locator("[data-chat-bar]"), picker = pane.getByLabel("Project", { exact: true });
    const kept = async (when) => {
      await bar.getByRole("radiogroup", { name: "Live agents" }).waitFor();
      if (!(await bar.locator("[data-chat-status]").isVisible())) throw new Error(when + ": the status left the bar");
      await assertNoOverflow(tree); await assertInkOnly(tree, when); await assertAllWhite(tree, when);
    };
    await rail.locator("[data-orchestrator], [data-terminal='t1']").first().click();
    await tree.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    if (await picker.count()) throw new Error("a project picker beside the open rail");
    await kept("rail open");
    await tree.getByLabel("Collapse sidebar").click();
    await picker.waitFor();
    if ((await picker.inputValue()) !== "alpha") throw new Error("the picker reads " + (await picker.inputValue()));
    await kept("rail folded");
    await picker.selectOption("beta");
    await tree.locator('[data-chat-mode="herdr"][data-orch="t4"]').waitFor();
    await picker.selectOption("alpha");
    await tree.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await tree.screenshot({ path: join(out, "desktop-chat-bar-folded.png") });
    await tree.getByLabel("Expand sidebar").click();
    await tree.locator('[data-cols="3"]').waitFor();
    if (await picker.count()) throw new Error("the picker stayed after the rail opened");
  });
  await step("rail: the folded left column survives a reload, and so does the unfolded one", async () => {
    await tree.getByLabel("Collapse sidebar").click();
    await tree.locator('[data-cols="2"]').waitFor();
    await tree.reload();
    await tree.getByLabel("Expand sidebar").waitFor();
    if ((await tree.locator("[data-cols]").getAttribute("data-cols")) !== "2") throw new Error("the fold was lost on reload");
    await tree.getByLabel("Expand sidebar").click();
    await tree.locator('[data-cols="3"]').waitFor();
    await tree.setViewportSize({ width: 1040, height: 800 }); // folded by default at this width: the choice wins
    await tree.reload();
    await tree.locator('[data-cols="3"]').waitFor();
    await rail.locator('[data-folder="alpha"] [data-orchestrator]').waitFor();
    for (const w of [1040, 1080, 1280, 1440]) { await tree.setViewportSize({ width: w, height: 800 }); await assertNoOverflow(tree); }
    await assertInkOnly(tree, "rail after reload");
    await tree.context().close();
  });
  await step("workspace switch caches createOrch per repo without flashing, isolates feed etags per terminal, and shows Connecting to Lead… while loading an unvisited repo", async () => {
    const defer = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
    const sw = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const pane = sw.locator('section[aria-label="Lead chat"]'), ta = pane.locator("textarea[data-composer]");
    const swRail = sw.locator(RAIL);
    let listBetaGate = null, listAlphaGate = null, feedAlphaGate = null, listAlphaHits = 0, feedAlphaHits = 0;
    const feedTags = new Map(), feedReqs = [];
    const releaseGates = () => { listBetaGate?.resolve(); listBetaGate = null; listAlphaGate?.resolve(); listAlphaGate = null; feedAlphaGate?.resolve(); feedAlphaGate = null; };
    try {
      await sw.route("**/api/state", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ threads: [], repos: [], verified_total: 0, now: new Date().toISOString(), chat_repo: "" }) }));
      await sw.route("**/api/terminals", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ terminals: [], live: {} }) }));
      await sw.route("**/api/orch/list*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, orchestrators: [], workspaces: [] }) }));
      await sw.reload();
      await ta.waitFor();
      await sw.waitForTimeout(100);
      same([await ta.isDisabled(), await ta.getAttribute("placeholder")], [true, "Pick a project first"], "composer with no project picked");
      await sw.unroute("**/api/state");
      await sw.unroute("**/api/terminals");
      await sw.unroute("**/api/orch/list*");

      await sw.route("**/api/orch/list*", async (route) => {
        const repo = new URL(route.request().url()).searchParams.get("repo");
        if (repo === "beta" && listBetaGate) await listBetaGate.promise;
        if (repo === "alpha" && listAlphaGate) { listAlphaHits++; await listAlphaGate.promise; }
        await route.continue();
      });
      await sw.route("**/api/orch/feed*", async (route) => {
        const req = route.request(), t = new URL(req.url()).searchParams.get("terminal");
        const inm = req.headers()["if-none-match"] ?? null;
        feedReqs.push({ t, inm });
        if (t === "t1" && feedAlphaGate) { feedAlphaHits++; await feedAlphaGate.promise; }
        if (t === "t4") {
          if (inm === '"etag-t4"') return route.fulfill({ status: 304, headers: { etag: '"etag-t4"' } });
          feedTags.set("t4", '"etag-t4"');
          return route.fulfill({ status: 200, contentType: "application/json", headers: { etag: '"etag-t4"' }, body: JSON.stringify({ ok: true, rows: [{ id: "b1", k: "assistant", text: "beta cached row", ts: 1 }], status: "idle" }) });
        }
        const res = await route.fetch();
        if (res.status() === 200) {
          const tag = res.headers()["etag"];
          if (t && tag) feedTags.set(t, tag);
        }
        await route.fulfill({ response: res });
      });

      await sw.reload();
      await sw.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
      await pane.getByText("O-WEB 进展").waitFor();
      const t1Tag = feedTags.get("t1");
      if (!t1Tag) throw new Error("missing etag for t1");

      listBetaGate = defer();
      await swRail.locator('[data-space="beta"]').click();
      await sw.locator('[data-chat-mode="loading"]').waitFor();
      if (!(await pane.innerText()).includes("Looking for a live lead…")) throw new Error("unvisited beta should show Looking for a live lead…");
      same([await ta.isDisabled(), await ta.getAttribute("placeholder")], [true, "Connecting to Lead…"], "composer while loading an unvisited repo");
      listBetaGate.resolve(); listBetaGate = null;

      await sw.locator('[data-chat-mode="herdr"][data-orch="t4"]').waitFor();
      await pane.getByText("beta cached row").waitFor();
      const betaEnd = Date.now() + 5000;
      while (!feedReqs.some((r) => r.t === "t4" && r.inm !== null) && Date.now() < betaEnd) await sw.waitForTimeout(50);
      const t4Reqs = feedReqs.filter((r) => r.t === "t4");
      if (!t4Reqs.some((r) => r.inm === '"etag-t4"')) throw new Error("t4 never polled with its own etag: " + JSON.stringify(t4Reqs));
      if (t4Reqs.some((r) => r.inm === t1Tag)) throw new Error("t4 received t1's etag: " + JSON.stringify(t4Reqs));

      const watchFlash = () => sw.evaluate(() => {
        window.__chatFlashes = [];
        const el = document.querySelector('section[aria-label="Lead chat"]');
        const bad = ["Looking for a live lead…", "Reading Lead…", "Reading Session…"];
        const check = () => {
          const text = el.innerText;
          for (const b of bad) if (text.includes(b)) window.__chatFlashes.push("text:" + b);
          const ph = el.querySelector("textarea[data-composer]")?.getAttribute("placeholder") ?? "";
          if (ph === "Pick a project first" || ph === "Connecting to Lead…") window.__chatFlashes.push("ph:" + ph);
        };
        window.__chatObs?.disconnect();
        window.__chatObs = new MutationObserver(check);
        window.__chatObs.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["placeholder", "data-chat-mode"] });
        check();
      });
      const stopWatch = () => sw.evaluate(() => { window.__chatObs?.disconnect(); return [...new Set(window.__chatFlashes ?? [])]; });

      const preBack = feedReqs.length;
      listAlphaHits = 0; feedAlphaHits = 0;
      listAlphaGate = defer(); feedAlphaGate = defer();
      await watchFlash();
      await swRail.locator('[data-space="alpha"]').click();
      await sw.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
      await pane.getByText("O-WEB 进展").waitFor();
      const gateEnd = Date.now() + 3000;
      while ((listAlphaHits < 1 || feedAlphaHits < 1) && Date.now() < gateEnd) await sw.waitForTimeout(25);
      same([listAlphaHits >= 1, feedAlphaHits >= 1], [true, true], "background refresh fired on cached switch to alpha");
      same([await ta.isDisabled(), await ta.getAttribute("placeholder")], [false, "Message Lead · agy…"], "composer stays ready on cached switch to alpha");
      same(await stopWatch(), [], "flashes during cached switch back to alpha");
      listAlphaGate.resolve(); listAlphaGate = null; feedAlphaGate.resolve(); feedAlphaGate = null;

      const alphaEnd = Date.now() + 5000;
      while (!feedReqs.slice(preBack).some((r) => r.t === "t1" && r.inm !== null) && Date.now() < alphaEnd) await sw.waitForTimeout(50);
      const t1Back = feedReqs.slice(preBack).filter((r) => r.t === "t1");
      if (!t1Back.some((r) => r.inm === null)) throw new Error("t1 did not run a fresh background refresh after switch back: " + JSON.stringify(t1Back));
      if (!t1Back.some((r) => r.inm === t1Tag)) throw new Error("t1 did not poll with its own etag after switch back: " + JSON.stringify(t1Back));
      if (t1Back.some((r) => r.inm === '"etag-t4"')) throw new Error("t1 received t4's etag: " + JSON.stringify(t1Back));

      listBetaGate = defer();
      await watchFlash();
      await swRail.locator('[data-space="beta"]').click();
      await sw.locator('[data-chat-mode="herdr"][data-orch="t4"]').waitFor();
      await pane.getByText("beta cached row").waitFor();
      same(await stopWatch(), [], "flashes during cached switch back to beta");
      listBetaGate.resolve(); listBetaGate = null;
    } finally {
      releaseGates();
      await sw.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
      await sw.context().close();
    }
  });
};

scenes.lead = async () => {
  const { om, omRail, omSwitch, railRows, inbox, inboxTab, pressed, modeKept, railBadge, fullRowsOpen } = await leadDesk();
  let fullRail, fullInbox, fullTab;
  await step("rail badges: a red ! ends each blocked row, folds and workspaces carry the count, calm rows none; a workspace with threads but no live agent has no row", async () => {
    await omRail.locator('[data-terminal="t11"]').waitFor();
    await om.locator('[data-pending-card="BETA-ASK"]').waitFor();
    const rows = () => omRail.evaluate((el) => [...el.querySelectorAll(".srow[data-terminal], .srow[data-orch-row]")].filter((r) => r.querySelector("[data-alert]")).map((r) => r.dataset.terminal ?? r.dataset.orchRow).join(" "));
    same([await rows(), await railBadge('[data-space="alpha"]'), await railBadge('[data-space="beta"]'), await omRail.locator('[data-space="gamma"]').count(), await railBadge('[data-space="*"]')], ["t6 t7", "! 3", "!", 0, "! 4"], "the badges");
    const look = await omRail.locator('[data-space="alpha"] [data-alert]').evaluate((b) => { const row = b.closest(".srow").getBoundingClientRect(), r = b.getBoundingClientRect(), cs = getComputedStyle(b); return { right: Math.round(row.right - r.right), h: r.height, bg: cs.backgroundColor, ink: cs.color, weight: cs.fontWeight }; });
    same(look, { right: 12, h: 16, bg: "rgb(214, 51, 74)", ink: "rgb(255, 255, 255)", weight: "700" }, "alpha's badge");
    await omRail.locator('[data-fold="orch:t1"]').click();
    await omRail.locator('[data-terminal="t6"]').waitFor({ state: "detached" });
    same([await railBadge('[data-count="orch:t1"]'), await rows()], ["! 2", "t1"], "the folded Lead answers for its two blocked workers");
    await omRail.locator('[data-space-fold="alpha"]').click();
    await omRail.locator('[data-folder="alpha"]').waitFor({ state: "detached" });
    same(await railBadge('[data-space="alpha"]'), "! 3", "a folded workspace keeps its count");
    await om.evaluate(() => localStorage.clear());
    await om.reload();
  });
  // One-line controls are full pills: the corner is at least half the height, and the words keep 12 px to the cap.
  await step("pill rows: every sidebar row and fold button is a full pill, its content 12 px in", async () => {
    await omRail.locator('[data-terminal="t11"]').waitFor();
    const bad = await omRail.evaluate((el) => [...el.querySelectorAll(".srow, .srow-main, .srow-chev, .srow-name")].filter((r) => r.getBoundingClientRect().height > 0).flatMap((r) => {
      const cs = getComputedStyle(r), h = r.getBoundingClientRect().height, split = r.matches(".srow-split, .srow-space"), pad = r.matches(".srow-name, .srow-main") ? 6 : 12; // after a chevron, 6
      return parseFloat(cs.borderTopLeftRadius) >= h / 2 && parseFloat(cs.borderBottomRightRadius) >= h / 2 && (split || parseFloat(cs.paddingLeft) >= pad) ? [] : [[r.className, h, cs.borderRadius, cs.paddingLeft]];
    }));
    same(bad, [], "rows that are not pills");
    same(await omRail.locator(".srow").count() > 8, true, "rows to check");
    await om.screenshot({ path: join(out, "desktop-rail-pills.png") });
  });
  await step("Lead mode: off by default; on, only alpha's Lead and its workers stay (no Sessions, no shell, no red-dotted beta) while All Workspaces and the Inbox keep every decision", async () => {
    await omRail.locator('[data-terminal="t11"]').waitFor();
    await om.locator('[data-pending-card="BETA-ASK"]').waitFor();
    await pressed("false");
    same(await modeKept(), null, "stored before any choice");
    await omRail.getByRole("button", { name: /Show shell/ }).click(); // a shell shown before must hide too, and come back after
    await omRail.locator('[data-terminal="t5"]').waitFor();
    same(await railBadge('[data-space="beta"]'), "!", "beta's badge");
    same([await railBadge('button[aria-label^="Lead mode"]'), fullRowsOpen((await railRows()).spaces)], [null, true], "nothing hidden, beta open, gamma off the rail");
    [fullRail, fullInbox, fullTab] = [await railRows(), await inbox(), await inboxTab()];
    same(fullInbox, "BETA-ASK WEB-DIST WEB-GPU", "the full Inbox");
    await om.mouse.move(700, 5);
    await om.screenshot({ path: join(out, "rail-orch-mode-off.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
    await omSwitch.click();
    await omRail.locator('[data-space="beta"]').waitFor({ state: "detached" });
    await pressed("true");
    same(await railRows(), { spaces: "*:- alpha:true", rows: "t1 t9 t8 t6 t7", sessions: 0, all: fullRail.all }, "Lead mode rail");
    same(await railBadge('button[aria-label^="Lead mode"]'), "!", "beta's decision, hidden, on the switch");
    same(await omSwitch.getAttribute("aria-label"), "Lead mode, 1 blocked in hidden workspaces", "the switch's name");
    if (await omRail.getByRole("button", { name: /Show shell/ }).count()) throw new Error("Show shell offered in Lead mode");
    same([await inbox(), await inboxTab()], [fullInbox, fullTab], "Inbox in Lead mode");
    await greyIs(om, "*", "Lead mode");
    await assertInkOnly(om, "Lead mode");
    await assertAllWhite(om, "Lead mode");
    for (const w of [1080, 1280, 1440]) { await om.setViewportSize({ width: w, height: 900 }); await assertNoOverflow(om); await assertSingleLineChrome(om); }
    await om.screenshot({ path: join(out, "rail-orch-mode-on.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
  });
  await step("Lead mode: survives a reload (its workspaces open), folds on its own, and off restores the whole directory", async () => {
    await om.reload();
    await omRail.locator('[data-terminal="t9"]').waitFor();
    await om.locator('[data-pending-card="BETA-ASK"]').waitFor();
    await pressed("true");
    same((await railRows()).spaces, "*:- alpha:true", "after a reload");
    await omRail.locator('[data-space-fold="alpha"]').click();
    await omRail.locator('[data-folder="alpha"]').waitFor({ state: "detached" });
    await omSwitch.click();
    await omRail.locator('[data-space="beta"]').waitFor();
    same(await modeKept(), "off", "stored after off");
    await omRail.getByRole("button", { name: /Show shell/ }).click(); // the shell switch itself is not remembered over a reload
    await omRail.locator('[data-terminal="t5"]').waitFor();
    same(await railRows(), fullRail, "the restored rail");
    await omRail.getByRole("button", { name: /Show shell/ }).click();
  });
  await step("Lead mode: hiding the viewed session or the scoped workspace leaves no grey row behind, keeps the view and widens the scope to All", async () => {
    await omRail.locator('[data-terminal="t11"]').click();
    await om.locator('section[data-worker="t11"]').waitFor();
    await omSwitch.click();
    await omRail.locator('[data-terminal="t11"]').waitFor({ state: "detached" });
    await om.locator('section[data-worker="t11"]').waitFor();
    await greyIs(om, null, "the viewed session is hidden");
    await omSwitch.click();
    await greyIs(om, "t11", "the session is back");
    await omRail.locator('[data-space="beta"]').click();
    await om.locator('[data-chat-mode="herdr"][data-orch="t4"]').waitFor();
    same(await inbox(), "BETA-ASK", "Inbox scoped to beta");
    await omSwitch.click();
    await om.locator('[data-pending-card="WEB-GPU"]').waitFor();
    same([await inbox(), await om.evaluate(() => localStorage.getItem("loomr.repo"))], [fullInbox, ""], "scope after beta hid");
    await greyIs(om, "*", "the scoped workspace is hidden");
  });
  await step("two live Leads on one engine read LEAD agy #1 / #2 in the rail, the numbers of their Chat capsules; back to one, the row is plain LEAD agy again", async () => {
    const metas = () => omRail.locator("[data-orch-row]").evaluateAll((els) => els.map((e) => e.dataset.orchRow + "=" + [".tag", "[data-row-meta]"].map((s) => e.querySelector(s).innerText.trim()).join(" ")).join("|"));
    same(await metas(), "t1=LEAD agy", "one Lead");
    setRole(fileOrch, "S-second", true, { terminal: "t2qm", agent: "antigravity", repo: "alpha" });
    try {
      await om.waitForTimeout(1600); // past the server's hc cache
      await om.reload();
      await omRail.locator('[data-orch-row="t2qm"]').waitFor();
      same(await metas(), "t1=LEAD agy #1|t2qm=LEAD agy #2", "two Leads");
      await omRail.locator('[data-orch-row="t2qm"] .srow-main').click();
      await om.locator('[data-chat-mode="herdr"][data-orch="t2qm"]').waitFor();
      const picked = om.getByRole("radiogroup", { name: "Live agents" }).getByRole("radio", { name: "Lead · agy #2" });
      if ((await picked.getAttribute("aria-checked")) !== "true") throw new Error("the rail's #2 is not the capsule's #2");
      await assertNoOverflow(om);
      await assertInkOnly(om, "two Leads");
      await om.mouse.move(700, 5);
      await om.screenshot({ path: join(out, "rail-two-orchs.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
    } finally { setRole(fileOrch, "S-second", false); }
    await om.waitForTimeout(1600);
    await om.reload();
    await omRail.locator('[data-orch-row="t1"]').waitFor();
    same(await metas(), "t1=LEAD agy", "back to one Lead");
  });
  await om.context().close();
};

scenes.rename = async () => {
  const { om, omRail, omSwitch, railRows, inbox, pressed, modeKept, until } = await leadDesk();
  await om.locator('[data-pending-card="BETA-ASK"]').waitFor();
  const fullInbox = await inbox();
  await omSwitch.click();
  await step("rename a Lead in place: nothing extra at rest, double-click or the hover pencil, Esc cancels, Enter names the rail row and its Chat capsule, a reload keeps it, empty goes back to LEAD agy", async () => {
    const row = omRail.locator('[data-orch-row="t1"]'), field = row.locator("input[data-rename]"), pencil = row.locator("[data-rename-orch]");
    const reads = () => row.locator(".srow-main").innerText().then((t) => t.replace(/\s+/g, " ").trim());
    const capsule = (name) => om.getByRole("radiogroup", { name: "Live agents" }).getByRole("radio", { name, exact: true });
    const names = async () => (await (await fetch(baseOrch + "/api/orch/list?repo=alpha")).json()).orchestrators.filter((o) => o.custom_name).map((o) => o.terminal + "=" + o.custom_name);
    const box = () => row.boundingBox().then((b) => [b.x, b.y, b.width, b.height].map(Math.round));
    const pencilSeen = () => pencil.evaluate((el) => [getComputedStyle(el).opacity, Math.round(el.getBoundingClientRect().width)].join());
    const paper = async (where) => { await assertNoOverflow(om); await assertInkOnly(om, where); await assertAllWhite(om, where); };
    const shot = (name) => om.screenshot({ path: join(out, name), clip: { x: 0, y: 0, width: 320, height: 520 } });
    await om.mouse.move(700, 5);
    await om.waitForTimeout(220);
    same([await reads(), await pencilSeen()], ["LEAD agy", "0,0"], "at rest");
    const rest = await box();

    await row.locator(".srow-main").dblclick();
    await field.waitFor();
    same(await field.evaluate((el) => [el === document.activeElement, el.value, el.placeholder]), [true, "", "Default (agy)"], "the field");
    same(await box(), rest, "the row moved while it is edited");
    await om.keyboard.type("Nope");
    await om.keyboard.press("Escape");
    await field.waitFor({ state: "detached" });
    same([await reads(), await names()], ["LEAD agy", []], "after Esc");

    // A refused save brings the field back with what was typed and the reason, and the row never keeps a name nobody stored.
    await om.route("**/api/orch/rename", (r) => r.fulfill({ contentType: "application/json", body: '{"ok":false,"error":"disk full"}' }));
    await row.locator(".srow-main").dblclick();
    await om.keyboard.type("Lost");
    await om.keyboard.press("Enter");
    await row.locator('input[aria-invalid="true"]').waitFor();
    same(await field.evaluate((el) => [el === document.activeElement, el.value, el.title]), [true, "Lost", "Not saved · disk full"], "a refused save");
    await om.keyboard.press("Escape");
    await field.waitFor({ state: "detached" });
    await om.unroute("**/api/orch/rename");
    same(await reads(), "LEAD agy", "after a refused save");

    await row.hover();
    await om.waitForTimeout(220);
    same(await pencilSeen(), "1,24", "the pencil under a pointer");
    await pencil.click();
    await field.waitFor();
    await om.keyboard.type("Atlas");
    await om.waitForTimeout(350); // past the hairline's draw
    await paper("renaming");
    await shot("rail-orch-rename.png");
    await om.keyboard.press("Enter");
    await field.waitFor({ state: "detached" });
    same(await reads(), "LEAD Atlas", "named at once");
    await capsule("Lead Atlas").waitFor();
    await om.getByPlaceholder("Message Lead Atlas…").waitFor();
    await until(names, ["t1=Atlas"], "the server's name");
    await om.reload();
    await row.locator("[data-row-name]").waitFor();
    await capsule("Lead Atlas").waitFor();
    await om.mouse.move(700, 5);
    for (const w of [1080, 1280, 1440]) { await om.setViewportSize({ width: w, height: 900 }); await paper("named " + w); }
    same([await reads(), await box()], ["LEAD Atlas", rest], "after a reload");
    if (!(await row.locator(".srow-main").getAttribute("title")).startsWith("Lead Atlas · agy · t1")) throw new Error("a named Lead lost its engine or address tooltip");
    await shot("rail-orch-named.png");

    await row.locator(".srow-main").dblclick();
    await field.waitFor();
    same(await field.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), "Atlas", "the old name is selected");
    await om.keyboard.press("Backspace");
    await om.keyboard.press("Enter");
    await field.waitFor({ state: "detached" });
    same(await reads(), "LEAD agy", "cleared at once");
    await capsule("Lead · agy").waitFor();
    await until(names, [], "the server's cleared name");
  });
  await step("rename a Lead on a phone: the drawer's row in use carries the pencil, 16px so iOS never zooms; Esc leaves the drawer open, Enter saves", async () => {
    const p = await open({ url: baseOrch, viewport: { width: 390, height: 760 }, colorScheme: "light", isMobile: true, hasTouch: true });
    await p.getByLabel("Open workspaces").click();
    const dlg = p.locator('[role="dialog"]'), row = dlg.locator('[data-orch-row="t1"]'), field = row.locator("input[data-rename]"), pencil = row.locator("[data-rename-orch]");
    await row.waitFor();
    await p.waitForTimeout(350);
    const b = await pencil.boundingBox();
    if (!(b?.width >= 36 && b.height >= 38)) throw new Error("the pencil is too small to tap: " + JSON.stringify(b));
    await pencil.tap();
    await field.waitFor();
    same(await field.evaluate((el) => [el === document.activeElement, getComputedStyle(el).fontSize]), [true, "16px"], "the phone field");
    await p.keyboard.press("Escape");
    await field.waitFor({ state: "detached" });
    if (!(await dlg.count())) throw new Error("Esc closed the drawer with the field");
    await pencil.tap();
    await p.keyboard.type("A name of exactly thirty-two ch!!");
    await assertNoOverflow(p);
    await assertInkOnly(p, "390 rename");
    await p.keyboard.press("Enter");
    await row.locator("[data-row-name]").waitFor();
    await assertNoOverflow(p);
    await assertAllWhite(p, "390 named");
    await p.waitForTimeout(300);
    await p.screenshot({ path: join(out, "phone-390-orch-named.png") });
    await pencil.tap();
    await p.keyboard.press("Backspace");
    await p.keyboard.press("Enter");
    await row.locator("[data-row-name]").waitFor({ state: "detached" });
    await p.context().close();
  });
  await step("Lead mode: with no live Lead a quiet empty state turns it off in one click; a phone drawer has the same switch", async () => {
    HC_ORCH.terminals = HC.terminals.filter((t) => t.address === "t4" || t.address === "t5");
    await om.waitForTimeout(1600); // past the server's hc cache
    await om.reload();
    const empty = omRail.locator("[data-no-orch]");
    await empty.getByText("No live Lead").waitFor();
    same((await railRows()).spaces, "*:-", "no Lead");
    same(await inbox(), fullInbox, "Inbox without a Lead");
    await assertNoOverflow(om);
    await assertInkOnly(om, "Lead mode empty");
    await om.screenshot({ path: join(out, "rail-orch-mode-empty.png"), clip: { x: 0, y: 0, width: 320, height: 520 } });
    await empty.getByRole("button", { name: "Show all workspaces" }).click();
    await omRail.locator('[data-space="beta"]').waitFor();
    await empty.waitFor({ state: "detached" });
    await pressed("false");
    same(await modeKept(), "off", "stored after the empty state");
    await om.context().close();
    HC_ORCH.terminals = HC.terminals;
    await new Promise((r) => setTimeout(r, 1600));
    for (const w of [390, 320]) {
      const p = await open({ url: baseOrch, viewport: { width: w, height: 760 }, colorScheme: "light", isMobile: true, hasTouch: true });
      await p.getByLabel("Open workspaces").click();
      const dlg = p.locator('[role="dialog"]'), sw = dlg.getByRole("button", { name: "Lead mode" });
      await dlg.locator('[data-terminal="t11"]').waitFor();
      const box = await sw.boundingBox();
      if (box.height < 40) throw new Error(w + "px switch is only " + box.height + "px tall");
      await sw.click();
      await dlg.locator('[data-space="beta"]').waitFor({ state: "detached" });
      if (await dlg.locator('[data-terminal="t11"]').count()) throw new Error(w + "px drawer kept a session");
      await dlg.locator('[data-terminal="t9"]').waitFor();
      await assertNoOverflow(p);
      await assertInkOnly(p, w + " drawer Lead mode");
      await assertAllWhite(p, w + " drawer Lead mode");
      await p.waitForTimeout(300);
      if (w === 320) await p.screenshot({ path: join(out, "phone-320-orch-mode.png") });
      await p.context().close();
    }
  });
};

scenes.inbox = async () => {
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", theme: "dark" });
  const composer = page.getByLabel("Ask Lead");
  await step("Inbox Quote fills the Lead composer with the thread's context, closes a worker view, and focuses it", async () => {
    await page.locator('[data-terminal="t9"]').click();
    await page.locator('section[data-worker="t9"]').waitFor();
    await page.getByRole("tab", { name: /Inbox/ }).click();
    const pendingQuote = page.locator('[data-pending-card="WEB-DIST"] [data-cite]');
    await cite(pendingQuote);
    await quoteSays(pendingQuote, "Quoted");
    await composer.waitFor();
    const want = 'Re: "确认构建产物入库方式" (@t7): ';
    await valueOf(composer, want);
    if (!(await composer.evaluate((el) => el === document.activeElement))) throw new Error("composer not focused");
    await page.locator('[data-pending-card="WEB-DIST"] [data-cite]').click();
    if ((await composer.inputValue()) !== want) throw new Error("a second Quote duplicated the quote");
    await quoteSays(pendingQuote, "Quote");
    if (await page.getByText(/Quoted into composer/).count()) throw new Error("Quote still raises a toast");
    await assertNoOverflow(page);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-pending.png") });
  });
  const snoozeOf = (p = page) => p.evaluate(() => JSON.parse(localStorage.getItem("loomr.snooze") || "{}"));
  const badge = () => page.getByRole("tab", { name: /Inbox/ }).innerText();
  await step("Inbox 1d / 3d persist to localStorage, hide the card, and Threads Snoozed can Unsnooze them", async () => {
    const before = await badge();
    const t0 = Date.now();
    await page.locator('[data-pending-card="WEB-DIST"] [data-snooze-menu]').click();
    await page.locator('[data-pending-card="WEB-DIST"] [role="menu"]').waitFor();
    await assertCardFoot(page);
    await page.locator('[data-pending-card="WEB-DIST"] [data-snooze="1d"]').click();
    await page.locator('[data-pending-card="WEB-DIST"]').waitFor({ state: "detached" });
    await page.getByText(/Snoozed 1d → /).waitFor();
    const s1 = await snoozeOf();
    if (Math.abs(s1["WEB-DIST"] - (t0 + 86400000)) > 10000) throw new Error("1d stored " + s1["WEB-DIST"]);
    if ((await badge()) === before) throw new Error("Inbox count did not drop: " + before);
    await page.locator('[data-pending-card="WEB-GPU"] [data-snooze-menu]').click();
    await page.locator('[data-pending-card="WEB-GPU"] [data-snooze="3d"]').click();
    await page.locator('[data-pending-card="WEB-GPU"]').waitFor({ state: "detached" });
    const s3 = await snoozeOf();
    if (Math.abs(s3["WEB-GPU"] - (t0 + 3 * 86400000)) > 10000) throw new Error("3d stored " + s3["WEB-GPU"]);
    await page.getByText("No pending decisions").waitFor();
    await page.locator("[data-goto-snoozed]").getByText("2 snoozed · View").click();
    const grp = page.locator('[data-deliverable-group="snoozed"]');
    await grp.locator('[data-stream-card="WEB-DIST"][data-compact="row"] [data-row-time]').getByText(/^in \d+h$/).waitFor();
    await grp.locator('[data-stream-card="WEB-GPU"][data-compact="row"] [data-row-time]').getByText(/^in \d+d/).waitFor();
    if (await grp.locator("[data-unsnooze]").count()) throw new Error("snoozed rows should fold Unsnooze away until opened");
    await assertNoOverflow(page);
    await grp.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-snoozed.png") });
    await grp.locator('[data-compact-row="WEB-DIST"]').click();
    await grp.locator('[data-stream-card="WEB-DIST"] [data-task-status]').getByText(/^in \d+h$/).waitFor();
    await grp.locator('[data-unsnooze="WEB-DIST"]').click();
    await grp.locator('[data-compact-row="WEB-GPU"]').click();
    await grp.locator('[data-unsnooze="WEB-GPU"]').click();
    await grp.waitFor({ state: "detached" });
    if (Object.keys(await snoozeOf()).length) throw new Error("snooze map not cleared");
    await page.getByRole("tab", { name: /Inbox/ }).click();
    await page.locator('[data-pending-card="WEB-DIST"]').waitFor();
    await page.locator('[data-pending-card="WEB-GPU"]').waitFor();
  });
  await page.context().close();
  const clocked = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", theme: "dark", before: (p) => p.clock.install() });
  try {
    await step("an expired snooze rebounds to Inbox by itself, also after a reload", async () => {
      const snoozeMs = 600_000;
      await clocked.evaluate((ms) => localStorage.setItem("loomr.snooze", JSON.stringify({ "WEB-DIST": Date.now() + ms })), snoozeMs);
      await clocked.reload();
      await clocked.locator('[data-pending-card="WEB-GPU"]').waitFor();
      if (await clocked.locator('[data-pending-card="WEB-DIST"]').count()) throw new Error("snoozed card still in Inbox after reload");
      await clocked.clock.fastForward(snoozeMs + 100);
      await clocked.locator('[data-pending-card="WEB-DIST"]').waitFor();
      if (Object.keys(await snoozeOf(clocked)).length) throw new Error("expired entry kept");
    });
  } finally {
    await clocked.context().close();
  }
};

scenes.threads = async () => {
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", theme: "dark" });
  const composer = page.getByLabel("Ask Lead");
  await step("Threads tab: three states (Live full cards first; Unverified open with 5 fresh one-line rows, then +5 older; Verified and Snoozed folded), amber Unverified dots, a red terminal-blocked dot, no Done/Stalled/Recent, verified rows show ✓ and their card names the past worker without repeating Verified, an unfolded card collapses by its chevron, batched history (10 + Older), full-history search, Quote, open link, long body expand, inline reply, zero overflow", async () => {
    await page.getByRole("tab", { name: /Threads/ }).click();
    await page.getByPlaceholder("Search threads…").waitFor();
    const groupKeys = await page.locator("[data-deliverable-group]").evaluateAll((els) => els.map((e) => e.getAttribute("data-deliverable-group")));
    if (JSON.stringify(groupKeys) !== JSON.stringify(["live", "unverified", "verified"])) throw new Error("Threads groups should read live, unverified, verified: " + groupKeys);
    const board = await page.locator('[role="tabpanel"]').innerText();
    for (const old of ["Done", "Stalled", "Recent", "Queued", "Active"]) if (new RegExp("\\b" + old + "\\b").test(board)) throw new Error("the Threads tab still says " + old);
    const unverified = page.locator('[data-deliverable-group="unverified"]');
    // Unverified is open: a plain header, no fold toggle; its fresh rows show, the 5-day-old DELIV rows wait behind +5 older.
    if (await unverified.locator("[data-group-toggle]").count()) throw new Error("Unverified should not fold");
    if (!/^Unverified \(10\)$/.test((await unverified.locator(".grp").first().innerText()).trim())) throw new Error("Unverified header reads " + (await unverified.locator(".grp").first().innerText()));
    const freshIds = await unverified.locator("[data-compact-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-compact-row")));
    if (JSON.stringify([...freshIds].sort()) !== JSON.stringify(["BETA-DOCS", "O-WEB", "WEB-HIST", "WEB-MD", "WEB-PERM"])) throw new Error("Unverified should show its 5 fresh rows: " + freshIds);
    const older = unverified.locator('[data-group-more="unverified"]');
    if ((await older.innerText()).trim() !== "+5 older") throw new Error("the aged row reads " + (await older.innerText()));
    await older.click();
    const all = await unverified.locator("[data-compact-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-compact-row")));
    if (all.length !== 10 || !all.slice(5).every((id) => /^DELIV-/.test(id))) throw new Error("+5 older should add the DELIV rows last: " + all);
    // Every row waiting for a verify wears an amber dot; the worker stuck on a terminal prompt wears a red one.
    const dots = await unverified.locator("[data-compact-row]").evaluateAll((els) => els.map((e) => { const d = e.querySelector(".dot"); return { id: e.getAttribute("data-compact-row"), label: d?.getAttribute("data-task-status"), dot: d ? getComputedStyle(d).backgroundColor : null }; }));
    for (const r of dots) {
      const [cr, cg, cb] = (r.dot?.match(/[\d.]+/g) ?? []).map(Number);
      const ok = r.id === "WEB-PERM" ? r.label === "Blocked" && cr > 150 && cr > cg * 1.5 && cr > cb * 1.2 : r.label === "Unverified" && cr > 180 && cr > cg && cg > cb * 1.3 && cb < 120;
      if (!ok) throw new Error("Unverified row dot is off: " + JSON.stringify(r));
    }
    await unverified.getByRole("button", { name: "Show less", exact: true }).click();
    if ((await unverified.locator("[data-compact-row]").count()) !== 5) throw new Error("Show less should fold back to the fresh rows");
    for (const k of ["verified", "snoozed"]) if (await page.locator(`[data-deliverable-group="${k}"] [data-stream-card]`).count()) throw new Error(k + " should be folded");
    const verified = page.locator('[data-deliverable-group="verified"]');
    if ((await verified.locator('[data-group-toggle="verified"]').getAttribute("aria-expanded")) !== "false") throw new Error("Verified should start folded");
    // Non-Live rows are one line by default: title + status dot + time, no body, links or actions.
    if ((await unverified.locator('[data-compact="row"]').count()) !== 5) throw new Error("Unverified rows should all be compact by default");
    if (await unverified.locator("[data-cite], [data-pin], [data-stream-latest], [data-history-toggle], [data-unsnooze]").count()) throw new Error("compact rows leak body/links/actions");
    for (const h of await unverified.locator('[data-compact="row"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) if (h > 48) throw new Error("compact row is not one line: " + h + "px");
    const titleClip = await unverified.locator('[data-compact-row="WEB-HIST"] [data-row-title]').evaluate((el) => ({ ws: getComputedStyle(el).whiteSpace, of: getComputedStyle(el).textOverflow }));
    if (titleClip.ws !== "nowrap" || titleClip.of !== "ellipsis") throw new Error("compact title should truncate on one line: " + JSON.stringify(titleClip));
    // Live keeps full cards and holds only a working terminal.
    const live = page.locator('[data-deliverable-group="live"]');
    if (await live.locator('[data-compact="row"]').count()) throw new Error("Live must not fold to rows");
    const liveIds = await live.locator("[data-stream-card]").evaluateAll((els) => els.map((e) => e.getAttribute("data-stream-card")));
    if (JSON.stringify(liveIds) !== JSON.stringify(["WEB-UI"])) throw new Error("Live should hold only the working WEB-UI: " + liveIds);
    if ((await live.locator('[data-stream-card="WEB-UI"] [data-task-status]').innerText()).trim() !== "Live") throw new Error("a working terminal should read Live");
    // A worker whose terminal hc reports blocked is not working: it sits in Unverified and its card badges a loud Blocked.
    await unverified.locator('[data-compact-row="WEB-PERM"]').click();
    const perm = unverified.locator('[data-stream-card="WEB-PERM"] [data-terminal-blocked="t6"]');
    if ((await perm.innerText()).trim() !== "Blocked") throw new Error("terminal-blocked badge reads " + (await perm.innerText()));
    const permDot = await perm.evaluate((el) => { const d = el.parentElement.querySelector(".dot"); return d ? getComputedStyle(d).backgroundColor : ""; });
    const [pr, pg, pb] = (permDot.match(/[\d.]+/g) ?? []).map(Number);
    if (!(pr > 150 && pr > pg * 1.5 && pr > pb * 1.2)) throw new Error("terminal-blocked status dot is not red: " + permDot);
    const permInk = await perm.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).fontWeight]);
    if (chroma(permInk[0]) > 0.06 || Number(permInk[1]) < 500) throw new Error("terminal-blocked label should be weighted ink, not colour: " + permInk.join(" "));
    await unverified.locator('[data-stream-card="WEB-PERM"] [data-compact-row="WEB-PERM"][aria-expanded="true"]').click();
    await unverified.locator('[data-stream-card="WEB-PERM"][data-compact="row"]').waitFor();
    await page.locator('[data-deliverable-group="live"]').evaluate((el) => el.closest("[data-scroll-viewport]").scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-compact-threads.png") });
    // Clicking a row opens the full card in place; clicking its head again folds it back.
    // WEB-API is VERIFIED: open the folded Verified group to reach it.
    await verified.locator('[data-group-toggle="verified"]').click();
    // WEB-API is VERIFIED with no live terminal: its row shows a ✓ (no dot), its card head the same grey ✓, a quiet @t3, its Quote no (@t3).
    if ((await verified.locator('[data-compact-row="WEB-API"] [data-verified-mark]').innerText()).trim() !== "✓") throw new Error("verified row should show ✓");
    await verified.locator('[data-compact-row="WEB-API"]').click();
    await verified.locator('[data-stream-card="WEB-API"][data-compact="open"] [data-cite]').waitFor();
    const apiCard = verified.locator('[data-stream-card="WEB-API"]');
    if ((await apiCard.locator(".kick [data-verified-mark]").innerText()).trim() !== "✓" || await apiCard.locator(".kick .dot").count()) throw new Error("the verified card head should carry the ✓, not a dot");
    const past = apiCard.locator("[data-card-foot] [data-past-worker]");
    if ((await past.innerText()).trim() !== "@t3") throw new Error("verified card should name who ran it, reads " + (await past.innerText()));
    if ((await past.getAttribute("title")) !== "@t3 · no longer live") throw new Error("the gone terminal lost its tooltip: " + (await past.getAttribute("title")));
    // On a desk the gone @t3 opens WEB-API's own record in the middle column (the DELIV threads ran on t3 too), read-only: no Terminal, no composer.
    await past.click();
    const gone = page.locator('section[data-worker="t3"]');
    await gone.locator("[data-goal] h2").waitFor();
    if ((await gone.locator("[data-goal] h2").innerText()).trim() !== "HTTP API 契约回归") throw new Error("the past @t3 opened another thread: " + (await gone.locator("[data-goal] h2").innerText()));
    if (!(await gone.locator("[data-goal]").innerText()).includes("WEB-API")) throw new Error("the past worker view does not name WEB-API");
    // The record's events are read on demand (GET /api/thread/<id>): the goal shows from the row first, the Timeline once they come.
    await gone.locator('ol[aria-label="Timeline"] [data-kind="evidence"]').first().waitFor({ timeout: 5000 }).catch(() => { throw new Error("the past worker view has no Timeline evidence"); });
    same(await gone.locator("[data-led]").evaluateAll((els) => els.map((e) => e.className + " " + e.parentElement.innerText.trim())), ["dot hollow Offline"], "a gone terminal's LED");
    if (await gone.getByRole("button", { name: "Terminal" }).count()) throw new Error("an offline worker must not offer a live Terminal");
    if (await gone.locator("textarea, [data-cbox]").count()) throw new Error("an offline worker must not offer a composer");
    if (!/no longer live/.test(await gone.locator("[data-offline-note]").innerText())) throw new Error("the offline worker view does not say it is read-only");
    if (await page.locator('[role="dialog"]').count()) throw new Error("the past @t3 opened a terminal sheet");
    await page.screenshot({ path: join(out, "desktop-past-worker.png") });
    await gone.getByRole("button", { name: "Back to Chat" }).click();
    await gone.waitFor({ state: "detached" });
    await composer.waitFor();
    if (await apiCard.locator("[data-card-foot] [data-verified-mark]").count() || /✓|verified/i.test(await apiCard.locator("[data-card-foot]").innerText())) throw new Error("the footer repeats Verified");
    if (((await apiCard.innerText()).match(/verified/gi) ?? []).length !== 1) throw new Error("Verified should be said once: " + (await apiCard.innerText()));
    await assertCardFoot(page);
    await cite(apiCard.locator("[data-cite]"));
    await quoteSays(apiCard.locator("[data-cite]"), "Quoted");
    await page.screenshot({ path: join(out, "desktop-verified-card.png") });
    await quoteSays(apiCard.locator("[data-cite]"), "Quote");
    await valueOf(composer, 'Re: "HTTP API 契约回归" (WEB-API): ');
    await composer.fill("");
    await verified.locator('[data-stream-card="WEB-API"] [data-compact-row="WEB-API"][aria-expanded="true"]').click();
    await verified.locator('[data-stream-card="WEB-API"][data-compact="row"]').waitFor();
    await verified.locator('[data-compact-row="WEB-API"]').click();
    const collapse = apiCard.getByRole("button", { name: "Collapse", exact: true });
    if ((await collapse.getAttribute("title")) !== "Collapse") throw new Error("the collapse button has no tooltip");
    const corner = await collapse.evaluate((e) => { const b = e.getBoundingClientRect(), c = e.closest("article").getBoundingClientRect(); return [c.right - b.right, b.top - c.top]; });
    if (corner.some((d) => d < 0 || d > 20)) throw new Error("the collapse button is not in the card's top-right corner: " + corner);
    await collapse.click();
    await verified.locator('[data-stream-card="WEB-API"][data-compact="row"]').waitFor();
    if (await page.locator('[data-deliverable-group="live"] [data-collapse]').count()) throw new Error("a Live card has nothing to collapse to");
    await unverified.locator('[data-compact-row="WEB-HIST"]').click();
    await unverified.locator('[data-stream-card="WEB-HIST"][data-compact="open"]').waitFor();
    const link = page.locator('[data-stream-card="WEB-HIST"] [data-pin] a[href]').first();
    if ((await link.getAttribute("href")) !== "https://example.com/loomr/stars-preview") throw new Error("WEB-HIST open link href " + (await link.getAttribute("href")));
    await composer.fill("先看这个");
    await page.locator('[data-stream-card="WEB-HIST"] [data-cite]').click();
    await valueOf(composer, '先看这个\nRe: "前十明星候选页与动态历史批加载回归" (WEB-HIST): ');
    if (!(await composer.evaluate((el) => el === document.activeElement))) throw new Error("composer not focused after Threads Quote");
    await composer.fill("");
    await page.locator('[data-deliverable-group="live"] [data-stream-card="WEB-UI"]').waitFor();
    await page.locator('[data-deliverable-group="unverified"] [data-stream-card="WEB-HIST"]').waitFor();
    await page.locator('[data-deliverable-group="verified"] [data-stream-card="WEB-API"]').waitFor();
    // Every visible card appears strictly once (14-event WEB-HIST occupies 1 card); an unverified thread with no worker stays one line.
    const ids = await page.locator("[data-stream-card]").evaluateAll((els) => els.map((e) => e.getAttribute("data-stream-card")));
    if (ids.length !== new Set(ids).size) throw new Error("duplicate stream cards: " + ids.join(","));
    if (ids.filter((x) => x === "WEB-HIST").length !== 1) throw new Error("WEB-HIST should occupy 1 card");
    if ((await page.locator('[data-stream-card="BETA-DOCS"]').getAttribute("data-compact")) !== "row") throw new Error("BETA-DOCS (no live worker) should be one compact row by default");
    const histCard = page.locator('[data-stream-card="WEB-HIST"]');
    await histCard.locator("[data-stream-latest]").getByText("前十明星候选页做完了").waitFor();
    await assertNoOverflow(page);
    await page.getByPlaceholder("Search threads…").scrollIntoViewIfNeeded();
    await page.locator('[data-deliverable-group="live"]').evaluate((el) => el.closest("[data-scroll-viewport]").scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await page.waitForTimeout(4200);
    await page.screenshot({ path: join(out, "desktop-deliverables.png") });
    await page.screenshot({ path: join(out, "desktop-compact-unfolded.png") });
    // Expand history: default shows recent 10 items + Older (4 more); clicking Older reveals all 14.
    await histCard.locator('[data-history-toggle="WEB-HIST"]').getByText("14 events").click();
    await histCard.locator('[data-history-list="WEB-HIST"]').waitFor();
    const firstBatch = await histCard.locator("[data-history-item]").count();
    if (firstBatch !== 10) throw new Error(`expected 10 history items initially, got ${firstBatch}`);
    const moreBtn = histCard.locator('[data-history-more="WEB-HIST"]');
    await moreBtn.getByText(/Older \(4 more\)/).waitFor();
    await moreBtn.click();
    const allBatch = await histCard.locator("[data-history-item]").count();
    if (allBatch !== 14) throw new Error(`expected 14 history items after Older, got ${allBatch}`);
    if (await moreBtn.count()) throw new Error("Older button still visible after loading all history");
    await histCard.locator('[data-history-toggle="WEB-HIST"]').click();
    await histCard.locator('[data-history-panel="WEB-HIST"]').waitFor({ state: "detached" });
    // Search hits an old historical event and automatically surfaces its summary on the task card.
    const searchBox = page.getByLabel("Search threads");
    await searchBox.fill("Safari 封面黑屏");
    await foundAre(page, "WEB-HIST");
    const pill = await searchBox.evaluate((el) => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el), x = el.parentElement.querySelector('[aria-label="Clear search"]').getBoundingClientRect();
      return { full: parseFloat(cs.borderTopLeftRadius) >= r.height / 2 && parseFloat(cs.borderBottomRightRadius) >= r.height / 2, pads: [cs.paddingLeft, cs.paddingRight], clear: [x.top - r.top, r.bottom - x.bottom, r.right - x.right].map(Math.round) };
    });
    if (JSON.stringify(pill) !== JSON.stringify({ full: true, pads: ["36px", "36px"], clear: [6, 6, 6] })) throw new Error("the search box is not a pill with its × centred in the cap: " + JSON.stringify(pill));
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-deliverables-search.png") });
    await histCard.locator("[data-stream-latest]").getByText("Safari 封面黑屏").waitFor();
    // Cross-group search also reveals folded groups without needing manual expand.
    await searchBox.fill("整理 README");
    await foundAre(page, "BETA-DOCS");
    await page.locator('[data-stream-card="BETA-DOCS"]').getByText("整理 README 的安装段落").waitFor();
    await page.getByLabel("Clear search").click();
    await histCard.locator("[data-stream-latest]").getByText("前十明星候选页做完了").waitFor();
    // BETA-DOCS is a fresh Unverified row: unfolding it shows the card and its long body expand still works.
    await page.locator('[data-compact-row="BETA-DOCS"]').getByText("整理 README 的安装段落").waitFor();
    await page.locator('[data-compact-row="BETA-DOCS"]').click();
    await page.locator('[data-stream-card="BETA-DOCS"]').getByRole("button", { name: /^Show more/ }).click();
    await page.locator('[data-stream-card="BETA-DOCS"]').getByText("结尾").waitFor();
    // Threads cards carry one action, Quote (plus Unsnooze while snoozed): no Reply, no Copy / Open buttons; the link itself opens.
    const cards = page.locator('[data-stream-card]:not([data-compact="row"])'), nCards = await cards.count();
    if (await page.locator('[data-compact="row"] [data-cite]').count()) throw new Error("compact rows carry no Quote");
    if (await page.locator('[data-stream-card] [data-reply-toggle], [data-stream-card] [aria-label="Copy link"], [data-stream-card] [aria-label="Open link"], [data-stream-card] input[aria-label^="Reply to"]').count()) throw new Error("Threads card still shows Reply / Copy / Open");
    if ((await page.locator('[data-stream-card]:not([data-compact="row"]) [data-cite]').count()) !== nCards) throw new Error("every open Threads card needs exactly one Quote");
    if (await page.locator('[data-stream-card]').getByRole("button", { name: /^(Reply|Copy)$/ }).count()) throw new Error("Threads card still has a Reply/Copy button");
    await assertNoOverflow(page);
  });
  await step("theme toggle switches to light", async () => {
    await page.getByLabel("Light mode").click();
    if (await page.evaluate(() => document.documentElement.classList.contains("dark"))) throw new Error("still .dark");
    await page.waitForTimeout(300);
    await assertBrand(page);
  });
  await step("Threads tab light: zero clipping", async () => {
    await assertNoOverflow(page);
    await assertCardFoot(page);
    await assertInkOnly(page, "1440 light threads");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, "desktop-light-deliverables.png") });
  });
  await step("Pending tab light: long options zero overlap", async () => {
    await page.getByRole("tab", { name: /Inbox/ }).click();
    await assertLongDecisionGeometry(page, "WEB-GPU");
    await assertLongDecisionGeometry(page, "WEB-DIST");
    await assertNoOverflow(page);
    await assertCardFoot(page);
    await page.waitForTimeout(300);
    await assertInkOnly(page, "1440 light inbox");
    await page.screenshot({ path: join(out, "desktop-light-pending.png") });
  });
  await step("light WorkerView renders the same GUI timeline", async () => {
    await page.locator('[data-terminal="t9"]').click();
    await page.locator('section[data-worker="t9"] [data-kind="evidence"]').waitFor();
    await assertNoOverflow(page);
    await assertInkOnly(page, "1440 light worker");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, "desktop-light-worker-gui.png") });
    await page.getByLabel("Back to Chat").click();
  });
};

scenes.sizes = async () => {
  // 1280×800 MacBook laptop viewport: 3 columns, zero overflow, single-line status, long options & Threads checks.
  const lap1280 = await open({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", theme: "dark" });
  await step("1280×800 dark: 3 columns, long pending options, and Threads pass geometric checks", async () => {
    await lap1280.locator('[data-cols="3"]').waitFor();
    await lap1280.locator('[data-pending-card="WEB-GPU"]').getByText("向量模型要不要上常驻 GPU").waitFor();
    await assertNoOverflow(lap1280);
    await assertSingleLineChrome(lap1280);
    await assertLongDecisionGeometry(lap1280, "WEB-GPU");
    await lap1280.getByRole("tab", { name: /Threads/ }).click();
    await lap1280.locator('[data-stream-card="WEB-HIST"]').waitFor();
    await assertNoOverflow(lap1280);
    await assertSingleLineChrome(lap1280);
  });

  // 1080×900 narrow laptop viewport: default 3-column workbench, zero overflow, zero overlap, zero Threads right clip.
  const lapDark = await open({ viewport: { width: 1080, height: 900 }, colorScheme: "dark", theme: "dark" });
  await step("1080×900 dark: 3 columns fit comfortably with zero overflow, single-line status, and non-overlapping long options", async () => {
    await lapDark.locator('[data-cols="3"]').waitFor();
    await lapDark.locator('[data-pending-card="WEB-GPU"]').getByText("向量模型要不要上常驻 GPU").waitFor();
    await lapDark.getByText("O-WEB 进展").waitFor();
    await assertBrand(lapDark); // the rail at its narrowest
    await assertNoOverflow(lapDark);
    await assertSingleLineChrome(lapDark);
    await assertLongDecisionGeometry(lapDark, "WEB-GPU");
    await assertLongDecisionGeometry(lapDark, "WEB-DIST");
    await lapDark.mouse.move(0, 0);
    await lapDark.screenshot({ path: join(out, "laptop-1080-dark-pending.png") });
  });
  await step("1080×900 dark Threads: search box, 5-row groups, pin link and Quote strictly inside the right column", async () => {
    await lapDark.getByRole("tab", { name: /Threads/ }).click();
    await lapDark.getByPlaceholder("Search threads…").waitFor();
    await lapDark.locator('[data-compact-row="WEB-HIST"]').click();
    await lapDark.locator('[data-stream-card="WEB-HIST"] [data-cite]').waitFor();
    await lapDark.getByRole("link", { name: "https://example.com/loomr/stars-preview" }).first().waitFor();
    await assertNoOverflow(lapDark);
    await assertSingleLineChrome(lapDark);
    await lapDark.mouse.move(0, 0);
    await lapDark.screenshot({ path: join(out, "laptop-1080-dark-deliverables.png") });
    await lapDark.getByLabel("Search threads").fill("整理 README");
    await foundAre(lapDark, "BETA-DOCS");
    await assertNoOverflow(lapDark);
    await lapDark.getByLabel("Clear search").click();
  });
  await step("1080×900 dark WorkerView: header and timeline fit cleanly without overflow", async () => {
    await lapDark.locator('[data-terminal="t9"]').click();
    await lapDark.locator('section[data-worker="t9"] [data-kind="evidence"]').waitFor();
    await assertNoOverflow(lapDark);
    await assertInkOnly(lapDark, "1080 dark worker");
    await lapDark.screenshot({ path: join(out, "laptop-1080-dark-worker.png") });
  });

  const lapLight = await open({ viewport: { width: 1080, height: 900 }, colorScheme: "light" });
  await step("1080×900 light: pending long options and Threads pass geometric checks", async () => {
    await lapLight.locator('[data-cols="3"]').waitFor();
    await lapLight.locator('[data-pending-card="WEB-GPU"]').getByText("向量模型要不要上常驻 GPU").waitFor();
    await assertNoOverflow(lapLight);
    await assertSingleLineChrome(lapLight);
    await assertLongDecisionGeometry(lapLight, "WEB-GPU");
    await lapLight.waitForTimeout(300); // past the fades
    await lapLight.screenshot({ path: join(out, "laptop-1080-light-pending.png") });
    await lapLight.getByRole("tab", { name: /Threads/ }).click();
    await lapLight.locator('[data-stream-card="WEB-HIST"]').waitFor();
    await assertNoOverflow(lapLight);
    await lapLight.waitForTimeout(300); // past the fades
    await lapLight.screenshot({ path: join(out, "laptop-1080-light-deliverables.png") });
  });

  // 1040×800 narrow desktop: left column folded by default, header scope selector shown, toggle unfolds cleanly.
  const mid = await open({ viewport: { width: 1040, height: 800 }, colorScheme: "dark", theme: "dark" });
  await step("1040px: left column folded by default, header button unfolds it with zero overflow", async () => {
    await mid.locator('[data-cols="2"]').waitFor();
    await mid.getByLabel("Ask Lead").waitFor();
    await mid.getByLabel("Project scope").waitFor();
    await assertNoOverflow(mid);
    await mid.getByLabel("Expand sidebar").click();
    await mid.locator('[data-cols="3"]').waitFor();
    await mid.locator('[data-terminal="t9"]').waitFor();
    await assertNoOverflow(mid);
    await assertSingleLineChrome(mid);
  });

  for (const w of [375, 360, 320]) {
    await step(`phone ${w}px Inbox, Threads and the workspace drawer: zero overflow, long options whole (Recommended kept), footers inside their cards, paper and ink only`, async () => {
      const p = await open({ viewport: { width: w, height: 760 }, colorScheme: "light", isMobile: true, hasTouch: true });
      const names = (await p.getByRole("tab").allInnerTexts()).map((t) => t.replace(/\d+/g, "").trim());
      if (names.join("|") !== "Chat|Inbox|Threads") throw new Error(w + "px tabs are " + names.join("|"));
      await p.getByRole("tab", { name: /Inbox/ }).click();
      await p.locator('[data-pending-card="WEB-GPU"]').waitFor();
      await settle(p);
      await assertNoOverflow(p);
      await assertSingleLineChrome(p);
      await assertLongDecisionGeometry(p, "WEB-GPU");
      if ((await p.locator('[data-pending-card="WEB-GPU"] [data-recommended="true"]').innerText()).indexOf("Recommended") < 0) throw new Error(w + "px dropped the Recommended label");
      await assertCardFoot(p);
      await assertInkOnly(p, w + " inbox");
      await assertAllWhite(p, w + " inbox");
      await p.locator('[data-pending-card="WEB-DIST"] [data-snooze-menu]').click();
      await assertCardFoot(p);
      await p.keyboard.press("Escape");
      await p.waitForTimeout(300); // past the fades
      if (w === 320) await p.screenshot({ path: join(out, "phone-320-inbox.png") });
      await p.getByRole("tab", { name: /Threads/ }).click();
      await p.locator('[data-deliverable-group="live"]').waitFor();
      if (w === 375) { // a phone has no middle column: the gone @t3 stays a label and reads no terminal
        const verified = p.locator('[data-deliverable-group="verified"]');
        await verified.locator('[data-group-toggle="verified"]').click();
        await verified.locator('[data-compact-row="WEB-API"]').click();
        const past = verified.locator('[data-stream-card="WEB-API"] [data-card-foot] [data-past-worker]');
        await past.waitFor();
        if (await past.evaluate((e) => Boolean(e.closest("button, a")))) throw new Error(w + "px: a gone terminal must not be clickable on a phone");
        await past.click();
        await p.waitForTimeout(200);
        if (await p.locator('[role="dialog"], section[data-worker]').count()) throw new Error(w + "px: the gone @t3 opened a terminal or worker view");
        await verified.locator('[data-stream-card="WEB-API"] [data-compact-row="WEB-API"]').click();
        await verified.locator('[data-stream-card="WEB-API"][data-compact="row"]').waitFor();
        await verified.locator('[data-group-toggle="verified"]').click();
        await verified.locator("[data-stream-card]").first().waitFor({ state: "detached" });
      }
      await settle(p);
      await assertNoOverflow(p);
      await assertCardFoot(p);
      await assertInkOnly(p, w + " threads");
      await assertAllWhite(p, w + " threads");
      await p.waitForTimeout(300); // past the fades
      if (w === 320) await p.screenshot({ path: join(out, "phone-320-threads.png") });
      await p.getByLabel("Open workspaces").click();
      await p.locator('[role="dialog"] [data-orchestrator]').waitFor();
      await assertNoOverflow(p);
      await assertInkOnly(p, w + " drawer");
      await assertAllWhite(p, w + " drawer");
      const dlg = p.locator('[role="dialog"]');
      await dlg.locator('[data-fold="orch:t1"]').click();
      await dlg.locator('[data-terminal="t9"]').waitFor({ state: "detached" });
      await assertNoOverflow(p);
      await assertInkOnly(p, w + " drawer folded");
      await greyIs(p, "*", w + "px drawer after a tap on the fold", false); // no hover left behind by the tap
      await p.waitForTimeout(400);
      if (w === 320) await p.screenshot({ path: join(out, "phone-320-drawer.png") });
      await p.keyboard.press("Escape");
      await p.locator('[role="dialog"]').waitFor({ state: "detached" });
      await p.getByLabel("Open workspaces").click(); // the fold outlives the drawer; a worker closes it into its WorkerView
      await dlg.locator("[data-orchestrator]").waitFor();
      if (await dlg.locator('[data-terminal="t9"]').count()) throw new Error("the drawer forgot its fold");
      await dlg.locator('[data-fold="orch:t1"]').click();
      await dlg.locator('[data-terminal="t9"]').click();
      await dlg.waitFor({ state: "detached" });
      await p.locator('section[data-worker="t9"]').waitFor();
      await assertNoOverflow(p);
      await p.close();
    });
  }
};

// What an open tab holds: the feed's rows and no events, the newest 20 verified threads, the rest of them and a thread's events
// when somebody opens them, and nothing new in /api/state when only a terminal moved.
scenes.lanes = async () => {
  mkdirSync(join(dir, "lanes"));
  const fileL = join(dir, "lanes", "loomr.db"), lEnv = { FEED_FILE: fileL }, hcL = { terminals: HC.terminals }, execL = hcExec(hcL), OLD = 45;
  await feed(["post", "--repo", "alpha", "--thread", "LIVE-1", "--title", "A thread at work"], "", lEnv, execL);
  await feed(["dispatch", "LIVE-1", "--worker", "w", "--terminal", "t9", "--accept", "x"], "", lEnv, execL);
  for (let i = 1; i <= OLD; i++) {
    await feed(["post", "--repo", "alpha", "--thread", "OLD-" + i, "--title", "Settled thread " + i], "", lEnv, execL);
    await feed(["reply", "OLD-" + i, "--kind", "progress", "-"], i === 1 ? "The forgotten needle is here" : "step of " + i, { ...lEnv, ...worker("t3") }, execL);
    await feed(["reply", "OLD-" + i, "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "fee1dead0000", "-"], "done " + i, { ...lEnv, ...worker("t3") }, execL);
  }
  receipt(fileL, "fee1dead0000");
  const srv = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileL }, exec: execL, chat });
  const got = [], bodies = (path) => got.filter((u) => { const p = u.split("?")[0]; return path.endsWith("/") ? p.startsWith(path) : p === path; }).length;
  const page = await open({ url: "http://127.0.0.1:" + srv.port, viewport: { width: 1440, height: 900 }, colorScheme: "light",
    before: (p) => p.on("response", (r) => { const u = new URL(r.url()); if (r.status() === 200) got.push(u.pathname + u.search); }) });
  const rows = page.locator('[data-stream-list="verified"] [data-stream-card]'), more = page.locator('[data-group-more="verified"]');
  try {
    await step("lanes: Verified counts all 45, its first rows ask the server nothing, Show more pages through the rest", async () => {
      await page.getByRole("tab", { name: /Threads/ }).click();
      const head = page.locator('[data-group-toggle="verified"]');
      await head.getByText("(" + OLD + ")").waitFor();
      await head.click();
      await rows.nth(4).waitFor();
      if ((await rows.count()) !== 5 || bodies("/api/threads")) throw new Error((await rows.count()) + " rows, " + bodies("/api/threads") + " pages read");
      await more.click();
      await rows.nth(29).waitFor();
      await more.click();
      await rows.nth(OLD - 1).waitFor();
      await more.waitFor({ state: "detached" });
      const ids = await rows.evaluateAll((els) => els.map((e) => e.dataset.streamCard));
      if (ids.length !== OLD || new Set(ids).size !== OLD) throw new Error("rows " + ids);
      await assertNoOverflow(page);
    });
    await step("lanes: a thread's events are read when its history opens, once", async () => {
      if (bodies("/api/thread/")) throw new Error("events read before anybody asked");
      await page.locator('[data-compact-row="OLD-1"]').click();
      await page.locator('[data-history-toggle="OLD-1"]').click();
      await page.locator('[data-history-list="OLD-1"]').getByText("The forgotten needle is here").waitFor();
      await page.locator('[data-history-toggle="OLD-1"]').click();
      await page.locator('[data-history-panel="OLD-1"]').waitFor({ state: "detached" });
      await page.locator('[data-history-toggle="OLD-1"]').click();
      await page.locator('[data-history-list="OLD-1"]').waitFor();
      if (bodies("/api/thread/") !== 1) throw new Error(bodies("/api/thread/") + " reads of the events");
    });
    await step("lanes: a terminal that turns idle moves /api/terminals alone; the live thread leaves Live", async () => {
      await page.locator('[data-deliverable-group="live"] [data-stream-card="LIVE-1"]').waitFor();
      const before = bodies("/api/state");
      hcL.terminals = HC.terminals.map((t) => (t.address === "t9" ? { ...t, status: "blocked" } : t));
      await page.locator('[data-deliverable-group="unverified"] [data-stream-card="LIVE-1"]').waitFor({ timeout: 8000 });
      if (bodies("/api/terminals") < 2 || bodies("/api/state") !== before) throw new Error("state bodies " + before + " then " + bodies("/api/state") + ", terminals " + bodies("/api/terminals"));
    });
    await step("lanes: a search finds an old event in a thread the page does not hold", async () => {
      await page.getByLabel("Search threads").fill("forgotten needle");
      await foundAre(page, "OLD-1");
      await page.locator('[data-stream-card="OLD-1"]').getByText("The forgotten needle is here").first().waitFor();
      await page.getByLabel("Search threads").fill("no such words anywhere");
      await page.getByText("No matching threads").waitFor();
    });
  } finally { await page.context().close(); srv.stop(true); }
};

// loomr serve restarts under open tabs: the same page stays quiet, a new one puts one Refresh button on top of every layout.
scenes.build = async () => {
  let srv = null;
  const start = async (buildId) => { const port = srv?.port ?? 0; await srv?.stop(true); srv = serve({ port, env: serveEnv, exec, chat, buildId }); };
  await start("one");
  const url = "http://127.0.0.1:" + srv.port, button = (p) => p.locator("[data-refresh-build]");
  const streams = { desk: 0, phone: 0 }, count = (name) => (p) => p.on("response", (r) => { if (r.url().endsWith(name === "desk" ? "/api/state/stream" : "/api/state")) streams[name]++; });
  const desk = await open({ url, viewport: { width: 1440, height: 900 }, colorScheme: "light", restarts: true, before: count("desk") });
  // The phone has no stream: the header of a polled answer alone must tell it.
  const phone = await open({ url, viewport: { width: 320, height: 700 }, colorScheme: "light", isMobile: true, hasTouch: true, restarts: true, before: async (p) => {
    count("phone")(p);
    await p.addInitScript(() => { window.EventSource = class { static CLOSED = 2; readyState = 0; close() {} }; });
  } });
  const heard = async (name, n) => { const end = Date.now() + 12_000; while (streams[name] < n && Date.now() < end) await desk.waitForTimeout(50); if (streams[name] < n) throw new Error(name + " heard the server " + streams[name] + " times, want " + n); };
  const onTop = async (p) => {
    await button(p).getByText("New version · Refresh").waitFor({ timeout: 12_000 });
    const m = await button(p).evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, h: r.height, vw: innerWidth, hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)), cut: el.scrollWidth > el.clientWidth }; });
    if (!(m.top >= 0 && m.top < 20 && m.left >= 0 && m.right <= m.vw && m.h >= 36 && m.hit) || m.cut) throw new Error("the button is not whole in the top bar: " + JSON.stringify(m));
    await assertNoOverflow(p);
  };
  try {
    await step("build: a restart that serves the same page shows no Refresh button", async () => {
      await heard("desk", 1); await heard("phone", 1);
      const before = { ...streams };
      await start("one");
      await heard("desk", before.desk + 1); await heard("phone", before.phone + 2);
      await desk.waitForTimeout(300);
      if ((await button(desk).count()) || (await button(phone).count())) throw new Error("a Refresh button although the build is the same");
    });
    await step("build: a new page puts one Refresh button in the top bar, with the sidebar collapsed, on a polling 320px phone and over its Outline", async () => {
      await desk.getByRole("button", { name: "Collapse sidebar" }).click();
      await start("two");
      await onTop(desk); await onTop(phone);
      await desk.screenshot({ path: join(out, "build-desk.png") });
      await phone.screenshot({ path: join(out, "build-phone.png") });
      await phone.locator("[data-outline-open]").click();
      await onTop(phone);
    });
    await step("build: Refresh reads the page past the cache once, says Refreshing… meanwhile, and the new page has no button", async () => {
      let reads = 0, loads = 0;
      phone.on("load", () => loads++);
      await phone.route(url + "/", async (route) => { if (route.request().resourceType() === "fetch") { reads++; await Bun.sleep(400); } await route.continue(); });
      await button(phone).evaluate((el) => { el.click(); el.click(); });
      await phone.locator("[data-refresh-build]:disabled").getByText("Refreshing…").waitFor();
      const end = Date.now() + 8000, seen = streams.phone;
      while (!loads && Date.now() < end) await phone.waitForTimeout(50);
      if (loads !== 1 || reads !== 1) throw new Error(loads + " loads, " + reads + " reads of the page");
      await heard("phone", seen + 2);
      if (await button(phone).count()) throw new Error("the button outlived the refresh");
    });
  } finally { await desk.context().close(); await phone.context().close(); await srv.stop(true); }
};

scenes.phone = async () => {
  asked();
  const phone = await open({ viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true });
  await step("phone 390px: 3 tabs (Chat | Inbox | Threads), Quote jumps back to Chat, zero overflow, long options geometry, drawer, and answers blocked cards", async () => {
    const names = (await phone.getByRole("tab").allInnerTexts()).map((t) => t.replace(/\d+/g, "").trim());
    if (names.join("|") !== "Chat|Inbox|Threads") throw new Error("phone tabs are " + names.join("|"));
    await phone.getByRole("tab", { name: /Inbox/ }).click();
    await phone.locator('[data-pending-card="WEB-GPU"] [data-cite]').click();
    const box = phone.getByLabel("Ask Lead");
    await box.waitFor();
    await valueOf(box, 'Re: "向量模型要不要上常驻 GPU（含超长中文英文混排待决选项回归用例）" (WEB-GPU): ');
    if (!(await box.evaluate((el) => el === document.activeElement))) throw new Error("phone composer not focused");
    if ((await phone.getByRole("tab", { selected: true }).innerText()).trim() !== "Chat") throw new Error("Quote did not switch to Chat");
    await box.fill("");
    await phone.getByRole("tab", { name: /Inbox/ }).click();
    await phone.locator('[data-pending-card="WEB-DIST"]').getByText("确认构建产物入库方式").waitFor();
    await phone.locator('[data-pending-card="WEB-GPU"]').getByText("向量模型要不要上常驻 GPU").waitFor();
    await assertNoOverflow(phone);
    await assertLongDecisionGeometry(phone, "WEB-GPU");
    await assertCardFoot(phone);
    await assertInkOnly(phone, "390 inbox");
    await assertAllWhite(phone, "390 inbox");
    await phone.evaluate(() => document.activeElement?.blur());
    await settle(phone);
    await phone.screenshot({ path: join(out, "phone-light.png") });
    await phone.screenshot({ path: join(out, "phone-inbox.png") });
    await phone.getByTitle("Peek terminal").first().click();
    await phone.getByRole("dialog").getByText("158 pass").waitFor();
    await phone.keyboard.press("Escape");
    await phone.getByText("158 pass").waitFor({ state: "detached" });
    await phone.locator('[data-pending-card="WEB-GPU"]').getByRole("radio", { name: /先不上常驻 GPU/ }).click();
    await phone.waitForTimeout(300);
    await phone.screenshot({ path: join(out, "phone-picked.png") });
    await pickThenConfirm(phone.locator('[data-pending-card="WEB-DIST"]'), /提交 web\/dist\/index.html/);
    await phone.getByText(/Delivered → t7/).waitFor();
    await pickThenConfirm(phone.locator('[data-pending-card="WEB-GPU"]'), /先不上常驻 GPU/);
    await phone.getByText(/Delivered → WEB-GPU/).waitFor();
    await phone.getByText("No pending decisions").waitFor();
  });
  await step("phone 390px: the app shell follows the layout viewport as a keyboard resizes it", async () => {
    await phone.getByRole("tab", { name: /Chat/ }).click();
    await phone.getByLabel("Ask Lead").focus();
    same(await phone.getByLabel("Ask Lead").evaluate((el) => getComputedStyle(el).fontSize), "16px", "the composer's size: under 16px iOS zooms in");
    const shell = () => phone.locator("[data-shell]").evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });
    const full = phone.viewportSize();
    await phone.setViewportSize({ width: full.width, height: 500 });
    same(await shell(), [0, 500], "the shell under a keyboard");
    await phone.setViewportSize(full);
    same(await shell(), [0, full.height], "the shell after the keyboard");
    await phone.evaluate(() => document.activeElement.blur());
  });
  await step("phone Chat & Threads tabs fit cleanly with zero overflow", async () => {
    await phone.getByRole("tab", { name: /Threads/ }).click();
    await phone.locator('[data-stream-card="WEB-HIST"]').waitFor();
    await assertNoOverflow(phone);
    await settle(phone);
    await phone.screenshot({ path: join(out, "phone-threads.png") });
    await phone.getByRole("tab", { name: /Chat/ }).click();
    await phone.getByLabel("Ask Lead").waitFor();
    await phone.getByText("O-WEB 进展").waitFor();
    await assertNoOverflow(phone);
    await settle(phone);
    await phone.screenshot({ path: join(out, "phone-chat.png") });
  });
  await step("phone 390px Chat: the same live t1 conversation as the desk (capsules, quiet chip, footer), sends into t1, zero overflow", async () => {
    const pane = phone.locator('section[aria-label="Lead chat"]');
    await phone.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await pane.getByRole("radio", { name: "Lead · agy" }).waitFor();
    await pane.getByRole("radio", { name: "Session · claude" }).waitFor();
    await pane.getByText("收到：截图前最后确认一下？").waitFor();
    await pane.locator("[data-quiet]").first().waitFor();
    await phone.getByLabel("Ask Lead").fill("手机上接着问");
    await pane.getByRole("button", { name: "Send" }).click();
    await pane.getByText("收到：手机上接着问").waitFor();
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", "手机上接着问"])) throw new Error("phone hc send got " + JSON.stringify(sends.at(-1)));
    await assertNoOverflow(phone);
    const head = await pane.evaluate((el) => { const r = el.firstElementChild.getBoundingClientRect(); return { w: el.firstElementChild.scrollWidth, cw: el.firstElementChild.clientWidth, right: r.right }; });
    if (head.w > head.cw + 1 || head.right > 391) throw new Error("phone chat header overflows " + JSON.stringify(head));
    await assertPhoneCapsules(phone, 390);
    for (const w of [375, 360, 320]) { await phone.setViewportSize({ width: w, height: 800 }); await settle(phone); await assertPhoneCapsules(phone, w); }
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.evaluate(() => document.activeElement?.blur());
    await settle(phone);
    await phone.screenshot({ path: join(out, "phone-herdr-chat.png") });
  });

  await step("phone Quote at 390/375/360/320: a message Quote shows the Re chip with zero overflow, the selection pill stays on screen, the send carries only the anchor", async () => {
    const pane = phone.locator('section[aria-label="Lead chat"]'), chip = pane.locator("[data-quote-chip]"), pill = pane.locator("[data-quote-pill]");
    await pane.locator('[data-quote-row="a1"]').click();
    await chip.waitFor();
    if ((await chipText(chip)) !== "Re " + hhmm(A1_TS) + " O-WEB 进展") throw new Error("phone chip reads " + JSON.stringify(await chipText(chip)));
    for (const w of [390, 375, 360, 320]) {
      await phone.setViewportSize({ width: w, height: 800 });
      await settle(phone);
      await assertNoOverflow(phone);
      const m = await phone.evaluate(() => ({ doc: document.documentElement.scrollWidth, chip: document.querySelector("[data-quote-chip]").getBoundingClientRect().right, composer: document.querySelector('section[aria-label="Lead chat"] form').getBoundingClientRect().right }));
      if (m.doc > w || m.chip > w || m.composer > w) throw new Error(w + "px overflow " + JSON.stringify(m));
      if (w === 390) { await phone.evaluate(() => document.activeElement?.blur()); await phone.screenshot({ path: join(out, "phone-chat-quote-chip.png") }); }
    }
    // A whole long answer (O_WEB: headings, lists, a code block, a long path) goes out as its 40-char anchor only.
    await phone.getByLabel("Ask Lead").fill("手机上引用整条");
    await pane.getByRole("button", { name: "Send" }).click();
    const whole = 'Re [' + hhmm(A1_TS) + '] "O-WEB 进展" — 手机上引用整条';
    await pane.getByText("收到：" + whole).waitFor();
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", whole])) throw new Error("phone hc send got " + JSON.stringify(sends.at(-1)));
    if (/WEB-PATH|loomr brief|example\.com/.test(sends.at(-1)[1])) throw new Error("the long answer was pasted back");
    await chip.waitFor({ state: "detached" });
    await selectPhrase(phone, "右侧差 1px");
    await pill.waitFor();
    const pb = await pill.boundingBox();
    if (!pb || pb.x < 0 || pb.x + pb.width > 320) throw new Error("320px pill off-screen " + JSON.stringify(pb));
    await phone.screenshot({ path: join(out, "phone-chat-selection-pill.png") });
    await pill.click();
    await chip.locator("[data-quote-anchor]", { hasText: "右侧差 1px" }).waitFor();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.getByLabel("Ask Lead").fill("手机上引用");
    await pane.getByRole("button", { name: "Send" }).click();
    const want = 'Re: "右侧差 1px" — 手机上引用';
    await pane.getByText("收到：" + want).waitFor();
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", want])) throw new Error("phone hc send got " + JSON.stringify(sends.at(-1)));
    if (await chip.count()) throw new Error("chip left after the phone send");
  });

  await step("phone pictures: thumbnails, attachment strip and lightbox with zero horizontal overflow at 390/375/360/320", async () => {
    const pane = phone.locator('section[aria-label="Lead chat"]');
    await pane.locator('[data-row="user"] [data-pics="2"] img').first().waitFor();
    await pane.locator("[data-attach-input]").setInputFiles([1, 2, 3, 4, 5].map((i) => ({ name: "p" + i + ".png", mimeType: "image/png", buffer: makePng(160, 120, ...TONES["abcd"[i % 4]]) })));
    await pane.locator('[data-attachment="ok"]').nth(4).waitFor();
    for (const w of [390, 375, 360, 320]) {
      await phone.setViewportSize({ width: w, height: 800 });
      await settle(phone);
      await assertNoOverflow(phone);
      const m = await phone.evaluate(() => {
        const r = (el) => el.getBoundingClientRect().right;
        return { doc: document.documentElement.scrollWidth, pics: Math.max(...[...document.querySelectorAll("[data-pics]")].map(r)), strip: Math.max(...[...document.querySelectorAll("[data-attachments]")].map(r)), composer: Math.max(...[...document.querySelectorAll("form")].map(r)) };
      });
      if (m.doc > w || m.pics > w || m.strip > w || m.composer > w) throw new Error(w + "px overflow " + JSON.stringify(m));
      if (w === 390) { await phone.evaluate(() => document.activeElement?.blur()); await phone.screenshot({ path: join(out, "phone-chat-images.png") }); }
    }
    await pane.getByRole("button", { name: "Open image 1" }).first().click();
    const lb = phone.locator("[data-lightbox]");
    await lb.waitFor();
    const box = await lb.locator("img").boundingBox();
    if (!box || box.x < 0 || box.x + box.width > 321) throw new Error("lightbox image off-screen " + JSON.stringify(box));
    await phone.screenshot({ path: join(out, "phone-lightbox.png") });
    await lb.getByRole("button", { name: "Close" }).click();
    await lb.waitFor({ state: "detached" });
    for (let i = 1; i <= 5; i++) await pane.getByRole("button", { name: "Remove p" + i + ".png" }).click();
    await phone.setViewportSize({ width: 390, height: 844 });
  });
};

scenes.phoneBar = async () => {
  orchSend("t1", "手机上接着问");
  await step("phone Chat bar: gone over a lone session (the chat starts at the top), back as Retrying while the feed fails, back with the capsules at 2+, never a project picker", async () => {
    HC_ORCH.terminals = HC.terminals.filter((t) => !["t2", "t2qm", "t11"].includes(t.address)); // alpha keeps t1 and its workers
    await new Promise((r) => setTimeout(r, 1600));
    const p = await open({ url: baseOrch, viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true });
    const pane = p.locator('section[aria-label="Lead chat"]'), bar = pane.locator("[data-chat-bar]"), status = bar.locator("[data-chat-status]");
    const top = () => pane.evaluate((el) => Math.round(el.querySelector("[data-scroll-viewport]").getBoundingClientRect().top - el.getBoundingClientRect().top));
    const clean = async (when) => {
      if (await p.getByLabel("Project", { exact: true }).count()) throw new Error(when + ": a project picker on the phone");
      await assertNoOverflow(p); await assertInkOnly(p, when); await assertAllWhite(p, when);
    };
    const cut = () => bar.evaluate((el) => { const s = el.querySelector("[data-chat-status]").getBoundingClientRect(); return el.scrollWidth > el.clientWidth + 1 || s.width <= 0 || s.right > innerWidth; });
    try {
      await p.getByRole("tab", { name: /Chat/ }).click();
      await p.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
      await pane.getByText("收到：手机上接着问").waitFor();
      if (await bar.count()) throw new Error("a bar over a lone session");
      if ((await top()) !== 0) throw new Error("the chat starts " + (await top()) + "px down");
      // alpha sits in a Herdr workspace its owner renamed: the top row reads that name, the Chat still talks to repo alpha.
      if ((await p.locator("[data-here]").innerText()).trim() !== "Software factory") throw new Error("the top row does not name the chat's workspace: " + (await p.locator("[data-here]").innerText()));
      // A project name fits whole; a longer workspace name a person chose ends in an ellipsis, whole in its title.
      const clipped = await p.locator("[data-here]").evaluate((el) => { const t = el.firstChild, was = t.data, cut = () => el.scrollWidth > el.clientWidth; t.data = "alpha"; const a = cut(); t.data = "nawaban"; const b = cut(); t.data = was; return [a, b]; });
      if (clipped.some(Boolean)) throw new Error("the phone's only project name is cut at 390px beside the Inbox count: alpha, nawaban " + clipped);
      const long = await p.locator("[data-here]").evaluate((el) => [getComputedStyle(el).textOverflow, el.title]);
      if (long[0] !== "ellipsis" || long[1] !== "Software factory") throw new Error("a long workspace name is not ellipsized with its whole name in the title: " + long);
      if ((await p.getByLabel("Ask Lead").getAttribute("placeholder")) !== "Message Lead · agy…") throw new Error("the composer does not name the session");
      for (const w of [375, 360, 320, 390]) { await p.setViewportSize({ width: w, height: 844 }); await clean(w + " lone session"); }
      await p.waitForTimeout(300);
      await p.screenshot({ path: join(out, "phone-chat-lone-session.png") });
      feedDown = "flockbook-modfeed timed out after 15000ms";
      await status.filter({ hasText: "Retrying" }).waitFor({ timeout: 8000 });
      await clean("390 retrying");
      await p.setViewportSize({ width: 320, height: 844 });
      if (await cut()) throw new Error("Retrying is cut at 320px");
      feedDown = null;
      await bar.waitFor({ state: "detached", timeout: 8000 });
      HC_ORCH.terminals = HC.terminals;
      await new Promise((r) => setTimeout(r, 1600));
      await p.reload();
      await pane.getByRole("radio", { name: "Session · claude" }).waitFor();
      for (const w of [320, 390]) { await p.setViewportSize({ width: w, height: 844 }); await assertPhoneCapsules(p, w); await clean(w + " capsules"); }
      await p.screenshot({ path: join(out, "phone-chat-capsules.png") });
      await pane.getByRole("radio", { name: "Session · claude" }).click();
      await p.locator('[data-chat-mode="herdr"][data-orch="t2"]').waitFor();
      feedDown = "flockbook-modfeed timed out after 15000ms";
      await pane.getByText("只看").waitFor();
      await status.filter({ hasText: "Retrying" }).waitFor({ timeout: 8000 });
      await p.setViewportSize({ width: 320, height: 844 });
      if (await cut()) throw new Error("Retrying is cut beside the capsules at 320px");
    } finally { feedDown = null; HC_ORCH.terminals = HC.terminals; await p.context().close(); }
  });
};

scenes.offline = async () => {
  asked();
  await step("a failing modfeed poll keeps the conversation: no 'Herdr feed unavailable' under it, a quiet Retrying status, Idle again after", async () => {
    const p = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" }), pane = p.locator('section[aria-label="Lead chat"]');
    await p.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await pane.getByText("收到：截图前最后确认一下？").waitFor();
    feedDown = "flockbook-modfeed timed out after 15000ms";
    try {
      await pane.locator("[data-chat-status]", { hasText: "Retrying" }).waitFor({ timeout: 8000 });
      if (await pane.getByText("Herdr feed unavailable").count()) throw new Error("feed error note shown over a live conversation");
      if (!(await pane.getByText("收到：截图前最后确认一下？").isVisible())) throw new Error("conversation dropped on a failed poll");
      if (!(await pane.locator("[data-chat-status]").getAttribute("title"))?.includes("timed out")) throw new Error("status title lacks the error");
    } finally { feedDown = null; }
    await pane.locator("[data-chat-status]", { hasText: /Idle|Working/ }).waitFor({ timeout: 8000 });
    await p.context().close();
  });
  await step("the active Lead's rail LED and the Chat header follow its status together; a viewed terminal that dies turns hollow and reads Offline", async () => {
    const p = await open({ url: baseOrch, viewport: { width: 1440, height: 900 }, colorScheme: "light" }), pane = p.locator('section[aria-label="Lead chat"]');
    const rail = p.locator('aside[aria-label="Projects and live terminals"]');
    try {
      await p.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
      for (const [status, tone, word] of [["working", "green", "Working"], ["done", "amber", "Idle"], ["blocked", "red", "Blocked"], ["unauthenticated", "amber", "Idle"]]) {
        HC_ORCH.terminals = HC.terminals.map((t) => (t.address === "t1" ? { ...t, status } : t));
        await pane.locator("[data-chat-status]", { hasText: word }).waitFor({ timeout: 8000 });
        await rail.locator('[data-orch-row="t1"] .dot.' + tone).waitFor({ timeout: 8000 });
        same(await chatLight(pane), tone + " " + word, "the header of a Lead that is " + status);
      }
      await rail.locator('[data-terminal="t11"]').click();
      const w = p.locator('section[data-worker="t11"]');
      await w.locator("[data-process] .dot.amber").waitFor();
      same(await w.locator("[data-led]").evaluateAll((els) => els.map((e) => e.dataset.led)), ["idle", "idle"], "a live idle session's LEDs");
      HC_ORCH.terminals = HC.terminals.filter((t) => t.address !== "t11");
      await w.getByText("Offline", { exact: true }).waitFor({ timeout: 8000 });
      same(await w.locator(".dot.hollow[data-led]").count(), 2, "hollow LEDs of a dead terminal");
    } finally { HC_ORCH.terminals = HC.terminals; await p.context().close(); }
  });

  await step("left == right: the rail's LED, the worker view's head and Goal, and the Threads card of one agent turn colour together, whatever its terminal reports", async () => {
    const p = await open({ url: baseOrch, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const rail = p.locator('aside[aria-label="Projects and live terminals"]'), w = p.locator('section[data-worker="t9"]');
    const lit = (root, sel) => p.evaluate(([r, s, L]) => { const e = document.querySelector(r)?.querySelector(s); return e ? L.filter((c) => e.classList.contains(c)).join("+") : null; }, [root, sel, LIGHT]);
    const read = async () => ({ rail: (await railLights(rail)).t9, head: await lit('section[data-worker="t9"]', "[data-led]"), goal: await lit('section[data-worker="t9"]', "[data-thread-state]"), thread: await lit('[data-stream-card="WEB-UI"]', ".dot") });
    try {
      await rail.locator('[data-terminal="t9"]').click();
      await w.waitFor();
      await p.getByRole("tab", { name: /Threads/ }).click();
      for (const [status, color] of [["working", "green"], [null, "amber"], ["blocked", "red"], ["unauthenticated", "amber"], ["error", "red"], ["done", "amber"]]) {
        HC_ORCH.terminals = HC.terminals.map((t) => (t.address === "t9" ? { ...t, status } : t));
        const want = { rail: color, head: color, goal: color, thread: color }, end = Date.now() + 8000;
        let got = await read();
        while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) { await p.waitForTimeout(50); got = await read(); }
        same(got, want, "the lights of a worker that is " + status);
      }
    } finally { HC_ORCH.terminals = HC.terminals; await p.context().close(); }
  });

  const local = await open({ url: baseLocal, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  await step("no live Herdr orchestrator: Chat falls back to the local /api/chat/* session (claude|agy + New, history, streamed echo)", async () => {
    await local.locator('[data-chat-mode="local"]').waitFor();
    await local.getByRole("radiogroup", { name: "Lead agent" }).waitFor();
    await local.getByRole("button", { name: "New" }).waitFor();
    await local.getByText("O-WEB 进展").waitFor();
    await local.locator("[data-chat-status]", { hasText: "Connected" }).waitFor();
    same(await chatLight(local), "amber Connected", "the header of a direct chat at rest");
    if (await local.getByRole("radiogroup", { name: "Live agents" }).count()) throw new Error("orchestrator capsules shown without one");
    const before = sends.length;
    await local.getByLabel("Ask Lead").fill("回退模式还在吗？");
    await local.keyboard.press("Enter");
    await local.getByText("echo: 回退模式还在吗？").waitFor();
    if (sends.length !== before) throw new Error("fallback chat reached hc send");
    await assertNoOverflow(local);
    await local.mouse.move(0, 0);
    await local.screenshot({ path: join(out, "desktop-fallback-chat.png") });
  });
  await step("phone, local /api/chat/* session: the bar keeps claude | agy and New, a lost stream reads Reconnecting, whole at 320px, no project picker", async () => {
    const p = await open({ url: baseLocal, viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true });
    const bar = p.locator('section[aria-label="Lead chat"] [data-chat-bar]');
    const whole = async (when) => {
      if (await p.getByLabel("Project", { exact: true }).count()) throw new Error(when + ": a project picker on the phone");
      const bad = await bar.evaluate((el) => { const rs = [...el.querySelectorAll("button, [data-chat-status]")].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0); return el.scrollWidth > el.clientWidth + 1 || rs.some((r, i) => r.right > innerWidth || (i && r.left < rs[i - 1].right - 1)); });
      if (bad) throw new Error(when + ": the bar's controls are cut or overlap");
      await assertNoOverflow(p); await assertInkOnly(p, when); await assertAllWhite(p, when);
    };
    await p.getByRole("tab", { name: /Chat/ }).click();
    await p.locator('[data-chat-mode="local"]').waitFor();
    await bar.getByRole("radio", { name: "claude" }).waitFor();
    await bar.getByRole("radio", { name: "agy" }).click();
    await p.getByRole("dialog").getByText("Switch to agy?").waitFor();
    await p.getByRole("button", { name: "Cancel" }).click();
    await bar.getByRole("button", { name: "New" }).click();
    await p.getByRole("dialog").getByText("New session?").waitFor();
    await p.getByRole("button", { name: "Cancel" }).click();
    await p.getByRole("dialog").waitFor({ state: "detached" });
    await whole("390 local");
    await p.screenshot({ path: join(out, "phone-fallback-chat.png") });
    // A stream that never opens, without the browser's own network error in the console.
    await p.addInitScript(() => { window.EventSource = class { static CLOSED = 2; readyState = 0; constructor() { setTimeout(() => this.onerror?.(), 50); } close() {} }; });
    await p.reload();
    await bar.locator("[data-chat-status]", { hasText: "Reconnecting" }).waitFor();
    for (const w of [390, 320]) { await p.setViewportSize({ width: w, height: 844 }); await whole(w + " local reconnecting"); }
    await p.context().close();
  });
};

scenes.deckPhone = async () => {
  for (const w of [390, 375, 320]) {
    await step(`Chat pending cards, phone ${w}px: three sit side by side at one card's height after the last message, a swipe snaps to the next with the page and the chat still, zero overflow, white paper, no blue`, async () => {
      const p = await open({ url: baseDeck, viewport: { width: w, height: w === 320 ? 640 : 844 }, colorScheme: "light", isMobile: true, hasTouch: true });
      await p.getByRole("tab", { name: "Chat" }).click();
      const l = await laneIs(p, { ids: "WEB-DIST WEB-GPU WEB-NAME", page: "1 / 3", after: true }, "the lane");
      if (l.lines !== 1 || l.height > l.tallest + 60) throw new Error("the lane stacks its cards: " + JSON.stringify(l));
      if (!/^x mandatory/.test(l.snap)) throw new Error("no scroll snap: " + l.snap);
      if (l.current !== l.order[0]) throw new Error("first in view is " + l.current);
      await p.waitForTimeout(400);
      const still = () => p.evaluate(() => [document.documentElement.scrollLeft, document.documentElement.scrollWidth, document.querySelector("[data-chat-track]").closest("[data-scroll-viewport]").scrollTop, document.querySelector("[data-chat-track]").closest("[data-scroll-viewport]").scrollLeft].join(" "));
      const before = await still();
      for (const i of [1, 2]) {
        await swipe(p, -Math.round(w * 0.6));
        await laneIs(p, { current: l.order[i], page: i + 1 + " / 3" }, "after swipe " + i);
        if ((await still()) !== before) throw new Error("the page or the chat moved with the swipe: " + before + " → " + (await still()));
        await assertNoOverflow(p);
      }
      await swipe(p, Math.round(w * 0.6));
      await laneIs(p, { current: l.order[1], page: "2 / 3" }, "a swipe back");
      await assertLongDecisionGeometry(p, "WEB-GPU", "data-chat-card");
      await assertCardFoot(p);
      await assertSingleLineChrome(p);
      await assertInkOnly(p, w + " chat pending");
      await assertAllWhite(p, w + " chat pending");
      await p.locator('[data-chat-card="' + l.order[1] + '"] [data-snooze-menu]').click();
      await p.locator('[data-chat-card] [role="menu"]').waitFor();
      await p.waitForTimeout(200);
      await assertCardFoot(p);
      await p.keyboard.press("Escape");
      await p.waitForTimeout(250);
      await p.screenshot({ path: join(out, "phone-" + w + "-chat-pending.png") });
      await p.context().close();
    });
  }
};

scenes.deck = async () => {
  const deck = await open({ url: baseDeck, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const card = (t) => deck.locator('[data-chat-card="' + t + '"]');
  await step("Chat pending cards, desktop: only the chat's own project, the pager walks them, zero overflow from 1440 to 1040px, white paper, no blue", async () => {
    const l = await laneIs(deck, { ids: "WEB-DIST WEB-GPU WEB-NAME", page: "1 / 3", after: true }, "the lane");
    if ((await deckInbox(deck)) !== "BETA-ASK WEB-DIST WEB-GPU WEB-NAME") throw new Error("the Inbox lists " + (await deckInbox(deck)));
    if (!(await deck.locator("[data-chat-prev]").isDisabled())) throw new Error("Previous is live on the first card");
    await deck.waitForTimeout(400);
    await deck.screenshot({ path: join(out, "desktop-chat-pending.png") });
    for (const i of [1, 2]) { await deck.locator("[data-chat-next]").click(); await laneIs(deck, { current: l.order[i], page: i + 1 + " / 3" }, "Next " + i); }
    if (!(await deck.locator("[data-chat-next]").isDisabled())) throw new Error("Next is live on the last card");
    for (const w of [1280, 1080, 1040, 1440]) {
      await deck.setViewportSize({ width: w, height: 900 });
      await laneIs(deck, { current: l.order[2], page: "3 / 3" }, "kept at " + w + "px");
      await assertNoOverflow(deck);
      await assertCardFoot(deck);
    }
    await assertInkOnly(deck, "desktop chat pending");
    await assertAllWhite(deck, "desktop chat pending");
    await deck.locator('[data-space="beta"]').click();
    await deck.locator('[data-chat-mode="herdr"][data-orch="t4"]').waitFor();
    await laneIs(deck, { ids: "BETA-ASK", page: null }, "beta's chat");
    await deck.locator('[data-space="alpha"]').click();
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU WEB-NAME", page: "1 / 3" }, "back in alpha");
  });
  await step("Chat pending cards: pressing a card or typing in it is no scroll, a message landing above the cards right after keeps the chat at the bottom", async () => {
    const vp = deck.locator('section[aria-label="Lead chat"] [data-scroll-viewport]');
    const gap = () => vp.evaluate((v) => v.scrollHeight - v.scrollTop - v.clientHeight);
    for (const type of ["pointerdown", "keydown"]) {
      await vp.evaluate((v) => v.scrollTo({ top: v.scrollHeight }));
      await deck.waitForTimeout(1700); // any earlier hand has expired
      // What Safari does when a row lands above the cards: the content grows and the view moves up a few px in the same frame.
      await vp.evaluate((v, type) => {
        v.querySelector("[data-chat-card] button").dispatchEvent(new Event(type, { bubbles: true }));
        const top = v.scrollTop;
        const row = document.createElement("div");
        row.id = "landed";
        row.style.cssText = "height:400px;flex:none";
        v.querySelector("[data-chat-pending]").before(row);
        v.scrollTop = top - 9;
      }, type);
      await deck.waitForTimeout(300);
      const g = await gap();
      await vp.evaluate(() => document.getElementById("landed").remove());
      if (g > 4) throw new Error(type + " on a card let go of the bottom: gap " + g);
    }
  });
  await step("Chat pending cards: Quote fills the composer, Snooze takes the card out of Chat and Inbox, Write your own sends the typed reply", async () => {
    await card("WEB-DIST").locator("[data-cite]").click();
    await valueOf(deck.getByLabel("Ask Lead"), 'Re: "确认构建产物入库方式" (@t7): ');
    await deck.getByLabel("Ask Lead").fill("");
    await card("WEB-GPU").locator("[data-snooze-menu]").click();
    await card("WEB-GPU").locator('[data-snooze="1d"]').click();
    await laneIs(deck, { ids: "WEB-DIST WEB-NAME" }, "after Snooze");
    if ((await deckInbox(deck)) !== "WEB-DIST WEB-NAME") throw new Error("the Inbox after Snooze lists " + (await deckInbox(deck)));
    await deck.evaluate(() => localStorage.removeItem("loomr.snooze"));
    await deck.reload();
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU WEB-NAME" }, "snooze cleared");
    await card("WEB-NAME").locator("[data-reply-open]").click();
    const own = card("WEB-NAME").getByLabel("Reply to WEB-NAME");
    await own.fill("就叫工作台");
    await own.press("Enter");
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU", page: "1 / 2" }, "after a typed reply");
    if ((await deckInbox(deck)) !== "WEB-DIST WEB-GPU") throw new Error("the Inbox after a typed reply lists " + (await deckInbox(deck)));
  });
  await deck.context().close();
};

scenes.deckConfirm = async () => {
  await feed(["reply", "WEB-NAME", "--kind", "decision", "--role", "human", "就叫工作台"], "", deckEnv, execDeck);
  const deck = await open({ url: baseDeck, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const card = (t) => deck.locator('[data-chat-card="' + t + '"]');
  await step("Chat pending cards: nothing is picked at first, a pick sends nothing, Confirm sends the last pick; a confirmed card leaves Chat and Inbox before the reply returns, also when the Inbox is scoped elsewhere; a failed send brings it back; the last one settled by a human decision leaves no trace", async () => {
    // The Chat stays on alpha while the Inbox is scoped to beta: the optimistic hold must still know alpha's threads.
    await deck.evaluate(() => { localStorage.setItem("loomr.repo", "beta"); localStorage.setItem("loomr.chat.repo", "alpha"); });
    await deck.reload();
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU" }, "chat on alpha, Inbox on beta");
    if ((await deckInbox(deck)) !== "BETA-ASK") throw new Error("the Inbox should be scoped to beta, lists " + (await deckInbox(deck)));
    let letGo, reply = "fail";
    const held = new Promise((r) => (letGo = r));
    const posted = [], A = "提交 web/dist/index.html", B = "install.sh 现场构建";
    await deck.route("**/api/reply", async (route) => { posted.push(route.request().postDataJSON().text); if (reply === "fail") return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":false,"step":"send","error":"herdr-core is not running"}' }); await held; return route.continue(); });
    const dist = card("WEB-DIST"), confirm = dist.getByRole("button", { name: "Confirm", exact: true });
    const fill = () => confirm.evaluate((el) => { const c = getComputedStyle(el); return [c.backgroundColor, c.color].join(" on "); });
    await picksAre(dist, null, "a fresh card, its Recommended option included");
    await settle(deck);
    const muted = await fill();
    await dist.locator('[data-recommended="true"]').click();
    await picksAre(dist, A, "after a pick");
    await deck.mouse.move(0, 0);
    await deck.waitForTimeout(300); // the pill's colour transition
    if ((await fill()) === muted) throw new Error("Confirm looks the same open and closed: " + muted);
    await deck.screenshot({ path: join(out, "deck-picked.png") });
    await dist.locator('[data-recommended="true"]').click();
    await picksAre(dist, A, "a second click on the picked option keeps it");
    await deck.keyboard.press("ArrowDown");
    await picksAre(dist, B, "an arrow key moves the pick");
    await deck.keyboard.press("ArrowUp");
    await dist.getByRole("radio", { name: B }).click();
    await picksAre(dist, B, "after switching the pick");
    await deck.waitForTimeout(400);
    if (posted.length) throw new Error("a pick alone sent " + posted.join("|"));
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU" }, "picked, not confirmed");
    await confirm.click();
    await deck.getByText(/Failed send → WEB-DIST/).waitFor();
    if (posted.join("|") !== B) throw new Error("Confirm sent " + posted.join("|") + ", the last pick was " + B);
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU" }, "after a failed send");
    await picksAre(dist, null, "a card back from a failed send");
    reply = "hold";
    await dist.locator('[data-recommended="true"]').click();
    await confirm.click();
    await laneIs(deck, { ids: "WEB-GPU", page: null }, "while the reply is on its way");
    await deck.waitForTimeout(600);
    await laneIs(deck, { ids: "WEB-GPU" }, "still gone while the reply is on its way");
    letGo();
    await deck.getByText(/Delivered → /).waitFor();
    await deck.unroute("**/api/reply");
    if (!deckSends.some(([t, text]) => t === "t7" && text.includes("提交 web/dist/index.html"))) throw new Error("the worker never got the answer: " + JSON.stringify(deckSends));
    await deck.evaluate(() => localStorage.setItem("loomr.repo", ""));
    await deck.reload();
    await laneIs(deck, { ids: "WEB-GPU" }, "after a reload");
    if ((await deckInbox(deck)) !== "BETA-ASK WEB-GPU") throw new Error("the Inbox after the answer lists " + (await deckInbox(deck)));
    // A pick outlives a new state, but never the question it was made for: the same options asked again start unpicked.
    // `arrives` is the state that carries the event itself, so an earlier one still on its way cannot pass for it.
    const arrives = (body) => deck.waitForResponse(async (r) => new URL(r.url()).pathname === "/api/state" && r.status() === 200 && (await r.json()).threads.find((t) => t.thread === "WEB-GPU")?.latest.summary === body);
    await card("WEB-GPU").locator('[data-recommended="true"]').click();
    let next = arrives("still waiting");
    await feed(["reply", "WEB-GPU", "--kind", "progress", "-"], "still waiting", deckEnv, execDeck);
    await next; await deck.waitForTimeout(200);
    await picksAre(card("WEB-GPU"), LONG_OPT_B, "a pick after a new state");
    next = arrives("asked again");
    await feed(["reply", "WEB-GPU", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", LONG_OPT_A, "--option", LONG_OPT_B, "--recommend", LONG_OPT_B, "-"], "asked again", deckEnv, execDeck);
    await next; await deck.waitForTimeout(200);
    await picksAre(card("WEB-GPU"), null, "the question asked again");
    await feed(["reply", "WEB-GPU", "--kind", "decision", "--role", "human", "先不上"], "", deckEnv, execDeck); // only a human settles an approval question
    await card("WEB-GPU").waitFor({ state: "detached", timeout: 8000 });
    if (await deck.locator("[data-chat-pending]").count()) throw new Error("an empty lane is left in the chat");
    if ((await deckInbox(deck)) !== "BETA-ASK") throw new Error("the Inbox after the decision lists " + (await deckInbox(deck)));
    await assertNoOverflow(deck);
    await deck.context().close();
  });
};

// Dismiss: an obsolete card closes for good from either surface, approving nothing and waking nobody. A failed one comes back
// with the reason on it. Phones keep the extra button inside the card, paper and ink only.
scenes.deckDismiss = async () => {
  const card = (p, t) => p.locator('[data-chat-card="' + t + '"]');
  const decided = async (t) => (await readEvents(fileDeck)).filter((e) => e.thread === t && e.kind === "decision" && e.role === "human").map((e) => e.body);
  for (const w of [375, 320]) {
    await step(`Dismiss, phone ${w}px: the button sits whole in every card's footer in Inbox and Chat, zero overflow, paper and ink only`, async () => {
      const p = await open({ url: baseDeck, viewport: { width: w, height: w === 320 ? 640 : 844 }, colorScheme: "light", isMobile: true, hasTouch: true });
      await p.getByRole("tab", { name: /Inbox/ }).click();
      await p.locator('[data-pending-card="WEB-GPU"] [data-dismiss="WEB-GPU"]').waitFor();
      await settle(p);
      await assertNoOverflow(p); await assertCardFoot(p); await assertInkOnly(p, w + " inbox dismiss"); await assertAllWhite(p, w + " inbox dismiss");
      await p.getByRole("tab", { name: "Chat" }).click();
      await laneIs(p, { ids: "WEB-DIST WEB-GPU WEB-NAME" }, w + "px lane");
      await card(p, "WEB-DIST").locator("[data-dismiss]").waitFor();
      await settle(p);
      await assertNoOverflow(p); await assertCardFoot(p); await assertInkOnly(p, w + " chat dismiss"); await assertAllWhite(p, w + " chat dismiss");
      await p.screenshot({ path: join(out, "phone-" + w + "-dismiss.png") });
      await p.context().close();
    });
  }
  const deck = await open({ url: baseDeck, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  await step("Dismiss: a failed one keeps the card in Chat and Inbox with an inline reason; a good one takes it out of both at once, logs a human decision that approves nothing, and sends nothing to any terminal", async () => {
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU WEB-NAME" }, "the lane");
    if ((await deckInbox(deck)) !== "BETA-ASK WEB-DIST WEB-GPU WEB-NAME") throw new Error("the Inbox lists " + (await deckInbox(deck)));
    const gpu = (await (await deck.request.get(baseDeck + "/api/state")).json()).threads.find((t) => t.thread === "WEB-GPU");
    const posted = [];
    let mode = "fail";
    await deck.route("**/api/reply", async (route) => {
      posted.push(route.request().postDataJSON());
      if (mode === "fail") return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":false,"step":"dismiss","error":"feed is locked"}' });
      return route.continue();
    });
    const sendsBefore = deckSends.length;
    await card(deck, "WEB-GPU").locator("[data-dismiss]").click();
    await card(deck, "WEB-GPU").locator("[data-dismiss-error]").getByText("Dismiss failed · feed is locked").waitFor();
    await deck.locator('[data-pending-card="WEB-GPU"] [data-dismiss-error]').waitFor();
    await laneIs(deck, { ids: "WEB-DIST WEB-GPU WEB-NAME" }, "after a failed Dismiss");
    same(posted, [{ thread: "WEB-GPU", dismiss: true, expected_event_id: gpu.blocked_event_id }], "the Dismiss request");
    await assertNoOverflow(deck); await assertCardFoot(deck); await assertInkOnly(deck, "desktop dismiss error");
    await deck.screenshot({ path: join(out, "desktop-dismiss-error.png") });
    mode = "pass";
    await card(deck, "WEB-GPU").locator("[data-dismiss]").click();
    await laneIs(deck, { ids: "WEB-DIST WEB-NAME" }, "after Dismiss in Chat");
    if ((await deckInbox(deck)) !== "BETA-ASK WEB-DIST WEB-NAME") throw new Error("the Inbox after a Chat Dismiss lists " + (await deckInbox(deck)));
    await deck.getByText(/Dismissed → /).waitFor();
    same(await decided("WEB-GPU"), ["dismissed: obsolete"], "the decision in the log");
    await deck.locator('[data-pending-card="WEB-DIST"] [data-dismiss="WEB-DIST"]').click();
    await laneIs(deck, { ids: "WEB-NAME", page: null }, "after Dismiss in the Inbox");
    if ((await deckInbox(deck)) !== "BETA-ASK WEB-NAME") throw new Error("the Inbox after an Inbox Dismiss lists " + (await deckInbox(deck)));
    await deck.unroute("**/api/reply");
    await deck.reload();
    await laneIs(deck, { ids: "WEB-NAME", page: null }, "after a reload");
    if ((await deckInbox(deck)) !== "BETA-ASK WEB-NAME") throw new Error("the Inbox after a reload lists " + (await deckInbox(deck)));
    const ev = (await readEvents(fileDeck)).filter((e) => (e.thread === "WEB-GPU" || e.thread === "WEB-DIST") && e.kind === "decision");
    if (ev.length !== 2 || ev.some((e) => e.approval_of)) throw new Error("a Dismiss recorded an approval: " + JSON.stringify(ev));
    if (deckSends.length !== sendsBefore) throw new Error("a Dismiss woke a terminal: " + JSON.stringify(deckSends.slice(sendsBefore)));
    await assertNoOverflow(deck); await assertInkOnly(deck, "desktop after dismiss");
  });
  await deck.context().close();
};

scenes.cards = async () => {
  const page = await open({ url: baseCards, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const pane = page.locator('section[aria-label="Lead chat"]'), qcard = pane.locator('[data-lead-card="question"][data-live="true"]');
  const calls = [];
  page.on("request", (r) => { const p = new URL(r.url()).pathname; if (/^\/api\/orch\/(card|answer|approve)$/.test(p)) calls.push([r.method(), p, r.postDataJSON?.() ?? null]); });
  await step("Lead question card: a pending ask_question row renders as an interactive card (one question at a time, Recommended, details, own answer), a settled one as question → answer", async () => {
    await page.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await qcard.waitFor();
    if ((await qcard.locator("[data-lead-question]").innerText()).trim() !== CARD_Q.questions[0].text) throw new Error("first question reads " + (await qcard.locator("[data-lead-question]").innerText()));
    const opts = await qcard.locator("[data-lead-option]").evaluateAll((els) => els.map((e) => e.getAttribute("role") + ":" + e.getAttribute("aria-checked") + ":" + e.innerText.replace(/\s+/g, " ").trim()));
    same(opts, ["radio:false:提交产物 Recommended 部署时不再现场构建", "radio:false:只提交源码"], "question 1 options");
    if (!(await qcard.locator(".kick").innerText()).includes("Question 1 of 2")) throw new Error("no 'Question 1 of 2' in " + (await qcard.locator(".kick").innerText()));
    if (!(await qcard.locator("[data-lead-next]").isDisabled())) throw new Error("Next is on before question 1 has an answer");
    if (await qcard.locator("[data-lead-send]").count()) throw new Error("Send shows on question 1 of 2");
    const settled = pane.locator('[data-row="question"][data-state="answered"]');
    if ((await settled.innerText()).replace(/\s+/g, " ").trim() !== "合到哪个分支？ → main") throw new Error("settled question reads " + (await settled.innerText()));
    if (!calls.some(([m, p]) => m === "GET" && p === "/api/orch/card")) throw new Error("the card was never read: " + JSON.stringify(calls));
    await assertNoOverflow(page);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-lead-question-card.png") });
  });
  await step("Lead question card: a single pick goes on, many picks toggle, Back keeps them, Send answer posts /api/orch/answer once and the card turns answered", async () => {
    await qcard.locator('[data-lead-option="0-1"]').click();
    await qcard.locator('[data-lead-question]').getByText(CARD_Q.questions[1].text).waitFor();
    const boxes = await qcard.locator("[data-lead-option]").evaluateAll((els) => els.map((e) => e.getAttribute("role")));
    same(boxes, ["checkbox", "checkbox", "checkbox"], "question 2 is many-choice");
    if (!(await qcard.locator("[data-lead-send]").isDisabled())) throw new Error("Send is on before question 2 has an answer");
    for (const o of ["1-0", "1-2", "1-1", "1-1"]) await qcard.locator('[data-lead-option="' + o + '"]').click();
    same(await qcard.locator("[data-lead-option]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked"))), ["true", "false", "true"], "toggled picks");
    await qcard.locator("[data-lead-back]").click();
    same(await qcard.locator("[data-lead-option]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked"))), ["false", "true"], "question 1 keeps its pick");
    await qcard.locator('[data-lead-dot="1"]').click();
    await qcard.locator("[data-lead-other]").fill("再加一次 lint");
    await assertNoOverflow(page);
    await page.screenshot({ path: join(out, "desktop-lead-question-picked.png") });
    await qcard.locator("[data-lead-send]").click();
    await pane.locator('[data-row="question"][data-state="answered"]').nth(1).waitFor();
    same(cardLog.answers, [["toolu_q", [{ picks: [1] }, { picks: [0, 2], other: "再加一次 lint" }]]], "answer sent to the helper");
    same(calls.filter(([, p]) => p === "/api/orch/answer").map(([m, , b]) => [m, b]), [["POST", { terminal: "t1", request: "toolu_q", answers: [{ picks: [1] }, { picks: [0, 2], other: "再加一次 lint" }] }]], "one POST /api/orch/answer");
    const said = (await pane.locator('[data-row="question"][data-state="answered"]').nth(1).innerText()).replace(/\s+/g, " ");
    if (!said.includes("→ 只提交源码") || !said.includes("→ bun test, harness check")) throw new Error("answered card reads " + said);
    if (await pane.locator('[data-lead-card="question"]').count()) throw new Error("the question card stayed after the answer");
  });
  await step("Lead approval card: a pending perm the helper calls an approval shows its command, a 'changed' outcome stays as a note, Allow once posts /api/orch/approve and the row settles", async () => {
    const acard = pane.locator('[data-lead-card="approval"]');
    await acard.waitFor();
    if ((await acard.locator("[data-lead-command]").innerText()).trim() !== CARD_P.command) throw new Error("command reads " + (await acard.locator("[data-lead-command]").innerText()));
    await assertNoOverflow(page);
    await page.screenshot({ path: join(out, "desktop-lead-approval-card.png") });
    cardLog.says.push({ result: "changed", message: "It changed on screen: another prompt is up." });
    await acard.locator("[data-lead-allow]").click();
    await acard.locator("[data-lead-note]").getByText("It changed on screen: another prompt is up.").waitFor();
    if (cardLog.approves.length) throw new Error("a 'changed' approve moved the log");
    await acard.locator("[data-lead-allow]").click();
    await pane.locator('[data-row="perm"][data-state="resolved"]').waitFor();
    await pane.getByText("产物已重建，准备合并。").waitFor();
    same(cardLog.approves, [["toolu_p", "allow"]], "approve sent to the helper");
    same(calls.filter(([, p]) => p === "/api/orch/approve").map(([, , b]) => b), [{ terminal: "t1", request: "toolu_p", allow: true }, { terminal: "t1", request: "toolu_p", allow: true }], "two POST /api/orch/approve");
    if (await pane.locator("[data-lead-card]").count()) throw new Error("a card is left after the approval");
    const reads = calls.filter(([, p]) => p === "/api/orch/card").length;
    await page.waitForTimeout(2600);
    if (calls.filter(([, p]) => p === "/api/orch/card").length !== reads) throw new Error("the card is still polled while nothing waits");
    await assertNoOverflow(page);
  });
  await page.context().close();
  cardsReset();
  const phone = await open({ url: baseCards, viewport: { width: 320, height: 640 }, colorScheme: "dark", theme: "dark", isMobile: true, hasTouch: true });
  await step("phone 320px: the question and approval cards fit with zero overflow, their buttons whole", async () => {
    await phone.getByRole("tab", { name: /Chat/ }).click();
    const card = phone.locator('section[aria-label="Lead chat"] [data-lead-card="question"][data-live="true"]');
    await card.waitFor();
    const fits = async (sel) => {
      await assertNoOverflow(phone);
      const bad = await phone.locator(sel).evaluate((el) => {
        const r = el.getBoundingClientRect(), out = [];
        if (r.right > innerWidth + 0.5 || r.left < -0.5) out.push("card " + Math.round(r.left) + ".." + Math.round(r.right));
        if (el.scrollWidth > el.clientWidth + 1) out.push("card scrolls " + el.scrollWidth + " > " + el.clientWidth);
        for (const b of el.querySelectorAll("button, input, pre")) { const x = b.getBoundingClientRect(); if (x.width && (x.right > r.right + 0.5 || x.left < r.left - 0.5)) out.push((b.dataset.leadOption ?? b.tagName) + " past the card"); }
        for (const b of el.querySelectorAll(".confirm, .btn-soft")) if (b.getBoundingClientRect().height > 40) out.push("button wrapped: " + b.innerText);
        return out;
      });
      if (bad.length) throw new Error(bad.join("; "));
    };
    await card.locator('[data-lead-option="0-0"]').click();
    await card.locator('[data-lead-option="1-2"]').click();
    same(await card.locator("[data-lead-option]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked"))), ["false", "false", "true"], "phone picks");
    await card.locator("[data-lead-send]").scrollIntoViewIfNeeded();
    await fits('[data-lead-card="question"]');
    await phone.screenshot({ path: join(out, "phone-320-lead-question-card.png") });
    await card.locator("[data-lead-send]").click();
    const acard = phone.locator('[data-lead-card="approval"]');
    await acard.waitFor();
    await acard.locator("[data-lead-deny]").scrollIntoViewIfNeeded();
    await phone.waitForTimeout(300);
    await fits('[data-lead-card="approval"]');
    await phone.screenshot({ path: join(out, "phone-320-lead-approval-card.png") });
    await acard.locator("[data-lead-deny]").click();
    await phone.locator('[data-row="perm"][data-state="resolved"]').waitFor();
    same(cardLog.approves.at(-1), ["toolu_p", "deny"], "Deny on the phone");
    await assertNoOverflow(phone);
  });
  await phone.context().close();
};

// Sends race nothing: a send held on one thread leaves every other thread's box and Enter free, an IME's Enter
// (Safari: keyCode 229) is no send, and a Lead send the feed never echoes turns into a failed bubble with Retry.
scenes.sends = async () => {
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const ime = (loc) => loc.evaluate((el) => {
    const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(e, "keyCode", { get: () => 229 });
    return el.dispatchEvent(e);
  });
  await step("a send held on one thread leaves another thread's reply box and Enter free; the same thread again says it is still sending", async () => {
    let letGo;
    const held = new Promise((r) => (letGo = r)), posted = [], SLOW = "这条先卡在路上";
    await page.route("**/api/reply", async (route) => {
      const { thread, text } = route.request().postDataJSON();
      posted.push([thread, text]);
      if (text === SLOW) await held;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, thread, sent: null }) });
    });
    await page.locator('[data-terminal="t9"]').click();
    const w = page.locator('section[data-worker="t9"]'), composer = w.getByLabel("Message claude-web-ui");
    await composer.fill(SLOW);
    await composer.press("Enter");
    await page.waitForFunction(() => document.body.innerText.includes("Sending → "));
    const [slow] = posted.map(([t]) => t);
    if (!slow) throw new Error("the worker composer posted nothing");
    await page.locator('[data-pending-card="WEB-GPU"] [data-reply-open]').click();
    const other = page.getByLabel("Reply to WEB-GPU"), send = page.locator('[data-pending-card="WEB-GPU"] form.reply button[type="submit"]');
    await other.fill("另一个线程照发");
    if (await send.isDisabled()) throw new Error("WEB-GPU's Send is off while " + slow + " is sending");
    await other.press("Enter");
    await page.getByText(/Delivered → WEB-GPU/).waitFor();
    same(posted, [[slow, SLOW], ["WEB-GPU", "另一个线程照发"]], "posts while " + slow + " is held");
    await composer.fill("同一个线程再发");
    await composer.press("Enter");
    await page.getByText("Still sending the last message → " + slow).waitFor();
    if (posted.length !== 2) throw new Error("a second send to " + slow + " went out while the first was on its way");
    letGo();
    await page.getByText("Delivered → " + slow + " · logged as your reply").waitFor();
    await page.unroute("**/api/reply");
    await page.getByLabel("Back to Chat").click();
    await page.getByLabel("Ask Lead").waitFor();
  });
  await step("Safari IME: an Enter with keyCode 229 neither sends from Ask Lead nor submits a reply box", async () => {
    const ask = page.getByLabel("Ask Lead"), n = sends.length;
    await ask.fill("输入法还在选字");
    await ime(ask);
    await page.waitForTimeout(400);
    if ((await ask.inputValue()) !== "输入法还在选字") throw new Error("Ask Lead sent on an IME Enter: composer holds " + JSON.stringify(await ask.inputValue()));
    if (sends.length !== n) throw new Error("an IME Enter reached the Lead: " + JSON.stringify(sends.slice(n)));
    await ask.fill("");
    await page.locator('[data-pending-card="WEB-DIST"] [data-reply-open]').click();
    const box = page.getByLabel("Reply to WEB-DIST");
    await box.fill("选字中");
    if (await ime(box)) throw new Error("the reply box let an IME Enter through (keydown not cancelled)");
    if ((await box.inputValue()) !== "选字中") throw new Error("the reply box lost its text on an IME Enter");
  });
  await step("a turn's Delta Digest folds into a muted line above the bubble, the raw prefix stays out, a click expands it", async () => {
    const pane = page.locator('section[aria-label="Lead chat"]'), text = "digest check, what is next?";
    let letGo;
    const held = new Promise((r) => (letGo = r));
    await page.route("**/api/orch/send", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, synced: [{ thread: "t1", kind: "shipped", summary: "", sha: "6a8ba32c0ffee" }] }) });
      await held;
    });
    await page.getByLabel("Ask Lead").fill(text);
    await page.getByLabel("Ask Lead").press("Enter");
    const row = pane.locator('[data-row="user"]').filter({ hasText: text }), toggle = row.getByRole("button", { name: "Synced 1 background update" });
    await toggle.waitFor(); // before the echo: from the send's answer
    ORCH_ROWS.t1.push({ id: "u-digest", k: "user", text: "[since last turn: t1 shipped 6a8ba32 · t2 verified abc1234]\n" + text, ts: 90 });
    const two = row.getByRole("button", { name: "Synced 2 background updates" });
    await two.waitFor();
    await row.and(pane.locator(":not([data-pending])")).waitFor();
    same(await row.count(), 1, "bubbles once the prefixed echo lands");
    same(await row.locator("[data-quotable]").innerText(), text, "the bubble text");
    same(await two.getAttribute("aria-expanded"), "false", "collapsed by default");
    same(await row.locator("[data-synced-detail]").count(), 0, "items while collapsed");
    const above = await row.evaluate((r) => r.querySelector("[data-synced]").getBoundingClientRect().bottom <= r.querySelector("[data-quotable]").getBoundingClientRect().top);
    if (!above) throw new Error("the disclosure is not above the bubble");
    await two.click();
    same(await row.locator("[data-synced-detail] li").allInnerTexts(), ["t1 shipped 6a8ba32", "t2 verified abc1234"], "expanded items");
    if ((await pane.innerText()).includes("since last turn")) throw new Error("the raw prefix shows in the chat");
    same(await two.locator("span").evaluate((e) => e.scrollWidth > e.clientWidth), false, "the summary is cut off");
    await assertInkOnly(page, "with the digest open");
    await page.screenshot({ path: join(out, "sends-digest.png") });
    letGo();
    await page.unroute("**/api/orch/send");
  });
  await step("a working Lead: an empty composer offers Stop (hc interrupt, Stopping..., a failure inline), a drafted one only Send; idle shows no Stop; a send the stop dropped goes once more", async () => {
    const pane = page.locator('section[aria-label="Lead chat"]'), ask = page.getByLabel("Ask Lead"), t1 = HC.terminals.find((t) => t.address === "t1");
    const stopBtn = pane.locator("[data-stop]"), both = pane.getByText("Stop & Send"), sendBtn = pane.locator('form button[type="submit"][aria-label="Send"]');
    await ask.fill("");
    same([await stopBtn.count(), await both.count()], [0, 0], "Stop and Stop & Send on an idle Lead");
    t1.status = "working";
    await stopBtn.waitFor({ timeout: 10000 });
    same(await stopBtn.innerText(), "Stop", "the Stop label");
    same([await both.count(), await sendBtn.count()], [0, 0], "Stop & Send and Send beside an empty composer");
    await assertInkOnly(page, "with Stop shown");
    await page.screenshot({ path: join(out, "sends-stop.png") });

    // A stop hc refuses: the reason shows under the composer, Stop comes back, nothing was sent.
    await page.route("**/api/orch/interrupt", (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, terminal: "t1", error: "t1 did not stop" }) }));
    expectStatus = 502;
    await stopBtn.click();
    await pane.locator("[data-composer-note]").getByText("Stop failed · t1 did not stop").waitFor();
    same(await stopBtn.innerText(), "Stop", "Stop after a failed stop");
    await page.unroute("**/api/orch/interrupt");

    const n = interrupts.length, sent = sends.length;
    let letGo;
    const held = new Promise((r) => (letGo = r)), asked = page.waitForRequest((r) => r.url().endsWith("/api/orch/interrupt") && r.method() === "POST");
    await page.route("**/api/orch/interrupt", async (route) => { await held; await route.continue(); });
    await stopBtn.click();
    same((await asked).postDataJSON(), { terminal: "t1" }, "the Stop request");
    await pane.locator("[data-stop]", { hasText: "Stopping…" }).waitFor();
    same(await stopBtn.isDisabled(), true, "Stop while stopping");
    letGo();
    await stopBtn.waitFor({ state: "detached", timeout: 10000 }); // hc stopped it: the Lead reads idle, Send is back
    await page.unroute("**/api/orch/interrupt");
    same(interrupts.slice(n), [["--json", "--timeout", "10", "t1"]], "hc interrupt");
    same(sends.length, sent, "sends after Stop");
    await sendBtn.waitFor();
    if (await pane.locator("[data-composer-note]").count()) throw new Error("the failed stop's note outlived the stop");

    // A draft on a working Lead: only Send, which never stops it.
    t1.status = "working";
    await ask.fill("");
    await stopBtn.waitFor({ timeout: 10000 });
    const queued = "take this instead";
    await ask.fill(queued);
    await sendBtn.waitFor();
    same([await sendBtn.count(), await stopBtn.count(), await both.count()], [1, 0, 0], "buttons beside a draft");
    await assertInkOnly(page, "with a draft on a working Lead");
    await page.screenshot({ path: join(out, "sends-working-draft.png") });

    // Sent but only queued in the agent: the composer clears to Stop. A refused stop resends nothing.
    const k = interrupts.length, before = sends.length, o = hcOrder.length;
    const bubble = pane.locator('[data-row="user"]').filter({ hasText: queued });
    queueNextSend = true;
    const posted = page.waitForResponse((r) => r.url().endsWith("/api/orch/send"));
    await ask.press("Enter");
    same((await posted).request().postDataJSON(), { terminal: "t1", text: queued }, "the plain send request");
    await stopBtn.waitFor();
    same([interrupts.length, await ask.inputValue()], [k, ""], "interrupts and the composer after a plain send");
    await page.route("**/api/orch/interrupt", (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, terminal: "t1", error: "t1 did not stop" }) }));
    expectStatus = 502;
    await stopBtn.click();
    await pane.locator("[data-composer-note]").getByText("Stop failed · t1 did not stop").waitFor();
    await page.unroute("**/api/orch/interrupt");
    same([hcOrder.slice(o), await bubble.and(pane.locator("[data-pending]")).count()], [["send t1"], 1], "hc calls and the pending bubble after a failed stop");

    // The stop drops the queued text; it is sent once more, after the stop.
    await stopBtn.click();
    await pane.getByText("收到：" + queued).waitFor({ timeout: 10000 });
    await bubble.and(pane.locator(":not([data-pending])")).waitFor();
    same(hcOrder.slice(o), ["send t1", "interrupt t1", "send t1"], "hc calls for a stop after a queued send");
    same([sends.slice(before), await bubble.count()], [[["t1", queued]], 1], "deliveries and bubbles");

    // Stop while the send request is still on its way: the stop waits for it, then resends.
    t1.status = "working";
    const late = "and this one too", p = hcOrder.length;
    let release;
    const gate = new Promise((r) => (release = r));
    let first = true;
    await page.route("**/api/orch/send", async (route) => { if (first) { first = false; queueNextSend = true; await gate; } await route.continue(); });
    await ask.fill(late);
    await ask.press("Enter");
    await stopBtn.waitFor({ timeout: 10000 });
    const stopped = page.waitForResponse((r) => r.url().endsWith("/api/orch/interrupt"));
    await stopBtn.click();
    await stopped;
    release();
    await pane.getByText("收到：" + late).waitFor({ timeout: 10000 });
    same(hcOrder.slice(p), ["interrupt t1", "send t1", "send t1"], "hc calls for a stop during a send");
    same(sends.filter(([, x]) => x === late).length, 1, "deliveries");
    await page.unroute("**/api/orch/send");

    // A send the feed already echoed is not sent again.
    t1.status = "working";
    const seen = "already echoed", q = hcOrder.length;
    await ask.fill(seen);
    await ask.press("Enter");
    await pane.getByText("收到：" + seen).waitFor({ timeout: 10000 });
    await stopBtn.click();
    await stopBtn.waitFor({ state: "detached", timeout: 10000 });
    same(hcOrder.slice(q), ["send t1", "interrupt t1"], "hc calls for a stop after an echo");
    same(await both.count(), 0, "Stop & Send anywhere");
  });
  await page.context().close();
  const clocked = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light", before: (p) => p.clock.install() });
  await step("a Lead send the feed never echoes turns failed after PENDING_TTL_MS: Not confirmed, with Retry that delivers it", async () => {
    const pane = clocked.locator('section[aria-label="Lead chat"]'), text = "这条发出去没有回声";
    await clocked.route("**/api/orch/send", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, terminal: route.request().postDataJSON().terminal }) }));
    await clocked.getByLabel("Ask Lead").fill(text);
    // The echo's clock starts once the send is taken, and the poll that follows it comes after: wait for both.
    const taken = clocked.waitForResponse((r) => r.url().includes("/api/orch/send")).then(() => clocked.waitForResponse((r) => r.url().includes("/api/orch/feed")));
    await clocked.keyboard.press("Enter");
    const bubble = pane.locator('[data-row="user"][data-pending="true"]').filter({ hasText: text });
    await bubble.waitFor();
    await taken;
    await clocked.clock.fastForward(PENDING_TTL_MS - 5000);
    await clocked.waitForTimeout(300);
    if (await bubble.locator("[data-send-failed]").count()) throw new Error("failed before PENDING_TTL_MS");
    await clocked.clock.fastForward(10000);
    await bubble.locator("[data-send-failed]").waitFor();
    await bubble.getByText("Not confirmed").waitFor();
    await clocked.unroute("**/api/orch/send");
    await bubble.locator("[data-retry]").click();
    await pane.getByText("收到：" + text).waitFor();
    await pane.locator("[data-send-failed]").waitFor({ state: "detached" });
    if (JSON.stringify(sends.at(-1)) !== JSON.stringify(["t1", text])) throw new Error("Retry sent " + JSON.stringify(sends.at(-1)));
  });
  await clocked.context().close();
};

// The Outline on a feed copy of its own (outlines/<repo>.md live beside it) with a #tmx thread blocked in alpha; its hc logs
// every send, and the idle pull is off so a queued line stays queued.
const outlineDesk = async (name) => {
  const tdir = join(dir, name);
  mkdirSync(tdir);
  const fileT = join(tdir, "loomr.db"), tEnv = { FEED_FILE: fileT }, outlineSends = [];
  const execT = async (cmd) => { if (cmd[0] === "hc" && cmd[1] === "send") outlineSends.push([cmd[2], cmd[3]]); return exec(cmd); };
  copyLog(file, fileT);
  await feed(["post", "--repo", "alpha", "--thread", "tmxsmoke1", "--title", "Outline chip target"], "", tEnv, execT);
  await feed(["dispatch", "tmxsmoke1", "--worker", "chip", "--terminal", "t2qm", "--accept", "x"], "", tEnv, exec);
  await feed(["reply", "tmxsmoke1", "--kind", "blocked", "--blocked-kind", "needs_input", "-"], "Which name?", tEnv, execT);
  setRole(fileT, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
  const srv = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileT }, exec: execT, chat, outlineFlushMs: 0 });
  return { srv, url: "http://127.0.0.1:" + srv.port, outlineSends };
};
// The rows on screen: two spaces per level, "~" before a sent (struck) line.
const outlineRows = (page) => page.locator("[data-outline] [data-node]").evaluateAll((els) => els.map((e) => "  ".repeat(+e.dataset.depth) + (e.dataset.promoted !== undefined ? "~" : "") + e.querySelector("textarea").value));
const outlineApi = (page, path, body) => page.evaluate(([p, b]) => fetch(p, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : undefined).then((r) => r.json()), [path, body]);
const eqRows = async (page, want, what) => {
  const end = Date.now() + 3000;
  let got = await outlineRows(page);
  while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) { await page.waitForTimeout(50); got = await outlineRows(page); }
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": rows " + JSON.stringify(got) + ", want " + JSON.stringify(want));
};
const focusedNode = (page) => page.evaluate(() => document.activeElement?.dataset?.nodeInput ? document.activeElement.value : null);
const savedOutline = async (page) => { await page.locator('[data-save-state="saved"]').waitFor(); };
const left = (page, sel) => page.locator(sel).first().evaluate((el) => Math.round(el.getBoundingClientRect().left));

scenes.outline = async () => {
  const { srv, url, outlineSends } = await outlineDesk("outline-desk");
  const page = await open({ url, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const T = page.locator("[data-outline]"), chatSec = page.locator('section[aria-label="Lead chat"]');
  const rowOf = (text) => T.locator('[data-node]:has(> .otl-body > .otl-grow[data-value="' + text + '"])');
  const input = (text) => rowOf(text).locator("textarea");
  const railTabs = () => page.locator('[role="tablist"]').last().locator('[role="tab"]').evaluateAll((els) => els.map((e) => e.dataset.tab + (e.getAttribute("aria-selected") === "true" ? "*" : "")).join(" "));
  try {
    await step("Outline: a third right-rail tab (Inbox | Threads | Outline) docks the one outline beside the Chat; nothing in the sidebar, no 4th column", async () => {
      await page.getByLabel("Ask Lead").waitFor();
      const r = await outlineApi(page, "/api/outline/save", { repo: "alpha", nodes: [{ id: "old1", text: "An older thought", depth: 0 }, { id: "old2", text: "its detail", depth: 1 }] });
      if (!r.ok || r.repo !== "alpha" || Object.keys(r).sort().join() !== "nodes,ok,repo,rev") throw new Error("seed save " + JSON.stringify(r));
      await page.getByLabel("Ask Lead").fill("a draft the Chat keeps");
      if ((await railTabs()) !== "pending* deliverables outline") throw new Error("rail tabs " + (await railTabs()));
      if (await page.locator('aside[aria-label="Projects and live terminals"] [data-outline-open]').count()) throw new Error("an Outline row in the sidebar");
      await page.locator('[role="tab"][data-tab="outline"]').click();
      await page.locator('[data-outline="rail"]').waitFor();
      await page.locator('[data-cols="3"][data-outline-mode="rail"]').waitFor();
      if ((await railTabs()) !== "pending deliverables outline*") throw new Error("rail tabs " + (await railTabs()));
      await eqRows(page, ["An older thought", "  its detail"], "seeded");
      if (!(await chatSec.isVisible())) throw new Error("the Chat hid behind the docked Outline");
      const xs = [await left(page, "aside[aria-label='Projects and live terminals']"), await left(page, 'section[aria-label="Lead chat"]'), await left(page, '[data-outline="rail"]')];
      if (!(xs[0] < xs[1] && xs[1] < xs[2])) throw new Error("columns at " + xs);
      if ((await page.getByLabel("Ask Lead").inputValue()) !== "a draft the Chat keeps") throw new Error("the Chat lost its draft");
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, "outline-rail-1440.png") });
    });

    await step("Outline: the header's Expand icon moves it into the middle column (720px, the Chat kept mounted behind it, the rail back on Inbox); Dock puts it back in the rail", async () => {
      const btn = T.locator("[data-outline-expand]");
      if ((await btn.getAttribute("aria-label")) !== "Expand to center") throw new Error("button reads " + (await btn.getAttribute("aria-label")));
      await btn.click();
      await page.locator('[data-outline="center"]').waitFor();
      await page.locator('[data-outline-mode="center"]').waitFor();
      if ((await page.locator('[data-outline="rail"]').count()) !== 0) throw new Error("two Outlines at once");
      const w = await T.locator(".otl").evaluate((el) => el.getBoundingClientRect().width);
      if (w > 720.5 || w < 600) throw new Error("reading column " + w + "px");
      if ((await chatSec.count()) !== 1 || (await chatSec.isVisible())) throw new Error("the Chat unmounted or still shows over the expanded Outline");
      if ((await railTabs()) !== "pending* deliverables outline") throw new Error("rail tabs while expanded " + (await railTabs()));
      await page.locator('[data-panel="pending"]').waitFor();
      const dock = T.locator("[data-outline-expand]");
      if ((await dock.getAttribute("aria-label")) !== "Dock in right rail" || (await dock.getAttribute("aria-pressed")) !== "true") throw new Error("expanded button reads " + (await dock.getAttribute("aria-label")));
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, "outline-center-1440.png") });
      await dock.click();
      await page.locator('[data-outline="rail"]').waitFor();
      await chatSec.waitFor({ state: "visible" });
      if ((await page.getByLabel("Ask Lead").inputValue()) !== "a draft the Chat keeps") throw new Error("the Chat lost its draft across expand and dock");
      // The Outline tab of the rail docks an expanded Outline too, and the choice outlives a reload.
      await T.locator("[data-outline-expand]").click();
      await page.locator('[data-outline="center"]').waitFor();
      await page.reload();
      await page.locator('[data-outline="center"]').waitFor();
      await page.locator('[role="tab"][data-tab="outline"]').click();
      await page.locator('[data-outline="rail"]').waitFor();
      await T.locator("[data-outline-expand]").click();
      await page.locator('[data-outline="center"]').waitFor();
    });

    await step("Outline keys: typing, Enter splits at the caret, Tab indents, Shift+Tab outdents, ArrowUp/Down walk the lines; no checkbox, and Cmd+Enter does nothing", async () => {
      await T.locator("[data-append]").click();
      await page.waitForFunction(() => document.activeElement?.dataset?.nodeInput);
      await page.keyboard.type("Plan the release");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Draft notesShip it");
      for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Enter");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "Ship it"], "after the split");
      if ((await focusedNode(page)) !== "Ship it") throw new Error("the caret did not follow the split");
      await page.keyboard.press("Tab");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"], "after Tab");
      await page.keyboard.press("Shift+Tab");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "Ship it"], "after Shift+Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("ArrowUp");
      if ((await focusedNode(page)) !== "Draft notes") throw new Error("ArrowUp went to " + (await focusedNode(page)));
      await page.keyboard.press("ArrowDown");
      if ((await focusedNode(page)) !== "Ship it") throw new Error("ArrowDown went to " + (await focusedNode(page)));
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.waitForTimeout(150);
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"], "after Cmd+Enter");
      if (await T.locator('[role="checkbox"]').count()) throw new Error("a checkbox is left");
      await page.keyboard.type("!");
      await page.keyboard.press("ControlOrMeta+z");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"], "undo");
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it!"], "redo");
      await page.keyboard.press("Backspace");
    });

    await step("Outline: ⌘↑ folds a line (ringed bullet, children gone), ⌘↓ and the hover chevron unfold it", async () => {
      await input("Draft notes").click();
      await page.keyboard.press("ControlOrMeta+ArrowUp");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes"], "folded");
      if ((await rowOf("Draft notes").getAttribute("data-folded")) === null) throw new Error("no folded mark");
      const ring = await rowOf("Draft notes").locator(".otl-bullet span").evaluate((el) => getComputedStyle(el).boxShadow);
      if (!ring || ring === "none") throw new Error("the folded bullet has no ring");
      await page.keyboard.press("ControlOrMeta+ArrowDown");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"], "unfolded");
      if (await rowOf("Plan the release").locator("[data-fold]").count()) throw new Error("a line with no children has a chevron");
      await page.evaluate(() => document.activeElement?.blur());
      await rowOf("Draft notes").hover();
      await rowOf("Draft notes").locator("[data-fold]").click();
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes"], "folded by the chevron");
      if (await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA")) throw new Error("a chevron click took the focus into a line");
      await rowOf("Draft notes").locator("[data-fold]").click();
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"], "unfolded by the chevron");
    });

    await step("Outline saves itself as one tree and survives a reload; ⌘⇧D jumps to it from anywhere, docked or expanded, keys inside", async () => {
      await savedOutline(page);
      const v = await outlineApi(page, "/api/outline?repo=alpha");
      const saved = v.nodes.map((n) => "  ".repeat(n.depth) + n.text);
      if (JSON.stringify(saved) !== JSON.stringify(["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"])) throw new Error("server holds " + JSON.stringify(saved));
      if (Object.keys(v.nodes[0]).sort().join() !== "collapsed,depth,id,promoted,queued,text") throw new Error("node shape " + Object.keys(v.nodes[0]));
      // Docked on Inbox, reloaded: the Outline waits behind its tab until ⌘⇧D.
      await T.locator("[data-outline-expand]").click();
      await page.locator('[role="tab"][data-tab="pending"]').click();
      await page.reload();
      await page.getByLabel("Ask Lead").waitFor();
      if (await T.count()) throw new Error("the Outline opened by itself");
      await page.locator("body").click({ position: { x: 700, y: 400 } });
      await page.keyboard.press("ControlOrMeta+Shift+KeyD");
      await page.locator('[data-outline="rail"]').waitFor();
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes", "  Ship it"], "after reload");
      await page.waitForFunction(() => document.activeElement?.closest?.("[data-outline]") && document.activeElement.dataset.nodeInput);
      await T.locator("[data-outline-expand]").click();
      await page.locator('[data-outline="center"]').waitFor();
      await page.getByLabel("Ask Lead").evaluate((el) => el.focus());
      await page.keyboard.press("ControlOrMeta+Shift+KeyD");
      await page.waitForFunction(() => document.activeElement?.closest?.('[data-outline="center"]') && document.activeElement.dataset.nodeInput);
    });

    await step("Outline: a bullet hoists its line (breadcrumbs Outline › Parent › Node, an editable title, children at depth 0); ⌥← and a crumb go back", async () => {
      await rowOf("Draft notes").locator("[data-bullet]").click();
      await T.locator("[data-hoist]").waitFor();
      let crumbs = (await T.locator("[data-crumbs]").innerText()).replace(/\s+/g, " ").trim();
      if (crumbs !== "Outline › Draft notes") throw new Error("crumbs read " + crumbs);
      if ((await T.locator("[data-hoist-title] textarea").inputValue()) !== "Draft notes") throw new Error("title is not the line");
      await eqRows(page, ["Ship it"], "hoisted rows");
      await T.locator("[data-hoist-title] textarea").press("End");
      await page.keyboard.type(" v2");
      await input("Ship it").click();
      await page.keyboard.press("Alt+ArrowRight");
      await page.waitForFunction(() => document.querySelector("[data-hoist-title] textarea")?.value === "Ship it");
      crumbs = (await T.locator("[data-crumbs]").innerText()).replace(/\s+/g, " ").trim();
      if (crumbs !== "Outline › Draft notes v2 › Ship it") throw new Error("nested crumbs read " + crumbs);
      await page.keyboard.press("Alt+ArrowLeft");
      await page.waitForFunction(() => document.querySelector("[data-hoist-title] textarea")?.value === "Draft notes v2");
      await T.locator('[data-crumb="outline"]').click();
      await T.locator("[data-hoist]").waitFor({ state: "detached" });
      await eqRows(page, ["An older thought", "  its detail", "Plan the release", "Draft notes v2", "  Ship it"], "back from the hoist");
    });

    await step("Outline: a #tmx reference shows its thread's live status from /api/state and opens the thread, docking the expanded Outline", async () => {
      await input("Plan the release").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" see #tmxsmoke1");
      const chip = T.locator('[data-thread-chip="tmxsmoke1"]');
      await chip.waitFor();
      const t = (await outlineApi(page, "/api/state")).threads.find((x) => x.thread === "tmxsmoke1");
      if (!/^BLOCKED/.test(t?.status ?? "")) throw new Error("state says " + t?.status);
      if ((await chip.getAttribute("data-status")) !== "Blocked" || !(await chip.locator(".bang").count())) throw new Error("chip reads " + (await chip.getAttribute("data-status")));
      await savedOutline(page);
      await chip.click();
      const wv = page.locator('section[aria-label="Worker view"]');
      await wv.waitFor();
      await wv.getByText("Outline chip target").first().waitFor();
      if ((await wv.getAttribute("data-worker")) !== "t2qm" || await wv.locator("[data-offline-note]").count() || !(await wv.getByRole("button", { name: "Terminal" }).count())) throw new Error("a chip whose worker is live should open that live worker, not its read-only record");
      await page.locator('[data-outline="rail"]').waitFor();
    });

    await step("Outline: Send to Lead → Queue for idle shows Queued · alpha (and a dot on the Outline tab), one click cancels it", async () => {
      const line = rowOf("Plan the release see #tmxsmoke1");
      await line.hover();
      await line.locator("[data-send-node]").click();
      const panel = page.locator("[data-send-panel]");
      await panel.waitFor();
      if ((await panel.getByLabel("Target workspace").inputValue()) !== "alpha") throw new Error("workspace defaults to " + (await panel.getByLabel("Target workspace").inputValue()));
      if ((await panel.locator("[data-context-count]").innerText()).trim() !== "1 node") throw new Error("count reads " + (await panel.locator("[data-context-count]").innerText()));
      if (await panel.locator("[data-include-parents]").count()) throw new Error("a top-level line offers parent context");
      await panel.locator("[data-queue]").click();
      await panel.waitFor({ state: "detached" });
      const pill = line.locator("[data-queued-pill]");
      await pill.waitFor();
      if (!(await pill.innerText()).includes("Queued · alpha")) throw new Error("pill reads " + (await pill.innerText()));
      await page.locator('[role="tab"][data-tab="outline"] .dot').waitFor();
      const q = (await outlineApi(page, "/api/outline?repo=alpha")).nodes.find((n) => n.text.startsWith("Plan the release"));
      if (q.queued?.repo !== "alpha" || q.promoted) throw new Error("server queue " + JSON.stringify(q));
      await pill.locator("[data-cancel-queue]").click();
      await pill.waitFor({ state: "detached" });
      await page.locator('[role="tab"][data-tab="outline"] .dot').waitFor({ state: "detached" });
      const c = (await outlineApi(page, "/api/outline?repo=alpha")).nodes.find((n) => n.text.startsWith("Plan the release"));
      if (c.queued) throw new Error("cancel left " + JSON.stringify(c.queued));
      if (outlineSends.length) throw new Error("queue sent " + JSON.stringify(outlineSends));
    });

    await step("Outline: Send now hands a line and its sub-items to alpha's Lead (a refused send says No live Lead inline, nothing struck); the server strikes it: folded, Sent · alpha, read-only muted strikethrough, its child too", async () => {
      const from = rowOf("Ship it");
      await from.hover();
      await from.locator("[data-node-menu]").click();
      await from.locator("[data-menu-send]").click();
      let panel = page.locator("[data-send-panel]");
      await panel.waitFor();
      if ((await panel.locator("[data-include-parents]").getAttribute("aria-checked")) !== "true") throw new Error("a nested line does not default to parent context");
      await page.route("**/api/outline/promote", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, error: "no live lead for repo alpha" }) }));
      await panel.locator("[data-send-now]").click();
      await panel.locator("[data-send-error]").getByText("No live Lead for alpha").waitFor();
      await page.unroute("**/api/outline/promote");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      if (await T.locator("[data-promoted]").count()) throw new Error("a refused send struck a line");
      const dn = rowOf("Draft notes v2");
      await dn.hover();
      await dn.locator("[data-send-node]").click();
      panel = page.locator("[data-send-panel]");
      await panel.waitFor();
      if ((await panel.locator("[data-context-count]").innerText()).trim() !== "1 node + 1 sub-item") throw new Error("count reads " + (await panel.locator("[data-context-count]").innerText()));
      await panel.locator("[data-send-now]").click();
      await panel.waitFor({ state: "detached" });
      const pill = dn.locator("[data-sent-pill]");
      await pill.waitFor();
      if (!(await pill.innerText()).includes("Sent · alpha")) throw new Error("pill reads " + (await pill.innerText()));
      await eqRows(page, ["An older thought", "  its detail", "Plan the release see #tmxsmoke1", "~Draft notes v2"], "sent and folded");
      const sent = outlineSends.find(([t, text]) => t === "t1" && text.includes("Draft notes v2"));
      if (!sent || !sent[1].includes("Ship it") || !sent[1].startsWith("<loomr> OUTLINE:")) throw new Error("hc sends " + JSON.stringify(outlineSends));
      // The tombstone: struck, muted, read-only, no Send; it still unfolds to show what went out, its child struck with it.
      const look = await input("Draft notes v2").evaluate((el) => ({ ro: el.readOnly, deco: getComputedStyle(el).textDecorationLine, ink: getComputedStyle(el).color }));
      const live = await input("Plan the release see #tmxsmoke1").evaluate((el) => getComputedStyle(el).color);
      if (!look.ro || !look.deco.includes("line-through") || look.ink === live) throw new Error("tombstone looks " + JSON.stringify(look) + " vs " + live);
      if (await dn.locator("[data-send-node]").count()) throw new Error("a sent line offers Send");
      await input("Draft notes v2").click();
      await page.keyboard.press("End");
      await page.keyboard.type("XYZ");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Tab");
      if ((await input("Draft notes v2").inputValue()) !== "Draft notes v2") throw new Error("a sent line took typing");
      await eqRows(page, ["An older thought", "  its detail", "Plan the release see #tmxsmoke1", "~Draft notes v2"], "keys on a sent line");
      await dn.locator("[data-fold]").click();
      await eqRows(page, ["An older thought", "  its detail", "Plan the release see #tmxsmoke1", "~Draft notes v2", "  ~Ship it"], "a sent line unfolds");
      const sv = (await outlineApi(page, "/api/outline?repo=alpha")).nodes.filter((n) => n.promoted).map((n) => n.text + ":" + n.promoted.repo + ":" + n.promoted.mode);
      if (sv.join() !== "Draft notes v2:alpha:now,Ship it:alpha:now") throw new Error("server strikes " + sv);
      // A second send of the same line is refused by the page and the server alike.
      const again = await outlineApi(page, "/api/outline/promote", { nodeId: (await outlineApi(page, "/api/outline?repo=alpha")).nodes.find((n) => n.text === "Draft notes v2").id, repo: "alpha", mode: "now" });
      if (!again.alreadyPromoted || outlineSends.length !== 1) throw new Error("resend " + JSON.stringify(again) + " sends " + outlineSends.length);
      // A page cannot rewrite or clear a strike: the server restores it on save.
      const forged = (await outlineApi(page, "/api/outline?repo=alpha")).nodes.map((n) => (n.text === "Ship it" ? { ...n, text: "rewritten", promoted: null } : n));
      const back = (await outlineApi(page, "/api/outline/save", { repo: "alpha", nodes: forged })).nodes.find((n) => n.id === forged.find((f) => f.text === "rewritten").id);
      if (back.text !== "Ship it" || !back.promoted) throw new Error("save forged " + JSON.stringify(back));
      await page.screenshot({ path: join(out, "outline-sent-1440.png") });
    });

    await step("Outline: the × beside a Sent pill unmarks that line alone: no strike, writable, Send back; its sent child stays struck, and a hoisted sent title offers the same ×", async () => {
      const dn = rowOf("Draft notes v2");
      const un = dn.locator("[data-sent-mark] [data-unpromote]");
      if ((await un.getAttribute("aria-label")) !== "Unmark sent") throw new Error("unmark reads " + (await un.getAttribute("aria-label")));
      await rowOf("Ship it").locator("[data-bullet]").click();
      await T.locator("[data-hoist-title][data-promoted] [data-unpromote]").waitFor();
      await T.locator('[data-crumb="outline"]').click();
      await T.locator("[data-hoist]").waitFor({ state: "detached" });
      const answer = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/outline/promote");
      await un.click();
      const res = await answer;
      if (res.request().postDataJSON().mode !== "unpromote") throw new Error("unmark posted " + res.request().postData());
      await eqRows(page, ["An older thought", "  its detail", "Plan the release see #tmxsmoke1", "Draft notes v2", "  ~Ship it"], "unmarked, its child still struck");
      if (await dn.locator("[data-sent-pill]").count()) throw new Error("an unmarked line keeps its Sent pill");
      const look = await input("Draft notes v2").evaluate((el) => ({ ro: el.readOnly, deco: getComputedStyle(el).textDecorationLine }));
      if (look.ro || look.deco.includes("line-through")) throw new Error("unmarked line looks " + JSON.stringify(look));
      await page.waitForFunction(() => document.activeElement?.value === "Draft notes v2");
      await page.keyboard.type("!");
      if ((await input("Draft notes v2!").inputValue()) !== "Draft notes v2!") throw new Error("the unmarked line took no typing");
      await page.keyboard.press("Backspace");
      await savedOutline(page);
      await dn.hover();
      if (!(await dn.locator("[data-send-node]").count())) throw new Error("an unmarked line offers no Send");
      const sv = (await outlineApi(page, "/api/outline?repo=alpha")).nodes.map((n) => n.text + ":" + (n.promoted ? n.promoted.repo : "-"));
      if (sv.join() !== "An older thought:-,its detail:-,Plan the release see #tmxsmoke1:-,Draft notes v2:-,Ship it:alpha") throw new Error("server marks " + sv);
      if (outlineSends.length !== 1) throw new Error("unmark sent " + JSON.stringify(outlineSends));
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, "outline-unmark-1440.png") });
    });

    await step("Outline: a sent line can still be deleted (menu Delete), and the deletion is saved", async () => {
      const kid = rowOf("Ship it");
      await kid.hover();
      await kid.locator("[data-node-menu]").click();
      await kid.locator("[data-menu-delete]").click();
      await eqRows(page, ["An older thought", "  its detail", "Plan the release see #tmxsmoke1", "Draft notes v2"], "after delete");
      await savedOutline(page);
      const texts = (await outlineApi(page, "/api/outline?repo=alpha")).nodes.map((n) => n.text);
      if (texts.includes("Ship it")) throw new Error("server still holds the deleted line");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator('[data-outline="rail"]').waitFor();
      await assertNoOverflow(page);
      await T.locator("[data-outline-expand]").click();
      await page.locator('[data-outline="center"]').waitFor();
      await assertNoOverflow(page);
    });

    await step("Outline: one per workspace: scoping to beta opens beta's own (its pill reads beta, nothing of alpha's); a line written there and the switch back land in beta alone, alpha's comes back untouched, and Send defaults to the open workspace", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const alphaRows = ["An older thought", "  its detail", "Plan the release see #tmxsmoke1", "Draft notes v2"], rail = page.locator("aside[aria-label='Projects and live terminals']");
      const pillOf = () => T.locator("[data-outline-repo]").getAttribute("data-outline-repo", { timeout: 3000 }).catch(() => null);
      if ((await pillOf()) !== "alpha") throw new Error("the Outline names " + (await pillOf()) + ", " + (await T.count()) + " Outlines, mode " + (await T.getAttribute("data-outline").catch(() => "?")));
      await rail.locator('[data-space="beta"]').click();
      await T.locator('[data-outline-repo="beta"]').waitFor();
      await eqRows(page, [""], "beta's outline (one blank line to write in)");
      await T.locator("[data-append]").click();
      await page.waitForFunction(() => document.activeElement?.dataset?.nodeInput !== undefined);
      await page.keyboard.type("Beta only");
      await rail.locator('[data-space="alpha"]').click(); // well inside the save debounce
      await T.locator('[data-outline-repo="alpha"]').waitFor();
      await eqRows(page, alphaRows, "alpha after a trip to beta");
      const texts = async (repo) => (await outlineApi(page, "/api/outline?repo=" + repo)).nodes.map((n) => n.text);
      const end = Date.now() + 3000;
      while (!(await texts("beta")).includes("Beta only") && Date.now() < end) await page.waitForTimeout(50);
      if (JSON.stringify(await texts("beta")) !== '["Beta only"]') throw new Error("beta holds " + JSON.stringify(await texts("beta")));
      if ((await texts("alpha")).includes("Beta only")) throw new Error("beta's line leaked into alpha");
      await rail.locator('[data-space="beta"]').click();
      await T.locator('[data-outline-repo="beta"]').waitFor();
      await eqRows(page, ["Beta only"], "beta again");
      const row = rowOf("Beta only");
      await row.hover();
      await row.locator("[data-send-node]").click();
      const panel = page.locator("[data-send-panel]");
      await panel.waitFor();
      if ((await panel.getByLabel("Target workspace").inputValue()) !== "beta") throw new Error("beta's Send defaults to " + (await panel.getByLabel("Target workspace").inputValue()));
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, "outline-beta-1440.png") });
      await rail.locator('[data-space="*"]').click();
      // All Workspaces: the Outline is the Chat's project's.
      const chatRepo = await page.evaluate(() => localStorage.getItem("loomr.chat.repo"));
      if (!["alpha", "beta"].includes(chatRepo)) throw new Error("the Chat is on " + chatRepo);
      await T.locator('[data-outline-repo="' + chatRepo + '"]').waitFor();
      await eqRows(page, chatRepo === "alpha" ? alphaRows : ["Beta only"], chatRepo + " under All Workspaces");
      if (outlineSends.length !== 1) throw new Error("switching sent " + JSON.stringify(outlineSends));
    });
  } finally {
    await page.context().close();
    srv.stop(true);
  }
};

scenes.outlinePhone = async () => {
  // The phone Chat keeps its half-written message across a trip to the Outline (its view stays mounted, hidden).
  const { srv, url, outlineSends } = await outlineDesk("outline-phone");
  const page = await open({ url, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "light" });
  const T = page.locator("[data-outline]");
  const rowOf = (text) => T.locator('[data-node]:has(> .otl-body > .otl-grow[data-value="' + text + '"])');
  try {
    await step("phone Outline: the dock's round Outline key right of Chat | Inbox | Threads, in the thumb's half of the screen; it opens a browse view with Back and no keyboard", async () => {
      await page.getByRole("tab", { name: /Chat/ }).click();
      await page.getByLabel("Ask Lead").fill("a phone draft");
      const btn = page.locator("[data-outline-open]");
      await btn.waitFor();
      if ((await btn.getAttribute("aria-label")) !== "Outline") throw new Error("button named " + (await btn.getAttribute("aria-label")));
      const prev = await btn.evaluate((el) => el.previousElementSibling?.getAttribute("role"));
      if (prev !== "tablist") throw new Error("beside " + prev);
      const tabs = await page.getByRole("tablist").first().locator('[role="tab"]').evaluateAll((els) => els.map((e) => e.dataset.tab).join(" "));
      if (tabs !== "chat pending deliverables") throw new Error("phone tabs " + tabs);
      const [b, tl] = await Promise.all([btn.boundingBox(), page.getByRole("tablist").first().boundingBox()]);
      if (b.width < 40 || b.height < 40) throw new Error("button " + b.width + "x" + b.height);
      if (b.x < tl.x + tl.width) throw new Error("the button overlaps the tabs");
      if (b.y < 844 / 2) throw new Error("the Outline key sits in the top half at y " + b.y);
      await assertNoOverflow(page);
      await btn.tap();
      await page.locator('[data-outline="phone"]').waitFor();
      await T.locator("[data-outline-back]").waitFor();
      if (await T.locator("[data-outline-expand]").count()) throw new Error("the phone offers Expand");
      await T.locator("[data-outline-root] textarea").first().waitFor();
      await page.waitForTimeout(200);
      if (await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA")) throw new Error("the keyboard opened on entry");
      if (await T.locator("[data-outline-toolbar]").count()) throw new Error("the toolbar shows while browsing");
    });
    await step("phone Outline: a tap on the blank end writes; the toolbar (Outdent, Indent, New item, Up, Down, Send to Lead, Undo, Focus; ≥40px) indents and undoes without taking focus", async () => {
      await T.locator("[data-append]").tap();
      await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
      await page.keyboard.type("Groceries");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Milk");
      const bar = T.locator("[data-outline-toolbar]");
      await bar.waitFor();
      const sizes = await bar.locator("button").evaluateAll((els) => els.map((e) => [e.getAttribute("aria-label"), Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)]));
      const labels = sizes.map((s) => s[0]).join("|");
      if (labels !== "Outdent|Indent|New item|Move up|Move down|Send to Lead|Undo|Focus") throw new Error("toolbar " + labels);
      if (sizes.some(([, w, h]) => w < 40 || h < 40)) throw new Error("small targets " + JSON.stringify(sizes));
      await bar.getByLabel("Indent").tap();
      if ((await page.evaluate(() => document.activeElement?.value)) !== "Milk") throw new Error("a toolbar tap took the focus");
      await eqRows(page, ["Groceries", "  Milk"], "after Indent");
      await bar.getByLabel("Undo").tap();
      await eqRows(page, ["Groceries", "Milk"], "after Undo");
      await bar.getByLabel("Indent").tap();
      await eqRows(page, ["Groceries", "  Milk"], "indented again");
      await rowOf("Groceries").locator("textarea").tap();
      await page.waitForFunction(() => document.activeElement?.value === "Groceries");
      await bar.getByLabel("Focus").tap();
      await T.locator("[data-hoist]").waitFor();
      if ((await T.locator("[data-crumbs]").innerText()).replace(/\s+/g, " ").trim() !== "Outline › Groceries") throw new Error("phone crumbs");
      await T.locator('[data-crumb="outline"]').tap();
      await T.locator("[data-hoist]").waitFor({ state: "detached" });
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, "outline-phone-390.png") });
    });
    await step("phone Outline: every unsent row ends in a ≥40px Send, one tap to the bottom sheet, no keyboard", async () => {
      await page.evaluate(() => document.activeElement?.blur());
      await T.locator("[data-outline-toolbar]").waitFor({ state: "detached" });
      const rows = await T.locator("[data-node]").count(), sends = T.locator("[data-node] [data-send-node]");
      if ((await sends.count()) !== rows) throw new Error((await sends.count()) + " Send buttons on " + rows + " rows");
      const sizes = await sends.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height, r.right]; }));
      if (sizes.some(([w, h, right]) => w < 40 || h < 40 || right > 390)) throw new Error("targets " + JSON.stringify(sizes));
      await rowOf("Milk").locator("[data-send-node]").tap();
      const panel = page.locator("[data-send-panel]");
      await panel.waitFor();
      if (await focusedNode(page) !== null) throw new Error("the row's Send opened the keyboard");
      await page.screenshot({ path: join(out, "outline-phone-send-390.png") });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
    });
    await step("phone Outline: a soft Return (beforeinput insertLineBreak, a bare newline from the IME, Shift held by auto-capitals) and New item split the line; Indent and Outdent keep the focus", async () => {
      const bar = T.locator("[data-outline-toolbar]"), focused = async (want, what) => { if ((await focusedNode(page)) !== want) throw new Error(what + ": focus on " + JSON.stringify(await focusedNode(page))); };
      await rowOf("Milk").locator("textarea").tap();
      await page.keyboard.press("End");
      // insertLineBreak with no Enter keydown, as a soft keyboard sends it.
      const cdp = onWebkit ? null : await page.context().newCDPSession(page);
      const softReturn = () => cdp ? cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Process", windowsVirtualKeyCode: 229, commands: ["insertNewline"] }) : page.keyboard.press("Shift+Enter");
      await softReturn();
      await eqRows(page, ["Groceries", "  Milk", "  "], "after insertLineBreak");
      await focused("", "after insertLineBreak");
      await page.keyboard.type("Eggs");
      // The newline already in the text, as an IME commit leaves it.
      await page.evaluate(() => {
        const el = document.activeElement;
        el.value += "\n";
        el.setSelectionRange(el.value.length, el.value.length);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "\n" }));
      });
      await eqRows(page, ["Groceries", "  Milk", "  Eggs", "  "], "after an inserted newline");
      await page.keyboard.type("Tea");
      await page.keyboard.press("Shift+Enter");
      await eqRows(page, ["Groceries", "  Milk", "  Eggs", "  Tea", "  "], "after Shift+Return");
      await page.keyboard.type("Jam");
      await bar.getByLabel("New item").tap();
      await eqRows(page, ["Groceries", "  Milk", "  Eggs", "  Tea", "  Jam", "  "], "after New item");
      await focused("", "after New item");
      await bar.getByLabel("Outdent").tap();
      await eqRows(page, ["Groceries", "  Milk", "  Eggs", "  Tea", "  Jam", ""], "after Outdent");
      await bar.getByLabel("Indent").tap();
      await eqRows(page, ["Groceries", "  Milk", "  Eggs", "  Tea", "  Jam", "  "], "after Indent");
      await focused("", "after Outdent and Indent");
    });
    await step("phone Outline: the toolbar rides above the soft keyboard as the layout viewport shrinks, and settles back", async () => {
      const bar = T.locator("[data-outline-toolbar]");
      const bottom = () => bar.evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
      const rest = await bottom(), full = page.viewportSize();
      await page.setViewportSize({ width: full.width, height: 500 });
      await page.waitForFunction(() => Math.round(document.querySelector("[data-outline-toolbar]").getBoundingClientRect().bottom) === 500);
      await page.waitForFunction(() => document.activeElement.getBoundingClientRect().bottom <= document.querySelector("[data-outline-toolbar]").getBoundingClientRect().top);
      await page.screenshot({ path: join(out, "outline-phone-keyboard-390.png") });
      await page.setViewportSize(full);
      await page.waitForFunction((y) => Math.round(document.querySelector("[data-outline-toolbar]").getBoundingClientRect().bottom) === y, rest);
    });
    await step("phone Outline: Send to Lead from the toolbar is a bottom sheet; Queue for idle shows Queued · alpha; Back returns to the tabs with the Chat's draft intact", async () => {
      await rowOf("Groceries").locator("textarea").tap();
      await T.locator("[data-outline-toolbar]").getByLabel("Send to Lead").tap();
      await page.locator("[data-send-panel]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-send-panel]").waitFor({ state: "detached" });
      if ((await focusedNode(page)) !== "Groceries") throw new Error("closing the sheet lost the line: " + (await focusedNode(page)));
      await T.locator("[data-outline-toolbar]").getByLabel("Send to Lead").tap();
      const panel = page.locator("[data-send-panel]");
      await panel.waitFor();
      const box = await panel.boundingBox();
      if (Math.round(box.y + box.height) < 840 || box.width < 380) throw new Error("not a bottom sheet: " + JSON.stringify(box));
      if ((await panel.locator("[data-context-count]").innerText()).trim() !== "1 node + 4 sub-items") throw new Error("count reads " + (await panel.locator("[data-context-count]").innerText()));
      await panel.locator("[data-queue]").tap();
      await panel.waitFor({ state: "detached" });
      await rowOf("Groceries").locator("[data-queued-pill]").getByText("Queued · alpha").waitFor();
      if (outlineSends.length) throw new Error("queue sent " + JSON.stringify(outlineSends));
      await savedOutline(page);
      await T.locator("[data-outline-back]").tap();
      await T.waitFor({ state: "detached" });
      await page.getByRole("tablist").first().waitFor();
      await page.locator("[data-outline-open] .dot").waitFor();
      if ((await page.getByLabel("Ask Lead").inputValue()) !== "a phone draft") throw new Error("the phone Chat lost its draft behind the Outline");
    });
    await step("phone Outline: one per workspace: beta from the drawer opens beta's own (its pill reads beta, empty); a line written there stays in beta, and alpha's comes back whole", async () => {
      const texts = async (repo) => (await outlineApi(page, "/api/outline?repo=" + repo)).nodes.map((n) => n.text);
      const pick = async (repo) => {
        await page.getByLabel("Open workspaces").tap();
        const box = page.getByRole("dialog");
        await box.locator('[data-space="' + repo + '"]').tap();
        await page.keyboard.press("Escape");
        await box.waitFor({ state: "detached" });
      };
      const alpha = await texts("alpha");
      await page.locator("[data-outline-open]").tap();
      const rows = await outlineRows(page);
      await T.locator('[data-outline-repo="alpha"]').waitFor();
      await T.locator("[data-outline-back]").tap();
      await T.waitFor({ state: "detached" });
      await pick("beta");
      await page.locator("[data-outline-open]").tap();
      await T.locator('[data-outline-repo="beta"]').waitFor();
      await eqRows(page, [""], "beta's outline (one blank line to write in)");
      await assertNoOverflow(page);
      await T.locator("[data-append]").tap();
      await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
      await page.keyboard.type("Phone beta");
      await T.locator("[data-outline-back]").tap();
      await T.waitFor({ state: "detached" });
      await pick("alpha");
      await page.locator("[data-outline-open]").tap();
      await T.locator('[data-outline-repo="alpha"]').waitFor();
      await eqRows(page, rows, "alpha after a trip to beta");
      const end = Date.now() + 3000;
      while (!(await texts("beta")).includes("Phone beta") && Date.now() < end) await page.waitForTimeout(50);
      if (JSON.stringify(await texts("beta")) !== '["Phone beta"]') throw new Error("beta holds " + JSON.stringify(await texts("beta")));
      if (JSON.stringify(await texts("alpha")) !== JSON.stringify(alpha)) throw new Error("alpha changed: " + JSON.stringify(await texts("alpha")));
      if (outlineSends.length) throw new Error("switching sent " + JSON.stringify(outlineSends));
    });
  } finally {
    await page.context().close();
    srv.stop(true);
  }
};

scenes.copy = async () => {
  // Two fences, one with what a sloppy copy would lose: indentation, a blank line, shell and HTML metacharacters.
  const SNIPPET = 'if [ -n "$A" ]; then\n  echo "<b> & </b>"\n\nfi';
  // Over 1 KB, so the card shows a preview and renders the whole Markdown on Show more.
  await feed(["reply", "WEB-UI", "--kind", "progress", "-"], "Run this:\n\n```sh\n" + SNIPPET + "\n```\n\n" + "Then report back. ".repeat(80), worker("t9"));
  // The clipboard is a stub in the page, so both engines record the exact text and can be made to refuse.
  const clip = (p) => p.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { if (window.__deny) throw new Error("denied"); window.__copied = t; } } }));
  // The tick lasts 1.5s, less than a loaded run's round-trips can take: the page itself records each change of the
  // button's state, when it came and which face showed, and the checks read that record.
  const press = async (btn) => {
    await btn.evaluate((b) => {
      const shown = (c) => getComputedStyle(b.querySelector(c)).display !== "none", flips = [];
      const next = (i) => new Promise((done, fail) => {
        const seen = () => { if (flips[i]) done(flips[i]); };
        new MutationObserver(seen).observe(b, { attributes: true, attributeFilter: ["data-copied"] });
        setTimeout(() => fail(new Error("no state change " + (i + 1))), 10_000);
      });
      new MutationObserver(() => flips.push({ at: performance.now(), state: b.dataset.copied ?? null, ok: shown(".copy-ok"), no: shown(".copy-no"), idle: shown(".copy-idle") }))
        .observe(b, { attributes: true, attributeFilter: ["data-copied"] });
      b.__on = next(0);
      b.__off = next(1);
      b.__off.catch(() => {});
    });
    await btn.click();
    return btn.evaluate((b) => b.__on);
  };
  const copies = async (p, btn, want) => {
    await p.evaluate(() => { window.__copied = null; });
    const on = await press(btn);
    same(await p.evaluate(() => window.__copied), want, "clipboard");
    same([on.state, on.ok, on.idle], ["true", true, false], "the tick");
    return on;
  };
  const reverts = async (btn, on) => {
    const off = await btn.evaluate((b) => b.__off);
    if (off.at - on.at < 1400) throw new Error("the tick left too soon: " + Math.round(off.at - on.at) + "ms");
    same([off.state, off.idle, off.ok], [null, true, false], "the idle face");
  };
  const opacity = (btn) => btn.evaluate((b) => getComputedStyle(b).opacity);
  const until = async (read, want, what) => { const end = Date.now() + 3000; let got = await read(); while (got !== want && Date.now() < end) { await new Promise((r) => setTimeout(r, 50)); got = await read(); } same(got, want, what); };
  // The tap area: points 19px either side of the face's centre still land on the button.
  const tappable = async (btn) => {
    await btn.scrollIntoViewIfNeeded();
    same(await btn.evaluate((b) => { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [[-19, 0], [19, 0], [0, -19], [0, 19]].every(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.closest("button") === b); }), true, "40px tap area");
  };

  for (const [name, opts] of [["desktop", { viewport: { width: 1440, height: 900 }, colorScheme: "light" }], ["phone", { viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true }]]) {
    const phone = name === "phone";
    const page = await open({ ...opts, before: clip });
    if (phone) await page.locator('[role="tab"][data-tab="chat"]').click();
    const chatCode = page.locator('section[aria-label="Lead chat"] .code-box').first();
    await step(name + " Copy: a chat code block copies exactly its code, ticks for ~1.5s, then returns", async () => {
      await chatCode.locator("pre").waitFor();
      const btn = chatCode.getByRole("button", { name: "Copy code" });
      if (phone) { if (!(Number(await opacity(btn)) > 0)) throw new Error("hidden on touch"); await tappable(btn); }
      else { await page.mouse.move(0, 0); await until(() => opacity(btn), "0", "hidden at rest"); await chatCode.hover(); await until(() => opacity(btn), "1", "revealed on hover"); }
      const on = await copies(page, btn, "loomr brief --repo alpha");
      await page.screenshot({ path: join(out, name + "-copy-chat.png") });
      await reverts(btn, on);
      await assertNoOverflow(page);
    });
    await step(name + " Copy: a refusing clipboard shows a cross, with no error", async () => {
      const btn = chatCode.getByRole("button", { name: "Copy code" });
      await page.evaluate(() => { window.__deny = true; });
      const on = await press(btn);
      same([on.state, on.no, on.idle], ["failed", true, false], "the cross");
      await page.evaluate(() => { window.__deny = false; });
    });
    await step(name + " Copy: a thread body's block keeps every character; its evidence command copies without the prompt", async () => {
      await page.locator('[role="tab"][data-tab="deliverables"]').first().click();
      const card = page.locator('[data-stream-card="WEB-UI"]');
      await card.getByRole("button", { name: /^Show more/ }).first().click();
      const code = card.locator(".code-box").first();
      await code.scrollIntoViewIfNeeded();
      await copies(page, code.getByRole("button", { name: "Copy code" }), SNIPPET);
      await card.locator("[data-history-toggle]").click();
      const cmd = card.locator("[data-evidence] [data-cmd]").first();
      await cmd.scrollIntoViewIfNeeded();
      if (phone) await tappable(cmd.getByRole("button", { name: "Copy command" }));
      else await cmd.hover();
      await copies(page, cmd.getByRole("button", { name: "Copy command" }), "bun run build");
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, name + "-copy-thread.png") });
    });
    await page.context().close();

    cardsReset();
    cardLog.card = { kind: "approval", request: "toolu_p", title: CARD_P.title, command: CARD_P.command, tool: "Bash" };
    cardLog.rows = [...cardsBase(), { id: "cp0", k: "perm", ts: 4, text: CARD_P.title, perm: { ...CARD_P, toolUseId: "toolu_p0", state: "resolved" } }, { id: "cp1", k: "perm", ts: 5, text: CARD_P.title, perm: { ...CARD_P } }];
    const chatPage = await open({ ...opts, url: baseCards, before: clip });
    if (phone) await chatPage.locator('[role="tab"][data-tab="chat"]').click();
    await step(name + " Copy: the Lead's approval command and a settled tool line copy the raw command", async () => {
      const card = chatPage.locator('[data-lead-card="approval"]');
      await copies(chatPage, card.getByRole("button", { name: "Copy command" }), CARD_P.command);
      const line = chatPage.locator('[data-row="perm"]').first();
      await line.hover();
      await copies(chatPage, line.getByRole("button", { name: "Copy command" }), CARD_P.command);
      await assertNoOverflow(chatPage);
      await chatPage.screenshot({ path: join(out, name + "-copy-command.png") });
    });
    await chatPage.context().close();
  }
};

scenes.slash = async () => {
  for (const [name, opts] of [["desktop", { viewport: { width: 1440, height: 900 }, colorScheme: "light" }], ["phone", { viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true }]]) {
    const phone = name === "phone";
    const page = await open(opts);
    if (phone) await page.locator('[role="tab"][data-tab="chat"]').click();
    const chatPane = page.locator('section[aria-label="Lead chat"][data-chat-mode="herdr"]');
    const box = chatPane.locator("[data-composer]"), menu = page.locator("[data-slash-menu]"), first = menu.locator("[data-slash-item]").first();
    const press = (loc) => (phone ? loc.tap() : loc.click());
    const type = async (text) => { await box.fill(""); await box.pressSequentially(text); await menu.waitFor(); };
    const focused = async () => { if (!(await box.evaluate((el) => el === document.activeElement))) throw new Error("composer lost focus"); };
    await step(name + " slash: / opens the list over the composer with 44px rows, no overflow", async () => {
      await press(box);
      await type("/");
      const rows = await menu.locator("[data-slash-item]").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
      if (rows.length !== 8 || rows.some((h) => h < 44)) throw new Error("rows " + rows.join(", "));
      const [m, c] = [await menu.boundingBox(), await box.boundingBox()];
      if (m.y + m.height > c.y || m.y < 0) throw new Error("menu not above the composer: " + JSON.stringify([m, c]));
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, name + "-slash.png") });
    });
    await step(name + " slash: /iyow filters to the initials match; Enter completes it without sending", async () => {
      const before = sends.length;
      await type("/iyow");
      if ((await first.getAttribute("data-slash-item")) !== "in-your-own-words") throw new Error("first is " + (await first.getAttribute("data-slash-item")));
      await box.press("Enter");
      await valueOf(box, "/in-your-own-words ");
      await menu.waitFor({ state: "detached" });
      await box.pressSequentially("x");
      await valueOf(box, "/in-your-own-words x");
      await focused();
      if (sends.length !== before) throw new Error("Enter sent the message");
    });
    await step(name + " slash: a " + (phone ? "tap" : "click") + " on /ref's row inserts it and keeps the composer focused", async () => {
      await type("/ref");
      await press(menu.locator('[data-slash-item="reframe"]'));
      await valueOf(box, "/reframe ");
      await focused();
    });
    await step(name + " slash: arrows move, Tab picks, Escape closes until the text changes", async () => {
      await type("/");
      await box.press("ArrowDown");
      const second = menu.locator("[data-slash-item]").nth(1), want = await second.getAttribute("data-slash-item");
      await menu.locator('[data-slash-item="' + want + '"][aria-selected="true"]').waitFor();
      await box.press("Tab");
      await valueOf(box, "/" + want + " ");
      await type("/db");
      await box.press("Escape");
      await menu.waitFor({ state: "detached" });
      await valueOf(box, "/db");
      await box.press("Backspace");
      await menu.waitFor();
      await box.press("Escape");
      await menu.waitFor({ state: "detached" });
      await type("/d"); // the same text typed anew is not dismissed
    });
    await page.context().close();
  }
};

scenes.prompts = async () => {
  const library = () => readPrompts(file);
  const SIMPLER = "Could this be simpler?\nShow me the smallest change that still works.", GO = "Looks good, go ahead.";
  for (const [name, opts] of [["desktop", { viewport: { width: 1440, height: 900 }, colorScheme: "light" }], ["phone", { viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true }]]) {
    const phone = name === "phone";
    writePrompts(file, []);
    const page = await open(opts);
    if (phone) await page.locator('[role="tab"][data-tab="chat"]').click();
    const chatPane = page.locator('section[aria-label="Lead chat"][data-chat-mode="herdr"]');
    const box = chatPane.locator("[data-composer]"), strip = chatPane.locator("[data-pinned-prompts]"), pill = (id) => strip.locator('[data-pinned-prompt="' + id + '"]');
    const opener = chatPane.getByRole("button", { name: "Prompts", exact: true }), manager = page.getByRole("dialog", { name: "Prompts" }), form = manager.locator("[data-prompt-form]");
    const row = (id) => manager.locator('[data-prompt="' + id + '"]');
    const press = (loc) => (phone ? loc.tap() : loc.click());
    const on = (toggle, want) => form.locator('[data-prompt-toggle="' + toggle + '"][aria-checked="' + want + '"]').waitFor();
    const focused = async () => { if (!(await box.evaluate((el) => el === document.activeElement))) throw new Error("the composer is not focused"); };
    const inside = async (w) => {
      await assertNoOverflow(page);
      const m = await manager.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: innerHeight, wide: [...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right > r.right + 1).length }; });
      if (m.left < 0 || m.right > w || m.top < 0 || m.bottom > m.h || m.wide) throw new Error("the manager does not fit " + w + "px: " + JSON.stringify(m));
    };

    await step(name + " prompts: no strip without a pinned prompt; the toolbar button opens the manager, a new prompt gets its slug from its label, and its pill shows over the composer", async () => {
      await box.waitFor();
      const bare = (await box.boundingBox()).y;
      if (await strip.count()) throw new Error("a strip with nothing pinned");
      await press(opener);
      await manager.locator("[data-prompts-empty]").waitFor();
      await press(manager.locator("[data-prompt-new]"));
      await form.getByLabel("Label").fill("Could be simpler?");
      await valueOf(form.getByLabel("Slug"), "could-be-simpler");
      await form.getByLabel("Prompt", { exact: true }).fill(SIMPLER);
      await on("pin", true); await on("autoSend", false);
      await inside(opts.viewport.width);
      await assertInkOnly(page, "the prompt form");
      await page.screenshot({ path: join(out, name + "-prompt-form.png") });
      await press(form.locator("[data-prompt-save]"));
      await row("could-be-simpler").getByText("Could be simpler?").waitFor();
      same(library(), [{ id: "could-be-simpler", label: "Could be simpler?", text: SIMPLER, pin: true, autoSend: false }], "the library");
      await press(manager.locator("[data-prompt-new]"));
      await form.getByLabel("Label").fill("就这么做");
      await form.getByLabel("Slug").fill("Go Ahead");
      await valueOf(form.getByLabel("Slug"), "go-ahead");
      await form.getByLabel("Prompt", { exact: true }).fill(GO);
      await press(form.locator('[data-prompt-toggle="autoSend"]'));
      await on("autoSend", true);
      await press(form.locator("[data-prompt-save]"));
      await row("go-ahead").waitFor();
      for (const w of phone ? [390, 320] : [1440]) { await page.setViewportSize({ width: w, height: opts.viewport.height }); await inside(w); }
      await page.setViewportSize(opts.viewport);
      await page.screenshot({ path: join(out, name + "-prompts-manager.png") });
      await page.keyboard.press("Escape");
      await manager.waitFor({ state: "detached" });
      const at = await pill("could-be-simpler").boundingBox(), c = await box.boundingBox();
      if (at.height < (phone ? 36 : 32) || at.y + at.height > c.y) throw new Error("pill " + JSON.stringify(at) + ", composer " + JSON.stringify(c));
      if (Math.abs(c.y - bare) > 1) throw new Error("the composer moved from " + bare + " to " + c.y);
      await assertNoOverflow(page);
      await assertInkOnly(page, "the pinned strip");
      await page.screenshot({ path: join(out, name + "-prompts-strip.png") });
    });
    await step(name + " prompts: a pinned prompt joins the draft and keeps the composer focused; a Send-immediately one goes to the Lead alone, the draft kept", async () => {
      const before = sends.length;
      await press(pill("could-be-simpler"));
      await valueOf(box, SIMPLER);
      await focused();
      await box.fill("The rail");
      await page.waitForTimeout(600); // past the double-tap window: a new tap
      await press(pill("could-be-simpler"));
      await valueOf(box, "The rail\n" + SIMPLER);
      await focused();
      if (sends.length !== before) throw new Error("an insert was sent");
      if (phone) { await pill("go-ahead").tap(); await pill("go-ahead").tap(); } else await pill("go-ahead").dblclick(); // a double tap sends once
      await chatPane.locator('[data-row="user"]').getByText(GO).last().waitFor();
      await chatPane.getByText("\u6536\u5230\uff1a" + GO).last().waitFor();
      same(sends.slice(before), [["t1", GO]], "hc send");
      await valueOf(box, "The rail\n" + SIMPLER);
      await focused();
    });
    await step(name + " prompts: / and a slug or a label finds a prompt, badged; a pick expands its whole text without sending", async () => {
      const before = sends.length, menu = page.locator("[data-slash-menu]");
      const type = async (text) => { await box.fill(""); await box.pressSequentially(text); await menu.waitFor(); };
      await type("/simpler");
      const item = menu.locator('[data-slash-item="could-be-simpler"]');
      same(await item.locator("[data-slash-badge]").innerText(), "Prompt", "the badge");
      await page.screenshot({ path: join(out, name + "-prompts-slash.png") });
      await box.press("Enter");
      await valueOf(box, SIMPLER);
      await menu.waitFor({ state: "detached" });
      await focused();
      await type("so /就这");
      await press(menu.locator('[data-slash-item="go-ahead"]'));
      await valueOf(box, "so " + GO);
      await focused();
      await type("/reframe");
      if (await menu.locator('[data-slash-item="reframe"] [data-slash-badge]').count()) throw new Error("a skill wears the Prompt badge");
      if (sends.length !== before) throw new Error("a pick was sent");
      await box.fill("");
    });
    await step(name + " prompts: unpin drops the pill at once, Edit renames, an unsaved form warns before Esc drops it, Delete asks once; another tab's prompt survives", async () => {
      await press(opener);
      await press(row("go-ahead").locator("[data-prompt-pin]"));
      await row("go-ahead").locator('[data-prompt-pin][aria-pressed="false"]').waitFor();
      await pill("go-ahead").waitFor({ state: "detached" });
      writePrompts(file, [...library(), { id: "elsewhere", label: "Elsewhere", text: "Written in another tab", pin: false, autoSend: false }]);
      await press(row("could-be-simpler").locator("[data-prompt-edit]"));
      await form.getByLabel("Label").fill("Simpler?");
      await page.keyboard.press("Escape");
      await form.getByText("Unsaved changes").waitFor();
      await press(form.locator("[data-prompt-save]"));
      await row("could-be-simpler").getByText("Simpler?", { exact: true }).waitFor();
      same(library().map((p) => [p.id, p.label, p.pin]), [["could-be-simpler", "Simpler?", true], ["go-ahead", "就这么做", false], ["elsewhere", "Elsewhere", false]], "the library");
      await press(row("could-be-simpler").locator("[data-prompt-delete]"));
      same(library().length, 3, "prompts before the second press");
      await press(row("could-be-simpler").locator("[data-prompt-delete]"));
      await row("could-be-simpler").waitFor({ state: "detached" });
      await strip.waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await manager.waitFor({ state: "detached" });
      same(library().map((p) => p.id), ["go-ahead", "elsewhere"], "the library");
    });
    await page.context().close();
  }
};

scenes.workspaces = async () => {
  const wsDir = join(dir, "workspaces"), fileWs = join(wsDir, "loomr.db"), root = join(wsDir, "root"), cfg = join(wsDir, "config.json");
  const alphaDir = join(wsDir, "alpha"), betaDir = join(root, "beta");
  const gitInit = (d) => { mkdirSync(d, { recursive: true }); if (Bun.spawnSync(["git", "init", "--quiet", "--", d]).exitCode !== 0) throw new Error("git init " + d); };
  gitInit(alphaDir); gitInit(betaDir);
  writeFileSync(cfg, JSON.stringify({ workspace_root: root }) + "\n");
  const HC_WS = { terminals: [
    { address: "t1", agent: "antigravity", cwd: alphaDir, state: "live", status: "idle", turn: 3, where: "alpha / 1" },
    { address: "t9", name: "claude-web-ui", agent: "claude-code", parent: "t1", cwd: alphaDir + "-web-ui", state: "live", status: "working", turn: 5, where: "alpha / 2" },
  ] };
  const readWs = hcExec(HC_WS), hcCalls = [];
  let next = 60;
  const execWs = async (cmd) => {
    if (cmd[0] === "git") { const p = Bun.spawnSync(cmd); return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() }; }
    if (cmd[0] !== "hc" || !["run", "kill", "rm"].includes(cmd[1])) return readWs(cmd);
    hcCalls.push(cmd[1] + " " + (cmd[1] === "run" ? cmd[cmd.indexOf("--repo") + 1] + (cmd.includes("--resume") ? " --resume" : "") : cmd[2]));
    if (cmd[1] === "kill") { const t = HC_WS.terminals.find((x) => x.address === cmd[2]); if (t) t.state = "exited"; }
    if (cmd[1] !== "run") return { code: 0, stdout: "", stderr: "" };
    const address = "t" + next++, repo = cmd[cmd.indexOf("--repo") + 1], cwd = cmd[cmd.indexOf("--dir") + 1];
    HC_WS.terminals.push({ address, agent: "antigravity", cwd, state: "live", status: "idle", turn: 0, where: repo + " / 1" });
    setRole(fileWs, "S-" + address, true, { terminal: address, agent: "antigravity", repo, cwd });
    return { code: 0, stdout: JSON.stringify({ address }), stderr: "" };
  };
  const wsEnv = { FEED_FILE: fileWs, LOOMR_CONFIG: cfg };
  await feed(["post", "--repo", "alpha", "--thread", "WS-AUTO", "--title", "alpha keeps a goal", "--owns", "web"], "", wsEnv, execWs);
  await feed(["post", "--repo", "alpha", "--thread", "WS-UI", "--title", "alpha web ui"], "", wsEnv, execWs);
  await feed(["dispatch", "WS-UI", "--worker", "w-ui", "--terminal", "t9", "--accept", "builds"], "", wsEnv, execWs);
  await feed(["post", "--repo", "beta", "--thread", "WS-BETA", "--title", "beta is closed"], "", wsEnv, execWs);
  await feed(["post", "--repo", "gamma", "--thread", "WS-GAMMA", "--title", "gamma has threads and no checkout"], "", wsEnv, execWs);
  setRole(fileWs, "S-ws", true, { terminal: "t1", agent: "antigravity", repo: "alpha", cwd: alphaDir });
  const serverWs = serve({ port: 0, env: { ...serveEnv, ...wsEnv }, exec: execWs, chat, workspaceMs: 0 });
  try {
    const page = await open({ url: "http://127.0.0.1:" + serverWs.port, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const rail = page.locator(RAIL), spaces = () => rail.locator("[data-space-row]").evaluateAll((els) => els.map((e) => e.dataset.spaceRow).join(" "));
    const picked = (t) => rail.locator('[data-orch-row="' + t + '"] .srow-main[aria-current="true"]').waitFor({ timeout: 8000 });
    const shot = (name) => page.screenshot({ path: join(out, name) });
    const panel = () => page.getByRole("dialog", { name: "Open workspace" });
    const openPanel = async () => { await rail.locator("[data-workspace-add]").click(); await panel().waitFor(); return panel(); };
    const recent = (dlg) => dlg.locator("[data-recent-row]").evaluateAll((els) => els.map((e) => e.dataset.recentRow).join(" "));
    const askClose = async (repo) => {
      const row = rail.locator('[data-space-row="' + repo + '"]');
      await row.hover();
      await row.locator('[data-close-space="' + repo + '"]').click();
      const dlg = page.getByRole("dialog", { name: "Close " + repo + "?" });
      await dlg.waitFor();
      return dlg;
    };
    await rail.locator('[data-orch-row="t1"]').waitFor();
    await step("the rail holds only open workspaces: no Dormant section, and a closed or ledger-only repo has no row", async () => {
      await settle(page);
      same([await spaces(), await rail.getByText("Dormant").count(), await rail.locator("[data-dormant], [data-wake]").count()], ["alpha", 0, 0], "the rail at rest");
      same(await rail.locator("[data-workspace-add]").getAttribute("aria-label"), "Open workspace", "the + button");
    });
    await step("+ opens Open workspace on Recent: the closed local repo is listed, and Resume starts its Lead with --resume and selects it once online", async () => {
      const dlg = await openPanel();
      same(await dlg.getByRole("tab").allInnerTexts(), ["Recent", "Folder", "New"], "the three ways in");
      same(await dlg.getByRole("tab", { selected: true }).innerText(), "Recent", "Recent first");
      same(await recent(dlg), "beta", "Recent lists the closed checkout only");
      same(await dlg.locator('[data-recent-row="beta"]').innerText().then((t) => t.includes(betaDir)), true, "its folder shows");
      await assertNoOverflow(page);
      await assertInkOnly(page, "open workspace recent");
      await page.waitForTimeout(250);
      await shot("workspaces-open-recent.png");
      await dlg.locator('[data-recent-resume="beta"]').click();
      await dlg.waitFor({ state: "detached" });
      await picked("t60");
      same([hcCalls, await spaces()], [["run beta --resume"], "alpha beta"], "after Resume");
      await page.locator('[role="status"]').getByText("Resuming beta \u2192 t60").waitFor();
    });
    await step("Folder refuses a relative path; New refuses a bad name, then makes <root>/<slug> with git and a contract and selects its Lead", async () => {
      await settle(page);
      const dlg = await openPanel(), input = dlg.locator("[data-workspace-input]"), submit = dlg.locator("[data-workspace-submit]");
      same(await dlg.getByRole("tab", { selected: true }).innerText(), "Folder", "nothing closed: Folder first");
      await dlg.locator("[data-workspace-resume]").waitFor();
      await input.fill("relative/path");
      await dlg.locator("[data-workspace-error]").getByText("Give the absolute path, starting with /").waitFor();
      await assertNoOverflow(page);
      await assertInkOnly(page, "open workspace folder");
      await shot("workspaces-open-folder.png");
      await dlg.getByRole("tab", { name: "Recent" }).click();
      await dlg.locator("[data-recent-empty]").waitFor();
      await dlg.getByRole("tab", { name: "New" }).click();
      same(await dlg.locator("[data-workspace-resume]").count(), 0, "no Resume when creating");
      await input.fill("Bad Name");
      await dlg.locator("[data-workspace-error]").waitFor();
      same(await submit.isDisabled(), true, "a bad slug can not be sent");
      await input.fill("fresh-app");
      same(await submit.isDisabled(), false, "a good slug can be sent");
      await shot("workspaces-open-new.png");
      await submit.click();
      await dlg.waitFor({ state: "detached" });
      await picked("t61");
      same([existsSync(join(root, "fresh-app", ".git")), existsSync(join(root, "fresh-app", ".loomr", "contract.json")), hcCalls.at(-1)], [true, true, "run fresh-app"], "created on disk");
    });
    await step("Close on a workspace with a live worker asks first: Close Lead only (keep 1 worker) / Close & stop 1 worker / Cancel; keeping it kills only the Lead", async () => {
      await settle(page);
      const dlg = await askClose("alpha");
      same(await dlg.locator("button[data-close-lead], button[data-close-all], button[data-close-cancel]").allInnerTexts(), ["Close Lead only (keep 1 worker)", "Close & stop 1 worker", "Cancel"], "the options");
      await assertNoOverflow(page);
      await assertInkOnly(page, "close dialog with workers");
      await page.waitForTimeout(250);
      await shot("workspaces-close-workers.png");
      const before = hcCalls.length;
      await dlg.locator("[data-close-cancel]").click();
      await dlg.waitFor({ state: "detached" });
      same([hcCalls.length, await spaces()], [before, "alpha beta fresh-app"], "Cancel stops nothing");
      await (await askClose("alpha")).locator("[data-close-lead]").click();
      await page.locator('[role="status"]').getByText("Closed alpha \u00b7 1 worker still running").waitFor();
      await rail.locator('[data-orch-row="t1"]').waitFor({ state: "detached" });
      same([hcCalls.slice(before), HC_WS.terminals.find((t) => t.address === "t9").state], [["kill t1", "rm t1"], "live"], "only the Lead stopped");
      await rail.locator('[data-close-space="alpha"]').waitFor({ state: "detached" });
    });
    await step("Close on a workspace with no worker still asks: Close <repo>? with Cancel and Close; Close stops its Lead and takes it off the rail", async () => {
      await settle(page);
      const before = hcCalls.length, dlg = await askClose("beta");
      same(await dlg.locator("button[data-close-cancel], button[data-close-confirm]").allInnerTexts(), ["Cancel", "Close"], "the two buttons");
      same(await dlg.locator("[data-close-lead], [data-close-all]").count(), 0, "no worker options");
      await assertNoOverflow(page);
      await assertInkOnly(page, "close dialog");
      await page.waitForTimeout(250);
      await shot("workspaces-close.png");
      same(hcCalls.length, before, "asking stops nothing");
      await dlg.locator("[data-close-confirm]").click();
      await rail.locator('[data-space-row="beta"]').waitFor({ state: "detached" });
      same([hcCalls.slice(before), await page.locator('[role="status"]').getByText("Closed beta").count()], [["kill t60", "rm t60"], 1], "closed beta");
    });
    await step("a closed workspace comes back from + Recent with one click on Open; Close & stop 1 worker then stops the Lead and its worker and the row goes", async () => {
      await settle(page);
      const dlg = await openPanel();
      same(await recent(dlg), "alpha beta", "both closed workspaces are in Recent");
      await dlg.locator('[data-recent-open="alpha"]').click();
      await dlg.waitFor({ state: "detached" });
      await picked("t62");
      same(hcCalls.at(-1), "run alpha", "a fresh Lead");
      await settle(page);
      const before = hcCalls.length;
      await (await askClose("alpha")).locator("[data-close-all]").click();
      await rail.locator('[data-space-row="alpha"]').waitFor({ state: "detached" });
      same([hcCalls.slice(before), await spaces()], [["kill t62", "rm t62", "kill t9", "rm t9"], "fresh-app"], "Lead and worker stopped");
      await page.locator('[role="status"]').getByText("Closed alpha \u00b7 stopped 1 worker").waitFor();
      await shot("workspaces-closed.png");
    });
    await page.context().close();
  } finally { serverWs.stop(true); }
};

// Settings: a read-only live document of the one config file (HOME/.config/loomr/config.json beside the servers). The sheet holds
// no field: a change written to the file or through /api/config shows on Refresh or on reopen, and Edit with Lead hands the
// change to the Lead, who writes it with loomr config apply. The page itself never writes the file.
scenes.settings = async () => {
  const cfgDir = join(HOME, ".config/loomr"), cfgPath = join(cfgDir, "config.json"), cfg = () => JSON.parse(readFileSync(cfgPath, "utf8"));
  const START = { decision: { provider: "off" }, lead: { agent: "agy" }, worker: { agent: "claude", model: "opus" } };
  const DECISION = { provider: "custom", model: "jev-omni-local", base_url: "http://127.0.0.1:9/v1", api_format: "openai-chat", api_key_env: "BOX_DECISION_KEY", light_model: "sonnet", heavy_model: "opus" };
  const PROFILES = [{ name: "docs", agent: "claude", model: "sonnet", effort: "high", when: "docs & small fixes" }, { name: "deep", agent: "codex", model: "gpt-5" }];
  // What a loomr config apply by the Lead leaves in the file, written here the way any author outside the page would.
  const WRITTEN = { decision: DECISION, lead: { agent: "agy", effort: "xhigh" }, worker: { agent: "claude", model: "sonnet", effort: "high" }, workers: PROFILES };
  const API_WORKER = { agent: "codex", model: "gpt-5", effort: "high" };
  // codex's own models cache in the servers' HOME: what /api/models reads for codex (agy and pi are not on the servers' PATH).
  const codexCache = (slugs) => { mkdirSync(join(HOME, ".codex"), { recursive: true }); writeFileSync(join(HOME, ".codex/models_cache.json"), JSON.stringify({ models: slugs.map((slug, priority) => ({ slug, priority, visibility: "list" })) })); };
  for (const [name, opts] of [["desktop", { viewport: { width: 1440, height: 900 }, colorScheme: "light" }], ["phone", { viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true }]]) {
    const phone = name === "phone";
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(cfgPath, JSON.stringify(START));
    codexCache(["gpt-6-luna", "gpt-5.6-luna"]);
    const page = await open(opts);
    const press = (loc) => (phone ? loc.tap() : loc.click());
    const sheet = page.getByRole("dialog", { name: "Settings" }), loaded = sheet.locator("[data-settings][data-loaded]");
    const section = (s) => sheet.locator('[data-settings-section="' + s + '"]');
    const words = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
    // A section's fields as the reader sees them, polled: a Refresh lands one render after its answers.
    const fieldsAre = async (s, want) => {
      const end = Date.now() + 3000, read = async () => Object.fromEntries(await Promise.all(Object.keys(want).map(async (k) => [k, await words(section(s).locator('[data-settings-field="' + k + '"] dd'))])));
      let got = await read();
      while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) { await new Promise((r) => setTimeout(r, 50)); got = await read(); }
      same(got, want, s + " fields");
    };
    const rawIs = async (want) => {
      const raw = sheet.locator("[data-settings-raw]");
      await press(raw.locator("summary"));
      same(JSON.parse(await raw.locator("pre").innerText()), want, "the raw config");
      await press(raw.locator("summary"));
    };
    const openSheet = async () => {
      const buttons = page.locator("[data-settings-open]:visible");
      await buttons.first().waitFor();
      if ((await buttons.count()) !== 1) throw new Error((await buttons.count()) + " Settings buttons in sight, want 1");
      await press(buttons.first());
      await loaded.waitFor();
    };
    // Zero input: no field of any kind, and the controls are Refresh, (the phone's theme toggle,) Close, Edit with Lead and the raw JSON's disclosure.
    const readOnly = async () => {
      same(await sheet.locator("input, select, textarea, datalist, [contenteditable]").count(), 0, "fields in the Settings sheet");
      same(await sheet.locator('[data-settings] button, [data-settings] summary, [data-settings] a[href], [data-settings] [role="button"]').evaluateAll((els) => els.map((e) =>
        e.hasAttribute("data-settings-lead") ? "Edit with Lead" : e.hasAttribute("data-settings-refresh") ? "Refresh" : e.tagName === "SUMMARY" ? "Raw config" : e.getAttribute("aria-label"))),
        ["Refresh", ...(phone ? ["Dark mode"] : []), "Close", "Edit with Lead", "Raw config"], "the sheet's controls");
    };
    const inside = async (w) => {
      await assertNoOverflow(page);
      const m = await sheet.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: innerHeight, wide: [...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right > r.right + 1).length }; });
      if (m.left < 0 || m.right > w || m.top < 0 || m.bottom > m.h || m.wide) throw new Error("the sheet does not fit " + w + "px: " + JSON.stringify(m));
    };
    const fits = async (label) => {
      for (const w of phone ? [390, 320] : [1440]) { await page.setViewportSize({ width: w, height: opts.viewport.height }); await inside(w); }
      await page.setViewportSize(opts.viewport);
      await assertInkOnly(page, label);
    };

    await step(name + " settings: one Settings button opens a read-only document with 0 inputs and 0 selects" + (phone ? " (it holds the theme toggle)" : "") + ": header, Read-only badge, the config path, the callout, and the file's values with Auto / Default where unset", async () => {
      await page.locator("[data-panel]").waitFor();
      await openSheet();
      await readOnly();
      await sheet.getByRole("heading", { name: "Settings", exact: true }).waitFor();
      same(await words(sheet.locator("[data-settings-readonly]")), "Read-only", "the badge");
      same(await words(sheet.locator("[data-settings-path]")), cfgPath, "the config path");
      same(await words(sheet.locator("[data-settings-callout] p")), "Read-only live view of your config. Click Edit with Lead to change anything in natural language \u2014 Lead validates and writes via loomr config apply.", "the callout");
      await fieldsAre("lead", { agent: "agy", model: "Default", effort: "Default" });
      await fieldsAre("worker", { agent: "claude", model: "opus", effort: "Default" });
      same(await words(section("worker").locator("h3")), "## Worker (default)", "the Worker heading");
      same(await words(section("workers").locator("[data-settings-profiles-empty]")), "No profiles: every launch takes the Worker above.", "no profiles");
      same(await sheet.locator("[data-settings-decision-status]").getAttribute("data-settings-decision-status"), "off", "the decision status");
      same(await words(sheet.locator("[data-settings-decision-status]")), "Off", "the decision badge");
      await fieldsAre("decision", { provider: "Off" });
      // Which CLIs are on PATH is the machine's: the document says what the server found, CLI by CLI.
      const { installed } = await (await fetch(base + "/api/config")).json();
      same(await sheet.locator("[data-settings-cli][data-installed]").evaluateAll((els) => els.map((e) => e.getAttribute("data-settings-cli"))), installed, "CLIs on PATH");
      same(await words(sheet.locator("[data-settings-installed]")), installed.length ? "On PATH: " + installed.join(", ") : "No agent CLI on PATH", "the PATH summary");
      await sheet.locator('[data-settings-cli="claude"]').getByText(/ · 3 live models$/).waitFor();
      await sheet.locator("[data-settings-catalog-status]").getByText(/^\d+ live models from the agent CLIs/).waitFor();
      await rawIs({ lead: { agent: "agy" }, worker: { agent: "claude", model: "opus" }, workers: [], decision: { provider: "off" } });
      if (phone) {
        // The phone's top bar gives the theme toggle's place to Settings; the sheet (and radial hub) carry it, and it still switches.
        if (await page.locator('[data-topbar] [aria-label$=" mode"]').count()) throw new Error("a theme toggle in the phone's top bar");
        const dark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
        await press(sheet.getByLabel("Dark mode", { exact: true }));
        if (!(await dark())) throw new Error("no .dark after the sheet's toggle");
        await press(sheet.getByLabel("Light mode", { exact: true }));
        if (await dark()) throw new Error("still .dark after the sheet's toggle");
      }
      await fits("the settings document");
      same(cfg(), START, "config.json after reading it");
      await page.screenshot({ path: join(out, name + "-settings-document.png") });
    });
    await step(name + " settings: the Lead writes the file; Refresh reads it and the agent CLIs' models again (/api/models?refresh=1) and the document shows every section: Lead, Worker, a Profile | Engine | Model | Effort | When table, an Active decision model", async () => {
      writeFileSync(cfgPath, JSON.stringify(WRITTEN));
      const fresh = ["gpt-8-terra", "gpt-7-sol", "gpt-6-luna"].slice(phone ? 0 : 1).concat(phone ? ["gpt-5.6-luna"] : []);
      codexCache(fresh);
      const asked = page.waitForRequest((r) => { const u = new URL(r.url()); return u.pathname === "/api/models" && u.searchParams.get("refresh") === "1"; });
      const reread = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/config");
      await press(sheet.locator("[data-settings-refresh]"));
      await Promise.all([asked, reread]);
      await readOnly();
      await fieldsAre("lead", { agent: "agy", model: "Default", effort: "xhigh" });
      await fieldsAre("worker", { agent: "claude", model: "sonnet", effort: "high" });
      const rows = section("workers").locator("[data-settings-profile]");
      same(await rows.evaluateAll((els) => els.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.replace(/\s+/g, " ").trim()))),
        [["docs", "claude", "sonnet", "high", "docs & small fixes"], ["deep", "codex", "gpt-5", "Default", "\u2014"]], "the profile rows");
      if (phone) {
        // On a phone each row stacks into labelled lines: one cell per line, its column name before it, no header row in sight.
        if (await section("workers").locator("thead").isVisible()) throw new Error("the profile table's header row shows on a phone");
        const tops = await rows.first().locator("td").evaluateAll((els) => els.map((td) => [Math.round(td.getBoundingClientRect().top), getComputedStyle(td, "::before").content]));
        if (!tops.every(([t, label], i) => label === JSON.stringify(["Profile", "Engine", "Model", "Effort", "When"][i]) && (i === 0 || t > tops[i - 1][0]))) throw new Error("profile cells do not stack with their labels: " + JSON.stringify(tops));
      } else same(await section("workers").locator("th").allInnerTexts(), ["Profile", "Engine", "Model", "Effort", "When"], "the profile table's columns");
      await sheet.locator("[data-settings-decision-status=green]").getByText("Active \u00b7 " + DECISION.model).waitFor();
      await fieldsAre("decision", { provider: "custom Custom", model: DECISION.model, base_url: DECISION.base_url, api_format: DECISION.api_format, key: "BOX_DECISION_KEY not set, optional", light_model: DECISION.light_model, heavy_model: DECISION.heavy_model });
      await sheet.locator('[data-settings-cli="codex"]').getByText(new RegExp(" \u00b7 " + fresh.length + " live models$")).waitFor();
      await rawIs({ lead: WRITTEN.lead, worker: WRITTEN.worker, workers: PROFILES, decision: DECISION });
      await fits("the settings document with every section");
      same(cfg(), WRITTEN, "config.json after a Refresh");
      await page.screenshot({ path: join(out, name + "-settings-refreshed.png") });
      await section("workers").screenshot({ path: join(out, name + "-settings-profiles.png") });
      await section("decision").screenshot({ path: join(out, name + "-settings-decision.png") });
    });
    await step(name + " settings: Esc closes; a change made through /api/config shows when the sheet opens again, the rest of the file kept", async () => {
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      const res = await fetch(base + "/api/config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ worker: API_WORKER }) });
      same(res.status, 200, "POST /api/config");
      same(cfg(), { ...WRITTEN, worker: API_WORKER }, "config.json after the API change");
      await openSheet();
      await readOnly();
      await fieldsAre("worker", { agent: "codex", model: "gpt-5", effort: "high" });
      await fieldsAre("lead", { agent: "agy", model: "Default", effort: "xhigh" });
      same(await section("workers").locator("[data-settings-profile]").count(), 2, "profiles after reopening");
    });
    await step(name + " settings: Edit with Lead posts /api/config/handoff, closes the sheet, opens the Lead Chat" + (phone ? " tab" : "") + " and hands alpha's live Lead t1 a <loomr> CONFIG: request naming the config file; the composer stays empty and the file untouched", async () => {
      const lead = sheet.locator("[data-settings-lead]");
      await lead.getByText("Edit with Lead", { exact: true }).waitFor();
      // The one action comes first: in sight without a scroll, above the document's first section.
      const place = await lead.evaluate((el) => ({ bottom: Math.round(el.getBoundingClientRect().bottom), first: Math.round(el.closest("[data-settings]").querySelector("[data-settings-section]").getBoundingClientRect().top), h: innerHeight }));
      if (!(place.bottom <= place.h && place.bottom <= place.first)) throw new Error("Edit with Lead is not first and in sight: " + JSON.stringify(place));
      const before = ORCH_ROWS.t1.length, answer = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/config/handoff");
      await press(lead);
      const res = await answer;
      same({ method: res.request().method(), body: res.request().postDataJSON() }, { method: "POST", body: { repo: "alpha", terminal: "t1" } }, "the handoff request");
      same((await res.json()).delivered, { terminal: "t1", repo: "alpha", mode: "terminal" }, "the handoff answer");
      await sheet.waitFor({ state: "detached" });
      const sent = ORCH_ROWS.t1.slice(before).filter((r) => r.k === "user").map((r) => r.text);
      if (sent.length !== 1 || !sent[0].startsWith("<loomr> CONFIG:") || !sent[0].includes("loomr config --schema") || !sent[0].includes("loomr config apply") || !sent[0].endsWith("Config file: " + cfgPath)) throw new Error("t1 got " + JSON.stringify(sent));
      await page.locator('[role="status"]').getByText("Sent to the Lead \u2192 t1").waitFor();
      await page.locator('section[aria-label="Lead chat"] [data-composer]:visible').waitFor();
      same(await page.locator('section[aria-label="Lead chat"] [data-composer]:visible').inputValue(), "", "the composer after a delivered handoff");
      if (phone && (await page.locator('[role="tabpanel"][data-panel]:visible').count())) throw new Error("the phone still shows a board, not the Lead Chat");
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, name + "-settings-lead.png") });
      same(cfg(), { ...WRITTEN, worker: API_WORKER }, "config.json after Edit with Lead");
    });
    await page.context().close();
  }
};
scenes.keys = async () => {
  const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const sheet = page.getByRole("dialog"), pad = sheet.locator("[data-keypad]");
  const key = (name) => pad.getByRole("button", { name, exact: true });
  await step("TerminalSheet renders the keypad: \u2191 \u2193 Enter 1 2 Tab Esc Ctrl+C, paper and ink only", async () => {
    await page.locator('[data-terminal="t9"]').click();
    await page.locator('section[data-worker="t9"]').getByRole("button", { name: "Terminal", exact: true }).click();
    await sheet.getByText("158 pass").waitFor();
    same(await pad.getByRole("button").allInnerTexts(), ["\u2191", "\u2193", "Enter", "1", "2", "Tab", "Esc", "Ctrl+C"], "the keys");
    await assertInkOnly(page, "1440 keypad");
    await page.screenshot({ path: join(out, "desktop-terminal-keys.png") });
  });
  await step("Enter posts /api/orch/keys, reaches hc keys and refreshes the screen", async () => {
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/orch/keys")), key("Enter").click()]);
    same({ method: res.request().method(), body: res.request().postDataJSON() }, { method: "POST", body: { terminal: "t9", keys: ["enter"] } }, "the keys request");
    same(keySends, [["t9", "enter"]], "hc keys");
    await sheet.getByText("pressed enter").waitFor();
  });
  await step("a refused key shows its error inline and the keypad stays usable", async () => {
    failKeys = true; expectStatus = 502;
    await key("Esc").click();
    await pad.getByRole("alert").getByText("hc: the pane refused the key").waitFor();
    await key("Esc").click();
    await sheet.getByText("pressed esc").waitFor();
    await pad.getByRole("alert").waitFor({ state: "detached" });
  });
  await step("the keypad fits the sheet at 390px and 320px with 40px touch targets", async () => {
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForTimeout(300);
      const bad = await pad.evaluate((el) => { const box = el.closest('[role="dialog"]').getBoundingClientRect(); return [...el.querySelectorAll("button")].map((b) => [b.textContent, b.getBoundingClientRect()]).filter(([, r]) => r.left < box.left || r.right > box.right || r.bottom > box.bottom || r.height < 40).map(([t]) => t); });
      same(bad, [], width + "px keys outside the sheet or under 40px");
      await assertInkOnly(page, width + " keypad");
      await page.screenshot({ path: join(out, "phone-terminal-keys-" + width + ".png") });
    }
  });
  await page.context().close();
};
scenes.update = async () => {
  const NOTICE = { current: "0.1.0", latest: "0.2.0", url: "https://github.com/victorGPT/loomr/releases/tag/v0.2.0", checked_at: 0 };
  const serverU = serve({ port: 0, env: { ...serveEnv, LOOMR_NO_UPDATE_CHECK: "0" }, exec, chat, workspaceMs: 0, updateCheck: async () => NOTICE });
  const urlU = "http://127.0.0.1:" + serverU.port, rail = (p) => p.locator(RAIL);
  const badge = (p) => rail(p).locator('[data-update="0.2.0"]');
  try {
    await step("no newer release: /api/state says update null and the rail has no Update badge", async () => {
      const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      await rail(page).locator('[data-orch-row="t1"]').waitFor();
      same(await page.evaluate(async () => (await (await fetch("/api/state")).json()).update), null, "update on /api/state");
      same(await rail(page).locator("[data-update]").count(), 0, "Update badges");
      await page.context().close();
    });
    await step("a newer release: a quiet Update v0.2.0 badge over the rail footer opens to the upgrade command and the release link, ink only", async () => {
      const page = await open({ url: urlU, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      await badge(page).waitFor();
      same(await page.evaluate(async () => (await (await fetch("/api/state")).json()).update), { current: "0.1.0", latest: "0.2.0", url: NOTICE.url }, "update on /api/state");
      const toggle = badge(page).locator("[data-update-toggle]");
      same([await toggle.innerText(), await toggle.getAttribute("aria-expanded"), await badge(page).locator("[data-update-body]").count()], ["Update v0.2.0", "false", 0], "the folded badge");
      await toggle.click();
      same(await toggle.getAttribute("aria-expanded"), "true", "the toggle after a click");
      const link = badge(page).locator("[data-update-release]");
      const cmd = badge(page).locator("[data-update-cmd]");
      same(await cmd.evaluate((el) => el.scrollWidth <= el.clientWidth), true, "the whole command in sight");
      same([await cmd.innerText(), await link.getAttribute("href"), await link.getAttribute("target")], ["git pull && ./install.sh", NOTICE.url, "_blank"], "the open badge");
      same(await badge(page).getByRole("button", { name: "Copy upgrade command" }).count(), 1, "the copy button");
      await settle(page);
      await assertNoOverflow(page);
      await assertInkOnly(page, "1440 update");
      await page.screenshot({ path: join(out, "desktop-update.png") });
      await badge(page).getByRole("button", { name: "Dismiss the v0.2.0 update" }).click();
      await badge(page).waitFor({ state: "detached" });
      same(await page.evaluate(() => localStorage.getItem("loomr.update.dismissed")), "0.2.0", "the dismissed release");
      await page.reload();
      await rail(page).locator('[data-orch-row="t1"]').waitFor();
      same(await rail(page).locator("[data-update]").count(), 0, "badges after a reload");
      await page.evaluate(() => localStorage.setItem("loomr.update.dismissed", "0.1.9"));
      await page.reload();
      await badge(page).waitFor();
      await page.context().close();
    });
    for (const w of [390, 320]) await step(w + "px: the badge sits in the drawer whole, with 40px touch targets", async () => {
      const page = await open({ url: urlU, viewport: { width: w, height: 760 }, colorScheme: "light", isMobile: true, hasTouch: true });
      await page.getByLabel("Open workspaces").click();
      await badge(page).waitFor();
      await badge(page).locator("[data-update-toggle]").click();
      await badge(page).locator("[data-update-body]").waitFor();
      const bad = await badge(page).evaluate((el) => { const box = el.closest("aside").getBoundingClientRect(); return [...el.querySelectorAll("button, a, code")].map((b) => [b.dataset.updateToggle !== undefined ? "toggle" : b.getAttribute("aria-label") ?? b.textContent, b.getBoundingClientRect(), b.tagName, b.classList.contains("copy-btn") ? 12 : 0]).filter(([, r, tag, reach]) => r.left < box.left || r.right > box.right || (tag === "BUTTON" && r.height + reach < 40)).map(([t]) => t); });
      same(bad, [], w + "px badge parts outside the drawer or under 40px");
      await assertInkOnly(page, w + " update");
      await page.screenshot({ path: join(out, "phone-update-" + w + ".png") });
      await page.context().close();
    });
  } finally { serverU.stop(true); }
};
// The phone's two-zone Liquid Glass radial hub: none on a desk; on a phone (even with one workspace), a droplet
// half-docked on the right edge at 65% height, clear of the composer (a 6px red dot while another workspace holds a blocked card,
// and an inner dot on .rs-glyph while Focus is on). A tap fans Zone 1 (upper workspace arc, when 2+ workspaces) and Zone 2
// (lower [data-radial-actions]: Focus + Theme) with zero overflow and clear of composer/dock. Press-and-slide picks a workspace.
scenes.radial = async () => {
  const DOCK = "[data-radial-dock]", ACTIONS = "[data-radial-actions]", cap = (p, r) => p.locator('[data-radial-cap="' + r + '"]');
  const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const on = (tab, repo) => (p) => p.addInitScript(([t, r]) => { localStorage.setItem("loomr.tab", t); if (r) localStorage.setItem("loomr.repo", r); }, [tab, repo]);
  const fanned = (p) => p.locator("[data-radial]").evaluate((el) => el.hasAttribute("data-open"));
  const fannedIs = async (p, want, what) => { await p.waitForFunction((w) => document.querySelector("[data-radial]")?.hasAttribute("data-open") === w, want, { timeout: 3000 }).catch(() => {}); same(await fanned(p), want, what); };
  const scopeIs = async (p, repo) => { await p.waitForFunction((r) => localStorage.getItem("loomr.repo") === r, repo, { timeout: 3000 }).catch(() => {}); same(await p.evaluate(() => localStorage.getItem("loomr.repo")), repo, "the scoped workspace"); };
  const scaleOf = (loc) => loc.evaluate((el) => { const m = getComputedStyle(el).transform.match(/matrix\(([^,]+),\s*([^,]+)/); return m ? Math.round(Math.hypot(+m[1], +m[2]) * 100) / 100 : 1; });
  const actionsClear = (p) => p.evaluate(() => {
    const a = document.querySelector("[data-radial-actions]").getBoundingClientRect();
    const comp = document.querySelector("[data-cbox]")?.getBoundingClientRect();
    const nav = document.querySelector("[data-dock]")?.getBoundingClientRect();
    const caps = [...document.querySelectorAll("[data-radial-cap]")].map((el) => el.getBoundingClientRect());
    return {
      vis: getComputedStyle(document.querySelector("[data-radial-actions]")).visibility === "visible",
      inside: a.left >= 0 && a.right <= innerWidth && a.top >= 0 && a.bottom <= innerHeight,
      belowCaps: caps.every((c) => c.bottom <= a.top - 10),
      clearComposer: !comp || a.bottom <= comp.top + 1,
      clearDock: !nav || a.bottom <= nav.top + 1,
    };
  });
  const serverLone = serve({ port: 0, env: serveEnv, exec: hcExec({ terminals: HC.terminals.filter((t) => !t.cwd.includes("/beta")) }), chat, workspaceMs: 0 });
  try {
    await step("desktop 1440px: no radial switcher", async () => {
      const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      await page.locator('[data-space-row="beta"]').waitFor();
      same(await page.locator("[data-radial]").count(), 0, "radial switchers on a desk");
      await page.context().close();
    });
    await step("phone 390px: single workspace shows radial dock for actions with 0 workspace capsules and visible Focus + Theme controls", async () => {
      const page = await open({ url: "http://127.0.0.1:" + serverLone.port, ...PHONE, colorScheme: "light", before: on("chat") });
      await page.locator("[data-here]").filter({ hasText: "Software factory" }).waitFor();
      await page.locator(DOCK).waitFor();
      same(await page.locator("[data-radial-cap]").count(), 0, "0 workspace pills for single repo");
      same(await page.locator("[data-cbox] [data-chat-focus-toggle], [data-composer] [data-chat-focus-toggle]").count(), 0, "no Focus toggle inside composer");
      await page.locator(DOCK).click();
      await fannedIs(page, true, "single-repo radial opens");
      await page.waitForTimeout(450);
      same(await actionsClear(page), { vis: true, inside: true, belowCaps: true, clearComposer: true, clearDock: true }, "single-repo radial actions geometry");
      same(await page.locator(ACTIONS + " [data-chat-focus-toggle]").innerText(), "Focus", "Focus label in single-repo actions");
      same(await page.locator(ACTIONS + " [data-radial-theme]").innerText(), "Dark", "Theme label in single-repo actions");
      await assertInkOnly(page, "390 single radial open");
      await page.screenshot({ path: join(out, "phone-radial-single-light.png") });
      await page.locator(ACTIONS + " [data-radial-theme]").click();
      same(await page.evaluate(() => document.documentElement.classList.contains("dark")), true, "radial Theme switches to dark");
      same(await page.locator(ACTIONS + " [data-radial-theme]").innerText(), "Light", "Theme label flips to Light");
      await page.locator(ACTIONS + " [data-radial-theme]").click();
      same(await page.evaluate(() => document.documentElement.classList.contains("dark")), false, "radial Theme switches back to light");
      for (const w of [375, 360, 320]) {
        await page.setViewportSize({ width: w, height: 700 });
        await page.waitForTimeout(250);
        await assertNoOverflow(page);
        same(await actionsClear(page), { vis: true, inside: true, belowCaps: true, clearComposer: true, clearDock: true }, w + "px single-repo radial actions clear");
      }
      await page.context().close();
    });
    await step("phone 390px: two workspaces rest as half-docked glass droplet at 65% height clear of composer; tap fans upper workspace arc + lower action group", async () => {
      const page = await open({ ...PHONE, colorScheme: "light", before: on("chat", "beta") });
      await page.locator(DOCK).waitFor();
      same(await page.locator("[data-radial-cap]").evaluateAll((els) => els.map((e) => e.dataset.radialCap)), ["alpha", "beta"], "capsules");
      await page.locator("[data-radial-alert]").waitFor();
      const rest = await page.evaluate(() => {
        const d = document.querySelector("[data-radial-dock]"), r = d.getBoundingClientRect(), glass = getComputedStyle(d, "::before"), a = document.querySelector("[data-radial-alert]").getBoundingClientRect();
        const box = document.querySelector("[data-composer]").getBoundingClientRect();
        return { left: Math.round(r.left + 3), cy: Math.round(r.top + r.height / 2), bottom: r.bottom, composer: box.top, blur: (glass.backdropFilter || glass.webkitBackdropFilter || "").includes("blur"), alert: [Math.round(a.width), a.left >= r.left && a.right <= innerWidth], vh: innerHeight };
      });
      same([rest.left, Math.abs(rest.cy - Math.round(rest.vh * 0.65)) <= 1, rest.bottom < rest.composer, rest.blur, rest.alert], [390 - 28, true, true, true, [6, true]], "the resting droplet");
      same(await page.locator("[data-radial-cap]").evaluateAll((els) => els.map((e) => getComputedStyle(e).visibility)), ["hidden", "hidden"], "capsules at rest");
      same(await page.locator(ACTIONS).evaluate((el) => getComputedStyle(el).visibility), "hidden", "actions hidden at rest");
      await assertNoOverflow(page);
      await assertInkOnly(page, "390 radial rest");
      await settle(page);
      await page.screenshot({ path: join(out, "phone-radial-rest-light.png") });
      await page.locator(DOCK).click();
      await fannedIs(page, true, "fanned after a tap");
      await page.waitForTimeout(500);
      const fan = await page.evaluate(() => {
        const d = document.querySelector("[data-radial-dock]").getBoundingClientRect(), px = d.left + d.width / 2, py = d.top + d.height / 2;
        return { pivot: Math.round(px), caps: [...document.querySelectorAll("[data-radial-cap]")].map((el) => { const r = el.getBoundingClientRect(); return { cur: el.getAttribute("aria-current"), vis: getComputedStyle(el).visibility, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, left: r.right < px - 20, side: Math.abs(r.top + r.height / 2 - py) <= 2 ? 0 : Math.sign(r.top + r.height / 2 - py) }; }) };
      });
      same(fan, { pivot: 366, caps: [{ cur: null, vis: "visible", inside: true, left: true, side: -1 }, { cur: "true", vis: "visible", inside: true, left: true, side: 0 }] }, "the open upper-arc fan");
      same(await actionsClear(page), { vis: true, inside: true, belowCaps: true, clearComposer: true, clearDock: true }, "lower actions separated below arc and clear of composer/dock");
      same(await page.locator(ACTIONS + " [data-radial-theme]").innerText(), "Dark", "Theme action label visible");
      await assertNoOverflow(page);
      await assertInkOnly(page, "390 radial open");
      await page.screenshot({ path: join(out, "phone-radial-open-light.png") });
      for (const w of [375, 360, 320]) {
        await page.setViewportSize({ width: w, height: 700 });
        await page.waitForTimeout(250);
        await assertNoOverflow(page);
        same(await actionsClear(page), { vis: true, inside: true, belowCaps: true, clearComposer: true, clearDock: true }, w + "px two-zone radial clear");
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      await cap(page, "alpha").click();
      await scopeIs(page, "alpha");
      await fannedIs(page, false, "fanned after a switch");
      await page.locator("[data-here]").filter({ hasText: "Software factory" }).waitFor();
      await page.locator("[data-radial-alert]").waitFor({ state: "detached" });
      same(await cap(page, "alpha").getAttribute("aria-current"), "true", "alpha is current");
      await page.locator(DOCK).click();
      await fannedIs(page, true, "fanned again");
      await page.mouse.click(40, 300);
      await fannedIs(page, false, "fanned after a tap on the page");
      await page.locator(DOCK).click();
      await fannedIs(page, true, "fanned once more");
      await page.keyboard.press("Escape");
      await fannedIs(page, false, "fanned after Escape");
      await page.locator(DOCK).click();
      await fannedIs(page, true, "fanned before the drawer");
      await page.evaluate(() => document.querySelector('[aria-label="Open workspaces"]').click());
      await page.getByRole("dialog").waitFor();
      await fannedIs(page, false, "fanned under the open drawer");
      await page.context().close();
    });
    await step("phone 390px: press the droplet and slide toward beta: beta lights up at 1.08x, alpha steps back, and the release switches", async () => {
      const page = await open({ ...PHONE, colorScheme: "light", before: on("chat", "alpha") });
      await page.locator(DOCK).waitFor();
      const d = await page.locator(DOCK).boundingBox(), x = d.x + d.width / 2, y = d.y + d.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 40, y, { steps: 4 });
      await page.mouse.move(x - 130, y, { steps: 8 });
      await page.waitForTimeout(400);
      same([await fanned(page), await cap(page, "beta").getAttribute("data-target"), await cap(page, "alpha").getAttribute("data-target")], [true, "", null], "the drag target");
      same([await scaleOf(cap(page, "beta")), await scaleOf(cap(page, "alpha"))], [1.08, 0.94], "target and receded scales");
      await assertInkOnly(page, "390 radial drag");
      await page.screenshot({ path: join(out, "phone-radial-drag-light.png") });
      await page.mouse.move(x - 120, y - 90, { steps: 6 });
      await page.waitForTimeout(250);
      same([await cap(page, "alpha").getAttribute("data-target"), await cap(page, "beta").getAttribute("data-target")], ["", null], "the target follows the thumb");
      await page.mouse.move(x - 130, y, { steps: 6 });
      await page.mouse.up();
      await scopeIs(page, "beta");
      await fannedIs(page, false, "fanned after the release");
      await page.locator("[data-here]").filter({ hasText: "beta" }).waitFor();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 100, y + 90, { steps: 6 });
      await page.mouse.up();
      await fannedIs(page, false, "a slide down toward actions picks no workspace and folds back");
      await scopeIs(page, "beta");
      await page.context().close();
    });
    await step("phone 390px dark: the two-zone fan wears the dark glass, ink only; reduced motion drops every transition", async () => {
      const page = await open({ ...PHONE, colorScheme: "dark", theme: "dark", reducedMotion: "reduce", before: on("chat", "beta") });
      await page.locator(DOCK).click();
      await fannedIs(page, true, "fanned in dark");
      same(await page.locator("[data-radial-cap]").first().evaluate((el) => [getComputedStyle(el).transitionDuration, getComputedStyle(el, "::before").transitionDuration].every((t) => t.split(",").every((s) => parseFloat(s) === 0))), true, "capsule transitions under reduced motion");
      same(await page.locator(ACTIONS).evaluate((el) => [getComputedStyle(el).transitionDuration, getComputedStyle(el, "::before").transitionDuration].every((t) => t.split(",").every((s) => parseFloat(s) === 0))), true, "actions transitions under reduced motion");
      same(await page.locator(ACTIONS + " [data-radial-theme]").innerText(), "Light", "dark mode Theme label");
      await assertNoOverflow(page);
      await assertInkOnly(page, "390 radial dark");
      await settle(page);
      await page.screenshot({ path: join(out, "phone-radial-open-dark.png") });
      await page.context().close();
    });
  } finally { serverLone.stop(true); }
};
scenes.dock = async () => {
  const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const DOCK = "[data-radial-dock]", ACTIONS = "[data-radial-actions]";
  const onChat = (p) => p.addInitScript(() => localStorage.setItem("loomr.tab", "chat"));
  const selected = (p) => p.locator('[data-dock] [role="tab"][aria-selected="true"]').getAttribute("data-tab");
  const pillOver = (p) => p.evaluate(() => {
    const pill = document.querySelector("[data-dock] .pd-pill").getBoundingClientRect(), tab = document.querySelector('[data-dock] [role="tab"][aria-selected="true"]').getBoundingClientRect();
    return Math.abs(pill.left + pill.width / 2 - (tab.left + tab.width / 2)) <= 2;
  });
  const pick = async (p, name, panel) => {
    await p.locator("[data-dock]").getByRole("tab", { name }).click();
    await panel.waitFor();
    await p.waitForTimeout(450);
    same(await pillOver(p), true, "the lit pill under " + name);
  };
  const setRadialOpen = async (p, want) => {
    const cur = await p.locator("[data-radial]").evaluate((el) => el.hasAttribute("data-open"));
    if (cur !== want) await p.locator(DOCK).click();
    await p.waitForFunction((w) => document.querySelector("[data-radial]")?.hasAttribute("data-open") === w, want, { timeout: 3000 });
    await p.waitForTimeout(want ? 400 : 250);
  };
  await step("phone 390px: a narrow glass dock at the bottom (Chat | Inbox | Threads, 42-46px tall) with a round Outline key of the same glass on its right, in the lower half, under the composer and the last message, clear of the radial droplet", async () => {
    const page = await open({ ...PHONE, colorScheme: "light", before: onChat });
    try {
      await page.locator("[data-dock]").waitFor();
      await page.locator("[data-radial-dock]").waitFor();
      await page.locator("[data-composer]").waitFor();
      same(await page.locator('[data-dock] [role="tab"]').evaluateAll((els) => els.map((e) => [e.dataset.tab, e.innerText.trim()])), [["chat", "Chat"], ["pending", "Inbox"], ["deliverables", "Threads"]], "the dock's tabs");
      same(await page.locator('[data-dock] [role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label").replace(/\d+/, "N"))), ["Chat", "Inbox, N pending", "Threads"], "the dock's tab names");
      same(await selected(page), "chat", "the selected tab");
      const g = await page.evaluate(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const bar = box('[data-dock] [role="tablist"]'), key = box("[data-dock] [data-outline-open]"), composer = box("[data-composer]");
        const view = box('section[aria-label="Lead chat"] [data-scroll-viewport]'), drop = box("[data-radial-dock]"), dot = box("[data-dock-alert]"), ico = document.querySelector('[data-dock] [data-tab="pending"] svg').getBoundingClientRect();
        const glass = (s) => { const cs = getComputedStyle(document.querySelector(s), "::before"); return (cs.backdropFilter || cs.webkitBackdropFilter || "").includes("blur"); };
        const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        return {
          bar: [bar.height >= 42 && bar.height <= 46, Math.round(key.width) === Math.round(key.height) && key.height >= 42 && key.height <= 46, key.left >= bar.right, Math.abs(key.top + key.height / 2 - (bar.top + bar.height / 2)) <= 1],
          lower: bar.top > innerHeight / 2 && bar.bottom <= innerHeight && key.right <= innerWidth,
          clear: [composer.bottom <= bar.top, view.bottom <= bar.top, apart(drop, bar), apart(drop, key)],
          glass: [glass('[data-dock] [role="tablist"]'), glass("[data-dock] [data-outline-open]")],
          dot: [Math.round(dot.width), dot.left + dot.width / 2 > ico.left + ico.width / 2, dot.top + dot.height / 2 < ico.top + ico.height / 2],
        };
      });
      same(g, { bar: [true, true, true, true], lower: true, clear: [true, true, true, true], glass: [true, true], dot: [6, true, true] }, "the dock's geometry");
      same(await pillOver(page), true, "the lit pill under Chat");
      await assertNoOverflow(page);
      await assertInkOnly(page, "390 dock");
      await assertAllWhite(page, "390 dock");
      await settle(page);
      await page.screenshot({ path: join(out, "phone-dock-chat-light.png") });
      await pick(page, /Inbox/, page.locator('[data-panel="pending"]'));
      same(await selected(page), "pending", "after a tap on Inbox");
      await page.screenshot({ path: join(out, "phone-dock-inbox-light.png") });
      await pick(page, /Threads/, page.locator('[data-panel="deliverables"]'));
      same(await selected(page), "deliverables", "after a tap on Threads");
      await pick(page, /Chat/, page.locator("[data-composer]"));
      same(await selected(page), "chat", "back on Chat");
      await assertNoOverflow(page);
      for (const w of [375, 360, 320]) {
        await page.setViewportSize({ width: w, height: 700 });
        await assertNoOverflow(page);
        same(await page.locator("[data-dock]").evaluate((el) => [...el.querySelectorAll(".pd-lbl")].every((l) => l.scrollWidth <= l.clientWidth) && el.getBoundingClientRect().right <= innerWidth), true, w + "px: the dock's labels whole");
      }
      await page.screenshot({ path: join(out, "phone-320-dock.png") });
    } finally { await page.context().close(); }
  });
  await step("phone 390px: the round key opens the Outline and closes it again; a tab tapped over the Outline closes it into that tab", async () => {
    const page = await open({ ...PHONE, colorScheme: "light", before: onChat });
    try {
      const key = page.locator("[data-dock] [data-outline-open]");
      await key.tap();
      await page.locator('[data-outline="phone"]').waitFor();
      same(await key.getAttribute("aria-pressed"), "true", "the key while the Outline is open");
      same(await page.locator("[data-dock]").isVisible(), true, "the dock over the Outline");
      await assertNoOverflow(page);
      await page.screenshot({ path: join(out, "phone-dock-outline-light.png") });
      await key.tap();
      await page.locator('[data-outline="phone"]').waitFor({ state: "detached" });
      same(await key.getAttribute("aria-pressed"), "false", "the key once the Outline closed");
      await key.tap();
      await page.locator('[data-outline="phone"]').waitFor();
      await page.locator("[data-dock]").getByRole("tab", { name: /Inbox/ }).tap();
      await page.locator('[data-outline="phone"]').waitFor({ state: "detached" });
      await page.locator('[data-panel="pending"]').waitFor();
      same(await selected(page), "pending", "the tab tapped over the Outline");
    } finally { await page.context().close(); }
  });
  await step("phone 390px top bar: the menu on the left, the Loomr logo centred with the workspace beside it, Settings on the right; no tabs and no Outline up there", async () => {
    const page = await open({ ...PHONE, colorScheme: "light", before: onChat });
    try {
      const bar = page.locator("[data-topbar]");
      await bar.locator('[role="img"][aria-label="Loomr"]').waitFor();
      const t = await bar.evaluate((el) => {
        const r = (s) => el.querySelector(s).getBoundingClientRect(), logo = r('[role="img"][aria-label="Loomr"]'), here = r("[data-here]"), menu = r('[aria-label="Open workspaces"]'), gear = r('[aria-label="Settings"]');
        const group = (Math.min(logo.left, here.left) + Math.max(logo.right, here.right)) / 2;
        return { centred: Math.abs(group - innerWidth / 2) <= 2, order: menu.right <= logo.left && here.right <= gear.left, row: [menu, logo, gear].every((b) => Math.abs(b.top + b.height / 2 - (menu.top + menu.height / 2)) <= 1), tabs: el.querySelectorAll('[role="tab"], [data-outline-open]').length, tall: Math.round(el.getBoundingClientRect().height) };
      });
      same(t, { centred: true, order: true, row: true, tabs: 0, tall: 52 }, "the top bar");
      same(await page.locator('[role="tablist"]').count(), 1, "tablists on a phone (the dock's alone)");
      for (const w of [320, 390]) { await page.setViewportSize({ width: w, height: 760 }); await assertNoOverflow(page); }
    } finally { await page.context().close(); }
  });
  await step("phone 390px dark: the dock wears the dark glass, ink only; reduced motion stills the pill", async () => {
    const page = await open({ ...PHONE, colorScheme: "dark", theme: "dark", reducedMotion: "reduce", before: onChat });
    try {
      await page.locator("[data-dock]").waitFor();
      same(await page.locator("[data-dock] .pd-pill").evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration)), 0, "the pill's transition under reduced motion");
      await assertInkOnly(page, "390 dock dark");
      await settle(page);
      await page.screenshot({ path: join(out, "phone-dock-chat-dark.png") });
      await page.locator("[data-dock]").getByRole("tab", { name: /Inbox/ }).click();
      await page.locator('[data-panel="pending"]').waitFor();
      await settle(page);
      await page.screenshot({ path: join(out, "phone-dock-inbox-dark.png") });
    } finally { await page.context().close(); }
  });
  await step("phone 390px: Focus lives in RadialSwitcher [data-radial-actions] (never Composer), shows hidden count & resting dock cue, persists across tab switch, resets on reload, zero overflow at 320/360/375/390", async () => {
    const page = await open({ ...PHONE, colorScheme: "light", before: onChat });
    try {
      const chatTab = page.locator('[data-dock] [data-tab="chat"]');
      const focusBtn = page.locator(ACTIONS + " [data-chat-focus-toggle]");
      const themeBtn = page.locator(ACTIONS + " [data-radial-theme]");
      const pane = page.locator('section[aria-label="Lead chat"]');
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor();
      await pane.getByText("Worked 50s").waitFor();
      await pane.locator("[data-chat-card]").first().waitFor();
      same(await page.locator("[data-cbox] [data-chat-focus-toggle], [data-composer] [data-chat-focus-toggle]").count(), 0, "Focus toggle removed from Composer");
      same(await page.locator(DOCK).getAttribute("data-focus-on"), null, "resting dock has no focus cue initially");

      await chatTab.click();
      same(await pane.locator('[data-quiet="quiet-tl1"]').isVisible(), true, "tapping active Chat tab does not toggle Focus");
      same(await chatTab.innerText(), "Chat", "Chat tab label stays Chat");

      await setRadialOpen(page, true);
      same(await focusBtn.isVisible(), true, "Focus button visible inside [data-radial-actions]");
      same(await themeBtn.isVisible(), true, "Theme button visible inside [data-radial-actions]");
      same(await focusBtn.innerText(), "Focus", "Focus explicit label");
      same(await themeBtn.innerText(), "Dark", "Theme explicit label");
      same(await focusBtn.getAttribute("aria-pressed"), "false", "aria-pressed false initially");
      same(await focusBtn.getAttribute("aria-label"), "Focus: hide background updates", "default aria-label");
      same(await focusBtn.getAttribute("title"), "Focus: hide background updates", "default title");
      same(await focusBtn.locator("circle").count(), 1, "hollow ring icon initially");
      same(await focusBtn.locator("[data-focus-hidden]").count(), 0, "no hidden count initially");

      await focusBtn.click();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor({ state: "detached" });
      same(await focusBtn.getAttribute("aria-pressed"), "true", "aria-pressed true when Focus active");
      same(await focusBtn.getAttribute("aria-label"), "Focus on \u00b7 show all", "active aria-label");
      same(await focusBtn.getAttribute("title"), "Focus on \u00b7 show all", "active title");
      same(await focusBtn.locator("circle").count(), 2, "double ring + dot icon when Focus active");
      const hidden = Number(await focusBtn.locator("[data-focus-hidden]").innerText());
      same(hidden >= 3, true, "hidden count badge reflects hidden bg rows: " + hidden);
      same(await page.locator(DOCK).getAttribute("data-focus-on"), "true", "radial dock carries data-focus-on=true");
      same(await chatTab.innerText(), "Chat", "PhoneDock Chat tab stays pure nav");
      same(await pane.getByText("O-WEB 现在进展怎么样？").isVisible(), true, "human row visible in Focus");
      same(await pane.getByText("是的，右侧差 1px").isVisible(), true, "human-turn assistant reply visible in Focus");
      same(await pane.locator('[data-quiet="quiet-tl0"]').isVisible(), true, "human-turn tool quiet chip visible in Focus");
      same(await pane.getByText("Worked 50s").count(), 0, "background footer hidden in Focus");
      same((await pane.locator("[data-chat-card]").count()) > 0, true, "bottom pending cards stay visible in Focus");
      await assertNoOverflow(page);
      await assertInkOnly(page, "390 radial focus open");
      await assertAllWhite(page, "390 radial focus open");
      await settle(page);
      await page.waitForTimeout(220);
      await page.screenshot({ path: join(out, "phone-dock-focus-light.png") });
      for (const w of [375, 360, 320]) {
        await page.setViewportSize({ width: w, height: 700 });
        await page.waitForTimeout(200);
        await assertNoOverflow(page);
        same(await focusBtn.isVisible(), true, w + "px: Focus action visible");
        same(await themeBtn.isVisible(), true, w + "px: Theme action visible");
        same(await page.locator("[data-dock]").evaluate((el) => [...el.querySelectorAll(".pd-lbl")].every((l) => l.scrollWidth <= l.clientWidth) && el.getBoundingClientRect().right <= innerWidth), true, w + "px: dock labels whole");
      }
      await page.screenshot({ path: join(out, "phone-320-dock-focus.png") });
      await page.setViewportSize({ width: 390, height: 844 });

      await setRadialOpen(page, false);
      same(await page.locator(DOCK).getAttribute("data-focus-on"), "true", "resting radial dock keeps data-focus-on=true");
      same(await page.locator(DOCK + " .rs-glyph").evaluate((el) => parseFloat(getComputedStyle(el, "::before").opacity)), 1, "resting .rs-glyph inner dot lit");

      await page.locator("[data-dock]").getByRole("tab", { name: /Inbox/ }).click();
      await page.locator('[data-panel="pending"]').waitFor();
      await chatTab.click();
      await pane.locator("[data-composer]").waitFor();
      same(await page.locator(DOCK).getAttribute("data-focus-on"), "true", "returning to Chat keeps Focus resting cue");
      same(await pane.locator('[data-quiet="quiet-tl1"]').count(), 0, "bg rows stay hidden on return to Chat");

      await setRadialOpen(page, true);
      same(await focusBtn.getAttribute("aria-pressed"), "true", "returning to Chat keeps Focus on");
      await focusBtn.click();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor();
      same(await focusBtn.getAttribute("aria-pressed"), "false", "second Focus button click turns Focus off");
      same(await focusBtn.locator("[data-focus-hidden]").count(), 0, "hidden count cleared");
      same(await page.locator(DOCK).getAttribute("data-focus-on"), null, "resting focus cue cleared");
      same(await pane.getByText("Worked 50s").isVisible(), true, "background footer restored");

      await focusBtn.click();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor({ state: "detached" });
      await page.reload();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor();
      same(await page.locator(DOCK).getAttribute("data-focus-on"), null, "Focus is not persisted across reload");
      await setRadialOpen(page, true);
      same(await focusBtn.getAttribute("aria-pressed"), "false", "Focus toggle is off after reload");
    } finally { await page.context().close(); }
  });
  await step("phone 390px: the Inbox dot goes once no card waits", async () => {
    const page = await open({ ...PHONE, colorScheme: "light" });
    try {
      await page.locator("[data-dock]").getByRole("tab", { name: /Inbox/ }).click();
      await page.locator("[data-dock-alert]").waitFor();
      await pickThenConfirm(page.locator('[data-pending-card="WEB-DIST"]'), /提交 web\/dist\/index.html/);
      await page.getByText(/Delivered → t7/).waitFor();
      await pickThenConfirm(page.locator('[data-pending-card="WEB-GPU"]'), /先不上常驻 GPU/);
      await page.getByText(/Delivered → WEB-GPU/).waitFor();
      await page.getByText("No pending decisions").waitFor();
      await page.locator("[data-dock-alert]").waitFor({ state: "detached" });
      same(await page.locator('[data-dock] [data-tab="pending"]').getAttribute("aria-label"), "Inbox", "the Inbox tab with nothing waiting");
    } finally { await page.context().close(); }
  });
  await step("phone 390px dark: radial Focus + Theme actions and resting cue stay ink-only with zero overflow", async () => {
    const page = await open({ ...PHONE, colorScheme: "dark", theme: "dark", before: onChat });
    try {
      const focusBtn = page.locator(ACTIONS + " [data-chat-focus-toggle]");
      const themeBtn = page.locator(ACTIONS + " [data-radial-theme]");
      const pane = page.locator('section[aria-label="Lead chat"]');
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor();
      await setRadialOpen(page, true);
      same(await themeBtn.innerText(), "Light", "dark mode Theme label");
      await focusBtn.click();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor({ state: "detached" });
      same(await focusBtn.getAttribute("aria-pressed"), "true", "dark Focus active");
      same(Number(await focusBtn.locator("[data-focus-hidden]").innerText()) >= 3, true, "dark hidden count visible");
      same(await page.locator(DOCK).getAttribute("data-focus-on"), "true", "dark dock focus cue");
      await assertNoOverflow(page);
      await assertInkOnly(page, "390 radial focus dark");
      await settle(page);
      await page.waitForTimeout(220);
      await page.screenshot({ path: join(out, "phone-dock-focus-dark.png") });
    } finally { await page.context().close(); }
  });
  await step("phone 390px: all-background feed shows empty hint with Show all; decision notes stay visible; sending in Focus stays visible", async () => {
    const runWith = async (initial, fn) => {
      const fdir = mkdtempSync(join(tmpdir(), "loomr-focus-")), ffile = join(fdir, "loomr.db");
      copyLog(file, ffile);
      setRole(ffile, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
      let rows = [...initial];
      const focusHc = { terminals: HC.terminals.filter((t) => t.address === "t1" || t.parent === "t1") };
      const focusExec = async (cmd) => {
        if (cmd[0] === MODFEED && cmd[1] === "feed") return helperOut("feed", { type: "log", agent: "claude", path: "/fake/focus/session.jsonl" }, ...rows.map((r) => ({ type: "row", ...r })));
        if (cmd[0] === MODFEED && cmd[1] === "version") return helperOut("version", { type: "version", commands: ["version", "feed", "send"] });
        if (cmd[0] === "hc" && cmd[1] === "send") { rows = [...rows, { id: "hu" + rows.length, k: "user", text: cmd[3], ts: rows.length + 1 }]; return { code: 0, stdout: "", stderr: "" }; }
        if (cmd[0] === "hc" && cmd[1] === "ls") return { code: 0, stdout: JSON.stringify(focusHc), stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      };
      const fserver = serve({ port: 0, env: { ...serveEnv, FEED_FILE: ffile }, exec: focusExec, chat });
      const page = await open({ ...PHONE, url: "http://127.0.0.1:" + fserver.port, colorScheme: "light", before: onChat });
      try { await fn(page); } finally { await page.context().close(); fserver.stop(true); rmSync(fdir, { recursive: true, force: true }); }
    };
    await runWith([
      { id: "bn1", k: "user", text: "<loomr> X-1 evidence ready (ok)", ts: 1 },
      { id: "ba1", k: "assistant", text: "X-1 logged.", ts: 2 },
      { id: "bf1", k: "footer", text: "12:00 · bg only" },
    ], async (page) => {
      const focusBtn = page.locator(ACTIONS + " [data-chat-focus-toggle]");
      const pane = page.locator('section[aria-label="Lead chat"]');
      await pane.getByText("X-1 logged.").waitFor();
      await setRadialOpen(page, true);
      await focusBtn.click();
      const empty = pane.locator("[data-focus-empty]");
      await empty.waitFor();
      same(await focusBtn.locator("[data-focus-hidden]").innerText(), "3", "hidden count equals all 3 folded bg rows");
      await setRadialOpen(page, false);
      same((await empty.innerText()).replace(/\s+/g, " ").trim(), "Only background updates here Show all", "empty hint text");
      const oneLine = (el) => el.scrollWidth <= el.clientWidth + 1 && el.querySelector("span").getBoundingClientRect().height <= 24 && el.querySelector("button").getBoundingClientRect().height <= 36;
      same(await empty.evaluate(oneLine), true, "390px: empty hint on one line");
      await page.setViewportSize({ width: 320, height: 700 });
      await assertNoOverflow(page);
      same(await empty.evaluate(oneLine), true, "320px: empty hint on one line");
      await page.setViewportSize({ width: 390, height: 844 });
      await pane.locator("[data-focus-show-all]").click();
      await pane.getByText("X-1 logged.").waitFor();
      same(await page.locator(DOCK).getAttribute("data-focus-on"), null, "Show all turns Focus off");

      await setRadialOpen(page, true);
      await focusBtn.click();
      await empty.waitFor();
      await setRadialOpen(page, false);
      await pane.locator("[data-composer]").fill("Hello from Focus");
      await pane.locator("[data-composer]").press("Enter");
      await pane.getByText("Hello from Focus").waitFor();
      same(await empty.count(), 0, "empty hint gone after sending");
      same(await pane.getByText("X-1 logged.").count(), 0, "background row stays hidden after sending");
    });
    await runWith([
      { id: "bg1", k: "user", text: "<loomr> Y-1 evidence ready (ok)", ts: 1 },
      { id: "bga1", k: "assistant", text: "Y-1 background only.", ts: 2 },
      { id: "dn1", k: "user", text: "<loomr> Z-1 BLOCKED:needs_input (A or B?)", ts: 3 },
      { id: "dna1", k: "assistant", text: "Z-1 needs your decision.", ts: 4 },
    ], async (page) => {
      const focusBtn = page.locator(ACTIONS + " [data-chat-focus-toggle]");
      const pane = page.locator('section[aria-label="Lead chat"]');
      await pane.getByText("Y-1 background only.").waitFor();
      await setRadialOpen(page, true);
      await focusBtn.click();
      await pane.getByText("Y-1 background only.").waitFor({ state: "detached" });
      same(await focusBtn.locator("[data-focus-hidden]").innerText(), "2", "hidden count equals 2 bg rows while BLOCKED stays visible");
      same(await pane.getByText("Z-1 needs your decision.").isVisible(), true, "BLOCKED decision turn stays visible in Focus");
    });
  });
  await step("desktop 1440px and 1080px: no radial or phone dock; Focus pill sits cleanly in Chat header outside Composer", async () => {
    const page = await open({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    try {
      const pane = page.locator('section[aria-label="Lead chat"]');
      const focusBtn = pane.locator("[data-chat-bar] [data-chat-focus-toggle]");
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor();
      for (const w of [1440, 1080]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.locator("[data-composer]").waitFor();
        same(await page.locator("[data-dock], [data-topbar], [data-radial]").count(), 0, w + "px: phone chrome and radial absent on desktop");
        same(await page.locator("[data-cbox] [data-chat-focus-toggle], [data-composer] [data-chat-focus-toggle]").count(), 0, w + "px: no Focus toggle inside Composer");
        same(await page.locator('[role="tablist"]').last().locator('[role="tab"]').evaluateAll((els) => els.map((e) => e.dataset.tab).join(" ")), "pending deliverables outline", w + "px: the rail's tabs");
        same(await page.locator("[data-composer]").evaluate((el) => getComputedStyle(el.closest("[data-composer-foot]")).paddingBottom), "18px", w + "px: the composer's foot");
        same(await focusBtn.isVisible(), true, w + "px: Focus pill visible in Chat header");
        same(await focusBtn.innerText(), "Focus", w + "px: Focus pill label");
        await assertNoOverflow(page);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await focusBtn.click();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor({ state: "detached" });
      same(await focusBtn.getAttribute("aria-pressed"), "true", "desktop Focus active");
      same(await focusBtn.locator("circle").count(), 2, "desktop active Focus icon has 2 circles");
      same(Number(await focusBtn.locator("[data-focus-hidden]").innerText()) >= 3, true, "desktop hidden count shown");
      same(await pane.getByText("O-WEB 现在进展怎么样？").isVisible(), true, "desktop human row visible");
      await assertInkOnly(page, "1440 header focus");
      await assertAllWhite(page, "1440 header focus");
      await assertNoOverflow(page);
      await settle(page);
      await page.waitForTimeout(220);
      await page.screenshot({ path: join(out, "desktop-focus-light.png") });
      await focusBtn.click();
      await pane.locator('[data-quiet="quiet-tl1"]').waitFor();
      same(await focusBtn.getAttribute("aria-pressed"), "false", "desktop Focus toggled back off");
    } finally { await page.context().close(); }
  });
};
scenes.mermaid = async () => {
  const FLOW = "flowchart LR\n  A[Intent] --> B{Verify}\n  B -->|Pass| C[Ship]\n  B -->|Fail| D[Fix]";
  const WIDE = "flowchart LR\n  S1[Ingest Events] --> S2[Validate Schema] --> S3[Render Diagram] --> S4[Theme Tokens] --> S5[Smoke Check] --> S6[Merge Main]";
  const BROKEN = "flowchart LR\n  A -->";
  const PARTIAL = "flowchart LR";
  const CHAT_MD = [
    "Architecture overview:",
    "",
    "```mermaid",
    FLOW,
    "```",
    "",
    "Wide pipeline (case-insensitive fence):",
    "",
    "```MERMAID",
    WIDE,
    "```",
    "",
    "Malformed diagram fallback:",
    "",
    "```mermaid",
    BROKEN,
    "```",
    "",
    "Partial header fallback:",
    "",
    "```mermaid",
    PARTIAL,
    "```",
  ].join("\n");
  ORCH_ROWS.t1.push({ id: "a-mermaid", k: "assistant", text: CHAT_MD, ts: A1_TS + 10_000 });
  await feed(["reply", "WEB-UI", "--kind", "progress", "-"], "Thread diagram:\n\n```mermaid\n" + FLOW + "\n```\n\n" + "Extra context. ".repeat(70), worker("t9"));
  const clip = (p) => p.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied = t; } } }));

  for (const [name, opts] of [["desktop", { viewport: { width: 1440, height: 900 }, colorScheme: "light" }], ["phone", { viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true }]]) {
    const phone = name === "phone";
    const page = await open({ ...opts, before: clip });
    try {
      if (phone) await page.locator('[role="tab"][data-tab="chat"]').click();
      const chatPane = page.locator('section[aria-label="Lead chat"]');
      await step(name + " Mermaid: valid Chat flowcharts render inline SVGs in Light & Dark without overflow, toggle Code/Diagram, copy raw source, and fall back cleanly on malformed/partial blocks", async () => {
        const diagrams = chatPane.locator("[data-mermaid-diagram]");
        await diagrams.first().locator("svg").waitFor();
        same(await diagrams.count(), 2, "two valid mermaid diagrams rendered (including uppercase MERMAID)");

        const svg0 = diagrams.first().locator("svg");
        const box0 = await svg0.boundingBox();
        if (!box0 || box0.width < 80 || box0.height < 30) throw new Error("unexpected diagram bbox " + JSON.stringify(box0));
        same(await svg0.locator("rect, path, text").count() > 0, true, "SVG contains rendered shapes and labels");

        // Malformed and partial mermaid blocks stay plain <pre><code> with no [data-mermaid-diagram] / [data-mermaid-toggle].
        const fallbackPres = chatPane.locator('.code-box:not([data-mermaid-box]) pre code.language-mermaid');
        same(await fallbackPres.count(), 2, "malformed and partial blocks fall back to plain <pre><code>");
        same(await fallbackPres.nth(0).isVisible(), true, "malformed block visible as code");
        same(await fallbackPres.nth(1).isVisible(), true, "partial header block visible as code");

        await assertInkOnly(page, name + " mermaid light");
        await assertAllWhite(page, name + " mermaid light");
        await assertNoOverflow(page);

        // Live theme switch Light -> Dark updates SVG colors instantaneously without replacing the SVG node.
        const lightColors = await svg0.evaluate((el) => {
          window.__mermaidSvg = el;
          const rect = el.querySelector("rect");
          return { fg: getComputedStyle(el).color, fill: rect ? getComputedStyle(rect).fill : "" };
        });
        await page.locator('[data-mermaid-diagram]').first().scrollIntoViewIfNeeded();
        await settle(page);
        if (!phone) await page.screenshot({ path: join(out, "desktop-mermaid-light.png") });
        else await page.screenshot({ path: join(out, "phone-mermaid-light.png") });

        // Switch theme to dark via the real theme toggle (desktop header or phone Settings sheet).
        if (phone) {
          await page.locator("[data-settings-open]").click();
          await page.locator('[role="dialog"]').getByLabel("Dark mode").click();
          await page.keyboard.press("Escape");
        } else {
          await page.getByLabel("Dark mode").click();
        }
        const darkState = await svg0.evaluate((el) => {
          const rect = el.querySelector("rect");
          return { sameNode: window.__mermaidSvg === el, dark: document.documentElement.classList.contains("dark"), fg: getComputedStyle(el).color, fill: rect ? getComputedStyle(rect).fill : "" };
        });
        same(darkState.dark, true, "dark class active");
        same(darkState.sameNode, true, "SVG re-themed live without re-rendering");
        if (darkState.fg === lightColors.fg || darkState.fill === lightColors.fill) throw new Error("SVG colors did not update on dark theme: " + JSON.stringify({ lightColors, darkState }));
        await assertInkOnly(page, name + " mermaid dark");
        await assertNoOverflow(page);
        if (!phone) await page.screenshot({ path: join(out, "desktop-mermaid-dark.png") });

        // Toggle Diagram <-> Code and verify raw source copy in both modes.
        const mbox = chatPane.locator("[data-mermaid-box]").first();
        const toggle = mbox.locator("[data-mermaid-toggle]");
        const pre = mbox.locator("pre");
        const copyBtn = mbox.getByRole("button", { name: "Copy code" });
        same(await toggle.textContent(), "Code", "toggle starts as Code");
        same(await diagrams.first().isVisible(), true, "diagram visible initially");
        same(await pre.isVisible(), false, "source hidden initially");

        await page.evaluate(() => { window.__copied = null; });
        await copyBtn.click();
        same(await page.evaluate(() => window.__copied), FLOW, "copy in Diagram mode copies raw Mermaid source");

        await toggle.click();
        same(await toggle.textContent(), "Diagram", "toggle switches to Diagram");
        same(await diagrams.first().isVisible(), false, "diagram hidden in Code mode");
        same(await pre.isVisible(), true, "raw <pre><code> visible in Code mode");
        same((await pre.textContent()).trim(), FLOW, "raw <pre><code> holds exact Mermaid source");

        await page.evaluate(() => { window.__copied = null; });
        await copyBtn.click();
        same(await page.evaluate(() => window.__copied), FLOW, "copy in Code mode copies raw Mermaid source");

        await toggle.click();
        same(await toggle.textContent(), "Code", "toggle switches back to Code");
        same(await diagrams.first().isVisible(), true, "diagram visible again");
        same(await pre.isVisible(), false, "source hidden again");
      });

      await step(name + " Mermaid: Thread view renders inline SVG diagram with toggle and zero overflow", async () => {
        await page.locator('[role="tab"][data-tab="deliverables"]').first().click();
        const card = page.locator('[data-stream-card="WEB-UI"]');
        await card.getByRole("button", { name: /^Show more/ }).first().click();
        const diag = card.locator("[data-mermaid-diagram]").first();
        await diag.locator("svg").waitFor();
        const tgl = card.locator("[data-mermaid-toggle]").first();
        await tgl.scrollIntoViewIfNeeded();
        same(await diag.isVisible(), true, "thread mermaid diagram visible");
        await tgl.click();
        same(await diag.isVisible(), false, "thread mermaid toggled to code");
        same(await card.locator("[data-mermaid-box] pre").first().isVisible(), true, "thread mermaid code visible");
        await tgl.click();
        same(await diag.isVisible(), true, "thread mermaid toggled back to diagram");
        await assertNoOverflow(page);
      });
    } finally {
      await page.context().close();
    }
  }
};
try {
  if (Object.keys(scenes).join() !== SCENES.join()) throw new Error("SCENES lists " + SCENES + ", the scenes are " + Object.keys(scenes));
  await scenes[only]();
} finally {
  await browser.close();
  server.stop(true);
  serverLocal.stop(true);
  serverOrch.stop(true);
  serverDeck.stop(true);
  serverCards.stop(true);
  await chat.close();
  dropDir();
}
check("0 console errors and 0 page errors" + (errors.length ? " · " + errors.join(" | ") : ""), errors.length === 0);
report(checks);
