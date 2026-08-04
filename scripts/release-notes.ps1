param(
  [Parameter(Mandatory = $true)]
  [string]$Tag
)

$version = $Tag.TrimStart('v')
$lines = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\CHANGELOG.md')
$start = -1
$end = $lines.Count

for ($index = 0; $index -lt $lines.Count; $index++) {
  if ($lines[$index] -match "^## \[$([regex]::Escape($version))\]") {
    $start = $index + 1
    break
  }
}

if ($start -lt 0) {
  "Actify $version`n`nSee the commit history for details." | Set-Content -LiteralPath release-notes.md -Encoding UTF8
  exit 0
}

for ($index = $start; $index -lt $lines.Count; $index++) {
  if ($lines[$index] -match '^## \[') {
    $end = $index
    break
  }
}

$lines[$start..($end - 1)] | Set-Content -LiteralPath release-notes.md -Encoding UTF8
