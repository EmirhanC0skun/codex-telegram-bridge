param([Parameter(Mandatory = $true)][string]$Directory)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    $directoryPath = [IO.Path]::GetFullPath($Directory)
    Assert-BridgeNoReparsePath $directoryPath
    if (-not (Test-Path -LiteralPath $directoryPath)) {
        $null = New-Item -ItemType Directory -Path $directoryPath
        Set-BridgePrivateAcl $directoryPath
    }
    Assert-BridgePrivateAcl $directoryPath
    Write-Output 'private_directory_valid'
} catch { [Console]::Error.WriteLine('private_directory_initialization_failed'); exit 1 }
