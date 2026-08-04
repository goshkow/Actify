$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $package.version
$source = Join-Path $root "dist\Actify-$version-x64-Portable.exe"
$releaseRoot = Join-Path $root 'release'
$stage = Join-Path $releaseRoot "Actify-$version-win-x64-portable"
$archive = Join-Path $releaseRoot "Actify-$version-win-x64-portable.zip"

if (-not (Test-Path -LiteralPath $source)) { throw "Portable file not found: $source" }
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }

New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item -LiteralPath $source -Destination (Join-Path $stage 'Actify.exe')
Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination (Join-Path $stage 'README.md')
Compress-Archive -LiteralPath $stage -DestinationPath $archive -CompressionLevel Optimal
Write-Host "Portable ZIP: $archive"
