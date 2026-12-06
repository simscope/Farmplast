import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {ROOT,BACKUPS,readJson,writeJson,run,docker} from './runtime-utils.mjs'

export const SOURCE_VERSION_URL='https://farmplast.vercel.app/version.json'
export const SOURCE_REPOSITORY='https://github.com/simscope/Farmplast.git'
const DATA_INTERVAL=15*60*1000
const CORE_FILES=[
 ['backup/monthly-payroll.mjs','backup','monthly-payroll.mjs'],
 ['standby/refresh-standby.mjs','standby','refresh-standby.mjs'],
 ['standby/runtime-utils.mjs','standby','runtime-utils.mjs'],
 ['standby/verify-release-readonly.mjs','standby','verify-release-readonly.mjs'],
 ['standby/retention.mjs','standby','retention.mjs'],
 ['standby/update-application.mjs','standby','update-application.mjs'],
 ['standby/update-hosted-web.mjs','standby','update-hosted-web.mjs'],
 ['standby/auto-sync.mjs','standby','auto-sync.mjs'],
]
const CORE_EXPORTS={
 'monthly-payroll.mjs':['getSourceFingerprint','ensureBackup'],
 'refresh-standby.mjs':['refreshStandby'],
 'runtime-utils.mjs':['run','sql'],
 'verify-release-readonly.mjs':['verifyCurrentRelease'],
 'retention.mjs':['pruneStandby'],
 'update-application.mjs':['updateApplication','recoverApplication','finalizeApplication'],
 'update-hosted-web.mjs':['getHostedWebStatus','updateHostedWeb','recoverHostedWeb','verifyHostedWeb'],
 'auto-sync.mjs':['runAutoSync'],
}
export async function validateControllerSource(sourceDir,runner=run){
 for(const [relative,,name]of CORE_FILES){
  const file=path.join(sourceDir,relative)
  if(!(await fs.lstat(file)).isFile())throw Error('Automatic controller source must be a plain file')
  await runner(process.execPath,['--check',file])
  const script='const m=await import('+JSON.stringify(pathToFileURL(file).href)+');for(const key of '+JSON.stringify(CORE_EXPORTS[name])+')if(typeof m[key]!=="function")throw Error("Missing controller export: "+key);'
  await runner(process.execPath,['--input-type=module','-e',script])
 }
}
const importFresh=(file,revision)=>import(pathToFileURL(file).href+'?revision='+encodeURIComponent(revision))
const readOptional=async(file,fallback=null)=>{try{return await readJson(file)}catch(error){if(error.code==='ENOENT')return fallback;throw error}}
async function atomicJson(file,value){
 const temporary=file+'.tmp'
 await fs.writeFile(temporary,JSON.stringify(value,null,2)+'\n')
 await fs.rename(temporary,file)
}
export function validatePublishedRelease(value){
 if(value?.schema!==1||value.repository!=='simscope/Farmplast'||value.branch!=='main'||!/^[0-9a-f]{40}$/.test(value.applicationCommit||''))throw Error('Working site did not return a valid Farmplast release')
 return value.applicationCommit
}
export function syncPlan({publishedCommit,currentCommit,lastDataCheckAt,now=Date.now(),forceData=false}){
 if(!/^[0-9a-f]{40}$/.test(publishedCommit||''))throw Error('Invalid published application commit')
 const codeChanged=publishedCommit!==currentCommit
 const previous=Date.parse(lastDataCheckAt)
 return {codeChanged,checkData:forceData||codeChanged||!Number.isFinite(previous)||previous>now||now-previous>=DATA_INTERVAL}
}

// Once accepted state is committed, cleanup errors must never roll back to a
// generation which retention may already have removed. The next tick retries.
export async function executeSyncPlan(plan,operations){
 let started=false,committed=false
 try{
  if(plan.codeChanged||plan.hostedChanged)await operations.prepareSource()
  const probe=plan.checkData?await operations.probeData():null
  const dataChanged=plan.codeChanged||Boolean(probe&&probe.fingerprint!==operations.previousFingerprint)
  if(plan.codeChanged||plan.hostedChanged||dataChanged){
   started=true;await operations.begin()
   if(dataChanged)await operations.refreshData()
   if(plan.hostedChanged)await operations.updateHostedWeb()
   if(plan.codeChanged)await operations.updateApplication()
  }
  if(started||plan.checkData)await operations.verify()
  else await operations.health()
  await operations.commit({dataChanged,codeChanged:plan.codeChanged,probe});committed=true
  await operations.finalize()
  await operations.prune()
  return {dataChanged,codeChanged:plan.codeChanged,hostedChanged:Boolean(plan.hostedChanged),status:started?'updated':'unchanged'}
 }catch(error){
  if(started&&!committed){await operations.rollback();await operations.cleanupFailed?.()}
  if(committed)error.acceptedUpdate=true
  throw error
 }
}

async function assertPlainTree(target){
 const item=await fs.lstat(target)
 if(item.isSymbolicLink())throw Error('Refuse a reparse point in automatic update files')
 if(item.isDirectory())for(const name of await fs.readdir(target))await assertPlainTree(path.join(target,name))
}
async function removeOwnedTree(parent,target){
 if(path.dirname(path.resolve(target))!==path.resolve(parent)||!['source','recovery'].includes(path.basename(target)))throw Error('Refuse automatic cleanup outside its owned workspace')
 try{await assertPlainTree(target);await fs.rm(target,{recursive:true,force:false})}catch(error){if(error.code!=='ENOENT')throw error}
}
async function requireStandby(root){
 const [config,state]=await Promise.all([readJson(path.join(root,'config.json')),readJson(path.join(root,'runtime/status.json'))])
 if(config.project!=='eeobivvwjzakbweluwtm'||config.clusterName!=='farmplast-payroll-standby')throw Error('Unexpected MSI database configuration')
 if(config.mode!=='standby'||state.mode!=='standby')return null
 return state
}
async function replaceFile(source,target){
 const temporary=target+'.auto-sync.tmp'
 await fs.copyFile(source,temporary)
 await fs.rename(temporary,target)
}
async function recoverDeadDataLocks(root,backups){
 const hasApplicationJournal=await readOptional(path.join(root,'private/application-update.json'))
 for(const file of [path.join(root,'private/refresh.lock'),path.join(backups,'private/backup.lock')]){
  const lock=await readOptional(file)
  if(!lock)continue
  if(lock.operation==='application-update'&&hasApplicationJournal)continue
  if(!Number.isSafeInteger(lock.pid)||lock.pid<1)throw Error('Interrupted data update has an invalid lock')
  try{process.kill(lock.pid,0);throw Error('A data update is still running')}catch(error){if(error.code!=='ESRCH')throw error}
  const validationOpen=await new Promise(resolve=>{
   const socket=net.createConnection({host:'127.0.0.1',port:18887})
   socket.setTimeout(1500)
   socket.once('connect',()=>{socket.destroy();resolve(true)})
   socket.once('error',()=>resolve(false));socket.once('timeout',()=>{socket.destroy();resolve(true)})
  })
  if(validationOpen)throw Error('An isolated backup validator is still running; retain its recovery files')
  await fs.unlink(file)
 }
}
async function pruneRunLogs(root){
 const directory=path.join(root,'logs')
 const entries=[]
 for(const name of await fs.readdir(directory))if(/^gateway-[0-9]{8}-[0-9]{6}\.log(?:\.error)?$/.test(name)){
  const file=path.join(directory,name),stat=await fs.lstat(file)
  if(stat.isSymbolicLink()||!stat.isFile())throw Error('Unexpected gateway log file')
  entries.push({file,modified:stat.mtimeMs})
 }
 entries.sort((a,b)=>b.modified-a.modified)
 for(const entry of entries.slice(4))await fs.unlink(entry.file)
}
async function lockJob(file){
 try{
  const existing=await readOptional(file)
  if(existing){
   if(!Number.isSafeInteger(existing.pid)||existing.pid<1)throw Error('Automatic sync lock requires inspection')
   try{process.kill(existing.pid,0);return null}catch(error){if(error.code!=='ESRCH')throw error}
   await fs.unlink(file)
  }
  const handle=await fs.open(file,'wx')
  await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}))
  return handle
 }catch(error){if(error.code==='EEXIST')return null;throw error}
}

export async function runAutoSync({root=ROOT,backups=BACKUPS,fetcher=fetch,runner=run,forceData=false}={}){
 const privateRoot=path.join(root,'private'),workspace=path.join(privateRoot,'auto-sync')
 const lockFile=path.join(privateRoot,'auto-sync.lock'),journalFile=path.join(privateRoot,'auto-sync-journal.json')
 const syncFile=path.join(root,'runtime/auto-sync-status.json'),sourceDir=path.join(workspace,'source'),recoveryDir=path.join(workspace,'recovery')
 await fs.mkdir(workspace,{recursive:true})
 if(!await requireStandby(root))return {status:'skipped_active'}
 const lock=await lockJob(lockFile)
 if(!lock)return {status:'already_running'}
 let previousSync=await readOptional(syncFile,{}),journal,backupResult,probeResult,commit,operationsModule,hostedModule,hostedStatus,releaseCheckError=false
 const revision=()=>commit||Date.now().toString()
 const loadOperations=()=>importFresh(path.join(root,'scripts/update-application.mjs'),revision())
 const verifyExpected=async expectedCommit=>{
  const module=await importFresh(path.join(root,'scripts/verify-release-readonly.mjs'),revision())
  return module.verifyCurrentRelease({expectedCommit})
 }
 const verifyHosted=async()=>{
  if(hostedModule&&hostedStatus?.sourceCommit)await hostedModule.verifyHostedWeb({commit:hostedStatus.sourceCommit})
 }
 const verify=async()=>{await verifyExpected(commit||previousSync.applicationCommit);await verifyHosted()}
 const health=async()=>{
  const response=await fetcher('http://127.0.0.1:18640/healthz',{signal:AbortSignal.timeout(15000)})
  if(!response.ok)throw Error('MSI gateway is unavailable')
  const value=await response.json()
  if(value.mode!=='standby'||!value.ready)throw Error('MSI reserve is not ready')
  await verifyHosted()
 }
 async function restorePair(saved){
  if(!await requireStandby(root))throw Error('Refuse automatic rollback over an active MSI')
  if(await readOptional(path.join(privateRoot,'application-update.json'))){
   const updater=operationsModule||await loadOperations()
   await updater.recoverApplication({root})
  }
  for(const entry of saved.coreFiles){
   const allowed=CORE_FILES.find(([,kind,name])=>entry.target===path.join(kind==='backup'?backups:root,'scripts',name))
   if(!allowed||path.dirname(entry.saved)!==recoveryDir)throw Error('Invalid recovery file target')
   if(entry.existed)await replaceFile(entry.saved,entry.target)
   else await fs.unlink(entry.target).catch(error=>{if(error.code!=='ENOENT')throw error})
  }
  await atomicJson(path.join(root,'runtime/status.json'),{...saved.status,ready:false,refreshing:true})
  await atomicJson(path.join(privateRoot,'compose.json'),saved.compose)
  await docker(['compose','-p','farmplast-payroll-standby','-f',path.join(privateRoot,'compose.json'),'up','-d','--no-deps','--pull','never','auth','rest','storage'])
  const credentials=await readJson(path.join(privateRoot,'credentials.json'))
  let healthy=false
  for(let attempt=0;attempt<30;attempt++){
   try{
    const checks=await Promise.all([
     fetcher('http://127.0.0.1:18623/health',{signal:AbortSignal.timeout(2000)}),
     fetcher('http://127.0.0.1:18621/',{headers:{Authorization:'Bearer '+credentials.serviceKey},signal:AbortSignal.timeout(2000)}),
     fetcher('http://127.0.0.1:18624/status',{signal:AbortSignal.timeout(2000)}),
    ])
    if(checks.every(response=>response.ok)){healthy=true;break}
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,1000))
  }
  if(!healthy)throw Error('Previous verified database services did not recover; retain recovery journal')
  await atomicJson(path.join(root,'runtime/status.json'),saved.status)
  await atomicJson(path.join(privateRoot,'current-generation.json'),saved.currentGeneration)
  if(saved.acceptance)await atomicJson(path.join(root,'runtime/acceptance-current-readonly.json'),saved.acceptance)
  await fs.unlink(journalFile).catch(error=>{if(error.code!=='ENOENT')throw error})
  journal=null
 }
 try{
  hostedModule=await importFresh(path.join(root,'scripts/update-hosted-web.mjs'),revision())
  await hostedModule.recoverHostedWeb()
  const interrupted=await readOptional(journalFile)
  await recoverDeadDataLocks(root,backups)
  if(interrupted){
   if(interrupted.phase==='committed'){
    const updater=await loadOperations()
    await updater.finalizeApplication({root,commit:interrupted.commit})
    await fs.unlink(journalFile)
   }else await restorePair(interrupted)
  }
  if(!await requireStandby(root))return {status:'skipped_active'}
  await removeOwnedTree(workspace,sourceDir);await removeOwnedTree(workspace,recoveryDir)
  const build=await readJson(path.join(root,'runtime/public-build.json'))
  try{
   const published=await fetcher(SOURCE_VERSION_URL+'?check='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(20000)})
   if(!published.ok)throw Error('Cannot check the working application release')
   commit=validatePublishedRelease(await published.json())
  }catch{
   if(!/^[a-f0-9]{40}$/.test(build.applicationCommit||''))throw Error('The working release is unavailable and there is no verified local version')
   commit=build.applicationCommit;releaseCheckError=true
  }
  const plan=syncPlan({publishedCommit:commit,currentCommit:build.applicationCommit,lastDataCheckAt:previousSync.lastDataCheckAt,forceData})
  hostedStatus=await hostedModule.getHostedWebStatus({commit})
  // During a Vercel outage never downgrade an independently accepted Cloud UI
  // to an older reserve commit. Its own verified release remains available.
  plan.hostedChanged=!releaseCheckError&&hostedStatus.needsUpdate
  const sourceChanged=plan.codeChanged||plan.hostedChanged
  let helpers
  const result=await executeSyncPlan(plan,{
   previousFingerprint:previousSync.sourceFingerprint,
   prepareSource:async()=>{
    await fs.mkdir(sourceDir)
    const git='C:/Program Files/Git/cmd/git.exe',env={...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never'}
    await runner(git,['init','-q',sourceDir],{env})
    await runner(git,['-C',sourceDir,'config','core.autocrlf','false'],{env})
    await runner(git,['-C',sourceDir,'remote','add','origin',SOURCE_REPOSITORY],{env})
    await runner(git,['-C',sourceDir,'fetch','--depth=1','origin',commit],{env})
    await runner(git,['-C',sourceDir,'checkout','--detach','FETCH_HEAD'],{env})
    const actual=(await runner(git,['-C',sourceDir,'rev-parse','HEAD'],{env})).trim()
    if(actual!==commit)throw Error('Fetched source differs from the published working version')
    await validateControllerSource(sourceDir,runner)
   },
   probeData:async()=>{
    const helperPath=sourceChanged?path.join(sourceDir,'backup/monthly-payroll.mjs'):path.join(backups,'scripts/monthly-payroll.mjs')
    helpers=await importFresh(helperPath,revision())
    probeResult=await helpers.getSourceFingerprint()
    if(!/^[a-f0-9]{64}$/.test(probeResult.fingerprint||''))throw Error('Source data fingerprint could not be verified')
    return probeResult
   },
   begin:async()=>{
    if(!await requireStandby(root))throw Error('MSI mode changed before update')
    await fs.mkdir(recoveryDir)
    journal={phase:'preparing',commit,startedAt:new Date().toISOString(),status:await readJson(path.join(root,'runtime/status.json')),currentGeneration:await readJson(path.join(privateRoot,'current-generation.json')),compose:await readJson(path.join(privateRoot,'compose.json')),acceptance:await readOptional(path.join(root,'runtime/acceptance-current-readonly.json')),coreFiles:[]}
    if(sourceChanged)for(const [relative,kind,name]of CORE_FILES){
     const target=path.join(kind==='backup'?backups:root,'scripts',name),saved=path.join(recoveryDir,kind+'-'+name)
     const entry={target,saved,existed:false}
     try{await fs.copyFile(target,saved);entry.existed=true}catch(error){if(error.code!=='ENOENT')throw error}
     journal.coreFiles.push(entry)
    }
    await atomicJson(journalFile,journal)
    if(sourceChanged)for(const [relative,kind,name]of CORE_FILES)await replaceFile(path.join(sourceDir,relative),path.join(kind==='backup'?backups:root,'scripts',name))
   },
   refreshData:async()=>{
    journal.phase='refreshing-data';await atomicJson(journalFile,journal)
    backupResult=await helpers.ensureBackup('weekly',{fresh:true})
    const output=await runner(process.execPath,[path.join(root,'scripts/refresh-standby.mjs'),'--snapshot',path.dirname(backupResult.archive)])
    const refreshed=JSON.parse(output.trim())
    if(!['updated','already_current','kept_newer_snapshot'].includes(refreshed.status))throw Error('Data refresh did not verify a ready reserve')
   },
   updateApplication:async()=>{
    journal.phase='updating-application';await atomicJson(journalFile,journal)
    operationsModule=await loadOperations()
    await operationsModule.updateApplication({root,sourceDir,commit,deferFinalize:true,verifyRelease:verify})
   },
   updateHostedWeb:async()=>{
    journal.phase='updating-hosted-web';await atomicJson(journalFile,journal)
    hostedModule=await importFresh(path.join(root,'scripts/update-hosted-web.mjs'),revision())
    await hostedModule.updateHostedWeb({sourceDir,commit})
    hostedStatus=await hostedModule.getHostedWebStatus({commit})
    if(!hostedStatus.current)throw Error('MSI Cloud frontend did not accept the published version')
   },
   verify,health,
   commit:async({dataChanged})=>{
    const state=await readJson(path.join(root,'runtime/status.json'))
    const actualFingerprint=dataChanged?backupResult?.sourceFingerprint:probeResult?.fingerprint||previousSync.sourceFingerprint
    if(plan.checkData&&!/^[a-f0-9]{64}$/.test(actualFingerprint||''))throw Error('Verified source snapshot fingerprint is missing')
    const updated={enabled:true,status:releaseCheckError?'release_check_failed':'ok',checkedAt:new Date().toISOString(),lastSuccessAt:releaseCheckError?previousSync.lastSuccessAt:new Date().toISOString(),lastApplicationCheckAt:releaseCheckError?previousSync.lastApplicationCheckAt:new Date().toISOString(),applicationCommit:commit,snapshotAt:state.snapshotAt,snapshotHash:state.snapshotHash,sourceFingerprint:actualFingerprint,lastDataCheckAt:plan.checkData?new Date().toISOString():previousSync.lastDataCheckAt,dataIntervalMinutes:15,applicationIntervalMinutes:5,lastError:releaseCheckError?'The working version could not be checked; the verified local program was kept and data checks continued.':null}
    if(journal){journal.phase='committed';await atomicJson(journalFile,journal)}
    updated.hostedApplicationCommit=hostedStatus.sourceCommit
    updated.hostedEnvironmentFingerprint=hostedStatus.environmentFingerprint
    await atomicJson(syncFile,updated);previousSync=updated
   },
   finalize:async()=>{
    if(operationsModule)await operationsModule.finalizeApplication({root,commit})
    if(journal){await fs.unlink(journalFile);journal=null}
   },
   prune:async()=>{
    const retention=await importFresh(path.join(root,'scripts/retention.mjs'),revision())
    await retention.pruneStandby({execute:true})
    await pruneRunLogs(root)
   },
   rollback:async()=>{if(journal)await restorePair(journal)},
   cleanupFailed:async()=>{
    const restoredBuild=await readJson(path.join(root,'runtime/public-build.json'))
    await verifyExpected(restoredBuild.applicationCommit)
    const retention=await importFresh(path.join(root,'scripts/retention.mjs'),Date.now())
    await retention.pruneStandby({execute:true})
   },
  })
  return {...result,...(releaseCheckError?{status:'data_checked_release_unavailable'}:{}),applicationCommit:commit,snapshotAt:previousSync.snapshotAt}
 }catch(error){
  await atomicJson(path.join(privateRoot,'auto-sync-error.json'),{at:new Date().toISOString(),phase:journal?.phase||null,message:String(error.message||'Automatic update failed').slice(0,1000)})
  await atomicJson(syncFile,{...previousSync,enabled:true,status:error.acceptedUpdate?'cleanup_failed':'failed',checkedAt:new Date().toISOString(),lastError:error.acceptedUpdate?'The accepted reserve is healthy; obsolete-file cleanup needs another attempt.':'Automatic update failed; the last verified reserve was retained.'})
  throw error
 }finally{
  if(!await readOptional(journalFile)){
   await removeOwnedTree(workspace,sourceDir)
   await removeOwnedTree(workspace,recoveryDir)
  }
  await lock.close();await fs.unlink(lockFile)
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const result=await runAutoSync({forceData:process.argv.includes('--force-data')});console.log(JSON.stringify(result));if(result.status==='data_checked_release_unavailable')process.exitCode=1}
 catch(error){console.error(JSON.stringify({status:'failed',message:error.acceptedUpdate?'Accepted update is healthy but cleanup failed.':'MSI automatic update failed; inspect its private status and recovery journal.'}));process.exitCode=1}
}
