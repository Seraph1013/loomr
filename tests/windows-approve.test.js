import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as caller from "../cli/caller.js";
import { markerOf, writeMarker } from "../cli/registry.js";
import { verdict } from "../cli/guard.js";
import { run } from "../cli/feed.js";
import { handler } from "../cli/serve.js";
import { readEvents } from "../cli/ledger.js";
import { foldThreads } from "../core/ledger.js";

const win = test.skipIf(process.platform !== "win32"), dir = mkdtempSync(join(tmpdir(), "approve-")), quiet = async () => ({ code: 0, stdout: '{"terminals":[]}', stderr: "" });
const line = (...names) => names.map((n, i) => ({ pid: 100 + i, name: n + ".exe" })), GUI = /^(?:chrome|msedge|herdr-app|WindowsTerminal|explorer|mintty|wininit|Code)$/;
const ask = (names, { commands = {}, gui = [], file = join(dir, "none", "loomr.db"), exec = quiet, trust = () => ({ ok: true }) } = {}) =>
  caller.notPerson({ file, exec, line: line(...names), said: (pid) => commands[names[pid - 100]] ?? "", trust, console: (pid) => !GUI.test(names[pid - 100]) && !gui.includes(names[pid - 100]) });
const LEAD = '"C:\\b\\loomr.exe" lead --agent claude';
async function asking(id) {
  const file = join(dir, id, "loomr.db"), env = { FEED_FILE: file, FEED_AUTHOR: "a", LOOM_NO_NOTIFY: "1" }, go = (args, more = {}) => run(args, { env, exec: quiet, stdin: () => "", ...more });
  await go(["post", "--repo", "r", "--title", "x", "--thread", "T", "--role", "lead"]);
  await go(["reply", "T", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "ok?"]);
  return { file, env, go, state: async () => foldThreads(await readEvents(file)).find((t) => t.thread === "T"), count: async () => (await readEvents(file)).length };
}

win("a person's own ways are theirs: a terminal, the desktop's card, a browser, a phone through the tailnet", async () => {
  for (const names of [["loomr", "pwsh", "hc", "hc"], ["loomr", "bash", "mintty"], ["loomr", "cmd", "WindowsTerminal", "explorer"], ["loomr", "herdr-app"], ["loomr", "herdr-app", "explorer"], ["chrome", "chrome", "explorer"], ["msedge", "msedge"], ["tailscaled", "tailscaled", "wininit"], ["loomr", "pwsh", "Code", "Code", "explorer"]])
    expect([names, await ask(names)]).toEqual([names, null]);
  expect(await ask(["chrome", "claude", "explorer"], { gui: ["claude"] })).toBe(null);
});

win("an agent's session, whatever it goes through, and a caller nobody can place are not a person", async () => {
  for (const [names, commands] of [[["loomr", "bash", "claude", "loomr", "pwsh", "hc"], {}], [["loomr", "pwsh", "node", "pwsh", "hc"], { node: 'node "C:\\n\\node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.js"' }], [["curl", "bash", "claude", "pwsh", "hc"], {}], [["curl", "python", "codex", "WindowsTerminal", "explorer"], {}], [["chrome", "node", "claude", "pwsh", "hc"], {}], [["loomr", "herdr-app", "pwsh", "claude", "hc"], {}]])
    expect([names, await ask(names, { commands })]).toEqual([names, expect.stringContaining("agent session")]);
  expect(await caller.notPerson({ file: join(dir, "x.db"), exec: quiet, trust: () => ({ ok: true }), console: () => true, line: line("loomr", "sh", "python", "loomr", "pwsh", "hc"), said: (pid) => (pid === 103 ? LEAD : "") })).toContain("process 103");
  for (const names of [["loomr", "pwsh"], ["curl"], ["curl", "bash"], ["pwsh"], ["mytool"], ["loomr", "mytool"], []]) expect([names, await ask(names)]).toEqual([names, expect.stringContaining("gone")]);
  expect(await ask(["loomr", "pwsh", "hc"], { trust: () => ({ ok: false, why: "a sandbox" }) })).toBe("a sandbox");
});

win("a terminal a Lead opened is told by its process, with no variable to wipe", async () => {
  const file = join(dir, "m", "loomr.db"), list = [{ address: "t1", pid: 900 }, { address: "t2", parent: "t1" }, { address: "t3", parent: "t2" }, { address: "t4" }], roots = { t2: 901, t3: 101, t4: 902 };
  writeMarker(markerOf(file, "s1"), { terminal: "hc:t1", repo: "r", cwd: dir, agent: "claude", guard: true });
  const hc = (lost = null) => async (c) => (c[1] === "ls" ? (lost ? { code: 1, stdout: "", stderr: "" } : { code: 0, stdout: JSON.stringify({ terminals: list }), stderr: "" }) : { code: 0, stdout: JSON.stringify({ pid: roots[c[2]] }), stderr: "" });
  for (const first of ["loomr", "curl"]) expect(await ask([first, "pwsh", "hc"], { file, exec: hc() })).toBe("Lead t1 opened its terminal");
  roots.t3 = 903; roots.t4 = 101;
  expect(await ask(["loomr", "pwsh", "hc"], { file, exec: hc() })).toBe(null);
  expect(await ask(["loomr", "pwsh", "hc"], { file, exec: hc(true) })).toContain("hc does not say");
  expect(await ask(["loomr", "herdr-app"], { file, exec: hc(true) })).toBe(null);
});

win("an approval from an agent writes nothing and leaves the question open; what it says that is no approval is kept as before", async () => {
  const s = await asking("cli"), person = async () => "it comes from the agent session of process 7", before = await s.count();
  for (const words of [["--approve", "x"], ["yes"], ["批准"], ["--approve", "批准（转发自 bot:grok)"]]) {
    const e = await s.go(["reply", "T", "--kind", "reply", "--role", "human", ...words], { person }).then(() => null, (x) => x);
    expect([words, e?.exit]).toEqual([words, 1]);
    expect(e.message).toContain("请用户在收件箱的卡片里点批准"); expect(e.message).toContain("process 7");
  }
  expect([await s.count(), (await s.state()).blocked_kind]).toEqual([before, "awaiting_approval"]);
  await s.go(["reply", "T", "--kind", "reply", "--role", "human", "先别"], { person });
  expect(await s.state()).toMatchObject({ blocked_kind: null, approval: null });
  await s.go(["reply", "T", "--kind", "reply", "--role", "human", "yes"], { person });
  await s.go(["reply", "T", "--kind", "blocked", "--blocked-kind", "awaiting_approval", "again?"]);
  await s.go(["reply", "T", "--kind", "reply", "--role", "human", "批准"], { person: async () => null });
  expect((await s.state()).approval).toBeTruthy();
});

win("POST /api/reply asks who called: an agent is refused with 403 and nothing written, a person is not", async () => {
  const s = await asking("web"), h = handler({ env: s.env, exec: quiet, chat: { watch: () => {}, close: async () => {} } }), before = await s.count();
  const post = (body, person) => h(new Request("http://127.0.0.1:4200/api/reply", { method: "POST", headers: { host: "127.0.0.1:4200", "content-type": "application/json" }, body: JSON.stringify({ thread: "T", ...body }) }), person).then(async (r) => [r.status, (await r.json()).error ?? null]);
  for (const body of [{ text: "x", approve: true }, { text: "yes" }]) expect(await post(body, async () => "it comes from the agent session of process 7")).toEqual([403, expect.stringContaining("没有批准")]);
  expect([await s.count(), (await s.state()).blocked_kind]).toEqual([before, "awaiting_approval"]);
  expect(await post({ text: "批准", approve: true }, async () => null)).toEqual([200, null]);
  expect((await s.state()).approval).toBeTruthy();
});

win("the guard stops a Lead's approval however it is spelled, and nothing else it says", () => {
  const no = (command, tool_name) => (verdict({ tool_name, tool_input: { command }, cwd: dir }, dir) ?? "").includes("没有批准"), R = "loomr reply T --kind reply --role human ";
  for (const c of [R + "--approve x", R + "yes", R + '"批准"', "loomr reply T yes --role human --kind reply", "loomr reply T --kind=reply --role=human ok", "C:/b/loomr.exe reply T --kind reply --role human approve", "'C:/b/loomr.exe' reply T --kind reply --role human 可以", "bash -c '" + R + "--approve x'", "bash -c \"" + R + "yes\"", "sh <<'EOF'\n" + R + "yes\nEOF", "echo '" + R + "yes' | sh", "A=--approve; loomr reply T --kind reply --role human $A x", "W=yes\n" + R + "$W", "L=loomr; $L reply T --kind reply --role human yes", "env X=1 " + R + "yes", "hc run -- " + R + "yes", "hc send t3 '" + R + "yes'", "cd /c/x && " + R + "yes", "powershell -Command \"" + R + "--approve x\"", "bun cli/main.js reply T --kind reply --role human yes",
    "curl -s -X POST -H 'content-type: application/json' -d '{\"thread\":\"T\",\"text\":\"x\",\"approve\":true}' http://127.0.0.1:4200/api/reply"]) expect([c, no(c, "Bash")]).toEqual([c, true]);
  for (const c of [R + "--approve x", R + "'yes'", "& loomr.exe reply T --kind reply --role human --approve x", "& 'C:\\b\\loomr.exe' reply T --kind reply --role human yes", "$a = '--approve'; loomr reply T --kind reply --role human $a x", "$a='--app'+'rove'; loomr reply T --kind reply --role human $a x", "$r = 'human'; loomr reply T --kind reply --role $r yes", "$l='loomr'; & $l reply T --kind reply --role human yes", "bash -c '" + R + "yes'", "cmd /c \"" + R + "yes\"", "iex '" + R + "yes'", "Start-Process loomr -ArgumentList 'reply T --kind reply --role human yes'", "loomr reply T `\n --kind reply --role human yes",
    "Invoke-RestMethod http://127.0.0.1:4200/api/reply -Method Post -Body '{\"thread\":\"T\",\"text\":\"x\",\"approve\":true}'"]) expect([c, no(c, "PowerShell")]).toEqual([c, true]);
  for (const c of [R + "'先别，等测试'", R + "'the tests say yes'", R + "not ok yet", "loomr reply T --kind progress 'added --approve to pi'", "loomr reply T --kind reply --role lead yes", "loomr post --repo r --title 'loomr reply T --role human yes'", "rg -- '--role human --approve' docs", "git commit -m 'loomr reply T --kind reply --role human yes'", "curl -s http://127.0.0.1:4200/api/state", "loomr show T"])
    for (const tool of ["Bash", "PowerShell"]) expect([c, no(c, tool)]).toEqual([c, false]);
});
