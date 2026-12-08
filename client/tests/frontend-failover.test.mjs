import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs/promises'
import {frontendFailoverUrl,frontendHandoffUrl,startFrontendHealthWatcher,restorePrimaryFrontendSession,initializeFrontendFailover,PRIMARY_FRONTEND_ORIGIN as PRIMARY,MSI_FRONTEND_ORIGIN as MSI,CLOUD_SUPABASE_URL} from '../src/utils/frontendFailover.js'

const source = name => fs.readFile(new URL('../public/'+name,import.meta.url),'utf8')
const tick = () => new Promise(resolve=>setImmediate(resolve))
function windowAt(origin=PRIMARY){
 const listeners={},documentListeners={},frames=[]
 const win={location:{origin,href:origin+'/payroll?week=2026-11-23'},crypto:globalThis.crypto,setTimeout,clearTimeout,navigator:{},document:{visibilityState:'visible',addEventListener:(name,fn)=>{documentListeners[name]=fn},removeEventListener:name=>{delete documentListeners[name]},body:{appendChild:frame=>{frames.push(frame);queueMicrotask(()=>frame.onload?.())}},createElement:()=>({contentWindow:{postMessage(){}},remove(){this.removed=true}})},addEventListener:(name,fn)=>{listeners[name]=fn},removeEventListener:name=>{delete listeners[name]},setInterval:fn=>{win.interval=fn;return 1},clearInterval:()=>{win.cleared=true}}
 return {win,listeners,frames}
}
test('failover destination is fixed to CloudWeb, preserves route/search, removes credentials and never loops from another origin',()=>{
 assert.equal(frontendFailoverUrl(PRIMARY+'/dashboard?week=1&access_token=secret&refreshToken=secret&code=secret#private'),MSI+'/dashboard?week=1')
 assert.equal(new URL(frontendFailoverUrl(PRIMARY+'//evil.invalid/path?next=https://evil.invalid')).origin,MSI)
 assert.equal(frontendFailoverUrl(MSI+'/dashboard'),null)
 assert.equal(frontendFailoverUrl('https://other.invalid/dashboard'),null)
})
test('watcher requires three consecutive failures, resets on healthy version and stops after one redirect',async()=>{
 const {win}=windowAt(),moves=[];let healthy=false,reads=0
 const stop=startFrontendHealthWatcher({window:win,navigate:url=>moves.push(url),fetcher:async()=>{reads++;return Response.json(healthy?{schema:1,repository:'simscope/Farmplast',applicationCommit:'1'.repeat(40)}:{unavailable:true})}})
 await tick();await win.interval();healthy=true;await win.interval();healthy=false;await win.interval();await win.interval();assert.deepEqual(moves,[])
 await win.interval();assert.deepEqual(moves,[frontendHandoffUrl(PRIMARY+'/payroll?week=2026-11-23')]);await win.interval();assert.equal(reads,6)
 stop();assert.equal(win.cleared,true)
})
test('feature and backend guards leave standby/local or unrelated builds untouched',async()=>{
 for(const [origin,enabled,supabaseUrl] of [[PRIMARY,false,CLOUD_SUPABASE_URL],[PRIMARY,true,MSI+'/supabase'],['https://preview.invalid',true,CLOUD_SUPABASE_URL]]){
  const {win}=windowAt(origin);win.navigator.serviceWorker={register:()=>{throw Error('Must not register')}}
  await initializeFrontendFailover({window:win,enabled,supabaseUrl});assert.equal(win.interval,undefined)
 }
})
test('MSI consumes a same-origin one-use session then verifies Cloud user before saving',async()=>{
 const {win}=windowAt(MSI),calls=[]
 const fetcher=async(url,settings)=>{assert.equal(url,'/__farmplast__/failover/session');assert.equal(settings.credentials,'same-origin');assert.equal(settings.cache,'no-store');return Response.json({session:{access_token:'verified-access',refresh_token:'verified-refresh'}})}
 const supabase={auth:{getSession:async()=>({data:{session:null}}),getUser:async token=>{calls.push(['verify',token]);return {data:{user:{id:'cloud-user'}}}},setSession:async session=>{calls.push(['save',session]);return {data:{user:{id:'cloud-user'}}}}}}
 assert.equal(await restorePrimaryFrontendSession({supabase,fetcher,window:win,timeoutMs:1000}),true)
 assert.deepEqual(calls.map(call=>call[0]),['verify','save'])
 calls.length=0;supabase.auth.getUser=async()=>({error:Error('Unverified')})
 assert.equal(await restorePrimaryFrontendSession({supabase,fetcher,window:win,timeoutMs:1000}),false);assert.equal(calls.length,0)
})
test('unresponsive session recovery is bounded and does not save an unverified session',async()=>{
 const {win}=windowAt(MSI);let saves=0
 assert.equal(await restorePrimaryFrontendSession({window:win,fetcher:()=>new Promise(()=>{}),timeoutMs:10,supabase:{auth:{setSession:()=>{saves++}}}}),false)
 assert.equal(saves,0)
})
test('cached top-level primary page sends session only in native fixed-origin POST body and sanitizes return URL',async()=>{
 const forms=[],moves=[],win={};win.parent=win
 const location={origin:PRIMARY,href:PRIMARY+'/employees?periodStart=2026-11-23&access_token=secret#private',replace:url=>moves.push(url)}
 const document={createElement:tag=>tag==='form'?{inputs:[],appendChild(input){this.inputs.push(input)},submit(){forms.push(this)}}:{},body:{appendChild(){}}}
 const localStorage={getItem:key=>{assert.equal(key,'sb-eeobivvwjzakbweluwtm-auth-token');return JSON.stringify({access_token:'cloud-access',refresh_token:'cloud-refresh',privateExtra:'not-shared'})}}
 const script=await source('farmplast-failover-auth.js')
 vm.runInNewContext(script,{URL,location,window:win,document,localStorage})
 assert.equal(forms[0].method,'POST');assert.equal(forms[0].action,MSI+'/__farmplast__/failover/accept')
 assert.deepEqual(Object.fromEntries(forms[0].inputs.map(input=>[input.name,input.value])),{access_token:'cloud-access',refresh_token:'cloud-refresh',return_path:'/employees?periodStart=2026-11-23'})
 assert.deepEqual(moves,[])
 localStorage.getItem=()=>null
 vm.runInNewContext(script,{URL,location,window:win,document,localStorage});assert.deepEqual(moves,[MSI+'/employees?periodStart=2026-11-23'])
 location.href=PRIMARY+'/farmplast-failover-auth.html?return='+encodeURIComponent('https://evil.invalid/steal')
 vm.runInNewContext(script,{URL,location,window:win,document,localStorage});assert.equal(moves.at(-1),MSI+'/')
 win.parent={};vm.runInNewContext(script,{URL,location,window:win,document,localStorage});assert.equal(moves.length,2)
})
async function worker(fetcher){
 const handlers={},cacheFiles=new Map();const cache={addAll:async files=>{for(const file of files)cacheFiles.set(file,new Response(file))},match:async file=>cacheFiles.get(file)?.clone()}
 const context={URL,Response,AbortController,setTimeout,clearTimeout,fetch:fetcher,caches:{open:async()=>cache,keys:async()=>[],delete:async()=>true},self:{location:{origin:PRIMARY,href:PRIMARY+'/farmplast-failover-sw.js?v='+'1'.repeat(40)},addEventListener:(name,fn)=>{handlers[name]=fn},skipWaiting:async()=>{},clients:{claim:async()=>{}}}}
 vm.runInNewContext(await source('farmplast-failover-sw.js'),context)
 return {handlers,cacheFiles}
}
test('worker precaches only bridge scripts, preserves healthy navigation, redirects failed navigation and ignores APIs/assets',async()=>{
 let failureStatus=null;const {handlers,cacheFiles}=await worker(async()=>failureStatus?new Response('outage',{status:failureStatus}):new Response('primary-page'))
 let installation;handlers.install({waitUntil:value=>{installation=value}});await installation;assert.deepEqual([...cacheFiles.keys()],['/farmplast-failover-auth.html','/farmplast-failover-auth.js'])
 const request={url:PRIMARY+'/payroll?week=1&token=secret',method:'GET',mode:'navigate'}
 let pending;handlers.fetch({request,respondWith:value=>{pending=value}});assert.equal(await (await pending).text(),'primary-page')
 for(const status of [503,404,410]){failureStatus=status;handlers.fetch({request,respondWith:value=>{pending=value}});assert.equal(await (await pending).text(),'/farmplast-failover-auth.html','Recover unavailable/deleted Vercel deployments')}
 cacheFiles.clear();handlers.fetch({request,respondWith:value=>{pending=value}});assert.equal((await pending).headers.get('location'),MSI+'/payroll?week=1')
 for(const [url,mode] of [[PRIMARY+'/api/check','cors'],[PRIMARY+'/assets/current.js','no-cors'],[CLOUD_SUPABASE_URL+'/rest/v1/payments','cors']]) handlers.fetch({request:{url,method:'GET',mode},respondWith:()=>assert.fail('Must not intercept API/backend/static asset')})
 cacheFiles.set('/farmplast-failover-auth.html',new Response('/farmplast-failover-auth.html'));handlers.fetch({request:{url:PRIMARY+'/farmplast-failover-auth.html',method:'GET',mode:'navigate'},respondWith:value=>{pending=value}})
 assert.equal(await (await pending).text(),'/farmplast-failover-auth.html')
})
