param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge'))
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    $target = [IO.Path]::GetFullPath($Destination)
    Assert-BridgeNoReparsePath $target
    if ((Test-Path -LiteralPath $target) -or $target -eq [IO.Path]::GetPathRoot($target)) { throw 'destination_not_new' }
    $source = Split-Path -Parent $PSScriptRoot
    $members = @('dist', 'src', 'tests', 'scripts', 'tools', 'package.json', 'package-lock.json', 'tsconfig.json', 'config.example.json', 'config.schema.json', 'README.md', 'SECURITY.md', 'TEST_RESULTS.md', 'TELEGRAM_BRIDGE_USER_GUIDE_LATEST.md', 'RELEASE_NOTES_0.5.3.md', 'TELEGRAM_CODEX_FULL_FEATURE_ROADMAP.md', 'TELEGRAM_CODEX_PERMISSION_MODES.md')
    if (-not (Test-Path -LiteralPath (Join-Path $source 'dist\cli.js') -PathType Leaf)) { throw 'build_required' }
    foreach ($member in $members) {
        $item = Join-Path $source $member
        Assert-BridgeNoReparsePath $item
        if (-not (Test-Path -LiteralPath $item)) { throw 'incomplete_package' }
        if (Test-Path -LiteralPath $item -PathType Container) {
            foreach ($child in Get-ChildItem -LiteralPath $item -Recurse -Force) {
                if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'unsafe_package' }
            }
        }
    }
    $null = New-Item -ItemType Directory -Path $target
    Set-BridgePrivateAcl $target
    $app = Join-Path $target 'app'
    $private = Join-Path $target 'private'
    $null = New-Item -ItemType Directory -Path $app, $private
    Set-BridgePrivateAcl $private
    foreach ($member in $members) { Copy-Item -LiteralPath (Join-Path $source $member) -Destination $app -Recurse }
    Copy-Item -LiteralPath (Join-Path $source 'config.example.json') -Destination (Join-Path $private 'config.local.json')
    Write-Output 'bridge_installed_live_disabled_no_secret'
} catch { [Console]::Error.WriteLine('install_refused_or_incomplete; inspect the new target before retrying'); exit 1 }
