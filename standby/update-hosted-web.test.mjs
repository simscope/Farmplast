import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {updateHostedWeb,recoverHostedWeb,getHostedWebStatus,hostedBuildEnvironment,hostedEnvironmentFingerprint,verifyHostedWeb,HOSTED_CLOUD_URL} from './update-hosted-web.mjs'

const oldCommit='1'.repeat(40),commit='2'.repeat(40)
const anon='eyJhbGciOiJIUzI1NiJ9.'+Buffer.from(JSON.stringify({role:'anon'})).toString('base64url')+'.synthetic'
const json=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(value))}
const text=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,value)}
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'))
const exists=async file=>fs.access(file).then(()=>true,()=>false)
async function fixture(t,options={}){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-hosted-update-')),root=path.join(base,'Web'),sourceDir=path.join(base,'source')
 t.after(async()=>{assert.equal(path.dirname(base),path.resolve(os.tmpdir()));assert.ok(path.basename(base).startsWith('farmplast-hosted-update-'));await fs.rm(base,{recursive:true,force:true})})
 for(const directory of ['work','private','runtime','scripts','releases'])await fs.mkdir(path.join(root,directory),{recursive:true})
 const settings={VITE_SUPABASE_URL:HOSTED_CLOUD_URL,VITE_SUPABASE_ANON_KEY:anon,VITE_SACS_ADMIN_URL:'https://sacs.invalid',FARMPLAST_HOST:'127.0.0.1',FARMPLAST_PORT:'18650',FARMPLAST_SERVICE_ROLE_KEY:'PRIVATE-CLOUD-SERVICE-KEY-ONLY',SACS_FARMPLAST_SYNC_SECRET:'PRIVATE-SACS-SECRET-ONLY'}
 await json(path.join(root,'private/server-env.json'),settings)
 const previous={path:path.join(root,'releases','old-release'),sourceCommit:oldCommit}
 await json(path.join(root,'runtime/active.json'),previous)
 await text(path.join(previous.path,'hosting/server.mjs'),'original-server')
 await text(path.join(previous.path,'client/dist/index.html'),'original-web')
 await text(path.join(root,'scripts/Run-HostedFarmplast.mjs'),'original-launcher')
 await json(path.join(sourceDir,'client/package.json'),{name:'client',type:'module'})
 await json(path.join(sourceDir,'client/package-lock.json'),{lockfileVersion:3,packages:{'':{name:'client'}}})
 await text(path.join(sourceDir,'client/.env.production'),'VITE_SUPABASE_URL=http://wrong-local-database')
 await text(path.join(sourceDir,'client/node_modules/untracked-secret'),'must-not-copy')
 await text(path.join(sourceDir,'client/api/pa-tax-lookup.js'),'export default ()=>{}')
 await text(path.join(sourceDir,'client/server/service.mjs'),'export const source=true')
 await text(path.join(sourceDir,'hosting/server.mjs'),'export const API_NAMES=Array(11);export const createFarmplastServer=()=>{}')
 await text(path.join(sourceDir,'operations/msi/Run-HostedFarmplast.mjs'),'new-launcher')
 const calls=[],controls=[],requests=[]
 const run=async(exe,args,configuration={})=>{
  calls.push({exe,args,...configuration})
  if(args.includes('rev-parse'))return options.wrongCommit?oldCommit:commit
  if(args.includes('ls-tree'))return (options.link?'120000':'100644')+' blob '+commit+'\tclient/package.json\0'
  if(args.includes('archive'))return ''
  if(args[0]==='-xf'){
   const destination=args[args.indexOf('-C')+1]
   for(const directory of ['client','hosting','operations'])await fs.cp(path.join(sourceDir,directory),path.join(destination,directory),{recursive:true})
  }
  if(args[1]==='ci'){
   assert.equal(configuration.env.VITE_SUPABASE_URL,HOSTED_CLOUD_URL)
   assert.equal(configuration.env.VITE_MSI_FRONTEND_FAILOVER_ENABLED,'1')
   assert.equal(Object.hasOwn(configuration.env,'VITE_PAYROLL_STANDBY'),false)
   assert.equal(Object.hasOwn(configuration.env,'FARMPLAST_SERVICE_ROLE_KEY'),false)
   assert.equal(await exists(path.join(configuration.cwd,'.env.production')),false)
   assert.equal(await exists(path.join(configuration.cwd,'node_modules/untracked-secret')),false)
   if(options.buildFailure)throw Error('Synthetic npm failure')
   await text(path.join(configuration.cwd,'node_modules/installed-sdk/index.js'),'new-sdk')
  }
  if(args[1]==='run'&&args[2]==='build'){
   await text(path.join(configuration.cwd,'dist/index.html'),'<script type="module" src="/assets/current.js"></script>')
   await text(path.join(configuration.cwd,'dist/assets/current.js'),JSON.stringify({url:configuration.env.VITE_SUPABASE_URL,key:configuration.env.VITE_SUPABASE_ANON_KEY,receiver:configuration.env.VITE_MSI_FRONTEND_FAILOVER_ENABLED}))
   await json(path.join(configuration.cwd,'dist/version.json'),{schema:1,repository:'simscope/Farmplast',branch:'main',applicationCommit:options.badVersion?oldCommit:commit})
  }
  if(args[0]==='--input-type=module'){
   assert.ok(args[2].includes('m.API_NAMES'))
   assert.equal(configuration.env.FARMPLAST_SERVICE_ROLE_KEY,settings.FARMPLAST_SERVICE_ROLE_KEY,'Private keys are passed only to isolated server import smoke, never npm/Vite')
   if(options.badSdk)throw Error('Synthetic server SDK import failure')
  }
  return ''
 }
 const manageTask=async action=>{controls.push(action);if(options.rollbackFailure&&controls.length===3)throw Error('Synthetic interrupted rollback');if(options.startFailure&&controls.length===2)throw Error('Synthetic task start failure')}
 const fetcher=async(url,configuration={})=>{
  requests.push({url,configuration})
  const route=new URL(url),active=await read(path.join(root,'runtime/active.json'))
  if(route.origin===HOSTED_CLOUD_URL){assert.equal(route.pathname,'/rest/v1/employee_payments');assert.equal(route.search,'?select=id&limit=0');assert.equal(configuration.method,undefined);assert.equal(configuration.headers.Authorization,'Bearer '+settings.FARMPLAST_SERVICE_ROLE_KEY);return Response.json([])}
  assert.equal(route.origin,'http://127.0.0.1:18650')
  if(['/healthz','/version'].includes(route.pathname))return Response.json({status:'ok',hosting:'msi-node',sourceCommit:active.sourceCommit,environmentFingerprint:active.environmentFingerprint,apiRouteCount:active.sourceCommit===oldCommit?10:11,assetsReady:true,missingRequired:[]})
  if(route.pathname==='/')return new Response(await fs.readFile(path.join(active.path,'client/dist/index.html')))
  if(route.pathname==='/assets/current.js')return new Response(options.badAsset?'stale':await fs.readFile(path.join(active.path,'client/dist/assets/current.js')))
  if(route.pathname==='/api/pa-tax-lookup'){assert.equal(configuration.method,'POST');assert.ok(configuration.body.includes('Synthetic'));return Response.json({error:'Signed-in user required'},{status:401})}
  if(route.pathname==='/__farmplast__/failover/accept')return new Response(null,{status:405})
  if(route.pathname==='/__farmplast__/failover/session')return new Response(null,{status:configuration.headers?.['Sec-Fetch-Site']==='same-origin'?204:403})
  throw Error('Unexpected acceptance endpoint')
 }
 return {root,sourceDir,settings,previous,calls,controls,requests,run,manageTask,fetcher,options}
}
const update=f=>updateHostedWeb({...f,commit})
async function original(f){
 assert.deepEqual(await read(path.join(f.root,'runtime/active.json')),f.previous)
 assert.equal(await fs.readFile(path.join(f.root,'scripts/Run-HostedFarmplast.mjs'),'utf8'),'original-launcher')
 assert.equal(await fs.readFile(path.join(f.previous.path,'client/dist/index.html'),'utf8'),'original-web')
 assert.deepEqual(await read(path.join(f.root,'private/server-env.json')),f.settings)
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
 assert.equal(await exists(path.join(f.root,'private/hosted-update.json')),false)
}

test('Cloud hosted update installs exact source+independent SDK, verifies readonly endpoints, preserves secrets and retains only current release',async t=>{
 const f=await fixture(t),result=await update(f)
 assert.equal(result.status,'updated');assert.equal(result.sourceCommit,commit)
 assert.deepEqual(await read(path.join(f.root,'private/server-env.json')),f.settings)
 const active=await read(path.join(f.root,'runtime/active.json'))
 assert.equal(active.sourceCommit,commit);assert.equal(active.cloudDatabase,HOSTED_CLOUD_URL)
 assert.equal(await exists(path.join(active.path,'client/node_modules/installed-sdk/index.js')),true)
 assert.equal(await fs.readFile(path.join(f.root,'scripts/Run-HostedFarmplast.mjs'),'utf8'),'new-launcher')
 assert.deepEqual(await fs.readdir(path.join(f.root,'releases')),[path.basename(active.path)])
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
 assert.deepEqual(f.controls,['stop','start'])
 assert.equal((await getHostedWebStatus({root:f.root,commit})).current,true)
 assert.equal((await update(f)).status,'already-current')
 assert.equal(f.calls.filter(call=>call.args[1]==='ci').length,1)
 assert.equal(f.requests.filter(request=>/reserve_check|confirm_check|employee_payments/.test(request.url)&&request.configuration.method==='POST').length,0)
})

test('same source commit rebuilds after backend/public environment fingerprint changes',async t=>{
 const f=await fixture(t);await update(f)
 const old=(await read(path.join(f.root,'runtime/active.json'))).path
 f.settings.SACS_FARMPLAST_SYNC_SECRET='ROTATED-PRIVATE-SECRET-ONLY'
 await json(path.join(f.root,'private/server-env.json'),f.settings)
 assert.equal((await getHostedWebStatus({root:f.root,commit})).needsUpdate,true)
 await update(f)
 assert.notEqual((await read(path.join(f.root,'runtime/active.json'))).path,old)
 assert.equal(f.calls.filter(call=>call.args[1]==='ci').length,2)
 assert.equal(await exists(old),false)
})

test('bad build, linked source, wrong source revision, version mismatch or incompatible server SDK never switches the live Cloud UI',async t=>{
 for(const issue of ['buildFailure','link','wrongCommit','badVersion','badSdk'])await t.test(issue,async child=>{
  const f=await fixture(child,{[issue]:true})
  await assert.rejects(update(f))
  assert.deepEqual(f.controls,[])
  await original(f)
 })
})

test('failed served asset or readonly JWT acceptance rolls back the selection and launcher before candidate cleanup',async t=>{
 for(const issue of ['badAsset','verifyFailure'])await t.test(issue,async child=>{
  const f=await fixture(child,{[issue]:true})
  if(issue==='verifyFailure')f.verify=async()=>{throw Error('Synthetic readonly acceptance failure')}
  await assert.rejects(update(f))
  await original(f)
  assert.deepEqual(f.controls,['stop','start','stop','start'])
 })
})

test('interrupted switch leaves a journal and exact old release, then recovers without changing private Cloud settings',async t=>{
 const f=await fixture(t,{startFailure:true,rollbackFailure:true})
 await assert.rejects(update(f))
 assert.equal(await exists(path.join(f.root,'private/hosted-update.json')),true)
 f.options.startFailure=false;f.options.rollbackFailure=false
 assert.equal((await recoverHostedWeb({...f})).status,'rolled-back')
 await original(f)
})

test('accepted cleanup crash plus a temporary verification failure never rolls back to a release already pruned',async t=>{
 const f=await fixture(t),obstacle=path.join(f.root,'releases','zz-cleanup-obstacle'),link=path.join(obstacle,'reparse')
 f.verify=async options=>{
  const accepted=await verifyHostedWeb(options)
  await text(path.join(obstacle,'hosting/server.mjs'),'unused-old-server')
  await text(path.join(obstacle,'client/dist/index.html'),'unused-old-web')
  await fs.symlink(path.join(f.root,'private'),link,process.platform==='win32'?'junction':'dir')
  return accepted
 }
 await assert.rejects(update(f),/reparse/)
 const selection=await read(path.join(f.root,'runtime/active.json'))
 assert.equal(selection.sourceCommit,commit)
 assert.equal((await read(path.join(f.root,'private/hosted-update.json'))).phase,'committed','Commit must be durable before irreversible release cleanup')
 // Model an interrupted cleanup after any subset of old copies was deleted.
 if(await exists(f.previous.path))await fs.rm(f.previous.path,{recursive:true})
 const controls=[...f.controls]
 await assert.rejects(recoverHostedWeb({...f,verify:async()=>{throw Error('Temporary readonly verification outage')}}),/Temporary readonly/)
 assert.deepEqual(await read(path.join(f.root,'runtime/active.json')),selection)
 assert.equal((await read(path.join(f.root,'private/hosted-update.json'))).phase,'committed')
 assert.deepEqual(f.controls,controls,'Committed recovery may not stop/repoint the accepted server')
 assert.equal(await exists(f.previous.path),false)
 await fs.unlink(link)
 const recovered=await recoverHostedWeb({...f,verify:verifyHostedWeb})
 assert.equal(recovered.status,'finalized')
 assert.deepEqual(await read(path.join(f.root,'runtime/active.json')),selection)
 assert.equal(await exists(path.join(f.root,'private/hosted-update.json')),false)
 assert.deepEqual(await fs.readdir(path.join(f.root,'releases')),[path.basename(selection.path)])
 assert.deepEqual(await fs.readdir(path.join(f.root,'work')),[])
})

test('build environment rejects local reserve URLs/service keys and strips inherited private settings and STANDBY',()=>{
 const settings={VITE_SUPABASE_URL:HOSTED_CLOUD_URL,VITE_SUPABASE_ANON_KEY:anon,FARMPLAST_HOST:'127.0.0.1',FARMPLAST_PORT:'18650',SACS_FARMPLAST_SYNC_SECRET:'backend-secret'}
 const env=hostedBuildEnvironment({Path:'safe',FARMPLAST_SERVICE_ROLE_KEY:'must-not-inherit',VITE_PAYROLL_STANDBY:'1'},settings,commit,'cache')
 assert.equal(env.VITE_MSI_FRONTEND_FAILOVER_ENABLED,'1');assert.equal(Object.hasOwn(env,'VITE_PAYROLL_STANDBY'),false);assert.equal(Object.hasOwn(env,'SACS_FARMPLAST_SYNC_SECRET'),false)
 assert.throws(()=>hostedBuildEnvironment({}, {...settings,VITE_SUPABASE_URL:'https://msi.invalid/supabase'},commit,'cache'),/original Cloud/)
 const service=anon.replace(Buffer.from(JSON.stringify({role:'anon'})).toString('base64url'),Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url'))
 assert.throws(()=>hostedBuildEnvironment({}, {...settings,VITE_SUPABASE_ANON_KEY:service},commit,'cache'),/public Cloud key/)
 assert.notEqual(hostedEnvironmentFingerprint(settings),hostedEnvironmentFingerprint({...settings,SACS_FARMPLAST_SYNC_SECRET:'rotated'}))
})
