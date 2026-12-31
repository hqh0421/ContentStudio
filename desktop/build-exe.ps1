$ErrorActionPreference = 'Stop'
$desktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$distDir = Join-Path $desktopDir "dist"
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

Write-Host "Building ContentStudio.exe (native Rust release)..." -ForegroundColor Cyan
Push-Location $desktopDir
try {
  cargo build --release
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $srcExe = Join-Path $desktopDir "target\release\ContentStudio.exe"
  $dstExe = Join-Path $distDir "ContentStudio.exe"
  Copy-Item $srcExe $dstExe -Force
  $kb = [math]::Round((Get-Item $dstExe).Length / 1KB, 1)
  Write-Host "SUCCESS: $dstExe ($kb KB)" -ForegroundColor Green
} finally {
  Pop-Location
}
