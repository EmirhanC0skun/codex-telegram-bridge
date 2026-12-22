param(
    [string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'),
    [string]$ConfigPath = '', [switch]$CheckOnly, [switch]$Wait
)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    if (-not $ConfigPath) { $ConfigPath = Join-Path $DataDirectory 'config.local.json' }
    Assert-BridgeNoReparsePath $ConfigPath
    $node = Get-BridgeNode
    $entry = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\cli.js'
    Assert-BridgeNoReparsePath $entry
    if ($CheckOnly) { & $node --disable-warning=ExperimentalWarning $entry --check --config $ConfigPath }
    else {
        Assert-BridgePrivateAcl $DataDirectory
        & $node --disable-warning=ExperimentalWarning $entry --live --config $ConfigPath --data-dir $DataDirectory
    }
    exit $LASTEXITCODE
} catch { [Console]::Error.WriteLine('bridge_start_failed'); exit 1 }
