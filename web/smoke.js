// Headless smoke & geometric regression suite of the built page against a seeded throwaway feed:
// renders the Inbox | Threads workbench (Chat | Inbox | Threads on a phone, no OKR tab), streams a chat turn, peeks a terminal,
// answers blocked cards (including long-copy options), snoozes 1d/3d with auto-rebound, quotes a thread into the Lead composer,
// filters Threads by search, quotes a message inline (hover Quote / selection pill → "Re" chip → a minimal Re [HH:MM] "anchor" — text send),
// asserts zero horizontal overflow / zero right-edge clipping / zero bounding-box overlap at 1440px, 1280px, 1080px, 1040px, 390px, 375px, 360px and 320px,
// the Chat bar: no project picker on a phone or beside an open rail, no bar at all over a phone's lone session,
// card footers whole inside their cards, and paper-and-ink only (no blue anywhere; a tiny red / green status dot is the one hue),
// sticks the chat to the bottom only while the reader is there (a ↓ pill otherwise; each capsule and tab keeps its scroll),
// grows the composer to ~5 lines then scrolls inside, shows a send at once (a failed one keeps an inline Retry),
// opens light-first (neutral paper canvas, white sheet) even under a dark system, toggles light/dark themes, and fails on any console error or page error. Screenshots land in argv[2] (default /tmp/loomr-web-deliv-shots).
// Chat: alpha has one real Lead (t1 agy, guarded, with workers) and two plain sessions (t2 claude, t2qm agy), which are never
// labelled Lead; beta's lone agent (t4) is a plain session too. The Chat tab reads /api/orch/list, polls
// /api/orch/feed (ETag 304s) for the faked flockbook-modfeed rows, folds quiet chips, sends via /api/orch/send (hc send) and
// switches capsules; a second server whose hc lists no orchestrator proves the fallback to the local /api/chat/* session.
// Lead mode runs on its own server and feed copy, where beta (no Lead) holds a blocked thread and gamma has a thread but no agent.
// Chat pending cards run on a third server and feed copy (alpha: three blocked threads, beta: one): the Inbox's cards inside the
// chat flow, the chat's own project only, side by side in one swipeable lane, gone from Chat and Inbox at once when settled.
// Pictures: the faked modfeed has `picture` (feed --pictures rows carry pics, `picture` writes real PNGs), so row thumbnails
// load through the /api/orch/pic allowlist and open a lightbox; the composer uploads (picker, paste, drop) into a throwaway
// HERDR_HOME paste folder and sends image-only and text+image messages as Herdr's withFiles text.
// Uses Playwright's cached chrome-headless-shell (never the user's Chrome, so no keychain prompt); CHROME_PATH overrides.
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { run } from "../cli/feed.js";
import { serve } from "../cli/serve.js";
import { chatHub, spawnAgent } from "../cli/chat.js";
import { setRole } from "../cli/guard.js";
import { hhmm } from "./src/quote.js";

const out = process.argv[2] ?? "/tmp/loomr-web-deliv-shots";
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), "loomr-web-feed-"));
const file = join(dir, "feed-v2.jsonl");
const env = { FEED_FILE: file, FEED_AUTHOR: "orch", FEED_TERMINAL: "t1", FEED_LIVE: "t6,t7,t9" };
// The server reads liveness and runtime status from the hc fixture (no FEED_LIVE), so terminal_status reaches the page.
const MODFEED = "/fake/flockbook-modfeed";
const HERDR = join(dir, "herdr"), PASTE = join(HERDR, "flockbook", "paste");
const { FEED_LIVE: _seedOnly, ...seedless } = env, serveEnv = { ...seedless, FLOCKBOOK_MODFEED: MODFEED, HERDR_HOME: HERDR };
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
  { address: "t1", agent: "antigravity", cwd: "/Users/me/alpha", state: "live", status: "idle", turn: 40, where: "alpha / 1" },
  { address: "t2", agent: "claude-code", cwd: "/Users/me/alpha", state: "live", status: "working", turn: 7, where: "alpha / 6" },
  { address: "t2qm", agent: "antigravity", cwd: "/Users/me/alpha", state: "live", status: "idle", turn: 2, where: "alpha / 7" },
  { address: "t9", name: "claude-web-ui", agent: "claude-code", parent: "t1", cwd: "/Users/me/alpha-web-ui", state: "live", status: "working", turn: 12, where: "alpha / web-ui" },
  { address: "t8", name: "vite-dev", agent: "node", parent: "t9", cwd: "/Users/me/alpha-web-ui/web", state: "live", turn: 0, where: "alpha / web-ui" },
  { address: "t6", name: "claude-web-perm", agent: "claude-code", parent: "t1", cwd: "/Users/me/alpha-web-perm", state: "live", status: "blocked", turn: 4, where: "alpha / 5" },
  { address: "t7", name: "claude-web-dist", agent: "claude-code", parent: "t1", cwd: "/Users/me/alpha-web-dist", state: "live", status: "done", turn: 3, where: "alpha / 2" },
  { address: "t5", agent: "zsh", cwd: "/Users/me/alpha", state: "live", turn: 0, where: "alpha / 3" },
  { address: "t4", name: "beta-docs", agent: "claude-code", cwd: "/Users/me/beta", state: "live", status: "done", turn: 2, where: "beta / 1" },
  { address: "t3", agent: "claude-code", cwd: "/Users/me/alpha", state: "exited", where: "alpha / 4" },
  { address: "t11", name: "release-notes", agent: "claude-code", parent: "t3", cwd: "/Users/me/alpha", state: "live", status: "idle", turn: 1, where: "alpha / 8" }, // its parent is gone: an independent session
] };
// The live orchestrators' structured conversations, as flockbook-modfeed would stream them; hc send to one appends the turn
// and its answer, like the real orchestrator replying in Herdr. t4 (beta) is live but unknown to modfeed: an error row.
const O_WEB = "## O-WEB 进展\n\n- **WEB-UI** LIVE @t9：四格已接上，正在调暗色边框\n- **WEB-DIST** 待你拍板：产物是否入库（推荐提交 `web/dist/index.html`）\n- **WEB-API** ✓ 已验证\n- **WEB-PATH** 改在 `/Users/me/alpha-web-ui/web/src/components/OrchestratorCapsuleStrip.jsx`，见 https://example.com/loomr/very/long/path/that/never/breaks/anywhere\n\n```sh\nloomr okr --repo alpha\n```\n\n详见 [预览](https://example.com/loomr)。";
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
let failNextSend = false, expect502 = false; // set: the next hc send to an orchestrator fails once (an offline Herdr), so the inline Retry shows
const hcExec = (hc) => async (cmd) => {
  if (cmd[0] === MODFEED) return modfeedCmd(cmd);
  if (failNextSend && cmd[0] === "hc" && cmd[1] === "send" && ORCH_ROWS[cmd[2]]) { failNextSend = false; return { code: 1, stdout: "", stderr: "herdr-core is not running" }; }
  if (cmd[0] === "hc" && cmd[1] === "send" && cmd.length === 4 && ORCH_ROWS[cmd[2]]) orchSend(cmd[2], cmd[3]);
  return cmd[1] === "read" ? { code: 0, stdout: TERM, stderr: "" } : cmd[1] === "ls" ? { code: 0, stdout: JSON.stringify(hc), stderr: "" } : { code: 0, stdout: "", stderr: "" };
};
const exec = hcExec(HC);
// Same desk without any live top-level agent: Chat falls back to the local /api/chat/* orchestrator.
const execLocal = hcExec({ terminals: HC.terminals.filter((t) => t.parent || t.agent === "zsh") });
const feed = async (args, input = "", as = {}, runExec = exec) => {
  const r = await run(args, { env: { ...env, ...as }, exec: runExec, stdin: () => input });
  if (r.code !== 0) throw new Error("seed " + args.join(" ") + ": " + (r.err || r.out));
};
const worker = (t) => ({ FEED_AUTHOR: "worker:" + t, FEED_TERMINAL: t });

await feed(["post", "--repo", "alpha", "--okr", "--thread", "O-WEB", "--title", "把 Loomr Web 工作台做到产品级质感（信息架构瘦身、零溢出与暗亮色一致精致）", "--body", "React 19 + Vite + Tailwind v4 + shadcn/ReUI"]);
// Five older deliverables with links, so Recent holds 7 rows: 5 shown, then Show more.
for (let i = 1; i <= 5; i++) {
  await feed(["post", "--repo", "alpha", "--thread", "DELIV-" + i, "--title", "交付物分组回归样本 " + i]);
  await feed(["reply", "DELIV-" + i, "--kind", "evidence", "--cmd", "bun run build", "--exit", "0", "--head", "d" + i + "0000000000", "--summary", "样本成果 " + i, "--url", "https://example.com/loomr/deliv-" + i, "-"], "样本 " + i, worker("t3"));
}
await feed(["post", "--repo", "alpha", "--parent", "O-WEB", "--thread", "WEB-UI", "--title", "React + Vite 重做工作台：统一顶栏与三栏节奏、消除重复项目选择器", "--body", "-"], "用 **React 19 + Vite** 重做工作台：\n\n- 对话、待决、OKR、动态四格\n- 单文件产物内联进 `loomr serve`");
await feed(["dispatch", "WEB-UI", "--worker", "claude-web-ui", "--terminal", "t9", "--accept", "照完成标准贴证据"]);
await feed(["reply", "WEB-UI", "--kind", "progress", "-"], "对话、待决、OKR、动态四格已接上 **/api/state**，正在调暗色边框。", worker("t9"));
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
await feed(["verify", "--repo", "alpha", "--head", "abc1234def5678", "--cmd", "bun test", "--exit", "0"]);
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
  { ts: ts(8), role: "assistant", text: "## O-WEB 进展\n\n- **WEB-UI** LIVE @t9：四格已接上，正在调暗色边框\n- **WEB-DIST** 待你拍板：产物是否入库（推荐提交 `web/dist/index.html`）\n- **WEB-API** ✓ 已验证\n\n```sh\nloomr okr --repo alpha\n```\n\n详见 [预览](https://example.com/loomr)。" },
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
const fileOrch = join(dir, "orch-mode", "feed-v2.jsonl"), HC_ORCH = { terminals: HC.terminals }, readOrch = hcExec(HC_ORCH);
const execOrch = async (cmd) => (cmd[0] === "hc" && cmd[1] === "send" ? { code: 0, stdout: "", stderr: "" } : readOrch(cmd));
copyFileSync(file, fileOrch);
await feed(["post", "--repo", "beta", "--thread", "BETA-ASK", "--title", "beta 没有 Lead 的待决"], "", { FEED_FILE: fileOrch }, execOrch);
await feed(["reply", "BETA-ASK", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", "发", "--option", "不发", "--recommend", "发", "-"], "要不要发？", { FEED_FILE: fileOrch }, execOrch);
setRole(fileOrch, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
const serverOrch = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileOrch }, exec: execOrch, chat });
await feed(["post", "--repo", "gamma", "--thread", "GAMMA-IDEA", "--title", "gamma has no agent yet"], "later", { FEED_FILE: fileOrch }, execOrch);
const baseOrch = "http://127.0.0.1:" + serverOrch.port;

// The Chat's pending lane: a copy of the same feed with a third blocked thread in alpha and one in beta; its sends are kept apart.
mkdirSync(join(dir, "chat-pending"));
const fileDeck = join(dir, "chat-pending", "feed-v2.jsonl"), deckEnv = { FEED_FILE: fileDeck }, readDeck = hcExec(HC), deckSends = [];
const execDeck = async (cmd) => { if (cmd[0] === "hc" && cmd[1] === "send") { deckSends.push([cmd[2], cmd[3]]); return { code: 0, stdout: "", stderr: "" }; } return readDeck(cmd); };
copyFileSync(fileOrch, fileDeck);
await feed(["post", "--repo", "alpha", "--thread", "WEB-NAME", "--title", "新入口叫什么名字"], "", deckEnv, execDeck);
await feed(["reply", "WEB-NAME", "--kind", "blocked", "--blocked-kind", "needs_input", "-"], "没有候选项，直接写一个名字就行。", deckEnv, execDeck);
setRole(fileDeck, "S-guard", true, { terminal: "t1", agent: "antigravity", repo: "alpha" });
const serverDeck = serve({ port: 0, env: { ...serveEnv, FEED_FILE: fileDeck }, exec: execDeck, chat });
const baseDeck = "http://127.0.0.1:" + serverDeck.port;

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
const open = async ({ theme, url = base, ...opts }) => {
  const ctx = await browser.newContext({ deviceScaleFactor: 2, ...opts });
  if (theme) await ctx.addInitScript((m) => localStorage.setItem("loomr.theme", m), theme);
  const page = await ctx.newPage();
  // The one 502 the smoke provokes on purpose (a send while Herdr is down, then Retry) is the only expected error.
  page.on("console", (m) => { if (m.type() === "error" && !(expect502 && /status of 502/.test(m.text()))) errors.push("console: " + m.text()); else if (m.type() === "error") expect502 = false; });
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

// Ink only: every rendered colour is a grey step (paper, ink, hairlines); the hues allowed are a tiny red / green status dot and the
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

try {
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
  await step("desktop right column has exactly 2 tabs: Inbox | Threads (no OKR, no feed)", async () => {
    const tabs = await page.getByRole("tab").allInnerTexts();
    const names = tabs.map((t) => t.replace(/\d+/g, "").trim());
    if (names.join("|") !== "Inbox|Threads") throw new Error("tabs are " + names.join("|"));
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
    if ((await chatPane.locator("[data-chat-status]").innerText()).trim() !== "Live") throw new Error("status should read Live for an idle orchestrator");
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
    if ((await chatPane.locator("[data-chat-status]").innerText()).trim() !== "Working") throw new Error("t2 should read Working");
    if ((await page.evaluate(() => localStorage.getItem("loomr.orch.alpha"))) !== "t2") throw new Error("pick not remembered");
    if ((await page.getByLabel("Message Session · claude").getAttribute("placeholder")) !== "Message Session · claude…") throw new Error("t2 placeholder");
    await chatPane.getByRole("radio", { name: "Lead · agy" }).click();
    await page.locator('[data-chat-mode="herdr"][data-orch="t1"]').waitFor();
    await chatPane.getByText("收到：截图前最后确认一下？").waitFor();
  });
  // The chat viewport's scroll geometry: gap is the distance from the bottom edge.
  const chatGeo = (p) => p.locator('section[aria-label="Lead chat"] [data-scroll-viewport]').evaluate((v) => ({ top: v.scrollTop, gap: v.scrollHeight - v.scrollTop - v.clientHeight, h: v.clientHeight }));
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
    await page.locator('[data-deliverable-group="inProgress"]').waitFor();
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
    failNextSend = true; expect502 = true;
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
  await step("rail: a single grey row follows what is on screen (Lead, worker, session, a session in the Chat, All), never the open workspace", async () => {
    await rail.locator("[data-orchestrator]").click();
    await greyIs(tree, "t1", "Lead picked");
    await rail.locator('[data-terminal="t9"]').click();
    await tree.locator('section[data-worker="t9"]').waitFor();
    await greyIs(tree, "t9", "worker");
    await rail.locator('[data-terminal="t11"]').click();
    await tree.locator('section[data-worker="t11"]').waitFor();
    await greyIs(tree, "t11", "session");
    await rail.locator('[data-terminal="t2"]').click();
    await tree.locator('[data-chat-mode="herdr"][data-orch="t2"]').waitFor();
    await greyIs(tree, "t2", "a plain session in the Chat");
    if (await tree.evaluate(() => localStorage.getItem("loomr.repo"))) throw new Error("picking an agent left All Workspaces");
    await rail.locator('[data-space="*"]').click();
    await greyIs(tree, "*", "All");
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
    await scopeIs("", "folding alpha");
    await greyIs(tree, null, "the viewed worker is folded away");
    await chevron("alpha").click();
    await rail.locator('[data-folder="alpha"]').waitFor();
    await tree.locator('section[data-worker="t7"]').waitFor();
    await scopeIs("", "unfolding alpha");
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

  // Lead mode: the rail narrowed to the Leads and their workers; the Inbox and All Workspaces never lose a decision.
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
  const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ": " + JSON.stringify(got) + ", want " + JSON.stringify(want)); };
  const until = async (read, want, what) => { const end = Date.now() + 3000; let got = await read(); while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) { await om.waitForTimeout(50); got = await read(); } same(got, want, what); };
  const railBadge = (sel) => omRail.locator(sel).first().evaluate((e) => { const b = e.matches("[data-alert]") ? e : e.querySelector("[data-alert]"); return b ? b.textContent : null; });
  const fullRowsOpen = (spaces) => spaces === "*:- alpha:true beta:true gamma:false";
  let fullRail, fullInbox, fullTab;
  await step("rail badges: a red ! ends each blocked row, folds and workspaces carry the count, calm rows none; an empty workspace starts folded and opens by hand", async () => {
    await omRail.locator('[data-terminal="t11"]').waitFor();
    await om.locator('[data-pending-card="BETA-ASK"]').waitFor();
    const rows = () => omRail.evaluate((el) => [...el.querySelectorAll(".srow[data-terminal], .srow[data-orch-row]")].filter((r) => r.querySelector("[data-alert]")).map((r) => r.dataset.terminal ?? r.dataset.orchRow).join(" "));
    same([await rows(), await railBadge('[data-space="alpha"]'), await railBadge('[data-space="beta"]'), await railBadge('[data-space="gamma"]'), await railBadge('[data-space="*"]')], ["t6 t7", "! 3", "!", null, "! 4"], "the badges");
    const look = await omRail.locator('[data-space="alpha"] [data-alert]').evaluate((b) => { const row = b.closest(".srow").getBoundingClientRect(), r = b.getBoundingClientRect(), cs = getComputedStyle(b); return { right: Math.round(row.right - r.right), h: r.height, bg: cs.backgroundColor, ink: cs.color, weight: cs.fontWeight }; });
    same(look, { right: 12, h: 16, bg: "rgb(214, 51, 74)", ink: "rgb(255, 255, 255)", weight: "700" }, "alpha's badge");
    await omRail.locator('[data-fold="orch:t1"]').click();
    await omRail.locator('[data-terminal="t6"]').waitFor({ state: "detached" });
    same([await railBadge('[data-count="orch:t1"]'), await rows()], ["! 2", "t1"], "the folded Lead answers for its two blocked workers");
    await omRail.locator('[data-space-fold="alpha"]').click();
    await omRail.locator('[data-folder="alpha"]').waitFor({ state: "detached" });
    same(await railBadge('[data-space="alpha"]'), "! 3", "a folded workspace keeps its count");
    await omRail.locator('[data-space-fold="gamma"]').click();
    await omRail.locator('[data-folder="gamma"]').waitFor();
    await omRail.locator('[data-space-fold="gamma"]').click();
    await omRail.locator('[data-folder="gamma"]').waitFor({ state: "detached" });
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
    same([await railBadge('button[aria-label^="Lead mode"]'), fullRowsOpen((await railRows()).spaces)], [null, true], "nothing hidden, beta open, gamma folded");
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

  const composer = page.getByLabel("Ask Lead");
  const quoteSays = async (b, want) => { // the label, its icon and an unmoving width
    const end = Date.now() + 3000, read = () => b.evaluate((e) => [e.innerText.trim(), e.dataset.quoted === "true"]);
    let got = await read();
    while (got[0] !== want && Date.now() < end) { await page.waitForTimeout(40); got = await read(); }
    if (got[0] !== want || got[1] !== (want === "Quoted")) throw new Error("Quote button reads " + JSON.stringify(got) + ", want " + want);
  };
  await step("Inbox Quote fills the Lead composer with the thread's context, closes a worker view, and focuses it", async () => {
    await page.locator('[data-terminal="t9"]').click();
    await page.locator('section[data-worker="t9"]').waitFor();
    await page.getByRole("tab", { name: /Inbox/ }).click();
    const pendingQuote = page.locator('[data-pending-card="WEB-DIST"] [data-cite]');
    await pendingQuote.click();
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
  const snoozeOf = () => page.evaluate(() => JSON.parse(localStorage.getItem("loomr.snooze") || "{}"));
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
  await step("an expired snooze rebounds to Inbox by itself, also after a reload", async () => {
    await page.evaluate(() => localStorage.setItem("loomr.snooze", JSON.stringify({ "WEB-DIST": Date.now() + 2500 })));
    await page.reload();
    await page.locator('[data-pending-card="WEB-GPU"]').waitFor();
    if (await page.locator('[data-pending-card="WEB-DIST"]').count()) throw new Error("snoozed card still in Inbox after reload");
    await page.locator('[data-pending-card="WEB-DIST"]').waitFor({ timeout: 8000 });
    if (Object.keys(await snoozeOf()).length) throw new Error("expired entry kept");
  });
  await step("Threads tab: deliverableGroups (only Active expanded; Recent folded to one header until clicked, then 5 rows + Show more; rest folded), verified rows show ✓ and their card names the past worker without repeating Verified, an unfolded card collapses by its chevron, batched history (10 + Older), full-history search, Quote, open link, long body expand, inline reply, zero overflow", async () => {
    await page.getByRole("tab", { name: /Threads/ }).click();
    await page.getByPlaceholder("Search threads…").waitFor();
    const recent = page.locator('[data-deliverable-group="recent"]');
    // Finished work never reads as open work: Recent starts as one folded header row, like Snoozed/Older.
    const recentToggle = recent.locator('[data-group-toggle="recent"]');
    if ((await recentToggle.getAttribute("aria-expanded")) !== "false") throw new Error("Recent should start folded");
    if (await recent.locator("[data-stream-card]").count()) throw new Error("folded Recent leaks rows");
    if (!/^Recent \(7\)$/.test((await recentToggle.innerText()).trim())) throw new Error("Recent header reads " + (await recentToggle.innerText()));
    const firstGroup = await page.locator("[data-deliverable-group]").first().getAttribute("data-deliverable-group");
    if (firstGroup !== "inProgress") throw new Error("Active should lead the Threads tab, got " + firstGroup);
    await recentToggle.click();
    if ((await recentToggle.getAttribute("aria-expanded")) !== "true") throw new Error("Recent should open on click");
    if ((await recent.locator("[data-stream-card]").count()) !== 5) throw new Error("Recent should show 5 rows once opened");
    await recent.locator('[data-group-more="recent"]').getByText("Show more", { exact: true }).click();
    if ((await recent.locator("[data-stream-card]").count()) !== 7) throw new Error("Show more should reveal all 7 rows");
    await recent.getByRole("button", { name: "Show less", exact: true }).click();
    for (const k of ["stalled", "snoozed", "archived"]) if (await page.locator(`[data-deliverable-group="${k}"] [data-stream-card]`).count()) throw new Error(k + " should be folded");
    // Non-Active rows are one line by default: title + status dot + time, no body, links or actions.
    if ((await recent.locator('[data-compact="row"]').count()) !== 5) throw new Error("Recent rows should all be compact by default");
    if (await recent.locator("[data-cite], [data-pin], [data-stream-latest], [data-history-toggle], [data-unsnooze]").count()) throw new Error("compact rows leak body/links/actions");
    for (const h of await recent.locator('[data-compact="row"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) if (h > 48) throw new Error("compact row is not one line: " + h + "px");
    const titleClip = await recent.locator('[data-compact-row="WEB-HIST"] [data-row-title]').evaluate((el) => ({ ws: getComputedStyle(el).whiteSpace, of: getComputedStyle(el).textOverflow }));
    if (titleClip.ws !== "nowrap" || titleClip.of !== "ellipsis") throw new Error("compact title should truncate on one line: " + JSON.stringify(titleClip));
    // Active keeps full cards; a worker whose terminal hc reports blocked badges a loud Blocked instead of Live.
    const active = page.locator('[data-deliverable-group="inProgress"]');
    if (await active.locator('[data-compact="row"]').count()) throw new Error("Active must not fold to rows");
    const perm = active.locator('[data-stream-card="WEB-PERM"] [data-terminal-blocked="t6"]');
    if ((await perm.innerText()).trim() !== "Blocked") throw new Error("terminal-blocked badge reads " + (await perm.innerText()));
    const permDot = await perm.evaluate((el) => { const d = el.parentElement.querySelector(".dot"); return d ? getComputedStyle(d).backgroundColor : ""; });
    const [pr, pg, pb] = (permDot.match(/[\d.]+/g) ?? []).map(Number);
    if (!(pr > 150 && pr > pg * 1.5 && pr > pb * 1.2)) throw new Error("terminal-blocked status dot is not red: " + permDot);
    const permInk = await perm.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).fontWeight]);
    if (chroma(permInk[0]) > 0.06 || Number(permInk[1]) < 500) throw new Error("terminal-blocked label should be weighted ink, not colour: " + permInk.join(" "));
    if ((await active.locator('[data-stream-card="WEB-UI"] [data-task-status]').innerText()).trim() !== "Live") throw new Error("a working terminal should stay Live");
    await page.locator('[data-deliverable-group="inProgress"]').evaluate((el) => el.closest("[data-scroll-viewport]").scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(out, "desktop-compact-threads.png") });
    // Clicking a row opens the full card in place; clicking its head again folds it back.
    // WEB-API is VERIFIED with no live terminal: its row shows a ✓ (no dot), its card a plain @t3 nobody can click, its Quote no (@t3).
    if ((await recent.locator('[data-compact-row="WEB-API"] [data-verified-mark]').innerText()).trim() !== "✓") throw new Error("verified row should show ✓");
    await recent.locator('[data-compact-row="WEB-API"]').click();
    await recent.locator('[data-stream-card="WEB-API"][data-compact="open"] [data-cite]').waitFor();
    const apiCard = recent.locator('[data-stream-card="WEB-API"]');
    const past = apiCard.locator("[data-card-foot] [data-past-worker]");
    if ((await past.innerText()).trim() !== "@t3") throw new Error("verified card should name who ran it, reads " + (await past.innerText()));
    if (await past.evaluate((e) => Boolean(e.closest("button, a")))) throw new Error("a dead terminal must not be clickable");
    if (await apiCard.locator("[data-verified-mark]").count() || /✓|verified/i.test(await apiCard.locator("[data-card-foot]").innerText())) throw new Error("the footer repeats Verified");
    if (((await apiCard.innerText()).match(/verified/gi) ?? []).length !== 1) throw new Error("Verified should be said once: " + (await apiCard.innerText()));
    await assertCardFoot(page);
    await apiCard.locator("[data-cite]").click();
    await quoteSays(apiCard.locator("[data-cite]"), "Quoted");
    await page.screenshot({ path: join(out, "desktop-verified-card.png") });
    await quoteSays(apiCard.locator("[data-cite]"), "Quote");
    await valueOf(composer, 'Re: "HTTP API 契约回归" (WEB-API): ');
    await composer.fill("");
    await recent.locator('[data-stream-card="WEB-API"] [data-compact-row="WEB-API"][aria-expanded="true"]').click();
    await recent.locator('[data-stream-card="WEB-API"][data-compact="row"]').waitFor();
    await recent.locator('[data-compact-row="WEB-API"]').click();
    const collapse = apiCard.getByRole("button", { name: "Collapse", exact: true });
    if ((await collapse.getAttribute("title")) !== "Collapse") throw new Error("the collapse button has no tooltip");
    const corner = await collapse.evaluate((e) => { const b = e.getBoundingClientRect(), c = e.closest("article").getBoundingClientRect(); return [c.right - b.right, b.top - c.top]; });
    if (corner.some((d) => d < 0 || d > 20)) throw new Error("the collapse button is not in the card's top-right corner: " + corner);
    await collapse.click();
    await recent.locator('[data-stream-card="WEB-API"][data-compact="row"]').waitFor();
    if (await page.locator('[data-deliverable-group="inProgress"] [data-collapse]').count()) throw new Error("an Active card has nothing to collapse to");
    await recent.locator('[data-compact-row="WEB-HIST"]').click();
    await recent.locator('[data-stream-card="WEB-HIST"][data-compact="open"]').waitFor();
    const link = page.locator('[data-stream-card="WEB-HIST"] [data-pin] a[href]').first();
    if ((await link.getAttribute("href")) !== "https://example.com/loomr/stars-preview") throw new Error("WEB-HIST open link href " + (await link.getAttribute("href")));
    await composer.fill("先看这个");
    await page.locator('[data-stream-card="WEB-HIST"] [data-cite]').click();
    await valueOf(composer, '先看这个\nRe: "前十明星候选页与动态历史批加载回归" (WEB-HIST): ');
    if (!(await composer.evaluate((el) => el === document.activeElement))) throw new Error("composer not focused after Threads Quote");
    await composer.fill("");
    await page.locator('[data-deliverable-group="inProgress"] [data-stream-card="WEB-UI"]').waitFor();
    await page.locator('[data-deliverable-group="recent"] [data-stream-card="WEB-HIST"]').waitFor();
    await page.locator('[data-deliverable-group="recent"] [data-stream-card="WEB-API"]').waitFor();
    // Every visible card appears strictly once (14-event WEB-HIST occupies 1 card) and non-live OPEN threads stay folded by default.
    const ids = await page.locator("[data-stream-card]").evaluateAll((els) => els.map((e) => e.getAttribute("data-stream-card")));
    if (ids.length !== new Set(ids).size) throw new Error("duplicate stream cards: " + ids.join(","));
    if (ids.filter((x) => x === "WEB-HIST").length !== 1) throw new Error("WEB-HIST should occupy 1 card");
    if (ids.includes("BETA-DOCS")) throw new Error("BETA-DOCS (no live worker, no link) should be folded by default");
    const histCard = page.locator('[data-stream-card="WEB-HIST"]');
    await histCard.locator("[data-stream-latest]").getByText("前十明星候选页做完了").waitFor();
    await assertNoOverflow(page);
    await page.getByPlaceholder("Search threads…").scrollIntoViewIfNeeded();
    await page.locator('[data-deliverable-group="inProgress"]').evaluate((el) => el.closest("[data-scroll-viewport]").scrollTo(0, 0));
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
    await page.waitForTimeout(100);
    const hitIds = await page.locator("[data-stream-card]").evaluateAll((els) => els.map((e) => e.getAttribute("data-stream-card")));
    if (hitIds.length !== 1 || hitIds[0] !== "WEB-HIST") throw new Error("expected only WEB-HIST on history search, got " + hitIds.join(","));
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
    await page.waitForTimeout(100);
    await page.locator('[data-stream-card="BETA-DOCS"]').getByText("整理 README 的安装段落").waitFor();
    await page.getByLabel("Clear search").click();
    await histCard.locator("[data-stream-latest]").getByText("前十明星候选页做完了").waitFor();
    // Expanding the folded section reveals BETA-DOCS and long body expand still works.
    await page.locator('[data-group-toggle="queued"]').click();
    await page.locator('[data-stream-card="BETA-DOCS"]').getByText("整理 README 的安装段落").waitFor();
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

  // 1280×800 MacBook laptop viewport: 3 columns, zero overflow, single-line status, long options & Threads checks.
  const lap1280 = await open({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", theme: "dark" });
  await step("1280×800 dark: 3 columns, long pending options, and Threads pass geometric checks", async () => {
    await lap1280.locator('[data-cols="3"]').waitFor();
    await lap1280.locator('[data-pending-card="WEB-GPU"]').getByText("向量模型要不要上常驻 GPU").waitFor();
    await assertNoOverflow(lap1280);
    await assertSingleLineChrome(lap1280);
    await assertLongDecisionGeometry(lap1280, "WEB-GPU");
    await lap1280.getByRole("tab", { name: /Threads/ }).click();
    await lap1280.locator('[data-group-toggle="recent"]').click(); // Recent starts folded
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
    await lapDark.locator('[data-group-toggle="recent"]').click(); // Recent starts folded
    await lapDark.getByPlaceholder("Search threads…").waitFor();
    await lapDark.locator('[data-compact-row="WEB-HIST"]').click();
    await lapDark.locator('[data-stream-card="WEB-HIST"] [data-cite]').waitFor();
    await lapDark.getByRole("link", { name: "https://example.com/loomr/stars-preview" }).first().waitFor();
    await assertNoOverflow(lapDark);
    await assertSingleLineChrome(lapDark);
    await lapDark.mouse.move(0, 0);
    await lapDark.screenshot({ path: join(out, "laptop-1080-dark-deliverables.png") });
    await lapDark.getByLabel("Search threads").fill("整理 README");
    await lapDark.locator('[data-stream-card="BETA-DOCS"]').waitFor();
    if ((await lapDark.locator("[data-stream-card]").count()) !== 1) throw new Error("search should leave only BETA-DOCS");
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
    await lapLight.locator('[data-group-toggle="recent"]').click(); // Recent starts folded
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
      await p.locator('[data-deliverable-group="inProgress"]').waitFor();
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
  await step("phone Chat & Threads tabs fit cleanly with zero overflow", async () => {
    await phone.getByRole("tab", { name: /Threads/ }).click();
    await phone.locator('[data-group-toggle="recent"]').click(); // Recent starts folded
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
    if (/WEB-PATH|loomr okr|example\.com/.test(sends.at(-1)[1])) throw new Error("the long answer was pasted back");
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
      if ((await p.locator("[data-here]").innerText()).trim() !== "alpha") throw new Error("the top row does not name the chat's project: " + (await p.locator("[data-here]").innerText()));
      const clipped = await p.locator("[data-here]").evaluate((el) => { const t = el.firstChild, was = t.data, cut = () => el.scrollWidth > el.clientWidth; const a = cut(); t.data = "nawaban"; const b = cut(); t.data = was; return [a, b]; });
      if (clipped.some(Boolean)) throw new Error("the phone's only project name is cut at 390px beside the Inbox count: alpha, nawaban " + clipped);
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

  await step("a failing modfeed poll keeps the conversation: no 'Herdr feed unavailable' under it, a quiet Retrying status, Live again after", async () => {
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
    await pane.locator("[data-chat-status]", { hasText: /Live|Working/ }).waitFor({ timeout: 8000 });
    await p.context().close();
  });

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
  await step("Chat pending cards: nothing is picked at first, a pick sends nothing, Confirm sends the last pick; a confirmed card leaves Chat and Inbox before the reply returns, also when the Inbox is scoped elsewhere; a failed send brings it back; the last one settled by the orchestrator leaves no trace", async () => {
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
    // A pick outlives a poll, but never the question it was made for: the same options asked again start unpicked.
    const polled = () => deck.waitForResponse((r) => r.url().includes("/api/state") && r.status() === 200);
    await card("WEB-GPU").locator('[data-recommended="true"]').click();
    let next = polled();
    await feed(["reply", "WEB-GPU", "--kind", "progress", "-"], "still waiting", deckEnv, execDeck);
    await next; await deck.waitForTimeout(200);
    await picksAre(card("WEB-GPU"), LONG_OPT_B, "a pick after a poll");
    next = polled();
    await feed(["reply", "WEB-GPU", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "--option", LONG_OPT_A, "--option", LONG_OPT_B, "--recommend", LONG_OPT_B, "-"], "asked again", deckEnv, execDeck);
    await next; await deck.waitForTimeout(200);
    await picksAre(card("WEB-GPU"), null, "the question asked again");
    await feed(["reply", "WEB-GPU", "--kind", "decision", "--role", "orchestrator", "先不上"], "", deckEnv, execDeck);
    await card("WEB-GPU").waitFor({ state: "detached", timeout: 8000 });
    if (await deck.locator("[data-chat-pending]").count()) throw new Error("an empty lane is left in the chat");
    if ((await deckInbox(deck)) !== "BETA-ASK") throw new Error("the Inbox after the decision lists " + (await deckInbox(deck)));
    await assertNoOverflow(deck);
    await deck.context().close();
  });

  const local = await open({ url: baseLocal, viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  await step("no live Herdr orchestrator: Chat falls back to the local /api/chat/* session (claude|agy + New, history, streamed echo)", async () => {
    await local.locator('[data-chat-mode="local"]').waitFor();
    await local.getByRole("radiogroup", { name: "Lead agent" }).waitFor();
    await local.getByRole("button", { name: "New" }).waitFor();
    await local.getByText("O-WEB 进展").waitFor();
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
} finally {
  await browser.close();
  server.stop(true);
  serverLocal.stop(true);
  serverOrch.stop(true);
  serverDeck.stop(true);
  await chat.close();
}
check("0 console errors and 0 page errors" + (errors.length ? " · " + errors.join(" | ") : ""), errors.length === 0);
const failed = checks.filter(([, ok]) => !ok).length;
console.log((failed ? failed + " of " + checks.length + " checks failed" : checks.length + "/" + checks.length + " checks passed") + " · screenshots in " + out);
process.exit(failed ? 1 : 0);
