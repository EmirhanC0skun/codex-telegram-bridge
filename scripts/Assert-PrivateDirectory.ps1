param([Parameter(Mandatory = $true)][string]$Directory)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    Assert-BridgePrivateAcl $Directory
    Write-Output 'private_directory_valid'
} catch { [Console]::Error.WriteLine('private_directory_invalid'); exit 1 }
