# Loomr native Windows installer (Windows PowerShell 5.1 and PowerShell 7+): no WSL, no Git Bash, no admin.
# Builds bin\loomr.exe and flockbook-modfeed.exe with Bun, links Herdr mods as directory junctions, copies
# layouts/themes, writes <HERDR_APP_HOME>\loomr\paths.json and .loomr-manifest.json, installs the guard hooks
# and the skills. It is safe to re-run; uninstall.ps1 undoes it item by item.
#
#   -SkipModfeed        install without flockbook-modfeed (same as LOOMR_SKIP_MODFEED=1)
#   -HerdrAppHome <dir> Herdr app home (default: HERDR_APP_HOME or %USERPROFILE%\.config\herdr-app)
#   -ModSrc <dir>       another mods\loomr checkout (default: LOOMR_MOD_SRC or .\mods\loomr)
#   -BinDir <dir>       where loomr.exe/loom.exe/feed.exe go (default: LOOMR_BIN_DIR or %USERPROFILE%\.local\bin)
#   -NoPathEdit         never touch or suggest PATH changes
#   -AddToPath          add BinDir to the User Path (registry) when it is not there yet
#   -BunBin <path>      bun.exe to use (default: bun on PATH, then %USERPROFILE%\.bun\bin\bun.exe)
#
# Environment: HERDR_APP_HOME, LOOMR_SKIP_MODFEED=1, LOOMR_MOD_SRC, LOOMR_BIN_DIR, FLOCKBOOK_RELEASE_URL.
[CmdletBinding()]
param(
  [switch]$SkipModfeed,
  [string]$HerdrAppHome = "",
  [string]$ModSrc = "",
  [string]$BinDir = "",
  [switch]$NoPathEdit,
  [switch]$AddToPath,
  [string]$BunBin = ""
)

$src = $PSScriptRoot
if (-not $src) { $src = Split-Path -Parent $MyInvocation.MyCommand.Path }
$src = [System.IO.Path]::GetFullPath($src)

function Say([string]$tag, [string]$msg) { [Console]::Out.WriteLine(("{0,-6} {1}" -f $tag, $msg)) }

function Refuse([string]$msg) {
  [Console]::Error.WriteLine("refuse: $msg")
  exit 1
}

function Get-HomeDir {
  $h = $env:USERPROFILE
  if (-not $h) { $h = $env:HOME }
  if (-not $h) { $h = $HOME }
  if (-not $h) { return $null }
  return [System.IO.Path]::GetFullPath($h)
}

$homeDir = Get-HomeDir
if (-not $homeDir) { Refuse "cannot find your home directory (USERPROFILE and HOME are empty)" }
# cli/feed.js guard install/uninstall reads HOME on Windows; point it at the real Windows home for the child runs.
$env:HOME = $homeDir

$dst = $HerdrAppHome
if (-not $dst -and $env:HERDR_APP_HOME) { $dst = $env:HERDR_APP_HOME }
if (-not $dst) { $dst = Join-Path $homeDir ".config\herdr-app" }
$dst = [System.IO.Path]::GetFullPath($dst)

$modSrc = $ModSrc
if (-not $modSrc -and $env:LOOMR_MOD_SRC) { $modSrc = $env:LOOMR_MOD_SRC }
if (-not $modSrc) { $modSrc = Join-Path $src "mods\loomr" }
$modSrc = [System.IO.Path]::GetFullPath($modSrc)

$binDir = $BinDir
if (-not $binDir -and $env:LOOMR_BIN_DIR) { $binDir = $env:LOOMR_BIN_DIR }
if (-not $binDir) { $binDir = Join-Path $homeDir ".local\bin" }
$binDir = [System.IO.Path]::GetFullPath($binDir)

$skipModfeedEnv = ($env:LOOMR_SKIP_MODFEED -eq "1")
$skipModfeed = ([bool]$SkipModfeed) -or $skipModfeedEnv

$loomrRoots = @(
  $src,
  (Join-Path $homeDir "loomr"),
  (Join-Path $homeDir "loom"),
  (Join-Path $homeDir "herdr-spec01"),
  $modSrc
)

# ---- helpers ----------------------------------------------------------------------------------------------------

function Get-Sha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try { $bytes = $sha.ComputeHash($stream) } finally { $stream.Dispose() }
  } finally { $sha.Dispose() }
  $hex = ([System.BitConverter]::ToString($bytes) -replace "-", "")
  return $hex.ToLowerInvariant()
}

function New-Dir([string]$Path) {
  if (-not [System.IO.Directory]::Exists($Path)) { [void][System.IO.Directory]::CreateDirectory($Path) }
}

function Write-TextAtomic([string]$Path, [string]$Text) {
  $dir = Split-Path -Parent $Path
  if ($dir) { New-Dir $dir }
  $tmp = "$Path.tmp.$PID"
  [System.IO.File]::WriteAllText($tmp, $Text, (New-Object System.Text.UTF8Encoding($false)))
  try { Move-Item -LiteralPath $tmp -Destination $Path -Force -ErrorAction Stop }
  catch { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; Refuse "cannot write $Path`: $($_.Exception.Message)" }
}

function Move-Atomic([string]$From, [string]$To) {
  $dir = Split-Path -Parent $To
  if ($dir) { New-Dir $dir }
  try { Move-Item -LiteralPath $From -Destination $To -Force -ErrorAction Stop }
  catch { Refuse "cannot replace $To (is it in use?): $($_.Exception.Message)" }
}

function Normalize-Path([string]$Path) {
  if (-not $Path) { return "" }
  $p = [string]$Path
  if ($p.StartsWith("\\?\UNC\")) { $p = "\\" + $p.Substring(8) }
  elseif ($p.StartsWith("\\?\")) { $p = $p.Substring(4) }
  try { $p = [System.IO.Path]::GetFullPath($p) } catch { }
  return $p.TrimEnd('\').ToLowerInvariant()
}

function Test-UnderRoot([string]$Path, [string]$Root) {
  $p = Normalize-Path $Path
  $r = Normalize-Path $Root
  if (-not $p -or -not $r) { return $false }
  if ($p -eq $r) { return $true }
  $prefix = $r + "\"
  return $p.StartsWith($prefix)
}

function Get-Reparse([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  if (-not $item) { return $null }
  $attr = [System.IO.FileAttributes]$item.Attributes
  $isReparse = (($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
  $linkType = $null
  if ($item.PSObject.Properties.Name -contains "LinkType") { $linkType = $item.LinkType }
  $target = $null
  if ($isReparse -and ($item.PSObject.Properties.Name -contains "Target")) {
    $target = $item.Target
    if ($target -is [System.Array]) { $target = [string]($target | Select-Object -First 1) }
    if ($target) { $target = [string]$target }
  }
  return [pscustomobject]@{
    Item = $item
    IsReparse = $isReparse
    LinkType = $linkType
    Target = $target
    IsDir = ($item.PSIsContainer -eq $true)
  }
}

function New-Junction([string]$Target, [string]$Link) {
  New-Dir (Split-Path -Parent $Link)
  $out = & cmd.exe /d /c mklink /J $Link $Target 2>&1
  if ($LASTEXITCODE -ne 0) { Refuse "could not create junction $Link -> $Target`: $(($out | ForEach-Object { "$_" }) -join ' ')" }
}

function Link-LoomrDirs([string]$Target, [string]$Link) {
  $existing = Get-Item -LiteralPath $Link -Force -ErrorAction SilentlyContinue
  if ($existing) {
    $info = Get-Reparse $Link
    if (-not $info -or -not $info.IsReparse -or $info.LinkType -ne "Junction") {
      Refuse "$Link exists and is not a junction"
    }
    if ((Normalize-Path $info.Target) -eq (Normalize-Path $Target)) {
      Say "ok" "$Link"
      return
    }
    $replaceable = $false
    foreach ($root in $loomrRoots) { if (Test-UnderRoot $info.Target $root) { $replaceable = $true; break } }
    if (-not $replaceable) {
      Refuse "$Link is a junction to another place ($($info.Target)); move it away and run .\install.ps1 again"
    }
    [System.IO.Directory]::Delete($Link, $false)
    New-Junction $Target $Link
    Say "linked" "$Link -> $Target"
    return
  }
  New-Junction $Target $Link
  Say "linked" "$Link -> $Target"
}

function Invoke-NativeQuiet([string]$Exe, [string[]]$Arguments) {
  $out = & $Exe @Arguments 2>&1
  $code = $LASTEXITCODE
  return [pscustomobject]@{ Code = $code; Output = (($out | ForEach-Object { "$_" }) -join "`n") }
}

function Install-HardlinkOrCopy([string]$Target, [string]$Link) {
  $existing = Get-Item -LiteralPath $Link -Force -ErrorAction SilentlyContinue
  if ($existing) { Remove-Item -LiteralPath $Link -Force -ErrorAction Stop }
  try { $null = New-Item -ItemType HardLink -Path $Link -Target $Target -ErrorAction Stop }
  catch { Copy-Item -LiteralPath $Target -Destination $Link -Force -ErrorAction Stop }
}

# ---- bun: required to build bin\loomr.exe (no .cmd fallback for the binaries it builds) --------------------------

$bun = $null
if ($BunBin) {
  if (Test-Path -LiteralPath $BunBin -PathType Leaf) { $bun = [System.IO.Path]::GetFullPath($BunBin) }
  else { Refuse "-BunBin is not a file: $BunBin" }
}
if (-not $bun) {
  $cmd = Get-Command bun -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) { $bun = $cmd.Source }
}
if (-not $bun) {
  $candidate = Join-Path $homeDir ".bun\bin\bun.exe"
  if (Test-Path -LiteralPath $candidate -PathType Leaf) { $bun = $candidate }
}
if (-not $bun) { Refuse "bun is required to build bin/loomr.exe (install from https://bun.sh)" }

# ---- manifest and paths.json ownership: read the prior manifest before changing anything --------------------------

$manifestPath = Join-Path $dst ".loomr-manifest.json"
$manifestFiles = @{}
$oldPathsJsonPath = $null
$oldPathsJsonSha = $null
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  try {
    $oldManifest = [System.IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
    if ($oldManifest) {
      if (($oldManifest.PSObject.Properties.Name -contains "files") -and $oldManifest.files) {
        foreach ($prop in $oldManifest.files.PSObject.Properties) { $manifestFiles[$prop.Name] = [string]$prop.Value }
      }
      if (($oldManifest.PSObject.Properties.Name -contains "pathsJson") -and $oldManifest.pathsJson) {
        $pj = $oldManifest.pathsJson
        if ($pj -is [string]) {
          $oldPathsJsonPath = [string]$pj
        } else {
          if (($pj.PSObject.Properties.Name -contains "path") -and $pj.path) { $oldPathsJsonPath = [string]$pj.path }
          if (($pj.PSObject.Properties.Name -contains "sha256") -and $pj.sha256) { $oldPathsJsonSha = [string]$pj.sha256 }
        }
      }
      if (-not $oldPathsJsonSha -and ($oldManifest.PSObject.Properties.Name -contains "pathsJsonSha256") -and $oldManifest.pathsJsonSha256) {
        $oldPathsJsonSha = [string]$oldManifest.pathsJsonSha256
      }
    }
  } catch {
    Say "skip" "$manifestPath`: not valid JSON, ignored"
    $manifestFiles = @{}
    $oldPathsJsonPath = $null
    $oldPathsJsonSha = $null
  }
}

# paths.json: lets the Herdr GUI find loomr.exe even when its PATH has not picked up <BinDir> yet.
# Refuse to overwrite a pre-existing file that is not manifest-owned and unmodified since install.
$pathsDir = Join-Path $dst "loomr"
$pathsFile = Join-Path $pathsDir "paths.json"
$pathsExisting = Get-Item -LiteralPath $pathsFile -Force -ErrorAction SilentlyContinue
if ($pathsExisting) {
  if ($pathsExisting.PSIsContainer) { Refuse "$pathsFile exists and is not a file" }
  $pathsRecorded = ($oldPathsJsonPath -and ((Normalize-Path $oldPathsJsonPath) -eq (Normalize-Path $pathsFile)))
  if (-not $pathsRecorded) {
    Refuse "$pathsFile exists and is not recorded in $manifestPath (move it away and run install.ps1 again)"
  }
  if (-not $oldPathsJsonSha) {
    Refuse "$pathsFile is recorded in $manifestPath without a sha256 (move it away and run install.ps1 again)"
  }
  $pathsCurrentSha = Get-Sha256 $pathsFile
  if ($pathsCurrentSha -ne $oldPathsJsonSha.ToLowerInvariant()) {
    Refuse "$pathsFile was modified since install.ps1 wrote it (move it away and run install.ps1 again)"
  }
}

# Pre-flight conflict checks BEFORE building binaries or modifying any target directory, so a refusal leaves
# zero partial install side effects.
$binManifest = Join-Path $binDir ".loomr-bin-manifest.json"
$knownBinFiles = @{}
if (Test-Path -LiteralPath $binManifest -PathType Leaf) {
  try {
    $doc = [System.IO.File]::ReadAllText($binManifest) | ConvertFrom-Json
    if ($doc -and ($doc.PSObject.Properties.Name -contains "files") -and $doc.files) {
      foreach ($prop in $doc.files.PSObject.Properties) { $knownBinFiles[$prop.Name] = [string]$prop.Value }
    }
  } catch { $knownBinFiles = @{} }
}
foreach ($alias in @("loomr.exe", "loom.exe", "feed.exe")) {
  $dest = Join-Path $binDir $alias
  $existing = Get-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
  if (-not $existing) { continue }
  if ($existing.PSIsContainer) { Refuse "$dest exists and is not a file" }
  if (-not $knownBinFiles.ContainsKey($alias)) {
    Refuse "$dest exists and is not recorded in $binManifest (move it away, or install somewhere else with -BinDir)"
  }
}

$preModsDir = Join-Path $dst "mods"
$preSrcModsDir = Join-Path $src "mods"
if (Test-Path -LiteralPath (Join-Path $modSrc "main.js") -PathType Leaf) {
  $preLoomrMod = Join-Path $preModsDir "loomr"
  $preModInfo = Get-Reparse $preLoomrMod
  if ($preModInfo -and (-not $preModInfo.IsReparse -or $preModInfo.LinkType -ne "Junction")) {
    Refuse "$preLoomrMod exists and is not a junction (move it away and run install.ps1 again)"
  }
}
if (Test-Path -LiteralPath $preSrcModsDir -PathType Container) {
  foreach ($mod in @(Get-ChildItem -LiteralPath $preSrcModsDir -Directory | Where-Object { $_.Name -like "spec01-*" } | Sort-Object Name)) {
    if (-not (Test-Path -LiteralPath (Join-Path $mod.FullName "main.js") -PathType Leaf)) { continue }
    $preDestMod = Join-Path $preModsDir $mod.Name
    $preModInfo = Get-Reparse $preDestMod
    if ($preModInfo -and (-not $preModInfo.IsReparse -or $preModInfo.LinkType -ne "Junction")) {
      Refuse "$preDestMod exists and is not a junction (move it away and run install.ps1 again)"
    }
  }
}

$coreLayoutRels = @("layouts/loomr.json")
if (Test-Path -LiteralPath (Join-Path $dst "mods\flockbook\main.js") -PathType Leaf) {
  $coreLayoutRels += "layouts/loomr-flockbook.json"
}
foreach ($coreRel in $coreLayoutRels) {
  $coreName = ($coreRel -split '/')[1]
  $coreSrc = Join-Path (Join-Path $src "layouts") $coreName
  if (-not (Test-Path -LiteralPath $coreSrc -PathType Leaf)) { continue }
  if ($coreName -eq "loomr.json" -and -not (Test-Path -LiteralPath (Join-Path $modSrc "main.js") -PathType Leaf)) { continue }
  $coreDst = Join-Path (Join-Path $dst "layouts") $coreName
  $coreExisting = Get-Item -LiteralPath $coreDst -Force -ErrorAction SilentlyContinue
  if (-not $coreExisting) { continue }
  if ($coreExisting.PSIsContainer) { Refuse "$coreDst exists and is not a file" }
  if (-not $manifestFiles.ContainsKey($coreRel)) {
    Refuse "$coreDst exists and is not recorded in $manifestPath"
  }
  $wantCoreSha = [string]$manifestFiles[$coreRel]
  if (-not $wantCoreSha -or ((Get-Sha256 $coreDst) -ne $wantCoreSha.ToLowerInvariant())) {
    Refuse "$coreDst was modified since install.ps1 wrote it (move it away and run install.ps1 again)"
  }
}

# ---- 1. flockbook-modfeed.exe: the chat helper, before anything else is changed ---------------------------------

$helperDir = Join-Path $dst "flockbook\bin"
$helper = Join-Path $helperDir "flockbook-modfeed.exe"
$mark = Join-Path $helperDir ".loomr-installed"
$helperAsset = "flockbook-modfeed-x86_64-pc-windows-msvc.exe"
$modfeedJs = Join-Path $src "cli\modfeed.js"

$helperDirExisted = [System.IO.Directory]::Exists($helperDir)
$flockbookDirExisted = [System.IO.Directory]::Exists((Join-Path $dst "flockbook"))
$dstExisted = [System.IO.Directory]::Exists($dst)
$script:modfeedTemp = $null

function Cleanup-EmptyModfeedDirs {
  try {
    if (-not $helperDirExisted -and [System.IO.Directory]::Exists($helperDir)) {
      if (@(Get-ChildItem -LiteralPath $helperDir -Force -ErrorAction SilentlyContinue).Count -eq 0) { [System.IO.Directory]::Delete($helperDir, $false) }
    }
  } catch { }
  $fbDir = Join-Path $dst "flockbook"
  try {
    if (-not $flockbookDirExisted -and [System.IO.Directory]::Exists($fbDir)) {
      if (@(Get-ChildItem -LiteralPath $fbDir -Force -ErrorAction SilentlyContinue).Count -eq 0) { [System.IO.Directory]::Delete($fbDir, $false) }
    }
  } catch { }
  try {
    if (-not $dstExisted -and [System.IO.Directory]::Exists($dst)) {
      if (@(Get-ChildItem -LiteralPath $dst -Force -ErrorAction SilentlyContinue).Count -eq 0) { [System.IO.Directory]::Delete($dst, $false) }
    }
  } catch { }
}

function No-Modfeed([string]$Reason) {
  if ($script:modfeedTemp -and (Test-Path -LiteralPath $script:modfeedTemp)) {
    Remove-Item -LiteralPath $script:modfeedTemp -Force -ErrorAction SilentlyContinue
  }
  Cleanup-EmptyModfeedDirs
  [Console]::Error.WriteLine("refuse: $Reason")
  [Console]::Error.WriteLine("  Chat in the Herdr desktop app and in loomr serve reads agent sessions through flockbook-modfeed. Nothing was installed.")
  [Console]::Error.WriteLine("  Fix the cause and run .\install.ps1 again, or install without it: .\install.ps1 -SkipModfeed (or set LOOMR_SKIP_MODFEED=1)")
  exit 1
}

function Write-ModfeedMark([string]$Sha, [string]$Name) {
  New-Dir $helperDir
  Write-TextAtomic $mark ("$Sha  $Name`n")
}

function Download-Url([string]$Url, [string]$OutPath) {
  if ($Url -match '^file:') {
    try { $local = ([System.Uri]$Url).LocalPath } catch { throw "cannot download $Url" }
    if (-not (Test-Path -LiteralPath $local -PathType Leaf)) { throw "cannot download $Url" }
    Copy-Item -LiteralPath $local -Destination $OutPath -Force
    return
  }
  try { [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12 } catch { }
  $client = New-Object System.Net.WebClient
  try { $client.DownloadFile($Url, $OutPath) } finally { $client.Dispose() }
}

function Get-ModfeedFromRelease([string]$OutFile) {
  $base = $env:FLOCKBOOK_RELEASE_URL.TrimEnd('/')
  $sumsUrl = "$base/SHA256SUMS"
  $assetUrl = "$base/$helperAsset"
  $tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("loomr-modfeed-" + $PID + "-" + [System.Guid]::NewGuid().ToString("N"))
  New-Dir $tmpRoot
  try {
    $sumsFile = Join-Path $tmpRoot "SHA256SUMS"
    $assetFile = Join-Path $tmpRoot $helperAsset
    try { Download-Url $sumsUrl $sumsFile } catch { throw "cannot download $sumsUrl" }
    try { Download-Url $assetUrl $assetFile } catch { throw "cannot download $assetUrl" }
    $want = $null
    foreach ($line in [System.IO.File]::ReadAllLines($sumsFile)) {
      $trim = $line.Trim()
      if (-not $trim) { continue }
      $parts = $trim -split '\s+'
      if ($parts.Length -ge 2) {
        $name = $parts[1].TrimStart('*')
        if ($name -eq $helperAsset) { $want = $parts[0].ToLowerInvariant(); break }
      }
    }
    if (-not $want) { throw "$sumsUrl does not list $helperAsset" }
    $have = Get-Sha256 $assetFile
    if ($have -ne $want) { throw "checksum mismatch for $assetUrl`: SHA256SUMS says $want, the download is $have" }
    Copy-Item -LiteralPath $assetFile -Destination $OutFile -Force
    return $have
  } finally {
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Get-ModfeedFromSource([string]$OutFile) {
  $r = Invoke-NativeQuiet $bun @("build", "--compile", "--minify", "--bytecode", $modfeedJs, "--outfile", $OutFile)
  if ($r.Code -ne 0 -or -not (Test-Path -LiteralPath $OutFile -PathType Leaf)) {
    Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
    throw "bun build cli\modfeed.js failed: $($r.Output.Trim())"
  }
  $smoke = Invoke-NativeQuiet $OutFile @("version", "--home", $dst)
  if ($smoke.Code -ne 0) {
    Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
    throw "the built flockbook-modfeed.exe failed its smoke test (version --home): $($smoke.Output.Trim())"
  }
  return (Get-Sha256 $OutFile)
}

function New-ModfeedCandidate([string]$OutFile) {
  # Returns the SHA-256 of the verified candidate at $OutFile; throws a plain message on failure.
  $script:modfeedTemp = $OutFile
  New-Dir $helperDir
  if ($env:FLOCKBOOK_RELEASE_URL) { return (Get-ModfeedFromRelease $OutFile) }
  if (Test-Path -LiteralPath $modfeedJs -PathType Leaf) { return (Get-ModfeedFromSource $OutFile) }
  throw "cannot install flockbook-modfeed: no $modfeedJs, no FLOCKBOOK_RELEASE_URL and no existing helper"
}

$markExists = Test-Path -LiteralPath $mark -PathType Leaf
$helperItem = Get-Item -LiteralPath $helper -Force -ErrorAction SilentlyContinue
$modfeedDone = $false

if ($helperItem -and $helperItem.PSIsContainer) {
  No-Modfeed "$helper exists but is not an executable file; make it executable or move it away"
}

if ($helperItem -and -not $markExists) {
  # Never overwrite a helper that was not installed by Loomr.
  Say "ok" "$helper"
  $modfeedDone = $true
}

if ($helperItem -and $markExists) {
  # Ours: rebuild/update when the source is newer or a release URL is set; report ok when already up to date.
  $hasRelease = [bool]$env:FLOCKBOOK_RELEASE_URL
  $hasSource = Test-Path -LiteralPath $modfeedJs -PathType Leaf
  if ($skipModfeed -or (-not $hasRelease -and -not $hasSource)) {
    Say "ok" "$helper"
    $modfeedDone = $true
  } else {
    # Compiled binaries are not byte-reproducible, so compare the helper time against the source files instead of
    # rebuilding and hashing on every re-run.
    $upToDate = $false
    if (-not $hasRelease -and $hasSource) {
      try {
        $newest = (Get-Item -LiteralPath $modfeedJs -Force).LastWriteTimeUtc
        $mfDir = Join-Path $src "cli\modfeed"
        if (Test-Path -LiteralPath $mfDir -PathType Container) {
          foreach ($f in @(Get-ChildItem -LiteralPath $mfDir -File -Recurse -Force -ErrorAction SilentlyContinue)) {
            if ($f.LastWriteTimeUtc -gt $newest) { $newest = $f.LastWriteTimeUtc }
          }
        }
        $helperTime = (Get-Item -LiteralPath $helper -Force).LastWriteTimeUtc
        if ($helperTime -ge $newest) { $upToDate = $true }
      } catch { }
    }
    if ($upToDate) {
      Say "ok" "$helper"
      $modfeedDone = $true
    } else {
      $cand = Join-Path $helperDir ("flockbook-modfeed.tmp." + $PID + ".exe")
      if (Test-Path -LiteralPath $cand) { Remove-Item -LiteralPath $cand -Force -ErrorAction SilentlyContinue }
      $candSha = $null
      $buildError = $null
      try { $candSha = New-ModfeedCandidate $cand } catch { $buildError = $_.Exception.Message }
      $script:modfeedTemp = $null
      if ($buildError) {
        if (Test-Path -LiteralPath $cand) { Remove-Item -LiteralPath $cand -Force -ErrorAction SilentlyContinue }
        Say "skip" "flockbook-modfeed update: $buildError (kept $helper)"
        Say "ok" "$helper"
        $modfeedDone = $true
      } else {
        $curSha = $null
        try { $curSha = Get-Sha256 $helper } catch { }
        if ($candSha -and $candSha -eq $curSha) {
          Remove-Item -LiteralPath $cand -Force -ErrorAction SilentlyContinue
          Say "ok" "$helper"
        } else {
          $markName = if ($hasRelease) { $helperAsset } else { "flockbook-modfeed-loomr-win.exe" }
          Write-ModfeedMark $candSha $markName
          Move-Atomic $cand $helper
          Say "updated" "$helper (sha256 $candSha)"
        }
        $modfeedDone = $true
      }
    }
  }
}

if (-not $modfeedDone) {
  if ($skipModfeed) {
    if ($skipModfeedEnv) {
      Say "skip" "flockbook-modfeed: LOOMR_SKIP_MODFEED=1, so Chat cannot read agent sessions until .\install.ps1 runs without it"
    } else {
      Say "skip" "flockbook-modfeed: -SkipModfeed, so Chat cannot read agent sessions until .\install.ps1 runs without it"
    }
  } else {
    $hasRelease = [bool]$env:FLOCKBOOK_RELEASE_URL
    $hasSource = Test-Path -LiteralPath $modfeedJs -PathType Leaf
    if (-not $hasRelease -and -not $hasSource) {
      No-Modfeed "cannot install flockbook-modfeed: no $modfeedJs, no FLOCKBOOK_RELEASE_URL and no existing helper"
    }
    New-Dir $helperDir
    $cand = Join-Path $helperDir ("flockbook-modfeed.tmp." + $PID + ".exe")
    if (Test-Path -LiteralPath $cand) { Remove-Item -LiteralPath $cand -Force -ErrorAction SilentlyContinue }
    $candSha = $null
    try { $candSha = New-ModfeedCandidate $cand } catch {
      $script:modfeedTemp = $null
      if (Test-Path -LiteralPath $cand) { Remove-Item -LiteralPath $cand -Force -ErrorAction SilentlyContinue }
      No-Modfeed $_.Exception.Message
    }
    $script:modfeedTemp = $null
    $markName = if ($hasRelease) { $helperAsset } else { "flockbook-modfeed-loomr-win.exe" }
    Write-ModfeedMark $candSha $markName
    Move-Atomic $cand $helper
    Say "added" "$helper (sha256 $candSha)"
  }
}

# ---- 2. Build bin\loomr.exe and install the CLI aliases ----------------------------------------------------------

$srcBin = Join-Path $src "bin"
New-Dir $srcBin
$feedJs = Join-Path $src "cli\feed.js"
if (-not (Test-Path -LiteralPath $feedJs -PathType Leaf)) { Refuse "cannot find $feedJs" }
$loomrExe = Join-Path $srcBin "loomr.exe"
$tmpExe = Join-Path $srcBin ("loomr.tmp." + $PID + ".exe")
if (Test-Path -LiteralPath $tmpExe) { Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue }
$built = Invoke-NativeQuiet $bun @("build", "--compile", "--minify", "--bytecode", $feedJs, "--outfile", $tmpExe)
if ($built.Code -ne 0 -or -not (Test-Path -LiteralPath $tmpExe -PathType Leaf)) {
  Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue
  Refuse "bun build cli\feed.js failed: $($built.Output.Trim())"
}
$smoke = Invoke-NativeQuiet $tmpExe @("--help")
if ($smoke.Code -ne 0) {
  Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue
  Refuse "the built bin\loomr.exe failed its smoke test (--help): $($smoke.Output.Trim())"
}
Move-Atomic $tmpExe $loomrExe
$loomrSha = Get-Sha256 $loomrExe
Say "built" $loomrExe

$builtBins = [ordered]@{}
$builtBins["loomr.exe"] = $loomrSha
foreach ($alias in @("loom.exe", "feed.exe")) {
  $aliasPath = Join-Path $srcBin $alias
  Install-HardlinkOrCopy $loomrExe $aliasPath
  $builtBins[$alias] = Get-Sha256 $aliasPath
  Say "linked" "$aliasPath -> $loomrExe"
}

New-Dir $binDir
foreach ($alias in @("loomr.exe", "loom.exe", "feed.exe")) {
  $dest = Join-Path $binDir $alias
  Install-HardlinkOrCopy $loomrExe $dest
  $knownBinFiles[$alias] = $loomrSha
  Say "linked" "$dest -> $loomrExe"
}

$binFilesOrdered = [ordered]@{}
foreach ($k in @("loomr.exe", "loom.exe", "feed.exe")) { $binFilesOrdered[$k] = $loomrSha }
foreach ($k in ($knownBinFiles.Keys | Sort-Object)) { if (-not $binFilesOrdered.Contains($k)) { $binFilesOrdered[$k] = $knownBinFiles[$k] } }
$binManifestObj = [pscustomobject][ordered]@{
  target = $loomrExe
  files = [pscustomobject]$binFilesOrdered
}
Write-TextAtomic $binManifest ((ConvertTo-Json $binManifestObj -Depth 5) + "`n")

$pathsObj = [pscustomobject][ordered]@{
  loomr = (Join-Path $binDir "loomr.exe")
  state = (Join-Path $src ".state")
}
New-Dir $pathsDir
Write-TextAtomic $pathsFile ((ConvertTo-Json $pathsObj -Depth 5) + "`n")
$pathsSha = Get-Sha256 $pathsFile
Say "wrote" $pathsFile

if (-not $NoPathEdit) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $userPath) { $userPath = "" }
  $normBin = $binDir.TrimEnd('\').ToLowerInvariant()
  $inUser = $false
  foreach ($e in @($userPath -split ';')) {
    if ($e.Trim().TrimEnd('\').ToLowerInvariant() -eq $normBin) { $inUser = $true }
  }
  $inProc = $false
  foreach ($e in @($env:PATH -split ';')) {
    if ($e.Trim().TrimEnd('\').ToLowerInvariant() -eq $normBin) { $inProc = $true }
  }
  if ($inUser) {
    Say "ok" "$binDir is on your User PATH"
    if (-not $inProc) { Say "note" "open a new terminal to pick up $binDir on your PATH" }
  } elseif ($AddToPath) {
    $newUserPath = $binDir
    if ($userPath.Trim()) { $newUserPath = $userPath.TrimEnd(';') + ";" + $binDir }
    [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
    if (-not $inProc) { $env:PATH = $env:PATH.TrimEnd(';') + ";" + $binDir }
    Say "added" "$binDir to your User PATH (open a new terminal to use loomr)"
  } else {
    Say "note" "$binDir is not on your User PATH. Add it with:"
    [Console]::Out.WriteLine('       [Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";' + $binDir + '", "User")')
    [Console]::Out.WriteLine('       or re-run .\install.ps1 -AddToPath, then open a new terminal')
  }
}

# ---- 3. Herdr mods, layouts, themes, keys.json, loomr-flockbook ---------------------------------------------------

$dstLayouts = Join-Path $dst "layouts"
$dstThemes = Join-Path $dst "themes"
$modsDir = Join-Path $dst "mods"
New-Dir $dst
New-Dir $dstLayouts
New-Dir $dstThemes
New-Dir $modsDir

# Prune stale spec01-* junctions left over from mods that no longer exist in this checkout.
$srcModsDir = Join-Path $src "mods"
$srcModsRoot = Normalize-Path $srcModsDir
foreach ($child in @(Get-ChildItem -LiteralPath $modsDir -Force -ErrorAction SilentlyContinue)) {
  if ($child.Name -notlike "spec01-*") { continue }
  $info = Get-Reparse $child.FullName
  if (-not $info -or -not $info.IsReparse -or $info.LinkType -ne "Junction") { continue }
  if (-not $info.Target) { continue }
  if (-not (Test-UnderRoot $info.Target $srcModsRoot)) { continue }
  $mainJs = Join-Path $child.FullName "main.js"
  if (-not (Test-Path -LiteralPath $mainJs -PathType Leaf)) {
    [System.IO.Directory]::Delete($child.FullName, $false)
    Say "pruned" "$($child.FullName)"
  }
}

$modsLinked = New-Object System.Collections.Generic.List[string]
$loomrModMain = Join-Path $modSrc "main.js"
$hasLoomrMod = $false
if (Test-Path -LiteralPath $loomrModMain -PathType Leaf) {
  $hasLoomrMod = $true
  $destMod = Join-Path $modsDir "loomr"
  Link-LoomrDirs $modSrc $destMod
  $modsLinked.Add("loomr")
} else {
  Say "skip" "loomr: no mod at $modSrc"
}

# spec01-*: copy the shared kit scripts next to each mod, then link the mod into Herdr.
if (Test-Path -LiteralPath $srcModsDir -PathType Container) {
  $kitSrc = Join-Path $srcModsDir "spec01-kit"
  foreach ($mod in @(Get-ChildItem -LiteralPath $srcModsDir -Directory | Where-Object { $_.Name -like "spec01-*" } | Sort-Object Name)) {
    $mainJs = Join-Path $mod.FullName "main.js"
    if (-not (Test-Path -LiteralPath $mainJs -PathType Leaf)) { continue }
    $kitDst = Join-Path $mod.FullName "kit"
    New-Dir $kitDst
    foreach ($old in @(Get-ChildItem -LiteralPath $kitDst -Filter "*.js" -File -Force -ErrorAction SilentlyContinue)) {
      Remove-Item -LiteralPath $old.FullName -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $kitSrc -PathType Container) {
      foreach ($f in @(Get-ChildItem -LiteralPath $kitSrc -Filter "*.js" -File | Sort-Object Name)) {
        Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $kitDst $f.Name) -Force
      }
    }
    $destMod = Join-Path $modsDir $mod.Name
    Link-LoomrDirs $mod.FullName $destMod
    $modsLinked.Add($mod.Name)
  }
}

# loomr-flockbook: a patched copy of the installed Flockbook; its own folder and layouts are only read.
$flockbookMain = Join-Path $dst "mods\flockbook\main.js"
if (Test-Path -LiteralPath $flockbookMain -PathType Leaf) {
  $patchJs = Join-Path $src "mods\loomr-flockbook\patch.js"
  if (Test-Path -LiteralPath $patchJs -PathType Leaf) {
    & $bun $patchJs $dst
    if ($LASTEXITCODE -ne 0) { Refuse "mods\loomr-flockbook\patch.js failed with exit code $LASTEXITCODE" }
  }
} else {
  Say "skip" "loomr-flockbook: no Flockbook in $dst\mods\flockbook"
}

# keys.json: add layout:loomr if missing, mapped from layout:loomr-flockbook or layout:flockbook (same as install.sh).
if ($hasLoomrMod) {
  $keysPath = Join-Path $dst "keys.json"
  if (Test-Path -LiteralPath $keysPath -PathType Leaf) {
    $keys = $null
    try { $keys = [System.IO.File]::ReadAllText($keysPath) | ConvertFrom-Json }
    catch { Refuse "$keysPath is not valid JSON, left untouched ($($_.Exception.Message))" }
    if ($keys -ne $null -and ($keys.PSObject.Properties.Name -contains "layout:loomr") -and $keys.'layout:loomr' -ne $null) {
      # already present
    } elseif ($keys -ne $null) {
      $names = @($keys.PSObject.Properties.Name)
      $from = $null
      if ($names -contains "layout:loomr-flockbook" -and $keys.'layout:loomr-flockbook' -ne $null) { $from = $keys.'layout:loomr-flockbook' }
      elseif ($names -contains "layout:flockbook" -and $keys.'layout:flockbook' -ne $null) { $from = $keys.'layout:flockbook' }
      if ($from -ne $null) {
        $entries = [ordered]@{}
        foreach ($prop in $from.PSObject.Properties) {
          $v = $prop.Value
          if ($v -is [string]) { $v = [regex]::Replace($v, '^(loomr-flockbook|flockbook)\.', 'loomr.') }
          $entries[$prop.Name] = $v
        }
        $keys | Add-Member -NotePropertyName "layout:loomr" -NotePropertyValue ([pscustomobject]$entries)
        Write-TextAtomic $keysPath ((ConvertTo-Json $keys -Depth 100) + "`n")
        Say "keys" "$keysPath`: added layout:loomr"
      }
    }
  }
}

# layouts/themes: copied (not linked) on Windows so no admin or Developer Mode is needed.
# Core Loomr layouts (layouts/loomr.json, layouts/loomr-flockbook.json) refuse if unowned or modified;
# non-core layouts/themes (such as upstream/user layouts/glass.json or themes/glass.json) are kept untouched,
# omitted from the manifest when unowned, and install proceeds cleanly for the remaining files.
$filePlan = @()
foreach ($kind in @("layouts", "themes")) {
  $kindSrc = Join-Path $src $kind
  if (-not (Test-Path -LiteralPath $kindSrc -PathType Container)) { continue }
  foreach ($f in @(Get-ChildItem -LiteralPath $kindSrc -Filter "*.json" -File | Sort-Object Name)) {
    if ($f.Name -eq "loomr-flockbook.json" -and -not (Test-Path -LiteralPath (Join-Path $dst "mods\loomr-flockbook") -PathType Container)) { continue }
    if ($f.Name -eq "loomr.json" -and -not (Test-Path -LiteralPath (Join-Path $dst "mods\loomr") -PathType Container)) { continue }
    $rel = $kind + "/" + $f.Name
    $dest = Join-Path (Join-Path $dst $kind) $f.Name
    $isCore = ($rel -eq "layouts/loomr.json" -or $rel -eq "layouts/loomr-flockbook.json")
    $filePlan += [pscustomobject]@{ Rel = $rel; Src = $f.FullName; Dst = $dest; IsCore = $isCore }
  }
}
foreach ($p in $filePlan) {
  if (-not $p.IsCore) { continue }
  $existing = Get-Item -LiteralPath $p.Dst -Force -ErrorAction SilentlyContinue
  if (-not $existing) { continue }
  if ($existing.PSIsContainer) { Refuse "$($p.Dst) exists and is not a file" }
  if (-not $manifestFiles.ContainsKey($p.Rel)) {
    Refuse "$($p.Dst) exists and is not recorded in $manifestPath"
  }
  $wantSha = [string]$manifestFiles[$p.Rel]
  if (-not $wantSha -or ((Get-Sha256 $p.Dst) -ne $wantSha.ToLowerInvariant())) {
    Refuse "$($p.Dst) was modified since install.ps1 wrote it (move it away and run install.ps1 again)"
  }
}
foreach ($p in $filePlan) {
  if (-not $p.IsCore) {
    $existing = Get-Item -LiteralPath $p.Dst -Force -ErrorAction SilentlyContinue
    if ($existing) {
      if ($existing.PSIsContainer) {
        Say "keep" "$($p.Dst) (existing directory not owned by loomr)"
        continue
      }
      if (-not $manifestFiles.ContainsKey($p.Rel)) {
        Say "keep" "$($p.Dst) (existing file not owned by loomr)"
        continue
      }
      $wantSha = [string]$manifestFiles[$p.Rel]
      if (-not $wantSha -or ((Get-Sha256 $p.Dst) -ne $wantSha.ToLowerInvariant())) {
        Say "keep" "$($p.Dst) (modified since install)"
        continue
      }
    }
  }
  New-Dir (Split-Path -Parent $p.Dst)
  try { Copy-Item -LiteralPath $p.Src -Destination $p.Dst -Force -ErrorAction Stop }
  catch { Refuse "cannot copy $($p.Src) to $($p.Dst): $($_.Exception.Message)" }
  # On Windows without upstream Flockbook themes, rewrite the installed copy of layouts/loomr.json
  # to Herdr's built-in paper/graphite themes so Herdr 0.1.21 applies the layout cleanly.
  if ($p.Rel -eq "layouts/loomr.json") {
    $hasFbDark = Test-Path -LiteralPath (Join-Path $dstThemes "flockbook.json") -PathType Leaf
    $hasFbLight = Test-Path -LiteralPath (Join-Path $dstThemes "flockbook-light.json") -PathType Leaf
    if (-not ($hasFbDark -and $hasFbLight)) {
      $layoutText = [System.IO.File]::ReadAllText($p.Dst)
      $patched = [regex]::Replace($layoutText, '"theme"\s*:\s*\{\s*"light"\s*:\s*"flockbook-light"\s*,\s*"dark"\s*:\s*"flockbook"\s*\}', '"theme": { "light": "paper", "dark": "graphite" }')
      if ($patched -ne $layoutText) { Write-TextAtomic $p.Dst $patched }
    }
  }
  $manifestFiles[$p.Rel] = Get-Sha256 $p.Dst
  Say "copied" "$($p.Dst)"
}

$manifestFileEntries = [ordered]@{}
foreach ($k in ($manifestFiles.Keys | Sort-Object)) { $manifestFileEntries[$k] = $manifestFiles[$k] }
$manifestObj = [pscustomobject][ordered]@{
  src = $src
  mods = @($modsLinked.ToArray())
  files = [pscustomobject]$manifestFileEntries
  pathsJson = $pathsFile
  pathsJsonSha256 = $pathsSha
  builtBins = [pscustomobject]$builtBins
}
Write-TextAtomic $manifestPath ((ConvertTo-Json $manifestObj -Depth 10) + "`n")

# ---- 4. Guard hooks and skills ------------------------------------------------------------------------------------

$guardCode = 0
& $loomrExe guard install
if ($LASTEXITCODE -ne 0) { $guardCode = 1 }

foreach ($skillsRoot in @((Join-Path $homeDir ".claude\skills"), (Join-Path $homeDir ".agents\skills"))) {
  if (-not (Test-Path -LiteralPath $skillsRoot -PathType Container)) { continue }
  foreach ($old in @(Get-ChildItem -LiteralPath $skillsRoot -Force -ErrorAction SilentlyContinue)) {
    $info = Get-Reparse $old.FullName
    if (-not $info -or -not $info.IsReparse -or $info.LinkType -ne "Junction") { continue }
    if (-not $info.Target) { continue }
    $isOurs = $false
    foreach ($root in @((Join-Path $src "skills"), (Join-Path $homeDir "loomr\skills"), (Join-Path $homeDir "loom\skills"), (Join-Path $homeDir "herdr-spec01\skills"))) {
      if (Test-UnderRoot $info.Target $root) { $isOurs = $true; break }
    }
    if (-not $isOurs) { continue }
    if (-not (Test-Path -LiteralPath (Join-Path $old.FullName "SKILL.md") -PathType Leaf)) {
      [System.IO.Directory]::Delete($old.FullName, $false)
      Say "pruned" "$($old.FullName)"
    }
  }
  $skillsSrc = Join-Path $src "skills"
  if (Test-Path -LiteralPath $skillsSrc -PathType Container) {
    foreach ($skill in @(Get-ChildItem -LiteralPath $skillsSrc -Directory | Sort-Object Name)) {
      if (-not (Test-Path -LiteralPath (Join-Path $skill.FullName "SKILL.md") -PathType Leaf)) { continue }
      $dest = Join-Path $skillsRoot $skill.Name
      Link-LoomrDirs $skill.FullName $dest
    }
  }
}

exit $guardCode
