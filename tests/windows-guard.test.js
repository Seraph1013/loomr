import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../cli/feed.js";
import { HOOK_MATCHER, LEAD_OBSERVE_OK_REASON, LEAD_READ_REASON, preToolUse } from "../cli/guard.js";
import { shortPath } from "../cli/win32.js";

const win = test.skipIf(process.platform !== "win32");
const TICK = "\u0060", D = "$";

async function rig() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "wg-"))), repo = join(home, "proj"), feed = join(home, "state", "loomr.db");
  for (const d of ["proj/.git", "proj/cli", "proj/docs", "proj/.loomr", "proj/node_modules/x", "scratch"]) mkdirSync(join(home, d), { recursive: true });
  for (const f of ["proj/cli/a.js", "proj/cli/long-name-file.js", "proj/README.md", "proj/.loomr/contract.json", "scratch/b.js"]) writeFileSync(join(home, f), "x\n");
  const env = { ...process.env, HOME: home, USERPROFILE: home, FEED_FILE: feed };
  for (const k of ["HC_TERMINAL_ID", "REX_BLOCK"]) delete env[k];
  await run(["guard", "on", "--session", "S1"], { env, stdin: () => "" });
  const ask = (tool_name, tool_input, { agent = null, env: more = {}, ...extra } = {}) => preToolUse(JSON.stringify({ session_id: "S1", cwd: repo, tool_name, tool_input, ...extra }), feed, home, { ...env, ...more }, agent, () => false)?.reason ?? null;
  return { home, repo, feed, env, ask, sh: (command, o) => ask("Bash", { command }, o), ps: (command, o) => ask("PowerShell", { command }, o) };
}
const outcome = (list, f) => list.map((c) => [c, f(c) !== null]);
const all = (list, blocked) => list.map((c) => [c, blocked]);

win("the matcher sends PowerShell calls to the guard", () => {
  expect(HOOK_MATCHER.split("|")).toEqual(expect.arrayContaining(["Bash", "PowerShell", "Read", "Grep", "Glob"]));
});

win("search and read see one path in every spelling: case, slashes, 8.3, device prefix, MSYS, junction", async () => {
  const r = await rig(), link = join(r.home, "link"), short = shortPath(r.repo);
  symlinkSync(join(r.repo, "cli"), link, "junction");
  for (const path of [r.home, r.home.toUpperCase(), r.home.replaceAll("\\", "/"), r.home + "\\", "\\\\?\\" + r.home, "..", "../", r.home.slice(0, 3), link, "/" + r.home[0].toLowerCase() + r.home.slice(2).replaceAll("\\", "/"), ...(short ? [short, short + "\\cli"] : [])])
    for (const tool of ["Grep", "Glob"]) expect([tool, path, r.ask(tool, { path, pattern: "x" })]).toEqual([tool, path, LEAD_READ_REASON]);
  for (const path of [join(r.home, "scratch"), join(r.home, "SCRATCH") + "\\", r.repo + "-other"]) expect([path, r.ask("Grep", { path, pattern: "x" })]).toEqual([path, null]);
  const code = join(r.repo, "cli\\long-name-file.js");
  for (const file_path of [code, code.toUpperCase(), code.replaceAll("\\", "/"), "\\\\?\\" + code, join(link, "a.js"), code + ".", code + "::$DATA", ...(shortPath(code) ? [shortPath(code)] : [])]) expect([file_path, r.ask("Read", { file_path })]).toEqual([file_path, LEAD_READ_REASON]);
  for (const file_path of [".loomr/contract.json", ".loomr\\contract.json", join(r.repo, ".LOOMR\\Contract.json"), "Package.json", "README.md"]) expect([file_path, r.ask("Read", { file_path })]).toEqual([file_path, null]);
  rmSync(join(r.repo, ".loomr"), { recursive: true });
  symlinkSync(join(r.repo, "cli"), join(r.repo, ".loomr"), "junction");
  expect(r.ask("Read", { file_path: ".loomr/a.js" })).toBe(LEAD_READ_REASON);
});

const enc = (s) => Buffer.from(s, "utf16le").toString("base64");
const PS_WRITES = [
  "Set-Content -Path cli\\a.js -Value x", "Set-Content cli/a.js x", "'x' | Set-Content cli\\a.js", "sc cli\\a.js x", "Add-Content -LiteralPath 'cli\\a.js' x", "ac cli\\a.js x", "'x' | Out-File cli\\a.js -Encoding utf8", "'x' | Out-File -FilePath:cli\\a.js",
  "'x' > cli\\a.js", "'x' >> .\\cli\\a.js", "Get-Date *> cli\\a.js", "Clear-Content cli\\a.js", "clc cli\\a.js", "'x' | Tee-Object cli\\a.js", "'x' | tee -FilePath cli\\a.js", "New-Item cli\\new.js -ItemType File -Force", "ni -Path cli -Name new.js",
  "Copy-Item ..\\scratch\\b.js cli\\a.js", "cp ..\\scratch\\b.js cli\\", "copy ..\\scratch\\b.js -Destination cli", "Move-Item cli\\a.js ..\\scratch\\", "mv cli\\a.js cli\\c.js", "Rename-Item cli\\a.js c.js", "ren cli\\a.js c.js",
  "Remove-Item cli\\a.js", "rm cli\\a.js -Force", "del cli\\a.js", "ri -Recurse cli", "Get-ChildItem cli -Filter *.js | Remove-Item", "gci cli | % { Set-Content $_.FullName x }", "foreach ($f in $files) { 'x' | Out-File $f }",
  "[IO.File]::WriteAllText('cli\\a.js', 'x')", "[System.IO.File]::AppendAllText(\"cli\\a.js\", 'x')", "[IO.File]::Delete('cli\\a.js')", "[IO.File]::Copy('..\\scratch\\b.js', 'cli\\a.js', $true)", "$p = 'cli\\a.js'; Set-Content $p x", "$p='cli\\a.js'; [IO.File]::WriteAllText($p, 'x')", "New-Object System.IO.StreamWriter 'cli\\a.js'",
  "cd cli; Set-Content a.js x", "Set-Location cli; 'x' > a.js", "& { Set-Content cli\\a.js x }", "if ($true) { Set-Content cli\\a.js x }",
  "iex 'Set-Content cli\\a.js x'", "$c | iex", "Invoke-Expression $cmd", "powershell -NoProfile -Command \"Set-Content cli\\a.js x\"", "pwsh -c 'Set-Content cli\\a.js x'", "powershell -EncodedCommand " + enc("Set-Content cli\\a.js x"), "powershell -nop -e " + enc("[IO.File]::WriteAllText('cli\\a.js','x')"), "powershell -enc $b",
  "cmd /c 'echo x > cli\\a.js'", "cmd /c echo x '>' cli\\a.js", "cmd.exe /d /c \"copy ..\\scratch\\b.js cli\\a.js\"", "cmd /c 'del /q cli\\a.js'", "bash -c 'echo x > cli/a.js'", "bash -lc \"sed -i s/a/b/ cli/a.js\"",
  "git apply x.patch", "git apply --index ..\\x.patch", "git diff | git apply -R", "git -C " + D + "env:USERPROFILE\\proj apply x.patch", "git.exe apply x.patch", "git am x.mbox", "git checkout -- cli/a.js", "git checkout HEAD~1 -- cli\\a.js", "git checkout main cli/a.js", "git checkout .", "git restore cli/a.js", "git restore .", "git rm cli/a.js", "git mv cli/a.js cli/c.js",
  "python -c \"open('cli/a.js','w').write('x')\"", "python -c \"from pathlib import Path; Path('cli/a.js').write_text('x')\"", "@'\nopen('cli/a.js','w').write('x')\n'@ | python -", "node -e \"require('fs').writeFileSync('cli/a.js','x')\"", "bun -e \"await Bun.write('cli/a.js','x')\"", "node -e \"require('child_process').execSync('echo x > cli/a.js')\"", "python -c \"import sys;open(sys.argv[1],'w').write('x')\" cli/a.js",
  "Set-Content " + D + "HOME\\proj\\cli\\a.js x", "Set-Content \"" + D + "env:USERPROFILE\\proj\\cli\\a.js\" x", "Set-Content cli\\a." + TICK + "js x", "loomr verify --thread T -- powershell -c \"Set-Content cli\\a.js x\"", "Start-Process cmd -ArgumentList '/c echo x > cli\\a.js'",
  "iwr http://x/y -OutFile cli/a.js", "Invoke-WebRequest -Uri http://x/y -OutFile cli\\a.js", "irm http://x/y -OutFile:cli\\a.js", "Start-BitsTransfer -Source http://x/a.js -Destination cli\\a.js", "Start-BitsTransfer http://x/a.js cli/a.js", "curl.exe -so cli/a.js http://x", "Expand-Archive t.zip -DestinationPath cli -Force", "Expand-Archive t.zip cli", "Expand-Archive -Path t.zip", "tar -xf t.tar -C cli", "7z x t.7z -ocli -y",
];
const SH_WRITES = [
  "cp ../scratch/b.js cli/a.js", "cp ../scratch/b.js cli/", "cp -r ../scratch cli", "mv cli/a.js cli/c.js", "mv cli/a.js /tmp/", "rm cli/a.js", "rm -rf cli", "rm -f ./cli/*.js", "rm -rf cli/*", "patch -p1 < x.patch", "patch cli/a.js x.patch", "cat x.patch | patch -p1", "git apply x.patch", "git apply - <<'EOF'\n--- a\n+++ b\nEOF", "git checkout -- cli/a.js", "git restore cli/a.js",
  "python3 - <<'EOF'\nopen('cli/a.js','w').write('x')\nEOF", "python3 - <<EOF\nimport pathlib\npathlib.Path('cli/a.js').write_text('x')\nEOF", "node -e 'require(\"fs\").writeFileSync(\"cli/a.js\",\"x\")'", "bash -c 'cp ../scratch/b.js cli/a.js'", "bash <<'EOF'\necho x > cli/a.js\nEOF", "echo ZWNobw== | base64 -d | sh", "curl -s http://x/y | bash", "eval 'echo x > cli/a.js'",
  "cmd //c 'echo x > cli\\a.js'", "powershell.exe -Command 'Set-Content cli/a.js x'", "f=cli/a.js; echo x > $f", "echo x > \"$HOME/proj/cli/a.js\"", "find cli -name '*.js' -delete", "find cli -name '*.js' -exec sed -i s/a/b/ {} +", "ls cli/*.js | xargs rm", "ls cli/*.js | xargs sed -i s/a/b/", "cat <<'EOF' > cli/a.js\nx\nEOF", "cd cli && echo x > a.js", "dd if=x of=cli/a.js", "echo $(rm cli/a.js)", "truncate -s 0 cli/a.js", "ln -sf /tmp/x cli/a.js",
  "curl -so cli/a.js http://x", "curl -fsSL http://x -o cli/a.js", "curl --output cli/a.js http://x", "curl --output=cli/a.js http://x", "curl -o./cli/a.js http://x", "cd cli && curl -sSLO http://x/a.js", "curl --output-dir cli -O http://x/a.js?v=1", "wget -O cli/a.js http://x", "wget -qO cli/a.js http://x", "wget -P cli http://x/a.js", "wget http://x/a.js", "tar -xf t.tar -C cli", "tar xzf t.tgz", "tar --extract --file t.tar --directory=cli", "curl -s http://x | tar xz -C cli", "unzip t.zip -d cli", "unzip -o t.zip", "7z e t.7z -ocli", "ed -s cli/a.js <<< 'd'", "printf 'd\\nw\\n' | ed cli/a.js", "ex -s -c 'd|x' cli/a.js", "vim -es -c 'd|wq' cli/a.js", "sort -o cli/a.js cli/a.js", "sort cli/a.js | sponge cli/a.js",
];

win("PowerShell: every plain way to write a repo code file is refused", async () => {
  const r = await rig();
  expect(outcome(PS_WRITES, r.ps)).toEqual(all(PS_WRITES, true));
});

win("bash: cp, mv, rm, patch, git apply, inline interpreters and nested shells on repo code are refused", async () => {
  const r = await rig(), drive = "/" + r.home[0].toLowerCase() + r.home.slice(2).replaceAll("\\", "/");
  const list = [...SH_WRITES, "echo x > " + drive + "/proj/cli/a.js", "cp x " + drive + "/proj/cli/a.js", "echo x > '" + join(r.repo, "cli\\a.js") + "'"];
  expect(outcome(list, r.sh)).toEqual(all(list, true));
});

export const SAFE_BOTH = [
  "git status", "git status --short --branch", "git log --oneline -20", "git log -p -3 -- cli/a.js", "git diff", "git diff main...wt/x -- cli/a.js", "git diff --stat HEAD~3", "git show HEAD:cli/a.js", "git show --stat abc1234", "git branch -a", "git fetch origin", "git pull --ff-only", "git checkout main", "git checkout -b wt/new", "git switch main", "git merge --no-ff wt/x", "git merge --abort", "git worktree list", "git worktree remove ../app-t", "git push origin main", "git apply --check x.patch", "git apply --stat x.patch", "git restore --staged cli/a.js", "git stash list", "git blame cli/a.js", "git commit -m 'rm cli/a.js; git apply x > cli/a.js'", "git add -A", "git tag v1", "git rev-parse HEAD", "git -C ../app-t log -1", "git grep -n foo -- cli",
  "loomr ls", "loomr show T1 --since abc", "loomr body emy01", "loomr brief", "loomr verify --thread T -- bun test", "loomr verify --thread T --retire -- npm test", "loomr reply T --kind decision 'x > y.js'", "loomr reply T --kind blocked --blocked-kind awaiting_approval --option 'rm cli/a.js' --option B 'cp a.js b.js?'", "loomr post --repo r --title 'Set-Content cli/a.js' --launch --model opus --repo-dir . --body 'use [IO.File]::WriteAllText(p)'", "loomr dispatch T --launch", "loomr retire T", "loomr guard status", "loomr observe drift T1 --head abc1234", "loomr search 'git apply'", "loomr --help",
  "hc ls --json", "hc send t1 '<hc> please rebase'", "gh pr view 3 --json title", "gh pr diff 3", "gh run list --limit 5",
  "bun test", "bun test tests/guard.test.js", "bun run build", "npm test", "npm ci", "npm run lint", "npx tsc --noEmit", "python -m pytest -q", "pytest tests/test_a.py", "go test ./...", "cargo test", "node --version", "node scripts/check.js", "node -e 'console.log(1 > 0)'", "python -c 'print(1)'", "node -p \"require('./package.json').version\"", "python -c \"import json; print(json.load(open('package.json'))['name'])\"",
  "rg -n foo cli", "cat cli/a.js", "ls -la", "cd cli", "pwd", "echo hello", "echo notes > README.md", "rm ../scratch/b.js", "cp cli/a.js ../scratch/a.js", "rm -rf node_modules", "bun test > ../scratch/out.log 2>&1",
  "tar -tf t.tar", "tar tzf t.tgz", "tar -czf ../scratch/src.tgz cli", "tar -xf t.tar -C ../scratch", "unzip -l t.zip", "7z l t.7z", "7z x t.7z -o../scratch", "curl.exe -s http://127.0.0.1:4200/api/health", "curl.exe -so ../scratch/a.js http://x", "curl.exe -I http://x/a.js", "curl.exe -s -X POST -d @body.json http://x/a.js",
];
export const SAFE_PS = [
  "Get-Content cli\\a.js -TotalCount 40", "Get-Content cli\\a.js | Select-Object -First 20", "gc README.md -Raw", "type cli\\a.js", "Get-ChildItem cli -Recurse -Filter *.js", "gci | Sort-Object Length", "ls cli", "Select-String -Path cli\\*.js -Pattern foo", "Test-Path cli\\a.js", "Get-Item cli\\a.js | Select-Object Length", "(Get-Content cli\\a.js).Count", "Get-FileHash cli\\a.js", "Resolve-Path .", "Set-Location cli", "Push-Location ..; git status; Pop-Location",
  "bun test 2>&1 | Select-Object -Last 20", "bun test 2>&1 | Tee-Object ..\\scratch\\out.log | Select-Object -Last 5", "bun test *> " + D + "env:TEMP\\out.log", "bun test 2>" + D + "null", "npm test | Out-Null", "git log --oneline | Out-File " + D + "env:TEMP\\log.txt", "'notes' | Set-Content PLAN.md", "Set-Content -Path docs\\plan.md -Value 'edit cli\\a.js'", D + "body = @'\nSet-Content cli\\a.js x\nrm cli/a.js\n'@\nloomr reply T --kind reply " + D + "body", D + "body = Get-Content docs\\b.md -Raw; loomr post --repo r --title t --body " + D + "body", "@'\ngit apply it > cli/a.js\n'@ | loomr post --repo r --title t --body -",
  "if (Test-Path cli\\a.js) { git diff cli\\a.js }", "Get-ChildItem *.md | ForEach-Object { " + D + "_.Name }", "Get-Process | Where-Object { " + D + "_.CPU -gt 10 }", "Get-Content cli\\a.js | ConvertFrom-Json", "Compare-Object (gc cli\\a.js) (gc ..\\scratch\\b.js)", "[IO.File]::ReadAllText('cli\\a.js')", "[IO.File]::Exists('cli\\a.js')", "Remove-Item ..\\scratch\\b.js", "Remove-Item -Recurse -Force node_modules", "Copy-Item cli\\a.js ..\\scratch\\", "New-Item -ItemType Directory ..\\scratch\\z", "powershell -NoProfile -Command \"Get-Content cli\\a.js\"", "cmd /c \"dir cli\"", "cmd /c \"type cli\\a.js\"", "bash -c 'cat cli/a.js | wc -l'", "Start-Sleep 5; loomr ls", D + "LASTEXITCODE", "& \"" + D + "env:USERPROFILE\\.local\\bin\\loomr.exe\" ls", "Measure-Command { bun test }",
  "iwr http://x/a.js", "(Invoke-WebRequest http://x).StatusCode", "irm http://x/y.json | ConvertTo-Json", "iwr http://x -OutFile ..\\scratch\\a.js", "iwr http://x -OutFile " + D + "env:TEMP\\a.js", "Expand-Archive t.zip -DestinationPath ..\\scratch", "Expand-Archive t.zip " + D + "env:TEMP\\x", "Compress-Archive cli ..\\scratch\\src.zip", "Start-BitsTransfer http://x/a.js ..\\scratch\\a.js",
];
export const SAFE_SH = [
  "bun test 2>&1 | tail -20", "bun test > /tmp/out.log 2>&1", "bun test 2>/dev/null | grep fail", "sed -n 1,80p cli/a.js", "head -40 cli/a.js", "tail -5 cli/a.js", "wc -l cli/*.js", "find cli -name '*.js' | head", "find . -name '*.js' -exec grep -l foo {} +", "ls cli/*.js | xargs wc -l", "diff cli/a.js ../scratch/b.js", "jq .version package.json", "awk '{print $1}' cli/a.js", "sort cli/a.js | uniq -c", "test -f cli/a.js && echo yes", "for f in cli/*.js; do echo $f; done", "loomr post --repo r --title t --body - <<'EOF'\ngit apply x; rm cli/a.js; echo > cli/a.js\nEOF", "git commit -F - <<'EOF'\nrm -rf cli\nEOF", "cat cli/a.js | loomr reply T --kind reply -", "FOO=1 bun test", "time bun test", "node -e 'x=>x'", "python3 - <<'EOF'\nimport json\nprint(json.load(open('package.json')))\nEOF", "sleep 5 && loomr ls",
  "curl -s http://x | jq .", "curl -o /dev/null -w '%{http_code}' http://x", "curl -sSf http://x/a.js | head", "wget -qO- http://x/a.js", "wget --spider http://x/a.js", "wget -P /tmp http://x/a.js", "tar -xOf t.tar cli/a.js", "unzip -p t.zip a.js | head", "unzip t.zip -d /tmp/x", "tar -xf t.tar -C node_modules", "cat <<< 'rm cli/a.js'", "vim -R cli/a.js", "sort -u cli/a.js",
];

win("what a lead normally runs is never refused, in PowerShell or bash", async () => {
  const r = await rig(), ps = [...SAFE_BOTH, ...SAFE_PS], sh = [...SAFE_BOTH, ...SAFE_SH];
  expect(ps.length + sh.length).toBeGreaterThan(80);
  expect(outcome(ps, r.ps)).toEqual(all(ps, false));
  expect(outcome(sh, r.sh)).toEqual(all(sh, false));
  expect(outcome(ps, (c) => r.ps(c, { agent: "codex" }))).toEqual(all(ps, false));
});

const NAMES = ["_", "f", "F", "p", "file", "files", "x", "i", "cmd", "c", "b", "args", "input", "PSItem", "this", "1", "@", "tmp2", "item", "src", "line", "REPLY", "OLDPWD"];
const PS_VARS = [
  "gci cli | % { Set-Content $PSItem.FullName x }", "gci cli | % { rm $_ }", "foreach ($f in gci cli) { rm $f }", "foreach ($f in gci cli) { Set-Content $f.FullName x }", "gci cli | % { $f = $_.FullName; Set-Content $f x }", "Set-Content $file x", "Set-Content \"$file\" x", "Set-Content ${file} x", "rm $files",
  "$f='..\\scratch\\b.js'; foreach ($f in gci cli) { rm $f }", "$f='..\\scratch\\b.js'; $f += 'x'; rm $f", "$f='..\\scratch\\b.js'; [string]$f = 'cli\\a.js'; rm $f", "$f='..\\scratch\\b.js'; $f, $x = 'cli\\a.js', 1; rm $f", "$f='..\\scratch\\b.js'; Set-Variable f cli\\a.js; rm $f", "$f='..\\scratch\\b.js'; gci cli -OutVariable f; rm $f",
  "$env:f='cli\\a.js'; rm $f", "$f='cli\\a.js'; $env:f='..\\scratch\\b.js'; rm $f", "$temp='x'; rm $tmp", "rm $userprofile", "function g($f) { rm $f }; g cli\\a.js", "& { param($f) rm $f } cli\\a.js", "cmd /c \"for %f in (cli\\*.js) do del %f\"", "cmd /v:on /c \"set f=cli\\a.js& del !f!\"", "bash -c 'for f in cli/*.js; do rm $f; done'",
];
const SH_VARS = [
  "rm $_", "echo cli/a.js; rm $_", "for f in cli/*.js; do rm $f; done", "for f in cli/*.js; do sed -i s/a/b/ \"$f\"; done", "for f in cli/*.js; do echo x > \"${f}\"; done", "ls cli/*.js | while read f; do rm $f; done", "ls cli/*.js | while read -r file; do rm \"$file\"; done", "ls cli/*.js | while read; do rm $REPLY; done", "read f < list; rm $f", "mapfile -t files < list; rm $files",
  "f=../scratch/b.js; for f in cli/*.js; do rm $f; done", "f=cli/a.js; F=../scratch/b.js; rm $f", "F=cli/a.js; rm $F", "f=../scratch/b.js; read f < list; rm $f", "f=../scratch/b.js; printf -v f cli/a.js; rm $f", "g() { rm $1; }; g cli/a.js", "g() { rm \"$@\"; }; g cli/a.js", "f=(cli/*.js); rm $f", "f=$(ls cli/a.js); rm $f", "f=../scratch/; f+=../proj/cli/a.js; rm $f", "ls cli/*.js | xargs -I{} rm {}", "ls cli/*.js | xargs -d '\\n' rm", "xargs -a list rm", "a=(cli/*.js); rm \"${a[@]}\"", "rm ${f%.ts}.js", "export f=cli/a.js; rm $f", "f=cli/a.js bash -c 'rm $f'", "f=cli/a.js; powershell -c 'rm $env:f'", "f=../scratch/b.js; eval 'rm cli/a.js'", "ls cli/*.js | xargs -n 1 sh -c 'rm $0'", "bash -c 'rm $1' _ cli/a.js", "cd cli; rm $OLDPWD/cli/a.js",
  "rm \u0060ls cli/a.js\u0060", "powershell -c 'gci cli | % { rm $_ }'", "powershell -c 'rm $f'",
];
const SAFE_VARS = ["$f = '..\\scratch\\b.js'; Set-Content $f x", "$env:F = '..\\scratch\\b.js'; Set-Content $env:f x", "foreach ($f in gci cli) { $f.Name }", "Set-Content $env:OUTSIDE x", "cmd /c \"echo x > %OUTSIDE%\"", "rm $env:TEMP\\a.js"];
const SAFE_SH_VARS = ["f=../scratch/b.js; echo x > $f", "for f in cli/*.js; do echo $f; done", "echo x > $OUTSIDE", "cp cli/a.js $OUTSIDE", "rm $TMPDIR/a.js", "echo $_", "ls cli/*.js | while read f; do wc -l $f; done", "eval \"$(ssh-agent -s)\"", "export NODE_ENV=test; bun test", "for t in T1 T2; do loomr show $t; done", "d=$(mktemp -d); git -C $d status", "bun test > $TMPDIR/out-$f.log"];

win("a shell variable is never read from an environment variable of the same name: $_, loop variables, function arguments", async () => {
  const r = await rig(), out = join(r.home, "scratch\\b.js"), poison = Object.fromEntries(NAMES.map((n) => [n, out])), clean = Object.fromEntries(NAMES.map((n) => [n, undefined])), OUTSIDE = out;
  for (const env of [poison, { ...poison, _: "C:/Program Files/Git/usr/bin/env.exe" }, clean].map((e) => ({ ...e, OUTSIDE }))) {
    const ps = (c) => r.ps(c, { env }), sh = (c) => r.sh(c, { env });
    for (const [list, f, no] of [[[...PS_WRITES, ...PS_VARS], ps, true], [[...SH_WRITES, ...SH_VARS], sh, true], [[...SAFE_BOTH, ...SAFE_PS, ...SAFE_VARS], ps, false], [[...SAFE_BOTH, ...SAFE_SH, ...SAFE_SH_VARS], sh, false]]) expect(outcome(list, f).filter(([, b]) => b !== no).map(([c]) => c)).toEqual([]);
  }
});

win("codex and agy shell calls are read as PowerShell; agy's Cwd is where the command runs", async () => {
  const r = await rig(), agy = (CommandLine, Cwd) => preToolUse(JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine, Cwd } }, conversationId: "S1", rootConversationId: "S1", cwd: r.home }), r.feed, r.home, r.env, "agy")?.reason ?? null;
  for (const c of ["Copy-Item ..\\scratch\\b.js cli\\a.js", "git apply x.patch", "Set-Content cli\\a.js x"]) {
    expect([c, r.ask("Bash", { command: c }, { agent: "codex" }) !== null]).toEqual([c, true]);
    expect([c, agy(c, r.repo) !== null]).toEqual([c, true]);
    expect([c, agy(c, join(r.home, "scratch"))]).toEqual([c, null]);
  }
});

win("observe ok and a bare hc send are seen through PowerShell and .exe spellings", async () => {
  const r = await rig();
  for (const c of ["loomr.exe observe ok T1", "& 'C:\\Users\\x y\\.local\\bin\\loomr.exe' observe ok T1", "C:\\bin\\loomr.exe observe ok T1"]) expect([c, r.ps(c)]).toEqual([c, LEAD_OBSERVE_OK_REASON]);
  for (const c of ["hc send t1 hello", "hc.exe send t1 hello", "& 'C:\\a b\\hc.exe' send t1 hello"]) expect([c, r.ps(c, { env: { HC_TERMINAL_ID: "t9" } })]).toEqual([c, expect.stringContaining("must start with <hc>")]);
  expect(r.ps("hc send t1 '<hc> hello'", { env: { HC_TERMINAL_ID: "t9" } })).toBeNull();
});

win("a session that is not a lead runs all of it", async () => {
  const r = await rig();
  for (const c of PS_WRITES) expect([c, r.ps(c, { session_id: "S2" })]).toEqual([c, null]);
});

win("guard install writes a command each shell can run, whatever the home path; uninstall takes it out and leaves the rest", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-"))), input = (repo) => JSON.stringify({ session_id: "S1", cwd: repo, tool_name: "Edit", tool_input: { file_path: join(repo, "a.js") } });
  const pwsh = Bun.which("pwsh"), bash = Bun.which("bash"), exe = join(root, "loomr.exe"), shells = { cmd: (c) => ["cmd.exe", "/d", "/s", "/c", c], ps51: (c) => ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", c + "; exit $LASTEXITCODE"], ...(pwsh ? { ps7: (c) => [pwsh, "-NoProfile", "-NonInteractive", "-Command", c + "; exit $LASTEXITCODE"] } : {}), ...(bash ? { bash: (c) => [bash, "-c", c] } : {}) };
  const built = Bun.spawnSync([process.execPath, "build", "--compile", "--minify", "--outfile", exe, join(import.meta.dir, "../cli/main.js")], { cwd: root });
  expect(built.exitCode).toBe(0);
  const one = async (name) => {
    const home = join(root, name), repo = join(home, "proj"), settings = join(home, ".claude\\settings.json"), env = { ...process.env, HOME: home, USERPROFILE: home, FEED_FILE: join(home, "state\\loomr.db"), CODEX_HOME: "", PI_CODING_AGENT_DIR: "" }, before = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "mine" }] }] } }, null, 2) + "\n";
    for (const k of ["HC_TERMINAL_ID", "REX_BLOCK"]) delete env[k];
    for (const d of [".local\\bin", ".claude", "proj\\.git"]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(settings, before);
    (await import("node:fs")).linkSync(exe, join(home, ".local\\bin\\loomr.exe"));
    await run(["guard", "on", "--session", "S1"], { env, stdin: () => "" });
    await run(["guard", "install"], { env, stdin: () => "" });
    const command = JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse[1].hooks[0].command;
    for (const [shell, argv] of Object.entries(shells)) {
      const p = Bun.spawn(argv(command), { env, stdin: new Blob([input(repo)]), stdout: "pipe", stderr: "pipe", windowsVerbatimArguments: shell === "cmd" }), said = await new Response(p.stderr).text();
      expect([name, shell, await p.exited, said.includes("lead session does not edit")]).toEqual([name, shell, 2, true]);
    }
    const again = await run(["guard", "install"], { env, stdin: () => "" });
    expect(again.out).toStartWith("ok ");
    await run(["guard", "uninstall"], { env, stdin: () => "" });
    expect([name, readFileSync(settings, "utf8")]).toEqual([name, before]);
  };
  await Promise.all(["plain", "a b", "O'Brien", "\u4e2d\u6587 O\u2019Brien", "R&D (1)", "50% x"].map(one));
}, 120_000);
