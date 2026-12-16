'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {powershell}=require('../src/core.cjs');
const original=fs.readFileSync(require.resolve('../src/zkt.ps1'),'utf8');
function mockScript({found=true,expected=2,ids=['1','2'],name='Owned Name',changeSerial=false,alreadyDisabled=false,unlockFalse=false,unlockThrows=false,lockFalse=false,lookupThrows=false,inventoryCountThrows=false,warmupFails=false,refreshFalse=false,refreshThrows=false,writeAckFalse=false,writeThrows=false,readbackThrows=false,readbackFalse=false,readbackWrongState=false,postWriteCacheFails=false}={}){
 const prefix=`$script:userWrites=0;$script:deviceWrites=0;$script:deviceAccountEnabled=${alreadyDisabled?'$false':'$true'};$script:cachedAccountEnabled=${alreadyDisabled?'$false':'$true'};$script:inventoryIndex=0;$script:serialReads=0;$script:cacheReady=$false;$script:cacheLoads=0
 function New-OfflineZkt {
  $z=New-Object PSObject
  $z|Add-Member ScriptMethod Connect_Net {param($ip,$port) return $true}
  $z|Add-Member ScriptMethod GetSerialNumber {param($m,$serial) $script:serialReads++;$serial.Value=$(if(${changeSerial?'$true':'$false'} -and $script:serialReads -gt 1){'WRONG'}else{'NJ-SERIAL'});return $true}
  $z|Add-Member ScriptMethod EnableDevice {param($m,$enabled) $script:deviceWrites++;if($enabled){${unlockThrows?"throw 'Synthetic unlock failure'":unlockFalse?'return $false':'return $true'}};return ${lockFalse?'$false':'$true'}}
  $z|Add-Member ScriptMethod SSR_GetUserInfo {param($m,$id,$name,$password,$privilege,$enabled) if(!$script:cacheReady){throw 'SDK user cache was not loaded'};${lookupThrows?"$name.Value='PARTIAL';$privilege.Value=99;throw 'Synthetic missing-user COM exception'":""};if($script:userWrites -gt 0){${readbackThrows?"throw 'Synthetic post-write readback failure'":readbackFalse?'return $false':''}};$name.Value='${name.replaceAll("'","''")}';$password.Value='';$privilege.Value=0;$enabled.Value=$script:cachedAccountEnabled;return ${found?'$true':'$false'}}
  $z|Add-Member ScriptMethod SSR_EnableUser {param($m,$id,$enabled) $script:userWrites++;$script:deviceAccountEnabled=${readbackWrongState?'$true':'$enabled'};${writeThrows?"throw 'Synthetic lost account write response'":writeAckFalse?'return $false':'return $true'}}
  $z|Add-Member ScriptMethod SSR_SetUserInfo {param($m,$id,$name,$password,$privilege,$enabled) $script:userWrites++;$script:deviceAccountEnabled=$enabled;return $true}
  $z|Add-Member ScriptMethod RefreshData {param($m) ${refreshThrows?"throw 'Synthetic refresh failure'":refreshFalse?'return $false':'return $true'}}
  $z|Add-Member ScriptMethod GetDeviceStatus {param($m,$type,$count) ${inventoryCountThrows?"throw 'Synthetic count COM exception'":""};$count.Value=${expected};return $true}
  $z|Add-Member ScriptMethod ReadAllUserID {param($m) $script:cacheLoads++;${warmupFails?'return $false':''};if($script:userWrites -gt 0){${postWriteCacheFails?'return $false':''}};$script:cacheReady=$true;$script:cachedAccountEnabled=$script:deviceAccountEnabled;$script:inventoryIndex=0;return $true}
  $z|Add-Member ScriptMethod SSR_GetAllUserInfo {param($m,$id,$name,$password,$privilege,$enabled) $ids=@(${ids.map(id=>"'"+id.replaceAll("'","''")+"'").join(',')});if($script:inventoryIndex -ge $ids.Count){return $false};$id.Value=$ids[$script:inventoryIndex];$script:inventoryIndex++;$name.Value='Fixture';$password.Value='';$privilege.Value=0;$enabled.Value=$true;return $true}
  $z|Add-Member ScriptMethod GetLastError {param($code) $code.Value=0}
  $z|Add-Member ScriptMethod Disconnect {}
  return $z
 }
 `;
 return prefix+original.replace('New-Object -ComObject zkemkeeper.ZKEM','New-OfflineZkt')
  .replace('[Runtime.InteropServices.Marshal]::FinalReleaseComObject($zk)','0')
  .replace('$answer | ConvertTo-Json','$answer.userWrites=$script:userWrites;$answer.deviceWrites=$script:deviceWrites;$answer.cacheLoads=$script:cacheLoads; $answer | ConvertTo-Json');
}
const request={operation:'identity_disable_employee',ip:'127.0.0.1',port:4370,machine:1,expectedSerialNumber:'NJ-SERIAL',absenceOnly:true,user:{userId:'110',enabled:false}};
test('an active NJ clock adjustment prevents SDK writes and reader pauses',async()=>{
 const scriptText=mockScript().replace('$clockLock.WaitOne(30000)','$false');
 const result=await powershell({...request,absenceOnly:false},{scriptText,timeoutMs:10000});
 assert.equal(result.ok,false);
 assert.equal(result.stage,'wait_for_clock_guard');
 assert.equal(result.userWrites,0);
 assert.equal(result.deviceWrites,0);
 assert.equal(result.cacheLoads,0);
});
test('actual PowerShell branch cannot write an unmapped existing account or pause its terminal',async()=>{
 const result=await powershell(request,{scriptText:mockScript(),timeoutMs:10000});
 assert.equal(result.ok,false);assert.match(result.error,/ownership/);
 assert.equal(result.userWrites,0);assert.equal(result.deviceWrites,0);
});
test('actual PowerShell absence needs a complete stable inventory and repeated serial, with no writes',async()=>{
 const result=await powershell(request,{scriptText:mockScript({found:false}),timeoutMs:10000});
 assert.equal(result.ok,true);assert.equal(result.state,'absent');assert.equal(result.inventoryComplete,true);
 assert.equal(result.inventoryCount,2);assert.equal(result.userWrites,0);assert.equal(result.deviceWrites,0);
 for(const options of [{found:false,expected:3},{found:false,changeSerial:true},{found:false,ids:['1','110']}]){
  const rejected=await powershell(request,{scriptText:mockScript(options),timeoutMs:10000});
  assert.equal(rejected.ok,false);assert.equal(rejected.userWrites,0);assert.equal(rejected.deviceWrites,0);
 }
});
test('actual PowerShell mapped disable preserves the account and verifies state; configured name mismatch fails before any write',async()=>{
 const mapped={...request,absenceOnly:false,user:{userId:'3',enabled:false,expectedName:'Owned Name'}};
 const result=await powershell(mapped,{scriptText:mockScript(),timeoutMs:10000});
 assert.equal(result.ok,true);assert.equal(result.state,'disabled');assert.equal(result.enabled,false);assert.equal(result.readBackVerified,true);
 assert.equal(result.userWrites,1);
 const rejected=await powershell(mapped,{scriptText:mockScript({name:'Different Person'}),timeoutMs:10000});
 assert.equal(rejected.ok,false);assert.equal(rejected.userWrites,0);assert.equal(rejected.deviceWrites,0);
});
test('actual PowerShell treats failed or lost reader unlock as an unverified outcome, including a lost lock ACK',async()=>{
 const mapped={...request,absenceOnly:false,user:{userId:'3',enabled:false,expectedName:'Owned Name'}};
 for(const options of [{unlockFalse:true},{unlockThrows:true},{lockFalse:true,unlockFalse:true}]){
  const result=await powershell(mapped,{scriptText:mockScript(options),timeoutMs:10000});
  assert.equal(result.ok,false);assert.equal(result.deviceUnlockVerified,false);
  assert.equal(result.code,'SDK_DEVICE_UNLOCK_UNVERIFIED');
  assert.equal(result.deviceWrites,2,'Every attempted reader lock requires an unlock attempt');
 }
});
test('an already-disabled owned account is verified without another user write or pausing the reader',async()=>{
 const mapped={...request,absenceOnly:false,user:{userId:'3',enabled:false,expectedName:'Owned Name'}};
 const result=await powershell(mapped,{scriptText:mockScript({alreadyDisabled:true}),timeoutMs:10000});
 assert.equal(result.ok,true);assert.equal(result.alreadyDisabled,true);assert.equal(result.readBackVerified,true);
 assert.equal(result.userWrites,0);assert.equal(result.deviceWrites,0);
});
test('a single-user COM exception is never absence proof; only complete counted inventory can confirm absence',async()=>{
 const absent=await powershell(request,{scriptText:mockScript({lookupThrows:true}),timeoutMs:10000});
 assert.equal(absent.ok,true);assert.equal(absent.state,'absent');assert.equal(absent.inventoryCount,2);
 assert.equal(absent.userWrites,0);assert.equal(absent.deviceWrites,0);
 for(const options of [{lookupThrows:true,ids:['1','110']},{lookupThrows:true,expected:3},{lookupThrows:true,inventoryCountThrows:true}]){
  const rejected=await powershell(request,{scriptText:mockScript(options),timeoutMs:10000});
  assert.equal(rejected.ok,false);assert.equal(rejected.userWrites,0);assert.equal(rejected.deviceWrites,0);
  assert.ok(['inventory_count_before','inventory_count_after'].includes(rejected.stage));
 }
});
test('identity lookup requires an initialized SDK user cache, and failed cache loading performs no mutation',async()=>{
 const mapped={...request,absenceOnly:false,user:{userId:'3',enabled:false,expectedName:'Owned Name'}};
 const loaded=await powershell(mapped,{scriptText:mockScript(),timeoutMs:10000});
 assert.equal(loaded.ok,true);assert.equal(loaded.userWrites,1);assert.ok(loaded.cacheLoads>=2,'Post-write readback must reload the SDK cache, not reuse its old enabled state');
 for(const input of [request,mapped]){
  const failed=await powershell(input,{scriptText:mockScript({warmupFails:true}),timeoutMs:10000});
  assert.equal(failed.ok,false);assert.equal(failed.stage,'warm_user_cache_before_operation');
  assert.equal(failed.userWrites,0);assert.equal(failed.deviceWrites,0);
 }
});
test('a failed recognition refresh cannot acknowledge a physically changed identity',async()=>{
 const mapped={...request,absenceOnly:false,user:{userId:'3',enabled:false,expectedName:'Owned Name'}};
 for(const options of [{refreshFalse:true},{refreshThrows:true}]){
  const result=await powershell(mapped,{scriptText:mockScript(options),timeoutMs:10000});
  assert.equal(result.ok,false);assert.equal(result.code,'SDK_DEVICE_REFRESH_UNVERIFIED');
  assert.equal(result.deviceRefreshVerified,false);assert.equal(result.deviceUnlockVerified,true);
  assert.equal(result.userWrites,1);
 }
});
test('a zero-padded physical identifier can never be acknowledged as an absent numeric identity',async()=>{
 const result=await powershell(request,{scriptText:mockScript({found:false,ids:['1','00110']}),timeoutMs:10000});
 assert.equal(result.ok,false);assert.equal(result.userWrites,0);assert.equal(result.deviceWrites,0);
 assert.match(result.error,/absence not verified/);
});
test('activation also requires a verified recognition refresh and a newly loaded enabled-state cache',async()=>{
 const activation={...request,operation:'identity_activate_employee',absenceOnly:false,user:{userId:'3',name:'Owned Name',password:'',privilege:0,enabled:true}};
 const enabled=await powershell(activation,{scriptText:mockScript({alreadyDisabled:true}),timeoutMs:10000});
 assert.equal(enabled.ok,true);assert.equal(enabled.enabled,true);assert.equal(enabled.readBackVerified,true);assert.ok(enabled.cacheLoads>=2);
 for(const options of [{alreadyDisabled:true,refreshFalse:true},{alreadyDisabled:true,refreshThrows:true}]){
  const failed=await powershell(activation,{scriptText:mockScript(options),timeoutMs:10000});
  assert.equal(failed.ok,false);assert.equal(failed.code,'SDK_DEVICE_REFRESH_UNVERIFIED');assert.equal(failed.deviceRefreshVerified,false);
 }
});
test('an attempted account write with a lost ACK, unreadable cache or mismatched readback remains an uncertain fenced outcome',async()=>{
 const mapped={...request,absenceOnly:false,user:{userId:'3',enabled:false,expectedName:'Owned Name'}};
 for(const options of [{writeAckFalse:true},{writeThrows:true},{readbackThrows:true},{readbackFalse:true},{readbackWrongState:true},{postWriteCacheFails:true}]){
  const failed=await powershell(mapped,{scriptText:mockScript(options),timeoutMs:10000});
  assert.equal(failed.ok,false);assert.equal(failed.code,'SDK_USER_WRITE_UNVERIFIED');assert.equal(failed.userWriteVerified,false);
  assert.equal(failed.userWrites,1);assert.equal(failed.deviceUnlockVerified,true);
 }
});
