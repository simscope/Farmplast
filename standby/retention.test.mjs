import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {createRetentionRuntime,planRetention} from './retention.mjs'

const current='payroll_20261206190417_90a50d',old='payroll_20261202022735_6126c6',failed='payroll_20261206190000_abcdef'
async function fixture(t){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-retention-'))
 t.after(async()=>{assert.ok(path.basename(base).startsWith('farmplast-retention-'));assert.equal(path.dirname(path.resolve(base)),path.resolve(os.tmpdir()));await fs.rm(base,{recursive:true,force:true})})
 const root=path.join(base,'standby'),backups=path.join(base,'backups'),date='2026-12-06T19:04:15.840Z'
 for(const directory of ['runtime','private','releases','work','app'])await fs.mkdir(path.join(root,directory),{recursive:true})
 await fs.mkdir(path.join(root,'runtime/web'));await fs.mkdir(path.join(backups,'snapshots'),{recursive:true});await fs.mkdir(path.join(backups,'private'))
 const snapshot=path.join(backups,'snapshots','manual-2026-12-06T19-03-18-323Z'),older=path.join(backups,'snapshots','2026-W49')
 for(const directory of [snapshot,older,path.join(root,'releases',current),path.join(root,'releases',old),path.join(root,'releases',failed)])await fs.mkdir(directory)
 const bytes=Buffer.from('verified-current-archive'),hash=crypto.createHash('sha256').update(bytes).digest('hex')
 await fs.writeFile(path.join(snapshot,'payroll.tar.enc'),bytes)
 const write=(file,value)=>fs.writeFile(file,JSON.stringify(value))
 await write(path.join(snapshot,'manifest.json'),{status:'verified',encryptedSha256:hash,createdAt:date})
 await write(path.join(older,'manifest.json'),{status:'verified',encryptedSha256:'old',createdAt:'2026-11-30T07:00:00Z'})
 const release=path.join(root,'releases',current),state={mode:'standby',ready:true,generation:current,release,snapshotAt:date,snapshotHash:hash,snapshotDirectory:snapshot}
 const acceptance={...state,applicationCommit:'commit-current',businessRowsUnchanged:true,checkSequenceUnchanged:true,databaseAllocatorFenced:true,sequence:{value:'12775',called:true}}
 await write(path.join(root,'runtime/status.json'),state);await write(path.join(root,'private/current-generation.json'),state)
 await write(path.join(root,'runtime/acceptance-current-readonly.json'),acceptance)
 await write(path.join(root,'runtime/public-build.json'),{applicationCommit:'commit-current'});await write(path.join(root,'config.json'),{mode:'standby'})
 await write(path.join(root,'private/compose.json'),{services:Object.fromEntries([['auth','GOTRUE_DB_DATABASE_URL'],['rest','PGRST_DB_URI'],['storage','DATABASE_URL']].map(([service,key])=>[service,{environment:{[key]:'postgresql://local:unused@db:5432/'+current}}]))})
 await fs.writeFile(path.join(root,'private/key.json'),'must remain');await fs.writeFile(path.join(root,'app/current.js'),'must remain')
 const work=path.join(root,'work','refresh-11111111-1111-4111-8111-111111111111'),partial=path.join(backups,'snapshots','.partial-22222222-2222-4222-8222-222222222222')
 await fs.mkdir(work);await fs.mkdir(partial)
 await write(path.join(work,'candidate.json'),{generation:failed,release:path.join(root,'releases',failed),work})
 const databases=[{name:current,sessions:4,mode:'standby'},{name:old,sessions:0,mode:'standby'},{name:failed,sessions:0,mode:null}],drops=[]
 const query=async(db,sql)=>{
  if(sql.includes('pg_database d'))return JSON.stringify(databases)
  if(sql.includes('last_value'))return JSON.stringify(acceptance.sequence)
  if(sql.includes('to_regclass'))return databases.find(item=>item.name===db)?.mode===null?'f':'t'
  if(sql.startsWith('select mode'))return databases.find(item=>item.name===db).mode
  if(sql.startsWith('DROP DATABASE ')){assert.equal(db,'payroll_base');assert.doesNotMatch(sql,/FORCE/);const name=sql.match(/"([^"]+)"/)[1];assert.notEqual(name,current);drops.push(name);databases.splice(databases.findIndex(item=>item.name===name),1);return ''}
  throw Error('Unexpected SQL in test')
 }
 return {root,backups,snapshot,older,state,acceptance,databases,drops,work,partial,write,prune:createRetentionRuntime({root,backups,query,cluster:async()=>{}})}
}

test('keep-one retention removes only managed old/failed data generations after verified current, preserving keys/current app/database/archive',async t=>{
 const f=await fixture(t),dry=await f.prune()
 assert.equal(dry.status,'dry-run');assert.equal(f.drops.length,0)
 assert.ok(await fs.stat(f.older))
 const done=await f.prune({execute:true})
 assert.equal(done.status,'completed');assert.deepEqual(f.drops,[old,failed])
 assert.deepEqual((await fs.readdir(path.join(f.backups,'snapshots'))),[path.basename(f.snapshot)])
 assert.deepEqual((await fs.readdir(path.join(f.root,'releases'))),[current])
 assert.deepEqual((await fs.readdir(path.join(f.root,'work'))),[])
 assert.equal(await fs.readFile(path.join(f.root,'private/key.json'),'utf8'),'must remain')
 assert.ok(await fs.stat(path.join(f.root,'runtime/web')));assert.ok(await fs.stat(path.join(f.root,'app/current.js')))
 assert.equal(f.databases[0].name,current)
 assert.equal((await f.prune({execute:true})).droppedDatabases.length,0,'Repeated retention is idempotent')
})

test('failed verification, active databases, live sessions and active update locks refuse pruning before any deletion',async t=>{
 const f=await fixture(t)
 const assertUntouched=async()=>{assert.equal(f.drops.length,0);assert.ok(await fs.stat(f.older));assert.ok(await fs.stat(path.join(f.root,'releases',old)))}
 await f.write(path.join(f.root,'runtime/acceptance-current-readonly.json'),{...f.acceptance,businessRowsUnchanged:false})
 await assert.rejects(f.prune({execute:true}),/fully verified/);await assertUntouched()
 await f.write(path.join(f.root,'runtime/acceptance-current-readonly.json'),f.acceptance)
 f.databases[1].mode='active';await assert.rejects(f.prune({execute:true}),/another Payroll database is active/);await assertUntouched()
 f.databases[1].mode='standby';f.databases[1].sessions=1
 await assert.rejects(f.prune({execute:true}),/still has connections/);await assertUntouched()
 f.databases[1].sessions=0
 await fs.writeFile(path.join(f.root,'private/refresh.lock'),'in progress')
 await assert.rejects(f.prune({execute:true}),/holds a lock/);await assertUntouched()
})

test('a reparse point inside a deletion target can never escape to another directory',async t=>{
 const f=await fixture(t),outside=path.join(f.root,'app'),link=path.join(f.root,'releases',old,'unsafe-link')
 await fs.symlink(outside,link,process.platform==='win32'?'junction':'dir')
 await assert.rejects(f.prune({execute:true}),/reparse point/)
 assert.equal(await fs.readFile(path.join(outside,'current.js'),'utf8'),'must remain')
 assert.ok(await fs.stat(f.snapshot));assert.ok(await fs.stat(path.join(f.root,'releases',current)))
})

test('planner refuses an ambiguous current archive and unknown unfenced database rather than guessing',()=>{
 const root=path.resolve('standby'),backups=path.resolve('backups'),snapshot=path.join(backups,'snapshots','2026-W49')
 const state={mode:'standby',ready:true,generation:current,release:path.join(root,'releases',current),snapshotHash:'hash',snapshotAt:'date'}
 const data={root,backups,state,current:state,acceptance:{...state,applicationCommit:'app',businessRowsUnchanged:true,checkSequenceUnchanged:true,databaseAllocatorFenced:true},applicationCommit:'app',databases:[{name:current,mode:'standby',sessions:1}],snapshots:[{path:snapshot,manifest:{status:'verified',encryptedSha256:'hash',createdAt:'date'}}],releases:[],work:[],partials:[]}
 assert.doesNotThrow(()=>planRetention(data))
 assert.throws(()=>planRetention({...data,snapshots:[...data.snapshots,{...data.snapshots[0],path:path.join(backups,'snapshots','2026-W48')}]}),/uniquely/)
 assert.throws(()=>planRetention({...data,databases:[...data.databases,{name:old,mode:null,sessions:0}]}),/unknown unfenced/)
})
