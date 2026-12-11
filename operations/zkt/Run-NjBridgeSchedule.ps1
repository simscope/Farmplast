param([Parameter(Mandatory=$true)][ValidateSet('Start','Stop')][string]$Action)
$ErrorActionPreference='Stop'
if($env:COMPUTERNAME -ne 'NJ-5591-TL'){throw 'Unexpected bridge computer'}
# Both workers enforce the existing daytime work window themselves. A delayed
# stop task must never stop a healthy daytime worker after a morning boot.
if($Action -eq 'Stop' -and (Get-Date).Hour -ge 7 -and (Get-Date).Hour -lt 21){exit 0}
$names=if($Action -eq 'Start'){@('ZKTBridge','ZKTAttendance')}else{@('ZKTAttendance','ZKTBridge')}
foreach($name in $names){
 $service=Get-Service -Name $name
 if($Action -eq 'Start'){
  if($service.Status -ne 'Running'){Start-Service -Name $name}
  (Get-Service -Name $name).WaitForStatus('Running',[TimeSpan]::FromSeconds(45))
 }else{
  if($service.Status -ne 'Stopped'){Stop-Service -Name $name}
  (Get-Service -Name $name).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(45))
 }
}
