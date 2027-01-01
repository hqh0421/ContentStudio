<#
Build a Windows installer from tracked application sources and pinned runtimes.
Use a clean release checkout; the stage is never reused.
#>
param([string]$Version="",[string]$ISCCPath="",[string]$ToolsDir="")
$ErrorActionPreference='Stop'
$desktopDir=$PSScriptRoot
$repoRoot=Split-Path -Parent $desktopDir
$appSrc=Join-Path $repoRoot 'app'
if(!$ToolsDir){$ToolsDir=Join-Path $desktopDir '.build-tools'}
if(!$Version){$Version=(Get-Content -LiteralPath (Join-Path $repoRoot 'VERSION') -Raw).Trim()}
$pkg=Get-Content -LiteralPath (Join-Path $appSrc 'package.json') -Raw|ConvertFrom-Json
if($Version -ne $pkg.version -or $Version -notmatch '^\d+\.\d+\.\d+$'){throw 'Version mismatch'}
if(!$ISCCPath){$ISCCPath=@("$env:LOCALAPPDATA\Programs\InnoSetup6\ISCC.exe","${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe","$env:ProgramFiles\Inno Setup 6\ISCC.exe")|Where-Object {Test-Path -LiteralPath $_}|Select-Object -First 1}
if(!$ISCCPath -or !(Test-Path -LiteralPath $ISCCPath)){throw 'Inno compiler missing'}
$stageDir=Join-Path $desktopDir "stage\ContentStudio-$Version"
$distDir=Join-Path $desktopDir 'dist'
if(Test-Path -LiteralPath $stageDir){throw 'Stage exists; use a fresh checkout/build stage'}
$iconIco=Join-Path $desktopDir 'assets\icon.ico'
New-Item -ItemType Directory -Force -Path $stageDir,"$stageDir\assets","$stageDir\runtime\opencli-bin","$stageDir\app\data",$ToolsDir,$distDir|Out-Null
Push-Location $desktopDir
try{cargo build --release --locked;if($LASTEXITCODE){throw 'Rust build failed'}}finally{Pop-Location}
Copy-Item -LiteralPath "$desktopDir\target\release\ContentStudio.exe" -Destination "$stageDir\ContentStudio.exe"
Copy-Item -LiteralPath $iconIco -Destination "$stageDir\assets\icon.ico"
$nodeExe=(Get-Command node -ErrorAction Stop).Source
if((Get-AuthenticodeSignature -LiteralPath $nodeExe).Status -ne 'Valid'){throw 'Node signature is not valid'}
Copy-Item -LiteralPath $nodeExe -Destination "$stageDir\runtime\node.exe"
# Only tracked files, never cached personal data or user/global dependencies.
Push-Location $repoRoot
try{
  $files=git -c core.quotepath=false ls-files -- app/server.js app/package.json app/package-lock.json app/config app/lib app/public app/scripts
  if($LASTEXITCODE){throw 'Cannot enumerate tracked sources'}
  foreach($rel in $files){
    if($rel -eq 'app/scripts/harness-worker-check.py'){continue}
    if($rel -match '(^|/)(__pycache__|\.env|node_modules)(/|$)' -or $rel -match '\.pyc$'){throw "Unexpected tracked runtime file: $rel"}
    $src=Join-Path $repoRoot $rel;$dst=Join-Path $stageDir $rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst)|Out-Null
    Copy-Item -LiteralPath $src -Destination $dst
  }
}finally{Pop-Location}
Set-Content -LiteralPath "$stageDir\app\data\.gitkeep" -Value '' -NoNewline
Push-Location "$stageDir\app"
try{npm.cmd ci --omit=dev --ignore-scripts --registry=https://registry.npmjs.org --no-audit --no-fund;if($LASTEXITCODE){throw 'App install failed'}}finally{Pop-Location}
$pyVersion='3.14.11'
$pyZip=Join-Path $ToolsDir "python-$pyVersion-embed-amd64.zip"
$pySha='52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964'
if(!(Test-Path -LiteralPath $pyZip)){curl.exe -fSL --connect-timeout 20 -o $pyZip "https://www.python.org/ftp/python/$pyVersion/python-$pyVersion-embed-amd64.zip";if($LASTEXITCODE){throw 'Python download failed'}}
if((Get-FileHash -LiteralPath $pyZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $pySha){throw 'Python archive digest mismatch'}
$pyDir="$stageDir\runtime\python"
Expand-Archive -LiteralPath $pyZip -DestinationPath $pyDir
if((Get-AuthenticodeSignature -LiteralPath "$pyDir\python.exe").Status -ne 'Valid'){throw 'Python signature is not valid'}
Set-Content -LiteralPath "$pyDir\python314._pth" -Encoding Ascii -Value @('python314.zip','.','Lib\site-packages','import site')
$sitePkgs="$pyDir\Lib\site-packages"
New-Item -ItemType Directory -Force -Path $sitePkgs|Out-Null
uv pip install --target $sitePkgs --python-version 3.14 --python-platform x86_64-pc-windows-msvc --no-deps --require-hashes --only-binary ':all:' --default-index https://pypi.org/simple -r "$desktopDir\harness-runtime-win.lock"
if($LASTEXITCODE){throw 'SDK installation failed'}
& "$pyDir\python.exe" -I -X utf8 -c "import qianzhi_harness,pydantic,httpx,aiosqlite; assert qianzhi_harness.__version__=='0.4.0.dev8'; print(qianzhi_harness.__version__)"
if($LASTEXITCODE){throw 'SDK validation failed'}
$ocSource="$desktopDir\opencli-runtime"
$ocLock=Get-Content -LiteralPath "$ocSource\package-lock.json" -Raw|ConvertFrom-Json -AsHashTable
$ocExpected='sha512-2M+oPc70R1jNGzKzNrsm3fN4/gdvxCKlla7s9eaaTjkDjlzHpoZFN1YdV01A185kwCTN/ChOg+rbO4epO73c3w=='
if($ocLock.packages['node_modules/@jackwener/opencli'].integrity -ne $ocExpected){throw 'OpenCLI digest mismatch'}
$ocInstall=Join-Path $stageDir 'runtime\opencli-dependencies'
New-Item -ItemType Directory -Path $ocInstall|Out-Null
Copy-Item -LiteralPath "$ocSource\package.json","$ocSource\package-lock.json" -Destination $ocInstall
Push-Location $ocInstall
try{npm.cmd ci --omit=dev --ignore-scripts --registry=https://registry.npmjs.org --no-audit --no-fund;if($LASTEXITCODE){throw 'OpenCLI installation failed'}}finally{Pop-Location}
$ocTarget="$stageDir\runtime\opencli"
Copy-Item -LiteralPath "$ocInstall\node_modules\@jackwener\opencli" -Destination $ocTarget -Recurse
# Move only the newly created, known node_modules into the actual runtime.
$resolved=(Resolve-Path -LiteralPath "$ocInstall\node_modules").Path
if($resolved -ne (Join-Path $stageDir 'runtime\opencli-dependencies\node_modules')){throw 'Unexpected dependency path'}
Move-Item -LiteralPath $resolved -Destination "$ocTarget\node_modules"
Set-Content -LiteralPath "$stageDir\runtime\opencli-bin\opencli.cmd" -Encoding Ascii -Value '@echo off','"%~dp0..\node.exe" "%~dp0..\opencli\dist\src\main.js" %*'
& "$stageDir\runtime\node.exe" "$ocTarget\dist\src\main.js" --version
if($LASTEXITCODE){throw 'OpenCLI verification failed'}
& $ISCCPath "/DAppVersion=$Version" "/DStageDir=$stageDir" "/DOutputDir=$distDir" "/DAppIcon=$iconIco" "$desktopDir\installer.iss"
if($LASTEXITCODE){throw 'ISCC failed'}
$setupExe=Join-Path $distDir "ContentStudio-Setup-$Version.exe"
$hash=(Get-FileHash -LiteralPath $setupExe -Algorithm SHA256).Hash.ToLowerInvariant()
$sizeBytes=(Get-Item -LiteralPath $setupExe).Length
$manifest=@{version=$Version;releasedAt=(Get-Date).ToUniversalTime().ToString('o');platform='win-x64';file=(Split-Path -Leaf $setupExe);sizeBytes=$sizeBytes;sizeMB=[math]::Round($sizeBytes/1MB,2);sha256=$hash;notes='Standalone Windows installer; Python 3.14.11, Qianzhi Harness 0.4.0.dev8, OpenCLI 1.8.7.'}|ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $distDir 'latest.json'),$manifest,[Text.UTF8Encoding]::new($false))
Set-Content -LiteralPath (Join-Path $distDir 'SHA256SUMS.txt') -Encoding Ascii -Value "$hash  $(Split-Path -Leaf $setupExe)"
Write-Host "BUILD COMPLETE: $setupExe; SHA256: $hash"