param(
    [Parameter(Mandatory=$true)][ValidateSet('Backup','Verify','RestoreCopy')][string]$Action,
    [string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'),
    [Parameter(Mandatory=$true)][string]$SnapshotDirectory
)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    $source = [IO.Path]::GetFullPath($DataDirectory).TrimEnd('\')
    $snapshot = [IO.Path]::GetFullPath($SnapshotDirectory).TrimEnd('\')
    $live = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private')).TrimEnd('\')
    if ($source -eq $snapshot -or $snapshot.StartsWith(($source+'\'),[StringComparison]::OrdinalIgnoreCase)) { throw 'unsafe_backup_location' }
    $required = @('state.sqlite','config.local.json','telegram.dpapi')
    $optional = @('emergency-disable')
    $manifestPath = Join-Path $snapshot 'manifest.json'
    Assert-BridgeNoReparsePath $source
    Assert-BridgeNoReparsePath $snapshot
    $node = Get-BridgeNode
    $sqlite = Join-Path $PSScriptRoot 'Snapshot-BridgeSqlite.mjs'
    if ($Action -eq 'Backup') {
        Assert-BridgePrivateAcl $source
        if (Test-Path -LiteralPath $snapshot) { throw 'snapshot_exists' }
        $members = @($required)
        foreach ($name in $optional) {
            if (Test-Path -LiteralPath (Join-Path $source $name)) { $members += $name }
        }
        foreach ($name in $members) {
            $file = Join-Path $source $name
            Assert-BridgeNoReparsePath $file
            if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'backup_input_missing' }
        }
        New-Item -ItemType Directory -Path $snapshot | Out-Null
        Set-BridgePrivateAcl $snapshot
        & $node --disable-warning=ExperimentalWarning $sqlite (Join-Path $source 'state.sqlite') (Join-Path $snapshot 'state.sqlite')
        if ($LASTEXITCODE -ne 0) { throw 'sqlite_backup_failed' }
        foreach ($name in ($members | Where-Object { $_ -ne 'state.sqlite' })) {
            [IO.File]::Copy((Join-Path $source $name),(Join-Path $snapshot $name))
        }
        $files = @(foreach ($name in $members) {
            $file = Join-Path $snapshot $name
            @{name=$name;bytes=(Get-Item -LiteralPath $file).Length;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash}
        })
        $version = ([IO.File]::ReadAllText((Join-Path (Split-Path -Parent $PSScriptRoot) 'package.json')) | ConvertFrom-Json).version
        $manifest = @{schema=1;bridgeVersion=$version;ownerSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;at=[DateTime]::UtcNow.ToString('o');files=$files}
        [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
    }
    Assert-BridgePrivateAcl $snapshot
    Assert-BridgeNoReparsePath $manifestPath
    $manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
    if ($manifest.schema -ne 1 -or $manifest.ownerSid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { throw 'snapshot_identity_mismatch' }
    $seen = @{}
    foreach ($entry in $manifest.files) {
        if ($entry.name -cnotin ($required+$optional) -or $seen.ContainsKey($entry.name)) { throw 'snapshot_manifest_invalid' }
        $seen[$entry.name] = $true
        $file = Join-Path $snapshot $entry.name
        Assert-BridgeNoReparsePath $file
        if ((Get-Item -LiteralPath $file).Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $entry.sha256) { throw 'snapshot_hash_mismatch' }
    }
    foreach ($name in $required) { if (-not $seen.ContainsKey($name)) { throw 'snapshot_member_missing' } }
    & $node --disable-warning=ExperimentalWarning $sqlite (Join-Path $snapshot 'state.sqlite')
    if ($LASTEXITCODE -ne 0) { throw 'snapshot_integrity_failed' }
    if ($Action -eq 'RestoreCopy') {
        if ($source -eq $live -or $source.StartsWith(($live+'\'),[StringComparison]::OrdinalIgnoreCase) -or $source.StartsWith(($snapshot+'\'),[StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $source)) { throw 'restore_requires_new_isolated_directory' }
        New-Item -ItemType Directory -Path $source | Out-Null
        Set-BridgePrivateAcl $source
        foreach ($name in $seen.Keys) {
            $restored = Join-Path $source $name
            [IO.File]::Copy((Join-Path $snapshot $name),$restored)
            $expected = $manifest.files | Where-Object { $_.name -ceq $name }
            if ((Get-FileHash -LiteralPath $restored -Algorithm SHA256).Hash -ne $expected.sha256) { throw 'restore_hash_mismatch' }
        }
    }
    Write-Output 'bridge_backup_verified'
    exit 0
} catch { [Console]::Error.WriteLine('bridge_backup_failed'); exit 1 }
