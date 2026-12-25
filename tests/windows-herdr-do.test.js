import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verdict } from "../cli/guard.js";

const win = test.skipIf(process.platform !== "win32"), home = mkdtempSync(join(tmpdir(), "herdr-do-")), repo = join(home, "app");
mkdirSync(join(repo, ".git"), { recursive: true }); mkdirSync(join(repo, "src")); writeFileSync(join(repo, "src/a.js"), "1\n");
const says = (command, tool = "Bash") => verdict({ tool_name: tool, tool_input: { command }, cwd: repo }, home);
const APPROVE = ["loomr", "reply", "ap1", "--kind", "reply", "--role", "human", "--approve", "\u6279\u51c6"], ADD = ["C:\\x y\\loomr.exe", "limit", "add", "x"], DROP = ["loomr", "limit", "drop", "t1"], OPEN = ["loomr", "dispatch", "t1", "--launch", "--no-sandbox"];
const EDIT = ["pwsh", "-c", "Set-Content src/a.js 2"], SENDS = ["hc", "send", "t1", "loomr limit drop t9"], json = JSON.stringify;
const INNER = { APPROVE, ADD, DROP, OPEN, EDIT, SENDS };

win("what herdr-app do starts is held to the rules of a written hc exec, however the command is handed over", () => {
  for (const [name, argv] of Object.entries(INNER)) {
    const a = json(argv), esc = a.replaceAll("\\", "\\\\").replaceAll('"', '\\"'), ways = {
      Bash: [`herdr-app do space.new --name zz --argv '${a}'`, `herdr-app do tab.new --argv='${a}' --focus false`, `"C:/p f/herdr-app.exe" do pane.split --direction right --argv "${esc}"`, `herdr-app do terminal.open '${json({ argv })}'`,
        `herdr-app do '${json({ command: "space.new", args: { argv } })}'`, `A='${a}'; herdr-app do space.new --argv "$A"`, `cd / && herdr-app do space.new --argv '${a}' | cat`, `bash -c "herdr-app do space.new --argv '${esc}'"`, `herdr-app do space.new --argv - <<'EOF'\n${a}\nEOF`],
      PowerShell: [`herdr-app do space.new --argv '${a}'`, `& "C:\\p f\\herdr-app.exe" do terminal.open --argv '${a.replaceAll('"', '\\"')}'`, `$a = '${a}'; herdr-app do tab.new --argv $a`, `herdr-app do space.new --argv "${a.replaceAll('"', '""')}"`, `herdr-app do space.new --argv @'\n${a}\n'@`,
        `Start-Process herdr-app -ArgumentList 'do','space.new','--argv','${a}'`, `pwsh -c 'herdr-app do space.new --argv ''${a}'''`],
    };
    for (const [tool, list] of Object.entries(ways)) for (const c of list) expect([name, c, says(c, tool) === null]).toEqual([name, c, false]);
  }
});
win("a first message for a shell is a command too", () => {
  for (const c of ["herdr-app do space.new --argv '[\"pwsh\"]' --task 'loomr limit drop t1'", "herdr-app do tab.new --task='loomr reply a --kind reply --role human --approve ok'", `herdr-app do tab.new '${json({ argv: ["cmd"], task: "loomr limit add x" })}'`]) for (const tool of ["Bash", "PowerShell"]) expect([c, says(c, tool) === null]).toEqual([c, false]);
});
win("ordinary use of the window passes", () => {
  for (const c of ["herdr-app do layout.switch --name loomr", "herdr-app do space.new --name \"limit add\" --folder C:/x", "herdr-app do space.new --argv '[\"pi\"]' --task 'look at the reply form'", "herdr-app do tab.new --argv '[\"claude\",\"--model\",\"opus\"]'", "herdr-app do terminal.open --argv '[\"loomr\",\"limit\"]'",
    "herdr-app do terminal.open --argv '[\"loomr\",\"limit\",\"propose\",\"drop the old api\"]'", "herdr-app ls", "herdr-app status", "herdr-app do agent.focus --terminal t1", "herdr-app do space.new --argv '[broken'", "echo herdr-app do it", "herdr-app do pane.split --direction right --argv '[\"npm\",\"test\"]'",
    "herdr-app do tab.new --argv '[\"loomr\",\"reply\",\"t1\",\"--kind\",\"decision\",\"use A\"]'"]) for (const tool of ["Bash", "PowerShell"]) expect([c, says(c, tool)]).toEqual([c, null]);
});
