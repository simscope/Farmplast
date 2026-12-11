import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const schedule=fileURLToPath(new URL('./Run-NjBridgeSchedule.ps1',import.meta.url))
const repair=fileURLToPath(new URL('./Repair-NjBridgeStartup.ps1',import.meta.url))
const quote=value=>"'"+value.replaceAll("'","''")+"'"
function run(script){
 const value=spawnSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true})
 return {code:value.status,out:value.stdout||'',error:value.stderr||''}
}
const fixture=(hour,state)=>`$ErrorActionPreference='Stop';$env:COMPUTERNAME='NJ-5591-TL';
$global:zktFixtureStates=@{ZKTBridge=${quote(state)};ZKTAttendance=${quote(state)}};
function Get-Date { [datetime]${quote('2026-12-11T'+String(hour).padStart(2,'0')+':00:00')} }
function Get-Service {param($Name);$s=[pscustomobject]@{Name=$Name;Status=$global:zktFixtureStates[$Name]};$s|Add-Member ScriptMethod WaitForStatus {param($status,$timeout);if($global:zktFixtureStates[$this.Name] -ne [string]$status){throw 'Fake state did not reach expected status'}};return $s}
function Start-Service {param($Name);$global:zktFixtureStates[$Name]='Running';[Console]::WriteLine('START='+$Name)}
function Stop-Service {param($Name);$global:zktFixtureStates[$Name]='Stopped';[Console]::WriteLine('STOP='+$Name)}
`
test('daily start is idempotent and starts each stopped worker once',()=>{
 const already=run(fixture(7,'Running')+`& ${quote(schedule)} -Action Start`)
 assert.equal(already.code,0,already.error);assert.equal(already.out.trim(),'')
 const stopped=run(fixture(7,'Stopped')+`& ${quote(schedule)} -Action Start`)
 assert.equal(stopped.code,0,stopped.error)
 assert.deepEqual(stopped.out.trim().split(/\r?\n/),['START=ZKTBridge','START=ZKTAttendance'])
})
test('a delayed stop never stops daytime workers, but night stop is ordered and idempotent',()=>{
 const day=run(fixture(11,'Running')+`& ${quote(schedule)} -Action Stop`)
 assert.equal(day.code,0,day.error);assert.equal(day.out.trim(),'')
 const night=run(fixture(21,'Running')+`& ${quote(schedule)} -Action Stop`)
 assert.equal(night.code,0,night.error)
 assert.deepEqual(night.out.trim().split(/\r?\n/),['STOP=ZKTAttendance','STOP=ZKTBridge'])
 const stopped=run(fixture(21,'Stopped')+`& ${quote(schedule)} -Action Stop`)
 assert.equal(stopped.code,0,stopped.error);assert.equal(stopped.out.trim(),'')
})
test('startup repair refuses the wrong machine before service or registry actions',()=>{
 const result=run(`$env:COMPUTERNAME='NOT-NJ';& ${quote(repair)} -Apply`)
 assert.notEqual(result.code,0);assert.match(result.error,/Unexpected bridge computer/)
})
test('default repair performs preflight and emits a plan without applying changes',()=>{
 const script=`$ErrorActionPreference='Stop';$env:COMPUTERNAME='NJ-5591-TL';
function Get-CimInstance {param($ClassName,$Filter);return [pscustomobject]@{Name='mock';StartMode='Manual'}}
function Get-ItemProperty {param($LiteralPath);$app=if($LiteralPath -match 'ZKTAttendance'){'C:\\Program Files (x86)\\ZKTBridge\\attendance\\zkt-attendance-final.exe'}else{'C:\\Program Files (x86)\\ZKTBridge\\zkt-bridge.exe'};return [pscustomobject]@{Application=$app}}
function Get-ScheduledTask {param($TaskName);return [pscustomobject]@{TaskName=$TaskName}}
function Set-Service {throw 'A read-only plan changed a service'}
function New-Item {throw 'A read-only plan wrote a file'}
& ${quote(repair)}`
 const result=run(script)
 assert.equal(result.code,0,result.error);assert.equal(JSON.parse(result.out.trim()).changesApplied,false)
})
