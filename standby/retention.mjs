import fs from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {Writable} from 'node:stream'
import {ROOT,BACKUPS,sql,ident,assertCluster} from './runtime-utils.mjs'

const generationPattern=/^payroll_[0-9]{14}_[0-9a-f]{6}$/
const snapshotPattern=/^(?:[0-9]{4}-(?:W[0-9]{2}|[0-9]{2})|manual-[0-9TZ-]+)$/
const workPattern=/^refresh-[0-9a-f-]{36}$/
const partialPattern=/^\.partial-[0-9a-f-]{36}$/
const requireSafe=(condition,message)=>{if(!condition)throw Error(message)}

// Pure planner: execution rechecks all protection markers before each action.
export function planRetention({root,backups,state,current,acceptance,applicationCommit,databases,snapshots,releases,work,partials,candidateNames=[]}){
 requireSafe(state.mode==='standby'&&state.ready===true&&!state.refreshing,'Retention requires a ready standby; active/refreshing is protected')
 requireSafe(generationPattern.test(state.generation)&&current.generation===state.generation&&current.release===state.release&&current.snapshotHash===state.snapshotHash,'Standby current/status markers disagree')
 requireSafe(acceptance.generation===state.generation&&acceptance.mode==='standby'&&acceptance.snapshotAt===state.snapshotAt&&(!acceptance.snapshotHash||acceptance.snapshotHash===state.snapshotHash)&&acceptance.applicationCommit===applicationCommit&&acceptance.businessRowsUnchanged===true&&acceptance.checkSequenceUnchanged===true&&acceptance.databaseAllocatorFenced===true,'Only a fully verified current data/application generation may authorize retention')
 const currentRelease=path.resolve(state.release)
 requireSafe(currentRelease===path.resolve(root,'releases',state.generation),'Unexpected protected photo release path')
 const matches=snapshots.filter(item=>item.manifest?.status==='verified'&&item.manifest.encryptedSha256===state.snapshotHash&&item.manifest.createdAt===state.snapshotAt)
 const protectedSnapshot=state.snapshotDirectory?matches.find(item=>path.resolve(item.path)===path.resolve(state.snapshotDirectory)):matches.length===1?matches[0]:null
 requireSafe(protectedSnapshot,'Current verified encrypted snapshot could not be identified uniquely')
 requireSafe(path.dirname(path.resolve(protectedSnapshot.path))===path.resolve(backups,'snapshots'),'Protected snapshot is outside the backup directory')
 const currentDb=databases.find(item=>item.name===state.generation)
 requireSafe(currentDb?.mode==='standby','Current database is not confirmed standby')
 const drop=[]
 for(const database of databases){
  if(!generationPattern.test(database.name)||database.name===state.generation)continue
  requireSafe(database.mode!=='active','Refuse retention while another Payroll database is active')
  requireSafe(database.sessions===0,'A previous Payroll generation still has connections; retry later without FORCE')
  requireSafe(database.mode==='standby'||(database.mode===null&&candidateNames.includes(database.name)),'An unknown unfenced database requires review')
  drop.push(database.name)
 }
 return {generation:state.generation,snapshotHash:state.snapshotHash,applicationCommit,
  keep:{database:state.generation,release:currentRelease,snapshot:path.resolve(protectedSnapshot.path)},dropDatabases:drop,
  removePaths:[
   ...snapshots.filter(item=>snapshotPattern.test(path.basename(item.path))&&path.resolve(item.path)!==path.resolve(protectedSnapshot.path)).map(item=>item.path),
   ...releases.filter(item=>generationPattern.test(path.basename(item))&&path.resolve(item)!==currentRelease),
   ...work.filter(item=>workPattern.test(path.basename(item))),...partials.filter(item=>partialPattern.test(path.basename(item))),
  ]}
}

export function createRetentionRuntime({root=ROOT,backups=BACKUPS,io=fs,query=sql,cluster=assertCluster,hashFile}={}){
 const read=async file=>JSON.parse((await io.readFile(file,'utf8')).replace(/^\uFEFF/,''))
 const exists=async file=>{try{await io.lstat(file);return true}catch(error){if(error.code==='ENOENT')return false;throw error}}
 const directories=async directory=>(await io.readdir(directory,{withFileTypes:true})).filter(item=>item.isDirectory()).map(item=>path.join(directory,item.name))
 const hash=hashFile|| (async file=>{const value=crypto.createHash('sha256');await pipeline(createReadStream(file),new Writable({write(chunk,_,done){value.update(chunk);done()}}));return value.digest('hex')})
 async function bounded(target){
  const absolute=path.resolve(target)
  const allowed=[path.resolve(root,'releases'),path.resolve(root,'work'),path.resolve(backups,'snapshots')]
  const parent=allowed.find(base=>path.dirname(absolute)===base)
  requireSafe(parent,'Retention path is not a direct child of an approved data directory')
  let ancestor=absolute
  while(true){
   requireSafe(!(await io.lstat(ancestor)).isSymbolicLink(),'Retention refuses reparse points')
   if(ancestor===path.parse(ancestor).root)break
   ancestor=path.dirname(ancestor)
  }
  const walk=async directory=>{for(const item of await io.readdir(directory,{withFileTypes:true})){const full=path.join(directory,item.name),stat=await io.lstat(full);requireSafe(!stat.isSymbolicLink(),'Retention refuses a reparse point inside its target');if(stat.isDirectory())await walk(full)}}
  await walk(absolute)
  return absolute
 }
 async function capture(){
  await cluster()
  const [state,current,acceptance,build,config,compose]=await Promise.all([
   read(path.join(root,'runtime/status.json')),read(path.join(root,'private/current-generation.json')),read(path.join(root,'runtime/acceptance-current-readonly.json')),
   read(path.join(root,'runtime/public-build.json')),read(path.join(root,'config.json')),read(path.join(root,'private/compose.json'))])
  requireSafe(config.mode==='standby','Retention must never prune an active primary')
  for(const lock of [path.join(root,'private/refresh.lock'),path.join(backups,'private/backup.lock'),path.join(root,'private/application-update.lock')])requireSafe(!await exists(lock),'Another data/application update holds a lock')
  for(const [service,key] of [['auth','GOTRUE_DB_DATABASE_URL'],['rest','PGRST_DB_URI'],['storage','DATABASE_URL']])requireSafe(new URL(compose.services[service].environment[key]).pathname.slice(1)===state.generation,'Running services disagree with current generation')
  const sequence=JSON.parse((await query(state.generation,"select jsonb_build_object('value',last_value::text,'called',is_called) from public.payroll_checks_check_number_seq;")).trim())
  requireSafe(String(sequence.value)===String(acceptance.sequence.value)&&sequence.called===acceptance.sequence.called,'Current sequence changed after acceptance')
  const snapshotDirs=(await directories(path.join(backups,'snapshots'))).filter(item=>snapshotPattern.test(path.basename(item)))
  const snapshots=[]
  for(const directory of snapshotDirs){let manifest=null;try{manifest=await read(path.join(directory,'manifest.json'))}catch{}snapshots.push({path:directory,manifest})}
  const work=await directories(path.join(root,'work')),candidateNames=[]
  for(const directory of work.filter(item=>workPattern.test(path.basename(item)))){
   try{const candidate=await read(path.join(directory,'candidate.json'));if(generationPattern.test(candidate.generation)&&path.resolve(candidate.work)===path.resolve(directory)&&path.resolve(candidate.release)===path.resolve(root,'releases',candidate.generation))candidateNames.push(candidate.generation)}catch{}
  }
  const databases=JSON.parse((await query('payroll_base',"select coalesce(jsonb_agg(jsonb_build_object('name',d.datname,'sessions',(select count(*) from pg_stat_activity a where a.datid=d.oid)) order by d.datname),'[]'::jsonb) from pg_database d where d.datname ~ '^payroll_[0-9]{14}_[0-9a-f]{6}$';")).trim())
  for(const database of databases){
   const present=(await query(database.name,"select to_regclass('_farmplast_reserve.state') is not null;")).trim()==='t'
   database.mode=present?(await query(database.name,'select mode from _farmplast_reserve.state where id;')).trim():null
  }
  const plan=planRetention({root,backups,state,current,acceptance,applicationCommit:build.applicationCommit,databases,snapshots,
   releases:await directories(path.join(root,'releases')),work,partials:(await directories(path.join(backups,'snapshots'))).filter(item=>partialPattern.test(path.basename(item))),candidateNames})
  requireSafe(await hash(path.join(plan.keep.snapshot,'payroll.tar.enc'))===state.snapshotHash,'Current encrypted snapshot checksum no longer matches verification')
  return plan
 }
 return async function prune({execute=false}={}){
  const lockFile=path.join(root,'private/retention.lock'),lock=await io.open(lockFile,'wx')
  const report={startedAt:new Date().toISOString(),execute,status:'planning',droppedDatabases:[],removedPaths:[]}
  try{
   const plan=await capture();report.keep=plan.keep;report.plannedDatabases=plan.dropDatabases;report.plannedPaths=plan.removePaths
   if(execute){
    for(const name of plan.dropDatabases){
     const latest=await capture();requireSafe(latest.generation===plan.generation&&latest.snapshotHash===plan.snapshotHash&&latest.applicationCommit===plan.applicationCommit&&latest.dropDatabases.includes(name),'Retention protection changed during cleanup')
     await query('payroll_base','DROP DATABASE '+ident(name)+';');report.droppedDatabases.push(name)
    }
    for(const target of plan.removePaths){
     const latest=await capture();requireSafe(latest.generation===plan.generation&&latest.snapshotHash===plan.snapshotHash&&latest.applicationCommit===plan.applicationCommit&&latest.removePaths.includes(target),'Retention protection changed during cleanup')
     if(await exists(target)){const checked=await bounded(target);await io.rm(checked,{recursive:true,force:false});report.removedPaths.push(checked)}
    }
   }
   report.status=execute?'completed':'dry-run'
   return report
  }catch(error){report.status='failed';report.error=error.message;throw error}
  finally{
   report.completedAt=new Date().toISOString()
   const destination=path.join(root,'runtime/retention-last.json'),temporary=destination+'.tmp'
   try{await io.writeFile(temporary,JSON.stringify(report,null,2)+'\n');await io.rename(temporary,destination)}
   finally{await lock.close();await io.unlink(lockFile)}
  }
 }
}

export const pruneStandby=createRetentionRuntime()
