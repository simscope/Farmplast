// Isolated localhost origins and synthetic tokens only; no cloud/MSI traffic.
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
const runtime=createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const {chromium}=runtime('playwright')
const root=fileURLToPath(new URL('../',import.meta.url))
const PRIMARY='http://127.0.0.1:4213',MSI='http://127.0.0.1:4214',CLOUD='https://eeobivvwjzakbweluwtm.supabase.co'
let outage=null,release='1'.repeat(40),accepted=0,consumed=0,session=null
const stories=[],unexpected=[],errors=[]
const transform=text=>text.replaceAll('https://farmplast.vercel.app',PRIMARY).replaceAll('https://msi.tail4626fb.ts.net:9447',MSI)
const files=new Map(await Promise.all(['farmplast-failover-sw.js','farmplast-failover-auth.js','farmplast-failover-auth.html'].map(async name=>['/'+name,transform(await fs.readFile(root+'/public/'+name,'utf8'))])))
files.set('/frontendFailover.js',transform(await fs.readFile(root+'/src/utils/frontendFailover.js','utf8')))
const html=origin=>`<!doctype html><html><body><p id="status">Opening payroll</p><script type="module">
import {initializeFrontendFailover} from '/frontendFailover.js';
window.record={restored:false,verified:0,saved:0};
const supabase={auth:{getUser:async(token)=>{window.record.verified++;return token==='synthetic-cloud-access'?{data:{user:{id:'synthetic-user'}}}:{error:{message:'Invalid'}}},setSession:async(session)=>{window.record.saved++;window.record.restored=true;localStorage.setItem('sb-eeobivvwjzakbweluwtm-auth-token',JSON.stringify(session));return{data:{user:{id:'synthetic-user'}}}}}};
window.stopFailover=await initializeFrontendFailover({supabase,enabled:true,supabaseUrl:${JSON.stringify(CLOUD)},releaseCommit:${JSON.stringify(release)}});
document.querySelector('#status').textContent=${JSON.stringify(origin===MSI?'MSI':'Primary')}+(window.record.restored?' restored':' ready');window.ready=true;
</script></body></html>`
function asset(path,res){
 if(!files.has(path))return false
 res.writeHead(200,{'Content-Type':path.endsWith('.html')?'text/html':'text/javascript','Cache-Control':'no-store'});res.end(files.get(path));return true
}
const primary=http.createServer((req,res)=>{
 const url=new URL(req.url,PRIMARY)
 if(outage==='hang')return
 if(outage){res.writeHead(503,{'Content-Type':'text/plain'});res.end('Synthetic primary outage');return}
 if(asset(url.pathname,res))return
 if(url.pathname==='/version.json'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({schema:1,repository:'simscope/Farmplast',applicationCommit:release}));return}
 res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});res.end(html(PRIMARY))
})
const msi=http.createServer(async(req,res)=>{
 const url=new URL(req.url,MSI)
 if(url.pathname==='/__farmplast__/failover/accept'){
  assert.equal(req.method,'POST');assert.equal(req.headers.origin,PRIMARY)
  const chunks=[];for await(const chunk of req)chunks.push(chunk)
  const body=new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
  assert.equal(body.get('access_token'),'synthetic-cloud-access');assert.equal(body.get('refresh_token'),'synthetic-cloud-refresh')
  const target=body.get('return_path');assert.ok(target.startsWith('/')&&!target.startsWith('//'));assert.ok(!target.includes('token'))
  accepted++;session={access_token:body.get('access_token'),refresh_token:body.get('refresh_token')}
  res.writeHead(303,{'Set-Cookie':'fp_failover_test=one; HttpOnly; SameSite=Lax; Path=/__farmplast__/failover','Location':target,'Cache-Control':'no-store'});res.end();return
 }
 if(url.pathname==='/__farmplast__/failover/session'){
  assert.equal(req.headers['sec-fetch-site'],'same-origin')
  const value=req.headers.cookie?.includes('fp_failover_test=one')?session:null;session=null
  if(!value){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return}
  consumed++;res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Set-Cookie':'fp_failover_test=; HttpOnly; SameSite=Lax; Path=/__farmplast__/failover; Max-Age=0'});res.end(JSON.stringify({session:value}));return
 }
 if(asset(url.pathname,res))return
 res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});res.end(html(MSI))
})
await Promise.all([new Promise(resolve=>primary.listen(4213,'127.0.0.1',resolve)),new Promise(resolve=>msi.listen(4214,'127.0.0.1',resolve))])
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext()
context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)))
await context.route('**/*',route=>[PRIMARY,MSI].includes(new URL(route.request().url()).origin)?route.continue():(unexpected.push(route.request().url()),route.abort()))
const page=await context.newPage();page.setDefaultTimeout(20000)
async function prepare({tokens=true}={}){
 outage=null
 await page.goto(PRIMARY+'/dashboard?periodStart=2026-11-23');await page.waitForFunction(()=>window.ready)
 await page.evaluate(async({tokens})=>{
  await navigator.serviceWorker.ready
  if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}))
  window.stopFailover()
  if(tokens)localStorage.setItem('sb-eeobivvwjzakbweluwtm-auth-token',JSON.stringify({access_token:'synthetic-cloud-access',refresh_token:'synthetic-cloud-refresh'}));else localStorage.clear()
 },{tokens})
}
async function reachedMsi(){await page.waitForURL(MSI+'/**');await page.waitForFunction(()=>window.ready);return page.evaluate(()=>window.record)}
try{
 await prepare();assert.equal(new URL(page.url()).origin,PRIMARY)
 assert.equal(await page.evaluate(()=>caches.keys()).then(keys=>keys.filter(name=>name.startsWith('farmplast-frontend-session-')).length),1)
 stories.push('Healthy primary remains on Vercel equivalent; exact-version worker precaches only the handoff files')
 outage='503';await page.goto(PRIMARY+'/employees?periodStart=2026-11-23&access_token=must-not-transfer-in-url')
 let record=await reachedMsi();assert.equal(record.restored,true);assert.equal(record.verified,1);assert.equal(record.saved,1);assert.equal(accepted,1);assert.equal(consumed,1);assert.equal(page.url(),MSI+'/employees?periodStart=2026-11-23')
 stories.push('HTTP503 navigation uses cached top-level primary session and native POST; MSI restores the same Cloud identity with no token URL')
 await prepare({tokens:false});outage='503';await page.goto(PRIMARY+'/dashboard');record=await reachedMsi();assert.equal(record.restored,false);assert.equal(accepted,1)
 stories.push('Missing session still reaches MSI normal login without creating an account or selecting another database')
 await prepare();outage='hang';const started=Date.now();await page.goto(PRIMARY+'/employees?periodEnd=2026-11-29');record=await reachedMsi();assert.equal(record.restored,true);assert.ok(Date.now()-started>=4500);assert.ok(Date.now()-started<15000)
 stories.push('A hanging primary navigation falls back after the five-second deadline and restores Cloud login')
 await prepare();outage='503'
 await page.evaluate(async()=>{const {startFrontendHealthWatcher}=await import('/frontendFailover.js');startFrontendHealthWatcher({intervalMs:30,timeoutMs:200,fetcher:async()=>new Response('{}',{status:503})})})
 record=await reachedMsi();assert.equal(record.restored,true)
 stories.push('An already open primary switches through its cached handoff after three consecutive failed probes')
 const clean=await browser.newContext(),fresh=await clean.newPage();const response=await fresh.goto(PRIMARY+'/dashboard');assert.equal(response.status(),503);assert.equal(new URL(fresh.url()).origin,PRIMARY);await clean.close()
 stories.push('A clean browser without an installed worker honestly retains the documented first-visit outage limitation')
 assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[])
 const output=root+'/../.private-work/frontend-failover-browser';await fs.mkdir(output,{recursive:true});await fs.writeFile(output+'/report.json',JSON.stringify({stories,accepted,consumed,unexpected,errors},null,2)+'\n')
 console.log(JSON.stringify({passed:stories.length,stories},null,2))
}finally{await browser.close();primary.closeAllConnections();msi.closeAllConnections();await Promise.all([new Promise(resolve=>primary.close(resolve)),new Promise(resolve=>msi.close(resolve))])}
