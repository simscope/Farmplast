import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {runAutoSyncBootstrap} from './auto-sync-bootstrap.mjs'

const core=[['backup','monthly-payroll.mjs'],['standby','refresh-standby.mjs'],['standby','runtime-utils.mjs'],['standby','verify-release-readonly.mjs'],['standby','retention.mjs'],['standby','update-application.mjs'],['standby','auto-sync.mjs']]
async function fixture(t,{journal=true,committed=false,active=false}={}){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-bootstrap-'))
 t.after(async()=>{assert.equal(path.dirname(path.resolve(base)),path.resolve(os.tmpdir()));assert.ok(path.basename(base).startsWith('farmplast-bootstrap-'));await fs.rm(base,{recursive:true,force:true})})
 const root=path.join(base,'standby'),backups=path.join(base,'backups'),recovery=path.join(root,'private','auto-sync','recovery')
 for(const directory of [recovery,path.join(root,'scripts'),path.join(root,'runtime','web'),path.join(backups,'scripts')])await fs.mkdir(directory,{recursive:true})
 const write=(file,value)=>fs.writeFile(file,JSON.stringify(value))
 await write(path.join(root,'config.json'),{project:'eeobivvwjzakbweluwtm',clusterName:'farmplast-payroll-standby',mode:active?'active':'standby'})
 await write(path.join(root,'runtime','status.json'),{mode:active?'active':'standby',ready:false})
 const key=path.join(root,'private','credentials.json'),report=path.join(root,'runtime','acceptance-current-readonly.json'),live=path.join(root,'runtime','web','index.html')
 await fs.writeFile(key,'private key must remain');await fs.writeFile(report,'accepted report must remain');await fs.writeFile(live,'accepted live app must remain')
 const entries=[]
 for(const [kind,name]of core){
  const target=path.join(kind==='backup'?backups:root,'scripts',name),saved=path.join(recovery,kind+'-'+name)
  const previous=name==='auto-sync.mjs'?"import {version} from './runtime-utils.mjs'; export async function runAutoSync(options){return {status:'previous-controller',version,forceData:options.forceData}}"
   :name==='runtime-utils.mjs'?"export const version='previous-runtime'":"export const version='previous-core'"
  await fs.writeFile(saved,previous)
  await fs.writeFile(target,name==='auto-sync.mjs'||name==='runtime-utils.mjs'?'export const BROKEN = ;':"export const version='uncommitted-core'")
  entries.push({target,saved,existed:true})
 }
 const journalFile=path.join(root,'private','auto-sync-journal.json')
 const value={phase:committed?'committed':'updating-application',commit:'a'.repeat(40),status:{mode:'standby'},coreFiles:entries}
 if(journal)await write(journalFile,value)
 return {root,backups,recovery,entries,journalFile,value,key,report,live,write,controller:path.join(root,'scripts','auto-sync.mjs'),options:{root,backups,dependencies:{isProcessAlive:()=>false}}}
}
async function unchangedProtected(f){
 assert.equal(await fs.readFile(f.key,'utf8'),'private key must remain')
 assert.equal(await fs.readFile(f.report,'utf8'),'accepted report must remain')
 assert.equal(await fs.readFile(f.live,'utf8'),'accepted live app must remain')
 await assert.rejects(fs.access(path.join(f.root,'private','auto-sync-bootstrap.lock')),error=>error.code==='ENOENT')
}

test('a crashed bad controller and runtime are restored before the first import; journal stays for app/database recovery',async t=>{
 const f=await fixture(t)
 const result=await runAutoSyncBootstrap({...f.options,forceData:true})
 assert.deepEqual(result,{status:'previous-controller',version:'previous-runtime',forceData:true,bootstrapCoreRestored:true})
 assert.deepEqual(JSON.parse(await fs.readFile(f.journalFile,'utf8')),f.value,'Bootstrap must leave DB/app rollback to the recovered controller')
 for(const entry of f.entries)assert.equal(await fs.readFile(entry.target,'utf8'),await fs.readFile(entry.saved,'utf8'))
 await unchangedProtected(f)
})
test('active MSI is protected: no script restoration, import, lock or report changes',async t=>{
 const f=await fixture(t,{active:true})
 const result=await runAutoSyncBootstrap({...f.options,dependencies:{loadController:()=>assert.fail('Active MSI must not import the controller')}})
 assert.equal(result.status,'skipped_active')
 assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/)
 await unchangedProtected(f)
})
test('committed journal never restores an old core, even when the current controller cannot import',async t=>{
 const f=await fixture(t,{committed:true})
 await assert.rejects(runAutoSyncBootstrap(f.options),/no uncommitted recovery/)
 assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/)
 assert.equal(JSON.parse(await fs.readFile(f.journalFile,'utf8')).phase,'committed')
 await unchangedProtected(f)
})
test('a working committed controller owns finalization; bootstrap does not use old backups',async t=>{
 const f=await fixture(t,{committed:true})
 await fs.writeFile(f.controller,"export async function runAutoSync(){return {status:'accepted-controller'}}")
 const result=await runAutoSyncBootstrap(f.options)
 assert.deepEqual(result,{status:'accepted-controller',bootstrapCoreRestored:false})
 assert.match(await fs.readFile(f.entries[2].target,'utf8'),/BROKEN/,'Unused old runtime must not be silently restored after commit')
 await unchangedProtected(f)
})
test('without a recovery journal, import failure fails closed while retaining live app and acceptance',async t=>{
 const f=await fixture(t,{journal:false})
 await assert.rejects(runAutoSyncBootstrap(f.options),/no uncommitted recovery/)
 assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/)
 await unchangedProtected(f)
})
test('a transient current import failure can retry only an uncommitted validated core backup',async t=>{
 const f=await fixture(t);let imports=0
 const result=await runAutoSyncBootstrap({...f.options,dependencies:{isProcessAlive:()=>false,loadController:async file=>{
  if(++imports===1)throw SyntaxError('Synthetic import failure')
  return import(pathToFileURL(file).href+'?retry=1')
 }}})
 assert.equal(imports,2);assert.equal(result.status,'previous-controller');await unchangedProtected(f)
})
test('controller runtime failure is never treated as an import failure or rerun',async t=>{
 const f=await fixture(t);let runs=0,imports=0
 await assert.rejects(runAutoSyncBootstrap({...f.options,dependencies:{isProcessAlive:()=>false,loadController:async()=>{
  imports++;return {runAutoSync:async()=>{runs++;throw Error('Operational update failed')}}
 }}}),/Operational update failed/)
 assert.equal(imports,1);assert.equal(runs,1);await unchangedProtected(f)
})
test('an existing live controller prevents restoration and duplicate execution',async t=>{
 const f=await fixture(t)
 await f.write(path.join(f.root,'private','auto-sync.lock'),{pid:12345})
 const result=await runAutoSyncBootstrap({...f.options,dependencies:{isProcessAlive:()=>true,loadController:()=>assert.fail('Other controller is running')}})
 assert.equal(result.status,'already_running');assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/);await unchangedProtected(f)
})
test('activation during a core copy stops before replacing the target and preserves the accepted app',async t=>{
 const f=await fixture(t)
 const io={...fs,async copyFile(source,target){
  await fs.copyFile(source,target)
  await f.write(path.join(f.root,'config.json'),{project:'eeobivvwjzakbweluwtm',clusterName:'farmplast-payroll-standby',mode:'active'})
 }}
 await assert.rejects(runAutoSyncBootstrap({...f.options,dependencies:{io,isProcessAlive:()=>false}}),/became active/)
 assert.match(await fs.readFile(f.entries[0].target,'utf8'),/uncommitted-core/)
 assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/)
 await unchangedProtected(f)
})
for(const scenario of ['target','source','duplicate','missing-source'])test(`invalid ${scenario} recovery validates the entire plan before touching any core`,async t=>{
 const f=await fixture(t)
 if(scenario==='target')f.value.coreFiles.at(-1).target=f.key
 if(scenario==='source')f.value.coreFiles.at(-1).saved=f.key
 if(scenario==='duplicate')f.value.coreFiles[6]=f.value.coreFiles[0]
 if(scenario==='missing-source')await fs.unlink(f.entries.at(-1).saved)
 await f.write(f.journalFile,f.value)
 await assert.rejects(runAutoSyncBootstrap(f.options))
 assert.match(await fs.readFile(f.entries[0].target,'utf8'),/uncommitted-core/,'Do not partially restore before validating the final entry')
 await unchangedProtected(f)
})
test('a recovery directory reparse point cannot redirect bootstrap into keys or another tree',async t=>{
 const f=await fixture(t),outside=path.join(path.dirname(f.root),'outside')
 await fs.mkdir(outside);await fs.rm(f.recovery,{recursive:true});await fs.symlink(outside,f.recovery,process.platform==='win32'?'junction':'dir')
 await assert.rejects(runAutoSyncBootstrap(f.options),/reparse point/)
 assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/);await unchangedProtected(f)
})
test('eight-file recovery removes a newly introduced hosted updater while retaining the previous seven-file controller',async t=>{
 const f=await fixture(t)
 const target=path.join(f.root,'scripts','update-hosted-web.mjs')
 await fs.writeFile(target,'export const BROKEN = ;')
 f.value.phase='updating-hosted-web'
 f.value.coreFiles.push({target,saved:path.join(f.recovery,'standby-update-hosted-web.mjs'),existed:false})
 await f.write(f.journalFile,f.value)
 const result=await runAutoSyncBootstrap(f.options)
 assert.equal(result.status,'previous-controller')
 await assert.rejects(fs.access(target),error=>error.code==='ENOENT')
 const recoveredJournal=JSON.parse(await fs.readFile(f.journalFile,'utf8'))
 assert.equal(recoveredJournal.phase,'updating-application')
 assert.deepEqual(recoveredJournal.coreFiles,f.entries.slice(0,7),'Restored seven-file controller can validate and finish its own database rollback')
 await unchangedProtected(f)
})
test('a seven-file plan cannot replace an old core member with the optional hosted updater',async t=>{
 const f=await fixture(t)
 f.value.coreFiles[0]={target:path.join(f.root,'scripts','update-hosted-web.mjs'),saved:path.join(f.recovery,'standby-update-hosted-web.mjs'),existed:false}
 await f.write(f.journalFile,f.value)
 await assert.rejects(runAutoSyncBootstrap(f.options),/Incomplete previous-generation/)
 assert.match(await fs.readFile(f.controller,'utf8'),/BROKEN/)
 await unchangedProtected(f)
})
