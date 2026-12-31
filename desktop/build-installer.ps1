<#
.SYNOPSIS
  Build a complete, zero-dependency Windows installer (ContentStudio-Setup-<ver>.exe)
  ready for direct download from the official website & seamless in-place upgrades.

  Bundles:
    1. ContentStudio.exe (native Rust desktop shell, zero console window)
    2. runtime/node.exe (portable Node runtime)
    3. runtime/python/ (Windows embeddable Python 3.12 + pre-installed qianzhi-harness SDK)
    4. runtime/opencli/ + runtime/opencli-bin/opencli.cmd (bundled multi-platform bridge CLI)
    5. app/ (clean ContentStudio code + production node_modules, STRICTLY excluding app/data)
    6. dist/latest.json (version, filename, size, SHA256 for website download page & update checks)
#>
param(
  [string]$Version = "",
  [string]$QianzhiHarnessDir = "D:\AI\qianzhi-harness"
)

$ErrorActionPreference = 'Stop'
$desktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $desktopDir
$appSrc = Join-Path $repoRoot "app"
$toolsDir = Join-Path $desktopDir ".build-tools"
$stageDir = Join-Path $desktopDir "stage\ContentStudio"
$distDir = Join-Path $desktopDir "dist"
$assetsDir = Join-Path $desktopDir "assets"

if (-not $Version) {
  $pkg = Get-Content (Join-Path $appSrc "package.json") -Raw | ConvertFrom-Json
  $Version = if ($pkg.version) { $pkg.version } else { "0.4.45" }
  # Read version from Cargo.toml if newer
  $cargoTxt = Get-Content (Join-Path $desktopDir "Cargo.toml") -Raw
  if ($cargoTxt -match 'version\s*=\s*"([^"]+)"') { $Version = $Matches[1] }
}

Write-Host "=== ContentStudio Windows Standalone Installer Builder (v$Version) ===" -ForegroundColor Cyan

# 1. Verify Inno Setup compiler (prioritize commercial-free Inno Setup 6!)
$isccCandidates = @(
  "$env:LOCALAPPDATA\Programs\InnoSetup6\ISCC.exe",
  "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
  "$env:LOCALAPPDATA\Programs\InnoSetup\ISCC.exe"
)
$iscc = $isccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
  throw "ISCC.exe (Inno Setup) not found. Install Inno Setup first."
}
Write-Host "[1/6] Inno Setup ready: $iscc"

# 2. Verify icon.ico exists
$iconIco = Join-Path $assetsDir "icon.ico"
if (-not (Test-Path $iconIco)) {
  throw "Missing $iconIco. Generate desktop/assets/icon.ico first."
}

# 3. Compile native Rust ContentStudio.exe
Write-Host "[2/6] Compiling ContentStudio.exe (Rust release)..."
Push-Location $desktopDir
try {
  cargo build --release
  if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
} finally {
  Pop-Location
}

# 4. Assemble clean stage directory (STRICTLY zero personal data!)
Write-Host "[3/6] Assembling portable stage directory..."
if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageDir, "$stageDir\assets", "$stageDir\runtime", "$stageDir\runtime\opencli-bin", "$stageDir\app" | Out-Null

Copy-Item (Join-Path $desktopDir "target\release\ContentStudio.exe") "$stageDir\ContentStudio.exe" -Force
Copy-Item $iconIco "$stageDir\assets\icon.ico" -Force

# 4a. Bundle portable node.exe
$nodeExe = (Get-Command node -ErrorAction Stop).Source
Copy-Item $nodeExe "$stageDir\runtime\node.exe" -Force
Write-Host "  + Bundled node.exe ($([math]::Round((Get-Item $nodeExe).Length / 1MB, 1)) MB)"

# 4b. Bundle clean app/ (STRICTLY exclude app/data, __pycache__, temp files)
foreach ($f in @("server.js", "package.json", "package-lock.json")) {
  $srcF = Join-Path $appSrc $f
  if (Test-Path $srcF) { Copy-Item $srcF "$stageDir\app\$f" -Force }
}
foreach ($d in @("config", "lib", "public", "scripts", "node_modules")) {
  $srcD = Join-Path $appSrc $d
  if (Test-Path $srcD) {
    Copy-Item $srcD "$stageDir\app\$d" -Recurse -Force
  }
}
# Strip any __pycache__ / *.pyc inside staged app/scripts
Get-ChildItem "$stageDir\app" -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
Get-ChildItem "$stageDir\app" -Recurse -File -Include "*.pyc" -ErrorAction SilentlyContinue | Remove-Item -Force
# Ensure clean empty data/.gitkeep marker (real installed user data goes to %LOCALAPPDATA%\ContentStudio\data)
New-Item -ItemType Directory -Force -Path "$stageDir\app\data" | Out-Null
Set-Content -Path "$stageDir\app\data\.gitkeep" -Value "" -NoNewline

# 4c. Bundle Windows Embeddable Python 3.12 + qianzhi-harness SDK
Write-Host "[4/6] Bundling embeddable Python 3.12 + Qianzhi-Harness SDK..."
$pyZip = Join-Path $toolsDir "python-3.12.8-embed-amd64.zip"
if (-not (Test-Path $pyZip)) {
  New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
  curl.exe -fSL --connect-timeout 20 -o $pyZip "https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip"
  if ($LASTEXITCODE -ne 0) { throw "Failed to download Python 3.12 embeddable zip" }
}
$pyDir = "$stageDir\runtime\python"
Expand-Archive -Path $pyZip -DestinationPath $pyDir -Force
# Enable site-packages in embeddable python312._pth
$pthFile = Join-Path $pyDir "python312._pth"
$pthContent = @(
  "python312.zip",
  ".",
  "Lib\site-packages",
  "import site"
) -join "`r`n"
Set-Content -Path $pthFile -Value $pthContent -Encoding Ascii

$sitePkgs = Join-Path $pyDir "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $sitePkgs | Out-Null

# Install qianzhi-harness + its 3 core deps (pydantic, httpx, aiosqlite) into embedded site-packages
if (Get-Command uv -ErrorAction SilentlyContinue) {
  uv pip install --target $sitePkgs --python-version 3.12 --python-platform x86_64-pc-windows-msvc "$QianzhiHarnessDir"
  if ($LASTEXITCODE -ne 0) { throw "uv pip install qianzhi-harness into embedded python failed" }
} else {
  throw "uv is required to build portable Python site-packages cleanly"
}
# Verify embedded python imports qianzhi_harness cleanly with isolated env!
$verifyOut = & "$pyDir\python.exe" -I -c "import qianzhi_harness, pydantic, httpx, aiosqlite; print('EMBED_PY_OK:' + qianzhi_harness.__version__)" 2>&1
if ($LASTEXITCODE -ne 0 -or ($verifyOut -notmatch 'EMBED_PY_OK')) {
  throw "Embedded Python verification failed: $verifyOut"
}
Write-Host "  + $verifyOut" -ForegroundColor Green

# 4d. Bundle @jackwener/opencli (zero global npm needed!)
$globalOpencli = Join-Path $env:APPDATA "npm\node_modules\@jackwener\opencli"
if (Test-Path $globalOpencli) {
  $ocTarget = "$stageDir\runtime\opencli"
  Copy-Item $globalOpencli $ocTarget -Recurse -Force
  $ocPkg = Get-Content "$ocTarget\package.json" -Raw | ConvertFrom-Json
  $binRel = if ($ocPkg.bin -is [string]) { $ocPkg.bin } elseif ($ocPkg.bin.opencli) { $ocPkg.bin.opencli } else { "dist/cli.js" }
  $ocCmd = "@echo off`r`n`"%~dp0..\node.exe`" `"%~dp0..\opencli\$($binRel -replace '/','\')`" %*`r`n"
  Set-Content -Path "$stageDir\runtime\opencli-bin\opencli.cmd" -Value $ocCmd -Encoding Ascii
  Write-Host "  + Bundled @jackwener/opencli v$($ocPkg.version)"
} else {
  Write-Warning "Global @jackwener/opencli not found; skipping bundled opencli"
}

# 5. Compile Inno Setup single-file Setup.exe
Write-Host "[5/6] Compiling single-file Windows Installer (LZMA2 solid compression)..."
New-Item -ItemType Directory -Force -Path $distDir | Out-Null
& $iscc "/DAppVersion=$Version" "/DStageDir=$stageDir" "/DOutputDir=$distDir" "/DAppIcon=$iconIco" (Join-Path $desktopDir "installer.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC compilation failed" }

# 6. Emit latest.json + SHA256 for website release page & auto-update channel
$setupExe = Join-Path $distDir "ContentStudio-Setup-$Version.exe"
if (-not (Test-Path $setupExe)) { throw "Expected installer not found: $setupExe" }
$hash = (Get-FileHash $setupExe -Algorithm SHA256).Hash.ToLower()
$sizeBytes = (Get-Item $setupExe).Length
$sizeMB = [math]::Round($sizeBytes / 1MB, 2)

$manifest = @{
  version = $Version
  releasedAt = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
  platform = "win-x64"
  file = (Split-Path -Leaf $setupExe)
  sizeBytes = $sizeBytes
  sizeMB = $sizeMB
  sha256 = $hash
  notes = "Standalone installer with bundled Node.js, Python 3.12 + Qianzhi-Harness SDK, and OpenCLI. Preserves user data across upgrades."
} | ConvertTo-Json -Depth 4
Set-Content -Path (Join-Path $distDir "latest.json") -Value $manifest -Encoding UTF8

Write-Host "`n[6/6] BUILD COMPLETE!" -ForegroundColor Green
Write-Host "  Installer : $setupExe ($sizeMB MB)" -ForegroundColor Green
Write-Host "  SHA256    : $hash"
Write-Host "  Manifest  : $(Join-Path $distDir 'latest.json')"
