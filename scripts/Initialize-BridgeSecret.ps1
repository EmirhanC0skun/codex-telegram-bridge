param([string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\private'), [switch]$EnableLiveSetup)
$ErrorActionPreference = 'Stop'
if (-not $EnableLiveSetup) { [Console]::Error.WriteLine('live_secret_setup_requires_separate_operator_approval'); exit 1 }
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    Assert-BridgePrivateAcl $DataDirectory
    $file = Join-Path $DataDirectory 'telegram.dpapi'
    if (Test-Path -LiteralPath $file) { throw 'secret_already_exists' }
    $secure = Read-Host 'Telegram token (local hidden input)' -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        if ($value -notmatch '^\d{5,16}:[A-Za-z0-9_-]{24,}$') { throw 'invalid_secret' }
        Write-BridgeProtectedValue -SecretPath $file -Value $value
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $value = $null
        $secure.Dispose()
    }
    Write-Output 'secret_stored_current_user_dpapi'
} catch { [Console]::Error.WriteLine('secret_setup_failed'); exit 1 }
