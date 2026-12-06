import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {ROOT,readJson,writeJson,run as runtimeRun} from './runtime-utils.mjs'

const TASK='Farmplast-Payroll-Standby-Gateway'
const PROJECT='eeobivvwjzakbweluwtm'
const CLUSTER='farmplast-payroll-standby'
const journalPath=root=>path.join(root,'private','application-update.json')
const exists=async file=>fs.lstat(file).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error})
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')
const within=(base,file)=>path.resolve(file).startsWith(path.resolve(base)+path.sep)
const ps=value=>"'"+String(value).replaceAll("'","''")+"'"

async function standby(root,{requireReady=true}={}){
 const [config,status]=await Promise.all([readJson(path.join(root,'config.json')),readJson(path.join(root,'runtime','status.json'))])
 if(config.project!==PROJECT||config.clusterName!==CLUSTER)throw Error('Unexpected standby configuration')
 if(config.mode!=='standby'||status.mode!=='standby')return null
 if(requireReady&&!status.ready)throw Error('The standby database is not ready for an application update')
 return {config,status}
}
async function ownedWork(root,work){
 if(path.dirname(path.resolve(work))!==path.resolve(root,'work')||!/^application-[0-9a-f-]{36}$/.test(path.basename(work)))throw Error('Unsafe application work directory')
 if(await exists(work)){
  if((await fs.lstat(work)).isSymbolicLink())throw Error('Application work directory is a link')
  const [real,parent]=await Promise.all([fs.realpath(work),fs.realpath(path.join(root,'work'))])
  if(path.dirname(real)!==parent)throw Error('Application work directory escaped the standby root')
 }
}
async function cleanWork(root,work){await ownedWork(root,work);await fs.rm(work,{recursive:true,force:true,maxRetries:3,retryDelay:100})}
async function atomicJson(file,value){
 const temporary=file+'.tmp-'+crypto.randomUUID()
 try{await writeJson(temporary,value);await fs.rename(temporary,file)}finally{await fs.rm(temporary,{force:true})}
}
async function acquire(root){
 const file=path.join(root,'private','refresh.lock')
 const existingJournal=await readJson(journalPath(root)).catch(()=>null)
 const token=existingJournal?.id||crypto.randomUUID()
 let handle
 try{handle=await fs.open(file,'wx')}
 catch(error){
  if(error.code!=='EEXIST')throw error
  const lock=await readJson(file),journal=await readJson(journalPath(root)).catch(()=>null)
  let dead=false
  if(Number.isSafeInteger(lock.pid)&&lock.pid>0){try{process.kill(lock.pid,0)}catch(failure){dead=failure.code==='ESRCH'}}
  if(!dead||lock.operation!=='application-update'||(journal&&lock.id!==journal.id))throw Error('Standby refresh or activation is already running')
  if(!journal&&lock.work)await cleanWork(root,lock.work)
  // The outer auto-sync task is single-instance. Only its dead application
  // operation, identified by the persisted journal, may leave a recoverable lock.
  await fs.unlink(file);handle=await fs.open(file,'wx')
 }
 await handle.writeFile(JSON.stringify({pid:process.pid,id:token,operation:'application-update',startedAt:new Date().toISOString()}))
 await handle.close()
 const release=async()=>{const current=await readJson(file).catch(()=>null);if(current?.id===token)await fs.unlink(file)}
 release.id=token
 release.setWork=work=>atomicJson(file,{pid:process.pid,id:token,operation:'application-update',work,startedAt:new Date().toISOString()})
 return release
}

export function applicationBuildEnv(base,build,commit,cache){
 const allowed=new Set(['path','pathext','systemroot','windir','comspec','temp','tmp','home','userprofile','appdata','localappdata','programfiles','programfiles(x86)','processor_architecture','number_of_processors'])
 return {...Object.fromEntries(Object.entries(base).filter(([key])=>allowed.has(key.toLowerCase()))),CI:'true',npm_config_cache:cache,npm_config_audit:'false',npm_config_fund:'false',VITE_SUPABASE_URL:build.url.replace(/\/$/,'')+'/supabase',VITE_SUPABASE_ANON_KEY:build.anonKey,VITE_PAYROLL_STANDBY:'1',FARMPLAST_SOURCE_COMMIT:commit}
}
async function removeSourceBuildInputs(directory){
 for(const entry of await fs.readdir(directory,{withFileTypes:true})){
  const file=path.join(directory,entry.name)
  if(entry.isSymbolicLink())throw Error('Repository source contains a symbolic link')
  if(entry.name==='node_modules'||entry.name==='dist'||entry.name==='.git'||entry.name==='.npm-cache'||entry.name.startsWith('.env')||entry.name==='cloud.env')await fs.rm(file,{recursive:true,force:true})
  else if(entry.isDirectory())await removeSourceBuildInputs(file)
 }
}
async function hashes(directory,prefix=''){
 const result={}
 for(const entry of (await fs.readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const relative=prefix?prefix+'/'+entry.name:entry.name,file=path.join(directory,entry.name)
  if(entry.isSymbolicLink())throw Error('Release contains a symbolic link')
  if(entry.isDirectory())Object.assign(result,await hashes(file,relative))
  else if(entry.isFile())result[relative]=sha(await fs.readFile(file))
  else throw Error('Release contains an unsupported file')
 }
 return result
}
async function validateCandidate(candidate,commit,build){
 const web=path.join(candidate,'web'),html=await fs.readFile(path.join(web,'index.html'),'utf8')
 const version=await readJson(path.join(web,'version.json'))
 if(version.schema!==1||version.applicationCommit!==commit||version.repository!=='simscope/Farmplast'||version.branch!=='main')throw Error('Built application version does not match the source commit')
 const references=[...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(match=>match[1]).filter(value=>!value.startsWith('data:'))
 if(!references.some(value=>/\.js(?:[?#]|$)/.test(value)))throw Error('Application build has no JavaScript entry point')
 for(const reference of references){
  if(/^[a-z]+:/i.test(reference)||reference.startsWith('//'))throw Error('Application build references an external resource')
  const file=path.resolve(web,reference.replace(/^\//,'').split(/[?#]/)[0])
  if(!within(web,file)||!(await fs.stat(file)).isFile())throw Error('Application build references a missing or unsafe resource')
 }
 const files=await hashes(candidate)
 const js=Object.keys(files).filter(file=>file.startsWith('web/')&&file.endsWith('.js'))
 const content=(await Promise.all(js.map(file=>fs.readFile(path.join(candidate,file),'utf8')))).join('\n')
 if(!content.includes(build.url.replace(/\/$/,'')+'/supabase')||!content.includes(build.anonKey))throw Error('Application was not built for this standby endpoint and public key')
 return {files,entryAssets:references.filter(reference=>/\.js(?:[?#]|$)/.test(reference))}
}
export async function manageGateway(action,{root,config,run=runtimeRun}){
 if(process.platform!=='win32')throw Error('Gateway task control requires Windows')
 const gateway=path.join(root,'scripts','gateway.mjs').replaceAll('/','\\')
 const script=action==='start'?`$ErrorActionPreference='Stop'; Start-ScheduledTask -TaskName ${ps(TASK)}`:
  `$ErrorActionPreference='Stop'; Stop-ScheduledTask -TaskName ${ps(TASK)}; $owners=@(Get-NetTCPConnection -LocalPort ${Number(config.gatewayPort)||18640} -State Listen -ErrorAction SilentlyContinue|Select-Object -ExpandProperty OwningProcess -Unique); foreach($pidValue in $owners){$owner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pidValue); if($owner.Name -ine 'node.exe' -or ($owner.CommandLine -replace '/', '\\') -notlike ${ps('*'+gateway+'*')}){throw 'Unexpected owner of standby gateway port'}; Stop-Process -Id $pidValue}`
 await run('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{noOutput:true})
}
function livePaths(root){return {web:path.join(root,'runtime','web'),client:path.join(root,'app','client'),standby:path.join(root,'app','standby'),dependencies:path.join(root,'app','node_modules'),package:path.join(root,'app','package.json'),lock:path.join(root,'app','package-lock.json'),gateway:path.join(root,'scripts','gateway.mjs'),build:path.join(root,'runtime','public-build.json'),manifest:path.join(root,'runtime','application-release.json')}}
async function validJournal(root,journal){
 if(!journal||journal.schema!==1||!/^[0-9a-f-]{36}$/.test(journal.id||'')||!/^[0-9a-f]{40}$/.test(journal.commit||'')||typeof journal.work!=='string'||!/^application-[0-9a-f-]{36}$/.test(path.basename(journal.work))||!Array.isArray(journal.entries)||!['building','prepared','stopping','switching','verifying','verified','committed','rolling-back'].includes(journal.phase))throw Error('Invalid application recovery journal')
 await ownedWork(root,journal.work)
 const allowed=livePaths(root)
 if(journal.phase==='building'&&journal.entries.length===0)return
 if(journal.entries.length!==Object.keys(allowed).length)throw Error('Incomplete application recovery journal')
 for(const entry of journal.entries){
  if(entry.live!==allowed[entry.name]||entry.before!==path.join(journal.work,'before',entry.name)||!within(path.join(journal.work,'candidate'),entry.staged)||typeof entry.previousExists!=='boolean')throw Error('Unsafe application recovery path')
 }
 if(new Set(journal.entries.map(entry=>entry.name)).size!==journal.entries.length)throw Error('Duplicated application recovery path')
}
async function finish(root,journal){
 await validJournal(root,journal)
 journal.phase='committed';await atomicJson(journalPath(root),journal)
 await cleanWork(root,journal.work)
 await fs.unlink(journalPath(root))
}
async function rollback(root,journal,control,config,run,fetcher){
 await validJournal(root,journal)
 journal.phase='rolling-back';await atomicJson(journalPath(root),journal)
 await control('stop',{root,config,run})
 for(const entry of [...journal.entries].reverse()){
  if(await exists(entry.before)){
   await fs.rm(entry.live,{recursive:true,force:true,maxRetries:3,retryDelay:100})
   await fs.mkdir(path.dirname(entry.live),{recursive:true});await fs.rename(entry.before,entry.live)
  }else if(!entry.previousExists&&!(await exists(entry.staged)))await fs.rm(entry.live,{recursive:true,force:true,maxRetries:3,retryDelay:100})
  else if(entry.previousExists&&!(await exists(entry.live)))throw Error('Original application files are missing during rollback')
 }
 await control('start',{root,config,run})
 await gatewayHealth(config,journal.previousCommit||null,fetcher,{requireReady:false})
 await cleanWork(root,journal.work);await fs.unlink(journalPath(root))
}
async function defaultVerify(root,commit){
 const module=await import(pathToFileURL(path.join(root,'scripts','verify-release-readonly.mjs')).href+'?application='+commit)
 if(typeof module.verifyCurrentRelease!=='function')throw Error('The installed application verifier has no reusable entry point')
 return module.verifyCurrentRelease({expectedCommit:commit,report:false})
}
async function gatewayHealth(config,commit,fetcher,{requireReady=true}={}){
 const base='http://127.0.0.1:'+(Number(config.gatewayPort)||18640)
 let response,last
 for(let attempt=0;attempt<20;attempt++){
  try{response=await fetcher(base+'/healthz',{signal:AbortSignal.timeout(5000)});const value=await response.json();if(response.ok&&(!requireReady||value.ready)&&value.mode==='standby'&&(value.applicationCommit||null)===commit){last=null;break}last=Error('Gateway version or readiness does not match the expected release')}catch(error){last=error}
  if(attempt<19)await new Promise(resolve=>setTimeout(resolve,500))
 }
 if(last)throw Error('The standby gateway did not start the expected application version')
 return base
}
async function health(root,config,commit,manifest,fetcher){
 const base=await gatewayHealth(config,commit,fetcher)
 const index=await fetcher(base+'/',{signal:AbortSignal.timeout(10000)})
 if(!index.ok)throw Error('The updated application page is unavailable')
 const html=await index.text()
 for(const reference of manifest.entryAssets){
  if(!html.includes(reference))throw Error('The gateway serves an older application page')
  const asset=await fetcher(base+'/'+reference.replace(/^\//,''),{signal:AbortSignal.timeout(10000)})
  const name='web/'+reference.replace(/^\//,'').split(/[?#]/)[0]
  if(!asset.ok||sha(Buffer.from(await asset.arrayBuffer()))!==manifest.files[name])throw Error('The gateway serves an incorrect application asset')
 }
}

export async function recoverApplication({root=ROOT,run=runtimeRun,fetcher=fetch,manageGateway:control=manageGateway}={}){
 if(!(await exists(journalPath(root))))return {recovered:false}
 const state=await standby(root,{requireReady:false});if(!state)throw Error('Application recovery is disabled while MSI is active')
 const release=await acquire(root)
 try{
  const journal=await readJson(journalPath(root));await validJournal(root,journal)
  if(journal.phase==='building'){await cleanWork(root,journal.work);await fs.unlink(journalPath(root));return {recovered:true,status:'discarded-incomplete-build',commit:journal.previousCommit||null}}
  if(journal.phase==='committed'){await finish(root,journal);return {recovered:true,status:'finished-cleanup',commit:journal.commit}}
  await rollback(root,journal,control,state.config,run,fetcher)
  return {recovered:true,status:'rolled-back',commit:journal.previousCommit||null}
 }finally{await release()}
}
export async function finalizeApplication({root=ROOT,commit}={}){
 const state=await standby(root,{requireReady:false});if(!state)throw Error('Application finalization is disabled while MSI is active')
 const release=await acquire(root)
 try{
  if(!(await exists(journalPath(root))))return {finalized:false}
  const journal=await readJson(journalPath(root));await validJournal(root,journal)
  if(!['verified','committed'].includes(journal.phase)||journal.commit!==commit)throw Error('Application release is not verified for finalization')
  await finish(root,journal);return {finalized:true,commit}
 }finally{await release()}
}
export async function updateApplication({sourceDir,commit,root=ROOT,run=runtimeRun,fetcher=fetch,manageGateway:control=manageGateway,verifyRelease,grantRead,git=process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git',tar=process.platform==='win32'?'C:/Windows/System32/tar.exe':'tar',npmCli=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),deferFinalize=false}={}){
 if(!/^[0-9a-f]{40}$/.test(commit||''))throw Error('A full source commit is required')
 const initial=await standby(root,{requireReady:false});if(!initial)return {changed:false,status:'skipped-active',commit:null}
 await recoverApplication({root,run,fetcher,manageGateway:control})
 const release=await acquire(root)
 let work,journal,switched=false
 try{
  const state=await standby(root);if(!state)throw Error('MSI mode changed before the application update')
  const build=await readJson(path.join(root,'runtime','public-build.json'))
  if(build.applicationCommit===commit)return {changed:false,status:'already-current',commit}
  if(build.url!==state.config.url||typeof build.anonKey!=='string'||!build.anonKey)throw Error('The standby public endpoint or key is missing')
  if(!sourceDir||!(await fs.stat(sourceDir)).isDirectory())throw Error('An isolated source checkout is required')
  const resolved=(await run(git,['-C',sourceDir,'rev-parse','HEAD'])).trim()
  if(resolved!==commit)throw Error('Source checkout does not match the requested commit')
  const tree=await run(git,['-C',sourceDir,'ls-tree','-r','-z',commit,'--','client','standby'])
  for(const record of tree.split('\0').filter(Boolean))if(!/^(100644|100755) blob [0-9a-f]{40}\t(?:client|standby)\//.test(record))throw Error('Source checkout contains links or unsupported tracked entries')
  work=path.join(root,'work','application-'+crypto.randomUUID());await release.setWork(work);await fs.mkdir(work,{recursive:true});await ownedWork(root,work)
  journal={schema:1,id:release.id,work,commit,previousCommit:build.applicationCommit||null,phase:'building',entries:[],createdAt:new Date().toISOString()}
  await atomicJson(journalPath(root),journal)
  const checkout=path.join(work,'checkout'),candidate=path.join(work,'candidate');await fs.mkdir(checkout);await fs.mkdir(candidate)
  const archive=path.join(work,'source.tar')
  await run(git,['-C',sourceDir,'archive','--format=tar','--output='+archive,commit,'client','standby'])
  await run(tar,['-xf',archive,'-C',checkout]);await removeSourceBuildInputs(checkout)
  for(const name of ['client','standby']){
   const lock=await readJson(path.join(checkout,name,'package-lock.json')),pkg=await readJson(path.join(checkout,name,'package.json'))
   if(lock.lockfileVersion!==3||!lock.packages?.['']||!pkg.name)throw Error('Application dependencies require committed lockfiles')
  }
  const env=applicationBuildEnv(process.env,build,commit,path.join(work,'npm-cache'))
  await run(process.execPath,[npmCli,'ci','--no-audit','--no-fund'],{cwd:path.join(checkout,'client'),env,noOutput:true})
  await run(process.execPath,[npmCli,'run','build'],{cwd:path.join(checkout,'client'),env,noOutput:true})
  await run(process.execPath,[npmCli,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:path.join(checkout,'standby'),env,noOutput:true})
  await run(process.execPath,['--check',path.join(checkout,'standby','gateway.mjs')])
  await fs.rename(path.join(checkout,'client','dist'),path.join(candidate,'web'))
  await fs.rm(path.join(checkout,'client','node_modules'),{recursive:true,force:true,maxRetries:3,retryDelay:100})
  await fs.mkdir(path.join(candidate,'app'))
  await fs.rename(path.join(checkout,'client'),path.join(candidate,'app','client'))
  await fs.rename(path.join(checkout,'standby'),path.join(candidate,'app','standby'))
  await fs.rename(path.join(candidate,'app','standby','node_modules'),path.join(candidate,'app','node_modules'))
  for(const name of ['package.json','package-lock.json'])await fs.copyFile(path.join(candidate,'app','standby',name),path.join(candidate,'app',name))
  const smoke=`const {createGateway,restDecision}=await import(${JSON.stringify(pathToFileURL(path.join(candidate,'app','standby','gateway.mjs')).href)});const {handleApi}=await import(${JSON.stringify(pathToFileURL(path.join(candidate,'app','standby','api-handler.mjs')).href)});if(typeof createGateway!=='function'||typeof handleApi!=='function')throw Error('Missing server exports');for(const method of ['GET','HEAD','POST']){for(const name of ['list_printed_checks','get_printed_check_details','get_archived_check_reconstruction'])if(restDecision(method,'/rest/v1/rpc/'+name,'standby')!=='proxy')throw Error('Read RPC blocked');for(const name of ['reserve_check_number','confirm_archived_check_printed','cancel_check_print'])if(restDecision(method,'/rest/v1/rpc/'+name,'standby')!=='blocked')throw Error('Standby mutation is not fenced')}`
  await run(process.execPath,['--input-type=module','--eval',smoke],{env,noOutput:true})
  await fs.copyFile(path.join(candidate,'app','standby','gateway.mjs'),path.join(candidate,'gateway.mjs'))
  const updatedAt=new Date().toISOString()
  await writeJson(path.join(candidate,'public-build.json'),{...build,applicationCommit:commit,applicationUpdatedAt:updatedAt})
  const verified=await validateCandidate(candidate,commit,build)
  const manifest={schema:1,builtFor:'msi-standby',applicationCommit:commit,applicationUpdatedAt:updatedAt,...verified}
  await writeJson(path.join(candidate,'application-release.json'),manifest)
  if(grantRead)await grantRead(candidate)
  else if(process.platform==='win32')await run('icacls.exe',[candidate,'/grant','*S-1-5-19:(OI)(CI)RX','/T','/Q'],{noOutput:true})
  if(!(await standby(root)))throw Error('MSI mode changed before application replacement')
  const staged={web:path.join(candidate,'web'),client:path.join(candidate,'app','client'),standby:path.join(candidate,'app','standby'),dependencies:path.join(candidate,'app','node_modules'),package:path.join(candidate,'app','package.json'),lock:path.join(candidate,'app','package-lock.json'),gateway:path.join(candidate,'gateway.mjs'),build:path.join(candidate,'public-build.json'),manifest:path.join(candidate,'application-release.json')}
  const entries=[]
  for(const [name,live] of Object.entries(livePaths(root)))entries.push({name,live,staged:staged[name],before:path.join(work,'before',name),previousExists:await exists(live)})
  journal={schema:1,id:release.id,work,commit,previousCommit:build.applicationCommit||null,phase:'prepared',entries,createdAt:updatedAt}
  await atomicJson(journalPath(root),journal);await fs.mkdir(path.join(work,'before'))
  journal.phase='stopping';await atomicJson(journalPath(root),journal);switched=true
  await control('stop',{root,config:state.config,run})
  journal.phase='switching';await atomicJson(journalPath(root),journal)
  for(const entry of entries){
   await fs.mkdir(path.dirname(entry.live),{recursive:true})
   if(entry.previousExists)await fs.rename(entry.live,entry.before)
   await fs.rename(entry.staged,entry.live)
  }
  journal.phase='verifying';await atomicJson(journalPath(root),journal)
  await control('start',{root,config:state.config,run})
  await health(root,state.config,commit,manifest,fetcher)
  await (verifyRelease?verifyRelease({root,commit,manifest}):defaultVerify(root,commit))
  journal.phase='verified';await atomicJson(journalPath(root),journal)
  if(!deferFinalize){await finish(root,journal);work=null;journal=null}
  return {changed:true,status:deferFinalize?'verified-awaiting-finalization':'updated',commit,applicationUpdatedAt:updatedAt}
 }catch(error){
  if(journal?.phase==='committed')return {changed:true,status:'updated-cleanup-pending',commit,cleanupPending:true}
  if(switched&&journal){
   try{const current=await standby(root,{requireReady:false});if(!current)throw Error('MSI is active; automatic rollback is disabled');await rollback(root,journal,control,current.config,run,fetcher);work=null;journal=null}
   catch(rollbackError){const failure=Error('Application update failed and requires recovery: '+rollbackError.message);failure.cause=error;throw failure}
  }
  throw error
 }finally{
  try{
   if(work&&(!journal||!switched)){await cleanWork(root,work);if(journal)await fs.rm(journalPath(root),{force:true})}
  }finally{await release()}
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const value=name=>{const index=process.argv.indexOf(name);return index<0?undefined:process.argv[index+1]}
 try{const result=await updateApplication({sourceDir:value('--source-dir'),commit:value('--commit')});console.log(JSON.stringify(result))}
 catch(error){console.error(JSON.stringify({status:'failed',message:error.message}));process.exitCode=1}
}
