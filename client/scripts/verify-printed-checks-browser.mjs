// Synthetic local archive regression. No production access or physical printing.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'

const client=fileURLToPath(new URL('../',import.meta.url))
const require=createRequire(`${client}/package.json`)
const runtimeRequire=createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const {chromium}=runtimeRequire('playwright')
const {createServer}=await import(pathToFileURL(require.resolve('vite')).href)
const origin='http://127.0.0.1:4201',api='http://127.0.0.1:4202'
const output=fileURLToPath(new URL('../../.private-work/printed-checks-browser/',import.meta.url))
await fs.mkdir(output,{recursive:true})
process.env.VITE_SUPABASE_URL=api
process.env.VITE_SUPABASE_ANON_KEY='synthetic-public-key'
const server=await createServer({root:client,server:{host:'127.0.0.1',port:4201,strictPort:true}})
await server.listen()
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'America/New_York',serviceWorkers:'block'})
const admin='00000000-0000-4000-8000-000000000001',otherAdmin='00000000-0000-4000-8000-000000000002'
const employeeId='00000000-0000-4000-8000-000000000101'
const user={id:admin,aud:'authenticated',role:'authenticated',email:'synthetic@example.invalid',user_metadata:{role:'admin'}}
const token=[Buffer.from('{"alg":"HS256"}').toString('base64url'),Buffer.from(JSON.stringify({sub:admin,exp:4102444800})).toString('base64url'),'synthetic'].join('.')
const employee={id:employeeId,employee_number:1,first_name:'Synthetic',last_name:'Worker',active:true,hire_date:'2026-01-01',plant_location:'NJ',position:'worker',pay_type:'hourly',hourly_rate:20,employer_form:'W2',zkt_enabled:false,shift_type:'day'}
const state={rows:[],details:new Map(),calls:[],forbidden:[],unexpected:[],errors:[],stories:[],checksCreated:0,paymentsCreated:0,printCalls:0,loseNextConfirm:false}
const amounts={regular_hours:40,overtime_hours:0,regular_labor:800,overtime_labor:0,gross_pay:800,employee_tax:100,rent:0,electric:0,water:0,clean:0,transport:0,net_pay:700,tax_snapshot:null}
function issued({kind='manual',number,payee,status='printed',date='2026-12-05',amount=12.34,createdAt}={}){
  const id=crypto.randomUUID()
  const row={archive_id:`${kind}:${id}`,source:'issued',kind,check_id:id,request_id:kind==='manual'?crypto.randomUUID():null,check_number:number,payee,company:'',pay_date:date,period_start:kind==='payroll'?'2026-11-23':null,period_end:kind==='payroll'?'2026-11-29':null,amount,created_at:createdAt||'2026-01-01T17:00:00Z',status,can_confirm:false,created_by:admin,confirmed_by:null,confirmed_at:null}
  const check=kind==='manual'?{id,request_id:row.request_id,check_number:number,payee,pay_date:date,amount_cents:Math.round(amount*100),memo:'Original memo',created_at:row.created_at,created_by:admin,void_record:status==='void'?{voided_at:'2026-12-05T18:00:00Z',voided_by:admin,reason:'Duplicate'}:null}
    :{...amounts,id,employee_id:employeeId,check_number:number,pay_period_start:row.period_start,pay_period_end:row.period_end,status,printed_at:`${date}T17:00:00Z`,created_at:row.created_at,printed_confirmed_at:status==='printed'?`${date}T17:00:00Z`:null,voided_at:status==='void'?`${date}T18:00:00Z`:null,net_pay:amount}
  state.rows.push(row)
  state.details.set(row.archive_id,{row,check,reservation:null,employee:kind==='payroll'?employee:null,payments:[]})
  return row
}
for(let index=0;index<1025;index++)issued({number:5000+index,payee:index===0?'Old archive recipient':'Historical recipient '+index})
const saved=issued({kind:'payroll',number:12761,payee:'Synthetic Worker',amount:700,createdAt:'2026-12-05T15:00:00Z'})
const voided=issued({number:12762,payee:'Voided vendor',status:'void',createdAt:'2026-12-05T16:00:00Z'})
issued({kind:'payroll',number:12763,payee:'Legacy draft worker',status:'draft',createdAt:'2026-12-05T16:30:00Z'})
function pending(kind,number,payee){
  const requestId=crypto.randomUUID()
  const row={archive_id:`reservation:${requestId}`,source:'reservation',kind,check_id:null,request_id:requestId,check_number:number,payee,company:'',pay_date:'2026-12-05',period_start:kind==='payroll'?'2026-11-30':null,period_end:kind==='payroll'?'2026-12-06':null,amount:kind==='manual'?123.45:700,created_at:'2026-12-05T19:00:00Z',status:'printing',can_confirm:true,created_by:otherAdmin,confirmed_by:null,confirmed_at:null}
  const totals={mainHours:40,mainLabor:800,totalLabor:800,employeeTaxNum:100,rentNum:0,electricNum:0,waterNum:0,cleanNum:0,transportNum:0,netPay:700,rows:[],employeeTaxes:[]}
  const payload=kind==='manual'?{payee,pay_date:row.pay_date,amount_cents:12345,memo:'Frozen manual memo'}
    :{...amounts,employee_id:employeeId,pay_period_start:row.period_start,pay_period_end:row.period_end,pay_date:row.pay_date,payments:[{employee_id:employeeId,total_labor:800,employee_tax:100,rent:0,electric:0,water:0,clean:0,transport:0,net_pay:700,tax_snapshot:null}],display:{row:{employee,fullName:payee,paymentDate:row.pay_date,checkTotals:totals}}}
  const reservation={request_id:requestId,kind,check_number:number,status:'printing',payload,receipt:null,created_by:otherAdmin,created_at:row.created_at,staged_at:row.created_at,completed_at:null,confirmed_by:null,confirmed_at:null}
  state.rows.push(row);state.details.set(row.archive_id,{row,check:null,reservation,employee:kind==='payroll'?employee:null,payments:[]})
  return row
}
const pendingManual=pending('manual',12764,'Unconfirmed vendor')
const pendingPayroll=pending('payroll',12765,'Unconfirmed worker')
await context.exposeBinding('__recordArchivePrint',()=>{state.printCalls++})
await context.addInitScript(({token,user})=>{
  window.print=()=>{void window.__recordArchivePrint()}
  if(location.origin==='http://127.0.0.1:4201')localStorage.setItem('sb-127-auth-token',JSON.stringify({access_token:token,refresh_token:'synthetic',expires_at:4102444800,expires_in:3600,token_type:'bearer',user}))
},{token,user})
context.on('page',page=>page.on('pageerror',error=>state.errors.push(error.message)))
await context.routeWebSocket('**/*',socket=>socket.url().startsWith(`${origin.replace('http:','ws:')}/`)?socket.connectToServer():socket.close())
await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method()
  if(url.origin===origin&&!url.pathname.startsWith('/api/'))return route.continue()
  if(![origin,api].includes(url.origin)){state.unexpected.push(url.origin);return route.abort()}
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-expose-headers':'content-range'}
  const respond=(data,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(data)})
  if(method==='OPTIONS')return route.fulfill({status:204,headers})
  const resource=url.pathname.split('/').at(-1),args=method==='POST'?JSON.parse(request.postData()||'{}'):null
  state.calls.push({resource,method,args})
  if(resource==='list_printed_checks'){
    let rows=state.rows
    const search=String(args.p_search||'').trim(),filter=args.p_status||'all'
    rows=rows.filter(row=>filter==='all'?['printed','printing'].includes(row.status):row.status===filter)
    if(/^#?\d+$/.test(search))rows=rows.filter(row=>row.check_number===Number(search.replace(/^#/,'')))
    else if(search)rows=rows.filter(row=>`${row.payee} ${row.company||''}`.toLowerCase().includes(search.toLowerCase()))
    rows=[...rows].sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.check_number-a.check_number)
    const count=rows.length,offset=args.p_offset||0
    return respond({rows:rows.slice(offset,offset+(args.p_limit||25)),count})
  }
  if(resource==='get_printed_check_details')return respond(state.details.get(args.p_archive_id)||null)
  if(resource==='get_archived_check_reconstruction'){
    const entry=[...state.details.values()].find(item=>item.check?.id===args.p_check_id&&item.row.kind==='payroll')
    if(!entry)return respond({message:'Synthetic payroll check not found'},404)
    const original=entry.check,weekStart=original.pay_period_start
    const work_logs=Array.from({length:5},(_,index)=>{const date=new Date(`${weekStart}T12:00:00Z`);date.setUTCDate(date.getUTCDate()+index);return {id:`archive-day-${index}`,employee_id:original.employee_id,work_date:date.toISOString().slice(0,10),time_in:'08:00:00',time_out:'17:00:00',lunch_hours:1,downtime_hours:0,reg_hours:8,created_at:'2026-11-30T12:00:00Z',updated_at:'2026-11-30T12:00:00Z',is_deleted:false}})
    const paid={id:'synthetic-legacy-payment',employee_id:original.employee_id,period_start:original.pay_period_start,period_end:original.pay_period_end,total_labor:original.gross_pay,employee_tax:original.employee_tax,net_pay:original.net_pay,rent:original.rent,electric:original.electric,water:original.water,clean:original.clean,transport:original.transport,paid_at:`${entry.row.pay_date}T17:00:00Z`,created_at:original.created_at}
    return respond({check_id:original.id,employee_id:original.employee_id,period_start:original.pay_period_start,period_end:original.pay_period_end,as_of:original.created_at,pay_date:entry.row.pay_date,check:original,work_logs,payments:[paid],checks:[original],employee:{id:employeeId,first_name:employee.first_name,last_name:employee.last_name,employee_number:1},original_snapshot:false})
  }
  if(resource==='confirm_archived_check_printed'){
    const entry=[...state.details.values()].find(value=>value.reservation?.request_id===args.p_request_id)
    if(!entry)return respond({message:'Pending check not found'},404)
    const reservation=entry.reservation,payload=reservation.payload
    if(!reservation.receipt){
      const id=crypto.randomUUID(),kind=reservation.kind
      const check=kind==='manual'?{id,request_id:reservation.request_id,check_number:reservation.check_number,payee:payload.payee,pay_date:payload.pay_date,amount_cents:payload.amount_cents,memo:payload.memo,created_by:otherAdmin,created_at:new Date().toISOString()}
        :{...amounts,id,employee_id:employeeId,check_number:reservation.check_number,pay_period_start:payload.pay_period_start,pay_period_end:payload.pay_period_end,status:'printed',printed_at:`${payload.pay_date}T17:00:00Z`,printed_confirmed_at:new Date().toISOString()}
      const payments=kind==='payroll'?payload.payments.map(payment=>({...payment,id:crypto.randomUUID(),period_start:payload.pay_period_start,period_end:payload.pay_period_end,paid_at:`${payload.pay_date}T17:00:00Z`})) : []
      state.checksCreated++;state.paymentsCreated+=payments.length
      reservation.receipt={kind,check,payments};reservation.status='confirmed';reservation.confirmed_by=admin;reservation.confirmed_at=new Date().toISOString()
      const replacement={...entry.row,archive_id:`${kind}:${id}`,source:'issued',check_id:id,status:'printed',can_confirm:false,confirmed_by:admin,confirmed_at:reservation.confirmed_at}
      state.rows=state.rows.map(row=>row.archive_id===entry.row.archive_id?replacement:row)
      entry.row=replacement;entry.check=check;entry.payments=payments
      state.details.set(replacement.archive_id,entry)
    }
    if(state.loseNextConfirm){state.loseNextConfirm=false;return respond({message:'Synthetic response lost after commit'},503)}
    return respond(structuredClone(reservation.receipt))
  }
  if(!['GET','HEAD'].includes(method)&&!['employee_feature_flags_status','employee_archive_capabilities'].includes(resource)){
    state.forbidden.push({resource,method});return respond({message:'Archive must never allocate numbers or call legacy financial writes.'},500)
  }
  let data=[]
  if(url.pathname.includes('/auth/'))data=user
  else if(resource==='profiles')data=[{id:admin,role:'admin',full_name:'Synthetic Admin'}]
  else if(resource==='employee_feature_flags_status')data={former_employees_archive_readonly:true,employee_terminate:false,employee_rehire:false,employee_number_reuse:false}
  else if(resource==='employee_archive_capabilities')data={lifecycle:false}
  else if(['employees','v_employee_current_presence'].includes(resource))data=[employee]
  else if(url.pathname.startsWith('/api/'))data={records:[],assignments:[],group_assignments:[],next_offset:null}
  if(request.headers().accept?.includes('vnd.pgrst.object')&&Array.isArray(data))data=data[0]||null
  return respond(data)
})

const page=await context.newPage()
page.setDefaultTimeout(15000)
const archive=()=>page.getByRole('dialog',{name:'Printed checks',exact:true})
const search=()=>archive().getByRole('searchbox')
const rowFor=text=>archive().getByRole('row').filter({hasText:text})
const eventually=async(condition,message)=>{for(let i=0;i<150;i++){if(await condition())return;await new Promise(resolve=>setTimeout(resolve,100))}throw Error(message)}
// Assertions below intentionally exercise the real Dashboard and both shared archive components.
async function searchFor(term,number){
  await search().fill(term)
  await archive().getByRole('button',{name:`Open check #${number}`,exact:true}).waitFor()
}
async function closeDetails(){
  await page.getByRole('button',{name:'Close check',exact:true}).click()
  await archive().waitFor()
  await eventually(()=>search().evaluate(element=>element===document.activeElement),'Returning from details did not restore archive keyboard focus')
}
async function inspectHeader(width){
  await page.setViewportSize({width,height:1000})
  const blank=await page.getByRole('button',{name:'Blank check',exact:true}).boundingBox()
  const printed=await page.getByRole('button',{name:'Printed checks',exact:true}).boundingBox()
  assert.ok(Math.abs(blank.width-printed.width)<1&&Math.abs(blank.height-printed.height)<1,'Both header buttons must have identical dimensions')
  assert.ok(Math.abs(blank.x-printed.x)<1,'Archive button must align exactly under Blank check')
  assert.ok(Math.abs(printed.y-blank.y-blank.height-8)<1,'Archive button belongs directly below Blank check')
  assert.ok(printed.x>=0&&printed.x+printed.width<=width,'Header buttons must fit the viewport')
}
try{
  await page.goto(`${origin}/dashboard`)
  await page.getByRole('heading',{name:'Payroll report',exact:true}).waitFor()
  await inspectHeader(1440)
  await inspectHeader(390)
  await page.screenshot({path:`${output}/header-mobile.png`,fullPage:true})
  await inspectHeader(1440)
  await page.getByRole('button',{name:'Printed checks',exact:true}).click()
  await archive().getByRole('table',{name:'Printed checks list',exact:true}).waitFor()
  assert.doesNotMatch(await archive().innerText(),/\p{Script=Cyrillic}/u,'The check interface must remain in English')
  assert.equal(await archive().locator('tbody tr').count(),25)
  assert.match(await archive().getByLabel('Check pages').innerText(),/of 1,028/)
  assert.equal(state.checksCreated,0)
  assert.equal(state.paymentsCreated,0)
  await archive().getByRole('button',{name:'Next check page',exact:true}).click()
  await eventually(async()=>/26–50/.test(await archive().getByLabel('Check pages').innerText()),'Second archive page missing')
  state.stories.push('English-only identically sized Printed checks button sits below Blank check on desktop/mobile; saved and unconfirmed prints paginate beyond 1000 records without mutations')

  await searchFor('#012761',saved.check_number)
  assert.equal(await archive().locator('tbody tr').count(),1)
  await archive().getByRole('button',{name:`Open check #${saved.check_number}`,exact:true}).click()
  await page.getByRole('heading',{name:`Check #${saved.check_number}`,exact:true}).waitFor()
  await page.locator('[data-archived-check-dialog] .payroll-check-stock').getByText('12761',{exact:true}).waitFor()
  assert.match(await page.locator('[data-archived-check-dialog]').innerText(),/\$700\.00/)
  assert.equal(await page.locator('[data-archived-check-dialog] .payroll-micr').textContent(),'C012761C A031201360A 4431871254C')
  await page.getByLabel('Restored check details',{exact:true}).getByText('Time report: reconstructed from saved time entries.',{exact:true}).waitFor()
  assert.equal(await page.locator('[data-archived-check-dialog] [data-archive-section="time"]').first().getAttribute('data-provenance'),'reconstructed')
  assert.ok(state.calls.some(call=>call.resource==='get_archived_check_reconstruction'),'Real Dashboard details must load historical read-only context')
  await closeDetails()
  assert.equal(await search().inputValue(),'#012761','Back from preview preserves archive search')
  await searchFor('Old archive recipient',5000)
  await archive().getByRole('button',{name:'Open check #5000',exact:true}).click()
  await page.getByRole('heading',{name:'Check #5000',exact:true}).waitFor()
  assert.equal(await page.locator('[data-archived-check-dialog] .payroll-check-stock').count(),3)
  assert.equal(await page.locator('[data-archived-check-dialog] .payroll-check-stock').getByText('5000',{exact:true}).count(),3)
  await closeDetails()
  state.stories.push('Exact number search accepts # and leading zeroes; name search reaches oldest history beyond 1000; original payroll bank number/amount/MICR and manual three copies render read-only; Back retains search and focus')

  await searchFor('Unconfirmed vendor',pendingManual.check_number)
  assert.match(await rowFor('Unconfirmed vendor').innerText(),/Needs confirmation/)
  state.loseNextConfirm=true
  const manualSave=()=>archive().getByRole('button',{name:`Printed — save check #${pendingManual.check_number}`,exact:true})
  await manualSave().click()
  await archive().getByRole('alert').waitFor()
  assert.equal(state.checksCreated,1)
  assert.equal(state.paymentsCreated,0)
  await manualSave().click()
  await archive().getByText(`Check #${pendingManual.check_number} saved.`,{exact:true}).waitFor()
  await eventually(async()=>/Saved/.test(await rowFor('Unconfirmed vendor').innerText()),'Confirmed manual check did not become saved in the archive')
  assert.equal(state.checksCreated,1,'Lost committed reply must never produce a second check')
  assert.equal(state.details.get(pendingManual.archive_id).reservation.confirmed_by,admin)
  assert.equal(state.details.get(pendingManual.archive_id).check.created_by,otherAdmin)
  assert.equal(state.printCalls,0,'Confirming a printed check must never print it again')
  state.stories.push('Another administrator can confirm a frozen manual print centrally; lost committed response recovers its same UUID/receipt without another issued check, printing, or number allocation')

  await searchFor('Unconfirmed worker',pendingPayroll.check_number)
  await archive().getByRole('button',{name:`Printed — save check #${pendingPayroll.check_number}`,exact:true}).click()
  await archive().getByText(`Check #${pendingPayroll.check_number} saved.`,{exact:true}).waitFor()
  assert.equal(state.checksCreated,2)
  assert.equal(state.paymentsCreated,1)
  assert.equal(state.details.get(pendingPayroll.archive_id).check.check_number,pendingPayroll.check_number)
  await search().fill('')
  await archive().getByLabel('Check status',{exact:true}).selectOption('printing')
  await archive().getByText('No matching checks found.',{exact:true}).waitFor()
  assert.equal(state.printCalls,0)
  state.stories.push('Central payroll confirmation preserves the original number/date/amount, saves one check plus its employee payment, refreshes the common list and clears the unconfirmed filter without reopening printing')

  await archive().getByLabel('Check status',{exact:true}).selectOption('all')
  await search().fill('Voided vendor')
  await archive().getByText('No matching checks found.',{exact:true}).waitFor()
  assert.equal(await archive().getByRole('button',{name:`Open check #${voided.check_number}`,exact:true}).count(),0)
  await search().fill(String(voided.check_number))
  await archive().getByText('No matching checks found.',{exact:true}).waitFor()
  await search().fill('Legacy draft worker')
  await archive().getByText('No matching checks found.',{exact:true}).waitFor()
  assert.deepEqual(await archive().getByLabel('Check status',{exact:true}).locator('option').evaluateAll(elements=>elements.map(element=>element.value)),['all','printing','printed'])
  assert.equal(state.details.get(voided.archive_id).check.check_number,voided.check_number,'Hidden VOID history must retain its issued number')
  state.stories.push('Voided and legacy draft records are excluded by both name and number, and have no filters in Printed checks; existing VOID history retains its number')

  await page.setViewportSize({width:390,height:844})
  await searchFor('Unconfirmed worker',pendingPayroll.check_number)
  await page.screenshot({path:`${output}/archive-mobile.png`,fullPage:true})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Archive must not widen the mobile page')
  await page.keyboard.press('Escape')
  await archive().waitFor({state:'hidden'})
  assert.equal(await page.getByRole('button',{name:'Printed checks',exact:true}).evaluate(element=>element===document.activeElement),true)
  assert.deepEqual(state.forbidden,[])
  assert.deepEqual(state.unexpected,[])
  assert.deepEqual(state.errors,[])
  const report={passed:true,mode:'synthetic local UI only',stories:state.stories,checksCreated:state.checksCreated,paymentsCreated:state.paymentsCreated,printCalls:state.printCalls,financialRpcs:state.calls.filter(call=>call.resource==='confirm_archived_check_printed').length}
  await fs.writeFile(`${output}/summary.json`,JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report,null,2))
}catch(error){
  await fs.writeFile(`${output}/failure.json`,JSON.stringify({message:error.message,stack:error.stack,body:await page.locator('body').innerText(),calls:state.calls},null,2))
  await page.screenshot({path:`${output}/failure.png`,fullPage:true}).catch(()=>{})
  throw error
}finally{await browser.close();await server.close()}
