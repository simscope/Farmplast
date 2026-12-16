param([Parameter(Mandatory=$true)][ValidateSet('Start','Stop')][string]$Action)
$ErrorActionPreference='Stop'
if($env:COMPUTERNAME -ne 'NJ-5591-TL'){throw 'Unexpected bridge computer'}
# The retired 9 PM task may still be queued during an upgrade. Manual commands
# need both workers day and night. Only automatic imports have a time window.
if($Action -eq 'Stop'){exit 0}
foreach($name in @('ZKTBridge','ZKTAttendance')){
 $service=Get-Service -Name $name
 if($service.Status -ne 'Running'){Start-Service -Name $name}
 (Get-Service -Name $name).WaitForStatus('Running',[TimeSpan]::FromSeconds(45))
}
