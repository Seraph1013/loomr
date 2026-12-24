# 在 Windows 上安装、升级 Loomr，或退回升级前的版本。不需要管理员、WSL 或 Git Bash；重跑是安全的。
#
#   .\install.ps1              安装；已经装过就是升级，旧账本会先备份再迁移
#   .\install.ps1 -Rollback    退回升级前的版本，账本一起退回
#   .\install.ps1 -DryRun      只列出会改什么，不动手
#
#   -BunBin <文件>        用哪个 bun.exe（默认自动找）。只在编译时用
#   -HerdrAppHome <目录>  Herdr 配置目录（默认 HERDR_APP_HOME，再默认 %USERPROFILE%\.config\herdr-app）
#   -BinDir <目录>        loomr.exe 放哪里（默认 LOOMR_BIN_DIR，再默认 %USERPROFILE%\.local\bin）
#   -SkipModfeed          不编译会话程序
#   -AcceptNoReturn       旧版和新版在同一个目录时仍然升级，之后不能退回旧版
#
# 程序装在 %USERPROFILE%\.local\share\loomr，与这个源码目录无关：装完后移动、删除源码都不影响使用。
[CmdletBinding()]
param([switch]$Rollback, [switch]$DryRun, [string]$BunBin = "", [string]$HerdrAppHome = "", [string]$BinDir = "", [switch]$SkipModfeed, [switch]$AcceptNoReturn)

$src = $PSScriptRoot
. (Join-Path $src "scripts\setup-common.ps1")
$script:HomeDir = Get-SetupHome
$store = Join-Path $script:HomeDir ".local\share\loomr"
$known = Get-Installed $store
$oldHerdr = ""; $oldBin = ""
if ($known) { $oldHerdr = [string]$known.herdr; $oldBin = [string]$known.bin }
if ($env:HERDR_APP_HOME) { $oldHerdr = $env:HERDR_APP_HOME }
if ($env:LOOMR_BIN_DIR) { $oldBin = $env:LOOMR_BIN_DIR }
$herdr = Get-Setting $HerdrAppHome $oldHerdr (Join-Path $script:HomeDir ".config\herdr-app")
$bin = Get-Setting $BinDir $oldBin (Join-Path $script:HomeDir ".local\bin")
$flags = @()
if ($DryRun) { $flags += "--dry-run" }

if ($Rollback) {
  $exe = Get-InstalledExe $store
  if (-not $exe) { Stop-Setup "停下：没有找到已安装的 Loomr，没有可退回的版本。" }
  exit (Invoke-Setup $exe @("setup", "rollback") $flags)
}

if (-not (Test-Path -LiteralPath (Join-Path $src "cli\main.js") -PathType Leaf)) { Stop-Setup "停下：请在 Loomr 源码目录里运行 install.ps1。只想退回旧版的话加 -Rollback。" }
$bun = Find-Bun $BunBin
$id = [DateTime]::UtcNow.ToString("yyyyMMdd'T'HHmmss'Z'") + "-" + $PID
$tryDir = Join-Path ([System.IO.Path]::GetTempPath()) ("loomr-dry-" + $id)
if ($DryRun) { $version = Join-Path $tryDir $id } else { $version = Join-Path $store ("versions\" + $id) }
$build = Join-Path $version "build"
$locale = Get-DisplayLanguage
$ok = $false
$empty = @((Join-Path $script:HomeDir ".local\share"), (Join-Path $script:HomeDir ".local")) | Where-Object { -not (Test-Path -LiteralPath $_) }

# 每次换一种编译选项，产物内容就不同：智能应用控制偶尔会拦下某一份未签名的 exe，换一份通常就能过。
function Build-Program([string]$Entry, [string]$Name, [string[]]$Define, [string[]]$TryWith) {
  $to = Join-Path $version ("bin\" + $Name)
  $why = ""
  foreach ($options in @(@("--minify", "--bytecode"), @("--minify"), @("--bytecode"))) {
    if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Force }
    $r = Invoke-Program $bun (@("build", "--compile") + $options + $Define + @($Entry, "--outfile", $to)) $build
    if ($r.Code -ne 0 -or -not (Test-Path -LiteralPath $to -PathType Leaf)) { throw ("编译 {0} 失败：{1}" -f $Name, ($r.Err + $r.Out).Trim()) }
    $t = Invoke-Program $to $TryWith $build
    if ($t.Code -eq 0) { return }
    $why = $t.Err.Trim()
    if (-not $t.Blocked) { throw ("编译出的 {0} 不能运行：{1}" -f $Name, $why) }
    Write-Line ("重试    Windows 拦下了刚编译的 {0}，换一种编译选项再试" -f $Name)
  }
  throw ("Windows 的智能应用控制连续拦下了 {0}：{1}。这不是源码的问题，过一会儿重跑通常就好。不要为此关闭智能应用控制，关掉后不一定能重新打开。" -f $Name, $why)
}

try {
  [void][System.IO.Directory]::CreateDirectory($build)
  [void][System.IO.Directory]::CreateDirectory((Join-Path $version "bin"))
  $head = ""
  $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($git) { $h = Invoke-Program $git.Source @("-C", $src, "rev-parse", "HEAD") $build; if ($h.Code -eq 0) { $head = $h.Out.Trim() } }
  Write-Line ("编译    loomr.exe（用 {0}）" -f $bun)
  Build-Program (Join-Path $src "cli\main.js") "loomr.exe" @("--define", ('__LOOMR_HEAD__="' + $head + '"')) @("--version")
  $modfeed = Join-Path $src "cli\modfeed.js"
  if (-not $SkipModfeed -and (Test-Path -LiteralPath $modfeed -PathType Leaf)) {
    Write-Line "编译    会话程序 flockbook-modfeed.exe"
    Build-Program $modfeed "flockbook-modfeed.exe" @("--windows-hide-console") @("version", "--home", $herdr)
  }
  Remove-Item -LiteralPath $build -Recurse -Force
  $exe = Join-Path $version "bin\loomr.exe"
  $code = Invoke-Setup $exe @("setup", "stage") (@("--src", $src, "--version-dir", $version, "--bin", $bin) + $(if ($head) { @("--head", $head) } else { @() }) + $(if ($locale) { @("--locale", $locale) } else { @() }))
  if ($code -eq 0) {
    if ($AcceptNoReturn) { $flags += "--accept-no-return" }
    $code = Invoke-Setup $exe @("setup", "install") (@("--src", $src, "--version-dir", $version, "--herdr", $herdr, "--bin", $bin) + $flags)
  }
  $now = Get-Installed $store
  $ok = ($now -and ([string]$now.current -eq $id))
} catch { Write-Bad ("停下：" + $_.Exception.Message + " 已装的版本没有动。"); $code = 1 }
finally {
  if ($DryRun) { if (Test-Path -LiteralPath $tryDir) { Remove-Item -LiteralPath $tryDir -Recurse -Force -ErrorAction SilentlyContinue } }
  elseif (-not $ok -and -not (Test-Path -LiteralPath (Join-Path $store "txn")) ) { foreach ($p in @($version, (Join-Path $store "versions"), $store)) { if ((Test-Path -LiteralPath $p) -and ($p -eq $version -or @(Get-ChildItem -LiteralPath $p -Force).Count -eq 0)) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue } } }
  elseif (-not $ok -and (Test-Path -LiteralPath $version)) { Remove-Item -LiteralPath $version -Recurse -Force -ErrorAction SilentlyContinue }
  foreach ($p in @($empty)) { if ($p -and (Test-Path -LiteralPath $p) -and @(Get-ChildItem -LiteralPath $p -Force).Count -eq 0) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue } }
}

if ($code -eq 0 -and -not $DryRun) {
  $onPath = @(([string]$env:PATH) -split ';' | Where-Object { $_.Trim().TrimEnd('\') -ieq $bin }).Count -gt 0
  if (-not $onPath) { Write-Line ("提示    {0} 不在 PATH 里。桌面和拦截不受影响；想在终端里直接敲 loomr，把它加进用户 PATH。" -f $bin) }
  Write-Line "提示    打开着的 Herdr 窗口要重开一次。在 Herdr 里按 Ctrl+Shift+L 可以切换到 loomr 布局。"
}
exit $code
