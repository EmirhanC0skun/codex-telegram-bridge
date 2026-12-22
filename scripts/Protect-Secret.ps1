param(
    [Parameter(Mandatory = $true)][ValidateSet('Protect', 'Unprotect')][string]$Operation,
    [Parameter(Mandatory = $true)][string]$SecretPath
)
$ErrorActionPreference = 'Stop'
try {
    [Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
    Add-Type -AssemblyName System.Security
    $absolute = [IO.Path]::GetFullPath($SecretPath)
    $cursor = $absolute
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            if (((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'unsafe_path' }
        }
        $parent = Split-Path -Parent $cursor
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
    $entropy = [Text.Encoding]::UTF8.GetBytes('private-codex-telegram-bridge/v1')
    if ($Operation -eq 'Protect') {
        if (Test-Path -LiteralPath $absolute) { throw 'already_exists' }
        $plain = [Console]::In.ReadToEnd()
        if (-not $plain -or $plain.Length -gt 4096) { throw 'invalid_secret' }
        $bytes = [Text.Encoding]::UTF8.GetBytes($plain)
        try {
            $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
            $container = @{ version = 1; protected = [Convert]::ToBase64String($protected) } | ConvertTo-Json -Compress
            $stream = New-Object IO.FileStream($absolute, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try { $output = [Text.Encoding]::UTF8.GetBytes($container); $stream.Write($output, 0, $output.Length); $stream.Flush($true) } finally { $stream.Dispose() }
        } finally { [Array]::Clear($bytes, 0, $bytes.Length); $plain = $null }
    } else {
        if ((Get-Item -LiteralPath $absolute).Length -gt 32768) { throw 'invalid_secret' }
        $container = [IO.File]::ReadAllText($absolute, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($container.version -ne 1) { throw 'invalid_version' }
        $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($container.protected), $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
        try { [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes)) } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
    }
} catch { [Console]::Error.WriteLine('secret_operation_failed'); exit 1 }
