import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadFeed, pendingOf, deliverReply } from "../mods/spec01-panel/panel.js";

const IS_WIN = process.platform === "win32";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const bin = fileURLToPath(new URL(IS_WIN ? "../bin/loomr.exe" : "../bin/feed", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "spec01-e2e-"));
const env = { ...process.env, FEED_FILE: join(dir, "feed.jsonl"), FEED_AUTHOR: "e2e", FEED_TERMINAL: "e2e-orch" };
delete env.FEED_LIVE;

async function sh(cmd, extraEnv = {}) {
  const proc = Bun.spawn(cmd, { env: { ...env, ...extraEnv }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}
const feed = (args) => sh([bin, ...args]);
const ls = async () => Object.fromEntries(JSON.parse((await feed(["ls", "--json"])).stdout).map((t) => [t.thread, t]));

let failed = 0;
let total = 0;
const workers = [];
function check(step, ok, detail) {
  total++;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${step} · ${detail}`);
}

const head = (await sh(["git", "-C", ROOT, "rev-parse", "HEAD"])).stdout.trim();
const probeCmd = IS_WIN ? [process.execPath, "-e", "process.stdin.resume()"] : ["cat"];
const started = await sh(["hc", "run", "--bg", "--json", "--no-parent", "--no-notify", "--name", "spec01-e2e-probe", ...probeCmd]);
const probe = JSON.parse(started.stdout || "{}").address;
if (!probe) { console.log("FAIL probe · " + (started.stderr || started.stdout)); process.exit(1); }
console.log(`probe hc terminal ${probe} · FEED_FILE ${env.FEED_FILE}`);

try {
  const post = await feed(["post", "--repo", "e2e", "--title", "E2E main", "--thread", "E2E-MAIN", "--body", "main post"]);
  const down = await feed(["post", "--repo", "e2e", "--title", "E2E downstream", "--thread", "E2E-NEXT", "--needs", "E2E-MAIN"]);
  check("1 post", post.code === 0 && down.code === 0, (post.stdout + down.stdout).trim().replace(/\n/g, " | "));

  const first = await feed(["dispatch", "E2E-MAIN", "--worker", "probe", "--terminal", probe, "--accept", "echo back"]);
  const second = await feed(["dispatch", "E2E-MAIN", "--worker", "intruder", "--terminal", probe, "--accept", "steal"]);
  check("2 dispatch", first.code === 0 && (await ls())["E2E-MAIN"].status === "LIVE:" + probe, first.stdout.trim() + " → " + (await ls())["E2E-MAIN"].status);
  check("2 collision", second.code === 1 && second.stderr.includes("busy:"), `exit ${second.code} · ${second.stderr.trim()}`);

  const blocked = await feed(["reply", "E2E-MAIN", "--kind", "blocked", "--blocked-kind", "needs_input", "A or B?"]);
  check("3 blocked", blocked.code === 0 && (await ls())["E2E-MAIN"].status === "BLOCKED:needs_input", blocked.stdout.trim() + " → " + (await ls())["E2E-MAIN"].status);

  const { threads } = await loadFeed(feed);
  const card = pendingOf(threads).find((t) => t.thread === "E2E-MAIN");
  const answer = "e2e-answer-" + Date.now().toString(36);
  const sent = card ? await deliverReply(feed, card, answer) : null;
  let screen = "";
  for (let i = 0; i < 20 && !screen.includes(answer); i++) {
    await Bun.sleep(100);
    screen = (await sh(["hc", "read", probe])).stdout;
  }
  const afterReply = (await ls())["E2E-MAIN"].status;
  check("4 panel reply", Boolean(card) && sent?.ok === true && screen.includes(answer) && afterReply === "LIVE:" + probe,
    `pending=${pendingOf(threads).map((t) => t.thread)} · deliver=${JSON.stringify(sent)} · probe screen has "${answer}"=${screen.includes(answer)} · status ${afterReply}`);

  const evidence = await feed(["reply", "E2E-MAIN", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", head, "--summary", "e2e green", "done"]);
  const verify = await feed(["verify", "--repo", "e2e", "--head", head, "--cmd", "bun test", "--exit", "0"]);
  const next = (await ls())["E2E-NEXT"];
  check("5 evidence+verify", evidence.code === 0 && verify.code === 0 && next.needs_open.length === 0,
    `${evidence.stdout.trim()} | ${verify.stdout.trim()} · E2E-NEXT needs_open=${JSON.stringify(next.needs_open)}`);

  await sh(["hc", "kill", probe]);
  await Bun.sleep(300);
  const final = await ls();
  const events = JSON.parse((await feed(["show", "E2E-MAIN", "--json"])).stdout).events;
  const chain = events.map((e) => `${e.role}/${e.kind}`).join(" → ");
  const linked = Object.values(final).every((t) => t.needs.every((n) => final[n])) && events.every((e) => e.thread === "E2E-MAIN");
  check("6 chain", linked && final["E2E-MAIN"].status.startsWith("VERIFIED:") && final["E2E-NEXT"].needs_open.length === 0,
    `E2E-MAIN ${final["E2E-MAIN"].status} · E2E-NEXT needs ${final["E2E-NEXT"].needs.map((n) => n + (final["E2E-NEXT"].needs_open.includes(n) ? "✗" : "✓"))} · ${chain}`);

  const repo = join(dir, "repo");
  await sh(["git", "init", "-q", "-b", "main", repo]);
  await sh(["git", "-C", repo, "-c", "user.name=e2e", "-c", "user.email=e2e@local", "commit", "-q", "--allow-empty", "-m", "init"]);
  const tree = realpathSync(repo) + "-e2e-launch";
  const worktrees = async () => (await sh(["git", "-C", repo, "worktree", "list", "--porcelain"])).stdout.split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length;
  const launchCmd = IS_WIN ? 'Write-Output "probe $env:FEED_THREAD $env:FEED_FILE"; Start-Sleep -Seconds 600' : 'echo "probe $FEED_THREAD $FEED_FILE"; cat';
  const launch = () => feed(["dispatch", "E2E-LAUNCH", "--launch", "--runtime", "hc", "--repo-dir", repo, "--cmd", launchCmd]);
  const screenOf = async (t, text) => {
    let screen = "";
    for (let i = 0; i < 30 && !screen.includes(text); i++) { await Bun.sleep(100); screen = (await sh(["hc", "read", t])).stdout; }
    return screen;
  };
  await feed(["post", "--repo", "e2e", "--title", "E2E launch", "--thread", "E2E-LAUNCH"]);
  const launched = await launch();
  const launchedEvent = JSON.parse((await feed(["show", "E2E-LAUNCH", "--json"])).stdout).events.at(-1);
  const worker = launchedEvent.assignee?.terminal;
  if (worker) workers.push(worker);
  const workerInfo = JSON.parse((await sh(["hc", "get", worker ?? "-", "--json"])).stdout || "{}");
  const said = "probe E2E-LAUNCH " + env.FEED_FILE;
  const workerScreen = worker ? await screenOf(worker, said) : "";
  check("7 launch", launched.code === 0 && launchedEvent.assignee?.worktree === tree && workerInfo.cwd === tree && workerScreen.includes(said) && (await ls())["E2E-LAUNCH"].status === "LIVE:" + worker,
    `${launched.stdout.trim().replace(/\n/g, " | ")} · assignee ${JSON.stringify(launchedEvent.assignee)} · hc cwd ${workerInfo.cwd} · screen has "${said}"=${workerScreen.includes(said)}`);

  const before = await worktrees();
  const clash = await launch();
  check("8 launch collision", clash.code === 1 && clash.stderr.includes("busy:") && (await worktrees()) === before && JSON.parse((await feed(["show", "E2E-LAUNCH", "--json"])).stdout).events.length === 2,
    `exit ${clash.code} · ${clash.stderr.trim()} · worktrees ${before}→${await worktrees()}`);

  await sh(["hc", "kill", worker]);
  await Bun.sleep(300);
  const relaunch = await launch();
  const relaunched = JSON.parse((await feed(["show", "E2E-LAUNCH", "--json"])).stdout).events.at(-1).assignee?.terminal;
  if (relaunched) workers.push(relaunched);
  if (relaunched) await sh(["hc", "kill", relaunched]);
  await Bun.sleep(300);
  const launchHead = (await sh(["git", "-C", tree, "rev-parse", "HEAD"])).stdout.trim();
  const done = await feed(["reply", "E2E-LAUNCH", "--kind", "evidence", "--cmd", "probe", "--exit", "0", "--head", launchHead, "--summary", "probe ran", "done"]);
  const signed = await feed(["verify", "--repo", "e2e", "--head", launchHead, "--cmd", "probe", "--exit", "0"]);
  const closed = (await ls())["E2E-LAUNCH"].status;
  check("9 relaunch + verify", relaunch.code === 0 && relaunched && relaunched !== worker && (await worktrees()) === before && done.code === 0 && signed.code === 0 && closed.startsWith("VERIFIED:"),
    `${relaunch.stdout.trim().replace(/\n/g, " | ")} · worktrees ${await worktrees()} · E2E-LAUNCH ${closed}`);
  // 10 retire: a dirty worktree is kept, a clean one is reclaimed, verify --retire closes a live probe too
  const dirtyFile = join(tree, "dirty.txt");
  writeFileSync(dirtyFile, "unsaved");
  const kept = await feed(["retire", "E2E-LAUNCH"]);
  rmSync(dirtyFile);
  const dry = await feed(["retire", "E2E-LAUNCH", "--dry-run"]);
  check("10 retire guard+dry-run", kept.code === 1 && kept.stdout.includes("kept E2E-LAUNCH · dirty") && existsSync(tree) && dry.code === 0 && dry.stdout.includes("would retire E2E-LAUNCH · remove " + tree),
    `kept exit ${kept.code} · ${kept.stdout.trim()} · dry: ${dry.stdout.trim()}`);

  const relaunch2 = await launch();
  const probe2 = JSON.parse((await feed(["show", "E2E-LAUNCH", "--json"])).stdout).events.at(-1).assignee?.terminal;
  if (probe2) workers.push(probe2);
  const reclaimed = await feed(["verify", "--repo", "e2e", "--head", launchHead, "--cmd", "probe", "--exit", "0", "--retire"]);
  const after = await ls();
  check("10 verify --retire", relaunch2.code === 0 && Boolean(probe2) && reclaimed.code === 0 && reclaimed.stdout.includes("retired E2E-LAUNCH · closed " + probe2) && !existsSync(tree) && (await worktrees()) === before - 1 && after["E2E-LAUNCH"].status.startsWith("VERIFIED:"),
    `${reclaimed.stdout.trim()} · worktrees ${await worktrees()} · E2E-LAUNCH ${after["E2E-LAUNCH"].status}`);
} finally {
  for (const t of [probe, ...workers]) {
    await sh(["hc", "kill", t]);
    await sh(["hc", "rm", t]);
  }
  rmSync(dir, { recursive: true, force: true });
  const listed = (await sh(["hc", "ls", "--all", "--json"])).stdout;
  const left = [probe, ...workers].filter((t) => listed.includes('"' + t + '"'));
  console.log(`cleanup · terminals ${[probe, ...workers].join(",")} ${left.length ? "STILL LISTED " + left : "gone"} · ${dir} removed`);
}
console.log(failed ? `${failed} of ${total} check(s) failed` : `${total}/${total} checks passed, 0 broken links`);
process.exit(failed ? 1 : 0);
