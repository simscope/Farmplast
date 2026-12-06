import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {run as defaultRun} from './runtime-utils.mjs'

export const HOSTED_WEB_ROOT='E:/SimScopeData/Farmplast/Web'
export const HOSTED_CLOUD_URL='https://eeobivvwjzakbweluwtm.supabase.co'
const TASK='Farmplast-Web',PORT=18650
const sha=value=>crypto.createHash('sha256').update(value).digest('hex')
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value
const journalFile=root=>path.join(root,'private/hosted-update.json')
const present=async file=>fs.lstat(file).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error})
const read=async file=>JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''))
const requireSafe=(condition,message)=>{if(!condition)throw Error(message)}
const inside=(base,file)=>path.resolve(file).startsWith(path.resolve(base)+path.sep)
const ps=value=>"'"+String(value).replaceAll("'","''")+"'"
async function atomicJson(file,value){const temporary=file+'.next';await fs.writeFile(temporary,JSON.stringify(value,null,2)+'\n');await fs.rename(temporary,file)}
async function plainTree(directory){
 const info=await fs.lstat(directory);requireSafe(!info.isSymbolicLink(),'Hosted update refuses reparse points')
 if(info.isDirectory())for(const name of await fs.readdir(directory))await plainTree(path.join(directory,name))
}
async function removeOwned(root,target,kind){
 const absolute=path.resolve(target),parent=path.resolve(root,kind)
 requireSafe(path.dirname(absolute)===parent,'Hosted cleanup escaped its owned directory')
 requireSafe(kind==='releases'||/^hosted-[0-9a-f-]{36}$/.test(path.basename(absolute)),'Unexpected hosted work directory')
 if(!await present(absolute))return
 for(let ancestor=absolute;;ancestor=path.dirname(ancestor)){
  requireSafe(!(await fs.lstat(ancestor)).isSymbolicLink(),'Hosted cleanup refuses a reparse ancestor')
  if(ancestor===path.parse(ancestor).root)break
 }
 await plainTree(absolute);await fs.rm(absolute,{recursive:true,force:false,maxRetries:3,retryDelay:100})
}
export function validateHostedEnvironment(settings){
 requireSafe(settings&&typeof settings==='object'&&!Array.isArray(settings),'Hosted backend settings are unavailable')
 for(const [key,value]of Object.entries(settings))requireSafe(/^(?:VITE_|SACS_|NJ_|PA_|FARMPLAST_)[A-Z0-9_]+$/.test(key)&&typeof value==='string'&&!value.includes('\0'),'Invalid hosted backend setting')
 requireSafe(settings.VITE_SUPABASE_URL===HOSTED_CLOUD_URL&&(!settings.SUPABASE_URL||settings.SUPABASE_URL===HOSTED_CLOUD_URL),'Hosted frontend must use the original Cloud database')
 requireSafe(settings.FARMPLAST_HOST==='127.0.0.1'&&settings.FARMPLAST_PORT===String(PORT),'Unexpected hosted listener binding')
 const key=settings.VITE_SUPABASE_ANON_KEY
 let anon=false
 try{anon=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString()).role==='anon'}catch{}
 requireSafe(typeof key==='string'&&(anon||/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)),'Hosted build requires a public Cloud key, never a service-role key')
 return settings
}
export function hostedBuildEnvironment(base,settings,commit,cache){
 validateHostedEnvironment(settings)
 const safeOs=new Set(['path','pathext','systemroot','windir','comspec','temp','tmp','home','userprofile','appdata','localappdata','programfiles','programfiles(x86)','processor_architecture','number_of_processors'])
 const publicValues=Object.fromEntries(Object.entries(settings).filter(([key])=>key.startsWith('VITE_')))
 for(const key of Object.keys(publicValues))requireSafe(key==='VITE_SUPABASE_ANON_KEY'||!/(?:SECRET|SERVICE_ROLE|PASSWORD|PRIVATE|TOKEN|_KEY$)/i.test(key),'A private value cannot enter a hosted frontend build')
 delete publicValues.VITE_PAYROLL_STANDBY
 return {...Object.fromEntries(Object.entries(base).filter(([key])=>safeOs.has(key.toLowerCase()))),...publicValues,
  VITE_SUPABASE_URL:HOSTED_CLOUD_URL,VITE_SUPABASE_ANON_KEY:settings.VITE_SUPABASE_ANON_KEY,VITE_MSI_FRONTEND_FAILOVER_ENABLED:'1',
  CI:'true',npm_config_cache:cache,npm_config_audit:'false',npm_config_fund:'false',FARMPLAST_SOURCE_COMMIT:commit}
}
export function hostedEnvironmentFingerprint(settings){
 validateHostedEnvironment(settings)
 const publicEnv=hostedBuildEnvironment({},settings,'0'.repeat(40),'unused')
 return sha(JSON.stringify(stable({settings,publicEnv})))
}
export async function getHostedWebStatus({root=HOSTED_WEB_ROOT,commit}={}){
 const settings=validateHostedEnvironment(await read(path.join(root,'private/server-env.json')))
 const active=await read(path.join(root,'runtime/active.json'))
 requireSafe(inside(path.join(root,'releases'),active.path)&&path.dirname(path.resolve(active.path))===path.resolve(root,'releases')&&/^[0-9a-f]{40}$/.test(active.sourceCommit||''),'Invalid selected hosted release')
 const environmentFingerprint=hostedEnvironmentFingerprint(settings)
 const current=active.sourceCommit===commit&&active.environmentFingerprint===environmentFingerprint
 return {sourceCommit:active.sourceCommit,environmentFingerprint,current,needsUpdate:!current,release:active.path}
}
export async function manageHostedWeb(action,{root=HOSTED_WEB_ROOT,run=defaultRun}={}){
 requireSafe(process.platform==='win32','Hosted task control requires Windows')
 const launcher=path.join(root,'scripts/Run-HostedFarmplast.mjs').replaceAll('/','\\')
 const script=action==='start'?`$ErrorActionPreference='Stop';Start-ScheduledTask -TaskName ${ps(TASK)}`:
  `$ErrorActionPreference='Stop';$owners=@(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue|Select-Object -ExpandProperty OwningProcess -Unique);foreach($idValue in $owners){$owner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$idValue);if($owner.Name -ine 'node.exe' -or ($owner.CommandLine -replace '/', '\\') -notlike ${ps('*'+launcher+'*')}){throw 'Unexpected owner of hosted web port'}};Stop-ScheduledTask -TaskName ${ps(TASK)};foreach($idValue in $owners){if(Get-Process -Id $idValue -ErrorAction SilentlyContinue){Stop-Process -Id $idValue}}`
 await run('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{noOutput:true})
}
async function removeBuildInputs(directory){
 for(const entry of await fs.readdir(directory,{withFileTypes:true})){
  const file=path.join(directory,entry.name);requireSafe(!entry.isSymbolicLink(),'Source contains a link')
  if(['node_modules','dist','.git','.npm-cache'].includes(entry.name)||entry.name.startsWith('.env')||entry.name==='cloud.env')await fs.rm(file,{recursive:true,force:true})
  else if(entry.isDirectory())await removeBuildInputs(file)
 }
}
async function collectHashes(directory,prefix=''){
 const result={}
 for(const item of (await fs.readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  requireSafe(!item.isSymbolicLink(),'Hosted artifact contains a link')
  const relative=prefix?prefix+'/'+item.name:item.name,full=path.join(directory,item.name)
  if(item.isDirectory())Object.assign(result,await collectHashes(full,relative));else if(item.isFile())result[relative]=sha(await fs.readFile(full));else throw Error('Unsupported hosted artifact')
 }
 return result
}
async function validateCandidate(release,commit,settings){
 const web=path.join(release,'client/dist'),version=await read(path.join(web,'version.json')),html=await fs.readFile(path.join(web,'index.html'),'utf8')
 requireSafe(version.schema===1&&version.repository==='simscope/Farmplast'&&version.branch==='main'&&version.applicationCommit===commit,'Hosted build version differs from exact source commit')
 const assets=[...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(match=>match[1]).filter(value=>!value.startsWith('data:'))
 requireSafe(assets.some(asset=>/\.js(?:[?#]|$)/.test(asset)),'Hosted page has no JavaScript entry')
 const files=await collectHashes(web)
 for(const asset of assets){requireSafe(!/^(?:[a-z]+:|\/\/)/i.test(asset),'External hosted build asset');const file=asset.replace(/^\//,'').split(/[?#]/)[0];requireSafe(files[file]&&inside(web,path.resolve(web,file)),'Hosted build references an unsafe or missing asset')}
 const scripts=(await Promise.all(Object.keys(files).filter(file=>file.endsWith('.js')).map(file=>fs.readFile(path.join(web,file),'utf8')))).join('\n')
 requireSafe(scripts.includes(HOSTED_CLOUD_URL)&&scripts.includes(settings.VITE_SUPABASE_ANON_KEY),'Hosted UI was not built for Cloud')
 for(const [key,value]of Object.entries(settings))if(!key.startsWith('VITE_')&&/(?:SECRET|SERVICE_ROLE|PASSWORD|PRIVATE|TOKEN|_KEY$)/i.test(key)&&value.length>=16)requireSafe(!scripts.includes(value),'Private backend configuration appeared in the browser bundle')
 return {schema:1,sourceCommit:commit,environmentFingerprint:hostedEnvironmentFingerprint(settings),files,entryAssets:assets}
}

async function waitHostedHealth(fetcher,commit,{routes=11,environmentFingerprint}={}){
 const base='http://127.0.0.1:'+PORT
 let last
 for(let attempt=0;attempt<20;attempt++){
  try{
   const response=await fetcher(base+'/healthz',{signal:AbortSignal.timeout(5000)}),health=await response.json()
   requireSafe(response.ok&&health.status==='ok'&&health.hosting==='msi-node'&&health.sourceCommit===commit&&(!routes||health.apiRouteCount===routes)&&health.assetsReady===true&&Array.isArray(health.missingRequired)&&health.missingRequired.length===0&&(!environmentFingerprint||health.environmentFingerprint===environmentFingerprint),'Hosted health/version/API routes do not match the candidate')
   return health
  }catch(error){last=error}
  if(attempt<19)await new Promise(resolve=>setTimeout(resolve,500))
 }
 throw last
}
export async function verifyHostedWeb({root=HOSTED_WEB_ROOT,commit,fetcher=fetch,manifest,readOnlyToken}={}){
 const active=await read(path.join(root,'runtime/active.json')),settings=validateHostedEnvironment(await read(path.join(root,'private/server-env.json')))
 requireSafe(active.sourceCommit===commit,'Selected Cloud UI version changed')
 const release=path.resolve(active.path)
 requireSafe(path.dirname(release)===path.resolve(root,'releases'),'Unexpected selected hosted path')
 manifest ||= await read(path.join(release,'hosted-release.json'))
 const base='http://127.0.0.1:'+PORT
 await waitHostedHealth(fetcher,commit,{environmentFingerprint:active.environmentFingerprint})
 const version=await fetcher(base+'/version',{signal:AbortSignal.timeout(10000)}).then(response=>response.json())
 requireSafe(version.sourceCommit===commit&&version.environmentFingerprint===active.environmentFingerprint,'Hosted version endpoint disagrees')
 const index=await fetcher(base+'/',{signal:AbortSignal.timeout(10000)});requireSafe(index.ok,'Hosted page unavailable');const html=await index.text()
 for(const asset of manifest.entryAssets){
  requireSafe(html.includes(asset),'Hosted server returned an older page')
  const response=await fetcher(base+'/'+asset.replace(/^\//,''),{signal:AbortSignal.timeout(10000)})
  requireSafe(response.ok&&sha(Buffer.from(await response.arrayBuffer()))===manifest.files[asset.replace(/^\//,'').split(/[?#]/)[0]],'Hosted server returned an incorrect asset')
 }
 const body=JSON.stringify({address:{street:'1 Synthetic Road',city:'Muncy',state:'PA',zip:'17756'}})
 for(const authorization of [null,'Bearer invalid.jwt.signature']){
  const response=await fetcher(base+'/api/pa-tax-lookup',{method:'POST',headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})},body,signal:AbortSignal.timeout(15000)})
  requireSafe(response.status===401,'Hosted API must reject missing/invalid user JWT before any tax lookup')
 }
 const handoffAccept=await fetcher(base+'/__farmplast__/failover/accept',{signal:AbortSignal.timeout(10000)})
 requireSafe(handoffAccept.status===405,'Hosted session receiver must not accept an anonymous GET')
 const blockedSession=await fetcher(base+'/__farmplast__/failover/session',{signal:AbortSignal.timeout(10000)})
 requireSafe(blockedSession.status===403,'Hosted session route must reject missing same-origin fetch metadata')
 const emptySession=await fetcher(base+'/__farmplast__/failover/session',{headers:{'Sec-Fetch-Site':'same-origin'},signal:AbortSignal.timeout(10000)})
 requireSafe(emptySession.status===204,'Anonymous same-origin session probe must not return credentials')
 const token=readOnlyToken||settings.FARMPLAST_SERVICE_ROLE_KEY||settings.SUPABASE_SERVICE_ROLE_KEY
 requireSafe(token,'A Cloud read-only acceptance credential is required')
 const response=await fetcher(HOSTED_CLOUD_URL+'/rest/v1/employee_payments?select=id&limit=0',{headers:{apikey:settings.VITE_SUPABASE_ANON_KEY,Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)})
 requireSafe(response.ok&&Array.isArray(await response.json()),'Cloud JWT read-only acceptance failed')
 requireSafe(hostedEnvironmentFingerprint(settings)===active.environmentFingerprint,'Hosted backend settings changed during verification')
 return {verifiedAt:new Date().toISOString(),sourceCommit:commit,environmentFingerprint:active.environmentFingerprint,cloudDatabase:true,assetsVerified:true,jwtRejections:2,handoffAnonymousVerified:true,cloudReadOnlyVerified:true,apiRouteCount:11}
}

async function validJournal(root,journal){
 requireSafe(journal?.schema===1&&/^[0-9a-f]{40}$/.test(journal.commit||'')&&/^hosted-[0-9a-f-]{36}$/.test(path.basename(journal.work||''))&&path.dirname(path.resolve(journal.work))===path.resolve(root,'work'),'Invalid hosted recovery journal')
 requireSafe(['building','switching','verifying','verified','committed'].includes(journal.phase),'Unknown hosted recovery phase')
 requireSafe(path.dirname(path.resolve(journal.candidate))===path.resolve(root,'releases')&&path.basename(journal.candidate).startsWith('cloud-'+journal.commit.slice(0,12)+'-'),'Unsafe hosted candidate release')
 requireSafe(journal.launcherBackup===path.join(journal.work,'before-launcher.mjs'),'Unsafe hosted launcher recovery path')
}
async function pruneHosted(root,current){
 requireSafe(path.dirname(path.resolve(current))===path.resolve(root,'releases'),'Hosted current release escaped its root')
 for(const item of await fs.readdir(path.join(root,'releases'),{withFileTypes:true})){
  const selected=await read(path.join(root,'runtime/active.json'));requireSafe(path.resolve(selected.path)===path.resolve(current),'Hosted selection changed before release cleanup')
  const target=path.join(root,'releases',item.name)
  if(path.resolve(target)===path.resolve(current))continue
  if(item.isDirectory()&&await present(path.join(target,'hosting/server.mjs'))&&await present(path.join(target,'client/dist/index.html')))await removeOwned(root,target,'releases')
 }
}
async function rollbackHosted(root,journal,control,run,fetcher){
 await validJournal(root,journal)
 requireSafe(path.dirname(path.resolve(journal.previous.path))===path.resolve(root,'releases')&&await present(path.join(journal.previous.path,'hosting/server.mjs')),'Original hosted release is unavailable; retain the recovery journal')
 await control('stop',{root,run})
 await atomicJson(path.join(root,'runtime/active.json'),journal.previous)
 if(await present(journal.launcherBackup))await fs.copyFile(journal.launcherBackup,path.join(root,'scripts/Run-HostedFarmplast.mjs'))
 await control('start',{root,run})
 await waitHostedHealth(fetcher,journal.previous.sourceCommit,{routes:null,environmentFingerprint:journal.previous.environmentFingerprint})
 await removeOwned(root,journal.candidate,'releases');await removeOwned(root,journal.work,'work');await fs.unlink(journalFile(root))
}
async function acquire(root){
 const file=path.join(root,'private/hosted-update.lock')
 let handle
 try{handle=await fs.open(file,'wx')}catch(error){
  if(error.code!=='EEXIST')throw error
  const lock=await read(file);let dead=false
  if(Number.isSafeInteger(lock.pid)&&lock.pid>0){try{process.kill(lock.pid,0)}catch(failure){dead=failure.code==='ESRCH'}}
  requireSafe(dead,'Hosted update is already running');await fs.unlink(file);handle=await fs.open(file,'wx')
 }
 await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}))
 return async()=>{await handle.close();await fs.unlink(file)}
}
export async function recoverHostedWeb({root=HOSTED_WEB_ROOT,run=defaultRun,manageTask:control=manageHostedWeb,verify=verifyHostedWeb,fetcher=fetch}={}){
 if(!await present(journalFile(root)))return {recovered:false}
 const release=await acquire(root)
 try{
  const journal=await read(journalFile(root));await validJournal(root,journal)
  if(journal.phase==='building'){
   await removeOwned(root,journal.candidate,'releases');await removeOwned(root,journal.work,'work');await fs.unlink(journalFile(root));return {recovered:true,status:'discarded-build'}
  }
  if(journal.phase==='committed'){
   // The previous release may already have been removed. A temporary network
   // or health failure must retain this accepted selection and retry cleanup.
   await verify({root,commit:journal.commit,fetcher})
   await pruneHosted(root,journal.candidate);await removeOwned(root,journal.work,'work');await fs.unlink(journalFile(root));return {recovered:true,status:'finalized'}
  }
  if(journal.phase==='verified'){
   try{await verify({root,commit:journal.commit,fetcher})}catch{await rollbackHosted(root,journal,control,run,fetcher);return {recovered:true,status:'rolled-back'}}
   journal.phase='committed';await atomicJson(journalFile(root),journal)
   await pruneHosted(root,journal.candidate);await removeOwned(root,journal.work,'work');await fs.unlink(journalFile(root));return {recovered:true,status:'finalized'}
  }
  await rollbackHosted(root,journal,control,run,fetcher);return {recovered:true,status:'rolled-back'}
 }finally{await release()}
}
export async function updateHostedWeb({sourceDir,commit,root=HOSTED_WEB_ROOT,run=defaultRun,fetcher=fetch,manageTask:control=manageHostedWeb,verify=verifyHostedWeb,grantRead,git=process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git',tar=process.platform==='win32'?'C:/Windows/System32/tar.exe':'tar',npmCli=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')}={}){
 requireSafe(/^[0-9a-f]{40}$/.test(commit||''),'Hosted update requires the exact full published commit')
 await recoverHostedWeb({root,run,fetcher,manageTask:control,verify})
 const releaseLock=await acquire(root);let journal
 try{
  const settings=validateHostedEnvironment(await read(path.join(root,'private/server-env.json'))),status=await getHostedWebStatus({root,commit})
  if(!status.needsUpdate){await verify({root,commit,fetcher});await pruneHosted(root,status.release);return {changed:false,status:'already-current',sourceCommit:commit,environmentFingerprint:status.environmentFingerprint}}
  requireSafe(sourceDir&&(await fs.stat(sourceDir)).isDirectory(),'An isolated exact source checkout is required')
  requireSafe((await run(git,['-C',sourceDir,'rev-parse','HEAD'])).trim()===commit,'Hosted source checkout differs from published commit')
  const tree=await run(git,['-C',sourceDir,'ls-tree','-r','-z',commit,'--','client','hosting','operations/msi/Run-HostedFarmplast.mjs'])
  for(const entry of tree.split('\0').filter(Boolean))requireSafe(/^(100644|100755) blob [0-9a-f]{40}\t(?:client\/|hosting\/|operations\/msi\/Run-HostedFarmplast\.mjs$)/.test(entry),'Unsupported linked hosted source entry')
  const work=path.join(root,'work','hosted-'+crypto.randomUUID()),candidate=path.join(root,'releases','cloud-'+commit.slice(0,12)+'-'+crypto.randomUUID())
  await fs.mkdir(work,{recursive:true})
  journal={schema:1,work,candidate,commit,phase:'building',previous:await read(path.join(root,'runtime/active.json')),launcherBackup:path.join(work,'before-launcher.mjs')}
  await atomicJson(journalFile(root),journal)
  const checkout=path.join(work,'source'),archive=path.join(work,'source.tar');await fs.mkdir(checkout)
  await run(git,['-C',sourceDir,'archive','--format=tar','--output='+archive,commit,'client','hosting','operations/msi/Run-HostedFarmplast.mjs'])
  await run(tar,['-xf',archive,'-C',checkout]);await removeBuildInputs(checkout)
  const client=path.join(checkout,'client'),lock=await read(path.join(client,'package-lock.json'))
  requireSafe(lock.lockfileVersion===3&&lock.packages?.[''],'Hosted dependencies require a committed lockfile')
  const env=hostedBuildEnvironment(process.env,settings,commit,path.join(work,'npm-cache'))
  await run(process.execPath,[npmCli,'ci','--no-audit','--no-fund'],{cwd:client,env,noOutput:true})
  await run(process.execPath,[npmCli,'run','build'],{cwd:client,env,noOutput:true})
  await run(process.execPath,[npmCli,'prune','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:client,env,noOutput:true})
  for(const file of [path.join(checkout,'hosting/server.mjs'),path.join(checkout,'operations/msi/Run-HostedFarmplast.mjs')])await run(process.execPath,['--check',file])
  const smoke=`const m=await import(${JSON.stringify(pathToFileURL(path.join(checkout,'hosting/server.mjs')).href)});if(typeof m.createFarmplastServer!=='function'||m.API_NAMES.length!==11)throw Error('Missing hosted server exports');for(const name of m.API_NAMES)await import(new URL('../client/api/'+name+'.js',${JSON.stringify(pathToFileURL(path.join(checkout,'hosting/server.mjs')).href)}));`
  await run(process.execPath,['--input-type=module','-e',smoke],{env:{...env,...settings,FARMPLAST_RELEASE_COMMIT:commit},noOutput:true})
  const manifest=await validateCandidate(checkout,commit,settings)
  requireSafe(hostedEnvironmentFingerprint(await read(path.join(root,'private/server-env.json')))===status.environmentFingerprint,'Hosted backend settings changed while building')
  await fs.mkdir(candidate);for(const directory of ['client','hosting'])await fs.rename(path.join(checkout,directory),path.join(candidate,directory))
  await fs.writeFile(path.join(candidate,'hosted-release.json'),JSON.stringify(manifest,null,2)+'\n')
  await fs.copyFile(path.join(root,'scripts/Run-HostedFarmplast.mjs'),journal.launcherBackup)
  if(grantRead)await grantRead(candidate)
  else if(process.platform==='win32')await run('icacls.exe',[candidate,'/grant','*S-1-5-19:(OI)(CI)RX','/T','/C','/Q'],{noOutput:true})
  journal.phase='switching';await atomicJson(journalFile(root),journal)
  await control('stop',{root,run})
  await fs.copyFile(path.join(checkout,'operations/msi/Run-HostedFarmplast.mjs'),path.join(root,'scripts/Run-HostedFarmplast.mjs'))
  await atomicJson(path.join(root,'runtime/active.json'),{path:candidate,sourceCommit:commit,environmentFingerprint:status.environmentFingerprint,updatedAt:new Date().toISOString(),cloudDatabase:HOSTED_CLOUD_URL})
  await control('start',{root,run})
  journal.phase='verifying';await atomicJson(journalFile(root),journal)
  const acceptance=await verify({root,commit,fetcher,manifest})
  journal.phase='verified';await atomicJson(journalFile(root),journal)
  await atomicJson(path.join(root,'runtime/hosted-acceptance.json'),acceptance)
  journal.phase='committed';await atomicJson(journalFile(root),journal)
  await pruneHosted(root,candidate);await removeOwned(root,work,'work');await fs.unlink(journalFile(root));journal=null
  return {changed:true,status:'updated',sourceCommit:commit,environmentFingerprint:status.environmentFingerprint,release:candidate}
 }catch(error){
  if(journal){
   if(journal.phase==='building'){await removeOwned(root,journal.candidate,'releases');await removeOwned(root,journal.work,'work');await fs.unlink(journalFile(root))}
   else if(!['verified','committed'].includes(journal.phase))await rollbackHosted(root,journal,control,run,fetcher)
  }
  throw error
 }finally{await releaseLock()}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const commit=process.argv[process.argv.indexOf('--commit')+1],sourceDir=process.argv[process.argv.indexOf('--source')+1];console.log(JSON.stringify(await updateHostedWeb({commit,sourceDir})))}
 catch{console.error(JSON.stringify({status:'failed',message:'Cloud hosted update failed; the previous selection or recovery journal was retained.'}));process.exitCode=1}
}
