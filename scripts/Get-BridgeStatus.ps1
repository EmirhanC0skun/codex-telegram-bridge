param([string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'))
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    Assert-BridgePrivateAcl $DataDirectory
    $file = Join-Path $DataDirectory 'runtime.json'
    Assert-BridgeNoReparsePath $file
    if (-not (Test-Path -LiteralPath $file)) { Write-Output '{"status":"not_running"}'; exit 0 }
    $runtime = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if ($runtime.version -ne 1 -or $runtime.status -notin @('starting', 'running', 'stopped')) { throw 'invalid_runtime' }
    $entry=Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\cli.js'
    $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$runtime.pid) -ErrorAction SilentlyContinue
    $alive=($null -ne $process -and $process.Name -eq 'node.exe' -and $null -ne $process.CommandLine -and $process.CommandLine.IndexOf($entry,[StringComparison]::OrdinalIgnoreCase) -ge 0)
    $status=if($runtime.status -in @('running','starting') -and -not $alive){'stale'}else{$runtime.status}
    $supervisor=@{status='not_running';processAlive=$false}
    $supervisorFile=Join-Path $DataDirectory 'supervisor-runtime.json'
    Assert-BridgeNoReparsePath $supervisorFile
    if(Test-Path -LiteralPath $supervisorFile -PathType Leaf){
        $su=[IO.File]::ReadAllText($supervisorFile)|ConvertFrom-Json
        if($su.version -ne 1 -or $su.runId -notmatch '^[a-f0-9-]{36}$'){throw 'invalid_runtime'}
        $sp=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$su.pid) -ErrorAction SilentlyContinue
        $superEntry=Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\supervisor-cli.js'
        $superAlive=($null -ne $sp -and $sp.Name -eq 'node.exe' -and $null -ne $sp.CommandLine -and $sp.CommandLine.IndexOf($superEntry,[StringComparison]::OrdinalIgnoreCase) -ge 0)
        $supervisor=@{status=$(if($su.status -in @('running','starting') -and -not $superAlive){'stale'}else{$su.status});pid=[int]$su.pid;processAlive=$superAlive}
    }
    @{status=$status;recordedStatus=$runtime.status;pid=[int]$runtime.pid;processAlive=$alive;supervisor=$supervisor;note='Process identity checked from the known installed entry; task registration is reported by Set-BridgeAutostart -Action Status.'}|ConvertTo-Json -Depth 4 -Compress
} catch { [Console]::Error.WriteLine('bridge_status_unavailable'); exit 1 }
