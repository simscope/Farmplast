// Real monitoring components with localhost-only synthetic telemetry and controls.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import fs from 'node:fs/promises'
import path from 'node:path'

const root=fileURLToPath(new URL('../',import.meta.url))
const require=createRequire(root+'/package.json')
const runtime=createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const {chromium}=runtime('playwright')
const {createServer}=await import(pathToFileURL(require.resolve('vite')).href)
process.env.VITE_SUPABASE_URL='http://127.0.0.1:4248'
process.env.VITE_SUPABASE_ANON_KEY='synthetic-monitoring-key'
const origin='http://127.0.0.1:4247',api='http://127.0.0.1:4248'
const server=await createServer({root,server:{host:'127.0.0.1',port:4247,strictPort:true}})
await server.listen()
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,serviceWorkers:'block'})
await context.addInitScript(()=>Object.defineProperty(navigator,'serial',{value:undefined,configurable:true}))
const errors=[],unexpected=[],commands=[],reads=[],screens=[],issues=[]
let layout={positions:{'pa-zone-1':{x:18,y:60},'pa-zone-2':{x:38,y:60}},revision:4},mapSaves=0
const sample=()=>({at:Date.now(),temperature:55.1,sensor_2_f:55.7,target:60,band:2,revision:1,mode:0,output:false,fault:false,version:'synthetic-local',wifi:-58,network:'primary'})
const zones=()=>[1,2].map(n=>({id:'pa-zone-'+n,name:'Zone '+n,online:true,device_id:'PA-SYNTHETIC-CONTROLLER-'+n,firmware:'synthetic-local',registration_state:'registered',last_seen:new Date().toISOString(),
 desired:{target_f:60,mode:'AUTO',hysteresis_f:2,min_switch_ms:30000},reported:{sensor_1_f:55.1,sensor_2_f:55.7,temperature_f:55.4,mode:'AUTO',heat:false,sensor_count:2,wifi_rssi:-58,ip:'192.0.2.1'},command_ack:{status:'acknowledged',acknowledged:true}}))
const points=(asset)=>{
 const chiller=asset==='CH-NJ-01',now=new Date().toISOString()
 const entries=chiller?[['CH1_CHW_IN',49.3],['CH1_CHW_OUT',45.4],['CH1_CDW_IN',76.1],['CH1_CDW_OUT',82.2],['CH1_SETPOINT',80],['CH1_COMP1',true],['CH1_COMP2',false],['CH1_FAN_ENABLE',true],['CH1_AUTO',true]]:[['BARREL1_LEVEL_PERCENT',68],['BARREL1_ONLINE',true]]
 return entries.map(([code,value],index)=>({asset_code:asset,asset_name:chiller?'Chiller 1':'Material barrel',asset_type:chiller?'chiller':'barrel',point_code:code,point_name:code,data_type:typeof value==='boolean'?'boolean':'number',value_number:typeof value==='number'?value:null,value_boolean:typeof value==='boolean'?value:null,value_text:null,unit:code.includes('PERCENT')?'%':'F',updated_at:now,display_order:index}))
}
await context.routeWebSocket('**/*',socket=>socket.url().startsWith('ws://127.0.0.1:4247/')?socket.connectToServer():socket.close())
await context.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url()),method=req.method(),resource=url.pathname.split('/').at(-1)
 if(![origin,api].includes(url.origin)){unexpected.push(url.href);return route.abort()}
 if(url.origin===origin&&!url.pathname.startsWith('/api/'))return route.continue()
 const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'}
 const send=(data,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(data)})
 if(method==='OPTIONS')return route.fulfill({status:204,headers})
 let data=[];reads.push(url.pathname)
 if(resource==='pa_climate_map_layout'){
  if(method==='PATCH'){
   assert.equal(url.searchParams.get('revision'),'eq.'+layout.revision)
   layout={positions:req.postDataJSON().positions,revision:layout.revision+1};mapSaves++
  }
  data=layout
 }else if(resource==='nj-control'){
  const body=req.postDataJSON()
  if(!['ch1_firmware_status','chiller_firmware_status'].includes(body.name)){commands.push(body);return send({error:'Synthetic command blocked'},400)}
  data={device:{version:'synthetic-current',last_seen:new Date().toISOString()},releases:[{id:'synthetic-release',version:'synthetic-next-approved-version',size:123456,storage_path:'local-only'}],jobs:[],commands:[]}
 }else if(resource==='pa-zone1'){
  if(method!=='GET'){commands.push(req.postDataJSON());return send({error:'Synthetic command blocked'},400)}
  data=sample()
 }else if(resource==='pa-climate-msi'){
  if(method!=='GET'){commands.push(req.postDataJSON());return send({error:'Synthetic command blocked'},400)}
  const view=url.searchParams.get('view')
  data=view==='releases'?{releases:[]}:view==='jobs'?{jobs:[]}:view==='replacements'?{replacements:[],history:[]}:{zones:zones()}
 }else if(resource==='v_nj_monitoring_overview')data=[1,2,3,4,5].map(n=>({asset_code:n<4?'CH-NJ-0'+n:'BARREL-NJ-0'+(n-3),is_online:true,comp_1a_enabled:true,comp_1b_enabled:false,level_percent:n===4?68:42,has_error:false}))
 else if(resource==='v_asset_points_latest')data=points((url.searchParams.get('asset_code')||'eq.CH-NJ-01').slice(3))
 else if(['v_ch2_dashboard','v_ch3_dashboard'].includes(resource))data={asset_code:'CH-NJ-0'+(resource.includes('ch2')?2:3),device_code:'ESP32-CHILLER-SYNTHETIC-LONG-CONTROLLER-NAME',system_running:true,comp_1a_enabled:true,comp_1b_enabled:false,latest_updated_at:new Date().toISOString(),chiller_entering_f:49.3,chiller_leaving_f:45.4}
 else if(['ch2_latest','ch3_latest'].includes(resource))data=[40023,40024,40025,40051,40052,40056,40057,40061].map((register,index)=>({point_code:'SYNTHETIC_'+register,raw_register:register,raw_value:index<3?450:10,value_number:index<3?450:10,updated_at:new Date().toISOString()}))
 else {unexpected.push(method+' '+url.pathname);return send({error:'Unexpected synthetic endpoint'},404)}
 return send(data)
})
const page=await context.newPage();page.setDefaultTimeout(15000)
page.on('pageerror',error=>errors.push(error.message))
const routes=['/monitoring/nj','/monitoring/nj/chiller-1','/monitoring/nj/chiller-2','/monitoring/nj/chiller-3','/monitoring/nj/barrel-1','/monitoring/nj/barrel-2','/monitoring/pa','/monitoring/pa/chillers','/monitoring/pa/barrels','/monitoring/pa/machines','/monitoring/pa/climate','/monitoring/pa/climate/programming']
async function open(route,width){
 await page.setViewportSize({width,height:844})
 await page.goto(origin+'/tests/fixtures/monitoring-mobile.html?route='+encodeURIComponent(route),{waitUntil:'networkidle'})
 await page.locator('#farmplast-route').waitFor()
 await page.waitForFunction(()=>document.getElementById('farmplast-route')&&!document.getElementById('farmplast-route').innerText.match(/Loading (live dashboard|Chiller 1 HMI|chiller data|barrel diagnostics)/))
}
async function check(route,width,detail=''){
 const result=await page.evaluate(()=>{
  const viewport=innerWidth,content=document.getElementById('farmplast-route')
  const outside=[...content.querySelectorAll('*')].filter(el=>el.getClientRects().length&&el.getBoundingClientRect().width>0&&!el.closest('.cl-map-scroll,.mon-schematic')).map(el=>({tag:el.tagName,cls:el.className,text:(el.innerText||'').slice(0,80),left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right})).filter(el=>el.left<-.5||el.right>viewport+.5).slice(0,8)
  return {overflow:document.documentElement.scrollWidth>viewport+1,outside}
 })
 screens.push({route,width,detail})
 if(result.overflow||result.outside.length)issues.push({route,width,detail,...result})
}
try{
 if(process.argv.includes('--capture-only')){
  const output=path.resolve(root,'../.private-work/monitoring-mobile-browser')
  await fs.mkdir(output,{recursive:true})
  for(const [name,route] of [['nj','/monitoring/nj'],['ch1','/monitoring/nj/chiller-1'],['climate','/monitoring/pa/climate'],['diagnostics','/monitoring/pa/climate/programming']]){
   await open(route,375)
   const file=path.join(output,'monitoring-mobile-'+name+'.png')
   await page.screenshot({path:file,fullPage:true});console.log(file)
  }
 }else{
 for(const width of [320,375,390,1100,1440])for(const route of routes){console.log('Checking '+width+' '+route);await open(route,width);await check(route,width)}
 await open('/monitoring/pa/climate',320)
 assert.equal(await page.locator('.cl-zone-list-item').count(),8)
 assert.equal(await page.locator('.cl-map-scroll').isVisible(),false)
 await page.locator('.cl-zone-list-item').first().click()
 await page.getByRole('dialog',{name:'Zone controls'}).waitFor()
 await check('/monitoring/pa/climate',320,'zone controls dialog')
 const pin=page.getByLabel('Temperature PIN',{exact:true}).last()
 assert.equal(await pin.isVisible(),true)
 assert.ok((await pin.boundingBox()).height>=44)
 await page.getByRole('button',{name:'Close',exact:true}).click()
 await page.getByRole('button',{name:'Show map',exact:true}).click()
 assert.equal(await page.locator('.cl-map-scroll').isVisible(),true)
 assert.ok(await page.locator('.cl-map-scroll').evaluate(el=>el.scrollWidth>el.clientWidth))
 await page.getByRole('button',{name:'Move zones',exact:true}).click()
 const marker=page.locator('.cl-map-marker').first()
 await marker.focus();await marker.press('ArrowRight')
 await page.getByRole('button',{name:'Save positions',exact:true}).click()
 await page.getByRole('status').filter({hasText:'Positions saved for everyone.'}).waitFor()
 assert.equal(mapSaves,1)
 assert.equal(layout.positions['pa-zone-1'].x,18.5)
 await check('/monitoring/pa/climate',320,'shared map save')
 await page.getByRole('button',{name:'Show zones',exact:true}).click()
 await page.getByRole('button',{name:'Apply to all zones',exact:true}).click()
 assert.equal(commands.length,0)
 for(const n of [1,2,3]){
  await open('/monitoring/nj/chiller-'+n,320)
  await page.getByRole('button',{name:'PROGRAM FIRMWARE',exact:true}).click()
  await page.getByRole('dialog').waitFor()
  await check('/monitoring/nj/chiller-'+n,320,'PIN-protected programming dialog')
  assert.equal(await page.getByRole('button',{name:'CONFIRM PROGRAMMING',exact:true}).isDisabled(),true)
  await page.getByRole('button',{name:/^cancel$/i}).click()
 }
 await open('/monitoring/pa/climate/programming',320)
 assert.equal(await page.getByRole('button',{name:'Read USB log',exact:true}).isDisabled(),true)
 assert.ok(await page.getByText('Use desktop Chrome or Edge for USB.').isVisible())
 for(const label of ['MSI controller','MSI firmware release'])assert.ok(await page.getByLabel(label,{exact:true}).isVisible())
 assert.deepEqual(errors,[])
 assert.deepEqual(unexpected,[])
 assert.deepEqual(commands,[])
 const output=path.resolve(root,'../.private-work/monitoring-mobile-browser/monitoring-mobile-acceptance.json')
 await fs.mkdir(path.dirname(output),{recursive:true})
 const report={status:issues.length?'issues':'passed',screens:screens.length,routeCount:routes.length,widths:[320,375,390,1100,1440],issues,browserErrors:errors,unexpectedRequests:unexpected,deviceCommands:commands.length,sharedMapSaves:mapSaves}
 await fs.writeFile(output,JSON.stringify(report,null,2))
 console.log(JSON.stringify(report,null,2))
 if(issues.length)process.exitCode=1
 }
}catch(error){console.error(JSON.stringify({url:page.url(),browserErrors:errors,unexpectedRequests:unexpected}));throw error}
finally{await context.close();await browser.close();await server.close()}
