param([switch]$Offline)
$ErrorActionPreference = 'Stop'
if (-not $Offline) { [Console]::Error.WriteLine('Only -Offline tests are provided in Stage 2.'); exit 1 }
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    $root = Split-Path -Parent $PSScriptRoot
    $node = Get-BridgeNode
    $files = @(Get-ChildItem -LiteralPath (Join-Path $root 'tests') -Filter '*.test.ts' | Sort-Object Name | ForEach-Object { $_.FullName })
    & $node --disable-warning=ExperimentalWarning --test --test-concurrency=1 @files
    exit $LASTEXITCODE
} catch { [Console]::Error.WriteLine('offline_test_failed'); exit 1 }
