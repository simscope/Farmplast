import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const helper=fileURLToPath(new URL('./Repair-NjUnattendedSleep.ps1',import.meta.url))
const quote=value=>"'"+value.replaceAll("'","''")+"'"
function fixture(t,options={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'nj-unattended-test-'))
 t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^nj-unattended-test-/);fs.rmSync(root,{recursive:true,force:true})})
 return {root,script:`$ErrorActionPreference='Stop';$env:COMPUTERNAME='NJ-5591-TL';
$global:njPowerAc=120;$global:njPowerDc=120;$global:njPowerWrites=@();$global:njFailDc=${options.failDc?'$true':'$false'};
function powercfg.exe {
 param([Parameter(ValueFromRemainingArguments=$true)][string[]]$InputArguments)
 $global:LASTEXITCODE=0
 switch($InputArguments[0]){
 '/getactivescheme' {return 'Power Scheme GUID: 11111111-1111-1111-1111-111111111111 (Fixture)'}
 '/qh' {
  if($InputArguments.Count -ne 4 -or $InputArguments[1] -ne '11111111-1111-1111-1111-111111111111' -or $InputArguments[2] -ne '238c9fa8-0aad-41ed-83f4-97be242c8f20' -or $InputArguments[3] -ne '7bc4a2f9-d8fc-4469-b07b-33eb785aaca0'){throw 'Wrong power query scope'}
  return @('Current AC Power Setting Index: 0x'+$global:njPowerAc.ToString('X8'),'Current DC Power Setting Index: 0x'+$global:njPowerDc.ToString('X8'))
 }
 '/setacvalueindex' {
  if($InputArguments.Count -ne 5 -or $InputArguments[1] -ne '11111111-1111-1111-1111-111111111111' -or $InputArguments[2] -ne '238c9fa8-0aad-41ed-83f4-97be242c8f20' -or $InputArguments[3] -ne '7bc4a2f9-d8fc-4469-b07b-33eb785aaca0'){throw 'Changed another power setting'}
  $global:njPowerAc=[int]$InputArguments[4];$global:njPowerWrites+=,(@($InputArguments));return
 }
 '/setdcvalueindex' {
  if($InputArguments.Count -ne 5 -or $InputArguments[1] -ne '11111111-1111-1111-1111-111111111111' -or $InputArguments[2] -ne '238c9fa8-0aad-41ed-83f4-97be242c8f20' -or $InputArguments[3] -ne '7bc4a2f9-d8fc-4469-b07b-33eb785aaca0'){throw 'Changed another power setting'}
  if($global:njFailDc -and $InputArguments[4] -eq '0'){$global:njFailDc=$false;$global:LASTEXITCODE=1;return}
  $global:njPowerDc=[int]$InputArguments[4];$global:njPowerWrites+=,(@($InputArguments));return
 }
 '/setactive' {if($InputArguments.Count -ne 2 -or $InputArguments[1] -ne '11111111-1111-1111-1111-111111111111'){throw 'Activated another power scheme'};return}
 default {throw 'Unexpected power command'}
 }
}
function Set-Service {throw 'Power helper must never change a service'}
function Set-ScheduledTask {throw 'Power helper must never change a task'}
function Set-Acl {
 param($LiteralPath,$AclObject)
 if($LiteralPath -ne ${quote(root)} -or !$AclObject.AreAccessRulesProtected){throw 'Snapshot directory ACL is not isolated and protected'}
 $rules=@($AclObject.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $expected=@('S-1-5-18','S-1-5-32-544',[Security.Principal.WindowsIdentity]::GetCurrent().User.Value)|Select-Object -Unique
 if($rules.Count -ne $expected.Count){throw 'Unexpected snapshot ACL rule count'}
 foreach($rule in $rules){
  if($rule.IdentityReference.Value -notin $expected -or $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl' -or $rule.IsInherited){throw 'Snapshot ACL grants unexpected access'}
 }
}
$source=[IO.File]::ReadAllText(${quote(helper)});
$needle='$root=''C:\\ProgramData\\Farmplast\\ZktMaintenance''';
if(!$source.Contains($needle)){throw 'Power test root isolation marker is absent'}
$source=$source.Replace($needle,${quote('$root='+quote(root))});
$body=[scriptblock]::Create($source);
`}
}
function run(script){
 const result=spawnSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true})
 return {code:result.status,out:result.stdout||'',error:result.stderr||''}
}
test('read-only power plan reads just the active unattended setting and writes no snapshot or settings',t=>{
 const f=fixture(t)
 const result=run(f.script+' & $body')
 assert.equal(result.code,0,result.error)
 const data=JSON.parse(result.out.trim())
 assert.equal(data.changesApplied,false);assert.deepEqual(data.current,{acSeconds:120,dcSeconds:120})
 assert.deepEqual(fs.readdirSync(f.root),[])
})
test('apply changes only unattended AC/DC, retains one original snapshot and is idempotent',t=>{
 const f=fixture(t)
 const result=run(f.script+` & $body -Apply; $first=[IO.File]::ReadAllText(${quote(path.join(f.root,'unattended-sleep-before.json'))}); & $body -Apply;
if([IO.File]::ReadAllText(${quote(path.join(f.root,'unattended-sleep-before.json'))}) -cne $first){throw 'Original snapshot was overwritten'}
if($global:njPowerWrites.Count -ne 2 -or $global:njPowerAc -ne 0 -or $global:njPowerDc -ne 0){throw 'Power repair was not idempotent'}
`)
 assert.equal(result.code,0,result.error)
 const lines=result.out.trim().split(/\r?\n/).map(line=>JSON.parse(line))
 assert.equal(lines[0].changesApplied,true);assert.equal(lines[1].changesApplied,false)
 const original=JSON.parse(fs.readFileSync(path.join(f.root,'unattended-sleep-before.json'),'utf8'))
 assert.equal(original.acSeconds,120);assert.equal(original.dcSeconds,120)
 assert.deepEqual(fs.readdirSync(f.root),['unattended-sleep-before.json'])
})
test('a partial power command failure restores the previous AC/DC values and retains the original snapshot',t=>{
 const f=fixture(t,{failDc:true})
 const result=run(f.script+` $failed=$false;try{& $body -Apply}catch{$failed=$true};
if(!$failed -or $global:njPowerAc -ne 120 -or $global:njPowerDc -ne 120){throw 'Failed repair did not restore the original values'}
[Console]::WriteLine('ROLLBACK_VERIFIED')`)
 assert.equal(result.code,0,result.error);assert.match(result.out,/ROLLBACK_VERIFIED/)
 const original=JSON.parse(fs.readFileSync(path.join(f.root,'unattended-sleep-before.json'),'utf8'))
 assert.equal(original.acSeconds,120);assert.equal(original.dcSeconds,120)
})
