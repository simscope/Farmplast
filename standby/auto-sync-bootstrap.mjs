// Installed once by the operator. Never include this bootstrap in CORE_FILES
// or replace it from a downloaded application release. Built-in imports only.
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import {fileURLToPath,pathToFileURL} from 'node:url'

export const ROOT='E:/SimScopeData/Farmplast/PayrollStandby'
export const BACKUPS='E:/SimScopeData/Backups/FarmplastPayroll'
const core=[['backup','monthly-payroll.mjs'],['standby','refresh-standby.mjs'],['standby','runtime-utils.mjs'],
 ['standby','verify-release-readonly.mjs'],['standby','retention.mjs'],['standby','update-application.mjs'],['standby','auto-sync.mjs'],['standby','update-hosted-web.mjs']]
const uncommitted=new Set(['preparing','refreshing-data','updating-application','updating-hosted-web'])
const inside=(base,file)=>{const relative=path.relative(path.resolve(base),path.resolve(file));return relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))}
const defaultAlive=pid=>{try{process.kill(pid,0);return true}catch(error){if(error.code==='ESRCH')return false;throw error}}

export async function runAutoSyncBootstrap({root=ROOT,backups=BACKUPS,forceData=false,dependencies={}}={}){
 const io=dependencies.io||fs,isProcessAlive=dependencies.isProcessAlive||defaultAlive
 const loadController=dependencies.loadController||((file)=>import(pathToFileURL(file).href+'?bootstrap='+crypto.randomUUID()))
 const privateRoot=path.join(root,'private'),journalFile=path.join(privateRoot,'auto-sync-journal.json')
 const recoveryDir=path.join(privateRoot,'auto-sync','recovery'),lockFile=path.join(privateRoot,'auto-sync-bootstrap.lock')
 const controller=path.join(root,'scripts','auto-sync.mjs')
 const read=async(file,optional=false)=>{
  try{return JSON.parse((await io.readFile(file,'utf8')).replace(/^\uFEFF/,''))}
  catch(error){if(optional&&error.code==='ENOENT')return null;throw error}
 }
 const standby=async()=>{
  const [config,status]=await Promise.all([read(path.join(root,'config.json')),read(path.join(root,'runtime','status.json'))])
  if(config.project!=='eeobivvwjzakbweluwtm'||config.clusterName!=='farmplast-payroll-standby')throw Error('Unexpected bootstrap database configuration')
  return config.mode==='standby'&&status.mode==='standby'
 }
 const plain=async(file,boundary,{optional=false}={})=>{
  if(!path.isAbsolute(file)||!inside(boundary,file))throw Error('Bootstrap recovery path escapes its allowed root')
  const parts=path.relative(boundary,file).split(path.sep).filter(Boolean)
  let current=boundary
  for(let index=-1;index<parts.length;index++){
   if(index>=0)current=path.join(current,parts[index])
   let stat
   try{stat=await io.lstat(current)}catch(error){if(optional&&error.code==='ENOENT'&&index===parts.length-1)return null;throw error}
   if(stat.isSymbolicLink())throw Error('Bootstrap refuses a reparse point in a recovery path')
   if(index<parts.length-1&&!stat.isDirectory())throw Error('Bootstrap recovery parent is not a directory')
  }
  if(!inside(await io.realpath(boundary),await io.realpath(file)))throw Error('Bootstrap recovery resolves outside its allowed root')
  return io.lstat(file)
 }
 const outerRunning=async()=>{
  const lock=await read(path.join(privateRoot,'auto-sync.lock'),true)
  if(!lock)return false
  if(!Number.isSafeInteger(lock.pid)||lock.pid<1)throw Error('Automatic sync lock requires inspection')
  return isProcessAlive(lock.pid)
 }
 if(!await standby())return {status:'skipped_active'}
 await plain(privateRoot,root)
 const existing=await read(lockFile,true)
 if(existing){
  if(!Number.isSafeInteger(existing.pid)||existing.pid<1||typeof existing.id!=='string')throw Error('Bootstrap lock requires inspection')
  if(await isProcessAlive(existing.pid))return {status:'already_running'}
  await io.unlink(lockFile)
 }
 const id=crypto.randomUUID()
 const prepared=lockFile+'.prepared-'+id
 // Publish a complete lock exclusively: a crash must not leave an empty or
 // partially written JSON lock which makes the stable bootstrap unstartable.
 try{
  await io.writeFile(prepared,JSON.stringify({pid:process.pid,id,startedAt:new Date().toISOString()}),{flag:'wx'})
  try{await io.link(prepared,lockFile)}catch(error){if(error.code==='EEXIST')return {status:'already_running'};throw error}
 }finally{await io.unlink(prepared).catch(error=>{if(error.code!=='ENOENT')throw error})}
 try{
  if(!await standby())return {status:'skipped_active'}
  if(await outerRunning())return {status:'already_running'}
  let restored=false
  async function recoverCore(journal){
   if(!journal||!uncommitted.has(journal.phase))return false
   if(journal.status?.mode!=='standby'||!Array.isArray(journal.coreFiles)||![0,core.length-1,core.length].includes(journal.coreFiles.length))throw Error('Invalid uncommitted bootstrap recovery journal')
   const allowed=new Map(core.map(([kind,name])=>[path.resolve(kind==='backup'?backups:root,'scripts',name),{kind,name}]))
   const entries=[],seen=new Set()
   // Validate every source/target before replacing anything. Never restore an
   // app, database, credential, report, lock or the bootstrap from this journal.
   for(const entry of journal.coreFiles){
    if(typeof entry.target!=='string'||typeof entry.saved!=='string'||!path.isAbsolute(entry.target)||!path.isAbsolute(entry.saved)||typeof entry.existed!=='boolean')throw Error('Invalid bootstrap recovery entry')
    const target=path.resolve(entry.target),rule=allowed.get(target)
    if(!rule||seen.has(target)||path.resolve(entry.saved)!==path.resolve(recoveryDir,rule.kind+'-'+rule.name))throw Error('Bootstrap recovery target is not in the exact core allowlist')
    seen.add(target)
    const boundary=rule.kind==='backup'?backups:root
    const targetStat=await plain(target,boundary,{optional:true})
    if(targetStat&&!targetStat.isFile())throw Error('Bootstrap core target is not a regular file')
    if(entry.existed){const sourceStat=await plain(entry.saved,root);if(!sourceStat.isFile())throw Error('Bootstrap recovery source is not a regular file')}
    if(rule.name==='auto-sync.mjs'&&!entry.existed)throw Error('Recovery has no previously installed controller')
    entries.push({...entry,target,boundary})
   }
   if(entries.length===core.length-1&&entries.some(entry=>path.basename(entry.target)==='update-hosted-web.mjs'))throw Error('Incomplete previous-generation core recovery')
   for(const entry of entries){
    if(!await standby())throw Error('MSI became active; bootstrap core restoration stopped')
    await plain(entry.target,entry.boundary,{optional:true})
    if(entry.existed){
     await plain(entry.saved,root)
     const temporary=entry.target+'.bootstrap-'+id+'.tmp'
     try{
      await io.copyFile(entry.saved,temporary)
      if(!await standby())throw Error('MSI became active; bootstrap core restoration stopped')
      await plain(entry.target,entry.boundary,{optional:true})
      await io.rename(temporary,entry.target)
     }finally{await io.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error})}
    }else await io.unlink(entry.target).catch(error=>{if(error.code!=='ENOENT')throw error})
   }
   // The first eight-file release may restore a seven-file controller. That
   // controller must receive its original allowlist, not the new optional
   // entry which has just been removed. Keep all app/database recovery data.
   if(entries.some(entry=>path.basename(entry.target)==='update-hosted-web.mjs'&&!entry.existed)){
    const compatible={...journal,phase:journal.phase==='updating-hosted-web'?'updating-application':journal.phase,
     coreFiles:journal.coreFiles.filter(entry=>path.basename(entry.target)!=='update-hosted-web.mjs')}
    const temporary=journalFile+'.bootstrap-'+id+'.tmp'
    try{await io.writeFile(temporary,JSON.stringify(compatible,null,2)+'\n');await io.rename(temporary,journalFile)}
    finally{await io.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error})}
   }
   restored=restored||entries.length>0
   return true
  }
  let journal=await read(journalFile,true)
  if(journal&&!uncommitted.has(journal.phase)&&journal.phase!=='committed')throw Error('Unknown automatic sync recovery phase')
  if(journal&&uncommitted.has(journal.phase))await recoverCore(journal)
  async function load(){
   if(!await standby())return null
   await plain(controller,root)
   const module=await loadController(controller)
   if(typeof module?.runAutoSync!=='function')throw Error('Automatic sync controller export is missing')
   return module
  }
  let module
  try{module=await load()}
  catch(error){
   journal=await read(journalFile,true)
   if(!journal||!uncommitted.has(journal.phase))throw Object.assign(Error('The automatic sync controller cannot load; no uncommitted recovery is available. The live app and reports were retained.'),{cause:error})
   if(await outerRunning())throw Error('Another automatic sync process started during bootstrap recovery')
   await recoverCore(journal)
   try{module=await load()}catch(retry){throw Object.assign(Error('The recovered automatic sync controller cannot load. The live app and reports were retained.'),{cause:retry})}
  }
  if(!module||!await standby())return {status:'skipped_active'}
  // Runtime failures are not import failures. The controller alone owns its
  // app/data rollback and committed cleanup; never rerun it here after failure.
  const result=await module.runAutoSync({root,backups,forceData})
  return {...result,bootstrapCoreRestored:restored}
 }finally{
  const current=await read(lockFile,true)
  if(current?.id===id)await io.unlink(lockFile)
 }
}
export const runBootstrap=runAutoSyncBootstrap

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(await runAutoSyncBootstrap({forceData:process.argv.includes('--force-data')})))}
 catch{console.error(JSON.stringify({status:'failed',message:'Automatic sync bootstrap stopped safely; inspect the private recovery journal. The live app and credentials were retained.'}));process.exitCode=1}
}
