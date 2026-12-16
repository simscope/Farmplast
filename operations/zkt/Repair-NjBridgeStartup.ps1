param([switch]$Apply,[switch]$KeepTasksDisabled)
$ErrorActionPreference='Stop'
if($env:COMPUTERNAME -ne 'NJ-5591-TL'){throw 'Unexpected bridge computer'}
$root='C:\ProgramData\Farmplast\ZktMaintenance'
$services=@('ZKTBridge','ZKTAttendance')
$tasks=@('ZKTBridge Start 7AM','ZKTBridge Stop 9PM')
foreach($name in $services){
 $service=Get-CimInstance Win32_Service -Filter ("Name='"+$name+"'")
 $parameters=Get-ItemProperty -LiteralPath ('HKLM:\SYSTEM\CurrentControlSet\Services\'+$name+'\Parameters')
 $expected=if($name -eq 'ZKTBridge'){'C:\Program Files (x86)\ZKTBridge\zkt-bridge.exe'}else{'C:\Program Files (x86)\ZKTBridge\attendance\zkt-attendance-final.exe'}
 if(!$service -or [IO.Path]::GetFullPath([string]$parameters.Application) -ine $expected){throw 'Unexpected bridge service application'}
}
foreach($name in $tasks){$null=Get-ScheduledTask -TaskName $name}
if(!$Apply){
 [Console]::WriteLine('{"plan":"automatic services, restart on failure, daily start with missed-start catchup, 9 PM stop disabled, unattended-wake sleep disabled","changesApplied":false}')
 exit 0
}
New-Item -ItemType Directory -Path $root -Force|Out-Null
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach($sid in @('S-1-5-18','S-1-5-32-544',[Security.Principal.WindowsIdentity]::GetCurrent().User.Value)){
 $identity=New-Object Security.Principal.SecurityIdentifier($sid)
 $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
}
Set-Acl -LiteralPath $root -AclObject $acl
$backup=Join-Path $root 'startup-before.json'
if(!(Test-Path -LiteralPath $backup)){
 $before=@{version=1;host=$env:COMPUTERNAME;createdAtUtc=[DateTime]::UtcNow.ToString('o');services=@();tasks=@()}
 foreach($name in $services){
  $service=Get-CimInstance Win32_Service -Filter ("Name='"+$name+"'")
  $before.services+=@{name=$name;startMode=$service.StartMode}
 }
 foreach($name in $tasks){$before.tasks+=@{name=$name;xml=(Export-ScheduledTask -TaskName $name)}}
 [IO.File]::WriteAllText($backup,($before|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
}
$schedule=Join-Path $root 'Run-NjBridgeSchedule.ps1'
if(!(Test-Path -LiteralPath $schedule -PathType Leaf)){throw 'Reviewed schedule helper must be staged before applying startup repair'}
$powerShell='C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$powerHelper=Join-Path $root 'Repair-NjUnattendedSleep.ps1'
if(!(Test-Path -LiteralPath $powerHelper -PathType Leaf)){throw 'Reviewed unattended-sleep helper must be staged before applying startup repair'}
& $powerShell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $powerHelper -Apply
if($LASTEXITCODE -ne 0){throw 'Unattended-wake sleep policy did not verify'}
foreach($name in $services){
 Set-Service -Name $name -StartupType Automatic
 & sc.exe failure $name reset= 86400 actions= restart/5000/restart/15000/restart/60000|Out-Null
 if($LASTEXITCODE -ne 0){throw 'Service restart policy could not be set'}
}
foreach($name in $tasks){
 $task=Get-ScheduledTask -TaskName $name
 $isStart=$name -eq 'ZKTBridge Start 7AM'
 $task.Settings.DisallowStartIfOnBatteries=$false
 $task.Settings.StopIfGoingOnBatteries=$false
 $task.Settings.StartWhenAvailable=$isStart
 $task.Settings.WakeToRun=$isStart
 $task.Settings.Enabled=$isStart -and !$KeepTasksDisabled
 $action=if($isStart){'Start'}else{'Stop'}
 $args='-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$schedule+'" -Action '+$action
 $task.Actions=@(New-ScheduledTaskAction -Execute $powerShell -Argument $args)
 Set-ScheduledTask -InputObject $task|Out-Null
}
# Installation and starting are separate, so the operator can swap a stopped
# worker and validate its exact artifact before allowing it to consume work.
@{changesApplied=$true;services=@($services|ForEach-Object{@{name=$_;startMode=(Get-CimInstance Win32_Service -Filter ("Name='"+$_+"'")).StartMode}});tasks=@($tasks|ForEach-Object{$t=Get-ScheduledTask -TaskName $_;@{name=$_;enabled=$t.Settings.Enabled;startWhenAvailable=$t.Settings.StartWhenAvailable;wakeToRun=$t.Settings.WakeToRun;disallowStartOnBattery=$t.Settings.DisallowStartIfOnBatteries}})}|ConvertTo-Json -Depth 5 -Compress|ForEach-Object{[Console]::WriteLine([string]$_)}
