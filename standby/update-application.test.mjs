import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {pathToFileURL} from 'node:url'
import {updateApplication,recoverApplication,finalizeApplication,applicationBuildEnv} from './update-application.mjs'

const oldCommit='1'.repeat(40),commit='2'.repeat(40)
const execute=promisify(execFile)
const json=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(value))}
const text=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,value)}
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'))
const present=async file=>fs.access(file).then(()=>true,()=>false)
async function fixture(t,options={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-application-test-')),root=path.join(directory,'standby'),sourceDir=path.join(directory,'source')
 t.after(async()=>{assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('farmplast-application-test-'));await fs.rm(directory,{recursive:true,force:true})})
 await json(path.join(root,'config.json'),{project:'eeobivvwjzakbweluwtm',clusterName:'farmplast-payroll-standby',mode:options.active?'active':'standby',url:'https://msi.invalid:9444',gatewayPort:18640})
 await json(path.join(root,'runtime/status.json'),{mode:options.active?'active':'standby',ready:true,generation:'original-database'})
 await json(path.join(root,'runtime/public-build.json'),{url:'https://msi.invalid:9444',anonKey:'MSI-OWN-PUBLIC-KEY',applicationCommit:options.current?commit:oldCommit,preservedField:'untouched'})
 await json(path.join(root,'runtime/application-release.json'),{applicationCommit:oldCommit})
 await json(path.join(root,'private/credentials.json'),{serviceKey:'MSI-PRIVATE-SERVICE-KEY',jwtSecret:'MSI-PRIVATE-JWT-SECRET'})
 await text(path.join(root,'private/cloud.env'),'CLOUD_PRIVATE=never-touch')
 await text(path.join(root,'runtime/server-env.json'),'PRIVATE_SERVER_ENV=never-touch')
 await text(path.join(root,'scripts/gateway.mjs'),'original-gateway')
 await text(path.join(root,'runtime/web/index.html'),'original-web')
 await text(path.join(root,'app/client/server/handler.mjs'),'original-client-server')
 await text(path.join(root,'app/standby/api-handler.mjs'),'original-api-handler')
 await text(path.join(root,'app/standby/node_modules/original-dep/index.js'),'original-server-dependency')
 await text(path.join(root,'app/node_modules/original-root-dep/index.js'),'original-root-dependency')
 await json(path.join(root,'app/package.json'),{name:'original-root-package',type:'module'})
 await json(path.join(root,'app/package-lock.json'),{name:'original-root-lock',lockfileVersion:3})
 await fs.mkdir(path.join(root,'work'),{recursive:true})
 for(const name of ['client','standby']){
  await json(path.join(sourceDir,name,'package.json'),{name,type:'module',scripts:{build:'vite build'}})
  await json(path.join(sourceDir,name,'package-lock.json'),{name,lockfileVersion:3,packages:{'':{name}}})
 }
 await text(path.join(sourceDir,'client/src/utils/current.js'),'new-client-source')
 await text(path.join(sourceDir,'client/server/handler.mjs'),'new-client-server')
 await text(path.join(sourceDir,'client/.env.production'),'VITE_SUPABASE_ANON_KEY=CLOUD-KEY-TO-REMOVE')
 await text(path.join(sourceDir,'client/node_modules/untracked-secret'),'do-not-copy')
 await text(path.join(sourceDir,'standby/gateway.mjs'),'new-gateway')
 await text(path.join(sourceDir,'standby/api-handler.mjs'),'new-api-handler')
 if(options.realServerSmoke){
  await text(path.join(sourceDir,'client/server/handler.mjs'),"import {sdkVersion} from 'new-dependency'; if(sdkVersion!=='candidate')throw Error('Mixed server dependency'); export const handleApi=()=>sdkVersion")
  await text(path.join(sourceDir,'standby/api-handler.mjs'),"export {handleApi} from '../client/server/handler.mjs'")
  await text(path.join(sourceDir,'standby/gateway.mjs'),"export const createGateway=()=>{}; export const restDecision=(method,path)=>['list_printed_checks','get_printed_check_details','get_archived_check_reconstruction'].some(name=>path.endsWith('/'+name))?'proxy':'blocked'")
 }
 const calls=[],controls=[]
 const run=async(exe,args,settings={})=>{
  calls.push({exe,args,cwd:settings.cwd,env:settings.env})
  if(args.includes('rev-parse'))return options.wrongCommit?oldCommit:commit
  if(args.includes('ls-tree'))return options.link?'120000 blob '+commit+'\tclient/link\0':'100644 blob '+commit+'\tclient/package.json\0'
  if(args.includes('archive'))return ''
  if(args[0]==='-xf'){
   const output=args[args.indexOf('-C')+1]
   for(const name of ['client','standby'])await fs.cp(path.join(sourceDir,name),path.join(output,name),{recursive:true})
   return ''
  }
  if(args[1]==='ci'){
   assert.equal(settings.env.npm_config_cache.startsWith(path.join(root,'work','application-')),true)
   assert.equal(settings.env.VITE_SUPABASE_URL,'https://msi.invalid:9444/supabase')
   assert.equal(settings.env.VITE_SUPABASE_ANON_KEY,'MSI-OWN-PUBLIC-KEY')
   assert.equal(settings.env.VITE_PAYROLL_STANDBY,'1');assert.equal(settings.env.FARMPLAST_SOURCE_COMMIT,commit)
   assert.equal(await present(path.join(settings.cwd,'.env.production')),false)
   if(options.buildFailure)throw Error('Synthetic npm failure')
   await text(path.join(settings.cwd,'node_modules/new-dependency/index.js'),options.realServerSmoke?`exports.sdkVersion=${JSON.stringify(options.badDependency?'stale':'candidate')}`:'new-installed-dependency')
   await text(path.join(settings.env.npm_config_cache,'content'),'temporary npm cache')
   return ''
  }
  if(args[1]==='run'&&args[2]==='build'){
   await text(path.join(settings.cwd,'dist/index.html'),'<script type="module" src="/assets/current.js"></script>')
   await text(path.join(settings.cwd,'dist/assets/current.js'),`const url=${JSON.stringify(settings.env.VITE_SUPABASE_URL)},key=${JSON.stringify(settings.env.VITE_SUPABASE_ANON_KEY)};`)
   await json(path.join(settings.cwd,'dist/version.json'),{schema:1,applicationCommit:options.badVersion?oldCommit:commit,repository:'simscope/Farmplast',branch:'main'})
  }
  if(args[0]==='--input-type=module'){
   assert.ok(args[2].includes('/candidate/app/standby/api-handler.mjs'))
   const candidatePath=(await fs.readdir(path.join(root,'work'))).find(name=>name.startsWith('application-'))
   assert.equal(await present(path.join(root,'work',candidatePath,'candidate/app/client/node_modules')),false)
   assert.equal(await present(path.join(root,'work',candidatePath,'candidate/app/standby/node_modules')),false)
   assert.equal(await present(path.join(root,'work',candidatePath,'candidate/app/node_modules/new-dependency/index.js')),true)
   if(options.realServerSmoke)await execute(exe,args,{env:settings.env,windowsHide:true})
  }
  return ''
 }
 const manageGateway=async action=>{controls.push(action);if(options.startFailure&&action==='start'&&controls.filter(x=>x==='start').length===1)throw Error('Synthetic task start failure')}
 const fetcher=async url=>{
  const route=new URL(url).pathname
  if(route==='/healthz'){const build=await read(path.join(root,'runtime/public-build.json')),status=await read(path.join(root,'runtime/status.json'));return Response.json({ready:status.ready,mode:status.mode,applicationCommit:options.rollbackHealthFailure&&build.applicationCommit===oldCommit?commit:build.applicationCommit})}
  if(route==='/')return new Response(await fs.readFile(path.join(root,'runtime/web/index.html')))
  if(route==='/assets/current.js')return new Response(options.badServedAsset?'stale asset':await fs.readFile(path.join(root,'runtime/web/assets/current.js')))
  throw Error('Unexpected synthetic endpoint')
 }
 const verifyRelease=async({commit:actual})=>{assert.equal(actual,commit);assert.equal((await read(path.join(root,'runtime/public-build.json'))).applicationCommit,commit);if(options.verifyFailure)throw Error('Synthetic read RPC acceptance failure')}
 return {root,sourceDir,calls,controls,run,manageGateway,fetcher,verifyRelease,options}
}
async function assertOriginal(root){
 assert.equal(await fs.readFile(path.join(root,'runtime/web/index.html'),'utf8'),'original-web')
 assert.equal(await fs.readFile(path.join(root,'app/client/server/handler.mjs'),'utf8'),'original-client-server')
 assert.equal(await fs.readFile(path.join(root,'app/standby/api-handler.mjs'),'utf8'),'original-api-handler')
 assert.equal(await fs.readFile(path.join(root,'scripts/gateway.mjs'),'utf8'),'original-gateway')
 assert.equal((await read(path.join(root,'runtime/public-build.json'))).applicationCommit,oldCommit)
 assert.equal(await fs.readFile(path.join(root,'app/node_modules/original-root-dep/index.js'),'utf8'),'original-root-dependency')
 assert.equal((await read(path.join(root,'app/package.json'))).name,'original-root-package')
 assert.equal((await read(path.join(root,'app/package-lock.json'))).name,'original-root-lock')
}
async function assertPrivateUnchanged(root){
 assert.deepEqual(await read(path.join(root,'private/credentials.json')),{serviceKey:'MSI-PRIVATE-SERVICE-KEY',jwtSecret:'MSI-PRIVATE-JWT-SECRET'})
 assert.equal(await fs.readFile(path.join(root,'private/cloud.env'),'utf8'),'CLOUD_PRIVATE=never-touch')
 assert.equal(await fs.readFile(path.join(root,'runtime/server-env.json'),'utf8'),'PRIVATE_SERVER_ENV=never-touch')
 assert.equal((await read(path.join(root,'runtime/status.json'))).generation,'original-database')
}

test('same working commit and active MSI never install dependencies or restart gateway',async t=>{
 for(const options of [{current:true},{active:true}]){
  const f=await fixture(t,options),result=await updateApplication({...f,commit})
  assert.equal(result.changed,false);assert.equal(f.calls.length,0);assert.deepEqual(f.controls,[])
  await assertPrivateUnchanged(f.root)
 }
})
test('new commit builds with own MSI settings, swaps all runtime pieces, validates and removes staging/cache/old dependencies',async t=>{
 const f=await fixture(t),result=await updateApplication({...f,commit})
 assert.equal(result.changed,true);assert.equal(result.status,'updated')
 assert.deepEqual(f.controls,['stop','start'])
 assert.equal(await fs.readFile(path.join(f.root,'app/client/server/handler.mjs'),'utf8'),'new-client-server')
 assert.equal(await fs.readFile(path.join(f.root,'app/client/src/utils/current.js'),'utf8'),'new-client-source')
 assert.equal(await fs.readFile(path.join(f.root,'app/standby/api-handler.mjs'),'utf8'),'new-api-handler')
 assert.equal(await present(path.join(f.root,'app/node_modules/new-dependency/index.js')),true)
 assert.equal(await present(path.join(f.root,'app/standby/node_modules')),false)
 assert.equal(await present(path.join(f.root,'app/node_modules/original-root-dep')),false)
 assert.equal((await read(path.join(f.root,'app/package.json'))).name,'standby')
 assert.equal((await read(path.join(f.root,'app/package-lock.json'))).name,'standby')
 assert.equal(await present(path.join(f.root,'app/standby/node_modules/original-dep')),false)
 assert.equal(await present(path.join(f.root,'app/client/node_modules')),false)
 assert.equal(await present(path.join(f.root,'app/client/.env.production')),false)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
 assert.equal(await present(path.join(f.root,'private/application-update.json')),false)
 const build=await read(path.join(f.root,'runtime/public-build.json'));assert.equal(build.applicationCommit,commit);assert.equal(build.preservedField,'untouched');assert.equal(build.anonKey,'MSI-OWN-PUBLIC-KEY')
 await assertPrivateUnchanged(f.root)
})
test('post-stage server smoke resolves client/server imports from the candidate app-root dependencies without any client install',async t=>{
 const f=await fixture(t,{realServerSmoke:true})
 assert.equal((await updateApplication({...f,commit})).status,'updated')
 const {stdout}=await execute(process.execPath,['--input-type=module','--eval',`const {handleApi}=await import(${JSON.stringify(pathToFileURL(path.join(f.root,'app/standby/api-handler.mjs')).href)});console.log(handleApi())`],{windowsHide:true})
 assert.equal(stdout.trim(),'candidate')
})
test('build, source and bundle validation failures preserve current application without stopping gateway',async t=>{
 for(const options of [{buildFailure:true},{wrongCommit:true},{link:true},{badVersion:true},{realServerSmoke:true,badDependency:true}]){
  const f=await fixture(t,options)
  await assert.rejects(updateApplication({...f,commit}))
  await assertOriginal(f.root);await assertPrivateUnchanged(f.root);assert.deepEqual(f.controls,[])
  assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[]);assert.equal(await present(path.join(f.root,'private/refresh.lock')),false)
 }
})
test('failed gateway start, served asset mismatch or read RPC verification rolls back web/app/gateway/build as a unit',async t=>{
 for(const options of [{startFailure:true},{badServedAsset:true},{verifyFailure:true}]){
  const f=await fixture(t,options)
  await assert.rejects(updateApplication({...f,commit}))
  await assertOriginal(f.root);await assertPrivateUnchanged(f.root)
  assert.deepEqual(f.controls,['stop','start','stop','start'])
  assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
  assert.equal(await present(path.join(f.root,'private/application-update.json')),false)
 }
})
test('outer transaction can defer finalization and recover the old app after later verification failure',async t=>{
 const f=await fixture(t),result=await updateApplication({...f,commit,deferFinalize:true})
 assert.equal(result.status,'verified-awaiting-finalization')
 assert.equal((await read(path.join(f.root,'private/application-update.json'))).phase,'verified')
 const recovery=await recoverApplication(f)
 assert.equal(recovery.status,'rolled-back');await assertOriginal(f.root)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
})
test('finalizing an accepted outer transaction removes rollback and cannot revert the new application on a later recovery run',async t=>{
 const f=await fixture(t);await updateApplication({...f,commit,deferFinalize:true})
 assert.equal((await finalizeApplication({root:f.root,commit})).finalized,true)
 assert.equal((await recoverApplication(f)).recovered,false)
 assert.equal((await read(path.join(f.root,'runtime/public-build.json'))).applicationCommit,commit)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
})
test('app recovery precedes database recovery without requiring database readiness, while new updates still fail closed',async t=>{
 const f=await fixture(t);await updateApplication({...f,commit,deferFinalize:true})
 const statusFile=path.join(f.root,'runtime/status.json'),status=await read(statusFile)
 await json(statusFile,{...status,ready:false})
 assert.equal((await recoverApplication(f)).status,'rolled-back');await assertOriginal(f.root)
 await assert.rejects(updateApplication({...f,commit}),/database is not ready/)
 await json(statusFile,status);await updateApplication({...f,commit,deferFinalize:true})
 await json(statusFile,{...status,ready:false})
 assert.equal((await finalizeApplication({root:f.root,commit})).finalized,true)
 assert.equal((await read(path.join(f.root,'runtime/public-build.json'))).applicationCommit,commit)
})
test('an unsuccessful rollback gateway start retains its journal until a verified recovery can finish',async t=>{
 const f=await fixture(t,{verifyFailure:true,rollbackHealthFailure:true})
 await assert.rejects(updateApplication({...f,commit}),/requires recovery/)
 await assertOriginal(f.root)
 assert.equal((await read(path.join(f.root,'private/application-update.json'))).phase,'rolling-back')
 assert.equal((await fs.readdir(path.join(f.root,'work'))).length,1)
 f.options.rollbackHealthFailure=false
 assert.equal((await recoverApplication(f)).status,'rolled-back')
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
 assert.equal(await present(path.join(f.root,'private/application-update.json')),false)
})
test('recovery validates all paths before touching a private file and refuses a live refresh lock',async t=>{
 const f=await fixture(t);await updateApplication({...f,commit,deferFinalize:true})
 const file=path.join(f.root,'private/application-update.json'),journal=await read(file)
 journal.entries[0].live=path.join(f.root,'private/credentials.json');await json(file,journal)
 await assert.rejects(recoverApplication(f),/Unsafe application recovery path/);await assertPrivateUnchanged(f.root)
 await json(path.join(f.root,'private/refresh.lock'),{pid:process.pid,operation:'refresh'})
 await assert.rejects(recoverApplication(f),/already running/)
})
test('recovery cleans an interrupted dependency build without restarting a working gateway',async t=>{
 const f=await fixture(t),work=path.join(f.root,'work','application-'+crypto.randomUUID())
 await text(path.join(work,'checkout/client/node_modules/partial'),'partial install')
 await json(path.join(f.root,'private/application-update.json'),{schema:1,id:crypto.randomUUID(),work,commit,previousCommit:oldCommit,phase:'building',entries:[]})
 const result=await recoverApplication(f)
 assert.equal(result.status,'discarded-incomplete-build');assert.deepEqual(f.controls,[]);await assertOriginal(f.root)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
})
test('recovery handles a crash between path renames without per-rename completion flags',async t=>{
 const f=await fixture(t);await updateApplication({...f,commit,deferFinalize:true})
 const file=path.join(f.root,'private/application-update.json'),journal=await read(file)
 // Leave the first two replacements installed, with later originals untouched.
 for(const entry of journal.entries.slice(2)){
  await fs.mkdir(path.dirname(entry.staged),{recursive:true})
  await fs.rename(entry.live,entry.staged);await fs.rename(entry.before,entry.live)
 }
 journal.phase='switching';await json(file,journal)
 await recoverApplication(f);await assertOriginal(f.root);await assertPrivateUnchanged(f.root)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
})
test('committed cleanup recovery retains the accepted application and never restarts or rolls it back',async t=>{
 const f=await fixture(t);await updateApplication({...f,commit,deferFinalize:true})
 const file=path.join(f.root,'private/application-update.json'),journal=await read(file)
 journal.phase='committed';await json(file,journal)
 const controls=[...f.controls],result=await recoverApplication(f)
 assert.equal(result.status,'finished-cleanup');assert.deepEqual(f.controls,controls)
 assert.equal((await read(path.join(f.root,'runtime/public-build.json'))).applicationCommit,commit)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
})
test('only a dead application-owned lock tied to the recovery journal can be reclaimed after reboot',async t=>{
 const f=await fixture(t),work=path.join(f.root,'work','application-'+crypto.randomUUID()),id=crypto.randomUUID()
 await text(path.join(work,'checkout/client/node_modules/partial'),'partial install')
 await json(path.join(f.root,'private/application-update.json'),{schema:1,id,work,commit,previousCommit:oldCommit,phase:'building',entries:[]})
 await json(path.join(f.root,'private/refresh.lock'),{pid:2147483647,id,operation:'application-update',work})
 assert.equal((await recoverApplication(f)).status,'discarded-incomplete-build')
 assert.equal(await present(path.join(f.root,'private/refresh.lock')),false);await assertOriginal(f.root)
})

test('build environment excludes cloud/service credentials and pins the MSI URL/key/source version and private temporary npm cache',()=>{
 const env=applicationBuildEnv({PATH:'tools',SYSTEMROOT:'windows',SUPABASE_SERVICE_ROLE_KEY:'cloud-secret',GITHUB_TOKEN:'unknown-token',VITE_SUPABASE_URL:'cloud-url',VITE_SUPABASE_ANON_KEY:'cloud-key',VERCEL_GIT_COMMIT_SHA:oldCommit},{url:'https://msi.invalid:9444',anonKey:'own-public'},commit,'stage/npm-cache')
 assert.equal(env.PATH,'tools');assert.equal(env.VITE_SUPABASE_URL,'https://msi.invalid:9444/supabase');assert.equal(env.VITE_SUPABASE_ANON_KEY,'own-public');assert.equal(env.FARMPLAST_SOURCE_COMMIT,commit)
 assert.equal(env.SUPABASE_SERVICE_ROLE_KEY,undefined);assert.equal(env.GITHUB_TOKEN,undefined);assert.equal(env.VERCEL_GIT_COMMIT_SHA,undefined);assert.equal(env.npm_config_cache,'stage/npm-cache')
})
