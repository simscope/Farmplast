// Entire application against synthetic local responses; never contacts production.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'
const client=fileURLToPath(new URL('../',import.meta.url))
const require=createRequire(`${client}/package.json`)
const runtimeRequire=createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium }=runtimeRequire('playwright')
const { createServer }=await import(pathToFileURL(require.resolve('vite')).href)
process.env.VITE_SUPABASE_URL='http://127.0.0.1:4188'
process.env.VITE_SUPABASE_ANON_KEY='synthetic-public-key'
const server=await createServer({root:client,server:{host:'127.0.0.1',port:4187,strictPort:true}})
await server.listen()
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'America/New_York',serviceWorkers:'block'})
const page=await context.newPage()
page.setDefaultTimeout(15000)
const adminId='00000000-0000-4000-8000-000000000001', employeeId='00000000-0000-4000-8000-000000000101'
const user={id:adminId,aud:'authenticated',role:'authenticated',email:'synthetic@example.invalid',user_metadata:{role:'admin'}}
const token=[Buffer.from('{"alg":"HS256"}').toString('base64url'),Buffer.from(JSON.stringify({sub:adminId,exp:4102444800})).toString('base64url'),'synthetic'].join('.')
const employee={id:employeeId,employee_number:1,first_name:'Synthetic',last_name:'Residence',active:true,hire_date:'2026-01-01',plant_location:'PA',position:'worker',pay_type:'hourly',hourly_rate:25,monthly_salary:0,employer_form:'W2',downtime_enabled:false,overtime_enabled:false,default_lunch_hours:0,zkt_enabled:false,zkt_user_id:1,zkt_name:'Synthetic',shift_type:'day'}
const state={profile:{employee_id:employeeId,federal_filing_status:'single',nj_withholding_rate:'A',nj_allowances:0,pa_tax_settings:{resident:true,resident_psd:'',resident_eit_rate:1.75,work_psd:'410601',work_eit_rate:.5,lst_annual:52,opening_year:2026,lst_prior_withheld:0,pay_frequency:'weekly'}},address:null,writes:[],errors:[],unexpected:[],lookups:0,lookupRequests:[],checks:[],payments:[],payrollWrites:0}
let releaseOldLookup, oldLookupStarted
const oldLookupWasStarted=new Promise(resolve=>{oldLookupStarted=resolve})
const oldLookupRelease=new Promise(resolve=>{releaseOldLookup=resolve})
let oldLookupFinished
const oldLookupWasFinished=new Promise(resolve=>{oldLookupFinished=resolve})
const logs=Array.from({length:5},(_,index)=>({id:`fixture-${index}`,employee_id:employeeId,work_date:`2026-11-${23+index}`,time_in:'08:00:00',time_out:'16:00:00',lunch_hours:0,downtime_hours:0,reg_hours:8,labor_amount:200,source:'zkt',manually_edited:false,is_deleted:false}))
page.on('pageerror',error=>state.errors.push(error.message))
await page.clock.setFixedTime(new Date('2026-12-05T17:00:00Z'))
await context.addInitScript(({token,user})=>localStorage.setItem('sb-127-auth-token',JSON.stringify({access_token:token,refresh_token:'synthetic',expires_at:4102444800,expires_in:3600,token_type:'bearer',user})),{token,user})
await context.addInitScript(()=>{window.__syntheticPrintCalls=0;window.print=()=>{window.__syntheticPrintCalls++}})
await context.routeWebSocket('**/*',socket=>socket.url().startsWith('ws://127.0.0.1:4187/')?socket.connectToServer():socket.close())
await context.route('**/*',async route=>{
 const request=route.request(),url=new URL(request.url()),method=request.method(),resource=url.pathname.split('/').at(-1)
 if(url.origin==='http://127.0.0.1:4187'&&!url.pathname.startsWith('/api/'))return route.continue()
 if(!['http://127.0.0.1:4187','http://127.0.0.1:4188'].includes(url.origin)){state.unexpected.push(url.origin);return route.abort()}
 const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS'}
 if(method==='OPTIONS')return route.fulfill({status:204,headers})
 let data=[], heldOldLookup=false
 const payload=()=>JSON.parse(request.postData()||'{}')
 if(resource==='pa-tax-lookup'){
  state.lookups++; const a=payload().address, nj=a.state==='NJ'
  state.lookupRequests.push({...a})
  heldOldLookup=a.street==='Old delayed PA street'&&state.lookupRequests.filter(address=>address.street===a.street).length===1
  if(heldOldLookup){
   oldLookupStarted()
   await oldLookupRelease
  }
  if(a.street==='Failed PA street')return route.fulfill({status:502,headers,contentType:'application/json',body:JSON.stringify({error:'Synthetic official lookup unavailable.'})})
  const latest=a.street==='Latest PA street', old=heldOldLookup
  data={source:'https://apps.dced.pa.gov/munstats-public/FindLocalTax.aspx',checked_at:'2026-12-05T17:00:00Z',rates_year:2026,
   home:{matched_address:nj?'Synthetic NJ home':`${a.street}, Muncy, Pennsylvania, 17756`,municipality:nj?'Outside Pennsylvania (NJ)':latest?'LATEST SYNTHETIC MUNICIPALITY':'MUNCY BORO',school_district:nj?'':'MUNCY SD',psd:nj?'880000':latest?'410602':old?'410603':'410601',resident_eit_rate:nj?0:latest?2.25:old?3:1.75},
   work:{matched_address:'100 Sherman St, Muncy, Pennsylvania, 17756',municipality:'MUNCY BORO',psd:'410601',nonresident_eit_rate:.5,lst_annual:52,lst_low_income_threshold:12000,lst_nonexempt_annual:5}}
 }else if(url.pathname.startsWith('/api/'))data={records:[],assignments:[],group_assignments:[],next_offset:null}
 else if(url.pathname.includes('/auth/'))data=user
 else if(resource==='profiles')data=[{id:adminId,role:'admin',full_name:'Synthetic Admin'}]
 else if(resource==='employee_feature_flags_status')data={former_employees_archive_readonly:true,employee_terminate:false,employee_rehire:false,employee_number_reuse:false}
 else if(resource==='employee_archive_capabilities')data={lifecycle:false}
 else if(['employees','employees_with_presence','v_employee_current_presence'].includes(resource)){
  if(method!=='GET'){Object.assign(employee,payload());state.writes.push('employee')}
  data=[{...employee,tax_profile:state.profile}]
 }else if(resource==='employee_tax_profiles'){
  if(method!=='GET'){state.profile=payload();state.writes.push('profile')}
  data=[state.profile]
 }else if(resource==='employee_tax_addresses'){
  if(method!=='GET'){
   const next=payload();const changed=JSON.stringify(next.address)!==JSON.stringify(state.address?.address)
   state.address={...next,version:changed?crypto.randomUUID():state.address.version};state.writes.push('address')
  }
  data=state.address?[state.address]:[]
 }else if(resource==='employee_work_logs')data=logs
 else if(resource==='create_payroll_check'){
  const check={...Object.fromEntries(Object.entries(payload()).map(([key,value])=>[key.replace(/^p_/,''),value])),id:crypto.randomUUID(),check_number:15001,status:'draft',voided_at:null}
  state.checks.push(check);data=check
 }else if(resource==='mark_payroll_check_printed'){
  const check=state.checks.find(check=>check.id===payload().p_check_id)
  Object.assign(check,{status:'printed',printed_confirmed_at:'2026-12-05T17:00:00Z'});data=check
 }else if(resource==='payroll_checks'){
  if(method==='PATCH')Object.assign(state.checks.find(check=>`eq.${check.id}`===url.searchParams.get('id')),payload())
  data=state.checks
 }else if(resource==='employee_payments'){
  if(method==='POST'){state.payments.push({...payload(),id:crypto.randomUUID(),created_at:'2026-12-05T17:00:00Z'});state.payrollWrites++}
  data=state.payments
 }
 if(request.headers().accept?.includes('vnd.pgrst.object')&&Array.isArray(data))data=data[0]||null
 try{
  await route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify(data)})
 }catch(error){
  // Cancelling the old lookup is expected when the address changes.
  if(resource!=='pa-tax-lookup'||payload().address.street!=='Old delayed PA street')throw error
 }finally{
  if(heldOldLookup)oldLookupFinished()
 }
})
const openDetails=async()=>{
 await page.goto(`http://127.0.0.1:4187/employees/${employeeId}`)
 await page.getByRole('heading',{name:'Synthetic Residence',exact:true}).waitFor()
 await page.getByRole('button',{name:'Edit',exact:true}).click()
 await page.getByRole('button',{name:'W4',exact:true}).click()
 await page.getByRole('heading',{name:'Employee home address'}).waitFor()
}
const verifyAddress=()=>page.getByRole('checkbox',{name:'I verified that this home address, municipality, PSD and the local rates below are correct.'})
const output=fileURLToPath(new URL('../../.private-work/pa-address-browser/',import.meta.url))
await fs.mkdir(output,{recursive:true})
try{
 // The initial saved rates have no home address, PSD or verification.
 await page.goto(`http://127.0.0.1:4187/employees/${employeeId}/paystub?periodStart=2026-11-23&periodEnd=2026-11-29`)
 await page.getByText('PA tax details need review',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'Print',exact:true}).isEnabled(),true)
 await page.getByRole('button',{name:'Print',exact:true}).click()
 assert.equal(await page.evaluate(()=>window.__syntheticPrintCalls),1)
 await page.goto(`http://127.0.0.1:4187/employees/${employeeId}`)
 await page.getByRole('heading',{name:'Synthetic Residence',exact:true}).waitFor()
 await page.getByRole('button',{name:'Pay & Print',exact:true}).click()
 await page.getByRole('heading',{name:'Print preview',exact:true}).waitFor()
 const modal=page.locator('div.fixed.inset-0').filter({has:page.getByRole('heading',{name:'Print preview',exact:true})})
 assert.equal(await modal.getByRole('button',{name:'Print',exact:true}).isEnabled(),true)
 await modal.getByRole('button',{name:'Print',exact:true}).click()
 await page.waitForFunction(()=>window.__syntheticPrintCalls===1)
 assert.equal(state.payments.length,1)
 assert.ok(state.payments[0].tax_snapshot.taxMeta.warnings.length>0)
 assert.equal(state.payments[0].tax_snapshot.taxMeta.isReady,true)
 assert.equal(state.payments[0].tax_snapshot.taxMeta.localEitRate,1.75)
 const originalSnapshot=JSON.stringify(state.payments[0].tax_snapshot)
 await modal.getByRole('button',{name:'Print',exact:true}).click()
 await page.waitForFunction(()=>window.__syntheticPrintCalls===2)
 assert.equal(state.payments.length,1)
 assert.equal(JSON.stringify(state.payments[0].tax_snapshot),originalSnapshot)
 await modal.getByRole('button',{name:'Close',exact:true}).click()
 // Start a separate synthetic setup scenario after proving save/reprint.
 state.payments=[];state.checks=[]
 await openDetails()
 await page.getByLabel('Street address',{exact:true}).fill('100 Sherman Street')
 await page.getByLabel('City',{exact:true}).fill('Muncy')
 await page.getByLabel('Home state',{exact:true}).selectOption('PA')
 await page.waitForTimeout(900)
 assert.equal(state.lookups,0,'An incomplete home address must not start a lookup')
 assert.equal(await page.getByRole('button',{name:'Find official PA tax rates',exact:true}).count(),0)
 await page.getByLabel('ZIP code',{exact:true}).fill('17756')
 // Complete-address edits inside the debounce window must produce one lookup.
 await page.getByLabel('Street address',{exact:true}).fill('100 Sherman Stre')
 await page.getByLabel('Street address',{exact:true}).fill('100 Sherman Street')
 await page.getByLabel('Address applies from',{exact:true}).fill('2026-01-01')
 await page.getByText(/Home match:.*MUNCY BORO/).waitFor()
 assert.equal(state.lookups,1,'Rapid address edits must share one automatic lookup')
 assert.equal(await page.getByLabel('Residence PSD code',{exact:true}).inputValue(),'410601')
 await verifyAddress().check()
 await page.screenshot({path:`${output}/pa-setup.png`,fullPage:true})
 await page.getByRole('button',{name:'Save changes',exact:true}).click()
 await page.getByText('Employee details saved',{exact:true}).waitFor()
 assert.equal(state.profile.pa_tax_settings.address_version,state.address.version)
 assert.equal(state.profile.pa_tax_settings.location_verified,true)
 assert.equal(state.profile.residence_address,undefined)
 assert.equal(JSON.stringify(state.profile).includes('Sherman'),false)
 assert.deepEqual(state.writes.slice(-3),['employee','address','profile'])
 await openDetails()
 assert.equal(await page.getByLabel('Street address',{exact:true}).inputValue(),'100 Sherman Street')
 assert.equal(await verifyAddress().isChecked(),true)
 const savedAddressLookups=state.lookups
 await page.waitForTimeout(900)
 assert.equal(state.lookups,savedAddressLookups,'Opening a saved address must not trigger a new lookup')
 await page.getByLabel('Street address',{exact:true}).fill('Old delayed PA street')
 await Promise.race([oldLookupWasStarted,new Promise((_,reject)=>setTimeout(()=>reject(Error('Old address lookup did not start')),5000))])
 assert.equal(await page.getByRole('button',{name:'Save changes',exact:true}).isEnabled(),true)
 await page.getByLabel('Street address',{exact:true}).fill('Latest PA street')
 await page.getByText(/Home match: Latest PA street.*LATEST SYNTHETIC MUNICIPALITY/).waitFor()
 assert.equal(await page.getByLabel('Residence PSD code',{exact:true}).inputValue(),'410602')
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'2.25')
 // Re-enter A while its original request is still pending. Matching only the
 // address string would allow the first A response to overwrite the new one.
 await page.getByLabel('Street address',{exact:true}).fill('Old delayed PA street')
 await page.getByText(/Home match: Old delayed PA street.*MUNCY BORO/).waitFor()
 assert.equal(await page.getByLabel('Residence PSD code',{exact:true}).inputValue(),'410601')
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'1.75')
 releaseOldLookup()
 await oldLookupWasFinished
 await page.waitForTimeout(100)
 assert.equal(await page.getByLabel('Residence PSD code',{exact:true}).inputValue(),'410601','A late response from the first A request must not replace the latest A PSD')
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'1.75','A late response from the first A request must not replace the latest A rate')
 assert.equal(await page.getByText(/Home match:.*LATEST SYNTHETIC MUNICIPALITY/).count(),0)
 const beforeManualRate=state.lookups
 await page.getByLabel('Street address',{exact:true}).fill('Manual rate before automatic request')
 await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).fill('2.5')
 await page.waitForTimeout(900)
 assert.equal(state.lookups,beforeManualRate,'A manual rate edit before the debounce ends must cancel that scheduled lookup')
 assert.equal(await page.getByText(/Looking up official PA tax rates automatically/).count(),0,'A cancelled scheduled lookup must not leave a loading status')
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'2.5')
 assert.equal(await page.getByRole('button',{name:'Save changes',exact:true}).isEnabled(),true)
 await page.getByLabel('Street address',{exact:true}).fill('Failed PA street')
 await page.getByText(/Could not automatically update PA tax rates\./).waitFor()
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'2.5','Lookup failure must keep the last configured rate')
 assert.equal(await page.getByRole('button',{name:'Save changes',exact:true}).isEnabled(),true)
 await page.getByLabel('Street address',{exact:true}).fill('Recovered PA street')
 await page.getByText(/Home match: Recovered PA street.*MUNCY BORO/).waitFor()
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'1.75')
 assert.equal(await page.getByText(/Could not automatically update PA tax rates\./).count(),0)
 await page.getByLabel('Street address',{exact:true}).fill('Synthetic NJ street')
 assert.equal(await page.getByLabel('Resident earned income tax rate (%)',{exact:true}).inputValue(),'1.75')
 await page.getByLabel('City',{exact:true}).fill('Synthetic NJ city')
 await page.getByLabel('Home state',{exact:true}).selectOption('NJ')
 await page.getByLabel('ZIP code',{exact:true}).fill('07001')
 assert.equal(await verifyAddress().isChecked(),false)
 await page.getByText(/Home match:.*Outside Pennsylvania/).waitFor()
 assert.equal(await page.getByLabel('Residence PSD code',{exact:true}).inputValue(),'880000')
 await page.getByRole('checkbox',{name:'Signed REV-419EX on file',exact:true}).check()
 await page.getByLabel('Certificate received on',{exact:true}).fill('2026-12-01')
 await verifyAddress().check()
 await page.getByRole('button',{name:'Save changes',exact:true}).click()
 await page.getByText('Employee details saved',{exact:true}).waitFor()
 await page.goto(`http://127.0.0.1:4187/employees/${employeeId}/paystub?periodStart=2026-11-23&periodEnd=2026-11-29`)
 await page.getByText(/^NJ State Income Tax \(PA reciprocity\)/).waitFor()
 assert.equal(await page.getByText(/^PA State Income Tax/).count(),0)
 assert.equal(await page.getByText(/^NJ Unemployment Insurance/).count(),0)
 await page.screenshot({path:`${output}/nj-resident-payroll.png`,fullPage:true})
 // Dashboard's separate form must load the same private record and preserve it.
 await page.goto('http://127.0.0.1:4187/dashboard')
 await page.getByTitle('Edit employee',{exact:true}).first().click()
 await page.getByRole('heading',{name:'Edit employee',exact:true}).waitFor()
 await page.getByRole('button',{name:'W4',exact:true}).click()
 assert.equal(await page.getByLabel('Street address',{exact:true}).inputValue(),'Synthetic NJ street')
 await page.getByRole('button',{name:'Save changes',exact:true}).click()
 await page.getByRole('heading',{name:'Edit employee',exact:true}).waitFor({state:'hidden'})
 assert.equal(state.profile.pa_tax_settings.residence_state,'NJ')
 assert.equal(state.profile.pa_tax_settings.location_verified,true)
 await page.setViewportSize({width:390,height:844})
 await openDetails()
 assert.equal(await page.getByLabel('ZIP code',{exact:true}).inputValue(),'07001')
 await page.screenshot({path:`${output}/mobile-setup.png`,fullPage:true})
 // A user may save a complete address before its automatic lookup finishes.
 // Reopening that unsourced setup must recover automatically as well.
 const beforeUnresolvedReopen=state.lookups
 state.profile.pa_tax_settings.location_source=''
 state.profile.pa_tax_settings.location_verified=false
 await openDetails()
 await page.getByText(/Home match:.*Outside Pennsylvania/).waitFor()
 assert.equal(state.lookups,beforeUnresolvedReopen+1)
 assert.deepEqual(state.errors,[])
 assert.deepEqual(state.unexpected,[])
 console.log(JSON.stringify({passed:true,checks:['Missing address and verification: paystub printing enabled','Actual local save and print with warnings; reprint keeps one immutable payment','Incomplete addresses do not request rates; rapid edits produce one automatic lookup','Opening a saved sourced address makes no additional request; unsourced setups retry automatically','Address A→B→A ignores the first delayed A response and keeps the latest tax location/rate','Manual rate edits before debounce cancel the pending lookup without a stuck loading status','Lookup failure keeps configured rates and saving enabled; editing retries automatically','PA address lookup without buttons, confirmation, versioned save and reload','NJ reciprocity payroll and no NJ payroll contributions','Dashboard and employee card share the private address','Mobile form loads persisted settings','No production traffic'],syntheticPayrollWrites:state.payrollWrites,lookups:state.lookups,writes:state.writes},null,2))
}catch(error){
 await page.screenshot({path:`${output}/failure.png`,fullPage:true}).catch(()=>{})
 console.error(JSON.stringify({errors:state.errors,unexpected:state.unexpected,writes:state.writes,body:(await page.locator('body').innerText()).slice(-8000)},null,2))
 throw error
}finally{await context.close();await browser.close();await server.close()}
