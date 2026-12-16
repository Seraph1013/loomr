// Which agent and model run: flag > env > config file > first CLI on PATH, for the lead and for workers, and no vendor's
// model on another vendor's CLI. PATH holds stub CLIs only, so what this machine has installed decides nothing.
import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { modelMismatch } from "../cli/config.js";
import { IS_WIN } from "../cli/platform.js";

const ROOT = join(import.meta.dir, ".."), SRC = join(ROOT, "cli/feed.js");
function rig({ clis = [], config, env = {} } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "config-"))), bin = join(home, "bin"), repo = join(home, "app"), feed = join(home, "feed.jsonl");
  const path = join(home, ".config/loomr/config.json"), runs = [];
  mkdirSync(bin);
  for (const c of clis) {
    if (IS_WIN) writeFileSync(join(bin, c + ".cmd"), "@echo off\r\n");
    else { writeFileSync(join(bin, c), "#!/bin/sh\n"); chmodSync(join(bin, c), 0o755); }
  }
  if (config !== undefined) { mkdirSync(join(home, ".config/loomr"), { recursive: true }); writeFileSync(path, typeof config === "string" ? config : JSON.stringify(config)); }
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const full = { HOME: home, PATH: bin, FEED_FILE: feed, FEED_AUTHOR: "me", FEED_LIVE: "", ...env };
  const exec = async (cmd) => { if (cmd[1] === "run") runs.push(cmd); return { code: 0, stdout: cmd[1] === "run" ? '{"address":"tl1"}' : '{"terminals":[]}', stderr: "" }; };
  const loomr = (...args) => run(args, { env: full, exec, stdin: () => "" });
  const lead = async (...args) => { const { agent, args: a } = JSON.parse((await loomr("lead", "--dir", repo, "--print-cmd", ...args)).out); return [agent, a.find((_, i) => ["--model", "-m"].includes(a[i - 1])) ?? null]; };
  // The worker's own argv, after the env assignments hc run was given.
  const worker = async (...args) => {
    await loomr("post", "--repo", "app", "--title", "One", "--launch", "--runtime", "hc", "--repo-dir", repo, ...args);
    const a = runs.at(-1), at = IS_WIN ? a.indexOf("--", a.indexOf("_exec")) + 1 : a.findIndex((x) => x.startsWith("FEED_AUTHOR=")) + 1;
    return [a[at], ["--model", "-m"].includes(a[at + 1]) ? a[at + 2] : null];
  };
  return { home, bin, path, repo, feed, env: full, runs, loomr, lead, worker, saved: () => JSON.parse(readFileSync(path, "utf8")) };
}
const ALL = ["agy", "claude", "codex", "pi"];

test("priority: flag over env over config file over PATH, for the lead and for workers", async () => {
  const config = { lead: { agent: "claude", model: "opus" }, worker: { agent: "agy", model: "gemini-file" } };
  const env = { LOOMR_LEAD_AGENT: "codex", LOOMR_LEAD_MODEL: "gpt-env", LOOMR_WORKER_AGENT: "codex", LOOMR_WORKER_MODEL: "gpt-env" };
  expect([await rig({ clis: ALL }).lead(), await rig({ clis: ALL }).worker("--model", "opus")]).toEqual([["agy", null], ["claude", "opus"]]);
  expect([await rig({ clis: ALL, config }).lead(), await rig({ clis: ALL, config }).worker()]).toEqual([["claude", "opus"], ["agy", "gemini-file"]]);
  const r = rig({ clis: ALL, config, env });
  expect([await r.lead(), await r.worker()]).toEqual([["codex", "gpt-env"], ["codex", "gpt-env"]]);
  expect([await r.lead("--agent", "pi", "--model", "flag"), await r.worker("--agent", "pi", "--model", "flag")]).toEqual([["pi", "flag"], ["pi", "flag"]]);
  // each half on its own: a bare model goes with whatever agent the other layers picked
  const halves = rig({ clis: ALL, config, env: { LOOMR_LEAD_MODEL: "sonnet", LOOMR_WORKER_MODEL: "gemini-env" } });
  expect([await halves.lead(), await halves.worker(), await halves.lead("--model", "haiku")]).toEqual([["claude", "sonnet"], ["agy", "gemini-env"], ["claude", "haiku"]]);
});

test("a model set beside an agent stays with that agent; an explicit empty --model is the agent's default", async () => {
  const r = rig({ clis: ALL, config: { lead: { agent: "claude", model: "opus" }, worker: { agent: "claude", model: "opus" } } });
  expect([await r.lead("--agent", "codex"), await r.lead("--agent", "claude"), await r.lead("--model", "")]).toEqual([["codex", null], ["claude", "opus"], ["claude", null]]);
  expect([await r.worker("--agent", "pi"), await r.worker("--agent", "claude")]).toEqual([["pi", null], ["claude", "opus"]]);
});

test("LOOMR_ORCH_AGENT still works, below LOOMR_LEAD_AGENT and above the config file", async () => {
  const config = { lead: { agent: "codex" } };
  expect(await rig({ clis: ALL, config, env: { LOOMR_ORCH_AGENT: "claude" } }).lead()).toEqual(["claude", null]);
  expect(await rig({ clis: ALL, config, env: { LOOMR_ORCH_AGENT: "claude", LOOMR_LEAD_AGENT: "pi" } }).lead()).toEqual(["pi", null]);
});

test("PATH fallback: the first installed CLI in each role's order; with none, the old default and its old error", async () => {
  for (const [clis, lead, worker] of [[ALL, "agy", "claude"], [["claude"], "claude", "claude"], [["codex"], "codex", "codex"], [["pi"], "pi", "pi"], [["pi", "codex", "claude"], "claude", "claude"], [["agy", "pi"], "agy", "agy"], [[], "agy", "claude"]]) {
    const r = rig({ clis });
    expect([clis, (await r.lead())[0], (await r.worker("--model", "any"))[0]]).toEqual([clis, lead, worker]);
  }
  const spawned = (r, ...args) => { const p = Bun.spawnSync([process.execPath, SRC, "lead", "--dir", r.repo, ...args], { env: r.env }); return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }; };
  expect(JSON.parse(spawned(rig({ clis: ["codex"] }), "--print-cmd").out).cmd).toBe("codex");
  expect(spawned(rig())).toMatchObject({ code: 127, err: expect.stringMatching(/^feed: cannot start agy: not found on PATH/) });
});

test("a model of another vendor is refused; its own, an unknown one, and anything on pi pass", () => {
  const no = { agy: ["claude-opus-5-5-high", "Claude_x", "opus", "gpt-5", "o1", "o3-mini", "o4-mini", "codex-mini"], claude: ["gemini-2.5-pro", "Gemini_x", "gpt-5", "o1-pro", "o3", "o4-mini"], codex: ["claude-opus", "sonnet", "opus[1m]", "gemini-2.5-pro"] };
  const yes = { agy: ["gemini-2.5-pro", "other"], claude: ["opus", "opus[1m]", "sonnet", "haiku", "claude-opus-5-5"], codex: ["gpt-5", "o3", "codex-mini", "my-proxy"], pi: [...no.agy, ...no.claude, ...no.codex] };
  for (const [a, models] of Object.entries(no)) for (const m of models) expect([a, m, modelMismatch(a, m)]).toEqual([a, m, expect.stringContaining(`model "${m}" belongs to `)]);
  for (const [a, models] of Object.entries(yes)) for (const m of [...models, null]) expect([a, m, modelMismatch(a, m)]).toEqual([a, m, null]);
  expect(modelMismatch("agy", "claude-opus-5-5-high")).toBe('model "claude-opus-5-5-high" belongs to claude, not agy — pass --agent claude or pick a Gemini model');
});

test("lead, post --launch and dispatch --launch all refuse a mismatch, and write and start nothing", async () => {
  const r = rig({ clis: ALL }), bad = ["--agent", "claude", "--model", "gemini-2.5-pro"], refused = { exit: 2, message: expect.stringContaining("belongs to agy, not claude") };
  await expect(r.lead(...bad)).rejects.toMatchObject(refused);
  await expect(r.worker(...bad)).rejects.toMatchObject(refused);
  await expect(r.worker("--agent", "claude")).rejects.toMatchObject({ exit: 2, message: expect.stringContaining("needs --model") });
  expect(existsSync(r.feed)).toBe(false);
  await r.loomr("post", "--repo", "app", "--title", "Two", "--thread", "T2");
  const before = readFileSync(r.feed, "utf8");
  await expect(r.loomr("dispatch", "T2", "--launch", "--runtime", "hc", "--repo-dir", r.repo, ...bad)).rejects.toMatchObject(refused);
  expect([readFileSync(r.feed, "utf8"), r.runs]).toEqual([before, []]);
  // a mismatch that was configured names the place to fix
  await expect(rig({ clis: ALL, env: { LOOMR_LEAD_MODEL: "gpt-5" } }).lead()).rejects.toThrow("(model set by LOOMR_LEAD_MODEL)");
  // --cmd runs no agent, so no configured model can stop it
  expect((await rig({ clis: ALL, config: "{" }).loomr("post", "--repo", "app", "--title", "C", "--launch", "--runtime", "hc", "--repo-dir", r.repo, "--cmd", "true")).out).toContain("launched hc tl1");
});

test("a broken config file is a clear error where it is needed, and stops nothing else", async () => {
  for (const [config, why] of [["{ nope", "is not valid JSON"], ["[]", "must be a JSON object"], [{ lead: "claude" }, "lead must be an object"], [{ worker: { agent: "vim" } }, "worker.agent must be agy|claude|codex|pi"], [{ lead: { model: 5 } }, "lead.model must be a string"]]) {
    const r = rig({ clis: ALL, config }), text = readFileSync(r.path, "utf8"), error = { exit: 2, message: expect.stringContaining(why) };
    for (const go of [() => r.lead(), () => r.worker(), () => r.loomr("config"), () => r.loomr("config", "set", "lead.agent", "pi")]) await expect(go()).rejects.toMatchObject(error);
    expect(readFileSync(r.path, "utf8")).toBe(text);
    expect((await r.loomr("post", "--repo", "app", "--title", "Plain")).code).toBe(0);
    expect((await r.loomr("ls")).code).toBe(0);
    expect(await r.lead("--agent", "codex", "--model", "gpt-5")).toEqual(["codex", "gpt-5"]);
  }
});

test("loomr config shows each value and its source; LOOMR_CONFIG moves the file", async () => {
  const r = rig({ clis: ["claude", "codex"], config: { worker: { agent: "codex", model: "gpt-5" } }, env: { LOOMR_LEAD_MODEL: "opus" } });
  expect((await r.loomr("config")).out).toBe(`lead   claude (PATH) · model opus (LOOMR_LEAD_MODEL)\nworker codex (${r.path}) · model gpt-5 (${r.path})\nfile   ${r.path}\nPATH   claude, codex\n`);
  expect(JSON.parse((await r.loomr("config", "--json")).out)).toMatchObject({ lead: { agent: "claude", agentFrom: "PATH", model: "opus", problem: null }, worker: { agent: "codex" }, installed: ["claude", "codex"] });
  const other = rig({ env: { LOOMR_LEAD_AGENT: "vim", LOOMR_WORKER_MODEL: "gemini-x" } });
  other.env.LOOMR_CONFIG = join(other.home, "mine.json");
  expect((await other.loomr("config")).out).toContain('! unknown agent "vim"');
  expect((await other.loomr("config")).out).toContain('! model "gemini-x" belongs to agy, not claude');
  await other.loomr("config", "set", "worker.agent", "agy");
  expect([existsSync(other.path), await other.worker()]).toEqual([false, ["agy", "gemini-x"]]);
});

test("loomr config set writes one key, keeps the rest, and never saves a mismatch", async () => {
  const r = rig({ clis: ALL });
  await r.loomr("config", "set", "lead.agent", "claude");
  await r.loomr("config", "set", "lead.model", "opus");
  writeFileSync(r.path, JSON.stringify({ ...r.saved(), note: "mine" }));
  await r.loomr("config", "set", "worker.model", "gpt-5");
  expect(r.saved()).toEqual({ lead: { agent: "claude", model: "opus" }, note: "mine", worker: { model: "gpt-5" } });
  await expect(r.loomr("config", "set", "lead.model", "gemini-x")).rejects.toThrow("belongs to agy, not claude");
  expect((await r.loomr("config", "set", "lead.agent", "codex")).out).toContain("dropped lead.model opus");
  expect((await r.loomr("config", "set", "worker.agent", "codex")).out).not.toContain("dropped");
  expect(r.saved()).toEqual({ lead: { agent: "codex" }, note: "mine", worker: { model: "gpt-5", agent: "codex" } });
  await r.loomr("config", "set", "lead.agent", "");
  expect(r.saved().lead).toEqual({});
  for (const args of [["lead.agent", "vim"], ["lead.nope", "x"], ["lead.agent"], []]) await expect(r.loomr("config", "set", ...args)).rejects.toMatchObject({ exit: 2 });
  await expect(r.loomr("config", "get")).rejects.toMatchObject({ exit: 2 });
});

test("the four setups in each README are valid config files that run as written", async () => {
  for (const [f, heading] of [["README.md", "### Configure your agents & models"], ["README.zh-CN.md", "### \u914d\u7f6e\u4f60\u7684 Agent \u4e0e\u6a21\u578b"]]) {
    const text = readFileSync(join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
    const section = text.split(heading + "\n")[1].split("\n## ")[0];
    const setups = [...section.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]), got = [];
    for (const config of setups) { const r = rig({ clis: ALL, config }); got.push([await r.lead(), await r.worker()]); }
    expect(got).toEqual([[["claude", "opus"], ["claude", "opus"]], [["codex", null], ["codex", null]], [["agy", null], ["agy", null]], [["agy", null], ["claude", "opus"]]]);
  }
});
