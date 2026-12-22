param([ValidateSet('Plan','Enable','Disable','Start','Stop','Status')][string]$Action='Status')
$ErrorActionPreference='Stop'
try {
    . (Join-Path $PSScriptRoot 'Common.ps1')
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $sha=[Security.Cryptography.SHA256]::Create()
    try {$suffix=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sid)))).Replace('-','').Substring(0,12)} finally {$sha.Dispose()}
    $taskName='CodexTelegramBridge-'+$suffix
    $description='Private Windows-native Codex Telegram Bridge; current-user only; managed by bridge scripts.'
    $base=Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge'
    $app=Join-Path $base 'app'
    $launcher=Join-Path $app 'scripts\Start-BridgeSupervisor.ps1'
    $powershell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$launcher+'"'
    if($Action -eq 'Plan') {
        @{taskName=$taskName;runLevel='Limited';logonType='Interactive';multipleInstances='IgnoreNew';passwordStored=$false;registered=$false;execute=$powershell;arguments=$arguments;restartIntervalSeconds=60;restartCount=5;networkRequired=$false} | ConvertTo-Json -Compress
        exit 0
    }
    $task=Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
    if($task) {
        Assert-BridgeTaskPrincipal $task.Principal
        $principalSid=$task.Principal.UserId
        if($principalSid -notmatch '^S-1-') {$principalSid=(New-Object Security.Principal.NTAccount($principalSid)).Translate([Security.Principal.SecurityIdentifier]).Value}
        if($task.Description -ne $description -or $principalSid -ne $sid -or $task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $powershell -or $task.Actions[0].Arguments -ne $arguments){throw 'foreign_task_refused'}
    }
    if($Action -eq 'Status') {
        $info=if($task){Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\'}else{$null}
        @{taskName=$taskName;registered=($null -ne $task);state=$(if($task){[string]$task.State}else{'not_registered'});lastTaskResult=$(if($info){$info.LastTaskResult}else{$null});currentUserOnly=$true;principalVerified=($null -ne $task);runLevel=$(if($task){[string]$task.Principal.RunLevel}else{'not_registered'});logonType=$(if($task){[string]$task.Principal.LogonType}else{'not_registered'})}|ConvertTo-Json -Compress
        exit 0
    }
    if($Action -eq 'Enable') {
        Assert-BridgePrivateAcl $base
        Assert-BridgePrivateAcl (Join-Path $base 'private')
        Assert-BridgeNoReparsePath $launcher
        if(-not (Test-Path -LiteralPath $launcher -PathType Leaf)){throw 'install_first'}
        & (Join-Path $app 'scripts\Start-BridgeSupervisor.ps1') -CheckOnly
        if($LASTEXITCODE -ne 0){throw 'config_invalid'}
        $taskAction=New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $app
        $trigger=New-ScheduledTaskTrigger -AtLogOn -User $sid
        $principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
        Assert-BridgeTaskPrincipal $principal
        $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        $definition=New-ScheduledTask -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Description $description
        $null=Register-ScheduledTask -TaskName $taskName -TaskPath '\' -InputObject $definition -Force
        Write-Output 'autostart_enabled_current_user_limited_no_password'
    } elseif($Action -eq 'Disable') {
        if($task){Unregister-ScheduledTask -TaskName $taskName -TaskPath '\' -Confirm:$false}
        Write-Output 'autostart_disabled_running_bridge_unchanged'
    } elseif($Action -eq 'Start') {
        if(-not $task){throw 'not_registered'}
        Start-ScheduledTask -TaskName $taskName -TaskPath '\'
        Write-Output 'supervisor_task_start_requested'
    } elseif($Action -eq 'Stop') {
        & (Join-Path $app 'scripts\Stop-Bridge.ps1')
        exit $LASTEXITCODE
    }
} catch { [Console]::Error.WriteLine('autostart_operation_failed_no_elevation_attempted; existing_task_not_replaced_if_foreign');exit 1 }
