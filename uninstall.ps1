# Loomr native Windows uninstaller (Windows PowerShell 5.1 and PowerShell 7+): undoes install.ps1 item by item,
# and nothing else. It never recurses through a junction: a Loomr junction is unlinked with
# [System.IO.Directory]::Delete(path, false) so the checkout it points at is left untouched, and a junction that
# does not point into a Loomr checkout (or the Loomr mod) is kept.
#
#   -DryRun         print every item it would remove or restore, change nothing
#   -PurgeState     also delete <repo>/.state, manifest-recorded <repo>/bin build artifacts and the
#                   Herdr data/ + shared.json state of Loomr's mods. Without it .state is kept.
#   -HerdrAppHome   Herdr app home (default: HERDR_APP_HOME or %USERPROFILE%\.config\herdr-app)
#   -BinDir         where install.ps1 put loomr.exe/loom.exe/feed.exe (default: LOOMR_BIN_DIR or %USERPROFILE%\.local\bin)
#   -BunBin         bun.exe for cli\uninstall.js (default: bun on PATH, then %USERPROFILE%\.bun\bin\bun.exe)
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$PurgeState,
  [string]$HerdrAppHome = "",
  [string]$BinDir = "",
  [string]$BunBin = ""
)

$src = $PSScriptRoot
if (-not $src) { $src = Split-Path -Parent $MyInvocation.MyCommand.Path }
$src = [System.IO.Path]::GetFullPath($src)

function Say([string]$tag, [string]$msg) { [Console]::Out.WriteLine(("{0,-6} {1}" -f $tag, $msg)) }

$homeDir = $env:USERPROFILE
if (-not $homeDir) { $homeDir = $env:HOME }
if (-not $homeDir) { $homeDir = $HOME }
if (-not $homeDir) {
  [Console]::Error.WriteLine("refuse: cannot find your home directory (USERPROFILE and HOME are empty)")
  exit 1
}
$homeDir = [System.IO.Path]::GetFullPath($homeDir)
$env:HOME = $homeDir

$dst = $HerdrAppHome
if (-not $dst -and $env:HERDR_APP_HOME) { $dst = $env:HERDR_APP_HOME }
if (-not $dst) { $dst = Join-Path $homeDir ".config\herdr-app" }
$dst = [System.IO.Path]::GetFullPath($dst)

$binDir = $BinDir
if (-not $binDir -and $env:LOOMR_BIN_DIR) { $binDir = $env:LOOMR_BIN_DIR }
if (-not $binDir) { $binDir = Join-Path $homeDir ".local\bin" }
$binDir = [System.IO.Path]::GetFullPath($binDir)

$modSrc = $env:LOOMR_MOD_SRC
if (-not $modSrc) { $modSrc = Join-Path $src "mods\loomr" }
$modSrc = [System.IO.Path]::GetFullPath($modSrc)

$script:dry = [bool]$DryRun
$exitCode = 0

# ---- helpers ------------------------------------------------------------------------------------------------------

function Get-Sha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try { $bytes = $sha.ComputeHash($stream) } finally { $stream.Dispose() }
  } finally { $sha.Dispose() }
  $hex = ([System.BitConverter]::ToString($bytes) -replace "-", "")
  return $hex.ToLowerInvariant()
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
  return $p.StartsWith($r + "\")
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

$manifestPath = Join-Path $dst ".loomr-manifest.json"
$manifest = $null
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  try { $manifest = [System.IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json }
  catch { Say "skip" "$manifestPath`: not valid JSON, ignored"; $manifest = $null }
}

$recordedPathsPath = $null
$recordedPathsSha = $null
if ($manifest) {
  if (($manifest.PSObject.Properties.Name -contains "pathsJson") -and $manifest.pathsJson) {
    $pj = $manifest.pathsJson
    if ($pj -is [string]) {
      $recordedPathsPath = [string]$pj
    } else {
      if (($pj.PSObject.Properties.Name -contains "path") -and $pj.path) { $recordedPathsPath = [string]$pj.path }
      if (($pj.PSObject.Properties.Name -contains "sha256") -and $pj.sha256) { $recordedPathsSha = [string]$pj.sha256 }
    }
  }
  if (-not $recordedPathsSha -and ($manifest.PSObject.Properties.Name -contains "pathsJsonSha256") -and $manifest.pathsJsonSha256) {
    $recordedPathsSha = [string]$manifest.pathsJsonSha256
  }
}

$allowedRoots = @(
  $src,
  (Join-Path $homeDir "loomr"),
  (Join-Path $homeDir "loom"),
  (Join-Path $homeDir "herdr-spec01"),
  $modSrc
)
if ($manifest -and ($manifest.PSObject.Properties.Name -contains "src") -and $manifest.src) {
  $allowedRoots += [string]$manifest.src
}

# Remove ONE Loomr junction. Never touches the target; refuses and prints keep for anything else.
function Remove-LoomrJunction([string]$Path, [string[]]$Roots) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  if (-not $item) { return $false }
  $attr = [System.IO.FileAttributes]$item.Attributes
  $isReparse = (($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
  $linkType = $null
  if ($item.PSObject.Properties.Name -contains "LinkType") { $linkType = $item.LinkType }
  if (-not $isReparse -or $linkType -ne "Junction") {
    Say "keep" "$Path (not a loomr junction)"
    return $false
  }
  $target = $item.Target
  if ($target -is [System.Array]) { $target = [string]($target | Select-Object -First 1) }
  if (-not $target) { Say "keep" "$Path (not a loomr junction)"; return $false }
  $under = $false
  foreach ($root in $Roots) { if (Test-UnderRoot $target $root) { $under = $true; break } }
  if (-not $under) {
    Say "keep" "$Path (not a loomr junction)"
    return $false
  }
  if ($script:dry) {
    Say "would" "unlink $Path -> $target"
    return $true
  }
  # Delete the reparse point only: non-recursive, so the target directory is never entered.
  [System.IO.Directory]::Delete($Path, $false)
  Say "unlink" "$Path"
  return $true
}

# Remove a REAL directory or file. A reparse point is never recursed into; it goes through Remove-LoomrJunction.
function Remove-RealDir([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  if (-not $item) { return }
  $attr = [System.IO.FileAttributes]$item.Attributes
  $isReparse = (($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
  if ($isReparse) {
    $lt = $null
    if ($item.PSObject.Properties.Name -contains "LinkType") { $lt = $item.LinkType }
    if ($lt -eq "Junction") { [void](Remove-LoomrJunction $Path $allowedRoots) }
    else { Say "keep" "$Path (not a loomr junction)" }
    return
  }
  if (-not $item.PSIsContainer) { Say "keep" "$Path (not a directory)"; return }
  if ($script:dry) {
    Say "would" "remove $Path"
    return
  }
  [System.IO.Directory]::Delete($Path, $true)
  Say "remove" "$Path"
}

function Resolve-Bun {
  if ($BunBin) {
    if (Test-Path -LiteralPath $BunBin -PathType Leaf) { return [System.IO.Path]::GetFullPath($BunBin) }
    return $null
  }
  $cmd = Get-Command bun -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) { return $cmd.Source }
  $default = Join-Path $homeDir ".bun\bin\bun.exe"
  if (Test-Path -LiteralPath $default -PathType Leaf) { return $default }
  return $null
}

if ($script:dry) { [Console]::Out.WriteLine("dry run: nothing is changed") }

# ---- a) the loomr guard hooks (Claude Code's settings.json, AGY's and Codex's hooks.json where present) -----------

$loomrExe = Join-Path $src "bin\loomr.exe"
$feedJs = Join-Path $src "cli\feed.js"
$bun = Resolve-Bun
$guardArgs = @("guard", "uninstall")
if ($script:dry) { $guardArgs += "--dry-run" }
if (Test-Path -LiteralPath $loomrExe -PathType Leaf) {
  & $loomrExe @guardArgs
  if ($LASTEXITCODE -ne 0) { $exitCode = 1 }
} elseif ($bun -and (Test-Path -LiteralPath $feedJs -PathType Leaf)) {
  & $bun $feedJs @guardArgs
  if ($LASTEXITCODE -ne 0) { $exitCode = 1 }
} else {
  [Console]::Error.WriteLine("skip   guard uninstall: neither $loomrExe nor bun is here")
}

# ---- d) skill links: only junctions that point into a Loomr checkout's skills/ folder -----------------------------

foreach ($skillsRoot in @((Join-Path $homeDir ".claude\skills"), (Join-Path $homeDir ".agents\skills"))) {
  if (-not (Test-Path -LiteralPath $skillsRoot -PathType Container)) { continue }
  foreach ($child in @(Get-ChildItem -LiteralPath $skillsRoot -Force -ErrorAction SilentlyContinue)) {
    $info = Get-Reparse $child.FullName
    if (-not $info -or -not $info.IsReparse -or $info.LinkType -ne "Junction") { continue }
    if (-not $info.Target) { continue }
    $tNorm = Normalize-Path $info.Target
    if ($tNorm -notmatch '\\skills\\') { continue }
    [void](Remove-LoomrJunction $child.FullName $allowedRoots)
  }
}

# ---- c) Herdr: Loomr mod junctions, the marked loomr-flockbook copy, the marked helper, paths.json ---------------

$modsDir = Join-Path $dst "mods"
$modNames = New-Object System.Collections.Generic.List[string]
if ($manifest -and ($manifest.PSObject.Properties.Name -contains "mods") -and $manifest.mods) {
  foreach ($name in @($manifest.mods)) {
    $n = [string]$name
    if ($n -and $n -notmatch '[\\/]' -and $n -notmatch '^\.\.?$') {
      if (-not $modNames.Contains($n)) { $modNames.Add($n) }
    }
  }
}
foreach ($n in @("loomr", "loomr-flockbook")) { if (-not $modNames.Contains($n)) { $modNames.Add($n) } }
if (Test-Path -LiteralPath $modsDir -PathType Container) {
  foreach ($child in @(Get-ChildItem -LiteralPath $modsDir -Force -ErrorAction SilentlyContinue)) {
    if ($child.Name -like "spec01-*" -and -not $modNames.Contains($child.Name)) { $modNames.Add($child.Name) }
  }
}
foreach ($name in $modNames) {
  if ($name -eq "loomr-flockbook") { continue }  # handled below: a real directory there needs .loomr-flockbook
  $p = Join-Path $modsDir $name
  $item = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
  if (-not $item) { continue }
  [void](Remove-LoomrJunction $p $allowedRoots)
}

$lf = Join-Path $modsDir "loomr-flockbook"
$lfItem = Get-Item -LiteralPath $lf -Force -ErrorAction SilentlyContinue
if ($lfItem) {
  $lfInfo = Get-Reparse $lf
  if ($lfInfo -and $lfInfo.IsReparse) {
    if ($lfInfo.LinkType -eq "Junction") { [void](Remove-LoomrJunction $lf $allowedRoots) }
    else { Say "keep" "$lf (not a loomr junction)" }
  } elseif ($lfItem.PSIsContainer) {
    if (Test-Path -LiteralPath (Join-Path $lf ".loomr-flockbook") -PathType Leaf) { Remove-RealDir $lf }
    else { Say "keep" "$lf (no .loomr-flockbook mark: not built by loomr)" }
  } else {
    Say "keep" "$lf (not built by loomr)"
  }
}

# The chat helper only goes with install.ps1's mark. flockbook/install.json belongs to Flockbook's own installer,
# which puts its helper at the same path: keep the binary then, and remove only the mark.
$hb = Join-Path $dst "flockbook\bin"
$helper = Join-Path $hb "flockbook-modfeed.exe"
$mark = Join-Path $hb ".loomr-installed"
if (Test-Path -LiteralPath $mark -PathType Leaf) {
  $keepHelper = Test-Path -LiteralPath (Join-Path $dst "flockbook\install.json") -PathType Leaf
  if ($keepHelper) { Say "keep" "$helper (Flockbook is installed and uses it)" }
  $helperTargets = @()
  if (-not $keepHelper) { $helperTargets += $helper }
  $helperTargets += $mark
  foreach ($p in $helperTargets) {
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { continue }
    if ($script:dry) { Say "would" "remove $p" }
    else { Remove-Item -LiteralPath $p -Force -ErrorAction Stop; Say "remove" "$p" }
  }
  if (-not $script:dry) {
    try { if ([System.IO.Directory]::Exists($hb) -and @(Get-ChildItem -LiteralPath $hb -Force -ErrorAction SilentlyContinue).Count -eq 0) { [System.IO.Directory]::Delete($hb, $false) } } catch { }
    $fbDir = Join-Path $dst "flockbook"
    try { if ([System.IO.Directory]::Exists($fbDir) -and @(Get-ChildItem -LiteralPath $fbDir -Force -ErrorAction SilentlyContinue).Count -eq 0) { [System.IO.Directory]::Delete($fbDir, $false) } } catch { }
  }
} elseif (Test-Path -LiteralPath $helper -PathType Leaf) {
  Say "keep" "$helper (no .loomr-installed mark: not installed by loomr)"
}

$pathsFile = Join-Path $dst "loomr\paths.json"
if (Test-Path -LiteralPath $pathsFile -PathType Leaf) {
  $pathsOwned = ($recordedPathsPath -and ((Normalize-Path $recordedPathsPath) -eq (Normalize-Path $pathsFile)))
  $pathsShaNow = $null
  if (-not $pathsOwned) {
    Say "keep" "$pathsFile (not recorded in $manifestPath)"
  } elseif (-not $recordedPathsSha) {
    Say "keep" "$pathsFile (no recorded sha256 in $manifestPath)"
  } else {
    try { $pathsShaNow = Get-Sha256 $pathsFile } catch { Say "keep" "$pathsFile (cannot read: $($_.Exception.Message))" }
    if ($pathsShaNow -and $pathsShaNow -eq $recordedPathsSha.ToLowerInvariant()) {
      if ($script:dry) { Say "would" "remove $pathsFile" }
      else {
        Remove-Item -LiteralPath $pathsFile -Force -ErrorAction Stop
        Say "remove" "$pathsFile"
        try {
          $pathsDir = Split-Path -Parent $pathsFile
          if ([System.IO.Directory]::Exists($pathsDir) -and @(Get-ChildItem -LiteralPath $pathsDir -Force -ErrorAction SilentlyContinue).Count -eq 0) { [System.IO.Directory]::Delete($pathsDir, $false) }
        } catch { }
      }
    } elseif ($pathsShaNow) {
      Say "keep" "$pathsFile (modified since install)"
    }
  }
} elseif (Test-Path -LiteralPath $pathsFile) {
  Say "keep" "$pathsFile (not a file)"
}

# Layouts and themes: only files recorded in .loomr-manifest.json AND still matching the recorded SHA-256.
$recordedFiles = @{}
if ($manifest -and ($manifest.PSObject.Properties.Name -contains "files") -and $manifest.files) {
  foreach ($prop in $manifest.files.PSObject.Properties) { $recordedFiles[[string]$prop.Name] = [string]$prop.Value }
}
$goneLayoutList = New-Object System.Collections.Generic.List[string]
foreach ($kind in @("layouts", "themes")) {
  $kindDir = Join-Path $dst $kind
  if (-not (Test-Path -LiteralPath $kindDir -PathType Container)) { continue }
  $recordedHere = @{}
  foreach ($rel in $recordedFiles.Keys) {
    $relNorm = $rel -replace '[\\/]+', '/'
    if ($relNorm -notmatch ('^' + $kind + '/[^/]+\.json$')) { continue }
    $name = ($relNorm -split '/')[1]
    $recordedHere[$name] = $recordedFiles[$rel]
  }
  foreach ($name in ($recordedHere.Keys | Sort-Object)) {
    $p = Join-Path $kindDir $name
    $item = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
    if (-not $item) {
      if ($kind -eq "layouts") { $goneLayoutList.Add([System.IO.Path]::GetFileNameWithoutExtension($name)) }
      continue
    }
    $info = Get-Reparse $p
    if ($item.PSIsContainer -or ($info -and $info.IsReparse)) { Say "keep" "$p (not a file loomr copied)"; continue }
    $want = $recordedHere[$name]
    if (-not $want) { Say "keep" "$p (no recorded sha256)"; continue }
    $have = $null
    try { $have = Get-Sha256 $p } catch { Say "keep" "$p (cannot read: $($_.Exception.Message))"; continue }
    if ($have -ne $want.ToLowerInvariant()) { Say "keep" "$p (modified since install)"; continue }
    if ($script:dry) { Say "would" "remove $p" }
    else { Remove-Item -LiteralPath $p -Force -ErrorAction Stop; Say "remove" "$p" }
    if ($kind -eq "layouts") { $goneLayoutList.Add([System.IO.Path]::GetFileNameWithoutExtension($name)) }
  }
  # Anything else in layouts/themes is left alone; say so for files that are not ours.
  foreach ($f in @(Get-ChildItem -LiteralPath $kindDir -Filter "*.json" -File -Force -ErrorAction SilentlyContinue)) {
    if ($recordedHere.ContainsKey($f.Name)) { continue }
    Say "keep" "$($f.FullName) (not in .loomr-manifest.json)"
  }
}
# Same fallback as uninstall.sh: a missing loomr / loomr-flockbook layout still counts as gone for keys.json.
foreach ($name in @("loomr", "loomr-flockbook")) {
  $layoutPath = Join-Path $dst ("layouts\" + $name + ".json")
  if (-not (Test-Path -LiteralPath $layoutPath -PathType Leaf)) {
    if (-not $goneLayoutList.Contains($name)) { $goneLayoutList.Add($name) }
  }
}
$gone = (($goneLayoutList | Sort-Object -Unique) -join ",")

if ($script:dry) { Say "would" "remove $manifestPath" }
elseif (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  Remove-Item -LiteralPath $manifestPath -Force -ErrorAction Stop
  Say "remove" "$manifestPath"
}

# keys.json / shared.json of Herdr: pure JS in cli/uninstall.js, like uninstall.sh.
if (Test-Path -LiteralPath $dst -PathType Container) {
  $uninstallJs = Join-Path $src "cli\uninstall.js"
  if ($bun -and (Test-Path -LiteralPath $uninstallJs -PathType Leaf)) {
    $uargs = @($uninstallJs, "herdr", $dst, "--gone", $gone)
    if ($script:dry) { $uargs += "--dry-run" }
    if ($PurgeState) { $uargs += "--purge-state" }
    & $bun @uargs
    if ($LASTEXITCODE -ne 0) { $exitCode = 1 }
  } else {
    [Console]::Error.WriteLine("skip   $dst\keys.json, shared.json: bun is not here")
  }
}

# ---- b) the loomr / loom / feed aliases in BinDir, only those recorded in .loomr-bin-manifest.json ----------------

$binManifest = Join-Path $binDir ".loomr-bin-manifest.json"
$recordedBin = @{}
$recordedBinTarget = $null
$haveBinManifest = Test-Path -LiteralPath $binManifest -PathType Leaf
if ($haveBinManifest) {
  try {
    $doc = [System.IO.File]::ReadAllText($binManifest) | ConvertFrom-Json
    if ($doc -and ($doc.PSObject.Properties.Name -contains "files") -and $doc.files) {
      foreach ($prop in $doc.files.PSObject.Properties) { $recordedBin[$prop.Name] = [string]$prop.Value }
    }
    if ($doc -and ($doc.PSObject.Properties.Name -contains "target") -and $doc.target) { $recordedBinTarget = [string]$doc.target }
  } catch { Say "skip" "$binManifest`: not valid JSON, left untouched" }
}
$binNames = New-Object System.Collections.Generic.List[string]
foreach ($n in $recordedBin.Keys) { $binNames.Add($n) }
foreach ($n in @("loomr.exe", "loom.exe", "feed.exe")) { if (-not $binNames.Contains($n)) { $binNames.Add($n) } }
foreach ($n in $binNames) {
  if ($n -match '[\\/]' -or $n -match '^\.\.?$') { continue }
  $p = Join-Path $binDir $n
  $item = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
  if (-not $item) { continue }
  if ($item.PSIsContainer) { Say "keep" "$p (not a file)"; continue }
  if (-not $recordedBin.ContainsKey($n)) { Say "keep" "$p (not in .loomr-bin-manifest.json)"; continue }
  $want = $recordedBin[$n]
  if ($want) {
    $have = $null
    try { $have = Get-Sha256 $p } catch { }
    if ($have -ne $want.ToLowerInvariant()) { Say "keep" "$p (modified since install)"; continue }
  }
  if ($script:dry) { Say "would" "remove $p" }
  else { Remove-Item -LiteralPath $p -Force -ErrorAction Stop; Say "remove" "$p" }
}
if ($haveBinManifest) {
  if ($script:dry) { Say "would" "remove $binManifest" }
  else { Remove-Item -LiteralPath $binManifest -Force -ErrorAction Stop; Say "remove" "$binManifest" }
}

# ---- f) --purge-state: local data, build output, and Herdr's data/ + shared.json state of Loomr's mods -------------

if ($PurgeState) {
  $stateDir = Join-Path $src ".state"
  if (Test-Path -LiteralPath $stateDir) { Remove-RealDir $stateDir }
  $srcBin = Join-Path $src "bin"
  $builtBins = @{}
  $builtBinsRecorded = $false
  if ($manifest -and ($manifest.PSObject.Properties.Name -contains "builtBins") -and $manifest.builtBins) {
    $builtBinsRecorded = $true
    foreach ($prop in $manifest.builtBins.PSObject.Properties) {
      $n = [string]$prop.Name
      if (-not $n -or $n -match '[\\/]' -or $n -match '^\.\.?$') { continue }
      $builtBins[$n] = [string]$prop.Value
    }
  }
  if (Test-Path -LiteralPath $srcBin -PathType Container) {
    foreach ($f in @(Get-ChildItem -LiteralPath $srcBin -File -Force -ErrorAction SilentlyContinue)) {
      $wantSha = $null
      $owned = $false
      if ($builtBins.ContainsKey($f.Name)) {
        $wantSha = [string]$builtBins[$f.Name]
        $owned = $true
      } elseif (-not $builtBinsRecorded -and $f.Name -eq "loomr.exe" -and $recordedBin.ContainsKey("loomr.exe") -and $recordedBinTarget -and ((Normalize-Path $recordedBinTarget) -eq (Normalize-Path $f.FullName))) {
        # Older manifests had no builtBins: migrate by matching only the exact loomr.exe target and hash.
        $wantSha = [string]$recordedBin["loomr.exe"]
        $owned = $true
      }
      if (-not $owned) { Say "keep" "$($f.FullName) (not recorded in builtBins)"; continue }
      if (-not $wantSha) { Say "keep" "$($f.FullName) (no recorded sha256)"; continue }
      $haveSha = $null
      try { $haveSha = Get-Sha256 $f.FullName } catch { Say "keep" "$($f.FullName) (cannot read: $($_.Exception.Message))"; continue }
      if ($haveSha -ne $wantSha.ToLowerInvariant()) { Say "keep" "$($f.FullName) (modified since install)"; continue }
      if ($script:dry) { Say "would" "remove $($f.FullName)" }
      else { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop; Say "remove" "$($f.FullName)" }
    }
    if (-not $script:dry) {
      try {
        if ([System.IO.Directory]::Exists($srcBin) -and @(Get-ChildItem -LiteralPath $srcBin -Force -ErrorAction SilentlyContinue).Count -eq 0) {
          [System.IO.Directory]::Delete($srcBin, $false)
          Say "remove" "$srcBin"
        }
      } catch { }
    }
  }
  $dataNames = @("loomr", "loomr-flockbook", "spec01-pane", "spec01-panel", "spec01-rail", "spec01-tabs", "spec01-feed")
  if ($manifest -and ($manifest.PSObject.Properties.Name -contains "mods") -and $manifest.mods) {
    foreach ($n in @($manifest.mods)) {
      $s = [string]$n
      if ($s -and $s -notmatch '[\\/]' -and $s -notmatch '^\.\.?$' -and ($dataNames -notcontains $s)) { $dataNames += $s }
    }
  }
  foreach ($name in $dataNames) {
    $d = Join-Path (Join-Path $dst "data") $name
    if (Test-Path -LiteralPath $d) { Remove-RealDir $d }
  }
} else {
  $stateDir = Join-Path $src ".state"
  if (Test-Path -LiteralPath $stateDir -PathType Container) {
    Say "keep" "$stateDir (threads and history; add -PurgeState to delete it too)"
  }
}

if ($script:dry) { [Console]::Out.WriteLine("dry run done: nothing was changed") }
else { [Console]::Out.WriteLine("loomr uninstalled") }
exit $exitCode
