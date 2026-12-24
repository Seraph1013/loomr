# install.ps1 和 uninstall.ps1 共用：路径、找 bun、调用 loomr setup、把结果写成中文。PowerShell 5.1 和 7 都能用。
$ErrorActionPreference = "Stop"
$script:Utf8 = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $script:Utf8 } catch { }

function Write-Line([string]$Text) { [Console]::Out.WriteLine($Text) }
function Write-Bad([string]$Text) { [Console]::Error.WriteLine($Text) }
function Stop-Setup([string]$Text) { Write-Bad $Text; exit 1 }

function Get-FullPath([string]$Path) {
  return [System.IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)).TrimEnd('\')
}
function Get-SetupHome {
  $h = $env:USERPROFILE
  if (-not $h) { $h = $env:HOME }
  if (-not $h) { Stop-Setup "停下：找不到你的主目录（USERPROFILE 和 HOME 都是空的）。什么都没有改。" }
  return (Get-FullPath $h)
}
function Get-Setting([string]$Given, [string]$FromEnv, [string]$Default) {
  if ($Given) { return (Get-FullPath $Given) }
  if ($FromEnv) { return (Get-FullPath $FromEnv) }
  return (Get-FullPath $Default)
}

# 界面语言。写进模块里，第一次打开窗口就是中文，不用等模块自己去查。
function Get-DisplayLanguage {
  $desktop = Get-ItemProperty -LiteralPath "HKCU:\Control Panel\Desktop" -Name PreferredUILanguages -ErrorAction SilentlyContinue
  if ($desktop) { $first = @($desktop.PreferredUILanguages)[0]; if ($first) { return [string]$first } }
  $region = Get-ItemProperty -LiteralPath "HKCU:\Control Panel\International" -Name LocaleName -ErrorAction SilentlyContinue
  if ($region) { return [string]$region.LocaleName }
  return ""
}

# Windows 规定的命令行写法。不用 & 直接带参数，因为 5.1 和 7 对引号的处理不同。
function ConvertTo-Argument([string]$Value) {
  if ($Value -ne "" -and $Value -notmatch '[\s"]') { return $Value }
  $t = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
  $t = [regex]::Replace($t, '(\\+)$', '$1$1')
  return '"' + $t + '"'
}
function Invoke-Program([string]$File, [string[]]$Arguments, [string]$WorkDir) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $File
  $info.Arguments = (($Arguments | ForEach-Object { ConvertTo-Argument $_ }) -join " ")
  $info.WorkingDirectory = $WorkDir
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.StandardOutputEncoding = $script:Utf8
  $info.StandardErrorEncoding = $script:Utf8
  $info.EnvironmentVariables["USERPROFILE"] = $script:HomeDir
  $info.EnvironmentVariables["HOME"] = $script:HomeDir
  foreach ($name in @("FEED_FILE", "LOOMR_OUTBOX")) { if ($info.EnvironmentVariables.ContainsKey($name)) { $info.EnvironmentVariables.Remove($name) } }
  try { $p = [System.Diagnostics.Process]::Start($info) }
  catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    $blocked = ($e -is [System.ComponentModel.Win32Exception]) -and ($e.NativeErrorCode -eq 4551 -or $e.NativeErrorCode -eq 1260)
    return [pscustomobject]@{ Code = -1; Out = ""; Err = $e.Message; Blocked = $blocked }
  }
  $out = $p.StandardOutput.ReadToEndAsync()
  $err = $p.StandardError.ReadToEndAsync()
  $p.WaitForExit()
  return [pscustomobject]@{ Code = $p.ExitCode; Out = $out.Result; Err = $err.Result; Blocked = $false }
}

function Find-Bun([string]$Given) {
  if ($Given) {
    $full = Get-FullPath $Given
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { Stop-Setup "停下：-BunBin 指的文件不存在：$full。什么都没有改。" }
    return $full
  }
  $list = New-Object System.Collections.Generic.List[string]
  foreach ($cmd in @(Get-Command bun -All -ErrorAction SilentlyContinue)) {
    if (-not $cmd.Source) { continue }
    if ($cmd.Source -match '\.exe$') { $list.Add($cmd.Source) }
    else { $list.Add((Join-Path (Split-Path -Parent $cmd.Source) "node_modules\bun\bin\bun.exe")) }
  }
  $list.Add((Join-Path $script:HomeDir ".bun\bin\bun.exe"))
  if ($env:BUN_INSTALL) { $list.Add((Join-Path $env:BUN_INSTALL "bin\bun.exe")) }
  if ($env:SCOOP) { $list.Add((Join-Path $env:SCOOP "apps\bun\current\bun.exe")) }
  $list.Add((Join-Path $script:HomeDir "scoop\apps\bun\current\bun.exe"))
  if ($env:LOCALAPPDATA) { $list.Add((Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\bun.exe")) }
  $list.Add((Join-Path ([System.IO.Path]::GetTempPath()) "loomr-win\tools\bun.exe"))
  foreach ($p in $list) { if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } }
  Write-Bad "停下：没有找到 bun。Loomr 要用它把源码编译成 loomr.exe，只在安装时用，装完就不需要了。什么都没有改。"
  Write-Bad "  办法一：到 https://github.com/oven-sh/bun/releases 下载 bun-windows-x64.zip，解压到任意目录，再运行"
  Write-Bad "          .\install.ps1 -BunBin <解压目录>\bun.exe        （不需要安装，也不改 PATH）"
  Write-Bad "  办法二：已经装过 bun 的，把它的位置用 -BunBin 告诉我。"
  Write-Bad "  找过的地方：PATH，以及"
  foreach ($p in $list) { Write-Bad "    $p" }
  exit 1
}

$script:Words = @{
  "wrote" = "写入    {0}"; "linked" = "链接    {0}"; "removed" = "清掉    {0}"; "restored" = "还原    {0}"; "hook" = "拦截钩子 {0}"; "unhooked" = "去掉钩子 {0}"
  "keys-added" = "快捷键  已把 Loomr 的键加进 {0}，其他键没有动"
  "keys-repair" = "修复    {0} 里只剩 Loomr 的键（旧版安装造成的），已移走；下次打开 Herdr 时它会写回自己的默认键，随后 Loomr 再把自己的键加进去"
  "keys-later" = "快捷键  Herdr 还没有写过自己的快捷键文件，先不建。第一次用 Loomr 布局时会自动加上，Herdr 的默认键都在"
  "keys-theirs" = "保留    {0} 里的 {1} 是你自己写的，没有动"
  "keys-dropped" = "快捷键  已从 {0} 去掉 Loomr 的键，其他键没有动"
  "theirs" = "保留    {0} 是你自己的文件，没有覆盖"
  "skill-theirs" = "注意    {0} 已被别的 Skill 占用，没有覆盖；Loomr 的同名 Skill 因此没有装上"
  "changed-kept" = "保留    {0} 在安装之后被改过，没有动"
  "layout-edited" = "保留    你改过 loomr 布局，改过的那份存成了 {0}"
  "layout-broken" = "注意    你的布局 {0} 用到了模块 {1}，新版已经没有这个模块，那一块会是空的"
  "layout-moved" = "布局    当前布局 {0} 已不存在，改为 loomr"
  "helper-foreign" = "保留    {0} 不是 Loomr 装的，继续用它"; "helper-kept" = "保留    会话程序沿用已装的 {0}"
  "helper-none" = "注意    没有会话程序 {0}，桌面里的对话暂时读不到内容"
  "hook-bad" = "失败    {0} 不能修改（{1}）。原文件没有动，但这个程序的 Lead 没有拦截。修好文件后重跑一次"
  "json-skipped" = "保留    {0} 不是正确的 JSON，没有动"
  "codex-trust" = "注意    Codex 需要你先启动一次并接受新钩子（或在里面打开 /hooks），拦截才生效"
  "migrated" = "账本    已迁移 {0} 条事件、{1} 个线程。旧账本原样备份在 {2}"
  "unmigrated" = "账本    旧账本已放回 {0}。升级后新写的 {1} 条事件旧版看不到，保存在 {2}"
  "recovered" = "恢复    上次操作中途断了，已先还原到那次操作之前"; "finished" = "恢复    上次操作其实已经做完，只补上了记录"
  "same" = "没有变化。已经是这份源码装的版本 {0}"; "repaired" = "已修复。版本 {0}"
  "installed" = "装好了。版本 {0}"; "upgraded" = "升级好了。版本 {0}"; "way-back" = "想退回升级前的版本，运行：.\install.ps1 -Rollback"
  "rolled-back" = "已退回升级前的版本"; "old-copy" = "注意    {0} 原来指向 {1}，那里已经变了，改用升级时存下的副本"; "merged-back" = "合并    {0} 在升级后又被改过，只换回了 Loomr 的部分"
  "uninstalled" = "已卸载 Loomr。"; "nothing" = "没有找到已安装的 Loomr。"
  "kept-ledger" = "保留    账本（线程和历史）：{0}。要一起删，加 -PurgeState"; "kept-user" = "保留    你的定制：{0}（永远不会删）"; "kept-config" = "保留    Loomr 设置：{0}"
  "purged" = "删除    {0}"; "purged-keys" = "删除    {1} 里 Loomr 的 {0} 项界面状态"
  "would-put" = "会写入  {0}"; "would-remove" = "会清掉或还原 {0}"; "would-migrate" = "会迁移账本 {0}"; "would-unmigrate" = "会放回旧账本 {0}"; "would-purge" = "会删除账本 {0}"
  "refuse:taken" = "停下：{0} 已经存在，而且不是 Loomr 装的。把它移走或改名后重跑。什么都没有改。"
  "refuse:bad-json" = "停下：{0} 不是正确的 JSON（{1}）。修好它再重跑。什么都没有改。"
  "refuse:same-folder" = "停下：旧版就是从这个目录装的，而目录里的代码已经换成新版，升级后将无法退回旧版。什么都没有改。`n  建议：把新版放到另一个目录再安装。`n  不需要退回旧版的话，加 -AcceptNoReturn 重跑。"
  "refuse:undone" = "停下：中途出错（{0}）。已经全部还原到运行之前，可以直接重跑。"
  "refuse:unfinished" = "停下：写安装记录时出错（{0}）。账本和程序的先后还没有对齐，先不要打开 Loomr。`n  看看磁盘是不是满了，然后再运行同一个脚本，会先接着做完或还原。"
  "refuse:stuck" = "停下：{0}。这些文件没能还原：{1}`n  多半是被某个程序占用。关掉它再运行同一个脚本，会接着还原。"
  "refuse:cut-off" = "上次操作中途断了。去掉 -DryRun 运行一次，会先自动还原。"
  "refuse:two-ledgers" = "停下：{0} 里同时有旧账本 feed-v2.jsonl 和新账本 loomr.db，不能判断以哪个为准。什么都没有改。"
  "refuse:ledger-halfway" = "停下：以前有一次账本迁移只做了一半。先运行 loomr migrate --rollback {0}。什么都没有改。"
  "refuse:serve" = "停下：loomr serve 正在使用旧账本 {0}（进程 {1}），现在迁移会丢数据。什么都没有改。`n  在它的终端里按 Ctrl+C 停掉；找不到那个终端就运行 taskkill /PID {1} /F，然后重跑。"
  "refuse:not-installed" = "停下：没有找到已安装的 Loomr，没有可退回的版本。"; "refuse:no-way-back" = "停下：这是第一次安装，或者更早的版本已经清掉，没有可退回的版本。想去掉 Loomr，用 .\uninstall.ps1。"
  "refuse:twice" = "停下：另一个 Loomr 安装或卸载正在进行。等它结束再试。"; "refuse:no-mod" = "停下：{0} 里没有 mods\loomr，源码不完整。"; "refuse:no-build" = "停下：没有找到编译好的 {0}。"
  "refuse:error" = "停下：出错了（{0}）。"
}
$script:Kinds = @{ "chat" = "Herdr 窗口的会话程序：关掉 Herdr 窗口"; "worker" = "正在干活的 worker：等它做完，或在它的终端里结束"; "serve" = "loomr serve：在它的终端按 Ctrl+C"; "lead" = "Lead：在它的终端里结束"; "other" = "loomr 进程"; "follow" = "loomr follow：在它的终端按 Ctrl+C"; "guard" = "拦截钩子：稍等几秒"; "feed" = "Herdr 窗口的会话程序：关掉 Herdr 窗口"; "setup" = "另一个安装或卸载" }

function Show-Report([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  foreach ($line in [System.IO.File]::ReadAllLines($Path, $script:Utf8)) {
    if (-not $line) { continue }
    $item = $line | ConvertFrom-Json
    $values = @($item.args)
    if ($item.key -eq "refuse:running") {
      Write-Bad "停下：Loomr 还在运行，现在动手会停在一半。什么都没有改。先关掉下面这些，再重跑："
      foreach ($v in $values) {
        $part = $v -split '\|', 3
        $kind = $script:Kinds[$part[1]]
        if (-not $kind) { $kind = $script:Kinds["other"] }
        Write-Bad ("  进程 {0}  {1}`n        {2}" -f $part[0], $kind, $part[2])
      }
      continue
    }
    $word = $script:Words[$item.key]
    if (-not $word) { $word = $item.key + " " + ($values -join " ") }
    else { for ($i = 0; $i -lt $values.Count; $i++) { $word = $word.Replace("{" + $i + "}", [string]$values[$i]) } }
    if ($item.key -like "refuse:*") { Write-Bad $word } else { Write-Line $word }
  }
}
function Invoke-Setup([string]$Exe, [string[]]$Before, [string[]]$Arguments) {
  $report = Join-Path ([System.IO.Path]::GetTempPath()) ("loomr-setup-" + [guid]::NewGuid().ToString("N") + ".txt")
  try {
    $r = Invoke-Program $Exe ($Before + $Arguments + @("--home", $script:HomeDir, "--report", $report)) $script:HomeDir
    Show-Report $report
    if (-not (Test-Path -LiteralPath $report)) { Write-Bad ("停下：安装程序没有正常结束（退出码 {0}）。再运行一次会先自动还原。{1}" -f $r.Code, $r.Err.Trim()); return 1 }
    return $r.Code
  } finally { if (Test-Path -LiteralPath $report) { Remove-Item -LiteralPath $report -Force -ErrorAction SilentlyContinue } }
}
function Get-Installed([string]$Store) {
  $file = Join-Path $Store "installed.json"
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $null }
  try { return ([System.IO.File]::ReadAllText($file, $script:Utf8) | ConvertFrom-Json) } catch { return $null }
}
function Get-InstalledExe([string]$Store) {
  $now = Get-Installed $Store
  $dirs = @()
  if ($now) { $dirs += [string]$now.current }
  $versions = Join-Path $Store "versions"
  if (Test-Path -LiteralPath $versions -PathType Container) { $dirs += @(Get-ChildItem -LiteralPath $versions -Directory | Sort-Object Name -Descending | ForEach-Object { $_.Name }) }
  foreach ($d in $dirs) { $exe = Join-Path (Join-Path $versions $d) "bin\loomr.exe"; if (Test-Path -LiteralPath $exe -PathType Leaf) { return $exe } }
  return $null
}
