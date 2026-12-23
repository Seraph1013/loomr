# 卸载 Loomr：逐项撤回 install.ps1 做过的事，其他一概不动。账本、你的定制和 Loomr 设置默认保留，并告诉你在哪。
#
#   .\uninstall.ps1               卸载
#   .\uninstall.ps1 -DryRun       只列出会撤回什么
#   .\uninstall.ps1 -PurgeState   连账本（线程和历史）和界面状态一起删。不能恢复；loomr-user 仍然保留
#
#   -HerdrAppHome <目录>、-BinDir <目录>   只在卸载旧版、且当时装在别处时需要
#   -BunBin <文件>                         只在卸载旧版时需要
[CmdletBinding()]
param([switch]$DryRun, [switch]$PurgeState, [string]$HerdrAppHome = "", [string]$BinDir = "", [string]$BunBin = "")

$src = $PSScriptRoot
. (Join-Path $src "scripts\setup-common.ps1")
$script:HomeDir = Get-SetupHome
$store = Join-Path $script:HomeDir ".local\share\loomr"
$herdr = Get-Setting $HerdrAppHome $env:HERDR_APP_HOME (Join-Path $script:HomeDir ".config\herdr-app")
$bin = Get-Setting $BinDir $env:LOOMR_BIN_DIR (Join-Path $script:HomeDir ".local\bin")
$arguments = @("--herdr", $herdr, "--bin", $bin)
if ($DryRun) { $arguments += "--dry-run" }
if ($PurgeState) { $arguments += "--purge-state" }

$exe = Get-InstalledExe $store
$before = @("setup", "uninstall")
$old = @((Join-Path $herdr ".loomr-manifest.json"), (Join-Path $herdr "loomr\paths.json"), (Join-Path $bin ".loomr-bin-manifest.json")) | Where-Object { Test-Path -LiteralPath $_ }
if (-not $exe -and -not $old) {
  $state = Join-Path $script:HomeDir "loomr\.state"
  Write-Line "没有找到已安装的 Loomr。"
  foreach ($p in (@($state) + @("loomr", "loomr-flockbook", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs", "spec01-feed" | ForEach-Object { Join-Path $herdr ("data\" + $_) }))) {
    if (-not (Test-Path -LiteralPath $p)) { continue }
    if (-not $PurgeState) { if ($p -eq $state) { Write-Line ("保留    账本（线程和历史）：{0}。要删，加 -PurgeState" -f $p) }; continue }
    if ($DryRun) { Write-Line ("会删除  {0}" -f $p); continue }
    try { [System.IO.Directory]::Delete($p, $true); Write-Line ("删除    {0}" -f $p) } catch { Stop-Setup ("停下：{0} 没有删干净，多半有 loomr 进程还在用：{1}" -f $p, $_.Exception.Message) }
  }
  exit 0
}
if (-not $exe) {
  $main = Join-Path $src "cli\main.js"
  if (-not (Test-Path -LiteralPath $main -PathType Leaf)) { Stop-Setup "没有找到已安装的 Loomr。要卸载旧版，请在新版源码目录里运行这个脚本。" }
  $exe = Find-Bun $BunBin
  $before = @($main) + $before
}
Set-Location -LiteralPath $script:HomeDir
$code = Invoke-Setup $exe $before $arguments
if ($code -ne 0 -or $DryRun) { exit $code }

# 程序目录里有刚才运行的 loomr.exe，要等它退出后由这里来删。
if (Test-Path -LiteralPath $store) {
  for ($i = 0; $i -lt 20 -and (Test-Path -LiteralPath $store); $i++) {
    try { [System.IO.Directory]::Delete($store, $true) } catch { Start-Sleep -Milliseconds 250 }
  }
  if (Test-Path -LiteralPath $store) { Stop-Setup "Loomr 已经停用，但程序目录没有删干净，多半被占用：$store。稍后再运行一次 uninstall.ps1。" }
}
foreach ($d in @((Join-Path $script:HomeDir ".local\share"), (Join-Path $script:HomeDir ".local"))) { if ((Test-Path -LiteralPath $d) -and @(Get-ChildItem -LiteralPath $d -Force).Count -eq 0) { [System.IO.Directory]::Delete($d, $false) } }
exit 0
