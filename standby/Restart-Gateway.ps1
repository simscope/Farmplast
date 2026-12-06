$ErrorActionPreference='Stop'
# Run elevated only for access to the existing protected Scheduled Tasks.
$root='E:\SimScopeData\Farmplast\PayrollStandby'
$status=Get-Content -LiteralPath (Join-Path $root 'runtime\status.json') -Raw|ConvertFrom-Json
if($status.mode -ne 'standby'){throw 'Refuse gateway restart outside standby'}
$gateway=Get-ScheduledTask -TaskName 'Farmplast-Payroll-Standby-Gateway'
$weekly=Get-ScheduledTask -TaskName 'Farmplast-Payroll-Weekly-Backup'
$expected=Join-Path $root 'scripts\gateway.mjs'
if($gateway.Actions.Execute -ne 'C:\Program Files\nodejs\node.exe' -or $gateway.Actions.Arguments.Trim('"') -ne $expected){throw 'Unexpected gateway action; review before restart'}
$before=Get-ScheduledTaskInfo -TaskName $gateway.TaskName
Stop-ScheduledTask -TaskName $gateway.TaskName
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName $gateway.TaskName
Start-Sleep -Seconds 3
$health=Invoke-RestMethod 'http://127.0.0.1:18640/healthz'
if($health.mode -ne 'standby' -or -not $health.serviceReady){throw 'Restarted gateway is not available in standby'}
$weeklyInfo=Get-ScheduledTaskInfo -TaskName $weekly.TaskName
$gatewayInfo=Get-ScheduledTaskInfo -TaskName $gateway.TaskName
$receipt=[ordered]@{checkedAt=[DateTime]::UtcNow.ToString('o');weeklyState=(Get-ScheduledTask -TaskName $weekly.TaskName).State.ToString();weeklyLastResult=$weeklyInfo.LastTaskResult;weeklyLastRun=$weeklyInfo.LastRunTime.ToUniversalTime().ToString('o');weeklyNextRun=$weeklyInfo.NextRunTime.ToUniversalTime().ToString('o');weeklyPrincipal=$weekly.Principal.UserId;gatewayState=(Get-ScheduledTask -TaskName $gateway.TaskName).State.ToString();gatewayLastResult=$gatewayInfo.LastTaskResult;gatewayPrincipal=$gateway.Principal.UserId;gatewayRestarted=$true;mode=$health.mode;ready=$health.ready;serviceReady=$health.serviceReady;compatibilityStatus=$health.compatibilityStatus;appCommitSha=$health.appCommitSha}
$receipt|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $root 'runtime\task-audit.json') -Encoding UTF8
Export-ScheduledTask -TaskName $weekly.TaskName|Set-Content -LiteralPath (Join-Path $root 'runtime\weekly-task-audited.xml') -Encoding UTF8
