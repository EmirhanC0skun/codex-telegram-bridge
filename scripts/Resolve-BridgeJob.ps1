param(
    [string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'),
    [string]$JobId = '', [switch]$ConfirmLocalReview, [switch]$List
)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    Assert-BridgePrivateAcl $DataDirectory
    $node = Get-BridgeNode
    $entry = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist\maintenance.js'
    $arguments = @('--disable-warning=ExperimentalWarning', $entry, '--data-dir', $DataDirectory)
    if ($List) { $arguments += '--list' }
    else {
        if (-not $ConfirmLocalReview -or $JobId -notmatch '^[a-f0-9-]{36}$') { throw 'local_review_required' }
        $arguments += @('--job', $JobId, '--confirm-local-review')
    }
    & $node @arguments
    exit $LASTEXITCODE
} catch { [Console]::Error.WriteLine('maintenance_failed_no_task_was_replayed'); exit 1 }
