# MSI only. Stage server.mjs, paMaterialFlow.mjs and device.key in the private
# pa-r8-eth-stage directory. No production sample is injected during testing.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$root='E:\SimScopeData\Farmplast\NJTelemetry'
$private=Join-Path $root 'private'
$stage=Join-Path $private 'pa-r8-eth-stage'
$release=Join-Path $root 'release-standalone-20261116'
$server=Join-Path $release 'server.mjs'
$adapter=Join-Path $release 'paMaterialFlow.mjs'
$config=Join-Path $private 'config.json'
$node='C:\Program Files\nodejs\node.exe'
$task='Farmplast-NJ-Telemetry'
$url='http://127.0.0.1:18220'
$expected='4B5508C7DC58F17807098C7ECA00F9BF16C961F74BFB88769537BED4FF9E6B30'
if((Get-FileHash -LiteralPath $server).Hash -ne $expected -or (Test-Path -LiteralPath $adapter)){
    throw 'Unexpected current telemetry revision'
}
if((Get-ScheduledTask -TaskName $task).State -ne 'Running'){throw 'Gateway not running'}
$cfg=Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
if($cfg.paMaterialFlowKey -or $cfg.control.mode -ne 'local'){throw 'Gateway configuration changed'}
$key=[IO.File]::ReadAllText("$stage\device.key").Trim()
if($key -cnotmatch '^[a-f0-9]{64}$'){throw 'No R8 key'}
foreach($file in @('server.mjs','paMaterialFlow.mjs')){
    & $node --check (Join-Path $stage $file)
    if($LASTEXITCODE -ne 0){throw 'Invalid staged module'}
}
$read=@{Authorization='Bearer '+$cfg.readKey}
$before=Invoke-RestMethod "$url/v1/status" -Headers $read -TimeoutSec 5
$busy='queued','delivered','downloading','flashing','rebooting','verifying'
$state='E:\SimScopeData\Supabase\deployment\volumes\functions\main\climate\data\climate-state.json'
$jobs=(Get-Content -Raw -LiteralPath $state | ConvertFrom-Json).jobs
if(@($jobs.PSObject.Properties.Value | Where-Object {$_.status -in $busy}).Count){throw 'PA firmware update active'}
$seed=Get-Content -Raw -LiteralPath $cfg.control.seedPath | ConvertFrom-Json
$auth=@{Authorization='Bearer '+$cfg.control.apiKey}
foreach($target in @(@{name='ch1_firmware_status';args=@{}},@{name='chiller_firmware_status';args=@{p_device='ESP32-CH2-PLC'}},@{name='chiller_firmware_status';args=@{p_device='ESP32-CH3-PLC'}})){
    $auth['X-Operator-ID']=if($target.name -eq 'ch1_firmware_status'){$seed.'ch1_private.operators'[0].id}else{$seed.'ch23_ota_private.operators'[0].id}
    $status=Invoke-RestMethod "$url/v1/control/rpc" -Method POST -Headers $auth -ContentType application/json -Body ($target|ConvertTo-Json -Depth 5) -TimeoutSec 10
    if(@($status.jobs|Where-Object {$_.status -in $busy}).Count){throw 'NJ firmware update active'}
}
$backup=Join-Path $private ('pa-r8-backup-'+[datetime]::UtcNow.ToString('yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backup | Out-Null
Copy-Item -LiteralPath $server,$config -Destination $backup
# Append the single new setting while preserving all existing values verbatim.
$original=[IO.File]::ReadAllText($config).TrimEnd()
if(!$original.EndsWith('}')){throw 'Expected a JSON object'}
$updated=$original.Substring(0,$original.Length-1)+',"paMaterialFlowKey":"'+$key+'"}'
if(($updated | ConvertFrom-Json).paMaterialFlowKey -cne $key){throw 'Config verification failed'}
function Stop-TelemetryGateway {
    Stop-ScheduledTask -TaskName $task
    for($i=0;$i -lt 30;$i++){
        if(!(Get-NetTCPConnection -State Listen -LocalPort 18220 -ErrorAction SilentlyContinue)){return}
        Start-Sleep -Milliseconds 300
    }
    throw 'Gateway did not stop'
}
function Start-TelemetryGateway {
    Start-ScheduledTask -TaskName $task
    for($i=0;$i -lt 60;$i++){
        try{if((Invoke-RestMethod "$url/healthz" -TimeoutSec 2).ok){return}}catch{}
        Start-Sleep -Milliseconds 500
    }
    throw 'Gateway failed health check'
}
try {
    Stop-TelemetryGateway
    Copy-Item -LiteralPath "$stage\paMaterialFlow.mjs" -Destination $adapter
    Copy-Item -LiteralPath "$stage\server.mjs" -Destination $server -Force
    [IO.File]::WriteAllText($config,$updated,[Text.UTF8Encoding]::new($false))
    Start-TelemetryGateway
    $r=Invoke-RestMethod "$url/v1/read/pa-r8" -Headers $read -TimeoutSec 4
    if($r.online -ne $false -or $null -ne $r.frame){throw 'Bad initial snapshot'}
    [pscustomobject]@{installed=$true;beforeOnline=@($before.devices | Where-Object online).Count;live=$r.online;backup=$backup} | ConvertTo-Json -Compress
} catch {
    Stop-TelemetryGateway
    Copy-Item -LiteralPath "$backup\server.mjs" -Destination $server -Force
    Copy-Item -LiteralPath "$backup\config.json" -Destination $config -Force
    if(Test-Path -LiteralPath $adapter){Move-Item -LiteralPath $adapter -Destination "$backup\failed-adapter.mjs"}
    Start-TelemetryGateway
    throw 'Gateway update rolled back'
}
