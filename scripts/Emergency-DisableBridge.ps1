param([string]$DataDirectory=(Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'))
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Common.ps1')
Assert-BridgePrivateAcl $DataDirectory
$marker=Join-Path $DataDirectory 'emergency-disable'
Assert-BridgeNoReparsePath $marker
[IO.File]::WriteAllText($marker,'disabled')
& (Join-Path $PSScriptRoot 'Stop-Bridge.ps1') -DataDirectory $DataDirectory
if($LASTEXITCODE -ne 0){throw 'emergency_latched_but_graceful_stop_unconfirmed'}
Write-Output 'emergency_latched_execution_disabled; existing effects and independent children are not undone'
