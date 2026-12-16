import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const install=fileURLToPath(new URL('./Install-NjRoundTheClock.ps1',import.meta.url))
function simulate(mode){
 const script=String.raw`
$ErrorActionPreference='Stop'
$env:COMPUTERNAME='NJ-5591-TL'
$mode='${mode}'
$global:legacy=[pscustomobject]@{Application='C:\Program Files (x86)\ZKTBridge\zkt-bridge.exe'; AppEnvironmentExtra=@('UNRELATED=keep')}
if($mode -eq 'empty'){ $global:legacy.AppEnvironmentExtra=$null }
$global:common=[pscustomobject]@{Application='C:\Program Files (x86)\ZKTBridge\attendance\zkt-attendance-final.exe';AppParameters='--live --common-attendance';AppEnvironmentExtra=@('ZKT_V2_ALLOW_LIVE=true')}
$global:tasks=@{'ZKTBridge Start 7AM'=$true;'ZKTBridge Stop 9PM'=$true;'Farmplast ZKT NJ Auto DST'=$true}
$global:swaps=0
$global:taskWrites=0
function Get-Acl {param($LiteralPath);return @{AreAccessRulesProtected=$true}}
function Get-ItemProperty {param($LiteralPath);if($LiteralPath -match 'ZKTAttendance'){return $global:common};return $global:legacy}
function New-ItemProperty {param($LiteralPath,$Name,$PropertyType,$Value,[switch]$Force);if($Name -ne 'AppEnvironmentExtra' -or $PropertyType -ne 'MultiString'){throw 'Unexpected registry property'};$global:legacy.AppEnvironmentExtra=$Value}
function Remove-ItemProperty {param($LiteralPath,$Name);$global:legacy.AppEnvironmentExtra=$null}
function Get-CimInstance {param($ClassName,$Filter);if($ClassName -eq 'Win32_Service'){return @{StartMode='Auto'}}}
function Test-Path {param($LiteralPath);return ($mode -eq 'journal' -and $LiteralPath -match 'journal')}
function Get-Content {param($LiteralPath);'ZKT_BRIDGE_ACTIVE_START_HOUR=8';'ZKT_BRIDGE_ACTIVE_END_HOUR=21';'POLL_INTERVAL_MS=300000';'ZKT_REALTIME_WAKE_ENABLED=true';if($LiteralPath -match 'attendance'){'ZKT_AUTO_PULL_HOURS=8,20'}else{'ZKT_AUTO_PULL_HOURS=-1'}}
function Get-FileHash {
 param($LiteralPath,$Algorithm)
 if($LiteralPath -eq $global:legacy.Application){return @{Hash=$legacyHash}}
 if($LiteralPath -eq $global:common.Application){return @{Hash=$(if($global:swaps%2){$newHash}else{$oldHash})}}
 if($LiteralPath -match 'before'){return @{Hash=$oldHash}}
 return @{Hash=$newHash}
}
function Get-ScheduledTask {param($TaskName);return @{Settings=@{Enabled=$global:tasks[$TaskName]};State='Ready'}}
function Enable-ScheduledTask {param($TaskName);$global:tasks[$TaskName]=$true;$global:taskWrites++}
function Disable-ScheduledTask {param($TaskName);$global:tasks[$TaskName]=$false;$global:taskWrites++}
function Get-Service {param($Name);return @{Status=$(if($mode -eq 'running'){'Running'}else{'Stopped'})}}
function New-Item {param($ItemType,$Path,[switch]$Force)}
function Invoke-FakeSwap {
 if($global:tasks.Values -contains $true){throw 'Task still active during swap'}
 $global:swaps++
}
$source=[IO.File]::ReadAllText('${install.replaceAll("'","''")}')
$source=$source.Replace('[TimeZoneInfo]::Local.Id',"'Eastern Standard Time'")
$source=$source -replace '\[IO.File\]::Replace\([^)]+\)','Invoke-FakeSwap'
$source=$source.Replace('& $target --self-test | Out-Null','$LASTEXITCODE=[int]($mode -eq "selftest")')
if($source -match '\[IO.File\]|& \$target|Start-Service|Stop-Service'){throw 'Mock replacement failed'}
$worker=[scriptblock]::Create($source)
$failure=''
try{
 if($mode -eq 'plan'){& $worker}
 else{
  & $worker -Apply | Out-Null
  if($mode -in @('restore','empty')){& $worker -Rollback | Out-Null}
 }
}catch{$failure=$_.Exception.Message}
@{failure=$failure;tasks=$global:tasks;writes=$global:taskWrites;swaps=$global:swaps;extra=$global:legacy.AppEnvironmentExtra}|ConvertTo-Json -Compress
`
 const run=spawnSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true})
 assert.equal(run.status,0,run.stderr)
 return JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1))
}
const tasks={'ZKTBridge Start 7AM':true,'ZKTBridge Stop 9PM':true,'Farmplast ZKT NJ Auto DST':true}
test('NJ switch plan and safety checks leave the host untouched',()=>{
 for(const [mode,expected] of [['plan',/^$/],['journal',/journal/],['running',/Stop idle service/]]){
  const result=simulate(mode)
  assert.match(result.failure,expected)
  assert.equal(result.swaps,0)
  assert.equal(result.writes,0)
  assert.deepEqual(result.extra,['UNRELATED=keep'])
 }
})
test('NJ apply preserves unrelated configuration and keeps only the stop task disabled',()=>{
 const result=simulate('apply')
 assert.equal(result.failure,'')
 assert.equal(result.swaps,1)
 assert.deepEqual(result.tasks,{...tasks,'ZKTBridge Stop 9PM':false})
 assert.deepEqual(result.extra,['UNRELATED=keep','ZKT_BRIDGE_ACTIVE_START_HOUR=0','ZKT_BRIDGE_ACTIVE_END_HOUR=24'])
})
test('NJ explicit rollback and failed self-test both restore the original workers and tasks',()=>{
 for(const [mode,expected] of [['restore',/^$/],['selftest',/self-test failed/]]){
  const result=simulate(mode)
  assert.match(result.failure,expected)
  assert.equal(result.swaps,2)
  assert.deepEqual(result.tasks,tasks)
  assert.deepEqual(result.extra,['UNRELATED=keep'])
 }
})
test('rollback removes added NSSM settings from a previously empty registry',()=>{
 const result=simulate('empty')
 assert.equal(result.failure,'')
 assert.equal(result.swaps,2)
 assert.deepEqual(result.tasks,tasks)
 assert.equal(result.extra,null)
})
