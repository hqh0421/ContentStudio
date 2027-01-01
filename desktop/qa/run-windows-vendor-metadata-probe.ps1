param(
 [Parameter(Mandatory=$true)][string]$Scratch,
 [Parameter(Mandatory=$true)][string]$ExpectedSha256,
 [Parameter(Mandatory=$true)][long]$ExpectedBytes,
 [switch]$ReadOnlyStageHome
)
$ErrorActionPreference='Stop'
# Only the explicitly verified local Desktop app-server binary; this is not an
# installer, global CLI activation or a production enrollment.
$source=Join-Path $env:USERPROFILE '.codex/plugins/.plugin-appserver/codex.exe'
$src=(Get-Item -LiteralPath $source)
if($src.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Source is a reparse point'}
if($src.Length-ne$ExpectedBytes){throw 'Unexpected vendor size'}
if($ExpectedBytes-le0 -or $ExpectedBytes-gt536870912 -or $ExpectedSha256-notmatch '^[a-fA-F0-9]{64}$'){throw 'Invalid expected fingerprint'}
$sig=Get-AuthenticodeSignature -LiteralPath $src.FullName
$publisher='CN="OpenAI OpCo, LLC", O="OpenAI OpCo, LLC", L=San Francisco, S=California, C=US'
if($sig.Status-ne'Valid' -or $sig.SignerCertificate.Subject-ne$publisher){throw 'Official signature not verified'}
if((Get-FileHash -LiteralPath $src.FullName).Hash-ne$ExpectedSha256){throw 'Vendor digest changed'}
$box=(Resolve-Path -LiteralPath $Scratch).Path
if((Split-Path -Leaf $box)-notlike 'cs-vendor-metadata-qa-*'){throw 'Invalid dedicated scratch'}
$probe=Join-Path $box 'vendor-metadata-probe.exe'
if(!(Test-Path -LiteralPath $probe -PathType Leaf)){throw 'Missing isolated compiled QA probe'}
$workspace=Join-Path $box 'workspace'
if(Test-Path -LiteralPath $workspace){throw 'QA workspace already exists'}
New-Item -ItemType Directory -Path $workspace | Out-Null
$vendor=Join-Path $workspace 'codex.exe'
Copy-Item -LiteralPath $src.FullName -Destination $vendor
$sigCopy=Get-AuthenticodeSignature -LiteralPath $vendor
if($sigCopy.Status-ne'Valid' -or $sigCopy.SignerCertificate.Subject-ne$publisher -or (Get-FileHash -LiteralPath $vendor).Hash-ne$ExpectedSha256){throw 'Staged signature or digest rejected'}
Write-Output "Source publisher verified, staged SHA256=$ExpectedSha256 bytes=$ExpectedBytes; only offline metadata"
if($ReadOnlyStageHome){& $probe $workspace $ExpectedSha256.ToLowerInvariant() "$ExpectedBytes" readonly-stage-home}else{& $probe $workspace $ExpectedSha256.ToLowerInvariant() "$ExpectedBytes"}
$rc=$LASTEXITCODE
Write-Output "Vendor QA probe exit=$rc"
exit $rc
