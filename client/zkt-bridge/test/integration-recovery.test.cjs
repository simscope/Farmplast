'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Worker,stateStore,config}=require('../src/core.cjs');
const {memoryAdapter,supabaseAdapter}=require('../src/adapters.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zkt-integration-journal-'));
 t.after(()=>{assert.equal(path.dirname(dir),os.tmpdir());assert.match(path.basename(dir),/^zkt-integration-journal-/);fs.rmSync(dir,{recursive:true,force:true});});
 const cfg={...config({ZKT_IP:'127.0.0.1',ZKT_PLANT_LOCATION:'NJ',ZKT_IDENTITY_DEVICE_KEY:'nj',ZKT_EXPECTED_SERIAL_NUMBER:'NJ-SERIAL'}),autoHours:[]};
 const db=memoryAdapter();
 db.rows.push({id:'command',command:'identity_disable_employee',status:'pending',payload:{operation_id:'job',device_key:'nj',plant_location:'NJ'}});
 db.claimIntegration=async()=>({id:'job',claim_token:'nonce',employee_id:'employee',action:'disable',terminal_user_id:'3',target:'NJ',disableOwnershipVerified:true});
 return {dir,cfg,db,store:stateStore(dir)};
}
test('SDK proof is durable before its database acknowledgement; recovery retries only DB and completes the original queue row',async t=>{
 const f=fixture(t);let sdkCalls=0,available=false;
 const proof={ok:true,serialNumber:'NJ-SERIAL',userId:'3',enabled:false,readBackVerified:true,state:'disabled'};
 f.db.finishIntegration=async()=>{if(!available)throw Error('Synthetic network failure');};
 const sdk=async()=>{sdkCalls++;return proof;};
 const first=new Worker({...f,sdk});
 await assert.rejects(first.wake(),/network/);
 const journal=f.store.read();
 assert.deepEqual(journal.integration.result,proof);
 assert.equal(journal.integration.acknowledged,undefined);
 assert.equal(f.db.rows[0].status,'running');
 available=true;
 const restarted=new Worker({...f,sdk});
 await restarted.wake();
 assert.equal(sdkCalls,1);
 assert.equal(f.db.rows[0].status,'done');
 assert.equal(f.store.read(),null);
 assert.equal(f.store.halted(),false);
 await first.close();await restarted.close();
});
test('a crash after acknowledgement but before terminal queue journal still finishes without SDK replay',async t=>{
 const f=fixture(t);f.db.rows[0].status='running';f.db.rows[0].picked_at='owned';
 f.store.write({id:'command',command:'identity_disable_employee',pickedAt:'owned',integration:{id:'job',claimToken:'nonce',acknowledged:true,result:{ok:true},queueResult:{ok:true,operation_id:'job'}}});
 const worker=new Worker({...f,sdk:()=>assert.fail('Acknowledged SDK action must not replay')});
 await worker.wake();
 assert.equal(f.db.rows[0].status,'done');assert.equal(f.store.halted(),false);
 await worker.close();
});
test('a lost finish RPC response is accepted only with the exact saved claim token and result',async()=>{
 const expected={ok:true,userId:'3',enabled:false,readBackVerified:true,serialNumber:'NJ-SERIAL'};
 let saved={id:'job',claim_token:'nonce',status:'succeeded',result:{serialNumber:'NJ-SERIAL',readBackVerified:true,enabled:false,userId:'3',ok:true}};
 const failure=Error('No running claim');
 const query=new Proxy({}, {get:(_target,key)=>key==='then'?resolve=>resolve({data:saved,error:null}):()=>query});
 const rpc=new Proxy({}, {get:(_target,key)=>key==='then'?resolve=>resolve({data:null,error:failure}):()=>rpc});
 const db=supabaseAdapter({rpc:()=>rpc,from:()=>query});
 assert.equal((await db.finishIntegration('job','nonce',expected,new AbortController().signal)).status,'succeeded');
 for(const change of [{claim_token:'other'},{status:'failed'},{result:{...expected,userId:'4'}}]){
  saved={id:'job',claim_token:'nonce',status:'succeeded',result:expected,...change};
  await assert.rejects(db.finishIntegration('job','nonce',expected,new AbortController().signal),/No running claim/);
 }
});
test('unverified reader unlock durably fences this worker and a restarted worker before any further SDK request',async t=>{
 const f=fixture(t);let calls=0;
 f.db.rows.push({id:'next',command:'test',status:'pending'});
 f.db.finishIntegration=async()=>{};
 const sdk=async()=>{calls++;return{ok:false,error:'Synthetic reader unlock failure',code:'SDK_DEVICE_UNLOCK_UNVERIFIED',deviceUnlockVerified:false};};
 const first=new Worker({...f,sdk});
 await first.wake();
 assert.equal(calls,1);assert.equal(f.db.rows[0].status,'error');assert.equal(f.db.rows[1].status,'pending');assert.equal(f.store.halted(),true);
 const restarted=new Worker({...f,store:stateStore(f.dir),sdk:()=>assert.fail('A reader unlock fence must survive process restart')});
 await restarted.wake();assert.equal(f.db.rows[1].status,'pending');
 await first.close();await restarted.close();
});
test('unverified recognition refresh durably fences the worker before another queued SDK request',async t=>{
 const f=fixture(t);let calls=0;
 f.db.rows.push({id:'next',command:'test',status:'pending'});f.db.finishIntegration=async()=>{};
 const worker=new Worker({...f,sdk:async()=>{calls++;return{ok:false,code:'SDK_DEVICE_REFRESH_UNVERIFIED',deviceRefreshVerified:false};}});
 await worker.wake();
 assert.equal(calls,1);assert.equal(f.db.rows[0].status,'error');assert.equal(f.db.rows[1].status,'pending');assert.equal(f.store.halted(),true);
 await worker.close();
});
test('unverified account write durably fences the worker and survives restart without another SDK request',async t=>{
 const f=fixture(t);let calls=0;
 f.db.rows.push({id:'next',command:'test',status:'pending'});f.db.finishIntegration=async()=>{};
 const worker=new Worker({...f,sdk:async()=>{calls++;return{ok:false,code:'SDK_USER_WRITE_UNVERIFIED',userWriteVerified:false};}});
 await worker.wake();
 assert.equal(calls,1);assert.equal(f.db.rows[0].status,'error');assert.equal(f.db.rows[1].status,'pending');assert.equal(f.store.halted(),true);
 const restarted=new Worker({...f,store:stateStore(f.dir),sdk:()=>assert.fail('An uncertain physical account write must never replay')});
 await restarted.wake();assert.equal(f.db.rows[1].status,'pending');
 await worker.close();await restarted.close();
});
