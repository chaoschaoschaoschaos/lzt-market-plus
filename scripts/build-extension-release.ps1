param(
  [string]$OutputDir = "release"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ExtensionDir = Join-Path $Root "apps/extension"
$ManifestPath = Join-Path $ExtensionDir "manifest.json"

if (-not (Test-Path $ManifestPath)) {
  throw "manifest.json not found: $ManifestPath"
}

$Manifest = Get-Content $ManifestPath -Raw | ConvertFrom-Json
$Version = $Manifest.version
$Output = Join-Path $Root $OutputDir
$ZipPath = Join-Path $Output "lzt-market-plus-extension-v$Version.zip"
$ChecksumPath = Join-Path $Output "SHA256SUMS.txt"

New-Item -ItemType Directory -Force -Path $Output | Out-Null
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }

Compress-Archive -Path (Join-Path $ExtensionDir "*") -DestinationPath $ZipPath -CompressionLevel Optimal

Add-Type -AssemblyName System.IO.Compression.FileSystem
$Archive = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
try {
  $ManifestEntry = $Archive.Entries | Where-Object { $_.FullName -eq "manifest.json" }
  if (-not $ManifestEntry) {
    throw "Release ZIP is invalid: manifest.json is not at archive root."
  }
} finally {
  $Archive.Dispose()
}

$Hash = (Get-FileHash $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
"$Hash  $(Split-Path $ZipPath -Leaf)" | Set-Content -Path $ChecksumPath -Encoding utf8

Write-Host "Created: $ZipPath"
Write-Host "Checksum: $ChecksumPath"
