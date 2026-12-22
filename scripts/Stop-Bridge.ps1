param([string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'), [switch]$NoWait, [switch]$Graceful)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    Assert-BridgePrivateAcl $DataDirectory
    $supervisorFile=Join-Path $DataDirectory 'supervisor-runtime.json'
    Assert-BridgeNoReparsePath $supervisorFile
    if(Test-Path -LiteralPath $supervisorFile -PathType Leaf) {
        if((Get-Item -LiteralPath $supervisorFile).Length -gt 4096){throw 'invalid_supervisor_runtime'}
        $supervisor=[IO.File]::ReadAllText($supervisorFile)|ConvertFrom-Json
        if($supervisor.status -in @('running','starting')) {
            if($supervisor.version -ne 1 -or $supervisor.runId -notmatch '^[a-f0-9-]{36}$'){throw 'invalid_supervisor_runtime'}
            $supervisorStop=Join-Path $DataDirectory 'supervisor-stop.request'
            Assert-BridgeNoReparsePath $supervisorStop
            $supervisorTemp=Join-Path $DataDirectory ('supervisor-stop-'+[Guid]::NewGuid().ToString()+'.tmp')
            [IO.File]::WriteAllText($supervisorTemp,(@{runId=$supervisor.runId}|ConvertTo-Json -Compress),(New-Object Text.UTF8Encoding($false)))
            if(Test-Path -LiteralPath $supervisorStop){[IO.File]::Replace($supervisorTemp,$supervisorStop,[NullString]::Value)}else{[IO.File]::Move($supervisorTemp,$supervisorStop)}
        }
    }
    $manifest = Join-Path $DataDirectory 'runtime.json'
    Assert-BridgeNoReparsePath $manifest
    if (-not (Test-Path -LiteralPath $manifest)) { Write-Output 'not_running'; exit 0 }
    $runtime = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
    if ($runtime.status -notin @('running', 'starting')) { Write-Output 'not_running'; exit 0 }
    if ($runtime.version -ne 1 -or $runtime.runId -notmatch '^[a-f0-9-]{36}$') { throw 'invalid_runtime' }
    $stop = Join-Path $DataDirectory 'stop.request'
    Assert-BridgeNoReparsePath $stop
    $temporary = Join-Path $DataDirectory ('stop-' + [Guid]::NewGuid().ToString() + '.tmp')
    [IO.File]::WriteAllText($temporary, (@{ runId = $runtime.runId } | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $stop) { [IO.File]::Replace($temporary, $stop, [NullString]::Value) } else { [IO.File]::Move($temporary, $stop) }
    if ($NoWait) { Write-Output 'stop_requested'; exit 0 }
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ([DateTime]::UtcNow -lt $deadline) {
        $current = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
        if ($current.runId -ne $runtime.runId -or $current.status -eq 'stopped') { Write-Output 'stopped_or_generation_changed'; exit 0 }
        Start-Sleep -Milliseconds 200
    }
    throw 'graceful_stop_unconfirmed'
} catch { [Console]::Error.WriteLine('stop_unconfirmed_no_process_was_killed'); exit 1 }
