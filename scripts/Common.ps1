Set-StrictMode -Version Latest

function Assert-BridgeTaskPrincipal {
    param([Parameter(Mandatory=$true)]$Principal)
    if([string]$Principal.RunLevel -notin @('Limited','0') -or [string]$Principal.LogonType -notin @('Interactive','3')) {throw 'unsafe_task_principal'}
}

function Assert-BridgeNoReparsePath {
    param([Parameter(Mandatory = $true)][string]$Path)
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            if (((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'unsafe_path' }
        }
        $parent = Split-Path -Parent $cursor
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}

function Set-BridgePrivateAcl {
    param([Parameter(Mandatory = $true)][string]$Directory)
    Assert-BridgeNoReparsePath $Directory
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    foreach ($principal in @($sid, $system)) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($principal, 'FullControl', $inherit, 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Directory -AclObject $acl
}

function Assert-BridgePrivateAcl {
    param([Parameter(Mandatory = $true)][string]$Directory)
    Assert-BridgeNoReparsePath $Directory
    if (-not (Test-Path -LiteralPath $Directory -PathType Container)) { throw 'private_directory_missing' }
    $acl = Get-Acl -LiteralPath $Directory
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { throw 'private_owner_mismatch' }
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($sid, 'S-1-5-18')) { throw 'private_acl_too_broad' }
    }
}

function Get-BridgeNode {
    $node = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
    return $node.Source
}

function Write-BridgeProtectedValue {
    param([string]$SecretPath, [string]$Value)
    Assert-BridgeNoReparsePath $SecretPath
    if (-not $Value -or $Value.Length -gt 4096 -or (Test-Path -LiteralPath $SecretPath)) { throw 'secret_operation_failed' }
    Add-Type -AssemblyName System.Security
    $bytes = [Text.Encoding]::UTF8.GetBytes($Value)
    try {
        $entropy = [Text.Encoding]::UTF8.GetBytes('private-codex-telegram-bridge/v1')
        $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
        $container = @{ version = 1; protected = [Convert]::ToBase64String($protected) } | ConvertTo-Json -Compress
        $stream = New-Object IO.FileStream($SecretPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $output = [Text.Encoding]::UTF8.GetBytes($container); $stream.Write($output, 0, $output.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
}
