# Dry run by default. Stop the two idle services before -Apply or -Rollback.
# The caller starts services after verification, never while replacing a worker.
param([switch]$Apply,[switch]$Rollback)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if($Apply -and $Rollback){throw 'Select only one installation action'}
if($env:COMPUTERNAME -ne 'NJ-5591-TL' -or [TimeZoneInfo]::Local.Id -ne 'Eastern Standard Time'){throw 'Unexpected NJ host or time zone'}
$root='C:\ProgramData\Farmplast\ZktMaintenance'
$legacyDir='C:\Program Files (x86)\ZKTBridge'
$commonDir=Join-Path $legacyDir 'attendance'
$target=Join-Path $commonDir 'zkt-attendance-final.exe'
$stage=Join-Path $root 'zkt-attendance-24h.exe'
$previous=Join-Path $root 'rollback\zkt-attendance-before.exe'
$oldHash='f730291068e402cc2879f55073de0d4763437f0b370a614b7704c24ad4c24bd8'
$newHash='d22b8c8ace65cb439e1435c72cea4cccc32d21be294e929547ae8e0e2f00d46f'
$legacyHash='5a45d0f09506336d4a771c79ee942ddf407b12aad54607b4daf5be39030dff60'
$legacyKey='HKLM:\SYSTEM\CurrentControlSet\Services\ZKTBridge\Parameters'
$hours=@('ZKT_BRIDGE_ACTIVE_START_HOUR=0','ZKT_BRIDGE_ACTIVE_END_HOUR=24')
$startTask='ZKTBridge Start 7AM'
$stopTask='ZKTBridge Stop 9PM'
$clockTask='Farmplast ZKT NJ Auto DST'

function Assert-WorkerHash($File,$Expected){
 if((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ine $Expected){throw "Unreviewed worker at $File"}
}
function Assert-IdleJournal {
 foreach($file in @('state\command-journal.json','state\SDK-UNCERTAIN')){
  if(Test-Path -LiteralPath (Join-Path $commonDir $file)){throw 'Inspect the outstanding SDK journal or safety fence before installing'}
 }
}
function Assert-AutomaticSchedule($Directory,$AutoHours){
 $settings=@{}
 foreach($line in Get-Content -LiteralPath (Join-Path $Directory '.env')){
  if($line -match '^\s*(ZKT_BRIDGE_ACTIVE_START_HOUR|ZKT_BRIDGE_ACTIVE_END_HOUR|ZKT_AUTO_PULL_HOURS|ZKT_REALTIME_WAKE_ENABLED|POLL_INTERVAL_MS)\s*=\s*(.*?)\s*$'){
   $settings[$Matches[1]]=$Matches[2].Trim('"').Trim("'")
  }
 }
 if($settings.ZKT_AUTO_PULL_HOURS -ne $AutoHours -or $settings.ZKT_BRIDGE_ACTIVE_START_HOUR -ne '8' -or $settings.ZKT_BRIDGE_ACTIVE_END_HOUR -ne '21' -or $settings.ZKT_REALTIME_WAKE_ENABLED -ne 'true' -or $settings.POLL_INTERVAL_MS -ne '300000'){throw "Unexpected bridge schedule in $Directory"}
}
function Set-LegacyEnvironment([string[]]$Values){
 if($Values.Count){
  New-ItemProperty -LiteralPath $legacyKey -Name AppEnvironmentExtra -PropertyType MultiString -Value $Values -Force|Out-Null
 }elseif($null -ne (Get-ItemProperty -LiteralPath $legacyKey).AppEnvironmentExtra){
  Remove-ItemProperty -LiteralPath $legacyKey -Name AppEnvironmentExtra
 }
 $actual=@((Get-ItemProperty -LiteralPath $legacyKey).AppEnvironmentExtra | Where-Object {$null -ne $_})
 if(($actual -join [char]0) -cne ($Values -join [char]0)){throw 'NSSM environment verification failed'}
}
function Set-NjTaskEnabled($TaskName,[bool]$Enabled){
 if($Enabled){Enable-ScheduledTask -TaskName $TaskName|Out-Null}else{Disable-ScheduledTask -TaskName $TaskName|Out-Null}
 if((Get-ScheduledTask -TaskName $TaskName).Settings.Enabled -ne $Enabled){throw "Cannot update task $TaskName"}
}
function Assert-WorkersStopped {
 foreach($service in @('ZKTBridge','ZKTAttendance')){
  if((Get-Service -Name $service).Status -ne 'Stopped'){throw "Stop idle service $service before installation"}
 }
 if(@(Get-CimInstance Win32_Process | Where-Object {$_.Name -in @('zkt-attendance-final.exe','zkt-bridge.exe')}).Count){throw 'Existing bridge child is still running'}
 Assert-IdleJournal
}

if(!(Get-Acl -LiteralPath $root).AreAccessRulesProtected){throw 'Use the protected NJ maintenance folder'}
$legacy=Get-ItemProperty -LiteralPath $legacyKey
$common=Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\ZKTAttendance\Parameters'
if($legacy.Application -ne (Join-Path $legacyDir 'zkt-bridge.exe') -or $common.Application -ne $target -or $common.AppParameters -notmatch '--common-attendance'){throw 'Unexpected NJ bridge service configuration'}
foreach($service in @('ZKTBridge','ZKTAttendance')){
 if((Get-CimInstance Win32_Service -Filter "Name='$service'").StartMode -ne 'Auto'){throw "Automatic startup required for $service"}
}
Assert-IdleJournal
Assert-AutomaticSchedule $legacyDir '-1'
Assert-AutomaticSchedule $commonDir '8,20'
Assert-WorkerHash $legacy.Application $legacyHash
$before=@($legacy.AppEnvironmentExtra | Where-Object {$null -ne $_})
$scheduleKey='^(ZKT_BRIDGE_ACTIVE_(START|END)_HOUR|ZKT_AUTO_PULL_HOURS|ZKT_REALTIME_WAKE_ENABLED|POLL_INTERVAL_MS)='
if(@((@($common.AppEnvironment)+@($common.AppEnvironmentExtra)+@($legacy.AppEnvironment)) -match $scheduleKey).Count){throw 'Unexpected NSSM schedule override'}
$overrides=@($before -match $scheduleKey)
if($Rollback){
 if(($overrides -join ',') -ne ($hours -join ',')){throw 'Unexpected legacy schedule during rollback'}
 $after=@($before -notmatch $scheduleKey)
 $source=$previous;$destination=$stage;$expected=$oldHash;$installed=$newHash
}else{
 if($overrides.Count){throw 'Unexpected legacy schedule before installation'}
 $after=$before+$hours
 $source=$stage;$destination=$previous;$expected=$newHash;$installed=$oldHash
}
Assert-WorkerHash $target $installed
Assert-WorkerHash $source $expected
if(!(Get-ScheduledTask -TaskName $startTask).Settings.Enabled -or !(Get-ScheduledTask -TaskName $clockTask).Settings.Enabled){throw 'Start and clock tasks must be enabled'}
if((Get-ScheduledTask -TaskName $stopTask).Settings.Enabled -eq [bool]$Rollback){throw 'Unexpected 9 PM task state'}
if(!$Apply -and !$Rollback){
 [Console]::WriteLine('{"changesApplied":false,"manual":"24/7","automatic":"08:00,20:00 Eastern","stop9PM":false}')
 return
}

Assert-WorkersStopped
$swapped=$false
$registryChanged=$false
try{
 Set-NjTaskEnabled $startTask $false
 Set-NjTaskEnabled $stopTask $false
 Set-NjTaskEnabled $clockTask $false
 for($n=0;$n -le 30;$n++){
  $running=@(Get-CimInstance Win32_Process | Where-Object {$_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'zkt-auto-dst\.ps1|Run-NjBridgeSchedule\.ps1'})
  if(!$running.Count -and (Get-ScheduledTask -TaskName $clockTask).State -ne 'Running'){break}
  if($n -eq 30){throw 'Clock or daily schedule helper is still active'}
  Start-Sleep -Seconds 1
 }
 Assert-WorkersStopped
 if(!$Rollback){New-Item -ItemType Directory -Path (Join-Path $root 'rollback') -Force|Out-Null}
 [IO.File]::Replace($source,$target,$destination)
 $swapped=$true
 Assert-WorkerHash $target $expected
 Assert-WorkerHash $destination $installed
 & $target --self-test | Out-Null
 if($LASTEXITCODE -ne 0){throw 'Installed worker offline self-test failed'}
 $registryChanged=$true
 Set-LegacyEnvironment $after
 Assert-WorkersStopped
 if($Rollback){Set-NjTaskEnabled $stopTask $true}
}catch{
 try{if($registryChanged){Set-LegacyEnvironment $before}}
 finally{
  try{
   if($swapped){
    [IO.File]::Replace($destination,$target,$source)
    Assert-WorkerHash $target $installed
   }
  }finally{Set-NjTaskEnabled $stopTask (!$Rollback)}
 }
 throw
}finally{
 try{Set-NjTaskEnabled $clockTask $true}
 finally{Set-NjTaskEnabled $startTask $true}
}
@{changesApplied=$true;rollback=[bool]$Rollback;workerSha256=$expected;services='stopped';stop9PM=[bool]$Rollback}|ConvertTo-Json -Compress
