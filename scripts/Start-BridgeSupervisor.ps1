param([string]$DataDirectory=(Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'),[string]$ConfigPath='',[switch]$CheckOnly)
$ErrorActionPreference='Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    if(-not $ConfigPath){$ConfigPath=Join-Path $DataDirectory 'config.local.json'}
    if($CheckOnly){ & (Join-Path $PSScriptRoot 'Start-Bridge.ps1') -ConfigPath $ConfigPath -DataDirectory $DataDirectory -CheckOnly; exit $LASTEXITCODE }
    Assert-BridgePrivateAcl $DataDirectory
    Assert-BridgeNoReparsePath $ConfigPath
    $entry=Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\supervisor-cli.js'
    Assert-BridgeNoReparsePath $entry
    & (Get-BridgeNode) --disable-warning=ExperimentalWarning $entry --config $ConfigPath --data-dir $DataDirectory
    exit $LASTEXITCODE
} catch { [Console]::Error.WriteLine('supervisor_start_failed');exit 1 }
