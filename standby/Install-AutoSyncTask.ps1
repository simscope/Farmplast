$ErrorActionPreference='Stop'
$root='E:\SimScopeData\Farmplast\PayrollStandby'
$runner=Join-Path $root 'scripts\Run-AutoSync.ps1'
if(-not(Test-Path -LiteralPath $runner)){throw 'Automatic update runner is missing'}
$name='Farmplast-Payroll-AutoSync'
$action=New-ScheduledTaskAction -Execute 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -Argument ('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$runner+'"') -WorkingDirectory $root
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$startup=New-ScheduledTaskTrigger -AtStartup
$principal=New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 5) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger @($trigger,$startup) -Principal $principal -Settings $settings -Force | Out-Null
Export-ScheduledTask -TaskName $name | Set-Content -LiteralPath (Join-Path $root 'runtime\auto-sync-task.xml') -Encoding UTF8
Start-ScheduledTask -TaskName $name
Get-ScheduledTaskInfo -TaskName $name | Select-Object LastRunTime,LastTaskResult,NextRunTime | ConvertTo-Json -Compress
