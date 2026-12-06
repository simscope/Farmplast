import assert from 'node:assert/strict'
import test from 'node:test'
import {executeSyncPlan,syncPlan,validatePublishedRelease} from './auto-sync.mjs'
const current='a'.repeat(40),published='b'.repeat(40)
function fixture(fail){
 const calls=[]
 const operations={previousFingerprint:'same'}
 for(const name of ['prepareSource','begin','refreshData','updateHostedWeb','updateApplication','verify','health','commit','finalize','prune','rollback','cleanupFailed'])operations[name]=async()=>{calls.push(name);if(name===fail)throw Error('Synthetic '+name+' failure')}
 operations.probeData=async()=>{calls.push('probeData');return {fingerprint:'same'}}
 return {calls,operations}
}
test('only complete same-repository releases from the published working site can select a source commit',()=>{
 const release={schema:1,repository:'simscope/Farmplast',branch:'main',applicationCommit:published}
 assert.equal(validatePublishedRelease(release),published)
 for(const change of [{repository:'someone/other'},{branch:'preview'},{schema:0},{applicationCommit:'main'}])assert.throws(()=>validatePublishedRelease({...release,...change}))
})
test('code checks run on each tick, data is checked every 15 minutes and a new version forces a compatible fresh snapshot',()=>{
 const now=Date.parse('2026-12-06T20:00:00Z')
 assert.deepEqual(syncPlan({currentCommit:current,publishedCommit:current,lastDataCheckAt:'2026-12-06T19:59:00Z',now}),{codeChanged:false,checkData:false})
 assert.equal(syncPlan({currentCommit:current,publishedCommit:current,lastDataCheckAt:'2026-12-06T19:45:00Z',now}).checkData,true)
 assert.equal(syncPlan({currentCommit:current,publishedCommit:published,lastDataCheckAt:'2026-12-06T19:59:00Z',now}).checkData,true)
 assert.equal(syncPlan({currentCommit:current,publishedCommit:current,lastDataCheckAt:'2027-01-01T00:00:00Z',now}).checkData,true)
})
test('unchanged data does not build or create another backup, and a healthy unchanged tick still retries bounded cleanup',async()=>{
 const {calls,operations}=fixture()
 assert.equal((await executeSyncPlan({codeChanged:false,checkData:true},operations)).status,'unchanged')
 assert.deepEqual(calls,['probeData','verify','commit','finalize','prune'])
 const second=fixture()
 await executeSyncPlan({codeChanged:false,checkData:false},second.operations)
 assert.deepEqual(second.calls,['health','commit','finalize','prune'])
})
test('code update verifies the new app/database pair and commits before irreversible old-copy cleanup',async()=>{
 const {calls,operations}=fixture()
 const result=await executeSyncPlan({codeChanged:true,checkData:true},operations)
 assert.deepEqual(calls,['prepareSource','probeData','begin','refreshData','updateApplication','verify','commit','finalize','prune'])
 assert.equal(result.dataChanged,true);assert.equal(result.codeChanged,true)
})
test('a stale hosted frontend or changed public environment rebuilds it without another backup or reserve build',async()=>{
 const {calls,operations}=fixture()
 const result=await executeSyncPlan({codeChanged:false,hostedChanged:true,checkData:false},operations)
 assert.deepEqual(calls,['prepareSource','begin','updateHostedWeb','verify','commit','finalize','prune'])
 assert.equal(result.dataChanged,false);assert.equal(result.hostedChanged,true)
})
test('the shared-cloud frontend is verified before the reserve is accepted; a later reserve failure retains independent hosted acceptance',async()=>{
 const {calls,operations}=fixture('updateApplication')
 await assert.rejects(executeSyncPlan({codeChanged:true,hostedChanged:true,checkData:true},operations),/Synthetic/)
 assert.deepEqual(calls,['prepareSource','probeData','begin','refreshData','updateHostedWeb','updateApplication','rollback','cleanupFailed'])
})
test('a build or verification failure rolls back both layers and removes rejected candidates, without marking a new fingerprint accepted',async()=>{
 for(const failure of ['begin','refreshData','updateApplication','verify','commit']){
  const {calls,operations}=fixture(failure)
  await assert.rejects(executeSyncPlan({codeChanged:true,checkData:true},operations),/Synthetic/)
  assert.deepEqual(calls.slice(-2),['rollback','cleanupFailed'],failure)
  assert.ok(!calls.includes('finalize'),failure)
 }
})
test('cleanup failure preserves the accepted healthy pair and is retried without unsafe rollback',async()=>{
 for(const failure of ['finalize','prune']){
  const {calls,operations}=fixture(failure)
  await assert.rejects(executeSyncPlan({codeChanged:true,checkData:true},operations),error=>error.acceptedUpdate===true)
  assert.ok(calls.includes('commit'))
  assert.ok(!calls.includes('rollback'))
 }
})
