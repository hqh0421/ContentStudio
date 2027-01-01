# Run only on a developer Windows machine as a standard user.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$ScratchParent)
$ErrorActionPreference='Stop'
$parent=(Resolve-Path -LiteralPath $ScratchParent).Path
$parentInfo=Get-Item -LiteralPath $parent
if(!$parentInfo.PSIsContainer -or ($parentInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Expected existing non-reparse scratch parent'}
$fixture=Join-Path $parent 'cs-os-boundary-fixture-20270101'
if(Test-Path -LiteralPath $fixture){throw 'Fixture path already exists; no existing data will be touched'}
$source=Join-Path $PSScriptRoot 'windows_os_boundary_probe.rs'
New-Item -ItemType Directory -Path $fixture|Out-Null
$code=1
try {
    rustc --edition 2021 $source -o (Join-Path $fixture 'probe.exe')
    if($LASTEXITCODE){throw 'Native fixture compile failed'}
    $nonce='CSQA-'+[Guid]::NewGuid().ToString('N')
    $env:CS_QA_ENV_TRIPWIRE='synthetic-not-a-secret'
    & (Join-Path $fixture 'probe.exe') --host $fixture $nonce
    $code=$LASTEXITCODE
}finally{
    Remove-Item Env:CS_QA_ENV_TRIPWIRE -ErrorAction SilentlyContinue
    if(Test-Path -LiteralPath $fixture){
        $exact=(Resolve-Path -LiteralPath $fixture).Path
        if($exact -ne $fixture -or (Get-Item -LiteralPath $exact).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Refuse cleanup: scratch path changed'}
        Remove-Item -LiteralPath $exact -Recurse -Force
    }
}
exit $code
